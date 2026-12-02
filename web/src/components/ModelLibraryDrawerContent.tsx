import { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, FolderOpen, RefreshCw, Search, Sparkles } from 'lucide-react';
import { request } from '../api';
import { formatBytes } from '../lib/status';
import { Badge, Button, Card, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './primitives';

type Model3dItem = {
  id: string;
  name: string;
  category: string;
  relativePath: string;
  fileSize: number;
  tags: string[];
  description: string;
  animations: string[];
  rigged: boolean;
  meshCount: number;
  materialCount: number;
  triangleCount: number;
  source: 'seed' | 'user';
};

type Model3dCatalogResponse = {
  root: string;
  scannedAt: string;
  total: number;
  byCategory: Record<string, number>;
  vendorBundleReady: boolean;
  items: Model3dItem[];
};

const CATEGORY_LABELS: Record<string, string> = {
  all: '全部分类',
  characters: '人物角色 (Characters)',
  creatures: '怪物生物 (Creatures)',
  vehicles: '载具车辆 (Vehicles)',
  props: '道具拾取物 (Props)',
  environment: '场地地块 (Environment)',
};

export function ModelLibraryDrawerContent() {
  const [catalog, setCatalog] = useState<Model3dCatalogResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [rescanning, setRescanning] = useState(false);
  const [category, setCategory] = useState('all');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async (rescan = false) => {
    if (rescan) setRescanning(true);
    else setLoading(true);
    try {
      const res = await request<Model3dCatalogResponse>(rescan ? '/models-3d/rescan' : '/models-3d', {
        method: rescan ? 'POST' : 'GET',
      });
      setCatalog(res);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取 3D 模型库失败');
    } finally {
      setLoading(false);
      setRescanning(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const filtered = useMemo(() => {
    const list = catalog?.items || [];
    const q = query.trim().toLowerCase();
    return list.filter((item) => {
      if (category !== 'all' && item.category !== category) return false;
      if (!q) return true;
      return `${item.id} ${item.name} ${item.description} ${item.tags.join(' ')} ${item.animations.join(' ')}`
        .toLowerCase()
        .includes(q);
    });
  }, [catalog, category, query]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="stat-Tiles-4">
        <div className="stat-tile">
          <span>本地 .glb 资产总数</span>
          <b>{catalog?.total ?? '—'}</b>
        </div>
        <div className="stat-tile">
          <span>人物 / 生物</span>
          <b style={{ color: 'var(--accent)' }}>
            {(catalog?.byCategory?.characters ?? 0) + (catalog?.byCategory?.creatures ?? 0)}
          </b>
        </div>
        <div className="stat-tile">
          <span>道具 / 载具 / 地块</span>
          <b>
            {(catalog?.byCategory?.props ?? 0) +
              (catalog?.byCategory?.vehicles ?? 0) +
              (catalog?.byCategory?.environment ?? 0)}
          </b>
        </div>
        <div className="stat-tile">
          <span>离线 Three.js 引擎包</span>
          <b style={{ color: catalog?.vendorBundleReady ? 'var(--success)' : 'var(--warning)' }}>
            {catalog?.vendorBundleReady ? '已就绪' : '未生成'}
          </b>
        </div>
      </div>

      <Card className="settings-section" style={{ padding: '12px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)' }}>
            <FolderOpen size={15} style={{ color: 'var(--accent)', flex: 'none' }} />
            <span>
              将下载或制作的 <code>.glb</code> 模型放入项目目录{' '}
              <code>assets-library/3d/&lt;characters|creatures|vehicles|props|environment&gt;/</code> 后点击右侧扫描，系统会自动解析骨骼动画名并供 AI 3D 游戏直接选用。
            </span>
          </div>
          <Button variant="secondary" size="sm" disabled={rescanning || loading} onClick={() => void load(true)}>
            <RefreshCw size={14} />
            {rescanning ? '扫描中…' : '扫描刷新模型库'}
          </Button>
        </div>
      </Card>

      <div className="drawer-filter-bar">
        <div className="drawer-filter-group">
          <label className="drawer-search">
            <Search size={15} />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索模型 ID、动画名 (Idle/Run/Jump) 或标签…"
            />
          </label>
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                <SelectItem key={k} value={k}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Badge variant="secondary">{loading ? '读取中…' : `显示 ${filtered.length} 个模型`}</Badge>
      </div>

      {error ? (
        <div className="factory-inline-error">{error}</div>
      ) : filtered.length > 0 ? (
        <div className="provider-cards-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(270px, 1fr))' }}>
          {filtered.map((item) => (
            <Card key={`${item.category}-${item.id}`} className="provider-card" style={{ gap: 8 }}>
              <div className="provider-card-top">
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Box size={15} style={{ color: 'var(--accent)' }} />
                  <b>{item.name}</b>
                </div>
                <Badge variant={item.source === 'user' ? 'default' : 'secondary'}>
                  {item.source === 'user' ? '自定义导入' : '内置种子'}
                </Badge>
              </div>
              <div style={{ fontSize: 11.5, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                ID: {item.id} · {item.category}
              </div>
              <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{item.description}</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                {item.animations.length > 0 ? (
                  item.animations.map((clip) => (
                    <Badge key={clip} variant="outline">
                      <Sparkles size={10} />
                      {clip}
                    </Badge>
                  ))
                ) : (
                  <Badge variant="secondary">静态网格</Badge>
                )}
              </div>
              <div
                style={{
                  marginTop: 'auto',
                  paddingTop: 6,
                  borderTop: '1px solid var(--border)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 11.5,
                  color: 'var(--text-muted)',
                }}
              >
                <span>{item.triangleCount} tris · {item.meshCount} mesh</span>
                <span>{formatBytes(item.fileSize)}</span>
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <div className="factory-empty">
          <Box size={22} />
          <strong>{loading ? '正在扫描 GLB 二进制头与骨骼动画…' : '未找到匹配的 3D 模型'}</strong>
          <span>支持标准 glTF 2.0 Binary (.glb) 文件</span>
        </div>
      )}
    </div>
  );
}
