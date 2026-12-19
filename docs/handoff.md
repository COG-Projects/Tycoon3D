# Handoff — Tycoon 3D final push (2026-12-18)

> **Workflow update (v3, 2026-12-19):** the old 8-chat / 4-subagent swarm is retired. The team now uses 2 accounts × 7 slots (2 taskmasters + 5 agents), max 5 active chats per account, one chat = one agent, no subagents. One card = branch `card/<ID>-<agent>` = PR; the broker (`bun run board:server`) is the single writer and serves the redesigned live board at `http://127.0.0.1:5180/`; `main` is protected and merged through PRs. Start with `AGENTS.md`, `docs/agent-protocol.md`, `docs/GIT_WORKFLOW.md`, `docs/agents/REJOIN.md`. The text below is the historical 2026-12-18 snapshot and release-blocker list; for the live board use `bun run board status` / `bun run board swarm`. The old card flow lines (commit-card for taskmasters, Chat 1/2 references, push to main) are superseded by the PR flow.

Short record for the next worker or the user. It says where the board stands, what is left, and how to pick up the work.

## State snapshot

- `main`: pushed to `origin`. The 8-chat / 32-agent swarm workflow is on `main`.
- Board (`bun run board status`, 23:14 UTC): 265 cards (160 planned, 105 added) — **ready 7 | claimed 0 | accepted 256 | blocked 2**. `FND-018` is accepted (live board activity: simplified doing text, current card, heartbeat and last seen) and `FND-019` is accepted (live board accuracy: 15-minute live-line lease, lead chat registration with `board now --chat <n>`). `FND-020` is accepted (the board rejects unknown agent names on write commands and in verify) and `FND-021` is accepted (leads pass each fixed board name as the spawn name and the first line of the subagent prompt). `FND-022` is accepted (commit-card accepts roster and legacy names only; the Chat 1 naming note is fixed). `FND-023`, `FND-024` and `FND-025` are accepted: each chat lead has its own live line (`lead-1`..`lead-8`, `bun run board now --lead <n> --note "<plain task>"`) and the live page shows a lead row per chat (40 board agents). `FND-026`, `FND-027` and `FND-028` are accepted: `commit-card` rejects chat lead names, and lead rows on the live page are clickable (lead detail panel with last action and recent notes). `FND-029` is accepted: the detail panel shows full wrapped notes and a current-card line, and both detail panels share the same sheet helpers. Ready cards: `UI-029`, `FLT-025`, `FLT-026`, `CRG-023`, `VIS-027`, `UI-030`, `UI-031`. New cards can be added by any taskmaster in Chat 1 or Chat 2.
- Save version: **v14**, with v5 to v13 migrations loading.
- Latest full check on this code: `bun run check` **PASS** — typecheck, build, board verify, **1763 pass, 0 fail, 2265599 expect() calls, 247 files** (~133 s, after FND-023 to FND-029).
- `bun scripts/release-check.ts`: **PASS**, exit 0 (all evidence rules plus `bun run check`).
- Automated gates: **PASS**. Release candidate sign-off: **WITHHELD** (see below).
- Gates for new cards: normal cards use `bun test tests/<area>/` for the changed area (or the folder that holds the card's tests) plus `bun run check:fast` (typecheck, build, board verify and all tests except `SLOW_TESTS`, about 35-40 s). Cards that touch shared or hot files (`src/main.ts`, `index.html`, `src/style.css`, `src/save.ts`, `src/contracts/**`, `src/app/**`, `src/audio/audio.css`, `src/data/**`, `scripts/check.ts`, `package.json`), integration cards, and unsure cases use the full `bun run check`. CI runs the full `bun run check` on every push.

## Why sign-off is withheld

`docs/gates/final.md` is the final gate report and `docs/release-notes.md` is the release candidate note. They state four open items:

1. **5 open P1 bugs** (live wiring, found in QA-011). The tests pass because they call modules directly, not through the live tick or live renderer.
2. **Human playtests not recorded** (Stages 1–4 in `docs/PLAYTEST.md`).
3. **Passenger-van decision not recorded** (explicit user decision; recommendation in `docs/gates/stage-2.md`: defer past Stage 4).
4. **Reviewer audit not recorded** (a taskmaster in Chat 1 or Chat 2 may audit accepted cards later).

## Priority list for the next worker

### P0

None found.

### P1 — release blockers (each needs a new `integration: true` card)

| ID | Problem | Evidence | Request |
|---|---|---|---|
| P1-01 | Live `Simulation.tick` does not run fleet orders, stop service, deliveries or hub transfers. Fleet vehicles past the legacy truck get no live path planner, so they stay idle or only move an existing path. | `src/sim/core/tick.ts:69-108` (`advanceFleetVehicle`), `:165-174` (tick loop). `tickFleet` (`src/sim/fleet/stateMachine.ts:355`), `serveHubStop` and `ageHubStoreCargo` (`src/sim/fleet/transfer.ts`) have no callers in `src/` outside their modules/tests. | `docs/agent-requests/worker-fleet.md` (03:55 UTC) |
| P1-02 | No live movement handlers for trains, ships and planes; only the truck handler exists. | `DEFAULT_MOVEMENT_HANDLERS` in `src/sim/fleet/stateMachine.ts:1139-1141` has only `createTruckMovementHandler()`. FLT-013 and FLT-023 tests supply synthetic handlers. | `worker-fleet.md` |
| P1-03 | Rail, dock and airport build tools and the train depot, ship dealer and aircraft dealer panels are not mounted in `main.ts` or the HUD. Players cannot place rail/docks/airports or open those dealer panels in the live app. | `RailBuildTool`, `TrainDepotPanel`, `DockBuildTool`, `ShipDealerPanel`, `AirportBuildTool`, `AircraftDealerPanel` appear only in their own modules and tests; `src/main.ts` imports none of them. | `docs/agent-requests/worker-systems.md` (16:52 UTC) |
| P1-04 | Live tick never advances refit jobs or reliability/service wear. A paid refit stays `servicing` past its finish tick and the unit never changes; condition never wears and breakdown checks never run live. | `advanceRefits` (`src/sim/fleet/refit.ts:772`), `applyVehicleWear` (`src/sim/fleet/service.ts:391`), `runReliabilityCheck` (`:559`) have no callers outside their modules. Reproduced: `Simulation.newGame(11)`, build hangar, buy `sky_hopper` ($12,000), refit to `cargo_twin` ($14,600, 30 ticks), tick 80 times → status still `servicing`, unit still `sky_hopper`, 1 active job. | `worker-systems.md` |
| P1-05 | Accepted renderer layers are not wired into `src/render/renderer.ts`: bridges/tunnels (VIS-012), rail/trains (VIS-021), airports/aircraft (VIS-023), docks/ships (VIS-022), industry/town state overlays (VIS-006/007), LOD/instancing (VIS-011), perf probe (VIS-014), depot/terminal visuals (VIS-013). Non-truck fleet vehicles draw with `createFallbackVehicleModel`. | Exports such as `BridgeTunnelMeshLayer`, `RailInfrastructureLayer`, `TrainLayer`, `AirportModelLayer`, `AircraftLayer`, `DockLayer`, `ShipLayer`, `mountIndustryStateVisual`, `TownStateLayer` are referenced only in their own files/tests. | `worker-audio.md`, `worker-graphics.md`, `worker-industry.md`, `worker-systems.md` |

These P1 bugs now have ready cards on the board: `FLT-025` (P1-01 + P1-02 + P1-04 together), `UI-029` (P1-03), and `VIS-027` (P1-05). `UI-029`, `UI-030` and `UI-031` overlap on `src/main.ts`, `index.html` and `src/style.css`, so claim them one at a time in that order; the other cards are disjoint and can run in parallel. Add live loop tests: buy a fleet vehicle, assign a route, tick the real `Simulation`, see stops served and payment booked; and renderer mount tests for each visual layer.

### P2 — open (4)

From `docs/qa/accessibility.md` (QA-009) and `docs/qa/browser-matrix.md` (QA-008); requests are in `docs/agent-requests/worker-graphics.md` and `worker-industry.md`.

- Active tool/panel/speed button text contrast 3.23:1 (below WCAG AA 4.5:1).
- Active HUD controls have no `aria-pressed` state for screen readers.
- No keyboard tile cursor; map placement needs a pointer (P2-A11Y-03).
- Firefox 114–120 ignores `:has()`, so tutorial/help panels can overlap on compact windows (fixed in Firefox 121+).

### P3 — open (5)

- Danger token contrast 4.35:1.
- Canvas has no fallback text or `aria-describedby` controls summary.
- Safari `backdrop-filter`, `scrollbar-width` and native tooltip cosmetics.

### Human / non-code items

- Run the Stage 1–4 playtests (`docs/PLAYTEST.md` §5–§8) and write the results into `docs/PLAYTEST.md` and the gate reports (`docs/gates/stage-1.md` .. `final.md`).
- Record the passenger-van decision (`docs/GAME_DESIGN.md`). Recommendation: defer past Stage 4.
- Get a reviewer audit (a taskmaster in Chat 1 or Chat 2).
- Then run `bun scripts/release-check.ts` and `bun run check` on the final `main`, update `docs/gates/final.md` and `docs/release-notes.md`, and sign off.

## How to pick up

1. Work in `C:/Users/Crimson/Desktop/Freebuff Projects/tycoon3d`. Read `AGENTS.md` first.
2. Start: `git pull --ff-only`, `bun install` only if `bun.lock` changed, `bun run board status`, `bun run board next --agent <name> --limit 10`.
3. New integration work needs new cards on the board (ask a taskmaster in Chat 1 or Chat 2), because most cards are already accepted (261 cards: 252 accepted, 7 ready, 2 blocked) and new work needs `integration: true` for `src/main.ts`, `src/contracts/**`, `src/app/**` and shared files. Taskmasters keep the ready pool full: when ready cards are fewer than active agents, they add or split cards.
4. Gates: use the taskmaster gate in the State snapshot above (`bun test tests/<area>/` plus `bun run check:fast` for a normal card; full `bun run check` for shared or hot files, integration cards, or when unsure). Full `bun run check` takes ~110–140 s. Redirect it to a log file and check the exit code.
5. Do not stop the shared dev server at `http://127.0.0.1:5173/`. Do not hand-edit `docs/backlog/`, `.agents/board/state.json` or `src/generated/`.
6. Card flow: `bun run board claim <ID> --agent <name>` → set `bun run board now --agent <name> --note "..."` → edit only the card `write_paths` → run checks → `bun run board submit <ID> --agent <name> --note "..."` → `bun run commit-card <ID> --agent <name>`. Clear your live line with `bun run board now --agent <name> --clear`.
7. Card requests go in `docs/agent-requests/<board-name>.md`; commit and push only that file.

### Gotchas

- `bun run check` runs `scripts/gen-registries.ts` first; files added as `*.module.ts` change `src/generated/**` (read-only, auto-generated).
- Long terminal heredocs are cut off around 4,500–5,000 characters. Write long docs in several smaller chunks and check the line count.
- Some tests read `src/main.ts` as text and check exact wiring lines (for example UI-019, UI-028 and the fleet wiring test). Re-run `tests/ui` after you edit `main.ts`.
- UI-018 (`src/ui/panels/aircraftDealer.ts`, `src/ui/tools/airportBuild.ts`) uses the same fake-DOM pattern as `tests/ui/UI-018.test.ts`; the hangar refit bug (P1-04) was found with `Simulation.newGame(11)` and `HangarManager`-style actions in a headless probe.
- The working tree was clean at the last handoff (`5719606`). Earlier leftovers were committed on their own cards: `AUD-032` (`src/audio/musicFeel.ts`, `tests/audio/AUD-018.test.ts`), `RD-024` (`src/sim/fleet/queueState.ts`) and `FND-018`/`FND-019` (live board activity). If `git status` shows changes, they belong to another chat; do not commit or revert them as yours.

## Where the evidence lives

- Gate reports: `docs/gates/stage-0.md`, `stage-1.md`, `stage-2.md`, `stage-3.md`, `final.md`.
- QA reports: `docs/qa/bug-bash.md` (QA-011), `docs/qa/browser-matrix.md` (QA-008), `docs/qa/accessibility.md` (QA-009).
- Release: `docs/release-checklist.md`, `docs/release-notes.md`, runner `scripts/release-check.ts`, tests `tests/release/QA-010.test.ts`.
- Request files: `docs/agent-requests/worker-systems.md`, `worker-fleet.md`, `worker-graphics.md`, `worker-audio.md`, `worker-industry.md`.
- Scripts: `scripts/benchmark.ts`, `scripts/perf.ts`, `scripts/balance.ts`, `scripts/release-check.ts`.
- Cards and acceptance checks: `docs/backlog/<ID>.md`; board summary: `docs/agents/missions.md`.

## Session record (final push)

Cards accepted and pushed in this session:

- `bb78ade` UI-022; `d72de39` UI-026 (earlier cards).
- `e2bf795` QA-014 — Stage 2 gate report (`docs/gates/stage-2.md`).
- `cb422e4` UI-018 — airport build tool and aircraft dealer panel plus 14 tests (`src/ui/tools/airportBuild.ts`, `src/ui/panels/aircraftDealer.ts`, `tests/ui/UI-018.test.ts`).
- `3033638` QA-015 — Stage 3 gate report (`docs/gates/stage-3.md`).
- `9580852` — card requests for rail/water/air tool wiring, refit/service tick and VIS-022 renderer wiring.
- `1335a66` QA-011 — bug bash and triage (`docs/qa/bug-bash.md`): 0 P0, 5 P1 open, 4 P2, 5 P3.
- `dd8716c` QA-016 — final gate report and release candidate notes, sign-off withheld.
