# Runtime Acceptance

Package compliance and gameplay acceptance are separate gates.

## Offline browser check

The runtime check must load the real root `index.html` through a `file://` URL. Use the mobile portrait viewport configured by the harness. Capture:

- navigation errors;
- uncaught page errors;
- console errors;
- failed requests and bad responses;
- whether the body or a visible canvas/SVG/image/button is rendered.

A missing browser runtime or missing Playwright is `证据不足`, not a pass.

## Optional full acceptance

Use the bundled harness and QA scripts when the delivery requires interactive acceptance. Confirm the game can start, respond to its intended input, reach a clear end state, show a restart/Play Again path, and fully reset state on restart.

The harness does not replace static package checks. Conversely, a visually playable game does not override a missing required file, naming mismatch, prohibited artifact, or offline/network violation.

## Safe interpretation

`devicePixelRatio`, Pointer Events, safe-area CSS, `data-json-mirror`, and other implementation signals should be reported as warnings unless the official rule makes the behavior mandatory. The result is based on observable required behavior, not a preferred implementation pattern.