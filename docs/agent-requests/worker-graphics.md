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
