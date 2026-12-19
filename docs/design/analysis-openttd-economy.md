# QA-040 — OpenTTD economy, industries and cargo chains comparison

Status: analysis report for `QA-040`. No source files were changed. This document is the only write.
Scope: OpenTTD industries, multi-input recipes and by-products, cargo payment, town growth, subsidies and contracts, compared with the current Tycoon 3D code and data.
Date: 2026-12-19.

## 1. Summary

Tycoon 3D already has a broader **content** layer than OpenTTD's base set: 19 cargos, 24 industries (8 producers, 9 processors, 7 consumers), 28 recipes, 8 named chains, 6 contracts, town demand for 4 categories and a cargo payment engine with freshness, class and suitability. Most of this is tested, but the live game is narrower than the data:

1. **The live loop uses the legacy single-input/single-output industry fields.** `src/sim/core/tick.ts` fills stations from legacy `ind.stock`, while the recipe runtime is ticked separately in `state.recipes`. Stone → steel, steel → goods, chemicals → medicine and the second outputs (chemicals, parcels) cannot run live. OpenTTD's base set supports multi-input factories (Factory takes Livestock, Grain and Steel) and multi-output primary industries (Farm makes Grain and Livestock).
2. **OpenTTD production responds to service; Tycoon 3D production does not.** In OpenTTD primary output changes monthly based on the share of cargo transported (below/above 60% and 80%); Tycoon 3D legacy production is a fixed catalog rate per tick. The Tycoon 3D industry-event module (`expand`, `shrink`, `open`, `close`, recipe change) is tested but not called from the live loop.
3. **OpenTTD cargo income has no fixed fee and uses shortest station distance plus days in transit.** Tycoon 3D adds a fixed `deliveryFee` of $140, multiplies by cargo class and vehicle suitability, and decays cargo value with cargo-specific age profiles (spoilage) before the time factor. Driven path distance is used instead of station-to-station distance.
4. **OpenTTD town growth is a service-window rule, not a per-cargo demand table.** Any cargo loaded or unloaded at up to 5 stations in town influence within 50 days accelerates growth; cities grow 2x faster; climate adds food/water conditions. Tycoon 3D instead has per-category daily demand (food, goods, fuel, mail) with growth weights 1/2/1/1, 8 growth points per building and a 0.5–1.25 growth factor. It is well tested but not wired live.
5. **OpenTTD has subsidies; Tycoon 3D has contracts.** OpenTTD offers time-limited cargo subsidies at 1.5x–4x the normal rate for one year to the first company that provides the service. Tycoon 3D has 6 contract definitions with cargo, rail-unit and sea-delivery goals, rewards and vehicle unlocks. The contract module is tested but not called from the live loop, and no subsidy system exists.
6. **The gaps are mostly wiring and rule alignment, not content authoring.** Card-sized proposals at the end fit a simple browser 3D interpretation of OpenTTD without adding new game engines or NewGRF complexity.

## 2. Sources and evidence

### 2.1 Public OpenTTD sources

| Source | URL | Used for |
|---|---|---|
| OpenTTD Wiki — Industries | https://wiki.openttd.org/en/Manual/Industries | Primary/secondary/tertiary definitions; temperate, sub-arctic, tropical and Toyland accepts/produces tables; production growth depends on the share of cargo transported away |
| OpenTTD Wiki — Game Mechanics | https://wiki.openttd.org/en/Manual/Game%20Mechanics/Main%20Page | Raw-material initial production ranges; monthly production change (default/TTD-like and smooth economy), 60%/80% service thresholds, 67%/33% and 83%/17% increase/decrease odds; delivery payment table; passenger/mail generation |
| OpenTTD Wiki — Cargo income | https://wiki.openttd.org/en/Manual/Game%20Mechanics/Cargo%20income | Income is type x amount x distance x time factor; base payment rate and Days1/Days2 constants per cargo; shortest station distance; time factor behavior; no spoilage |
| OpenTTD Wiki — Cargo | https://wiki.openttd.org/en/Manual/Cargo | Accepting agents consume cargo and pay; producing agents place cargo at nearby stations; transfer orders avoid destroying old cargo |
| OpenTTD Wiki — Production delivery | https://wiki.openttd.org/en/Manual/Production%20delivery | Produced cargo appears at a station only under delivery conditions; stations are the cargo interface |
| OpenTTD Wiki — Catchment area | https://wiki.openttd.org/en/Manual/Catchment%20area | Station catchment controls industry supply, town coverage and subsidy eligibility |
| OpenTTD Wiki — Towns | https://wiki.openttd.org/en/Manual/Towns | Town growth: slow natural growth, accelerated by loading/unloading at up to 5 stations in town influence within 50 days; climate food/water conditions; 8/8 town cargo acceptance; cities grow 2x faster; local authority rating |
| OpenTTD Wiki — Subsidy | https://wiki.openttd.org/en/Manual/Subsidy | Subsidy offer, first company to provide the service before expiry, bonus 1.5x–4x for the next year, catchment requirement, awarded subsidies no longer station-bound since r17113, Cargodist disables subsidies |
| OpenTTD Wiki — Subsidy multiplier | https://wiki.openttd.org/en/Archive/Manual/Settings/Subsidy%20multiplier | Difficulty multiplier values: 0 = 1.5x, 1 = 2.0x, 2 = 3.0x, 3 = 4.0x |
| OpenTTD Wiki — Advanced Settings: Economy | https://wiki.openttd.org/en/Archive/Manual/Settings/Advanced%20Settings/Economy | Town growth rate setting; proportion of towns that become cities; smooth economy setting |

### 2.2 Tycoon 3D evidence

| Evidence | What it shows |
|---|---|
| `src/data/cargo/catalog.ts` | 19 cargos, 5 age profiles (`dry`, `post`, `bread`, `milk`, `medicine`), 4 town demand categories with `growthPerUnit` 1/2/1/1 |
| `src/data/industries/catalog.ts` | 24 industries (8 producer, 9 processor, 7 consumer), 28 recipes, 8 chains; 2 multi-input recipes (`smelt_steel`: iron ore + stone; `make_goods`: planks + steel); 1 by-product recipe (`refine_oil`: crude oil 2 → fuel 1 + chemicals 1) |
| `src/data/industries.ts` | Legacy single-input/single-output view used by the live loop (`inputCargoId`, `outputCargoId`); 24 types map to 8 old model builders |
| `src/data/industries/chains.ts` | `PRODUCTION_CHAINS` chain data used by chain tests and balance checks |
| `src/data/costs.ts` | `ECONOMY`: delivery fee 140, time factor 0.8–1.2, drop 0.4; class multipliers; `PAYMENT_RULES`: min distance 1, suitable 1, unsuitable 0.5 |
| `src/sim/cargo/payments.ts` | Payment engine: fee + rate x units x distance x time factor, class x suitability x freshness, whole dollars |
| `src/sim/cargo/recipes.ts`, `src/sim/cargo/runtime.ts` | Recipe runtime (`state.recipes`, `state.consumerDemand`) ticked every tick by `tickIndustryRuntime` |
| `src/sim/core/tick.ts` | Live loop: legacy industry production, station fill from legacy `ind.stock`, `tickIndustryRuntime`, `advanceTruck`, `tickLiveFleet`; no town demand, growth, contract or subsidy calls |
| `src/sim/fleet/liveTick.ts` | Live stop supply reads `station.waiting` from legacy fill; hub transfer/load/sale uses `serveHubStop` |
| `src/sim/towns/demand.ts`, `growth.ts`, `rating.ts`, `stops.ts` | Town demand rates, growth points (8 per building), growth/payment factors (0.5–1.25 / 0.8–1.2), town growth and rating; no live caller outside the town modules |
| `src/sim/economy/contracts.ts`, `src/data/economy/contracts.ts` | 6 contracts: `starter_contract`, `fuel_run`, `chem_run`, `clean_fuel`, `rail_haul`, `sea_delivery`; goals cargo/rail_units/sea_deliveries; deadlines 15–30 days; rewards 2,500–14,000; vehicle unlocks |
| `src/sim/cargo/events.ts`, `src/sim/cargo/industries.ts` | Industry events (expand, shrink, open, close, recipe change) tested but not live |
| `tests/cargo/CRG-004.test.ts` | Multi-input recipes need every input and pause when one is missing; by-product recipes make main and by-product; storage caps pause production |
| `tests/cargo/CRG-005.test.ts` | Chain links match recipe inputs/outputs; each chain has a profitable route on a generated map |
| `tests/cargo/CRG-008.test.ts`, `tests/cargo/CRG-010.test.ts` | Cargo age/spoilage; cargo class multipliers; short and long trip payment |
| `tests/cargo/CRG-001.test.ts` | 19 cargos expose payment rate, class, age profile and town demand; live simulation produces 17 primary outputs and delivers 15 primary inputs |
| `tests/towns/TWN-003.test.ts`, `TWN-004.test.ts`, `TWN-005.test.ts` | Town demand rates, stock consumption, shortage, growth/rating/payment effects, mail, town rating |
| `tests/economy/ECO-006.test.ts` | Contract definitions, progress, completion reward/unlock, mode-specific goals, expiry and retry, save parsing |
| `docs/design/analysis-cargo-economy.md` | Prior CRG-024 audit of the same content layer and live wiring gaps; used as cross-check |
| Static grep on this branch | No `subsid*` matches in `src/`, `tests/` or `docs/design/`; `acceptContract`, `recordContractProgress`, `applyContractEvents`, `deliverToTownDemand`, `advanceTownDemand`, `growTown` have no live caller outside their own modules/tests |

## 3. Comparison

### 3.1 Industries and production

| Aspect | OpenTTD | Tycoon 3D today |
|---|---|---|
| Industry classes | Primary (produces without input), secondary (needs inputs), tertiary (e.g. town services/power stations); climate-dependent roster | 24 catalog industries: 8 producer, 9 processor, 7 consumer; all placed on every map (`INDUSTRY_PLAN` = all 24 ids) |
| Base-set industry count | Temperate ~12 (including Bank, Coal Mine, Factory, Farm, Forest, Iron Ore Mine, Oil Refinery, Oil Rig, Oil Wells, Power Station, Sawmill, Steel Mill) plus climate variants | 24 types, 8 legacy models |
| Production drivers | Primary production changes monthly. Default rules: 6 levels, 50% cut or 100% increase; good service (>60% transported) gives 67% chance to increase vs 33% to decrease; smooth economy adds >80% → 83%/17%. Secondary production depends on delivered inputs | Legacy loop adds a fixed catalog rate per tick to `ind.stock`; recipe runtime uses fixed per-tick recipe rates; industry events and service-based production changes are not live |
| Station interaction | Cargo appears at a station only when delivery conditions are met; a station is the cargo interface | Active truck stop linked to an industry pulls from legacy `ind.stock` up to `stopCargoCap` every tick; no station rating or service requirement in the live fill |
| Industry opening/closing/recipe change | Industry events are part of the base simulation (funded industries, closures, production changes) | `src/sim/cargo/events.ts` and `src/sim/cargo/industries.ts` implement expand/shrink/open/close/recipe change with tests (`CRG-006`), but the live tick does not call them |
| Service response | Primary industry output grows or shrinks based on transported share; poor service causes decline | No live link from delivered percentage to production; production is independent of player service |

**Gap G1 — Recipe runtime is not the live source of truth.** `tick.ts` fills stations from legacy `ind.stock`, while `tickIndustryRuntime` ticks `state.recipes` separately. Processor inputs are consumed twice (legacy `inputStock` and recipe stock), recipe output is not collected, and the two views can disagree. OpenTTD has one production model per industry; Tycoon 3D has two parallel models.
Evidence: `src/sim/core/tick.ts` lines 11–58, `src/sim/cargo/runtime.ts`, `src/data/industries.ts`, `tests/cargo/CRG-004.test.ts`, `docs/design/analysis-cargo-economy.md` §4.

**Gap G2 — No service-driven production change live.** OpenTTD production changes monthly based on the share transported (`https://wiki.openttd.org/en/Manual/Game%20Mechanics/Main%20Page#production-change`). Tycoon 3D has no live monthly production change or transport-share growth for primary industries. The data and events exist in library form only.
Evidence: `src/sim/core/tick.ts` (no production change call), `src/sim/cargo/events.ts`, `tests/cargo/CRG-006.test.ts`, `src/data/industries/catalog.ts`.

### 3.2 Multi-input recipes and by-products

| OpenTTD example (base set) | Inputs | Outputs | Tycoon 3D equivalent | Tycoon 3D live status |
|---|---|---|---|---|
| Factory (temperate) | Livestock, Grain, Steel | Goods | `make_goods`: planks + steel → goods; `build_machinery`: steel → machinery; food chains also exist | Needs steel: steel needs iron ore + stone (`smelt_steel`); stone is not loaded live because legacy steel mill has only the first input |
| Food Processing Plant (sub-arctic) | Livestock, Wheat | Food | `bake_bread`: flour → bread; dairy chain; bakery/market | Legacy path handles one input/output; multi-input consumers not live |
| Steel Mill (temperate) | Iron Ore, Coal | Steel | `smelt_steel`: iron ore + stone → steel | Multi-input recipe tested (`CRG-004`), but not live |
| Sawmill / Oil Refinery | Wood / Oil | Goods | `saw_logs`: logs → planks; `refine_oil`: crude oil 2 → fuel 1 | Planks/fuel live; `refine_oil` by-product chemicals not live |
| Farm (temperate) | Nothing | Grain, Livestock | `farm` produces grain; `dairy` produces milk | Farm produces one legacy output; second output not live |
| Oil Rig | Passengers | Oil, Passengers | No passenger cargo; fuel chain from crude oil | One primary output per producer in legacy view |
| Bank (temperate) | Valuables | Valuables | No valuables/bank chain | Not in catalog |

OpenTTD's base set has **multiple inputs** (Factory: three inputs; Food Processing: two; Steel Mill: iron ore and coal; Sweet Factory: sugar, toffee and candyfloss) and a few **multi-output** industries (Farm: grain and livestock; Oil Rig: oil and passengers; Bank turns valuables around). It does **not** have a separate "by-product recipe" category in the base set; by-products are modelled as extra output cargo on the same industry. Tycoon 3D models multi-input and by-products explicitly in data: 2 multi-input recipes and 1 by-product recipe.

Tycoon 3D catalog data (checked on this branch): `RECIPE_CATALOG` has 28 recipes; only `smelt_steel` (`iron_ore:1`, `stone:1` → `steel:1`) and `make_goods` (`planks:1`, `steel:1` → `goods:1`) have more than one input; only `refine_oil` (`crude_oil:2` → `fuel:1`, by-product `chemicals:1`) has by-products. `INDUSTRY_CATALOG` has 24 industries; `INDUSTRY_CHAINS` has 8 chains (`food`, `dairy`, `timber`, `manufacturing`, `goods`, `fuel`, `medicine`, `mail`).

**Gap G3 — Multi-input and by-product recipes cannot run in the live game.** OpenTTD's core factory chains depend on several inputs arriving at one industry. Tycoon 3D's legacy live view (`inputCargoId`/`outputCargoId`) exposes only one input and one output, so `stone → steel`, `steel → goods`, `chemicals → medicine` and the second outputs are unreachable live even though `CRG-004` proves the recipe engine handles them.
Evidence: `src/data/industries/catalog.ts` (`RECIPE_CATALOG`), `src/data/industries.ts`, `src/sim/core/tick.ts`, `src/sim/fleet/liveTick.ts` (`localSupplyAt`), `tests/cargo/CRG-004.test.ts` ("multi-input recipes need every input...", "by-product recipes make the main output and the by-product").

### 3.3 Cargo payment

| Aspect | OpenTTD | Tycoon 3D |
|---|---|---|
| Core formula | `income = cargo payment rate x amount x distance x time factor` (four factors: type, amount, distance, days in transit) | `base = deliveryFee + payRate x units x distance x timeFactor`; `payment = round(base x class x suitability x freshness)` |
| Fixed fee | None; income starts from the per-cargo base payment rate | $140 `ECONOMY.deliveryFee` on every delivery (keeps short routes viable) |
| Base rates | Per-cargo table (e.g. Coal 5916, Grain 4778, Goods 6144, Food 5688, Passengers 3185, Mail 4550, Valuables 7509) with per-cargo Days1/Days2 thresholds | Per-cargo `payRatePerUnitPerTile` in `CARGO_CATALOG` (e.g. grain 1.45, flour 2.15, bread 3.15, logs 1.35) |
| Distance basis | Shortest (Manhattan) distance between origin and destination stations, not the route driven | Total tiles driven across all legs since the cargo left its source, including hub legs (`costs.ts` comments, `payments.ts`) |
| Time factor | Derived from days in transit relative to vehicle speed; early delivery pays more, late delivery less; wiki graph shows strong speed effect until ~50 km/h, then logarithmic | Trip time vs ideal time at vehicle top speed; linear factor from 1.2 down to 0.8, dropping 0.4 per 100% extra lateness |
| Freshness / spoilage | No spoilage; only transit time matters | Cargo age profiles (`dry`, `post`, `bread`, `milk`, `medicine`) reduce value above `freshDays` and spoil to zero at `spoilDays`; `freshnessFactor` multiplies payment |
| Vehicle suitability / class | Not in base payment; vehicle speed and capacity matter instead | `CARGO_CLASS_PAY_MULTIPLIERS` (general 1, bulk 0.9, liquid 1.05, chilled 1.2, heavy 1.1, mail 1.15) and suitability multiplier (1 suitable, 0.5 unsuitable) |
| Transfer / hub storage | Transfer keeps cargo alive; loading and unloading at the destination pays; same-type accept/produce destroys old cargo unless transferred | `serveHubStop` pays only on accepted final sale; transfers and loads pay 0; transport time includes hub storage ticks; live arrival currently accepts any cargo unless `acceptFromVehicle` restricts it |
| Player feedback | In-game "Cargo payment rates" graph/table shows rates per cargo over distance/speed | `PaymentResult` exposes breakdown fields (`timeFactor`, `classMultiplier`, `suitabilityMultiplier`, `freshnessFactor`) for UI, but no consolidated player-facing cargo payment rate chart was found in live UI wiring |

**Gap G4 — The payment model diverges from OpenTTD in ways players can feel.** Tycoon 3D's fixed fee, driven-path distance, class multiplier, suitability penalty and freshness/spoilage are richer than OpenTTD's four-factor model, but the differences are not explained in one place and some double-count time (time factor and freshness). The live UI lacks a single "what pays well" rate table like OpenTTD's cargo payment rates screen.
Evidence: `src/data/costs.ts`, `src/sim/cargo/payments.ts`, `src/data/cargo/catalog.ts`, `tests/cargo/CRG-008.test.ts`, `tests/cargo/CRG-010.test.ts`; OpenTTD: `https://wiki.openttd.org/en/Manual/Game%20Mechanics/Cargo%20income`.

**Gap G5 — Transfer/load orders and same-stop acceptance need clearer guard rails.** OpenTTD cargo is only destroyed at accepting industries/towns; transfer orders exist exactly to preserve cargo through a hub. Tycoon 3D's library `serveHubStop` supports `transfer` and `acceptFromVehicle`, and the live tick passes `acceptFromVehicle: isDwell ? [] : null` on arrival. That allows a loaded vehicle arriving with a `load`/`full` order to sell cargo at a stop before loading, which is why the `QA-038` probe needed an explicit load-only stop. The money invariant holds (no duplicate booking), but the order semantics are easy to misuse.
Evidence: `src/sim/fleet/transfer.ts` (`serveHubStop` unload block), `src/sim/fleet/liveTick.ts` (`serveLiveStop`), `tests/sim/exploitProbes.test.ts` (QA-038 partial-load probe), OpenTTD: `https://wiki.openttd.org/en/Manual/Cargo` and `https://wiki.openttd.org/en/Manual/Orders` (transfer orders).

### 3.4 Town growth

| Aspect | OpenTTD | Tycoon 3D |
|---|---|---|
| Growth trigger | Towns grow slowly without service. Growth accelerates when at least 1 unit of cargo is loaded or unloaded at up to 5 stations in town influence within a 50-day period. Cargo type does not matter | Town demand for 4 categories: food, goods, fuel, mail. Daily demand rates by town kind: village 2/1/1/1, town 4/2/2/2, city 8/4/4/3. Each delivered unit gives growth points (`growthPerUnit`: food 1, goods 2, fuel 1, mail 1) |
| Growth cost | New buildings appear next to town roads; road space and town road network can limit growth | `TOWN_GROWTH_RULES.growthPointsPerBuilding = 8`; buildings placed via `growTown`; growth factor 0.5–1.25 from demand satisfaction |
| Cities | Cities are larger and grow 2x faster than regular towns | Town kinds exist (village/town/city) and demand rates scale with kind, but there is no 2x city growth multiplier in `growTown` |
| Cargo acceptance | Town buildings must accept 8/8 of a cargo (e.g. Goods or Food) before the station accepts it; climate adds food/water delivery conditions in Sub-Arctic/Sub-Tropical | Demand categories map directly from cargos (`townDemand` on `CARGO_CATALOG`); no town acceptance threshold, no climate conditions |
| Rating / authority | Company rating with local authority affected by trees, destruction, abandoned stations, service; station rating affects supply and payment | `src/sim/towns/rating.ts` models service frequency, reliability and unmet demand with tests (`TWN-005`); `src/sim/towns/demand.ts` has lifetime + last-day satisfaction rating and payment factor 0.8–1.2 |
| Live wiring | Core simulation rule | `deliverToTownDemand`, `advanceTownDemand`, `growTown`, `saveTownGrowth` have no live caller outside their own modules/tests; `src/sim/core/tick.ts` does not call them |
| Town info UI | Town window shows growth, rating, cargo acceptance | `townInfo.ts` is reachable from selection, but demand/growth live state is not advanced |

**Gap G6 — Town growth is tested but not live, and the rule shape differs from OpenTTD.** The per-category demand model is a reasonable browser-game interpretation, but until it is wired into deliveries and day rollover, towns never grow from player service. If OpenTTD parity is desired, add a simple service-window bonus (any cargo, 5 stations, 50 days) or document the demand model as a deliberate variant. Cities growing 2x faster is a low-cost rule to add.
Evidence: `src/sim/towns/demand.ts` (`TOWN_DEMAND_RATES`, `deliverToTownDemand`, `advanceTownDemand`), `src/sim/towns/growth.ts` (`TOWN_GROWTH_RULES`, `growTown`), `tests/towns/TWN-003.test.ts`, `tests/towns/TWN-004.test.ts`, `tests/towns/TWN-005.test.ts`, `src/sim/core/tick.ts`; OpenTTD: `https://wiki.openttd.org/en/Manual/Towns`.

### 3.5 Subsidies and contracts

| Aspect | OpenTTD | Tycoon 3D |
|---|---|---|
| Mechanism | Transport Subsidy offered by the Local Authority via newspaper: move a designated cargo from location A to location B | Contracts offered from 6 definitions; accepted by the player/UI, with deadline and reward |
| Reward | Bonus rate on that service for the next year: 1.5x (difficulty 0) to 4x (difficulty 3); awarded subsidies are not bound to a specific station since r17113, only catchment coverage matters | Fixed cash rewards 2,500–14,000; some contracts unlock vehicle types (`fuel_tanker`, `chem_tanker`, `e_tanker`); completion may also unlock vehicle types via `completedContracts` |
| Eligibility / claiming | First company to provide the described service before the expiration date is awarded the subsidy; Cargodist disables subsidies; station catchment must cover a town house or industry tile | Goals: `cargo` (cargo id + units), `rail_units` (units by train), `sea_deliveries` (boat delivery count); deadlines 15–30 days; no competition between companies in the contract module |
| Failure / retry | Offer expires; awarded subsidy ends after its period | Active contract expires at deadline and fails; failed contracts can be retried; completed contracts cannot be accepted again |
| Live wiring | Core simulation feature on the Subsidies screen | `acceptContract`, `recordContractProgress`, `applyContractEvents`, `expireContracts` are tested in `ECO-006` but have no live caller inside `src/` outside the contracts module; no subsidy system exists (grep for `subsid` finds no source/tests) |
| UI / save | Subsidies window lists available and awarded subsidies with dates | Contract state has save/parse/normalize functions and tests; no live contract panel wiring found in `src/main.ts` / panels |

**Gap G7 — Contracts are library-only; subsidies are absent.** Tycoon 3D chose contracts with deadlines, rewards and vehicle unlocks instead of OpenTTD's time-limited bonus-rate subsidies. Both serve the "guided early goal" role. The contract module is ready, tested and data-driven, but the live game does not offer, track, expire or reward contracts. There is no subsidy or bonus-rate mechanic at all.
Evidence: `src/data/economy/contracts.ts`, `src/sim/economy/contracts.ts`, `tests/economy/ECO-006.test.ts`, grep for `subsid`; OpenTTD: `https://wiki.openttd.org/en/Manual/Subsidy`, `https://wiki.openttd.org/en/Archive/Manual/Settings/Subsidy%20multiplier`.

## 4. Gap list

| ID | Gap | OpenTTD source | Tycoon 3D evidence | Impact |
|---|---|---|---|---|
| G1 | Recipe runtime not the live production source; legacy single-input/output path fills stations | https://wiki.openttd.org/en/Manual/Industries | `src/sim/core/tick.ts`, `src/sim/cargo/runtime.ts`, `src/data/industries.ts` | Missing live chains, double input consumption, invisible recipe stock |
| G2 | No live service-driven production change for primary industries | https://wiki.openttd.org/en/Manual/Game%20Mechanics/Main%20Page | `src/sim/core/tick.ts`, `src/sim/cargo/events.ts`, `tests/cargo/CRG-006.test.ts` | Player service does not grow or shrink industry output |
| G3 | Multi-input recipes and by-products cannot run live | https://wiki.openttd.org/en/Manual/Industries | `src/data/industries/catalog.ts`, `src/data/industries.ts`, `src/sim/fleet/liveTick.ts`, `tests/cargo/CRG-004.test.ts` | Steel–goods, chemicals–medicine and secondary outputs unreachable |
| G4 | Payment model differs from OpenTTD and lacks one rate chart in live UI | https://wiki.openttd.org/en/Manual/Game%20Mechanics/Cargo%20income | `src/data/costs.ts`, `src/sim/cargo/payments.ts`, `tests/cargo/CRG-008.test.ts`, `tests/cargo/CRG-010.test.ts` | Players cannot easily compare cargo profitability |
| G5 | Load/full orders arriving with cargo can sell at the stop unless acceptance is restricted | https://wiki.openttd.org/en/Manual/Cargo | `src/sim/fleet/transfer.ts`, `src/sim/fleet/liveTick.ts`, `tests/sim/exploitProbes.test.ts` | Order semantics are surprising; risk of unintended sales |
| G6 | Town demand/growth library not wired live; no 2x city growth or 5-station/50-day service window | https://wiki.openttd.org/en/Manual/Towns | `src/sim/towns/demand.ts`, `src/sim/towns/growth.ts`, `tests/towns/TWN-003.test.ts`–`TWN-005.test.ts` | Towns never grow from live service |
| G7 | Contract library not wired live; no subsidy or bonus-rate offer system | https://wiki.openttd.org/en/Manual/Subsidy | `src/sim/economy/contracts.ts`, `tests/economy/ECO-006.test.ts`; no `subsid` source | Guided goals and bonus incentives are dead content |

## 5. Card-sized proposals

These proposals fit a simple browser 3D interpretation of OpenTTD. They reuse existing modules and data and do not require NewGRF, multiplayer, climate variants or a full economy rewrite.

| # | Proposal | Lane / size | Write paths | Acceptance |
|---|---|---|---|---|
| P1 | **Make recipes the live production source** | fleet+sim / M / integration | `src/sim/core/tick.ts`, `src/sim/fleet/liveTick.ts`, `src/data/industries/catalog.ts`, `tests/cargo/`, `tests/integration/liveLoop.test.ts` | Live station fill and live stop supply read recipe inputs/outputs/by-products end to end; legacy `ind.stock` path is removed or reduced to a cache; 19 cargos still produce and are consumed; 3-step chain grain → flour → bread and a multi-input chain (iron ore + stone → steel → goods) deliver and pay in a live-loop test |
| P2 | **Expose multi-input and by-product recipes in the UI and live economy** | ui+cargo / M / integration | `src/ui/panels/` industry panel/detail, `src/ui/selection.ts`, `tests/ui/`, `tests/cargo/CRG-004.test.ts` | Industry panel lists all recipe inputs, outputs and by-products; missing input shows a clear "waiting for X" state; by-product chemicals can be loaded and sold in a live tick test |
| P3 | **Add monthly service-driven production change (simplified OpenTTD rule)** | sim / M / no integration | `src/sim/cargo/events.ts`, `src/sim/core/tick.ts`, `tests/cargo/CRG-006.test.ts`, `tests/sim/` | Once per 30 game days, primary industry production changes by a bounded step; transported share below 60% biases down, above 60% biases up; seeded/deterministic; existing industries without the event field keep the fixed rate; save validates |
| P4 | **Add a cargo payment rate chart to the finance/profit UI** | ui / S / integration | `src/ui/panels/` economy/finance panel, `src/ui/panels/topBar.ts` or help, `tests/ui/` | A panel lists each cargo's base rate, class multiplier, age profile and an example payment for short/medium/long trips using `PaymentResult`; values match `CARGO_CATALOG` and `calculatePayment` for test inputs |
| P5 | **Clarify load/full stop acceptance** | fleet / S / integration | `src/sim/fleet/liveTick.ts`, `src/sim/fleet/transfer.ts`, `tests/sim/fleet/`, `tests/sim/exploitProbes.test.ts` | A route order `load`/`full` at a non-unload stop does not sell carried cargo; explicit `noLoad`/unload orders sell; QA-038 probes still pass without `acceptFromVehicle: []` workarounds; document the rule in order help text |
| P6 | **Wire town demand and growth into the live loop** | sim+ui / M / integration | `src/sim/core/tick.ts`, `src/sim/fleet/liveTick.ts`, `src/sim/towns/demand.ts`, `src/sim/towns/growth.ts`, `src/ui/panels/townInfo.ts`, `tests/towns/` | Live delivery to a town-linked stop records demand stock; day rollover advances demand, grows towns, adds buildings and updates growth/payment factors; city kind grows 2x faster; save/load keeps state; TWN-003..005 still pass |
| P7 | **Add a simple OpenTTD-style subsidy offer board** | economy+ui / S / integration | `src/data/economy/subsidies.ts` (new), `src/sim/economy/subsidies.ts` (new), `src/sim/core/tick.ts`, `src/ui/panels/`, `tests/economy/` | Deterministic seeded offers: cargo, origin stop/industry, destination, expiry day, bonus multiplier 1.5x–4x; first qualifying delivery before expiry awards the bonus for 30 days; bonus multiplies `calculatePayment` income only; UI lists offers and active awards; save validates; no subsidy when Cargodist-like mode is enabled |
| P8 | **Wire contracts live: offer, track, expire, pay and unlock** | economy+ui / M / integration | `src/sim/economy/contracts.ts`, `src/sim/core/tick.ts`, `src/sim/fleet/liveTick.ts`, `src/ui/panels/`, `tests/economy/ECO-006.test.ts`, `tests/ui/` | Player can accept a contract from a panel; live deliveries advance cargo/rail/sea goals; completion pays reward to ledger, adds `completedContracts` and unlocks the vehicle type; expiry fails active contract and allows retry; state saves/loads; ECO-006 still passes |

Priority order for a browser 3D game: **P1** (unlocks all existing content), **P4** (makes the economy readable), **P5** (removes an order trap), **P6** (makes towns feel alive), **P8** (guided goals), **P3** (long-term industry dynamism), **P7** (subsidy alternative to contracts), **P2** (UI polish for multi-input recipes).

## 6. Verification

- This card is documentation only. No files under `src/` or `tests/` were changed.
- Data counts in this report were measured on the card branch with a Bun import of `src/data/cargo/catalog.ts` and `src/data/industries/catalog.ts` (19 cargos, 24 industries, 28 recipes, 8 chains; 2 multi-input recipes; 1 by-product recipe).
- Live-wiring claims were checked with grep on the card branch (`src/sim/core/tick.ts`, callers of town, contract and subsidy symbols).
- Test references are existing tests in `tests/cargo/`, `tests/towns/`, `tests/economy/` and `tests/sim/exploitProbes.test.ts`.
- Gate result is recorded on the board card submission note (the repository fast gate still has the two known `AUD-031` full-suite failures that reproduce on `main`; this documentation change does not touch them).
