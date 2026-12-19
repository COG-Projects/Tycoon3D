# QA-043 — OpenTTD vs Tycoon 3D: progression, rivals, scenarios and long-game pacing

**Type:** analysis report (no source changes).
**Base:** current `main` at card start (2026-12-19), QA-041 merge era.
**Sources:** public OpenTTD documentation (URLs inline) and the Tycoon 3D code and data at this base.
**Related reports:** `docs/design/analysis-rivals-scenarios.md` (RIV-011 findings W1–W9, written before `src/sim/rivals/runtime.ts`, `src/sim/scenarios/live.ts`, `src/sim/economy/awards.ts`, `src/sim/economy/difficulty.ts` and the RIV-012 save check landed), `docs/GAME_DESIGN.md` §7–§8, `docs/design/analysis-next-steps.md` (QA-031).

## 1. Why this comparison

OpenTTD's long game is a loop: start a company on a map with a difficulty, earn money, grow a fleet
and network, watch the company value and performance rating rise, compete with AI companies for
cargo, contracts and subsidies, and play toward a score or a scenario goal. Tycoon 3D has most of the
pieces in code and tests: rivals, market share, leaderboard, difficulty, catch-up, scenarios,
contracts, economic cycles, awards, loans, company value, reports and unlock milestones. This report
checks each piece against its OpenTTD counterpart and against the live game, then proposes cards
that fit a simple browser 3D interpretation.

The comparison uses OpenTTD **rules and pacing concepts**, not its 1994 numbers, its map sizes, its
save format or its multiplayer economy. NewGRF, multiplayer and scripted AI are out of scope here
(see the QA-048 platform report).

## 2. OpenTTD reference model

| Area | What OpenTTD does | Source |
|---|---|---|
| Difficulty levels | Easy / Medium / Hard / Custom change: maximum competitors (2 / 4 / 7 / 0–14, default 0), number of towns and industries, maximum initial loan (£300k / £150k / £100k, default £500k), initial interest rate (2% / 3% / 4%, default 2%), running-cost multiplier, breakdown frequency, disasters and economy type. Difficulty changes settings, never rules. | [Archive/Manual/Settings/Difficulty](https://wiki.openttd.org/en/Archive/Manual/Settings/Difficulty), [difficulty_settings.ini](https://github.com/OpenTTD/OpenTTD/blob/master/src/table/settings/difficulty_settings.ini) |
| Loans and interest | Maximum loan scales with inflation; interest is paid monthly at the rate fixed at game start; buying out another company moves its loan to the buyer. | [Manual/Economy §Loans](https://wiki.openttd.org/en/Manual/Economy) |
| Inflation | Disabled by default; when on, costs inflate at the initial interest rate and cargo payments about 1 point lower, from 1920 to 2090. | [Manual/Economy §Inflation](https://wiki.openttd.org/en/Manual/Economy) |
| Recession | Optional (economy not "steady"): 2–3 recessions per century, 9–12 months each; industry and passenger/mail production halved; no new industries during a recession. | [Manual/Economy §Recession](https://wiki.openttd.org/en/Manual/Economy) |
| AI competitors | Other companies are run by AIs (optional; 0 by default, up to 14). They build their own networks, buy vehicles, deliver cargo, earn and can go bankrupt. AIs vary by mode and cargo (freight, passengers, specific modes). | [Archive/Manual/Settings/Difficulty](https://wiki.openttd.org/en/Archive/Manual/Settings/Difficulty), [Community/AI/Comparison of AIs](https://wiki.openttd.org/en/Community/AI/Comparison%20of%20AIs) |
| Buying shares and takeovers | Share trading can be enabled; shares of a company older than about 6 years can be bought (25% or a full takeover). | [Manual/Economy §Share trading](https://wiki.openttd.org/en/Manual/Economy), [Archive/Manual/Settings/Advanced Settings/Competitors](https://wiki.openttd.org/en/Archive/Manual/Settings/Advanced%20Settings/Competitors) |
| Subsidies | Local authorities offer a transport subsidy for one cargo between two places; the first company to provide the service before the offer expires gets an extra 50% to 4× on that service for a year. | [Manual/Subsidy](https://wiki.openttd.org/en/Manual/Subsidy) |
| Scenarios | A scenario is a prepared landscape (or random map) with towns, industries and infrastructure; random games, bundled scenarios and a scenario editor exist. | [Archive/Manual/Scenario](https://wiki.openttd.org/en/Archive/Manual/Scenario), [Manual/Scenario editor](https://wiki.openttd.org/en/Manual/Scenario%20editor) |
| Company value and rating | Company value = assets (stations, vehicles) + money − loan. Monthly performance rating (0–1000) scores vehicle count, station parts, lowest vehicle profit, lowest and highest quarterly revenue, cargo delivered in the past year, cargo types delivered, cash and debt. | [Manual/Detailed Performance Rating](https://wiki.openttd.org/en/Manual/Detailed%20Performance%20Rating), [economy.cpp](https://github.com/OpenTTD/OpenTTD/blob/master/src/economy.cpp) |
| League table and end score | League table titles from Engineer (0–127) to Tycoon (960–1000); a High Score table at the game end in 2050 with its own titles (Businessperson to Tycoon of the Century). | [Manual/Game Mechanics](https://wiki.openttd.org/en/Manual/Game%20Mechanics/Main%20Page) |
| Player-facing windows | Company information, graphs, company league table, subsidies window, news/newspaper announcements for subsidies, recessions and competitors. | [Manual/Game interface](https://wiki.openttd.org/en/Manual/Game%20interface), [Manual/Subsidy](https://wiki.openttd.org/en/Manual/Subsidy) |

## 3. Tycoon 3D today

### 3.1 Data

| Data | File | Facts |
|---|---|---|
| Difficulty profiles | `src/data/economy/difficulty.ts` | `easy`, `normal`, `hard`. Easy: $75k start, loans $500–$20k each, $50k max debt, 5 loans, rivals 0.75×, events 0.75×. Normal: $50k start, loans $500–$10k, $20k max debt, 3 loans, 1.0 / 1.0. Hard: $25k start, loans $500–$5k, $8k max debt, 2 loans, rivals 1.25×, events 1.25×. |
| Settings | `src/data/settings.ts` | `startingMoney: 50_000`, 10 ticks/s, 20 ticks/day (**1 game day = 2 real seconds** at 1×), so a 20-year game is about 4 hours real time. |
| Rival difficulty | `src/sim/rivals/difficulty.ts` | Scales rival starting cash and expansion pace; `catchUpBonus` gives trailing companies up to +30% pace; never boosts the leader or changes costs. |
| Contracts | `src/data/economy/contracts.ts` | 6 definitions (`starter_contract`, `fuel_run`, and four more) with goals `cargo`, `rail_units`, `sea_deliveries`, deadlines 15+ days, cash rewards, optional vehicle unlock. |
| Scenarios | `src/data/scenarios/framework.ts`, `three.ts`, `five.ts` | 8 definitions: `first-network`, `town-supply`, `industry-chain` (Stage 2) and `coastal-trade`, `mountain-pass`, `river-basin`, `desert-crossing`, `island-hopping` plus `sandbox`. Goals are `cash`, `stat`, `routes` and `vehicles`; rivals are fixed name + cash + optional debt; 1–3 rivals per scenario; deadlines 40–120 days (80–240 real seconds). |
| Awards | `src/sim/economy/awards.ts` | 5 definitions: First Delivery ($100), Ten Deliveries ($500), First Route ($150), Fleet Starter ($300), Rising Value $100k ($1,000). |
| Unlock data | `src/data/vehicles/*` | 77 unique vehicle types. Measured gates: **7 starter** (`small_truck` and the 6 rail wagons), **65 year + milestone(s)**, **5 year + contract** (`fuel_run`, `chem_run`, `clean_fuel` and two more). A non-starter needs both its year and its milestone or contract. |

### 3.2 Modules

| Module | Role | Live caller at this base |
|---|---|---|
| `src/sim/rivals/company.ts` | Rival company state, vehicles, routes, deliveries, loans, daily running costs, save/validate. | via `runtime.ts` only |
| `src/sim/rivals/planner.ts` | Greedy lane planner across truck, train, boat and plane with cost and profit estimates. | via `fleet.ts` |
| `src/sim/rivals/fleet.ts` | Growth, assignment, replacement, loss and stuck response. | via `runtime.ts` |
| `src/sim/rivals/market.ts` | Market share by cargo and region; contract bids and awards. | via `runtime.ts` |
| `src/sim/rivals/leaderboard.ts` | Rankings by value, profit, cargo, contracts; player comparison. | no production caller |
| `src/sim/rivals/difficulty.ts` | Difficulty-scaled rival start, expansion pace, catch-up bonus. | via `runtime.ts` / `live.ts` |
| `src/sim/rivals/runtime.ts` | RIV-012: attaches difficulty, rivals, market, scenario run as optional root fields; `advanceRivalRuntime` helper; save validation. | `save.ts` (`validateRivalWorldSave`); **no tick caller** |
| `src/sim/scenarios/framework.ts`, `five.ts` | Scenario validation, deterministic start (`setupScenario`), goal tracking, win/loss (`updateScenarioRun`, `refreshScenarioState`). | no production caller |
| `src/sim/scenarios/live.ts` | RIV-012: `startLiveScenario` builds world, start money, unlocks, scaled rivals, market, scenario run. | no production caller (`main.ts` uses `Simulation.newGame()`) |
| `src/sim/economy/loans.ts` | ECO-002: loans, limits, daily interest (`accrueDailyInterest`), ledger rows. | **no production caller** outside economy tests |
| `src/sim/economy/contracts.ts` | ECO-006: accept, progress, complete, fail, save. | no production caller |
| `src/sim/economy/cycles.ts` | ECO-008: 365-day sine cycle (boom / normal / downturn), `cycleCargoPayment`, `cycleDemand`. | no production caller; only the map overlay `cycleOverlay` is referenced in `main.ts:1256` |
| `src/sim/economy/awards.ts` | ECO-007: deterministic idempotent awards from company stats, reward payment, events. | no production caller |
| `src/sim/economy/companyValue.ts`, `reports.ts`, `resale.ts`, `ledger.ts`, `roadCosts.ts` | Company value, reports and graphs data, resale, ledger, road costs. | ledger used by fleet/economy actions; reports panel wired |
| `src/sim/economy/difficulty.ts` | ECO-009: difficulty profiles with loan rules, apply/validate level. | no production caller |
| `src/sim/unlocks/*` | Registry, unlock rules, milestone counters and emitter (`MILESTONE_VEHICLE_REGISTRY`). Live deliveries call `applyLiveDeliveryMilestones` (`liveTick.ts:94`, `:424`). | live, but the milestone registry covers only 42 of 77 types |
| `src/sim/save/v8.ts`, `src/save.ts`, `src/sim/save/vehicleUnlocks.ts` | Unlock state, milestone counters and completed contracts save in v14; RIV-012 optional rival/scenario fields validated by `save.ts`. | live save |

### 3.3 What the player actually sees live

- **New game:** `Simulation.newGame()` with normal settings (`src/main.ts:100`, `:1551`). There is no
  scenario picker and no difficulty picker (`src/ui/panels/menu.ts` has New Game and Load only).
- **Rivals:** `RivalsPanel` exists (`src/ui/panels/rivals.ts:167`) but `main.ts` does not import or
  mount it; no live tick advances rivals (`src/sim/core/tick.ts` has no rival, scenario, contract,
  cycle, award or interest call).
- **Unlocks:** live deliveries update milestones and unlock some vehicle types
  (`src/sim/fleet/liveTick.ts:94`, `:424`), but `MILESTONE_VEHICLE_REGISTRY`
  (`src/sim/unlocks/milestones.ts:45`) is built from base + Stage 1/2 trucks + rail only: measured
  **42 of 77 types covered** (20 trucks, 22 rail), **35 missing** (4 trucks, 15 boat types, 16 plane
  types). Those 35 types can only open by year or contract, never by a milestone.
- **Contracts, awards, loans, cycles, scenario goals:** rules, UI panels (`financePanel.ts`) and
  360+ unit tests exist, but no live caller runs them.

### 3.4 UI panels that exist

| Panel | File | State |
|---|---|---|
| Menu | `src/ui/panels/menu.ts` | New Game, Load, Settings; no scenario or difficulty choice |
| Finance | `src/ui/panels/financePanel.ts` | Wired to live ledger, reports and graphs; reads loan totals (`getLoanTotals`, `getTotalDebt`); no borrow/repay button and no UI caller of the loan functions |
| Rivals / leaderboard | `src/ui/panels/rivals.ts` | Not mounted, no live data |
| Dealership unlock progress | `src/ui/panels/dealershipCards.ts` | Shows milestone and contract progress from `UnlockProgress` |
| Reports / route finance | `reports.ts`, `routeFinance.ts` | Data modules exist; report view reads live ledger |
| No panel | — | scenario picker, difficulty picker, contract market, awards list, market share view, cycle indicator, subsidies |

## 4. Side-by-side comparison

| Topic | OpenTTD (§2) | Tycoon 3D at this base (file) | Gap |
|---|---|---|---|
| Difficulty picker and effect | Easy/Medium/Hard/Custom chosen at game start; changes competitors, loan limit, interest, costs, breakdowns | Profiles in `src/data/economy/difficulty.ts` (start money, loan limits, rival strength, event pressure); no picker; `Simulation.newGame()` uses normal | **Medium** — data and scaling exist, no live entry |
| Loans and interest | Borrow up to a limit, repay, interest paid on schedule, loan moves on buyout | `loans.ts` (limits, daily interest, ledger rows, `accrueDailyInterest`); `financePanel.ts` shows loan totals only | **Medium** — no live borrowing, no daily interest charge, no UI action |
| Inflation | Optional; costs and payments inflate from 1920 to 2090 | None | **Out of scope** — not needed for a 4-era browser game; avoid adding |
| Recession and cycles | Optional recessions 2–3 per century; production halved; no new industries | `cycles.ts` (365-day sine, boom/normal/downturn, payment and demand multipliers); no live caller | **Medium** — cycle exists, not felt in payments or production |
| AI competitors | Optional AIs (0–14) that build networks, deliver cargo, earn, go bankrupt, vary by mode and cargo | Rival modules (company, planner, fleet, market, difficulty) + `runtime.ts` helper with save validation; no tick caller; `RivalsPanel` not mounted | **High** — the core long-game feature is invisible in the live game (RIV-011 W1; RIV-012 helper landed, wiring still pending) |
| Rival fairness | AIs pay the same costs and rules | Rival infrastructure and stops are free and rival loans pay no interest (RIV-011 W2/W3) | **Medium** — fairness fix card RIV-013 |
| Shares and takeovers | Optional share buying and full takeovers after ~6 years | None | **Out of scope** for Stage 4; the leaderboard comparison is enough |
| Subsidies | Local-authority offers for one cargo between two places; first to serve gets a bonus for a year | None; contracts play a similar role (delivery goal, deadline, reward, optional unlock) | **Small** — contracts already fill the niche; a subsidy is a timed, rival-contested contract variant |
| Scenarios | Prepared maps with goals and an editor; random maps | 8 definitions with start money, seed, map size, goals (cash, stat, routes, vehicles), rivals, unlocks, deadline; `setupScenario`/`live.ts` not called live; deadlines 40–120 days = 80–240 real seconds | **High** — scenario picker and live tracking missing; deadlines too short for the 2-second day (RIV-011 W6) |
| Contracts | Not in base OpenTTD (subsidies and goals take the role) | 6 contract definitions with goals, deadlines, rewards and 5 vehicle unlocks; completion/fail logic and save exist; no accept/progress caller live and no market UI | **Medium** |
| Awards and milestones | Monthly performance rating (0–1000) and league table titles; High Score table at the 2050 end | 5 awards with reward money and events (`awards.ts`); 65 vehicle types have milestone unlocks; no live awards caller, no league table, no end-year score | **Medium** — awards data exists; no visible award moment and no end-game score (2050 equivalent) |
| Company value and rating | Value = assets + cash − loan; rating scores vehicles, stations, profit, revenue, cargo, cash, debt | `companyValue.ts` (cash + resale + infrastructure + contracts/reputation − debt); no monthly rating or title | **Small–Medium** |
| Unlock progression | Vehicles appear by year and by game progression; no milestone unlock system | 65 types need year + milestone, 5 need year + contract, 7 starter; live delivery milestones wired (`liveTick.ts:94`, `:424`) but the milestone registry misses 35 types (4 trucks, 15 boats, 16 planes) | **Medium–High** — the unlock loop is live for only part of the roster |
| Long-game pacing | Players judge a game in decades; 2050 end score; 4×/fast-forward speed; days pass in about 2 s at normal speed in a real game hour | 1 game day = 20 ticks = 2 real seconds; 20 years ≈ 4 hours at 1×; scenario deadlines 80–240 s; design targets 30 min to 5–10 vehicles and 2 h to 20–50 vehicles | **Medium** — deadline and reward pacing must be chosen to match the real day length; add speed controls or longer deadlines |
| Reporting and graphs | Company info, graphs, league table, news | `reports.ts`, `financePanel.ts`, news panel (`src/ui/panels/news.ts`), alerts | **Small** |
| World growth pressure over time | Town growth rating, industry production changes, recessions, competitor expansion | Industry runtime/events and town growth exist in sim; rivals and cycles not live; no end score or rating to chase | **Medium** |

## 5. Findings

Severity: H = blocks the long game; M = visible gap or fairness risk; L = polish.

### P1 — Rival wiring stops at the save validator (H)
`src/sim/rivals/runtime.ts` (RIV-012) attaches `difficulty`, `rivals`, `rivalMarket` and
`scenarioRun` as optional root fields and provides `advanceRivalRuntime`; `src/save.ts:1-16` calls
`validateRivalWorldSave`. Nothing in `src/sim/core/tick.ts`, `src/sim/fleet/liveTick.ts`,
`src/main.ts` or `src/app/**` calls `advanceRivalRuntime` or `startLiveScenario`. A live game
starts with `Simulation.newGame()` (`src/main.ts:100`, `:1551`), which creates no rivals, no
scenario run and no market state; `RivalsPanel` (`src/ui/panels/rivals.ts:167`) is not mounted.
RIV-011 W1/W8 stay true on the live path; RIV-012's own test (`tests/rivals/RIV-012.test.ts`) proves
the helper, not the game.

### P2 — Loans and interest are not in the live loop (H, same rule gap as RIV-011 W3 on the player side)
OpenTTD loans start at game start (initial loan), pay interest on schedule and can be repaid
([Manual/Economy §Loans](https://wiki.openttd.org/en/Manual/Economy)). Tycoon 3D has the full loan
rules in `src/sim/economy/loans.ts` (ECO-002, `accrueDailyInterest`, ledger rows) and the finance
panel only reads totals (`financePanel.ts:248`, `:263`). `grep accrueDailyInterest src` finds no
caller outside `loans.ts` and tests; `grep borrowLoan|repayLoan src/ui src/main.ts src/app` finds
nothing. A player can neither borrow against a shortfall nor see interest charge over time, and
rivals do not pay interest either (RIV-011 W3).

### P3 — Contracts are data without a market (M)
`src/data/economy/contracts.ts` has 6 contracts (cargo, rail units, sea deliveries) with deadlines,
rewards and 5 vehicle unlocks; `src/sim/economy/contracts.ts` accepts, progresses, completes and
fails them and saves them. No live code accepts a contract, records delivery progress from
`bookDelivery` in `liveTick.ts`, or shows the 5 contract-gated vehicle types in a contract list.
Contract-gated types stay locked even when the player completes the matching delivery count,
because nothing writes `UnlockState.completedContracts`.

### P4 — Economic cycles never change a payment (M)
`cycles.ts` is a deterministic 365-day wave with boom, normal and downturn phases and
`cycleCargoPayment` / `cycleDemand`. OpenTTD ties production and payments to its economy state
([Manual/Economy §Recession](https://wiki.openttd.org/en/Manual/Economy)). In Tycoon 3D no live
payment path reads the cycle: `grep cycleCargoPayment|cycleDemand src` finds no caller outside
`cycles.ts`, and delivery payment (`bookDelivery` in `liveTick.ts`, through `calculatePayment`)
never multiplies by the cycle, so the cycle is scenery. (`cycleOverlay` in `liveView.ts:114` is an
unrelated map overlay name.)

### P5 — Unlock milestone registry misses 35 of 77 types (H)
Measured with the data files: 77 unique types; `MILESTONE_VEHICLE_REGISTRY`
(`src/sim/unlocks/milestones.ts:45`) is built from `BASE_VEHICLE_TYPES`, `STAGE1_VEHICLE_TYPES`,
`STAGE2_VEHICLE_TYPES` and `RAIL_VEHICLE_TYPES` only — 42 types (20 trucks, 22 rail). Missing: 4
trucks (Stage 3), 15 boats, 16 planes. Its header comment says plane and boat types "join when their
roster cards add them"; the rosters exist (`ships.ts` 16, `aircraft.ts` 16). Those 35 types carry a
`year` and `milestones` gate, so a milestone unlock can never fire for them; they can only open by
their year. `liveMovement.ts` already builds the full `LIVE_VEHICLE_REGISTRY`, so one shared
registry would close the gap.

### P6 — Scenario picker and live scenario run are missing (H, RIV-011 W6/W7)
The 8 scenario definitions and `src/sim/scenarios/live.ts` (`startLiveScenario`) exist; the menu
(`src/ui/panels/menu.ts`) offers New Game and Load only, and `main.ts` never calls
`startLiveScenario` or `refreshScenarioState`. Scenario deadlines are 40–120 game days, which is
80–240 real seconds at 1 day = 2 s (`src/data/settings.ts:15-17`), while goals are only 10–24
deliveries and 2–4 routes; the design pacing targets are 30 minutes to 2 hours. Sandbox has a
single $1,000,000 cash goal and no deadline, so there is no pure free-play start.

### P7 — No live awards, rating, league table or end score (M)
OpenTTD gives the player a monthly performance rating, a league title and a final High Score
table ([Manual/Detailed Performance Rating](https://wiki.openttd.org/en/Manual/Detailed%20Performance%20Rating),
[Manual/Game Mechanics](https://wiki.openttd.org/en/Manual/Game%20Mechanics/Main%20Page)). Tycoon 3D
has 5 awards with cash rewards (`awards.ts`) and no caller (`grep evaluateAwards src` empty outside
`awards.ts` and tests). There is no visible award moment, no rating or title, and no end-of-game
score or milestone year (for example year 2050). The leaderboard module has no live data source
until P1 lands.

### P8 — Difficulty is data on a shelf (M)
`src/data/economy/difficulty.ts` defines three profiles and `src/sim/economy/difficulty.ts`
validates and applies them, `Simulation.newGame()` uses `createNewGameState()` with the shared
defaults (normal, $50k), and no UI offers the choice. Event pressure (`eventPressure`) has no
consumer outside the data and difficulty modules (`grep eventPressure src`). Rivals have
their own difficulty scaling in `src/sim/rivals/difficulty.ts` that is only reachable through the
unwired `runtime.ts` / `live.ts`. OpenTTD exposes difficulty in the game-start dialog
([Archive/Manual/Settings/Difficulty](https://wiki.openttd.org/en/Archive/Manual/Settings/Difficulty)).

### P9 — Rival fairness and planner source are still open (M, RIV-011 W2–W4)
Rival growth spends vehicle cash only (`fleet.ts`) and writes no ledger entry for stops, track,
docks or airports; rival debt pays no interest; `planner.ts` carries `DEFAULT_PLANE_TYPES` and
`DEFAULT_BOAT_TYPES` instead of the real 16 + 16 rosters. Once P1 wires the rival tick these become
player-visible fairness bugs, so RIV-013 and RIV-014 should merge before or with the live rival
tick.

### P10 — Pacing of the long game is unmeasured on the live loop (M, RIV-011 W5)
A 20-year game is about 4 hours at 1× (7300 days × 2 s). The 20-year soaks (`RIV-010`, `QA-004`)
call helper functions by hand and finish in about 5 s, so they prove helper consistency, not live
pacing or tick cost. Tycoon 3D has QA-003 (150 trucks, 5 years, real classes but no rivals) and
FLT-023 (mixed transport balance). There is no real 20-year `Simulation` run with rivals, a
player, contracts, cycles, awards and loans.

### P11 — No subsidies, and no rival contest for contracts (L, design choice)
OpenTTD subsidies give a bonus for being first to connect a cargo pair
([Manual/Subsidy](https://wiki.openttd.org/en/Manual/Subsidy)). Contracts already serve this role
in Tycoon 3D, and `market.ts` has rival contract bids (`competeForContract`, `resolveContractAward`).
A timed subsidy bonus is not needed for release; if wanted, it is a thin wrapper over the contract
data plus a "first to serve" flag. Mark as not planned.

### P12 — Inflation and share trading are not needed (L, out of scope)
Inflation ([Manual/Economy §Inflation](https://wiki.openttd.org/en/Manual/Economy)) and share
trading/takeovers ([Manual/Economy §Share trading](https://wiki.openttd.org/en/Manual/Economy))
add long-game complexity that does not fit a four-era browser game with a 2-second day. Do not copy
them; keep contracts, rival market share and the leaderboard as the competition layer.

### P13 — New-game path ignores scenario start data (L, follows P6)
`Simulation.newGame()` on `main.ts:100` and `:1551` starts the normal default world. `live.ts`
`startLiveScenario` sets start money, unlocks, map size, seed and rival list from the scenario and
difficulty; until `main.ts` calls it, scenario map sizes, seeds and starting cash cannot reach the
player. `resetViewForState` (`main.ts:1552`) is the natural single place to switch to a scenario
start.

## 6. Card-sized proposals

Each proposal fits a simple browser 3D interpretation: no share trading, no inflation, no scripted
AI opponents with their own plan editor. Sizes follow `docs/agents/ownership.md`. Coding cards are
marked **agent**; scope choices are marked **owner**.

| ID | Proposal | Lane / size | Write paths | Depends on | Acceptance checks |
|---|---|---|---|---|---|
| OTP-01 | Mount the live rival loop: scenario start, difficulty choice, daily `advanceRivalRuntime` from the tick, `RivalsPanel` in the HUD (P1, P6, P8, P13; RIV-012 wiring) | rivals+ui / L / agent | `src/sim/core/tick.ts` or `src/sim/rivals/liveTick.ts` (new), `src/main.ts`, `src/ui/panels/menu.ts`, `rivals.ts`, `src/app/**` (wiring), `index.html`, `src/style.css`, `tests/rivals/RIV-012.test.ts`, `tests/ui/` | none | New game dialog picks scenario (including sandbox free-play) and difficulty; a live `Simulation.tick` test shows rivals created with scaled cash, day advance charging running costs, expansion at the pace interval, market and scenario run refreshed; rivals and difficulty survive save/load; Rivals panel shows live standings; road edits and save files without rivals still load |
| OTP-02 | Rival fairness: charge rivals for stops, track, docks and airports through the ledger, and charge loan interest on rival debt (P9; RIV-013) | rivals / M / agent | `src/sim/rivals/fleet.ts`, `company.ts`, `planner.ts`, `tests/rivals/RIV-013.test.ts` | OTP-01 | Every rival buy, infra and loan has a ledger row in the shared categories; rival cash after growth equals ledger sum; interest accrues daily on rival loans; planner uses the real 16 ship and 16 plane rosters (RIV-014 can merge here) |
| OTP-03 | Loans live: borrow and repay buttons in the finance panel, daily interest from day rollover, difficulty loan limits applied at new game (P2, P8) | economy+ui / M / agent | `src/sim/core/tick.ts`, `src/ui/panels/financePanel.ts`, `src/main.ts`, `src/sim/economy/difficulty.ts`, `tests/economy/ECO-002.test.ts`, `tests/ui/` | OTP-01 (for difficulty start) | Player can borrow up to the level limit and repay from the finance panel; interest posts one `loan_interest` ledger row per day per loan, never twice; hard/easy limits apply from the chosen difficulty; debt equals the loan book after load |
| OTP-04 | Unlock milestones for the full roster: build `MILESTONE_VEHICLE_REGISTRY` from every data file or the live registry and add contract completion to `UnlockState.completedContracts` (P5, P3) | unlocks+data / S–M / agent | `src/sim/unlocks/milestones.ts`, `src/sim/fleet/liveTick.ts`, `tests/vehicles/VEH-009.test.ts`, `tests/fleet/` | none | The milestone registry covers all 77 types; a live delivery of every cargo class unlocks the matching truck, boat and plane types once; no type is unlocked twice; existing unlock tests stay green |
| OTP-05 | Contract market live: accept, progress from live deliveries, complete and fail on deadline, apply cash reward and contract unlock, add a Contracts panel (P3) | economy+ui / M–L / agent | `src/sim/economy/contracts.ts`, `src/sim/fleet/liveTick.ts`, `src/sim/cargo/runtime.ts`, `src/sim/save/v14.ts` or extra-field validation in `src/save.ts` as allowed, `src/ui/panels/` (new contracts panel), `src/main.ts`, `index.html`, `tests/economy/`, `tests/ui/` | OTP-04 | A live delivery counts toward the accepted contract; completed contract pays the reward with one ledger row and adds its ID to `completedContracts`; missed deadline fails it; panel lists available and active contracts with progress and deadline; save round-trip keeps active contracts |
| OTP-06 | Economic cycle in live payments and production; cycle indicator in the HUD (P4) | economy / S–M / agent | `src/sim/fleet/liveTick.ts`, `src/sim/cargo/runtime.ts`, `src/sim/core/tick.ts`, `src/ui/panels/topBar.ts` or new indicator, `tests/economy/ECO-008.test.ts`, `tests/sim/` | none | Delivery payment uses `cycleCargoPayment(day)`; industry output uses `cycleDemand(day)`; a demo exploit test proves no free-money loop appears in a boom; HUD shows phase and multiplier; cycle is deterministic from the day only |
| OTP-07 | Awards and rating live: evaluate awards on day rollover, pay the reward once with a news line, compute a monthly performance rating and league title (P7) | economy+ui / M / agent | `src/sim/core/tick.ts`, `src/sim/economy/awards.ts`, `src/sim/economy/rating.ts` (new; or in `reports.ts`), `src/ui/panels/` (awards list or finance tab), `src/main.ts`, `tests/economy/ECO-007.test.ts`, `tests/ui/` | OTP-01 (for leaderboard) | First delivery, ten deliveries, first route, three vehicles and $100k value each pay once and show one news line; rating (0–1000) and title recompute monthly from real company stats; a load never pays an award twice |
| OTP-08 | Scenario design pass: goals for company value, market share, contracts and "beat rival", difficulty-scaled rivals, deadlines that match the 2-second day, a true free-play sandbox (P6; RIV-016) | data+sim / M / agent | `src/data/scenarios/framework.ts`, `three.ts`, `five.ts`, `src/sim/scenarios/framework.ts`, `five.ts`, `live.ts`, `tests/rivals/RIV-006.test.ts`, `tests/scenarios/OFL-scenario-design.test.ts` (new) | OTP-01 | Scenario goals cover cash, value, deliveries, routes, contracts or rival rank; scenarios longer than 15 real minutes or with explicit fast-scenario pacing; sandbox has no win or loss; rival cash scales with difficulty inside scenarios; tests for win, loss and free-play |
| OTP-09 | Real 20-year live long-game soak with a player and rivals through `Simulation.tick` (P10; RIV-010 replacement) | qa / M / agent | `tests/rivals/RIV-010.test.ts` or new `tests/fleet/OTP-long-soak.test.ts`, `scripts/soak.ts` if absent | OTP-01, OTP-03, OTP-05 | 20 game years on a real map with rivals, player routes, loans, contracts and cycles: rivals profit, no company gets free money, tick p95 within budget, no deadlock, no teleport, save/load mid-run keeps rivals and contracts; report printed |
| OTP-10 | End-game score and milestone year (a 2050-style finish): a configurable end year or "retire" button that shows company value, rating, deliveries, awards and league placement (P7) | economy+ui / S–M / agent | `src/sim/economy/rating.ts` (new) or `reports.ts`, `src/ui/panels/` end-game panel, `src/main.ts`, `tests/economy/`, `tests/ui/` | OTP-07, OTP-01 | Reaching the end year or pressing Retire shows a read-only final score card with company value, rating, cargo moved, awards, league rank and a "keep playing" button; save/load keeps playing state unchanged |
| OTP-11 | Difficulty and scenario picker polish: menu section with difficulty cards (starting cash, loan limit, rival strength) and scenario cards (map, seed, goals, rivals, deadline) (P6, P8) | ui / S–M / agent | `src/ui/panels/menu.ts`, `src/ui/panels/mapPicker.ts`, `index.html`, `src/style.css`, `tests/ui/` | OTP-01, OTP-08 | Menu New Game opens a panel with difficulty and scenario choice showing concrete numbers from the data files; the choice reaches `startLiveScenario`; keyboard and screen-reader labels exist |
| OTP-12 | Rival and market share UI: mount `RivalsPanel`, feed it live leaderboard data, add market share by cargo and a rival list with cash, value and routes (P1, P7; RIV-018) | ui / M / agent | `src/ui/panels/rivals.ts`, `src/main.ts`, `src/sim/rivals/leaderboard.ts`, `src/ui/panels/fleetPanel.ts` or new panel, `tests/ui/`, `tests/rivals/` | OTP-01, OTP-02 | Panel shows every rival and the player ranked by value, profit, cargo and contracts with live numbers; market share view shows cargo by company and region; panel refreshes on day rollover, not every frame |
| OTP-13 | Rival planner uses the real boat and plane rosters (P9; RIV-014) | rivals / S / agent | `src/sim/rivals/planner.ts`, `tests/rivals/` | none | `DEFAULT_PLANE_TYPES` and `DEFAULT_BOAT_TYPES` removed; planner reads `ALL_TRANSPORT_REGISTRY` or the live registry; tests cover one real plane and one real boat lane |
| OTP-14 | Owner decision: long-game scope for Stage 4 — keep contracts + market share + leaderboard as the competition layer (no subsidies, shares or inflation), target game length per session and whether scenarios get a shorter day or a fast mode | owner / S / owner | `docs/GAME_DESIGN.md` §7–§8, `docs/ROADMAP.md` | none | Decision recorded with numbers (session length, day length per mode, scenario deadlines); P11/P12 closed as out of scope in the docs |

### 6.1 Suggested order

1. **Make the long game exist:** OTP-01 (live rival loop + start choice), OTP-02 (rival fairness), OTP-04
   (full-roster unlocks), OTP-13 (real boat/plane planners). These convert helper modules into a live game.
2. **Make it visible and felt:** OTP-03 (loans), OTP-05 (contracts), OTP-06 (cycles), OTP-07 (awards and
   rating), OTP-12 (leaderboard and market share).
3. **Make it paced and proven:** OTP-08 (scenario design), OTP-11 (picker polish), OTP-09 (20-year live
   soak), OTP-10 (end score), OTP-14 (owner scope).

### 6.2 What is not worth copying from OpenTTD

- Share trading, hostile takeovers and company buyouts. The leaderboard and market share give the
  comparison without a second financial system.
- Inflation and its two rates. A four-era game with fixed prices stays readable.
- 0–14 scripted AIs with their own planner UI. Two or three deterministic rivals that share the
  player's costs and rules are enough.
- Subsidies as a second contract system. Contracts already carry goal, deadline, reward and unlock.
- The 2050 fixed end year as a hard stop. A configurable end or Retire button fits a browser game.

## 7. Test evidence map

| Area | Existing tests | Gap |
|---|---|---|
| Rivals | `tests/rivals/RIV-001..012.test.ts`, `QA-004.test.ts` (12 files) | Full module rules, market, leaderboard, difficulty, catch-up and RIV-012 helper. No tick-level live test and no real long soak (soaks are helper loops) |
| Scenarios | `tests/rivals/RIV-006.test.ts`, `RIV-007.test.ts`, `RIV-008.test.ts`, `tests/rivals/RIV-012.test.ts`, `tests/save/RIV-012.test.ts` | Scenario setup, goals, win/loss and the live start helper tested; no test starts the live game from `main.ts` through `startLiveScenario` |
| Economy | `tests/economy/ECO-001..010.test.ts` | Ledger, loans, resale, reports, company value, contracts, awards, cycles, difficulty all unit tested; none has a live caller test |
| Unlocks | `tests/vehicles/VEH-001..018.test.ts`, `tests/data/vehicles/registry.test.ts`, `tests/vehicles/VEH-009.test.ts` | Rules and milestone counters covered; no test that every one of the 77 types is in `MILESTONE_VEHICLE_REGISTRY` |
| Save | `tests/sim/save.test.ts`, `tests/save/` | Unlock state, milestone counters and completed contracts round-trip; RIV-012 validate helper covered; no save test with a live game that has rivals |
| Unlock live delivery | `tests/fleet/`, `tests/sim/fleet/FLT-027.test.ts`, `tests/headless/` | Delivery milestones apply live (VEH-009, FND-034); no test that boat and plane milestones open their types |
| Soaks and pacing | `tests/fleet/QA-003.test.ts` (150 trucks, 5 years, real classes), `tests/fleet/FLT-023.test.ts` (mixed transport balance) | No rivals, contracts, cycles, loans or player pacing; no 20-year run through `Simulation` |
| UI | `tests/ui/` panels tests (finance, menu, order editor and others) | Finance and menu wired; rivals panel and contracts/awards panels have no live test |

## 8. Checks run

- No source files were changed by this card; only `docs/design/analysis-openttd-progression.md` is added.
- Facts were measured with read-only commands on the base tree: vehicle data counts (77 unique types,
  unlock gate split 7 / 65 / 5), `MILESTONE_VEHICLE_REGISTRY` coverage (42 of 77), `DEFAULT_AWARDS`
  (5), contracts (6), scenario definitions (8), difficulty profiles, and `grep` checks for live callers
  of rivals, scenarios, loans, contracts, cycles, awards and difficulty.
- Full `bun run check` for this card: see the submit note. At base `c650e5e` the last full run was
  typecheck PASS, build PASS, board verify PASS, tests 1868 pass / 2 fail (both pre-existing AUD-031
  mock-module leak cases in `tests/audio/`; `tests/audio/AUD-031.test.ts` alone passes 5/5). This
  docs-only card changes no test behaviour.

## 9. Bottom line

Tycoon 3D has the arithmetic of an OpenTTD long game — rivals with a planner, market share,
leaderboard, catch-up, contracts, cycles, awards, loans, difficulty, scenarios and unlock
milestones — but at this base almost all of it is helper code with no live caller. The player
starts a normal sandbox with no rivals, no loans, no contracts, no cycle effect, no awards, no
scenario choice and 35 of 77 vehicle types missing from the milestone registry. The first wave
(OTP-01, OTP-02, OTP-04, OTP-13) turns the rivals lane on for real; the second wave makes the
economy felt and visible; the third settles pacing and proves it with a real 20-year run.
