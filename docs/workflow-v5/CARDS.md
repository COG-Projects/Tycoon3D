# Workflow v5 — cards, lock, freeze, authoring, and scope helper (C3)

Status: **C3 implemented.** Code in `packages/coordinator/{cards,conflicts,ci-scope}.ts`,
`scripts/ci-scope-v5.ts`, and CLI commands `cards lock|verify|report`. Tests
in `tests/coordinator/{cards,conflicts,ci-scope-v5}.test.ts` and `cli.test.ts`.
Live `Tycoon3D` stays on v4; v4 card files, `packages/board/**`,
`scripts/ci-scope.ts` and `.github/workflows/ci.yml` are unchanged.

## 1. Card definition file (v4-compatible bytes)

Card files live in `docs/backlog/<ID>.md` and hold the definition only; the
coordinator DB owns status, epoch and claims (CONTRACT.md section 3).

- Frontmatter is strict LF-only YAML-like text with known fields only:
  `id`, `title`, `stage`, `lane`, `size`, `planned?`, `deps` (inline list),
  `write_paths` (block list), `acceptance` (block list), `integration?`,
  `seed?`, `sweep?`.
- Canonical field order: `id, title, stage, lane, size, planned, deps,
  write_paths, acceptance, integration, seed, sweep`. Optional booleans are
  emitted only when present/true; five existing cards have no `planned:` line
  and keep it absent.
- `sweep: true` is new in v5 (wide cards above the 20-file cap need it plus
  taskmaster approval). No existing card sets it.
- Everything after the closing `---` fence is the body and is preserved byte
  for byte.
- `parseCardDefinition(text, file)` → `CardDefinition` (with `sha256` of the
  source bytes); `renderCardDefinition(card)` → original bytes.
  **Golden round-trip test: all 408 cards re-render byte for byte.**
- Unknown fields, CRLF, blank frontmatter lines, malformed lists, duplicate
  fields and missing required fields throw.

## 2. `docs/workflow-v5/cards.lock.json` (golden file)

```json
{
  "version": 1,
  "card_count": 408,
  "cards": {
    "AUD-001": { "sha256": "<file bytes>", "scope_digest": "<folded, sorted scope>" }
  }
}
```

- `buildCardsLock(cards)` + `serializeCardsLock(lock)`: keys sorted by card
  id, entry keys `sha256` then `scope_digest`, JSON 2-space indent plus a
  trailing newline. Deterministic bytes.
- `verifyCardsLock(cards, lock)` reports `added`, `removed`, `modified` diffs
  with lock/current SHA-256. `parseCardsLock` validates version, count and
  hash shapes.
- The test regenerates the lock from all 408 cards and asserts it equals the
  committed file exactly (zero diffs). Any card edit shows up as a diff until
  the lock is regenerated explicitly.

## 3. Freeze rules

| Card status | Modified / removed card file |
|---|---|
| `claimed`, `submitting`, `in_review`, `queued`, `landing`, `changes` | `CARD_FROZEN` — definition frozen while active |
| `accepted` | `ACCEPTED_IMMUTABLE` — accepted cards never reopen; new work uses a new card |
| `ready`, `blocked`, unknown | Allowed, but only through an explicit lock update (no silent drift) |
| New card id (added) | Allowed (no freeze violation) |

`freezeViolations(diffs, statuses)` returns violations; `canReopenCard(status)`
is false only for `accepted`. The CLI `cards lock --write` refuses to write
the lock while any violation exists and leaves the old lock untouched.

`docs/workflow-v5/import-baseline.json` pins the v4 board statuses at C3
(`{ version, source, counts, tasks: { "<ID>": "<status>" } }`, id → status
only, 408 entries: 369 accepted, 33 ready, 6 blocked). It exists so tests can
reproduce the baseline without the untracked runtime `.agents/board/state.json`.
At C7 the import reads the live v4 state, not this snapshot.

## 4. Authoring rules (report-only in C3)

`validateAuthoring(card, { trackedFiles })` returns `AuthoringIssue[]` and
never edits a card. Issue codes:

| Code | Rule |
|---|---|
| `INVALID_PATH` | `validateScopePattern` fails (absolute, `..`, `.git`, reserved names, trailing dot/space, bad glob) |
| `GATE_PATH_PROTECTED` | Scope is or overlaps a protected gate path (CONTRACT.md section 9) |
| `DUPLICATE_FOLD` | Scope repeats a pattern after case folding |
| `FORBIDDEN_WRITE_PREFIX` | Scope covers `docs/backlog`, `.agents/board`, or `src/generated` |
| `EXPLICIT_FILES_REQUIRED` | Non-integration card uses a glob |
| `TEST_GLOB` | Any glob under `tests/**` (name test files explicitly) |
| `GLOB_ON_EXISTING_DIR` | Integration glob whose directory already has tracked files; globs only for new empty directories |
| `NEEDS_SWEEP` | More than 20 covered tracked files without `sweep: true` (reports `covered_files`) |
| `CASE_COLLISION` | Literal scope pattern differs only by case from an existing tracked path |

Coverage counts folded tracked files matched by the scope (literal paths
match exactly, globs via folded `globToRegExp`). `coveredFiles(card,
trackedFiles)` exposes the covered set. `duplicateCasePaths(files)` reports
tracked files that fold to the same path.

Baseline report (open cards = status not `accepted`, 39 cards):

- Wide open cards (7): FLT-043 411, FND-055 113, UI-047 83, QA-057 40,
  FLT-042 34, AUD-045 31, FLT-044 31.
- Open cards with forbidden globs (11): AUD-045, FLT-042, FLT-043, FLT-044,
  FND-055, QA-054, QA-055, QA-056, QA-057, RIV-017, UI-047.
- Open cards with protected gate paths (5): QA-054 (`playwright.config.ts`),
  QA-055 and QA-057 (`tests/architecture/**`), QA-056 (`package.json`),
  UI-048 (`tests/scripts/board-page.test.ts`).
- All 408 cards: TEST_GLOB 35, GLOB_ON_EXISTING_DIR 52, NEEDS_SWEEP 15,
  GATE_PATH_PROTECTED 94 (golden counts from the locked card files).

Nothing is auto-changed: card file hashes still equal the golden lock after
the report runs. Splitting wide cards is taskmaster work before the pilot.

## 5. Conflict report (`buildConflictReport`)

Read-only report for the coordinator `status`/`v5 doctor` and pre-pilot work
(PLAN 5.5, 7.5):

- `counts`: accepted, ready, blocked, claimed, in_review, open, integration_open,
  overlapping_open_pairs, overlapping_ready_ready_pairs, claimable_now,
  max_independent_ready.
- `max_independent_ready_cards`: exact maximum set of ready cards with pairwise
  disjoint scopes (branch and bound; 14 in the baseline).
- `top_conflicts`: tracked files ranked by how many open and ready cards cover
  them (`open_cards`, `ready_cards`). Baseline top: `src/main.ts` (11 open,
  10 ready), `src/sim/fleet/liveTick.ts` (10 open, 8 ready), then
  `src/sim/core/tick.ts`, `index.html`, `src/sim/fleet/stateMachine.ts`.
- `hot`: `V5_HOT_FILES` and `V5_HOT_AREAS` for routing only (locks stay per
  path). Hot files = v4 shared files, v4 integration-queue files, and the
  PLAN 5.5 additions (`src/sim/fleet/liveTick.ts`, `src/sim/core/tick.ts`,
  `src/sim/fleet/stateMachine.ts`, `src/sim/fleet/autoReplace.ts`,
  `src/ui/panels/hudShell.ts`). Hot areas = `src/contracts/**`, `src/app/**`,
  `src/ui/panels/**`, `src/sim/core/**`, `src/sim/fleet/**`.
  `active_hot_locks` lists claimed/in-review cards touching a hot path.
- `wide_open`, `forbidden_globs_open`, `protected_scope_open`,
  `authoring_issues_open`, `authoring_issue_counts_all`.
- `integration_open` uses `isIntegrationV5` (explicit `integration: true` or a
  scope touching a hot file/area). The new hot areas add no open card that was
  not already integration, so the planned numbers reproduce: 39 open, 36
  integration, 189 overlapping open pairs, 120 overlapping ready-ready pairs,
  33 claimable now, 14 max independent ready.

## 6. CI scope helper v5

Pure logic in `packages/coordinator/ci-scope.ts` (`evaluateV5Scope`), CLI in
`scripts/ci-scope-v5.ts` (run directly with `bun scripts/ci-scope-v5.ts`; no
package script, because `package.json` is a protected gate path). Reads
`PR_BODY`, `PR_HEAD_REF`, `PR_BASE_REF`; loads diff (`origin/<base>...HEAD`),
tracked files (`git ls-tree`), `TOOLING_PATHS` and the card definition from
`origin/<base>` only (never the PR head). The v4 `ci:scope` step and workflow
are unchanged; C5 wires this helper from a base checkout, PR-only, through a
user-approved gate-maintenance PR. `scripts/ci-scope-v5.ts` is already on the
v5 protected gate path deny list (C5 part 1), so tooling PRs cannot change it
and gate-maintenance PRs can.

PR kinds (markers in the body, one kind only):

| Marker | Kind | Rules | `auto_enqueue` |
|---|---|---|---|
| `Card: <ID> — <title>` | `card` | Branch `card/<ID>-<slot>` (optional `-q<epoch>` suffix); ID matches `Card:`; card definition present on `origin/<base>`; card scope has no protected/invalid/duplicate-fold patterns; every changed file is case-folded covered by the scope and is not a protected gate path | true |
| `Workflow: tooling` | `tooling` | Every changed file is in base `TOOLING_PATHS`, never `src/**`, never a protected gate path | false |
| `Gate-Change: <reason>` | `gate-maintenance` | Non-empty reason; changes only protected gate paths; never `src/**`, never card or tooling code; never combines with a Card or Workflow marker | false |

Error codes: `MISSING_MARKER`, `AMBIGUOUS_MARKER`, `INVALID_MARKER`,
`GATE_REASON_REQUIRED`, `INVALID_REF`, `EMPTY_DIFF`, `INVALID_PATH`,
`DUPLICATE_FOLD`, `CASE_COLLISION`, `DUPLICATE_CASE_TRACKED`, `BRANCH_INVALID`,
`BRANCH_MISMATCH`, `CARD_MISSING`, `CARD_INVALID`, `OUT_OF_SCOPE`,
`GATE_PATH_PROTECTED`, `INVALID_SCOPE`, `SCOPE_DUPLICATE_FOLD`,
`FORBIDDEN_PATH`, `TOOLING_SRC`, `OUTSIDE_TOOLING`, `POLICY_MISSING`,
`GATE_PR_SRC`, `GATE_PR_SCOPE`, `DIFF_FAILED`, `TREE_FAILED`.

Scope-shape issues on a card (test globs, globs on existing dirs, wide cards
without sweep) are returned as `warnings` so open cards with legacy globs can
still pass scope checks until they are split. Case rules are hard errors:
a changed file that case-folds equal to a different tracked path (case-only
rename or new colliding path), two changed files folding equal, or any
duplicate-case tracked files on the base ref.

## 7. Admin CLI additions

| Command | Behaviour |
|---|---|
| `cards lock --dir <backlog> --lock <file> [--state <state.json>] [--git-dir <dir>] [--write]` | Builds the lock; compares with the old lock; applies freeze rules (exit 1 on frozen or definition errors, lock untouched); `--write` writes the new golden lock |
| `cards verify --dir <backlog> --lock <file> [--state <state.json>] [--git-dir <dir>] [--strict]` | Checks lock diffs, freeze, definition errors, duplicate-case tracked files, authoring report (wide/forbidden/protected/open issues). Exit 1 on lock drift, frozen violations, definition errors or duplicate-case; `--strict` also fails on any open authoring issue |
| `cards report --dir <backlog> --state <state.json> [--git-dir <dir>] [--out <file>]` | Prints (or writes) the conflict report JSON |
| `import --db <path> --dir <backlog> --state <state.json> [--lock <lock>] [--git-dir <dir>] [--dry-run] [--allow-lock-drift]` | C7: imports the cards and v4 statuses into an empty coordinator DB (see section 8); `--state` is required |

`--state` accepts a v4 board state (`{tasks:{id:{status}}}`) or the baseline
snapshot (`{tasks:{id:"status"}}`).

## 8. Import into the coordinator DB and pool lock rebuild (C7)

- `packages/coordinator/import.ts` (`planCardImport`, `importCardsIntoDb`) and
  CLI `import --db <path> --dir docs/backlog --state <state.json>` read the
  card files with C3 `importCards` and the drained v4 statuses. `--state` is
  required so a missing flag can never import every card as `ready`. Lock
  drift (the card files do not match `cards.lock.json`) refuses the import
  unless `--allow-lock-drift` is given.
- Status mapping: `accepted` → accepted, `ready` → ready, `blocked` → blocked,
  missing status → ready. Any other status (`in_progress`, `in_review`, ...)
  refuses the whole import with a message to drain v4 first.
- Open cards (`ready`/`blocked`) are checked with `validateAuthoring` against
  the tracked files; open cards with any of `GATE_PATH_PROTECTED`,
  `INVALID_PATH`, `DUPLICATE_FOLD`, `FORBIDDEN_WRITE_PREFIX`, `CASE_COLLISION`
  or `NEEDS_SWEEP` are imported as `blocked` with `redefinition_required = 1`
  and listed in `forced_blocked`. Accepted cards are imported as-is
  (`accepted` is final and holds no locks).
- The import needs an empty coordinator DB (`cards` table empty), writes
  `cards`, `card_scopes` (folded keys) and audit rows in one transaction, and
  accepts `--dry-run` to print the same summary from an in-memory DB without
  creating or writing a database file.
- Baseline `import-baseline.json` (369 accepted, 33 ready, 6 blocked) is only
  a test snapshot; the live C7 import reads the drained v4 state.
- Reviewer pool sync (C7) rebuilds `cards.lock.json` with `buildLockText`:
  every existing non-active card row plus each approved draft, sorted keys,
  same serializer as `cards lock`; the card files and the lock file ship in
  one sync PR (`board/cards-sync`). After the sync PR merges, each draft
  becomes a `ready` card whose `hash` and `scope_digest` equal the draft file
  bytes and scope, so the next lock rebuild stays consistent. If any card row
  has no valid hash or scope digest, the sync PR carries card files only
  (`lock_updated: false`).

## 9. Notes and deviations

- v4 `packages/board/policy.ts` is unchanged (live v4 behavior). The v5 hot
  additions live in `packages/coordinator/conflicts.ts`; `REQUIRED_CHECKS` →
  `CI gate` and policy unification stay C5/C7.
- `scripts/ci-scope-v5.ts` is on the protected gate path list (C5 part 1);
  CI wiring of the scope step still waits for the user-approved
gate-maintenance PR.
- C3 does not import cards into SQLite and does not open sync PRs (C4/C5/C7).
- `integration_open` counts explicit `integration: true` or a scope touching
  `V5_HOT_FILES`/`V5_HOT_AREAS`; the v4 shared/queue lists are included in the
  hot files, so the baseline 36 reproduces.
