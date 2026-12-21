# Workflow v5 — C6 notes (in progress)

Date: 2026-12-21. **C6 local part 1 done; the rest of C6 needs C7 wiring or the pilot.**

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

## Not done yet (rest of C6)

- Worker process that uses `rosterSlots` + `createClaimWorktree` +
  `removeClaimWorktree` around `wait → claim → work → commit → push → submit →
  wait`, with cleanup when a claim ends or the lease expires.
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
