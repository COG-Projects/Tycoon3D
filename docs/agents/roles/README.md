# Agent roles (workflow v4)

The project runs **2 accounts**, each with **7 slots** (2 taskmasters + 5 agents) and at most **5 active chats per account**. One chat = one main agent = one slot. You may spawn read-only auditing subagents; they must not edit files, run board commands or change state. More accounts are added in `packages/board/roster.ts` only.

| Account | Taskmaster slots | Agent slots | Max open | Role files |
|---|---|---|---|---|
| Account A | `taskmaster-a1`, `taskmaster-a2` | `agent-a1` .. `agent-a5` | 5 | `taskmaster.md`, `agent.md` |
| Account B | `taskmaster-b1`, `taskmaster-b2` | `agent-b1` .. `agent-b5` | 5 | `taskmaster.md`, `agent.md` |

- Use exactly one current slot name in every board command (`--agent <slot>`). Old names are history only.
- Open your slot (`bun run board open --agent <slot>`) before work. The broker refuses a sixth open slot in one account.
- Prompts: [account-agent.md](../prompts/account-agent.md), [account-taskmaster.md](../prompts/account-taskmaster.md), [first-message.md](../prompts/first-message.md).
- Read the full rules in [AGENTS.md](../../../AGENTS.md) and [docs/agent-protocol.md](../../agent-protocol.md). Ownership: [ownership.md](../ownership.md). Missions: [missions.md](../missions.md). Rejoin: [REJOIN.md](../REJOIN.md). Shared paths: [packages/board/policy.ts](../../../packages/board/policy.ts).
- Archived v3 roles and prompts are explained in [docs/archive/README.md](../../archive/README.md).

## Baseline

1. Work in the project checkout or your worktree `.worktrees/<slot>`. Board commands forward through `.agents/board/client.json` to the canonical broker.
2. Read the rulebook, your role, ownership, missions and [GIT_WORKFLOW.md](../../GIT_WORKFLOW.md). Run `bun run board roster`, `status` and `swarm`.
3. Open your slot, keep a short live line, heartbeat during long steps, and leave a handoff with `bun run board handoff`. Close the slot when the chat ends.
4. Claim the highest-unlock ready card, start the branch, edit only `write_paths`, run focused tests, commit with `commit-card`, and submit for review with `card:submit`. Taskmasters land with `card:land` or return with `card:changes`.
5. One card = one branch = one PR. Never push to `main`, force-push or commit secrets. Do not edit `docs/backlog/**`, `.agents/board/state.json`, `src/generated/**` or main docs unless you are a taskmaster or the user says so.
6. Browser tests: show the page in the side panel with preview tools (`load_tools {group: "preview"}`), then close the tab. Clean up processes you started; never stop the shared dev server `http://127.0.0.1:5173/`.
7. Stop only when the ready queue is empty, no blocked card can be unlocked and the review queue is clear.

## Project skills

Shared skills live in `.agents/skills/<name>/SKILL.md`; Freebuff offers them in every chat in the project. Load one when it fits the task and name the skills you used in the submit note. To add a skill, add its folder and commit it: no registry update is needed. Source commits are pinned in `skills-lock.json`.
