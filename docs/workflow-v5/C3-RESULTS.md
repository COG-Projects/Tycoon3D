# Workflow v5 — C3 results (card import, lock, authoring, scope helper, conflict report)

Date: 2026-12-21. Scope: `packages/coordinator/{cards,conflicts,ci-scope}.ts`,
`scripts/ci-scope-v5.ts`, coordinator CLI
`cards` commands, `docs/workflow-v5/{cards.lock.json,import-baseline.json,CARDS.md}`,
and tests under `tests/coordinator/**`. Tooling PR under v4 protection. Live
`Tycoon3D` protection, rulesets, `allow_auto_merge`, and the merge queue were
not changed. `v5-spike` was not touched. `scripts/github-protect.ts` was not
run. No card file in `docs/backlog/**` was changed.

**Result: PASS.** All C3 slice exit tests pass. 82 coordinator tests in 13
files pass (62 from C2 plus 20 new), 45 focused v4 tests pass, and
`bun run cutover:check` is 10/10. Card contract: `docs/workflow-v5/CARDS.md`.

## Artifacts

| Item | Value |
|---|---|
| Card module | `packages/coordinator/cards.ts` — parser/renderer, lock build/verify, freeze rules, authoring rules, import |
| Report module | `packages/coordinator/conflicts.ts` — conflict report, v5 hot files/areas, max independent ready |
| Scope helper | `packages/coordinator/ci-scope.ts` — pure `evaluateV5Scope` |
| Scope CLI | `scripts/ci-scope-v5.ts` — run directly as `bun scripts/ci-scope-v5.ts`; reads PR env and `origin/<base>` only |
| Golden lock | `docs/workflow-v5/cards.lock.json` — 408 entries (sha256 + scope_digest) |
| Baseline snapshot | `docs/workflow-v5/import-baseline.json` — 408 card statuses (id → status only) from v4 state at C3 |
| Contract | `docs/workflow-v5/CARDS.md` |
| Tests | `tests/coordinator/cards.test.ts` (8), `conflicts.test.ts` (3), `ci-scope-v5.test.ts` (8), `cli.test.ts` (+1) |
| C3 PR | Tooling PR `Workflow: tooling` on `workflow/c3-cards` (this doc, CARDS.md, modules, lock, baseline, tests, PLAN update) |

## Exit-test matrix (PLAN.md section 10, slice C3)

| # | Exit test | Result | Tests / evidence |
|---|---|---|---|
| 1 | All 408 cards load and regenerate with zero unapproved diffs | PASS | `cards > all 408 cards load and render byte for byte from the parser (golden round-trip)`; `cards > cards.lock.json is the golden file: 408 cards regenerate it with zero diffs`; `cards > import matches the v4 baseline: zero unapproved diffs...`; `cli > cards verify and report use the golden lock and baseline...` (408 cards, `lock_matches: true`, lock diffs `[]`) |
| 2 | v4 validations pass | PASS | `cards > import matches the v4 baseline...` runs v4 `loadCards` + `validateCardsOnly` over 408 cards: zero errors; focused v4 tests `policy`, `ci-scope`, `card-readiness`, `v4-cutover-check`: 45 pass; `cutover:check` 10/10 (cards-verify: 408 cards) |
| 3 | Wide cards and forbidden globs are reported (not auto-changed) | PASS | `cards > authoring rules report wide cards, forbidden globs, and protected scopes without changing files` (wide list 7, glob cards 11, protected 5; all card hashes still equal the lock); `conflicts > wide cards, forbidden globs, and protected scopes are reported, not rewritten`; `cli > cards verify ...` (`--strict` exits 1, open issues 67) |
| 4 | 39 open, 36 integration, 189 overlapping open pairs, 120 overlapping ready-ready pairs reproduce | PASS | `conflicts > baseline counts reproduce: 39 open, 36 integration, 189 open pairs, 120 ready-ready pairs, 14 max independent ready` (exact `counts` object also checks 369 accepted, 33 ready, 6 blocked, 33 claimable now); `cli > cards report` |
| 5 | Duplicate-fold and case-collision tests pass | PASS | `cards > authoring rules: explicit files, new-dir globs, test globs, sweep cap, protected paths, fold and case rules` (`DUPLICATE_FOLD`, `CASE_COLLISION`, 20/21-file sweep cap, `duplicateCasePaths`); `cards > scope digest is order- and case-insensitive, and overlap is case-folded`; `ci-scope-v5 > case collisions, case-only renames, duplicate folds, and duplicate-case tracked files are rejected` |

Additional C3 coverage beyond the five exit rows:

- Freeze rules: `cards > freeze rules: active cards are frozen, accepted cards are immutable...` covers all six active statuses (`CARD_FROZEN`), accepted modified/removed (`ACCEPTED_IMMUTABLE`), added cards and ready/blocked changes allowed, `canReopenCard('accepted') === false`.
- Lock update flow: `cards > lock update flow on a temp backlog...` (ready card diff allowed, active card frozen, accepted card immutable, added card not frozen) and `cli > cards verify and report ... lock --write refuses frozen changes` (refusal leaves the lock file byte-identical).
- CI scope helper v5: `ci-scope-v5.test.ts` covers card PR pass, folded scope and warnings, out-of-scope, protected paths and protected card scopes, branch rules, missing card, markers (missing/ambiguous/invalid), empty diff, tooling PR rules, gate-maintenance rules (`auto_enqueue: false`), case collisions,   `scopeV5FromEnv` loading from `origin/<base>` through a git runner (fail-closed on diff error and missing env), and the CLI entrypoint (plus `package.json` left on v4: no v5 package script).
- Conflict report: exact hot-path evidence (`src/main.ts` 11 open / 10 ready; `src/sim/fleet/liveTick.ts` 10 open / 8 ready), 14-card max independent set verified pairwise disjoint and maximal (every other ready card conflicts with a member), refreshed hot files/areas, active hot locks, open issue counts (67; all cards: TEST_GLOB 35, GLOB_ON_EXISTING_DIR 52, NEEDS_SWEEP 15, GATE_PATH_PROTECTED 94).

## Commands run

- `bun test tests/coordinator/cards.test.ts tests/coordinator/conflicts.test.ts tests/coordinator/ci-scope-v5.test.ts tests/coordinator/cli.test.ts` → 22 pass, 0 fail.
- `bun test tests/coordinator/` → 82 pass, 0 fail, 13 files.
- `bun test tests/scripts/policy.test.ts tests/scripts/ci-scope.test.ts tests/scripts/card-readiness.test.ts tests/scripts/v4-cutover-check.test.ts` → 45 pass, 0 fail.
- `bun run cutover:check` → 10 of 10 checks OK.
- `bun packages/coordinator/cli.ts cards lock --dir docs/backlog --lock docs/workflow-v5/cards.lock.json --state .agents/board/state.json --write` → 408 cards, lock written.
- `bun packages/coordinator/cli.ts cards verify ... --state docs/workflow-v5/import-baseline.json --git-dir .` → ok true, lock matches, 0 diffs.
- `bun packages/coordinator/cli.ts cards report ...` → counts 39 / 36 / 189 / 120 / 14.
- Full `bun run check` and `E2E smoke` run in CI on the C3 PR (see PLAN handoff log).

## Deviations and notes (implementation choices, not gaps)

1. `packages/board/policy.ts` is not changed. Live v4 reads it at runtime, so
   the v5 hot-file/area additions live in `packages/coordinator/conflicts.ts`
   (`V5_HOT_FILES`, `V5_HOT_AREAS`). Policy unification (`REQUIRED_CHECKS` →
   `CI gate`, retiring `SNAPSHOT_BRANCH`) stays C5/C7.
2. The v5 scope helper is a new file `scripts/ci-scope-v5.ts` run directly
   (`bun scripts/ci-scope-v5.ts`). `package.json` is a protected gate path in
   the v5 contract, so C3 does not add a package script (the helper itself
   rejects `package.json` changes from tooling PRs). v4 `scripts/ci-scope.ts`,
   `ci:scope`, `package.json` and `.github/workflows/ci.yml` are unchanged.
   C5 wires the v5 helper from a base checkout with a PR-only scope step
   through a gate-maintenance PR and adds `scripts/ci-scope-v5.ts` to the
   protected gate path list before that wiring.
3. Test reproducibility without the untracked runtime `.agents/board/state.json`:
   `docs/workflow-v5/import-baseline.json` pins the v4 statuses (id → status
   only). `statusesFromBoardState` accepts both the baseline shape and a v4
   state object. At C7 the import uses the live v4 state.
4. `cards.lock.json` stores `sha256` (file bytes) and `scope_digest` (folded,
   sorted scope patterns); there is no `file` field (the file is `<ID>.md`).
5. Freeze rules return violations and never write: accepted modified/removed
   → `ACCEPTED_IMMUTABLE`; active → `CARD_FROZEN`; ready/blocked changes and
   added cards are allowed only through an explicit lock regeneration.
   `cards lock --write` exits 1 and leaves the old lock untouched on any
   frozen violation or definition error.
6. Renderer field order: `id, title, stage, lane, size, planned?, deps,
   write_paths, acceptance, integration?, seed?, sweep?`. Five v4 cards have
   no `planned:` line and it stays absent; `sweep: true` is new and unused by
   existing cards.
7. Coverage uses strict v5 folded matching: literal paths match exactly,
   globs use `globToRegExp`. Only accepted legacy card AUD-041 uses a
   directory-style literal (`public/audio`); no open card does, so the
   baseline counts are unaffected.
8. In `evaluateV5Scope`, card scope-shape issues other than protected/invalid/
   duplicate-fold/forbidden are `warnings` (test globs, globs on existing
   dirs, wide without sweep) so legacy open cards pass scope checks until
   split. Changed-file case collisions, duplicate folds, and duplicate-case
   tracked files are hard errors. Tooling PRs reject protected gate paths and
   require a gate-maintenance PR (`Gate-Change: <reason>`); gate-maintenance
   PRs change only protected gate paths and are never auto-enqueued
   (`auto_enqueue: false`).
9. Expected open-card report counts: 7 wide, 11 with forbidden globs, 5 with
   protected gate paths (QA-054, QA-055, QA-056, QA-057, UI-048), 67 open
   authoring issues total; `cards verify --strict` therefore exits 1 until
   taskmasters split/fix those cards. Default `cards verify` exits 0 because
   the lock matches and nothing is frozen.

## What C3 did not check (kept for C4–C7)

- CI wiring of `scripts/ci-scope-v5.ts` from a clean base checkout, PR-only scope step,
  and adding the v5 helper/protected paths to the workflow (C5).
- Card sync PR generation, sync window, and card definition import into the
  coordinator SQLite DB (C4 host, C5 sync, C7 import).
- Splitting the seven wide open cards and fixing the glob/protected scopes
  (taskmaster work; C3 reports only).
- DB-backed runtime metrics (`claim_attempts_per_success`, `SCOPE_CONFLICT`
  rate, claim wait p50/p95, lock busy time) in `status`/`v5 doctor`; C3
  covers the static report (`claimable_now`, `max_independent_ready`,
  `top_conflicts`, active hot locks).
- Real GitHub PRs for card/tooling/gate-maintenance kinds (scope helper is
  tested as a pure function plus a fake git runner and CLI fail-closed check).
- Full `bun run check` and `E2E smoke` on the C3 PR itself (run in CI; see
  handoff log).
