# Rejoin after reset, switch or new account

Use this when a chat resets, you switch accounts/chats, or you start fresh on an existing slot.

## 1. Check the ground

```bash
git status
git fetch origin main
bun run board roster
bun run board status
bun run board swarm
```

- Real folder: `tycoon3d` (public repo `CrimsonOnGit/Tycoon3D`). `tycoon3dHM` is a dummy copy.
- If you are in a worktree, `bun run workspace link --from <canonical-checkout>` copies `.agents/board/client.json` so board commands reach the canonical broker. `bun run workspace add <slot>` creates `.worktrees/<slot>` on `chat/<slot>`.
- One broker only: `bun run board:server` in the canonical checkout. Live board: `http://127.0.0.1:5180/`. If `GET http://127.0.0.1:5181/health` fails, start the broker there; do not write local state instead.

## 2. Find your trail

1. Read `docs/agents/work/<slot>.md` if it exists (template: `docs/agents/work/TEMPLATE.md`).
2. `bun run board swarm --json`: your slot status, live line, card and last activity.
3. `bun run board status` and `bun run board next --agent <slot> --limit 8`.
4. `gh pr list --base main` and `git branch --list 'card/*<slot>*'` for open PRs/branches.
5. Your last report to the user and `git log --oneline -5`.

## 3. Re-open your slot

```bash
bun run board open --agent <slot> --note "rejoin: <plain task>"
```

- If your account already has 5 open slots, ask the user which chat to close. Do not bypass the limit.
- An old open slot expires after 30 minutes without an `open` or `now`/`heartbeat`/`--clear` refresh while open; if it expired, run `board open` again. A live line expires after 15 minutes. A claim expires after 90 minutes without a note; release or continue it with `bun run board note`.
- Old 8-chat names in history cannot claim new cards, open slots or write new live lines. Use a current slot (`agent-a1..a5`, `taskmaster-a1/a2`, `agent-b1..b5`, `taskmaster-b1/b2`).

## 4. Continue work

- **Open card claim of yours:** check `git branch --show-current`. If it is not `card/<ID>-<slot>`, run `bun run card:start <ID> --agent <slot>` (safe on an existing branch). Continue edits in `write_paths`, run focused tests, `bun run commit-card`, `bun run card:submit`. If the PR exists, `card:submit` reuses it.
- **Open PR already submitted:** check `gh pr view <n>` and CI. If the taskmaster reopened it with a gap, fix the gap on the branch and push with `commit-card`; `card:submit` updates the board/PR. If green and waiting, take the next ready card.
- **No claim:** `bun run board next --agent <slot> --limit 8`, claim the highest-unlock ready card and follow the agent loop. Taskmasters clear the taskmaster queue and PR queue first.
- If your previous chat left dirty files in the shared checkout, do not commit or revert them blindly; check which card/chat owns them and work in your own worktree.

## 5. Before you stop again

1. Finish or release claims; submit cards; leave PR links.
2. `bun run board close --agent <slot>`.
3. Update `docs/agents/work/<slot>.md` (current, next step, blockers, branch/PR).
4. Clean up processes you started; never stop the shared dev server `http://127.0.0.1:5173/`.
