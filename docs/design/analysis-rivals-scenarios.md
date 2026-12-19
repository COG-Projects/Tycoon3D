# Rivals, scenarios and long-game pacing — analysis (RIV-011)

Date: 2026-12-19
Scope: rivals, scenarios, contracts, market share, catch-up, difficulty, economic cycles, soak evidence.
Compared with: `docs/GAME_DESIGN.md` §7–§8 and `docs/ROADMAP.md` Stage 3–4.
No source files are changed by this card.

## 1. Summary

The Stage 3 rivals lane is built as **pure modules with good unit tests, but it is not wired
into the live game**. Rival companies, the network planner, fleet manager, market share,
leaderboard, difficulty/catch-up and all scenario code are reachable only from tests.
`src/main.ts`, `src/save.ts`, `src/contracts/**` and `src/app/**` contain no rivals or
scenario code. `src/simulation.ts` never ticks a rival, never records market share, never
applies an economic cycle and never updates a contract. The UI `RivalsPanel` exists but is
not imported or mounted anywhere, and there is no scenario picker.

So the game design says "rivals compete for contracts, market share and company value" and
"scenarios: 3 at Stage 2, 5 plus sandbox at Stage 3", but a player who starts the live game
cannot see a rival, pick a scenario, accept a contract or feel a cycle. This is the main
gap behind the Stage 3 gate's "player can compete, lose and recover" target.

The module-level rules are mostly fair and well tested. The important loopholes are:
rivals do not pay infrastructure or stop cost, do not pay loan interest, and the planner
uses hard-coded provisional plane and boat types instead of the real 16 + 16 rosters.
The 20-year soaks are synthetic loops that call rival actions by hand, not the live
simulation, so they do not prove the live game works or stays fast.

## 2. What exists (measured facts)

### Rival modules (`src/sim/rivals/`)

| File | Role | Lines |
|---|---|---:|
| `company.ts` | Rival company state, buy/sell vehicle, routes, deliveries, loans, daily running costs, save/validate | 996 |
| `planner.ts` | Greedy lane planner across truck, train, boat and plane with costs and profit estimates | 2357 |
| `fleet.ts` | Growth, assignment, replacement, loss and stuck response | 831 |
| `market.ts` | Market share by cargo and region, contract bids and awards | 694 |
| `leaderboard.ts` | Rankings by value, profit, cargo and contracts; player comparison | 363 |
| `difficulty.ts` | Difficulty profiles and catch-up pace bonus | 350 |

- `company.ts` reuses the shared player rules: `validateVehicleDraft`, `FLEET_VEHICLE_REGISTRY`,
  `quoteVehicleResale`, `calculatePayment`, `getRunningCostPerDay` and the ECO-001 ledger
  helpers through `ledgerView` (`src/sim/rivals/company.ts` lines 11–39, 212–260, 309–421).
- `planner.ts` estimates lane profit with the shared `calculatePayment` and checks stop
  footprints, road paths, rail hill ratings, boat draft and plane range. It returns plans,
  skipped lanes and reasons (`planRivalNetwork`, lines 2273–2357).
- `fleet.ts` grows a company by adding a route and buying a vehicle per plan, replaces worn
  vehicles, sells losing vehicles and recovers stuck vehicles (`growRivalFleet` line 243,
  `replaceWornRivalVehicles` line 564, `respondToRivalLosses` line 627,
  `recoverStuckRivalVehicles` line 700).
- `market.ts` tracks delivered units per cargo, region and company, and resolves contract
  bids (lowest price, then shorter delivery days, then lower company id)
  (`recordMarketDelivery` line 300, `competeForContract` line 486, `resolveContractAward`
  line 563).
- `leaderboard.ts` ranks by value/profit/cargo/contracts with tie ranks and returns
  strengths, ties and gaps against the player (`rankLeaderboard` line 232, `comparePlayer` line 295).
- `difficulty.ts` scales rival starting cash and expansion pace by difficulty and gives a
  trailing company a catch-up pace bonus up to +30% (`catchUpBonus` line 233,
  `rivalCatchUpStandings` line 298). It never boosts the leader and never changes costs.

### Scenario modules (`src/sim/scenarios/`, `src/data/scenarios/`)

- `src/data/scenarios/framework.ts` defines `ScenarioDef`: start money, map size, seed,
  goals (`cash`, `stat`, `routes`, `vehicles`), rivals, unlocks and an optional deadline.
- `src/data/scenarios/three.ts` has 3 Stage 2 scenarios: `first-network`, `town-supply`,
  `industry-chain`.
- `src/data/scenarios/five.ts` has 5 Stage 3 scenarios plus `sandbox`: `coastal-trade`,
  `mountain-pass`, `river-basin`, `desert-crossing`, `island-hopping`, `sandbox`.
- `src/sim/scenarios/framework.ts` validates definitions, builds a deterministic start with
  `setupScenario`, measures goals and tracks win/loss in `updateScenarioRun` and
  `refreshScenarioState`. The run is stored on `state.scenarioRun` (lines 57–68).
- `src/sim/scenarios/five.ts` re-exports the five definitions through `setupFiveScenario`
  and `refreshFiveScenarioState`.

### Economy pieces that the rivals lane depends on

- Contracts: `src/sim/economy/contracts.ts` (accept, progress, complete, fail, save) and
  `src/data/economy/contracts.ts` catalog.
- Economic cycles: `src/sim/economy/cycles.ts` — a 365-day sine wave with boom/normal/
  downturn demand and price multipliers (1.25/1.15, 1.0/1.0, 0.75/0.9) and helpers such as
  `cycleCargoPayment` and `cycleDemand`.
- Difficulty: `src/data/economy/difficulty.ts` and `src/sim/economy/difficulty.ts`
  (`setDifficulty`, `getDifficultyStart`), matching the rival profiles in
  `src/data/rivals/difficulty.ts`. The chosen level is stored as an extra root field
  `difficulty` because no save schema card owns it yet (comment in
  `src/sim/economy/difficulty.ts` lines 20–24).

### Test evidence (ran in this card)

`bun test tests/rivals tests/economy tests/balance`: **153 pass, 0 fail, 734981 expect()
calls, 22 files, 5.48 s**. This includes:

- `tests/rivals/QA-004.test.ts` — 20-year (day 7300) AI soak with 3 truck rivals on a
  30×30 hand-built world. Every day each rival pays running costs and delivers cargo
  through the payment engine; every 30 days it calls `manageRivalFleet`
  (`tests/rivals/QA-004.test.ts` lines 1–35). All three rivals end identical:
  cash $3,683,270 / $3,708,270 / $3,670,770 from the same $3,633,270 profit.
- `tests/rivals/RIV-010.test.ts` — 20-year soak with truck, train, boat and plane rivals.
  End values: Tidewater Freight (boat) $4,270,900; Skyline Air Cargo $2,602,600; Rail
  Runner $2,601,339; Tycoon Transport (player truck) and North Haulage (rival truck)
  $1,225,300 each.
- `RIV-001` to `RIV-009` and `QA-005` cover company rules, planner, fleet actions, market
  share, leaderboard, difficulty/catch-up and balance.

## 3. What is weak

### W1. No live wiring (P1)

Searches for the main entry points find no production callers outside their own module:

- `planRivalNetwork`, `growRivalFleet`, `manageRivalFleet` — only `fleet.ts` and `planner.ts`.
- `createRivalMarketState`, `recordMarketDelivery`, `competeForContract` — only `market.ts`.
- `rankLeaderboard` — only `leaderboard.ts` (and the unused UI panel).
- `economicCycle`, `cycleCargoPayment`, `cycleDemand` — only `cycles.ts`.
- `setupScenario`, `refreshScenarioState` — only scenario modules.
- `createRivalCompany` — only `company.ts`, `difficulty.ts`, `scenarios/framework.ts`.
- `setDifficulty`, `getDifficulty` — only `difficulty.ts`.

`grep -n "rival|Rival|scenario|Scenario|difficulty|Difficulty"` returns **nothing** in
`src/main.ts`, `src/save.ts`, `src/app/**` and `src/contracts/**`. `src/sim/headless.ts`
has no rivals or scenario code. The live simulation therefore has no rivals, no scenario
run update, no contract progress, no market share and no cycle effect on payments.

### W2. Rival infrastructure and stops are free (fairness)

`growRivalFleet` passes `company.cash` as the planner budget, so the plan cost includes
infrastructure (`totalCost` includes track, station, dock and airport cost), but the only
cash change is the vehicle purchase through `buyRivalVehicle`
(`src/sim/rivals/fleet.ts` lines 278–430). No ledger entry is written for stops, track,
docks or airports, and no stop or structure is placed in the world. Stop IDs come from a
tile formula, not from real stops (`defaultRivalStopId`, line 188). The player pays for
every road, stop, station, dock and airport through the build actions, so a rival can open
the same lane for less money. `tests/rivals/QA-004.test.ts` even lists only vehicle
purchase, sale, running, delivery and loan categories in its allowed ledger set
(lines 48–55), so the audit cannot catch missing infrastructure entries.

### W3. Rivals pay no loan interest (fairness)

`advanceRivalDay` charges only daily running costs (`src/sim/rivals/company.ts` lines
721–860). `borrowRivalLoan` adds cash and debt with no interest, and there is no
`loan_interest` path in `src/sim/rivals/**`. The player pays daily interest through
`accrueDailyInterest` (`src/sim/economy/loans.ts` lines 1–11, 308–360). The gate report
says "loans and debt follow the same rules", but the same-rules claim stops at the
interest cost.

### W4. Provisional plane and boat types in the planner (drift risk)

`planner.ts` carries hard-coded `DEFAULT_PLANE_TYPES` (4 types, lines 95–176) and
`DEFAULT_BOAT_TYPES` (4 types, lines 178–255) with a comment saying they mirror FLT-015
"until the VEH-014 to VEH-016 rosters land". The real 16-ship and 16-aircraft rosters
exist (VEH-017, VEH-018) and the tests pass an `ALL_TRANSPORT_REGISTRY` for buying, but
planning plane and boat lanes still reads the provisional arrays (`planner.ts` lines
1600 and 1628). Rival plans can use stats and purchase costs that differ from the real
data the player buys.

### W5. Soaks are synthetic, not the live game

`QA-004` and `RIV-010` build a small world by hand, deliver cargo by calling
`recordRivalDelivery` directly and call `advanceRivalDay` once per day. They do not tick
`Simulation`, do not move vehicles, do not use roads built by the AI, do not pay
infrastructure and do not run a player. The 5.48 s test time for a "20-year" soak is the
result of this short loop. The evidence proves the helper rules are consistent, but it
does not prove that a rival could run on a real 128×256 map inside the tick budget. It also
does not show rivals differentiating: QA-004's three rivals finish with identical profit.

### W6. Scenario design is thin and the deadlines do not fit the pacing

- All eight definitions use fixed seeds and the same unlock (`box_truck`). Goals are only
  cash, one stat counter, route count and vehicle count. There is no goal for company value,
  market share, contract completion, beating a rival, or keeping a profit. `ScenarioDef`
  has no way to express "finish ahead of rival 2" or "complete contract X"
  (`src/data/scenarios/framework.ts` lines 10–70).
- Scenario rivals are defined only by name, starting cash and starting debt. They do not
  scale with the chosen difficulty: `setupScenario` calls `createRivalCompany` directly
  with the fixed definition cash (`src/sim/scenarios/framework.ts` lines 506–525), so
  easy/normal/hard has no effect inside a scenario.
- Pacing: one game day is 20 ticks at 10 ticks per second, so one day is 2 real seconds
  (`src/data/settings.ts` lines 15–17). Deadlines of 40–120 days are therefore **80 to 240
  real seconds** (1.3 to 4 minutes) before a loss. A 20-year soak is 7300 days ≈ 4 hours of
  real time. The `GAME_DESIGN.md` targets (30 minutes for 5–10 vehicles, 2 hours for 20–50)
  are much longer than any scenario, and the scenario goals (10–24 deliveries) are
  reachable in a few minutes. The deadlines either need to be far longer or the goal
  targets far higher to match the intended pacing.
- `sandbox` has a single $1,000,000 cash goal and no deadline, yet the design calls sandbox
  free play. A win screen in sandbox is harmless, but the game has no free-play mode
  without a goal.

### W7. Scenario run and rival state are not owned by the save schema

`state.scenarioRun` and `state.difficulty` live only as "extra root fields" that the v14
validator preserves by accident (comments in `src/sim/scenarios/framework.ts` lines 57–68
and `src/sim/economy/difficulty.ts` lines 20–24). `save.ts` and `src/sim/save/**` contain
no rival or scenario fields (grep returns nothing). Rival companies are returned by
`setupScenario` and must be saved with `saveRivalCompanies`, but no production code calls
it. A save can therefore keep the scenario goal ticks and the difficulty level but lose the
rival companies, market state and leaderboard.

### W8. Leaderboard and market share have no live data source

`rankLeaderboard` needs profit, cargo delivered and contracts completed per company. The
live `GameState.company.stats` does not hold a `contractsCompleted` counter for rivals, and
no live code feeds rival metrics into the leaderboard. Market share and contract awards
use their own `RivalMarketState`, separate from `GameState`. The UI `RivalsPanel`
(`src/ui/panels/rivals.ts`) is a clean read-only panel, but nothing mounts it and nothing
feeds it.

### W9. Economic cycles and contracts are not felt by the player

The cycle module is deterministic and tested, but `cycleCargoPayment` and `cycleDemand`
have no production callers, so cargo payments never rise in a boom or fall in a downturn.
The design says "the player can plan for them" (§7) and that contracts create pressure;
today the player cannot see either. `difficulty` also has no production caller, so
starting money, loan limits and event pressure never change in a live game.

## 4. What is missing

Against `docs/GAME_DESIGN.md` §7–§8 and `docs/ROADMAP.md` Stage 3–4:

1. **Live rival loop.** A per-tick/day simulation step that creates rivals, runs
   `manageRivalFleet` on a paced schedule, charges infrastructure and interest, moves
   rival vehicles and records their deliveries, market share and contracts.
2. **Scenario selection and live tracking.** A main-menu or new-game scenario picker (the
   roadmap says Stage 3 exposes scenarios through the scenario picker; Stage 4 owns the main
   menu), plus a call to `refreshScenarioState` after the simulation tick and a win/loss
   screen.
3. **Save schema for long-game state.** A save version that owns rivals, market state,
   scenario run, difficulty and contract state, with migrations and round-trip tests.
4. **Scenario goals that express the design.** Company value, market share, contracts
   completed, and "beat rival" goals; difficulty-scaled rivals; deadline values that match
   the real 2-second day.
5. **A real long-game soak.** One 20-year run on a real 128×128 map through `Simulation`,
   with a player and rivals, so tick time, deadlocks and pacing are measured on the real
   loop.
6. **A live UI.** Mount `RivalsPanel`, add scenario picker, contract panel, market-share
   view and a cycle indicator, and feed them from live state.
7. **Difficulty and cycle effects in live play.** `setDifficulty` at new-game start,
   event pressure applied to events, and `cycleCargoPayment`/`cycleDemand` in the cargo and
   delivery path.

## 5. Risks

- **Release risk (high):** the Stage 3 gate is marked automated PASS while the player
  cannot see rivals or scenarios. If QA-016 is run on the live build, the "rivals and
  scenarios" scope will fail the final audit.
- **Fairness risk (medium):** free rival infrastructure and interest-free rival debt lets
  rivals outgrow the player for reasons the player cannot copy. The gate report's
  "same rules and costs" claim is not true until W2 and W3 are fixed.
- **Balance drift (medium):** provisional plane and boat types in the planner can make
  rival lane estimates wrong when the real rosters change or rebalance.
- **Data loss (medium):** long-game state lives in extra root fields and an unsaved rival
  list, so a save/load in a live scenario would silently drop rivals and market state.
- **Pacing risk (medium):** scenario deadlines of 1–4 minutes will surprise or frustrate
  players, or make the scenarios trivial if the player ignores the timer.

## 6. Best next steps (card-sized proposals)

1. **RIV-012 — Wire the live rival loop** (integration). Add a rivals runtime to the
   simulation or app wiring: create rivals from the scenario or defaults, run
   `manageRivalFleet` on the catch-up pace interval, call `advanceRivalDay`, charge
   infrastructure cost from `NetworkPlanResult.spent` and place real stops/structures, and
   add `loan_interest` to `advanceRivalDay`. Write paths: `src/sim/rivals/**`,
   `src/sim/simulation.ts` (or a new `src/sim/rivals/runtime.ts`), `src/app/**`,
   `src/contracts/**`.
2. **RIV-013 — Rival fairness fixes.** Charge stop, track, dock and airport cost through
   the ledger and build real stops; add daily interest on rival debt; add fairness checks
   to `QA-004`/`RIV-010` for both. Write paths: `src/sim/rivals/company.ts`,
   `src/sim/rivals/fleet.ts`, `tests/rivals/**`.
3. **RIV-014 — Use the real boat and plane rosters in the planner.** Remove the
   provisional arrays and plan from `FLEET_VEHICLE_REGISTRY` (or the shared all-transport
   registry). Write paths: `src/sim/rivals/planner.ts`, `tests/rivals/**`.
4. **RIV-015 — Long-game save schema (save v15).** Promote `scenarioRun`, `difficulty`,
   rival companies, market state and contract state to typed saved fields with validation
   and migrations. Write paths: `src/sim/save/**`, `src/save.ts`, `src/contracts/**`,
   `tests/save/**`.
5. **RIV-016 — Scenario goals and tuning.** Add company-value, market-share,
   contracts-completed and beat-rival goal types; scale scenario rivals by difficulty; retune
   deadlines and goals to the 2-second game day. Write paths: `src/data/scenarios/**`,
   `src/sim/scenarios/**`, `tests/rivals/**`.
6. **RIV-017 — Scenario picker and scenario run in live play.** Add a new-game scenario
   picker, call `refreshScenarioState` on the live tick and show goal progress and the win
   or loss result. Write paths: `src/ui/**`, `index.html`, `src/style.css`, `src/main.ts`.
7. **QA-031 — Real 20-year live soak.** Run rivals and a scripted player for 20 years on a
   real 128×128 map through `Simulation`, report rival profit, market share, contracts and
   tick timing. Write paths: `tests/perf/**`, `docs/gates/**` (taskmaster).
8. **ECO-011 — Apply economic cycles and contracts in live play.** Call
   `cycleCargoPayment`/`cycleDemand` in the cargo payment and demand path, drive contract
   progress from live deliveries and expose cycle phase and contract state to the HUD.
   Write paths: `src/sim/cargo/**`, `src/sim/economy/**`, `src/ui/**`, `src/main.ts`.
9. **RIV-018 — Mount the rivals, market and contract UI.** Wire `RivalsPanel`,
   market-share and contract views from live state. Write paths: `src/ui/panels/rivals.ts`,
   `src/ui/**`, `index.html`, `src/style.css`.

## 7. Checks run

- `bun test tests/rivals tests/economy tests/balance`: 153 pass, 0 fail, 22 files, 5.48 s.
- `bun run check`: see the card note for the result.
