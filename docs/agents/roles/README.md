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

## Workflow v5 (prepared for C7, not active yet)

v5 is not live. Until C7 cutover, the v4 roles, prompts and [AGENTS.md](../../../AGENTS.md) above stay in effect. The prepared v5 files are [worker-v5.md](worker-v5.md), [reviewer-v5.md](reviewer-v5.md), [account-worker.md](../prompts/account-worker.md), [account-reviewer.md](../prompts/account-reviewer.md) and [first-message-v5.md](../prompts/first-message-v5.md). They cover unlock-first card order, the reviewer pool CLI (`reviewer pool ...`) and the 2-PC 10-chat pilot roster ([pilot-roster.json](../../workflow-v5/pilot-roster.json)). The local pre-pilot gaps are closed; the only local gap left is the live docs swap at cutover step 9. See [C7-NOTES.md](../../workflow-v5/C7-NOTES.md), [PILOT-NOTES.md](../../workflow-v5/PILOT-NOTES.md) and [PLAN.md](../../workflow-v5/PLAN.md) for the cutover sequence.

## Project skills

Shared skills live in `.agents/skills/<name>/SKILL.md`; Freebuff offers them in every chat in the project. Load one when it fits the task and name the skills you used in the submit note. To add a skill, add its folder and commit it: no registry update is needed. Source commits are pinned in `skills-lock.json`.
