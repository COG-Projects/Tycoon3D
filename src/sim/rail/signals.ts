import type { RailBlock, RailDirection, RailTile } from './graph';
import type { GameState } from '../types';

// RD-026 rail signal tiles and automatic block splitting. Plain TypeScript, no Three.js.
//
// Rail state may carry optional signals: [{ x, y, dir, oneWay }]. Signals are placed on
// existing rail tiles. A signal splits the connected track at its tile: its tile joins the
// block in front of the signal (the `dir` side) and the edge behind the signal is a block
// boundary. With no signals the graph keeps its original whole-group automatic blocks.
// One-way signals only allow travel through their tile in the facing direction; two-way
// signals allow travel both ways while still splitting blocks.

export interface RailSignal {
  x: number;
  y: number;
  dir: RailDirection;
  oneWay: boolean;
}

export interface RailSignalCheck {
  readonly ok: boolean;
  readonly error?: string;
}

export interface RailSignalBuildResult extends RailSignalCheck {
  readonly signal?: Readonly<RailSignal>;
}

export interface RailSignalRemoveResult extends RailSignalCheck {
  readonly removed: number;
}

export interface RailSignalSanitizeOptions {
  readonly mapSize?: number;
  readonly roads?: ArrayLike<boolean>;
}

export interface RailBlockAssignment {
  readonly tiles: RailTile[];
  readonly blocks: RailBlock[];
}

export interface RailTileLike {
  readonly x: number;
  readonly y: number;
}

const DIRECTION_DELTAS: Readonly<Record<RailDirection, { readonly dx: number; readonly dy: number }>> = {
  north: { dx: 0, dy: -1 },
  east: { dx: 1, dy: 0 },
  south: { dx: 0, dy: 1 },
  west: { dx: -1, dy: 0 },
};

const NEIGHBOR_DELTAS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function validState(state: GameState | null | undefined): state is GameState {
  if (!state || typeof state !== 'object') return false;
  const size = state.mapSize;
  if (!Number.isInteger(size) || size < 1) return false;
  return true;
}

function hasRoad(state: Pick<GameState, 'roads' | 'mapSize'>, x: number, y: number): boolean {
  const roads = state.roads as unknown;
  if (!Array.isArray(roads) && !ArrayBuffer.isView(roads)) return false;
  const value = (roads as ArrayLike<unknown>)[y * state.mapSize + x];
  return value === true || value === 1;
}

function freezeTile(tile: RailTile): RailTile {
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

export function isRailSignalDirection(value: unknown): value is RailDirection {
  return value === 'north' || value === 'east' || value === 'south' || value === 'west';
}

function tileKey(x: number, y: number): string {
  return `${x},${y}`;
}

function neighborCount(
  tile: RailTileLike,
  present: ReadonlySet<string>,
): number {
  let count = 0;
  for (const [dx, dy] of NEIGHBOR_DELTAS) {
    if (present.has(tileKey(tile.x + dx, tile.y + dy))) count += 1;
  }
  return count;
}

// True when the signal faces the neighbor tile (the neighbor sits in the signal's dir).
function isFrontOf(signal: RailSignal, fromX: number, fromY: number, toX: number, toY: number): boolean {
  const delta = DIRECTION_DELTAS[signal.dir];
  return toX - fromX === delta.dx && toY - fromY === delta.dy;
}

// Keep only valid signals: rail tile coordinates, valid dir, boolean oneWay, not on a
// road crossing (when roads are supplied), not on a junction tile (degree > 2) and no
// duplicate signal tiles. Bad entries are dropped individually.
export function sanitizeRailSignals(
  raw: unknown,
  tiles: readonly RailTileLike[],
  options: RailSignalSanitizeOptions = {},
): RailSignal[] {
  if (!Array.isArray(raw)) return [];
  const present = new Set<string>();
  for (const tile of tiles) {
    if (!tile || typeof tile !== 'object') continue;
    if (!isWhole(tile.x) || !isWhole(tile.y)) continue;
    present.add(tileKey(tile.x, tile.y));
  }
  const size =
    typeof options.mapSize === 'number' && Number.isInteger(options.mapSize) && options.mapSize >= 1
      ? options.mapSize
      : null;
  const roads = options.roads;
  const seen = new Set<string>();
  const kept: RailSignal[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    if (!isWhole(entry.x) || !isWhole(entry.y)) continue;
    const x = entry.x;
    const y = entry.y;
    if (size !== null && (x < 0 || y < 0 || x >= size || y >= size)) continue;
    const key = tileKey(x, y);
    if (!present.has(key) || seen.has(key)) continue;
    if (!isRailSignalDirection(entry.dir)) continue;
    if (typeof entry.oneWay !== 'boolean') continue;
    if (size !== null && roads && hasRoad({ mapSize: size, roads } as Pick<GameState, 'roads' | 'mapSize'>, x, y)) {
      continue;
    }
    if (neighborCount({ x, y }, present) > 2) continue;
    seen.add(key);
    kept.push({ x, y, dir: entry.dir, oneWay: entry.oneWay });
  }
  return kept;
}

export function assignRailBlocks(
  tiles: readonly RailTile[],
  size: number,
  signals: readonly RailSignal[] = [],
): RailBlockAssignment {
  const sorted = [...tiles].sort((a, b) => a.y * size + a.x - (b.y * size + b.x));
  const byIndex = new Map<number, RailTile>();
  const byCoord = new Map<string, number>();
  for (const tile of sorted) {
    if (tile.x < 0 || tile.y < 0 || tile.x >= size || tile.y >= size) continue;
    const index = tile.y * size + tile.x;
    byIndex.set(index, tile);
    byCoord.set(tileKey(tile.x, tile.y), index);
  }
  const signalByIndex = new Map<number, RailSignal>();
  for (const signal of signals) {
    if (!isWhole(signal.x) || !isWhole(signal.y)) continue;
    if (!isRailSignalDirection(signal.dir)) continue;
    if (signal.x < 0 || signal.y < 0 || signal.x >= size || signal.y >= size) continue;
    const index = signal.y * size + signal.x;
    if (!byIndex.has(index)) continue;
    signalByIndex.set(index, signal);
  }

  const canCross = (fromIndex: number, toIndex: number): boolean => {
    const from = byIndex.get(fromIndex);
    const to = byIndex.get(toIndex);
    if (!from || !to) return false;
    const fromSignal = signalByIndex.get(fromIndex);
    if (fromSignal && !isFrontOf(fromSignal, from.x, from.y, to.x, to.y)) return false;
    const toSignal = signalByIndex.get(toIndex);
    if (toSignal && !isFrontOf(toSignal, to.x, to.y, from.x, from.y)) return false;
    return true;
  };

  const blockOf = new Map<number, number>();
  let nextBlock = 1;
  for (const tile of sorted) {
    const startIndex = tile.y * size + tile.x;
    if (!byIndex.has(startIndex) || blockOf.has(startIndex)) continue;
    const blockId = nextBlock++;
    const queue: number[] = [startIndex];
    blockOf.set(startIndex, blockId);
    for (let head = 0; head < queue.length; head++) {
      const index = queue[head]!;
      const current = byIndex.get(index)!;
      for (const [dx, dy] of NEIGHBOR_DELTAS) {
        const nx = current.x + dx;
        const ny = current.y + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const ni = ny * size + nx;
        if (!byIndex.has(ni) || blockOf.has(ni)) continue;
        if (!canCross(index, ni)) continue;
        blockOf.set(ni, blockId);
        queue.push(ni);
      }
    }
  }

  const assigned = sorted.map((tile) => ({
    x: tile.x,
    y: tile.y,
    height: tile.height,
    grade: tile.grade,
    cost: tile.cost,
    blockId: blockOf.get(tile.y * size + tile.x) ?? 0,
  }));
  const blockTiles = new Map<number, RailTile[]>();
  for (const tile of assigned) {
    const list = blockTiles.get(tile.blockId);
    if (list) list.push(tile);
    else blockTiles.set(tile.blockId, [tile]);
  }
  const blocks: RailBlock[] = [...blockTiles.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([id, list]) =>
      Object.freeze({
        id,
        tiles: Object.freeze(list.map(freezeTile)) as readonly RailTile[],
      }),
    );
  return { tiles: assigned, blocks };
}

function ensureRailNetwork(state: GameState): { version: 1; graphVersion: number; tiles: RailTile[]; signals?: RailSignal[] } {
  const raw = state.rail as unknown;
  if (
    isRecord(raw) &&
    raw.version === 1 &&
    Array.isArray(raw.tiles) &&
    isWhole(raw.graphVersion) &&
    raw.graphVersion >= 0
  ) {
    return raw as unknown as { version: 1; graphVersion: number; tiles: RailTile[]; signals?: RailSignal[] };
  }
  const fresh: { version: 1; graphVersion: number; tiles: RailTile[]; signals?: RailSignal[] } = {
    version: 1,
    graphVersion: 0,
    tiles: [],
  };
  state.rail = fresh;
  return fresh;
}

function commitSignals(
  state: GameState,
  rail: { version: 1; graphVersion: number; tiles: RailTile[]; signals?: RailSignal[] },
  nextSignals: readonly RailSignal[],
): { tiles: RailTile[]; blocks: RailBlock[] } {
  const assigned = assignRailBlocks(rail.tiles, state.mapSize, nextSignals);
  rail.tiles = assigned.tiles;
  if (nextSignals.length > 0) {
    rail.signals = nextSignals.map((signal) => ({
      x: signal.x,
      y: signal.y,
      dir: signal.dir,
      oneWay: signal.oneWay,
    }));
  } else {
    delete rail.signals;
  }
  rail.graphVersion += 1;
  state.rail = rail;
  return assigned;
}

export function checkRailSignal(
  state: GameState | null | undefined,
  x: number,
  y: number,
  dir: RailDirection,
  oneWay: boolean = false,
): RailSignalCheck {
  if (!validState(state)) return { ok: false, error: 'Invalid game state.' };
  if (!isWhole(x) || !isWhole(y)) return { ok: false, error: 'Rail tile must be on the map.' };
  const size = state.mapSize;
  if (x < 0 || y < 0 || x >= size || y >= size) {
    return { ok: false, error: 'Rail tile must be on the map.' };
  }
  if (!isRailSignalDirection(dir)) {
    return { ok: false, error: 'Signal direction must be north, east, south or west.' };
  }
  if (typeof oneWay !== 'boolean') {
    return { ok: false, error: 'Signal one-way flag must be true or false.' };
  }
  const rawTiles = state.rail?.tiles;
  const tiles: RailTileLike[] = Array.isArray(rawTiles) ? rawTiles : [];
  const hasRailTile = tiles.some((tile) => tile && tile.x === x && tile.y === y);
  if (!hasRailTile) return { ok: false, error: 'Signals must be built on a rail tile.' };
  const existing = Array.isArray(state.rail?.signals) ? state.rail.signals : [];
  if (existing.some((signal) => isRecord(signal) && signal.x === x && signal.y === y)) {
    return { ok: false, error: 'A rail signal already exists here.' };
  }
  if (hasRoad(state, x, y)) {
    return { ok: false, error: 'Signals cannot be placed on a road crossing.' };
  }
  const present = new Set<string>();
  for (const tile of tiles) {
    if (tile && isWhole(tile.x) && isWhole(tile.y)) present.add(tileKey(tile.x, tile.y));
  }
  if (neighborCount({ x, y }, present) > 2) {
    return { ok: false, error: 'Signals cannot be placed on a rail junction.' };
  }
  return { ok: true };
}

// Build one signal on an existing rail tile. The tile list, block ids and graph version
// update atomically; no money is charged (signals are rail tile fixture data).
export function buildRailSignal(
  state: GameState,
  x: number,
  y: number,
  dir: RailDirection,
  oneWay: boolean = false,
): RailSignalBuildResult {
  const checked = checkRailSignal(state, x, y, dir, oneWay);
  if (!checked.ok) return Object.freeze({ ok: false, error: checked.error ?? 'Cannot build a signal here.' });
  const rail = ensureRailNetwork(state);
  const existing = sanitizeRailSignals(rail.signals, rail.tiles, {
    mapSize: state.mapSize,
    roads: state.roads,
  });
  const nextSignals = [...existing, { x, y, dir, oneWay }];
  commitSignals(state, rail, nextSignals);
  return Object.freeze({
    ok: true,
    signal: freezeSignal({ x, y, dir, oneWay }),
  });
}

// Remove the signal on one tile. Missing signals are a safe no-op; removing the last
// signal restores the automatic whole-group blocks.
export function removeRailSignal(
  state: GameState,
  x: number,
  y: number,
): RailSignalRemoveResult {
  if (!validState(state)) return { ok: false, error: 'Invalid game state.', removed: 0 };
  if (!isWhole(x) || !isWhole(y)) {
    return { ok: false, error: 'Rail tile must be on the map.', removed: 0 };
  }
  const size = state.mapSize;
  if (x < 0 || y < 0 || x >= size || y >= size) {
    return { ok: false, error: 'Rail tile must be on the map.', removed: 0 };
  }
  const rail = ensureRailNetwork(state);
  const rawSignals = Array.isArray(rail.signals) ? rail.signals : [];
  const matched = rawSignals.filter(
    (signal) => isRecord(signal) && signal.x === x && signal.y === y,
  ).length;
  if (matched === 0) return { ok: true, removed: 0 };
  const remaining = sanitizeRailSignals(rawSignals, rail.tiles, {
    mapSize: state.mapSize,
    roads: state.roads,
  }).filter((signal) => !(signal.x === x && signal.y === y));
  commitSignals(state, rail, remaining);
  return { ok: true, removed: matched };
}

// Read-only frozen list of valid signals on the current rail network.
export function listRailSignals(
  state: Pick<GameState, 'mapSize' | 'rail' | 'roads'> | null | undefined,
): readonly Readonly<RailSignal>[] {
  if (!state || typeof state !== 'object') return Object.freeze([]);
  const rawTiles = state.rail?.tiles;
  if (!Array.isArray(rawTiles)) return Object.freeze([]);
  const clean = sanitizeRailSignals(state.rail?.signals, rawTiles, {
    mapSize: state.mapSize,
    roads: state.roads,
  });
  return Object.freeze(clean.map(freezeSignal));
}

export function railSignalAt(
  state: Pick<GameState, 'mapSize' | 'rail' | 'roads'> | null | undefined,
  x: number,
  y: number,
): Readonly<RailSignal> | null {
  for (const signal of listRailSignals(state)) {
    if (signal.x === x && signal.y === y) return signal;
  }
  return null;
}

export function railSignalTileIndex(signal: RailSignalLike, size: number): number {
  return signal.y * size + signal.x;
}

export interface RailSignalLike {
  readonly x: number;
  readonly y: number;
}
