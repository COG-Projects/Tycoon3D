# Agent protocol

This file is the shared rulebook for all eight chats and their subagents. Read it with your role file in `docs/agents/roles/`, your chat prompt in `docs/agents/prompts/`, and `docs/agents/missions.md`.

## 1. Swarm structure

Eight chats work on the project. Each chat is a lead. Each lead starts every task by spawning up to 4 subagents before any other work. Eight chats × 4 subagents = 32 agents: 8 taskmasters in 2 taskmaster chats and 24 workers in 6 worker swarms.

| Chat | Subagents | Board names |
|---|---|---|
| Chat 1 | 4 taskmasters (Taskmaster 1) | `taskmaster-1`, `taskmaster-2`, `taskmaster-3`, `taskmaster-4` |
| Chat 2 | 4 taskmasters (Taskmaster 2) | `taskmaster-5`, `taskmaster-6`, `taskmaster-7`, `taskmaster-8` |
| Chat 3 | 4 workers (Worker Swarm 1) | `worker-1`, `worker-2`, `worker-3`, `worker-4` |
| Chat 4 | 4 workers (Worker Swarm 2) | `worker-5`, `worker-6`, `worker-7`, `worker-8` |
| Chat 5 | 4 workers (Worker Swarm 3) | `worker-9`, `worker-10`, `worker-11`, `worker-12` |
| Chat 6 | 4 workers (Worker Swarm 4) | `worker-13`, `worker-14`, `worker-15`, `worker-16` |
| Chat 7 | 4 workers (Worker Swarm 5) | `worker-17`, `worker-18`, `worker-19`, `worker-20` |
| Chat 8 | 4 workers (Worker Swarm 6) | `worker-21`, `worker-22`, `worker-23`, `worker-24` |

- Chats 1 and 2 are Taskmaster 1 and Taskmaster 2. Chats 3-8 are Worker Swarm 1-6. The two taskmaster chats do the same taskmaster work and can run at the same time. The user may not use every chat every time.
- **Fixed blocks:** every chat owns the fixed block of 4 names in the table. Never use another chat's names and never swap blocks. Subagents use only their fixed board names for claims, notes and live lines.
- **Spawn naming:** in the spawn call, the lead sets each subagent's name to its fixed board name exactly, for example `taskmaster-5`; the user sees this name. Never use a work label ("docs", "board core"), a generic name ("Subagent 1"), a spaced or capitalised form ("Taskmaster 5") or another chat's name. Open every subagent prompt with: `You are <name> (Chat <n>, <lead name>). Your board name is <name>. Use only this name in every board command. Read AGENTS.md and docs/agents/prompts/chat-<n>.md and docs/agents/roles/<taskmaster|worker>.md.` A chat name is not a board name: "Taskmaster 2" is not the board name `taskmaster-2`, which is a Chat 1 subagent. The board rejects unknown agent names on write commands, so a wrong name fails with an error instead of being saved.
- **No trigger needed:** the user does not need to say "swarm mode". Every new task message from the user starts the swarm. The lead's first action is to spawn exactly its 4 fixed subagents, before any other work, even for small tasks, questions and direct fixes. If work starts without them, stop and spawn them first.
- **Chat leads on the live board:** each chat lead has a board name for live lines and activity only: `lead-1` (Taskmaster 1 (lead)), `lead-2` (Taskmaster 2 (lead)), `lead-3`..`lead-8` (Worker Swarm 1..6 (lead)). Lead names cannot claim cards and do not replace the 4-subagent rule. When a lead works directly without subagents (answering, planning, adding cards, checking results, running the full check, committing), it sets its own line with `bun run board now --lead <n> --note "<plain task>" [--card <ID>]`, refreshes it during long steps with `bun run board heartbeat --lead <n>`, and clears it with `bun run board now --lead <n> --clear` when done or only waiting. A lead line expires after 15 minutes without a heartbeat.
- **Leads** do not edit code. They spawn 4 subagents first, assign work, collect reports, and talk to the user.
- **Ready cards first (default):** after spawning, the lead checks the shared ready queue with `bun run board status` and `bun run board next --limit 8`, then assigns each subagent a distinct ready card from the shared board. Subagents claim their cards with their fixed board names. Ready cards take priority over splitting the user's task.
- **Unlock-first priority:** pick the ready card that unlocks the most blocked cards first. A card unlocks a blocked card when it is the last dependency that card waits for. If two cards unlock the same number, pick the lower stage, then the lower card ID. `bun run board next` and `bun run board status` show the unlock count and use this order.
- **Keep working until the ready queue is empty:** when a subagent reports a finished card, the lead gives it the next highest-unlock ready card. Subagents take the next highest-unlock ready card after each report and repeat until no ready card is left. Do not stop after one card.
- **Split only for leftover slots:** when there are fewer ready cards than subagents, or the user's task needs work and no ready card is available for a slot, the lead splits the user's task into parts to fill the remaining slots.
- If a slot has no ready card and no user task part, give that subagent review, cleanup, search, test or docs work.
- **Keep the ready pool full (taskmasters):** when ready cards are fewer than active agents, taskmasters add or split cards so every agent can keep working. Agents stop only when no ready card is left and no blocked card can be unlocked.
- The lead re-checks the spawn rule after chat compaction and on every new user message.
- **Workers** (`worker-1`..`worker-24`, Worker Swarm 1-6 in Chats 3-8) are general. They have no fixed area or lane. They claim any ready card, work only its write paths, post live lines, run focused tests and report. Each worker uses only its own fixed board name.
- **Taskmasters** (`taskmaster-1`..`taskmaster-8`, Chats 1-2) do special work first: review and accept cards, run the taskmaster gate (Section 11), commit and push cards, integrate shared-file and hot-file cards, split work and clear conflicts. They keep the ready pool full: when ready cards are fewer than active agents, add or split cards. When no special work is pending, a taskmaster claims the highest-unlock ready card like a worker.
- **Legacy names** (`advisor`, `worker-systems`, `worker-audio`, `worker-industry`, `worker-graphics`, `worker-fleet`) are history only. They stay valid for old board history, old notes and existing claims. New claims use the roster names.
- The shared roster lives in `packages/board/roster.ts`. Board tooling (board commands, live board page, commit helper, roster) lives in `packages/board/`.

## 2. User authority

The user can ask for anything at any time. The user's prompt overrides role, chat, area and card limits.

- If the user asks for work outside a card, or beyond a card's write paths, do it. Say which card normally covers it, then follow the user's instruction.
- Card rules apply when the user works through cards. The user can still override them.
- If a card is locked or overlaps another active claim, tell the user. If the user says go ahead, do it and report the overlap.
- Always run focused tests (workers) or the taskmaster gate (taskmasters), report files and results, and clean up processes you started.

## 3. Board files and live page

- `.agents/board/state.json` is the live board. Do not edit it by hand. Use `bun run board ...` commands.
- Live page: double-click `live-board.cmd` or run `bun packages/board/board-page.ts` (same as `bun run board serve`). It starts the read-only page, picks the first free port from 5180, opens the browser and reuses a page that is already running. Add `--no-open` to skip the browser or `--port <n>` to pick a port.
- The page shows the 32 subagents plus the 8 chat leads (40 board agents) grouped by 8 chats (Taskmaster 1, Taskmaster 2, then Worker Swarm 1-6). Each chat card has a lead row at the top (for example `Taskmaster 2 (lead)`) above its 4 subagent rows: a working lead shows `Doing now: <plain line>` with its start age, an idle lead shows `Idle` with `Last seen <time>: <last action>` or `No activity yet`. The chat active count is out of 5 (lead plus 4 subagents) and the swarm header says `N of 40 agents working now`. A lead row is clickable: click it, or focus it and press Enter or Space, to open a lead detail panel with the lead's status, current work, current card, last action and recent notes (or `No notes yet.`), like a subagent row. Each row shows a chat color, a plain description of what the agent is doing now and the card it works on (`Working on:` or `Doing now:` with its start age), or `Idle`/`Finished for now` with `Last seen <time>: <last action>` (or `No activity yet`), and how many cards are done. The page also shows the ready queue shared by all workers, tasks finished in the last 1, 2 or 24 hours, a recent activity feed (claims, finishes and pauses), a stall alert when a working agent or lead has no update for 10 minutes (rows show `updated X ago` and turn amber after 5 minutes without an update), park reasons, and card requests from `docs/agent-requests/`.
- Each agent has a live line: `bun run board now --agent <name> --note "<short line>" [--card <ID>]` (80 characters, one line). Use plain words for what you are doing now. `--card` links the card you are working on. Update it at each new step and clear it when you report. A claim clears it, so set it again after you claim; park, submit, release and accept clear the live line for that card too, unless the agent holds another active claim. A live line expires after 15 minutes without a heartbeat; the page then shows the agent as idle with `Last seen ...`. The lead registers all 4 subagents of its chat at once right after spawning with `bun run board now --chat <n> --note "<plain task>"`; `bun run board now --chat <n> --clear` clears them.
- Each chat lead has its own live line: `bun run board now --lead <n> --note "<plain line>" [--card <ID>]` (or `--agent lead-<n>`); `bun run board now --lead <n> --clear` clears it. A lead sets it when it works directly without subagents and clears it when done or only waiting. It shows as the lead row in its chat card, records last activity and `Last seen` like an agent line, and expires after 15 minutes without a heartbeat. `--lead` cannot be combined with `--chat` or `--agent`.
- Use `bun run board heartbeat --agent <name> [--note "<short line>"] [--card <ID>]` during long steps so the page knows the agent is still working. Without `--note` it keeps the previous line (or the active card). It needs a live line, card or claim, so it never revives old finished work; otherwise it asks for `--note`. A live line expires after 15 minutes without a heartbeat, so heartbeat during long steps to stay shown as working.
- Every board write with `--agent` (`claim`, `park`, `submit`, `note`, `now`, `heartbeat`) records the agent's last activity: time, simplified description and the card when there is one. `board claim <ID> --agent <name>` automatically shows the simplified card description and that card on the live page. Keep the live line current for the exact step.
- The live page shows for each agent a simplified description and the current card when known. Agents with no claim or fresh live line (a live line expires after 15 minutes without a heartbeat) show `Idle` (or `Finished for now`) plus `Last seen <time>: <last action>`; agents never seen show `No activity yet`.
- Card names show on agent rows and in the Ready now list. Click an agent to open a detail panel with its role, chat, current step, cards, last notes and recently finished cards. Click a lead row to open a lead detail panel with the lead's current work, last action and recent notes. Click a card to open its summary, latest note and waits. In progress and Completed have agent filters. The page has an EN/DE switch.
- A live-page marker for "swarm started" is a later task. It does not exist yet.
- `docs/backlog/<ID>.md` is the card file for each task. Workers do not edit card files. Taskmasters add and edit cards.
- `docs/agents/missions.md` holds the current mission summary.
- `docs/agents/ownership.md` holds the area map and shared-file rules.
- `docs/agents/roles/<role>.md` holds the short role and baseline rules for leads, workers and taskmasters.

## 4. Card format

Each card file has front matter with `id`, `lane`, `stage`, `title`, `status`, `depends_on`, `write_paths`, `acceptance` and `integration`. Added cards omit `planned: true`. The 160 planned cards and their gate dependencies do not change without user approval. `lane` is a topic label only; it does not limit who may claim the card.

## 5. Claims

- Any roster agent (`worker-1`..`worker-24` or `taskmaster-1`..`taskmaster-8`) may claim any ready card, regardless of lane.
- Legacy names cannot claim new cards. They can still submit, park or release an existing claim.
- Only one active claim can hold a file at a time. A parked claim stays owned and still blocks overlapping write paths.
- An agent may hold one active claim plus one parked claim.
- A claim older than 90 minutes is released by the board.
- Card claims are for board work. Direct user work from a lead does not need a claim.
- Chat lead names (`lead-1`..`lead-8`) cannot claim cards. They are for live lines and activity only.

## 6. Statuses

`blocked` (dependencies are not accepted), `ready` (all dependencies accepted, no claim), `claimed` (an agent owns it), `parked` (code-complete, blocked by another active card), `accepted` (done and verified), `reopened` (a taskmaster found a real gap).

## 7. Commands

Run from the project root with Bun:

- `bun run board roster`: list the 32 roster names, their role and chat, plus the 8 chat lead names (`lead-1`..`lead-8`).
- `bun run board swarm`: show all 32 subagents grouped by chat with their state, card and live line, plus each chat's lead line.
- `bun run board status`: live counts, ready cards, claims and warnings. Ready lists show each card's unlock count and use unlock-first order.
- `bun run board next --agent <name>`: list ready cards that are free to claim, in unlock-first order, with the number of cards each one unlocks.
- `bun run board claim <id> --agent <name>`: claim a ready card. Any roster name may claim any ready card. This automatically records the card and a simplified card description as the agent's current activity.
- `bun run board note <id> --agent <name> --note "<text>"`: add a note. The claim owner or a taskmaster can note on a claimed card.
- `bun run board now --agent <name> --note "<short line>" [--card <ID>]`: set your live line for the live page. Use it for all work, on a card or not. Write plain words about what you are doing right now, 80 characters or fewer, one line. Add `--card <ID>` to link the card you are working on. Update it at each new step. A claim clears the line, so set it again after you claim; park, submit, release and accept clear the live line for that card too.
- `bun run board heartbeat --agent <name> [--note "<short line>"] [--card <ID>]`: refresh the agent's live presence during a long step. Without `--note` it keeps the previous line and card, or uses the active card; with no live line, card or claim it asks for `--note`.
- `bun run board now --chat <n> --note "<plain task>"`: set the live line for all 4 subagents of chat n at once (chat 1 = taskmaster-1..4, chat 2 = taskmaster-5..8, chat 3 = worker-1..4, ... chat 8 = worker-21..24). The lead runs it right after spawning so all 4 show as working on the live page at once. `bun run board now --chat <n> --clear` clears those 4 live lines.
- `bun run board now --lead <n> --note "<plain task>" [--card <ID>]`: set the chat lead's own live line for chat n (1-8). `bun run board now --lead <n> --clear` clears it. Cannot be combined with `--chat` or `--agent`.
- `bun run board heartbeat --lead <n> [--note "<plain task>"] [--card <ID>]`: refresh the chat lead's own live line during long steps.
- `bun run board now --agent <name> --clear`: clear your live line when the task is done. A new claim clears it too; park, submit, release and accept clear the live line for that card; a live line expires after 15 minutes without a heartbeat.
- `bun run board now [--json]`: list the current live lines.
- `bun run board park <id> --agent <name> --note "<why>"`: park a code-complete claim that is blocked by another active card. Name the blocking card in the note.
- `bun run board submit <id> --agent <name> --note "<evidence>"`: submit your claimed card. The note must list the checks you ran.
- `bun run commit-card <id> --agent <name> [--type <type>] [--no-push]`: taskmaster only. Commit one accepted card's write paths, the board state and `docs/agents/missions.md` when changed, then push to `origin` (see `docs/GIT_WORKFLOW.md`).
- `bun run board release <id> --agent <name>`: release your claim. The claim owner or a taskmaster can release.
- `bun run board accept <id> --agent <name> --note "<evidence>"`: taskmaster action. Accept a submitted card after checking the evidence and the taskmaster gate (Section 11).
- `bun run board reopen <id> --agent <name> --note "<gap>"`: taskmaster action. Reopen accepted work with a real gap.
- `bun run board add --lane <lane> --title "<title>" --agent <name> ...`: taskmaster action. Add an extra card with the next free ID in the lane.
- `bun run board verify`: check the 160 planned cards, gate dependencies, card files and integration warnings.
- `bun packages/board/board-page.ts [--port <n>] [--no-open]`, `live-board.cmd` or `bun run board serve`: start the read-only live board page (local only). It updates by itself every 5 seconds and shows the 32 subagents plus 8 chat leads (40 board agents) with a simplified description and current card when known, finished tasks, activity feed, card requests, stall alerts and cards in four human status groups. Stop it with Ctrl+C when done.

## 8. Swarm loop

### Lead (main chat)

1. On every new user message, spawn exactly the 4 fixed subagents for this chat from `docs/agents/prompts/chat-N.md` as the first action. Never use another chat's names and never swap blocks. Do this before any other work, even for small tasks, questions and direct fixes. If work starts without them, stop and spawn them first. Right after spawning, register all 4 subagents' live lines at once with `bun run board now --chat <n> --note "<plain task>"` (or one by one with `--agent <name> --note "<plain task>" [--card <ID> if assigned]`), and update or clear them when they report. This makes all 4 subagents visible at once. Also set your own lead line with `bun run board now --lead <n> --note "<plain task>"`, update it at each step, refresh it during long steps with `bun run board heartbeat --lead <n>`, and clear it with `bun run board now --lead <n> --clear` when done or only waiting. A live line expires after 15 minutes without a heartbeat. Name each subagent with its fixed board name in the spawn call and in its start prompt (see Spawn naming).
2. Check the shared ready queue first: run `bun run board status` and `bun run board next --limit 8`. This happens before splitting the user's task.
3. Default: assign each subagent a distinct ready card from the shared board (up to 4). Subagents claim their assigned cards with their fixed board names. Ready cards take priority over the user's task. Unlock-first priority: pick the ready card that unlocks the most blocked cards first. A card unlocks a blocked card when it is the last dependency that card waits for. If two cards unlock the same number, pick the lower stage, then the lower card ID.
4. Keep working until the ready queue is empty: when a subagent reports a finished card, give it the next highest-unlock ready card. Subagents repeat until no ready card is left. Do not stop after one card.
5. Only when there are not enough ready cards for the 4 subagents (or the user task needs work and no ready card is available for a slot), split the user's task into clear parts to fill the remaining slots. Name exact files and checks for each part. If a slot has no ready card and no user task part, give that subagent review, cleanup, search, test or docs work.
6. Let subagents work in parallel. Do not edit code yourself.
7. Collect reports. Ask a taskmaster subagent (Chat 1 or Chat 2) to run the taskmaster gate and commit accepted cards. For worker swarms 1-6 (Chats 3-8), hand card commits to either taskmaster chat.
8. Taskmasters keep the ready pool full: when ready cards are fewer than active agents, add or split cards so every agent can keep working. Agents stop only when no ready card is left and no blocked card can be unlocked.
9. Report to the user. Re-check the spawn rule after compaction and on every new user message.

### Worker subagent

1. Read `AGENTS.md`, your chat prompt, `docs/agents/ownership.md` and `docs/agents/missions.md`. Run `bun run board roster` and `bun run board status`. Use only your fixed board name for claims, notes and live lines. Use the exact board name given in your start prompt; if your start prompt has no board name, ask your lead before any board write and never guess or use another chat's name.
2. Set your live line before you start with `bun run board now --agent <name> --note "<plain task>" [--card <ID>]`. Update it when the step changes, refresh it during long steps with `bun run board heartbeat --agent <name>`, and clear it when you report. On a claimed card, the claim already records the card and a simplified card description, but keep the live line current for the exact step.
3. For a board card: pick the highest-unlock ready card, claim it, follow its `write_paths` and acceptance checks, run focused tests, submit with evidence. Any worker or taskmaster name may claim any ready card.
4. Keep working until the ready queue is empty: after you report a finished card, take the next highest-unlock ready card with `bun run board next`. Repeat until no ready card is left. Do not stop after one card.
5. For direct user work with no card: edit only the files the task needs, run focused tests, and report the files and checks.
6. Workers never run Git, `git pull` or `commit-card`. Workers run focused tests only, never the full `bun run check` unless the user says otherwise.
7. Do not edit `docs/backlog/`, `.agents/board/` or the main docs. Do not edit files under another active or parked claim unless the user says to go ahead.
8. Clear your live line when you report. Stop only when the ready queue is empty.

### Taskmaster subagent

1. Use only your fixed board name (`taskmaster-1`..`taskmaster-4` in Chat 1, `taskmaster-5`..`taskmaster-8` in Chat 2) for claims, notes and live lines. Never use another chat's names or swap blocks. Use the exact board name given in your start prompt; if your start prompt has no board name, ask your lead before any board write and never guess or use another chat's name. Set your live line with `bun run board now --agent <name> --note "<plain task>" [--card <ID>]`, refresh it during long steps with `bun run board heartbeat --agent <name>`, and clear it when you report. A claim records the card and simplified description automatically.
2. Do special work first: review and accept submitted cards, run the taskmaster gate, commit and push with `bun run commit-card`, integrate shared-file and hot-file cards, split work and clear conflicts.
3. Keep the ready pool full: when ready cards are fewer than active agents, add or split cards so every agent can keep working.
4. Run `bun run check` and `commit-card` one at a time. The locks make them wait, not collide.
5. When no special work is pending, claim the highest-unlock ready card like a worker.
6. After you report a finished card, take the next highest-unlock ready card with `bun run board next`. Repeat until no ready card is left. Do not stop after one card.
7. Do not edit files under an active claim unless the user says to go ahead.
8. Clear your live line when you report. Stop only when the ready queue is empty.

## 9. Shared files and integration

- Shared areas: `src/contracts/**` and `src/app/**`.
- Shared files: `src/main.ts`, `src/save.ts`, `index.html`, `src/style.css` and `src/data/settings.ts`.
- Only cards with `integration: true` may edit shared areas or shared files, unless the user says otherwise. Taskmasters review and integrate these cards.
- Hot files: `src/data/cargoTypes.ts`, `src/data/industries.ts`, `src/data/truckTypes.ts`, `src/data/costs.ts`, `src/render/renderer.ts`, `src/render/terrain.ts`, `src/render/towns.ts`, `src/ui/hud.ts`, `src/audio/music.ts`, `src/audio/director.ts`. Hot-file cards go through the integration queue. Any agent may claim a free ready card; taskmasters clear overlaps before commit.
- Set `integration: true` when a card touches a shared file or area, lists a hot file, or overlaps a non-integration card's write paths. `bun run board verify` warns only when an integration card has none of those reasons.
- `src/generated/**` is read-only for all agents.

## 10. Parked claims

If your card is code-complete but a full check fails only in another agent's active card, run `bun run board park <id> --agent <name> --note "<why>"`. Name the blocking card in the note. The parked claim stays yours and still blocks overlapping write paths. Submit it when the check is green. You may hold one active claim plus one parked claim.

## 11. Acceptance

- A taskmaster accepts a submitted card only when the taskmaster gate passes and the card's acceptance checks are met.
- Taskmaster gate for a normal card: run `bun test tests/<area>/` for the changed area (or the folder that holds the card's tests) plus `bun run check:fast` (typecheck, build, board verify and all tests except `SLOW_TESTS`, about 35-40 s) before accepting and committing.
- Run the full `bun run check` for cards that touch shared or hot files (`src/main.ts`, `index.html`, `src/style.css`, `src/save.ts`, `src/contracts/**`, `src/app/**`, `src/audio/audio.css`, `src/data/**`, `scripts/check.ts`, `package.json`), for integration cards, and when unsure. CI runs the full `bun run check` on every push.
- A taskmaster may audit accepted work later and reopen the card if it finds a real gap.
- A taskmaster does not edit files under an active claim unless the user says to go ahead.
- Taskmasters do not change the 160 planned cards or gate dependencies without user approval.

## 12. Stored prompts

- `docs/agents/prompts/swarm-lead.md`: lead prompt template for any chat.
- `docs/agents/prompts/swarm-worker.md`: subagent prompt template.
- `docs/agents/prompts/chat-1.md` .. `chat-8.md`: fixed names and optional first-message template for each chat. The user does not need to send the template.
- `docs/agents/roles/`: short role files for leads, workers and taskmasters.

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
- The project uses a private GitHub repository with `main` as the shared branch. Keep `main` green. Run `bun install` when `bun.lock` changed.
- All eight chats share one working folder. Workers do not run Git, `git pull` or `commit-card`.
- Only taskmasters run Git and commits. One accepted card = one commit. Run `bun run commit-card <ID> --agent <name>` after `bun run board submit`. The helper commits only the card's write paths, `.agents/board/state.json` and `docs/agents/missions.md` when changed, then pushes to `origin`. A finished card is not done until the push succeeds.
- `bun run check` and `bun run commit-card` use locks, so only one full check and one Git commit run at a time. Others wait.
- Never use `git add -A` or `git add .` while other agents may be working, never force-push or rewrite `main`, and never commit secrets, `node_modules/`, `dist/`, `.freebuff/` or `.agents/board/board.lock`.
- Full workflow, commit format and the account handoff checklist: `docs/GIT_WORKFLOW.md`.
