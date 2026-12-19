# UI-036 — HUD, panels, UX and onboarding analysis

Status: analysis only. No source files changed in this card.
Scope: what exists, what is weak, what is missing, risks and card-sized next steps for the HUD, panels, menus, tutorial and onboarding. Findings cite the current code; the open items from `docs/qa/accessibility.md` and `docs/qa/browser-matrix.md` are checked against the code.

## 1. What exists

### Entry points (live in `src/main.ts` and `index.html`)

- Top bar (`index.html:13-37`): money, date, speed controls, Panels (`O`), Menu, Save, Load, Saves, Settings.
- Left toolbar (`index.html:40-62`): View, Road, Bulldoze, Build depot, Build truck stop, Buy truck, Add orders with key badges 1-7 and cost labels (`#road-cost`, `#depot-cost`, `#station-cost`, `#truck-cost`).
- Transport toolbar (`index.html:65-77`): Rail (8), Dock (9), Airport (0).
- Panel bar (`index.html:80-90`): Fleet (F), Routes (L), Buy (V), Alerts (N), Overview (O).
- Mode panels: `#road-panel` (build/remove, `B`/`M`), `#rail-panel`, `#dock-panel`, `#airport-panel` with hint lines, `#chains-panel`.
- Right column: `#truck-panel`, `#profit-panel`, `#orders-panel` (`index.html:140-175`), `#tutorial-root`, `#help` with Hide button (`index.html:178-197`), `#hud-host` shared panel host (`index.html:200-206`), cursor info, toast (`role="status"`), tile cursor readout (`aria-live="polite"`), save panel dialog, onboarding overlay and main menu.
- The HUD controller is `src/ui/core/hud.ts`; panel wiring is in `src/ui/hud.ts`, `src/ui/panels/fleetWiring.ts`, `src/ui/panels/orderWiring.ts`, `src/ui/panels/selection.ts`, `src/ui/panels/buyVehicle.ts`.

### Shared panel host (UI-019)

- `src/ui/panels/hudShell.ts`: `HUD_PANEL_IDS = ['fleet', 'routes', 'buy', 'alerts', 'view']` (line 10), per-panel hotkeys `HUD_PANEL_HOTKEYS` (KeyF, KeyL, KeyV, KeyN, KeyO), one panel open at a time, Escape closes and focus returns, `isBlocked` guard. `main.ts:1730-1741` registers all five; `main.ts:1742-1768` overrides `buy` (live dealer or picker), `view` (overview + `liveView.mountPanel`), `fleet`, `routes`, `alerts`.
- Default content is `renderShellPanel()` (`main.ts:1638-1717`).

### Menus, settings, saves (UI-010)

- `src/ui/panels/menu.ts`: main menu (New game, Load, Save, Settings, New player guide), 3 manual slots, views main/slots/settings, `UI_SETTINGS_KEY`.
- `src/ui/panels/settings.ts`: sections `sound | graphics | camera | labels | keybinds` (`SettingsSection`, line 58), keybind rows with rebind and reset, `KeybindManager` from `src/ui/panels/keybinds.ts`.
- `src/ui/panels/saveUi.ts`: saves panel with export/import and manual slots.
- `src/ui/panels/settings.ts` and `menu.ts` are in the 514 top-bar event-handler block in `main.ts` 514-1150; see `analysis-code-architecture.md` for size risks.

### Tutorial and onboarding (UI-011, UI-014, UI-033)

- `src/ui/panels/tutorial.ts`: six steps (roads, stops, depot, truck, orders, unlock), each watches live state and ticks off; skip is saved under `tycoon3d.tutorial.v1`; finishing dismisses the panel; it only reads state.
- `src/ui/panels/polish.ts`: `PolishController` (viewport classes `ui-compact` / `ui-regular` / `ui-large`), `applyPolishToDocument`, `OnboardingGuide` (first-run guide from the main menu, Escape closes and stores dismissal; `New game` walks the guide then starts the map and mounts Getting started; `main.ts:1600-1612`).
- Firefox 114-120 `:has()` fallback classes are now live: `main.ts:183-186` sets `road-tool-open` and `tutorial-visible` on the root, with fallback rules in `src/style.css:619` and `src/ui/panels/polish.css:300-302`. The open `docs/qa/browser-matrix.md` Known issue 1 is addressed by UI-033 (`tests/ui/UI-033.test.ts`).

### Keybinds and keyboard (UI-030, UI-031)

- `src/ui/panels/keybinds.ts`: 23 actions (`KEYBIND_ACTION_IDS`, lines 50-84), defaults match the `main.ts` switch. `SettingsController` receives the same `keybinds` instance (`main.ts:1782-1791`), so rebinds write to the live `KeybindManager`.
- `main.ts:1186-1317`: one `keydown` listener with guards for settings, saves Escape, menu, editable targets and native control keys; `tileCursorActive` makes arrows move the tile cursor instead of the camera; `Enter`/`Space` apply; `K` toggles. `keys` set uses `keybinds.resolveCode` for both down and up (`main.ts:1198`, `1317`).
- Keyboard tile cursor and live readout `#tile-cursor-readout` are in `index.html:210`; the canvas has `aria-describedby="controls-summary"` (`index.html:9-10`). Both were the fixes for P2-A11Y-03 and P3-A11Y-02.
- `HUD_PANEL_HOTKEYS` are handled by `HudShell` (`src/ui/panels/hudShell.ts`, `keydown` capture at line 130) and are not remappable; the main switch only handles 1-0, K, U, C, H, I, R, B, M, Escape.

### Live overlays and view controls

- `U` → `liveView.cycleOverlay()` (`main.ts:1256`, `src/render/liveView.ts:114-115`), `C` top-down, `H` follow selected, `I` isometric. `NetworkOverlayLayer` (routes, flow, catchment) is created in `src/render/renderer.ts:137`, toggled by `setOverlayMode` (`renderer.ts:576-582`), refreshed by `refreshOverlays` (`renderer.ts:602-605`).

### Accessibility and browser matrix status

- `docs/qa/accessibility.md`: verdict — no P0/P1/P2/P3 issue open; P2-A11Y-01/02/03 and P3-A11Y-01/02 fixed by UI-030/UI-031. Confirmed in code: active state sync (`aria-pressed`), keyboard tile cursor, danger token contrast, canvas description all present.
- `docs/qa/browser-matrix.md` known issues: 1 (`:has()` fallback) addressed by UI-033; 2 Safari `backdrop-filter` (P3, cosmetic, optional `-webkit-` prefix); 3 Safari 16.4+ `scrollbar-width: thin` (P3, cosmetic); 4 native `title` tooltips look different per OS (P3, text and focus consistent).

## 2. What is weak

### W1. Many built panels are not wired into the live HUD (dead ends)

A grep of `src` (not tests) shows these panels are imported only by tests or by each other, never by the live wiring:

- `financePanel` (ledger with chart and day rows), `minimap`, `mapModes` (normal/flow/catchment/route view switcher), `mapPicker` (new map size/seed picker), `news` (town news), `fleetAlerts` (fleet alerts grouped by cause with one-click fixes), `routeTemplates`, `routeFinance` (route P&L, load factor), `ordersPanel`, `dealershipFilters`, `roadTools`, `buildTools` (road build tool info/ghost), and `fleetAlerts` (there is no import from `src/ui` at all).
- `renderShellPanel` (`main.ts:1638-1717`) gives plain text summaries for fleet, routes, buy and alerts instead of the live panels that exist (`fleetPanel`, `routePanel`, `orderEditor`, `fleetAlerts`, `routeFinance`). `view` mounts `liveView.mountPanel` with a generic overview paragraph. So the Player sees two parallel worlds: rich panels in `tests/ui/*` and plain text lists in the live game.
- `mapModes` would give the player a visible switcher for the overlays that `U` cycles invisibly; `minimap` would give orientation on large maps; `mapPicker` would let the player pick the map; `news` would give town context; `financePanel` is the only ledger view. None of that is reachable in play.
- Evidence: `src/ui/panels/` files exist with own tests (`tests/ui/UI-008.test.ts`, `UI-012.test.ts`, `UI-017.test.ts`, `UI-021.test.ts`, `UI-023..UI-029`, etc.) but `main.ts` does not import them. `tests/ui/UI-019.test.ts` only checks the shell.

### W2. `roadTools`/`buildTools` (road build tool, road modes, terraform) is not the live road tool

- The live road tool is `main.ts` `#road-panel` with `roadMode` `build | remove` and `roadAnchor`; `RoadToolsPanel` and `BuildToolsPanel` (with `BUILD_TOOL_MODES` including `terraform`) are never mounted. `main.ts:271-276` creates rail, dock and airport tools only. So terrain tools and the unified build tool info are not reachable. (See also RD-025 for the tool/module gap in `docs/design/analysis-networks.md`.)

### W3. Help text, tutorials and key badges disagree with live keys

- Help copy (`index.html:194`) lists `1-7: tools. 8: rail. 9: dock. 0: airport. F: fleet. L: routes. V: buy vehicles. N: alerts. O: overview.` It does **not** list `U`, `C`, `H`, `B`, `M`, `R`, `K` (tile cursor is listed in `#controls-summary` but not the help paragraph). The overview text (`main.ts:1711-1716`) does list `U`, `C`, `H`.
- `HUD_PANEL_HOTKEYS` (F/L/V/N/O) are not in `KEYBIND_ACTION_IDS`, so the Settings keybind screen cannot rebind or reset them, while the panel-bar titles (`title="Fleet manager (F)"` etc., `index.html:83-87`) hard-code the letters. A rebind of `toolRoad` (Digit2) updates the action map and the main switch, but the toolbar badge text (`<span class="key">2</span>`) stays "2".
- `#controls-summary` (`index.html:10`) hard-codes "1 to 7 choose tools, 8 rail, 9 dock, 0 airport. Space pauses. K turns on the keyboard tile cursor... F, L, V, N and O open panels." Same static text after rebinds.
- Risk: a player who rebinds keys sees old letters in tooltips and badges, and screen-reader users keep the old description. Severity: medium (usability + accessibility accuracy).

### W4. Build tool preview dead-end on water (from RD-025, verified against current `main.ts`)

- `buildToolPreview()` (`main.ts:287-297`) returns `null` outside the map, on water or without a hovered tile. The dock tool can be valid on shore tiles next to water, so the preview and the "Cannot build on water" reason from the dock quote are hidden. `commitDock` has its own checks (around `main.ts:427-445`), so placement still works on the right tile, but the feedback loop (green/red ghost, reason line) is missing on water hover. Severity: medium for UX, low for correctness.

### W5. Toast and feedback for tool modes

- Selecting rail/dock/airport toasts the mode label and hint (`main.ts:365`, `376`, `387`, `707-712`), which is good. But tool mode panels `#rail-panel`, `#dock-panel`, `#airport-panel` also show hints; only `#road-hint`, `#rail-hint`, `#dock-hint`, `#airport-hint` exist, with no `aria-live` on them (`index.html:97`, `109`, `120`, `131`). Screen-reader users hear the toast (`#toast` has `role="status"`) only.
- Error toasts use `hud.toast(message, 'error')` — a single `role="status"` region; errors are not role `alert` and are not persistent. A missed error disappears on the next toast.

### W6. The panels' layout is a single scroll host; no search or grouping

- `#hud-host` (`index.html:200-206`) is one scrollable region; fleet/routes lists rendered by `shellList` are flat `<li>` rows (`main.ts:1652-1656`). With many vehicles/routes the list is hard to scan; there is no per-transport filter or search. `fleetList` / `dealershipFilters` modules exist but are not mounted.

### W7. Main menu and onboarding flow details

- `menu.ts` has `New game`, `Load`, `Save`, `Settings`, `New player guide`; `New player guide` opens the onboarding overlay, but after a dismissed tutorial (`tycoon3d.tutorial.v1` skip), there is no way to replay the tutorial from Settings or the menu — only `tutorialPanel?.reset()` exists in code (`main.ts:1358`, `1536`) for new game. A player who skips or finishes cannot revisit "How to play" steps except the static `#help`.
- `OnboardingGuide.beginNewGame(startNewGame)` (`main.ts:1554`) walks the guide before the map starts; its dismissal is stored, so a second new game skips it. Fine. But there is no "Skip guide" confirmation or "show again" toggle visible in `#help`.
- There is no pause of the simulation while the main menu/overlays are open beyond the input guard; the loop keeps ticking behind the menu (risk for first-minute confusion; check `frame()` in `main.ts` — not a UI finding by itself).

### W8. `saveUi` vs menu Save/Load duplication

- Top bar has Save, Load and Saves (`index.html:32-34`), and the menu has Save and Load views (manual slots). `saveUi.isOpen` is in `isBlocked`; `menu` also blocks. Same storage? `menu.ts` uses `UI_SETTINGS_KEY` and 3 manual slots; `saveUi` uses manual slots and export/import. Two flows for the same thing can disagree in copy (labels) and in what "Save" does — top bar Save shows a toast (`main.ts:207` area) while Saves opens the panel. Risk: player cannot tell which one is autosave, manual slot or export. Severity: low-medium.

## 3. What is missing

1. A visible way to reach `financePanel`, `minimap`, `mapModes`, `mapPicker`, `news`, `fleetAlerts`, `routeTemplates`, `routeFinance`, `dealershipFilters`, `ordersPanel` (or delete them from the "done" count). Today the player cannot open a finance ledger, change the map mode, see a minimap, filter dealerships or see fleet alerts grouped by cause with fix buttons.
2. A "Replay tutorial" action in Settings/Help and a "New player guide" re-entry point from the help panel.
3. Keybind coverage for panel bar keys (F/L/V/N/O) and the view keys (U/C/H, B/M/R) in `KEYBIND_ACTION_IDS`, plus dynamic badge/tooltip/help text that reads the resolved key code.
4. A `role="alert"`/`aria-live` line for build errors and mode hints, or make `#toast` announce errors assertively; mark `#rail-hint` etc. as `aria-live="polite"`.
5. A non-`title` tooltip for critical help (`docs/qa/browser-matrix.md` Known issue 4, P3), or keep `title` and add `aria-describedby` for the key badges.
6. A unified build tool entry for road/terraform (`buildTools`, `roadTools`), or a clear decision to retire them; see RD-025.
7. `backdrop-filter` `-webkit-` prefix and `scrollbar-width` fallback (Safari 16.4-17, P3, cosmetic, from `docs/qa/browser-matrix.md`).
8. A debug/QA "given" hook is not needed; the first-session path is covered by QA-029.

## 4. Risks

- **Duplicate panel worlds (W1)** is the largest UX risk: features look done in tests and PRs but are unreachable in play. It also makes "what exists" reports wrong. Fixing it is mostly mounting, but each mount needs a host slot and tests.
- **Keybind drift (W3)** grows: every new key added to `main.ts` switch but not to `KEYBIND_ACTION_IDS` or help text repeats the problem. A single source (e.g. generated from `keybinds.ts` definitions) would stop it.
- **Help vs control summaries** are static HTML and drift from live defaults; UI-031 tests check `controls-summary` exists, not that it is accurate after rebind.
- **Dock/water preview dead-end (W4)** can make the dock tool feel broken on shore tiles because the ghost disappears while hovering water; the player gets no "place on the shore" reason until commit.
- **Menu/overlay focus and input locks**: `isBlocked` covers menu, settings, saves and onboarding; `document.activeElement` return is covered by `hudShell` tests. Remaining risk: a toast or panel opened while a dialog is open is not guarded in `hud.toast` (check `src/ui/core/hud.ts` toast rules; tests pass).
- **`main.ts` size** (1832 lines) concentrates top bar, key handling, panels and tool wiring in one module; every UI change risks merge conflicts across 14 agents. See `docs/design/analysis-code-architecture.md` (FND-033).

## 5. Card-sized next steps

| # | Proposal | Rough size | Files (write paths) |
|---|---|---|---|
| 1 | **UI-037 — Mount the finance ledger and fleet alerts in the live HUD**: add `finance` and the existing `fleetAlerts` panel (grouped alerts + one-click fix) to `HudShell` (e.g. under `view` or new panel ids), wire live callbacks. | M | `src/main.ts`, `src/ui/panels/hudShell.ts`, `src/ui/panels/fleetAlerts.ts`, `src/ui/panels/financePanel.ts`, `tests/ui/UI-037.test.ts` |
| 2 | **UI-038 — Add a map-mode switcher and minimap to the Overview panel**: mount `mapModes` and `minimap` in the `view` panel; `setOverlayMode` from the map mode; click minimap to pan. | M | `src/main.ts`, `src/ui/panels/mapModes.ts`, `src/ui/panels/minimap.ts`, `tests/ui/UI-038.test.ts` |
| 3 | **UI-039 — Replace the shell text lists with live fleet/route/orders panels**: mount `fleetPanel`/`routePanel`/`orderEditor` in `fleet`/`routes`; keep the shell fallback only when empty. | M | `src/main.ts`, `src/ui/panels/fleetWiring.ts`, `src/ui/panels/routePanel.ts`, `src/ui/panels/orderEditor.ts`, `tests/ui/UI-039.test.ts` |
| 4 | **UI-040 — Add the map picker to New game**: show `mapPicker` (size, seed, generator, preview) in the New game flow instead of default map. | M | `src/main.ts`, `src/ui/panels/mapPicker.ts`, `src/ui/panels/menu.ts`, `tests/ui/UI-040.test.ts` |
| 5 | **UI-041 — Mount town news and route finance**: add `news` (town feed) and `routeFinance` (route P&L) entries (e.g. inside routes and a town selection panel). | M | `src/main.ts`, `src/ui/panels/news.ts`, `src/ui/panels/routeFinance.ts`, `src/ui/panels/selection.ts`, `tests/ui/UI-041.test.ts` |
| 6 | **UI-042 — Make key badges, tooltips and help text follow the live keybinds**: render toolbar `key` badges, panel-bar labels, `title` and `#controls-summary` from `KeybindManager`; add panel/view keys to `KEYBIND_ACTION_IDS` so Settings can rebind them. | S–M | `src/main.ts`, `src/ui/panels/keybinds.ts`, `src/ui/panels/settings.ts`, `index.html`, `tests/ui/UI-042.test.ts` |
| 7 | **UI-043 — Add a "Replay tutorial" and "Show guide again" in Settings/Help**: clear the tutorial/onboarding keys and remount; add "How to play" re-entry. | S | `src/ui/panels/tutorial.ts`, `src/ui/panels/polish.ts`, `src/ui/panels/settings.ts`, `src/main.ts`, `tests/ui/UI-043.test.ts` |
| 8 | **UI-044 — Announce build errors and mode hints**: make error toasts `role="alert"` (or add a second assertive region), mark `#rail-hint`/`#dock-hint`/`#airport-hint`/`#road-hint` `aria-live="polite"`, and add a short dock water-shore hint to `buildToolPreview` (W4, needs RD-025 dock quote). | S | `index.html`, `src/ui/core/hud.ts`, `src/main.ts`, `tests/ui/UI-044.test.ts` |
| 9 | **UI-045 — Unify Save/Load/Saves copy and flow**: one "Save game" entry point, or clear labels ("Quick save", "Saves & export") and consistent toasts from `saveUi`/`menu`. | S | `src/ui/panels/saveUi.ts`, `src/ui/panels/menu.ts`, `src/main.ts`, `index.html`, `tests/ui/UI-045.test.ts` |
| 10 | **UI-046 — Safari CSS polish**: `-webkit-backdrop-filter` prefix and thin-scrollbar fallback, and a custom tooltip for the help key badges (Known issues 2-4). | S | `src/style.css`, `src/ui/panels/polish.css`, `index.html`, `tests/ui/UI-046.test.ts` |

Sequencing: items 1-3 give the largest visible gain (features already tested become reachable); item 6 prevents new drift and should come early if new keys are added; items 7-10 are small polish.

## 6. Evidence summary

- Code: `index.html`, `src/main.ts` (toolbar/tool/panel/keyboard wiring, `renderShellPanel`, `buildToolPreview`, `HudShell` registration, `OnboardingGuide`/`tutorialPanel` setup), `src/ui/hud.ts`, `src/ui/core/hud.ts`, `src/ui/panels/hudShell.ts`, `tutorial.ts`, `polish.ts`, `menu.ts`, `settings.ts`, `keybinds.ts`, `roadTools.ts`, `buildTools.ts`, `src/render/liveView.ts`, `src/render/renderer.ts`.
- Docs: `docs/qa/accessibility.md` (verdict: no open a11y issues), `docs/qa/browser-matrix.md` (known issues 1-4; issue 1 now addressed by UI-033 fallback classes), `docs/backlog/UI-036.md`.
- Tests: `tests/ui/UI-010..UI-033` (33 files incl. `UI-030`, `UI-031`, `UI-033`), `tests/ui/fleetList.test.ts`, `tests/a11y/QA-009.test.ts`, `tests/browser/QA-008.test.ts`, `tests/render/VIS-009.test.ts`, `tests/render/VIS-026.test.ts`.
- `bun run check` was not run for this docs-only card (agents run focused checks only; no source files changed). A grep/import check in `src` confirmed the "not imported by live code" list in W1/W2.

## 7. Open questions for the next cards

- Should the shell text lists stay as the empty-state fallback (so panels are never blank) when the live panels are mounted? Recommendation: yes.
- Should `HUD_PANEL_HOTKEYS` move into `keybinds.ts` so the Settings screen owns them? Recommendation: yes (UI-042).
- Should the terraform/build tool (`buildTools.ts`, `roadTools.ts`) be mounted or retired? See RD-025 and the architecture analysis; owner decision needed before UI work.
