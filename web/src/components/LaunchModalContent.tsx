import { useState } from 'react';
import { Box, Check, Layers, Lightbulb, Plus, Rocket, Trash2 } from 'lucide-react';
import { Badge, Button, Card, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './primitives';

export type LaunchPayload = {
  mode: 'auto' | 'select' | 'custom';
  batchSize?: number;
  ideaIds?: string[];
  customIdeas?: Array<{ title?: string; description: string }>;
  styleIndex?: number | 'random';
  renderMode?: 'auto' | '2d' | '3d';
};

export function LaunchModalContent({
  selectedIdeaIds,
  onClearSelectedIdeas,
  onOpenIdeasPicker,
  onLaunch,
  busy,
}: {
  selectedIdeaIds: string[];
  onClearSelectedIdeas: () => void;
  onOpenIdeasPicker: () => void;
  onLaunch: (payload: LaunchPayload) => Promise<void>;
  busy: boolean;
}) {
  const [mode, setMode] = useState<'auto' | 'select' | 'custom'>(selectedIdeaIds.length > 0 ? 'select' : 'auto');
  const [batchSize, setBatchSize] = useState<number>(1);
  const [renderMode, setRenderMode] = useState<'auto' | '2d' | '3d'>('auto');
  const [styleChoice, setStyleChoice] = useState<string>('random');
  const [customList, setCustomList] = useState<Array<{ title: string; description: string }>>([
    { title: '', description: '' },
  ]);
  const [formError, setFormError] = useState('');

  const presets = [
    { count: 1, label: '1 款 · 快速打样验证' },
    { count: 3, label: '3 款 · 小批并行测试' },
    { count: 10, label: '10 款 · 中批生产' },
    { count: 20, label: '20 款 · 标准整批' },
  ];

  const handleSubmit = async () => {
    setFormError('');
    const styleIndex: number | 'random' = styleChoice === 'random' ? 'random' : Number(styleChoice);

    if (mode === 'select') {
      if (!selectedIdeaIds.length) {
        setFormError('尚未勾选任何创意，请先前往创意库勾选后再启动。');
        return;
      }
      await onLaunch({ mode: 'select', ideaIds: selectedIdeaIds, styleIndex, renderMode });
      return;
    }

    if (mode === 'custom') {
      const valid = customList
        .map((item) => ({ title: item.title.trim(), description: item.description.trim() }))
        .filter((item) => item.description.length >= 4);
      if (!valid.length) {
        setFormError('请至少填写 1 条不少于 4 个字符的自定义创意玩法描述。');
        return;
      }
      await onLaunch({ mode: 'custom', customIdeas: valid, styleIndex, renderMode });
      return;
    }

    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) {
      setFormError('自动抽签数量需在 1 ~ 100 之间。');
      return;
    }
    await onLaunch({ mode: 'auto', batchSize, styleIndex, renderMode });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* 1. Source Mode Selector */}
      <Card className="settings-section">
        <div className="settings-section-head">
          <div>
            <div className="eyebrow">STEP 1 · CREATIVE SOURCE</div>
            <h3>选择创意来源与投产规模</h3>
          </div>
          <Badge variant="secondary">单款独立闭环 · 做完即审</Badge>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
          <button
            type="button"
            className={`provider-card ${mode === 'auto' ? 'is-selected' : ''}`}
            style={{ textAlign: 'left', cursor: 'pointer' }}
            onClick={() => setMode('auto')}
          >
            <div className="provider-card-top">
              <b>自动抽签投产</b>
              {mode === 'auto' && <Check size={14} />}
            </div>
            <span>从源 CSV 自动锁定未使用创意，支持 1 款快速打样到 20 款批量生产</span>
          </button>

          <button
            type="button"
            className={`provider-card ${mode === 'custom' ? 'is-selected' : ''}`}
            style={{ textAlign: 'left', cursor: 'pointer' }}
            onClick={() => setMode('custom')}
          >
            <div className="provider-card-top">
              <b>手写自定义创意</b>
              {mode === 'custom' && <Check size={14} />}
            </div>
            <span>直接输入你的新点子与核心机制，不消耗 CSV 台账名额</span>
          </button>

          <button
            type="button"
            className={`provider-card ${mode === 'select' ? 'is-selected' : ''}`}
            style={{ textAlign: 'left', cursor: 'pointer' }}
            onClick={() => setMode('select')}
          >
            <div className="provider-card-top">
              <b>创意库指定勾选</b>
              <Badge variant={selectedIdeaIds.length ? 'default' : 'secondary'}>{selectedIdeaIds.length} 条</Badge>
            </div>
            <span>精准生产你在创意玩法库中挑选的特定创意编号</span>
          </button>
        </div>

        {mode === 'auto' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 6 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {presets.map((p) => (
                <Button
                  key={p.count}
                  type="button"
                  size="sm"
                  variant={batchSize === p.count ? 'primary' : 'secondary'}
                  onClick={() => setBatchSize(p.count)}
                >
                  {p.label}
                </Button>
              ))}
            </div>
            <label className="setting-field" style={{ maxWidth: 240 }}>
              <span>自定义投产数量 (1–100)</span>
              <Input
                type="number"
                min={1}
                max={100}
                value={String(batchSize)}
                onChange={(e) => setBatchSize(Math.max(1, Math.min(100, Number(e.target.value) || 1)))}
              />
            </label>
          </div>
        )}

        {mode === 'custom' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 6 }}>
            {customList.map((item, idx) => (
              <div
                key={idx}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  padding: 12,
                  borderRadius: 10,
                  border: '1px solid var(--border)',
                  background: 'var(--bg-subtle)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <strong style={{ fontSize: 12.5 }}>自定义游戏 #{idx + 1}</strong>
                  {customList.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => setCustomList((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <Trash2 size={13} />
                      移除
                    </Button>
                  )}
                </div>
                <Input
                  placeholder="可选英文/中文标题（如 Sky Bridge Dash / 云端造桥冲刺）"
                  value={item.title}
                  onChange={(e) =>
                    setCustomList((prev) => prev.map((row, i) => (i === idx ? { ...row, title: e.target.value } : row)))
                  }
                />
                <textarea
                  rows={3}
                  style={{
                    width: '100%',
                    borderRadius: 8,
                    padding: '8px 10px',
                    border: '1px solid var(--border)',
                    background: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    font: 'inherit',
                    fontSize: 13,
                    resize: 'vertical',
                  }}
                  placeholder="输入核心玩法、操作方式、关卡变化与反馈感（例如：3D 竖屏单指跑酷收集木板，在断桥处自动搭桥抄近道，躲避巡逻史莱姆冲向终点宝箱…）"
                  value={item.description}
                  onChange={(e) =>
                    setCustomList((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, description: e.target.value } : row)),
                    )
                  }
                />
              </div>
            ))}
            <div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setCustomList((prev) => [...prev, { title: '', description: '' }])}
              >
                <Plus size={14} />
                再添加一款自定义创意
              </Button>
            </div>
          </div>
        )}

        {mode === 'select' && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 6 }}>
            <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              {selectedIdeaIds.length > 0 ? (
                <>
                  已勾选 <strong>{selectedIdeaIds.length}</strong> 条创意：
                  <span style={{ marginLeft: 6, color: 'var(--text-muted)' }}>
                    {selectedIdeaIds.map((id) => `#${id}`).join(', ')}
                  </span>
                </>
              ) : (
                '当前还未勾选创意，请前往创意库挑选心仪的玩法。'
              )}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              {selectedIdeaIds.length > 0 && (
                <Button type="button" variant="ghost" size="sm" onClick={onClearSelectedIdeas}>
                  清空已选
                </Button>
              )}
              <Button type="button" variant="secondary" size="sm" onClick={onOpenIdeasPicker}>
                <Lightbulb size={14} />
                去创意库勾选
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* 2. Dimension & Art Style */}
      <Card className="settings-section">
        <div className="settings-section-head">
          <div>
            <div className="eyebrow">STEP 2 · ENGINE & ART DIRECTION</div>
            <h3>渲染维度与美术画风策略</h3>
          </div>
          <Layers size={16} style={{ color: 'var(--text-muted)' }} />
        </div>

        <div className="settings-grid">
          <label className="setting-field">
            <span>渲染引擎维度</span>
            <Select value={renderMode} onValueChange={(v) => setRenderMode(v as 'auto' | '2d' | '3d')}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">智能匹配（按创意与画风自动选 2D 或 3D）</SelectItem>
                <SelectItem value="2d">2D 模式（HTML5 Canvas 2D + 位图切图）</SelectItem>
                <SelectItem value="3d">3D 模式（离线 Three.js + 本地 3D 模型库 / Blender）</SelectItem>
              </SelectContent>
            </Select>
          </label>

          <label className="setting-field">
            <span>视觉画风锁定（覆盖全部 4 种画风）</span>
            <Select value={styleChoice} onValueChange={setStyleChoice}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="random">自动均衡轮转（覆盖 Style 0 ~ Style 3）</SelectItem>
                <SelectItem value="0">Style 0 · 温暖手绘童话动画风（偏 2D）</SelectItem>
                <SelectItem value="1">Style 1 · 橡皮管卡通风 Rubber Hose（偏 2D）</SelectItem>
                <SelectItem value="2">Style 2 · 风格化超休闲 3D（Three.js 主流）</SelectItem>
                <SelectItem value="3">Style 3 · 半写实商业手游 3D（PBR 质感）</SelectItem>
              </SelectContent>
            </Select>
          </label>
        </div>

        <div className="settings-callout">
          <Box size={15} />
          <span>
            每款游戏按 <strong>「① 钩子与灰盒先行 → ② 博弈实测门禁 → ③ 按碰撞比例定向产 2D/3D 资产 → ④ 三层对比度换装与多巴胺音效 → ⑤ 4 帧真机截图主美评审 → ⑥ 离线合规终审」</strong> 六步独立推进，PASS 即刻可试玩可导出。
          </span>
        </div>
      </Card>

      {formError && (
        <div className="factory-inline-error" role="alert">
          {formError}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
        <Button size="lg" onClick={() => void handleSubmit()} disabled={busy}>
          <Rocket size={16} />
          {busy
            ? '正在创建并入队…'
            : mode === 'auto'
              ? `立即启动 ${batchSize} 款游戏生产`
              : mode === 'select'
                ? `投产已勾选的 ${selectedIdeaIds.length} 款创意`
                : `投产 ${customList.filter((x) => x.description.trim().length >= 4).length || 1} 款自定义游戏`}
        </Button>
      </div>
    </div>
  );
}
