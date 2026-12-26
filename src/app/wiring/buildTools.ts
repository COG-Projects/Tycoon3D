import { COSTS } from '../../data/costs';
import { getOrientation, nextOrientation, type Orientation } from '../../data/orientation';
import type { Renderer } from '../../render/renderer';
import type { AirportKind } from '../../sim/air/airports';
import type { SimActions } from '../../sim/core/actions';
import { getLiveTruckView } from '../../sim/fleet/state';
import type { Depot } from '../../sim/fleet/types';
import type { Simulation } from '../../sim/simulation';
import type { ActionResult, TileCoord } from '../../sim/types';
import {
  terraformLevel,
  terraformLower,
  terraformRaise,
  type TerraformPreview,
  type TerraformResult,
} from '../../sim/world/actions';
import { formatMoney, dealerPanelKindForDepot, type Hud, type RoadMode, type Tool } from '../../ui/hud';
import {
  TERRAFORM_TOOL_INFO,
  createLandscapingPanel,
  type LandscapingPanel,
} from '../../ui/panels/buildTools';
import { findAnyDepotAtTile } from '../../ui/panels/buyVehicle';
import { setButtonPressed } from '../../ui/panels/toolbar';
import {
  AIRPORT_BUILD_INFO,
  createAirportBuildActions,
  createAirportBuildTool,
  isAirportBuildMode,
  type AirportBuildTool,
} from '../../ui/tools/airportBuild';
import {
  DOCK_KINDS,
  DOCK_KIND_DEFS,
  createDockBuildActions,
  createDockBuildTool,
  type DockBuildTool,
  type DockKind,
} from '../../ui/tools/dockBuild';
import {
  RAIL_BUILD_INFO,
  createRailBuildActions,
  createRailBuildTool,
  isRailBuildMode,
  type RailBuildMode,
  type RailBuildTool,
} from '../../ui/tools/railBuild';
import {
  activeDealerTitle,
  buyVehicle,
  clearActiveDealer,
  hudShell,
  openDealerPanel,
  selection,
} from './hudPanels';

export interface BuildToolsDeps {
  sim: Simulation;
  actions: SimActions;
  renderer: Renderer;
  hud: Hud;
  getFleetCount: () => number;
  refreshVisual: () => void;
  announceCursor: (result?: string) => void;
  cursorActive: () => boolean;
  setCursorActive: (active: boolean) => void;
}

let deps!: BuildToolsDeps;

export function configureBuildTools(next: BuildToolsDeps): void {
  deps = next;
}

export let speed = 1;
export let lastRunSpeed = 1;
export let tool: Tool = 'view';
export let roadMode: RoadMode = 'build';
export let orientation: Orientation = 0;
export let hoverTile: TileCoord | null = null;
export let lastPointer: { x: number; y: number } | null = null;
export let roadAnchor: TileCoord | null = null;
export let roadPressing = false;
let roadPressStart: TileCoord | null = null;
let roadDragging = false;
export let railMode: RailBuildMode = 'track';
export let dockKind: DockKind = 'river_dock';
export let airportKind: AirportKind = 'airstrip';
export let railAnchor: TileCoord | null = null;
let railTool: RailBuildTool | null = null;
let dockTool: DockBuildTool | null = null;
let airportTool: AirportBuildTool | null = null;
let landscapingPanel: LandscapingPanel | null = null;
let landscapingActive = false;
// UI-033: Firefox 114-120 ignores :has(). Mirror the tutorial panel and Road tool panel
// visibility as classes on <html>; polish.css and style.css use these class selectors
// beside the :has() rules so the help, chains panel and left column collapse the same way.
export function syncRootStateClasses(): void {
  const root = document.documentElement;
  const roadPanel = document.getElementById('road-panel');
  const tutorialEl = document.querySelector('.tutorial-panel');
  root.classList.toggle('road-tool-open', !!roadPanel && !roadPanel.classList.contains('hidden'));
  root.classList.toggle('tutorial-visible', !!tutorialEl && !tutorialEl.classList.contains('hidden'));
}

function ensureLandscapingPanel(): LandscapingPanel {
  if (!landscapingPanel) {
    landscapingPanel = createLandscapingPanel({
      onAction: handleLandscapingChange,
      onTargetHeight: handleLandscapingChange,
    });
  }
  return landscapingPanel;
}

function handleLandscapingChange(): void {
  if (!deps) return;
  const panel = ensureLandscapingPanel();
  if (landscapingActive) refreshLandscapingPreview();
  else panel.clearPreview();
  deps.refreshVisual();
  syncLandscapingUi();
  if (deps.cursorActive()) deps.announceCursor();
}

function syncLandscapingUi(): void {
  const toggle = document.getElementById('btn-landscaping');
  if (toggle) {
    toggle.classList.toggle('active', landscapingActive);
    setButtonPressed(toggle as HTMLButtonElement, landscapingActive);
  }
  const panel = document.getElementById('landscaping-panel');
  if (panel) panel.classList.toggle('hidden', !landscapingActive);
}

function refreshLandscapingPreview(): TerraformPreview | null {
  const panel = ensureLandscapingPanel();
  if (!landscapingActive || !hoverTile) {
    panel.clearPreview();
    return null;
  }
  const { x, y } = hoverTile;
  const size = deps.sim.state.mapSize;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= size || y >= size) {
    panel.clearPreview();
    return null;
  }
  return panel.showPreview(deps.sim, x, y);
}

export function isLandscapingActive(): boolean {
  return landscapingActive;
}

export function getLandscapingPreview(): TerraformPreview | null {
  return ensureLandscapingPanel().getPreview();
}

export function landscapingCursorLabel(): string {
  const action = ensureLandscapingPanel().getAction();
  return `Landscaping (${TERRAFORM_TOOL_INFO[action].label.toLowerCase()})`;
}

export function toggleLandscaping(): void {
  setLandscapingActive(!landscapingActive);
}

// UI-083: the Landscaping toggle opens the live panel and switches the pointer, hover and
// keyboard cursor paths to terraform previews and applies. Other tools close it.
export function setLandscapingActive(active: boolean): void {
  const next = active === true;
  if (next === landscapingActive) return;
  const panel = ensureLandscapingPanel();
  if (next) {
    if (tool !== 'view') setTool('view');
    else {
      resetRoadLine();
      clearBuildToolTransient();
    }
    landscapingActive = true;
    panel.clearPreview();
    syncLandscapingUi();
    deps.refreshVisual();
    const info = TERRAFORM_TOOL_INFO[panel.getAction()];
    deps.hud.toast(`Landscaping: ${info.label} selected. ${info.hint}`, 'info');
    if (deps.cursorActive()) deps.announceCursor();
    return;
  }
  landscapingActive = false;
  panel.clearPreview();
  syncLandscapingUi();
  deps.refreshVisual();
  if (deps.cursorActive()) deps.announceCursor('Landscaping off.');
}

export function setLandscapingAction(action: unknown): boolean {
  const result = ensureLandscapingPanel().setAction(action);
  if (result) syncLandscapingUi();
  return result;
}

export function setLandscapingTargetHeight(height: unknown): boolean {
  const result = ensureLandscapingPanel().setTargetHeight(height);
  if (result) syncLandscapingUi();
  return result;
}

function applyLandscapingAt(tile: TileCoord): ToolResult {
  const sim = deps.sim;
  const panel = ensureLandscapingPanel();
  const action = panel.getAction();
  let res: TerraformResult;
  if (action === 'raise') res = terraformRaise(sim, tile.x, tile.y);
  else if (action === 'lower') res = terraformLower(sim, tile.x, tile.y);
  else res = terraformLevel(sim, tile.x, tile.y, panel.getTargetHeight());
  if (!res.ok) {
    const message = res.error ?? 'Cannot terraform this tile.';
    panel.setMessage('error', message);
    deps.hud.toast(message, 'error');
    deps.refreshVisual();
    return { ok: false, message };
  }
  const info = TERRAFORM_TOOL_INFO[action];
  const removed = res.removedRoads ?? [];
  let message = `${info.label} done for ${formatMoney(res.cost ?? 0)}.`;
  if (removed.length > 0) {
    message += ` Removed ${removed.length} road tile${removed.length === 1 ? '' : 's'}.`;
  }
  panel.clearPreview();
  panel.setMessage('info', message);
  deps.hud.toast(message, 'info');
  deps.refreshVisual();
  return { ok: true, message };
}

export function selectedBuy() {
  return buyVehicle?.getSelection() ?? null;
}

// Selecting a model in the buy panel switches to the buy tool; the next valid map click buys it.
export function onBuyModelSelected(selection: NonNullable<ReturnType<typeof selectedBuy>>): void {
  if (landscapingActive) {
    landscapingActive = false;
    ensureLandscapingPanel().clearPreview();
    syncLandscapingUi();
  }
  resetRoadLine();
  clearBuildToolTransient();
  tool = 'buytruck';
  deps.hud.setTool(tool);
  deps.hud.setRoadPanel(false);
  syncRootStateClasses();
  syncBuildToolUi();
  if (hudShell?.getActivePanel() === 'buy') hudShell.close();
  const actionText =
    selection.transport === 'truck'
      ? `Click a road tile or matching ${selection.depotLabel} to buy it.`
      : `Click a matching ${selection.depotLabel} to open its dealer panel.`;
  deps.hud.toast(
    `Selected ${selection.displayName} for ${formatMoney(selection.cost)}. ${actionText}`,
    'info',
  );
  deps.refreshVisual();
  if (deps.cursorActive()) deps.announceCursor();
}

export function isSameTile(a: TileCoord | null, b: TileCoord | null): boolean {
  return !!a && !!b && a.x === b.x && a.y === b.y;
}

export function setSpeed(next: number): void {
  speed = next;
  if (next > 0) lastRunSpeed = next;
  deps.hud.setSpeed(speed);
}

export function togglePause(): void {
  if (speed === 0) setSpeed(lastRunSpeed);
  else {
    lastRunSpeed = speed;
    setSpeed(0);
  }
}

export interface RoadPreview {
  tiles: TileCoord[];
  valid: boolean;
  message: string;
}

export function roadPreview(): RoadPreview | null {
  if (tool !== 'road' || !roadAnchor || !hoverTile) return null;
  const plan = deps.actions.checkRoadLine(roadAnchor, hoverTile, roadMode);
  if (plan.ok) {
    const n = plan.tiles.length;
    const message =
      roadMode === 'build'
        ? `Build ${n} road tile${n === 1 ? '' : 's'}: ${formatMoney(plan.cost)}. Click the end tile (or release) to build. Esc cancels.`
        : `Remove ${n} road tile${n === 1 ? '' : 's'}. Click the end tile (or release) to remove. Esc cancels.`;
    return { tiles: plan.tiles, valid: true, message };
  }
  const line = deps.sim.roadLineTiles(roadAnchor, hoverTile);
  const tiles = roadMode === 'remove' ? line.filter((c) => deps.sim.hasRoad(c.x, c.y)) : line;
  const n = tiles.length;
  const message =
    roadMode === 'build'
      ? `Cannot build ${n} tile${n === 1 ? '' : 's'}: ${plan.error ?? 'blocked.'}`
      : plan.error ?? 'Nothing to remove.';
  return { tiles, valid: false, message };
}

export interface BuildToolPreview {
  tiles: TileCoord[];
  valid: boolean;
  message: string;
}

export interface ToolResult {
  readonly ok: boolean;
  readonly message: string;
}

export function createBuildToolsForState(): void {
  railTool = createRailBuildTool(createRailBuildActions(deps.sim.state), {
    mode: railMode,
    orientation,
  });
  dockTool = createDockBuildTool(createDockBuildActions(deps.sim.state), dockKind);
  airportTool = createAirportBuildTool(createAirportBuildActions(deps.sim.state), {
    kind: airportKind,
  });
}

export function clearBuildToolTransient(): void {
  railAnchor = null;
  railTool?.setTile(null);
  dockTool?.setTile(null);
  airportTool?.setTile(null);
}

// UI-029 ghost previews: the existing build preview overlay shows the footprint, green for a
// valid placement and red for an invalid one. Outside the map, on water or without a hovered
// tile the overlay is cleared so nothing is drawn.
export function buildToolPreview(): BuildToolPreview | null {
  const sim = deps.sim;
  if (landscapingActive) {
    const terraform = refreshLandscapingPreview();
    if (!terraform || !hoverTile) return null;
    return {
      tiles: [{ x: hoverTile.x, y: hoverTile.y }],
      valid: terraform.ok,
      message: ensureLandscapingPanel().getStatusText(),
    };
  }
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

export function dealerDepotAt(tile: TileCoord): Depot | null {
  const depot = findAnyDepotAtTile(deps.sim.state, tile);
  if (!depot) return null;
  return dealerPanelKindForDepot(depot.kind) ? depot : null;
}

function setRailMode(mode: RailBuildMode): void {
  if (mode === railMode) return;
  railMode = mode;
  railAnchor = null;
  railTool?.setMode(mode);
  railTool?.setTile(null);
  syncBuildToolUi();
  deps.refreshVisual();
  deps.hud.toast(`${RAIL_BUILD_INFO[mode].label}: ${RAIL_BUILD_INFO[mode].hint}`, 'info');
  if (deps.cursorActive()) deps.announceCursor();
}

function setDockKind(kind: DockKind): void {
  if (kind === dockKind || !(DOCK_KINDS as readonly string[]).includes(kind)) return;
  dockKind = kind;
  dockTool?.setKind(kind);
  dockTool?.setTile(null);
  syncBuildToolUi();
  deps.refreshVisual();
  deps.hud.toast(`${DOCK_KIND_DEFS[kind].label} selected.`, 'info');
  if (deps.cursorActive()) deps.announceCursor();
}

function setAirportKind(kind: AirportKind): void {
  if (kind === airportKind || !isAirportBuildMode(kind)) return;
  airportKind = kind;
  airportTool?.setKind(kind);
  airportTool?.setTile(null);
  syncBuildToolUi();
  deps.refreshVisual();
  deps.hud.toast(`${AIRPORT_BUILD_INFO[kind].label} selected.`, 'info');
  if (deps.cursorActive()) deps.announceCursor();
}

function commitRail(tile: TileCoord): ToolResult {
  const sim = deps.sim;
  const hud = deps.hud;
  if (!railTool) return { ok: false, message: 'Rail tool is not ready.' };
  railTool.setOrientation(orientation);
  const usesSpan = RAIL_BUILD_INFO[railMode].usesSpan;
  if (usesSpan && !railAnchor) {
    railAnchor = { x: tile.x, y: tile.y };
    railTool.setSpan(railAnchor, tile);
    deps.refreshVisual();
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
    deps.refreshVisual();
    return { ok: false, message };
  }
  const res = railTool.commit(sim.state);
  railAnchor = null;
  deps.refreshVisual();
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
  const sim = deps.sim;
  const hud = deps.hud;
  if (!dockTool) return { ok: false, message: 'Dock tool is not ready.' };
  dockTool.setTile(tile);
  const ghost = dockTool.getGhost(sim.state);
  if (!ghost.valid) {
    const message = ghost.reason ?? 'Cannot build a dock here.';
    hud.toast(ghost.reason ?? 'Cannot build a dock here.', 'error');
    deps.refreshVisual();
    return { ok: false, message };
  }
  const res = dockTool.commit(sim.state);
  deps.refreshVisual();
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
  const sim = deps.sim;
  const hud = deps.hud;
  if (!airportTool) return { ok: false, message: 'Airport tool is not ready.' };
  airportTool.setTile(tile);
  const ghost = airportTool.getGhost(sim.state);
  if (!ghost.valid) {
    const message = ghost.reason ?? 'Cannot build an airport here.';
    hud.toast(ghost.reason ?? 'Cannot build an airport here.', 'error');
    deps.refreshVisual();
    return { ok: false, message };
  }
  const res = airportTool.commit(sim.state);
  deps.refreshVisual();
  if (!res.ok) {
    const message = res.error ?? 'Airport build failed.';
    hud.toast(message, 'error');
    return { ok: false, message };
  }
  const message = `Built ${ghost.label} for ${formatMoney(res.cost ?? ghost.cost)}.`;
  hud.toast(message, 'info');
  return { ok: true, message };
}

export function bindBuildToolUi(): void {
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
  const landscapingBody = document.getElementById('landscaping-body');
  if (landscapingBody) ensureLandscapingPanel().mount(landscapingBody as HTMLElement);
  const landscapingToggle = document.getElementById('btn-landscaping');
  if (landscapingToggle) {
    const toggle = landscapingToggle as HTMLButtonElement;
    toggle.addEventListener('click', () => {
      toggle.blur?.();
      toggleLandscaping();
    });
  }
  syncLandscapingUi();
}

export function syncBuildToolUi(): void {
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
  syncLandscapingUi();
}

function resetRoadLine(): void {
  roadAnchor = null;
  roadPressing = false;
  roadPressStart = null;
  roadDragging = false;
}

export function setTool(next: Tool): void {
  const hud = deps.hud;
  if (landscapingActive) {
    landscapingActive = false;
    ensureLandscapingPanel().clearPreview();
    syncLandscapingUi();
  }
  if (next === 'buytruck') {
    clearActiveDealer();
    if (tool !== 'buytruck') {
      resetRoadLine();
      clearBuildToolTransient();
      tool = 'buytruck';
      hud.setTool(tool);
      hud.setRoadPanel(false);
      syncRootStateClasses();
      syncBuildToolUi();
      deps.refreshVisual();
    }
    hudShell?.open('buy');
    if (deps.cursorActive()) deps.announceCursor();
    return;
  }

  if (next === tool) {
    if (deps.cursorActive()) deps.announceCursor();
    return;
  }
  if (tool === 'buytruck') buyVehicle?.clearSelection();
  if (next === 'orders' && !getLiveTruckView(deps.sim.state)) {
    hud.toast('Buy a truck first.', 'error');
    if (deps.cursorActive()) deps.announceCursor('Buy a truck first.');
    return;
  }
  resetRoadLine();
  clearBuildToolTransient();
  tool = next;
  hud.setTool(tool);
  hud.setRoadPanel(tool === 'road');
  syncRootStateClasses();
  syncBuildToolUi();
  deps.refreshVisual();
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
  if (deps.cursorActive()) deps.announceCursor();
}

export function setRoadModeFromKey(mode: RoadMode): void {
  if (tool !== 'road' || roadMode === mode) return;
  roadMode = mode;
  deps.hud.setRoadMode(roadMode);
  deps.refreshVisual();
  if (deps.cursorActive()) deps.announceCursor();
}

export function setRoadModeFromHud(mode: RoadMode): void {
  if (roadMode === mode) return;
  roadMode = mode;
  resetRoadLine();
  deps.hud.setRoadMode(mode);
  deps.refreshVisual();
  if (deps.cursorActive()) deps.announceCursor();
}

function commitRoadLine(from: TileCoord, to: TileCoord): ToolResult {
  const { sim, actions, hud } = deps;
  const before = sim.state.money;
  const res = roadMode === 'build' ? actions.buildRoadLine(from, to) : actions.removeRoadLine(from, to);
  if (!res.ok) {
    const message = res.error ?? (roadMode === 'build' ? 'Cannot build the road line.' : 'Nothing to remove.');
    if (res.error) hud.toast(res.error, 'error');
    deps.refreshVisual();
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
  deps.refreshVisual();
  return { ok: true, message };
}

function applyBuildTool(tile: TileCoord): ToolResult {
  const { actions, hud } = deps;
  let res: ActionResult | null = null;
  if (tool === 'depot') res = actions.buildDepot(tile.x, tile.y, orientation);
  else if (tool === 'station') res = actions.buildStation(tile.x, tile.y, orientation);
  else if (tool === 'bulldoze') res = actions.bulldoze(tile.x, tile.y);
  if (res && !res.ok) {
    const message = res.error ?? 'Cannot build here.';
    if (res.error) hud.toast(res.error, 'error');
    deps.refreshVisual();
    return { ok: false, message };
  }
  if (!res) {
    deps.refreshVisual();
    return { ok: false, message: 'No map action for this tool.' };
  }
  const message =
    tool === 'depot' ? 'Depot built.' : tool === 'station' ? 'Truck stop built.' : 'Tile bulldozed.';
  deps.refreshVisual();
  return { ok: true, message };
}

function doBuyTruck(tile: TileCoord): ToolResult {
  const { sim, actions, hud } = deps;
  const selection = selectedBuy();
  const depot = dealerDepotAt(tile);
  if (depot) {
    // A picked model that matches this depot keeps the direct picker purchase flow. Clicking
    // the matching depot without a matching picker choice opens its dedicated dealer panel.
    const matchingSelection =
      !!selection && !!buyVehicle && buyVehicle.checkAtTile(sim.state, tile).ok;
    if (!matchingSelection && openDealerPanel(depot)) {
      deps.refreshVisual();
      const title = activeDealerTitle() ?? 'dealer';
      return { ok: true, message: `Opened the ${title} panel.` };
    }
  }
  if (!selection || !buyVehicle) {
    hudShell?.open('buy');
    deps.refreshVisual();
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
    deps.refreshVisual();
    return { ok: false, message };
  }
  const res = buyVehicle.buyAtTile(sim.state, tile, {
    buyLegacyTruck: (x, y, typeId) => actions.buyTruck(x, y, typeId),
  });
  if (!res.ok) {
    const message = res.error ?? 'Cannot buy a vehicle here.';
    hud.toast(res.error ?? 'Cannot buy a vehicle here.', 'error');
    deps.refreshVisual();
    return { ok: false, message };
  }
  const cost = res.cost ?? selection.cost;
  const fleetCount = res.fleetCount ?? deps.getFleetCount();
  const name = res.vehicleName ?? selection.typeName;
  const message = `Bought ${name} for ${formatMoney(cost)}. Fleet: ${fleetCount} vehicle${fleetCount === 1 ? '' : 's'}.`;
  hud.toast(message, 'info');
  deps.refreshVisual();
  return { ok: true, message };
}

function addOrderAtTile(tile: TileCoord): ToolResult {
  const { actions, hud } = deps;
  const res = actions.addOrderAt(tile.x, tile.y);
  if (!res.ok) {
    const message = res.error ?? 'Cannot add this order.';
    hud.toast(res.error ?? 'Cannot add this order.', 'error');
    deps.refreshVisual();
    return { ok: false, message };
  }
  const message = 'Stop added to the orders.';
  hud.toast(message, 'info');
  deps.refreshVisual();
  return { ok: true, message };
}

export function applyCursorTool(tile: TileCoord): ToolResult {
  hoverTile = { x: tile.x, y: tile.y };
  lastPointer = null;
  if (landscapingActive) return applyLandscapingAt(tile);
  if (tool === 'road') {
    if (roadAnchor) {
      const start = roadAnchor;
      roadAnchor = null;
      roadPressing = false;
      roadPressStart = null;
      roadDragging = false;
      return commitRoadLine(start, tile);
    }
    roadAnchor = { x: tile.x, y: tile.y };
    roadPressStart = { x: tile.x, y: tile.y };
    roadPressing = false;
    roadDragging = false;
    return {
      ok: true,
      message: `Start tile set. Move the tile cursor and press Enter or Space to ${roadMode === 'build' ? 'build' : 'remove'} the road. Escape cancels.`,
    };
  }
  if (tool === 'depot' || tool === 'station' || tool === 'bulldoze') return applyBuildTool(tile);
  if (tool === 'rail') return commitRail(tile);
  if (tool === 'dock') return commitDock(tile);
  if (tool === 'airport') return commitAirport(tile);
  if (tool === 'buytruck') return doBuyTruck(tile);
  if (tool === 'orders') return addOrderAtTile(tile);
  return { ok: true, message: 'Pick a tool with 1 to 0 before you press Enter or Space.' };
}

export function setLastPointerNull(): void {
  lastPointer = null;
}

export function resetRoadPress(): void {
  roadPressing = false;
  roadPressStart = null;
  roadDragging = false;
}

export function finishRoadPointer(): void {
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
    deps.refreshVisual();
  }
}

export function setPointerPosition(x: number, y: number): void {
  lastPointer = { x, y };
}

export function setHoverTile(tile: TileCoord | null): void {
  hoverTile = tile;
}

export function clearPointerHover(): void {
  hoverTile = null;
  lastPointer = null;
  deps.refreshVisual();
}

export function updateHoverTileFromPointer(tile: TileCoord | null): boolean {
  const changed = !isSameTile(tile, hoverTile);
  hoverTile = tile;
  if (tool === 'road' && roadPressing && roadAnchor && tile && !isSameTile(tile, roadPressStart)) {
    roadDragging = true;
  }
  return changed;
}

export function handlePointerToolDown(tile: TileCoord): void {
  if (landscapingActive) {
    applyLandscapingAt(tile);
    return;
  }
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

export function rotateFacing(): void {
  if (tool === 'depot' || tool === 'station' || (tool === 'rail' && railMode === 'station')) {
    orientation = nextOrientation(orientation);
    railTool?.setOrientation(orientation);
    deps.refreshVisual();
    if (deps.cursorActive()) deps.announceCursor(`Facing ${getOrientation(orientation).label}.`);
  }
}

export function handleEscapeKey(): void {
  if (selection?.isOpen()) {
    selection.close();
    return;
  }
  if (roadAnchor) {
    resetRoadLine();
    deps.refreshVisual();
    if (deps.cursorActive()) deps.announceCursor('Road line cancelled.');
  } else if (landscapingActive) {
    setLandscapingActive(false);
  } else if (railAnchor) {
    clearBuildToolTransient();
    deps.refreshVisual();
    deps.renderer.setBuildPreview([], true, deps.sim);
    deps.hud.hideCursorInfo();
    if (deps.cursorActive()) deps.announceCursor('Rail line cancelled.');
  } else if (tool !== 'view') {
    setTool('view');
  } else if (deps.cursorActive()) {
    deps.setCursorActive(false);
  }
}

export function resetBuildToolsForWorld(): void {
  resetRoadLine();
  roadAnchor = null;
  hoverTile = null;
  lastPointer = null;
  roadMode = 'build';
  orientation = 0;
  tool = 'view';
  railAnchor = null;
  landscapingActive = false;
  ensureLandscapingPanel().reset();
  syncLandscapingUi();
  createBuildToolsForState();
}

export function clearBuildToolsForQuit(): void {
  hoverTile = null;
  lastPointer = null;
  roadAnchor = null;
  if (landscapingActive) {
    landscapingActive = false;
    ensureLandscapingPanel().reset();
    syncLandscapingUi();
  }
  clearBuildToolTransient();
}
