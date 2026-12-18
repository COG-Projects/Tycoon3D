import './style.css';
import './ui/panels/polish.css';
import './ui/panels/tutorial.css';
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
import { findLandNearCenter } from './sim/terrain';
import type { ActionResult, GameState, TileCoord } from './sim/types';
import { Vector3 } from 'three';
import { wireHudEvents } from './ui/appWiring';
import { formatMoney, Hud, type RoadMode, type Tool } from './ui/hud';
import { KeybindManager } from './ui/panels/keybinds';
import { MenuController } from './ui/panels/menu';
import { OnboardingGuide, PolishController, applyPolishToDocument } from './ui/panels/polish';
import { createTutorialPanel, type TutorialPanel } from './ui/panels/tutorial';
import { SaveUiController } from './ui/panels/saveUi';
import { HUD_PANEL_IDS, HudShell, type HudPanelId } from './ui/panels/hudShell';
import { BuyVehicleController } from './ui/panels/buyVehicle';
import { FleetWiringController } from './ui/panels/fleetWiring';
import { OrderWiringController } from './ui/panels/orderWiring';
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
let orderWiring: OrderWiringController | null = null;
let selection: SelectionController | null = null;
let saveUi: SaveUiController | null = null;
let onboarding: OnboardingGuide | null = null;
let tutorialPanel: TutorialPanel | null = null;

function selectedBuy() {
  return buyVehicle?.getSelection() ?? null;
}

// Selecting a model in the buy panel switches to the buy tool; the next valid map click buys it.
function onBuyModelSelected(selection: NonNullable<ReturnType<typeof selectedBuy>>): void {
  resetRoadLine();
  tool = 'buytruck';
  hud.setTool(tool);
  hud.setRoadPanel(false);
  if (hudShell?.getActivePanel() === 'buy') hudShell.close();
  hud.toast(
    `Selected ${selection.displayName} for ${formatMoney(selection.cost)}. Click a road tile or matching ${selection.depotLabel} to buy it.`,
    'info',
  );
  updateHoverVisual();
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

function updateCursorInfo(preview: RoadPreview | null = null): void {
  if (!hoverTile || !lastPointer) {
    hud.hideCursorInfo();
    return;
  }
  const { x, y } = hoverTile;
  let text = '';
  if (preview) {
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
    const selection = selectedBuy();
    if (!selection || !buyVehicle) {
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
  const preview = roadPreview();
  renderer.setBuildPreview(preview ? preview.tiles : [], preview ? preview.valid : true, sim);
  if (!hoverTile) {
    renderer.setHover(null, 'neutral', sim);
    hud.hideCursorInfo();
    return;
  }
  let kind: HoverColor = 'neutral';
  const { x, y } = hoverTile;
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
      const selection = selectedBuy();
      kind = selection && buyVehicle?.checkAtTile(sim.state, hoverTile).ok ? 'good' : 'bad';
      break;
    }
    case 'orders':
      kind = sim.stationForOrderClick(x, y) ? 'good' : 'bad';
      break;
    default:
      break;
  }
  renderer.setHover(hoverTile, kind, sim);
  updateCursorInfo(preview);
}

function resetRoadLine(): void {
  roadAnchor = null;
  roadPressing = false;
  roadPressStart = null;
  roadDragging = false;
}

function setTool(next: Tool): void {
  if (next === 'buytruck') {
    if (tool !== 'buytruck') {
      resetRoadLine();
      tool = 'buytruck';
      hud.setTool(tool);
      hud.setRoadPanel(false);
      updateHoverVisual();
    }
    hudShell?.open('buy');
    return;
  }
  if (next === tool) return;
  if (tool === 'buytruck') buyVehicle?.clearSelection();
  if (next === 'orders' && !sim.state.truck) {
    hud.toast('Buy a truck first.', 'error');
    return;
  }
  resetRoadLine();
  tool = next;
  hud.setTool(tool);
  hud.setRoadPanel(tool === 'road');
  updateHoverVisual();
  if (next === 'orders') hud.toast('Click a truck stop (or its road entry tile) to add an order.', 'info');
  if (next === 'depot' || next === 'station') {
    hud.toast(`Facing ${getOrientation(orientation).label}. Press R to rotate before you place it.`, 'info');
  }
}

function commitRoadLine(from: TileCoord, to: TileCoord): void {
  const before = sim.state.money;
  const res = roadMode === 'build' ? actions.buildRoadLine(from, to) : actions.removeRoadLine(from, to);
  if (!res.ok) {
    if (res.error) hud.toast(res.error, 'error');
  } else if (roadMode === 'build') {
    const spent = before - sim.state.money;
    const n = Math.round(spent / COSTS.roadPerTile);
    hud.toast(`Built ${n} road tile${n === 1 ? '' : 's'} for ${formatMoney(spent)}.`, 'info');
  } else {
    hud.toast('Road removed.', 'info');
  }
  updateHoverVisual();
}

function applyBuildTool(tile: TileCoord): void {
  let res: ActionResult | null = null;
  if (tool === 'depot') res = actions.buildDepot(tile.x, tile.y, orientation);
  else if (tool === 'station') res = actions.buildStation(tile.x, tile.y, orientation);
  else if (tool === 'bulldoze') res = actions.bulldoze(tile.x, tile.y);
  if (res && !res.ok && res.error) hud.toast(res.error, 'error');
  updateHoverVisual();
}

function doBuyTruck(tile: TileCoord): void {
  const selection = selectedBuy();
  if (!selection || !buyVehicle) {
    hudShell?.open('buy');
    return;
  }
  // Plain road tiles keep the legacy single-truck check; depots use the fleet rules.
  const legacyCheck =
    buyVehicle.checkAtTile(sim.state, tile).onRoad === true
      ? actions.checkBuyTruck(tile.x, tile.y, selection.typeId)
      : null;
  if (legacyCheck && !legacyCheck.ok) {
    hud.toast(legacyCheck.error ?? 'Cannot buy a truck here.', 'error');
    updateHoverVisual();
    return;
  }
  const res = buyVehicle.buyAtTile(sim.state, tile, {
    buyLegacyTruck: (x, y, typeId) => actions.buyTruck(x, y, typeId),
  });
  if (!res.ok) {
    hud.toast(res.error ?? 'Cannot buy a vehicle here.', 'error');
    updateHoverVisual();
    return;
  }
  const cost = res.cost ?? selection.cost;
  const fleetCount = res.fleetCount ?? wiring.fleet.vehicles.length;
  const name = res.vehicleName ?? selection.typeName;
  hud.toast(
    `Bought ${name} for ${formatMoney(cost)}. Fleet: ${fleetCount} vehicle${fleetCount === 1 ? '' : 's'}.`,
    'info',
  );
  updateHoverVisual();
}

function addOrderAtTile(tile: TileCoord): void {
  const res = actions.addOrderAt(tile.x, tile.y);
  if (!res.ok) {
    hud.toast(res.error ?? 'Cannot add this order.', 'error');
    return;
  }
  hud.toast('Stop added to the orders.', 'info');
  updateHoverVisual();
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
  lastPointer = { x: event.clientX, y: event.clientY };
  const tile = renderer.pickTile(event.clientX, event.clientY);
  const changed = !isSameTile(tile, hoverTile);
  hoverTile = tile;
  if (tool === 'road' && roadPressing && roadAnchor && tile && !isSameTile(tile, roadPressStart)) {
    roadDragging = true;
  }
  if (changed) updateHoverVisual();
  else updateCursorInfo(roadPreview());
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
  if (pointerDown || panDrag || orbitDrag || roadPressing) return;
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
  const code = keybinds.resolveCode(event.code);
  keys.add(code);
  if (event.repeat) return;
  switch (code) {
    case 'Space':
      event.preventDefault();
      togglePause();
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
    case 'KeyU':
      liveView?.cycleOverlay();
      break;
    case 'KeyC':
      liveView?.toggleTopDown();
      break;
    case 'KeyH':
      liveView?.toggleFollowSelected();
      break;
    case 'KeyI':
      if (liveView) liveView.toggleIsometric();
      else renderer.rig.toggleIsometric();
      break;
    case 'KeyR':
      if (tool === 'depot' || tool === 'station') {
        orientation = nextOrientation(orientation);
        updateHoverVisual();
      }
      break;
    case 'KeyB':
      if (tool === 'road' && roadMode !== 'build') {
        roadMode = 'build';
        hud.setRoadMode(roadMode);
        updateHoverVisual();
      }
      break;
    case 'KeyM':
      if (tool === 'road' && roadMode !== 'remove') {
        roadMode = 'remove';
        hud.setRoadMode(roadMode);
        updateHoverVisual();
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
      } else if (tool !== 'view') {
        setTool('view');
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
  roadAnchor = null;
  hoverTile = null;
  lastPointer = null;
  roadMode = 'build';
  orientation = 0;
  tool = 'view';
  renderer.rebuildWorld(sim);
  const spot = findLandNearCenter(sim.state.heights, sim.size);
  renderer.rig.setTarget(tileCenterX(spot.x, sim.size), tileCenterZ(spot.y, sim.size));
  renderer.setHover(null, 'neutral', sim);
  renderer.setPlacementGhost(null, null, orientation, sim);
  renderer.setBuildPreview([], true, sim);
  hud.hideCursorInfo();
  hud.setTool('view');
  hud.setRoadMode('build');
  hud.setRoadPanel(false);
  const fleetCount = wiring.fleet.vehicles.length;
  hud.toast(`Game loaded. Fleet: ${fleetCount} vehicle${fleetCount === 1 ? '' : 's'}.`, 'info');
  updateHoverVisual();
  saveUi?.resetAutosaveClock();
  saveUi?.refresh();
  tutorialPanel?.reset();
  tutorialPanel?.update(sim.state);
  applyPolishToDocument(document);
  menu.setInGame(true);
  menu.close();
}

const hud = new Hud({
  onTool: (next) => setTool(next),
  onSpeed: (next) => setSpeed(next),
  onSave: () => {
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
  },
  onLoad: () => handleLoad(),
  onRoadMode: (mode) => {
    if (roadMode === mode) return;
    roadMode = mode;
    resetRoadLine();
    hud.setRoadMode(mode);
    updateHoverVisual();
  },
  onOrderAdd: () => {
    if (!sim.state.truck) return;
    if (tool !== 'orders') setTool('orders');
    else hud.toast('Click a truck stop (or its road entry tile) to add an order.', 'info');
  },
  onOrderRemove: (index) => {
    const res = actions.removeOrder(index);
    if (!res.ok && res.error) hud.toast(res.error, 'error');
    updateHoverVisual();
  },
  onOrderMove: (index, dir) => {
    const res = actions.moveOrder(index, dir);
    if (!res.ok && res.error) hud.toast(res.error, 'error');
  },
  onOrderLoad: (index) => {
    actions.toggleOrderLoad(index);
  },
  onOrdersClear: () => {
    actions.clearOrders();
    hud.toast('Orders cleared. Truck stopped.', 'info');
    updateHoverVisual();
  },
});

// The HUD also refreshes from simulation events, so actions outside the frame loop
// (buttons, load, menu) show up at once. Paid deliveries show an info toast.
wireHudEvents({ hud, sim, events: wiring.ui.events });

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
selection = new SelectionController({
  sim,
  pickVehicle: (_tile, clientX, clientY) => pickVehicleAt(clientX, clientY),
  onVehicleSelected: (vehicleId) => renderer.setSelectedVehicle(vehicleId),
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
  roadAnchor = null;
  hoverTile = null;
  lastPointer = null;
  roadMode = 'build';
  orientation = 0;
  tool = 'view';
  keys.clear();
  rebuildWorldForState(sim);
  const spot = findLandNearCenter(sim.state.heights, sim.size);
  renderer.rig.setTarget(tileCenterX(spot.x, sim.size), tileCenterZ(spot.y, sim.size));
  renderer.setHover(null, 'neutral', sim);
  renderer.setPlacementGhost(null, null, orientation, sim);
  renderer.setBuildPreview([], true, sim);
  hud.hideCursorInfo();
  hud.setTool('view');
  hud.setRoadMode('build');
  hud.setRoadPanel(false);
  setSpeed(1);
  hud.setLoadAvailable(hasSave());
  saveUi?.resetAutosaveClock();
  saveUi?.refresh();
  tutorialPanel?.reset();
  tutorialPanel?.update(sim.state);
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
    hoverTile = null;
    lastPointer = null;
    roadAnchor = null;
    keys.clear();
    hud.hideCursorInfo();
    renderer.setHover(null, 'neutral', sim);
    renderer.setPlacementGhost(null, null, orientation, sim);
    renderer.setBuildPreview([], true, sim);
  },
});

// UI-013 saves panel: export, import, manual slots and autosave status. The top bar Saves
// button opens it; loading or importing goes through the same world reset as the menu.
saveUi = new SaveUiController({
  getState: () => sim.state,
  onLoadState: (state, message) => resetViewForState(state, message),
  notify: (text, kind) => hud.toast(text, kind ?? 'info'),
});
document.getElementById('btn-saves')?.addEventListener('click', () => {
  saveUi?.toggle();
});

// UI-014: first-run new-player guide from the main menu plus the live Getting started panel.
onboarding = new OnboardingGuide({
  notify: (text, kind) => hud.toast(text, kind ?? 'info'),
});
{
  const tutorialRootEl = document.getElementById('tutorial-root');
  if (tutorialRootEl) {
    tutorialPanel = createTutorialPanel({
      onNotify: (text, kind) => hud.toast(text, kind ?? 'info'),
    });
    tutorialPanel.mount(tutorialRootEl);
    tutorialPanel.update(sim.state);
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
    'Use the toolbar or hotkeys F fleet, L routes, V buy vehicles, N alerts, O overview. U cycles overlays, C toggles top-down, H follows the selected vehicle. Esc closes this panel.',
  );
}

function registerShellPanels(shell: HudShell): void {
  for (const panelId of HUD_PANEL_IDS) {
    shell.registerPanel(panelId, (body) => {
      renderShellPanel(body, panelId);
    });
  }
}

hudShell = new HudShell({
  isBlocked: () => menu.isOpen || settingsController?.isOpen === true ||
    saveUi?.isOpen === true || onboarding?.isOpen === true,
  onOpen: (panelId) => {
    orderWiring?.setActivePanel(panelId);
  },
  onClose: () => {
    orderWiring?.setActivePanel(null);
  },
});
registerShellPanels(hudShell);
hudShell.registerPanel('buy', (body) => {
  if (buyVehicle) buyVehicle.mountPicker(body, sim.state);
  else renderShellPanel(body, 'buy');
});
hudShell.registerPanel('view', (body) => {
  renderShellPanel(body, 'view');
  liveView?.mountPanel(body);
});
hudShell.registerPanel('fleet', (body) => {
  fleetWiring?.mountFleet(body);
});
hudShell.registerPanel('routes', (body) => {
  fleetWiring?.mountRoutes(body);
});
hudShell.registerPanel('alerts', (body) => {
  fleetWiring?.mountAlerts(body);
});

renderer.rebuildWorld(sim);
const startSpot = findLandNearCenter(sim.state.heights, sim.size);
renderer.rig.setTarget(tileCenterX(startSpot.x, sim.size), tileCenterZ(startSpot.y, sim.size));
hud.setLoadAvailable(hasSave());
hud.setSpeed(speed);
hud.setTool(tool);
hud.setRoadMode(roadMode);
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

function frame(now: number): void {
  const dt = Math.min(0.1, Math.max(0, (now - lastTime) / 1000));
  lastTime = now;
  if (liveView) liveView.update(dt, keys);
  else renderer.rig.update(dt, keys);

  if (speed > 0 && !menu.isOpen) {
    accumulator += dt * 1000 * speed;
    let steps = 0;
    while (accumulator >= STEP_MS && steps < 40) {
      actions.tick();
      accumulator -= STEP_MS;
      steps++;
    }
    if (steps >= 40) accumulator = 0;
  } else {
    accumulator = 0;
  }
  if (speed > 0 && !menu.isOpen) saveUi?.maybeAutosave(sim.state);
  if (tutorialPanel && !menu.isOpen && now - lastTutorialUpdate > 500) {
    lastTutorialUpdate = now;
    tutorialPanel.update(sim.state);
  }

  renderer.sync(sim);
  renderer.render();
  labelOverlay?.update(sim, renderer.rig.camera, { width: window.innerWidth, height: window.innerHeight });
  hud.update(sim);
  orderWiring?.sync();
  selection?.refreshIfChanged();
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
