# Stage 0 Gate Report — Foundation (QA-012)

Date: 2026-12-17
Gate owner: worker-systems (Agent 2 Systems)
Automated status: **PASS**
Human playtest status: **PENDING — gate is not marked passed until the user playtest is recorded** (see `docs/PLAYTEST.md`).

## Scope

Stage 0 closes the single-truck limit and makes the code testable:

- terrain, rivers, lakes, towns and slopes/build rules (`WLD-001`, `WLD-006`)
- test runner and `bun run check` (`FND-001`, `FND-002`, `FND-016`)
- sim split, actions/events, seeded RNG and fleet/route state types (`FND-003` to `FND-006`, `FND-008`)
- save v8/v9 with v5, v6 and v7 migrations (`FND-007`; current save version is v9 after cargo runtime state)
- 128x128 and 256x256 map size support and UI/render seams (`FND-009`, `FND-010`)
- HUD split, headless runner, deterministic save round-trip and golden seed tests (`FND-011`, `FND-012`, `FND-017`, `QA-001`, `UI-001`)
- audio wiring (`AUD-001`, `AUD-002`)

## Automated evidence

### Full check

Command: `bun run check`

Result: **PASS** (exit 0)

- typecheck (`bun run typecheck`): PASS
- build (`bun run build`, Vite production build): PASS
- board verify (`bun packages/board/board.ts verify`): PASS — 216 cards (160 planned, 56 added); board state valid
- tests (`bun test`): **685 pass, 0 fail, 1,157,524 expect() calls, 105 files**

### Focused Stage 0 evidence

Command: `bun test tests/save/FND-007.test.ts tests/save/FND-012.test.ts tests/sim/saveRoundTrip.test.ts tests/scripts/board.test.ts`

Result: **36 pass, 0 fail, 2,803 expect() calls, 4 files**

Checks covered:

- **Old play loop**: `FND-007` builds a played game with roads, a depot, a stop with orders, a truck and money; `FND-017` saves and loads a mid-game state byte for byte (roads, truck, two orders, date, money, industries and towns).
- **v5, v6 and v7 saves migrate**: `FND-007` migrates v7 saves without losing roads, industries, towns, depots, stops, orders, truck or money and maps them to v9 fleet/routes/groups/company/unlocks/ledger; v6 saves rebuild town buildings deterministically; v5 saves gain seeded towns deterministically; old save keys load and are rewritten under the current v9 key.
- **100-truck save round-trip**: `FND-012` builds 100 trucks on one route, ticks 100 days of running costs, validates, saves and loads with deep and JSON equality, and repeats with identical JSON for the same seed.
- **Board flow and parallel claims**: `tests/scripts/board.test.ts` covers atomic claims, lane ownership, evidence-required submit, self-accept, stale-claim release, write-path overlap blocking and the live board page.

### Six parallel claims

Verified on an isolated temporary copy of the real backlog and board state, leaving the real `.agents/board/` untouched. Six claim processes ran at the same time through the board lock:

- Succeeded (5 workers, one claim each):
  - `worker-systems` claimed `WLD-003`
  - `worker-audio` claimed `AUD-001`
  - `worker-industry` claimed `CRG-011`
  - `worker-graphics` claimed `UI-006`
  - `worker-fleet` claimed `FLT-007`
- Rejected cleanly: `worker-fleet` claimed `VEH-014` at the same time and failed with `Agent worker-fleet already holds FLT-007. Submit, park or release it first.`
- Resulting state: 5 active claims, **0 overlapping write paths**, valid state JSON, no leftover board lock.

Note: the board allows one active claim per worker and reserves claims for cards in the worker's own lanes, so "6 parallel claims" means six concurrent chats/processes contending for the board (five worker claims plus one Taskmaster-style concurrent attempt), not six active worker claims.

### Contracts and generated registries

- `bun run board verify` passes with the planned card counts and gate dependencies intact.
- Generated registries are checked by the contract tests (`tests/contracts/contracts.test.ts`, `tests/contracts/registries.test.ts`, `tests/contracts/gen-registries.test.ts`) in the full suite; no card writes `src/generated/**`.

## Playtest notes (human, 20 minutes)

Source script: `docs/PLAYTEST.md` §4 "Stage 0 playtest — Foundation". The agent cannot prove fun or complete the browser/human steps; these boxes stay open until the user plays and records the result.

- [ ] Start a new game. Build a road from a factory to a market. Place a depot and two stops. Buy a truck. Add orders. Deliver cargo.
- [ ] Save. Reload. Confirm money, date, roads, industries, towns, depot, stops, truck, orders and cargo are preserved.
- [ ] Load a v5 save and a v6 save. Confirm both migrate and play.
- [ ] Check sound controls: mute, music volume, effects volume, save/load cues.
- [ ] Run the 100-truck save round-trip from the headless runner and confirm it loads in the browser.

Gate questions to answer in the playtest:

1. Does the original single-truck loop still work?
2. Did any migration lose roads, towns, industries, orders or money?
3. Is the first route still understandable without reading the docs?

Playtest findings (P0/P1/P2/P3) and direct quotes: _to be filled in after the human playtest._

## Gate decision

- Automated checks: **PASS** (typecheck, build, tests, board verify, v5/v6/v7 migrations, 100-truck round-trip, six parallel claims).
- Human playtest: **PENDING**.
- Gate result: **NOT YET PASSED**. Mark passed only after the user completes the Stage 0 playtest above and no P0/P1 findings remain.
