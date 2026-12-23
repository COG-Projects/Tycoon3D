# Release checklist — Tycoon 3D

Runner: `bun scripts/release-check.ts` (checks this checklist and its evidence, then runs `bun run check`; exits non-zero on any failure)
Status generator: `bun scripts/status-report.ts` writes `docs/status.md` with the commit SHA, timestamp, latest full-check command and summary, E2E result, open P1 count, benchmark numbers and human gates.
Playtest script: `docs/PLAYTEST.md` (15-minute script, usable without reading code).

How to use: run `bun scripts/release-check.ts` for a full release gate, or `bun scripts/release-check.ts --evidence` for the fast evidence check. Run `bun scripts/status-report.ts` to refresh `docs/status.md`. The automated boxes below are backed by evidence rules and tests. The boxes in **Human gates** are never auto-checked or auto-filled by scripts or tests: a person ticks them and changes PENDING to PASS by hand only after doing the step.

## Build and tests

- [x] Typecheck passes: `bun run typecheck` (Vite 8.4.4 build target: Chrome/Edge 111, Firefox 114, Safari 16.4).
- [x] Production build passes and emits local relative assets: `bun run build` → `dist/index.html` with `./assets/index-*.js` and `./assets/index-*.css`, no external network assets.
- [x] Full test suite passes: `bun run check` runs typecheck, build, board verify and all tests with exit 0.
- [x] Latest recorded full-check command and summary live in `docs/status.md`, written by `bun scripts/status-report.ts`.
- [x] Browser frame-time probe exists in `tests/e2e/perf.spec.ts` and runs through `bun run test:e2e -- tests/e2e/perf.spec.ts`; it labels software rendering (SwiftShader) and never claims real-GPU 60 fps from it.
- [x] No skipped or disabled tests and no TODO stubs in release code.

## Board verify

- [x] `bun packages/board/board.ts verify` passes inside `bun run check`.
- [x] No hand-edited board state, no uncommitted hand-edits to `docs/backlog/`, `.agents/board/` or `docs/agents/missions.md`.
- [x] Release commits are pushed on `main`; working tree contains only other workers' active files, not release edits.

## Saves

- [x] Current save format is v14; v5 to v13 saves migrate and load through `validateGameState`.
- [x] Migration regression suite passes: `tests/save/FND-015.test.ts` (v5/v6/v7 fixtures, corrupt and truncated inputs).
- [x] Fuzz and fuzz-like hardening passes: `tests/save/QA-007.test.ts` (truncated, corrupt, missing-field, wrong-version saves; invalid saves fail cleanly).
- [x] Save export and import validate the file and show clear error messages; imports accept exported states and stored slot records; files over 5 MB are refused.
- [x] Manual slots 1-3, the legacy single save and the rolling autosave round-trip through `loadGame`, `loadGameFromSlot`, `loadAutosave` and `parseImportedSave`.
- [x] Storage errors (private mode, quota, missing storage) return messages and never crash.
- [x] Save panel can be reached from the top bar `Saves` button, from the main menu `Save game`/`Load game` views and with Escape closing the panel.

## Browsers

- [x] Matrix recorded in `docs/qa/browser-matrix.md` with versions, results and known issues.
- [x] Chromium live session passes load, play, save and load: main menu and onboarding guide, new game, Getting started panel, Saves panel slot save and export, main menu `Load game` slot 1 restore (`Game loaded.` toast), layout at 1280x720 and 1920x1080 with no overlap of critical controls, console clean.
- [x] Firefox 121+ and WebKit/Safari 16.4+ covered by documented equivalents: `tests/browser/QA-008.test.ts` runs load, play, save and load under Firefox quota-limited and WebKit minimal storage profiles; feature audit finds no single-engine APIs and guards Web Audio and storage.
- [x] Known browser issues are P2/P3 only: `:has()` fallback on Firefox 114-120 (P2, follow-up request logged), unprefixed `backdrop-filter` and `scrollbar-width` cosmetics in Safari (P3), native tooltip styling (P3).
- [x] No P0/P1 browser issues remain open.

## Accessibility

- [x] Audit recorded in `docs/qa/accessibility.md`; automated checks in `tests/a11y/QA-009.test.ts`.
- [x] Keyboard-only menus, panels, dialogs, settings, keybinds and onboarding guide verified with focus traps, Escape handling and focus return.
- [x] Focus order, labels and dialog roles reviewed; contrast measured against WCAG AA; reduced-motion media query and setting checked.
- [x] No P0/P1 accessibility issues remain open; the three P2 and two P3 findings have concrete fixes in the audit.
- [x] Plans for the pointer-only map limitation are documented (P2-A11Y-03) so the gap is tracked for a follow-up card.

## Performance

- [x] Benchmark command: `bun scripts/benchmark.ts` → Result: PASS; regression tests pass in `tests/perf/QA-006.test.ts`.
- [x] Benchmark numbers are recorded in `docs/status.md` by `bun scripts/status-report.ts` (300 trucks, 256x256 map; sim tick p95 <= 4 ms; CPU render frame p95 <= 16.67 ms; draw calls and triangles budgets).
- [x] Browser frame sampling in `tests/e2e/perf.spec.ts` prints p50 and p95 frame time and FPS with browser, platform, renderer string, viewport and an explicit software-rendering label (it never claims real-GPU 60 fps from SwiftShader).
- [x] Large fleet soaks from the Stage 3 gate remain covered in the full suite (150 trucks, 132 mixed vehicles over 10 game years, 120 mixed vehicles on 128 and 256 maps).

## Release sign-off

- [x] `bun scripts/release-check.ts` passes on the release candidate and exits non-zero when any check fails.
- [x] Known issues are triaged P2/P3 and recorded in the browser matrix, accessibility audit and agent request files for follow-up cards.
- [x] Latest status report is regenerated with `bun scripts/status-report.ts` before publishing.

## Human gates

Human gates are never auto-checked or auto-filled by scripts or tests. A person ticks these boxes and changes PENDING to PASS by hand only after doing the step.

- [ ] Human playtest: play the 15-minute script in `docs/PLAYTEST.md` and record the answer to "What felt confusing?" — PENDING
- [ ] Human release sign-off: review this checklist against the current tree and the latest `docs/status.md`, then write `Signed off: YYYY-MM-DD UTC — <name>` in place of this line — PENDING
