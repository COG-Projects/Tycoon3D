# Tycoon 3D — Game Design

## 1. Position

Tycoon 3D is a browser 3D transport tycoon in the spirit of OpenTTD. At plan start, the build was a single-truck prototype: a 64×64 map, one cargo, two industries, manual roads, basic orders, local save, and no tests. Seed work has since added 128×128 terrain, towns, save v7 and audio modules, and parallel chats are expanding cargo and industry data. The single-truck limit is still the main gap this plan closes, and large transport networks and time-based vehicle unlocks are the core of the game.

**Pitch:** Grow a 3D transport empire: routes, hubs and terminals full of specialized trucks, trains, planes and boats, better vehicles unlocked over time, rivals to beat.

**Scope:** Trucks, trains, planes and boats, per the user's approval on 2026-12-17. Freight first, then mail. Passenger vans need an explicit decision at the Stage 2 gate. Multiplayer and mods are parked.

## 2. What makes it fun

### Networks are the game

The player grows from 1 truck to 20, 50, 100+ vehicles across trucks, trains, planes and boats. The interesting decisions are not a single truck's next stop. They are:

- Which routes connect which industries, towns and hubs.
- Where to place stops, depots and multi-bay terminals.
- Which transport type, vehicle class and load rule fit each route.
- When to share orders, clone routes, group vehicles, transfer cargo at hubs and replace old vehicles.
- How to read the network at a glance: flow lines, route overlays, alerts, lists and filters.

The game must stay playable when the player owns 100+ trucks. Lists, groups, templates, alerts, automation and overlays matter more than clicking one truck at a time.

### A garage worth unlocking

The game has 78 vehicle types across 4 transport types, 18 classes and 4 eras. Trucks have 24 types in 6 classes, trains have 16 locomotives in 4 classes plus 6 wagon types, planes have 16 types in 4 classes, and boats have 16 types in 4 classes. Each type has distinct capacity, speed, hill power, range, draft, running cost, cargo class and reliability as fits its mode. Unlocks come from game year plus milestones and contracts. Locked cards show exactly what is needed and how far along the player is. New vehicles open new routes and better margins; they are not cosmetic rewards.

### Choices and a living world

Route choice, stop site, vehicle class, load rule, bay count, upgrades and hub layout should pay off within minutes. Deliveries grow towns. Industries expand, shrink, open and close. Contracts and events create new opportunities and pressure.

### Fair mastery

Rivals, contracts, graphs, awards and scenarios give the player something to master. Difficulty changes starting conditions and rival behaviour, never the rules. Rivals pay the same costs and obey the same road, cargo and economy rules as the player.

### 3D readability rules

- Top-down decisions always work. Orbit is optional.
- Grades, bridges, tunnels and terraforming visibly change routes and speed.
- Ghost costs show before the player commits.
- Route lines, flow lines, cargo fills, camera follow, sound cues and decluttered labels keep large networks readable.
- The player can always answer: where is my money going, which truck is stuck, and what should I build next?

## 3. Core loop and pacing

1. Build a road link between a producer and a consumer.
2. Place stops and a depot, buy a truck, and give it orders.
3. Tune load rule, vehicle class and route to improve margin and reliability.
4. Reinvest in more trucks, routes, hubs and unlocks.
5. Read alerts and reports, fix bottlenecks, and expand into new chains, towns and regions.
6. Compete with rivals for contracts, market share and company value.

**Pacing targets:**

- **10 minutes:** first route, second truck, first unlock visible.
- **30 minutes:** 5–10 vehicles, 2–3 routes, first hub.
- **2 hours:** 20–50 vehicles, trains on long lanes, groups, terminals, bridges, town growth, a rival.
- **Later:** 100+ vehicles across trucks, trains, planes and boats on 256×256, full roster, scenarios, company value.

Rail cards are visible from the start and pay off in Stage 2. Boat and plane cards appear with their build tools in Stage 3. Each mode ships with all four eras.

## 4. Vehicle roster

### Classes and eras

Six classes:

1. **Van** — light, fast, small loads. Parcels, mail and food.
2. **Box** — general freight. Goods, mail, furniture.
3. **Tipper** — bulk cargo. Ore, coal, sand, grain.
4. **Tanker** — liquids. Fuel, chemicals, milk.
5. **Reefer** — temperature-controlled. Food, fish, medicine.
6. **Articulated** — heavy haul. High capacity, lower hill power unless upgraded. Goods, steel, machinery, containers.

The full roster has four eras and one vehicle per class per era (24 types):

- **Era 1 (2000–2004):** cheap, simple starter trucks.
- **Era 2 (2005–2009):** specialized trucks with better capacity and hill power.
- **Era 3 (2010–2014):** efficient modern trucks, heavy variants.
- **Era 4 (2015+):** electric and high-capacity trucks with low running cost.

Heavy and electric are variants within the six classes, not extra classes. Heavy variants appear in Tipper and Articulated. Electric variants are the Era 4 E-series.

**Staged release:** Stage 1 ships 12 types across 5 classes and 3 eras: Van (`city_van`, `courier_van`, `metro_van`), Box (`small_truck`, `box_truck`, `freight_liner`), Tipper (`mini_tipper`, `quarry_tipper`), Tanker (`farm_tanker`, `fuel_tanker`), Reefer (`ice_van`, `cold_reefer`). Stage 2 adds 8 types to reach 20 across 6 classes and 4 eras: `yard_tractor`, `road_hauler`, `heavy_tipper`, `chem_tanker`, `arctic_reefer`, `heavy_hauler`, `e_van`, `e_box`. Stage 3 adds the final 4: `e_tipper`, `e_tanker`, `e_reefer`, `e_hauler`.

### Shared fleet model and other transport types (FLT-015 design)

The accepted design in `docs/design/fleet.md` extends the truck roster to 78 vehicle types across 4 transport types and 18 classes:

- **Trucks:** 24 types in 6 classes (unchanged; the tables below stay the truck source of truth).
- **Trains:** 16 locomotives in 4 classes (Shunter, Freight, Heavy, Express) plus 6 wagon types. A train is one locomotive and 1–10 wagons.
- **Boats:** 16 ships in 4 classes (Barge, Coaster, Tanker, Container) with draft and dock type limits.
- **Planes:** 16 aircraft in 4 classes (Feeder, Regional, Jet, Wide-body) with range and minimum airport size limits.
- Each mode ships with all 4 eras. Purchase cost, running cost, resale per unit, depots (road depot, rail depot, boatyard, hangar), transfer hubs, unlock pacing and fleet tools for 100+ vehicles use the shared fleet model in `docs/design/fleet.md` sections 3, 8, 9 and 10.
- **Cards:** rail `RD-016`–`RD-018`, `RD-021`, `VEH-015`–`VEH-016`, `VIS-021`, `UI-016`, `FLT-021`; water `RD-019`, `VEH-017`, `VIS-022`, `UI-017`, `RD-022`; air `RD-020`, `VEH-018`, `VIS-023`, `UI-018`, `RD-023`; fleet scale `FLT-022`, `FLT-023`; audio `AUD-015`.

### Roster table

Stats are targets for the data registry and are tuned by `VEH-008`. `Hill` is a 1–5 grade capability rating. `Run` is running cost per game day. `Rel.` is base reliability (0–1). Purchase cost is in dollars.

| ID | Name | Class | Era | Intro | Cost | Cap | Speed | Hill | Run/day | Rel. | Unlock |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `small_truck` | Small Truck | Box | 1 | 2000 | 3,000 | 10 | 2.2 | 2 | 2.0 | 0.90 | Start |
| `city_van` | City Van | Van | 1 | 2000 | 2,600 | 8 | 2.8 | 2 | 1.5 | 0.92 | Year 2000 + first delivery |
| `mini_tipper` | Mini Tipper | Tipper | 1 | 2000 | 3,400 | 9 | 1.9 | 2 | 2.2 | 0.88 | Year 2000 + deliver 20 units |
| `farm_tanker` | Farm Tanker | Tanker | 1 | 2000 | 3,800 | 8 | 2.0 | 2 | 2.4 | 0.87 | Year 2000 + 5 deliveries |
| `ice_van` | Ice Van | Reefer | 1 | 2001 | 4,000 | 8 | 2.3 | 2 | 2.5 | 0.88 | Year 2001 + 10 deliveries |
| `yard_tractor` | Yard Tractor | Articulated | 1 | 2001 | 6,500 | 16 | 1.7 | 1 | 4.0 | 0.84 | Year 2001 + own 2 trucks |
| `courier_van` | Courier Van | Van | 2 | 2005 | 5,200 | 12 | 3.1 | 3 | 2.6 | 0.92 | Year 2005 + 15 deliveries |
| `box_truck` | Box Truck | Box | 2 | 2005 | 6,000 | 16 | 2.5 | 3 | 3.2 | 0.90 | Year 2005 + own 3 trucks |
| `quarry_tipper` | Quarry Tipper | Tipper | 2 | 2005 | 6,800 | 16 | 2.1 | 3 | 3.6 | 0.88 | Year 2005 + 30 units of bulk cargo |
| `fuel_tanker` | Fuel Tanker | Tanker | 2 | 2005 | 7,500 | 15 | 2.3 | 3 | 3.8 | 0.87 | Year 2005 + Fuel Run contract |
| `cold_reefer` | Cold Reefer | Reefer | 2 | 2005 | 8,000 | 14 | 2.6 | 3 | 4.0 | 0.89 | Year 2005 + 20 deliveries |
| `road_hauler` | Road Hauler | Articulated | 2 | 2005 | 11,000 | 24 | 2.0 | 2 | 6.0 | 0.85 | Year 2005 + own 5 trucks |
| `metro_van` | Metro Van | Van | 3 | 2010 | 8,500 | 16 | 3.4 | 4 | 3.4 | 0.94 | Year 2010 + 50 deliveries |
| `freight_liner` | Freight Liner | Box | 3 | 2010 | 10,500 | 22 | 2.8 | 4 | 4.4 | 0.92 | Year 2010 + 5 routes |
| `heavy_tipper` | Heavy Tipper | Tipper | 3 | 2010 | 12,000 | 24 | 2.3 | 4 | 5.0 | 0.90 | Year 2010 + 100 units of bulk cargo |
| `chem_tanker` | Chem Tanker | Tanker | 3 | 2010 | 13,500 | 22 | 2.5 | 4 | 5.2 | 0.89 | Year 2010 + Chem contract |
| `arctic_reefer` | Arctic Reefer | Reefer | 3 | 2010 | 14,000 | 20 | 2.8 | 4 | 5.4 | 0.91 | Year 2010 + 40 deliveries |
| `heavy_hauler` | Heavy Hauler | Articulated | 3 | 2010 | 19,000 | 34 | 2.2 | 3 | 8.0 | 0.87 | Year 2010 + own 15 trucks |
| `e_van` | E-Van | Van | 4 | 2015 | 15,000 | 18 | 3.6 | 5 | 2.2 | 0.95 | Year 2015 + 100 deliveries |
| `e_box` | E-Box | Box | 4 | 2015 | 19,000 | 26 | 3.0 | 5 | 3.0 | 0.94 | Year 2015 + 8 routes |
| `e_tipper` | E-Tipper | Tipper | 4 | 2015 | 21,000 | 26 | 2.5 | 5 | 3.4 | 0.92 | Year 2015 + 200 units of bulk cargo |
| `e_tanker` | E-Tanker | Tanker | 4 | 2015 | 23,000 | 24 | 2.7 | 5 | 3.6 | 0.91 | Year 2015 + Clean Fuel contract |
| `e_reefer` | E-Reefer | Reefer | 4 | 2015 | 24,000 | 24 | 3.0 | 5 | 3.8 | 0.93 | Year 2015 + 80 deliveries |
| `e_hauler` | E-Hauler | Articulated | 4 | 2015 | 34,000 | 40 | 2.5 | 5 | 5.5 | 0.90 | Year 2015 + own 40 trucks + $500k value |

### Unlock rules

- **No random or gacha unlocks.** Every unlock is a deterministic condition.
- **Year unlock:** the game year must be at least `introYear`.
- **Milestone unlock:** a tracked company stat must reach a threshold (deliveries, units by cargo group, trucks owned, routes, company value).
- **Contract unlock:** completing a named contract unlocks the type, even if the year is earlier.
- **Starter:** `small_truck` is available at the start of every scenario unless the scenario says otherwise.
- **Locked cards:** the dealership shows the exact year, milestone progress and contract name. It never hides the requirement.
- **Unlock state lives in the save.** Pure selectors list available and locked types and compute progress. The UI and AI read selectors; they never mutate unlock state directly.
- **New trucks open new routes.** Cargo class compatibility, capacity, hill power and reliability must make higher-tier vehicles meaningfully better on the routes they are designed for.

## 5. Cargo and industry

### Cargo types (12+)

Goods, mail, parcels, food, fish, milk, grain, sand, ore, coal, fuel, chemicals, steel, machinery, furniture, medicine, containers. Stage 1 needs 5; Stage 2 needs 12+.

Each cargo has a payment rate, a cargo class (general, bulk, liquid, chilled, heavy, mail), an age/decay profile and accepted industries/towns.

### Industries (18+)

Factory, market, farm, dairy, fishery, grain farm, quarry, mine, coal mine, oil well, refinery, chemical plant, steel mill, machine works, furniture factory, food processing, cold store, pharmacy, container depot, power plant. Stage 1 uses a small set; Stage 2 reaches 18+.

### Production chains (5–7)

1. **Food:** farm → food processing → market/town.
2. **Dairy:** dairy → cold store → town.
3. **Construction and manufacturing:** quarry + mine → steel mill → machine works → market.
4. **Fuel:** oil well → refinery → fuel depot/power plant.
5. **Chemicals and medicine:** oil well → chemical plant → pharmacy → town.
6. **Forestry and furniture:** forest → furniture factory → market.
7. **Mail and parcels:** town post → sorting hub → town.

### Rules

- **Recipes and by-products:** industries consume inputs and produce outputs on a recipe. Some recipes produce a secondary cargo.
- **Industry events:** industries expand, shrink, open and close based on supply, demand and time. Events are deterministic from the seed and state.
- **Catchment:** a stop covers a radius and a set of tiles. Coverage depends on road access and distance.
- **Aged lots:** cargo waits as lots with an age. Old lots lose value or spoil. Waiting forever is not a winning strategy.
- **Station rating:** service frequency, waiting cargo age and reliability affect station rating and supply.
- **Payments:** distance, time, cargo class and vehicle suitability determine payment. Short routes stay viable; long routes pay more but cost more to build and run.
- **Integer money and cargo:** the simulation uses integer money and integer cargo units. Fractions are allowed only in internal production accumulators that are rounded deterministically.

## 6. Towns

- Towns grow when they receive goods, food, fuel and mail.
- Town demand covers food, goods, fuel and mail.
- Mail is a cargo type with its own stops and demand.
- Local town rating responds to service quality and reliability.
- Town stops connect towns to the freight and mail network.
- Town news and events tell the player what changed and why.
- Town names and local flavor come from data, seeded per map.

## 7. Economy

- **Ledger:** every income and expense is a ledger entry with a category, day and reference.
- **Loans and interest:** the company can borrow and repay. Interest accrues on game days.
- **Company value:** cash + vehicle resale value (per unit) + infrastructure value (roads, rail track, stations, bridges, docks, airports) + contracts/reputation, minus debt.
- **Resale:** vehicles lose value with age and mileage. A train is valued loco by loco plus wagons.
- **Reports and graphs:** income, expenses, profit, cash, fleet size, cargo moved and company value over time.
- **Contracts:** delivery goals with rewards, deadlines and optional vehicle unlocks.
- **Awards and milestones:** visible goals that teach the network and feed unlocks.
- **Economic cycles:** demand and prices move through cycles. The player can plan for them.
- **Difficulty:** changes starting money, loan limits, rival strength and event pressure. It never changes the rules or cheats.

## 8. Rivals and scenarios

- AI companies run rival networks by the same rules and costs as the player.
- Rivals plan routes, buy vehicles, serve contracts and compete for market share.
- The leaderboard compares company value, profit, cargo moved and contracts.
- Scenarios: 3 at Stage 2, 3–5 at Stage 3, plus sandbox.
- Difficulty and catch-up rules keep rivals fair: no free money, no hidden speed or capacity bonuses.
- A 20-year AI soak must show rivals profit fairly and the player can compete, lose and recover.

## 9. 3D, camera and readability

- Terrain, roads, bridges and tunnels show grades clearly.
- Every vehicle type has a model that matches the roster, liveries and cargo fills: trucks, locomotives, wagons, ships and aircraft.
- Trucks animate suspension, turns and wheels.
- Industries and towns show their state and growth.
- Labels declutter at distance and zoom.
- Network overlays show routes, flow and catchment.
- Camera follow and top-down mode make large networks manageable.
- LOD and instancing keep 300 vehicles across all modes on 256×256 at 60 fps at release.

## 10. Scope and parked features

**In scope:** trucks, freight, mail, towns, industries, contracts, rivals, scenarios, sandbox, local saves, export/import, accessibility, keyboard and mouse controls.

**Needs approval at Stage 2 gate:** passenger transport of any kind (passenger vans, trains, planes and boats and passenger stops).

**In scope now:** trucks, trains, planes and boats, with road, rail, water and air freight infrastructure and multimodal hubs. **Parked:** multiplayer, mods, random/gacha unlocks, physics engine, ECS.

## 11. Stage gates

See `docs/ROADMAP.md` for task counts, stage gates and the exact gate tasks. See `docs/backlog/` for the 160 planned cards.
