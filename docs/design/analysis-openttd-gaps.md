# QA-044 — OpenTTD comparison synthesis: prioritized gap plan

Status: analysis only. No source, test, data or config files changed. This card writes only `docs/design/analysis-openttd-gaps.md`.

## 1. Sources

Eight OpenTTD comparison reports are on `main`:

| Card | Report | Focus |
| --- | --- | --- |
| QA-040 | `docs/design/analysis-openttd-economy.md` | economy, industries, cargo chains |
| QA-041 | `docs/design/analysis-openttd-fleet.md` | vehicles, routes, fleet operations |
| QA-042 | `docs/design/analysis-openttd-ui.md` | construction tools, UI, controls |
| QA-043 | `docs/design/analysis-openttd-progression.md` | progression, rivals, scenarios, pacing |
| QA-045 | `docs/design/analysis-openttd-signalling.md` | rail signalling, network capacity, station throughput |
| QA-046 | `docs/design/analysis-openttd-towns.md` | towns, passengers, mail, world growth |
| QA-047 | `docs/design/analysis-openttd-economy-reference.md` | OpenTTD economy numbers and balance reference |
| QA-048 | `docs/design/analysis-openttd-platform.md` | platform scope: multiplayer, modding, AI scripts |

Earlier analyses matched below: `analysis-fleet.md` (FLT-028), `analysis-cargo-economy.md` (CRG-024), `analysis-ui-ux.md` (UI-036), `analysis-rivals-scenarios.md` (RIV-011), `analysis-networks.md` (RD-025), `analysis-save.md` (FND-032), `analysis-bug-hunt.md` (QA-030), `analysis-performance.md` (QA-026), `analysis-player-experience.md` (QA-029), `analysis-test-coverage.md` (QA-027), `analysis-release-readiness.md` (QA-028).

## 2. Summary

Tycoon 3D does not lack OpenTTD-like systems. Most of them are built, tested and accepted, but a large share has no live caller, no live UI or no live rule effect. The biggest gaps are wiring gaps, then correctness gaps, then a smaller set of new rules that make a browser-3D game feel like OpenTTD.

Top findings, in priority order:

1. **The economy is decorative in live play.** Recipes are not the live production source (QA-040 G1), town demand and growth never run in the live tick (QA-046 G1), town deliveries never come from live vehicles (QA-046 G2), contracts and economic cycles never touch a payment (QA-043 P3/P4), loans and interest are not live (QA-043 P2), and station rating never changes supply (QA-045 G9).
2. **The long game does not exist yet.** Rivals are wired by RIV-012/RIV-013, but the rival loop does not advance from the live tick (QA-043 P1, RIV-011 W1), the scenario picker and live scenario run are missing (QA-043 P6, RIV-011 W6/W7), difficulty is data on a shelf (QA-043 P8), awards, rating and an end score are absent (QA-043 P7), and milestone unlocks cover only 42 of 77 types (QA-043 P5).
3. **Live fleet safety has real bugs.** Breakdown and pause conflict and a broken-down vehicle keeps moving (QA-041 G7, FLT-028 F5–F7), trains ignore block occupancy (QA-045 G2, FLT-028 F11), live trucks ignore road features (QA-041 G2, FLT-028 F13), bay queues and loading time are not live (QA-045 G6/G7), and rail station entry math is wrong (QA-045 G5).
4. **Many finished UI panels are dead ends.** Finance/loans, minimap/map modes, landscaping and road ramp/bridge/tunnel modes exist and are tested but cannot be reached in the live HUD (QA-042 G2–G5, UI-036 W1/W2), key badges and help text disagree with live keys (QA-042 G11, UI-036 W3), and town news, fleet alerts and the rivals panel are not mounted (QA-042 G12, QA-048 P2).
5. **Order and station rules are simpler than they look.** No depot order, no conditional-order authoring UI, no `noUnload`/`skipAlways`, no live bay queue, fixed 4-tick dwell (QA-041 G3/G4/G11, QA-045 G6/G7).
6. **The balance harness is not honest yet.** Harness costs do not match live build costs, road upkeep is not charged, running cost share is 2.0–2.6x OpenTTD, perishables decay too fast and lateness is too soft (QA-047 scorecard rows 2–13).
7. **A few small defects are cheap to fix.** Duplicate `e_tanker` id (77 unique types in 78 entries), contract-only types open by year with no contract, and `noUnload`/`skipAlways` gaps (QA-047 §7 proposals 3 and 12).
8. **Some OpenTTD features should stay out.** Multiplayer, NewGRF/content packs, scripted AIs, a full signal-chain builder, realistic acceleration, inflation, share trading and a second subsidy system (QA-041 §6.2, QA-043 §6.2, QA-045 design rule, QA-048 §5).

## 3. Ranked gap register

Rank = value for a modern browser 3D interpretation of OpenTTD, not effort. Bucket: **W** = wire now (module exists, not live), **F** = finish (partly live, correctness or rule depth), **N** = new feature worth adding, **X** = do not copy.

| Rank | Gap | OpenTTD idea | Reports and evidence | Existing analysis / board state | Bucket |
| --- | --- | --- | --- | --- | --- |
| 1 | Recipes are not the live production source; legacy fill path hides chains | One production model per industry, multi-input recipes and by-products | QA-040 G1/G3; `src/sim/core/tick.ts`, `src/sim/cargo/runtime.ts` | CRG-024 §4; card **ECO-012** ready | W |
| 2 | Town demand, growth, deliveries and town stops never run in the live tick | Towns grow from service, accept cargo, rate the player | QA-046 G1/G2; `src/sim/core/tick.ts`, `src/sim/core/systems.ts` | CRG-024 §4; cards **TWN-009** ready, **TWN-010** proposed | W |
| 3 | Rival loop, scenario start, difficulty and rivals panel are not live | Rival companies expand, compete for market share, scenarios have goals | QA-043 P1/P6/P8/P13; QA-048 P1–P3; RIV-011 W1/W6/W7 | `analysis-rivals-scenarios.md` W1/W6/W7; RIV-012/RIV-013 accepted | W |
| 4 | Loans and interest are not live; finance panel is unmounted | Borrow/repay, daily interest, loan limits per difficulty | QA-043 P2; QA-047 scorecard row 9 and tuning 5; QA-042 G3 | UI-036 W1; cards **UI-037** ready, **ECO-013** proposed | W |
| 5 | Breakdown/pause conflict; broken-down vehicle keeps moving; alerts lack breakdown kind | Breakdowns stop a vehicle, then it recovers | QA-041 G7; `service.ts`, `stateMachine.ts`, `alerts.ts` | FLT-028 F5–F7; card **FLT-031** claimed | F |
| 6 | Live trains ignore block occupancy, rail path cache and hill/power; junctions and crossings have no live lock | Block signals, one-way tracks, junction throughput | QA-045 G1–G4/G10; QA-041 G1/G12 | RD-025; FLT-028 F11; cards **RD-026**, **RD-029**, **QA-050**, **RD-030**, **RD-031**, **FLT-036** | F/N |
| 7 | Conditional orders have no authoring UI and only three simple conditions; no depot order; no `noUnload`/`skipAlways` | Conditional orders, Go To depot, full-load/unload control | QA-041 G3/G4/G11; FLT-030 merged | FLT-028 F10; cards **FLT-032**..**FLT-035** blocked on FLT-031/032 | F |
| 8 | Contracts are data only and mis-tuned (goals need 2–9 industries in 30–60 real seconds) | Subsidies/contracts offer, deadline, reward | QA-043 P3; QA-047 scorecard row 12 and tuning 4; QA-040 G7 | RIV-011 W9; card **ECO-014** proposed | W/F |
| 9 | Milestone unlock registry misses 35 of 77 types (4 trucks, 15 boats, 16 planes) | Milestones and vehicle availability | QA-043 P5 | FLT-028 F17; card **VEH-021** proposed | F |
| 10 | Scenario picker, map-size/seed picker and a true sandbox are missing; deadlines are 80–240 real seconds | Scenario choice, difficulty, map generation | QA-043 P6/P8/P11; QA-048 P3/P4; RIV-011 W6 | `analysis-player-experience.md`; cards **UI-042** proposed | W |
| 11 | Station rating is not recorded on visits and does not scale supply; dwell is a fixed 4 ticks; no bay queue | Station rating, gradual loading, platform overhang, bay queues | QA-045 G6–G9 | FLT-028 F3/F18; cards **CRG-025** ready, **FLT-037**, **FLT-038** proposed | F |
| 12 | Finance, minimap/map modes, landscaping, road modes and news/alerts panels are built but unreachable | Menu bar windows: finance, small map, landscaping, build modes | QA-042 G2–G5/G12; QA-048 P2/P7 | UI-036 W1/W2; cards **UI-037**, **UI-038** ready, **UI-039**..**UI-041** proposed | W |
| 13 | Town natural growth, authority rating, building acceptance and population are missing | Growth timer, local authority rating and actions, population | QA-046 G3–G8 | TWN-001..008 accepted; cards **TWN-011**, **TWN-012** proposed | N |
| 14 | Awards, monthly rating, leaderboard and end score have no live path | Performance rating, league title, high score | QA-043 P7; RIV-011 W8 | cards **ECO-015**, **RIV-015** proposed | W/N |
| 15 | Auto-replace, maintain-count, service intervals and service/refit UI are not live | Depot service, auto-replace, refit | QA-041 G5/G6/G8/G9 | FLT-028 F8/F9/F14; cards **FLT-033** blocked, **FLT-039** proposed | F |
| 16 | Live trucks ignore road cache, hill power, one-way, surfaces and stop bay queues | Road vehicles use road graph, slopes, one-way, queues | QA-041 G2/G10; QA-042 G5/G7 | FLT-028 F13; road modules accepted, no live caller | F |
| 17 | Balance harness uses reference costs and rosters; road upkeep is not charged; running costs are 2.0–2.6x; perishables decay too fast; lateness floor is too soft | Running cost share 7.5–10%/yr, graceful late payment, slow perishable decay | QA-047 scorecard rows 2–13, tuning 1/2/6/7/8/10 | `analysis-cargo-economy.md`; cards **ECO-016**, **ECO-017**, **CRG-026** proposed | F |
| 18 | Economic cycles are never applied to payment or production | Boom/normal/downturn changes supply and income | QA-043 P4; QA-040 G2; QA-047 row 15 | RIV-011 W9; card **ECO-018** proposed | W |
| 19 | Key badges, help and tool/panel keys are static or hardcoded; no interface scale | Rebindable hotkeys, interface scaling | QA-042 G11; QA-048 gaps 7 and P6/P7 | UI-036 W3; cards **UI-041**, **UI-043** proposed | F |
| 20 | Duplicate `e_tanker` id; contract-only unlock loophole | Clean roster and rule data | QA-047 tuning 3 and 12 | none open; cards **VEH-019**, **VEH-020** proposed | F |
| 21 | Station throughput and mixed-fleet live soak are unmeasured on the real loop | Capacity planning and long-run stability | QA-045 G10; QA-041 G14 | FLT-028 F18; QA-026; cards **QA-050** ready, **QA-051**, **QA-052** proposed | F |
| 22 | No passengers or mail from houses; town roads, cargo goals, recessions, climate | House generation and town road growth | QA-046 G4/G6/G9 | doc-only; **X** beyond growth cargo goals (TWN-013 optional) | X/N |
| 23 | Multiplayer, NewGRF/content packs, scripted AIs, scenario editor, translations | Full OpenTTD platform | QA-048 §5 skip list | explicitly parked by scope | X |
| 24 | Signal chains/pre-signals, realistic acceleration with curve limits, obsolete-model decay, inflation, share trading, second subsidy system | OpenTTD depth that does not fit a simple 3D browser game | QA-041 §6.2; QA-043 §6.2; QA-045 rule; QA-040 P7 | keep out | X |

## 4. Wire now

These cards bring already-tested modules to the live game. Each row lists lane, size, write paths, dependencies and acceptance checks. **On board** means the card already exists; **proposed** means this report recommends adding it next.

| Card | Status | Lane / size | Write paths | Deps | Acceptance checks |
| --- | --- | --- | --- | --- | --- |
| ECO-012 Make recipes the live production source | on board, ready | economy / M | `src/sim/core/tick.ts`, `src/sim/fleet/liveTick.ts`, `src/sim/cargo/runtime.ts`, `src/data/industries/catalog.ts`, `tests/cargo/CRG-004.test.ts`, `tests/integration/liveLoop.test.ts` | none | Live station fill and stop supply read recipe inputs, outputs and by-products; grain-to-bread and iron-ore-plus-stone-to-steel deliver and pay in a live-loop test; all 19 cargos still produce and are consumed |
| TWN-009 Wire town demand into the live tick | on board, ready | towns / M | `src/sim/core/tick.ts`, `src/sim/towns/demand.ts`, `tests/towns/TWN-009.test.ts` | none | A live day rollover advances every town once; a live delivery to a town-linked stop records demand stock |
| TWN-010 Treat live town unloads as town deliveries | proposed | towns / M | `src/sim/core/systems.ts`, `src/sim/towns/demand.ts`, `src/sim/cargo/consumerDemand.ts`, `tests/towns/TWN-010.test.ts` | TWN-009 | A live vehicle unloading at a stop with no industry and at least one town building in range records a town delivery and applies the town payment factor |
| UI-037 Mount the finance ledger and graphs in the live HUD | on board, ready | ui / M | `src/ui/panels/hudShell.ts`, `src/ui/panels/financePanel.ts`, `src/ui/panels/keybinds.ts`, `src/main.ts`, `index.html`, `tests/ui/UI-037.test.ts` | none | Finance button opens the live panel; cash, debt, income, expenses, profit, company value, loans, day rows and chart show live values |
| UI-038 Mount minimap and map modes in the Overview panel | on board, ready | ui / M | `src/ui/panels/minimap.ts`, `src/ui/panels/mapModes.ts`, `src/main.ts`, `index.html`, `tests/ui/UI-038.test.ts` | none | Overview shows the minimap with Normal/Flow/Catchment/Route mode row; click pans the camera; `U` cycle still works |
| ECO-013 Live loans: borrow/repay controls and daily interest | proposed | economy / M | `src/sim/economy/loans.ts`, `src/sim/core/tick.ts`, `src/ui/panels/financePanel.ts`, `tests/economy/ECO-002.test.ts`, `tests/ui/loanControls.test.ts` | UI-037 | Borrow and repay buttons obey limits and cash; one `loan_interest` ledger row per loan per day, never twice; difficulty limits apply; debt equals the loan book after load |
| ECO-014 Make contracts live and achievable | proposed | economy / M | `src/sim/economy/contracts.ts`, `src/data/economy/contracts.ts`, `src/sim/fleet/liveTick.ts`, `src/sim/core/tick.ts`, `src/ui/panels/`, `tests/economy/ECO-006.test.ts` | none | Live deliveries advance accepted contracts; completion pays one ledger row and adds the contract id; expiry fails and allows retry; deadlines and goals fit a 2-second day; a Contracts panel lists offers and progress |
| ECO-015 Awards, monthly rating and leaderboard live | proposed | economy / M | `src/sim/core/tick.ts`, `src/sim/economy/awards.ts`, `src/sim/economy/rating.ts`, `src/ui/panels/`, `tests/economy/ECO-007.test.ts` | RIV-015 | First delivery, ten deliveries, first route, three vehicles and $100k value each pay once with one news line; rating and title recompute monthly; a reload never pays twice |
| RIV-015 Mount the Rivals leaderboard and market share panel | proposed | rivals+ui / M | `src/ui/panels/rivals.ts`, `src/ui/panels/hudShell.ts`, `src/main.ts`, `index.html`, `tests/ui/rivalsPanel.test.ts` | none | Panel ranks the player and every rival by value, profit, cargo and contracts with live numbers; market share by cargo shows; refresh on day rollover only |
| UI-039 Add a live Landscaping panel | proposed | ui / M | `src/ui/panels/buildTools.ts`, `src/sim/world/actions.ts`, `src/main.ts`, `index.html`, `tests/ui/UI-039.test.ts` | none | Raise, Lower and Level use live previews; blocked reason and cost show before click; money is deducted and the view refreshes |
| UI-040 Mount road ramp, bridge and tunnel modes | proposed | ui / M | `src/ui/panels/roadTools.ts`, `src/ui/panels/buildTools.ts`, `src/sim/roads/buildTools.ts`, `src/main.ts`, `index.html`, `tests/ui/UI-040.test.ts` | none | Road, Ramp, Bridge and Tunnel mode buttons show ghost cost and validity; straight Road and Remove work as today |
| UI-042 Live New Game picker: map size, seed, scenario, difficulty | proposed | ui / M | `src/ui/panels/menu.ts`, `src/ui/panels/mapPicker.ts`, `src/sim/scenarios/live.ts`, `src/main.ts`, `index.html`, `tests/ui/UI-042.test.ts` | none | New Game offers 128/256 size, seed, sandbox/three/five scenario and easy/normal/hard difficulty with real numbers; the choice reaches the live start and survives save/load |
| VEH-021 Milestone vehicle registry from all rosters | proposed | vehicles / S | `src/sim/unlocks/milestones.ts`, `tests/sim/unlocks/milestones.test.ts`, `tests/vehicles/VEH-009.test.ts` | none | Registry covers all 77 unique types; a live delivery of every cargo class unlocks matching truck, boat and plane types once |
| RIV-014 Rival planner uses real boat and plane rosters | proposed | rivals / S | `src/sim/rivals/planner.ts`, `tests/rivals/plannerRoster.test.ts` | none | `DEFAULT_PLANE_TYPES` and `DEFAULT_BOAT_TYPES` are removed; the planner reads the live registry; one real plane and one real boat lane are tested |
| VEH-019 Fix duplicate `e_tanker` id and reject duplicate ids | proposed | vehicles / S | `src/data/vehicles/ships.ts`, `src/sim/unlocks/registry.ts`, `tests/vehicles/rosterIds.test.ts` | none | 78 entries produce 77 unique ids; the registry throws in tests on a duplicate id; the ship is buyable and unlockable by its new id |
| VEH-020 Close the contract-only unlock loophole | proposed | vehicles / S | `src/sim/unlocks/rules.ts`, `tests/sim/unlocks/contractGates.test.ts` | none | Contract-only vehicle types stay locked until the contract completes; a type with a real year or milestone rule still opens on that rule |

## 5. Finish (partly live: correctness and rule depth)

| Card | Status | Lane / size | Write paths | Deps | Acceptance checks |
| --- | --- | --- | --- | --- | --- |
| FLT-031 Fix breakdown pause conflict, hold and recovery | on board, claimed | fleet / M | `src/sim/fleet/service.ts`, `stateMachine.ts`, `liveTick.ts`, `alerts.ts`, `src/ui/panels/fleetAlerts.ts`, `fleetWiring.ts`, `tests/sim/fleet/breakdown.test.ts` | none | Paused vehicle stays paused after a reliability roll; a broken-down vehicle holds scaled by condition then resumes; alert uses the live kind and clears; skip survives the next tick |
| FLT-032 Go To depot order and depot order targets | on board, blocked | fleet / M | `src/sim/routes/types.ts`, `plans.ts`, `src/ui/panels/orderEditor.ts`, `orderWiring.ts`, `src/sim/fleet/stateMachine.ts`, `liveTick.ts`, `tests/sim/fleet/orders.test.ts`, `stateMachine.test.ts`, `tests/ui/UI-022.test.ts` | FLT-031 | A route order targets a depot tile; the vehicle drives there and parks; no load rules on a depot order; editor offers Depot; save round-trip keeps it |
| FLT-033 Live Service and Refit actions for fleet vehicles | on board, blocked | fleet / M | `src/ui/panels/fleetWiring.ts`, `fleetPanel.ts`, `trainDepot.ts`, `shipDealer.ts`, `aircraftDealer.ts`, `tests/ui/fleetServiceRefit.test.ts`, `tests/sim/fleet/service.test.ts` | FLT-031 | Service shows at a matching depot and Refit shows cost and capacity preview; actions call live service/refit, book ledger rows and refresh; invalid states stay disabled with a reason |
| FLT-034 Conditional order authoring UI and extra conditions | on board, blocked | fleet / M | `src/sim/fleet/conditionalOrders.ts`, `src/sim/routes/plans.ts`, `src/ui/panels/orderEditor.ts`, `orderWiring.ts`, `tests/sim/fleet/conditionalOrders.test.ts`, `tests/ui/UI-022.test.ts` | FLT-032 | Editor has a Conditional section with rules and branch rows; conditions include age, condition/reliability and needs-service; round-trip is tested or documented |
| FLT-035 `noUnload` and `skipAlways` order rules | on board, blocked | fleet / S | `src/sim/routes/types.ts`, `plans.ts`, `orders.ts`, `src/ui/panels/orderEditor.ts`, `src/sim/fleet/stateMachine.ts`, `tests/sim/fleet/orders.test.ts`, `tests/ui/UI-022.test.ts` | FLT-032 | `noUnload` unloads and loads nothing; `skipAlways` passes the stop; legacy rules are unchanged |
| FLT-039 Auto-replace, maintain-count and service interval live | proposed | fleet / M | `src/sim/fleet/liveTick.ts`, `stateMachine.ts`, `service.ts`, `autoReplace.ts`, `src/sim/core/tick.ts`, `src/ui/panels/fleetPanel.ts`, `tests/sim/fleet/autoReplaceLive.test.ts` | FLT-033 | Day rollover runs rules and maintain-count; a vehicle past its service threshold heads to the nearest depot and resets on service; no reachable depot raises an alert, not a softlock |
| RD-026 Rail signal tiles that split automatic blocks | on board, ready | roads / S | `src/sim/rail/graph.ts`, `src/sim/rail/signals.ts`, `tests/sim/rail/signals.test.ts` | none | Two signals on a straight line split the graph into three blocks; removal merges blocks; bad signals are dropped |
| RD-029 Fix rail station entry and exit layout | on board, ready | roads / S | `src/sim/rail/stations.ts`, `tests/sim/rail/stations.test.ts`, `tests/sim/fleet/FLT-025.test.ts` | none | Entry/exit use road-stop facing math and the entry tile must carry rail; a corner-touch station is rejected; FLT-025 still passes |
| RD-030 Path reservation through junctions and one-way rail | proposed | roads / M | `src/sim/rail/path.ts`, `src/sim/rail/reservations.ts`, `tests/sim/rail/reservations.test.ts` | RD-026 | Two trains on a Y junction on different branches both proceed; merging trains serialize; one-way rejects a reverse path |
| RD-031 Wire rail crossings into live movement | proposed | roads / M | `src/sim/rail/crossings.ts`, `src/sim/fleet/liveMovement.ts`, `stateMachine.ts`, `tests/sim/rail/crossingsLive.test.ts` | none | One road and one rail vehicle reach a crossing on the same tick; only one enters; alternation holds across two rounds |
| FLT-036 Use block occupancy and the rail path cache in live trains | proposed | fleet / S | `src/sim/fleet/liveMovement.ts`, `liveTick.ts`, `tests/sim/fleet/railBlocks.test.ts` | RD-026 | Two trains on one single-track line: the second waits with an alert, then proceeds after release; a road edit does not replan trains |
| FLT-037 Bay queue for live stops | proposed | fleet / S | `src/sim/fleet/liveTick.ts`, `transfer.ts`, `src/sim/rail/stations.ts`, `tests/sim/fleet/bayQueue.test.ts` | FLT-036 | Two trains at a 1-bay station do not load in the same tick; a 2-bay station serves both at once; a full station holds with an alert |
| FLT-038 Loading time from cargo amount and train length | proposed | fleet / S | `src/sim/fleet/transfer.ts`, `liveTick.ts`, `src/data/settings.ts`, `tests/sim/fleet/loadingTime.test.ts` | none | Moving 40 units takes longer than 10; a train longer than the platform takes longer than a short train with the same load; an empty stop takes the base ticks |
| CRG-025 Wire station rating into live visits and stop supply | on board, ready | cargo / S | `src/sim/cargo/rating.ts`, `src/sim/fleet/liveTick.ts`, `src/sim/core/tick.ts`, `tests/cargo/CRG-025.test.ts` | none | Visits record reliability and supply uses the rating multiplier; no visits gives rating 0 and 0.5 supply; regular reliable visits raise it toward 100 and 1.5 supply over 20 days |
| CRG-026 Retune perishable decay and the late-delivery penalty | proposed | cargo / S | `src/data/cargo/catalog.ts`, `src/data/costs.ts`, `src/sim/cargo/lots.ts`, `src/sim/cargo/payments.ts`, `tests/cargo/CRG-026.test.ts` | none | Milk and bread survive a typical 18-tile run with a small loss; the late-time factor drops steadily to a floor near 0.4–0.5; existing payment tests are updated with balance evidence |
| UI-041 Make key badges, help and tool/panel keys follow live keybinds | proposed | ui / S–M | `src/ui/panels/keybinds.ts`, `src/ui/panels/hudShell.ts`, `src/ui/panels/settings.ts`, `src/main.ts`, `index.html`, `tests/ui/UI-041.test.ts` | UI-037 | Rail, dock, airport, panel and view actions are rebindable; badges, titles and help text read from the KeybindManager; conflict checks and reset still work |
| UI-043 Add an interface scale setting | proposed | ui / S | `src/ui/panels/settings.ts`, `src/style.css`, `index.html`, `tests/ui/UI-043.test.ts` | none | Interface scale 90/100/125/150% scales HUD text, buttons and panels; it persists; layout stays usable at 1280x720 and compact widths |
| ECO-016 Rebase the balance harness to live build costs and rosters | proposed | economy / M | `scripts/balance.ts`, `src/data/vehicles/balance.ts`, `tests/balance/harnessCosts.test.ts` | none | Harness reads live track, station, dock, airport and roster costs; the 5–15 minute payback report uses real buyable types; no dominant vehicle |
| ECO-017 Wire road upkeep or remove the dead claim | proposed | economy / S | `src/sim/roads/maintenance.ts`, `src/sim/core/tick.ts`, `src/data/roads.ts`, `scripts/balance.ts`, `tests/sim/roads/maintenanceLive.test.ts` | ECO-016 | Road upkeep is charged on day rollover at retuned rates or removed from the harness claims; an 18-tile dirt lane stays inside the payback window |
| ECO-018 Apply the economic cycle to live payments and production | proposed | economy / S | `src/sim/fleet/liveTick.ts`, `src/sim/cargo/runtime.ts`, `src/sim/core/tick.ts`, `tests/economy/ECO-018.test.ts` | ECO-012 | Payment uses `cycleCargoPayment(day)` and output uses `cycleDemand(day)`; phase and multiplier show in the HUD; no free-money loop appears in a boom |
| TWN-011 Slow natural town growth timer | proposed | towns / S | `src/sim/towns/growth.ts`, `towns/demand.ts`, `tests/towns/TWN-011.test.ts` | TWN-009 | Unserved towns grow slowly by kind timer (village 30, town 20, city 10 days); full demand speeds growth; growth is capped to the kind radius |
| TWN-012 Local authority rating, gate and actions | proposed | towns / M | `src/sim/towns/rating.ts`, `src/sim/core/systems.ts`, `src/sim/towns/authority.ts`, `src/data/costs.ts`, `tests/towns/TWN-012.test.ts` | TWN-009 | Bulldozing in town lowers authority, plant trees raises it; `buildStation` refuses below −200 with a clear error; fund buildings speeds growth for 90 days |
| QA-050 Rail throughput probe | on board, ready | qa / S | `tests/sim/rail/throughput.test.ts` | none | Deterministic report of trains and cargo per game day; 2-bay station moves more than 1-bay; baseline printed |
| QA-051 Live 20-year long-game soak with rivals, loans and contracts | proposed | qa / M | `tests/fleet/openttdLongSoak.test.ts` | ECO-013, ECO-014, RIV-015 | 20 game years on a real map: rivals profit, no free money, no deadlock or teleport, tick p95 within budget, save/load mid-run keeps state |
| QA-052 Mixed-fleet real-handler soak with 100+ vehicles | proposed | qa / M | `tests/fleet/mixedSoak.test.ts` | FLT-036, FLT-037 | One game year with 100+ mixed vehicles: no silent stuck vehicle, no deadlock, ledger and cash reconcile, per-mode report |
| TWN-013 Town growth cargo goal per town kind | proposed | towns / S | `src/sim/towns/demand.ts`, `src/data/towns.ts`, `tests/towns/TWN-013.test.ts` | TWN-009, TWN-011 | A city grows fast only on goods, a town on food, a village has no goal; the goal resets each day |

## 6. New feature (simple 3D browser interpretation only)

These are small OpenTTD rules that add real play depth without a rewrite. Each one fits in one card and one narrow set of files. They are the only items from the reports that count as new behaviour rather than wiring or repair.

| Card | Why it is worth it | Kept simple by |
| --- | --- | --- |
| RD-026, RD-030 one-way rails and junction path reservation | Makes rail networks feel like OpenTTD without signal chains: blocks and reservations give throughput and safe merges | Two signal kinds at most; no pre-signals, no logic signals, no combo signals |
| FLT-036, FLT-037, FLT-038 block waiting, bay queue and load-time dwell | Trains wait, stations have real capacity and long trains take longer to load | One bay counter per stop; no cargo decay per slice, no station stock simulation |
| CRG-025, CRG-026 station rating and fair perishables/lateness | Service quality becomes visible and cargo choice matters | Three rating terms only; one freshness grace period and one late-time curve |
| ECO-014, ECO-015 contracts, awards, monthly rating | Gives the player goals, moments and a score to beat | One contract board, five awards, one rating number; no share trading or inflation |
| ECO-018 economic cycle | Payments and production move over a year instead of staying flat | One deterministic 365-day wave from the day number only |
| TWN-011, TWN-012, TWN-013 growth timer, authority rating, growth cargo goal | Unserved towns still grow slowly; player actions and cargo choice change growth | One timer per town, one authority number with one gate, one table for goals |
| UI-042, UI-043 new-game picker and interface scale | Opens the game with a real choice (scenario, difficulty, seed, size) and keeps it readable | One New Game panel with data-driven cards; one CSS scale variable |

## 7. Do not copy (explicit skip list)

These OpenTTD features are named in the reports and are deliberately out of scope. The card split above treats them as closed decisions; revisit only with an owner decision.

| OpenTTD feature | Why not | Source |
| --- | --- | --- |
| Multiplayer, dedicated servers, lobby and chat | No netcode owner or server; the game is a single-player browser game | QA-048 §5 |
| NewGRF/content packs and online content | All content is compiled-in typed data; a runtime pack loader adds a second data model | QA-048 §5 |
| Squirrel/NoAI/NoGo scripts and script UI | Scripted opponents are not needed; two or three deterministic rivals are enough | QA-048 §5; QA-043 §6.2 |
| Scenario editor and heightmap import | Built-in scenarios, map picker and seed sharing cover the need | QA-048 §5 |
| Translation platform and per-language town names | English-only product; one string table is enough if a second language is ever requested | QA-048 §5/P8 |
| Signal chains, pre-signals and logic signals | The cost is higher than all rail cards together for a small-map game | QA-045 design rule |
| Realistic acceleration with curve speed limits | Power and weight on hills is enough; curves stay a constant factor | QA-041 §6.2 |
| Obsolete-model reliability decay and retire years | A second aging axis on top of condition, mileage and era | QA-041 §6.2 |
| Player-built road vehicles per stop role or a full town road AI | Fixed town growth tiles and slow timers are enough; no town road builder | QA-046 G4 (skip) |
| Passengers and mail generated per house | Mail already comes from the post office industry; per-house generation is a separate cargo simulation | QA-046 G6 (skip) |
| Climate variants, recessions, town road building | Not needed for a four-era transport game | QA-046 G9 (skip) |
| Share trading, hostile takeovers, company buyouts | The leaderboard and market share give comparison without a second financial system | QA-043 §6.2 |
| Inflation and its two rates | Fixed prices over four eras stay readable | QA-043 §6.2 |
| Subsidies as a second contract system | Contracts already carry goal, deadline, reward and unlock | QA-043 §6.2; QA-040 P7 |
| A hard 2050 end year | A configurable end or Retire button fits a browser game | QA-043 §6.2 |

## 8. Keep from Tycoon 3D and what must change

**Keep:**

- The one-panel host, fixed HTML/CSS HUD and keyboard tile cursor. It is accessible and fast; mounting panels into it is cheaper than floating OpenTTD windows (QA-042 §2, §5).
- Tile-grid simulation at 10 ticks per second and 20 ticks per game day, with no Three.js in `src/sim`. Deterministic seeds and plain-TypeScript rules are a strength (QA-045, QA-040).
- Typed data in `src/data/` (vehicles, cargo, industries, scenarios, difficulty) and the save validator/migration chain. Keep data-driven content, not NewGRF.
- The live-loop tests (`QA-032`), save hardening (`QA-037`, `FND-035`, `FND-036`, `FND-037`, `FND-039`), exploit probes (`QA-038`) and the ledger. They make every new rule safe to add.
- Short, forgiving sessions: real 3D view, simple click-to-build, simple route orders, no micro-management of signals beyond blocks.
- Rival companies that share the player's costs and rules, and contracts that pay and unlock vehicles. That is the competition layer without shares or inflation.

**Must change for OpenTTD-style familiarity:**

- **Show the money and the map.** Mount finance (cash, debt, income, expenses, profit, value), loans with daily interest, the minimap and map modes. Players expect these windows in the first five minutes (QA-042 G2/G3).
- **Make production and towns live.** Recipes must drive station fill and stop supply; town demand, deliveries and growth must tick in the real game; station rating must affect supply (QA-040 G1, QA-046 G1/G2, QA-045 G9).
- **Give a real New Game choice.** Scenario, difficulty, map size and seed; a true sandbox; deadlines that fit the 2-second day (QA-043 P6/P8, QA-048 P3/P4).
- **Make the long game visible.** Rivals on the tick, a leaderboard and market share, contracts, awards, rating, a milestone year or Retire score (QA-043 P1/P3/P5/P7).
- **Fix the fleet's unsafe edges.** Breakdowns must stop a vehicle; trains must respect blocks and crossings; trucks must use road rules; bay queues and load-time dwell must be live; depot order, conditional authoring and service/refit must be reachable (QA-041 G1–G8, QA-045 G2–G7).
- **Match the economy to its numbers.** Rebase the harness to live costs, charge or remove upkeep, lower era-1 running costs, soften perishable decay and make lateness gradual (QA-047 §6–§7).
- **Make keys and help honest.** All tool and panel keys rebindable; badges and help text from the same source; an interface scale setting (QA-042 G11, QA-048 P6/P7).

## 9. Recommended order

1. **Correctness and money first (small, safe, visible):** VEH-019 (duplicate id), VEH-020 (contract loophole), FLT-031 (breakdown/pause), RD-029 (rail station layout), ECO-016 (harness costs).
2. **Wire the live loop (largest gain):** ECO-012 (recipes live), TWN-009 then TWN-010 (town demand and deliveries), UI-037 then ECO-013 (finance and loans), UI-038 (minimap), TWN-009's UI follow-up UI-042 (New Game picker).
3. **Fleet rules that make transport feel real:** RD-026, FLT-036, FLT-037, FLT-038, CRG-025, RD-030, RD-031, then FLT-032/FLT-033/FLT-034/FLT-035 after FLT-031.
4. **Competition and goals:** RIV-015 (leaderboard), RIV-014 (real rosters), ECO-014 (contracts), ECO-015 (awards/rating), VEH-021 (full milestones), ECO-018 (cycles).
5. **Town depth and balance:** TWN-011, TWN-012, TWN-013, CRG-026, ECO-017, UI-039/UI-040/UI-041/UI-043.
6. **Proof and cleanup:** QA-050, QA-051, QA-052; then close the remaining report proposals.

Cards already on the board cover items 1–3 where noted in the tables above. The proposed cards in this document are recommendations for the next `board add` pass; this card does not create or change cards.

## 10. Verification notes

- This card changes one file only: `docs/design/analysis-openttd-gaps.md`. No source, test, data or card files changed.
- All eight comparison reports were read on `main` after their PRs merged. Every gap row cites the report finding id, the source evidence file named there and the matching earlier analysis or board card.
- Existing board card ids and write paths were checked against the board state at the time of writing (336 cards: 160 planned, 176 added; ready pool included ECO-012, TWN-009, UI-037, UI-038, RD-026, RD-029, CRG-025, FLT-031, QA-050).
- `bun run check` is run by CI `PR check`; the result is recorded in the card submit evidence.
