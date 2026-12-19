# Save, persistence and migration safety analysis (FND-032)

Analysis of Tycoon 3D saving, loading, slots, autosave, export/import and migrations on `main` at `123f128` (2026-12-19).

Method:

- Read `src/save.ts`, `src/sim/save/*` (schema, migrate, validate, v5–v14, vehicleUnlocks), `src/sim/core/state.ts`, `src/sim/world/mapSize.ts`, `src/ui/panels/menu.ts`, `src/ui/panels/saveUi.ts` and the save wiring in `src/main.ts`.
- Ran focused save tests: `bun test tests/save` → 35 pass, 0 fail, 6790 expect() calls, 7 files (16.63 s).
- Ran read-only `bun -e` probes against `Simulation.newGame`, `createNewGameWithMapSize(256, 7)`, `validateGameState`, `saveGame`/`loadGame`, slot saves, autosave, export/import and the stale `src/sim/save/validate.ts` entry point.

## 1. What exists

| Part | Where | Notes |
|---|---|---|
| Current save version | `src/sim/core/state.ts:12` | `SAVE_VERSION = 14`; key `tycoon3d.save.v14` (`src/save.ts:7`). |
| Legacy single save | `src/save.ts:37-89` | `saveGame` writes JSON; `loadGame` reads the v14 key, else tries old keys v13..v5 and migrates. |
| Validation | `src/save.ts:11-28`, `src/sim/save/v8.ts`, `v9.ts`, `v11.ts`, `v12.ts`, `v13.ts`, `v14.ts` | Layered checks: v14 → v13 → v12 → v11 → v9 → v8. `v10` and `v14` have no separate base validator of their own beyond the layers. |
| Migrations | `src/sim/save/migrate.ts:14-58`, `v5.ts`..`v14.ts` | Chain v5 → v6 → v7 → v8 → v9 → v10 → v11 → v12 → v13 → v14. |
| Manual slots | `src/ui/panels/menu.ts:16-236` | 3 slots, key `tycoon3d.save.slot.<n>`, record `{ version: 1, metadata, state }`; state validated with `validateGameState`. |
| Autosave | `src/ui/panels/saveUi.ts:25-28, 255-379, 690-704` | One rolling key `tycoon3d.autosave.v1`, record `{ version: 1, savedAt, metadata, state }`; written every 2 game days while playing (`src/main.ts:1816`). |
| Export / import | `src/ui/panels/saveUi.ts:112-191, 655-690` | Export builds a JSON file from a validated copy; import accepts a raw state or a stored record, migrates older valid versions, refuses files over 5 MB (`MAX_IMPORT_BYTES`, line 28). |
| Tests | `tests/save/*.test.ts` (7 files, 35 tests) plus `tests/ui/UI-010.test.ts`, `UI-013.test.ts`, `tests/cargo/CRG-021.test.ts`, `CRG-022.test.ts`, `tests/vehicles/VEH-014.test.ts`, `tests/sim/fleet/bulk.test.ts`, `tests/world/mapSize.test.ts` | v5–v7 fixtures, fuzz, slots, autosave, export/import, livery, fleet views, rail/water/air saves and 256-map wrappers. |

The basic save pipeline is strong: current v14 round-trips, v5–v13 fixtures migrate and validate, corrupt/unknown saves return errors instead of throwing, slots and autosave validate copies of state, and storage errors (quota, private mode) return `{ ok: false, error }` instead of crashing.

## 2. What is weak, missing and risky

### S-01 (High, release blocker) 256×256 games cannot be loaded, slotted, autosaved, exported or imported in the live app

Evidence:

- `validateV8GameState` requires `data.mapSize === SETTINGS.mapSize` (`src/sim/save/v8.ts:227`), and `SETTINGS.mapSize` is always the default 128 (`src/data/settings.ts:7-11`). So plain `validateGameState` rejects every valid 256×256 save.
- `src/sim/world/mapSize.ts:177-196` works around this by temporarily mutating `SETTINGS.mapSize` inside `withMapSizeSettings` (comment at lines 24-27 admits the validator is outside the card's write paths). The helpers `saveGameWithMapSize`, `loadGameWithMapSize` and `validateGameStateWithMapSize` are used only by `tests/world/mapSize.test.ts` (and `tests/fleet/FLT-023.test.ts`); no production module imports them.
- The live app imports plain `loadGame`/`saveGame` (`src/main.ts:14`, `1322`, `1370`), and slots/autosave/export/import all call `validateGameState` directly (`src/ui/panels/menu.ts:179`, `src/ui/panels/saveUi.ts:91-98`, `131-160`).
- Probe on `createNewGameWithMapSize(256, 7)` (JSON 538,691 chars):

| Live path | Result |
|---|---|
| `validateGameState(256 state)` | `false` |
| `validateGameStateWithMapSize(256 state)` | `true` |
| `saveGame(256 state)` | `{ ok: true }` (unvalidated write) |
| `loadGame()` | `Saved game is not valid.` |
| `loadGameWithMapSize()` | `ok: true` |
| `saveGameToSlot(1, 256 state)` | `This game state cannot be saved.` |
| `writeAutosave(256 state)` | `This game state cannot be autosaved.` |
| `buildSaveExportFile(256 state)` | `This game state cannot be exported.` |
| `parseImportedSave(256 JSON)` | `The save file is not a valid Tycoon 3D save.` |

Related live gap (for the UI/player-experience cards): the map picker (`src/ui/panels/mapPicker.ts`, 661 lines) and the scenario modules (`src/sim/scenarios/framework.ts`, `src/sim/scenarios/five.ts`, `src/data/scenarios/framework.ts`) are not imported by `src/main.ts` or `src/ui/panels/menu.ts`, and `index.html` has no map-picker markup. New game in the live app is always `Simulation.newGame()` with the default 128 map (`src/main.ts:100`, `1552`). Release notes claim "128×128 and 256×256 maps" and scenarios, so once these features are wired into the live UI, saving them will fail exactly as probed above.

Missing: a save test that runs 256×256 through `saveGame`/`loadGame`, slots, autosave, export/import and UI controllers; no test starts a 256 game through the live new-game flow.

Best next step:

1. **Card (lane foundation, integration, size M): "Validate both map sizes in every save path".** Write paths: `src/sim/save/v8.ts`, `src/save.ts`, `src/sim/world/mapSize.ts`, `src/main.ts`, `tests/save/FND-015.test.ts` (or a new `tests/save/map-size.test.ts`). Acceptance: `validateV8GameState` accepts `mapSize` in `MAP_SIZES` (128 or 256) instead of `SETTINGS.mapSize`; `withMapSizeSettings` is removed; `bun test tests/save tests/ui/UI-010.test.ts tests/ui/UI-013.test.ts tests/world/mapSize.test.ts` covers 256 save/load, slot save/load, autosave, export/import and corrupt 256 rejection; full `bun run check`. This is the root fix; the wrapper hack disappears.
2. **Card (lane ui, integration, size M): "Mount map picker and scenario start in the live new-game flow".** Wire `MapPickerPanel`/scenario selection into the menu new-game action with `createNewGameWithMapSize`/scenario state; adds markup to `index.html`, state reset in `src/main.ts`, tests in `tests/ui/` and `tests/world/`. Depends on S-01 card for save correctness (or lands after it).

### S-02 (High, maintainability risk) Migration steps stamp the current `SAVE_VERSION`, and the chain re-pins by hand

Evidence:

- `migrateV7ToV8` (`v7.ts:157`), `migrateV8ToV9` (`v9.ts:55`), `migrateV9ToV10` (`v10.ts:22`), `migrateV10ToV11` (`v11.ts:23`), `migrateV11ToV12` (`v12.ts:20`), `migrateV12ToV13` (`v13.ts:20`) and `migrateV13ToV14` (`v14.ts:19`) all write `version: SAVE_VERSION` (today 14), not their own target version. Only v5→v6 and v6→v7 stamp a fixed version (6, 7).
- `src/sim/save/migrate.ts:27-52` re-pins the version back after steps 7→8, 8→9, 9→10, 10→11, 11→12 and 12→13 with `{ ...next, version: N }` comments ("stamps SAVE_VERSION; pin the step to vN so the chain reaches vN+1"). There is no pin for the step `from === 13` (it calls `migrateV13ToV14` directly, line 51).
- Consequence on the next save bump: if `SAVE_VERSION` becomes 15 and a `migrateV14ToV15` is added, a v13 (or older) save reaches step 13→14, which stamps version 15; the loop sees `version === CURRENT_SAVE_VERSION` and stops, so `migrateV14ToV15` never runs and v14-shaped data is returned as v15. Adding v15 also requires editing every existing pin and the loop.
- The loop stops after 10 iterations (`guard++ < 10`, `migrate.ts:22`). v5→v14 uses 9 steps, so one more version fits; a future v16 would make v5 saves return `null` even with correct step functions.
- Tests encode the coupling: `tests/save/RD-021.test.ts:308` asserts `migrateV10ToV11(v10).version` is `14`; `tests/save/RD-022.test.ts:264` asserts `migrateV11ToV12(v11).version` is `14`. Test names still say "v11"/"v12"/"v9".

Best next step:

**Card (lane foundation, size M): "Stamp explicit target versions in save migrations".** Write paths: `src/sim/save/migrate.ts`, `v7.ts`..`v14.ts`, `tests/save/FND-015.test.ts`, `tests/save/RD-021.test.ts`, `tests/save/RD-022.test.ts`, `tests/save/RD-023.test.ts`. Acceptance: every step returns its own target version (7→8 returns 8, 13→14 returns 14, …); `migrateSave` drops the version pins and derives the step budget from `CURRENT_SAVE_VERSION - FIRST_SAVE_VERSION`; a test adds a synthetic v15 step or asserts the chain accepts one extra version; step tests assert their target version instead of 14; `bun run check` passes.

### S-03 (Medium) Current-save validation accepts invalid company livery, and the old validator is still used by one test

Evidence:

- `isCompanyState` (`src/sim/save/v8.ts:185-197`) checks id, name, cash, debt and stats, but not `livery`. There is no `validateV10GameState`; v11+ validators build on v9 (`src/sim/save/v11.ts:145`), so livery is never validated on current saves. Probe: a v14 state with `company.livery = { nonsense: true }` passes `validateGameState` (returns a state).
- The game survives this because `loadSimState` silently replaces an invalid livery with `company_red` (`src/sim/core/state.ts`, `loadSimState`) and `readCompanyLivery` also falls back. So this is a validation-truthfulness gap, not a live crash: validation claims the save is valid while carrying invalid data.
- `src/sim/save/validate.ts` is a stale duplicate entry point with comments saying "current v8 save" that calls `validateV8GameState` directly. It has no production importers, but `tests/vehicles/VEH-013.test.ts:20, 152, 335` imports it to validate current v14 states, which bypasses the v9–v14 checks (recipes, rail, docks, airports, fleetViews).
- Unknown top-level fields are accepted (probe: an extra `someUnknownField` passes). That is usually harmless, but it means old/new field typos in hand-edited saves are not caught.

Best next step:

**Card (lane foundation, size S): "Finish v14 validation and remove the stale validator".** Write paths: `src/sim/save/v14.ts`, `src/sim/save/validate.ts`, `tests/vehicles/VEH-013.test.ts`, `tests/save/FND-015.test.ts`. Acceptance: `validateV14GameState` rejects an invalid `company.livery` (or normalizes it explicitly to `company_red`, matching migration) and a test covers it; `tests/vehicles/VEH-013.test.ts` imports `validateGameState` from `src/save`; `src/sim/save/validate.ts` is deleted or re-exports `src/save.ts`; `bun run check` passes.

### S-04 (Medium) The single legacy save writes state without validation

Evidence: `saveGame` (`src/save.ts:37-44`) only does `localStorage.setItem(KEY, JSON.stringify(state))`. Slots (`menu.ts:179-207`), autosave (`saveUi.ts:255-278`) and export (`saveUi.ts:91-98`, `112-122`) all validate a JSON copy first. A state that fails validation can be written by `saveGame`, then `loadGame` refuses it with "Saved game is not valid." This is unlikely from the normal sim loop, but it is an inconsistency in the save contract and makes the legacy save the weakest channel.

Best next step:

**Card (lane foundation, size S): "Validate the legacy save before writing".** Write paths: `src/save.ts`, `tests/save/FND-007.test.ts` or `tests/save/FND-015.test.ts`. Acceptance: `saveGame` validates a JSON copy (same rule as slots/autosave) and returns a clear error for invalid state; 256-map handling comes from S-01; existing save/load tests pass; `bun run check` passes.

### S-05 (Low-Medium) Legacy-key fallback stops at the first bad old key; HUD load button ignores slots and autosave

Evidence:

- `loadGame` (`src/save.ts:46-89`) loops old keys from v13 down to v5 and returns `Saved game is not valid.` as soon as a key exists but is corrupt/invalid, instead of continuing to an older valid key. A corrupt v13 leftover blocks a valid v12 backup.
- `legacyKeys()` (`src/save.ts:31-35`) covers only `tycoon3d.save.v5..v13`; it does not know about slots or autosave. `hasSave()` (`src/save.ts:91-98`) returns true for a corrupt legacy key and false when only slots/autosave exist. `src/main.ts` uses `hud.setLoadAvailable(hasSave())`, so the top-bar Load indicator is not a reliable "any save exists" signal.

Best next step:

**Card (lane foundation, size S): "Keep trying older legacy keys and make hasSave reflect all saves".** Write paths: `src/save.ts`, `src/ui/panels/menu.ts`, `src/ui/panels/saveUi.ts`, `src/main.ts`, `tests/save/FND-015.test.ts`. Acceptance: `loadGame` skips a corrupt old key when a lower valid key exists (or reports a clear "newer backup is corrupt, loaded older" error); `hasSave`/load indicator matches the three save channels; tests cover corrupt-high/valid-low keys; `bun run check` passes.

### S-06 (Low-Medium) Import limit vs export size, and autosave cost at large saves / high speed

Evidence:

- Fresh save size measured: 128×128 fresh game JSON = 145,023 chars (~142 KB); 256×256 fresh game JSON = 538,691 chars (~526 KB). `buildSaveExportFile` has no size limit (`saveUi.ts:112-122`), while import refuses `text.length > 5 MB` (`saveUi.ts:28, 134`, also `file.size > 5 MB` at line 655). A late-game 256 map with roads, rail, docks, airports, vehicles, routes, ledger and lots could grow toward the cap with no test near it. The import cap also counts UTF-16 code units, not bytes (the JSON is ASCII today, so the difference is small).
- Autosave runs synchronously from the frame loop (`src/main.ts:1816` → `saveUi.ts:690-704`) every 2 game days. At 1x that is every 4 real seconds; at higher speeds it is much more frequent, and each write does a full `JSON.stringify` + `localStorage.setItem` of the whole save (145 KB for 128 fresh, 527 KB for 256 fresh, plus late-game growth). No test measures autosave time on a large 256 save.

Best next step:

**Card (lane ui / qa, size S): "Guard save size and measure autosave cost".** Write paths: `src/ui/panels/saveUi.ts`, `tests/ui/UI-013.test.ts`, `tests/save/FND-015.test.ts` (plus `src/main.ts` if throttling changes). Acceptance: export warns or refuses when the JSON exceeds the import limit; import/export round-trip a large late-game 256 save; a test measures `maybeAutosave` on a 256 state and sets a budget (or throttles autosave by real time on high speed); `bun run check` passes.

### S-07 (Low) Save-slot metadata counts only trucks and trusts stored metadata

Evidence:

- `createSaveSlotMetadata` (`src/ui/panels/menu.ts:116-135`) counts only vehicles with `transport === 'truck'` and falls back to the legacy truck; the menu and saves panel show "Trucks: N" (`saveUi.ts` slot row). A fleet of trains, ships and planes shows `Trucks: 0` even when the company owns many vehicles.
- `parseStoredSlot` (`menu.ts:137-160`) trusts a valid stored `metadata` object (`line 146`) without comparing it to `createSaveSlotMetadata(validated)`, so an edited/stale slot record can show wrong company/cash/day until loaded.

Best next step:

**Card (lane ui, size S): "Show full fleet counts and derive slot metadata from state".** Write paths: `src/ui/panels/menu.ts`, `src/ui/panels/saveUi.ts`, `tests/ui/UI-010.test.ts`, `tests/ui/UI-013.test.ts`. Acceptance: slot/autosave rows show total vehicles (or trucks + other modes) and recompute metadata from the validated state; tests cover a mixed train/ship/plane fleet and stale metadata; `bun run check` passes.

### S-08 (Watch) Save validation is coupled to current content data, and docs are stale

- `validateV9GameState` calls `getIndustry(ind.typeId)` for every saved industry (`src/sim/save/v9.ts:147-177`), and `validateV8GameState` calls `validateFleetState` against current fleet/content rules. Removing or renaming an industry or vehicle type in `src/data/` can make old saves fail validation. There is no stated content-compatibility policy or fixture for retired content. Recommendation: when content changes, keep migrations/fixtures for retired IDs, or document that old saves with retired content are rejected.
- Docs and comments drift from the code: `docs/ARCHITECTURE.md:180-181` calls v8 the current save and v9+ the target, and the migration chain "v5 to v8"; `src/sim/save/validate.ts:7-8` says current v8; test names in `tests/save` still say v9/v11/v12 while asserting version 14. These should be fixed with the doc audit card (`QA-028`).

## 3. Test coverage map

| Area | Covered by | Status |
|---|---|---|
| v5, v6, v7 fixtures → v14 + old-key load | `tests/save/FND-007.test.ts`, `FND-015.test.ts`, `QA-007.test.ts`, `tests/save/RD-021..023.test.ts` | Good |
| Fuzz and corrupt saves | `QA-007.test.ts`, `FND-015.test.ts` | Good (truncated, wrong type, missing fields, unknown versions) |
| v7→v8, v8→v9, v9→v10 | `tests/save/FND-007.test.ts`, `tests/cargo/CRG-021.test.ts`, `tests/vehicles/VEH-014.test.ts` | Good |
| v10→v11, v11→v12, v12→v13, v13→v14 | `tests/save/RD-021..023.test.ts`, `tests/sim/fleet/bulk.test.ts` | Good, but step tests assert version 14 (coupling) |
| Slots, autosave, export/import UI | `tests/ui/UI-010.test.ts`, `tests/ui/UI-013.test.ts` | Good for 128 map and small files |
| 128-map live save/load | `tests/save/*`, `tests/sim/fleet/bulk.test.ts` | Good |
| 256-map save/load | `tests/world/mapSize.test.ts` only via wrapper helpers | Missing in live paths (`saveGame`, slots, autosave, export/import) |
| Current-save livery validation | `tests/vehicles/VEH-014.test.ts` tests fallback on load/read | Missing rejection/normalization in `validateGameState` |
| Legacy corrupt-high-key fallback | none | Missing |
| Large save size near 5 MB / autosave cost | none | Missing |

## 4. Prioritized next steps

1. **Fix 256×256 save validation in every path (S-01, release-critical once map picker/scenarios are wired).** Integration card: `src/sim/save/v8.ts`, `src/save.ts`, `src/sim/world/mapSize.ts`, `src/main.ts`, tests. Removes the `SETTINGS.mapSize` mutation hack.
2. **Wire map picker and scenarios into live new game (S-01 related).** Integration UI card; depends on item 1 for saving.
3. **Pin migration target versions and remove manual pins (S-02).** Do this before the next save version bump; also raise the loop budget.
4. **Harden v14 validation and delete the stale validator (S-03).**
5. **Validate legacy save before write; fix legacy-key fallback and `hasSave` (S-04, S-05).**
6. **Size guard, autosave cost, slot metadata (S-06, S-07).**
7. **Docs and test-name cleanup (S-08)** with the release-readiness audit (`QA-028`).

## 5. Files reviewed

`src/save.ts`, `src/sim/save/schema.ts`, `migrate.ts`, `validate.ts`, `v5.ts`–`v14.ts` (key sections), `src/sim/core/state.ts`, `src/sim/world/mapSize.ts`, `src/ui/panels/menu.ts`, `src/ui/panels/saveUi.ts`, `src/main.ts` (save wiring, lines 14, 100, 1322, 1370, 1552, 1586-1604, 1816), `docs/ARCHITECTURE.md` §11, `tests/save/*.test.ts`, `tests/ui/UI-013.test.ts`, `tests/world/mapSize.test.ts`, `tests/vehicles/VEH-014.test.ts`, `tests/vehicles/VEH-013.test.ts`.
