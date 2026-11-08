import { promises as fs } from 'node:fs';

function parseArgs(argv) {
  const args = { verdictPath: null, minFps: 40, maxP95: 40 };
  args.verdictPath = argv[2] && !argv[2].startsWith('--') ? argv[2] : null;
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--min-fps') args.minFps = Number(argv[++i]);
    else if (argv[i] === '--max-p95') args.maxP95 = Number(argv[++i]);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args.verdictPath) {
    console.error('Usage: node gate.mjs <harness-verdict.json> [--min-fps 40] [--max-p95 40]');
    process.exit(2);
  }

  let verdict;
  try {
    verdict = JSON.parse(await fs.readFile(args.verdictPath, 'utf8'));
  } catch (error) {
    console.error('Cannot read verdict:', error.message);
    process.exit(2);
  }

  const hardFails = [];
  const evidenceGaps = [];
  if (verdict.hookMeta?.pipelineVersion === 2) {
    if (verdict.behavioral?.status !== 'PASS') hardFails.push('Pipeline v2 behavioral, balance or actual-audio evidence failed');
    if (!verdict.content_sha256 || verdict.behavioral?.content_sha256 !== verdict.content_sha256) evidenceGaps.push('Behavioral evidence content hash mismatch');
    if ((verdict.levels || []).some(level => level.evidence === 'autoWin')) hardFails.push('Pipeline v2 cannot use autoWin as solvability evidence');
  }
  if (verdict.harnessError) hardFails.push(`Harness crashed: ${verdict.harnessError.message}`);
  if (!verdict.health?.ok) evidenceGaps.push('Server health check or marker check failed');
  if (!verdict.hookPresent) evidenceGaps.push('Missing window.__gameTest; deterministic audit is unavailable');

  const viewports = new Set((verdict.screenshots || []).map((shot) => shot.viewport));
  const requiredViewports = ['320x568', '360x640', '375x667', '390x700', '430x760', '428x926'];
  for (const viewport of requiredViewports) {
    if (!viewports.has(viewport)) evidenceGaps.push(`Missing ${viewport} screenshot`);
  }

  if (verdict.hookPresent) {
    const entryMode = verdict.entry?.entryMode || verdict.hookMeta?.entryMode || 'direct-play';
    if (entryMode === 'cover-start') {
      if (Number(verdict.hookMeta?.version || 0) < 3) hardFails.push('Cover-start games must expose GameTest v3');
      if (verdict.hookMeta?.entryMode !== 'cover-start') hardFails.push('GameTest v3 meta.entryMode must be cover-start');
      if (!verdict.hookMeta?.contentMode) evidenceGaps.push('GameTest v3 meta.contentMode is missing');
      if (!Array.isArray(verdict.hookMeta?.actions) || verdict.hookMeta.actions.length === 0) evidenceGaps.push('GameTest v3 meta.actions is missing');
      const initial = verdict.entry?.homeState || {};
      if (!['home', 'start'].includes(initial.screen || initial.state || initial.mode)) hardFails.push('Cover-start entry did not begin on the required home screen');
      if (!verdict.entry?.startVia || !verdict.entry?.directPlay) hardFails.push('START did not enter a playable state');
      for (const check of verdict.homeChecks || []) {
        if (!check.frozen) hardFails.push(`Home state was not frozen at ${check.viewport}`);
        if (!check.titleMatches || !check.browserTitleMatches) hardFails.push(`Home/browser title does not match folder at ${check.viewport}`);
        if (!check.minimal) hardFails.push(`Home is not limited to the title, cover and START at ${check.viewport}`);
      }
      if ((verdict.homeChecks || []).length !== requiredViewports.length) evidenceGaps.push('Home checks do not cover all production viewports');
    } else if (!verdict.entry?.directPlay) hardFails.push('Root entry does not load directly into a playable state');
    if (!verdict.levelCount || verdict.levelCount < 1) evidenceGaps.push('No levels or endless-play test target was exposed');
    if ((verdict.levels || []).length !== verdict.levelCount) evidenceGaps.push('Level evidence count does not match listLevels');
    for (const level of verdict.levels || []) {
      if (!level.won) hardFails.push(`Level ${level.level} did not reach a win state`);
      if (level.evidence === 'no-plan-no-autowin') hardFails.push(`Level ${level.level} exposes neither getPlan nor autoWin`);
      if (level.evidence === 'autoWin' && verdict.hookMeta?.kind === 'puzzle') evidenceGaps.push(`Puzzle level ${level.level} used autoWin instead of a move plan`);
    }

    const flow = verdict.flow || {};
    if (!flow.pause?.tested || !flow.pause.ok) hardFails.push('Pause and resume did not return to a playable state');
    if (!flow.restart?.tested || !flow.restart.ok) hardFails.push('Restart did not return to a clean playable state');
    if (verdict.levelCount > 1 && (!flow.autoNext?.tested || !flow.autoNext.ok)) hardFails.push('Winning a level did not automatically start the next level');

    if (verdict.hookMeta?.hasLoseState) {
      if (!flow.lose?.tested || !flow.lose.reached) evidenceGaps.push('Declared loss state was not reached through forceLose');
      if (!flow.retry?.tested || !flow.retry.ok) hardFails.push('Loss did not support an immediate clean restart');
    }

    if (['arcade', 'action', 'runner'].includes(verdict.hookMeta?.kind)) {
      if (!flow.continuous?.tested || !flow.continuous.ok) hardFails.push('Continuous game failed sustained input and long-runtime testing');
    }

    if (entryMode === 'cover-start') {
      if (!verdict.input?.supported) evidenceGaps.push('GameTest v3 does not expose applyInput + getInputState');
      else {
        if (!verdict.input.multiTouch) hardFails.push('Multi-touch action state was not observable');
        if (!verdict.input.releaseZero) hardFails.push('Input state did not return to zero after release/cancel');
      }
      if (!verdict.audio?.supported) evidenceGaps.push('GameTest v3 does not expose active audio state');
      else {
        if (!verdict.audio.singleBgm) hardFails.push(`More than one BGM instance became active (${verdict.audio.maxActiveBgm})`);
        if ((verdict.audio.states || []).some((item) => item.state?.muted !== true && item.state?.bgmPlaying !== true)) hardFails.push('BGM stopped during start, level transition or restart');
      }
      if (!verdict.offline?.ok) hardFails.push('file:// offline runtime failed');
      const screens = new Set((verdict.screenshots || []).map((shot) => shot.screen));
      for (const screen of ['home', 'play', 'complex', 'final']) {
        if (!screens.has(screen)) evidenceGaps.push(`Missing ${screen} screenshot evidence`);
      }
      if (verdict.hookMeta?.hasLoseState && !screens.has('lose')) evidenceGaps.push('Missing lose screenshot evidence');
      for (const viewport of requiredViewports) {
        if (!(verdict.screenshots || []).some((shot) => shot.viewport === viewport && shot.screen === 'play')) evidenceGaps.push(`Missing ${viewport} gameplay screenshot`);
      }
    }

    if (!verdict.fps || verdict.fps.avgFps == null) evidenceGaps.push('No valid FPS sample');
    else {
      if (verdict.fps.avgFps < args.minFps) hardFails.push(`Average FPS ${verdict.fps.avgFps} < ${args.minFps}`);
      if (verdict.fps.p95FrameMs > args.maxP95) hardFails.push(`P95 frame time ${verdict.fps.p95FrameMs}ms > ${args.maxP95}ms`);
      if (['arcade', 'action', 'runner'].includes(verdict.hookMeta?.kind) && verdict.fps.animationActive === false) {
        evidenceGaps.push('Continuous game did not show animation activity');
      }
    }
  }

  for (const error of verdict.pageErrors || []) hardFails.push(`pageerror: ${error}`);
  for (const error of verdict.consoleErrors || []) hardFails.push(`console.error: ${error}`);
  for (const request of verdict.failedRequests || []) hardFails.push(`Failed request: ${request.url}`);
  for (const bad of verdict.badStrings || []) hardFails.push(`Abnormal text ${bad.token} at ${bad.where}`);

  const pass = hardFails.length === 0 && evidenceGaps.length === 0;
  const report = {
    verdict: pass ? 'PASS' : 'FAIL',
    verdictPath: args.verdictPath,
    profile: verdict.entry?.entryMode === 'cover-start' ? 'cover-start/v3' : 'direct-play/v2-compat',
    thresholds: { minFps: args.minFps, maxP95: args.maxP95 },
    summary: {
      entryMode: verdict.entry?.entryMode ?? null,
      directPlay: verdict.entry?.directPlay ?? null,
      levels: verdict.levels ? `${verdict.levels.filter((level) => level.won).length}/${verdict.levels.length}` : 'n/a',
      autoNext: verdict.flow?.autoNext?.ok ?? null,
      pause: verdict.flow?.pause?.ok ?? null,
      restart: verdict.flow?.restart?.ok ?? null,
      continuous: verdict.flow?.continuous?.ok ?? null,
      avgFps: verdict.fps?.avgFps ?? null,
      p95FrameMs: verdict.fps?.p95FrameMs ?? null,
    },
    hardFails,
    evidenceGaps,
  };
  console.log(JSON.stringify(report, null, 2));
  process.exit(pass ? 0 : 1);
}

main();
