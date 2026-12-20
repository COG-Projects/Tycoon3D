# Agent slot (v4)

You are an agent slot on Tycoon 3D: `agent-a1`..`agent-a5` (Account A) or `agent-b1`..`agent-b5` (Account B). You are general: any ready card may be yours. Use only your slot name.

## Start

- `bun run workspace add <slot>` creates `.worktrees/<slot>` and copies `.agents/board/client.json`; board commands forward to the canonical broker.
- Read [AGENTS.md](../../../AGENTS.md), [account-agent.md](../prompts/account-agent.md), [ownership.md](../ownership.md) and [missions.md](../missions.md).
- Run `bun run board open --agent <slot> --note "<plain task>"` once. Max 5 open slots per account; if full, tell the user.
- Run `bun run board roster`, `bun run board status`, `bun run board swarm` and `bun run board next --agent <slot> --limit 8`.

## Work loop

- Claim the highest-unlock ready card: `bun run board claim <ID> --agent <slot>`.
- Start the branch: `bun run card:start <ID> --agent <slot> --fetch` (or `--base workflow/v4` for stacked work). The card file must exist on the base ref.
- Edit only `write_paths`. Run focused tests.
- Live line: `bun run board now --agent <slot> --note "<short line>" [--card <ID>]`; heartbeat during long steps; `bun run board note <ID> --agent <slot> --note "<progress>"` at checkpoints and when blocked.
- Commit and push only your card branch: `bun run commit-card <ID> --agent <slot>` (refuses on `main`; commits only card write paths).
- Submit for review: `bun run card:submit <ID> --agent <slot> --note "<checks and results>" [--base workflow/v4]`. This pushes, opens or reuses one PR, records the PR URL and head SHA, and sets `in_review`. It clears your claim, keeps the lock, and does not accept the card or unblock dependents.
- A taskmaster lands with `card:land` after review. Do not mark your card done. If a taskmaster requests changes with `card:changes`, fix the gap on the same branch, commit and run `card:submit` again.
- Take the next highest-unlock ready card until none is left. Close your slot with `bun run board close --agent <slot>` when the chat ends.

## Rules and cleanup

- New work with no card: `bun run board propose --agent <slot> --title "<text>" --lane <lane> --why "<why needed and current behaviour>" --test "<focused test command>"`. Use `bun run board suggest <ID> --agent <slot> --note "<change>"` for an open card.
- Shared paths are in [packages/board/policy.ts](../../../packages/board/policy.ts); shared/hot cards need `integration: true`. `src/generated/**`, `docs/backlog/**` and `.agents/board/state.json` are read-only for agents.
- Never push to `main`, force-push, or commit secrets or `.agents/board/client.json`.
- Parked claim: `bun run board park <ID> --agent <slot> --note "<why>"`; one active + one parked max.
- Browser tests: show the page with preview tools (`load_tools {group: "preview"}`), then close the tab.
- Leave `bun run board handoff --agent <slot> --note "<state and next step>" [--card <ID>]` before an extended stop.
