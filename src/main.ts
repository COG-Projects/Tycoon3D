import './style.css';
import './ui/panels/polish.css';
import './ui/panels/tutorial.css';
import { installTestHooks } from './app/testHooks';
import { wireAudio, wireLiveCamera } from './app/wiring/audio';
import {
  bindBuildToolUi,
  clearBuildToolsForQuit,
  configureBuildTools,
  createBuildToolsForState,
  onBuyModelSelected,
  orientation,
  resetBuildToolsForWorld,
  roadMode,
  setRoadModeFromHud,
  setSpeed,
  setTool,
  speed,
  syncBuildToolUi,
  syncRootStateClasses,
  tool,
} from './app/wiring/buildTools';
import {
  clearActiveDealer,
  contractsWiring,
  financePanel,
  fleetAlertsPanel,
  hudShell,
  orderWiring,
  refreshHudPanelsAfterLoad,
  refreshLiveFleetAlerts,
  refreshRivalsPanelForFrame,
  refreshRouteFinance,
  refreshRouteTemplates,
  resetHudPanels,
  selection,
  wireHudPanels,
} from './app/wiring/hudPanels';
import {
  announceTileCursor,
  resetInteraction,
  resetTileCursor,
  setTileCursorActive,
  tileCursorActive,
  updateHoverVisual,
  wireInputTools,
} from './app/wiring/inputTools';
import { createLiveErrorBoundary, stepSimTick, wireSim } from './app/wiring/sim';
import { SETTINGS } from './data/settings';
import { tileCenterX, tileCenterZ } from './render/coords';
import { createLabelOverlay, type LabelOverlay } from './render/layers/labels';
import { Renderer } from './render/renderer';
import { LiveViewController } from './render/liveView';
import { hasSave, loadGame, saveGame } from './save';
import { Simulation } from './sim/simulation';
import { findLandNearCenter } from './sim/terrain';
import type { GameState } from './sim/types';
import { wireHudEvents } from './ui/appWiring';
import { Hud } from './ui/hud';
import { KeybindManager } from './ui/panels/keybinds';
import { MenuController } from './ui/panels/menu';
import { OnboardingGuide, PolishController, applyPolishToDocument } from './ui/panels/polish';
import { createTutorialPanel, type TutorialPanel } from './ui/panels/tutorial';
import { SaveUiController } from './ui/panels/saveUi';
import {
  DEFAULT_GAME_SETTINGS,
  SettingsController,
  applyCameraFieldOfView,
  labelMaxDistance,
  resolveGraphicsPixelRatio,
  type CameraPreferences,
  type GameSettings,
  type GraphicsPreferences,
  type LabelPreferences,
  type SettingsSection,
} from './ui/panels/settings';

const canvasEl = document.getElementById('scene');
if (!(canvasEl instanceof HTMLCanvasElement)) throw new Error('Canvas #scene not found.');
const canvas = canvasEl;
const tileCursorReadoutEl = document.getElementById('tile-cursor-readout');

const renderer = new Renderer(canvas);
new PolishController();
let menu: MenuController;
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
const labelContainer = document.getElementById('label-layer');
let labelOverlay: LabelOverlay | null = null;
let labelViewKey = '';

// Rebuild the world for a menu-started or menu-loaded game. The startup and legacy Load
// paths keep their own direct calls; this helper uses a parameter so the rebuild count
// stays one per path.
function rebuildWorldForState(target: Simulation): void {
  renderer.rebuildWorld(target);
}

function applyGraphicsSettings(graphics: GraphicsPreferences): void {
  renderer.webgl.setPixelRatio(resolveGraphicsPixelRatio(graphics.quality, window.devicePixelRatio || 1));
  renderer.resize();
}

function applyCameraSettings(camera: CameraPreferences): void {
  cameraSettings = { ...camera };
  applyCameraFieldOfView(renderer.rig.camera, camera.fieldOfView);
}

function applyLabelSettings(labels: LabelPreferences): void {
  if (!labelContainer) return;
  const key = `${labels.visible ? '1' : '0'}:${labels.showDistant ? '1' : '0'}`;
  if (!labelOverlay || key !== labelViewKey) {
    labelOverlay?.dispose();
    labelOverlay = createLabelOverlay(labelContainer, {
      visible: labels.visible,
      maxDistance: labelMaxDistance(labels.showDistant),
    });
    labelViewKey = key;
  } else {
    labelOverlay.setVisible(labels.visible);
  }
}

let cameraSettings: CameraPreferences = { ...DEFAULT_GAME_SETTINGS.camera };
const keys = new Set<string>();
const keybinds = new KeybindManager();
let settingsController: SettingsController | null = null;
let saveUi: SaveUiController | null = null;
let onboarding: OnboardingGuide | null = null;
let tutorialPanel: TutorialPanel | null = null;

function handleLoad(): void {
  const res = loadGame();
  if (!res.ok) {
    hud.toast(res.error, 'error');
    return;
  }
  sim.loadState(res.state);
  resetInteraction();
  resetTileCursor();
  resetBuildToolsForWorld();
  clearActiveDealer();
  refreshHudPanelsAfterLoad();
  renderer.rebuildWorld(sim);
  const spot = findLandNearCenter(sim.state.heights, sim.size);
  renderer.rig.setTarget(tileCenterX(spot.x, sim.size), tileCenterZ(spot.y, sim.size));
  renderer.setHover(null, 'neutral', sim);
  renderer.setSelectedVehicle(null);
  renderer.setPlacementGhost(null, null, orientation, sim);
  renderer.setBuildPreview([], true, sim);
  hud.hideCursorInfo();
  hud.setTool('view');
  hud.setRoadMode('build');
  hud.setRoadPanel(false);
  syncRootStateClasses();
  syncBuildToolUi();
  const fleetCount = wiring.fleet.vehicles.length;
  hud.toast(`Game loaded. Fleet: ${fleetCount} vehicle${fleetCount === 1 ? '' : 's'}.`, 'info');
  updateHoverVisual();
  saveUi?.resetAutosaveClock();
  saveUi?.refresh();
  tutorialPanel?.reset();
  tutorialPanel?.update(sim.state);
  syncRootStateClasses();
  applyPolishToDocument(document);
  menu.setInGame(true);
  menu.close();
}

const hud = new Hud({
  onTool: (next) => errorBoundary.run('hud.onTool', () => setTool(next)),
  onSpeed: (next) => errorBoundary.run('hud.onSpeed', () => setSpeed(next)),
  onSave: () =>
    errorBoundary.run('hud.onSave', () => {
      const res = saveGame(sim.state);
      if (!res.ok) {
        hud.toast(res.error, 'error');
        return;
      }
      hud.setLoadAvailable(true);
      const fleetCount = wiring.fleet.vehicles.length;
      hud.toast(
        `Game saved in this browser. Fleet: ${fleetCount} vehicle${fleetCount === 1 ? '' : 's'}.`,
        'info',
      );
    }),
  onLoad: () => errorBoundary.run('hud.onLoad', () => handleLoad()),
  onRoadMode: (mode) =>
    errorBoundary.run('hud.onRoadMode', () => {
      setRoadModeFromHud(mode);
    }),
  onOrderAdd: () =>
    errorBoundary.run('hud.onOrderAdd', () => {
      if (!sim.state.truck) return;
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

function resetViewForState(state: GameState, message: string): void {
  sim.loadState(state);
  liveView?.handleWorldReset();
  resetHudPanels();
  resetInteraction();
  resetTileCursor();
  resetBuildToolsForWorld();
  keys.clear();
  rebuildWorldForState(sim);
  const spot = findLandNearCenter(sim.state.heights, sim.size);
  renderer.rig.setTarget(tileCenterX(spot.x, sim.size), tileCenterZ(spot.y, sim.size));
  renderer.setHover(null, 'neutral', sim);
  renderer.setSelectedVehicle(null);
  renderer.setPlacementGhost(null, null, orientation, sim);
  renderer.setBuildPreview([], true, sim);
  hud.hideCursorInfo();
  hud.setTool('view');
  hud.setRoadMode('build');
  hud.setRoadPanel(false);
  syncRootStateClasses();
  syncBuildToolUi();
  setSpeed(1);
  hud.setLoadAvailable(hasSave());
  saveUi?.resetAutosaveClock();
  saveUi?.refresh();
  tutorialPanel?.reset();
  tutorialPanel?.update(sim.state);
  syncRootStateClasses();
  applyPolishToDocument(document);
  menu.setInGame(true);
  menu.close();
  updateHoverVisual();
  if (message) {
    const fleetCount = wiring.fleet.vehicles.length;
    hud.toast(`${message} Fleet: ${fleetCount} vehicle${fleetCount === 1 ? '' : 's'}.`, 'info');
  }
}

menu = new MenuController({
  onNewGame: () => {
    const startNewGame = (): void => {
      resetViewForState(Simulation.newGame().state, 'New game started.');
    };
    if (onboarding) onboarding.beginNewGame(startNewGame);
    else startNewGame();
  },
  onLoadGame: (state) => {
    resetViewForState(state, 'Game loaded.');
  },
  onSaveSlot: () => sim.state,
  onSaved: () => {
    hud.setLoadAvailable(hasSave());
  },
  onResume: () => {
    updateHoverVisual();
  },
  onQuitToMenu: () => {
    saveUi?.close();
    liveView?.handleWorldReset();
    resetHudPanels();
    resetInteraction();
    resetTileCursor();
    clearBuildToolsForQuit();
    keys.clear();
    hud.hideCursorInfo();
    renderer.setHover(null, 'neutral', sim);
    renderer.setSelectedVehicle(null);
    renderer.setPlacementGhost(null, null, orientation, sim);
    renderer.setBuildPreview([], true, sim);
  },
});

// UI-013 saves panel: export, import, manual slots and autosave status. The top bar Saves
// button opens it; loading or importing goes through the same world reset as the menu.
saveUi = new SaveUiController({
  getState: () => sim.state,
  onLoadState: (state, message) => resetViewForState(state, message),
  onSaved: () => {
    hud.setLoadAvailable(hasSave());
  },
  notify: (text, kind) => hud.toast(text, kind ?? 'info'),
});
document.getElementById('btn-saves')?.addEventListener(
  'click',
  errorBoundary.guard('hud.savesButton', () => {
    saveUi?.toggle();
  }),
);

// UI-014: first-run new-player guide from the main menu plus the live Getting started panel.
onboarding = new OnboardingGuide({
  notify: (text, kind) => hud.toast(text, kind ?? 'info'),
});
{
  const tutorialRootEl = document.getElementById('tutorial-root');
  if (tutorialRootEl) {
    tutorialPanel = createTutorialPanel({
      onNotify: (text, kind) => hud.toast(text, kind ?? 'info'),
      // UI-033: skipping hides the panel inside TutorialPanel, so sync the root class here.
      onSkip: () => syncRootStateClasses(),
    });
    tutorialPanel.mount(tutorialRootEl);
    tutorialPanel.update(sim.state);
    syncRootStateClasses();
  }
}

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

settingsController = new SettingsController({
  keybinds,
  callbacks: {
    onApply: (settings: GameSettings, changed: readonly SettingsSection[]) => {
      if (changed.includes('graphics')) applyGraphicsSettings(settings.graphics);
      if (changed.includes('camera')) applyCameraSettings(settings.camera);
      if (changed.includes('labels')) applyLabelSettings(settings.labels);
    },
  },
});

const STEP_MS = 1000 / SETTINGS.ticksPerSecond;
let lastTime = performance.now();
let accumulator = 0;
let lastTutorialUpdate = 0;
let lastFinanceUpdate = 0;
let lastRouteFinanceUpdate = 0;
let lastFleetAlertsUpdate = 0;

function updateTutorialPanel(): void {
  if (!tutorialPanel) return;
  tutorialPanel.update(sim.state);
  syncRootStateClasses();
}

function frame(now: number): void {
  try {
    const dt = Math.min(0.1, Math.max(0, (now - lastTime) / 1000));
    lastTime = now;
    errorBoundary.run('frame.camera', () => {
      if (liveView) liveView.update(dt, keys);
      else renderer.rig.update(dt, keys);
    });

    if (speed > 0 && !menu.isOpen) {
      accumulator += dt * 1000 * speed;
      let steps = 0;
      while (accumulator >= STEP_MS && steps < 40) {
        // FND-057: the sim controller runs one tick inside the live error boundary.
        stepSimTick(actions, errorBoundary);
        accumulator -= STEP_MS;
        steps++;
      }
      if (steps >= 40) accumulator = 0;
    } else {
      accumulator = 0;
    }
    if (speed > 0 && !menu.isOpen) {
      errorBoundary.run('frame.autosave', () => {
        saveUi?.maybeAutosave(sim.state);
      });
    }
    if (tutorialPanel && !menu.isOpen && now - lastTutorialUpdate > 500) {
      lastTutorialUpdate = now;
      errorBoundary.run('frame.tutorial', () => updateTutorialPanel());
    }

    errorBoundary.run('frame.rendererSync', () => {
      renderer.sync(sim);
    });
    errorBoundary.run('frame.render', () => {
      renderer.render();
    });
    errorBoundary.run('frame.labels', () => {
      labelOverlay?.update(sim, renderer.rig.camera, {
        width: window.innerWidth,
        height: window.innerHeight,
      });
    });
    errorBoundary.run('frame.hud', () => {
      hud.update(sim);
    });
    errorBoundary.run('frame.orderEditor', () => {
      orderWiring?.sync();
    });
    errorBoundary.run('frame.finance', () => {
      // UI-037: keep the open finance panel live at two updates per second.
      if (hudShell?.getActivePanel() !== 'finance') return;
      if (now - lastFinanceUpdate < 500) return;
      lastFinanceUpdate = now;
      financePanel?.update({ state: sim.state });
    });
    errorBoundary.run('frame.routeFinance', () => {
      // UI-061: keep the open Routes panel finance and template lists live.
      if (hudShell?.getActivePanel() !== 'routes') return;
      if (now - lastRouteFinanceUpdate < 500) return;
      lastRouteFinanceUpdate = now;
      refreshRouteFinance();
      refreshRouteTemplates();
    });
    errorBoundary.run('frame.rivals', () => {
      // RIV-015: refresh the Rivals panel on day rollover only, never every frame.
      refreshRivalsPanelForFrame();
    });
    errorBoundary.run('frame.fleetAlerts', () => {
      // UI-060: keep the grouped Alerts panel live at two updates per second.
      if (hudShell?.getActivePanel() !== 'alerts' || !fleetAlertsPanel) return;
      if (now - lastFleetAlertsUpdate < 500) return;
      lastFleetAlertsUpdate = now;
      refreshLiveFleetAlerts();
    });
    // ECO-014: keep the open Contracts panel live for delivery progress and deadlines.
    contractsWiring?.refreshFrame(now);
    errorBoundary.run('frame.selection', () => {
      selection?.refreshIfChanged();
    });
  } catch (error) {
    errorBoundary.report('frame.loop', error);
  } finally {
    requestAnimationFrame(frame);
  }
}

installTestHooks({
  sim,
  actions,
  getSpeed: () => speed,
  applyLoadedState: (state, message) => resetViewForState(state, message),
  onSaved: () => hud.setLoadAvailable(hasSave()),
});

requestAnimationFrame(frame);
