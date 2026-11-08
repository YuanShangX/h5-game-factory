# H5 Package Audit Workflow Backup

This directory is a reusable Codex Skill for auditing offline H5 game packages. It is intentionally self-contained and does not include game packages, browser profiles, screenshots, or temporary reports. It includes a verified copy of the official source set under `official-docs/reference_source/`.

## Entry points

- `SKILL.md`: workflow instructions for another AI.
- `agents/openai.yaml`: Skill metadata.
- `scripts/Invoke-H5PackageAudit.ps1`: one-command orchestrator.
- `scripts/package/Test-GamePackage.ps1`: deterministic per-game static scanner; default main limit is 20,971,520 bytes.
- `scripts/package/Test-BatchPackage.ps1`: batch count and boundary scanner.
- `scripts/runtime/check-utf8-garbled.cjs`: UTF-8 and mojibake evidence.
- `scripts/runtime/run-file-runtime-audit.cjs`: real `file://` browser evidence.
- `scripts/runtime/build-repair-task.cjs`: detailed serial repair handoff generator.
- `scripts/runtime/repair-check-sequential.ps1`: repair-then-recheck loop.
- `scripts/harness/`: deterministic browser/gameplay harness.
- `scripts/qa/`: independent QA/Judge utilities.
- `references/`: rule precedence, audit, repair, runtime, report and source-material guidance.
- `official-docs/REQUIRED-FILES.md`: source inventory and precedence note.
- `official-docs/reference_source/`: bundled official/project source materials used for formal review.

## Current profile

The project profile used by the copied scanner is 20 MB for the main package excluding `cover/`, with poster and preview limits unchanged. A newer authoritative official document overrides this profile. The original source Skill snapshot is retained for traceability; it is not the current rule source.

## Official source set

The bundled source set was copied from `D:\Desktop\Computer\H5Game-AutoFlow\reference_source` on September 22, 2026. It contains the PDF, Markdown, DOCX, and reference image supplied by the project. A newer project-local official source may override these files; record that override in the audit evidence.

## Evidence boundary

Formal `PASS` requires official source evidence plus all applicable evidence classes. Missing official materials produce `证据不足`, even when diagnostic scripts pass. All evidence should be written outside the game or delivery package.

## Not included

No game roots, ZIP deliveries, `node_modules`, `.venv`, `.git`, browser cache/profile, screenshots, one-off audit reports, or repair outputs are included. Official source documents are included only under `official-docs/reference_source/`.