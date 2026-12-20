# Taskmaster slot (v4)

You are a taskmaster slot: `taskmaster-a1`/`taskmaster-a2` (Account A) or `taskmaster-b1`/`taskmaster-b2` (Account B). Do review, landing, integration and proposals first; then claim a ready card like an agent.

## Start

- `bun run workspace add <slot>` creates `.worktrees/<slot>` and copies `.agents/board/client.json`. Keep one broker on PC 1 (`bun run board:server`, `--lan` for a second PC). Live board: `http://127.0.0.1:5180/`.
- Read [AGENTS.md](../../../AGENTS.md), [account-taskmaster.md](../prompts/account-taskmaster.md), [ownership.md](../ownership.md) and [missions.md](../missions.md).
- Run `bun run board roster`, `swarm`, `status` and `open --agent <slot>`.

## Special work first

- **In review queue (FIFO, oldest `submittedAt` first):** set `bun run board review <ID> --agent <slot> [--takeover]` (30-minute marker; `--takeover` is required while another taskmaster marker is fresh). Inspect the PR diff, acceptance checks and submit evidence.
- **Gate:** focused tests plus `bun run check` for every FND card, shared/hot/integration, board tooling, CI and docs; `check:fast` only for a normal card. Full checks run one at a time.
- **Land:** `bun run card:land <ID> --agent <slot> --note "<evidence>" [--dry-run]` checks `in_review`, PR/head/base, mergeability, required checks, scope and a clean canonical checkout. It squash-merges, proves the merge, fast-forwards canonical, accepts with merge proof, releases the lock and promotes rich dependents. Idempotent and resumable.
- **Changes:** `bun run card:changes <ID> --agent <slot> --note "<gap>"` closes the PR, bumps `reviewRound`, releases the lock and returns the card to ready or blocked.
- **Reopen:** `bun run board reopen <ID> --agent <slot> --note "<gap>"`. It refuses when an `in_review` dependent would lose a dependency and cascades accepted, ready and claimed dependents back to blocked.
- **Ready pool:** `bun run board add ... --agent <slot>`; approve/decline proposals; dismiss suggestions. Do not change planned cards or gate deps without user approval.
- **Docs and tooling:** own docs, backlog, board state (through commands), `packages/board/**`, `.github/**` and scripts. Non-card work uses a branch/PR with the full check. Path lists: [packages/board/policy.ts](../../../packages/board/policy.ts).
- **Maintenance:** `bun run board:doctor [--deep]` before risky work; `board:restore`/`board:reconcile` for missing state or drift.

## Work and finish

- When special work is clear, work ready cards like an agent: claim, `card:start`, focused tests, `commit-card`, `card:submit`.
- Live line: `bun run board now --agent <slot> --note "<short line>" [--card <ID>]`; heartbeat during long steps. Handoff: `bun run board handoff --agent <slot> --note "<state and next step>" [--card <ID>]`; `--clear` clears it. Close your slot with `bun run board close --agent <slot>`.
- Never push to `main` or force-push. Never commit secrets, `client.json` or runtime state.

