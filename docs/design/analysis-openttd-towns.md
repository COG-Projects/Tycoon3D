# QA-046 — OpenTTD towns, passengers, mail and world growth compared with Tycoon 3D

Analysis card. Docs only: no source files change. All OpenTTD facts cite public URLs; all
Tycoon 3D facts cite files and tests in this repo at `card/QA-046-agent-a2` (base `main`,
commit before this card).

## 1. Sources

| Id | Source |
| --- | --- |
| S1 | OpenTTD Manual, Towns — https://wiki.openttd.org/en/Manual/Towns |
| S2 | OpenTTD Manual, Local authority — https://wiki.openttd.org/en/Manual/Local%20authority |
| S3 | OpenTTD Manual, Game Mechanics (local authority rating, passenger and mail generation, delivery payments) — https://wiki.openttd.org/en/Manual/Game%20Mechanics |
| S4 | OpenTTD source `src/town_cmd.cpp` (master): `GrowTown`, `GetNormalGrowthRate`, `CountActiveStations`, `TownGenerateCargo`, `TownActionFundBuildings`, `TownActionRoadRebuild`, `TownActionAdvertiseLarge` — https://github.com/OpenTTD/OpenTTD/blob/master/src/town_cmd.cpp |
| S5 | OpenTTD source `src/town.h` (`TOWN_GROWTH_RATE_NONE`, `MAX_TOWN_GROWTH_TICKS`, growth goals) — https://github.com/OpenTTD/OpenTTD/blob/master/src/town.h |
| S6 | OpenTTD GameScript API `GSTown` (cargo goals, `SetGrowthRate`) — https://docs.openttd.org/gs-api/classGSTown |
| S7 | OpenTTD source `src/table/settings/economy_settings.ini` (`town_growth_rate` default 2, range 0..4; `initial_city_size` default 2) — https://github.com/OpenTTD/OpenTTD/blob/master/src/table/settings/economy_settings.ini |
| S8 | rubenwardy, "Why OpenTTD cities stop growing, and how to reach a million" (2026-11-26) — https://blog.rubenwardy.com/2026/11/26/openttd-town-growth/ |
| S9 | TTDPatch manual, town growth table (original game numbers) — http://ttdpatch.net/Manual/TTD-Town-Growth.html |

## 2. How OpenTTD works

### 2.1 Town growth (S1, S4, S5, S8)

- Every town has a timer. When the timer reaches zero, `GrowTown` makes one attempt: it
  places one house or extends/bridges/tunnels the town road network, then resets the timer
  to `growth_rate`. A failed attempt retries sooner (`min(growth_rate, TOWN_GROWTH_TICKS-1)`)
  — S4 `TownTickHandler`.
- Growth rate comes from a fixed table indexed by the number of **active stations** near
  the town (up to 5), lowered by "Fund new buildings", halved for a city (`larger_town`),
  and divided by town size `num_houses / 50 + 1` (bigger towns grow faster). The default
  table (`GetNormalGrowthRate`, S4): normal `{320, 420, 300, 220, 160, 100}` ticks per
  attempt for 0..5 active stations; funded `{120, 120, 120, 100, 80, 60}`. The
  `town_growth_rate` setting shifts the ticks (default 2 = ×1, range 0..4, S7).
- A station is **active** when it loaded or unloaded cargo in the last 50 days
  (`time_since_load <= 20 || time_since_unload <= 20`, 2.5 days per unit, S4
  `CountActiveStations`; S1 "at least one item of cargo at up to five stations within town
  influence within a 50 day period"). Any cargo type counts; amount does not.
- New houses go on empty tiles next to town roads. The town builds roads as it expands
  (crossroads every 2–3 tiles), and road distance from the centre — not straight-line
  distance — decides where houses appear (S1). Diagonal rail tracks, signals, water, or a
  ring of player track can hem a town in completely (S1).
- Towns also replace old houses with larger ones, so population dips briefly while a new
  building is in construction (S1).
- Climate adds cargo goals: Sub-Arctic towns above the snow line need 1 t of food per month
  to grow fast; Sub-Tropical desert towns need 1 t food and 1,000 L water per month
  (`TownAcceptanceEffect::Food/Water` goals, S1, S5). Temperate and Toyland need no cargo.
- Towns grow slowly with no service at all (S1). Custom growth rate and cargo goals can be
  set by Game Scripts (S6).

### 2.2 Passengers and mail generation (S1, S3, S4)

- Every 256 ticks each house tile rolls a random value `X` in 0..255 for passengers. If
  `X < population` of the tile, it generates `X/8 + 1` passengers. Mail uses a second roll
  against the house's mail generation multiplier instead of population (S3).
- During a recession both are halved (rounded up) (S1, S3, S4 `TownGenerateCargo`).
- Newer code has a binomial per-tick generation mode and scales output by cargo scale (S4).
- Station rating (speed, age, time since pickup, waiting cargo, statue, adverts, crashes) and
  the share of cargo allocated to a station are separate mechanics (S3).

### 2.3 Cargo acceptance in towns (S1, S4)

- A house accepts cargos by its `accepts_cargo` / `TownAcceptanceEffect` (goods, food, mail
  and NewGRF effects). A station in town is offered a cargo for acceptance only when the
  buildings in its coverage area add up to at least 8/8 of that cargo's acceptance (S1).
- A town's cargo acceptance grows with its buildings: new houses can add acceptance of
  goods or food (S1 "Sometimes new buildings will increase the number and amount of cargos
  accepted in a town"). `AddAcceptedCargoOfHouse` in S4 computes per-house acceptance.
- Town industries (Bank >1200 pop in Temperate, Water Tower in desert) appear by population
  (S1).

### 2.4 Town ratings and local authority (S2, S3, S4)

- Each company has a separate **local authority rating** per town from −1000 to +1000,
  starting at +500 (S3: Atrocious −1000..−400, Very Poor −399..−200, Poor −199..0, Mediocre
  0..200, Good 201..400, Very Good 401..600, Excellent 601..800, Outstanding 801..1000).
- Actions that lower it: clearing trees (also by levelling) −35; removing a town road −18
  edge or −50 inner; removing a town tunnel/bridge −250 (stops at 0 limit); removing a river
  tile −200; demolishing a town house (house removal rating); idle station −15/month;
  failed bribe −255 (S2, S3).
- Actions that raise it: planting trees +7 up to 220; each active station (cargo moved in
  the last 50 days) +12/month; +5/month recovery while below 200; 13-in-14 bribe +200 up to
  800; a statue +26 station rating and looks (S2, S3).
- Permission gates: new station needs rating ≥ −200 (Poor) (S1, S2); removing town roads
  and town tunnels/bridges needs a higher rating that depends on the difficulty "local
  authority attitude" (S3, S4 `CheckAllowRemoveTownRoad`-style table).
- Local authority window actions (S2, S4): advertising campaigns (small/medium/large, +64/
  +112/+160 station rating within 10/15/20 tiles), build statue, **fund new buildings**
  (3 months of faster growth, `fund_buildings_months = 3`, one bonus house with a delay so
  spam cannot outrun 1 house per 2 growth ticks), **fund local road construction** (6
  months of road rebuilding, no speed gain — mainly a multiplayer grief tool), **buy
  exclusive transport rights** (12 months), **bribe** (risk of being caught: lose rating
  and no contact for 6 months, disabled when Outstanding, setting-gated).

### 2.5 Land use (S1, S4)

- Town growth places roads and houses on the grid; pre-built player roads on the town grid
  make houses appear without spending attempts on roads (S1). Free space and connected road
  distance limit final size; a 1M city needs roughly 150–200 tiles across (S1).
- The town clears sloped land for roads (1 in 6 chance per attempt, S4), builds bridges and
  tunnels, and cannot cross diagonal rail or signals (S1).
- Magic bulldozer cheat lets towns demolish industries (S1).

## 3. What Tycoon 3D has today

Engine rules live in plain TypeScript under `src/sim/towns/` (no Three.js):

| File | Lines | What it does |
| --- | --- | --- |
| `src/sim/towns/growth.ts` | 437 | TWN-001: deliveries of food, goods, fuel or mail earn growth points; every 8 points (or a passed threshold) adds one building on connected buildable tile |
| `src/sim/towns/demand.ts` | 717 | TWN-003: daily demand rates per town kind, stock, shortage, demand rating, growth factor, payment factor |
| `src/sim/towns/mail.ts` | 234 | TWN-004: mail/parcels production world, stops, mail delivery to town |
| `src/sim/towns/rating.ts` | 527 | TWN-005: 0..100 local rating from visit frequency, reliability and demand; rating growth factor |
| `src/sim/towns/stops.ts` | 252 | TWN-006: town stop placement and delivery through a connected stop |
| `src/sim/towns/news.ts` | 636 | TWN-007: growth/shortage/rating news feed with snapshots and dedupe |
| `src/sim/towns/names.ts` | 510 | TWN-002: seeded town names from data pool |

Key numbers:

- Town kinds (`src/data/towns.ts`): village 7 buildings radius 3 floors 1; town 16 radius
  5 floors 1–2; city 32 radius 8 floors 2–4. `TOWN_PLAN = ['city','town','town','village',
  'village','village']`.
- Demand rates (`TOWN_DEMAND_RATES`, `demand.ts`): village `{food 2, goods 1, fuel 1, mail 1}`,
  town `{4,2,2,2}`, city `{8,4,4,3}` per game day. `TICKS_PER_DAY` is `SETTINGS.ticksPerDay`
  (`src/sim/cargo/recipes.ts:25`), which is **20** (`src/data/settings.ts:17`). `AGENTS.md`
  agrees. The 20-year soak in `tests/towns/TWN-008.test.ts` (lines 283, 310) uses a local
  `ticksPerDay = 16`, so its service-visit ticks are scaled differently from the live 20
  (see §4 G10).
- Growth weights (`TOWN_DEMAND_TYPES`, `src/data/cargo/catalog.ts`): food 1, goods 2, fuel
  1, mail 1 per unit. `growthPointsPerBuilding = 8` (`TOWN_GROWTH_RULES`).
- Demand factor (`demand.ts`): no settled day → 1; else `0.5 + 0.75 * lastSatisfaction`
  (0.5..1.25). Threshold = `round(8 / factor)` (6..16). Payment factor 0.8..1.2 by demand
  rating.
- Demand rating (`demand.ts`): 100 before any day settles; else `round(100 * (0.6 * lifetime
  + 0.4 * lastSatisfaction))`.
- Town rating (`rating.ts`): `0.4 * min(1, visits / 8) + 0.3 * meanReliability + 0.3 *
  demandRating/100` over a 20-day window; labels poor <35, fair <60, good <85, excellent.
  Growth factor 0.75..1.25; threshold `round(demandThreshold / ratingFactor)`.
- Growth placement (`growth.ts` `findGrowthTile`): 4-neighbours of existing buildings,
  sorted by straight-line distance from centre then y then x; tile must be buildable flat
  land (`isTownBuildableTile`), inside `type.radius + 0.4`, not road/industry margin/depot/
  station/terminal/building of any town. `maxBuildingsPerCall = 64`.
- Delivery entry points: `deliverTownCargo` (growth), `deliverToTownDemand` (demand +
  renewal), `deliverMailToTown`, `deliverToTownStop`, `deliverToRatedTown`.
- Saves: `townGrowth`, `townDemand`, `townRating`, `townNews`, `townStops` are extra root
  fields on `GameState`, preserved by the v9 validator (each module header comment) and
  round-trip tested in `tests/towns/TWN-001..TWN-008`.
- The 20-year soak test (`tests/towns/TWN-008.test.ts` lines 269–390) drives growth by
  calling the town functions directly: village every 120 days, town 60, city 28. The
  TWN-008 board note reports block counts village 1→8 of 7 target (cap 37 tiles), town
  1→16 of 16 (cap 97), city 1→25 of 32 (cap 221). This card did not re-run the test (docs
  only); run `bun test tests/towns/TWN-008.test.ts` to confirm.

## 4. Gaps against OpenTTD (with evidence)

| # | Gap | OpenTTD | Tycoon 3D evidence |
| --- | --- | --- | --- |
| G1 | **Town rules are not in the live tick** | Growth, cargo, demand, rating are core simulation | `src/sim/core/tick.ts` calls `tickIndustryRuntime`, `advanceTruck`, `tickLiveFleet`; it never calls `advanceTownDemand`, `refreshTownNews`, `recordTownService`, `deliverToTownDemand` or `growTown`. `grep -rn "towns/" src --include=*.ts` outside `src/sim/towns/` matches only `src/render/models/town/states.ts`, `src/ui/panels/townInfo.ts`, `src/ui/panels/news.ts`. In a real `Simulation` game, towns never demand, never grow and never get a rating. |
| G2 | **Town deliveries never happen from live vehicles** | Unloading at a station in a town counts for growth and acceptance | `src/sim/core/systems.ts` `recordRuntimeDelivery` (line 213) is only called for cargo going to an industry station. `buildStation` sets `industryId` only from `adjacentIndustry` (`systems.ts:630-650`); a station next to houses has `industryId: null`. `deliverToTownDemand`/`deliverToTownStop` are called only from `src/sim/towns/*` and tests (`tests/towns/TWN-008.test.ts`, `TWN-006`). |
| G3 | **No local authority actions, no negative rating, no permission gates** | Trees −35, road removal −50, idle station −15/mo, bribe, ads, statue, fund roads/buildings, exclusive rights; station needs rating ≥ −200 (S1–S3) | `rating.ts` rating is only raised by demand, service visits and reliability (weights 0.4/0.3/0.3). No function lowers a rating for player actions; no local-authority action list exists in `src/sim/`; `systems.ts` `buildStation` has no rating check. |
| G4 | **No road building by the town, no town road network** | Town extends roads, crosses every 2–3 tiles, builds bridges/tunnels; road distance from centre sets house sites (S1) | `growth.ts` `findGrowthTile` only expands 4-adjacent to existing buildings on flat land; `canTownGrowAt` rejects any tile with `state.roads[index] === true`; a town can only fill its fixed radius (`radius + 0.4`) and never lays roads. |
| G5 | **No cargo acceptance by buildings** | 8/8 acceptance sum in station coverage; new houses add acceptance (S1) | Acceptance is a flat per-kind demand table (`TOWN_DEMAND_RATES`), independent of building count, position or coverage; `demand.ts` accepts any amount of any town-demand cargo to any town with no stock cap and no station coverage requirement (`deliverToTownDemand` has no stop check; `stops.ts` `deliverToTownStop` checks coverage). |
| G6 | **No passenger or mail generation from houses** | Each house rolls passengers/mail every 256 ticks from its population and mail multiplier (S3, S4) | No passengers at all. Mail/parcels come from the `post_office` industry (`src/data/cargo/mail.ts`, `MAIL_PRODUCERS`), not from houses; towns only consume mail (`TOWN_DEMAND_TYPES` mail, rate 1/2/3 per day). |
| G7 | **Growth is driven by delivered points, not a per-town timer with active stations** | Timer + active-station count table (up to 5), city ×2, size divisor, no growth without attempts (S4) | `growth.ts` `growTown`: points from delivered units; a town with no deliveries never grows (no slow natural growth). Cities have no extra rate; the only city difference is larger target (32 vs 16) and bigger demand rates. The 8-point threshold is fixed up to the demand/rating divisor. |
| G8 | **No house upgrades or population** | Old houses replaced by larger ones; population = sum of house residents (S1) | `TownState` has no population field. `growTown` only appends new `TownBuilding`s; nothing replaces or upgrades a building; `makeBuilding` picks floors 1..floorsMax from a hash. |
| G9 | **No climate/cargo goals or recessions** | Sub-Arctic food, Sub-Tropical food + water; recession halves cargo | No climate in `GameState`; no recession logic in `src/sim/towns/`. |
| G10 | **No town interval tuning vs real time; soak uses a different day length** | 100–420 town ticks per attempt; 74 ticks/day (S4, S9) | Live `TICKS_PER_DAY = SETTINGS.ticksPerDay = 20` (`src/sim/cargo/recipes.ts:25`, `src/data/settings.ts:17`). The TWN-008 soak hard-codes `ticksPerDay = 16` (`tests/towns/TWN-008.test.ts:283, 310`) for `recordTownService` ticks and never reads `TICKS_PER_DAY`, so the soak's 20-day rating window is measured against 16-tick days while the live window (`TOWN_RATING_WINDOW_TICKS = windowDays * TICKS_PER_DAY`, `rating.ts:55`) is 400 ticks. No growth interval exists at all (G7). |
| G11 | **Town info panel and news panel are dead ends** | Town window shows population, growth rate, cargo accepted and delivered, local authority | `src/ui/panels/townInfo.ts` (`TownInfoPanel`, id `townInfo`, 414 lines) and `src/ui/panels/news.ts` (`TownNewsPanel`, id `townNews`, 169 lines) import only the town modules; `SelectionController` (`src/ui/panels/selection.ts`) constructs a `TownInfoPanel` but only `selection = new SelectionController(...)` in `src/main.ts:1483` is the live wiring; `TownNewsPanel` is not imported by any live `src` file (matches UI-036 W1: 12 rich panels unused).   `TownNewsPanel` is not fed by a live `refreshTownNews` call (`grep -rn "refreshTownNews" src` matches only `src/sim/towns/news.ts`). |
| G12 | **Town stops are not usable from the live game** | Stations in town coverage are the growth lever | `src/sim/roads/townStops.ts` + `src/sim/towns/stops.ts` place stops in `state.townStops`; `grep -rn "townStops\|placeTownStop" src/main.ts src/sim/core` returns nothing, so no live build tool or action places a town stop. |
| G13 | **No local-authority permission or land value** | Rating gates station and road removal; town influence area exists (S2) | `rating.ts` has no action denials; `systems.ts` `checkStation` only checks bounds, water, road, structure, town building and money. |
| G14 | **Rating window is 20 days, OpenTTD 50 days** | 50 days for active station (S1, S4) | `TOWN_RATING_RULES.windowDays = 20` (`rating.ts:44`), `TOWN_RATING_WINDOW_TICKS = 400` at 20 ticks/day. Minor scale difference; note for tuning (QA-047). |
| G15 | **Town soak does not use the live day length** | — | `AGENTS.md`: "One game day is 20 ticks"; `SETTINGS.ticksPerDay = 20`; the TWN-008 soak uses 16. Town news turns ticks into days with `TICKS_PER_DAY` (`news.ts:450`), so feed dates and the soak's visit ticks disagree by 25%. |

What Tycoon 3D already matches or does well: deterministic, seeded, plain-data rules; a
single cargo catalog as source of truth (`src/data/cargo/catalog.ts`, `TOWN_DEMAND_TYPES`);
a station-style service rating (frequency 0.4, reliability 0.3, unmet demand 0.3) mapped
to labels; town stops with catchment and bays (TWN-006); a town news feed with dedupe and a
snapshot baseline; strong tests per module and a 20-year soak (`tests/towns/TWN-001..008`).

## 5. Card-sized proposals for a simple 3D browser version

Each proposal is small enough for one card, touches a narrow write path and does not need
OpenTTD's full local authority.

| Proposal | Title | Write paths (proposed) | What it does | Why simple |
| --- | --- | --- | --- | --- |
| P1 | Wire town demand into the live tick | `src/sim/core/tick.ts`, `src/sim/towns/demand.ts`, `tests/towns/*` (integration) | On each day roll (`tickInDay` wraps), call `advanceAllTownDemand(state, ticksInDay)` once, or track per-town `ticksIntoDay` and call `advanceTownDemand(state, town.id, 1)` each tick. Keep the per-town `ticksIntoDay` consistent with `TICKS_PER_DAY`. | One call per tick; the demand state is already save-safe. |
| P2 | Treat a live unload in town as a town delivery | `src/sim/core/systems.ts`, `src/sim/towns/demand.ts`, `src/sim/cargo/consumerDemand.ts` | In the unload path, when the station has `industryId === null` and at least one town building is inside the station catchment (`src/sim/cargo/catchment.ts` `stopServesTown`/`servedTowns`), deliver the unloaded cargo through `deliverToTownDemand`. Book the town payment factor with `calculateTownDeliveryPayment` and record the service visit with `recordTownService`. | Uses the existing catchment helper; no new data. |
| P3 | Slow natural growth with a per-town growth timer | `src/sim/towns/growth.ts`, `src/sim/towns/demand.ts`, `tests/towns/TWN-008.test.ts` | Add `growthRate` (in game days) per town kind: village 30, town 20, city 10 (or a fixed OpenTTD-like formula). Without deliveries a town grows slowly; with full demand it grows faster. Keep the 8-point path as the fast lane. Cap growth to the kind radius. | A timer field in `townGrowth`, no new module. |
| P4 | Building acceptance: only buildings in a stop catchment count | `src/sim/towns/stops.ts`, `src/sim/towns/demand.ts` | Require the stop to cover at least `k` town buildings (for example 3) before `deliverToTownStop` accepts, and scale the daily demand rate with building count `rate * (1 + buildings / 16)` (capped). Show the covered count in `TownInfoPanel`. | Reuses `coveredTownBuildingCount` in `stops.ts` and TWN-006 coverage. |
| P5 | Local authority rating v2: damage, recovery, gates | `src/sim/towns/rating.ts`, `src/sim/core/systems.ts` | Add `recordTownAction(state, townId, 'bulldoze-road'|'bulldoze-building'|'plant-trees'|'station-active')` that lowers/raises a separate `authorityRating` (start 500, clamp −1000..1000). Gate `buildStation` in a town influence area: refuse below −200 with a clear error. Monthly +5 recovery. | One rating number and one gate; mirrors OpenTTD's most visible rule. |
| P6 | Two local authority actions: fund buildings and plant trees | `src/sim/towns/authority.ts` (new small module), `src/data/costs.ts` | `fundTownBuildings(state, townId)` costs money and sets `fundBuildingsDays = 90`; while set, the growth threshold is halved. `plantTrees(state, townId)` raises authority rating by +7 up to 220 and shows a news item. | Two buttons in the town panel; no economy rewrite. |
| P7 | House upgrades instead of only new tiles | `src/sim/towns/growth.ts` | When the town is near its radius or has no free tile, pick a low-floor building and raise its `floors` by 1 (up to `floorsMax`) and record `buildingsAdded` as an upgrade. | Reuses the existing building record; no new state. |
| P8 | Town population from buildings | `src/sim/towns/demand.ts` or `growth.ts` | `townPopulation(town)` = sum of per-floor residents (for example 4 per floor per building). Show in `TownInfoPanel`; scale town demand rate slightly with population. | Pure derived function; optional save field. |
| P9 | Wire the town panels into the live HUD | `src/main.ts`, `src/ui/panels/townInfo.ts`, `src/ui/panels/news.ts`, `index.html` | Register `TownInfoPanel` on click selection and `TownNewsPanel` in the shell; call `refreshTownNews` after each day or on the town view open. | Matches UI-036 W1; live UI gap, not sim. |
| P10 | Town cargo goals (weather-free, simple) | `src/sim/towns/demand.ts`, `src/data/towns.ts` | Give each town kind one "growth cargo" goal per day (city: goods; town: food; village: none) — growth is fast only if the goal is met that day. Optional later. | One table; no climate system. |
| P11 | Make the town soak use the live day length | `tests/towns/TWN-008.test.ts`, `tests/towns/TWN-005.test.ts` | Replace the hard-coded `ticksPerDay = 16` with `TICKS_PER_DAY` (20) from `src/sim/cargo/recipes.ts` so the soak's visit ticks, the 20-day rating window and the live game agree; re-check the block counts. | Test-only cleanup; prevents rate drift in QA-047. |

Suggested order: P1 → P2 → P3 → P9 → P5 → P4 → P6 → P7/P8 → P10 → P11. P1 and P2 are
the two that make all the TWN work visible in the live game; P3 makes unserved towns
behave like OpenTTD.

## 6. Evidence summary

- `src/sim/towns/*.ts`: 3,313 lines across 7 files; all plain TypeScript with module-header
  contracts and save-safe extra root fields.
- `src/sim/core/tick.ts`: no town import or town call (verified by file read: imports are
  `getIndustryType`, `SETTINGS`, `getTruckType`, `tickIndustryRuntime`, `tickLiveFleet`,
  `syncFleetFromTruck`, `isStationActive`, `SimContext`, `advanceTruck`).
- `grep -rn "towns/" src --include=*.ts` (excluding `src/sim/towns/`): only
  `src/render/models/town/states.ts` (types from `demand`/`growth`), `src/ui/panels/news.ts`
  (`news`), `src/ui/panels/townInfo.ts` (`growth`, `demand`).
- `grep -rn "recordRuntimeDelivery" src`: only `src/sim/cargo/runtime.ts:113` and
  `src/sim/core/systems.ts:213` — the industry path.
- `grep -rn "townStops\|placeTownStop" src/main.ts src/sim/core`: no match.
- `tests/towns/TWN-001..TWN-008` exist and pass on `main`; TWN-008 contains the 20-year soak
  driven by direct calls to `deliverToTownDemand`, `recordTownService`,
  `advanceTownDemandDays`, `refreshTownNews`.
- UI-036 (`docs/design/analysis-ui-ux.md`, PR #30) already recorded that 12 rich panels,
  including town-related ones, are not imported by live `src`; G11 confirms it.

## 7. Open questions for the next cards

- Should town delivery points come from live unload only, or also from the station rating
  formula OpenTTD uses? (This analysis recommends starting with "any unload in coverage
  counts", as OpenTTD does for growth.)
- Should town stops (TWN-006) become the only way to deliver to a town, or should a regular
  truck stop next to houses also count? (P2 uses the station catchment; P4 gates on covered
  buildings.)
- Should the 20-year soak move to the live 20-tick day (P11) before any tuning card
  compares its numbers with OpenTTD?
