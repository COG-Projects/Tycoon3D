# First message / chat setup checklist

Paste one line as the first message of a new chat and open it in the slot worktree (`.worktrees/<slot>`).

**Agent slot:** "You are `agent-a1` (or `agent-b1` ...). Read `AGENTS.md` and follow `docs/agents/prompts/account-agent.md`. Work in this worktree. Open your slot, take the highest-unlock ready card, start the branch, submit the PR for review with `card:submit`."

**Taskmaster slot:** "You are `taskmaster-a1` (or `taskmaster-a2`, `taskmaster-b1`, `taskmaster-b2`). Read `AGENTS.md` and follow `docs/agents/prompts/account-taskmaster.md`. Work in this worktree. Clear the in-review queue with `card:land`/`card:changes`, keep the ready pool full, then take ready cards."

## Two PCs, all 14 slots

14 slots exist across two accounts: 7 per account (2 taskmasters + 5 agents). At most 5 chats are open per account (10 at once); the other 4 slots are reserves.

| PC / account | Open first (5) | Reserves |
|---|---|---|
| PC 1 / Account A | `taskmaster-a1`, `agent-a1`, `agent-a2`, `agent-a3`, `agent-a4` | `taskmaster-a2`, `agent-a5` |
| PC 2 / Account B | `taskmaster-b1`, `agent-b1`, `agent-b2`, `agent-b3`, `agent-b4` | `taskmaster-b2`, `agent-b5` |

## Setup

PC 1:
1. Start one broker: `bun run board:server --lan` (or `start-cluster.cmd`); it prints the join code if it was already running.
2. Copy the join code (`http://<PC1-IP>:5181#<token>`), or run `bun run workspace code`, or read `.agents/board/join.json` (ignored).
3. Create the 7 Account A worktrees: `bun run workspace add-account a`. Live board: `http://127.0.0.1:5180/`.

PC 2 (one time):
1. Install Git, Bun (bun.sh) and GitHub CLI (cli.github.com). Run `gh auth login` and `gh auth setup-git`.
2. Clone the public repo (`git clone https://github.com/CrimsonOnGit/Tycoon3D.git tycoon3d`). Set a git author if missing: `git config user.name "Your Name"` and `git config user.email "you@example.com"`.
3. Join the PC 1 broker and create the 7 Account B worktrees: run `join-cluster.cmd` and paste the join code (account `b`), or `bun run workspace join "http://<PC1-IP>:5181#<token>" --account b`.
4. Run `bun run board cpu-watch --account b`; never start a broker on PC 2. Run `git fetch origin main` before work.

## Checklists

- [ ] PC 1 broker is running; live board shows at `http://127.0.0.1:5180/` (PC 1) or `http://<PC1-IP>:5180/` (PC 2).
- [ ] My worktree `.worktrees/<slot>` has `.agents/board/client.json` and `bun run board status` works.
- [ ] A git author is set and `gh auth status` is OK.
- [ ] My slot is open (`bun run board open --agent <slot>`); account has <= 5 open slots.
- [ ] My live line is set (`bun run board now --agent <slot> --note "<task>"`).
- [ ] I know the ready queue (`bun run board next --agent <slot>`) and review queue (`bun run board status`).
- [ ] Before stopping: submit, release or hand off claims, run `bun run board close --agent <slot>`, stop my processes, leave `http://127.0.0.1:5173/` running.
