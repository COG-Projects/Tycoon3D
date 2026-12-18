# Stage 1 Gate Report — Network MVP (QA-013)

Date: 2026-12-18
Gate owner: worker-systems (Agent 2 Systems)
Automated status: **PASS** (one unrelated full-suite failure in another worker's active card is named below)
Human playtest status: **PENDING — gate is not marked passed until the user playtest is recorded** (see `docs/PLAYTEST.md` §5).

## Scope

Stage 1 turns the single-truck loop into a small transport network:

- fleet, routes, route groups shared orders and the vehicle state machine (`FLT-002` to `FLT-005`, `FLT-007`, `FLT-008`, `FLT-012`)
- cargo chains, production, recipes, consumer demand and payments (`CRG-001`, `CRG-005`, `CRG-007` to `CRG-012`)
- economy, running costs, loans and payback (`ECO-001`, `ECO-002`, `ECO-004`)
- truck dealership, fleet manager, orders panel, route P&L, ledger and alerts (`UI-003` to `UI-006`, `UI-009`, `VEH-001` to `VEH-005`)
- unlocks, dealership cards and contract needs (`FND-008`, `FND-013`, `FND-014`, `VEH-004`, `VEH-005`)
- map picker, flow overlay, truck labels, camera follow and sound cues (`WLD-004`, `VIS-001`, `VIS-004`, `VIS-005`, `VIS-008` to `VIS-010`, `AUD-003`)
- headless runner, deterministic save and golden seed tests (`QA-001`, `QA-002`, `QA-005`, `FND-007`, `FND-012`)
- 100+ vehicle soaks and fleet balance (`QA-003`, `FLT-013`, `QA-005`)

Current save version at this gate: **v12** (`RD-021` rail, `RD-022` water docks), with v5 to v11 migrations loading.

## Automated evidence

### Full check

Command: `bun run check`

Result: typecheck **PASS**, build **PASS**, board verify **PASS**, tests **1374 pass, 1 fail, 199 files** (1375 tests).

The single failure is in another worker's active card and is unrelated to Stage 1 gameplay: `tests/audio/AUD-028.test.ts` (`AUD-028 Web Audio smoke test`, worker-audio active claim) fails only in the full parallel run; it passes alone (`1 pass, 12 expect() calls`). An earlier run also had a transient full-run failure in `tests/economy/ECO-010.test.ts` (worker-fleet active claim, passes alone: `7 pass, 203 expect() calls`); that test passed in the latest run. No Stage 1 test fails.

### Balance harness — all chains profitable

Command: `bun scripts/balance.ts`

Result: **PASS** (exit 0), `Failures: none`, `Mode coverage: truck, train, plane, boat`.

Industry chains over 5 years (platform recipe throughput, starter truck links):

| Chain | Links | Upfront | Payback | 5-year profit | 5-year cash | Result |
|---|---|---|---|---|---|---|
| food | 3 | $21,000 | 3.9 min | +$304,689 | $354,689 | PASS |
| dairy | 1 | $7,000 | 15.9 min | +$19,760 | $69,760 | PASS |
| timber | 3 | $21,000 | 3.4 min | +$360,193 | $410,193 | PASS |
| manufacturing | 4 | $28,000 | 6.3 min | +$243,426 | $293,426 | PASS |
| goods | 3 | $21,000 | 5.3 min | +$219,838 | $269,838 | PASS |
| fuel | 4 | $28,000 | 7.9 min | +$188,560 | $238,560 | PASS |
| medicine | 2 | $14,000 | 4.3 min | +$183,703 | $233,703 | PASS |
| mail | 2 | $14,000 | 4.0 min | +$201,141 | $251,141 | PASS |

Every chain stays cash-positive in every year of the 5-year trail (no cash trap), and every route lane target (truck, train, boat, plane) passes.

### 5-year fleet and route soak — no stuck trucks

Command: `bun test tests/fleet/QA-003.test.ts tests/fleet/FLT-013.test.ts`

- `QA-003`: 150 trucks on 5 routes, 5 game years (36500 ticks), no stuck trucks, ledger reconciled.
  Soak report: tick p50 0.29 ms, tick p95 0.85 ms, tick max 4.30 ms; frame target 16.67 ms (60 fps): PASS.
- `FLT-013`: 132 vehicles (120 trucks, 4 trains, 4 planes, 4 boats) on 7 routes and 2 groups, 10 game years (73000 ticks), ledger reconciled.
  Soak report: tick p50 0.19 ms, tick p95 0.47 ms, tick max 8.47 ms; per-mode p95: truck 0.45 ms, train 0.003 ms, plane 0.003 ms, boat 0.003 ms; heap peak 57.9 MB; frame target 16.67 ms: PASS.

### Performance harness — 50, 150 and 300 trucks on 128×128

Command: `bun scripts/perf.ts`

| Trucks | Sim tick p50 | Sim tick p95 | Render p50 | Render p95 | Budget (sim p95 ≤ 4 ms) |
|---|---|---|---|---|---|
| 50 | 0.0102 ms | 0.0241 ms | 0.0361 ms | 0.0784 ms | - |
| 150 | 0.0080 ms | 0.0162 ms | 0.0123 ms | 0.0371 ms | - |
| 300 | 0.0070 ms | 0.0192 ms | 0.0078 ms | 0.0213 ms | PASS |

The simulation runs at 10 ticks per second (100 ms per tick). At 50 trucks the sim tick p95 is 0.024 ms, far below the 16.67 ms frame budget for 60 fps. Note: the render timing covers `Renderer.sync` plus draw dispatch with a stub WebGL context (no GPU). Real GPU frame rate at 60 fps stays a human/visual check in the playtest below.

### Unlocks

Command: `bun test tests/sim/unlocks/registry.test.ts`

Result: **9 pass, 0 fail**. Covers starter access, year gating, milestone progress, contract unlock, combined unlock, granted ids, list filters, purity and unknown-id errors. Dealership cards show exact year, milestone and contract needs (`VEH-004` tests).

### Focused Stage 1 evidence

Command: `bun test tests/balance/QA-005.test.ts tests/fleet/QA-003.test.ts tests/fleet/FLT-013.test.ts tests/integration/FND-013.test.ts tests/sim/unlocks`

Result: **25 pass, 0 fail, 1677 expect() calls, 5 files**.

Checks covered:

- **Balance harness**: default run, lane targets for all four modes, live payment/payback formulas, catalog chains, unprofitable chains and cash traps reported, CLI exit code 0 (`QA-005`).
- **Fleet and route soak**: 150 trucks, 5 routes, 5 game years headless without stuck trucks and ledger reconciliation (`QA-003`).
- **All-mode soak**: 132 vehicles of all four modes for 10 game years with per-mode tick time (`FLT-013`).
- **App wiring**: one action seam and event bus shared by audio, UI and render; actions drive live state, fleet view and UI snapshots; save/load round-trips the fleet state (`FND-013`).
- **Unlocks**: gating, progress and contract unlocks (`FND-008`).

## Playtest notes (human, 30 minutes)

Source script: `docs/PLAYTEST.md` §5 "Stage 1 playtest — Network MVP". The agent can prove that the network runs, soaks, pays and unlocks in headless tests. It cannot prove fun or the live GPU frame rate. These boxes stay open until the user plays and records the result.

- [ ] Start fresh. Build the first route and buy the second truck.
- [ ] Open the dealership. Confirm locked cards show exact year, milestone and contract needs.
- [ ] Build a second and third route. Use shared orders or a route group.
- [ ] Buy 15–20 trucks across several routes. Use the fleet manager and route P&L.
- [ ] Unlock at least two new vehicles. Buy one and use it on a route that fits its class.
- [ ] Check flow overlay, cargo fills, truck labels, camera follow and sound cues.
- [ ] Take a loan if needed. Check the ledger and payback numbers.
- [ ] Let the game run for 5 game years at 4x with 50 trucks on 128×128. Watch frame rate and stuck trucks.

Targets to record from the playtest:

- 30-minute playtest: 15–20 trucks, several routes, 2+ unlocks.
- 50 trucks, 5 game years on 128×128: 60 fps target held (live GPU frame rate).
- All five main chains profitable; no stuck trucks or cash traps.

Gate questions to answer in the playtest:

1. Did you want another truck, route or unlock?
2. Was it clear why a route made or lost money?
3. Did any truck get stuck or any route become a cash trap?
4. Were the first 10 minutes clear without help?

Playtest findings (P0/P1/P2/P3) and direct quotes: _to be filled in after the human playtest._

## Gate decision

- Automated checks: **PASS** (typecheck, build, board verify, 1374/1375 tests; the only failure is the active worker-audio `AUD-028` test, which passes alone and is unrelated to Stage 1; balance harness all chains PASS; 150-truck 5-year and 132-vehicle 10-year soaks PASS with no stuck trucks).
- Human playtest: **PENDING** (30 minutes, 15–20 trucks, several routes, 2+ unlocks, 50-truck 5-year 60 fps watch on 128×128).
- Gate result: **NOT YET PASSED**. Mark passed only after the user completes the Stage 1 playtest above and no P0/P1 findings remain.
