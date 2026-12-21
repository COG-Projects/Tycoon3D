# Workflow v5 Assurance Audit and Revision Proposal — AUDIT.md

Date: 2026-12-21 (UTC/local; audit of `docs/workflow-v5/PLAN.md`).
Auditor: assistant (Buffy). Proposal only: `docs/workflow-v5/PLAN.md` remains
read-only and unchanged by this turn.

**Independence limit (E8):** I wrote the plan under audit. Grading my own work
can inflate scores. The rubric below is frozen, every grade cites external
evidence, and unproven GitHub behavior is left as UNVERIFIED with a C1 row and
NO-GO branch rather than claimed as proven. This is an assurance audit, not an
independent third-party certification.

## STEP 0 — Freeze and frame

### 0.1 Baseline hashes and baseline drift

| Item | SHA-256 / value |
|---|---|
| `docs/workflow-v5/PLAN.md` at STEP 0 (current disk, audit baseline) | `80cba33a00cd8f8bcbad7cd34461d79730e995b9edfc11910f3378d04b64ac5c` |
| Chat attachment `PLAN.md` (`.cloud-attachments/e5218e…txt`) | `e5218e000cc5b71c4e7cde4e2f4106af60c5fbc61a0235d352f7945688288e55` |
| `PLAN.md` after final audit (STEP 5 re-check) | `80cba33a00cd8f8bcbad7cd34461d79730e995b9edfc11910f3378d04b64ac5c` (matches STEP 0) |
| `docs/workflow-v5/PLAN.candidate.md` final | `06974a25400910acef25b6c69820a7139b0dfadf2a6c6b87d8e1c71455934425` |

**External baseline drift, recorded honestly:** `PLAN.md` changed on disk at
2026-12-21 00:49:37 local, after the chat attachment was saved at 00:42:57
local. It grew from 70,181 to 70,205 bytes. The diff is two lines only:
(1) section 1 now permits "read-only auditing subagents that do not edit files,
run board commands or change state"; (2) the section 13 reference map repeats
that wording. No audit tool edited `PLAN.md`. Per E1 the audit uses the
current on-disk version as its baseline; the attachment is stale. The two new
lines are audited as plan claims (CR-50) and the candidate adds an enforcement
definition (no write credentials, no write tools, findings return to parent).

### 0.2 Frozen rubric (copied unchanged; frozen 2026-12-21)

Scale anchors: 10 = fully evidenced/tested, no gap; 8–9 = strong, remaining
items are genuinely C1-only with named binary tests, thresholds, and NO-GO;
5–7 = material gap that can invalidate a goal; 0–4 = safety/liveness breach or
unsound core claim.

D1 Conflict safety — mutual exclusion, scope locks, stale-holder rejection,
gate integrity, approval binding.
D2 Liveness and completion — no deadlock/starvation, wake paths and timeouts,
every state has an escape path, terminal states.
D3 Technical correctness — GitHub merge-queue/ruleset/App/token behavior, CI
design, state machine, data model, contract pack.
D4 Failure handling and recovery — crash consistency, idempotency, retries,
ejection, circuit breaker, backups, rollback, reconcile.
D5 Performance and capacity — throughput arithmetic with units, queue model,
20-job cap, API budget, burst behavior, estimates vs measurements.
D6 Security and trust boundaries — least privilege, secrets, public repo, gate
integrity, untrusted input/prompt injection, coordinator exposure, host
failure.
D7 Evidence and testability — every claim mapped to evidence or a binary test
with pass threshold; C1 matrix coverage; exit criteria.
D8 Simplicity and operability for the user — clear rules, owners/deadlines for
open decisions, runbooks, metrics, config-only growth.
D9 Internal consistency and currency — numbers, states, limits,
cross-references and current repo/CI/board facts agree.

PASS rule (final audit, fixed): every D1–D9 >= 8.0; D1 >= 9.0; D2 >= 8.5;
D3 >= 8.5; simple mean of D1–D9 >= 8.5; zero automatic-fail triggers; and no
load-bearing/safety-critical claim left without evidence OR a named binary
test with pass threshold and NO-GO/fallback. Rounds 1 and 2 use the same rule.
The final audit scores `docs/workflow-v5/PLAN.candidate.md`.

Automatic-fail triggers (any one caps the round at FAIL regardless of the
mean):
A1. A path exists where two active writers can hold overlapping scope, or a
released/expired holder can still commit, push, enqueue, approve, or merge.
A2. A PR can land without the required gate on the exact reviewed head; or the
gate that judges a change can be changed by that same change/card (workflow,
check script, test config, gate wrapper).
A3. Approval/enqueue can commit against a different head, scope, manifest, or
epoch than reviewed; or a stale expectedHeadOid/epoch is accepted.
A4. A crash or retry between a DB commit and a GitHub effect (either direction)
can lose or duplicate a state change, enqueue, merge, or event.
A5. Ejection, manual dequeue, base conflict, infrastructure failure, or
sync-PR failure can loop, dead-end, or leave a card with no state
transition/owner.
A6. A secret, key, or token can reach the public repo, logs, or untrusted
input; or the trust boundary of agents/PCs/public repo is undefined.
A7. A capacity, throughput, API, or job-cap claim is internally inconsistent
or has no hard stop.
A8. No rollback before the point of no return, or backup restore is
unowned/untested.
A9. A load-bearing claim is stated as fact with neither evidence nor a named
falsifying test with pass threshold and NO-GO.

### 0.3 Claim register (PLAN.md baseline, all sections)

Status vocabulary (E3): PROVEN, PLATFORM FACT, MEASURED, ESTIMATE, UNVERIFIED
(names C1/C-slice test, pass threshold, NO-GO), FALSE/GAP. "C1 row" references
the candidate matrix; original-plan gaps are marked FALSE/GAP.

| ID | § | Claim (baseline) | Type | Goal | Evidence | Status | Falsifier / C-slice test; threshold; NO-GO |
|---|---|---|---|---|---|---|---|
| CR-01 | Quick facts, §4 | Org COG-Projects is Free; Tycoon3D and v5-spike are public org repos; 0 open PRs | fact | all | `gh api orgs/COG-Projects`, `gh api repos/...` (2026-12-21) | PROVEN | Re-check before C1; mismatch = fix setup |
| CR-02 | Quick facts, §4 | PC1 main `df15ad7` in sync with origin/main; branches main/workflow/v4/board-state; v5-spike empty | fact | all | `git log -1`, `git status`, `gh api repos/.../branches` | MEASURED | Re-check in C1-01; drift recorded |
| CR-03 | Quick facts, §4, §11.2 | Classic protection on main and workflow/v4; main enforce admins on, workflow/v4 enforce admins **off**; no rulesets | fact | D1/D4 | `gh api repos/COG-Projects/Tycoon3D/branches/{main,workflow/v4}/protection` | MEASURED | Saved payloads captured before C7; mismatch from plan noted (rollback text must use saved payloads) |
| CR-04 | §4, §8.2 | Repo `allow_auto_merge:false`; merge/squash/rebase enabled; enqueuePullRequest adds PR without enabling auto-merge; auto-merge setting not applied on branches requiring merge queue | fact | D3 | `gh api repos/...`; GitHub docs merge queue how-to and auto-merge pages | PLATFORM FACT | C1-05: enqueue works with allow_auto_merge false (threshold: accepted with correct head); NO-GO: stop before changing setting |
| CR-05 | §4, §8.2, C1-03 | Repo-level rulesets empty; exact Free-org ruleset/queue schema and defaults unknown; org-level rulesets unknown | fact | D3 | `gh api repos/.../rulesets` empty; `gh api orgs/.../rulesets` 404 without `admin:org` | repo MEASURED; org UNVERIFIED (C1-17) | C1-03/17 read back saved JSON + org rules; threshold: all required controls accepted; NO-GO: missing no-bypass/CI gate/ALLGREEN/squash blocks C7 |
| CR-06 | §2, §4 | App permissions exact: actions/checks/metadata read; contents/merge_queues/pull_requests/workflows write; no admin/webhook; installation includes both repos | fact | D1/D6 | User-verified 2026-12-20; private key not read by audit | UNVERIFIED (C1-01) | C1-01 exact set; threshold: exact match; NO-GO: extra/missing permission blocks C2 |
| CR-07 | §2, §4 | App key at `%USERPROFILE%\.tycoon3d\github-app.pem`, outside repo, never committed; `.gitignore` lacks `*.pem`, `*.key`, `.agents/secrets/` | fact | D6 | `test -f` path; `git log --all -- <file>` empty; `.gitignore` read; `git ls-files` no key/private files | PROVEN (existence/gap); key contents never read | Phase 0 adds ignores; C4 checks `git ls-files`; threshold: zero key files tracked; NO-GO: any tracked key stops work |
| CR-08 | §4, §7.5 | Board 408 tasks (369 accepted, 33 ready, 6 blocked); 39 open, 36 integration, 189 open overlapping pairs, 120 ready-ready pairs, 14 greedy independent ready | fact | D1/D5 | `.agents/board/state.json` read-only; Bun script over `docs/backlog/*.md` front matter | MEASURED | Re-check in C3 import; threshold: counts reproduce; NO-GO: import mismatch stops C3 |
| CR-09 | §7.5 | Wide-card coverage: FLT-043 411 files/28 ready overlaps; FND-055 113/19; UI-047 83/14 (recomputed 15); FLT-042 34/14; FLT-044 31/7 (recomputed 8); AUD-045 31; QA-057 40; RIV-017 16; QA-054 6/9 (recomputed 10) | fact/estimate | D5 | Expanded `git ls-files` coverage + pattern overlap script 2026-12-21 | file counts MEASURED; pattern overlaps MEASURED with small drift (UI-047/FLT-044/QA-054 off by 1) | C3 reports wide cards; threshold: exact counts recorded; NO-GO: none (split plan unaffected) |
| CR-10 | §7.5 | Hot paths all-time: src/main.ts 10 ready/36 all-time; liveTick 8/22; tick 7/17; index.html 7/19; stateMachine 4/13 | fact | D5 | Open-card repro: ready counts match 10/8/7/7/4; all-time not recomputed | ready MEASURED; all-time UNVERIFIED (C3 conflict report) | C3 report; threshold: hot list matches evidence; NO-GO: non-blocking |
| CR-11 | §4, §7.1 | Latest PR run 3m39s (PR check 3m30s, E2E 1m02s), 2,222 tests/315 files; main push Full check 3m00s, E2E 44s | fact | D5 | `gh run view 50661654403`, `50662089774`, job logs; `bun test` output 199.18s | MEASURED | Re-measure after Phase 0/C5; threshold: no >10% regression; NO-GO: investigate before speed claims |
| CR-12 | §5.6, §7.3 | Known flakes: FND-015:726 lacks explicit timeout; FND-011 small CLI timeout 30s observed 26s; boot.spec.ts has waitForTimeout(500); E2E retries=1, no JSON flake reporter | fact | D4/D7 | File reads: `tests/save/FND-015.test.ts:726`, `tests/headless/FND-011.test.ts:109`, `tests/e2e/boot.spec.ts:46`, `playwright.config.ts` | PROVEN | Phase 0/C5 fixes; C5 flake metric; threshold: explicit timeout/expect.poll; NO-GO: pilot flake count > target or hidden retries |
| CR-13 | §5.3, §5.5, §6 | Claim lease expiry releases the lock and returns card to ready/changes while locks are also held through in_review/queued/landing | design | D1/D2 | PLAN.md §5.3 vs §5.5; review/queue wait >10 min has no worker heartbeat | FALSE/GAP (A1) | C2 submit → in_review, no heartbeat >10 min: lock/state stay; threshold: no release/duplicate work; NO-GO: any expiry release in review+ blocks |
| CR-14 | §5.3, §5.4 | First refusal is 5 minutes, but re-review first refusal is "2–5 minutes" | design | D8/D9 | PLAN.md §5.3 vs §5.4 | FALSE/GAP (contradiction) | C2/C6 exactly 5 min both; threshold: one value everywhere; NO-GO: mismatch blocks |
| CR-15 | §5.5 | Lock release names "abandonment of a changes epoch after first refusal" but hold list omits `changes`; "online and waiting" undefined | design | D1/D2 | PLAN.md §5.5 | FALSE/GAP | C2/C6 lock held through changes; threshold: defined ownership table verified; NO-GO: gap blocks |
| CR-16 | §5.1 | One coordinator process; no DB/OS fence against a second coordinator instance | design | D1/D4 | PLAN.md §5.1; SQLite single-writer per file only; two processes can both dispatch outbox | GAP (A1/A4) | C2/C4 split-brain test; threshold: second instance writes/outbox refused, stale instance fenced; NO-GO: duplicate dispatch possible |
| CR-17 | §5.3, §5.6 | Approval binding tuple exists; coordinator enqueues when CI green on head; no in-flight void fence or merged-head = approved-head check | design | D1/D3 | PLAN.md §5.3; §5.6 lacks dequeue/void race and merge-proof comparison | GAP (A3) | C1-06/C2/C5 race tests; threshold: stale head never merges, void→dequeue, accept only matching head; NO-GO: block C5/C7 |
| CR-18 | §5.1, §5.6 | Outbox has dedupe key/backoff; no per-action crash/idempotency table or read-before-retry rules | design | D4 | PLAN.md §5.1 vs §5.6 | GAP (A4) | C2 crash matrix before/after DB+GitHub for push/PR/enqueue/dequeue/sync/accept; threshold: one effect/event; NO-GO: any duplicate/lost state |
| CR-19 | §5.1, §5.6 | Sync PR only when queue empty, code enqueues paused; sync-PR failure/ejection has no transition or owner | design | D2/D4 | PLAN.md §5.1 "Sync window"; §5.6 no sync row | GAP (A5) | C5 sync ejection retry/blocked/reviewer regen; threshold: code enqueues paused, owner task, merge resumes; NO-GO: dead-end blocks |
| CR-20 | §5.3, §5.6 | Missing/ambiguous transitions: ejection while `queued`; head change in queue; manual dequeue/base conflict (no transition); PR closed; 3-round split owner; no reviewer online | design | D2 | PLAN.md §5.3/§5.6; §5.4 "split or rewrite" has no state/owner | GAP (A5) | C2/C5/C6 each event → defined state/owner; threshold: zero terminal stuck states; NO-GO: any dead-end |
| CR-21 | §5.6 | Circuit breaker "pauses new enqueues ... until cleared"; no clear rule/owner/deadline; infra failure "hold ... resume when CI is healthy" has no classifier/auto-resume rule | design | D2/D4 | PLAN.md §5.6 table | GAP (A5) | C5 auto-clear + infra classification/auto-resume; threshold: clears without human, no code retry charge; NO-GO: permanent pause blocks pilot |
| CR-22 | §5.5 | Atomic locks/case-fold/≤20-file cap/sweep single-flight; no protected gate paths; sweep global lock not explicitly atomic with claim | design | D1 | PLAN.md §5.5; `scripts/ci-scope.ts` tooling paths; original `policy.ts` TOOLING_PATHS includes gate files | GAP | C2 sweep lock race; protected paths C2/C4/C5; threshold: no overlapping claim/gate edit; NO-GO: block C7 |
| CR-23 | §7.1, §7.6 | Queue ceilings B×60/gate-min: 15/30/45/75 at 4 min; 24/48/72/120 at 2.5 min | estimate | D5 | Recalculated arithmetic; correct | ESTIMATE (arith. verified) | C1-07/14 measure; threshold: within 20% or update model; NO-GO: no speed claim without measurement |
| CR-24 | §7.6 | Load model: 20 in flight, 45–60 min?; avg jobs ~3.5/8/12–16/14–20; 20–45 accepted/hr; self-cap 1,500 REST + 3,000 GraphQL | estimate | D5 | PLAN.md §7.4/§7.6; arithmetic with 9.2 job-min/card gives ~3.1/6.9/11.5/14–15.3; WIP 20 / 30–45 min cycle gives 27–40/hr; GraphQL polling not budgeted | ESTIMATE with gaps (table avg overstated; GraphQL unpriced; pacing optional) | C1-13/14/19 + pilot measure; threshold: p95 job-start ≤60s, 3× baseline; NO-GO: pacing/B/Team knobs |
| CR-25 | §7.6 | Free org: 20 concurrent jobs org-wide (max 5 macOS), excess wait never fail; public standard runners free/unlimited; artifacts 500 MB; cache 10 GB/repo | fact | D5 | GitHub Actions limits/billing docs | PLATFORM FACT | C1-14 observes cap; threshold: no failed jobs; NO-GO: pace/reduce B/Team |
| CR-26 | §7.6 | Merge queue available on org-owned public repos any plan; group size/build concurrency 1–100, timeout 1–360 min, ALLGREEN/HEADGREEN, SQUASH; each queued PR gets own merge-group run | fact | D3/D5 | GitHub merge queue docs + REST rules docs; C1-03/07 | PLATFORM FACT (details C1-03) | C1-03/07 saved JSON/timings; threshold: required controls accepted; NO-GO: missing control blocks C7 |
| CR-27 | §8.2, C1-05 | Required workflows rules unavailable on Free plan | fact | D1 | GitHub ruleset docs/changelog (Enterprise Cloud feature); C1-17 checks org with user gh | PLATFORM FACT (org check UNVERIFIED C1-17) | C1-17 records; threshold: control policy documented; NO-GO: protected-path + manifest mandatory if unavailable |
| CR-28 | §5.7, §7.6 | App installation limits 5,000 REST/hr and 5,000 GraphQL points/hr; +50/repo/user over 20 capped 12,500; GITHUB_TOKEN 1,000/hr; secondary limits 100 concurrent, 900 REST pts/min, 2,000 GraphQL pts/min, ~80 content/min, 500/hr; authorized 304 free | fact | D5 | GitHub rate-limit docs (App, REST, GraphQL) | PLATFORM FACT | C1-13 measures actual; threshold: fits self-cap; NO-GO: lower polls/cap within 5,000 |
| CR-29 | §5.7, §7.6 | Paid plans: Team ~$4/user/mo 60 jobs, 2 GB; Enterprise $21 500 jobs, 50 GB, higher API limits | fact/estimate | D5/D8 | Not verified in docs during audit | UNVERIFIED (confirm at decision; not load-bearing for default $0) | Open decision; threshold: price/limits confirmed before purchase; NO-GO: stay Free/pace |
| CR-30 | §5.7 | Polling "every 10s while queued/landing" applies without batching; GraphQL reserved for enqueue/small reads; no per-card vs global cost or hard pause rule | design | D5 | PLAN.md §5.7 | GAP (A7 risk) | C1-13/14; candidate fixes global batched query + 60/80% hard stop; threshold: ≤3,000/hr; NO-GO: pause mutations |
| CR-31 | §5.7 | CI pacing guard "optional until measured"; delay push at active runs 5–6; 20 simultaneous pushes can fill 20-job cap | design | D5 | PLAN.md §5.7; job cap 20 | GAP (no hard pilot requirement) | C1-14/19/Pilot; threshold: p95 job-start ≤60s; NO-GO: guard mandatory, else reduce B |
| CR-32 | §5.6, §7.3, §11.3 | Gate flake ≤1% and E2E ≤0.5%, ejection ≤5% pilot/≤2%; pilot 2h; no numerator/denominator/window for several SLOs; 2h cannot measure 1% | estimate/claim | D7 | Statistics: n≈50, 0 flakes → 95% upper bound ~5.8%; plan did not state limit | FALSE/GAP (statistical claim) | Candidate defines 30-day/≥2,000-run window; threshold: report counts; NO-GO: do not claim 1% SLO from pilot |
| CR-33 | §5.8, §12 | Back up every 60s, integrity check, encryption, off-host; target/key custody/retention/RTO "decided before C4" with no owner/deadline/method | design | D4/D8 | PLAN.md §5.8/§12 | GAP (ownership/method) | Candidate §5.8 `VACUUM INTO`, AES/age, 24h+7d, ≤30 min, C4 blocked if undecided; threshold: clean-host restore ≤RTO; NO-GO: block C7 |
| CR-34 | §5.8, §11.2 | Rollback re-applies v4 classic protection "(PR check + E2E smoke, strict, enforce admins)"; actual workflow/v4 enforce_admins=false; exact saved payload unspecified | fact/design | D4 | `gh api .../workflow/v4/protection` enforce_admins false; PLAN.md §11.2 | FALSE/GAP (drift; saved payload missing) | Candidate captures exact payloads + C7 rehearsal ≤15 min; NO-GO: no cutover if fail |
| CR-35 | §5.1 | GitHub runs pull_request and merge_group workflows from the change/group ref; integration_id 15368 only proves GitHub Actions origin | fact | D1 | GitHub Actions docs (workflow events, securely using pull_request_target); PLAN.md §8.1/§8.2 | PLATFORM FACT | C1-16 attack test; threshold: proven; NO-GO: deny-list/manifest tests required |
| CR-36 | §5.1, §8, §10, §13 | Gate inputs (workflow, check scripts, ci-scope, package scripts, Playwright/test config, policy) can be edited by same PR/card; v4 TOOLING_PATHS includes `.github/**`, `scripts/**`, `package.json`, `playwright.config.ts`; no protected-path deny list or gate manifest | design | D1/D6 | `.github/workflows/ci.yml`; `scripts/ci-scope.ts`; `packages/board/policy.ts`; PLAN.md §8.1/§10 | FALSE/GAP (A2) | Candidate §5.9 + C1-16/C2/C4/C5; threshold: card PR rejected, manifest drift pauses; NO-GO: C7 blocked |
| CR-37 | §8.1, C1 | Scope step runs via PR code `bun run ci:scope` (loads base policy, but PR `package.json`/script can alter); no base-checkout execution | design | D1 | `.github/workflows/ci.yml`; `scripts/ci-scope.ts`; PLAN.md §8.1 | GAP (A2) | Candidate §5.9/§8.1 base worktree; C5 test; threshold: PR script does not run; NO-GO: block |
| CR-38 | §5.2, §5.10 | Security trust boundaries for worker/reviewer/coordinator/App/Actions/fork/visitor/user; prompt injection; log redaction; slot token hashing/TLS/auth backoff; bundle plumbing sandbox | design | D6 | PLAN.md has only TLS/VPN mention, token hash, failsafe; no map/injection/redaction/auth rules | GAP (A6) | Candidate §5.10 + C2/C4/C5; threshold: injection fixture fails to alter/leak, no secrets in logs, TLS/backoff; NO-GO: C4/C7 blocked |
| CR-39 | §1 (external edit) | "No subagents in normal operation, except read-only auditing subagents..." with no definition/enforcement of read-only | constraint | D1/D6 | External PLAN.md diff 00:49:37; user instruction for this turn forbids subagents | GAP (definition absent; drift recorded) | Candidate §1: no write credentials/tools, findings to parent; C7 docs rewrite; threshold: documented config; NO-GO: remove exception if not enforceable |
| CR-40 | §9 vs §3, §10 | §3/§10 say Phase 0 then C1; §9 says C1 then Phase 0; "last full audit NOT READY" not recorded in workspace | claim | D9 | PLAN.md §3, §9, §10 | FALSE/GAP (contradiction) | Candidate fixes order everywhere and records audit; threshold: cross-refs agree; NO-GO: contradiction blocks |
| CR-41 | §5.3, §6 | WIP cap includes changes (20); submit never rejected for capacity; one active claim/card; epochs unique; `changes → claimed` net zero | design | D1/D2/D5 | PLAN.md §5.3/§6 | PROVEN design (tests pending C2) | C2/C6 tests; threshold: 25 chats no deadlock; NO-GO: block |
| CR-42 | §5.4, §7.4 | 25 chats = 5 reviewers (3–5 min) + 20 workers (20–30 min); raw worker 40–60/hr, reviewer 60–100/hr; limited by WIP/cycle/queue; single reviewer cap ~12–15/hr | estimate | D5 | Arithmetic: 20×60/(20–30)=40–60; 5×60/(3–5)=60–100; cycle 30–45 min at cap 20 = 27–40/hr | ESTIMATE (bounded) | Pilot measures 3× baseline; threshold: 3× over 2h; NO-GO: bottleneck tuning |
| CR-43 | §5.6, §8.1, §8.2 | Fan-in `CI gate` wrapper required check; old checks remain through transition; concurrency cancels PR runs not merge_group; drop push check only after C1-10 | design | D3/D5 | PLAN.md §8; `.github/workflows/ci.yml` current has no merge_group/gate job | PROVEN design/C1 pending | C1-11/10, C5 transition; threshold: both groups report gate; NO-GO: keep push CI if squash mapping unproven |
| CR-44 | §5.7, §8.1 | GitHub does not reuse PR results for merge groups; mergeQueueEntry null after ejection; timeline removal reasons detectable | fact/design | D3/D4 | GitHub merge queue docs; PLAN.md §4/§5.1 | PLATFORM FACT (C1-09 confirms timeline) | C1-09; threshold: reason readable/classifiable; NO-GO: classify from checks before retry |
| CR-45 | §7.6 | "Content-creating 500/hr only matters at very high rates (~125+ cards/hr)" | estimate | D5 | At 75/hr × 3–4 mutations/card = 225–300/hr; threshold 500 ≈125–166/hr at 3–4 mutations | ESTIMATE (approx; not inconsistent) | C1-13; threshold: counted writes ≤60% self-cap; NO-GO: slow mutations |
| CR-46 | §4, §12 | Board stopped, ports 5180/5181 free; 31 unmerged local branches remain; no other `.pem` in Downloads | fact | D8/D9 | Not rechecked in audit; plan says user-observed | UNVERIFIED (Phase 0/C4 quick check; not load-bearing) | Check at Phase 0 start; threshold: ports free/no stray keys; NO-GO: stop and clean |
| CR-47 | §10, §13 | Phase 0 hardens github-protect defaults (`CrimsonOnGit/Tycoon3D`, enforce_admins false) and adds docs/workflow-v5/** to TOOLING_PATHS; `.gitignore` gap; `scripts/github-protect.ts` current defaults wrong | fact/design | D1/D6 | `scripts/github-protect.ts`; `.gitignore`; `packages/board/policy.ts`; PLAN.md §10 | PROVEN gap; plan fix PROVEN design | Phase 0 PR-0.1 + policy tests; threshold: drift check includes enforce_admins; NO-GO: never run script until fixed |
| CR-48 | §5.6, §7.6 | Circuit breaker 3 failed_checks/10 min or 2 consecutive failed retries; pauses enqueues | design | D2 | PLAN.md §5.6/§7.3 | PROVEN design with clear gap | Candidate auto-clear 10 min clean window; C5 test; threshold: auto-clears; NO-GO: deadlock blocks |
| CR-49 | §10, §12, §13 | C1 matrix covers all platform facts; original rows mostly lack explicit pass thresholds/NO-GO branches; "record whether allow_auto_merge needed" no NO-GO | evidence | D7 | PLAN.md §10 C1-01..15; audit check 12 | GAP (A9) | Candidate adds thresholds + C1-16..19; threshold: every row binary with NO-GO; NO-GO: block C2 |
| CR-50 | §12 | Open decisions lack owner/deadline for backup target/key custody/RTO and gate maintenance; paid upgrade recommendation only | design | D8 | PLAN.md §12 table | GAP | Candidate adds owner/deadline/defaults + C4 blocking condition; threshold: decisions recorded; NO-GO: C4/C7 blocked |

### 0.4 Pre-mortem and FMEA (seeded with automatic-fail modes)

Severity S, occurrence O, detection D on 1–10 scales (10 = worst/most
likely/least detectable); RPN = S×O×D. "Current" is the baseline PLAN.md
control; "Missing" is closed by candidate sections/tests.

| FM | Failure mode / A-trigger | Effect | S | O | D | RPN | Current control | Missing control | Detection test | Owner |
|---|---|---|---|---|---|---|---|---|---|---|
| FM-01 | A1: claim lease expires after submit; duplicate writer/worker on overlapping files | Overwrite/lost work, wrong review | 10 | 8 | 8 | 640 | Claim lease released lock on expiry, returned ready | Lease scope ends at submit; state ownership table; split-brain DB/OS fence | C2 submit+no heartbeat >10 min; split-brain fence | Coordinator owner |
| FM-02 | A1: expired/released actor pushes/enqueues after void (in-flight race) | Out-of-scope/unapproved code lands | 10 | 6 | 8 | 480 | Approval void only; no outbox in-flight fence | Fence epoch tx, 60s push abort, quarantine fresh branch, void→dequeue | C2/C5 in-flight race tests | Coordinator owner |
| FM-03 | A2: card/tooling PR edits workflow/check script/config to bypass gate | Unreviewed code lands | 10 | 7 | 9 | 630 | `integration_id` pin only; tooling PR can edit gate files | Protected gate path deny list; base-checkout scope; gate-maintenance PR; gate manifest digest pause | C1-16, C2/C4/C5 protected path/drift tests | User + assistant |
| FM-04 | A3: approval/enqueue against stale head/scope/manifest/epoch; merged head differs | Wrong code lands | 10 | 5 | 7 | 350 | Binding tuple + expectedHeadOid at enqueue | In-flight void fence; merge proof compares merged head to approved head; dequeue on void | C1-06, C2/C5 race + merge mismatch | Coordinator owner |
| FM-05 | A4: crash between DB commit and GitHub call (or reverse) duplicates/loses enqueue/push/accept/event | Duplicate queue entry, lost accept, double event | 9 | 6 | 8 | 432 | Dedupe key/backoff only | Per-action read-back table, inbox/outbox state, accepted-once, event seq, reconcile | C2 crash matrix before/after both sides | Coordinator owner |
| FM-06 | A5: merge-queue ejection/first failure while `queued` not handled | Card stuck queued/landing | 8 | 5 | 7 | 280 | "landing→queued" only | Any ejection from queued/landing; retry once; second→changes | C5 ejection queued/landing | Coordinator owner |
| FM-07 | A5: head change while queued/landing, manual dequeue, base conflict, PR closed | Stale entry or silent stop | 9 | 5 | 7 | 315 | "changes" policy text only | Explicit dequeue API, changes transition, lock held, owner event, reopen/replace PR | C1-06/18, C2/C5 | Coordinator owner |
| FM-08 | A5: infra failure loops or permanently pins card / breaker never clears | Liveness stop | 8 | 5 | 7 | 280 | "hold with backoff; alert" no clear rule | Classifier, auto backoff/resume, no code retry charge, 10-min clean auto-clear, reviewer early clear | C5 fixtures + breaker clear | Coordinator owner |
| FM-09 | A5: sync-PR failure/ejection while code enqueues paused | All cards stuck unclaimable | 9 | 4 | 7 | 252 | One-shot sync window, no failure path | Retry once; `sync_state=blocked` reviewer task + regeneration; timeout alert | C5 sync failure test | Coordinator owner/reviewer |
| FM-10 | A5: 3-round cap / "split or rewrite" has no state/owner; no reviewer online | Card loops or waits forever | 7 | 5 | 7 | 245 | Prose only | `redefinition_required`→blocked `needs_split`; reviewer task; reviewer-online alert | C6 third-round + no-reviewer | Reviewer taskmaster |
| FM-11 | A6: prompt injection in card/PR/log/test output; fork PR code or token in logs | Secret leak or unauthorized scope/approval | 10 | 5 | 9 | 450 | "No secrets" prose; key path only | Trust map, data-only rule, stripped packets, log redaction, slot auth, bundle plumbing sandbox, read-only fork token | C4/C5 injection + log redaction | Assistant |
| FM-12 | A6/A2: `.agents/secrets/`/pem not ignored yet; slot token rotation/custody undefined | Secret reaches public repo | 10 | 4 | 8 | 320 | Phase 0 `.gitignore` planned; token hash only | Phase 0 ignore + C4 ACL/token rotate/revoke/no print | Phase 0/`git ls-files`, C4 | Assistant |
| FM-13 | A7: GraphQL per-card polling or burst fills 20-job/API limits; pacing guard optional | Slowdown/rate-limit pauses | 7 | 5 | 5 | 175 | Job cap waits; self-cap; optional guard | Batched global poll, 60/80% hard stops, guard default ON pilot, C1 burst test | C1-13/14/19, pilot | Coordinator owner |
| FM-14 | A8: backup target/key/RTO undecided; restore untested; rollback payload wrong | Data loss or failed rollback | 9 | 4 | 6 | 216 | 60s encrypted backup; C4 restore drill; rollback text | `VACUUM INTO` + integrity + AES/age + off-host checksum; owner/deadline; saved exact protection JSON; C7 rehearsal | C4 restore drill; C7 rollback rehearsal | User + assistant |
| FM-15 | A9: load-bearing claims without thresholds/NO-GO (allow_auto_merge, queue fields, merge coverage, pacing) | False confidence/failed pilot | 8 | 6 | 6 | 288 | C1 matrix mostly "record" | Every C1 row binary pass + NO-GO; C1-16..19 added | C1 GO rule | Assistant |
| FM-16 | Merge queue mechanics differ (head check, grouping, ejection reason, squash mapping) | Gate gap or rebuild storms | 9 | 4 | 6 | 216 | Platform docs; C1-07/10 | C1 thresholds/fallbacks; keep push CI if squash unproven | C1-03/07/09/10/11/18 | Assistant |
| FM-17 | Push bundle transport fails or is unsafe (hooks/symlink/oversize) | No PRs or RCE on coordinator | 9 | 3 | 6 | 162 | Prototype + reject list | Plumbing-only validation, temp dir, hooks disabled, caps, C1-12 GO/NO-GO | C1-12, C2 bundle tests | Coordinator owner |
| FM-18 | Ready pool starvation (14 independent ready; wide cards; sweep blocks all) | Idle workers/missed 3× gate | 7 | 7 | 4 | 196 | Split rules; authoring target | C3 report; sweep single-flight lock; reviewer authoring | C3/C6/pilot | Reviewer taskmaster |
| FM-19 | API/auth race: token refresh concurrent/revoke or 401 retry loop | Outage or rejected writes | 6 | 3 | 5 | 90 | Renew once, revoke old; no 401 rule | 401 renew-once + revoke; max 10; C4/C5 | C4/C5 | Coordinator owner |
| FM-20 | Windows case folding/Unicode mismatch | Scope collision | 6 | 3 | 7 | 126 | Shared fold helper | `git ls-files` duplicate-case check; C3 tests | C3 | Coordinator owner |
| FM-21 | Human owner/admin bypass | Unreviewed protected edit | 8 | 2 | 9 | 144 | Procedural rule only | Gate-maintenance PR + manifest drift alert + audit log | C4/C7 | User |
| FM-22 | 2h pilot misread as proving 1% flake | Unsafe confidence | 5 | 6 | 8 | 240 | Pilot gates incl flake target | Explicit 30-day/≥2,000-run window; pilot reports counts only | Pilot reporting | Assistant |
| FM-23 | Review lease expiry or reviewer crash releases card lock | Two writers / lost review | 9 | 3 | 6 | 162 | "Reviewer lease never releases card lock" | State ownership test C2/C6 | C2/C6 | Coordinator owner |
| FM-24 | GraphQL/no allow_auto_merge/required-workflow platform assumption wrong | Enqueue/setup blocked mid-C1/C7 | 7 | 3 | 4 | 84 | C1 tests | Platform facts recorded + C1-05/17 NO-GO; no live change | C1-03/05/17 | Assistant |

## STEP 1 — Audit 1 (PLAN.md on disk, baseline `80cba33a…`)

E1: `PLAN.md` read from disk in full (1,137 lines, 70,205 bytes; both halves
plus section 11–15). E2 evidence was re-checked read-only on 2026-12-21 with
`git`, `gh api`, `bun -e` scripts, file reads, CI run logs, and official
GitHub docs. E7: no unrun GitHub behavior was treated as proven.

### 1.1 Mandatory checks (all 13)

1. **Currency:** main `df15ad7`; origin branches main/workflow/v4/board-state;
   0 open PRs; repo rulesets empty; `allow_auto_merge:false`; v5-spike empty;
   board 408/369/33/6; test suite 2,222/315; latest PR 3m39s (PR check 3m30s,
   E2E 1m02s); main push Full check 3m00s/E2E 44s; overlap counts 189/120 and
   greedy independent 14 reproduce; expanded file counts reproduce. Drift:
   workflow/v4 `enforce_admins:false` vs rollback text assuming enforce admins;
   PLAN.md on-disk hash changed externally from attachment `e5218e00…` to
   `80cba33a…`; `section 6.5` cross-reference does not exist (should be 7.5);
   wide ready-overlap counts off by ±1 by method; hot all-time counts not
   recomputed; org-level rulesets unverified (gh lacks admin:org).
2. **Contradictions:** §3/§10 say Phase 0 then C1; §9 says C1 then Phase 0.
   "Status: takeover ready" conflicts with "last full audit verdict NOT READY"
   only because the verdict is not recorded in any workspace file; §4 claims
   verified state while App permissions/other `.pem` are user-reported only.
   First refusal 5 min vs "2–5 min" re-review. Lock hold list omits `changes`
   while release names abandonment of a changes epoch. Claim lease expiry
   releases locks held through in_review/queued/landing.
3. **Gate integrity (A2):** FAIL. `.github/workflows/ci.yml` triggers
   `pull_request` and `merge_group`; GitHub runs the workflow file from the
   change/group ref. `scripts/ci-scope.ts` runs via `bun run ci:scope` from PR
   code (`package.json` scripts are part of PR). `packages/board/policy.ts`
   TOOLING_PATHS contains `.github/**`, `scripts/**`, `package.json`,
   `playwright.config.ts`, `tests/scripts/**`, `tests/architecture/**`; a
   tooling PR/card can change the gate that judges it. `integration_id: 15368`
   only proves the check came from GitHub Actions. Required workflows rules are
   Enterprise-only on the official docs; no protected-path deny list, no base
   checkout for scope, no gate manifest, no coordinator ownership of gate
   paths. (Candidate adds §5.9 + C1-16/C2/C4/C5/C7.)
4. **Merge queue mechanics:** PLATFORM FACTS verified from docs: `merge_group`
   activity `checks_requested` with `GITHUB_SHA`/`GITHUB_REF` of the group;
   required check must run on `merge_group`; `enqueuePullRequest` requires
   `expectedHeadOid`, adds only when immediately addable without enabling
   auto-merge; "Merge when ready" auto-merge setting does not apply on branches
   requiring merge queue; `dequeuePullRequest` with expectedHeadOid exists;
   ruleset merge_queue params `check_response_timeout_minutes` 1–360,
   `grouping_strategy` ALLGREEN/HEADGREEN, `max_entries_to_merge`/`build`,
   `merge_method` SQUASH; every queued PR gets its own group run; removal
   reasons include CI failure, timeout, manual removal, base conflict. Still
   C1-only: exact fields/defaults accepted on this Free org, what a failed
   group removes/rebuilds and timeline text, check binding to PR head vs group
   SHA, whether squash SHA equals tested group, concurrent groups vs workflow
   concurrency. Original plan had no per-row thresholds/NO-GO (A9 gap).
5. **Leases and fencing:** FAIL (A1). Claim lease expiry is stated globally:
   "Expiry releases the lock atomically and returns a ready card to ready (a
   changes card returns to changes)" while locks are held through
   `claimed, submitting, in_review, queued, landing`. A worker can submit, stop
   heartbeating, and after 10 minutes the lock is released while the card is
   `in_review/queued/landing`; a second worker can claim overlapping scope.
   Review lease is excluded from locks (good), but no coordinator split-brain
   fence exists (two coordinator processes can both write SQLite/outbox);
   approve/enqueue in flight during void/expiry has no fence; push in flight
   during expiry/release can still land; clock assumptions unstated.
6. **TOCTOU windows:** approve→enqueue relies on DB binding checked earlier
   (no atomic guard with CI check in same transaction stated); CI green→enqueue
   no check-run head/ID verification stated; lease valid→push no in-flight
   fence; head unchanged→merge no merged-head=approved-head proof; queue-empty→
   sync-PR enqueue not atomic with code enqueue pause (code enqueue could
   interleave and share a merge group). Each is a gap; candidate 5.6/5.1 gives
   guards.
7. **Crash/retry/idempotency:** outbox has dedupe key/backoff only; no table
   for crash before/after GitHub call and before/after DB commit for push, PR
   create/update, enqueue, dequeue, sync PR, merge proof, events; no read-back
   rules; enqueue duplicate guard not proven if API response lost; merge found
   before record is covered only in prose; 403/429/Retry-After backoff present
   but no token-refresh 401 race rule. Gaps A4.
8. **State machine completeness:** gaps A5: ejection while still `queued`;
   manual dequeue/base conflict says "show reason" with no next state/owner;
   PR closed undefined; infra failure "hold with backoff" has no classifier or
   auto-resume/owner; circuit breaker "until cleared" no clear rule/owner/
   deadline; sync-PR failure/ejection while code enqueues are paused undefined;
   3-round cap "split or rewrite" no state/transition/owner; review lease
   expiry/first refusal "online and waiting" undefined; head change while
   queued/landing partially covered; card definition change while active only
   "freeze while active" with no enforcement detail beyond lock; coordinator
   restart prose reconcile only; first refusal contradiction; taskmaster
   ownership unnamed beyond reviewers; no reviewer online undefined.
9. **WIP/flow/throughput:** MAX_IN_FLIGHT=20 counts claimed+submitting+
   in_review+queued+landing+changes; 20 worker slots + 5 reviewers; raw worker
   40–60/hr, reviewer 60–100/hr; queue ceiling B=2–3 at 4 min = 30–45/hr;
   WIP/cycle 20/(30–45min)=27–40/hr. Plan's table average jobs ~3.5/8/12–16/
   14–20 overshoots 9.2 job-min/card formula (~3.1/6.9/11.5/14–15.3); "20–45"
   is an estimate bounded by B=2–3 but lacks stated cycle-time/WIP formula;
   each card costs 2 runs × (2 real jobs + wrapper); 20 simultaneous pushes can
   fill the 20-job cap; pacing guard was "optional until measured" with no hard
   pilot requirement. GraphQL polling not budgeted per card or globally.
10. **Flake/SLO statistics:** plan defines targets (1% gate flake, 0.5% E2E,
    5%/2% ejection, <1% lease expiry) but no numerator/denominator/window for
    most; 2-hour pilot with tens of runs cannot estimate 1% flake (n≈50, zero
    flakes → ~5.8% one-sided 95% upper bound); E2E retries=1 with no JSON
    reporter hides flakes (confirmed in `playwright.config.ts` and
    `tests/e2e/boot.spec.ts`); artifact growth controlled only by 7-day
    retention/failure-only upload rule. Gap D7/A9.
11. **Security/least privilege:** permission table and no-admin App are good;
    missing map for principals/trust boundaries, prompt injection via card/
    PR/comments/test output/logs/fork code, log/token redaction, slot auth
    rate-limit/TLS certificate pinning/VPN detail, bundle validation sandbox,
    fork PR Actions boundary, backup key custody, `.gitignore` gap (Phase 0
    fixes; currently `.agents/secrets/` not ignored), `scripts/github-protect.ts`
    defaults wrong (`CrimsonOnGit/Tycoon3D`, enforce_admins false), human admin
    bypass detection. Gap A6.
12. **Recompute every table/number:** §7.1 ceilings correct (15/30/45/75;
    24/48/72/120); §7.6 job averages corrected as check 9; self-cap math fits
    measured REST ~15/card (20/hr=300, 45=675, 75=1125) and GraphQL needs
    batch; secondary content limit 500/hr does not bind before ~125–166
    cards/hr at 3–4 mutations; artifact 500 MB/caches 10 GB verified from
    docs; pricing/Team limits UNVERIFIED; flake targets need window; no C1
    pass threshold/NO-GO on many rows (A9 gap).
13. **Goal fit:** conflict-free: strong intent (locks, case fold, approval
    binding, merge queue, no bypass) but violated by A1/A2/A3 gaps; complete
    automation: many liveness gaps (A5) and breaker/sync/infra; technical:
    good architecture, incomplete contract/fencing; fast while stable: queue
    ceilings and speedups sound, pacing optional and job/API table needs
    formula; simple/strict: good user setup, but open decisions lack owners/
    deadlines and gate-maintenance ownership is absent. No goal is silently
    dropped, but safety is not yet met.

### 1.2 Audit 1 scores

| Dimension | Score | Cited evidence / main gap |
|---|---|---|
| D1 Conflict safety | **4.0** | A1 lease expiry releases lock in review/queue; A2 gate files changeable by PR (`.github/workflows/ci.yml`, `scripts/ci-scope.ts`, `policy.ts`); A3 in-flight void/enqueue race; no second-coordinator fence. Safety/liveness breach anchor. |
| D2 Liveness/completion | **5.0** | A5 gaps: sync failure, breaker never clears, infra hold, queued ejection/head change/dequeue/base conflict/PR closed, 3-round/taskmaster, no reviewer online, first refusal undefined. |
| D3 Technical correctness | **6.5** | Good merge-queue/ruleset shape and App permission fit, but exact GitHub behavior untested (C1), state transitions incomplete, TOCTOU/outbox rules missing, contract lacks fence/sync/gate fields. |
| D4 Failure/recovery | **5.0** | No outbox crash matrix/idempotency table (A4); rollback payload drift (`workflow/v4` enforce_admins false); backup target/key/RTO unowned and method unspecified; breaker/infra/sync recovery absent. |
| D5 Performance/capacity | **6.5** | Queue ceilings correct; job average formula off; GraphQL polling unbudgeted; pacing guard optional; 20-job cap burst untested; throughput estimate bounded but needs assumptions; 500/hr content math roughly right. |
| D6 Security/trust | **5.0** | A6: prompt injection/trust map/log redaction/slot auth/bundle sandbox missing; `.gitignore` gap until Phase 0; gate-integrity hole is also D6; admin bypass only procedural. |
| D7 Evidence/testability | **6.0** | C1-01..15 mostly "record" with no threshold/NO-GO; no gate-attack/org-ruleset/dequeue/pacing rows; 2h pilot treated as flake evidence; 1% SLO window absent; 304 authorized caveat missing. |
| D8 Simplicity/operability | **6.5** | Clear roles/cards/config, but backup/host decisions lack deadlines/owners; gate-maintenance ownership undefined; breaker/sync manual ambiguity; user decisions incomplete. |
| D9 Consistency/currency | **6.0** | Phase 0/C1 order contradicted (§9 vs §3/§10); first refusal 2–5 vs 5; lock state omission; broken §6.5 reference; workflow/v4 enforce_admins drift; unrecorded NOT READY verdict; external PLAN drift. |

Simple mean = (4.0+5.0+6.5+5.0+6.5+5.0+6.0+6.5+6.0)/9 = 50.5/9 = **5.61**.

Auto-fail triggers fired in Audit 1: **A1, A2, A3, A4, A5, A6, A9**.
Not fired: A7 (job cap hard-waits; arithmetic gap not inconsistent enough to
auto-fail at baseline), A8 (rollback exists before point of no return and C4
restore drill exists, though ownership/method gaps remain).

**AUDIT 1: FAIL.**

Top gaps ranked by safety/liveness impact: (1) A2 gate self-modification;
(2) A1 claim-lease scope + coordinator split-brain + in-flight write fence;
(3) A3 approval/enqueue void + merge-proof head binding; (4) A4 outbox crash
idempotency; (5) A5 sync failure/breaker/infra/queued ejection/dequeue/PR
closed; (6) A6 trust boundaries/prompt injection/secret handling; (7) A9 C1
thresholds/NO-GO + 2h flake claim; (8) A8 backup/rollback ownership and saved
payloads; (9) D5 API/GraphQL/pacing and load numbers; (10) ordering/currency
drift.

## STEP 2 — Revision proposal 1 (PROPOSAL ONLY)

`docs/workflow-v5/PLAN.candidate.md` was created as a complete copy of the
current `PLAN.md` with R1 changes applied. `PLAN.md` was not edited. After R1
the candidate had all changes listed below; R2 refinements are in STEP 4 and
the final candidate text is authoritative.

| ID | § | Quoted current text (baseline) | Exact proposed text (verbatim key clauses; full section in candidate) | Gap closed | Why (goal + evidence) | Priority | User decision? |
|---|---|---|---|---|---|---|---|
| R1-01 | Header, §3, §9, §10, §15 | §3/§10: "Phase 0 ... then C1"; §9: "1. C1 ... 2. Phase 0"; "last full audit verdict was NOT READY" not in a workspace file | "Order is fixed across sections 3, 9, and 10: Phase 0 tooling PRs first ... then C1 ... then C2–C6, then C7"; §9 step 1 Phase 0, step 2 C1, plus "Phase 0 must come first because PR-0.1 adds `docs/workflow-v5/**` to `TOOLING_PATHS`"; §10 records "NOT READY ... recorded only in the prior handoff summary ... 2026-12-21 assurance audit ... AUDIT.md"; handoff log entry added | CR-40, D9/A5 | Dependency: PR-0.2 docs PR needs PR-0.1 policy; C1 must not touch Tycoon3D; contradictions undermine operation (E6) | BLOCKER | No |
| R1-02 | §5.1, §5.5, new §5.9, §6, §8.1, §10, §13 | v4 TOOLING_PATHS allows `.github/**`, `scripts/**`, `package.json`, `playwright.config.ts`; scope via PR code `bun run ci:scope`; no protected paths/manifest | New §5.9: protected gate paths deny list; "Coordinator rejects claims, bundles, PRs, and enqueues touching these paths with `GATE_PATH_PROTECTED`"; scope step "runs from a clean base checkout (`git worktree add` at `origin/$PR_BASE_REF`)"; "Gate changes are not cards ... gate-maintenance PR ... never auto-enqueued ... merged by the user through the queue ... or recorded explicit admin action"; "`gate_manifest` ... digest on `origin/main` at boot and every 60s. A mismatch pauses all new enqueues ... local CLI `v5 gate-approve`"; C1-16/C2/C4/C5/C7 tests; `gate_manifest` table and `GATE_PATH_PROTECTED` code | CR-35, CR-36, CR-37, CR-22, A2 | Platform docs: PR/merge_group workflow from change ref; integration_id not integrity; required-workflow rules Enterprise-only; prevents gate self-modification (goal 1) | BLOCKER | Yes — gate-maintenance approval owner/process (user) |
| R1-03 | §5.3, §5.4, §5.5, §6 | Claim lease expiry "releases the lock ... returns a ready card to ready (a changes card returns to changes)"; re-review "2–5 minutes"; hold list omits `changes`; "online and waiting" undefined | State ownership table: claim lease only `claimed, submitting`; "Submit atomically ends the claim lease, moves `submitting → in_review`, and keeps the lock with the card/epoch. A worker that stops heartbeating after submit cannot expire the card's lock"; reviewer lease owns only review lease; lock held through `changes`; first refusal exactly "**5 minutes if the old slot is online and waiting**" with definition (live 60s heartbeat, idle, active wait cursor); re-review same 5 min; changes abandonment after 5 min; review lease max hold 60 min | CR-13, CR-14, CR-15, A1/A3 | Removes duplicate-writer path and contradiction; 10-min claim lease vs multi-minute review/queue wait (goals 1,2) | BLOCKER | No |
| R1-04 | §5.1, §5.3, §5.6, §6 | "One coordinator ... SQLite (WAL, single writer)"; outbox dedupe/backoff only; no in-flight fence | "Coordinator fencing": DB lease `meta.coordinator_epoch` + OS lock; "Every write transaction asserts the caller's instance id and epoch; a second instance refuses writes and exits non-zero"; `--takeover` after stale heartbeat >30s increments epoch; "Outbox crash and retry table" for push/PR/enqueue/dequeue/sync/accept/wake with read-back adoption; "In-flight fence and TOCTOU guards": in-flight push quarantines old branch → fresh branch/replacement PR (no force-push), void→dequeue with `expectedHeadOid`, approve→enqueue recheck in tx, CI check-run head+integration ID, merge-proof head match, sync serialized; `fence_epoch`/`in_flight_at` columns | CR-16, CR-17, CR-18, A1/A3/A4 | Crash/race windows can lose/duplicate GitHub effects; DB+OS fence closes split brain; goals 1,2,4 | BLOCKER | No |
| R1-05 | §5.3, §5.4, §5.6, §6, §10 | Gaps in queue/head/dequeue/base-conflict/PR-close/infra/breaker/reviewer/3-round transitions; breaker "until cleared" | Table adds: first code failure in `queued` or `landing` retries once; second → `changes`; head change: dequeue/void→`changes`, accept only merged head=approved head else incident; manual dequeue/base conflict→`changes` with lock/PR/owner+reviewer event; PR closed→reopen or replacement PR, one active PR; infra classifier/backoff/auto-resume/no code retry; breaker auto-clear after 10-min clean window + early reviewer clear; no reviewer online alert >5 min; 3-round→`redefinition_required`→`blocked needs_split`+task; `infra_hold` sub-state; C2/C5/C6 tests | CR-20, CR-21, CR-48, CR-19 partial, A5 | Every event needs a transition/owner; removes dead-ends; goals 1,2 | BLOCKER | No |
| R1-06 | §5.1, §5.6, §6, §10 | Sync PR only queue-empty/pause; failure undefined | Sync window atomic `sync_pending` pause; `sync_state` values `pending/queued/landing/blocked`; sync ejection regenerate+retry once; second failure `sync_state=blocked` + priority reviewer task with failing runs; reviewer fixes/reverts definition and triggers regeneration; 30-min timeout alert; merge proof returns idle; C5 test; `sync_runs` table | CR-19, A5 | Sync failure could stall all cards or share a group with code PR; goal 1/2 | BLOCKER | No |
| R1-07 | §7.1, §7.4, §7.6, §5.7 | "optional until measured" pacing guard; avg jobs ~3.5/8/12–16/14–20; 20–45/h without unit model | Pacing guard "ON by default for the pilot" threshold 5 active runs, 5s re-poll, max 120s alert, API error retry once then push; disable only with recorded ≤60s evidence; load model formula "avg concurrent jobs = cards/hour × 9.2 / 60 = 0.153 × rate" (PR check 3.5 + E2E 1.0 + wrapper 0.1 per run × 2 = 9.2 job-min/card), avg ~3.1/6.9/11.5/14–15.3; throughput formula min(worker, reviewer, queue, WIP/cycle); 20–45/h bounded for B=2–3; pacing disable rule; C1-14 baseline burst vs C1-19 guard burst | CR-24, CR-31, CR-42, A7 gap | Prevents burst filling 20-job cap; units/arithmetic stated; goal 4 | SHOULD FIX (pilot gate) | No |
| R1-08 | §5.6, §7.3, §10, §11.3 | 1% flake target + 2h pilot; no SLO numerator/window | SLO definitions: gate flake numerator/denominator/window; ejection, lease expiry, API 429, queue wait/job-start wait; "2-hour pilot limit ... n=50 ... 95% upper bound ~5.8% ... 1% SLO waits for 30-day/≥2,000-run window"; pilot reports counts; breaker counts; E2E flaky JSON metric and 7-day retry-only artifacts | CR-32, A9/D7 | Statistical honesty; goal 4/7 | SHOULD FIX | No |
| R1-09 | §5.8, §11.1–11.2, §12, §10(C4/C7) | "decided before C4" no owner/method; rollback "enforce admins" vs workflow/v4 false; no exact payload | `VACUUM INTO`/backup API, `PRAGMA integrity_check = ok`, SHA-256, AES-256-GCM/age key outside repo/DB, off-host checksum, 24 hourly+7 daily, alert after 3 misses; owner user+assistant, deadline before C4 starts else C4 blocked; restore drill pass ≤RTO/default ≤30 min, health/data match, old tokens fail; capture exact protection JSON for main/workflow/v4 (main true, workflow/v4 false); C7 rollback rehearsal on v5-spike ≤15 min; restore saved payloads | CR-33, CR-34, A8/D4 | Rollback must restore actual payload, backup must be restorable; goals 1,4,8 | BLOCKER | **Yes** — off-host target, key custody, retention, RTO before C4 start |
| R1-10 | new §5.10, §5.2, §5.6, §1, §6 | Only "TLS or private VPN"; "stores only their hashes"; no trust map/injection/redaction | §5.10 principal/control table (visitor/fork, worker, reviewer, coordinator, App token, Actions token, user, backup); prompt injection data-only rule + stripped review packet; TLS 1.2+/pinned cert/private VPN, loopback-only HTTP, auth backoff 10/min→429, alert 20; token rotation CLI; log redaction; bundle plumbing-only/hooks off/25MB/no symlink-submodule; `.gitignore`; read-only auditing subagent definition (no write creds/tools) | CR-38, CR-39, A6 | Public repo + agents + untrusted PR text require explicit boundaries; goals 1,6 | BLOCKER | Yes — host/TLS/VPN and slot-token handling defaults before C4 |
| R1-11 | §5.7, §5.2, §7.6 | "GraphQL is reserved for enqueue and small queue reads"; no batching/cap; 304 free unqualified; no 401 retry | "one global batched GraphQL query every 10s covering all queued/landing PRs ... never one poll per card"; 360 pts/hr estimate + enqueue mutations; "at 60% ... slow polls to 20s; at 80% pause new ... mutations ... alert; never exceed self-cap"; authorized REST 304 free only; Retry-After backoff; token refresh: "401 ... verify/renew, retry once with new token, then revoke ... never retry same rejected token; never refresh in parallel; max 10 active" | CR-28, CR-30, CR-19 partial, A7 gap | GraphQL unbudgeted polling could exhaust limits; goal 4 | BLOCKER | No |
| R1-12 | §4, §8.2, §10 (C1), §12 | C1 rows "record whether allow_auto_merge needed"; "record behavior"; no thresholds; no C1-16..19 | Platform fact enqueue works without auto-merge; C1-01..19 each binary "Pass / NO-GO" with thresholds; adds C1-16 gate attack, C1-17 org rulesets/required workflows, C1-18 dequeue API, C1-19 pacing guard cost/burst; agree NO-GO table; explicit org ruleset read with user gh | CR-04, CR-05, CR-27, CR-49, A9 | Every C1-only claim needs threshold/fallback; goals 1,3,7 | BLOCKER | Yes (user login for org rulesets/ruleset application) |
| R1-13 | §4, §7.5, §11.3, §15 | App permissions "verified" without current evidence; no audit drift note; wide overlaps 14/7/9; `.pem` Downloads stated | §4 baseline drift + audit re-check list (hash drift, protection enforce_admins false, timings/counts, overlap method drift); wide-card numbers recomputed with method note; `.pem` Downloads user-reported; phase-0/C7 evidence; handoff log audit entry; audit status recorded in §10 | CR-03, CR-09, CR-10, CR-46, CR-40, D9 | Currency/E6/E8; transparency about self-reported vs measured; goal 7 | SHOULD FIX | No |
| R1-14 | §6, §5.5, §5.1, §5.9 | Contract lacks fence/sync/gate fields; sweep lock not DB-atomic | Tables add `redefinition_required`, `lease_prior_state`, `push_inflight`, `fence_epoch`, `enqueue_inflight`, `merged_commit_sha`, outbox state/in-flight/fence, `gate_manifest`, `sync_runs`, `meta.coordinator_epoch/heartbeat/gate_manifest_digest/sync_state/breaker_state/sweep_in_flight`; local CLI list; errors `GATE_PATH_PROTECTED`, `SYNC_PENDING`, `COORDINATOR_FENCED`, `INFRA_HOLD`; sweep single-flight tx; invariants include fence, lease scope, merge proof, gate manifest, sync pause | CR-22, CR-41, CR-16..21 | Contract must express controls so C2 can test them; goal 3 | SHOULD FIX | No |
| R1-15 | §9, §11.1–11.3, §10(C7) | Cutover step order; rollback generic; pilot flake metrics | §9 Phase 0→C1→C2–C6→C7 aligned; §11.1 captures protection JSON, transition as gate-maintenance PR, gate manifest approved before coordinator starts, pilot notes; §11.2 restores exact payloads + rehearsal; §11.3 adds gate manifest/sync/breaker/security/statistics metrics; C7 exit includes rollback rehearsal, manifest, sync/breaker live tests | CR-33, CR-34, CR-40, CR-49, A5/A8 | Safe cutover/rollback and honest pilot metrics; goals 1,2,4 | BLOCKER | No |
| R1-16 | §12, §13, §9, §12 risks | Open decisions lack owners/deadlines for backup/gate; risks omit gate/split-brain/prompt injection/sync | Open decisions table gives backup deadline "**Before C4 starts**; if undecided, C4 blocked", gate-maintenance approval before C7, host/tokens before C4, post-merge CI assistant C1-10/C5 with keep-push fallback, paid upgrade pilot review; risks add gate self-modification, split brain, stuck-state gaps, prompt injection; reference map adds protected paths/gate manifest/sync rows | CR-50, CR-38, D8 | One owner per decision with deadline/default; goal 5 | SHOULD FIX | Yes — host/TLS, backup target/key/RTO, gate-maintenance approval, paid upgrade |

## STEP 3 — Audit 2 (candidate after R1)

Re-read: the R1 candidate was reviewed section by section and checked for
cross-references/numbers; R2 below records the defects found. Testability
spot-checks confirmed §5.9 deny list claims, C1 rows, and contract fields are
present. (The pre-R2 snapshot was not separately hashed; R2 edits are listed
in STEP 4, and final candidate hash is recorded in STEP 5.)

### 3.1 Re-test of Audit 1 findings (after R1)

| Audit 1 gap | Status after R1 | Evidence in candidate |
|---|---|---|
| A2 gate integrity | FIXED (design + tests; C1-16 proves platform risk) | §5.9, §5.5, §8.1, §10 C1-16/C2/C4/C5/C7 |
| A1 lease scope / split brain / in-flight push | FIXED (except wording conflict on branch reset found) | §5.1 fencing, §5.3 table, §5.6 crash/fence table |
| A3 approval/enqueue/merge proof | FIXED | §5.3 binding, §5.6 head/merge proof, `approved_head_sha` |
| A4 crash/outbox idempotency | FIXED | §5.6 outbox crash/retry table, §6 `fence_epoch` |
| A5 state machine dead-ends | PARTIAL — breaker auto-clear required a green run that may never exist; infra state semantics ambiguous; sync second failure had no owner task | §5.6 table/§5.1 sync |
| A6 security/trust | FIXED (design + C4/C5 tests) | §5.10, §5.2, §5.6 |
| A7 capacity/API/pacing | FIXED for budget/formula; C1-14/C1-19 still overlapping and C1-14 threshold wording needed cleanup | §5.7, §7.6, C1-14/19 |
| A8 backup/rollback | FIXED with owner/deadline/defaults + saved payload + rehearsal | §5.8, §11.2, §12 |
| A9 C1 thresholds/NO-GO | PARTIAL — rows C1-02/04/07/08/11/12 had no explicit Pass/NO-GO phrases; duplicate GO text | §10 C1 |
| D9 consistency | PARTIAL — broken `section 6.5` reference remained; branch reset wording contradicts "never force-push"; `.pem` Downloads claim too strong; wide overlap numbers needed correction | §5.5, §7.5, §4 |
| First refusal 5 vs 2–5 | FIXED | §5.3, §5.4 |
| 2h flake statistics | FIXED | §5.6 SLO block; §11.3 |
| Order contradictions | FIXED | Header, §3, §9, §10 |
| Contract fields/sync/gate | FIXED | §6, §5.9 |

### 3.2 Audit 2 scores

| Dimension | Score | Cited evidence / remaining gap |
|---|---|---|
| D1 Conflict safety | **8.6** | Gate deny list + manifest + coordinator epoch + lease scope in place; residual wording conflict "reset branch" vs "never force-push" (R2-04) and gate-maintenance merge path ambiguity (R2-05) keep D1 below 9.0. |
| D2 Liveness/completion | **8.2** | All major transitions covered; breaker auto-clear requires a green run that an empty queue may never produce (R2-01); sync `blocked` had alert but no reviewer task/recovery (R2-03); infra_hold semantics unclear (R2-02). |
| D3 Technical correctness | **8.6** | Contract/state/fence correct; gate-maintenance being "merged manually by user gh" unclear under queue-only ruleset (R2-05); infra state definition (R2-02). |
| D4 Failure/recovery | **8.2** | Crash table/backup/rollback strong; sync failure owner gap (R2-03), branch reset path (R2-04), breaker clear gap (R2-01). |
| D5 Performance/capacity | **8.5** | Formula/pacing/budget fixed; C1-14 duplicates C1-19 burst condition and C1-14 lacks a clean binary pass threshold (R2-06); paid plan prices unverified (non-blocking). |
| D6 Security/trust | **8.5** | Trust map/injection/redaction/auth in place; branch reset conflict weakens the no-force-push boundary (R2-04); external read-only subagent definition added. |
| D7 Evidence/testability | **8.2** | Most C1 rows have thresholds; C1-02/04/07/08/11/12 lack explicit Pass/NO-GO wording and C1-14/C1-19 overlap plus flake numerator ambiguity (R2-06/R2-08). |
| D8 Simplicity/operability | **8.3** | Owners/deadlines added; gate-maintenance path unclear (R2-05); sync blocked task owner missing (R2-03). |
| D9 Internal consistency/currency | **8.4** | Order and states aligned; broken `section 6.5` (R2-07); branch reset contradiction (R2-04); `enforce_admins` drift fixed; `.pem` Downloads overclaim (R2-09); wide overlap numbers updated. |

Simple mean = 75.5/9 = **8.39**. Auto-fail triggers: none confirmed as a
remaining path, but A5/A2/A1 residual wording gaps prevent a pass at the
fixed thresholds. **AUDIT 2: FAIL** (D1<9.0, D2<8.5, D4<8.0? no D4=8.2;
D7<8.5; mean<8.5; partial rows). Remaining gaps listed: R2-01..R2-09.

## STEP 4 — Revision proposal 2 (PROPOSAL ONLY)

Applied to `PLAN.candidate.md` (R1 IDs unchanged); `PLAN.md` still untouched.

| ID | § | Before (R1 candidate) | Proposed exact text (after R2) | Closes | Why / priority | User decision? |
|---|---|---|---|---|---|---|
| R2-01 | §5.6 breaker | "Auto-clear after 10 min with no `failed_checks` ejection and at least one green `CI gate` run" | "Auto-clear once 10 min pass since the last `failed_checks` ejection with no new ejection in that window (re-trip on the next failure); an online reviewer may clear early via the local board action. No human step is required to clear." | Audit 2 D2/A5 | Empty queue could never produce a green run, so breaker could stay tripped forever; goal 2 BLOCKER |
| R2-02 | §5.3, §5.6 infra | `queued` defined only as in GitHub queue; infra row "Keep state `queued` with `infra_hold=true`" while ejected | `queued` "includes the `infra_hold` sub-state (lock held, `next_retry_at` set, re-enqueue pending after an infrastructure failure, no code retry charged)"; infra row "Keep state `queued` with `infra_hold=true` (or `landing` if the merge group is still running); if ejected, re-enqueue after backoff 60s→5m→10m (max)" | Audit 2 D3/D9/A5 | State meaning must match GitHub reality; goal 3 SHOULD FIX |
| R2-03 | §5.1, §10 C5 | Second sync failure "keep code enqueues paused and alert" | "On the second failure set `sync_state=blocked`, keep code enqueues paused, and create a priority reviewer task with failing run URLs; an online reviewer fixes or reverts the offending card definition and triggers regeneration, then merge proof returns to idle." C5 exit test updated accordingly | Audit 2 D2/A5 | Removes alert-only dead-end; assigns agent owner (no user step); goal 2 BLOCKER |
| R2-04 | §5.3, §5.6, §6 | "a stale completion quarantines the branch and the coordinator resets it before any later epoch"; crash table "quarantine and reset branch for next epoch" | "a stale completion quarantines the old branch, and the next epoch uses a fresh branch `card/<ID>-<slot>-q<epoch>` with a replacement PR (old PR closed/superseded); no force-push." Same in crash table/in-flight fence/invariants | Audit 2 D1/D4/D9 | "Never force-push" (§1) cannot be reconciled with reset; fresh branch/PR preserves one active PR and safety; goal 1 BLOCKER |
| R2-05 | §5.9 | gate-maintenance PR "merged manually by the user's `gh`" | "...never auto-enqueued by the coordinator, and merged by the user through the queue (user enqueues with `gh`/UI after checking old and new CI logs) or by a recorded explicit admin action." | Audit 2 D1/D3/D8 | Ruleset requires merge queue and no bypass; describe the actual user path without weakening gate; goal 1 SHOULD FIX |
| R2-06 | §10 C1 | C1-14 duplicated guard burst; C1-02/04/07/08/11/12 lacked explicit Pass/NO-GO; duplicate GO paragraph | C1-14 now baseline burst without guard + cap/B sweep; C1-19 guard prototype/cost/burst; each row gets explicit "Pass: ... NO-GO: ..." clauses; C1-14/C4 table row separators fixed | Audit 2 D5/D7/A9 | Binary test + fallback per claim; goals 1,7 SHOULD FIX |
| R2-07 | §5.5 | "Refresh the list with evidence from the conflict report (section 6.5)" | "Refresh the list with evidence from the conflict report (section 7.5)." | Audit 2 D9 | Broken cross-reference; goal 5 SHOULD FIX |
| R2-08 | §5.6, §7.3 | "gate flake rate = failed `CI gate` runs caused by non-code/retried failures" | "gate flake rate = failed `CI gate` runs where the failure is outside the PR diff and the same commit passes on rerun or is marked flaky ÷ all `CI gate` runs; ≤1% (E2E ≤0.5%), rolling 30 days or ≥2,000 runs." §7.3 metric label "(non-code/retried failures)" | Audit 2 D7 | Exact numerator/denominator; goal 7 SHOULD FIX |
| R2-09 | §4, §7.5, §12 | "No other `.pem` in Downloads"; wide-card overlaps 14/7/9; paid price unconditional | "(user-reported; not re-checked in the 2026-12-21 audit)"; UI-047 "15 ... (recomputed ... 15 vs earlier 14)", FLT-044 "8 (earlier 7)", QA-054 "10 ready (earlier 9)", AUD-045 "3 ready", RIV-017 "1"; paid decision "confirm price/limits at decision time" | Audit 2 D9 | Currency/honesty; goal 7 SHOULD FIX |

### 4.1 Consolidated change status (every R1/R2 ID)

| Change ID | Section | Status | User decision |
|---|---|---|---|
| R1-01 | Header, §3, §9, §10, §15 | STILL PROPOSED | No |
| R1-02 | §5.1, §5.5, §5.9, §6, §8.1, §10, §13 | STILL PROPOSED (merged with R2-05 wording) | Yes — gate-maintenance approval owner |
| R1-03 | §5.3, §5.4, §5.5, §6 | STILL PROPOSED (branch-quarantine clause replaced by R2-04; infra definition refined by R2-02) | No |
| R1-04 | §5.1, §5.3, §5.6, §6 | STILL PROPOSED | No |
| R1-05 | §5.3, §5.4, §5.6, §6, §10 | STILL PROPOSED (breaker row replaced by R2-01; infra row clarified by R2-02) | No |
| R1-06 | §5.1, §5.6, §6, §10 | STILL PROPOSED (second-failure clause replaced by R2-03) | No |
| R1-07 | §5.7, §7.1, §7.4, §7.6 | STILL PROPOSED (C1-14/19 split by R2-06) | No |
| R1-08 | §5.6, §7.3, §10, §11.3 | STILL PROPOSED (flake numerator clarified by R2-08) | No |
| R1-09 | §5.8, §11.1–11.2, §12, §10 | STILL PROPOSED | Yes — backup target/key/retention/RTO before C4 |
| R1-10 | §5.10, §5.2, §5.6, §1, §6 | STILL PROPOSED | Yes — host/TLS/VPN, slot tokens before C4 |
| R1-11 | §5.7, §5.2, §7.6 | STILL PROPOSED | No |
| R1-12 | §4, §8.2, §10, §12 | STILL PROPOSED (C1 row completeness amended by R2-06) | Yes — user login for org rulesets/ruleset apply |
| R1-13 | §4, §7.5, §11.3, §15 | STILL PROPOSED (`.pem`/overlap numbers amended by R2-09) | No |
| R1-14 | §6, §5.5, §5.1, §5.9 | STILL PROPOSED | No |
| R1-15 | §9, §11.1–11.3, §10 C7 | STILL PROPOSED | No |
| R1-16 | §12, §13 | STILL PROPOSED (paid price wording amended by R2-09) | Yes — host/TLS, backup, gate-maintenance, paid upgrade |
| R2-01 | §5.6 breaker | STILL PROPOSED | No |
| R2-02 | §5.3, §5.6 infra | STILL PROPOSED | No |
| R2-03 | §5.1, §10 C5 sync | STILL PROPOSED | No |
| R2-04 | §5.3, §5.6, §6 quarantine | STILL PROPOSED | No |
| R2-05 | §5.9 gate-maintenance | STILL PROPOSED | Yes — same gate-maintenance owner decision as R1-02 |
| R2-06 | §10 C1-02/04/07/08/11/12/14/19 | STILL PROPOSED | No |
| R2-07 | §5.5 section ref | STILL PROPOSED | No |
| R2-08 | §5.6, §7.3 flake SLO | STILL PROPOSED | No |
| R2-09 | §4, §7.5, §12 currency | STILL PROPOSED | No |

No R1/R2 change is DROPPED. No user requirement or goal is weakened or
deleted.

## STEP 5 — Final audit (Audit 3) on final candidate

Final candidate read from disk after R2 (1,522 lines, 107,860 bytes).
SHA-256 of `docs/workflow-v5/PLAN.candidate.md` =
`06974a25400910acef25b6c69820a7139b0dfadf2a6c6b87d8e1c71455934425`.
SHA-256 of `docs/workflow-v5/PLAN.md` before = after =
`80cba33a00cd8f8bcbad7cd34461d79730e995b9edfc11910f3378d04b64ac5c` (matches
STEP 0; `PLAN.md` untouched by this audit).

### 5.1 Final re-test of every Audit 1 and Audit 2 finding

| Finding | Final status | Evidence in final candidate |
|---|---|---|
| A2 gate self-modification | FIXED | §5.9 protected paths/base-checkout scope/gate-maintenance PR/gate_manifest; §5.5, §6, §8.1; C1-16, C2/C4/C5/C7 tests |
| A1 lease expiry/lock scope | FIXED | §5.3 ownership table; submit ends claim lease; lock held through in_review/queued/landing/changes; C2 test |
| A1 coordinator split brain | FIXED | §5.1 DB/OS fence `coordinator_epoch`, takeover >30s, §6 fields; C2 test |
| A1 in-flight push stale | FIXED (R2-04) | fresh branch/replacement PR, no force-push; crash table read-back; C2 test |
| A3 approval/enqueue/merge binding | FIXED | §5.3 binding; §5.6 in-flight void→dequeue, accept only merged head=approved head; C1-06, C2/C5 |
| A4 outbox crash/idempotency | FIXED | §5.6 crash/retry table for 7 actions, fence transaction, read-back; §6 outbox fields; C2/C5 crash tests |
| A5 queued ejection/head change/dequeue/base conflict/PR closed | FIXED | §5.3 transitions; §5.6 event table; C1-06/18, C2/C5 |
| A5 infra failure/breaker clear | FIXED (R2-01, R2-02) | §5.3 infra_hold definition; §5.6 classifier/backoff/auto-resume; 10-min clean auto-clear; C5 |
| A5 sync failure | FIXED (R2-03) | §5.1 sync_state blocked + priority reviewer task + regeneration; C5 |
| A5 3-round/no reviewer online | FIXED | §5.4 redefine→blocked needs_split; reviewer alert; C6 |
| A6 security/trust/prompt injection | FIXED | §5.10 map + data-only rule + redaction + TLS/auth backoff + bundle safety; §5.2; C4/C5 |
| A7 API/GraphQL/job cap/pacing | FIXED | §5.7 batched poll + 60/80% hard stop + pacing default ON; §7.6 formula; C1-13/14/19 |
| A8 backup/rollback | FIXED | §5.8 method/owner/deadline/restore drill; §11.2 saved payloads/rehearsal; §12 deadline; C4/C7 |
| A9 C1 thresholds/NO-GO | FIXED (R2-06) | All C1-01..19 rows have Pass/NO-GO; C1 GO rule; §10 |
| D9 order/first refusal/2–5 min/6.5 ref/.pem/wide counts | FIXED (R2-07/09) | Header/§3/§9/§10 agree; §5.3/§5.4 exact 5 min; §5.5 §7.5; §4/§7.5 currency |
| Gate-maintenance merge path | FIXED (R2-05) | §5.9 user through queue or recorded explicit admin action; never coordinates auto-enqueue |
| Contract/state/API consistency | FIXED (R2-02/04) | §6 tables, flags, errors, invariants match §5 |
| Flake SLO numerator/2h limit | FIXED (R2-08) | §5.6 SLO block; §7.3 label; §11.3 statistics |

No Audit 1 or Audit 2 finding remains open; residual UNVERIFIED items are
C1-only facts with named tests, thresholds, and NO-GO branches, plus
non-load-bearing checks noted below.

### 5.2 Final scores (frozen rubric, no rounding up, thresholds fixed)

| Dimension | Score | Cited evidence |
|---|---|---|
| D1 Conflict safety | **9.2** | Candidate §5.9 gate deny list/base-checkout scope/manifest; §5.3 ownership table/claim lease scope; §5.1 coordinator DB+OS fence; §5.6 in-flight fence/TOCTOU/merge proof; §5.5 case-fold/atomic locks/sweep tx; §6 invariants. Tests C1-16, C2/C4/C5/C7. Residual: platform behavior proven only in C1, not assumed. |
| D2 Liveness/completion | **8.8** | §5.3 state table + transitions; §5.6 ejection/dequeue/base conflict/PR close/infra auto-resume/breaker auto-clear; §5.1 sync failure reviewer task; §5.4 no-reviewer alert + redefine; §5.5 changes abandonment; tests C2/C5/C6/C7. |
| D3 Technical correctness | **9.0** | §8.1/8.2 CI gate + ruleset template; §5.6 outbox/read-back; §5.7 rate limits; §6 contract pack; platform facts cited (docs URLs below); exact Free-org fields deferred to C1-03/05/06/09/10/11/17/18 with binary tests (E7 respected). |
| D4 Failure/recovery | **8.8** | §5.6 crash/retry table, fence epoch, reconcile boot, breaker/infra; §5.8 `VACUUM INTO`/integrity/encryption/off-host checksum/restore drill; §11.2 exact saved protection payload + C7 rehearsal; §6 invariants; C2/C4/C5/C7 tests. |
| D5 Performance/capacity | **8.6** | §7.1 ceilings arithmetic (15/30/45/75; 24/48/72/120); §7.6 load model formula 9.2 job-min/card and revised avg jobs ~3.1/6.9/11.5/14–15.3; §5.7 global batched GraphQL 360/hr + 60/80% hard stops; pacing default ON threshold 5/max 120s; C1-13/14/19 + pilot; paid prices explicitly confirm-at-decision. |
| D6 Security/trust | **8.8** | §5.10 trust map, prompt-injection data rule, log redaction, TLS 1.2+/VPN/loopback, auth backoff, bundle plumbing-only; §5.2 least permissions/key outside repo; §5.9 gate integrity; §5.8 backup encryption; C1-01/C2/C4/C5 tests. |
| D7 Evidence/testability | **8.8** | Claim/evidence in this AUDIT; C1-01..19 binary pass/NO-GO; C2–C7 exit tests; SLO numerator/denominator/30-day window; 2h pilot limit stated; no load-bearing claim left without C1 row or evidence. |
| D8 Simplicity/operability | **8.6** | §5.4 roles/single source; §7.6 config-only growth; §12 owners/deadlines/defaults for host, tokens, backup (blocks C4 if undecided), gate-maintenance (before C7), paid upgrade (pilot); §5.9 gate PR path; §11.3 compact status metrics; read-only subagent definition. |
| D9 Internal consistency/currency | **9.0** | Header/§3/§9/§10 order aligned; first refusal exact 5 min; state ownership/contract fields match; `section 7.5` fixed; `workflow/v4` enforce_admins false recorded; audit baseline drift recorded; board/CI/overlap counts rechecked with ±1 method drift disclosed; `.pem` Downloads marked user-reported. |

Simple mean = (9.2+8.8+9.0+8.8+8.6+8.8+8.8+8.6+9.0)/9 = 79.6/9 = **8.84**.

Thresholds: D1 9.2 ≥9.0; D2 8.8 ≥8.5; D3 9.0 ≥8.5; every D ≥8.0; mean
8.84 ≥8.5; automatic-fail triggers **zero**; every load-bearing C1-only claim
has a named binary test, pass threshold, and NO-GO/fallback.

**FINAL AUDIT: PASS (proposal only — PLAN.md unchanged).**

This pass applies to `docs/workflow-v5/PLAN.candidate.md`, not to the current
`docs/workflow-v5/PLAN.md`. The candidate is not implemented and GitHub
behavior is not yet proven; C1 and the pilot must produce the named evidence.

### 5.3 Residual UNVERIFIED claims mapped to C1 rows (pass threshold / NO-GO)

| Residual UNVERIFIED item | Test | Pass threshold | NO-GO / fallback |
|---|---|---|---|
| App/installation/token permissions exact; webhook off; key outside repo | C1-01 | Exact §5.2 permission set; both repos in installation; revoke works; no tracked key | Fix before C2; never read/print key; if permission differs stop |
| Free-org ruleset/queue fields, defaults, saved values; 15368 pinned; no bypass | C1-03 | Required controls accepted: no bypass, required `CI gate` 15368, ALLGREEN, squash, merge queue; all fields recorded | Missing control blocks C7; field difference → fix template & retest before C2 |
| `enqueuePullRequest` works with `allow_auto_merge:false`; stale expectedHeadOid rejected | C1-05 | Correct head enqueued with App token; wrong/stale head rejected; no auto-merge setting needed | If needs auto-merge/rejects, stop and record; no setting change; C5 waits |
| Org-level rulesets / required workflows availability | C1-17 (and C1-03 user gh) | Org rules read; required-workflow availability recorded | If unavailable/conflicting, protected-path + manifest control mandatory before C7 |
| Merge-group batch behavior, B, group timing, queue ceilings, 20-job cap | C1-07, C1-14 | 5 PRs land FIFO with recorded timings; cap behavior and job-start timings recorded, no failed jobs from cap | Record actual behavior; adjust B/model before C5; if wait >60s without guard, C1-19 guard mandatory |
| Baseline 20-push burst job wait | C1-14 | p95 job-start wait recorded; no job failures from cap | If >60s, keep guard ON/pacing/reduce B or Team |
| `merge_group` payload/ref/SHA and concurrent group concurrency | C1-11 | Both concurrent groups complete and report `CI gate`; scope skipped | Fix workflow concurrency and retest before C5; cannot isolate → design change |
| Ejection timeline/removal reasons; post-ejection entry state | C1-09 | Reason readable from timeline or check evidence | If not classifiable, C5 classifies from check-run conclusion/head before retry |
| Head change while queued/landing; dequeue API with App token | C1-06, C1-18 | Stale head never merges; dequeue works or queue ejects deterministically | If stale head can merge or no dequeue/eject, block C5 until guard proven |
| BEHIND/base update handling | C1-08 | Lands without manual branch update | If not automatic, coordinator updates branch via fresh epoch + re-review; never manual edits |
| Merge-proof/squash commit relationship; queue covers landed commit | C1-10 | Squash tree/parent equals tested group or merged commit itself runs `CI gate` | Keep light/full push `main` CI permanently; never drop without proof |
| Coordinator bundle-push prototype, limits, negative rejection | C1-12 | Valid bundle pushes; bad SHA/out-of-scope/non-fast-forward/oversize rejected; size/time recorded | Replace transport before C2 push design accepted |
| REST/GraphQL actual costs, authorized 304 free, batched poll cost, pacing check cost | C1-13, C1-19 | Measured cost fits 1,500 REST + 3,000 GraphQL self-cap with 60/80% thresholds; guard API cost ≤5% REST self-cap; max guard delay 120s + alert | If 304 not free/cost exceeds cap: batch more or raise cap within 5,000 before C5; if guard too costly, batch runs query or keep guard ON + reduce B |
| Gate-integrity attack behavior on same-ref workflow | C1-16 | Behavior recorded; deny-list + manifest control validated C2/C4/C5 | No C7 until protected-path + manifest tests pass |
| Pacing guard 20-push burst with guard | C1-19 | p95 job-start wait ≤60s with guard; API cost ≤5% self-cap; max delay 120s alert | Keep guard ON, batch query, reduce B; never remove hard cap |
| Paid plan prices/limits (Team/Enterprise) | Confirm at decision time (not C1) | Price/limits confirmed before purchase | Stay on Free/pace; no upgrade for API reasons |
| Board stopped/ports free; 31 local branches; no other `.pem` in Downloads | Phase 0/C4 quick check (not load-bearing) | Ports free, no stray keys, branches noted | Clean before Phase 0/C4; stop if stray key found |
| Throughput 20–45/hr, 3× 5-PC baseline, p95 gate/queue/job waits, ejection/lease rates | C1 + 2h pilot (section 11.3) | 5-PC ≥3× 1-agent baseline over 2h at same quality; pilot gates; job-start p95 ≤60s; no duplicate queue entries | Tune named knobs (B, pacing, slots) or fail pilot and repeat; do not weaken safety |
| 1% gate flake / 0.5% E2E SLO | Rolling 30-day/≥2,000-run window (not 2h pilot) | Flake numerator/denominator ≤1% (E2E ≤0.5%) over window | If exceeded, fix/quarantine with card; no SLO claim from 2h pilot |

### 5.4 Highest residual FMEA risks and open user decisions

Top residual risks after controls (from FMEA): (1) gate self-modification
(FM-03; residual controlled by deny list/manifest, proven only by
C1-16/C2/C4/C5); (2) GitHub merge-queue mechanics unverified (FM-16/FM-15;
C1-03/05/06/07/09/10/11/17/18/19); (3) coordinator host failure/restore
(FM-14; C4 drill, backup target/key decision deadlines); (4) in-flight races
and crash idempotency (FM-02/FM-05; C2/C5 tests); (5) prompt injection/fork PR
(FM-11; C4/C5 fixtures); (6) ready pool/wide cards and sweep contention
(FM-10/FM-18; C3/C6); (7) 20-job/API burst and 1% flake statistical window
(FM-13/FM-22; C1-13/14/19 + 30-day window); (8) human admin bypass
(FM-21; procedural + manifest alert).

Open user decisions with deadlines (from candidate §12):

| Decision | Default / recommendation | Owner | Deadline |
|---|---|---|---|
| Coordinator host, always-on service, TLS/VPN, LAN bind | PC1 or dedicated always-on PC; never public internet | User + assistant | Before C4 |
| Slot token storage/issuance/rotation/revocation | Outside repo (`%USERPROFILE%\.tycoon3d\slot-token` example); coordinator stores hashes only | Assistant | Before C4 |
| Backup off-host target, encryption key custody, retention, RTO | 60s `VACUUM INTO` + integrity + AES-256-GCM/age + off-host copy; 24 hourly + 7 daily; manual restore ≤30 min; key outside repo/DB | User + assistant | **Before C4 starts**; if undecided, C4 blocked (no C7) |
| Gate-maintenance approval / gate manifest | User-approved gate-maintenance PR only; gate changes never cards; local `v5 gate-approve` | User | Before C7 |
| Paid upgrade Team (~$4/user/mo; confirm at decision) | Only if job waits persist after pacing and throughput stays below target after 5-PC pilot | User | Pilot review |
| Delete personal `CrimsonOnGit/v5-spikeb` | Optional cleanup | User | Any time |

Assistant-owned recorded decisions (not user blockers): post-merge push CI
removal only after C1-10, else keep push CI; exact ruleset fields/org rulesets
in C1; scope check on merge_group PR-only base-checkout + coordinator checks.

### 5.5 Goal-fit acceptance matrix (final candidate)

| Goal | Sections serving it | Trade-off opposing it | Measurable acceptance |
|---|---|---|---|
| Conflict-free (safety first) | §5.3 ownership/leases, §5.5 locks/scope shape, §5.6 fence/outbox/TOCTOU, §5.9 gate integrity, §6 invariants | Protected gate paths add approval friction for gate changes; reviewer serialization of gate maintenance | C2/C4/C5 tests: no duplicate/overlap writer, no stale gate/head, gate manifest drift pauses enqueues; C1-04/05/06/16/18 |
| Complete automation | §5.1 sync/fencing, §5.4 roles/wake/alerts, §5.6 transitions/auto-resume/breaker, §11.3 metrics | Auto-clear/backoff waits instead of instant human action; sync block pauses enqueues | C2/C5/C6/C7: every event has state/owner; zero deadlock/starvation in simulated load; pilot zero stuck cards |
| Technically functional/sophisticated | §5.2 auth, §5.6/§6 contract, §8 CI/ruleset, §5.7 API budget | More DB fields/tests; strict gate paths | C1 matrix all pass; C2 contract tests; C5 live gate proof |
| Fast while stable | §7.1 speedups, §7.2 queue, §7.4 review flow, §7.6 load/pacing, §10 C1-10 | Pacing reduces burst speed; B low initially; push CI kept if C1-10 fails | Pilot ≥3× 1-agent baseline over 2h; p95 gate ≤3 min, job-start ≤60s; no safety regression |
| Simple for user, strict for agents | §1 rules, §2 setup, §5.4 roles, §5.9 gate PR, §12 decisions, §15 handoff | Explicit gate-maintenance/backup decisions; read-only subagent rule | Owners/deadlines recorded; config-only PC/role growth (C6); user never needs to merge card code |
| Evidence/rigor | §10 C1 matrix, §11.3, this AUDIT claim register/FMEA | More C1 rows and tests before C2/C7 | Every C1 row binary pass/NO-GO; no unproven load-bearing platform claim |

### 5.6 Required approval instruction

Candidate path: `docs/workflow-v5/PLAN.candidate.md`.
Candidate SHA-256:
`06974a25400910acef25b6c69820a7139b0dfadf2a6c6b87d8e1c71455934425`.
`docs/workflow-v5/PLAN.md` SHA-256 before and after audit:
`80cba33a00cd8f8bcbad7cd34461d79730e995b9edfc11910f3378d04b64ac5c`
(unchanged; note the on-disk baseline differs from the stale chat attachment
`e5218e00…` as recorded in STEP 0).

**"Approve all, approve selected change IDs, or decline. PLAN.md has not been changed. On your approval I will apply only the approved changes to PLAN.md in a later turn, then verify."**

**"This proposed revision passes the assurance audit; the plan is not proven until C1 and the pilot produce the named evidence."**

No code changes, no GitHub writes, no Phase 0/C1 implementation, no edits to
`docs/backlog/**` or `.agents/board/state.json`, no private key read/printed.
This turn ends with a request for the user's approval decision; nothing is
applied until the user approves.

### Evidence URLs used (PLATFORM FACTs)

- Merge queue how-to / auto-merge behavior: https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request-with-a-merge-queue ; https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/automatically-merging-a-pull-request
- GraphQL enqueue/dequeue/mergeQueueEntry: https://docs.github.com/en/graphql/reference/pulls
- Ruleset REST fields: https://docs.github.com/en/rest/repos/rules
- Required checks on merge_group / events: https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks ; https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows
- pull_request workflow source/security: https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target
- Ruleset available rules (required workflows Enterprise Cloud): https://docs.github.com/en/enterprise-cloud@latest/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets
- App permissions/token lifetime/rate limits: https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app ; https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation ; https://docs.github.com/en/apps/developers/apps/building-github-apps/rate-limits-for-github-apps
- REST conditional 304 and secondary limits: https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api ; https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
- GraphQL limits: https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api
- Actions limits/billing: https://docs.github.com/en/actions/reference/limits ; https://docs.github.com/en/actions/concepts/billing-and-usage
