# Agent roles (workflow v5)

The project runs workflow **v5**. Pilot setup (user decision, 2026-12-21): **2 PCs, 1 Freebuff client per PC, 10 chats** (2 reviewers + 8 workers). PC 1: `taskmaster-a1` (reviewer) + `agent-a1`..`agent-a4` (workers). PC 2: `taskmaster-b1` (reviewer) + `agent-b1`..`agent-b4` (workers). One chat = one main agent = one slot. Read-only auditing subagents are allowed; they must not edit files, call coordinator write routes or change state. Growth to 5 PCs / 25 chats is config only (roster file `pcs[]`).

| PC | Reviewer slots | Worker slots | Max open chats |
|---|---|---|---|
| PC 1 | `taskmaster-a1` | `agent-a1` .. `agent-a4` | 5 |
| PC 2 | `taskmaster-b1` | `agent-b1` .. `agent-b4` | 5 |

- Use exactly one current slot name in every coordinator command. Old v4 names are history only.
- Check `client.json` (protocol `5.0`) and coordinator health before work. A failed config, protocol, TLS or heartbeat means stop; there is no local fallback.
- Prompts: [account-worker.md](../prompts/account-worker.md), [account-reviewer.md](../prompts/account-reviewer.md), [first-message-v5.md](../prompts/first-message-v5.md).
- Role files: [worker-v5.md](worker-v5.md), [reviewer-v5.md](reviewer-v5.md).
- Read the full rules in [AGENTS.md](../../../AGENTS.md) and [docs/agent-protocol.md](../../agent-protocol.md). Ownership: [ownership.md](../ownership.md). Missions: [missions.md](../missions.md). Rejoin: [REJOIN.md](../REJOIN.md). Shared paths: [packages/board/policy.ts](../../../packages/board/policy.ts).
- Archived v4 roles and prompts: [docs/archive/README.md](../../archive/README.md). Legacy v4 files (`agent.md`, `taskmaster.md`, `account-agent.md`, `account-taskmaster.md`, `first-message.md`) remain for reference until cleanup.

## Baseline

1. Work in the project checkout or your worktree root. Coordinator commands run through your `client.json` to PC 1.
2. Read the rulebook, your role, ownership, missions and [GIT_WORKFLOW.md](../../GIT_WORKFLOW.md). Check coordinator status.
3. Open your slot via heartbeat, keep a short live line, heartbeat during long steps, and leave a handoff. Stop heartbeats when the chat ends.
4. Workers: wait for a card wake, claim into a fresh worktree, heartbeat, run focused tests, commit, submit. Reviewers: take the oldest unleased review, read the packet, approve or request changes; do non-locking pool work when no review waits.
5. One card = one claim = one branch = one PR. Never push to `main`, force-push or commit secrets. Do not edit the coordinator database, card files or protected gate paths.
6. Browser tests: show the page in the side panel with preview tools (`load_tools {group: "preview"}`), then close the tab. Clean up processes you started; never stop the shared dev server `http://127.0.0.1:5173/`.
7. Stop only when the ready queue is empty, no blocked card can be unlocked and the review queue is clear.

## Project skills

Shared skills live in `.agents/skills/<name>/SKILL.md`; Freebuff offers them in every chat in the project. Load one when it fits the task and name the skills you used in the submit or review note. To add a skill, add its folder and commit it: no registry update is needed. Source commits are pinned in `skills-lock.json`.

## Legacy v4 note

Before this swap, v4 roles, prompts and `AGENTS.md` were in effect. The v4 files remain under `docs/agents/` for reference; do not use them for new work. See [docs/workflow-v5/PILOT-NOTES.md](../../workflow-v5/PILOT-NOTES.md) and [docs/workflow-v5/C7-NOTES.md](../../workflow-v5/C7-NOTES.md).