# Missions (workflow v4)

Current state lives on the live board (`bun run board status`, `swarm`, `board:doctor`, http://127.0.0.1:5180/) and GitHub PRs, not in this file.

## Team

2 accounts x 7 slots (2 taskmasters + 5 agents), max 5 open chats per account. One chat = one main agent = one slot. Read-only auditing subagents are allowed; they must not edit files, run board commands or change state.

| Account | Taskmasters | Agents |
|---|---|---|
| Account A | `taskmaster-a1`, `taskmaster-a2` | `agent-a1` .. `agent-a5` |
| Account B | `taskmaster-b1`, `taskmaster-b2` | `agent-b1` .. `agent-b5` |

- Open a slot before work (`bun run board open --agent <slot>`); close it when the chat ends (`bun run board close --agent <slot>`). A slot can close while holding only `in_review` cards.
- Ready cards first: `bun run board next --agent <slot> --limit 8`; claim highest unlock (ties: lower stage, lower ID).
- One card = branch `card/<ID>-<slot>` = PR. Agent claims, edits `write_paths`, runs focused tests, `commit-card`, then `card:submit` with evidence. Submit enters `in_review` and keeps the lock. A taskmaster lands with `card:land` or returns it with `card:changes`. A card is complete only after merge and acceptance with merge proof; rich dependents unlock then.
- Direct user work: edit only the needed files, run focused tests, report. The user's prompt overrides all rules.
- Old lead, worker, chat and advisor names are history only. The repo is public; never commit secrets or `.agents/board/client.json`. No GitHub polling.

## Rules

- Live line: `bun run board now --agent <slot> --note "<short line>" [--card <ID>]` (80 chars, 15-min lease); heartbeat during long steps. Handoff: `bun run board handoff --agent <slot> --note "<line>" [--card <ID>]`; `--clear` removes it.
- Never hand-edit `.agents/board/state.json` or `docs/backlog/**`. Never push to `main` or force-push. Do not edit another active or parked claim without the user's go-ahead.
- Shared files, areas, hot files, tooling paths and slow tests are in [packages/board/policy.ts](../../packages/board/policy.ts). Shared/hot cards need `integration: true`. `src/generated/**` is read-only.
- Parked claim: `bun run board park <ID> --agent <slot> --note "<why>"`; one active + one parked max.
- Checks: agents run focused tests; taskmasters run focused tests plus `bun run check` for every FND card, shared/hot/integration, board tooling, CI and docs, or `check:fast` for a normal card. Full checks run one at a time.
- Browser work: show the page with preview tools (`load_tools {group: "preview"}`), close the tab, clean up processes, never stop the shared dev server `http://127.0.0.1:5173/`.
- Report files, checks and gaps; take the next ready card until none is left. Taskmasters keep the ready pool full.

## Shared mission

- Keep protected branches green and the board true.
- Finish ready cards in every lane: game logic, world, roads, vehicles, fleet, cargo, industry, towns, economy, render, UI, audio, rivals and QA.
- Do not change the 160 planned cards or gate dependencies without user approval.
- Scope: trucks, trains, planes and boats. Multiplayer and mods stay parked.
- Keep lifecycle v4 honest: submit for review, land only after merge, record merge proof, keep locks through review.

## Links

[AGENTS.md](../../AGENTS.md), [protocol](../agent-protocol.md), [git workflow](../GIT_WORKFLOW.md), [roles](roles/README.md), [prompts](prompts/first-message.md), [ownership](ownership.md), [REJOIN](REJOIN.md), [policy](../../packages/board/policy.ts), [archive](../archive/README.md).
