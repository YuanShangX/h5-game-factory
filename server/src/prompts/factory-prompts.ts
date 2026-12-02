import { format3dLibraryForPrompt, scan3dModelLibrary } from "../assets-3d-library.js";
import type { AgentTask } from "../runtime.js";

export const ART_STYLE_PRESETS: Record<number, { name: string; defaultDimension: "2d" | "3d"; directive: string }> = {
  0: {
    name: "Warm Hand-Painted Storybook (2D)",
    defaultDimension: "2d",
    directive:
      "Warm hand-painted storybook animation style: soft harmonious palette, gentle brushwork feel, crisp readable silhouettes, cozy layered depth, zero visual clutter.",
  },
  1: {
    name: "Rubber Hose Cartoon (2D)",
    defaultDimension: "2d",
    directive:
      "Classic rubber-hose cartoon style: rounded expressive shapes, bouncy squash-and-stretch motion, bold cel-shaded color blocks, playful readable outlines.",
  },
  2: {
    name: "Stylized Arcade 3D",
    defaultDimension: "3d",
    directive:
      "Stylized hyper-casual 3D style: simplified geometric forms, tactile toy-like matte/glossy materials, bright directional lighting with soft shadows, high mobile clarity.",
  },
  3: {
    name: "Semi-Realistic Polished Mobile 3D",
    defaultDimension: "3d",
    directive:
      "Semi-realistic commercial mobile 3D style: balanced proportions, believable PBR metal/stone/wood/fabric shading, layered lighting, clean foreground gameplay focus.",
  },
};

export function resolveStylePreset(styleIndex: number) {
  const normalized = ((Math.trunc(styleIndex) % 4) + 4) % 4;
  return { index: normalized, ...ART_STYLE_PRESETS[normalized]! };
}

function isResumedRealSession(sessionId?: string): boolean {
  if (!sessionId) return false;
  return !sessionId.startsWith("pending-") && !sessionId.startsWith("sim-");
}

function buildCharterSection(task: AgentTask): string {
  const style = resolveStylePreset(task.styleIndex);
  const dimensionHint =
    task.renderMode === "3d"
      ? "Target dimension: 3D WebGL (Three.js offline bundle `vendor/three-h5.min.js` exposing `window.THREE` including `THREE.GLTFLoader` and `THREE.SkeletonUtils`)."
      : task.renderMode === "2d"
        ? "Target dimension: 2D HTML5 Canvas (`390x844` logical portrait coordinates managed by `window.FactoryKit`)."
        : `Target dimension: Choose "3d" (Three.js) or "2d" (Canvas 2D) to best fit the gameplay and art style (style default: ${style.defaultDimension.toUpperCase()}).`;

  return [
    "# H5 Game Factory — Autonomous Fun-First Game Engineering Charter",
    "You own ONE isolated game workspace. Build a tactile, high-contrast, immediately intuitive 9:16 mobile H5 game with zero wasted tool calls.",
    "",
    "## 1. Dual-Layer Directory Isolation (CRITICAL)",
    "- Your CWD is the task slot root.",
    "- Design docs (`work/DESIGN.md`, `work/agent-plan.json`), raw assets (`work/raw-assets/`), and optional Blender scripts (`work/blender/*.py`) belong ONLY inside `work/`.",
    "- Deliverable game files belong ONLY inside `package/<Game-Slug>/`.",
    "- NEVER place `DESIGN.md`, `reports/`, `logs/`, `node_modules/`, `.map`, `.zip`, `.sh`, `.bat`, or extra `.html` files inside `package/<Game-Slug>/`.",
    "- `manifest.json` `name`, `short_name`, and `index.html` `<title>` MUST equal `<Game-Slug>` (`^[A-Za-z0-9-]+$`).",
    "",
    "## 2. Game Identity & Visual Direction",
    `- Assigned Idea (#${task.ideaId}): ${task.idea}`,
    `- Locked Art Style (${style.index} — ${style.name}): ${style.directive}`,
    `- ${dimensionHint}`,
    "",
    "## 3. Gameplay & Compliance Standards",
    "- **3-Second Blind Test & Risk-Reward Twist**: Zero-text visual onboarding (aim line, drag ghost, or pulsing target) + 1 memorable risk-vs-reward twist.",
    "- **Forgiving Feel**: Subtle player-favoring forgiveness (15% smaller player hurtbox, magnetic pickup snap, ~100ms grace window).",
    "- **Kishōtenketsu 6–8 Levels**: Define 6–8 distinct stages in `game_config.json` (`起` safe discovery -> `承` tempo/layout expansion -> `转` new hazard/mechanic -> `合` climax). Never idle auto-win!",
    "- **Strict Offline Compliance**: Zero `http://`, `https://`, `ws://`, `//` URLs in HTML/CSS/JS; zero `eval(`, `new Function(`, `<iframe>`, `window.open(`, `document.cookie =`, `location.href =`.",
  ].join("\n");
}

export async function buildFactoryPrompt(task: AgentTask, interactiveInput?: string): Promise<string> {
  const resumed = isResumedRealSession(task.sessionId);
  const slug = task.gameSlug || "Draft-Game";
  const pkgRel = `package/${slug}`;

  if (interactiveInput !== undefined) {
    const header = resumed ? `## Interactive Studio Turn (Target Package: \`${pkgRel}/\`)` : `${buildCharterSection(task)}\n\n## Interactive Studio Turn (Target Package: \`${pkgRel}/\`)`;
    return [
      header,
      "Inspect the target files and apply the requested change cleanly:",
      `- Deliverable files live in \`${pkgRel}/\` (keep \`manifest.json\` name & \`<title>\` synced to \`${slug}\`, no \`reports/\` or \`node_modules/\` inside \`${pkgRel}/\`).`,
      "- After modifying `game_config.json` or `asset_map.json`, keep `js/platform-data.js` in sync.",
      "",
      "User request:",
      interactiveInput.trim(),
    ].join("\n");
  }

  // ============================================================================
  // STAGE 1 ("plan" · xhigh deep creativity): Master Spec & Parallel Contract
  // ============================================================================
  if (task.stage === "plan" || task.stage === "greybox") {
    const style = resolveStylePreset(task.styleIndex);
    const catalog = await scan3dModelLibrary().catch(() => null);
    const libSummary = catalog ? format3dLibraryForPrompt(catalog) : "";
    const blenderNote = task.blenderAvailable
      ? "Host Blender CLI is AVAILABLE: for up to 2 custom low-poly 3D props (`blenderModels`), write `work/blender/<id>.py` reading output `.glb` path from `sys.argv[sys.argv.index('--') + 1]` and exporting via `bpy.ops.export_scene.gltf(filepath=out_path, export_format='GLB')`."
      : "Host Blender CLI is NOT configured: set `blenderModels: []` (for 3D games, pick from `library3dIds` + Three.js procedural meshes).";

    return [
      resumed ? `## Stage 1 (xhigh Deep Creative Planning): Master Design & Parallel Asset Contract` : buildCharterSection(task),
      "",
      "## Stage 1 Mandate (xhigh Deep Design): Write ONLY `work/DESIGN.md` + `work/agent-plan.json` (<= 3 Tool Calls!)",
      "**PARALLEL ARCHITECTURE**: Right after you save these two files, **4 workers will launch concurrently** (`2D Art`, `3D Models`, `WAV Audio/BGM Synth`, and `Gameplay Coding`). Your `work/DESIGN.md` and `work/agent-plan.json` are the shared contract binding all 4 parallel workers! Do NOT explore directories or write `js/main.js` in Stage 1.",
      "",
      "1. Write `work/DESIGN.md` (<= 65 lines, high-density game design):",
      "   - Core 1-Verb Touch/Drag Toy Feel + 3-Second Visual Cue + Forgiving Hitbox/Snap parameters;",
      "   - 1 Memorable Risk-vs-Reward Mechanical Twist + Combo Pitch Escalation;",
      "   - 3-Layer High-Contrast Color Palette (Foreground hex, Midground hex, Calm Background hex) + exact entity sizes in `390x844` space;",
      "   - 6–8 Level Kishōtenketsu Progression (`起` L1 safe discovery -> `承` L2-3 -> `转` L4-6 new hazard/twist -> `合` L7-8 climax).",
      "2. Write `work/agent-plan.json` defining exact asset IDs for the parallel pipelines:",
      "   - `3` to `4` bitmap `imageAssets` (`icon`, `poster`, plus 1–2 key sprites isolated on solid white/clean background, NO text inside art);",
      "   - `bgmBpm` (`96..148`) and optional custom `audioAssets` (in addition to standard auto-synthesized `sfx_tap`, `sfx_collect`, `sfx_powerup`, `sfx_hit`, `sfx_win`, `sfx_lose`, `bgm_loop`);",
      `   - Title-Kebab-Case \`gameSlug\` (\`^[A-Za-z0-9-]+$\`) and \`renderMode\`: \`"2d"\` or \`"3d"\` (style default: \`"${style.defaultDimension}"\`).`,
      `   - ${blenderNote}`,
      libSummary ? `\n${libSummary}\n` : "",
      "```json",
      JSON.stringify(
        {
          gameSlug: "Sky-Bridge-Dash",
          shortDescription: "Build risky shortcut bridges across floating islands!",
          category: "arcade",
          renderMode: style.defaultDimension,
          bgmBpm: 122,
          hookSummary: "Drag to steer and collect planks; hold over gaps to lay shortcut bridges.",
          twistMechanic: "Over-water shortcuts multiply combo pitch & score, but running out of planks drops you.",
          imageAssets: [
            { id: "icon", role: "icon", prompt: "Square app icon emblem, stylized hero leaping across glowing sky planks, no text" },
            { id: "poster", role: "poster", prompt: "Vertical 9:16 key art poster, vibrant floating islands and bridge race, no text" },
            { id: "hero_avatar", role: "sprite", prompt: "Stylized game hero character sprite, centered, isolated on solid white background, no text" },
            { id: "hazard_orb", role: "sprite", prompt: "Glowing spike hazard orb game sprite, centered, isolated on solid white background, no text" },
          ],
          audioAssets: [
            { id: "sfx_bridge_snap", role: "collect", prompt: "Crisp wooden plank snap cue" },
          ],
          library3dIds: style.defaultDimension === "3d" ? ["chibi-runner", "gold-coin", "treasure-chest"] : [],
          blenderModels: [],
        },
        null,
        2,
      ),
      "```",
      "Stop immediately once `work/DESIGN.md` and `work/agent-plan.json` (plus any `work/blender/*.py`) are saved.",
    ].join("\n");
  }

  // ============================================================================
  // PARALLEL ASSET WORKER ("assets"): Isolated in `work/raw-assets/`
  // ============================================================================
  if (task.stage === "assets") {
    return [
      "## Parallel Bitmap Asset Worker (`work/raw-assets/`)",
      "**CONCURRENCY RULE**: Another worker is concurrently writing code inside `package/`. Write ONLY inside `work/raw-assets/` and `work/asset-generation.json` — do NOT touch `package/`!",
      "Call `image_gen` for each requested asset, save PNGs to `work/raw-assets/<id>.png`, and write `work/asset-generation.json` in one shot without extra verification loops.",
      `Requests: ${JSON.stringify(task.assetRequests ?? [])}`,
      `Manifest format: {"provider":"cli-imagegen","assets":[{"id":"<id>","prompt":"<prompt>","path":"work/raw-assets/<id>.png","tool":"image_gen"}]}`,
    ].join("\n");
  }

  // ============================================================================
  // MANUAL / ON-DEMAND VISUAL CRITIC ("critic")
  // ============================================================================
  if (task.stage === "critic") {
    return [
      resumed ? `## Visual Playtest Critic (\`${pkgRel}/\`)` : buildCharterSection(task),
      "",
      "The platform captured 4 mobile `390x844` retina screenshots in `logs/playtest-frames/`:",
      task.criticTelemetry ?? "- Inspect `logs/playtest-frames/01-home-cover.png` .. `04-result-loop.png`.",
      "",
      "1. Review the attached/saved `01..04` screenshots for 3-second onboarding clarity, foreground/background contrast, HUD spacing, sprite sizing, and juice.",
      `2. Write brief notes to \`logs/visual-critic-report.md\` and apply targeted visual/feel improvements directly in \`${pkgRel}/js/main.js\` (<= 5 tool calls, run \`node --check ${pkgRel}/js/main.js\` once).`,
    ].join("\n");
  }

  // ============================================================================
  // SURGICAL REPAIR ("repair" / "greybox_fix"): Runs ONLY when gate fails
  // ============================================================================
  if (task.stage === "repair" || task.stage === "greybox_fix") {
    return [
      resumed ? `## Surgical Gate Repair (\`${pkgRel}/\`)` : buildCharterSection(task),
      "",
      `Automated verification on \`${pkgRel}/\` reported the following exact issue(s):`,
      task.failureContext ?? "Inspect package files and fix reported errors.",
      "",
      "### Fast Repair Rules (<= 5 Tool Calls!)",
      `- Fix ONLY the reported defect(s) inside \`${pkgRel}/\`; preserve working gameplay and \`window.FactoryKit\` integration.`,
      `- Keep \`manifest.json\` \`name\` and \`index.html\` \`<title>\` equal to \`${slug}\`, and keep \`js/platform-data.js\` synced if you edit JSON files.`,
      `- Do NOT write custom Playwright/browser test scripts; run \`node --check ${pkgRel}/js/main.js\` once and finish.`,
    ].join("\n");
  }

  // ============================================================================
  // PARALLEL GAMEPLAY CODING WORKER ("develop")
  // ============================================================================
  if (resumed) {
    return [
      `## Implementation Turn (\`${pkgRel}/\`)`,
      task.preparedAssetsSummary || `- Planned assets registered for \`${pkgRel}/asset_map.json\`.`,
      `Implement \`${pkgRel}/game_config.json\` and \`${pkgRel}/js/main.js\` on \`window.FactoryKit.boot({...})\` following \`work/DESIGN.md\`. Run \`node --check ${pkgRel}/js/main.js\` once and finish.`,
    ].join("\n");
  }

  return [
    buildCharterSection(task),
    "",
    `## Parallel Gameplay Implementation Worker in \`${pkgRel}/\` (<= 6 Tool Calls!)`,
    "**CONCURRENT PIPELINE NOTICE**: 2D Art, 3D Models, and `.wav` SFX/BGM are generating **in parallel right now** using the exact asset IDs below, and the platform will atomically merge `asset_map.json` + `js/platform-data.js` as soon as both branches join!",
    "- **Write ONLY `game_config.json` and `js/main.js` (plus optional `css/game.css`)** — do NOT touch `asset_map.json`, `icon.png`, `cover/poster.jpg`, or `js/platform-data.js`!",
    "",
    "### Planned Asset & Audio IDs (Bind these exact IDs via `FactoryKit`!)",
    task.preparedAssetsSummary || `- Inspect \`work/agent-plan.json\` for planned asset IDs.`,
    "",
    "### Pre-Installed `window.FactoryKit` Shell (`js/factory-kit.js` is already loaded before `js/main.js`!)",
    "Call `window.FactoryKit.boot({ ... })` in `js/main.js` instead of rebuilding UI/audio/`__gameTest` boilerplate:",
    "- **Automatic UI & QA**: Mounts `390x844` Home (`[data-qa=\"start\"]`), HUD (`Score`, `Lv`, `[data-qa=\"mute\"]`, `[data-qa=\"pause\"]`), Pause, and Win/Lose Result (`[data-qa=\"next-level\"]`, `[data-qa=\"retry\"]` `<5ms` reset), and auto-registers `window.__gameTest` v3 + `window.advanceTime(ms)` + `window.render_game_to_text()`.",
    `- **Spec Callbacks**: \`{ title, subtitle, levelCount, bgmBpm, ${task.renderMode === "3d" ? 'contextType: "webgl", ' : ""}initLevel(level, api), update(dt, api, pointer), render(ctx, api, pointer), onPointerDown(ptr, api), onPointerMove(ptr, api), onPointerUp(ptr, api), getState(api) }\`.`,
    "  - `pointer` gives logical `390x844` coords `{ x, y, startX, startY, dx, dy, isDown }`.",
    "  - `api` gives: `api.width` (`390`), `api.height` (`844`), `api.canvas`, `api.addScore(n)`, `api.setScore(n)`, `api.win(reason)`, `api.lose(reason)`.",
    "  - **Audio (`api.audio`)**: Automatically plays the concurrently synthesized `.wav` cues (`tap()`, `combo(streak)` pitch-shifted ladder, `collect()`, `powerup()`, `hit()`, `win()`, `lose()`, `play('<custom_audio_id>', { rate, volume })`, plus `bgm_loop`!).",
    "  - **Sprites with Fallback (`api.art`)**: `api.art.drawSpriteOrFallback(ctx, assetId, cx, cy, w, h, (ctx, x, y, w, h) => { /* crisp high-contrast vector fallback */ }, { rotation, scaleX, scaleY, alpha })` and `api.art.drawBackgroundOrFallback(ctx, assetId, 390, 844, fallbackFn)`.",
    "  - **Juice (`api.juice`)**: `api.juice.hitstop(40)`, `api.juice.shake(7, 180)`, `api.juice.burst(x, y, hexColor, 14, 200)`, `api.juice.popup(x, y, '+50', '#fbbf24')`.",
    ...(task.renderMode === "3d"
      ? [
          "  - **3D Mode (`window.THREE`)**: Pass `contextType: 'webgl'` to `FactoryKit.boot({...})`, create `new THREE.WebGLRenderer({ canvas: api.canvas, antialias: true })`, load `.glb` assets via `new THREE.GLTFLoader().load(window.lib.getAsset('model_...'), ...)` with procedural Three.js `Group` fallback while loading, and render your scene inside `render(_ctx, api, pointer)`!",
        ]
      : []),
    "",
    "### Strict Execution Steps (Do NOT exceed 6 tool calls!)",
    "1. Read `work/DESIGN.md` (1 call).",
    `2. Write \`${pkgRel}/game_config.json\` with 6–8 distinct Kishōtenketsu level definitions + tunable difficulty/speed fields.`,
    `3. Write \`${pkgRel}/js/main.js\` (~300–480 lines of pure tactile gameplay, visual contrast, trajectory/aim cues, squash-and-stretch, combo juice, and real win/lose conditions — NEVER auto-win when idle!).`,
    `4. Run \`node --check ${pkgRel}/js/main.js\` once to verify zero syntax errors, then finish immediately.`,
    "- **FORBIDDEN**: Do NOT write `smoke.cjs`/Playwright scripts, do NOT run `ffmpeg`, do NOT touch `asset_map.json`, and do NOT re-read files you just wrote!",
  ].join("\n");
}
