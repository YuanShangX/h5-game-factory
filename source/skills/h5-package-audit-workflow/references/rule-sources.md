# Rule Sources and Precedence

## Authoritative materials

Use the official materials supplied by the project owner, in this order when statements conflict:

1. The latest official `creator-packaging-report.docx` or equivalent official acceptance report.
2. `开发者必读.md`.
3. `打包及命名规范v1.0(2).pdf`.
4. Project-local `打包审核.md` only when it records the same official rule or a clearly identified project profile.
5. This Skill and its scripts are implementation aids, not a replacement for official rules.

This backup includes the verified source set under `official-docs/reference_source/`, copied from the project owner's `D:\Desktop\Computer\H5Game-AutoFlow\reference_source`. Use it when no newer project-local source is available. If both the bundled and project-local official source set are missing or unreadable, say `证据不足` and report diagnostic results separately. Do not reconstruct official wording from memory.

## Current project profile

Unless a newer official source overrides it, the current profile is:

- Each game root has exactly one root `index.html`.
- Required package files are `index.html`, `manifest.json`, `icon.png`, `asset_map.json`, `game_config.json`, and `cover/poster.jpg`.
- The main package, excluding `cover/`, is at most 20,971,520 bytes (20 MB).
- `cover/poster.jpg` is smaller than 500 KB.
- Optional `cover/preview.mp4` is at most 2 MB.
- Batch names that declare a count must match the actual number of game roots.
- A batch may not contain nested ZIPs, `node_modules`, screenshots, test/QA residue, evidence folders, or similar delivery-extraneous material.
- ZIP CRC must pass for a final delivery archive.

## Hard requirements versus diagnostics

A missing official requirement is a hard failure only when the source explicitly makes it mandatory. `devicePixelRatio`, Pointer Events, `data-json-mirror`, a specific bridge fallback syntax, or a particular CSS implementation are diagnostics unless the official source requires them or their absence causes an official behavior to fail.

The following are evidence classes, not interchangeable claims:

- Static package scan.
- UTF-8 and mojibake scan.
- Real `file://` browser run.
- Batch-boundary and archive scan.
- Optional full gameplay acceptance.

A worker's self-reported completion is never evidence of compliance.