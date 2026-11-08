---
name: h5-package-audit-workflow
description: Audit one or many offline H5 game packages, produce evidence-backed compliance results, prepare detailed repair handoffs, and independently recheck repaired games. Use for packaging review, batch submission gates, mojibake checks, file:// validation, repair coordination, and final acceptance. Do not use it to design or rewrite gameplay.
---

# H5 Package Audit Workflow

Use this skill for package compliance and release evidence. Keep package compliance separate from subjective game-quality review.

## Before Auditing

1. Resolve the exact game or batch root. Never scan historical archives unless the user includes them.
2. Read the project's official rule materials. This backup includes the verified source set under `official-docs/reference_source/`; for precedence and project overrides, read [rule sources](references/rule-sources.md).
3. If the bundled or project-provided official source is missing or unreadable, report `证据不足`; do not infer a formal pass from this skill, memory, or a worker claim.
4. Treat the current bundled 20 MB limit as a configurable project profile. A newer authoritative source overrides it.

## Choose the Mode

- **Audit only:** inspect and report; do not modify, move, rename, delete, or delegate repairs.
- **Audit and repair:** audit first, preserve evidence, then repair only when the user authorized changes.
- **Batch submission:** run per-game checks and batch boundary checks. A game can pass while its enclosing batch fails.
- **Full game acceptance:** after package compliance, use the deterministic harness and QA Judge. Read [runtime acceptance](references/runtime-acceptance.md).

## Run Deterministic Checks

From the skill directory:

```powershell
.\scripts\Invoke-H5PackageAudit.ps1 `
  -TargetRoot "<game-or-batch-root>" `
  -OutputRoot "<outside-package-evidence-dir>" `
  -MainLimitBytes 20971520 `
  -CheckBatchBoundary
```

Omit `-CheckBatchBoundary` for a staging directory whose name is not a submission batch name. The command runs the single-game scanner, UTF-8/mojibake check, and real `file://` browser check. For a submitted batch it also verifies the count suffix and rejects nested ZIPs and development/QA residue.

Never call a package compliant from the static scanner alone. A pass requires clean static, UTF-8, and `file://` evidence, plus any applicable manual checks from [audit workflow](references/audit-workflow.md). Keep all reports outside delivered game folders.

## Interpret Results

- `PASS`: every applicable hard requirement is confirmed.
- `FAIL`: at least one hard requirement is violated.
- `证据不足`: a required source or evidence class is unavailable.

Warnings about optional implementation choices do not fail a package by themselves. Do not reject solely for missing `devicePixelRatio`, Pointer Events, `data-json-mirror`, a particular configuration mirror, or a specific fallback pattern unless the required outcome fails.

## Repair Handoff

When repair is authorized, read [repair and recheck](references/repair-and-recheck.md). Give the repair task exact game names, scanner IDs, messages, details, evidence paths, and regression requirements. Preserve gameplay and visuals. Repair one game, run all checks, then continue to the next.

Do not treat another AI's completion message as evidence. Re-run checks from the current disk state after repairs. Do not interrupt a running repair task; queue follow-up work when coordination tools support it.

## Report

Use [report template](references/report-template.md). For many games, lead with totals and list each failure with concrete evidence. Distinguish static package compliance, UTF-8/mojibake result, `file://` runtime result, batch boundary result, and optional full gameplay acceptance.

Do not move passed games, rename batches, create ZIPs, or delete stale folders unless the user explicitly requests those mutations.

