---
name: audit-h5-package
description: Audit H5 offline game packages against the project's packing and submission requirements, including directory structure, JSON contracts, asset maps, runtime APIs, package and ZIP limits, forbidden APIs, security, safe-area layout, storage, offline execution, and complete restart flow. Use when Codex is asked to pack-review, acceptance-test, release-check, or report compliance for an H5 game folder or ZIP.
---

# H5 Package Audit

Audit the game package only. Do not modify the game, remove files, or repair defects during an audit unless the user explicitly requests implementation work.

## Rule Source

1. Read the complete source document before auditing: `<project-root>\必读文档\打包审核.md`.
2. Treat `<project-root>\必读文档\creator-packaging-report.docx` as the latest official report, then `<project-root>\必读文档\打包审核.md` and its named official materials (`开发者必读.md` and `打包及命名规范v1.0(2).pdf`) as authoritative. If the latest report or source document is missing or only partly readable, report `证据不足` and do not issue a pass.
3. Treat words such as `必须`, `强制`, `严禁`, and `不超过` as hard requirements.
4. Do not reject an implementation merely because it does not use `devicePixelRatio`, Pointer Events, `data-json-mirror`, `safe-area-inset-*`, a particular `game_config.js` mirror, ES modules, `fetch`, XHR, or a specific fallback. Reject only when the required outcome or explicit API contract is not met.
5. Do not treat a worker message, a static scan alone, or a partial file listing as acceptance evidence.

## Establish the Package

1. Resolve one game package root or one submitted ZIP. For a folder audit, the offline entry must be the root `index.html`.
2. Record the package path, game name, version, audit time, and evidence locations.
3. Inspect the actual delivered files, not a source directory or a generated preview.
4. When auditing a ZIP, inspect the ZIP contents without accepting ZIP-inside-ZIP. Apply both per-game package rules and batch ZIP rules.
5. Keep project directories, temporary staging folders, and output locations out of the package judgment unless they are inside the delivered package.

## Required Package Contents

Require these files at the game-package root:

```text
index.html
manifest.json
icon.png
asset_map.json
game_config.json
cover/poster.jpg
```

Allow `cover/preview.mp4` only when it satisfies the source document. Check:

- `icon.png` is a 512x512 PNG.
- `cover/poster.jpg` is strictly below 500 KB.
- An existing `cover/preview.mp4` is at most 2 MB, 3-6 seconds, 9:16, and H.264.
- All referenced JS, CSS, image, audio, and video files exist locally or satisfy the explicitly allowed secure protocol rules.

Recursively reject any of these package entries:

```text
.exe  .dll  .so  .dylib  .swf  .bat  .sh
node_modules/  .git/  *.map  .DS_Store  Thumbs.db
screenshots/  screenshot/  test/  tests/  qa/  evidence/
```

For a batch package, recursively reject nested single-game ZIPs, duplicate batch ZIPs, any `*.zip` inside the batch, `node_modules`, screenshots, test, QA, or evidence directories. These are hard package-boundary failures even when the game itself still runs.

## Validate JSON Contracts

### `manifest.json`

Parse it as JSON and require:

- `name`: non-empty string.
- `shortDescription`: non-empty string, no more than 80 characters.
- `version`: strict `MAJOR.MINOR.PATCH` SemVer.
- `category`: one of `casual`, `arcade`, `puzzle`, `action`, `rpg`, `sim`, `sports`, `other`.
- `languages`: array containing `en`; visible game text must provide English fallback.
- `cover.poster`: exactly `cover/poster.jpg`.

Also validate the official naming contract. The game folder name, `manifest.name`, an existing `manifest.short_name`, and the root HTML `<title>` must use the same normalized name. The normalized name must match `^[A-Za-z0-9-]+$`; spaces, underscores, non-ASCII characters, percent signs, and other punctuation fail. If `short_name` or `<title>` exists, it must be checked; a mismatch is a hard failure.

Treat a one-line description without HTML, line breaks, or marketing-length copy as a recommendation only. Do not reject a package solely for violating those content recommendations. The hard checks for `shortDescription` are limited to: it is a non-empty string and no more than 80 characters. On a re-upload, confirm the version strictly increases when prior version evidence is available.

### `asset_map.json`

Parse it as JSON and require an `assets` array. Every asset entry must contain non-empty `id`, package-relative `url`, `type`, `subtype`, `aspect_ratio`, and `prompt`. `type` may only be `image`, `audio`, or `animation`.

Reject absolute local paths, missing metadata, illegal types such as `canvas`, `json`, `programmatic`, `image/png`, or `audio/mp3`, and duplicate IDs. Reconcile the map against every actual asset load in `index.html` and JS, including `<img>`, `<audio>`, `<video>`, `<source>`, `Image().src`, audio loaders, atlases, backgrounds, and sprites. Programmatic visuals may be registered as `image` or `animation` with an explanatory `prompt`.

Handle the source ambiguity around external assets explicitly: `asset_map.url` says package-relative, while the network section allows secure `https://` and `wss://` resources and still requires actual resources to be registered. Do not invent an "approved CDN" standard. When the package uses a secure external asset URL and the official materials do not resolve this conflict, record `规则待澄清` or `证据不足`, identify the exact asset and URL, and request authoritative clarification. Do not pass or reject solely by labeling the CDN "approved" or "unapproved" without a defined rule.

### `game_config.json`

Parse it as JSON. Require a non-empty top-level object containing at least one tunable business parameter such as time, target score, speed, lives, spawn interval, threshold, audio level, particle count, or level data.

Require runtime use of:

```js
window.gameConfig.get("gameplay.speed", 120)
```

Do not accept only `cfg.get`, `config.get`, or another alias. Business parameters must not remain hard-coded when they belong in configuration. A local mirror or `data-json-mirror` may support `file://`, but is not itself mandatory.

## Validate Required Runtime APIs

The package must expose all of these on `window`:

```js
window.lib
window.lib.getAsset(assetId)
window.gameConfig
window.gameConfig.get(path, fallback)
window.gameConfig.set(path, value)
```

`getAsset` must resolve an asset ID to a package path or resource reference. `gameConfig.get` must support dot paths and fallbacks. `gameConfig.set` must support dot-path writes. Reject missing globals, missing methods, or implementations exposed only through local aliases.

## Validate Size and ZIP Submission

For each game folder, exclude `cover/` from the main package total and require all other files together to be at most 4 MB. Independently require poster below 500 KB and preview video at most 2 MB.

For a submitted batch package:

- The batch name's trailing product count must equal the actual number of game roots.
- The batch must contain game folders, not another ZIP, single-game ZIP, or duplicate batch ZIP.
- Recursively reject `node_modules`, screenshots, test, QA, and evidence directories.
- Game folder names must use ASCII letters, digits, and hyphens and be unique inside the batch.
- Use `index.html`; do not propagate the PDF's `index.htlm` typo.

Do not reintroduce obsolete batch limits such as a fixed game count or 40 MB unless a newer official source explicitly reinstates them. The per-game limit excluding `cover/` remains 4 MB, with poster and preview limits checked separately.

The deterministic helpers are:

```powershell
<project-root>\tools\Test-GamePackage.ps1 -GameRoot <game-root>
<project-root>\tools\Test-BatchPackage.ps1 -BatchRoot <batch-root>
```

Run both when auditing a submitted batch. A non-zero exit code is a hard non-pass result.

For the supplementary UTF-8 and file-runtime checks, use the project-local
helpers under `tools/audit/`:

```powershell
node tools/audit/check-utf8-garbled.cjs <game-or-batch-root> <output.json>
node tools/audit/run-file-runtime-audit.cjs <batch-root> <output.json>
```

These checks produce evidence only and must not be treated as a replacement
for the official package scanner or the complete game-flow audit.

## Scan Forbidden APIs and Network Use

Search `index.html` and all JS. Ignore comments or explanatory strings only when they are provably non-executable. Reject actual use of:

```text
eval(
new Function(
<iframe
<frame
getUserMedia
RTCPeerConnection
document.cookie =
window.open(
```

Inspect `location.href =` assignments separately. Reject them only when they perform an external navigation. Do not reject package-local page navigation, relative paths, hash navigation, or local state transitions solely because they assign `location.href`.

Reject external `http://` and `ws://` requests. Only `https://` and `wss://` are allowed. A license URL in a comment is not a network call. When an external image is used as a WebGL texture, require `image.crossOrigin = "anonymous"`; skip that check when WebGL textures are not used.

## Check Portrait Layout and Safe Area

Require a portrait game. Treat an overall 3:4 design ratio as a recommendation, not a rejection condition. Check that interactive elements avoid the top and bottom 5% danger areas, rounded corners, and unsafe edges. Require explicit use of:

```js
bridge.viewport.getSafeArea()
```

Confirm the returned safe-area values affect the top HUD, bottom controls, major tap zones, modal buttons, and canvas coordinate limits. Reject missing safe-area use, unused safe-area data, or buttons placed where notches and rounded corners can cover them. Do not reject optional implementation choices alone.

## Check Storage and Media

When the game persists progress, unlocks, high scores, mute state, or similar data, require `bridge.storage` as the primary store. Enforce:

- `localStorage` plus IndexedDB at most 5 MB total.
- `bridge.storage` at most 1 MB.
- A key at most 128 bytes.
- A value below 256 KB.
- No writes to `document.cookie`.

The target runtime is Android WebView 8.0+ and iOS WKWebView 15.0+. Require portrait mode. Reject a video when it carries a transparent channel and the target platform cannot run that transparent-video encoding; WebM and Alpha MP4 are examples that require this check. Do not reject every WebM file by extension alone. Determine transparency and target-platform support from media metadata or reliable evidence. MP3/MP4 are preferred audio formats; WAV/OGG is a quality warning unless the source document states a hard failure.

## Check the Game Loop and Offline Entry

Require a complete start, play, end, and restart flow. At least one explicit end state must exist: win, loss, time out, lives exhausted, or goal reached. The end screen must expose a working `Play Again`, `Restart`, `Try Again`, `Replay`, or `重新开始` control.

Find an explicit reset path such as `resetGame`, `restartGame`, `startGame`, `resetState`, or `initGame`. Verify that a restart clears score, level/round, timers, lives, combo, difficulty changes, drag/click state, pointer IDs, particles, animation frames, pause state, win/loss state, settlement values, and temporary prompts. Reject one-play-only behavior, stale state after retry, or locked input after pause/home/failure.

Confirm that root `index.html` and all required resources work as an offline entry. Do not reject CDN use by itself when the URL is secure and allowed; reject missing files, unsafe protocols, or violations of the explicit global API contracts.

## Produce the Report

For every game, use this Markdown structure and preserve all 13 rows:

```markdown
## 合规检查报告：<游戏名>

| 检查项 | 结果 |
|---|---|
| 1. 目录结构 | ✅ / ❌ |
| 2. 禁止文件 | ✅ / ❌ |
| 3. manifest.json | ✅ / ❌ |
| 4. asset_map.json | ✅ / ❌ |
| 5. game_config.json | ✅ / ❌ |
| 6. 包体积 | ✅ / ❌ |
| 7. 禁止 API | ✅ / ❌ |
| 8. 网络协议 | ✅ / ❌ |
| 9. 必需 API | ✅ / ❌ |
| 10. 屏幕适配 | ✅ / ❌ |
| 11. bridge 存储 | ✅ / ❌ |
| 12. 游戏闭环 | ✅ / ❌ |
| 13. 离线运行 | ✅ / ❌ |

**总评：** ✅ 通过 / ❌ 不通过

**需修复问题：**
1. ...
2. ...

**修复建议：**
1. ...
2. ...
```

Use the template structure exactly. Use `✅` only for confirmed compliance and `❌` for a confirmed violation. When a required check cannot be confirmed, replace that row's result and the total result with `证据不足`; do not convert it to a pass. Add the inspected package path and concrete evidence under the relevant defects or report introduction. Cite exact file paths, JSON paths, code locations, sizes, ZIP entries, or reproduction steps.

Overall `通过` is allowed only when every hard requirement passes. Any hard failure makes the whole package `不通过`; any unconfirmed hard requirement must remain `证据不足` and cannot be called passed.

For multiple games, append this summary structure:

```markdown
## 汇总

通过：
- ...

未通过：
- `<游戏名>`：<错误摘要>

总计：
- 检查：N 个
- 通过：N 个
- 未通过：N 个
```

Place evidence-insufficient games under `未通过` and label the reason `证据不足` so the original summary structure remains unchanged.

## Defect Mapping

Use these stable labels when useful:

- `game_config_use`: business parameters are hard-coded or not read through `window.gameConfig.get`.
- `required_api`: a required `window.lib` or `window.gameConfig` global/method is missing.
- `safeArea`: `bridge.viewport.getSafeArea()` is absent or not applied.
- `loop`: end state, restart entry, or complete reset is missing.
- `asset_map`: invalid JSON, missing asset metadata, illegal type, or unregistered runtime asset.
- `storage`: persistence bypasses `bridge.storage` or violates size limits.

Always state what evidence is missing or what exact change is required before a re-audit.
