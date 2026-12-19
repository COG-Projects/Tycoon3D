# QA-045 — OpenTTD rail signalling, network capacity and station throughput

Stage: 4 · Lane: qa · Card: QA-045 · Agent: agent-a1

## Goal and method

This report compares three OpenTTD systems with Tycoon 3D:

1. rail signal types and rules,
2. junction and crossing capacity,
3. station throughput and loading time.

It then maps each concept to the current Tycoon 3D code and lists the gaps with file or test
evidence. It ends with card-sized proposals for a simple 3D browser version. No source file is
changed by this card.

Method: read `src/sim/rail/**`, `src/sim/roads/**`, `src/sim/fleet/**`, `src/sim/cargo/rating.ts`,
`src/data/settings.ts` and `docs/design/fleet.md`, then read public OpenTTD wiki pages and source
files. Line numbers are from the current `main` worktree.

Short version:

- OpenTTD splits track into signal blocks and lets path signals reserve a route to the next safe
  waiting point. Tycoon 3D has no signal objects. Its rail "blocks" are whole connected track
  groups (`src/sim/rail/graph.ts:228-275`).
- OpenTTD capacity comes from signal spacing, train length and junction layout. Tycoon 3D rail
  pathfinding has turn costs, but the live tick has no occupancy, no crossing lock and no
  capacity model.
- OpenTTD loads and unloads cargo in ticks per slice and adds a penalty when a train is longer
  than its platform. Tycoon 3D loads and unloads at once and always waits 4 ticks
  (`SETTINGS.stationDwellTicks`).
- The Tycoon 3D station rating module and the bay queue module exist and pass tests, but the
  live tick does not call either one.

## 1. OpenTTD signal types and rules

### 1.1 Signal types

OpenTTD has six signal types in `src/signal_type.h`: `Block`, `Entry`, `Exit`, `Combo`, `Path`
and `PathOneWay`. The first four are the legacy block family; the last two are path signals.

| Type | Rule |
|---|---|
| Block signal | A block is all track reachable from the signal up to the next signal, including every branch. The signal is red while any train is in the next block, even if the train is on a different branch. |
| Two-way block signal | Works in both directions. Used on single-track lines and at end-of-line stations. |
| One-way block signal | Stops trains from passing from the back. The hidden back face is permanently red. |
| Entry pre-signal | Acts as a block signal, but is green only when at least one exit or combo signal out of the next block is green. Prevents a train from entering a junction or station throat with no free exit. |
| Exit pre-signal | A block signal whose aspect is read by entry and combo signals. |
| Combo pre-signal | Acts as both entry and exit. Chains of combo signals pass the "some exit is green" state back block by block. |
| Path signal | Red by default. Turns green when the train reserves a route to the next safe waiting point. Safe waiting points are in front of signals, depots and track ends. The back of a path signal is not a safe waiting point, so a reservation runs through it. |
| One-way path signal | A path signal that also blocks trains from passing from the back. |

A path signal does not reserve a whole block. It reserves only the tiles the train will use.
A second train can enter the same block at the same time if its reserved path does not touch
the first path. The OpenTTD project recommends path signals for most junctions and stations.

Legacy pre-signals are still documented, but the manual says path signals solve the same
problems in most cases (station entry choice, single-track lines in both directions).

### 1.2 Placement and one-way rules

- A signal cannot be placed on a junction tile or on a road level crossing tile.
- A signal cannot be placed on a bridge or inside a tunnel. Depots have a built-in signal.
- Dragging a line of signals places them every N tiles. The default density is 4 tiles.
- A path signal should only go where a train can wait without blocking a junction. Because the
  front of a signal is a safe waiting point, do not put a path signal right behind a junction
  unless the whole train can clear the junction before it stops.
- A train chooses a green route toward its destination when branches have one-way signals. It
  waits for the branch toward its destination instead of taking any green branch.
- A single one-sided signal is not always one-way in OpenTTD. The manual notes that a train can
  pass a non-one-way signal from behind as if no signal were there. Only the one-way variants
  block the reverse direction.

Sources:

- https://wiki.openttd.org/en/Manual/Signals
- https://wiki.openttd.org/en/Manual/Building%20signals
- https://wiki.openttd.org/en/Manual/Tutorial/Two%20Tracks
- https://github.com/OpenTTD/OpenTTD/blob/master/src/signal_type.h
- https://github.com/OpenTTD/OpenTTD/blob/master/src/script/api/script_rail.hpp
- https://www.openttd.org/news/2021/11/06/explaining-signals-ui-change
- https://dpk.land/io/ttd/signals

### 1.3 How OpenTTD stores and updates block state

The source notes describe the update rules:

- Any signal that is not a path signal holding a reservation turns red while a train is
  anywhere in the block it leads into. A train in a depot does not count.
- A block runs from signal to signal through junctions, stations, level crossings, tunnels and
  bridges, over the owning company's track only.
- With no train in the block, an entry signal turns red when the block ahead has at least one
  exit or combo signal and none of them is green.
- A combo signal acts as an entry and an exit at once. When an exit or combo signal changes
  color, the block behind it is recomputed, so a chain of combo signals passes the state back
  block by block.

Sources:

- https://frameadvance.net/sources/openttd-source/ (claims list with `src/signal.cpp` line links)
- https://github.com/OpenTTD/OpenTTD/blob/master/src/signal.cpp

## 2. Junction and crossing capacity

### 2.1 Block signals versus path signals

With block signals, all track between two signals is one block. In a Y junction with signals
only before and after the junction, a train on the right arm blocks a train from the lower arm
that wants the free left arm, because the whole junction is one block. Adding block signals
after the junction splits the Y into three blocks (right arm, left arm, centre) and raises
throughput. Path signals get the same result with one path signal before the junction and no
signals behind it: the lower train enters because the left-arm path it reserves is free.

Path signals therefore give higher junction throughput because trains wait only for trains that
use the same reserved track, not for every train in the junction block.

Sources:

- https://wiki.openttd.org/en/Manual/Signals (basic junction and Y example)
- https://www.openttd.org/news/2021/11/06/explaining-signals-ui-change

### 2.2 Signal distance and line capacity

The OpenTTD wiki "Railway Designs" page gives the standard capacity model:

- **Signal distance (SD):** one signal every N tiles. The minimum gap between two full-speed
  trains is at least N + 1 tiles. A line's capacity is set by its largest signal gap, so one
  long gap on a busy line cuts capacity for the whole line.
- **Diagonal track:** trains move about 25% slower on diagonal track in OpenTTD, so diagonal
  sections need tighter signal spacing to keep the same train gap.
- **Train length (TL):** longer trains raise cargo per train but slow acceleration and need
  longer spacing after junctions and stations.
- **Theoretical maximum train density:** `1000 / (TL + SD + 1)` trains per 1000 tiles. For
  4-tile trains and SD 2, this is 140 trains per 1000 tiles. This density is not reached in
  practice.
- **Critical train density:** `1000 / (TL + train gap)`, where the train gap is measured after
  a queue accelerates from rest. The page gives typical measured numbers: a full 4-tile
  MagLev has train gap 12 (critical density 62.5), and an electric rail train has train gap 6
  (critical density 100). It also quotes 25 trains per 1000 tiles as a typical measured value
  for an unoptimised network.
- **Carrying capacity:** `CC_day = TC / (TL + TG) * v_travel`, where TC is train capacity in
  cargo units and v_travel is speed in tiles per day.

Sources:

- https://wiki.openttd.org/en/Community/Railway%20Designs
- https://wiki.openttd.org/en/Manual/Tutorial/Two%20Tracks (count 5 tiles from a junction,
  place the signal on the 6th, so a waiting train clears the junction)

### 2.3 Junction rules of thumb

- Put signals only where a train can wait without blocking a junction. A waiting train must
  fit between the signal and the junction, or it blocks the crossing movement.
- Path signals belong in front of junctions, not right behind them. The reserved path must
  reach a safe waiting point with room for the whole train.
- On station exit lanes, leave about 150% of the longest train length before the merge, and put
  a path signal just before the merge, not after it.
- A single terminus platform serves one train at a time. A Ro-Ro station lets a train enter one
  end and leave the other, so incoming and outgoing trains do not block each other. Ro-Ro
  layouts with path signals scale much better for busy stations.

A community design page gives example figures for 4-5 tile SH25-hauled trains: a compact
path-signal terminus handles about 1500 tons/month, and a compact semi-balanced Ro-Ro station
about 1900 tons/month, close to the limit of a single track.

Sources:

- https://wiki.openttd.org/en/Manual/Building%20railway%20stations
- https://wiki.openttd.org/en/Manual/Railway%20station
- https://wiki.openttd.org/en/Community/Junctionary
- https://wiki.openttd.org/en/Community/Junctionary/Advanced%20path%20signal%20layouts
- https://wiki.openttd.org/en/Community/Railway%20Designs
- https://timberwolf.club/science-redux-station-and-track-designs

### 2.4 Level crossings

- Signals cannot be placed on a road level crossing tile (`Manual/Building signals`).
- OpenTTD roads and rails cross at grade on one tile, and the signalling rules cover the
  crossing inside a block. A bridge or tunnel removes the conflict.

## 3. Station throughput and loading time

### 3.1 Loading and unloading in slices

OpenTTD loads and unloads vehicles in steps, not all at once:

- `PrepareUnload()` sets `load_unload_ticks = 1`, so unloading starts at the first possible
  moment.
- `LoadUnloadVehicle()` runs on `load_unload_ticks` expiry. With gradual loading on, each
  tick loads or unloads at most `GetLoadAmount(v)` units per unit. `GetLoadAmount` starts from
  the engine's `load_amount` and scales it for mail aircraft and cargo multipliers. The result
  is always at least 1.
- If a full-load order reserves cargo, the station reserves capacity for the consist before
  loading, so several vehicles at one station do not race for the same cargo.
- Each cycle's wait is `amount loaded + amount unloaded` ticks before the gradual-loading
  override. With gradual loading on, the wait is a fixed per-vehicle-type table
  `{40, 20, 10, 20}` from TTDPatch.
- `LoadUnloadStation(st)` decrements `load_unload_ticks` for every vehicle at the station and
  then processes loading in the order vehicles entered the station.
- Every wait is at least 1 tick.

Sources:

- https://github.com/OpenTTD/OpenTTD/blob/master/src/economy.cpp (`GetLoadAmount`,
  `UpdateLoadUnloadTicks`, `LoadUnloadVehicle`, `LoadUnloadStation`)
- https://docs.openttd.org/source/d9/ddd/economy_8cpp_source

### 3.2 Train length and platform overhang

`UpdateLoadUnloadTicks` applies `order.station_length_loading_penalty` for trains:

- Each platform tile counts as 2 rail vehicles.
- If the train's total length is greater than the platform length, the wait is doubled and then
  increased by `(overhang * ticks) / 8`.

So a train longer than its platform loads slower, and a long train needs a longer platform (or
more platforms) for the same station throughput.

Source:

- https://github.com/OpenTTD/OpenTTD/blob/master/src/economy.cpp (`UpdateLoadUnloadTicks`)
- https://docs.openttd.org/source/d9/ddd/economy_8cpp_source

### 3.3 Station capacity and cargo decay

- Stations have no fixed capacity and can store large piles of cargo.
- Cargo that waits too long dissolves. The wiki gives three triggers: rating below 50% with
  cargo waiting (random chance tied to rating), more than 4096 units waiting (starts
  truncation), and a hard cap of 32768 units.
- `time_since_pickup` reaches 255 rating intervals and cargo is removed when `selectgoods` is
  on (`UpdateStationRating` in `station_cmd.cpp`).

Sources:

- https://wiki.openttd.org/en/Manual/Stations
- https://wiki.openttd.org/en/Manual/Game%20Mechanics
- https://github.com/OpenTTD/OpenTTD/blob/master/src/station_cmd.cpp

### 3.4 Station rating

OpenTTD computes one rating per cargo type per station. Rating points are on a 0-255 scale and
shown as a percent:

| Factor | Effect |
|---|---|
| Max speed of the last vehicle that loaded this cargo (capped at 255 km/h; road halved, aircraft divided by 12.8) | Above 85 km/h: `(speed - 85) / 4` points, 0 to 17% |
| Age of the last vehicle to load | 2 years: 10 points (4%); 1 year: 20 (8%); 0 years: 33 (13%) |
| Seconds since the last pickup (x4 for ships) | Under 15 s: 130 points (51%); 15-30 s: 95 (37%); 30-60 s: 50 (20%); 60-105 s: 25 (10%) |
| Units of cargo waiting | Under 100: +40 (16%); 101-300: +30 (12%); 301-600: +10 (4%); 601-1000: 0; 1001-1500: -35 (-14%); over 1500: -90 (-35%) |
| Statue in the station town | +26 (10%) |
| Events (ad campaigns, crashes, bribe) | Instant temporary change, e.g. +64 to +160 or -160/-255 |

Rules around the rating:

- Ratings are recomputed every 2.5 days (5 seconds, 185 ticks, `Ticks::STATION_RATING_TICKS`).
- A rating can change by at most 2 points (about 0.78%) per cycle, except events.
- A pickup attempt resets the pickup timer, even when no cargo was available. A full vehicle
  does not reset the timer.
- Rating drives supply: with one station serving an industry, that station receives rating % of
  the produced cargo each production cycle. A poor rating means less cargo and faster decay.
- Rating can be computed per station or per group of stations; the game may count the maximum
  waiting cargo at linked stations when it truncates cargo.
- The UI shows rating in station list bars, and values above about 90% (224 points) display as
  full.

Sources:

- https://wiki.openttd.org/en/Manual/Game%20Mechanics
- https://docs.openttd.org/source/dc/d53/classTicks (`STATION_RATING_TICKS = 185`)
- https://github.com/OpenTTD/OpenTTD/blob/master/src/station_cmd.cpp
- https://github.com/OpenTTD/OpenTTD/blob/master/src/station_base.h
- https://github.com/OpenTTD/OpenTTD/blob/master/src/station_gui.cpp

## 4. Mapping to Tycoon 3D code

Tycoon 3D runs at 10 ticks per second and 20 ticks per game day (`src/data/settings.ts:15,17`).
A train can have one locomotive plus wagons (`src/sim/fleet/types.ts:64`). Rails are tiles with
heights and grades, and track is a set of tiles (`src/sim/rail/graph.ts`).

### 4.1 Signal types and blocks

| OpenTTD concept | Tycoon 3D today | Evidence |
|---|---|---|
| Signal objects with type and direction | None. No signal record exists on `GameState` or rail state. | `src/sim/rail/graph.ts:14-20` defines only tile cost, grade and line rules. `docs/design/fleet.md:132`: "No player-built rail signals in the first version." |
| Signal-delimited block | Automatic block ids: one block per connected rail group. A contiguous line, or a whole junction, is one block. | `src/sim/rail/graph.ts:228-275` (`assignBlocks`, comment "one block per connected rail group"). `tests/sim/rail/path.test.ts:292` checks that a second separate line is block 2. |
| Block signal occupancy | `BlockOccupancy` and `RailBlockController` exist with per-block holder, FIFO wait queue and release grants. | `src/sim/rail/path.ts:46-220`; exercised only by `tests/sim/rail/path.test.ts:199,292`. |
| Entry/exit/combo pre-signals | None. No exit aspect check exists. | No code in `src/sim/rail/**` for pre-signals. |
| Path signal reservation | None. `findTrainPath` can take `occupancy`, `trainId` and a `cache`, and refuses a path when a block is held, but there is no partial-path reservation and no safe waiting point. | `src/sim/rail/path.ts:374-566`; blocked check at lines 404, 524, 566. |
| One-way signals | None for rail. One-way exists for roads only (`src/sim/roads/oneway.ts`). | No rail one-way field in `src/sim/rail/graph.ts`. |
| Signals on junctions/crossings/bridges/tunnels forbidden | Not applicable: no signals. | — |

### 4.2 Live train movement and blocks

- `createTrainMovementHandler` (`src/sim/fleet/liveMovement.ts:231-275`) calls
  `findTrainPath(graph, request.vehicle.tile, target, { hillPower })` with no `occupancy`, no
  `trainId` and no `cache`. The handler has no reservation step at all.
- `liveTick` (`src/sim/fleet/liveTick.ts:326-463` and `tickLiveFleet`) creates no
  `RailBlockController` or `BlockOccupancy`. `RailBlockController` has no caller outside
  `tests/sim/rail/path.test.ts`.
- `drivePath` (`src/sim/fleet/liveMovement.ts:152-207`) moves a vehicle along its stored path
  at a fixed speed. It does not check for another train on the same tile or block, so two
  trains on one track pass through each other.
- The design note `docs/design/fleet.md:132` says "a rail edge holds one train at a time" and
  the acceptance text at `docs/design/fleet.md:526-529` says "Two trains cannot occupy the same
  block". The live tick does not implement either rule.
- Even if the live tick passed `occupancy`, the current block model is too coarse. Because a
  whole connected network is one block, the first train to claim any part of a junction or a
  single-track line would block every other train on the network, including a train on a free
  parallel branch. `findTrainPath` checks `startBlock` and `goalBlock` (`path.ts:404`), so the
  second train would get no path at all. The module test avoids this by using two separate rail
  lines (`tests/sim/rail/path.test.ts:322-350`).

Gap G1: no signal tiles and no way to split automatic blocks. Gap G2: no live occupancy,
reservation or waiting for blocks. Together they mean OpenTTD's block and path rules have no
live counterpart.

### 4.3 Junctions and crossings

- Rail A* charges turn and U-turn costs and hill limits (`src/sim/rail/path.ts:25-44, 335-355`,
  `PATHFIND_RULES` at `src/sim/roads/pathfinding.ts:21-25`). There is no junction capacity
  check and no reserved-path conflict test.
- `src/sim/rail/crossings.ts`:14-20 defines the road/rail crossing lock: one traffic kind holds
  the tile at a time, waiters queue in arrival order, and the lock alternates road/rail when
  both wait. `requestCrossing` and `releaseCrossing` (lines 230-288) are tested in
  `tests/sim/rail/bridges.test.ts:435-540` and `tests/save/RD-021.test.ts:240-241`.
- `requestCrossing`, `releaseCrossing` and `syncRailCrossings` have no caller in
  `src/sim/fleet` or `src/sim/core` (search of `src/`). Trucks and trains drive through a
  crossing tile without asking for the lock, so the crossing rule never runs in play.
- Rail bridges and tunnels use separate graph views (`src/sim/rail/bridges.ts`), but the live
  train handler calls plain `getRailGraph`, so a gap tile breaks a rail route. This is covered
  in `docs/design/analysis-networks.md` and is a related but separate gap.

Gap G3: crossing lock exists but is not wired into live truck or train movement. Gap G4: no
junction conflict check or capacity metric.

### 4.4 Stations: placement, bays and entry

- A rail station is a 1x3 platform with 1-4 bays, capacity 10 units per bay, base cost 1800
  and 1200 per extra bay (`src/sim/rail/stations.ts:15-22`). The footprint is always 3 tiles;
  it does not grow with train length (`RAIL_STATION_RULES.footprintTiles = 3`).
- Placement needs any adjacent rail tile (`src/sim/rail/stations.ts:340`) and does not require
  a track on the entry tile.
- In `src/sim/rail/stations.ts:215-227`, `stationEntryExit` returns the same tile for entry
  and exit: both are the anchor tile plus the facing direction. In `src/sim/roads/stops.ts:333-341`,
  the generic `getStopLayout` for `rail_station` sets distinct entry and exit tiles:
  `anchor + facing + platform` and `anchor + facing - platform`. The two rail station models
  disagree. The live tick reads `record.entry` from `state.railStations`
  (`src/sim/fleet/liveTick.ts:144-155`), which is the first model.
- `tests/sim/fleet/FLT-025.test.ts:344-472` shows the current live path works when the station
  faces the track: station anchor `(bx+5, by+4)`, orientation 2, entry `(bx+5, by+5)`, on the
  rail line. If the entry tile is not rail, `findTrainPath` fails and the train shows "No rail
  route to stop ...".

Gap G5: no distinct entry and exit, no ro-ro style through platform, and no check that the
entry tile has rail. This limits station throughput and can make a valid-looking station
unreachable.

### 4.5 Bay queues and concurrent service

- `RailStationBayController` (`src/sim/rail/stations.ts:531-533`) extends `DockBayController`.
  It is used only in `tests/sim/rail/stations.test.ts:150`.
- `requestBay`, `beginService` and `releaseBay` (`src/sim/roads/queues.ts:205,300,336`) have no
  caller in `src/sim/fleet` or `src/sim/core`. `tests/sim/roads/queues.test.ts` confirms the
  queue rules apply to rail stations, docks and airports ("same queue rules apply to rail
  stations, docks and airports (FLT-015)").
- `serveLiveStop` (`src/sim/fleet/liveTick.ts:326-463`) does not check bay count. Any number of
  trains with the same stop can arrive, dwell and trade at the same time. A 1-bay station and
  a 4-bay station differ only in cargo capacity (10 vs 40) and cost, not in how many trains
  they serve at once.

Gap G6: bay queues exist but are not wired into the live tick. Station bay count has no effect
on service concurrency.

### 4.6 Loading time and station throughput

- `SETTINGS.stationDwellTicks = 4` ticks at 10 ticks/s (`src/data/settings.ts:15,19`).
  `SETTINGS.stopCargoCap = 10` units per stop/bay (`src/data/settings.ts:23`,
  `src/sim/roads/stops.ts:36-37`).
- `serveHubStop` loads and unloads all accepted cargo in one call at arrival. Its `dwellTicks`
  default is always `SETTINGS.stationDwellTicks`, regardless of units moved, vehicle kind,
  train length or platform size (`src/sim/fleet/transfer.ts:369,408,618`).
- `serveLiveStop` returns that dwell value or `fullLoad` with 0 dwell (`src/sim/fleet/liveTick.ts:446-451`).
  `waitForFullLoad` holds the train at zero dwell ticks until it fills or the order changes.
- There is no gradual loading, no per-unit tick cost, and no station-length overhang penalty.
  A 1-wagon train and a 10-wagon train wait the same 4 ticks at a 3-tile platform.
- Rail stations have no cargo supply of their own. `localSupplyAt` (`src/sim/fleet/liveTick.ts:300-324`)
  reads only legacy `state.stations` entries with an `industryId`. Cargo for a rail station
  arrives through hub stores and transfer lots (`src/sim/fleet/transfer.ts`, `src/sim/routes/hubs.ts`).
  The FLT-025 hub test uses a truck-to-rail transfer for this reason.
- Cargo waiting in a hub store has no cap. The only "capacity" numbers on a rail station are
  `RAIL_STATION_RULES.capacityPerBay * bays` in the placement quote
  (`src/sim/rail/stations.ts:363`), which no live service code reads.

Gap G7: loading time is constant and independent of cargo amount and train length. Gap G8:
station capacity numbers are not enforced in live service, and rail stations have no local
supply or waiting cargo of their own.

### 4.7 Station rating

- `src/sim/cargo/rating.ts` implements a 0-100 station rating with:
  - service frequency weight 0.45 (visits in the last 20 game days, 8 visits for full score),
  - reliability weight 0.30 (mean effective reliability of visits),
  - waiting cargo age weight 0.25 (amount-weighted `lotValueFactor`),
  - supply multiplier from 0.5 at rating 0 to 1.5 at rating 100, and labels poor/fair/good/excellent
    at 40/60/80 (`RATING_RULES` lines 22-36, `stationRating` lines 229-279).
- `stationRating`, `recordStationVisit` and `supplyMultiplier` have no caller outside
  `src/sim/cargo/rating.ts` in `src/` (search of `src/`). The live tick never records a visit
  and never multiplies station supply by rating.
- OpenTTD rating is per cargo type, includes the speed and age of the last loading vehicle and
  the time since last pickup, updates every 185 ticks with a 2-point change cap, and affects
  how much produced cargo reaches each station. Tycoon 3D rating is per stop/hub, based on
  visits and reliability and cargo age, with no speed term, no pickup-recency timer and no
  incremental update cap.

Gap G9: rating module is not wired into live tick or supply. The rating formulas differ from
OpenTTD by design, so the gap is wiring and one or two missing factors, not a full port.

### 4.8 Line capacity and metrics

- There is no rail flow tracker, no rail congestion model and no signal-distance concept.
  `src/sim/roads/flow.ts:15-19` (`edgeCapacityPerTick: 4`, `busyRatio: 0.5`,
  `jammedRatio: 1`) and `src/sim/roads/congestion.ts:27-43` (max delay 8 ticks) cover roads
  only, and neither is called from the live tick.
- `tests/sim/roads/congestion.test.ts` and `tests/sim/roads/flow.test.ts` cover those modules.
  There is no `tests/sim/rail/congestion.test.ts` or rail flow test.
- Train speed uses the slowest unit's speed (`fleetVehicleSpeed`, `src/sim/fleet/liveMovement.ts:76-85`).
  `drivePath` moves at constant speed (`liveMovement.ts:152-207`): no acceleration, braking,
  curve slowdown or slope slowdown, and no wait at signals.
- There is no way to measure trains per hour through a junction or station in the current game.

Gap G10: no rail capacity model, no signal spacing, no rail throughput metric.

## 5. Gaps summary

| # | Gap | Evidence |
|---|---|---|
| G1 | No rail signal tiles; blocks are whole connected rail groups | `src/sim/rail/graph.ts:228-275`; no signal type in rail state |
| G2 | Live trains do not pass `occupancy`/`trainId`/`cache`; no block waiting | `src/sim/fleet/liveMovement.ts:231-275`; `RailBlockController` unused outside `tests/sim/rail/path.test.ts` |
| G3 | Rail crossing lock not called by live truck/train movement | `src/sim/rail/crossings.ts:230-288`; no caller in `src/sim/fleet` |
| G4 | No junction conflict check, no one-way rail, no path reservation | `src/sim/rail/path.ts:335-355` has turn costs only |
| G5 | Rail station entry equals exit and is not required to be rail; two station layout models differ | `src/sim/rail/stations.ts:215-227,340` vs `src/sim/roads/stops.ts:333-341` |
| G6 | Bay queue and `RailStationBayController` not used in live service | `src/sim/rail/stations.ts:531-533`, `src/sim/roads/queues.ts:205,300,336`; `serveLiveStop` |
| G7 | Fixed 4-tick dwell for all loads and train lengths; no gradual loading | `src/data/settings.ts:19`; `src/sim/fleet/transfer.ts:369,618` |
| G8 | Rail station capacity and platform size not enforced; no local supply at rail stations | `src/sim/rail/stations.ts:363`; `src/sim/fleet/liveTick.ts:300-324` |
| G9 | Station rating module not called in `src/` and lacks speed/pickup-recency factors | `src/sim/cargo/rating.ts:22-36,229-279`; no caller |
| G10 | No rail flow, rail congestion, acceleration/slope speed or throughput metrics | `src/sim/roads/flow.ts`, `congestion.ts` are road-only; `liveMovement.ts:152-207` |

## 6. Card-sized proposals for a simple 3D browser version

Design rule for these proposals: copy the OpenTTD ideas that matter for a solo 3D browser
tycoon (blocks, one-way signals, path reservation near junctions, platform overhang, station
rating), and skip pre-signal chains and signal micro-management. Keep every rule on tile data
in `src/sim`, no Three.js.

Next free IDs at this writing: RD-026, FLT-031, CRG-025, QA-049 (QA-046..QA-048 are taken).

1. **RD-026 (S) — Add rail signal tiles and split automatic blocks.** Extend rail state with
   optional `signals: [{ x, y, dir, oneWay }]`; keep automatic whole-group blocks when there
   are no signals. A signal splits a block at its tile and sets direction. Placement rules: rail
   tile only, not on a road crossing, not on a junction tile (degree > 2) unless straight.
   Files: `src/sim/rail/graph.ts`, new `src/sim/rail/signals.ts`, `tests/sim/rail/signals.test.ts`.
   Acceptance: with two signals on one straight line, a graph has three blocks; removing a
   signal merges blocks; `sanitizeRailState` keeps valid signals and drops bad ones.

2. **FLT-031 (S) — Use block occupancy and the rail path cache in live trains.** Add a
   `RailBlockController` and `RailPathCache` to `LiveFleetRuntime`. In `createTrainMovementHandler`
   pass `occupancy`, `trainId: vehicle.id` and `cache`, and call `requestEntry` before entering
   a block and `releaseBlock` after leaving it. When a block is held, the train waits with a
   clear alert instead of replanning in a loop. Files: `src/sim/fleet/liveMovement.ts`,
   `src/sim/fleet/liveTick.ts`, `tests/sim/fleet/FLT-025.test.ts` (or a new `FLT-031.test.ts`).
   Acceptance: two trains on one single-track line; the second waits behind the first; after
   the first releases, the second proceeds. This matches the design text in `fleet.md:132`.

3. **RD-027 (M) — Path reservation through junctions.** Add a simple path-reservation table:
   a train reserves the tiles of its path up to the next safe waiting point (signal, station
   entry, depot or track end). Two trains can enter the same block at once when their reserved
   tile sets do not overlap. Add one-way signal support to the rail A* (penalize or reject
   reverse passage). Files: `src/sim/rail/path.ts`, new `src/sim/rail/reservations.ts`,
   `tests/sim/rail/reservations.test.ts`. Acceptance: two trains crossing a Y junction on
   different branches both proceed; two trains merging on one branch serialize; one-way signal
   rejects a reverse path.

4. **RD-028 (S) — Wire rail crossings into live movement.** In the truck and train handlers,
   call `requestCrossing(state, x, y, kind, id, tick)` when entering a crossing tile and
   `releaseCrossing` when leaving it. Wait on the current tile when not granted, with an alert.
   Files: `src/sim/rail/crossings.ts` (only if a helper is needed),
   `src/sim/fleet/{liveMovement,stateMachine}.ts`, `tests/sim/rail/crossings_live.test.ts`.
   Acceptance: one road and one rail vehicle reach a crossing on the same tick; only one
   enters; the other enters after release; alternation holds across two rounds.

5. **RD-029 (S) — Fix rail station entry and exit layout.** Make `src/sim/rail/stations.ts`
   use the same entry/exit math as `getStopLayout` in `src/sim/roads/stops.ts:333-341`
   (`entry = anchor + facing + platform`, `exit = anchor + facing - platform`), require the
   entry tile to carry rail, and keep the orientation preview consistent. Files:
   `src/sim/rail/stations.ts`, `tests/sim/rail/stations.test.ts`,
   `tests/sim/fleet/FLT-025.test.ts`. Acceptance: a station that touches track only at an
   unrelated corner is rejected; a valid facing station has distinct entry and exit tiles; the
   FLT-025 train test still passes.

6. **FLT-032 (S) — Bay queue for live stops, starting with rail stations.** In `serveLiveStop`,
   reserve a bay with `RailStationBayController` (or `requestBay` from `roads/queues.ts`) when
   a vehicle arrives and release it on departure. A full station holds the train at the stop
   with a "waiting for free bay" alert. The bay count then limits how many trains trade at
   once. Files: `src/sim/fleet/{liveTick,transfer}.ts`, `src/sim/rail/stations.ts`,
   `tests/sim/fleet/FLT-025.test.ts`. Acceptance: two trains at a 1-bay rail station do not
   load in the same tick; the second starts after the first releases the bay; a 2-bay station
   serves both at once. Reuse the existing RD-009 queue tests as the rule source.

7. **FLT-033 (S) — Loading time from cargo amount and train length.** Replace the fixed
   `SETTINGS.stationDwellTicks` for service results with
   `base + ceil(unitsLoaded / loadRate) + ceil(unitsUnloaded / loadRate)` and add a platform
   overhang penalty when the train's unit count exceeds `platformTiles * 2` (OpenTTD's
   `station_length_loading_penalty` rule). Keep a small floor (at least 1 tick) and keep
   `fullLoad` at 0 dwell. Files: `src/sim/fleet/transfer.ts`, `src/sim/fleet/liveTick.ts`,
   `src/data/settings.ts` (new `loadRate` and `overhangPenalty` constants),
   `tests/sim/fleet/FLT-025.test.ts`. Acceptance: moving 40 units takes longer than moving 10;
   a train longer than the 3-tile platform takes longer than a short train with the same load;
   an empty stop still takes the base ticks.

8. **CRG-025 (S) — Wire station rating into live visits and supply.** Call
   `recordStationVisit` when a vehicle arrives at a stop (reliability from
   `getVehicleReliability`), call `stationRating` on supply ticks, and multiply stop supply by
   `supplyMultiplier(rating)`. Include a simple pickup-recency term (time since last visit)
   like OpenTTD if it fits in the card; otherwise keep the three existing terms. Files:
   `src/sim/cargo/rating.ts`, `src/sim/fleet/liveTick.ts`, `src/sim/core/tick.ts`,
   `tests/sim/cargo/CRG-009.test.ts` (or the existing rating test file). Acceptance: a stop with
   no visits has rating 0 and 0.5 supply; regular reliable visits raise it toward 100 and
   1.5 supply; the live tick changes supply over 20 game days.

9. **QA-049 (S) — Add a rail throughput probe.** Add a headless probe test or script that
   builds a straight line with two signal blocks, a Y junction, a 1-bay terminus and a 2-bay
   through station, runs trains for one game year, and reports trains per game day and cargo
   moved per game day. Files: `tests/sim/rail/throughput.test.ts` (or `scripts/` only if the
   shared gate allows it). Acceptance: deterministic output for a fixed seed; the 2-bay station
   moves more cargo than the 1-bay station; the report gives a baseline for G4 and G10.

Order of work: RD-026 and FLT-031 first (collision safety), then RD-029 and FLT-032 (station
fixes), then RD-027 (junction throughput), FLT-033 and CRG-025 (time and rating), then RD-028
and QA-049.

## 7. Open questions

1. Signals as a new tile type or a flag on a rail tile? A flag on the rail tile keeps the
   existing rail state shape, but a signal also has a direction and one-way flag. Proposal
   RD-026 assumes a separate optional list keyed by tile.
2. Should automatic whole-group blocks stay when there are no signals, or should track with no
   signals be unsignalled and allow one train at a time per component? Keeping the current
   fallback avoids breaking existing saves and tests.
3. Should station rating stay per stop/hub, or become per cargo like OpenTTD? Per stop/hub is
   simpler for the current UI and hub store; CRG-025 assumes it stays per stop/hub.
4. How long is a rail wagon in tiles for the overhang rule? Trains are rendered as multiple
   units but move as one tile token (`src/sim/fleet/liveMovement.ts:152-207`), so the proposal
   uses unit count compared with `2 * platformTiles`, not measured tiles.

## 8. Evidence summary

- OpenTTD sources: wiki pages `Manual/Signals`, `Manual/Building signals`,
  `Manual/Tutorial/Two Tracks`, `Manual/Railway station`, `Manual/Building railway stations`,
  `Manual/Stations`, `Manual/Game Mechanics`, `Community/Railway Designs`, `Community/Junctionary`,
  `Community/Junctionary/Advanced path signal layouts`; source files `src/signal_type.h`,
  `src/signal.cpp`, `src/economy.cpp`, `src/station_cmd.cpp`, `src/station_base.h`,
  `src/station_gui.cpp`, `src/script/api/script_rail.hpp`; docs.openttd.org `economy.cpp` source
  and `Ticks` class; `openttd.org` news post on path signals; `frameadvance.net` source claims
  page; `timberwolf.club` station design figures.
- Tycoon 3D sources: `src/sim/rail/{graph,path,stations,crossings}.ts`,
  `src/sim/roads/{stops,queues,flow,congestion,junctions,pathfinding}.ts`,
  `src/sim/fleet/{liveMovement,liveTick,transfer,stateMachine}.ts`,
  `src/sim/cargo/rating.ts`, `src/data/settings.ts`, `docs/design/fleet.md`,
  `docs/design/analysis-networks.md`.
- Tests cited: `tests/sim/rail/path.test.ts`, `tests/sim/rail/stations.test.ts`,
  `tests/sim/rail/bridges.test.ts`, `tests/sim/rail/graph.test.ts`,
  `tests/sim/roads/queues.test.ts`, `tests/sim/roads/congestion.test.ts`,
  `tests/sim/roads/flow.test.ts`, `tests/sim/fleet/FLT-025.test.ts`,
  `tests/save/RD-021.test.ts`.
- Focused tests run for this card: `bun test tests/sim/rail tests/sim/roads/queues.test.ts
  tests/sim/roads/congestion.test.ts tests/sim/roads/flow.test.ts
  tests/sim/fleet/FLT-025.test.ts` — 48 pass, 0 fail, 8 files.
- Full gate: `bun run check` (see PR note).
- No source file is changed by this card. This file is the only write path.
