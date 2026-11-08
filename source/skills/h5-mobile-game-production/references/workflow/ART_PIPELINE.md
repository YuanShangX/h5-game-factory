# 2.5D Q 版素材生产流程

## 1. Style Anchor

先生成一张完整场景作为“视觉锚点”，不要一上来生成几十个孤立图。锚点确定：

- 视角；
- 头身/物体夸张比例；
- 材质（玩具/软塑/木石/金属）；
- 主色；
- 高光和阴影强度；
- 边缘软硬；
- 细节密度。

## 2. 分类 Sheet

再按同一锚点生成：

- 角色姿势；
- 主体单位/车辆；
- 建筑/终点；
- 环境模块；
- UI 图标；
- 特效；
- 竖屏背景。

孤立素材要求 transparent background、no text、ample spacing、consistent 3/4 view。

## 3. 切图

优先使用 alpha connected components 自动切。运行：

```bash
python scripts/split_asset_sheet.py sheet.png --output ./sprites --min-area 2000
```

自动切完必须人工看一遍：发光粒子可能和主体分离，需要合并或扩大 padding。

## 4. 规范化

- 去掉无意义透明边；
- 同类素材尺寸保持相近；
- 统一 pivot 约定；
- UI icon 统一方形画布和视觉大小；
- 不要把 AI 生成的文字直接用在 UI。

## 5. 压缩

背景若不需要透明，优先高质量 JPEG；精灵保留 PNG。运行：

```bash
python scripts/optimize_assets.py ./assets --max-dimension 2048
```

压缩后确认边缘没有黑边/白边，透明像素正确。

## 6. 资源登记

每个运行时外部资源在 `asset_map.json` 登记 `id/url/type/subtype/aspect_ratio/prompt`。`type` 只能使用平台允许值：image/audio/animation。
