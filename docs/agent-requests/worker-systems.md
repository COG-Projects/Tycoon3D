# Card requests — worker-systems

Requests from Agent 2 Systems (`worker-systems`) for the user to review after the existing cards are done.

## 2026-12-18 16:52 UTC — Wire rail, water and air build tools and dealership panels into main.ts
- Type: gap
- Found while: QA-011 bug bash (live wiring audit)
- Evidence: `RailBuildTool`/`createRailBuildTool` (`src/ui/tools/railBuild.ts`), `TrainDepotPanel`/`createTrainDepotPanel` (`src/ui/panels/trainDepot.ts`), `DockBuildTool` (`src/ui/tools/dockBuild.ts`), `ShipDealerPanel` (`src/ui/panels/shipDealer.ts`), `AirportBuildTool` (`src/ui/tools/airportBuild.ts`) and `AircraftDealerPanel` (`src/ui/panels/aircraftDealer.ts`) are referenced only in their own files and tests. `src/main.ts` imports none of them. The HUD tools still cover roads only; `BuyVehicleController` can buy a train, plane or boat only if a depot already exists, but live play has no way to place rail track/stations/depots, docks or airports/hangars.
- Why it matters: Stage 3 rail, water and air play is not reachable in the running app. Players cannot build the infrastructure that RD-016/RD-019/RD-020 and UI-016/UI-017/UI-018 provide, so trains, ships and planes cannot be used live.
- Suggested scope and write paths: an integration card owning `src/main.ts`, `src/ui/hud.ts` (or the toolbar), `index.html`/`src/style.css` for any new tool buttons, plus a wiring test: mount the rail/dock/airport build tools as HUD tools with ghost previews and commit through their action hosts, and open the train depot, ship dealer and aircraft dealer panels from the buy tool when the matching depot is picked. No changes needed in the accepted tool/panel modules themselves.
- Blocking a current card: no

## 2026-12-18 16:52 UTC — Live tick never advances refit jobs or reliability/service wear
- Type: bug
- Found while: QA-011 bug bash (live simulation audit)
- Evidence: `advanceRefits` (`src/sim/fleet/refit.ts:772`), `runReliabilityCheck` (`src/sim/fleet/service.ts:559`) and `applyVehicleWear` (`src/sim/fleet/service.ts:391`) have no callers in `src/` outside their own modules; `src/sim/core/tick.ts` only decrements running cost and moves vehicles. A refit started at a hangar/rail depot/boatyard/road depot (status `servicing`) never reaches its `readyTick` in live play, and condition never wears or triggers breakdown/delay checks and service alerts.
- Why it matters: the player pays for a refit that never completes, and vehicles stay at condition 1 with no breakdown or service loop in normal play. Refit and service are core Stage 2–3 fleet systems (FLT-010, UI-016, UI-017, UI-018).
- Suggested scope and write paths: a live fleet tick wiring card owning `src/sim/core/tick.ts` (or a new `src/sim/fleet/liveTick.ts`), `src/sim/simulation.ts` if needed, and a focused test in `tests/sim/fleet/`: call `advanceRefits`, wear/`runReliabilityCheck` and service alert updates each tick/day with deterministic results. Coordinate with the live fleet tick and movement-handler requests in `docs/agent-requests/worker-fleet.md`.
- Blocking a current card: no

## 2026-12-18 16:52 UTC — Wire VIS-022 dock and ship models into the live renderer
- Type: follow-up
- Found while: QA-011 bug bash (live renderer audit)
- Evidence: `src/render/docks.ts` (`DockLayer`/dock meshes) and `src/render/models/ship.ts` (`ShipLayer`, `createShipModel`) are imported only by their tests; `src/render/renderer.ts` has no dock or ship drawing, and `src/render/fleetVehicles.ts` draws boats with `createFallbackVehicleModel`. This matches the already logged renderer-wiring requests for VIS-006/007/012/021/023 in `docs/agent-requests/worker-audio.md` and VIS-011/014 in `docs/agent-requests/worker-graphics.md`.
- Why it matters: in live play, RD-019 docks and boatyards are invisible and ships show the generic fallback box instead of the parametric ship models with draft, wake and cargo fill.
- Suggested scope and write paths: an integration card owning `src/render/renderer.ts` (plus `src/render/fleetVehicles.ts` to skip boats): add the dock and ship layers to `worldGroup`, sync them from `sim.state` during renderer sync, advance ship animation each frame and dispose them on teardown.
- Blocking a current card: no
