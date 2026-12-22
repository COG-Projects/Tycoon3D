# Unwired files audit (QA-053)

Audit of every source file under `src/` that is not reachable from the app entry point
`src/main.ts`. Each file is classified as **wire**, **delete** or **library** with a reason.
Each wire or delete batch names a follow-up card.

- Audit date: 2026-12-22
- Base commit: `7adaf17` (`main`, after PR #318)
- Method: read-only import scan. Root = `src/main.ts`; every `src/**/*.ts` file was parsed for
  relative static imports, re-exports and dynamic `import()` calls, resolved to `.ts` or
  `index.ts`. There are no tsconfig path aliases. Non-TypeScript assets (CSS) are not source
  files and were ignored. `tests/`, `scripts/` and `packages/` were scanned only to find the
  external importers named in the reasons.
- Result: 336 source files, 273 reachable, **63 unreachable (18.8%)**.
- This is higher than the 54 files in `analysis-code-architecture.md` (FND-033): files were
  added and wired since then. This audit replaces that count with the current list.
- No source or test file was changed by QA-053.

## Summary

| Class | Files | Batches | Follow-up |
|---|---:|---:|---|
| Wire | 33 | 7 | Existing UI, RD, ECO and FLT cards; two proposed cards (W6, W7) |
| Delete | 5 | 2 | FLT-051 for D1; one proposed cleanup card for D2 |
| Library | 25 | 4 | None (kept as tested building blocks or reference data) |
| **Total** | **63** | **13** | |

"Proposed" means no open card exists on the board yet; the batch names the card to add.
Blocked cards marked "(dup of X)" are the older blocked duplicate of the ready card `X`.

## Wire batches

| Batch | Files | Reason | Follow-up card |
|---|---|---|---|
| W1 HUD panels | 10 | Finished, tested HUD panels and their one sim data module; none is mounted in the live HUD. | UI-054 (minimap, map modes; dup of UI-038), UI-060 (news, fleet alerts; dup of UI-044), UI-061 (route finance, route templates; dup of UI-045), UI-062 (fleet views, dealership filters; dup of UI-046), UI-058 (New Game picker; dup of UI-042) |
| W2 Road tools and terraforming | 5 | Road build tools, terraform preview and their UI panels exist and are tested, but no live Landscaping panel or ramp/bridge/tunnel mode calls them. | UI-055 (Landscaping panel; dup of UI-039), UI-056 (road ramp, bridge and tunnel modes; dup of UI-040) |
| W3 Road rules, surfaces and upkeep | 6 | Road path cache, surface speeds, congestion and maintenance/upkeep are built and tested, but the live truck path does not use them and day rollover does not charge upkeep. | RD-037 (road-rule path helper in live truck movement and road flow; dup of RD-032), ECO-017 (charge road upkeep on day rollover or remove the dead claim) |
| W4 Rail reservations | 1 | Reservation and one-way helpers for trains are tested but the live train handlers do not call them yet. | RD-034 (in review, claims this file) and RD-035 (release reservations from the live tick runtime; dup of RD-033) |
| W5 Economy and fleet rules | 3 | Awards, economic cycles and truck cargo class rules are implemented and tested, but live payments, production and stop service ignore them. | ECO-015 (awards, monthly rating and league title live), ECO-019 (economic cycle in live payments and production; dup of ECO-018), FLT-040 (stop acceptance and cargo class limits in live stop service) |
| W6 Map generator and new-game start | 6 | Alternate map generator, generator picker, start presets and industry placement are tested under `tests/world`; live `Simulation.newGame` uses `terrain.ts`, `industryGen.ts` and `townGen.ts` instead. | UI-058 wires the picker UI; **proposed card** "Wire map generator and start presets into live new game" (sim/foundation, size M) for the generator path |
| W7 Town name pools | 2 | Richer town name pool and deterministic name picker are tested (`tests/towns/TWN-002.test.ts`); live `townGen.ts` keeps its own name list. | **Proposed card** "Wire town name pools into live town generation" (world/towns, size S) |

## Delete batches

| Batch | Files | Reason | Follow-up card |
|---|---|---|---|
| D1 Legacy truck render helpers | 2 | `animation.ts` and `cargo.ts` are imported only by `tests/render` (VIS-002, VIS-004, VIS-005). The live renderer draws fleet trucks through `InstancedFleetRenderer`; nothing in `src/` calls the animator or cargo meshes. | FLT-051 (already lists both files in its write paths for legacy-truck render cleanup) |
| D2 Dead leftovers | 3 | `livery.ts` is imported only by `tests/render/VIS-003.test.ts` (live company livery lives in `src/data/vehicles/liveries.ts`); `render/roads.ts` has zero importers and is superseded by the renderer road mesh; `sim/save/validate.ts` is a four-line re-export shim of `src/save.ts` with zero importers. | **Proposed card** "Remove dead render modules and the save validate shim" (cleanup, size S); removing the files also removes or rewrites their test-only imports |

## Library batches (keep)

| Batch | Files | Reason |
|---|---|---|
| L1 Registry and contract scaffold | 10 | Reserved scaffold from FND-016 / FND-033 F-03. `src/generated/*.ts` hold empty arrays written by `scripts/gen-registries.ts`; `src/app/registries.ts` aggregates them; the three contract types describe registry entries. Imported only by `tests/contracts` (and the generator tests). Keep as library until the registry is adopted or retired (tracked by FND-033 F-03). |
| L2 Audio design and test oracles | 2 | `coverage.ts` is the sound coverage table checked by `tests/audio/AUD-025.test.ts`; `musicTheme.ts` holds the reference theme constants checked by the music tests. Live audio modules carry their own values. No `src/` importer. |
| L3 Stage 2 cargo and industry pack | 9 | Stage 2 cargo types, chains, industries and catalog views are covered by `tests/cargo`. Live cargo uses `data/cargo/catalog.ts`, `sim/cargo/runtime.ts`, `consumerDemand.ts` and `recipes.ts`. Keep as library until Stage 2 content is scheduled; wire then. |
| L4 Standalone simulation libraries | 4 | `sim/headless.ts` is the headless runner used by `scripts/headless.ts` and `tests/headless`, `tests/sim`; `data/vehicles/balance.ts` is balance reference data used by `scripts/balance.ts` and balance/fleet/vehicle tests; `sim/scenarios/live.ts` is the scenario start builder used by `tests/rivals` and `tests/save` (live start goes through `sim/rivals/runtime.ts`); `sim/world/industryProduction.ts` is a Stage 2 production helper used by `tests/cargo`. |

## File-by-file classification

| # | File | Lines | Class | Reason | Follow-up |
|---:|---|---:|---|---|---|
| 1 | `src/app/registries.ts` | 18 | Library | L1 registry scaffold | - |
| 2 | `src/audio/contracts.ts` | 6 | Library | L1 `AudioCue` contract for generated scaffold | - |
| 3 | `src/audio/coverage.ts` | 293 | Library | L2 sound coverage test oracle | - |
| 4 | `src/audio/musicTheme.ts` | 109 | Library | L2 reference theme constants for music tests | - |
| 5 | `src/contracts/data.ts` | 6 | Library | L1 `DataPack` contract | - |
| 6 | `src/contracts/save.ts` | 6 | Library | L1 `SaveMigration` contract | - |
| 7 | `src/data/cargo/stage1Catalog.ts` | 119 | Library | L3 Stage 1 catalog view over live catalog (test data) | - |
| 8 | `src/data/cargo/stage2.ts` | 104 | Library | L3 Stage 2 cargo data | - |
| 9 | `src/data/industries/chains.ts` | 123 | Library | L3 chain ids for Stage 2 chains | - |
| 10 | `src/data/industries/stage2.ts` | 134 | Library | L3 Stage 2 industry catalog | - |
| 11 | `src/data/industries/types.ts` | 51 | Library | L3 Stage 2 chain types | - |
| 12 | `src/data/maps/generators.ts` | 62 | Wire | W6 generator catalog | UI-058 + proposed W6 card |
| 13 | `src/data/maps/picker.ts` | 371 | Wire | W6 generator picker | UI-058 |
| 14 | `src/data/roads.ts` | 89 | Wire | W3 road surface data | RD-037, ECO-017 |
| 15 | `src/data/towns/names.ts` | 196 | Wire | W7 town name pool | proposed W7 card |
| 16 | `src/data/vehicles/balance.ts` | 497 | Library | L4 balance reference data | - |
| 17 | `src/generated/audio.ts` | 5 | Library | L1 generated empty registry | - |
| 18 | `src/generated/data.ts` | 5 | Library | L1 generated empty registry | - |
| 19 | `src/generated/render.ts` | 5 | Library | L1 generated empty registry | - |
| 20 | `src/generated/save.ts` | 5 | Library | L1 generated empty registry | - |
| 21 | `src/generated/sim.ts` | 5 | Library | L1 generated empty registry | - |
| 22 | `src/generated/ui.ts` | 5 | Library | L1 generated empty registry | - |
| 23 | `src/render/models/truck/animation.ts` | 427 | Delete | D1 test-only truck animator, not used by live fleet renderer | FLT-051 |
| 24 | `src/render/models/truck/cargo.ts` | 292 | Delete | D1 test-only truck cargo meshes | FLT-051 |
| 25 | `src/render/models/truck/livery.ts` | 369 | Delete | D2 test-only livery colour helper | proposed D2 card |
| 26 | `src/render/roads.ts` | 75 | Delete | D2 zero importers, superseded road mesh | proposed D2 card |
| 27 | `src/sim/cargo/chains.ts` | 712 | Library | L3 Stage 2 production chains | - |
| 28 | `src/sim/cargo/demand.ts` | 393 | Library | L3 Stage 2 demand model | - |
| 29 | `src/sim/cargo/industries.ts` | 384 | Library | L3 Stage 2 industry helpers | - |
| 30 | `src/sim/cargo/stage2.ts` | 317 | Library | L3 Stage 2 cargo runtime pack | - |
| 31 | `src/sim/economy/awards.ts` | 321 | Wire | W5 awards not in live economy | ECO-015 |
| 32 | `src/sim/economy/cycles.ts` | 165 | Wire | W5 economic cycle not in live payments | ECO-019 |
| 33 | `src/sim/economy/roadCosts.ts` | 210 | Wire | W3 road upkeep cost model | ECO-017 |
| 34 | `src/sim/fleet/classRules.ts` | 202 | Wire | W5 cargo class rules not in live stop service | FLT-040 |
| 35 | `src/sim/headless.ts` | 359 | Library | L4 headless runner for scripts and tests | - |
| 36 | `src/sim/rail/reservations.ts` | 522 | Wire | W4 rail reservations not in live train handlers | RD-034, RD-035 |
| 37 | `src/sim/roads/buildTools.ts` | 329 | Wire | W2 road build tools | UI-056 |
| 38 | `src/sim/roads/congestion.ts` | 567 | Wire | W3 congestion model not in live truck path | RD-037 |
| 39 | `src/sim/roads/maintenance.ts` | 706 | Wire | W3 road maintenance and upgrades | ECO-017 |
| 40 | `src/sim/roads/pathCache.ts` | 720 | Wire | W3 road path cache not in live truck path | RD-037 |
| 41 | `src/sim/roads/surfaces.ts` | 656 | Wire | W3 surface speed limits not in live truck path | RD-037, ECO-017 |
| 42 | `src/sim/routes/templates.ts` | 561 | Wire | W1 route template data and builder | UI-061 |
| 43 | `src/sim/save/validate.ts` | 4 | Delete | D2 dead re-export shim, zero importers | proposed D2 card |
| 44 | `src/sim/scenarios/live.ts` | 126 | Library | L4 scenario start builder for tests; live start uses rivals runtime | - |
| 45 | `src/sim/towns/names.ts` | 511 | Wire | W7 town name picker | proposed W7 card |
| 46 | `src/sim/world/actions.ts` | 39 | Wire | W2 terraform preview actions | UI-055 |
| 47 | `src/sim/world/generate.ts` | 342 | Wire | W6 world generation from a generator definition | proposed W6 card |
| 48 | `src/sim/world/generators.ts` | 646 | Wire | W6 generator catalog runtime and preview | UI-058 + proposed W6 card |
| 49 | `src/sim/world/industryPlacement.ts` | 214 | Wire | W6 industry placement for generator maps | proposed W6 card |
| 50 | `src/sim/world/industryProduction.ts` | 117 | Library | L4 Stage 2 industry production helper | - |
| 51 | `src/sim/world/starts.ts` | 658 | Wire | W6 start presets for generated maps | UI-058 + proposed W6 card |
| 52 | `src/sim/world/terraform.ts` | 379 | Wire | W2 terraforming rules | UI-055 |
| 53 | `src/ui/panels/buildTools.ts` | 635 | Wire | W2 road build tool panel | UI-056 |
| 54 | `src/ui/panels/dealershipFilters.ts` | 430 | Wire | W1 dealership filter helpers | UI-062 |
| 55 | `src/ui/panels/fleetAlerts.ts` | 310 | Wire | W1 fleet alerts panel | UI-060 |
| 56 | `src/ui/panels/fleetViews.ts` | 105 | Wire | W1 saved fleet views helpers | UI-062 |
| 57 | `src/ui/panels/mapModes.ts` | 535 | Wire | W1 map mode helpers | UI-054 |
| 58 | `src/ui/panels/mapPicker.ts` | 662 | Wire | W1 new-game map picker panel | UI-058 |
| 59 | `src/ui/panels/minimap.ts` | 565 | Wire | W1 minimap panel | UI-054 |
| 60 | `src/ui/panels/news.ts` | 170 | Wire | W1 town news panel | UI-060 |
| 61 | `src/ui/panels/roadTools.ts` | 154 | Wire | W2 road tool panel helpers | UI-056 |
| 62 | `src/ui/panels/routeFinance.ts` | 378 | Wire | W1 route finance panel | UI-061 |
| 63 | `src/ui/panels/routeTemplates.ts` | 269 | Wire | W1 route templates panel | UI-061 |

## Notes and limits

- Reachability means "imported by the live graph from `src/main.ts`". A file imported by a
  reachable module through a type-only import still counts as reachable.
- `src/render/roads.ts` has no importer in `src/`, `tests/`, `scripts/` or `packages/`.
  `src/sim/save/validate.ts` has no importer anywhere.
- Registry scaffolding (L1) and Stage 2 pack (L3) are intentional library code, not dead code.
  If the project decides to drop the registry (FND-033 F-03), L1 becomes a delete batch.
- The proposed D2, W6 and W7 cards are not on the board yet; the reviewer or taskmaster should
  add them to `docs/backlog/` when the board is next synced.
