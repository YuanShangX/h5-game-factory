import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  FolderOpen,
  Gamepad2,
  LayoutGrid,
  Lightbulb,
  List,
  Play,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { asText, field, formatDate, ideaTitle, Row } from '../api';
import { getStageLabel, getStatusMeta, getStyleMeta } from '../lib/status';
import { Badge, Button, Card, Input, StatusBadge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './primitives';

type FilterGroup = 'all' | 'active' | 'review' | 'passed' | 'attention' | 'queued';

function matchesFilter(rawStatus: string, group: FilterGroup): boolean {
  if (group === 'all') return true;
  const s = rawStatus.toLowerCase();
  if (group === 'active') return ['developing', 'running', 'in_progress', 'asset_generation', 'generating_assets', 'building', 'repairing', 'retrying'].includes(s);
  if (group === 'review') return ['ready_for_review', 'auditing', 'reviewing'].includes(s);
  if (group === 'passed') return ['passed', 'approved', 'completed'].includes(s);
  if (group === 'attention') return ['failed', 'needs_attention', 'needs_manual', 'manual'].includes(s);
  if (group === 'queued') return ['queued', 'pending', 'waiting', 'paused', 'cancelled'].includes(s);
  return true;
}

export function BatchCanvas({
  batch,
  batchTasks,
  maxRepairs,
  busy,
  onSelectTask,
  onStartProduction,
  onOpenIdeas,
  onOpenLogs,
  onOpenSettings,
}: {
  batch?: Row;
  batchTasks: Row[];
  maxRepairs: number;
  busy: boolean;
  onSelectTask: (task: Row) => void;
  onStartProduction: () => void;
  onOpenIdeas: () => void;
  onOpenLogs: () => void;
  onOpenSettings: () => void;
}) {
  const [filter, setFilter] = useState<FilterGroup>('all');
  const [query, setQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');

  const targetCount = Math.max(1, Number(field(batch, 'targetCount', 'target_count') ?? (batchTasks.length || 20)));
  const batchCode = asText(field(batch, 'code', 'name'), 'Batch-001');
  const batchStatus = String(field(batch, 'status', 'state') || 'idle').toLowerCase();
  const isCompleted = batchStatus === 'completed';

  const stats = useMemo(() => {
    let active = 0;
    let building = 0;
    let review = 0;
    let repairing = 0;
    let passed = 0;
    let attention = 0;
    let queued = 0;
    let developed = 0;

    for (const task of batchTasks) {
      const s = String(field(task, 'status', 'state') || 'QUEUED').toLowerCase();
      if (field(task, 'developedAt', 'developed_at')) developed += 1;
      if (s === 'building') building += 1;
      if (matchesFilter(s, 'active')) active += 1;
      if (matchesFilter(s, 'review')) review += 1;
      if (['repairing', 'retrying'].includes(s)) repairing += 1;
      if (matchesFilter(s, 'passed')) passed += 1;
      if (matchesFilter(s, 'attention')) attention += 1;
      if (matchesFilter(s, 'queued')) queued += 1;
    }
    return { active, building, review, repairing, passed, attention, queued, developed };
  }, [batchTasks]);

  const slots = useMemo(() => {
    const byNumber = new Map<number, Row>();
    for (const task of batchTasks) {
      const n = Number(field(task, 'gameNumber', 'game_number'));
      if (Number.isFinite(n) && n > 0) byNumber.set(n, task);
    }
    const count = Math.max(targetCount, batchTasks.length);
    return Array.from({ length: count }, (_, idx) => ({
      slotNumber: idx + 1,
      task: byNumber.get(idx + 1) ?? batchTasks[idx],
    }));
  }, [batchTasks, targetCount]);

  const filteredSlots = useMemo(() => {
    const q = query.trim().toLowerCase();
    return slots.filter(({ slotNumber, task }) => {
      const rawStatus = String(field(task, 'status', 'state') || 'queued');
      if (!matchesFilter(rawStatus, filter)) return false;
      if (!q) return true;
      const desc = asText(field(task, 'ideaDescription', 'idea_description', 'title'), '');
      const ideaId = asText(field(task, 'ideaId', 'idea_id'), '');
      const code = `game-${String(slotNumber).padStart(3, '0')} #${String(slotNumber).padStart(2, '0')}`;
      return `${code} ${ideaId} ${desc}`.toLowerCase().includes(q);
    });
  }, [slots, filter, query]);

  if (!batch) {
    return (
      <Card className="launchpad-card">
        <div className="launchpad-icon">
          <Sparkles size={26} />
        </div>
        <div className="eyebrow">COMMAND CENTER READY</div>
        <h2>启动单款打样或批量 H5 游戏生产线</h2>
        <p>
          支持 1 款快速打样、自定义数量抽签、创意库勾选与手写新创意。每款游戏在独立的纯净包目录内完成 2D/3D 素材准备、代码实现与自动审核修复，通过后即刻可试玩可导出。
        </p>
        <div className="launchpad-actions">
          <Button size="lg" onClick={onStartProduction} disabled={busy}>
            <Plus size={17} />
            配置并启动生产
          </Button>
          <Button variant="secondary" size="lg" onClick={onOpenIdeas}>
            <Lightbulb size={16} />
            浏览创意库
          </Button>
          <Button variant="ghost" size="lg" onClick={onOpenSettings}>
            <Settings size={16} />
            检查 SDK 与素材配置
          </Button>
        </div>
      </Card>
    );
  }

  const passPercent = Math.min(100, Math.round((stats.passed / targetCount) * 100));
  const allDeveloped = stats.developed >= targetCount;
  const allPassed = stats.passed >= targetCount;
  const pipelineStage = String(field(batch, 'pipelineStage', 'pipeline_stage') || 'development').toLowerCase();

  const pipelineNodes = [
    {
      id: 'greybox',
      title: '钩子与灰盒先行',
      detail: `${batchTasks.length} 款 · 3秒钩子+微循环`,
      done: allDeveloped || stats.passed > 0,
      current: !allDeveloped && (pipelineStage === 'development' || pipelineStage === 'autonomous') && stats.active > 0,
    },
    {
      id: 'playability',
      title: '博弈手感门禁',
      detail: '防挂机自赢 · 触控极速重开',
      done: allDeveloped,
      current: batchTasks.some((t) => ['playability_gate', 'greybox_fix'].includes(String(field(t, 'stage')).toLowerCase())),
    },
    {
      id: 'assets',
      title: '定向2D/3D资产',
      detail: '按碰撞比例生图 · GLB/Blender',
      done: allDeveloped,
      current: batchTasks.some((t) => String(field(t, 'status')).toLowerCase() === 'asset_generation'),
    },
    {
      id: 'polish',
      title: '换装与多巴胺打磨',
      detail: '三层对比度 · 连击升调音效',
      done: allDeveloped,
      current: batchTasks.some((t) => ['visual_polish', 'development', 'develop'].includes(String(field(t, 'stage')).toLowerCase())),
    },
    {
      id: 'critic',
      title: '4帧真机视觉评审',
      detail: '390×844 四帧截图挑刺精修',
      done: allPassed,
      current: batchTasks.some((t) => String(field(t, 'stage')).toLowerCase() === 'visual_critic'),
    },
    {
      id: 'audit',
      title: '合规终审与导出',
      detail: stats.passed > 0 ? `已通过 ${stats.passed}/${targetCount} 款可导出` : `上限 ${maxRepairs} 轮自动修复`,
      done: allPassed,
      current: (stats.review > 0 || stats.repairing > 0 || stats.building > 0) && !allPassed,
    },
  ];

  const supervisorStatus = asText(field(batch, 'supervisorStatus', 'supervisor_status'), 'idle').toLowerCase();
  const supervisorHeartbeat = field(batch, 'supervisorHeartbeatAt', 'supervisor_heartbeat_at');
  const supervisorError = asText(field(batch, 'supervisorLastError', 'supervisor_last_error'), '');
  const supervisorTextMap: Record<string, string> = {
    autonomous: '单款独立全闭环（做完即审、PASS 即刻可玩可导出，互不阻塞）',
    idle: '等待任务进入队列',
    waiting: '协调可审任务中',
    running: '正在并发执行开发与审核',
    complete: '整批全部通过并已归档',
    needs_attention: '部分任务需人工微调（已通过的游戏可直接导出）',
    paused: '工作流已暂停',
  };

  const filterTabs: Array<{ id: FilterGroup; label: string; count: number }> = [
    { id: 'all', label: '全部槽位', count: slots.length },
    { id: 'active', label: '执行中', count: stats.active },
    { id: 'review', label: '待审/审核中', count: stats.review },
    { id: 'passed', label: '已通过', count: stats.passed },
    { id: 'attention', label: '需人工处理', count: stats.attention },
    { id: 'queued', label: '排队/暂停', count: stats.queued },
  ];

  return (
    <>
      <Card className="pipeline-ribbon">
        <div className="pipeline-ribbon-top">
          <div className="batch-headline">
            <h1>{batchCode}</h1>
            <StatusBadge value={field(batch, 'status', 'state')} />
            <span className="batch-meta-text">创建于 {formatDate(field(batch, 'createdAt', 'created_at'))}</span>
          </div>

          <div className="pipeline-kpi-strip">
            <div className="kpi-mini">
              <span>开发完成</span>
              <b>{stats.developed}</b>
              <span>/ {targetCount}</span>
            </div>
            <div className="kpi-mini">
              <span>审核通过</span>
              <b>{stats.passed}</b>
              <span>/ {targetCount}</span>
            </div>
            <div className="kpi-mini-progress" title={`整批通过率 ${passPercent}%`}>
              <i style={{ width: `${passPercent}%` }} />
            </div>
            {stats.passed > 0 && (
              <Button asChild variant="primary" size="sm">
                <a href={`/api/batches/${encodeURIComponent(String(batch.id))}/export`} download>
                  <Download size={14} />
                  导出已通过 ({stats.passed}款 .zip)
                </a>
              </Button>
            )}
            {isCompleted && (
              <Button asChild variant="secondary" size="sm">
                <a href={`/api/batches/${encodeURIComponent(String(batch.id))}/files`} target="_blank" rel="noreferrer">
                  <FolderOpen size={14} />
                  浏览归档目录
                </a>
              </Button>
            )}
          </div>
        </div>

        <div className="pipeline-track">
          {pipelineNodes.map((node, index) => {
            const attentionHere = stats.attention > 0 && node.current;
            return (
              <div
                key={node.id}
                className={`pipeline-node ${node.done ? 'is-done' : ''} ${node.current ? 'is-current' : ''} ${attentionHere ? 'is-attention' : ''}`}
              >
                <div className="pipeline-node-index">{node.done ? <Check size={13} /> : index + 1}</div>
                <div className="pipeline-node-copy">
                  <b>{node.title}</b>
                  <span>{node.detail}</span>
                </div>
              </div>
            );
          })}
        </div>

        <div className="supervisor-strip">
          <div className="supervisor-strip-left">
            <ShieldCheck size={14} />
            <span>监督器：{supervisorTextMap[supervisorStatus] || supervisorStatus}</span>
            {supervisorHeartbeat && <span>· 心跳 {formatDate(supervisorHeartbeat)}</span>}
            {supervisorError && (
              <span className="supervisor-error-inline">
                <AlertTriangle size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                {supervisorError}
              </span>
            )}
          </div>
          <Button variant="link" onClick={onOpenLogs}>
            查看运行与恢复日志 →
          </Button>
        </div>
      </Card>

      <div className="canvas-toolbar">
        <div className="filter-pills" role="tablist" aria-label="按任务状态筛选">
          {filterTabs.map((item) => (
            <button
              type="button"
              key={item.id}
              role="tab"
              aria-selected={filter === item.id}
              className={`filter-pill ${filter === item.id ? 'is-selected' : ''}`}
              onClick={() => setFilter(item.id)}
            >
              <span>{item.label}</span>
              <small>{item.count}</small>
            </button>
          ))}
        </div>

        <div className="canvas-toolbar-right">
          <label className="search-box">
            <Search size={14} />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索槽位、#创意ID 或玩法…"
              aria-label="搜索批次内游戏"
            />
          </label>
          <div className="view-toggle" role="group" aria-label="视图切换">
            <button
              type="button"
              className={viewMode === 'grid' ? 'is-active' : ''}
              onClick={() => setViewMode('grid')}
              title="20 宫格矩阵视图"
              aria-label="宫格视图"
            >
              <LayoutGrid size={15} />
            </button>
            <button
              type="button"
              className={viewMode === 'table' ? 'is-active' : ''}
              onClick={() => setViewMode('table')}
              title="紧凑列表视图"
              aria-label="列表视图"
            >
              <List size={15} />
            </button>
          </div>
        </div>
      </div>

      {filteredSlots.length === 0 ? (
        <Card>
          <div className="factory-empty">
            <Search size={20} />
            <strong>没有匹配当前筛选条件的游戏槽位</strong>
            <span>尝试切换上方状态胶囊或清空搜索关键词</span>
          </div>
        </Card>
      ) : viewMode === 'grid' ? (
        <section className="matrix-grid" aria-label={`${batchCode} 游戏矩阵`}>
          {filteredSlots.map(({ slotNumber, task }) => {
            if (!task) {
              return (
                <div key={slotNumber} className="game-slot-card">
                  <div className="slot-card-top">
                    <span className="slot-number">#{String(slotNumber).padStart(2, '0')}</span>
                    <Badge variant="secondary">待分配</Badge>
                  </div>
                  <div className="slot-copy">
                    <p className="slot-title">等待分配创意槽位</p>
                  </div>
                </div>
              );
            }

            const statusMeta = getStatusMeta(field(task, 'status', 'state'));
            const styleMeta = getStyleMeta(field(task, 'styleIndex', 'style_index'));
            const slug = asText(field(task, 'gameSlug', 'game_slug'), '');
            const rawDesc = asText(field(task, 'ideaDescription', 'idea_description', 'title'), '未命名创意');
            const title = ideaTitle(rawDesc, slug || `Game-${String(slotNumber).padStart(3, '0')}`);
            const ideaId = asText(field(task, 'ideaId', 'idea_id'), '—');
            const progress = Math.max(0, Math.min(100, Number(field(task, 'progress') ?? 0)));
            const workerNo = field(task, 'workerNumber', 'worker_number');
            const repairs = Number(field(task, 'repairAttempts', 'repair_attempts') ?? 0);
            const lastErr = asText(field(task, 'lastError', 'last_error'), '');
            const thumbUrl = asText(field(task, 'posterUrl', 'iconUrl'), '');
            const playable = Boolean(field(task, 'hasPlayableIndex'));

            return (
              <button
                type="button"
                key={String(task.id || slotNumber)}
                className={`game-slot-card tone-${statusMeta.tone}`}
                onClick={() => onSelectTask(task)}
                title={`${title}\n状态：${statusMeta.label} (${progress}%)\n点击进入游戏工作台`}
              >
                <div className="slot-card-top">
                  <div className="slot-number-group">
                    <span className="slot-number">#{String(slotNumber).padStart(2, '0')}</span>
                    <span className="slot-style-tag" title={styleMeta.label}>
                      {styleMeta.short}
                    </span>
                  </div>
                  <StatusBadge value={field(task, 'status', 'state')} />
                </div>

                <div className="slot-card-body">
                  <div className="slot-thumb">
                    {thumbUrl ? <img src={thumbUrl} alt="" loading="lazy" /> : <Gamepad2 size={18} />}
                  </div>
                  <div className="slot-copy">
                    <h3 className="slot-title">{title}</h3>
                    <div className="slot-submeta">
                      <span>{slug ? slug : `创意 #${ideaId}`}</span>
                      {playable && (
                        <span className="slot-playable-tag">
                          <Play size={10} />
                          可试玩
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="slot-card-foot">
                  <div className="slot-progress-bar">
                    <i style={{ width: `${statusMeta.tone === 'success' ? 100 : Math.max(progress, statusMeta.pulse ? 8 : 0)}%` }} />
                  </div>
                  <div className="slot-foot-row">
                    <span className="slot-stage-text">{getStageLabel(field(task, 'stage', 'phase'))}</span>
                    <span className="slot-badges-right">
                      {workerNo != null && <span className="slot-worker-pill">W{String(workerNo)}</span>}
                      {repairs > 0 && (
                        <span className="slot-repair-pill">
                          修复 {repairs}/{maxRepairs}
                        </span>
                      )}
                      <span>{progress}%</span>
                    </span>
                  </div>
                  {statusMeta.tone === 'danger' && lastErr && <div className="slot-error-hint">{lastErr}</div>}
                </div>
              </button>
            );
          })}
        </section>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>槽位</TableHead>
                <TableHead>游戏创意</TableHead>
                <TableHead>画风</TableHead>
                <TableHead>当前阶段</TableHead>
                <TableHead>Worker</TableHead>
                <TableHead>修复次数</TableHead>
                <TableHead>进度</TableHead>
                <TableHead>状态</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredSlots.map(({ slotNumber, task }) => {
                if (!task) return null;
                const rawDesc = asText(field(task, 'ideaDescription', 'idea_description', 'title'), '未命名创意');
                const styleMeta = getStyleMeta(field(task, 'styleIndex', 'style_index'));
                const workerNo = field(task, 'workerNumber', 'worker_number');
                const repairs = Number(field(task, 'repairAttempts', 'repair_attempts') ?? 0);
                return (
                  <TableRow
                    key={String(task.id || slotNumber)}
                    style={{ cursor: 'pointer' }}
                    onClick={() => onSelectTask(task)}
                  >
                    <TableCell className="nowrap">
                      <span className="slot-number">Game-{String(slotNumber).padStart(3, '0')}</span>
                    </TableCell>
                    <TableCell>
                      <strong style={{ color: 'var(--text-primary)' }}>{ideaTitle(rawDesc)}</strong>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>创意 #{asText(field(task, 'ideaId'))}</div>
                    </TableCell>
                    <TableCell className="nowrap">{styleMeta.short}</TableCell>
                    <TableCell className="nowrap">{getStageLabel(field(task, 'stage'))}</TableCell>
                    <TableCell className="nowrap">{workerNo != null ? `Worker ${workerNo}` : '—'}</TableCell>
                    <TableCell className="nowrap">
                      {repairs} / {maxRepairs}
                    </TableCell>
                    <TableCell className="nowrap">{Number(field(task, 'progress') ?? 0)}%</TableCell>
                    <TableCell className="nowrap">
                      <StatusBadge value={field(task, 'status', 'state')} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}
    </>
  );
}
