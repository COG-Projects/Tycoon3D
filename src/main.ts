import './style.css';
import './ui/panels/polish.css';
import './ui/panels/tutorial.css';
import { installTestHooks } from './app/testHooks';
import { wireAudio, wireLiveCamera } from './app/wiring/audio';
import {
  bindBuildToolUi,
  configureBuildTools,
  createBuildToolsForState,
  onBuyModelSelected,
  roadMode,
  setRoadModeFromHud,
  setSpeed,
  setTool,
  speed,
  syncBuildToolUi,
  tool,
} from './app/wiring/buildTools';
import { createRenderer, startFrameLoop } from './app/wiring/frameGlue';
import { wireHudPanels } from './app/wiring/hudPanels';
import {
  announceTileCursor,
  setTileCursorActive,
  tileCursorActive,
  updateHoverVisual,
  wireInputTools,
} from './app/wiring/inputTools';
import {
  handleLoad,
  menu,
  onboarding,
  resetViewForState,
  saveGameFromHud,
  saveUi,
  tutorialPanel,
  wireSaveMenu,
} from './app/wiring/saveMenu';
import {
  cameraSettings,
  settingsController,
  wireSettingsCamera,
} from './app/wiring/settingsCamera';
import { createLiveErrorBoundary, wireSim } from './app/wiring/sim';
import { tileCenterX, tileCenterZ } from './render/coords';
import { LiveViewController } from './render/liveView';
import { hasSave } from './save';
import { getLiveTruckView } from './sim/fleet/state';
import { Simulation } from './sim/simulation';
import { findLandNearCenter } from './sim/terrain';
import { wireHudEvents } from './ui/appWiring';
import { Hud } from './ui/hud';
import { KeybindManager } from './ui/panels/keybinds';

const canvasEl = document.getElementById('scene');
if (!(canvasEl instanceof HTMLCanvasElement)) throw new Error('Canvas #scene not found.');
const canvas = canvasEl;
const tileCursorReadoutEl = document.getElementById('tile-cursor-readout');

const renderer = createRenderer(canvas);
let liveView: LiveViewController | null = null;
// FND-057: the audio controller registers the live camera listener from the rig and the live
// view state. wireAudio runs before wireSim so both share one event feed and action wrapper.
wireLiveCamera(renderer.rig, () => liveView);
const sim = Simulation.newGame();
wireAudio(sim);
const wiring = wireSim(sim);
const actions = wiring.actions;
// FND-038 live-loop error boundary. It reports each unique failure once and lets the frame
// loop and HUD keep running. The notify callback reads hudForErrors, set right after the HUD
// is constructed, so HUD callbacks can be guarded during construction too.
let hudForErrors: Hud | null = null;
const errorBoundary = createLiveErrorBoundary({
  notify: (text, kind) => {
    hudForErrors?.toast(text, kind ?? 'error');
  },
});
const keys = new Set<string>();
const keybinds = new KeybindManager();

const hud = new Hud({
  onTool: (next) => errorBoundary.run('hud.onTool', () => setTool(next)),
  onSpeed: (next) => errorBoundary.run('hud.onSpeed', () => setSpeed(next)),
  onSave: () => errorBoundary.run('hud.onSave', () => saveGameFromHud()),
  onLoad: () => errorBoundary.run('hud.onLoad', () => handleLoad()),
  onRoadMode: (mode) =>
    errorBoundary.run('hud.onRoadMode', () => {
      setRoadModeFromHud(mode);
    }),
  onOrderAdd: () =>
    errorBoundary.run('hud.onOrderAdd', () => {
      if (!getLiveTruckView(sim.state)) return;
      if (tool !== 'orders') setTool('orders');
      else hud.toast('Click a truck stop (or its road entry tile) to add an order.', 'info');
    }),
  onOrderRemove: (index) =>
    errorBoundary.run('hud.onOrderRemove', () => {
      const res = actions.removeOrder(index);
      if (!res.ok && res.error) hud.toast(res.error, 'error');
      updateHoverVisual();
    }),
  onOrderMove: (index, dir) =>
    errorBoundary.run('hud.onOrderMove', () => {
      const res = actions.moveOrder(index, dir);
      if (!res.ok && res.error) hud.toast(res.error, 'error');
    }),
  onOrderLoad: (index) =>
    errorBoundary.run('hud.onOrderLoad', () => {
      actions.toggleOrderLoad(index);
    }),
  onOrdersClear: () =>
    errorBoundary.run('hud.onOrdersClear', () => {
      actions.clearOrders();
      hud.toast('Orders cleared. Truck stopped.', 'info');
      updateHoverVisual();
    }),
});
hudForErrors = hud;

// The HUD also refreshes from simulation events, so actions outside the frame loop
// (buttons, load, menu) show up at once. Paid deliveries show an info toast. The event
// handler goes through the boundary so a HUD throw still shows a toast and logs once.
const eventHud = {
  update: errorBoundary.guard('hud.events.update', (target: Simulation) => hud.update(target)),
  toast: errorBoundary.guard('hud.events.toast', (text: string, kind?: 'info' | 'error') =>
    hud.toast(text, kind),
  ),
};
wireHudEvents({ hud: eventHud, sim, events: wiring.ui.events });

liveView = new LiveViewController({
  sim,
  renderer,
  onNotify: (text, kind) => hud.toast(text, kind ?? 'info'),
});

wireSaveMenu({
  sim,
  renderer,
  hud,
  errorBoundary,
  keys,
  getLiveView: () => liveView,
  getFleetCount: () => wiring.fleet.vehicles.length,
});

configureBuildTools({
  sim,
  actions,
  renderer,
  hud,
  getFleetCount: () => wiring.fleet.vehicles.length,
  refreshVisual: updateHoverVisual,
  announceCursor: announceTileCursor,
  cursorActive: () => tileCursorActive,
  setCursorActive: setTileCursorActive,
});
wireInputTools({
  sim,
  actions,
  hud,
  renderer,
  canvas,
  tileCursorReadoutEl,
  keys,
  keybinds,
  getLiveView: () => liveView,
  getCameraSettings: () => cameraSettings,
  getSettingsController: () => settingsController,
  getSaveUi: () => saveUi,
  getMenu: () => menu,
  getOnboarding: () => onboarding,
});

// FND-058: HUD shell, live panels and selection wiring move into the hudPanels controller.
wireHudPanels({
  sim,
  actions,
  renderer,
  canvas,
  hud,
  errorBoundary,
  getLiveView: () => liveView,
  isBlocked: () => menu.isOpen || settingsController?.isOpen === true ||
    saveUi?.isOpen === true || onboarding?.isOpen === true,
  onBuyModelSelected: (selection) => onBuyModelSelected(selection),
});

createBuildToolsForState();
bindBuildToolUi();
renderer.rebuildWorld(sim);
const startSpot = findLandNearCenter(sim.state.heights, sim.size);
renderer.rig.setTarget(tileCenterX(startSpot.x, sim.size), tileCenterZ(startSpot.y, sim.size));
hud.setLoadAvailable(hasSave());
hud.setSpeed(speed);
hud.setTool(tool);
hud.setRoadMode(roadMode);
syncBuildToolUi();
hud.update(sim);

wireSettingsCamera({ renderer, keybinds });

installTestHooks({
  sim,
  actions,
  getSpeed: () => speed,
  applyLoadedState: (state, message) => resetViewForState(state, message),
  onSaved: () => hud.setLoadAvailable(hasSave()),
});

startFrameLoop({
  sim,
  actions,
  renderer,
  hud,
  errorBoundary,
  keys,
  getLiveView: () => liveView,
  getMenu: () => menu,
  getSaveUi: () => saveUi,
  getTutorialPanel: () => tutorialPanel,
});
