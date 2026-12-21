# Workflow v5 — C5 notes (in progress)

Date: 2026-12-21. **C5 local part 1 done; the rest of C5 waits on the user.**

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

## Not done yet (needs user, or waits for C7/pilot)

- **CI workflow transition (`.github/workflows/**`):** `CI gate` wrapper job
  (`needs: [PR check, E2E smoke]`, `if: always()`), `merge_group` trigger,
  PR-only base-checkout scope step (`git worktree` at `origin/$PR_BASE_REF`,
  run base `bun scripts/ci-scope-v5.ts`; never run PR-head gate scripts),
  job names unchanged. This is a protected-gate-path change: it needs the
  user-approved `Gate-Change: <reason>` gate-maintenance PR and a drain
  window, so it was not touched while the user sleeps.
- **GitHub write handlers wired to the outbox:** `push_branch` (bundle push
  of `card/<ID>-<slot>`), `create_pr` (reuse one PR per card), `enqueue_pr`
  (`CI gate` green on the exact head + `expectedHeadOid` + approval binding),
  `dequeue_pr` (by PR node id only, no `expectedHeadOid`), `close_pr`,
  `sync_pr`, `accept_card` (merge proof = group head SHA; stale proof never
  auto-accepts). Read-back-before-execute rules from CONTRACT.md; tested with
  a fake GitHub HTTP server.
- **Worker loop and queue logic:** bundle promote pinned SHA, wait loop,
  ejection in `queued`/`landing` (retry once with same epoch/approval, second
  failure → `changes` with owner event), batched GraphQL poller (10 s, 60%
  slow to 20 s, 80% pause new mutations), merge proof checks, sync PR with
  queue-empty sync window, breaker auto-clear, gate-maintenance PR never
  auto-enqueued.
- **Polish items:** Playwright flake metric, post-merge `push` CI decision
  (keep push CI until C1-10/C5 evidence), gate speedups (`--timings`).
- **C5 exit checks that need the real repo:** full gate on PR and merge
  group, 2–5 PR batch landing, first/second ejection, 20-push burst against
  real Actions, measured queue timings and GraphQL/REST cost.

## Not verified

- Real GitHub Actions pacing behavior (fake API and simulated job cap only).
- Any `.github/workflows/**` change (none made; live v4 CI unchanged).
- Real GitHub App write calls (handlers not built yet; no key read).
