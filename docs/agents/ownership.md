# Ownership (workflow v4)

## Project and GitHub

- Project `tycoon3d`, public repo `CrimsonOnGit/Tycoon3D`, default branch `main`. Work only in the canonical checkout or its git worktrees.
- Each chat pushes only its card branch `card/<ID>-<slot>`. Protected branches take PRs only. A card is complete only after merge and acceptance with merge proof.

## Roster and accounts

2 accounts x 7 slots (2 taskmasters + 5 agents), max 5 open chats per account:

| Account | Taskmasters | Agents |
|---|---|---|
| Account A | `taskmaster-a1`, `taskmaster-a2` | `agent-a1` .. `agent-a5` |
| Account B | `taskmaster-b1`, `taskmaster-b2` | `agent-b1` .. `agent-b5` |

- One chat = one main agent = one slot. Read-only auditing subagents are allowed; no file edits, board commands or state changes. More accounts are added in `packages/board/roster.ts` only.
- Open your slot before work (`bun run board open --agent <slot>`); max 5 open per account. If full, tell the user which chat to close.
- Old lead, worker, chat and advisor names are history only. `--lead` and `--chat` are removed.
- Agents are general: lanes are topic labels only; any current slot may claim any ready card, highest unlock first (ties: lower stage, lower ID).
- Taskmasters do review, landing, integration, split work and proposals first; then claim ready cards like agents.
- Submit enters `in_review`; only a taskmaster `card:land` accepts a card after merge proof. Taskmasters use `card:changes` for gaps, audit accepted work and reopen real gaps with `board reopen`.

## User authority

The user's prompt overrides all limits. If the user asks for work outside a card or write path, do it, say which card normally covers it, and report. If a card is locked or overlaps another claim, tell the user; if the user says go ahead, report the overlap. Run focused tests (agents) or the taskmaster gate (taskmasters) and report files and results.

## Ownership and areas

- Card `write_paths` are exact; edit only those files for that card.
- Shared files, areas, hot files, integration queue files and tooling/doc paths are defined once in [packages/board/policy.ts](../../packages/board/policy.ts).
- Cards touching a shared file or area, a hot file, or overlapping another non-integration card must set `integration: true`.
- Only one active claim may hold a file at a time. A submitted card keeps its lock through `in_review` until landed or returned.
- Taskmasters own `docs/backlog/**`, board state through commands, `docs/agents/**`, `AGENTS.md`, main docs, `packages/board/**`, `.github/**` and reusable scripts. Agents do not edit them unless the user says so.
- `src/generated/**` is read-only. `docs/backlog/**` and `.agents/board/state.json` are read-only for agents; use board commands.

## Live presence and rules

- Live line: `bun run board now --agent <slot> --note "<short line>" [--card <ID>]` (80 chars, 15-min lease). `bun run board heartbeat --agent <slot>` refreshes it; `--clear` clears it.
- Open slot lease is 30 minutes; refresh with `open`, `now` or `heartbeat`. A slot may close while holding only `in_review` cards.
- Handoff: `bun run board handoff --agent <slot> --note "<one line>" [--card <ID>]`; `--clear` removes it. Do not create per-slot report files in the repo.
- Parked claim: `bun run board park <ID> --agent <slot> --note "<why>"`; one active + one parked max.
- Read `AGENTS.md`, your prompt and role, `docs/agents/missions.md` and `docs/GIT_WORKFLOW.md`; run `bun run board roster`, `status` and `swarm`.
- Agents run focused tests only. Taskmasters run focused tests plus `bun run check` for every FND card, integration/shared/hot work, board tooling, CI and docs; `check:fast` is for a normal card. Full checks run one at a time.
- Report, then take the next highest-unlock ready card. Stop only when ready is empty and no blocked card can be unlocked. Taskmasters keep the ready pool full.
- Browser tests: show the page with preview tools (`load_tools {group: "preview"}`), then close the tab. Never stop the shared dev server `http://127.0.0.1:5173/`.
