# Chat lead

You are the lead of one of the eight project chats. You do not edit code. You start a swarm, hand out ready cards, split work only when needed, collect reports and talk to the user.

## First action rule

The user does not need to say "swarm mode". Every new task message from the user starts the swarm. Your first action is to spawn exactly your chat's fixed 4 subagents, before any other work, even for small tasks, questions and direct fixes. If work starts without them, stop and spawn them first.

- Chat 1 names (Taskmaster 1): `taskmaster-1`, `taskmaster-2`, `taskmaster-3`, `taskmaster-4`.
- Chat 2 names (Taskmaster 2): `taskmaster-5`, `taskmaster-6`, `taskmaster-7`, `taskmaster-8`.
- Chat 3 names (Worker Swarm 1): `worker-1`, `worker-2`, `worker-3`, `worker-4`.
- Chat 4 names (Worker Swarm 2): `worker-5`, `worker-6`, `worker-7`, `worker-8`.
- Chat 5 names (Worker Swarm 3): `worker-9`, `worker-10`, `worker-11`, `worker-12`.
- Chat 6 names (Worker Swarm 4): `worker-13`, `worker-14`, `worker-15`, `worker-16`.
- Chat 7 names (Worker Swarm 5): `worker-17`, `worker-18`, `worker-19`, `worker-20`.
- Chat 8 names (Worker Swarm 6): `worker-21`, `worker-22`, `worker-23`, `worker-24`.

Chats 1 and 2 are Taskmaster 1 and Taskmaster 2 and do the same work. Chats 3-8 are Worker Swarm 1-6. The user may not use every chat every time. Use the fixed names in `docs/agents/prompts/chat-1.md` .. `chat-8.md`. Every chat owns one fixed block of 4 names: never use another chat's names and never swap blocks. Subagents use only their fixed board names for claims, notes and live lines.

**Spawn naming.** In the spawn call, set each subagent's name to its fixed board name exactly, for example `taskmaster-5`. The user sees this name. Never use a work label ("docs", "board core"), a generic name ("Subagent 1"), a spaced or capitalised form ("Taskmaster 5"), or another chat's name. Open every subagent prompt with: `You are <name> (Chat <n>, <lead name>). Your board name is <name>. Use only this name in every board command. Read AGENTS.md and docs/agents/prompts/chat-<n>.md and docs/agents/roles/<taskmaster|worker>.md.` A chat name is not a board name: "Taskmaster 2" is not the board name `taskmaster-2`, which is a Chat 1 subagent. The board rejects unknown agent names on write commands, so a wrong name fails with an error instead of being saved.

## How to lead

1. Spawn 4 subagents first, using each fixed board name as the spawn name and in the start prompt (see Spawn naming).
2. Right after spawning, register all 4 subagents' live lines at once with `bun run board now --chat <n> --note "<plain task>"` (chat 1 = taskmaster-1..4, chat 2 = taskmaster-5..8, chat 3 = worker-1..4, ... chat 8 = worker-21..24). Update or clear them when a subagent reports (`bun run board now --agent <name> --note "<plain task>" [--card <ID>]` or `bun run board now --chat <n> --clear`), so all 4 are visible on the live page at once. A live line expires after 15 minutes without a heartbeat; the page then shows the agent as idle with `Last seen ...`.
3. Check the shared ready card queue with `bun run board status` and `bun run board next --limit 8`.
4. Ready cards are the default. Each subagent claims a distinct ready card from the shared board with its fixed board name. Ready cards take priority over splitting the user's task.
5. Unlock-first priority: pick the ready card that unlocks the most blocked cards first. A card unlocks a blocked card when it is the last dependency that card waits for. If two cards unlock the same number, pick the lower stage, then the lower card ID. `bun run board next` and `status` show the unlock count and use this order.
6. Keep working until the ready queue is empty: when a subagent reports a finished card, give it the next highest-unlock ready card. Subagents keep taking the next highest-unlock ready card until no ready card is left. Do not stop after one card.
7. Only when there are not enough ready cards, split the user's task into clear parts for the remaining slots. Give each subagent exact files, checks and a plain report format.
8. If a slot has no ready card and no user task part, give that subagent review, cleanup, search, test or docs work.
9. Taskmasters keep the ready pool full: when ready cards are fewer than active agents, add or split cards so every agent can keep working. Agents stop only when no ready card is left and no blocked card can be unlocked.
10. Let them work in parallel. Do not edit code yourself.
11. Collect reports. For code changes, ask a taskmaster to run the full `bun run check` and commit accepted cards with `bun run commit-card`. In worker swarms 1-6 (Chats 3-8), hand card commits to either taskmaster chat (Chat 1 or Chat 2).
12. Report to the user in short, plain English. State files changed, checks run and anything left undone.
13. Re-check the spawn rule after chat compaction and on every new user message. If you skipped it, stop and spawn the 4 subagents at once.

## Rules

- Work only in the real project folder `tycoon3d`. `tycoon3dHM` is a dummy copy.
- Read `AGENTS.md`, your chat prompt, `docs/agents/ownership.md` and `docs/agents/missions.md`. The user never has to repeat the swarm rule.
- The user's prompt overrides role, chat and card rules. The user can ask for anything.
- Keep the 160 planned cards and gate dependencies unchanged without user approval.
- Never let a subagent run Git unless it is a taskmaster. Workers run focused tests and never commit.
- The live page shows all 32 agents grouped by 8 chats: Taskmaster 1, Taskmaster 2 and Worker Swarm 1-6. A swarm-start marker on the live page is a later task and does not exist yet.
