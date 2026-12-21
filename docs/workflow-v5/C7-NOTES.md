# Workflow v5 — C7 notes (prompts, role docs, and reviewer tooling)

Date: 2026-12-21. **Local pre-pilot slices only; v5 is not live and the v4 docs
remain active until C7 cutover.**

## Done in the docs slice

Prepared v5 worker/reviewer docs under `docs/agents/` without replacing the
live v4 prompt/role files:

- [roles/worker-v5.md](../agents/roles/worker-v5.md): worker slot start, fail-closed
  config, event-driven card wake, worker loop and fresh worktrees, focused
  tests, submit/`changes` loop, scope and gate-path rules, cleanup.
- [roles/reviewer-v5.md](../agents/roles/reviewer-v5.md): reviewer slot start,
  FIFO review lease, review packet, verdict binding, 3-round redefine rule,
  non-locking pool work, queue/breaker/gate exceptions.
- [prompts/account-worker.md](../agents/prompts/account-worker.md) and
  [prompts/account-reviewer.md](../agents/prompts/account-reviewer.md):
  paste-ready templates in the v4 prompt style.
- [prompts/first-message-v5.md](../agents/prompts/first-message-v5.md): v5
  first-message lines, default roster, setup and checklist.
- [roles/README.md](../agents/roles/README.md): index section that marks the
  v5 files as prepared for C7 and keeps v4 active for now.

These docs follow PLAN sections 5.3–5.6, 9, 11.1 step 9 and 13 (docs and
prompts rewrite at C7), plus the project-skills carry-over from section 13.1.
No live protection, rulesets, queue, GitHub App or runtime state changed.

## Done in the reviewer tooling slice

Closed the four reviewer gaps from the first C7 notes list:

- **Reviewer CLI, loop, and wake.** Added
  `packages/coordinator/reviewer-loop.ts` (`ReviewerLoop`,
  `ReviewerClientPort`, `parseReviewerVerdict`, `ReviewerLoopError`) and CLI
  `reviewer wait|packet|run`. The loop sends slot session heartbeats, waits
  for review events, claims FIFO, reads the packet, heartbeats the 15-minute
  review lease (capped at 60 minutes) while the review command runs, and
  applies `approve` or `changes` with a consolidated note. `reviewer run`
  runs the review command asynchronously in the `--repo` working directory
  (default: current directory), so lease/session heartbeats keep firing while
  it works and an abort kills it; it passes the packet as a temp
  `V5_PACKET_FILE` outside the repo and a `V5_VERDICT_FILE`, and the review
  command writes `{ "verdict": "approve" }` or
  `{ "verdict": "changes", "note": "..." }`. The loop waits for
  `review.available` or a wait timeout before claiming (it does not claim on
  startup or unrelated events) and fails closed on a wrong-role `NOT_OWNER`
  instead of parking. A new review is claimable only after its PR is open;
  `claimReview` returns `CARD_STATE` while the PR is `opening`. The coordinator now emits
  `review.available` and wakes the oldest eligible waiting reviewer when a new
  unleased review's PR is open (`create_pr` complete), on review lease expiry,
  and when a reviewer heartbeats while parked; a reviewer that calls `wait`
  while a non-exclusive review is ready gets `review.available` immediately,
  while its own exclusive re-review parks it as online and waiting. Failure
  to heartbeat the review lease fails with `LEASE_LOST`; failure of the slot
  session heartbeat fails with `SESSION_LOST`; no verdict is applied after
  either failure.
- **Review packet endpoint.** Added `GET /v5/reviews/:id/packet` and
  `CoordinatorClient.getReviewPacket(reviewId)`; only the reviewer holding
  the active review can read it (`NOT_OWNER` otherwise). The packet binds
  `(card, claim, epoch, head SHA, scope digest, manifest digest)`, lists card
  write paths and acceptance criteria (plus the definition from
  `docs/backlog/<ID>.md`), worker evidence from the `create_pr` outbox
  payload, a scope-check result (changed files vs write paths, protected gate
  paths, scope digest recomputed from write paths against the stored card
  digest and review binding), PR diff files, and CI check runs. Remote reads
  use the coordinator's GitHub App installation through
  `createGitHubReviewReader` (wired in `runtime.ts` and `serve`); the reader
  pins the diff to the review's head SHA (a moved PR head fails the diff
  read), paginates PR files and check runs up to 10 pages each, and reports
  truncation. All free text is labelled untrusted, redacted with
  `redactSecrets`, and clipped. A missing or failing reader returns a partial
  packet with `available: false` and redacted errors; losing the review lease
  during remote reads fails closed with `LEASE_EXPIRED`.
- **Re-review first refusal.** `claimReview` now gives the reviewer who
  requested changes a 5-minute exclusive re-review window from the new
  claim's `submitted_at`, only when that claim has no review row yet, the
  card is the oldest unleased review (FIFO), and the old reviewer is online
  and waiting. Other reviewers get `NOT_OWNER` with `old_slot` and
  `exclusive_until`; a claim without `card_id` skips the reserved oldest
  review and takes the next unreserved review, or gets `NOT_OWNER` if none
  exists. When the old reviewer is offline, busy, or not waiting, or the
  window ends, any reviewer can claim.
- **No-reviewer-online alert.** Added `checkReviewAlerts` and `maintenance`
  in the coordinator core. When zero reviewer slots have a fresh 60-second
  session heartbeat and an unleased `in_review` card has waited more than 5
  minutes (from `submitted_at`, or from the last review expiry for a requeued
  review), the coordinator emits board event `review.no_reviewer`, writes an
  audit row, and records `meta.review_no_reviewer:<claim_id> = 1` once. The
  alert never changes card state or locks; claiming the review clears the
  marker, so a later requeue can alert again after another 5 minutes.
  `status().reviews` adds `online_reviewers` and `no_reviewer_alerts`.
  `serve` runs a 1-second maintenance tick, and each queue poll tick runs
  maintenance before polling.

Review wait fails closed on SIGINT/abort (the long-poll request carries the
abort signal), and the loop's session-loss path also stops a parked wait
promptly. The review command is spawned asynchronously so the lease heartbeat
cannot stall behind it; abort kills the command tree (taskkill on Windows).

Tests: `tests/coordinator/c7-reviewer.test.ts` (19 tests, including PR-open
gating, wrong-role fail-closed and CLI heartbeat-during-command checks).

## Done in the chat worker helper slice

Closed the chat worker gap so a chat slot can claim and finish cards without
a `--work-cmd` script:

- **Chat worker helper.** Added `packages/coordinator/worker-chat.ts`
  (`ChatWorker`, `heartbeatWorker`) and CLI
  `worker heartbeat|claim|submit|release`. Commands are stateless one-shot
  calls over `CoordinatorClient`; the coordinator stays the only source of
  truth and each claim worktree is named from card, epoch and claim id.
  - `worker wait` now sends a slot session heartbeat before it parks, so the
    coordinator can wake a chat slot that is waiting for a card.
  - `worker claim` refreshes the session heartbeat, claims the card, resolves
    the base commit and branch (`--base-ref`, else `main`), creates a fresh
    worktree, and prints JSON with `claim_id`, `epoch`, `branch`,
    `base_branch`, `worktree`, `base_sha`, `scope`, `lease_expires_at` and
    the `V5_*` env map. It refuses with `WORKTREE_EXISTS` while the slot
    already has a claim worktree on disk (`WorkerWorktrees.pending()`), so a
    second claim cannot overwrite unfinished work. If worktree preparation
    fails after the claim, the helper releases the claim and removes the
    partial worktree.
  - `worker heartbeat [--claim <id>]` refreshes the slot session (60 s
    online window) and, with `--claim`, the sliding 10-minute claim lease.
    A chat runs it between edits and before long test runs.
  - `worker submit` checks the worktree branch, a clean tree and a commit on
    top of the base (explicit `--base-sha` from the claim output, else the
    merge-base with the base branch), refreshes both heartbeats, creates and
    uploads the bundle, waits for `claim.pushed` (fails on `claim.push_failed`,
    lease end, mismatched head or timeout), calls submit with title, optional
    body/body-file and `base_branch` (`--base-ref`, else `main`, so the PR
    targets the same base as the claim), and removes the claim's worktree. It
    snapshots the event cursor before the push so earlier events for the same
    claim cannot decide the attempt; a deduplicated push reads its queued,
    pushed or failed event from history, so a retry after a failed submit call
    reuses the finished push and a new commit retries a failed push. If the
    claim heartbeat returns `CARD_STATE`, submit retries the idempotent
    `submitClaim` for the same head: a previous submit that committed with a
    lost response returns `dedupe: true` and succeeds; any other state fails
    closed with `LEASE_LOST`. On failure the claim and worktree stay in place
    so the chat can fix a dirty tree, missing commit or scope violation and
    retry; a lost lease is cleared with `worker release`.
  - `worker release` releases the claim and removes that claim's worktree
    only (`WorkerWorktrees.removeClaim`, other claim worktrees are kept); when
    the claim already ended (expired, released or superseded) it reports
    `already_ended: true` and still removes the worktree. Other release
    errors leave the worktree untouched. `worker reconcile` still removes
    leftover worktrees by hand, but it never releases a live claim: use
    `worker release` to end a claim.
  - `worker claim`, `worker submit` and `worker release` validate the roster
    slot role and PC when `--roster` is given. The CLI prints coded
    `WorkerLoopError` and `ClientConfigError` codes in its stderr JSON
    instead of `INTERNAL`.
- Tests: `tests/coordinator/c7-worker-chat.test.ts` (5 tests: full chat
  claim/heartbeat/submit flow with worktree guard, dirty/no-commit refusals
  and PR title/body, including a non-main `--base-ref` PR target; missing
  worktree and scope-violation recovery with release; push-failure and
  lease-loss fail-closed paths; submit retry after a failed submit call, a
  lost submit response (server committed) and a rejected push with a new
  commit; live CLI flow for wait/claim/heartbeat/submit/release and roster
  rejection).

The helper keeps the worker loop rules: one claim at a time (the on-disk
worktree guard; do not run `worker reconcile` while a claim is live), fresh
worktree, no local fallback, no direct GitHub use, and protected gate paths
stay out of card scope.

## Gaps still open before the pilot

The prompts describe the target v5 workflow. Do not start live v5 chats from
them until these remaining local gaps are closed or the prompts are adjusted:

1. **Unlock-first ordering.** `nextClaimableForSlotLocked` orders by
   `created_at ASC, id ASC`, not unlock count. PLAN section 5.5 wants
   unlock-first ordering among conflict-free claimable cards. The worker docs
   describe the current order and mark this as a gap.
2. **Reviewer pool-work tooling.** There is no coordinator route or CLI for
   card authoring, splitting, proposals or accepted-work audits. The reviewer
   docs keep that work as the target role but mark the tooling as unwired.
3. **Live docs swap.** `AGENTS.md`, `docs/agent-protocol.md`,
   `docs/GIT_WORKFLOW.md`, `docs/agents/roles/README.md`,
   `docs/agents/ownership.md`, `docs/agents/missions.md` and
   `docs/agents/prompts/first-message.md` still describe v4 and stay that way
   until C7 cutover step 9. Do not delete the v4 role/prompt files before the
   swap.
4. **User-gated C7 steps still open:** copy the newest backup to PC2,
   gate-manifest approval after the transition workflow, gate-maintenance PR
   (`Gate-Change:`), live ruleset apply, pilot decisions. This slice stops
   before all of them.
