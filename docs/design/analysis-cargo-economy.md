# CRG-024 — Cargo, industry, town and economy analysis

Status: analysis report for `CRG-024`. No source files were changed.
Scope: cargo, industries, recipes, chains, town demand and growth, contracts, loans, difficulty, economic cycles, and the live transport economy.

## 1. Summary

The content layer is broad and well tested: 19 cargos, 24 industries, 28 recipes and 8 chains exist in data, and the library modules for recipes, consumers, town demand, town growth, contracts, loans, difficulty, cycles and industry events all have passing unit tests. The balance harness (`bun scripts/balance.ts`) reports no failures: all 4 mode-split lanes pass their target and all 8 chains are profitable.

The live game is much narrower than the content layer. The only live simulation loop is `src/sim/core/tick.ts`. Many tested systems are never called from the live loop or from the HUD:

- Town demand, town growth, town stops, contracts, loans, difficulty, economic cycles, awards, industry events and industry rating are not wired into the live loop.
- The live loop runs **two parallel production paths** for the same industries: the old legacy path (`ind.stock`, `ind.inputStock`, driven by single `inputCargoId` / `outputCargoId`) and the recipe runtime (`state.recipes`, `state.consumerDemand`). The legacy path is the only one that supplies station cargo and the only one the live loading code reads. The recipe runtime state is ticked and saved but its output stock is never collected.
- Fleet vehicles (the multi-vehicle fleet that the player builds routes with) deliver to any stop and get paid without a buyer or demand check. Their deliveries do not feed industry inputs or consumer demand. Only the single legacy truck (`state.truck`) checks acceptance.
- Rail stations, docks and airports have `industryId: null`, so they cannot load cargo from an industry directly. Only truck stops next to an industry get supply.
- Because each industry has only one legacy primary input and one primary output, several designed chains cannot run live: steel needs stone (second input of the steel mill), goods need steel (second input of the factory), medicine needs chemicals (by-product of the refinery), parcels are the second output of the post office, and mail/parcels town demand is not live.

Result: the chain and mode numbers from the balance harness show a plausible economy, but they do not describe what the player can actually do today. The biggest next step is wiring, not more balance tuning.

## 2. Method and evidence

| Evidence | What it shows |
|---|---|
| `bun scripts/balance.ts` (exit 0, "Failures: none") | 4 lanes, 8 chains, 5-year cash, payback |
| `bun scripts/headless.ts --seed 1 --years 1 --trucks 1` | live loop for 365 days: 32 deliveries, income $15,529, money $56,399 from $50,000 |
| `bun test tests/balance tests/cargo/CRG-014.test.ts` | 14 pass, 0 fail, 719 expects |
| Static wiring scan of `src/main.ts`, `src/sim/core/**`, `src/sim/fleet/**` | which modules the live game imports and calls |
| `bun run check` | full gate (run at submit time; see card note) |

The wiring scan greps every import and every exported entry point of the town, economy and cargo systems outside their own folders. Key results:

- `src/sim/core/tick.ts` calls only: legacy industry loop, `tickIndustryRuntime` (`src/sim/cargo/runtime.ts`), station fill from legacy `ind.stock`, `advanceTruck`, `tickLiveFleet`.
- `recordRuntimeDelivery` is called only in `src/sim/core/systems.ts` (legacy truck path).
- No caller exists for `advanceTownDemand`, `deliverToTownDemand`, `growTown`, `deliverTownCargo`, `borrowLoan`, `accrueDailyInterest`, `acceptContract`, `recordContractProgress`, `applyContractEvents`, `economicCycle`, `cycleCargoPayment`, `advanceIndustryEvents`, `advanceRivals` / rival tick, `cargo/demand`, `cargo/chains`, `cargo/production` (outside `world/industryProduction.ts`, which itself has no importer), `cargo/rating`, `cargo/stage2`.
- `src/ui/panels/financePanel.ts` and `src/ui/panels/rivals.ts` are not imported by `main.ts` or `hud.ts`. `townInfo.ts` is imported by `selection.ts`.
- `src/sim/roads/townStops.ts` is not imported anywhere in `src/` (it also pulls `deliverToTownDemand` from `sim/towns/demand.ts`).

## 3. What exists

### 3.1 Data (source of truth)

- Cargo catalog `src/data/cargo/catalog.ts`: 19 cargos with class, pay rate, colour, town demand and age profile. 5 age profiles (`dry`, `post`, `bread`, `milk`, `medicine`). 4 town demand categories with growth weights (food 1, goods 2, fuel 1, mail 1).
- Legacy cargo view `src/data/cargoTypes.ts` re-exports all 19 catalog cargos.
- Industry catalog `src/data/industries/catalog.ts`: 24 industries (8 original + 16 added), 28 recipes with multi-input recipes and by-products.
- Legacy industry view `src/data/industries.ts`: all 24 types, each reduced to one `inputCargoId` and one `outputCargoId`; new models map to the 8 old model builders; `INDUSTRY_CHAINS` still lists only food and timber.
- `INDUSTRY_PLAN` (`src/data/industries.ts`) is now `INDUSTRY_TYPES.map(t => t.id)`, so the live generator places one of each of the 24 industries. `src/sim/industryGen.ts` uses that plan.
- Contracts `src/data/economy/contracts.ts`: 6 contracts (`starter_contract`, `fuel_run`, `chem_run`, `clean_fuel`, `rail_haul`, `sea_delivery`). Vehicle types unlock from contract IDs (for example `fuel_tanker` needs `fuel_run` in `src/data/vehicles/stage1.ts`).
- Difficulty `src/data/economy/difficulty.ts`: easy / normal / hard starting money ($75k / $50k / $25k), loan limits, rival strength and event pressure. Normal matches `SETTINGS.startingMoney` and `LOAN_RULES`.
- Payment and costs `src/data/costs.ts`: `ECONOMY` (delivery fee $140, time factor 0.8–1.2, drop 0.4), `PAYMENT_RULES` (min distance, suitability multipliers), cargo class multipliers.
- Vehicles: trucks (`stage1.ts`, `stage2.ts`, `stage3.ts`), rail (`railRoster.ts`), aircraft (`aircraft.ts`), ships (`ships.ts`).

### 3.2 Simulation systems (tested, several not live)

- Cargo: `payments.ts` (live in `fleet/transfer.ts` and `rivals/company.ts`), `lots.ts` (live in `fleet/transfer.ts`), `recipes.ts` and `consumerDemand.ts` (ticked live via `cargo/runtime.ts`, saved via `sim/save/v9.ts`), `catchment.ts` (live in overlays/stops/hubs), `events.ts`, `demand.ts`, `production.ts`, `chains.ts`, `rating.ts`, `industries.ts`, `stage2.ts`.
- Towns: `demand.ts` (demand rates village 2/1/1/1, town 4/2/2/2, city 8/4/4/3 per day; satisfaction → growth factor 0.5–1.25 and payment factor 0.8–1.2), `growth.ts` (8 growth points per new building), `mail.ts`, `rating.ts`, `news.ts`, `names.ts`, `stops.ts`.
- Economy: `ledger.ts` (live for delivery income, maintenance, service, refit, auto-replace), `loans.ts` (`LOAN_RULES`: $500–$10,000, max $20,000 debt, 3 loans, 0.1% per day), `contracts.ts`, `difficulty.ts`, `cycles.ts` (365-day wave), `awards.ts`, `companyValue.ts` (used by finance panel), `reports.ts`, `resale.ts`, `roadCosts.ts` (live in road maintenance).
- Rivals and scenarios: `src/sim/rivals/**`, `src/sim/scenarios/**`, `src/data/scenarios/**`; `rivals/company.ts` reuses `calculatePayment`.

## 4. Balance findings (from the harness and probes)

### 4.1 Mode-split lanes (`bun scripts/balance.ts`)

5-year profit, route payback (upfront / daily net), and the lane target:
Target payback window in the harness is 5–15 real minutes (1 game day = 2 s at 1×; 30 game days per minute).

| Lane | Cargo, tiles, supply/day | Truck | Train | Boat | Plane | Winner |
|---|---|---|---|---|---|---|
| `short_haul` | grain, 18, 1.5 | +$76,115, payback 5.1 min | +$49,929, 28.4 min | +$51,724, 25.0 min | **−$10,398**, never | truck (PASS) |
| `long_rail_bulk` | coal, 90, 120 | +$55,520, 19.0 min | **+$1,561,898, 5.8 min** | – | – | train (PASS) |
| `long_water_bulk` | coal, 95, 120 | +$99,683, 14.6 min | – | **+$387,925, 5.2 min** | – | boat (PASS) |
| `long_air_urgent` | medicine, 90, 0.75 | +$168,157, 9.8 min | – | – | **+$569,207, 5.9 min** | plane (PASS) |

What this says:

- Each mode wins its own lane, and the short-haul lane correctly rejects the plane (loss-making).
- The long-haul modes are far more profitable than trucks: train earns about **28×** the truck's 5-year profit on the same coal lane, boat about **3.9×**, plane about **3.4×**. The winner always pays back in about 5–6 minutes (the low edge of the target window), so the long-haul modes are not just better, they are strictly dominant once unlocked.
- Train payload (240 units) is 2× the lane supply per trip; the lane still passes, but the train runs only about 0.033 trips/day and ships about 8 units/day out of 120/day supply. The harness does not include extra trains, so the "capacity 100+ per trip, high supply" target is met by trip size, not by throughput.
- **Limits of the harness:** boat and plane rows use hard-coded `REFERENCE_BOAT_TYPE` / `REFERENCE_PLANE_TYPE` constants in `scripts/balance.ts`, not the real `src/data/vehicles/ships.ts` and `aircraft.ts` rosters. Train/boat/plane infrastructure costs are lane assumptions (for example train 1,500 per tile and 1,000 per stop), not live build costs. Each lane measures one vehicle set at ideal trip time; dwell and waiting are only the fixed `ROUTE_DWELL_DAYS`. So the lane results are indicative, not a live-game guarantee.

### 4.2 Industry chains (`bun scripts/balance.ts`)

All 8 chains are measured with the starter `small_truck` on 18-tile links, flow = min(source recipe rate, buyer recipe rate), 5-year horizon:

| Chain | Links | Upfront | Payback | 5y profit | Net/day | Payback vs 5–15 min window |
|---|---:|---:|---:|---:|---:|---|
| timber | 3 | $21,000 | 3.4 min (101 d) | +$360,193 | +$209 | below (too fast) |
| food | 3 | $21,000 | 3.9 min (118 d) | +$304,689 | +$178 | below |
| mail | 2 | $14,000 | 4.0 min (119 d) | +$201,141 | +$118 | below |
| medicine | 2 | $14,000 | 4.3 min (129 d) | +$183,703 | +$108 | below |
| goods | 3 | $21,000 | 5.3 min (159 d) | +$219,838 | +$132 | within |
| manufacturing | 4 | $28,000 | 6.3 min (188 d) | +$243,426 | +$149 | within |
| fuel | 4 | $28,000 | 7.9 min (236 d) | +$188,560 | +$119 | within |
| dairy | 1 | $7,000 | 15.9 min (477 d) | +$19,760 | +$15 | above (slow) |

What this says:

- Every chain is profitable and no chain is a cash trap (minimum cash stays ≥ $22,000 from the $50,000 start).
- **5 of 8 chains sit outside the harness's own 5–15 minute payback window**: four are too fast (timber, food, mail, medicine) and dairy is too slow (15.9 min). The spread between the best chain (timber, 3.4 min) and the worst (dairy, 15.9 min) is about **4.7× in payback** for comparable upfront cost. Dairy is slow because milk pays 1.80/unit/tile and spoils fast (`freshDays` 1 day), and the 18-tile truck trip takes about 2 days, so freshness already cuts its payment.
- All chains use the same starter truck and fixed 18-tile distance. High-rate chains (bread 3.15, furniture 3.40, medicine 3.60, goods 3.05) dominate low-rate chains (milk 1.80, logs 1.35, stone 1.30, coal 1.25, grain 1.45). This is intended tiered pay, but the gaps between tiers are large enough that low-tier raw hauls are only worth doing as part of a chain, not on their own.
- `tests/cargo/CRG-014.test.ts` enforces a best truck route payback of at most 150 game days with `findProfitableChainRoutes` on a generated map (5 tests, all pass). That test checks profitability and one route per chain, not the spread between chains.

### 4.3 Live loop probe (`bun scripts/headless.ts`)

Seed 1, 1 year, 1 truck: 32 deliveries, income $15,529, final money $56,399 (start $50,000), 7,300 ticks, max tick 2.69 ms, total 223 ms. The single-truck loop works and pays, but 1 year of live play adds far less than the harness chain numbers suggest (the harness assumes continuous ideal flows on all links at once).

## 5. What is weak and what is missing

### 5.1 Wiring gaps (highest impact)

1. **Recipe runtime and legacy production run side by side.** `src/sim/core/tick.ts` runs the legacy loop on `ind.stock` / `ind.inputStock` for every industry with `outputCargoId`, then calls `tickIndustryRuntime` (`src/sim/cargo/runtime.ts`), which runs `tickRecipeState` and `tickConsumerDemand` on `state.recipes` / `state.consumerDemand`. The recipe runtime stock is saved (`src/sim/save/v9.ts`) but the live loader (`src/sim/fleet/liveTick.ts:localSupplyAt`) and station fill (`tick.ts`) read only station `waiting`, which comes from legacy `ind.stock`. Result: recipe runtime output piles up invisible, processors consume inputs twice (legacy `inputStock` and recipe `stock`), and the two views can disagree.
2. **Fleet deliveries skip acceptance and demand.** In `src/sim/fleet/liveTick.ts:serveLiveStop`, `acceptFromVehicle` is `null` on arrival, and `serveHubStop` (`src/sim/fleet/transfer.ts`) then pays for any unloading lot with `calculatePayment`. There is no check that the stop's industry or town accepts the cargo, and no stock is credited. A fleet truck can buy any cargo at any producing stop and sell it at any other stop with no buyer. Only the legacy truck (`src/sim/core/systems.ts`) checks `runtimeAcceptsCargo` and records `recordRuntimeDelivery` / `inputStock`.
3. **Multi-input and by-product chains cannot run live.** `src/data/industries.ts` reduces each industry to one `inputCargoId` and one `outputCargoId` (`primaryInputFor`, `primaryOutputFor`). So:
   - steel mill only takes `iron_ore` live; `stone` is ignored;
   - factory only takes `planks` live; `steel` is ignored;
   - refinery only exposes `fuel`; the `chemicals` by-product never reaches a stop;
   - post office only exposes `mail`; `parcels` never reach a stop (the sorting hub takes parcels as primary input, but no live station offers them).
   The medicine, goods and part of the mail/manufacturing chains in `docs/design/industry-chains.md` exist only in tests (`ensureChainIndustriesOnMap`, `cargo/chains.ts`).
4. **Mode stations cannot link industries.** `src/sim/fleet/liveTick.ts:collectLiveStops` sets `industryId: null` for rail stations, docks and airports. `localSupplyAt` only looks up `state.stations` (truck stops). Without a hub transfer from a truck stop or a real industry link on rail/dock/airport stops, the long-haul lanes measured by the harness are not reachable in live play by train, boat or plane directly.
5. **HUD still shows the old 2-chain view.** `INDUSTRY_CHAINS` in `src/data/industries.ts` has only food and timber with linear `steps`, while `docs/design/industry-chains.md` says the HUD legend must render chains from catalog `links` (8 branching chains). New industries all reuse one of 8 old model builders via `INDUSTRY_MODEL_BUILDERS`.

### 5.2 Economy systems not live

6. **Contracts are data and library only.** `src/sim/economy/contracts.ts` is never called from live code, and no HUD panel lists contracts. Vehicle unlocks that require a contract (`fuel_tanker` needs `fuel_run`, `chem_tanker` needs `chem_run`, `e_tanker` needs `clean_fuel`; `src/data/vehicles/stage1.ts`, `stage2.ts`, `stage3.ts`, `ships.ts`) cannot be earned in normal live play unless another path sets `completedContracts`. Rewards ($2,500–$14,000) and deadlines (15–30 days) have no live effect.
7. **Loans are not live.** `borrowLoan`, `repayLoan`, `accrueDailyInterest` have no live caller. The normal game cannot borrow, so the $20,000 debt limit and 0.1%/day interest exist only in tests. `financePanel.ts` can show loans but is not mounted.
8. **Difficulty profiles are not applied to new games.** `createNewGameState` always uses `SETTINGS.startingMoney` ($50,000) and there is no live path calling `getDifficultyStart` / `applyDifficulty`. Easy and hard exist only as data and library code.
9. **Town demand and growth are not live.** No live tick calls `deliverToTownDemand`, `advanceTownDemand`, `growTown` or `deliverTownCargo`. `townGen.ts` builds a static set of towns; buildings never change during play. Town stops (`src/sim/roads/townStops.ts`) have no importer, so town delivery, growth points (8 per building), town payment factor (0.8–1.2) and town demand shortage are all absent from the live game. Cargos with `townDemand` (bread, milk, goods, fuel, mail, parcels) only reach industry consumers live.
10. **Industry events and rating are not live.** `cargo/events.ts` (open/close, expand/shrink, recipe changes) and `cargo/rating.ts` have no live caller; `cargo/demand.ts` and `cargo/production.ts` are also unused outside tests (the live loop re-implements a smaller version).
11. **Economic cycles and awards are not live.** `economy/cycles.ts` (365-day wave with price/demand/payment multipliers) and `economy/awards.ts` are never called from live code, so cargo payments never change with the economy over time.
12. **Rivals are not live.** No caller of `src/sim/rivals/**` exists in `main.ts` or `sim/core`; `rivals.ts` panel is not imported. The scenario framework likewise has no live entry point.

### 5.3 Balance and design risks

13. **Mode payback is too flat and too fast at the top.** Every lane winner pays back in 5.2–5.9 minutes, the bottom of the 5–15 minute window, and long-haul modes out-earn trucks by 3–28×. The gap between the best chain (3.4 min) and worst (15.9 min) is 4.7×. The harness only flags "outside 5–15 min" for the lane winner, not for chains, so the chain spread is not enforced by any test.
14. **Low-tier cargos are weak alone.** Coal (1.25), stone (1.30), logs (1.35), grain (1.45) pay little per unit per tile; with a small truck they are only viable as chain links. Freshness further cuts perishable pay: milk has `freshDays` 1 (20 ticks) and at 2 tiles/s an 18-tile trip takes about 41 ticks, so a fresh milk load is already decaying before it arrives.
15. **Class multipliers and vehicle class fit are underused in balance checks.** `CARGO_CLASS_PAY_MULTIPLIERS` and `PAYMENT_RULES.unsuitableMultiplier` exist and `calculatePayment` applies them, but the harness measures only suitable vehicle choices, so the cost of using the wrong vehicle (for example an unsuited truck) is untested in the balance suite.
16. **One harness, two modes of truth.** The live fleet path ages cargo in ticks (`fleet/transfer.ts`, `cargo/lots.ts`) and pays with `calculatePayment`, while the legacy truck path (`core/systems.ts:payDelivery`) uses the old inline formula without class multipliers, suitability or freshness. Two payment formulas can give different pay for the same trip.
17. **Harness ignores operating constraints.** It does not model stop waiting, hub transfers, multiple vehicles on one supply (competition for the same 1.5 units/day), depot/maintenance costs (`roads/maintenance.ts`), vehicle wear/service (`fleet/service.ts`), or vehicle unlocks. Chain profits assume every link runs at full min(source, demand) flow from day 1.

## 6. Best next steps (card-sized proposals)

These are proposals only. No backlog cards were added or changed by this analysis.

| # | Proposal (suggested id) | Scope | Why first |
|---|---|---|---|
| 1 | Wire fleet deliveries to buyers and stock (`FLT-xxx`) | `liveTick.ts` `serveLiveStop` / `transfer.ts`: set `acceptFromVehicle` from the linked industry's accepted inputs or the stop's town demand; credit `recordRuntimeDelivery` for processors/consumers and `inputStock` for legacy processors; pay only for accepted units | Removes the free-money exploit and makes chains pull cargo through |
| 2 | One production path (`CRG-xxx`) | Decide whether `core/tick.ts` keeps the legacy loop or moves to `tickRecipeState`; serve station `waiting` from recipe output stock; remove the duplicate tick/save state; migrate save version | Fixes double production and invisible stock |
| 3 | Expose all recipe inputs, outputs and by-products live (`CRG-xxx`) | Make stop supply and acceptance read recipes (`productionRecipesFor`, `recipe.inputs/outputs/byproducts`) instead of single `inputCargoId` / `outputCargoId`; update primary-input UI | Unlocks stone → steel, steel → goods, chemicals → medicine, parcels |
| 4 | Link rail, dock and airport stops to industries or hubs (`RD-xxx` / `FLT-xxx`) | Allow station/industry links for non-truck modes or require a documented hub transfer; then re-run the 3 long-haul lanes with real station rules | Makes the long-haul lanes reachable in live play |
| 5 | Wire town stops, demand and growth (`TWN-xxx`) | Mount `townStops.ts`, call `deliverToTownDemand` / `advanceTownDemand` / `growTown` from the day rollover; save town growth/demand state; show demand in `townInfo` | Turns six cargos and town deliveries into real gameplay |
| 6 | Wire contracts into live play and unlocks (`ECO-xxx` / `UI-xxx`) | Track contract progress from live deliveries, expire on day rollover, pay rewards, set `completedContracts`, add a contracts panel | Makes contract-gated vehicles unlockable |
| 7 | Wire loans and difficulty (`ECO-xxx`) | Add borrow/repay actions and daily interest at day rollover; apply difficulty start in new game and a menu selector; mount `financePanel` | Uses existing tested economy systems |
| 8 | Rebalance long-haul and chain payback (`CRG-xxx` / `QA-xxx`) | Target 5–15 minute payback for chains as well as lanes; cut the train/boat/plane profit gap (purchase cost, running cost, speed or cargo rate); raise dairy/milk pay or speed; use real `ships.ts` / `aircraft.ts` types and live build costs in `scripts/balance.ts` | Makes mode choice and chain choice a real trade-off |
| 9 | Unify payment calculation (`FLT-xxx`) | Route the legacy truck `payDelivery` through `calculatePayment` (class multiplier, suitability, freshness) or remove the legacy path after step 2 | Removes divergent payments |
| 10 | HUD chain legend from catalog links and real models (`UI-xxx` + `VIS-xxx`) | Build the legend from `INDUSTRY_CHAINS` links in `src/data/industries/catalog.ts`; add model builders for the 16 new industry models instead of reusing old ones | Players can read the 8 chains and tell industries apart |
| 11 | Wire economic cycles and industry events (`ECO-xxx` / `CRG-xxx`) | Apply `cycleCargoPayment` in payment at the current day; tick `advanceIndustryEvents` at day rollover; surface events in news | Adds time pressure and variety |
| 12 | Extend the balance harness to live constraints (`QA-xxx`) | Model multiple vehicles per supply, waiting/dwell, hub transfers, maintenance and wear; report chain payback window; add regression checks for the 5–15 minute window on chains | Keeps future tuning honest |

Suggested order: 1, 2 and 3 first (they fix the live cargo economy), then 4 and 5, then 6–8.

## 7. Appendix — commands used

```bash
bun scripts/balance.ts
bun scripts/headless.ts --seed 1 --years 1 --trucks 1
bun test tests/balance tests/cargo/CRG-014.test.ts
bun run check
```

Harness and probe outputs quoted in section 4 are from this worktree at commit `123f128`.
