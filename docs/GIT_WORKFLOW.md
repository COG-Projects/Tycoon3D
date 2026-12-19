# Git workflow (account model, v3)

`CrimsonOnGit/Tycoon3D` is a **public** GitHub repository. `main` is the shared, protected branch. Every card lands through one card branch and one pull request, checked by CI. Local broker state remains the operational source of truth; GitHub is the durable code and review history.

## Where to work

- Canonical checkout: `C:\Users\Crimson\Desktop\Freebuff Projects\tycoon3d` (`main` tracking `origin/main`).
- `tycoon3dHM` is a dummy copy. Never work in it, commit from it or push from it.
- Each chat works in its own checkout/worktree: `bun run workspace add <agent>` creates `.worktrees/<agent>` on branch `chat/<agent>` and copies `.agents/board/client.json`. `bun run workspace add-account a|b` creates all 7 slot worktrees for one account. For an existing checkout, run `bun run workspace link --from <canonical-checkout>`.
- Start the board broker once in the canonical checkout: `bun run board:server` (or `live-board.cmd`). CLI commands from every worktree forward to it over loopback (`http://127.0.0.1:5181/command`) and the live board is at `http://127.0.0.1:5180/`.
- **Second PC (Account B):** start the PC 1 broker with `--lan [ip]` (or `start-cluster.cmd`). It prints a join code (`http://<PC1-IP>:5181#<token>`) and writes it to ignored `.agents/board/join.json`; the token persists in ignored `.agents/board/lan-token`. On PC 2 clone the public repo, run `bun install` once, log in with `gh auth login` + `gh auth setup-git`, and make sure a git author is set (`git config user.name` / `user.email`; `join-cluster.cmd` sets the repo-local default when missing). Then `bun run workspace join "<join code>" --account b` (or `join-cluster.cmd`) verifies the broker, writes `client.json` with the token, and creates all 7 Account B worktrees. `bun run workspace code` on PC 1 prints the current join code. The LAN command API requires the bearer token; the LAN page is read-only. Use only a trusted local network and never forward the ports to the internet. Never start a broker on PC 2.
- Never create a second broker. One broker owns `.agents/board/state.json`; no chat edits state by hand.

## Roster and accounts

2 accounts × 7 slots (2 taskmasters + 5 agents), max 5 active chats per account:

- Account A: `taskmaster-a1`, `taskmaster-a2`, `agent-a1`..`agent-a5`
- Account B: `taskmaster-b1`, `taskmaster-b2`, `agent-b1`..`agent-b5`

More accounts are added in `packages/board/roster.ts` only. Old 8-chat names are history only and cannot claim cards, open slots or write live lines. `--lead`/`--chat` are removed.

## Card branch and PR flow

1. `bun run board open --agent <name>` (once per chat; max 5 per account).
2. `bun run board claim <ID> --agent <name>`.
3. `bun run card:start <ID> --agent <name> --fetch` — creates or switches to `card/<ID>-<agent>` from fresh `origin/main` (local git fetch, no GitHub API call). Re-entry is safe. On the second PC always pass `--fetch` (or run `git fetch origin main` first) so branches start from the current `main`.
4. Edit only the card's `write_paths`; run focused tests.
5. `bun run commit-card <ID> --agent <name> [--type <type>]` — commits **only** the card's write paths on the card branch and pushes that branch. It refuses to run on `main`. Shared board state, missions and unrelated dirty files never ride along. `--no-push` commits locally only.
6. `bun run card:submit <ID> --agent <name> --note "<checks run and results>"` — pushes the branch (idempotent), reuses a cached PR URL or one open PR from `gh pr list`, otherwise creates one PR with `gh pr create` (body has card, agent, branch, evidence and marker), then runs `board submit <ID> ... --pr <url>`. That self-certifies the card, unblocks dependents and stores the PR URL for the live board.
7. Taskmaster review: check `gh pr view`, `git diff main...<branch>`, evidence and gate. Merge with `gh pr merge --squash --delete-branch` (or GitHub UI). If there is a real gap, `bun run board reopen <ID> --agent taskmaster-... --note "<gap>"`; the agent fixes it on the same branch/PR or a fresh branch from main as appropriate.
8. Taskmaster closes/updates the mirrored card Issue if it is still open (the mirror usually does this automatically after acceptance).

Commit message format: `<type>(<CARD-ID>): <title>`, body trailers `Card: <ID>` and `Agent: <name>`. Types: `feat`, `fix`, `test`, `docs`, `chore`, `refactor`, `perf`, `build`, `ci`, `revert`.

## Branch protection on main

Enable the repository ruleset/branch protection for `main` **after** the PR workflow is live:

- Require a pull request before merging (0 required approving reviews; agents self-review with taskmaster merge).
- Require status checks to pass: **`PR check`** (job in `.github/workflows/ci.yml`).
- Block force pushes and branch deletion.
- Do not allow direct pushes by agents. Taskmasters merge PRs only.
- Optional later: merge queue or requiring linear history.

Check setup with:

```bash
gh api repos/CrimsonOnGit/Tycoon3D/branches/main/protection
gh api repos/CrimsonOnGit/Tycoon3D/rulesets
```

## CI

`.github/workflows/ci.yml`:

- **`PR check`** on pull requests to `main`: runs `bun run check:fast` for normal PRs; automatically runs the full `bun run check` when changed files include shared/hot paths (`.github/`, `scripts/`, `packages/board/`, `docs/backlog/`, `tests/scripts/`, `AGENTS.md`, `package.json`, `bun.lock*`, `tsconfig.json`, `.gitattributes`, `src/main.ts`, `src/save.ts`, `index.html`, `src/style.css`, `src/data/**`, `src/contracts/**`, `src/app/**`, `src/render/renderer.ts`, `src/render/terrain.ts`, `src/render/towns.ts`, `src/ui/hud.ts`, `src/audio/music.ts`, `src/audio/director.ts`).
- **`Full check (main)`** on push to `main` and `workflow_dispatch`: always runs `bun run check`.
- `bun run check` itself is unchanged: typecheck, build, board verify, full `bun test`, with the check lock.

Local gates:

- Agent: focused tests only (`bun test tests/<area>/` or the card's test files).
- Taskmaster: focused tests + `bun run check:fast` for a normal card; **full** `bun run check` for shared/hot files, board tooling/CI/docs rules and integration cards, and when unsure.
- A full check takes a lock; a second full check waits. Commit helpers also lock so pushes do not collide.

## Drift, rebase and conflicts

- Worktree A's `main` can be old. Before starting a card or if a PR is behind `main`, run `git fetch origin main` and rebase the card branch on `origin/main` if needed (`git rebase origin/main`). Keep the card branch single-purpose.
- `commit-card` pushes the current branch; if push is rejected it fails and keeps the commit local. Fetch/rebase carefully, never force-push `main` or someone else's branch.
- If the board's commit-card helper refuses on `main`, you forgot `card:start`.
- Do not hold claims while idle: 90-minute claim lease, 30-minute open-slot lease and 15-minute live-line lease expire automatically. Close your slot when the chat ends.

## What is tracked

- Track the project, `.agents/board/state.json`, `docs/backlog/` and `bun.lock`.
- Do not track `node_modules/`, `dist/`, `.freebuff/`, `.worktrees/`, `.agents/board/board.lock`, `.agents/board/check.lock`, state temp files, **`.agents/board/client.json`**, **`.agents/board/github-map.json`**, **`.agents/board/lan-token`**, **`.agents/board/join.json`** and their temp/corrupt files, logs, coverage or local env files.
- `.gitattributes` fixes line endings: LF for text, CRLF for `.ps1`/`.cmd`/`.bat` on Windows. Keep Windows launchers CRLF.

## GitHub API budget and Issues mirror

Budget: 5000 core requests/hour, 80 content-generating requests/minute. Do not poll GitHub or spam it.

- Board commands never call GitHub. The broker schedules `runGitHubSync` only after card-mutating commands, debounced 4 s, minimum 15 s between runs, at most 2 cards per run.
- First run starts from "now": untouched legacy cards (all 281 historical accepted cards) get **no** Issues. Only cards added or changed after the mirror starts are mirrored. One Issue per card, marker `<!-- tycoon-card:ID -->`.
- New card: one `gh issue create` (plus one `gh issue close` if already accepted). Changed card: one `gh issue edit`; close only on accepted transition, reopen only on reopened transition.
- Repeated snake/same-state commands produce no API calls. Failures (including rate limits) set exponential backoff 1, 2, 4 … 30 min in `github-map.json`; the board never blocks on sync.
- `gh` auth: `gh auth login` (OAuth token auto-refreshes in Windows keyring). Check `gh auth status`. Do not store tokens in the repo.

## Non-card work (taskmasters)

Docs/tooling/CI/rule changes still use a branch + PR: `git switch -c chore/<topic>-<agent> main`, stage exact files, commit with a normal type, push, open a PR, run the full gate because shared files changed. Never `git add -A` or `git add .` while other chats are working.

## Switching accounts or machines / handover

Before you leave:

1. Stop chats cleanly: finish or release claims, `bun run board close --agent <name>`.
2. Stop the broker (`Ctrl+C` in its window) so `.agents/board/client.json` is removed. Merge or park open PRs.
3. Run `bun run check` on `main` (or verify CI green) and `bun run board verify`.
4. Commit/push work through PRs; confirm `git status` is clean for your files (never stage another chat's dirty files).
5. Leave a work report in `docs/agents/work/<slot>.md` using the template.

On the other side:

1. `git pull --ff-only`, `bun install` if `bun.lock` changed.
2. `bun run check`, `bun run board verify`, then `bun run board:server`.
3. Open up to 5 chats per account with the roster slot names; `bun run workspace add <agent>` for new worktrees or `workspace link` for existing checkouts.
4. Each chat reads `AGENTS.md`, `docs/agents/REJOIN.md`, its work report and `bun run board status` / `swarm`. Open its slot and continue.

## Useful commands

```bash
bun run board:server              # local only
bun run board:server --lan        # also serve the LAN for PC 2 (or start-cluster.cmd)
bun run workspace add-account a   # 7 Account A worktrees on PC 1
bun run workspace join "http://192.168.1.50:5181#<token>" --account b   # on PC 2
bun run board verify
bun run board roster
bun run board status
bun run board next --agent agent-a1 --limit 8
bun run card:start FND-006 --agent agent-a1 --fetch
bun run commit-card FND-006 --agent agent-a1
bun run card:submit FND-006 --agent agent-a1 --note "bun test tests/sim passes"
bun run workspace add agent-a1
gh pr checks
gh pr merge --squash --delete-branch <number>
```
