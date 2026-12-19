# QA-047 — OpenTTD economy and balance reference

Status: analysis report for `QA-047`. No source files were changed.
Scope: OpenTTD cargo payment curve rules and constants, vehicle purchase and running costs, speeds, capacities and reliability, loans, interest, company value and difficulty defaults, compared with the Tycoon 3D data files and simulation formulas.

## 1. Summary

OpenTTD and Tycoon 3D run on almost the same clock. One OpenTTD game day is 74 ticks × 27 ms = 1.998 s, and one 365-day year is 729.3 s = **12.15 real minutes** at 1× speed. One Tycoon 3D game day is 20 ticks at 10 ticks/s = 2.0 s, and one year is **12.17 real minutes** at 1×. The two games therefore differ in their economy rules, not in their real-time pace.

The main differences found:

- **Payment shape.** OpenTTD pays `initial_payment × distance × time_factor × units`, with no fixed fee. The time factor is 255 (full rate) through `Days1` transit periods, then falls by 1 per period until it reaches 31 (12.2% of full rate), then follows a reciprocal tail that approaches zero. Tycoon 3D pays a fixed **$140** fee plus `payRate × units × tiles × timeFactor`, where the time factor is clamped to **0.8–1.2** (never below 80%), then multiplies by cargo class (0.9–1.2), suitability (1 or 0.5) and freshness (1 down to 0).
- **Short trips pay much more in Tycoon 3D.** On an 18-tile coal run, a full Small Truck load ($3,000 truck) pays $369 = **12.3%** of the truck price. A full Balogh Coal Truck load in OpenTTD (£4,429 truck) pays £258 = **5.8%** of the truck price. On a 90-tile run the gap closes: Tycoon 3D pays 30.4% of a Quarry Tipper's price per load, OpenTTD pays 29.2% of a Balogh's price for a full load.
- **Late delivery is punished very differently.** Tycoon 3D sets the time factor floor at 0.8, so a late trip loses at most one third of the time part of the fare; only spoilable cargo loses more through freshness. Milk on a normal 18-tile Small Truck trip (82 ticks = 4.1 game days) loses **77%** of its pay to freshness ($143 instead of $635). OpenTTD food on a 10-unit, 18-tile trip still pays £123 of £124 after 5 game days (about 1% loss); its late penalty builds slowly over many minutes.
- **Running costs are 2.0–2.6× higher relative to purchase price.** Default OpenTTD running costs are **7.5–10.0%** of purchase price per game year (Balogh truck 9.5%, Kirby Paul Tank 10.0%, MPS Oil Tanker 7.5%, Sampson U52 8.3%). Tycoon 3D era-1 vehicles are **14.6–24.3%** per game year (Small Truck $730/$3,000 = 24.3%, Sky Hopper $2,555/$12,000 = 21.3%, Yard Shunter + 3 wagons $3,102.50/$14,600 = 21.3%, River Barge 18.3%, Harbour Tanker 14.6%).
- **Loans work in opposite directions.** OpenTTD starts every company with a **£100,000 loan** as its starting cash, can borrow up to **£300,000** at **2%/year**, and charges interest on negative cash too. Tycoon 3D starts with $50,000 cash and no debt; its loan module (not live yet) allows at most **$20,000** debt at **0.1%/day = 36.5%/year** simple. A $10,000 Tycoon 3D loan costs $3,650/year; a £10,000 OpenTTD loan costs £200/year. On the normal difficulty, a maxed $20,000 loan costs $20/day — 10× the Small Truck's running cost and 44% of the $45.45/day net of the harness's starter grain lane.
- **Company value.** OpenTTD counts assets + cash − loan, where vehicles count at **1.5×** current depreciated value and each station facility adds about £2,500. Tycoon 3D's `companyValueBreakdown` counts cash + resale (at most purchase price, never below 25%) + caller-supplied infrastructure + caller-supplied contracts − debt, and has **no live caller**. The two company-value-gated aircraft and boat types ($2M and $5M) read cash + fleet resale only.
- **Progression gates.** OpenTTD gates engines by introduction year and price only. Tycoon 3D gates 77 unique vehicle types by year, milestones and contracts, starting with 7 starter types (Small Truck + 6 rail wagons). With empty milestones only 12 types open by 2015; with all milestones met 74 of 77 open by 2015. Five contract-listed types (`fuel_tanker`, `chem_tanker`, `e_tanker`, `harbour_tanker`, `product_tanker`) unlock by year alone because their milestone list is empty — the contract is decorative. Three types stay locked even with all milestones below their thresholds: `long_jet` and `container_liner` ($2M company value) and `e_jet` ($5M). No vehicle is introduced after 2015.
- **Balance harness infrastructure does not match live build costs** except on the truck lane. The train lane assumes $1,500/tile track against live $80/tile + $30/grade; with live rail costs the same $944/day net pays back the $39,000–$46,200 upfront in **1.4–1.6 minutes**, far below the 5–15 minute target. The boat and plane lanes use hard-coded reference types (`balance_coaster` $28,000 and `balance_feeder_plane` $45,000) that are not in the live roster (`coastal_freighter` $38,000 needs two $14,000 cargo harbours; `sky_hopper` $12,000 needs two $6,000 airstrips).
- **Road upkeep is defined but never charged**, and the harness ignores it. An 18-tile dirt road costs $3,600 to build and $2,628/year to keep ($7.2/day). Charged against the harness's starter lane, payback would rise from 5.1 to 6.1 minutes on dirt, 8.5 minutes on paved ($18/day), and **39.9 minutes on highway** ($39.6/day), where the route would no longer be viable.
- **Contracts and the balance harness are library-only parts of the economy.** Contracts are not live. Their deadlines are very short for actual map production: the starter contract asks for 40 grain in 15 days, but the one farm on a standard map makes 1.5 grain/day (22.5 in 15 days); `fuel_run` asks for 120 fuel in 20 days, but the one refinery makes 0.75 fuel/day (15 in 20 days).

Card-sized proposals are in section 7.

## 2. Sources and method

### 2.1 Public OpenTTD sources

OpenTTD facts come from the current `master` source and the official wiki (read 2026-12-19):

| Topic | Source URL |
|---|---|
| Cargo income rules and worked examples | https://wiki.openttd.org/en/Manual/Game%20Mechanics/Cargo%20income |
| Cargo payment constants (`initial_payment`, `transit_periods`) | https://github.com/OpenTTD/OpenTTD/blob/master/src/table/cargo_const.h |
| Payment formula, inflation, interest, company value, bankruptcy | https://github.com/OpenTTD/OpenTTD/blob/master/src/economy.cpp |
| Economy constants (`LOAN_INTERVAL`, `INITIAL_LOAN`, `MAX_LOAN_LIMIT`) | https://github.com/OpenTTD/OpenTTD/blob/master/src/economy_type.h |
| Price bases (purchase and running cost foundations) | https://github.com/OpenTTD/OpenTTD/blob/master/src/table/pricebase.h |
| Engine cost and running-cost factors | https://github.com/OpenTTD/OpenTTD/blob/master/src/table/engines.h |
| Engine cost, running cost, reliability initialisation | https://github.com/OpenTTD/OpenTTD/blob/master/src/engine.cpp |
| Service, reliability decay, breakdown chance | https://github.com/OpenTTD/OpenTTD/blob/master/src/vehicle.cpp |
| Default difficulty settings | https://github.com/OpenTTD/OpenTTD/blob/master/src/table/settings/difficulty_settings.ini |
| Default economy settings (cargo aging, inflation, town growth) | https://github.com/OpenTTD/OpenTTD/blob/master/src/table/settings/economy_settings.ini |
| Company start loan, maximum loan, loan commands | https://github.com/OpenTTD/OpenTTD/blob/master/src/company_cmd.cpp |
| Timekeeping (74 ticks/day, 27 ms/tick, year length) | https://www.openttd.org/news/2024/03/23/timekeeping |
| Game mechanics (production, speeds, town growth) | https://wiki.openttd.org/en/Manual/Game%20Mechanics |
| Economy and inflation overview | https://wiki.openttd.org/en/Manual/Economy |
| Towns and town growth | https://wiki.openttd.org/en/Manual/Towns |
| Road vehicle list (Balogh Coal Truck) | https://wiki.openttd.org/en/Manual/Base%20Set/Road%20Vehicles/List%20of%20All%20Road%20Vehicles |
| Coal truck page (capacity, speed) | https://wiki.openttd.org/en/Manual/Base%20Set/Road%20Vehicles/Coal%20Trucks |
| Train comparison (Kirby Paul Tank) | https://wiki.openttd.org/en/Manual/Base%20Set/Trains/Train%20Comparison |
| Kirby Paul Tank page | https://wiki.openttd.org/en/Manual/Base%20Set/Trains/Kirby%20Paul%20Tank |
| Ship comparison (MPS Oil Tanker) | https://wiki.openttd.org/en/Manual/Base%20Set/Ships/Ship%20Comparison |
| MPS Oil Tanker page | https://wiki.openttd.org/en/Manual/Base%20Set/Ships/MPS%20Oil%20Tanker |
| Air comparison (Sampson U52) | https://wiki.openttd.org/en/Manual/Base%20Set/Aircraft/Air%20Comparison |
| Sampson U52 page | https://wiki.openttd.org/en/Manual/Base%20Set/Aircraft/Sampson%20U52 |
| Ticks header (`DAY_TICKS`) | https://github.com/OpenTTD/OpenTTD/blob/master/src/timer/timer_game_tick.h |

Notes on source reliability:

- The current `economy.cpp` has **no 0.04 constant** and **no hard maximum cargo age**. The time factor falls linearly to 31, then switches to a reciprocal tail that approaches zero. Older wiki text that says "never less than 31" or "0.4% per day" describes an earlier model.
- The wiki Base Set pages show Balogh Coal Truck at £4,428 (source arithmetic £4,429) and MPS Oil Tanker at £30,465 (source arithmetic £30,468). The running costs match exactly. The small gap is a wiki snapshot or rounding difference.
- The archived Easy/Medium/Hard preset table (max loan £300k/£150k/£100k, interest 2%/3%/4%) is historical. Current defaults come from `difficulty_settings.ini`.
- Breakdown frequency under the default **Reduced** setting is derived from the `vehicle.cpp` formula: the counter rises by 1 per travel day plus 25 with 4% chance (average 2/day), and Reduced adds about 40 percentage points to the reliability used for the lookup. At displayed reliability ≥ 60% this gives roughly 125–130 travel days per breakdown (≈ 4.2 real minutes at 1×); at 40% roughly 50–55 days. This is a derived estimate, not a fixed published rate.

### 2.2 Tycoon 3D sources and probes

Tycoon 3D facts come from these files on card branch `card/QA-047-agent-a3` (base `main` at `1f2095d`):

| Topic | Files |
|---|---|
| Clock, start money, dwell, stop cap | `src/data/settings.ts`, `src/sim/date.ts` |
| Payment formula and constants | `src/data/costs.ts`, `src/sim/cargo/payments.ts`, `src/sim/core/systems.ts` (`payDelivery`) |
| Live fleet payment, running cost, day rollover | `src/sim/fleet/liveTick.ts` |
| Cargo data and age profiles | `src/data/cargo/catalog.ts`, `src/data/cargo/stage1.ts`, `src/data/cargo/stage2.ts` |
| Vehicle rosters | `src/data/vehicles/{stage1,stage2,stage3,railRoster,ships,aircraft,types,stats}.ts`, `src/data/truckTypes.ts` |
| Unlock rules and milestones | `src/data/vehicles/*.ts` (`unlock` fields), `src/sim/unlocks/rules.ts`, `src/sim/unlocks/milestones.ts`, `src/sim/fleet/milestoneHooks.ts`, `src/sim/fleet/liveTick.ts` |
| Build costs and upkeep | `src/data/costs.ts`, `src/data/roads.ts`, `src/sim/rail/graph.ts`, `src/sim/rail/stations.ts`, `src/sim/water/docks.ts`, `src/sim/air/airports.ts`, `src/sim/roads/maintenance.ts`, `src/sim/roads/surfaces.ts` |
| Wear, service, reliability | `src/sim/fleet/service.ts` |
| Resale, loans, difficulty, company value | `src/sim/economy/{resale,loans,difficulty,companyValue}.ts`, `src/data/economy/difficulty.ts`, `src/ui/panels/financePanel.ts` |
| Contracts and cycles | `src/data/economy/contracts.ts`, `src/sim/economy/{contracts,cycles}.ts` |
| Balance harness | `scripts/balance.ts`, `src/data/vehicles/balance.ts` |
| Live wiring | `src/main.ts`, `src/sim/core/tick.ts`, `src/sim/simulation.ts` |

Commands and probes run for this report:

- `bun scripts/balance.ts` (exit 0, "Failures: none").
- `bun scripts/headless.ts --seed 1 --years 1 --trucks 1` (seed 1, 365 days, 1 truck: 32 deliveries, income $15,529, final money $56,399).
- A read-only probe script in the system temp folder imported the current data modules to count unlock states and compute payments. It was deleted after use. Probe output is quoted in sections 4 and 5.
- `bun run check` result is in section 8.

## 3. OpenTTD reference

### 3.1 Clock and production cadence

- 1 game day = **74 ticks** × **27 ms** = **1.998 s** at normal speed.
- 1 30-day month = 59.94 s; 1 365-day year = 729.3 s = **12.15 minutes** at 1×.
- Production events happen every 256 ticks (6.912 s), 8 or 9 times per game month. A game month is therefore about one real minute at 1×.
- A newly generated coal mine produces **56–176 t/month**; under the default Smooth economy a base-15 mine produces 15 × 8 or 9 = **120–135 t/month**.
- Cargo payment "days" (`Days1`, `Days2`) are **transit periods of 185 ticks = 2.5 game days = 4.995 s**, not calendar days.
- Cargo waiting at a station does not age; only time spent loaded on a vehicle counts.

Sources: [timekeeping article](https://www.openttd.org/news/2024/03/23/timekeeping), [Game Mechanics](https://wiki.openttd.org/en/Manual/Game%20Mechanics), [Cargo income](https://wiki.openttd.org/en/Manual/Game%20Mechanics/Cargo%20income), [timer_game_tick.h](https://github.com/OpenTTD/OpenTTD/blob/master/src/timer/timer_game_tick.h).

### 3.2 Cargo payment formula

From [`GetTransportedGoodsIncome()`](https://github.com/OpenTTD/OpenTTD/blob/master/src/economy.cpp):

```text
current_payment = (initial_payment * inflation_payment) >> 16

u1 = max(t - Days1, 0)
u2 = max(u1 - Days2, 0)

M = 31 - 255
if Days2 > 224: M += t - Days1
else:            M += 2 * (t - Days1) - Days2

if M <= 0:
    TF = max(255 - u1 - u2, 31)
    income = (current_payment * distance * TF * units) >> 21
else:
    TF_fixed = max((2 * 31 * 16 * 16) / (M + 2 * 16), 1)   // 4 fractional bits
    income = (current_payment * distance * TF_fixed * units) >> (21 + 4)
```

Here `t` is the number of transit periods (each 185 ticks) since pickup, `distance` is the Manhattan distance between origin and destination stations in tiles, and `units` is the cargo amount.

Key properties:

- **Plateau, not a bonus.** Up to `Days1` periods the time factor is 255. There is no early-delivery bonus above 100%.
- **Slow decay after the plateau.** After `Days1`, the factor drops by 1 per 2.5-day period (about 0.4% per day on the 255 scale). After `Days2`, it drops by 2 per period.
- **Long tail.** Once the linear factor reaches 31 (12.2% of full), the formula switches to a reciprocal tail that heads toward zero. There is no fixed maximum cargo age and no exact zero payment at 31/255.
- **Distance is linear** with no fixed fee. Doubling distance doubles pay for the same trip time factor and amount.
- **Examples** (coal, base 5916, `Days1` 7, `Days2` 255, 20 units, 18 tiles, zero inflation):

| Transit periods `t` | Game days | Time factor | Payment |
|---:|---:|---:|---:|
| 0 | 0 | 255 | £258 |
| 7 | 17.5 | 255 | £258 |
| 10 | 25 | 252 | £255 |
| 40 | 100 | 222 | £225 |
| 120 | 300 | 142 | £144 |
| 300 | 750 | tail | £9 |

- **Inflation is optional and off by default** per the wiki. When enabled, it is tied to the initial interest rate: cost inflation = initial interest (2–4%), cargo-payment inflation = one point lower (1–3%). Inflation is held in fixed point and updated monthly; cargo payment rates scale with `inflation_payment >> 16`, prices and the maximum loan scale with `inflation_prices >> 16`.
- The expert setting `economy.cargo_aging_rate` (default 100%, range 0–250% at 110%), if changed, scales the period count.

Sources: [Cargo income](https://wiki.openttd.org/en/Manual/Game%20Mechanics/Cargo%20income), [cargo_const.h](https://github.com/OpenTTD/OpenTTD/blob/master/src/table/cargo_const.h), [economy.cpp](https://github.com/OpenTTD/OpenTTD/blob/master/src/economy.cpp), [economy_settings.ini](https://github.com/OpenTTD/OpenTTD/blob/master/src/table/settings/economy_settings.ini), [Economy](https://wiki.openttd.org/en/Manual/Economy).

### 3.3 Cargo delivery-time constants

The full 32-cargo table is in [Appendix A](#appendix-a-openttd-cargo-payment-constants-32-cargos). A short excerpt of the common temperates:

| Cargo | Base payment | Days1 (periods) | Days2 (periods) | Full-rate window (`Days1` × 4.995 s) |
|---|---:|---:|---:|---:|
| Coal | 5916 | 7 | 255 | 35 s |
| Grain | 4778 | 4 | 40 | 20 s |
| Wheat / Maize | 4778 | 4 | 40 | 20 s |
| Food | 5688 | 0 | 30 | 0 s |
| Goods | 6144 | 5 | 28 | 25 s |
| Mail | 4550 | 20 | 90 | 100 s |
| Oil (temperate) | 4437 | 25 | 255 | 125 s |
| Iron Ore | 5120 | 9 | 255 | 45 s |
| Steel | 5688 | 7 | 255 | 35 s |
| Wood | 5005 | 15 | 255 | 75 s |
| Passengers | 3185 | 0 | 24 | 0 s |
| Valuables | 7509 | 1 | 32 | 5 s |

### 3.4 Vehicle purchase and running costs

Formula from [`Engine::GetCost()`, `Engine::GetRunningCost()`](https://github.com/OpenTTD/OpenTTD/blob/master/src/engine.cpp), [`pricebase.h`](https://github.com/OpenTTD/OpenTTD/blob/master/src/table/pricebase.h) and [`RecomputePrices()`](https://github.com/OpenTTD/OpenTTD/blob/master/src/economy.cpp):

```text
cost = (base_price × difficulty_factor × inflation_prices / 65536 × engine_cost_factor) >> 8
```

- Difficulty factors for construction and vehicle cost: Low 6/8 (0.75), Medium 8/8 (1.00), High 9/8 (1.125).
- Base purchase prices before difficulty and inflation:

| Asset | Base price |
|---|---:|
| Train locomotive | 400,000 |
| Wagon | 2,000 |
| Road vehicle | 14,000 |
| Ship | 65,000 |
| Aircraft | 700,000 |

- Base yearly running costs before difficulty and inflation:

| Class | Base running cost |
|---|---:|
| Train: steam / diesel / electric | 5,600 / 5,200 / 4,800 |
| Road vehicle | 1,600 |
| Ship | 5,600 |
| Aircraft | 9,600 |

- Running cost is a **yearly** figure and is charged prorated per economy day (`GetRunningCost() × running_ticks / (DAYS_IN_YEAR × DAY_TICKS)`), not as a lump sum every year.
- Trains sum the running cost of every unit in the consist; multiheaded engine parts halve their factor. Wagons with no price are skipped.
- Starter examples at default Low cost and zero inflation:

| Model | Type | Purchase | Yearly running | Running / purchase | Speed | Capacity |
|---|---|---:|---:|---:|---:|---|
| Balogh Coal Truck | Road | £4,429 | £421 | 9.5% | 48 km/h | 20 t coal |
| Kirby Paul Tank | Train loco | £8,203 | £820 | 10.0% | 64 km/h | — (loco only) |
| MPS Oil Tanker | Ship | £30,468 | £2,296 | 7.5% | 24 km/h | 220,000 L oil |
| Sampson U52 | Aircraft | £28,710 | £2,390 | 8.3% | 473 km/h listed (~118 km/h effective) | 25 passengers + 4 bags mail |

Source arithmetic: `400,000 × 0.75 × 7 / 256 = 8,203`; `1,600 × 0.75 × 90 / 256 = 421.875`; `65,000 × 0.75 × 160 / 256 = 30,468.75`; `700,000 × 0.75 × 14 / 256 = 28,710.94`. Sources: [pricebase.h](https://github.com/OpenTTD/OpenTTD/blob/master/src/table/pricebase.h), [engines.h](https://github.com/OpenTTD/OpenTTD/blob/master/src/table/engines.h), [engine.cpp](https://github.com/OpenTTD/OpenTTD/blob/master/src/engine.cpp), [Road vehicle list](https://wiki.openttd.org/en/Manual/Base%20Set/Road%20Vehicles/List%20of%20All%20Road%20Vehicles), [Coal Trucks](https://wiki.openttd.org/en/Manual/Base%20Set/Road%20Vehicles/Coal%20Trucks), [Train comparison](https://wiki.openttd.org/en/Manual/Base%20Set/Trains/Train%20Comparison), [Ship comparison](https://wiki.openttd.org/en/Manual/Base%20Set/Ships/Ship%20Comparison), [Air comparison](https://wiki.openttd.org/en/Manual/Base%20Set/Aircraft/Air%20Comparison), [Sampson U52](https://wiki.openttd.org/en/Manual/Base%20Set/Aircraft/Sampson%20U52).

### 3.5 Reliability and breakdowns

- At engine start the base reliability constants are start **48%**, maximum **75%**, final **25%** of `UINT16_MAX`, plus a 14-bit random uplift of up to about **25 percentage points** (`StartupOneEngine` in [engine.cpp](https://github.com/OpenTTD/OpenTTD/blob/master/src/engine.cpp)).
- Reliability is not a direct multiplier on purchase or running cost. It controls breakdowns and vehicle ageing.
- Once per economy day, an eligible moving vehicle's breakdown counter rises by 1 plus another 25 with 1/25 (4%) chance — average 2 per eligible travel day. The lookup threshold runs from 3 to 250 depending on reliability ([vehicle.cpp](https://github.com/OpenTTD/OpenTTD/blob/master/src/vehicle.cpp)).
- Default `vehicle_breakdowns` is **Reduced**: it adds 0x6666 (about 40 percentage points) to the reliability used for the lookup, skips reliability decay while loading or unloading, and clears the accumulated breakdown chance after depot service. **Normal** divides the chance by 4 instead of clearing it.
- Derived intervals under Reduced: a vehicle at ≥ 60% displayed reliability breaks down roughly every **125–130 eligible travel days** (≈ 4.2 real minutes at 1×); at 50% roughly every 85–90 days; at 40% roughly every 50–55 days.
- Depot service resets reliability to the engine's current maximum, resets the service date and breakdown counter, and (under Reduced) clears breakdown chance.

Sources: [engine.cpp](https://github.com/OpenTTD/OpenTTD/blob/master/src/engine.cpp), [vehicle.cpp](https://github.com/OpenTTD/OpenTTD/blob/master/src/vehicle.cpp), [difficulty_settings.ini](https://github.com/OpenTTD/OpenTTD/blob/master/src/table/settings/difficulty_settings.ini), [Depots](https://wiki.openttd.org/en/Manual/Depots).

### 3.6 Loans, interest, company value and bankruptcy

Constants from [economy_type.h](https://github.com/OpenTTD/OpenTTD/blob/master/src/economy_type.h) and [economy.cpp](https://github.com/OpenTTD/OpenTTD/blob/master/src/economy.cpp):

```text
LOAN_INTERVAL  = 10,000
INITIAL_LOAN   = 100,000
MAX_LOAN_LIMIT = 2,000,000,000

max_loan = floor((difficulty.max_loan × inflation_prices >> 16) / 10,000) × 10,000
```

- **Starting cash is a loan.** `DoStartupNewCompany()` sets `money = current_loan = min(INITIAL_LOAN × inflation, max_loan)`. At default settings a new company starts with **£100,000 cash and a £100,000 loan**, and can borrow another £200,000 up to the £300,000 cap. There is no separate "starting money" setting.
- **Interest is fixed at start** to `difficulty.initial_interest` (default 2%) and does not change during the game.
- **Interest per year** = `current_loan × rate / 100 + max(0, −available_money) × rate / 100`. It is charged monthly in uneven integer instalments that sum to the yearly amount, so negative cash is charged interest as if it were a loan (unless infinite money is on).
- **Company value** (displayed value, from `CalculateCompanyValue`):

```text
asset value = station_facility_count × price(StationValue) × 25
            + Σ(vehicle.value × 3 / 2)

company value = max(asset value + cash − current_loan, 1)
```

With base `StationValue = 100`, each counted station facility adds about **£2,500** at zero inflation. Each train, road vehicle, ship and normal aircraft adds **1.5× its current depreciated value**. Shadow aircraft are excluded. The bankruptcy-sale valuation (`CalculateCompanyValue(c, false)`) adds cash and assets without subtracting the loan. A hostile takeover price is different again (assets + loan + negative cash + 2× last four quarters' profit).

- **Bankruptcy check** (`CompanyCheckBankrupt`): the trigger is `money − current_loan < −max_loan` (cash worse than full borrowing headroom). The bankruptcy counter resets if the condition clears. Counter 4 issues a warning, counter 7 offers the company for sale at assets + cash, and the source comment summarises deletion as after 6 months if no buyer and at latest 9 months. Infinite money suppresses bankruptcy.
- **Inflation indexing:** the configured maximum loan is inflation-adjusted and rounded down to a £10,000 multiple. Scripts can set a per-company override.

Sources: [economy.cpp](https://github.com/OpenTTD/OpenTTD/blob/master/src/economy.cpp), [economy_type.h](https://github.com/OpenTTD/OpenTTD/blob/master/src/economy_type.h), [company_cmd.cpp](https://github.com/OpenTTD/OpenTTD/blob/master/src/company_cmd.cpp), [Economy](https://wiki.openttd.org/en/Manual/Economy).

### 3.7 Current difficulty defaults

From [`difficulty_settings.ini`](https://github.com/OpenTTD/OpenTTD/blob/master/src/table/settings/difficulty_settings.ini):

| Setting | Default | Range / note |
|---|---:|---|
| `difficulty.max_loan` | £300,000 | £10,000 to £2,000,000,000, step £10,000 |
| `difficulty.initial_interest` | 2% | 2–4%; also sets price inflation and one-point-lower payment inflation |
| `difficulty.vehicle_costs` | 0 = Low | Low 6/8, Medium 8/8, High 9/8 |
| `difficulty.construction_cost` | 0 = Low | Low 6/8, Medium 8/8, High 9/8 |
| `difficulty.vehicle_breakdowns` | Reduced | None / Reduced / Normal |
| `difficulty.max_no_competitors` | 0 | 0–14 on the wiki |
| `difficulty.competitors_interval` | 10 minutes | 0–500 minutes between new competitors |
| `difficulty.competitor_speed` | 2 = medium | 0–4 |
| `difficulty.competitor_start_time` | legacy 2 | unused in current code |
| `difficulty.economy` (recessions) | off | |
| `difficulty.disasters` | off | |
| `difficulty.infinite_money` | off | suppresses bankruptcy and interest on negative cash |
| `economy.town_growth_rate` | 2 = Normal | towns also grow slowly when unserved |

The old Easy/Medium/Hard dialog (max loan £300k/£150k/£100k, interest 2%/3%/4%) was merged into Advanced Settings in 1.3 and is history only.

## 4. Tycoon 3D current economy

### 4.1 Clock, starting money and difficulty

From `src/data/settings.ts` and `src/sim/date.ts`:

- 10 ticks/s; 20 ticks/day → **2.0 s per day**; 30 game days per real minute; 365-day year → **12.17 minutes** at 1× (leap years handled by `dateFromDay`).
- Starting money default `$50,000`; start year 2000; map size default 128×128 (256×256 supported).
- Truck stop dwell: 4 ticks; stop cargo cap: 10 units.
- Difficulty profiles in `src/data/economy/difficulty.ts`:

| Level | Starting money | Min loan | Max single loan | Max debt | Max active loans | Rival strength | Event pressure |
|---|---:|---:|---:|---:|---:|---:|---:|
| Easy | $75,000 | $500 | $20,000 | $50,000 | 5 | 0.75 | 0.75 |
| Normal | $50,000 | $500 | $10,000 | $20,000 | 3 | 1.00 | 1.00 |
| Hard | $25,000 | $500 | $5,000 | $8,000 | 2 | 1.25 | 1.25 |

The daily loan interest rate is 0.1% at every difficulty. `Simulation.newGame(seed?)` (`src/sim/simulation.ts:60`) takes only a seed, and `src/main.ts` calls `Simulation.newGame()` on start and on "New game" (lines 100 and 1552) with no options. The live scenario setup helper `startLiveScenario` (`src/sim/scenarios/live.ts:96`) has no importer in `src/`, so difficulty, rivals and scenario setup are still not reachable from the live new-game button. Difficulty and event pressure multiply rivals and adverse events only; prices, payments and vehicle stats never change with difficulty.

### 4.2 Cargo payment formula

Fleet deliveries use `calculatePayment` in `src/sim/cargo/payments.ts`. The legacy single truck uses its own `payDelivery` in `src/sim/core/systems.ts:282`, which has the same base formula but no class, suitability or freshness multiplier.

```text
idealTicks   = effectiveDistance / vehicleTopSpeed × 10
lateness     = max(0, (tripTicks − idealTicks) / max(1, idealTicks))
timeFactor   = clamp(1.2 − 0.4 × lateness, 0.8, 1.2)
base         = 140 + payRate × amount × effectiveDistance × timeFactor
payment      = round(base × classMultiplier × suitabilityMultiplier × freshnessFactor)
```

Constants from `src/data/costs.ts`:

- `deliveryFee` $140; `timeFactorMax` 1.2; `timeFactorMin` 0.8; `timeFactorDrop` 0.4.
- Cargo class multipliers: general 1.00, bulk 0.90, liquid 1.05, chilled 1.20, heavy 1.10, mail 1.15.
- Suitability: 1.0 when a unit of the delivering vehicle carries the cargo class in its mode, 0.5 otherwise. Train locos carry nothing; wagons count.
- Minimum distance 1 tile.
- Freshness by cargo age profile (`src/data/cargo/catalog.ts`): general formula `max(0, 1 − decayPerDay × (ageDays − freshDays))`, 1 while `ageDays ≤ freshDays`, 0 at or after `spoilDays`.

Age profiles:

| Profile | freshDays | decayPerDay | spoilDays |
|---|---:|---:|---:|
| dry | 30 | 0.01 | 130 |
| post | 5 | 0.05 | 25 |
| bread | 2 | 0.20 | 7 |
| milk | 1 | 0.25 | 5 |
| medicine | 10 | 0.10 | 20 |

Live path facts (as of base `1f2095d`):

- `tick.ts` runs the legacy single truck (`advanceTruck`), syncs its mirror, then runs `tickLiveFleet` for all other vehicles.
- Day rollover charges running cost for the legacy truck (`tick.ts:20-25`) and for every non-mirror fleet vehicle (`liveTick.ts:480-500`), with paused vehicles at half cost.
- Fleet deliveries pay only for lots that drove at least one real tile since loading (FLT-029, `liveTick.ts:370-373`), and the paid leg distance is the driven path length.
- `calculatePayment` time factor bottoms at 0.8, so lateness can remove at most one third of the time-dependent part (from 1.2 to 0.8). Freshness can remove up to 100% for the five perishable cargos.
- Paid fleet and legacy deliveries trigger milestone sync through `applyLiveDeliveryMilestones` (`liveTick.ts:424`; `systems.ts` `payDelivery` calls `syncLiveDeliveryMilestones`; wiring added by FND-034).

### 4.3 Cargo roster (19 cargos)

From `src/data/cargo/catalog.ts`:

| Cargo | Class | Pay rate / unit / tile | Age profile | Town demand |
|---|---|---:|---|---|
| grain | bulk | 1.45 | dry | — |
| flour | general | 2.15 | dry | — |
| bread | chilled | 3.15 | bread | food |
| logs | bulk | 1.35 | dry | — |
| planks | general | 2.05 | dry | — |
| furniture | general | 3.40 | dry | — |
| milk | chilled | 1.80 | milk | food |
| stone | bulk | 1.30 | dry | — |
| iron_ore | bulk | 1.50 | dry | — |
| coal | bulk | 1.25 | dry | — |
| steel | heavy | 2.35 | dry | — |
| machinery | heavy | 3.20 | dry | — |
| goods | general | 3.05 | dry | goods |
| crude_oil | liquid | 1.65 | dry | — |
| fuel | liquid | 2.75 | dry | fuel |
| chemicals | liquid | 2.40 | dry | — |
| medicine | chilled | 3.60 | medicine | — |
| mail | mail | 2.30 | post | mail |
| parcels | general | 2.50 | post | mail |

OpenTTD has 32 cargos; Tycoon 3D has 19. Both tier raw goods below processed goods and final goods (OpenTTD: coal/grain/oil base ~4,400–5,900 vs goods 6,144, valuables 7,509; Tycoon 3D: grain/coal/logs 1.25–1.45 vs bread 3.15, furniture 3.40, medicine 3.60; class multipliers add a small second tier).

### 4.4 Vehicle roster, purchase and running costs

Roster count: 78 entries in the data files, **77 unique ids**, because `e_tanker` appears twice — `src/data/vehicles/stage3.ts:36` (truck, $23,000) and `src/data/vehicles/ships.ts:347` (boat, $130,000). A dedupe by id drops the ship version (probe: truck 24, train 22, plane 16, boat 15).

| Group | Types | Purchase range | Running / day | Running / year (×365) | Speed (tiles/s) | Capacity | Intro years | Reliability |
|---|---:|---:|---:|---:|---:|---:|---|---:|
| Trucks | 24 | $2,600–$34,000 | $1.50–$8.00 | $548–$2,920 | 1.7–3.6 | 8–40 | 2000–2015 | 0.84–0.95 |
| Locomotives | 16 | $8,000–$70,000 | $4.00–$16.00 | $1,460–$5,840 | 2.8–6.8 | pulls 3–10 wagons | 2000–2015 | 0.84–0.94 |
| Wagons | 6 | $1,900–$3,000 | $1.00–$2.00 | $365–$730 | limit 4.2–6.4 | 24–40 | 2000 | 0.88–0.95 |
| Aircraft | 16 | $12,000–$320,000 | $6.00–$64.00 | $2,190–$23,360 | 3.5–7.8 | 12–190 | 2000–2015 | 0.84–0.93 |
| Boats | 15 | $9,000–$210,000 | $4.50–$36.00 | $1,643–$13,140 | 1.8–4.0 | 30–320 | 2000–2015 | 0.84–0.93 |

Starter-era examples (all stats from the roster files):

| Model | Type | Purchase | Running / yr | Running share | Speed | Capacity |
|---|---|---:|---:|---:|---:|---|
| Small Truck | Truck (starter) | $3,000 | $730 | **24.3%** | 2.2 tiles/s | 10 |
| Quarry Tipper | Truck | $6,800 | $1,314 | 19.3% | 2.1 tiles/s | 16 |
| Yard Shunter | Loco | $8,000 | $1,460 | 18.3% | 2.8 tiles/s | up to 3 wagons |
| Yard Shunter + 3 Open Wagons | Train | $14,600 | $3,102.50 | 21.3% | 2.8 tiles/s | 120 |
| River Barge | Boat | $9,000 | $1,642.50 | 18.3% | 1.8 tiles/s | 30 |
| Harbour Tanker | Boat | $30,000 | $4,380 | 14.6% | 2.2 tiles/s | 60 |
| Sky Hopper | Plane | $12,000 | $2,555 | 21.3% | 3.5 tiles/s | 12 |
| E-Jumbo | Plane (late electric) | $320,000 | $13,870 | 4.3% | 7.8 tiles/s | 190 |

Speed and capacity comparison with OpenTTD (OpenTTD figures in km/h, Tycoon 3D in tiles/s, so they are relative scales only):

- Road: Tycoon 3D trucks 1.7–3.6 tiles/s with 8–40 units vs OpenTTD starter Balogh 48 km/h with 20 t.
- Rail: Tycoon 3D locos 2.8–6.8 tiles/s, wagons 24–40 units vs OpenTTD starter Kirby Paul 64 km/h with wagons.
- Sea: Tycoon 3D boats 1.8–4.0 tiles/s, 30–320 units vs OpenTTD starter MPS Oil Tanker 24 km/h, 220,000 L.
- Air: Tycoon 3D planes 3.5–7.8 tiles/s, 12–190 units vs OpenTTD starter Sampson U52 473 km/h listed (118 km/h effective), 25 passengers + 4 bags.

### 4.5 Infrastructure build costs and upkeep

| Asset | Build cost | Daily upkeep in data | Live caller? |
|---|---:|---:|---|
| Dirt road | $200 / tile | $0.40 / tile | build live (`systems.ts`); upkeep **no caller** |
| Paved road | $450 / tile ($250 upgrade) | $1.00 / tile | build/upgrade live; upkeep no caller |
| Highway | $900 / tile ($450 upgrade) | $2.20 / tile | build/upgrade live; upkeep no caller |
| Truck stop | $200 | — | live |
| Road depot | $800 | — | live |
| Rail track | $80 / tile + $30 per grade point | — | no importer in `src/main.ts` |
| Rail bridge/tunnel | 2× the road span cost | — | module only |
| Rail station | $1,800 + $1,200 per extra bay | — | module only |
| River dock / Boatyard | $3,000 | — | module only |
| Cargo Harbour | $14,000 (2 bays, draft 1) | — | module only |
| Deep-Water Port | $40,000 (4 bays, draft 2) | — | module only |
| Airstrip / Hangar | $6,000 / $2,000 | — | module only |
| Regional Airport / International Airport | $18,000 / $45,000 | — | module only |

`chargeRoadMaintenance` (`src/sim/roads/maintenance.ts:381`) bills road upkeep every 30 days through the ledger, but it has no live caller in `src/main.ts`, `src/sim/core/` or `src/ui/panels/`. The only live daily cost is vehicle running cost. Other asset upkeep tables exist (`roadCosts.ts`) but no live tick charges them.

Road surfaces also cap speed: dirt 1.8, paved 2.8, highway 3.6 tiles/s (`src/data/roads.ts`). A Small Truck (2.2 tiles/s) is therefore capped at 1.8 tiles/s on dirt roads, below its own top speed, which the balance harness does not model.

### 4.6 Wear, service and reliability

`SERVICE_RULES` in `src/sim/fleet/service.ts`:

| Rule | Value |
|---|---:|
| Age wear horizon | 8 game years (58,400 ticks) |
| Age wear at horizon | 0.25 condition |
| Mileage wear horizon | 8,000 tiles |
| Mileage wear at horizon | 0.35 condition |
| Minimum condition from normal wear | 0.05 |
| Repair rate | 0.06 of purchase price |
| Minimum service cost | $20 |
| Breakdown chance scale | 0.25 per day per (1 − reliability) |
| Delay chance scale | 0.50 per day per (1 − reliability) |
| Delay base length | 6 ticks |
| Breakdown base length | 18 ticks |

- `getEffectiveReliability = base reliability × condition`; a train uses its weakest unit.
- Daily breakdown chance = `(1 − reliability) × 0.25`; daily delay chance = `(1 − reliability) × 0.50`. The live fleet tick runs one deterministic reliability check per day (`liveTick.ts` day rollover, `runReliabilityCheck`). The legacy single-truck mirror is skipped by that check.
- Unit service cost = `max($20, round(purchaseCost × 0.06 × (1 − condition)))`. Examples: Small Truck at condition 0.6 → `$3,000 × 0.06 × 0.4 = $72`; Small Truck at 0.9 → `$18` → minimum $20; Yard Shunter at 0.6 → `$192`.
- Concrete frequency for era-1 vehicles:

| Vehicle | Base reliability | Breakdown chance / day | Expected breakdowns / year | Delay chance / day | Expected delays / year |
|---|---:|---:|---:|---:|---:|
| Small Truck | 0.90 | 2.5% | 9.1 | 5.0% | 18.3 |
| Yard Shunter | 0.86 | 3.5% | 12.8 | 7.0% | 25.6 |
| Sky Hopper | 0.86 | 3.5% | 12.8 | 7.0% | 25.6 |
| Harbour Tanker | 0.85 | 3.75% | 13.7 | 7.5% | 27.4 |

### 4.7 Resale, loans and company value

**Resale** (`src/sim/economy/resale.ts`):

- Value is per unit from three equally weighted wear factors: age (fully worn at 10 game years), mileage (fully worn at 10,000 tiles) and condition (1 − condition). Each factor is clamped 0..1.
- Total wear is capped at 0.75, so every unit keeps at least **25%** of its purchase price. A vehicle is worth the sum of its units (loco + wagons).
- Example: a $3,000 Small Truck after 5 years (age factor 0.5), condition 0.8 (condition wear 0.2) and negligible mileage has wear `(0.5 + 0 + 0.2) / 3 = 0.233`; value = `$3,000 × (1 − 0.233 × 0.75) = $2,475`.

**Loans** (`src/sim/economy/loans.ts`):

- `LOAN_RULES`: min loan $500, max single loan $10,000, max debt $20,000, max active loans 3, daily interest 0.1% (normal level).
- `getDailyInterest = max(1, round(balance × dailyRate))`: $10,000 pays $10/day; $500 pays $1/day (0.2%/day at the minimum loan because of the $1 floor).
- Interest is charged per full day since the last charge, through ledger lines; loans are stored on an optional `loans` field.
- **No live caller:** `borrowLoan`, `repayLoan` and `accrueDailyInterest` have no importers in `src/main.ts`, `src/sim/core/`, `src/sim/fleet/` or `src/ui/panels/`. The loan book is library-only, and the live game cannot borrow or pay interest.

**Company value** (`src/sim/economy/companyValue.ts`):

```text
total = cash + resale + infrastructure + contracts − debt
```

- `resale` uses the resale model above; `infrastructure` and `contracts` are caller-supplied (not stored in `GameState`); `debt` is `company.debt` or loan balances.
- No live caller: `financePanel.ts` is not imported by `main.ts` or the HUD shell, and `companyValueFromState` has no importer in `src/`.
- Unlock milestone stat `companyValue` is computed differently (`src/sim/unlocks/milestones.ts`): **cash + fleet resale** (or the larger `company.stats.companyValue` if present). It does not include infrastructure or contracts.

### 4.8 Unlock rules and progression

From `src/sim/unlocks/rules.ts`:

- A starter type is always unlocked.
- Otherwise a type unlocks when (year reached AND all milestone requirements met), OR it was granted, OR the named contract is in `completedContracts`.
- `hasRequirements = rule.year !== null || rule.milestones.length > 0`; `requirementsMet = hasRequirements && yearMet && milestones.every(met)`.
- Therefore a rule with a contract, a year and an empty milestone list unlocks by year alone. Five types have that shape: `fuel_tanker` (2005, contract `fuel_run`), `chem_tanker` (2010, `chem_run`), `e_tanker` (truck, 2015, `clean_fuel`), `harbour_tanker` (2001, `fuel_run`), `product_tanker` (2005, `chem_run`). Contracts are not live, yet these five open by calendar year.

Probe results for the 77 unique types (milestones empty vs all milestone stats set above every threshold, no contracts, no grants):

| Game year | Unlocked with empty milestones | Unlocked with all milestones met |
|---:|---:|---:|
| 2000 | 7 | 16 |
| 2001 | 8 | 24 |
| 2005 | 10 | 42 |
| 2010 | 11 | 58 |
| 2015 | 12 | 74 |

- Starters (7): `small_truck` plus all six rail wagons (`open_wagon`, `van_wagon`, `flat_wagon`, `tank_wagon`, `reefer_wagon`, `mail_wagon`). No starter locomotive, boat or aircraft.
- First rail loco `yard_shunter` needs 4 vehicles owned (year 2000); first boat `river_barge` needs 10 routes (year 2000); first plane `sky_hopper` needs 15 routes (year 2000).
- Locked even at 2015 with all milestones at 1,000,000: `long_jet` (company value $2,000,000), `container_liner` (company value $2,000,000), `e_jet` (company value $5,000,000).
- Introduction years: 16 types intro 2000, 8 in 2001, 18 in 2005, 18 in 2010, 17 in 2015. No vehicle is introduced after 2015.
- Live milestone updates happen on paid deliveries (FND-034): `applyLiveDeliveryMilestones` in `liveTick.ts` and `syncLiveDeliveryMilestones` from the legacy `payDelivery`. There is no separate day-rollover sync, so year-only unlocks are re-evaluated when the unlock view is built or on the next paid delivery; company counters only advance when a delivery sync runs.

## 5. Comparison with concrete calculations

### 5.1 Time and pacing

| Measure | OpenTTD | Tycoon 3D |
|---|---:|---:|
| Tick | 27 ms | 100 ms (10 ticks/s) |
| Ticks per day | 74 | 20 |
| Real seconds per day at 1× | 1.998 s | 2.0 s |
| Real minutes per 365-day year at 1× | 12.15 min | 12.17 min |
| Game days per real minute | 30.0 | 30.0 |
| Daily upkeep billing | running costs prorated per day; interest monthly | vehicle running cost per day; road upkeep defined every 30 days but not live |

The clocks match, so differences in how long a route, loan or unlock feels come from rules and numbers, not from the day length.

Production pacing is also similar at the starter tier:

- OpenTTD coal mine: 120–135 t/month ≈ 4–4.5 t/day; Balogh Coal Truck carries 20 t → one full load every ~4.4–5 days.
- Tycoon 3D farm: 1.5 grain/day; Small Truck carries 10 units → one full load every ~6.7 days.
- Tycoon 3D refinery: `refine_oil` runs 0.75 batches/day and turns 2 crude oil into 1 fuel + 1 chemicals → 0.75 fuel/day and 0.75 chemicals/day.

### 5.2 Cargo payment per trip

Tycoon 3D payments below come from `calculatePayment` (probe and formula), suitable vehicle, on-time trip (timeFactor ≈ 1.2), fresh cargo, class and suitability applied. OpenTTD payments come from the `economy.cpp` formula with `t = 0` (full-rate plateau) and zero inflation.

| Trip | OpenTTD payment | Tycoon 3D payment | Tycoon 3D / OpenTTD (face value) |
|---|---:|---:|---:|
| Grain, 10 units, 18 tiles | £104 | $408 (Small Truck) | 3.9× |
| Coal, 10 units, 18 tiles | £129 | $369 (Small Truck) | 2.9× |
| Coal, 20 units, 18 tiles | £258 (Balogh full load) | $738 (two Small Truck loads) | 2.9× |
| Coal, 16 units, 90 tiles | £1,035 | $2,069 (Quarry Tipper) | 2.0× |
| Coal, 20 units, 90 tiles | £1,294 (Balogh full load) | — (Quarry Tipper carries 16) | — |

Face values use different currencies ($ vs £), so the vehicle-price ratio is the fairer test:

| Trip | OpenTTD pay / vehicle price | Tycoon 3D pay / vehicle price |
|---|---:|---:|
| Coal, 18 tiles, full load | £258 / £4,429 = **5.8%** | $369 / $3,000 = **12.3%** |
| Coal, 18 tiles, 16 units | £207 / £4,429 = 4.7% | $515 / $6,800 = 7.6% |
| Coal, 90 tiles, 16 units | £1,035 / £4,429 = 23.4% | $2,069 / $6,800 = **30.4%** |
| Coal, 90 tiles, full load (20 units) | £1,294 / £4,429 = **29.2%** | — |

What this means:

- For long hauls, a full Trip pays a similar share of the vehicle price in both games (29.2% vs 30.4% on the 90-tile coal lane). Tycoon 3D's fixed $140 fee is 6.1% of the $2,300 pre-class base there.
- For short hauls, Tycoon 3D pays about twice as much relative to vehicle price (12.3% vs 5.8%). The $140 fee is 30.9% of the $453 pre-class base on the 18-tile grain trip and 34.1% of the $410 coal base. OpenTTD has no fixed fee: payment, distance and time factor are strictly proportional, so short trips pay little unless the cargo rate is high (Valuables 7509, 20 units, 18 tiles = £328).
- Tycoon 3D distance scaling is compressed by the fee: the same Quarry Tipper's 16-unit coal trip pays $515 at 18 tiles and $2,069 at 90 tiles — 4.02× for 5× the distance. OpenTTD pays exactly 5× for the same time factor.

### 5.3 Late delivery and spoilage

OpenTTD coal, 20 units, 18 tiles (full rate £258):

| Transit periods | Real time at 1× | Share of full rate | Payment |
|---:|---:|---:|---:|
| 7 | 35 s | 100% | £258 |
| 40 | 3.3 min | 87% | £225 |
| 120 | 10.0 min | 56% | £144 |
| 300 | 25.0 min | 3.5% | £9 |

Tycoon 3D time factor on the same kind of trip: the ideal time is distance / top speed × 10 ticks/s. For 18 tiles at 2.2 tiles/s the ideal is 81.8 ticks (4.09 days). `timeFactor` is 1.2 for any trip at or under ideal, then falls 0.4 per 100% extra time to the 0.8 floor. A trip at 1.5× ideal gets 1.0; a trip at 2× ideal (164 ticks) already sits at the 0.8 floor. Extra lateness beyond 2× ideal costs nothing more (except spoilage).

Spoilage comparison (food/milk, 10 units, 18 tiles):

- OpenTTD food (`Days1` 0, `Days2` 30): at 0 periods £124; at 2 periods (5 game days) the factor is 253/255 → £123 (about 1% loss); at 30 periods (75 game days, 2.5 real minutes) the factor is 225/255 → £109 (88% remains). Food only reaches the 31/255 floor at about 127 periods (10.6 real minutes).
- Tycoon 3D milk (freshDays 1, decayPerDay 0.25, spoilDays 5): Small Truck 18 tiles takes 82 ticks = 4.1 game days one way. Freshness = `1 − 0.25 × (4.1 − 1) = 0.225`. Fresh payment would be `round((140 + 1.8 × 10 × 18 × 1.2) × 1.2) = $635`; at 4.1 days it is `round(528.8 × 1.2 × 0.225) = $143` (**77% loss**). Adding 4 ticks of stop dwell makes it 86 ticks = 4.3 days → factor 0.175 → $111 (83% loss).
- Tycoon 3D bread (freshDays 2, decay 0.2): at 4.1 days factor = `1 − 0.2 × 2.1 = 0.58`. A fresh bread trip pays `round((140 + 3.15 × 10 × 18 × 1.2) × 1.2) = $984`; at 4.1 days it pays `round(820.4 × 1.2 × 0.58) = $571` (42% loss).
- Tycoon 3D medicine (freshDays 10, decay 0.1, spoil 20): a 90-tile Sky Hopper trip takes 90 / 3.5 = 25.7 s = 257 ticks = 12.9 days → factor `1 − 0.1 × 2.9 = 0.71` (29% loss). On a slow boat or truck the same trip spoils completely.

This is the largest single balance difference: OpenTTD gives slow decay over many real minutes and never zeroes a cargo by rule; Tycoon 3D caps lateness at a 0.8 factor and makes perishable cargo highly time-sensitive over just a few game days (8–20 real seconds). The feature works as a freshness mechanic, but with freshDays 1–2 the intended "fresh milk/bread to town" run is already heavily penalized on an ordinary 18-tile route.

### 5.4 Running costs and payback

Running cost as share of purchase price per game year (Tycoon 3D: per-day cost × 365; OpenTTD: published yearly figure at default Low cost, zero inflation):

| Game | Vehicle | Purchase | Running / year | Share |
|---|---|---:|---:|---:|
| OpenTTD | Balogh Coal Truck | £4,429 | £421 | 9.5% |
| OpenTTD | Kirby Paul Tank | £8,203 | £820 | 10.0% |
| OpenTTD | MPS Oil Tanker | £30,468 | £2,296 | 7.5% |
| OpenTTD | Sampson U52 | £28,710 | £2,390 | 8.3% |
| Tycoon 3D | Small Truck | $3,000 | $730 | **24.3%** |
| Tycoon 3D | Quarry Tipper | $6,800 | $1,314 | 19.3% |
| Tycoon 3D | Yard Shunter + 3 wagons | $14,600 | $3,102.50 | 21.3% |
| Tycoon 3D | River Barge | $9,000 | $1,642.50 | 18.3% |
| Tycoon 3D | Harbour Tanker | $30,000 | $4,380 | 14.6% |
| Tycoon 3D | Sky Hopper | $12,000 | $2,555 | 21.3% |
| Tycoon 3D | E-Jumbo | $320,000 | $13,870 | 4.3% |

- Tycoon 3D era-1 running costs are roughly **2.0–2.6×** the OpenTTD share for the same mode (truck 2.56×, train 2.13×, boat 1.95–2.44×, plane 2.57×). Only late electric types (E-Jumbo 4.3%) fall below OpenTTD's range.
- Fixed cost per game day: Small Truck $2/day vs OpenTTD Balogh £421/365 = £1.15/day (face values; the ratio to purchase is the meaningful number).
- The live one-truck probe (`bun scripts/headless.ts --seed 1 --years 1 --trucks 1`) earned $15,529 in deliveries over 365 days ($42.5/day) and ended at $56,399 from $50,000, for 32 deliveries. After the $730 yearly running cost, net operating income is about $14,800/year ($40.5/day), and first-year cash growth after build costs is about $6,400.

Balance harness lane results (`bun scripts/balance.ts`, 5-year horizon, 1,825 game days, start $50,000):

| Lane | Winner | Upfront | Payback | 5-year profit |
|---|---|---:|---:|---:|
| short_haul (18 tiles, grain, 1.5/day) | Small Truck | $7,000 | 5.1 min (154 d) | +$76,115 |
| long_rail_bulk (90 tiles, coal, 120/day) | Bulk Hauler + 6 Open Wagons | $165,200 | 5.8 min (175 d) | +$1,561,898 |
| long_water_bulk (95 tiles, coal, 120/day) | reference Coastal Freighter | $36,000 | 5.2 min (155 d) | +$387,925 |
| long_air_urgent (90 tiles, medicine, 0.75/day) | reference Feeder Plane | $61,000 | 5.9 min (177 d) | +$569,207 |

Chain paybacks: timber 3.4, food 3.9, mail 4.0, medicine 4.3, goods 5.3, manufacturing 6.3, fuel 7.9, dairy 15.9 minutes.

All four lane winners sit at the **bottom edge** of the 5–15 minute payback window (5.1–5.9 minutes), and train profit is 28× its truck comparison on the same coal lane. Those payback numbers depend on the harness infrastructure costs, which differ sharply from live build costs (next section).

### 5.5 Harness infrastructure vs live build costs

| Lane | Harness upfront | How the harness gets it | Live-cost equivalent | Difference |
|---|---:|---|---:|---:|
| Truck | $7,000 | Small Truck $3,000 + 18×$200 dirt road $3,600 + 2×$200 stops $400 | $3,000 + $3,600 + $400 = **$7,000** | matches |
| Train | $165,200 | Bulk Hauler $15,000 + 6×$2,200 wagons $13,200 + 90×$1,500 track $135,000 + 2×$1,000 stops $2,000 | $15,000 + $13,200 + 90×$80 track $7,200 + 2×$1,800 stations $3,600 = **$39,000** (up to $46,200 with 4-bay stations: 2×($1,800 + 3×$1,200) = $10,800) | harness is $126,200 higher (4.2× live) |
| Boat | $36,000 | reference `balance_coaster` $28,000 + 2×$4,000 stops | nearest live `coastal_freighter` $38,000 + 2×$14,000 cargo harbours $28,000 = **$66,000** (draft 1 needs cargo harbour; river dock is draft 0) | harness is $30,000 lower; reference type is not in the live roster |
| Plane | $61,000 | reference `balance_feeder_plane` $45,000 + 2×$8,000 stops | `sky_hopper` $12,000 + 2×$6,000 airstrips $12,000 = **$24,000** | harness is $37,000 higher; reference type is not in the live roster |

Consequences with the harness's own daily net held constant (upfront ÷ payback days):

- Train: $165,200 / 175 days = $944/day net. With live upfront $39,000, payback = 41.3 days = **1.4 minutes**; with 4-bay stations ($46,200) payback = 48.9 days = **1.6 minutes**. That is far below the 5-minute floor, even before adding a rail depot. Either live rail build costs are about 19× too cheap relative to the harness assumption, or the lane needs a lower daily net. The harness reference costs for track ($1,500/tile) are not used by the live rail builder ($80/tile).
- Plane: reference lane net = $61,000 / 177 = $344.6/day. Using live Sky Hopper purchase plus two airstrips ($24,000) at that same net gives 69.6 days = **2.3 minutes**; but the live Sky Hopper also has very different stats (12 units, 3.5 tiles/s vs the reference plane's 40 units, 10 tiles/s), so its actual net would be much lower. The point is that the harness is not measuring a live aircraft.
- Boat: reference lane net = $36,000 / 155 = $232.3/day. With live Coastal Freighter + 2 cargo harbours ($66,000) that net would pay back in 284 days = **9.5 minutes** (inside the window), but the live boat's stats differ from the reference (speed 2.9 vs 2.2, capacity 84 vs 80, running $12 vs $6), so the true daily net changes.
- Train dominance also depends on these assumptions: the harness 5-year train profit is $1,561,898 on a $165,200 upfront; the live $39,000–$46,200 upfront would make the return on capital several times higher still.

### 5.6 Road upkeep calculation

Road upkeep is defined in `src/data/roads.ts` but not charged anywhere live and not included in `scripts/balance.ts`. The truck lane daily net implied by the harness is $7,000 / 154 = **$45.45/day** (includes the $2/day truck running cost; excludes road upkeep and stop upkeep).

| Surface (18 tiles) | Build | Upkeep / day | Upkeep / year | Net after upkeep | Payback | In 5–15 min window? |
|---|---:|---:|---:|---:|---:|---|
| Dirt ($0.40/tile) | $3,600 | $7.20 | $2,628 | $38.25/day | 183 d = **6.1 min** | yes |
| Paved ($1.00/tile) | $8,100 | $18.00 | $6,570 | $27.45/day | 255 d = **8.5 min** | yes |
| Highway ($2.20/tile) | $16,200 | $39.60 | $14,454 | $5.85/day | 1,197 d = **39.9 min** | no |

The calculation holds revenue fixed, so it is illustrative: a faster surface lowers trip time and raises the time factor, and the dirt speed cap (1.8 tiles/s) would slow the 2.2 tiles/s Small Truck, reducing revenue on dirt. But the scale is clear: annual dirt upkeep ($2,628) is 88% of the Small Truck's purchase price and 3.6× its annual running cost ($730). If road upkeep goes live as written, a highway route with one truck cannot pay back inside the 5–15 minute target. Either upkeep must be much lower per tile (for example dirt $0.05, paved $0.12, highway $0.25 per tile per day), or the lane revenue/base pay must rise, or upkeep should be included in the harness before it goes live.

Upkeep rates per tile per year: dirt $146, paved $365, highway $803. Over 10 years, highway upkeep per tile ($8,030) is 8.9× its $900 build cost.

### 5.7 Loans and financing

| Rule | OpenTTD (default) | Tycoon 3D (normal, library only) |
|---|---|---|
| Starting cash | £100,000, 100% funded by loan | $50,000 cash, no debt |
| Starting debt | £100,000 | $0 |
| Max total loan | £300,000 (200% above starting loan; 3× cash) | $20,000 = 40% of starting cash |
| Max single loan | no separate small cap (step £10,000) | $10,000 |
| Active loans | 1 loan balance | up to 3 loans |
| Interest rate | 2% per year, fixed | 0.1% per day = **36.5% per year** simple |
| Interest on negative cash | yes, same rate | no such rule |
| Cost of $10,000 / £10,000 for 1 year | £200 | **$3,650** (18.25× face value) |
| Cost of max loan for 1 year | £6,000 on £300,000 | $7,300 on $20,000 |
| Live? | yes, from turn 1 (starting loan, borrow/repay in company window) | **no** — no caller for borrow, repay or daily interest |

Concrete burden in Tycoon 3D numbers: on normal, the max $20,000 loan costs `max(1, round($20,000 × 0.001)) = $20/day`. That equals **10×** the Small Truck's running cost ($2/day) and **44%** of the harness starter lane's $45.45/day net. If the player borrows $10,000 (the largest single loan), interest is $10/day, still 5× truck running cost. At 36.5%/year simple, a loan is expensive relative to every vehicle's annual running cost share (7.5–24.3%) and to the $140 delivery fee; borrowing only makes sense for short spikes or when a route pays back in under ~3 years. In OpenTTD the starting loan is the normal way to begin, and a 2% rate on £100,000 is £2,000/year against a single coal truck's £421/year running cost — cheap capital that scales with the company. Tycoon 3D's harder loan limits and high rate are defensible as a design choice, but 36.5%/year is about 18× OpenTTD's rate and should be a deliberate setting, not an accident of daily vs yearly units.

### 5.8 Company value and unlock thresholds

| Rule | OpenTTD | Tycoon 3D |
|---|---|---|
| Formula | station facilities × ~£2,500 + 1.5 × Σ vehicle value + cash − loan, min £1 | cash + resale + caller infrastructure + caller contracts − debt |
| Vehicle contribution | 1.5 × current depreciated value | resale value, at most 100% of purchase, at least 25% |
| Infrastructure | station facilities count automatically | caller-supplied; no live source |
| Contracts | not part of value | caller-supplied; no live source |
| Live display | company value in company/finance windows | `financePanel` exists but is not mounted |
| Failure | bankruptcy if cash − loan < −max_loan | no bankruptcy rule |

Concrete effect of the vehicle multiplier:

- OpenTTD: buying a Kirby Paul Tank for £8,203 changes cash by −£8,203 and vehicle assets by +£12,305 (1.5 × £8,203), so company value rises by **+£4,102** (+50% of the purchase price) at the moment of purchase.
- Tycoon 3D: buying a $3,000 Small Truck changes cash by −$3,000 and resale by +$3,000 (condition 1, age 0, mileage 0), so total company value changes by **$0**. After wear it falls: a 5-year-old truck at condition 0.8 is worth $2,475, so the same purchase has lost $525 of value.
- Tycoon 3D unlock thresholds of $2,000,000 (`long_jet`, `container_liner`) and $5,000,000 (`e_jet`) are checked against **cash + fleet resale only**, ignoring infrastructure and contracts. One truck-year in the headless probe ends with $56,399 cash and roughly $2,900 truck resale → about **$59,000** company value, so the $2M gate is roughly 34× the first-truck year result. It is reachable by scaling a fleet, but slower than OpenTTD's 1.5× fleet valuation and invisible while scaled, because no live panel shows the number.

### 5.9 Contracts and rewards

Contracts (`src/data/economy/contracts.ts`) are data plus library code; `acceptContract` and `recordContractProgress` have no live importer. Their numbers against map production:

| Contract | Goal | Deadline | Reward | Production reality |
|---|---|---:|---:|---|
| `starter_contract` First Grain Run | 40 grain | 15 days | $2,500 | One farm makes 1.5/day → 22.5 in 15 days; needs 2 farms (3/day → 40 in 13.3 days) |
| `fuel_run` Fuel Run | 120 fuel | 20 days | $6,000 | One refinery makes 0.75 fuel/day → 15 in 20 days; needs 8 refineries |
| `chem_run` Chem Run | 100 chemicals | 25 days | $9,000 | One refinery makes 0.75 chemicals/day → 18.75 in 25 days; needs 6 refineries |
| `clean_fuel` Clean Fuel | 200 fuel | 30 days | $14,000 | One refinery makes 22.5 in 30 days; needs 9 refineries |
| `rail_haul` Rail Haul | 200 units by train | 30 days | $5,000 | Not reachable early: no starter loco and rail build is not wired in `main.ts` |
| `sea_delivery` Sea Delivery | 15 boat deliveries | 30 days | $7,000 | Depends on 10 routes milestone and boat construction |

`INDUSTRY_PLAN` places one of each of the 24 industry types, so a standard map has **one farm and one refinery**. Deadlines run 15–30 game days = **30–60 real seconds at 1×** (7.5–15 s at 4×). Even if contracts were wired tomorrow, the four cargo contracts would be impossible or near-impossible on a normal map without changing amounts, deadlines, rewards or industry counts. Rewards relative to vehicle prices: $2,500 = 83% of a Small Truck; $14,000 = 47% of a Harbour Tanker ($30,000) or 61% of the e_tanker truck ($23,000; ship version $130,000). OpenTTD's economy does not use milestone contracts to gate vehicles; it gates by intro year and money.

### 5.10 Progression timeline

| Milestone | OpenTTD | Tycoon 3D |
|---|---|---|
| Vehicle availability | Intro year + purchase price; 32 cargo types; full roster in shops by year | 7 starter types; 12 of 77 by 2015 with no milestones; 74 of 77 with all milestones by 2015 |
| First non-truck mode | Any vehicle type can be bought if the player can afford it and has built the infrastructure | First loco needs 4 vehicles owned; first boat needs 10 routes; first plane needs 15 routes |
| Last introduction | Base Set roster spread over many decades | 2015 (15 years after start = ~3.0 real hours at 1×, ~45 min at 4×); nothing new after that |
| Contract gating | none for standard engines | 5 contract-listed types unlock by year alone (contract bypassed); 3 types need $2M–$5M company value |
| Difficulty | max loan, interest, costs (Low/Medium/High), breakdowns, competitors, recessions | start cash, loan limits, rival strength, event pressure; interest rate and all costs same at every level |
| Reliability over a long game | engines have a design life and reliability decays; depot service restores reliability | condition decays 0.25 per 8 years + 0.35 per 8,000 tiles, floor 0.05; service restores to 1; no vehicle retirement |

## 6. Scorecard: where payback, pacing or progression differs

| # | Area | Verdict vs OpenTTD | Evidence |
|---|---|---|---|
| 1 | Real-time clock | **Matches** | 12.15 vs 12.17 min/year |
| 2 | Short-haul truck pay | **More generous** (~2× per vehicle price) | 12.3% vs 5.8% of truck price at 18 tiles |
| 3 | Long-haul pay | **Close** | 30.4% vs 29.2% of vehicle price at 90 tiles |
| 4 | Late-delivery penalty | **Weaker** (0.8 floor) | 3× late still pays 0.8 time factor; OpenTTD coal falls to 3.5% after 25 min |
| 5 | Perishable penalty | **Much harsher** | milk loses 77% in 4.1 days; OpenTTD food loses ~1% in 5 days |
| 6 | Running cost share | **2.0–2.6× higher** | 14.6–24.3% vs 7.5–10.0% of purchase per year |
| 7 | Payback in harness | **At low edge / distorted** | 5.1–5.9 min; train lane 1.4–1.6 min with live rail costs |
| 8 | Road upkeep | **Not charged; would break highway** | 18-tile dirt $7.2/day, highway $39.6/day → 39.9 min payback |
| 9 | Loans | **Not live; rate ~18× higher when measured per year** | 0.1%/day = 36.5%/yr, max $20k vs £300k at 2%/yr |
| 10 | Company value | **Not live; no 1.5× vehicle value** | purchase adds $0 vs +50% in OpenTTD; $2M/$5M gates use cash+resale |
| 11 | Unlock gating | **New layer, with loopholes** | 5 contract types open by year; 3 locked at $2M–$5M; no starter loco/boat/plane |
| 12 | Contracts | **Not live and mis-tuned** | 40 grain/15 d vs 1.5 grain/day; 120 fuel/20 d vs 0.75 fuel/day |
| 13 | Build cost / harness | **Mismatch** | train track $1,500 harness vs $80 live; boat/plane use reference types |
| 14 | Roster integrity | **Small defect** | 78 entries, 77 unique; `e_tanker` duplicate truck + boat |
| 15 | Cycles and inflation | **Not live; none** | `cycleCargoPayment` has no live caller; no inflation in either default OpenTTD or Tycoon 3D |

## 7. Card-sized tuning proposals

These are proposals only. No source files, data files or cards were changed.

| # | Proposal (suggested id) | Scope | Concrete change | Why |
|---|---|---|---|---|
| 1 | Wire road upkeep and add it to the harness (`ECO-xxx` / `QA-xxx`) | `src/sim/roads/maintenance.ts`, `src/sim/core/tick.ts`, `scripts/balance.ts`, `src/data/roads.ts` | Call `chargeRoadMaintenance` on day rollover or remove dead upkeep; lower rates to dirt $0.05, paved $0.12, highway $0.25 per tile per day (18-tile dirt = $0.90/day = $329/yr); add 18-tile upkeep to lane cost | As written, highway upkeep would push the starter lane payback to 39.9 min and dirt upkeep alone is 88% of truck price per year |
| 2 | Rebase harness costs to live build costs and retune lanes (`QA-xxx` / `BAL-xxx`) | `scripts/balance.ts`, `src/data/vehicles/balance.ts`, `src/data/vehicles/*.ts` | Use live rail $80/tile + $30/grade and $1,800 station, live docks ($3,000/$14,000) and airports ($6,000), and real roster boats/planes instead of reference types; rerun 5–15 min window | Train lane pays back in 1.4–1.6 min with live rail costs; current boat/plane references are not buyable live types |
| 3 | Fix contract-only unlock loophole (`VEH-xxx` / `ECO-xxx`) | `src/sim/unlocks/rules.ts` | Treat empty year+milestone rules with a contract as not `requirementsMet` (contract only), or add real year/milestone requirements; test all five types stay locked until contract completes | Five contract types currently open by year with no contract, making contracts decorative |
| 4 | Make contracts live and achievable (`ECO-xxx`) | `src/sim/economy/contracts.ts`, `src/sim/core/tick.ts`, `src/data/economy/contracts.ts`, UI panel | Track deliveries by cargo on the live tick, expire on day rollover, pay rewards; raise deadlines to 60–120 days or lower goals (starter grain 20 in 30 days; fuel 30 in 60 days) and display progress | Current goals need 2–9 industries; standard map has one refinery and one farm; deadlines are 30–60 real seconds at 1× |
| 5 | Live loans and realistic interest (`ECO-xxx`) | `src/sim/economy/loans.ts`, `src/sim/core/tick.ts`, `src/ui/panels/financePanel.ts`, `src/main.ts` | Add borrow/repay actions and daily interest; lower normal daily rate to ~0.0055% (2%/yr) or 0.01% (3.65%/yr); raise normal max debt to $50,000 (100% of start) and single loan to $25,000; keep hard limits tighter | 0.1%/day = 36.5%/yr costs $20/day on max debt = 44% of starter lane net and is 18× OpenTTD's 2%/yr with 15× less borrowing capacity |
| 6 | Mount finance panel and live company value (`UI-xxx` / `ECO-xxx`) | `src/ui/panels/financePanel.ts`, `src/main.ts`, `src/sim/economy/companyValue.ts`, `src/sim/unlocks/milestones.ts` | Show company value, cash, debt, resale and ledger in a live panel; compute infrastructure value from roads/track/docks/airports; count fleet at 1.5× resale in the milestone stat (matching OpenTTD's 1.5× vehicle value) or remove infrastructure/contracts from the panel formula | Company value has no live caller, unlock thresholds of $2M–$5M use cash+resale only, and buying a vehicle adds $0 value |
| 7 | Soften perishable decay for normal trips (`CRG-xxx`) | `src/data/cargo/catalog.ts`, `src/sim/cargo/lots.ts` | Extend milk `freshDays` 1→2 and spoilDays 5→8, bread freshDays 2→3, or apply freshness from a grace period that covers a typical 18-tile run (~4 days); raise pay rates for milk/bread to compensate | Milk loses 77% of pay on a normal 4.1-day 18-tile run; OpenTTD food loses ~1% over 5 days |
| 8 | Make lateness matter gradually (`CRG-xxx` / `FLT-xxx`) | `src/data/costs.ts`, `src/sim/cargo/payments.ts` | Lower `timeFactorMin` from 0.8 to ~0.4–0.5 and let the drop continue over a longer lateness range (e.g. drop 0.3 per 100% extra time to a 0.5 floor), with a clear warning in the route/delivery UI | At the 0.8 floor, a trip 2× slower than ideal pays the same time factor as a trip 5× slower; OpenTTD coal retains 56% after 10 min and 3.5% after 25 min |
| 9 | Rebalance unlock gates (`VEH-xxx`) | `src/data/vehicles/{railRoster,ships,aircraft,stage*}.ts`, `src/sim/unlocks/milestones.ts` | Lower company-value gates ($500k/$1M instead of $2M/$5M) or count 1.5× resale + infrastructure; add intro years after 2015 (2020–2030) if long games should keep releasing models; add a cheap starter loco or lower `yard_shunter` to 2 vehicles owned | 3 types stay locked at $2M–$5M; first boat needs 10 routes (≈ $70k upfront) and first plane 15 routes; nothing new after 2015 |
| 10 | Normalize vehicle running costs (`BAL-xxx`) | `src/data/vehicles/*.ts`, `src/data/vehicles/balance.ts`, `scripts/balance.ts` | Reduce era-1 running costs by ~40–50% (Small Truck $2→$1.2/day, Sky Hopper $7→$4/day) or raise purchase prices, aiming for 9–12% of purchase per year like OpenTTD; keep late electric units cheap to run | Era-1 running share is 2.0–2.6× OpenTTD's; fixed cost dominates slow routes and small cargo flows |
| 11 | Wire economic cycles or remove dead claims (`ECO-xxx`) | `src/sim/economy/cycles.ts`, `src/sim/fleet/liveTick.ts`, `src/sim/cargo/payments.ts` | Either apply `cycleCargoPayment` at the current day in live payments and show the cycle phase in the HUD, or document cycles as not live | `cycleCargoPayment` has no live caller; payment never varies over time, unlike the 365-day cycle data suggests |
| 12 | Fix duplicate `e_tanker` id (`VEH-xxx` / `FND-xxx`) | `src/data/vehicles/ships.ts`, `src/sim/unlocks/registry.ts` | Rename the ship id (e.g. `e_ship_tanker`) or make the registry reject duplicate ids | 78 entries produce 77 unique ids; the $130,000 ship is dropped from registries keyed by id |
| 13 | Expose difficulty and scenario setup in New game (`UI-xxx` / `RIV-xxx`) | `src/main.ts`, `src/ui/panels/menu.ts`, `src/sim/scenarios/live.ts` | Call the live scenario/difficulty setup from the New Game action and show starting cash, loan limits and rivals | `Simulation.newGame(seed?)` takes only a seed; `startLiveScenario` has no importer; difficulty is unreachable from the live menu |

Suggested order: 12 and 3 first (small, fix correctness), then 2 and 1 (make the balance harness honest), then 4, 5 and 6 (make the economy systems live), then 7–11 (retune numbers against the fixed harness).

## 8. Checks

- `bun test tests/balance tests/cargo tests/economy tests/vehicles` — PASS: 344 tests, 0 fail, 99,248 expect() calls across 52 files (7.1 s).
- `bun run check` — PASS: 1,900 tests, 0 fail, 2,038,027 expect() calls across 269 files (126.6 s); typecheck PASS, build PASS, board verify PASS, tests PASS.
- `bun scripts/balance.ts` — exit 0, "Failures: none"; numbers quoted in sections 1, 4 and 5.
- `bun scripts/headless.ts --seed 1 --years 1 --trucks 1` — exit 0; 32 deliveries, income $15,529, final money $56,399.
- No source files were changed; only `docs/design/analysis-openttd-economy-reference.md` was added.

## Appendix A: OpenTTD cargo payment constants (32 cargos)

Constants from [`src/table/cargo_const.h`](https://github.com/OpenTTD/OpenTTD/blob/master/src/table/cargo_const.h) and the [Cargo income](https://wiki.openttd.org/en/Manual/Game%20Mechanics/Cargo%20income) table. `Days1` and `Days2` are transit periods of 185 ticks (2.5 game days, 4.995 s at 1×). Base payment is before difficulty/inflation multipliers.

| Cargo | Base payment | Days1 | Days2 |
|---|---:|---:|---:|
| Batteries | 4322 | 2 | 30 |
| Bubbles | 5077 | 20 | 80 |
| Candyfloss | 5005 | 10 | 25 |
| Coal | 5916 | 7 | 255 |
| Cola | 4892 | 5 | 75 |
| Copper Ore | 4892 | 12 | 255 |
| Diamonds | 5802 | 10 | 255 |
| Fizzy Drinks | 6250 | 30 | 50 |
| Food | 5688 | 0 | 30 |
| Fruit | 4209 | 0 | 15 |
| Gold | 5802 | 10 | 40 |
| Goods | 6144 | 5 | 28 |
| Grain | 4778 | 4 | 40 |
| Iron Ore | 5120 | 9 | 255 |
| Livestock | 4322 | 4 | 18 |
| Mail | 4550 | 20 | 90 |
| Maize | 4322 | 4 | 40 |
| Oil, temperate/arctic | 4437 | 25 | 255 |
| Oil, subtropical | 4892 | 25 | 255 |
| Paper | 5461 | 7 | 60 |
| Passengers | 3185 | 0 | 24 |
| Plastic | 4664 | 30 | 255 |
| Rubber | 4437 | 2 | 20 |
| Steel | 5688 | 7 | 255 |
| Sugar | 4437 | 20 | 255 |
| Sweets | 6144 | 8 | 40 |
| Toffee | 4778 | 14 | 60 |
| Toys | 5574 | 25 | 255 |
| Valuables | 7509 | 1 | 32 |
| Water | 4664 | 20 | 80 |
| Wheat | 4778 | 4 | 40 |
| Wood | 5005 | 15 | 255 |
| Wood, subtropical | 7964 | 15 | 255 |

Full-rate pay per unit-tile = `base × 255 / 2,097,152` = `base × 0.0001216` (for example Coal 5916 → 0.719; Grain 4778 → 0.581; Passengers 3185 → 0.387; Valuables 7509 → 0.913). Tycoon 3D's comparable full-rate factors before class and time multipliers are 1.25–3.60 per unit-tile, plus the flexible $140 fixed fee.
