import type { ActionResult, GameState, TileCoord } from '../types';
import { SLOPE_RULES, readTileSlope, slopeToGrade, getTileHeight } from '../world/slopes';
import { assignRailBlocks, sanitizeRailSignals, type RailSignal } from './signals';

export type { RailSignal } from './signals';

// RD-016 rail track graph. Plain TypeScript, no Three.js.
//
// Rail track lives on the optional state.rail field as
// { version: 1, graphVersion, tiles: [{ x, y, height, grade, cost, blockId }] }.
// Blocks are automatic: connected rail tiles form one block. Each tile stores its block id,
// and every directed rail edge carries both tile heights, the height delta, grade points,
// traversal cost and block id. Build and remove actions check money, terrain, water and the
// rail grade limit; every change recomputes the blocks and bumps graphVersion so path
// caches and block occupancy see the new graph.

export const RAIL_RULES = Object.freeze({
  version: 1,
  // Highest tile slope in height levels (grade points) a rail tile may be built on.
  maxGrade: 2,
  // Flat build cost per tile plus a cost per grade point.
  baseCost: 80,
  gradeCost: 30,
  // Longest straight line a single build or remove action accepts.
  maxLineLength: 128,
});

export const RAIL_GRAPH_RULES = Object.freeze({
  baseEdgeCost: 1,
  // Each grade point adds this much traversal cost to an uphill or downhill edge.
  slopeCostPerGrade: 2,
});

export type RailDirection = 'north' | 'east' | 'south' | 'west';

export interface RailTile {
  x: number;
  y: number;
  height: number;
  grade: number;
  cost: number;
  blockId: number;
}

export interface RailBlock {
  readonly id: number;
  readonly tiles: readonly RailTile[];
}

export interface RailEdge {
  readonly from: Readonly<TileCoord>;
  readonly to: Readonly<TileCoord>;
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly direction: RailDirection;
  readonly fromHeight: number;
  readonly toHeight: number;
  readonly heightDelta: number;
  readonly slope: number;
  readonly grade: number;
  readonly limit: number;
  readonly ok: boolean;
  readonly cost: number;
  readonly blockId: number;
}

export interface RailNetworkState {
  version: 1;
  graphVersion: number;
  tiles: RailTile[];
  // RD-026 optional signal tiles. Missing or empty keeps whole-group automatic blocks.
  signals?: RailSignal[];
}

export interface ReadonlyRailTile {
  readonly x: number;
  readonly y: number;
  readonly height: number;
  readonly grade: number;
  readonly cost: number;
  readonly blockId: number;
}

declare module '../types' {
  interface GameState {
    rail?: RailNetworkState;
  }
}

export interface RailCheck {
  readonly ok: boolean;
  readonly error?: string;
  readonly height?: number;
  readonly grade?: number;
  readonly cost?: number;
}

export interface RailLinePlan {
  readonly ok: boolean;
  readonly error?: string;
  readonly tiles: readonly TileCoord[];
  readonly cost: number;
}

export interface RailBuildResult extends ActionResult {
  readonly tiles?: readonly Readonly<TileCoord>[];
  readonly cost?: number;
}

export interface RailRemoveResult extends ActionResult {
  readonly removed: number;
}

export interface RailGraph {
  readonly mapSize: number;
  readonly graphVersion: number;
  readonly tiles: readonly RailTile[];
  readonly edges: readonly RailEdge[];
  readonly blocks: readonly RailBlock[];
  readonly signals: readonly Readonly<RailSignal>[];
  signalAt(x: number, y: number): Readonly<RailSignal> | null;
  tileAt(x: number, y: number): RailTile | null;
  hasRail(x: number, y: number): boolean;
  edgesFrom(index: number): readonly RailEdge[];
  neighbors(index: number): readonly number[];
  edgeBetween(fromIndex: number, toIndex: number): RailEdge | null;
  blockAt(x: number, y: number): number;
  blockById(id: number): RailBlock | null;
}

export interface RailGraphSource {
  readonly mapSize: number;
  readonly heights: readonly number[];
  readonly rail?: RailNetworkState;
  readonly roads?: ArrayLike<boolean>;
}

const DIRECTIONS: ReadonlyArray<{
  readonly name: RailDirection;
  readonly dx: number;
  readonly dy: number;
}> = [
  { name: 'north', dx: 0, dy: -1 },
  { name: 'east', dx: 1, dy: 0 },
  { name: 'south', dx: 0, dy: 1 },
  { name: 'west', dx: -1, dy: 0 },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function fail(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

function validTerrain(state: RailGraphSource | null | undefined): state is RailGraphSource {
  if (!state || typeof state !== 'object') return false;
  const size = state.mapSize;
  if (!Number.isInteger(size) || size < 1) return false;
  const count = size * size;
  if (!Array.isArray(state.heights) && !ArrayBuffer.isView(state.heights)) return false;
  return state.heights.length === count;
}

function freezeCoord(x: number, y: number): Readonly<TileCoord> {
  return Object.freeze({ x, y });
}

function freezeTile(tile: ReadonlyRailTile): ReadonlyRailTile {
  return Object.freeze({
    x: tile.x,
    y: tile.y,
    height: tile.height,
    grade: tile.grade,
    cost: tile.cost,
    blockId: tile.blockId,
  });
}

function freezeSignal(signal: RailSignal): Readonly<RailSignal> {
  return Object.freeze({
    x: signal.x,
    y: signal.y,
    dir: signal.dir,
    oneWay: signal.oneWay,
  });
}

function freezeNetwork(network: RailNetworkState): RailNetworkState {
  const frozen: RailNetworkState = {
    version: 1 as const,
    graphVersion: network.graphVersion,
    tiles: Object.freeze(network.tiles.map(freezeTile)) as RailTile[],
  };
  if (network.signals !== undefined) {
    frozen.signals = Object.freeze(network.signals.map(freezeSignal)) as RailSignal[];
  }
  return Object.freeze(frozen);
}

// Whole-number cost of one rail tile at a grade. Negative and bad grades count as 0.
export function railTileCost(grade: number): number {
  const safe = isFiniteNumber(grade) ? Math.max(0, Math.floor(grade)) : 0;
  return RAIL_RULES.baseCost + RAIL_RULES.gradeCost * safe;
}

// Straight horizontal or vertical line of tiles from -> to, inclusive. Bad or diagonal
// coordinates give an empty list.
export function railLineTiles(from: TileCoord, to: TileCoord): TileCoord[] {
  if (!isRecord(from) || !isRecord(to)) return [];
  if (!isWhole(from.x) || !isWhole(from.y) || !isWhole(to.x) || !isWhole(to.y)) return [];
  if (from.x !== to.x && from.y !== to.y) return [];
  const dx = Math.sign(to.x - from.x);
  const dy = Math.sign(to.y - from.y);
  const steps = Math.abs(to.x - from.x) + Math.abs(to.y - from.y);
  if (steps + 1 > RAIL_RULES.maxLineLength) return [];
  const tiles: TileCoord[] = [];
  for (let i = 0; i <= steps; i++) {
    tiles.push({ x: from.x + dx * i, y: from.y + dy * i });
  }
  return tiles;
}

// Recompute block ids in deterministic order: automatic whole-tile groups when there are
// no signals, or signal-split blocks when signals are present.
function assignBlocks(
  tiles: readonly RailTile[],
  size: number,
  signals: readonly RailSignal[] = [],
): { tiles: RailTile[]; blocks: RailBlock[] } {
  return assignRailBlocks(tiles, size, signals);
}

// Lenient read for load and tests: returns a frozen copy with recomputed block ids, or
// null when the value is not rail state. With mapSize/heights, invalid tiles are dropped.
// Optional signal tiles are sanitized individually; bad signals are dropped.
export function sanitizeRailState(
  raw: unknown,
  mapSize?: number,
  heights?: readonly number[],
  roads?: ArrayLike<boolean>,
): RailNetworkState | null {
  if (!isRecord(raw) || raw.version !== 1) return null;
  if (!Array.isArray(raw.tiles)) return null;
  const hasSignalsField = Object.prototype.hasOwnProperty.call(raw, 'signals');
  const graphVersion = isWhole(raw.graphVersion) && raw.graphVersion >= 0 ? raw.graphVersion : 0;
  const checkedSize =
    typeof mapSize === 'number' && Number.isInteger(mapSize) && mapSize >= 1 ? mapSize : null;
  const hasHeights =
    heights !== undefined && checkedSize !== null && heights.length === checkedSize * checkedSize;
  const seen = new Set<string>();
  const tiles: RailTile[] = [];
  for (const entry of raw.tiles) {
    if (!isRecord(entry)) continue;
    if (!isWhole(entry.x) || !isWhole(entry.y)) continue;
    if (!isFiniteNumber(entry.height) || !isWhole(entry.grade) || !isFiniteNumber(entry.cost)) continue;
    if (entry.grade < 0 || entry.grade > RAIL_RULES.maxGrade || entry.cost < 0) continue;
    const x = entry.x;
    const y = entry.y;
    if (checkedSize !== null) {
      if (x < 0 || y < 0 || x >= checkedSize || y >= checkedSize) continue;
      if (hasHeights) {
        const terrainHeight = (heights as readonly number[])[y * checkedSize + x];
        if (!isFiniteNumber(terrainHeight) || terrainHeight <= SLOPE_RULES.waterHeight) continue;
        if (entry.height !== terrainHeight) continue;
      }
    }
    const key = `${x},${y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    tiles.push({
      x,
      y,
      height: entry.height,
      grade: entry.grade,
      cost: entry.cost,
      blockId: 0,
    });
  }
  if (tiles.length === 0) {
    const empty: RailNetworkState = { version: 1, graphVersion, tiles: [] };
    if (hasSignalsField) empty.signals = [];
    return freezeNetwork(empty);
  }
  // Without a map size, use the bounding extent of the tiles for block assignment.
  const extent =
    checkedSize ??
    tiles.reduce((max, tile) => Math.max(max, tile.x + 1, tile.y + 1), 1);
  const signals = hasSignalsField
    ? sanitizeRailSignals(raw.signals, tiles, {
        mapSize: checkedSize ?? undefined,
        roads,
      })
    : [];
  const { tiles: assigned } = assignBlocks(tiles, extent, signals);
  const clean: RailNetworkState = { version: 1, graphVersion, tiles: assigned };
  if (hasSignalsField) clean.signals = signals;
  return freezeNetwork(clean);
}

export function isRailState(value: unknown, mapSize?: number): value is RailNetworkState {
  const checked = sanitizeRailState(value, mapSize);
  if (!checked) return false;
  if (mapSize === undefined) return true;
  const raw = value as RailNetworkState;
  return Array.isArray(raw.tiles) && raw.tiles.length === checked.tiles.length;
}

// Read one tile's terrain and cost for rail placement.
export function checkRailTile(state: RailGraphSource, x: number, y: number): RailCheck {
  if (!validTerrain(state)) return fail('Invalid terrain state.');
  if (!isWhole(x) || !isWhole(y)) return fail('Rail tile must be on the map.');
  const size = state.mapSize;
  if (x < 0 || y < 0 || x >= size || y >= size) return fail('Rail tile must be on the map.');
  const slope = readTileSlope(state.heights, size, x, y);
  if (!slope) return fail('Invalid terrain state.');
  if (slope.height <= SLOPE_RULES.waterHeight) return fail('Cannot build rail on water.');
  if (slope.grade > RAIL_RULES.maxGrade) return fail('Grade too steep for rail.');
  const existing =
    Array.isArray(state.rail?.tiles) &&
    state.rail.tiles.some((tile) => tile.x === x && tile.y === y);
  if (existing) return fail('Rail track already exists here.');
  const grade = slopeToGrade(slope.slope);
  return Object.freeze({
    ok: true,
    height: slope.height,
    grade,
    cost: railTileCost(grade),
  });
}

// Plan a straight rail line: terrain, duplicates and total cost. Does not change state.
export function checkRailLine(
  state: RailGraphSource,
  from: TileCoord,
  to: TileCoord,
): RailLinePlan {
  if (!validTerrain(state)) {
    return Object.freeze({ ok: false, error: 'Invalid terrain state.', tiles: [], cost: 0 });
  }
  if (!isRecord(from) || !isRecord(to)) {
    return Object.freeze({ ok: false, error: 'Rail tile must be on the map.', tiles: [], cost: 0 });
  }
  if (from.x !== to.x && from.y !== to.y) {
    return Object.freeze({
      ok: false,
      error: 'Rail lines must run in a straight line along one axis.',
      tiles: [],
      cost: 0,
    });
  }
  const tiles = railLineTiles(from, to);
  if (tiles.length === 0) {
    return Object.freeze({
      ok: false,
      error: 'Rail line is empty or too long.',
      tiles: [],
      cost: 0,
    });
  }
  let cost = 0;
  const placed: TileCoord[] = [];
  for (const tile of tiles) {
    const checked = checkRailTile(state, tile.x, tile.y);
    if (!checked.ok) {
      return Object.freeze({
        ok: false,
        error: checked.error ?? 'Cannot build rail here.',
        tiles: Object.freeze(tiles.map((entry) => Object.freeze({ x: entry.x, y: entry.y }))),
        cost: 0,
      });
    }
    // A line must not repeat tiles; duplicate detection within the line itself.
    if (placed.some((entry) => entry.x === tile.x && entry.y === tile.y)) {
      return Object.freeze({
        ok: false,
        error: 'Rail track already exists here.',
        tiles: Object.freeze(placed.map((entry) => Object.freeze({ x: entry.x, y: entry.y }))),
        cost: 0,
      });
    }
    placed.push(tile);
    cost += checked.cost ?? railTileCost(checked.grade ?? 0);
  }
  return Object.freeze({
    ok: true,
    tiles: Object.freeze(tiles.map((tile) => Object.freeze({ x: tile.x, y: tile.y }))),
    cost,
  });
}

function ensureRailState(state: GameState): RailNetworkState {
  const raw = state.rail;
  if (
    isRecord(raw) &&
    raw.version === 1 &&
    Array.isArray(raw.tiles) &&
    isWhole(raw.graphVersion)
  ) {
    return raw as unknown as RailNetworkState;
  }
  const fresh: RailNetworkState = { version: 1, graphVersion: 0, tiles: [] };
  state.rail = fresh;
  return fresh;
}

function rebuildRailState(state: GameState, rail: RailNetworkState): void {
  const size = state.mapSize;
  const signals = sanitizeRailSignals(rail.signals, rail.tiles, {
    mapSize: size,
    roads: state.roads,
  });
  const { tiles } = assignBlocks(rail.tiles, size, signals);
  rail.tiles = tiles;
  if (signals.length > 0) {
    rail.signals = signals.map((signal) => ({ ...signal }));
  } else {
    delete rail.signals;
  }
  rail.graphVersion += 1;
  state.rail = rail;
}

function tileFor(state: RailGraphSource, x: number, y: number, grade: number): RailTile {
  const height = getTileHeight(state.heights, state.mapSize, x, y) ?? 1;
  return {
    x,
    y,
    height,
    grade,
    cost: railTileCost(grade),
    blockId: 0,
  };
}

// Build one rail tile. Checks terrain, water, grade limit, duplicates and money.
export function buildRailTile(state: GameState, x: number, y: number): RailBuildResult {
  const checked = checkRailTile(state, x, y);
  if (!checked.ok) return { ok: false, error: checked.error ?? 'Cannot build rail here.' };
  const cost = checked.cost ?? railTileCost(checked.grade ?? 0);
  if (!isFiniteNumber(state.money) || state.money < cost) {
    return { ok: false, error: 'Not enough money.' };
  }
  const rail = ensureRailState(state);
  rail.tiles.push(tileFor(state, x, y, checked.grade ?? 0));
  state.money -= cost;
  state.buildSpend = (isFiniteNumber(state.buildSpend) ? state.buildSpend : 0) + cost;
  rebuildRailState(state, rail);
  return Object.freeze({
    ok: true,
    cost,
    tiles: Object.freeze([freezeCoord(x, y)]),
  });
}

// Build a straight rail line atomically: all tiles must pass terrain and money checks.
export function buildRailLine(
  state: GameState,
  from: TileCoord,
  to: TileCoord,
): RailBuildResult {
  const plan = checkRailLine(state, from, to);
  if (!plan.ok) {
    return { ok: false, error: plan.error ?? 'Cannot build this rail line.' };
  }
  if (!isFiniteNumber(state.money) || state.money < plan.cost) {
    return { ok: false, error: 'Not enough money.' };
  }
  const rail = ensureRailState(state);
  for (const tile of plan.tiles) {
    const checked = checkRailTile(state, tile.x, tile.y);
    if (!checked.ok || checked.grade === undefined) {
      return { ok: false, error: checked.error ?? 'Cannot build rail here.' };
    }
    rail.tiles.push(tileFor(state, tile.x, tile.y, checked.grade));
  }
  state.money -= plan.cost;
  state.buildSpend = (isFiniteNumber(state.buildSpend) ? state.buildSpend : 0) + plan.cost;
  rebuildRailState(state, rail);
  return Object.freeze({ ok: true, cost: plan.cost, tiles: plan.tiles });
}

// Remove one rail tile. Removing a missing tile is a safe no-op.
export function removeRailTile(state: GameState, x: number, y: number): RailRemoveResult {
  if (!isWhole(x) || !isWhole(y)) {
    return { ok: false, error: 'Rail tile must be on the map.', removed: 0 };
  }
  if (!state || typeof state !== 'object') {
    return { ok: false, error: 'Invalid game state.', removed: 0 };
  }
  if (x < 0 || y < 0 || x >= state.mapSize || y >= state.mapSize) {
    return { ok: false, error: 'Rail tile must be on the map.', removed: 0 };
  }
  const rail = ensureRailState(state);
  const before = rail.tiles.length;
  rail.tiles = rail.tiles.filter((tile) => !(tile.x === x && tile.y === y));
  const removed = before - rail.tiles.length;
  if (removed > 0) rebuildRailState(state, rail);
  return { ok: true, removed };
}

// Remove all rail tiles on a straight line. Missing tiles in the line are skipped.
export function removeRailLine(
  state: GameState,
  from: TileCoord,
  to: TileCoord,
): RailRemoveResult {
  if (!isRecord(from) || !isRecord(to)) {
    return { ok: false, error: 'Rail tile must be on the map.', removed: 0 };
  }
  if (from.x !== to.x && from.y !== to.y) {
    return {
      ok: false,
      error: 'Rail lines must run in a straight line along one axis.',
      removed: 0,
    };
  }
  const tiles = railLineTiles(from, to);
  if (tiles.length === 0) {
    return { ok: false, error: 'Rail line is empty or too long.', removed: 0 };
  }
  for (const tile of tiles) {
    if (tile.x < 0 || tile.y < 0 || tile.x >= state.mapSize || tile.y >= state.mapSize) {
      return { ok: false, error: 'Rail tile must be on the map.', removed: 0 };
    }
  }
  const rail = ensureRailState(state);
  const before = rail.tiles.length;
  rail.tiles = rail.tiles.filter(
    (tile) => !tiles.some((entry) => entry.x === tile.x && entry.y === tile.y),
  );
  const removed = before - rail.tiles.length;
  if (removed > 0) rebuildRailState(state, rail);
  return { ok: true, removed };
}

export function bulldozeRailAt(state: GameState, x: number, y: number): RailRemoveResult {
  return removeRailTile(state, x, y);
}

// Read-only frozen list of rail tiles, sorted by index, with current block ids.
export function listRailTiles(
  state: Pick<GameState, 'mapSize' | 'rail'> | null | undefined,
): readonly ReadonlyRailTile[] {
  if (!state) return Object.freeze([]);
  const clean = sanitizeRailState(state.rail, state.mapSize);
  return clean ? Object.freeze(clean.tiles.map(freezeTile)) : Object.freeze([]);
}

// Build the rail graph view from a game state: tiles, directed edges and auto blocks.
export function getRailGraph(state: RailGraphSource): RailGraph {
  if (!validTerrain(state)) throw new Error('Invalid rail graph source.');
  const size = state.mapSize;
  const raw = state.rail;
  const graphVersion =
    isRecord(raw) && isWhole(raw.graphVersion) && raw.graphVersion >= 0 ? raw.graphVersion : 0;
  const clean = sanitizeRailState(raw, size, state.heights, state.roads);
  const tiles: RailTile[] = clean
    ? clean.tiles.map((tile) => ({
        x: tile.x,
        y: tile.y,
        height: tile.height,
        grade: tile.grade,
        cost: tile.cost,
        blockId: tile.blockId,
      }))
    : [];
  const signals: RailSignal[] = clean?.signals ? clean.signals.map((signal) => ({ ...signal })) : [];
  const { tiles: assignedTiles, blocks } = assignBlocks(tiles, size, signals);
  const byIndex = new Map<number, RailTile>();
  for (const tile of assignedTiles) byIndex.set(tile.y * size + tile.x, tile);
  const signalByIndex = new Map<number, RailSignal>();
  for (const signal of signals) signalByIndex.set(signal.y * size + signal.x, signal);
  const edges: RailEdge[] = [];
  const edgesByFrom = new Map<number, RailEdge[]>();
  const edgeByPair = new Map<string, RailEdge>();
  for (const tile of assignedTiles) {
    const fromIndex = tile.y * size + tile.x;
    for (const step of DIRECTIONS) {
      const nx = tile.x + step.dx;
      const ny = tile.y + step.dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const neighbor = byIndex.get(ny * size + nx);
      if (!neighbor) continue;
      // One-way signals only allow travel through their tile in the facing direction.
      const fromSignal = signalByIndex.get(fromIndex);
      if (fromSignal && fromSignal.oneWay && step.name !== fromSignal.dir) continue;
      const toSignal = signalByIndex.get(ny * size + nx);
      if (toSignal && toSignal.oneWay && step.name !== toSignal.dir) continue;
      const heightDelta = neighbor.height - tile.height;
      const slope = Math.abs(heightDelta);
      const grade = slopeToGrade(slope);
      const edge: RailEdge = Object.freeze({
        from: freezeCoord(tile.x, tile.y),
        to: freezeCoord(nx, ny),
        fromIndex,
        toIndex: ny * size + nx,
        direction: step.name,
        fromHeight: tile.height,
        toHeight: neighbor.height,
        heightDelta,
        slope,
        grade,
        limit: RAIL_RULES.maxGrade,
        ok: grade <= RAIL_RULES.maxGrade,
        cost: RAIL_GRAPH_RULES.baseEdgeCost + RAIL_GRAPH_RULES.slopeCostPerGrade * grade,
        // The directed edge enters the destination tile's block; this is the block a
        // signal protects and the block occupancy must check before crossing.
        blockId: neighbor.blockId,
      });
      edges.push(edge);
      const list = edgesByFrom.get(fromIndex);
      if (list) list.push(edge);
      else edgesByFrom.set(fromIndex, [edge]);
      edgeByPair.set(`${fromIndex}>${edge.toIndex}`, edge);
    }
  }
  const frozenTiles = Object.freeze(assignedTiles.map(freezeTile)) as readonly RailTile[];
  const frozenSignals = Object.freeze(signals.map(freezeSignal)) as readonly Readonly<RailSignal>[];
  const blockById = new Map<number, RailBlock>();
  for (const block of blocks) blockById.set(block.id, block);
  return {
    mapSize: size,
    graphVersion,
    tiles: frozenTiles,
    edges: Object.freeze(edges),
    blocks,
    signals: frozenSignals,
    signalAt(x: number, y: number): Readonly<RailSignal> | null {
      if (!isWhole(x) || !isWhole(y)) return null;
      return frozenSignals.find((signal) => signal.x === x && signal.y === y) ?? null;
    },
    tileAt(x: number, y: number): RailTile | null {
      if (!isWhole(x) || !isWhole(y)) return null;
      if (x < 0 || y < 0 || x >= size || y >= size) return null;
      const tile = byIndex.get(y * size + x);
      return tile ? freezeTile(tile) : null;
    },
    hasRail(x: number, y: number): boolean {
      if (!isWhole(x) || !isWhole(y)) return false;
      if (x < 0 || y < 0 || x >= size || y >= size) return false;
      return byIndex.has(y * size + x);
    },
    edgesFrom(index: number): readonly RailEdge[] {
      return edgesByFrom.get(index) ?? Object.freeze([]);
    },
    neighbors(index: number): readonly number[] {
      return Object.freeze((edgesByFrom.get(index) ?? []).map((edge) => edge.toIndex));
    },
    edgeBetween(fromIndex: number, toIndex: number): RailEdge | null {
      return edgeByPair.get(`${fromIndex}>${toIndex}`) ?? null;
    },
    blockAt(x: number, y: number): number {
      if (!isWhole(x) || !isWhole(y)) return 0;
      return byIndex.get(y * size + x)?.blockId ?? 0;
    },
    blockById(id: number): RailBlock | null {
      return blockById.get(id) ?? null;
    },
  };
}
