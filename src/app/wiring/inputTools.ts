import { getIndustryType } from '../../data/industries';
import { getOrientation } from '../../data/orientation';
import { AIRPORT_BUILD_INFO } from '../../ui/tools/airportBuild';
import { DOCK_KIND_DEFS } from '../../ui/tools/dockBuild';
import { RAIL_BUILD_INFO } from '../../ui/tools/railBuild';
import type { SimActions } from '../../sim/core/actions';
import type { Simulation } from '../../sim/simulation';
import { findLandNearCenter } from '../../sim/terrain';
import type { TileCoord } from '../../sim/types';
import { formatMoney, dealerPanelKindForDepot, type Hud } from '../../ui/hud';
import {
  formatTileCursorReadout,
  moveTileCursorTile,
  tileCursorStep,
  tileTerrainForHeight,
  type KeybindManager,
} from '../../ui/panels/keybinds';
import type { MenuController } from '../../ui/panels/menu';
import type { OnboardingGuide } from '../../ui/panels/polish';
import type { SaveUiController } from '../../ui/panels/saveUi';
import type { CameraPreferences, SettingsController } from '../../ui/panels/settings';
import type { LiveViewController } from '../../render/liveView';
import type { HoverColor, Renderer } from '../../render/renderer';
import {
  applyCursorTool,
  buildToolPreview,
  clearPointerHover,
  dealerDepotAt,
  finishRoadPointer,
  handleEscapeKey,
  handlePointerToolDown,
  hoverTile,
  isSameTile,
  orientation,
  type BuildToolPreview,
  type RoadPreview,
  lastPointer,
  railMode,
  dockKind,
  airportKind,
  resetRoadPress,
  roadAnchor,
  roadMode,
  roadPreview,
  roadPressing,
  roadToolMode,
  rotateFacing,
  selectedBuy,
  setHoverTile,
  setLastPointerNull,
  setPointerPosition,
  setRoadModeFromKey,
  setTool,
  togglePause,
  tool,
  updateHoverTileFromPointer,
} from './buildTools';
import { buyVehicle, contractsWiring, hudShell, selection } from './hudPanels';

export interface InputToolsOptions {
  sim: Simulation;
  actions: SimActions;
  hud: Hud;
  renderer: Renderer;
  canvas: HTMLCanvasElement;
  tileCursorReadoutEl: HTMLElement | null;
  keys: Set<string>;
  keybinds: KeybindManager;
  getLiveView: () => LiveViewController | null;
  getCameraSettings: () => CameraPreferences;
  getSettingsController: () => SettingsController | null;
  getSaveUi: () => SaveUiController | null;
  getMenu: () => MenuController;
  getOnboarding: () => OnboardingGuide | null;
}

let pointerDown = false;
let panDrag: { x: number; y: number } | null = null;
let orbitDrag: { x: number; y: number } | null = null;

export function resetInteraction(): void {
  pointerDown = false;
  panDrag = null;
  orbitDrag = null;
  resetRoadPress();
}

let inputOptions!: InputToolsOptions;
let canvas!: HTMLCanvasElement;
let renderer!: Renderer;
let keys!: Set<string>;
let keybinds!: KeybindManager;
// UI-030 keyboard tile cursor. It does not use Tab; the arrows move it, Enter/Space apply
// the active tool and the live readout element announces the tile, terrain, tool and result.
export let tileCursorActive = false;
export let tileCursorTile: TileCoord | null = null;
let tileCursorTextToggle = false;

function updateCursorInfo(preview: RoadPreview | null = null, buildPreview: BuildToolPreview | null = null): void {
  const { sim, actions, hud } = inputOptions;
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

export function refreshPointerCursorInfo(): void {
  const buildPreview = buildToolPreview();
  updateCursorInfo(roadPreview(), buildPreview);
}

export function updateHoverVisual(): void {
  const { renderer, sim, hud, actions } = inputOptions;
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
        // UI-084: anchored span previews (ramp, bridge, tunnel) drive the hover color; without
        // an anchor, bridge and tunnel ends are existing road tiles while Road and Ramp use
        // the normal road tile check.
        if (roadAnchor) kind = preview?.valid ? 'good' : 'bad';
        else if (roadToolMode === 'bridge' || roadToolMode === 'tunnel') {
          kind = sim.hasRoad(x, y) ? 'good' : 'bad';
        } else {
          kind = (roadMode === 'build' ? actions.checkRoad(x, y).ok : sim.hasRoad(x, y)) ? 'good' : 'bad';
        }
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

const TILE_CURSOR_ARROW_CODES = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'] as const;

function tileTerrainAt(tile: TileCoord) {
  const sim = inputOptions.sim;
  const size = sim.state.mapSize;
  return tileTerrainForHeight(sim.state.heights[tile.y * size + tile.x]);
}

function activeCursorToolLabel(): string {
  if (tool === 'road') return `Road (${roadToolMode === 'road' ? roadMode : roadToolMode})`;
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
export function announceTileCursor(result?: string): void {
  const sim = inputOptions.sim;
  const tileCursorReadoutEl = inputOptions.tileCursorReadoutEl;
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

export function resetTileCursor(): void {
  tileCursorActive = false;
  tileCursorTile = null;
  const canvas = inputOptions.canvas;
  canvas.classList.remove('keyboard-cursor-active');
  if (inputOptions.tileCursorReadoutEl) inputOptions.tileCursorReadoutEl.textContent = '';
}

export function setTileCursorActive(active: boolean): void {
  if (active === tileCursorActive) return;
  tileCursorActive = active;
  const canvas = inputOptions.canvas;
  canvas.classList.toggle('keyboard-cursor-active', active);
  if (active) {
    const keys = inputOptions.keys;
    for (const arrow of TILE_CURSOR_ARROW_CODES) keys.delete(arrow);
    setLastPointerNull();
    const base =
      hoverTile && inputOptions.sim.inBounds(hoverTile.x, hoverTile.y)
        ? hoverTile
        : tileCursorTile && inputOptions.sim.inBounds(tileCursorTile.x, tileCursorTile.y)
          ? tileCursorTile
          : findLandNearCenter(inputOptions.sim.state.heights, inputOptions.sim.size);
    tileCursorTile = { x: base.x, y: base.y };
    setHoverTile({ ...tileCursorTile });
    updateHoverVisual();
    announceTileCursor('Arrow keys move the cursor. Enter or Space applies. Escape cancels.');
    return;
  }
  setHoverTile(null);
  setLastPointerNull();
  updateHoverVisual();
  if (inputOptions.tileCursorReadoutEl) inputOptions.tileCursorReadoutEl.textContent = 'Keyboard tile cursor off.';
}

export function toggleTileCursor(): void {
  setTileCursorActive(!tileCursorActive);
}

export function moveKeyboardTileCursor(code: string): void {
  if (!tileCursorActive || !tileCursorTile) return;
  const sim = inputOptions.sim;
  const next = moveTileCursorTile(tileCursorTile, code, sim.size);
  if (isSameTile(next, tileCursorTile)) {
    announceTileCursor('Edge of map.');
    return;
  }
  tileCursorTile = next;
  setHoverTile({ ...next });
  setLastPointerNull();
  updateHoverVisual();
  announceTileCursor();
}

export function applyTileCursorAction(): void {
  if (!tileCursorActive || !tileCursorTile) return;
  const tile = { x: tileCursorTile.x, y: tileCursorTile.y };
  const result = applyCursorTool(tile);
  updateHoverVisual();
  announceTileCursor(result.message);
}

function capturePointer(event: PointerEvent): void {
  try {
    canvas.setPointerCapture(event.pointerId);
  } catch {
    // Pointer capture is optional. The click still works without it.
  }
}

function onPointerDown(event: PointerEvent): void {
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
  setPointerPosition(event.clientX, event.clientY);
  const tile = renderer.pickTile(event.clientX, event.clientY);
  if (tileCursorActive) setTileCursorActive(false);
  setHoverTile(tile);
  if (tile) handlePointerToolDown(tile);
  if (tool === 'view') {
    selection?.handleClick(tile, event.clientX, event.clientY);
  }
  updateHoverVisual();
}

function onPointerMove(event: PointerEvent): void {
  const liveView = inputOptions.getLiveView();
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
  setPointerPosition(event.clientX, event.clientY);
  const tile = renderer.pickTile(event.clientX, event.clientY);
  const changed = updateHoverTileFromPointer(tile);
  if (changed) updateHoverVisual();
  else refreshPointerCursorInfo();
}

function onPointerUp(event: PointerEvent): void {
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

function onLostPointerCapture(): void {
  resetInteraction();
}

function onPointerCancel(event: PointerEvent): void {
  pointerDown = false;
  if (event.button === 1) panDrag = null;
  if (event.button === 2) orbitDrag = null;
  resetInteraction();
  updateHoverVisual();
}

function onPointerLeave(): void {
  if (tileCursorActive || pointerDown || panDrag || orbitDrag || roadPressing) return;
  clearPointerHover();
}

function onContextMenu(event: Event): void {
  event.preventDefault();
}

function onWheel(event: WheelEvent): void {
  event.preventDefault();
  const liveView = inputOptions.getLiveView();
  const cameraSettings = inputOptions.getCameraSettings();
  const zoomDelta = event.deltaY * cameraSettings.zoomSpeed * (cameraSettings.invertZoom ? -1 : 1);
  if (liveView) liveView.zoomBy(zoomDelta);
  else renderer.rig.zoomBy(zoomDelta);
}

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

function onKeydown(event: KeyboardEvent): void {
  const liveView = inputOptions.getLiveView();
  const settingsController = inputOptions.getSettingsController();
  if (settingsController?.isOpen) return;
  const saveUi = inputOptions.getSaveUi();
  if (saveUi?.isOpen && event.code === 'Escape') {
    saveUi.close();
    return;
  }
  const menu = inputOptions.getMenu();
  if (menu.isOpen) {
    if (event.code === 'Escape' && menu.currentView !== 'main') menu.backToMain();
    return;
  }
  if (isEditableEventTarget(event.target)) return;
  if (isInteractiveControlEventTarget(event.target) && NATIVE_CONTROL_KEYS.has(event.code)) return;
  const onboarding = inputOptions.getOnboarding();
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
      rotateFacing();
      break;
    case 'KeyB':
      setRoadModeFromKey('build');
      break;
    case 'KeyM':
      setRoadModeFromKey('remove');
      break;
    case 'Escape':
      handleEscapeKey();
      break;
    default:
      break;
  }
}

function onKeyup(event: KeyboardEvent): void {
  keys.delete(keybinds.resolveCode(event.code));
}

function onBlur(): void {
  keys.clear();
}

function onResize(): void {
  renderer.resize();
}

export function wireInputTools(options: InputToolsOptions): void {
  inputOptions = options;
  canvas = options.canvas;
  renderer = options.renderer;
  keys = options.keys;
  keybinds = options.keybinds;
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('lostpointercapture', onLostPointerCapture);
  canvas.addEventListener('pointercancel', onPointerCancel);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', onKeydown);
  window.addEventListener('keyup', onKeyup);
  window.addEventListener('blur', onBlur);
  window.addEventListener('resize', onResize);
}
