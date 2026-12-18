import type { GameState, TileCoord } from '../types';
import {
  buildWaterDepthMap,
  canShipUseTile,
  isWaterHeight,
  WATER_DEPTH_RULES,
} from './depth';

// RD-019 water docks. Plain TypeScript, no Three.js.
//
// Dock kinds from FLT-015 section 3.4 / 6.1:
// - river_dock: 1x1 on shore, $3,000, 1 bay, maxDraft 0, needs water next to it.
// - cargo_harbour: 2x2 on shore, $14,000, 2 bays, maxDraft 1, needs depth 1 water within
//   1 water step of its quay.
// - deep_port: 3x3 on shore, $40,000, 4 bays, maxDraft 2, needs depth 2 water within
//   2 water steps of its quay.
// - boatyard: 2x2 on shore, $3,000, 0 bays, services any ship, needs water next to it.
//
// The anchor tile is the top-left corner of the square footprint. Every footprint tile
// must be land (height > 0), inside the map, not a road and not already in use. A dock
// touches water through 4-neighbour water tiles of its footprint (its quay). Depth comes
// from the height map (depth.ts): land next to water always has depth 0 water beside it,
// so a harbour or deep port reaches its berth by water steps from the quay:
// - accessRadius = maxDraft (0, 1, 2, 0): the quay water tiles plus water tiles up to
//   that many 4-neighbour water steps away form accessTiles.
// - accessDepth is the highest depth in accessTiles.
// - A dock needs accessDepth >= berthDepth (0, 1, 2, 0). boatyard berthDepth is 0.
// - entry is the first access tile (sorted by y then x) with depth >= berthDepth. Ships
//   path to and from entry.
//
// Dock records live in the optional GameState.docks field as plain JSON:
// { version: 1, docks: DockRecord[] }. Docks save no water tiles. The bay queue is runtime
// state (DockBayController) and is not saved.

export type DockKind = 'river_dock' | 'cargo_harbour' | 'deep_port' | 'boatyard';

export const DOCK_KINDS: readonly DockKind[] = Object.freeze([
  'river_dock',
  'cargo_harbour',
  'deep_port',
  'boatyard',
]);

export interface DockKindDef {
  readonly kind: DockKind;
  readonly label: string;
  readonly role: 'stop' | 'depot';
  readonly footprintSize: number;
  readonly footprintTiles: number;
  readonly baseCost: number;
  readonly bays: number;
  readonly maxDraft: number;
  readonly berthDepth: number;
  readonly accessRadius: number;
}

export const DOCK_KIND_DEFS: Readonly<Record<DockKind, DockKindDef>> = Object.freeze({
  river_dock: Object.freeze({
    kind: 'river_dock' as const,
    label: 'River Dock',
    role: 'stop' as const,
    footprintSize: 1,
    footprintTiles: 1,
    baseCost: 3000,
    bays: 1,
    maxDraft: 0,
    berthDepth: 0,
    accessRadius: 0,
  }),
  cargo_harbour: Object.freeze({
    kind: 'cargo_harbour' as const,
    label: 'Cargo Harbour',
    role: 'stop' as const,
    footprintSize: 2,
    footprintTiles: 4,
    baseCost: 14_000,
    bays: 2,
    maxDraft: 1,
    berthDepth: 1,
    accessRadius: 1,
  }),
  deep_port: Object.freeze({
    kind: 'deep_port' as const,
    label: 'Deep-Water Port',
    role: 'stop' as const,
    footprintSize: 3,
    footprintTiles: 9,
    baseCost: 40_000,
    bays: 4,
    maxDraft: 2,
    berthDepth: 2,
    accessRadius: 2,
  }),
  boatyard: Object.freeze({
    kind: 'boatyard' as const,
    label: 'Boatyard',
    role: 'depot' as const,
    footprintSize: 2,
    footprintTiles: 4,
    baseCost: 3000,
    bays: 0,
    maxDraft: 2,
    berthDepth: 0,
    accessRadius: 0,
  }),
});

export const DOCK_RULES = Object.freeze({
  maxBays: 4,
  minBays: 1,
  maxNameLength: 80,
});

export interface DockRecord {
  id: number;
  kind: DockKind;
  name: string;
  // Anchor tile: top-left corner of the footprint. Always one of tiles.
  tile: TileCoord;
  // Every footprint land tile, once, sorted by y then x.
  tiles: TileCoord[];
  // Berth water tile where ships enter and leave, depth >= berthDepth.
  entry: TileCoord;
  // Water tiles reachable from the quay within accessRadius water steps, sorted y then x.
  accessTiles: TileCoord[];
  // Highest depth in accessTiles.
  accessDepth: number;
  maxDraft: number;
  berthDepth: number;
  bays: number;
}

export interface DocksState {
  version: 1;
  docks: DockRecord[];
}

export interface DockPlacementQuote {
  readonly ok: boolean;
  readonly error?: string;
  readonly kind?: DockKind;
  readonly label?: string;
  readonly role?: 'stop' | 'depot';
  readonly tile?: Readonly<TileCoord>;
  readonly tiles?: readonly Readonly<TileCoord>[];
  readonly entry?: Readonly<TileCoord>;
  readonly accessTiles?: readonly Readonly<TileCoord>[];
  readonly accessDepth?: number;
  readonly maxDraft?: number;
  readonly berthDepth?: number;
  readonly bays?: number;
  readonly footprintTiles?: number;
  readonly cost?: number;
}

export interface DockBuildOptions {
  readonly name?: string;
}

export interface DockBuildResult {
  ok: boolean;
  error?: string;
  dock?: Readonly<DockRecord>;
  quote?: DockPlacementQuote;
}

export interface DockRemovalResult {
  ok: boolean;
  error?: string;
  removed?: Readonly<DockRecord>;
  freedTiles?: readonly Readonly<TileCoord>[];
}

export interface DockGrant {
  readonly dockId: number;
  readonly granted: number;
}

declare module '../types' {
  interface GameState {
    docks?: DocksState;
  }
}

const NEIGHBORS_4: readonly (readonly [number, number])[] = Object.freeze([
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isPositiveInt(value: unknown): value is number {
  return isWhole(value) && value >= 1;
}

function isWholeCoord(value: unknown): value is TileCoord {
  return isRecord(value) && isWhole(value.x) && isWhole(value.y);
}

function isTileCoord(value: unknown): value is TileCoord {
  return isWholeCoord(value) && value.x >= 0 && value.y >= 0;
}

function inBounds(size: number, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < size && y < size;
}

function tileKey(x: number, y: number): string {
  return `${x},${y}`;
}

function compareTiles(a: Readonly<TileCoord>, b: Readonly<TileCoord>): number {
  return a.y - b.y || a.x - b.x;
}

function copyTile(tile: Readonly<TileCoord>): TileCoord {
  return { x: tile.x, y: tile.y };
}

function freezeTileCopy(tile: Readonly<TileCoord>): Readonly<TileCoord> {
  return Object.freeze({ x: tile.x, y: tile.y });
}

export function isDockKind(value: unknown): value is DockKind {
  return typeof value === 'string' && (DOCK_KINDS as readonly string[]).includes(value);
}

export function dockLabel(kind: DockKind): string {
  return isDockKind(kind) ? DOCK_KIND_DEFS[kind].label : 'Dock';
}

/** Footprint land tiles for a dock kind and anchor (top-left corner), sorted y then x. */
export function dockFootprint(kind: DockKind, tile: TileCoord): readonly Readonly<TileCoord>[] {
  if (!isDockKind(kind)) throw new Error(`Unknown dock kind: ${String(kind)}.`);
  if (!isWholeCoord(tile)) throw new Error('Dock anchor must be a whole tile coordinate.');
  const size = DOCK_KIND_DEFS[kind].footprintSize;
  const tiles: TileCoord[] = [];
  for (let oy = 0; oy < size; oy++) {
    for (let ox = 0; ox < size; ox++) tiles.push({ x: tile.x + ox, y: tile.y + oy });
  }
  tiles.sort(compareTiles);
  return Object.freeze(tiles.map(freezeTileCopy));
}

function copyRecord(record: Readonly<DockRecord>): DockRecord {
  return {
    id: record.id,
    kind: record.kind,
    name: record.name,
    tile: copyTile(record.tile),
    tiles: record.tiles.map(copyTile),
    entry: copyTile(record.entry),
    accessTiles: record.accessTiles.map(copyTile),
    accessDepth: record.accessDepth,
    maxDraft: record.maxDraft,
    berthDepth: record.berthDepth,
    bays: record.bays,
  };
}

function freezeRecord(record: Readonly<DockRecord>): Readonly<DockRecord> {
  return Object.freeze({
    id: record.id,
    kind: record.kind,
    name: record.name,
    tile: freezeTileCopy(record.tile),
    tiles: Object.freeze(record.tiles.map(freezeTileCopy)) as TileCoord[],
    entry: freezeTileCopy(record.entry),
    accessTiles: Object.freeze(record.accessTiles.map(freezeTileCopy)) as TileCoord[],
    accessDepth: record.accessDepth,
    maxDraft: record.maxDraft,
    berthDepth: record.berthDepth,
    bays: record.bays,
  });
}

interface DockAccess {
  accessTiles: TileCoord[];
  entry: TileCoord | null;
  accessDepth: number;
}

function computeDockAccess(
  depths: readonly number[],
  size: number,
  footprint: readonly TileCoord[],
  accessRadius: number,
  berthDepth: number,
): DockAccess {
  const points = new Set<number>();
  for (const tile of footprint) {
    for (const [dx, dy] of NEIGHBORS_4) {
      const nx = tile.x + dx;
      const ny = tile.y + dy;
      if (!inBounds(size, nx, ny)) continue;
      const index = ny * size + nx;
      if (depths[index] !== undefined && depths[index]! >= 0) points.add(index);
    }
  }
  if (points.size === 0) return { accessTiles: [], entry: null, accessDepth: -1 };
  const visited = new Map<number, number>();
  const queue: number[] = [];
  for (const point of [...points].sort((a, b) => a - b)) {
    visited.set(point, 0);
    queue.push(point);
  }
  for (let head = 0; head < queue.length; head++) {
    const index = queue[head]!;
    const steps = visited.get(index) ?? 0;
    if (steps >= accessRadius) continue;
    const x = index % size;
    const y = Math.floor(index / size);
    for (const [dx, dy] of NEIGHBORS_4) {
      const nx = x + dx;
      const ny = y + dy;
      if (!inBounds(size, nx, ny)) continue;
      const nextIndex = ny * size + nx;
      if (visited.has(nextIndex)) continue;
      if (depths[nextIndex] === undefined || depths[nextIndex]! < 0) continue;
      visited.set(nextIndex, steps + 1);
      queue.push(nextIndex);
    }
  }
  const sorted = [...visited.keys()].sort((a, b) => a - b);
  const accessTiles: TileCoord[] = sorted.map((index) => ({
    x: index % size,
    y: Math.floor(index / size),
  }));
  let accessDepth = -1;
  let entry: TileCoord | null = null;
  for (const tile of accessTiles) {
    const depth = depths[tile.y * size + tile.x] ?? -1;
    if (depth > accessDepth) accessDepth = depth;
    if (!entry && canShipUseTile(depth, berthDepth)) entry = { x: tile.x, y: tile.y };
  }
  return { accessTiles, entry, accessDepth };
}

function validatePlacementState(state: GameState): string | null {
  if (!isRecord(state) || !isWhole(state.mapSize) || state.mapSize < 1) {
    return 'Invalid map state.';
  }
  const size = state.mapSize;
  const count = size * size;
  if (
    !Array.isArray(state.heights) ||
    state.heights.length !== count ||
    state.heights.some(
      (height) => typeof height !== 'number' || !Number.isFinite(height) || height < 0,
    )
  ) {
    return 'Terrain heights must cover every map tile.';
  }
  if (
    state.roads !== undefined &&
    (!Array.isArray(state.roads) ||
      state.roads.length !== count ||
      state.roads.some((road) => typeof road !== 'boolean'))
  ) {
    return 'Roads must cover every map tile.';
  }
  if (!isPositiveInt(state.nextId)) return 'Game nextId must be a positive integer.';
  return null;
}

function collectOccupied(state: GameState): Set<number> {
  const size = state.mapSize;
  const occupied = new Set<number>();
  const add = (x: unknown, y: unknown): void => {
    if (!isWhole(x) || !isWhole(y) || !inBounds(size, x, y)) return;
    occupied.add(y * size + x);
  };
  const cleanDocks = sanitizeDocksState(state.docks, size);
  for (const dock of cleanDocks?.docks ?? []) {
    for (const tile of dock.tiles) add(tile.x, tile.y);
  }
  const stopBays = state.stopBays;
  if (isRecord(stopBays) && Array.isArray(stopBays.stops)) {
    for (const stop of stopBays.stops) {
      if (!isRecord(stop) || !Array.isArray(stop.tiles)) continue;
      for (const tile of stop.tiles) {
        if (isRecord(tile)) add(tile.x, tile.y);
      }
    }
  }
  if (Array.isArray(state.industries)) {
    for (const industry of state.industries) {
      if (!isRecord(industry) || !Array.isArray(industry.tiles)) continue;
      for (const tile of industry.tiles) {
        if (isRecord(tile)) add(tile.x, tile.y);
      }
    }
  }
  if (Array.isArray(state.depots)) {
    for (const depot of state.depots) {
      if (isRecord(depot) && isRecord(depot.tile)) add(depot.tile.x, depot.tile.y);
    }
  }
  if (Array.isArray(state.stations)) {
    for (const station of state.stations) {
      if (isRecord(station) && isRecord(station.tile)) add(station.tile.x, station.tile.y);
    }
  }
  if (Array.isArray(state.towns)) {
    for (const town of state.towns) {
      if (!isRecord(town) || !Array.isArray(town.buildings)) continue;
      for (const building of town.buildings) {
        if (isRecord(building) && isRecord(building.tile)) add(building.tile.x, building.tile.y);
      }
    }
  }
  return occupied;
}

function failQuote(error: string): DockPlacementQuote {
  return Object.freeze({ ok: false, error });
}

/** Check a dock placement and return footprint, berth, access tiles, bays and cost. */
export function quoteDockPlacement(
  state: GameState,
  kind: DockKind,
  tile: TileCoord,
): DockPlacementQuote {
  const stateError = validatePlacementState(state);
  if (stateError) return failQuote(stateError);
  if (!isDockKind(kind)) return failQuote(`Unknown dock kind: ${String(kind)}.`);
  if (!isWholeCoord(tile)) return failQuote('Dock anchor must be a whole tile coordinate.');
  const size = state.mapSize;
  if (!inBounds(size, tile.x, tile.y)) return failQuote('Outside the map.');
  const def = DOCK_KIND_DEFS[kind];
  const footprint = dockFootprint(kind, tile).map(copyTile);
  for (const point of footprint) {
    if (!inBounds(size, point.x, point.y)) return failQuote('Dock footprint is outside the map.');
  }
  const depths = buildWaterDepthMap(state.heights, size);
  const roads = state.roads;
  const occupied = collectOccupied(state);
  for (const point of footprint) {
    const index = point.y * size + point.x;
    if (isWaterHeight(state.heights[index])) return failQuote('Cannot build on water.');
    if (roads !== undefined && roads[index] === true) return failQuote('Cannot build a dock on a road.');
    if (occupied.has(index)) return failQuote('This tile is already in use.');
  }
  const access = computeDockAccess(depths, size, footprint, def.accessRadius, def.berthDepth);
  if (access.accessTiles.length === 0) {
    return failQuote(`${def.label} needs water access next to it.`);
  }
  if (access.accessDepth < def.berthDepth || access.entry === null) {
    return failQuote(`${def.label} needs depth ${def.berthDepth} water access.`);
  }
  return Object.freeze({
    ok: true,
    kind,
    label: def.label,
    role: def.role,
    tile: freezeTileCopy(tile),
    tiles: Object.freeze(footprint.map(freezeTileCopy)) as TileCoord[],
    entry: freezeTileCopy(access.entry),
    accessTiles: Object.freeze(access.accessTiles.map(freezeTileCopy)) as TileCoord[],
    accessDepth: access.accessDepth,
    maxDraft: def.maxDraft,
    berthDepth: def.berthDepth,
    bays: def.bays,
    footprintTiles: def.footprintTiles,
    cost: def.baseCost,
  });
}

/** Build a dock. Takes the next id from GameState.nextId and pays the cost into buildSpend. */
export function buildDock(
  state: GameState,
  kind: DockKind,
  tile: TileCoord,
  options: DockBuildOptions = {},
): DockBuildResult {
  const quote = quoteDockPlacement(state, kind, tile);
  if (!quote.ok) return { ok: false, error: quote.error, quote };
  if (options.name !== undefined) {
    if (
      typeof options.name !== 'string' ||
      options.name.trim().length === 0 ||
      options.name.length > DOCK_RULES.maxNameLength
    ) {
      return { ok: false, error: 'Dock name must be 1-80 characters.', quote };
    }
  }
  const cost = quote.cost as number;
  if (typeof state.money !== 'number' || !Number.isFinite(state.money) || state.money < cost) {
    return { ok: false, error: 'Not enough money.', quote };
  }
  const def = DOCK_KIND_DEFS[kind];
  const current = sanitizeDocksState(state.docks, state.mapSize) ?? createDocksState();
  while (current.docks.some((dock) => dock.id === state.nextId)) state.nextId += 1;
  const id = state.nextId;
  state.nextId += 1;
  const name =
    typeof options.name === 'string' && options.name.trim().length > 0
      ? options.name.trim()
      : `${def.label} ${id}`;
  const record: DockRecord = {
    id,
    kind,
    name,
    tile: copyTile(quote.tile as TileCoord),
    tiles: (quote.tiles as readonly Readonly<TileCoord>[]).map(copyTile),
    entry: copyTile(quote.entry as TileCoord),
    accessTiles: (quote.accessTiles as readonly Readonly<TileCoord>[]).map(copyTile),
    accessDepth: quote.accessDepth as number,
    maxDraft: quote.maxDraft as number,
    berthDepth: quote.berthDepth as number,
    bays: quote.bays as number,
  };
  current.docks.push(record);
  current.docks.sort((a, b) => a.id - b.id);
  state.docks = current;
  state.money -= cost;
  state.buildSpend = (typeof state.buildSpend === 'number' && Number.isFinite(state.buildSpend)
    ? state.buildSpend
    : 0) + cost;
  return { ok: true, dock: freezeRecord(record), quote };
}

export function isDockRecord(value: unknown, mapSize?: number): value is DockRecord {
  if (!isRecord(value)) return false;
  if (!isPositiveInt(value.id) || !isDockKind(value.kind)) return false;
  const def = DOCK_KIND_DEFS[value.kind];
  if (
    typeof value.name !== 'string' ||
    value.name.trim().length === 0 ||
    value.name.length > DOCK_RULES.maxNameLength
  ) {
    return false;
  }
  if (!isTileCoord(value.tile)) return false;
  if (!Array.isArray(value.tiles) || !value.tiles.every(isTileCoord)) return false;
  if (value.tiles.length !== def.footprintTiles) return false;
  const expected = dockFootprint(value.kind, value.tile);
  for (let i = 0; i < expected.length; i++) {
    if (value.tiles[i]!.x !== expected[i]!.x || value.tiles[i]!.y !== expected[i]!.y) return false;
  }
  if (!isTileCoord(value.entry)) return false;
  if (
    !Array.isArray(value.accessTiles) ||
    value.accessTiles.length === 0 ||
    !value.accessTiles.every(isTileCoord)
  ) {
    return false;
  }
  const accessKeys = new Set<string>();
  for (const point of value.accessTiles as TileCoord[]) {
    const key = tileKey(point.x, point.y);
    if (accessKeys.has(key)) return false;
    accessKeys.add(key);
  }
  if (!accessKeys.has(tileKey(value.entry.x, value.entry.y))) return false;
  if (!isWhole(value.accessDepth) || value.accessDepth < def.berthDepth || value.accessDepth > WATER_DEPTH_RULES.maxDepth) {
    return false;
  }
  if (value.maxDraft !== def.maxDraft) return false;
  if (value.berthDepth !== def.berthDepth) return false;
  if (value.bays !== def.bays) return false;
  if (mapSize !== undefined) {
    if (!isWhole(mapSize) || mapSize < 1) return false;
    if (!value.tiles.every((point) => inBounds(mapSize, point.x, point.y))) return false;
    if (!value.accessTiles.every((point) => inBounds(mapSize, point.x, point.y))) return false;
    if (!inBounds(mapSize, value.entry.x, value.entry.y)) return false;
  }
  return true;
}

/** Clean copy of a docks state. Bad records, duplicate ids and overlapping footprints drop. */
export function sanitizeDocksState(value: unknown, mapSize: number): DocksState | null {
  if (!isWhole(mapSize) || mapSize < 1) return null;
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.docks)) return null;
  const docks: DockRecord[] = [];
  const ids = new Set<number>();
  const footprint = new Set<number>();
  for (const raw of value.docks) {
    if (!isDockRecord(raw, mapSize)) continue;
    if (ids.has(raw.id)) continue;
    let overlaps = false;
    for (const point of raw.tiles) {
      if (footprint.has(point.y * mapSize + point.x)) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) continue;
    ids.add(raw.id);
    for (const point of raw.tiles) footprint.add(point.y * mapSize + point.x);
    docks.push(copyRecord(raw));
  }
  docks.sort((a, b) => a.id - b.id);
  return { version: 1, docks };
}

/** Strict check for a complete docks state with unique ids and no footprint overlap. */
export function isDocksState(value: unknown, mapSize?: number): value is DocksState {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.docks)) return false;
  if (!value.docks.every((dock) => isDockRecord(dock, mapSize))) return false;
  const ids = new Set<number>();
  const footprint = new Set<string>();
  for (const dock of value.docks as DockRecord[]) {
    if (ids.has(dock.id)) return false;
    ids.add(dock.id);
    for (const point of dock.tiles) {
      const key = tileKey(point.x, point.y);
      if (footprint.has(key)) return false;
      footprint.add(key);
    }
  }
  return true;
}

export function createDocksState(): DocksState {
  return { version: 1, docks: [] };
}

/** Read-only clean docks state. Null when absent or invalid. */
export function readDocksState(state: GameState): Readonly<DocksState> | null {
  if (!isRecord(state) || !isWhole(state.mapSize) || state.mapSize < 1) return null;
  const clean = sanitizeDocksState(state.docks, state.mapSize);
  if (!clean) return null;
  return Object.freeze({
    version: 1 as const,
    docks: Object.freeze(clean.docks.map((dock) => freezeRecord(dock))) as DockRecord[],
  });
}

/** Read-only frozen list of docks, sorted by id, with checked ids and footprints. */
export function listDocks(state: GameState): readonly Readonly<DockRecord>[] {
  const clean = readDocksState(state);
  return clean ? Object.freeze([...clean.docks]) : Object.freeze([]);
}

export function getDockById(state: GameState, dockId: number): Readonly<DockRecord> | null {
  if (!isPositiveInt(dockId)) return null;
  const clean = readDocksState(state);
  if (!clean) return null;
  const found = clean.docks.find((dock) => dock.id === dockId);
  return found ?? null;
}

/** Read-only dock whose footprint covers this tile, or null. */
export function getDockAt(state: GameState, x: number, y: number): Readonly<DockRecord> | null {
  if (!isWhole(x) || !isWhole(y)) return null;
  const clean = readDocksState(state);
  if (!clean) return null;
  const found = clean.docks.find((dock) =>
    dock.tiles.some((point) => point.x === x && point.y === y),
  );
  return found ?? null;
}

/** True when this dock kind is a cargo stop that accepts ships of this draft. */
export function dockAcceptsDraft(kind: DockKind, draft: number): boolean {
  if (!isDockKind(kind)) return false;
  const def = DOCK_KIND_DEFS[kind];
  if (def.role !== 'stop' || def.bays < 1) return false;
  if (!isWhole(draft) || draft < 0 || draft > WATER_DEPTH_RULES.maxDepth) return false;
  return draft <= def.maxDraft;
}

export function canShipUseDock(dock: Pick<DockRecord, 'kind'>, draft: number): boolean {
  if (!isRecord(dock)) return false;
  return dockAcceptsDraft(dock.kind as DockKind, draft);
}

export function removeDock(state: GameState, dockId: number): DockRemovalResult {
  const stateError = validatePlacementState(state);
  if (stateError) return { ok: false, error: stateError };
  if (!isPositiveInt(dockId)) return { ok: false, error: 'Dock id must be a positive whole number.' };
  if (state.docks === undefined) return { ok: false, error: `Unknown dock ${dockId}.` };
  const clean = sanitizeDocksState(state.docks, state.mapSize);
  if (!clean) return { ok: false, error: 'Invalid docks state.' };
  const index = clean.docks.findIndex((dock) => dock.id === dockId);
  if (index === -1) return { ok: false, error: `Unknown dock ${dockId}.` };
  const [removed] = clean.docks.splice(index, 1);
  state.docks = clean;
  return {
    ok: true,
    removed: freezeRecord(removed!),
    freedTiles: Object.freeze(removed!.tiles.map(freezeTileCopy)) as TileCoord[],
  };
}

export function removeDockAt(state: GameState, x: number, y: number): DockRemovalResult {
  if (!isWhole(x) || !isWhole(y)) return { ok: false, error: 'Invalid tile coordinate.' };
  const dock = getDockAt(state, x, y);
  if (!dock) return { ok: false, error: 'No dock on this tile.' };
  return removeDock(state, dock.id);
}

export function bulldozeDockAt(state: GameState, x: number, y: number): DockRemovalResult {
  return removeDockAt(state, x, y);
}

interface DockBayState {
  capacity: number;
  holders: number[];
  queue: number[];
}

/**
 * Runtime bay queue for docks. Each dock serves up to its bay count at once; more ships
 * wait in FIFO order. Ships share water tiles freely, so only docks queue. Saves nothing:
 * the dock records hold the bay count and this controller lives in memory.
 */
export class DockBayController {
  private docks = new Map<number, DockBayState>();

  registerDock(dockId: number, bays: number): boolean {
    if (!isPositiveInt(dockId)) return false;
    if (!isWhole(bays) || bays < DOCK_RULES.minBays || bays > DOCK_RULES.maxBays) return false;
    this.docks.set(dockId, { capacity: bays, holders: [], queue: [] });
    return true;
  }

  unregisterDock(dockId: number): void {
    this.docks.delete(dockId);
  }

  baysOf(dockId: number): number {
    return this.docks.get(dockId)?.capacity ?? 0;
  }

  /** Ask for a free bay. 'enter' takes a bay or confirms a held bay; 'wait' joins the FIFO queue. */
  requestBay(shipId: number, dockId: number): 'enter' | 'wait' {
    if (!isPositiveInt(shipId) || !isPositiveInt(dockId)) return 'wait';
    const dock = this.docks.get(dockId);
    if (!dock || dock.capacity < 1) return 'wait';
    if (dock.holders.includes(shipId)) return 'enter';
    if (dock.queue.includes(shipId)) return 'wait';
    if (dock.holders.length < dock.capacity) {
      dock.holders.push(shipId);
      return 'enter';
    }
    dock.queue.push(shipId);
    return 'wait';
  }

  /**
   * Leave a bay. Returns the next waiting ship id that gets the bay, or null when none
   * waits. Releasing a waiting ship removes it from the queue and returns null.
   */
  releaseBay(shipId: number, dockId: number): number | null {
    if (!isPositiveInt(shipId) || !isPositiveInt(dockId)) return null;
    const dock = this.docks.get(dockId);
    if (!dock) return null;
    const holderIndex = dock.holders.indexOf(shipId);
    if (holderIndex === -1) {
      const queueIndex = dock.queue.indexOf(shipId);
      if (queueIndex !== -1) dock.queue.splice(queueIndex, 1);
      return null;
    }
    dock.holders.splice(holderIndex, 1);
    const next = dock.queue.shift();
    if (next === undefined) return null;
    dock.holders.push(next);
    return next;
  }

  /** Leave every bay held by this ship and drop it from every queue. Returns all grants. */
  releaseAll(shipId: number): readonly DockGrant[] {
    if (!isPositiveInt(shipId)) return Object.freeze([]);
    const grants: DockGrant[] = [];
    for (const dockId of [...this.docks.keys()]) {
      const dock = this.docks.get(dockId)!;
      if (dock.holders.includes(shipId)) {
        const granted = this.releaseBay(shipId, dockId);
        if (granted !== null) grants.push(Object.freeze({ dockId, granted }));
      } else {
        const queueIndex = dock.queue.indexOf(shipId);
        if (queueIndex !== -1) dock.queue.splice(queueIndex, 1);
      }
    }
    return Object.freeze(grants);
  }

  /** Drop one waiting or docked ship from one dock, or from all docks when dockId is omitted. */
  abandon(shipId: number, dockId?: number): void {
    if (!isPositiveInt(shipId)) return;
    if (dockId === undefined) {
      this.releaseAll(shipId);
      return;
    }
    if (!isPositiveInt(dockId)) return;
    const dock = this.docks.get(dockId);
    if (!dock) return;
    if (dock.holders.includes(shipId)) {
      this.releaseBay(shipId, dockId);
      return;
    }
    const queueIndex = dock.queue.indexOf(shipId);
    if (queueIndex !== -1) dock.queue.splice(queueIndex, 1);
  }

  /** 1-based bay number held by the ship at this dock, or 0 when it holds no bay there. */
  bayOf(dockId: number, shipId: number): number {
    const dock = this.docks.get(dockId);
    if (!dock) return 0;
    const index = dock.holders.indexOf(shipId);
    return index === -1 ? 0 : index + 1;
  }

  occupied(dockId: number): readonly number[] {
    return Object.freeze([...(this.docks.get(dockId)?.holders ?? [])]);
  }

  waiting(dockId: number): readonly number[] {
    return Object.freeze([...(this.docks.get(dockId)?.queue ?? [])]);
  }

  waitingCount(dockId: number): number {
    return this.docks.get(dockId)?.queue.length ?? 0;
  }

  positionOf(shipId: number, dockId: number): number {
    const dock = this.docks.get(dockId);
    if (!dock) return -1;
    return dock.queue.indexOf(shipId);
  }

  get dockCount(): number {
    return this.docks.size;
  }

  clear(): void {
    this.docks.clear();
  }
}
