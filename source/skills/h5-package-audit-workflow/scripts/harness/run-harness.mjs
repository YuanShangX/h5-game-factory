import { chromium } from 'playwright';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer, healthCheck } from './static-server.mjs';
import { runBehavioral, contentHash } from './behavioral.mjs';

const VIEWPORTS = [
  { w: 320, h: 568 },
  { w: 360, h: 640 },
  { w: 375, h: 667 },
  { w: 390, h: 700 },
  { w: 430, h: 760 },
  { w: 428, h: 926 },
];
const PLAY_VP = { w: 375, h: 667 };
const WIN_TIMEOUT_MS = 8000;
const AUTO_NEXT_TIMEOUT_MS = 2500;
const CONTINUOUS_RUNTIME_MS = 10000;

function parseArgs(argv) {
  const args = { out: null, marker: null, adapter: null };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--root') args.root = argv[++i];
    else if (argv[i] === '--marker') args.marker = argv[++i];
    else if (argv[i] === '--adapter') args.adapter = argv[++i];
    else if (argv[i] === '--out') args.out = argv[++i];
  }
  return args;
}

const FPS_PROBE = `
(function () {
  if (window.__fps) return;
  var real = window.requestAnimationFrame.bind(window);
  window.__fps = { frames: [], appRaf: 0 };
  window.requestAnimationFrame = function (cb) {
    window.__fps.appRaf++;
    return real(cb);
  };
  function tick(t) { window.__fps.frames.push(t); real(tick); }
  real(tick);
})();
`;

function scanBadStrings(value, where, out) {
  const sample = typeof value === 'string' ? value : JSON.stringify(value);
  for (const [pattern, token] of [
    [/\bNaN\b/, 'NaN'],
    [/\bundefined\b/, 'undefined'],
    [/\[object Object\]/, '[object Object]'],
    [/\uFFFD/, 'replacement-character'],
    [/\bTODO\b/, 'TODO'],
  ]) {
    if (pattern.test(sample)) out.push({ where, token });
  }
}

function isPlayable(state) {
  const mode = state?.screen ?? state?.state ?? state?.mode;
  return !!state && !['home', 'start', 'pause', 'intro', 'countdown', 'transition'].includes(mode)
    && state.paused !== true && !state.won && !state.lost;
}

function hasNonZero(value) {
  if (typeof value === 'number') return Math.abs(value) > 0.0001;
  if (Array.isArray(value)) return value.some(hasNonZero);
  if (value && typeof value === 'object') return Object.values(value).some(hasNonZero);
  return value === true;
}

async function findBrowserExecutable() {
  if (process.env.H5_HARNESS_BROWSER) return process.env.H5_HARNESS_BROWSER;
  if (process.platform !== 'win32') return undefined;
  const candidates = [
    'C:\\Program Files\\CentBrowser\\chrome.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Chrome\\App\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {}
  }
  return undefined;
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args.root) {
    console.error('Usage: node run-harness.mjs --root <dir> [--marker text] [--adapter file] [--out dir]');
    process.exit(2);
  }

  const root = path.resolve(args.root);
  const outDir = path.resolve(args.out || path.join(root, '..', 'harness-out'));
  const shotsDir = path.join(outDir, 'screenshots');
  await fs.mkdir(shotsDir, { recursive: true });

  const verdict = {
    schema: 'harness-verdict/3',
    generatedAt: new Date().toISOString(),
    root,
    marker: args.marker || null,
    adapter: args.adapter ? path.resolve(args.adapter) : null,
    server: null,
    health: null,
    hookPresent: false,
    hookMeta: null,
    levelCount: null,
    entry: null,
    homeChecks: [],
    screenshots: [],
    levels: [],
    buttons: null,
    flow: null,
    input: null,
    audio: null,
    offline: null,
    fps: null,
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    badStrings: [],
    harnessError: null,
  };

  const adapterSource = args.adapter ? await fs.readFile(path.resolve(args.adapter), 'utf8') : null;
  let server;
  let browser;
  try {
    server = await startServer(root);
    verdict.server = { url: server.url, port: server.port, root: server.root };
    verdict.health = await healthCheck(server.url, args.marker);
    const executablePath = await findBrowserExecutable();
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });

    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({
        viewport: { width: vp.w, height: vp.h },
        deviceScaleFactor: 2,
        hasTouch: true,
        isMobile: true,
      });
      const page = await context.newPage();
      if (adapterSource) await page.addInitScript(adapterSource);
      await page.goto(server.url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(350);
      const homeCheck = await page.evaluate(async (expectedName) => {
        const visible = (node) => !!node && node.offsetParent !== null;
        const hook = window.__gameTest;
        const before = hook?.getState?.() || null;
        await new Promise((resolve) => setTimeout(resolve, 350));
        const after = hook?.getState?.() || null;
        const home = document.querySelector('[data-qa="home"], #home');
        const title = document.querySelector('[data-qa="home-title"], #home h1, h1');
        const buttons = Array.from((home || document).querySelectorAll('button, [role="button"]')).filter(visible);
        return {
          hookPresent: !!hook,
          initialMode: before?.screen ?? before?.state ?? before?.mode ?? null,
          frozen: before != null && JSON.stringify(before) === JSON.stringify(after),
          visibleTitle: (title?.textContent || '').trim(),
          titleMatches: (title?.textContent || '').trim() === expectedName,
          browserTitleMatches: document.title.trim() === expectedName,
          visibleButtons: buttons.map((button) => (button.textContent || '').trim()),
          minimal: buttons.length === 1 && (buttons[0].textContent || '').trim() === 'START',
        };
      }, path.basename(root));
      verdict.homeChecks.push({ viewport: `${vp.w}x${vp.h}`, ...homeCheck });
      const file = path.join(shotsDir, `home-${vp.w}x${vp.h}.png`);
      await page.screenshot({ path: file });
      verdict.screenshots.push({ viewport: `${vp.w}x${vp.h}`, screen: 'home', file });
      if (homeCheck.hookPresent) {
        const visibleStart = page.locator('[data-qa="start"], #startBtn, #start-button').first();
        if (await visibleStart.isVisible()) await visibleStart.tap();
        else {
        await page.evaluate(() => {
          const button = document.querySelector('[data-qa="start"], #startBtn, #start-button');
          if (button && button.offsetParent !== null) button.click();
          else window.__gameTest.startGame?.();
        });
        }
        await page.waitForFunction(() => {
          const state = window.__gameTest?.getState?.();
          const mode = state?.screen ?? state?.state ?? state?.mode;
          return state && !['home', 'start', 'pause', 'intro', 'countdown', 'transition'].includes(mode) && state.paused !== true && !state.won && !state.lost;
        }, { timeout: 3000 }).catch(() => null);
        await page.waitForTimeout(700);
        const playFile = path.join(shotsDir, `play-${vp.w}x${vp.h}.png`);
        await page.screenshot({ path: playFile });
        verdict.screenshots.push({ viewport: `${vp.w}x${vp.h}`, screen: 'play', file: playFile });
      }
      await context.close();
    }

    const context = await browser.newContext({
      viewport: { width: PLAY_VP.w, height: PLAY_VP.h },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    await page.addInitScript(FPS_PROBE);
    if (adapterSource) await page.addInitScript(adapterSource);
    page.on('console', (message) => {
      if (message.type() === 'error') verdict.consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => verdict.pageErrors.push(error.message));
    page.on('requestfailed', (request) => verdict.failedRequests.push({ url: request.url(), failure: request.failure()?.errorText || null }));
    page.on('response', (response) => {
      if (response.status() >= 400) verdict.failedRequests.push({ url: response.url(), status: response.status() });
    });

    await page.goto(server.url, { waitUntil: 'domcontentloaded' });
    verdict.hookPresent = await page.waitForFunction(
      () => window.__gameTest && typeof window.__gameTest.getState === 'function',
      { timeout: 6000 },
    ).then(() => true).catch(() => false);

    if (!verdict.hookPresent) {
      await page.screenshot({ path: path.join(shotsDir, 'play-nohook.png') });
      await context.close();
    } else {
      verdict.hookMeta = await page.evaluate(() => ({ ...(window.__gameTest.meta || {}), version: window.__gameTest.version || 1 }));
      verdict.levelCount = await page.evaluate(() => {
        const levels = window.__gameTest.listLevels?.();
        return Array.isArray(levels) ? levels.length : Number(levels) || Number(window.__gameTest.meta?.levels) || 0;
      });
      const initialState = await page.evaluate(() => window.__gameTest.getState());
      const entryMode = verdict.hookMeta.entryMode || (verdict.hookMeta.directPlay === false ? 'cover-start' : 'direct-play');
      let startedState = initialState;
      let startVia = null;
      if (entryMode === 'cover-start') {
        const visibleStart = page.locator('[data-qa="start"], #startBtn, #start-button').first();
        if (await visibleStart.isVisible()) { await visibleStart.tap(); startVia='touch'; }
        else {
        startVia = await page.evaluate(() => {
          const b = document.querySelector('[data-qa="start"], #startBtn, #start-button');
          if (b && b.offsetParent !== null) { b.click(); return 'button'; }
          if (typeof window.__gameTest.startGame === 'function') { window.__gameTest.startGame(); return 'hook'; }
          return null;
        });
        }
        await page.waitForFunction(() => {
          const state = window.__gameTest.getState();
          const mode = state?.screen ?? state?.state ?? state?.mode;
          return state && !['home', 'start', 'pause', 'intro', 'countdown', 'transition'].includes(mode) && state.paused !== true && !state.won && !state.lost;
        }, { timeout: 3000 }).catch(() => null);
        startedState = await page.evaluate(() => window.__gameTest.getState());
      }
      verdict.entry = { entryMode, startVia, homeState: initialState, directPlay: isPlayable(startedState), startedState };
      verdict.buttons = await page.evaluate(() => ({
        visible: Array.from(document.querySelectorAll('button, [role="button"]'))
          .filter((button) => button.offsetParent !== null)
          .map((button) => ({ id: button.id || null, qa: button.dataset.qa || null, text: (button.textContent || '').trim() })),
      }));

      const doAction = (name) => page.evaluate((action) => {
        const fallback = { start: '#startBtn, #start-button, #start', pause: '#pauseBtn, #pause-button, #pause', resume: '#resumeBtn, #resume-button, #resume', restart: '#restartBtn, #restart-button, #restart', retry: '#retryBtn, #retry-button, #retry' };
        const button = document.querySelector(`[data-qa="${action}"], ${fallback[action] || ''}`);
        if (button && button.offsetParent !== null) {
          button.click();
          return 'button';
        }
        const gt = window.__gameTest;
        if (typeof gt[action] === 'function') {
          gt[action]();
          return 'hook';
        }
        return null;
      }, name);

      const solveCurrent = async () => {
        const plan = await page.evaluate(() => {
          try { return window.__gameTest.getPlan?.() || null; } catch { return null; }
        });
        if (Array.isArray(plan) && plan.length) {
          for (const move of plan) {
            await page.evaluate((item) => window.__gameTest.applyMove(item), move);
            const state = await page.evaluate(() => window.__gameTest.getState());
            if (state.won || state.lost) break;
          }
          return { evidence: 'plan', moves: plan.length };
        }
        const usedAutoWin = await page.evaluate(() => {
          if (typeof window.__gameTest.autoWin !== 'function') return false;
          window.__gameTest.autoWin();
          return true;
        });
        return { evidence: usedAutoWin ? 'autoWin' : 'no-plan-no-autowin', moves: 0 };
      };

      const flow = { pause: null, restart: null, autoNext: null, next: null, lose: null, retry: null, continuous: null };
      const pauseVia = await doAction('pause');
      await page.waitForTimeout(100);
      const paused = await page.evaluate(() => window.__gameTest.getState());
      const resumeVia = await doAction('resume');
      await page.waitForTimeout(100);
      const resumed = await page.evaluate(() => window.__gameTest.getState());
      flow.pause = {
        tested: !!pauseVia && !!resumeVia,
        ok: !!pauseVia && !!resumeVia && (paused.paused === true || paused.screen === 'pause') && isPlayable(resumed),
        paused,
        resumed,
      };

      const restartVia = await doAction('restart');
      await page.waitForTimeout(120);
      const restarted = await page.evaluate(() => window.__gameTest.getState());
      flow.restart = { tested: !!restartVia, ok: !!restartVia && isPlayable(restarted), state: restarted };

      verdict.input = await page.evaluate(() => {
        const gt = window.__gameTest;
        const read = () => gt.getInputState?.() || gt.getState?.().input || null;
        if (typeof gt.applyInput !== 'function' || typeof gt.getInputState !== 'function') return { supported: false };
        const actions = Array.isArray(gt.meta?.actions) ? gt.meta.actions : [];
        gt.applyInput({ phase: 'start', action: actions[0] || 'move', pointerId: 101, x: 0.25, y: 0.72, value: { x: 1, y: 0 } });
        gt.applyInput({ phase: 'start', action: actions[1] || 'primary', pointerId: 202, x: 0.82, y: 0.72, value: 1 });
        const during = read();
        gt.applyInput({ phase: 'end', action: actions[0] || 'move', pointerId: 101, value: 0 });
        const afterOne = read();
        gt.applyInput({ phase: 'end', action: actions[1] || 'primary', pointerId: 202, value: 0 });
        gt.applyInput({ phase: 'cancel-all' });
        const afterAll = read();
        const nonZero = (value) => {
          if (typeof value === 'number') return Math.abs(value) > 0.0001;
          if (Array.isArray(value)) return value.some(nonZero);
          if (value && typeof value === 'object') return Object.values(value).some(nonZero);
          return value === true;
        };
        return { supported: true, actions, during, afterOne, afterAll, multiTouch: nonZero(during), releaseZero: !nonZero(afterAll) };
      });

      const audioStates = [];
      const captureAudio = async (phase) => {
        const state = await page.evaluate(() => window.__gameTest.getAudioState?.() || window.__gameTest.getState?.().audio || null);
        audioStates.push({ phase, state });
      };
      await captureAudio('after-start');

      const count = verdict.levelCount;
      for (let level = 1; level <= count; level++) {
        await page.evaluate((id) => window.__gameTest.startLevel(id), level);
        await page.waitForTimeout(100);
        if (level === 2) await captureAudio('level-2');
        const levelPlayFile = path.join(shotsDir, `level-${level}-play.png`);
        await page.screenshot({ path: levelPlayFile });
        verdict.screenshots.push({ viewport: `${PLAY_VP.w}x${PLAY_VP.h}`, screen: level === count ? 'complex' : 'level-play', level, file: levelPlayFile });
        const startedAt = Date.now();
        const solved = await solveCurrent();
        const won = await page.waitForFunction(() => window.__gameTest.getState().won === true, { timeout: WIN_TIMEOUT_MS })
          .then(() => true).catch(() => false);
        if (won) await page.waitForTimeout(720);
        const finalState = await page.evaluate(() => window.__gameTest.getState());
        scanBadStrings(finalState, `level${level}.finalState`, verdict.badStrings);
        if (won) {
          const winFile = path.join(shotsDir, `level-${level}-win.png`);
          await page.screenshot({ path: winFile });
          verdict.screenshots.push({ viewport: `${PLAY_VP.w}x${PLAY_VP.h}`, screen: level === count ? 'final' : 'level-win', level, file: winFile });
        }
        verdict.levels.push({ level, won, evidence: solved.evidence, moves: solved.moves, msToWin: Date.now() - startedAt });
      }
      await page.evaluate(() => window.__gameTest.restart?.());
      await page.waitForTimeout(100);
      await captureAudio('after-restart');
      const bgmCounts = audioStates.map((item) => Number(item.state?.activeBgm ?? item.state?.activeBgmCount ?? 0));
      verdict.audio = {
        supported: audioStates.every((item) => item.state != null),
        states: audioStates,
        singleBgm: bgmCounts.every((count) => Number.isFinite(count) && count <= 1),
        maxActiveBgm: bgmCounts.length ? Math.max(...bgmCounts) : null,
      };

      if (count > 1) {
        await page.evaluate(() => window.__gameTest.startLevel(1));
        await page.waitForTimeout(100);
        await solveCurrent();
        const choiceVia = await page.waitForFunction(() => {
          const state = window.__gameTest.getState();
          return ['module', 'upgrade', 'choice'].includes(state.screen || state.state || state.mode)
            || !!document.querySelector('.module-card, [data-qa="upgrade-choice"]');
        }, { timeout: AUTO_NEXT_TIMEOUT_MS }).then(async () => page.evaluate(() => {
          const choice = document.querySelector('.module-card, [data-qa="upgrade-choice"]');
          if (choice && choice.offsetParent !== null) { choice.click(); return 'choice'; }
          return null;
        })).catch(() => null);
        const nextState = await page.waitForFunction(() => {
          const state = window.__gameTest.getState();
          return Number(state.level) > 1 && !state.won && !state.lost;
        }, { timeout: AUTO_NEXT_TIMEOUT_MS }).then(() => page.evaluate(() => window.__gameTest.getState())).catch(() => null);
        flow.autoNext = { tested: true, ok: !!nextState, via: choiceVia || 'automatic', state: nextState || await page.evaluate(() => window.__gameTest.getState()) };
      } else {
        flow.autoNext = { tested: false, optional: true, reason: 'single-level-or-endless' };
      }

      flow.next = { tested: false, optional: true, reason: 'compatibility-only' };

      if (verdict.hookMeta.hasLoseState) {
        await page.evaluate(() => window.__gameTest.startLevel?.(1));
        let forced;
        if(verdict.hookMeta.pipelineVersion===2) {
          const spec=JSON.parse(await fs.readFile(path.join(root,'qa-scenarios.json'),'utf8'));
          for(let i=0;i<spec.maxSteps;i++) {
            if(await page.evaluate(()=>window.__gameTest.getState().lost))break;
            await page.locator(`[data-action="${spec.lossAction}"]`).tap();
          }
          forced=true;
        } else forced = await page.evaluate(() => {
          if (typeof window.__gameTest.forceLose !== 'function') return false;
          window.__gameTest.forceLose();
          return true;
        });
        const reached = forced && await page.waitForFunction(() => window.__gameTest.getState().lost === true, { timeout: WIN_TIMEOUT_MS })
          .then(() => true).catch(() => false);
        flow.lose = { tested: forced, reached, method: verdict.hookMeta.pipelineVersion===2?'normal-input':'diagnostic' };
        if (reached) {
          const loseFile = path.join(shotsDir, 'lose.png');
          await page.screenshot({ path: loseFile });
          verdict.screenshots.push({ viewport: `${PLAY_VP.w}x${PLAY_VP.h}`, screen: 'lose', file: loseFile });
        }
        const retryVia = reached ? await doAction('retry') || await doAction('restart') : null;
        if (retryVia) await page.waitForFunction(() => {
          const state = window.__gameTest.getState();
          const mode = state?.screen ?? state?.state ?? state?.mode;
          return state && !['home', 'start', 'pause', 'intro', 'countdown', 'transition'].includes(mode) && state.paused !== true && !state.won && !state.lost;
        }, { timeout: 3000 }).catch(() => null);
        const retryState = await page.evaluate(() => window.__gameTest.getState());
        flow.retry = { tested: !!retryVia, ok: !!retryVia && isPlayable(retryState), state: retryState };
      } else {
        flow.lose = { tested: false, optional: true, reason: 'no-lose-state' };
        flow.retry = { tested: false, optional: true, reason: 'no-lose-state' };
      }

      const continuousKind = ['arcade', 'action', 'runner'].includes(verdict.hookMeta.kind);
      if (continuousKind) {
        await page.evaluate(() => window.__gameTest.startGame?.());
        const continuous = await page.evaluate(async (duration) => {
          const gt = window.__gameTest;
          const startedAt = performance.now();
          let inputs = 0;
          let restarts = 0;
          while (performance.now() - startedAt < duration) {
            if (typeof gt.applyInput === 'function') gt.applyInput({ type: 'audit-tick', dt: 16 });
            else if (typeof gt.step === 'function') gt.step(16);
            else return { supported: false, elapsedMs: performance.now() - startedAt, inputs, restarts, state: gt.getState() };
            inputs++;
            if (gt.getState()?.lost) {
              if (typeof gt.restart === 'function') gt.restart();
              else if (typeof gt.retry === 'function') gt.retry();
              restarts++;
            }
            await new Promise((resolve) => setTimeout(resolve, 16));
          }
          return { supported: true, elapsedMs: performance.now() - startedAt, inputs, restarts, state: gt.getState() };
        }, CONTINUOUS_RUNTIME_MS);
        flow.continuous = {
          tested: true,
          ok: continuous.supported && continuous.elapsedMs >= CONTINUOUS_RUNTIME_MS * 0.9 && continuous.inputs > 100,
          ...continuous,
        };
      } else {
        flow.continuous = { tested: false, optional: true, reason: 'non-continuous-kind' };
      }

      const fps = await page.evaluate(async () => {
        const frames = [];
        const appRafStart = window.__fps.appRaf;
        let running = true;
        function sample(time) {
          frames.push(time);
          if (running) requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        running = false;
        return { frames, appRafDelta: window.__fps.appRaf - appRafStart - frames.length };
      });
      if (fps.frames.length > 10) {
        const gaps = fps.frames.slice(1).map((time, index) => time - fps.frames[index]).sort((a, b) => a - b);
        const span = fps.frames.at(-1) - fps.frames[0];
        verdict.fps = {
          avgFps: Math.round((((fps.frames.length - 1) / span) * 1000) * 10) / 10,
          p95FrameMs: Math.round(gaps[Math.floor(gaps.length * 0.95)] * 10) / 10,
          sampleFrames: fps.frames.length,
          appRafDelta: fps.appRafDelta,
          animationActive: fps.appRafDelta > fps.frames.length * 0.5,
        };
      }

      verdict.flow = flow;
      scanBadStrings(await page.evaluate(() => document.body.innerText || ''), 'dom.innerText', verdict.badStrings);
      await context.close();
    }

    const offlineContext = await browser.newContext({
      viewport: { width: PLAY_VP.w, height: PLAY_VP.h },
      deviceScaleFactor: 1,
      hasTouch: true,
      isMobile: true,
    });
    const offlinePage = await offlineContext.newPage();
    const offlineErrors = [];
    const offlineRequests = [];
    offlinePage.on('pageerror', (error) => offlineErrors.push(error.message));
    offlinePage.on('console', (message) => { if (message.type() === 'error') offlineErrors.push(message.text()); });
    offlinePage.on('requestfailed', (request) => offlineRequests.push({ url: request.url(), error: request.failure()?.errorText || null }));
    const fileUrl = pathToFileURL(path.join(root, 'index.html')).href;
    let offlineHook = false;
    try {
      await offlinePage.goto(fileUrl, { waitUntil: 'load', timeout: 10000 });
      offlineHook = await offlinePage.waitForFunction(() => !!window.__gameTest?.getState, { timeout: 4000 }).then(() => true).catch(() => false);
    } catch (error) {
      offlineErrors.push(error.message);
    }
    verdict.offline = { protocol: 'file:', url: fileUrl, hookPresent: offlineHook, errors: offlineErrors, failedRequests: offlineRequests, ok: offlineHook && offlineErrors.length === 0 && offlineRequests.length === 0 };
    await offlineContext.close();
    verdict.behavioral = await runBehavioral(browser, root, server.url);
    verdict.content_sha256 = await contentHash(root);
    for (const shot of verdict.screenshots) {
      shot.sha256 = (await import('node:crypto')).createHash('sha256').update(await fs.readFile(shot.file)).digest('hex');
      shot.content_sha256 = verdict.content_sha256;
    }
  } catch (error) {
    verdict.harnessError = { message: error.message, stack: error.stack };
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await server.close().catch(() => {});
  }

  const outFile = path.join(outDir, 'harness-verdict.json');
  await fs.writeFile(outFile, JSON.stringify(verdict, null, 2), 'utf8');
  console.log('Harness verdict written:', outFile);
  if (verdict.harnessError) process.exit(1);
}

main();
