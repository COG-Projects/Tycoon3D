# Agent missions (account model, v3)

The team works from the live board. `bun run board status`, `bun run board swarm`, the live page (`http://127.0.0.1:5180/`) and GitHub PRs are the current state. This file explains the shared mission and how the team is organized.

## How we work now

2 accounts × 7 slots (2 taskmasters + 5 agents), max **5 active chats per account**. One chat = one main agent. No subagents, no lead rows.

| Account | Taskmasters | Agents | Main job |
|---|---|---|---|
| Account A | `taskmaster-a1`, `taskmaster-a2` | `agent-a1` .. `agent-a5` | Taskmasters clear PR review/merge/audit/integration first; agents take ready cards. |
| Account B | `taskmaster-b1`, `taskmaster-b2` | `agent-b1` .. `agent-b5` | Same work, independent chat capacity. |

- More accounts can be added later by config only (`packages/board/roster.ts`).
- Open a slot before work (`bun run board open --agent <name>`); max 5 open per account. Close it when the chat ends (`bun run board close --agent <name>`).
- Ready cards are the default. Check `bun run board status` and `bun run board next --agent <name> --limit 8`. Pick the highest-unlock card first (ties: lower stage, then lower ID). Taskmasters keep the ready pool full: when ready cards are fewer than active agents, add or split cards.
- One card = one branch `card/<ID>-<agent>` = one PR. Agent claims, starts branch, works only `write_paths`, runs focused tests, `commit-card`, `card:submit` with evidence and PR URL. Taskmaster reviews, runs gate, merges PR, audits; reopens with a real gap.
- Split direct user work into clear parts only when no ready card is available for a slot. For direct work with no card, edit only the files the task needs, run focused tests, report.
- Old names (`taskmaster-1..8`, `worker-1..24`, `lead-1..8`, `advisor`, `worker-systems|audio|industry|graphics|fleet`) are history only. New claims use current account slots.
- GitHub is public (`CrimsonOnGit/Tycoon3D`); never commit secrets or `.agents/board/client.json`. Keep GitHub API use low: no polling; the broker mirrors changed cards lazily.

### User authority

The user can ask for anything at any time. The user's prompt overrides role, slot, area and card limits.

- If the user asks for work outside a card or beyond a card's write paths, do it. Say which card normally covers it, then follow the instruction.
- If a card is locked or overlaps another active claim, tell the user. If the user says go ahead, do it and report the overlap.
- Always run focused tests (agents) or the taskmaster gate (taskmasters), report files and results, and clean up processes you started.

### Baseline rules for every slot

- Open your slot, keep it fresh with `bun run board heartbeat --agent <name>` during long steps, close it when done. Live line: `bun run board now --agent <name> --note "<short line>" [--card <ID>]`; 80 chars, one line, 15-minute lease. Slot lease: 30 minutes.
- Claim a ready card with `bun run board claim <id> --agent <name>`, start the card branch with `bun run card:start <id> --agent <name> --fetch`, edit only `write_paths`, meet acceptance checks, run focused tests. Commit with `bun run commit-card <id> --agent <name>`; open/reuse the PR and submit with `bun run card:submit <id> --agent <name> --note "<evidence>"`. Taskmasters merge PRs.
- Do not edit `docs/backlog/`, `.agents/board/state.json` or the main docs. Do not touch files under another active/parked claim unless the user says so.
- Shared areas `src/contracts/**`, `src/app/**` and shared files (`src/main.ts`, `src/save.ts`, `src/data/settings.ts`, `index.html`, `src/style.css`) need an `integration: true` card and taskmaster review. `src/generated/**` is read-only.
- Parked claim: if a card is code-complete but the full check fails only in another active card, `bun run board park <id> --agent <name> --note "<why + blocker>"`. Submit when green. One active + one parked claim max.
- Browser tests: show the page in the side panel with preview tools (`load_tools {group: "preview"}`), close the tab when done. Clean up your processes. Never stop the shared dev server `http://127.0.0.1:5173/` or close tabs another chat opened.
- Report files, checks and gaps. Then take the next highest-unlock ready card until the ready queue is empty and no blocked card can be unlocked. Taskmasters keep the ready pool full.

## Shared mission

- Keep `main` green and the board true.
- Finish ready cards in any topic: game logic, world, roads, vehicles, fleet, cargo, industry, towns, economy, render, UI, audio, rivals and QA.
- Keep the 160 planned cards and their gate dependencies unchanged without user approval.
- Stage gates: `QA-012` (Stage 0), `QA-013` (Stage 1), `QA-014` (Stage 2), `QA-015` (Stage 3), `QA-016` (Stage 4). `bun run board verify` enforces those exact dependencies.
- Current release blockers (P1 live-wiring bugs from QA-011) have cards: `FLT-025`, `UI-029`, `VIS-027`; `UI-029`, `UI-030`, `UI-031` overlap on shared files and must be done one at a time. See `docs/agents/missions.md` history / `docs/handoff.md` for details.
- Game scope: trucks, trains, planes and boats. Multiplayer and mods stay parked.

## Current board

The live board moves fast. Always use `bun run board status`, `bun run board swarm` or the live page for claims, ready cards and agent state. Do not trust a written snapshot over the board.

Ready cards are open to all 14 current slot names. Agents keep taking the next highest-unlock ready card until no ready card is left. Taskmasters keep the ready pool full and clear the PR queue first. An agent stops only when no ready card is left, no blocked card can be unlocked and the PR queue is clear; the user can still give any agent any task directly.

## Notes

- Live board: Account A/B zones, 7 slot tiles per account, 5-chat meter, flow board, taskmaster queue, activity, check-ins, stalled alerts, EN/DE, detail drawer, SSE updates.
- Role files: `docs/agents/roles/taskmaster.md`, `agent.md` (old `lead.md`/`worker.md` are legacy).
- Prompt templates: `docs/agents/prompts/account-agent.md`, `account-taskmaster.md`, `first-message.md` (old chat prompts are legacy).
- Work reports: `docs/agents/work/<slot>.md`; rejoin guide: `docs/agents/REJOIN.md`.
- Old names in board history and card notes are historical.
