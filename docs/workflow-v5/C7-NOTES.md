# Workflow v5 — C7 notes (prompts, role docs, and reviewer tooling)

Date: 2026-12-21. **Cutover in progress: transition workflow and `v5-main`
ruleset are live; the live docs swap is done (AGENTS.md and role index now
describe workflow v5); the v5 coordinator `serve` is running on PC1.**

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

## Done in the pilot-readiness slice

Closed the two remaining local pre-pilot gaps and four runtime gaps found
while preparing the 2-PC pilot:

- **Unlock-first ordering.** `nextClaimableForSlotLocked` keeps the slot's own
  `changes` card inside the 5-minute first-refusal window first, then picks
  the conflict-free claimable card with the highest unlock count
  (non-accepted cards listing it in `deps`), ties by creation time then card
  ID. The pool report uses the same order for ready cards.
- **Reviewer pool work.** New `packages/coordinator/pool.ts`
  (`renderCardContent`, `validateDraftContent`, `unlockCounts`,
  `buildLockText`) and `card_drafts` / `card_audits` tables. Coordinator
  methods and HTTP routes (reviewer slots only): `poolReport`, `listDrafts`,
  `getDraft`, `proposeCard`, `approveDraft`, `rejectDraft`, `withdrawDraft`,
  `splitCard`, `auditAccepted`, `requestPoolSync`; client methods and CLI
  `reviewer pool report|drafts|show|propose|approve|reject|withdraw|split|audit|sync`.
  Proposals are validated with the v5 definition and authoring rules
  (`GATE_PATH_PROTECTED`, `SCOPE_VIOLATION`, `INVALID_REQUEST`). Splits block
  a ready/blocked card (`redefinition_required = 1`) and create replacement
  drafts; accepted cards are audited with `ok`/`follow_up` plus an optional
  follow-up draft.
- **Card sync PR.** `requestPoolSync` queues one `board/cards-sync` PR for all
  approved drafts with a rebuilt `cards.lock.json` (when every card row has a
  hash). The `sync_pr` handler with `files` creates the commit through the Git
  Data API, opens a marker PR, waits for PR-head `CI gate` (Actions app),
  enqueues, and read-back adopts a merged or queued marker PR. The poller
  watches the sync PR node; a merge proof completes the sync (new `ready`
  cards, drafts `synced`, `sync_state = idle`, waiting workers woken). One
  `failed_checks` retry is allowed; a second ejection, other reason, handler
  rejection or 30-minute timeout blocks the sync and cancels its outbox rows.
  From `blocked`, reviewers replace drafts and sync again.
- **Automatic enqueue.** New `packages/coordinator/enqueue-driver.ts`
  (`EnqueueDriver`, `createGitHubCheckGateReader`, `CheckGateReader`);
  `Coordinator.approvedAwaitingEnqueue()` lists approved `in_review` cards
  whose PR is open and has no queue entry. `serve` starts the driver with the
  App handlers (`--enqueue-interval-ms`, default 15000, min 1000); it reads
  the PR-head `CI gate` check run and calls `requestEnqueue` only when green
  on the exact approved head.
- **v4 card/state import.** New `packages/coordinator/import.ts`
  (`planCardImport`, `importCardsIntoDb`) and CLI
  `import --db <path> --dir <backlog> --state <state.json> [--lock <lock>] [--git-dir <dir>] [--dry-run] [--allow-lock-drift]`.
  Needs an empty DB and a `--state` file; maps `accepted`/`ready`/`blocked`
  (missing = `ready`) and refuses other statuses; refuses lock drift unless
  `--allow-lock-drift`; `--dry-run` uses an in-memory DB (no file created);
  force-blocks open cards with protected, invalid, duplicate,
  forbidden-prefix, case-collision or wide-card (`NEEDS_SWEEP`) authoring
  issues (`redefinition_required = 1`); imports accepted cards as-is.
  Forbidden globs stay warnings and do not block import.
- **Audit fixes.** Sync PR bodies start with `Workflow: tooling`; card PR
  bodies get a `Card: <ID> — <title>` first line when the worker body has
  none; sync branch updates use `force: true`; a blocked queued sync PR gets
  a `dequeue_pr` row; `sync_pr` only dispatches while `sync_state = 'pending'`;
  outbox results never touch a row cancelled mid-flight.
- **Docs and pilot setup.** New `PILOT-NOTES.md` (2-PC 10-chat runbook) and
  `pilot-roster.json` (pc1 `taskmaster-a1` + `agent-a1..a4`; pc2
  `taskmaster-b1` + `agent-b1..b4`). Prompts and roles updated for
  unlock-first order, the pool CLI and the 2-PC roster.

Tests: `c7-pool.test.ts` (6), `c7-enqueue.test.ts` (7), `c7-import.test.ts`
(3); coordinator suite 226 tests in 35 files pass (235 with docs contract);
typecheck pass; `cutover:check` 10/10.

Merged as PR #257 (`2c7cb52`) on 2026-12-21 after CI green; audit fixes
included (see above). Transition gate-maintenance PR #258 merged as `4c573de`
on 2026-12-21 after explicit user approval (only `.github/workflows/ci.yml`
and `packages/board/policy.ts`). Before merge, `CI gate` was limited to
`pull_request`/`merge_group` so push/manual runs (where `PR check` is skipped)
do not fail. CI on the PR passed `PR check` (base-worktree scope step),
`E2E smoke` and `CI gate`. Push CI on `main` after merge: `Full check (main)`
and `E2E smoke` pass; `PR check` and `CI gate` skipped. `merge_group` CI verified
on the first queued PR #261 (run 50896008185) and on #263/#264; merge queue
squash merges worked.

Cutover progress 2026-12-21: v4 drained/frozen with rollback JSON saved
(`~/.tycoon3d/cutover/`); fresh DB `coordinator-v5.db` imported (408 cards:
369 accepted, 27 ready, 12 blocked, 11 forced blocked); gate manifest
approved (32 paths, digest
`821a87c3b1aed95ae3a926fd5af6c3d96e8574b463023d475032c040bbd4805a`); ruleset
`v5-main` (id `30155374`) applied; classic protection deleted on `main` and
`workflow/v4`; 0 open PRs. Live `merge_group` CI and queue verified: docs PR
#261 (`28728af`, first queued PR, merge_group run 50896008185), tooling PR
#263 (`e432e09`, fixed C3 tests that hardcoded 408 cards) and sync PR #264
(`1bbaa95`) all merged through the merge queue. Steps 8–10 done: 10 slots and
client files under `~/.tycoon3d/cutover/` (no tokens in the repo); PC2 bundle
delivered and PC2 reported setup good; coordinator `serve` running on PC1
(`https://192.168.178.101:5185`, instance `pc1-coord`, epoch 1, 15 s enqueue,
60 s backups verified). Pool health: 11 blocked `redefinition_required`
cards split into 20 approved drafts; sync run 1 PR #262 failed CI because of
the 408-card test baseline and blocked (closed and superseded; one failed
outbox row kept as history); sync run 2 PR #264 merged: drafts synced 20,
369 accepted, 47 ready (all claimable), 12 blocked (11 split originals +
QA-051), sync idle, max independent ready set 24. User decision 2026-12-21:
baseline and pilot are 1 h each (instead of 2 h). Ready for the 1 h baseline.

## Gaps still open before the pilot

**Closed 2026-12-24:** both pilots are complete (pilot 1 and pilot 2
records in `PILOT-NOTES.md` sections 7 and 8). The live docs are v5 only:
gate-maintenance PR #379 archived the v4 role and prompt files, rewrote the
active v4 docs and made `tests/architecture/docs-contract.test.ts` v5-only;
the gate manifest was re-approved at digest `748d6e4d…` (32 paths). The
history below is kept as written.

1. **Live docs swap (done).** `AGENTS.md` and `docs/agents/roles/README.md`
   now describe workflow v5 and point at the v5 role/prompt files. Landed
   2026-12-22 in three manual PRs: gate-maintenance #292 (`3f021d0`, the
   docs-contract test accepts v4 and v5 AGENTS.md) and #294 (`c788f2f`, the
   docs-budgets cutover test appends the full AGENTS.md budget), plus this
   tooling docs PR; the gate manifest was re-approved at digest
   `924d6fc044306a40d41e44c468e6010186f658b32592601eabb2df7bd11d1815`. Legacy v4
   files remain for reference until cleanup; `docs/agent-protocol.md`,
   `docs/GIT_WORKFLOW.md`, `docs/agents/ownership.md`,
   `docs/agents/missions.md` and `docs/agents/prompts/first-message.md` still
   describe v4 and are updated in the v4 cleanup step.
2. **Remaining C7 pilot steps:** 1-agent baseline (1 h), 2-PC 10-chat pilot
   (1 h), then the live docs swap and old v4 branch/runtime cleanup. Done
   2026-12-21: drain/freeze v4 + rollback JSON, fresh DB import, gate-manifest
   approval, live ruleset apply, classic protection delete, first live
   merge-queue/`merge_group` merges (PRs #261, #263, #264), slots + 10 client
   files, PC2 bundle, coordinator start on PC1, pool health (20 replacement
   drafts synced; 47 ready, all claimable; max independent ready set 24).
   Backup copy to PC2 is done; pilot setup: 2 PCs, 1 Freebuff client per PC,
   10 chats (2 reviewers + 8 workers). Ready to start the baseline; see
   `PILOT-NOTES.md`.
