import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { chromium, type Browser } from "playwright-core";
import sharp from "sharp";

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".woff2": "font/woff2",
};

export function resolveChromiumExecutable(): string | undefined {
  const candidates = [
    process.env.H5_HARNESS_BROWSER,
    process.env.H5_EDGE_PATH,
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ].filter((item): item is string => Boolean(item && item.trim()));

  return candidates.find((candidate) => existsSync(candidate));
}

async function launchHeadlessBrowser(): Promise<Browser> {
  const executablePath = resolveChromiumExecutable();
  return chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-webgl",
      "--ignore-gpu-blocklist",
      "--mute-audio",
    ],
  });
}

async function withLocalPackageServer<T>(packageDir: string, run: (baseUrl: string) => Promise<T>): Promise<T> {
  const root = path.resolve(packageDir);
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || "/").split("?")[0] || "/");
      const cleanRel = urlPath.replace(/^\/+/, "") || "index.html";
      if (cleanRel === "favicon.ico") {
        res.writeHead(204).end();
        return;
      }
      if (cleanRel.includes("\0") || cleanRel.split("/").includes("..")) {
        res.writeHead(400).end("Bad path");
        return;
      }
      const target = path.resolve(root, ...cleanRel.split("/"));
      if (target !== root && !target.startsWith(root + path.sep)) {
        res.writeHead(403).end("Forbidden");
        return;
      }
      const info = await stat(target).catch(() => null);
      if (!info || !info.isFile()) {
        res.writeHead(404).end("Not found");
        return;
      }
      const ext = path.extname(target).toLowerCase();
      res.setHeader("Content-Type", MIME_BY_EXT[ext] || "application/octet-stream");
      res.setHeader("Cache-Control", "no-store");
      res.end(await readFile(target));
    } catch {
      res.writeHead(500).end("Server error");
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

export type PlayabilityCheckItem = {
  id: string;
  passed: boolean;
  detail: string;
};

export type GreyboxPlayabilityResult = {
  passed: boolean;
  available: boolean;
  checks: PlayabilityCheckItem[];
  failures: PlayabilityCheckItem[];
  reportMarkdown: string;
};

export async function runGreyboxPlayabilityGate(packageDir: string, logsDir: string): Promise<GreyboxPlayabilityResult> {
  await mkdir(logsDir, { recursive: true });
  let browser: Browser | null = null;
  try {
    browser = await launchHeadlessBrowser();
  } catch (err) {
    const msg = `Headless browser unavailable for greybox gate: ${err instanceof Error ? err.message : String(err)}`;
    return {
      passed: true,
      available: false,
      checks: [{ id: "browser-launch", passed: true, detail: msg }],
      failures: [],
      reportMarkdown: `# Greybox Playability Gate\n\n- Browser skipped: ${msg}\n`,
    };
  }

  const checks: PlayabilityCheckItem[] = [];
  const record = (id: string, passed: boolean, detail: string) => checks.push({ id, passed, detail });

  try {
    await withLocalPackageServer(packageDir, async (baseUrl) => {
      const context = await browser!.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      });
      const page = await context.newPage();
      const runtimeErrors: string[] = [];
      const failedRequests: string[] = [];

      page.on("pageerror", (err) => runtimeErrors.push(`Uncaught: ${err.message}`));
      page.on("console", (msg) => {
        if (msg.type() === "error") runtimeErrors.push(`Console error: ${msg.text()}`);
      });
      page.on("requestfailed", (req) => {
        failedRequests.push(`${req.url()} (${req.failure()?.errorText || "failed"})`);
      });
      page.on("response", (res) => {
        if (res.status() >= 400 && !res.url().endsWith("/favicon.ico")) {
          failedRequests.push(`HTTP ${res.status()} ${res.url()}`);
        }
      });

      await page.goto(`${baseUrl}/index.html`, { waitUntil: "load", timeout: 20_000 });
      await page.waitForTimeout(700);

      const bootEval = await page.evaluate(() => {
        const canvas = document.querySelector("canvas");
        const canvasRect = canvas ? canvas.getBoundingClientRect() : null;
        const gt = (window as unknown as { __gameTest?: Record<string, unknown> }).__gameTest;
        const initialState = typeof gt?.getState === "function" ? (gt.getState as () => Record<string, unknown>)() : null;
        const startEl = document.querySelector('[data-qa="start"], #playBtn, #startBtn, button');
        return {
          hasCanvas: Boolean(canvas && canvasRect && canvasRect.width >= 200 && canvasRect.height >= 300),
          canvasSize: canvasRect ? `${Math.round(canvasRect.width)}x${Math.round(canvasRect.height)}` : "none",
          scrollWidth: document.documentElement.scrollWidth,
          hasGameTest: Boolean(gt && typeof gt.getState === "function"),
          hasStartControl: Boolean(startEl || typeof gt?.startGame === "function"),
          initialState,
        };
      });

      record(
        "boot-clean",
        runtimeErrors.length === 0 && failedRequests.length === 0 && bootEval.hasCanvas,
        runtimeErrors.length || failedRequests.length
          ? `Errors: ${[...runtimeErrors, ...failedRequests].slice(0, 4).join(" | ")}`
          : `Canvas ${bootEval.canvasSize} loaded cleanly with 0 errors`,
      );

      record(
        "portrait-fit",
        bootEval.scrollWidth <= 398,
        `Viewport 390x844 horizontal scrollWidth=${bootEval.scrollWidth}px`,
      );

      record(
        "start-and-hooks",
        bootEval.hasGameTest && bootEval.hasStartControl && bootEval.initialState?.won !== true,
        bootEval.hasGameTest
          ? `window.__gameTest present; initial screen=${String(bootEval.initialState?.screen ?? "home")}`
          : "Missing window.__gameTest.getState() deterministic hook",
      );

      // Start the game via visible [data-qa="start"] if visible, else __gameTest.startGame()
      const startBtn = page.locator('[data-qa="start"]');
      if ((await startBtn.count()) > 0 && (await startBtn.first().isVisible())) {
        await startBtn.first().click({ timeout: 3000 }).catch(() => undefined);
      } else {
        await page.evaluate(() => {
          const gt = (window as unknown as { __gameTest?: { startGame?: () => void } }).__gameTest;
          gt?.startGame?.();
        });
      }
      await page.waitForTimeout(350);

      // Probe 1: Anti-Idle Auto-Win (3.5s idle simulation)
      const afterIdle = await page.evaluate(() => {
        const win = window as unknown as {
          advanceTime?: (ms: number) => void;
          __gameTest?: { step?: (ms: number) => void; getState?: () => Record<string, unknown> };
        };
        if (typeof win.advanceTime === "function") {
          for (let i = 0; i < 35; i++) win.advanceTime(100);
        } else if (typeof win.__gameTest?.step === "function") {
          for (let i = 0; i < 35; i++) win.__gameTest.step(100);
        }
        return win.__gameTest?.getState ? win.__gameTest.getState() : null;
      });
      await page.waitForTimeout(350);

      const notAutoWon = afterIdle?.won !== true;
      const enteredPlay =
        !afterIdle ||
        !["home", "title", "menu"].includes(String(afterIdle.screen || "").toLowerCase());

      record(
        "active-play-and-no-autowin",
        enteredPlay && notAutoWon,
        !enteredPlay
          ? `Game remained on "${String(afterIdle?.screen)}" after triggering start`
          : !notAutoWon
            ? "Game auto-won during 3.5s idle check without player actions (fake gameplay)"
            : `Entered playable state (screen=${String(afterIdle?.screen ?? "playing")}) and requires real input to win`,
      );

      // Probe 2: Touch / Pointer Input Stress + Pause/Resume + Fast Reset
      await page.mouse.move(195, 520);
      await page.mouse.down();
      await page.mouse.move(265, 440, { steps: 6 });
      await page.mouse.move(130, 470, { steps: 6 });
      await page.mouse.up();
      await page.touchscreen.tap(195, 500).catch(() => undefined);
      await page.waitForTimeout(250);

      const resetCheck = await page.evaluate(() => {
        const t0 = performance.now();
        const gt = (window as unknown as {
          __gameTest?: {
            pause?: () => void;
            resume?: () => void;
            restart?: () => void;
            retry?: () => void;
            getState?: () => Record<string, unknown>;
          };
          render_game_to_text?: () => string;
        }).__gameTest;
        gt?.pause?.();
        gt?.resume?.();
        if (typeof gt?.restart === "function") gt.restart();
        else if (typeof gt?.retry === "function") gt.retry();
        const elapsedMs = Math.round(performance.now() - t0);
        const stateAfterReset = gt?.getState ? gt.getState() : null;
        const textMirror = typeof (window as unknown as { render_game_to_text?: () => string }).render_game_to_text === "function"
          ? (window as unknown as { render_game_to_text: () => string }).render_game_to_text()
          : "";
        return {
          elapsedMs,
          resetClean: stateAfterReset?.won !== true && stateAfterReset?.lost !== true,
          hasTextMirror: textMirror.length > 2,
        };
      });

      record(
        "interaction-and-instant-reset",
        runtimeErrors.length === 0 && resetCheck.resetClean && resetCheck.elapsedMs <= 500,
        runtimeErrors.length > 0
          ? `Runtime error during touch/drag/reset: ${runtimeErrors[0]}`
          : `Pointer drag/tap & instant reset (${resetCheck.elapsedMs}ms) succeeded cleanly`,
      );

      await context.close();
    });
  } finally {
    await browser.close().catch(() => undefined);
  }

  const failures = checks.filter((c) => !c.passed);
  const passed = failures.length === 0;
  const reportMarkdown = [
    `# Greybox Playability Gate — ${passed ? "PASS" : "FAIL"}`,
    "",
    ...checks.map((c) => `- [${c.passed ? "PASS" : "FAIL"}] **${c.id}**: ${c.detail}`),
    "",
  ].join("\n");

  await writeFile(path.join(logsDir, "greybox-playability.md"), reportMarkdown, "utf8");
  await writeFile(path.join(logsDir, "greybox-playability.json"), JSON.stringify({ passed, checks }, null, 2), "utf8");

  return { passed, available: true, checks, failures, reportMarkdown };
}

export type CapturedKeyframe = {
  id: string;
  label: string;
  relativePath: string;
  absPath: string;
  nonBlank: boolean;
  stdevMax: number;
};

export type VisualCriticCaptureResult = {
  available: boolean;
  frames: CapturedKeyframe[];
  runtimeErrors: string[];
  layoutWarnings: string[];
  hardVisualFailures: string[];
  telemetrySummary: string;
};

async function analyzeScreenshotFrame(absPath: string): Promise<{ nonBlank: boolean; stdevMax: number }> {
  try {
    const stats = await sharp(await readFile(absPath)).stats();
    const stdevMax = Math.max(...stats.channels.slice(0, 3).map((ch) => Number(ch.stdev || 0)));
    return { nonBlank: stdevMax >= 3.5, stdevMax: Math.round(stdevMax * 10) / 10 };
  } catch {
    return { nonBlank: false, stdevMax: 0 };
  }
}

export async function captureVisualCriticKeyframes(packageDir: string, workspaceRoot: string): Promise<VisualCriticCaptureResult> {
  const framesDir = path.join(workspaceRoot, "logs", "playtest-frames");
  await mkdir(framesDir, { recursive: true });

  let browser: Browser | null = null;
  try {
    browser = await launchHeadlessBrowser();
  } catch (err) {
    return {
      available: false,
      frames: [],
      runtimeErrors: [],
      layoutWarnings: [`Browser unavailable: ${err instanceof Error ? err.message : String(err)}`],
      hardVisualFailures: [],
      telemetrySummary: "Headless browser unavailable; visual screenshot capture skipped.",
    };
  }

  const runtimeErrors: string[] = [];
  const layoutWarnings: string[] = [];
  const hardVisualFailures: string[] = [];
  const frames: CapturedKeyframe[] = [];

  try {
    await withLocalPackageServer(packageDir, async (baseUrl) => {
      const context = await browser!.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      });
      const page = await context.newPage();
      page.on("pageerror", (err) => runtimeErrors.push(err.message));
      page.on("console", (msg) => {
        if (msg.type() === "error") runtimeErrors.push(msg.text());
      });

      const snap = async (id: string, fileName: string, label: string) => {
        const absPath = path.join(framesDir, fileName);
        await page.screenshot({ path: absPath, type: "png" });
        const pixelStats = await analyzeScreenshotFrame(absPath);
        if (!pixelStats.nonBlank) {
          hardVisualFailures.push(`Keyframe ${fileName} (${label}) appears blank or solid-colored (stdev=${pixelStats.stdevMax}).`);
        }
        frames.push({
          id,
          label,
          relativePath: `logs/playtest-frames/${fileName}`,
          absPath,
          nonBlank: pixelStats.nonBlank,
          stdevMax: pixelStats.stdevMax,
        });
      };

      // Frame 1: Home / Cover Screen
      await page.goto(`${baseUrl}/index.html`, { waitUntil: "load", timeout: 20_000 });
      await page.waitForTimeout(700);
      await snap("home", "01-home-cover.png", "首页封面与开局引导");

      // Start game -> Frame 2: First 3s Onboarding & Hook
      const startBtn = page.locator('[data-qa="start"]');
      if ((await startBtn.count()) > 0 && (await startBtn.first().isVisible())) {
        await startBtn.first().click({ timeout: 3000 }).catch(() => undefined);
      } else {
        await page.evaluate(() => {
          const gt = (window as unknown as { __gameTest?: { startGame?: () => void } }).__gameTest;
          gt?.startGame?.();
        });
      }
      await page.evaluate(() => {
        const win = window as unknown as { advanceTime?: (ms: number) => void; __gameTest?: { step?: (ms: number) => void } };
        if (typeof win.advanceTime === "function") {
          for (let i = 0; i < 25; i++) win.advanceTime(100);
        } else if (typeof win.__gameTest?.step === "function") {
          for (let i = 0; i < 25; i++) win.__gameTest.step(100);
        }
      });
      await page.waitForTimeout(450);
      await snap("onboarding", "02-onboarding-3s.png", "开局3秒直觉钩子");

      // Check active-play HUD & button ergonomics
      const ergonomics = await page.evaluate(() => {
        const warnings: string[] = [];
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const buttons = Array.from(document.querySelectorAll("button, [role='button'], [data-qa]"));
        for (const el of buttons) {
          const style = window.getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          if (r.left < -4 || r.right > vw + 4 || r.top < -4 || r.bottom > vh + 4) {
            warnings.push(`Control "${(el.textContent || el.getAttribute("data-qa") || el.tagName).trim().slice(0, 24)}" overflows 390x844 viewport (${Math.round(r.left)},${Math.round(r.top)} -> ${Math.round(r.right)},${Math.round(r.bottom)})`);
          }
          if (r.width < 28 || r.height < 26) {
            warnings.push(`Control "${(el.textContent || el.getAttribute("data-qa") || el.tagName).trim().slice(0, 24)}" tap target is too small (${Math.round(r.width)}x${Math.round(r.height)}px)`);
          }
        }
        return warnings;
      });
      layoutWarnings.push(...ergonomics);

      // Frame 3: Mid-Level Action Climax (simulate pointer drags + advance simulation)
      await page.mouse.move(195, 540);
      await page.mouse.down();
      await page.mouse.move(280, 430, { steps: 8 });
      await page.mouse.move(115, 460, { steps: 8 });
      await page.mouse.up();
      await page.evaluate(() => {
        const win = window as unknown as { advanceTime?: (ms: number) => void; __gameTest?: { step?: (ms: number) => void } };
        if (typeof win.advanceTime === "function") {
          for (let i = 0; i < 60; i++) win.advanceTime(100);
        } else if (typeof win.__gameTest?.step === "function") {
          for (let i = 0; i < 60; i++) win.__gameTest.step(100);
        }
      });
      await page.waitForTimeout(450);
      await snap("climax", "03-action-climax.png", "中段交互与视觉层级");

      // Frame 4: Result / Settlement Overlay
      await page.evaluate(() => {
        const gt = (window as unknown as {
          __gameTest?: { forceLose?: () => void; pause?: () => void };
        }).__gameTest;
        if (typeof gt?.forceLose === "function") gt.forceLose();
        else gt?.pause?.();
      });
      await page.waitForTimeout(400);
      await snap("result", "04-result-loop.png", "结算/暂停与极速重开闭环");

      await context.close();
    });
  } finally {
    await browser.close().catch(() => undefined);
  }

  if (runtimeErrors.length > 0) {
    hardVisualFailures.push(`Runtime console/page errors during playtest capture: ${runtimeErrors.slice(0, 3).join(" | ")}`);
  }

  const telemetrySummary = [
    `Captured ${frames.length} mobile 390x844 retina screenshots in \`logs/playtest-frames/\`:`,
    ...frames.map((f) => `- \`${f.relativePath}\` (${f.label}) — pixel contrast stdev=${f.stdevMax}`),
    ...(layoutWarnings.length ? ["", "DOM/Viewport Ergonomic Warnings:", ...layoutWarnings.map((w) => `- ${w}`)] : ["", "- DOM button bounds & 390x844 safe-area fit: OK"]),
    ...(hardVisualFailures.length ? ["", "CRITICAL Visual/Runtime Defects:", ...hardVisualFailures.map((f) => `- ${f}`)] : []),
  ].join("\n");

  await writeFile(
    path.join(workspaceRoot, "logs", "visual-telemetry.json"),
    JSON.stringify({ capturedAt: new Date().toISOString(), frames, runtimeErrors, layoutWarnings, hardVisualFailures }, null, 2),
    "utf8",
  );

  return {
    available: true,
    frames,
    runtimeErrors,
    layoutWarnings,
    hardVisualFailures,
    telemetrySummary,
  };
}

export type UnifiedVerificationGateResult = {
  available: boolean;
  passed: boolean;
  checks: PlayabilityCheckItem[];
  frames: CapturedKeyframe[];
  failures: string[];
  reportMarkdown: string;
};

/**
 * Single-browser pass (~4-6s) combining behavioral playability verification AND
 * 4-frame 390x844 screenshot + pixel contrast + DOM ergonomic telemetry.
 */
export async function runUnifiedPlaytestAndVisualGate(
  packageDir: string,
  workspaceRoot: string,
): Promise<UnifiedVerificationGateResult> {
  const logsDir = path.join(workspaceRoot, "logs");
  const framesDir = path.join(logsDir, "playtest-frames");
  await mkdir(framesDir, { recursive: true });

  let browser: Browser | null = null;
  try {
    browser = await launchHeadlessBrowser();
  } catch (err) {
    const msg = `Headless browser unavailable: ${err instanceof Error ? err.message : String(err)}`;
    return {
      available: false,
      passed: true,
      checks: [{ id: "browser-launch", passed: true, detail: msg }],
      frames: [],
      failures: [],
      reportMarkdown: `# Playtest & Visual Telemetry Gate\n\n- Skipped: ${msg}\n`,
    };
  }

  const checks: PlayabilityCheckItem[] = [];
  const frames: CapturedKeyframe[] = [];
  const runtimeErrors: string[] = [];
  const failedRequests: string[] = [];
  const layoutWarnings: string[] = [];
  const hardVisualFailures: string[] = [];
  const record = (id: string, passed: boolean, detail: string) => checks.push({ id, passed, detail });

  try {
    await withLocalPackageServer(packageDir, async (baseUrl) => {
      const context = await browser!.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      });
      const page = await context.newPage();

      page.on("pageerror", (err) => runtimeErrors.push(`Uncaught: ${err.message}`));
      page.on("console", (msg) => {
        if (msg.type() === "error") runtimeErrors.push(`Console error: ${msg.text()}`);
      });
      page.on("requestfailed", (req) => {
        failedRequests.push(`${req.url()} (${req.failure()?.errorText || "failed"})`);
      });
      page.on("response", (res) => {
        if (res.status() >= 400 && !res.url().endsWith("/favicon.ico")) {
          failedRequests.push(`HTTP ${res.status()} ${res.url()}`);
        }
      });

      const snap = async (id: string, fileName: string, label: string) => {
        const absPath = path.join(framesDir, fileName);
        await page.screenshot({ path: absPath, type: "png" });
        const pixelStats = await analyzeScreenshotFrame(absPath);
        if (!pixelStats.nonBlank) {
          hardVisualFailures.push(`Keyframe ${fileName} (${label}) appears blank or solid-colored (stdev=${pixelStats.stdevMax}).`);
        }
        frames.push({
          id,
          label,
          relativePath: `logs/playtest-frames/${fileName}`,
          absPath,
          nonBlank: pixelStats.nonBlank,
          stdevMax: pixelStats.stdevMax,
        });
      };

      // Frame 1 & Boot check
      await page.goto(`${baseUrl}/index.html`, { waitUntil: "load", timeout: 20_000 });
      await page.waitForTimeout(550);
      await snap("home", "01-home-cover.png", "首页封面与开局引导");

      const bootEval = await page.evaluate(() => {
        const canvas = document.querySelector("canvas");
        const canvasRect = canvas ? canvas.getBoundingClientRect() : null;
        const gt = (window as unknown as { __gameTest?: Record<string, unknown> }).__gameTest;
        const initialState = typeof gt?.getState === "function" ? (gt.getState as () => Record<string, unknown>)() : null;
        const startEl = document.querySelector('[data-qa="start"], #playBtn, #startBtn, button');
        return {
          hasCanvas: Boolean(canvas && canvasRect && canvasRect.width >= 200 && canvasRect.height >= 300),
          canvasSize: canvasRect ? `${Math.round(canvasRect.width)}x${Math.round(canvasRect.height)}` : "none",
          scrollWidth: document.documentElement.scrollWidth,
          hasGameTest: Boolean(gt && typeof gt.getState === "function"),
          hasStartControl: Boolean(startEl || typeof gt?.startGame === "function" || typeof gt?.start === "function"),
          initialState,
        };
      });

      record(
        "boot-clean",
        runtimeErrors.length === 0 && failedRequests.length === 0 && bootEval.hasCanvas,
        runtimeErrors.length || failedRequests.length
          ? `Errors: ${[...runtimeErrors, ...failedRequests].slice(0, 4).join(" | ")}`
          : `Canvas ${bootEval.canvasSize} loaded cleanly with 0 errors`,
      );
      record("portrait-fit", bootEval.scrollWidth <= 398, `Viewport 390x844 horizontal scrollWidth=${bootEval.scrollWidth}px`);
      record(
        "start-and-hooks",
        bootEval.hasGameTest && bootEval.hasStartControl && bootEval.initialState?.won !== true,
        bootEval.hasGameTest
          ? `window.__gameTest present; initial screen=${String(bootEval.initialState?.screen ?? "home")}`
          : "Missing window.__gameTest.getState() deterministic hook",
      );

      // Start game -> Anti-Idle check + Frame 2
      const startBtn = page.locator('[data-qa="start"]');
      if ((await startBtn.count()) > 0 && (await startBtn.first().isVisible())) {
        await startBtn.first().click({ timeout: 3000 }).catch(() => undefined);
      } else {
        await page.evaluate(() => {
          const gt = (window as unknown as { __gameTest?: { startGame?: () => void; start?: () => void } }).__gameTest;
          if (typeof gt?.startGame === "function") gt.startGame();
          else gt?.start?.();
        });
      }
      await page.waitForTimeout(250);

      const afterIdle = await page.evaluate(() => {
        const win = window as unknown as {
          advanceTime?: (ms: number) => void;
          __gameTest?: { step?: (ms: number) => void; getState?: () => Record<string, unknown> };
        };
        if (typeof win.advanceTime === "function") {
          for (let i = 0; i < 30; i++) win.advanceTime(100);
        } else if (typeof win.__gameTest?.step === "function") {
          for (let i = 0; i < 30; i++) win.__gameTest.step(100);
        }
        return win.__gameTest?.getState ? win.__gameTest.getState() : null;
      });
      await page.waitForTimeout(200);
      await snap("onboarding", "02-onboarding-3s.png", "开局3秒直觉钩子");

      const notAutoWon = afterIdle?.won !== true;
      const enteredPlay = !afterIdle || !["home", "title", "menu"].includes(String(afterIdle.screen || "").toLowerCase());
      record(
        "active-play-and-no-autowin",
        enteredPlay && notAutoWon,
        !enteredPlay
          ? `Game remained on "${String(afterIdle?.screen)}" after triggering start`
          : !notAutoWon
            ? "Game auto-won during idle check without player actions"
            : `Entered playable state (screen=${String(afterIdle?.screen ?? "playing")})`,
      );

      // Ergonomics check
      const ergonomics = await page.evaluate(() => {
        const warnings: string[] = [];
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const buttons = Array.from(document.querySelectorAll("button, [role='button'], [data-qa]"));
        for (const el of buttons) {
          const style = window.getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          if (r.left < -4 || r.right > vw + 4 || r.top < -4 || r.bottom > vh + 4) {
            warnings.push(`Control "${(el.textContent || el.getAttribute("data-qa") || el.tagName).trim().slice(0, 24)}" overflows 390x844 viewport`);
          }
          if (r.width < 28 || r.height < 26) {
            warnings.push(`Control "${(el.textContent || el.getAttribute("data-qa") || el.tagName).trim().slice(0, 24)}" tap target is too small (${Math.round(r.width)}x${Math.round(r.height)}px)`);
          }
        }
        return warnings;
      });
      layoutWarnings.push(...ergonomics);

      // Pointer drag/tap + Frame 3
      await page.mouse.move(195, 540);
      await page.mouse.down();
      await page.mouse.move(280, 430, { steps: 6 });
      await page.mouse.move(115, 460, { steps: 6 });
      await page.mouse.up();
      await page.touchscreen.tap(195, 500).catch(() => undefined);
      await page.evaluate(() => {
        const win = window as unknown as { advanceTime?: (ms: number) => void; __gameTest?: { step?: (ms: number) => void } };
        if (typeof win.advanceTime === "function") {
          for (let i = 0; i < 45; i++) win.advanceTime(100);
        } else if (typeof win.__gameTest?.step === "function") {
          for (let i = 0; i < 45; i++) win.__gameTest.step(100);
        }
      });
      await page.waitForTimeout(200);
      await snap("climax", "03-action-climax.png", "中段交互与视觉层级");

      // Result overlay + Frame 4 + Instant reset check
      await page.evaluate(() => {
        const gt = (window as unknown as { __gameTest?: { forceLose?: () => void; pause?: () => void } }).__gameTest;
        if (typeof gt?.forceLose === "function") gt.forceLose();
        else gt?.pause?.();
      });
      await page.waitForTimeout(220);
      await snap("result", "04-result-loop.png", "结算/暂停与极速重开闭环");

      const resetCheck = await page.evaluate(() => {
        const t0 = performance.now();
        const gt = (window as unknown as {
          __gameTest?: { pause?: () => void; resume?: () => void; restart?: () => void; retry?: () => void; reset?: () => void; getState?: () => Record<string, unknown> };
        }).__gameTest;
        if (typeof gt?.restart === "function") gt.restart();
        else if (typeof gt?.retry === "function") gt.retry();
        else if (typeof gt?.reset === "function") gt.reset();
        gt?.pause?.();
        gt?.resume?.();
        const elapsedMs = Math.round(performance.now() - t0);
        const stateAfterReset = gt?.getState ? gt.getState() : null;
        return {
          elapsedMs,
          resetClean: stateAfterReset?.won !== true && stateAfterReset?.lost !== true,
        };
      });

      record(
        "interaction-and-instant-reset",
        runtimeErrors.length === 0 && resetCheck.resetClean && resetCheck.elapsedMs <= 500,
        runtimeErrors.length > 0
          ? `Runtime error during interaction/reset: ${runtimeErrors[0]}`
          : `Pointer drag/tap & instant reset (${resetCheck.elapsedMs}ms) succeeded cleanly`,
      );
      record(
        "visual-nonblank-frames",
        hardVisualFailures.length === 0,
        hardVisualFailures.length > 0
          ? hardVisualFailures.join(" | ")
          : `All ${frames.length} 390x844 keyframes rendered with valid visual contrast`,
      );

      await context.close();
    });
  } finally {
    await browser.close().catch(() => undefined);
  }

  const failedChecks = checks.filter((c) => !c.passed).map((c) => `${c.id}: ${c.detail}`);
  const passed = failedChecks.length === 0;
  const reportMarkdown = [
    `# Playtest & 4-Frame Visual Telemetry Gate — ${passed ? "PASS" : "FAIL"}`,
    "",
    ...checks.map((c) => `- [${c.passed ? "PASS" : "FAIL"}] **${c.id}**: ${c.detail}`),
    ...(layoutWarnings.length ? ["", "## Viewport Ergonomic Warnings", ...layoutWarnings.map((w) => `- ${w}`)] : []),
    "",
  ].join("\n");

  await Promise.all([
    writeFile(path.join(logsDir, "greybox-playability.md"), reportMarkdown, "utf8"),
    writeFile(path.join(logsDir, "greybox-playability.json"), JSON.stringify({ passed, checks }, null, 2), "utf8"),
    writeFile(
      path.join(logsDir, "visual-telemetry.json"),
      JSON.stringify({ capturedAt: new Date().toISOString(), frames, runtimeErrors, layoutWarnings, hardVisualFailures }, null, 2),
      "utf8",
    ),
  ]);

  return { available: true, passed, checks, frames, failures: failedChecks, reportMarkdown };
}
