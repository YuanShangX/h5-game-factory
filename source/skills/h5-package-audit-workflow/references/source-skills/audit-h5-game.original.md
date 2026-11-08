---
name: audit-h5-game
description: Audit offline H5 games with a deterministic Playwright harness (window.__gameTest contract) that drives every level, measures fps, and captures errors, plus a separate gate that decides PASS/FAIL, then separate code checks, evidence collection, review statuses, and an 18-column UTF-8 CSV record. Use when Codex is asked to review, test, accept, reject, quality-check, or record the audit result of an H5 game, game package, game directory, or automation-pipeline output.
---

# Audit H5 Game

## Direct-Play Acceptance Profile (v2)

The default product profile is an immediately playable game, not a home-screen application.

- Loading the root entry must enter `PLAYING` directly. A Home screen or blocking Start button is a failure.
- The first touch/click must be a valid gameplay input; onboarding must never block play.
- Rules/help belongs in the pause menu. Do not require a separate rules page before play.
- Do not require first-level hands-on guidance. Optional, dismissible hints may live inside the pause menu.
- Completing a level must automatically enter the next level. `Next` is compatibility-only and never a required control.
- The persistent menu must provide Pause, Resume, Restart, and optional Mute/Rules.
- Continuous games (`arcade`, `action`, `runner`) must be tested with continuous input, a long runtime window, and a real loss followed by immediate restart.

The v2 browser contract extends `window.__gameTest` with `startGame`, `pause`, `resume`, `restart`, `applyInput` or `step`, and `autoWin` where deterministic completion is needed. Existing `startLevel`, `getPlan`, `applyMove`, `Replay`, `Next`, and `Retry` remain compatible; `Next` is auxiliary only.

Audit one game at a time. Treat browser behavior, source logic, package evidence, and the CSV record as separate obligations. Do not modify or repair the game unless the user explicitly requests fixes.

## Establish Scope

1. Resolve the exact game directory, launch entry, game name, Session ID, creation time, review CSV path, and current package fingerprint.
2. Read the applicable project instructions and the current pipeline handoff before testing an automation-pipeline output.
3. Locate the review files with `rg --files -g "游戏审核表.csv" -g "游戏审核表-字段说明.csv"` when the user does not provide paths. Stay within the requested workspace scope.
4. Preserve existing rows. Do not count the row whose game name is `示例游戏（填写示例）` as a real audit record.
5. Record missing inputs as evidence gaps. Do not infer facts from filenames, worker messages, port listeners, or prior claims.

## Use Controlled Values

Use only these values for individual audit items:

- `PASS`: complete the prescribed check and retain sufficient evidence that it meets the standard.
- `FAIL`: reproduce or prove a violation. Describe the impact and evidence in `备注`.
- `N/A`: prove that the item does not apply and state why in `备注`.
- `UNVERIFIED`: do not complete the required check or lack sufficient evidence. Never treat this as a pass.

Use only these final conclusions:

- `PASS`: every applicable item is `PASS` or justified `N/A`, with no unresolved critical defect or evidence gap.
- `REPAIR`: confirmed defects are repairable and require a fresh regression after repair.
- `REJECTED`: the package is not deliverable under the applicable acceptance or repair policy.
- `BLOCKED`: an external environment or access limitation prevents a required check from completing safely.
- `PENDING`: the audit is deliberately still in progress. Do not use it as a terminal shortcut.

Set `是否完成` to `是` only when `最终结论` is `PASS`. Set it to `否` for every other non-empty final conclusion. Leave it blank only while no conclusion exists.

## Run the Automated Harness (primary browser channel)

The deterministic harness under `tools/harness/` is the primary browser-audit channel. It replaces the old hand-driven flow (start a Python server, scan ten ports, click by hand, self-report), which was the main source of unstable results and false PASS claims. The harness serves the package on an OS-assigned loopback port, health-checks it, drives the game through the `window.__gameTest` contract, and emits machine-verifiable evidence (`harness-verdict.json`). A separate gate program decides PASS/FAIL. Report a browser-item `PASS` only when the gate exits `0`.

Read `tools/harness/README.md` and `tools/harness/gametest-contract.md` before running.

### Produce evidence yourself

1. Resolve the exact game-package root and a load marker (the `<title>` or a unique string in `index.html`).
2. Determine the test hook. If the game exposes `window.__gameTest` (v1), no adapter is needed. If it does not, use or write a thin adapter under `tools/harness/adapters/<game>.js` that maps the game's existing test interface onto the contract, without editing the game source. If neither a hook nor a viable adapter exists, the harness cannot drive the game: mark the completion, fluency, and interaction fields `UNVERIFIED` and state why.
3. Run the harness against the actual package under audit. Never accept a `harness-verdict.json` handed over by a worker or chat; a self-produced verdict is the only valid one.

```bash
node tools/harness/run-harness.mjs \
  --root "<exact-game-package-root>" \
  --marker "<title-or-unique-marker>" \
  --adapter "tools/harness/adapters/<game>.js" \
  --out "tmp/harness-<game>"
```

Omit `--adapter` when the game has a built-in `__gameTest` hook.

### Judge with the gate

```bash
node tools/harness/gate.mjs tmp/harness-<game>/harness-verdict.json --min-fps 40 --max-p95 40
```

- Exit `0` (`PASS`): the harness proved every configured level completes, with no page or console error, no failed request, no `NaN`/`undefined`/mojibake, and fps within threshold.
- Exit `1` (`FAIL`): read `hardFails` and `evidenceGaps`. A confirmed defect maps to `FAIL`. An evidence gap (missing hook, missing viewport screenshot, no fps sample) maps to `UNVERIFIED`, never to `PASS`.

Record the verdict path, the gate report, server url/port, marker-match result, and package fingerprint in the audit evidence and CSV `备注`.

### Fall back only when the harness cannot run

The harness needs Node and the installed Playwright chromium. If the harness itself cannot execute — a tooling failure, not a game defect — attempt in order: host Chrome on the same served URL, the in-app browser with a URL reachable from its environment, then Windows desktop control on the served HTTP URL. One channel failing is not `BLOCKED`. A fallback must still capture three viewports, interaction results, screenshots, and console/page/resource errors; any evidence class a fallback cannot cover stays `UNVERIFIED`. Do not bypass a blocked `file://` policy through raw commands. Leave offline package-structure and entry compliance to `audit-h5-package`.

## Map Browser Checks to Evidence

The nine browser obligations are satisfied by harness evidence plus targeted visual judgment on the harness screenshots. Do not self-report any of them from memory, and do not substitute worker screenshots or static source reading for the harness run.

**Decided by the gate (require gate exit `0`):**

1. Every configured level completes with a real success state — proven by the harness playthrough (`getPlan`/`applyMove` to a `won` state per level). This is stronger than the old "fully play two levels": all levels are driven, not two.
2. Sequential `startLevel` across all levels reaches each win with no stale carry-over. For multi-level games, a win must automatically enter the next level; `Next` is only a compatibility helper. Verify pause/resume and restart from the pause menu. When `meta.hasLoseState` is set, `forceLose()` must reach a real `lost` state and Retry or Restart must reset it cleanly. If the game declares a lose state but exposes no `forceLose`, the failure path is `UNVERIFIED`.
3. Full-flow console errors, page errors, failed requests, and missing/decoding assets are captured programmatically and must be zero.
4. No `NaN`, `undefined`, mojibake, `[object Object]`, or `TODO` in scanned states and DOM text.
5. Fluency: average fps and p95 frame time within threshold, so "runs smoothly" is measured, not assumed.
6. Load screenshots exist for all three portrait viewports `320x568`, `375x667`, `428x926`.

**Judged manually on the harness screenshots (the harness captures them; you evaluate):**

7. Each visited page is readable — reject abstraction, overlap, clipping, crowding, compression, stretching, distortion, or unintended horizontal scrolling across the three viewports and the per-level play/win shots.
8. The pause-menu Rules/Help view clearly states the goal, controls, and win/lose conditions. Opening and closing it must preserve the current run.
9. Rules/help are available from the pause menu without blocking play. No first-level hands-on guide is required. Final in-game asset rendering is sharp with complete cutouts, clean edges, correct scale, and no white borders, missing parts, or distortion.

Every visible button and supported gesture must respond correctly with no duplicate triggers: corroborate with the harness button sweep (`buttons.errorsDuringClicks == 0`) plus your review of before/after screenshots.

A browser item is `PASS` only when its evidence class is present and clean. If the harness could not run or the game lacked a hook, the gate-decided items become `UNVERIFIED`; choose `BLOCKED` only when no confirmed defect already forces a stricter result. Do not report `PASS` on any browser item without a self-produced gate exit `0`.

## Run Code Checks

Treat these two fields as code checks, not browser checks:

1. `所有关卡是否均可通关且不存在死路`: enumerate every configured level and inspect its data, legal moves, goals, loss conditions, and transitions. Use existing solvers or deterministic validators where available. Prove at least one valid completion path for every level and check whether legal play can enter an unrecoverable state that the rules do not intend. The harness proves each level is completable via its intended winning plan; it does not prove that a different but legal sequence cannot strand the player, so this code check remains required.
2. `游戏逻辑是否存在漏洞、状态异常或流程中断`: inspect the state machine, win/loss thresholds, timers, counters, unlock progression, persistence, pause/resume, repeated settlement, automatic next-level transition, restart reset, input locking, race conditions, and exceptional branches. Trace each reachable terminal state back to a valid start.

Also use code inspection to support these combined checks:

- Validate asset maps, local relative paths, file existence, and forbidden external dependencies.
- Search source and data for abnormal or placeholder text.
- Inspect error handlers and resource loading paths alongside browser console evidence.

Use existing tests first. If a one-off validator is necessary, keep it outside the delivered game package unless the user authorizes changes. Do not change game behavior during an audit-only request.

## Check Pipeline Evidence

When reviewing an automation-pipeline run, require the current `state.json`, applicable stage hard-gate JSON files, the current package fingerprint, and `release-decision.json`. Treat a worker or chat claim of completion as commentary, not terminal evidence. After any repair, require a fresh regression against the repaired package before assigning `PASS`.

## Write the CSV Record

Preserve this exact 18-column order:

1. `序号`
2. `游戏名称`
3. `Session ID`
4. `创建时间`
5. `是否完成`
6. `所有可见按钮及操作手势是否正确响应`
7. `各页面内容是否清晰，是否存在画面抽象难辨、布局拥挤、元素挤压、拉伸或变形`
8. `在 320×568、375×667、428×926 三种竖屏尺寸下页面是否正常`
9. `暂停菜单中的规则/帮助是否清晰、完整，并明确说明游戏目标、操作方式及胜负条件`
10. `加载后是否直接进入可玩状态，且没有阻塞式首关引导`
11. `图片素材是否清晰，抠图是否完整，是否存在白边、残缺或失真`
12. `所有关卡是否均可通关且不存在死路`
13. `游戏逻辑是否存在漏洞、状态异常或流程中断`
14. `是否出现 NaN、undefined、乱码或占位文字`
15. `任选两关或持续流程完整测试：自动下一关、失败后即时重来及持续游玩是否正常`
16. `是否出现 console error、page error 或资源加载失败`
17. `最终结论`
18. `备注`

Append exactly one row for the audited game after reaching the best supported conclusion. Use the next integer sequence number and `YYYY-MM-DD HH:mm` for creation time. Keep Session ID as text.

Write UTF-8 with BOM. Escape commas, quotes, carriage returns, and line breaks according to RFC 4180. Parse the completed CSV again and verify that the header and every data row contain exactly 18 fields. Reject replacement characters or mojibake. Do not overwrite older audit rows unless the user explicitly asks to correct them.

In `备注`, identify each `FAIL`, `UNVERIFIED`, or `N/A` by field, evidence or reproduction steps, impact, and required retest. Include concrete file paths, browser surface, preview URL, server port/PID, package fingerprint, health-check result, viewport sizes, level numbers, error text, or code locations when available.

## Report the Result

Lead with the final conclusion and whether the game is complete. Separate confirmed defects from unverified checks. Summarize browser evidence and code evidence independently, name the two tested levels, and return the updated CSV path.

Never report `PASS` while an applicable item is `FAIL` or `UNVERIFIED`, while required browser evidence is missing, or while the CSV row has not been validated.
