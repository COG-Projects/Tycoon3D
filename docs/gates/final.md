# Final Gate Report — Release Candidate Sign-off (QA-016)

Archived v3 rulebook paths live under `docs/archive/` (see `docs/archive/README.md`).

Date: 2026-12-18
Gate owner: worker-systems (Agent 2 Systems), all-hands QA lane
Automated release checks: **PASS** (`bun scripts/release-check.ts` exit 0 on `main` at `1335a66`)
Final sign-off: **WITHHELD — release candidate is not ready**

Reasons the sign-off is withheld:

1. **Five P1 live-wiring bugs are open** (QA-011 bug bash). They are logged as card requests for new integration cards. Automated tests are green because they test modules directly, not the live tick and live renderer path.
2. **Human playtests are not recorded.** Stage 1, Stage 2, Stage 3 and Stage 4 playtests in `docs/PLAYTEST.md` have no recorded results yet.
3. **The passenger-van decision is not recorded.** `docs/GAME_DESIGN.md` requires an explicit user decision at the Stage 2 gate.
4. **No reviewer audit is recorded.** The Taskmaster (`advisor`) may audit accepted cards later; this report is the worker audit, not a human review.

## Board state at this gate

- Board: ready 0 | claimed 1 (QA-016) | accepted 241 | blocked 0. On submit: 242 of 242 cards accepted.
- By stage: Stage 0 22 accepted; Stage 1 85 accepted; Stage 2 66 accepted; Stage 3 38 accepted; Stage 4 30 accepted plus QA-016.
- Every Stage 4 dependency of QA-016 is accepted: AUD-007, AUD-008, CRG-014, ECO-010, FLT-014, FND-015, QA-006, QA-007, QA-008, QA-009, QA-010, QA-011, TWN-002, TWN-008, UI-010, UI-012, UI-013, UI-014, VEH-008, VEH-012, VIS-011, VIS-014, WLD-004, WLD-010, QA-015.
- Save version: v14, with v5 to v13 migrations loading.
- Known uncommitted files outside this card at report time: another worker's `src/audio/musicFeel.ts`, `tests/audio/AUD-018.test.ts` and `sleep well.txt`. This card did not touch them.

## Automated release checks

Command: `bun scripts/release-check.ts`

Result: **PASS**, exit 0.

| Check | Result |
|---|---|
| typecheck | PASS (377 ms) |
| build | PASS (661 ms) |
| board verify | PASS (110 ms) |
| tests | **1720 pass, 0 fail, 2264237 expect() calls, 243 files** (113.9 s) |
| evidence: checklist, saves, browsers, accessibility, performance | all PASS |
| command `bun run check` | exit 0 |

Command: `bun run check` directly on the same `main`: **PASS** (1720 pass, 0 fail, 243 files, 113.9 s).

### 300 mixed-mode vehicle budget (FLT-015 amendment)

- `tests/fleet/FLT-023.test.ts` enforces the 4 ms tick p95 budget for 300 mixed vehicles (trucks, trains, planes and boats) and reports memory; it passes in the full check.
- `tests/fleet/FLT-013.test.ts`: 132 vehicles (120 trucks, 4 trains, 4 planes, 4 boats) run 10 game years; tick p95 0.4497 ms, heap peak 63.5 MB; PASS.
- `tests/fleet/QA-003.test.ts`: 150 trucks on 5 routes for 5 game years; tick p95 0.6580 ms; PASS.
- `bun scripts/benchmark.ts`: 300 trucks on 256×256: sim tick p95 **0.0604 ms** (budget ≤ 4 ms), CPU render frame p95 **0.6126 ms** (budget ≤ 16.67 ms), **12 / 180 draw calls**, **10128 / 260000 triangles**: PASS. The benchmark measures CPU scene sync with a stub GPU; live GPU frame rate is a human check.
- `bun scripts/perf.ts`: 50, 150 and 300 trucks on 128×128 pass the 4 ms budget (300 trucks p95 0.0191 ms).

## Stage gate reports

| Gate | Report | Automated | Human |
|---|---|---|---|
| Stage 0 Foundation | `docs/gates/stage-0.md` | PASS | n/a |
| Stage 1 Network MVP (QA-013) | `docs/gates/stage-1.md` | PASS (full suite green at its gate run) | PENDING |
| Stage 2 Living Network (QA-014) | `docs/gates/stage-2.md` | PASS | PENDING + passenger-van decision PENDING |
| Stage 3 Rivals and Long Game (QA-015) | `docs/gates/stage-3.md` | PASS | PENDING (2–3 hour playtest) |
| Stage 4 Release Candidate (QA-016) | this report | PASS (release-check exit 0) | PENDING (reviewer audit and playtests) |

Other QA reports:

- Browser matrix: `docs/qa/browser-matrix.md` (QA-008) — Chromium live session passes load, play, save and load; Firefox 121+ and WebKit/Safari 16.4+ covered by documented equivalents and automated smoke; known issues P2/P3 only; no P0/P1 browser issues.
- Accessibility audit: `docs/qa/accessibility.md` (QA-009) — keyboard menus, panels, dialogs, focus order, labels and reduced motion pass; 3 P2 and 2 P3 findings with fixes; no P0/P1 accessibility issues.
- Bug bash: `docs/qa/bug-bash.md` (QA-011) — 0 P0, 5 P1 open, 4 P2, 5 P3.
- Release checklist: `docs/release-checklist.md` (QA-010) — runner `bun scripts/release-check.ts` passes and exits non-zero on failure; automated checklist signed off by worker-industry. Its "no P0/P1" checks cover browsers and accessibility; the 5 P1 live-wiring bugs from QA-011 are product bugs outside that checklist scope and are listed below.
- Balance: `bun scripts/balance.ts` — all 8 industry chains PASS with positive yearly cash; all truck, train, plane and boat lane targets PASS; `Failures: none`.
- Saves: current save v14; v5–v13 migrations load; QA-007 fuzz, FND-015 migration fixtures, slot saves, autosave, export/import and storage-error handling pass (`tests/save`, `tests/sim/save.test.ts`, `tests/sim/saveRoundTrip.test.ts`).

## Open bugs from QA-011 bug bash

P0: **none**.

P1 open (5) — release blockers, each needs a new integration card:

| ID | Bug | Request file |
|---|---|---|
| P1-01 | Live `Simulation.tick` does not run fleet orders, stop service, deliveries or hub transfers; fleet vehicles beyond the legacy truck get no live path planner. | `docs/agent-requests/worker-fleet.md` (03:55 UTC) |
| P1-02 | No live movement handlers for trains, ships and planes; only the truck handler exists. | `docs/agent-requests/worker-fleet.md` |
| P1-03 | Rail, dock and airport build tools and the train depot, ship dealer and aircraft dealer panels are not wired into `main.ts` or the HUD. | `docs/agent-requests/worker-systems.md` (16:52 UTC) |
| P1-04 | Live tick never advances refit jobs or reliability/service wear. Reproduced: a paid hangar refit ($14,600, 30 ticks) is still `servicing` with the old unit after 80 ticks. | `docs/agent-requests/worker-systems.md` |
| P1-05 | Accepted renderer layers are not wired into `src/render/renderer.ts`: bridges/tunnels, rail/trains, airports/aircraft, docks/ships, industry/town state overlays, LOD/instancing, perf probe and depot/terminal visuals. | `worker-audio.md`, `worker-graphics.md`, `worker-industry.md`, `worker-systems.md` |

P2 open (4): active-button contrast 3.23:1; missing `aria-pressed` on active HUD controls; no keyboard tile cursor for map placement; Firefox 114–120 `:has()` fallback missing (cosmetic HUD overlap; fixed in Firefox 121+).
P3 open (5): danger token contrast 4.35:1; canvas `aria-describedby` controls summary; Safari backdrop-filter, scrollbar-width and native tooltip cosmetics.
Resolved earlier requests: fleet selection marker (`main.ts:818`) and tutorial panel mount (`main.ts:926`) are now wired.

## Playtest, reviewer audit and release gates

| Item | Requirement | Status |
|---|---|---|
| Stage 1 playtest (2 hours, 50+ trucks, 5+ routes) | `docs/PLAYTEST.md` §5 | Not recorded |
| Stage 2 playtest (2 hours, towns, cargo, 3 scenarios, 150 trucks 256×256 60 fps, rail line + hub) | `docs/PLAYTEST.md` §6, `docs/gates/stage-2.md` | Not recorded |
| Passenger-van decision (explicit user decision) | `docs/GAME_DESIGN.md`, Stage 2 gate | Pending; recommendation: defer past Stage 4 |
| Stage 3 playtest (2–3 hours, 100+ trucks, compete/lose/recover, rivals, contracts) | `docs/PLAYTEST.md` §7, `docs/gates/stage-3.md` | Not recorded |
| Stage 4 playtest (30–45 minutes, menu, saves, settings, 300 trucks 256×256, migrations, onboarding) | `docs/PLAYTEST.md` §8 | Not recorded |
| Reviewer audit | Taskmaster (`advisor`) audit of accepted work | Not recorded |
| Browser matrix | QA-008 | Done; P2/P3 known issues only |
| Accessibility audit | QA-009 | Done; P2/P3 findings only |
| Bug bash | QA-011 | Done; 5 P1 open |
| Release checklist and runner | QA-010 | Automated PASS; checklist sign-off covers browser/a11y/perf only |
| 300 mixed-mode vehicle budget (FLT-015 amendment) | `FLT-023`, `benchmark.ts` | PASS |

## Release-ready criteria (what remains before sign-off)

1. Land new integration cards for P1-01 to P1-05 and verify them with live loop tests: buy a fleet vehicle, assign a route, tick the real `Simulation` and see stops served and payment booked; renderer mount tests for each accepted visual layer; rail/water/air tools and dealer panels in `main.ts`.
2. Fix or accept the P2 accessibility/browser items (contrast, `aria-pressed`, keyboard tile cursor, Firefox 114–120 `:has()` fallback).
3. Record the Stage 2, 3 and 4 human playtests in `docs/PLAYTEST.md` and the gate reports; record the passenger-van decision.
4. Run `bun scripts/release-check.ts` and `bun run check` again on the final `main`, confirm the working tree is clean, and get a reviewer audit.

## Sign-off

- Automated release checks: **PASS** (board verify, typecheck, build, 1720/1720 tests on 243 files, release-check exit 0, benchmark PASS, balance PASS, saves PASS, browser matrix PASS, accessibility audit PASS, 300 mixed-mode budget PASS).
- All cards accepted: **242 of 242** after QA-016 submit.
- P0 bugs open: **0**.
- P1 bugs open: **5** (P1-01 to P1-05).
- Human playtests: **PENDING** (Stages 1–4).
- Passenger-van decision: **PENDING**.
- Reviewer audit: **PENDING**.
- Release candidate sign-off: **NOT SIGNED OFF**. This worker cannot sign off a release with 5 open P1 live-wiring bugs and no recorded human playtest/reviewer audit. Re-run this gate after the integration cards and playtests are done.

Signed: 2026-12-18 — worker-systems (Agent 2 Systems), QA-016 gate owner (automated gate only; final sign-off withheld).
