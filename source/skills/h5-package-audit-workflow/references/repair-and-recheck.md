# Repair and Recheck

Repairs are controlled, serial, and evidence-driven.

1. Freeze the initial reports. Keep the exact failure IDs, messages, details, and evidence paths.
2. Group failures only when the same repair worker can safely handle them without mixing unrelated gameplay changes. A worker may receive several games, but it must process them one at a time.
3. Give the worker a detailed task: exact game root, exact failing checks, expected result, allowed files, forbidden scope, and regression checks.
4. Require the worker to preserve gameplay rules, levels, controls, visuals, audio, local assets, and existing working behavior.
5. After one game is repaired, immediately run static, UTF-8/mojibake, and `file://` checks for that game. Do not proceed to the next game until the current game is independently rechecked.
6. If a repair creates a new failure, stop that game's handoff, report the regression, and repair the narrowest change.
7. Never accept “fixed” or “done” messages as proof. Trust only fresh disk-state reports.
8. Do not move, rename, delete, or ZIP anything during audit/recheck unless the user explicitly authorized that mutation.

Common repair boundaries:

- Naming: use one formal ASCII hyphenated name consistently for directory, `manifest.name`, existing `manifest.short_name`, and root HTML `<title>`.
- Encoding: repair only invalid UTF-8, replacement characters, or confirmed mojibake. Do not alter normal English text.
- Package hygiene: remove only delivery-extraneous test, QA, screenshot, evidence, cache, source-map, executable, and nested archive artifacts.
- Configuration: preserve existing gameplay values; make runtime reads use the required `window.gameConfig.get()` contract.
- Offline runtime: remove external dependencies only when they violate the official offline rule; do not replace game assets with unrelated placeholders.