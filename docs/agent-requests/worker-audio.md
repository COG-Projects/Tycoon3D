# Card requests — worker-audio

Requests from Agent 3 Sound (`worker-audio`) for the user to review after the existing cards are done.

## 2026-12-18 15:47 UTC — Wire VIS-006 industry and VIS-007 town state overlays into the live renderer
- Type: follow-up
- Found while: VIS-006 and VIS-007 (accepted)
- Evidence: `src/render/models/industry/states.ts` (`mountIndustryStateVisual`, `updateIndustryStateVisual`, `readIndustryVisualStates`) and `src/render/models/town/states.ts` (`TownStateLayer`, `createTownStateMarker`, `updateTownStateMarker`) are not imported anywhere in `src/` (code search for the module paths and exported names finds 0 matches outside their tests). `src/render/renderer.ts` still creates industries with `createIndustryMesh(...)` and towns with `createTownMesh(...)` only. Neither card had `integration: true`, so `renderer.ts` and `main.ts` were outside their write paths.
- Why it matters: in live play, players do not yet see industry stock gauges or CRG-006 event markers (expanded, shrunk, closed, new recipes), nor town growth, density and demand markers. Towns also still rebuild from scratch through the existing `createTownMesh` path instead of adding new buildings through `TownStateLayer`.
- Suggested scope and write paths: an integration card that owns `src/render/renderer.ts` (and its test file): mount one industry state overlay per industry in `rebuildStructures` / sync and update it from `sim.state.industries` + optional CRG-006 event data; replace town drawing with `TownStateLayer.sync(sim.state)` so growth adds only new building batches; mount company/town markers above the center tile. No changes are needed in the accepted state modules.
- Blocking a current card: no

## 2026-12-18 15:56 UTC — Wire VIS-012 bridge and tunnel meshes into the live renderer
- Type: follow-up
- Found while: VIS-012 (accepted)
- Evidence: `src/render/models/road/bridgeTunnelMeshes.ts` (`createBridgeTunnelMeshes`, `BridgeTunnelMeshLayer`) is not imported anywhere in `src/` outside its tests (code search for `BridgeTunnelMeshLayer`, `createBridgeRoadMeshes` and `createTunnelRoadMeshes` returns 0 matches). `src/render/renderer.ts` draws roads with `createRoadsMesh(...)` only, so RD-003 bridges and RD-004 tunnels are invisible in live play.
- Why it matters: players cannot see bridges or tunnels on the map, including their portals, spans and direction arrows, and the mesh layer never updates as bridges/tunnels/roads change.
- Suggested scope and write paths: an integration card owning `src/render/renderer.ts`: create one `BridgeTunnelMeshLayer`, add its `group` to `worldGroup`, call `sync(sim.state)` during renderer sync, and dispose it on teardown; also drop the road-mesh draw calls from bridge/tunnel deck tiles if needed. Tests in `tests/render/VIS-012.test.ts` cover the layer itself.
- Blocking a current card: no

## 2026-12-18 16:35 UTC — Wire VIS-021 rail infrastructure and train models into the live renderer
- Type: follow-up
- Found while: VIS-021 (accepted)
- Evidence: `src/render/rail.ts` (`RailInfrastructureLayer`, `createRailInfrastructure`) and `src/render/models/train.ts` (`TrainLayer`, `createTrainModel`) are not imported outside their test (code search for `RailInfrastructureLayer` and `TrainLayer` finds 0 matches in `src/`). `src/render/renderer.ts` has no rail or train drawing, and `src/render/fleetVehicles.ts` still draws every non-truck fleet vehicle with `createFallbackVehicleModel`, including trains.
- Why it matters: in live play, rail tiles, bridges, tunnels, crossings, stations and depots are invisible, and trains use the generic fallback box instead of the parametric loco/wagon models, cargo fill, path-following wagons, wheel spin and sway.
- Suggested scope and write paths: an integration card owning `src/render/renderer.ts` (plus `src/render/fleetVehicles.ts` if trains should be skipped there): add one `RailInfrastructureLayer` and one `TrainLayer` to `worldGroup`, call `railLayer.sync(sim.state)` and `trainLayer.sync(sim.state, camera.position)` during sync, call `trainLayer.advance(dt)` each frame, and dispose both on teardown. Skip `transport === 'train'` vehicles in `FleetVehicleRenderer.sync` so each train has one model.
- Blocking a current card: no

## 2026-12-18 17:10 UTC — Wire VIS-023 airport and aircraft models into the live renderer
- Type: follow-up
- Found while: VIS-023 (accepted)
- Evidence: `src/render/airports.ts` (`AirportModelLayer`, `createAirportModels`) and `src/render/models/aircraft.ts` (`AircraftLayer`, `createAircraftModel`) are not imported outside their test (code search for `AirportModelLayer` and `AircraftLayer` finds 0 matches in `src/`). `src/render/renderer.ts` has no airport or aircraft drawing, and `src/render/fleetVehicles.ts` still draws planes with `createFallbackVehicleModel`.
- Why it matters: in live play, RD-020 airstrips, regional/international airports and hangars are invisible, and planes show the generic fallback box with no takeoff/cruise/landing animation, altitude, shadow or cargo fill.
- Suggested scope and write paths: an integration card owning `src/render/renderer.ts` (plus `src/render/fleetVehicles.ts` if planes should be skipped there): add one `AirportModelLayer` and one `AircraftLayer` to `worldGroup`, call `airportLayer.sync(sim.state)` and `aircraftLayer.sync(sim.state, camera.position)` during sync, call `aircraftLayer.advance(dt)` each frame, and dispose both on teardown. Skip `transport === 'plane'` vehicles in `FleetVehicleRenderer.sync` so each plane has one model.
- Blocking a current card: no
