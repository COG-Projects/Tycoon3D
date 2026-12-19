# QA-041 — OpenTTD vs Tycoon 3D: vehicles, routes and fleet operations

**Type:** analysis report (no source changes).
**Base:** `c650e5e` (main), 2026-12-19.
**Sources:** public OpenTTD documentation (URLs inline) and the Tycoon 3D code and data at this base.
**Related reports:** `docs/design/analysis-fleet.md` (FLT-028 findings F1–F18), `docs/design/fleet.md` (FLT-001..FLT-027 design), `docs/design/analysis-next-steps.md` (QA-031).

## 1. Why this comparison

OpenTTD is the reference for a tile-based transport tycoon: buy vehicles in depots, give each vehicle or
shared group a list of orders, run many vehicles on one route, service them, refit them, replace them,
and let a pathfinder move them over player-built networks. Tycoon 3D has the data, the modules and the
tests for most of that list. This report compares each area fact by fact: what OpenTTD does (with a
public URL), what Tycoon 3D does today (with the file or test), the size of the gap, and a card-sized
proposal that fits a simple browser 3D interpretation.

The comparison uses OpenTTD **mechanics and vocabulary**, not its 1994 sprite roster, movement tick
constant or full signal simulation. Three OpenTTD features (large rail signalling networks, NewGRF
modding, multiplayer) are out of scope for Stage 4 and are marked so below.

## 2. OpenTTD reference model

| Area | What OpenTTD does | Source |
|---|---|---|
| Vehicle types | Four transport types: trains, road vehicles, ships, aircraft. Each type is bought in its depot type (road depot, rail depot, ship depot, hangar at an airport). | [Manual/Vehicles](https://wiki.openttd.org/en/Manual/Vehicles), [Manual/Depots](https://wiki.openttd.org/en/Manual/Depots) |
| Train consist | A train is one or more engines plus carriages or wagons built in the rail depot. More than one engine can be added; wagons are refitted or replaced on the train itself. | [Manual/Buying trains](https://wiki.openttd.org/en/Manual/Buying%20trains), [Manual/Trains](https://wiki.openttd.org/en/Manual/Trains) |
| Road vehicles | Buses, mail trucks, tankers, box trucks, armoured trucks and more, split by cargo group (passengers/mail, common cargo, similar cargo). Vehicles pick up any cargo they can carry (a passenger train does not take mail unless a mail van is attached). | [Manual/Road vehicles](https://wiki.openttd.org/en/Manual/Road%20vehicles), [Manual/Vehicles](https://wiki.openttd.org/en/Manual/Vehicles) |
| Orders | Per-vehicle order list: Go To station, Go To depot, waypoint/buoy, Full load, No loading, Unload if accepted / Unload all / Transfer / No unloading. Orders can be skipped and reordered. | [Manual/Orders](https://wiki.openttd.org/en/Manual/Orders), [Manual/Waypoints](https://wiki.openttd.org/en/Manual/Waypoints) |
| Shared orders | Any number of vehicles can share one order list; editing one vehicle's list edits all vehicles that share it. Unsharing is explicit (select the shared-orders footer, stop sharing). Shared orders are the normal way to put several vehicles on one route. | [Manual/Orders §Shared Orders](https://wiki.openttd.org/en/Manual/Orders) |
| Vehicle groups | Groups are a separate management layer: a group can hold vehicles from different routes, and actions (replace, send to depot, sell) apply to the whole group. Vehicles of one group share a type only in OpenTTD's UI. | [Manual/Vehicle groups](https://wiki.openttd.org/en/Manual/Vehicle%20groups) |
| Depots | Unlimited vehicle capacity, built as buildings; services, sells and builds vehicles. A rail depot has an entry and exit direction (a built-in two-way signal). | [Manual/Depots](https://wiki.openttd.org/en/Manual/Depots), [Manual/Building depots](https://wiki.openttd.org/en/Manual/Building%20depots) |
| Servicing | Automatic when a vehicle reaches its service interval (can be set per vehicle or globally), or scheduled by adding a depot to the order list. Servicing resets reliability to the type maximum; reliability then drops at a constant rate, faster for older vehicles and for obsolete models. Forced servicing exists for trains. | [Manual/Servicing](https://wiki.openttd.org/en/Manual/Servicing), [Manual/Depots §Servicing](https://wiki.openttd.org/en/Manual/Depots) |
| Reliability and breakdowns | Every vehicle has a reliability rating from its model (prototypes lower) that drops since the last service and with age. Breakdowns stop a vehicle in transit for a while (planes only lose speed until a threshold); frequency depends on reliability and age. Breakdowns can be disabled or reduced in difficulty. | [Manual/Vehicles](https://wiki.openttd.org/en/Manual/Vehicles), [Archive/Manual/Breakdowns](https://wiki.openttd.org/en/Archive/Manual/Breakdowns), [Archive/Manual/Settings/Vehicle breakdowns](https://wiki.openttd.org/en/Archive/Manual/Settings/Vehicle%20breakdowns) |
| Refit | Refitting changes the cargo a vehicle carries; the vehicle must be stopped in a depot of its kind; the cost and the resulting capacity are shown before the refit is confirmed. Only some vehicles are refittable. | [Manual/Refit](https://wiki.openttd.org/en/Manual/Refit) |
| Replace and autoreplace | Manual replace keeps the order list when a vehicle is sold and a new one built in the same depot. Autoreplace upgrades a whole type (or a group) to another type: trains can replace engines and wagons; a candidate must be refittable to the same cargo and use the same infrastructure; money safety rules apply. | [Manual/Replace vehicles](https://wiki.openttd.org/en/Manual/Replace%20vehicles) |
| Conditional orders | A Go To order can be a conditional jump (for example "if load is full, jump to order N"); used to skip stations, branch to a depot for service near max age or send a train to a depot when it breaks down. | [Manual/Conditional Orders](https://wiki.openttd.org/en/Manual/Conditional%20Orders), [Manual/Orders](https://wiki.openttd.org/en/Manual/Orders) |
| Pathfinding | YAPF is the default for road vehicles, ships and trains; it is an optimised replacement for NPF. Trains use signals, waypoints and depots to make routes unambiguous; ships use buoys as waypoints; road vehicles queue at busy stops rather than turning around. | [Archive/Manual/Yet Another Pathfinder](https://wiki.openttd.org/en/Archive/Manual/Yet%20Another%20Pathfinder), [Archive/Manual/Settings/Advanced Settings/Vehicles](https://wiki.openttd.org/en/Archive/Manual/Settings/Advanced%20Settings/Vehicles), [Manual/Waypoints](https://wiki.openttd.org/en/Manual/Waypoints) |
| Acceleration and speed | Realistic acceleration model uses weight, engine power and gradient; sharp curves limit speed. Road vehicles go around corners at half speed and slow uphill. Aircraft fly at a quarter of listed speed; airport taxi speed is separate. | [Archive/Manual/Settings/Realistic acceleration](https://wiki.openttd.org/en/Archive/Manual/Settings/Realistic%20acceleration), [Manual/Game Mechanics](https://wiki.openttd.org/en/Manual/Game%20Mechanics) |

## 3. Tycoon 3D today (code and data at `c650e5e`)

### 3.1 Roster and data

| Mode | Registry | Count | Notes |
|---|---|---|---|
| Trucks | `src/data/vehicles/stage1.ts`, `stage2.ts`, `stage3.ts` (`ALL_TRUCK_TYPES`) + `base.ts` (`small_truck`) | 24 | 6 per era, eras 1–4; one cargo class set per type; one unit per vehicle. |
| Trains | `src/data/vehicles/railRoster.ts` (`RAIL_LOCO_TYPES`, `RAIL_WAGON_TYPES`) | 16 locos + 6 wagons = 22 | 4 locos per era; wagons are shared across eras; a train is a locomotive (`units[0]`) plus wagons. |
| Ships | `src/data/vehicles/ships.ts` (`SHIP_VEHICLE_TYPES`) | 16 | Draft and capacity per type; `shipDraft` in `liveMovement.ts`. |
| Planes | `src/data/vehicles/aircraft.ts` (`AIRCRAFT_VEHICLE_TYPES`) | 16 | Range per type (`planeRange`); no runway class field. |
| **Total** | `LIVE_VEHICLE_REGISTRY` (`src/sim/fleet/liveMovement.ts:55`) | **78 types** | Balance reference rows in `src/data/vehicles/balance.ts`. |

Common fields per type: `purchaseCost`, `runningCostPerDay`, `speedTilesPerSec`, `capacity`, `hill`,
`reliability`, `cargoClasses`, `era`, `introYear`, `unlock` (`src/data/vehicles/base.ts`, `types.ts`).
OpenTTD's extra per-type stats (power, weight, max tractive effort, refit capacity by cargo, aircraft
runway type) have no equivalent field here.

### 3.2 Fleet modules

| Module | Role | Key exports |
|---|---|---|
| `src/sim/fleet/liveTick.ts` | Live fleet tick: refits, unit age, day rollover costs/wear/reliability, hub cargo age, stop collection, `tickFleet`, mileage. | `tickLiveFleet` (called from `src/sim/core/tick.ts`) |
| `src/sim/fleet/stateMachine.ts` | Order reconciliation, leg planning, driving, dwell, stop service hooks, order advance. | `tickVehicle`, `tickFleet`, `replanVehicle`, `setVehicleOrderIndex`, `createMachineStore` |
| `src/sim/fleet/liveMovement.ts` | Movement handlers and live registry lookups. Train: rail graph + `trainHillPower`. Boat: water depth map + water path. Plane: direct line + range check. | `createTrainMovementHandler`, `createBoatMovementHandler`, `createPlaneMovementHandler`, `vehicleCapacity`, `LIVE_VEHICLE_REGISTRY` |
| `src/sim/fleet/liveFleet.ts` | Runtime store (`ctx.fleet`): machines, day distance, transfer vehicles/world. | `createLiveFleetRuntime` |
| `src/sim/routes/plans.ts`, `routes/types.ts`, `routes/groups.ts` | Route plans, order load rules (`load`, `full`, `noLoad`, `skip`, `wait`, `transfer`), group shared orders, order id reconciliation, ghost timers. | `createRoutePlan`, `addPlanOrder`, `removePlanOrder`, `movePlanOrder`, `updatePlanOrder`, `getEffectiveOrdersForVehicle`, `nextValidOrderIndex` |
| `src/sim/fleet/groups.ts` | Live group actions over `routes/groups.ts`. | `addGroupOrder`, `moveGroupOrder`, `removeGroupOrder`, `updateGroupOrder` |
| `src/sim/fleet/orders.ts` | Order rule metadata, validation, the stop-service plan and pure `executeOrderService`. | `ORDER_RULES`, `executeOrderService` |
| `src/sim/fleet/actions.ts` | Buy, sell, clone for every transport; train consist rules. | `buyVehicle`, `sellVehicle`, `cloneVehicle` |
| `src/sim/fleet/service.ts` | Depot service, per-unit wear, reliability, deterministic daily breakdown check. | `applyVehicleWear`, `runReliabilityCheck`, `serviceVehicle` |
| `src/sim/fleet/refit.ts` | Unit refit (type change to another type of the same transport carrying a cargo class), cost, timed `advanceRefits`. | `refitVehicle`, `advanceRefits` |
| `src/sim/fleet/autoReplace.ts` | Auto-replace (age/condition/reliability/era triggers; vehicle, consist, loco, wagons, wagon targets) and maintain-count. | rule and apply functions |
| `src/sim/fleet/conditionalOrders.ts` | FLT-011 library: program validation, `resolveConditionalOrder`, `simulateConditionalOrders` with loop guard, editor rows. | `readSavedConditionalProgram`, `resolveConditionalOrder`, `conditionalOrderEditorRows` |
| `src/sim/fleet/queueState.ts` | RD-009 stop queue persistence (waiting/reserved/servicing, tickets, bays) and deadlock detection. | queue helpers |
| `src/sim/fleet/transfer.ts`, `routes/hubs.ts` | Hub transfer stores, cargo lots, trip legs. | `serveHubStop`, `createTransferWorld`, `ageHubStoreCargo` |
| `src/data/vehicles/*` | Roster, stats, liveries, balance. | see §3.1 |

Conditional orders: at `c650e5e` the module is library-only (no live caller; analysis-fleet F10). A
live resolver (route program attach/validate/reconcile plus resolution at order advance in
`stateMachine.ts`) is implemented in card FLT-030 (PR #69) and is not yet merged to `c650e5e`; this
report treats it as "landing" and still lists the missing authoring UI.

### 3.3 UI panels

| Panel | File | Covers |
|---|---|---|
| Buy vehicle at depot | `src/ui/panels/buyVehicle.ts` | Depot bay check, selection, buy for all transport kinds that fit the tile depot. |
| Dealership | `src/ui/panels/dealership.ts`, `dealerFilters`, `dealershipCards` | New-vehicle browser with class and era filters. |
| Train depot | `src/ui/panels/trainDepot.ts` | Build locomotive and wagon consists, sell units. |
| Ship and aircraft dealers | `shipDealer.ts`, `aircraftDealer.ts` | Mode dealers. |
| Fleet list, views, wiring | `fleetPanel.ts`, `fleetList.ts`, `fleetViews.ts`, `fleetWiring.ts`, `vehicleInfo.ts` | List all vehicles/units, saved-view filters, selection, skip/sell/pause actions. |
| Alerts | `alerts.ts`, `fleetAlerts.ts` | Vehicle alert center. |
| Orders | `orderEditor.ts`, `orderWiring.ts`, `ordersPanel.ts`, `routePanel.ts`, `routeTemplates.ts` | Order editor for the selected route or vehicle; shared group orders; templates. |
| Service and refit | `shipDealer.ts:92`, `aircraftDealer.ts:264` call `serviceVehicle`; no `refitVehicle` caller in `src/ui/` | Ships and aircraft can be serviced at their dealer; fleet trucks and trains have no live service button, and no mode has a refit button (analysis-fleet F8). |
| Auto-replace | none live | Rules exist in `autoReplace.ts`, not wired to tick or UI (analysis-fleet F9). |

## 4. Side-by-side comparison

| Topic | OpenTTD (URL in §2) | Tycoon 3D at `c650e5e` (file or test) | Gap |
|---|---|---|---|
| Vehicle roster depth | Per-type power, weight, tractive effort, refit capacity table, airport class, intro/retire year, obsolete reliability drop | 78 types with cost, speed, capacity, hill, reliability, cargo classes, era, intro year (`src/data/vehicles/*`); no power, weight, refit-by-cargo capacity table, airport class, retire year | **Medium** — enough for pace and balance, thin for train physics and refit choices |
| Several vehicles per route | Shared orders link any number of vehicles; no route object required | Route object with shared plan; group shared orders (`routes/groups.ts`, `sim/fleet/groups.ts`); vehicles keep own `currentOrder` and machine record (`stateMachine.ts`) | **Small** — model matches; UI path to put many vehicles on one route is a fleet view filter + clone, not "share orders" (analysis-fleet F17) |
| Shared orders UX | Ctrl-click a vehicle to share; footer shows "End of Shared Orders"; stop sharing is explicit | Group shared orders via `setGroupSharedOrders`, order editor edits group list (`orderWiring.ts` `commitGroupEdit`); no explicit "stop sharing" control in the order editor | **Small** |
| Order types | Go To station, Go To depot, waypoint/buoy, Full load, No loading, Unload if accepted / all / transfer / none, skip | `load`, `full`, `noLoad`, `skip`, `wait`, `transfer` with optional `cargoId` filter (`routes/types.ts:8`); no Go To depot order, no waypoint, no "unload nothing" | **Small–Medium** — depot order is the missing operational order |
| Conditional orders | First-class order: conditional jump with load/cargo/age/needs-service/reliability conditions; editor in the orders window | Library (`conditionalOrders.ts`: cargo, cash, loadLevel, stopState, AND branches, otherwise, loop guard, editor rows); live resolver in PR #69 (FLT-030); no authoring UI in `orderEditor.ts` | **Medium** — engine exists, player cannot author or see rules in the order editor |
| Groups | Separate group list; actions on group; add shared vehicles; group colour | `RouteGroup` holds routes/vehicles/sharedOrders/colour (`routes/types.ts:45`); group orders and chain P&L (`groups.ts`, `sim/fleet/groups.ts`, `summary.ts`) | **Small** — groups are route-centric and well covered |
| Depots | Unlimited capacity; rail depot has direction; vehicles wait inside | Depot tiles with kind and bays (`draftTypes.ts` `DEPOT_KIND_FOR_TRANSPORT`); bay check on buy/service/refit/auto-replace; depot parking check in `refit.ts`, `service.ts` | **Small** — bay limit is a deliberate simplification; no vehicle storage queue |
| Servicing | Automatic at service interval or scheduled depot order; resets reliability; cost and time | `serviceVehicle` per unit at matching depot, restores condition, cost and `service` ledger row (`service.ts`); ship and aircraft dealers call it (`shipDealer.ts:92`, `aircraftDealer.ts:264`); no automatic interval or depot order; no live button for fleet trucks and trains (F8) | **Medium** — the rule exists, the automatic trigger and the truck/train button do not |
| Reliability and breakdowns | Rating drops since service and with age; breakdown stops vehicle (planes slow); setting 0/1/2 | Per-unit reliability = type reliability × condition (`service.ts`); one daily deterministic roll `getReliabilityRoll(seed, vehicleId, day)`; `applyReliabilityIncident` in `liveTick.ts`; live conflict with pause/stop (F5), stub alert kind (F7) | **Medium** — math present, live incident behaviour must be fixed (L17) |
| Refit | Stop in depot, cargo list, cost/capacity preview, confirm; only some types refittable | `refitVehicle` + `advanceRefits`: unit type change to another same-transport type carrying the class, fee + price difference, timed, `upgrade` ledger row (`refit.ts`); save validation gap + stale runtime capacity (F14); UI gap for trucks/trains (F8) | **Small–Medium** |
| Replace and autoreplace | Manual replace keeps orders; autoreplace by type or group with money safety and cargo/infrastructure checks; autorenew | `autoReplace.ts` triggers (age, condition, reliability, era) and targets (vehicle, consist, loco, wagons, wagon), maintain-count; ledger rows; not wired to live tick or UI (F9) | **Medium** — logic complete, no live loop entry |
| Pathfinding and signalling | YAPF per mode; signals, block occupancy, waypoints; road queueing; ship buoys | Truck A* on roads (`sim/pathfinding.ts`) ignores road features built for trucks (F13); rail path over rail graph with no block occupancy and limited hill power (F11); boat depth-map search per request with no cache; plane direct line (F12); `queueState.ts` exists but stop service does not use it for bay queues (analysis-networks RD-025) | **Large** — the biggest distance from OpenTTD; still fine as a simplified interpretation if trains and trucks respect blocks, queues and hill power |
| Train consist and power | Multi-engine, wagon refit per wagon, realistic acceleration from power/weight/gradient and curve limits | Locomotive + wagons (`consist.ts`, `actions.ts` clone copies consist); `trainHillPower` reads `hill` of loco and wagons (`liveMovement.ts:224`); no acceleration model, fixed speed per unit | **Medium** — a simple power/weight/hill formula is enough for the 3D game |
| Road queueing | Vehicles queue at a busy stop instead of turning around | `queueState.ts` implements tickets and bays; `sim/roads/queues.ts` has the road queue module; live stop service does not reserve bays (analysis-networks) | **Medium** |
| Failure modes | Breakdown, obsolete model reliability decay, crashes (optional disasters) | Wear, breakdown check, pause, service; no obsolete-model decay, no retire year, no accidents | **Small** (by design) |
| Signals and large rail networks | Block/entry/combo/pre-signals, path signals, programmable signals in add-ons | Rail graph has no signals or blocks in live movement; `rail` graph nodes/edges only | **Out of scope** for Stage 4; one-train-per-block rule is the minimum believable step |
| NewGRF, multiplayer, AI scripts | Modding, multiplayer, scripted AIs | Not present; single-player browser | **Out of scope** |

## 5. Findings

Severity: H = blocks a believable fleet loop; M = visible gap or correctness risk; L = polish.

### G1 — Train live movement ignores block occupancy, loaded hill and rail path cache (H, same root as FLT-028 F11)
OpenTTD trains cannot share a block and lose speed uphill by weight and power (see §2). In Tycoon 3D
`createTrainMovementHandler` (`src/sim/fleet/liveMovement.ts:231`) walks the rail graph and calls
`trainHillPower` for the route choice window, but two trains can occupy one block and every plan
recomputes the rail graph and path. The rail graph cache is keyed by the general `graphVersion` in
`liveTick.ts`/`state.ts` (`version: ctx.graphVersion`), which also bumps on road edits. Test gap:
`tests/sim/fleet/stateMachine.test.ts` uses synthetic handlers for trains; no test drives two trains
through one block.

### G2 — Trucks ignore the road features that were built for them (H, same root as FLT-028 F13)
OpenTTD road vehicles prefer fast roads, slow uphill and queue at stops. Tycoon 3D has road surfaces,
maintenance, one-way, bridges, tunnels and queues (`src/sim/roads/surfaces.ts`, `maintenance.ts`,
`oneway.ts`, `queues.ts`, `tests/sim/roads/*`), but the live truck handler is the built-in
`findPath` over the road boolean grid (`src/sim/fleet/stateMachine.ts:1161`
`createTruckMovementHandler`), so hill power, surface cost, one-way rules and bay queues do not reach
live trucks. Path cache exists for trucks (`src/sim/roads/pathCache.ts`) but is not used by the live
handler.

### G3 — No Go To depot order or waypoint-style order (M, further to FLT-028 F10)
OpenTTD's most used conditional-order target is a depot order ("go to depot for service", "go to the
nearest depot when broken down"). Tycoon 3D route orders can only point at stops (`routes/types.ts`
`RouteOrder.stopId` and `ORDER_LOAD_RULES`). Without a depot order, service and refit must happen by
manually parking a vehicle, which is what OpenTTD calls the manual path; the automatic "return to
depot at service interval" workflow is unavailable.

### G4 — Conditional orders have no authoring UI and no age/service/reliability conditions (M)
At `c650e5e` conditional orders are library-only (analysis-fleet F10). PR #69 (FLT-030) adds a live
resolver (program attached to a route, evaluated at order advance with cargo, capacity, cash and stop
state) and a read-only summary line under the order editor. OpenTTD conditions include "age",
"needs service", "reliability", "load percentage" and "current speed" in addition to cargo and load
([Manual/Conditional Orders](https://wiki.openttd.org/en/Manual/Conditional%20Orders)); Tycoon 3D's
model has cargo, cash, loadLevel and stopState (`conditionalOrders.ts:24`), no age or reliability.
The player still cannot create, edit or delete a program from the order editor (`orderEditor.ts` has
no conditional section).

### G5 — Service and refit have no live UI for fleet trucks and trains; no mode has a refit button (M, FLT-028 F8)
`serviceVehicle` (`service.ts`) and `refitVehicle` (`refit.ts`) are complete and tested
(`tests/sim/fleet/service.test.ts`, refit tests in `tests/fleet/*`). Ships and aircraft can be
serviced through their dealers (`shipDealer.ts:92`, `aircraftDealer.ts:264` call `serviceVehicle`),
but the live fleet panel (`fleetPanel.ts`, `fleetWiring.ts`) offers no Service action for fleet trucks
or trains, `trainDepot.ts` only builds and sells consists, and `grep refitVehicle src/ui/` finds no
caller at all. OpenTTD puts both in the depot window. Without them the wear and reliability model
runs but the player has no routine answer to it.

### G6 — Auto-replace and maintain-count are not wired to the tick or UI (M, FLT-028 F9)
`autoReplace.ts` implements OpenTTD-style triggers (age, condition, reliability, era), vehicle /
consist / loco / wagons / wagon targets, ledger rows and maintain-count. Nothing in
`liveTick.ts` day rollover or `core/tick.ts` calls the rule runner, and no panel creates rules
(`src/ui/panels/` has no auto-replace panel). OpenTTD adds rules from the depot's Replace Vehicles
window ([Manual/Replace vehicles](https://wiki.openttd.org/en/Manual/Replace%20vehicles)).

### G7 — Breakdown incidents conflict with pause and do not stop a broken-down vehicle (H, FLT-028 F5/F6/F7)
OpenTTD breakdowns stop a vehicle in transit (planes lose speed) and the vehicle resumes after the
breakdown. In live Tycoon 3D a reliability incident can override `paused`, the breakdown state does
not hold the vehicle in place, the alert center has no breakdown kind, and fleet recovery uses a
throwaway machine store (`analysis-fleet.md` F5–F7). This is the fleet equivalent of a vehicle that
breaks down and keeps driving, which no player can diagnose.

### G8 — No shared "return to depot" behaviour: refits, service and replacement all depend on manual parking (M)
OpenTTD's depots are entered by a vehicle order, so refit and replacement happen while the network
keeps running. Tycoon 3D requires the vehicle to be parked at a depot tile (`refit.ts` and
`service.ts` reject in-transit vehicles), and there is no order or automatic interval that sends a
vehicle there. This is the root design gap behind G3, G5 and G6; OpenTTD's service interval setting
([Manual/Servicing](https://wiki.openttd.org/en/Manual/Servicing)) is the simplest version to copy.

### G9 — Auto-replace scope compared to OpenTTD (L)
OpenTTD rejects replacement candidates that cannot carry the same cargo and adds a cash safety rule
(money above limit plus two new vehicles) and has a separate Auto-renew for age
([Manual/Replace vehicles](https://wiki.openttd.org/en/Manual/Replace%20vehicles)). `autoReplace.ts`
requires current cash to cover the buy before the sale credit and lists cargo among refused cases;
that is close enough. The missing piece is only the live caller (G6). No separate auto-renew rule is
needed; the `age` trigger covers it.

### G10 — Stop queues, path caches and congestion data exist but are not the live path (M, RD-025 overlap)
`src/sim/roads/queues.ts`, `pathCache.ts`, `flow.ts`, `congestion.ts`, `src/sim/fleet/queueState.ts`
and `tests/sim/roads/*` cover road queues, cached paths, flow and congestion, and deadlock detection is
tested. The live tick does not call the bay queue (analysis-networks RD-025 #3/#8) and the live
truck handler calls `findPath` directly, so a 12-truck route at a 1-bay stop does not queue in the
running game. OpenTTD road vehicles queue by default
([Archive/Manual/Settings/Advanced Settings/Vehicles](https://wiki.openttd.org/en/Archive/Manual/Settings/Advanced%20Settings/Vehicles)).

### G11 — Route-order semantics differ from OpenTTD in small but visible ways (L)
OpenTTD has ``No loading`` plus ``No unloading``, ``Unload all`` and ``Unload if accepted`` as
separate instructions; Tycoon 3D has one ``load`` rule that unloads accepted cargo and loads, a
``noLoad`` rule that still unloads, and no way to pass a stop without unloading. ``skip`` skips only
when the vehicle is empty or full of another cargo (`orders.ts:16`). This is a small vocabulary gap,
not a broken rule: ``tests/sim/fleet/orders.test.ts`` covers the five rules. It matters only if a
player wants a conditional order to bypass a stop without touching cargo; adding ``noUnload`` or a
``skipAlways`` is the cheap fix.

### G12 — Train speed and acceleration are much simpler than OpenTTD realistic acceleration (M)
OpenTTD's realistic acceleration uses power, weight, gradient and curve limits
([Archive/Manual/Settings/Realistic acceleration](https://wiki.openttd.org/en/Archive/Manual/Settings/Realistic%20acceleration));
Tycoon 3D has a single ``hill`` stat per unit and a flat ``speedTilesPerSec``; ``trainHillPower``
(``liveMovement.ts:224``) only reads hill values for the hill window and the handler walks the path at
``drivePath`` speed. A simple ``effectiveSpeed = base * weightFactor / (1 + uphillGrade)`` would make
trains feel like OpenTTD and make mixed loco/wagon consists matter; the data already has ``hill`` on
every unit.

### G13 — The roster stops short of OpenTTD's type variety per mode (L, design choice)
OpenTTD's base set has about 40 road vehicles, 40+ rail engines and dozens of wagons across rail
types ([Manual/Road vehicles](https://wiki.openttd.org/en/Manual/Road%20vehicles),
[Manual/Trains](https://wiki.openttd.org/en/Manual/Trains)). Tycoon 3D has 24 trucks, 16 locos and
6 wagons, 16 ships, 16 planes — 78 types, enough for eras 1–4 and four cargo classes. Adding rail
classes (steam/diesel/electric/electrified or high-speed) would need a rail-type field and rail
track types, which Tycoon 3D does not have (``railtypes.ts`` is data only). Not a release blocker.

### G14 — Fleet tests and docs still leave the fleet loop partly unproven live (H, analysis-fleet F18)
`tests/fleet/QA-003.test.ts` runs 150 trucks for 5 game years; ``tests/fleet/FLT-023.test.ts`` runs a
mixed transport balance soak; ``tests/fleet/FLT-013.test.ts`` and ``FLT-014.test.ts`` cover 100+
vehicle fleets and actions. But ``FLT-026`` recovers fleets with synthetic handlers, and
``tests/sim/fleet/stateMachine.test.ts`` drives trains, boats and planes through synthetic handlers.
There is no test that runs a mixed 100+ vehicle fleet on the real handlers, a real stop queue, live
conditional orders and live refits together; the live loop can therefore still have blocked trains
or stuck trucks that all green tests do not see.

## 6. Card-sized proposals

Each proposal fits a simple browser 3D interpretation: no signals network designer, no NewGRF, no
full OpenTTD economy. Sizes follow `docs/agents/ownership.md`: S = a few files, M = one module plus
wiring and tests, L = cross-module. Cards eligible for coding agents are marked **agent**; design
or scope decisions are marked **owner**.

| ID | Proposal | Lane / size | Write paths | Depends on | Acceptance checks |
|---|---|---|---|---|---|
| OFL-01 | Fix live breakdown and pause conflict, hold a broken-down vehicle, add breakdown alert kind and a persistent recovery machine store (G7; analysis-fleet F5–F7) | fleet / M / agent | `src/sim/fleet/service.ts`, `liveTick.ts`, `stateMachine.ts`, `alerts.ts`, `src/ui/panels/fleetAlerts.ts`, `fleetWiring.ts`, `tests/sim/fleet/`, `tests/ui/` | none | Paused vehicle stays paused after a reliability roll; a broken-down vehicle holds for a duration scaled by condition/reliability then resumes; breakdown alert uses live kind and clears after recovery; skip survives the next tick |
| OFL-02 | Add a Go To depot order and depots as route order targets (G3, G8; OpenTTD depot order) | fleet+routes / M / agent | `src/sim/routes/types.ts`, `plans.ts`, `greybox` order editor `src/ui/panels/orderEditor.ts`, `orderWiring.ts`, `src/sim/fleet/stateMachine.ts`, `liveTick.ts`, `tests/sim/fleet/orders.test.ts`, `tests/sim/fleet/stateMachine.test.ts`, `tests/ui/UI-022.test.ts` | OFL-01 | A route order can target a depot tile; a vehicle with a depot order drives to the depot and parks (`servicing` or `idle` at depot); depot orders cannot be combined with load rules; order editor offers a Depot target; save round-trip keeps the order |
| OFL-03 | Add live Service and Refit actions for fleet trucks and trains (plus a Refit action for ships/aircraft) (G5) | ui+fleet / M / agent | `src/ui/panels/fleetWiring.ts`, `fleetPanel.ts`, `trainDepot.ts`, `shipDealer.ts`, `aircraftDealer.ts`, `tests/ui/`, `tests/sim/fleet/service.test.ts` | OFL-01 | Fleet panel shows Service when parked at a matching depot and Refit with cost and capacity preview; buttons call live `serviceVehicle` / `refitVehicle`, book ledger rows, and refresh status; invalid states stay disabled with a reason |
| OFL-04 | Wire automatic service interval: send a vehicle to the nearest depot when condition or reliability crosses a threshold (G8, G6) | fleet / M / agent | `src/sim/fleet/liveTick.ts`, `stateMachine.ts`, `service.ts`, `src/ui/panels/fleetPanel.ts`, `fleetWiring.ts`, `tests/sim/fleet/` | OFL-02 | A vehicle past its service threshold gets a depot target when one is reachable, services on arrival, and resets the counter; a vehicle with no reachable depot gets an alert, not a softlock; per-vehicle threshold shown in the fleet row |
| OFL-05 | Wire auto-replace and maintain-count to day rollover and add a Replace Vehicles panel (G6, G9) | fleet+ui / M–L / agent | `src/sim/fleet/liveTick.ts`, `src/sim/core/tick.ts`, `src/sim/fleet/autoReplace.ts`, `src/sim/save/v14.ts` (validate rules if saved), `src/ui/panels/fleetPanel.ts` or new `autoReplacePanel.ts`, `src/main.ts`, `index.html`, `tests/sim/fleet/autoReplace.test.ts`, `tests/ui/` | OFL-01, OFL-03 | Day rollover runs rules; a rule replaces a matching vehicle with the target type and keeps name, route, group, order index; maintain-count buys missing vehicles when cash and bay allow; panel creates, edits and deletes rules; invalid target/cash leaves state unchanged |
| OFL-06 | Conditional order authoring UI and three OpenTTD conditions: age, reliability, needs service (G4; builds on FLT-030) | ui+sim / M / agent | `src/sim/fleet/conditionalOrders.ts`, `src/sim/routes/plans.ts`, `src/ui/panels/orderEditor.ts`, `orderWiring.ts`, `tests/sim/fleet/conditionalOrders.test.ts`, `tests/ui/UI-022.test.ts` (or new UI test) | FLT-030 merged | Order editor shows a Conditional section: add/edit/delete rules with branch rows; conditions include vehicle age ticks, unit condition/reliability and "needs service"; resolve live at order advance; program round-trips through save or is clearly documented as session-only with the chosen option tested |
| OFL-07 | Add ``noUnload`` and ``skipAlways`` order rules (G11) | fleet / S / agent | `src/sim/routes/types.ts`, `plans.ts`, `orders.ts`, `src/ui/panels/orderEditor.ts`, `src/sim/fleet/stateMachine.ts`, `tests/sim/fleet/orders.test.ts`, `tests/ui/UI-022.test.ts` | none | ``noUnload`` unloads nothing and loads nothing; ``skipAlways`` passes the stop without service; legacy load/full/noLoad/skip/wait/transfer are unchanged; validation and editor strings updated |
| OFL-08 | Train live rules: block occupancy, rail path cache keyed by rail version, power/weight hill speed (G1, G12) | fleet+roads / M–L / agent | `src/sim/fleet/liveMovement.ts`, `stateMachine.ts`, `liveTick.ts`, `src/sim/rail/graph.ts`, `path.ts`, `src/sim/core/state.ts`, `tests/sim/fleet/`, `tests/sim/rail/` | none | Two trains on one block: the second waits at the block entry or reroutes; a road edit does not replan trains; uphill speed scales by loco and wagon weight/power and hill stat; tests drive two trains on a real rail graph |
| OFL-09 | Truck live rules: use road path cache, hill power, surface cost, one-way, bridges/tunnels and stop bay queues (G2, G10) | fleet+roads / M–L / agent | `src/sim/fleet/stateMachine.ts`, `src/sim/roads/pathCache.ts`, `pathfinding.ts`, `queues.ts`, `surfaces.ts`, `tests/sim/fleet/stateMachine.test.ts`, `tests/sim/roads/` | none | Built-in truck handler uses a cached versioned path with ``hill`` and surface cost; one-way tiles are one-way for trucks; two trucks at a 1-bay stop queue by ticket; live flow/congestion updates from truck steps |
| OFL-10 | Real-handler mixed-fleet soak: 100+ vehicles, real truck/rail/water/air handlers, queues, depots, day rollover (G14) | qa / M / agent | `tests/fleet/QA-003.test.ts` or new `tests/fleet/OFL-mixed.test.ts`, `scripts/perf-mixed.ts` (if not already added) | OFL-08, OFL-09 | Headless 256x256 run with 100+ mixed vehicles for 1 game year: no stuck vehicle without an alert, no deadlock, no teleport, tick p95 within budget, ledger and cash reconcile, report per mode |
| OFL-11 | Boat and plane live rules: water path cache, dock depth check once per version, airport size and runway queue, range-aware flight speed (G2 area; FLT-028 F12) | fleet / M / agent | `src/sim/fleet/liveMovement.ts`, `liveTick.ts`, `src/sim/water/path.ts` (cache), `docks.ts`, `src/sim/air/airports.ts`, `flight.ts`, `tests/sim/fleet/`, `tests/sim/water/` | none | A jet is rejected at an airstrip; two planes at one runway queue; boat paths are cached per water version; depth map is built once per version, not per vehicle |
| OFL-12 | Roster data pass: add ``power``, ``weight``, ``refitCapacityByClass`` and ``airportClass`` fields to vehicle types and update balance rows (G12, G13) | data / M / agent | `src/data/vehicles/types.ts`, `base.ts`, `stage1.ts`, `stage2.ts`, `stage3.ts`, `railRoster.ts`, `ships.ts`, `aircraft.ts`, `balance.ts`, `tests/vehicles/`, `docs/design/fleet.md` | none | Every type has the new fields with defaults; balance report still passes with no dominant type; no save shape change; train and refit code can read refit capacity by cargo class |
| OFL-13 | Refit capacity by cargo class and refittable flag (OpenTTD refit preview) (G12; FLT-028 F14) | fleet+data / S–M / agent | `src/sim/fleet/refit.ts`, `src/data/vehicles/types.ts`, `balance.ts`, `src/ui/panels/` refit preview, `tests/fleet/` | OFL-12, OFL-03 | Refit preview shows cost and resulting capacity per cargo class; a type with no matching class is not offered; completing a refit refreshes live capacity and cannot break the tick |
| OFL-14 | Owner decision: target fleet scope for Stage 4 — depot orders and service interval (OFL-02, OFL-04) or keep manual parking, and which rail signalling level is "good enough" | owner / S / owner | `docs/GAME_DESIGN.md`, `docs/ROADMAP.md` | none | Decision recorded with the chosen cards; stale ``no live orders``/``manual only`` statements removed |

### 6.1 Suggested order

1. **Correctness first:** OFL-01 (breakdown/pause), OFL-02 (depot order), OFL-03 (service/refit UI) — these
   make the existing wear, reliability and refit modules reachable and safe.
2. **Automation:** OFL-04 (service interval), OFL-05 (auto-replace), OFL-06 (conditional authoring).
3. **Mode rules:** OFL-08 (trains), OFL-09 (trucks and queues), OFL-11 (boats and planes).
4. **Data and proof:** OFL-12, OFL-13, OFL-07, OFL-10, OFL-14.

### 6.2 What is not worth copying from OpenTTD

- A full signal and junction builder (path signals, pre-signals, logic signals). One-train-per-block
  with waiting is enough for a 3D game with a small map; signals as a card would cost more than all
  of §6 together.
- Realistic acceleration with curve speed limits. Weight and hill are enough; curves can stay a
  constant speed factor.
- Obsolete-model reliability decay and retire years. They add a second aging axis on top of
  condition, mileage and era; era unlock already moves the player forward.
- NewGRF-style dynamic roster loading, multiplayer and scripted AIs (QA-048 scope).

## 7. Test evidence map

| Area | Existing tests | Gap |
|---|---|---|
| Fleet state and actions | `tests/sim/fleet/state.test.ts`, `actions.test.ts`, `types.test.ts`, `tests/fleet/FLT-013.test.ts`, `FLT-014.test.ts` | 100+ vehicle state and action scale covered; buy/sell/clone for every transport covered |
| Routes, orders, groups | `tests/sim/fleet/orders.test.ts`, `groups.test.ts`, `tests/sim/fleet/stateMachine.test.ts` (route plan cases) | Order rules load/full/noLoad/skip/wait/transfer covered; no depot order |
| State machine movement | `tests/sim/fleet/stateMachine.test.ts` | Trucks: built-in handler on road grid; trains, boats and planes: synthetic handlers. No real two-train block test |
| Live movement handlers | `tests/fleet/FLT-026.test.ts` (recovery), `tests/sim/fleet/FLT-025.test.ts` | Single-vehicle recovery per mode; no mixed-fleet real-handler soak |
| Stop service and transfer | `tests/sim/fleet/transfer.test.ts`, `tests/fleet/FLT-023.test.ts` | Hub transfer covered; bay queue not in live path |
| Service, wear, reliability | `tests/sim/fleet/service.test.ts` | Pure rules covered; live pause/breakdown conflict in analysis-fleet F5 |
| Refit | `tests/fleet/` refit tests (FLT-015/VEH-006 area), `src/sim/fleet/refit.ts` header | Type change, cost, timing covered; runtime capacity refresh gap F14 |
| Auto-replace | `tests/sim/fleet/autoReplace.test.ts`, `autoReplace` cases | Rules covered in isolation; no live tick or panel test |
| Conditional orders | `tests/sim/fleet/conditionalOrders.test.ts` — 14 tests (9 FLT-011 + 5 FLT-030 on PR #69) | Pure engine and live resolver tested; no authoring UI test |
| Queues, road features, rail | `tests/sim/roads/*` (queues, pathCache, flow, congestion, oneway, surfaces, maintenance, bridges, tunnels, junctions), `tests/sim/rail/*` | Modules well tested; not wired to live truck handler |
| Balance and soak | `tests/fleet/FLT-023.test.ts`, `tests/fleet/QA-003.test.ts` | 150-truck 5-year soak and mixed-transport balance covered; mixed real-handler soak missing |
| Orders UI | `tests/ui/UI-022.test.ts` — 11 tests | Full order editor wiring, legacy truck, shared group actions covered |

## 8. Checks run

- No source files were changed by this card; only `docs/design/analysis-openttd-fleet.md` is added.
- While gathering facts, `bun test tests/sim/fleet/conditionalOrders.test.ts` (14 pass),
  `bun test tests/sim/fleet/stateMachine.test.ts` and `orders.test.ts` (52 pass together) and
  `bun test tests/ui/UI-022.test.ts` (11 pass) were run on card FLT-030 (PR #69); those results are
  cited only as evidence of existing coverage, not as a check of this docs-only card.
- Full `bun run check` for this card: see the submit note. At base `c650e5e` the full check result from
  the previous card run was typecheck PASS, build PASS, board verify PASS, tests 1842 pass / 2 fail
  (both pre-existing AUD-031 mock-module leak cases in `tests/audio/`; `tests/audio/AUD-031.test.ts`
  alone passes 5/5). This docs-only card changes no test behaviour.

## 9. Bottom line

Tycoon 3D already has an OpenTTD-shaped fleet: per-mode rosters, route plans with load rules, shared
orders through route groups, per-unit service and wear, refit, auto-replace, conditional orders, and a
separate library of road queues, caches and flow data. What it lacks is the **operational loop that
connects them live**: a depot order and automatic service, live breakdown handling, player-facing
service/refit and auto-replace controls, and a live path that respects train blocks, truck hill and
surface rules, and stop queues. The six cards in §6.1 step 1–3 close that loop without copying
OpenTTD's signal editor or NewGRF complexity.
