# QA-042 — OpenTTD construction tools, UI and controls compared with Tycoon 3D

Status: analysis only. No source, test or config files changed.

Scope: compare OpenTTD's toolbars, rail/road/water/air build tools, terraforming, stations and airports, minimap, finance windows and key/mouse flow with the live Tycoon 3D browser UI. Every gap lists public OpenTTD sources with URLs and matching Tycoon 3D files, tests or DOM evidence. The report ends with card-sized proposals for a simple browser 3D interpretation of OpenTTD.

Method: OpenTTD facts come from the public OpenTTD wiki and the public OpenTTD source on GitHub. Tycoon 3D facts come from the current `main` tree (`index.html`, `src/main.ts`, `src/ui`, `src/render`, `src/sim`) and the tests in `tests/ui`, `tests/world` and `tests/sim`. No browser screenshot or play-through was used; "live" means wired in `index.html` and `src/main.ts` or backed by the existing runtime tests. Earlier UI analysis is in `docs/design/analysis-ui-ux.md` (UI-036); this report re-checks the current code rather than copying it.

## 1. Sources

### OpenTTD (public)

- Game interface (main menu bar, status bar, toolbar buttons, construction and company/map buttons): https://wiki.openttd.org/en/Manual/Game%20interface
- Hotkeys (F-keys, construction keys, order keys, arrow/zoom keys, `hotkeys.cfg`): https://wiki.openttd.org/en/Manual/Hotkeys
- Railway construction (toolbar buttons, autorail, signals, bridges, tunnels, remove/convert, joining): https://wiki.openttd.org/en/Manual/Railway%20construction
- Roadway construction (directional road, autoroad, depot, bus/truck stop, one-way, bridge/tunnel, clear toggle): https://wiki.openttd.org/en/Manual/Roadway%20construction
- Waterway construction (canal, lock, clear, depot, dock, buoy, aqueduct, dock placement, transfers): https://wiki.openttd.org/en/Manual/Waterway%20construction
- Airport construction (airport build window, airport types, rebuild/join station, hangars): https://wiki.openttd.org/en/Manual/Airport%20construction
- Landscaping (lower/raise/level, clear, buy land, trees, signs, drag and Ctrl rotate, cost by volume, autoslope): https://wiki.openttd.org/en/Manual/Landscaping
- Orders (order window, Go To, Skip, Delete, Full load, Transfer, Go via/non-stop, copy and shared orders): https://wiki.openttd.org/en/Manual/Orders
- Hidden features (Ctrl join station, Ctrl remove, Ctrl clone with orders, Ctrl-drag signals, Shift-click cost estimate, Esc cancel): https://wiki.openttd.org/en/Manual/Hidden%20features
- Economy (loans, monthly interest, Ctrl-click max borrow/repay, inflation, recession, property maintenance): https://wiki.openttd.org/en/Manual/Economy
- Towns (town directory, growth conditions, town information window): https://wiki.openttd.org/en/Manual/Towns
- OpenTTD source, main toolbar hotkeys (`MainToolbarHotkeys`): https://github.com/OpenTTD/OpenTTD/blob/master/src/toolbar_gui.h
- OpenTTD source, small map window (Contour, Vehicles, Industries, LinkStats, Routes, Vegetation, Owners; zoom, centre, town names): https://github.com/OpenTTD/OpenTTD/blob/master/src/smallmap_gui.cpp

### Tycoon 3D (live code and tests)

- DOM and layout: `index.html` (top bar lines 13-37, tool bar lines 40-62, transport bar lines 65-77, panel bar lines 80-90, road/rail/dock/airport panels lines 90-135, chains panel lines 137-140, right column lines 142-175, help lines 178-197, HUD host lines 199-206, cursor/toast/readout lines 208-211, save panel lines 213+).
- Tool/mouse/keyboard wiring: `src/main.ts` (tool state lines 160-170, build tools lines 273-334, rail/dock/airport commits lines 392-440, pointer flow lines 1028-1158, key switch lines 1208-1298, HUD shell registration lines 1730-1768).
- Keybinds: `src/ui/panels/keybinds.ts` (23 actions, `KEYBIND_ACTION_IDS` lines 29-53, defaults lines 57-82).
- Panel host and hotkeys: `src/ui/panels/hudShell.ts` (`HUD_PANEL_IDS` line 10, `HUD_PANEL_HOTKEYS` lines 17-23).
- Live panels/wiring: `src/ui/panels/buyVehicle.ts`, `fleetWiring.ts`, `orderWiring.ts`, `selection.ts`, `routePanel.ts`, `orderEditor.ts`, `settings.ts`, `menu.ts`, `saveUi.ts`, `tutorial.ts`, `polish.ts`.
- Build tools: `src/ui/tools/railBuild.ts`, `dockBuild.ts`, `airportBuild.ts`, `src/ui/panels/roadTools.ts`, `buildTools.ts`, `src/sim/roads/buildTools.ts`, `src/sim/world/actions.ts`, `terraform.ts`, `src/sim/water/docks.ts`, `src/sim/air/airports.ts`.
- Unwired panels checked: `financePanel.ts`, `minimap.ts`, `mapModes.ts`, `mapPicker.ts`, `news.ts`, `fleetAlerts.ts`, `routeTemplates.ts`, `routeFinance.ts`, `dealershipFilters.ts`, `ordersPanel.ts`, `roadTools.ts`, `buildTools.ts` (none imported by `src/main.ts`; `index.html` has no matching DOM except live `orders-panel`, `truck-panel`, `profit-panel`).
- Tests: `tests/ui/UI-002.test.ts` (buildTools/terraform panel view), `UI-007.test.ts` (finance view), `UI-008.test.ts` (map modes/minimap), `UI-009.test.ts` (fleet alerts), `UI-012.test.ts` (settings/keybinds), `UI-016.test.ts` (rail build), `UI-017.test.ts` (dock build), `UI-018.test.ts` (airport build), `UI-019.test.ts` (HUD shell/panels), `UI-021.test.ts` (live fleet/route/alert panels), `UI-022.test.ts` (live order editor), `UI-023..UI-026.test.ts` (town/industry/vehicle info and click selection), `UI-029.test.ts` (build tool mapping), `UI-030.test.ts` (tile cursor keybinds), `UI-032.test.ts`, `UI-033.test.ts`; `tests/world/terraform.test.ts`, `tests/sim/roads/buildTools.test.ts`.

## 2. Live Tycoon 3D UI in one page

- **Top bar** (`index.html:13-37`): money, date, speed buttons Pause/1x/2x/4x with `aria-pressed`, then Panels, Menu, Save, Load, Saves and Settings. There is no news ticker and no finance/loan button. `Space` pauses; the speed buttons are mouse-only.
- **Left column** (`index.html:40-90`): Tools View (1), Road (2), Bulldoze (3), Build depot (4), Build truck stop (5), Buy truck (6), Add order (7); rail/dock/airport transport bar Rail (8), Dock (9), Airport (0); panel bar Fleet (F), Routes (L), Buy (V), Alerts (N), Overview (O). Static key badges and `title` tooltips live in the HTML; cost spans `#road-cost`, `#depot-cost`, `#station-cost`, `#truck-cost` are live.
- **Mode panels** (`index.html:90-135`): Road has Build (B) / Remove (M) and `#road-hint`; Rail has Track, Bridge, Tunnel, Station, Depot buttons plus `#rail-hint`; Dock has River dock, Cargo harbour, Deep port, Boatyard plus `#dock-hint`; Airport has Airstrip, Regional, International, Hangar plus `#airport-hint`. `#chains-panel` ("Supply chains") sits below them.
- **Right column** (`index.html:142-175`): Truck panel (legacy single-truck status/cargo/alert), Profit panel (income/trip, running cost/min, invested, payback for one truck), and the legacy Orders panel (Add stop on map, Clear). These are single-truck panels, not the company finance or a company-wide fleet archive.
- **Info and overlays**: view-tool clicks open live info panels for a town, industry or vehicle (`selection.ts`; tests `UI-023..UI-026`). `U` cycles live network overlays (route/flow/catchment) through `liveView.cycleOverlay()` (`main.ts:1255-1257`; `src/render/liveView.ts:114-115`). `C` toggles top-down, `H` follows the selected vehicle, `I` isometric (`main.ts:1261-1266`). The help panel shows a static key list and has a Hide button (`index.html:178-197`).
- **Feedback**: `#toast` has `role="status"`, `#cursor-info` shows hover/build text, `#tile-cursor-readout` is an `aria-live="polite"` readout. Rail/dock/airport previews show a footprint, green/red validity, a ready cost label or a clear reason (`buildToolPreview`, `main.ts:285-334`); road/rail anchors and selected tool mode are reflected in the mode panels (`main.ts:354-383`).
- **No live DOM** for a minimap, finance ledger/graphs, or a terraform/landscape tool; see G2, G4, G5.

## 3. Comparison by area

### 3.1 Toolbars and window model

**OpenTTD** (`Game interface`, `Hotkeys`): one main menu bar split into Game controls, Map information, Company/industry information, Vehicle information, Zoom, Construction and Other. Buttons default to a single click and show a submenu or type picker on click-and-hold (for example rail/road types). Right-clicking a button shows its help. The 3D viewport has floating windows; F1-F12 and Shift+F1-F12 open major windows (pause, options, save, map/minimap, towns, subsidies, stations, finances, company, operating profit graph, league, fund industry, vehicle lists). Status bar shows date, company/news and money. Esc closes the active tool/window; Delete and Shift+Delete close windows; hotkeys are editable in `hotkeys.cfg`.

**Tycoon 3D**: fixed top bar plus a fixed left column and right column; one shared panel host (`#hud-host`) opens exactly one of Fleet, Routes, Buy, Alerts or Overview at a time (`hudShell.ts`; `UI-019`). Escape closes the open panel and returns focus. There are no movable/floating windows, no click-and-hold submenus, no right-click help, and no window hotkeys for town/finance/minimap/info lists. Panel and view keys are hardcoded; see 3.8.

**Gap G1 — fixed HUD host versus OpenTTD's menu bar and window shortcuts.** OpenTTD: `Game interface`, `Hotkeys`. Tycoon: `index.html`, `src/ui/panels/hudShell.ts` (`HUD_PANEL_HOTKEYS`), `src/main.ts:1730-1768`, `tests/ui/UI-019.test.ts`.

### 3.2 Rail construction

**OpenTTD** (`Railway construction`, `Hotkeys`): toolbar has directional track 1-4 (click-drag for non-diagonal), autorail A/5 (Ctrl removes), depot 7, waypoint 8, station 9, signal S, bridge B, tunnel T, clear/remove toggle R, convert rail C. Click-and-hold the main rail button selects rail type. Signals can be placed/dragged with Ctrl, station/waypoint placement supports Ctrl to join existing stations, and Ctrl-drag signals to next junction. Right/normal drag builds; Esc cancels a pending build; Shift+click gives a cost estimate. Tip: tunnels are often cheaper than bridges and have no speed limit.

**Tycoon 3D**: Rail panel has five modes: Track, Bridge, Tunnel, Station, Depot (`src/ui/tools/railBuild.ts:29-75`). Track/bridge/tunnel use a two-step span (click start or keyboard Enter, move, click/Enter to build; `main.ts:392-430`); station is a 1x3 platform beside track and depot is 2x2 beside track. Orientation is set by R for station placement only (`main.ts:1268-1275`). Previews show footprint, validity, cost label and reason for all three transport tools (`buildToolPreview`). Tests cover each mode (`UI-016`, `UI-029`).

**Missing:** signals and signal drag, waypoints, autorail (auto-curved/any-direction lines), multiple directional track buttons, rail type selector/dropdown and convert, remove mode inside the rail panel, station size/name choice, Ctrl-join stations, and rail cost estimate via Shift. Track/station/depot remain one fixed shape each.

**Gap G6 — rail toolbar and editing depth.** OpenTTD: `Railway construction`, `Hotkeys`, `Hidden features`. Tycoon: `src/ui/tools/railBuild.ts`, `index.html:99-110`, `src/main.ts:358-430`, `1268-1275`, `tests/ui/UI-016.test.ts`, `tests/ui/UI-029.test.ts`.

### 3.3 Road construction

**OpenTTD** (`Roadway construction`, `Hotkeys`, `Hidden features`): toolbar has directional build 1/2 (drag with half-tile precision), autoroad 3 (Ctrl removes), clear land 4, depot 5, bus station 6, truck station 7, one-way road 8, bridge B, tunnel T, clear/remove toggle R (or Ctrl toggles remove). Depots sell vehicles by clicking the depot. Roads, depots and stations can be built on slopes with the setting enabled. One-way roads use drag direction and can be laid over your own roads.

**Tycoon 3D**: live Road tool is a straight-line build or remove (B/M) between two clicked tiles or by drag (`main.ts:1049-1065`, `1105-1125`; `index.html:91-97`), with live cost in `#road-cost`; Bulldoze (3) checks road/depot/station records (`main.ts:629-631`; `actions.bulldoze` at `main.ts:742`); Build depot (4) and Build truck stop (5) place rotated (R) buildings. `roadTools.ts` and `buildTools.ts` model road, ramp, bridge and tunnel modes with ghost cost, but they are imported only by tests (`UI-002`, `tests/sim/roads/buildTools.test.ts`), not by `main.ts`.

**Missing:** autoroad/any-direction paths, one-way roads, bus stops versus freight truck stops, bridges/tunnels/ramps in the live road panel, slope building, road half-tile/free-direction drag, clear-land inside the road panel, and Ctrl-drag removal. The legacy single-truck Buy tool is not the OpenTTD depot-click purchase window; Buy vehicles in the panel bar is the live fleet dealer (`buyVehicle.ts`, `UI-020`).

**Gap G5 — live road tool is a straight line only; tested ramp/bridge/tunnel tools are unreachable.** OpenTTD: `Roadway construction`, `Hidden features`. Tycoon: `src/main.ts:1049-1125`, `index.html:90-97`, `src/ui/panels/roadTools.ts`, `src/ui/panels/buildTools.ts`, `src/sim/roads/buildTools.ts`, `tests/sim/roads/buildTools.test.ts`, `tests/ui/UI-002.test.ts`.

### 3.4 Water construction

**OpenTTD** (`Waterway construction`, `Hotkeys`): Docks toolbar has canal, lock, clear land, ship depot, dock, buoy and aqueduct. A dock can only be built on a slope connected to a water tile (sea, canal or river). Aqueduct ends must sit on sloped tiles. Ships are bought by clicking the shipyard, and feeder transfers need a station joined to the dock (Ctrl) plus transfer orders.

**Tycoon 3D**: Dock panel has four kinds with live previews, footprint, water access/depth checks and booth/berth rules (`src/sim/water/docks.ts`, `src/ui/tools/dockBuild.ts`): River dock (1x1, 3000), Cargo harbour (2x2, 14000), Deep port (3x3) and Boatyard (2x2 depot role). Clicks commit immediately (`main.ts:1071-1072`); water tiles are rejected (`Cannot build on water.`, `main.ts:291-296`). `R` does not rotate docks. Tests cover footprint, water access, depth and kind switching (`UI-017`, `UI-029`).

**Missing:** canals, locks, buoys, aqueducts, clear-land in the dock panel, dock orientation choices, dock remove mode, and an explicit joined dock-to-road/rail transfer-station flow (station joining is missing across all modes; see G10). `src/sim/water/docks.ts` already has depth/berth rules to reuse for previews and removals.

**Gap G8 — water toolbar has docks only, without canal/lock/buoy/aqueduct/remove or orientation controls.** OpenTTD: `Waterway construction`, `Hidden features`. Tycoon: `src/sim/water/docks.ts`, `src/ui/tools/dockBuild.ts`, `index.html:111-120`, `src/main.ts:313-324`, `tests/ui/UI-017.test.ts`.

### 3.5 Air construction

**OpenTTD** (`Airport construction`, `Game interface`): the airport build button opens an airport selection window plus a clear-land button. More airport types become available as time progresses. Airports are placed as a whole; to upgrade, remove the empty airport and build a new one near the old station so the station name recolours and existing routes keep working. Ctrl-click joins the new airport with a connected station such as a bus station. Hangars sell aircraft.

**Tycoon 3D**: Airport panel has four kinds with ghost preview (`src/ui/tools/airportBuild.ts`, `src/sim/air/airports.ts`): Airstrip (3x3), Regional (5x5), International (7x7), Hangar (2x2 depot role). Placement needs dry land and shows cost/resource reason (`main.ts:326-334`); commit is immediate (`main.ts:1073-1074`). `R` does not rotate airports. Tests cover mode info, ghosts, placement and hangar/dealer mapping (`UI-018`, `UI-029`).

**Missing:** an airport selection window separate from mode buttons, progressive unlock/era gating in the panel (if the sim unlocks airport kinds later, the UI shows all four at once), airport-clear/remove mode, station-preserving rebuild/upgrade flow, Ctrl-join with nearby stations, and runway layout/choice display beyond kind buttons.

**Gap G9 — airport panel lacks remove, station-preserving upgrade/join and selection-window clarity.** OpenTTD: `Airport construction`, `Game interface`, `Hidden features`. Tycoon: `src/sim/air/airports.ts`, `src/ui/tools/airportBuild.ts`, `index.html:121-130`, `src/main.ts:326-334`, `1073-1074`, `tests/ui/UI-018.test.ts`.

### 3.6 Stations and airports as places

**OpenTTD** (`Railway construction`, `Roadway construction`, `Airport construction`, `Hidden features`): station build windows choose size and orientation; Ctrl-click during station/waypoint placement offers nearby stations to join; the "adjacent stations" advanced setting changes gate behaviour; airports can be replaced near the old station; station names and catchments persist. The map bar has a Station list (F7) for all companies, and town directory/minimap help find places.

**Tycoon 3D**: stops are placed as fixed kinds: truck stop via item 5, rail station 1x3 via Rail > Station, docks via four dock kinds, airports via four airport kinds. Only depot, truck stop and rail station respond to `R` for facing (`main.ts:1268-1275`). Placement previews are clear, and clicking a town/industry/vehicle opens live info panels (`selection.ts`; `UI-026`). There is no Ctrl modifier anywhere in live construction (`grep shiftKey|ctrlKey|altKey src` finds modifiers only in panel keyboard navigation, not in `main.ts`), no station joining/renaming/upgrading, no station list window, and no remove mode inside the rail/dock/airport panels; Bulldoze is the only clear tool and its hover validity checks road/depot/station records (`main.ts:629-631`).

**Gap G10 — no station joining, listing, renaming or upgrade flow.** OpenTTD: `Hidden features` (Ctrl join), `Railway construction` (Ctrl station/waypoint join), `Airport construction` (rebuild near station, Ctrl join), `Game interface` (station list F7). Tycoon: `index.html:90-135`, `src/main.ts:629-631`, `1268-1275`, `src/ui/panels/selection.ts`, `tests/ui/UI-026.test.ts`.

### 3.7 Terraforming and landscaping

**OpenTTD** (`Landscaping`, `Hotkeys`): Landscaping toolbar (L) has lower Q, raise W, level E, clear D, buy land U, trees I, sign O. Raise/lower can click a corner or drag an area (start tile changes first, rest levels to it; Ctrl rotates 45°). Cost is by volume of change, not height alone; raising from sea is very expensive and lowering to sea level floods tiles. Level preserves buildings, infrastructure and obstacles and only changes what raise/lower could change. Autoslope lets terraforming continue under objects and adds/removes foundations; some objects and rival land still block it. Buy land blocks town development and rival use.

**Tycoon 3D**: simulation support already exists: `src/sim/world/terraform.ts` (`TERRAFORM_RULES`: min 0, max `SETTINGS.maxLandHeight`, raise 80/step, lower 60/step, level base 40 + 50/step) and `src/sim/world/actions.ts` (`terraformRaise`, `terraformLower`, `terraformLevel`, each previews before apply). `src/ui/panels/buildTools.ts` models Raise/Lower/Level tool info with ghost cost and validity flags through `createBuildToolsPanel`, and `UI-002` + `tests/world/terraform.test.ts` cover it. However, no terraform control is imported by `main.ts`, no toolbar button/key exists in `index.html`, and there is no height/landscaping panel in the live DOM.

**Missing:** any live entry point for Raise/Lower/Level, drag area leveling, autoslope/foundations, buy land, tree planting, signs, flooding/sea-level rules, and cost-by-volume feedback in the live UI.

**Gap G4 — terraforming exists in sim and a tested panel but is unreachable in play.** OpenTTD: `Landscaping`, `Hotkeys`. Tycoon: `src/sim/world/terraform.ts`, `src/sim/world/actions.ts`, `src/ui/panels/buildTools.ts`, `tests/world/terraform.test.ts`, `tests/ui/UI-002.test.ts`, `src/main.ts` (no terraform import/case), `index.html` (no terraform control).

### 3.8 Minimap and map views

**OpenTTD** (`Game interface`, `Hotkeys`, `smallmap_gui.cpp`): Minimap button or M opens the world map; F4 opens map, V opens an extra viewport, and minimap window buttons zoom in/out, centre, toggle town names, and switch map types: Contour, Vehicles, Industries, LinkStats, Routes, Vegetation and Owners. Small-map buttons show height/industry names and enable/disable all. Clicking a location button a second time scrolls the small map to that location. Z zooms to the mouse pointer, C centres on the pointer, arrows/Shift+arrows scroll the map.

**Tycoon 3D**: `src/ui/panels/minimap.ts` builds a minimap data view with roads, towns, industries, trucks/vehicles and alerts, draws a fixed pixel canvas for 256x256 maps, and navigates on canvas click; `src/ui/panels/mapModes.ts` defines Normal, Flow, Catchment and Route, maps them to renderer overlay modes, and collects network data; `UI-007`/`UI-008` and `UI-009` test these models. Live UI has no minimap element in `index.html`, no minimap import in `main.ts`, and no map-mode button group: `U` only cycles overlays silently and there is no visible mode label or minimap click target. `mapPicker` (new-game map size/seed picker) is also unwired.

**Missing:** a reachable minimap, visible map-mode switch/legend (normal/flow/catchment/route, plus an owners/vehicles style mode if wanted), click-to-pan from minimap, minimap zoom/centre controls, and a discoverable key or button (M/F4 style) for the map.

**Gap G2 — tested minimap and map-mode panels are dead code in the live UI.** OpenTTD: `Game interface` (Minimap button), `Hotkeys` (M, F4, V, Z, C), `smallmap_gui.cpp`. Tycoon: `src/ui/panels/minimap.ts`, `src/ui/panels/mapModes.ts`, `src/ui/panels/mapPicker.ts`, `index.html` (no minimap/map-mode DOM), `src/main.ts:1255-1257` (only `cycleOverlay`), `src/render/liveView.ts:114-115`, `src/render/renderer.ts:576-605`, `tests/ui/UI-008.test.ts`.

### 3.9 Finance windows

**OpenTTD** (`Game interface`, `Hotkeys`, `Economy`): F8 opens the finances screen and the menu bar has a Finances button; F10 opens the operating profit graph, F11 the company league, F9 company information. The finance screen shows cash, loan and company value, with income/expense categories and graphs. Loans can be borrowed/repaid with buttons (Ctrl-click takes the maximum); monthly interest is paid to the bank; the Infrastructure button in Finances / Details in the company window shows property maintenance per infrastructure type. Inflation and recession are optional settings, not forced.

**Tycoon 3D**: live top bar shows money and date; live right column shows a single-truck Profit panel (`index.html:149-162`) with income/trip, running cost/min, invested and payback, and the truck panel shows status/cargo. `src/ui/panels/financePanel.ts` (UI-007) already renders cash, debt, income, expenses, profit, company value and its inputs (cash, resale, infrastructure, contracts, debt, total), active loan count, total debt, loan interest paid, report days, day rows and a downsampled report graph from `src/sim/economy/reports.ts`. It reads loan totals via `getLoanTotals`/`getTotalDebt` but has no borrow/repay buttons. The loan simulation exists (`src/sim/economy/loans.ts`: `checkBorrowLoan`, `borrowLoan`, `checkRepayLoan`, `repayLoan`, `getActiveLoans`, `getTotalDebt`, daily interest) but no live DOM or main wiring exposes it. `financePanel.ts` is not imported by `main.ts`; `index.html` has no finance IDs. `UI-007` tests the panel model only. `fleetAlerts.ts`, `news.ts`, `routeFinance.ts` and `routeTemplates.ts` are similarly unwired.

**Missing:** reachable company finance ledger/graphs, live loan borrow/repay controls with max option, a company value/asset breakdown view, infrastructure spend/maintenance details in the finance panel, profit graphs/league tied to live state, and a path from the top bar (e.g. a Finance button and/or `F8`-style hotkey).

**Gap G3 — company finance and profit windows exist as tested models but cannot be opened; loan actions have no UI.** OpenTTD: `Game interface` (Finances, Graphs, Company league), `Hotkeys` (F8, F10, F11), `Economy` (loans, Ctrl-click max, monthly interest, Infrastructure button). Tycoon: `src/ui/panels/financePanel.ts`, `src/sim/economy/loans.ts`, `src/sim/economy/reports.ts`, `index.html:13-37`, `142-162`, `src/main.ts` (no financePanel import); `tests/ui/UI-007.test.ts`.

### 3.10 Orders, fleet and info windows (context for UI flow)

**OpenTTD** (`Orders`, `Hotkeys`): clicking a vehicle opens its window and Orders opens the order list. The order window has Go To, Skip, Delete, station instructions (loading: load if available/full load all/full load any/no loading), unloading (unload if accepted/unload all/transfer/no unloading), stopping (non-stop/go via), depot service/refit, and timetable. Orders can be copied by Go To + clicking another vehicle, or shared with Ctrl-click (`--End of Shared Orders--`), and clones default to copied orders (Ctrl to share). Orders hotkeys D/F/G/H/J/K etc. work while the order window is open. Town directory, station list, subsidies, industry list, graphs and news are separate windows.

**Tycoon 3D**: live panel bar Fleet (F), Routes (L), Buy (V), Alerts (N), Overview (O) opens one shared host. Fleet/route/alert panels are live (`fleetWiring.ts`, `UI-021`) and the order editor opens from a route (`orderEditor.ts`, `UI-022`) with stops, rules, wait ticks and cargo filters; the legacy right-side Orders panel supports one truck's add/clear. Shared orders are shown in the route manager and groups (`routePanel.ts` model, `UI-005`/`UI-021`). Clicking a town, industry or vehicle opens a live info panel (`selection.ts`, `UI-023..UI-026`). **Missing:** town directory/list, industry list with production/search, station list, subsidy list, company league, visible profit graph, town news feed (`news.ts` unwired) and fleet alerts panel (`fleetAlerts.ts` unwired; the live Alerts panel uses the fleet panel's alert view). No click-hold order options and no order-window hotkey set.

**Gap G12 — OpenTTD's information windows are mostly absent from the live HUD; tested news/alerts/finance models are not mounted.** OpenTTD: `Game interface` (town directory, subsidies, station list, finances, company info, graphs, league, industries, vehicle lists), `Orders`, `Towns`. Tycoon: `index.html:13-90`, `src/ui/panels/selection.ts`, `src/ui/panels/news.ts`, `src/ui/panels/fleetAlerts.ts`, `src/ui/panels/routeFinance.ts`, `tests/ui/UI-009.test.ts`, `UI-021`, `UI-022`, `UI-023..UI-026`, `UI-036` (`docs/design/analysis-ui-ux.md` W1/dead-panel list re-checked against current imports).

### 3.11 Key and mouse flow

**OpenTTD** (`Hotkeys`, `Hidden features`, `Game interface`, `Orders`, `Economy`):
- Click tools in menu bar; click-and-hold opens submenus/rail types; right-click any button shows help.
- Left-drag builds roads/tracks; drag in landscape raises/lowers/levels an area; Ctrl rotates a dragged landscape area by 45°; holding the mouse and pressing Esc cancels a drag build before release; Shift-click shows a cost estimate and cancels on release; Ctrl+click joins stations and toggles remove; Ctrl-drag places/removes signals; right-click in the depot shows vehicle load/capacity.
- Keyboard: F1 pause, Tab fast-forward while held, F2-F12 windows, Shift+F1-F12 lists/zoom/construction toolbars, arrow/Shift+arrow scroll, Z zoom to pointer, C centre pointer, M minimap, V extra viewport, A autorail, L landscaping; tool-specific keys 1-9/A/S/B/T/R/C within toolbars; Q/W/E/U/D/I/O in landscaping; order keys D/F/G/H/J/K; Space closes errors/news; Delete/Shift+Delete close windows; hotkeys editable in `hotkeys.cfg`.
- Camera/view: multiple zoom levels (buttons and wheel), six zoom steps, extra viewports.

**Tycoon 3D**:
- Mouse: left-click places tools and selects town/industry/vehicle in View tool; left-drag or click-click draws a road line; rail spans are click-click only (`commitRail` anchor); dock/airport place on click; middle-drag pans, right-drag orbits the camera (context menu prevented), wheel zooms (`main.ts:1028-1160`); right-click does not open help or inspect vehicles.
- Keyboard: 1-7 tools, 8 rail, 9 dock, 0 airport; Space pause (or apply at tile cursor), Enter apply at tile cursor, K toggles keyboard tile cursor, arrows move it while active; B/M road build/remove, R rotates depot/truck stop/rail station, U cycles overlays, C top-down, H follow selected, I isometric, Esc closes selection/panel/cancels road or rail anchor; WASD pan, Q/E rotate, Z/X tilt (defaults in `keybinds.ts`). Help text lists these keys statically.
- Rebinding: `KEYBIND_ACTION_IDS` has 23 remappable actions (tools 1-7, road B/M, pause, cancel, rotate, isometric, tile cursor, apply, camera 8 keys); panel keys F/L/V/N/O are handled by `HudShell` outside the keybind manager and 8/9/0/U/C/H/I are hardcoded in the main switch. `Settings` shows keybind capture and conflict errors (`UI-012`), but toolbar badges, `title` text, `#controls-summary` and help text are static in `index.html`. There is no Shift cost-estimate mode, no Ctrl/Alt modifier in construction, no Esc while holding a build drag (dock/airport commit on pointerdown; rail commits per click), and no Tab hold fast-forward.

**Gap G11 — key/mouse/modifier flow is simpler than OpenTTD and keybind coverage is partial.** OpenTTD: `Hotkeys`, `Hidden features`, `Game interface`, `Orders`, `Economy`. Tycoon: `src/main.ts:1028-1160`, `1208-1298`, `src/ui/panels/keybinds.ts`, `src/ui/panels/hudShell.ts`, `index.html:10` (`#controls-summary`), `178-197` (help), `tests/ui/UI-012.test.ts`, `UI-019.test.ts`, `UI-030.test.ts`.

## 4. Gap list (summary)

| Gap | OpenTTD source | Tycoon 3D evidence | Severity |
| --- | --- | --- | --- |
| G1 fixed HUD vs menu bar/windows | `Game interface`, `Hotkeys` | `index.html`, `hudShell.ts`, `main.ts:1730-1768`, `UI-019` | Medium |
| G2 minimap/map modes unwired | `Game interface`, `Hotkeys`, `smallmap_gui.cpp` | `minimap.ts`, `mapModes.ts`, `mapPicker.ts`, `UI-008`, no DOM in `index.html` | High |
| G3 finance/loans unreachable | `Game interface`, `Hotkeys` (F8/F10/F11), `Economy` | `financePanel.ts`, `loans.ts`, `reports.ts`, `UI-007`, no `main.ts` import | High |
| G4 terraform unreachable | `Landscaping`, `Hotkeys` | `terraform.ts`, `actions.ts`, `buildTools.ts`, `tests/world/terraform.test.ts`, `UI-002` | High |
| G5 road tool straight-line only; ramp/bridge/tunnel unwired | `Roadway construction`, `Hidden features` | `main.ts:1049-1125`, `roadTools.ts`, `buildTools.ts`, `UI-002` | Medium-High |
| G6 rail lacks signals/waypoints/autorail/types/remove/station sizes | `Railway construction`, `Hotkeys`, `Hidden features` | `railBuild.ts`, `index.html:99-110`, `UI-016`, `UI-029` | Medium-High |
| G7 road lacks autoroad/one-way/bus stop/slope build | `Roadway construction` | `index.html:90-97`, `main.ts:1049-1125` | Medium |
| G8 water lacks canal/lock/buoy/aqueduct/remove/orientation | `Waterway construction` | `docks.ts`, `dockBuild.ts`, `UI-017` | Medium |
| G9 airport lacks remove/upgrade/join/selection flow | `Airport construction`, `Hidden features` | `airports.ts`, `airportBuild.ts`, `UI-018` | Medium |
| G10 no station joining/listing/renaming/upgrade | `Hidden features`, `Game interface` (F7) | `index.html:90-135`, `main.ts:629-631`, `1268-1275`, `UI-026` | Medium |
| G11 partial key/mouse/modifier flow and rebinding | `Hotkeys`, `Hidden features`, `Game interface` | `main.ts:1028-1160`, `1208-1298`, `keybinds.ts`, `hudShell.ts`, `UI-012`, `UI-030` | Medium |
| G12 info lists/news/alerts not live | `Game interface`, `Orders`, `Towns` | `selection.ts`, `news.ts`, `fleetAlerts.ts`, `routeFinance.ts`, `UI-009`, `UI-023..026` | Medium |

## 5. Card-sized proposals for a simple browser 3D UI

Each proposal works inside the existing fixed HUD and one-panel host unless it says otherwise; no floating windows, no 3D UI rebuild and no new libraries are needed. Sizes assume focused tests for new wiring/view models.

| # | Proposal | What it does | Size | Main files / tests |
| --- | --- | --- | --- | --- |
| P1 | **Mount the finance ledger and graphs in the live HUD** | Add a `finance` entry to `HUD_PANEL_IDS` and panel bar (button + rebindable key, e.g. G or F8), mount `financePanel` with live state, show cash, debt, income, expenses, profit, company value breakdown, loan totals, recent day rows and report chart; keep Overview fallback. Covers G3/G12. | M | `src/ui/panels/hudShell.ts`, `src/ui/panels/financePanel.ts`, `src/main.ts`, `index.html`, `tests/ui/UI-047.test.ts` (frontend tests named after this card; or next free UI id) |
| P2 | **Add loan borrow/repay controls to the finance panel** | Add Borrow and Repay buttons with a max option (Ctrl-click style) to the finance panel, calling existing `checkBorrowLoan`/`borrowLoan`/`checkRepayLoan`/`repayLoan`; show active loans, rate, daily interest and debt; disable when no capacity/cash and explain why. Covers G3. | S–M | `src/ui/panels/financePanel.ts`, `src/sim/economy/loans.ts` (read/validate only), `src/main.ts`, `tests/ui/UI-048.test.ts` |
| P3 | **Mount minimap and map-mode buttons in Overview** | Put `minimap` and `mapModes` in the `view` panel with a mode row Normal/Flow/Catchment/Route wired to `renderer.setOverlayMode` and a visible current-mode label; clicking the minimap pans the camera; keep `U` overlay cycle. Covers G2. | M | `src/main.ts`, `src/ui/panels/minimap.ts`, `src/ui/panels/mapModes.ts`, `src/ui/panels/hudShell.ts`, `index.html`, `tests/ui/UI-049.test.ts` |
| P4 | **Add a live Landscaping panel** | Add a Land entry/button and panel with Raise, Lower and Level using existing `buildTools.ts`/`terraform.ts` previews; show valid/blocked reason and cost before click; apply with money deduction and refresh; no drag-area, autoslope, trees or buy land yet (follow-ups). Covers G4. | M | `src/main.ts`, `src/ui/panels/buildTools.ts`, `src/sim/world/actions.ts`, `index.html`, `tests/ui/UI-050.test.ts` |
| P5 | **Add Shift cost-estimate and Esc cancel for build tools** | Hold Shift while hovering/clicking a road/rail/dock/airport build to show the existing ghost cost without committing or charging; Esc cancels pending road/rail anchors and any drag before release; keep normal click behavior unchanged. Covers G11. | S–M | `src/main.ts`, `index.html` (hint copy), `tests/ui/UI-051.test.ts` |
| P6 | **Mount road ramp, bridge and tunnel modes** | Add mode buttons (Road, Ramp, Bridge, Tunnel) to the live Road panel and wire existing `roadTools.ts`/`src/sim/roads/buildTools.ts` preview/apply callbacks; show ghost cost/validity; keep straight-line Road and Remove as today. Covers G5. | M | `src/main.ts`, `src/ui/panels/roadTools.ts`, `src/ui/panels/buildTools.ts`, `src/sim/roads/buildTools.ts`, `index.html`, `tests/ui/UI-052.test.ts` |
| P7 | **Add Ctrl-click station joining and a station list** | Ctrl-click while placing a truck stop, rail station, dock or airport joins the nearest matching station in range (same station id/name); show "Join: name" in the ghost label; add a compact Station list section in Overview with kind/name and click-to-pan. Covers G10/G12. | M | `src/main.ts`, `src/sim/station*` identity helper (new or existing), `src/ui/panels/selection.ts`, `src/ui/panels/minimap.ts`/Overview, `tests/ui/UI-053.test.ts` |
| P8 | **Add remove mode and choice details to rail, dock and airport panels** | Add a Remove button/mode per transport panel (reusing sim demolish helpers, with ghost + refund/blocked message), show rail station platform length/orientation choice if sim supports it, and gray out locked dock/airport kinds with unlock text. Covers G6/G8/G9. | M | `src/main.ts`, `src/ui/tools/railBuild.ts`, `dockBuild.ts`, `airportBuild.ts`, `index.html`, `tests/ui/UI-054.test.ts` |
| P9 | **Make key badges, help and tooltips follow live keybinds** | Add Rail, Dock, Airport, panel (F/L/V/N/O) and view (U/C/H/I) actions to `KEYBIND_ACTION_IDS`; render toolbar badges, panel labels, titles and `#controls-summary` from `KeybindManager`; keep conflict checks and reset; update help copy from the same source. Covers G1/G11. | S–M | `src/ui/panels/keybinds.ts`, `src/main.ts`, `src/ui/panels/hudShell.ts`, `index.html`, `tests/ui/UI-055.test.ts` |
| P10 | **Mount town news and fleet alerts** | Add news feed rows (town feed from `news.ts`) in the town info panel or Overview, and mount `fleetAlerts.ts` as a grouped Alerts view or section in the existing Alerts panel with focus/recovery actions; keep existing live fleet alerts working. Covers G12. | S–M | `src/ui/panels/news.ts`, `src/ui/panels/fleetAlerts.ts`, `src/ui/panels/selection.ts`, `src/main.ts`, `tests/ui/UI-056.test.ts` |

Sequencing: P1-P4 give the largest gain because they make already-tested features reachable (finance, minimap, terraform) and close the OpenTTD windows players expect (finance, map, landscape). P5/P9 avoid new drift in controls before more tools are added. P6-P8 and P10 extend construction and info depth in card-sized pieces. Each proposal should keep the one-panel host, the existing accessibility labels and keyboard tile cursor, and the docs-only boundary of this card.

## 6. Verification notes

- This is a docs-only card (`docs/design/analysis-openttd-ui.md` only); no source files changed.
- Live/unwired checks used `src/main.ts` imports and `index.html` grep; `financePanel`, `minimap`, `mapModes`, `mapPicker`, `news`, `fleetAlerts`, `routeTemplates`, `routeFinance`, `dealershipFilters`, `roadTools` and `buildTools` are not imported by `main.ts` and have no live DOM controls.
- OpenTTD URLs above were fetched from the public wiki and the public OpenTTD GitHub source during this card.
- `bun run check` result is recorded in the card submit evidence.
