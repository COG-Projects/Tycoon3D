# First message / chat setup checklist

The user does not need a special phrase. Paste one of these lines as the first message of a new chat, with the slot name filled in, and open the chat in that slot's worktree folder (`.worktrees\<slot>`).

**Agent slot:**
> You are `agent-a1` (or `agent-b1` ...). Read `AGENTS.md` and follow `docs/agents/prompts/account-agent.md`. Work in this worktree. Open your slot, take the highest-unlock ready card, work it on its card branch, submit the PR, then continue with the next ready card.

**Taskmaster slot:**
> You are `taskmaster-a1` (or `taskmaster-a2`, `taskmaster-b1`, `taskmaster-b2`). Read `AGENTS.md` and follow `docs/agents/prompts/account-taskmaster.md`. Work in this worktree. Clear the taskmaster queue and card PRs first, keep the ready pool full, then take ready cards.

## Two PCs, all 14 slots

14 slots exist across two accounts: 7 per account (2 taskmasters + 5 agents). **The broker allows at most 5 active chats per account**, so at most 10 chats run at once. The other 4 slots are reserves.

Recommended first set (10 active chats):

| PC / account | Open first (5) | Reserves (open when a chat closes) |
|---|---|---|
| PC 1 / Account A | `taskmaster-a1`, `agent-a1`, `agent-a2`, `agent-a3`, `agent-a4` | `taskmaster-a2`, `agent-a5` |
| PC 2 / Account B | `taskmaster-b1`, `agent-b1`, `agent-b2`, `agent-b3`, `agent-b4` | `taskmaster-b2`, `agent-b5` |

If you want all 10 agents working: a taskmaster opens first and adds the cards (the ready queue stays empty until cards are added), then closes; open all 5 agents on each account. Taskmasters come back for reviews and merges when a slot frees.

### PC 1 (Account A + broker)

1. Start the one broker with LAN mode: `bun run board:server --lan` (or double-click `start-cluster.cmd`). Keep its window open. If a broker is already running, `start-cluster.cmd` reuses it and prints the join code instead of starting a second one.
2. Copy the join code from the broker window (`Join code: http://<PC1-IP>:5181#<token>`), run `bun run workspace code`, or read ignored `.agents/board/join.json`. If `workspace code` says there is no join file, the running broker has no LAN mode: close it and start it with `start-cluster.cmd`.
3. Create all 7 Account A worktrees: `bun run workspace add-account a`.

### PC 2 (Account B) — one time

1. Install Git, Bun (bun.sh) and GitHub CLI (cli.github.com). Open a new terminal, then log in: `gh auth login`, `gh auth setup-git`. If `gh` is not found, use the full path in PowerShell: `& "C:\Program Files\GitHub CLI\gh.exe" auth login` (the same for `auth setup-git`).
2. Clone and enter the public repo:
   ```powershell
   git clone https://github.com/CrimsonOnGit/Tycoon3D.git tycoon3d
   cd tycoon3d
   ```
   If Git has no author on this PC, set one once: `git config user.name "Your Name"` and `git config user.email "you@example.com"` (`join-cluster.cmd` sets a repo-local default when missing).
3. Join the PC 1 broker and create the 7 Account B worktrees: double-click `join-cluster.cmd` and paste the join code (account `b` by default), or run:
   ```bash
   bun run workspace join "http://<PC1-IP>:5181#<token>" --account b
   ```
4. Check: `bun run board status` works. Never start a broker on PC 2. Before a work session run `git fetch origin main`.

## Start checklist

- [ ] PC 1 broker is running (`bun run board:server --lan` or `start-cluster.cmd`); `http://127.0.0.1:5180/` (PC 1) or `http://<PC1-IP>:5180/` (PC 2) shows the live board.
- [ ] My checkout is linked to the broker (`.agents/board/client.json` exists; on PC 2 it contains the LAN token) and `bun run board status` works.
- [ ] I work in my worktree `.worktrees/<slot>` (PC 1: `bun run workspace add-account a`; PC 2: `join-cluster.cmd` / `workspace join ... --account b`).
- [ ] `gh auth status` is OK on this PC (if `gh` is not on PATH, use `C:\Program Files\GitHub CLI\gh.exe`).
- [ ] A git author is set on this PC (`git config user.name` and `git config user.email`).
- [ ] My slot is open: `bun run board open --agent <slot>`. Account has <= 5 open slots.
- [ ] My live line is set and my work report `docs/agents/work/<slot>.md` exists.
- [ ] I know the current ready queue (`bun run board next --agent <slot>`) and PR queue (`gh pr list --base main`). If ready is 0, a taskmaster adds cards first.

## End checklist

- [ ] Claim finished or released; card PR merged or handed off; parked claims named in the report.
- [ ] `bun run board close --agent <slot>`.
- [ ] `docs/agents/work/<slot>.md` updated with done, next step, blockers and branch/PR links.
- [ ] My processes stopped; shared dev server `http://127.0.0.1:5173/` left running.
