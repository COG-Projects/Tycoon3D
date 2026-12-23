# Workflow v5 — contract pack (C2)

Status: **C2 contract pack and coordinator core implemented** in
`packages/coordinator/**`, tests in `tests/coordinator/**`. Protocol version
`5.0`; schema version `1`. Live `Tycoon3D` stays on v4; nothing in this pack
touches live protection, rulesets, or the merge queue.

Code and this document must stay in sync. `packages/coordinator/contract.ts`
holds the constants (states, transitions, limits, error codes, protected
paths, outbox actions); this file is the human-readable contract that C4/C5
implement against (GitHub App handlers, coordinator host, worker client).

Not in C2 (later slices): real GitHub App handlers and token minting (C4/C5),
worker/client app (C4/C5), ruleset/queue tooling (C4), backups (C4), card
import (C3), CI workflow changes (C5). C2 proves the rules and the crash-safe
engine with fake GitHub handlers.

C3 adds card definitions, `cards.lock.json`, freeze/authoring rules, the CI
scope helper v5, and the conflict report: see `docs/workflow-v5/CARDS.md`.
The card file format, lock, freeze rules, and authoring issue codes are
documented there; sections 1–11 below stay the core contract.

C4 adds secret redaction, App auth (JWT, token cache/renew/revoke, key
rotation), encrypted backups and restore, gate-manifest ref checks, host
hardening (TLS rule, per-source auth backoff), ruleset/queue tooling, and the
fail-closed client (`packages/coordinator/client.ts`): see
`docs/workflow-v5/C4-RESULTS.md`.

## 1. Card states and transitions

States: `blocked`, `ready`, `claimed`, `submitting`, `in_review`, `queued`,
`landing`, `accepted`, `changes`. `accepted` is final. WIP states (counted
against the cap of 20): `claimed`, `submitting`, `in_review`, `queued`,
`landing`, `changes`.

| From | To (allowed) |
|---|---|
| `blocked` | `ready` |
| `ready` | `blocked`, `claimed` |
| `changes` | `claimed`, `blocked` |
| `claimed` | `submitting`, `ready`, `changes`, `blocked` |
| `submitting` | `in_review`, `ready`, `changes`, `blocked` |
| `in_review` | `queued`, `changes`, `blocked` |
| `queued` | `landing`, `changes` |
| `landing` | `queued`, `accepted`, `changes` |

Any other transition throws. `claim.state` mirrors the active round:
`claimed`, `submitting`, `in_review`, `queued`, `landing`, `changes`
(awaiting a new epoch), or ended (on `accepted`, release/expiry, redefine, or
superseded). A card in `changes` keeps its locks; a card in `blocked` does
not hold locks.

Review rounds: round 1 and 2 of `request-changes` move the card to `changes`
(lock kept). Round 3 or later blocks the card (`redefinition_required = 1`),
releases its locks, and ends the claim (`claim.state = 'redefine'`).

## 2. Leases and limits

| Constant | Value | Meaning |
|---|---|---|
| `CLAIM_LEASE_MS` | 10 min | Claim lease, only in `claimed` / `submitting`; ends atomically at submit |
| `CLAIM_HEARTBEAT_MS` | 60 s | Claim heartbeat interval (client); the chat lease keeper (`worker watch`) beats every 30 s (half this) so the 60 s slot session stays online |
| `CLAIM_WARN_MS` | 2 min | Client warning before expiry |
| `PUSH_HARD_ABORT_MS` | 60 s | In-flight push with no completion is aborted on lease sweep |
| `REVIEW_LEASE_MS` | 15 min | Review lease, slides with heartbeat |
| `REVIEW_MAX_HOLD_MS` | 60 min | Max hold from `lease_started_at`; heartbeat cannot extend past it |
| `FIRST_REFUSAL_MS` | 5 min | Exclusive claim window for the old slot when it is online and waiting |
| `SLOT_ONLINE_MS` | 60 s | Slot counts as online if its session heartbeat is younger than this |
| `MAX_IN_FLIGHT` | 20 | WIP cap checked at claim time (includes `changes`) |
| `MAX_SCOPE_FILES` | 20 | Scope cap per card (folded, unique paths) |
| `BUNDLE_MAX_BYTES` | 25 MiB | Bundle size cap, checked before git runs |
| `COORDINATOR_STALE_MS` | 30 s | Takeover requires a heartbeat older than this |
| `MAX_CODE_RETRIES` | 1 | One automatic code retry per `(card, epoch, head SHA)` |
| `SYNC_WINDOW_TIMEOUT_MS` | 30 min | Sync window timeout (for C5 poller) |
| `OUTBOX_BACKOFF_MS` | 5 s, 15 s, 60 s, 300 s | Retry backoff by attempt (last value repeats) |

## 3. Data model (SQLite, schema v1)

SQLite in WAL mode, `foreign_keys = ON`, `busy_timeout = 5000`. Every write
runs in one `BEGIN IMMEDIATE` transaction and asserts the coordinator epoch
and instance before it writes (`COORDINATOR_FENCED` otherwise). DDL lives in
`packages/coordinator/db.ts`.

| Table | Key columns and constraints |
|---|---|
| `meta` | `key`, `value`: `schema_version`, `protocol_version`, `coordinator_epoch`, `coordinator_instance`, `coordinator_heartbeat`, `gate_manifest_digest`, `gate_manifest_status` (`ok` / `drift`), `sync_state` (`idle` / `pending` / `queued` / `merged` / `blocked`), `breaker_state` (`closed` / `open`), `breaker_since`, `breaker_last_ejection`, `breaker_ejections` (JSON timestamps), `breaker_failed_retries`, `infra_events` (JSON timestamps), `infra_pause_until`, `infra_retry:<pr_id>`, `rate_limit_state` (`normal` / `slow` / `paused`), `mutations_paused` (`0` / `1`), `graphql_points` (JSON poll timestamps), `merge_mismatch:<pr_id>`, `sweep_in_flight`, `review_requeue_counter`, `review_no_reviewer:<claim_id>` (`1` while an unleased review has alerted; cleared on claim), `sync_pr_info` (JSON of the active card-sync PR: run id, draft ids, files, marker, PR node/number/url, head SHA, queue entry, expected merge SHA, retries, payload; cleared on merge) |
| `cards` | `id` PK, `title`, `revision`, `hash`, `status`, `deps` (JSON), `scope` (JSON), `scope_digest`, `epoch_counter`, `sweep`, `redefinition_required`, `review_round`, `changes_since`, `needs_fresh_branch`, timestamps |
| `card_scopes` | `(card_id, folded_key)` PK, `path` (display path) |
| `slots` | `id` PK, `pc`, `account`, `role` (`worker` / `reviewer`), `token_hash` UNIQUE (SHA-256 hex only), `token_epoch`, `revoked`, `session_heartbeat`, `live_note`, `created_at` |
| `claims` | `id` PK, `card_id`, `slot_id`, `epoch`, `state`, `branch`, `base_branch`, `base_sha`, `head_sha`, `pushed_head_sha`, `reviewed_head_sha`, `lease_prior_state`, `lease_expires_at`, `push_inflight`, `push_started_at`, `voided`, `quarantined`, `fence_epoch`, `submitted_at`, `review_rank`, `pr_number`, timestamps, `ended_at`; UNIQUE `(card_id, epoch)`; partial UNIQUE index `claims_one_active (card_id) WHERE ended_at IS NULL` |
| `locks` | `folded_key` PK, `path`, `card_id`, `claim_id`, `epoch`, `created_at`; one row per locked folded path (case-folded uniqueness) |
| `reviews` | `id` PK, `card_id`, `claim_id`, `epoch`, `reviewer_slot`, `state` (`active` / `done` / `expired` / `taken_over`), `lease_started_at`, `heartbeat_at`, `lease_expires_at`, `head_sha`, `scope_digest`, `manifest_digest`, `verdict` (`approved` / `changes_requested`), `note`, `archived`, timestamps |
| `pull_requests` | `id` PK, `card_id`, `epoch`, `claim_id`, `pr_number`, `pr_node_id`, `url`, `head_branch`, `head_sha`, `base_branch`, `state` (`opening` / `open` / `queued` / `merged` / `closed` / `superseded`), `pinned_head_sha`, `reviewed_head_sha`, `approved_head_sha`, `approved_epoch`, `approved_scope_digest`, `approved_manifest_digest`, `approved_by`, `approved_at`, `group_head_sha`, `expected_merge_sha`, `merge_commit_sha`, `merged_commit_sha`, `queue_entry_id`, `queue_entry_state`, `enqueue_inflight`, `queue_attempts`, `code_retries`, `last_ejection_reason`, `last_ejection_at`, `retry_of_entry`, `next_retry_at`, `last_error`, `voided`, timestamps |
| `queue_groups`, `queue_group_prs` | Group head SHA, base SHA, member PR ids (schema present for C5 queue reconciliation) |
| `outbox` | `id` PK, `action`, `dedupe_key` UNIQUE, `payload` (JSON), `state` (`pending` / `in_flight` / `done`), `attempts`, `next_try_at`, `in_flight_at`, `fence_epoch`, `last_error`, `result`, timestamps |
| `events` | `seq` PK AUTOINCREMENT, `target` (`board`, `slot:<id>`, `sync`, `queue`), `type`, `payload` (JSON), `created_at` |
| `slot_cursors` | `slot_id` PK, `last_seq` |
| `audit_log` | `id` PK, `at`, `actor`, `action`, `card_id`, `details` |
| `api_usage` | `id` PK, `at`, `slot_id`, `method`, `path`, `status` |
| `gate_manifest` | `path` PK, `sha256`, `approved_by`, `approved_at` |
| `sync_runs` | `id` PK, `state` (`pending` / `queued` / `merged` / `blocked` / ...), `attempts`, `started_at`, `timeout_at`, `head_sha`, `digest`, `merge_commit_sha`, `updated_at` |
| `idempotency` | `(slot_id, route, key)` PK, `status`, `response`, `created_at` (HTTP mutation replay cache) |
| `card_drafts` | `id` PK AUTOINCREMENT, `card_id`, `content` (card file bytes), `sha256`, `scope_digest`, `state` (`proposed` / `approved` / `rejected` / `synced` / `withdrawn`), `author_slot`, `reviewer_slot`, `split_of`, `note`, `review_note`, `sync_run_id`, timestamps (reviewer pool-work drafts, C7) |
| `card_audits` | `id` PK AUTOINCREMENT, `card_id`, `reviewer_slot`, `verdict` (`ok` / `follow_up`), `note`, `follow_up_card_id`, `at` (accepted-work audits, C7) |

One active PR row per `(card, epoch)`; `prRowByClaim(claimId)` / `getPr(cardId)`
resolve the latest PR row for a card. Old PR rows are marked `superseded`
with a `close_pr` outbox row when an epoch is replaced.

## 4. HTTP API

`createApp(coordinator)` returns a Fetch-style handler; `cli.ts serve` binds
to loopback only (`127.0.0.1`, `::1`, `localhost`) and refuses anything else.

Headers on every route except `GET /v5/health`:

- `x-v5-protocol: 5.0` — missing or different → `426 PROTOCOL_MISMATCH`.
- `Authorization: Bearer <slot token>` — missing or wrong → `401 UNAUTHORIZED`.
- `Idempotency-Key` on every non-GET route — missing → `400 INVALID_REQUEST`.
  The first response (status < 500) is stored per `(slot, route key, key)`
  and replayed later with `x-idempotent-replay: 1`. Errors ≥ 500 are not
  stored; business errors (4xx) are stored under the key so the same key
  cannot produce a different result.

Envelope: `{ "ok": true, "result": ... }` or
`{ "ok": false, "error": { "code", "message", "details"? } }`. Every request
writes one best-effort `api_usage` row.

| Method and path | Auth | Body / headers | Result |
|---|---|---|---|
| `GET /v5/health` | open | — | protocol, epoch, instance id, status summary |
| `GET /v5/status` | any slot | — | coordinator epoch, sync state, breaker, manifest status, counts, cards/WIP status, `reviews.online_reviewers` and `reviews.no_reviewer_alerts` |
| `POST /v5/slots/heartbeat` | any slot | — | `{ slot_id, session_heartbeat }`; refreshes the 60 s slot session heartbeat used for wake eligibility (C6 part 3) |
| `GET /v5/wait?cursor=<seq>&timeout_ms=<n>[&claimable=0|1]` | any slot | `timeout_ms` default 25000, max 60000; `claimable` default 1 | `{ events, cursor, timed_out }`; cursor is the last delivered `seq`; events are persisted and replayed for an older cursor. A worker gets `card.claimable` at once for a non-exclusive card; a reviewer gets `review.available` at once for a non-exclusive review and parks for its own exclusive re-review. `claimable=0` parks without announcing cards or reviews |
| `POST /v5/claims` | worker slot | `{ card_id }` | claim view (`claim_id`, `epoch`, `branch`, `lease_expires_at`, ...) |
| `POST /v5/claims/:id/heartbeat` | owner slot | — | claim view with slid lease |
| `POST /v5/claims/:id/push` | owner slot | headers `x-base-sha`, `x-head-sha`; body = git bundle bytes | `{ claim_id, card_id, epoch, head_sha, branch, outbox_id, dedupe_key, dedupe }` |
| `POST /v5/claims/:id/submit` | owner slot | `{ head_sha, title?, body?, base_branch? }` | `{ state: 'in_review', pull_request_id, outbox_id, dedupe_key, dedupe }` |
| `POST /v5/claims/:id/release` | owner slot | — | release result (prior state, locks kept for `changes`) |
| `POST /v5/claims/:id/scope` | owner slot | `{ scope: string[] }` | `{ scope, scope_digest, voided }` |
| `POST /v5/reviews/claim` | reviewer slot | `{ card_id?, takeover? }` | review view (`review_id`, `card_id`, `lease_expires_at`, `head_sha`, `scope_digest`, `manifest_digest`); a new review is claimable only after its PR is open, otherwise `CARD_STATE`; without `card_id`, picks the oldest unleased review while skipping another reviewer's first-refusal reservation, or returns `NOT_OWNER` with `old_slot`/`exclusive_until`; `card_id` claim returns `NOT_OWNER` when that card is the reserved oldest re-review |
| `GET /v5/reviews/:id/packet` | active review owner | — | review packet: binding, card, PR, worker evidence, PR diff, scope check, CI status; see section 6.5 |
| `POST /v5/reviews/:id/heartbeat` | reviewer slot | — | review view with slid lease (capped at max hold) |
| `POST /v5/reviews/:id/approve` | reviewer slot | `{ head_sha, scope_digest, manifest_digest }` | `{ verdict: 'approved', ... }` |
| `POST /v5/reviews/:id/request-changes` | reviewer slot | `{ note? }` | `{ verdict: 'changes', round, blocked? }` |
| `GET /v5/pool/report` | reviewer slot | — | pool report: counts, ready cards ordered unlock-first (`unlock_count`, `claimable_now`, `locked_by`, `overlaps_ready`), `claimable_ready`, `redefined_blocked`, draft counts/proposed list, recent audits, sync summary |
| `GET /v5/pool/drafts?state=<s>&card_id=<ID>` | reviewer slot | — | draft views including card file `content`, newest first |
| `GET /v5/pool/drafts/:id` | reviewer slot | — | one draft view |
| `POST /v5/pool/drafts/propose` | reviewer slot | structured card fields or `{ content, note?, split_of? }`; optional `tracked_files[]` | draft view (`proposed`); validates v5 card definition and authoring rules (`INVALID_REQUEST`, `SCOPE_VIOLATION`, `GATE_PATH_PROTECTED`, `CARD_STATE`) |
| `POST /v5/pool/drafts/:id/approve` | reviewer slot | `{ note? }` | draft view (`approved`); re-validates the draft; no duplicate open draft or existing card |
| `POST /v5/pool/drafts/:id/reject` | reviewer slot | `{ note? }` | draft view (`rejected`); only while `sync_state` is `idle` or `blocked` |
| `POST /v5/pool/drafts/:id/withdraw` | author slot | — | draft view (`withdrawn`); only the author and only `proposed` drafts |
| `POST /v5/pool/cards/:id/split` | reviewer slot | `{ drafts: [fields or { content }], note? }` | blocks a `ready`/`blocked` card (`redefinition_required = 1`), proposes replacement drafts with `split_of = card`; accepted/active cards are refused (`CARD_STATE`) |
| `POST /v5/pool/audits` | reviewer slot | `{ card_id, verdict: 'ok'|'follow_up', note, follow_up?: draft }` | audit row (`audit_id`, `follow_up_draft_id`, `follow_up_card_id`); needs an accepted card and a non-empty note |
| `POST /v5/pool/sync` | reviewer slot | — | starts one card-sync PR for all approved drafts (`SYNC_PENDING` unless `sync_state` is `idle`/`blocked`, `CARD_STATE` when no approved draft); returns `{ sync_run_id, sync_state, draft_ids, files, lock_updated, outbox_id }` |

Route key for idempotency is the method plus the route pattern (for example
`POST /v5/claims/:id/push`), so the same key on a different claim id is a
different entry.

## 5. Error codes

| Code | HTTP | Meaning |
|---|---|---|
| `STALE_EPOCH` | 409 | Claim epoch ended or superseded; a newer active claim exists |
| `NOT_OWNER` | 403 | Slot does not own the claim/review, or first refusal blocks this slot |
| `LEASE_EXPIRED` | 409 | Lease (claim, push 60 s, or review) expired |
| `AT_CAPACITY` | 429 | WIP cap of 20 reached at claim time |
| `CARD_REVISION_MISMATCH` | 409 | Card revision does not match (reserved for card import/update in C3+) |
| `MANIFEST_MISMATCH` | 409 | Gate manifest digest mismatch or drift; approval/enqueue paused |
| `SCOPE_CONFLICT` | 409 | Folded path overlaps another card's lock or a sweep is in flight |
| `SCOPE_VIOLATION` | 422 | Path/scope invalid, over 20 files, duplicate case-folded path, or bundle touches out-of-scope file |
| `HEAD_MISMATCH` | 409 | Bundle head SHA differs from the expected head, or submit head differs from pushed head |
| `PR_STATE` | 409 | PR not open / not approved / CI gate not green on the exact head |
| `EJECTED` | 409 | Queue ejection (C5 handlers report this reason) |
| `INTERNAL` | 500 | Unexpected error |
| `BUNDLE_REJECTED` | 422 | Malformed/oversize bundle, symlink/submodule, bad base, base not ancestor, or non-fast-forward |
| `GATE_PATH_PROTECTED` | 422 | Scope, bundle, or manifest touches a protected gate path |
| `SYNC_PENDING` | 423 | Code enqueue refused while `sync_state != idle` |
| `COORDINATOR_FENCED` | 409 | Stale coordinator epoch/instance tried to write, take over, or dispatch |
| `INFRA_HOLD` | 409 | New enqueues paused after 3 infrastructure queue failures in 10 min |
| `BREAKER_OPEN` | 423 | Circuit breaker is open; new enqueues are paused |
| `RATE_PAUSED` | 423 | GraphQL self-cap at the 80% pause threshold; new enqueues are paused |
| `CARD_STATE` | 409 | Action not valid for the card/claim/review state (transport addition) |
| `UNAUTHORIZED` | 401 | Missing or invalid slot token (transport addition) |
| `PROTOCOL_MISMATCH` | 426 | Missing or wrong `x-v5-protocol` (transport addition) |
| `INVALID_REQUEST` | 400 | Bad JSON, missing field/header, missing `Idempotency-Key`, bad cursor/timeout (transport addition) |
| `NOT_FOUND` | 404 | Unknown route, claim, review, slot, or no reviewable card (transport addition) |
| `IDEMPOTENCY_MISMATCH` | 409 | Reserved: same key reused with a different request fingerprint (transport addition) |

## 6. Core rules

### 6.1 Coordinator fence and takeover

A coordinator opens the database, takes the fence if the holder heartbeat is
older than 30 s (`COORDINATOR_STALE_MS`), increments `coordinator_epoch`,
sets `coordinator_instance`, and heartbeats. A second live instance is
refused (`COORDINATOR_FENCED`). `close()` releases the holder. Every write
transaction re-checks `coordinator_epoch` and `coordinator_instance` and
throws `COORDINATOR_FENCED` if another instance took over. Outbox rows carry
`fence_epoch`; a fenced coordinator cannot dispatch or complete rows
(`IT` changes nothing). A new coordinator adopts `pending` and `in_flight`
rows: read-back first, execute only when absent.

### 6.2 Slots, tokens, and WIP claims

Slots are added by admin CLI (`slot-token add`) or directly in tests; tokens
are random `v5_...` strings, stored only as SHA-256 hex (`token_hash`).
Rotation replaces the hash and increments `token_epoch`; revocation sets
`revoked = 1`. `authenticate(token)` returns the active slot or null.

`claimCard(slot, cardId)` requires a worker slot and a card in `ready` or
`changes` (`blocked` is not claimable). It runs one `IMMEDIATE`
transaction: WIP check (count of
distinct cards in WIP states, including `changes`; `AT_CAPACITY` at 20;
`changes → claimed` adds no net WIP), sweep single-flight (`sweep_in_flight`
set only by a `sweep` card in the same transaction; other new claims are
refused with `SCOPE_CONFLICT` while it is set), folded-path lock check
against `locks` (`SCOPE_CONFLICT` with holder details), first refusal, epoch
increment, fresh claim row, locks, event, audit.

First refusal: when a card returns to claimable (request changes, release,
expiry), the old slot gets a 5-minute exclusive window only if it is online
(session heartbeat younger than 60 s), idle, and waiting (a live `wait`
call). Otherwise any eligible worker can claim at once. While the window is
active, other workers get `NOT_OWNER` with holder details.

Branch: `card/<cardId>-<slotId>` normally; when the card needs a fresh branch
(after a quarantined push or a new epoch after in-flight/queued work) the
branch is `card/<cardId>-<slotId>-q<epoch>` so a new head never lands on a
contaminated branch.

`heartbeatClaim` slides `lease_expires_at` by 10 minutes (`CLAIM_LEASE_MS`)
while the claim is `claimed`/`submitting`. `expireLeases` sweeps expired
claims and reviews: claims go back to their prior state (`ready` releases
locks; `changes` keeps them), a push in flight for 60 s is hard-aborted and
its pending outbox row cancelled; expired reviews are re-queued at the front
of the unleased review queue, emit `review.expired` to the old reviewer, and
wake the next waiting reviewer with `review.available`. Leases for
`in_review`/`queued`/`landing`/`changes` are not set, so those cards keep
lock and state with no heartbeat.

`releaseClaim`: owner only. In `claimed` releases locks and returns to the
prior state (`changes` keeps locks); an in-flight push sets `quarantined`,
marks the pending push row `done` (cancelled) so it never enqueues, and the
next epoch uses a fresh branch.

### 6.3 Scope locks and validation

Paths are folded case-insensitively (`foldPath`: NFC, backslash → `/`, strip
leading `./`, collapse `//`, strip trailing `/`, lowercase) and validated
(no absolute path, no `..`, no empty segment, no control chars, no Windows
reserved names or trailing dots/spaces). Scope patterns are repo-relative
paths or `**` globs (`*` within a segment, `**` across segments). Scope may
not contain protected gate paths or patterns that overlap them
(`GATE_PATH_PROTECTED`), may not duplicate a folded path, and is capped at 20
files. `pathsOverlap` is used for lock conflicts and scope expansion checks.

`expandScope(slot, claimId, newScope)` is allowed only while the claim is
`claimed` or `submitting` (`in_review` and later return `CARD_STATE`). It
validates the new scope, checks every added path for conflicts against other
cards' locks (`SCOPE_CONFLICT` first), and then **rejects every addition**
with `SCOPE_VIOLATION`: CI compares the PR diff against the base card file,
so a POST /scope addition can never pass the scope check. Workers never
expand; a scope gap is released and reported for a reviewer pool rewrite.
Shrinking is free: removals update `card_scopes` and `scope_digest`, release
the removed locks, and void any approval/enqueue-in-flight binding on the PR.

### 6.4 Bundle validation (push endpoint)

`pushBundle(slot, claimId, { bundle, baseSha, headSha })`:

1. Owner, epoch, state (`claimed`/`submitting` only), push hard-abort, lease.
2. Idempotent retry on dedupe key `push:<claimId>:<epoch>:<headSha>` returns
   the existing row (`dedupe: true`) even while that push is in flight.
3. Validation (`validateBundle`) runs before the write transaction, in a
   fresh temp bare repo seeded from the configured base repository checkout:
   size ≤ 25 MiB (checked first); `git bundle verify`; bundle head ref must
   equal `headSha` (`HEAD_MISMATCH`); bundle base must be in the repo;
   unbundle and list all tree entries (changed and full tree): reject
   symlinks (`120000`), submodules (`160000`), and invalid paths; `baseSha`
   must be an ancestor of `headSha`; when a remote head exists (prior push),
   `headSha` must descend from it (non-fast-forward rejected); changed files
   from `diff-tree baseSha headSha` must all fall under the card scope
   (`SCOPE_VIOLATION`); no changed or present path may be a protected gate
   path (`GATE_PATH_PROTECTED`).
4. One transaction: write bundle bytes to the coordinator bundle dir, set
   `push_inflight = 1`, `push_started_at`, head/base fields, add outbox row
   `push_branch` with payload `{ claim_id, card_id, slot_id, epoch, head_sha,
   base_sha, base_branch, branch, bundle_sha256 }`.

`submitClaim(slot, claimId, { headSha, title?, body?, baseBranch? })`: owner
only; card must be `claimed`/`submitting`; a push must be complete
(`push_inflight = 0`, `pushed_head_sha == headSha`, else `CARD_STATE` /
`HEAD_MISMATCH`); one `IMMEDIATE` transaction transitions
`submitting → in_review`, ends the claim lease (locks stay with the card),
creates one PR row (`state: 'opening'`, `head_branch`, `head_sha`) and one
`create_pr` outbox row. Submit is idempotent on `(card, epoch, head SHA)`:
repeat calls (same or different idempotency key) return `dedupe: true` with
the same `pull_request_id` and `outbox_id` and emit no new rows or events.
Submit validates state, never capacity.

### 6.5 Review leases, FIFO, approval binding

`claimReview(slot, cardId?, { takeover? })` requires a reviewer slot and an
open PR for a new review (`pr_number` set or PR state `open`); while the PR
is still opening, the claim returns `CARD_STATE`. With
`cardId`: the card must be `in_review`; an existing active review returns
itself for the owner, or `NOT_OWNER` for another reviewer unless
`takeover: true` (old review becomes `taken_over`). Without `cardId`: pick
the oldest unleased `in_review` card by `(review_rank, submitted_at, id)`
(requeued cards go to the front), skipping the oldest review while it is
reserved for another reviewer's first refusal; if no unreserved review
remains, return `NOT_OWNER` with `old_slot` and `exclusive_until`.

**Re-review first refusal:** the reviewer that requested changes on an
earlier epoch of the card has a 5-minute exclusive window from the new
claim's `submitted_at` (`FIRST_REFUSAL_MS`), only when the claim has no
review row yet, the card is the oldest unleased review, and the old reviewer
is online and waiting (fresh 60 s session heartbeat and a live `wait` call,
no active claim or review). Another reviewer gets `NOT_OWNER` with
`old_slot` and `exclusive_until`; an explicit `card_id` claim gets the same
error only for that reserved oldest re-review. If the old reviewer is
offline, busy, not waiting, or the window has ended, no reservation applies.
A reviewer's own `wait` parks for its exclusive re-review so it remains
online and waiting; a non-exclusive review is announced immediately.

**Reviewer wake:** the coordinator emits `review.available` and wakes the
oldest eligible waiting reviewer when a new unleased review's PR is open
(`create_pr` complete), when a review lease expires, and on
`slotHeartbeat` when a parked reviewer can take a review. `review.available`
payload carries `card_id`, `claim_id`, `epoch`, `exclusive` and
`first_refusal_until`. Review lease = 15 minutes, heartbeat slides it but
never past `lease_started_at + 60 min`.

**Review packet:** `reviewPacket(slot, reviewId)` (`GET /v5/reviews/:id/packet`)
requires the active review owned by the slot and returns a partial packet
with `available: false` if the GitHub reader is absent or a remote read
fails. The packet binds `(card, claim, epoch, head SHA, scope digest,
manifest digest)`, includes card write paths and acceptance criteria plus
the definition from `docs/backlog/<ID>.md`, worker evidence from the
`create_pr` outbox payload, a scope check (changed files vs write paths,
protected gate paths, scope digest recomputed from write paths against the
stored card digest and review binding), PR diff files, and CI check runs
(`CI gate`). `createGitHubReviewReader` performs the read-only GitHub
requests with the coordinator's installation token, pins the diff to the
review's head SHA (a moved PR head fails the diff read), paginates PR files
and check runs up to 10 pages each, and reports truncation; `serve` attaches
it when the App flags are set. Packet free text is marked untrusted, redacted
with `redactSecrets`, and clipped; a review lease that expires during remote
reads fails with `LEASE_EXPIRED`.

**No-reviewer-online alert:** `checkReviewAlerts` (run by `maintenance`,
`serve` every 1 s, and each queue poll tick) counts reviewer slots with a
fresh 60 s session heartbeat. When that count is zero and an unleased
`in_review` card has waited more than 5 minutes from `submitted_at` (or from
the last review expiry when requeued), it emits one board event
`review.no_reviewer` and one audit row per unleased episode, and sets
`meta.review_no_reviewer:<claim_id> = 1`. The card stays `in_review` with its
lock; claiming clears the marker so a later requeue can alert again after
another 5 minutes. `maintenance()` also expires claim/review leases and
re-checks the breaker; it returns `{ claims, reviews, quarantined, breaker,
review_alerts, online_reviewers }`.

`approveReview(slot, reviewId, { headSha, scopeDigest, manifestDigest })`
checks, in order: reviewer owns the active review; `headSha` equals the
claim's head (`HEAD_MISMATCH`); `scopeDigest` equals the card's current
scope digest (`SCOPE_VIOLATION`); `manifestDigest` equals the current
`gate_manifest_digest` (`MANIFEST_MISMATCH`). It then records the approval
on the PR row (`approved_head_sha`, `approved_epoch`,
`approved_scope_digest`, `approved_manifest_digest`, `approved_by`,
`approved_at`), marks the review `approved`, and emits `approval.granted`.

`requestChangesReview(slot, reviewId, { note? })`: ends the review, PR row
voided, card `in_review → changes` (round < 3, claim state `changes`, locks
released) or `→ blocked` with `redefinition_required = 1`, locks released,
claim state `redefine` (round ≥ 3). Emits `card.changes` to board, slot, and
waiting workers. A `changes` card holds no write-path locks.

**Approval is void on any change to head, epoch, scope, or manifest.**
`voidApprovalLocked` clears all approval fields, sets `voided = 1`,
`enqueue_inflight = 0`, and clears queue entry fields. If the card was
queued or had an enqueue in flight, it moves to `changes`, the claim becomes
`changes`, and a `dequeue_pr` outbox row is added (payload only
`pr_node_id`, `pull_request_id`, `card_id`, `epoch` — no `expectedHeadOid`;
C1-18 fix). A queued head never changes in place (GitHub `GH006`; C1-06):
head changes require dequeue → push to a fresh epoch branch → PR gate →
re-enqueue.

### 6.6 Enqueue preconditions, gate manifest, sync window

`requestEnqueue(cardId, { ciGateGreen, ciHeadSha, gateMaintenance? })`
requires: card `in_review` with an active claim and an open PR row; a
card PR, not a gate-maintenance PR (`Gate-Change:` marker in the PR body
held in the `create_pr` outbox payload, or `gateMaintenance: true`, else
`PR_STATE`; gate-maintenance PRs are user-enqueued only); `sync_state ==
'idle'` (else `SYNC_PENDING`); no pause (`BREAKER_OPEN` when the breaker is
open, `RATE_PAUSED` when the GraphQL self-cap pause is active, `INFRA_HOLD`
while `infra_pause_until` is in the future); manifest not drifted
(`gate_manifest_status != 'drift'` and digest set, else `MANIFEST_MISMATCH`);
approval present
(`PR_STATE`); approval binding equals the claim's current head, epoch, scope
digest, and manifest digest (else `PR_STATE` / `MANIFEST_MISMATCH`); PR-head
`CI gate` green on the exact head (`ciGateGreen === true` and `ciHeadSha ===
approved_head_sha`, else `PR_STATE`); no enqueue already in flight or queued
(`CARD_STATE`). One transaction: transition `in_review → queued`,
`enqueue_inflight = 1`, `queue_attempts += 1`, add `enqueue_pr` outbox row
with dedupe key `enqueue:<pr_node_id>:<epoch>:<head_sha>:<attempt>` and
payload `{ pull_request_id, card_id, epoch, pr_node_id, expected_head_oid,
head_sha, attempt }`. The handler must return `expected_merge_sha` (the
group-head SHA for that attempt; C1-05/C1-10 fixes).

Gate manifest: `approveGateManifest(files, approvedBy)` replaces
`gate_manifest` rows and the digest (`manifestDigest` = SHA-256 over sorted
folded path + file SHA-256 pairs), sets status `ok`, and voids any approval
whose `approved_manifest_digest` differs. `seedManifest`/CLI
`gate-approve` refuse to include non-protected files. `reportManifestDrift`
sets status `drift` (enqueues pause) until the approved digest is confirmed
again. `cli gate-approve` requires a drain window: no card may be in a WIP
state (`claimed`, `submitting`, `in_review`, `queued`, `landing`, `changes`),
checked on the live DB before the manifest write.

Sync window: `startSync({ headSha, digest })` sets `sync_state = 'pending'`
and adds a `sync_pr` outbox row, dedupe key `sync:<syncRunId>`, inside a
`sync_runs` row. Code enqueues are refused while `sync_state != 'idle'`.
`selectOutboxRow` never dispatches `sync_pr` while the queue has work: a
card is `queued`/`landing`, or an `enqueue_pr`/`dequeue_pr` outbox row is
pending or in flight. So a sync PR never shares a merge group with code PRs.
`markSyncIdle(syncRunId, mergeSha)` records the merge proof and sets
`sync_state = 'idle'`. (C5 adds ejection/failure transitions to `blocked`.)

Pool sync (C7): `requestPoolSync(slot)` (reviewer only) queues one card-sync
PR for all `approved` drafts. It re-validates each draft, writes
`docs/backlog/<ID>.md` for every draft plus a rebuilt
`docs/workflow-v5/cards.lock.json` when every card row has a hash and scope
digest (`lock_updated`), computes a digest, sets `sync_state = 'pending'`,
adds a `sync_runs` row with `timeout_at = now + 30 min`, links the drafts to
the run, and adds a `sync_pr` outbox row with dedupe key `sync:<syncRunId>`
and payload `{ sync_run_id, head_branch: 'board/cards-sync', base_branch:
'main', digest, marker: 'v5-sync-run:<id>', files, draft_ids }`. Reviewers may
still propose drafts while a sync is in flight; approve/reject/withdraw
rules above decide when they can change.

`sync_pr` handler with `files`: creates one commit on top of the current
base head through the Git Data API (blob, tree with `base_tree`, commit, ref
create or force-update PATCH on `board/cards-sync`; force is safe because an
open marker PR is adopted and any other open PR on the branch is refused),
opens a PR whose body starts with `Workflow: tooling` and contains the run
marker (reusing an open marker PR), waits for a completed successful PR-head
`CI gate` check run from the Actions integration (`retry` with
`retryAfterMs: 10000` while pending; `rejected` when the gate fails, which
blocks the sync window), then enqueues through `enqueuePullRequest` and
returns `{ pr_number, pr_node_id, url, head_sha, queue_entry_id,
expected_merge_sha, merged }`. Read-back adopts only a marker PR that is
merged (with its merge commit) or already in the merge queue. Without
`files` the handler keeps the C5 single-commit behavior (create PR only).

PR scope markers (C7): `create_pr` puts `Card: <ID> — <title>` as the first
line when the worker body has no `Card:` line (a body that already has one is
sent unchanged). Sync PR bodies carry `Workflow: tooling` so the PR scope
gate accepts them (their files are in `TOOLING_PATHS`).

Sync PR lifecycle (C7): `queuePrNodeIds()` includes the sync PR node id while
`sync_state` is `queued`/`landing`; `applyQueueObservations` routes an
observation for that node to the sync run. A merge with head equal to the
recorded sync head and merge commit equal to the recorded expected merge SHA
completes the sync: each still-approved draft becomes a `ready` card
(hash/scope/deps from the draft, `revision = 1`, no locks), drafts become
`synced`, `sync_runs.state = 'merged'`, `sync_state = 'idle'`, and waiting
workers are woken. A wrong head or merge SHA emits `sync.proof_mismatch` and
never completes. A `failed_checks`/infra ejection emits `sync.ejected`; the
first retry re-queues the same files under dedupe key
`sync:<id>:retry:1`, a second `failed_checks` ejection or any other reason
blocks. Missing/empty/`unknown` reasons use the same 30 s transient grace as
card PRs (section 6.8); only a removal that persists after the grace blocks
or retries. A handler rejection, an outbox failure, or the 30-minute window
timeout (`maintenance()`/`checkSyncTimeout`) sets `sync_state = 'blocked'`,
marks the run `blocked`, cancels pending `sync_pr` outbox rows for that run,
and emits `sync.blocked`. If the blocked sync PR was already in the merge
queue, a `dequeue_pr` outbox row (`{ pull_request_id: null, sync_run_id,
pr_node_id }`) removes it (`sync.dequeued` on done). From `blocked` a reviewer
can reject/replace drafts and call `requestPoolSync` again for a new run.
`selectOutboxRow` dispatches `sync_pr` rows only while `sync_state =
'pending'`. Outbox results for a row that was cancelled while in flight are
discarded (done, retry and rejected results never change a cancelled row).

Automatic enqueue driver (C7): `approvedAwaitingEnqueue()` lists `in_review`
cards whose PR is open, whose approval is valid for the current claim head,
epoch, scope digest and manifest digest (manifest `ok`), and that have no
queue entry or enqueue in flight. `EnqueueDriver.runOnce()` reads the
`CI gate` check run on the approved head through `CheckGateReader`
(`createGitHubCheckGateReader`: REST check-runs, check name `CI gate`, app
id `15368`, exact commit) and calls `requestEnqueue(card, { ciGateGreen:
true, ciHeadSha: approved head })` only when that run is completed with
`success`. Pause/state refusals are skipped until the next pass; `serve`
starts the driver when the App handlers are attached (`--enqueue-interval-ms`,
default 15000, min 1000).

### 6.7 Merge proof and accept

`observeMerge(cardId, { mergeCommitSha })` only applies to a card in
`queued`/`landing` with a PR row carrying `expected_merge_sha`. If
`mergeCommitSha !== expected_merge_sha`, nothing is accepted: emits
`merge.proof_mismatch` to board and the claim slot and returns
`{ accepted: false, mismatch: true }`. A match moves the card to `landing`
(when `queued`), records `merged_commit_sha`, and adds an `accept_card`
outbox row (`accept:<cardId>:<epoch>:<approved_head_sha>`); the `accept_card`
handler must verify merged head SHA = approved head SHA via read-back
before the effect counts. On `done`, the card moves to `accepted`, the claim
ends (also when it was already ended by a reconcile repair), locks are
released, blocked cards with `redefinition_required = 0` whose deps are all
accepted are promoted to `ready` (`card.ready`, audit `card.promoted`), and
`card.accepted` is emitted to board and the slot. A second `observeMerge` on
an accepted card is `CARD_STATE`. Admin repair `reconcile-merged` (section
6.11) queues the same `accept_card` proof path for a PR that merged after a
false ejection. A merge
found before its coordinator record exists (crash after merge, before the
enqueue record) is accepted once through read-back: `enqueue_pr` read-back
with `merged: true` moves `queued → landing` and queues `accept_card`; the
queue poller does the same when `expected_merge_sha` is missing, adopting
the observed merge commit as proof (`queue.merge_readback`) only when the
merged head equals the approved head and the approval binding still holds.
A head or merge-SHA mismatch emits `merge.proof_mismatch` once per distinct
mismatch and never accepts.

### 6.8 Queue reconciliation, ejection, retry, and breaker

`applyQueueObservations(observations)` applies one batched queue read-back
(poller) in one transaction. Observations are keyed by PR node id; rows
with a pending/in-flight `enqueue_pr`/`dequeue_pr` (or `enqueue_inflight`),
non-active cards, or PRs already `merged`/`closed`/`superseded` are skipped.

- Merged: proof rules in 6.7; `accept_card` is queued once.
- Stale head while queued (`headRefOid != approved_head_sha`):
  `moveToChangesLocked` clears the approval, moves the card to `changes`,
  releases its locks, sets `changes_since`, emits `card.changes` to the owner
  slot and board, and adds `dequeue_pr` with only `pr_node_id` (no
  `expectedHeadOid`).
- Ejection (`isInMergeQueue: false`, not merged, card was queued with a
  `queue_entry_state`): records `last_ejection_reason`, `last_ejection_at`,
  emits `queue.ejected`. Reason is classified by `classifyEjection`.
  Missing/empty/`unknown` reasons are `transient`: the first observation
  records `meta.queue_transient:<pr_id> = now`, audit `queue.removal_recheck`
  and skips; later observations within 30 s (`QUEUE_TRANSIENT_GRACE_MS`)
  skip; a merge or re-queue in the window clears the marker; after 30 s the
  removal falls through to the Other path. A closed PR (`pr_state = closed`)
  is ejected at once without the grace. The sync PR uses the same rule
  (`sync_queue_transient:<run>`, audit `sync.removal_recheck`).
  Classification:
  - `failed_checks` (code): first ejection for `(card, epoch, head)` sets
    `code_retries = 1`, `retry_of_entry = beforeCommit.oid`,
    `next_retry_at = now + 60 s`, keeps the card `queued` with the same
    epoch/approval/lock, and adds a new `enqueue_pr` row (next attempt) due
    after 60 s (`queue.retry_scheduled`). A second `failed_checks` moves the
    card to `changes` (approval cleared, lock kept, owner + board
    `card.changes` with `ejection_reason`, `retry_count`, `before_commit`;
    locks released).
  - `checks_timed_out` / `timed_out` (infra): keeps the card `queued`, does
    not charge `code_retries`, re-enqueues with backoff 60 s → 5 min →
    10 min (`infra_retry:<pr_id>`). 3 infra failures in 10 min set
    `infra_pause_until = now + 10 min` and emit board `infra.hold` (new
    enqueues get `INFRA_HOLD`).
  - Other (manual removal, base conflict, `unknown` after the grace):
    `queued/landing → changes` with no auto-retry, locks released; owner +
    board `card.changes`.
  A card moved to `changes` wakes the old slot with first refusal.
- Circuit breaker: 3 `failed_checks` ejections in 10 min across cards, or 2
  consecutive failed auto-retries, set `breaker_state = open`
  (`breaker_since`, board `breaker.tripped`). An open breaker pauses new
  enqueues (`BREAKER_OPEN`); in-flight entries finish. Auto-clear once 10 min
  pass since the last `failed_checks` ejection with no new ejection in that
  window (`checkBreaker`, also run on each poll tick and enqueue attempt;
  board `breaker.closed`). An online reviewer may clear early with local CLI
  `breaker clear` / `clearBreaker(actor)`. A successful accept resets the
  consecutive failed-retry count.

### 6.9 Queue poller and GitHub self-cap

`QueuePoller` (`packages/coordinator/poller.ts`) sends one global batched
GraphQL query (`QUEUE_POLL_QUERY`, `nodes(ids: $ids)`) for all
`queued`/`landing` PRs not yet merged/closed. Cadence: 10 s while queue work
exists; 20 s at 60% of the 3,000 points/hour GraphQL self-cap (1 point per
batched query); 30 s while a card is `in_review` (no query); 60 s and no
query when idle. At 80% of the self-cap `rate_limit_state = paused`,
`mutations_paused = 1`, board `rate_limit.paused` is emitted and `onAlert`
fires once; new enqueues fail with `RATE_PAUSED` and `selectOutboxRow` skips
`enqueue_pr` rows while paused (`dequeue_pr` and `accept_card` still
dispatch). Point timestamps persist in `meta.graphql_points`, so a restarted
poller keeps its hourly count. At the cap the poller skips GitHub calls
entirely until the hourly window drops, then returns to normal
(`rate_limit.resumed`). GraphQL errors are logged and retried on the base
interval. Each poll tick also runs `maintenance` (lease expiry, breaker re-check,
review alert); `serve` additionally runs a 1-second maintenance tick even
without App flags. `serve` starts the poller with the App flags
(`--poll-interval-ms`, default 10000).

### 6.10 Canonical checkout fast-forward

`fastForwardCanonical(repoDir)` (`canonical.ts`) fetches
`refs/heads/main:refs/remotes/origin/main` and runs `git merge --ff-only` on
the canonical checkout only when HEAD is on `main`. A dirty checkout that
cannot fast-forward, a detached HEAD, another branch or a fetch failure
returns `{ ok: false, updated: false, ... }` and is logged; it is never
forced. `serve --repo-dir` runs it once at startup and after every
`dispatchOutbox()` that returns `done > 0`.

### 6.11 Admin repair: reconcile-merged

`bun packages/coordinator/cli.ts reconcile-merged --db <path> --card <ID> --pr
<n> [--by <name>] [--dry-run]` repairs a merged PR that the queue poller
lost (for example a false `unknown` ejection). It requires: card in
`changes`, `redefinition_required = 0`, no active claim other than the PR's
claim, a `queued`/`landing` PR row for that card and PR number with
`expected_merge_sha` (and matching `group_head_sha`/`merge_commit_sha` when
set), claim epoch/head equal to the PR row, a `done`/`approved` review for
that claim with head = claim head, card scope digest recomputed from
`card_scopes` and equal to the review's `scope_digest`, gate manifest `ok`
with digest equal to the review's `manifest_digest` (and the PR row's when
set), and all card deps accepted. In one transaction it sets the card to
`landing` directly (`changes → landing` is not a normal transition), releases
its locks, sets the PR row `state = 'merged'` with approval fields restored
from the approved review, `voided = 0`, and
`merge_commit_sha`/`merged_commit_sha = expected_merge_sha`, and queues one
`accept_card` row with the normal dedupe key
`accept:<cardId>:<epoch>:<approvedHeadSha>` (an existing failed/cancelled
row is reset; a pending one is reused). It emits board
`card.merge_reconciled` and audit `card.merge_reconciled`. The running
coordinator's `accept_card` read-back still verifies the PR on GitHub before
the card becomes `accepted`. `--dry-run` runs every check and writes nothing.

### 6.12 Split on changes and dependency promotion

`splitCard(slot, cardId, { drafts, note? })` accepts `ready`, `blocked` and
`changes` cards. A `changes` split ends the active claim (`state =
'redefine'`, `ended_at = now`), releases the card's locks, moves the card to
`blocked` with `redefinition_required = 1`, and proposes the replacement
drafts. When `accept_card` completes, every `blocked` card with
`redefinition_required = 0` whose deps are all `accepted` moves to `ready`
(`card.ready`, audit `card.promoted`).

## 7. Outbox

Every GitHub side effect is an `outbox` row written in the same transaction
as the state change. The table has a unique `dedupe_key`; the handler
receives `{ coordinator_epoch, now, dedupe_key }` as its idempotency key.

| Action | Dedupe key | Payload | Read-back rule (`readBack` → `done`) |
|---|---|---|---|
| `push_branch` | `push:<claimId>:<epoch>:<headSha>` | `claim_id`, `card_id`, `slot_id`, `epoch`, `head_sha`, `base_sha`, `base_branch`, `branch`, `bundle_sha256` | Remote branch head equals `head_sha` → adopt |
| `create_pr` | `pr:<cardId>:<epoch>` | `pull_request_id`, `card_id`, `claim_id`, `epoch`, `head_branch`, `head_sha`, `base_branch`, `title`, `body`, `slot_id` | Open PR for `head_branch` at `head_sha` → adopt; reuse existing PR for the branch |
| `enqueue_pr` | `enqueue:<pr_node_id>:<epoch>:<head_sha>:<attempt>` | `pull_request_id`, `card_id`, `epoch`, `pr_node_id`, `expected_head_oid`, `head_sha`, `attempt` | Queue entry or merged PR at `expected_head_oid` → adopt; result must carry `expected_merge_sha` |
| `dequeue_pr` | `dequeue:<pr_node_id>:<epoch>` | `pr_node_id`, `pull_request_id`, `card_id`, `epoch` (no `expectedHeadOid`) | `isInMergeQueue` false and timeline `RemovedFromMergeQueueEvent` read → adopt |
| `close_pr` | `close:<prId>:<epoch>:<reason>` | `pull_request_id`, `card_id`, `epoch`, `pr_number`, `pr_node_id`, `head_branch`, `reason` | PR state closed → adopt (superseded/changes) |
| `sync_pr` | `sync:<syncRunId>` (+ `:retry:1`) | `sync_run_id`, `draft_ids`, `head_branch`, `base_branch`, `digest`, `marker`, `files` (legacy without `files`: `sync_run_id`, `head_sha`, `digest`) | Open/merged sync PR for the run marker → adopt; result carries queue or merge proof |
| `accept_card` | `accept:<cardId>:<epoch>:<approved_head_sha>` | `card_id`, `claim_id`, `epoch`, `pull_request_id`, `approved_head_sha`, `expected_merge_sha` | Merged PR head SHA equals `approved_head_sha` and merge commit proof equals `expected_merge_sha` → adopt |

Handler contract (`packages/coordinator/github.ts`); real GitHub App handlers
in `packages/coordinator/github-api.ts` (C5, `createGitHubHandlers`):

- `push_branch` pushes the bundle to `refs/heads/<branch>` with
  `--force-with-lease=refs/heads/<branch>:<observed remote sha>`:
  `defaultGitPush` reads the exact remote head with `git ls-remote` first
  (empty expectation when the branch is absent) and fails retryably if that
  read fails. A reused card branch therefore replaces old-epoch commits
  after a squash merge, while a concurrent external push still fails the
  lease. Workers never force-push.
- `readBack(payload, ctx)` runs **before every** `execute`. It returns
  `{ status: 'done', result? }` when the GitHub effect already exists
  (adopt once, no second call), or `{ status: 'absent' }` when the effect
  must run. It never throws for a normal "not found".
- `execute(payload, ctx)` returns `done`, `retry` (transient; keep the row
  `pending` with backoff and `last_error`), or `rejected` (permanent; row
  becomes `failed` and the linked state is rolled back — push clears
  `push_inflight` and emits `claim.push_failed`; enqueue clears
  `enqueue_inflight`, emits board `queue.enqueue_failed`, and moves a
  still-queued card to `changes` with an owner `card.changes` event
  (`ejection_reason: 'enqueue_rejected'`, approval cleared, locks released)).

Dispatch loop (`dispatchOutbox`): selects the oldest row that is `pending`
and due (`next_try_at <= now`) or `in_flight` (crashed mid-dispatch), skips
`sync_pr` while the queue has work, marks fresh rows `in_flight` with
`attempts += 1` and `fence_epoch = current`, then:

1. `readBack` → `done`: row `done`; apply completion once
   (`outcome: 'adopted'`, or `'adopted_existing'` when `readBack` was fresh
   and nothing changed).
2. `readBack` → `absent`: `execute`. `done` → row `done`, apply completion
   (`outcome: 'done'`). `retry` → row `pending`, backoff
   `OUTBOX_BACKOFF_MS[min(attempts-1, 3)]`, `last_error`. `rejected` → row
   `failed`, apply failure side effects.
3. A thrown error (including crash simulation) leaves the row `in_flight`
   with the same `attempts`. The next dispatch re-runs `readBack` first.

Completion effects (`applyOutboxDoneLocked`, exactly once because the row
moves to `done` in the same transaction):

- `push_branch`: `claims.pushed_head_sha = head_sha`, `push_inflight = 0`,
  event `claim.pushed` to the slot.
- `create_pr`: PR row `state = 'open'`, `pr_number`, `pr_node_id`, `url`,
  `head_sha`; events `pr.opened` to board and slot.
- `enqueue_pr`: PR `queue_entry_state = 'queued'`, `queue_entry_id`,
  `expected_merge_sha`, `enqueue_inflight = 0`, `queue_attempts` incremented;
  event `queue.enqueued` (unless the PR was voided meanwhile: then the entry
  is recorded for dequeue and no `queue.enqueued` is emitted). When the
  read-back result is `merged: true` (merge happened before the enqueue
  record), the card moves `queued → landing`, the PR becomes `merged`, and
  `accept_card` is queued once instead.
- `dequeue_pr`: PR queue entry fields cleared, `enqueue_inflight = 0`,
  `voided` stays set; card remains `changes`; event `queue.dequeued`.
- `close_pr`: PR `state = 'closed'`/`superseded`; event `pr.closed`.
- `sync_pr`: `sync_state = 'queued'`, sync run `state = 'queued'`, event
  `sync.queued`.
- `accept_card`: card `landing → accepted`, claim ended (also an ended
  reconciled claim), locks released, blocked dependents with
  `redefinition_required = 0` and all deps accepted promoted to `ready`
  (`card.ready`, audit `card.promoted`), event `card.accepted` to board and
  slot.

Crash matrix (tested in `tests/coordinator/outbox.test.ts`): for each of
`push_branch`, `create_pr`, `enqueue_pr`, `dequeue_pr`, `sync_pr`,
`accept_card`, a crash before the GitHub effect (`SimulatedCrash` before
`execute`) and after it (before the completion transaction) both leave the
row `in_flight`; the next dispatch reads back, executes only if absent, and
applies completion once with no duplicate effect, entry, or event. A crash
after the effect followed by a coordinator takeover is adopted by the new
coordinator once; the old coordinator is fenced.

## 8. C1 fixes applied in C2

| C1 item | Where in C2 |
|---|---|
| C1-06: head change while queued = dequeue first (`GH006`); fresh epoch branch | `voidApprovalLocked` (queued/in-flight → `changes` + `dequeue_pr`), `claimCard` fresh branch `-q<epoch>`, `releaseClaim` quarantine + fresh branch |
| C1-07: group size = `max_entries_to_build` (2) | Queue tooling in C4/C5; C2 does not group. `queue_attempts`/`expected_merge_sha` per attempt are stored |
| C1-10: squash commit = merge-group head | `expected_merge_sha` from the `enqueue_pr` result; `observeMerge` compares exact SHA; mismatch never accepts |
| C1-09/10: ejection/merge from timeline `RemovedFromMergeQueueEvent.reason` + `beforeCommit.oid` | `dequeue_pr`/`enqueue_pr` read-back rules in section 7 (handlers in C5) |
| C1-05: enqueue needs PR `CI gate` green + matching `expectedHeadOid` | `requestEnqueue` preconditions; `enqueue_pr` payload carries `expected_head_oid` |
| C1-18: `DequeuePullRequestInput` has only `id` | `dequeue_pr` payload has `pr_node_id` only; no `expectedHeadOid` field anywhere |
| C1-11: scope step gated to `pull_request` | CI workflow change in C5 |
| C1-04/16: protected gate paths + gate manifest before C7 | `GATE_MANIFEST_PROTECTED_PATHS`, `addCard`/`validateScope`/`validateBundle` reject protected paths; `gate_manifest` digest and drift pause |
| C1-13/19: rate costs (304 free, batched poll/enqueue = 1 point, guard = 1 REST call) | Client/poller in C5; `api_usage` and outbox keep GitHub write count independent of client retries |

## 9. Protected gate paths and manifest

`GATE_MANIFEST_PROTECTED_PATHS` (deny list, also in `contract.ts`):
`.github/workflows/**`, `.github/actions/**`, `scripts/check*.ts`,
`scripts/ci-scope.ts`, `scripts/ci-scope-v5.ts`, `scripts/gen-registries.ts`, `package.json`,
`bun.lock`, `tsconfig.json`, `playwright.config.ts`, `tests/scripts/**`,
`tests/architecture/**`, `packages/board/policy.ts`.

- Card creation rejects a scope that is a protected path or overlaps a deny
  pattern (`GATE_PATH_PROTECTED`).
- Bundle validation rejects any changed or present protected path
  (`GATE_PATH_PROTECTED`) before scope checks.
- `gate_manifest` stores SHA-256 per protected path at an approved commit.
  `approveGateManifest` / `cli gate-approve` compute the digest over only
  protected files (`isProtectedGatePath`); `status()` exposes digest,
  status (`ok`/`drift`), and path count.
- Enqueues pause on drift (`MANIFEST_MISMATCH`) until the approved digest is
  recorded again.

## 10. Admin CLI (`bun packages/coordinator/cli.ts`)

Local only; never exposed over HTTP. Errors print a JSON `{ ok: false,
error }` to stderr and exit 1. Tokens are printed once to stdout.

| Command | Behaviour |
|---|---|
| `slot-token add --db <path> --slot <id> --role worker\|reviewer [--pc <pc>] [--account <acct>]` | Adds a slot, prints `{ ok, slot_id, role, token, token_epoch }`; duplicate slot fails |
| `slot-token rotate --db <path> --slot <id>` | New token, `token_epoch + 1`; old token stops working immediately |
| `slot-token revoke --db <path> --slot <id>` | Sets `revoked = 1`; token stops working |
| `gate-approve --db <path> --dir <checkout> --by <actor>` | Hashes protected files (`git ls-files` in `--dir`, filtered by `isProtectedGatePath`), refuses while any card is in a WIP state (drain window), writes the manifest and digest |
| `takeover --db <path> --instance <id>` | Takes the fence when the holder heartbeat is stale or the holder is closed; prints `{ ok, epoch }` |
| `doctor --db <path>` | Prints coordinator holder/epoch/heartbeat, counts (cards, claims, locks, outbox pending/in-flight, sync state, manifest digest/status), and issues; read-only |
| `serve --db <path> --instance <id> --port <n> [--host 127.0.0.1] [--tls-cert <file> --tls-key <file>] [--repo owner/name] [--repo-dir <checkout>] [--app-id N --installation-id N --app-key-file <file>] [--dispatch-interval-ms N] [--poll-interval-ms N] [--enqueue-interval-ms N]` | Loopback plain HTTP allowed; LAN bind needs `--tls-cert`/`--tls-key` from `lan-cert` (no VPN); runs the hardened app (backoff + redacted logs) and stays alive while serving. Runs a 1-second maintenance tick (lease expiry, wakes, breaker, no-reviewer alert, sync timeout). `--repo-dir` names the base checkout used for bundle validation and to seed the push sandbox with base commits; it is required when the three App flags are given (without it every bundle submit fails with `BUNDLE_REJECTED`). With the three App flags, attaches the seven GitHub outbox handlers (`runtime.ts`), the read-only review packet reader (`reviewReader`), the `CI gate` reader (`checkGate`) and the automatic enqueue driver (`EnqueueDriver`, interval `--enqueue-interval-ms`, default 15000, min 1000), dispatches the outbox every `--dispatch-interval-ms` (default 2000, min 200), and runs the batched queue poller (`poller.ts`) with base interval `--poll-interval-ms` (default 10000, min 1000); with `--repo-dir` also fast-forwards the canonical checkout to `origin/main` (only on `main`, `--ff-only`, section 6.10) at startup and after a dispatch with `done > 0` |
| `import --db <path> --dir <backlog> --state <state.json> [--lock <cards.lock.json>] [--git-dir <dir>] [--dry-run] [--allow-lock-drift]` | C7 cutover import into an **empty** coordinator DB: `--state` is required (v4 statuses; missing card status = `ready`; only `accepted`/`ready`/`blocked` are accepted, other statuses refuse the import until v4 is drained); lock drift refuses the import unless `--allow-lock-drift` is given; `--dry-run` uses an in-memory DB and creates no file; force-blocks open cards with `GATE_PATH_PROTECTED`, `INVALID_PATH`, `DUPLICATE_FOLD`, `FORBIDDEN_WRITE_PREFIX`, `CASE_COLLISION` or `NEEDS_SWEEP` (`status = 'blocked'`, `redefinition_required = 1`), imports accepted cards as-is, and writes `cards`, `card_scopes` and audit rows in one transaction. Prints `{ ok, dry_run, total, counts, forced_blocked }` |
| `breaker clear --db <path> [--by <actor>]` | C5: early circuit-breaker clear by an online reviewer (audit + board `breaker.closed`); prints `{ ok, breaker_state: 'closed', cleared }` |
| `reconcile-merged --db <path> --card <ID> --pr <n> [--by <actor>] [--dry-run]` | Pilot-1 repair: restores a PR that merged after a false `unknown` ejection to `landing`/`merged` with approval fields from the approved review, releases locks and queues one `accept_card` row (section 6.11); the coordinator still verifies the PR on GitHub. Prints the repair report; exit 1 when a proof check fails |
| `lan-cert --out-dir <dir> --host <lan-ip-or-name> [--san <extra,...>] [--days N] [--force]` | Self-signed LAN TLS cert + key outside the repo (openssl once); prints cert path, fingerprint, and hint, never the key. LAN clients copy the cert and set `ca_file` in `client.json` |
| `cards lock\|verify\|report --dir <backlog> --lock <lock> [--state <state.json>] [--git-dir <dir>] [--write] [--strict] [--out <file>]` | C3 card tools: golden lock generate/verify with freeze checks, authoring report, conflict report (see `CARDS.md` section 7) |
| `slot-token add\|rotate\|revoke --db <path> --slot <id> [--role worker\|reviewer] [--token-file <path>]` | C4: token plaintext goes to stdout once, or to a 0600 file outside the repo (never printed); DB stores only the hash; rotate/revoke take effect immediately |
| `doctor --db <path> [--dir <checkout>]` | C2/C4: health report; with `--dir` also compares the approved manifest digest with the checkout |
| `check-gate --db <path> --dir <checkout> [--ref origin/main]` | C4: hashes protected gate files on the git ref; a mismatch sets `gate_manifest_status = drift`, emits a board event + audit row, pauses enqueues (exit 1) |
| `backup create --db <path> --work-dir <dir> --out-dir <dir> [--offhost <dir>] [--repo <dir>] --key-file <file>` / `backup verify --backup <file> --key-file <file>` / `backup restore --backup <file> --target <db> --key-file <file> [--overwrite]` | C4: encrypted snapshot (`VACUUM INTO`, integrity check, AES-256-GCM, off-host copy checksum, retention: default 1 per day for 7 days, no hourly copies, newest kept; user decision 2026-12-21); verify; restore to a fresh DB with integrity/row-count/manifest-digest checks; key file holds a base64 32-byte key or a passphrase. `serve --backup-dir <dir> --backup-key-file <file> [--backup-offhost-dir <dir>] [--backup-interval-ms N]` runs `startBackupLoop` (default 60 s, min 1000 ms, single-flight) |
| `ruleset plan` / `ruleset drift --current <ruleset.json> [--repo-settings <repo.json>]` | C4: print the v5 ruleset template (live blocked) / compare a ruleset read-back and repo settings (`allow_auto_merge: false`, default branch `main`) with the template (exit 1 on drift). No apply command in C4 |
| `worker wait --config <client.json> [--cursor N] [--timeout-ms N]` / `worker reconcile ...` / `worker run --config <client.json> --repo <dir> --worktrees <root> --pc <pc> --slot <slot> --work-cmd <command> [--roster <file>] [--base-ref <branch>] [--heartbeat-ms N] [--session-heartbeat-ms N] [--push-timeout-ms N] [--max-claims N]` | C6: fail-closed worker client commands; `wait` sends a slot session heartbeat before it parks so the coordinator can wake it; `reconcile` removes leftover claim worktrees only and never releases a live claim; `run` validates the roster slot role/PC, waits, claims, prepares a fresh worktree, heartbeats, pushes, waits for push, submits and cleans up; work command gets `V5_*` env vars and its stdout goes to stderr |
| `worker heartbeat --config <client.json> [--claim <id>]` / `worker watch --config <client.json> --claim <id> --slot <slot> [--interval-ms N] [--max-ms N]` / `worker claim --config <client.json> --card <ID> --repo <dir> --worktrees <root> --pc <pc> --slot <slot> [--roster <file>] [--base-ref <branch>] [--no-watch] [--watch-interval-ms N] [--watch-max-ms N]` / `worker submit --config <client.json> --repo <dir> --worktrees <root> --pc <pc> --slot <slot> --card <ID> --claim <id> --epoch <N> [--title <text>] [--body <text> \| --body-file <file>] [--base-ref <branch>] [--base-sha <sha>] [--roster <file>] [--push-timeout-ms N] [--wait-timeout-ms N]` / `worker release --config <client.json> --repo <dir> --worktrees <root> --pc <pc> --slot <slot> --claim <id> [--roster <file>]` | C7 chat worker helper (`ChatWorker` in `worker-chat.ts`): fail-closed one-shot commands for a chat slot. `claim` refreshes the session heartbeat, claims the card, resolves the base commit and branch (`--base-ref`, else `main`), creates a fresh worktree and prints the claim context (`base_branch` echoed) plus the `V5_*` env map; it refuses with `WORKTREE_EXISTS` while the slot has a claim worktree on disk, and a prepare failure releases the claim. `claim` also starts a detached `worker watch` lease keeper (`claim-watch.ts`, state files in the OS temp folder): it refreshes the slot session and claim lease every 30 s for up to 60 min by default, exits when the claim ends (submit, release, lease loss), and `worker submit`/`worker release` write a stop file for it; `--no-watch` disables it and the JSON `watch` field reports `enabled`, `pid`, timings and `state_file`. `heartbeat` refreshes the slot session and, with `--claim`, the claim lease. `submit` checks the worktree branch, clean tree and a commit on top of the base (explicit `--base-sha` or merge-base with the base branch), refreshes both heartbeats, uploads the bundle, waits for `claim.pushed` from a cursor snapshotted before the push (fails on `claim.push_failed`, lease end, head mismatch or timeout; a deduplicated push reads its event from history), submits with title/body and `base_branch` from `--base-ref` (else `main`) and removes the claim's worktree; a `CARD_STATE` claim heartbeat retries the idempotent `submitClaim` for the same head (lost submit response succeeds with `dedupe: true`), otherwise `LEASE_LOST` fail-closed. Failures keep the claim and worktree for fix-and-retry or `worker release`. `release` releases the claim and removes that claim's worktree only; an already-ended claim reports `already_ended: true` and is still cleaned; other release errors leave the worktree untouched. `claim`/`submit`/`release` validate the roster slot role/PC when `--roster` is given. Coded `WorkerLoopError`/`ClientConfigError` codes appear in the CLI stderr JSON |
| `reviewer pool report|drafts|show|propose|approve|reject|withdraw|split|audit|sync --config <client.json> ...` | C7 reviewer pool work over `CoordinatorClient` (fail-closed): `report`; `drafts [--state <s>] [--card <ID>]`; `show --draft <id>`; `propose --file <card.md> [--note <text>] [--split-of <ID>] [--repo <dir>]` (CRLF input is normalized to LF; `--repo` adds tracked files for the sweep/coverage check); `approve|reject --draft <id> [--note <text>]`; `withdraw --draft <id>`; `split --card <ID> --drafts <file1,file2,...> [--note <text>] [--repo <dir>]`; `audit --card <ID> --verdict ok|follow_up --note <text> [--follow-up-file <card.md>] [--repo <dir>]`; `sync`. See CONTRACT section 4 for the routes and section 6.6 for the sync lifecycle |
| `reviewer wait --config <client.json> [--cursor N] [--timeout-ms N]` / `reviewer packet --config <client.json> --review <id>` / `reviewer run --config <client.json> --pc <pc> --slot <slot> --review-cmd <command> [--repo <dir>] [--roster <file>] [--heartbeat-ms N] [--session-heartbeat-ms N] [--max-reviews N]` | C7: fail-closed reviewer client commands; `run` validates the roster slot is a reviewer on that PC, waits for `review.available` or a timeout, claims (oldest unleased, PR must be open), fetches the packet, heartbeats the review lease, runs the review command asynchronously in the `--repo` working directory (default: current directory) with `V5_PACKET_FILE`, `V5_VERDICT_FILE` and binding `V5_*` env vars, applies the verdict file (`approve` or `changes` with non-empty `note`), and cleans up. Heartbeats continue while the command runs; abort kills the command and makes no verdict apply. Review command stdout goes to stderr; the CLI prints a JSON summary |

## 11. Invariants (checked by the C2 suite)

- One active claim per card (partial unique index) and one active review per
  card; epochs never repeat (`UNIQUE (card_id, epoch)`).
- Every write transaction and every outbox dispatch checks the coordinator
  epoch/instance; takeover requires a stale heartbeat (>30 s) and fences the
  old coordinator; the new coordinator adopts `pending`/`in_flight` rows.
- WIP cap includes `changes`; `changes → claimed` adds no net WIP; sweep
  claim is single-flight and blocks other new claims.
- Locks are case-folded, acquired atomically for multi-path claims, kept
  while claimed or `in_review`/`queued`/`landing`; a `changes` card holds no
  locks (request-changes, ejections and release/expiry release them);
  released on accept or redefine too.
- A lease sweep returns only `claimed`/`submitting` claims; `in_review`,
  `queued` and `landing` keep state and lock with no heartbeat; `changes`
  holds no lock.
- Release or expiry during an in-flight push quarantines the branch, skips
  enqueue, and the next epoch uses a fresh branch.
- A void during an in-flight enqueue adds a `dequeue_pr` row by PR node id
  (no `expectedHeadOid`) and never accepts a stale head.
- Crash before/after the GitHub effect for every outbox action adopts once
  with no duplicate effect, entry, or event.
- Stale epoch: an old claim cannot heartbeat, push, submit, or release after
  a new epoch starts (`STALE_EPOCH`).
- Review lease is FIFO, exclusive, 15-minute sliding, force-released at 60
  minutes; expiry re-queues at the front, emits `review.expired`, and wakes
  the next waiting reviewer with `review.available`; takeover supersedes the
  old lease. Reviewer wake is FIFO over eligible waiting reviewers; a new
  review is announced only after its PR is open, and a reviewer's own
  exclusive re-review parks it as online and waiting.
- Re-review first refusal: the prior-epoch `changes_requested` reviewer gets
  5 minutes from the new claim's submit time only while online and waiting,
  only on the oldest unleased review, and only when the current claim has no
  review row. Other reviewers get `NOT_OWNER` with `old_slot` and
  `exclusive_until`; `claimReview()` without `card_id` skips the reserved
  oldest review and takes the next unreserved one (or `NOT_OWNER`).
- Review packet: only the active review owner can read it; it binds the
  current head/scope/manifest, redacts and clips untrusted text, reports
  scope-check results, returns partial `available: false` fields when the
  GitHub reader is absent or fails, and fails with `LEASE_EXPIRED` if the
  lease is lost during remote reads.
- No-reviewer alert: zero online reviewer slots plus an unleased `in_review`
  card waiting more than 5 minutes emits one board event and audit row (and
  `meta.review_no_reviewer:<claim_id> = 1`) per unleased episode, never moves
  the card to `changes`, and clears the marker when a reviewer claims it.
- Approval binds head, epoch, scope digest, and manifest digest; any change
  voids it. Request-changes releases locks: rounds <3 stay `changes`, round
  ≥3 blocks with `redefinition_required`.
- Reviewer pool work (C7): only unrevoked reviewer slots can read the pool
  report and drafts, propose, approve, reject, split, audit and sync
  (`NOT_OWNER` otherwise); only the author can withdraw a `proposed` draft;
  proposed content must pass the v5 definition and `validateAuthoring` rules
  (`GATE_PATH_PROTECTED` for protected gate paths, `SCOPE_VIOLATION` for
  other authoring issues, `INVALID_REQUEST` for malformed definitions or
  unknown deps); dependencies must name an existing card or an open draft;
  an accepted card is never split or rewritten; `splitCard` blocks a
  `ready`/`blocked`/`changes` card with `redefinition_required = 1` (a
  `changes` split ends its active claim as `redefine` and releases locks) and
  creates at least one replacement draft; approved drafts sync only through the sync PR flow
  above, and new cards become `ready` only after the sync PR merge proof.
- Automatic enqueue (C7): only `approvedAwaitingEnqueue()` cards with a
  completed successful `CI gate` check run on the exact approved head from
  the Actions integration are enqueued by `EnqueueDriver`; a missing, pending,
  failed or other-app check run, a paused/blocked state, or a drifted manifest
  never enqueues.
- Wait wake is FIFO: the oldest eligible waiter that has a claimable card
  gets it; if that waiter has none, the next eligible waiter is tried. A
  waiter is eligible when its slot is an unrevoked worker with a fresh 60 s
  session heartbeat, no active claim in `claimed`/`submitting`/`in_review`
  and no active review lease. The next card mirrors `claim`: the slot's own
  `changes` card inside its 5-minute first-refusal window first (exclusive),
  then the conflict-free `ready`/`changes` card with the highest unlock count
  (non-accepted cards listing it in `deps`), ties by creation time then card
  ID (unlock-first ordering, C7); lock conflicts,
  `ready` cards at the WIP cap and cards during a sweep are skipped. A
  `changes` card in its window is reserved for the old slot only while that
  slot is online and waiting; otherwise any worker gets it (non-exclusive).
  Wake triggers: a worker `wait` on a claimable, non-exclusive card
  (immediate; a busy worker parks), `addCard`, `claimCard`, `releaseClaim`,
  `expireLeases`, outbox completion, `slotHeartbeat` and request-changes. A
  parked old slot in its window keeps the reservation and gets its exclusive
  card on the next wake trigger. `wait` also delivers pending slot-targeted
  events (e.g. `claim.pushed`, `claim.expired`) to a parked waiter when they
  are emitted; `claimable=0` parks without announcing cards (worker push
  wait). `POST /v5/slots/heartbeat` keeps a slot online for wake eligibility.
- Bundle validation rejects bad SHA, wrong base, non-ancestor base,
  non-fast-forward, out-of-scope, oversize, symlink, submodule, protected
  paths, and invalid paths; duplicate pushes are idempotent.
- Events are persisted with a monotonic sequence; a `wait` cursor never
  repeats or skips an event; an unknown slot wait is `NOT_FOUND`.
- Queue ejection/retry: one automatic `failed_checks` retry per
  `(card, epoch, head)` after 60 s with the same epoch/approval; a second
  `failed_checks`, a manual/base-conflict ejection, or an `unknown`/empty
  removal after the 30 s transient grace moves the card to `changes` and
  releases its locks; a closed PR is ejected at once; infra failures never
  charge the code retry
  and back off 60 s → 5 min → 10 min; 3 infra failures in 10 min pause new
  enqueues (`INFRA_HOLD`). Gate-maintenance PRs are never auto-enqueued.
- Merge proof: a PR merged before its record exists is accepted once from
  read-back only when head = approved head and the approval binding holds;
  mismatches emit `merge.proof_mismatch` and never accept.
- Breaker: 3 `failed_checks` ejections in 10 min or 2 consecutive failed
  auto-retries open it and new enqueues get `BREAKER_OPEN`; it auto-closes
  after 10 min with no ejection, or early via reviewer CLI `breaker clear`.
- Scope additions are rejected: `expandScope` returns `SCOPE_CONFLICT` for a
  held path, else `SCOPE_VIOLATION`; shrinking is free and voids approval.
- Accepted deps promote: on `accept_card` done, blocked cards with
  `redefinition_required = 0` whose deps are all accepted become `ready`.
- Push lease: `defaultGitPush` pushes with
  `--force-with-lease=refs/heads/<branch>:<observed sha>` after `ls-remote`.
- Canonical checkout: `fastForwardCanonical` only fast-forwards `main` with
  `merge --ff-only`; other branches, detached HEAD and dirty conflicts are
  reported, never forced.
- Reconcile repair: `reconcile-merged` verifies card, scope, manifest, claim
  head and approved review; sets the card directly to `landing`, restores PR
  approval fields and queues `accept_card` once; GitHub proof still applies.
- Poller: one batched GraphQL query per tick for all queued/landing PRs; 60%
  of the 3,000-point self-cap slows polls to 20 s, 80% pauses new enqueues
  (`RATE_PAUSED`) with one alert, and the self-cap is never exceeded; poll
  ticks also auto-clear the breaker.
