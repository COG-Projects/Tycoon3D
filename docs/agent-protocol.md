# Agent protocol

This file is the shared rulebook for all six chats. Read it with your role file in `docs/agents/roles/` and `docs/agents/missions.md`.

## 1. Roles

| Agent | Name | Old name | Board name (stable tool ID) | Role | Lanes |
|---|---|---|---|---|---|
| Agent 1 | Taskmaster | Agent 3 `advisor` | `advisor` | Optional taskmaster / auditor | none; never claims worker cards |
| Agent 2 | Systems | Agent 1 `worker-systems` | `worker-systems` | Worker | `foundation`, `world`, `roads`, `qa` |
| Agent 3 | Sound | Agent 2 `worker-audio` | `worker-audio` | Worker | `audio` |
| Agent 4 | Industry | Agent 4 `worker-industry` | `worker-industry` | Worker | `cargo`, `towns`, `rivals` |
| Agent 5 | Graphics | Agent 5 `worker-graphics` | `worker-graphics` | Worker | `visuals`, `ui` |
| Agent 6 | Vehicles | Agent 6 `worker-fleet` | `worker-fleet` | Worker | `vehicles`, `fleet`, `economy` |

Board names stay the same as before. They are stable tool IDs for `bun run board ... --agent <name>`, old board history and card notes. Use the new Agent numbers and names in chat.

- **Agent 1 Taskmaster (`advisor`)** is optional. It audits accepted work, reopens weak work, adds cards and keeps the main docs true. It never claims worker cards. Workers never wait for it.
- **Workers** claim cards in their own lanes, do the work, run checks and submit. Each worker has one main task and one role file.

## 2. User authority

The user can ask for anything at any time. The user's prompt overrides role, lane, area and card limits.

- If the user asks for work outside your area, outside a card, or beyond a card's write paths, do it. Say which agent normally owns it, then follow the user's instruction.
- Card rules apply when the user works through cards. The user can still override them.
- If the board blocks a claim (for example a card outside your lanes), tell the user. If the user still wants the work, do it directly in the chat without claiming the card, or ask the Taskmaster to move the card to your lane.
- If the task touches files under another active claim, tell the user before you edit. If the user says go ahead, do it and report the overlap.
- Always run `bun run check` and focused tests, report files and results, and clean up processes you started.

## 3. Board files

- `.agents/board/state.json` is the live board. Do not edit it by hand. Use `bun run board ...` commands.
- Live page: double-click `live-board.cmd` or run `bun scripts/board-page.ts` (same as `bun run board serve`). It starts the read-only page, picks the first free port from 5180, opens the browser and reuses a page that is already running. Add `--no-open` to skip the browser or `--port <n>` to pick a port. The page is a human-friendly live view. It shows a plain-language hero line, the six agents (Taskmaster first) with a color, a short role, what each one is working on now and how far it is with its category of cards (done of total, for example `23 of 66 done`), the tasks finished in the last 1, 2 or 24 hours (2 hours by default) with the full card name (up to two lines), who finished it and when, a recent activity feed (claims, finishes and pauses), and compact card rows by status: In progress, Ready to start, Completed and Not started. Paused cards show as paused, do not count as in progress and show the park reason. The Now tab also shows an all-hands banner while all-hands mode is on (ready counts and the queue are shared by all workers), a stall alert when a working agent has no new step for 45 minutes, and card requests from `docs/agent-requests/` that wait for the user. Each agent row shows its current step with its start age; a live line shows as `Doing now: <line>` with the clicked card names below. Clicking an agent opens a detail panel with their role, what they are doing now, the cards they hold, their last notes and cards they finished recently. Card names show on the agent row and in a Ready now list on the Now tab. In progress groups cards by agent, and In progress and Completed have agent filter buttons. Clicking a card opens a detail sheet with the full summary, the latest note, what it waits for and the task ID. It shows no lane, stage or dependency details. An EN/DE switch changes the fixed page text; card titles and summaries stay in English. The live line of any agent comes from `bun run board now --agent <name> --note "<short line>"` (80 characters or fewer, one line). It shows what the agent is doing right now, card or no card. Update it at each step and clear it with `bun run board now --agent <name> --clear`; a claim clears it, so set it again after you claim, and it expires after 90 minutes. A live line shows as `Doing now: <line>`, with the start time. The page updates by itself every 5 seconds; there is no refresh button. Stop it with Ctrl+C when done. `scripts/board-page.ts` is self-contained and needs no other project script.
- `docs/backlog/<ID>.md` is the card file for each task. Workers do not edit card files. The Taskmaster adds and edits cards.
- `docs/agents/missions.md` holds the current board snapshot and per-agent missions.
- `docs/agents/ownership.md` holds the area map and shared-file rules.
- `docs/agents/roles/<board-name>.md` holds the short role and baseline rules for each chat.

## 4. Card format

Each card file has front matter with `id`, `lane`, `stage`, `title`, `status`, `depends_on`, `write_paths`, `acceptance` and `integration`. Added cards omit `planned: true`. The 160 planned cards and their gate dependencies do not change without user approval.

## 5. Lanes and claims

- A worker claims only cards in its own lanes. There is no cross-lane fallback, except in all-hands mode below.
- All-hands mode: the Taskmaster turns it on with `bun run board allhands on --agent advisor --note "<why>"` for a final push. While it is on, any worker may claim any ready card in any lane. Own lanes come first. File locks, write paths, integration rules and checks do not change. Turn it off with `bun run board allhands off --agent advisor`.
- Integration, qa and hot-file cards follow the lane of the card. `qa` belongs to `worker-systems` (Agent 2 Systems).
- `advisor` is not a worker name. The Taskmaster never claims worker cards.
- Only one claim can hold a file at a time. A parked claim stays owned and still blocks overlapping write paths.
- A worker may hold one active claim plus one parked claim.
- A claim older than 90 minutes is released by the board.

## 6. Statuses

`blocked` (dependencies are not accepted), `ready` (all dependencies accepted, no claim), `claimed` (a worker owns it), `parked` (code-complete, blocked by another worker's active card), `accepted` (done and verified), `reopened` (the Taskmaster found a real gap).

## 7. Commands

Run from the project root with Bun:

- `bun run board status`: live counts, ready cards, claims and warnings.
- `bun run board next --agent <name>`: ready cards in your lanes only. For `advisor`, lists all ready cards.
- `bun run board claim <id> --agent <name>`: claim a ready card in your lanes.
- `bun run board note <id> --agent <name> --note "<text>"`: add a note. The claim owner or the Taskmaster (`advisor`) can note on a claimed card.
- `bun run board now --agent <name> --note "<short line>"`: set your live line for the live page. Use it for all work, on a card or not, so the user can follow along. Write plain words about what you are doing right now, for example "Writing tests for the order editor". 80 characters or fewer, one line. Update it at each new step. A claim clears the line, so set it again after you claim.
- `bun run board now --agent <name> --clear`: clear your live line when the task is done. A new claim clears it too, and a live line expires after 90 minutes.
- `bun run board now [--json]`: list the current live lines.
- `bun run board park <id> --agent <name> --note "<why>"`: park a code-complete claim that is blocked by another worker's active card. Name the blocking card in the note.
- `bun run board submit <id> --agent <name> --note "<evidence>"`: submit your claimed card. The note must list the checks you ran.
- `bun run commit-card <id> --agent <name> [--type <type>] [--no-push]`: commit one accepted card's write paths, the board state and `docs/agents/missions.md` when changed, then push to `origin` (see `docs/GIT_WORKFLOW.md`).
- `bun run board release <id> --agent <name>`: release your claim. The claim owner or the Taskmaster (`advisor`) can release.
- `bun run board accept <id> --agent advisor --note "<evidence>"`: accept a submitted card. The Taskmaster checks the evidence and `bun run check`.
- `bun run board reopen <id> --agent advisor --note "<gap>"`: reopen accepted work with a real gap.
- `bun run board allhands on|off --agent advisor [--note "<why>"]`: turn all-hands mode on or off. When on, any worker may claim any ready card; file locks, write paths and checks still apply.
- `bun run board allhands [status]`: show whether all-hands mode is on.
- `bun run board add --lane <lane> --title "<title>" --agent advisor ...`: add an extra card with the next free ID in the lane.
- `bun run board verify`: check the 160 planned cards, gate dependencies, card files and integration warnings.
- `bun scripts/board-page.ts [--port <n>] [--no-open]`, `live-board.cmd` or `bun run board serve`: start the read-only live board page (local only). It finds the first free port from 5180, opens the browser and reuses an already running page. The page updates by itself every 5 seconds, reads state and cards only, and shows the agents, the recently finished tasks, the recent activity feed, card requests, banners for all-hands mode and stalls, and cards in four human status groups: In progress, Ready to start, Completed and Not started. It has an EN/DE switch. Stop it with Ctrl+C when done.

## 8. Worker loop

1. Read your role file, `docs/agents/ownership.md` and `docs/agents/missions.md`. Run `bun run board status`.
2. Work only on the task in the prompt, only in your area and lanes, unless the user says otherwise.
3. If the prompt names a card in your lanes: claim it, follow its `write_paths` and acceptance checks, run `bun run check` and focused tests, submit with evidence, then commit the card with `bun run commit-card <ID> --agent <name>`.
4. If the prompt gives a small task with no card: do it directly in your area, edit only the files the task needs, run `bun run check` and focused tests, and report the files and checks. Do not edit `docs/backlog/`, `.agents/board/` or the main docs. For any work, card or no card, set your live line with `bun run board now --agent <name> --note "<short what you are doing>"` when you start a step (80 characters or fewer, one line, plain words), update it when the step changes, and clear it with `bun run board now --agent <name> --clear` when you report.
5. If the task is outside your area: say which agent normally owns it. If the user wants you to do it, do it.
6. If the board blocks a claim: tell the user. If the user still wants the work, do it directly without claiming the card, or ask the Taskmaster to move the card to your lane.
7. Do not edit files under another active or parked claim unless the user says to go ahead. Tell the user about the overlap first.
8. When the task is done: report and stop. Do not claim more cards unless the prompt says so.

## 9. Shared files and integration

- Shared areas: `src/contracts/**` and `src/app/**`.
- Shared files: `src/main.ts`, `src/save.ts`, `index.html`, `src/style.css` and `src/data/settings.ts`.
- Only cards with `integration: true` may edit shared areas or shared files, unless the user says otherwise.
- Hot files: `src/data/cargoTypes.ts`, `src/data/industries.ts`, `src/data/truckTypes.ts`, `src/data/costs.ts`, `src/render/renderer.ts`, `src/render/terrain.ts`, `src/render/towns.ts`, `src/ui/hud.ts`, `src/audio/music.ts`, `src/audio/director.ts`. A hot-file card belongs to the worker whose lanes include the card's lane.
- Set `integration: true` when a card touches a shared file or area, lists a hot file, or overlaps a non-integration card's write paths. `bun run board verify` warns only when an integration card has none of those reasons.
- `src/generated/**` is read-only for all agents.

## 10. Parked claims

If your card is code-complete but `bun run check` fails only in another worker's active card, run `bun run board park <id> --agent <name> --note "<why>"`. Name the blocking card in the note. The parked claim stays yours and still blocks overlapping write paths. Submit it when `bun run check` is green. You may hold one active claim plus one parked claim.

## 11. Acceptance

- The Taskmaster accepts a submitted card only when `bun run check` passes and the card's acceptance checks are met.
- The Taskmaster may audit accepted work later and reopen the card if it finds a real gap.
- The Taskmaster does not edit worker source files or files under an active claim unless the user says to go ahead.
- The Taskmaster does not change the 160 planned cards or gate dependencies without user approval.

## 12. Stored prompts

- `docs/agent-system-starter.md`: self-contained starter document for a new project or a new chat. Paste it into the first message of that chat to set up the same board system there.
- `docs/agents/prompts/worker.md`: worker prompt template.
- `docs/agents/prompts/advisor.md`: Taskmaster prompt (Agent 1, board name `advisor`).
- `docs/agents/continuations/worker-audio.md`: continuation for Agent 3 Sound (`worker-audio`).
- `docs/agents/roles/`: one short role file per chat, named by the stable board name.

## 13. Browser tests and cleanup

The user watches browser tests live. When you test the game, the board page or other UI in a browser, show the page in the side panel while you test. Do not run browser tests only in a headless browser the user cannot see.

1. Call `load_tools {group: "preview"}` first. It returns the browser panel tools and their guide.
2. Show the page before you test it:
   - Any server you did not start, the shared dev server at `http://127.0.0.1:5173/`, the live board page on port 5180, or a public URL: `call_tool preview {action: "open", url: "<url>"}`.
   - A dev server you started: `call_tool preview {action: "register", url: "<url>", pid: <server pid>}`.
   - A workspace HTML file: `call_tool preview {action: "register", htmlPath: "<path>"}`.
   Do not register or stop the shared dev server at `http://127.0.0.1:5173/`, and never start a second dev server.
3. Do the test in that tab with `preview_page` (snapshot, click, type, press, scroll, wait) and `preview_debug` (evaluate, logs, screenshot). The user can watch each step. A headless browser script or CDP run does not replace this tab: show the page there too while the script runs.
4. When the test is done, close the preview tab with `call_tool preview {action: "close", tabId: "<id>"}` so it does not use resources. Closing the tab does not stop the server. Use `preview {action: "status"}` if you lost the tab id.

Cleanup: stop and close every browser, browser tab, preview server, dev server and headless browser test process you started. Do not leave a browser test, preview tab or dev server running after your turn. Run `bun run dev` only when your task needs the live game. Never stop the single shared dev server at `http://127.0.0.1:5173/` or close tabs another chat opened. The hot-reload dev server may stay up; a preview tab does not.

## 14. Git and commits

- Work only in the real project folder `tycoon3d` (GitHub repository `CrimsonOnGit/Tycoon3D`). `tycoon3dHM` is a dummy copy: never work in it, commit from it or push from it.
- The project uses a private GitHub repository with `main` as the shared branch. Run `git pull --ff-only` before a work session and `bun install` when `bun.lock` changed. Keep `main` green.
- One accepted card = one commit. Run `bun run commit-card <ID> --agent <name>` after `bun run board submit`. The helper commits only the card's write paths, `.agents/board/state.json` and `docs/agents/missions.md` when changed, then pushes to `origin`. A finished card is not done until its push succeeds.
- Never use `git add -A` or `git add .` while other agents may be working, never force-push or rewrite `main`, and never commit secrets, `node_modules/`, `dist/`, `.freebuff/` or `.agents/board/board.lock`.
- Only one account or clone should change board state at a time. The board lock protects one folder only.
- Full workflow, commit format and the account handoff checklist: `docs/GIT_WORKFLOW.md`.
