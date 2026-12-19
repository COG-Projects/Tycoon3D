# Tycoon 3D — Accessibility audit (QA-009)

Date: 2026-12-19 (UI-030 update)
Card: QA-009 — Add accessibility audit
Dependencies: UI-012 (settings, keybinds, accessibility), UI-014 (UI polish and responsive layout), UI-030 (keyboard tile cursor)

## Verdict

No P0 or P1 accessibility issues remain. The audit found three P2 (moderate) issues and two P3 (low) issues; each one has a concrete fix below. UI-030 fixed P2-A11Y-03 with the keyboard tile cursor and its polite live readout. The other two P2 issues and two P3 issues stay open. They do not block keyboard navigation of menus, panels, dialogs, settings or keybinds, and they do not prevent a keyboard-only user from reaching the game UI or placing items on the map.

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
- All 47 buttons are native `<button type="button">` controls with visible text names; no positive `tabindex` exists.
- `#hud-host` is a focusable region (`tabindex="-1"`) so focus moves to the opened panel and returns to the opener on close.
- Dialogs (`#main-menu`, `#settings-overlay`, `#onboarding-overlay`, `#save-panel`) have `role="dialog"`, `aria-modal`, `aria-labelledby` pointing at an existing visible title, and `aria-hidden` state toggled by their controllers.
- No duplicate element ids exist in `index.html`.

### Contrast

Measured with the WCAG relative-luminance formula. Panel background is the translucent `rgba(15, 23, 32, 0.84)` composited over the map background `#bfe3f2` → `#2b3842`.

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
| Active button text `#eaf1f7` on accent `#3b82f6` | 3.23:1 | AA 4.5:1 | **Fail — P2-A11Y-01** |
| Danger token `#f87171` on panel `#2b3842` | 4.35:1 | AA 4.5:1 | **Fail — P3-A11Y-01** |
| High-contrast text `#ffffff` on `#0b1118` | 18.96:1 | AAA 7:1 | Pass |
| High-contrast muted `#e2e8f0` on `#0b1118` | 15.38:1 | AAA 7:1 | Pass |
| High-contrast button text `#ffffff` on `#111c28` | 17.20:1 | AAA 7:1 | Pass |
| High-contrast accent `#60a5fa` on `#0b1118` | 7.46:1 | AAA 7:1 | Pass |
| High-contrast primary `#ffffff` on `#1d4ed8` | 6.70:1 | AA 4.5:1 | Pass |

### Labels and roles

- Every `<button>` has a non-empty visible text name (47/47); tooltips in `title` add hints and are never the only name.
- Every `<input>`, `<select>` and `<textarea>` has an associated `<label for>`, a wrapping `<label>`, or `aria-label` (file import input).
- `#scene` canvas has `aria-label="Game world"`; `#label-layer` is `aria-hidden="true"` so duplicate map labels are not announced.
- `#panel-bar` is `<nav aria-label="Game panels">`; `#hud-host` is `role="region" aria-label="Panel host"`.
- Live messages use `role="status"`: `#toast`, `#menu-status`, `#save-message`, `#menu-slots-message`, `#menu-settings-message`, and the UI-030 `#tile-cursor-readout` polite offscreen live region (`aria-live="polite"`, `aria-atomic="true"`, class `sr-only`).
- `#btn-help-hide` uses `aria-controls="help-body"` and `aria-expanded`; panel buttons use `aria-controls="hud-host"` and `aria-expanded`.
- Dialogs are named through `aria-labelledby`; sections inside Save and Settings use `aria-labelledby`.

### Reduced motion

- `src/style.css` has `@media (prefers-reduced-motion: reduce)` and `:root.reduce-motion *` rules that reduce animation and transition durations to `0.001ms`, limit animation iteration to one and set `scroll-behavior: auto`.
- `src/ui/panels/polish.css` removes onboarding overlay/card transitions under the same media query.
- `SettingsController` defaults `graphics.reducedMotion` to the system `prefers-reduced-motion: reduce` preference on first load, persists the setting in local storage, and toggles the `reduce-motion` class and `data-reduce-motion` attribute on the document root.
- High contrast is available both from Settings and persisted; it switches the token set to the high-contrast values checked above.

## Issues

### P2-A11Y-01 — Active tool, panel and speed button text contrast is 3.23:1
- Severity: P2 (moderate)
- Where: `src/style.css` — `#top-bar button.active, .panel button.active { background: var(--accent); }`; `--accent: #3b82f6`; button text `#eaf1f7`.
- Evidence: measured 3.23:1 by `tests/a11y/QA-009.test.ts`; normal 13px button text needs 4.5:1 under WCAG 2.1 AA 1.4.3. High-contrast mode already uses `#1d4ed8` (6.70:1 with white) and is fine.
- Why it matters: the selected/active tool and speed are the lowest-contrast controls in the default theme, which is difficult for low-vision players.
- Fix: change the default active background token/rule from `var(--accent)` (`#3b82f6`) to `#1d4ed8` (6.70:1 with `#eaf1f7`/`#ffffff`) or darken the accent token for active surfaces only; keep the paused/active border and focus ring. Add a CSS contrast guard in `tests/a11y/QA-009.test.ts` once fixed.

### P2-A11Y-02 — Main HUD active tool, speed and road mode state is visual only
- Severity: P2 (moderate)
- Where: `src/main.ts` / `src/ui/hud.ts` / `index.html` — top-bar speed buttons (`data-speed`), toolbar tool buttons (`data-tool`), panel buttons (`data-panel`) and road mode buttons toggle the `.active` class but do not set `aria-pressed` (or `aria-current`). Sub-panels such as `buildTools.ts`, `mapModes.ts`, `roadTools.ts`, `fleetList.ts` and `dealershipFilters.ts` do set `aria-pressed`.
- Evidence: code search for `aria-pressed` finds no matches in `src/main.ts`, `src/ui/hud.ts` or `index.html`; `tests/a11y/QA-009.test.ts` records this gap.
- Why it matters: a screen reader user does not hear which tool or speed is currently selected, and cannot tell when Space/1–7/B/M changed it.
- Fix: in the HUD update path set `aria-pressed="true"`/`"false"` on the seven tool buttons, speed buttons, panel buttons (alongside existing `aria-expanded` in `HudShell`) and the two road mode buttons whenever the active state changes; initialize them to `"false"` in `index.html`. Add assertions in UI-002/UI-019 tests.

### P2-A11Y-03 — Keyboard-only play cannot target map tiles (no keyboard tile cursor) — fixed by UI-030
- Severity: P2 (moderate; keyboard works for all UI but core map placement requires a pointer) — fixed in UI-030
- Where: `src/main.ts` — originally only `canvas.addEventListener('pointerdown', ...)` and `pointermove` picked a map tile, set a road line, placed depots/stations or bought at a tile. UI-030 adds `tileCursorActive`, `tileCursorTile`, the `K` toggle (`tileCursor` keybind), arrow-key movement, `Enter`/`Space` apply and `Escape` cancel in `src/main.ts`; `src/ui/panels/keybinds.ts` holds the pure cursor movement, terrain and readout helpers; `index.html` holds `#tile-cursor-readout`.
- Evidence: the original audit found that main keyboard switch cases covered `Digit1`–`Digit7`, `Space`, `U`, `C`, `H`, `I`, `R`, `B`, `M` and `Escape`, while `pointerdown` performed all tile selection and no focused-tile state or Enter action existed. UI-030 now exposes the keyboard tile cursor, applies every tool at the focused tile, keeps `Digit1`–`Digit7` shortcuts and `hud.setTool(tool)` wiring unchanged, and announces tile coordinates, terrain, tile detail, active tool and result through the polite live region.
- Why it matters: a player who cannot use a pointing device could open menus, change settings, switch tools and pan the camera, but could not place roads, depots, stops or buy vehicles on the map, so could not complete a game loop without a pointer. This was the main WCAG 2.1.1 keyboard gap.
- Fix: implemented in UI-030: `K` (`tileCursor`) toggles the keyboard tile cursor without binding `Tab`; arrow keys move it tile by tile with a visible tile highlight and canvas focus outline; `Enter`/`Space` apply the active tool/placement at the cursor; `Escape` cancels the current line/tool and then leaves cursor mode; the offscreen `aria-live="polite"` readout announces tile coordinates, terrain, active tool and action result. `tests/ui/UI-030.test.ts` covers the pure helpers and live wiring.

### P3-A11Y-01 — Danger token text contrast is 4.35:1, slightly below AA
- Severity: P3 (low; alert boxes override to `#fecaca` which passes)
- Where: `src/style.css` — `--danger: #f87171` on panel background `#2b3842`.
- Evidence: measured ratio 4.35:1 by `tests/a11y/QA-009.test.ts`, just under the 4.5:1 normal-text threshold. The `.alert` rule uses `#fecaca` text on a translucent red background and passes; other `var(--danger)` uses are small accents/labels.
- Why it matters: small danger labels or validation hints using the raw token are marginal for low-vision players.
- Fix: raise `--danger` to `#fca5a5` (approximately 6.4:1 on the panel composite) or use `#fecaca` everywhere danger text is rendered; keep the red border and background tint.

### P3-A11Y-02 — Canvas has a name but no fallback or instructions reference
- Severity: P3 (low)
- Where: `index.html` — `<canvas id="scene" aria-label="Game world"></canvas>` has no fallback content and no `aria-describedby` pointing to the How to play help.
- Evidence: `#scene` is empty; `#help` explains controls visually but is not referenced by the canvas. Screen reader users hear "Game world" with no summary of controls or the pointer-only limitation.
- Why it matters: a screen reader user entering the page gets no immediate description of how to play or which shortcuts exist.
- Fix: add `aria-describedby="help-body"` and/or an offscreen summary paragraph next to the canvas describing the controls (1–7 tools, Space pause, WASD/arrows camera, Esc cancel) and keep it in sync with P2-A11Y-03 when the keyboard cursor lands. Add `role="img"` only if the canvas remains non-interactive for assistive tech, otherwise use an application/region role with the keyboard cursor.

## Sign-off

- P0 issues: 0
- P1 issues: 0
- P2 issues: 2 open (P2-A11Y-01, P2-A11Y-02); 1 fixed in UI-030 (P2-A11Y-03)
- P3 issues: 2 open (P3-A11Y-01, P3-A11Y-02)
- Automated audit: `tests/a11y/QA-009.test.ts` (all checks pass on current `main`; exceptions are asserted to match this document).
