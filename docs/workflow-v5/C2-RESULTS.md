# Workflow v5 — C2 results (contract pack and coordinator core)

Date: 2026-12-21. Scope: `packages/coordinator/**` and `tests/coordinator/**`
on a tooling PR under v4 protection. Live `Tycoon3D` protection, rulesets,
`allow_auto_merge`, and the merge queue were not changed. `v5-spike` was not
touched. `scripts/github-protect.ts` was not run. No secrets were read or
written.

**Result: PASS.** The C2 slice table exit tests (PLAN.md section 10) pass:
62 tests in 10 files, 0 failures. `docs/workflow-v5/CONTRACT.md` is the
contract pack; `packages/coordinator/contract.ts` holds the same constants.

## Artifacts

| Item | Value |
|---|---|
| Policy PR | #234 `chore(workflow-v5): allow v5 coordinator package and tests as tooling paths` (merged `2fc0ee4`) |
| C2 PR | Tooling PR `Workflow: tooling` on `workflow/c2-core` (this doc, CONTRACT.md, core, tests, PLAN update) |
| Contract pack | `docs/workflow-v5/CONTRACT.md` |
| Core package | `packages/coordinator/{contract,paths,db,github,bundle,core,server,cli}.ts` |
| Tests | `tests/coordinator/{helpers,paths.test,claims.test,review.test,fence.test,bundle.test,outbox.test,wait.test,server.test,manifest-sync.test,cli.test}.ts` |
| Fixtures | Shared temp bare repo + base repository checkout (`GitFixture`), per-card bundles on a shared base, in-memory `FakeGitHub` handlers for all 7 outbox actions with crash hooks (`SimulatedCrash`) |

## Exit-test matrix (PLAN.md section 10, slice C2)

| # | Exit test | Result | Tests |
|---|---|---|---|
| 1 | 50 racing claims | PASS | `claims > 50 racing claims produce exactly one winner per card and one lock set` (10 workers × 5 cards = 50 attempts, 5 wins, 45 `CARD_STATE`, one lock each) |
| 2 | Double submit | PASS | `claims > double submit of one epoch is idempotent: one PR row, one outbox row, one pair of events`; `server > push, submit and double submit over HTTP...` |
| 3 | Lease expiry returns only `claimed/submitting`; `in_review` keeps lock/state past 10 min | PASS | `claims > claim lease expiry returns only claimed/submitting; in_review, queued and changes keep lock and state`; `claims > claim heartbeat slides the 10 minute lease` |
| 4 | Second coordinator refused; takeover after stale heartbeat fences old writes | PASS | `fence > a second coordinator instance is refused; close releases the lease and the next open gets a new epoch`; `fence > takeover needs a stale heartbeat and fences old writes and dispatch; the new coordinator adopts pending rows`; `outbox > crash after the GitHub effect, then takeover...` |
| 5 | Release/expiry during in-flight push quarantines branch and cannot enqueue | PASS | `claims > release during an in-flight push quarantines the branch, skips enqueue, and the next epoch uses a fresh branch`; `claims > release during a second-epoch push on a changes card keeps locks, closes out, and cannot enqueue`; `claims > push hard abort at 60 s runs on lease expiry and cancels the pending push row` |
| 6 | Void during in-flight enqueue triggers dequeue and never accepts stale head | PASS | `manifest-sync > void during an in-flight enqueue triggers dequeue by PR node id and never accepts a stale head` (dequeue payload has `pr_node_id` only, no `expectedHeadOid`; no `queue.enqueued`; no `accept_card`) |
| 7 | Crash before/after DB commit and before/after GitHub effect for push/PR create/enqueue/dequeue/sync/accept adopts once, no duplicate entry/event | PASS | `outbox > crash before and after the GitHub effect for <action> adopts once, no duplicate effect` (6 actions × 2 modes); `outbox > crash after the GitHub effect, then takeover...`; `outbox > a failed write transaction rolls back atomically...`; `outbox > retryable failure keeps the dedupe key pending and succeeds on the next dispatch` |
| 8 | Stale epoch | PASS | `claims > stale epoch: old claim cannot push, submit, heartbeat or release after a new epoch starts` |
| 9 | Case-insensitive scope conflict | PASS | `claims > multi-path claim is atomic; overlap is rejected with holder details; case-folded conflict`; `paths > glob matching and case-folded overlap` |
| 10 | FIFO review lease, expiry re-queue, takeover | PASS | `review > review lease is FIFO by submit order, exclusive, and takeover supersedes the old lease`; `review > review lease expiry re-queues the card at the front of the unleased queue`; `review > review lease slides 15 minutes with heartbeat but is force-released at the 60 minute max hold` |
| 11 | `changes` counted in WIP; `changes → claimed` net zero | PASS | `claims > changes counts in WIP and changes -> claimed adds no net WIP` |
| 12 | Atomic multi-path claim | PASS | `claims > multi-path claim is atomic; overlap is rejected with holder details; case-folded conflict`; `outbox > a failed write transaction rolls back atomically...` |
| 13 | Sweep single-flight blocks new claims | PASS | `claims > sweep claims are single-flight and the 20-file cap needs sweep` |
| 14 | Scope expansion conflict | PASS | `claims > scope expansion checks conflicts and voids approval; shrinking is free` |
| 15 | Protected gate paths rejected with `GATE_PATH_PROTECTED` | PASS | `claims > protected gate paths are rejected with GATE_PATH_PROTECTED at card creation`; `bundle > protected gate paths in a bundle are rejected with GATE_PATH_PROTECTED`; `paths > protected gate paths match the section 5.9 deny list` |
| 16 | Approval/lease void on any binding change | PASS | `review > approval binds head, scope digest and manifest digest; manifest change and scope change void it`; `manifest-sync > manifest drift pauses enqueues...` |
| 17 | Wait wake triggers in FIFO order | PASS | `wait > two waiting workers are woken in FIFO order, one card each`; `wait > wait times out with no events, then delivers card.claimable after request changes`; `claims > first refusal: only the online waiting old slot can claim for 5 minutes` |
| 18 | Bundle validation rejects bad SHA, scope, non-fast-forward, oversize, symlink/submodule, duplicate idempotency | PASS | `bundle >` all 8 tests (valid; bad SHA/wrong base/garbage; out-of-scope, non-ancestor, non-fast-forward; oversize 25 MiB cap; symlink/submodule; protected path; core push idempotency/head/owner; per-card scope) |

Additional C2 checks outside the 18 rows: `paths.test.ts` (8 tests:
fold/validate/glob/digest/scope coverage/contract constants), `server.test.ts`
(health open, protocol 426, auth 401, idempotency replay, error envelope,
usage rows), `cli.test.ts` (slot-token add/rotate/revoke with hash-only
storage, doctor, gate-approve protected-files-only + drain window, takeover
after close), `manifest-sync.test.ts` (enqueue preconditions, sync window
waits for the queue to drain, merge proof mismatch vs exact match).

## Commands run

- `bun test tests/coordinator/` → 62 pass, 0 fail, 10 files (final run after
  the last test addition; the outbox file was re-run alone after adding the
  rollback test: 9 pass).
- `bun run cutover:check` → see handoff log entry (docs-active-clean and
  budgets checked before landing).
- Focused existing tests: `tests/scripts/policy.test.ts` (from #234, passed;
  25 pass together with the ci-scope tests in that PR).

## Deviations and notes (implementation choices, not gaps)

1. Transport error codes added to the PLAN section 6 list and documented in
   CONTRACT.md section 5: `CARD_STATE` 409, `UNAUTHORIZED` 401,
   `PROTOCOL_MISMATCH` 426, `INVALID_REQUEST` 400, `NOT_FOUND` 404,
   `IDEMPOTENCY_MISMATCH` 409 (reserved).
2. `expandScope` is allowed only while the claim is `claimed` or `submitting`.
   Scope change while `in_review` is `CARD_STATE`, so an approval can never
   survive a scope change by construction. The void-on-scope-change branch in
   `expandScope` remains for pre-submit binding cases; the test asserts the
   structural rule.
3. `voided` on `pull_requests` is a flag (0/1), not a counter.
4. `dequeue_pr` dedupe key includes the claim epoch
   (`dequeue:<pr_node_id>:<epoch>`); the payload has only `pr_node_id`,
   `pull_request_id`, `card_id`, `epoch` (C1-18).
5. HTTP idempotency stores business 4xx responses under the key (same key →
   same response); 5xx are not stored. `api_usage` is best-effort.
6. `claimReview` FIFO order is `(review_rank, submitted_at, id)`; a requeued
   card gets rank 0 and goes to the front.
7. Outbox retry: `retry` keeps the row `pending` with backoff
   `[5s, 15s, 60s, 300s]`; `rejected` marks the row `failed` and rolls back
   the linked in-flight flag/event. The FakeGitHub `failOnce` test asserts
   one failed attempt plus one successful retry (2 handler calls, one effect).
8. `claimCard` rejects a stale-epoch end (`STALE_EPOCH`) only when a newer
   active claim exists for the card; otherwise the old claim is not owner of
   the current round (`CARD_STATE`).
9. Expected merge SHA is supplied by the `enqueue_pr` handler result
   (`expected_merge_sha`); the fake computes a deterministic stand-in. C5
   handlers must fill it from the queue entry/merge-group head (C1-07/C1-10).

## What C2 did not check (kept for C4–C6 / C7)

- Real GitHub App handlers, token refresh/revoke, and GraphQL/REST calls (the
  C2 outbox tests use fake handlers with the same read-back/execute contract).
- Real HTTP server process, TLS, and loopback `serve` loop under load; the
  server tests call the Fetch-style handler in-process.
- Multi-process concurrency on one SQLite file (claims/holders are exercised
  in one process with `BEGIN IMMEDIATE`; WAL + `busy_timeout` are set for
  the host in C4).
- Card import, `cards.lock.json`, CI workflow/scope changes, queue group
  tooling, backups, PC onboarding, and the live cutover.
- CI on the C2 PR itself was checked after opening the PR (see handoff log).
