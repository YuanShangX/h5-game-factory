# H5 game audit harness

The Harness produces evidence; `gate.mjs` makes the deterministic acceptance decision.

The current profile is `direct-play/v2`:

- The root entry opens directly in a playable state.
- Rules and help live in the pause menu.
- No first-level tutorial is required and no onboarding may block play.
- Multi-level games automatically enter the next level after a win.
- `Next` is compatibility-only.
- Continuous games require sustained input, a long-runtime sample, real loss, and immediate restart.

```powershell
node tools/harness/run-harness.mjs --root <game-root> --marker <title-or-marker> --out <evidence-dir>
node tools/harness/gate.mjs <evidence-dir>\harness-verdict.json --min-fps 40 --max-p95 40
```

The Harness writes `harness-verdict.json` and screenshots under `screenshots/`. A missing hook, failed health check, missing evidence, runtime error, or failed direct-play requirement cannot be reported as PASS.
