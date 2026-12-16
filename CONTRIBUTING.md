# Contributing

Thank you for your interest in Metaphrast! Issues and pull requests are welcome — in English or Russian.

## Setup

```sh
npm ci
npm run build          # dist/ — load it in chrome://extensions → Load unpacked
npm run typecheck
npm test               # unit tests
npm run test:e2e       # end-to-end tests (Playwright downloads Chromium on first run: npx playwright install chromium)
```

E2E tests use a mock model server and tiny test dictionaries, so no GPU and no real model are needed.
For real-model checks there is `npm run bench` (needs LM Studio or another server).

## Rules of the code

- **Core without the browser.** `packages/core` (`@metaphrast/core`) has no `chrome.*`, no DOM and no imports
  from `src/`. Everything that works with the browser or the page lives in `src/`.
- **Requests to the model server only from the service worker.**
- **Never insert model output with `innerHTML` or `DOMParser`.** Build DOM nodes and set `textContent`.
- **Hy-MT3 prompt templates are copied verbatim** from the [Hy-MT3 README](https://github.com/Tencent-Hunyuan/Hy-MT3);
  don't “improve” them.
- **No runtime dependencies** unless very small and well justified.
- **Existing tests keep passing.** If a change really requires changing an old test, explain why in the PR.

## Larger changes

Bigger features follow the [roadmap](docs/ROADMAP.md): a plan in `docs/steps/step-N.md` first (what changes,
files, acceptance criteria, tests), then the implementation. Please open an issue before starting one.
