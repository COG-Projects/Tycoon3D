# Stage 3 Gate Report — Rivals and Long Game (QA-015)

Date: 2026-12-18
Gate owner: worker-systems (Agent 2 Systems)
Automated status: **PASS**
Human playtest status: **PENDING — gate is not marked passed until the user records the 2–3 hour playtest** (see `docs/PLAYTEST.md` §7).

## Scope

Stage 3 gives the player a living economy and rivals to beat fairly:

- AI companies and the same-rules economy, AI network planner, fleet growth and replacement, market share and contracts, leaderboard (`RIV-001` to `RIV-005`)
- five scenarios plus sandbox, rival difficulty and catch-up rules, 20-year AI soak and fairness (`RIV-006` to `RIV-010`)
- contracts, company value, awards and milestones, economic cycles, difficulty (`ECO-003`, `ECO-006` to `ECO-009`)
- town news and events (`TWN-007`)
- conditional orders (`FLT-011`), depot service and reliability (`FLT-010`), 100+ vehicle fleet soak (`FLT-013`)
- late-era electric and heavy trucks and catalog checks (`VEH-011`)
- road surfaces and maintenance/upgrade costs (`RD-006`, `RD-014`)
- company liveries and depot/terminal visuals (`VIS-003`, `VIS-013`)
- unlock, contract and award cues (`AUD-006`)
- water freight: water depth and docks, boatyards, water pathfinding, 16 ships, models, dock tools and ship dealership (`RD-019`, `VEH-017`, `VIS-022`, `UI-017`), saved in `RD-022` (save v12)
- air freight: airports and flight paths, 16 aircraft, models, airport tools and aircraft dealership (`RD-020`, `VEH-018`, `VIS-023`, `UI-018`), saved in `RD-023` (save v13)
- mixed-fleet hubs, transfer orders and scale: `FLT-021`, `FLT-022`, `FLT-023`, `AUD-015`

Current save version at this gate: **v14** (FLT-022), with v5 to v13 migrations loading. All Stage 3 gate dependencies are accepted at report time (`RIV-006` to `RIV-010`, `QA-004`, `ECO-003`, `ECO-006` to `ECO-009`, `TWN-007`, `FLT-010`, `FLT-011`, `FLT-013`, `VEH-011`, `RD-006`, `RD-014`, `VIS-003`, `VIS-013`, `AUD-006`), plus the added water, air and mixed-fleet cards.

## Automated evidence

### Full check

Command: `bun run check`

Result: typecheck **PASS**, build **PASS**, board verify **PASS**, tests **1687 pass, 0 fail, 2262182 expect() calls, 240 files** (127.0 s). Full check exit 0.

### 20-year AI soak and fairness (QA-004)

Command: `bun test tests/rivals/QA-004.test.ts`

Result: **3 pass, 0 fail**. Report (`day 7300`, 20 years, 3 AI companies):

| Rival | Cash | Debt | Revenue | Costs (purchase / running) | Profit | Deliveries | Cargo | Routes | Vehicles |
|---|---|---|---|---|---|---|---|---|---|
| North Haulage | $3,683,270 | $0 | $3,685,890 | $52,620 ($9,000 / $43,620) | $3,633,270 | 10905 | 87240 units | 3 | 3 |
| Valley Freight | $3,708,270 | $0 | $3,685,890 | $52,620 ($9,000 / $43,620) | $3,633,270 | 10905 | 87240 units | 3 | 3 |
| Peak Logistics | $3,670,770 | $0 | $3,685,890 | $52,620 ($9,000 / $43,620) | $3,633,270 | 10905 | 87240 units | 3 | 3 |

Market share: `grain/nw` split 33.33% each. No crashes, deadlocks, hidden bonuses or runaway money. Rivals pay the same purchase, resale, running and delivery rules as the player; the audit fails on an unfair cash bonus, purchase discount, running discount or delivery bonus.

### 20-year AI soak across all four modes (RIV-010)

Command: `bun test tests/rivals/RIV-010.test.ts`

Result: **2 pass, 0 fail**. Report (`day 7300`, 20 years, 3 completed contracts, 2 failed, 0 active):

| Company | Mode | Value | Profit | Cargo | Contracts |
|---|---|---|---|---|---|
| Tycoon Transport (player) | truck | $1,225,300 | $1,172,300 | 29200 units | 0 |
| North Haulage (rival) | truck | $1,225,300 | $1,172,300 | 29200 units | 0 |
| Rail Runner (rival) | train | $2,601,339 | $2,541,139 | 48660 units | 2 |
| Tidewater Freight (rival) | boat | $4,270,900 | $4,211,900 | 36500 units | 1 |
| Skyline Air Cargo (rival) | plane | $2,602,600 | $2,540,600 | 18250 units | 0 |

Year-20 values: #1 Tidewater Freight $4,270,900; #2 Skyline Air Cargo $2,602,600; #3 Rail Runner $2,601,339; #4 Tycoon Transport and North Haulage $1,225,300 each. The truck rival ends exactly level with the player-owned truck at the same rules and costs. Rivals pay the same purchase, running and delivery costs as the player for all four modes; no crashes, deadlocks or runaway money.

### Rival systems, fairness and catch-up (RIV-001 to RIV-005, RIV-009)

Result: **PASS** (part of the 106-test rivals and economy run).

- `RIV-001`: rival companies start with player cash; routes use the shared route/order rules and IDs from `nextId`; AI vehicle buy/sell uses the same costs and checks as the player fleet; AI ledger matches the player across buy, delivery, loan, running cost and sell; train and multi-unit running costs follow the same per-unit rule; spoiled cargo pays zero; loans and debt follow the same rules with no hidden grants; state saves, loads and validates.
- `RIV-002`: AI planner finds industry-to-industry lanes on the road graph, chooses the more profitable compatible cargo lane to a town, respects cash, budget, reserve and route caps, skips disconnected lanes and respects grade limits.
- `RIV-003`: growth plans a lane, adds a route and buys an assigned vehicle with rival actions; replacement sells the worn truck and buys a new one on the same route with balanced books; loss response sells the losing truck and keeps the profitable one; stuck recovery reassigns, replaces or sells; all four transport kinds buy, assign, replace and sell with the same actions.
- `RIV-004`: market share updates from delivered cargo by cargo and region; rivals compete for contracts and the best bid wins; completion blocks the contract and a failed award can be retried; save and load round-trip preserves deliveries, awards and view.
- `RIV-005`: leaderboards rank companies by value, profit, cargo and contracts.
- `RIV-009`: difficulty profiles easy/normal/hard match ECO-009 and change rival starting capital and expansion pace, not rules or costs; catch-up gap and bonus scale from the threshold to the cap, help trailing companies only and never help a leader.

### Economy, contracts, awards, cycles and difficulty (ECO-003, ECO-006 to ECO-009)

Result: **PASS**. Company value sums cash, resale, infrastructure and contracts then subtracts debt and is deterministic. Contract definitions cover cargo, rail units and sea deliveries; accepting and tracking cargo works; completion pays the reward once and unlocks the contract and vehicle type; expiry fails active contracts cleanly and failed contracts can be retried; contracts save, parse and normalize. Awards trigger from company stats, emit once per new award and round-trip saves. Economic cycles move through boom, normal and downturn deterministically and apply demand and price multipliers to cargo economics. Difficulty profiles change cash, loan limits, rival strength and event pressure, never rules, costs or vehicle stats, apply loan limits while keeping the shared interest rate, and round-trip saves.

### Scenarios and sandbox (RIV-006, RIV-007, RIV-008)

Result: **PASS**. Scenario framework tracks goals, win, loss by deadline and keeps the first finished result; scenario runs are save-safe across JSON saves, `loadGame` and rivals. `RIV-007` covers three distinct scenarios (legacy sample) with matching start states, completable wins and deadline losses. `RIV-008` covers five scenarios plus sandbox: all distinct and valid, each starts with the expected state, each is completable and wins when all goals are met, deadline scenarios lose when time runs out first, and sandbox has no deadline and stays selectable. Scenario modules are plain TypeScript with no Three.js or unseeded random.

### Town news and events (TWN-007)

Command: `bun test tests/towns/TWN-007.test.ts`

Result: **6 pass, 0 fail**. Town growth, shortages and rating changes emit news items; event creation deduplicates repeated keys and validates drafts; news is deterministic and keeps IDs and snapshots across save and load; town news state validates and resets cleanly; the news feed and UI panel are readable; modules are plain TypeScript and data-driven.

### 100+ truck player: long-game systems and soaks

- `QA-003`: 150 trucks on 5 routes, 5 game years (36500 ticks), no stuck trucks, ledger reconciled; tick p50 0.2440 ms, tick p95 0.6580 ms, tick max 5.5363 ms; 60 fps frame target PASS (Stage 2 gate run on the same fleet code).
- `FLT-013`: 132 vehicles (120 trucks, 4 trains, 4 planes, 4 boats), 7 routes, 2 groups, 10 game years (73000 ticks), ledger reconciled; tick p95 0.4497 ms, tick max 8.6459 ms; heap peak 63.5 MB; 60 fps frame target PASS.
- `FLT-010`: depot service and reliability — wear, condition, breakdown and delay checks, service quotes and costs, breakdown alerts; covered by the full check.
- `FLT-011`: conditional orders — order rules and conditions for loading, skipping and waiting; covered by the full check.
- `VEH-011`: late-era electric and heavy trucks and catalog checks; covered by the full check.
- `RD-006`, `RD-014`: road surfaces, speed limits, surface-aware path costs, maintenance and upgrade costs; covered by the full check and the focused run below.
- `VIS-003`, `VIS-013`: company liveries, depot and terminal visuals; covered by the full check.
- `AUD-006`: unlock, contract and award reward cues; covered by the full check.

How the 100+ truck player competes, loses and recovers under the same rules:

- Rivals and the player use the same purchase, resale, running, delivery and loan rules; the fairness audit fails on any hidden bonus or discount (QA-004, RIV-001, RIV-010).
- Loss response and recovery exist for both sides: the AI sells losing routes and vehicles, replaces worn units and reassigns stuck vehicles (RIV-003); catch-up help reaches trailing companies and never helps a leader (RIV-009); loans and difficulty loan limits allow a cash-poor company to recover, with shared interest rates (ECO-002, ECO-009); company value and leaderboard track the standings (ECO-003, RIV-005).
- Live play check of "compete, lose and recover" over 2–3 hours stays in the human playtest below.

### Fleet design amendment (FLT-015): boats, planes and mixed-fleet play

Accepted at report time: `RD-019` water depth, docks and water pathfinding; `VEH-017` 16 ships; `VIS-022` ship/dock models; `UI-017` dock build tools and ship dealership; `RD-020` airports and flight paths; `VEH-018` 16 aircraft; `VIS-023` airport, hangar and aircraft models with flight animation; `UI-018` airport build tools, hangar and aircraft dealership; `FLT-021` transfer orders and hubs; `FLT-022` mixed fleet, bulk actions and saved views; `FLT-023` mixed fleet soak and balance; `AUD-015` train, ship and aircraft voices. Saves: `RD-022` water (v12), `RD-023` air (v13), `FLT-022` (v14).

Evidence:

- `tests/fleet/FLT-023.test.ts`: 120 mixed vehicles (80 trucks, 14 trains, 13 planes, 13 boats) run 10 game years with hub transfers, ledger and save round-trip on both 128×128 and 256×256 maps; tick p95 0.0665 ms (128) and 0.0592 ms (256), heap peak 39.3 MB (256); cargo flow balances (loaded 304800, transferred 304000, hub-loaded 303662, sold 303116, hub store 338, in transit 1346, sales 11509, transfers 30400). 300 mixed vehicles stay under the 4 ms tick p95 budget. Balance report: 78 vehicle types (24 trucks, 16 locos, 6 wagons, 16 planes, 16 boats), no dominant type, failures 0.
- `FLT-013`: 132 vehicles of all four modes over 10 game years, ledger reconciled, all four mode p95s under 0.45 ms.
- `scripts/balance.ts`: mode coverage truck, train, plane, boat; all chains and lane targets PASS; failures none (Stage 2 gate run on the same balance code).
- Ship and aircraft dealerships and build tools (UI-017, UI-018) call the real fleet buy, refit and service actions at boatyards and hangars; UI-018 focused tests cover airport ghost footprint, flat-land check and cost plus aircraft range, speed, capacity and minimum airport; UI-017 tests are part of the full check.
- `FLT-021` hubs and `tests/sim/fleet/transfer.test.ts`: transfer orders unload into the hub store without payment, hub-first load, single payment on final sale across legs, hub decay and rival lockout pass.

### Focused Stage 3 test runs

- Command: `bun test tests/rivals tests/economy/ECO-003.test.ts tests/economy/ECO-006.test.ts tests/economy/ECO-007.test.ts tests/economy/ECO-008.test.ts tests/economy/ECO-009.test.ts tests/towns/TWN-007.test.ts` → **106 pass, 0 fail, 732483 expect() calls, 17 files** (2.50 s).
- Command: `bun test tests/fleet/FLT-010.test.ts tests/fleet/FLT-011.test.ts tests/fleet/FLT-013.test.ts tests/vehicles/VEH-011.test.ts tests/sim/roads/surfaces.test.ts tests/render/VIS-003.test.ts tests/render/VIS-013.test.ts tests/audio/AUD-006.test.ts` → **34 pass, 0 fail, 2831 expect() calls** (18.79 s).

## Playtest notes (human, 2–3 hours)

Source script: `docs/PLAYTEST.md` §7 "Stage 3 playtest — Rivals and Long Game". The agent proves the systems, soaks, fairness audits, contracts, cycles, awards and scenarios in headless tests. It cannot prove that rivals feel fair, that losing feels recoverable, or that the long game stays interesting. These boxes stay open until the user plays and records the result.

- [ ] Start a scenario with rivals. Check the leaderboard and company comparison.
- [ ] Compete for at least two contracts. Watch market share change.
- [ ] Let the game run through an economic cycle. Check demand, prices and awards.
- [ ] Build to 100+ trucks. Try to beat a rival, lose ground, and recover.
- [ ] Try a late-era electric or heavy truck.
- [ ] Use conditional orders and depot service.
- [ ] Try sandbox and at least one other scenario.
- [ ] Run the 20-year AI soak and inspect rival profits and costs.
- [ ] Run a boat line, a plane line and a mixed truck-to-train or truck-to-plane hub, and check that each mode pays fairly against the others.

Targets to record from the playtest:

- 20-year AI soak: rivals profit with the same rules and costs, no crashes, deadlocks or runaway money.
- 100+ truck player can compete, lose and recover in a 2–3 hour session.
- Rivals feel fair (no cheating); losing feels recoverable.
- Contracts and awards give clear goals; the long game stays interesting after 2 hours.
- Boats, planes and mixed-fleet play feel useful and balanced against trucks and trains.

Playtest findings (P0/P1/P2/P3) and direct quotes: _to be filled in after the human playtest._

## Gate decision

- Automated checks: **PASS** (typecheck, build, board verify, 1687/1687 tests on 240 files; QA-004 20-year AI soak passes with equal-rules audit; RIV-010 20-year four-mode soak passes with rivals level with the player-owned truck at the same rules and costs; RIV-001 to RIV-005 and RIV-009 fairness, planner, fleet growth/loss response, market share, leaderboard, difficulty and catch-up pass; ECO-003 and ECO-006 to ECO-009 pass; RIV-006 to RIV-008 scenarios and sandbox pass; TWN-007 news passes; 150-truck and 132-vehicle 10-year soaks pass; FLT-023 mixed 120-vehicle 10-year soak with boats, planes, trains and hubs passes on 128 and 256 maps; FLT-015 amendment cards for boats, planes and mixed fleets are accepted).
- Human playtest: **PENDING** (2–3 hours per PLAYTEST §7, including 100+ truck compete/lose/recover, rival fairness, contracts/awards, long-game interest, boats/planes/mixed fleets).
- Gate result: **NOT YET PASSED**. Mark passed only after the user completes the Stage 3 playtest with no P0/P1 findings open.
