# Audit Workflow

## 1. Resolve scope

Identify the exact staging directory. A direct game root contains `index.html`; a batch root contains child game directories. Ignore only known harness/report folders when determining game roots, and preserve evidence that they existed when batch rules prohibit them.

Do not silently merge duplicate or temporary game directories. If several candidates represent the same game, use the newest authoritative directory only after recording the duplicate candidates and the reason for the choice.

## 2. Read official sources

Read the official materials before assigning a formal status. If they are not available, the result is `证据不足`, even when every local script passes.

## 3. Run static checks

Run `Test-GamePackage.ps1` once per game with the project limit. Confirm required files, exactly one root HTML entry, naming consistency, JSON validity, local asset references, forbidden artifacts, package size, prohibited APIs, encrypted network protocols, required APIs, storage rules, and documented warnings.

## 4. Run text integrity checks

Run `check-utf8-garbled.cjs` separately. It validates UTF-8 decoding and catches replacement characters and common mojibake patterns. Review flagged files in context; do not rewrite legitimate symbols or game copy merely because a heuristic matched.

## 5. Run real offline checks

Run `run-file-runtime-audit.cjs` against the actual `file://` URL of each game. Record navigation errors, page errors, console errors, failed requests, HTTP-like bad responses, and whether a visible surface appears. A static pass does not imply a file:// pass.

## 6. Run batch checks when applicable

Run `Test-BatchPackage.ps1` on the batch root. Verify declared count, actual game roots, non-game directories, nested ZIPs, node_modules, screenshots, test/QA/evidence directories, and any archive-level rules from the official source.

## 7. Decide status

- `PASS`: all applicable hard checks pass and official evidence is present.
- `FAIL`: at least one applicable hard check fails.
- `证据不足`: required official source or required evidence class is unavailable.

Warnings do not become failures unless an official rule makes them mandatory.