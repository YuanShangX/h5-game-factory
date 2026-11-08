import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, ArrowLeft, Bot, Check, ChevronDown, CircleDot, Clock3, FileText, FolderOpen, ListTree, MessageSquare, RefreshCw, RotateCcw, Send, Square, UserRound, Wrench } from 'lucide-react';
import { asText, field, formatDate, ideaTitle, request, Row } from './api';
import { CatalogNote, ModelSelectors, useAgentCatalogs } from './agent-catalog';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from './components/primitives';
import './session.css';

type SessionEvent = { id: number; type: string; text: string; at: string; role?: string; itemId?: string; status?: string; toolName?: string; turnId?: string; delta?: boolean };
type SessionPayload = { task?: Row; events?: SessionEvent[]; turns?: Row[]; activeTurn?: Row; provider?: Row | string; capabilities?: Row; nextCursor?: number; hasMore?: boolean };
const turnLabels: Record<string, string> = { queued: '等待执行', running: '执行中', cancelling: '正在中断', completed: '已完成', succeeded: '已完成', failed: '执行失败', cancelled: '已中断', interrupted: '已中断' };
const stageLabels: Record<string, string> = { queued: '等待开发', plan: '理解创意', assets: '素材生成', develop: '开发', developing: '开发中', repair: '修复', repairing: '自动修复中', build: '构建', building: '构建中', review: '审核', reviewing: '审核中', auditing: '审核中', session_running: 'Session 执行中', session_stopped: 'Session 已停止', session_input_queued: '输入等待执行', ready_for_review: '待整批审核', needs_attention: '需人工处理', cancelled: '已取消', passed: '审核通过' };
const showState = (value: unknown) => { const text = asText(value, '等待'); return turnLabels[text.toLowerCase()] || stageLabels[text.toLowerCase()] || text; };

function compactEvents(events: SessionEvent[]) {
  const output: SessionEvent[] = [];
  const itemPositions = new Map<string, number>();
  for (const event of events) {
    const key = event.itemId ? `${event.turnId || ''}:${event.itemId}:${event.type}` : '';
    const previous = key ? itemPositions.get(key) : undefined;
    if (previous !== undefined) {
      output[previous] = { ...output[previous], ...event, text: event.delta ? output[previous].text + event.text : event.text };
    } else {
      if (key) itemPositions.set(key, output.length);
      output.push(event);
    }
  }
  return output;
}

function SessionConversation({ events, loading, disabled, busy, inputHint, providerLabel, activeTurn, onSend, onInterrupt }: {
  events: SessionEvent[];
  loading: boolean;
  disabled: boolean;
  busy: boolean;
  inputHint: string;
  providerLabel: string;
  activeTurn?: Row;
  onSend: (text: string) => Promise<void>;
  onInterrupt: () => Promise<void>;
}) {
  const [draft, setDraft] = useState('');
  const transcript = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [events.length]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const message = draft.trim();
    if (!message || disabled || busy) return;
    await onSend(message);
    setDraft('');
  };

  return <>
    <div className="session-transcript" ref={transcript} aria-live="polite">
      {events.map((event) => {
        const user = event.role === 'user';
        return <article className={`session-message ${user ? 'session-message-user' : 'session-message-agent'}`} key={event.id}>
          <span className="session-message-avatar">{user ? <UserRound size={16} /> : <Bot size={16} />}</span>
          <div className="session-message-content"><div className="session-message-meta"><b>{user ? '你' : providerLabel}</b><time>{formatDate(event.at)}</time></div><div className="session-message-text">{event.text}</div></div>
        </article>;
      })}
      {!events.length && <div className="session-empty"><span className="session-empty-symbol"><Bot size={26} /></span><h2>{loading ? '正在读取会话' : 'Agent 会话'}</h2><p>{loading ? '正在同步当前游戏的执行消息。' : '当前游戏的消息、工具事件和执行结果会实时同步到这里。'}</p></div>}
    </div>
    <form className="session-composer" ref={form} onSubmit={(event) => void submit(event)}>
      <label className="session-composer-label" htmlFor="session-message-input">发送到当前游戏的 Agent Session</label>
      <textarea id="session-message-input" aria-label="Message input" value={draft} disabled={disabled || busy} placeholder={inputHint} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); form.current?.requestSubmit(); }
      }} />
      <div className="session-composer-footer"><span>{inputHint}</span><div className="session-composer-actions"><Button type="submit" disabled={disabled || busy || !draft.trim()}><Send size={14} />发送输入</Button>{activeTurn && <Button type="button" variant="outline" disabled={busy} onClick={() => void onInterrupt()}><Square size={13} />中断</Button>}</div></div>
    </form>
  </>;
}

export function SessionWorkspace({ task, onClose, onRefresh, onAction }: { task: Row; onClose: () => void; onRefresh: () => Promise<void>; onAction: (path: string) => Promise<unknown> }) {
  const id = String(task.id);
  const [detail, setDetail] = useState<Row>(task);
  const [payload, setPayload] = useState<SessionPayload>({});
  const [events, setEvents] = useState<SessionEvent[]>([]);
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [syncError, setSyncError] = useState('');
  const [notice, setNotice] = useState('');
  const [connected, setConnected] = useState(false);
  const [tab, setTab] = useState<'conversation' | 'logs'>('conversation');
  const [inspectorTab, setInspectorTab] = useState<'trace' | 'details'>('trace');
  const [selectedEventId, setSelectedEventId] = useState<number>();
  const [updatedAt, setUpdatedAt] = useState<Date>();
  const cursor = useRef(0);
  const pending = useRef(false);
  const alive = useRef(true);
  const catalog = useAgentCatalogs();
  const providerId = typeof payload.provider === 'string' ? payload.provider : payload.provider?.id || detail.sessionRuntime || detail.agentRuntime || '';
  const provider = catalog.providers.find((entry) => entry.id === providerId);
  const activeTurn = payload.activeTurn || (payload.turns || []).find((turn) => ['running', 'queued', 'cancelling'].includes(String(turn.status).toLowerCase()));
  const running = activeTurn && String(activeTurn.status).toLowerCase() === 'running';
  const timeline = useMemo(() => compactEvents(events), [events]);
  const conversationEvents = useMemo(() => timeline.filter((event) => event.type === 'message' && ['user', 'assistant'].includes(String(event.role || '').toLowerCase())), [timeline]);
  const traceGroups = useMemo(() => {
    const groups = new Map<string, SessionEvent[]>();
    for (const event of timeline) {
      const key = event.turnId || 'unlinked';
      groups.set(key, [...(groups.get(key) || []), event]);
    }
    return [...groups.entries()];
  }, [timeline]);
  const turns = payload.turns || [];
  const legacyLogs: Row[] = Array.isArray(detail.logs) ? detail.logs : [];
  const stopped = ['NEEDS_ATTENTION', 'FAILED', 'CANCELLED', 'PAUSED', 'QUEUED', 'READY_FOR_REVIEW'].includes(String(detail.status).toUpperCase()) && detail.workerNumber == null;
  const sendBlocked = payload.capabilities?.send === false || !stopped || !!activeTurn || provider?.available === false || Boolean(provider?.catalogError && !provider.models?.length) || providerId === 'simulation';
  const inputHint = payload.capabilities?.send === false ? '已通过审核或归档的成果只读。'
    : activeTurn ? '当前输入结束后可继续发送。'
      : !stopped ? '任务正在执行。等待当前步骤释放，或取消任务后再发送输入。'
        : provider?.available === false ? provider.reason || '本机 Agent 尚未就绪。'
          : provider?.catalogError && !provider.models?.length ? provider.catalogError
          : providerId === 'simulation' ? '模拟工作流不提供真实 Agent 对话。'
            : '输入结束后，点击“重新执行任务”继续构建与审核。';

  const refresh = useCallback(async () => {
    if (pending.current) return;
    pending.current = true;
    try {
      let more = true;
      while (more && alive.current) {
        const previousCursor = cursor.current;
        const result = await request<SessionPayload>(`/tasks/${encodeURIComponent(id)}/session?after=${previousCursor}`);
        if (!alive.current) return;
        setPayload(result);
        if (result.task) setDetail((previous) => ({ ...previous, ...result.task }));
        const incoming = Array.isArray(result.events) ? result.events : [];
        if (incoming.length) {
          cursor.current = Math.max(cursor.current, Number(result.nextCursor) || 0, ...incoming.map((event) => Number(event.id) || 0));
          setEvents((previous) => {
            const known = new Set(previous.map((event) => event.id));
            return [...previous, ...incoming.filter((event) => !known.has(event.id))].sort((a, b) => a.id - b.id);
          });
        }
        more = result.hasMore === true && cursor.current > previousCursor;
      }
      setConnected(true);
      setSyncError('');
      setUpdatedAt(new Date());
    } catch (cause) { if (alive.current) { setConnected(false); setSyncError(cause instanceof Error ? cause.message : '读取会话失败'); } }
    finally { pending.current = false; if (alive.current) setLoading(false); }
  }, [id]);

  useEffect(() => {
    alive.current = true;
    cursor.current = 0;
    void refresh();
    const refreshTask = () => request(`/tasks/${encodeURIComponent(id)}`).then((result) => { if (alive.current) setDetail((previous) => ({ ...previous, ...(result.task || result) })); }).catch(() => {});
    void refreshTask();
    const timer = window.setInterval(() => void refresh(), 2000);
    const logTimer = window.setInterval(() => void refreshTask(), 10000);
    return () => { alive.current = false; window.clearInterval(timer); window.clearInterval(logTimer); };
  }, [id, refresh]);
  const send = async (text: string) => {
    if (!text.trim() || busy || sendBlocked) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await request(`/tasks/${encodeURIComponent(id)}/session/messages`, { method: 'POST', body: JSON.stringify({ text: text.trim(), model, reasoningEffort: effort }) });
      setNotice(detail.sessionRuntime ? '输入已提交，将续接此游戏的 Session。完成后需重新执行构建与审核。' : '输入已提交，将为此游戏创建新的 SDK Session。完成后需重新执行构建与审核。');
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '发送失败'); }
    finally { setBusy(false); }
  };
  const interrupt = async () => {
    setBusy(true); setError('');
    try {
      await request(`/tasks/${encodeURIComponent(id)}/session/interrupt`, { method: 'POST', body: '{}' });
      setNotice('已请求中断当前会话执行。'); await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '中断失败'); }
    finally { setBusy(false); }
  };
  const taskAction = async (action: string) => {
    setBusy(true);
    try { await onAction(`/tasks/${id}/${action}`); await onRefresh(); await refresh(); }
    finally { setBusy(false); }
  };

  return <section className="session-workspace">
    <div className="session-heading"><Button variant="ghost" size="icon" className="icon-button session-back" onClick={onClose} aria-label="返回任务列表"><ArrowLeft size={19} /></Button><div><div className="eyebrow">AGENT WORKSPACE <span> / </span>Game-{String(detail.gameNumber || '').padStart(3, '0')}</div><h1>{ideaTitle(field(detail, 'title', 'name', 'ideaTitle', 'idea_title'), '游戏会话')}</h1></div><div className={`session-connection ${connected ? 'is-connected' : ''}`}><i />{loading ? '事件同步中' : connected ? '事件同步在线' : '同步已中断'}</div></div>
    <div className="session-layout">
      <Card className="session-main panel">
        <div className="session-toolbar">
          <div className="session-tabs" role="tablist" aria-label="会话视图">
            <button type="button" role="tab" aria-selected={tab === 'conversation'} className={tab === 'conversation' ? 'selected' : ''} onClick={() => setTab('conversation')}><MessageSquare size={15} />会话<Badge variant="secondary">{conversationEvents.length}</Badge></button>
            <button type="button" role="tab" aria-selected={tab === 'logs'} className={tab === 'logs' ? 'selected' : ''} onClick={() => setTab('logs')}><FileText size={15} />任务日志</button>
          </div>
          <span className="session-provider-tag"><Bot size={14} />{provider?.label || providerId || '待创建 Session'}</span>
          {activeTurn && <Badge variant="outline" className="session-running-badge">{running ? 'Agent 正在执行' : '输入已排队'}</Badge>}
          <Button variant="ghost" size="icon" className="icon-button" onClick={() => void refresh()} aria-label="刷新会话"><RefreshCw size={14} /></Button>
        </div>
        {(syncError || error || notice) && <div className="session-alerts">
          {syncError && <div role="alert" className="session-notice session-notice-error"><AlertCircle size={14} /><span>{syncError} · 正在自动重新连接</span></div>}
          {error && <div role="alert" className="session-notice session-notice-error"><AlertCircle size={14} /><span>{error}</span><Button variant="ghost" size="icon-xs" onClick={() => setError('')} aria-label="关闭错误">×</Button></div>}
          {notice && <div role="status" className="session-notice"><span>{notice}</span><Button variant="ghost" size="icon-xs" onClick={() => setNotice('')} aria-label="关闭提示">×</Button></div>}
        </div>}
        <CardContent className="session-thread" aria-label={inputHint}>
          {tab === 'logs' ? <div className="session-log-scroll" aria-label="任务日志">{legacyLogs.length ? legacyLogs.map((log, index) => <div className="session-history-log" key={log.id || index}><time>{formatDate(log.createdAt)}</time><span>{log.stage || log.category}</span><pre>{log.message}</pre></div>) : <div className="session-empty"><FileText size={28} /><h2>暂无任务日志</h2><p>开发、构建和审核的记录会出现在这里。</p></div>}</div> : <SessionConversation events={conversationEvents} loading={loading} disabled={busy || !connected || sendBlocked} busy={busy} inputHint={inputHint} providerLabel={provider?.label || providerId || 'Agent'} activeTurn={activeTurn} onSend={send} onInterrupt={interrupt} />}
        </CardContent>
      </Card>
      <aside className="session-inspector">
        <div className="session-inspector-tabs" role="tablist" aria-label="执行信息">
          <button type="button" role="tab" aria-selected={inspectorTab === 'trace'} className={inspectorTab === 'trace' ? 'selected' : ''} onClick={() => setInspectorTab('trace')}><ListTree size={15} />执行轨迹<Badge variant="secondary">{timeline.length}</Badge></button>
          <button type="button" role="tab" aria-selected={inspectorTab === 'details'} className={inspectorTab === 'details' ? 'selected' : ''} onClick={() => setInspectorTab('details')}><FileText size={15} />任务详情</button>
        </div>
        {inspectorTab === 'trace' ? <Card className="panel session-trace-panel" aria-label="Agent 执行轨迹">
          <CardHeader className="session-trace-header"><div><div className="panel-kicker">TRACE</div><CardTitle>执行事件</CardTitle></div><Badge variant={connected ? 'secondary' : 'outline'} className={connected ? 'trace-online' : ''}><i />{connected ? '同步在线' : '离线'}</Badge></CardHeader>
          <CardContent className="session-trace-content">
            <div className="session-trace-scroll">
              {loading ? <div className="trace-empty">正在同步事件…</div> : traceGroups.length ? traceGroups.map(([turnId, group]) => <section className="trace-turn" key={turnId}>
                <div className="trace-turn-heading"><span className="trace-turn-mark"><CircleDot size={13} /></span><b>{turnId === 'unlinked' ? '未关联回合' : turnId}</b><span>{group.length} 个事件</span></div>
                <ol className="trace-turn-events">{group.map((event) => {
                  const kind = String(event.role || event.type).toLowerCase();
                  const isTool = !!event.toolName || kind.includes('tool') || kind.includes('command') || kind === 'stdout' || kind === 'stderr';
                  const isError = kind === 'error' || event.status === 'failed';
                  const title = event.toolName || (kind.includes('reasoning') || kind.includes('thinking') ? 'Agent 摘要' : event.role === 'user' ? '用户输入' : event.type || '事件');
                  const isOpen = selectedEventId === event.id;
                  return <li key={event.id}><button type="button" aria-expanded={isOpen} className={`trace-event ${isOpen ? 'trace-event-selected' : ''} ${isError ? 'trace-event-error' : ''}`} onClick={() => setSelectedEventId(isOpen ? undefined : event.id)}>
                      <span className={`trace-event-icon ${isError ? 'trace-event-icon-error' : ''}`}>{isTool ? <Wrench size={13} /> : event.role === 'user' ? <MessageSquare size={13} /> : isError ? <AlertCircle size={13} /> : event.status === 'completed' || event.status === 'succeeded' ? <Check size={13} /> : <CircleDot size={13} />}</span>
                      <span className="trace-event-copy"><b>{title}</b><span>{event.text || event.type}</span><small>{formatDate(event.at)}</small></span>
                      {event.status && <Badge variant={isError ? 'destructive' : 'outline'}>{showState(event.status)}</Badge>}
                      <ChevronDown size={14} className="trace-event-chevron" />
                    </button>{isOpen && <div className="trace-event-details"><pre>{event.text || '等待事件输出…'}</pre><time>{formatDate(event.at)}{event.turnId ? ` · ${event.turnId}` : ''}</time></div>}</li>;
                })}</ol>
              </section>) : <div className="trace-empty"><ListTree size={20} /><b>暂无执行事件</b></div>}
            </div>
          </CardContent>
        </Card> : <>
        <Card className="panel session-info-panel"><div className="panel-kicker">SESSION</div><div className="session-info-title"><Bot size={19} /><h2>{provider?.label || providerId || 'Agent 待分配'}</h2></div><dl><div><dt>工作流状态</dt><dd>{showState(detail.status)}</dd></div><div><dt>当前阶段</dt><dd>{showState(detail.stage)}</dd></div><div><dt>Session ID</dt><dd className="session-code">{asText(detail.sessionId, '尚未创建')}</dd></div><div><dt>任务 ID</dt><dd className="session-code">{id}</dd></div><div><dt>Worker</dt><dd>{asText(field(detail, 'workerName'), '等待分配')}</dd></div><div><dt>修复次数</dt><dd>{asText(field(detail, 'repairCount'), '0')}</dd></div><div><dt>最近同步</dt><dd>{updatedAt?.toLocaleTimeString('zh-CN', { hour12: false }) || '—'}</dd></div></dl></Card>
        <Card className="panel session-info-panel"><div className="panel-kicker">NEXT INPUT</div><h2>下一次输入配置</h2><div className="session-model-fields"><ModelSelectors provider={provider} model={model} effort={effort} onModel={setModel} onEffort={setEffort} disabled={busy} /></div><CatalogNote provider={provider} loading={catalog.loading} error={catalog.error} onRefresh={() => void catalog.refresh()} /><p className="session-footnote">Session 绑定原 Agent。模型与推理选项只用于下一次手动输入，留空继承本机配置。</p></Card>
        <Card className="panel session-info-panel"><div className="panel-kicker">WORKSPACE</div><div className="session-path"><FolderOpen size={16} /><code>{asText(detail.workspacePath, '工作目录尚未建立')}</code></div><details className="session-idea"><summary>游戏创意<ChevronDown size={14} /></summary><p>{asText(field(detail, 'ideaDescription', 'description'), '暂无描述')}</p></details><div className="session-task-actions"><Button variant="secondary" className="button button-secondary" disabled={busy} onClick={() => void taskAction('retry')}><RotateCcw size={14} />重新执行任务</Button><Button variant="ghost" className="text-button session-cancel-task" disabled={busy} onClick={() => void taskAction('cancel')}><Square size={12} />取消游戏任务</Button></div></Card>
        {!!turns.length && <Card className="panel session-info-panel"><div className="panel-kicker">INPUT QUEUE</div><h2>最近输入</h2><div className="session-turn-list">{turns.slice(0, 8).map((turn) => <div key={turn.id}><span><Clock3 size={12} />{showState(turn.status)}</span><p>{asText(turn.prompt, '')}</p>{turn.error && <small>{turn.error}</small>}</div>)}</div></Card>}
        </>}
      </aside>
    </div>
  </section>;
}
