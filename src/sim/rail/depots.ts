import type { GameState, TileCoord } from '../types';
import { getRailTrackTiles } from './stations';

// RD-018 rail depots. Plain TypeScript, no Three.js.
//
// A rail depot is a 2x2 building on land that touches a rail track tile. It accepts
// trains for build, refit and service. Records live in the optional GameState.railDepots
// field as plain JSON: { version: 1, depots: RailDepotRecord[] }.

export const RAIL_DEPOT_RULES = Object.freeze({
  footprintSize: 2,
  footprintTiles: 4,
  baseCost: 2500,
});

export interface RailDepotRecord {
  id: number;
  name: string;
  tile: TileCoord;
  tiles: TileCoord[];
  trackTiles: TileCoord[];
}

export interface RailDepotsState {
  version: 1;
  depots: RailDepotRecord[];
}

export interface RailDepotPlacementQuote {
  readonly ok: boolean;
  readonly error?: string;
  readonly tile?: Readonly<TileCoord>;
  readonly tiles?: readonly Readonly<TileCoord>[];
  readonly trackTiles?: readonly Readonly<TileCoord>[];
  readonly cost?: number;
}

export interface RailDepotBuildResult {
  ok: boolean;
  error?: string;
  depot?: Readonly<RailDepotRecord>;
  quote?: RailDepotPlacementQuote;
}

export interface RailDepotRemovalResult {
  ok: boolean;
  error?: string;
  removed?: Readonly<RailDepotRecord>;
  freedTiles?: readonly Readonly<TileCoord>[];
}

declare module '../types' {
  interface GameState {
    railDepots?: RailDepotsState;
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

function isTileCoord(value: unknown): value is TileCoord {
  return isRecord(value) && isWhole(value.x) && isWhole(value.y) && value.x >= 0 && value.y >= 0;
}

function isWholeCoord(value: unknown): value is TileCoord {
  return isRecord(value) && isWhole(value.x) && isWhole(value.y);
}

function inBounds(size: number, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < size && y < size;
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

function freezeRecord(record: Readonly<RailDepotRecord>): Readonly<RailDepotRecord> {
  return Object.freeze({
    id: record.id,
    name: record.name,
    tile: freezeTileCopy(record.tile),
    tiles: Object.freeze(record.tiles.map(freezeTileCopy)) as TileCoord[],
    trackTiles: Object.freeze(record.trackTiles.map(freezeTileCopy)) as TileCoord[],
  });
}

function copyRecord(record: Readonly<RailDepotRecord>): RailDepotRecord {
  return {
    id: record.id,
    name: record.name,
    tile: copyTile(record.tile),
    tiles: record.tiles.map(copyTile),
    trackTiles: record.trackTiles.map(copyTile),
  };
}

function validatePlacementState(state: GameState): string | null {
  if (!isRecord(state) || !isWhole(state.mapSize) || state.mapSize < 1) return 'Invalid map state.';
  const size = state.mapSize;
  const count = size * size;
  if (
    !Array.isArray(state.heights) ||
    state.heights.length !== count ||
    state.heights.some((height) => typeof height !== 'number' || !Number.isFinite(height) || height < 0)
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
  // Rail stations.
  if (isRecord(state.railStations) && Array.isArray(state.railStations.stations)) {
    for (const station of state.railStations.stations) {
      if (!isRecord(station) || !Array.isArray(station.tiles)) continue;
      for (const tile of station.tiles) {
        if (isRecord(tile)) add(tile.x, tile.y);
      }
    }
  }
  const clean = sanitizeRailDepotsState(state.railDepots, size);
  for (const depot of clean?.depots ?? []) {
    for (const tile of depot.tiles) add(tile.x, tile.y);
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

export function isRailDepotRecord(value: unknown, mapSize?: number): value is RailDepotRecord {
  if (!isRecord(value)) return false;
  if (!isPositiveInt(value.id)) return false;
  if (typeof value.name !== 'string' || value.name.trim().length === 0 || value.name.length > 80) return false;
  if (!isTileCoord(value.tile)) return false;
  if (!Array.isArray(value.tiles) || value.tiles.length !== RAIL_DEPOT_RULES.footprintTiles || !value.tiles.every(isTileCoord)) return false;
  if (!Array.isArray(value.trackTiles) || !value.trackTiles.every(isTileCoord)) return false;
  if (mapSize !== undefined) {
    if (!isWhole(mapSize) || mapSize < 1) return false;
    if (!value.tiles.every((tile) => inBounds(mapSize, tile.x, tile.y))) return false;
    if (!inBounds(mapSize, value.tile.x, value.tile.y)) return false;
  }
  // Footprint must be the 2x2 square from the anchor.
  for (let oy = 0; oy < 2; oy++) {
    for (let ox = 0; ox < 2; ox++) {
      const expected = { x: value.tile.x + ox, y: value.tile.y + oy };
      if (!value.tiles.some((tile) => tile.x === expected.x && tile.y === expected.y)) return false;
    }
  }
  return true;
}

export function isRailDepotsState(value: unknown, mapSize?: number): value is RailDepotsState {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.depots)) return false;
  if (!value.depots.every((depot) => isRailDepotRecord(depot, mapSize))) return false;
  const ids = new Set<number>();
  const footprint = new Set<string>();
  for (const depot of value.depots as RailDepotRecord[]) {
    if (ids.has(depot.id)) return false;
    ids.add(depot.id);
    for (const tile of depot.tiles) {
      const key = `${tile.x},${tile.y}`;
      if (footprint.has(key)) return false;
      footprint.add(key);
    }
  }
  return true;
}

export function createRailDepotsState(): RailDepotsState {
  return { version: 1, depots: [] };
}

export function listRailDepots(state: GameState): readonly Readonly<RailDepotRecord>[] {
  const clean = readRailDepotsState(state);
  return clean ? Object.freeze([...clean.depots]) : Object.freeze([]);
}

export function getRailDepotById(state: GameState, id: number): Readonly<RailDepotRecord> | null {
  if (!isPositiveInt(id)) return null;
  const clean = readRailDepotsState(state);
  if (!clean) return null;
  return clean.depots.find((depot) => depot.id === id) ?? null;
}

export function getRailDepotAt(state: GameState, x: number, y: number): Readonly<RailDepotRecord> | null {
  if (!isWhole(x) || !isWhole(y)) return null;
  const clean = readRailDepotsState(state);
  if (!clean) return null;
  return clean.depots.find((depot) => depot.tiles.some((tile) => tile.x === x && tile.y === y)) ?? null;
}

export function quoteRailDepotPlacement(
  state: GameState,
  input: { tile: TileCoord; name?: string },
): RailDepotPlacementQuote {
  const stateError = validatePlacementState(state);
  if (stateError) return Object.freeze({ ok: false, error: stateError });
  if (!isRecord(input)) return Object.freeze({ ok: false, error: 'Depot placement input is missing.' });
  if (!isWholeCoord(input.tile)) return Object.freeze({ ok: false, error: 'Depot anchor must be a whole tile coordinate.' });
  const size = state.mapSize;
  if (!inBounds(size, input.tile.x, input.tile.y)) return Object.freeze({ ok: false, error: 'Outside the map.' });
  const tiles: TileCoord[] = [];
  for (let oy = 0; oy < 2; oy++) {
    for (let ox = 0; ox < 2; ox++) {
      const point = { x: input.tile.x + ox, y: input.tile.y + oy };
      if (!inBounds(size, point.x, point.y)) return Object.freeze({ ok: false, error: 'Depot footprint is outside the map.' });
      tiles.push(point);
    }
  }
  tiles.sort(compareTiles);
  const heights = state.heights;
  const roads = state.roads;
  const occupied = collectOccupied(state);
  for (const tile of tiles) {
    const index = tile.y * size + tile.x;
    if (heights[index] <= 0) return Object.freeze({ ok: false, error: 'Cannot build on water.' });
    if (roads !== undefined && roads[index] === true) return Object.freeze({ ok: false, error: 'Cannot build a depot on a road.' });
    if (occupied.has(index)) return Object.freeze({ ok: false, error: 'This tile is already in use.' });
  }
  const trackSet = new Set(getRailTrackTiles(state).map((tile) => `${tile.x},${tile.y}`));
  let touchesTrack = false;
  const checked = new Set<string>();
  const adjacentTracks: TileCoord[] = [];
  for (const tile of tiles) {
    for (const [dx, dy] of NEIGHBORS_4) {
      const nx = tile.x + dx;
      const ny = tile.y + dy;
      if (!inBounds(size, nx, ny)) continue;
      const key = `${nx},${ny}`;
      if (checked.has(key)) continue;
      checked.add(key);
      if (trackSet.has(key)) {
        touchesTrack = true;
        adjacentTracks.push({ x: nx, y: ny });
      }
    }
  }
  if (!touchesTrack) return Object.freeze({ ok: false, error: 'Rail depots need an adjacent track tile.' });
  const uniqueTracks = adjacentTracks.filter(
    (tile, index, list) => list.findIndex((other) => other.x === tile.x && other.y === tile.y) === index,
  );
  if (input.name !== undefined) {
    if (typeof input.name !== 'string' || input.name.trim().length === 0 || input.name.length > 80) {
      return Object.freeze({ ok: false, error: 'Depot name must be 1-80 characters.' });
    }
  }
  return Object.freeze({
    ok: true,
    tile: freezeTileCopy(input.tile),
    tiles: Object.freeze(tiles.map(freezeTileCopy)) as TileCoord[],
    trackTiles: Object.freeze(uniqueTracks.map(freezeTileCopy)) as TileCoord[],
    cost: RAIL_DEPOT_RULES.baseCost,
  });
}

export function buildRailDepot(
  state: GameState,
  input: { tile: TileCoord; name?: string },
): RailDepotBuildResult {
  const quote = quoteRailDepotPlacement(state, input);
  if (!quote.ok) return { ok: false, error: quote.error, quote };
  if (typeof state.money !== 'number' || !Number.isFinite(state.money) || state.money < (quote.cost as number)) {
    return { ok: false, error: 'Not enough money.', quote };
  }
  const current = sanitizeRailDepotsState(state.railDepots, state.mapSize) ?? createRailDepotsState();
  while (current.depots.some((depot) => depot.id === state.nextId)) state.nextId += 1;
  const id = state.nextId;
  state.nextId += 1;
  const name =
    typeof input.name === 'string' && input.name.trim().length > 0
      ? input.name.trim()
      : `Rail Depot ${id}`;
  const record: RailDepotRecord = {
    id,
    name,
    tile: copyTile(quote.tile as TileCoord),
    tiles: (quote.tiles as readonly Readonly<TileCoord>[]).map(copyTile),
    trackTiles: (quote.trackTiles as readonly Readonly<TileCoord>[]).map(copyTile),
  };
  current.depots.push(record);
  current.depots.sort((a, b) => a.id - b.id);
  state.railDepots = current;
  state.money -= quote.cost as number;
  state.buildSpend =
    (typeof state.buildSpend === 'number' && Number.isFinite(state.buildSpend) ? state.buildSpend : 0) +
    (quote.cost as number);
  return { ok: true, depot: freezeRecord(record), quote };
}

export function removeRailDepot(state: GameState, id: number): RailDepotRemovalResult {
  const stateError = validatePlacementState(state);
  if (stateError) return { ok: false, error: stateError };
  if (!isPositiveInt(id)) return { ok: false, error: 'Depot id must be a positive whole number.' };
  if (state.railDepots === undefined) return { ok: false, error: `Unknown depot ${id}.` };
  const clean = sanitizeRailDepotsState(state.railDepots, state.mapSize);
  if (!clean) return { ok: false, error: 'Invalid rail depots state.' };
  const index = clean.depots.findIndex((depot) => depot.id === id);
  if (index === -1) return { ok: false, error: `Unknown depot ${id}.` };
  const [removed] = clean.depots.splice(index, 1);
  state.railDepots = clean;
  return {
    ok: true,
    removed: freezeRecord(removed!),
    freedTiles: Object.freeze(removed!.tiles.map(freezeTileCopy)) as TileCoord[],
  };
}

export function removeRailDepotAt(state: GameState, x: number, y: number): RailDepotRemovalResult {
  if (!isWhole(x) || !isWhole(y)) return { ok: false, error: 'Invalid tile coordinate.' };
  const depot = getRailDepotAt(state, x, y);
  if (!depot) return { ok: false, error: 'No rail depot on this tile.' };
  return removeRailDepot(state, depot.id);
}

export function bulldozeRailDepotAt(state: GameState, x: number, y: number): RailDepotRemovalResult {
  return removeRailDepotAt(state, x, y);
}

export function sanitizeRailDepotsState(value: unknown, mapSize: number): RailDepotsState | null {
  if (!isWhole(mapSize) || mapSize < 1) return null;
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.depots)) return null;
  const depots: RailDepotRecord[] = [];
  const ids = new Set<number>();
  const footprint = new Set<number>();
  for (const raw of value.depots) {
    if (!isRailDepotRecord(raw, mapSize)) continue;
    if (ids.has(raw.id)) continue;
    let overlaps = false;
    for (const tile of raw.tiles) {
      if (footprint.has(tile.y * mapSize + tile.x)) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) continue;
    ids.add(raw.id);
    for (const tile of raw.tiles) footprint.add(tile.y * mapSize + tile.x);
    depots.push(copyRecord(raw));
  }
  depots.sort((a, b) => a.id - b.id);
  return { version: 1, depots };
}

export function readRailDepotsState(state: GameState): Readonly<RailDepotsState> | null {
  if (!isRecord(state) || !isWhole(state.mapSize) || state.mapSize < 1) return null;
  const clean = sanitizeRailDepotsState(state.railDepots, state.mapSize);
  if (!clean) return null;
  return Object.freeze({
    version: 1 as const,
    depots: Object.freeze(clean.depots.map((depot) => freezeRecord(depot))) as RailDepotRecord[],
  });
}

// Re-export getRailTrackTiles for tests.
export { getRailTrackTiles } from './stations';
