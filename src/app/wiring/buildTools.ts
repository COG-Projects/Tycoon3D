import { COSTS } from '../../data/costs';
import { getOrientation, nextOrientation, type Orientation } from '../../data/orientation';
import type { Renderer } from '../../render/renderer';
import type { AirportKind } from '../../sim/air/airports';
import type { SimActions } from '../../sim/core/actions';
import { getLiveTruckView } from '../../sim/fleet/state';
import type { Depot } from '../../sim/fleet/types';
import {
  ROAD_TOOL_INFO,
  applyRoadTool,
  createRoadToolActions,
  isRoadToolMode,
  previewRoadTool,
  type RoadToolActions,
  type RoadToolApplyResult,
  type RoadToolMode,
} from '../../sim/roads/buildTools';
import type { Simulation } from '../../sim/simulation';
import type { ActionResult, TileCoord } from '../../sim/types';
import { formatMoney, dealerPanelKindForDepot, type Hud, type RoadMode, type Tool } from '../../ui/hud';
import { findAnyDepotAtTile } from '../../ui/panels/buyVehicle';
import { createRoadToolsPanel, type RoadToolsPanel } from '../../ui/panels/roadTools';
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
// UI-084: Road / Ramp / Bridge / Tunnel span mode for the live road tool. It stays 'road'
// for the straight road and Remove flows; Ramp, Bridge and Tunnel build through the
// RoadToolsPanel explicit-span ghost and commit flow with the live road actions.
export let roadToolMode: RoadToolMode = 'road';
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
let roadTool: RoadToolsPanel | null = null;
let roadToolRoot: HTMLElement | null = null;
let roadActions: RoadToolActions | null = null;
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

export function selectedBuy() {
  return buyVehicle?.getSelection() ?? null;
}

// Selecting a model in the buy panel switches to the buy tool; the next valid map click buys it.
export function onBuyModelSelected(selection: NonNullable<ReturnType<typeof selectedBuy>>): void {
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

// UI-084: the RoadToolsPanel mounted in the HUD road panel owns the Road / Ramp / Bridge /
// Tunnel buttons and the ghost status line. Live previews and commits use its explicit-span
// setGhost/commit flow with the live road actions.
export function roadToolsPanel(): RoadToolsPanel | null {
  return roadTool;
}

export function mountRoadToolsPanel(): RoadToolsPanel | null {
  const root = document.getElementById('road-modes');
  if (!root) return null;
  if (!roadTool) {
    roadTool = createRoadToolsPanel({
      onMode: (mode) => applyRoadPanelMode(mode, true),
    });
  }
  if (roadToolRoot !== root) {
    roadTool.mount(root);
    roadToolRoot = root;
  }
  syncRoadPanelMode();
  return roadTool;
}

function syncRoadPanelMode(clearGhost = false): void {
  if (!roadTool) return;
  if (roadTool.getMode() !== roadToolMode) roadTool.setMode(roadToolMode);
  if (clearGhost) roadTool.setGhost(null, null, null);
}

function applyRoadPanelMode(mode: RoadToolMode, notify: boolean): void {
  if (!isRoadToolMode(mode)) return;
  const changed = roadToolMode !== mode;
  roadToolMode = mode;
  if (mode !== 'road' && roadMode !== 'build') {
    roadMode = 'build';
    deps.hud.setRoadMode('build');
  }
  if (changed) {
    resetRoadLine();
    syncRoadPanelMode(true);
  }
  deps.refreshVisual();
  if (notify && changed) {
    const info = ROAD_TOOL_INFO[mode];
    deps.hud.toast(`${info.label}: ${info.hint}`, 'info');
    if (deps.cursorActive()) deps.announceCursor();
  }
}

export function roadPreview(): RoadPreview | null {
  if (tool !== 'road' || !roadAnchor || !hoverTile) return null;
  if (roadToolMode !== 'road') {
    if (roadTool && roadTool.getMode() !== roadToolMode) syncRoadPanelMode();
    const preview = roadTool
      ? roadTool.setGhost(deps.sim.state, roadAnchor, hoverTile)
      : previewRoadTool(deps.sim.state, roadToolMode, roadAnchor, hoverTile);
    if (!preview) return null;
    const info = ROAD_TOOL_INFO[preview.mode];
    const tiles = preview.tiles ? preview.tiles.map((tile) => ({ x: tile.x, y: tile.y })) : [];
    const message = preview.ok
      ? `${info.label} ready: ${formatMoney(preview.cost ?? 0)}. Click the end tile (or release) to build. Esc cancels.`
      : preview.error ?? `Cannot build this ${info.label.toLowerCase()}.`;
    return { tiles, valid: preview.ok, message };
  }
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
  // UI-084: live road actions for ramp, bridge and tunnel spans. SimActions.buildRoadLine
  // keeps the structure checks, roadBuilt event and truck replanning in the live path; the
  // simulation host bumps graphVersion so bridge and tunnel builds replan trucks too.
  roadActions = createRoadToolActions(deps.sim.state, {
    buildRoadLine: deps.actions.buildRoadLine,
    host: deps.sim,
  });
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
  mountRoadToolsPanel();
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
}

function resetRoadLine(): void {
  roadAnchor = null;
  roadPressing = false;
  roadPressStart = null;
  roadDragging = false;
}

export function setTool(next: Tool): void {
  const hud = deps.hud;
  if (next === 'buytruck') {
    clearActiveDealer();
    if (tool !== 'buytruck') {
      resetRoadLine();
      if (roadToolMode !== 'road') syncRoadPanelMode(true);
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
  if (roadToolMode !== 'road') syncRoadPanelMode(true);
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
  if (tool !== 'road' || (roadMode === mode && roadToolMode === 'road')) return;
  const leavingSpanMode = roadToolMode !== 'road';
  roadMode = mode;
  if (leavingSpanMode) {
    roadToolMode = 'road';
    resetRoadLine();
    syncRoadPanelMode(true);
  }
  deps.hud.setRoadMode(roadMode);
  deps.refreshVisual();
  if (deps.cursorActive()) deps.announceCursor();
}

export function setRoadModeFromHud(mode: RoadMode): void {
  if (roadMode === mode && roadToolMode === 'road') return;
  roadMode = mode;
  roadToolMode = 'road';
  resetRoadLine();
  syncRoadPanelMode(true);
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

// UI-084: ramp, bridge and tunnel spans commit through the RoadToolsPanel explicit-span
// commit with the live road actions. Straight Road and Remove keep the legacy flow above.
function commitRoadSpan(from: TileCoord, to: TileCoord): ToolResult {
  const { sim, hud } = deps;
  if (!roadActions) {
    const message = 'Road build actions are not available.';
    hud.toast(message, 'error');
    deps.refreshVisual();
    return { ok: false, message };
  }
  const mode = roadToolMode;
  const info = ROAD_TOOL_INFO[mode];
  if (roadTool && roadTool.getMode() !== mode) syncRoadPanelMode();
  const res: RoadToolApplyResult = roadTool
    ? roadTool.commit(sim.state, from, to, roadActions)
    : applyRoadTool(sim.state, mode, from, to, roadActions);
  if (!res.ok) {
    const message = res.error ?? `Cannot build this ${info.label.toLowerCase()}.`;
    if (res.error) hud.toast(res.error, 'error');
    deps.refreshVisual();
    return { ok: false, message };
  }
  const message = `Built ${info.label.toLowerCase()} for ${formatMoney(res.cost ?? 0)}.`;
  hud.toast(message, 'info');
  deps.refreshVisual();
  return { ok: true, message };
}

function commitRoad(from: TileCoord, to: TileCoord): ToolResult {
  return roadToolMode === 'road' ? commitRoadLine(from, to) : commitRoadSpan(from, to);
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
  if (tool === 'road') {
    if (roadAnchor) {
      const start = roadAnchor;
      roadAnchor = null;
      roadPressing = false;
      roadPressStart = null;
      roadDragging = false;
      return commitRoad(start, tile);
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
    commitRoad(start, end);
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
  if (tool === 'road') {
    if (roadAnchor && !roadPressing) {
      // Second click of the click-click flow.
      const start = roadAnchor;
      roadAnchor = null;
      commitRoad(start, tile);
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
    if (roadToolMode !== 'road') syncRoadPanelMode(true);
    deps.refreshVisual();
    if (deps.cursorActive()) deps.announceCursor('Road line cancelled.');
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
  roadToolMode = 'road';
  syncRoadPanelMode(true);
  orientation = 0;
  tool = 'view';
  railAnchor = null;
  createBuildToolsForState();
}

export function clearBuildToolsForQuit(): void {
  hoverTile = null;
  lastPointer = null;
  roadAnchor = null;
  syncRoadPanelMode(true);
  clearBuildToolTransient();
}
