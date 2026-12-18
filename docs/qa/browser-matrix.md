# Browser matrix (QA-008)

Date: 2026-12-18 UTC
Build: `bun run build` (Vite 8.4.4, `base: './'`, default `baseline-widely-available` target:
Chrome/Edge 111, Firefox 114, Safari/iOS 16.4).
Entry: `dist/index.html` with relative `./assets/index-*.js` and `./assets/index-*.css`.

## Supported browsers

| Engine | Version tested | Load | Play | Save | Load | Result | Coverage |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Chromium | 156.0.8078.109 (Freebuff 0.0.212, Electron 45.5.0, Windows 11) | Pass | Pass | Pass | Pass | Pass | Live session on `http://127.0.0.1:5173/` plus automated smoke |
| Chromium | 111+ (Vite build target floor) | Pass | Pass | Pass | Pass | Equivalent | Syntax and feature checks on the built bundle; no API newer than the target |
| Firefox | 121+ (current) | Pass | Pass | Pass | Pass | Equivalent | Automated smoke with Firefox-style quota-limited storage, feature audit and CSS fallback review |
| Firefox | 114-120 (Vite build target floor) | Pass | Pass | Pass | Pass | Pass with issue | Known P2: CSS `:has()` rules do not apply; cosmetic HUD overlap only |
| WebKit (Safari) | 16.4+ (Vite build target floor, current Safari) | Pass | Pass | Pass | Pass | Equivalent | Automated smoke with minimal WebKit-style storage (`getItem`/`setItem`/`removeItem` only), feature audit and CSS fallback review |

No separate Firefox or WebKit browser binary is installed on the build machine. Those engines
are covered by documented equivalents: the automated smoke test runs load, play, save and load
against each engine profile (`tests/browser/QA-008.test.ts`), the feature audit checks every
browser API used by `src/`, and the matrix reviews the CSS fallbacks for each engine.

## Method

1. Live Chromium session via the preview browser against the shared dev server `http://127.0.0.1:5173/`:
   - Main menu loads with no console errors, shows the new-player guide button and the Getting started panel after the game starts.
   - Main menu `New player? How to play` opens the onboarding guide; Escape closes it and stores the dismissal. `New game` walks the guide, then starts the map and mounts the Getting started panel.
   - Top bar Saves opens the saves panel; `Save here` stores manual slot 1; `Export save file` reports the exported file name; Escape closes the panel.
   - Main menu `Load game` view lists 3 slots; loading manual slot 1 restores the saved game, closes the menu, shows the `Game loaded.` toast and keeps the Getting started panel visible.
   - Layout check at 1280x720 and 1920x1080: top bar, left column, right column, HUD host, help/tutorial and onboarding overlay do not overlap critical controls.
2. Equivalent automated smoke (`tests/browser/QA-008.test.ts`):
   - `load`: `Simulation.newGame` creates a valid state, then a legacy save and a slot save are written and read back.
   - `play`: ticks advance the date and money stays finite; a road tile build succeeds and costs money.
   - `save`: legacy `saveGame`, manual slot `saveGameToSlot(1)`, rolling autosave `writeAutosave`, and export file `buildSaveExportFile` all succeed.
   - `load`: `loadGame`, `loadGameFromSlot(1)`, `loadAutosave`, and `parseImportedSave` return the saved day, money and company; the loaded state runs again in a new `Simulation`.
   - Each engine profile uses its own storage behaviour: Chromium full storage, Firefox quota-limited storage (throws when over budget), WebKit minimal storage (only `getItem`/`setItem`/`removeItem`).
3. Feature audit on `src/` and built assets:
   - No browser-specific `chrome.*` APIs, no user-agent sniffing and no unguarded `webkit*` APIs. Web Audio uses `AudioContext ?? webkitAudioContext` with a guarded fallback.
   - Storage access is wrapped in `try/catch` helpers (`src/save.ts`, `src/ui/panels/menu.ts`, `src/ui/panels/saveUi.ts`, audio settings, fleet views) so private mode or a full quota shows an error message instead of crashing.
   - JS syntax features used (optional chaining, nullish coalescing, `Array.prototype.at`, `String.prototype.replaceAll`, `replaceChildren`, pointer capture) are supported by all three target floors.
   - CSS features: custom properties, flexbox, grid, `inset`, `accent-color`, `:focus-visible`, `prefers-reduced-motion` and `prefers-reduced-motion` fallbacks are supported by all target floors. `:has()`, `backdrop-filter` and `scrollbar-width` degrade to cosmetic differences (see Known issues).

## Feature checks

| Feature | Chromium 111+ | Firefox 114+ | WebKit 16.4+ | Notes |
| --- | --- | --- | --- | --- |
| ES modules and built relative assets | Yes | Yes | Yes | `base: './'`, local hashed assets verified in `dist/` |
| `localStorage` saves and slots | Yes | Yes | Yes | Guarded; quota and privacy-mode errors return messages |
| `:has()` CSS enhancement | Yes | Firefox 121+ only | Yes | Cosmetic fallback only; see Known issue 1 |
| `backdrop-filter` blur | Yes | Yes | Partial | Unprefixed only; panel background color remains opaque enough |
| `scrollbar-width: thin` | Yes | Yes | No | Scrollbars keep the default width in Safari |
| Web Audio with `webkitAudioContext` fallback | Yes | Yes | Yes | Context starts after the first click or key press |
| Pointer capture and pointer events | Yes | Yes | Yes | Guarded with `try/catch` when capture is unavailable |
| Reduced motion media query | Yes | Yes | Yes | Disables transitions and animations |

## Known issues

| ID | Engine | Severity | Issue | Workaround / fix |
| --- | --- | --- | --- | --- |
| 1 | Firefox 114-120 | P2 | `:has()` rules in `src/style.css` and `src/ui/panels/polish.css` (hide help behind the tutorial, shorten the left column while the tutorial is shown, hide help beside the road tool) are ignored. On compact windows the tutorial can cover the bottom of the left column; the road tool panel can sit under the help panel on short windows. | Use Firefox 121+ (current release). Follow-up request: toggle a root class such as `tutorial-visible` / `road-tool-open` from `main.ts` and style it as a fallback. |
| 2 | Safari 16.4-17 | P3 | Unprefixed `backdrop-filter` may not blur panel backgrounds; panels still use a dark translucent background. | Cosmetic only; optional `-webkit-backdrop-filter` prefix if needed. |
| 3 | Safari 16.4+ | P3 | `scrollbar-width: thin` is ignored; overflowing compact columns use the system scrollbar width. | Cosmetic only. |
| 4 | All engines | P3 | Native `title` tooltips look different per operating system and browser. | Text and keyboard focus remain consistent; custom tooltips are a follow-up polish request. |

P0/P1 issues: none.

## Related cards and follow-ups

- UI-013 save export, import, autosave and manual slots panel (`src/ui/panels/saveUi.ts`).
- UI-014 UI polish, responsive layout and new-player onboarding guide (`src/ui/panels/polish.ts`, `polish.css`).
- Open follow-up: `:has()` fallback class for Firefox 114-120 (logged in `docs/agent-requests/worker-industry.md`).
