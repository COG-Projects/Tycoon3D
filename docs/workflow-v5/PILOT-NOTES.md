# Workflow v5 — 2-PC pilot runbook (C7)

Date: 2026-12-21. **v5 transition workflow and the `v5-main` ruleset are live;
classic protection is deleted. The live docs swap is done: AGENTS.md and the
role index now describe workflow v5. Legacy v4 files remain for reference.**
This file is the runbook for the pilot.

## 1. Pilot setup (user decision, 2026-12-21)

- **2 PCs, 1 Freebuff client per PC, 10 chats total**:
  - **PC 1** (`pc1`, coordinator host, `taskmaster-a1`): 1 reviewer
    (`taskmaster-a1`) + 4 workers (`agent-a1`..`agent-a4`) = 5 chats.
  - **PC 2** (`pc2`, `taskmaster-b1`): 1 reviewer (`taskmaster-b1`) + 4
    workers (`agent-b1`..`agent-b4`) = 5 chats.
- Roster file: [`pilot-roster.json`](pilot-roster.json) (validated by
  `validateRosterConfig`; at most one coordinator PC; `max_open: 5` per PC).
  Copy it to both PCs outside the repo or pass it with `--roster`.
- This is smaller than the plan's 5-PC, 25-chat gate. Report pilot counts and
  rates honestly: **2 PCs, 10 chats (2 reviewers + 8 workers)**, measured
  against the same 1-agent baseline. The 5-PC layout stays the growth target.
- **Run length (user decision, 2026-12-21):** baseline **1 h** and pilot
  **1 h** (shortened from the plan's 2 h). Report the real durations and
  counts honestly; 1 h of runs cannot measure the 1% flake SLO.
- Default per-PC layout stays 1 reviewer + 4 workers; growth is config only.

## 2. Local readiness (done on `workflow/c7-pilot-ready`)

- Unlock-first claim ordering (own `changes` card first, then unlock count,
  creation time, ID).
- Reviewer pool work: `reviewer pool report|drafts|show|propose|approve|reject|withdraw|split|audit|sync`,
  HTTP routes `/v5/pool/*`, `card_drafts` / `card_audits`, sync PR flow with
  rebuilt `cards.lock.json` (files flow on `board/cards-sync`, PR-head
  `CI gate`, merge proof, one retry, block on second failure/timeout).
- Automatic enqueue driver in `serve`: reads PR-head `CI gate` (Actions app,
  exact head) and calls `requestEnqueue` for approved PRs; interval
  `--enqueue-interval-ms` (default 15000).
- v4 card/state import CLI into an empty coordinator DB.
- Prompts and roles updated: unlock-first order, pool CLI, 2-PC roster.
- Tests: coordinator suite 226 tests in 35 files (235 with docs contract),
  typecheck, `cutover:check` 10/10. No live GitHub or live DB change.

## 3. Gated steps before the pilot (in order)

1. **Transition workflow PR (user approval).** Gate-maintenance PR #258
   (`Gate-Change: <reason>`, branch `workflow/c7-transition-gate`, changes
   only protected gate paths: `.github/workflows/ci.yml`,
   `packages/board/policy.ts`). It adds `merge_group`, the base-worktree scope
   step, the `CI gate` job, and `docs/ideas/**` in tooling paths. CI on PR #258
   was green (`PR check`, `E2E smoke`, `CI gate`). Its body also had
   `Workflow: tooling` because the live v4 scope gate needed it before
   cutover. **PR #258 merged 2026-12-21 as `4c573de` after user approval.**
   `CI gate` now runs only on `pull_request` and `merge_group` (push runs skip
   it); `merge_group` CI was verified after the ruleset was applied (PR #261,
   run 50896008185, plus PRs #263 and #264).
2. **Backup copy to PC2.** Done (user). Repeat before risky steps: copy the
   newest `*.t3backup` from `E:\Freebuff Project Backups\tycoon3d\` to PC2.
3. **Freeze and drain v4** (PLAN 11.1 step 1). **Done 2026-12-21:** old
   test coordinator stopped (port 5185 free); drained state copy and classic
   protection JSON saved in `~/.tycoon3d/cutover/`
   (`classic-protection-main.json`, `classic-protection-workflow-v4.json`,
   `v4-state-drained.json`). v4 stays drained.
4. **Transition workflow merged** (PR #258, `4c573de`). Push CI on `main` is
   green (`Full check (main)` and `E2E smoke` pass; `PR check` and `CI gate`
   are skipped on push by design).
5. **Swap protection with the user's `gh`** (PLAN 8.2 / 11.1 step 3).
   **Done 2026-12-21:** ruleset `v5-main` (id `30155374`) active with
   `CI gate` required, merge queue (squash, 1–5 entries, 2 builds, 30 min),
   `bypass_actors: []`, `allow_auto_merge: false`; saved in
   `~/.tycoon3d/cutover/v5-main-saved.json`; `ruleset drift` ok; classic
   protection deleted on `main` and `workflow/v4` (GET 404). `merge_group` CI
   verified on the first queued PR #261 (run 50896008185) and on #263/#264;
   merge queue squash merges worked.
6. **Fresh coordinator DB and import** (existing
   `%USERPROFILE%\.tycoon3d\coordinator\coordinator.db` is an old test DB; do
   not reuse it):
   ```
   bun packages/coordinator/cli.ts import --db "%USERPROFILE%/.tycoon3d/coordinator/coordinator-v5.db" \
     --dir docs/backlog --state <drained v4 state.json> --dry-run
   ```
   `--state` is required; `--dry-run` uses an in-memory DB and creates no
   file. If the card files do not match `cards.lock.json`, the import refuses
   to run; regenerate the lock first (or pass `--allow-lock-drift` only when
   that drift is intended). Review `counts` and `forced_blocked`, then run
   again without    `--dry-run`. **Done 2026-12-21:** fresh `coordinator-v5.db` created and
   imported: 408 cards → 369 accepted, 27 ready, 12 blocked, 11 forced
   blocked (AUD-045, FLT-042..044, FND-055, QA-054..057, UI-047, UI-048).
   The v4 state reference was 369 accepted, 33 ready, 6 blocked. Open cards
   with protected gate paths, invalid/duplicate paths,
   case collisions, forbidden write prefixes or more than 20 covered files
   (`NEEDS_SWEEP`, wide without sweep) are imported `blocked` with
   `redefinition_required = 1`. Forbidden globs (`EXPLICIT_FILES_REQUIRED`,
   `TEST_GLOB`, `GLOB_ON_EXISTING_DIR`) are warnings and stay ready until a
   reviewer rewrites them.
7. **Gate manifest approval** (after the transition workflow is on
   `origin/main`, with no WIP cards):
   ```
   bun packages/coordinator/cli.ts gate-approve --db "%USERPROFILE%/.tycoon3d/coordinator/coordinator-v5.db" \
     --dir <checkout at origin/main> --by <name>
   ```
   **Done 2026-12-21:** approved by Crimson for `origin/main` at `e2e7a95`:
   32 paths + 32 `gate_manifest` rows, digest
   `821a87c3b1aed95ae3a926fd5af6c3d96e8574b463023d475032c040bbd4805a`; `doctor`
   ok, `issues: []`, wip 0, `sync_state: idle`, breaker closed,
   `checkout_matches: true`. Repeat only if the gate manifest drifts.
   **Re-approved 2026-12-24:** after gate-maintenance PR #379 (merge
   `17ecc28`), digest
   `748d6e4d9944987474e9461f2e683daf887d984538443fe3e0fd9b2bf1a62363`
   (32 paths), `doctor` issues empty, `checkout_matches: true`.
8. **Slots, tokens, clients** (all outside the repo; never commit or print
   tokens). **Done 2026-12-21.** Old files in `~/.tycoon3d/slots/` and
   `~/.tycoon3d/pc2/client.json` belong to the old test DB; do not reuse
   them. PC1 LAN IP is `192.168.178.101`; the TLS cert SAN still covers it
   (valid to Mar 2029). New tokens/clients are under `~/.tycoon3d/cutover/` (`slots/` token files,
   `clients/` client files and cert); none are in the repo. All 10 validate
   with `loadClientConfig`. The PC2 bundle (`pc2-v5-bundle.zip`) was
   delivered; PC2 reported setup good and the coordinator log shows 200
   `/v5/health` and `/v5/pool/report` calls.
   10 slots (`taskmaster-a1` reviewer, `agent-a1..a4` workers,
   `taskmaster-b1` reviewer, `agent-b1..b4` workers) via
   `slot-token add --db <db> --slot <id> --role worker|reviewer --token-file <path>`.
   Each chat gets its own `client.json`: `protocol: "5.0"`,
   `base_url: "https://<PC1 LAN IP>:5185"`, `slot_token`, `slot_id`, and
   `ca_file` pointing at the copied `coordinator-cert.pem` (regenerate with
   `lan-cert` if PC1's IP changed and copy the new cert to PC2).
9. **Start the coordinator on PC1** (TLS required for LAN; App flags attach
   handlers, poller, enqueue driver, review reader; backups on):
   ```
   bun packages/coordinator/cli.ts serve --db "%USERPROFILE%/.tycoon3d/coordinator/coordinator-v5.db" \
     --instance pc1-coord --host <PC1 LAN IP> --port 5185 \
     --tls-cert <cert.pem> --tls-key <key.pem> --repo COG-Projects/Tycoon3D \
     --repo-dir "<canonical checkout path>" \
     --app-id 6317297 --installation-id 195392300 \
     --app-key-file "%USERPROFILE%/.tycoon3d/github-app.pem" \
     --backup-dir "E:/Freebuff Project Backups/tycoon3d" \
     --backup-key-file "%USERPROFILE%/.tycoon3d/backup.key" \
     --enqueue-interval-ms 15000
   ```
   Verify with the fail-closed client: `GET /v5/health` / `status` shows
   `sync_state: idle`, `gate_manifest.status: ok`, `reviews.online_reviewers: 0`;
   startup JSON shows `enqueue_interval_ms: 15000`; backup logs show `ok: true`.
   `--repo-dir` is required with the App flags: bundle validation uses that base
   checkout and the push sandbox seeds its base commits from it. Without it
   every `worker submit` fails with `BUNDLE_REJECTED` or the push unbundle fails
   on a missing prerequisite commit.
   **Done 2026-12-21:** coordinator running on PC1 (listener PID 408 on
   `https://192.168.178.101:5185`, instance `pc1-coord`, epoch 1); health:
   protocol 5.0, sync idle, gate manifest ok, WIP 0, claims 0, breaker closed,
   rate limit normal, outbox pending/in_flight 0, backups `ok: true` every
   60 s (latest backup verified with `backup verify`). One old failed outbox
   row from superseded sync run 1 remains as history.
10. **Pool health before the baseline.** Reviewers run `reviewer pool report`
    and split/rewrite the `forced_blocked` cards with
    `reviewer pool split --card <ID> --drafts <files...> --repo <repo>` or
    `propose`, approve, and `pool sync`. Check the sync PR merges and the new
    cards appear `ready` in `pool report`. Keep at least a handful of
    conflict-free claimable cards for the 4 workers per PC (target ≥20
    independent ready for the 5-PC layout; report the real 2-PC number).
    **Done 2026-12-21:** all 11 `redefinition_required` blocked cards split
    into 20 validated replacement drafts, approved and synced. Sync run 1
    (PR #262) failed CI because six C3 tests hardcoded 408 cards and blocked;
    tooling PR #263 fixed the tests, PR #262 was closed and superseded by run
    2 PR #264 (`1bbaa95`), which merged through the merge queue. Pool report:
    369 accepted, 47 ready (all 47 claimable now), 12 blocked (the 11 split
    originals stay blocked + QA-051 deps unmet), 20 drafts synced, sync idle;
    max independent ready set = 24 (2-PC target ≥20). Use the replacement
    card IDs; the 11 split originals never become claimable.

## 4. Baseline and pilot runs

**Pre-test status 2026-12-21 (superseded by the records below): ready for the
1 h baseline (not started).** 47 ready cards, all claimable; sync idle; 0
active claims; no chat started.

**Recovery 2026-12-22:** test fix #288 merged (`3f9874f`). The two cards
blocked by the old hardcoded tests (UI-052, FLT-049) were moved to `changes`,
resubmitted on new main, re-reviewed and approved, auto-enqueued, and accepted
(new heads f7f6c73 and db9f04b). ECO-013 (agent-b1) was also reviewed and
accepted. Coordinator state after recovery: accepted 380, in_review 0, ready 36,
blocked 12, 0 active claims, breaker closed, sync idle, awaiting_ci 0.
Worktrees removed by submit; local branches retained.

**Docs swap landing 2026-12-22:** the swap also changes protected gate tests,
so it landed in three manual PRs. Gate-maintenance PRs #292 (`3f021d0`, the
AGENTS.md contract test accepts the v4 and v5 section sets) and #294
(`c788f2f`, the docs-budgets cutover test appends the full AGENTS.md budget
instead of 500 bytes) were merged through the queue after CI green (drain
window: 0 active cards), under the user's prep authority until Test 2. The
gate manifest was re-approved on `origin/main` after each merge; final digest
`924d6fc044306a40d41e44c468e6010186f658b32592601eabb2df7bd11d1815` (32 paths).
This tooling PR lands `AGENTS.md`, the role index and these notes.

**Baseline record 2026-12-22 (1 h, one worker chat `agent-a1` on PC1):** the
clock started at the first claim 13:13:28Z and the 60-min window ended
14:13:28Z (chat ran 13:13:44–14:00:30Z). Claims: 27 (13:13:28Z, expired
13:23:29Z), 28 (13:35:32Z, expired 13:54:06Z), 29 (13:58:06Z, submitted
13:59:10Z, PR #295 opened 13:59:14Z at head
`9e69be032b283afec36ca7f8341886d326f8bae0`). Totals: 3 claims, 2 lease
expiries, 1 submit, 0 accepted PRs, 0 reviews, 0 change rounds, 0 ejections,
0 retries, 0 `AT_CAPACITY` waits, 0 queue waits, 0 sync windows. The only
card was ECO-014, left `in_review`; `review.no_reviewer` fired at 14:04:11Z
(after the chat stopped, inside the 60-min window). Lesson: the chat called
`worker heartbeat` only once mid-run, so the claim lease expired twice;
PR #296/#297 add the automatic lease keeper.

**Pre-pilot flake fix 2026-12-22 (pulled forward):** PLAN.md section 5.6 and
the Phase 0 pre-C5 gate speed card list require an explicit timeout of at
least 20 s on `tests/save/FND-015.test.ts:726`; QA-019..QA-023 did not
include it. Card `QA-064` (reviewer pool draft 21, sync PR #298 `300c27e`,
card PR #299 `e9143d1`, accepted 16:50Z) adds `}, 20_000);` to the slow
`saveGame validates a JSON copy...` test before the pilot clock. No code
change and no assertion change; only the timeout argument.

**Pre-pilot ECO-014 review 2026-12-22:** `taskmaster-a1` took the queued
review (review 38, FIFO, head `9e69be0`) and requested changes (round 1):
the new `tests/ui/contractsPanel.test.ts` reads `src/**` as text, so the
QA-059 drift guard (`tests/coordinator/test-drift-guards.test.ts`) fails and
PR-head `CI gate` is red. PR #295 closed; ECO-014 is `changes` with first
refusal for `agent-a1`. Queue clear: in_review 0, open PRs 0, reviews queued
0, `review.no_reviewer` alerts 0, sync idle, gate manifest ok, awaiting_ci 0.
Pool: accepted 381, ready 35 (16 claimable now, 19 locked by ECO-014; max
independent ready set 18, 14 claimable now), blocked 12, changes 1. The pool
top-up below then lifts the independent ready set to 22.

**Pre-pilot pool top-up 2026-12-22 (PLAN 11.3 max independent ready ≥20):**
the pre-pilot review left the pool below the PLAN 11.3 scope gate (max
independent ready 18 < 20; 14 conflict-free claimable now). Reviewer pool
work (`taskmaster-a1`) split four overlapping ready cards into 8 replacement
drafts (drafts 22–29, approved): RD-033 → RD-034 (live train handler reservations) +
RD-035 (live tick runtime release); RD-032 → RD-036 (road-rule truck path
helper) + RD-037 (live truck movement wiring); FLT-048 → FLT-051 (render and
audio callers) + FLT-052 (UI and main callers); FLT-039 → FLT-053 (pure
service threshold and depot helpers) + FLT-054 (live day-rollover wiring).
Sync run 4 (PR #303, merge `036eb3d05c3f059e22b3c2a72629559ce99eaff4`) merged
through the queue after PR-head `CI gate`; drafts synced 8. Pool after sync:
accepted 381, ready 39 (20 claimable now, 19 locked by ECO-014; max
independent ready set 22 ≥ 20, 18 conflict-free claimable now + ECO-014 in
`changes`), blocked 16 (12 old + 4 split originals), changes 1 (ECO-014),
drafts synced 29, sync idle, gate manifest ok, breaker closed, doctor ok.
After ECO-014 is accepted all 39 ready cards are claimable, 22
conflict-free. Ready for the 1 h 2-PC / 10-chat pilot.

- **Baseline (1 h):** one v5 worker chat only (`agent-a1` on PC1, 1 chat).
  Record accepted PRs, claims, submits, reviews, change rounds, ejections,
  retries, lease expiries, `AT_CAPACITY` waits, queue wait and sync windows.
  Start the clock when the single worker starts its first claim; stop after
  60 min.
- **Pilot (1 h):** the user skipped the 2-chat rehearsal and starts all 10
  chats: on PC1 `taskmaster-a1` + `agent-a1..a4`; on PC2 `taskmaster-b1` +
  `agent-b1..b4` (1 Freebuff client per PC, 5 chats each; the earlier
  baseline was one worker chat only and is history). Workers use `worker
  wait` / `claim` / `heartbeat` / `submit` / `release`; reviewers use
  `reviewer wait` / `claim` / `packet` / `heartbeat` / `approve` /
  `request-changes` and `reviewer pool ...` when no review waits.
- **Record honestly:** 2 PCs, 10 chats total; exact numerators and
  denominators for runs, ejections, retries, duplicates; sync PR cycles
  (propose → approve → sync → merge → new ready card); auto-enqueue latency
  (approval → `CI gate` green → `queued`); breaker trips/auto-clears; any
  `sync.blocked` or `review.no_reviewer` events. Do not claim the 1% flake
  SLO from 1 h.
- **Stop:** chats finish or release claims first, then stop the coordinator
  (Ctrl+C writes a final backup). Do not run `worker reconcile` while a claim
  is live.
- **Lease keeper (PR #296):** `worker claim` starts a detached lease keeper
  that refreshes the slot session and claim lease every 30 s for up to 60 min
  (`--watch-max-ms <ms>` changes the limit) and stops on submit, release or
  lease end. `--no-watch` turns it off; the worker then runs `worker heartbeat`
  by hand. If a chat dies without submitting or releasing, its keeper holds
  the claim for up to 60 min: free it from any terminal with
  `worker release --config <that slot's client.json> --repo <repo> --worktrees <root> --pc <pc> --slot <slot> --claim <id>`
  (this also stops the keeper). Keep one card under 60 min per claim, or pass a
  larger `--watch-max-ms`.

## 5. Rules that stay true during the pilot

- One chat = one slot = one token; no v4 broker, board commands, GitHub UI or
  `gh` for card work; no direct SQLite edits; no card file edits except via
  reviewer pool drafts and sync PRs.
- Protected gate paths (`scripts/check*.ts`, `scripts/ci-scope*.ts`,
  `scripts/gen-registries.ts`, `package.json`, `bun.lock`, `tsconfig.json`,
  `playwright.config.ts`, `.github/**`, `tests/scripts/**`,
  `tests/architecture/**`, `packages/board/policy.ts`) are never card scope;
  gate changes are user-approved gate-maintenance PRs (`Gate-Change:`), never
  auto-enqueued.
- `docs/ideas/**` stays untracked; it is tooling, never card scope.
- Gate-manifest drift, rate pause, breaker, sync-window block, repeated infra
  failures and merge-proof mismatch are stop-and-investigate alerts.
- Claim worktrees stay inside the repo: `--worktrees <repo>/.worktrees`
  (gitignored; keeps `node_modules` resolution for tests and typecheck).
- Test layout guards (QA-059): no new card-named test files
  (`XXXX-000.test.ts`) and no new tests that read `src/**` as text unless the
  reviewed allowlist diff is in the same change; workers never edit the
  allowlist.
- Reviewer verdicts use `reviewer claim|packet|heartbeat|approve|request-changes`
  (CLI, no script needed); `reviewer run --review-cmd` stays for scripted
  loops; `reviewer wait` refreshes the slot heartbeat.

## 6. Pilot readiness fixes before the 10-chat pilot (external review, 2026-12-22)

An external review of the v5 workflow was checked against the repo and the
coordinator. All five "fix before pilot" findings were true; the numbers are
larger today (56 open cards, 14 open card acceptance entries naming
`src/main.ts`, 26 of 39 ready cards listing `bun run check` in acceptance).
Fix order and status (PLAN 11.4):

| Fix | Status | Where |
|---|---|---|
| Reviewer verdict CLI (`claim`, `heartbeat`, `approve`, `request-changes`); `reviewer wait`, `claim` and `heartbeat` refresh the slot session | Done | `packages/coordinator/cli.ts`, `tests/coordinator/c7-reviewer.test.ts`, `AGENTS.md`, v5 prompts/roles |
| Docs and rules: v5 `ownership.md`, v5 docs active, CI verifies `bun run check`, QA-059 drift-guard notes, worktree root inside the repo, pinned-version line | Done | `docs/agents/**`, `AGENTS.md`, `docs/workflow-v5/**` |
| 10 ready cards named non-allowlisted card-named test files (ECO-018, UI-038..UI-046) | Done: pool splits → ECO-019, UI-054..UI-062; sync run 5 (PR #307, merge `fe8b86d`); drafts 39 synced | `docs/backlog/**` |
| Gate-Change PR: archive v4 role files, update `docs-contract.test.ts` | Done (2026-12-24): PR #379, merge `17ecc28`; gate manifest re-approved at digest `748d6e4d…` (32 paths); legacy v4 cutover test fixture kept green | `tests/architecture/docs-contract.test.ts`, `tests/scripts/v4-cutover-check.test.ts` |
| Key isolation on PC1 (App key, coordinator DB, slot clients and `gh` login readable by chats) | Skipped: user accepted the risk for the 2-PC / 10-chat pilot (2026-12-22) | User |
| Rehearsal: 1 worker + 1 reviewer, deliberate flaw with green CI, changes → fix → approve → merge → accepted; 1 pool split + sync | Skipped: user goes straight to the 10-chat pilot (2026-12-22) | User |
| Pilot record: served model name and checkpoint; different reviewer model if available | Not recorded in pilot 1 or pilot 2: model names and checkpoints were not captured; record them in the next run | Pilot record (PILOT-NOTES section 8, PLAN 11.5) |

**Ready for the 2-PC / 10-chat pilot (2026-12-22).** The user skipped key
isolation and the 2-chat rehearsal and goes straight to the 10-chat pilot.
Start state on main `f4876ad` plus the docs PR that records this: coordinator
`serve` PID 23804 (epoch 7), gate manifest ok, breaker closed, rate limit
normal, sync idle, awaiting_ci 0, 0 open PRs, backups fresh, all 10 clients
present, `reviewer wait` / `worker wait` smoke OK. Pool after sync run 5:
ready 39 (20 claimable now, 19 locked by ECO-014; max independent ready 22,
18 conflict-free claimable now; ECO-014 in `changes` is claimable by any
worker), blocked 26 (16 old + 10 replaced), changes 1 (ECO-014). No ready
card names a new card-named test file. Start: PC2 pulls main (start pack zip
updated), the user starts the 10 chats with the `first-message-v5.md` lines,
and the 1 h clock starts at the first claim. Clients: PC1
`%USERPROFILE%\.tycoon3d\cutover\clients\<slot>.json`; PC2
`%USERPROFILE%\.tycoon3d\clients\<slot>.json`; roster on both PCs
`%USERPROFILE%\.tycoon3d\pilot-roster.json`. Gate-Change cleanup waits until
after the pilot.

## 7. Pilot 1 record (complete, 2026-12-23)

**Result: qualified success.** 2 PCs, 10 chats (2 reviewers + 8 workers).
Observed activity: 2026-12-22 23:05:05Z (first claim) to 2026-12-23
01:15:36Z (last claim); last acceptance 01:08:21Z. Counts from coordinator
events and the live DB (window from 23:00Z):

| Metric | Value |
|---|---|
| Accepted cards | 17: RD-036, FLT-053, FLT-034, RD-034, QA-053, AUD-046, AUD-043, FLT-050, ECO-014, QA-063, RIV-017, UI-049, UI-050, QA-052, UI-051, UI-053, UI-060 |
| Claims | 47 (17 accepted, 12 released, 13 changes, 2 expired, 3 in_review) |
| Submits / PR pushes | 33 (`claim.pushed` 33, `create_pr` done 33, `card.in_review` 66 = 33 × board + slot) |
| Reviews | 31 (21 approved, 9 changes_requested, 1 expired) |
| Queue entries | 23 |
| Ejections | 6: 3 `unknown` (AUD-044 23:33Z, ECO-014 23:36Z, AUD-043 23:48Z) and 3 `failed_checks` (FLT-034 23:45Z; QA-052 00:04Z and 00:13Z -> retry then changes) |
| Push failures | 6 of 39 push rows (15.4%) rejected with `fetch first` on reused branches (ECO-014, RD-034, QA-063, AUD-043, RIV-017, QA-052) |
| Claim lease expiries | 2 of 47 claims (4.3%); 4 `claim.expired` events = 2 × board + slot |
| Review stall | 7 board `review.no_reviewer` alerts, 1 review lease expiry (UI-059 review 69 at 01:17Z), 0 online reviewers; 3 reviews unleased |
| Change events | 13 board `card.changes` (ECO-014 2, QA-063 2, UI-062 2, AUD-044, RD-034, FLT-051, AUD-043, RIV-017, QA-052, FLT-047) |
| Queue outcomes | 17 accepted, 6 ejected, 3 in_review, 4 changes at the end (AUD-044, FLT-047, FLT-051, UI-062) |

**State at cleanup start (2026-12-23 02:28Z):** accepted 398, ready 16
(ECO-011, ECO-015, ECO-017, ECO-019, FLT-040, FLT-046, FLT-052, FLT-054,
FND-056, RD-035, UI-054..UI-058, UI-061), blocked 26 (25 replaced split
originals + QA-051), changes 4, in_review 3 (AUD-047, RD-037, UI-059), 0
active reviews, 3 unleased reviews, 0 online reviewers, outbox pending 0,
breaker closed, sync idle, gate manifest ok (`924d6fc0…`, 32 paths). Locks:
41 held by the 4 `changes` cards (AUD-044 5, FLT-047 18, FLT-051 10, UI-062
8) and 9 by the 3 `in_review` cards. None of the 16 ready cards was
claimable because of those locks; 5 independent ready cards at most (FLT-046,
FLT-040, FLT-052, ECO-015, ECO-019).

**What failed (root causes):**
- **False `unknown` ejections (3/6).** GitHub removed the PR from the merge
  queue with reason `unknown`; the poller ejected at once. AUD-044's PR #317
  actually merged at `0e2173d` after the card moved to `changes` (claim 38),
  leaving it stuck until manual repair; ECO-014 and AUD-043 were reworked and
  accepted later.
- **Failed-check ejections (3/6).** FLT-034's merge-group E2E failed in
  `tests/e2e/gameplay.spec.ts` (truck tile 99 vs saved 98 after load; the
  retry timed out polling `deliveryIncome > 0`): a test flake, not a code
  fault. QA-052's own new soak test `tests/fleet/mixedSoak.test.ts` failed
  ("Silent stuck vehicle ... Breakdown: needs service"); that test was fixed
  on main by PR #328. Real failures still go to `changes` after one retry.
- **Review stall.** Reviewers did not keep `reviewer wait` or the slot
  session heartbeat active: 7 `review.no_reviewer` alerts, UI-059's review
  lease expired (review 69), and 3 reviews (UI-059, AUD-047, RD-037) stayed
  unleased with 0 online reviewers. UI-059's PR #342 fails QA-008 because the
  card added `@container` in `src/style.css`; its verdict is a change
  request.
- **Push `fetch first` (6/39).** Card branches (`card/<ID>-<slot>`) are
  reused across epochs; after a squash merge the branch still holds old-epoch
  commits, so the plain `git push` was rejected non-fast-forward.
- **Lock leak and pool drain.** `changes` cards kept their write-path locks
  (41 locks on 4 cards) though AGENTS.md says the lock is released; the
  `changes` cards were not claimable and blocked all overlapping ready cards
  (0 claimable). QA-051 had all deps accepted but stayed `blocked` because
  nothing promoted blocked cards on accept; the other 25 blocked cards are
  replaced split originals.
- **Card-definition gaps.** FLT-047 (tests outside scope), FLT-051
  (out-of-scope test) and UI-062 (needed `src/ui/panels/fleetWiring.ts`) hit
  missing write paths. `expandScope` accepted additions locally, but CI reads
  the base card file and rejects the diff (`SCOPE_VIOLATION`), so the gaps
  returned as reviews.
- **Stale canonical checkout.** The canonical checkout stayed at old `main`
  (`568b3c1`) while `origin/main` was 20 commits ahead (`b0433ea`); workers,
  the CI scope check and the merge queue read different bases.

**Fixes landed (tooling PR `workflow/pilot2-fixes`; CONTRACT sections
6.3/6.5/6.7/6.8/6.10–6.12):**
1. `unknown`/empty/null removal reasons are transient: 30 s grace
   (`QUEUE_TRANSIENT_GRACE_MS`), recheck with audit `queue.removal_recheck`,
   cleared on merge/re-queue; a closed PR is ejected at once; same rule for
   the sync PR (`sync.removal_recheck`). New admin command
   `reconcile-merged --db <db> --card <ID> --pr <n> [--by] [--dry-run]`
   validates card, scope digest, manifest, claim head and approved review,
   sets the card to `landing`, restores the PR approval fields and queues
   `accept_card`; the coordinator still verifies the PR on GitHub.
2. `tests/e2e/gameplay.spec.ts`: truck tile drift ≤ 2 after load, 45 s
   `deliveryIncome` poll, 120 s test timeout. QA-052 is fixed on main (#328).
3. Reviewer coverage rules in AGENTS.md, prompts and roles: stay in
   `reviewer wait` between reviews, heartbeat at least every 5 min while
   online, drain every unleased review before pool work, return to
   `reviewer wait` when the queue is empty.
4. `defaultGitPush` reads the remote head with `ls-remote` and pushes with
   `--force-with-lease=refs/heads/<branch>:<observed sha>`; tested against a
   diverged reused branch.
5. `changes` releases locks everywhere (request-changes, ejections, release,
   expiry); `split` accepts `changes` cards (ends the active claim as
   `redefine`, releases locks); `accept_card` promotes `blocked` cards with
   `redefinition_required = 0` whose deps are accepted (QA-051).
6. `expandScope` rejects additions with `SCOPE_VIOLATION` after the conflict
   check (`SCOPE_CONFLICT` first); shrinking stays free. Worker docs: never
   expand, release the claim and report the gap; reviewer docs: rewrite the
   card through `pool split`.
7. `fastForwardCanonical` (`canonical.ts`) fetches `origin/main` and runs
   `merge --ff-only` only when the canonical checkout is on `main`; `serve`
   runs it at startup and after an outbox dispatch with `done > 0`; dirty,
   detached or other-branch checkouts are left untouched.

**Live cleanup before pilot 2:** merge the tooling PR; restart the
coordinator on the new code (startup fast-forwards canonical `main`); run
`reconcile-merged` for AUD-044 PR #317; drain UI-059 (request changes for
`@container`) and the reviews of AUD-047 and RD-037; rewrite FLT-047,
FLT-051 and UI-062 via pool split and split wide ready cards into
module-plus-wiring cards; approve and `pool sync`; verify the pool gate and
`doctor`. The exact start state is in section 8.

## 8. Pilot 2 runbook (after the pilot-1 fixes, 2026-12-23)

**Setup:** same 2-PC / 10-chat roster (1 reviewer + 4 workers per PC), same
clients and roster file, 1 h from the first claim. Stop and report rules are
unchanged (section 4); the rules in section 5 stay true.

**Start gate (all true before the chats start):**
- Tooling PRs #345 (seven fixes), #348 (sync lock from `docs/backlog` card
  files; reviewer heartbeat test) and #349 (pool sync run 8) merged on `main`;
  coordinator restarted from the canonical checkout on the new code (epoch
  10); canonical `main` == `origin/main` (`db451fa`), gate manifest ok
  (`924d6fc0…`), breaker closed, rate limit normal, sync idle, outbox
  pending/in_flight 0, backups fresh, `doctor` issues empty.
- 0 active reviews, 0 unleased reviews; 0 locks held by `changes`; AUD-044
  and AUD-047 accepted. Two cards are in `changes` at start whose earlier PRs
  were closed by request-changes (RD-037, PR #344; UI-059, PR #342), with
  claims in state `changes`; workers can claim them (5 min first refusal for
  the prior slot) and the next submit opens a new PR.
- Pool: 466 cards — accepted 400, ready 28, blocked 36, changes 2, wip 2/20;
  11 split originals stay blocked (UI-054/055/056/057/058/062,
  FLT-047/051/052, ECO-015/017) and 19 cards synced in run 8 (UI-063..074,
  FLT-055..057, ECO-020..023; 8 module cards `integration: true`); ready 28 =
  19 claimable now + 9 waiting on deps; **max independent claimable ready 14**
  (≥10, all worker-claimable: ECO-019, ECO-020, ECO-022, FLT-046, FLT-056,
  FND-056, QA-051, UI-063, UI-065, UI-067, UI-069, UI-071, UI-072, UI-074);
  QA-051 promoted to ready by the AUD-044 accept; drafts 58 synced, 0
  proposed/approved.
- 10 slot clients present (`taskmaster-a1/b1`, `agent-a1..a4`,
  `agent-b1..b4`); PC2 pulls `main` and refreshes its start pack; workers and
  reviewers start with the unchanged `first-message-v5.md` lines.

**What is different in pilot 2:**
- `unknown`/empty queue removals are held 30 s and rechecked; a merge in the
  window is accepted; a closed PR is ejected at once; `reconcile-merged`
  repairs a lost merge on the coordinator host (dry-run first; never DB or
  card edits).
- Coordinator card-branch pushes use `--force-with-lease`; workers still
  never force-push.
- `changes` releases locks; `split` rewrites `changes` cards; accepted deps
  promote blocked cards automatically.
- Scope additions fail with `SCOPE_VIOLATION`: workers release the claim and
  report the gap; reviewers rewrite the card via pool.
- Reviewers: one online reviewer covers all waiting reviews; stay in
  `reviewer wait`, heartbeat at least every 5 min while online, drain all
  unleased reviews before pool work, return to `reviewer wait` when the queue
  is empty.
- Canonical checkout fast-forwards to `origin/main` at startup and after an
  outbox dispatch with completed work.

**Record for pilot 2:** the same metrics as pilot 1 plus ejections by reason
(transient vs real), oldest review wait, `review.no_reviewer` count (target
0), locks held by `changes` (target 0), push failures (target 0 `fetch first`),
max independent ready, and scope-gap releases.

**Pilot 2 start state (2026-12-23 ~03:50Z, PLAN section 15):** `main` =
`db451fa` (#349); coordinator `pc1-coord` epoch 10 on the #348 code; canonical
`main` == `origin/main`; gate `924d6fc0…` ok; breaker closed; rate limit
normal; sync idle; outbox 0 pending / 0 in_flight (9 historical failed,
`doctor` issues empty); latest backup 03:43Z; reviews 0 active / 0 queued /
0 online; 466 cards (400 accepted, 28 ready, 36 blocked, 2 changes); 0 locks
held; max independent claimable ready 14; drafts 58 synced (0 proposed, 0
approved). The 2 `changes` cards: RD-037 (PR #344 closed by
request-changes; test `tests/ui/UI-022.test.ts:685` depot order: water road
tile gives noRoute) and UI-059 (PR #342 closed by request-changes; QA-008
`@container` in `src/style.css`).
**Pilot 2 result: complete; 15 cards accepted (planned 1 h, ran about 3 h 5 min).**
Window: first claim 2026-12-23 20:00:25Z → last event (`sync.idle` after run
20) 23:05:07Z. 2 PCs, 10 chats (2 reviewers + 8 workers); coordinator epoch
10 → 13.

| Metric | Pilot 2 value |
|---|---|
| Accepted cards | 15: ECO-020, FLT-056, UI-063, UI-065, UI-067, UI-069, ECO-022, UI-071, FLT-055, UI-059, UI-061, UI-074, UI-072, FND-057, QA-065 |
| Claims | 30: 15 accepted, 12 released, 1 changes, 1 expired, 1 open at stop (`FLT-059` claim 106; expired in the close-out) |
| Submits / pushes / PRs | 16 / 16 / 16 (PRs #354–#376; all 16 merged: #363 before its ejection, then #374); queue entries 16; card acceptances 15 |
| Reviews | 16, all approved (taskmaster-b1 11, taskmaster-a1 5); 0 changes requested; 0 expired |
| Queue ejections | 1: `UI-072` PR #363, reason `unknown`; the PR had already merged (`54d1f57`); the 30 s recheck did not catch it; the card went `changes`, was redone as epoch 3 (PR #374, `0d12783`) and accepted |
| Merge proof mismatch | 1 audit row for `UI-072` PR #363; `queue.merge_readback` 1, `queue.removal_recheck` 1 |
| Claim lease expiries | 1: `ECO-021` claim 100, agent-a4, 22:36:27Z |
| Push failures | 0 (target 0) |
| Oldest review wait | 9.4 min: `FND-057` (in_review 22:21:35Z → claimed 22:31:00Z); `QA-065` 7.9 min |
| `review.no_reviewer` alerts | 2 (target 0): `FND-057` 22:26:36Z, `QA-065` 22:30:07Z; claimed 4.4 min and 2.9 min after their alerts |
| Locks held by `changes` | 0 at stop (target 0) |
| Scope-gap / card-gap releases | 12: 8 match the notes (`FLT-040` ×3, `QA-051` ×2, `FND-056` ×2, `UI-072` ×1); 4 early releases with no note (`FLT-046` ×2, `ECO-022` ×2) |
| Max independent ready | 14 at start, 11 at stop with the stale claim, 12 after the close-out |
| Sync runs | 8 merged (9, 13, 14, 15, 17, 18, 19, 20), 4 blocked (10, 11, 12, 16); `QA-065` fix PR #376 merged mid-run; run 20 (PR #378) committed at 23:00:36Z |
| Pool | 466 → 488 cards (+22; drafts synced 58 → 80; 27 proposed, 27 approved, 5 rejected); 415 accepted, 28 ready, 44 blocked, 1 claimed at stop |

Record honestly: the run lasted about 3 h 5 min, not 1 h; the `unknown`
ejection fault from pilot 1 happened once more (`UI-072` PR #363; the card
was redone and accepted; a tooling fix is separate work). Reviewer and worker
model names and checkpoints were not recorded during pilot 1 or 2.
