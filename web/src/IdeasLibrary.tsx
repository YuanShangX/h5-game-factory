import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Lightbulb, RefreshCw, Search } from 'lucide-react';
import { asText, ideaTitle, request, Row } from './api';
import { Markdown } from './components/Markdown';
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './components/primitives';

type Idea = Row & { id: string; description: string; callCount: string; sourceRow: number; state: string; reservation?: Row | null };
type IdeaPage = {
  source: string;
  columns: string[];
  total: number;
  page: number;
  pageSize: number;
  counts: { total: number; available: number; reserved: number; used: number };
  ideas: Idea[];
};

const PAGE_SIZE = 25;
const stateLabel: Record<string, string> = { available: '可分配', reserved: '批次已锁定', used: '历史已使用' };

export function IdeasLibrary({
  embedded = false,
  selectedIdeaIds = [],
  onToggleIdeaId,
  onLaunchSelected,
  onOpenTaskId,
}: {
  embedded?: boolean;
  selectedIdeaIds?: string[];
  onToggleIdeaId?: (ideaId: string) => void;
  onLaunchSelected?: () => void;
  onOpenTaskId?: (taskId: string) => void;
} = {}) {
  const [data, setData] = useState<IdeaPage>();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [page, setPage] = useState(1);
  const [reloadToken, setReloadToken] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const normalizedQuery = query.trim();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), status });
      if (normalizedQuery) params.set('q', normalizedQuery);
      void request<IdeaPage>(`/ideas?${params}`)
        .then((result) => {
          if (!cancelled) {
            setData(result);
            setError('');
          }
        })
        .catch((cause) => {
          if (!cancelled) setError(cause instanceof Error ? cause.message : '创意 CSV 读取失败');
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [normalizedQuery, page, reloadToken, status]);

  const pageCount = Math.max(1, Math.ceil((data?.total || 0) / PAGE_SIZE));
  const setFilter = (value: string) => {
    setStatus(value);
    setPage(1);
  };

  return (
    <>
      {!embedded && (
        <div className="drawer-filter-bar">
          <div>
            <div className="eyebrow">SOURCE CSV</div>
            <h2 style={{ margin: '4px 0 0' }}>创意玩法库</h2>
          </div>
          <Button variant="secondary" size="sm" onClick={() => setReloadToken((v) => v + 1)} disabled={loading}>
            <RefreshCw size={14} />
            刷新
          </Button>
        </div>
      )}

      <div className="stat-Tiles-4" aria-label="创意状态统计">
        <div className="stat-tile">
          <span>源台账总数</span>
          <b>{data?.counts.total ?? '—'}</b>
        </div>
        <div className="stat-tile">
          <span>可分配候选 (=0)</span>
          <b style={{ color: 'var(--success)' }}>{data?.counts.available ?? '—'}</b>
        </div>
        <div className="stat-tile">
          <span>平台批次已锁定</span>
          <b style={{ color: 'var(--warning)' }}>{data?.counts.reserved ?? '—'}</b>
        </div>
        <div className="stat-tile">
          <span>历史已调用</span>
          <b>{data?.counts.used ?? '—'}</b>
        </div>
      </div>

      <div className="drawer-filter-bar">
        <div className="drawer-filter-group">
          <label className="drawer-search">
            <Search size={15} />
            <Input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(1);
              }}
              placeholder="搜索创意序号或玩法描述关键词…"
              aria-label="搜索序号或创意描述"
            />
          </label>
          <Select aria-label="筛选分配状态" value={status} onValueChange={setFilter}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部状态</SelectItem>
              <SelectItem value="available">可分配候选</SelectItem>
              <SelectItem value="reserved">批次已锁定</SelectItem>
              <SelectItem value="used">历史已使用</SelectItem>
            </SelectContent>
          </Select>
          {embedded && (
            <Button variant="secondary" size="sm" onClick={() => setReloadToken((v) => v + 1)} disabled={loading}>
              <RefreshCw size={14} />
              刷新
            </Button>
          )}
        </div>
        <Badge variant="secondary">{loading ? '读取中…' : `共 ${data?.total ?? 0} 条`}</Badge>
      </div>

      {onToggleIdeaId && selectedIdeaIds.length > 0 && (
        <Card className="settings-section" style={{ padding: '10px 14px', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 13 }}>
            已勾选 <strong>{selectedIdeaIds.length}</strong> 条可分配创意（{selectedIdeaIds.slice(0, 8).map((id) => `#${id}`).join(', ')}
            {selectedIdeaIds.length > 8 ? '…' : ''}）
          </span>
          {onLaunchSelected && (
            <Button size="sm" onClick={onLaunchSelected}>
              立即投产已选 ({selectedIdeaIds.length}) →
            </Button>
          )}
        </Card>
      )}

      <Card>
        {error ? (
          <CardContent>
            <div className="factory-empty">
              <Lightbulb size={20} />
              <strong>创意数据读取失败</strong>
              <span>{error}</span>
            </div>
          </CardContent>
        ) : data?.ideas.length ? (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  {onToggleIdeaId && <TableHead style={{ width: 46 }}>选择</TableHead>}
                  <TableHead style={{ width: 90 }}>序号</TableHead>
                  <TableHead>创意玩法描述（点击展开全文）</TableHead>
                  <TableHead style={{ width: 92 }}>源计数</TableHead>
                  <TableHead style={{ width: 120 }}>状态</TableHead>
                  <TableHead style={{ width: 170 }}>关联批次 / 任务</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.ideas.map((idea) => {
                  const taskId = asText(idea.reservation?.gameTaskId, '');
                  const canPick = idea.state === 'available';
                  const checked = selectedIdeaIds.includes(String(idea.id));
                  return (
                    <TableRow key={`${idea.id}-${idea.sourceRow}`}>
                      {onToggleIdeaId && (
                        <TableCell className="nowrap">
                          <input
                            type="checkbox"
                            aria-label={`选择创意 #${idea.id}`}
                            disabled={!canPick}
                            checked={checked}
                            onChange={() => onToggleIdeaId(String(idea.id))}
                          />
                        </TableCell>
                      )}
                      <TableCell className="nowrap">
                        <span className="slot-number">#{idea.id}</span>
                      </TableCell>
                      <TableCell className="ideas-description">
                        <details>
                          <summary title="点击展开或收起完整创意描述">
                            {ideaTitle(idea.description, '查看完整创意')}
                          </summary>
                          <div className="ideas-md-box">
                            <Markdown content={idea.description} />
                          </div>
                        </details>
                      </TableCell>
                      <TableCell className="nowrap">{idea.callCount}</TableCell>
                      <TableCell className="nowrap">
                        <Badge
                          variant={
                            idea.state === 'available'
                              ? 'default'
                              : idea.state === 'reserved'
                                ? 'outline'
                                : 'secondary'
                          }
                        >
                          {stateLabel[idea.state] || idea.state}
                        </Badge>
                      </TableCell>
                      <TableCell className="nowrap">
                        {idea.reservation ? (
                          taskId && onOpenTaskId ? (
                            <Button variant="link" onClick={() => onOpenTaskId(taskId)}>
                              {asText(idea.reservation.batchCode)} · 打开任务 →
                            </Button>
                          ) : (
                            <span>{asText(idea.reservation.batchCode)}</span>
                          )
                        ) : (
                          <span style={{ color: 'var(--text-muted)' }}>—</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            <div className="ideas-pagination">
              <span>
                第 {data.page} / {pageCount} 页 · 源文件 {data.source}
              </span>
              <div>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label="上一页"
                  disabled={page <= 1 || loading}
                  onClick={() => setPage((value) => Math.max(1, value - 1))}
                >
                  <ChevronLeft size={15} />
                  上一页
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label="下一页"
                  disabled={page >= pageCount || loading}
                  onClick={() => setPage((value) => Math.min(pageCount, value + 1))}
                >
                  下一页
                  <ChevronRight size={15} />
                </Button>
              </div>
            </div>
          </>
        ) : (
          <CardContent>
            <div className="factory-empty">
              <Lightbulb size={20} />
              <strong>{loading ? '正在读取创意 CSV' : '没有匹配的创意'}</strong>
              <span>{loading ? '正在加载源文件与数据库预留记录' : '请尝试调整关键词或状态筛选'}</span>
            </div>
          </CardContent>
        )}
      </Card>
    </>
  );
}
