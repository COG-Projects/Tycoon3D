# Git workflow

The project uses a private GitHub repository and trunk-based development. `main` is the shared branch and stays green. Each accepted card becomes one commit on `main`, checked by CI.

## Where to work

- The real project folder is `tycoon3d` (on this PC: `C:\Users\Crimson\Desktop\Freebuff Projects\tycoon3d`). The GitHub repository is `CrimsonOnGit/Tycoon3D`, and `main` tracks `origin/main`.
- `tycoon3dHM` is a dummy copy for experiments only. Never work on the real project in `tycoon3dHM`, never commit from it and never push from it.
- Pull from GitHub before a work session. When a card is finished, submit it on the board, commit with `bun run commit-card <ID> --agent <name>` and push. A finished card is not done until the push succeeds.

## Cards and commits

Cards fit Git well:

- Each card is one small, focused change with exact `write_paths`. That is the same shape as a good commit.
- A card has one owner, and the board allows only one claim per file. Agents rarely edit the same file at the same time, so commits stay small and easy to review.
- The board state (`.agents/board/state.json`) records claims, notes, evidence and history. The commit message records the card ID. Together they show why a change exists, who made it, what checks passed and which files changed.

## What is tracked

- Track the whole project, including `.agents/board/state.json`, `docs/backlog/` and `bun.lock`.
- Do not track `node_modules/`, `dist/`, `.freebuff/`, `.agents/board/board.lock`, logs, coverage or local env files. `.gitignore` handles these.
- `.gitattributes` fixes line endings: LF for text, CRLF for Windows `.cmd`/`.bat` files (a test checks the launcher line endings).

## Branches and commits

- Work on `main`. Do not create long-lived branches for routine cards.
- One accepted card = one commit. After `bun run board submit`, run the card commit helper:

  ```bash
  bun run commit-card CRG-011 --agent worker-industry
  ```

  The helper commits only the card's `write_paths`, `.agents/board/state.json` and `docs/agents/missions.md` (when changed), then pushes to `origin`.

- Commit message format: `<type>(<CARD-ID>): <title>`, for example:

  ```
  feat(CRG-011): Add industry stock and production simulation

  Card: CRG-011
  Agent: worker-industry
  ```

  Types: `feat`, `fix`, `test`, `docs`, `chore`, `refactor`, `perf`, `build`, `ci`, `revert`. The default is `feat`; pass `--type fix` and similar to change it.

- Never use `git add -A` or `git add .` while other agents may be working. Stage only your own files.
- Never force-push or rewrite history on `main`.
- Keep `main` green: run `bun run check` before submitting a card. If `main` is red, fix the cause first; do not stack new work on top.

## Non-card changes

For a Taskmaster documentation pass or other work without a card, stage the exact files plus the board state and commit with a normal type:

```bash
git add docs/agents/missions.md docs/backlog .agents/board/state.json
git commit -m "docs: refresh missions snapshot"
git pull --rebase --autostash origin main
git push
```

## Sync rules

- Pull before a work session: `git pull --ff-only` (or `git pull --rebase --autostash` if the branches diverged).
- Push after each card or checkpoint so other accounts and machines get the update.
- Run `bun install` when `bun.lock` changed.
- Only one writer at a time across clones and accounts. The board lock protects one folder only. Do not let two accounts or two copies change board state at the same time.
- Never commit secrets, tokens, SSH keys or `.env` files. The Serveo SSH key stays in `%USERPROFILE%\.ssh\id_ed25519`.

## Switching accounts or machines

Before you leave the current account:

1. Stop the agent chats.
2. Release open claims, or let them finish within the 90-minute lease.
3. Refresh `docs/agents/missions.md` to match the live board.
4. Run `bun run check`.
5. Commit and push everything; `git status` must be clean.

On the other side:

1. `git pull --ff-only`, then `bun install` if `bun.lock` changed.
2. Run `bun run check` and `bun run board verify`.
3. Start the role chats with the paste-in lines from `docs/agents/roles/`.

Returning chats keep their memory on their own account. Their first task reads the role file, the ownership and mission files and `bun run board status`, so they reload the current state from the repository.

## CI and repository setup

- `.github/workflows/ci.yml` runs `bun install --frozen-lockfile` and `bun run check` on every push to `main` and every pull request.
- Recommended repository settings:
  - Keep the repository private unless you plan to publish.
  - Add a ruleset for `main` that blocks force pushes and branch deletion.
  - If agents push directly to `main`, do not require pull requests. CI runs on each push.
  - If you later move to pull requests, add the `check` job as a required status check.
  - Add each collaborator account under Settings → Collaborators and give write access to accounts that will commit cards.

## Card commit helper

```bash
bun run commit-card <CARD-ID> --agent <board-name> [--type <type>] [--no-push]
```

- Reads `docs/backlog/<CARD-ID>.md` and checks the card ID and write paths.
- Commits the card's `write_paths`, `.agents/board/state.json` and `docs/agents/missions.md` when they changed. Other pending files stay uncommitted.
- Uses a lock in `.git/` so two agents in the same folder cannot run Git at the same time.
- Pushes to `origin` on the current branch. If the remote moved ahead, it rebases and retries once.
- `--no-push` commits locally only.
- If there is no `origin` remote yet, the commit stays local and the helper says so.
