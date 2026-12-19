# Agent ownership

## Project folder and GitHub

- The real project folder is `tycoon3d` (GitHub repository `CrimsonOnGit/Tycoon3D`, branch `main`). Always work in `tycoon3d`.
- `tycoon3dHM` is a dummy copy. Never work in it, commit from it or push from it.
- Push every finished card to GitHub with `bun run commit-card <ID> --agent <name>`. Only taskmasters commit and push. A card is not done until the push succeeds.

## Swarm roster

Eight chats act as leads. Each lead spawns up to 4 subagents first on every task. The 32 subagent names are 8 taskmasters in 2 taskmaster chats and 24 workers in 6 worker swarms:

| Chat | Subagents | Board names | Role file |
|---|---|---|---|
| Chat 1 | 4 taskmasters (Taskmaster 1) | `taskmaster-1` .. `taskmaster-4` | `docs/agents/roles/taskmaster.md` |
| Chat 2 | 4 taskmasters (Taskmaster 2) | `taskmaster-5` .. `taskmaster-8` | `docs/agents/roles/taskmaster.md` |
| Chat 3 | 4 workers (Worker Swarm 1) | `worker-1` .. `worker-4` | `docs/agents/roles/worker.md` |
| Chat 4 | 4 workers (Worker Swarm 2) | `worker-5` .. `worker-8` | `docs/agents/roles/worker.md` |
| Chat 5 | 4 workers (Worker Swarm 3) | `worker-9` .. `worker-12` | `docs/agents/roles/worker.md` |
| Chat 6 | 4 workers (Worker Swarm 4) | `worker-13` .. `worker-16` | `docs/agents/roles/worker.md` |
| Chat 7 | 4 workers (Worker Swarm 5) | `worker-17` .. `worker-20` | `docs/agents/roles/worker.md` |
| Chat 8 | 4 workers (Worker Swarm 6) | `worker-21` .. `worker-24` | `docs/agents/roles/worker.md` |

- Every chat owns the fixed block of up to 4 names in the table. Never use another chat's names and never swap blocks. Subagents use only their fixed board names for claims, notes and live lines.
- The user does not need to say "swarm mode". Every new task message from the user starts the swarm. The lead's first action is to spawn up to 4 fixed subagents, before any other work, even for small tasks, questions and direct fixes. If work starts without them, stop and spawn them first. Re-check after chat compaction and on every new user message.
- Ready cards are the default work after spawning. The lead checks the shared ready queue (`bun run board status` / `bun run board next --limit 8`), and each subagent claims a distinct ready card from the shared board with its fixed board name. Ready cards take priority over splitting the user's task. The lead splits the user's task only when there are not enough ready cards, for the remaining slots. If a slot has no ready card and no user task part, that subagent does review, cleanup, search, test or docs work.
- Unlock-first priority: pick the ready card that unlocks the most blocked cards first. A card unlocks a blocked card when it is the last dependency that card waits for. If two cards unlock the same number, pick the lower stage, then the lower card ID. `bun run board next` and `status` show the unlock count and use this order.
- Keep working until the ready queue is empty: after a subagent reports a finished card, the lead gives it the next highest-unlock ready card. Subagents keep taking the next highest-unlock ready card until no ready card is left. Do not stop after one card.
- Chat leads dispatch, talk to the user and do not edit code. Their prompt files are `docs/agents/prompts/chat-1.md` .. `chat-8.md`.
- Chats 1 and 2 are Taskmaster 1 and Taskmaster 2. Chats 3-8 are Worker Swarm 1-6. The two taskmaster chats do the same taskmaster work and can run at the same time. The user may not use every chat every time.
- Workers are general. They have no fixed area, no lane ownership and no topic specialization.
- Taskmasters do special work first: review and accept cards, run full `bun run check`, commit and push, integrate shared-file and hot-file cards, split work and clear conflicts. They keep the ready pool full: when ready cards are fewer than active agents, add or split cards so every agent can keep working. When no special work is pending, a taskmaster claims the highest-unlock ready card like a worker.
- Legacy names (`advisor`, `worker-systems`, `worker-audio`, `worker-industry`, `worker-graphics`, `worker-fleet`) are history only. They stay valid for old board history, old notes and existing claims. New claims use the roster names found in `packages/board/roster.ts`.
- The taskmasters are not a gate. Workers never wait for them.

## User authority

The user can ask for anything at any time. The user's prompt overrides role, chat, area and card limits.

- If the user asks for work outside a card, or beyond a card's write paths, do it. Say which card normally covers it, then follow the user's instruction.
- Card rules apply when the user works through cards. The user can still override them.
- If a card is locked or overlaps another active claim, tell the user. If the user says go ahead, do it and report the overlap.
- Always run focused tests (workers) or `bun run check` (taskmasters), report files and results, and clean up processes you started.
- Keep your live line current for all work, card or no card: set it with `bun run board now --agent <name> --note "<short line>" [--card <ID>]` when you start a step, update it when the step changes, refresh it during long steps with `bun run board heartbeat --agent <name>`, and clear it with `bun run board now --agent <name> --clear` when you report. A claim clears the line, so set it again after you claim; park, submit, release and accept clear it for that card too. A claim, park, note, submit, now or heartbeat records your last activity, simplified description and card automatically. Keep the line short and plain (80 characters, one line) so the user can follow along on the live page. A live line expires after 15 minutes without a heartbeat; the page shows `started X ago · updated Y ago`, turns amber after 5 minutes without a heartbeat and shows a stall alert after 10 minutes, then shows the agent as idle with `Last seen ...`. The lead registers all 4 spawned subagents' live lines at once right after spawning with `bun run board now --chat <n> --note "<plain task>"` and updates or clears them when they report.

## Area map and topic labels

- Card lanes (`foundation`, `world`, `roads`, `vehicles`, `fleet`, `cargo`, `towns`, `economy`, `visuals`, `ui`, `audio`, `rivals`, `qa`) are topic labels only. They do not limit claims or ownership.
- `src/sim/` holds game rules and plain TypeScript. `src/render/` draws. `src/data/` holds content data. `src/ui/`, `index.html` and `src/style.css` hold the HUD. `src/audio/` holds audio.
- Any worker or taskmaster may claim any ready card. Exact files come from the card `write_paths`. Edit only the listed files on that card, not other files nearby.
- For direct user work with no card, edit only the files the task needs.
- Taskmasters own cards and main docs: `docs/backlog/**`, `.agents/board/` state through board commands, agent docs under `docs/agents/`, `docs/GAME_DESIGN.md`, `docs/ROADMAP.md`, `docs/ARCHITECTURE.md`, `docs/PLAYTEST.md`, `docs/agent-protocol.md`, `AGENTS.md` and board tooling (`packages/board/` (`board.ts`, `board-page.ts`, `roster.ts`), `live-board.cmd`, `tests/scripts/board.test.ts`). Workers do not edit them unless the user says otherwise. Design notes belong in `docs/design/`.

## Shared areas and files

- `src/contracts/**` and `src/app/**` are shared areas. Only cards with `integration: true` may edit them, unless the user says otherwise. Taskmasters review and integrate these cards.
- Shared files are `src/main.ts`, `src/save.ts`, `index.html`, `src/style.css` and `src/data/settings.ts`. Only cards with `integration: true` may edit them, unless the user says otherwise.
- Integration queue files are hot files: `src/data/cargoTypes.ts`, `src/data/industries.ts`, `src/data/truckTypes.ts`, `src/data/costs.ts`, `src/render/renderer.ts`, `src/render/terrain.ts`, `src/render/towns.ts`, `src/ui/hud.ts`, `src/audio/music.ts`, `src/audio/director.ts`. Any agent may claim a free ready hot-file card. Taskmasters clear overlaps before commit, and only one claim can hold a file at a time.
- Set `integration: true` on a card that touches a shared file or area, lists an integration queue hot file, or overlaps a non-integration card's write paths. `bun run board verify` warns only when an integration card has none of those reasons.
- `src/generated/**` is read-only for all agents. `scripts/gen-registries.ts` writes it. Never edit it by hand.
- `docs/backlog/` and `.agents/board/` are read-only for workers. Use `bun run board ...` commands for card work.

## Rules

- Any roster agent (`worker-1`..`worker-24`, `taskmaster-1`..`taskmaster-8`) may claim any ready card. Legacy names cannot claim new cards.
- Edit only the write paths of your claimed card. For a direct chat task with no card, edit only the files the task needs, unless the user says otherwise.
- Do not edit files under another active or parked claim unless the user says to go ahead. Tell the user about the overlap first.
- If a task needs a shared area or shared file and the card is not `integration: true`, stop and report a blocker, unless the user says otherwise.
- Read `AGENTS.md`, your chat prompt `docs/agents/prompts/chat-N.md`, your role file in `docs/agents/roles/`, `docs/agents/missions.md`, and run `bun run board roster` and `bun run board status` at task start.
- Post a board note at claim, at a major checkpoint, before submit and when blocked.
- Parked claim: if your card is code-complete but a full check fails only in another active card, run `bun run board park <id> --agent <name> --note "<why>"` (name the blocking card in the note). The parked claim stays yours and still blocks overlapping write paths. Submit it when check is green. You may hold one active claim plus one parked claim.
- Workers never run Git, `git pull` or `commit-card`. Workers run focused tests only. Taskmasters run full `bun run check` and `commit-card` one at a time, behind the locks.
- When a card is done, report it, then take the next highest-unlock ready card with `bun run board next`. Repeat until no ready card is left. Stop only when the ready queue is empty. Taskmasters keep the ready pool full when it runs low.
- While you test the game, the board page or other UI in a browser, show the page in the side panel with the preview tools (`load_tools {group: "preview"}`), so the user can watch live (see `docs/agent-protocol.md` section 13). Close the preview tab when the test is done; do not leave it open.
- Clean up before you stop: stop and close every browser, browser tab, preview server, dev server and headless browser test process you started. Do not leave browser tests running. Never stop the shared dev server at `http://127.0.0.1:5173/` or close tabs another chat opened.
