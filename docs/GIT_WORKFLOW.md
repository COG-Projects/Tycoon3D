# Git workflow (workflow v5)

Branches, PRs, the merge queue, scope checks and recovery for workflow v5. The full agent rules are in [agent-protocol.md](agent-protocol.md) and [AGENTS.md](../AGENTS.md). Shared path and check lists live in [packages/board/policy.ts](../packages/board/policy.ts); link to them instead of copying them.

## Branches and commits

- One card = one claim = one branch `card/<ID>-<slot>` = one PR. `worker claim` creates a fresh worktree and branch from the claimed base (`main` unless `--base-ref` names another base). The card must exist on the base.
- Never push to `main` or force-push. Workers push only their claim branch through `worker submit`; the coordinator pushes, opens or reuses the PR and enqueues it. Reviewers and operators use tooling or gate-maintenance PRs for docs and infrastructure.
- Commit format: `<type>(<CARD-ID>): <title>` with trailers `Card: <ID>` and `Agent: <slot>`. Stage exact files; never use `git add -A` or `git add .` while other chats work.
- Never commit secrets, tokens, `.env` files, `client.json`, worktrees, runtime state, `node_modules/` or `dist/`. Client files stay outside the repo. The repo is public.

## Card flow: submit, review, merge, accept

1. A worker claims a ready card, edits only the card `write_paths` in the claim worktree, runs focused tests and `bun run typecheck`, completes the pre-submit audit, commits, and runs `worker submit --config <client.json> --repo <repo> --worktrees <repo>/.worktrees --pc <pc> --slot <slot> --card <ID> --claim <claim_id> --epoch <epoch> --title "<title>" --body-file <file>`.
2. `worker submit` uploads a bundle, pushes the branch, opens or reuses one PR, records the PR URL and head SHA, moves the card to `in_review`, clears the claim, keeps the write-path lock and does not unblock dependents. The submit note starts with `## Pre-submit audit` (`Fixed:` / `Follow-ups:`) and lists changed files, focused tests and results, skills used and known gaps.
3. A reviewer claims the oldest unleased review (`reviewer claim`), reads the packet and runs `reviewer approve` or `reviewer request-changes` with one consolidated gap list. A request-changes closes the PR, releases the lock, bumps the review round and returns the card to `ready` or `blocked`; the worker claims the new epoch in a fresh worktree. After 3 change rounds the card blocks with `redefinition_required` and is rewritten through the reviewer pool as replacement cards.
4. `reviewer approve` binds the exact tuple: card, epoch, reviewed head SHA, scope digest and gate manifest digest. The coordinator enqueues the PR only when PR-head `CI gate` is green on that exact head and the bindings still match. Any head, epoch, scope or manifest change voids the approval.
5. The coordinator enqueues the PR in the merge queue, squashes the merge, proves the merge commit on the base branch, fast-forwards the canonical checkout, accepts the card with merge proof, releases the lock and promotes rich dependents. A card is complete only when `accepted`. The coordinator never auto-enqueues tooling or gate-maintenance PRs.
6. If a card moves to `changes` (review gap or queue ejection), the worker claims the new epoch, fixes the gaps, runs the pre-submit audit again and submits again. An expired claim or abandoned work is cleaned with `worker release`; `worker reconcile` removes leftover worktrees only and never releases a live claim.

## Scope checks and CI

- Card PRs may change only their card `write_paths`. `CI gate` on the PR head runs the scope check and the full `bun run check` (typecheck, build, card verify and tests). Shared path, tooling path and required-check lists come from [packages/board/policy.ts](../packages/board/policy.ts).
- Tooling and docs PRs branch from `main` and stay inside `TOOLING_PATHS`. The PR body contains `Workflow: tooling`; never add a `Card:` line. They do not overlap `src/**`.
- Gate-maintenance PRs change protected gate paths (for example `.github/workflows/**`, `tests/architecture/**` or `packages/board/policy.ts`). The PR body contains `Workflow: tooling` and a `Gate-Change: <reason>` line, and the user approves the PR. After such a PR merges, the operator fast-forwards `main` and runs `gate-approve` with no card in a WIP state.
- Local checks: workers and reviewers run focused tests and `bun run typecheck` only. Never run the full suite or `bun run check` locally; CI runs it on every PR. Do not bypass required checks or merge red PRs.
- E2E tests run with `bun run test:e2e`; run the focused spec for a UI change.

## Gate manifest and protection

- Protected gate paths are frozen in the gate manifest. The manifest digest is stored in the coordinator database. Card approvals bind the digest, so after a gate-maintenance PR merges, the operator re-approves it before card work continues.
- Verify the gate with `bun packages/coordinator/cli.ts doctor --db <db> --dir <repo>` (`checkout_matches: true`, `issues: []`) and `check-gate --db <db> --dir <repo> --ref origin/main`. `gate-approve` is the only supported way to change the stored digest; never edit the database by hand.
- Branch protection and the `v5-main` ruleset live on GitHub; the merge queue is the only path into `main`.

## Backups and recovery

- The coordinator writes an encrypted backup every 60 s to the backup directory (key file outside the repo). A fresh backup exists after startup; check the backup log for `ok: true`.
- `GET /v5/health` and `GET /v5/status` show coordinator health, sync state, breaker, rate limit and gate status. `doctor` checks the database and canonical checkout.
- If the coordinator is down, do not write local state and do not start a second coordinator; the operator restarts the one coordinator on PC 1. Rejoin steps: [docs/agents/REJOIN.md](agents/REJOIN.md). Archived v3 and v4 material: [docs/archive/README.md](archive/README.md).
