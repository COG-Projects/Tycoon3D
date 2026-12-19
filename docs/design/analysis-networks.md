# RD-025 — Network analysis: roads, rail, water and air

Stage: 4 · Lane: roads · Card: RD-025 · Agent: agent-a2

## Goal and method

This report looks at the four transport networks as they exist today and in the live game loop:
what exists, what is weak, what is missing, the risks, and a card-sized best next step for each
gap. No source file is changed by this card.

Method: read `src/sim/roads/**`, `src/sim/rail/**`, `src/sim/water/**`, `src/sim/air/**`,
`src/sim/pathfinding.ts`, `src/sim/fleet/{liveMovement,stateMachine,liveTick}.ts`,
`src/sim/core/{tick,systems}.ts`, `src/ui/tools/*.ts`, `src/ui/panels/roadTools.ts` and
`src/main.ts`, then list the tests that cover each module.

Short version:

- The pure network modules are complete and well tested. Roads, rail, water and air each have a
  graph, a pathfinder, a cache, builders and tests.
- The live fleet uses only a small part of that. Trucks use plain BFS. Trains use the rail
  graph. Boats use a private BFS, not the water A* and cache. Planes fly a straight line and
  never check runways or airport size.
- Several finished systems are wired to nothing: road/rail crossings, docks and runway bays,
  congestion and flow, road upkeep, one-way roads, rail path cache. The live tick does not
  call them.
- Build tool wiring in `src/main.ts` covers rail, dock and airport, but not the road build
  tool. The dock and airport tools reject water before they show the ghost, so a dock (which
  must sit on the shore) can never show a valid ghost.

Evidence in this report uses file paths and line numbers from the current `main` worktree.

## 1. Road network

### What exists

| Area | Files | Tests |
|---|---|---|
| Road graph (RD-001) | `src/sim/roads/graph.ts` | `tests/sim/roads/graph.test.ts` |
| Grade-aware A*, turn costs (RD-002) | `src/sim/roads/pathfinding.ts` | `tests/sim/roads/pathfinding.test.ts` |
| Route path cache, LRU 512 (RD-010) | `src/sim/roads/pathCache.ts` | `tests/sim/roads/pathCache.test.ts` |
| Bridges (RD-003) and tunnels (RD-004) | `src/sim/roads/bridges.ts`, `tunnels.ts` | `bridges.test.ts`, `tunnels.test.ts` |
| One-way roads (RD-005) | `src/sim/roads/oneway.ts` | `oneway.test.ts` |
| Junctions and turn rules (RD-007) | `src/sim/roads/junctions.ts` | `junctions.test.ts` |
| Multi-bay stops (RD-008) | `src/sim/roads/stops.ts`, `townStops.ts` | `stops.test.ts` |
| Stop queues and bay reservation (RD-009) | `src/sim/roads/queues.ts` | `queues.test.ts` |
| Flow overlay data (RD-011) | `src/sim/roads/flow.ts` | `flow.test.ts` |
| Build tool model (RD-012) | `src/sim/roads/buildTools.ts`, `src/ui/panels/roadTools.ts` | `buildTools.test.ts` |
| Congestion model (RD-013) | `src/sim/roads/congestion.ts` | `congestion.test.ts` |
| Surfaces and upkeep (RD-014) | `src/sim/roads/surfaces.ts`, `maintenance.ts` | `surfaces.test.ts`, `maintenance.test.ts` |
| Soak | — | `tests/sim/roads/trafficSoak.test.ts` |

### What is weak

1. **The live fleet truck does not use the road pathfinder.** `createTruckMovementHandler`
   (`src/sim/fleet/stateMachine.ts:1165-1190`) calls `findPath(roads, mapSize, from, to)`
   with no `options.heights`. `findPath` (`src/sim/pathfinding.ts:30-77`) then runs a plain
   flat-road BFS. The grade-aware A*, turn costs and `hillPower` check in
   `findRoadPath` are never used by a driving truck. The legacy truck in
   `src/sim/core/systems.ts:117` does the same. Trucks can therefore plan over a climb that
   their type should not take, and they pay no turn cost.
2. **The route path cache is dead code.** `createPathCache` / `PathCache` (`pathCache.ts`) is
   imported only by its own test. The live tick (`liveTick.ts:445-478`) passes
   `version: ctx.graphVersion` but no cache to the handlers. Every replan is a fresh search.
3. **Trucks have no bay queue and no capacity limit.** `requestBay` / `beginService` /
   `releaseBay` / `leaveQueue` (`queues.ts`) and `detectStopQueueDeadlocks` are used only by
   tests. `liveTick.ts:105-188` puts `bays` on the stop definition, but nothing reads it during
   service. All trucks at one stop (or several at a multi-bay stop) dwell and trade at the same
   time. A busy stop has no queue, no waiting time and no limit equal to its bays.
4. **Congestion and flow are display-only data with no producer.** `createCongestionModel`
   (`congestion.ts`) and `createFlowTracker` (`flow.ts`) are not called in `src/sim` or
   `src/main.ts`. `src/render/layers/overlays.ts:10-16` can draw flow lines, but nothing
   records traffic. `liveMovement.ts` has no edge-cost input from congestion, so jams can
   never happen or change a route.
5. **Road upkeep and surfaces are not ticked.** `chargeRoadMaintenance`,
   `processRoadMaintenance` and `upgradeRoadTile` (`maintenance.ts`) have no caller in
   `src/sim/core/tick.ts` or `systems.ts`. `maintenance.test.ts` exercises them only directly.
   Players pay no daily upkeep and cannot upgrade surfaces in play, yet `surfaces.ts` and
   `src/sim/economy/roadCosts.ts` model both.
6. **One-way roads are not used by any pathfinder in the live game.** `findOneWayPath`
   (`oneway.ts`) exists and is tested, but `createTruckMovementHandler` never reads `state.oneWay`.
   `state.oneWay` is saved (per the `oneway.ts` header) but changes nothing on the road.
7. **Road build tool is not wired.** `src/main.ts:271-276` creates `railTool`, `dockTool` and
   `airportTool`. There is no road tool instance. `RoadToolsPanel` (`src/ui/panels/roadTools.ts`)
   and `previewRoadTool` / `applyRoadTool` (`buildTools.ts`) are referenced only by tests. Road
   building in play still uses older `tool === 'road'` paths in `src/main.ts` (not the RD-012
   model), so the ghost cost and rejection reasons in `ROAD_TOOL_INFO` are not shown.
8. **Junctions are not used by the A***. `junctions.ts` adds dedicated turn rules and
   `findJunctionPath`. `findRoadPath` uses its own `turnCost`/`uTurnCost` constants
   (`pathfinding.ts:22-27`), so junction-specific turn bans do not apply to trucks.
9. **Pathfinding allocates per call.** `findRoadPath` allocates three typed arrays of
   `size * size * 5` per search (`pathfinding.ts:199-203`) and closures for the heap. On a
   64x64 map that is 20 480 cells. With no cache and many trucks, this is repeated work each
   replan.

### What is missing

- A single live road movement path: truck handler -> `createPathCache` -> `findRoadPath` with
  `hillPower` from the truck type -> `isRoadEdgeUsable`, with `oneWay` and `junctions` applied.
- Bay queues in `serveLiveStop`: request a bay on arrival, wait if the stop is full, release
  on depart. The docs for `queues.ts` already describe the rules.
- Daily road upkeep tick and surface-based edge cost in `getRoadEdgeGrade` / road graph.
- Congestion model fed from actual vehicle movements, with `getPathCongestion` used to
  penalise jammed edges in the A* cost.
- Road tool cell in the HUD that uses `previewRoadTool` / `applyRoadTool`.

## 2. Rail network

### What exists

| Area | Files | Tests |
|---|---|---|
| Rail graph and track build (RD-015) | `src/sim/rail/graph.ts` | `tests/sim/rail/graph.test.ts` |
| Rail A*, block occupancy, path cache (RD-007/rail) | `src/sim/rail/path.ts` | `tests/sim/rail/path.test.ts` |
| Bridges and tunnels (RD-017) | `src/sim/rail/bridges.ts` | `bridges.test.ts` |
| Stations and depots (RD-016, RD-018) | `stations.ts`, `depots.ts` | `stations.test.ts` |
| Road crossings (RD-017) | `crossings.ts` | in `rail/bridges.test.ts`, `save/RD-021.test.ts` |
| UI tool | `src/ui/tools/railBuild.ts` | `tests/ui/UI-016.test.ts` |
| Render | `src/render/rail.ts` | `tests/render/VIS-*.test.ts` |

### What is weak

1. **The live train planner ignores blocks and the cache.** `createTrainMovementHandler`
   (`src/sim/fleet/liveMovement.ts:231-275`) calls
   `findTrainPath(graph, tile, target, { hillPower })` with no `occupancy`, no `trainId` and no
   `cache`. So:
   - trains can plan through a block held by another train (the A* never sees blocked blocks),
   - the `RailPathCache` (`path.ts:224-272`, `RAIL_PATH_CACHE_LIMIT = 128`) is never used,
   - `BlockOccupancy` / `RailBlockController` (`path.ts:46-220`) are never fed.
   Two trains on the same single-track line will plan into each other.
2. **The rail graph is rebuilt every plan and every version check.** `getRailGraph(state)`
   (`graph.ts:579`) sanitises all rail tiles and rebuilds blocks and edges per call. It is
   called in `planLeg` and again in `isPathUsable` for each train after a world version bump.
   There is no rail version in `SimContext` (`src/sim/core/state.ts:29-36` has only
   `graphVersion`), so a rail change does not force a replan by itself; only a path tile that
   is no longer rail fails `isPathUsable`. A grade or slope change (not via road) would not be
   caught.
3. **Rail crossings are not part of train or truck movement.** `requestCrossing` /
   `releaseCrossing` / `syncRailCrossings` (`crossings.ts`) have no caller in
   `src/sim/fleet` or `src/sim/core`. A crossing tile holds both road and rail, but neither
   handler checks the lock, so the one-kind-at-a-time rule and alternation in `crossings.ts:14-20`
   never run.
4. **Rail bridges/tunnels are not part of the rail graph.** `bridges.ts`/`tunnels.ts` supply
   `bridged`/`tunneled` graph views (`bridges.ts:769-804`, `tunnels.ts:801-836`), but
   `createTrainMovementHandler` uses plain `getRailGraph`, so a train cannot plan over a rail
   bridge or tunnel. The gap tiles are not rail tiles (by design), so the path breaks there.
5. **Signal-side state is absent.** `BlockOccupancy` exists, but nothing in `liveTick.ts`
   passes it to `findTrainPath`. There are no signals or block reservations in `state.rail`.
6. **Train speed uses the slowest unit.** `fleetVehicleSpeed` (`liveMovement.ts:72-80`) takes
   the minimum speed over all units; a wagon `speedLimit` caps a fast locomotive. That is
   plausible but not tuned with the loco `maxSpeed`. This is a balance note, not a bug.

### What is missing

- Per-train `RailBlockController` in the live runtime, passed to `findTrainPath` together with
  `cache: railPathCache` and `trainId`.
- A rail graph cache keyed by `state.rail.graphVersion` (already on the rail state,
  `graph.ts:448`) in `SimContext`.
- Rail crossing locks in the truck and train handlers (request on entering the crossing tile,
  release on leaving).
- A plan over `bridged`/`tunneled` rail views when spans exist.

## 3. Water network

### What exists

| Area | Files | Tests |
|---|---|---|
| Water depth map, `isWaterTile`, `waterMapVersion` (RD-019) | `src/sim/water/depth.ts` | in `docks.test.ts`, `path` covered via `tests/sim/water/` |
| Water A* and `WaterPathCache` (RD-019) | `src/sim/water/path.ts` | in `docks.test.ts` (see gap below) |
| `SharedWaterTraffic` | `src/sim/water/path.ts:337` | `docks.test.ts` |
| Docks, kinds, `DockBayController` (RD-019) | `src/sim/water/docks.ts` | `tests/sim/water/docks.test.ts` |
| UI tool | `src/ui/tools/dockBuild.ts` | `tests/ui/UI-017.test.ts` |
| Render | `src/render/docks.ts`, `models/ship.ts` (`planShipWaterPath`, line 677) | `tests/render/` |

### What is weak

1. **The live boat handler does not use `findWaterPath` or `WaterPathCache`.** It calls a
   private `findLiveWaterPath` (`liveMovement.ts:325-372`): a plain BFS over a depth map it
   rebuilds from heights on every call (`liveWaterDepths`, `liveMovement.ts:278-320`). That
   repeats the work of `findWaterPath` (A*, `water/path.ts:231-331`) and `WaterPathCache`
   (`path.ts:91-148`, limit 256). `planShipWaterPath` in the renderer does use
   `findWaterPath` (for drawing only). `SharedWaterTraffic` (`path.ts:337-375`) is unused in
   `src/sim`; ships never block each other (by design), so this is only an observation aid.
2. **Docks do not queue ships in the live tick.** `DockBayController` (`docks.ts:723-840`) with
   `requestBay` / `releaseBay` is used only in tests. `serveLiveStop` does not consult it. As
   with truck stops, several ships trade at one dock at the same time regardless of `bays`, and
   a 1-bay river dock is as fast as a multi-bay harbour.
3. **The dock build tool rejects every water hover tile before it checks a dock.** In
   `src/main.ts:288-297`, `buildToolPreview()` returns
   `{ valid: false, message: 'Cannot build on water.' }` for any hovered tile whose height is
   not above water, for rail, dock and airport alike. A dock anchor is the top-left corner of
   a land footprint (`docks.ts:114-123`, `dockFootprint` at `docks.ts:241-251`), so the land
   check is right for the anchor. The risk is smaller than first thought: the player can
   hover the land anchor and see a valid ghost. But the footprint check in
   `quoteDockPlacement` is never reached from the live hover path when the hover is on the
   shore or water edge, and the ghost message "Cannot build on water." hides the real dock
   reason (wrong depth, no berth). The direct click path (`commitDock`, `main.ts:427-447`)
   does not apply the water pre-check. Confirm on the live page that a dock can be placed
   from the land anchor (open question 1).
4. **No water version in the live path.** Terrain edits bump `ctx.graphVersion`
   (`src/sim/world/terraform.ts:371`), which triggers `isPathUsable` for boats. That check
   rebuilds the full depth map and walks the rest of the path (`liveMovement.ts:406-428`),
   which is O(map) per boat per edit. With a cache and `waterMapVersion` it would be one
   string compare.
5. **No test file for `water/path.ts` alone.** `tests/sim/water/` has only `docks.test.ts`.
   The water A* and cache are exercised indirectly (e.g. `docks.test.ts`, `render` ship
   helpers). There is no dedicated `tests/sim/water/path.test.ts`.

### What is missing

- Live boat handler using `findWaterPath` + `WaterPathCache` keyed by `waterMapVersion(state)`.
- `DockBayController` in the live runtime, one controller per `SimContext.fleet`, called from
  `serveLiveStop` for `dock` stops.
- A dock ghost that allows the shore anchor (and shows water tiles in the footprint as
  expected) in `src/main.ts`.
- A `tests/sim/water/path.test.ts` that covers `findWaterPath`, draft limits, cache hits and
  `syncVersion`.

## 4. Air network

### What exists

| Area | Files | Tests |
|---|---|---|
| Airports, kinds, `AirportRunwayController` (RD-020) | `src/sim/air/airports.ts` | in `tests/sim/air/flight.test.ts` |
| Flight legs, range, phase, position (RD-020) | `src/sim/air/flight.ts` | `tests/sim/air/flight.test.ts` |
| UI tool | `src/ui/tools/airportBuild.ts` | `tests/ui/UI-018.test.ts` |
| Render | `src/render/airports.ts` | `tests/render/` |

### What is weak

1. **The plane handler does not use `planFlightLeg`.** `createPlaneMovementHandler`
   (`liveMovement.ts:423-451`) checks range with `flightDistance` and a straight-line path
   from `directPath`. It does not check airport size (`airportSizeOk`, `flight.ts:59-68`) or
   aircraft class (`AIRPORT_KIND_DEFS[kind].maxAircraftClass`), and it never calls
   `planFlightLeg`. So a wide-body jet can use an airstrip, and the phase/timing rules
   (takeoff/cruise/landing ticks, `FLIGHT_RULES`) are not used by the live plane.
2. **No runway or bay queue in the live tick.** `AirportRunwayController`
   (`airports.ts:533-537`, extends `DockBayController`) is not used outside tests.
   `serveLiveStop` never reserves a runway or stand. Planes do not wait in the air as the
   header comment (`flight.ts:11`) describes.
3. **Plane stop entry is the airport anchor tile.** `liveTick.ts:176-181` sets `entryTile` to
   `airport.tile`. `collectLiveStops` also reports `bays: airport.bays` (up to 4,
   `AIRPORT_KIND_DEFS`), while the runway controller caps a runway at 1 movement at a time
   (`airports.ts:535`). The two "bay" meanings (stands vs runway) are not separated in the
   live stop list.
4. **Airport ghost pre-check.** Same `src/main.ts:294-297` water check applies; airports must
   be on flat land, so this is correct for airports.
5. **Render draws a flight straight line; unsupported stops are accepted silently.** If the
   plane handler rejects a leg for range, it sets a waiting alert (`liveMovement.ts:432-437`)
   and retries only when the world version or target changes. This is consistent with other
   modes, but there is no route-level warning before the player buys the plane.

### What is missing

- `planFlightLeg` + `airportSizeOk` in the plane handler, with clear alerts for out-of-range
  and too-small airport.
- `AirportRunwayController` in the live runtime, per-airport runway lock in `serveLiveStop`.
- Separate runway (1 movement) and stand (`bays`) counts in the stop model.

## 5. Cross-cutting wiring

| System | Pure module ready | Used by live tick / `main.ts` | Risk |
|---|---|---|---|
| Road A* + slope + hill power | yes (`roads/pathfinding.ts`) | no (trucks use flat BFS) | trucks climb too much; wrong routes |
| Route path cache | yes (`roads/pathCache.ts`) | no | replans every time; CPU cost |
| Stop bay queues | yes (`roads/queues.ts`) | no | no capacity limit at any stop |
| Flow and congestion | yes (`roads/flow.ts`, `congestion.ts`) | display layer only, no producer | no jams; overlay empty |
| Road upkeep and surfaces | yes (`roads/maintenance.ts`) | no daily tick | no running cost, no upgrade |
| One-way roads | yes (`roads/oneway.ts`) | no | mark saved but ignored |
| Road build tool (RD-012) | yes (`roads/buildTools.ts`, `ui/panels/roadTools.ts`) | no instance in `main.ts` | ghost reasons from RD-012 unused |
| Rail blocks, occupancy, cache | yes (`rail/path.ts`) | planner called without them | trains plan through occupied blocks |
| Rail crossings | yes (`rail/crossings.ts`) | no | lock rule never runs |
| Rail bridges/tunnels in paths | graph views ready | planner uses plain graph | train cannot cross its own bridges |
| Water A* + cache | yes (`water/path.ts`) | boats use private BFS | duplicate logic; no cache |
| Dock bay controller | yes (`water/docks.ts`) | no | ships ignore dock capacity |
| Dock ghost on water/shore hover | RD-019 quote ready | `main.ts` water pre-check answers first | dock reason hidden on water hover |
| Air range, class, phases | yes (`air/flight.ts`) | plane handler checks range only | jet on airstrip; no runway queue |
| Airport runway controller | yes (`air/airports.ts`) | no | any number of planes land together |

## Risks

1. **Trains can enter the same block.** Without `occupancy` and `trainId` in
   `createTrainMovementHandler`, two trains can plan through each other. This is the highest
   gameplay risk on the rail side.
2. **Dock ghost message hides the real reason.** On a water or shore hover, `buildToolPreview`
   answers "Cannot build on water." before `quoteDockPlacement` runs, so a player near a
   coast does not see the real dock reason (depth, berth, money). Check on the live page that
   a dock can still be placed from the land anchor (open question 1).
3. **Truck routes can be invalid for the truck type.** Flat BFS ignores `hillPower`, so a
   weak truck can be sent uphill on a grade above its rating; the drive path then ignores the
   slope completely.
4. **Duplicated pathfinders drift.** The live boat BFS and the RD-019 water A* can disagree
   (draft rule, tie-break, cache version). Each change must be made twice.
5. **No live cost or capacity pressure.** With no bay queues, congestion, upkeep or runway
   locks, network upgrades (multi-bay stop, harbour, regional airport) give little or no
   measurable benefit in play.
6. **Version handling is coarse.** One `ctx.graphVersion` covers road, rail, water, terrain
   and buildings; a single road edit replans every train, boat and plane in the world
   (`liveTick.ts:473`, `stateMachine.ts:684-702`).
7. **Main file size.** `src/main.ts` is 1832 lines and holds all build-tool state
   (`railTool`, `dockTool`, `airportTool`, `railMode`, `dockKind`, `airportKind`) and the water
   pre-check. Each new tool wiring adds to it.

## Best next steps (card-sized proposals)

Ordered by impact for a player in play, with rough size.

1. **S — Wire path cache and grade-aware road path into the live truck** (lane roads).
   `createTruckMovementHandler` calls `findRoadPath` with `hillPower` from the truck type via
   `createPathCache` held on `LiveFleetRuntime`. Add a test where a truck of low hill power
   rejects a steep edge and where a second request hits the cache. Files:
   `src/sim/fleet/{liveMovement,stateMachine,liveTick}.ts`, tests in `tests/sim/fleet/`.
2. **S — Use rail block occupancy and the rail path cache in live trains** (lane roads/rail).
   Add `RailBlockController` and `RailPathCache` to the fleet runtime; pass `occupancy`,
   `trainId`, `cache` to `findTrainPath`. Cache the rail graph by `state.rail.graphVersion`.
   Test: two trains on one block, second train waits or reroutes.
3. **S — Bay queues for truck stops, docks and airports in `serveLiveStop`** (lane fleet).
   Use `requestBay` / `releaseBay` from `roads/queues.ts` keyed by stop id and vehicle id on
   `LiveFleetRuntime`. Release on depart. Test: two trucks at a 1-bay stop, second waits.
   Keep `DockBayController` as a separate card if the stop queue is chosen as the one queue.
4. **S — Use `findWaterPath` + `WaterPathCache` in the live boat handler** (lane water).
   Delete `findLiveWaterPath` and call `findWaterPath(state, from, to, { draft, cache })`;
   `syncVersion(waterMapVersion(state))` at the start of `tickLiveFleet`. Add
   `tests/sim/water/path.test.ts`.
5. **S — Plane size and runway checks in the live plane handler** (lane air).
   Use `planFlightLeg` and `airportSizeOk`; add `AirportRunwayController` per airport in the
   runtime with one runway movement at a time. Test: jet rejected at airstrip; two planes at
   one runway queue.
6. **S — Let the dock quote give the ghost reason on water hover in `src/main.ts`** (lane ui,
   integration). For `tool === 'dock'`, skip the earlier water return and let `dockTool` and
   `quoteDockPlacement` decide; keep the land check for airports and rail. Add a UI test for a
   valid dock ghost on the land anchor and a clear reason on a water hover.
7. **M — Rail crossings and rail bridges/tunnels in live paths** (lane roads/rail).
   Call `requestCrossing` / `releaseCrossing` from the truck and train handlers when a path
   enters or leaves a crossing tile; plan over `bridged` / `tunneled` rail views when spans
   exist. Test: one crossing tile, road and rail alternate.
8. **M — Daily road upkeep and surface-based edge cost** (lane cargo/economy).
   Call `chargeRoadMaintenance` from the day rollover in `tickLiveFleet` (or `core/tick.ts`),
   and read the surface into road edge cost. Test: one day on a paved road charges upkeep.
9. **M — Feed the congestion model and flow tracker from live vehicle steps** (lane roads).
   Record each truck step edge in `createFlowTracker` and `createCongestionModel`, pass
   `getExtraCost` into the road A* edge cost, and show flow in overlays. Test: many trucks on
   one edge make a jammed hint; a longer free route is chosen.
10. **M — Road build tool instance in `main.ts`** (lane ui, integration).
    Create a road tool from `buildTools.ts` and show its ghost via `previewRoadTool`, replacing
    the old `tool === 'road'` branch. Test: ghost cost and reason in `tests/sim/roads/buildTools.test.ts`.
11. **M — One `NetworkVersion` per network** (lane foundation).
    Replace the single `graphVersion` world version with road/rail/water versions so one road
    edit does not replan every mode. Test: a road edit leaves train and boat paths untouched.

## Open questions

1. **Dock hover tile.** The dock anchor is a land tile (`docks.ts:114-123`), and
   `src/main.ts:294-297` rejects every water hover. Check on the live page that a valid dock
   ghost shows on the land anchor next to water, and that a water hover gives a clear reason
   after card 6.
2. **Queue owner.** If both `roads/queues.ts` (`requestBay`) and `DockBayController` are used,
   they must not both hold a bay for the same vehicle. Card 3 should pick one owner for
   docks and airports.
3. **Runway vs stand.** Is an airport's `bays` count stands (planes in service) and a separate
   1-runway limit applies? `AIRPORT_KIND_DEFS` gives 1/2/4 bays for airstrip/regional/
   international, while `AirportRunwayController.registerAirport` caps at 1 movement. Confirm
   which number the player should feel in play.

## Evidence summary

- Tests found: `tests/sim/roads/` has 15 files (graph, pathfinding, pathCache, bridges,
  tunnels, oneway, junctions, stops, queues, flow, congestion, maintenance, surfaces,
  buildTools, trafficSoak); `tests/sim/rail/` has 4; `tests/sim/water/` has 1
  (`docks.test.ts`); `tests/sim/air/` has 1 (`flight.test.ts`); `tests/sim/routes/` has 2;
  `tests/ui/UI-016`, `UI-017`, `UI-018`, `UI-029` cover the build tools.
- No source file is changed by RD-025. This file is the only write path.
