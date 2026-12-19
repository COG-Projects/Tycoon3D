# Edge-case bug hunt: crashes, save corruption, softlocks and exploits (QA-030)

- Card: `QA-030` (agent-a1)
- Type: read-only analysis. No source files are changed.
- Base: `main` at `09e6f6b`.
- Method: read `src/sim/core/{queries,systems,tick,state}.ts`, `src/sim/fleet/{state,actions,bulk}.ts`, `src/sim/economy/{loans,resale,ledger}.ts`, `src/sim/save/{v8,v13,v14,validate}.ts`, `src/save.ts`, and the save/QA tests. Ran read-only headless Bun probes (scripts in the system temp folder, importing `src` modules, not added to the repo) on fresh `Simulation.newGame(seed)` states and JSON clones of them. Probes covered: seeds, invalid build/order inputs, fleet buy/sell/clone/bulk/resale, tick running cost, save validation mutations and corrupt-state ticking.

All findings below are verified by probe output. Line numbers are from `main` at `09e6f6b`.

## 1. What exists

| Surface | Modules | State |
|---|---|---|
| Construction and orders facade | `src/sim/core/systems.ts`, `src/sim/core/queries.ts` | Bounds check and tile index are simple numeric compares and arithmetic; no integer check. |
| Fleet actions | `src/sim/fleet/actions.ts`, `bulk.ts`, `state.ts` | Strong shape validation and clear errors for normal inputs. |
| Resale | `src/sim/economy/resale.ts`, `actions.ts` | New units sell for purchase price; wear lowers value up to 75%. |
| Tick and costs | `src/sim/core/tick.ts`, `fleet/liveTick.ts` | Daily running cost is deducted from `state.money` with no floor or bankruptcy check. |
| Save validation | `src/save.ts`, `src/sim/save/v14.ts` -> `v13.ts` -> `v8.ts` | Checks structure, ids, occupancy, heights, station/active-order links. Money is only checked as a finite number. Loan data is not checked. |

Focused tests on the base: `bun test tests/sim/save.test.ts tests/sim/saveRoundTrip.test.ts tests/sim/QA-001.test.ts tests/sim/QA-002.test.ts tests/sim/roads.test.ts` -> 22 pass, 0 fail, 431 expect() calls across 5 files. `bun run check` -> 1838 pass, 0 fail, 259 files; PASS typecheck, build, board verify, tests. Existing tests do not cover non-integer coordinates, non-integer money, negative cash, or unvalidated loan data in saves.

## 2. Findings, ranked by impact

### F1 (High): A fractional depot is accepted, charged and saved, then the save is rejected on load (save corruption)

- Severity: High (save corruption; player loses the save).
- Reproduction:
  1. `const sim = Simulation.newGame(42)` (`money` = 50000).
  2. `sim.buildDepot(5.5, 5)` -> `{ ok: true }`.
  3. `sim.state.money` = 49200; the new depot has `tile: { x: 5.5, y: 5 }`.
  4. `validateGameState(JSON.parse(JSON.stringify(sim.state)))` -> `null`.
- Expected: non-integer tile coordinates are rejected before any charge, like `Outside the map.` or `Invalid tile.`.
- Actual: `checkDepot` only asks `inBounds` (`x >= 0 && x < size`, no integer test), `heights[indexOf]` is `undefined` (not `0`), and `indexOf(5.5, 5)` is `645.5`, so every check passes. `buildDepot` charges and pushes the depot with a fractional tile. `saveGame` accepts it, but the next `loadGame` returns `Saved game is not valid.` because `isDepotState` -> `isTileCoord` requires integer coordinates.
- Evidence: `src/sim/core/queries.ts:26-33` (`inBounds`, `indexOf`), `src/sim/core/systems.ts:563-591` (`checkDepot`, `buildDepot`), `src/sim/save/v8.ts:47-49` (`isTileCoord`), `src/sim/save/v8.ts:142-150` (`isDepotState`), `src/save.ts:46-58` (`loadGame` error).
- Probe keys: `B_fractional_depot` (`buildDepot.ok = true`, `depot.tile.x = 5.5`, `validState.value = false`).

### F2 (High): A fractional truck stop is accepted and makes the save unloadable

- Severity: High (same save-corruption class as F1).
- Reproduction:
  1. `sim = Simulation.newGame(42)`; find a tile where `sim.checkStation(x, y).ok` is true (probe: `{ x: 13, y: 68 }`).
  2. `sim.buildStation(13.5, 68.5)` -> `{ ok: true }`; station `tile: { x: 13.5, y: 68.5 }`.
  3. `validateGameState(JSON.parse(JSON.stringify(sim.state)))` -> `null`.
- Expected: reject non-integer coordinates with no charge.
- Actual: same root cause as F1; `isStationState` -> `isTileCoord` rejects the saved station on load.
- Evidence: `src/sim/core/queries.ts:26-33`, `src/sim/core/systems.ts:593-640` (`checkStation`, `buildStation`), `src/sim/save/v8.ts:152-159` (`isStationState`).
- Probe key: `D_fractional_station`.

### F3 (High): A fractional road charges money and disappears on save; a fractional truck buy throws and leaves the session unusable

- Severity: High (silent money loss; uncaught exception and blocked tick/fleet/save in the truck case).
- Reproduction A (road):
  1. `sim = Simulation.newGame(42)`; `sim.buildRoad(5.5, 5)` -> `{ ok: true }`.
  2. `money` drops from 50000 to 49800, `buildSpend` = 200. `Object.keys(sim.state.roads)` has 16385 keys: the extra key is `"645.5"`.
  3. After `JSON.parse(JSON.stringify(sim.state))`, the road array has 16384 keys again, the fractional road is gone, and the state is still valid. Money stays 49800.
  4. `sim.removeRoad(5.5, 5)` returns `{ ok: true }` and refunds nothing.
- Reproduction B (truck):
  1. `sim = Simulation.newGame(42)`; `sim.buildRoad(20.5, 20)` -> `{ ok: true }` (money 49800).
  2. `sim.buyTruck(20.5, 20)` throws `Error: Vehicle state is not valid.`
  3. After the throw: `sim.state.truck.tile` = `{ x: 20.5, y: 20 }`, money = 46800 (truck price 3000 was charged before the throw).
  4. `sim.tick()`, `sim.fleet` and `JSON.stringify(sim.state)` then all throw `Error: Vehicle state is not valid.`
- Expected: non-integer coordinates are rejected with `{ ok: false, error }` and no charge; `buyTruck` must never throw.
- Actual: road tiles are written at array key `"645.5"`, which JSON drops (money spent for nothing). In the truck case, `buyTruck` runs `systems.buyTruck` (legacy truck created with the fractional tile), then `runAndSync` calls `syncFleetFromTruck`; `addVehicle` rejects the fractional tile with an uncaught `Error`. Because `attachFleet` defines the `vehicles`, `routes`, `groups`, `unlocks` and `nextId` getters to call `syncFleetFromTruck`, any later read of those fields (including `tick`, the fleet view and `JSON.stringify` in `saveGame`) throws too. `saveGame` catches the stringify error and only reports `Could not save the game in this browser.`
- Reachability: the current mouse-driven UI passes tile coordinates from picking, so this needs a non-integer coord caller (API, script, test harness or a future input path). Any such call is unguarded.
- Evidence: `src/sim/core/queries.ts:26-33`, `src/sim/core/systems.ts:518-527` (`buildRoadLine` writes `roads[indexOf(...)]`), `src/sim/core/systems.ts:529-536` (`removeRoadLine`), `src/sim/core/systems.ts:642-690` (`bulldoze`, no refund), `src/sim/core/systems.ts:693-725` (`checkBuyTruck`, `buyTruck`), `src/sim/fleet/state.ts:147` (`addVehicle` throw), `src/sim/core/state.ts:56-95` (`attachFleet` getters), `src/sim/core/tick.ts:67` (`syncFleetFromTruck` in tick), `src/save.ts:37-44`.
- Probe keys: `A_fractional_road`, `E_fractional_truck`, `E2_fractional_truck`.

### F4 (Medium-High): Negative money with no depot and no order income is a permanent softlock

- Severity: Medium-High (softlock; no bankruptcy or game-over path exists).
- Reproduction:
  1. `sim = Simulation.newGame(42)`; `sim.buildRoad(13, 68)`; `sim.buyTruck(13, 68)` (money 46800).
  2. Spend the remaining cash on roads (each tile costs 200, the check only needs `money >= 200`), so cash can reach 0. The probe sets `money = 0` after the purchase to simulate that end state.
  3. Run 100 ticks (5 game days) with the truck idle and no depot: `money = -10`, `day = 5`.
  4. `sim.buildDepot(...)` -> `Not enough money for a depot.`; `sim.buildRoad(...)` -> `Not enough money for a road tile.`; `sim.bulldoze(road)` -> `{ ok: true }` and money stays `-10`; `sim.buyTruck(...)` -> `You already have a truck. One truck for now.`
  5. The legacy truck cannot be sold without a road depot (`checkDepotFor` -> `Unknown depot` / depot required), and no depot can be bought at negative cash. There is no loan, bankruptcy, emergency sale or new-game prompt in the live flow.
- Expected: the game does not drain below the last affordable action without a recovery path. Either stop running costs at insolvency, allow a bankruptcy/game-over flow that says what happened, or expose a recovery action.
- Actual: `tick` subtracts `getTruckType(typeId).runningCostPerDay` from `state.money` every day for every truck, regardless of sign (`tick.ts:17-27`; live fleet path in `fleet/liveTick.ts:445`). No `bankrupt` logic exists in `src` (grep returned no matches). `bulldoze`, `removeRoad` and `removeRoadLine` give no refund. Building checks only fail on `money < cost`, so nothing can recover.
- Evidence: `src/sim/core/tick.ts:17-27` and `:65-71`, `src/sim/core/systems.ts:538-551` (`checkRoad`, `Not enough money for a road tile.`), `:499-508` (`checkRoadLine`), `src/sim/core/systems.ts:642-690`, `src/sim/fleet/actions.ts:249-269` (`checkDepotFor`), `src/sim/fleet/actions.ts:496-511` (sale needs a depot), `src/sim/save/v8.ts:240` (negative money is a valid save).
- Probe keys: `F_negative_money`, `P5_negative_tick`, `P6_negative_money`, `H_bulldoze_refund`.

### F5 (Medium): Save validation accepts non-integer, negative and extreme money, float seeds, and does not validate saved loans

- Severity: Medium (hand-edited or damaged saves pass validation; results can be unfair or crash loan/cash readers).
- Reproduction: start from `valid = JSON.parse(JSON.stringify(Simulation.newGame(42).state))`, change one field, call `validateGameState`:

| Mutation | Accepted? |
|---|---|
| `money = 0.5` | yes |
| `money = -1e9` | yes |
| `money = 1e308` | yes |
| `money = 10.5`, `company.cash = -999` | yes |
| `company.cash = 1e308` | yes |
| `seed = -1.5` | yes |
| `loans = "garbage"` | yes (v14 and v13 -> v14) |
| `loans = [{ id: 1, status: 'active', balance: -50, principal: 'x' }]` | yes |
| `day = 1.5` | no (correct) |
| `tickInDay = 20` | no (correct) |
| `buildSpend = -5` | no (correct) |
| `nextId = 1` | no (correct) |

- Expected: money is a whole-dollar amount and `company.cash` is consistent with it; `seed` is a finite non-negative integer; saved loans pass `validateLoans`. Negative money is reachable in play (F4), so the rule should be "finite safe integer", not "non-negative".
- Actual: `money` and `company.cash` are only checked with `Number.isFinite` (`v8.ts:240`, `:189`); `seed` with `Number.isFinite` (`v8.ts:244`); no code calls `validateLoans` (`grep validateLoans src` finds only the definition at `loans.ts:548`). `loans` is an untyped extra root field, so `validateV14GameState` never looks at it. The finance panel reads loans through `getLoanTotals`/`getTotalDebt` (`src/ui/panels/financePanel.ts:263`, `:272`); `getLoanTotals` throws `Loans must be a list.` on the garbage case. The panel is not imported by live wiring today, so the crash is latent.
- Note: `sim.state.company.cash` is not kept equal to `money` in live play (only rivals and a difficulty helper write `company.cash`), so a strict equality check needs a decision first. The minimal safe rule is whole-dollar money and validated loans.
- Evidence: `src/sim/save/v8.ts:185-197` (`isCompanyState`), `:240`, `:244`, `src/sim/save/v13.ts:25-40`, `src/sim/save/v14.ts:24-31`, `src/sim/economy/loans.ts:548` (`validateLoans`), `tests/sim/QA-002.test.ts:532-588` (loans verified only by calling `validateLoans` in the test), `tests/sim/save.test.ts:176-220` (save validator rules tested).
- Probe key: `P5_save_validation`.

### F6 (Low): A NaN seed creates a game that cannot be saved

- Severity: Low (only callers that pass a seed are affected; the UI calls `newGame()` with no argument).
- Reproduction: `Simulation.newGame(NaN)` -> state `seed` is `NaN`; `JSON.stringify` turns it into `null`; `validateGameState` returns `null` because `seed` must be finite. Same for `newGame(1.5)` or `newGame(-1)` being accepted with unusual seeds (they remain valid saves because the check is only finite).
- Expected: `createNewGameState` normalises the seed to a finite 32-bit unsigned integer, or falls back to the random seed when the input is not a valid integer.
- Actual: `const s = seed ?? (Math.random() * 0xffffffff) >>> 0` keeps any non-null number as-is. `newGame(0)`, `-1`, `1.5`, `NaN` all generate a world; only `NaN` produces an unsaveable state.
- Evidence: `src/sim/core/state.ts:98-100`, `src/sim/save/v8.ts:244`.
- Probe keys: `P1_seeds`, `G_nan_seed`.

### F7 (Low): Stale duplicate save validator remains in the tree

- Severity: Low (maintainability trap; already noted as S-03 in `docs/design/analysis-save.md`).
- `src/sim/save/validate.ts` still says "Current v8 saves are validated directly" and calls `validateV8GameState` for `version === SAVE_VERSION` (now 14). `src/save.ts` imports the v14 validator, so the stale module is not used by the app; only `tests/vehicles/VEH-013.test.ts:20` imports it. Anyone importing it gets a validator that skips the v9-v14 field checks (airports, fleet views and other optional fields).
- Evidence: `src/sim/save/validate.ts:7-24`, `src/save.ts:1-26`, `tests/vehicles/VEH-013.test.ts:20`.

## 3. Money and cargo exploit probes: what did not reproduce

No live money exploit was found in the probed paths. The positive results:

- Buy then sell a new road vehicle: `paid = 3000`, `credit = 3000`, `net = 0` (small truck). Not a profit; a new unit sells for its purchase price by design (`actions.ts:109-141`).
- Buy then sell a new train with a locomotive and 3 wagons: `paid = 18800`, `credit = 18800`, `net = 0`; the resale includes every wagon.
- Clone then sell: `paid = 3000`, `credit = 3000`, `net = 0`.
- Bulk sell with a duplicate id list `[id, id]`: first item `done` (resale 3000), second `failed` (`Unknown vehicle: 31.`); money credited once, vehicle list empty.
- `sellVehicleWithResale`: money credited once (3000) and exactly one `vehicle_sale` ledger entry added; no double credit. The wrapper only records the ledger line after `sellVehicle` already paid.
- Road removal and bulldozing refund nothing: a 200 road tile returns 0 on bulldoze; removeRoadLine cost is 0. No build/remove refund loop.
- Negative cargo amount (truck cargo `-50`), empty driving path, huge `pathIndex`, ghost orders on missing stops, empty industries and boolean heights are all rejected by save validation (`P7_corrupt_save_probe`).

Cargo-specific exploit paths (transfer hubs, partial loads, conditional orders, refit and auto-replace) were not run as full delivery simulations in this card; see proposal QA-037.

## 4. Card-sized next-step proposals (next free ids: QA-032..QA-037)

- **QA-032 (High, S) Reject non-integer and non-number tile coordinates at the facade.** Make `inBounds` require `Number.isInteger` for `x` and `y` (and reject `NaN`, `Infinity`, strings) in `src/sim/core/queries.ts`; make `indexOf` safe to call only after that check. Add tests in `tests/sim/` for `buildRoad`, `removeRoad`, `bulldoze`, `buildDepot`, `buildStation`, `checkBuyTruck`/`buyTruck`, `addOrderAt` and `checkRoadLine` with `NaN`, `5.5`, `'5'`, `-1`, `size`, `Infinity`. Acceptance: all return `{ ok: false }` with no money or state change; no throws. Fixes F1, F2, F3 root cause.
- **QA-033 (High, S) Guard fleet sync against invalid legacy truck transitions.** In `Simulation.runAndSync`, validate or roll back a truck purchase before `syncFleetFromTruck` can throw; make `tick` and state getters fail safe instead of throwing from `attachFleet`. Add a test that a rejected purchase leaves `state.truck` unchanged and that `tick`, `sim.fleet` and `JSON.stringify(sim.state)` still work. (Do QA-032 first; this is defence in depth.)
- **QA-034 (Medium, M) Define insolvency behaviour and remove the negative-money softlock.** Decide the rule (stop running costs at $0, auto-sell to a depot, or show a bankrupt/game-over panel with a new-game action), implement it in `tick.ts`/`liveTick.ts` and `main.ts`, and add a test that spends cash to $0, ticks with an idle truck and an empty depot list, and asserts the chosen recovery path.
- **QA-035 (Medium, S) Harden save validation for money, seeds and loans.** Require `money` and `company.cash` to be finite safe integers (`Number.isSafeInteger`), require `seed` to be a non-negative safe integer, and call `validateLoans` from `validateV14GameState` (reject saves when it returns errors). Update `tests/sim/save.test.ts` with cases from the F5 table and a v13 -> v14 loan-migration case.
- **QA-036 (Low, S) Normalise the seed in `createNewGameState`.** Coerce a non-integer/negative/NaN seed to a valid 32-bit unsigned seed (or the random fallback) and add tests for `newGame(NaN)`, `newGame(1.5)`, `newGame(-1)` save/load round trip.
- **QA-037 (Low-Medium, M) Remove the stale v8 validator and add a cargo/order exploit probe suite.** Delete or redirect `src/sim/save/validate.ts` to the v14 entry point and update `tests/vehicles/VEH-013.test.ts`; add headless regression tests in `tests/sim/` for duplicated orders at one stop, transfer/partial-load loops, refit and auto-replace money invariants, and clone/clone-then-sell cases (reusing the probe scenarios from this report).

## 5. Positive findings to keep

- Normal input errors are clean and the state stays unchanged: `buildRoad(NaN, 5)`, `buildRoad(-1, 5)`, `buildRoad(500, 500)`, `bulldoze(NaN, NaN)`, `buildDepot(NaN, 5)`, `buyTruck(9999, 9999)` all return `{ ok: false }` with no charge.
- Order edits with no truck or no orders return clear errors (`No such order.`, `Cannot move this order.`) and do not throw.
- `newGame(42)` is deterministic: two runs give identical JSON states.
- Fleet duplicates are handled per item in bulk actions; the second copy of an already-sold vehicle fails cleanly.
- Save validation already rejects: non-object input, wrong/unknown versions, wrong map size, wrong array lengths, fractional `day`, out-of-range `tickInDay`, negative `buildSpend`, road on water, duplicate ids across industries/depots/stations/towns/orders/ledger/fleet, stale `nextId`, active orders on missing stops, and invalid `fleetViews`.
- Corrupt or missing JSON in storage returns `Saved game is not valid.` / `No saved game found.` instead of throwing (`tests/sim/save.test.ts:144-161`).
- `saveGame` catches storage and serialization failures and returns an error result instead of throwing (`src/save.ts:37-44`).
