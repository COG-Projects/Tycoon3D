# Industry chains and cargo catalog

Status: design and data catalog for `CRG-015` (worker-industry). This document and the two catalog files are the source of truth for cargo, industry, recipe and chain content.

- Cargo catalog: `src/data/cargo/catalog.ts`
- Industry, recipe and chain catalog: `src/data/industries/catalog.ts`
- Checks: `tests/cargo/CRG-015.test.ts`

## 1. Why this design

The game needs more than one food chain and one timber chain. It needs chains that are easy to read, but that still give the player real choices. The design takes the OpenTTD temperate economy as a base (farm to food, forest to sawmill, oil to refinery, iron ore and coal to steel, factory goods for towns) and borrows two ideas from larger industry mods such as FIRS: multi-input recipes and by-products.

Everything stays simple enough for a small truck game:

- **8 chains** made from **19 cargos**, **24 industries** and **28 recipes**.
- **Tiered pay.** Raw cargos pay less per unit and tile, processed goods pay more, and final goods pay the most.
- **Multi-input recipes.** The steel mill needs iron ore **and** stone. The factory needs planks **and** steel. Both turn one route into a small network.
- **A by-product that opens a chain.** Oil refineries make fuel and, as a by-product, chemicals. Chemicals feed the chemical plant, which makes medicine for pharmacies. Nothing is wasted.
- **Competing buyers.** Planks go to the furniture workshop or the factory. Steel goes to the machine works or the factory. Fuel goes to fuel depots, power plants and town stops. The player must decide which route pays best.
- **Town demand.** Bread, milk, goods, fuel, mail and parcels can go to town stops to grow towns. Each category has a growth value.
- **Age profiles.** Bread, milk and medicine spoil quickly. Mail and parcels also decay. Fast, reliable routes matter more for these cargos than for dry bulk.

## 2. Data model

All data is plain TypeScript under `src/data/`. It has no Three.js imports. Ids are stable strings; saves store industry type ids and cargo ids, so new content must append ids, not rename them.

### Cargo (`CargoTypeDef`)

| Field | Meaning |
|---|---|
| `id`, `name`, `description` | Stable id and player-facing text. |
| `cargoClass` | `general`, `bulk`, `liquid`, `chilled`, `heavy` or `mail`. Vehicle classes use this for compatibility. |
| `payRatePerUnitPerTile` | Pay per unit per tile at full freshness, before the time factor. |
| `color` | Legend and truck cargo box colour (`0xRRGGBB`). |
| `townDemand` | `food`, `goods`, `fuel`, `mail` or `null`. Towns accept these cargos for growth. |
| `age` | `freshDays`, `decayPerDay`, `spoilDays`. Full value lasts `freshDays`; after that value drops by `decayPerDay` of full value per day; the cargo is removed at `spoilDays`. |

Age profiles are named in `CARGO_AGE_PROFILES`:

| Profile | Fresh days | Decay per day | Spoil days | Used by |
|---|---:|---:|---:|---|
| `dry` | 30 | 1% | 130 | grain, flour, logs, planks, furniture, stone, iron ore, coal, steel, machinery, goods, crude oil, fuel, chemicals |
| `post` | 5 | 5% | 25 | mail, parcels |
| `bread` | 2 | 20% | 7 | bread |
| `milk` | 1 | 25% | 5 | milk |
| `medicine` | 10 | 10% | 20 | medicine |

Each profile reaches zero value exactly on its spoil day.

### Recipe (`RecipeDef`)

- `inputs`: cargo units consumed per batch. Empty for producer recipes.
- `outputs`: main cargo units made per batch. Empty for consumer recipes.
- `byproducts`: extra cargo units made with the outputs. Empty when there are none.
- `batchesPerDay`: batches per game day (20 ticks) at full supply. For consumer recipes it is the most units the buyer takes per day. Cargo amounts are integers. The simulation may keep a small deterministic accumulator for partial batches; money and cargo stock stay integers.

Kind rules, checked by the test:

- **Producer:** no inputs, at least one output or by-product.
- **Processor:** at least one input and at least one output.
- **Consumer:** at least one input, no outputs and no by-products. `batchesPerDay` is daily demand.

Every recipe id is owned by exactly one industry and listed in its `recipeIds`. Every cargo is produced by some recipe and consumed by some recipe.

### Industry (`IndustryTypeDef`)

- `kind`: `producer`, `processor` or `consumer`.
- `recipeIds`: the recipes the industry runs.
- `model`: low-poly 3D model id. All 24 ids are unique.
- `footprint`: irregular, connected polyomino of 6–8 tiles, stored as offsets from anchor `[0, 0]`. The renderer rotates it in quarter turns with `rotateOffset`.
- `wallColor`, `roofColor`, `accentColor`: building colours.
- `storage`: `inputCap` per input cargo (processors only) and `outputCap` per output cargo (producers and processors).
- `placement`: target terrain and spacing for the generator. `landscape` is `flat`, `hills`, `forest` or `town`; `minTownDistance` is in tiles; `nearWater` asks for a coast or river site.

### Chain (`IndustryChainDef`)

- `id`, `name`, `description`: identity and player-facing text.
- `links`: cargo handoffs `{ from, to, cargoId }`. A chain is a set of links, not a linear list, because several chains branch (two inputs into the steel mill, two buyers for fuel). Every link must match a real recipe handoff: `from` makes the cargo and `to` takes it. Every handoff implied by the recipes appears in at least one chain, so the chain data is a complete and truthful map of the economy. HUD legends must render chains from `links`.

## 3. Cargo catalog

| Cargo | Class | Pay rate | Town demand | Age profile |
|---|---|---:|---|---|
| `grain` | bulk | 1.45 | - | dry |
| `flour` | general | 2.15 | - | dry |
| `bread` | chilled | 3.15 | food | bread |
| `logs` | bulk | 1.35 | - | dry |
| `planks` | general | 2.05 | - | dry |
| `furniture` | general | 3.40 | - | dry |
| `milk` | chilled | 1.80 | food | milk |
| `stone` | bulk | 1.30 | - | dry |
| `iron_ore` | bulk | 1.50 | - | dry |
| `coal` | bulk | 1.25 | - | dry |
| `steel` | heavy | 2.35 | - | dry |
| `machinery` | heavy | 3.20 | - | dry |
| `goods` | general | 3.05 | goods | dry |
| `crude_oil` | liquid | 1.65 | - | dry |
| `fuel` | liquid | 2.75 | fuel | dry |
| `chemicals` | liquid | 2.40 | - | dry |
| `medicine` | chilled | 3.60 | - | medicine |
| `mail` | mail | 2.30 | mail | post |
| `parcels` | general | 2.50 | mail | post |

The first six rows keep the live values from `src/data/cargoTypes.ts` (ids, names, descriptions, rates, colours). All six cargo classes are used.

## 4. Industry catalog

Tiles is the footprint size. Live means the industry exists in the current game.

| Industry | Kind | Model | Tiles | Recipes | Placement |
|---|---|---|---:|---|---|
| `farm` (live) | producer | `farm` | 7 | grow_grain | flat, 3 from town |
| `mill` (live) | processor | `mill` | 7 | mill_grain | flat, 3 |
| `bakery` (live) | processor | `bakery` | 6 | bake_bread | town |
| `market` (live) | consumer | `market` | 8 | sell_bread, sell_goods, sell_machinery | town |
| `logging_camp` (live) | producer | `logging_camp` | 7 | cut_logs | forest, 4 |
| `sawmill` (live) | processor | `sawmill` | 7 | saw_logs | forest, 4 |
| `furniture_workshop` (live) | processor | `furniture_workshop` | 8 | make_furniture | flat, 2 |
| `furniture_store` (live) | consumer | `furniture_store` | 6 | sell_furniture | town |
| `dairy` | producer | `dairy` | 7 | milk_cows | flat, 4 |
| `cold_store` | consumer | `cold_store` | 7 | store_milk | town |
| `quarry` | producer | `quarry` | 8 | cut_stone | hills, 5 |
| `mine` | producer | `mine` | 8 | dig_iron_ore | hills, 5 |
| `coal_mine` | producer | `coal_mine` | 8 | dig_coal | hills, 5 |
| `steel_mill` | processor | `steel_mill` | 8 | smelt_steel | flat, 4 |
| `machine_works` | processor | `machine_works` | 8 | build_machinery | flat, 3 |
| `factory` | processor | `factory` | 8 | make_goods | flat, 3 |
| `oil_well` | producer | `oil_well` | 7 | pump_oil | flat, 5, near water |
| `refinery` | processor | `refinery` | 8 | refine_oil | flat, 4, near water |
| `fuel_depot` | consumer | `fuel_depot` | 7 | sell_fuel | town |
| `power_plant` | consumer | `power_plant` | 8 | burn_coal, burn_fuel | flat, 6, near water |
| `chemical_plant` | processor | `chemical_plant` | 8 | make_medicine | flat, 5, near water |
| `pharmacy` | consumer | `pharmacy` | 6 | sell_medicine | town |
| `post_office` | producer | `post_office` | 6 | collect_post | town |
| `sorting_hub` | consumer | `sorting_hub` | 8 | sort_mail, sort_parcels | flat, 1 |

The first eight industries keep the ids, names, kinds, footprints, models and colours of the live `src/data/industries.ts` data. Their output rates also match: farm 1.5 grain/day, mill 1.4 flour/day, bakery 1.3 bread/day, logging camp 1.5 logs/day, sawmill 1.4 planks/day and furniture workshop 1.3 furniture/day. The market now also accepts goods and machinery in the catalog, and the market description says so.

## 5. Recipes, by-products and throughput

Rates are at full supply.

| Industry | Recipe | Inputs per batch | Outputs (by-products) | Batches/day | Units/day |
|---|---|---|---|---:|---|
| farm | grow_grain | - | grain | 1.5 | 1.5 grain |
| mill | mill_grain | 1 grain | flour | 1.4 | 1.4 flour |
| bakery | bake_bread | 1 flour | bread | 1.3 | 1.3 bread |
| market | sell_bread | 1 bread | - | 2.0 | 2.0 bread demand |
| market | sell_goods | 1 goods | - | 1.2 | 1.2 goods demand |
| market | sell_machinery | 1 machinery | - | 0.9 | 0.9 machinery demand |
| logging_camp | cut_logs | - | logs | 1.5 | 1.5 logs |
| sawmill | saw_logs | 1 logs | planks | 1.4 | 1.4 planks |
| furniture_workshop | make_furniture | 1 planks | furniture | 1.3 | 1.3 furniture |
| furniture_store | sell_furniture | 1 furniture | - | 1.5 | 1.5 furniture demand |
| dairy | milk_cows | - | milk | 1.5 | 1.5 milk |
| cold_store | store_milk | 1 milk | - | 1.5 | 1.5 milk demand |
| quarry | cut_stone | - | stone | 1.5 | 1.5 stone |
| mine | dig_iron_ore | - | iron_ore | 1.5 | 1.5 iron ore |
| coal_mine | dig_coal | - | coal | 1.5 | 1.5 coal |
| steel_mill | smelt_steel | 1 iron_ore + 1 stone | steel | 1.5 | 1.5 steel |
| machine_works | build_machinery | 1 steel | machinery | 0.8 | 0.8 machinery |
| factory | make_goods | 1 planks + 1 steel | goods | 0.7 | 0.7 goods |
| oil_well | pump_oil | - | crude_oil | 1.5 | 1.5 crude oil |
| refinery | refine_oil | 2 crude_oil | fuel (chemicals) | 0.75 | 0.75 fuel + 0.75 chemicals |
| fuel_depot | sell_fuel | 1 fuel | - | 1.0 | 1.0 fuel demand |
| power_plant | burn_coal | 1 coal | - | 1.5 | 1.5 coal demand |
| power_plant | burn_fuel | 1 fuel | - | 0.5 | 0.5 fuel demand |
| chemical_plant | make_medicine | 1 chemicals | medicine | 0.75 | 0.75 medicine |
| pharmacy | sell_medicine | 1 medicine | - | 1.0 | 1.0 medicine demand |
| post_office | collect_post | - | mail + parcels | 1.5 | 1.5 mail + 1.5 parcels |
| sorting_hub | sort_mail | 1 mail | - | 1.5 | 1.5 mail demand |
| sorting_hub | sort_parcels | 1 parcels | - | 1.5 | 1.5 parcels demand |

Flow checks built into the numbers:

- One quarry and one mine feed one steel mill at full rate (1.5 stone and 1.5 iron ore per day). The steel mill makes 1.5 steel per day. The machine works (0.8) and factory (0.7) together use exactly 1.5 steel per day.
- One oil well feeds one refinery (1.5 crude oil per day). The refinery makes 0.75 fuel and 0.75 chemicals per day. The chemical plant uses all 0.75 chemicals to make 0.75 medicine.
- One coal mine feeds one power plant at full rate (1.5 coal per day).
- One dairy fills one cold store (1.5 milk per day). One post office fills one sorting hub's daily demand for both mail and parcels (1.5 each per day).
- Planks are short: one sawmill makes 1.4 planks per day, while a furniture workshop wants 1.3 and a factory wants 0.7. Fuel is short too: one refinery makes 0.75 per day, while a fuel depot wants 1.0 and a power plant wants 0.5. These shortages are on purpose; they make route choice and extra trucks matter.

## 6. Chains

Chains are stored as link sets; this table shows how the links read.

| Chain | Flow | Handoffs | Town link |
|---|---|---|---|
| `food` | farm -> mill -> bakery -> market | grain, flour, bread | bread is food demand |
| `dairy` | dairy -> cold_store | milk | milk is food demand |
| `timber` | logging_camp -> sawmill -> furniture_workshop -> furniture_store | logs, planks, furniture | - |
| `manufacturing` | quarry + mine -> steel_mill -> machine_works -> market | stone, iron_ore, steel, machinery | - |
| `goods` | sawmill + steel_mill -> factory -> market | planks, steel, goods | goods is goods demand |
| `fuel` | oil_well -> refinery -> fuel_depot; refinery -> power_plant; coal_mine -> power_plant | crude_oil, fuel, coal | fuel is fuel demand |
| `medicine` | refinery -> chemical_plant -> pharmacy | chemicals (by-product), medicine | - |
| `mail` | post_office -> sorting_hub | mail, parcels | mail and parcels are mail demand |

The `goods` chain crosses the timber and manufacturing chains: sawmill planks and steel mill steel meet at the factory. The `medicine` chain picks up at the refinery by-product from the fuel chain; the `oil_well -> refinery` crude oil link is listed in the `fuel` chain. The `market` is the shared end buyer for bread, goods and machinery.

## 7. Town demand

Towns accept six cargos in four categories, defined by `townDemand` on each cargo and `TOWN_DEMAND_TYPES` in the cargo catalog:

| Category | Cargos | Growth per unit | Why |
|---|---|---:|---|
| food | bread, milk | 1 | Feeds the town. |
| goods | goods | 2 | Household goods grow shops and homes; the strongest growth driver. |
| fuel | fuel | 1 | Keeps homes and workshops running. |
| mail | mail, parcels | 1 | Connects the town to the network. |

Town stops should accept every cargo with a matching `townDemand` category. `TWN-001` turns deliveries into growth points with these weights. Industry consumers (market, cold store, sorting hub, fuel depot, etc.) also buy some of the same cargos, so players can choose between a town stop and an industry buyer.

## 8. Footprints, models and placement

- Every footprint is a connected irregular shape of 6–8 tiles. It always includes anchor `[0, 0]`, and `rotateOffset` turns it in quarter turns. The industry sits on one flat pad, as in the live generator.
- The eight live ids keep their live footprints and models. The 16 new industries have new shapes and 16 new model ids: `dairy`, `cold_store`, `quarry`, `mine`, `coal_mine`, `steel_mill`, `machine_works`, `factory`, `oil_well`, `refinery`, `fuel_depot`, `power_plant`, `chemical_plant`, `pharmacy`, `post_office`, `sorting_hub`.
- New model ids need builders in `src/render/industryModels.ts`. Each should have a distinct silhouette that matches the industry: for example, a headframe and spoil heap for the mines, a gantry and furnace glow for the steel mill, tanks and flare stack for the refinery, cooling towers for the power plant, a striped post box and sorting bays for the post office. Until those builders exist, the renderer switch has no case for them and draws an empty group; wiring the catalog to the renderer belongs to the model task.
- `placement` is the target for the industry placement generator (`CRG-013`). The live generator ignores it for now and keeps using `INDUSTRY_PLAN` (the eight live ids) so current maps and saves do not change.

## 9. Migration from the live data files

The two catalog files are the source of truth. `src/data/cargoTypes.ts` and `src/data/industries.ts` are the live compatibility layer that the game reads today. `CRG-015` does not own those files or the sim, renderer, save or HUD, so the move happens in follow-up tasks. While both copies exist, `tests/cargo/CRG-015.test.ts` checks that the live entries match the catalog.

### `src/data/cargoTypes.ts` -> `src/data/cargo/catalog.ts`

1. The six live entries are copied unchanged (ids, names, descriptions, rates, colours). New fields (`cargoClass`, `townDemand`, `age`) are additive; code that reads only the old fields keeps working.
2. Follow-up change to `cargoTypes.ts`: re-export `CARGO_CATALOG as CARGO_TYPES` and make `getCargoType` delegate to `getCargo`. `CargoType` can become an alias of `CargoTypeDef` or stay the narrow legacy interface.
3. No save bump is needed for this move: cargo ids and the save shape stay the same. Consumers of `getCargoType` (`simulation.ts`, `renderer.ts`, `hud.ts`) need no change, and `save.ts` imports `CARGO_TYPES` directly for validation, so it keeps working while the legacy file re-exports the catalog.
4. `CRG-001` and `CRG-002` can then build their stage data on `cargoClass`, `age` and `townDemand` instead of adding a second cargo list.

### `src/data/industries.ts` -> `src/data/industries/catalog.ts`

1. The eight live entries are copied with the same ids, names, kinds, descriptions (except the market, which now mentions goods and machinery), colours, footprints and models. `productionPerDay`, `maxStock` and `inputCap` map to the recipes and `storage` as follows:
   - `productionPerDay` -> sum of `outputs.amount * batchesPerDay` for the industry's recipes (exact match for all eight live entries).
   - `maxStock` -> `storage.outputCap`; `inputCap` -> `storage.inputCap`.
   - `inputCargoId` / `outputCargoId` -> recipe inputs and outputs. Consumers have no outputs.
2. Keep `INDUSTRY_PLAN` in the legacy file as the eight live ids until `CRG-013` adds chain-aware placement. Do not point the live generator at all 24 catalog entries at once.
3. Follow-up change to `industries.ts`: derive the legacy `INDUSTRY_TYPES` view from the catalog (first recipe for `inputCargoId`/`outputCargoId`/`productionPerDay`, `storage` for the caps) and re-export `rotateOffset`. `save.ts` imports `INDUSTRY_TYPES` and `rotateOffset` directly, so it keeps working through this adapter. The legacy HUD (`hud.ts`) imports `INDUSTRY_CHAINS` and `getIndustryType` and draws `steps` as an arrow row; it keeps reading the legacy two-chain view until a UI task rebuilds the chain legend from catalog `links` and handles all 24 industries. Catalog chains have no linear `steps` field because several chains branch.
4. Recipe-native simulation is a larger change, owned by the cargo/sim cards: `CRG-003` (industry types, models, placement), `CRG-004` (recipes and by-products), `CRG-005` (five production chains), `CRG-011` (production and caps), `CRG-012` (acceptance and daily demand), `TWN-001` (town demand), `CRG-013` (placement), plus renderer model builders and the HUD chain legend.
5. When the sim moves from single `inputCargoId`/`outputCargoId` stock to per-cargo input/output stock, demand counters and recipe accumulators, the save shape changes. Bump the save version and add a migration then (the planned fleet save is v8; coordinate with the Foreman so the next free version is used). Existing saves store industry `typeId` strings and one stock pair; keeping the eight live ids means they still resolve. New industries only appear in new games.

## 10. Out of scope and follow-ups

- No sim, renderer, save, HUD or shared-file changes in `CRG-015`; only the two catalog files, this design note and the test are written.
- No balance pass yet. `CRG-014` tunes rates, pay, demand and growth from the balance harness. The throughput numbers above are the starting point.
- No new vehicle classes are defined here. `cargoClass` is the hook for the fleet roster (vans, box trucks, tippers, tankers, reefer, articulated).
- Parked ideas that fit later without changing the schema: fish and a fishery, sand and a cement works, container depot and containers, and more by-products (for example sawmill chips). Add new ids at the end of the catalogs and new chains to `INDUSTRY_CHAINS`.

## 11. Validation

`bun test tests/cargo/CRG-015.test.ts` checks:

- At least 8 cargos and 12 industries; unique cargo, industry, recipe, model and chain ids.
- Cargo classes, rates, colours, age profiles (value reaches zero by the spoil day) and town demand for all four categories.
- Every recipe input, output and by-product references a valid cargo; no recipe repeats a cargo across inputs, outputs and by-products; kind rules hold; every cargo is produced and consumed; a by-product recipe and multi-input recipes exist.
- Every industry references valid recipes and has a connected 6–8 tile footprint that includes the anchor; processor, producer and consumer storage rules hold.
- The live 6 cargos and 8 industries match the legacy files (including the seven unchanged industry descriptions), and `rotateOffset` matches the live helper.
- Every chain link is a real handoff (the source makes the cargo and the buyer takes it); chains cover every handoff implied by the recipes and every industry; the legacy food and timber chains keep their consecutive links.
- Supply and demand match where the design says they do (post, steel, stone, iron ore, crude oil, chemicals, coal, milk) and show the planned planks and fuel shortages.
- The catalog files have no Three.js imports.

`bun run typecheck` and `bun run build` must also pass.
