# Rejoin after reset, switch or new account

Use this when a chat resets, you switch accounts or chats, or you start fresh on an existing slot. The full rules are in [AGENTS.md](../../AGENTS.md) and [docs/agent-protocol.md](../agent-protocol.md).

## 1. Check the ground

```bash
git status
git fetch origin main
bun run board roster
bun run board status
bun run board swarm
```

- The project is `tycoon3d`, public repository `CrimsonOnGit/Tycoon3D`.
- In a worktree, `.agents/board/client.json` links it to the broker. `bun run workspace add <slot>` creates `.worktrees/<slot>` and copies it; `bun run workspace add-account a|b` creates all 7 slot worktrees for one account.
- One broker runs from the canonical checkout: `bun run board:server` (add `--lan` for a second PC). Live board: `http://127.0.0.1:5180/`. If `http://127.0.0.1:5181/health` fails, start the broker there; do not write local state instead.
- PC 2: run `bun run workspace join "<join code>" --account b` once, then `bun run board cpu-watch --account b` to report CPU use. Never start a second broker. Use trusted local networks only; never forward ports or commit `client.json`, `lan-token` or `join.json`.
- Before risky changes or after a failure, run `bun run board:doctor [--deep]`. Missing state needs `bun run board:restore` or `bun run board:reconcile`; state is never auto-initialized.

## 2. Find your trail

1. `bun run board swarm --json`: your slot status, live line, card and last activity.
2. `bun run board status` and `bun run board next --agent <slot> --limit 8`.
3. `gh pr list --base main` (or the workflow base) and `git branch --list 'card/*<slot>*'` for open PRs and branches.
4. Your last message to the user and `git log --oneline -5`.
5. `bun run board handoff --agent <slot> --note "<line>"` when you leave a clear handoff; the latest handoff is shown on the live board. There are no per-slot report files to update.

## 3. Re-open your slot

```bash
bun run board open --agent <slot> --note "rejoin: <plain task>"
```

- If your account already has 5 open slots, ask the user which chat to close. Do not bypass the limit.
- An open slot lease is 30 minutes; refresh with `open`, `now` or `heartbeat`. A live line lease is 15 minutes. A claim expires after 90 minutes without a note; refresh with `bun run board note <ID> --agent <slot> --note "<progress>"`.
- Old lead, worker, chat and advisor names in history cannot claim new cards, open slots or write live lines. Use a current slot name.

## 4. Continue work

- **Open claim of yours:** check `git branch --show-current`. If it is not `card/<ID>-<slot>`, run `bun run card:start <ID> --agent <slot> --fetch` (or `--base workflow/v4` for stacked work). Continue edits in `write_paths`, run focused tests, `bun run commit-card`, then `bun run card:submit` with evidence.
- **Card is `in_review`:** check `gh pr view <n>` and CI. Do not edit the branch unless a taskmaster requested changes. If changes were requested with `card:changes`, fix the gap on the same branch, commit and run `card:submit` again. Otherwise take the next ready card.
- **Taskmaster:** clear the FIFO In review queue first with `bun run board review <ID> --agent <slot> [--takeover]`, inspect the PR, run the gate and land with `bun run card:land <ID> --agent <slot> --note "<evidence>"`. Request changes with `bun run card:changes <ID> --agent <slot> --note "<gap>"`. Then clear proposals and keep the ready pool full.
- **No claim:** run `bun run board next --agent <slot> --limit 8`, claim the highest-unlock ready card and follow the role loop.
- If a previous chat left dirty files in the shared checkout, do not commit or revert them blindly; find the owning card/chat and work in your own worktree.

## 5. Before you stop

1. Finish, submit or release claims; leave PR links and `bun run board handoff --agent <slot> --note "<state, next step, blockers>"`.
2. Refresh or clear the live line: `bun run board now --agent <slot> --note "<short line>"` or `--clear`.
3. Close the slot with `bun run board close --agent <slot>` (a slot may close while holding only `in_review` cards).
4. Clean up processes you started; never stop the shared dev server `http://127.0.0.1:5173/`.
