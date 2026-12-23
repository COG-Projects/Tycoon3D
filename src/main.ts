import './style.css';
import './ui/panels/polish.css';
import './ui/panels/tutorial.css';
import { createErrorBoundary } from './app/errorBoundary';
import { installTestHooks } from './app/testHooks';
import { cameraListenerSource, registerPositionalCamera, wireAudio } from './app/wiring/audio';
import { wireSim } from './app/wiring/sim';
import { COSTS } from './data/costs';
import { getIndustryType } from './data/industries';
import { getOrientation, nextOrientation, type Orientation } from './data/orientation';
import { SETTINGS } from './data/settings';
import { tileCenterX, tileCenterZ } from './render/coords';
import { createLabelOverlay, type LabelOverlay } from './render/layers/labels';
import { Renderer, type HoverColor } from './render/renderer';
import { LiveViewController } from './render/liveView';
import { hasSave, loadGame, saveGame } from './save';
import { Simulation } from './sim/simulation';
import type { Depot } from './sim/fleet/types';
import { findLandNearCenter } from './sim/terrain';
import type { ActionResult, GameState, TileCoord } from './sim/types';
import { Vector3 } from 'three';
import { wireHudEvents } from './ui/appWiring';
import { formatMoney, Hud, type RoadMode, type Tool } from './ui/hud';
import {
  createLiveDealerPanelForDepot,
  dealerPanelKindForDepot,
  type LiveDealerPanelBundle,
} from './ui/hud';
import { findAnyDepotAtTile } from './ui/panels/buyVehicle';
import { KeybindManager } from './ui/panels/keybinds';
import {
  formatTileCursorReadout,
  moveTileCursorTile,
  tileCursorStep,
  tileTerrainForHeight,
} from './ui/panels/keybinds';
import { MenuController } from './ui/panels/menu';
import { OnboardingGuide, PolishController, applyPolishToDocument } from './ui/panels/polish';
import { createTutorialPanel, type TutorialPanel } from './ui/panels/tutorial';
import { SaveUiController } from './ui/panels/saveUi';
import { HUD_PANEL_IDS, HudShell, type HudPanelId } from './ui/panels/hudShell';
import { createFinancePanel, type FinancePanel } from './ui/panels/financePanel';
import { RivalsPanel } from './ui/panels/rivals';
import { buildLiveRivalsView } from './sim/rivals/leaderboard';
import { wireContractsPanel, type ContractsPanelWiring } from './ui/panels/contractsPanel';
import { BuyVehicleController } from './ui/panels/buyVehicle';
import { setButtonPressed } from './ui/panels/toolbar';
import { FleetWiringController } from './ui/panels/fleetWiring';
import { createFleetAlertsPanel, type FleetAlertsPanel } from './ui/panels/fleetAlerts';
import { buildFleetAlerts, type AlertFix, type FleetAlertGroup } from './sim/fleet/alerts';
import type { AirportKind } from './sim/air/airports';
import {
  AIRPORT_BUILD_INFO,
  createAirportBuildActions,
  createAirportBuildTool,
  isAirportBuildMode,
  type AirportBuildTool,
} from './ui/tools/airportBuild';
import {
  DOCK_KINDS,
  DOCK_KIND_DEFS,
  createDockBuildActions,
  createDockBuildTool,
  type DockBuildTool,
  type DockKind,
} from './ui/tools/dockBuild';
import {
  RAIL_BUILD_INFO,
  createRailBuildActions,
  createRailBuildTool,
  isRailBuildMode,
  type RailBuildMode,
  type RailBuildTool,
} from './ui/tools/railBuild';
import { OrderWiringController } from './ui/panels/orderWiring';
import { buildRouteManagerView, type RouteManagerSource } from './sim/routes/manager';
import { createRouteFinancePanel, type RouteFinancePanel } from './ui/panels/routeFinance';
import {
  createRouteTemplatesPanel,
  createRouteTemplatesWiring,
  type RouteTemplatesPanel,
} from './ui/panels/routeTemplates';
import { SelectionController } from './ui/panels/selection';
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
const cameraListener = cameraListenerSource(renderer.rig, {
  get view() {
    return liveView?.view ?? 'orbit';
  },
  get following() {
    return liveView?.following ?? false;
  },
});
registerPositionalCamera(cameraListener);
const sim = Simulation.newGame();
wireAudio(sim);
const wiring = wireSim(sim);
const actions = wiring.actions;
// FND-038 live-loop error boundary. It reports each unique failure once and lets the frame
// loop and HUD keep running. The notify callback reads hudForErrors, set right after the HUD
// is constructed, so HUD callbacks can be guarded during construction too.
let hudForErrors: Hud | null = null;
const errorBoundary = createErrorBoundary({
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

let speed = 1;
let lastRunSpeed = 1;
let tool: Tool = 'view';
let roadMode: RoadMode = 'build';
let orientation: Orientation = 0;
let hoverTile: TileCoord | null = null;
let lastPointer: { x: number; y: number } | null = null;
let roadAnchor: TileCoord | null = null;
let roadPressing = false;
let roadPressStart: TileCoord | null = null;
let roadDragging = false;
let panDrag: { x: number; y: number } | null = null;
let orbitDrag: { x: number; y: number } | null = null;
const keys = new Set<string>();
const keybinds = new KeybindManager();
let settingsController: SettingsController | null = null;
let hudShell: HudShell | null = null;
let buyVehicle: BuyVehicleController | null = null;
let fleetWiring: FleetWiringController | null = null;
let fleetAlertsPanel: FleetAlertsPanel | null = null;
let financePanel: FinancePanel | null = null;
let rivalsPanel: RivalsPanel | null = null;
let lastRivalsDay: number | null = null;
let contractsWiring: ContractsPanelWiring | null = null;
let orderWiring: OrderWiringController | null = null;
let routeFinancePanel: RouteFinancePanel | null = null;
let routeTemplatesPanel: RouteTemplatesPanel | null = null;
let selection: SelectionController | null = null;
let saveUi: SaveUiController | null = null;
let onboarding: OnboardingGuide | null = null;
let tutorialPanel: TutorialPanel | null = null;
let railMode: RailBuildMode = 'track';
let dockKind: DockKind = 'river_dock';
let airportKind: AirportKind = 'airstrip';
let railAnchor: TileCoord | null = null;
let railTool: RailBuildTool | null = null;
let dockTool: DockBuildTool | null = null;
let airportTool: AirportBuildTool | null = null;
let activeDealer: (LiveDealerPanelBundle & { readonly depotId: number }) | null = null;
// UI-030 keyboard tile cursor. It does not use Tab; the arrows move it, Enter/Space apply
// the active tool and the live readout element announces the tile, terrain, tool and result.
let tileCursorActive = false;
let tileCursorTile: TileCoord | null = null;
let tileCursorTextToggle = false;

// UI-033: Firefox 114-120 ignores :has(). Mirror the tutorial panel and Road tool panel
// visibility as classes on <html>; polish.css and style.css use these class selectors
// beside the :has() rules so the help, chains panel and left column collapse the same way.
function syncRootStateClasses(): void {
  const root = document.documentElement;
  const roadPanel = document.getElementById('road-panel');
  const tutorialEl = document.querySelector('.tutorial-panel');
  root.classList.toggle('road-tool-open', !!roadPanel && !roadPanel.classList.contains('hidden'));
  root.classList.toggle('tutorial-visible', !!tutorialEl && !tutorialEl.classList.contains('hidden'));
}

function selectedBuy() {
  return buyVehicle?.getSelection() ?? null;
}

// Selecting a model in the buy panel switches to the buy tool; the next valid map click buys it.
function onBuyModelSelected(selection: NonNullable<ReturnType<typeof selectedBuy>>): void {
  resetRoadLine();
  clearBuildToolTransient();
  tool = 'buytruck';
  hud.setTool(tool);
  hud.setRoadPanel(false);
  syncRootStateClasses();
  syncBuildToolUi();
  if (hudShell?.getActivePanel() === 'buy') hudShell.close();
  const actionText =
    selection.transport === 'truck'
      ? `Click a road tile or matching ${selection.depotLabel} to buy it.`
      : `Click a matching ${selection.depotLabel} to open its dealer panel.`;
  hud.toast(
    `Selected ${selection.displayName} for ${formatMoney(selection.cost)}. ${actionText}`,
    'info',
  );
  updateHoverVisual();
  if (tileCursorActive) announceTileCursor();
}
let cameraSettings: CameraPreferences = { ...DEFAULT_GAME_SETTINGS.camera };

function isSameTile(a: TileCoord | null, b: TileCoord | null): boolean {
  return !!a && !!b && a.x === b.x && a.y === b.y;
}

function setSpeed(next: number): void {
  speed = next;
  if (next > 0) lastRunSpeed = next;
  hud.setSpeed(speed);
}

function togglePause(): void {
  if (speed === 0) setSpeed(lastRunSpeed);
  else {
    lastRunSpeed = speed;
    setSpeed(0);
  }
}

interface RoadPreview {
  tiles: TileCoord[];
  valid: boolean;
  message: string;
}

function roadPreview(): RoadPreview | null {
  if (tool !== 'road' || !roadAnchor || !hoverTile) return null;
  const plan = actions.checkRoadLine(roadAnchor, hoverTile, roadMode);
  if (plan.ok) {
    const n = plan.tiles.length;
    const message =
      roadMode === 'build'
        ? `Build ${n} road tile${n === 1 ? '' : 's'}: ${formatMoney(plan.cost)}. Click the end tile (or release) to build. Esc cancels.`
        : `Remove ${n} road tile${n === 1 ? '' : 's'}. Click the end tile (or release) to remove. Esc cancels.`;
    return { tiles: plan.tiles, valid: true, message };
  }
  const line = sim.roadLineTiles(roadAnchor, hoverTile);
  const tiles = roadMode === 'remove' ? line.filter((c) => sim.hasRoad(c.x, c.y)) : line;
  const n = tiles.length;
  const message =
    roadMode === 'build'
      ? `Cannot build ${n} tile${n === 1 ? '' : 's'}: ${plan.error ?? 'blocked.'}`
      : plan.error ?? 'Nothing to remove.';
  return { tiles, valid: false, message };
}

interface BuildToolPreview {
  tiles: TileCoord[];
  valid: boolean;
  message: string;
}

interface ToolResult {
  readonly ok: boolean;
  readonly message: string;
}

function createBuildToolsForState(): void {
  railTool = createRailBuildTool(createRailBuildActions(sim.state), { mode: railMode, orientation });
  dockTool = createDockBuildTool(createDockBuildActions(sim.state), dockKind);
  airportTool = createAirportBuildTool(createAirportBuildActions(sim.state), { kind: airportKind });
}

function clearBuildToolTransient(): void {
  railAnchor = null;
  railTool?.setTile(null);
  dockTool?.setTile(null);
  airportTool?.setTile(null);
}

// UI-029 ghost previews: the existing build preview overlay shows the footprint, green for a
// valid placement and red for an invalid one. Outside the map, on water or without a hovered
// tile the overlay is cleared so nothing is drawn.
function buildToolPreview(): BuildToolPreview | null {
  if (tool !== 'rail' && tool !== 'dock' && tool !== 'airport') return null;
  if (!hoverTile) return null;
  const { x, y } = hoverTile;
  if (!sim.inBounds(x, y)) return null;
  const size = sim.state.mapSize;
  const height = sim.state.heights[y * size + x];
  if (!(typeof height === 'number' && height > 0)) {
    return { tiles: [], valid: false, message: 'Cannot build on water.' };
  }
  if (tool === 'rail') {
    if (!railTool) return null;
    railTool.setOrientation(orientation);
    if (RAIL_BUILD_INFO[railMode].usesSpan && railAnchor) railTool.setSpan(railAnchor, hoverTile);
    else railTool.setTile(hoverTile);
    const ghost = railTool.getGhost(sim.state);
    const tiles = ghost.footprint.map((tile) => ({ x: tile.x, y: tile.y }));
    return {
      tiles,
      valid: ghost.valid,
      message: ghost.valid
        ? `${ghost.label} ready: ${ghost.costLabel}`
        : ghost.reason ?? 'Cannot build rail here.',
    };
  }
  if (tool === 'dock') {
    if (!dockTool) return null;
    dockTool.setTile(hoverTile);
    const ghost = dockTool.getGhost(sim.state);
    const tiles = ghost.footprint.map((tile) => ({ x: tile.x, y: tile.y }));
    return {
      tiles,
      valid: ghost.valid,
      message: ghost.valid
        ? `${ghost.label} ready: ${ghost.costLabel}`
        : ghost.reason ?? 'Cannot build a dock here.',
    };
  }
  if (!airportTool) return null;
  airportTool.setTile(hoverTile);
  const ghost = airportTool.getGhost(sim.state);
  const tiles = ghost.footprint.map((tile) => ({ x: tile.x, y: tile.y }));
  return {
    tiles,
    valid: ghost.valid,
    message: ghost.valid
      ? `${ghost.label} ready: ${ghost.costLabel}`
      : ghost.reason ?? 'Cannot build an airport here.',
  };
}

function dealerDepotAt(tile: TileCoord): Depot | null {
  const depot = findAnyDepotAtTile(sim.state, tile);
  if (!depot) return null;
  return dealerPanelKindForDepot(depot.kind) ? depot : null;
}

function openDealerPanel(depot: Depot): boolean {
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

function setRailMode(mode: RailBuildMode): void {
  if (mode === railMode) return;
  railMode = mode;
  railAnchor = null;
  railTool?.setMode(mode);
  railTool?.setTile(null);
  syncBuildToolUi();
  updateHoverVisual();
  hud.toast(`${RAIL_BUILD_INFO[mode].label}: ${RAIL_BUILD_INFO[mode].hint}`, 'info');
  if (tileCursorActive) announceTileCursor();
}

function setDockKind(kind: DockKind): void {
  if (kind === dockKind || !(DOCK_KINDS as readonly string[]).includes(kind)) return;
  dockKind = kind;
  dockTool?.setKind(kind);
  dockTool?.setTile(null);
  syncBuildToolUi();
  updateHoverVisual();
  hud.toast(`${DOCK_KIND_DEFS[kind].label} selected.`, 'info');
  if (tileCursorActive) announceTileCursor();
}

function setAirportKind(kind: AirportKind): void {
  if (kind === airportKind || !isAirportBuildMode(kind)) return;
  airportKind = kind;
  airportTool?.setKind(kind);
  airportTool?.setTile(null);
  syncBuildToolUi();
  updateHoverVisual();
  hud.toast(`${AIRPORT_BUILD_INFO[kind].label} selected.`, 'info');
  if (tileCursorActive) announceTileCursor();
}

function commitRail(tile: TileCoord): ToolResult {
  if (!railTool) return { ok: false, message: 'Rail tool is not ready.' };
  railTool.setOrientation(orientation);
  const usesSpan = RAIL_BUILD_INFO[railMode].usesSpan;
  if (usesSpan && !railAnchor) {
    railAnchor = { x: tile.x, y: tile.y };
    railTool.setSpan(railAnchor, tile);
    updateHoverVisual();
    return {
      ok: true,
      message: `Start tile set. Move the tile cursor and press Enter or Space to build the ${RAIL_BUILD_INFO[railMode].label.toLowerCase()}. Escape cancels.`,
    };
  }
  if (usesSpan && railAnchor) railTool.setSpan(railAnchor, tile);
  else railTool.setTile(tile);
  const ghost = railTool.getGhost(sim.state);
  if (!ghost.valid) {
    const message = ghost.reason ?? 'Cannot build rail here.';
    hud.toast(ghost.reason ?? 'Cannot build rail here.', 'error');
    railAnchor = null;
    updateHoverVisual();
    return { ok: false, message };
  }
  const res = railTool.commit(sim.state);
  railAnchor = null;
  updateHoverVisual();
  if (!res.ok) {
    const message = res.error ?? 'Rail build failed.';
    hud.toast(message, 'error');
    return { ok: false, message };
  }
  const message = `Built ${ghost.label} for ${formatMoney(res.cost ?? ghost.cost)}.`;
  hud.toast(message, 'info');
  return { ok: true, message };
}

function commitDock(tile: TileCoord): ToolResult {
  if (!dockTool) return { ok: false, message: 'Dock tool is not ready.' };
  dockTool.setTile(tile);
  const ghost = dockTool.getGhost(sim.state);
  if (!ghost.valid) {
    const message = ghost.reason ?? 'Cannot build a dock here.';
    hud.toast(ghost.reason ?? 'Cannot build a dock here.', 'error');
    updateHoverVisual();
    return { ok: false, message };
  }
  const res = dockTool.commit(sim.state);
  updateHoverVisual();
  if (!res.ok) {
    const message = res.error ?? 'Dock build failed.';
    hud.toast(message, 'error');
    return { ok: false, message };
  }
  const message = `Built ${ghost.label} for ${formatMoney(res.cost ?? ghost.cost)}.`;
  hud.toast(message, 'info');
  return { ok: true, message };
}

function commitAirport(tile: TileCoord): ToolResult {
  if (!airportTool) return { ok: false, message: 'Airport tool is not ready.' };
  airportTool.setTile(tile);
  const ghost = airportTool.getGhost(sim.state);
  if (!ghost.valid) {
    const message = ghost.reason ?? 'Cannot build an airport here.';
    hud.toast(ghost.reason ?? 'Cannot build an airport here.', 'error');
    updateHoverVisual();
    return { ok: false, message };
  }
  const res = airportTool.commit(sim.state);
  updateHoverVisual();
  if (!res.ok) {
    const message = res.error ?? 'Airport build failed.';
    hud.toast(message, 'error');
    return { ok: false, message };
  }
  const message = `Built ${ghost.label} for ${formatMoney(res.cost ?? ghost.cost)}.`;
  hud.toast(message, 'info');
  return { ok: true, message };
}

function bindBuildToolUi(): void {
  for (const btn of document.querySelectorAll<HTMLButtonElement>('#transport-toolbar button[data-tool]')) {
    btn.addEventListener('click', () => {
      btn.blur();
      const next = btn.dataset.tool;
      if (next === 'rail' || next === 'dock' || next === 'airport') setTool(next);
    });
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-rail-mode]')) {
    btn.addEventListener('click', () => {
      btn.blur();
      const mode = btn.dataset.railMode;
      if (isRailBuildMode(mode)) setRailMode(mode);
    });
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-dock-kind]')) {
    btn.addEventListener('click', () => {
      btn.blur();
      const kind = btn.dataset.dockKind;
      if (kind && (DOCK_KINDS as readonly string[]).includes(kind)) setDockKind(kind as DockKind);
    });
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-airport-kind]')) {
    btn.addEventListener('click', () => {
      btn.blur();
      const kind = btn.dataset.airportKind;
      if (isAirportBuildMode(kind)) setAirportKind(kind);
    });
  }
}

function syncBuildToolUi(): void {
  const railPanel = document.getElementById('rail-panel');
  if (railPanel) railPanel.classList.toggle('hidden', tool !== 'rail');
  const dockPanel = document.getElementById('dock-panel');
  if (dockPanel) dockPanel.classList.toggle('hidden', tool !== 'dock');
  const airportPanel = document.getElementById('airport-panel');
  if (airportPanel) airportPanel.classList.toggle('hidden', tool !== 'airport');
  for (const btn of document.querySelectorAll<HTMLButtonElement>('#transport-toolbar button[data-tool]')) {
    const active = btn.dataset.tool === tool;
    btn.classList.toggle('active', active);
    setButtonPressed(btn, active);
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-rail-mode]')) {
    const active = btn.dataset.railMode === railMode;
    btn.classList.toggle('active', active);
    setButtonPressed(btn, active);
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-dock-kind]')) {
    const active = btn.dataset.dockKind === dockKind;
    btn.classList.toggle('active', active);
    setButtonPressed(btn, active);
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-airport-kind]')) {
    const active = btn.dataset.airportKind === airportKind;
    btn.classList.toggle('active', active);
    setButtonPressed(btn, active);
  }
  const railHint = document.getElementById('rail-hint');
  if (railHint) {
    railHint.textContent = `${RAIL_BUILD_INFO[railMode].hint} R rotates a station. Esc cancels.`;
  }
  const dockHint = document.getElementById('dock-hint');
  if (dockHint) {
    const info = DOCK_KIND_DEFS[dockKind];
    dockHint.textContent = `${info.label}: place on the shore next to water. ${info.role === 'depot' ? 'Sells and services ships.' : 'Ships stop here.'}`;
  }
  const airportHint = document.getElementById('airport-hint');
  if (airportHint) {
    airportHint.textContent = `${AIRPORT_BUILD_INFO[airportKind].label}: ${AIRPORT_BUILD_INFO[airportKind].hint}`;
  }
}

function updateCursorInfo(preview: RoadPreview | null = null, buildPreview: BuildToolPreview | null = null): void {
  if (!hoverTile || !lastPointer) {
    hud.hideCursorInfo();
    return;
  }
  const { x, y } = hoverTile;
  let text = '';
  if (buildPreview) {
    text = buildPreview.message;
  } else if (preview) {
    text = preview.message;
  } else if (tool === 'depot' || tool === 'station') {
    const isDepot = tool === 'depot';
    const check = isDepot ? actions.checkDepot(x, y) : actions.checkStation(x, y);
    const o = getOrientation(orientation);
    if (!check.ok) {
      text = `${check.error ?? 'Cannot build here.'} Press R to rotate (facing ${o.label}).`;
    } else {
      const entry = sim.entryTile(hoverTile, orientation);
      const roadHere = sim.hasRoad(entry.x, entry.y);
      let extra: string;
      if (isDepot) {
        extra = roadHere
          ? 'road at entry tile, the depot will work'
          : 'no road at entry tile, the depot will show "not connected"';
      } else {
        const ind = sim.adjacentIndustry(x, y);
        const serves = ind ? `serves ${getIndustryType(ind.typeId).name}` : 'no industry next to it';
        extra = `${serves}; ${roadHere ? 'road at entry tile' : 'no road at entry tile, not connected'}`;
      }
      text = `Place ${isDepot ? 'depot' : 'truck stop'} facing ${o.label} (${extra}). R: rotate.`;
    }
  } else if (tool === 'orders') {
    const st = sim.stationForOrderClick(x, y);
    text = st
      ? `Click to add order: ${sim.stationName(st)}. ${sim.describeTile(st.tile.x, st.tile.y)}`
      : 'Click a truck stop or its road entry tile to add an order.';
  } else if (tool === 'buytruck') {
    const dealerDepot = dealerDepotAt(hoverTile);
    const selection = selectedBuy();
    const matchingSelection =
      !!dealerDepot && !!selection && !!buyVehicle && buyVehicle.checkAtTile(sim.state, hoverTile).ok;
    if (dealerDepot && !matchingSelection) {
      const dealerKind = dealerPanelKindForDepot(dealerDepot.kind);
      const label = dealerKind === 'train' ? 'train depot' : dealerKind === 'ship' ? 'boatyard' : 'hangar';
      text = `Click to open the ${label} and buy vehicles.`;
    } else if (!selection || !buyVehicle) {
      text = 'Choose a vehicle model in the buy panel (press 6 or click Buy).';
    } else {
      const chk = buyVehicle.checkAtTile(sim.state, hoverTile);
      const base = `Buy ${selection.displayName} (${formatMoney(selection.cost)})`;
      text = chk.ok ? `${base}: click to buy here.` : `${base}: ${chk.error ?? 'Cannot buy here.'}`;
    }
  } else {
    text = sim.describeTile(x, y);
  }
  if (text) hud.showCursorInfo(text, lastPointer.x, lastPointer.y);
  else hud.hideCursorInfo();
}

function updateHoverVisual(): void {
  const ghostKind = tool === 'depot' || tool === 'station' ? tool : null;
  renderer.setPlacementGhost(ghostKind, ghostKind ? hoverTile : null, orientation, sim);
  const buildPreview = buildToolPreview();
  const preview = buildPreview ? null : roadPreview();
  renderer.setBuildPreview(
    buildPreview ? buildPreview.tiles : preview ? preview.tiles : [],
    buildPreview ? buildPreview.valid : preview ? preview.valid : true,
    sim,
  );
  if (!hoverTile) {
    renderer.setHover(null, 'neutral', sim);
    hud.hideCursorInfo();
    return;
  }
  let kind: HoverColor = 'neutral';
  const { x, y } = hoverTile;
  if (buildPreview) {
    kind = buildPreview.valid ? 'good' : 'bad';
  } else {
    switch (tool) {
      case 'road':
        if (roadAnchor) kind = preview?.valid ? 'good' : 'bad';
        else kind = (roadMode === 'build' ? actions.checkRoad(x, y).ok : sim.hasRoad(x, y)) ? 'good' : 'bad';
        break;
      case 'bulldoze':
        kind = sim.hasRoad(x, y) || !!sim.depotAt(x, y) || !!sim.stationAt(x, y) ? 'good' : 'bad';
        break;
      case 'depot':
        kind = actions.checkDepot(x, y).ok ? 'good' : 'bad';
        break;
      case 'station':
        kind = actions.checkStation(x, y).ok ? 'good' : 'bad';
        break;
      case 'buytruck': {
        if (dealerDepotAt(hoverTile)) {
          kind = 'good';
        } else {
          const selection = selectedBuy();
          kind = selection && buyVehicle?.checkAtTile(sim.state, hoverTile).ok ? 'good' : 'bad';
        }
        break;
      }
      case 'orders':
        kind = sim.stationForOrderClick(x, y) ? 'good' : 'bad';
        break;
      default:
        break;
    }
  }
  // UI-030: the keyboard tile cursor uses the same hover quad as the pointer. Force a
  // strong highlight for neutral tools so the focused tile is always visible.
  if (tileCursorActive && kind === 'neutral') kind = 'good';
  renderer.setHover(hoverTile, kind, sim);
  updateCursorInfo(preview, buildPreview);
}

function resetRoadLine(): void {
  roadAnchor = null;
  roadPressing = false;
  roadPressStart = null;
  roadDragging = false;
}

function setTool(next: Tool): void {
  if (next === 'buytruck') {
    activeDealer = null;
    if (tool !== 'buytruck') {
      resetRoadLine();
      clearBuildToolTransient();
      tool = 'buytruck';
      hud.setTool(tool);
      hud.setRoadPanel(false);
      syncRootStateClasses();
      syncBuildToolUi();
      updateHoverVisual();
    }
    hudShell?.open('buy');
    if (tileCursorActive) announceTileCursor();
    return;
  }
  if (next === tool) {
    if (tileCursorActive) announceTileCursor();
    return;
  }
  if (tool === 'buytruck') buyVehicle?.clearSelection();
  if (next === 'orders' && !sim.state.truck) {
    hud.toast('Buy a truck first.', 'error');
    if (tileCursorActive) announceTileCursor('Buy a truck first.');
    return;
  }
  resetRoadLine();
  clearBuildToolTransient();
  tool = next;
  hud.setTool(tool);
  hud.setRoadPanel(tool === 'road');
  syncRootStateClasses();
  syncBuildToolUi();
  updateHoverVisual();
  if (next === 'orders') hud.toast('Click a truck stop (or its road entry tile) to add an order.', 'info');
  if (next === 'depot' || next === 'station') {
    hud.toast(`Facing ${getOrientation(orientation).label}. Press R to rotate before you place it.`, 'info');
  }
  if (next === 'rail') hud.toast(`${RAIL_BUILD_INFO[railMode].label}: ${RAIL_BUILD_INFO[railMode].hint}`, 'info');
  if (next === 'dock') {
    const info = DOCK_KIND_DEFS[dockKind];
    hud.toast(`${info.label} selected. ${info.role === 'depot' ? 'Sells and services ships.' : 'Ships stop here.'}`, 'info');
  }
  if (next === 'airport') hud.toast(`${AIRPORT_BUILD_INFO[airportKind].label} selected. ${AIRPORT_BUILD_INFO[airportKind].hint}`, 'info');
  if (tileCursorActive) announceTileCursor();
}

function commitRoadLine(from: TileCoord, to: TileCoord): ToolResult {
  const before = sim.state.money;
  const res = roadMode === 'build' ? actions.buildRoadLine(from, to) : actions.removeRoadLine(from, to);
  if (!res.ok) {
    const message = res.error ?? (roadMode === 'build' ? 'Cannot build the road line.' : 'Nothing to remove.');
    if (res.error) hud.toast(res.error, 'error');
    updateHoverVisual();
    return { ok: false, message };
  }
  let message: string;
  if (roadMode === 'build') {
    const spent = before - sim.state.money;
    const n = Math.round(spent / COSTS.roadPerTile);
    message = `Built ${n} road tile${n === 1 ? '' : 's'} for ${formatMoney(spent)}.`;
  } else {
    message = 'Road removed.';
  }
  hud.toast(message, 'info');
  updateHoverVisual();
  return { ok: true, message };
}

function applyBuildTool(tile: TileCoord): ToolResult {
  let res: ActionResult | null = null;
  if (tool === 'depot') res = actions.buildDepot(tile.x, tile.y, orientation);
  else if (tool === 'station') res = actions.buildStation(tile.x, tile.y, orientation);
  else if (tool === 'bulldoze') res = actions.bulldoze(tile.x, tile.y);
  if (res && !res.ok) {
    const message = res.error ?? 'Cannot build here.';
    if (res.error) hud.toast(res.error, 'error');
    updateHoverVisual();
    return { ok: false, message };
  }
  if (!res) {
    updateHoverVisual();
    return { ok: false, message: 'No map action for this tool.' };
  }
  const message =
    tool === 'depot' ? 'Depot built.' : tool === 'station' ? 'Truck stop built.' : 'Tile bulldozed.';
  updateHoverVisual();
  return { ok: true, message };
}

function doBuyTruck(tile: TileCoord): ToolResult {
  const selection = selectedBuy();
  const depot = dealerDepotAt(tile);
  if (depot) {
    // A picked model that matches this depot keeps the direct picker purchase flow. Clicking
    // the matching depot without a matching picker choice opens its dedicated dealer panel.
    const matchingSelection =
      !!selection && !!buyVehicle && buyVehicle.checkAtTile(sim.state, tile).ok;
    if (!matchingSelection && openDealerPanel(depot)) {
      updateHoverVisual();
      const title = activeDealer ? activeDealer.title.toLowerCase() : 'dealer';
      return { ok: true, message: `Opened the ${title} panel.` };
    }
  }
  if (!selection || !buyVehicle) {
    hudShell?.open('buy');
    updateHoverVisual();
    return { ok: true, message: 'Opened the Buy vehicles panel. Choose a vehicle model first.' };
  }
  // Plain road tiles keep the legacy single-truck check; depots use the fleet rules.
  const legacyCheck =
    buyVehicle.checkAtTile(sim.state, tile).onRoad === true
      ? actions.checkBuyTruck(tile.x, tile.y, selection.typeId)
      : null;
  if (legacyCheck && !legacyCheck.ok) {
    const message = legacyCheck.error ?? 'Cannot buy a truck here.';
    hud.toast(legacyCheck.error ?? 'Cannot buy a truck here.', 'error');
    updateHoverVisual();
    return { ok: false, message };
  }
  const res = buyVehicle.buyAtTile(sim.state, tile, {
    buyLegacyTruck: (x, y, typeId) => actions.buyTruck(x, y, typeId),
  });
  if (!res.ok) {
    const message = res.error ?? 'Cannot buy a vehicle here.';
    hud.toast(res.error ?? 'Cannot buy a vehicle here.', 'error');
    updateHoverVisual();
    return { ok: false, message };
  }
  const cost = res.cost ?? selection.cost;
  const fleetCount = res.fleetCount ?? wiring.fleet.vehicles.length;
  const name = res.vehicleName ?? selection.typeName;
  const message = `Bought ${name} for ${formatMoney(cost)}. Fleet: ${fleetCount} vehicle${fleetCount === 1 ? '' : 's'}.`;
  hud.toast(message, 'info');
  updateHoverVisual();
  return { ok: true, message };
}

function addOrderAtTile(tile: TileCoord): ToolResult {
  const res = actions.addOrderAt(tile.x, tile.y);
  if (!res.ok) {
    const message = res.error ?? 'Cannot add this order.';
    hud.toast(res.error ?? 'Cannot add this order.', 'error');
    updateHoverVisual();
    return { ok: false, message };
  }
  const message = 'Stop added to the orders.';
  hud.toast(message, 'info');
  updateHoverVisual();
  return { ok: true, message };
}

const TILE_CURSOR_ARROW_CODES = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'] as const;

function tileTerrainAt(tile: TileCoord) {
  const size = sim.state.mapSize;
  return tileTerrainForHeight(sim.state.heights[tile.y * size + tile.x]);
}

function activeCursorToolLabel(): string {
  if (tool === 'road') return `Road (${roadMode})`;
  if (tool === 'rail') return `Rail (${RAIL_BUILD_INFO[railMode].label.toLowerCase()})`;
  if (tool === 'dock') return `Dock (${DOCK_KIND_DEFS[dockKind].label})`;
  if (tool === 'airport') return `Airport (${AIRPORT_BUILD_INFO[airportKind].label})`;
  switch (tool) {
    case 'view':
      return 'View';
    case 'bulldoze':
      return 'Bulldoze';
    case 'depot':
      return `Build depot (facing ${getOrientation(orientation).label})`;
    case 'station':
      return `Build truck stop (facing ${getOrientation(orientation).label})`;
    case 'buytruck': {
      const selection = selectedBuy();
      return selection ? `Buy ${selection.displayName}` : 'Buy vehicle';
    }
    case 'orders':
      return 'Add order';
    default:
      return tool;
  }
}

// UI-030 polite aria-live readout: tile, terrain, tile detail, active tool and result.
function announceTileCursor(result?: string): void {
  if (!tileCursorReadoutEl) return;
  if (!tileCursorActive || !tileCursorTile) {
    tileCursorReadoutEl.textContent = result ?? '';
    return;
  }
  const { x, y } = tileCursorTile;
  const text = formatTileCursorReadout({
    tile: tileCursorTile,
    terrain: tileTerrainAt(tileCursorTile),
    detail: sim.describeTile(x, y),
    tool: activeCursorToolLabel(),
    result,
  });
  // Toggle a zero-width space when the text is unchanged so repeat keys are announced again.
  if (tileCursorReadoutEl.textContent === text) {
    tileCursorTextToggle = !tileCursorTextToggle;
    tileCursorReadoutEl.textContent = tileCursorTextToggle ? `${text}\u200b` : text;
  } else {
    tileCursorReadoutEl.textContent = text;
    tileCursorTextToggle = false;
  }
}

function resetTileCursor(): void {
  tileCursorActive = false;
  tileCursorTile = null;
  canvas.classList.remove('keyboard-cursor-active');
  if (tileCursorReadoutEl) tileCursorReadoutEl.textContent = '';
}

function setTileCursorActive(active: boolean): void {
  if (active === tileCursorActive) return;
  tileCursorActive = active;
  canvas.classList.toggle('keyboard-cursor-active', active);
  if (active) {
    for (const arrow of TILE_CURSOR_ARROW_CODES) keys.delete(arrow);
    lastPointer = null;
    const base =
      hoverTile && sim.inBounds(hoverTile.x, hoverTile.y)
        ? hoverTile
        : tileCursorTile && sim.inBounds(tileCursorTile.x, tileCursorTile.y)
          ? tileCursorTile
          : findLandNearCenter(sim.state.heights, sim.size);
    tileCursorTile = { x: base.x, y: base.y };
    hoverTile = { ...tileCursorTile };
    updateHoverVisual();
    announceTileCursor('Arrow keys move the cursor. Enter or Space applies. Escape cancels.');
    return;
  }
  hoverTile = null;
  lastPointer = null;
  updateHoverVisual();
  if (tileCursorReadoutEl) tileCursorReadoutEl.textContent = 'Keyboard tile cursor off.';
}

function toggleTileCursor(): void {
  setTileCursorActive(!tileCursorActive);
}

function moveKeyboardTileCursor(code: string): void {
  if (!tileCursorActive || !tileCursorTile) return;
  const next = moveTileCursorTile(tileCursorTile, code, sim.size);
  if (isSameTile(next, tileCursorTile)) {
    announceTileCursor('Edge of map.');
    return;
  }
  tileCursorTile = next;
  hoverTile = { ...next };
  lastPointer = null;
  updateHoverVisual();
  announceTileCursor();
}

function applyTileCursorAction(): void {
  if (!tileCursorActive || !tileCursorTile) return;
  const tile = { x: tileCursorTile.x, y: tileCursorTile.y };
  hoverTile = tile;
  lastPointer = null;
  let result: ToolResult;
  if (tool === 'road') {
    if (roadAnchor) {
      const start = roadAnchor;
      roadAnchor = null;
      roadPressing = false;
      roadPressStart = null;
      roadDragging = false;
      result = commitRoadLine(start, tile);
    } else {
      roadAnchor = { x: tile.x, y: tile.y };
      roadPressStart = { x: tile.x, y: tile.y };
      roadPressing = false;
      roadDragging = false;
      updateHoverVisual();
      announceTileCursor(
        `Start tile set. Move the tile cursor and press Enter or Space to ${roadMode === 'build' ? 'build' : 'remove'} the road. Escape cancels.`,
      );
      return;
    }
  } else if (tool === 'depot' || tool === 'station' || tool === 'bulldoze') {
    result = applyBuildTool(tile);
  } else if (tool === 'rail') {
    result = commitRail(tile);
  } else if (tool === 'dock') {
    result = commitDock(tile);
  } else if (tool === 'airport') {
    result = commitAirport(tile);
  } else if (tool === 'buytruck') {
    result = doBuyTruck(tile);
  } else if (tool === 'orders') {
    result = addOrderAtTile(tile);
  } else {
    result = { ok: true, message: 'Pick a tool with 1 to 0 before you press Enter or Space.' };
  }
  updateHoverVisual();
  announceTileCursor(result.message);
}

function resetInteraction(): void {
  pointerDown = false;
  roadPressing = false;
  roadPressStart = null;
  roadDragging = false;
  panDrag = null;
  orbitDrag = null;
}

let pointerDown = false;

function capturePointer(event: PointerEvent): void {
  try {
    canvas.setPointerCapture(event.pointerId);
  } catch {
    // Pointer capture is optional. The click still works without it.
  }
}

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
      if (!sim.state.truck || !vehicle.tile) continue;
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

canvas.addEventListener('pointerdown', (event) => {
  if (event.button === 1) {
    event.preventDefault();
    panDrag = { x: event.clientX, y: event.clientY };
    capturePointer(event);
    return;
  }
  if (event.button === 2) {
    event.preventDefault();
    orbitDrag = { x: event.clientX, y: event.clientY };
    capturePointer(event);
    return;
  }
  if (event.button !== 0) return;
  capturePointer(event);
  pointerDown = true;
  lastPointer = { x: event.clientX, y: event.clientY };
  const tile = renderer.pickTile(event.clientX, event.clientY);
  if (tileCursorActive) setTileCursorActive(false);
  hoverTile = tile;
  if (tile) {
    if (tool === 'road') {
      if (roadAnchor && !roadPressing) {
        // Second click of the click-click flow.
        const start = roadAnchor;
        roadAnchor = null;
        commitRoadLine(start, tile);
      } else {
        // First click: anchor the start tile. It becomes a drag or waits for the second click.
        roadAnchor = { x: tile.x, y: tile.y };
        roadPressStart = { x: tile.x, y: tile.y };
        roadPressing = true;
        roadDragging = false;
      }
    } else if (tool === 'depot' || tool === 'station' || tool === 'bulldoze') {
      applyBuildTool(tile);
    } else if (tool === 'rail') {
      commitRail(tile);
    } else if (tool === 'dock') {
      commitDock(tile);
    } else if (tool === 'airport') {
      commitAirport(tile);
    } else if (tool === 'buytruck') {
      doBuyTruck(tile);
    } else if (tool === 'orders') {
      addOrderAtTile(tile);
    }
  }
  if (tool === 'view') {
    selection?.handleClick(tile, event.clientX, event.clientY);
  }
  updateHoverVisual();
});

canvas.addEventListener('pointermove', (event) => {
  if (panDrag) {
    const dx = event.clientX - panDrag.x;
    const dy = event.clientY - panDrag.y;
    panDrag = { x: event.clientX, y: event.clientY };
    if (liveView) liveView.panByPixels(dx, dy, window.innerHeight);
    else renderer.rig.panByPixels(dx, dy, window.innerHeight);
    return;
  }
  if (orbitDrag) {
    const dx = event.clientX - orbitDrag.x;
    const dy = event.clientY - orbitDrag.y;
    orbitDrag = { x: event.clientX, y: event.clientY };
    if (liveView) liveView.orbitBy(dx, dy);
    else renderer.rig.orbitBy(dx, dy);
    return;
  }
  if (tileCursorActive) return;
  lastPointer = { x: event.clientX, y: event.clientY };
  const tile = renderer.pickTile(event.clientX, event.clientY);
  const changed = !isSameTile(tile, hoverTile);
  hoverTile = tile;
  if (tool === 'road' && roadPressing && roadAnchor && tile && !isSameTile(tile, roadPressStart)) {
    roadDragging = true;
  }
  if (changed) updateHoverVisual();
  else {
    const buildPreview = buildToolPreview();
    updateCursorInfo(roadPreview(), buildPreview);
  }
});

function finishRoadPointer(): void {
  if (!roadPressing) return;
  roadPressing = false;
  const start = roadAnchor;
  const end = hoverTile;
  const dragged = roadDragging;
  roadDragging = false;
  roadPressStart = null;
  if (dragged && start && end) {
    // Drag flow: build or remove the line when the mouse button goes up.
    roadAnchor = null;
    commitRoadLine(start, end);
  } else {
    updateHoverVisual();
  }
}

function endPointer(event: PointerEvent): void {
  if (event.button === 0) finishRoadPointer();
  pointerDown = false;
  if (event.button === 1) panDrag = null;
  if (event.button === 2) orbitDrag = null;
  try {
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  } catch {
    // The browser already released the pointer.
  }
}

canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('lostpointercapture', () => resetInteraction());
canvas.addEventListener('pointercancel', (event) => {
  pointerDown = false;
  if (event.button === 1) panDrag = null;
  if (event.button === 2) orbitDrag = null;
  resetInteraction();
  updateHoverVisual();
});
canvas.addEventListener('pointerleave', () => {
  if (tileCursorActive || pointerDown || panDrag || orbitDrag || roadPressing) return;
  hoverTile = null;
  lastPointer = null;
  updateHoverVisual();
});
canvas.addEventListener('contextmenu', (event) => event.preventDefault());
canvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    const zoomDelta = event.deltaY * cameraSettings.zoomSpeed * (cameraSettings.invertZoom ? -1 : 1);
    if (liveView) liveView.zoomBy(zoomDelta);
    else renderer.rig.zoomBy(zoomDelta);
  },
  { passive: false },
);

const EDITABLE_TARGET_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION']);
const NATIVE_CONTROL_KEYS = new Set(['Enter', 'NumpadEnter', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const INTERACTIVE_CONTROL_SELECTOR =
  'button, a[href], summary, [role="button"], [role="tab"], [role="menuitem"], [role="combobox"]';

// UI-035: focused form fields and controls keep their own keys while the tile cursor is on.
function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || EDITABLE_TARGET_TAGS.has(target.tagName);
}

function isInteractiveControlEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest(INTERACTIVE_CONTROL_SELECTOR) !== null;
}

window.addEventListener('keydown', (event) => {
  if (settingsController?.isOpen) return;
  if (saveUi?.isOpen && event.code === 'Escape') {
    saveUi.close();
    return;
  }
  if (menu.isOpen) {
    if (event.code === 'Escape' && menu.currentView !== 'main') menu.backToMain();
    return;
  }
  if (isEditableEventTarget(event.target)) return;
  if (isInteractiveControlEventTarget(event.target) && NATIVE_CONTROL_KEYS.has(event.code)) return;
  const code = keybinds.resolveCode(event.code);
  // UI-030: while the keyboard tile cursor is on, the arrow keys move the cursor tile
  // instead of the camera. Tab stays free for normal focus navigation.
  if (tileCursorActive && tileCursorStep(code)) {
    event.preventDefault();
    keys.delete(code);
    moveKeyboardTileCursor(code);
    return;
  }
  keys.add(code);
  if (event.repeat) return;
  switch (code) {
    case 'Space':
      event.preventDefault();
      if (tileCursorActive) applyTileCursorAction();
      else togglePause();
      break;
    case 'Enter':
    case 'NumpadEnter':
      if (tileCursorActive) {
        event.preventDefault();
        applyTileCursorAction();
      }
      break;
    case 'KeyK':
      toggleTileCursor();
      break;
    case 'Digit1':
      setTool('view');
      break;
    case 'Digit2':
      setTool('road');
      break;
    case 'Digit3':
      setTool('bulldoze');
      break;
    case 'Digit4':
      setTool('depot');
      break;
    case 'Digit5':
      setTool('station');
      break;
    case 'Digit6':
      setTool('buytruck');
      break;
    case 'Digit7':
      setTool('orders');
      break;
    case 'Digit8':
      setTool('rail');
      break;
    case 'Digit9':
      setTool('dock');
      break;
    case 'Digit0':
      setTool('airport');
      break;
    case 'KeyU':
      liveView?.cycleOverlay();
      break;
    case 'KeyC':
      liveView?.toggleTopDown();
      break;
    case 'KeyH':
      liveView?.toggleFollowSelected();
      break;
    case 'KeyG':
      // UI-037: the finance hotkey resolves through the remappable openFinance keybind action.
      if (saveUi?.isOpen || onboarding?.isOpen) break;
      hudShell?.toggle('finance');
      break;
    case 'KeyT':
      // ECO-014: the Contracts hotkey opens the live contracts panel.
      contractsWiring?.handleHotkey(saveUi?.isOpen === true || onboarding?.isOpen === true);
      break;
    case 'KeyI':
      if (liveView) liveView.toggleIsometric();
      else renderer.rig.toggleIsometric();
      break;
    case 'KeyR':
      if (tool === 'depot' || tool === 'station' || (tool === 'rail' && railMode === 'station')) {
        orientation = nextOrientation(orientation);
        railTool?.setOrientation(orientation);
        updateHoverVisual();
        if (tileCursorActive) announceTileCursor(`Facing ${getOrientation(orientation).label}.`);
      }
      break;
    case 'KeyB':
      if (tool === 'road' && roadMode !== 'build') {
        roadMode = 'build';
        hud.setRoadMode(roadMode);
        updateHoverVisual();
        if (tileCursorActive) announceTileCursor();
      }
      break;
    case 'KeyM':
      if (tool === 'road' && roadMode !== 'remove') {
        roadMode = 'remove';
        hud.setRoadMode(roadMode);
        updateHoverVisual();
        if (tileCursorActive) announceTileCursor();
      }
      break;
    case 'Escape':
      if (selection?.isOpen()) {
        selection.close();
        break;
      }
      if (roadAnchor) {
        resetRoadLine();
        updateHoverVisual();
        if (tileCursorActive) announceTileCursor('Road line cancelled.');
      } else if (railAnchor) {
        clearBuildToolTransient();
        updateHoverVisual();
        renderer.setBuildPreview([], true, sim);
        hud.hideCursorInfo();
        if (tileCursorActive) announceTileCursor('Rail line cancelled.');
      } else if (tool !== 'view') {
        setTool('view');
      } else if (tileCursorActive) {
        setTileCursorActive(false);
      }
      break;
    default:
      break;
  }
});
window.addEventListener('keyup', (event) => keys.delete(keybinds.resolveCode(event.code)));
window.addEventListener('blur', () => keys.clear());
window.addEventListener('resize', () => renderer.resize());

function handleLoad(): void {
  const res = loadGame();
  if (!res.ok) {
    hud.toast(res.error, 'error');
    return;
  }
  sim.loadState(res.state);
  resetInteraction();
  resetTileCursor();
  roadAnchor = null;
  hoverTile = null;
  lastPointer = null;
  roadMode = 'build';
  orientation = 0;
  tool = 'view';
  activeDealer = null;
  railAnchor = null;
  createBuildToolsForState();
  if (hudShell?.getActivePanel() === 'buy') hudShell.open('buy');
  if (hudShell?.getActivePanel() === 'finance') hudShell.open('finance');
  if (hudShell?.getActivePanel() === 'rivals') hudShell.open('rivals');
  contractsWiring?.refreshAfterLoad();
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
      if (roadMode === mode) return;
      roadMode = mode;
      resetRoadLine();
      hud.setRoadMode(mode);
      updateHoverVisual();
      if (tileCursorActive) announceTileCursor();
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

buyVehicle = new BuyVehicleController({
  onSelect: (selection) => onBuyModelSelected(selection),
});

liveView = new LiveViewController({
  sim,
  renderer,
  onNotify: (text, kind) => hud.toast(text, kind ?? 'info'),
});

fleetWiring = new FleetWiringController({
  sim,
  notify: (text, kind) => hud.toast(text, kind ?? 'info'),
  focusVehicle: (vehicle) => {
    liveView?.stopFollow();
    // UI-032: a fleet panel focus shows the selection marker on that vehicle.
    renderer.setSelectedVehicle(vehicle.id);
    renderer.rig.setTarget(
      tileCenterX(vehicle.tile.x, sim.size),
      tileCenterZ(vehicle.tile.y, sim.size),
    );
  },
  followVehicle: (vehicleId) => {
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

function resetViewForState(state: GameState, message: string): void {
  sim.loadState(state);
  buyVehicle?.clearSelection();
  liveView?.handleWorldReset();
  fleetWiring?.reset();
  orderWiring?.reset();
  selection?.reset();
  hudShell?.close();
  resetInteraction();
  resetTileCursor();
  roadAnchor = null;
  hoverTile = null;
  lastPointer = null;
  roadMode = 'build';
  orientation = 0;
  tool = 'view';
  activeDealer = null;
  railAnchor = null;
  createBuildToolsForState();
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
    buyVehicle?.clearSelection();
    liveView?.handleWorldReset();
    fleetWiring?.reset();
    orderWiring?.reset();
    selection?.reset();
    hudShell?.close();
    resetInteraction();
    resetTileCursor();
    hoverTile = null;
    lastPointer = null;
    roadAnchor = null;
    activeDealer = null;
    clearBuildToolTransient();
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
  const vehicles = wiring.fleet.vehicles;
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

function refreshLiveFleetAlerts(): void {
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

hudShell = new HudShell({
  isBlocked: () => menu.isOpen || settingsController?.isOpen === true ||
    saveUi?.isOpen === true || onboarding?.isOpen === true,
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

function refreshRouteFinance(): void {
  if (!routeFinancePanel) return;
  try {
    routeFinancePanel.update(buildRouteManagerView(routeFinanceSource()));
  } catch {
    // The live state can be mid-reset; the next frame refresh tries again.
  }
}

function refreshRouteTemplates(): void {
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

hudShell.registerPanel('view', (body) => {
  renderShellPanel(body, 'view');
  liveView?.mountPanel(body);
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
function buildRivalsUpdateFor(state: GameState) {
  const view = buildLiveRivalsView(state);
  return { leaderboards: view.leaderboards, marketShare: view.marketShare, day: view.day };
}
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
        errorBoundary.run('frame.tick', () => {
          actions.tick();
        });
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
      if (hudShell?.getActivePanel() !== 'rivals' || !rivalsPanel) return;
      const day = Math.floor(sim.state.day);
      if (day === lastRivalsDay) return;
      lastRivalsDay = day;
      rivalsPanel.update(buildRivalsUpdateFor(sim.state));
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
