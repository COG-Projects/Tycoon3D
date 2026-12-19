# Agent missions

The swarm works from the live board. `bun run board status`, `bun run board swarm` and the live board page are the current state. This file explains the shared mission and how the 8 chats divide work.

## How we work now

Eight chats act as leads. Each chat starts every task by spawning up to 4 subagents before any other work. Eight chats × 4 subagents = 32 agents: 8 taskmasters in 2 taskmaster chats and 24 workers in 6 worker swarms.

| Chat | Subagents | Board names | Main job |
|---|---|---|---|
| Chat 1 | 4 taskmasters (Taskmaster 1) | `taskmaster-1` .. `taskmaster-4` | Review, full checks, integration, commits and pushes. Claim normal ready cards when no special work is pending. |
| Chat 2 | 4 taskmasters (Taskmaster 2) | `taskmaster-5` .. `taskmaster-8` | Same taskmaster work as Chat 1. Both taskmaster chats can run at once. |
| Chat 3 | 4 workers (Worker Swarm 1) | `worker-1` .. `worker-4` | General card work and direct user tasks. |
| Chat 4 | 4 workers (Worker Swarm 2) | `worker-5` .. `worker-8` | General card work and direct user tasks. |
| Chat 5 | 4 workers (Worker Swarm 3) | `worker-9` .. `worker-12` | General card work and direct user tasks. |
| Chat 6 | 4 workers (Worker Swarm 4) | `worker-13` .. `worker-16` | General card work and direct user tasks. |
| Chat 7 | 4 workers (Worker Swarm 5) | `worker-17` .. `worker-20` | General card work and direct user tasks. |
| Chat 8 | 4 workers (Worker Swarm 6) | `worker-21` .. `worker-24` | General card work and direct user tasks. |

- Leads do not edit code. After spawning, they check the shared ready card queue (`bun run board status` / `bun run board next --limit 8`). Ready cards are the default: each subagent claims a distinct ready card from the shared board with its fixed board name. Ready cards take priority over splitting the user's task.
- Unlock-first priority: pick the ready card that unlocks the most blocked cards first. A card unlocks a blocked card when it is the last dependency that card waits for. If two cards unlock the same number, pick the lower stage, then the lower card ID. `bun run board next` and `status` show the unlock count and use this order.
- Keep working until the ready queue is empty: when a subagent reports a finished card, give it the next highest-unlock ready card. Subagents keep taking the next highest-unlock ready card until no ready card is left. Do not stop after one card.
- Only when there are not enough ready cards does the lead split the user's task into parts for the remaining slots. If a slot has no ready card and no user task part, that subagent does review, cleanup, search, test or docs work. Leads collect reports and talk to the user.
- Workers are general. Card lanes are topic labels only. Any roster agent may claim any ready card.
- Taskmasters do special work first. They keep the ready pool full: when ready cards are fewer than active agents, add or split cards so every agent can keep working. When none is pending, they claim the highest-unlock ready card like workers.
- Legacy names (`advisor`, `worker-systems`, `worker-audio`, `worker-industry`, `worker-graphics`, `worker-fleet`) are history only. New claims use `taskmaster-1`..`taskmaster-8` and `worker-1`..`worker-24`.
- The user may not use every chat every time. Two taskmaster chats give extra capacity when needed.

Every chat prompt holds an optional first-message template in `docs/agents/prompts/chat-1.md` .. `chat-8.md`. The user does not need to send it; the fixed 4 subagents spawn first on every task.

### User authority

The user can ask for anything at any time. The user's prompt overrides role, chat, area and card limits.

- If the user asks for work outside a card, or beyond a card's write paths, do it. Say which card normally covers it, then follow the user's instruction.
- Card rules apply when the user works through cards. The user can still override them.
- If a card is locked or overlaps another active claim, tell the user. If the user says go ahead, do it and report the overlap.
- Always run focused tests (workers) or `bun run check` (taskmasters), report files and results, and clean up processes you started.

### Baseline rules for every subagent

- Work only on the task from your lead or the user. Set your live line before starting with `bun run board now --agent <name> --note "<plain task>" [--card <ID>]`, update it at each step, refresh it during long steps with `bun run board heartbeat --agent <name>`, and clear it when you report. A claim clears the line, so set it again after you claim; park, submit, release and accept clear it for that card too. Claims, parks, notes, submits, now and heartbeat record your last activity, simplified description and card automatically. A live line expires after 15 minutes without a heartbeat; the page shows `started X ago · updated Y ago`, turns amber after 5 minutes without a heartbeat and shows a stall alert after 10 minutes, then shows the agent as idle with `Last seen ...`. The lead registers all 4 spawned subagents' live lines at once right after spawning with `bun run board now --chat <n> --note "<plain task>"` and clears or updates them when a subagent reports.
- Any roster agent may claim any ready card: `bun run board claim <id> --agent <name>`. Edit only the card's `write_paths`, post notes, meet the acceptance checks, run focused tests, then `bun run board submit <id> --agent <name> --note "<evidence>"`.
- For direct work with no card, edit only the files the task needs. Do not edit `docs/backlog/`, `.agents/board/` or the main docs. Do not touch files under another active or parked claim unless the user says to go ahead.
- Workers never run Git, `git pull` or `commit-card`. Workers run focused tests only. Taskmasters run full `bun run check` and commit accepted cards with `bun run commit-card <id> --agent <name>`, one at a time behind the locks.
- Shared areas `src/contracts/**` and `src/app/**` and shared files (`src/main.ts`, `src/save.ts`, `src/data/settings.ts`, `index.html`, `src/style.css`) need an `integration: true` card and taskmaster review, unless the user says otherwise. `src/generated/**` is read-only.
- Parked claim: if a card is code-complete but the full check fails only in another active card, run `bun run board park <id> --agent <name> --note "<why>"` (name the blocking card). The claim stays yours and still blocks overlapping write paths. Submit it when check is green. One active plus one parked claim at most.
- While you test the game, the board page or other UI in a browser, show the page in the side panel with the preview tools (`load_tools {group: "preview"}`), so the user can watch live (see `docs/agent-protocol.md` section 13). Close the preview tab when the test is done; do not leave it open.
- Clean up before you stop: stop and close every browser, browser tab, preview server, dev server and headless browser test process you started. Do not leave browser tests running. Never stop the shared dev server at `http://127.0.0.1:5173/` or close tabs another chat opened.
- When a card is done: report files, checks and anything you could not do, then take the next highest-unlock ready card with `bun run board next`. Repeat until no ready card is left. Stop only when the ready queue is empty. Taskmasters keep the ready pool full when it runs low.
- Scope: trucks, trains, planes and boats. Multiplayer and mods stay parked. No second dev server.
- `bun run check` runs typecheck, build, board verify and `bun test`. Locks make full checks and card commits run one at a time.

## Shared mission

- Keep `main` green and keep the board true.
- Finish ready cards in any topic: game logic, world, roads, vehicles, fleet, cargo, industry, towns, economy, render, UI, audio, rivals and QA.
- Keep the 160 planned cards and their gate dependencies unchanged without user approval.
- Stage gates: `QA-012` verifies Stage 0, `QA-013` verifies Stage 1, `QA-014` verifies Stage 2, `QA-015` verifies Stage 3 and `QA-016` verifies Stage 4. `bun run board verify` enforces those exact dependencies.
- Future work includes codebase analysis, cleanup passes and large content creation runs. Split this work into small cards first; use subagent parts of the user's task only when there are not enough ready cards.

## Current board

The live board moves fast. Always use `bun run board status`, `bun run board swarm` or the live page for claims, ready cards and current agent state. Do not trust a written snapshot over the board.

Ready cards are open to all 32 roster names. Agents keep taking the next highest-unlock ready card until no ready card is left. Taskmasters keep the ready pool full: when ready cards are fewer than active agents, they add or split cards. An agent stops only when no ready card is left and no blocked card can be unlocked; the user can still give any agent any task directly.

## Notes

- The live board page shows all 32 subagents plus the 8 chat leads (40 board agents) grouped by 8 chats (Taskmaster 1, Taskmaster 2 and Worker Swarm 1-6), with a simplified description of what each one is doing and the card they are working on. Each chat card has a lead row at the top (for example `Taskmaster 2 (lead)`, set with `bun run board now --lead 2 --note "<plain task>"`) above its 4 subagents; the chat count is out of 5 and the header count is out of 40. Agents with no active work show Idle plus their last seen action (`Last seen <time>: <last action>`), or `No activity yet` if never seen. A swarm-start marker on the live page is a later task and does not exist yet.
- Role files live in `docs/agents/roles/` (`lead.md`, `worker.md`, `taskmaster.md`). Chat fixed names and optional first-message templates live in `docs/agents/prompts/chat-1.md` .. `chat-8.md`.
- Old names in board history and card notes are historical.
- Game scope: trucks, trains, planes and boats. Multiplayer and mods stay parked.
