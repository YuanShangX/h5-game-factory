# 实现架构建议

## 默认结构

```text
Game
├─ PlatformAdapter
├─ AssetManager
├─ ConfigManager
├─ StorageAdapter
├─ AudioManager
├─ InputManager
├─ SceneManager
├─ ParticleSystem
└─ Gameplay systems
```

## Scene 状态

建议显式状态而不是靠很多 DOM 显隐猜状态：

```text
boot -> home -> levelSelect -> game <-> pause -> result
                                  |             |
                                  +----restart--+
```

`game.reset()` / `startGame()` 应重新初始化一局所有运行态。

## Canvas

- 使用一个逻辑设计尺寸，例如 720×1280。
- CSS 负责屏幕适配，Canvas 内部使用固定逻辑坐标。
- 输入坐标从 client 坐标映射到逻辑 Canvas 坐标。
- 安全区用于 HUD、按钮以及必要的坐标约束。
- 不必因为高 DPR 就盲目把纹理翻倍；先保证内存与性能。

## Update / Render

使用 `requestAnimationFrame`，对 dt 做上限钳制，例如最大 50ms，防止切后台后一步穿透。

游戏计时、技能计时、事件计时必须在暂停时冻结或做时间偏移，不能暂停后回来瞬间全部结束。

## 数据驱动

业务参数来自 `window.gameConfig.get(...)`。建议 `game_config.json` 至少分：

- `gameplay`
- `skills`
- `incidents`
- `visuals`
- `levels`

## 资源加载

建立 asset id -> relative path 表，运行时用 `window.lib.getAsset(id)` 获取。不要在业务逻辑里到处散落路径字符串。

## 存储

封装 `saveValue/loadValue`：优先 `bridge.storage`，再做小体积 fallback。只保存进度、最高分、设置等轻数据，不保存大二进制。

## 重置清单

重开时至少清：

- score / combo / lives / level counters;
- timers and intervals;
- entities;
- particles;
- tweens/animation state;
- input pointer/drag/hold state;
- pause state;
- win/lose state;
- temporary buffs/debuffs;
- result counters;
- transient DOM classes/toasts.
