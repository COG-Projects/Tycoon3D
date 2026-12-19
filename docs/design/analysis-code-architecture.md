# FND-033 — Code quality and architecture risk analysis

Date: 2026-12-19 · Baseline: `main` at `123f128` · Author: `taskmaster-a2` · Scope: read-only review of `src/`, `scripts/`, `packages/board/`, `tests/` and CI config. No source files were changed.

## 1. Summary

The codebase is large (about 130k lines of app TypeScript in 321 files, plus 142k lines of tests in 259 files) and it has real strengths: the simulation is plain TypeScript with no Three.js imports, it has a seeded RNG with a two-run replay test, user actions return typed result objects, and save data is validated and versioned.

The main risks are not in the game rules. They are in **how the built parts connect to the running game**:

1. The FND-010 UI and render seams are tested but the live app bypasses them (`src/main.ts` passes the full `Simulation` to the renderer and the HUD).
2. **54 source files (17%) are not reachable from the app entry point** — they are imported only by tests (or scripts). Many are full UI panels, render layers and simulation systems.
3. The generated registry system is scaffold-only: **0** `.module.ts` / `.migration.ts` files exist, all generated lists are empty, and the generator's "no Three.js" guard checks no real file.
4. `src/main.ts` is a 1832-line monolith with 54 top-level functions and **no `try/catch`**; one throw in the frame loop stops the game.
5. Three different "hot/shared file" lists disagree, and some protected files are thin facades while their real implementations are not protected.

The best next steps are small boundary tests, one decision on seams, and a dead-code/live-wiring audit. Card-sized proposals are in section 5.

## 2. What exists (strengths)

- **Sim is plain TypeScript.** No file under `src/sim/` imports `three`, `render/`, `ui/`, `audio/` or `app/` (grep of all imports; verified). `src/generated/sim.ts` only imports a type.
- **Layering is mostly one-way.** `render`, `ui` and `audio` import `sim` types/state; `sim` does not import them. `render` does not import `ui` or `audio`; `ui` does not import `render` or `audio`. The only folder-level cycles are `data <-> sim` and `audio -> render` (see F-09, F-10).
- **Seeded RNG and replay test.** `src/sim/rng.ts` is the only randomness source for simulation code and `tests/sim/rng.test.ts:258` proves that the same seed and the same actions give identical state across two runs.
- **Typed results for player actions.** Gameplay actions return result objects (`ToolResult`, `ActionResult`) instead of throwing; `src/save.ts` returns `{ ok: true } | { ok: false; error }`. Saves are validated (`src/save.ts:11-25`, `validateV14GameState`) and migrated step by step from v5 to v14 (`src/sim/save/migrate.ts`).
- **Event and seam error isolation.** Listener calls are guarded (`src/sim/core/events.ts:211-219`, `src/sim/unlocks/milestones.ts:428`); render/UI seam registries catch layer and panel errors and log them with `console.error` (`src/render/seams.ts:433`, `src/ui/seams.ts:372`). `tests/seams/FND-010.test.ts:551-580` scans `src/ui` and `src/render` for direct mutation of `sim.state`.
- **Some purity checks exist per area.** E.g. `tests/cargo/CRG-001.test.ts:467` and `tests/cargo/CRG-004.test.ts:254` scan specific files for Three.js and upper-layer imports; `tests/audio/AUD-004.test.ts:680` does the same for an audio source.
- **Data driven content.** Cargo, industries, vehicles and costs live in `src/data/` catalogs and are mapped into sim types (`src/data/cargoTypes.ts:14`, `src/data/industries.ts:1-6`, `src/data/truckTypes.ts:1`).
- **Generated files are idempotent.** `scripts/gen-registries.ts:196-210` only writes when content changes, and `tests/contracts/gen-registries.test.ts:104-118` covers that with fixtures.

## 3. Findings ranked by impact and effort

Impact: High = can cause broken or invisible game features, lost trust in tests, or frozen sessions. Medium = drift, coupling or review gaps. Low = noise.
Effort: S = one small card; M = one to two cards; L = needs splitting.

| Rank | ID | Finding | Area | Impact | Effort |
|---|---|---|---|---|---|
| 1 | F-01 | Live app bypasses the FND-010 UI and render seams | UI / render / app | High | M–L |
| 2 | F-02 | 54 source files are not reachable from the app entry point | sim / render / UI / audio / data | High | M (per batch S) |
| 3 | F-03 | Registry and contract layer is scaffold-only; the generator guard checks no real file | contracts / generated / scripts | Med–High | S–M |
| 4 | F-04 | `src/main.ts` is a 1832-line monolith with no error boundary | app / main | High | L (split to S/M) |
| 5 | F-05 | Live frame loop and HUD wiring sit outside the tested error isolation | app / UI | Med–High | S–M |
| 6 | F-06 | Hot/shared-file lists disagree and protect facades, not implementations | governance / CI | Med | S |
| 7 | F-07 | Route and stop validation rules are duplicated and drift | sim (routes / fleet) | Med | M |
| 8 | F-08 | Terrain noise helpers are copied verbatim in two sim files | sim | Med | S |
| 9 | F-09 | Audio imports render world constants | audio / render | Med | S |
| 10 | F-10 | `data <-> sim` folder cycle via map picker | data / sim | Med | S |
| 11 | F-11 | Default new-game seed uses two different time/random sources | sim determinism | Low–Med | S |
| 12 | F-12 | Legacy paths are unflagged (168 "legacy" mentions, 0 `@deprecated`) | sim / UI / audio / main | Med | M |
| 13 | F-13 | Small helper duplication: `clamp` ×30, `formatMoney` ×3 | all | Low | S |
| 14 | F-14 | Large monoliths and broad casts hide contract drift | render / board | Med | M–L |

## 4. Detailed findings

### F-01 — The live app bypasses the FND-010 UI and render seams (High / M–L)

**Evidence**

- `src/app/wiring/sim.ts:48` builds the seams through `wireSim`; `src/main.ts:101-103` calls `wireAudio(sim)` and `wireSim(sim)`, but from that point the app uses only `wiring.actions`, `wiring.fleet` and `wiring.ui.events` (`src/main.ts:103, 799, 1417`).
- `wiring.render` is never used in `src/main.ts` (grep: 0 hits).
- `src/main.ts:1417` calls `wireHudEvents({ hud, sim, events: wiring.ui.events })` — the full `Simulation`, not the frozen `UiSeam` snapshot/action port.
- `src/render/renderer.ts:607` has `sync(sim: Simulation, ...)`, accesses `sim.state` directly for its layers (`renderer.ts:637-645`) and imports `findTruckMirror` from `src/sim/fleet/state` (`renderer.ts:6`).
- `src/ui` has 147 import lines pointing at `src/sim/` and 40 at `src/data/`; `src/render` has 68 at `src/sim/`. Examples: `src/ui/hud.ts:30-36` re-exports `buildFleetHudView`, `formatFleetHudLines`, `liveFleetHudView` from `src/sim/fleet/liveFleet`, and `createLiveDealerPanelForDepot` (`src/ui/hud.ts:42+`) builds dealer panels straight from `GameState`.
- `src/render/seams.ts` (596 lines) and `src/ui/seams.ts` (521 lines) are imported only by `src/app/wiring/sim.ts` and tests (`tests/seams/FND-010.test.ts`, `tests/audio/AUD-025.test.ts`, `tests/ui/UI-001.test.ts`, `tests/world/mapSize.test.ts`).

**Risk**

Two integration models exist side by side: the tested seam model (frozen snapshots, narrow state view, action ports) and the live direct model. Seam tests pass while the game itself reads live mutable state and calls the simulation directly. The FND-010 mutation scanner therefore checks only the seam path, not the live wiring in `main.ts`.

**Best next step**

Make one decision card first: either (a) move the live wiring onto the seams, starting with `renderer.sync` via the `RenderStateView` plus one UI panel through `UiSeam`, or (b) mark the seams as test-only/legacy and shrink them. Do not migrate both layers inside one card.

### F-02 — 54 source files are unreachable from the app entry point (High / M, split into batches)

A read-only import scan of `src/` (static and dynamic imports, resolved through `src`, `tests` and `scripts`) found **54 of 321 source files (17%)** that no other `src/` file imports. They are imported only by tests, or by tests and `scripts/`:

| Area | Count | Files |
|---|---|---|
| `src/sim` | 28 | `cargo/{chains,demand,industries,rating,stage2}.ts`, `economy/{awards,contracts,cycles,difficulty}.ts`, `fleet/{classRules,conditionalOrders,milestoneHooks}.ts`, `headless.ts`, `rivals/{difficulty,fleet,market}.ts`, `roads/{congestion,maintenance,pathCache,queues}.ts`, `save/validate.ts`, `scenarios/five.ts`, `towns/{mail,names,stops}.ts`, `world/{industryPlacement,industryProduction,starts}.ts` |
| `src/ui` | 13 | `panels/{buildTools,dealershipFilters,financePanel,fleetAlerts,fleetViews,mapModes,mapPicker,minimap,news,rivals,roadTools,routeFinance,routeTemplates}.ts` |
| `src/render` | 7 | `layers/{roadLayer,terrainFeatures,terrainLayer}.ts`, `models/road/oneway.ts`, `models/truck/{animation,cargo,livery}.ts` |
| `src/data` | 3 | `cargo/stage1Catalog.ts`, `scenarios/three.ts`, `vehicles/balance.ts` |
| `src/audio` | 2 | `coverage.ts`, `musicTheme.ts` |
| `src/app` | 1 | `registries.ts` |

**Risk**

- **Live-wiring gap.** A module can pass its own tests for 20 cards and still never appear in the game. The UI and render examples are the most serious: `minimap.ts`, `news.ts`, `financePanel.ts`, `rivals.ts`, `routeFinance.ts` (UI), `roadLayer.ts` / `terrainLayer.ts` / `terrainFeatures.ts` (render) and the road systems `queues.ts`, `congestion.ts`, `maintenance.ts`, `pathCache.ts` are built and tested but not reachable from `main.ts`. `docs/agents/missions.md` already lists earlier live-wiring bugs (QA-011), so this is a recurring class, not a one-off.
- **False confidence and upkeep.** 259 test files and 142k test lines cover code the player cannot reach. Later refactors of live code can break test-only code, or the two copies can diverge (e.g. test-only render layers next to the renderer's own layers).
- Some files are legitimate building blocks (e.g. `src/sim/headless.ts` is used by `scripts/headless.ts` and tests; `src/data/vehicles/balance.ts` may be balance reference data). Each still needs a label: **wire, delete, or keep as library**.

**Best next step**

Add one audit card that classifies all 54 files into wire / delete / library and creates small follow-up cards. First wiring candidates: minimap and news panels (player-facing, small), then road queue/congestion, then render layers (verify first whether `src/render/roads.ts` / `renderer.ts` superseded them).

### F-03 — Registry and contract layer is scaffold-only; the generator guard checks no real file (Med–High / S–M)

**Evidence**

- `find src -name '*.module.ts' -o -name '*.migration.ts'` returns **0 files**.
- `src/generated/sim.ts`, `render.ts`, `ui.ts`, `audio.ts`, `data.ts`, `save.ts` all export empty arrays (`export const simModules: SimModule[] = [];`).
- `src/app/registries.ts` is imported only by `tests/contracts/registries.test.ts` (and `tests/contracts/contracts.test.ts` only checks the type shapes).
- Contract usage in the app is thin: `Action` and `SimEvent` are used by `src/sim/core/actions.ts:4` and `src/sim/core/events.ts:1`; `SimModuleContext` has 0 uses outside `src/contracts/sim.ts`; `DataPack` and `AudioCue` are used only in tests; `RenderLayer` and `UiPanel` are used only by `src/render/seams.ts` / `src/ui/seams.ts` and tests.
- `scripts/gen-registries.ts:160` calls `assertSimIsPlain` only for files matched by `scanModuleFiles`, i.e. `.module.ts` files. With zero such files, its Three.js check never visits any file in the real repository; it is exercised only with temporary fixtures in `tests/contracts/gen-registries.test.ts:55-99`.
- Real save migrations are hand-chained with a 10-branch `if/else` plus version-pinning workarounds (`src/sim/save/migrate.ts:19-50`; comments: "migrateV7ToV8 stamps SAVE_VERSION; pin the step to v8..."). `SaveMigration` (`from`/`to`/`migrate`) is not used by the chain.

**Risk**

`AGENTS.md` and `README.md` describe a module registry and an automatic Three.js guard that do not run on the real tree. A new simulation file can import Three.js with no central test failing (only scattered per-card scans exist, e.g. `tests/cargo/CRG-001.test.ts:467`). The migration chain works today but each new version needs a manual branch and has a loop guard of 10 iterations (`migrate.ts:24`).

**Best next step**

Add a central test that scans **all** of `src/sim/**` for `three`, `render/`, `ui/`, `audio/`, `app/` imports and DOM globals (one small card, no production change). Then decide whether the registry is planned or reserved and state it in the docs. If kept, replace the migration `if/else` with an ordered `SaveMigration[]` table and test it; if not, mark `src/generated/` and `src/contracts/` as reserved scaffolding.

### F-04 — `src/main.ts` is a 1832-line entry monolith with no error boundary (High / L, split into S/M slices)

**Evidence**

- `src/main.ts` has 1832 lines and 54 top-level functions; it creates the canvas, renderer, simulation, audio, HUD, menu, tutorial, settings, save UI, selection, order wiring, fleet wiring, pointer and keyboard handlers, build tools for road/rail/dock/airport, and the frame loop.
- The frame loop (`src/main.ts:1798-1830`) calls `liveView.update` / `rig.update`, `actions.tick`, `saveUi.maybeAutosave`, `tutorialPanel.update`, `renderer.sync(sim)`, `renderer.render()`, `labelOverlay.update`, `hud.update(sim)`, `orderWiring.sync()` and `selection.refreshIfChanged()` — and calls `requestAnimationFrame(frame)` only at the end (`main.ts:1829`).
- `src/main.ts` has **0** `try/catch` blocks. Startup throws directly if the canvas is missing (`src/main.ts:76`).
- Build actions for rail, dock and airport are created in `src/ui/tools/` and committed in `main.ts` (`main.ts:391-469`); the in-file comments still mention legacy paths (`main.ts:778-790`, `buyLegacyTruck`).

**Risk**

Any thrown error in a renderer layer, HUD update, label overlay or controller stops the animation loop and freezes the game with no message and no recovery. Every new UI or interaction feature adds code to the same file, so almost every UI card touches `main.ts` (it is correctly on the hot list, but that also means high merge traffic and regression risk).

**Best next step**

Split in slices, not one big refactor:

1. **Error boundary (S):** wrap loop sub-steps and HUD event handlers so one failure shows a toast and the loop keeps running; add a focused test.
2. **Cursor/pointer controller (M):** move tile cursor, hover and pointer handlers (`main.ts:544-1174`) into a controller module.
3. **Build tool commits (M):** move rail/dock/airport commit and preview code into `src/ui/tools/` controllers.

### F-05 — Live loop and HUD wiring sit outside the tested error isolation (Med–High / S–M)

**Evidence**

- Error isolation exists in the seams (`src/render/seams.ts:431-435`, `src/ui/seams.ts:370-374`) and in event buses (`src/sim/core/events.ts:211-219`, `src/sim/unlocks/milestones.ts:428`), but those are only used by the seam path.
- Catch blocks: `src/sim` 33, `src/ui` 42, `src/audio` 4, `src/render` 1, `src/app` 0, `src/main.ts` 0. Only 4 `console.error` calls exist in all of `src/` (the event buses, milestones, seams).
- There are 1040 `throw new Error` / `throw new TypeError` lines in `src/` (mostly input validation, e.g. `src/sim/cargo/catchment.ts:121-132`), and 80 `catch` blocks. No `catch` is a bare one-line empty block, but many convert errors to result objects; `src/save.ts` does this well.
- `src/ui` catches are concentrated in dealer and panel code (e.g. `aircraftDealer.ts`, `dealership`, `fleetPanel.ts`), so panels can partially defend themselves; `main.ts` and the render loop have no guard.

**Risk**

The parts with the best error handling are the ones the live app does not call (see F-01). A render or HUD throw in production is fatal to the frame loop.

**Best next step**

Same as F-04 step 1: one error-boundary card around the frame loop and `wireHudEvents`, using the existing toast/HUD. Keep the seam isolation tests unchanged.

### F-06 — Hot/shared-file lists disagree and protect facades, not implementations (Med / S)

**Evidence**

- Three lists exist:
  - `AGENTS.md` gate rule: `src/main.ts`, `index.html`, `src/style.css`, `src/save.ts`, `src/contracts/**`, `src/app/**`, `src/audio/audio.css`, `src/data/**`, `scripts/check.ts`, `package.json`, `.github/**`, `scripts/**`, `packages/board/**`, `tests/scripts/**`, `AGENTS.md`.
  - `docs/agents/ownership.md` hot files: `src/data/{cargoTypes,industries,truckTypes,costs}.ts`, `src/render/{renderer,terrain,towns}.ts`, `src/ui/hud.ts`, `src/audio/{music,director}.ts`.
  - `.github/workflows/ci.yml:42` regex: `.github/`, `scripts/`, `packages/board/`, `docs/backlog/`, `tests/scripts/`, `AGENTS.md`, `package.json`, `bun.lock*`, `tsconfig.json`, `.gitattributes`, `src/main.ts`, `src/save.ts`, `index.html`, `src/style.css`, `src/data/`, `src/contracts/`, `src/app/`, `src/render/{renderer,terrain,towns}.ts`, `src/ui/hud.ts`, `src/audio/{music,director}.ts`.
- Differences: CI and `AGENTS.md` include all of `src/data/**`, while `ownership.md` lists only four data files. `ownership.md` and CI include the render/ui/audio hot files, while the `AGENTS.md` gate-rule list does not name them (except via `src/data/**`). `AGENTS.md` names `src/audio/audio.css`, which CI's regex does not include.
- The hot `src/ui/hud.ts` is an 89-line re-export facade (`src/ui/hud.ts:1-36`) around `src/ui/core/hud.ts` and `src/ui/panels/**` (23k lines; e.g. `fleetList.ts` 1671, `routePanel.ts` 1382, `dealershipCards.ts` 1342). Similarly `src/data/industries.ts` (184 lines) re-exports from `src/data/industries/catalog.ts` (1019 lines), and `src/data/cargoTypes.ts` maps from `src/data/cargo/catalog.ts` (291 lines).
- `ownership.md` says hot files go through integration review, but board path overlap rules are driven by write paths, not this label; only CI and the taskmaster gate decide the check size.

**Risk**

A reviewer relies on the rule text; when the lists differ, "full check required" depends on which file and which list is used. Edits to the heavy implementation files (UI panels, `ui/core/hud.ts`) are treated as normal cards although that is where UI regressions come from; edits to large data catalogs are covered by CI (`src/data/`) but not by the ownership list.

**Best next step**

One docs/CI card: pick one canonical hot/shared list, generate or copy it into `AGENTS.md`, `ownership.md`, `docs/GIT_WORKFLOW.md` and `.github/workflows/ci.yml`, and decide explicitly whether UI panels / `ui/core/` and the data catalogs are hot. Include a small check that the lists match (or a script that prints them).

### F-07 — Route and stop validation rules are duplicated and drift (Med / M)

**Evidence**

- `src/sim/routes/draftEdits.ts:24-52` (`validateStopCall`) checks `stopId`, tile, load rule, `waitTicks`, `cargoId`.
- `src/sim/routes/plans.ts:56-86` (`validateOrder`) repeats the same rules for orders, with different labels, different allowed keys, and separate error text. Example drift: `cargoId` in `draftEdits.ts:48` uses `CARGO_FILTER_RULES.join(' or ')`, while `plans.ts:77` hardcodes "only allowed on load or transfer orders"; `plans.ts` also requires `status` and `ghostTicks` (`plans.ts:81-83`) that stop calls do not have.
- `src/sim/fleet/drafts.ts:35-90` adds vehicle draft validation with its own rules and messages.
- Earlier accepted work already recorded this duplication as a follow-up: route rule validation duplicated in `routes/draftEdits.ts`, `routes/plans.ts` and `fleet/drafts.ts` (FLT-021 note in the board check-ins).

**Risk**

The UI can show one rule set while the simulation accepts another; a new load rule or cargo filter needs two or more edits. Tests exist on both sides (`tests/sim/routes/*`), which can keep both versions green while they disagree.

**Best next step**

Create one sim-internal rule module (for example `src/sim/routes/orderRules.ts`) that owns the rule table and error messages, with table-driven tests for every load rule, then make `draftEdits.ts` and `plans.ts` call it. Vehicle draft rules can stay separate or follow in a second card.

### F-08 — Terrain noise helpers are copied verbatim in two sim files (Med / S)

**Evidence**

- `src/sim/terrain.ts:4-25` defines `hash2`, `smooth`, `smoothstep`, `valueNoise`.
- `src/sim/world/generators.ts:85-110` defines the same four functions with the same constants (`374761393`, `668265263`, `2246822519`, `1274126177`) and the same formulas.
- Both feed world creation: `src/sim/terrain.ts` `generateHeights` and `src/sim/world/generators.ts` preview/map generation (`src/data/maps/picker.ts:2` uses `previewMapGenerator`; `src/sim/world/generators.ts:10-12` imports `generateHeights`, `generateTowns`, `generateIndustries`).

**Risk**

A fix or tuning change in one copy (for example seed mixing or a noise fix) will not reach the other; map preview and generated world can disagree. Existing determinism tests (`tests/sim/rng.test.ts`, `tests/world/generators.test.ts`) compare against each implementation separately, so they will not catch the drift.

**Best next step**

Extract `src/sim/noise.ts` and import it from both files. Keep the outputs byte-identical and keep the existing world tests as the proof.

### F-09 — Audio imports render world constants (Med / S)

**Evidence**

- `src/audio/positional.ts:8-9` imports `LEVEL_HEIGHT, WATER_LEVEL` from `../render/constants` and `tileCenterX, tileCenterZ` from `../render/coords`.
- No `src/render` file imports `src/audio`; `src/render/constants.ts` is 6 lines and `src/render/coords.ts` is 30 lines.
- `src/audio/director.ts:1-5` also reads `SETTINGS`, `getTruckType`, `dateFromDay`, `Simulation` and `sim/types` directly.

**Risk**

Audio spatial math depends on render's private geometry helpers. If render changes its coordinate scale or moves these helpers, audio panning/attenuation silently breaks. The rule "audio is a peer layer that reads sim, not render" is also not written anywhere that a test enforces.

**Best next step**

Move the world geometry constants/helpers (or re-export them) into `src/sim/world/` (pure, no Three.js) and let `src/render/constants.ts`, `src/render/coords.ts` and `src/audio/positional.ts` all import from there. Add the audio->render pair to the boundary test from F-03.

### F-10 — `data <-> sim` folder cycle via map picker (Med / S)

**Evidence**

- `src/sim/**` imports `src/data/**` in many files (e.g. `src/sim/world/generators.ts:1-8`, `src/sim/cargo/chains.ts:22-37`).
- In the other direction, `src/data/maps/picker.ts:1-2` imports `normalizeSeed` from `../../sim/rng` and `MAP_PREVIEW_SIZE, previewMapGenerator` from `../../sim/world/generators`. `src/sim/world/generators.ts:9-14` imports `generateHeights` from `../terrain`, which imports `SETTINGS` from `../data/settings`.
- `src/ui/panels/mapPicker.ts:24` consumes the picker (the panel itself is test-only, see F-02).

**Risk**

Data is supposed to be passive content, but one data module now depends on sim code, creating a folder-level import cycle. It complicates the dependency graph, tooling (registry purity checks), and makes the map picker untestable without sim.

**Best next step**

Move `src/data/maps/picker.ts` under `src/sim/maps/picker.ts` (it is sim logic) or invert the dependency by passing `previewMapGenerator` in from the caller. Update `src/ui/panels/mapPicker.ts` and `tests/world/mapPicker.test.ts`.

### F-11 — Default new-game seed uses two different sources (Low–Med / S)

**Evidence**

- `src/sim/core/state.ts:99`: `createNewGameState(seed?)` uses `seed ?? (Math.random() * 0xffffffff) >>> 0`.
- `src/sim/world/mapSize.ts:136-139`: `resolveSeed` uses `Date.now()` when no seed is passed.
- `src/sim/world/generate.ts:133-135` and `src/sim/headless.ts:317-319` use `performance.now()` for timing only (not simulation logic).
- Deterministic path is proven: `tests/sim/rng.test.ts:258-300`. `src/sim/rng.ts` is the seeded RNG.
- Audio uses `Math.random` for noise buffers and playback offset (`src/audio/synth.ts:73, 87, 186`); `musicLayers.ts:184` and `musicMixer.ts:109` default to `Math.random` but accept an injected `random` function for tests.

**Risk**

Two new-game paths pick their default seed differently (random number vs. clock), so the default 128 map cannot be reproduced from the timestamp alone, and the 128 vs 128/256 map paths differ. Determinism inside the tick loop is not affected; this is an entry-point and replay/diagnostic gap. Audio nondeterminism is acceptable for sound, but tests must keep injecting `random`.

**Best next step**

Add one `createDefaultSeed()` helper (for example in `src/sim/rng.ts`) that uses a documented source, and call it from both state factories. Keep explicit seed parameters everywhere else. Optionally add a test that the default seed is a usable 32-bit integer.

### F-12 — Legacy paths are unflagged (Med / M)

**Evidence**

- 168 case-insensitive `legacy` mentions in `src/` and **0** `@deprecated` markers.
- Live compatibility code examples:
  - `src/main.ts:778-790`: plain road tiles still use a `legacyCheck` and `buyLegacyTruck` action.
  - `src/data/industries.ts:92, 161`: legacy simulation view with one primary input/output per industry.
  - `src/app/wiring/audio.ts:217-219`: skips the "legacy AmbienceCues" world ambience while building the new wiring.
  - `src/audio/positional.ts:344`: "the legacy single truck plus" fleet positions.
  - `src/main.ts:108`: "startup and legacy Load paths".
  - `src/audio/musicTheme.ts`, `src/render/layers/{roadLayer,terrainLayer}.ts` and the other test-only files in F-02 are likely candidates for superseded code, but there is no label to tell.

**Risk**

"Legacy" mixes three different things: live backward compatibility (must stay), fallback paths (maybe removable), and dead test-only code. Without a marker, each reader must re-derive the history; the single-truck and fleet paths can drift.

**Best next step**

One audit card: add `@deprecated` with a removal condition or an owner to kept compatibility code, and delete (or explicitly keep as library) the superseded files from F-02. Start with `buyLegacyTruck` in `main.ts` and the legacy ambience skip in `app/wiring/audio.ts`; each deletion needs its focused tests.

### F-13 — Small helper duplication (Low / S)

**Evidence**

- `clamp` is defined 30 times across `sim`, `render`, `ui` and `audio` (e.g. `src/sim/rivals/planner.ts:491`, `src/render/cameraRig.ts:8`, `src/ui/panels/minimap.ts:118`, `src/audio/musicFeel.ts:109`). Some take different fallback arguments (e.g. `src/audio/musicMaster.ts:64` takes `fallback`).
- `formatMoney` is defined three times: `src/ui/core/widgets.ts:7`, `src/sim/fleet/liveFleet.ts:194`, `src/ui/panels/rivals.ts:60`. `src/ui/hud.ts` re-exports the first one.

**Risk**

Low immediate risk; money formatting in the fleet HUD vs panels can diverge, and each clamp variant is a small copy to maintain.

**Best next step**

Only if convenient: one `formatMoney` source used by all three (move or re-export from `src/ui/core/widgets.ts`), and a single shared `clamp` in a neutral module for new code. Not worth a large refactor.

### F-14 — Large monoliths and broad casts hide contract drift (Med / M–L)

**Evidence**

- `src/render/renderer.ts` is 868 lines; `sync` casts `sim.state as unknown as BridgeTunnelRenderState` at line 637 before passing it to `bridgeTunnelLayer`, while other layers get `sim.state` directly (`renderer.ts:637-645`). The `render/seams.ts` state view is not used here.
- Rendering hot modules are large: `src/audio/director.ts` 1184 lines, `src/audio/musicLayers.ts` 1132, `src/render/layers/overlays.ts` 1010; `src/sim/rivals/planner.ts` 2357, `src/sim/fleet/autoReplace.ts` 1816; UI: `fleetList.ts` 1671, `routePanel.ts` 1382, `dealershipCards.ts` 1342.
- Tooling: `packages/board/board.ts` 2719 lines, `packages/board/board-page-view.ts` 1090, `packages/board/board-page.ts` 957 (7,351 lines in `packages/board` for 12 files).

**Risk**

Large files are change hotspots and hide interface drift (`as unknown as`). The board monolith is used to coordinate the whole team, so a defect there blocks everyone; the game-side monoliths slow review and raise conflict risk.

**Best next step**

For the game: when touching `renderer.ts`, move one layer at a time behind a typed state slice (the seam view can be the target if F-01 chooses seams). For tooling: a separate low-priority card can split `board.ts` by command group without changing behavior; not a release blocker.

## 5. Card-sized next-step proposals

Each proposal is sized to one card and lists only files to write. Sizes are S/M; none requires a rewrite.

| # | Proposed title | Lane | Size | Write paths (suggested) | Acceptance |
|---|---|---|---|---|---|
| 1 | Enforce sim purity across all of `src/sim` | foundation | S | `tests/contracts/sim-boundary.test.ts` | Scans all `src/sim/**/*.ts`; fails on imports of `three`, `render/`, `ui/`, `audio/`, `app/` and on DOM globals; passes on current tree |
| 2 | Add a live-loop error boundary in `main.ts` | foundation | S–M | `src/main.ts`, `src/app/errorBoundary.ts`, `tests/app/errorBoundary.test.ts` | A throw in a frame sub-step or HUD handler shows one toast, logs once, and the loop keeps running; focused test |
| 3 | Decide and document the UI/render seam model | foundation | S | `docs/design/seam-decision.md` (or the chosen migration card) | Decision recorded with file list; follow-up cards created; no code change |
| 4 | Move the renderer to the render state view (if seams win) | foundation | M (integration) | `src/render/renderer.ts`, `src/render/seams.ts`, `src/app/wiring/sim.ts`, `src/main.ts`, tests | `renderer.sync` reads the narrow frozen view; no `sim.state` access in renderer; existing render tests pass |
| 5 | Audit test-only / unreachable source files | qa | S | `docs/design/unwired-files-audit.md` | Classifies all 54 files (wire / delete / library) with a reason and a follow-up card per batch |
| 6 | Wire minimap and news panels into the HUD | ui | M (integration) | `src/main.ts`, `src/ui/panels/minimap.ts`, `src/ui/panels/news.ts`, `tests/ui/*` | Panels appear in the live HUD and show live state; browser check |
| 7 | Wire road queue and congestion systems | roads | M | `src/sim/roads/*`, `src/sim/simulation.ts`, tests | Queues/congestion affect live traffic; focused + full check |
| 8 | Share one terrain noise helper in sim | foundation | S | `src/sim/noise.ts`, `src/sim/terrain.ts`, `src/sim/world/generators.ts` | Outputs unchanged; world/generator tests pass |
| 9 | One route/stop order rule table | foundation | M | `src/sim/routes/orderRules.ts`, `src/sim/routes/draftEdits.ts`, `src/sim/routes/plans.ts`, `tests/sim/routes/*` | Single rule source; both callers use it; existing tests pass |
| 10 | Remove the `data -> sim` dependency in map picker | foundation | S | `src/sim/maps/picker.ts`, `src/data/maps/picker.ts` (delete or re-export), `src/ui/panels/mapPicker.ts`, `tests/world/mapPicker.test.ts` | `src/data` imports no `src/sim`; picker tests pass |
| 11 | Move shared world geometry out of render | foundation | S | `src/sim/world/geometry.ts`, `src/render/constants.ts`, `src/render/coords.ts`, `src/audio/positional.ts`, boundary test | Audio imports no render module; existing audio/render tests pass |
| 12 | One default new-game seed helper | foundation | S | `src/sim/rng.ts`, `src/sim/core/state.ts`, `src/sim/world/mapSize.ts`, `tests/sim/rng.test.ts` | Both default factories use one helper; explicit seeds unchanged; rng tests pass |
| 13 | Align the hot/shared-file lists across docs and CI | foundation | S | `AGENTS.md`, `docs/agents/ownership.md`, `docs/GIT_WORKFLOW.md`, `.github/workflows/ci.yml` | One canonical list in all four places; check that the lists match |
| 14 | Mark or remove legacy compatibility paths | foundation | M | `src/main.ts`, `src/app/wiring/audio.ts`, `src/data/industries.ts`, `src/audio/positional.ts`, related tests | Kept legacy paths have `@deprecated` + removal condition; removed ones have no dead references |
| 15 | Dedupe `formatMoney` and `clamp` helpers | foundation | S | `src/ui/core/widgets.ts`, `src/sim/fleet/liveFleet.ts`, `src/ui/panels/rivals.ts`, shared clamp module | One money formatter; no changed output; tests pass |

Suggested order: 1 → 2 → 3 → 13 → 8 → 10 → 11 → 12 → 9 → 5 → 6 → 7 → 4 → 14 → 15. Items 1, 2, 8, 10, 11, 12, 13 are small and low risk and can start immediately.

## 6. Coverage map (acceptance themes)

| Required theme | Covered in |
|---|---|
| What exists | Section 2 |
| What is weak / what is missing | Sections 1, 3, 4 |
| Sim, render, UI and audio boundaries | F-01, F-02, F-05, F-09, F-10 |
| Contracts and generated registries | F-03 |
| Hot files | F-06, F-14 |
| Legacy or dead code | F-02, F-12 |
| Duplication | F-07, F-08, F-13 |
| Error handling | F-04, F-05 |
| Determinism | F-11, Section 2 (RNG test) |
| Ranked by impact and effort | Section 3 table |
| Concrete files/tests per finding | Section 4 |
| Card-sized next steps | Section 5 |

## 7. Method and limits

- Method: read-only scans at `main` `123f128` — import graph scan of `src/`, `tests/` and `scripts/` for reachability; grep counts for imports, catches, throws, `Math.random`/`Date.now`/`performance.now`, `clamp`/`formatMoney`, legacy markers; manual reads of `src/main.ts` (head/frame tail/imports), `src/save.ts`, contracts, generated registries, `scripts/gen-registries.ts`, seams, hot-file facades and representative tests.
- Reachability counts only static and dynamic relative imports from `.ts` files; files loaded by non-TS means (HTML, build config) would be missed, but no such mechanism was found. `src/main.ts` is the app entry and has 0 importers by design.
- Counts like "147 sim imports in `src/ui`" count import lines matching the path, including type-only imports; they show direction and volume, not runtime cost.
- No browser run and no runtime profiling were part of this card. Source files were not changed; this report is the only new file.
