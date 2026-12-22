# Ownership (workflow v5)

## Project and GitHub

- Project `tycoon3d`, public repo `CrimsonOnGit/Tycoon3D`, default branch `main`. Work only in the canonical checkout or its git worktrees.
- The coordinator is the source of truth for cards, claims, locks, reviews, PRs and merges. Never edit the SQLite database, card files or runtime state by hand. Do not start the v4 broker or use board commands, the GitHub UI or `gh` for card work.
- Each chat pushes only its claim branch `card/<ID>-<slot>` through `worker submit`; the coordinator creates or reuses the PR and merges through the queue after approval and green `CI gate`.

## Roster and accounts

- Pilot setup (user decision 2026-12-21): **2 PCs, 1 Freebuff client per PC, 10 chats** (2 reviewers + 8 workers). PC 1: `taskmaster-a1` + `agent-a1`..`agent-a4`. PC 2: `taskmaster-b1` + `agent-b1`..`agent-b4`. Growth to 5 PCs / 25 chats is config only (`pcs[]` in `docs/workflow-v5/pilot-roster.json`).
- One chat = one main agent = one slot = one token. Read-only auditing subagents are allowed; they must not edit files, call coordinator write routes or change state. Use only your slot name and token, and only your local `client.json` outside the repo.
- Claim worktree root stays inside the repo: `<repo>/.worktrees` (gitignored), so `node_modules` resolves.

## Roles

- **Workers** claim ready cards in unlock-first order, edit only the card scope, run focused tests and typecheck, commit and submit. A card goes `in_review`; only a reviewer verdict plus merge proof makes it `accepted`. Card acceptance that says `bun run check passes` is checked by CI.
- **Reviewers** review first: never claim code cards while an unleased `in_review` card waits. They use `reviewer wait|claim|packet|heartbeat|approve|request-changes` (`reviewer run` for scripts), never edit card code or the DB, and send one consolidated gap list per `request changes`. After 3 change rounds the card blocks with `redefinition_required`.
- When no review waits, reviewers do non-locking pool work (`reviewer pool ...`): split wide or broken cards, keep the ready pool healthy, and sync approved drafts through one `board/cards-sync` PR.
- Keep leases fresh (slot session 60 s, claim 10 min sliding, review 15 min, 60 min max); a failed config, protocol, TLS, auth or heartbeat means stop. Load `.agents/skills/<name>/SKILL.md` when it fits.

## What each role owns

- Card scope lists are the only files a card may edit; shared areas, hot files, tooling paths and required checks live once in [packages/board/policy.ts](../../packages/board/policy.ts). Do not copy those lists into new docs.
- Reviewers own `docs/backlog/**`, main docs, `packages/coordinator/**`, `packages/board/**`, `.github/**`, `tests/scripts/**`, `tests/architecture/**` and reusable scripts, through pool drafts, sync PRs, tooling PRs (`Workflow: tooling`) or user-approved `Gate-Change:` PRs. `src/generated/**` is read-only.
- Protected gate paths (`.github/**`, `scripts/check*.ts`, `scripts/ci-scope*.ts`, `scripts/gen-registries.ts`, `package.json`, `bun.lock`, `tsconfig.json`, `playwright.config.ts`, `tests/scripts/**`, `tests/architecture/**`, `packages/board/policy.ts`) are never card scope.
- Test guards (QA-059): no new card-named test files (`XXXX-000.test.ts`) and no new tests that read `src/**` as text unless the reviewed allowlist diff (`tests/coordinator/test-drift-allowlists.ts`) is part of the task.

## User authority and secrets

- The user can override any rule at any time. Report files changed, checks and results, and anything not verified.
- Never commit secrets, tokens, `.env` files, `client.json`, worktrees or `node_modules/`. The repo is public. The GitHub App key, backup key, coordinator DB and slot clients stay outside the repo and readable only by the coordinator account.
- Gate-manifest drift, rate pause, breaker trips, sync-window blocks, repeated infra failures and merge-proof mismatch are stop-and-investigate alerts.
