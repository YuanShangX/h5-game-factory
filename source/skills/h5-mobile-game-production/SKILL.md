---
name: h5-mobile-game-production
description: Design, implement, art-direct, QA, audit, and package production-quality offline portrait H5 mobile games under the bundled platform rules. Use for end-to-end H5 game creation, game-plan refinement, AI-generated 2.5D asset pipelines, Canvas/PixiJS/Three.js implementation, compliance audits, and batch ZIP packaging.
version: 1.0.0
---

# H5 Mobile Game Production Skill

Use this skill when an AI is asked to create or revise a mobile H5 game intended for this platform. The goal is not a toy demo: produce a polished, replayable, English-language portrait mobile game with a complete front-end shell, meaningful interaction, long enough levels, coherent art direction, audio/feedback, and a package that survives static review.

## 1. Non-negotiable product bar

- Visible in-game text is English by default.
- Portrait mobile layout only. Design for the safe area, not the physical screen edges.
- Default stack: HTML5 + CSS + vanilla JavaScript + Canvas 2D.
- Add PixiJS only when sprite batching, filters, particles, or complex 2D scene management clearly justify it.
- Use Three.js only for a genuinely 3D game. Do not add 3D libraries for decoration.
- Do not make a one-screen tap toy. A normal level should have progression, changing pressure, recovery opportunities, and a clear ending. A useful target is roughly 2.5–5 minutes per main level unless the design requires otherwise.
- Do not directly reproduce one classic game's exact map, presentation, rules, progression, and timing. It is acceptable to borrow a proven core mechanic, then change theme, rule interactions, level structure, economy/skills, hazards, scoring, and presentation until the result is a distinct product.
- Required shell: Home, Play, Level Select or equivalent progression, How to Play, Pause, Resume, Restart, Home/Exit-to-home, Result/Failure, Play Again/Next.
- The game must be fully resettable after failure, success, restart, pause/resume, and returning home.
- Prefer local/offline assets. External assets, if used, must comply with the platform network rules.

## 2. Rule source handling

Before implementation or audit, read `references/platform/`.

Rule resolution:
1. The user's newest explicit instruction in the current task wins when it clearly updates an older limit.
2. If the higher-priority official files named by `打包审核.md` are supplied later, use them in the order stated there.
3. Otherwise use `打包审核.md`, then `开发者必读.md`, then `打包及命名规范v1.0(2).pdf` for the bundled evidence set.
4. Do not invent missing rules. If evidence is missing or conflicting, say so and choose the safer implementation while documenting the assumption.

Current bundled operational rule: main game package excluding `cover/` must be <= 20 MB. This replaces the older 4/5/10 MB single-game wording. `cover/poster.jpg` remains < 500 KB. Optional `cover/preview.mp4` remains <= 2 MB and should be 3–6 seconds, 9:16, H.264.

## 3. End-to-end production workflow

Follow these gates in order. Do not skip directly to coding.

### Gate A — Concept and feasibility

Create a one-page game brief containing:
- core loop in one sentence;
- player verbs;
- fail/win conditions;
- 3–5 systems that interact;
- difficulty curve;
- 8–15 levels or equivalent long-form structure;
- art direction;
- asset list;
- technical risk list;
- expected package-size budget.

Reject concepts that are mostly "follow prompts and tap" or rely on huge content volume to hide a weak mechanic.

Use `references/workflow/GAME_DESIGN_QUALITY_BAR.md`.

### Gate B — Technical design

Choose Canvas 2D unless a stronger reason exists. Write:
- scene/state machine;
- game-state schema;
- entity model;
- update/render loop;
- coordinate and resize strategy;
- input model (tap/swipe/drag/hold);
- asset loader;
- audio manager;
- persistence adapter;
- reset strategy;
- config keys that belong in `game_config.json`.

Use `references/workflow/IMPLEMENTATION_ARCHITECTURE.md`.

### Gate C — Art direction and asset generation

Create one style-anchor/key-art image first. All later assets should explicitly reference this visual direction.

For 2.5D Q-version projects:
- use consistent perspective (usually 3/4 isometric or toy-diorama view);
- use rounded proportions, readable silhouettes, controlled highlights, and a limited palette;
- generate sheets by category: characters, enemies/vehicles, buildings, environment modules, UI icons, effects;
- request transparent background for isolated assets;
- keep text out of generated images; render UI copy with HTML/CSS/Canvas;
- split sheets into individual sprites, trim alpha, normalize padding, then compress.

Use `references/workflow/ART_PIPELINE.md` and `references/workflow/PROMPT_LIBRARY.md`.

### Gate D — Scaffold first, then gameplay

Run:

```bash
python scripts/scaffold_game.py --name My-Game --output ./work
```

Implement in this order:
1. platform/bootstrap APIs and safe area;
2. home/tutorial/pause/result screens;
3. asset loading and audio;
4. the smallest complete playable loop;
5. failure/success/reset;
6. level/config data;
7. difficulty systems and special events;
8. particles, feedback, polish;
9. persistence;
10. final copy and accessibility labels.

A complete loop beats many unfinished systems.

### Gate E — Integrate platform APIs

The runtime must expose:
- `window.lib`
- `window.lib.getAsset(assetId)`
- `window.gameConfig`
- `window.gameConfig.get(path, fallback)`
- `window.gameConfig.set(path, value)`

Operational/tunable business values belong in `game_config.json` and must actually be read through `window.gameConfig.get(...)` in runtime code.

Call `bridge.viewport.getSafeArea()` when available and apply it to HUD/buttons/canvas interaction constraints. Prefer `bridge.storage` for persistence; localStorage can be a small fallback when permitted by the platform limits.

### Gate F — Static QA

Run the full check:

```bash
python scripts/run_full_qa.py /path/to/Game-Folder
```

Then fix every `FAIL`. Review every `WARN` manually.

The audit is intentionally conservative. Passing the script is necessary but not sufficient; a human/AI still has to play the game.

### Gate G — Play QA

At minimum test:
- fresh launch;
- first playable action;
- every input gesture;
- pause/resume;
- restart during normal play;
- restart after failure;
- replay after success;
- home -> play again;
- final level;
- sound toggle;
- saved progress reload;
- narrow/tall phones and safe areas;
- 30–60 FPS under the busiest intended scene;
- no stale particles/timers/input locks after reset.

Use `checklists/acceptance.md`.

### Gate H — Package

Audit the game folder again, then create the batch ZIP with:

```bash
python scripts/build_batch_zip.py \
  --developer-code AB \
  --date 20260920 \
  --batch 1 \
  --output ./dist \
  ./Game-One ./Game-Two
```

Do not put game ZIPs inside the batch ZIP. The batch ZIP should contain game directories directly.

## 4. Quality method: "mechanic + transformation + production shell"

When borrowing a classic mechanic, transform it across at least four axes:
- theme and fantasy;
- rule interactions;
- progression and pacing;
- hazards/events;
- scoring/combo/economy;
- controls;
- map topology;
- presentation/feedback.

The final product should be recognizable as a genre, not a duplicate of a specific title.

## 5. Visual polish checklist

A polished game should normally include:
- layered background/depth or a coherent scene;
- animated home screen or ambient movement;
- transitions instead of hard screen swaps;
- hit/success/failure feedback;
- at least a small particle/effect vocabulary;
- sound effects for major actions;
- one BGM loop or intentionally designed ambience;
- readable HUD hierarchy;
- consistent icon treatment;
- visual state for disabled/unavailable controls;
- warning telegraph before high-pressure events.

Do not use expensive visual effects if they reduce stability on Android WebView or iOS WKWebView.

## 6. Asset and code budget

Keep a working budget before generating art. A strong default target is 8–14 MB for the main package even though the current ceiling is 20 MB. Reserve headroom for fixes.

Recommended order of optimization:
1. delete unused files;
2. crop transparent margins;
3. reduce oversized dimensions;
4. convert opaque art to JPEG where appropriate;
5. optimize PNGs;
6. reduce audio bitrate/duration;
7. atlas small sprites only if it materially helps;
8. remove unused libraries.

## 7. Required deliverables

For a finished game produce:
- compliant game directory;
- game design summary;
- asset list / generation prompts;
- `manifest.json`;
- `asset_map.json`;
- `game_config.json`;
- compliance report from `audit_h5_package.py`;
- optional QA notes;
- final batch ZIP when developer code/date/batch are known.

## 8. What to reuse from this package

- `templates/h5-game-skeleton/`: minimal platform-aware starting point.
- `scripts/`: scaffolding, sprite-sheet splitting, optimization, static audit, browser smoke testing, batch packaging.
- `references/workflow/`: production method and prompt patterns.
- `examples/Cloudrail-Dispatch.zip`: a complete reference implementation from this workflow.
- `examples/cloudrail-source-art/`: style anchor and generated source sheets used before cropping/integration.

## 9. Limitations

Static scripts cannot prove gameplay quality, correct difficulty, visual coherence, or all runtime behavior. Browser smoke tests also cannot replace real mobile testing. When higher-priority official documentation is absent, never claim that a package is formally approved; report the evidence used.
