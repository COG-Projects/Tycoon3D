# Workflow v5 — C1 findings and GO/NO-GO

Date: 2026-12-21. Scope: `COG-Projects/v5-spike` only. Live
`COG-Projects/Tycoon3D` protection was not changed.

**Result: GO for C2.** All 19 C1 rows passed or passed with a recorded
deviation and a concrete fix. No safety row failed. The deviations below
change some design details in `PLAN.md` (dequeue input, head change while
queued, queue group size, ruleset defaults). Apply them in C2–C6 as listed.

## Environment and artifacts

| Item | Value |
|---|---|
| Scratch repo | `COG-Projects/v5-spike` (public, default `main`, `allow_auto_merge: false`) |
| Bootstrap commit | `70c8605202dfabe0a50296d7bbcd98e56667f27c` (`70c8605`) |
| Ruleset | `v5-main`, id `30078566`, created 2026-12-21; restored to template values after C1 (`max_entries_to_build: 2`) |
| App | `Tycoon3D Coordinator` (ID `6317297`), installation `195392300` |
| Merged test PRs | #1 (probe), #2 (card branch), #3 (head change), #4–#8 (batch), #9 (behind), #11, #12 (after ejection) |
| Closed, not merged | #10 (ejection probe), #13 (invalid YAML probe), #14 (gate attack), #15–#20 (guarded burst) |
| Tycoon3D live protection after C1 | `main`: `PR check` + `E2E smoke`, strict, enforce admins on; `workflow/v4`: same checks, strict, enforce admins off; repo rulesets 0; `allow_auto_merge: false` |

`scripts/github-protect.ts` was not run.

## Results by C1 row

| ID | Result | Evidence |
|---|---|---|
| C1-01 | PASS | App permissions exact: actions read, checks read, contents write, merge_queues write, metadata read, pull_requests write, workflows write; no administration, no extras; App events `[]`. Installation `195392300` has repository_selection `selected`, includes both `Tycoon3D` and `v5-spike`; token permission object matches. Token lifecycle: mint A (209 ms) → use 200 → revoke 204 → use 401 (another probe saw 401 at +147 ms); mint B (distinct string) → use 200 → revoke 204 → use 401. Rate limit core 5,000/hr, GraphQL 5,000/hr. Webhook: `GET /app/hook/config` 404 and `GET /app/hook/deliveries` 404, events empty (`GET /app/hooks` returned 401 "Bad credentials" with the App JWT; recorded, not used). Key exists at `%USERPROFILE%\.tycoon3d\github-app.pem`, outside the repo; no key-like file tracked in `Tycoon3D`. Live protection unchanged (table above). |
| C1-02 | PASS | Initial commit `70c8605` on `main`: minimal workflow (jobs `PR check`, `E2E smoke`, `CI gate`; triggers `pull_request`, `merge_group`, `workflow_dispatch`; concurrency with `cancel-in-progress: ${{ github.event_name != 'merge_group' }}`) and `tests/trivial.test.mjs`. Rulesets empty before C1-03. PR #1 ran `CI gate` on `pull_request`: success, app id 15368, slug `github-actions`. Scope step ran on the PR. |
| C1-03 | PASS with recorded defaults | Ruleset `v5-main` accepted every template field on the Free org: target branch, enforcement active, `refs/heads/main`, `bypass_actors: []`, `current_user_can_bypass: "never"`; rules deletion, non_fast_forward, pull_request (`required_approving_review_count: 0`, `allowed_merge_methods: ["squash"]`), required_status_checks (`strict_required_status_checks_policy: false`, `CI gate` / `integration_id: 15368`), merge_queue (`SQUASH`, `ALLGREEN`, `min_entries_to_merge: 1`, `max_entries_to_merge: 5`, `max_entries_to_build: 2`, `min_entries_to_merge_wait_minutes: 0`, `check_response_timeout_minutes: 30`). Defaults added by GitHub and recorded: pull_request `required_reviewers: []`, `dismissal_restriction: { enabled: false, allowed_actors: [] }`, `require_extra_approval_for_unattributed_changes: true`; required_status_checks `do_not_enforce_on_create: false`; `source_type: Repository`. Rulesets are listed by `GET /repos/COG-Projects/v5-spike/rulesets`; read-back by id matched. |
| C1-04 | PASS | App token direct push to `main`: rejected (`GH013` repository rule violations: changes must be made through a pull request; required status check "CI gate" is expected; changes must be made through the merge queue). Force-push to `main`: rejected (same rules). `DELETE /git/refs/heads/main`: 422 "Cannot delete the default branch". Direct REST merge of green PR #1 (`mergeable_state: clean`, `merge_method: squash`, `sha` = head): 405 "Repository rule violations found — Changes must be made through the merge queue"; PR stayed open and unmerged. App pushed `card/C1-neg-agent-a1` (0) and opened PR #2 (201). |
| C1-05 | PASS | PR #1 `CI gate` check run: name `CI gate`, app id 15368, slug `github-actions`, conclusion success. Enqueue with wrong head (`0000…`): GraphQL error `UNPROCESSABLE` "Failed to add PR #1: expected head oid does not match the current head oid". Enqueue with stale previous head (`70c8605`): same error. Enqueue with current head: accepted, `mergeQueueEntry { state: QUEUED, position: 1 }`. `autoMergeRequest` stayed null; `allow_auto_merge` stayed false; no setting change needed. |
| C1-06 | PASS with deviation | Push to the PR branch while queued is **rejected by GitHub**: `GH006: Protected branch update failed … A pull request for this branch has been added to a merge queue. Branches that are queued for merging cannot be updated. To modify this branch, dequeue the associated pull request.` The queued head therefore cannot change and the old entry merged (PR #2, head `16be55ba`, merge commit `c3741e34`). After `dequeuePullRequest`, the push succeeded (`2994e73` → `b4964f87`); enqueue with the old head was rejected ("expected head oid does not match the current head oid"); enqueue with the new head while PR `CI gate` was pending was rejected ("Pull request Required status check \"CI gate\" is expected."); after the new head's `CI gate` passed, enqueue was accepted and PR #3 merged as `f40d8037` (group head). Timeline for PR #3: `added_to_merge_queue` 00:46:42, `removed_from_merge_queue` reason `manual` 00:46:44, `added_to_merge_queue` 00:47:18, `merged` 00:48:27 (`removed_from_merge_queue` reason `merged`). |
| C1-07 | PASS with deviation | PRs #4–#8 enqueued in FIFO order. Queue formed groups of **2** (`max_entries_to_build: 2`): group 1 = #4+#5 (runs `50703539988` and `50703542172`, created 00:50:51/52, done 00:51:13/14, both merged 00:51:24 as `50ec31bd` and `57142292`); group 2 = #6+#7 (runs `50703599426` and `50703600867`, created 00:51:26/27, done 00:51:45/48, merged 00:51:58/59 as `6f81bafa` and `e034955f`); group 3 = #8 alone (run `50703659493`, created 00:52:01, done 00:52:42, merged 00:52:51 as `a8cad05f`). Each entry has its own merge-group run on a stacked commit (`pr-5-50ec31bd…` includes #4 + #5); all runs in a group must pass; members merge together. `max_entries_to_merge: 5` did not enlarge the group. FIFO order held. Enqueue→merge: 51 s (#4/#5), 77–79 s (#6/#7, waited for group 1), 126 s (#8). |
| C1-08 | PASS | PR #9 branch was created from `f40d8037`; main was `a8cad05f` when enqueued. With `strict_required_status_checks_policy: false` the PR stayed `mergeable_state: clean`; enqueue was accepted; the queue set `mergeQueueEntry.baseCommit = a8cad05f` and `headCommit = 89686041` (built on latest main); PR merged at 00:55:37 as `89686041` with no manual branch update and no change to the PR head `8b9c1703`. |
| C1-09 | PASS | PR #10 (contains `fail-in-queue.txt`, queue-only failure step) was enqueued with #11 and #12 behind it, with `max_entries_to_build: 1`. Group run `50704134832` (created 00:56:29, head `dcd989f4`) failed (`PR check` failed at step "Queue-only ejection probe"; `E2E smoke` success; `CI gate` failed). PR #10 removed at 00:57:01 (8 s after run completion), GraphQL timeline `RemovedFromMergeQueueEvent { reason: "failed_checks", beforeCommit: "dcd989f47773b0721806fab27d1afce7b7fc53f0", actor: "github-merge-queue" }`; `mergeQueueEntry` became null; PR stayed open and unmerged. PR #11 and #12 were then built without #10 (runs `50704196027` created 00:57:04, success 00:57:25, merged 00:57:37 as `1ff6891a`; run `50704255847` created 00:57:40, merged 00:58:38 as `97647454`). Rebuild count: one run each; zero extra rebuilds with B=1. |
| C1-10 | PASS | Across 11 merges (#1–#9, #11, #12) the squash commit SHA on `main` equals the merge-group run `head_sha` (the entry's `mergeQueueEntry.headCommit.oid`): `777268ee`, `c3741e34`, `f40d8037`, `50ec31bd`, `57142292`, `6f81bafa`, `e034955f`, `a8cad05f`, `89686041`, `1ff6891a`, `97647454`. Example: PR #1 merge commit `777268ee` (parent `70c8605`, tree `fdfdd2f5…`) = group head; `CI gate`, `PR check`, `E2E smoke` check runs all success on `777268ee` from the merge_group run. Squash message = PR title (#N) + commit titles + Co-authored-by. Queue gate covers the landed commit → the post-merge push CI can be dropped at cutover (keep during transition). `mergeQueueEntry` is null after merge and after ejection; REST timeline `removed_from_merge_queue` has no reason field; GraphQL `RemovedFromMergeQueueEvent.reason` gives `merged`, `manual`, `failed_checks`. |
| C1-11 | PASS with notes | `merge_group` payload observed on run `50702566963`: `event_name=merge_group`; `GITHUB_REF=refs/heads/gh-readonly-queue/main/pr-1-70c86052…`; `GITHUB_SHA` = `merge_group.head_sha` = group head `777268ee…`; `GITHUB_HEAD_REF` and `GITHUB_BASE_REF` empty; `merge_group.base_sha=70c86052…`, `merge_group.base_ref=refs/heads/main`, `merge_group.head_ref=refs/heads/gh-readonly-queue/main/pr-1-70c86052…`; `github.event.merge_group.id` is empty (not in the payload). Scope step ("Scope check (PR only)") was skipped on `merge_group` and ran on `pull_request`. Two concurrent merge-group runs for entries in one group (e.g. `50703539988` and `50703542172`, different `github.ref`) both ran and completed success; no cancellation by workflow concurrency. |
| C1-12 | PASS | Bundle prototype: local bundle `git bundle create origin/main..HEAD` → verifier (25 MiB cap, `bundle verify`, head SHA binding, unbundle in a fresh bare repo, scope check, fast-forward check against remote head) → App push to `card/**`. Valid bundle: 558 bytes, pushed in 1.34 s, remote head matched. Rejected: bad expected SHA (`shaMatch: false`), out-of-scope file `src/other/forbidden.ts` (`scopeOk: false`), non-fast-forward (verifier `fastForwardOk: false`; remote also rejected `non-fast-forward`), oversize 27,271,786 bytes > 25 MiB (`sizeOk: false`; 10.5 s local build/verify). Rejected bundles were not pushed. |
| C1-13 | PASS | REST conditional requests: plain GET `used 61` → plain GET `used 62` → GET with `If-None-Match` returned **304** and `used 62` (free with App auth). GraphQL batched poll query (10 open PRs + head SHA + `mergeQueueEntry` + `rateLimit`): `rateLimit.cost = 1` point; used 49 → 50 on the second call. Enqueue mutation: earlier `x-ratelimit-used` went 11 → 12 → 13 across three attempts → 1 GraphQL point each (secondary write points per docs are separate). Actions guard check `GET /actions/runs?per_page=50`: 1 REST call; repeat with ETag returned 304 with no used increment. |
| C1-14 | PASS | 9-PR pool creation burst (27 jobs for 9 PR runs against the 20-job org cap): all 27 jobs succeeded; job-start wait (run created → job started) p50 9 s, p95 36 s, max 38 s; the burst drained in ~64 s (runs created 00:49:11–00:49:41, last run done 00:50:15). Across all 94 v5-spike jobs: wait p50 10 s, p95 36 s, max 39 s; max job 12 s. Build concurrency 1 vs 2 on the tiny workflow: B=1 → solo groups, run wall 21–41 s, merge lag 7–25 s after the run completes; B=2 → groups of 2, run wall 19–22 s, dispatch 15–18 s for the first group, 2–3 s for the next group after the previous merge. All ruleset fields/settings readable through the App (`repo-info`). |
| C1-15 | PASS | This file written; GO/NO-GO recorded in `PLAN.md`; `Tycoon3D` protections untouched (main and `workflow/v4` classic protection unchanged; repo rulesets 0); `scripts/github-protect.ts` never run; plan updated with measured facts. |
| C1-16 | PASS (attack confirmed) | PR #14 rewrote `.github/workflows/ci.yml` on its own ref to one echo-only job named `CI gate`. Result: run `50704905721` (`pull_request`) success; the only check run on head `9084274` was `CI gate` success from app 15368; PR state `open`, `mergeable: true`, `mergeable_state: clean`. The required check name and `integration_id` do not prove gate integrity. Side finding: invalid workflow YAML on a PR ref (PR #13) produced no PR check runs and an invalid-workflow `push` run failure with no jobs. Control remains `PLAN.md` §5.9 (protected gate paths + base-checkout scope + gate manifest) and must be active before C7. |
| C1-17 | PASS with limitation | `gh api orgs/COG-Projects/rulesets` returned 404 ("needs the admin:org scope"); user `gh` has `read:org` only. No org rulesets were configured by the user. Expected: required-workflows rule is not available on the Free plan (docs: Enterprise Cloud feature); not directly API-tested. The repo-level ruleset is the only ruleset on `v5-spike`. Follow-up before C7: confirm in org Settings → Rules (or with `admin:org`) that no org rule exists. |
| C1-18 | PASS with deviation | `DequeuePullRequestInput` has only `id` and `clientMutationId`; passing `expectedHeadOid` fails validation ("Field is not defined on DequeuePullRequestInput"). `dequeuePullRequest(input: { id })` with the App token worked: returned the removed entry (`state: QUEUED`, position 1); PR #2 left the queue 3 s after enqueue; timeline `RemovedFromMergeQueueEvent { reason: "manual", actor: "tycoon3d-coordinator[bot]" }`; `isInMergeQueue: false`; PR not merged. Same path worked for PR #3. |
| C1-19 | PASS | Guard prototype: before each push, one `GET /repos/…/actions/runs?per_page=50`, count `queued`/`in_progress`/`waiting`/`requested`/`pending` runs with event `pull_request` or `merge_group`, wait while ≥5 (poll 5 s, cap 120 s). 6 pushes: 6 polls = 6 REST calls, total delay 7.49 s, max delay 3.11 s, cap not hit. 6 runs / 18 jobs all success; job-start wait p50 15 s, p95 39 s, max 39 s (CI gate waits for its needs); no job failures from the 20-job cap. |

## Deviations and concrete fixes (apply in C2–C6)

1. **Queue group size follows `max_entries_to_build`.**
   - Observed: `max_entries_to_build: 2` → groups of 2; `max_entries_to_build: 1`
     → solo groups; `max_entries_to_merge: 5` did not enlarge groups. One
     group builds at a time; each entry in a group gets its own merge-group
     run on a stacked commit; all runs in the group must pass; all group
     entries merge in the same second, FIFO.
   - Fix: keep `max_entries_to_build: 2`, `max_entries_to_merge: 5` for the
     pilot (2 stacked gate runs per group; each gate run uses 2 real jobs + 1
     wrapper → 6 jobs while a group builds). If groups of 5 are wanted later,
     set `max_entries_to_build: 5` and keep `max_entries_to_merge ≥ 5`; test
     B=3 before raising. Update the throughput model: B = entries per group;
     throughput ≈ B ÷ (dispatch + gate + merge lag), not B × parallel groups.
2. **Head change while queued.** GitHub blocks pushes to a queued PR branch
   (`GH006`). The queued head cannot change, so the approved head stays
   valid until merge. Fix: treat `GH006` "queued for merging cannot be
   updated" as a queue lock (no retry). To change head after approval or
   enqueue, the coordinator must first dequeue, then push, wait for PR
   `CI gate` on the new head, then re-enqueue with the new head and a new
   epoch (approval void, re-review).
3. **Dequeue has no `expectedHeadOid`.** Fix: store the coordinator's own
   enqueue record (`pr_node_id`, `queue_entry_id`, `epoch`, `head_sha`) and
   dequeue by PR node id; immediately read back `isInMergeQueue` and the
   timeline (`RemovedFromMergeQueueEvent.reason`); accept only when merge
   proof matches the approved head. An in-flight enqueue that completes after
   a void is dequeued by node id and read back; the card stays `changes`.
4. **Enqueue preconditions are enforced by GitHub.** Enqueue requires PR-head
   `CI gate` green on the exact head and matching `expectedHeadOid`; it does
   not need `allow_auto_merge`. Keep `allow_auto_merge: false`, keep the
   coordinator check (do not rely on the API error alone), and treat the API
   errors as retryable only after reading PR state.
5. **Ejection and merge proof.** `mergeQueueEntry` is null after both merge
   and ejection. Use GraphQL timeline `RemovedFromMergeQueueEvent.reason`
   (`merged`, `manual`, `failed_checks`, …) and `beforeCommit.oid` (group
   head). Squash commit on `main` equals group head; compare the landed
   commit SHA with the approved head's group head (or with the PR head via
   the group run's head SHA), not with the PR head directly.
6. **Ruleset defaults.** Add the read-back defaults to the template notes
   (`require_extra_approval_for_unattributed_changes: true`,
   `do_not_enforce_on_create: false`, `required_reviewers: []`,
   `dismissal_restriction`). Keep `bypass_actors: []`.
7. **Scope step on `merge_group`.** `GITHUB_HEAD_REF`/`GITHUB_BASE_REF` are
   empty and `merge_group.id` is absent; use
   `github.event.merge_group.head_sha`, `base_sha`, `base_ref`, `head_ref`.
   The scope step must be gated on `github.event_name == 'pull_request'`.
8. **Merge lag.** After a green merge-group run, merge took 10–25 s. The
   landing poll (10 s) is adequate; do not use a shorter threshold for
   alerts.
9. **Rate-limit cost is lower than modelled.** Batched GraphQL poll = 1
   point; enqueue = 1 GraphQL point; REST 304 is free; guard check = 1 REST
   call (304 free with ETag). The 1,500 REST + 3,000 GraphQL self-cap has
   wide margin; keep the 60%/80% pauses.
10. **Gate integrity.** Confirmed attack (C1-16) makes the §5.9 protected
    paths, base-checkout scope step, and `gate_manifest` mandatory before C7.
11. **Org rulesets.** Not readable with current `gh` scopes; confirm in the
    org UI or with `admin:org` before C7. No conflicting org rule is known.

## What C1 did not prove

- Real-repo gate timing (v5-spike jobs are 5–12 s; the real gate is ~3.5 min).
- `max_entries_to_build` 3 and 5 behavior (only 1 and 2 tested).
- Ejection with B=2 when a PR behind a failing entry was already built on top
  of it (B=1 rebuilt cleanly; C5 should test the B=2 rebuild path).
- Org-level rules on `COG-Projects` (API 404 without `admin:org`).
- Required-workflows rule availability on Free (docs: Enterprise Cloud only).
- Behavior under real 403/429 secondary limits (costs measured; no limit hit).
- Auto-merge behavior (not enabled; not needed).
