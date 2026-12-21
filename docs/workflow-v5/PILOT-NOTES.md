# Workflow v5 — 2-PC pilot runbook (C7)

Date: 2026-12-21. **v5 is not live yet. The v4 docs and v4 board stay in
charge until C7 cutover.** This file is the local runbook for the pilot; live
protection, rulesets, queue and the GitHub App are unchanged until the user
runs the gated steps below.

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
   it); a `merge_group` run is still to verify after the ruleset is applied.
2. **Backup copy to PC2.** Done (user). Repeat before risky steps: copy the
   newest `*.t3backup` from `E:\Freebuff Project Backups\tycoon3d\` to PC2.
3. **Freeze and drain v4** (PLAN 11.1 step 1): stop new claims, finish or
   park active cards, stop the v4 broker and disable autostart on both PCs,
   save the drained v4 state copy, capture classic protection JSON for `main`
   and `workflow/v4` to backup storage outside the repo (user's `gh`).
4. **Transition workflow merged** (PR #258, `4c573de`). Push CI on `main` is
   green (`Full check (main)` and `E2E smoke` pass; `PR check` and `CI gate`
   are skipped on push by design).
5. **Swap protection with the user's `gh`** (PLAN 8.2 / 11.1 step 3):
   `ruleset plan` / `ruleset drift` preview first, apply the `v5-main` ruleset
   (`allow_auto_merge: false`, required `CI gate` check, merge queue), verify
   saved JSON and `bypass_actors: []`, then delete classic protection on
   `main` and `workflow/v4`. Live writes only with the user's explicit OK.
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
   again without `--dry-run`. Baseline reference: 369 accepted, 33 ready,
   6 blocked; open cards with protected gate paths, invalid/duplicate paths,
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
8. **Slots, tokens, clients** (all outside the repo; never commit or print
   tokens): 10 slots (`taskmaster-a1` reviewer, `agent-a1..a4` workers,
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
     --app-id 6317297 --installation-id 195392300 \
     --app-key-file "%USERPROFILE%/.tycoon3d/github-app.pem" \
     --backup-dir "E:/Freebuff Project Backups/tycoon3d" \
     --backup-key-file "%USERPROFILE%/.tycoon3d/backup.key" \
     --enqueue-interval-ms 15000
   ```
   Verify with the fail-closed client: `GET /v5/health` / `status` shows
   `sync_state: idle`, `gate_manifest.status: ok`, `reviews.online_reviewers: 0`;
   startup JSON shows `enqueue_interval_ms: 15000`; backup logs show `ok: true`.
10. **Pool health before the baseline.** Reviewers run `reviewer pool report`
    and split/rewrite the `forced_blocked` cards with
    `reviewer pool split --card <ID> --drafts <files...> --repo <repo>` or
    `propose`, approve, and `pool sync`. Check the sync PR merges and the new
    cards appear `ready` in `pool report`. Keep at least a handful of
    conflict-free claimable cards for the 4 workers per PC (target ≥20
    independent ready for the 5-PC layout; report the real 2-PC number).

## 4. Baseline and pilot runs

- **Baseline (2 h):** one v5 worker chat only (`agent-a1` on PC1, 1 chat).
  Record accepted PRs, claims, submits, reviews, change rounds, ejections,
  retries, lease expiries, `AT_CAPACITY` waits, queue wait and sync windows.
- **Pilot (2 h):** start the other 9 chats: on PC1 `taskmaster-a1` +
  `agent-a2..a4`; on PC2 `taskmaster-b1` + `agent-b1..b4` (1 Freebuff client
  per PC, 5 chats each). Workers use `worker wait` / `claim` / `heartbeat` /
  `submit` / `release`; reviewers use `reviewer run` (or `wait` + `packet`)
  and `reviewer pool ...` when no review waits.
- **Record honestly:** 2 PCs, 10 chats total; exact numerators and
  denominators for runs, ejections, retries, duplicates; sync PR cycles
  (propose → approve → sync → merge → new ready card); auto-enqueue latency
  (approval → `CI gate` green → `queued`); breaker trips/auto-clears; any
  `sync.blocked` or `review.no_reviewer` events. Do not claim the 1% flake
  SLO from 2 h.
- **Stop:** chats finish or release claims first, then stop the coordinator
  (Ctrl+C writes a final backup). Do not run `worker reconcile` while a claim
  is live.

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
- `docs/ideas/**` stays untracked and out of card scope until the transition
  workflow PR adds it to `TOOLING_PATHS` and merges.
- Gate-manifest drift, rate pause, breaker, sync-window block, repeated infra
  failures and merge-proof mismatch are stop-and-investigate alerts.
