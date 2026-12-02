import {
  Box,
  Cpu,
  Gamepad2,
  Lightbulb,
  Moon,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Sun,
  TerminalSquare,
} from 'lucide-react';
import { asText, field, object, Row } from '../api';
import type { ThemeMode } from '../hooks/useTheme';
import { Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './primitives';

export type ActiveDrawer = 'launch' | 'ideas' | 'models3d' | 'logs' | 'settings' | null;

export function CommandHeader({
  batches,
  selectedBatchId,
  onSelectBatch,
  currentBatch,
  workers,
  settings,
  dashboard,
  connection,
  lastRefresh,
  busy,
  hasLogAlerts,
  inStudio,
  theme,
  onToggleTheme,
  onExitStudio,
  onStartProduction,
  onPause,
  onResume,
  onOpenTaskById,
  onOpenDrawer,
  onRefresh,
}: {
  batches: Row[];
  selectedBatchId: string;
  onSelectBatch: (batchId: string) => void;
  currentBatch?: Row;
  workers: Row[];
  settings: Row;
  dashboard: Row;
  connection: 'loading' | 'online' | 'offline';
  lastRefresh: Date | null;
  busy: boolean;
  hasLogAlerts: boolean;
  inStudio: boolean;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onExitStudio: () => void;
  onStartProduction: () => void;
  onPause: () => void;
  onResume: () => void;
  onOpenTaskById: (taskId: string) => void;
  onOpenDrawer: (drawer: Exclude<ActiveDrawer, null>) => void;
  onRefresh: () => void;
}) {
  const batchStatus = String(field(currentBatch, 'status', 'state') || '').toLowerCase();
  const runtimeStatus = object(field(settings, 'runtimeStatus', 'runtime_status'));
  const rawRuntime = asText(
    dashboard.simulation === true
      ? 'simulation'
      : field(dashboard, 'runtimeMode', 'runtime_mode') || field(settings, 'agentRuntime', 'runtime_mode'),
    'codex-cli',
  );
  const isSim = rawRuntime.toLowerCase().includes('sim');
  const runtimeOnline = !isSim && runtimeStatus.available === true;
  const runtimeBaseLabel =
    rawRuntime === 'codex-cli'
      ? 'Codex SDK'
      : rawRuntime === 'claude-code'
        ? 'Claude SDK'
        : rawRuntime === 'pi-cli'
          ? 'Pi SDK'
          : isSim
            ? '模拟模式'
            : rawRuntime;
  const runtimeLabel = isSim ? runtimeBaseLabel : `${runtimeBaseLabel} · ${runtimeOnline ? '在线' : 'Runner 离线'}`;

  const maxWorkers = Math.max(1, Math.min(6, Number(field(dashboard, 'maxConcurrency') ?? field(settings, 'maxConcurrency') ?? 3)));
  const workerSlots = Array.from({ length: maxWorkers }, (_, idx) => workers[idx] || { number: idx + 1, status: 'idle' });

  return (
    <header className="command-header">
      <div className="header-left">
        <button
          type="button"
          className="brand-cluster"
          onClick={onExitStudio}
          title={inStudio ? '返回 20 宫格批次指挥中心' : 'H5 Game Factory 生产指挥中心'}
        >
          <div className="brand-logo">
            <Gamepad2 size={19} />
          </div>
          <div className="brand-text">
            <b>
              H5 Game Factory
              <span
                className={`conn-dot conn-${connection}`}
                title={
                  connection === 'online'
                    ? `服务在线${lastRefresh ? ` · 更新于 ${lastRefresh.toLocaleTimeString('zh-CN', { hour12: false })}` : ''}`
                    : connection === 'loading'
                      ? '正在连接服务…'
                      : '后端服务未连接'
                }
              />
            </b>
            <span>{inStudio ? '点击返回批次矩阵' : 'AI 批量生产指挥台'}</span>
          </div>
        </button>

        {batches.length > 0 && (
          <>
            <span className="header-divider" />
            <div className="batch-switcher">
              <Select
                aria-label="切换生产批次"
                value={selectedBatchId || String(batches[0]?.id || '')}
                onValueChange={(next) => {
                  onSelectBatch(next);
                  if (inStudio) onExitStudio();
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="选择批次" />
                </SelectTrigger>
                <SelectContent>
                  {batches.map((b) => {
                    const code = asText(field(b, 'code', 'name'), 'Batch');
                    const passed = asText(field(b, 'passedCount', 'passed_count'), '0');
                    const target = asText(field(b, 'targetCount', 'target_count'), '20');
                    const st = String(field(b, 'status', 'state') || '').toLowerCase();
                    const stShort = st === 'completed' ? '已归档' : st === 'paused' ? '已暂停' : st === 'needs_attention' ? '需处理' : '进行中';
                    return (
                      <SelectItem key={String(b.id)} value={String(b.id)}>
                        {`${code} · ${passed}/${target} (${stShort})`}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>
          </>
        )}

        {dashboard.workflowPaused === true || batchStatus === 'paused' ? (
          <Button variant="secondary" size="sm" onClick={onResume} disabled={busy}>
            <Play size={14} />
            恢复队列
          </Button>
        ) : batches.length > 0 ? (
          <Button variant="secondary" size="sm" onClick={onPause} disabled={busy}>
            <Pause size={14} />
            暂停队列
          </Button>
        ) : null}

        <Button size="sm" onClick={onStartProduction} disabled={busy}>
          <Plus size={15} />
          新建投产
        </Button>
      </div>

      <div className="header-center">
        <div className="worker-strip" aria-label="并发 Worker 状态">
          {workerSlots.map((worker, index) => {
            const num = Number(field(worker, 'workerNumber', 'number') ?? index + 1);
            const activeTask = object(field(worker, 'currentTask', 'current_task'));
            const activeTaskId = asText(activeTask.id, '');
            const gameNo = field(activeTask, 'gameNumber', 'game_number');
            const busyWorker = Boolean(activeTaskId);
            return (
              <button
                type="button"
                key={num}
                className={`worker-chip ${busyWorker ? 'is-busy' : ''}`}
                disabled={!busyWorker}
                onClick={() => activeTaskId && onOpenTaskById(activeTaskId)}
                title={
                  busyWorker
                    ? `Worker ${num} 正在执行 Game-${String(gameNo).padStart(3, '0')}（点击进入工作台）`
                    : `Worker ${num} 空闲就绪`
                }
              >
                <span className="worker-chip-dot" />
                <span>W{num}</span>
                {busyWorker && gameNo != null && <span>#{String(gameNo).padStart(2, '0')}</span>}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          className={`runtime-chip ${isSim ? 'is-sim' : runtimeOnline ? 'is-live' : ''}`}
          onClick={() => onOpenDrawer('settings')}
          title="点击配置 Agent SDK、模型目录与素材提供方"
        >
          <i />
          <Cpu size={14} />
          <span>{runtimeLabel}</span>
        </button>
      </div>

      <div className="header-right">
        <Button variant="ghost" size="sm" className="nav-trigger" onClick={() => onOpenDrawer('ideas')}>
          <Lightbulb size={15} />
          创意库
        </Button>
        <Button variant="ghost" size="sm" className="nav-trigger" onClick={() => onOpenDrawer('models3d')}>
          <Box size={15} />
          3D 模型库
        </Button>
        <Button variant="ghost" size="sm" className="nav-trigger" onClick={() => onOpenDrawer('logs')}>
          <TerminalSquare size={15} />
          日志与监督
          {hasLogAlerts && <i className="nav-dot-alert" title="存在异常或待处理日志" />}
        </Button>
        <Button variant="ghost" size="sm" className="nav-trigger" onClick={() => onOpenDrawer('settings')}>
          <Settings size={15} />
          设置
        </Button>
        <span className="header-divider" />
        <Button variant="ghost" size="icon" onClick={onRefresh} title="立即刷新状态" aria-label="立即刷新状态">
          <RefreshCw size={15} />
        </Button>
        <Button
          variant="secondary"
          size="icon"
          onClick={onToggleTheme}
          title={theme === 'dark' ? '切换到亮色模式' : '切换到暗色模式'}
          aria-label={theme === 'dark' ? '切换到亮色模式' : '切换到暗色模式'}
        >
          {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
        </Button>
      </div>
    </header>
  );
}
