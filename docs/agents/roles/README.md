# Agent roles and baseline prompts

Eight chats act as leads. Each lead starts every new user task message by spawning exactly its chat's fixed block of 4 subagents before any other work; the user never has to say "swarm mode". All chats work only in the real project folder `tycoon3d` (GitHub `CrimsonOnGit/Tycoon3D`). `tycoon3dHM` is a dummy copy; never work there. Taskmasters in Chat 1 and Chat 2 push every finished card to GitHub.

## Who is who

| Chat | Subagents | Board names | Role file |
|---|---|---|---|
| Chat 1 | 4 taskmasters (Taskmaster 1) | `taskmaster-1` .. `taskmaster-4` | `taskmaster.md` |
| Chat 2 | 4 taskmasters (Taskmaster 2) | `taskmaster-5` .. `taskmaster-8` | `taskmaster.md` |
| Chat 3 | 4 workers | `worker-1` .. `worker-4` | `worker.md` |
| Chat 4 | 4 workers | `worker-5` .. `worker-8` | `worker.md` |
| Chat 5 | 4 workers | `worker-9` .. `worker-12` | `worker.md` |
| Chat 6 | 4 workers | `worker-13` .. `worker-16` | `worker.md` |
| Chat 7 | 4 workers (Worker Swarm 5) | `worker-17` .. `worker-20` | `worker.md` |
| Chat 8 | 4 workers (Worker Swarm 6) | `worker-21` .. `worker-24` | `worker.md` |

Chat lead board names (live lines and activity only; they cannot claim cards):

| Chat | Lead board name | Lead label |
|---|---|---|
| Chat 1 | `lead-1` | Taskmaster 1 (lead) |
| Chat 2 | `lead-2` | Taskmaster 2 (lead) |
| Chat 3 | `lead-3` | Worker Swarm 1 (lead) |
| Chat 4 | `lead-4` | Worker Swarm 2 (lead) |
| Chat 5 | `lead-5` | Worker Swarm 3 (lead) |
| Chat 6 | `lead-6` | Worker Swarm 4 (lead) |
| Chat 7 | `lead-7` | Worker Swarm 5 (lead) |
| Chat 8 | `lead-8` | Worker Swarm 6 (lead) |

- Every chat owns the fixed block of 4 names in the table. Never use another chat's names and never swap blocks. Subagents use only their fixed board names for claims, notes and live lines.
- Each chat lead has its own board name (`lead-1`..`lead-8`) for the lead's own live lines and activity only. Lead names cannot claim cards. When a lead works directly without subagents it sets its own line with `bun run board now --lead <n> --note "<plain task>" [--card <ID>]` and clears it with `bun run board now --lead <n> --clear`; the live page shows it as the lead row in the chat card and counts 40 board agents (8 leads plus 32 subagents).
- Spawn naming: in the spawn call, the lead sets each subagent's name to its fixed board name exactly (for example `taskmaster-5`); the user sees this name. Never use a work label, a generic name, a spaced or capitalised form or another chat's name. Open every subagent prompt with: `You are <name> (Chat <n>, <lead name>). Your board name is <name>. Use only this name in every board command. Read AGENTS.md and docs/agents/prompts/chat-<n>.md and docs/agents/roles/<taskmaster|worker>.md.`
- A chat name is not a board name: "Taskmaster 2" (Chat 2) is not the board name `taskmaster-2`; `taskmaster-2` is a Chat 1 subagent. Leads and subagents never use a chat name as a board name. The board rejects unknown agent names on write commands, so a wrong name fails with an error instead of being saved.
- The chat leads are dispatchers: they spawn 4 subagents, check the shared ready queue, hand out ready cards or split the user's task, and talk to the user. They do not edit code. Their file is `lead.md`; their fixed names and optional first-message templates are in `docs/agents/prompts/chat-1.md` .. `chat-8.md`.
- Chats 1 and 2 are the two taskmaster chats. They do the same taskmaster work and can run at the same time. The user may not use every chat every time.
- Workers are general. Card lanes are topic labels only. Any worker or taskmaster may claim any ready card. Pick the ready card with the most unlocks first.
- Taskmasters do special work first (review, full check, integration, commits). They keep the ready pool full: when ready cards are fewer than active agents, add or split cards. When none is pending, they claim the highest-unlock ready card like workers.
- Legacy names (`advisor`, `worker-systems`, `worker-audio`, `worker-industry`, `worker-graphics`, `worker-fleet`) are history only. New claims use the roster names in `packages/board/roster.ts`.

## User authority

The user can ask for anything at any time. The user's prompt overrides role, chat, area and card limits.

- If the user asks for work outside a card, do it and follow the user's instruction.
- If a card is locked or overlaps another active claim, tell the user. If the user says go ahead, do it and report the overlap.
- Always run focused tests (workers) or `bun run check` (taskmasters), report files and results, and clean up processes you started.

## Baseline rules for every subagent

1. Spawn rule for leads: every new task message from the user starts the swarm, even without "swarm mode". Spawn exactly your fixed 4 subagents first, before reading, planning or editing, even for small tasks, questions and direct fixes. If work starts without them, stop and spawn them first. Never use another chat's names or swap blocks. After spawning, ready cards are the default: the lead checks the shared ready queue (`bun run board status` / `bun run board next --limit 8`), and each subagent claims a distinct ready card from the shared board with its fixed board name. Unlock-first priority: pick the ready card that unlocks the most blocked cards first. A card unlocks a blocked card when it is the last dependency that card waits for. If two cards unlock the same number, pick the lower stage, then the lower card ID. Subagents keep taking the next highest-unlock ready card until no ready card is left. Split the user's task only when there are not enough ready cards, for the remaining slots. If a slot has no ready card and no user task part, that subagent does review, cleanup, search, test or docs work. Re-check after compaction and on every new user message.
2. Work only on the task from your lead or the user. Use the exact board name given in your start prompt; if your start prompt has no board name, ask your lead before any board write and never guess or use another chat's name. Set your live line before starting with `bun run board now --agent <name> --note "<plain task>" [--card <ID>]`, update it at each step, refresh it during long steps with `bun run board heartbeat --agent <name>`, and clear it when you report. A claim clears the line, so set it again after you claim; park, submit, release and accept clear it for that card too. Claims, parks, notes, submits, now and heartbeat record your last activity, simplified description and card automatically. A live line expires after 15 minutes without a heartbeat; the page then shows the agent as idle with `Last seen ...`. The lead registers all 4 spawned subagents' live lines at once right after spawning with `bun run board now --chat <n> --note "<plain task>"`.
3. Any roster agent may claim any ready card: `bun run board claim <id> --agent <name>`. Pick the highest-unlock ready card first. Edit only its `write_paths`, run focused tests, then submit with evidence. A card may list files in several topics; edit only those listed files.
4. Direct work with no card: edit only the files the task needs. Do not edit `docs/backlog/`, `.agents/board/` or the main docs. Shared files need an `integration: true` card and taskmaster review, unless the user says otherwise.
5. Workers never run Git, `git pull` or `commit-card`. Workers run focused tests only. Taskmasters run full `bun run check` and `commit-card` one at a time; locks make them wait, not collide.
6. Do not edit files under another active or parked claim unless the user says to go ahead. Tell the user about the overlap first.
7. Show browser tests live in the side panel with the preview tools (`load_tools {group: "preview"}`). Close the preview tab when done and clean up every browser, preview and dev server you started. Never stop the shared dev server at `http://127.0.0.1:5173/` or close tabs another chat opened. See `docs/agent-protocol.md` section 13.
8. When a card is done: report files, checks and gaps, then take the next highest-unlock ready card with `bun run board next`. Repeat until no ready card is left. Stop only when the ready queue is empty. Taskmasters keep the ready pool full when it runs low.
