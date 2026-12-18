# Stage 2 Gate Report — Living Network (QA-014)

Date: 2026-12-18
Gate owner: worker-systems (Agent 2 Systems)
Automated status: **PASS**
Human playtest status: **PENDING — gate is not marked passed until the user plays and records the 2-hour playtest** (see `docs/PLAYTEST.md` §6).
Passenger-van decision status: **PENDING — needs an explicit user decision at this gate** (see "Passenger-van decision" below).

## Scope

Stage 2 makes the world alive and the network readable at 50–100 trucks:

- towns, growth, demand, mail, local rating and town stops (`TWN-001`, `TWN-003` to `TWN-006`)
- 12+ cargo types, 18+ industries, recipes, by-products, industry events and placement (`CRG-002` to `CRG-004`, `CRG-006`, `CRG-013`)
- bridges, tunnels, one-way roads, multi-bay stops, queues, build tools, congestion and traffic soak (`RD-003` to `RD-005`, `RD-008`, `RD-009`, `RD-012`, `RD-013`, `RD-015`)
- 20+ vehicles across 6 classes and 4 eras, refit, liveries and unlock checks (`VEH-006`, `VEH-007`, `VEH-009`, `VEH-010`)
- truck models, industry/town visual states and bridge/tunnel meshes (`VIS-002`, `VIS-006`, `VIS-007`, `VIS-012`)
- route templates and auto-replace (`FLT-006`, `FLT-009`)
- 256×256 maps, three generators, rivers/forests, fair starts, terraforming and town placement (`WLD-002`, `WLD-003`, `WLD-005`, `WLD-007` to `WLD-009`)
- reports/graphs data, build tools, finance panel, minimap/map modes and tutorial (`ECO-005`, `UI-002`, `UI-007`, `UI-008`, `UI-011`)
- positional audio mix and cargo/pickup/delivery layers (`AUD-004`, `AUD-005`)
- scenario framework and three scenarios (`RIV-006`, `RIV-007`)
- fleet/route soak tests (`QA-003`)
- rail freight: rail graph, bridges, tunnels and crossings, stations, platforms and depots, consists, locomotives and wagons, rail build tools and train depot (`RD-016` to `RD-018`, `VEH-015`, `VEH-016`, `VIS-021`, `UI-016`)
- multimodal hubs and transfer orders (`FLT-021`)
- rail, water and air save persistence (`RD-021` save v11, `RD-022` save v12, `RD-023` save v13)
- mixed fleet, bulk actions and saved views (`FLT-022`, `FLT-023`, save v14)

Current save version at this gate: **v14** (FLT-022), with v5 to v13 migrations loading. All Stage 2 cards listed in the scope above are accepted at report time, except the rail model card `VIS-021`, which was still in progress when this report was written (`RD-016`, `RD-017`, `RD-018`, `VEH-015`, `VEH-016`, `UI-016`, `FLT-021`, `RD-021` are accepted).

## Automated evidence

### Full check

Command: `bun run check`

Result: typecheck **PASS**, build **PASS**, board verify **PASS**, tests **1595 pass, 0 fail, 2251354 expect() calls, 228 files** (110.8 s). No test failed in the latest full run on main.

### 150 trucks on 5 routes — 5-year soak (QA-003)

Command: `bun test tests/fleet/QA-003.test.ts`

Result: **PASS**. Soak report: 150 trucks, 5 routes, 36500 ticks (5 game years); tick p50 0.2440 ms, tick p95 0.6580 ms, tick max 5.5363 ms; frame target 16.67 ms (60 fps): PASS. No stuck trucks; ledger reconciled.

### 132 vehicles of all four modes — 10-year soak (FLT-013)

Command: `bun test tests/fleet/FLT-013.test.ts`

Result: **PASS**. Soak report: 132 vehicles (120 trucks, 4 trains, 4 planes, 4 boats), 7 routes, 2 groups, 10 game years (73000 ticks); tick p50 0.1754 ms, tick p95 0.4497 ms, tick max 8.6459 ms; per-mode p95: truck 0.4335 ms, train 0.0030 ms, plane 0.0031 ms, boat 0.0028 ms; heap end 65.6 MB, peak 63.5 MB; frame target 16.67 ms (60 fps): PASS.

### Mixed fleet soak with rail line and transfer hub, 128 and 256 maps (FLT-023)

Command: `bun test tests/fleet/FLT-023.test.ts`

Result: **PASS** (4 tests).

- 128×128 map: 120 vehicles (80 trucks, 14 trains, 13 planes, 13 boats), 10 game years (73000 ticks) with hub transfers, ledger and save round-trip; tick p50 0.0237 ms, tick p95 0.0665 ms, tick max 7.6112 ms; heap peak 34.6 MB. loaded 304800, transferred 304000, hub-loaded 303662, sold 303116, hub store 338, cargo in transit 1346, sales 11509, transfers 30400.
- 256×256 map: 120 mixed vehicles, 10 game years with hub transfers, ledger and save round-trip; tick p50 0.0237 ms, tick p95 0.0592 ms, tick max 6.0750 ms; heap peak 39.3 MB; same balanced cargo flow (no cargo lost, no double payment).
- 300 mixed vehicles stay under the 4 ms tick p95 budget with memory reported.
- Balance report: 78 vehicle types (24 trucks, 16 locos, 6 wagons, 16 planes, 16 boats); every class/era payback within 5–15 min or reported, no dominant type; mode winners per era; failures 0.

### 150 trucks on 256×256 map — frame budget check

Ad-hoc headless measurement on `createNewGameWithMapSize(256, 7)`: one legacy truck plus 149 fleet trucks on the live mirror route (150 vehicles, 1 route), 5 warm-up ticks, then 300 ticks timed.

Result: tick p50 **0.0168 ms**, tick p95 **0.4032 ms**, tick max **2.8984 ms**, mean 0.0887 ms. The simulation runs 10 ticks per second (100 ms per tick). At 0.40 ms p95 the sim tick is far below the 16.67 ms frame budget for 60 fps, and below the 4 ms tick p95 budget.

### Performance harness — 50, 150 and 300 trucks

Command: `bun scripts/perf.ts`

| Trucks | Sim tick p50 | Sim tick p95 | Render p50 | Render p95 | Budget (sim p95 ≤ 4 ms) |
|---|---|---|---|---|---|
| 50 | 0.0167 ms | 0.0450 ms | 0.1106 ms | 0.1741 ms | - |
| 150 | 0.0143 ms | 0.0246 ms | 0.1943 ms | 0.2824 ms | - |
| 300 | 0.0096 ms | 0.0164 ms | 0.3526 ms | 0.4193 ms | PASS |

Note: render timing covers `Renderer.sync` plus draw dispatch with a stub WebGL context (no GPU). The live GPU frame rate stays a human check in the playtest below.

### Three scenarios work (RIV-006, RIV-007)

Command: `bun test tests/rivals/RIV-006.test.ts tests/rivals/RIV-007.test.ts`

Result: **10 pass, 0 fail, 421 expect() calls, 2 files**. Covered:

- Scenario definitions validate money, map, seed, goals, rivals and unlocks; setup is deterministic and save-safe (JSON save, load and rivals round-trip).
- Three distinct scenarios exist with valid definitions and starts; each start state matches its definition and starts running.
- Every scenario is completable and wins when all goals are met; every scenario has a clear deadline and loses when time runs out first.

### Deterministic soak

Command: `bun test tests/sim/QA-001.test.ts tests/sim/QA-002.test.ts` (also covered by the full check)

Result: **PASS** (part of the 1595-test full run). Fixed seeds lock heights, industries, towns and starting money; the same seed generates exactly the same world twice; all golden seeds use the shared starting money and map size; the headless runner reproduces a fixed 5-year summary. The FLT-013 and FLT-023 soaks are seeded and repeated deterministically, with ledger reconciliation and save round-trips.

### Stage 2 feature tests

Command: `bun test tests/towns tests/cargo tests/sim/roads tests/sim/rail tests/render/VIS-002.test.ts tests/render/VIS-006.test.ts tests/render/VIS-007.test.ts tests/render/VIS-012.test.ts tests/ui/UI-002.test.ts tests/ui/UI-007.test.ts tests/ui/UI-008.test.ts tests/ui/UI-011.test.ts tests/audio/AUD-004.test.ts tests/audio/AUD-005.test.ts`

Result: **374 pass, 0 fail, 101588 expect() calls, 60 files**.

Command: `bun test tests/sim/fleet/transfer.test.ts tests/sim/rail tests/sim/roads/trafficSoak.test.ts`

Result: **27 pass, 0 fail, 1020 expect() calls, 6 files**. Covers hub derivation from stops within 4 tiles, transfer orders that unload into the hub store without payment, hub-first load and full orders, rival lockout from company hub cargo, single payment on final sale across legs, hub decay, and a 50-truck 5-year multi-junction traffic soak without deadlock.

### Balance harness — all chains profitable

Command: `bun scripts/balance.ts`

Result: **PASS** (exit 0), `Mode coverage: truck, train, plane, boat`, `Failures: none`.

- 5-year industry chains: food, dairy, timber, manufacturing, goods, fuel, medicine and mail all PASS with positive yearly cash trails (same figures as Stage 1; lowest 5-year chain profit +$19,760 dairy, highest +$360,193 timber).
- Mode lane targets for truck, train, plane and boat all PASS; mode winners are reported per era from the 78-type vehicle balance report (VEH-008).

### Rail line and transfer hub (FLT-015 amendment)

Accepted at report time: `RD-016` rail graph, bridges, tunnels and crossings; `RD-017` rail stations, platforms and depots; `RD-018` consist rules; `VEH-015` locomotives and `VEH-016` wagon types (consist builder); `UI-016` rail build tools and train depot; `FLT-021` transfer orders and hubs.

Evidence:

- Rail data and actions: `tests/sim/rail` graph, path, stations and bridges tests pass.
- Consist and train purchase rules are covered by the `VEH-015` / `VEH-016` tests (part of the full check).
- Transfer hub: `tests/sim/fleet/transfer.test.ts` `transfer order unloads matching cargo into the hub store without payment` and `final sell pays once using total trip time across legs and hub storage` pass.
- Mixed fleet with rail line and hub transfers over 10 game years on 128×128 and 256×256: `tests/fleet/FLT-023.test.ts` passes (see above), with `trains 14`, `transfers 30400`, `hub-loaded 303662`, `sales 11509` on the 128 map and identical balanced counts on the 256 map.
- Profitable long-haul rail: the balance report and lane targets cover rail payback and long-haul routes; the rail lane winner varies by era and no type dominates.
- Not accepted at report time: `VIS-021` rail track, station, depot and train models (worker-audio active claim). The gate stays pending this rail visual card plus the human playtest.

## Passenger-van decision

Status: **PENDING — explicit user decision required.**

`docs/GAME_DESIGN.md` and `docs/design/fleet.md` park passenger transport of any kind (passenger vans, trains, planes and boats and passenger stops) until an explicit decision at the Stage 2 gate. No user decision on passenger transport is recorded in the repo at report time.

What is verified now: the game ships trucks, trains, planes and boats for freight and mail only. No passenger vehicles, passenger stops, passenger demand or passenger payment code exists, so adding passenger vans later is a new feature branch, not a switch.

Recommendation (for the user to accept or reject): **defer passenger vans past Stage 4**. The Stage 2–4 roadmap is already full with freight chains, rail, sea and air, rivals and release polish. Passenger vans would need new vehicle types, stop kinds, demand and payment rules, UI cards, audio and save fields (a new save version). That is a large scope increase with its own balance work.

Decision record (fill in when the user decides):

- [ ] Defer passenger vans past Stage 4 (recommended).
- [ ] Add passenger vans as a post-Stage 4 feature card set.
- [ ] Add passenger vans to the current roadmap now (state which stage and who owns the new cards).

Signed / date: _to be filled by the user._

## Playtest notes (human, 2 hours)

Source script: `docs/PLAYTEST.md` §6 "Stage 2 playtest — Living Network". The agent can prove that the network runs, soaks, pays, unlocks and plays the three scenarios in headless tests. It cannot prove fun, live GPU frame rate or audio feel. These boxes stay open until the user plays and records the result.

- [ ] Start on a 256×256 map. Check map generation and seed.
- [ ] Build 5+ routes and 50–100 trucks. Use groups, templates and auto-replace.
- [ ] Serve towns with food, goods, fuel and mail. Watch town growth, demand and local rating.
- [ ] Use at least one bridge, one tunnel, one one-way road and one multi-bay terminal.
- [ ] Try terraforming. Confirm ghost costs and grade limits are clear.
- [ ] Move 12+ cargo types through 18+ industries. Check recipes, by-products and industry events.
- [ ] Open the minimap, map modes, finance graphs and network stats.
- [ ] Play the tutorial and one of the three scenarios.
- [ ] Build rail track, a station and a depot, buy a consist and run a profitable long-haul rail line.
- [ ] Move cargo through a truck-to-rail transfer hub without double payment.
- [ ] Run 150 trucks on 256×256 and check the 60 fps target.
- [ ] Check music, positional audio and cargo/pickup/delivery layers.

Targets to record from the playtest:

- 2-hour playtest: 50–100 trucks on 5+ routes.
- 150 trucks on 256×256: 60 fps target held (live GPU frame rate).
- 3 scenarios played and finishable.
- Rail line profitable; transfer hub moves cargo without double payment.

Gate questions to answer in the playtest:

1. Did the network feel alive, or did it feel like more of the same?
2. Could you find and fix a bottleneck quickly?
3. Did towns, mail and contracts give you a reason to expand?
4. Do you want passenger vans? (Explicit decision required; record it above.)

Playtest findings (P0/P1/P2/P3) and direct quotes: _to be filled in after the human playtest._

## Gate decision

- Automated checks: **PASS** (typecheck, build, board verify, 1595/1595 tests on 228 files; balance harness all chains PASS; 150-truck 5-year and 132-vehicle 10-year and 120-vehicle mixed 10-year soaks on 128 and 256 maps PASS; 150 trucks on 256×256 sim tick p95 0.40 ms, far below the 4 ms tick budget; three scenarios validated, start, win and lose; deterministic seed and headless tests PASS; transfer hub and rail line evidence PASS).
- Rail visual card `VIS-021`: **PENDING** (still in progress at report time).
- Human playtest: **PENDING** (2 hours, 50–100 trucks on 5+ routes, 3 scenarios, 150 trucks on 256×256 60 fps watch, rail line and transfer hub check).
- Passenger-van decision: **PENDING** (explicit user decision required; recommendation: defer past Stage 4).
- Gate result: **NOT YET PASSED**. Mark passed only after the user completes the Stage 2 playtest, records the passenger-van decision, and `VIS-021` is accepted with no P0/P1 findings open.
