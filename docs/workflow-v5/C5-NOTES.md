# Workflow v5 — C5 notes (in progress)

Date: 2026-12-21. **C5 local parts 1–2 done; the rest of C5 waits on the user or
live CI.**

## Done locally

- **CI pacing guard (ON by default for the pilot):**
  `packages/coordinator/pacing.ts` — `paceBeforePush` counts active Actions
  runs (`queued`, `in_progress`, `waiting`, `pending`, `requested`) with event
  `pull_request` or `merge_group` from
  `GET /repos/<owner>/<repo>/actions/runs?per_page=100`. It delays the push
  while 5 or more are active (poll every 5 s), caps the wait at 120 s with one
  board alert (`ci_pacing_timeout`), and always proceeds. On an API error it
  retries once, then proceeds without delay (the 20-job cap only queues jobs).
  Disable only with recorded evidence (PLAN 5.7).
- **Protected gate paths:** `scripts/ci-scope-v5.ts` added to
  `GATE_MANIFEST_PROTECTED_PATHS` in `packages/coordinator/contract.ts`
  (docs: `CONTRACT.md` section 9, `CARDS.md`). Tooling PRs can no longer
  change the v5 scope helper; a gate-maintenance PR can.
- **Tests:** `tests/coordinator/c5-pacing.test.ts` (5 tests):
  active-run counting; immediate pass below 5; 5 s polling at 5; 120 s cap
  with one alert; never blocks; API error retry-once then push; the 20-push
  burst against a simulated 20-job cap with 3 jobs per run (guarded p95
  job-start wait 0 s ≤ 60 s; unguarded blowup p95 480 s); deny-list checks.
  Coordinator suite: 126 tests in 21 files pass; `cutover:check` 10/10.
- Docs updated: `CARDS.md`, `CONTRACT.md`, `PLAN.md` (handoff log).

## C5 part 2: GitHub App outbox handlers

`packages/coordinator/github-api.ts` (`createGitHubHandlers`) implements all
seven handlers against the section 7 read-back rules. REST calls go through
an injectable `http` (the App installation token via `AppTokenManager.apiFetch`
in production); merge-queue calls use GraphQL; bundle push uses the git CLI.

- `push_branch`: read-back adopts only when the remote branch head equals
  `head_sha`; execute pushes the bundle (no force) and re-reads the ref. The
  token goes into git's environment config as an `Authorization` header, never
  into argv or the URL, and is redacted from error text. Non-fast-forward,
  `[rejected]` and protected-branch errors reject; a missing ref after push
  retries.
- `create_pr`: read-back adopts an open PR for the head branch; execute reuses
  an existing PR (also on a 422 race) and otherwise creates one.
- `enqueue_pr`: read-back adopts a queue entry at the same head
  (`mergeQueueEntry`) or a merged PR at the expected head (result carries
  `expected_merge_sha` = merge commit); it never adopts a merged PR at another
  head. Execute sends only `pullRequestId` and `expectedHeadOid` (no `jump`).
  Stale-head errors reject; "already in queue" and rate limits retry.
- `dequeue_pr`: read-back adopts `isInMergeQueue: false` plus a
  `RemovedFromMergeQueueEvent`; execute sends only `{ id: pr_node_id }` (no
  `expectedHeadOid` anywhere), then re-reads and returns the removal reason
  and `beforeCommit.oid`; an absent entry returns `already_absent`.
- `close_pr`: closes the PR; a closed or missing (404) PR is adopted; 5xx/429
  retry.
- `sync_pr`: read-back adopts an open PR at `head_sha` or a merged one with
  `merge_commit_sha` proof; execute creates the sync PR; a 422 retries so
  read-back adopts an existing PR.
- `accept_card`: read-back adopts only when the PR is merged, the merged head
  equals `approved_head_sha`, and `merge_commit_sha` equals
  `expected_merge_sha`; execute re-verifies and rejects a stale head or wrong
  merge SHA with `observed_merge_sha`; an unmerged PR retries.
- Tests: `tests/coordinator/c5-github-api.test.ts` (8 tests) with a fake
  GitHub REST/GraphQL/Push. Coordinator suite: 134 tests in 22 files pass.

Real GitHub API shapes follow the documented REST/GraphQL fields; the handlers
were not run against GitHub, and `defaultGitPush` was not run against a real
remote (the fake `gitPush` port is used in tests). No App key was read.

## Not done yet (needs user, or waits for C7/pilot)

- **CI workflow transition (`.github/workflows/**`):** `CI gate` wrapper job
  (`needs: [PR check, E2E smoke]`, `if: always()`), `merge_group` trigger,
  PR-only base-checkout scope step (`git worktree` at `origin/$PR_BASE_REF`,
  run base `bun scripts/ci-scope-v5.ts`; never run PR-head gate scripts),
  job names unchanged. This is a protected-gate-path change: it needs the
  user-approved `Gate-Change: <reason>` gate-maintenance PR and a drain
  window, so it was not touched while the user sleeps.
- **Worker loop wiring the handlers:** wire `createGitHubHandlers` into the
  coordinator process with `AppTokenManager.apiFetch` and the token for
  `gitPush`, pacing before pushes, the wait loop, the batched GraphQL poller
  (10 s, 60% slow to 20 s, 80% pause new mutations), and the breaker
  auto-clear.
- **Queue logic in `core.ts`:** ejection in `queued`/`landing` (retry once
  with same epoch/approval, second failure → `changes` with owner event),
  merging from read-back when the merge happened before its record exists,
  gate-maintenance PR never auto-enqueued, poller-driven `dequeue_pr` on
  stale head.
- **Polish items:** Playwright flake metric, post-merge `push` CI decision
  (keep push CI until C1-10/C5 evidence), gate speedups (`--timings`).
- **C5 exit checks that need the real repo:** full gate on PR and merge
  group, 2–5 PR batch landing, first/second ejection, 20-push burst against
  real Actions, measured queue timings and GraphQL/REST cost.
- **Real GitHub write calls** and a real `git push` from a bundle through
  `defaultGitPush` (both unverified; fake ports only).

## Not verified

- Real GitHub Actions pacing behavior (fake API and simulated job cap only).
- Any `.github/workflows/**` change (none made; live v4 CI unchanged).
- Real GitHub App write calls (handlers not built yet; no key read).
