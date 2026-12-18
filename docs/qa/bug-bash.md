# Bug bash and triage (QA-011)

Date: 2026-12-18
Card: QA-011 — Add bug bash and triage
Session: timed bug bash 16:50–17:05 UTC (about 15 minutes), Agent 2 Systems (`worker-systems`)
Build under test: `main` at `c0d3d85` (after QA-008, QA-009, QA-010, QA-014, QA-015, UI-014, UI-018).
Scope: new game, network, saves, UI, performance, plus a live-wiring and live-renderer audit.

## Sign-off

- P0 bugs open: **0**.
- P1 bugs open: **5** (all are live-wiring gaps in accepted cards; each is logged as a card request and cannot be fixed inside this card's write path, `docs/qa/bug-bash.md`).
- P2 issues open: **4** (3 accessibility, 1 browser cosmetic).
- P3 issues open: **5** (2 accessibility, 3 low browser/UI cosmetic).
- Result: automated checks pass and no P0 bug is open. **QA-011 does not certify "no P0/P1 bugs remain open"**: five P1 live-wiring bugs remain open and need new integration cards before release. The release candidate is not ready until those P1 cards land and are verified.

## Method

1. Timed bug bash across the five areas: new game, network, saves, UI, performance.
2. Scripted test runs on the current `main` (commands and counts below).
3. Direct headless reproduction of the hangar refit loop on a live `Simulation` (`Simulation.newGame(11)`).
4. Read-only code audit of live wiring in `src/main.ts`, `src/sim/core/tick.ts`, `src/sim/fleet/*` and `src/render/renderer.ts`.
5. Reviewed the QA-008 browser matrix, QA-009 accessibility audit and every entry in `docs/agent-requests/*.md` for open issues.

## Checks run

| Area | Command / probe | Result |
|---|---|---|
| New game, network, saves (core) | `bun test tests/sim/newGame.test.ts tests/sim/QA-001.test.ts tests/sim/QA-002.test.ts tests/sim/fleet tests/sim/roads tests/save tests/sim/save.test.ts tests/sim/saveRoundTrip.test.ts` | **328 pass, 0 fail, 20786 expect() calls, 46 files** (27.21 s) |
| UI | `bun test tests/ui` | **259 pass, 0 fail, 5911 expect() calls, 29 files** (1.40 s) |
| Performance harness | `bun scripts/perf.ts` | 50 trucks sim p95 0.0402 ms; 150 trucks sim p95 0.0248 ms; 300 trucks sim p95 0.0191 ms (budget ≤ 4 ms): **PASS** |
| Release benchmark | `bun scripts/benchmark.ts` | 300 trucks on 256×256: sim tick p95 0.0604 ms (≤ 4 ms), CPU render frame p95 0.6126 ms (≤ 16.67 ms), 12 / 180 draw calls, 10128 / 260000 triangles: **PASS** (headless CPU scene sync; no GPU rasterization) |
| Hangar refit probe | `Simulation.newGame(11)` + `buildAirport('hangar')` + `createAircraftDealerActions`: buy `sky_hopper` ($12,000), refit to `cargo_twin` ($14,600, 30 ticks), tick 80 times | Buy and refit actions succeed, then **P1-04**: after 80 ticks the aircraft is still `servicing`, its unit is still `sky_hopper` and the refit job is still active |
| Full check | `bun run check` | **PASS**: typecheck, build, board verify, tests **1720 pass, 0 fail, 2264237 expect() calls, 243 files** (113.9 s) on main `c0d3d85` |

Coverage notes by area:

- **New game:** `Simulation.newGame` seeds, golden seeds, fixed world checks and starting money pass. Headless probe created a new 128×128 game, built a hangar and bought an aircraft.
- **Network:** fleet, route, order, road, stop, transfer and traffic tests pass (part of the core run). Multi-vehicle movement, stop service, hubs and refits fail in live play (P1-01 to P1-04); those modules pass only through direct test harnesses.
- **Saves:** legacy save, slot saves, autosave, export/import, round-trips and validation pass (`tests/save`, `tests/sim/save.test.ts`, `tests/sim/saveRoundTrip.test.ts`, QA-007 fuzz accepted). Save version is v14 with v5–v13 migrations.
- **UI:** 259 UI tests pass; menu, save UI, settings, keybinds, panels, onboarding, toolbars and selection pass. UI wiring gaps are listed in P1-03 and P1-05.
- **Performance:** 300-truck 128×128 harness and 300-truck 256×256 benchmark pass with wide margins; live GPU frame rate is still a human check.

## Findings (triaged)

Severity scale: P0 = crash, data loss or blocks all play; P1 = major feature broken in live play or wrong charge/state; P2 = moderate usability, accessibility or cosmetic defect with a workaround; P3 = low, cosmetic.

| ID | Sev | Status | Area | Bug | Evidence | Owner / card |
|---|---|---|---|---|---|---|
| P1-01 | P1 | Open | Network | Live `Simulation.tick` does not run the fleet order state machine, stop service, deliveries or hub transfers. Fleet vehicles past the legacy truck only advance along an existing path; nothing in live play plans a path for them, so route orders, loading/unloading, payments and hub transfers never run live. | `src/sim/core/tick.ts:69-108` (`advanceFleetVehicle`), `:165-174` (tick loop); `tickFleet`, `serveHubStop`, `ageHubStoreCargo` have no callers in `src/` outside their modules/tests. Logged in `docs/agent-requests/worker-fleet.md` (2026-12-18 03:55 UTC). | worker-fleet request; new integration card needed (`src/sim/core/tick.ts` + fleet wiring) |
| P1-02 | P1 | Open | Network | No live movement handlers for trains, ships and planes; `DEFAULT_MOVEMENT_HANDLERS` has only the truck handler. Rail, water and air networks exist but no handler calls them. | `src/sim/fleet/stateMachine.ts:1139-1141`; FLT-013 and FLT-023 tests supply synthetic straight-line handlers. Logged in `docs/agent-requests/worker-fleet.md` (03:55 UTC). | worker-fleet request; new integration card needed |
| P1-03 | P1 | Open | UI / network | Rail, dock and airport build tools and the train depot, ship dealer and aircraft dealer panels are not wired into `main.ts` or the HUD. No live way to place rail track/stations/depots, docks, airports or hangars, or to open those dealer panels. | `RailBuildTool`, `TrainDepotPanel`, `DockBuildTool`, `ShipDealerPanel`, `AirportBuildTool`, `AircraftDealerPanel` appear only in their own modules and tests; `src/main.ts` imports none of them. Logged in `docs/agent-requests/worker-systems.md` (16:52 UTC). | worker-systems request; new integration card needed (`src/main.ts`, HUD/toolbar) |
| P1-04 | P1 | Open | Network / economy | Live tick never advances refit jobs or reliability/service wear. A paid refit stays `servicing` past its finish tick and the vehicle never changes type; condition never wears and breakdown/delay checks and service alerts never run live. | Reproduced on `Simulation.newGame(11)`: bought `sky_hopper` at hangar, refit to `cargo_twin` ($14,600, 30 ticks), 80 ticks later status `servicing`, unit `sky_hopper`, 1 active job. `advanceRefits` (`src/sim/fleet/refit.ts:772`), `applyVehicleWear` (`src/sim/fleet/service.ts:391`) and `runReliabilityCheck` (`:559`) have no callers outside their modules. Logged in `docs/agent-requests/worker-systems.md` (16:52 UTC). | worker-systems request; new integration card needed (`src/sim/core/tick.ts`) |
| P1-05 | P1 | Open | Renderer | Accepted renderer layers are not wired into `src/render/renderer.ts`: bridges/tunnels (VIS-012), rail infrastructure and train models (VIS-021), airports/hangars and aircraft models (VIS-023), docks and ship models (VIS-022), industry/town state overlays (VIS-006/007), LOD/instancing (VIS-011), perf probe (VIS-014) and depot/terminal visuals (VIS-013). Players see fallback boxes instead of trains/planes/boats and no bridges, tunnels, docks, airports, rail or state markers. | Module exports (`BridgeTunnelMeshLayer`, `RailInfrastructureLayer`, `TrainLayer`, `AirportModelLayer`, `AircraftLayer`, `DockLayer`, `ShipLayer`, `mountIndustryStateVisual`, `TownStateLayer`) are referenced only in their own files/tests; `src/render/fleetVehicles.ts` uses `createFallbackVehicleModel` for non-truck modes. Logged in `docs/agent-requests/worker-audio.md`, `worker-graphics.md`, `worker-industry.md` and `worker-systems.md`. | worker-audio / worker-graphics / worker-industry / worker-systems requests; renderer integration cards needed (`src/render/renderer.ts`, `src/render/fleetVehicles.ts`, `src/main.ts`) |

| ID | Sev | Status | Area | Bug | Evidence | Owner / card |
|---|---|---|---|---|---|---|
| P2-01 | P2 | Open | Accessibility | Active tool, panel and speed button text contrast is 3.23:1 (below AA 4.5:1) on `--accent #3b82f6`. | `docs/qa/accessibility.md` P2-A11Y-01; `src/style.css`. Logged in `docs/agent-requests/worker-graphics.md` (16:47 UTC). | worker-graphics request; UI polish card (`src/style.css`) |
| P2-02 | P2 | Open | Accessibility | Active tool, speed, panel and road-mode state is visual only (`.active` class without `aria-pressed`); screen readers do not hear the selected state. | `docs/qa/accessibility.md` P2-A11Y-02; `src/ui/hud.ts`, `src/main.ts`. Logged in `worker-graphics.md`. | worker-graphics request; UI/a11y card |
| P2-03 | P2 | Open | Accessibility | Keyboard-only play cannot target map tiles (no keyboard tile cursor); placing roads and buildings needs a pointer. All menus, panels, dialogs, camera and tool selection work by keyboard. | `docs/qa/accessibility.md` P2-A11Y-03; pointer-only picking in `src/main.ts`. Logged in `worker-graphics.md`. | worker-graphics request; new input card |
| P2-04 | P2 | Open | Browser | Firefox 114-120 ignores `:has()` rules, so on compact windows the tutorial can cover the left column bottom and the help panel can sit under the road tool. Current Firefox 121+ and all other browsers are fine. | `docs/qa/browser-matrix.md` Known issue 1; logged in `worker-industry.md` (16:50 UTC). | worker-industry request; CSS fallback card |
| P3-01 | P3 | Open | Accessibility | Danger token `#f87171` on panel composite measures 4.35:1 (AA 4.5:1). | `docs/qa/accessibility.md` P3-A11Y-01. | worker-graphics request (same a11y card as P2-01/02) |
| P3-02 | P3 | Open | Accessibility | Canvas has `aria-label="Game world"` but no fallback content or `aria-describedby` controls summary. | `docs/qa/accessibility.md` P3-A11Y-02. | worker-graphics request (same a11y card) |
| P3-03 | P3 | Open | Browser | Safari 16.4–17 unprefixed `backdrop-filter` may not blur panel backgrounds; panels remain dark translucent. | `docs/qa/browser-matrix.md` Known issue 2. | Low-priority CSS polish |
| P3-04 | P3 | Open | Browser | Safari ignores `scrollbar-width: thin`; overflowing compact columns use the system scrollbar width. | `docs/qa/browser-matrix.md` Known issue 3. | Low-priority CSS polish |
| P3-05 | P3 | Open | Browser / UI | Native `title` tooltips look different per OS and browser. | `docs/qa/browser-matrix.md` Known issue 4. | Low-priority tooltip polish |

## Requested items that are now resolved or obsolete

- `worker-industry.md` (2026-12-18 16:55 UTC) "Wire fleet selection to the VIS-025 renderer marker in main.ts": **resolved**. `src/main.ts:818` sets `renderer.setSelectedVehicle` from selection; `SelectionController` calls `onVehicleSelected` on change and clear.
- `worker-industry.md` (2026-12-18 17:05 UTC) "Mount the UI-011 tutorial panel in the live HUD": **resolved**. `src/main.ts` imports and mounts `createTutorialPanel` (`tutorialPanel = createTutorialPanel(...)`, `mount`, `update`).
- `worker-fleet.md` (03:55 UTC) "Live Simulation tick does not advance fleet vehicles or hub transfers": **partly stale wording but still open**. `src/sim/core/tick.ts` now advances fleet vehicles' counters, running cost and movement along an existing path, but it still does not run the order state machine, stop service, deliveries or hub transfers (P1-01).

## Triage summary and next steps

- **Fix now inside QA-011:** none possible — QA-011 owns only `docs/qa/bug-bash.md`; all code fixes are outside its write path.
- **P1 release blockers:** P1-01 to P1-05 need integration cards with `integration: true` (live fleet tick + movement handlers, live tick refit/service/reliability, rail/water/air tools and dealer panels in `main.ts`, renderer wiring for accepted visual layers). Until those land, the release candidate is not ready even though the automated suite is green, because the tests drive the modules directly and do not run the live tick/renderer path.
- **P2:** three accessibility issues (contrast, `aria-pressed`, keyboard tile cursor) and one Firefox 114–120 cosmetic fallback. Assign to one UI/accessibility polish card and one CSS fallback card.
- **P3:** two accessibility items ride with the same accessibility card; three low cosmetic browser items can stay on the polish backlog.
- **P0:** none found. No crash, save corruption or data loss was found in the bug bash; saves, migrations, menu, save panel, settings, keybinds and UI tests all pass.

## Notes on test coverage versus live play

The automated suite is green (full check passing at the time of writing), but the P1 bugs show a coverage shape: fleet, refit, service, hub, rail, water, air, bridge/tunnel and visual-layer tests exercise their modules directly or with synthetic handlers. No test drives a fleet vehicle through the real `Simulation.tick` from buy to delivery, or asserts a renderer layer is mounted in live `Renderer`. New integration cards should add a live loop test: buy a fleet vehicle, assign a route, tick the real simulation, see stops served and payment booked; and a renderer mount test for each accepted layer.
