# GameTest v3 contract

New games expose `window.__gameTest = { version: 3, meta, getState, startGame, startLevel, pause, resume, restart, retry, forceLose, applyInput, getInputState, getAudioState, step, ... }`.

`meta.entryMode` is `cover-start` for the current product profile. Initial state must be `home`; `startGame()` or the visible `data-qa="start"` control must enter a playable state. `meta.contentMode` is `levels`, `rounds` or `endless`, and `meta.kind` is `arcade`, `action`, `runner`, `puzzle` or another explicit family.

The state returned by `getState()` must include a stable screen/mode, player-relevant counters, level/round progress, pause/win/loss flags, and active audio information. `meta.actions` lists the primary named actions. `getAudioState()` reports `activeBgm` and mute/play state so transitions and restart can prove that no second music instance was created. `window.render_game_to_text()` remains the concise text mirror and `window.advanceTime(ms)` is deterministic.

`applyInput(event)` uses action-mapped events: `{phase:'start'|'move'|'end', action, pointerId, value, x, y}` and supports `{phase:'cancel-all'}`. `getInputState()` returns the active pointers/actions. The harness starts two pointers and requires all axes/actions to return to zero immediately after end/cancel. This is a test contract for the real input router, not a second gameplay implementation.

Games with authored stages expose `listLevels()` and a legal `getPlan()+applyMove()` path. Continuous games expose `applyInput()` and `step()` and a real loss/retry path. `autoWin` and `forceLose` are diagnostic-only hooks: they cannot prove playability or solvability. Existing v1 sessions retain their historical lifecycle, but a diagnostic hook alone is not new-game acceptance evidence.

## Pipeline v2 capabilities

The interface version stays 3. Declare `meta.pipelineVersion: 2`, `meta.capabilities: ['reset','seed','parameters']` for the implemented capabilities, `meta.actions` and authored stage IDs. Do not declare a capability that is not implemented.

`reset({seed, parameters, level, deterministic})` resets all state, input IDs, score/progress, timers and presentation-owned transient resources. Identical seed, parameter set and level must produce identical initial state. An omitted parameter uses the declared default; reject unsupported/out-of-range values consistently. When deterministic is true, the real frame callback does not advance simulation. `step(ms)` and `advanceTime(ms)` advance that same simulation clock exactly once; rendering may redraw without advancing gameplay. Pause advances neither simulation timers nor held-input actions.

`getState()` exposes `screen`, `player`, `score`, `lives`, `level`, `enemies`, `interactables`, `won` and `lost`, plus real rule-specific fields. Use null or empty collections for inapplicable systems, not fictional entities. `render_game_to_text()` serializes this state; the current Harness compares the entire JSON structure, so it must not use a second independently constructed state model.

## Scenario file

`qa-scenarios.json` uses schema `h5-qa-scenarios/v1`. Required fields are seeds (the twenty integers 0 through 19), parameters (object), combinations (array of declared parameter overrides), maxSteps (positive bounded replay length), maxExploitWinRate (a design-justified rate fixed before testing), and lossAction (a real action capable of reaching loss in the current default runner).

Each parameter has finite min/default/max in order. The runner evaluates the default and each parameter extreme plus declared interacting combinations. Use an empty parameters object when no system is tunable; do not invent a numeric model. Place state constraints in `gameplay-invariants.json`, schema `gameplay-invariants/v1`; fields and supported operators are documented in [invariant authoring](../../.agents/skills/gameplay-invariants/references/invariant-record.md).

## Legal replay

For the current physical runner a move may be `{action:'left'}` (real DOM data-action tap), `{selector:'#target'}` (tap), or `{x:120,y:240,durationMs:100,moves:[{x:160,y:240,durationMs:16}]}` (pointer hold/drag in client coordinates). Selector/action moves can also have duration/move points. Coordinates are viewport-specific; a plan may calculate them from the actual board geometry. Simulation replay needs a semantic action or coordinates consumed by applyInput; a selector alone does not identify a simulation rule. Legacy rule-shaped moves can use applyMove in deterministic policies but still require physical-input evidence.

The shared runner currently expects visible data-qa controls for start, pause, resume, mute and retry, plus listLevels/getPlan and a data-action lossAction. Touch taps and pointer drags are exercised; the current helper does not represent every keyboard or native touch-gesture sequence. A game outside this adapter shape needs a focused adapter/test in the existing Harness before acceptance. Do not claim universal continuous-game support or manufacture a plan that assigns won=true.

No arbitrary temporal-expression field exists in qa-scenarios. Input cancellation, deterministic reset and state mirror checks are built in; reward-once and other rule-specific sequences need focused actual-logic tests. Attach before/action/after evidence rather than inventing unsupported JSON operators.

## Evidence

Reports identify content_sha256, seed, strategy, parameter overrides, tool version and time. Store them outside the hashed package. Actual screenshot files and image hashes bind the visual review to its current capture manifest. Observe actual HTMLMediaElement/WebAudio playback in addition to getAudioState. Distinguish a real normal-input loss from forceLose diagnostics and mobile viewport emulation from named physical-device tests.
