# Agent ownership

## Project folder and GitHub

- The real project folder is `tycoon3d` (GitHub repository `CrimsonOnGit/Tycoon3D`, branch `main`). Always work in `tycoon3d`.
- `tycoon3dHM` is a dummy copy. Never work in it, commit from it or push from it.
- Push every finished card to GitHub with `bun run commit-card <ID> --agent <name>`. A card is not done until the push succeeds.

## Agents and main tasks

| Agent | Name | Old name | Board name (stable tool ID) | Role | Main task | Lanes |
|---|---|---|---|---|---|---|
| Agent 1 | Taskmaster | Agent 3 `advisor` | `advisor` | Optional taskmaster / auditor | Board cards, audits, main docs | none (never claims worker cards) |
| Agent 2 | Systems | Agent 1 `worker-systems` | `worker-systems` | Worker | Game logic and systems | `foundation`, `world`, `roads`, `qa` |
| Agent 3 | Sound | Agent 2 `worker-audio` | `worker-audio` | Worker | Audio only | `audio` |
| Agent 4 | Industry | Agent 4 `worker-industry` | `worker-industry` | Worker | Industry, cargo, towns and rivals | `cargo`, `towns`, `rivals` |
| Agent 5 | Graphics | Agent 5 `worker-graphics` | `worker-graphics` | Worker | Render, UI and visual effects | `visuals`, `ui` |
| Agent 6 | Vehicles | Agent 6 `worker-fleet` | `worker-fleet` | Worker | Fleet, vehicles and economy across trucks, trains, planes and boats | `vehicles`, `fleet`, `economy` |

Each chat has a role file with its baseline prompt line: `docs/agents/roles/<board-name>.md`. Read your role file first.
Board names stay the same as before. They are stable tool IDs for `bun run board ... --agent <name>`, old board history and card notes.
The Taskmaster is not a gate. Workers never wait for it.

## User authority

The user can ask for anything at any time. The user's prompt overrides role, lane, area and card limits.

- If the user asks for work outside your area, outside a card, or beyond a card's write paths, do it. Say which agent normally owns it, then follow the user's instruction.
- Card rules apply when the user works through cards. The user can still override them.
- If the board blocks a claim, tell the user. If the user still wants the work, do it directly in the chat without claiming the card, or ask the Taskmaster to move the card to your lane.
- If the task touches files under another active claim, tell the user before you edit. If the user says go ahead, do it and report the overlap.
- Always run `bun run check` and focused tests, report files and results, and clean up processes you started.
- Keep your live line current for all work, card or no card: set it with `bun run board now --agent <name> --note "<short line>"` when you start a step, update it when the step changes, and clear it with `bun run board now --agent <name> --clear` when you report. A claim clears the line, so set it again after you claim. Keep it short and plain (80 characters, one line) so the user can follow along on the live page.

## Area map

- Agent 2 Systems (`worker-systems`): sim core, world, terrain, roads, pathfinding, save and simulation code in `src/sim/` that is not fleet or cargo; `tests/sim/`, `tests/world/`, `tests/roads/`, `tests/qa/`, `tests/save/` and `tests/scripts/` except board tests (`tests/scripts/board.test.ts` belongs to the Taskmaster).
- Agent 3 Sound (`worker-audio`): `src/audio/**` and `tests/audio/**`. Audio only.
- Agent 4 Industry (`worker-industry`): `src/data/cargoTypes.ts`, `src/data/industries.ts` and the cargo and industry catalogs; `src/sim/cargo/**`, `src/sim/industryGen.ts`, `src/sim/industryPlacement.ts` and the town and rival modules; `tests/cargo/`, `tests/towns/`, `tests/rivals/`.
- Agent 5 Graphics (`worker-graphics`): `src/render/**`, `src/ui/**`, `src/style.css`, `index.html` and UI style files a card lists; `tests/render/`, `tests/ui/`.
- Agent 6 Vehicles (`worker-fleet`): `src/sim/fleet/**`, `src/data/vehicles/**`, `src/data/truckTypes.ts`, `src/data/costs.ts`, `src/sim/unlocks/**`, vehicle and economy modules; `tests/vehicles/`, `tests/sim/fleet/`, `tests/economy/`.
- Agent 1 Taskmaster (`advisor`): board cards, main docs, agent docs and board tooling (`scripts/board.ts`, `scripts/board-page.ts`, `live-board.cmd`, `tests/scripts/board.test.ts`). The live board page (`bun scripts/board-page.ts`, `live-board.cmd` or `bun run board serve`) is read-only. The Taskmaster never edits worker source files or files under an active claim unless the user says to go ahead.

Exact files come from the card `write_paths`. The card's lane decides who claims it. A card in a worker's lanes may list files in another area (for example `VEH-013` lists renderer and truck files, and `CRG-010` lists `src/data/costs.ts`); those listed files are the only cross-area exception. Edit only the listed files on that card, not other files in the area. For a small chat task with no card, stay inside your own area and do not edit shared files without an integration card, unless the user says otherwise.

## Shared areas and files

- `src/contracts/**` and `src/app/**` are shared areas. Only cards with `integration: true` may edit them, unless the user says otherwise.
- Shared files are `src/main.ts`, `src/save.ts`, `index.html`, `src/style.css` and `src/data/settings.ts`. Only cards with `integration: true` may edit them, unless the user says otherwise.
- Integration queue files are hot files: `src/data/cargoTypes.ts`, `src/data/industries.ts`, `src/data/truckTypes.ts`, `src/data/costs.ts`, `src/render/renderer.ts`, `src/render/terrain.ts`, `src/render/towns.ts`, `src/ui/hud.ts`, `src/audio/music.ts`, `src/audio/director.ts`. A hot-file card belongs to the worker whose lanes include the card's lane. Only one claim can hold a file at a time.
- Set `integration: true` on a card that touches a shared file or area, lists an integration queue hot file, or overlaps a non-integration card's write paths. `bun run board verify` warns only when an integration card has none of those reasons.
- `src/generated/**` is read-only for all agents. `scripts/gen-registries.ts` writes it. Never edit it by hand.
- `docs/backlog/` and `.agents/board/` are read-only for workers. Use `bun run board ...` commands for card work.
- The Taskmaster owns the main docs: `docs/GAME_DESIGN.md`, `docs/ROADMAP.md`, `docs/ARCHITECTURE.md`, `docs/PLAYTEST.md`, `docs/agent-protocol.md` and `docs/agents/missions.md`. Workers do not edit them unless the user says otherwise. Workers write design notes in task-owned `docs/design/` files; the Taskmaster integrates accepted design notes into the main docs when the user asks.

## Rules

- Agent 1 is the Taskmaster (board name `advisor`). Use `--agent advisor` for `accept`, `reopen`, `release`, `add`, `now` and `note`. The Taskmaster never claims worker cards.
- Agent 2 is Systems (`worker-systems`), formerly Agent 1 `worker-systems`.
- Agent 3 is Sound (`worker-audio`), formerly Agent 2 `worker-audio` (earlier `worker-present`) and owns audio only.
- Agent 4 is Industry (`worker-industry`).
- Agent 5 is Graphics (`worker-graphics`) and owns render, UI and visual effects. Agent 2 Systems should not edit render files unless the user asks.
- Agent 6 is Vehicles (`worker-fleet`), formerly Agent 6 `worker-fleet`, and owns fleet, vehicles and economy. The game includes trucks, trains, planes and boats.
- A worker claims only cards in its own lanes. Cards in other lanes are not claimable unless all-hands mode is on: the Taskmaster turns it on with `bun run board allhands on --agent advisor --note "<why>"`, and any worker may then claim any ready card, own lanes first, with file locks and write paths unchanged. Integration, qa and hot-file cards follow the lane of the card; `qa` belongs to `worker-systems`.
- There is no cross-lane fallback unless all-hands mode is on. If `bun run board next --agent <name>` shows no ready card in your lanes, check `bun run board status` for all-hands mode. If it is off, stop and report. The user can still give any agent any task directly.
- Edit only the write paths of your claimed card. For a direct chat task with no card, edit only the files in your area that the task needs, unless the user says otherwise.
- Do not edit files under another active or parked claim unless the user says to go ahead. Tell the user about the overlap first.
- If a task needs a shared area or shared file and the card is not `integration: true`, stop and report a blocker, unless the user says otherwise.
- Read your role file `docs/agents/roles/<board-name>.md`, `docs/agents/missions.md` and run `bun run board status` at task start and while working.
- Post a board note at claim, at a major checkpoint, before submit and when blocked.
- Parked claim: if your card is code-complete but `bun run check` fails only in another worker's active card, run `bun run board park <id> --agent <name> --note "<why>"` (name the blocking card in the note). The parked claim stays yours and still blocks overlapping write paths. Submit it when check is green. You may hold one active claim plus one parked claim.
- Do only the task in the prompt. When it is done, report and stop. Do not claim more cards unless the prompt says so.
- While you test the game, the board page or other UI in a browser, show the page in the side panel with the preview tools (`load_tools {group: "preview"}`), so the user can watch live (see `docs/agent-protocol.md` section 13). Close the preview tab when the test is done; do not leave it open.
- Clean up before you stop: stop and close every browser, browser tab, preview server, dev server and headless browser test process you started. Do not leave browser tests running. Never stop the shared dev server at `http://127.0.0.1:5173/` or close tabs another chat opened.
- `src/audio/contracts.ts` belongs to `FND-016`. `AUD-002` does not own it and must not move the six existing audio files.
- `WLD-001` records Agent 2 Systems' terrain, river, town and grid work.
