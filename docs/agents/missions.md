# Missions (workflow v5)

Current state lives in the coordinator (board status, `worker wait` / `reviewer wait` events and the SQLite database) and GitHub PRs, not in this file.

## Team

2 PCs, 1 Freebuff client per PC, 10 chats: 2 reviewers + 8 workers. PC 1: `taskmaster-a1` (reviewer) + `agent-a1`..`agent-a4` (workers). PC 2: `taskmaster-b1` (reviewer) + `agent-b1`..`agent-b4` (workers). Growth to 5 PCs / 25 chats is config only (`pcs[]` in `docs/workflow-v5/pilot-roster.json`).

- One chat = one main agent = one slot = one token. Read-only auditing subagents are allowed; they must not edit files, call coordinator write routes or change state.
- Use your local `client.json` outside the repo (`protocol: "5.0"`). Never commit or print it. A config, protocol, TLS or heartbeat failure means stop.
- Coordinator: one `serve` process on PC 1. Never start a second coordinator, the v4 broker or local state.

## Shared mission

- Keep `main` green and the coordinator state true. The required check is `CI gate`; merges go through the merge queue.
- Finish ready cards in every lane: game logic, world, roads, vehicles, fleet, cargo, industry, towns, economy, render, UI, audio, rivals and QA.
- Workers: `worker wait`, claim in unlock-first order, edit only the card `write_paths`, run focused tests and `bun run typecheck`, run the pre-submit audit, commit and `worker submit`. A card is complete only when `accepted` with merge proof.
- Reviewers: reviews first. Never claim code cards while an unleased `in_review` card waits. Use `reviewer wait`, `claim`, `packet`, `heartbeat`, `approve`, `request-changes`. When no review waits, do pool work (`reviewer pool ...`) and keep the ready pool healthy.
- Scope: trucks, trains, planes and boats. Multiplayer and mods stay parked. The user can override any rule at any time.

## Rules

- Never hand-edit the coordinator database, card files or runtime state. Never push to `main` or force-push.
- Shared files, areas, hot files, tooling paths, protected gate paths and required checks live in [packages/board/policy.ts](../../packages/board/policy.ts). Cards that touch a shared file or area, a hot file, or overlap another non-integration card need `integration: true`. `src/generated/**` is read-only.
- No card-named test files (`XXXX-000.test.ts`) and no new tests that read `src/**` as text (QA-059 guard). Never run the full suite or `bun run check` locally; CI runs it.
- Handoff state goes in submit/review notes and coordinator events; never write per-slot report files. Load `.agents/skills/<name>/SKILL.md` when it fits and name skills in your note.
- Browser work: show the page with preview tools (`load_tools {group: "preview"}`), close the tab, keep `http://127.0.0.1:5173/` running.

## Links

[AGENTS.md](../../AGENTS.md), [protocol](../agent-protocol.md), [git workflow](../GIT_WORKFLOW.md), [roles](roles/README.md), [prompts](prompts/first-message-v5.md), [ownership](ownership.md), [REJOIN](REJOIN.md), [PLAN](../workflow-v5/PLAN.md), [policy](../../packages/board/policy.ts), [archive](../archive/README.md).
