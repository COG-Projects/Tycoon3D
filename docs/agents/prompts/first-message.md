# First message / chat setup checklist

The user does not need a special phrase. Paste this as the first message of a new chat, with the slot name filled in:

**Agent slot:**
> You are `agent-a1` (or `agent-b1` ...). Read `AGENTS.md` and follow `docs/agents/prompts/account-agent.md`. Open your slot, take the highest-unlock ready card, work it on its card branch, submit the PR, then continue with the next ready card.

**Taskmaster slot:**
> You are `taskmaster-a1` (or `taskmaster-a2`, `taskmaster-b1`, `taskmaster-b2`). Read `AGENTS.md` and follow `docs/agents/prompts/account-taskmaster.md`. Clear the taskmaster queue and card PRs first, keep the ready pool full, then take ready cards.

## Start checklist

- [ ] Canonical checkout is on `main`, clean for my files, and `bun run check:fast` passes (full check on `main` before a release push).
- [ ] `gh auth status` is OK; `bun run board:server` is running once in the canonical checkout; `http://127.0.0.1:5180/` shows the live board.
- [ ] My slot is open: `bun run board open --agent <slot>`. Account has <= 5 open slots.
- [ ] I work in my worktree (`bun run workspace add <slot>`) or the canonical checkout; `bun run board status` reaches the broker.
- [ ] My live line is set and my work report `docs/agents/work/<slot>.md` exists.
- [ ] I know the current ready queue (`bun run board next --agent <slot>`) and PR queue (`gh pr list --base main`).

## End checklist

- [ ] Claim finished or released; card PR merged or handed off; parked claims named in the report.
- [ ] `bun run board close --agent <slot>`.
- [ ] `docs/agents/work/<slot>.md` updated with done, next step, blockers and branch/PR links.
- [ ] My processes stopped; shared dev server `http://127.0.0.1:5173/` left running.
