# Agent missions

The Taskmaster (Agent 1, board name `advisor`) writes this file when the user asks. Workers read it. If a mission changes, follow the newest version. Workers never wait for the Taskmaster.

## How we work now

The user uses each bot chat alone and gives it small tasks in the prompt. Each agent has one main task category and stays in it, unless the user says otherwise.

| Agent | Name | Old name | Board name (stable tool ID) | Main task | Lanes | Role file |
|---|---|---|---|---|---|---|
| Agent 1 | Taskmaster | Agent 3 `advisor` | `advisor` | Board cards, audits and main docs (optional; never claims worker cards) | none | `docs/agents/roles/advisor.md` |
| Agent 2 | Systems | Agent 1 `worker-systems` | `worker-systems` | Game logic and systems: foundation, world, roads, qa | `foundation`, `world`, `roads`, `qa` | `docs/agents/roles/worker-systems.md` |
| Agent 3 | Sound | Agent 2 `worker-audio` | `worker-audio` | Audio only | `audio` | `docs/agents/roles/worker-audio.md` |
| Agent 4 | Industry | Agent 4 `worker-industry` | `worker-industry` | Industry, cargo, towns and rivals | `cargo`, `towns`, `rivals` | `docs/agents/roles/worker-industry.md` |
| Agent 5 | Graphics | Agent 5 `worker-graphics` | `worker-graphics` | Render, UI and visual effects | `visuals`, `ui` | `docs/agents/roles/worker-graphics.md` |
| Agent 6 | Vehicles | Agent 6 `worker-fleet` | `worker-fleet` | Fleet, vehicles and economy (trucks, trains, planes, boats) | `vehicles`, `fleet`, `economy` | `docs/agents/roles/worker-fleet.md` |

Board names stay the same as before. They are stable tool IDs for `bun run board ... --agent <name>`, old board history and card notes. Use the new Agent numbers and names in chat.

Every worker prompt starts with that chat's role file line (see `docs/agents/roles/README.md`).

### User authority

The user can ask for anything at any time. The user's prompt overrides role, lane, area and card limits.

- If the user asks for work outside your area, outside a card, or beyond a card's write paths, do it. Say which agent normally owns it, then follow the user's instruction.
- Card rules apply when the user works through cards. The user can still override them.
- If the board blocks a claim (for example a card outside your lanes), tell the user. If the user still wants the work, do it directly in the chat without claiming the card, or ask the Taskmaster to move the card to your lane.
- If the task touches files under another active claim, tell the user before you edit. If the user says go ahead, do it and report the overlap.
- Always run `bun run check` and focused tests, report files and results, and clean up processes you started.

### Baseline rules for every worker prompt

- Work only on the task in the prompt, only in your area and lanes, unless the user says otherwise.
- Never claim a card from another lane. There is no cross-lane fallback. Integration, qa and hot-file cards follow the lane of the card; `qa` belongs to `worker-systems` (Agent 2 Systems).
- If the prompt names a card ID in your lanes: claim it (`bun run board claim <id> --agent <name>`), edit only its `write_paths`, post notes, meet the acceptance checks, run `bun run check` and focused tests, then `bun run board submit <id> --agent <name> --note "<evidence>"`. Submit accepts the card at once. A card in your lanes may list a file in another area; edit only those listed files on that card.
- If the prompt gives a small task with no card: check `bun run board status`, edit only the files in your area that the task needs, do not touch files under another active or parked claim unless the user says to go ahead, run `bun run check` and focused tests, and report the files and checks. Do not edit `docs/backlog/`, `.agents/board/` or the main docs. For a special task from the user (no card), set your live line when you start with `bun run board now --agent <name> --note "<short what you are doing>"` (80 characters or fewer, one line, plain words), update it if the work changes, and clear it with `bun run board now --agent <name> --clear` when you report; a claim clears it for you.
- If the prompt is outside your area: say which agent normally owns it. If the user wants you to do it, do it.
- Parked claim: if a card is code-complete but `bun run check` fails only in another worker's active card, park it with `bun run board park <id> --agent <name> --note "<why>"` (name the blocking card). The claim stays yours and still blocks overlapping write paths. Submit it when check is green. One active plus one parked claim at most.
- Do not edit files under another active or parked claim unless the user says to go ahead. Tell the user about the overlap first.
- While you test the game, the board page or other UI in a browser, show the page in the side panel with the preview tools (`load_tools {group: "preview"}`), so the user can watch live (see `docs/agent-protocol.md` section 13). Close the preview tab when the test is done; do not leave it open.
- Clean up before you stop: stop and close every browser, browser tab, preview server, dev server and headless browser test process you started (for example `agent-browser`, Playwright, Puppeteer, a temporary Chrome/Edge window, or a `bun run dev` you started). Do not leave browser tests running. Never stop the shared dev server at `http://127.0.0.1:5173/` or close tabs another chat opened. Run `bun run dev` only when your task needs the live game.
- When the task is done: report the task, files, checks and anything you could not do, then stop. Do not claim more cards unless the prompt says so.
- Scope: trucks, trains, planes and boats. Multiplayer and mods stay parked. No second dev server.
- `bun run check` runs typecheck, build, board verify and `bun test`.

## Worker lanes and stage gates

- Agent 2 Systems (`worker-systems`): lanes `foundation`, `world`, `roads`, `qa`.
- Agent 3 Sound (`worker-audio`): lane `audio`.
- Agent 4 Industry (`worker-industry`): lanes `cargo`, `towns`, `rivals`.
- Agent 5 Graphics (`worker-graphics`): lanes `visuals`, `ui`.
- Agent 6 Vehicles (`worker-fleet`): lanes `vehicles`, `fleet`, `economy`.
- Stage gates: `QA-012` verifies Stage 0, `QA-013` verifies Stage 1, `QA-014` verifies Stage 2, `QA-015` verifies Stage 3 and `QA-016` verifies Stage 4. Each gate depends on every other planned task in its stage, and `bun run board verify` enforces those exact dependencies.

## Current board

Last update: 2026-12-18 01:52 UTC. Board state moves fast; always use `bun run board status` or the live page for current claims and ready cards.

Snapshot: 242 cards (160 planned, 82 added), 199 accepted, 20 ready, 2 claimed, 21 blocked. `bun run board verify` passes with 0 warnings.

Active claim: none. Parked claim: none. `FND-004` is accepted, so `FND-011` and `AUD-003` are ready.

Ready cards (own lanes only):
- Agent 2 Systems (`worker-systems`): `FND-005`, `FND-009`, `FND-010`, `FND-011`, `FND-017`, `WLD-006`, `QA-001`.
- Agent 3 Sound (`worker-audio`): `AUD-003`.
- Agent 4 Industry (`worker-industry`): `CRG-001`.
- Agent 5 Graphics (`worker-graphics`): `VIS-024` (live-play wiring and browser evidence for particles and rural props).
- Agent 6 Vehicles (`worker-fleet`): `FLT-002`, `ECO-001`.

`VIS-024` is a ready integration card and `QA-001` is a ready qa card. No active integration claim holds a hot file (`Integration queue: none`). When a worker has no ready card in its lanes, it reports and stops. It takes no card from another lane. The user can still give any worker any task directly.

## Per-agent missions

| Agent | Main task | Now and next (own lanes only) | Blockers |
|---|---|---|---|
| `advisor` (Agent 1 Taskmaster, optional) | Board cards, audits, main docs, role files | Keep board verify clean and this file equal to the live board. Add cards when the user asks or a worker reports a gap. Keep `scripts/board.ts` strict-lane rules and their tests green. Keep the live board page (`bun run board serve`) working | none |
| `worker-systems` (Agent 2 Systems) | Foundation, world, roads, qa | Ready: `FND-005`, `FND-009`, `FND-010`, `FND-011`, `FND-017`, `WLD-006`, `QA-001`. After `FND-010` accepted: `FND-013`; `FND-012` after `FND-011`; `FND-014` after `FND-011`; `FND-015` after `FND-012`. Roads start at `RD-001` after `WLD-006` | FND-003 and FND-004 accepted; world and roads cards wait on `WLD-006` and `RD-001`. `FND-010` is ready and unclaimed; it gates `UI-001` and `VIS-008`, and gates `VIS-004` together with `CRG-001` |
| `worker-audio` (Agent 3 Sound) | Audio only | Ready: `AUD-003` (unblocked by accepted `FND-004`). `AUD-016` accepted. Blocked: `AUD-004` waits on `VIS-010`; `AUD-015` waits on `AUD-004`; `AUD-006` waits on `AUD-003`, `VEH-009` and `ECO-006`; `AUD-007` waits on `AUD-004` and `TWN-001`; `AUD-008` waits on `AUD-006` and `FLT-013` | If `board next` shows no own-lane card: post a check-in and stop. Do not take save, render or document work unless the user asks |
| `worker-industry` (Agent 4 Industry) | Cargo, towns, rivals | Ready: `CRG-001`. `CRG-011` waits on `CRG-001` and `FND-005`; `CRG-021` waits on `CRG-001`, `CRG-004`, `CRG-016` and `CRG-019`; `CRG-012` waits on `CRG-011` | `FND-005` gates `CRG-011`; `CRG-001` gates `CRG-011`, `CRG-012` and `CRG-021` |
| `worker-graphics` (Agent 5 Graphics) | Render, UI, visual effects | Ready: `VIS-024` (wire and verify particles and rural props in live play; deps `VIS-016`, `VIS-018`, `VIS-019` accepted; not gated on `FND-010`). Blocked: `UI-001` and `VIS-008` wait on `FND-010`; `VIS-004` waits on `FND-010` and `CRG-001`; `VIS-010` waits on `FND-010` and `FLT-003`; `VIS-021`, `VIS-022` and `VIS-023` wait on rail, water and air cards | If `board next` shows no own-lane card: post a check-in and stop. This is not a Taskmaster chat |
| `worker-fleet` (Agent 6 Vehicles) | Fleet, vehicles, economy | Ready: `FLT-002`, `ECO-001`. `FLT-017`, `VEH-015` and `VEH-016` accepted. `FLT-024` still waits on `FND-013`. Blocked: `FLT-021` waits on `FLT-004`, `CRG-007` and `CRG-008`; `VEH-014` waits on `CRG-021`; `FLT-022` waits on `FLT-002`, `FLT-007`, `FLT-001`, `VEH-014` and `RD-023`; `VEH-017` and `VEH-018` wait on `RD-019` and `RD-020`; `FLT-023` waits on `FLT-013`, `FLT-021`, `FLT-022`, `VEH-016`, `VEH-017` and `VEH-018` | If `board next` shows no own-lane card: post a check-in and stop |

## Notes

- v2 board: `blocked -> ready -> claimed -> accepted`. Submit with evidence accepts the card at once. No worker waits for the Taskmaster. Each worker claims only cards in its own lanes; `board next --agent <name>` lists own-lane ready cards only, and `board claim` rejects other lanes. Integration, qa and hot-file cards follow the lane of the card; `qa` belongs to `worker-systems`. See `docs/agent-protocol.md`, `docs/agents/ownership.md`, `docs/agents/roles/README.md` and `docs/agents/prompts/worker.md`.
- Role files and baseline prompt lines live in `docs/agents/roles/` (index: `docs/agents/roles/README.md`). The user can send a small task to one chat alone; the bot works only in its area and stops when the task is done. The user can also ask for anything at any time; the user's prompt overrides role, lane, area and card limits.
- Old names in board history and card notes are historical. Current names: Agent 1 Taskmaster (`advisor`), Agent 2 Systems (`worker-systems`), Agent 3 Sound (`worker-audio`), Agent 4 Industry (`worker-industry`), Agent 5 Graphics (`worker-graphics`), Agent 6 Vehicles (`worker-fleet`).
- Save version is 8. `tests/cargo/CRG-019.test.ts` and `tests/world/seed.test.ts` expect 8, and v5, v6 and v7 saves still load through the migration chain (`tests/save/FND-007.test.ts`, `tests/cargo/CRG-020.test.ts`). Save chain for later cards: `CRG-021` bumps to v9, `VEH-014` to v10, `RD-021` to v11 (rail), `RD-022` to v12 (water), `RD-023` to v13 (air), `FLT-022` to v14 (saved fleet views). Each card lists the pin files (`tests/sim/save.test.ts`, `tests/cargo/CRG-019.test.ts`, `tests/save/FND-007.test.ts`, `tests/world/seed.test.ts`).
- `FND-007` accepted at 14:09 UTC (save v8 with v5/v6/v7 migrations). `FND-003` (sim split) is accepted. The Stage 0 chain is `FND-007` -> `FND-003` -> `FND-004` / `FND-005` / `FND-009` / `FND-010` / `FND-011` / `WLD-006` / `QA-001`, then `CRG-001` -> `CRG-011` -> `CRG-012`. `FND-004` is claimed by `worker-systems`; `FLT-017` is accepted.
- `AUD-014` accepted at 14:33 UTC (persisted mix preset and separate ambience volume). `AUD-016` (live Sound panel wiring test for `installAudio`) is accepted. `AUD-005` accepted. Remaining audio cards are blocked: `AUD-003` waits on `FND-004`, `AUD-004` waits on `VIS-010`, `AUD-015` waits on `AUD-004`, and `AUD-006`..`AUD-008` chain behind those.
- `CRG-022` (v8 save round-trip test for live cargo and industries) is accepted. Legacy 8-industry and 6-cargo parity coverage stays in accepted `CRG-020`.
- `VIS-020` accepted. `VEH-013` accepted at 15:32 UTC (Stage 1 vehicles, stats and liveries in live truck play). `VEH-015` and `VEH-016` accepted. `VEH-003` accepted at 14:37 UTC, `FLT-020` accepted at 14:34 UTC and `FLT-019` accepted at 14:22 UTC. `FLT-018` accepted earlier. `UI-015` and `VIS-019` accepted.
- Fleet design `docs/design/fleet.md` (`FLT-015`, accepted) is fully carded: rail (`RD-016..018`, `VEH-015..016`, `VIS-021`, `UI-016`, `FLT-021`, `RD-021` rail save v11), water (`RD-019`, `VEH-017`, `VIS-022`, `UI-017`, `RD-022` water save v12), air (`RD-020`, `VEH-018`, `VIS-023`, `UI-018`, `RD-023` air save v13), fleet scale (`FLT-021..023`), live fleet drafts (`FLT-024`) and transport voices (`AUD-015`). `FLT-022` owns saved fleet views in save v14. Added IDs differ from the design's proposals where the ID was already used. Trucks, trains, planes and boats are in scope. Multiplayer and mods stay parked.
- `CRG-015` design is in `docs/design/industry-chains.md`.
- Live-play wiring: `VIS-019` (particles and rural props), `AUD-013` (music mixer, ambience cues and mix desk), `CRG-019` (24 industry types, 19 cargo types), `UI-015` (sound panel styling), `AUD-014` (saved preset and ambience volume) and `VEH-013` (vehicles, stats and liveries in live truck play) are accepted. Remaining wiring cards: `VIS-024` (ready live-play closeout for particles and rural props), `CRG-021`, `VEH-014`, `FLT-024`, `RD-021`..`RD-023` and `FLT-022`.
- `bun run board verify` warns only when an integration card lists no shared file or area, no hot file and overlaps no non-integration card.
- Live board page: double-click `live-board.cmd` or run `bun scripts/board-page.ts` (single self-contained file). `bun run board serve` runs the same runner. It starts the read-only page, picks the first free port from 5180, opens the browser and reuses an already running page. The page is a human-friendly live view: a plain-language hero line, the six agents (Taskmaster first) with color, short role, what each one is working on (full card name on hover) and how far it is with its category of cards (done of total, for example `23 of 66 done`; the hover text shows the percent), the tasks finished in the last 1, 2 or 24 hours (2 hours by default) with the full card name (up to two lines; hover shows more), who finished it and when, a recent activity feed (claims, finishes and pauses), and compact card rows grouped as In progress, Ready to start, Completed and Not started. Paused cards show as paused, do not count as in progress and show the park reason. The Now tab also shows an all-hands banner while all-hands mode is on (ready counts and the queue are shared by all workers), a stall alert when a working agent has no new step for 45 minutes, and card requests from `docs/agent-requests/` that wait for the user. Each agent row shows its current step with its start age; a live line shows as `Doing now: <line>` with the card names below. Clicking an agent opens a detail panel with their role, what they are doing now, the cards they hold, their last notes and cards they finished recently. Card names show on the agent row and in a Ready now list on the Now tab. In progress groups cards by agent, and In progress and Completed have agent filter buttons. Clicking a card opens a detail sheet with the full summary, the latest note, what it waits for and the task ID. It has no lane, stage, dependency or check-in clutter, and no refresh button. An EN/DE switch changes the fixed page text; card titles and summaries stay in English. The live line of any agent comes from `bun run board now --agent <name> --note "<short line>"` (80 characters or fewer, one line), card or no card; update it at each step and clear it with `--clear`. It shows as `Doing now: <line>`, with the start time. A claim clears the line, and it expires after 90 minutes. The page updates by itself every 5 seconds. Stop it with Ctrl+C when done.
- Added cards so far (56): `AUD-009`..`AUD-016`, `CRG-015`..`CRG-022`, `FLT-015`..`FLT-024`, `FND-016`, `FND-017`, `RD-016`..`RD-023`, `UI-015`..`UI-018`, `VEH-013`..`VEH-018`, `VIS-015`..`VIS-024`.
- `FND-010` (UI and render seams) is ready and unclaimed. `UI-001` depends on `FND-010`; `VIS-008` depends on `FND-010`; `VIS-004` depends on `FND-010` and `CRG-001`. `bun run board next --agent worker-graphics` treats them as blocked until those dependencies are accepted.
- Accepted so far (48): `AUD-001`, `AUD-002`, `AUD-005`, `AUD-009`, `AUD-010`, `AUD-011`, `AUD-012`, `AUD-013`, `AUD-014`, `AUD-016`, `CRG-004`, `CRG-015`, `CRG-016`, `CRG-017`, `CRG-018`, `CRG-019`, `CRG-020`, `CRG-022`, `FLT-001`, `FLT-015`, `FLT-016`, `FLT-017`, `FLT-018`, `FLT-019`, `FLT-020`, `FND-001`, `FND-002`, `FND-003`, `FND-006`, `FND-007`, `FND-008`, `FND-016`, `UI-015`, `VEH-001`, `VEH-002`, `VEH-003`, `VEH-005`, `VEH-007`, `VEH-013`, `VEH-015`, `VEH-016`, `VIS-015`, `VIS-016`, `VIS-017`, `VIS-018`, `VIS-019`, `VIS-020`, `WLD-001`.
- Existing audio files stay at their current paths. Do not move them unless a card lists both the old and the new paths.
