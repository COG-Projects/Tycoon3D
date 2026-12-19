# Release readiness and documentation drift audit (QA-028)

Date: 2026-12-19
Author: `agent-b3` (analysis card QA-028)
Base: `main` at `123f128` (`chore(board): add 15 analysis cards for full project review (#8)`)
Scope: read-only audit. No source file is changed by this card; the only write is this report.

## 1. How this audit was done

- Compared the seven release docs (`docs/gates/final.md`, `docs/release-notes.md`, `docs/handoff.md`,
  `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, `docs/GAME_DESIGN.md`, `docs/PLAYTEST.md`) with the code on
  `main` at `123f128` and with the live board state (`bun run board status`).
- Checked every QA-011 issue (P1-01..P1-05, P2-01..P2-04, P3-01..P3-05) against the code and the
  focused tests on `main`, not only against card notes.
- Checked the supporting docs that repeat release state (`docs/release-checklist.md`,
  `docs/qa/bug-bash.md`, `docs/qa/browser-matrix.md`, `docs/qa/accessibility.md`,
  `docs/gates/stage-1.md`..`stage-3.md`, `docs/agents/missions.md`).
- Ran the full gate (`bun run check`) on the audit branch (see "Checks run").

## 2. Current state snapshot

| Item | Value on `main` at `123f128` |
|---|---|
| Board | 296 cards (160 planned, 136 added): **281 accepted, 9 claimed, 5 ready, 1 blocked** at audit start |
| Board during audit | `agent-b3` claimed QA-028: 281 accepted, 10 claimed, 4 ready, 1 blocked |
| Stage 4 | 69 accepted, 9 claimed, 5 ready, 1 blocked (ready analysis cards: VIS-029, UI-036, QA-029, QA-030 after QA-028 was claimed) |
| Save format | **v14** (`src/save.ts` imports `SAVE_VERSION` and validates `validateV14GameState`; v5–v13 migrations load) |
| Lifecycle hooks | `tickLiveFleet` runs from `src/sim/core/tick.ts:5,71` |
| Release blockers (code) | No P0 and no P1 open (see section 3) |
| Human gates | Stage 1–4 playtests not recorded; passenger-van decision pending; reviewer audit pending |
| Docs release status | `docs/gates/final.md` and `docs/release-notes.md` still say "5 P1 open, 242 cards accepted, 1720 tests" (2026-12-18 build `1335a66`) |

## 3. Doc-by-doc comparison with `main` and the board

### 3.1 `docs/gates/final.md` — stale, sign-off still correctly withheld

Still true:
- Automated checks pass and the gate owner keeps sign-off withheld.
- Human playtests for Stages 1–4 are not recorded.
- The passenger-van decision is not recorded.
- No reviewer audit is recorded.
- P0 bugs: none.

Stale:
- "Five P1 live-wiring bugs are open" — all five are fixed and their cards are accepted (section 4).
- "P2 open (4)" and "P3 open (5)" — all four P2 and two of the five P3 items are fixed
  (UI-030, UI-031, UI-033); only the three Safari/cosmetic P3 items stay open.
- Board state "242 of 242 cards accepted", "Stage 4 30 accepted + QA-016", test count
  "1720 pass, 0 fail, 243 files", build `1335a66` — now 281 accepted of 296, Stage 4 69 accepted,
  and the current full-check count (section 8).
- Release-ready criteria 1 and 2 ("land integration cards for P1-01..P1-05"; "fix P2 items") are done.
  Criterion 3 (playtests, passenger-van decision) and criterion 4 (re-run release check, reviewer audit)
  remain.
- Table row says "Stage 1 playtest (2 hours, 50+ trucks, 5+ routes)" but `docs/PLAYTEST.md` §5 and
  `docs/gates/stage-1.md` define Stage 1 as **30 minutes** (15–20 trucks). Stage 2 is the 2-hour playtest.
- The report names `worker-systems` and board owner `advisor`; both are legacy names under the v3
  account model in `AGENTS.md`.

### 3.2 `docs/release-notes.md` — stale known-issues list and gate numbers

Still true:
- Save format v14 with v5–v13 migrations; save keys and slots as described.
- Run/verify commands.
- "Release candidate, not signed off" status.

Stale:
- Header build `1335a66` and test count "1720 pass, 0 fail, 243 files".
- "Board: 242 cards accepted after QA-016" — now 281 accepted.
- "Known issues — P1 release blockers (open, need new integration cards)": all five are fixed and
  tested on `main` (FLT-025, UI-029, VIS-027 accepted 2026-12-19).
- "P2 (open)" and "P3 (open)": P2-01..P2-04, P3-01 and P3-02 are fixed (UI-030, UI-031, UI-033).
  P3-03..P3-05 (Safari `backdrop-filter`, `scrollbar-width`, native tooltips) remain open.
- Feature line says "12 cargo types, 18 industries", but `tests/cargo/CRG-001.test.ts` asserts
  "all 19 live cargos" and `docs/ARCHITECTURE.md:11` says "24 industry types and 19 cargo types".
  The cargo/industry counts differ between release docs; one source should be stated.

### 3.3 `docs/handoff.md` — historical snapshot presented next to current guidance

- The top banner correctly marks the workflow as v3 and the body as a historical 2026-12-18 snapshot.
- The "Priority list for the next worker" and "Why sign-off is withheld" sections still present the
  five P1 bugs and four P2 bugs as open and list `FLT-025`, `UI-029`, `VIS-027` as ready cards. They are
  all accepted. This misleads a reader who skims to the priority list.
- "Card flow" step 6 says `submit` then `commit-card`; `AGENTS.md` and `docs/GIT_WORKFLOW.md` require
  `commit-card` then `card:submit` (the submit path pushes the branch and opens the PR).
- "Gotchas" still describes `worker-*` request files, `board submit`, and "up to 5 open slots" style
  old names as live instructions.

### 3.4 `docs/ARCHITECTURE.md` — heavily stale baseline

- Section 1 "Current baseline" is an "as of 2026-12-17 14:45 UTC" snapshot. It says:
  - the live tick still has one truck and fleet wiring is a future task `FLT-017` — now the live tick
    runs `tickLiveFleet` (all four modes, orders, stops, hubs, refits, wear, reliability);
  - map is 128×128 — 128×128 and 256×256 exist (`FND-009`, `WLD-002`);
  - save is v8 with v5–v7 migrations — save is **v14** with v5–v13 migrations;
  - 24 industry types / 19 cargo types are live — cargo count conflicts with release notes (see 3.2);
  - "The live game still buys the default truck and has no dealership" — dealership and fleet
    manager are live (`src/ui/panels/dealership.ts`, `fleetPanel.ts`, `main.ts`);
  - "The board has 210 cards (160 planned, 50 added)" — now 296 cards.
- Section 3 "Target state" (save shape with `truck` removed etc.) uses save v8-era shape; section 11
  says "Current save: v8 (`tycoon3d.save.v8`)" and "Target save: v9+" — actual save key is v14.
- Section 14 "Current UI: one HUD in `src/ui/hud.ts` with a sound panel" — panels are split under
  `src/ui/panels/*` and `src/ui/tools/*` (hudShell, toolbar, topBar, fleet, route, dealership,
  train depot, ship dealer, aircraft dealer, settings, save, menu, tutorial, onboarding).
- Section 17 lists integration cards as a current list (WLD-001, FND-007, ...) — historical.
- Section 18 "The swarm roster is 8 chats × 4 subagents = 32 agents" contradicts `AGENTS.md` v3
  (2 accounts × 7 slots, max 5 active chats per account, no subagents).
- Sections 2 (principles) and 5–10 (target tick pipeline, actions, roads, fleet, cargo, economy) are
  still accurate as design guidance.

### 3.5 `docs/ROADMAP.md` — stage plan current, state snapshot stale

- Sections 1–7 (stages, deliverables, gates) are the plan and still match `docs/backlog/` (160 planned
  cards, gates QA-012..QA-016).
- Section 8 "Current board" is a 2026-12-18 23:14 UTC snapshot: 265 cards, 256 accepted, 7 ready
  (`UI-029`, `FLT-025`, `VIS-027`, `FLT-026`, `CRG-023`, `UI-030`, `UI-031`), old 8-chat workflow
  details. All seven named cards are accepted now (281 accepted of 296), so the "Ready cards" sentence
  is stale.
- Section 9 baseline notes: "Current map size is 128. Current save is v8 with v5/v6/v7 migrations
  (`FND-007`, accepted)." — stale; maps are 128/256 and save is v14.
- The v3 workflow banner at the top of section 8 is correct.

### 3.6 `docs/GAME_DESIGN.md` — current, one pending decision

- Scope, vehicle roster (78 types: 24 trucks, 16 locos, 6 wagons, 16 planes, 16 boats), cargo,
  industries, economy and rivals match the code structure and `AGENTS.md`.
- Line 9 and line 218: passenger transport of any kind needs an explicit decision at the Stage 2 gate.
  No decision is recorded. This is not drift; it is an open release/human decision that
  `docs/gates/final.md` and `docs/gates/stage-2.md` also list.

### 3.7 `docs/PLAYTEST.md` — guide current, no results recorded

- The guide (sections 1–11) is current and reads as a release checklist per stage.
- No playtest result is recorded in the file or in any gate report. `docs/gates/stage-1.md`..`final.md`
  still have unchecked boxes and "Playtest findings: to be filled in".
- Stage 1 heading is "30 minutes"; `docs/gates/final.md` calls Stage 1 "2 hours" (see 3.1).
- Section 4 Stage 0 includes loading v5 and v6 saves; Stage 4 includes v5, v6 and v7. That is
  consistent with save v14 and the v5–v13 migration chain, but the guide never mentions v8–v13
  migration coverage (the automated suite covers it in `tests/save/FND-015.test.ts`).

### 3.8 Supporting docs that repeat release state

| File | Drift |
|---|---|
| `docs/release-checklist.md` | Signed off 2026-12-18. Says `:has()` fallback is an open follow-up (fixed by UI-033), lists P2-A11Y-03 keyboard cursor as an open follow-up (fixed by UI-030), says "QA-011 bug bash follows" (done), records 1720 tests / 243 files, and keeps the old "Known issues are triaged P2/P3" sign-off. |
| `docs/qa/bug-bash.md` | Point-in-time triage of 2026-12-18 build `c0d3d85`. All P1/P2 and two P3 rows still say "Open" with no resolution column. Should get a resolution/status column or a note that later cards closed them. |
| `docs/qa/browser-matrix.md` | "Known issue 1" Firefox 114–120 `:has()` is listed as an open P2 with a follow-up request; UI-033 accepted the root-class fallback (`src/style.css:619`, `src/ui/panels/polish.css:300`, `tests/ui/UI-033.test.ts`). P3 issues 2–4 remain open. |
| `docs/qa/accessibility.md` | Current: updated 2026-12-19 for UI-030/UI-031; no open issues. |
| `docs/agents/missions.md` | "Current release blockers ... FLT-025, UI-029, VIS-027; UI-029, UI-030, UI-031 overlap on shared files and must be done one at a time." All are accepted now; the section is stale. |
| `docs/gates/stage-1.md` | Human playtest pending; still names a transient `AUD-028` failure from another card and 1374/1375 tests. Historical report; pending status is accurate. |
| `docs/gates/stage-2.md` | Says rail visual card `VIS-021` is "PENDING (still in progress)"; `VIS-021` is accepted (2026-12-18T16:09:57Z). Human playtest and passenger-van decision still pending. |
| `docs/gates/stage-3.md` | Human playtest pending; automated record 1687/1687 tests on 240 files (historical). |

## 4. QA-011 issue status on `main` (`123f128`)

### P1 (release blockers) — all five fixed

| ID | Status | Code evidence | Test evidence |
|---|---|---|---|
| P1-01 Live fleet orders, stop service, deliveries, hub transfers | **Fixed** (FLT-025 accepted 2026-12-19T00:14:56Z; FLT-026 accepted 00:26:44Z) | `src/sim/core/tick.ts:5,71` calls `tickLiveFleet`; `src/sim/fleet/liveTick.ts:355` calls `serveHubStop`, `:478` passes `DEFAULT_MOVEMENT_HANDLERS`, `:487` calls `tickFleet`; `src/ui/panels/fleetWiring.ts:21,410` uses the same handlers | `tests/sim/fleet/FLT-025.test.ts:210` (live `Simulation.tick` moves a routed truck, serves stops, loads/unloads cargo and books payment), `:344` (rail-road hub transfer, train loads and sells); `tests/fleet/FLT-026.test.ts:137,169,200,243` |
| P1-02 No live movement handlers for trains, ships, planes | **Fixed** (FLT-025) | `src/sim/fleet/stateMachine.ts:1252` `DEFAULT_MOVEMENT_HANDLERS` covers truck, train, boat and plane; `src/sim/fleet/liveTick.ts:478` uses it | `tests/sim/fleet/FLT-025.test.ts:202` (all four modes), `:444` (train on rail), `:478` (boat on water), `:524` (plane) |
| P1-03 Rail, dock, airport tools and dealer panels not wired | **Fixed** (UI-029 accepted 2026-12-19T07:21:03Z) | `src/main.ts:47-65` imports `createAirportBuildTool`, `createDockBuildTool`, `createRailBuildTool`; `:168-170` holds tool state; `:273-275` creates the three tools; `src/ui/hud.ts:7-18,37,55,73,83` creates train depot, ship dealer and aircraft dealer panels | `tests/ui/UI-029.test.ts:97` (HUD markup), `:123` (`main.ts` wiring), `:173` (rail tool preview/commit), `:211` (dock and airport tools), `:276` (dealer panels buy via real actions) |
| P1-04 Refits and reliability/service wear not advanced in live tick | **Fixed** (FLT-025) | `src/sim/fleet/liveTick.ts:12-13` imports `advanceRefits`, `applyVehicleWear`, `runReliabilityCheck`; calls at `:430`, `:450`, `:458` | `tests/sim/fleet/FLT-025.test.ts:258` (paid refit completes at ready tick), `:293` (day-rollover running cost, wear and reliability breakdown) |
| P1-05 Accepted renderer layers not wired | **Fixed** (VIS-027 accepted 2026-12-19T00:19:26Z) | `src/render/renderer.ts:9-53`: imports and creates `BridgeTunnelMeshLayer`, `RailInfrastructureLayer`, `AirportModelLayer`, `DockRenderer`, `ShipRenderer`, `DepotTerminalLayer`, `TownStateLayer`, `TrainLayer`, `AircraftLayer`, `InstancedFleetRenderer`, `RendererPerfProbe`; groups added at `:239-246`, reset at `:370-387`; industry state overlay at `:27,29,402,424` (`createIndustryStateVisual`, `updateIndustryStateVisual`) | `tests/render/VIS-027.test.ts:274` (mounts, syncs and resets every layer from sim state), `:386` (dispose), `:554` (parametric train/plane/boat models, cargo fill), `:714` (instanced LOD trucks), `:752` (perf probe and budget report) |

### P2 — all four fixed

| ID | Status | Evidence |
|---|---|---|
| P2-01 Active button contrast 3.23:1 | **Fixed** (UI-031 accepted 07:43:07Z) | `src/style.css:7,138` uses `--active-bg: #1d4ed8`; `docs/qa/accessibility.md` records 5.88:1; `tests/a11y/QA-009.test.ts:317` |
| P2-02 Missing `aria-pressed` on active HUD controls | **Fixed** (UI-031) | `index.html:23-26` and tool buttons carry `aria-pressed`; `tests/a11y/QA-009.test.ts:338` |
| P2-03 No keyboard tile cursor | **Fixed** (UI-030 accepted 07:35:14Z) | `src/ui/panels/keybinds.ts` tile cursor helpers, `src/main.ts` cursor wiring, `index.html` `#tile-cursor-readout`; `tests/ui/UI-030.test.ts` (6 tests) |
| P2-04 Firefox 114–120 `:has()` fallback | **Fixed** (UI-033 accepted 08:11:35Z) | Root classes `tutorial-visible` / `road-tool-open`; `src/style.css:619`, `src/ui/panels/polish.css:300`; `tests/ui/UI-033.test.ts` (4 tests) |

### P3 — two fixed, three open

| ID | Status | Evidence |
|---|---|---|
| P3-01 Danger token contrast 4.35:1 | **Fixed** (UI-031) | `src/style.css:8` `--danger: #fca5a5`; `docs/qa/accessibility.md` 6.33:1; `tests/a11y/QA-009.test.ts:317` |
| P3-02 Canvas `aria-describedby` controls summary | **Fixed** (UI-031) | `index.html:9-10` (`aria-describedby="controls-summary"` plus `#controls-summary`); `tests/a11y/QA-009.test.ts:338` |
| P3-03 Safari unprefixed `backdrop-filter` | **Open** (cosmetic) | No prefix or fallback rule; listed in `docs/qa/browser-matrix.md` |
| P3-04 Safari `scrollbar-width: thin` | **Open** (cosmetic) | No Safari alternative; listed in `docs/qa/browser-matrix.md` |
| P3-05 Native tooltip styling | **Open** (cosmetic) | `title` attributes only; listed in `docs/qa/browser-matrix.md` |

## 5. Remaining release blockers

1. **Human playtests not recorded** for `docs/PLAYTEST.md` §5 (Stage 1), §6 (Stage 2), §7 (Stage 3) and
   §8 (Stage 4). All gate reports (`docs/gates/stage-1.md`..`final.md`) still show them PENDING.
2. **Passenger-van / passenger-transport decision** not recorded (`docs/GAME_DESIGN.md:9,218`,
   `docs/gates/stage-2.md`). Recommendation on file: defer past Stage 4.
3. **Reviewer audit** not recorded (`docs/gates/final.md`).
4. **Safari/cosmetic P3 items** P3-03..P3-05 remain open and unticketed (non-blocking under the
   current P2/P3 policy).
5. **Stale release docs** listed in section 3 (`final.md`, `release-notes.md`, `handoff.md`,
   `ARCHITECTURE.md`, `ROADMAP.md`, `release-checklist.md`, `browser-matrix.md`, `bug-bash.md`,
   `missions.md`, `stage-2.md` VIS-021 line) invite wrong decisions on the next pass.
6. **Cargo/industry count drift** between `docs/release-notes.md` ("12 cargo types, 18 industries"),
   `docs/ARCHITECTURE.md:11` ("24 industry types and 19 cargo types") and `tests/cargo/CRG-001.test.ts`
   ("all 19 live cargos").
7. **Board size drift** in every release doc (242 vs 281 accepted; 296 total cards).
8. **Full `bun run check` is red on `main` at `123f128`** in `tests/audio/AUD-031.test.ts`: 2 tests of 1838 fail in the full parallel run
   (`this.cues.isMuted is not a function` / `this.cues.isRunning is not a function` at
   `src/audio/ambience.ts:224,227`), while the same file passes 5/5 focused
   (`bun test tests/audio/AUD-031.test.ts`). The file calls `mock.module` on shared audio modules at
   module load, so another test file running in the same Bun process supplies a different
   `ambienceCues` export. This is not caused by QA-028 (doc-only card) and is not an active card's
   file; it is a pre-existing test-isolation defect that blocks the acceptance check "bun run check
   passes" for every card until fixed.

No P0 or P1 code blocker is open on `main` at `123f128`.

## 6. Card-sized next-step proposals

| # | Proposal | Size | Write paths |
|---|---|---|---|
| 1 | Refresh the final gate report and release notes for `main` at `123f128`: mark P1-01..P1-05, P2-01..P2-04, P3-01, P3-02 fixed with their card IDs and test evidence; update board and test counts; keep playtests, passenger-van decision and reviewer audit pending; fix the Stage 1 playtest duration. | S | `docs/gates/final.md`, `docs/release-notes.md` |
| 2 | Refresh `docs/ARCHITECTURE.md`: update section 1 baseline, save v14 and migration chain (section 11), UI panel layout (section 14), remove the old 8-chat/32-agent roster (section 18), and make section 17 historical. | S | `docs/ARCHITECTURE.md` |
| 3 | Refresh `docs/ROADMAP.md` sections 8–9: current board snapshot (296 cards, 281 accepted, ready analysis cards), save v14, 128/256 maps; keep stage plan unchanged. | S | `docs/ROADMAP.md` |
| 4 | Update `docs/handoff.md` priority list to current state (P1/P2 closed) or collapse the old list into the historical snapshot; fix the card-flow step order (`commit-card` then `card:submit`) and legacy names. | S | `docs/handoff.md` |
| 5 | Refresh `docs/release-checklist.md` and `docs/qa/browser-matrix.md`: close the `:has()` Firefox item and the keyboard tile cursor item, mark QA-011 as followed by fixed cards, update recorded test counts and known issues. | S | `docs/release-checklist.md`, `docs/qa/browser-matrix.md` |
| 6 | Add a resolution/status column to `docs/qa/bug-bash.md` (fixed by FLT-025, UI-029, VIS-027, UI-030, UI-031, UI-033; P3-03..P3-05 open) and update `docs/agents/missions.md` current release blockers and the `VIS-021` line in `docs/gates/stage-2.md`. | S | `docs/qa/bug-bash.md`, `docs/agents/missions.md`, `docs/gates/stage-2.md` |
| 7 | Record the human playtests and gate decisions in `docs/PLAYTEST.md` and the gate reports after the user plays; add a "pending" banner and reconcile the Stage 1 duration (30 minutes) with `final.md`. | S | `docs/PLAYTEST.md`, `docs/gates/*.md` |
| 8 | Reconcile cargo/industry counts in the release docs with the data and `CRG-001` tests, and state one canonical number. | S | `docs/release-notes.md`, `docs/ARCHITECTURE.md` |
| 9 | Close the Safari/cosmetic P3 items as one optional CSS polish card (`-webkit-backdrop-filter`, scrollbar fallback, custom tooltips) or explicitly accept them in the release notes as known cosmetic issues. | S | `src/style.css`, `src/ui/panels/polish.css` (integration/hot-file rules apply) |
| 10 | User action: record the passenger-van decision in `docs/GAME_DESIGN.md` and `docs/gates/stage-2.md`; request a reviewer audit; then run `bun scripts/release-check.ts` and `bun run check` on final `main` and update the gate report. | — | human decision |
| 11 | Fix the pre-existing AUD-031 test-isolation failure so full `bun run check` is green on `main`: avoid module-level `mock.module` leakage in `tests/audio/AUD-031.test.ts` (or make `AmbienceBeds` tolerate the shared mock) and add an isolation guard. | S | `tests/audio/AUD-031.test.ts` (or the audio mock seam) |

## 7. Acceptance check mapping

- Compares `docs/gates/final.md`, `docs/release-notes.md`, `docs/handoff.md`, `docs/ARCHITECTURE.md`,
  `docs/ROADMAP.md`, `docs/GAME_DESIGN.md` and `docs/PLAYTEST.md` with `main` at `123f128` and the
  board state: sections 2 and 3.
- States which QA-011 P1, P2 and P3 issues are fixed or open with code or test evidence and lists
  stale docs and remaining blockers: sections 4 and 5.
- Ends with card-sized next-step proposals; no source files changed: section 6 and this card's
  write path only.
- `bun run check` result: section 8.

## 8. Checks run

- `bun run check` on branch `card/QA-028-agent-b3` (base `main` `123f128`), run twice:
  - typecheck PASS, build PASS, board verify PASS.
  - tests: **FAIL** on the same 2 `AUD-031` tests both runs (`1836 pass, 2 fail, 2263793 expect()
    calls, 259 files`). This is a pre-existing test-isolation defect in `tests/audio/AUD-031.test.ts` on
    `main`, not caused by this doc-only card (see section 5 item 8).
- `bun test tests/audio/AUD-031.test.ts` focused: **5 pass, 0 fail, 135 expect() calls**.
- Focused evidence tests already on `main` referenced above: `tests/sim/fleet/FLT-025.test.ts`
  (8 tests), `tests/fleet/FLT-026.test.ts` (5 tests), `tests/render/VIS-027.test.ts` (7 tests),
  `tests/ui/UI-029.test.ts` (6 tests), `tests/ui/UI-030.test.ts`, `tests/ui/UI-033.test.ts` (4 tests),
  `tests/a11y/QA-009.test.ts`.
- No source files changed; no other files edited. The only write is this report.
