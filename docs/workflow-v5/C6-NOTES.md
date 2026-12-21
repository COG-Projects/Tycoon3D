# Workflow v5 — C6 notes (in progress)

Date: 2026-12-21. **C6 local parts 1–3 done; the rest of C6 needs C7 wiring or
the pilot.**

## Done locally (C6 part 1)

- **Per-claim worktrees and safe names** — `packages/coordinator/worktrees.ts`:
  - `safeNameIssue` / `assertSafeName`: letters, digits, `.`, `_`, `-`; must start
    with a letter or digit; no trailing dot; no Windows reserved names; ≤64
    characters. Rejects traversal, path separators, spaces, empty names.
  - `cardBranchName`: `card/<ID>-<slot>`, or `card/<ID>-<slot>-q<epoch>` when a
    fresh branch is needed. `core.ts` now uses this helper for claim branches.
  - `worktreePathForClaim`: validated path
    `<root>/<pc>/<slot>/<card>-e<epoch>-c<claimId>`, always inside the root.
  - `createClaimWorktree`: clears any stale directory at the target, prunes,
    then `git worktree add -B <branch> <path> <baseSha>` with hooks disabled.
    The base must be a 40-character SHA and the branch must match the claim
    branch. Fresh worktree per claim; the card branch resets to the claimed
    base.
  - `removeClaimWorktree`: refuses paths outside the root, removes and prunes;
    removes unregistered leftovers too. `listWorktrees` lists registered paths.
- **PC roster config** — `packages/coordinator/roster.ts`: `PcConfig` (`id`,
  `account`, `host`, `coordinator?`, `workers`, `reviewers`, `max_open?`),
  `defaultPcConfig` (PC1: 4 workers + 1 reviewer, `127.0.0.1`, max 5 open),
  `defaultRosterConfig`, `validateRosterConfig` (duplicate PC or slot ids,
  unsafe names, `max_open` 1..5, slot count ≤ `max_open`, at most one
  coordinator, host and account required, at least one worker and reviewer),
  `rosterSlots`, `roleOfSlot`, `parseRosterConfig`. Growth from 1 PC to 5 PCs is
  config only: 25 slots = 20 workers + 5 reviewers, 5 per PC.
- **Tests:**
  - `tests/coordinator/c6-worktrees.test.ts` (3): safe-name matrix; a real git
    repo test that creates a worktree at the base SHA, checks the branch,
    re-claims after a local commit with the branch reset to base, gets a
    distinct `-q2` fresh branch, clears a stale directory, and refuses bad
    branch/base/outside-root input; coordinator claim branch equals
    `cardBranchName`.
  - `tests/coordinator/c6-load.test.ts` (4): roster growth and invalid
    configs; 25 chats and 12 queued items with disjoint scopes (12 claims, one
    unique lock each, locks freed on release, ≤14 active claims); a 21-card
    independent fixture (20 active claims at the cap, 21st gets `AT_CAPACITY`
    with cap 20, 1 of 21 attempts at capacity = 4.8 %, then succeeds after one
    release, all locks freed); 12 cards in 3 shared-file groups with 20 workers
    (conflicts occur, no deadlock, every card completed, no lock overlap, locks
    freed, 5 rounds); wake goes to the oldest eligible waiter only (second
    waiter times out).
  -   Coordinator suite: 141 tests in 24 files pass; `cutover:check` 10/10.
- **CI flake fix:** the C2 CLI test in `tests/coordinator/cli.test.ts` that runs
  `cards verify|report|lock` spawns the CLI about 8 times and exceeded bun's
  5 s default timeout once under full-gate load on PR #241 (it passes alone in
  about 2.4 s). Both tests in that file that spawn the CLI now have an explicit
  30 s timeout; no assertions changed.

## C6 part 2: worker worktree manager

- `packages/coordinator/worker.ts`:
  - `parseClaimWorktreeName`: parses a claim worktree folder
    `<card>-e<epoch>-c<claimId>`; rejects other names and non-positive epoch or
    claim id.
  - `WorkerWorktrees` (one per PC and slot; validates `pc` and `slotId` with
    `assertSafeName`, and keeps `slotDir()` inside the worktree root):
    - `prepare(claim)` creates the fresh claim worktree at the claimed base SHA
      through `createClaimWorktree`; calling it again for the same claim returns
      the same worktree; a new claim always gets its own fresh worktree.
    - `finish(claimId, epoch?)` removes that claim's worktree and prunes.
    - `reconcile(activeClaims)` lists the slot folder and registered worktrees,
      keeps worktrees of active claims (`claimId` plus optional `epoch` match),
      and removes every other claim worktree, including expired claims and
      unregistered leftovers. Other slots and paths outside the slot folder
      are never touched. `tracked()` lists the worktrees this manager made.
- Tests: `tests/coordinator/c6-worker.test.ts` (3) with a real git repo in temp
  directories: name parsing and unsafe pc/slot rejection; fresh worktree at the
  claimed base, idempotent `prepare`, local edits discarded on `finish`, git
  worktree list cleaned; reconcile keeps active claims, removes an expired
  claim, an ended epoch, a same-claim old epoch and a stale leftover, and leaves
  another slot's worktree alone. Coordinator suite: 149 tests in 26 files pass;
  `cutover:check` 10/10.
- Not verified: the manager is a library only. It is not wired to the
  coordinator HTTP client, the event wait loop or a worker process entry point
  yet; no real multi-PC run.

## C6 part 3: claimable wakes, worker loop and worker CLI

- **Claimable card wakes** (`core.ts`): workers now learn of free cards instead
  of only `changes` cards.
  - `nextClaimableForSlotLocked`: picks the slot's own `changes` card inside
    the 5-minute first-refusal window first (exclusive), then the oldest
    conflict-free `ready`/`changes` card. It mirrors `claimCard`: a `changes`
    card inside its window is reserved for the old slot and skipped by others
    only while the old slot is online and waiting; otherwise any worker can
    take it (non-exclusive, `first_refusal_until` = window end). Skips cards
    whose scope overlaps another card's lock, `ready` cards at the WIP cap,
    and cards while a sweep claim is in flight.
  - Wake eligibility (`slotEligibleForWake`): unrevoked worker slot, fresh
    60 s session heartbeat, no active claim in `claimed`/`submitting`/
    `in_review`, no active review lease. The same rule gates the immediate
    wake in `wait`, so a busy worker parks instead of being handed a card.
  - `notifyNextClaimable`: wakes the oldest eligible waiter that has a
    claimable card (FIFO with fallback to the next eligible waiter). It runs
    after `addCard` (ready cards), `claimCard` (next waiter gets the next
    card), `releaseClaim`, `expireLeases`, `dispatchOutbox` (accept frees
    capacity) and `slotHeartbeat` (a slot came online).
  - `wait`: a worker that registers with a claimable, non-exclusive card gets
    a `card.claimable` event at once. A parked old slot in its window is not
    woken at registration; it keeps the reservation and gets its exclusive
    card on the next wake trigger (the C2 first-refusal test is unchanged).
    `wait` also takes `claimable: false` (`GET /v5/wait?...&claimable=0`):
    it parks without announcing cards (used while a worker waits for its
    push).
  - `deliverSlotEvents`: after `dispatchOutbox` and `expireLeases`, parked
    waiters with pending slot-targeted events (e.g. `claim.pushed`,
    `claim.push_failed`, `claim.expired`) get them at once, with the same
    event batch a cursor replay would return. This keeps the cursor rule
    (never repeat or skip an event).
  - `POST /v5/slots/heartbeat` (any slot) + `CoordinatorClient.slotHeartbeat`
    refresh the 60 s slot session heartbeat that wake eligibility uses.
- **Worker slot loop** (`packages/coordinator/worker-loop.ts`):
  - `WorkerLoop` runs `wait → claim → prepare worktree → work → commit →
    bundle → push → wait claim.pushed → submit → cleanup` over the fail-closed
    client port (`WorkerClientPort`, satisfied by `CoordinatorClient`).
  - `nextClaim` consumes the event cursor, skips claim retry codes
    (`NOT_OWNER`, `SCOPE_CONFLICT`, `AT_CAPACITY`, `CARD_STATE`, `NOT_FOUND`),
    and throws fail-closed errors (auth, protocol, network). Own
    `card.changes` events are tried before `card.claimable` events.
  - `completeClaim` resolves the base (claim base, else `origin/<branch>`, else
    local branch; branch names with `..` or a leading `-` are rejected), creates
    the fresh worktree, keeps it via `reconcile([{claimId, epoch}])`,
    heartbeats the claim lease while `work` runs (default 60 s; a heartbeat
    failure aborts `work` and ends with `LEASE_LOST`), requires a clean worktree
    with a new commit (`WORKTREE_DIRTY`, `NO_COMMIT`), builds the bundle
    (`base..HEAD`), uploads it, waits for `claim.pushed` in a cards-off park
    (`waitEvents(cursor, timeout, { claimable: false })`, so a second ready
    card is never announced or taken; `claim.push_failed` → `PUSH_FAILED`,
    timeout → `PUSH_TIMEOUT`), submits, removes the worktree and reconciles.
    Card events that follow the claim event in one batch move to
    `pendingEvents` (the cursor has passed them; nothing is dropped). A failed
    worktree preparation is cleaned up like any other failure. On failure the
    client releases the claim (best effort; a release during an in-flight push
    is logged as pending quarantine), removes the worktree and rethrows.
  - `run` reconciles leftovers at start, sends the slot session heartbeat (a
    failure stops the loop with `SESSION_LOST`, including a failure while work
    runs), and stops on abort or `maxClaims`. The work context exposes
    `signal` (aborted on lease loss, session loss or stop).
  - Helpers: `resolveClaimBase`, `createClaimBundle`, `worktreeHead`,
    `isWorktreeClean`, `WorkerLoopError`.
- **Worker CLI** (`cli.ts` `worker`):
  - `worker run --config --repo --worktrees --pc --slot --work-cmd <cmd>
    [--roster] [--base-ref] [--heartbeat-ms] [--session-heartbeat-ms]
    [--push-timeout-ms] [--max-claims]` runs the loop; the work command runs in
    the fresh worktree with `V5_SLOT`, `V5_CARD_ID`, `V5_CLAIM_ID`, `V5_EPOCH`,
    `V5_BRANCH`, `V5_WORKTREE`, `V5_BASE_SHA`, `V5_SCOPE`. With `--roster` the
    slot must be a worker on that PC. The work command inherits stdin and
    stderr; its stdout goes to stderr so the final JSON summary stays clean.
  - `worker reconcile --repo --worktrees --pc --slot [--keep <claimId[:epoch]>,…]`
    removes ended, expired and leftover claim worktrees for one slot.
  - `worker wait --config [--cursor N] [--timeout-ms N]` prints the next event
    batch (prompt helper).
- **Tests:** `tests/coordinator/c6-wake.test.ts` (8): ready-card wake to the
  oldest waiter only; existing ready card at once, oldest first; lock-conflict
  skip and non-conflicting wake; first refusal applies only while the old slot
  is online and waiting; a parked old slot keeps first refusal and gets its
  exclusive card on the next wake trigger; a busy worker parks and is woken
  after it releases its claim; `claimable: false` parks without announcing
  ready cards; slot heartbeat route + Idempotency-Key.
  `tests/coordinator/c6-worker-loop.test.ts` (8): full loop over a real HTTP
  `createApp` + `CoordinatorClient` + real git worktree (wait → claim →
  commit → bundle → fake push outbox → submit → cleanup, heartbeats counted);
  work throw → release + cleanup; `WORKTREE_DIRTY` and `NO_COMMIT`; lease loss
  during work → `LEASE_LOST` + cleanup; rejected push → `PUSH_FAILED` +
  cleanup; the push wait does not announce or consume a second ready card
  (exactly one `card.claimable` event); slot session loss during work →
  `SESSION_LOST` + cleanup; CLI `worker reconcile` and `worker run`
  end-to-end against a live loopback hardened host with `--roster` validation.
  `tests/coordinator/wait.test.ts`: the C2 "nothing new" timeout check claims
  the announced card first (a still-claimable card is announced again by
  design at wait registration).
  Coordinator suite: 165 tests in 28 files pass; `cutover:check` 10/10.
- Not verified: the loop ran against the fake GitHub outbox handlers only;
  no real GitHub push/PR from the loop and no real multi-PC run.

## Not done yet (rest of C6)

- Prompts and role docs for workers/reviewers (`docs/agents/**` is C7 work).
- Remaining C6 exit items that depend on the live gate or multi-PC setup:
  reviewer crash → lease expiry takeover in a real 25-chat run, first-refusal
  and 5-minute online waiting window measured under load, third change round →
  `redefinition_required` + `blocked` with lock release (core C2 rule, not
  re-exercised here), AT_CAPACITY wait share measured on a real pool.
- Old slot offline/busy at first refusal → immediate claim by another: core
  first-refusal rule is covered in C2 tests; not repeated in the 25-slot sim.

## Not verified

- No real multi-PC run: all 25 slots were simulated in one coordinator process
  on PC1.
- Worktree tests used real git on this PC in temp directories; Linux/macOS
  behavior was not run.
- No live or GitHub changes in this slice.
- Worker loop and CLI used a real loopback HTTP host and real git worktrees
  with the fake GitHub outbox; no real GitHub write call was made. Windows
  `--work-cmd` shell quoting was exercised on PC1 only.
