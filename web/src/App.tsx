import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, Check } from 'lucide-react';
import { asText, field, object, request, Row, rows } from './api';
import { BatchCanvas } from './components/BatchCanvas';
import { ActiveDrawer, CommandHeader } from './components/CommandHeader';
import { Drawer } from './components/Drawer';
import { LogsDrawerContent } from './components/LogsDrawerContent';
import { Button } from './components/primitives';
import { SettingsDrawerContent } from './components/SettingsDrawerContent';
import { useTheme } from './hooks/useTheme';
import { IdeasLibrary } from './IdeasLibrary';
import { SessionWorkspace } from './SessionWorkspace';

export default function App() {
  const { theme, toggleTheme } = useTheme();
  const [dashboard, setDashboard] = useState<Row>({});
  const [batches, setBatches] = useState<Row[]>([]);
  const [tasks, setTasks] = useState<Row[]>([]);
  const [workers, setWorkers] = useState<Row[]>([]);
  const [logs, setLogs] = useState<Row[]>([]);
  const [settings, setSettings] = useState<Row>({});
  const [connection, setConnection] = useState<'loading' | 'online' | 'offline'>('loading');
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [selectedBatchId, setSelectedBatchId] = useState<string>('');
  const [selectedTaskId, setSelectedTaskId] = useState<string>('');
  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer>(null);
  const [toast, setToast] = useState('');

  const refresh = useCallback(async () => {
    const calls = await Promise.allSettled([
      request('/dashboard'),
      request('/batches'),
      request('/tasks'),
      request('/workers'),
      request('/logs'),
      request('/settings'),
    ]);
    const allFailed = calls.every((item) => item.status === 'rejected');
    setConnection(allFailed ? 'offline' : 'online');
    if (!allFailed) {
      const value = (idx: number) => (calls[idx].status === 'fulfilled' ? calls[idx].value : undefined);
      if (value(0) !== undefined) {
        const payload = object(value(0));
        setDashboard({
          ...payload,
          ...object(payload.stats),
          currentBatch: payload.currentBatch || payload.current_batch,
          activity: payload.activity,
        });
      }
      if (value(1) !== undefined) setBatches(rows(value(1)));
      if (value(2) !== undefined) setTasks(rows(value(2)));
      if (value(3) !== undefined) setWorkers(rows(value(3)));
      if (value(4) !== undefined) setLogs(rows(value(4)));
      if (value(5) !== undefined) setSettings(object(value(5)));
      setLastRefresh(new Date());
      setError('');
    } else {
      setError(calls[0].status === 'rejected' ? String(calls[0].reason?.message || '无法连接服务') : '无法连接服务');
    }
  }, []);

  useEffect(() => {
    void refresh();
    const stream = new EventSource('/api/events');
    stream.onmessage = () => {
      void refresh();
    };
    const timer = window.setInterval(() => void refresh(), 12_000);
    return () => {
      stream.close();
      window.clearInterval(timer);
    };
  }, [refresh]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 3400);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const activeBatch = useMemo(() => {
    if (selectedBatchId) {
      const explicit = batches.find((b) => String(b.id) === selectedBatchId);
      if (explicit) return explicit;
    }
    const dashBatch = object(dashboard.currentBatch);
    if (dashBatch.id) {
      return batches.find((b) => String(b.id) === String(dashBatch.id)) || dashBatch;
    }
    return (
      batches.find((b) =>
        ['running', 'in_progress', 'paused', 'needs_attention'].includes(
          String(field(b, 'status', 'state') || '').toLowerCase(),
        ),
      ) || batches[0]
    );
  }, [batches, selectedBatchId, dashboard.currentBatch]);

  const effectiveBatchId = asText(activeBatch?.id, '');
  const batchTasks = useMemo(
    () => (effectiveBatchId ? tasks.filter((t) => asText(field(t, 'batchId', 'batch_id'), '') === effectiveBatchId) : []),
    [tasks, effectiveBatchId],
  );

  const selectedTask = useMemo(
    () => (selectedTaskId ? tasks.find((t) => String(t.id) === selectedTaskId) || null : null),
    [tasks, selectedTaskId],
  );

  const openTaskById = useCallback(
    (taskId: string) => {
      const target = tasks.find((t) => String(t.id) === taskId);
      if (target) {
        const bId = asText(field(target, 'batchId', 'batch_id'), '');
        if (bId) setSelectedBatchId(bId);
        setSelectedTaskId(String(target.id));
        setActiveDrawer(null);
      }
    },
    [tasks],
  );

  const act = useCallback(
    async (path: string, method = 'POST', body?: Row) => {
      setBusy(true);
      try {
        const result = await request(path, { method, body: body ? JSON.stringify(body) : undefined });
        await refresh();
        setToast(result?.message || '操作已成功提交');
        return result;
      } catch (err) {
        setToast(err instanceof Error ? err.message : '操作失败');
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const startProduction = useCallback(async () => {
    if (busy) return;
    const result = await act('/production/start', 'POST');
    if (result?.batch?.id) {
      setSelectedBatchId(String(result.batch.id));
      setSelectedTaskId('');
    }
  }, [busy, act]);

  const allLogs = logs.length ? logs : rows(dashboard.activity);
  const hasLogAlerts = useMemo(
    () =>
      Boolean(field(activeBatch, 'supervisorLastError', 'supervisor_last_error')) ||
      allLogs.some((l) => ['error', 'fatal'].includes(String(field(l, 'level') || '').toLowerCase())),
    [activeBatch, allLogs],
  );
  const maxRepairs = Number(field(settings, 'maxRepairAttempts', 'max_repair_attempts') ?? 3);

  return (
    <div className="command-shell">
      <CommandHeader
        batches={batches}
        selectedBatchId={effectiveBatchId}
        onSelectBatch={(id) => setSelectedBatchId(id)}
        currentBatch={activeBatch}
        workers={workers}
        settings={settings}
        dashboard={dashboard}
        connection={connection}
        lastRefresh={lastRefresh}
        busy={busy}
        hasLogAlerts={hasLogAlerts}
        inStudio={Boolean(selectedTask)}
        theme={theme}
        onToggleTheme={toggleTheme}
        onExitStudio={() => setSelectedTaskId('')}
        onStartProduction={() => void startProduction()}
        onPause={() => void act('/production/pause')}
        onResume={() => void act('/production/resume')}
        onOpenTaskById={openTaskById}
        onOpenDrawer={(drawer) => setActiveDrawer(drawer)}
        onRefresh={() => void refresh()}
      />

      {selectedTask ? (
        <main className="command-main is-studio">
          <SessionWorkspace
            key={String(selectedTask.id)}
            task={selectedTask}
            batchTasks={batchTasks}
            onSelectTask={(next) => setSelectedTaskId(String(next.id))}
            onClose={() => setSelectedTaskId('')}
            onRefresh={refresh}
            onAction={act}
          />
        </main>
      ) : (
        <div className="command-body-scroll">
          {error && (
            <div className="connection-alert-bar" role="alert">
              <AlertCircle size={16} />
              <span>{error} — 请确认 Docker 平台服务与 API (:4000) 已启动。</span>
              <Button variant="secondary" size="xs" onClick={() => void refresh()}>
                重试连接
              </Button>
            </div>
          )}
          <main className="command-main">
            <BatchCanvas
              batch={activeBatch}
              batchTasks={batchTasks}
              maxRepairs={maxRepairs}
              busy={busy}
              onSelectTask={(task) => setSelectedTaskId(String(task.id))}
              onStartProduction={() => void startProduction()}
              onOpenIdeas={() => setActiveDrawer('ideas')}
              onOpenLogs={() => setActiveDrawer('logs')}
              onOpenSettings={() => setActiveDrawer('settings')}
            />
          </main>
        </div>
      )}

      {/* IDEAS LIBRARY DRAWER */}
      <Drawer
        open={activeDrawer === 'ideas'}
        onClose={() => setActiveDrawer(null)}
        eyebrow="SOURCE IDEAS LEDGER"
        title="创意玩法库"
        subtitle="按源 CSV 规则事务预留（仅调用次数为 0 的不重复创意可进入批次，不改动原表）"
        size="xl"
      >
        <IdeasLibrary embedded onOpenTaskId={openTaskById} />
      </Drawer>

      {/* LOGS & SUPERVISOR DRAWER */}
      <Drawer
        open={activeDrawer === 'logs'}
        onClose={() => setActiveDrawer(null)}
        eyebrow="TELEMETRY & SUPERVISOR"
        title="运行日志与监督器诊断"
        subtitle="工作流调度、Worker 阶段推进、批次统一审核与租约恢复事件"
        size="xl"
      >
        <LogsDrawerContent
          logs={allLogs}
          batches={batches}
          currentBatch={activeBatch}
          onOpenTaskId={openTaskById}
        />
      </Drawer>

      {/* SETTINGS DRAWER */}
      <Drawer
        open={activeDrawer === 'settings'}
        onClose={() => setActiveDrawer(null)}
        eyebrow="PLATFORM CONFIGURATION"
        title="平台设置与本机 SDK 执行器"
        subtitle="配置官方 Agent SDK 模型目录、图像生成提供方与批次并发策略"
        size="lg"
      >
        <SettingsDrawerContent
          settings={settings}
          onSave={(patch) => act('/settings', 'PATCH', patch)}
          onRefresh={refresh}
          busy={busy}
        />
      </Drawer>

      {toast && (
        <div className="toast" role="status">
          <Check size={16} />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
