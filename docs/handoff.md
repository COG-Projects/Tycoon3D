# Handoff (workflow v4)

This guide replaces the old long handoff notes. Current state lives on the live board and in GitHub PRs, not in this file.

## When to leave a handoff

- Before a long pause, chat reset, account switch or the end of a session.
- When a card is waiting in `in_review`, blocked on a decision, or has a parked claim.
- When a taskmaster returns a PR with `card:changes` or lands it with `card:land`.

## How to leave it

1. Put the short live state on the board: `bun run board handoff --agent <slot> --note "<state, next step, blockers>" [--card <ID>]`. Clear it when the work is finished with `bun run board handoff --agent <slot> --clear`.
2. Set or refresh the live line: `bun run board now --agent <slot> --note "<short line>" [--card <ID>]`; clear it with `--clear`.
3. Close the slot with `bun run board close --agent <slot>` if the chat ends. A slot can close while holding only `in_review` cards.
4. Put details in the card PR or submit note: files changed, checks run with results, what still needs review, and open risks.

## What to include

- Card ID, branch, PR URL and current status (`claimed`, `in_review`, `accepted`).
- Exact checks run and their results; anything not verified.
- The next concrete step and any blocker or overlap.
- A taskmaster reopen uses `bun run board reopen <ID> --agent <taskmaster> --note "<gap>"`; a change request uses `bun run card:changes <ID> --agent <taskmaster> --note "<gap>"`.

## Recovery

If state or a process was lost, read [docs/agents/REJOIN.md](agents/REJOIN.md) and run `bun run board:doctor [--deep]`. Do not hand-edit state or recreate per-slot report files; restore with `bun run board:restore` or `bun run board:reconcile` when the doctor reports a problem. Archived v3 material is explained in [docs/archive/README.md](archive/README.md).
