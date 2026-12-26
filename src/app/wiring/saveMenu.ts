import type { LiveViewController } from '../../render/liveView';
import { tileCenterX, tileCenterZ } from '../../render/coords';
import type { Renderer } from '../../render/renderer';
import { hasSave, loadGame, saveGame } from '../../save';
import { findScenarioDef } from '../../sim/rivals/runtime';
import { startLiveScenario, type LiveScenarioSetup } from '../../sim/scenarios/live';
import { Simulation } from '../../sim/simulation';
import { findLandNearCenter } from '../../sim/terrain';
import type { GameState } from '../../sim/types';
import type { Hud } from '../../ui/hud';
import type { NewGamePickerOptions } from '../../ui/panels/mapPicker';
import { MenuController } from '../../ui/panels/menu';
import { OnboardingGuide, PolishController, applyPolishToDocument } from '../../ui/panels/polish';
import { SaveUiController } from '../../ui/panels/saveUi';
import { createTutorialPanel, type TutorialPanel } from '../../ui/panels/tutorial';
import type { ErrorBoundary } from '../errorBoundary';
import {
  clearBuildToolsForQuit,
  orientation,
  resetBuildToolsForWorld,
  setSpeed,
  syncBuildToolUi,
  syncRootStateClasses,
} from './buildTools';
import {
  clearActiveDealer,
  refreshHudPanelsAfterLoad,
  resetHudPanels,
} from './hudPanels';
import { resetInteraction, resetTileCursor, updateHoverVisual } from './inputTools';

export interface SaveMenuDeps {
  sim: Simulation;
  renderer: Renderer;
  hud: Hud;
  errorBoundary: ErrorBoundary;
  keys: Set<string>;
  getLiveView: () => LiveViewController | null;
  getFleetCount: () => number;
}

let deps!: SaveMenuDeps;

export let menu: MenuController;
export let saveUi: SaveUiController | null = null;
export let onboarding: OnboardingGuide | null = null;
export let tutorialPanel: TutorialPanel | null = null;

// UI-086: goals line for the menu and HUD from the scenario run stored on the game state.
export function scenarioGoalsText(state: GameState): string | null {
  const run = state.scenarioRun;
  if (!run) return null;
  const def = findScenarioDef(run.scenarioId);
  const names = new Map<string, string>();
  for (const goal of def?.goals ?? []) names.set(goal.id, goal.name);
  const goals = run.goals.map((goal) => `${names.get(goal.id) ?? goal.id} (target ${goal.target})`);
  const scenarioName = def?.name ?? run.scenarioId;
  if (goals.length === 0) return `Scenario: ${scenarioName}. No goals.`;
  return `Scenario: ${scenarioName}. Goals: ${goals.join('; ')}.`;
}

// UI-086: build the live new game through UI-071 startLiveScenario from the UI-072 choices.
export function createLiveNewGameStart(options: NewGamePickerOptions): {
  readonly state: GameState;
  readonly message: string;
} {
  const setup: LiveScenarioSetup = startLiveScenario({
    scenarioId: options.scenarioId,
    difficulty: options.difficulty,
    mapSize: options.mapSize,
    seed: options.seed,
  });
  const goals = scenarioGoalsText(setup.state);
  const message = goals ? `New game started. ${goals}` : 'New game started.';
  return { state: setup.state, message };
}

export function saveGameFromHud(): void {
  const { sim, hud, getFleetCount } = deps;
  const res = saveGame(sim.state);
  if (!res.ok) {
    hud.toast(res.error, 'error');
    return;
  }
  hud.setLoadAvailable(true);
  const fleetCount = getFleetCount();
  hud.toast(
    `Game saved in this browser. Fleet: ${fleetCount} vehicle${fleetCount === 1 ? '' : 's'}.`,
    'info',
  );
}

export function handleLoad(): void {
  const { sim, renderer, hud } = deps;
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
  const fleetCount = deps.getFleetCount();
  hud.toast(`Game loaded. Fleet: ${fleetCount} vehicle${fleetCount === 1 ? '' : 's'}.`, 'info');
  updateHoverVisual();
  saveUi?.resetAutosaveClock();
  saveUi?.refresh();
  tutorialPanel?.reset();
  tutorialPanel?.update(sim.state);
  syncRootStateClasses();
  applyPolishToDocument(document);
  menu.setInGame(true);
  menu.setScenarioGoals(scenarioGoalsText(sim.state));
  menu.close();
}

function rebuildWorldForState(target: Simulation): void {
  deps.renderer.rebuildWorld(target);
}

export function resetViewForState(state: GameState, message: string): void {
  const { sim, renderer, hud, keys, getLiveView } = deps;
  sim.loadState(state);
  const liveView = getLiveView();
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
  menu.setScenarioGoals(scenarioGoalsText(state));
  menu.close();
  updateHoverVisual();
  if (message) {
    const fleetCount = deps.getFleetCount();
    hud.toast(`${message} Fleet: ${fleetCount} vehicle${fleetCount === 1 ? '' : 's'}.`, 'info');
  }
}

export function wireSaveMenu(next: SaveMenuDeps): void {
  deps = next;
  const { sim, renderer, hud, errorBoundary, keys, getLiveView } = deps;
  new PolishController();
  menu = new MenuController({
    onNewGame: (options) => {
      const startNewGame = (): void => {
        const start = createLiveNewGameStart(options);
        resetViewForState(start.state, start.message);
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
      const liveView = getLiveView();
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
}
