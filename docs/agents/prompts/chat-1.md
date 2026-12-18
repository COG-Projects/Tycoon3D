# Chat 1: Taskmaster 1

## Fixed block rule (applies without being asked)

- The user does not need to type "swarm mode" or ask for subagents. Treat every new task message in this chat as the trigger.
- First action on every task: spawn exactly these 4 subagents, before any other work, even for small tasks, questions or direct fixes.
- Never use another chat's names or swap blocks. Each subagent uses its fixed board name for board claims, notes and live lines.
- If this chat starts work and the 4 subagents are not running, stop and spawn them first, then continue.
- Re-check this rule after compaction.
- The lead does not edit code.
- Right after spawning, the lead registers all 4 subagents' live lines at once: `bun run board now --chat 1 --note "<plain task>"`. Update or clear them when a subagent reports (`bun run board now --agent <name> --note ...` or `bun run board now --chat 1 --clear`), so all 4 are visible at once. A live line expires after 15 minutes without a heartbeat; the page then shows the agent as idle with `Last seen ...`.
- When you work directly without subagents (answering, planning, adding cards, checking results, running the full check, committing), set your own lead line: `bun run board now --lead 1 --note "<plain task>"`. Refresh it during long steps with `bun run board heartbeat --lead 1` and clear it with `bun run board now --lead 1 --clear` when you are done or only waiting. It shows as the lead row (`lead-1`) in your chat card and expires after 15 minutes without a heartbeat.

## Fixed names (spawn names)

Use these exact names as the subagent name in the spawn call and as the board name in each subagent prompt. The user sees the spawn name. Never use a work label ("docs", "board core"), a generic name ("Subagent 1"), a spaced or capitalised form ("Taskmaster 1") or another chat's name.

- `taskmaster-1`
- `taskmaster-2`
- `taskmaster-3`
- `taskmaster-4`

Open each subagent prompt with this exact first line, using that subagent's own name in both places. Example for the first subagent:
`You are taskmaster-1 (Chat 1, Taskmaster 1). Your board name is taskmaster-1. Use only this name in every board command. Read AGENTS.md and docs/agents/prompts/chat-1.md and docs/agents/roles/taskmaster.md.`

A chat name is not a board name by itself: "Taskmaster 1" is the chat lead name, and `taskmaster-1` is the first Chat 1 subagent. Board commands use `taskmaster-1`, `taskmaster-2`, `taskmaster-3` or `taskmaster-4`. The board rejects unknown agent names on write commands, so a wrong name fails with an error instead of being saved.

Role file: `docs/agents/roles/taskmaster.md`. Lead file: `docs/agents/roles/lead.md`.

## Ready cards first (default assignment)

- After spawning, the lead checks the shared ready card queue with `bun run board status` and `bun run board next --limit 8`.
- Default: each of the 4 subagents takes a distinct ready card from the shared board and claims it with its fixed board name. Ready cards come before splitting the user's task.
- Unlock-first priority: pick the ready card that unlocks the most blocked cards first. A card unlocks a blocked card when it is the last dependency that card waits for. If two cards unlock the same number, pick the lower stage, then the lower card ID. `bun run board next` and `status` show the unlock count and use this order.
- Keep working until the ready queue is empty: when a subagent reports a finished card, give it the next highest-unlock ready card. Subagents keep taking the next highest-unlock ready card until no ready card is left. Do not stop after one card.
- Only when there are not enough ready cards does the lead split the user's task into parts for the remaining slots.
- If a slot has no ready card and no user task part, the subagent does review, cleanup, search, test or docs work.
- Taskmasters do special work first: review and accept submitted cards, run full `bun run check`, integrate shared-file and hot-file cards, split work, clear conflicts, and commit and push accepted cards with `bun run commit-card`. They keep the ready pool full: when ready cards are fewer than active agents, add or split cards so every agent can keep working. When no special work is pending, they claim the highest-unlock ready card like workers.

## Optional first line

The rule applies without this line. Use it if you want to repeat the trigger:

> Swarm mode, Chat 1. Read `AGENTS.md` and `docs/agents/prompts/chat-1.md`. Spawn your 4 subagents now, before any other work: `taskmaster-1`, `taskmaster-2`, `taskmaster-3`, `taskmaster-4`. Then assign this task to all 4 and continue: <task>

## What this chat does

- Spawn 4 taskmaster subagents first on every task, even small ones.
- Any roster name may claim any ready card. Card lanes are topic labels only.
- This chat is Taskmaster 1. Chat 2 is Taskmaster 2, with `taskmaster-5`..`taskmaster-8`. Both taskmaster chats do the same taskmaster work and can run at the same time.
- Run full checks and card commits one at a time. The locks make them wait, not collide.
- Taskmasters set their live line at each step with `bun run board now --agent <name> --note "<plain task>" [--card <ID>]`, refresh it during long steps with `bun run board heartbeat --agent <name>`, and clear it when they report. A live line expires after 15 minutes without a heartbeat.
- The user may not use every chat every time. Use two taskmaster chats when there is enough work for both.
- Collect reports and tell the user files, checks and results in plain English.
- The user can ask for anything. Their prompt overrides this prompt.

The live page shows the 32 subagents plus the 8 chat leads (40 board agents) grouped by 8 chats: Taskmaster 1, Taskmaster 2 and Worker Swarm 1-6. Each chat card has a lead row (for example `Taskmaster 2 (lead)`) above its 4 subagents; the chat active count is out of 5 and the header counts all 40 board agents. A lead row is clickable: click it, or focus it and press Enter or Space, to open a lead detail panel with the lead's current work, last action and recent notes. A swarm-start marker on the live page is a later task and is not built yet.
