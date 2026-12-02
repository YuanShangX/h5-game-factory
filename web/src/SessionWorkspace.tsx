import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Bot,
  Box,
  Camera,
  Check,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  FolderTree,
  Gamepad2,
  Image as ImageIcon,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  RotateCcw,
  Send,
  Smartphone,
  Sparkles,
  Square,
  Terminal,
  UserRound,
  Wrench,
} from 'lucide-react';
import { asText, field, formatDate, ideaTitle, request, Row } from './api';
import { CatalogNote, ModelSelectors, useAgentCatalogs } from './agent-catalog';
import { Markdown } from './components/Markdown';
import { Badge, Button, Card, StatusBadge } from './components/primitives';
import { formatBytes, formatShortTime, getStageLabel, getStatusMeta, getStyleMeta } from './lib/status';
import './session.css';

type SessionEvent = {
  id: number;
  type: string;
  text: string;
  at: string;
  role?: string;
  itemId?: string;
  status?: string;
  toolName?: string;
  turnId?: string;
  delta?: boolean;
};

type SessionPayload = {
  task?: Row;
  events?: SessionEvent[];
  turns?: Row[];
  activeTurn?: Row;
  provider?: Row | string;
  capabilities?: Row;
  nextCursor?: number;
  hasMore?: boolean;
};

type VisualAsset = {
  key: string;
  assetId: string;
  recordId: string | null;
  fileName: string;
  relativePath: string | null;
  url: string | null;
  prompt: string | null;
  status: string;
  provider: string | null;
  error: string | null;
  size: number | null;
  updatedAt: string | null;
  canRegenerate: boolean;
};

type WorkspaceReport = {
  name: string;
  path: string;
  size: number;
  updatedAt: string;
  url: string;
};

type WorkspaceFile = {
  path: string;
  name: string;
  size: number;
  updatedAt: string;
  category: string;
  scope?: 'package' | 'work';
  url: string;
};

type ModelAsset = {
  name: string;
  path: string;
  size: number;
  updatedAt: string;
  url: string;
};

type PlaytestFrame = {
  id: string;
  name: string;
  label: string;
  path: string;
  size: number;
  updatedAt: string;
  url: string;
};

type WorkspaceSnapshot = {
  exists: boolean;
  isolatedPackage?: boolean;
  gameSlug?: string | null;
  location: string | null;
  hasPlayableIndex: boolean;
  previewUrl: string | null;
  exportUrl?: string | null;
  posterUrl: string | null;
  iconUrl: string | null;
  manifest: Record<string, unknown> | null;
  files: WorkspaceFile[];
  visualAssets: VisualAsset[];
  modelAssets?: ModelAsset[];
  playtestFrames?: PlaytestFrame[];
  reports: WorkspaceReport[];
};

function compactEvents(events: SessionEvent[]) {
  const output: SessionEvent[] = [];
  const itemPositions = new Map<string, number>();
  for (const event of events) {
    const key = event.itemId ? `${event.turnId || ''}:${event.itemId}:${event.type}` : '';
    const previous = key ? itemPositions.get(key) : undefined;
    if (previous !== undefined) {
      output[previous] = {
        ...output[previous],
        ...event,
        text: event.delta ? output[previous].text + event.text : event.text,
      };
      continue;
    }
    const prev = output[output.length - 1];
    if (
      prev &&
      prev.type === event.type &&
      (prev.role || '') === (event.role || '') &&
      (prev.text || '').trim() &&
      (prev.text || '').trim() === (event.text || '').trim()
    ) {
      output[output.length - 1] = { ...prev, ...event };
      continue;
    }
    if (key) itemPositions.set(key, output.length);
    output.push(event);
  }
  return output;
}

function formatToolPreview(rawText: string, fallback: string): { preview: string; exitCode: number | null } {
  const normalized = (rawText || '').trim();
  if (!normalized) return { preview: fallback, exitCode: null };
  const exitMatch = normalized.match(/\[exit\s+(-?\d+|null)\]\s*$/i);
  const exitCode = exitMatch && exitMatch[1] !== 'null' ? Number(exitMatch[1]) : null;
  let firstLine = normalized.split(/\r?\n/, 1)[0] || fallback;
  // Strip verbose Windows PowerShell wrapper prefix emitted by Codex CLI
  firstLine = firstLine
    .replace(/^\$\s*"[^"]*powershell(?:\.exe)?"\s*(?:-\w+\s+)*-Command\s+/i, '')
    .replace(/^\$\s*(?:pwsh|powershell)(?:\.exe)?\s*(?:-\w+\s+)*-Command\s+/i, '')
    .replace(/^['"]|['"]$/g, '')
    .trim();
  return { preview: firstLine || fallback, exitCode };
}

function formatStatusMilestone(event: SessionEvent): { text: string; tone: 'neutral' | 'warning' | 'error' } {
  const type = String(event.type || '').toLowerCase();
  const raw = (event.text || '').trim();
  if (type === 'session') {
    const shortId = raw.length > 14 ? `${raw.slice(0, 8)}…${raw.slice(-4)}` : raw;
    return { text: raw ? `已绑定会话 ID · ${shortId}` : '已建立 Agent 会话', tone: 'neutral' };
  }
  if (/^codex turn started$/i.test(raw)) return { text: 'Agent 开始执行当前轮次', tone: 'neutral' };
  if (/^codex turn completed$/i.test(raw)) return { text: 'Agent 已完成当前轮次', tone: 'neutral' };
  if (/ignoring .* configuration setting/i.test(raw)) {
    return { text: raw, tone: 'warning' };
  }
  if (/^reconnecting\.\.\./i.test(raw)) {
    return { text: raw, tone: 'warning' };
  }
  const isError = type === 'error' && event.status === 'failed';
  return {
    text: raw || getStageLabel(event.status || event.type),
    tone: isError ? 'error' : type === 'error' ? 'warning' : 'neutral',
  };
}

function classifyEvent(event: SessionEvent): 'chat' | 'system' | 'tool' | 'status' {
  const type = String(event.type || '').toLowerCase();
  const role = String(event.role || '').toLowerCase();
  const text = event.text || '';
  if (role === 'system' || text.startsWith('工作流阶段：')) return 'system';
  if (
    (type === 'message' && (role === 'user' || role === 'assistant')) ||
    type === 'reasoning' ||
    type === 'summary'
  ) {
    return 'chat';
  }
  if (event.toolName || type.includes('tool') || type.includes('command') || type === 'stdout' || type === 'stderr') {
    return 'tool';
  }
  return 'status';
}

export function SessionWorkspace({
  task,
  batchTasks = [],
  onSelectTask,
  onClose,
  onRefresh,
  onAction,
}: {
  task: Row;
  batchTasks?: Row[];
  onSelectTask?: (nextTask: Row) => void;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onAction: (path: string, method?: string, body?: Row) => Promise<unknown>;
}) {
  const id = String(task.id);
  const [detail, setDetail] = useState<Row>(task);
  const [payload, setPayload] = useState<SessionPayload>({});
  const [events, setEvents] = useState<SessionEvent[]>([]);
  const [workspace, setWorkspace] = useState<WorkspaceSnapshot | null>(null);
  const [selectedAssetKey, setSelectedAssetKey] = useState<string>('');
  const [selectedReportPath, setSelectedReportPath] = useState<string>('');
  const [reportContent, setReportContent] = useState<string>('');
  const [iframeNonce, setIframeNonce] = useState(1);

  const [railOpen, setRailOpen] = useState(true);
  const [centerTab, setCenterTab] = useState<'stream' | 'logs' | 'spec'>('stream');
  const [streamFilter, setStreamFilter] = useState<'all' | 'chat' | 'ops'>('all');
  const [inspectorTab, setInspectorTab] = useState<'stage' | 'assets' | 'files'>('stage');

  const [draft, setDraft] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [syncError, setSyncError] = useState('');
  const [notice, setNotice] = useState('');
  const [connected, setConnected] = useState(false);

  const cursor = useRef(0);
  const pending = useRef(false);
  const alive = useRef(true);
  const streamRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const catalog = useAgentCatalogs();

  const providerId =
    typeof payload.provider === 'string'
      ? payload.provider
      : asText(payload.provider?.id || detail.sessionRuntime || detail.runtimeMode, '');
  const provider = catalog.providers.find((entry) => entry.id === providerId);
  const providerLabel = provider?.label || providerId || 'Agent';

  const activeTurn =
    payload.activeTurn ||
    (payload.turns || []).find((turn) => ['running', 'queued', 'cancelling'].includes(String(turn.status).toLowerCase()));

  const timeline = useMemo(() => compactEvents(events), [events]);
  const visibleEvents = useMemo(() => {
    if (streamFilter === 'all') return timeline;
    if (streamFilter === 'chat') return timeline.filter((e) => classifyEvent(e) === 'chat');
    return timeline.filter((e) => classifyEvent(e) !== 'chat');
  }, [timeline, streamFilter]);

  const legacyLogs: Row[] = Array.isArray(detail.logs) ? detail.logs : [];
  const rawStatus = String(detail.status || 'QUEUED').toUpperCase();
  const stopped =
    ['NEEDS_ATTENTION', 'FAILED', 'CANCELLED', 'PAUSED', 'QUEUED', 'READY_FOR_REVIEW', 'PASSED'].includes(rawStatus) &&
    detail.workerNumber == null;
  const canRetry = ['FAILED', 'NEEDS_ATTENTION', 'CANCELLED', 'PAUSED', 'READY_FOR_REVIEW', 'PASSED'].includes(rawStatus) && !detail.interactiveTurnId && detail.workerNumber == null;
  const canCancel = !['PASSED', 'CANCELLED'].includes(rawStatus) && !detail.interactiveTurnId;

  const sendBlocked =
    payload.capabilities?.send === false ||
    !stopped ||
    !!activeTurn ||
    provider?.available === false ||
    Boolean(provider?.catalogError && !provider.models?.length) ||
    providerId === 'simulation';

  const inputHint =
    payload.capabilities?.send === false
      ? '已通过审核或归档的成果只读保护中。'
      : activeTurn
        ? '当前手动轮次正在排队或执行，结束后可继续输入。'
        : !stopped
          ? '生产任务正在执行中；暂停释放或取消任务后可发送手动指令。'
          : provider?.available === false
            ? provider.reason || '本机 SDK Runner 尚未就绪。'
            : provider?.catalogError && !provider.models?.length
              ? provider.catalogError
              : providerId === 'simulation'
                ? '模拟模式不支持真实 Agent 对话。'
                : 'Enter 发送，Shift+Enter 换行。手动修改结束后请点击「重新执行」触发构建与复审。';

  const refreshSession = useCallback(async () => {
    if (pending.current) return;
    pending.current = true;
    try {
      let more = true;
      while (more && alive.current) {
        const previousCursor = cursor.current;
        const result = await request<SessionPayload>(`/tasks/${encodeURIComponent(id)}/session?after=${previousCursor}`);
        if (!alive.current) return;
        setPayload(result);
        if (result.task) setDetail((prev) => ({ ...prev, ...result.task }));
        const incoming = Array.isArray(result.events) ? result.events : [];
        if (incoming.length) {
          cursor.current = Math.max(
            cursor.current,
            Number(result.nextCursor) || 0,
            ...incoming.map((event) => Number(event.id) || 0),
          );
          setEvents((prev) => {
            const known = new Set(prev.map((e) => e.id));
            return [...prev, ...incoming.filter((e) => !known.has(e.id))].sort((a, b) => a.id - b.id);
          });
        }
        more = result.hasMore === true && cursor.current > previousCursor;
      }
      setConnected(true);
      setSyncError('');
    } catch (cause) {
      if (alive.current) {
        setConnected(false);
        setSyncError(cause instanceof Error ? cause.message : '读取会话失败');
      }
    } finally {
      pending.current = false;
      if (alive.current) setLoading(false);
    }
  }, [id]);

  const refreshWorkspace = useCallback(async () => {
    try {
      const [taskRes, wsRes] = await Promise.all([
        request(`/tasks/${encodeURIComponent(id)}`),
        request<WorkspaceSnapshot>(`/tasks/${encodeURIComponent(id)}/workspace`),
      ]);
      if (!alive.current) return;
      setDetail((prev) => ({ ...prev, ...(taskRes.task || taskRes), logs: taskRes.logs ?? prev.logs }));
      setWorkspace(wsRes);
    } catch {
      // Keep existing snapshot if transient fetch fails.
    }
  }, [id]);

  useEffect(() => {
    alive.current = true;
    cursor.current = 0;
    setEvents([]);
    setLoading(true);
    setError('');
    setNotice('');
    void refreshSession();
    void refreshWorkspace();
    const sTimer = window.setInterval(() => void refreshSession(), 2000);
    const wTimer = window.setInterval(() => void refreshWorkspace(), 8000);
    return () => {
      alive.current = false;
      window.clearInterval(sTimer);
      window.clearInterval(wTimer);
    };
  }, [id, refreshSession, refreshWorkspace]);

  useEffect(() => {
    if (streamRef.current) {
      streamRef.current.scrollTop = streamRef.current.scrollHeight;
    }
  }, [visibleEvents.length]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const target = event.target as HTMLElement | null;
      if (target && ['TEXTAREA', 'INPUT', 'SELECT'].includes(target.tagName)) return;
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const visualAssets = workspace?.visualAssets || [];
  const selectedAsset = useMemo(
    () => visualAssets.find((item) => item.key === selectedAssetKey) || visualAssets[0] || null,
    [visualAssets, selectedAssetKey],
  );

  const reports = workspace?.reports || [];
  const activeReport = useMemo(
    () => reports.find((item) => item.path === selectedReportPath) || reports[0] || null,
    [reports, selectedReportPath],
  );

  useEffect(() => {
    if (!activeReport || centerTab !== 'spec') {
      setReportContent('');
      return;
    }
    let cancelled = false;
    setReportContent('正在读取报告内容…');
    void fetch(activeReport.url)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((txt) => {
        if (!cancelled) setReportContent(txt);
      })
      .catch((err) => {
        if (!cancelled) setReportContent(`报告读取失败：${err instanceof Error ? err.message : String(err)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [activeReport, centerTab]);

  const submitMessage = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || busy || sendBlocked) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await request(`/tasks/${encodeURIComponent(id)}/session/messages`, {
        method: 'POST',
        body: JSON.stringify({ text, model, reasoningEffort: effort }),
      });
      setDraft('');
      setNotice(
        detail.sessionRuntime
          ? '指令已排队并续接当前游戏 Session；执行完成后请点击「重新执行」触发构建与复审。'
          : '指令已排队并将创建新 Session；执行完成后请点击「重新执行」触发构建与复审。',
      );
      await refreshSession();
      await onRefresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '发送失败');
    } finally {
      setBusy(false);
    }
  };

  const interruptTurn = async () => {
    setBusy(true);
    setError('');
    try {
      await request(`/tasks/${encodeURIComponent(id)}/session/interrupt`, { method: 'POST', body: '{}' });
      setNotice('已发送中断当前会话轮次请求。');
      await refreshSession();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '中断失败');
    } finally {
      setBusy(false);
    }
  };

  const runTaskAction = async (action: 'retry' | 'cancel') => {
    setBusy(true);
    try {
      await onAction(`/tasks/${encodeURIComponent(id)}/${action}`);
      await Promise.all([onRefresh(), refreshSession(), refreshWorkspace()]);
    } finally {
      setBusy(false);
    }
  };

  const runStageRerun = async (mode: 'full' | 'develop_only' | 'critic_only' | 'audit_only') => {
    setBusy(true);
    try {
      await onAction(`/tasks/${encodeURIComponent(id)}/rerun`, 'POST', { mode });
      await Promise.all([onRefresh(), refreshSession(), refreshWorkspace()]);
    } finally {
      setBusy(false);
    }
  };

  const regenerateAsset = async (recordId: string) => {
    setBusy(true);
    try {
      await onAction(`/assets/${encodeURIComponent(recordId)}/regenerate`, 'POST');
      setNotice('素材重生成请求已加入队列；Worker 将重新生成图片并自动构建。');
      await Promise.all([onRefresh(), refreshWorkspace()]);
    } finally {
      setBusy(false);
    }
  };

  const sortedBatchTasks = useMemo(
    () =>
      [...batchTasks].sort(
        (a, b) => Number(field(a, 'gameNumber', 'game_number') ?? 0) - Number(field(b, 'gameNumber', 'game_number') ?? 0),
      ),
    [batchTasks],
  );

  const gameNo = Number(field(detail, 'gameNumber', 'game_number') ?? 1);
  const gameSlug = asText(workspace?.gameSlug || field(detail, 'gameSlug', 'game_slug'), '');
  const gameCode = gameSlug || `Game-${String(gameNo).padStart(3, '0')}`;
  const title = ideaTitle(field(detail, 'ideaDescription', 'idea_description', 'title'), gameCode);
  const modelAssets = workspace?.modelAssets || [];
  const playtestFrames = workspace?.playtestFrames || [];
  const styleMeta = getStyleMeta(field(detail, 'styleIndex', 'style_index'));
  const progress = Math.max(0, Math.min(100, Number(field(detail, 'progress') ?? 0)));

  return (
    <section className={`studio-shell ${!railOpen || !sortedBatchTasks.length ? 'rail-collapsed' : ''}`}>
      {/* LEFT RAIL: 20-GAME QUICK SWITCHER */}
      {railOpen && sortedBatchTasks.length > 0 && (
        <aside className="studio-rail" aria-label="同批次游戏快速切换">
          <div className="studio-rail-head">
            <span className="eyebrow">同批 {sortedBatchTasks.length} 款游戏</span>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => setRailOpen(false)}
              title="折叠游戏列表"
              aria-label="折叠游戏列表"
            >
              <PanelLeftClose size={15} />
            </Button>
          </div>
          <div className="studio-rail-list">
            {sortedBatchTasks.map((candidate, idx) => {
              const num = Number(field(candidate, 'gameNumber', 'game_number') ?? idx + 1);
              const meta = getStatusMeta(field(candidate, 'status', 'state'));
              const isCurrent = String(candidate.id) === id;
              const workerNo = field(candidate, 'workerNumber', 'worker_number');
              return (
                <button
                  type="button"
                  key={String(candidate.id || idx)}
                  className={`rail-game-item ${isCurrent ? 'is-current' : ''}`}
                  onClick={() => onSelectTask?.(candidate)}
                >
                  <i className={`rail-dot rail-dot-${meta.tone}`} />
                  <span className="rail-game-num">#{String(num).padStart(2, '0')}</span>
                  <span className="rail-game-copy">
                    <b>{ideaTitle(field(candidate, 'ideaDescription', 'title'), `Game-${num}`)}</b>
                    <span>
                      {workerNo != null ? `W${workerNo} · ` : ''}
                      {meta.label}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </aside>
      )}

      {/* CENTER PANE: CONVERSATION & EXECUTION STREAM */}
      <div className="studio-center">
        <div className="studio-topbar">
          <div className="studio-topbar-left">
            <Button variant="secondary" size="sm" onClick={onClose} title="返回 20 宫格矩阵 (Esc)">
              <ArrowLeft size={15} />
              返回矩阵
            </Button>
            {!railOpen && sortedBatchTasks.length > 0 && (
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => setRailOpen(true)}
                title="展开批次游戏列表"
                aria-label="展开批次游戏列表"
              >
                <PanelLeftOpen size={15} />
              </Button>
            )}
            <div className="studio-game-title">
              <div className="studio-game-title-row">
                <span className="studio-game-code">{gameCode}</span>
                <h2 title={title}>{title}</h2>
                <StatusBadge value={detail.status} />
              </div>
            </div>
          </div>

          <div className="studio-topbar-actions">
            {workspace?.hasPlayableIndex && workspace.exportUrl && (
              <Button asChild variant="primary" size="sm">
                <a href={workspace.exportUrl} download title="导出剥离所有过程报告的纯净游戏包 (.zip)">
                  <Download size={14} />
                  导出干净包 (.zip)
                </a>
              </Button>
            )}
            {canRetry && workspace?.hasPlayableIndex && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => void runStageRerun('critic_only')}
                  title="自动抓拍 4 帧 390×844 试玩截图，由主美/制作人视角挑刺精修后执行终审"
                >
                  <Camera size={14} />
                  抓拍4帧精修
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => void runStageRerun('audit_only')}
                  title="仅针对当前交付包执行构建与自动化合规审核修复"
                >
                  <Check size={14} />
                  立即终审
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void runStageRerun('develop_only')}
                  title="保留已生成的 2D/3D 素材，重跑换装打磨 + 4帧评审 + 终审"
                >
                  <RotateCcw size={14} />
                  保留素材重做换装
                </Button>
              </>
            )}
            {canRetry && !workspace?.hasPlayableIndex && (
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => void runStageRerun('full')}>
                <RotateCcw size={14} />
                全流程重跑
              </Button>
            )}
            {canCancel && (
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void runTaskAction('cancel')}>
                <Square size={13} />
                取消任务
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => {
                void refreshSession();
                void refreshWorkspace();
              }}
              title="同步最新状态"
              aria-label="同步最新状态"
            >
              <RefreshCw size={15} />
            </Button>
          </div>
        </div>

        <div className="studio-subbar">
          <div className="studio-tabs" role="tablist" aria-label="工作台视图">
            <button
              type="button"
              role="tab"
              aria-selected={centerTab === 'stream'}
              className={`studio-tab ${centerTab === 'stream' ? 'is-active' : ''}`}
              onClick={() => setCenterTab('stream')}
            >
              <MessageSquare size={14} />
              会话与执行流
              <Badge variant="secondary">{timeline.length}</Badge>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={centerTab === 'logs'}
              className={`studio-tab ${centerTab === 'logs' ? 'is-active' : ''}`}
              onClick={() => setCenterTab('logs')}
            >
              <FileText size={14} />
              阶段日志
              {legacyLogs.length > 0 && <Badge variant="secondary">{legacyLogs.length}</Badge>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={centerTab === 'spec'}
              className={`studio-tab ${centerTab === 'spec' ? 'is-active' : ''}`}
              onClick={() => setCenterTab('spec')}
            >
              <Sparkles size={14} />
              创意与审核报告
              {reports.length > 0 && <Badge variant="secondary">{reports.length}</Badge>}
            </button>
          </div>

          {centerTab === 'stream' && (
            <div className="stream-filter-group" role="group" aria-label="过滤执行事件">
              <button
                type="button"
                className={`stream-chip ${streamFilter === 'all' ? 'is-active' : ''}`}
                onClick={() => setStreamFilter('all')}
              >
                全部
              </button>
              <button
                type="button"
                className={`stream-chip ${streamFilter === 'chat' ? 'is-active' : ''}`}
                onClick={() => setStreamFilter('chat')}
              >
                仅对话
              </button>
              <button
                type="button"
                className={`stream-chip ${streamFilter === 'ops' ? 'is-active' : ''}`}
                onClick={() => setStreamFilter('ops')}
              >
                工具/状态
              </button>
            </div>
          )}
        </div>

        {(syncError || error || notice) && (
          <div className="studio-notices">
            {syncError && (
              <div role="alert" className="studio-notice studio-notice-error">
                <AlertCircle size={15} />
                <span>{syncError} · 正在重连同步</span>
              </div>
            )}
            {error && (
              <div role="alert" className="studio-notice studio-notice-error">
                <AlertCircle size={15} />
                <span>{error}</span>
                <Button variant="ghost" size="icon-xs" onClick={() => setError('')} aria-label="关闭错误">
                  ×
                </Button>
              </div>
            )}
            {notice && (
              <div role="status" className="studio-notice">
                <Check size={15} />
                <span>{notice}</span>
                <Button variant="ghost" size="icon-xs" onClick={() => setNotice('')} aria-label="关闭提示">
                  ×
                </Button>
              </div>
            )}
          </div>
        )}

        {centerTab === 'stream' ? (
          <>
            <div className="studio-stream" ref={streamRef} aria-live="polite">
              {visibleEvents.map((event) => {
                const kind = classifyEvent(event);

                if (kind === 'system') {
                  const raw = event.text || '';
                  const firstLineEnd = raw.indexOf('\n');
                  const firstLine = (firstLineEnd >= 0 ? raw.slice(0, firstLineEnd) : raw).trim();
                  const body = firstLineEnd >= 0 ? raw.slice(firstLineEnd + 1).trim() : '';
                  const stageName = firstLine.replace(/^工作流阶段[:：]\s*/, '');
                  return (
                    <details key={event.id} className="stage-prompt-card">
                      <summary>
                        <ChevronRight size={14} className="collapse-chevron" />
                        <Sparkles size={14} style={{ color: 'var(--accent)', flex: 'none' }} />
                        <span className="stage-prompt-title">
                          工作流阶段上下文 · {getStageLabel(stageName, stageName || '系统提示词')}
                        </span>
                        <span className="stage-prompt-hint">点击展开完整提示词</span>
                        <time style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)', flex: 'none' }}>
                          {formatShortTime(event.at)}
                        </time>
                      </summary>
                      <div className="stage-prompt-body">
                        <Markdown content={body || raw} />
                      </div>
                    </details>
                  );
                }

                if (kind === 'chat') {
                  const isUser = String(event.role).toLowerCase() === 'user';
                  return (
                    <article key={event.id} className={`msg-row ${isUser ? 'msg-row-user' : 'msg-row-agent'}`}>
                      <span className="msg-avatar">{isUser ? <UserRound size={15} /> : <Bot size={15} />}</span>
                      <div className="msg-body">
                        <div className="msg-meta">
                          <b>{isUser ? '你' : providerLabel}</b>
                          <time>{formatShortTime(event.at)}</time>
                        </div>
                        <div className="msg-bubble">
                          <Markdown content={event.text} />
                        </div>
                      </div>
                    </article>
                  );
                }

                if (kind === 'tool') {
                  const isRunning = event.status === 'in_progress' || event.status === 'running';
                  const isNonZero = event.status === 'failed' || String(event.type).toLowerCase() === 'stderr';
                  const toolLabel = event.toolName || event.type || 'tool';
                  const { preview, exitCode } = formatToolPreview(event.text || '', toolLabel);
                  const statusChip = isRunning
                    ? '执行中'
                    : exitCode !== null && exitCode !== 0
                      ? `exit ${exitCode}`
                      : isNonZero
                        ? '非零退出'
                        : '完成';
                  return (
                    <details key={event.id} className="inline-tool-card">
                      <summary>
                        <ChevronRight size={14} className="collapse-chevron" />
                        {toolLabel === 'shell' ? (
                          <Terminal size={13} style={{ flex: 'none', color: 'var(--text-muted)' }} />
                        ) : (
                          <Wrench size={13} style={{ flex: 'none', color: 'var(--text-muted)' }} />
                        )}
                        <span className="inline-tool-name">{toolLabel}</span>
                        <span className="inline-tool-preview" title={preview}>
                          {preview}
                        </span>
                        <Badge variant={isNonZero ? 'outline' : isRunning ? 'default' : 'secondary'}>{statusChip}</Badge>
                        <time style={{ fontSize: 11, color: 'var(--text-muted)', flex: 'none' }}>
                          {formatShortTime(event.at)}
                        </time>
                      </summary>
                      <pre>{event.text || '（无输出内容）'}</pre>
                    </details>
                  );
                }

                const milestone = formatStatusMilestone(event);
                const hasRichMarkdown = /(?:^|\n)\s*#{1,6}\s|\*\*|```/.test(milestone.text);

                if (hasRichMarkdown) {
                  return (
                    <div
                      key={event.id}
                      className={`inline-tool-card ${milestone.tone === 'error' ? 'is-error' : milestone.tone === 'warning' ? 'is-warning' : ''}`}
                      style={{ padding: '10px 14px' }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          marginBottom: 6,
                          fontSize: 11,
                          color: 'var(--text-muted)',
                        }}
                      >
                        <strong
                          style={{
                            color:
                              milestone.tone === 'error'
                                ? 'var(--danger)'
                                : milestone.tone === 'warning'
                                  ? 'var(--warning)'
                                  : 'var(--text-secondary)',
                          }}
                        >
                          {milestone.tone === 'error' ? '执行异常' : milestone.tone === 'warning' ? '环境提示' : '阶段状态'}
                        </strong>
                        <time>{formatShortTime(event.at)}</time>
                      </div>
                      <Markdown content={milestone.text} />
                    </div>
                  );
                }

                return (
                  <div
                    key={event.id}
                    className={`inline-status-row ${milestone.tone === 'error' ? 'is-error' : milestone.tone === 'warning' ? 'is-warning' : ''}`}
                    title={event.type === 'session' ? event.text : undefined}
                  >
                    <span className="inline-status-dot" />
                    <span>{milestone.text}</span>
                    <time style={{ flex: 'none' }}>{formatShortTime(event.at)}</time>
                  </div>
                );
              })}

              {!visibleEvents.length && (
                <div className="factory-empty" style={{ flex: 1 }}>
                  <Bot size={28} />
                  <strong>{loading ? '正在同步 Agent 会话事件…' : '当前视图暂无会话事件'}</strong>
                  <span>
                    {loading
                      ? '正在拉取增量消息与工具执行记录'
                      : '当 Agent 执行规划、调用工具生图、编写代码或手动续聊时，完整轨迹会实时内联展示在此。'}
                  </span>
                  {!loading && legacyLogs.length > 0 && (
                    <Button variant="secondary" size="sm" onClick={() => setCenterTab('logs')}>
                      查看 {legacyLogs.length} 条历史阶段日志 →
                    </Button>
                  )}
                </div>
              )}
            </div>

            <form className="studio-composer" ref={formRef} onSubmit={(e) => void submitMessage(e)}>
              <div className="composer-card">
                <textarea
                  rows={2}
                  aria-label="发送指令到当前游戏的 Agent Session"
                  value={draft}
                  disabled={busy || !connected || sendBlocked}
                  placeholder={sendBlocked ? inputHint : '输入补充要求或修复指令（Enter 发送，Shift+Enter 换行）…'}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      formRef.current?.requestSubmit();
                    }
                  }}
                />
                <div className="composer-toolbar">
                  <div className="composer-model-inline">
                    <Badge variant="outline">
                      <Bot size={12} />
                      {providerLabel}
                    </Badge>
                    <ModelSelectors
                      provider={provider}
                      model={model}
                      effort={effort}
                      onModel={setModel}
                      onEffort={setEffort}
                      disabled={busy || providerId === 'simulation'}
                    />
                  </div>
                  <div className="composer-right-controls">
                    <span style={{ fontSize: 11.5, color: connected ? 'var(--success)' : 'var(--warning)', whiteSpace: 'nowrap' }}>
                      ● {connected ? '实时同步' : '等待同步'}
                    </span>
                    {activeTurn && (
                      <Button
                        type="button"
                        variant="destructive"
                        size="xs"
                        disabled={busy}
                        onClick={() => void interruptTurn()}
                      >
                        <Square size={12} />
                        中断本轮
                      </Button>
                    )}
                    <Button
                      type="submit"
                      size="sm"
                      disabled={busy || !connected || sendBlocked || !draft.trim()}
                    >
                      <Send size={14} />
                      发送指令
                    </Button>
                  </div>
                </div>
              </div>
            </form>
          </>
        ) : centerTab === 'logs' ? (
          <div className="studio-scroll-pane" aria-label="任务日志">
            {legacyLogs.length ? (
              legacyLogs.map((log, index) => (
                <div key={String(log.id || index)} className="task-log-item">
                  <div className="task-log-head">
                    <Badge variant={log.level === 'error' ? 'destructive' : 'secondary'}>{asText(log.level, 'info')}</Badge>
                    <strong>{getStageLabel(log.stage || log.category, '系统')}</strong>
                    <span style={{ marginLeft: 'auto' }}>{formatDate(log.createdAt)}</span>
                  </div>
                  <Markdown content={asText(log.message, '')} />
                </div>
              ))
            ) : (
              <div className="factory-empty">
                <FileText size={22} />
                <strong>暂无任务日志</strong>
                <span>Worker 领取任务后的阶段输出会记录在此</span>
              </div>
            )}
          </div>
        ) : (
          <div className="studio-scroll-pane">
            <Card className="spec-card">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <h3>源创意玩法规范（#{asText(detail.ideaId)}）</h3>
                <Badge variant="default">{styleMeta.label}</Badge>
              </div>
              <div className="spec-md-container">
                <Markdown content={asText(field(detail, 'ideaDescription', 'idea_description'), '暂无描述')} />
              </div>
            </Card>

            <Card className="spec-card">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <h3>4 帧 390×844 真机试玩视觉走查</h3>
                <Badge variant={playtestFrames.length >= 4 ? 'default' : 'secondary'}>
                  {playtestFrames.length ? `${playtestFrames.length} 帧已抓拍` : '待 Stage 5 自动抓拍'}
                </Badge>
              </div>
              {playtestFrames.length > 0 ? (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                    gap: 10,
                    marginTop: 8,
                  }}
                >
                  {playtestFrames.map((frame) => (
                    <a
                      key={frame.id}
                      href={frame.url}
                      target="_blank"
                      rel="noreferrer"
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        padding: 8,
                        borderRadius: 10,
                        border: '1px solid var(--border)',
                        background: 'var(--bg-subtle)',
                        textDecoration: 'none',
                        color: 'inherit',
                      }}
                      title={`点击查看高清原图：${frame.label}`}
                    >
                      <div
                        style={{
                          aspectRatio: '9 / 16',
                          width: '100%',
                          borderRadius: 6,
                          overflow: 'hidden',
                          background: '#0b1020',
                        }}
                      >
                        <img
                          src={frame.url}
                          alt={frame.label}
                          loading="lazy"
                          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                        />
                      </div>
                      <strong style={{ fontSize: 12 }}>{frame.label}</strong>
                      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{formatBytes(frame.size)}</span>
                    </a>
                  ))}
                </div>
              ) : (
                <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                  流水线进入「⑤ 四帧截图主美评审」阶段（或点击上方「抓拍4帧精修」）时，无头浏览器会自动在 390×844 竖屏下运行游戏并抓拍「首页封面、开局3秒钩子、中段交互高潮、结算重开闭环」四张关键帧展示在此。
                </span>
              )}
            </Card>

            <Card className="spec-card report-viewer">
              <h3>灰盒博弈、主美挑刺与合规审核报告</h3>
              {reports.length > 0 ? (
                <>
                  <div className="report-tabs">
                    {reports.map((rep) => (
                      <Button
                        key={rep.path}
                        size="xs"
                        variant={activeReport?.path === rep.path ? 'primary' : 'secondary'}
                        onClick={() => setSelectedReportPath(rep.path)}
                      >
                        {rep.name}
                      </Button>
                    ))}
                  </div>
                  <div className="spec-md-container">
                    <Markdown
                      content={
                        activeReport?.path.endsWith('.json')
                          ? `\`\`\`json\n${reportContent}\n\`\`\``
                          : reportContent
                      }
                    />
                  </div>
                </>
              ) : (
                <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                  尚未生成构建或审核报告（完成构建或批次审核后会自动保存在 <code>reports/</code> 目录）。
                </span>
              )}
            </Card>

            {providerId && providerId !== 'simulation' && (
              <CatalogNote
                provider={provider}
                loading={catalog.loading}
                error={catalog.error}
                onRefresh={() => void catalog.refresh()}
              />
            )}
          </div>
        )}
      </div>

      {/* RIGHT PANE: 9:16 LIVE PREVIEW & ASSET GALLERY & METADATA */}
      <aside className="studio-inspector" aria-label="游戏预览与素材检查器">
        <div className="inspector-header" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={inspectorTab === 'stage'}
            className={`inspector-tab ${inspectorTab === 'stage' ? 'is-active' : ''}`}
            onClick={() => setInspectorTab('stage')}
          >
            <Smartphone size={14} />
            9:16 试玩
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={inspectorTab === 'assets'}
            className={`inspector-tab ${inspectorTab === 'assets' ? 'is-active' : ''}`}
            onClick={() => setInspectorTab('assets')}
          >
            <ImageIcon size={14} />
            素材 ({visualAssets.length + modelAssets.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={inspectorTab === 'files'}
            className={`inspector-tab ${inspectorTab === 'files' ? 'is-active' : ''}`}
            onClick={() => setInspectorTab('files')}
          >
            <FolderTree size={14} />
            文件 ({workspace?.files.length ?? 0})
          </button>
        </div>

        <div className="inspector-body">
          {inspectorTab === 'stage' ? (
            <>
              <div className="stage-toolbar">
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {workspace?.hasPlayableIndex ? '离线包已生成 · 可直接交互试玩' : `当前进度 ${progress}% · ${getStageLabel(detail.stage)}`}
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  {workspace?.hasPlayableIndex && workspace.previewUrl && (
                    <>
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => setIframeNonce((n) => n + 1)}
                        title="重新加载游戏画面"
                      >
                        <RefreshCw size={12} />
                        重载
                      </Button>
                      <Button asChild variant="secondary" size="xs">
                        <a href={workspace.previewUrl} target="_blank" rel="noreferrer" title="独立标签页打开">
                          <ExternalLink size={12} />
                          新窗口
                        </a>
                      </Button>
                    </>
                  )}
                </div>
              </div>

              <div className="phone-stage-wrap">
                <div className="phone-bezel">
                  <div className="phone-notch" />
                  <div className="phone-screen">
                    {workspace?.hasPlayableIndex && workspace.previewUrl ? (
                      <iframe
                        key={iframeNonce}
                        src={`${workspace.previewUrl}?v=${iframeNonce}`}
                        title={`${gameCode} 9:16 试玩预览`}
                        allow="autoplay"
                      />
                    ) : (
                      <div className="phone-placeholder">
                        {workspace?.posterUrl && (
                          <img src={workspace.posterUrl} alt="" className="phone-placeholder-poster" />
                        )}
                        <div className="phone-placeholder-content">
                          <Gamepad2 size={32} />
                          <strong>{gameCode} · 9:16 竖屏舞台</strong>
                          <span>
                            {workspace?.exists
                              ? '工作区已建立，等待编码阶段产出 index.html 后即可在此实时试玩。'
                              : '等待 Worker 领取任务并创建独立游戏目录。'}
                          </span>
                          <Badge variant="secondary">{styleMeta.short}</Badge>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </>
          ) : inspectorTab === 'assets' ? (
            visualAssets.length > 0 || modelAssets.length > 0 ? (
              <>
                {modelAssets.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
                    <strong style={{ fontSize: 12, color: 'var(--text-secondary)' }}>3D GLB 模型资产 ({modelAssets.length})</strong>
                    {modelAssets.map((m) => (
                      <a
                        key={m.path}
                        href={m.url}
                        target="_blank"
                        rel="noreferrer"
                        className="workspace-file-row"
                        title={`下载 ${m.path}`}
                      >
                        <span className="workspace-file-path" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <Box size={13} style={{ color: 'var(--accent)' }} />
                          {m.path}
                        </span>
                        <span className="workspace-file-size">{formatBytes(m.size)}</span>
                      </a>
                    ))}
                  </div>
                )}
                {selectedAsset && (
                  <div className="asset-spotlight">
                    <div className="checker-preview">
                      {selectedAsset.url ? (
                        <img src={selectedAsset.url} alt={selectedAsset.fileName} />
                      ) : (
                        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>未产出图像文件</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <strong style={{ fontSize: 13 }}>{selectedAsset.fileName}</strong>
                      <StatusBadge value={selectedAsset.status === 'generated' || selectedAsset.status === 'file' ? 'passed' : selectedAsset.status} />
                    </div>
                    {selectedAsset.prompt && <div className="asset-prompt-box">{selectedAsset.prompt}</div>}
                    {selectedAsset.error && (
                      <div className="factory-inline-error" style={{ fontSize: 11.5 }}>
                        {selectedAsset.error}
                      </div>
                    )}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        {selectedAsset.size != null ? formatBytes(selectedAsset.size) : selectedAsset.provider || ''}
                      </span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        {selectedAsset.url && (
                          <Button asChild variant="secondary" size="xs">
                            <a href={selectedAsset.url} target="_blank" rel="noreferrer">
                              <ExternalLink size={12} />
                              查看原图
                            </a>
                          </Button>
                        )}
                        {selectedAsset.canRegenerate && selectedAsset.recordId && (
                          <Button
                            variant="primary"
                            size="xs"
                            disabled={busy || !stopped}
                            onClick={() => void regenerateAsset(selectedAsset.recordId!)}
                            title={!stopped ? '请等待任务停止后再重生成单张素材' : '入队重新生成该素材并自动重建'}
                          >
                            <RotateCcw size={12} />
                            重生成
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                <div className="asset-grid">
                  {visualAssets.map((asset) => (
                    <button
                      type="button"
                      key={asset.key}
                      className={`asset-tile ${selectedAsset?.key === asset.key ? 'is-selected' : ''}`}
                      onClick={() => setSelectedAssetKey(asset.key)}
                    >
                      <div className="asset-tile-thumb">
                        {asset.url ? <img src={asset.url} alt="" loading="lazy" /> : <AlertCircle size={18} />}
                      </div>
                      <b title={asset.fileName}>{asset.fileName}</b>
                      <small>{asset.relativePath || asset.status}</small>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <div className="factory-empty">
                <ImageIcon size={22} />
                <strong>暂无已生成的视觉素材</strong>
                <span>棋盘格透明底预览支持直接检查 Sprite 是否存在白边、裁切残留与缩放锯齿</span>
              </div>
            )
          ) : (
            <>
              <dl className="meta-kv-list">
                <div className="meta-kv-row">
                  <dt>任务状态</dt>
                  <dd>{getStatusMeta(detail.status).label}</dd>
                </div>
                <div className="meta-kv-row">
                  <dt>当前阶段</dt>
                  <dd>{getStageLabel(detail.stage)}</dd>
                </div>
                <div className="meta-kv-row">
                  <dt>绑定 Agent</dt>
                  <dd>{providerLabel}</dd>
                </div>
                <div className="meta-kv-row">
                  <dt>Session ID</dt>
                  <dd className="mono-value">{asText(detail.sessionId, '尚未建立')}</dd>
                </div>
                <div className="meta-kv-row">
                  <dt>自动修复次数</dt>
                  <dd>{Number(field(detail, 'repairAttempts', 'repair_attempts') ?? 0)} / 3</dd>
                </div>
                <div className="meta-kv-row">
                  <dt>交付包目录名</dt>
                  <dd className="mono-value">{gameSlug || '待规划生成'}</dd>
                </div>
                <div className="meta-kv-row">
                  <dt>目录隔离架构</dt>
                  <dd>{workspace?.isolatedPackage ? '双层隔离 (package/<Slug>/ 纯净包 + work/)' : workspace?.location === 'archived' ? '正式归档区' : workspace?.location === 'staging' ? '暂存生产区 (.staging)' : '未创建'}</dd>
                </div>
                <div className="meta-kv-row">
                  <dt>工作路径</dt>
                  <dd className="mono-value">{asText(detail.workspacePath, '—')}</dd>
                </div>
              </dl>

              {workspace?.files.length ? (
                <div className="workspace-file-list">
                  {workspace.files.map((file) => (
                    <a
                      key={file.path}
                      href={file.url}
                      target="_blank"
                      rel="noreferrer"
                      className="workspace-file-row"
                      title={`打开 ${file.path}`}
                    >
                      <span className="workspace-file-path">{file.path}</span>
                      <span className="workspace-file-size">{formatBytes(file.size)}</span>
                    </a>
                  ))}
                </div>
              ) : (
                <div className="factory-empty" style={{ minHeight: 110 }}>
                  <FolderTree size={20} />
                  <span>目录内暂无可列出的文件</span>
                </div>
              )}
            </>
          )}
        </div>
      </aside>
    </section>
  );
}
