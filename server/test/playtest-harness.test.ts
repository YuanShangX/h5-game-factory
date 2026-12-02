import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { executeOfficialPackageAudit } from "../src/audit-adapter.js";
import { generateAudioAssetsForPackage } from "../src/audio-synth.js";
import { upsertAssetMapEntries } from "../src/cli-assets.js";
import { config } from "../src/config.js";
import {
  captureVisualCriticKeyframes,
  resolveChromiumExecutable,
  runGreyboxPlayabilityGate,
  runUnifiedPlaytestAndVisualGate,
} from "../src/playtest-harness.js";
import { finalizeDraftPackageToSlug, sanitizeDeliverablePackage, scaffoldGameWorkspace } from "../src/scaffold.js";
import { inspectTaskWorkspace } from "../src/task-preview.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const hasLocalBrowser = Boolean(resolveChromiumExecutable());

describe("Fun-First greybox playability gate & 4-frame visual critic harness", () => {
  it.skipIf(!hasLocalBrowser)(
    "passes a real interactive greybox game, captures 4 retina screenshots, and rejects a fake auto-win game",
    async () => {
      const batchesRoot = await mkdtemp(path.join(os.tmpdir(), "factory-playtest-"));
      tempDirs.push(batchesRoot);
      const slotDir = path.join(batchesRoot, ".staging", "Batch-010", "slot-001");

      await scaffoldGameWorkspace({
        workspacePath: slotDir,
        gameSlug: "Draft-001",
        renderMode: "3d",
      });

      const packageDir = await finalizeDraftPackageToSlug({
        workspacePath: slotDir,
        draftSlug: "Draft-001",
        finalSlug: "Sky-Hop-Toy",
        renderMode: "2d",
        category: "arcade",
        shortDescription: "Tap and drag to hop across glowing pads!",
      });

      // Write a genuine playable Canvas 2D greybox with Home -> Play -> Pause -> Lose -> Instant Reset
      await writeFile(
        path.join(packageDir, "js", "main.js"),
        `
(function () {
  var canvas = document.getElementById('game-canvas');
  canvas.width = 390;
  canvas.height = 844;
  var ctx = canvas.getContext('2d');
  var state = { screen: 'home', score: 0, level: 1, won: false, lost: false, paused: false, playerX: 195, playerY: 620, ticks: 0 };

  var startBtn = document.createElement('button');
  startBtn.setAttribute('data-qa', 'start');
  startBtn.textContent = 'TAP TO PLAY';
  startBtn.style.cssText = 'position:absolute;bottom:120px;left:50%;transform:translateX(-50%);padding:14px 28px;border-radius:14px;border:none;background:#f59e0b;color:#111827;font-weight:700;font-size:16px;';
  document.getElementById('game-frame').appendChild(startBtn);

  function render() {
    var bgGrad = ctx.createLinearGradient(0, 0, 0, 844);
    bgGrad.addColorStop(0, '#0f172a');
    bgGrad.addColorStop(1, '#1e3a8a');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, 390, 844);

    // Midground platforms
    ctx.fillStyle = '#38bdf8';
    for (var i = 0; i < 4; i++) {
      ctx.fillRect(45 + i * 75, 220 + ((i * 110 + state.ticks) % 420), 62, 16);
    }

    // High-contrast foreground player
    ctx.fillStyle = state.lost ? '#ef4444' : '#facc15';
    ctx.beginPath();
    ctx.arc(state.playerX, state.playerY, 24, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 22px sans-serif';
    ctx.fillText(state.screen === 'home' ? 'SKY HOP' : 'SCORE ' + state.score, 24, 52);
    if (state.lost) {
      ctx.fillStyle = 'rgba(15,23,42,0.82)';
      ctx.fillRect(45, 300, 300, 180);
      ctx.fillStyle = '#f8fafc';
      ctx.fillText('TRY AGAIN!', 125, 385);
    }
  }

  function startGame() {
    state.screen = 'playing';
    state.won = false;
    state.lost = false;
    state.paused = false;
    state.score = 0;
    startBtn.style.display = 'none';
    render();
  }

  startBtn.addEventListener('click', startGame);
  canvas.addEventListener('pointermove', function (e) {
    if (state.screen === 'playing' && !state.paused) {
      var r = canvas.getBoundingClientRect();
      state.playerX = Math.max(30, Math.min(360, ((e.clientX - r.left) / Math.max(1, r.width)) * 390));
      state.score += 1;
      render();
    }
  });

  window.advanceTime = function (ms) {
    if (state.screen === 'playing' && !state.paused) {
      state.ticks += Math.round(ms / 16);
      render();
    }
  };
  window.render_game_to_text = function () { return JSON.stringify(state); };
  window.__gameTest = {
    version: 3,
    getState: function () { return Object.assign({}, state); },
    startGame: startGame,
    pause: function () { state.paused = true; render(); },
    resume: function () { state.paused = false; render(); },
    restart: function () { startGame(); },
    forceLose: function () { state.lost = true; state.screen = 'result'; render(); },
    step: window.advanceTime
  };
  render();
})();
`,
        "utf8",
      );

      const logsDir = path.join(slotDir, "logs");
      const gatePass = await runGreyboxPlayabilityGate(packageDir, logsDir);
      expect(gatePass.available).toBe(true);
      expect(gatePass.passed).toBe(true);
      expect(gatePass.failures).toHaveLength(0);

      const captured = await captureVisualCriticKeyframes(packageDir, slotDir);
      expect(captured.available).toBe(true);
      expect(captured.frames).toHaveLength(4);
      expect(captured.frames.every((f) => f.nonBlank)).toBe(true);
      expect(captured.hardVisualFailures).toHaveLength(0);

      const wsSnap = await inspectTaskWorkspace(batchesRoot, {
        id: "t_hop",
        gameNumber: 1,
        gameSlug: "Sky-Hop-Toy",
        workspacePath: slotDir,
        batch: { code: "Batch-010" },
      });
      expect(wsSnap.playtestFrames).toHaveLength(4);
      expect(wsSnap.playtestFrames[0]?.label).toContain("首页封面");

      // Now inject a FAKE auto-win bug (wins automatically while AFK) and verify gate catches it!
      await writeFile(
        path.join(packageDir, "js", "main.js"),
        `
(function () {
  var canvas = document.getElementById('game-canvas');
  canvas.width = 390; canvas.height = 844;
  var ctx = canvas.getContext('2d');
  ctx.fillStyle = '#2563eb'; ctx.fillRect(0, 0, 390, 844);
  var state = { screen: 'home', won: false, lost: false };
  window.advanceTime = function () { if (state.screen === 'playing') state.won = true; };
  window.__gameTest = {
    version: 3,
    getState: function () { return state; },
    startGame: function () { state.screen = 'playing'; },
    restart: function () { state.screen = 'playing'; state.won = false; }
  };
})();
`,
        "utf8",
      );

      const gateFake = await runGreyboxPlayabilityGate(packageDir, logsDir);
      expect(gateFake.passed).toBe(false);
      expect(gateFake.failures.map((f) => f.id)).toContain("active-play-and-no-autowin");
    },
    30_000,
  );

  it.skipIf(!hasLocalBrowser)(
    "boots a concise FactoryKit game and passes both unified playtest telemetry and official package audit",
    async () => {
      const batchesRoot = await mkdtemp(path.join(os.tmpdir(), "factory-kit-e2e-"));
      tempDirs.push(batchesRoot);
      const slotDir = path.join(batchesRoot, ".staging", "Batch-011", "slot-001");
      const auditRoot = path.join(batchesRoot, "audit-evidence");

      const { packageDir } = await scaffoldGameWorkspace({
        workspacePath: slotDir,
        gameSlug: "Orbit-Catch-Dash",
        renderMode: "2d",
        category: "arcade",
        shortDescription: "Drag the magnet paddle to catch falling stars!",
      });

      const [audioPack] = await Promise.all([
        generateAudioAssetsForPackage({
          packageDir,
          styleIndex: 1,
          bgmBpm: 124,
          audioAssets: [{ id: "sfx_star_catch", role: "collect", prompt: "Star catch chime" }],
        }),
        writeFile(
          path.join(packageDir, "js", "main.js"),
          `(function () {
  var px = 195;
  var stars = [];
  window.FactoryKit.boot({
    title: "Orbit Catch Dash",
    subtitle: "Drag to steer and catch glowing stars!",
    levelCount: 6,
    initLevel: function (lv) {
      px = 195;
      stars = [
        { x: 95, y: 180, vy: 110 + lv * 15, color: "#38bdf8" },
        { x: 265, y: 260, vy: 130 + lv * 15, color: "#fbbf24" }
      ];
    },
    onPointerMove: function (ptr, api) {
      px = ptr.x;
      api.addScore(1);
      api.audio.play("sfx_star_catch");
    },
    update: function (dt) {
      for (var i = 0; i < stars.length; i++) {
        stars[i].y += stars[i].vy * dt;
        if (stars[i].y > 800) stars[i].y = 140;
      }
    },
    render: function (ctx) {
      var grad = ctx.createLinearGradient(0, 0, 0, 844);
      grad.addColorStop(0, "#0f172a");
      grad.addColorStop(1, "#1e3a8a");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 390, 844);
      for (var i = 0; i < stars.length; i++) {
        ctx.fillStyle = stars[i].color;
        ctx.beginPath();
        ctx.arc(stars[i].x, stars[i].y, 16, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = "#f97316";
      ctx.fillRect(px - 44, 700, 88, 18);
    }
  });
})();
`,
          "utf8",
        ),
      ]);

      expect(audioPack.count).toBeGreaterThanOrEqual(8);
      await upsertAssetMapEntries(packageDir, audioPack.mapEntries);
      await sanitizeDeliverablePackage(packageDir, "Orbit-Catch-Dash");

      const unified = await runUnifiedPlaytestAndVisualGate(packageDir, slotDir);
      expect(unified.available).toBe(true);
      expect(unified.passed).toBe(true);
      expect(unified.frames).toHaveLength(4);
      expect(unified.failures).toEqual([]);

      const official = await executeOfficialPackageAudit({
        packageDir,
        auditWorkflow: path.join(config.skillsRoot, "h5-package-audit-workflow"),
        auditRoot,
        projectRoot: config.projectRoot,
      });
      expect(official.status).toBe("PASS");
    },
    45_000,
  );
});
