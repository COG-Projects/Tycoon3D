# Performance and scale analysis (QA-026)

- **Card:** QA-026 — Analyze performance and scale
- **Agent:** `agent-b1`
- **Date:** 2026-12-19
- **Scope:** performance and scale of the simulation tick, render CPU path, GPU frame rate, 300 mixed vehicles, 256x256 maps, memory and hot loops. No source files changed; this report is the only change.

## Method and measurement setup

All numbers below are **measured** on this machine with the repository scripts plus a temporary read-only probe script (deleted after use; it only imported existing modules and wrote nothing into the repo):

| Item | Value |
|---|---|
| CPU | AMD Ryzen 5 3600 6-Core Processor (12 logical cores) |
| RAM | 16310 MB |
| OS / arch | win32 / x64 |
| Runtime | Bun 1.4.2 |
| Build state | `main`-based card branch `card/QA-026-agent-b1` (fresh `origin/main`) |

Commands used:

- `bun scripts/benchmark.ts` — 300 trucks, 256x256, 120 sim ticks, 60 render-sync frames, stub WebGL.
- `bun scripts/perf.ts` — 50 / 150 / 300 trucks, 300 sim ticks, 30 render frames, stub WebGL.
- `bun scripts/headless.ts --seed 1 --years <y> --trucks <n>` — real producer→buyer road route, 0 / 1 / 300 trucks.
- Temporary probe script (same APIs as `scripts/perf.ts` / `scripts/benchmark.ts` + `src/sim/world/mapSize.ts`, `src/render/terrain.ts`, `src/render/forest.ts`, `src/render/highlands.ts`, `src/render/waterEffects.ts`, `src/render/ruralProps.ts`) for world generation, 256x256 sim tick, save JSON, renderer rebuild and road-change sync. The probe used a stub WebGL object like the repo harnesses.

Labels used in findings: **[M]** = measured on this machine; **[U]** = unmeasured assumption or not covered by any current harness.

## Summary table

| Area | Budget / target | Measured result | Verdict |
|---|---|---|---|
| Sim tick, 300 trucks on 256x256 (`scripts/benchmark.ts`) | p95 <= 4 ms | p50 0.168 ms, p95 0.629 ms, mean 0.306 ms, max 3.740 ms (n=120) | PASS [M] |
| Sim tick, 300 trucks on a 2-tile road (`scripts/perf.ts`) | p95 <= 4 ms | p50 0.112 ms, p95 0.348 ms; 50 trucks p95 0.248 ms; 150 trucks p95 0.300 ms | PASS [M] |
| Sim tick, 300 trucks on a real route (`scripts/headless.ts`, 7300 ticks) | p95 <= 4 ms | p50 0.346 ms, p95 2.185 ms, mean 0.639 ms, max 25.178 ms, total 4660.82 ms | p95 PASS, max spike [M] |
| Sim tick, 256x256 map, no routes (`probe`) | — | empty: p50 0.022 ms, p95 0.049 ms, max 3.855 ms; 300 trucks on 2-tile road: p50 0.133 ms, p95 0.567 ms, max 3.412 ms (n=400) | [M] |
| Render CPU sync, 300 trucks (`scripts/benchmark.ts`, instanced batch only) | p95 <= 16.67 ms | p50 0.692 ms, p95 1.195 ms, mean 0.788 ms, max 2.742 ms (n=60) | PASS [M] |
| Full 256x256 scene `Renderer.sync` + render dispatch, unchanged (`probe`) | p95 <= 16.67 ms | p50 0.984 ms, p95 2.219 ms, mean 4.782 ms, max 110.571 ms (n=30) | p95 PASS, max spike [M] |
| Full 256x256 scene `Renderer.sync`, unchanged only (`probe`) | — | p50 0.578 ms, max 1.067 ms (n=20) | [M] |
| Full 256x256 world rebuild (`rebuildWorld` + first `sync`) | — | 292.6 ms rebuild, 271.5 ms sync, heap delta 25.6 MB | [M] |
| `Renderer.sync` after building one road tile on 256x256 | 16.67 ms frame | 286.7 ms (first), 215.3 ms (second) | FAIL / hitch [M] |
| World generation, 256x256 (`generateWorld`) | 500 ms (`WORLD_GENERATION_BUDGET_MS`) | 220.9 ms cold, 109.6–129.6 ms warm; heap delta ~+5.6 MB | PASS [M] |
| New game 256x256 (`createNewGameWithMapSize`) | — | 82.3 ms; 24 industries, 6 towns, 85 town buildings, 65536 height tiles; heap after 14.0 MB | [M] |
| Save JSON, 256x256 + 300 trucks (`probe`) | — | 665 KB; stringify 3.9–4.6 ms, parse 2.4 ms, validate 11.0 ms | [M] |
| Draw calls, instanced truck batch only (`scripts/benchmark.ts`) | <= 180 | 12 | [M] |
| Triangles, instanced truck batch only (`scripts/benchmark.ts`) | <= 260000 | 10128 | [M] |
| Full-scene draw calls / triangles | <= 180 / <= 260000 | **not measured** (stub WebGL does not report real draw calls) | [U] |
| GPU frame rate with real WebGL | 60 fps | **not measured** (no GPU in any harness) | [U] |
| 300 mixed vehicles (trucks + trains + boats + planes) | p95 tick <= 4 ms, 60 fps | **not measured** (harnesses build trucks only) | [U] |

## 1. Simulation tick

### What exists

- Fixed 10 ticks/s; one game day = 20 ticks (`SETTINGS.ticksPerSecond`, `SETTINGS.ticksPerDay`, `src/data/settings.ts`).
- `src/sim/core/tick.ts` (`tick`, lines 11–72) runs per tick: day rollover (running cost of the legacy truck), per-industry production loop (lines 30–47), `tickIndustryRuntime(s)` (line 50), per-station cargo pull with `s.industries.find(...)` (lines 53–68), `advanceTruck(ctx, t)` for the legacy truck, `syncFleetFromTruck(s)` every tick, then `tickLiveFleet(ctx, mirror, dayRolled)`.
- `src/sim/fleet/liveTick.ts` (`tickLiveFleet`, lines ~420–498) is the live fleet loop: filters vehicles, counts age ticks, runs day-rollover costs/wear/reliability, ages hub lots, collects stops, ticks the per-vehicle state machine (`tickFleet`), then updates mileage.
- `src/sim/fleet/stateMachine.ts` (`tickFleet`, lines 375–384) advances each vehicle through `tickVehicle`. The truck handler does a road-grid `findPath(roads, mapSize, ...)` on `planLeg` (line 1178) and per-tick `drive` steps; train/boat/plane handlers live in `src/sim/fleet/liveMovement.ts`.
- Latency budgets: `scripts/perf.ts` and `scripts/benchmark.ts` enforce 300-truck p95 <= 4 ms (`SIM_P95_BUDGET_MS`). `scripts/headless.ts` / `src/sim/headless.ts` measure a real route for 1 year at 10 ticks/s, but gate only plain wall-clock facts.

### Measured facts [M]

- 300 trucks, short road: p95 0.35–0.63 ms across both harnesses; well under the 4 ms budget.
- 300 trucks on a **real** producer→buyer route for 1 game year (`scripts/headless.ts --seed 1 --years 1 --trucks 300`, 7300 ticks): p50 0.346 ms, p95 2.185 ms, mean 0.639 ms, **max 25.178 ms**, total 4660.82 ms (≈0.64 ms/tick average). The same route with 1 truck: p50 0.024 ms, p95 0.070 ms, max 1.655 ms; 0 trucks: p50 0.0125 ms, p95 0.038 ms, max 2.147 ms.
- On 256x256 with no route: empty tick p50 0.022 ms; 300 trucks on a 2-tile road p50 0.133 ms, p95 0.567 ms, max 3.412 ms (n=400). The 256x256 map itself adds little per-tick cost when there are no routes/stations.
- Every measured run shows occasional max spikes of 3–25 ms while p95 stays low, so the tick is fine in the common case and spiky on some ticks.

### What is weak

- **Per-tick allocations in `tickLiveFleet`** (`src/sim/fleet/liveTick.ts`): `state.vehicles.filter(...)` (line 427), `collectLiveStops(state)` (line 469) which copies every stop tile array every tick (`collectLiveStops`, lines 95–180), a fresh `createLiveStopService` closure + `options` object (line 480), a fresh `beforeTiles` `Map` (lines 483–484), and `ageHubStoreCargo` copy on any tick where hub lots exist (line 466).
- **Day rollover spikes**: `dayRolled` branch creates `{ ...state, vehicles: vehicles.filter(...) }` (line 457) and calls `runReliabilityCheck` (line 458) once per day. The headless max spike (25 ms) happens on this boundary; `runReliabilityCheck`, `applyVehicleWear` and running-cost loops scale with fleet size.
- **`tickIndustryRuntime`** (`src/sim/cargo/runtime.ts`, lines 82–90) sorts `Object.keys(recipes)` and `Object.keys(demand)` every tick, allocating arrays at 10 Hz.
- **Stop arrival path**: `serveLiveStop` calls `deriveHubs(definitions, lots)` (`src/sim/routes/hubs.ts`, lines 53–120) on every arrival/dwell. `deriveHubs` is O(S²) over all stops (nested loop lines 88–93), clones lots, and rebuilds the stop-id sets/maps. It is not cached between ticks.
- **Industry lookup in `tick.ts`** (line 55) is `s.industries.find(...)` per station per tick, and `localSupplyAt` (`liveTick.ts`, ~lines 265–300) also does `state.stations.find(...)` and `state.industries.find(...)` per stop service.
- **Real-route cost is 6x the short-road p95** (2.185 ms vs 0.348 ms), because real routes exercise stops, hub derivation, path planning and state-machine branches that `scripts/perf.ts` / `scripts/benchmark.ts` never touch.

### What is missing

- No benchmark covers a route with multiple stops, hub transfers, or station-linked industries. A realistic 300-vehicle soak should run more than one route.
- No separate budget for the day-rollover spike (max tick) or for replan storms after `graphVersion` changes.
- No per-phase timing breakdown (production, industry runtime, stations, legacy truck, live fleet) in headless output.

### Risks

- As fleets, stops and hub lots grow, p95 can climb from ~0.35 ms toward the 4 ms budget while the existing harness still reports PASS, because the harness route never triggers the expensive branches.
- A 25 ms tick blocks the 10 Hz sim and stalls the frame loop (`src/main.ts`, lines 1798–1828, runs up to 40 catch-up steps per frame).

### Best next steps

- Add a mixed/real-route tick budget and phase timing; see proposals P1 and P3 below.

## 2. Render CPU path

### What exists

- `src/render/renderer.ts` `sync()` (lines 605–790) runs every frame: divergence checks on `structureVersion`, `graphVersion`, `roadVersion`; per-layer syncs (`bridgeTunnelLayer`, `railInfrastructureLayer`, `airportModelLayer`, `dockRenderer`, `depotTerminalLayer`, `townStateLayer`, `trainLayer`, `aircraftLayer`, `shipRenderer`); industry overlay sync; truck fleet collection and instanced sync; legacy truck pose; `fleetVehicles.sync`; particle update.
- `rebuildTerrain` (renderer.ts lines 306–339) rebuilds: `createTerrainSurface`, `createTerrainMesh`, `createTerrainDetailsMesh`, `createForestMesh`, `createHighlandMesh`, `createWaterEffectsMesh`, `createGridMesh`, `WorldEffects.rebuild` (particles + rural props), and pick targets.
- `sync()` calls `rebuildStructures` when `structureVersion` or `graphVersion` changes, and calls `rebuildTerrain` when either structures **or** `roadVersion` changes (lines 608–616). Every single road tile build/bulldoze bumps `roadVersion` (`src/sim/simulation.ts` `runAndSync` + systems), so one road tile triggers the whole terrain rebuild.
- Instanced truck path: `INSTANCED_TRUCK_THRESHOLD = 24` (renderer.ts line 66); `InstancedFleetRenderer.sync` (`src/render/core/instancing.ts`, lines 318–450) builds per-frame buckets, `seenIds` set, and new `Matrix4`/`Vector3`/`Quaternion`/`Color` objects per call (lines 378–384), and disposes/recreates batches when bucket count changes.
- Frame loop (`src/main.ts`, lines 1798–1830): `renderer.sync(sim)`, `renderer.render()`, `labelOverlay.update(...)`, `hud.update(sim)`, `orderWiring?.sync()`, `selection?.refreshIfChanged()` every frame.
- Render perf instrumentation exists: `RenderPerfMonitor` / `RendererPerfProbe` (`src/render/core/perf.ts`), budgets in `src/render/core/rendererBudget.ts` (`STAGE4_300_BUDGET`: 60 fps, 180 draw calls, 260k triangles, 160 geometries, 80 textures), LOD policy in `src/render/core/lod.ts`.
- `tests/perf/QA-006.test.ts` and `tests/perf/FND-014.test.ts` cover the harness structure and budget logic with synthetic numbers; wall-clock numbers are intentionally not gated.

### Measured facts [M]

- Instanced 300-truck sync: p95 1.20 ms (`scripts/benchmark.ts`) / 1.23 ms at 300 trucks (`scripts/perf.ts`); draw calls 12, triangles 10128.
- Full 256x256 scene with stub WebGL (`probe`): `rebuildWorld` 292.6 ms, first `sync` 271.5 ms, heap delta 25.6 MB; scene contains **1724 objects, 1464 meshes, 16 instanced meshes**.
- Terrain rebuild pieces on 256x256 (`probe`): surface 16.3 ms, terrain mesh 112.6 ms, details 26.2 ms, forest 43.8 ms, highlands 6.4 ms, water effects 2.0 ms, grid 15.6 ms, rural props 67.3 ms (≈290 ms total).
- `Renderer.sync` after building one road tile on 256x256: **286.7 ms** first, **215.3 ms** second; unchanged sync p50 0.578 ms, max 1.067 ms (n=20).
- 128x128 `rebuildWorld` + first `sync` with no trucks: 131.5 ms.
- Full scene 300-truck sync + stub render: p50 0.984 ms, p95 2.219 ms, mean 4.782 ms, **max 110.571 ms** (n=30) — a large outlier consistent with GC after the rebuild allocation churn.

### What is weak

- **One road tile = ~200–290 ms main-thread hitch on 256x256** (full terrain/forest/details/rural-props rebuild). This is the largest measured frame-time risk in the codebase and is not covered by any perf test.
- **Full-scene mesh count is high** (1464 meshes on 256x256 with 24 industries, 85 town buildings, forests). The 12-draw-call benchmark result only counts the instanced truck batch, not the full world.
- `InstancedFleetRenderer.sync` allocates buckets, sets and math objects every frame; `Renderer.sync` and `FleetVehicleRenderer.sync` each call `findTruckMirror` (linear scan) and rebuild the truck instance array every frame even when trucks did not move.
- `hud.update(sim)` runs `readHudSnapshot` and all panels every frame with no measured budget; `labelOverlay.update`, `orderWiring.sync`, `selection.refreshIfChanged` also run per frame.

### What is missing

- No measurement of `Renderer.sync` in a browser with the real WebGL renderer's `info.render.calls/triangles` for the full scene.
- No budget or regression test for rebuild latency after a road/structure change.
- No instrumentation split of time spent in each per-frame layer / HUD step.

### Risks

- Road building feels choppy on 256x256 because each placed tile blocks a quarter second. On a slower machine this can exceed 500 ms.
- Full-scene draw calls can exceed the 180 budget as towns grow and mixed vehicle layers add per-vehicle models (train, ship, aircraft layers build one model per vehicle, `src/render/models/train.ts` lines 735–800, `ship.ts` 743–810, `aircraft.ts` 638–720). This is currently unverified.

### Best next steps

- Make terrain/road updates incremental (P2) and add full-scene draw-call measurement (P6).

## 3. GPU frame rate

### What exists

- Browser renderer: `THREE.WebGLRenderer({ canvas, antialias: true })`, pixel ratio `min(devicePixelRatio, 2)` (`src/render/renderer.ts`, lines 225–227); graphics quality setting maps to pixel ratio via `resolveGraphicsPixelRatio` (`src/ui/panels/settings.ts`, lines 186–195: low <= 1, medium <= 1.5, high <= 2). No shadows are enabled in the constructor; lighting is one hemisphere + one directional light (renderer.ts ~lines 266–271).
- Perf probe records `frameTimeMs`, fps, draw calls and memory from the live WebGL renderer (`RendererPerfProbe` in `src/render/core/perf.ts`, wired in renderer constructor line 227 via `attachRendererPerf`), and `getPerformanceReport()` / `getBudgetReport()` expose the report (renderer.ts ~lines 798–826).

### Measured facts

- **GPU frame rate is [U]**: every harness (`scripts/perf.ts`, `scripts/benchmark.ts`, tests) stubs WebGL or calls `InstancedFleetRenderer.sync` directly. The reported "fps" numbers (e.g. 1269.5 fps avg) are CPU sync times, not GPU frames.
- CPU-side unchanged-scene sync on 256x256 is ~0.6 ms p50 with stub WebGL [M]; the remaining frame budget for GPU work is unknown.

### What is weak

- No repeatable measurement of real WebGL frame times, so the 60 fps Stage 4 target is currently only supported by CPU-side proxy numbers and draw-call/triangle estimates.
- No in-game perf overlay or export the user can trigger while playing a 256x256 game with a large fleet.

### What is missing

- A real-browser probe (for example a Playwright/Chromium run on `bun run dev` with the 256x256 map and 300 vehicles) that logs `getPerformanceReport()`, `getBudgetReport()`, `renderer.info.render`, `gl` renderer string and p95 frame times.
- GPU memory (texture/geometry) reporting.

### Risks

- The antialias + up-to-2x pixel ratio path can push fill-rate cost on integrated GPUs; this is [U] until measured in a browser.

### Best next steps

- Add a manual release browser probe (P7) and report its numbers in the release checklist, not in unit tests.

## 4. 300 mixed vehicles

### What exists

- Fleet vehicle model: `state.vehicles` entries with `transport: 'truck' | 'train' | 'boat' | 'plane'`; rendering splits by type:
  - trucks: instanced LOD batches (`InstancedFleetRenderer`) when >= 24 live trucks, otherwise `FleetVehicleRenderer` full models.
  - trains, ships, aircraft: per-vehicle parametric models with LOD/culling in `TrainLayer`, `ShipRenderer`, `AircraftLayer`.
- Sim handlers: `createTruckMovementHandler` (`stateMachine.ts`), `createTrainMovementHandler` / `createBoatMovementHandler` / `createPlaneMovementHandler` (`liveMovement.ts`).
- `Sound`: `TransportVoiceBank` caps engine loops and cues for 100+ mixed vehicles (`src/audio/transportVoices.ts`, covered by `tests/audio/AUD-015.test.ts`).

### Measured facts

- **Aggregate 300 mixed vehicles is [U].** `scripts/benchmark.ts` `buildBenchmarkSimulation` adds only `SETTINGS.defaultTruckTypeId` trucks on a 2-tile road; `scripts/perf.ts` `buildFleetSimulation` does the same; `scripts/headless.ts` uses only trucks (`addVehicle(..., transport: 'truck', typeId: SETTINGS.defaultTruckTypeId)`).
- Per-transport code facts that will drive cost once mixed fleets are built:
  - **Train**: `planLeg` and `isPathUsable` call `getRailGraph(state)` (`liveMovement.ts`, lines 238 and 264), which rebuilds and freezes the whole rail graph (sanitize, blocks, edge maps, `src/sim/rail/graph.ts`, lines 579–640) per call.
  - **Boat**: `liveWaterDepths(state)` (`liveMovement.ts`, lines 279–306) allocates an `Int8Array(size*size)` and scans the whole map plus a coastal window; called from `findLiveWaterPath` (line 329) and `isPathUsable` (line 405). `findLiveWaterPath` allocates two `Int32Array(size*size)` (parent + queue, lines 340–342) per plan. On 256x256 that is 65,536-cell scans per call.
  - **Plane**: `directPath` (`liveMovement.ts`, lines 209–230) allocates one `{x,y}` object per tile along the route per plan.
  - **Path usability check runs on `graphVersion` change** for every driving vehicle (`stateMachine.ts`, lines 696–714), so one road/rail build can make all vehicles call their handler's `isPathUsable` (and replan if false) in the same tick.
- Per-tick allocation overhead from mixed fleets is the same `tickLiveFleet` path described in section 1; only vehicles with routes add dispatch cost.

### What is weak

- The most expensive operations (rail graph rebuild, water depth map, boat BFS) are not cached per graph version and are untested for fleet-scale load.
- No benchmark measures truck vs train vs boat vs plane cost side by side.

### What is missing

- A mixed-fleet benchmark (`300` vehicles: e.g. 120 trucks, 60 trains, 60 boats, 60 planes) on 256x256, with a real graph version bump to expose replan storms.
- Budgets per transport and an assertion that graph-version bumps do not blow the 4 ms tick p95.

### Risks

- A single rail/water build late in a large game can trigger a burst of full-map scans in one tick (tens of milliseconds), stalling the frame loop. This is a reasoned risk from code structure; exact numbers are [U].

### Best next steps

- Mixed-fleet benchmark (P1) and graph/depth caching keyed by version (P5).

## 5. 256x256 maps

### What exists

- `MAP_SIZE_SMALL = 128`, `MAP_SIZE_LARGE = 256` (`src/data/settings.ts`, lines 1–11); `src/sim/world/mapSize.ts` adds generation, indexing and save/load helpers for both sizes; `tests/world/mapSize.test.ts` and `tests/world/generate.test.ts` cover determinism, bounds and `WORLD_GENERATION_BUDGET_MS = 500` (`src/sim/world/generate.ts`, line 39).
- `createNewGameWithMapSize(256, seed)` builds a 65,536-tile world: heights, industries, towns.
- `tests/world/generate.test.ts` accepts a 256 generation within 500 ms; wall-clock budget is reported, not hard-failed.

### Measured facts [M]

- `generateWorld(256, 1)`: 220.9 ms cold, 129.6 ms and 109.6 ms warm (128: 94.2 ms cold, 23.1 ms warm). Heap delta roughly +5.6 MB for 256 vs +1.1–1.6 MB for 128.
- `createNewGameWithMapSize(256, 1)`: 82.3 ms; 24 industries, 6 towns, 85 town buildings, 65,536 heights; heap after creation 14.0 MB.
- Full renderer rebuild for 256: `rebuildWorld` 292.6 ms + first `sync` 271.5 ms; heap delta 25.6 MB; 1724 scene objects.
- One road change on 256: `Renderer.sync` 215–287 ms (section 2).
- 256 map with no routes adds almost nothing to the tick (empty tick p50 0.022 ms); 300 trucks on a 2-tile road on 256: p95 0.567 ms.
- Save JSON for 256 + 300 trucks: 665 KB; stringify 3.9–4.6 ms, parse 2.4 ms, validate 11.0 ms.

### What is weak

- Starting or loading a 256x256 game blocks the main thread for ~0.3 s of world rebuild plus ~0.27 s of first sync (about 0.6 s on this machine).
- Autosave path: `maybeAutosave` is called every frame (`src/main.ts`, line 1816); every 2 game days (`AUTOSAVE_INTERVAL_DAYS = 2`, `src/ui/panels/saveUi.ts`, line 27) `writeAutosave` runs `validateCopy` (JSON parse/stringify + `validateGameState`, lines 91–99), then `JSON.stringify(record)` again (line 269) and stores it. At 256x256 + 300 trucks this is roughly 4 + 11 + 4 ms ≈ 19 ms+ on the main thread [M-derived estimate; the combined autosave call itself was not timed].
- Save slots and autosave each store a full copy of state in `localStorage` (`src/ui/panels/saveUi.ts`, `src/ui/panels/menu.ts`), so a 665 KB save repeated across slots + autosave can approach the browser's ~5 MB origin quota. Total slot count / quota headroom was not measured [U].

### What is missing

- No latency budget or measurement for new-game/load rebuild on 256 in the browser.
- No save-size or autosave latency measurement in the perf harnesses.
- No 10-year 256x256 soak to track growth (ledger, lots, vehicles, town buildings).

### Risks

- Save failure when `localStorage.setItem` hits quota returns `{ ok: false }`; users on 256 maps with many slots could lose manual/autosave silently unless surfaced (saveUi handles errors, but quota headroom is unmeasured).
- Autosave and structure edits can stack with frame work on the main thread.

### Best next steps

- Save/autosave measurement and quota test (P8), long-session soak (P9).

## 6. Memory

### What exists

- State is plain JSON objects/arrays (`src/sim/core/state.ts`, `src/sim/types`); heights and roads are arrays of length `size*size`; render layer meshes allocate geometry/typed arrays and dispose on rebuild (`Renderer.rebuildWorld`, `dispose`, `resetAcceptedLayers`).
- Persistent stores: `localStorage` save key (`src/save.ts`) + save slots + autosave (`src/ui/panels/saveUi.ts`, `src/ui/panels/menu.ts`).

### Measured facts [M]

- Heap after 256x256 new game: 14.0 MB; after adding 300 trucks: 6.7 MB reported delta in the probe (GC timing makes deltas noisy; treat as order-of-magnitude).
- Renderer world build on 256: +25.6 MB heap; final heap after probe run 84.1 MB (includes 300-truck sim + renderer + Three.js).
- Save string size 665 KB for 256 + 300 trucks.

### What is weak

- Repeated road/structure rebuilds allocate tens of MB of typed arrays and geometries per edit; the 110 ms pause in the full-scene frame test is consistent with GC after rebuild churn (not proven — [U] whether GC causes it).
- No memory measurement of the real browser process (GPU textures/geometries, DOM labels, audio buffers).

### What is missing

- Browser heap/GPU memory sampling for a 1-hour session with continuous road building and a growing fleet.
- Headless long-run heap growth check.

### Risks

- Long sessions with frequent edits rely on GC; memory spikes can produce frame hitches. Browser quota for saves is unmeasured.

### Best next steps

- Soak test (P9) and incremental rebuild (P2) reduce churn.

## 7. Hot loops (index)

| Loop | Where | Frequency | Evidence / concern |
|---|---|---|---|
| Industry production | `src/sim/core/tick.ts` lines 30–47 | every tick | simple math per industry; `getIndustryType` lookup |
| Recipe/demand runtime | `src/sim/cargo/runtime.ts` lines 82–90 | every tick | sorts object keys every tick (allocations) |
| Station cargo pull | `src/sim/core/tick.ts` lines 53–68 | every tick | `s.industries.find` per station |
| Legacy truck mirror sync | `syncFleetFromTruck` called in `tick.ts` line 71 | every tick | linear scans of `state.vehicles` (`findTruckMirror`, `src/sim/fleet/state.ts` lines 198–223); also called by `Simulation.fleet` getter and `runAndSync` |
| Live fleet tick | `src/sim/fleet/liveTick.ts` lines 427–496 | every tick | per-tick `filter`, `collectLiveStops` copies, `beforeTiles` Map, service closure |
| Day rollover | `liveTick.ts` lines 444–459 | every 20 ticks | cost/wear/reliability over all vehicles; state copy `{...state, vehicles: filter}`; measured max tick spike 15–25 ms in headless |
| Hub aging | `liveTick.ts` line 466 | every tick with lots | `ageHubStoreCargo` creates a new world object |
| Stop service / hubs | `liveTick.ts` line 319 → `src/sim/routes/hubs.ts` lines 53–120 | per stop arrival/dwell | O(S²) stop pairing, lot cloning |
| Vehicle state machine | `src/sim/fleet/stateMachine.ts` `tickFleet` lines 375–384 | every tick per vehicle | per-vehicle route lookup, order resolution, handler dispatch |
| Truck path plan | `stateMachine.ts` line 1178 | on plan/replan | grid path search over `mapSize*mapSize` roads |
| Train plan/check | `src/sim/fleet/liveMovement.ts` lines 238, 264 → `src/sim/rail/graph.ts` line 579 | on plan + version change | full graph rebuild per call |
| Boat plan/check | `liveMovement.ts` lines 279–306, 325–360, 405 | on plan + version change | full `size*size` depth scan + two `Int32Array(size*size)` BFS buffers |
| Plane plan | `liveMovement.ts` lines 209–230 | on plan | object per path tile |
| Frame loop | `src/main.ts` lines 1798–1830 | every animation frame | up to 40 sim catch-up steps; `renderer.sync`, `labelOverlay.update`, `hud.update`, `orderWiring.sync`, `selection.refreshIfChanged` |
| Renderer sync | `src/render/renderer.ts` lines 605–790 (~) | every frame | all layer syncs, per-frame truck filter/mirror scan, instance array build, `InstancedFleetRenderer.sync` allocations, industry overlay key strings |
| Instanced fleet sync | `src/render/core/instancing.ts` lines 318–450 | every frame | buckets Map, seenIds Set, math objects per call; batch dispose/recreate when bucket count changes |
| Fleet vehicle sync | `src/render/fleetVehicles.ts` lines ~450–570 | every frame | linear vehicle scan, `findTruckMirror`, per-vehicle `getObjectByName`, Set of seen ids |
| Structure/terrain rebuild | `renderer.ts` lines 306–339, 608–616 | per road/structure change | measured 215–287 ms on 256x256 |
| Autosave | `src/main.ts` line 1816; `src/ui/panels/saveUi.ts` lines 91–99, 250–275, 339–360 | checked every frame, writes every 2 game days | double validation/stringify, 665 KB write measured pieces |
| Particles | `src/render/particles.ts` lines 568–582 | every frame | instanced matrix/color/alpha updates; reads industries and legacy truck |

## 8. Best next steps as card-sized proposals

Each proposal lists scope, suggested files (write paths), and measurable acceptance. None are implemented by QA-026.

### P1 — Mixed-fleet 300-vehicle performance benchmark
- **Goal:** measure tick + render sync for trucks, trains, boats and planes together on 256x256. Build real routes for each transport or an explicit synthetic handler world; include a graph-version bump to measure replan cost.
- **Write paths:** `scripts/perf-mixed.ts` (new), `tests/perf/QA-026-mixed.test.ts` (new), optionally `src/sim/fleet/liveMovement.ts` exports only if needed (hot/shared review).
- **Acceptance:** prints p50/p95/max per transport and total; 300 mixed vehicles on 256x256 with p95 tick <= 4 ms on the reference machine; structural test covers determinism and synthetic budget logic; no wall-clock gate in `bun run check`.

### P2 — Incremental terrain/road rebuild on edit (integration: true)
- **Goal:** stop rebuilding terrain surface, terrain mesh, forest, highlands, details, grid and rural props for every road tile. Rebuild only the affected terrain chunks or defer/coalesce rebuilds per animation frame; keep visual parity.
- **Write paths:** `src/render/renderer.ts`, `src/render/terrain.ts`, `src/render/forest.ts`, `src/render/highlands.ts`, `src/render/ruralProps.ts`, `src/render/waterEffects.ts` (integration review).
- **Acceptance:** measured `Renderer.sync` after one road tile on 256x256 <= 16.67 ms p95 (target <= 5 ms); test proves roads/structures still update after edits and `rebuildWorld` release unchanged; document the approach in `docs/design/`.

### P3 — Remove per-tick allocations and cache static lookups in the live fleet tick
- **Goal:** cache `collectLiveStops` by `structureVersion`; reuse one `StateMachineOptions`/service per tick; reuse `beforeTiles` map; avoid per-tick `filter`; cache sorted recipe/demand keys until industry types change; index industries by id for `tick.ts` and `localSupplyAt`.
- **Write paths:** `src/sim/fleet/liveTick.ts`, `src/sim/core/tick.ts`, `src/sim/core/state.ts`, `src/sim/cargo/runtime.ts` (hot files: integration review), tests under `tests/sim/`.
- **Acceptance:** headless 300-truck real-route 1-year run on 256x256 reports p95 <= 1.0 ms and max <= 4 ms on reference machine; behavioral tests unchanged; no save shape change.

### P4 — Cache hub derivation between stop service calls
- **Goal:** derive hubs only when the stop set, lot list revision or graph version changes; return the cached hubs and totals to `serveLiveStop`.
- **Write paths:** `src/sim/routes/hubs.ts`, `src/sim/fleet/liveTick.ts`, tests under `tests/fleet/` or `tests/sim/routes/`.
- **Acceptance:** test proves identical outputs before/after caching across stop add/remove and lot changes; stop-arrival benchmark with 20+ stops improves measurably.

### P5 — Cache rail graph and water depth map per version
- **Goal:** reuse a rail graph and water depth grid keyed by `graphVersion` / rail version, invalidated on change; replace boat BFS buffers with reusable typed arrays or reduce scanning.
- **Write paths:** `src/sim/fleet/liveMovement.ts`, `src/sim/rail/graph.ts`, `src/sim/water/depth.ts` (helper), tests under `tests/fleet/`.
- **Acceptance:** version bump triggers one graph/depth build per tick, not one per vehicle; test with 75 trains and 75 boats after a change verifies tick cost stays under budget and paths remain correct.

### P6 — Full-scene draw-call and triangle budget check
- **Goal:** measure the real scene (terrain, towns, industries, forests, structures, all vehicle layers, overlays) against `STAGE4_300_BUDGET` (180 draw calls, 260k triangles, 160 geometries, 80 textures) with 300 mixed vehicles on 256x256. Instance town buildings and non-truck layers if over budget.
- **Write paths:** `tests/render/VIS-030.test.ts` or `tests/perf/` (new), `src/render/core/rendererBudget.ts`, `src/render/layers/*` as needed (integration if hot/shared).
- **Acceptance:** deterministic headless count using `countInstancedDrawCalls` / `countInstancedTriangles` or a stubbed renderer info; report shows budgets with headroom.

### P7 — Real-browser GPU frame-time probe (manual release check)
- **Goal:** a repeatable browser probe (Playwright/Chromium on `bun run dev`, 256x256 map, 300 mixed vehicles, 30 s play at 1x speed) that prints `getPerformanceReport()`, `getBudgetReport()`, WebGL renderer string, p95 frame time and jank count.
- **Write paths:** `scripts/perf-browser.ts` (new), `docs/design/analysis-performance.md` note / `docs/release/` if present, `tests/scripts/` structural test.
- **Acceptance:** script runs locally, exits non-zero when p95 > 16.67 ms; documented as manual, not part of `bun run check`; results recorded in the release checklist.

### P8 — Save and autosave cost, quota headroom
- **Goal:** avoid the double copy/stringify in autosave (`validateCopy` + `JSON.stringify(record)`); measure write time and size; verify slot + autosave + save fit inside a 5 MB quota for 256x256 + 300 vehicles; surface quota failure clearly.
- **Write paths:** `src/ui/panels/saveUi.ts`, `src/ui/panels/menu.ts`, tests under `tests/ui/` (integration: true — hot/shared review).
- **Acceptance:** autosave write <= 10 ms for a 665 KB save on reference machine; simulated quota failure returns a clear error and no corruption; test covers multiple slots.

### P9 — Long-session memory and stability soak
- **Goal:** headless 256x256, 300 vehicles, 10 game years, recording heap every 1000 ticks and max tick; browser 1-hour play with periodic road builds to watch heap/DOM/GPU counts.
- **Write paths:** `scripts/soak.ts` (new), `tests/perf/` structural test, docs note.
- **Acceptance:** no monotonic heap growth beyond a small threshold across years; max tick documented; browser soak recorded manually.

### P10 — Per-frame UI and sync cost breakdown
- **Goal:** instrument `hud.update`, `labelOverlay.update`, `orderWiring.sync`, `selection.refreshIfChanged`, `fleetVehicles.sync` and each render layer sync with timing accumulators exposed through the perf probe; skip unchanged DOM writes.
- **Write paths:** `src/main.ts`, `src/ui/core/panels.ts`, `src/ui/core/hud.ts`, `src/render/core/perf.ts`, `src/render/renderer.ts` (integration: true).
- **Acceptance:** dev-only report lists per-step time; total UI work per frame <= 2 ms p95 on 256x256 with open fleet panel.
