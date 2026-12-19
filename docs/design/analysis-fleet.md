# Live fleet loop analysis — trucks, trains, planes and boats

- Card: `FLT-028` (agent-a3, Account A)
- Type: analysis note only. No source files are changed.
- Method: code reading of the live tick path and its modules, focused fleet tests, and `bun run check` on the card branch.
- Board snapshot at analysis start: 296 cards, 281 accepted, 11 ready (all stage 4 analysis cards), 3 claimed, 1 blocked.

## 1. Executive summary

The live fleet loop exists and runs. `Simulation.tick()` now drives every non-mirror fleet vehicle
through the shared order state machine, real movement handlers for all four modes, stop service,
deliveries, hub transfers, refits, wear, reliability and running costs. Short focused tests prove
the main path for one truck and single trips for trains, boats and planes.

The loop is not yet a complete transport tycoon loop. The weak points are at the edges between the
new live tick and the data it reads:

1. **Cargo and hubs are not saved.** Hub store cargo and cargo trip history live only in memory and
   start empty on load. Cargo on a vehicle comes back fresh with no trip history.
2. **Only legacy truck stops have supply and demand.** Rail stations, docks and airports have no
   local cargo source, no industry acceptance check and no town demand. Non-truck modes depend on a
   truck feeder through a hub. Any cargo can be sold at any stop, which creates a same-stop
   load/sell money loop.
3. **Several accepted fleet systems are library-only.** Auto-replace and maintain-count
   (`runAutoReplace`, `runMaintainCount`), conditional orders (`conditionalOrders.ts`), saved fleet
   views UI and bulk actions (except assign-route) are never called by the live tick or live UI.
4. **Mode rules are thin in live movement.** Trains ignore block occupancy and loaded-wagon hill
   loss. Planes ignore airport size, takeoff/landing time and runway queues. Boats rebuild the
   depth map and BFS on every plan check. Trucks ignore queues, one-ways and the path cache.
5. **Breakdowns and service are disconnected.** A breakdown is a short dwell plus a sticky alert
   string; the vehicle drives again. A paused vehicle can be turned into a dwelling vehicle by a
   reliability incident. Service and refit are only exposed in UI for boats and planes.

Every item below cites concrete files, lines or tests.

## 2. How the live tick runs today

`bun run check` calls `Simulation.tick()`; the game frame loop calls `actions.tick()` in
`src/main.ts:1805-1818`.

1. `src/sim/core/tick.ts:12-71` `tick(ctx)`:
   - advances day/tick counters (`tick.ts:15-24`), charges the legacy single truck running cost
     (`tick.ts:19-23`);
   - runs legacy per-tick production and stop fill (`tick.ts:28-66`);
   - ticks the legacy truck and syncs its mirror vehicle (`tick.ts:68-69`);
   - calls `tickLiveFleet(ctx, mirror, dayRolled)` (`tick.ts:71`).
2. `src/sim/fleet/liveTick.ts:420-498` `tickLiveFleet`:
   - `advanceRefits(state)` every tick (`liveTick.ts:430`);
   - adds 1 age tick to every unit of every non-mirror vehicle (`liveTick.ts:433-435`);
   - on day rollover: running cost (`liveTick.ts:438-447`), `applyVehicleWear` (`liveTick.ts:449-454`),
     `runReliabilityCheck` (`liveTick.ts:455-461`);
   - ages hub store cargo (`liveTick.ts:464-467`);
   - builds the stop list with `collectLiveStops` (`liveTick.ts:95-187`, call at `469-478`);
   - runs `tickFleet(vehicles, fleet, runtime.machines, world, options)` with
     `DEFAULT_MOVEMENT_HANDLERS` and `createLiveStopService` (`liveTick.ts:479-487`);
   - updates mileage from tile movement after the tick (`liveTick.ts:489-497`).
3. `src/sim/fleet/stateMachine.ts:220-372` `tickVehicle`:
   - resolves the vehicle's current order against the route plan (`resolveOrder`, `570-614`);
   - plans a leg through the handler (`planLeg`, `757-856`), drives or dwells (`driveTick` `631-743`,
     `dwellTick` `906-1001`), and calls the stop service on arrival (`arriveAtStop`, `858-904`).
4. Movement handlers: truck `stateMachine.ts:1161-1249`; train, boat and plane
   `src/sim/fleet/liveMovement.ts:231-451`; all bundled in `DEFAULT_MOVEMENT_HANDLERS`
   (`stateMachine.ts:1252-1256`).
5. Stop service: `liveTick.ts:304-404` `serveLiveStop` bridges the state machine to
   `serveHubStop` (`src/sim/fleet/transfer.ts:309-619`), syncs cargo back to the units and books
   delivery income to the ledger (`liveTick.ts:254-270`).

Runtime-only state lives on `SimContext.fleet` (`src/sim/core/state.ts:28-33`, `createLiveFleetRuntime`
`liveTick.ts:68-76`) and is reset by `loadSimState` (`core/state.ts:117-127`).

## 3. Loop stage scorecard

| Stage | Status | Main evidence |
|---|---|---|
| Purchase | Works at matching depots; UI panels for all modes | `actions.ts:446-493`, `main.ts:340-355`, `ui/panels/buyVehicle.ts:310-360`, `ui/hud.ts:45-98` |
| Routes and orders | Shared plans and order rules work; ghost expiry and conditional orders not wired | `stateMachine.ts:570-614`, `routes/plans.ts:339-348`, `orders.ts:54-115` |
| Movement: truck | Works on roads; no queues, one-way or path cache | `stateMachine.ts:1161-1249`, `pathfinding.ts` |
| Movement: train | Works on rail graph; no block occupancy, raw loco hill only | `liveMovement.ts:224-276` |
| Movement: boat | Works on water depth; depth map and BFS rebuilt per call, no dock check | `liveMovement.ts:279-421` |
| Movement: plane | Direct tile line; no airport size, runway queue, takeoff/landing ticks | `liveMovement.ts:423-451` |
| Stop service | Runs for every mode; supply/demand and cargo class rules incomplete | `liveTick.ts:278-404`, `transfer.ts:309-619` |
| Deliveries | Paid and booked to ledger; distance/time basis has gaps | `liveTick.ts:254-270`, `liveTick.ts:325-343`, `cargo/payments.ts:200-252` |
| Hub transfers | Transfer/load/sell and aging work; store is not saved | `transfer.ts:388-430`, `631-667`, `liveTick.ts:55-76` |
| Running costs | Charged daily for all modes; paused pays half; not in ledger | `liveTick.ts:438-447` |
| Refits | Advance every tick; no UI for trucks/trains; stale runtime capacity | `refit.ts:705-805`, `liveTick.ts:430`, `ui/panels/trainDepot.ts:37-49` |
| Wear | Applied daily from age and movement distance | `liveTick.ts:449-454`, `service.ts:342-404` |
| Reliability / breakdowns | Daily deterministic roll works; breakdown is a short dwell; paused conflict | `service.ts:483-597`, `stateMachine.ts:906-1001`, `1038-1041` |
| Auto-replace | Library complete, never called by live tick or UI | `autoReplace.ts:1486-1718`, grep shows no callers in `src` |
| Alerts | Grouped alert engine wired to alert center; live stop data incomplete; skip recovery does not stick | `alerts.ts:593-723`, `ui/panels/fleetWiring.ts:230-262`, `395-412` |

## 4. What exists and works

### 4.1 Purchase, sell, clone

- `buyVehicle`, `checkBuyVehicle`, `sellVehicle`, `checkSellVehicle`, `cloneVehicle`,
  `checkCloneVehicle` in `src/sim/fleet/actions.ts:434-592`. They check transport kind, depot kind,
  funds, route transport and group. A train consist sums loco and wagon prices (`actions.ts:372-387`).
- The live dealer host opens a matching depot panel from the map (`main.ts:340-355`) and the
  picker buys through `buyVehicleAtTile` (`src/ui/panels/buyVehicle.ts:310-360`). Dedicated panels
  exist for train depots, boatyards and hangars (`src/ui/hud.ts:45-98`); rail depot, dock/airport
  build tools are wired in `main.ts:272-276` and covered by `tests/ui/UI-029.test.ts`.
- Sell and clone run from the fleet panel (`fleetWiring.ts:347-391`). Resale is per unit
  (`actions.ts:123-137`); `src/sim/economy/resale.ts:237-293` adds the ECO-004 model.
- Tests: `tests/sim/fleet/actions.test.ts`, `tests/sim/fleet/FLT-018.test.ts:225-320`,
  `tests/fleet/FLT-026.test.ts`, `tests/ui/UI-029.test.ts:275-310`.

### 4.2 Routes, orders and groups

- Shared route plans with order IDs, group shared orders, route templates and draft edits:
  `src/sim/routes/plans.ts`, `src/sim/routes/manager.ts`, `src/sim/routes/draftEdits.ts`,
  `src/sim/fleet/groups.ts`. The order editor wires live route and vehicle editing
  (`src/ui/panels/orderWiring.ts:189-223`, `356-416`).
- Order rules (`load`, `full`, `noLoad`, `skip`, `wait`, `transfer`) are defined once in
  `src/sim/fleet/orders.ts:54-115` and executed by `src/sim/fleet/transfer.ts:309-619`.
- The live state machine reconciles each vehicle by order ID, survives route edits, stop moves and
  graph version changes, and replans per handler (`stateMachine.ts:570-856`).
- Tests: `tests/sim/fleet/orders.test.ts`, `stateMachine.test.ts`, `groups.test.ts`,
  `tests/sim/routes/manager.test.ts`, `tests/ui/UI-022.test.ts`.

### 4.3 Movement handlers

- Truck: BFS over `world.roads` via `findPath` (`stateMachine.ts:1161-1230`), path reuse check on
  version change (`1232-1249`).
- Train: `getRailGraph(state)` + `findTrainPath` from the vehicle tile to the stop entry tile
  (`liveMovement.ts:231-276`). Uses the slowest unit speed (`fleetVehicleSpeed`, `liveMovement.ts:76-85`).
- Boat: water depth map from heights (`liveMovement.ts:279-317`), BFS per ship draft to the stop
  entry tile (`325-372`), `isPathUsable` re-checks depth ahead (`403-420`).
- Plane: direct line from vehicle tile to stop entry tile (`directPath`, `202-222`), Euclidean range
  check against `airType.range` (`liveMovement.ts:423-435`, `air/flight.ts:51-56`).
- Tests: `tests/sim/fleet/FLT-025.test.ts` drives `Simulation.tick` for a moving train, boat and
  plane; `tests/sim/rail/path.test.ts`, `tests/sim/water/docks.test.ts`,
  `tests/sim/air/flight.test.ts` cover the underlying graphs.

### 4.4 Stop service, deliveries, hub transfers

- `serveLiveStop` (`liveTick.ts:304-404`) calls `serveHubStop` with order rule, stop id, hubs, a
  travel leg, local supply and refill, then writes cargo back to units and books payment.
- Hub membership is derived from stop positions (`src/sim/routes/hubs.ts:53-135`, link distance 4
  from `CATCHMENT_RULES.hubLinkDistance`). Transfer unloads without pay and keeps amount, age and
  source (`transfer.ts:388-411`); hub store cargo ages and spoils (`transfer.ts:631-667`).
  `collectLiveStops` excludes boatyards and hangars from stops and hubs (`liveTick.ts:95-187`).
- Payment uses the shared engine (`src/sim/cargo/payments.ts:200-252`): class multiplier,
  suitability multiplier, freshness, time factor and delivery fee.
- Delivery income adds cash and writes a `delivery` ledger entry (`liveTick.ts:254-270`,
  `ledger.ts:276-297`, `recordCashEntry` `269-297`).
- Tests: `tests/sim/fleet/transfer.test.ts`, `tests/sim/fleet/FLT-025.test.ts` (truck delivery and
  rail-road hub transfer), `tests/sim/fleet/FLT-027.test.ts`.

### 4.5 Running costs, wear, reliability, breakdowns

- Daily running cost uses `LIVE_VEHICLE_REGISTRY` for every unit type (`liveMovement.ts:36-55`,
  `87-97`); paused pays half (`liveTick.ts:442-447`).
- Wear: `getUsageWear` / `applyVehicleWear` (`service.ts:342-404`), driven by age ticks and real
  tile movement tracked in `dayDistance` (`liveTick.ts:449-454`, `489-497`).
- Reliability: per-unit base reliability times condition, weakest unit wins (`service.ts:406-430`);
  daily deterministic roll `getReliabilityRoll(seed, vehicleId, day)` (`service.ts:483-495`),
  applied in `runReliabilityCheck` (`service.ts:559-596`). Breakdown sets `BREAKDOWN_ALERT`
  (`service.ts:92`, `497-557`); the state machine keeps that alert sticky (`stateMachine.ts:1038-1041`).
- Tests: `tests/sim/fleet/service.test.ts`, `tests/sim/fleet/FLT-025.test.ts:293-343`,
  `tests/sim/fleet/FLT-027.test.ts:194-324`.

### 4.6 Refits

- `startRefit` / `checkRefitVehicle` / `advanceRefits` (`refit.ts:684-805`), rules at `refit.ts:55-66`.
  `advanceRefits` is called every live tick (`liveTick.ts:430`). Jobs live in the optional state
  field `refits` (`refit.ts:18-30`, `78-95`). UI: boatyard and hangar panels call `startRefit`
  (`shipDealer.ts:81`, `aircraftDealer.ts:257`).
- Tests: `tests/cargo/...` no; `tests/vehicles/VEH-006.test.ts` and
  `tests/sim/fleet/FLT-025.test.ts:258-292` (paid refit finishes at its ready tick).

### 4.7 Alerts and recovery

- `buildFleetAlerts` groups 11 alert kinds (`alerts.ts:29-56`, `593-723`) by cause, route and stop.
  `recoverVehicle` supports `replan`, `skip` and `release` without touching cargo (`alerts.ts:898-926`).
- The alert center panel consumes the grouped report (`src/ui/panels/alerts.ts:434`) and is mounted
  from `main.ts:1767`; recovery is called from `fleetWiring.ts:523-526`.
- Tests: `tests/sim/fleet/alerts.test.ts`, `tests/ui/UI-021.test.ts:347-383`,
  `tests/fleet/FLT-026.test.ts`.

## 5. Findings

Severity: H = breaks the loop or allows an exploit; M = missing rule or wrong result in normal
play; L = rough edge or cleanup.

### F1 — Hub cargo and trip history are not saved (H)

Evidence: `LiveFleetRuntime` and `createLiveFleetRuntime` keep `transferWorld`, `transferVehicles`,
`machines`, `lastVisit` and `dayDistance` in memory only (`liveTick.ts:55-76`). `loadSimState`
replaces the runtime and resets it (`core/state.ts:117-127`). `ensureTransferVehicle` re-creates
in-transit lots from unit cargo with `ageTicks: 0`, `sourceId: null` and empty trip history
(`liveTick.ts:204-241`). The FLT-025 test asserts the world starts empty on load
(`tests/sim/fleet/FLT-025.test.ts:344-443`).

Effect: hub store cargo disappears on save/load; cargo in transit loses age, source and trip legs.
Freshness and lateness reset, so a save/load cycle refreshes cargo value and time factor. A train
with mixed cargo beyond its carrier unit count loses the extra cargo types on reload because
`syncVehicleCargo` writes one type per carrier (`liveTick.ts:243-252`).

### F2 — Only legacy truck stops supply cargo; other stops have no demand (H)

Evidence: `localSupplyAt` searches `state.stations` (truck stops) and needs `station.industryId`
(`liveTick.ts:278-302`). `collectLiveStops` sets `industryId: null` for rail stations, docks and
airports (`liveTick.ts:132-180`). The legacy tick fills waiting cargo only for stations linked to an
industry with `outputCargoId` (`core/tick.ts:44-66`). `serveLiveStop` passes `acceptFromVehicle:
isDwell ? [] : null` (`liveTick.ts:361`), so every arrival sells all cargo at any stop; there is no
industry acceptance or town-demand check.

Effect: trains, ships and planes can only get cargo through a hub fed by trucks. Grain can be sold
at a rail station, dock, airport, or the farm stop that produced it. `full` waits only when the
stop is a producer truck stop and vehicle capacity is at most `SETTINGS.stopCargoCap` (10)
(`liveTick.ts:344-353`; `settings.ts:23`); larger trucks, trains, ships and planes never wait for a
full load, and hub stores never trigger refill, against FLT-015 §8.2.

### F3 — Cargo class, per-unit capacity and stop acceptance are not enforced at stop service (H)

Evidence: the transfer vehicle is created with `capacity: vehicleCapacity(vehicle)` (a single sum
over units) and `accepts: null` (`liveTick.ts:204-241`). `serveHubStop` filters only by order cargo
id and `accepts` (`transfer.ts:290-300`, `463-525`). Cargo compatibility is only priced after the
fact with the unsuitable multiplier 0.5 (`payments.ts:240-243`; `costs.ts:47-51`).
`syncVehicleCargo` assigns cargo entries to carrier units without checking the unit's class or
capacity (`liveTick.ts:243-252`).

Effect: an open wagon can haul chilled goods, a tanker can carry grain, and a consist can load up to
the sum of all wagons while displaying cargo beyond one wagon's capacity. Suitability checks pass if
any one unit can carry the class (`payments.ts:138-146`). Two or more cargo types on one train can
exceed the carrier unit count and lose data on reload (see F1).

### F4 — Same-stop load/sell loop pays free money; live legs use Manhattan stop distance (H)

Evidence: `serveLiveStop` records a leg per visit. After the first visit the leg distance is the
Manhattan distance between the previous stop tile and the current stop tile, not the path length
(`liveTick.ts:325-343`). Payment has a fixed delivery fee 140 and a minimum distance of 1 tile
(`payments.ts:219-238`; `costs.ts:25-29`, `47`). At a stop visited twice, distance 0 becomes
effective distance 1 and a 4-tick dwell is shorter than the ideal time for 1 tile at any vehicle
speed, so the time factor is 1.2. An order list that unloads and reloads at the same producer stop
(e.g. two orders at the same stop, or a hub transfer/load pair) pays the fee plus full distance-1
rate per load without moving.

Effect: money loop at one stop; long detours on rail, water or air routes are undercounted because
Manhattan distance ignores the route shape. First-visit legs use path length and `vehicle.tripTicks`
(`liveTick.ts:335-338`), so the first leg uses a different rule than later legs.

### F5 — Reliability incidents conflict with pause and do not stop a broken-down vehicle (H)

Evidence: `applyReliabilityIncident` skips only `servicing` and `sold` (`service.ts:524-527`). A
paused vehicle that gets a delay or breakdown becomes `dwelling` with a path cleared (`service.ts:529-552`),
and the next tick the state machine resumes it because `dwelling` is processed (`stateMachine.ts:906-1001`).
A breakdown stores `dwellTicks` from 1 to 18 ticks (`service.ts:73-74`, `450-461`) and sets
`BREAKDOWN_ALERT`; after the dwell the vehicle replans the same order and keeps driving, while the
alert string stays forever (`stateMachine.ts:922-936`, `1038-1041`). `serviceVehicle` requires the
vehicle to be `idle`, `paused` or `waitingForRoute` and parked at a matching depot
(`service.ts:771-786`, `isAtDepot` `698-704`); the legacy truck is refused (`service.ts:754-759`).
No live order or action sends a routed vehicle to a depot, and no UI calls service for trucks or
trains (see F8). `runReliabilityCheck` is wrapped in a single try/catch (`liveTick.ts:455-461`), so
one bad vehicle or unknown type silently skips the daily check for the whole fleet.

Effect: paused vehicles do not stay paused; breakdowns slow a vehicle for a few seconds instead of
requiring repair; the breakdown alert cannot be cleared through the live UI for trucks and trains.

### F6 — Fleet recovery uses a throwaway machine store; skip does not stick (H)

Evidence: `FleetWiringController.recoverVehicle` calls `recoverVehicle(this.sim.fleet,
createMachineStore(), world, ...)` (`src/ui/panels/fleetWiring.ts:395-412`), not the live
`sim.liveFleetRuntime.machines`. `skip` calls `setVehicleOrderIndex` (`alerts.ts:861-896`), which
clears the machine record only when the passed store has one (`stateMachine.ts:463-510`; the live
machine has `currentOrderId` set). On the next tick `resolveOrder` follows
`machine.currentOrderId` when that order is still valid (`stateMachine.ts:587-593`), so the vehicle
returns to the order it was told to skip. The window/route recovery test only checks that the call
returns ok (`tests/ui/UI-021.test.ts:347-383`); `tests/fleet/FLT-026.test.ts` checks handlers only.

Effect: the Skip fix in the alert center works for one tick then reverts. Replan mostly works
because the leg is rebuilt, but the live machine bookkeeping is not updated.

### F7 — Alert center has no live mode-stop data and no breakdown kind (M)

Evidence: `alertInput()` builds `fleet.stops` from `sim.fleet.stops` (`fleetWiring.ts:230-244`),
and `getFleetFromGameState` maps only legacy truck stops (`state.ts:175-194`). Rail stations, docks
and airports never reach `buildFleetAlerts` with `airportClass`, `depth`, `maxGrade`, `cargoWaiting`,
`storageCapacity` or `storedUnits` (`alerts.ts:111-135`); the mode and full-stop checks skip when
those fields are missing. `FLEET_ALERT_KINDS` (`alerts.ts:29-42`) has no breakdown or needs-service
kind; breakdowns appear only as the raw vehicle alert string through `listFleetAlerts`
(`summary.ts:37-50`). Low-condition does exist (`alerts.ts:44-56`).

Effect: mode alerts for range, airport size and draft, and stop-capacity alerts are effectively dead
in the live alert center. Breakdowns do not show as grouped alerts or offer a recovery fix.

### F8 — Service and refit have no UI for trucks and trains (M)

Evidence: `src/ui/panels/trainDepot.ts:37-73` exposes only `buyTrain`. `shipDealer.ts:70-92` and
`aircraftDealer.ts:250-264` wire buy, refit and service. Road depots open the shared buy picker
(`main.ts:340-355`, `buyVehicle.ts:310-360`) with no service or refit action. The fleet panel wires
focus, follow, orders, route assign, clone and sell only (`fleetWiring.ts:123-144`, `347-391`).
`applyBulkFleetAction` supports `refit`, `sendToDepot`, `pause`, `resume` and `setAutoReplace`
(`bulk.ts:59-69`) but the live UI calls it only for `assignRoute` (`fleetWiring.ts:326`).

Effect: players cannot service a truck or train, cannot refit a truck, and cannot send a fleet
vehicle to a depot, so breakdown alerts stick (F5) and wear only goes down.

### F9 — Auto-replace and maintain-count are not wired to the live tick or UI (M)

Evidence: `runAutoReplace` (`autoReplace.ts:1486-1600`) and `runMaintainCount` (`1601-1719`)
have no callers in `src` outside their module (verified by repository search). The rule book lives on
the optional state field `autoReplace` (`autoReplace.ts:33-35`, `156`, `798-810`). `validateAutoReplace`
is not called by save validation or the tick. No UI panel calls `addAutoReplaceRule`,
`addMaintainCountRule` or the run functions. Tests cover the library only
(`tests/sim/fleet/autoReplace.test.ts`, `tests/sim/fleet/FLT-022` bulk tests).

Effect: FLT-009 auto-replace and maintain-count exist but never run in live play. Rules written to
the optional field are kept through save/load without validation (see F14).

### F10 — Conditional orders are library-only (M)

Evidence: `src/sim/fleet/conditionalOrders.ts` exports program validation (`399-475`), evaluation
(`484-521`), order resolution (`523-611`), simulation helpers (`613-674`) and editor rows
(`707-740`). No file in `src` imports it (repository search). `getEffectiveOrdersForVehicle`
(`plans.ts:339-348`) does not read conditional programs, and `orderWiring.ts` has no conditional
editor hooks. Tests: `tests/sim/fleet/conditionalOrders.test.ts` only.

Effect: FLT-011 conditional orders cannot be used in live play.

### F11 — Train live movement ignores block occupancy and loaded hill (M)

Evidence: `trainHillPower` returns the locomotive `hill` only (`liveMovement.ts:224-229`). The FLT-015
rule lowers effective hill by loaded wagons beyond `pullFree` (`docs/design/fleet.md` §3.2). The rail
pathfinder accepts `occupancy` and `trainId` (`src/sim/rail/path.ts:374-399`), and the rail graph
has block and crossing modules (`src/sim/rail/graph.ts`, `crossings.ts`, `bridges.ts`), but the live
handler passes only `{ hillPower }` (`liveMovement.ts:235-247`). No block reservation exists in the
live tick; `tickFleet` moves vehicles one after another with no occupancy check.

Effect: two trains can occupy the same block or tile; a heavy loaded train keeps its empty hill
rating; rail crossing rules from `RD-017` are not applied to live trains.

### F12 — Plane and boat live movement are simplified (M)

Planes: `directPath` steps once per tile on the longer axis (`liveMovement.ts:202-222`), so travel
time uses Chebyshev distance while range uses Euclidean `flightDistance` (`air/flight.ts:51-56`).
`createPlaneMovementHandler` has no takeoff or landing ticks (FLT-015 §3.2 uses 10 + 10), no 30-tick
ground dwell, no runway occupancy queue, and no minimum airport size check. `airportSizeOk`
(`air/flight.ts:58-70`) and the airport kind defs (`src/sim/air/airports.ts`) exist but are not used.
The handler accepts any stop; the FLT-025 test lands a plane at a truck stop
(`tests/sim/fleet/FLT-025.test.ts:524-553`).

Boats: `liveWaterDepths` rebuilds the full depth map on every `planLeg` and `isPathUsable` call
(`liveMovement.ts:279-317`), and `findLiveWaterPath` runs a fresh BFS per call (`325-372`). The
depth map is not cached by a water version, and the dock access rules in `src/sim/water/docks.ts`
(dock kind, `maxDraft`, footprint) are not checked by the live handler. A boat route can name any
stop whose entry tile is water.

Effect: plane economics and airport rules are not enforced; boat replanning costs O(map²) per
vehicle per plan, which will dominate tick time on large maps with many ships.

### F13 — Truck live handler ignores road features built for trucks (M)

Evidence: the live truck handler uses plain `findPath` on `world.roads`
(`stateMachine.ts:1161-1230`; `src/sim/pathfinding.ts`). `src/sim/roads/queues.ts`, `oneway.ts`,
`congestion.ts`, `flow.ts`, `pathCache.ts`, `stops.ts` (multi-bay) and `townStops.ts` have no
importers in `src` (repository search), though their cards are accepted and tested
(`tests/sim/roads/*.test.ts`). Live truck stops always have `bays: 1`
(`liveTick.ts:101-119`); rail, dock and airport entries use their record bays but the state machine
does not queue by bay.

Effect: one-way streets, queues, congestion, multi-bay stops and path caching do not affect live
fleet trucks. Fleet growth costs one BFS per replan per truck.

### F14 — Refit completion can break the tick and leaves stale runtime capacity (M)

Evidence: `tickLiveFleet` calls `advanceRefits(state)` without try/catch (`liveTick.ts:430`).
`advanceRefits` throws on a malformed job (`refit.ts:775-790`). `validateRefits`
(`refit.ts:807-905`) and `validateAutoReplace` (`autoReplace.ts:1721+`) are never called by save
validation (`src/sim/save/v14.ts`, `v13.ts`, `v8.ts`); v8 returns the parsed object with extra root
fields intact (`v8.ts:371`). Separately, `ensureTransferVehicle` caches capacity on first use
(`liveTick.ts:233-236`) and nothing refreshes the runtime transfer vehicle after a refit changes
unit types (`refit.ts:772-805`).

Effect: a bad optional `refits` or `autoReplace` field in a save passes validation and then throws
inside `Simulation.tick` every tick, or leaves the fleet with stale load limits after a refit.

### F15 — Ghost order timers never advance for fleet routes (M)

Evidence: `advanceGhostTimers` (`plans.ts:435-452`) has no caller in `src`. Removing a truck stop
marks only the legacy truck orders as ghost (`core/systems.ts:677-678`); route orders stay active.
When the stop is missing, `planLeg` sets `waitingForRoute` with "Stop missing..." and retries only
when target or version changes (`stateMachine.ts:757-836`, `350-365`).

Effect: a fleet vehicle on a route whose stop was removed waits forever with no expiry and no
automatic order invalidation, unlike the legacy truck's 300-tick ghost grace.

### F16 — Running costs do not reach the ledger; cash and route finance drift (M)

Evidence: on day rollover `tickLiveFleet` does `state.money -= cost; vehicle.runningCostTotal += cost`
with no ledger entry (`liveTick.ts:440-447`). The legacy truck does the same (`core/tick.ts:19-23`).
`recordRunningCost` exists (`ledger.ts:383`) but only rivals call it (`src/sim/rivals/company.ts:747`).
Route finance is computed from the ledger (`src/sim/routes/manager.ts:19-22`, `444`, `634-637`), and
`reconcileCash` compares cash with ledger totals (`ledger.ts:574`). Unit costs are fractional
(e.g. `city_van` 1.5/day, `src/data/vehicles/base.ts`), so `state.money` becomes fractional even
though the design says integer dollars.

Effect: route P&L shows delivery income without live running costs; cash reconciliation drifts;
money carries fractions.

### F17 — Saved fleet views, bulk actions and milestones are partly wired (L)

Evidence: `src/ui/panels/fleetViews.ts` exports saved-view helpers and `getFleetViews`
(`state.ts:547-556`), but no live panel imports it (only `tests/sim/fleet/bulk.test.ts`). Bulk
actions in the UI are limited to `assignRoute` (F8). `src/sim/fleet/milestoneHooks.ts` has no
importers in `src` (repository search), so milestone counters are not updated through that module
by fleet purchases or deliveries in the live loop.

Effect: accepted FLT-022 features are library-only in live play; progression hooks need a check in
a follow-up card.

### F18 — No real-handler live soak; per-stop work is uncached (M)

Evidence: the 10-year soak tests use stub handlers and call `serveHubStop` directly
(`tests/fleet/FLT-023.test.ts:1-60`, `676`; `tests/fleet/FLT-013.test.ts:829`); they do not drive
`Simulation.tick` or `liveMovement.ts`. `headless.ts` builds one legacy truck plus mirror-route
trucks only (`src/sim/headless.ts:230-280`) and ticks through `actions.tick()`
(`headless.ts:318`). `scripts/balance.ts:39-52` uses reference lane costs and stand-in profiles.
Every live tick rebuilds `collectLiveStops` (all stops and definitions, `liveTick.ts:469-478`), and
every stop visit calls `deriveHubs` over all stops, which is O(S²) (`liveTick.ts:317-322`,
`hubs.ts:53-135`). `scripts/perf.ts` and `FLT-014` measure fleet actions, not the live tick with
real handlers.

Effect: there is no measurement of the live tick at 100+ mixed vehicles with real movement
handlers, hubs and reliability. Hub derivation per stop visit and stop list rebuild per tick are
the first costs to grow with fleet size.

## 6. Mode-by-mode view

### Trucks

- Works: purchase at road tile (legacy single truck) or road depot (fleet vehicle), routes, all
  five base order rules, delivery payment, wear, daily cost, refit helper, clone/sell UI.
- Weak: live handler ignores road queues, one-ways, congestion, path cache and multi-bay stops
  (F13). Fleet truck service/refit has no UI (F8). Same-stop load/sell loop (F4). Cargo class and
  capacity not enforced (F3). Legacy mirror truck is excluded from live tick and cannot be
  serviced or refitted; selling it through the fleet panel clears `state.truck`
  (`actions.ts:505-513`).

### Trains

- Works: rail graph pathfinding, movement along the graph, consist buy/consume rules, hub load and
  sell, daily cost across loco and wagons (`liveMovement.ts:87-97`), refit completion, wear and
  reliability per unit.
- Weak: no block occupancy or crossing rules (F11); loaded-wagon hill effect missing (F11); no
  service or refit UI in the train depot (F8); no local station supply or industry acceptance (F2);
  `full` never waits (F2); mixed-wagon class rules not enforced (F3); action capacity stale after
  refit (F14).

### Planes

- Works: direct point-to-point movement, Euclidean range check, purchase and refit/service in the
  hangar panel (`aircraftDealer.ts:250-264`), delivery payment with class rules, reliability.
- Weak: no airport size check, takeoff/landing time, ground dwell or runway queue (F12); can use
  any stop kind (F12); no local airport supply or demand (F2); `full` never waits (F2).

### Boats

- Works: water depth map and water BFS, draft check, purchase, refit and service in the boatyard
  panel (`shipDealer.ts:70-92`), deliveries, reliability.
- Weak: depth map and BFS rebuilt per plan and per path check, no route/water-version cache (F12);
  dock kind and `maxDraft` rules not checked by the live handler (F12); no dock supply or demand
  (F2); `full` never waits (F2).

## 7. Top risks

1. Money exploit at one stop (F4) and any-stop sale (F2) make the live economy trivially farmable.
2. Save/load deletes hub cargo and refreshes in-transit cargo (F1) and can reopen stale capacity
   after refits (F14).
3. Breakdown alert is permanent in the UI for trucks and trains and does not stop the vehicle (F5,
   F8).
4. Skip recovery reverts on the next tick (F6), so the alert center can lie to the player.
5. Several accepted cards are dead in live play (conditional orders F10, auto-replace F9, saved
   views and most bulk actions F17, road queues F13) and risk being reported as "done" while the
   player sees none of it.
6. Live tick scaling is unmeasured with real handlers; per-stop hub derivation and per-tick stop
   list rebuild will show up first at 100+ vehicles (F18).

## 8. Test evidence map

| Test file | What it proves | What it does not cover |
|---|---|---|
| `tests/sim/fleet/FLT-025.test.ts` | Live tick: routed truck delivery + ledger, refit completion, day-rollover cost/wear/breakdown, rail-road hub transfer with truck and train, single trips for train, boat, plane | Save/load of hub cargo; stop rules beyond `load`/`noLoad`/`transfer`; multi-vehicle trips; class/capacity rules; same-stop loop |
| `tests/sim/fleet/FLT-027.test.ts` | Daily running cost for all modes (via registry), mid-drive breakdown and delay hold then replan, `collectLiveStops` drops boatyards and hangars | Paused vehicle incident; breakdown clearing; depot return |
| `tests/sim/fleet/transfer.test.ts` | `serveHubStop` rules, hub store aging, lot history, rival exclusion, no double pay | Live tick wiring and stop data |
| `tests/sim/fleet/alerts.test.ts` | 11 alert kinds, grouping, recovery cargo preservation | Live machine store, live stop data, breakdown kind |
| `tests/sim/fleet/autoReplace.test.ts` | Rule evaluation, replacement scopes, maintain-count, ledger balance | Live tick scheduling and UI |
| `tests/sim/fleet/conditionalOrders.test.ts` | Program validation, evaluation, editor rows | Live order resolution |
| `tests/sim/fleet/service.test.ts` | Wear, reliability rolls, service pricing/refusals, breakdown application | Live tick paused/breakdown interaction |
| `tests/sim/fleet/stateMachine.test.ts`, `orders.test.ts`, `actions.test.ts`, `groups.test.ts` | Shared plans, order rules, buy/sell/clone, groups | Live tick integration |
| `tests/fleet/FLT-013.test.ts`, `FLT-023.test.ts` | 10-year mixed fleet soak with stub handlers, ledger and save round-trip, balance report | Real `Simulation.tick`, real `liveMovement.ts`, hub aging in tick |
| `tests/ui/UI-021.test.ts`, `UI-022.test.ts`, `UI-029.test.ts`, `tests/fleet/FLT-026.test.ts` | Fleet/route/alert panel wiring, order editor, dealer panels, recovery handlers | Skip persistence, service/refit UI for trucks/trains |

## 9. Best next steps (order)

1. Close the exploits first: stop acceptance and cargo class/capacity rules (F2, F3) and the
   same-stop payment loop plus path-based leg distance (F4).
2. Fix live state correctness: paused vs reliability (F5), recovery machine store (F6), ghost
   timers (F15).
3. Decide save policy for runtime cargo (F1) and validate optional `refits`/`autoReplace` fields
   (F14).
4. Wire or re-scope the library-only systems: service/refit UI (F8), auto-replace (F9),
   conditional orders (F10), saved views and bulk actions (F17).
5. Bring mode rules up to the FLT-015 design: train blocks and loaded hill (F11), plane flight
   profile and airport rules, boat caching and dock checks (F12), truck queues and caching (F13).
6. Add live-loop soak and timing with real handlers and cached stops/hubs (F18), and book running
   costs to the ledger (F16).

## 10. Card-sized next-step proposals

IDs are proposals only; taskmasters assign the next free IDs and final `write_paths`. All proposals
add focused tests and keep `bun run check` passing. Sizes are rough.

| # | Proposal | Size | Proposed write paths | Depends on |
|---|---|---|---|---|
| P1 | Stop same-stop pay loop and price live legs by driven path length | S | `src/sim/fleet/liveTick.ts`, `tests/sim/fleet/FLT-025.test.ts` | — |
| P2 | Enforce cargo class, per-unit capacity and stop acceptance in live stop service | M | `src/sim/fleet/liveTick.ts`, `src/sim/fleet/transfer.ts`, `tests/sim/fleet/FLT-025.test.ts` | P1 |
| P3 | Give rail stations, docks and airports local supply and industry demand; pass hub store to `full` refill | L | `src/sim/fleet/liveTick.ts`, `src/sim/routes/hubs.ts`, `tests/sim/fleet/FLT-025.test.ts` | P2 |
| P4 | Persist live fleet cargo state (hub store, trip legs, lot age) in save v15 | L, integration | `src/sim/fleet/liveTick.ts`, `src/sim/fleet/fleetRuntimeSave.ts` (new), `src/sim/save/v15.ts` (new), `src/sim/core/state.ts`, `tests/save/*` | P2, P3 |
| P5 | Fix paused reliability incidents, scale breakdown hold and add a return-to-depot order or action | M | `src/sim/fleet/service.ts`, `src/sim/fleet/stateMachine.ts`, `src/sim/fleet/liveTick.ts`, `tests/sim/fleet/FLT-027.test.ts` | — |
| P6 | Use the live machine store in fleet recovery and prove skip/replan persistence | S | `src/ui/panels/fleetWiring.ts`, `tests/ui/UI-021.test.ts` | — |
| P7 | Feed real stops (all modes with mode data) and a breakdown alert kind to `buildFleetAlerts` | M | `src/ui/panels/fleetWiring.ts`, `src/sim/fleet/alerts.ts`, `src/sim/fleet/state.ts`, `tests/sim/fleet/alerts.test.ts` | P6 |
| P8 | Add service and refit controls for trucks and trains (road depot and train depot panels, fleet actions) | M | `src/ui/panels/trainDepot.ts`, `src/ui/panels/buyVehicle.ts`, `src/ui/panels/fleetWiring.ts`, `tests/ui/UI-016.test.ts`, `tests/ui/UI-029.test.ts` | P5 |
| P9 | Validate `refits`, `autoReplace` and `fleetViews` in save v14/v15 validation; refresh runtime transfer vehicle after refit | M | `src/sim/save/validate.ts`, `src/sim/save/v14.ts`, `src/sim/fleet/liveTick.ts`, `src/sim/fleet/refit.ts`, `tests/save/*` | — |
| P10 | Run auto-replace and maintain-count from the live tick day rollover, with rule book validation and a minimal UI entry | M | `src/sim/fleet/liveTick.ts`, `src/sim/fleet/autoReplace.ts`, `src/ui/panels/fleetPanel.ts`, `tests/sim/fleet/autoReplace.test.ts`, `tests/sim/fleet/FLT-027.test.ts` | P9 |
| P11 | Resolve conditional orders in the live order flow or mark them not implemented in UI and docs | M | `src/sim/fleet/stateMachine.ts`, `src/sim/fleet/conditionalOrders.ts`, `src/sim/routes/plans.ts`, `src/ui/panels/orderWiring.ts`, `tests/sim/fleet/conditionalOrders.test.ts` | — |
| P12 | Train live movement: block occupancy reservation, crossing rule and loaded-wagon effective hill | M | `src/sim/fleet/liveMovement.ts`, `src/sim/rail/path.ts`, `src/sim/fleet/liveTick.ts`, `tests/sim/fleet/FLT-025.test.ts` | — |
| P13 | Plane live flight profile: airport minimum size, takeoff/landing ticks, ground dwell and runway queue; boat path cache keyed by water version and dock access check | L | `src/sim/fleet/liveMovement.ts`, `src/sim/air/flight.ts`, `src/sim/water/docks.ts`, `tests/sim/fleet/FLT-025.test.ts` | — |
| P14 | Advance ghost timers and mark route orders ghost when a stop is removed; expire to invalid | S | `src/sim/routes/plans.ts`, `src/sim/fleet/liveTick.ts`, `src/sim/core/systems.ts`, `tests/sim/fleet/orders.test.ts` | — |
| P15 | Book live and legacy running costs to the ledger with whole-dollar handling; keep cash reconcile true | M | `src/sim/fleet/liveTick.ts`, `src/sim/core/tick.ts`, `src/sim/economy/ledger.ts`, `tests/sim/fleet/FLT-027.test.ts` | — |
| P16 | Cache live stops and hubs per structure/graph version and add a real-handler 100+ mixed-vehicle live tick soak with p95 timing | M | `src/sim/fleet/liveTick.ts`, `src/sim/routes/hubs.ts`, `tests/fleet/FLT-023.test.ts` (or new soak test), `scripts/perf.ts` | P1-P13 optional; can start after P12/P13 |

## 11. Checks run

- Focused fleet tests (2026-12-19, node `bun test tests/sim/fleet/FLT-025.test.ts tests/sim/fleet/FLT-027.test.ts tests/sim/fleet/transfer.test.ts tests/sim/fleet/alerts.test.ts`): 33 pass, 0 fail, 702 expect() calls across 4 files.
- Full gate (`bun run check`): PASS. typecheck, build, board verify and tests all pass; `bun test` ran 1838 tests across 259 files with 0 failures.

No source files were changed. The only file added by this card is this analysis note.

