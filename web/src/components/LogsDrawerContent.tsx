import { useMemo, useState } from 'react';
import { ArrowDownToLine, Search, TerminalSquare } from 'lucide-react';
import { asText, field, formatDate, object, Row } from '../api';
import { getStageLabel } from '../lib/status';
import {
  Badge,
  Button,
  Card,
  CardContent,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './primitives';

export function LogsDrawerContent({
  logs,
  batches,
  currentBatch,
  onOpenTaskId,
}: {
  logs: Row[];
  batches: Row[];
  currentBatch?: Row;
  onOpenTaskId?: (taskId: string) => void;
}) {
  const [batchFilter, setBatchFilter] = useState('');
  const [workerFilter, setWorkerFilter] = useState('');
  const [levelFilter, setLevelFilter] = useState('');
  const [stageFilter, setStageFilter] = useState('');
  const [query, setQuery] = useState('');

  const stages = useMemo(
    () =>
      Array.from(
        new Set(logs.map((log) => String(field(log, 'stage', 'phase', 'category') || '')).filter(Boolean)),
      ),
    [logs],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs.filter((log) => {
      if (batchFilter && String(field(log, 'batchId', 'batch_id') || '') !== batchFilter) return false;
      if (workerFilter && String(field(log, 'workerNumber', 'worker_number') || '') !== workerFilter) return false;
      const lvl = String(field(log, 'level', 'severity') || 'info').toLowerCase();
      if (levelFilter && lvl !== levelFilter) return false;
      const stg = String(field(log, 'stage', 'phase', 'category') || '');
      if (stageFilter && stg !== stageFilter) return false;
      if (q && !JSON.stringify(log).toLowerCase().includes(q)) return false;
      return true;
    });
  }, [logs, batchFilter, workerFilter, levelFilter, stageFilter, query]);

  const supervisorStatus = asText(field(currentBatch, 'supervisorStatus', 'supervisor_status'), 'idle');
  const supervisorHeartbeat = field(currentBatch, 'supervisorHeartbeatAt', 'supervisor_heartbeat_at');
  const supervisorError = asText(field(currentBatch, 'supervisorLastError', 'supervisor_last_error'), '正常无异常');
  const errorCount = useMemo(
    () => logs.filter((l) => ['error', 'fatal', 'warn'].includes(String(field(l, 'level') || '').toLowerCase())).length,
    [logs],
  );

  const exportCsv = () => {
    const csv = [
      '时间,级别,阶段,Worker,批次/任务,消息',
      ...filtered.map((l) => {
        const batchCode = field(object(l.batch), 'code');
        const gameNo = field(object(l.task), 'gameNumber');
        const target = batchCode ? `${batchCode}${gameNo ? `/Game-${String(gameNo).padStart(3, '0')}` : ''}` : '';
        return [
          field(l, 'createdAt', 'created_at'),
          field(l, 'level'),
          field(l, 'stage', 'category'),
          field(l, 'workerNumber'),
          target,
          field(l, 'message'),
        ]
          .map((x) => `"${String(x ?? '').replaceAll('"', '""')}"`)
          .join(',');
      }),
    ].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `factory-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <>
      <div className="stat-Tiles-4">
        <div className="stat-tile">
          <span>监督器状态</span>
          <div style={{ marginTop: 4 }}>
            <StatusBadge value={supervisorStatus} />
          </div>
        </div>
        <div className="stat-tile">
          <span>最近监督心跳</span>
          <b style={{ fontSize: 13.5 }}>{formatDate(supervisorHeartbeat)}</b>
        </div>
        <div className="stat-tile">
          <span>告警 / 错误日志</span>
          <b style={{ color: errorCount > 0 ? 'var(--danger)' : 'var(--text-primary)' }}>{errorCount}</b>
        </div>
        <div className="stat-tile">
          <span>监督器诊断</span>
          <b
            style={{
              fontSize: 12.5,
              color: supervisorError !== '正常无异常' ? 'var(--danger)' : 'var(--success)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={supervisorError}
          >
            {supervisorError}
          </b>
        </div>
      </div>

      <div className="drawer-filter-bar">
        <div className="drawer-filter-group">
          <label className="drawer-search">
            <Search size={15} />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索日志关键字、任务或报错信息…"
              aria-label="搜索日志内容"
            />
          </label>
          <Select aria-label="按批次筛选" value={batchFilter || '__all__'} onValueChange={(v) => setBatchFilter(v === '__all__' ? '' : v)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">全部批次</SelectItem>
              {batches.map((b) => (
                <SelectItem key={String(b.id)} value={String(b.id)}>
                  {asText(field(b, 'code', 'name'))}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select aria-label="按级别筛选" value={levelFilter || '__all__'} onValueChange={(v) => setLevelFilter(v === '__all__' ? '' : v)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">全部级别</SelectItem>
              <SelectItem value="error">Error</SelectItem>
              <SelectItem value="warn">Warn</SelectItem>
              <SelectItem value="info">Info</SelectItem>
            </SelectContent>
          </Select>
          <Select aria-label="按 Worker 筛选" value={workerFilter || '__all__'} onValueChange={(v) => setWorkerFilter(v === '__all__' ? '' : v)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">全部 Worker</SelectItem>
              <SelectItem value="1">Worker 1</SelectItem>
              <SelectItem value="2">Worker 2</SelectItem>
              <SelectItem value="3">Worker 3</SelectItem>
            </SelectContent>
          </Select>
          {stages.length > 0 && (
            <Select aria-label="按阶段筛选" value={stageFilter || '__all__'} onValueChange={(v) => setStageFilter(v === '__all__' ? '' : v)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">全部阶段</SelectItem>
                {stages.map((st) => (
                  <SelectItem key={st} value={st}>
                    {getStageLabel(st, st)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Badge variant="secondary">{filtered.length} 条</Badge>
          <Button variant="secondary" size="sm" onClick={exportCsv} disabled={!filtered.length}>
            <ArrowDownToLine size={14} />
            导出 CSV
          </Button>
        </div>
      </div>

      <Card>
        {filtered.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead style={{ width: 156 }}>时间</TableHead>
                <TableHead style={{ width: 78 }}>级别</TableHead>
                <TableHead style={{ width: 132 }}>阶段</TableHead>
                <TableHead style={{ width: 86 }}>Worker</TableHead>
                <TableHead style={{ width: 150 }}>关联对象</TableHead>
                <TableHead>日志详情</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((log, i) => {
                const level = String(field(log, 'level', 'severity') || 'info').toLowerCase();
                const workerNo = field(log, 'workerNumber', 'worker_number');
                const batchCode = field(object(log.batch), 'code');
                const gameNumber = field(object(log.task), 'gameNumber', 'game_number');
                const taskId = asText(field(log, 'taskId', 'task_id'), '');
                const labelTarget = batchCode
                  ? `${batchCode}${gameNumber != null ? ` / #${String(gameNumber).padStart(2, '0')}` : ''}`
                  : asText(field(log, 'batchName', 'gameName'), '系统');
                return (
                  <TableRow key={String(log.id || i)}>
                    <TableCell className="nowrap" style={{ fontSize: 12 }}>
                      {formatDate(field(log, 'createdAt', 'created_at'))}
                    </TableCell>
                    <TableCell className="nowrap">
                      <Badge
                        variant={level === 'error' || level === 'fatal' ? 'destructive' : level === 'warn' ? 'outline' : 'secondary'}
                        className="log-level-badge"
                      >
                        {level}
                      </Badge>
                    </TableCell>
                    <TableCell className="nowrap">{getStageLabel(field(log, 'stage', 'category'), '系统')}</TableCell>
                    <TableCell className="nowrap">{workerNo != null ? `W${workerNo}` : '—'}</TableCell>
                    <TableCell className="nowrap">
                      {taskId && onOpenTaskId ? (
                        <Button variant="link" onClick={() => onOpenTaskId(taskId)}>
                          {labelTarget}
                        </Button>
                      ) : (
                        labelTarget
                      )}
                    </TableCell>
                    <TableCell className="log-message-cell">{asText(field(log, 'message', 'detail'), '—')}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : (
          <CardContent>
            <div className="factory-empty">
              <TerminalSquare size={20} />
              <strong>暂无符合条件的运行日志</strong>
              <span>工作流调度、Agent 会话、构建与审核事件会实时汇总在此</span>
            </div>
          </CardContent>
        )}
      </Card>
    </>
  );
}
