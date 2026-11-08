import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity, AlertCircle, Archive, ArrowDownToLine, Bot, Check, ChevronDown, Clock3, Cpu, Download, Lightbulb,
  FileText, FolderOpen, Gauge, Gamepad2, LayoutDashboard, ListChecks, Menu, Pause,
  Play, Plus, RefreshCw, Search, Settings,
  ShieldCheck, Sparkles, TerminalSquare, X,
} from 'lucide-react';
import { asText, field, formatDate, ideaTitle, object, request, Row, rows } from './api';
import { SessionWorkspace } from './SessionWorkspace';
import { IdeasLibrary } from './IdeasLibrary';
import { CatalogNote, ModelSelectors, useAgentCatalogs } from './agent-catalog';
import { Alert, AlertDescription, Avatar, AvatarFallback, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './components/primitives';

type Page = 'dashboard' | 'batches' | 'tasks' | 'workers' | 'logs' | 'ideas' | 'settings';
const nav: { id: Page; label: string; icon: typeof LayoutDashboard }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'batches', label: '批次管理', icon: Archive },
  { id: 'tasks', label: '任务管理', icon: ListChecks },
  { id: 'workers', label: 'Worker 管理', icon: Cpu },
  { id: 'logs', label: '日志中心', icon: TerminalSquare },
  { id: 'ideas', label: '创意库', icon: Lightbulb },
  { id: 'settings', label: '设置', icon: Settings },
];

const labels: Record<string, string> = {
  queued: '等待开发', pending: '等待开发', waiting: '等待开发', allocated: '等待开发',
  developing: '开发中', running: '开发中', in_progress: '开发中', asset_generation: '素材生成中',
  generating_assets: '素材生成中', building: '构建中', auditing: '审核中', reviewing: '审核中',
  repairing: '自动修复中', retrying: '自动修复中', passed: '审核通过', approved: '审核通过',
  completed: '已完成', failed: '失败', needs_attention: '需要人工处理', manual: '需要人工处理',
  paused: '已暂停', waiting_for_worker: '等待开发', idle: '空闲',
  waiting_development: '等待开发', needs_manual: '需要人工处理',
  ready_for_review: '待批审核',
  cancelled: '已取消',
};

function Status({ value }: { value: unknown }) {
  const raw = asText(value, 'unknown').toLowerCase();
  const label = labels[raw] || (raw === 'unknown' ? '未知' : raw.replaceAll('_', ' '));
  const tone = ['passed', 'approved', 'completed', 'succeeded'].includes(raw) ? 'success'
    : ['failed', 'needs_attention', 'manual', 'error'].includes(raw) ? 'error'
      : ['developing', 'running', 'in_progress', 'building', 'auditing', 'reviewing', 'asset_generation', 'generating_assets', 'repairing', 'retrying'].includes(raw) ? 'active'
        : ['paused'].includes(raw) ? 'warning' : 'neutral';
  const variant = tone === 'error' ? 'destructive' : tone === 'active' ? 'default' : 'secondary';
  return <Badge variant={variant} className={`factory-status factory-status-${tone}`}><i />{label}</Badge>;
}

function Empty({ title = '暂无记录', detail }: { title?: string; detail?: string }) {
  return <div className="factory-empty"><FileText size={18} /><strong>{title}</strong>{detail && <span>{detail}</span>}</div>;
}

function FilterSelect({ value, placeholder, options, onChange, className = '' }: {
  value: string; placeholder: string; options: { value: string; label: string }[]; onChange: (value: string) => void; className?: string;
}) {
  return <Select value={value || '__all__'} onValueChange={(next) => onChange(next === '__all__' ? '' : next)}>
    <SelectTrigger className={`factory-select ${className}`}><SelectValue placeholder={placeholder} /></SelectTrigger>
    <SelectContent><SelectItem value="__all__">{placeholder}</SelectItem>{options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
  </Select>;
}

function App() {
  const [page, setPage] = useState<Page>('dashboard');
  const [mobileNav, setMobileNav] = useState(false);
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
  const [selectedTask, setSelectedTask] = useState<Row | null>(null);
  const [taskStatus, setTaskStatus] = useState('');
  const [batchFilter, setBatchFilter] = useState('');
  const [logStage, setLogStage] = useState('');
  const [logWorker, setLogWorker] = useState('');
  const [query, setQuery] = useState('');
  const [toast, setToast] = useState('');

  const refresh = useCallback(async () => {
    const calls = await Promise.allSettled([
      request('/dashboard'), request('/batches'), request('/tasks'), request('/workers'), request('/logs'), request('/settings'),
    ]);
    const failed = calls.every((x) => x.status === 'rejected');
    setConnection(failed ? 'offline' : 'online');
    if (!failed) {
      const value = (index: number) => calls[index].status === 'fulfilled' ? calls[index].value : undefined;
      if (value(0) !== undefined) {
        const payload = object(value(0));
        setDashboard({ ...payload, ...object(payload.stats), currentBatch: payload.currentBatch || payload.current_batch, activity: payload.activity });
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
    stream.onmessage = () => { void refresh(); };
    const timer = window.setInterval(refresh, 15000);
    return () => { stream.close(); window.clearInterval(timer); };
  }, [refresh]);
  useEffect(() => {
    const navigate = (event: Event) => {
      const target = (event as CustomEvent<Page>).detail;
      if (nav.some((item) => item.id === target)) { setSelectedTask(null); setPage(target); }
    };
    const openTask = (event: Event) => {
      const task = (event as CustomEvent<Row>).detail;
      if (task) setSelectedTask(task);
    };
    window.addEventListener('factory-navigate', navigate);
    window.addEventListener('factory-open-task', openTask);
    return () => {
      window.removeEventListener('factory-navigate', navigate);
      window.removeEventListener('factory-open-task', openTask);
    };
  }, []);
  useEffect(() => { if (!toast) return; const timer = window.setTimeout(() => setToast(''), 3200); return () => window.clearTimeout(timer); }, [toast]);

  const pageTitle = selectedTask ? 'Agent Session' : nav.find((item) => item.id === page)?.label || 'Dashboard';
  const currentBatch = field(dashboard, 'currentBatch', 'current_batch') || batches.find((b) => ['running', 'in_progress', 'paused', 'needs_attention'].includes(String(field(b, 'status', 'state')).toLowerCase())) || batches[0];
  const runMode = asText(dashboard.simulation === true ? 'simulation' : field(dashboard, 'runtimeMode', 'runtime_mode') || settings.runtimeMode || settings.runtime_mode || settings.agentRuntime || settings.agent_runtime, 'simulation').toLowerCase().replaceAll('_', '-');

  const act = async (path: string, method = 'POST', body?: Row) => {
    setBusy(true);
    try {
      const result = await request(path, { method, body: body ? JSON.stringify(body) : undefined });
      await refresh();
      setToast(result?.message || '操作已提交');
      return result;
    } catch (err) {
      setToast(err instanceof Error ? err.message : '操作失败');
      return undefined;
    } finally { setBusy(false); }
  };

  const startProduction = async () => {
    if (busy) return;
    const result = await act('/production/start', 'POST');
    if (result) setPage('batches');
  };

  return <div className="app-shell">
    <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
      <div className="brand"><div className="brand-mark"><Gamepad2 size={20} /></div><div><b>H5 Game Factory</b><span>生产控制台</span></div><Button variant="ghost" size="icon" className="mobile-close" onClick={() => setMobileNav(false)} aria-label="关闭导航"><X size={18} /></Button></div>
      <div className="side-label">工作区</div>
      <nav>{nav.map((item) => <Button variant="ghost" key={item.id} className={`nav-item ${(selectedTask ? item.id === 'tasks' : page === item.id) ? 'nav-active' : ''}`} onClick={() => { setSelectedTask(null); setPage(item.id); setMobileNav(false); }}><item.icon size={18} /><span>{item.label}</span>{item.id === 'tasks' && tasks.some((task) => ['failed', 'needs_attention'].includes(String(field(task, 'status', 'state')))) && <i className="nav-alert" />}</Button>)}</nav>
      <div className="sidebar-bottom">
        <div className="service-state"><span className={`service-dot service-${connection}`} /><div><b>{connection === 'online' ? '服务已连接' : connection === 'loading' ? '正在连接' : '服务未连接'}</b><span>{lastRefresh ? `更新于 ${lastRefresh.toLocaleTimeString('zh-CN', { hour12: false })}` : '本机 API 服务'}</span></div><Button variant="ghost" size="icon" className="shell-icon-button" onClick={() => void refresh()} title="刷新数据" aria-label="刷新数据"><RefreshCw size={15} /></Button></div>
        <div className="user-row"><Avatar className="user-avatar"><AvatarFallback>HF</AvatarFallback></Avatar><div><b>Factory Admin</b><span>本地工作区</span></div><ChevronDown size={15} className="muted" /></div>
      </div>
    </aside>
    {mobileNav && <Button variant="ghost" className="mobile-scrim" onClick={() => setMobileNav(false)} aria-label="关闭导航" />}
    <main className="main-area">
      <header className="topbar"><Button variant="ghost" size="icon" className="mobile-menu" onClick={() => setMobileNav(true)} aria-label="打开导航"><Menu size={20} /></Button><div className="breadcrumbs"><span>H5 Game Factory</span><span className="slash">/</span><b>{pageTitle}</b></div><div className="top-actions"><Badge variant="outline" className={`mode-pill ${runMode.includes('sim') || runMode.includes('mock') ? 'mode-sim' : 'mode-live'}`}><span />Agent · {runMode.includes('sim') || runMode.includes('mock') ? '模拟' : '本机 CLI'}</Badge><Badge variant="outline" className="mode-pill mode-sim" title="当前批次使用设置页中选择的素材生成方式"><span />素材 · {String(field(settings, 'assetProvider', 'asset_provider') || 'codex-imagegen') === 'skills-image2' ? 'skills-image2' : 'Codex ImageGen'}</Badge><Button variant="ghost" size="icon" className="shell-icon-button" onClick={() => void refresh()} title="刷新数据" aria-label="刷新数据"><RefreshCw size={16} /></Button></div></header>
      {error && <Alert className="connection-banner"><AlertCircle size={16} /><AlertDescription>{error}。请检查 API 服务及数据库状态。<Button variant="link" className="text-button" onClick={() => void refresh()}>重试</Button></AlertDescription></Alert>}
      <div className={`page-content ${selectedTask ? 'session-page-content' : ''}`}>
        {selectedTask ? <SessionWorkspace key={selectedTask.id} task={selectedTask} onClose={() => { setSelectedTask(null); setPage('tasks'); }} onRefresh={refresh} onAction={act} /> : <>
        {page === 'dashboard' && <Dashboard dashboard={dashboard} batches={batches} tasks={tasks} workers={workers} logs={logs.length ? logs : rows(dashboard.activity)} currentBatch={currentBatch} connection={connection} busy={busy} onStart={startProduction} onPause={() => void act('/production/pause')} onResume={() => void act('/production/resume')} onOpenTasks={() => setPage('tasks')} onOpenBatch={() => setPage('batches')} />}
        {page === 'batches' && <Batches batches={batches} onOpenTasks={(id: string) => { setBatchFilter(id); setPage('tasks'); }} onStart={startProduction} onRefresh={refresh} busy={busy} />}
        {page === 'tasks' && <Tasks tasks={tasks} batches={batches} status={taskStatus} batchId={batchFilter} query={query} onStatus={setTaskStatus} onBatch={setBatchFilter} onQuery={setQuery} onSelect={setSelectedTask} />}
        {page === 'workers' && <Workers workers={workers} tasks={tasks} />}
        {page === 'logs' && <Logs logs={logs} batches={batches} tasks={tasks} stage={logStage} batchId={batchFilter} workerNumber={logWorker} query={query} onStage={setLogStage} onBatch={setBatchFilter} onWorker={setLogWorker} onQuery={setQuery} />}
        {page === 'ideas' && <IdeasLibrary />}
        {page === 'settings' && <SettingsPage settings={settings} onSave={(value: Row) => act('/settings', 'PATCH', value)} onRefresh={refresh} busy={busy} />}
        </>}
      </div>
    </main>
    {toast && <div className="toast" role="status"><Check size={16} />{toast}</div>}
  </div>;
}

function Dashboard({ dashboard, tasks, workers, logs, currentBatch, connection, busy, onStart, onPause, onResume, onOpenBatch }: any) {
  const metrics = [
    { label: '累计游戏任务', value: field(dashboard, 'totalGames', 'gamesProduced', 'games_produced') ?? tasks.filter((t: Row) => ['passed', 'approved', 'completed'].includes(String(field(t, 'status', 'state')))).length, icon: Gamepad2, color: 'teal' },
    { label: '当前批次', value: field(currentBatch, 'code', 'name', 'batchNumber', 'batch_no') || (currentBatch ? '进行中' : '—'), icon: Archive, color: 'cyan' },
    { label: '待处理任务', value: field(dashboard, 'queued', 'pendingTasks', 'waitingTasks', 'pending_tasks') ?? tasks.filter((t: Row) => ['queued', 'pending', 'waiting', 'allocated'].includes(String(field(t, 'status', 'state')))).length, icon: Clock3, color: 'amber' },
    { label: '正在开发', value: field(dashboard, 'developing', 'activeTasks', 'developingTasks', 'active_tasks') ?? tasks.filter((t: Row) => ['developing', 'running', 'in_progress', 'building', 'auditing', 'reviewing'].includes(String(field(t, 'status', 'state')))).length, icon: Bot, color: 'blue' },
    { label: '审核通过', value: field(dashboard, 'passed', 'passedTasks', 'approvedTasks', 'passed_tasks') ?? tasks.filter((t: Row) => ['passed', 'approved', 'completed'].includes(String(field(t, 'status', 'state')))).length, icon: ShieldCheck, color: 'green' },
    { label: '失败 / 需处理', value: field(dashboard, 'failed', 'failedTasks', 'failed_tasks') ?? tasks.filter((t: Row) => ['failed', 'needs_attention'].includes(String(field(t, 'status', 'state')))).length, icon: AlertCircle, color: 'red' },
  ];
  const batchStatus = String(field(currentBatch, 'status', 'state') || '').toLowerCase();
  const batchName = asText(field(currentBatch, 'code', 'name', 'batchNumber', 'batch_no'), '尚无生产批次');
  const total = Number(field(currentBatch, 'targetCount', 'targetGames', 'target_count') ?? 20);
  const counts = field(currentBatch, 'counts') || {};
  const completed = Number(field(currentBatch, 'completedCount', 'completedGames', 'completed_count') ?? counts.PASSED ?? counts.COMPLETED ?? 0);
  const progress = total ? Math.min(100, Math.round(completed / total * 100)) : 0;
  const batchId = asText(field(currentBatch, 'id'), '');
  const batchTasks = tasks.filter((task: Row) => asText(field(task, 'batchId', 'batch_id'), '') === batchId);
  const taskCounts: Row = batchTasks.reduce((result: Row, task: Row) => {
    const state = asText(field(task, 'status', 'state'), 'UNKNOWN').toUpperCase();
    result[state] = (result[state] || 0) + 1;
    return result;
  }, {});
  const count = (...states: string[]) => states.reduce((n, state) => n + Number(taskCounts[state] || 0), 0);
  const queued = count('QUEUED', 'PENDING', 'WAITING');
  const developing = count('DEVELOPING', 'ASSET_GENERATION');
  const building = count('BUILDING');
  const readyForReview = count('READY_FOR_REVIEW');
  const auditing = count('AUDITING', 'REVIEWING');
  const pendingReview = readyForReview + auditing;
  const repairing = count('REPAIRING', 'RETRYING');
  const passed = count('PASSED', 'APPROVED', 'COMPLETED');
  const failed = count('FAILED');
  const needsAttention = count('NEEDS_ATTENTION', 'NEEDS_MANUAL');
  const developmentComplete = batchTasks.filter((task: Row) => Boolean(field(task, 'developedAt', 'developed_at'))).length;
  const pipelineStage = asText(field(currentBatch, 'pipelineStage', 'pipeline_stage'), '').toLowerCase();
  const currentPhase = needsAttention > 0 ? 'attention' : repairing ? 'repair' : batchStatus === 'completed' ? 'complete' : pipelineStage || (pendingReview ? 'review' : building ? 'build' : developing || queued ? 'development' : 'development');
  const supervisorStatus = asText(field(currentBatch, 'supervisorStatus', 'supervisor_status'), 'unknown').toLowerCase();
  const supervisorHeartbeat = field(currentBatch, 'supervisorHeartbeatAt', 'supervisor_heartbeat_at');
  const supervisorError = field(currentBatch, 'supervisorLastError', 'supervisor_last_error');
  const recoveryEvents = logs.filter((log: Row) => ['recovery', 'supervisor', 'reconciliation'].includes(String(field(log, 'category', 'type') || '').toLowerCase()));
  const lastRecovery = recoveryEvents[0];
  const maxRepairs = Number(field(dashboard, 'maxRepairAttempts', 'max_repair_attempts') ?? 3);
  return <>
    <div className="page-heading"><div><div className="eyebrow"><span className="eyebrow-line" />生产概览</div><h1>Dashboard</h1><p>生产队列与批次运行状态</p></div><div className="heading-actions">{batchStatus === 'running' || batchStatus === 'in_progress' ? <Button variant="outline" onClick={onPause} disabled={busy}><Pause size={16} />暂停队列</Button> : batchStatus === 'paused' ? <Button variant="outline" onClick={onResume} disabled={busy}><Play size={16} />恢复队列</Button> : null}<Button onClick={onStart} disabled={busy}><Plus size={17} />启动生产</Button></div></div>
    <section className="metric-grid">{metrics.map((item: any) => <Card size="sm" className="metric" key={item.label}><CardContent className="metric-content"><div className="metric-top"><span>{item.label}</span><div className={`metric-icon metric-${item.color}`}><item.icon size={17} /></div></div><div className="metric-value">{asText(item.value)}</div><div className="metric-foot">{item.label === '当前批次' ? <>批次状态 <Status value={field(currentBatch, 'status', 'state') || 'idle'} /></> : item.label === '正在开发' ? <span>最多 {field(dashboard, 'maxConcurrency', 'max_concurrency') ?? 3} 个并发 Worker</span> : item.label === '失败 / 需处理' ? <span>等待修复或人工处理</span> : <span>生产工作区总计</span>}</div></CardContent></Card>)}</section>
    <section className="dashboard-grid">
      <Card className="dashboard-card batch-panel"><CardHeader className="panel-header"><div><div className="panel-kicker">BATCH OVERVIEW</div><CardTitle>当前批次</CardTitle></div><Button variant="link" className="link-button" onClick={onOpenBatch}>全部批次 <span>→</span></Button></CardHeader>
        <CardContent className="batch-content">{currentBatch ? <><div className="batch-title-row"><div><h3>{batchName}</h3><span>创建于 {formatDate(field(currentBatch, 'createdAt', 'created_at'))}</span></div><Status value={field(currentBatch, 'status', 'state')} /></div><div className="progress-meta"><span>已审核通过</span><b>{completed}<small> / {total} 个游戏</small></b></div><div className="progress-track"><i style={{ width: `${progress}%` }} /></div><div className="batch-bottom"><span><Check size={14} />{Number(field(currentBatch, 'passedCount', 'passed_count') ?? completed)} 通过</span><span><Clock3 size={14} />{Math.max(0, total - completed)} 待完成</span><span><Activity size={14} />{workers.filter((w: Row) => field(w, 'currentTask', 'current_task')).length} Worker 活跃</span></div></> : <div className="batch-empty"><div className="batch-empty-mark"><Archive size={21} /></div><div><b>尚无运行中的批次</b><span>从创意库分配游戏并启动生产</span></div><Button size="sm" onClick={onStart} disabled={busy}><Plus size={15} />启动生产</Button></div>}</CardContent>
      </Card>
      <Card className="dashboard-card workers-panel"><CardHeader className="panel-header"><div><div className="panel-kicker">WORKER POOL</div><CardTitle>Worker 状态</CardTitle></div><Button variant="link" className="link-button" onClick={() => window.dispatchEvent(new CustomEvent('factory-navigate', { detail: 'workers' }))}>管理 Workers <span>→</span></Button></CardHeader><CardContent className="worker-content"><div className="worker-list">{workers.length ? workers.slice(0, 3).map((worker: Row, index: number) => <WorkerRow key={worker.id || index} worker={worker} index={index} />) : <Empty title="Worker 尚未启动" detail="服务启动后将在此显示运行状态" />}</div><div className="worker-footer"><span><span className="live-dot" />并发上限</span><strong>{field(dashboard, 'maxConcurrency', 'max_concurrency') ?? 3} Workers</strong></div></CardContent></Card>
    </section>
    {currentBatch && <BatchPipeline batchName={batchName} batchTasks={batchTasks} total={total} queued={queued} developing={developing} building={building} readyForReview={readyForReview} pendingReview={pendingReview} auditing={auditing} repairing={repairing} passed={passed} failed={failed} needsAttention={needsAttention} developmentComplete={developmentComplete} progress={progress} currentPhase={currentPhase} maxRepairs={maxRepairs} onOpenTasks={() => window.dispatchEvent(new CustomEvent('factory-navigate', { detail: 'tasks' }))} />}
    <SupervisorPanel status={supervisorStatus} heartbeat={supervisorHeartbeat} error={supervisorError} lastRecovery={lastRecovery} connection={connection} />
    <Card className="factory-card activity-panel"><CardHeader className="panel-header"><div><div className="panel-kicker">RECENT EVENTS</div><CardTitle>最近生产活动</CardTitle></div><Button variant="link" className="link-button" onClick={() => window.dispatchEvent(new CustomEvent('factory-navigate', { detail: 'logs' }))}>查看全部日志 <span>→</span></Button></CardHeader>{logs.length ? <Table className="factory-data-table"><TableHeader><TableRow><TableHead>时间</TableHead><TableHead>事件</TableHead><TableHead>游戏任务</TableHead><TableHead>Worker</TableHead><TableHead>阶段</TableHead><TableHead>状态</TableHead></TableRow></TableHeader><TableBody>{logs.slice(0, 6).map((log: Row, index: number) => <LogRow key={log.id || index} log={log} />)}</TableBody></Table> : <CardContent><Empty title="暂无生产活动" detail="工作流事件会显示在这里" /></CardContent>}</Card>
  </>;
}

function BatchPipeline({ batchName, batchTasks, total, queued, developing, building, readyForReview, pendingReview, auditing, repairing, passed, failed, needsAttention, developmentComplete, progress, currentPhase, maxRepairs, onOpenTasks }: any) {
  const steps = [
    { id: 'allocation', label: '创意分配', detail: `${batchTasks.length} / ${total} 已锁定` },
    { id: 'development', label: '游戏开发', detail: `${developmentComplete} / ${total} 完成开发` },
    { id: 'build', label: '构建检查', detail: `${building} 个构建中` },
    { id: 'review', label: '批次审核', detail: pendingReview ? `${readyForReview} 待审核 · ${auditing} 审核中` : `${passed} 个已通过审核` },
    { id: 'repair', label: '自动修复', detail: repairing ? `${repairing} 个修复中` : `最多 ${maxRepairs} 次重试` },
    { id: 'archive', label: '成果归档', detail: passed === total ? '可归档' : `${passed} / ${total} 可交付` },
  ];
  const allDeveloped = total > 0 && developmentComplete === total;
  const allPassed = total > 0 && passed === total;
  const effectivePhase = currentPhase === 'attention' ? (allDeveloped ? 'review' : 'development') : currentPhase;
  const completedSteps: Record<string, boolean> = {
    allocation: total > 0 && batchTasks.length === total,
    development: allDeveloped,
    build: allDeveloped,
    review: allPassed,
    repair: allPassed && repairing === 0,
    archive: currentPhase === 'complete',
  };
  const statusFor = (task: Row) => String(field(task, 'status', 'state') || 'QUEUED').toLowerCase();
  const titleFor = (task: Row | undefined, index: number) => task
    ? `${String(field(task, 'status', 'state') || 'QUEUED')} · ${field(task, 'stage') || 'queued'} · ${Number(field(task, 'progress') || 0)}% · 自动修复 ${Number(field(task, 'repairAttempts', 'repair_attempts') || 0)}/${maxRepairs}`
    : `Game-${String(index + 1).padStart(3, '0')} · 等待分配`;
  return <Card className="factory-card pipeline-panel">
    <CardHeader className="pipeline-header"><div><div className="panel-kicker">BATCH PRODUCTION FLOW · {batchName}</div><CardTitle>批次阶段与 {total} 个游戏进度</CardTitle></div><div className="pipeline-summary"><div><b>{passed}</b><span> / {total} 审核通过</span></div><Button variant="link" className="link-button" onClick={onOpenTasks}>任务明细 <span>→</span></Button></div></CardHeader>
    <CardContent className="pipeline-content">
    <div className="pipeline-steps">{steps.map((step, index) => {
      const done = completedSteps[step.id];
      const current = step.id === effectivePhase && !done;
      return <div className={`pipeline-step ${done ? 'step-done' : ''} ${current ? 'step-current' : ''} ${currentPhase === 'attention' && current ? 'step-error' : ''}`} key={step.id}><div className="step-index">{done ? <Check size={13} /> : index + 1}</div><div className="step-copy"><b>{step.label}</b><span>{step.detail}</span></div></div>;
    })}</div>
    <div className="pipeline-progress-row"><div><b>游戏审核进度</b><span>开发 {developing} · 构建 {building} · 待审核 {pendingReview} · 修复 {repairing} · 异常 {failed + needsAttention}</span></div><div className="pipeline-progress"><div className="progress-track"><i style={{ width: `${progress}%` }} /></div><b>{progress}%</b></div></div>
    <div className="game-progress-grid">{Array.from({ length: total }, (_, index) => {
      const task = batchTasks.find((candidate: Row) => Number(field(candidate, 'gameNumber', 'game_number')) === index + 1);
      const status = task ? statusFor(task) : 'queued';
      return <button type="button" key={index} className={`game-progress-tile tile-${status}`} title={titleFor(task, index)} aria-label={titleFor(task, index)} onClick={() => task && window.dispatchEvent(new CustomEvent('factory-open-task', { detail: task }))}><span>{String(index + 1).padStart(2, '0')}</span>{status === 'passed' && <Check size={11} />}</button>;
    })}</div>
    <div className="pipeline-legend"><span><i className="legend-queued" />排队 {queued}</span><span><i className="legend-active" />开发 / 构建 {developing + building}</span><span><i className="legend-review" />待审核 {pendingReview}</span><span><i className="legend-repair" />修复中 {repairing}</span><span><i className="legend-passed" />通过 {passed}</span><span><i className="legend-failed" />失败 / 人工 {failed + needsAttention}</span></div>
    </CardContent>
  </Card>;
}

function SupervisorPanel({ status, heartbeat, error, lastRecovery, connection }: any) {
  const stale = heartbeat && Date.now() - new Date(String(heartbeat)).getTime() > 90_000;
  const visualStatus = stale && ['running', 'active', 'healthy', 'ok'].includes(String(status).toLowerCase()) ? 'stale' : String(status).toLowerCase();
  const label: Record<string, string> = { running: '监督审核中', waiting: '等待待审游戏', idle: '等待批次进入审核', complete: '监督审核完成', needs_attention: '需要人工处理', stale: '心跳超时', unknown: connection === 'online' ? '状态字段缺失' : '后端未连接' };
  const recoveryMessage = lastRecovery ? asText(field(lastRecovery, 'message', 'detail'), '恢复事件已记录') : '暂无恢复事件';
  const isBad = ['needs_attention', 'stale'].includes(visualStatus) || Boolean(error);
  return <Card className="factory-card supervisor-panel"><CardHeader className="panel-header"><div><div className="panel-kicker">SUPERVISOR & RECOVERY</div><CardTitle>监督器与异常恢复</CardTitle></div><Badge variant={isBad ? 'destructive' : ['running', 'complete'].includes(visualStatus) ? 'default' : 'secondary'}>{label[visualStatus] || visualStatus.replaceAll('_', ' ')}</Badge></CardHeader><CardContent><div className="supervisor-grid"><div className="supervisor-cell"><span>监督器心跳</span><b>{formatDate(heartbeat)}</b><small>{stale ? '超过 90 秒未更新' : heartbeat ? '最近一次状态更新' : '等待后端报告心跳'}</small></div><div className="supervisor-cell"><span>最近恢复 / 协调事件</span><b title={recoveryMessage}>{recoveryMessage}</b><small>{lastRecovery ? formatDate(field(lastRecovery, 'createdAt', 'created_at')) : '服务重启恢复记录将在此显示'}</small></div><div className="supervisor-cell"><span>监督器异常</span><b className={isBad ? 'supervisor-error' : ''}>{asText(error, isBad ? '监督器状态异常' : '暂无异常')}</b><small>{isBad ? '检查日志中心中的 recovery 与 supervisor 事件' : '失败审核任务会交给监督器修复与复审'}</small></div></div></CardContent></Card>;
}

function WorkerRow({ worker, index }: { worker: Row; index: number }) {
  const task = field(worker, 'currentTask', 'current_task');
  return <div className="worker-row"><Avatar className={`worker-avatar worker-avatar-${index}`}><AvatarFallback><Bot size={17} /></AvatarFallback></Avatar><div className="worker-info"><div className="worker-name"><b>{asText(field(worker, 'name', 'workerName', 'worker_name'), `Worker ${index + 1}`)}</b><span className="worker-id">{asText(field(worker, 'id', 'workerId', 'workerNumber', 'number'), `worker-${index + 1}`)}</span></div><div className="worker-task">{task ? `${asText(field(field(task, 'batch'), 'code'))} / Game-${String(field(task, 'gameNumber') ?? '').padStart(3, '0')} · ${ideaTitle(field(task, 'ideaDescription', 'idea_description'), '创意准备中')}` : '空闲 · 等待领取任务'}</div></div><div className="worker-phase"><Status value={field(worker, 'status', 'state') || (task ? 'running' : 'idle')} /><span>{asText(field(worker, 'phase', 'stage', 'currentStage'), task ? '执行中' : '就绪')}</span></div></div>;
}

function Batches({ batches, onOpenTasks, onStart, onRefresh, busy }: any) {
  return <><div className="page-heading"><div><div className="eyebrow"><span className="eyebrow-line" />生产归档</div><h1>批次管理</h1><p>查看生产批次、审核进度与成果目录</p></div><Button onClick={onStart} disabled={busy}><Plus size={17} />启动生产</Button></div><Card className="factory-card table-panel"><CardHeader className="panel-toolbar"><div><CardTitle>全部批次</CardTitle><Badge variant="secondary">{batches.length}</Badge></div><Button variant="ghost" size="icon" className="shell-icon-button" onClick={() => void onRefresh()} title="刷新" aria-label="刷新"><RefreshCw size={16} /></Button></CardHeader>{batches.length ? <Table className="factory-data-table"><TableHeader><TableRow><TableHead>批次编号</TableHead><TableHead>创建时间</TableHead><TableHead>目标</TableHead><TableHead>已完成</TableHead><TableHead>审核通过</TableHead><TableHead>待批审</TableHead><TableHead>修复中</TableHead><TableHead>批次阶段</TableHead><TableHead>监督器</TableHead><TableHead>状态</TableHead><TableHead>成果目录</TableHead></TableRow></TableHeader><TableBody>{batches.map((batch: Row, index: number) => {
    const ready = String(field(batch, 'status', 'state')).toLowerCase() === 'completed';
    const counts = field(batch, 'counts') || {};
    const reviewCount = Number(counts.READY_FOR_REVIEW || 0) + Number(counts.AUDITING || 0);
    const repairs = Number(counts.REPAIRING || 0);
    const pipeline = String(field(batch, 'pipelineStage', 'pipeline_stage') || 'development').toLowerCase();
    const pipelineLabels: Record<string, string> = { allocation: '创意分配', development: '游戏开发', review: '批次审核', archive: '成果归档', complete: '已归档' };
    const supervisor = String(field(batch, 'supervisorStatus', 'supervisor_status') || 'idle').toLowerCase();
    return <TableRow key={batch.id || index}><TableCell><Button variant="link" className="cell-link" onClick={() => onOpenTasks(asText(batch.id))}>{asText(field(batch, 'code', 'name', 'batchNumber', 'batch_no'), `Batch-${String(index + 1).padStart(3, '0')}`)}</Button></TableCell><TableCell>{formatDate(field(batch, 'createdAt', 'created_at'))}</TableCell><TableCell>{asText(field(batch, 'targetCount', 'targetGames', 'target_count'), '20')}</TableCell><TableCell>{asText(field(batch, 'completedCount', 'completedGames', 'completed_count'), '0')}</TableCell><TableCell><Badge variant="secondary" className="factory-count-success">{asText(field(batch, 'passedCount', 'passed_count'), '0')}</Badge></TableCell><TableCell>{reviewCount}</TableCell><TableCell>{repairs}</TableCell><TableCell><Badge variant="outline">{pipelineLabels[pipeline] || pipeline.replaceAll('_', ' ')}</Badge></TableCell><TableCell><Status value={supervisor} /></TableCell><TableCell><Status value={field(batch, 'status', 'state')} /></TableCell><TableCell>{ready ? <Button asChild variant="link" className="folder-link"><a href={`/api/batches/${batch.id}/files`} target="_blank" rel="noreferrer"><FolderOpen size={14} />浏览成果</a></Button> : <span className="muted">全部通过后可用</span>}</TableCell></TableRow>;
  })}</TableBody></Table> : <CardContent><Empty title="暂无批次" detail="启动生产后，批次会显示在这里" /></CardContent>}</Card></>;
}

function Tasks({ tasks, batches, status, batchId, query, onStatus, onBatch, onQuery, onSelect }: any) {
  const filtered = useMemo(() => tasks.filter((task: Row) => {
    const state = String(field(task, 'status', 'state') || '').toLowerCase();
    const batch = String(field(task, 'batchId', 'batch_id') || '');
    const name = String(field(task, 'ideaDescription', 'idea_description', 'title', 'name', 'ideaTitle', 'idea_title', 'creative') || '');
    return (!status || state === status) && (!batchId || batch === batchId) && (!query || `${name} ${task.id || ''}`.toLowerCase().includes(query.toLowerCase()));
  }), [tasks, status, batchId, query]);
  const statusOptions = Object.entries(labels).filter(([key], index, all) => all.findIndex(([_, value]) => value === labels[key]) === index).map(([value, label]) => ({ value, label }));
  return <><div className="page-heading"><div><div className="eyebrow"><span className="eyebrow-line" />执行队列</div><h1>任务管理</h1><p>{filtered.length} 个游戏任务</p></div></div><Card className="factory-card table-panel"><CardHeader className="filter-bar"><div className="factory-filter-group"><label className="factory-search"><Search size={16} /><Input value={query} onChange={(event) => onQuery(event.target.value)} placeholder="搜索游戏或任务 ID" aria-label="搜索游戏或任务 ID" /></label><FilterSelect value={batchId} onChange={onBatch} placeholder="所有批次" options={batches.map((batch: Row) => ({ value: String(batch.id), label: asText(field(batch, 'name', 'code', 'batchNumber', 'batch_no'), '未命名批次') }))} /><FilterSelect value={status} onChange={onStatus} placeholder="所有状态" options={statusOptions} /></div><Badge variant="secondary">{filtered.length} 个任务</Badge></CardHeader>{filtered.length ? <Table className="factory-data-table"><TableHeader><TableRow><TableHead>游戏任务</TableHead><TableHead>批次</TableHead><TableHead>Worker</TableHead><TableHead>当前阶段</TableHead><TableHead>修复次数</TableHead><TableHead>更新时间</TableHead><TableHead>状态</TableHead><TableHead /></TableRow></TableHeader><TableBody>{filtered.map((task: Row, index: number) => { const rawTitle = asText(field(task, 'title', 'name', 'ideaTitle', 'idea_title'), '未命名创意'); return <TableRow key={task.id || index} className="clickable-row" tabIndex={0} onClick={() => onSelect(task)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(task); } }}><TableCell><div className="task-cell"><Badge variant="secondary" className="task-number">{String(index + 1).padStart(3, '0')}</Badge><div><b title={rawTitle}>{ideaTitle(rawTitle)}</b><span>{asText(field(task, 'ideaId', 'idea_id', 'creativeId'), `Task ${String(task.id || '').slice(0, 8)}`)}</span></div></div></TableCell><TableCell>{asText(field(task, 'batchName', 'batch_name', 'batchId', 'batch_id'))}</TableCell><TableCell>{asText(field(task, 'workerName', 'worker_name'), '—')}</TableCell><TableCell>{asText(field(task, 'phase', 'stage'), '等待开发')}</TableCell><TableCell>{asText(field(task, 'repairCount', 'repair_count'), '0')} / 3</TableCell><TableCell>{formatDate(field(task, 'updatedAt', 'updated_at', 'createdAt'))}</TableCell><TableCell><Status value={field(task, 'status', 'state')} /></TableCell><TableCell><ChevronDown size={15} className="row-chevron" /></TableCell></TableRow>; })}</TableBody></Table> : <CardContent><Empty title="没有匹配的任务" detail={tasks.length ? '调整筛选条件' : '创建批次后，任务会出现在这里'} /></CardContent>}</Card></>;
}

function Workers({ workers, tasks }: any) {
  const waitingTasks = tasks.filter((task: Row) => ['queued', 'pending', 'waiting', 'allocated'].includes(String(field(task, 'status', 'state')).toLowerCase()));
  return <><div className="page-heading"><div><div className="eyebrow"><span className="eyebrow-line" />执行资源</div><h1>Worker 管理</h1><p>并发执行状态与关联任务</p></div><Badge variant="secondary" className="capacity-pill"><span className="live-dot" />{workers.filter((w: Row) => field(w, 'currentTask', 'current_task')).length} / 3 活跃</Badge></div><div className="worker-grid">{Array.from({ length: 3 }, (_, i) => workers[i]).map((worker: Row | undefined, index: number) => <Card className="factory-card worker-card" key={worker?.id || index}><CardHeader><div className="worker-card-top"><Avatar className={`worker-avatar worker-avatar-${index}`}><AvatarFallback><Bot size={19} /></AvatarFallback></Avatar><Status value={field(worker, 'status', 'state') || 'idle'} /></div><CardTitle>{asText(field(worker, 'name', 'workerName', 'worker_name'), `Worker ${index + 1}`)}</CardTitle><CardDescription className="worker-id">{asText(field(worker, 'id', 'workerId', 'workerNumber', 'number'), `worker-${index + 1}`)}</CardDescription></CardHeader><CardContent><div className="worker-card-divider" /><div className="worker-detail"><span>当前任务</span><b>{asText(field(field(worker, 'currentTask', 'current_task') || {}, 'title', 'name'), '暂无任务')}</b></div><div className="worker-detail"><span>执行阶段</span><b>{asText(field(worker, 'phase', 'stage', 'currentStage'), '空闲')}</b></div><div className="worker-detail"><span>Agent Session</span><b>{asText(field(worker, 'sessionStatus', 'session_status'), worker ? '未创建' : '未连接')}</b></div><div className="worker-detail"><span>运行时长</span><b>{asText(field(worker, 'runtime', 'runtimeSeconds', 'runtime_seconds'), '—')}</b></div><div className="worker-log"><div className="panel-kicker">最近执行日志</div>{asText(field(worker, 'lastLog', 'last_log', 'recentLog'), '等待任务分配')}</div></CardContent></Card>)}</div><Card className="factory-card activity-panel"><CardHeader className="panel-header"><div><div className="panel-kicker">QUEUE</div><CardTitle>等待队列</CardTitle></div><Badge variant="secondary">{waitingTasks.length}</Badge></CardHeader>{waitingTasks.length ? <Table className="factory-data-table"><TableHeader><TableRow><TableHead>#</TableHead><TableHead>游戏</TableHead><TableHead>状态</TableHead></TableRow></TableHeader><TableBody>{waitingTasks.slice(0, 8).map((task: Row, i: number) => <TableRow key={task.id || i}><TableCell><Badge variant="outline" className="queue-position">{String(i + 1).padStart(2, '0')}</Badge></TableCell><TableCell>{ideaTitle(field(task, 'title', 'name', 'ideaTitle'), '未命名创意')}</TableCell><TableCell><Status value={field(task, 'status', 'state')} /></TableCell></TableRow>)}</TableBody></Table> : <CardContent><Empty title="等待队列为空" /></CardContent>}</Card></>;
}

function Logs({ logs, batches, stage, batchId, workerNumber, query, onStage, onBatch, onWorker, onQuery }: any) {
  const stages: string[] = Array.from(new Set<string>(logs.map((log: Row) => String(field(log, 'stage', 'phase', 'type') || '')).filter(Boolean)));
  const filtered = logs.filter((log: Row) => (!stage || String(field(log, 'stage', 'phase', 'type')) === stage) && (!batchId || String(field(log, 'batchId', 'batch_id')) === batchId) && (!workerNumber || String(field(log, 'workerNumber', 'worker_number')) === workerNumber) && (!query || JSON.stringify(log).toLowerCase().includes(query.toLowerCase())));
  const workerOptions = ['1', '2', '3'].map((value) => ({ value, label: `Worker ${value}` }));
  return <><div className="page-heading"><div><div className="eyebrow"><span className="eyebrow-line" />运行记录</div><h1>日志中心</h1><p>{filtered.length} 条执行日志</p></div><Button variant="outline" onClick={() => { const csv = ['时间,级别,阶段,消息', ...filtered.map((l: Row) => [field(l, 'createdAt', 'created_at'), field(l, 'level'), field(l, 'stage', 'phase'), field(l, 'message')].map((x) => `"${String(x ?? '').replaceAll('"', '""')}"`).join(','))].join('\n'); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = 'factory-logs.csv'; a.click(); URL.revokeObjectURL(a.href); }}><ArrowDownToLine size={16} />导出 CSV</Button></div><Card className="factory-card table-panel"><CardHeader className="filter-bar"><div className="factory-filter-group"><label className="factory-search"><Search size={16} /><Input value={query} onChange={(e) => onQuery(e.target.value)} placeholder="搜索日志内容" aria-label="搜索日志内容" /></label><FilterSelect value={batchId} onChange={onBatch} placeholder="所有批次" options={batches.map((batch: Row) => ({ value: String(batch.id), label: asText(field(batch, 'code', 'name', 'batchNumber', 'batch_no')) }))} /><FilterSelect value={workerNumber} onChange={onWorker} placeholder="所有 Worker" options={workerOptions} /><FilterSelect value={stage} onChange={onStage} placeholder="所有阶段" options={stages.map((value) => ({ value, label: value }))} /></div><Badge variant="secondary">{filtered.length} 条日志</Badge></CardHeader>{filtered.length ? <Table className="factory-data-table"><TableHeader><TableRow><TableHead>时间</TableHead><TableHead>级别</TableHead><TableHead>阶段</TableHead><TableHead>Worker</TableHead><TableHead>批次 / 游戏</TableHead><TableHead>事件详情</TableHead></TableRow></TableHeader><TableBody>{filtered.map((log: Row, i: number) => <LogRow key={log.id || i} log={log} />)}</TableBody></Table> : <CardContent><Empty title="暂无日志" detail="工作流事件会显示在这里" /></CardContent>}</Card></>;
}

function LogRow({ log }: { log: Row }) {
  const level = String(field(log, 'level', 'severity') || 'info').toLowerCase();
  const workerNumber = field(log, 'workerNumber', 'worker_number');
  const worker = field(log, 'workerName', 'worker_name', 'workerId') || (workerNumber ? `Worker ${workerNumber}` : undefined);
  const batchCode = field(object(log.batch), 'code');
  const gameNumber = field(object(log.task), 'gameNumber', 'game_number');
  const batchGame = batchCode ? `${batchCode}${gameNumber ? ` / Game-${String(gameNumber).padStart(3, '0')}` : ''}` : field(log, 'batchName', 'batch_name', 'gameName', 'game_name', 'taskId');
  return <TableRow><TableCell className="nowrap">{formatDate(field(log, 'createdAt', 'created_at', 'timestamp'))}</TableCell><TableCell><Badge variant={level === 'error' || level === 'fatal' ? 'destructive' : 'outline'} className={`log-level log-${level}`}>{level}</Badge></TableCell><TableCell>{asText(field(log, 'stage', 'phase', 'type'), '系统')}</TableCell><TableCell>{asText(worker, '—')}</TableCell><TableCell>{asText(batchGame)}</TableCell><TableCell className="log-message">{asText(field(log, 'message', 'detail', 'event'), '—')}</TableCell></TableRow>;
}

function SettingsPage({ settings, onSave, onRefresh, busy }: any) {
  const [form, setForm] = useState<Row>({});
  const [dirty, setDirty] = useState(false);
  const [installStates, setInstallStates] = useState<Row>({});
  const [installingProvider, setInstallingProvider] = useState('');
  const [installError, setInstallError] = useState('');
  const catalog = useAgentCatalogs();
  const settingsKey = JSON.stringify(settings);
  useEffect(() => { if (!dirty) setForm(settings); }, [settingsKey, dirty]);
  const update = (key: string, value: unknown) => {
    setDirty(true);
    setForm((current) => ({ ...current, [key]: value }));
  };
  const productionFields = [
    ['batchSize', '每批游戏数量', 20], ['maxConcurrency', '最大并发数', 3], ['maxRepairAttempts', '自动修复次数', 3],
  ] as const;
  const resourceFields = [
    ['outputDir', '成果输出目录', 'text', 'batches'], ['requestPerMinute', '每分钟调用上限', 'number', 30], ['budgetLimitUsd', '预算记录 (USD)', 'number', 50],
  ] as const;
  const valueFor = (key: string, fallback: unknown = '') => form[key] ?? form[key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)] ?? fallback;
  const save = async () => {
    const defaults: Row = {
      ...Object.fromEntries(productionFields.map(([key, , fallback]) => [key, fallback])),
      ...Object.fromEntries(resourceFields.map(([key, , , fallback]) => [key, fallback])),
      agentRuntime: 'codex-cli', agentModel: '', agentReasoningEffort: '',
      assetProvider: 'codex-imagegen', image2BaseUrl: 'https://api.openai.com/v1', image2Model: 'gpt-image-2',
    };
    const patch: Row = Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => [key, valueFor(key, fallback)]));
    const image2ApiKey = String(valueFor('image2ApiKey', '')).trim();
    if (image2ApiKey) patch.image2ApiKey = image2ApiKey;
    if (valueFor('clearImage2ApiKey') === true) patch.clearImage2ApiKey = true;
    const result = await onSave(patch);
    if (result) setDirty(false);
  };
  const startInstall = async (providerId: string) => {
    setInstallingProvider(providerId);
    setInstallError('');
    try {
      const queued = await request<Row>(`/cli/install/${providerId}`, { method: 'POST' });
      let status: Row = queued;
      setInstallStates((current) => ({ ...current, [providerId]: status }));
      while (status.installId && ['queued', 'running'].includes(String(status.status))) {
        await new Promise((resolve) => window.setTimeout(resolve, 1200));
        status = await request<Row>(`/cli/install/${status.installId}`);
        setInstallStates((current) => ({ ...current, [providerId]: status }));
      }
      await onRefresh();
      if (status.status === 'failed') setInstallError(String(status.error || 'CLI 安装失败'));
    } catch (error) {
      setInstallError(error instanceof Error ? error.message : 'CLI 安装失败');
    } finally { setInstallingProvider(''); }
  };
  const runtimeStatus = object(field(settings, 'runtimeStatus', 'runtime_status'));
  const runtimeMode = asText(field(runtimeStatus, 'requestedMode') || field(settings, 'agentRuntime'), 'codex-cli');
  const providers = rows(field(settings, 'runtimeProviders', 'runtime_providers'));
  const settingsProviders = new Map(providers.map((provider: Row) => [provider.id, provider]));
  const providerCards: Row[] = (catalog.providers.length ? catalog.providers : providers).map((provider: Row) => {
    const details = object(settingsProviders.get(provider.id));
    const liveAvailable = field(details, 'available');
    return { ...details, ...provider,
      available: typeof liveAvailable === 'boolean' ? liveAvailable : provider.available,
      reason: liveAvailable === true ? undefined : field(details, 'reason') ?? provider.reason,
      cliInstalled: field(provider, 'cliInstalled', 'cli_installed') ?? field(details, 'cliInstalled', 'cli_installed'),
      cliVersion: field(provider, 'cliVersion', 'cli_version') ?? field(details, 'cliVersion', 'cli_version'),
      cliExecutable: field(provider, 'cliExecutable', 'cli_executable') ?? field(details, 'cliExecutable', 'cli_executable'),
    };
  });
  const selectedRuntime = String(valueFor('agentRuntime', 'codex-cli'));
  const selectedStatus = providerCards.find((provider) => provider.id === selectedRuntime)
    || (selectedRuntime === runtimeMode ? runtimeStatus : {});
  const selectedProvider = catalog.providers.find((provider) => provider.id === selectedRuntime);
  const simulated = selectedRuntime === 'simulation';
  const agentAvailable = selectedStatus.available === true;
  const currentEffort = String(valueFor('agentReasoningEffort'));
  const runtimeReason = asText(field(selectedStatus, 'reason'), '请启动本机执行器，并检查它与容器服务的连接。');
  return <>
    <div className="page-heading"><div><div className="eyebrow"><span className="eyebrow-line" />平台配置</div><h1>设置</h1><p>容器服务、本机执行器与工作流参数</p></div><Button onClick={save} disabled={busy}><Check size={16} />保存设置</Button></div>
    <div className="settings-layout">
      <Card className="factory-card settings-panel">
        <div className="panel-header"><div><div className="panel-kicker">PRODUCTION</div><h2>生产参数</h2></div></div>
        <div className="settings-grid">{productionFields.map(([key, label, fallback]) => <label className="setting-field" key={key}><span>{label}</span><Input type="number" min={key === 'maxRepairAttempts' ? 0 : 1} max={key === 'maxConcurrency' ? 15 : undefined} value={String(valueFor(key, fallback))} onChange={(e) => update(key, Number(e.target.value))} /></label>)}</div>
        <div className="settings-note"><Gauge size={16} /><span>每批默认 20 个游戏，并发范围 1–15、默认 3。整批开发和构建完成后进入批次审核；全部通过后归档。</span></div>
      </Card>
      <Card className="factory-card settings-panel">
        <div className="panel-header"><div><div className="panel-kicker">OFFICIAL AGENT SDK</div><h2>本机 Agent 执行器</h2></div><span className="phase-label">继承本机配置</span></div>
        <div className="settings-grid">
          <label className="setting-field"><span>Agent Runtime</span><Select value={selectedRuntime} onValueChange={(next) => { update('agentRuntime', next); update('agentModel', ''); update('agentReasoningEffort', ''); }}><SelectTrigger className="factory-select"><SelectValue /></SelectTrigger><SelectContent>{selectedRuntime !== 'simulation' && !providerCards.some((provider) => provider.id === selectedRuntime) && <SelectItem value={selectedRuntime}>{selectedRuntime} · 等待目录</SelectItem>}{providerCards.filter((provider: Row) => provider.id !== 'simulation').map((provider: Row) => <SelectItem key={provider.id} value={provider.id} disabled={provider.implemented === false}>{asText(provider.label, provider.id)}{provider.available === false ? ' · 未就绪' : ''}</SelectItem>)}<SelectItem value="simulation">模拟运行</SelectItem></SelectContent></Select></label>
          <ModelSelectors provider={selectedProvider} model={String(valueFor('agentModel'))} effort={currentEffort} onModel={(value) => update('agentModel', value)} onEffort={(value) => update('agentReasoningEffort', value)} disabled={selectedRuntime === 'simulation'} />
          <label className="setting-field setting-field-wide"><span>本机检测到的 CLI 路径（只读）</span><Input readOnly value={asText(field(selectedStatus, 'executable'), '')} placeholder="等待本机执行器报告程序路径" /><small>程序路径由本机执行器管理。需要指定 Codex 时，在本机设置 CODEX_CLI_PATH；其他 CLI 使用其适配器的本机配置。</small></label>
        </div>
        {selectedRuntime !== 'simulation' && <CatalogNote provider={selectedProvider} loading={catalog.loading} error={catalog.error} onRefresh={() => void catalog.refresh()} />}
        <div className="secret-state"><div className="secret-icon"><TerminalSquare size={17} /></div><div><b>{simulated ? '已选择模拟模式' : agentAvailable ? '本机执行器在线' : '本机执行器离线或尚未就绪'}</b><span>{simulated ? '模拟任务不会被标记为真实 AI 生产成果。' : agentAvailable ? asText(field(selectedStatus, 'executable'), '已连接本机执行器，使用本机安装的 CLI。') : runtimeReason}</span><span>{simulated ? '' : '登录、服务地址与凭证继承 CLI；执行器在线不代表模型或 ImageGen 已完成真实调用验证。'}</span>{agentAvailable && field(selectedStatus, 'reason') && <span>{asText(selectedStatus.reason)}</span>}</div><Badge variant={agentAvailable && !simulated ? 'default' : 'secondary'}>{simulated ? '模拟' : agentAvailable ? '在线' : '离线 / 未就绪'}</Badge></div>
        <div className="settings-note"><Bot size={16} /><span>网页、API、Worker、数据库、队列以及构建审核运行在 Docker 中。本机执行器调用已安装的 CLI；每个游戏使用独立 Session 和工作目录，继承本机登录与工具环境。</span></div>
        {installError && <div className="factory-inline-error" role="alert">{installError}</div>}
        <div className="runtime-providers">{providerCards.filter((provider: Row) => provider.id !== 'simulation').map((provider: Row) => {
          const install = object(installStates[provider.id]);
          const installBusy = installingProvider === provider.id;
          const canInstall = ['codex-cli', 'claude-code', 'pi-cli'].includes(provider.id);
          const installState = field(provider, 'cliInstalled', 'cli_installed');
          const installed = installState === true;
          return <div className="runtime-provider" key={provider.id}>
            <b>{asText(provider.label, provider.id)}</b>
            <span>{provider.sdkPackage || (provider.implemented === false ? '尚未接入' : '官方 SDK 适配器')}</span>
            <span>{provider.available ? `${provider.models?.length || 0} 个目录模型` : provider.reason || '本机 Agent 尚未就绪'}</span>
            <span>CLI：{installed ? `已安装${field(provider, 'cliVersion', 'cli_version') ? ` · ${field(provider, 'cliVersion', 'cli_version')}` : ''}` : installState === false ? '未安装' : '等待本机 Runner 检测'}</span>
            {canInstall && installState === false && <Button size="sm" variant="outline" disabled={installBusy || busy} onClick={() => void startInstall(provider.id)}>{installBusy ? '安装中…' : <><Download size={14} />安装 CLI</>}</Button>}
            {install.logs && <details className="install-log"><summary>{asText(install.status, '安装状态')}</summary><pre>{[...(install.logs || []), install.error].filter(Boolean).join('\n')}</pre></details>}
          </div>;
        })}</div>
      </Card>
      <Card className="factory-card settings-panel">
        <div className="panel-header"><div><div className="panel-kicker">IMAGE PROVIDER</div><h2>游戏素材生成</h2></div><Badge variant="secondary">{String(valueFor('assetProvider', 'codex-imagegen')) === 'skills-image2' ? (valueFor('image2ApiKeyConfigured') || valueFor('image2ApiKey') ? 'API 已配置' : '需要 API Key') : asText(object(settings.assetGenerationCheck).status, '未验证')}</Badge></div>
        <div className="settings-grid">
          <label className="setting-field setting-field-wide"><span>素材生成方式</span><Select value={String(valueFor('assetProvider', 'codex-imagegen'))} onValueChange={(next) => update('assetProvider', next)}><SelectTrigger className="factory-select"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="codex-imagegen">Codex ImageGen（Codex CLI 能力）</SelectItem><SelectItem value="skills-image2">skills-image2（自定义 API）</SelectItem></SelectContent></Select></label>
          {String(valueFor('assetProvider', 'codex-imagegen')) === 'skills-image2' && <>
            <label className="setting-field setting-field-wide"><span>Image API URL</span><Input type="url" value={String(valueFor('image2BaseUrl', 'https://api.openai.com/v1'))} onChange={(event) => update('image2BaseUrl', event.target.value)} placeholder="https://api.example.com/v1" /></label>
            <label className="setting-field"><span>图片模型</span><Input value={String(valueFor('image2Model', 'gpt-image-2'))} onChange={(event) => update('image2Model', event.target.value)} /></label>
            <label className="setting-field"><span>API Key</span><Input type="password" autoComplete="new-password" value={String(valueFor('image2ApiKey', ''))} onChange={(event) => { update('image2ApiKey', event.target.value); update('clearImage2ApiKey', false); }} placeholder={field(settings, 'image2ApiKeyConfigured', 'image2_api_key_configured') ? '已保存，留空表示不更改' : '仅保存在服务端'} /></label>
            {field(settings, 'image2ApiKeyConfigured', 'image2_api_key_configured') === true && <label className="setting-toggle"><input type="checkbox" checked={valueFor('clearImage2ApiKey') === true} onChange={(event) => update('clearImage2ApiKey', event.target.checked)} /><span>清除已保存的 API Key</span></label>}
          </>}
        </div>
        <div className="settings-note"><Sparkles size={16} /><span>{String(valueFor('assetProvider', 'codex-imagegen')) === 'skills-image2' ? '调用原始 skills-image2 Skill，使用此处配置显式覆盖其本机 CCSwitch 环境变量；API Key 不会回传到浏览器。' : '由 Codex 官方 CLI 会话按创意生成素材。只有经实际调用并完成文件校验的素材才会记为成功；不可用时任务会失败，不会伪造结果。'} 图片和生成记录始终写入各自游戏的 assets 与 reports 目录。</span></div>
      </Card>
      <Card className="factory-card settings-panel usage-panel">
        <div className="panel-header"><div><div className="panel-kicker">RESOURCES & USAGE</div><h2>文件、调用与预算</h2></div><Sparkles size={18} className="muted" /></div>
        <div className="settings-grid">{resourceFields.map(([key, label, type, fallback]) => <label className="setting-field" key={key}><span>{label}</span><Input type={type} min={type === 'number' ? 0 : undefined} value={String(valueFor(key, fallback))} onChange={(e) => update(key, type === 'number' ? Number(e.target.value) : e.target.value)} /></label>)}</div>
        <div className="usage-row"><div><span>累计 Agent 阶段</span><b>{asText(field(settings, 'agentExecutions', 'agent_executions'), '—')}</b></div><div><span>实际服务费用</span><b>由服务商账单统计</b></div><div><span>Agent 模式</span><b>{asText(field(settings, 'runtimeMode', 'runtime_mode'), runtimeMode)}</b></div></div>
        <div className="settings-note"><Gauge size={16} /><span>调用上限控制平台发起的 Agent 阶段。模型和素材请求由本机 CLI 管理；预算金额仅作记录，不能替代服务商的额度限制。</span></div>
      </Card>
    </div>
  </>;
}

export default App;
