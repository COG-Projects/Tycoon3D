import { COSTS } from '../../data/costs';
import type { ActionResult, GameState, TileCoord } from '../types';
import { SLOPE_RULES } from '../world/slopes';
import { buildBridge, checkBridge } from './bridges';
import { buildTunnel, checkTunnel } from './tunnels';

// RD-012 road build tools. Plain TypeScript, no Three.js.
//
// One pure tool model for the four road build modes: road, ramp, bridge and tunnel.
// The tool state holds the mode and the first clicked tile. A second click completes the
// span. previewRoadTool returns the ghost cost, validity and a clear reason before the
// player clicks. applyRoadTool runs the same preview and then calls the matching action
// (buildRoadLine for road and ramp, buildBridge for bridge, buildTunnel for tunnel).
//
// Ramp mode builds a grade-aware road line: every step between two neighbor tiles may
// rise or fall by at most SLOPE_RULES.maxRoadGrade height levels, and the line must
// change height at least once. Bridge and tunnel modes reuse the RD-003 and RD-004
// check rules for span, grade and cost.

export type RoadToolMode = 'road' | 'ramp' | 'bridge' | 'tunnel';

export const ROAD_TOOL_MODES: readonly RoadToolMode[] = Object.freeze([
  'road',
  'ramp',
  'bridge',
  'tunnel',
]);

export type RoadToolActionName = 'buildRoadLine' | 'buildBridge' | 'buildTunnel';

export interface RoadToolInfo {
  readonly mode: RoadToolMode;
  readonly label: string;
  readonly hint: string;
  readonly action: RoadToolActionName;
}

export const ROAD_TOOL_INFO: Readonly<Record<RoadToolMode, RoadToolInfo>> = Object.freeze({
  road: Object.freeze({
    mode: 'road',
    label: 'Road',
    hint: 'Click a start tile, then an end tile. The line is straight and locked to one axis.',
    action: 'buildRoadLine',
  }),
  ramp: Object.freeze({
    mode: 'ramp',
    label: 'Ramp',
    hint: 'Click a start tile, then an end tile. Each step may climb or fall by one height level.',
    action: 'buildRoadLine',
  }),
  bridge: Object.freeze({
    mode: 'bridge',
    label: 'Bridge',
    hint: 'Click two road ends on land. The bridge crosses water or low ground in a straight line.',
    action: 'buildBridge',
  }),
  tunnel: Object.freeze({
    mode: 'tunnel',
    label: 'Tunnel',
    hint: 'Click two road portals on land. The tunnel passes straight through a hill.',
    action: 'buildTunnel',
  }),
});

export interface RoadToolState {
  readonly mode: RoadToolMode;
  readonly from: TileCoord | null;
}

export interface RoadToolPick {
  readonly state: RoadToolState;
  readonly from: TileCoord | null;
  readonly to: TileCoord | null;
  readonly complete: boolean;
}

export interface RoadToolPreview {
  readonly ok: boolean;
  readonly mode: RoadToolMode;
  readonly action: RoadToolActionName;
  readonly error?: string;
  readonly from?: TileCoord;
  readonly to?: TileCoord;
  readonly cost?: number;
  // Road or ramp line tiles, bridge gap tiles or tunnel interior tiles.
  readonly tiles?: readonly TileCoord[];
}

export interface RoadToolActions {
  buildRoadLine(from: TileCoord, to: TileCoord): ActionResult;
  buildBridge?(from: TileCoord, to: TileCoord): ActionResult;
  buildTunnel?(from: TileCoord, to: TileCoord): ActionResult;
}

export interface RoadToolApplyResult extends ActionResult {
  readonly mode: RoadToolMode;
  readonly cost?: number;
}

export function isRoadToolMode(value: unknown): value is RoadToolMode {
  return typeof value === 'string' && (ROAD_TOOL_MODES as readonly string[]).includes(value);
}

export function createRoadToolState(mode: RoadToolMode = 'road'): RoadToolState {
  return Object.freeze({ mode: isRoadToolMode(mode) ? mode : 'road', from: null });
}

// Change the mode. A mode change cancels a pending start tile.
export function setRoadToolMode(state: RoadToolState, mode: RoadToolMode): RoadToolState {
  const next = isRoadToolMode(mode) ? mode : state.mode;
  if (next === state.mode && state.from === null) return state;
  return Object.freeze({ mode: next, from: null });
}

export function cancelRoadTool(state: RoadToolState): RoadToolState {
  if (state.from === null) return state;
  return Object.freeze({ mode: state.mode, from: null });
}

function copyTile(tile: TileCoord): TileCoord {
  return Object.freeze({ x: tile.x, y: tile.y });
}

function isTile(value: unknown): value is TileCoord {
  if (!value || typeof value !== 'object') return false;
  const tile = value as { x?: unknown; y?: unknown };
  return (
    typeof tile.x === 'number' &&
    typeof tile.y === 'number' &&
    Number.isInteger(tile.x) &&
    Number.isInteger(tile.y)
  );
}

// Pick one tile. The first pick sets the start tile. The second pick completes the span
// and clears the start tile for the next span. An invalid tile leaves the state as is.
export function pickRoadToolTile(state: RoadToolState, tile: TileCoord): RoadToolPick {
  if (!isTile(tile)) {
    return { state, from: state.from, to: null, complete: false };
  }
  if (state.from === null) {
    const next = Object.freeze({ mode: state.mode, from: copyTile(tile) });
    return { state: next, from: next.from, to: null, complete: false };
  }
  const from = state.from;
  const next = Object.freeze({ mode: state.mode, from: null });
  return { state: next, from, to: copyTile(tile), complete: true };
}

// Axis-locked line of tiles from (from) to the tile on the stronger axis of (to).
// Same rule as the road line action.
export function roadToolLineTiles(from: TileCoord, to: TileCoord): TileCoord[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  const tiles: TileCoord[] = [];
  if (horizontal) {
    const step = dx >= 0 ? 1 : -1;
    for (let x = from.x; ; x += step) {
      tiles.push({ x, y: from.y });
      if (x === to.x) break;
    }
  } else {
    const step = dy >= 0 ? 1 : -1;
    for (let y = from.y; ; y += step) {
      tiles.push({ x: from.x, y });
      if (y === to.y) break;
    }
  }
  return tiles;
}

function fail(mode: RoadToolMode, error: string): RoadToolPreview {
  return Object.freeze({ ok: false, mode, action: ROAD_TOOL_INFO[mode].action, error });
}

function validTerrain(state: GameState): boolean {
  if (!state || typeof state !== 'object') return false;
  const size = state.mapSize;
  if (!Number.isInteger(size) || size < 1) return false;
  if (!Array.isArray(state.heights) || state.heights.length < size * size) return false;
  if (!Array.isArray(state.roads) || state.roads.length < size * size) return false;
  return true;
}

function heightAt(state: GameState, x: number, y: number): number {
  return state.heights[y * state.mapSize + x];
}

function hasRoad(state: GameState, x: number, y: number): boolean {
  return state.roads[y * state.mapSize + x] === true;
}

function checkRoadLinePreview(
  state: GameState,
  mode: RoadToolMode,
  from: TileCoord,
  to: TileCoord,
): RoadToolPreview {
  const size = state.mapSize;
  if (!isTile(from) || !isTile(to)) return fail(mode, 'Road ends must be on the map.');
  for (const tile of [from, to]) {
    if (tile.x < 0 || tile.y < 0 || tile.x >= size || tile.y >= size) {
      return fail(mode, 'Road ends must be on the map.');
    }
  }
  const tiles = roadToolLineTiles(from, to);
  for (const tile of tiles) {
    if (tile.x < 0 || tile.y < 0 || tile.x >= size || tile.y >= size) {
      return fail(mode, 'Road ends must be on the map.');
    }
    const height = heightAt(state, tile.x, tile.y);
    if (typeof height !== 'number' || !Number.isFinite(height)) {
      return fail(mode, 'Invalid terrain state.');
    }
    if (height <= SLOPE_RULES.waterHeight) return fail(mode, 'Cannot build on water.');
    if (hasRoad(state, tile.x, tile.y)) return fail(mode, 'There is already a road here.');
  }
  if (mode === 'ramp') {
    let changed = false;
    for (let i = 1; i < tiles.length; i++) {
      const a = heightAt(state, tiles[i - 1].x, tiles[i - 1].y);
      const b = heightAt(state, tiles[i].x, tiles[i].y);
      const step = Math.abs(b - a);
      if (step > SLOPE_RULES.maxRoadGrade) {
        return fail(mode, 'Ramp is too steep: one height step per tile is the limit.');
      }
      if (step > 0) changed = true;
    }
    if (!changed) return fail(mode, 'Ramp needs a height change. Use road mode for flat ground.');
  }
  const cost = tiles.length * COSTS.roadPerTile;
  if (typeof state.money !== 'number' || !Number.isFinite(state.money) || state.money < cost) {
    return fail(mode, 'Not enough money for this road.');
  }
  return Object.freeze({
    ok: true,
    mode,
    action: 'buildRoadLine',
    from: copyTile(from),
    to: copyTile(to),
    cost,
    tiles: Object.freeze(tiles.map(copyTile)),
  });
}

// Ghost preview for one span: cost, validity and a clear reason when the span is invalid.
export function previewRoadTool(
  state: GameState,
  mode: RoadToolMode,
  from: TileCoord,
  to: TileCoord,
): RoadToolPreview {
  if (!isRoadToolMode(mode)) return fail('road', 'Unknown road build mode.');
  if (!validTerrain(state)) return fail(mode, 'Invalid terrain state.');
  if (mode === 'road' || mode === 'ramp') return checkRoadLinePreview(state, mode, from, to);
  if (mode === 'bridge') {
    const checked = checkBridge(state, from, to);
    if (!checked.ok) return fail(mode, checked.error ?? 'Cannot build this bridge.');
    const cost = checked.cost ?? 0;
    if (typeof state.money !== 'number' || !Number.isFinite(state.money) || state.money < cost) {
      return fail(mode, 'Not enough money for this bridge.');
    }
    return Object.freeze({
      ok: true,
      mode,
      action: 'buildBridge',
      from: checked.from ? copyTile(checked.from) : copyTile(from),
      to: checked.to ? copyTile(checked.to) : copyTile(to),
      cost,
      tiles: Object.freeze((checked.gapTiles ?? []).map(copyTile)),
    });
  }
  const checked = checkTunnel(state, from, to);
  if (!checked.ok) return fail(mode, checked.error ?? 'Cannot build this tunnel.');
  const cost = checked.cost ?? 0;
  if (typeof state.money !== 'number' || !Number.isFinite(state.money) || state.money < cost) {
    return fail(mode, 'Not enough money for this tunnel.');
  }
  return Object.freeze({
    ok: true,
    mode,
    action: 'buildTunnel',
    from: checked.from ? copyTile(checked.from) : copyTile(from),
    to: checked.to ? copyTile(checked.to) : copyTile(to),
    cost,
    tiles: Object.freeze((checked.interiorTiles ?? []).map(copyTile)),
  });
}

// Validate the span with the same preview, then call the matching action.
export function applyRoadTool(
  state: GameState,
  mode: RoadToolMode,
  from: TileCoord,
  to: TileCoord,
  actions: RoadToolActions,
): RoadToolApplyResult {
  const preview = previewRoadTool(state, mode, from, to);
  if (!preview.ok) {
    return Object.freeze({ ok: false, mode: preview.mode, error: preview.error });
  }
  if (!actions || typeof actions !== 'object') {
    return Object.freeze({ ok: false, mode, error: 'Road build actions are not available.' });
  }
  let result: ActionResult;
  if (preview.action === 'buildRoadLine') {
    result = actions.buildRoadLine(from, to);
  } else if (preview.action === 'buildBridge') {
    if (typeof actions.buildBridge !== 'function') {
      return Object.freeze({ ok: false, mode, error: 'Bridge building is not available.' });
    }
    result = actions.buildBridge(from, to);
  } else {
    if (typeof actions.buildTunnel !== 'function') {
      return Object.freeze({ ok: false, mode, error: 'Tunnel building is not available.' });
    }
    result = actions.buildTunnel(from, to);
  }
  if (!result || !result.ok) {
    return Object.freeze({
      ok: false,
      mode,
      error: result?.error ?? 'Cannot build this road.',
    });
  }
  return Object.freeze({ ok: true, mode, cost: preview.cost });
}

// --- Live state callbacks ---

// Version counters that a live caller (for example the Simulation facade) exposes so the
// renderer and fleet replanning pick up a finished build.
export interface RoadToolVersionHost {
  roadVersion: number;
  graphVersion: number;
}

export interface RoadToolActionOptions {
  // Live road-line action (for example SimActions.buildRoadLine), which also runs the
  // structure checks, bumps the sim versions and emits the roadBuilt event. When omitted,
  // the default state-only builder runs for headless callers and bumps host.roadVersion
  // and host.graphVersion.
  buildRoadLine?: (from: TileCoord, to: TileCoord) => ActionResult;
  // Version counters bumped after a successful bridge or tunnel build.
  host?: RoadToolVersionHost;
}

// State-only straight road line builder. It reuses the road preview checks so the rules
// and error text stay in one place, then writes the line and deducts the cost once.
function buildStateRoadLine(state: GameState, from: TileCoord, to: TileCoord): ActionResult {
  const preview = checkRoadLinePreview(state, 'road', from, to);
  if (!preview.ok) return { ok: false, error: preview.error ?? 'Cannot build this road.' };
  const tiles = preview.tiles ?? [];
  const cost = preview.cost ?? 0;
  const size = state.mapSize;
  for (const tile of tiles) state.roads[tile.y * size + tile.x] = true;
  state.money -= cost;
  state.buildSpend =
    (typeof state.buildSpend === 'number' && Number.isFinite(state.buildSpend) ? state.buildSpend : 0) +
    cost;
  return { ok: true };
}

// Build tool callbacks for a live or headless game state. Road and ramp spans run the
// straight road line builder, bridge and tunnel spans reuse the RD-003 and RD-004 builders.
// The callbacks change the state only when applyRoadTool has already accepted the span.
// Live callers should pass SimActions.buildRoadLine as buildRoadLine so the full road
// checks, roadBuilt event and truck replanning stay in the live path.
export function createRoadToolActions(
  state: GameState,
  options: RoadToolActionOptions = {},
): RoadToolActions {
  const host = options.host;
  const customRoadLine = options.buildRoadLine;
  return {
    buildRoadLine(from: TileCoord, to: TileCoord): ActionResult {
      if (customRoadLine) return customRoadLine(from, to);
      const result = buildStateRoadLine(state, from, to);
      if (result.ok && host) {
        host.roadVersion += 1;
        host.graphVersion += 1;
      }
      return result;
    },
    buildBridge(from: TileCoord, to: TileCoord): ActionResult {
      const result = buildBridge(state, from, to);
      if (result.ok && host) host.graphVersion += 1;
      return result;
    },
    buildTunnel(from: TileCoord, to: TileCoord): ActionResult {
      const result = buildTunnel(state, from, to);
      if (result.ok && host) host.graphVersion += 1;
      return result;
    },
  };
}
