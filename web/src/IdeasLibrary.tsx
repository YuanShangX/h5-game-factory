import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Lightbulb, RefreshCw, Search } from 'lucide-react';
import { asText, ideaTitle, request, Row } from './api';
import { Badge, Button, Card, CardContent, CardHeader, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './components/primitives';

type Idea = Row & { id: string; description: string; callCount: string; sourceRow: number; state: string; reservation?: Row | null };
type IdeaPage = { source: string; columns: string[]; total: number; page: number; pageSize: number; counts: { total: number; available: number; reserved: number; used: number }; ideas: Idea[] };

const PAGE_SIZE = 25;
const stateLabel: Record<string, string> = { available: '可分配', reserved: '批次已锁定', used: '已使用' };

export function IdeasLibrary() {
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
      void request<IdeaPage>(`/ideas?${params}`).then((result) => {
        if (!cancelled) { setData(result); setError(''); }
      }).catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : '创意 CSV 读取失败');
      }).finally(() => { if (!cancelled) setLoading(false); });
    }, 180);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [normalizedQuery, page, reloadToken, status]);

  const pageCount = Math.max(1, Math.ceil((data?.total || 0) / PAGE_SIZE));
  const setFilter = (value: string) => { setStatus(value); setPage(1); };

  return <>
    <div className="page-heading ideas-heading">
      <div><div className="eyebrow"><span className="eyebrow-line" />SOURCE CSV</div><h1>创意库</h1><p>{data ? `${data.counts.total} 条有效创意 · 来源 ${data.source}` : '读取源创意 CSV'}</p></div>
      <Button variant="outline" onClick={() => { setPage(1); setReloadToken((value) => value + 1); }} disabled={loading}><RefreshCw size={15} />刷新</Button>
    </div>
    <div className="ideas-counts" aria-label="创意状态统计">
      <div><span>全部创意</span><b>{data?.counts.total ?? '—'}</b></div>
      <div><span>可分配</span><b>{data?.counts.available ?? '—'}</b></div>
      <div><span>批次已锁定</span><b>{data?.counts.reserved ?? '—'}</b></div>
      <div><span>已使用</span><b>{data?.counts.used ?? '—'}</b></div>
    </div>
    <Card className="factory-card ideas-table-panel">
      <CardHeader className="filter-bar ideas-filter-bar">
        <div className="factory-filter-group">
          <label className="factory-search"><Search size={16} /><Input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="搜索序号或创意描述" aria-label="搜索序号或创意描述" /></label>
          <Select value={status} onValueChange={setFilter}><SelectTrigger className="factory-select ideas-status-select"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">全部状态</SelectItem><SelectItem value="available">可分配</SelectItem><SelectItem value="reserved">批次已锁定</SelectItem><SelectItem value="used">已使用</SelectItem></SelectContent></Select>
        </div>
        <Badge variant="secondary">{loading ? '读取中…' : `${data?.total ?? 0} 条`}</Badge>
      </CardHeader>
      {error ? <CardContent><div className="factory-empty"><Lightbulb size={18} /><strong>创意数据读取失败</strong><span>{error}</span></div></CardContent> : data?.ideas.length ? <>
        <Table className="factory-data-table ideas-table"><TableHeader><TableRow><TableHead>序号</TableHead><TableHead>创意描述</TableHead><TableHead>调用次数</TableHead><TableHead>分配状态</TableHead><TableHead>批次 / 任务</TableHead></TableRow></TableHeader>
          <TableBody>{data.ideas.map((idea) => <TableRow key={`${idea.id}-${idea.sourceRow}`}>
            <TableCell className="ideas-id"><span>{idea.id}</span><small>记录 {idea.sourceRow - 1}</small></TableCell>
            <TableCell className="ideas-description"><details><summary title={idea.description}>{ideaTitle(idea.description, '查看完整创意')}</summary><p>{idea.description}</p></details></TableCell>
            <TableCell>{idea.callCount}</TableCell>
            <TableCell><Badge variant={idea.state === 'available' ? 'secondary' : idea.state === 'reserved' ? 'outline' : 'default'} className={`idea-state idea-state-${idea.state}`}>{stateLabel[idea.state] || idea.state}</Badge></TableCell>
            <TableCell>{idea.reservation ? <span className="idea-reservation">{asText(idea.reservation.batchCode)}<small>Task {asText(idea.reservation.gameTaskId)}</small></span> : <span className="muted">—</span>}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
        <div className="ideas-pagination"><span>第 {data.page} / {pageCount} 页</span><div><Button variant="outline" size="sm" aria-label="上一页" disabled={page <= 1 || loading} onClick={() => setPage((value) => Math.max(1, value - 1))}><ChevronLeft size={15} />上一页</Button><Button variant="outline" size="sm" aria-label="下一页" disabled={page >= pageCount || loading} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}>下一页<ChevronRight size={15} /></Button></div></div>
      </> : <CardContent><div className="factory-empty"><Lightbulb size={18} /><strong>{loading ? '正在读取创意 CSV' : '没有匹配的创意'}</strong><span>{loading ? '正在加载源文件与分配记录' : '调整搜索或状态筛选条件'}</span></div></CardContent>}
    </Card>
  </>;
}
