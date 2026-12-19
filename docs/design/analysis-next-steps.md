# Next-step plan synthesized from the 14 analysis reports (QA-031)

- **Card:** QA-031 — Synthesize analysis reports into a prioritized next-step plan
- **Agent:** `agent-b1`
- **Date:** 2026-12-19
- **Type:** analysis and planning only. No source files changed; this file is the only write.
- **Status:** synthesis of reports written on `main` at `123f128`. Suggested card IDs are proposals only; taskmasters assign final IDs and write paths.

## 1. Sources (all 14 reports)

| Report | Card | Main theme | Top finding |
|---|---|---|---|
| `docs/design/analysis-audio.md` | AUD-034 | Audio and music live wiring | Save/load cues dead by toast drift; fleet buy/sell/engine loops unheard |
| `docs/design/analysis-bug-hunt.md` | QA-030 | Crashes, save corruption, softlocks, exploits | Fractional tile coordinates corrupt saves or throw |
| `docs/design/analysis-cargo-economy.md` | CRG-024 | Cargo, industry, town, economy | Recipe runtime and legacy production run side by side; fleet deliveries skip acceptance |
| `docs/design/analysis-code-architecture.md` | FND-033 | Code quality and architecture risks | 54 source files unreachable; `main.ts` 1832-line monolith; seam bypassed |
| `docs/design/analysis-fleet.md` | FLT-028 | Live fleet loop | Hub cargo unsaved; same-stop pay loop; only truck stops have supply |
| `docs/design/analysis-networks.md` | RD-025 | Roads, rail, water, air | Trains share blocks; boat BFS/graph rebuilt per call; coarse graph version |
| `docs/design/analysis-player-experience.md` | QA-029 | First session and playtest plan | Unlock loop dead live (66 types never unlock); income feedback split |
| `docs/design/analysis-performance.md` | QA-026 | Performance and scale | One road tile costs 215–287 ms render rebuild on 256x256; mixed fleet and GPU unmeasured |
| `docs/design/analysis-release-readiness.md` | QA-028 | Release readiness and doc drift | Release docs stale; playtests pending; full check red on main (AUD-031) |
| `docs/design/analysis-render.md` | VIS-029 | Renderer, camera, readability | VIS-001/WLD-005/one-way layers not mounted; full world rebuild per road tile |
| `docs/design/analysis-rivals-scenarios.md` | RIV-011 | Rivals, scenarios, pacing | Rival and scenario modules are library-only; rivals get free infrastructure |
| `docs/design/analysis-save.md` | FND-032 | Save, persistence, migrations | 256x256 saves rejected by every live save path; migration chain stamps current version |
| `docs/design/analysis-test-coverage.md` | QA-027 | Test coverage vs live play | No test runs `main.ts` or the frame loop; `AUD-016` → `AUD-031` mock leak |
| `docs/design/analysis-ui-ux.md` | UI-036 | HUD, panels, UX, onboarding | Many finished panels are not mounted live; key badges/help drift |

## 2. Executive assessment

The simulation rules and data are broad and well tested. The largest risks are **wiring gaps**, **save integrity** and **"green tests, dead feature" drift**:

1. **The first-session reward loop is broken live.** Unlock milestones never advance, so 66 of 77 vehicle types (all locomotives and aircraft) can never unlock and the tutorial unlock step sticks. Fleet deliveries pay without toast/cue and without ledger rows; legacy truck deliveries are unledgered. See QA-029, FLT-028, AUD-034, CRG-024.
2. **The live cargo economy can be farmed.** Fleet stop service accepts any cargo at any stop with no buyer check and pays on the spot (same-stop load/sell loop). Two production paths run for the same industries, and multi-input/by-product chains cannot run live. See FLT-028, CRG-024.
3. **Save integrity has real holes.** Fractional tile coordinates corrupt saves or throw (`QA-030`). 256x256 states fail every live save path (`FND-032`). Migrations will mis-stamp the next save bump. Save validation is loose on money, seeds and loans.
4. **The repo gate is red on `main`.** Two `AUD-031` tests fail in the full suite because of an order-dependent `mock.module` leak from `AUD-016`; the file passes alone. This blocks the "bun run check passes" acceptance for every card and must be fixed first.
5. **Performance has one measured cliff.** Every single road tile edit rebuilds terrain, forest, props, particles and industries: 215–287 ms on 256x256. GPU frame rate, full-scene draw calls and 300 mixed vehicles are still unmeasured.
6. **Stage 3 features are built but invisible.** Rivals, scenarios, contracts, loans, cycles, town demand/growth, awards, conditional orders, auto-replace and many finished UI panels are library-only or unmounted. See RIV-011, CRG-024, UI-036, FND-033.
7. **Release docs are stale.** `final.md`, `release-notes.md`, `handoff.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `release-checklist.md`, `browser-matrix.md`, `bug-bash.md`, `missions.md` and gate reports describe an older build.

## 3. How the plan is ranked

- **Wave 0 — Unblock the gate (do now):** fix the red full check.
- **Quick wins:** small (S), low-risk cards that fix correctness, saves, tests and boundaries; each fits one short session.
- **Larger bets:** the live-wiring and integrity work that makes the game match its design (Stage 1–4 scripts).
- **Depth and scale:** networks, renderer, performance, architecture cleanup.
- **Docs and release:** stale docs, playtests and sign-off conditions.

Within every card: **lane**, **size** (S/M/L), **integration** flag (touches shared/hot files), **write paths**, **depends on**, **acceptance**.

## 4. Wave 0 — unblock the full check

**N0. Fix the AUD-016 → AUD-031 mock-module leak in the test suite** (report: QA-027, QA-028)
- **Lane:** qa / audio · **Size:** S · **Integration:** no (tests only)
- **Why now:** full `bun run check` fails on `main` (1836 pass / 2 fail, both AUD-031) because `AUD-016.test.ts` uses `mock.module` for `audioEngine`, `music` and `ambienceCues` and the restore does not isolate `AUD-031`. Every card's "bun run check passes" acceptance is blocked, and QA-026 / QA-027 / QA-028 all recorded the same failure.
- **Write paths:** `tests/audio/AUD-031.test.ts`, `tests/audio/AUD-016.test.ts` (or a shared helper under `tests/audio/`), optional `tests/audio/audioIsolation.test.ts`.
- **Depends on:** nothing.
- **Acceptance:** `bun test tests/audio/` passes (250 pass, 0 fail); `bun test tests/audio/AUD-016.test.ts tests/audio/AUD-031.test.ts` passes; `bun run check` is green on `main`.

## 5. Quick wins (small, low-risk, do first)

These cards are S-sized, mostly one or two files, and remove correctness, save and trust problems before larger wiring work starts. Order inside the table is the recommended rank.

| # | Card (suggested title) | Lane / size / integ. | Write paths | Depends on | Acceptance |
|---|---|---|---|---|---|
| Q1 | Reject non-integer and non-number tile coordinates at the facade (QA-030 F1–F3) | foundation / S / no | `src/sim/core/queries.ts`, `src/sim/core/systems.ts`, `tests/sim/coords.test.ts` (new) | — | `buildRoad`, `removeRoad`, `bulldoze`, `buildDepot`, `buildStation`, `checkBuyTruck`/`buyTruck`, `addOrderAt`, `checkRoadLine` return `{ ok: false }` for `5.5`, `NaN`, `'5'`, `Infinity`, `-1`, `size` with no money or state change and no throw |
| Q2 | Guard fleet sync against invalid legacy truck transitions (QA-030 F3b) | foundation / S / yes (`src/sim/core/state.ts`, `src/sim/simulation.ts`) | `src/sim/simulation.ts`, `src/sim/core/state.ts`, `tests/sim/fleet/` | Q1 | A rejected purchase leaves `state.truck` unchanged; after any failed action `sim.tick()`, `sim.fleet` and `JSON.stringify(sim.state)` still work |
| Q3 | Stamp explicit target versions in save migrations and remove manual pins (FND-032 S-02) | foundation / M / yes | `src/sim/save/migrate.ts`, `src/sim/save/v7.ts`–`v14.ts`, `tests/save/FND-015.test.ts`, `tests/save/RD-021.test.ts`, `RD-022.test.ts`, `RD-023.test.ts` | — | Each step returns its own target version (7→8 returns 8, 13→14 returns 14); loop budget derives from version range; step tests assert target versions; chain survives a synthetic extra version |
| Q4 | Validate both map sizes in every save path; remove the `SETTINGS.mapSize` mutation hack (FND-032 S-01) | foundation / M / yes | `src/sim/save/v8.ts`, `src/save.ts`, `src/sim/world/mapSize.ts`, `src/main.ts`, `tests/save/mapSize.test.ts` (new) | Q3 | `validateV8GameState` accepts `mapSize` in `MAP_SIZES`; 256x256 save/load, slot save/load, autosave, export/import and corrupt 256 rejection all tested through live helpers; wrapper helpers removed or thin |
| Q5 | Harden v14 save validation (money, cash, seed, loans, livery) and delete the stale v8 validator (QA-030 F5/F7, FND-032 S-03) | foundation / S / no | `src/sim/save/v14.ts`, `src/sim/save/v8.ts`, `src/sim/save/validate.ts` (delete or re-export), `tests/vehicles/VEH-013.test.ts`, `tests/save/FND-015.test.ts` | Q4 | `money`/`company.cash` are finite safe integers; `seed` is a non-negative safe integer; `validateLoans` is called from v14 validation; invalid livery rejected or normalized; `VEH-013` imports `src/save`; stale module gone |
| Q6 | Normalise seeds in `createNewGameState` (QA-030 F6, FND-033 F-11) | foundation / S / no | `src/sim/core/state.ts`, `src/sim/rng.ts`, `src/sim/world/mapSize.ts`, `tests/sim/rng.test.ts` | — | `newGame(NaN)`, `newGame(1.5)`, `newGame(-1)` produce a valid 32-bit seed and save/load round trip; explicit valid seeds unchanged; one seed helper for both factories |
| Q7 | Validate the legacy save before writing; keep trying older legacy keys; make `hasSave` reflect slots and autosave (FND-032 S-04/S-05) | foundation / S / yes | `src/save.ts`, `src/ui/panels/menu.ts`, `src/ui/panels/saveUi.ts`, `src/main.ts`, `tests/save/FND-015.test.ts` | Q4, Q5 | `saveGame` validates a JSON copy and returns a clear error for invalid state; corrupt newest legacy key falls through to a valid older one; load indicator matches all three channels |
| Q8 | Define insolvency behaviour and remove the negative-money softlock (QA-030 F4) | economy / M / yes | `src/sim/core/tick.ts`, `src/sim/fleet/liveTick.ts`, `src/main.ts`, `tests/sim/insolvency.test.ts` (new) | Q1 | Rule chosen and documented (stop costs at $0, forced sale, or bankruptcy panel with New game); test spends cash to $0, ticks with idle truck and no depot, and asserts the recovery path |
| Q9 | Sim purity boundary test and live-wiring guard tests (FND-033 #1, QA-029 #11) | qa / S / no | `tests/contracts/sim-boundary.test.ts`, `tests/integration/liveWiring.test.ts` (new) | — | `src/sim/**` imports no `three`, `render/`, `ui/`, `audio/`, `app/` or DOM globals; guard test fails if unlock sync, delivery feedback or finance/panel wiring is removed from live paths |
| Q10 | Add a live-loop error boundary in `main.ts` (FND-033 F-04/F-05) | foundation / S–M / yes | `src/main.ts`, `src/app/errorBoundary.ts` (new), `tests/app/errorBoundary.test.ts` | — | A throw inside a frame sub-step or HUD handler shows one toast, logs once and the frame loop keeps running; focused test drives it without DOM/WebGL |
| Q11 | Reset audio state and play save/load cues on every path (AUD-034 F1/F9) | audio / M / yes | `src/audio/installAudio.ts`, `src/audio/director.ts`, `src/app/wiring/audio.ts`, `src/main.ts`, `tests/audio/AUD-035.test.ts` (new) | — | Save and all load/new-game paths reset the Director exactly once; new game after a mid-game load plays no stale removal/sell cues and does not suppress its first buy/order/delivery cues |
| Q12 | De-flake timing tests with injectable clocks (QA-027 QA-F) | qa / S / no | `tests/audio/AUD-008.test.ts`, `tests/render/VIS-027.test.ts`, `tests/cargo/CRG-023.test.ts`, `tests/render/VIS-014.test.ts`, `tests/fleet/FLT-014.test.ts` | — | No `Bun.sleep` or `setTimeout(..., 2)` in non-script tests; timing budgets use injected clocks or generous stall ceilings; two consecutive full checks stable |
| Q13 | Reject same-stop load/sell profit and price live legs by driven path length (FLT-028 F4/P1) | fleet / S / no | `src/sim/fleet/liveTick.ts`, `tests/sim/fleet/FLT-025.test.ts` | — | Same-stop load+sell pays $0; leg distance uses path length, not Manhattan; regression test proves no free-money loop |
| Q14 | Fix the dock ghost reason on water hover (UI-036 W4, RD-025 #6) | ui / S / yes | `src/main.ts`, `tests/ui/UI-044.test.ts` (new) | — | For the dock tool, a valid dock ghost shows on the land anchor next to water and a water hover shows the real `quoteDockPlacement` reason instead of "Cannot build on water." |

Wave 0 (N0) should merge first; Q1–Q6 next because they protect saves and determinism; Q9–Q12 protect future work from regressions.

## 6. Larger bets — make the built game live

These cards close the gap between accepted library modules and the running game. They are ranked by player impact. Most touch shared/hot files (`src/main.ts`, `src/sim/core/**`, `index.html`) and need `integration: true` and the full check.

### 6.1 First-session reward loop, income and feedback

| # | Card (suggested title) | Lane / size / integ. | Write paths | Depends on | Acceptance |
|---|---|---|---|---|---|
| L1 | Wire live unlock milestone sync and ledger the legacy truck delivery (QA-029 #1) | fleet / M / yes | `src/sim/core/tick.ts`, `src/sim/fleet/liveTick.ts`, `src/sim/core/systems.ts`, `src/sim/unlocks/milestones.ts`, `tests/sim/fleet/` | Q1–Q6 | Live `Simulation.tick` test: first delivery advances `state.unlocks.milestones.deliveries`, dealership progress updates, legacy delivery writes a ledger entry; load backfill for existing saves |
| L2 | Emit delivery and fleet buy/sell events; give fleet deliveries toast and cue feedback (QA-029 #2, AUD-034 F3/F4) | fleet+audio / M / yes | `src/sim/core/events.ts`, `src/sim/core/actions.ts`, `src/sim/fleet/actions.ts`, `src/sim/fleet/liveTick.ts`, `src/ui/panels/fleetWiring.ts`, `src/ui/panels/buyVehicle.ts`, `src/audio/eventHooks.ts`, `tests/sim/`, `tests/audio/` | L1 | Fleet delivery emits one `deliveryPaid` (no double cue for legacy truck); fleet buy/sell/clone/assign play one cue; unlock, contract and award events have a live producer |
| L3 | Make the audio Director follow all vehicles and render engine loops (AUD-034 F2/F4/F12) | audio / M / maybe | `src/audio/director.ts`, `src/audio/positionalMix.ts`, `src/audio/transportVoices.ts`, `src/audio/cues/cargoCues.ts`, `src/audio/installAudio.ts`, `src/app/wiring/audio.ts`, `tests/audio/` | L2 | Moving train/ship/plane and fleet trucks produce bounded loop voices with pan/gain; fleet deliveries/pickups play cargo cues; music state follows fleet activity; 100 vehicles stay under voice caps |
| L4 | One production path for industries: serve station cargo from recipe runtime or retire the legacy loop (CRG-024 #2) | cargo / M–L / yes | `src/sim/core/tick.ts`, `src/sim/cargo/runtime.ts`, `src/sim/fleet/liveTick.ts`, `src/sim/save/` (new version if shape changes), `tests/cargo/`, `tests/sim/` | — | One tick path advances industry stock; station `waiting` and stop supply read recipe output; processors no longer consume two input stocks; save round-trip and migration covered |
| L5 | Enforce stop acceptance and cargo class/capacity at live stop service; pay only for accepted units (CRG-024 #1, FLT-028 F2/F3/P2) | fleet+cargo / M / no | `src/sim/fleet/liveTick.ts`, `src/sim/fleet/transfer.ts`, `src/sim/cargo/runtime.ts`, `tests/sim/fleet/FLT-025.test.ts` | Q13, L4 | A fleet truck cannot sell cargo at a stop with no buyer; unloading credits `recordRuntimeDelivery`/`inputStock`; class fit, per-unit capacity and stop acceptance enforced; payments only for accepted units |
| L6 | Expose all recipe inputs, outputs and by-products live (CRG-024 #3) | cargo / M / yes | `src/data/industries.ts`, `src/sim/core/tick.ts`, `src/sim/fleet/liveTick.ts`, `src/sim/cargo/chains.ts`, `tests/cargo/`, `tests/sim/` | L4, L5 | Steel accepts stone, factory accepts steel, refinery supplies chemicals, post office supplies parcels; all 8 chains can be supplied from live stops; tests cover one multi-input and one by-product route |
| L7 | Give rail stations, docks and airports local supply and industry demand (CRG-024 #4, QA-029 #7, FLT-028 P3) | fleet+cargo / L / yes | `src/sim/fleet/liveTick.ts`, `src/sim/fleet/transfer.ts`, `src/sim/routes/hubs.ts`, `src/sim/rail/`, `src/sim/water/`, `src/sim/air/`, `tests/sim/fleet/` | L5, L6 | Live-tick test: rail station, dock and airport receive output cargo from adjacent industry (or through a hub), unload/delivery pays, hub transfers still work |
| L8 | Wire town stops, town demand and town growth (CRG-024 #5) | towns+cargo / M–L / yes | `src/sim/roads/townStops.ts`, `src/sim/towns/demand.ts`, `src/sim/towns/growth.ts`, `src/sim/core/tick.ts`, `src/sim/save/`, `src/ui/panels/townInfo.ts`, `tests/towns/`, `tests/sim/` | L4, L5 | Town delivery calls `deliverToTownDemand`; day rollover advances demand and grows towns; growth/demand state saves; town info shows demand; six town-demand cargos reach real buyers |
| L9 | Wire contracts, loops, difficulty and economic cycles into new games and day rollover (CRG-024 #6/#7/#11, RIV-011 #8) | economy / L / yes | `src/sim/economy/contracts.ts`, `loans.ts`, `cycles.ts`, `src/sim/core/tick.ts`, `src/sim/core/state.ts`, `src/ui/panels/financePanel.ts`, `src/ui/panels/menu.ts`, `src/main.ts`, `tests/economy/` | L1, L4 | Contract progress follows live deliveries, expires and pays rewards and sets `completedContracts`; borrow/repay and daily interest work; difficulty sets starting money; `cycleCargoPayment` changes pay by day; tests cover each |
| L10 | New-game setup: seed, map size, scenario and difficulty; mount map picker (QA-029 #4, UI-036 #4, FND-032 S-01) | ui+world / L / yes | `src/main.ts`, `src/ui/panels/mapPicker.ts`, `src/ui/panels/menu.ts`, `index.html`, `src/style.css`, `src/sim/scenarios/`, `tests/ui/`, `tests/world/` | Q4, L9 | New game offers seed, 128/256 map, scenario and difficulty; live test starts a 256x256 game and saves/loads it through all channels; scenario starts with its initial state |
| L11 | Mount the finance ledger, fleet alerts, map modes, minimap, live fleet/route panels, news and route finance (UI-036 #1–#5, QA-029 #6) | ui / M each, split into 2–3 cards / yes | `src/main.ts`, `src/ui/panels/hudShell.ts`, `src/ui/panels/financePanel.ts`, `fleetAlerts.ts`, `mapModes.ts`, `minimap.ts`, `fleetPanel.ts`, `routePanel.ts`, `news.ts`, `routeFinance.ts`, `tests/ui/` | L1, L9 | Each panel is reachable from the live HUD, shows live state, and has a test that mounts it through the live shell; shell text stays only as empty-state fallback |
| L12 | Make key badges, tooltips, help text and panel hotkeys follow live keybinds (UI-036 #6) | ui / S–M / yes | `src/main.ts`, `src/ui/panels/keybinds.ts`, `src/ui/panels/settings.ts`, `index.html`, `tests/ui/UI-042.test.ts` | — | Rebinding a key updates toolbar badges, panel-bar labels, `title` attributes and `#controls-summary`; F/L/V/N/O and view keys can be rebound and reset |

### 6.2 Rivals, scenarios and long-game systems

| # | Card (suggested title) | Lane / size / integ. | Write paths | Depends on | Acceptance |
|---|---|---|---|---|---|
| L13 | Wire the live rival loop and fix rival fairness (RIV-011 #1/#2, RIV-012/RIV-013) | rivals / L / yes | `src/sim/rivals/company.ts`, `fleet.ts`, `runtime.ts` (new), `src/sim/core/tick.ts`, `src/sim/core/state.ts`, `src/sim/save/`, `tests/rivals/` | L10 | New game creates rivals; daily tick advances rival fleet, market share and catch-up; rivals pay infrastructure and loan interest through the same rules; save round-trip keeps rivals |
| L14 | Use real boat and plane rosters in the rival planner (RIV-011 #3, RIV-014) | rivals / S / no | `src/sim/rivals/planner.ts`, `tests/rivals/` | — | No provisional vehicle tables; planner reads the shared vehicle registry; tests cover one real boat and one real plane choice |
| L15 | Scenario goals, tuning, picker and live run (RIV-011 #5/#6, RIV-016/RIV-017) | rivals+ui / L / yes | `src/data/scenarios/`, `src/sim/scenarios/`, `src/ui/panels/` (scenario panel), `src/main.ts`, `index.html`, `src/style.css`, `tests/rivals/`, `tests/ui/` | L10, L13 | Scenario picker starts a scenario; live tick calls `refreshScenarioState`; goal progress and win/loss result show in the HUD; deadlines match the 2 s game day |
| L16 | Long-game save schema v15 for rival, scenario, contract and runtime fleet cargo state (RIV-011 #4, FLT-028 P4) | foundation+fleet / L / yes | `src/sim/save/schema.ts`, `v15.ts` (new), `migrate.ts`, `src/sim/core/state.ts`, `src/sim/fleet/fleetRuntimeSave.ts` (new), `src/save.ts`, `tests/save/` | Q3, L5, L13 | Save v15 persists hub store, trip legs, lot age, rivals, market state, scenario run, contracts and difficulty; v14 saves migrate with tests; defaults match current fresh-game behaviour |

### 6.3 Fleet correctness and mode rules

| # | Card (suggested title) | Lane / size / integ. | Write paths | Depends on | Acceptance |
|---|---|---|---|---|---|
| L17 | Fix reliability incidents vs pause, breakdown hold, stub alert data and recovery machine store (FLT-028 F5/F6/F7, P5/P6/P7) | fleet / M / yes | `src/sim/fleet/service.ts`, `stateMachine.ts`, `liveTick.ts`, `src/ui/panels/fleetWiring.ts`, `src/sim/fleet/alerts.ts`, `tests/sim/fleet/`, `tests/ui/` | — | A paused vehicle stays paused after a reliability roll; breakdown stops or holds the vehicle for a scaled time and clears the alert; skip survives the next tick; alert center uses live mode data and a breakdown kind |
| L18 | Advance ghost order timers and expire invalid orders (FLT-028 F15, P14) | fleet / S / no | `src/sim/routes/plans.ts`, `src/sim/fleet/liveTick.ts`, `src/sim/core/systems.ts`, `tests/sim/fleet/orders.test.ts` | — | Ghost timers advance on fleet routes; removing a stop marks affected orders ghost; expired orders become invalid with a clear alert |
| L19 | Book running costs and all income to the ledger; one payment formula (FLT-028 F16, CRG-024 #9, P15) | fleet+economy / M / yes | `src/sim/fleet/liveTick.ts`, `src/sim/core/tick.ts`, `src/sim/core/systems.ts`, `src/sim/economy/ledger.ts`, `tests/sim/fleet/`, `tests/economy/` | L1, L4 | Live and legacy running costs post ledger rows; legacy truck pay uses `calculatePayment` or the legacy path is retired; company cash reconciles with ledger and money |
| L20 | Validate and refresh refits, auto-replace and fleet views; wire auto-replace/maintain-count and conditional orders (FLT-028 F9/F10/F14/F17, P9/P10/P11) | fleet / M / yes | `src/sim/save/v14.ts`, `v15.ts`, `src/sim/fleet/refit.ts`, `autoReplace.ts`, `conditionalOrders.ts`, `liveTick.ts`, `stateMachine.ts`, `src/ui/panels/orderWiring.ts`, `src/ui/panels/fleetPanel.ts`, `tests/` | L16 | Save validation covers optional fleet fields; refit completion refreshes runtime capacity; auto-replace and maintain-count run at day rollover; conditional orders resolve live or are marked not implemented |
| L21 | Service and refit controls for trucks and trains (FLT-028 F8) | ui+fleet / M / yes | `src/ui/panels/trainDepot.ts`, `buyVehicle.ts`, `fleetWiring.ts`, `tests/ui/`, `tests/sim/fleet/` | L17 | Service and refit buttons work at road and train depots, change condition/money through real actions, and update live |
| L22 | Rail block occupancy, rail path cache and loaded-wagon hill (FLT-028 F11/P12, RD-025 #2) | roads / M / no | `src/sim/fleet/liveMovement.ts`, `liveTick.ts`, `src/sim/rail/path.ts`, `graph.ts`, `tests/sim/fleet/`, `tests/sim/rail/` | — | Two trains on one block: the second waits or reroutes; rail graph is cached by rail version; loaded wagon hill power is applied in path choice; tests cover both |
| L23 | Live boat and plane rules: water A* cache, dock access, airport size, runway queue and flight profile (FLT-028 F12/P13, RD-025 #4/#5) | roads / L / no | `src/sim/fleet/liveMovement.ts`, `liveTick.ts`, `src/sim/water/paths.ts` (cache), `docks.ts`, `src/sim/air/flight.ts`, `airports.ts`, `tests/sim/fleet/`, `tests/sim/water/` | — | Boat handler calls the versioned water path cache; jet rejected at airstrip; two planes at one runway queue; depth scan happens once per version, not per vehicle |
| L24 | Bay queues and live road rules: queues at stops/docks/airports, path cache with hill power, crossings, one-way and surface cost (FLT-028 F13, RD-025 #1/#3/#7/#8) | roads+fleet / M each / no | `src/sim/roads/queues.ts`, `pathCache.ts`, `pathfinding.ts`, `src/sim/fleet/stateMachine.ts`, `liveSync.ts`, `src/sim/fleet/liveTick.ts`, `tests/sim/roads/`, `tests/sim/fleet/` | L22, L23 | Two trucks at a 1-bay stop queue; truck A* uses `hillPower` and surface cost with cache hits; crossings alternate road/rail; daily road upkeep is charged |
| L25 | One network version per mode and live flow/congestion feed (RD-025 #9/#11) | foundation+roads / M / yes | `src/sim/core/state.ts`, `systems.ts`, `src/sim/fleet/liveTick.ts`, `stateMachine.ts`, `src/sim/roads/flow.ts`, `congestion.ts`, `tests/sim/` | L22, L23, L24 | A road edit does not replan trains, boats or planes; truck steps feed flow and congestion; overlay shows live flow edges |

## 7. Depth and scale — renderer, performance, architecture

### 7.1 Performance and scale (QA-026, FLT-028 F18)

| # | Card (suggested title) | Lane / size / integ. | Write paths | Depends on | Acceptance |
|---|---|---|---|---|---|
| D1 | Stop full terrain and industry rebuilds on road and graph changes (QA-026 P2, VIS-029 VIS-032) | visuals / M / yes | `src/render/renderer.ts`, `src/render/terrain.ts`, `forest.ts`, `highlands.ts`, `ruralProps.ts`, `waterEffects.ts`, `src/sim/core/systems.ts`, `tests/render/` | — | One road tile build causes zero terrain/industry rebuilds and one road mesh rebuild; `Renderer.sync` after a road tile on 256x256 is <= 16.67 ms p95 (target <= 5 ms); visual parity test passes |
| D2 | Cache live stops/hubs per version and remove per-tick allocations (QA-026 P3/P4, FLT-028 P16) | fleet / M / no | `src/sim/fleet/liveTick.ts`, `src/sim/routes/hubs.ts`, `src/sim/core/tick.ts`, `src/sim/cargo/runtime.ts`, `tests/sim/fleet/`, `tests/fleet/` | Q13 | Headless 300-truck real-route 1-year run on 256x256 reports p95 <= 1.0 ms, max <= 4 ms on the reference machine; stop set/hub cache invalidates on structure change; no save shape change |
| D3 | Mixed-fleet 300-vehicle benchmark on 256x256 with graph-version bump (QA-026 P1) | qa / M / no | `scripts/perf-mixed.ts` (new), `tests/perf/QA-026-mixed.test.ts` (new) | D2, L22, L23 | Prints p50/p95/max per transport and total; 300 mixed vehicles p95 tick <= 4 ms; replan burst after version bump measured; synthetic budget logic tested, no wall-clock gate in `bun run check` |
| D4 | Full-scene draw-call and triangle budget check; instance where needed (QA-026 P6, VIS-029 V10/V13) | visuals+qa / M / yes | `tests/render/VIS-030.test.ts` (new), `src/render/core/rendererBudget.ts`, `src/render/models/` or `layers/` if over budget | — | Real full-scene count (terrain, towns, industries, forests, structures, all vehicle layers) with 300 mixed vehicles on 256x256 is <= 180 draw calls, <= 260k triangles, <= 160 geometries, <= 80 textures |
| D5 | Real-browser GPU frame-time probe (manual release check) (QA-026 P7, QA-027 QA-C/QA-G) | qa / M / yes (CI if added) | `scripts/perf-browser.ts` (new), `tests/browser/liveSmoke.test.ts` (new), `tests/scripts/` structural test, `.github/workflows/ci.yml` (optional job) | D3, D4 | Script loads dev/preview build, starts 256x256 + 300 vehicles, prints `getPerformanceReport()`, draw calls, renderer string, p95 frame time and jank; exits non-zero when p95 > 16.67 ms; documented as manual, not in `bun run check` |
| D6 | Save/autosave cost, quota headroom and slot metadata (QA-026 P8, FND-032 S-06/S-07) | ui+qa / S–M / yes | `src/ui/panels/saveUi.ts`, `src/ui/panels/menu.ts`, `tests/ui/UI-013.test.ts`, `tests/ui/UI-010.test.ts` | Q4 | Autosave write <= 10 ms for a 665 KB save on the reference machine; export refuses JSON over the import limit; slot metadata shows total vehicles and is recomputed from validated state; simulated quota failure is clean |
| D7 | Long-session memory and stability soak (QA-026 P9) | qa / M / no | `scripts/soak.ts` (new), `tests/perf/` structural test | D2, L13 | Headless 256x256, 300 vehicles, 10 game years: heap sampled every 1000 ticks with no monotonic growth beyond threshold; max tick documented; browser 1-hour soak recorded manually |
| D8 | Per-frame UI and sync cost breakdown; throttle overlays (QA-026 P10, VIS-029 V11) | ui+render / M / yes | `src/main.ts`, `src/ui/core/panels.ts`, `src/ui/core/hud.ts`, `src/render/core/perf.ts`, `src/render/renderer.ts`, `src/render/liveView.ts`, `tests/` | D1 | Dev-only report lists time per per-frame step; total UI work <= 2 ms p95 with fleet panel open; active overlays refresh at <= 10 Hz and not at all when mode is none |

### 7.2 Renderer readability and wiring (VIS-029, UI-036)

| # | Card (suggested title) | Lane / size / integ. | Write paths | Depends on | Acceptance |
|---|---|---|---|---|---|
| D9 | Mount VIS-001 terrain/road grade layers in the live Renderer (VIS-029 V1/VIS-030) | visuals / M / yes | `src/render/renderer.ts`, `tests/render/` | D1 | `Renderer` mounts `createTerrainLayer` and `createRoadLayer`, rebuilds on world reset, disposes cleanly; `pickTile` still works; live mount test asserts their groups |
| D10 | Mount WLD-005 terrain features and one-way arrows (VIS-029 V2/V4/VIS-031) | visuals / M / yes | `src/render/renderer.ts`, `src/render/models/road/oneway.ts`, `tests/render/` | D1 | A save with river, harvestable forest and one-way tiles shows their groups in the live renderer; rebuild and dispose clean up |
| D11 | Complete fleet selection, picking and labels; live Flow overlay (VIS-029 V5–V8/VIS-033/VIS-034) | visuals / M / yes | `src/render/fleetVehicles.ts`, `src/render/renderer.ts`, `src/render/layers/labels.ts`, `overlays.ts`, `src/render/liveView.ts`, `src/main.ts`, `tests/render/`, `tests/ui/` | L25 | Selecting any vehicle shows a marker (including legacy truck and instanced trucks); fleet truck picking works with 24+ trucks and no legacy truck; labels cover fleet vehicles, towns and mode stops under the cap; Flow mode draws live edges |
| D12 | Surface perf probe, guard camera height and add in-game debug readout (VIS-029 V9/V10/VIS-035, QA-026 P7) | visuals / S–M / yes | `src/render/cameraRig.ts`, `src/render/renderer.ts`, debug panel in `src/ui/panels/` + `src/main.ts`, `tests/render/`, `tests/ui/` | D4 | Free camera never dips below terrain at min pitch/distance on a hill; a debug toggle shows live fps, frame time, draw calls and budget state; budget breach logs once |

### 7.3 Architecture and code quality (FND-033)

| # | Card (suggested title) | Lane / size / integ. | Write paths | Depends on | Acceptance |
|---|---|---|---|---|---|
| D13 | Decide and document the UI/render seam model (FND-033 #3) | foundation / S / no | `docs/design/seam-decision.md` (new) | — | Decision recorded (keep Simulation pass-through vs narrow frozen view), with file list and follow-up cards; no code change |
| D14 | Error boundary and frame-loop extraction for `main.ts` (FND-033 #2, QA-027 QA-A) | foundation+qa / M / yes | `src/app/frameLoop.ts` (new), `src/main.ts`, `src/app/errorBoundary.ts`, `tests/app/frameLoop.test.ts` | Q10 | Frame stepping lives in a testable module driven by a fake clock (10 TPS, 40-step clamp, pause/speed/menu freeze, autosave/tutorial throttle); `main.ts` keeps one rAF; errors are isolated |
| D15 | Audit test-only and unreachable source files; wire or retire (FND-033 #5) | qa / S / no | `docs/design/unwired-files-audit.md` (new) | — | All 54 unreachable files classified (wire / delete / library) with reason and a follow-up card per batch; no orphan stays unclassified |
| D16 | Align hot/shared-file lists and mark legacy paths (FND-033 #13/#14) | foundation / S+M / no | `AGENTS.md`, `docs/agents/ownership.md`, `docs/GIT_WORKFLOW.md`, `.github/workflows/ci.yml`; then `src/main.ts`, `src/app/wiring/audio.ts`, `src/data/industries.ts`, `src/audio/positional.ts` + tests | D13 | One canonical hot/shared list in all four places with a matching check; kept legacy paths carry `@deprecated` + removal condition |
| D17 | Remove the `data → sim` map-picker cycle and the `audio → render` constant import; share one sim noise helper (FND-033 #8/#10/#11) | foundation / S each / no | `src/sim/maps/picker.ts`, `src/data/maps/picker.ts`, `src/ui/panels/mapPicker.ts`, `tests/world/mapPicker.test.ts`; `src/sim/world/geometry.ts`, `src/render/constants.ts`, `coords.ts`, `src/audio/positional.ts`; `src/sim/noise.ts`, `src/sim/terrain.ts`, `src/sim/world/generators.ts` | — | `src/data` imports no `src/sim`; audio imports no render module; terrain noise exists once; world/generator/audio tests pass |
| D18 | Registry/contract reality check: generator guard, empty module lists and hot-file facades (FND-033 F-03/F-06/F-14) | foundation / S–M / no | `scripts/gen-registries.ts`, `tests/contracts/gen-registries.test.ts`, `src/contracts/`, `docs/ARCHITECTURE.md` | D16 | Generator guard checks a real file; empty registry lists are documented as intentional or populated; contract docs match what is enforced |
| D19 | One route/stop order rule table and helper dedupe (FND-033 #9/#15, FND-033 F-07/F-13) | foundation / M / no | `src/sim/routes/orderRules.ts` (new), `src/sim/routes/draftEdits.ts`, `plans.ts`, `src/ui/core/widgets.ts`, `src/sim/fleet/liveFleet.ts`, shared clamp module, `tests/sim/routes/` | — | Single rule source used by both callers; one money formatter and one clamp helper; output unchanged |
| D20 | Real-browser smoke test and real-DOM harness for the live UI (QA-027 QA-C/QA-D) | qa+ui / M / yes | `tests/browser/liveSmoke.test.ts` (new), `tests/helpers/dom.ts` (new), selected `tests/ui/*`, `.github/workflows/ci.yml` | — | Smoke test loads the app, clicks New game, builds a road tile, uses the keyboard tile cursor, saves and reloads with no console errors; top UI tests dispatch real DOM events; skipped cleanly when no browser binary exists |
| D21 | Audio wiring seam cleanup, real-time day cycle, lighter ambience and browser audio check (AUD-034 F5–F8/F10/F11, AUD-039/AUD-040) | audio / M / maybe | `src/audio/ambienceCues.ts`, `ambience.ts`, `installAudio.ts`, `src/app/wiring/audio.ts`, `src/audio/coverage.ts`, `tests/audio/` | Q11 | Single rAF loop, no method patching; ambience phases change over minutes at 1x; one ambience read per update (throttled); coverage notes match live UI; browser smoke starts audio on first gesture |

## 8. Risk register (cross-report)

| Risk | Severity | Evidence | Mitigation card |
|---|---|---|---|
| Full `bun run check` red on `main` (AUD-031 order-dependent mock leak) blocks every card's acceptance | High (process) | QA-027 §5, QA-028 §5 item 8, QA-026 checks | N0 |
| Save corruption or uncaught throw from fractional tile coordinates | High | QA-030 F1–F3 | Q1, Q2 |
| 256x256 games cannot be saved/loaded/slotted/autosaved/exported once the map picker is live | High (release) | FND-032 S-01 | Q4, L10 |
| Unlock loop dead live: 66 of 77 vehicle types never unlock; tutorial step sticks | High (first session) | QA-029 F1, F10 | L1, L4 (data fix) |
| Free-money loop: any stop accepts any cargo; same-stop load/sell pays | High (economy) | FLT-028 F2–F4, CRG-024 5.1 | Q13, L5, L6 |
| Two production paths and invisible recipe/consumer stock; multi-input chains cannot run live | High (economy) | CRG-024 5.1 | L4, L6 |
| Hub cargo and trip history reset on load; refit capacity stale | High (data loss) | FLT-028 F1/F14 | L16, L20 |
| One road tile hilts 256x256 by 215–287 ms | High (UX/perf) | QA-026 §2, VIS-029 V3 | D1 |
| GPU frame rate, full-scene draw calls and 300 mixed vehicles unmeasured | Medium (release proof) | QA-026 §3/4, QA-029 §7 | D3, D4, D5 |
| Stage 3 (rivals, scenarios, contracts, cycles, town growth) invisible in play while gate claims PASS | High (release) | RIV-011, CRG-024, QA-029 F5/F9 | L8, L9, L13–L15 |
| "Tests green, feature unreachable" (54 unreachable files, synthetic harnesses, source-text tests) | High (trust) | FND-033 F-01/F-02, QA-027 §4, UI-036 W1 | Q9, D5, D15, D20 |
| `src/main.ts` 1832-line monolith with no error boundary; one throw stops the game | High | FND-033 F-04/F-05 | Q10, D14 |
| Negative money with no depot/income is a permanent softlock | Medium–High | QA-030 F4 | Q8 |
| Trains can enter the same block; truck paths ignore hill power; duplicated pathfinders drift | Medium–High | RD-025 risks 1–4, FLT-028 F11/F12/F13 | L22–L24 |
| Save migration chain mis-stamps the next save version; one more bump exceeds the loop guard | Medium (maintainability) | FND-032 S-02 | Q3 |
| Rivals get free infrastructure and interest-free debt; provisional boat/plane types | Medium (fairness) | RIV-011 W2–W4 | L13, L14 |
| Balance: long-haul modes out-earn trucks 3–28×; 5 of 8 chains outside the 5–15 min payback window; harness uses reference types | Medium (design) | CRG-024 5.3 | Follow-up balance card (CRG-024 #8/#12), after L4–L7 |
| Release docs and gate reports describe an older build; human playtests not recorded | Medium (release) | QA-028 §3/§5 | Section 9 cards, Section 10 steps |
| Audio: save/load cues dead; fleet and engines unheard; three rAF loops and a method patch | Medium | AUD-034 F1–F3, F7 | Q11, L2, L3, D21 |

## 9. Stale docs to fix

All are docs-only S cards unless noted. They can run in parallel with code work but must finish before sign-off.

| Doc | What is stale | Suggested write path | Source report |
|---|---|---|---|
| `docs/gates/final.md`, `docs/release-notes.md` | Say 5 P1 open, 242 cards accepted, 1720 tests, 2026-12-18 build; P1/P2 now fixed; board/test counts wrong; cargo/industry counts (12/18 vs 19/24) | same files | QA-028 #1/#8 |
| `docs/ARCHITECTURE.md` | Section 1 baseline, save v8/v9 wording and v5→v8 chain, old 8-chat/32-agent roster, panel layout, generated registries presented as live | `docs/ARCHITECTURE.md` | QA-028 #2, FND-033, FND-032 S-08 |
| `docs/ROADMAP.md` | Sections 8–9 board snapshot and save version; stage plan itself is current | `docs/ROADMAP.md` | QA-028 #3 |
| `docs/handoff.md` | Priority list shows closed P1s; card-flow step order (`commit-card` then `card:submit`); legacy slot names | `docs/handoff.md` | QA-028 #4 |
| `docs/release-checklist.md`, `docs/qa/browser-matrix.md` | `:has()` Firefox item and keyboard tile cursor open; old test counts | same files | QA-028 #5 |
| `docs/qa/bug-bash.md`, `docs/agents/missions.md`, `docs/gates/stage-2.md` | Bug bash has no resolution column; missions lists old release blockers; VIS-021 line wrong | same files | QA-028 #6 |
| `docs/PLAYTEST.md`, `docs/gates/stage-*.md` | Human playtest results and gate decisions pending; Stage 1 duration mismatch | same files | QA-028 #7, QA-029 §8 |
| `docs/GAME_DESIGN.md` | Passenger-van / passenger-transport decision pending (recommend defer past Stage 4) | `docs/GAME_DESIGN.md` | QA-028 #10 |
| `docs/qa/accessibility.md` | No sound-control check row; reads as fully closed | `docs/qa/accessibility.md` | AUD-034 F10 |
| Code comments and test names | `src/audio/coverage.ts` says no sell UI and new game is silent; `src/render/layers/labels.ts` says "renderer can wire this module later"; `src/sim/save/validate.ts` says current v8; test names in `tests/save` say v9/v11/v12 while asserting v14 | same files (small code-adjacent cleanups with the owning card) | AUD-034 F3, VIS-029 V8, FND-032 S-08 |
| `docs/design/analysis-*.md` | These 14 reports are a point-in-time snapshot at `123f128`; after the fixes land, mark them historical or link them from the next step plan | — | QA-031 |

## 10. What must happen before release sign-off

1. **N0 is merged and `bun run check` is green on `main`** (twice in a row, no flakes).
2. **Save integrity is proven live:** Q1–Q7 landed; 256x256 round-trips through save/load, slots, autosave, export and import; migrations stamp target versions; invalid money/seed/loans/livery rejected; corrupt legacy keys fall back safely; negative-money path has a defined outcome (Q8).
3. **The first-session loop works live:** L1, L2, L4–L7 landed; a live `Simulation.tick` test (and one browser/headless live-loop run) shows build → buy → drive → deliver → income → unlock → new vehicle. All four modes can supply and deliver cargo; no any-stop or same-stop free-money loop; one production path.
4. **The new-game door and Stage 2–3 scope are visibly live or explicitly deferred in writing:** map size/seed picker with saving (L10), finance/ledger and fleet alerts panels (L11), minimal Stage 2/3 systems (L8, L9, L13–L15) or an owner-approved updated scope in `docs/GAME_DESIGN.md` / `ROADMAP.md`.
5. **Fleet correctness and mode rules meet the design:** L17–L25 landed for the rules the release claims (block occupancy, queues, hill power, airport size, maintenance), or the deviations are documented as known limits in the release notes.
6. **Performance is measured on the release build:** D1 removes the road-edit hitch; D3 reports 300 mixed vehicles on 256x256; D4 shows full-scene draw calls/triangles within budget; D5 records real-browser GPU p95 frame time and jank; D6/D7 record save cost and soak memory; results go in the release checklist.
7. **Live-wiring trust is restored:** Q9 and D15 landed; every accepted module is wired or marked not implemented; `tests/browser/liveSmoke.test.ts` (D20) passes in a real browser or is recorded as a manual check with screenshots.
8. **Human playtests recorded:** Stage 0–4 checklists from `docs/PLAYTEST.md` / QA-029 §8 filled in `docs/gates/stage-N.md` with time to first route, second truck, first unlock, stuck trucks, cash traps, frame rate; no open P0/P1; reviewer audit recorded.
9. **Docs refreshed:** Section 9 cards landed; `bun scripts/release-check.ts` and `bun run check` run on final `main` and the gate report updated.
10. **Owner decisions recorded:** passenger-van/passenger transport; whether terraform/build-tool modules (`buildTools`, `roadTools`) are mounted or retired; seam model decision (D13); balance target for chain and long-haul payback.

## 11. Recommended first batch (cards to create now)

1. **N0** Fix AUD-016 → AUD-031 mock-module leak (qa/audio, S) — unblocks the gate.
2. **Q1** Reject non-integer tile coordinates (foundation, S).
3. **Q2** Guard fleet sync against invalid truck transitions (foundation, S, integration).
4. **Q3** Pin migration target versions (foundation, M, integration).
5. **Q4** Validate both map sizes in every save path (foundation, M, integration).
6. **Q5** Harden v14 validation and delete stale validator (foundation, S).
7. **Q9** Sim purity + live-wiring guard tests (qa, S).
8. **Q13** Stop same-stop pay loop and use path length (fleet, S).
9. **Q10** Live-loop error boundary in `main.ts` (foundation, S–M, integration).
10. **L1** Wire live unlock sync and ledger the legacy delivery (fleet, M, integration).
11. **L4** One production path (cargo, M–L, integration).
12. **D1** Stop full terrain rebuild on road edits (visuals, M, integration).

Suggested waves after the first batch:
- **Wave 1 (live economy):** Q8, L2, L3, L5, L6, L7, L8, L9, L16.
- **Wave 2 (visible game):** L10, L11, L12, L13, L14, L15, L17–L21.
- **Wave 3 (mode depth and scale):** L22–L25, Q14, D2–D8, D9–D12.
- **Wave 4 (architecture, docs, proof):** D13–D21, Section 9 docs, Section 10 sign-off steps including human playtests.

Dependencies that must not be reversed: Q3 → Q4 → rename/remove `mapSize` wrappers; Q4 → L10 (new-game map picker able to save); L4 → L6/L8; L5 → L7/L8; Q13 → L5; Q3 + L5 → L16 (save v15); L9 → L10 (difficulty/scenario start) and L9 → L11 (finance panel data); L22/L23 → L25; D1 → D9/D10 (layer mount on incremental rebuild); D2/L22/L23 → D3; D3/D4 → D5.

## 12. Coverage of the source reports

- All 14 reports are represented in Sections 4–7; their long-tail proposals (for example render VIS-035, UI-043..UI-046, RIV-018, FND-033 helper cleanup, CRG-024 balance harness rework, audio AUD-035..AUD-040) map to the cards above or to small follow-ups after the named dependencies land.
- Every recommended card above names its lane, size, write paths, dependencies and acceptance checks; quick wins (Section 5) are separated from larger bets (Sections 6–7).
- No source files were changed by this card; only `docs/design/analysis-next-steps.md` is added.
