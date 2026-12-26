import { SETTINGS } from '../../data/settings';
import type { LiveViewController } from '../../render/liveView';
import { Renderer } from '../../render/renderer';
import type { SimActions } from '../../sim/core/actions';
import type { Simulation } from '../../sim/simulation';
import type { Hud } from '../../ui/hud';
import type { MenuController } from '../../ui/panels/menu';
import type { SaveUiController } from '../../ui/panels/saveUi';
import type { TutorialPanel } from '../../ui/panels/tutorial';
import type { ErrorBoundary } from '../errorBoundary';
import { speed, syncRootStateClasses } from './buildTools';
import {
  contractsWiring,
  financePanel,
  fleetAlertsPanel,
  hudShell,
  orderWiring,
  refreshLiveFleetAlerts,
  refreshOverviewPanel,
  refreshRivalsPanelForFrame,
  refreshRouteFinance,
  refreshRouteTemplates,
  selection,
} from './hudPanels';
import { labelOverlayForFrame } from './settingsCamera';
import { stepSimTick } from './sim';

export function createRenderer(canvas: HTMLCanvasElement): Renderer {
  const renderer = new Renderer(canvas);
  return renderer;
}

export interface FrameGlueDeps {
  sim: Simulation;
  actions: SimActions;
  renderer: Renderer;
  hud: Hud;
  errorBoundary: ErrorBoundary;
  keys: Set<string>;
  getLiveView: () => LiveViewController | null;
  getMenu: () => MenuController;
  getSaveUi: () => SaveUiController | null;
  getTutorialPanel: () => TutorialPanel | null;
}

let deps!: FrameGlueDeps;

const STEP_MS = 1000 / SETTINGS.ticksPerSecond;
let lastTime = performance.now();
let accumulator = 0;
let lastTutorialUpdate = 0;
let lastFinanceUpdate = 0;
let lastRouteFinanceUpdate = 0;
let lastFleetAlertsUpdate = 0;
let lastOverviewUpdate = 0;

function updateTutorialPanel(): void {
  const tutorialPanel = deps.getTutorialPanel();
  if (!tutorialPanel) return;
  const sim = deps.sim;
  tutorialPanel.update(sim.state);
  syncRootStateClasses();
}

function frame(now: number): void {
  const { sim, actions, renderer, hud, errorBoundary, keys } = deps;
  const liveView = deps.getLiveView();
  const menu = deps.getMenu();
  const saveUi = deps.getSaveUi();
  const tutorialPanel = deps.getTutorialPanel();
  const labelOverlay = labelOverlayForFrame();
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
    errorBoundary.run('frame.overview', () => {
      // UI-082: keep the open Overview minimap and map mode row live at two updates per second.
      if (hudShell?.getActivePanel() !== 'view') return;
      if (now - lastOverviewUpdate < 500) return;
      lastOverviewUpdate = now;
      refreshOverviewPanel();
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

export function startFrameLoop(next: FrameGlueDeps): void {
  deps = next;
  requestAnimationFrame(frame);
}
