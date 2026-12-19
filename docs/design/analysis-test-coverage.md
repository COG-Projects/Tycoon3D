# QA-027 — Test coverage audit against live play paths

Date: 2026-12-19
Author: agent-b2
Scope: read-only audit. No source files changed. Only this report is added.

## 1. Summary

The repository has 259 `*.test.ts` files and over 750 test cases. Most of them test
`src/sim/`, `src/data/` and pure helper modules directly. The four layers that make
the game playable — the `src/main.ts` entry and frame loop, the `Renderer`, the HUD
DOM and the Web Audio engine — are mostly verified through **synthetic harnesses**
(fake WebGL, fake DOM, fake `AudioContext`, `MarkerRenderer` stubs) and through
**source-text assertions** (`readFileSync` + `toContain` / `toMatch` on `src/main.ts`).
No test in the repo imports `src/main.ts` as a module, and no test drives the
`requestAnimationFrame(frame)` loop with a fake clock.

The result is good rule coverage and weak wiring coverage. A regression in the
frame loop, in event-to-UI wiring, or in real-browser rendering (WebGL draw,
picking, pointer input) can pass the full gate green.

## 2. Evidence base and method

- Read `src/main.ts`, `src/app/wiring/sim.ts`, `src/app/wiring/audio.ts`,
  `src/sim/headless.ts`, `src/sim/simulation.ts` entry points and the live frame
  loop (`src/main.ts:1798-1832`).
- Listed all 259 test files and counted them per folder.
- Searched tests for `new Renderer(`, `LiveView`, `Hud`, `AudioContext`,
  `readFileSync`, `src/main`, `setTimeout`, `setInterval`, `Bun.sleep`,
  `performance.now`.
- Read the timing-sensitive tests and the QA notes (`docs/qa/browser-matrix.md`,
  `docs/qa/accessibility.md`, `docs/qa/bug-bash.md`).
- Counted source-string tests: `readFileSync` appears in 27/33 UI test files,
  15/26 audio test files, 2/29 render test files, 12/23 cargo, 7/8 towns.
- Checked `SLOW_TESTS` in `scripts/check.ts` (15 files skipped by `check:fast`).

## 3. Coverage map: source modules → tests → live-path level

Levels used below:

- **Direct** — test constructs the real module and calls its public API.
- **Synthetic** — real module runs, but with stub dependencies (fake WebGL, fake DOM,
  fake AudioContext, fake renderer).
- **Source-text** — test only reads `src/*.ts` / `index.html` / CSS as a string.
- **None** — no test exercises the module.

### 3.1 App entry and wiring

| Source | Tests | Live-path level | Gap |
| --- | --- | --- | --- |
| `src/main.ts` (1832 lines) | 22 files reference `main.ts` only through `readFileSync` (e.g. `tests/audio/audioWiring.test.ts:66-75`, `tests/render/VIS-024.test.ts:207-251`, `tests/ui/UI-029.test.ts:125-139`, `tests/ui/UI-030.test.ts:191`) | **Source-text only** | No test imports `src/main.ts`. The frame loop (`src/main.ts:1798-1832`), pointer handlers, `keydown` switch, `doBuyTruck`, `commitRail/Dock/Airport`, `handleLoad`, `resetViewForState`, `pickVehicleAt` and `openDealerPanel` are only guarded by text checks. |
| `src/app/wiring/sim.ts` | `tests/app`/`tests/sim/core/actionsEvents.test.ts`, `tests/audio/audioWiring.test.ts`, `tests/integration/FND-013.test.ts` | Direct (headless `Simulation`) | Wiring is exercised without DOM/renderer, so cross-layer ordering (HUD event → render → audio) is not checked together. |
| `src/app/wiring/audio.ts` | `tests/audio/audioWiring.test.ts` (mocks `installAudio`, plus source-text check) | Synthetic | `wireAudio` is called with a fake `Simulation` marker object and a mocked `installAudio`; the real `installAudio` + `AudioEngine` + `Director` chain is not exercised through `wireAudio`. |
| `src/ui/appWiring.ts` | `tests/integration/FND-013.test.ts` (uses `wireHudEvents`, `deliveryToastText`) | Direct on plain objects | No DOM; toasts and HUD events are checked on a stub event port. |
| `src/save.ts` | `tests/sim/save.test.ts`, `tests/save/*` (7 files), `tests/browser/QA-008.test.ts` | Direct + synthetic `localStorage` | Real browser `localStorage` and quota errors are simulated with fake `Storage` objects. |

### 3.2 Simulation

| Source | Tests | Level | Notes |
| --- | --- | --- | --- |
| `src/sim/simulation.ts` | 90+ files import `Simulation` (see list below) | Direct | Strong coverage of ticks, actions, save/load round trip, orders. |
| `src/sim/fleet/liveTick.ts`, `liveMovement.ts`, `liveFleet.ts` | Direct imports only in `tests/sim/fleet/FLT-017.test.ts`, `tests/sim/fleet/FLT-027.test.ts`, `tests/vehicles/VEH-006.test.ts`; broader use through `Simulation` | Direct + synthetic harness | `tests/fleet/FLT-013.test.ts` and `tests/fleet/QA-003.test.ts` drive a multi-transport soak through generated worlds, but many fleet tests build vehicles with helper harnesses (`addVehicle`, hand-built `VehicleState`) instead of buying through actions. |
| `src/sim/headless.ts` | `tests/headless/FND-011.test.ts` | Direct | Uses real `Simulation.newGame(seed)` + `createActions(sim)` (good live-loop proxy), but runs in Bun without the frame loop. |
| `src/sim/roads/*`, `src/sim/rail/*`, `src/sim/cargo/*`, `src/sim/economy/*`, `src/sim/rivals/*`, `src/sim/routes/*` | 100+ files | Direct | Good unit coverage; the gaps are in wiring to UI/render, not in the rules. |
| `src/sim/save/*` migrations | `tests/save/*`, `tests/sim/saveRoundTrip.test.ts` | Direct | Covered. |

### 3.3 Renderer and view

| Source | Tests | Level | Gap |
| --- | --- | --- | --- |
| `src/render/renderer.ts` (868 lines) | `tests/render/VIS-019/024/025/027.test.ts`, `tests/vehicles/VEH-013/014.test.ts` construct `new Renderer({} as HTMLCanvasElement, fakeWebgl as unknown as THREE.WebGLRenderer)` (e.g. `VIS-027.test.ts:226`, `VIS-024.test.ts:64-66`) | **Synthetic** (fake WebGL) | No real WebGL context, no real canvas, no shader compile, no texture upload, no depth/blending check. Draw-call and triangle counts come from the fake `info` object (`VIS-027.test.ts:756-775`). |
| `src/render/liveView.ts` (397 lines) | `tests/render/VIS-026.test.ts`, `tests/ui/UI-032.test.ts` | **Synthetic** (`MarkerRenderer` stub, fake DOM in VIS-026) | Camera follow, overlay cycling and selection marker are checked against a stub renderer (`UI-032.test.ts:18-44`). |
| `src/render/terrain.ts`, `roads.ts`, `rail.ts`, `forest.ts`, `highlands.ts`, `structures.ts`, `towns.ts`, `particles.ts`, `waterEffects.ts`, `fleetVehicles.ts` | `tests/render/*` (29 files), `tests/world/*` (11 files) | Direct/mixed | Mostly geometry data checks; live `sync()` integration is covered only through the fake-WebGL Renderer tests. |
| Renderer perf probe (`src/render/core/perf.ts`, `rendererBudget.ts`) | `tests/render/VIS-014.test.ts` (stub renderer, stub frame deltas) | Synthetic + timing | Budget verdict uses fixed frame deltas; the one real timing check is a slow-update stall ceiling. |

### 3.4 UI / HUD

| Source | Tests | Level | Gap |
| --- | --- | --- | --- |
| `src/ui/hud.ts`, `panels/*` | `tests/ui/*` (33 files), `tests/a11y/QA-009.test.ts` | **Synthetic DOM** (`FakeDocument` / `FakeElement` hand-rolled in 27 of 33 files, e.g. `tests/ui/UI-001.test.ts:24-161`, `tests/ui/fleetList.test.ts:429-434`) | No real browser DOM, layout, CSS cascade, focus order, pointer events, `:has()` fallback or `aria-live` announcement. `index.html` / `src/style.css` are checked as strings. |
| `src/ui/panels/*.ts` controllers | Same 33 files + source-text checks against `main.ts` | Direct on fake DOM + **source-text** | Controllers are tested in isolation; their mounting in `src/main.ts` (lines 1415-1790) is only checked with substring matches (`UI-029.test.ts:125-139`, `VIS-024.test.ts:207-251`). |
| `src/ui/panels/polish.ts`, `tutorial.ts`, `saveUi.ts` | `tests/ui/*`, `tests/browser/QA-008.test.ts` | Synthetic DOM + storage profiles | Real browser behaviours (`prefers-reduced-motion`, `:focus-visible`, dialog focus trap) are covered only by documented review in `docs/qa/accessibility.md` and engine-profile storage doubles. |
| `src/ui/tools/railBuild.ts`, `dockBuild.ts`, `airportBuild.ts` | `tests/ui/UI-029.test.ts` | Direct on fake DOM / `sim.state` | Commit and ghost preview are called directly, not through `pointerdown`/`keydown` handlers. |

### 3.5 Audio

| Source | Tests | Level | Gap |
| --- | --- | --- | --- |
| `src/audio/audioEngine.ts` (526 lines), `synth.ts`, `positional.ts`, `ambience.ts`, `music*.ts`, `director.ts` | `tests/audio/*` (26 files), 15 files build `FakeAudioContext` / `FakeParam` / `FakeNode` (e.g. `AUD-008.test.ts:17-108`) | **Synthetic Web Audio** | No real `AudioContext`, no real AudioWorklet/buffer render, no audible check. Gain/delay values are read from fake params. |
| `src/audio/eventHooks.ts` + `Director` + `wireAudio` | `audioWiring.test.ts` (mocked `installAudio`, plain fake sim/truck), `AUD-004/013/014/016/022/027/028` | Synthetic | Live event feed from `Simulation` → `wireAudio` → `Director.update` is not run end to end; `audioWiring.test.ts:68` only checks `main.ts` text for call order. |
| `src/audio/installAudio.ts` | `tests/audio/*` with fake globals | Synthetic | First user gesture unlock, hidden-tab pause and mute toggles in a real browser are unverified by tests. |

### 3.6 Content, contracts, tooling

- `src/data/**`: covered by `tests/data`, `tests/vehicles` (18), `tests/balance`, `tests/cargo` — direct checks of tables and derived stats.
- `src/contracts/**` and `src/app/registries.ts`: `tests/contracts/*` — direct.
- `packages/board/**`, `scripts/**`: `tests/scripts/*` (10), `tests/release`, `tests/perf`, `tests/a11y`, `tests/browser` — direct + temp files + spawn.
- `docs/qa/browser-matrix.md` explicitly states that no separate Firefox/WebKit browser binary is installed; those engines are "covered by documented equivalents" (synthetic storage profiles in `tests/browser/QA-008.test.ts:256-330`), not by a real browser run.

## 4. Highest-risk gaps (tested only directly, with synthetic harnesses, or not at all)

Ordered by user-visible risk during normal play.

1. **No test runs `src/main.ts`.** All 22 references are string checks. A typo in
   a pointer handler, a missing `hud.setTool` call, or a broken keybind branch in
   the `keydown` switch (`src/main.ts:1675-1750+`) passes the gate as long as the
   text still contains the expected substring. Risk: high.
   Evidence: `grep "import.*main"` across `tests/` returns nothing;
   `tests/audio/audioWiring.test.ts:66-75`, `tests/render/VIS-024.test.ts:207-251`.

2. **The frame loop is never executed.** `src/main.ts:1798-1832` combines
   camera update, fixed-step accumulator (`STEP_MS = 1000 / SETTINGS.ticksPerSecond`,
   max 40 steps), autosave, tutorial refresh, `renderer.sync/render`,
   `labelOverlay.update`, `hud.update`, `orderWiring.sync`,
   `selection.refreshIfChanged`. Only the order of statement text is asserted
   (`VIS-024.test.ts:239-251`). Accumulator clamping, pause/speed switching,
   menu-open freeze and the 500 ms tutorial throttle are untested. Risk: high.

3. **Renderer runs only against a fake WebGL object.** `VIS-024`, `VIS-025`,
   `VIS-027`, `VEH-013/014` pass `{}` as the canvas and a fake
   `THREE.WebGLRenderer` (`VIS-027.test.ts:226`). Shader errors, missing
   materials, texture leaks, LOD switching under a real camera, and draw order
   are not tested. The perf probe's frame time in `VIS-027.test.ts:772` comes from
   `setTimeout(..., 2)` loop timing, not a real render. Risk: high.

4. **HUD interaction is tested against hand-rolled fake DOM.** 27 of 33 UI test
   files define `FakeDocument` / `FakeElement` (`UI-001.test.ts:24-161`).
   Click handlers wired in `src/main.ts` (`bindBuildToolUi`, toolbar buttons,
   panel hotkeys, tile cursor Enter/Space) are not clicked through a real DOM.
   The keyboard tile cursor is only tested as a helper plus source-text checks
   (`UI-030.test.ts:191`). Risk: high for UI regressions.

5. **Audio chain is fake end to end.** `wireAudio` is tested with a mocked
   `installAudio` (`audioWiring.test.ts:39-56`), and the engine tests use
   `FakeAudioContext` (`AUD-008.test.ts:95-170`). Real `AudioContext` startup
   after the first gesture, tab-hidden gating, and `ambienceBeds.update` from the
   frame loop (`src/app/wiring/audio.ts` `updateAmbienceBeds`) have no live test.
   Risk: medium-high.

6. **Live view wiring is stubbed.** `LiveViewController` is tested with a
   `MarkerRenderer` stub (`UI-032.test.ts:18-44`) and a fake DOM in `VIS-026`.
   Follow-camera, overlay refresh and zoom/pan in the real renderer are not
   checked together. Risk: medium.

7. **Buy/build/order flows are mostly unit-level.** `BuyVehicleController`,
   `OrderWiringController`, `FleetWiringController` are tested directly, and
   `main.ts` glue (`doBuyTruck`, `commitRail`, `commitDock`, `commitAirport`,
   `openDealerPanel`, `addOrderAtTile`) is only text-checked. The integration
   test `tests/integration/FND-013.test.ts` covers sim + HUD events + save, not
   the pointer/keyboard entry points. Risk: medium-high for release blockers
   like the earlier FLT-025 / UI-029 / VIS-027 class of bugs.

8. **Save/load in the live app.** Save shape and migration are well tested
   (`tests/save/*`), but the live `handleLoad()` and `resetViewForState()`
   rebuild paths in `src/main.ts` (renderer rebuild, camera recenter, HUD
   reset, tutorial reset) are text-checked only (`VIS-024.test.ts:221-232`).
   Risk: medium.

9. **Multi-browser claims rest on synthetic profiles.** `docs/qa/browser-matrix.md`
   records "No separate Firefox or WebKit browser binary is installed".
   `tests/browser/QA-008.test.ts:263-296` simulates Firefox quota and WebKit
   minimal storage with JS objects. CSS fallback (`:has()` on Firefox 114-120)
   is reviewed by reading CSS, not by rendering. Risk: medium.

## 5. Flaky and timing-based tests

These tests depend on wall-clock time, real sleeps, or process scheduling. They
are the most likely to fail on a loaded CI or second-PC machine.

| Test | Evidence | Why it can flake |
| --- | --- | --- |
| `tests/audio/AUD-008.test.ts:399-442` | `const holdMs = 520;` and four `await Bun.sleep(holdMs)` calls | Real sleep must exceed an internal hold window; a slow or paused event loop or a machine under load can shift the boundary. Marked slow (`SLOW_TESTS`). |
| `tests/render/VIS-027.test.ts:771-775` | `await new Promise((resolve) => setTimeout(resolve, 2))` in a 50-attempt loop until a frame is recorded | Depends on `RendererPerfMonitor` max delta cutoff (250 ms) and timer resolution; on a busy machine a burst of >250 ms between renders can exhaust the retry loop or record zero frames. |
| `tests/cargo/CRG-023.test.ts:11,96-137` | `MAX_MAP_MS = 10_000` around `generateMap('islands', 256, 42)` and 3 generators × multiple seeds | Wall-clock budget inside the full test gate; a slow or virtualized CPU can exceed 10 s even with correct code. |
| `tests/render/VIS-014.test.ts:300-330` | `performance.now()` around 60 sync calls of 300 instances; asserts `avgUpdateMs < TIMING_STALL_CEILING_MS` | Real-time measurement in a unit test; GC pause or loaded CI can trip the ceiling. |
| `tests/fleet/FLT-014.test.ts:86-90, 238-283` | `measure()` with `performance.now()`, p95/max compared with `TIMING_STALL_CEILING_MS` | Same wall-clock ceiling on action/list benchmarks. |
| `tests/fleet/FLT-013.test.ts:816-890`, `tests/fleet/QA-003.test.ts:645-710`, `tests/fleet/FLT-023.test.ts:674-690` | Per-tick `performance.now()` durations stored and reported | Collision/aging limits are tick-based (deterministic), but heap and timing samples depend on machine load; all are in `SLOW_TESTS`, so `check:fast` hides them and only full `check` / main CI catches them. |
| `tests/headless/FND-011.test.ts:30-40` | `expect(t.totalMs).toBeGreaterThan(0)` on timed ticks | Minor, but relies on real timer resolution; also runs the 5-year 100-truck soak twice (is in `SLOW_TESTS`). |
| `tests/perf/FND-014.test.ts:57-70` | Real `runPerf()` that measures p95 against 4 ms budget | The test deliberately tolerates a failing budget (`expect(result.ok).toBe(result.failures.length === 0)`), so it does not flake, but it also does not enforce performance. |
| `tests/scripts/*` | Board/broker tests use `setTimeout`, temp directories and child processes (e.g. `board-server.test.ts`, `card-flow.test.ts`) | Process spawn, port bind and filesystem races; these are the largest timing risk outside the game tests. |
| `tests/audio/AUD-016.test.ts` + `tests/audio/AUD-031.test.ts` | Observed in the full `bun run check` run on 2026-12-19: 2 failures in `AUD-031` (`this.cues.isMuted is not a function`, `this.cues.isRunning is not a function` at `src/audio/ambience.ts:224-227`). Reproduced with `bun test tests/audio/AUD-016.test.ts tests/audio/AUD-031.test.ts` (6 pass, 2 fail); `bun test tests/audio/AUD-031.test.ts` alone gives 5 pass, 0 fail. | **Order-dependent mock leak.** `AUD-016.test.ts:412-430` replaces `audioEngine`, `music` and `ambienceCues` with `mock.module` and restores them with query-imported copies (`?aud016=real`). `AUD-031.test.ts:24-34` already tries to work around this with `?aud031=real` imports, but the `AmbienceBeds` instance still receives the fake `AmbienceCues` class when `AUD-016` runs first in the same Bun process. This makes the full gate fail depending on file order (Bun runs files alphabetically, so the full `bun run check` currently fails on main). |

Non-flaky but also timing-related: tests that assert no timers exist in source
(`AUD-004.test.ts:678`, `AUD-015.test.ts:265`, `AUD-018.test.ts:533`,
`musicTracks.test.ts:1515-1519`, `CRG-002.test.ts:269`, `TWN-001..005`,
`RIV-003.test.ts:688`) are pure string checks and cannot flake.

## 6. Card-sized next-step proposals for live-loop tests

Each proposal is one card: one branch, one PR, focused tests.

### QA-A — Frame-loop harness for `src/main.ts` (fake clock, fake canvas)

- Goal: extract the frame stepping from `src/main.ts:1798-1832` into a testable
  module (`src/app/frameLoop.ts` or similar) that takes `now`, `dt`, `speed`,
  `menuOpen` and callbacks, then test it with a fake clock:
  fixed-step 10 TPS accumulation, 40-step clamp, pause/speed change, menu-open
  freeze, autosave and tutorial throttle.
- Files: new `src/app/frameLoop.ts` + `tests/app/frameLoop.test.ts`; small edit
  in `src/main.ts` to call it.
- Needs `integration: true` (touches `src/app/**` and `src/main.ts`).
- Acceptance: tests drive the loop without DOM/WebGL; `main.ts` keeps one
  `requestAnimationFrame(frame)`; `bun run check` passes.

### QA-B — Headless live-loop smoke: new game → build → buy → drive → deliver

- Goal: one test that uses only public entry points the player uses:
  `Simulation.newGame()` → `wireSim` → `actions.buildRoadLine`, `buildStation`,
  `buyTruck`, `addOrderAt` → tick until the first `deliveryPaid` event, then
  save/load and tick again with no alerts.
- Files: `tests/integration/liveLoop.test.ts` (new only).
- Acceptance: no hand-built `VehicleState`; follows at least one road delivery
  and one rail/water/air step; deterministic seed; runs in under 5 s.

### QA-C — Real-browser smoke test with Playwright or a headless browser

- Goal: replace source-text confidence for `src/main.ts` with one smoke that
  loads the dev or preview build, asserts no console errors, clicks New game,
  builds one road tile via pointer event, presses `K` + Enter on the tile
  cursor, opens Saves and saves, then reloads.
- Files: `tests/browser/liveSmoke.test.ts`, CI job in `.github/workflows/ci.yml`.
- Needs `integration: true` and `package.json` change if a browser runner is
  added; check gate cost first.
- Acceptance: documented in `docs/qa/browser-matrix.md`; skipped cleanly when
  no browser binary exists.

### QA-D — DOM harness upgrade: real DOM (happy-dom/linkedom) for UI tests

- Goal: replace `FakeDocument` in the highest-risk UI tests (toolbar click,
  keyboard tile cursor, buy panel, orders panel) with a real DOM implementation
  so `addEventListener`, `closest`, `dataset` and `classList` behave per spec.
- Files: `tests/ui/*` for the selected files plus a shared `tests/helpers/dom.ts`.
- Acceptance: at least the `src/main.ts` keybind and pointer branches that
  call HUD controllers are exercised through real event dispatch.

### QA-E — Wire audio end-to-end with a fake `AudioContext` through `wireAudio`

- Goal: call the real `wireAudio(sim)` with `options.engine` set to an
  installed-engine double backed by `FakeAudioContext`, emit a `deliveryPaid`
  event and assert the director plays the cue, ambience gates follow mute/hidden,
  and `updateAmbienceBeds()` runs without throwing.
- Files: `tests/audio/liveAudioChain.test.ts` (new).
- Acceptance: no mock of `installAudio`; exercises `connectSimEvents` →
  `bridgeSimEventActions` → real `Director`.

### QA-F — De-flake timing tests with injectable clocks

- Goal: move wall-clock checks out of the gate or make them injectable:
  `AUD-008` uses an injected `now()` instead of `Bun.sleep(520)`;
  `VIS-027` perf-probe test passes an explicit timestamp instead of
  `setTimeout(2)`; `CRG-023` `MAX_MAP_MS` becomes a `SLOW_TESTS` benchmark or
  uses a generous 60 s ceiling; `VIS-014`/`FLT-014` keep only finite and stall
  checks.
- Files: `tests/audio/AUD-008.test.ts`, `tests/render/VIS-027.test.ts`,
  `tests/cargo/CRG-023.test.ts`, `tests/render/VIS-014.test.ts`,
  `tests/fleet/FLT-014.test.ts`.
- Acceptance: no `Bun.sleep` or `setTimeout(..., 2)` in non-script tests; full
  `bun run check` stable across two consecutive runs on a loaded machine.

### QA-G — Renderer draw-path test with a software WebGL context

- Goal: run one `Renderer` scene against a software WebGL context (headless
  Chromium + SwiftShader or a WebGL stub that validates shader source strings)
  to cover rebuildWorld → sync → render for terrain, roads, truck and overlay.
- Files: `tests/render/liveDraw.test.ts` plus the browser runner from QA-C.
- Acceptance: fails if a material/shader is missing; runs only in the full
  check or a dedicated CI job if slow.

## 7. Check results

Run in worktree `.worktrees/agent-b2` on branch `card/QA-027-agent-b2` (docs-only change):

- `bun run check`: typecheck PASS, build PASS, board verify PASS, tests
  **1836 pass / 2 fail** across 259 files (409 s). Both failures are in
  `tests/audio/AUD-031.test.ts` and come from the order-dependent mock leak
  described in section 5 (`AUD-016` → `AUD-031`). `bun test tests/audio/AUD-031.test.ts`
  alone passes 5/5. This card does not change source or tests, so the failure is
  pre-existing on `main` and is reported as a finding, not fixed here.
- Focused: `bun test tests/audio/AUD-031.test.ts` → 5 pass, 0 fail;
  `bun test tests/audio/AUD-016.test.ts tests/audio/AUD-031.test.ts` → 6 pass, 2 fail
  (reproduces the leak).
