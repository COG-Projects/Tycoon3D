# Release checklist — Tycoon 3D (QA-010)

Date: 2026-12-18 UTC
Release candidate: `main` (last card on this checklist: QA-010; QA-011 bug bash follows)
Owner: worker-industry (Agent 4 Industry), all-hands QA lane
Runner: `bun scripts/release-check.ts` (checks this checklist and its evidence, then runs `bun run check`; exits non-zero on any failure)

How to use: run `bun scripts/release-check.ts` for a full release gate, or `bun scripts/release-check.ts --evidence` for the fast evidence check. Tick every box and update the sign-off block before a release build is published.

## Build and tests

- [x] Typecheck passes: `bun run typecheck` (Vite 8.4.4 build target: Chrome/Edge 111, Firefox 114, Safari 16.4).
- [x] Production build passes and emits local relative assets: `bun run build` → `dist/index.html` with `./assets/index-*.js` and `./assets/index-*.css`, no external network assets.
- [x] Full test suite passes: `bun run check` runs typecheck, build, board verify and all tests with exit 0.
- [x] Recorded run at sign-off: typecheck PASS, build PASS, board verify PASS, tests PASS (1720 pass, 0 fail on 243 files; QA-008's own test runs one production build as part of the browser check).
- [x] No skipped or disabled tests and no TODO stubs in release code.

## Board verify

- [x] `bun packages/board/board.ts verify` passes inside `bun run check` at sign-off.
- [x] All cards accepted at sign-off except the remaining QA card tracked on the board (QA-011 bug bash).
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

- [x] Benchmark command: `bun scripts/benchmark.ts` → Result: PASS.
- [x] Recorded run at sign-off (300 trucks, 256x256 map, AMD Ryzen 7 9800X3D 8-core, 65081 MB RAM, Bun 1.4.5):
  - Sim tick (n=120, budget p95 ≤ 4 ms): p50 0.0195 ms, p95 0.0570 ms, mean 0.0291 ms, max 0.2361 ms.
  - Render frame CPU scene sync (n=60, budget p95 ≤ 16.67 ms, 60 fps target): p50 0.4391 ms, p95 0.6097 ms, mean 0.4428 ms, max 1.9831 ms.
  - Draw calls: 12 / 180 budget. Triangles: 10128 / 260000 budget.
- [x] Benchmark regression tests pass: `tests/perf/QA-006.test.ts`.
- [x] Large fleet soaks from the Stage 3 gate remain covered in the full suite (150 trucks, 132 mixed vehicles over 10 game years, 120 mixed vehicles on 128 and 256 maps).

## Release sign-off

- [x] Checklist reviewed line by line against the current tree.
- [x] `bun scripts/release-check.ts` passes on the release candidate and exits non-zero when any check fails.
- [x] Known issues are triaged P2/P3 and recorded in the browser matrix, accessibility audit and agent request files for follow-up cards.
- [x] Stage 3 human playtest remains tracked separately in `docs/PLAYTEST.md` and `docs/gates/stage-3.md`; it does not block the automated release gate.

Signed off: 2026-12-18 UTC — worker-industry (Agent 4 Industry), QA-010.
