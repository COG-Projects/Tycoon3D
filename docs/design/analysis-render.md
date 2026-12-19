# Renderer, camera and 3D readability analysis

- Card: `VIS-029` (agent-a1)
- Type: read-only analysis. No source files are changed.
- Base: `main` at `123f128`.
- Method: read `src/render/renderer.ts`, `src/render/liveView.ts`, `src/render/cameraRig.ts`, `src/render/core/*`, `src/render/layers/*`, `src/render/fleetVehicles.ts`, `src/render/models/*`, `src/main.ts` render/pick/camera paths and the render tests; checked importers of every render module in `src/`; ran `bun test tests/render` and `bun run check`.

## 1. What exists

`src/render/` has 39 TypeScript files (about 16,100 lines) and 29 test files under `tests/render/`.

| Area | Modules | Live status |
|---|---|---|
| Terrain, water, forest, highlands | `terrain.ts`, `waterEffects.ts`, `forest.ts`, `highlands.ts`, `flatMask.ts` | Wired in `Renderer.rebuildTerrain` (`renderer.ts:307-367`). |
| Grade terrain and road layers (VIS-001) | `layers/terrainLayer.ts`, `layers/roadLayer.ts` | **Not wired.** No importer in `src/`; only `tests/render/VIS-001.test.ts` uses them. |
| Terrain features (WLD-005) | `layers/terrainFeatures.ts` | **Not wired.** No importer in `src/`; only `tests/world/features.test.ts`. |
| One-way arrows (RD-005) | `models/road/oneway.ts` | **Not wired.** No importer in `src/`; no render test. |
| Roads, bridges and tunnels | `roads.ts`, `models/road/bridgeTunnelMeshes.ts` | Wired (`renderer.ts` syncs `bridgeTunnelLayer` each frame). |
| Depots, stops, terminals | `structures.ts`, `models/structures/depotTerminal.ts` | Wired (`depotTerminalLayer.sync`). |
| Rail, trains | `rail.ts`, `models/train.ts` | Wired (`railInfrastructureLayer.sync`, `trainLayer.sync/advance`; 4 LOD steps with hide distance). |
| Docks, ships | `docks.ts`, `models/ship.ts` | Wired (`dockRenderer.sync`, `shipRenderer.sync` with camera and time; high/low detail). |
| Airports, aircraft | `airports.ts`, `models/aircraft.ts` | Wired (`airportModelLayer.sync`, `aircraftLayer.sync/advance`; 4 LOD steps). |
| Industry, towns | `industryModels.ts`, `models/industry/states.ts`, `towns.ts`, `models/town/states.ts` | Wired (`createIndustryMesh` + overlays, `townStateLayer.sync` with per-town incremental updates). |
| Trucks (legacy and fleet) | `truck.ts`, `fleetVehicles.ts`, `core/instancing.ts`, `core/lod.ts` | Wired. Legacy truck has its own mesh; fleet trucks use full models under 24 trucks and `InstancedFleetRenderer` at 24 or more. |
| Overlays | `layers/overlays.ts`, `liveView.ts` | Wired. Route and catchment draw; flow overlay is empty live (see V5). |
| Labels | `layers/labels.ts` | Wired from `main.ts` (`createLabelOverlay`, updated each frame). |
| Particles, rural props | `particles.ts`, `ruralProps.ts` | Wired in `WorldEffects`. |
| Camera | `cameraRig.ts`, `core/cameraFollow.ts`, `liveView.ts` | Wired. Orbit, pan, zoom, isometric, top-down, follow, keyboard camera input. |
| Performance | `core/perf.ts`, `core/rendererBudget.ts` | Probe attached in the `Renderer` constructor; report APIs exist but have no live caller outside the renderer. |

The live loop (`src/main.ts:1799-1825`) calls `liveView.update(dt, keys)`, steps the sim, then `renderer.sync(sim)`, `renderer.render()`, `labelOverlay.update(...)`. `Renderer.sync` (`renderer.ts:607-747`) syncs all accepted layers, industry overlays, instanced trucks and fleet vehicles every frame.

`Renderer` is mounted in tests with a stub WebGL renderer (`tests/render/VIS-027.test.ts:226`) and synced through live state, so the main wiring is covered better than the older P1-05 note in `docs/qa/bug-bash.md` says. That note is stale for bridges, rail, trains, airports, aircraft, docks, ships, depots, towns, industry overlays and the perf probe. It is still true for the modules in V1, V2 and V4.

## 2. Findings, ranked by impact

### V1 (High): VIS-001 terrain and road grade layers are accepted but never drawn live

`src/render/layers/terrainLayer.ts` draws pad curbs (cream edge, blue uphill, amber downhill) and contour lines on height edges. `src/render/layers/roadLayer.ts` draws grade-aware road decks, center markings, edge strips, retaining skirts and piers. Both files have zero importers in `src/`; only `tests/render/VIS-001.test.ts` calls `createTerrainLayer` and `createRoadLayer`.

The live renderer instead uses the older `createTerrainMesh` from `terrain.ts` (`renderer.ts:42-50`, `307-367`) and `createRoadsMesh` from `roads.ts` (`renderer.ts:39`, `625-632`). Result: ramps and road height steps read as flat plates, and the uphill/downhill color cues, contours, skirts and piers the VIS-001 card was accepted for are not in the game.

### V2 (High): WLD-005 river channels and harvestable forests are not drawn live

`src/render/layers/terrainFeatures.ts` builds river quads and harvestable tree clusters from `TerrainFeatures` (river tiles, forest tiles, harvestable tiles, logs). It has no importer in `src/`; only `tests/world/features.test.ts` uses it.

The live renderer builds `createForestMesh(terrainSurface, seed)` (`renderer.ts:343`) and a terrain detail mesh, and never reads `state.features` or draws rivers. Players cannot see the harvestable forest state or river channels that the world features card added.

### V3 (High): Every road tile edit rebuilds the whole world visuals

`Renderer.sync` treats a change in `structureVersion` **or** `graphVersion` as a structures change (`renderer.ts:608-612`). A road build or remove bumps `roadVersion` and calls `handleGraphChange(ctx)` (`src/sim/core/systems.ts:520-533`), which bumps `graphVersion` (`systems.ts:414`). So on every road placement:

1. `rebuildStructures(sim)` runs (`renderer.ts:391-424`): clears and recreates every industry mesh and industry state overlay for the whole map.
2. `rebuildTerrain(sim)` runs (`renderer.ts:307-367`): recreates the terrain surface and mesh, terrain details, forest mesh, highland mesh, water effects mesh, the tile grid, and rebuilds the particle mesh and all rural props (`WorldEffects.rebuild`, `renderer.ts:94-107`).

Road building is a core, frequent action, including drag and line build. Rebuilding terrain, forest, towns' props, particles and every factory on each edit will cause frame hitches, especially on 128x128 and 256x256 maps. No test checks sync cost or rebuild count; `tests/render/VIS-027.test.ts` only checks layer contents after sync.

### V4 (Medium-High): One-way road arrows are never rendered

`src/render/models/road/oneway.ts` draws amber arrows for `state.oneWay` tile rules and edge marks (RD-005). No importer in `src/`, and no render test. One-way rules exist in the sim and are tested in `tests/sim/roads/oneway.test.ts`, but the player gets no map marker for them.

### V5 (Medium-High): The Flow overlay mode draws nothing in the live game

`LiveViewController.update` calls `this.renderer.refreshOverlays(this.sim)` every frame (`liveView.ts:249`), and `setOverlayMode` does the same (`liveView.ts:108`), with no `flow` argument. In `layers/overlays.ts`, `readFlowEdges(flow)` returns `[]` when `flow` is undefined (`overlays.ts:295-318`), so `collectFlowLines` is always empty (`overlays.ts:423-461`). No code in `src/main.ts` passes a `FlowTracker` or `FlowOverlayInput` to the renderer.

The overlay cycle shows None, Routes, Flow, Catchment and All, but the Flow step shows nothing. Routes and catchment do draw.

### V6 (Medium): No selection marker for the legacy truck, or for trucks in instanced mode

`FleetVehicleRenderer.updateSelection` shows the ring and beacon only when the selected ID has an entry in its own map (`fleetVehicles.ts:598-607`). It has no entry for:

- the legacy single truck mirror, which the fleet renderer always skips (`fleetVehicles.ts:488-489`, `renderer.ts:662-664`); the legacy truck mesh only has an `alert` marker (`renderer.ts:741-742`), no selection ring or beacon;
- any truck when 24 or more trucks are active, because `sync` then skips every truck (`skipTrucks`, `fleetVehicles.ts:490`, `renderer.ts:745`).

So the ring and beacon only show for non-truck vehicles and for truck-fleet entries under the instancing threshold. A selected fleet truck at large fleet size has no highlight.

### V7 (Medium): Vehicle picking breaks or drifts in instanced truck mode

`pickVehicleAt` (`src/main.ts:994-1024`) projects each fleet mesh to the screen. When there is no mesh object, it falls back to `tileCenter` at a hard-coded `y = 0.6`, and only if `sim.state.truck` exists:

- In instanced mode, fleet trucks have no mesh object in `FleetVehicleRenderer`, so all trucks use the fallback.
- If the legacy truck was removed (`state.truck` is null), every fleet truck is skipped (`continue`) and cannot be clicked at all.
- On hills or high ground, `y = 0.6` does not match the real truck height (`LEVEL_HEIGHT = 0.45` times height up to 6, so up to 2.7), so the projected click point drifts.

### V8 (Medium): Labels cover only three kinds, so the multi-mode fleet has no nameplates

`collectLabelItems` (`src/render/layers/labels.ts:205-275`) creates labels only for the legacy single truck (`truck`), legacy truck stops (`state.stations`) and industries. There are no labels for:

- trains, ships, planes and additional fleet trucks;
- towns;
- rail stations, docks and airports.

The layer comment at `labels.ts:20` ("The renderer can wire this module later") is also stale; `main.ts` already wires it. In a late-game fleet, the map shows many moving vehicles with no names, while the legacy truck keeps its nameplate.

### V9 (Medium): Free orbit camera can clip into highland terrain

`CameraRig.setTarget(x, z)` never changes `target.y`, which stays 0 (`cameraRig.ts:34-38`), and `apply()` puts the camera at `target.y + sin(pitch) * distance` (`cameraRig.ts:124-131`). With `MIN_PITCH = 0.25`, `MIN_DISTANCE = 6` (`cameraRig.ts:3-5`), the lowest camera height is about `sin(0.25) * 6 = 1.48`. Land height can reach `maxLandHeight = 6` (`src/data/settings.ts:27`) times `LEVEL_HEIGHT = 0.45` (`constants.ts:2`), which is 2.7 world units. There is no terrain collision or ground-height follow for the free camera, so a low-angle, zoomed-in view on hills can put the camera inside terrain.

Follow mode is fine: `cameraFollow.ts` builds the target at ground height plus `lookHeight` (`cameraFollow.ts:160-183`). Top-down is safe because the camera is high above the target.

### V10 (Low-Medium): The performance probe records data that nothing reads in the game

`Renderer` attaches `attachRendererPerf` in the constructor (`renderer.ts:228`), calls `perfProbe.recordFrame` in `render()` and exposes `getPerformanceReport`, `getFrameTimeMs`, `getDrawCallCount`, `getBudgetReport` and `getInstancedTruckStats` (`renderer.ts:756-782`). No file under `src/` calls them; only `tests/render/VIS-027.test.ts` does. There is no FPS, draw-call or budget readout shown to the player, no console log on budget breach and no automatic quality fallback (for example reducing pixel ratio or instancing threshold) when the budget report is bad.

### V11 (Low-Medium): Active overlays recompute their whole data set every frame

`liveView.update` calls `renderer.refreshOverlays(sim)` every frame (`liveView.ts:249`). When an overlay is visible, `NetworkOverlayLayer.update` runs `collectNetworkOverlays` and `networkOverlaySignature` every frame (`overlays.ts:971-983`). That includes route line collection, catchment computation (per stop, using `computeCatchment`) and a full signature pass. Meshes rebuild only when the signature changes, so the cost is CPU only, but it repeats for every frame while any overlay is on. Throttling to a few times per second is enough for overlays.

### V12 (Low): Frame time uses `performance.now()` inside sync and render

`renderer.render()` calls `performance.now()` for water effects and for `perfProbe.recordFrame` (`renderer.ts:749-754`), while the main loop already passes `now` to `frame(now)`. `renderer.sync` defaults `timeSeconds` to `performance.now() / 1000` (`renderer.ts:607`). This works, but animation stepping and perf numbers use a different clock source from the frame loop, which can blur frame-time reporting.

### V13 (Low): Test coverage is module-level for the unwired layers

- `tests/render/VIS-001.test.ts`, `tests/world/features.test.ts` pass because they build their layers directly in a Node test; nothing checks that `Renderer` mounts them. That is why V1, V2 and V4 passed review.
- `tests/render/VIS-026.test.ts` tests overlays and the live view with a fake renderer (`refreshOverlays(sim)` is checked to return null when mode is none); it does not check that Flow mode gets live flow data.
- No browser test checks rendered output, and screenshots are not part of the suite.

## 3. What is weak or risky

- The renderer is now broad and busy: one `sync` call drives terrain, roads, nine structure/mode layers, two vehicle renderers, particles, props, overlays and industry overlays. There is no single owner of "what changed" besides version counters, and `graphVersion` is overloaded between pathfinding and visuals (V3).
- Accepted layers that are not mounted (VIS-001 terrain/road, WLD-005 features, RD-005 one-way) give the game a worse look than the cards describe.
- Fleet readability at scale is partial: labels only cover the legacy truck and truck stops (V8), selection rings miss trucks in instanced mode (V6), and truck picking has a fragile fallback (V7).
- The perf probe proves the numbers exist in tests but gives designers and players no way to see them (V10).

## 4. Best next steps, as card-sized proposals

No cards were created. IDs are next free IDs in the visuals lane.

1. **VIS-030 — Mount the VIS-001 terrain and road layers in the live Renderer**
   - Replace the `createTerrainMesh` and `createRoadsMesh` calls in `Renderer` with `createTerrainLayer` and `createRoadLayer`, or mount the layers on top and dispose the old meshes. Keep `pickTile` working on the terrain mesh.
   - Files: `src/render/renderer.ts` (hot file, integration), tests in `tests/render/`.
   - Acceptance: `Renderer` mounts both layers, rebuilds them on world reset, disposes them in `dispose()`, and a live mount test asserts their groups exist; update P1-05 wording.

2. **VIS-031 — Mount the WLD-005 terrain features layer and one-way arrows**
   - Draw `state.features` river and harvestable forest tiles with `createTerrainFeaturesLayer`, and draw `state.oneWay` arrows with the one-way model. Add them to the world rebuild and dispose paths.
   - Files: `src/render/renderer.ts` (integration), optional `src/render/models/road/oneway.ts` export hook, tests.
   - Acceptance: a save with river, forest and one-way tiles shows their groups in the live renderer; rebuild and dispose clean up.

3. **VIS-032 — Stop full terrain and industry rebuilds on road and graph changes**
   - Split visual changes from `graphVersion`. Rebuild the road mesh only on `roadVersion`; rebuild structures only when depots, stations, industries or towns actually change; skip `rebuildTerrain` unless heights, pads or flat mask change. Add a sync counter or probe to test it.
   - Files: `src/render/renderer.ts` (integration), `src/sim/core/systems.ts` (or a small version split, integration), tests.
   - Acceptance: one road tile build causes zero terrain rebuilds, zero industry mesh rebuilds and at most one road mesh rebuild; a frame-time probe stays flat on a 256x256 map.

4. **VIS-033 — Give Flow mode live flow data**
   - Pass a live flow source into `refreshOverlays`, for example a per-frame `FlowTracker` snapshot from the sim or the flow module, and throttle overlay refresh.
   - Files: `src/render/liveView.ts`, `src/render/layers/overlays.ts`, `src/main.ts` (integration), tests.
   - Acceptance: Flow mode draws edges with live trip counts; no flow work is done when mode is None.

5. **VIS-034 — Complete fleet selection, picking and labels**
   - Show the selection ring and beacon for the legacy truck and for trucks in instanced mode (for example a marker attached to the selected vehicle position independent of the mesh map). Pick fleet trucks from real world positions instead of `y = 0.6` and without requiring `state.truck`. Add labels for fleet vehicles, towns, rail stations, docks and airports under the existing declutter cap.
   - Files: `src/render/fleetVehicles.ts`, `src/render/renderer.ts` (integration), `src/render/layers/labels.ts`, `src/main.ts` (integration), tests.
   - Acceptance: selecting any vehicle type shows a marker; clicking any fleet truck works with 24+ trucks and no legacy truck; new label kinds obey priority and cap.

6. **VIS-035 — Surface the perf probe and guard camera height**
   - Show FPS, frame time and draw calls in a debug toggle, and log or act on a budget breach. Clamp the free-orbit camera above the terrain height under the camera target or along the view ray.
   - Files: `src/render/cameraRig.ts`, `src/render/renderer.ts` (integration), a small UI/debug panel, tests.
   - Acceptance: camera never goes below terrain at min pitch and min distance on a hill; a debug toggle shows live perf numbers.

## 5. Positive findings to keep

- P1-05 is mostly fixed: `Renderer` mounts and syncs bridges/tunnels, rail, trains, airports, aircraft, docks, ships, depots, towns, industry overlays, instanced trucks, fleet vehicles, particles, rural props, water effects, overlays and the perf probe (`renderer.ts:141-170`, `235-262`, `717-745`).
- Trains and aircraft have 4-step LOD with hide distances, ships have high/low detail, and trucks switch to instancing at 24 vehicles (`core/lod.ts`, `models/train.ts:30-77`, `models/aircraft.ts:27-119`, `renderer.ts:66`).
- `tests/render/VIS-027.test.ts` mounts a real `Renderer` with a stub WebGL renderer and checks layer contents, dispose and rebuild paths; `bun test tests/render` passes.
- Town visuals update per town without rebuilding the whole world (`models/town/states.ts:629-707`), which is the pattern V3 should follow for roads and industries.
