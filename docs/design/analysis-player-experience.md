# QA-029 — First-session player experience and playtest plan analysis

Date: 2026-12-19
Agent: agent-a3 (Account A)
Card: QA-029 — Analyze first-session player experience and playtest plan
Write path: `docs/design/analysis-player-experience.md` only. No source file changed.

## 1. Summary

The live build can start a new game, run the onboarding guide, build a first road route with
the legacy single truck, and add a routed fleet truck at a depot. The live tick now runs
fleet orders, stop service, deliveries, refits, wear and reliability (`FLT-025`, accepted).
After that, the first session runs into three hard walls:

1. **The unlock loop is dead in live play.** `applyMilestoneUnlocks` and
   `MilestoneUnlockHooks` have no caller in `src/` (only `milestoneHooks.ts` itself). Company
   milestone counters stay `{}` in a new game and after a paid live delivery. With empty
   milestones, only 11 of 77 registered vehicle types unlock by year 2030 (7 at start), so
   **66 types can never unlock**, the tutorial step "Reach your first unlock" never completes,
   and locked dealership cards show 0 progress forever. No locomotive and no aircraft can be
   bought in live play; only two tanker ships unlock by year.
2. **Income feedback and accounting split between the two truck systems.** The first truck
   (legacy single truck on a road tile) emits a `deliveryPaid` event through the bridged
   action tick, so it shows a toast and plays a delivery cue, but it never writes a ledger
   entry. Fleet trucks (bought at depots) write a ledger line but emit no event, so their
   deliveries pay with **no toast and no delivery cue**. There is no live ledger, loan,
   payback or finance panel: `financePanel.ts` is imported only by its test.
3. **The new-game front door is fixed.** New game calls `Simulation.newGame()` with no seed,
   map size, scenario or difficulty choice. The map picker, scenario framework, rivals panel,
   contracts, awards, cycles and leaderboard exist as accepted modules or panels but are not
   imported by live `src/` outside their tests. A player cannot reach 256x256, rivals,
   contracts or any scenario from the live UI.

Playtest view: Stage 0 is likely to pass with the legacy flow. Stage 1, 2 and 3 scripts have
concrete steps that **fail today** (unlock step, loans/ledger, 256 map, scenarios, rivals,
conditional orders, depot service). Stage 4 passes most menu/save/settings steps, but the
onboarding flow is doubled and can end stuck on the unlock step, and new P1 gaps are open.
The checklist in section 8 turns `docs/PLAYTEST.md` into pass/fail items per stage.

## 2. Method and evidence

- Read the live entry chain: `index.html`, `src/main.ts`, `src/ui/hud.ts`,
  `src/ui/appWiring.ts`, `src/app/wiring/{sim,audio}.ts`, `src/ui/panels/{menu,tutorial,polish,settings,saveUi,buyVehicle,dealershipCards,fleetWiring,toolbar,keybinds,hudShell}.ts`,
  `src/sim/core/{state,tick,systems,actions,events}.ts`, `src/sim/fleet/{liveTick,milestoneHooks,state,alerts,refit,service,autoReplace,conditionalOrders}.ts`,
  `src/sim/unlocks/{registry,rules,state,milestones}.ts`, `src/data/{settings,costs,vehicles/*,scenarios/*}`,
  `src/ui/panels/{mapPicker,rivals,financePanel}.ts`, `src/sim/economy/*`, `src/sim/scenarios/*`,
  `src/render/renderer.ts`, and the gate/QA reports in `docs/gates/` and `docs/qa/`.
- Ran one read-only headless probe on `Simulation.newGame(31337)` from a temporary script
  outside the repo (deleted after use). It builds two stops and a road line, runs a routed
  fleet truck with the live `Simulation.tick` until a paid delivery, then repeats on a fresh
  game for the legacy truck. Probe output is quoted in the findings.
- Ran the focused UI/world/rivals/fleet tests and the full `bun run check` (section 10).

## 3. What exists

### 3.1 New game, menu, saves, settings

- Main menu (`src/ui/panels/menu.ts`, UI-010) with three manual save slots, Continue/Load,
  Settings and a guide review button. Saves panel (`saveUi.ts`, UI-013) gives export/import,
  manual slots and autosave status. Settings (`settings.ts`, UI-012) cover sound, graphics,
  camera, labels and remappable keybinds.
- Top bar shows money, date and speed buttons Pause / 1x / 2x / 4x (`index.html:22-27`).
- Live entry: `const sim = Simulation.newGame()` (`main.ts:100`); the menu New game handler
  calls `resetViewForState(Simulation.newGame().state, ...)` (`main.ts:1549-1556`).
- A new game is always the default 128x128 map (`SETTINGS.mapSize`, `data/settings.ts:5-11`),
  a random seed (`core/state.ts:98-100`), $50,000 (`SETTINGS.startingMoney`), year 2000, and
  the company has `stats: {}` and an empty unlock state (`core/state.ts:98-141`).
- The map/seed picker exists (`src/ui/panels/mapPicker.ts`, `src/data/maps/picker.ts`) and is
  imported only by tests (`tests/world/mapPicker.test.ts`).

### 3.2 Onboarding and tutorial (two layers)

1. **Onboarding guide** (`src/ui/panels/polish.ts:162-207`, UI-014): 5 static slides (welcome,
   roads, stops, vehicles, orders) shown by `OnboardingGuide.beginNewGame()` before the first
   new game opens the map (`polish.ts:390-400`, `main.ts:1550-1555`). Finishing or skipping
   stores a flag in `localStorage` key `tycoon3d.onboarding.v1` (`polish.ts:152`); later new
   games start straight away. It can be reopened from the main menu.
2. **Getting started panel** (`src/ui/panels/tutorial.ts`, UI-011): 6 live steps that watch the
   game state and tick off: roads (2), stops (5), depot (4), truck (6), orders (7), unlock
   (`tutorial.ts:93-143`). Refreshed every 500 ms while the menu is closed (`main.ts:1817-1820`),
   never blocks input, and has a "Skip tutorial" button. Finish/skip is saved in `localStorage`
   key `tycoon3d.tutorial.v1` (`tutorial.ts:22`).
   - Step completion is state-based: any road, any station, any depot, any vehicle, orders on
     the legacy truck or on any route (`hasAnyOrders`, `tutorial.ts:64-72`), and
     `hasFirstUnlock` (`tutorial.ts:74-90`): a granted non-starter type, a completed contract,
     or any type that `computeUnlockProgress` says is unlocked for the current year.
   - Once finished or skipped, the panel stays hidden for later games; the live UI has no
     control to restart the in-game tutorial (`tutorialPanel.restart()` has no caller in
     `main.ts`).

### 3.3 First route and the two truck systems

- Starting money $50,000; costs: road $200/tile, road depot $800, truck stop $200
  (`data/costs.ts:4-8`), Small Truck $3,000 (`data/vehicles/base.ts`). A first route with 20
  road tiles, two stops, a depot and a truck costs about $8,200.
- Tools: 1 View, 2 Road, 3 Bulldoze, 4 Depot, 5 Truck stop, 6 Buy truck, 7 Add order, plus a
  second toolbar "Rail, dock, airport" with 8 Rail, 9 Dock, 0 Airport (`index.html:40-77`).
  HUD panels open by button or hotkey: F fleet, L routes, V buy vehicles, N alerts,
  O overview, U overlay, C top-down, H follow (`hudShell.ts:22-26`, `index.html:195`).
- **Truck path A — legacy single truck.** With no truck owned, clicking a plain road tile
  while buying a truck calls `actions.buyTruck` (`buyVehicle.ts:289-310`,
  `main.ts:784-790`). The legacy truck gets orders from tool 7 (`addOrderAt`) or the truck
  panel. Tool 7 and the truck panel require `sim.state.truck`; without it the live game
  toasts "Buy a truck first." (`main.ts:689-693`, `toolbar.ts:114-121`).
- **Truck path B — fleet truck.** Clicking a road depot (or any depot matching the model)
  buys a fleet vehicle via `buyVehicle` (`buyVehicle.ts:311-354`). Once a legacy truck
  exists, road-tile purchases are refused: "You already have a truck. Click a road depot to
  add another vehicle." (`buyVehicle.ts:299-304`). Fleet vehicles need a route; routes and
  orders are edited in the Routes panel (L) / order editor.
- The tutorial's step 4 ("Buy your first truck") says "click a road tile or a connected
  depot"; step 5 ("Set truck orders") says "Open the Fleet panel (F) or the Orders tool (7)
  and add a load stop, then an unload stop". A player who builds a depot first (step 3) and
  buys there gets a fleet truck with `state.truck = null`; tool 7 then refuses with "Buy a
  truck first." and the Fleet panel's route path is not named in the tutorial text.

### 3.4 Income and feedback

- Legacy truck delivery (`systems.ts:278-294`, `payDelivery`): rounds the payment from
  delivery fee + cargo rate x units x distance x time factor, adds it to `state.money`,
  `truck.incomeTotal` and `truck.trips`. **No ledger line is written.** Day-rollover running
  cost is also a plain `state.money -= cost` (`core/tick.ts:18-24`).
- The connected action wrapper wraps `sim.tick` (`src/audio/eventHooks.ts:234-265`,
  `bridgeSimEventActions`, called from `wireAudio(sim)` at `main.ts:101`). It compares the
  legacy truck's `trips`/income before and after the tick and emits `deliveryPaid`
  (`core/actions.ts:229-291`). `wireHudEvents` turns that event into a toast
  "Delivered N units for $X." (`ui/appWiring.ts:44-78`, `main.ts:1417`), and the audio
  director plays delivery/pickup cues from the same legacy-truck snapshot
  (`audio/director.ts:160-186, 278-300`).
- Fleet truck delivery (`fleet/liveTick.ts:254-270`, `bookDelivery`) calls
  `recordDeliveryIncome` (`economy/ledger.ts:325+`), which adds money and writes a
  `category: 'delivery'` ledger entry. **No simulation event is emitted** by `liveTick.ts`,
  `stateMachine.ts` or `ledger.ts`, and the audio director snapshot reads only
  `state.truck`. Fleet deliveries therefore pay silently: no toast, no delivery sound cue,
  no event for HUD refresh (the frame-loop `hud.update(sim)` still updates the money number).
- No live finance surface: `financePanel.ts` (ledger, loans, payback, reports, company
  value) is imported only by `tests/ui/UI-007.test.ts`; `economy/loans.ts` is imported only
  by `financePanel.ts`; `economy/reports.ts`, `economy/awards.ts` and `economy/cycles.ts`
  have no live importer. The player can only read the top-bar money number; route P&L UI
  helpers in `panels/routeFinance.ts` are also test-only.

### 3.5 Unlocks and dealership

- Unlock state lives in `state.unlocks` (created by `createUnlockState`, `registry.ts:233`):
  `unlockedTypeIds`, `milestones`, `completedContracts` (`unlocks/state.ts`).
- Rules (`unlocks/rules.ts:37-103`): starter types are always unlocked; otherwise a type
  unlocks when a grant exists, when the year and every listed milestone are met, or when the
  named contract is completed.
- `milestoneHooks.ts` supplies the live sync: `syncMilestoneUnlocks` derives company counters
  (deliveries from positive ledger delivery rows, routes, vehicles, company value, cargo
  classes, transport counts), `applyMilestoneUnlocks` writes them back and emits unlock
  events (`milestoneHooks.ts:121-192`), and `MilestoneUnlockHooks` wraps both
  (`milestoneHooks.ts:194-255`). **No module in `src/` imports `milestoneHooks.ts` or
  `save/vehicleUnlocks.ts`**; the only references are inside those two files and tests.
  `contracts.ts` is also not imported by live code (only `rivals/market.ts`, which is itself
  library-only).
- Dealership tiles and buy checks read `state.unlocks` and the current year
  (`buyVehicle.ts:221, 275, 380`; `dealershipCards.ts:327-343, 690`), so locked cards show
  "Year ... (met)" plus milestone progress from the stored state.
- Headless probe on `Simulation.newGame(31337)`:
  - Registry used by the tutorial/buy panel: 77 unique types (trucks 24, rail 22, aircraft 16,
    ships 16, minus one ID collision `e_tanker` that appears in both truck `stage3.ts:36` and
    ship `ships.ts:347`).
  - Start: year 2000, unlocked 7 types: `small_truck, open_wagon, van_wagon, flat_wagon,
    tank_wagon, reefer_wagon, mail_wagon`. `state.unlocks = {"unlockedTypeIds":[],
    "milestones":{},"completedContracts":[]}`; `company.stats = {}`.
  - With empty milestones: 2000 -> 7/77; 2005 -> 10/77; 2010 -> 11/77; 2015 -> 11/77;
    2030 -> 11/77. The four extra types by 2030 are `fuel_tanker`, `chem_tanker`,
    `harbour_tanker`, `product_tanker` (year-only rule with `milestones: []` and a contract
    name, see F10). **No locomotive, no aircraft and no other ship can unlock.**
  - `city_van` (year 2000 + 1 delivery): `["deliveries: 0/1 (1 more needed)"]`.
  - Routed fleet truck ran on the live tick: delivered = true, income 97, ledger rows 1,
    delivery rows 1. After delivery: `milestones {}`, `city_van` unlocked = false,
    `hasFirstUnlock` = false. Calling `applyMilestoneUnlocks(sim.state)` by hand: changed =
    true, `city_van` unlocked = true via `requirements`, `hasFirstUnlock` = true. This proves
    the rule and hook work and only the live call is missing.
- Game-year length: 365 days x 20 ticks/day = 7300 ticks = 730 s at 1x = 12.2 min per year;
  3.0 min per year at 4x. Year 2005 is about 61 min at 1x or 15 min at 4x; year 2015 is about
  46 min at 4x. Pacing target "10 minutes: first unlock" can only be met by delivery/own-fleet
  milestones (like `city_van`), never by waiting for years.

### 3.6 Rail, water and air

- Build tools are wired live (`main.ts:46-66`, `railBuild.ts`, `dockBuild.ts`,
  `airportBuild.ts`); rail has Track / Station / Depot / Bridge / Tunnel modes
  (`index.html:104-105`); dock kinds are River dock, Cargo harbour, Boatyard; airport kinds
  include Hangar. Renderers for rail, trains, docks, ships, airports and aircraft are created
  in `renderer.ts` (`dockRenderer`, `shipRenderer`, `trainLayer`, `aircraftLayer`,
  `railInfrastructureLayer`, `airportModelLayer`). Live movement handlers for all four modes
  exist and are covered by `FLT-025`.
- Buying: dealer panels open when the Buy tool clicks a matching depot (rail depot, boatyard,
  hangar) with no matching picker selection (`main.ts:757-772`, `ui/hud.ts:45-89`). The
  general Buy panel (V) uses `DEALERSHIP_VEHICLE_REGISTRY`, built only from trucks (base,
  stage1, stage2) and the rail roster (`dealershipCards.ts:100-116`); plane and boat tabs
  have no models there. `SHIP_DEALER_REGISTRY` starts from the truck/rail registry and adds
  ship types only when the ID is new (`shipDealer.ts:32-38`), so the electric ship `e_tanker`
  is shadowed by the electric truck `e_tanker`.
- Unlock availability at start and with frozen milestones (probe):
  - Rail: starter wagons only; no locomotive starter. `yard_shunter` needs `vehiclesOwned: 4`
    (`railRoster.ts:136-159`), `freight_hauler` 30 deliveries, and every other loco has a
    milestone or contract. **No train can be bought.**
  - Water: `harbour_tanker` / `product_tanker` unlock by year 2001 because their rule has an
    empty milestone list (F10; `ships.ts:59-81`). `river_barge` (10 routes),
    `coastal_coaster` (30 vehicles) and the rest need milestones. **Only two tanker ships
    ever become buyable.**
  - Air: every aircraft has milestones or contracts (e.g. `sky_hopper` 15 routes,
    `cargo_twin` 20 vehicles; `aircraft.ts:10-60`). **No aircraft can be bought.**
- When a non-truck vehicle is bought, the live tick supplies cargo from local industry only
  at legacy `state.stations` stops with an industry (`liveTick.ts:278-302`); rail stations,
  docks and airports live in separate saved state (`types.ts:192-202`) and get no local
  supply. `FLT-028` (`docs/design/analysis-fleet.md`, F2, F4, F11, F12) records this and the
  related gaps (any-stop sale, Manhattan leg distance, no train block occupancy, simplified
  plane range/airport rules, no dock checks, uncached water BFS).

### 3.7 Rivals, scenarios, contracts, economy

- Accepted libraries exist: `src/sim/rivals/{company,difficulty,fleet,leaderboard,market,planner}.ts`,
  `src/sim/scenarios/framework.ts`, `src/data/scenarios/{three,five}.ts`,
  `src/sim/economy/{contracts,loans,awards,cycles,reports,companyValue,resale,difficulty}.ts`,
  and the UI panels `src/ui/panels/rivals.ts` and `financePanel.ts`.
- None of them is live: `src/ui/panels/rivals.ts` is imported only by `tests/rivals/RIV-005.test.ts`;
  the scenario framework and `FIVE_SCENARIOS` are imported only by tests (`RIV-006`,
  `RIV-008`); `src/main.ts` has no reference to rivals, contracts, scenarios, difficulty,
  awards, cycles, loans or finance (`grep` over `main.ts` returns none).
- `GameState` has no rivals or contract board field; saved optional fields are rail stations,
  rail depots, docks and airports (`types.ts:177-202`). `createNewGameState` builds no rival
  companies and no contract state (`core/state.ts:98-141`). `company.stats` stays `{}` and
  nothing live writes it (`grep` for `company.stats` writes returns none outside contracts,
  saves, scenarios and seams copy code).

### 3.8 Stage 2 and Stage 3 features in the live UI

- Live tools: 10 (view, road, bulldoze, depot, station, buy truck, add order, rail, dock,
  airport). Road tool has only build and remove (`RoadMode`, `core/panels.ts:19`). There is
  no live one-way road control, no terraforming panel (`ui/panels/buildTools.ts` is not
  imported by `main.ts`), and no multi-bay terminal control; live truck stops are created
  with one bay (`liveTick.ts:101-119`).
- Not wired live: auto-replace (`fleet/autoReplace.ts` has no callers in `src/`),
  conditional orders (`fleet/conditionalOrders.ts` has no imports in `src/`), truck/train
  refit and depot service UI (`serviceVehicle` / `startRefit` are absent from `main.ts`,
  `fleetWiring.ts`, `fleetPanel.ts` and `routePanel.ts`), saved fleet views and bulk actions
  UI (`fleetViews.ts` unused live), milestone/unlock event cues.

## 4. First 30 minutes walkthrough and pacing

| Minute (1x/2x mix) | Player action | What happens live now | Design target | Status |
|---|---|---|---|---|
| 0–3 | Menu -> New game | Onboarding guide, 5 slides, then new 128x128 game with a random seed; tutorial panel appears with step 1 of 6 | Fresh start with clear first goal | Pass with friction: no seed/map/scenario choice, two onboarding layers |
| 3–8 | Road 2, stops 5, depot 4 | Straight road line at $200/tile, stop $200, depot $800; tutorial ticks steps 1–3 | First route buildable | Pass |
| 8–12 | Buy (6/V) a Small Truck | Buy on a road tile -> legacy truck ($3,000); buy at depot -> fleet truck; tool 7 then refuses if no legacy truck | First truck and orders | Friction F3 |
| 12–15 | Add orders (7) or Routes (L), run 1x | Legacy truck delivers, toast and cue play, money rises; fleet truck delivers, money rises, silent; ~$97 first load | First income and clear payback | Partial: legacy toast yes, ledger no; fleet silent |
| 15–20 | Buy second truck at depot, second route | Works: second truck appears, route runs, route panel lists it; tutorial step 5 completes (route orders), step 6 stays open | Second truck, several routes | Partial: no delivery feedback on fleet, no unlock |
| 20–30 | Check dealership / expect first unlock | Locked cards show "Year ... (met)" + "deliveries: 0/1 (1 more needed)" forever; tutorial stays on "Reach your first unlock"; no ledger, loan or payback view; no rival or contract goal | First unlock earned, pull toward one more route | **Fail**: dead end |

Pacing targets from `docs/GAME_DESIGN.md` section 3 against the live build:

- 10 minutes: first route (yes, 5–10 min), second truck (yes, via depot), first unlock visible
  (cards visible, yes) and earned (no, F1).
- 30 minutes: 5–10 vehicles and 2–3 routes are mechanically possible; the first hub needs
  transfer orders in the route order editor (FLT-021 exists), but nothing funnels the player
  there; no unlock, milestone or rival reward arrives to pull the player forward.
- 2 hours: year 2005 arrives at about 61 min at 1x or 15 min at 4x; trains, planes and most
  boats stay locked (F1, F8); rivals, contracts and scenarios are unreachable (F5).

## 5. Scorecard

| Area | Exists | Live in first session | Verdict |
|---|---|---|---|
| Main menu, slots, export/import, settings, keybinds | Yes | Yes | Good |
| New game choice (seed, map size, scenario, difficulty) | Modules yes (map picker, scenarios) | No | Missing (F4) |
| Onboarding guide | Yes | Yes, first New game only | Good but doubled with tutorial (F7) |
| Live tutorial panel | Yes | Yes | Step 6 unreachable; no restart (F1, F7) |
| First route with legacy truck | Yes | Yes, toast + cue | Good; no ledger (F2) |
| Second and later trucks | Yes | Yes, at depots | Deliveries silent and unledgered by milestones (F2) |
| Unlocks and milestone rewards | Modules yes | No sync | Broken (F1) |
| Dealership locked cards | Yes | Shows exact needs; progress frozen at 0 | Misleading (F1) |
| Ledger, loans, payback, reports | Modules + panel yes | No | Missing (F6) |
| Rail | Tools, handlers, renderers, dealers | Buildable; no loco can unlock; stations get no local supply | Blocked (F8) |
| Water | Tools, handlers, renderers, dealers | Buildable; only 2 tanker ships unlock; docks get no local supply | Blocked (F8) |
| Air | Tools, handlers, renderers, dealers | Buildable; no aircraft can unlock; airports get no local supply | Blocked (F8) |
| Rivals, leaderboard, contracts, awards, cycles | Modules + panels yes | No | Missing (F5) |
| Scenarios and difficulty | Modules yes | No | Missing (F4, F5) |
| Stage 2/3 tools (one-way, terraform, terminals, auto-replace, conditional orders, service/refit) | Modules mostly yes | No | Missing (F9) |
| Performance and saves | Tests, benchmarks | 1838 tests pass; 300-truck benchmark pass (QA-011) | Good; GPU frame rate is a human check |

## 6. Findings

Severity: P1 = blocks a playtest stage or a core reward loop; P2 = strong friction or
misleading feedback; P3 = small polish.

### F1 — Unlock milestones never update live (P1, unlocks)

Evidence: `milestoneHooks.ts` (`syncMilestoneUnlocks:121`, `applyMilestoneUnlocks:183`,
`MilestoneUnlockHooks:194`) and `save/vehicleUnlocks.ts` have no importer in `src/` except
each other; `core/tick.ts:12-71` and `fleet/liveTick.ts` never touch `state.unlocks`;
`systems.ts:282-294` never writes unlocks. Probe: after a paid live fleet delivery,
`state.unlocks.milestones` is still `{}`, `city_van` stays locked and `hasFirstUnlock` stays
false; calling `applyMilestoneUnlocks` unlocks it at once. With empty milestones 66 of 77
types never unlock (probe), including every locomotive and aircraft.
Impact: the tutorial cannot finish, the "garage worth unlocking" promise is empty, locked
cards show frozen progress, and the Stage 1 step 5 gate ("unlock at least two vehicles")
fails. Tests for milestones pass because they call the hook directly.

### F2 — Fleet deliveries are silent; legacy deliveries are unledgered (P1, income feedback)

Evidence: `fleet/liveTick.ts:254-270` calls `recordDeliveryIncome` only; no `events.emit` and
no `emitDetectedDelivery` path covers fleet vehicles (`core/actions.ts:229-291` compares only
`state.truck`). `wireHudEvents` toasts only `deliveryPaid` (`ui/appWiring.ts:44-78`); the
audio director delivery/pickup snapshot reads `state.truck` only (`director.ts:160-186,
278-300`). `systems.ts:282-294` adds legacy payment to money without a ledger line (grep for
`ledger` in `systems.ts` is empty). Probe: fleet delivery produced 1 delivery ledger row and
$97; legacy `applyMilestoneUnlocks` still reported 0 deliveries even by hand, because the
deliveries counter reads positive `'delivery'` ledger rows (`milestones.ts:178-190`).
Impact: the second truck onward feels dead (cash ticks up with no number popping and no
sound), and the legacy first truck's income is invisible to the future unlock counter and to
any ledger/payback panel.

### F3 — The tutorial mixes two truck systems (P1/P2, first route)

Evidence: `tutorial.ts:119-133` (buy on road tile or depot; orders via Fleet panel F or tool
7); `main.ts:689-693` and `toolbar.ts:114-121` refuse tool 7 when `state.truck` is null;
`buyVehicle.ts:289-310` sends road-tile buys to the legacy truck only when no truck exists;
`main.ts:1549-1556` starts with `state.truck = null`. A player who follows steps 3–4 by
building a depot and buying there receives a fleet truck and cannot use tool 7; the Fleet
panel opens the fleet manager, and route creation is in Routes (L), which the tutorial never
names.
Impact: a new player who chooses the depot route gets an error toast "Buy a truck first."
while already owning a truck, and may conclude the game is broken.

### F4 — No map, seed, scenario or difficulty choice on New game (P1 for Stage 2/3 scripts, P2 first session)

Evidence: `main.ts:1549-1556`; `maps` picker imported only by tests (`tests/world/mapPicker.test.ts`);
scenario framework and data imported only by tests; `SETTINGS.mapSize` fixed at 128
(`data/settings.ts:5-11`); `createNewGameState` takes only an optional seed and generates a
128x128 world (`core/state.ts:98-115`). `PLAYTEST.md` Stage 2 step 1 asks for a 256x256 map
and seed check; Stage 4 step 1 asks for seed preview and map picker. Neither is reachable.
Impact: 256x256, seed sharing and repeatable playtest records are impossible live; scenario
and difficulty play is impossible live (see F5).

### F5 — Rivals, contracts, awards, cycles, leaderboard and scenarios are library-only (P1, rivals/long game)

Evidence: no live importer for `sim/rivals/*`, `sim/scenarios/*`, `data/scenarios/*`,
`economy/contracts.ts`, `economy/awards.ts`, `economy/cycles.ts`,
`economy/difficulty.ts`; `panels/rivals.ts` only in `RIV-005` test; no rivals or contracts in
`GameState` (`types.ts:177-202`) or `createNewGameState`. `company.stats` stays `{}`.
Impact: Stage 3 cannot be played at all (no rival company, leaderboard, contract board,
market share, economic cycle, award). Stage 2's "three scenarios" and Stage 3's "five
scenarios plus sandbox" are unreachable. Contract unlocks can never fire live.

### F6 — Money is not readable: no live ledger, loans, payback or reports (P1, income)

Evidence: `financePanel.ts` only in `tests/ui/UI-007.test.ts`; `economy/loans.ts` only in
`financePanel.ts`; `reports.ts`, `awards.ts`, `cycles.ts` unused outside their modules.
Legacy truck running cost and deliveries bypass the ledger (`core/tick.ts:18-24`,
`systems.ts:282-294`); fleet running costs are not in the ledger either (`FLT-028` F16).
Impact: the player can answer neither "where is my money going" nor "is this route paying
back its truck"; Stage 1 step 7 (take a loan, check the ledger and payback) is impossible.

### F7 — Onboarding is doubled and the tutorial can end stuck (P2, tutorial)

Evidence: two separate guides with two storage keys (`polish.ts:152`, `tutorial.ts:22`);
first New game goes guide -> game -> tutorial steps 1-6 (`main.ts:1550-1555, 1604-1612`);
tutorial step 6 ("Reach your first unlock") cannot complete while F1 is open, so the panel
stays visible for the whole session unless skipped; once skipped/finished it is stored for
all later games and `restart()` is not reachable from live UI; hint text for the unlock step
lists shortcut `F` (Fleet) (`tutorial.ts:135-142`). Onboarding slide text also does not
mention Routes (L), fleet managers or finance panels.
Impact: new players read two sets of instructions, then stall on a step that never ticks off.
Testers cannot re-enable the tutorial in game to re-test it.

### F8 — Rail, water and air are unreachable or cargo-less in the first session (P1/P2, transport modes)

Evidence: probe unlock lists (section 3.5): no locomotive and no aircraft unlock at all;
only `harbour_tanker` and `product_tanker` unlock by year 2001; starter rail wagons appear in
the Buy panel with no loco to pull them. `DEALERSHIP_VEHICLE_REGISTRY` omits ships and
aircraft (`dealershipCards.ts:100-116`), so the Buy panel's plane/boat tabs have no cards;
only the depot-clicked dealer panels list them, and `SHIP_DEALER_REGISTRY` drops ship
`e_tanker` because truck `e_tanker` already holds the ID (`shipDealer.ts:32-38`). Local
supply exists only at legacy truck stops (`liveTick.ts:278-302`), and rail stations, docks
and airports are separate saved structures (`types.ts:192-202`), so even a bought ship or
train stop has no local cargo to load; only hub transfers from truck stops can feed it.
`FLT-028` F2/F11/F12 add the deeper simulation gaps.
Impact: a player who clicks the visible Rail / Dock / Airport tools and builds stations,
depots, docks, a runway or a boatyard finds nothing buyable (rail, air) or almost nothing
(water) and no cargo at those stops. The Stage 1.5-3 promises for rail, water and air fail at
the first step.

### F9 — Stage 2/3 scripts name features that are not wired in the live UI (P1, stages 2–3)

Evidence: road tool modes are only `build`/`remove` (`core/panels.ts:19`); no live one-way or
terraform tool (`buildTools.ts` imported only by tests, `sim/roads/oneway.ts` not in
`main.ts`); rail bridges/tunnels exist in the rail panel (`index.html:104-105`) but road
bridges/tunnels have no live control; truck stops are single-bay in the live tick
(`liveTick.ts:101-119`) and there is no terminal upgrade UI; auto-replace, conditional
orders, refit/service and saved views/bulk actions have no live callers or panels
(`FLT-028` F8, F9, F10, F17). Help text (`index.html:195`) lists only the 10 tools and
panel hotkeys.
Impact: Stage 2 steps 2 (auto-replace), 4 (one-way, multi-bay terminal), 5 (terraforming),
and Stage 3 steps 6 (conditional orders, depot service) cannot be performed.

### F10 — Unlock data and rules inconsistencies (P2, unlocks/data)

Evidence:
- `fuel_tanker`, `chem_tanker`, `harbour_tanker` and `product_tanker` have a contract name
  but `milestones: []`; `evaluateUnlock` (`rules.ts:59-67`) treats "year met and all (zero)
  milestones met" as requirements met, so the contract is optional and these open by year
  alone. The docs say "Year 2005 + Fuel Run contract" (`GAME_DESIGN.md`).
- `e_tanker` is both a truck ID (`data/vehicles/stage3.ts:36`) and a ship ID
  (`data/vehicles/ships.ts:347`); dedup registries keep the truck, so the ship is shadowed
  and the roster shows 77 unique IDs for 78 catalogued types.
- `DEALERSHIP_VEHICLE_REGISTRY` comments say plane/boat rosters "join when their cards add
  the data", which never happened (`dealershipCards.ts:114-116`).
Impact: milestone/contract pacing is inconsistent once sync lands, one ship type is
unbuyable, and the Buy panel is not the single place to inspect the full garage.

### F11 — Discoverability and hint accuracy (P3, feedback)

Evidence: the tutorial covers only the truck flow; the help line mentions F/L/V/N/O/U/C/H
(`index.html:195`), the hint paragraph in the overview repeats them (`main.ts:1718`), but
nothing points a new player to the Rail / Dock / Airport toolbar, the Routes panel for multi
-stop routes, or the dealership progress lines. Unlock-step hint shows `(Shortcut: F)`.
`GAME_DESIGN.md` says rail cards are visible from the start; they are, but all locomotives
are locked (F8).

### F12 — Test green does not mean live-wired (P2, process risk)

Evidence: the accepted tests pass for `milestoneHooks`, `rivals`, `scenarios`,
`financePanel`, `mapPicker`, `autoReplace`, `conditionalOrders`, yet none of these modules
is imported by live `src/main.ts`, `src/sim/core/tick.ts` or a live panel. `FLT-025` fixed
the fleet loop with live-tick tests; the same pattern is missing for unlocks, feedback,
finance, rivals and the pickers.
Impact: gates show "automated PASS" while playtest scripts fail (QA-011 already recorded
this for the earlier P1 wave).

## 7. Risks

- **Fun risk:** the first 30 minutes have no reward moment. After the first delivery, the
  player sees frozen unlock cards, silent fleet deliveries and no finance view. The design's
  "did you want another truck, route or unlock?" question will likely answer "no" until F1
  and F2 are fixed.
- **First-session confusion risk:** depot-first players hit "Buy a truck first." while
  owning a fleet truck; two onboarding layers disagree about where orders live; rail/dock/
  airport tools are visible but lead to locked or cargo-less systems.
- **Playtest validity risk:** any Stage 1–3 human session run now will fail on script steps
  and cannot be used as a gate result. Existing gate reports already state human playtest
  PENDING (`docs/gates/stage-0.md`..`stage-3.md`, `final.md`).
- **Save and backfill risk:** unlocks are saved with empty milestones (`unlocks` in state and
  v8+ saves). When live sync lands, `collectCompanyMilestoneStats` derives deliveries from
  positive delivery ledger rows (`milestones.ts:178-190`); legacy truck deliveries and fleet
  deliveries before a fix will not be counted unless legacy `payDelivery` writes ledger rows
  or the counter also reads truck/vehicle trip totals. Existing saves need a one-time
  recompute on load.
- **Scope risk:** wiring new-game options, rivals, contracts, finance and transport unlocks
  touches `main.ts`, `index.html`, `src/style.css`, `src/sim/core/tick.ts` and save shape;
  these are shared/hot files and need `integration: true` cards run one at a time.
- **Performance:** 1838 tests pass and the 300-truck benchmark passes (QA-011); live GPU
  frame rate and 300 mixed vehicles on 256x256 remain human checks (Stage 4).

## 8. Playtest path and pass/fail checklist

Setup for every stage (from `docs/PLAYTEST.md` sections 2–3): fresh save unless the step is
about migration; record build/commit, seed, map size, stage, scenario, browser and window
size; 1x for the first 10 minutes, then 2x/4x as needed; no coaching for 10 minutes; stop at
the timebox; record time to first route, time to second truck, time to first locked card and
first unlock, trucks/routes/groups/cash at 10, 30 and 120 minutes, stuck trucks, broken
paths, cash traps, confusing alerts, frame rate, and the three gate questions. Findings use
the `docs/PLAYTEST.md` section 9 format; results and the signed template (section 10) go in
`docs/gates/stage-N.md`. Headless soaks are evidence only, never a substitute for the human
playtest.

Rule: a stage gate is **PASS** when every script item passes, no P0/P1 bug is open, and the
gate questions are answered; **PASS WITH FOLLOW-UPS** only for P2/P3 items; otherwise
**FAIL**. Current status in each row comes from code reading and the probe (section 2), not
from a human playtest.

### Stage 0 — Foundation (20 minutes)

- [ ] S0-1 New game: road factory -> market, depot, two stops, truck, orders, delivery.
  PASS if the truck delivers and money rises with a clear delivery message.
  Current: **PASS** for the legacy truck (toast and cue work; no ledger row, F2).
- [ ] S0-2 Save, reload; money, date, roads, industries, towns, depot, stops, truck, orders
  and cargo preserved. PASS if all values match before/after.
  Current: **PASS** (automated save round-trip; human recheck needed).
- [ ] S0-3 Load a v5 and a v6 save; both migrate and play. PASS if both load without errors
  and a truck can run. Current: **PASS** in automated migration tests; human recheck.
- [ ] S0-4 Sound controls: mute, music volume, effects volume, save/load cues. PASS if each
  control changes output and save/load cues play. Current: **LIKELY PASS** (UI-015 sound
  panel, `wireAudio`); human check.
- [ ] S0-5 100-truck save round-trip from headless runner loads in browser. PASS if the file
  imports and runs. Current: **PASS** automated (QA-010/QA-007 evidence); human import check.
- [ ] Gate questions answered: original loop works; no migration loss; first route
  understandable without docs. Note: the new first-run onboarding adds two guides before
  this simple flow (F7).

### Stage 1 — Network MVP (30 minutes)

- [ ] S1-1 Fresh start, first route, second truck. PASS if the second truck is bought at a
  road depot and runs on its own route. Current: **PASS with friction** (second truck must be
  a fleet truck; silent deliveries, F2/F3).
- [ ] S1-2 Dealership locked cards show exact year, milestone and contract needs. PASS if
  every locked card shows all needs and live progress updates as the player delivers and
  buys. Current: **FAIL** — needs are shown, progress stays at 0 (F1).
- [ ] S1-3 Build a second and third route; use shared orders or a route group. PASS if both
  work from the UI without errors. Current: **LIKELY PASS** (routes panel and order editor
  wired; human check).
- [ ] S1-4 Buy 15–20 trucks across several routes; use fleet manager and route P&L. PASS if
  the fleet list, filters and P&L numbers update live. Current: **PARTIAL/UNVERIFIED** —
  fleet manager is wired; `routeFinance.ts` has no live importer (F6); human check.
- [ ] S1-5 Unlock at least two new vehicles; buy one on a fitting route. PASS if two
  non-starter types unlock through play and can be bought. Current: **FAIL** (F1; only
  year-only tankers ever unlock, and none by play).
- [ ] S1-6 Flow overlay, cargo fills, truck labels, camera follow, sound cues. PASS if each
  is visible/toggles and fleet deliveries also cue. Current: **PARTIAL** — legacy cues and
  fleet visuals exist; fleet deliveries have no toast or cue (F2).
- [ ] S1-7 Take a loan if needed; check ledger and payback numbers. PASS if loans can be
  taken and the ledger and payback show correct entries. Current: **FAIL** (F6).
- [ ] S1-8 Run 5 game years at 4x with 50 trucks on 128x128; check frame rate and stuck
  trucks. PASS if no stuck trucks, no cash trap and frame rate holds 60 fps. Current:
  **AUTOMATED PASS** for simulation/perf; 604 s at 4x for 5 years; human frame-rate check.
- [ ] Gate questions: wanted another truck/route/unlock (at risk, F1/F2); route profit clear
  (no, F6); no stuck truck/cash trap (human check); first 10 minutes clear without help
  (at risk, F3/F7).

### Stage 2 — Living Network (2 hours)

- [ ] S2-1 Start on 256x256; check generation and seed. PASS if the player can choose seed
  and 256x256 and the map matches. Current: **FAIL** (F4: fixed 128x128, random seed).
- [ ] S2-2 Build 5+ routes and 50–100 trucks; use groups, templates and auto-replace. PASS
  if all three tools work from the UI. Current: **FAIL** for auto-replace (no caller);
  groups/templates unverified live.
- [ ] S2-3 Serve towns with food, goods, fuel and mail; watch town growth, demand, local
  rating. PASS if towns grow from those deliveries and numbers change. Current:
  **UNVERIFIED** (town demand runtime is ticked; no live town panel confirmed; human check).
- [ ] S2-4 Use a bridge, tunnel, one-way road and multi-bay terminal. PASS if each can be
  built and used. Current: **FAIL** — rail bridges/tunnels exist; no live one-way road, road
  bridge/tunnel or multi-bay truck stop (F9).
- [ ] S2-5 Try terraforming; ghost costs and grade limits clear. PASS if the terraform tool
  exists, shows ghost cost and enforces grades. Current: **FAIL** (build tools panel not
  mounted, F9).
- [ ] S2-6 Move 12+ cargo types through 18+ industries; check recipes, by-products and
  industry events. PASS if all are observed in play. Current: **UNVERIFIED** (recipe runtime
  is ticked; industry events live wiring not confirmed; human check).
- [ ] S2-7 Open minimap, map modes, finance graphs and network stats. PASS if each opens
  and shows live data. Current: **FAIL** — `mapModes.ts` and `financePanel.ts` are
  test-only (F6); minimap live status not confirmed.
- [ ] S2-8 Play the tutorial and one of the three scenarios. PASS if the tutorial completes
  all six steps and a scenario starts. Current: **FAIL** — tutorial step 6 never completes
  (F1, F7); scenarios unreachable (F4, F5).
- [ ] S2-9 Run 150 trucks on 256x256; check the 60 fps target. PASS if frame rate holds.
  Current: **UNVERIFIED** (needs 256 map; simulated perf budgets pass).
- [ ] S2-10 Music, positional audio and cargo/pickup/delivery layers. PASS if each is heard
  in play. Current: **PARTIAL** — legacy cues; fleet delivery layer silent (F2); human check.
- [ ] Rail gate item: build rail track, a station and a depot, buy a consist and run a
  profitable long-haul line. Current: **FAIL** (no loco unlock, no local supply at stations, F8).
- [ ] Transfer gate item: truck-to-rail hub moves cargo without double payment. Current:
  **MODULE PASS** (`FLT-021` tests); reachable live only with a bought train, which is
  blocked (F8).
- [ ] Gate questions: network alive vs more of the same; find and fix a bottleneck; towns,
  mail and contracts give reason to expand (no contracts live, F5); passenger-van decision
  recorded (still pending per `docs/gates/stage-2.md`).

### Stage 3 — Rivals and Long Game (2–3 hours)

- [ ] S3-1 Start a scenario with rivals; check leaderboard and company comparison. PASS if
  rivals appear, trade and rank. Current: **FAIL** (F4, F5).
- [ ] S3-2 Compete for two contracts; watch market share change. PASS if the contract board
  lists contracts, progress updates and share shifts. Current: **FAIL** (F5).
- [ ] S3-3 Run through an economic cycle; check demand, prices and awards. PASS if cycle
  effects and awards are visible. Current: **FAIL** (F5).
- [ ] S3-4 Build to 100+ trucks; beat a rival, lose ground, recover. PASS if the player can
  do all three. Current: **FAIL** (no rivals, F5; truck buying itself works).
- [ ] S3-5 Buy a late-era electric or heavy truck. PASS if one unlocks and runs. Current:
  **FAIL** (Era 3/4 unlock via milestones only; frozen, F1; `e_tanker` data clash, F10).
- [ ] S3-6 Use conditional orders and depot service. PASS if a conditional order triggers
  and a vehicle can be serviced at a depot. Current: **FAIL** (library only, F9; engine wear
  and breakdowns run live via `FLT-025` but there is no service UI).
- [ ] S3-7 Try sandbox and one other scenario. PASS if both start. Current: **FAIL** (F4/F5).
- [ ] S3-8 Run the 20-year AI soak and inspect rival profits and costs. PASS if rivals profit
  fairly. Current: **AUTOMATED PASS** (`QA-004`/`RIV-010`), not reachable in live UI.
- [ ] Gate questions: rivals fair or cheat; losing recoverable; contracts/awards clear
  goals; long game interesting after 2 hours. All require F5 first.

### Stage 4 — Release Candidate (30–45 minutes)

- [ ] S4-1 Main menu -> seed preview and map picker -> new save slot -> play, save, quit,
  reload. PASS if all work. Current: **PARTIAL** — menu, slots and reload work; seed/map
  picker missing (F4).
- [ ] S4-2 Export a save, clear storage, import, confirm it loads. PASS if the loaded state
  matches. Current: **LIKELY PASS** (UI-013 wired; human check).
- [ ] S4-3 Change settings, keybinds and accessibility options; confirm persistence. PASS if
  each survives reload. Current: **LIKELY PASS** (UI-012/UI-015 wired; human check).
- [ ] S4-4 Run 300 trucks on 256x256; check frame rate and fleet list/replace actions. PASS
  if perf budget holds and list/replace work. Current: **PARTIAL** — benchmark passes on
  headless CPU (`scripts/benchmark.ts`); 256 map unreachable live; replace action not live
  (F9).
- [ ] S4-5 Load v5, v6 and v7 saves; confirm migrations. PASS if each loads and plays.
  Current: **LIKELY PASS** (automated migration tests; human check; old saves will need the
  unlock milestone backfill from section 7).
- [ ] S4-6 Complete the onboarding flow as a new player. PASS if a new player reaches a
  running first route without getting stuck or confused. Current: **FAIL/PARTIAL** — double
  onboarding and stuck tutorial step 6 (F7).
- [ ] S4-7 Run the browser matrix and accessibility checks. PASS if Chromium, Firefox and
  WebKit rows pass and no open accessibility P1/P2 breaks play. Current: **PARTIAL** — QA-008
  and QA-009 reports exist with open P2/P3 items; human recheck after fixes.
- [ ] S4-8 Triage P0/P1 bugs and confirm none remain. PASS if the open-P1 list is empty.
  Current: **FAIL** — new P1s F1, F2, F4, F5, F6, F8, F9 plus any QA-011 residue.
- [ ] Gate questions: recommend to a friend; first fix after release; anything in the first
  10 minutes still confusing. Record verbatim.

### Session record table (fill for each playtest)

| Field | Stage 0 | Stage 1 | Stage 2 | Stage 3 | Stage 4 |
|---|---|---|---|---|---|
| Build / commit, seed, map, scenario, browser | | | | | |
| Time to first route | | | | | |
| Time to second truck | | | | | |
| Time to first locked card visible | | | | | |
| Time to first unlock earned | | | | | |
| Trucks / routes / cash at 10 min | | | | n/a | |
| Trucks / routes / cash at 30 min | n/a | | | | |
| Trucks / routes / cash at 120 min | n/a | n/a | | | n/a |
| Frame rate (target map and fleet) | | | | | |
| Stuck trucks / cash traps / confusing alerts | | | | | |
| Gate result (pass / pass with follow-ups / fail) | | | | | |

## 9. Best next steps for the first 30 minutes and the playtest path

Priority order (first session first, then gate unlock):

1. **Wire live unlock sync (P1).** Call `applyMilestoneUnlocks` after each paid delivery,
   vehicle purchase/sale and route change, or once per tick from the live tick; add the
   legacy truck delivery to the ledger (or count trips) so first-truck deliveries count;
   backfill on load. This unlocks the tutorial step, dealership progress, and 66 types
   including every train and plane. Write a live `Simulation.tick` test, not only a hook test.
2. **Make every delivery feel paid (P2).** Emit `deliveryPaid` for fleet deliveries or feed
   `recordDeliveryIncome` results into the UI/audio hooks; toast amount, units, cargo and
   route; keep legacy and fleet feedback identical.
3. **Fix the first-truck path (P3).** Teach one truck system in the tutorial: either say
   "buy your first truck on a road tile; later trucks at a road depot", or let tool 7 and the
   tutorial lead depot buyers to Routes (L). Replace "Buy a truck first." with a message that
   points to Routes (L) when the player owns a fleet vehicle. Fix the unlock-step hint and
   add a "Restart tutorial" control in Settings.
4. **Expose the new-game door (P4/P5).** Put seed, map size (128/256), scenario and
   difficulty into New game using the existing map picker and scenario framework; tick rival
   AI, contracts, market and cycles in the live simulation; wire the rivals panel,
   leaderboard, contract board and awards.
5. **Expose money (P6).** Wire the finance panel (ledger, loans, payback, reports) and make
   running costs and all delivery income ledger entries so payback is honest.
6. **Make rail, water and air real (P7/P8).** Either make a starter locomotive/aircraft
   available with clear milestones, or hide the modes' dealer entries until unlockable;
   supply rail stations, docks and airports from local industry and hubs; fix the `e_tanker`
   ID clash and the contract-required unlock rule; state the unlock path on locked cards.
7. **Finish the Stage 2/3 tools (P9).** Wire terraform/one-way/multi-bay build tools, depot
   service/refit UI, auto-replace and conditional orders, then run one short UX pass on
   discoverability (help, toolbar hints).
8. **Run the human playtests (P12).** After steps 1–3, re-run Stage 1 (30 minutes) first; it
   is the cheapest proof that the reward loop works. Then Stage 2, 3, 4 as fixes land, with
   the checklists in section 8 in `docs/gates/stage-N.md`.

## 10. Checks run

- Focused tests (2026-12-19, in `.worktrees/agent-a3`): `bun test tests/ui/UI-011.test.ts
  tests/ui/UI-014.test.ts tests/ui/UI-010.test.ts tests/ui/UI-013.test.ts
  tests/ui/UI-007.test.ts tests/ui/UI-008.test.ts tests/world/mapPicker.test.ts
  tests/rivals/RIV-005.test.ts tests/rivals/RIV-006.test.ts tests/sim/fleet/FLT-025.test.ts`
  -> 82 pass, 0 fail, 2297 expect() calls across 10 files.
- Read-only headless probe (temporary script outside the repo): results quoted in sections
  3.5 and 6.
- Full gate (`bun run check`, 2026-12-19): PASS. Typecheck, build, board verify and tests all pass; `bun test` ran 1838 tests across 259 files with 0 failures.

No source files were changed; only this analysis file was added.

## 11. Card-sized next-step proposals

Each proposal fits one card. Sizes are S (under 1 hour), M (1–3 hours), L (half day+).
Integration cards touch shared files and use the full `bun run check`.

| # | Proposal (title) | Lane / size | Write paths | Acceptance sketch |
|---|---|---|---|---|
| 1 | Wire live unlock milestone sync and ledger the legacy truck delivery | FLT, M, integration | `src/sim/core/tick.ts`, `src/sim/fleet/liveTick.ts`, `src/sim/core/systems.ts`, `tests/sim/fleet/` | Live `Simulation.tick` test: first delivery unlocks `city_van`, `state.unlocks.milestones.deliveries` > 0, legacy delivery writes a ledger line; dealership progress updates in play |
| 2 | Emit delivery feedback for fleet trucks (toast and sound cue) | FLT/UI, M, integration | `src/sim/fleet/liveTick.ts`, `src/sim/fleet/stateMachine.ts`, `src/sim/core/tick.ts`, `src/ui/appWiring.ts`, `tests/ui/` | Live fleet delivery emits `deliveryPaid` (or shared callback); `wireHudEvents` toasts it; audio hook plays one delivery cue; no double cue for the legacy truck |
| 3 | Unify the first-truck tutorial path and add tutorial restart | UI, S | `src/ui/panels/tutorial.ts`, `src/ui/panels/settings.ts`, `src/main.ts`, `src/ui/panels/menu.ts` (or settings panel only), `tests/ui/` | Depot-first buyer is guided to Routes (L); tool 7 message names Routes when a fleet vehicle exists; hint text fixed; Settings has "Show tutorial again" calling `tutorialPanel.restart()`; tests |
| 4 | Wire new-game setup: seed, map size, scenario, difficulty | WLD/UI, L, integration | `src/ui/panels/menu.ts`, `src/ui/panels/mapPicker.ts`, `src/main.ts`, `index.html`, `src/style.css`, `src/sim/scenarios/`, `tests/ui/`, `tests/world/` | New game offers seed, 128/256, scenario and difficulty; builds the state through the scenario framework; live test starts a 256x256 game and a scenario |
| 5 | Make rivals, contracts, awards and cycles live | RIV, L, integration | `src/sim/core/tick.ts`, `src/sim/core/state.ts`, `src/sim/rivals/`, `src/sim/economy/contracts.ts`, `src/ui/panels/rivals.ts`, `src/main.ts`, `src/sim/save/`, `tests/` | New game with rivals ticks rival AI, market share, contracts and cycles; contract completion grants unlocks; leaderboard and contract board open in live UI; save round-trip keeps rivals |
| 6 | Wire the finance panel and ledger completeness | ECO/UI, M, integration | `src/ui/panels/financePanel.ts`, `src/main.ts`, `src/sim/core/tick.ts`, `src/sim/fleet/liveTick.ts`, `src/ui/core/hud.ts`, `tests/ui/`, `tests/sim/economy/` | Ledger, loans, payback and reports open live; running costs and all deliveries post ledger rows; loan take/repay changes cash and debt; live test |
| 7 | Supply rail stations, docks and airports from local industry | FLT/CRG, M, integration | `src/sim/fleet/liveTick.ts`, `src/sim/fleet/transfer.ts`, `src/sim/rail/`, `src/sim/water/`, `src/sim/air/`, `tests/sim/fleet/` | Live-tick test: rail station, dock and airport receive output cargo from adjacent industry and unload/deliver pays; hub transfers still work |
| 8 | Fix unlock data and registry gaps | VEH, S | `src/data/vehicles/ships.ts` (or truck), `src/data/vehicles/ships.ts` unlock rules, `src/sim/unlocks/rules.ts`, `src/ui/panels/dealershipCards.ts`, `src/ui/panels/shipDealer.ts`, `tests/` | Unique `e_tanker` ship ID; contract-required types need both year/milestones and the contract; full registry (78 unique) used by dealership or tabs clearly split; tests |
| 9 | Wire stage 2 build tools: terraform, one-way, multi-bay stops | RD/UI, M, integration | `src/ui/panels/buildTools.ts`, `src/main.ts`, `index.html`, `src/sim/roads/`, `src/sim/fleet/liveTick.ts`, `tests/` | Terraform and one-way selectable live with ghost cost and rules; multi-bay truck stop buyable and served; tests |
| 10 | Wire depot service/refit, auto-replace and conditional orders UI | FLT/UI, M, integration | `src/ui/panels/fleetWiring.ts`, `src/sim/fleet/{service,refit,autoReplace,conditionalOrders}.ts`, `src/sim/core/tick.ts`, `tests/` | Service/refit buttons work at depots in live tick; auto-replace rule runs; conditional order triggers; live tests |
| 11 | Add live-wiring guard tests for modules imported only by tests | QA, S | `tests/integration/` (new file), `tests/ui/` | A test asserts `src/main.ts`/tick path uses unlock sync, finance, rivals, pickers and feedback hooks, so library-only regressions fail CI |
| 12 | Run and record Stage 1–4 human playtests | QA, S (human) | `docs/gates/stage-1.md`..`stage-4.md`, `docs/PLAYTEST.md` notes | Filled checklists from section 8, gate sign-off template, P0/P1 triage; passenger-van decision recorded |
