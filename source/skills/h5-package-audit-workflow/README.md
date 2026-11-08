# H5 Package Audit Workflow

Use this directory as a portable Codex Skill. The main entry point is `SKILL.md`; the executable orchestrator is `scripts/Invoke-H5PackageAudit.ps1`. The verified official source set is bundled under `official-docs/reference_source/`.

Example:

```powershell
.\scripts\Invoke-H5PackageAudit.ps1 `
  -TargetRoot "D:\path\to\game-or-batch" `
  -OutputRoot "D:\path\to\audit-evidence" `
  -OfficialDocsRoot "D:\path\to\official-docs\reference_source" `
  -MainLimitBytes 20971520 `
  -CheckBatchBoundary
```

The command never writes evidence inside the delivered package. Read `summary.json` and each per-game detail report. `PASS` is formal only when official sources are present; this backup provides the verified source set, while a project-local newer source may override it.