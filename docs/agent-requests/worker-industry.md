# Card requests — worker-industry

Requests from Agent 4 Industry (`worker-industry`) for the user to review after the existing cards are done.

## 2026-12-18 02:22 UTC — Large islands map seed 42 fails industry placement and hangs ~148 s
- Type: bug
- Found while: audit of accepted CRG-013 on current `main` (`f37cab9`)
- Evidence: `bun -e "import { generateMap } from './src/sim/world/generators'; generateMap('islands', 256, 42)"` throws `Error: No valid site for industry: farm` after 148018 ms. Error comes from `src/sim/industryGen.ts:328` in `generateIndustries`. The accepted test `tests/cargo/CRG-013.test.ts` only covers fixture seed 7; `tests/world/generators.test.ts` only checks islands at 128.
- Why it matters: a player who picks a large (256) islands map with seed 42 cannot start a new game. The fallback `tryFullScan` in `src/sim/industryGen.ts` also takes about 148 s before it fails, so the UI freezes for that time. Other large-map seeds may fail the same way.
- Suggested scope and write paths: `src/sim/industryGen.ts` (make placement fall back to a valid smaller/rotated footprint or relax the connectivity check instead of throwing; add a fast fail-safe so the full scan does not run 5 spacing steps x 4 rotations x 65536 tiles with a full BFS per candidate), `tests/cargo/CRG-013.test.ts` or a new `tests/cargo/CRG-*.test.ts` covering seed 42 and a few more seeds on 256 for all three generators. A real fix likely needs `src/sim/industryPlacement.ts` too, and should check whether `keepsLandConnected` rejects every farm site on that terrain.
- Blocking a current card: no

## 2026-12-18 16:55 UTC — Wire fleet selection to the VIS-025 renderer marker in main.ts
- Type: gap / follow-up
- Found while: VIS-025 (Render all live fleet vehicles)
- Evidence: `Renderer.setSelectedVehicle(vehicleId)` renders the highlight ring and beacon for a selected fleet vehicle (`src/render/fleetVehicles.ts`, `src/render/renderer.ts`), but `src/main.ts` never calls it. The live selection lives in `FleetWiringController.selectedVehicleId` (`src/ui/panels/fleetWiring.ts:121`) and the follow selection in `LiveViewController.selectedKey` (`src/render/liveView.ts:67`). `renderer.sync(sim)` in the `frame()` loop (`src/main.ts:965`) has no selection input.
- Why it matters: in the running game the player cannot see which fleet vehicle is selected; the selection marker only appears when another caller calls `renderer.setSelectedVehicle`.
- Suggested scope and write paths: `src/main.ts` (pass the fleet list or follow selection to `renderer.setSelectedVehicle(id)` when it changes, and clear it on load/new game), optionally `src/render/liveView.ts` to expose the followed/selected vehicle ID. Add a small test in `tests/ui/*` or `tests/render/*` that checks the wiring string/behavior.
- Blocking a current card: no

## 2026-12-18 17:05 UTC — Mount the UI-011 tutorial panel in the live HUD
- Type: gap / follow-up
- Found while: UI-011 (Add tutorial and onboarding)
- Evidence: `src/ui/panels/tutorial.ts` exports `TutorialPanel` / `createTutorialPanel` with `mount(root)`, `update(state)`, `skip()`, `reset()` and `restart()`, and `src/ui/panels/tutorial.css` styles it, but `src/main.ts` and `src/ui/panels/hudShell.ts` never create the panel, mount it on a DOM root, load the CSS or call `update(sim)` in the frame loop.
- Why it matters: in the running game the tutorial steps, skip button and dismissal record do not appear until a wiring card mounts the panel. New players get no onboarding hint yet.
- Suggested scope and write paths: `index.html` (a `#tutorial-root` container), `src/main.ts` (import the CSS, create the panel with `localStorage`, mount it, call `update(sim.state)` with the HUD update and `reset()` on load/new game, notify through `hud.toast`), and a wiring test in `tests/ui/*` or `tests/render/*`. Keep the panel non-modal and add a way to turn it back on for players who skipped it.
- Blocking a current card: no

## 2026-12-18 16:20 UTC — VIS-013 depot and terminal visuals need renderer wiring
- Type: follow-up
- Found while: VIS-013
- Evidence: `src/render/models/structures/depotTerminal.ts` exports `DepotTerminalLayer` (bays 1-4, entry arrows, service state, disconnected and queue markers), built like VIS-012 `BridgeTunnelMeshLayer`; VIS-013 write paths did not include `src/render/renderer.ts`, so nothing calls the layer yet.
- Why it matters: depots and multi-bay terminals render with the old single-bay meshes until the layer is wired into the world sync; bay count and service state are not visible in game.
- Suggested scope and write paths: add the layer to `Renderer` sync/rebuild/dispose in `src/render/renderer.ts` and cover with a focused renderer test.
- Blocking a current card: no

## 2026-12-18 16:50 UTC — Add :has() fallback classes for Firefox 114-120
- Type: gap
- Found while: QA-008
- Evidence: `src/style.css` (`#left-column:has(...) ~ #help`, `#left-column:has(...) #chains-panel`) and `src/ui/panels/polish.css` (`#ui:has(.tutorial-panel:not(.hidden)) #help`, `#left-column`, `#chains-panel`) rely on CSS `:has()`. Vite's build target floor is Firefox 114, which ignores `:has()` until Firefox 121, so those hiding/shrinking rules do not apply there.
- Why it matters: P2 cosmetic only. On compact windows in Firefox 114-120 the Getting started tutorial can cover the bottom of the left column and the help panel can sit under the road tool panel; all controls stay reachable and saves/loads work.
- Suggested scope and write paths: toggle root classes (for example `tutorial-visible` and `road-tool-open`) from `src/main.ts` when the tutorial or road panel changes, and add equivalent class selectors in `src/style.css` and `src/ui/panels/polish.css`.
- Blocking a current card: no
