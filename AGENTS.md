# Tycoon 3D: agent instructions

Browser 3D transport tycoon game in the style of OpenTTD. Transport types: trucks, trains, planes and boats.
Stack: Three.js, TypeScript, Vite. Run commands with Bun from the project root.

## Swarm start rule (hard rule)

Eight chats work on Tycoon 3D. Each chat is a lead with its own fixed block of up to 4 subagent names. Never pick other names, and never swap numbers between chats.

| Chat | Subagents | Board names |
|---|---|---|
| Chat 1 (Taskmaster 1) | 4 taskmasters | `taskmaster-1`, `taskmaster-2`, `taskmaster-3`, `taskmaster-4` |
| Chat 2 (Taskmaster 2) | 4 taskmasters | `taskmaster-5`, `taskmaster-6`, `taskmaster-7`, `taskmaster-8` |
| Chat 3 (Worker Swarm 1) | 4 workers | `worker-1`, `worker-2`, `worker-3`, `worker-4` |
| Chat 4 (Worker Swarm 2) | 4 workers | `worker-5`, `worker-6`, `worker-7`, `worker-8` |
| Chat 5 (Worker Swarm 3) | 4 workers | `worker-9`, `worker-10`, `worker-11`, `worker-12` |
| Chat 6 (Worker Swarm 4) | 4 workers | `worker-13`, `worker-14`, `worker-15`, `worker-16` |
| Chat 7 (Worker Swarm 5) | 4 workers | `worker-17`, `worker-18`, `worker-19`, `worker-20` |
| Chat 8 (Worker Swarm 6) | 4 workers | `worker-21`, `worker-22`, `worker-23`, `worker-24` |

- The user does not need to say "swarm mode" or ask for subagents. Every new task message starts the swarm.
- First action on every task, before reading files, running commands, editing or answering: spawn exactly the 4 fixed subagents for this chat. Do this even for small tasks, questions and direct fixes.
- The lead does not edit code. It spawns its 4 subagents, assigns work, collects their reports, and talks to the user.
- **Register live lines:** right after spawning, the lead registers all 4 subagents at once with `bun run board now --chat <n> --note "<plain task>"` (chat 1 = taskmaster-1..4, chat 2 = taskmaster-5..8, chat 3 = worker-1..4, ... chat 8 = worker-21..24). The lead updates or clears the lines when a subagent reports (`bun run board now --agent <name> --note "<plain task>" [--card <ID>]` or `bun run board now --chat <n> --clear`), so all 4 subagents show what they are doing on the live page at once. A live line expires after 15 minutes without a heartbeat; the page then shows the agent as idle with `Last seen ...`.
- **Chat leads on the live board:** each chat lead has its own board name for live lines and activity only: `lead-1` (Taskmaster 1 (lead)), `lead-2` (Taskmaster 2 (lead)), `lead-3`..`lead-8` (Worker Swarm 1..6 (lead)). Lead names cannot claim cards and do not replace the rule to spawn the 4 subagents first. Set your own lead line whenever you work directly without subagents, for example answering, planning, adding cards, checking results, running the full check or committing: `bun run board now --lead <n> --note "<plain task>" [--card <ID>]`. Refresh it during long steps with `bun run board heartbeat --lead <n>` and clear it with `bun run board now --lead <n> --clear` when you are done or only waiting. A lead line expires after 15 minutes without a heartbeat.
- **Ready cards first (default):** after spawning, the lead checks the shared ready queue with `bun run board status` and `bun run board next --limit 8`. It assigns each subagent a distinct ready card from the shared board. Subagents claim their cards with their fixed board names. Ready cards take priority over splitting the user's task.
- **Unlock-first priority:** pick the ready card that unlocks the most blocked cards first. A card unlocks a blocked card when it is the last dependency that card waits for. If two cards unlock the same number, pick the lower stage, then the lower card ID. `bun run board next` and `bun run board status` show the unlock count and use this order.
- **Keep working until the ready queue is empty:** when a subagent finishes a card, the lead gives it the next highest-unlock ready card. Subagents take the next highest-unlock ready card after each report and repeat until no ready card is left. Do not stop after one card.
- **Split only for leftover slots:** when there are fewer ready cards than subagents, or the user's task needs work and no ready card is available for a slot, the lead splits the user's task into parts to fill the remaining slots.
- If a slot has no ready card and no user task part, give that subagent review, cleanup, search, test or docs work.
- **Keep the ready pool full (taskmasters):** when ready cards are fewer than active agents, taskmasters add or split cards so every agent can keep working. Agents stop only when no ready card is left and no blocked card can be unlocked.
- Subagents use their 4 fixed board names from the table for claims, notes and live lines. They never use another chat's block.
- Each chat lead has its own board name (`lead-1`..`lead-8`) for the lead's own live lines and activity only. Lead names cannot claim cards and never replace the 4 subagent names.
- **Name your subagents:** in the spawn call, set each subagent's name to its fixed board name exactly, for example `taskmaster-5`. The user sees this name. Never use a work label ("docs", "board core"), a generic name ("Subagent 1"), a spaced or capitalised form ("Taskmaster 5"), or another chat's name. Open every subagent prompt with: `You are <name> (Chat <n>, <lead name>). Your board name is <name>. Use only this name in every board command. Read AGENTS.md and docs/agents/prompts/chat-<n>.md and docs/agents/roles/<taskmaster|worker>.md.` A chat name is not a board name: "Taskmaster 2" (Chat 2) is not the board name `taskmaster-2`, which is a Chat 1 subagent. The board rejects unknown agent names on write commands, so a wrong name fails with an error instead of being saved.
- If a chat reaches a task without its 4 subagents running, stop and spawn them first, then continue.
- Re-check this rule after chat compaction and on every new user message.
- The two taskmaster chats (Chat 1 and Chat 2) do the same taskmaster work and can run at the same time. The user may not use every chat every time; two taskmaster chats give extra capacity when needed.
- Read `docs/agents/prompts/chat-1.md` .. `chat-8.md` for each chat's fixed names and optional first-message template. The rule applies without the template; the user does not need to send it.

### Roles

- **Workers** are general. They have no fixed graphics, audio, sim or fleet ownership. Card lanes are topic labels only. Any `worker-1`..`worker-24` or `taskmaster-1`..`taskmaster-8` may claim any ready card. Pick the ready card with the most unlocks first.
- **Taskmasters** do special work first: review and accept cards, run the taskmaster gate (see Commands), commit and push cards, integrate shared-file and hot-file cards, split work and clear conflicts. They keep the ready pool full: when ready cards are fewer than active agents, add or split cards so every agent can keep working. When no special work is pending, a taskmaster claims the highest-unlock ready card like a worker.
- Legacy names (`advisor`, `worker-systems`, `worker-audio`, `worker-industry`, `worker-graphics`, `worker-fleet`) are history only. They stay valid for old board history, old notes and existing claims. New claims use the roster names.
- Role files: `docs/agents/roles/lead.md`, `worker.md` and `taskmaster.md`.

## Project folder and GitHub

- The real project folder is `tycoon3d` (GitHub repository `CrimsonOnGit/Tycoon3D`, branch `main`). Always work in `tycoon3d`.
- `tycoon3dHM` is a dummy copy. Never work in it, commit from it or push from it.
- The GitHub repository is the shared source of truth. Taskmasters commit and push finished cards. Workers do not run Git or `git pull`. A finished card is not done until a taskmaster's push succeeds.

## Commands

- `bun run dev`: run the registry generator, then the dev server at `http://127.0.0.1:5173/` (or the next free port if 5173 is busy)
- `bun run typecheck`: run the registry generator, then `tsc --noEmit`
- `bun run build`: run the registry generator, typecheck and production build into `dist/`
- `bun run check:fast`: the fast gate for normal cards. Runs typecheck, build, board verify and all tests except `SLOW_TESTS` (~35-40 s). Stops at the first failure.
- `bun run check`: the full gate. Runs typecheck, build, board verify and `bun test`. Stops at the first failure. A lock makes full checks run one at a time; a second check waits for the first. Required for shared/hot-file cards, integration cards and when unsure. CI runs it on every push. Workers run focused tests only.
- `bun run commit-card <ID> --agent <name>`: commit one accepted card (its write paths, the board state and `docs/agents/missions.md` when changed) and push to `origin`. Taskmasters run this; workers never do. A Git lock makes commits and pushes run one at a time. See `docs/GIT_WORKFLOW.md`.
- `bun run board <command>`: task board (see `docs/agent-protocol.md`). Use `bun run board roster` to list the 32 subagent names and the 8 chat lead names (`lead-1`..`lead-8`), and `bun run board swarm` to see all 32 subagents grouped by chat with their current state plus each chat's lead line. `bun run board now --agent <name> --note "<short line>" [--card <ID>]` sets your live line for the live page: a short plain line about what you are doing right now, on a card or not (80 characters, one line). Add `--card <ID>` to link the card you work on. Update it at each new step, and use `bun run board heartbeat --agent <name> [--note "<short line>"] [--card <ID>]` during long steps so the page knows you are still working. Clear it with `bun run board now --agent <name> --clear`. The lead can set or clear all 4 subagents of a chat at once with `bun run board now --chat <n> --note "<plain task>"` or `bun run board now --chat <n> --clear` right after spawning. The lead sets its own line with `bun run board now --lead <n> --note "<plain task>" [--card <ID>]`, refreshes it with `bun run board heartbeat --lead <n>`, and clears it with `bun run board now --lead <n> --clear`. A claim clears the line, so set it again after you claim; park, submit, release and accept clear the agent's live line for that card too, unless the agent holds another active claim. A claim, park, note, submit, now or heartbeat records your last activity, simplified description and card automatically; `board claim` shows the simplified card description and card on the live page. A live line expires after 15 minutes without a heartbeat; the page then shows the agent as idle with `Last seen ...`.
- `share-board.cmd`: one double-click launcher for the shared live board (`scripts/share-board.ps1`). It starts the live board page if needed, starts a public Serveo tunnel with the SSH key `%USERPROFILE%\.ssh\id_ed25519`, waits until the link answers, then opens the public link in the browser. It picks the first free name from a short list (`tycoon3d-live-2026`, `tycoon-live-board`, `tycoon3d-boardz`), for example `https://tycoon3d-live-2026.serveousercontent.com`. Pin a name with `set SERVE_HOST=<name>`. If a fixed link already answers from an earlier window, it opens that link and exits. Send the link to friends. Keep the launcher window and the page server open while they watch; close the launcher window to stop the tunnel. The link is open to anyone who has it. Free Serveo shows new visitors a Serveo warning page first; they click "Continue to Site" once.
- `bun packages/board/board-page.ts` or double-click `live-board.cmd`: single-file live board page. It starts the server, picks the first free port from 5180, opens the browser and reuses a page that is already running. Add `--no-open` to skip the browser. `bun run board serve` runs the same runner. The page updates by itself every 5 seconds. It shows the 32 subagents plus the 8 chat leads (40 board agents) grouped by 8 chats (Taskmaster 1, Taskmaster 2, then Worker Swarm 1-6), each with a chat color, a plain description of what the agent is doing now and the card it works on, and how many cards are done. A working agent on a card shows `Working on: <plain description>` with its start age and card links; an agent on its own live line shows `Doing now: <plain line>` with its start age and the linked card (from `--card` or its claim); a paused agent shows `Paused on: ...` with the reason. An idle or finished agent shows `Idle` (or `Finished for now`) and `Last seen <time>: <last action>`; an agent never seen shows `No activity yet`. Each chat card also has a lead row at the top (for example `Taskmaster 2 (lead)`) above its 4 subagents: a working lead shows `Doing now: <plain line>` with its start age, an idle lead shows `Idle` with `Last seen <time>: <last action>` or `No activity yet`; the chat active count is out of 5 (lead plus 4 subagents) and the swarm header counts all 40 board agents. The page also shows tasks finished in the last 1, 2 or 24 hours, a recent activity feed (claims, finishes and pauses), and compact card rows by status: In progress, Ready to start, Completed and Not started. Card names show on the agent row and in a Ready now list on the Now tab. It has an EN/DE switch. The Now tab shows a ready queue shared by all ready cards, a stall alert when a working agent or lead has no update for 10 minutes (each working row shows its start age and `updated X ago`, and turns amber after 5 minutes without an update), the park reason on paused cards, and card requests from `docs/agent-requests/` that wait for the user. Click an agent to open a detail panel with its role and chat, what it is doing now, the current card, its last action, the cards it holds, its last notes and cards it finished recently. A lead row is clickable too: click it, or focus it and press Enter or Space, to open a lead detail panel with the lead's status, current work, current card, last action and recent notes (or `No notes yet.`). In progress groups cards by agent, and In progress and Completed have agent filter buttons. Every board write with `--agent` records the agent's last activity: a simplified description and the card. `bun run board now --agent <name> --note "<short line>" [--card <ID>]` sets the agent's own live line (80 characters, one line, card or no card); `bun run board heartbeat --agent <name> [--note "<short line>"] [--card <ID>]` refreshes it during a long step without a new note; `bun run board claim` records the simplified card description and card automatically. Clear the line with `bun run board now --agent <name> --clear`; a new claim clears it, park, submit, release and accept clear it for that card (unless the agent holds another active claim), and a live line expires after 15 minutes without a heartbeat (the page then shows the agent as idle with `Last seen ...`). The lead registers all 4 subagents of its chat at once with `bun run board now --chat <n> --note "<plain task>"` right after spawning. The lead also sets its own line with `bun run board now --lead <n> --note "<plain task>" [--card <ID>]` when it works directly. A live-page marker for "swarm started" is a later task and is not built yet.
- `bun test`: run tests

**Taskmaster gate rule:** For a normal card, run `bun test tests/<area>/` for the changed area (or the folder that holds the card's tests) plus `bun run check:fast` before accepting and committing. Run the full `bun run check` for cards that touch shared or hot files (`src/main.ts`, `index.html`, `src/style.css`, `src/save.ts`, `src/contracts/**`, `src/app/**`, `src/audio/audio.css`, `src/data/**`, `scripts/check.ts`, `package.json`), for integration cards, and when unsure. CI runs the full `bun run check` on every push. Workers run focused tests only.

## Git workflow

- The project is in a private GitHub repository. `main` is the shared branch and stays green. `bun install` when `bun.lock` changed.
- Eight chats share one folder. Workers do not run Git, `git pull` or `commit-card`. Only taskmasters from Chat 1 or Chat 2 run Git, and only one taskmaster commit or push runs at a time.
- One accepted card = one commit. Taskmasters commit with `bun run commit-card <ID> --agent <name>`. The helper commits only the card's write paths, `.agents/board/state.json` and `docs/agents/missions.md` when changed, then pushes.
- Never use `git add -A` or `git add .`, never force-push or rewrite `main`, and never commit secrets, `node_modules/`, `dist/`, `.freebuff/` or `.agents/board/board.lock`.
- Full rules and the account handoff checklist: `docs/GIT_WORKFLOW.md`.

## Project rules

- `src/sim/` is plain TypeScript and never imports Three.js. `src/render/` reads sim state and draws it.
- Game content is data-driven in `src/data/` (truck types, cargo types, costs, industries, settings).
- The HUD is normal HTML/CSS in `src/ui/`, `index.html` and `src/style.css`.
- No physics engine. The world is a tile grid with heights.
- The simulation runs at a fixed 10 ticks per second. One game day is 20 ticks.
- Save/load uses localStorage JSON (see `src/save.ts`). Bump the save key version when the save shape changes.
- `src/contracts/` holds shared module contracts. `src/render/contracts.ts`, `src/ui/contracts.ts` and `src/audio/contracts.ts` hold layer contracts.
- `scripts/gen-registries.ts` scans `*.module.ts` under `src/sim`, `src/render`, `src/ui`, `src/audio` and `src/data`, plus `*.migration.ts` under `src/sim/save`. It writes `src/generated/{sim,render,ui,audio,data,save}.ts`. `src/app/registries.ts` exports the lists.
- `src/generated/**` is read-only. Never edit it by hand. Module files export a default object that matches their contract. The generated sim list imports only plain TypeScript, never Three.js.
- Browser tests: while you test the game, the board page or other UI in a browser, show the page in the side panel so the user can watch live. Call `load_tools {group: "preview"}` first, then follow `docs/agent-protocol.md` section 13. Use `preview {action: "open", url}` for the shared dev server at `http://127.0.0.1:5173/`, the live board page and any server you did not start. Use `preview {action: "register", url, pid}` only for a dev server you started. Never register or stop the shared dev server. A headless script or CDP run does not replace the visible tab: show the page there too. Close the tab with `preview {action: "close", tabId}` when the test is done; do not leave it open.

## Folders

- `src/contracts/`: shared module contracts (`SimModule`, `SimEvent`, `Action`, `SaveMigration`, `DataPack`)
- `src/generated/`: generated module lists; read-only
- `src/app/`: app wiring and `registries.ts`; shared area
- `src/data/`: content and balance (truck types, cargo, costs, industries, settings)
- `src/sim/`: game rules (simulation, pathfinding, industry generation, terrain, date, types)
- `src/render/`: drawing (renderer, camera, terrain, roads, structures, truck, forest, highlands, water effects)
- `src/ui/`, `index.html`, `src/style.css`: HUD
- `src/audio/`: sound engine, music, music layers, director, install helper, CSS and the audio cue contract (`contracts.ts`)
- `src/main.ts`, `src/save.ts`: wiring and persistence; shared by all areas
- `docs/design/`: task-owned design notes; taskmasters integrate accepted design work into the main docs

## User authority

The user can ask for anything at any time. The user's prompt overrides role, chat, area and card limits.

- If the user asks for work outside a card, do it. Your chat lead assigns it. You do not need to claim a card for direct user work.
- Card rules apply when the user works through cards. The user can still override them.
- If a card is locked or overlaps another active claim, tell the user. If the user says go ahead, do it and report the overlap.
- Always run focused tests (workers) or the taskmaster gate (taskmasters), report files and results, and clean up processes you started.

## Baseline rules for subagents

1. Your chat lead spawns up to 4 subagents first. Read `AGENTS.md`, your chat prompt in `docs/agents/prompts/chat-N.md`, `docs/agents/ownership.md` and `docs/agents/missions.md`. Run `bun run board roster` and `bun run board status`. Use the exact board name given in your start prompt. If your start prompt has no board name, ask your lead before any board write and never guess or use another chat's name.
2. Work only on the ready card or task from your lead or user. Your lead assigns ready cards first; if you are given a ready card, claim it before other work. Set your live line before reading or editing with `bun run board now --agent <name> --note "<plain task>" [--card <ID>]` at each step, and clear it when you report. Refresh it during long steps with `bun run board heartbeat --agent <name>`. A live line expires after 15 minutes without a heartbeat; the page then shows the agent as idle with `Last seen ...`. A claim clears the line, so set it again after you claim; park, submit, release and accept clear the card's live line too. While on a claimed card, the claim automatically records the card and a simplified card description; keep the live line current for the exact step.
3. If you have a card, claim it (`bun run board claim <id> --agent <name>`), edit only its `write_paths`, run focused tests, then submit with evidence (`bun run board submit <id> --agent <name> --note "<evidence>"`). Any worker or taskmaster name may claim any ready card. Choose the ready card with the most unlocks first.
4. Workers never run Git, `git pull` or `commit-card`. Workers run focused tests only. Taskmasters run the taskmaster gate and commit accepted cards with `bun run commit-card <id> --agent <name>`.
5. Shared areas `src/contracts/**` and `src/app/**` and shared files (`src/main.ts`, `src/save.ts`, `src/data/settings.ts`, `index.html`, `src/style.css`) are only for `.integration: true` cards and go through taskmaster review. `src/generated/**` is read-only for all tasks. Never edit files under another active or parked claim unless the user says to go ahead.
6. Do not edit `docs/backlog/`, `.agents/board/` or the main docs. Taskmasters own cards, board state and main docs. Use board commands for card work.
7. Show browser tests in the side panel while they run (see Browser tests in Project rules), then close the preview tab when the test is done. Clean up before you stop. Stop and close every browser, browser tab, preview server, dev server and headless browser test process you started. Do not leave a browser test running after your turn. Never stop the single shared dev server at `http://127.0.0.1:5173/` or close tabs another chat opened. Run `bun run dev` only when your task needs the live game.
8. When a card is done, report it, then take the next highest-unlock ready card from `bun run board next`. Repeat until no ready card is left. Stop only when the ready queue is empty. Taskmasters keep the ready pool full: when ready cards are fewer than active agents, add or split cards so every agent can keep working.
