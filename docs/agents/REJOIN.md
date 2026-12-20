# Rejoin after reset, switch or new account

Use this when a chat resets, you switch accounts/chats, or you start fresh on an existing slot.

## 0. Second PC and all 14 slots

- 14 slots exist: Account A (`taskmaster-a1/a2`, `agent-a1..a5`) and Account B (`taskmaster-b1/b2`, `agent-b1..b5`). **Max 5 active chats per account** (10 at once). The other slots are reserves; open one when a chat closes.
- PC 1 runs the one broker with LAN mode: `bun run board:server --lan` (or `start-cluster.cmd`; if a broker is already running, `start-cluster.cmd` reuses it and prints the join code). Keep its window open. Copy the `Join code:` line (`http://<PC1-IP>:5181#<token>`), run `bun run workspace code`, or read `.agents/board/join.json` (ignored). The token persists in ignored `.agents/board/lan-token`.
- PC 2 (Account B): clone the public repo, run `bun install` once, log in with `gh auth login` + `gh auth setup-git`, then run `join-cluster.cmd` (or `bun run workspace join "<join code>" --account b`). It checks `gh` (also in `C:\Program Files\GitHub CLI`), sets a repo-local git author if missing, writes `.agents/board/client.json` with the token, and creates all 7 Account B worktrees. Never start a second broker on PC 2 and never edit `.agents/board/state.json`.
- PC 2 CPU meter: keep `bun run board cpu-watch --account b` running in another window on PC 2 (pull `main` first so the command exists). It posts PC 2's CPU usage to the PC 1 broker every 3 s; PC 1's CPU is sampled by the broker itself. The live page shows one CPU meter per account (PC), and the meter turns to `—` when PC 2 stops reporting for 12 s.
- PC 1: create all 7 Account A worktrees with `bun run workspace add-account a` (or `bun run workspace add <slot>` one by one).
- On PC 2 run `git fetch origin main` before a work session and start cards with `bun run card:start <ID> --agent <slot> --fetch`.
- Open chats in the worktree folders (`.worktrees\<slot>`). A chat's first message can be copied from `docs/agents/prompts/first-message.md`. If the ready queue is empty, a taskmaster adds cards first.
- LAN mode is for a trusted home/office network only. Never forward ports 5180/5181 to the internet. Never commit `client.json`, `lan-token` or `join.json`.

## 1. Check the ground

```bash
git status
git fetch origin main
bun run board roster
bun run board status
bun run board swarm
```

- Real folder: `tycoon3d` (public repo `CrimsonOnGit/Tycoon3D`). `tycoon3dHM` is a dummy copy.
- If you are in a worktree, `.agents/board/client.json` links it to the broker (created by `bun run workspace add <slot>` / `add-account` / `join`). On an existing manual checkout, `bun run workspace link --from <canonical-checkout>` copies `client.json`; on a second PC, `bun run workspace join "<join code>" --account b` writes it with the LAN token.
- One broker only: `bun run board:server` (add `--lan` for a second PC) in the canonical checkout. Live board: `http://127.0.0.1:5180/` (or `http://<PC1-IP>:5180/` from PC 2). If `GET http://127.0.0.1:5181/health` fails, start the broker there; do not write local state instead.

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

- **Open card claim of yours:** check `git branch --show-current`. If it is not `card/<ID>-<slot>`, run `bun run card:start <ID> --agent <slot> --fetch` (safe on an existing branch). Continue edits in `write_paths`, run focused tests, `bun run commit-card`, `bun run card:submit`. If the PR exists, `card:submit` reuses it.
- **Open PR already submitted:** check `gh pr view <n>` and CI. If the taskmaster reopened it with a gap, fix the gap on the branch and push with `commit-card`; `card:submit` updates the board/PR. If green and waiting, take the next ready card.
- **No claim:** `bun run board next --agent <slot> --limit 8`, claim the highest-unlock ready card and follow the agent loop. Taskmasters clear the taskmaster queue and PR queue first.
- If your previous chat left dirty files in the shared checkout, do not commit or revert them blindly; check which card/chat owns them and work in your own worktree.

## 5. Before you stop again

1. Finish or release claims; submit cards; leave PR links.
2. `bun run board close --agent <slot>`.
3. Update `docs/agents/work/<slot>.md` (current, next step, blockers, branch/PR).
4. Clean up processes you started; never stop the shared dev server `http://127.0.0.1:5173/`.
