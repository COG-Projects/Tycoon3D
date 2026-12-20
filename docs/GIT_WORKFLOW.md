# Git workflow (v4)

This file covers branches, PRs, landing, scope checks, CI, state snapshots/restore, branch protection and recovery. The full agent rules are in [agent-protocol.md](agent-protocol.md). Shared path and check lists live in [packages/board/policy.ts](../packages/board/policy.ts).

## Branch and PR rules

- One card = one branch `card/<CARD-ID>-<agent>` = one PR. Create or switch branches with `bun run card:start <ID> --agent <slot> [--fetch] [--base <branch>]`. The card file must exist on the base ref.
- The normal base is `main`. Stacked workflow cards may target an integration branch such as `workflow/v4` with `--base workflow/v4`. Never target an unrelated base.
- Never push directly to `main` or a protected branch. Never force-push or rewrite shared history. Agents push only their own card branch through `commit-card` / `card:submit`; taskmasters land PRs.
- Commit format: `<type>(<CARD-ID>): <title>` with trailers `Card: <ID>` and `Agent: <slot>`. Types: feat, fix, test, docs, chore, refactor, perf, build, ci, revert.
- Stage exact files; never use `git add -A` or `git add .` while other chats work. Do not commit secrets, `.env` files, `.agents/board/client.json`, `lan-token`, `join.json`, runtime state, `node_modules/`, `dist/` or worktrees.
- Non-card tooling/docs work also uses its own branch and PR. A tooling PR body is `Workflow: tooling` and its diff must stay inside `TOOLING_PATHS` from policy. It must never overlap `src/**`.

## Card lifecycle landing

1. The agent claims a ready card, implements only `write_paths`, runs focused tests, commits with `bun run commit-card <ID> --agent <slot>`, and submits with `bun run card:submit <ID> --agent <slot> --note "<checks and results>"`.
2. `card:submit` pushes the branch, opens or reuses one PR, and records the PR URL, pushed head SHA and head branch. The card moves to `in_review`, clears the claim, keeps its write-path lock, and does not unblock dependents. `board submit --pr <url> --head-sha <sha>` does the same directly.
3. A taskmaster reviews the PR and may set `bun run board review <ID> --agent <slot> [--takeover]` (30-minute advisory marker). Changes are requested with `bun run card:changes <ID> --agent <slot> --note "<gap>"`: it closes the PR with the note, clears review markers, bumps `reviewRound`, releases the lock and returns the card to ready or blocked. The agent fixes the same branch and submits again.
4. The taskmaster lands with `bun run card:land <ID> --agent <slot> --note "<review evidence>" [--dry-run]`. Guards:
   - card is `in_review` and agent is a taskmaster;
   - PR URL matches the card, base is `main` (or the explicit `--base`), head SHA and head branch match the recorded submission;
   - PR is open and `MERGEABLE`, no `CHANGES_REQUESTED`, and every required check in policy is successful on that head;
   - local scope re-check passes against the base and the canonical checkout is clean.
5. `card:land` squash-merges (`gh pr merge <url> --squash`), confirms the merge commit is on `origin/<base>`, fast-forwards the canonical checkout, calls broker `accept` with merge proof (`--merge-commit`, `--merged-at`, `--pr`, `--head-sha`), releases the lock, promotes rich dependents to ready, and records history. It is idempotent if already accepted and resumable after a board failure once the PR is merged.
6. A card is complete only when accepted with merge proof. Old cards accepted before v4 are marked `legacyAccepted` by migration and appear as completed before v4.

## Scope and CI checks

- `bun run ci:scope` checks the PR diff against the base branch. Card PRs may change only their `write_paths`; tooling PRs (`Workflow: tooling`) may change only `TOOLING_PATHS`. The policy lists and required-check names come from [packages/board/policy.ts](../packages/board/policy.ts).
- Required checks: `PR check` (scope plus full check) and `E2E smoke`. CI runs on pull requests and on pushes to protected branches. Do not bypass required checks or merge red PRs into protected branches.
- Local gates: agents run focused tests; taskmasters run focused tests plus `bun run check:fast` for a normal card and full `bun run check` for every FND card, integration/shared/hot work, board tooling, CI, docs and when unsure. Full checks use the check lock and run one at a time. Keep `bun run check` semantics unchanged.
- The E2E suite is `bun run test:e2e`; run the focused spec for board or UI changes.

## Branch protection

- Protected branches require pull requests, 0 required approvals, required checks `PR check` and `E2E smoke`, and block force-push and deletion.
- Apply and verify protection from the canonical checkout with the protection helper (`bun run github:protect` for `main` or `--branch workflow/v4`; `--check` verifies without applying and exits non-zero on drift). Never change protection by hand without recording the result in the PR or handoff.

## State snapshots, restore and recovery

- `.agents/board/state.json` is runtime state and must stay untracked and ignored. Never hand-edit it; never commit it.
- The broker snapshot scheduler pushes validated state to the orphan `board-state` branch, debounced with failure backoff. Local snapshots and backups are kept for restore.
- `bun run board:restore` restores atomically from a snapshot or backup file and refuses while a broker or live board command is running. Stop the broker first when a restore is required, then start one broker again from the canonical checkout.
- `bun run board:doctor [--deep]` reports state, schema, stale locks, snapshot age and canonical freshness. `bun run board:reconcile` repairs drift from snapshots and GitHub metadata; `verify --cards-only` works without state.
- If the broker is down and `client.json` exists, the CLI fails closed. Do not delete `client.json` or run local state commands to work around an outage; start the broker or ask a taskmaster.
- Restore or reapply branch protection if a check name or branch setting drifts, then run `bun run github:protect --check`.

## Pull request checklist

- [ ] Card claimed and branch started from the right base.
- [ ] Only `write_paths` changed; `git status` clean after commit.
- [ ] Focused tests and required gate passed; evidence in the PR/submit note.
- [ ] PR targets the right base, CI required checks green.
- [ ] Taskmaster review marker set, PR landed with merge proof, or changes requested with a clear note.
- [ ] Live line and handoff updated; slot closed when the chat ends.
