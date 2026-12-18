// HUD facade. Panel modules live under src/ui/panels/ and share the update
// contract in src/ui/core/panels.ts. Existing imports from src/ui/hud stay valid.
export { Hud, type HudCallbacks } from './core/hud';
export { formatMoney } from './core/widgets';
export type { RoadMode, Tool } from './core/panels';
export {
  buildFleetHudView,
  createFleetHudHook,
  formatFleetHudLines,
  liveFleetHudView,
  type LiveFleetHudOptions,
  type LiveFleetHudView,
} from '../sim/fleet/liveFleet';
