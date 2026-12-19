# Tycoon 3D — Accessibility audit (QA-009)

Date: 2026-12-19 (UI-031 update)
Card: QA-009 — Add accessibility audit
Dependencies: UI-012 (settings, keybinds, accessibility), UI-014 (UI polish and responsive layout), UI-030 (keyboard tile cursor), UI-031 (contrast and selected-state ARIA fixes)

## Verdict

No P0 or P1 accessibility issues remain. The audit found three P2 (moderate) issues and two P3 (low) issues; all five are fixed now. UI-030 fixed P2-A11Y-03 with the keyboard tile cursor and its polite live readout. UI-031 fixed P2-A11Y-01 (active button contrast), P2-A11Y-02 (`aria-pressed` sync on selected controls), P3-A11Y-01 (danger token contrast) and P3-A11Y-02 (canvas controls description). No accessibility issue stays open.

The audit checks keyboard-only play, focus order, contrast, labels and reduced motion against the live `index.html`, `src/style.css`, `src/ui/panels/*`, `src/render/cameraRig.ts` and `src/main.ts`. Automated checks run in `tests/a11y/QA-009.test.ts`.

## Checks

### Keyboard-only play

- All 22 remappable actions have a label, description and unique bindable default key (`src/ui/panels/keybinds.ts`).
- Tools use `1`–`7` (`Digit1`–`Digit7`); road modes use `B`/`M`; `R` rotates; `Space` pauses; `Escape` cancels the active tool or road line; `U`, `C`, `H`, `I` switch views/overlays/follow/iso.
- Camera pan, rotate and tilt keys (`W`/`A`/`S`/`D`, `Q`/`E`, `Z`/`X`, plus arrow pan) are read by `src/render/cameraRig.ts`.
- Game shortcuts ignore input while Settings, Save or the main menu is open (`src/main.ts`).
- Menus, Settings, Save and the onboarding guide use native `<button>`, `<input>` and `<select>` controls with focus traps, Escape handling and focus return:
  - `SettingsController` traps Tab and Shift+Tab, closes on Escape and restores focus (`src/ui/panels/settings.ts`).
  - `MenuController` traps Tab per view, closes subviews on Escape and restores focus (`src/ui/panels/menu.ts`).
  - `HudShell` opens panels in one host, closes on Escape and returns focus to the opener (`src/ui/panels/hudShell.ts`).
  - Onboarding review traps Tab across Skip/Back/Next, supports Left/Right arrows and closes on Escape (`src/ui/panels/polish.ts`).
- Keybinds refuse `Tab` so keyboard navigation is never rebound (`Tab is reserved for keyboard navigation.`).
- Keyboard tile cursor (UI-030, fixed P2-A11Y-03): `K` (the remappable `tileCursor` action, default `KeyK`) turns the keyboard tile cursor on and off without using `Tab`. Arrow keys move the cursor by one tile inside the map bounds. The focused tile uses the map hover highlight, and `#scene.keyboard-cursor-active` adds a focus outline while the mode is on. `Enter` or `Space` applies the active tool at the cursor tile: road build/remove, depot, truck stop, bulldoze, rail, dock, airport, buy on tile and add order. `Escape` cancels the current road or rail line, then returns to the View tool, then leaves cursor mode. While the cursor is on, arrow keys do not pan the camera and `Space` applies instead of toggling pause. `#tile-cursor-readout` is an offscreen `aria-live="polite"` status line that announces the tile column and row, terrain, tile detail, active tool and result. Clicking the map with the pointer leaves cursor mode and keeps the pointer flow.

### Focus order

- DOM order follows the visible layout and reading order: `#top-bar` → `#left-column` (Tools, Panels, Road tool, Supply chains) → `#right-column` (Truck, Profit, Orders) → `#tutorial-root` → `#help` → `#hud-host` → `#save-panel` → `#onboarding-overlay` → `#main-menu` → `#settings-overlay`.
- All 63 buttons are native `<button type="button">` controls with visible text names; no positive `tabindex` exists.
- `#hud-host` is a focusable region (`tabindex="-1"`) so focus moves to the opened panel and returns to the opener on close.
- Dialogs (`#main-menu`, `#settings-overlay`, `#onboarding-overlay`, `#save-panel`) have `role="dialog"`, `aria-modal`, `aria-labelledby` pointing at an existing visible title, and `aria-hidden` state toggled by their controllers.
- No duplicate element ids exist in `index.html`.

### Contrast

Measured with the WCAG relative-luminance formula. Panel background is the translucent `rgba(15, 23, 32, 0.84)` composited over the map background `#bfe3f2` → `#2b3842`. UI-031 moved active button surfaces to `--active-bg: #1d4ed8` and raised `--danger` to `#fca5a5`.

| Pair | Ratio | Target | Result |
| --- | --- | --- | --- |
| Body text `#eaf1f7` on panel `#2b3842` | 10.55:1 | AA 4.5:1 | Pass |
| Muted text `#9fb0c0` on panel `#2b3842` | 5.41:1 | AA 4.5:1 | Pass |
| Text `#eaf1f7` on HUD button `#243140` | 11.60:1 | AA 4.5:1 | Pass |
| Muted text `#9fb0c0` on HUD button `#243140` | 5.95:1 | AA 4.5:1 | Pass |
| Text `#eaf1f7` on panel primary `#1f7a5a` | 4.62:1 | AA 4.5:1 | Pass |
| Text `#eaf1f7` on menu primary `#1f6fb4` | 4.62:1 | AA 4.5:1 | Pass |
| Hint `#e0efff` on menu primary `#1f6fb4` | 4.50:1 | AA 4.5:1 | Pass |
| Focus ring `#fde047` on dark panel `#0b1118` | 14.38:1 | 3:1 UI | Pass |
| Focus ring `#fde047` on HUD button `#243140` | 10.03:1 | 3:1 UI | Pass |
| Active button text `#eaf1f7` on active `#1d4ed8` | 5.88:1 | AA 4.5:1 | Pass (fixed by UI-031) |
| Danger token `#fca5a5` on panel `#2b3842` | 6.33:1 | AA 4.5:1 | Pass (fixed by UI-031) |
| High-contrast text `#ffffff` on `#0b1118` | 18.96:1 | AAA 7:1 | Pass |
| High-contrast muted `#e2e8f0` on `#0b1118` | 15.38:1 | AAA 7:1 | Pass |
| High-contrast button text `#ffffff` on `#111c28` | 17.20:1 | AAA 7:1 | Pass |
| High-contrast accent `#60a5fa` on `#0b1118` | 7.46:1 | AAA 7:1 | Pass |
| High-contrast primary `#ffffff` on `#1d4ed8` | 6.70:1 | AA 4.5:1 | Pass |

### Labels and roles

- Every `<button>` has a non-empty visible text name (47/47); tooltips in `title` add hints and are never the only name.
- Every `<input>`, `<select>` and `<textarea>` has an associated `<label for>`, a wrapping `<label>`, or `aria-label` (file import input).
- `#scene` canvas has `aria-label="Game world"` and `aria-describedby="controls-summary"`; `#controls-summary` is an offscreen `class="sr-only"` paragraph with a short controls summary (tools 1–7, rail 8, dock 9, airport 0, Space pause, K keyboard tile cursor with arrows and Enter, camera keys, panel hotkeys and Escape). `#label-layer` is `aria-hidden="true"` so duplicate map labels are not announced.
- `#panel-bar` is `<nav aria-label="Game panels">`; `#hud-host` is `role="region" aria-label="Panel host"`.
- Live messages use `role="status"`: `#toast`, `#menu-status`, `#save-message`, `#menu-slots-message`, `#menu-settings-message`, and the UI-030 `#tile-cursor-readout` polite offscreen live region (`aria-live="polite"`, `aria-atomic="true"`, class `sr-only`).
- `#btn-help-hide` uses `aria-controls="help-body"` and `aria-expanded`; panel buttons use `aria-controls="hud-host"`, `aria-expanded` and `aria-pressed`.
- Selected-state buttons keep `aria-pressed` in sync with their active state: the seven main tools, the rail/dock/airport tools, the four speed buttons, the five panel buttons, the two road mode buttons and the rail/dock/airport mode buttons. `index.html` sets the startup values (`View`, `1x`, road build, rail track, river dock, airstrip pressed; the rest not pressed).
- Dialogs are named through `aria-labelledby`; sections inside Save and Settings use `aria-labelledby`.

### Reduced motion

- `src/style.css` has `@media (prefers-reduced-motion: reduce)` and `:root.reduce-motion *` rules that reduce animation and transition durations to `0.001ms`, limit animation iteration to one and set `scroll-behavior: auto`.
- `src/ui/panels/polish.css` removes onboarding overlay/card transitions under the same media query.
- `SettingsController` defaults `graphics.reducedMotion` to the system `prefers-reduced-motion: reduce` preference on first load, persists the setting in local storage, and toggles the `reduce-motion` class and `data-reduce-motion` attribute on the document root.
- High contrast is available both from Settings and persisted; it switches the token set to the high-contrast values checked above.

## Issues

### P2-A11Y-01 — Active tool, panel and speed button text contrast was 3.23:1 — fixed by UI-031
- Severity: P2 (moderate) — fixed in UI-031
- Where: `src/style.css` — `#top-bar button.active, .panel button.active { background: var(--active-bg); }`; `--active-bg: #1d4ed8`; button text `#eaf1f7`.
- Evidence: the original rule used `var(--accent)` (`#3b82f6`) and measured 3.23:1 with `#eaf1f7`, below the WCAG 2.1 AA 1.4.3 threshold of 4.5:1 for normal 13px button text. UI-031 moves active surfaces to `--active-bg: #1d4ed8`, which measures 5.88:1 with `#eaf1f7` (6.70:1 with white in high-contrast mode).
- Why it matters: the selected/active tool and speed were the lowest-contrast controls in the default theme, which is difficult for low-vision players.
- Fix: implemented in UI-031: active button backgrounds use the new `--active-bg: #1d4ed8` token; the active border and focus ring stay unchanged. `tests/a11y/QA-009.test.ts` parses the token, measures the active contrast against 4.5:1 and guards the CSS rule.

### P2-A11Y-02 — Main HUD active tool, speed and road mode state was visual only — fixed by UI-031
- Severity: P2 (moderate) — fixed in UI-031
- Where: `src/ui/panels/toolbar.ts`, `src/ui/panels/topBar.ts`, `src/ui/panels/hudShell.ts`, `src/main.ts`, `index.html` — top-bar speed buttons (`data-speed`), tool buttons (`data-tool`), panel buttons (`data-panel`), road mode buttons and build-mode buttons.
- Evidence: originally these buttons toggled the `.active` class only and did not set `aria-pressed`; sub-panels such as `buildTools.ts`, `mapModes.ts`, `roadTools.ts`, `fleetList.ts` and `dealershipFilters.ts` already did. UI-031 now syncs `aria-pressed` for the seven main tools, the rail/dock/airport tool buttons, the four speed buttons, the panel buttons (alongside existing `aria-expanded` in `HudShell`) and the road/rail/dock/airport mode buttons.
- Why it matters: a screen reader user does not hear which tool or speed is currently selected, and cannot tell when Space/1–7/B/M changed it.
- Fix: implemented in UI-031: `ToolbarPanel.setTool`/`setRoadMode`, `TopBarPanel.setSpeed` and `HudShell.syncButtons` call `setButtonPressed` (`toolbar.ts`) to write `aria-pressed="true"`/`"false"` with the active class; `src/main.ts` syncs the transport and build-mode buttons through the same helper; `index.html` sets the startup pressed state. `tests/a11y/QA-009.test.ts` asserts the markup defaults and the sync wiring.

### P2-A11Y-03 — Keyboard-only play cannot target map tiles (no keyboard tile cursor) — fixed by UI-030
- Severity: P2 (moderate; keyboard works for all UI but core map placement requires a pointer) — fixed in UI-030
- Where: `src/main.ts` — originally only `canvas.addEventListener('pointerdown', ...)` and `pointermove` picked a map tile, set a road line, placed depots/stations or bought at a tile. UI-030 adds `tileCursorActive`, `tileCursorTile`, the `K` toggle (`tileCursor` keybind), arrow-key movement, `Enter`/`Space` apply and `Escape` cancel in `src/main.ts`; `src/ui/panels/keybinds.ts` holds the pure cursor movement, terrain and readout helpers; `index.html` holds `#tile-cursor-readout`.
- Evidence: the original audit found that main keyboard switch cases covered `Digit1`–`Digit7`, `Space`, `U`, `C`, `H`, `I`, `R`, `B`, `M` and `Escape`, while `pointerdown` performed all tile selection and no focused-tile state or Enter action existed. UI-030 now exposes the keyboard tile cursor, applies every tool at the focused tile, keeps `Digit1`–`Digit7` shortcuts and `hud.setTool(tool)` wiring unchanged, and announces tile coordinates, terrain, tile detail, active tool and result through the polite live region.
- Why it matters: a player who cannot use a pointing device could open menus, change settings, switch tools and pan the camera, but could not place roads, depots, stops or buy vehicles on the map, so could not complete a game loop without a pointer. This was the main WCAG 2.1.1 keyboard gap.
- Fix: implemented in UI-030: `K` (`tileCursor`) toggles the keyboard tile cursor without binding `Tab`; arrow keys move it tile by tile with a visible tile highlight and canvas focus outline; `Enter`/`Space` apply the active tool/placement at the cursor; `Escape` cancels the current line/tool and then leaves cursor mode; the offscreen `aria-live="polite"` readout announces tile coordinates, terrain, active tool and action result. `tests/ui/UI-030.test.ts` covers the pure helpers and live wiring.

### P3-A11Y-01 — Danger token text contrast was 4.35:1, slightly below AA — fixed by UI-031
- Severity: P3 (low; alert boxes override to `#fecaca` which passes) — fixed in UI-031
- Where: `src/style.css` — `--danger: #fca5a5` on panel background `#2b3842`.
- Evidence: the original `--danger: #f87171` measured 4.35:1 on the panel composite, just under the 4.5:1 normal-text threshold. UI-031 raises `--danger` to `#fca5a5`, which measures 6.33:1 on the panel composite. The `.alert` rule keeps `#fecaca` text (8.31:1) on its translucent red background.
- Why it matters: small danger labels or validation hints using the raw token were marginal for low-vision players.
- Fix: implemented in UI-031: `--danger` is now `#fca5a5`; the red border and background tint are unchanged. `tests/a11y/QA-009.test.ts` parses the token and measures it against the panel composite at 4.5:1 or higher.

### P3-A11Y-02 — Canvas had a name but no fallback or instructions reference — fixed by UI-031
- Severity: P3 (low) — fixed in UI-031
- Where: `index.html` — `<canvas id="scene" aria-label="Game world" aria-describedby="controls-summary"></canvas>` now points at the offscreen controls summary `<p id="controls-summary" class="sr-only">` next to the canvas.
- Evidence: `#scene` originally had no `aria-describedby`, so screen reader users heard "Game world" with no summary of controls. UI-031 adds a short offscreen summary covering 1–7 tools, 8 rail, 9 dock, 0 airport, Space pause, K keyboard tile cursor with arrow keys and Enter, camera keys (WASD/arrows, Q/E, Z/X), panel hotkeys and Escape.
- Why it matters: a screen reader user entering the page got no immediate description of how to play or which shortcuts exist.
- Fix: implemented in UI-031: the canvas references `#controls-summary`, an offscreen `class="sr-only"` paragraph with the controls summary, and `tests/a11y/QA-009.test.ts` asserts the reference and the summary text.

## Sign-off

- P0 issues: 0
- P1 issues: 0
- P2 issues: 0 open (P2-A11Y-01 and P2-A11Y-02 fixed in UI-031; P2-A11Y-03 fixed in UI-030)
- P3 issues: 0 open (P3-A11Y-01 and P3-A11Y-02 fixed in UI-031)
- Automated audit: `tests/a11y/QA-009.test.ts` (all checks pass on current `main`; contrast, ARIA and canvas-description assertions guard the fixed values).
