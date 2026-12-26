import { Vector3 } from 'three';
import type { ErrorBoundary } from '../errorBoundary';
import { tileCenterX, tileCenterZ } from '../../render/coords';
import type { LiveViewController } from '../../render/liveView';
import type { Renderer } from '../../render/renderer';
import type { SimActions } from '../../sim/core/actions';
import { buildFleetAlerts, type AlertFix, type FleetAlertGroup } from '../../sim/fleet/alerts';
import { getLiveTruckView } from '../../sim/fleet/state';
import type { Depot } from '../../sim/fleet/types';
import { buildLiveRivalsView } from '../../sim/rivals/leaderboard';
import { buildRouteManagerView, type RouteManagerSource } from '../../sim/routes/manager';
import type { Simulation } from '../../sim/simulation';
import type { GameState, TileCoord } from '../../sim/types';
import {
  createLiveDealerPanelForDepot,
  formatMoney,
  type Hud,
  type LiveDealerPanelBundle,
} from '../../ui/hud';
import { BuyVehicleController, type BuyVehicleCallbacks } from '../../ui/panels/buyVehicle';
import {
  wireContractsPanel,
  type ContractsPanelWiring,
} from '../../ui/panels/contractsPanel';
import { createFinancePanel, type FinancePanel } from '../../ui/panels/financePanel';
import { createFleetAlertsPanel, type FleetAlertsPanel } from '../../ui/panels/fleetAlerts';
import { FleetWiringController } from '../../ui/panels/fleetWiring';
import { HUD_PANEL_IDS, HudShell, type HudPanelId } from '../../ui/panels/hudShell';
import {
  createMapModesPanel,
  mapModeForOverlay,
} from '../../ui/panels/mapModes';
import { createMinimapController } from '../../ui/panels/minimap';
import { OrderWiringController } from '../../ui/panels/orderWiring';
import { createRouteFinancePanel, type RouteFinancePanel } from '../../ui/panels/routeFinance';
import {
  createRouteTemplatesPanel,
  createRouteTemplatesWiring,
  type RouteTemplatesPanel,
} from '../../ui/panels/routeTemplates';
import { RivalsPanel } from '../../ui/panels/rivals';
import { SelectionController } from '../../ui/panels/selection';

// FND-058 HUD and panel wiring for the app entry point.
//
// Builds the shared HudShell, the live fleet/route/alert/buy/order/finance/rivals panels and
// the selection info panels from the startup deps main passes in. The live bindings exported
// here are updated in place so the remaining main input, tools, menu and frame glue can read
// the same controllers without keeping panel construction in main.ts.

export interface HudPanelsOptions {
  sim: Simulation;
  actions: SimActions;
  renderer: Renderer;
  canvas: HTMLCanvasElement;
  hud: Hud;
  errorBoundary: ErrorBoundary;
  getLiveView: () => LiveViewController | null;
  isBlocked: () => boolean;
  onBuyModelSelected: NonNullable<BuyVehicleCallbacks['onSelect']>;
}

let sim: Simulation;
let actions: SimActions;
let renderer: Renderer;
let canvas: HTMLCanvasElement;
let hud: Hud;
let errorBoundary: ErrorBoundary;
let getLiveView: () => LiveViewController | null = () => null;
let isBlocked: () => boolean = () => false;
let onBuyModelSelected: NonNullable<BuyVehicleCallbacks['onSelect']> = () => {};

export let hudShell: HudShell | null = null;
export let buyVehicle: BuyVehicleController | null = null;
export let fleetWiring: FleetWiringController | null = null;
export let fleetAlertsPanel: FleetAlertsPanel | null = null;
export let financePanel: FinancePanel | null = null;
export let orderWiring: OrderWiringController | null = null;
export let contractsWiring: ContractsPanelWiring | null = null;
export let selection: SelectionController | null = null;

let rivalsPanel: RivalsPanel | null = null;
let lastRivalsDay: number | null = null;
let routeFinancePanel: RouteFinancePanel | null = null;
let routeTemplatesPanel: RouteTemplatesPanel | null = null;
let activeDealer: (LiveDealerPanelBundle & { readonly depotId: number }) | null = null;
let overviewMap: OverviewMapHandle | null = null;

const pickPoint = new Vector3();

// UI-026 vehicle picking: project live fleet vehicle meshes to the screen and take the nearest
// one to the click point. The legacy single truck mirror has no fleet mesh, so its tile centre
// stands in for it.
function pickVehicleAt(clientX: number, clientY: number): number | null {
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  const vehicles = sim.state.vehicles;
  if (!Array.isArray(vehicles) || vehicles.length === 0) return null;
  const camera = renderer.rig.camera;
  const fleetRenderer = renderer.getFleetVehicleRenderer();
  const size = sim.size;
  let bestId: number | null = null;
  let bestDistance = Infinity;
  for (const vehicle of vehicles) {
    const object = fleetRenderer.getVehicleObject(vehicle.id);
    if (object) object.getWorldPosition(pickPoint);
    else {
      if (!getLiveTruckView(sim.state) || !vehicle.tile) continue;
      pickPoint.set(tileCenterX(vehicle.tile.x, size), 0.6, tileCenterZ(vehicle.tile.y, size));
    }
    pickPoint.project(camera);
    if (pickPoint.z < -1 || pickPoint.z > 1) continue;
    const screenX = rect.left + ((pickPoint.x + 1) / 2) * rect.width;
    const screenY = rect.top + ((1 - pickPoint.y) / 2) * rect.height;
    const dx = screenX - clientX;
    const dy = screenY - clientY;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance > 32) continue;
    if (distance < bestDistance) {
      bestDistance = distance;
      bestId = vehicle.id;
    }
  }
  return bestId;
}

export function openDealerPanel(depot: Depot): boolean {
  const bundle = createLiveDealerPanelForDepot(sim.state, depot);
  if (!bundle) return false;
  activeDealer = { ...bundle, depotId: depot.id };
  buyVehicle?.clearSelection();
  const opened = hudShell?.open('buy') ?? false;
  if (opened) {
    hud.toast(`${bundle.title} opened. Choose a vehicle and buy it.`, 'info');
  }
  return opened;
}

export function clearActiveDealer(): void {
  activeDealer = null;
}

export function activeDealerTitle(): string | null {
  return activeDealer ? activeDealer.title.toLowerCase() : null;
}

// Reset the live HUD controllers on a new game, load or quit to menu.
export function resetHudPanels(): void {
  buyVehicle?.clearSelection();
  fleetWiring?.reset();
  orderWiring?.reset();
  selection?.reset();
  hudShell?.close();
  activeDealer = null;
}

// Re-open the active panel and refresh panel state after a load replaces the simulation state.
export function refreshHudPanelsAfterLoad(): void {
  if (hudShell?.getActivePanel() === 'buy') hudShell.open('buy');
  if (hudShell?.getActivePanel() === 'finance') hudShell.open('finance');
  if (hudShell?.getActivePanel() === 'rivals') hudShell.open('rivals');
  contractsWiring?.refreshAfterLoad();
}

function shellParagraph(body: HTMLElement, className: string, text: string): HTMLElement {
  const p = document.createElement('p');
  p.className = className;
  p.textContent = text;
  body.append(p);
  return p;
}

function shellList(body: HTMLElement, items: readonly string[]): void {
  const list = document.createElement('ul');
  list.className = 'hud-shell-list';
  for (const item of items) {
    const li = document.createElement('li');
    li.textContent = item;
    list.append(li);
  }
  body.append(list);
}

// UI-019 default panel content for the shared HUD host. Live fleet, route, buy and alert
// wiring replaces these summaries in UI-020, UI-021 and UI-022.
function renderShellPanel(body: HTMLElement, panelId: HudPanelId): void {
  const vehicles = sim.fleet.vehicles;
  const routes = sim.state.routes ?? [];
  const vehicleCount = vehicles.length;
  const routeCount = routes.length;
  if (panelId === 'fleet') {
    shellParagraph(
      body,
      'hud-shell-summary',
      `Fleet: ${vehicleCount} vehicle${vehicleCount === 1 ? '' : 's'} across trucks, trains, planes and boats.`,
    );
    if (vehicles.length === 0) {
      shellParagraph(body, 'hud-shell-hint', 'No vehicles yet. Use Buy vehicles (V) to add one.');
      return;
    }
    shellList(
      body,
      vehicles.map((vehicle) => {
        const v = vehicle as unknown as { name?: string; status?: string; alert?: string | null };
        const alert = v.alert ? ` · ${v.alert}` : '';
        return `${v.name ?? 'Vehicle'} · ${v.status ?? 'idle'}${alert}`;
      }),
    );
    return;
  }
  if (panelId === 'routes') {
    shellParagraph(
      body,
      'hud-shell-summary',
      `Routes: ${routeCount} · vehicles: ${vehicleCount}.`,
    );
    if (routes.length === 0) {
      shellParagraph(body, 'hud-shell-hint', 'No routes yet. Buy a vehicle, then add stops to its route.');
      return;
    }
    shellList(
      body,
      routes.map((route) => {
        const r = route as unknown as { name?: string; transport?: string };
        return `${r.name ?? 'Route'}${r.transport ? ` · ${r.transport}` : ''}`;
      }),
    );
    return;
  }
  if (panelId === 'buy') {
    shellParagraph(
      body,
      'hud-shell-summary',
      'Buy vehicles: trucks, trains, planes and boats.',
    );
    shellParagraph(
      body,
      'hud-shell-hint',
      'Pick the buy tool (6), then click a road, track, hangar or dock to add a vehicle.',
    );
    return;
  }
  if (panelId === 'alerts') {
    const withAlerts = vehicles.filter((vehicle) => !!vehicle.alert);
    if (withAlerts.length === 0) {
      shellParagraph(body, 'hud-shell-summary', 'No alerts right now.');
      return;
    }
    shellList(
      body,
      withAlerts.map((vehicle) => {
        const v = vehicle as unknown as { name?: string; alert?: string | null };
        return `${v.name ?? 'Vehicle'}: ${v.alert}`;
      }),
    );
    return;
  }
  shellParagraph(
    body,
    'hud-shell-summary',
    `Tycoon 3D — trucks, trains, planes and boats. Day ${Math.floor(sim.state.day)} · ${formatMoney(sim.state.money)} · ${vehicleCount} vehicle${vehicleCount === 1 ? '' : 's'} · ${routeCount} route${routeCount === 1 ? '' : 's'}.`,
  );
  shellParagraph(
    body,
    'hud-shell-hint',
    'Use the toolbar or hotkeys F fleet, L routes, V buy vehicles, N alerts, O overview, G finance. U cycles overlays, C toggles top-down, H follows the selected vehicle. Esc closes this panel.',
  );
}

function registerShellPanels(shell: HudShell): void {
  for (const panelId of HUD_PANEL_IDS) {
    shell.registerPanel(panelId, (body) => {
      renderShellPanel(body, panelId);
    });
  }
}

// UI-060: grouped fleet alerts view and recovery actions for the live Alerts panel.
function buildLiveFleetAlertsReport() {
  const input = fleetWiring?.alertInput();
  const source = input?.fleet ?? { vehicles: sim.state.vehicles, routes: sim.state.routes ?? [] };
  return buildFleetAlerts(source);
}

export function refreshLiveFleetAlerts(): void {
  if (!fleetAlertsPanel) return;
  fleetAlertsPanel.update(buildLiveFleetAlertsReport());
}

function focusLiveAlertGroup(groupId: string): void {
  const group = fleetAlertsPanel?.getView()?.groups.find((entry) => entry.id === groupId);
  const vehicleId = group?.vehicleIds[0];
  if (vehicleId === undefined) return;
  const outcome = fleetWiring?.focusVehicle(vehicleId);
  if (outcome && outcome.ok === false) {
    hud.toast(outcome.error ?? 'Cannot focus the vehicle.', 'error');
  }
}

function handleLiveAlertFix(fix: AlertFix, group: FleetAlertGroup): void {
  const vehicleId = group.vehicleIds[0];
  if (fix.action === 'change_order_rule' && vehicleId !== undefined && group.routeId !== null) {
    const outcome = fleetWiring?.openOrders(vehicleId, group.routeId);
    if (outcome && outcome.ok === false) hud.toast(outcome.error ?? 'Cannot open orders.', 'error');
    return;
  }
  if (fix.action === 'assign_route' || fix.action === 'change_order_rule') {
    if (vehicleId !== undefined) fleetWiring?.focusVehicle(vehicleId);
    hud.toast(`${fix.label}: open the Fleet or Routes panel for ${group.title}.`, 'info');
    return;
  }
  if (fix.action === 'send_to_depot' || fix.action === 'sell' || fix.action === 'add_wagon') {
    if (vehicleId !== undefined) fleetWiring?.focusVehicle(vehicleId);
    hud.toast(`${fix.label}: use the Fleet panel.`, 'info');
    return;
  }
  hud.toast(`${fix.label} needs a manual step.`, 'info');
}

// UI-061: route finance and route template wiring for the live Routes panel.
function routeFinanceSource(): RouteManagerSource {
  if (fleetWiring) return fleetWiring.routeSource();
  return {
    day: sim.state.day,
    tickInDay: sim.state.tickInDay,
    vehicles: sim.state.vehicles,
    routes: sim.state.routes,
    groups: sim.state.groups,
    ledger: sim.state.ledger,
  };
}

export function refreshRouteFinance(): void {
  if (!routeFinancePanel) return;
  try {
    routeFinancePanel.update(buildRouteManagerView(routeFinanceSource()));
  } catch {
    // The live state can be mid-reset; the next frame refresh tries again.
  }
}

export function refreshRouteTemplates(): void {
  if (!routeTemplatesPanel) return;
  routeTemplatesPanel.update(orderWiring?.getTemplates() ?? []);
}

function selectedRouteIdForTemplates(): number | null {
  const fromPanel = fleetWiring?.routePanel.getSelectedRouteId() ?? null;
  if (fromPanel !== null) return fromPanel;
  const fromFinance = routeFinancePanel?.getSelectedRouteId() ?? null;
  if (fromFinance !== null) return fromFinance;
  return orderWiring?.getCurrentRouteId() ?? null;
}

function buildRivalsUpdateFor(state: GameState) {
  const view = buildLiveRivalsView(state);
  return { leaderboards: view.leaderboards, marketShare: view.marketShare, day: view.day };
}

// RIV-015: refresh the open Rivals panel on day rollover only, never every frame.
export function refreshRivalsPanelForFrame(): void {
  if (hudShell?.getActivePanel() !== 'rivals' || !rivalsPanel) return;
  const day = Math.floor(sim.state.day);
  if (day === lastRivalsDay) return;
  lastRivalsDay = day;
  rivalsPanel.update(buildRivalsUpdateFor(sim.state));
}

// UI-082: live Overview wiring for the UI-063 minimap and map mode row. Clicking the minimap
// stops follow and pans the camera to the clicked tile. The mode row drives the live overlay
// and follows overlay changes made elsewhere (the U hotkey and the live view overlay buttons).
export interface OverviewMapWiring {
  sim: Simulation;
  renderer: Renderer;
  getLiveView: () => LiveViewController | null;
}

export interface OverviewMapHandle {
  refresh(): void;
  unmount(): void;
}

// Mount the live view controls and the UI-063 overview map in their own hosts, so a live view
// re-render (overlay or camera button click) never replaces the minimap or the map mode row.
export function mountOverviewPanel(body: HTMLElement, wiring: OverviewMapWiring): OverviewMapHandle {
  const doc = body.ownerDocument ?? document;
  const liveViewHost = doc.createElement('div');
  liveViewHost.className = 'live-view-host';
  const overviewHost = doc.createElement('div');
  overviewHost.className = 'overview-map-host';
  body.append(liveViewHost, overviewHost);
  const liveView = wiring.getLiveView();
  liveView?.mountPanel(liveViewHost);
  return mountOverviewMap(overviewHost, wiring);
}

export function mountOverviewMap(root: HTMLElement, wiring: OverviewMapWiring): OverviewMapHandle {
  const liveSim = wiring.sim;
  const liveRenderer = wiring.renderer;
  const readLiveView = wiring.getLiveView;
  const panCamera = (tile: TileCoord): void => {
    const size = liveSim.state.mapSize;
    readLiveView()?.stopFollow();
    liveRenderer.rig.setTarget(tileCenterX(tile.x, size), tileCenterZ(tile.y, size));
  };
  const minimap = createMinimapController({ canvasSize: 160, onPan: panCamera });
  const modes = createMapModesPanel({
    mode: mapModeForOverlay(readLiveView()?.mode ?? 'none'),
    setOverlayMode: (overlay) => {
      readLiveView()?.setOverlayMode(overlay);
    },
  });
  minimap.mount(root);
  modes.mount(root);
  const refresh = (): void => {
    const liveView = readLiveView();
    if (liveView && mapModeForOverlay(liveView.mode) !== modes.getMode()) {
      modes.syncFromOverlay(liveView.mode);
    }
    minimap.update({ sim: liveSim });
    modes.update(liveSim);
  };
  const unmount = (): void => {
    minimap.unmount();
    modes.unmount();
  };
  refresh();
  return { refresh, unmount };
}

export function refreshOverviewPanel(): void {
  overviewMap?.refresh();
}

export function wireHudPanels(options: HudPanelsOptions): void {
  sim = options.sim;
  actions = options.actions;
  renderer = options.renderer;
  canvas = options.canvas;
  hud = options.hud;
  errorBoundary = options.errorBoundary;
  getLiveView = options.getLiveView;
  isBlocked = options.isBlocked;
  onBuyModelSelected = options.onBuyModelSelected;
  lastRivalsDay = null;
  activeDealer = null;
  overviewMap = null;

  buyVehicle = new BuyVehicleController({
    onSelect: (selection) => onBuyModelSelected(selection),
  });

  fleetWiring = new FleetWiringController({
    sim,
    notify: (text, kind) => hud.toast(text, kind ?? 'info'),
    focusVehicle: (vehicle) => {
      const liveView = getLiveView();
      liveView?.stopFollow();
      // UI-032: a fleet panel focus shows the selection marker on that vehicle.
      renderer.setSelectedVehicle(vehicle.id);
      renderer.rig.setTarget(
        tileCenterX(vehicle.tile.x, sim.size),
        tileCenterZ(vehicle.tile.y, sim.size),
      );
    },
    followVehicle: (vehicleId) => {
      const liveView = getLiveView();
      if (!liveView) return { ok: false, error: 'Camera follow is not ready.' };
      if (liveView.following && liveView.followVehicleId === vehicleId) liveView.stopFollow();
      else liveView.selectVehicle(vehicleId);
      return { ok: true };
    },
    openOrders: (_vehicleId, routeId) => {
      fleetWiring?.selectRoute(routeId);
      hudShell?.open('routes');
    },
    openRoutes: () => {
      hudShell?.open('routes');
    },
    openBuy: () => {
      hudShell?.open('buy');
    },
  });

  // UI-022: the full order editor opens for the selected live vehicle or route. Its root lives
  // inside the HUD panel host, next to the panel body, so panel re-renders keep it in place.
  orderWiring = new OrderWiringController({
    sim,
    notify: (text, kind) => hud.toast(text, kind ?? 'info'),
    getSelectedVehicleId: () => fleetWiring?.fleetPanel.getSelectedId() ?? null,
    getSelectedRouteId: () => fleetWiring?.routePanel.getSelectedRouteId() ?? null,
    onEdited: () => {
      fleetWiring?.refreshFleet();
      fleetWiring?.refreshRoutes();
    },
  });
  {
    const hudHostEl = document.getElementById('hud-host');
    if (hudHostEl) {
      const orderEditorRootEl = document.createElement('div');
      orderEditorRootEl.id = 'order-editor-root';
      orderEditorRootEl.className = 'order-wiring-host hidden';
      hudHostEl.append(orderEditorRootEl);
      orderWiring.attach(orderEditorRootEl);
    }
  }

  // UI-026: click selection opens the town, industry or vehicle info panel in the live HUD.
  // TWN-015: the town panel's Plant trees and Fund buildings buttons use the action seam.
  selection = new SelectionController({
    sim,
    pickVehicle: (_tile, clientX, clientY) => pickVehicleAt(clientX, clientY),
    onVehicleSelected: (vehicleId) => renderer.setSelectedVehicle(vehicleId),
    townPanelActions: {
      onPlantTrees: (townId) => {
        const townName = sim.state.towns.find((town) => town.id === townId)?.name ?? `Town ${townId}`;
        const result = actions.plantTrees(townId);
        if (result.ok) hud.toast(`Trees planted in ${townName}.`, 'info');
        else hud.toast(result.error ?? 'Cannot plant trees.', 'error');
        selection?.refresh();
        return result;
      },
      onFundBuildings: (townId) => {
        const townName = sim.state.towns.find((town) => town.id === townId)?.name ?? `Town ${townId}`;
        const result = actions.fundTownBuildings(townId);
        if (result.ok) hud.toast(`Buildings funded in ${townName}.`, 'info');
        else hud.toast(result.error ?? 'Cannot fund buildings.', 'error');
        selection?.refresh();
        return result;
      },
    },
  });
  {
    const uiRoot = document.getElementById('ui');
    if (uiRoot) {
      const selectionRoot = document.createElement('section');
      selectionRoot.id = 'selection-info-root';
      selectionRoot.className = 'panel selection-info hidden';
      uiRoot.append(selectionRoot);
      selection.attach(selectionRoot);
    }
  }

  hudShell = new HudShell({
    isBlocked: () => isBlocked(),
    onOpen: errorBoundary.guard('hud.shellOpen', (panelId: HudPanelId) => {
      orderWiring?.setActivePanel(panelId);
    }),
    onClose: errorBoundary.guard('hud.shellClose', (panelId: HudPanelId) => {
      orderWiring?.setActivePanel(null);
      if (panelId === 'buy') activeDealer = null;
    }),
  });
  registerShellPanels(hudShell);
  hudShell.registerPanel('buy', (body) => {
    const titleEl = document.getElementById('hud-host-title');
    if (activeDealer) {
      const dealer = activeDealer;
      dealer.panel.mount(body);
      if (titleEl) titleEl.textContent = dealer.title;
      return () => {
        dealer.panel.unmount?.();
      };
    }
    if (buyVehicle) buyVehicle.mountPicker(body, sim.state);
    else renderShellPanel(body, 'buy');
    if (titleEl) titleEl.textContent = 'Buy vehicles';
  });
  hudShell.registerPanel('view', (body) => {
    renderShellPanel(body, 'view');
    // UI-082: the live view controls and the UI-063 overview map live in their own hosts so a
    // live view re-render never replaces the minimap or the map mode row.
    const handle = mountOverviewPanel(body, {
      sim,
      renderer,
      getLiveView: () => getLiveView(),
    });
    overviewMap = handle;
    return () => {
      if (overviewMap === handle) overviewMap = null;
      handle.unmount();
    };
  });
  hudShell.registerPanel('fleet', (body) => {
    fleetWiring?.mountFleet(body);
  });
  hudShell.registerPanel('routes', (body) => {
    fleetWiring?.mountRoutes(body);
    routeFinancePanel?.unmount();
    routeTemplatesPanel?.unmount();
    const financeHost = document.createElement('section');
    financeHost.className = 'route-finance-live';
    const templatesHost = document.createElement('section');
    templatesHost.className = 'route-templates-live';
    body.append(financeHost, templatesHost);
    const financeLive = createRouteFinancePanel({
      onSelectRoute: (routeId) => {
        fleetWiring?.selectRoute(routeId);
        refreshRouteFinance();
      },
    });
    const templatesLive = createRouteTemplatesPanel(
      createRouteTemplatesWiring({
        source: () => orderWiring,
        selectedRouteId: selectedRouteIdForTemplates,
        selectedGroupId: () => fleetWiring?.routePanel.getSelectedGroupId() ?? null,
        askTemplateName: (currentName) =>
          typeof window !== 'undefined' && typeof window.prompt === 'function'
            ? window.prompt('Route template name', currentName)
            : null,
        notify: (text, kind) => hud.toast(text, kind),
        refresh: () => {
          refreshRouteFinance();
          refreshRouteTemplates();
        },
      }),
    );
    routeFinancePanel = financeLive;
    routeTemplatesPanel = templatesLive;
    financeLive.mount(financeHost);
    templatesLive.mount(templatesHost);
    refreshRouteFinance();
    refreshRouteTemplates();
    return () => {
      financeLive.unmount();
      templatesLive.unmount();
      if (routeFinancePanel === financeLive) routeFinancePanel = null;
      if (routeTemplatesPanel === templatesLive) routeTemplatesPanel = null;
    };
  });
  hudShell.registerPanel('alerts', (body) => {
    const groupedRoot = document.createElement('div');
    groupedRoot.className = 'fleet-alerts-live';
    const legacyRoot = document.createElement('div');
    legacyRoot.className = 'alert-center-live';
    if (!fleetAlertsPanel) {
      fleetAlertsPanel = createFleetAlertsPanel({
        onSelectGroup: (groupId) => {
          focusLiveAlertGroup(groupId);
        },
        onRecoverVehicle: (vehicleId, action) => {
          if (!fleetWiring) {
            hud.toast('Fleet recovery is not ready.', 'error');
            return;
          }
          const outcome = fleetWiring.recoverVehicle(vehicleId, action);
          if (outcome.ok === false) hud.toast(outcome.error ?? 'Recovery failed.', 'error');
          refreshLiveFleetAlerts();
        },
        onRecoverGroup: (vehicleIds, action) => {
          if (!fleetWiring) {
            hud.toast('Fleet recovery is not ready.', 'error');
            return;
          }
          let failure = '';
          for (const vehicleId of vehicleIds) {
            const outcome = fleetWiring.recoverVehicle(vehicleId, action);
            if (outcome.ok === false) failure = outcome.error ?? 'Recovery failed.';
          }
          if (failure) hud.toast(failure, 'error');
          refreshLiveFleetAlerts();
        },
        onFix: (fix, group) => {
          handleLiveAlertFix(fix, group);
        },
      });
    }
    // Keep the existing live alert center working: mount it once through its usual entry point,
    // then move it into its own wrapper below the grouped view so both stay live.
    fleetWiring?.mountAlerts(body);
    if (fleetWiring) {
      fleetWiring.alertPanel.unmount();
      fleetWiring.mountAlerts(legacyRoot);
    }
    body.append(groupedRoot, legacyRoot);
    fleetAlertsPanel.mount(groupedRoot);
    refreshLiveFleetAlerts();
    return () => {
      fleetAlertsPanel?.unmount();
      fleetWiring?.alertPanel.unmount();
    };
  });
  hudShell.registerPanel('finance', (body) => {
    const panel = financePanel ?? createFinancePanel();
    financePanel = panel;
    panel.mount(body);
    panel.update({ state: sim.state });
    return () => {
      panel.unmount();
    };
  });
  hudShell.registerPanel('rivals', (body) => {
    const panel = rivalsPanel ?? new RivalsPanel();
    rivalsPanel = panel;
    lastRivalsDay = Math.floor(sim.state.day);
    panel.update(buildRivalsUpdateFor(sim.state));
    panel.mount(body);
    return () => {
      panel.unmount();
    };
  });
  // ECO-014: wireContractsPanel registers the Contracts panel in the shell, accepts offers on the
  // live state and keeps the open panel fresh. tests/ui/contractsPanel.test.ts covers it in the shell.
  contractsWiring = wireContractsPanel({
    shell: hudShell,
    getState: () => sim.state,
    run: (label, fn) => {
      errorBoundary.run(label, fn);
    },
  });
}
