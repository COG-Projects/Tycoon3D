## 2026-12-18 16:30 UTC — Wire VIS-011 LOD and instancing into the live renderer
- Type: follow-up
- Found while: VIS-011 implementation and acceptance review
- Evidence: `src/render/core/instancing.ts` (`InstancedFleetRenderer`) and `src/render/core/lod.ts` (`LodSelector`, `selectLodForDistance`) are imported only by `tests/render/VIS-011.test.ts` and `tests/render/VIS-014.test.ts`; no live code in `src/render/renderer.ts` or `src/render/fleetVehicles.ts` imports them. `src/render/fleetVehicles.ts` still creates one mesh per vehicle, so the accepted 300-truck draw-call reduction is not active in live play.
- Why it matters: a 300-truck fleet in the running game does not get the instanced LOD batches or the measured draw-call reduction; VIS-011's `write_paths` did not include `src/render/renderer.ts` or `src/render/fleetVehicles.ts`.
- Suggested scope and write paths: an integration card owning `src/render/fleetVehicles.ts` and `src/render/renderer.ts` that feeds live truck fleet poses into `InstancedFleetRenderer.sync`, updates batches in place each frame, and disposes them on world reload.
- Blocking a current card: no

## 2026-12-18 16:30 UTC — Wire VIS-014 performance probe and budget report into the live renderer
- Type: follow-up
- Found while: VIS-014 implementation and acceptance review
- Evidence: `src/render/core/perf.ts` (`RendererPerfProbe`, `RenderPerfMonitor`) and `src/render/core/rendererBudget.ts` (`evaluateSceneBudget`, `formatBudgetReport`) are imported only by `tests/render/VIS-014.test.ts` and `tests/perf/QA-006.test.ts`. `src/render/renderer.ts` has no `perf`, `frameTimeMs` or `drawCalls` member; `Renderer.render()` only calls `this.webgl.render(this.scene, this.rig.camera)` at line 587.
- Why it matters: VIS-014's acceptance says the renderer exposes frame time and draw-call counts, but the live `Renderer` does not expose them yet because `src/render/renderer.ts` was outside the card's `write_paths`. The probe and budget modules work only when a caller instantiates them.
- Suggested scope and write paths: an integration card owning `src/render/renderer.ts` (and its renderer test) that creates a `RendererPerfProbe(this.webgl)`, calls `beginFrame`/`endFrame` around `render()`, and exposes `getPerfReport()` / draw-call counters for a debug HUD or QA readout.
- Blocking a current card: no

## 2026-12-18 16:47 UTC — Add a keyboard tile cursor for keyboard-only map placement
- Type: gap
- Found while: QA-009 accessibility audit
- Evidence: `src/main.ts` maps all tile picking, road lines, depot/station placement and buy-on-tile actions to `canvas.addEventListener('pointerdown', ...)` and `pointermove`; the `keydown` switch (lines 573-655) covers tools, speed, camera, views, orders and cancel but has no Enter/Space map action or keyboard grid cursor. `docs/qa/accessibility.md` P2-A11Y-03 records the finding.
- Why it matters: a keyboard-only player can operate menus, settings, panels, camera and tool selection but cannot place roads or buildings on the map, so cannot complete the core game loop without a pointing device (WCAG 2.1.1 keyboard gap).
- Suggested scope and write paths: `src/main.ts`, `src/ui/panels/keybinds.ts`, `index.html`, `src/style.css` and a new test in `tests/ui/` or `tests/a11y/`: add a keyboard tile cursor mode with a visible tile focus highlight, Arrow keys move the cursor, Enter/Space applies the active tool or placement, Escape cancels, and an `aria-live="polite"` readout announces tile, active tool and result; keep `Tab` reserved for focus navigation.
- Blocking a current card: no

## 2026-12-18 16:47 UTC — Fix accessibility contrast and selected-state ARIA gaps
- Type: bug
- Found while: QA-009 accessibility audit
- Evidence: `docs/qa/accessibility.md` P2-A11Y-01 measures active button text `#eaf1f7` on `--accent #3b82f6` at 3.23:1 (< 4.5:1 AA); `src/main.ts`/`src/ui/hud.ts`/`index.html` toggle `.active` on speed, tool, panel and road-mode buttons without `aria-pressed` (P2-A11Y-02); P3-A11Y-01 measures `--danger #f87171` on the panel composite at 4.35:1; P3-A11Y-02 notes the canvas has no fallback or `aria-describedby` to the help text.
- Why it matters: low-vision players get low-contrast selected controls, screen reader users do not hear the active tool/speed, and the canvas has no descriptive fallback.
- Suggested scope and write paths: `src/style.css` (active surface background to `#1d4ed8` or darker token, `--danger` to `#fca5a5`), `src/main.ts`, `src/ui/hud.ts`, `index.html` (`aria-pressed` on active state buttons, `aria-describedby="help-body"` on `#scene` with a short offscreen controls summary), and update `tests/a11y/QA-009.test.ts` contrast assertions.
- Blocking a current card: no
