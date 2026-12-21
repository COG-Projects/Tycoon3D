# Workflow v5 — C5 notes (in progress)

Date: 2026-12-21. **C5 local parts 1–5 done; the rest of C5 waits on the user or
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

## C5 part 3: runtime wiring (`serve` + App handlers + pacing)

- `packages/coordinator/runtime.ts`: `createGitHubRuntime` reads the App key
  file (contents never logged), builds an `AppTokenManager`, and creates the
  seven outbox handlers over `tokenManager.apiFetch` with `getToken` and
  `defaultGitPush` (both injectable for tests). `push_branch.execute` runs the
  CI pacing guard first and logs `delayed_ms`, `checks`, `alerts` and
  `skipped`; alerts go to the log by default. `tokenState()` exposes the
  sanitized token manager state.
- CLI `serve` flags: `--repo owner/name` (default `COG-Projects/Tycoon3D`),
  `--app-id`, `--installation-id`, `--app-key-file` (all three together or the
  command exits 1), `--dispatch-interval-ms` (default 2000, minimum 200). With
  the App flags, `serve` attaches the handlers to the coordinator and runs a
  single-flight `dispatchOutbox` loop on the interval plus one pass at start;
  dispatch errors and summaries are logged redacted. SIGINT/SIGTERM clears the
  timer and stops the server. Without the App flags, `serve` behaves as before
  and the log says handlers are not attached.
- Tests: `tests/coordinator/c5-runtime.test.ts` (3) with a fake App API: JWT
  mint + token verification + cached token reuse, REST calls carry
  `Authorization: Bearer <installation token>`, the App key PEM never appears
  in logs, `push_branch` waits once under 5 active runs then pushes (and logs
  the delay), and CLI `serve` rejects a partial App config while the usage
  text lists the new flags. Coordinator suite: 145 tests in 25 files pass.
- Not verified: runtime was tested with a fake fetch only; `serve` with the
  real App key has not yet dispatched a live outbox row (real App push/PR
  writes remain untested).

## C5 part 4: queue logic (ejection/retry, merge read-back, stale-head dequeue)

- `packages/coordinator/queue.ts`: `classifyEjection` (`failed_checks` → code
  retry, `checks_timed_out`/`timed_out` → infra, everything else → changes),
  `QUEUE_RETRY_COOLDOWN_MS` (60 s), `INFRA_BACKOFF_MS` (60 s, 5 min, 10 min),
  breaker constants, and `QueueObservation`.
- `core.ts` `applyQueueObservations(observations)` reconciles batched queue
  read-back in one transaction. For each `queued`/`landing` card whose PR has
  an active enqueue/dequeue outbox row in flight, the poller step is skipped
  (the outbox owns it).
  - **Merged PR**: proof requires merged head = approved head = claim head,
    epoch and manifest still bound, and merge commit = `expected_merge_sha`.
    When `expected_merge_sha` is missing (merge happened before its record
    existed), the observed merge commit is adopted once as proof
    (`queue.merge_readback`) and `accept_card` is queued once. A head or
    merge-SHA mismatch emits `merge.proof_mismatch` (board + owner slot) once
    per distinct mismatch and never accepts.
  - **Stale head while queued**: `moveToChangesLocked` clears approval, moves
    the card to `changes`, sets `changes_since`, emits `card.changes` to the
owner slot and board, and adds `dequeue_pr` by PR node id only
    (poller-driven dequeue; no `expectedHeadOid`).
  - **Ejection in `queued`/`landing`** (`RemovedFromMergeQueueEvent.reason`):
    records `last_ejection_reason`/`last_ejection_at`, emits `queue.ejected`.
    - `failed_checks`: first ejection schedules one automatic retry at the
      tail after 60 s with the same epoch/approval/head (`code_retries` 0→1,
      `retry_of_entry`, new `enqueue_pr` row attempt 2, `next_try_at`, event
      `queue.retry_scheduled`; lock and PR kept, no owner event). A second
      `failed_checks` for the same `(card, epoch, head)` moves the card to
      `changes`: approval cleared, lock kept, owner + board `card.changes`
      event with `ejection_reason`, `retry_count`, `before_commit` (run URLs
      and test excerpts are not fetched by the batched poll; fields are
      `null` for now).
    - `checks_timed_out` (infra): keeps the card `queued`, does not charge
      `code_retries`, re-enqueues after backoff 60 s → 5 min → 10 min
      (`infra_retry:<pr_id>`). Three infra failures in 10 min set
      `infra_pause_until = now + 10 min`, emit board `infra.hold`, and pause
      new enqueues with `INFRA_HOLD` until it expires.
    - Manual removal, base conflict, or unknown reason: straight to `changes`
      (no retry), owner + board `card.changes` (with `reason`), and the
      waiting old slot is woken with first refusal.
  - **Merge from enqueue read-back**: `enqueue_pr` completion with
    `result.merged` moves the card `queued → landing`, records the merge
    commit, and queues `accept_card` once (no `queue.enqueued` event).
  - **Gate-maintenance PRs** (`Gate-Change: <reason>` in the PR body held in
    the `create_pr` outbox payload, or `gateMaintenance: true`) are refused by
    `requestEnqueue` with `PR_STATE`; the coordinator never auto-enqueues them.
  - **Rejected `enqueue_pr`** (initial or retry): clears `enqueue_inflight`,
    emits board `queue.enqueue_failed`, and moves a still-queued card to
    `changes` with an owner + board `card.changes` event
    (`ejection_reason: 'enqueue_rejected'`, approval cleared, lock kept), so a
    rejected enqueue can never wedge a card in `queued`. (This also fixes the
    old failure update that wrote a non-existent `pull_requests.last_error`
    column.)
- **Circuit breaker** (`core.ts`): 3 `failed_checks` ejections in 10 min
  across cards, or 2 consecutive failed auto-retries, set `breaker_state =
  open` (`breaker_since`, board `breaker.tripped`, audit). An open breaker
  refuses new enqueues with `BREAKER_OPEN` (423); in-flight entries finish.
  Auto-clear after 10 min with no `failed_checks` ejection (`checkBreaker`,
  also run by every poll tick and every enqueue attempt; board
  `breaker.closed`). Early clear by an online reviewer is CLI
  `breaker clear --db <path> [--by <actor>]` / `clearBreaker(actor)`.
- Tests: `tests/coordinator/c5-queue.test.ts` (11): first ejection retry and
  second ejection to `changes` with owner event; infra backoff 60 s/5 min/
  10 min with no code retry and infra hold; manual ejection wakes the waiting
  old slot; merged read-back via `enqueue_pr`; poller merge before the record
  exists; proof mismatch never accepts and alerts once; stale-head dequeue by
  node id with owner `card.changes`; gate-maintenance PR refused; rejected
  initial and retry `enqueue_pr` end in `changes`; breaker trip/auto-clear/
  early clear; failed auto-retry behavior.

## C5 part 5: batched GraphQL poller, self-cap pacing and `serve` wiring

- `packages/coordinator/queue.ts`: `QUEUE_POLL_QUERY` (one `nodes(ids: $ids)`
  query for all queued/landing PRs: state, merged, head, merge commit,
  `isInMergeQueue`, queue entry, last `RemovedFromMergeQueueEvent`) and
  `parseQueuePollResult`.
- `packages/coordinator/poller.ts`: `QueuePoller`.
  - `pollOnce` calls `coordinator.pollWork()`: queue work → one batched query;
    active reviews (`in_review` card) → no query, next poll 30 s; idle → no
    query, 60 s. GraphQL errors are logged and retried on the next base
    interval without stopping the loop.
  - Self-cap: 3,000 GraphQL points/hour (1 point per batched query). Point
    timestamps persist in `meta.graphql_points`, so a restart keeps the same
    count. At 60% (`POLL_PACE_SLOW_AT`) polls slow to 20 s and
    `rate_limit_state = slow`; at 80% (`POLL_PACE_PAUSE_AT`)
    `rate_limit_state = paused`, `mutations_paused = 1`, board
    `rate_limit.paused`, and one `onAlert` callback; new enqueues fail with
    `RATE_PAUSED` (423) and `selectOutboxRow` skips `enqueue_pr` rows while
    paused (`dequeue_pr` and `accept_card` still dispatch). At the cap
    polling stops (no GitHub call) so the self-cap is never exceeded; when
    the hourly window drops, state returns to normal
    (`rate_limit.resumed`). Poll-only traffic is ~360 points/hour at 10 s, so
    the 60%/80% thresholds are protective headroom for burst calls and future
    GraphQL use; outbox GraphQL mutations are not counted yet.
  - `start`/`stop` run the timer loop; `state()` exposes polls, last poll,
    points and last report. Each tick also calls `coordinator.checkBreaker`.
- `runtime.ts` now exposes `graphql` (`createGitHubRuntime` returns it) over
  the installation token, used by the handlers and the poller.
- CLI `serve`: with the App flags, starts the poller with
  `--poll-interval-ms` (default 10000, min 1000; output field
  `queue_poll_interval_ms`), logs poll summaries/alerts redacted, and stops
  the poller on SIGINT/SIGTERM.
- Tests: `tests/coordinator/c5-poller.test.ts` (9): classifier; query parse
  and latest removal event; one batched query for two PRs applied once;
  cadence (idle/active/queue); self-cap slow/pause/stop/resume, one alert,
  restarted poller keeps the persisted count; paused outbox skips
  `enqueue_pr`; poll tick auto-clears breaker + GraphQL error handling; timer
  start/stop; CLI `breaker clear` and help text. `c5-runtime.test.ts` (+1 =
  4): runtime `graphql` posts over the installation token and help lists
  `--poll-interval-ms`. Coordinator suite: 186 tests in 30 files pass;
  typecheck pass; `cutover:check` 10/10.

## Not done yet (needs user, or waits for C7/pilot)

- **CI workflow transition (`.github/workflows/**`):** `CI gate` wrapper job
  (`needs: [PR check, E2E smoke]`, `if: always()`), `merge_group` trigger,
  PR-only base-checkout scope step (`git worktree` at `origin/$PR_BASE_REF`,
  run base `bun scripts/ci-scope-v5.ts`; never run PR-head gate scripts),
  job names unchanged. This is a protected-gate-path change: it needs the
  user-approved `Gate-Change: <reason>` gate-maintenance PR and a drain
  window, so it was not touched while the user sleeps.
- **Polish items:** Playwright flake metric, post-merge `push` CI decision
  (keep push CI until C1-10/C5 evidence), gate speedups (`--timings`).
- **C5 exit checks that need the real repo:** full gate on PR and merge
  group, 2–5 PR batch landing, first/second ejection, 20-push burst against
  real Actions, measured queue timings and GraphQL/REST cost.
- **Real GitHub write calls** and a real `git push` from a bundle through
  `defaultGitPush` (both unverified; fake ports only).
- **Poller follow-ups deferred:** run URLs and failing-check excerpts in the
  `changes` owner event (the batched poll does not fetch check runs); REST
  self-cap tracking (1,500/hour) is not wired yet; outbox GraphQL mutations
  are not counted in the poller self-cap; the timeline read-back uses the
  latest `RemovedFromMergeQueueEvent` (not filtered by `beforeCommit.oid`);
  sync-PR failure/regenerate transitions from PLAN 5.1 are still open;
  queued → landing detection needs the queue entry state (not applied yet).

## Not verified

- Real GitHub Actions pacing behavior (fake API and simulated job cap only).
- Any `.github/workflows/**` change (none made; live v4 CI unchanged).
- Real GitHub App write calls (handlers not run against GitHub; no key read).
- Queue poller, breaker and self-cap pacing ran against fake GraphQL only;
  no real merge queue, no real GraphQL point measurement, no live `serve`
  run with the App flags after this change.
