# Fleet design — trucks, trains, planes and boats

- Task: `FLT-015` (Agent 6 Vehicles, `worker-fleet`)
- Status: design for Foreman review
- Scope: all four transport types. Freight first. Multiplayer and mods stay parked.
- Change type: design note only. No game code changes.

## 1. Summary

This design gives Tycoon 3D an extensive fleet that is fun to build, run and grow.

- **Trucks:** keep the approved 24-type roster, 6 classes and 4 eras. No truck is removed or renamed.
- **Trains:** 16 locomotives in 4 classes and 4 eras, plus 6 wagon types. A train is a consist: one locomotive and one to ten wagons.
- **Planes:** 16 aircraft in 4 classes and 4 eras. Planes fly direct routes between airports and have a range limit.
- **Boats:** 16 ships in 4 classes and 4 eras. Ships use rivers, coast and open sea. A depth rule ties each ship class to a dock type.
- **Total:** 78 vehicle types: 72 self-propelled types and 6 wagon types.
- **Fleet tools:** one fleet list for all modes, saved views, bulk actions, route and group P&L, transfer hubs and automation. These tools keep 100+ vehicles fun and readable.
- **Plan fit:** the plan stays trucks-first. Stage 1 is unchanged. Rail ships as added Stage 2 cards, boats and planes as added Stage 3 cards, and the mixed-fleet soak and balance check as an added Stage 4 card.

The design reconciles with `docs/GAME_DESIGN.md` §4 and with the planned cards `VEH-001` to `VEH-012` and `FLT-001` to `FLT-014`. Section 12 lists each card as keep or amend. Section 13 lists 19 new cards for real gaps. No new card is proposed where an existing card can cover the work.

## 2. Design pillars

1. **Each mode has a job.** Trucks are fast to start, flexible and best on short or low-volume lanes. Trains are best on long, heavy, high-volume lanes. Boats are slow and cheap per unit, and best on rivers, coast and bulk. Planes are fast and costly, and best on high-value, urgent or distant cargo.
2. **A vehicle is a choice, not a number.** Stats, cargo class, grade, range, draft and airport size make vehicles suitable for some lanes and poor for others.
3. **The next mode is always visible.** Locked dealership cards show the next train, ship or plane and the exact way to unlock it.
4. **More vehicles must not mean more clicks.** Lists, filters, groups, templates, bulk actions, alerts and automation carry the game past 100 vehicles.
5. **The low-poly style stays.** Models are built from type data with one parametric builder per mode. A large roster does not need 78 hand-built meshes.
6. **Same rules for all.** The player and rivals pay the same prices, use the same infrastructure and obey the same unlock rules.

## 3. Shared fleet model

### 3.1 Transport kinds and units

Every vehicle type has a `transport` field:

| Transport | Vehicle unit | A vehicle in the fleet is |
|---|---|---|
| `truck` | One truck | One truck |
| `train` | Locomotive or wagon | A consist: 1 locomotive + 0..10 wagons |
| `plane` | One aircraft | One aircraft |
| `boat` | One ship | One ship |

Rules:

- A truck, plane or ship is one vehicle unit with one type ID.
- A train has `locoTypeId`, `maxWagons` from the loco, and a `units` list. Each unit has its own type ID, condition, cargo load and running cost.
- A train must have a locomotive. It can have 0 wagons (for example, to move to a depot) but earns nothing without wagons.
- Every vehicle has a stable ID, a display name (`Freight Hauler 4`), a route ID, a group ID and a per-unit condition value.
- Stops and depots have a kind: `truck_stop`, `rail_station`, `dock`, `airport`, `road_depot`, `rail_depot`, `boatyard`, `hangar`.
- Routes are typed by transport kind. A route only holds stops of its kind, except for transfer stops in a hub (§8).
- Groups can hold routes of different kinds. This lets one group track a chain, such as "Grain to Bread" with a truck route and a rail route.

### 3.2 Stats and formulas

All speeds use `tilesPerSec` and all money uses integers, as in the current game. One game day is 20 ticks.

| Stat | Truck | Train loco | Train wagon | Plane | Boat |
|---|---|---|---|---|---|
| Purchase cost | yes | yes | yes | yes | yes |
| Running cost per day | yes | yes | yes | yes | yes |
| Speed | `speed` | `maxSpeed` | `speedLimit` | `speed` | `speed` |
| Capacity | `capacity` | none | `capacity` | `capacity` | `capacity` |
| Hill rating 1–5 | `hill` | `hill` + `pullFree` | none | none | none |
| Reliability 0–1 | `reliability` | yes | yes | yes | yes |
| Cargo classes | `cargoClasses` | none | `cargoClasses` | `cargoClasses` | `cargoClasses` |
| Mode limits | none | `maxWagons` | `speedLimit` | `minAirport`, `range` | `draft`, `minDock` |

Formulas:

- **Train speed** = `min(loco.maxSpeed, lowest wagon speedLimit)`.
- **Train effective hill** = `max(1, loco.hill - max(0, ceil((loadedWagons - loco.pullFree) / 4)))`. A loaded wagon counts as 1. A full consist on a climb can drop one or more hill steps.
- **Train capacity** = sum of wagon capacities. Each wagon loads only cargo that matches its own `cargoClasses`.
- **Train purchase cost** = loco cost + sum of wagon costs. **Train running cost** = loco run cost + sum of wagon run costs per day.
- **Reliability** is tracked per unit. A train is as reliable as its weakest unit for breakdown checks. Service in a depot restores every unit for a cost based on condition.
- **Plane flight time** = `ceil(tileDistance / speed * 10) + takeoffTicks + landingTicks`. A leg must be no longer than `range` tiles (straight-line tile distance). `takeoffTicks = 10`, `landingTicks = 10`.
- **Plane ground time** at a stop = 30 ticks (3 s). This is the dwell time.
- **Boat travel time** follows the water path length in tiles divided by `speed`. Dock dwell = 30 ticks (3 s).
- **Train stop dwell** = 20 ticks + 5 ticks per wagon, capped at 70 ticks. A longer train takes longer to load.
- **Truck rules** do not change. Existing dwell, orders and road rules stay as planned.

Integer rule: time and money use ticks and integer dollars. Any fraction in a formula is rounded down, then clamped to the minimum in the formula.

### 3.3 Cargo classes by mode

Cargo classes are the six classes in `docs/GAME_DESIGN.md` §5: `general`, `bulk`, `liquid`, `chilled`, `heavy`, `mail`.

| Mode and class | Cargo classes it can carry |
|---|---|
| Truck | As set by its type (existing roster rules, `VEH-005`) |
| Train loco | None. Wagons carry cargo. |
| Train `open_wagon` | bulk |
| Train `van_wagon` | general, heavy |
| Train `flat_wagon` | heavy, general |
| Train `tank_wagon` | liquid |
| Train `reefer_wagon` | chilled |
| Train `mail_wagon` | mail |
| Plane — all classes | general, mail, chilled, heavy (no bulk, no liquid) |
| Boat — Barge | bulk, general |
| Boat — Coaster | general, bulk, heavy |
| Boat — Tanker | liquid only |
| Boat — Container ship | general, heavy, chilled |

Notes:

- Planes never carry bulk or liquid. Air freight is for high-value and urgent cargo.
- A tanker is a single-purpose ship. This keeps liquid hauling distinct and easy to read.
- Mixed consists are allowed. A train can have a van wagon and a tank wagon. Each wagon loads only compatible cargo at each stop.

### 3.4 Infrastructure and depots

| Building | Footprint | Build cost | Bays | Rule |
|---|---|---:|---:|---|
| Rail track | 1 tile | $450/tile | — | On land. Grade rules from `WLD-006` and `RD-001` apply. |
| Rail bridge or tunnel | Per tile | 2× road bridge/tunnel cost | — | Uses the span, grade and cost rules of `RD-003` and `RD-004`. |
| Rail station | 1×3 platform beside track | $1,800 | 1 | Each extra platform adds 1 bay for $1,200. Must touch a track tile. |
| Rail depot | 2×2 | $2,500 | — | Must touch a track tile. Builds, refits and services trains. |
| River dock | 1×1 on shore | $3,000 | 1 | Touches depth 0 water. Accepts barges. |
| Cargo harbour | 2×2 on shore | $14,000 | 2 | Touches depth 1 water. Accepts barges, coasters and tankers. |
| Deep-water port | 3×3 on shore | $40,000 | 4 | Touches depth 2 water. Accepts all ships. |
| Boatyard | 2×2 on shore | $3,000 | — | Touches any water tile. Builds, refits and services ships. |
| Airstrip | 3×3 flat land | $6,000 | 1 | Accepts Feeder aircraft. Max height step 1 across all 9 tiles. |
| Regional airport | 5×5 flat land | $18,000 | 2 | Accepts Feeder and Regional aircraft. Max height step 1 across all tiles. |
| International airport | 7×7 flat land | $45,000 | 4 | Accepts all aircraft. Max height step 1 across all tiles. |
| Hangar | 2×2 flat land | $2,000 | — | Builds, refits and services aircraft. No runway needed. |

Rules:

- Stops of all kinds use the multi-bay and queue rules from `RD-008` and `RD-009`.
- Stops of all kinds use the catchment rules from `CRG-007`.
- Runway occupancy: an airport can handle one takeoff or landing at a time. A second plane queues in the air and adds one delay step per waiting plane.
- No player-built rail signals in the first version. Rail uses automatic block occupancy: a rail edge holds one train at a time. A second train waits at the edge until it is free. This prevents collisions and keeps track building simple.
- Boats share water tiles. Ships do not block each other. Only docks queue by bay.
- Docks and boatyards need a land tile next to water. Ships never collide with land, bridges or other ships.
- All new buildings are saved. Any new saved field goes through an integration card from the Foreman (§14.4).

### 3.5 Purchase, running cost and resale

- **Purchase:** buying a vehicle or consist happens only at a depot of the matching kind (road depot, rail depot, boatyard, hangar). The dealership can show every type anywhere. The buy action checks the depot kind and the funds.
- **Running cost:** each unit charges its `runningCostPerDay / 20` per tick while it is not sold. Cost is booked to the route's P&L once per tick. An idle vehicle still costs money, so parking and selling are real choices.
- **Resale:** `ECO-004` values each unit from age, mileage and condition. A train is valued loco by loco plus wagons. Removing one wagon in a depot refunds its current resale value. The train must keep its locomotive.
- **Refit:** `VEH-006` covers trucks. For trains, refit swaps wagon types in a rail depot for the price difference and a short time. For planes and boats, refit changes the cargo fit for a cost and time at a hangar or boatyard.
- **Clone:** `FLT-002` supports all modes. Cloning a train copies its consist recipe and route, not its live path or cargo.

### 3.6 Movement and pathfinding

| Mode | Graph | Cache key | Blocking |
|---|---|---|---|
| Truck | Road graph (`RD-001`) | route + graph version | Bays, queues, road traffic |
| Train | Rail graph | route + rail graph version + effective hill | Block occupancy on rail edges, bays |
| Boat | Water tiles with depth ≥ ship draft | route + water version (`WLD-005`) + draft | Bays at docks only |
| Plane | Direct line between airports | route + airport list | Bays and single runway occupancy |

- Train and boat pathfinding uses A* on 4-neighbour tiles, like roads. Planes do not use tile pathfinding.
- Rail and water graphs are cached and rebuilt only on a graph change. A plane path is an O(1) direct segment.
- Stuck recovery (`FLT-012`) must work for every mode: replan, skip, send to depot or sell, without losing cargo.

### 3.7 Names and liveries

- Each vehicle gets an automatic name from its type and a running number per type (`Freight Hauler 4`). The player can rename it.
- `VEH-007` liveries apply to all vehicle types. Trains paint the loco and wagons with the company color and type accent.
- A train row in the fleet list shows the consist size (`5 wagons`) and expands to unit rows.

## 4. Trucks (reconciled, unchanged)

The 24-truck roster in `docs/GAME_DESIGN.md` §4 and cards `VEH-001` to `VEH-012` stay as planned. No truck type is added, removed or renamed by `FLT-015`.

Changes to truck cards are small and only make them transport-aware:

- `FND-006` and `FND-008` add the `transport` field, consist units and building kinds now, so later modes reuse the same state and registry.
- Dealership cards (`VEH-004`, `UI-006`, `VEH-012`) add transport tabs. The truck tab works as planned.
- Fleet cards (`FLT-001` to `FLT-014`) use vehicles of any transport kind. No truck behavior changes.

## 5. Rail freight

### 5.1 Classes

| Class | Job | Loco traits | Typical wagons |
|---|---|---|---|
| Shunter | Starter rail. Short branch lines and depot work. | Cheap, low run cost, low hill, 3–5 wagons | Any |
| Freight | General workhorse for mixed freight and containers. | Balanced speed, hill and cost, 5–8 wagons | Van, flat, tank, reefer |
| Heavy | Heavy bulk and ore on long hauls. | High hill, high `pullFree`, slow, high price, 6–10 wagons | Open, flat, tank |
| Express | Fast parcels, mail and chilled goods. | High speed, high hill, high run cost, 4–7 wagons | Mail, reefer, van |

### 5.2 Wagon types

Wagons are one type each. They have one stat line for all eras. Era style shows in the livery and model accents.

| ID | Name | Cargo classes | Cap | Speed limit | Cost | Run/day | Rel. |
|---|---|---|---:|---:|---:|---:|---:|
| `open_wagon` | Open Wagon | bulk | 40 | 4.2 | 2,200 | 1.5 | 0.90 |
| `van_wagon` | Box Wagon | general, heavy | 34 | 5.5 | 2,400 | 1.2 | 0.94 |
| `flat_wagon` | Flat Wagon | heavy, general | 30 | 5.0 | 1,900 | 1.0 | 0.92 |
| `tank_wagon` | Tank Wagon | liquid | 36 | 4.8 | 2,600 | 1.4 | 0.90 |
| `reefer_wagon` | Reefer Wagon | chilled | 30 | 5.8 | 3,000 | 2.0 | 0.88 |
| `mail_wagon` | Mail Wagon | mail | 24 | 6.4 | 2,000 | 1.0 | 0.95 |

### 5.3 Locomotive roster

Stats are targets. `VEH-008` tunes them against the balance harness. `Hill` is the 1–5 grade rating. `Pull` is `pullFree`: the number of loaded wagons a loco pulls at full hill rating. `Wagons` is `maxWagons`. `Run` is running cost per game day. `Rel.` is base reliability.

| ID | Name | Class | Era | Intro | Cost | Speed | Hill | Pull | Wagons | Run/day | Rel. | Unlock |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `yard_shunter` | Yard Shunter | Shunter | 1 | 2000 | 8,000 | 2.8 | 2 | 2 | 3 | 4.0 | 0.86 | Year 2000 + own 4 vehicles |
| `freight_hauler` | Freight Hauler | Freight | 1 | 2000 | 12,000 | 3.6 | 3 | 3 | 5 | 6.5 | 0.86 | Year 2000 + 30 deliveries |
| `bulk_hauler` | Bulk Hauler | Heavy | 1 | 2001 | 15,000 | 3.0 | 5 | 4 | 6 | 8.0 | 0.84 | Year 2001 + 100 bulk units |
| `parcel_runner` | Parcel Runner | Express | 1 | 2001 | 14,000 | 4.6 | 4 | 3 | 4 | 8.5 | 0.88 | Year 2001 + 5 routes |
| `branch_shunter` | Branch Shunter | Shunter | 2 | 2005 | 16,000 | 3.4 | 3 | 3 | 4 | 6.0 | 0.88 | Year 2005 + own 6 vehicles |
| `mainline_freighter` | Mainline Freighter | Freight | 2 | 2005 | 24,000 | 4.2 | 4 | 4 | 6 | 10.0 | 0.88 | Year 2005 + own 2 trains |
| `ore_hauler` | Ore Hauler | Heavy | 2 | 2005 | 28,000 | 3.4 | 5 | 5 | 7 | 12.0 | 0.86 | Year 2005 + 300 bulk units |
| `express_loco` | Express Loco | Express | 2 | 2005 | 26,000 | 5.4 | 4 | 4 | 5 | 13.0 | 0.90 | Year 2005 + 10 routes |
| `metro_shunter` | Metro Shunter | Shunter | 3 | 2010 | 26,000 | 3.8 | 3 | 4 | 5 | 7.5 | 0.91 | Year 2010 + own 10 vehicles |
| `intermodal_loco` | Intermodal Loco | Freight | 3 | 2010 | 38,000 | 4.8 | 4 | 5 | 7 | 13.0 | 0.91 | Year 2010 + 8 routes |
| `heavy_freight` | Heavy Freight | Heavy | 3 | 2010 | 44,000 | 3.8 | 5 | 6 | 8 | 15.0 | 0.89 | Year 2010 + 600 bulk units |
| `rapid_freight` | Rapid Freight | Express | 3 | 2010 | 42,000 | 6.0 | 5 | 5 | 6 | 16.0 | 0.92 | Year 2010 + 60 deliveries |
| `e_shunter` | E-Shunter | Shunter | 4 | 2015 | 40,000 | 4.2 | 4 | 4 | 5 | 4.5 | 0.94 | Year 2015 + 150 deliveries |
| `e_freighter` | E-Freighter | Freight | 4 | 2015 | 58,000 | 5.2 | 5 | 5 | 8 | 8.0 | 0.93 | Year 2015 + own 10 trains |
| `e_titan` | E-Titan | Heavy | 4 | 2015 | 70,000 | 4.2 | 5 | 7 | 10 | 9.5 | 0.92 | Year 2015 + 1,500 bulk units |
| `e_express` | E-Express | Express | 4 | 2015 | 64,000 | 6.8 | 5 | 6 | 7 | 10.5 | 0.94 | Year 2015 + 250 deliveries |

### 5.4 Rail example builds

| Build | Cost | Cap | Speed | Hill |
|---|---:|---:|---:|---:|
| Yard starter: `yard_shunter` + 2 `van_wagon` | $12,800 | 68 | 2.8 | 1 (loaded) |
| Bulk train: `bulk_hauler` + 5 `open_wagon` | $26,000 | 200 | 3.0 | 3 (loaded) |
| Parcel express: `rapid_freight` + 4 `mail_wagon` | $50,000 | 96 | 6.0 | 4 (loaded) |
| E-Titan bulk: `e_titan` + 10 `open_wagon` | $92,000 | 400 | 4.2 | 4 (loaded) |

## 6. Water freight

### 6.1 Classes and water depth

Water depth comes from the height map, which uses 0 for water:

- **Depth 0 (shore):** water tile next to land (4-neighbour).
- **Depth 1 (coastal):** water tile not next to land, but land is within 2 tiles.
- **Depth 2 (deep):** water tile with no land within 2 tiles.

Rules:

- A ship can travel only on water tiles with `tile depth >= ship.draft`.
- A ship can use a dock when `ship.draft <= dock.maxDraft`.
- `river_dock.maxDraft = 0`, `cargo_harbour.maxDraft = 1`, `deep_port.maxDraft = 2`.
- Docks, depots and ships save no water tiles. The depth map and water graph come from the height map.
- Bridges over water do not block boats. Boats can pass under bridges.

| Class | Draft | Job | Traits |
|---|---|---|---|
| Barge | 0 shallow | River, lake and canal bulk and general freight. | Cheap, slow, small to medium capacity, any dock. |
| Coaster | 1 coastal | Coastal general and bulk freight. | Medium capacity, medium cost, harbour or port. |
| Tanker | 1 coastal | Liquid cargo. | High liquid capacity, slow, high run cost, liquid only. |
| Container ship | 2 deep | Long-haul containers, chilled and heavy goods. | Very high capacity, very expensive, deep-water port only. |

### 6.2 Ship roster

| ID | Name | Class | Era | Intro | Cost | Cap | Speed | Draft | Run/day | Rel. | Unlock |
|---|---|---|---|---:|---:|---:|---:|---:|---|---:|---:|---|
| `river_barge` | River Barge | Barge | 1 | 2000 | 9,000 | 30 | 1.8 | 0 | 4.5 | 0.87 | Year 2000 + 10 routes |
| `coastal_coaster` | Coastal Coaster | Coaster | 1 | 2000 | 22,000 | 56 | 2.4 | 1 | 9.0 | 0.86 | Year 2000 + own 30 vehicles |
| `harbour_tanker` | Harbour Tanker | Tanker | 1 | 2001 | 30,000 | 60 | 2.2 | 1 | 12.0 | 0.85 | Year 2001 + Fuel Run contract |
| `container_coaster` | Container Coaster | Container ship | 1 | 2001 | 48,000 | 110 | 2.6 | 2 | 20.0 | 0.84 | Year 2001 + $250k value |
| `canal_barge` | Canal Barge | Barge | 2 | 2005 | 15,000 | 44 | 2.2 | 0 | 6.0 | 0.89 | Year 2005 + 20 routes |
| `coastal_freighter` | Coastal Freighter | Coaster | 2 | 2005 | 38,000 | 84 | 2.9 | 1 | 12.0 | 0.89 | Year 2005 + 100 deliveries |
| `product_tanker` | Product Tanker | Tanker | 2 | 2005 | 52,000 | 92 | 2.7 | 1 | 16.0 | 0.88 | Year 2005 + Chem contract |
| `boxship` | Boxship | Container ship | 2 | 2005 | 82,000 | 170 | 3.1 | 2 | 27.0 | 0.87 | Year 2005 + own 3 ships |
| `metro_barge` | Metro Barge | Barge | 3 | 2010 | 24,000 | 60 | 2.6 | 0 | 7.5 | 0.91 | Year 2010 + 30 routes |
| `ocean_coaster` | Ocean Coaster | Coaster | 3 | 2010 | 60,000 | 120 | 3.4 | 1 | 16.0 | 0.91 | Year 2010 + 200 deliveries |
| `supertanker` | Supertanker | Tanker | 3 | 2010 | 85,000 | 150 | 3.1 | 1 | 22.0 | 0.90 | Year 2010 + 500 liquid units |
| `container_liner` | Container Liner | Container ship | 3 | 2010 | 130,000 | 250 | 3.6 | 2 | 36.0 | 0.89 | Year 2010 + $2M value |
| `e_barge` | E-Barge | Barge | 4 | 2015 | 40,000 | 80 | 3.0 | 0 | 4.5 | 0.93 | Year 2015 + 50 routes |
| `e_coaster` | E-Coaster | Coaster | 4 | 2015 | 92,000 | 150 | 3.8 | 1 | 9.5 | 0.93 | Year 2015 + 400 deliveries |
| `e_tanker` | E-Tanker | Tanker | 4 | 2015 | 130,000 | 190 | 3.5 | 1 | 13.0 | 0.92 | Year 2015 + 1,000 liquid units |
| `e_container_liner` | E-Container Liner | Container ship | 4 | 2015 | 210,000 | 320 | 4.0 | 2 | 21.0 | 0.92 | Year 2015 + own 15 ships |

## 7. Air freight

### 7.1 Classes and airports

| Class | Minimum airport | Job | Traits |
|---|---|---|---|
| Feeder | Airstrip | Small urgent loads for short and medium hops. | Cheap to buy, small capacity, short range, high run cost per unit. |
| Regional | Regional airport | Regional freight and mail. | Medium capacity, medium range, moderate cost. |
| Jet | International airport | Fast long-haul freight and containers. | Large capacity, long range, high cost. |
| Wide-body | International airport | Very large long-haul freight. | Very large capacity, longest range, highest price and run cost. |

Rules:

- A route leg between two airports must be no longer than the aircraft's `range` in tiles.
- All aircraft carry only `general`, `mail`, `chilled` and `heavy` cargo.
- Airports need flat land (max height step 1 across the footprint, no water). This uses the `WLD-006` grade checks.
- Aircraft do not use the tile grid in flight. A flight is a direct segment at cruise altitude. The renderer shows climb, cruise and descent from the sim progress value.
- One runway movement at a time per airport. Extra aircraft queue in the air.

### 7.2 Aircraft roster

| ID | Name | Class | Era | Intro | Cost | Cap | Speed | Range | Min airport | Run/day | Rel. | Unlock |
|---|---|---|---|---:|---:|---:|---:|---:|---|---:|---:|---|
| `sky_hopper` | Sky Hopper | Feeder | 1 | 2000 | 12,000 | 12 | 3.5 | 32 | Airstrip | 7.0 | 0.86 | Year 2000 + 15 routes |
| `cargo_twin` | Cargo Twin | Regional | 1 | 2000 | 26,000 | 26 | 4.2 | 64 | Regional | 13.0 | 0.86 | Year 2000 + own 20 vehicles |
| `freight_jet` | Freight Jet | Jet | 1 | 2001 | 52,000 | 48 | 6.0 | 120 | International | 24.0 | 0.85 | Year 2001 + $250k value |
| `sky_cruiser` | Sky Cruiser | Wide-body | 1 | 2001 | 95,000 | 90 | 6.2 | 240 | International | 42.0 | 0.84 | Year 2001 + own 3 planes |
| `field_hopper` | Field Hopper | Feeder | 2 | 2005 | 20,000 | 16 | 3.8 | 36 | Airstrip | 9.0 | 0.89 | Year 2005 + 15 routes |
| `regional_cargo` | Regional Cargo | Regional | 2 | 2005 | 42,000 | 36 | 4.7 | 72 | Regional | 17.0 | 0.89 | Year 2005 + 30 deliveries |
| `jet_freighter` | Jet Freighter | Jet | 2 | 2005 | 80,000 | 64 | 6.6 | 135 | International | 30.0 | 0.88 | Year 2005 + $750k value |
| `wide_body` | Wide-Body | Wide-body | 2 | 2005 | 150,000 | 120 | 6.8 | 270 | International | 54.0 | 0.87 | Year 2005 + own 5 planes |
| `metro_hopper` | Metro Hopper | Feeder | 3 | 2010 | 30,000 | 20 | 4.2 | 40 | Airstrip | 11.0 | 0.91 | Year 2010 + 25 routes |
| `regional_freighter` | Regional Freighter | Regional | 3 | 2010 | 62,000 | 48 | 5.2 | 80 | Regional | 21.0 | 0.91 | Year 2010 + 80 deliveries |
| `long_jet` | Long Jet | Jet | 3 | 2010 | 115,000 | 84 | 7.2 | 150 | International | 36.0 | 0.90 | Year 2010 + $2M value |
| `jumbo_freighter` | Jumbo Freighter | Wide-body | 3 | 2010 | 220,000 | 160 | 7.4 | 300 | International | 64.0 | 0.89 | Year 2010 + own 10 planes |
| `e_hopper` | E-Hopper | Feeder | 4 | 2015 | 48,000 | 24 | 4.6 | 44 | Airstrip | 6.0 | 0.93 | Year 2015 + 40 routes |
| `e_regional` | E-Regional | Regional | 4 | 2015 | 95,000 | 56 | 5.6 | 90 | Regional | 12.0 | 0.93 | Year 2015 + 150 deliveries |
| `e_jet` | E-Jet | Jet | 4 | 2015 | 170,000 | 100 | 7.6 | 170 | International | 22.0 | 0.92 | Year 2015 + $5M value |
| `e_jumbo` | E-Jumbo | Wide-body | 4 | 2015 | 320,000 | 190 | 7.8 | 340 | International | 38.0 | 0.92 | Year 2015 + own 20 planes |

## 8. Transfer hubs

Large trains and ships need more cargo than one industry makes. Hubs let several routes feed one large vehicle. They also make chains span modes: truck feeds rail hub, rail line-haul feeds a harbour, ship carries cargo to another coast.

### 8.1 Hub rule

- A stop of one kind within 4 tiles of a stop of another kind forms a hub. All stops within 4 tiles of each other belong to the same hub, including same-kind stops (for example, a truck stop and a rail station).
- Hub membership is derived from stop positions. It is not a new building and does not need its own save data.
- A hub has one shared cargo store keyed by cargo ID. Each lot keeps its `amount`, `ageTicks` and `sourceId`.

### 8.2 Order rule `transfer`

Add a sixth order rule to `FLT-004` through the new card `FLT-016`:

| Rule | At a stop | Effect |
|---|---|---|
| `transfer` | Hub stop | Unload matching cargo into the hub store. No payment. Lots keep their age and source. |
| `load` | Hub stop | Load cargo from the hub store first, then from local industry or town supply. |
| `full` | Hub stop | Same as `load`, but wait until compatible wagons or hold are full, or the hub has no more matching cargo. |

Rules:

- Cargo sold at an industry or town pays once, at the final `sell` (default unload). Transfer never pays.
- Payment uses total trip time since the cargo left its source, across all legs. The time factor keeps working across transfers, so long storage still costs money.
- Cargo in a hub store obeys `CRG-008` decay and spoilage while it waits.
- A hub store is company-owned cargo. Rival companies cannot take it.
- Hub transfer stops count for `CRG-007` catchment and `CRG-009` station rating.

## 9. Progression and unlock pacing

### 9.1 Eras

Eras match the truck roster: Era 1 2000–2004, Era 2 2005–2009, Era 3 2010–2014, Era 4 2015+. All four eras of a transport type ship in the same stage, because a long-running save can already be in a later year when the type is bought.

One game year is about 12 minutes at 1× speed. Era 2 opens near minute 61, Era 3 near minute 122, and Era 4 near minute 183. The first vehicle of each mode unlocks by milestones in Year 2000, so the player can try a new mode long before Era 2.

### 9.2 Unlock ladder

Unlocks stay deterministic. They combine year + milestone + contract, as in `VEH-002`. New milestone counters needed by the roster:

- `ownedByTransport[truck|train|plane|boat]`
- `unitsByCargoClass[general|bulk|liquid|chilled|heavy|mail]`
- `routes`
- `deliveries`
- `companyValue`
- `contractsCompleted`

Suggested ladder:

| Mode | First visible card | First purchase | First big earner | Late goal |
|---|---|---|---|---|
| Trucks | Start: `small_truck` | Minute 0 | `box_truck` at 3 trucks | `e_hauler` |
| Trains | `yard_shunter` from start | Own 4 vehicles | `bulk_hauler` at 100 bulk units | `e_titan` |
| Boats | `river_barge` from 5 routes | 10 routes | `coastal_coaster` at own 30 vehicles | `e_container_liner` |
| Planes | `sky_hopper` from 10 routes | 15 routes | `cargo_twin` at own 20 vehicles | `e_jumbo` |

- Locked cards use the same card design for all modes. They show the year, milestone progress and contract name.
- The dealership opens on the Truck tab. Train, Plane and Boat tabs show the mode, its classes and the first locked card with exact needs.
- A new mode is never forced. Each mode has lanes where it is the best choice, and lanes where another mode is better.

## 10. Fleet management at 100+ vehicles

Fun at scale comes from clear control, not from clicking each vehicle.

### 10.1 One fleet list for all modes

`FLT-007` and `UI-004` change from a truck list to a vehicle list:

- Row: name, transport icon, type class, unit count (trains), route, group, cargo fill bar, status, profit/day, alert badge.
- Columns and filters: transport, class, era, cargo class, route, group, status, alert, profit, age, condition.
- Saved views: All, Trucks, Trains, Boats, Planes, Idle, Alerts, Needs service, Losing money, plus player-saved views.
- Virtualized list. Render only visible rows. Update rows from a dirty set once per tick, never a full DOM rebuild each frame.
- Expand a train row to see its units and swap wagons from the row. Selecting a row focuses the vehicle on the map.

### 10.2 Bulk actions and control

New card `FLT-017` adds bulk actions and saved views:

- Select filtered results (for example, "all trains older than 10 years on route Grain Line") and apply one action: sell, assign route, assign group, refit, send to depot, pause or resume, set auto-replace rule.
- Each bulk action validates every item and returns a summary: done, skipped, failed, total cost, total resale. Money changes only for done items.
- A cost and resale preview shows before confirm.
- Pause/resume replaces selling when a vehicle is not needed for a while. A paused vehicle stays in its route slot, keeps its cargo and costs half running cost.

### 10.3 Automation

Amend `FLT-009`:

- Auto-replace rules by age, condition or era for any transport kind, with a target type or consist recipe.
- A train rule replaces the loco, whole wagon set or one wagon type. It preserves the route and order index.
- Optional "maintain count": keep up to N vehicles of a template on a route. When a vehicle is sold or missing, buy one at a depot when cash allows and a free bay exists.
- All automated buys use the same actions and costs as the player and appear in the ledger.

### 10.4 Alerts and one-click fixes

Amend `FLT-012`:

- Alerts group by cause (`12 vehicles on Route 7 wait at Stop A`), not one row per vehicle.
- Mode alerts: plane out of range for a leg; airport too small; ship draft too deep for a dock or water; train too heavy for a grade; no compatible wagon; full stop; no route; broken path; low condition.
- Each alert offers one or two fixes that call normal actions: change order rule, add a wagon, replan, send to depot, reassign to another route, sell.

### 10.5 Route, group and hub dashboards

- `FLT-008` route P&L works for all modes: route kind, vehicles, load factor, income, running cost, profit/day, cargo waiting.
- `FLT-005` groups can mix transport kinds. A group shows chain P&L: truck leg + rail leg + ship leg + plane leg.
- Hub panels show member stops, shared cargo store, and which routes deliver or collect each cargo.
- `UI-008` map modes show rail lines, water routes, air routes and hub links.

### 10.6 Performance rules

- Route, group and company totals aggregate once per tick, not once per vehicle or unit.
- Path caches: one entry per route and graph version (road, rail, water). Plane paths are direct.
- Train blocks and dock/airport bays use small integer arrays, not object lists scanned per tick.
- Fleet list updates use dirty flags and batched DOM writes.
- Targets: simulation tick p95 under 4 ms for 300 vehicles across all modes; fleet list and replace actions under 16 ms for 100+ vehicles; 60 fps on 256×256 with 300 vehicles using LOD and instancing.

## 11. Balance targets

These targets guide `VEH-008`, the amended `QA-005` and new `FLT-018`:

- Each of the 78 vehicle types has a viable lane or role and a payback window of 5–15 minutes.
- No type is the best choice on every lane. Fast types pay more for speed, era 4 electric types cost more to buy but less to run, and single-purpose types (tanker, reefer, mail) win where that cargo is common.
- Mode split:
  - Trucks win on hauls under about 30 tiles and on low-volume or flexible stops.
  - Trains win on hauls over about 40 tiles with 100+ units per trip and high supply. Rail fixed cost and track cost keep short rail lines weak.
  - Boats win on long water lanes and on bulk/liquid volume. Their low speed and dock cost keep short hops weak. Barges give cheap river access but low speed.
  - Planes win on high-value, urgent cargo over 60+ tiles where a long detour by road or rail is slow. Their price and high run cost keep low-value bulk off planes.
- Industry supply limits and `maxStock` cap large vehicles naturally. Hubs and transfer orders are the way to fill them. Without a hub, a 200-unit train runs partly empty.
- A partly loaded large vehicle must not earn easy money. Running costs are paid per unit, loaded or empty.
- Infrastructure payback counts in the route and company totals: track, stations, bridges, docks, airports and depots count as infrastructure value (`ECO-003`) and investment cost.

## 12. Reconciliation with existing cards

Keep means no change. Amend means a small text change to the card by the Foreman. New means a follow-up card in section 13.

| Card | Action | Change |
|---|---|---|
| `FND-006` (ready) | Amend before claim | Add `transport` to vehicles, stops and depots; add consist units to the vehicle state; stop/depot kinds. |
| `FND-007` | Amend note | v8 schema keeps transport fields and kinds. Later infrastructure saved fields go through a Foreman integration card (§14.4). |
| `FND-008` (ready) | Amend before claim | Registry supports `transport` and mode stats (loco/wagon, airport/range, draft/dock); selectors filter by transport. |
| `FND-013` | Keep | Uses generic actions and events. New modes register as modules. If `main.ts` needs a new hook, Foreman adds an integration card. |
| `VEH-001` | Keep | Stage 1 truck roster unchanged. |
| `VEH-002` | Amend | Unlock rules work for all types; add counters `ownedByTransport`, `unitsByCargoClass`. |
| `VEH-003` | Amend | Unlock state and selectors cover all 78 types. |
| `VEH-004` | Amend | Dealership cards have transport tabs; train tab is a consist builder. |
| `VEH-005` | Amend | Stats and cargo class rules apply to loco/wagon, plane and boat stats. |
| `VEH-006` | Amend | Refit covers wagon swap in rail depot, aircraft at hangar, ship at boatyard. |
| `VEH-007` | Amend | Liveries and colors for all vehicle types and train units. |
| `VEH-008` | Amend | Balance pass covers 78 types, all modes, targets in section 11. |
| `VEH-009` | Amend | Milestones include transport counts and cargo class units. |
| `VEH-010` | Keep | Stage 2 truck roster unchanged. |
| `VEH-011` | Keep | Stage 3 truck roster unchanged. |
| `VEH-012` | Amend | Dealership filters add transport, range, draft and airport columns; comparison works across types. |
| `FLT-001` | Amend | State holds 100+ vehicles of any transport kind; round-trip includes a train consist. |
| `FLT-002` | Amend | Buy, sell and clone any transport kind with depot kind checks; train clone copies consist. |
| `FLT-003` | Amend | Route plans hold a transport kind; state machine calls per-mode movement handlers. |
| `FLT-004` | Keep | Transfer is added by `FLT-016`. |
| `FLT-005` | Amend | Groups can hold routes of different transport kinds for chain P&L. |
| `FLT-006` | Amend | Templates include transport kind and consist recipe. |
| `FLT-007` | Amend | Fleet list covers all transports, units, capacity and saved-view filters. |
| `FLT-008` | Amend | Route P&L and manager support all modes and hubs. |
| `FLT-009` | Amend | Auto-replace and maintain-count for all modes and train units. |
| `FLT-010` | Amend | Service per unit; depots include rail depot, boatyard and hangar. |
| `FLT-011` | Keep | Conditional orders work on route state for any mode. |
| `FLT-012` | Amend | Mode alerts (range, draft, hill, airport size, wagon fit) and grouped alerts. |
| `FLT-013` | Amend | Soak includes 100+ vehicles of any mode; report per-mode tick time. |
| `FLT-014` | Amend | Fleet action performance covers mixed fleet and train units. |
| `RD-008`, `RD-009` | Amend | Multi-bay stops and queues apply to rail stations, docks and airports. |
| `RD-014` | Amend | Road maintenance covers all infrastructure types when added. |
| `CRG-007` | Amend | Catchment covers stops of all kinds and hub stores. |
| `CRG-010` | Amend | Payment uses total trip time across transfers; suitability per mode. |
| `CRG-015` | Keep | Cargo catalog already defines the six cargo classes used here. |
| `ECO-003` | Amend | Company value includes rail, dock and airport infrastructure value. |
| `ECO-004` | Amend | Resale is per unit; trains are valued loco by loco plus wagons. |
| `ECO-006` | Amend | Contracts can ask for mode-specific goals (rail units, sea deliveries). |
| `ECO-010` | Amend | Economy balance covers all modes. |
| `VIS-011` | Amend | LOD and instancing cover trains, ships and aircraft. |
| `UI-002` | Keep | Road build tools stay road-only. Rail, dock and airport tools are new cards. |
| `UI-004` | Amend | Fleet manager UI shows all modes and unit counts. |
| `UI-006` | Amend | Dealership UI has transport tabs; buy errors name the needed depot kind. |
| `UI-008` | Amend | Map modes show rail, water, air routes and hubs. |
| `RIV-002` | Amend | AI network planner considers rail, water and air routes where profitable. |
| `RIV-003` | Amend | AI fleet manager buys and runs all transport kinds using the same actions. |
| `RIV-010` | Amend | AI soak includes rival companies that use trains, ships and planes. |
| `AUD-004` | Amend | Positional mix includes rail, water and air vehicles. |
| `AUD-005` | Amend | Cargo and delivery cues work for all modes. |
| `AUD-008` | Amend | Voice limits apply to mixed fleets. |
| `QA-005` | Amend | Balance harness covers all four modes and lane targets. |
| `QA-014` | Amend | Gate checklist adds rail line and transfer hub when rail extras are done. |
| `QA-015` | Amend | Gate checklist adds boats, planes and mixed-fleet play. |
| `QA-016` | Amend | Gate checklist adds 300 mixed-mode vehicle budget. |

## 13. Proposed follow-up cards for real gaps

The Foreman creates these cards in `docs/backlog/`. IDs are proposals. If another accepted design used the same ID first, the Foreman assigns the next free ID in that lane. All cards are non-integration, omit `planned: true`, and list explicit files only. Every code card must add tests for its rules.

### Stage 2 — Rail freight and hubs (8 cards)

```yaml
id: RD-016
title: Add rail track graph build remove and block pathfinding
stage: 2
lane: roads
size: L
deps: [FND-003, RD-001, RD-003]
write_paths:
  - src/sim/rail/graph.ts
  - src/sim/rail/path.ts
  - tests/sim/rail/graph.test.ts
  - tests/sim/rail/path.test.ts
acceptance:
  - Rail tiles and edges store height, grade, cost and block id; build and remove actions check money and terrain.
  - A* uses effective train hill rating, grade costs and automatic block occupancy; path cache is keyed by rail graph version and route.
  - Two trains cannot occupy the same block; the second waits and then continues.
  - Tests cover build, remove, grade limit, cache invalidation and block queue.
```

```yaml
id: RD-017
title: Add rail bridges tunnels and road crossings
stage: 2
lane: roads
size: M
deps: [RD-016, RD-003, RD-004]
write_paths:
  - src/sim/rail/bridges.ts
  - src/sim/rail/crossings.ts
  - tests/sim/rail/bridges.test.ts
acceptance:
  - Rail bridges and tunnels use road span, grade and cost rules at 2x road cost.
  - Rail tracks can cross a road at grade; road and rail traffic alternate by block rule.
  - Boats can pass under rail bridges over water.
  - Tests cover bridge span, tunnel grade, crossing order and cost.
```

```yaml
id: RD-018
title: Add rail stations platforms depots and bays
stage: 2
lane: roads
size: M
deps: [RD-016, RD-008]
write_paths:
  - src/sim/rail/stations.ts
  - src/sim/rail/depots.ts
  - tests/sim/rail/stations.test.ts
acceptance:
  - Rail station footprints touch track, hold one bay per platform and use multi-bay queue rules.
  - Rail depots accept trains for build, refit and service and connect to adjacent track.
  - Station and depot placement previews cost and footprint before commit; actions validate money and track access.
  - Tests cover placement, bay queue, extra platform cost and depot access.
```

```yaml
id: VEH-013
title: Add train consists and rail vehicle types
stage: 2
lane: vehicles
size: M
deps: [FND-008, VEH-005]
write_paths:
  - src/data/vehicles/railTypes.ts
  - src/sim/fleet/consist.ts
  - tests/vehicles/VEH-013.test.ts
acceptance:
  - Types cover train locos and wagons with transport, class, era, cargo classes, stats and unlock.
  - Consist rules compute speed (lowest limit), effective hill, total capacity per cargo class, purchase cost, running cost and unit condition.
  - Actions add or remove a wagon and swap a wagon type in a rail depot; a train keeps one loco and obeys maxWagons.
  - Mixed-wagon loading fills only compatible wagons and saves and loads the consist.
  - Tests cover all formulas, wagon limits, swap and mixed cargo.
```

```yaml
id: VEH-014
title: Add 16 locomotives and 6 wagon types across 4 rail classes and 4 eras
stage: 2
lane: vehicles
size: M
deps: [VEH-013, VEH-002]
write_paths:
  - src/data/vehicles/railRoster.ts
  - tests/vehicles/VEH-014.test.ts
acceptance:
  - Roster matches the FLT-015 tables: 16 locos in Shunter, Freight, Heavy, Express classes across 4 eras, plus 6 wagon types.
  - Every type has cost, speed, run cost, reliability, cargo classes and exact unlock needs.
  - Registry validation passes; tests cover counts, IDs, classes, eras, stats and unlock rules.
```

```yaml
id: VIS-016
title: Add rail track station depot and train models
stage: 2
lane: visuals
size: M
deps: [RD-016, RD-018, VEH-013]
write_paths:
  - src/render/rail.ts
  - src/render/models/train.ts
  - tests/render/VIS-016.test.ts
acceptance:
  - Instanced low-poly rail track, bridge, tunnel, crossing, station and depot render from sim state.
  - Parametric train models build every loco and wagon type from type data with livery colors and cargo fill.
  - Trains animate along rail edges with wheel and wagon sway; LOD holds with 100 trains.
  - Renderer reads sim state only.
```

```yaml
id: UI-015
title: Add rail build tools train depot and consist builder
stage: 2
lane: ui
size: M
deps: [RD-018, VEH-013, UI-001]
write_paths:
  - src/ui/tools/railBuild.ts
  - src/ui/panels/trainDepot.ts
  - tests/ui/UI-015.test.ts
acceptance:
  - Rail build tool places track lines, bridges, tunnels, stations and depots with ghost cost and footprint.
  - Train depot panel buys a loco, adds or removes wagons and shows live capacity, speed, hill, range and price.
  - Panel calls actions only and shows action errors.
  - Tests cover ghost cost, consist builder state and buy errors.
```

```yaml
id: FLT-016
title: Add transfer orders and multimodal hubs
stage: 2
lane: fleet
size: L
deps: [FLT-004, CRG-007, CRG-008]
write_paths:
  - src/sim/fleet/transfer.ts
  - src/sim/routes/hubs.ts
  - tests/sim/fleet/transfer.test.ts
acceptance:
  - Stops of different kinds within 4 tiles form a hub with one shared cargo store; membership is derived from stop positions.
  - A transfer order unloads matching cargo to the hub store without payment and keeps lot amount, age and source.
  - Load and full orders take hub cargo first, then local supply; final sell pays once using total trip time across legs.
  - Hub cargo decays and spoils; rival companies cannot take it; tests cover transfer, load, spoilage and no double pay.
```

### Stage 3 — Water freight, air freight and fleet scale (10 cards)

```yaml
id: RD-019
title: Add water depth docks and water pathfinding
stage: 3
lane: roads
size: L
deps: [RD-008, CRG-007, WLD-005]
write_paths:
  - src/sim/water/depth.ts
  - src/sim/water/path.ts
  - src/sim/water/docks.ts
  - tests/sim/water/docks.test.ts
acceptance:
  - Depth map derives from the height map: depth 0 shore, 1 coastal, 2 deep.
  - Water A* finds paths per ship draft and caches per route, water version and draft; ships never enter shallow water or land.
  - Dock actions place river dock, cargo harbour, deep-water port and boatyard with access depth, bays, footprint and cost checks.
  - Ships share water tiles; docks queue by bay; tests cover depth, path, dock build, access rules and bay queue.
```

```yaml
id: VEH-015
title: Add 16 ships across 4 boat classes and 4 eras
stage: 3
lane: vehicles
size: M
deps: [RD-019, VEH-002, VEH-005]
write_paths:
  - src/data/vehicles/ships.ts
  - tests/vehicles/VEH-015.test.ts
acceptance:
  - Roster matches the FLT-015 ship table: 16 ships in Barge, Coaster, Tanker and Container ship classes across 4 eras.
  - Every ship has cost, capacity, speed, draft, cargo classes, run cost, reliability and exact unlock needs.
  - Registry validation passes; tests cover counts, IDs, classes, eras, draft, stats and unlocks.
```

```yaml
id: VIS-017
title: Add dock boatyard and ship models with wake
stage: 3
lane: visuals
size: M
deps: [RD-019, VEH-015]
write_paths:
  - src/render/docks.ts
  - src/render/models/ship.ts
  - tests/render/VIS-017.test.ts
acceptance:
  - River dock, cargo harbour, deep-water port and boatyard low-poly models render from sim state.
  - Parametric ship models build every class and era from type data with livery, cargo fill and a simple wake.
  - Ships animate along water paths and turn toward travel direction; LOD holds with 50 ships.
  - Renderer reads sim state only.
```

```yaml
id: UI-016
title: Add dock build tools boatyard and ship dealership
stage: 3
lane: ui
size: M
deps: [RD-019, VEH-015, UI-001]
write_paths:
  - src/ui/tools/dockBuild.ts
  - src/ui/panels/shipDealer.ts
  - tests/ui/UI-016.test.ts
acceptance:
  - Dock build tool previews footprint, water access and depth for each dock type and shows errors.
  - Boatyard panel buys, refits and services ships and shows draft, capacity, speed and price.
  - Panel calls actions only; tests cover preview rules, buy errors and refit buttons.
```

```yaml
id: RD-020
title: Add airports runways and direct flight paths
stage: 3
lane: roads
size: L
deps: [RD-008, CRG-007, WLD-006]
write_paths:
  - src/sim/air/airports.ts
  - src/sim/air/flight.ts
  - tests/sim/air/flight.test.ts
acceptance:
  - Airstrip, regional airport, international airport and hangar place on flat land with footprint, height step, bay and cost checks.
  - Flight legs are direct segments; range and minimum airport size are enforced per aircraft.
  - Flight progress covers takeoff, cruise and landing ticks; one runway movement at a time, extra planes queue in the air.
  - Actions and tests cover placement, range reject, airport size reject, flight time and runway queue.
```

```yaml
id: VEH-016
title: Add 16 aircraft across 4 plane classes and 4 eras
stage: 3
lane: vehicles
size: M
deps: [RD-020, VEH-002, VEH-005]
write_paths:
  - src/data/vehicles/aircraft.ts
  - tests/vehicles/VEH-016.test.ts
acceptance:
  - Roster matches the FLT-015 aircraft table: 16 aircraft in Feeder, Regional, Jet and Wide-body classes across 4 eras.
  - Every aircraft has cost, capacity, speed, range, minimum airport, cargo classes, run cost, reliability and exact unlock needs.
  - Registry validation passes; tests cover counts, IDs, classes, eras, range, stats and unlocks.
```

```yaml
id: VIS-018
title: Add airport hangar and aircraft models with flight animation
stage: 3
lane: visuals
size: M
deps: [RD-020, VEH-016]
write_paths:
  - src/render/airports.ts
  - src/render/models/aircraft.ts
  - tests/render/VIS-018.test.ts
acceptance:
  - Airstrip, regional airport, international airport and hangar low-poly models render from sim state.
  - Parametric aircraft models build every class and era from type data with livery and cargo fill.
  - Aircraft animate takeoff, cruise, descent and ground dwell from sim progress, with altitude and shadow; LOD holds with 50 aircraft.
  - Renderer reads sim state only.
```

```yaml
id: UI-017
title: Add airport build tools hangar and aircraft dealership
stage: 3
lane: ui
size: M
deps: [RD-020, VEH-016, UI-001]
write_paths:
  - src/ui/tools/airportBuild.ts
  - src/ui/panels/aircraftDealer.ts
  - tests/ui/UI-017.test.ts
acceptance:
  - Airport build tool previews footprint, flat-land check and cost for each airport type.
  - Hangar panel buys, refits and services aircraft and shows range, speed, capacity and minimum airport.
  - Panel calls actions only; tests cover preview rules, range warnings and buy errors.
```

```yaml
id: FLT-017
title: Add bulk fleet actions and saved fleet views
stage: 3
lane: fleet
size: M
deps: [FLT-002, FLT-007, FLT-001]
write_paths:
  - src/sim/fleet/bulk.ts
  - src/ui/panels/fleetViews.ts
  - tests/sim/fleet/bulk.test.ts
acceptance:
  - Bulk actions sell, assign route, assign group, refit, send to depot, pause, resume and set auto-replace on 100+ selected vehicles across modes.
  - Each bulk action validates each item, returns done, skipped and failed counts, changes money only for done items, and has a cost preview.
  - Saved views filter by transport, class, status, alert, route, group and profit and persist in the save.
  - Tests cover bulk outcomes, partial failures, pause cost rule and saved views.
```

```yaml
id: AUD-010
title: Add train ship and aircraft voices and cues
stage: 3
lane: audio
size: S
deps: [AUD-004, AUD-005]
write_paths:
  - src/audio/transportVoices.ts
  - tests/audio/AUD-010.test.ts
acceptance:
  - Distinct engine loops and cues for trains (clack, horn), ships (low engine, horn) and aircraft (prop and jet) keyed by transport and class.
  - Depart, arrive and stuck cues fire from sim events; voice caps and cooldowns hold with 100+ mixed vehicles.
  - Audio never mutates sim state; tests cover cue mapping and voice limits.
```

### Stage 4 — Mixed fleet proof (1 card)

```yaml
id: FLT-018
title: Add mixed transport fleet soak and balance report
stage: 4
lane: fleet
size: M
deps: [FLT-013, FLT-016, FLT-017, VEH-014, VEH-015, VEH-016]
write_paths:
  - tests/fleet/FLT-018.test.ts
acceptance:
  - A headless 10-year run on 128 and 256 maps runs 100+ vehicles across trucks, trains, ships and planes with hub transfers and no stuck vehicles or deadlocks.
  - Route, group and hub cargo totals stay consistent with the ledger; save round-trip at year 10 matches.
  - Soak reports tick p95 and memory; 300 mixed vehicles stay under 4 ms tick p95.
  - Balance report shows each class and era has a viable payback window, no type dominates all lanes, and mode split matches section 11 targets.
```

Total: 19 new cards (8 Stage 2, 10 Stage 3, 1 Stage 4).

## 14. Foreman handoff

### 14.1 Exact edits to `docs/GAME_DESIGN.md`

Apply after `FLT-015` is accepted. Do not change the truck tables.

1. **§1 Position.** Replace:
   - `Tycoon 3D is a browser 3D road-freight tycoon in the spirit of OpenTTD.` with `Tycoon 3D is a browser 3D transport tycoon in the spirit of OpenTTD.`
   - `**Pitch:** Grow a 3D road-freight empire: routes, hubs and terminals full of specialized trucks, better vehicles unlocked over time, rivals to beat.` with `**Pitch:** Grow a 3D transport empire: routes, hubs and terminals full of specialized trucks, trains, planes and boats, better vehicles unlocked over time, rivals to beat.`

2. **§2 Networks are the game.** Replace `The player grows from 1 truck to 20, 50, 100+ trucks.` with `The player grows from 1 truck to 20, 50, 100+ vehicles across trucks, trains, planes and boats.` In the next bullet list, replace `Which vehicle class and load rule fits each route.` with `Which transport type, vehicle class and load rule fit each route.` Replace `When to share orders, clone routes, group trucks and replace old vehicles.` with `When to share orders, clone routes, group vehicles, transfer cargo at hubs and replace old vehicles.`

3. **§2 A garage worth unlocking.** Replace the first paragraph with:
   `The game has 78 vehicle types across 4 transport types, 18 classes and 4 eras. Trucks have 24 types in 6 classes, trains have 16 locomotives in 4 classes plus 6 wagon types, planes have 16 types in 4 classes, and boats have 16 types in 4 classes. Each type has distinct capacity, speed, hill power, range, draft, running cost, cargo class and reliability as fits its mode. Unlocks come from game year plus milestones and contracts. Locked cards show exactly what is needed and how far along the player is. New vehicles open new routes and better margins; they are not cosmetic rewards.`

4. **§3 Core loop and pacing.** Replace in the pacing targets:
   - `**30 minutes:** 5–10 trucks, 2–3 routes, first hub.` with `**30 minutes:** 5–10 vehicles, 2–3 routes, first hub.`
   - `**2 hours:** 20–50 trucks, groups, terminals, bridges, town growth, a rival.` with `**2 hours:** 20–50 vehicles, trains on long lanes, groups, terminals, bridges, town growth, a rival.`
   - `**Later:** 100+ trucks on 256×256, full roster, scenarios, company value.` with `**Later:** 100+ vehicles across trucks, trains, planes and boats on 256×256, full roster, scenarios, company value.`
   Add after the pacing list: `Rail cards are visible from the start and pay off in Stage 2. Boat and plane cards appear with their build tools in Stage 3. Each mode ships with all four eras.`

5. **§4 Vehicle roster.** Keep §4.1 (`Classes and eras`, the staged release text, the truck roster table and the unlock rules) as written. Rename the starts of those blocks to fit the new numbering, and insert these new subsections after the truck unlock rules:
   - `### 4.2 Shared fleet model` using sections 3.1, 3.2 and 3.3 of this document.
   - `### 4.3 Infrastructure and depots` using section 3.4 of this document.
   - `### 4.4 Purchase, running cost and resale` using section 3.5.
   - `### 4.5 Rail fleet` using sections 5.1 to 5.4.
   - `### 4.6 Water fleet` using sections 6.1 and 6.2.
   - `### 4.7 Air fleet` using sections 7.1 and 7.2.
   - `### 4.8 Transfer hubs` using section 8.
   - `### 4.9 Fleet management at 100+ vehicles` using sections 10.1 to 10.6.
   - `### 4.10 Unlock pacing` using sections 9.1 and 9.2.

6. **§7 Economy.** Replace:
   - `**Company value:** cash + vehicle resale value + infrastructure value + contracts/reputation, minus debt.` with `**Company value:** cash + vehicle resale value (per unit) + infrastructure value (roads, rail track, stations, bridges, docks, airports) + contracts/reputation, minus debt.`
   - `**Resale:** vehicles lose value with age and mileage.` with `**Resale:** vehicles lose value with age and mileage. A train is valued loco by loco plus wagons.`

7. **§9 3D, camera and readability.** Replace:
   - `- 20+ truck models match the roster and show liveries and cargo fills.` with `- Every vehicle type has a model that matches the roster, liveries and cargo fills: trucks, locomotives, wagons, ships and aircraft.`
   - `- LOD and instancing keep 300 trucks on 256×256 at 60 fps at release.` with `- LOD and instancing keep 300 vehicles across all modes on 256×256 at 60 fps at release.`

8. **§10 Scope and parked features.** Replace `**Needs approval at Stage 2 gate:** passenger vans and passenger stops.` with `**Needs approval at Stage 2 gate:** passenger transport of any kind (passenger vans, trains, planes and boats and passenger stops).` Replace `**In scope now:** trucks, trains, planes and boats.` with `**In scope now:** trucks, trains, planes and boats, with road, rail, water and air freight infrastructure and multimodal hubs.`

### 14.2 Exact edits to `docs/ROADMAP.md`

1. **§1 Shape of the plan.** Replace the first two bullets with:
   - `- **160 planned tasks** across **13 lanes**, plus **24 added cards** (`FND-016`, `CRG-015`, `VIS-015`, `AUD-009`, `FLT-015`, and 19 fleet cards: `RD-016` to `RD-020`, `VEH-013` to `VEH-016`, `VIS-016` to `VIS-018`, `UI-015` to `UI-017`, `FLT-016` to `FLT-018`, `AUD-010`).`
   - `- **5 stages**, with planned task counts **20 / 45 / 45 / 25 / 25**.`
   In the paragraph after the lane table, replace `` `FND-016` is an added Foundation card. `CRG-015`, `VIS-015`, `AUD-009` and `FLT-015` are added Stage 1 cards. They are not counted in the planned totals. `` with `` `FND-016` is an added Foundation card. `CRG-015`, `VIS-015`, `AUD-009` and `FLT-015` are added Stage 1 cards. The fleet design `FLT-015` adds 8 Stage 2 cards, 10 Stage 3 cards and 1 Stage 4 card. Added cards are not counted in the planned totals. ``

2. **§3 Stage 1.** Replace the heading with `## 3. Stage 1 — Network MVP (45 planned tasks + added CRG-015, VIS-015, AUD-009, FLT-015)`. Keep the deliverables and gate unchanged. Add one line at the end of the deliverables list: `- Added cards: industry chains and cargo catalog (CRG-015), terrain/town/grid polish (VIS-015), layered adaptive music (AUD-009), fleet design (FLT-015).` Keep `FLT-015` accepted after the design is integrated.

3. **§4 Stage 2.** Replace the heading with `## 4. Stage 2 — Living Network (45 planned tasks + 8 added fleet cards)`. Add to the deliverables list:
   - `- Rail freight: rail track graph, bridges, tunnels, crossings, stations, depots, train consists, 16 locomotives and 6 wagon types, models, rail build tools and train depot (`RD-016` to `RD-018`, `VEH-013`, `VEH-014`, `VIS-016`, `UI-015`).`
   - `- Multimodal hubs and transfer orders (`FLT-016`).`
   Add to the `QA-014` gate checklist:
   - `- A player can build rail track, a station and a depot, buy a consist and run a profitable long-haul rail line.`
   - `- A truck-to-rail transfer hub moves cargo without double payment.`
   Gate dependencies stay the planned set. The Foreman schedules the added cards before the gate through missions.

4. **§5 Stage 3.** Replace the heading with `## 5. Stage 3 — Rivals and Long Game (25 planned tasks + 10 added fleet cards)`. Add to the deliverables list:
   - `- Water freight: water depth, docks, boatyards, water pathfinding, 16 ships and models, dock tools and ship dealership (`RD-019`, `VEH-015`, `VIS-017`, `UI-016`).`
   - `- Air freight: airports, flight paths, 16 aircraft and models, airport tools and aircraft dealership (`RD-020`, `VEH-016`, `VIS-018`, `UI-017`).`
   - `- Fleet scale: bulk fleet actions and saved views (`FLT-017`), train/ship/aircraft voices (`AUD-010`).`
   Add to the `QA-015` gate checklist:
   - `- River, coastal and deep-water boat routes work, and draft and dock limits are clear.`
   - `- Air routes work with range and airport size limits.`
   - `- Rivals can use rail, water and air routes fairly.`

5. **§6 Stage 4.** Replace the heading with `## 6. Stage 4 — Release Candidate (25 planned tasks + added FLT-018)`. Add to the deliverables list:
   - `- Mixed transport fleet soak and balance report (`FLT-018`).`
   Add to the `QA-016` gate checklist:
   - `- 300 mixed vehicles across roads, rail, water and air meet the tick and 60 fps budgets.`
   - `- Each class and era of all 78 vehicle types is viable on at least one lane.`

6. **§8 First claims.** Replace `- `FLT-015` — design truck, train, plane and boat fleet roster and management (Agent 6 Vehicles, `worker-fleet`)` with `- `FLT-015` — transport fleet design for trucks, trains, planes and boats (Agent 6 Vehicles, `worker-fleet`)`.

7. **§9 Baseline notes.** Add:
   - `- `FLT-015` is the accepted fleet design in `docs/design/fleet.md`. The Foreman turns its 19 proposed cards into backlog extras and applies the card amendments in its section 12.`

### 14.3 Card edits before claim

The Foreman should apply these edits before workers claim the cards:

- **`FND-006` (ready):** add to acceptance: `Types include transport kind (truck, train, plane, boat), train consist units, and stop and depot kinds, so later modes reuse the same state.`
- **`FND-008` (ready):** add to acceptance: `Registry schema includes transport kind and mode stats (loco, wagon, plane range and airport, boat draft and dock); selectors filter by transport.`
- **`FND-007`:** add to acceptance: `v8 saves accept the transport and consist fields; later infrastructure cards that add saved fields use a Foreman integration card.`
- **`FLT-001`:** add to acceptance: `The 100-vehicle round-trip includes vehicles of more than one transport kind, including one train consist.`

Apply the section 12 amendments to later cards when the Foreman updates their stage.

### 14.4 Integration and save work

- `FND-007`, `FND-009`, `FND-013` and the `UI-010` to `UI-014` cards are the only integration cards today. New modes must be modules where possible: `SimModule`, `RenderLayer`, `UiPanel`, `AudioCue`, `DataPack`, registered through the generated registries. This avoids new shared-file edits.
- If a new mode needs a hook in `src/main.ts` or `src/app/**`, or adds a saved field to `GameState` (for example rail tiles, bridges, docks or airports), the Foreman adds an integration card. The card owns the shared file and the save version bump and migration.
- `src/data/costs.ts` is in `CRG-010` write paths and is not a shared file. New mode balance constants go in the new data or sim files of their cards. If a mode needs a new `COSTS` entry, the Foreman assigns it to the integration card or updates the card write paths.

## 15. Risks, parked scope and open choices

- **Rivals and new modes:** Stage 3 rivals must consider trains, ships and planes, or the player can out-earn the AI with the new modes. The RIV-002, RIV-003 and RIV-010 amendments cover this.
- **Art volume:** 78 types is a lot of models. Parametric builders with type-driven size, color and parts keep this cheap. `VIS-016`, `VIS-017` and `VIS-018` include LOD and test checks for this.
- **Transfer exploits:** transfer orders must never pay and must keep cargo age and source. `FLT-016` tests this directly.
- **Rail and water path cost:** auto block occupancy and shared water tiles avoid deadlocks and signal micro. Re-measure in `FLT-018` and `QA-006`.
- **Save growth:** rail and water graphs are saved compactly or rebuilt from tiles. Water depth and paths are rebuilt from heights.
- **Parked:** multiplayer, mods, passenger services (needs approval at the Stage 2 gate), physics engine, ECS, random/gacha unlocks.

## 16. Acceptance mapping for `FLT-015`

- **Extensive fleet of trucks, trains, planes and boats:** section 1, 4, 5, 6 and 7 cover 78 types, 18 classes, 4 eras, stats, costs, progression and fleets of 100+ vehicles in section 10.
- **Reconciles with the 24-truck roster and planned cards:** section 4 and the reconciliation table in section 12.
- **Foreman handoff with exact edits and follow-up cards:** section 14 and the 19 cards in section 13.
- **All four transport types in scope; multiplayer and mods parked:** sections 1, 12 and 15.
- **No game code changes:** only `docs/design/fleet.md` is written. Checks: `bun run typecheck`, `bun run build` and `bun run board verify`.
