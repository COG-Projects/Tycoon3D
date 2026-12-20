import type { Orientation } from '../../data/orientation';
import type { GameState, TileCoord } from '../types';
import { getRailGraph } from './graph';
import { getStopLayout, STOP_BAY_RULES } from '../roads/stops';

// RD-018 rail stations. Plain TypeScript, no Three.js.
//
// A rail station is a 1x3 platform beside a track tile. It holds one bay per platform
// (1-4 bays) and uses the multi-bay queue rules (STOP_BAY_RULES from RD-008). Placement
// previews cost and footprint before commit and requires an adjacent rail track tile.
//
// Station records live in the optional GameState.railStations field as plain JSON:
// { version: 1, stations: RailStationRecord[] }. The bay queue is runtime state
// (RailStationBayController) and is not saved.

export const RAIL_STATION_RULES = Object.freeze({
  minBays: STOP_BAY_RULES.minBays,
  maxBays: STOP_BAY_RULES.maxBays,
  capacityPerBay: STOP_BAY_RULES.capacityPerBay,
  baseCost: 1800,
  extraBayCost: 1200,
  footprintTiles: 3,
});

export interface RailStationRecord {
  id: number;
  name: string;
  tile: TileCoord;
  orientation: number;
  tiles: TileCoord[];
  entry: TileCoord;
  exit: TileCoord;
  bays: number;
  trackTiles: TileCoord[];
}

export interface RailStationsState {
  version: 1;
  stations: RailStationRecord[];
}

export interface RailStationPlacementQuote {
  readonly ok: boolean;
  readonly error?: string;
  readonly tile?: Readonly<TileCoord>;
  readonly orientation?: number;
  readonly bays?: number;
  readonly tiles?: readonly Readonly<TileCoord>[];
  readonly entry?: Readonly<TileCoord>;
  readonly exit?: Readonly<TileCoord>;
  readonly trackTiles?: readonly Readonly<TileCoord>[];
  readonly capacity?: number;
  readonly cost?: number;
}

export interface RailStationBuildResult {
  ok: boolean;
  error?: string;
  station?: Readonly<RailStationRecord>;
  quote?: RailStationPlacementQuote;
}

export interface RailStationRemovalResult {
  ok: boolean;
  error?: string;
  removed?: Readonly<RailStationRecord>;
  freedTiles?: readonly Readonly<TileCoord>[];
}

export interface RailStationGrant {
  readonly stationId: number;
  readonly granted: number;
}

declare module '../types' {
  interface GameState {
    railStations?: RailStationsState;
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

function freezeRecord(record: Readonly<RailStationRecord>): Readonly<RailStationRecord> {
  return Object.freeze({
    id: record.id,
    name: record.name,
    tile: freezeTileCopy(record.tile),
    orientation: record.orientation,
    tiles: Object.freeze(record.tiles.map(freezeTileCopy)) as TileCoord[],
    entry: freezeTileCopy(record.entry),
    exit: freezeTileCopy(record.exit),
    bays: record.bays,
    trackTiles: Object.freeze(record.trackTiles.map(freezeTileCopy)) as TileCoord[],
  });
}

function copyRecord(record: Readonly<RailStationRecord>): RailStationRecord {
  return {
    id: record.id,
    name: record.name,
    tile: copyTile(record.tile),
    orientation: record.orientation,
    tiles: record.tiles.map(copyTile),
    entry: copyTile(record.entry),
    exit: copyTile(record.exit),
    bays: record.bays,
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

export function getRailTrackTiles(state: GameState): TileCoord[] {
  const tiles: TileCoord[] = [];
  const seen = new Set<string>();
  try {
    const graph = getRailGraph(state);
    for (const tile of graph.tiles) {
      const key = `${tile.x},${tile.y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      tiles.push({ x: tile.x, y: tile.y });
    }
  } catch {
    // Fall back to the stored rail tile list when the graph cannot be built.
  }
  if (tiles.length === 0 && isRecord(state.rail) && Array.isArray(state.rail.tiles)) {
    for (const tile of state.rail.tiles) {
      if (!isTileCoord(tile)) continue;
      const key = `${tile.x},${tile.y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      tiles.push({ x: tile.x, y: tile.y });
    }
  }
  tiles.sort(compareTiles);
  return tiles;
}

// Use the same rail station layout math as the generic stop bay module: the platform runs
// perpendicular to the facing direction on the track side, and the entry and exit tiles sit
// at the two ends of the facing edge (anchor + facing +/- platform).
function stationLayout(anchor: TileCoord, orientation: number) {
  return getStopLayout('rail_station', anchor, orientation as Orientation);
}

function stationFootprint(anchor: TileCoord, orientation: number): TileCoord[] {
  return stationLayout(anchor, orientation).tiles.map(copyTile);
}

function stationEntryExit(anchor: TileCoord, orientation: number): {
  entry: TileCoord;
  exit: TileCoord;
} {
  const layout = stationLayout(anchor, orientation);
  return {
    entry: copyTile(layout.entry),
    exit: copyTile(layout.exit),
  };
}

function collectOccupied(state: GameState): Set<number> {
  const size = state.mapSize;
  const occupied = new Set<number>();
  const add = (x: unknown, y: unknown): void => {
    if (!isWhole(x) || !isWhole(y) || !inBounds(size, x, y)) return;
    occupied.add(y * size + x);
  };
  const clean = sanitizeRailStationsState(state.railStations, size);
  for (const station of clean?.stations ?? []) {
    for (const tile of station.tiles) add(tile.x, tile.y);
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

function failQuote(error: string): RailStationPlacementQuote {
  return Object.freeze({ ok: false, error });
}

export function quoteRailStationPlacement(
  state: GameState,
  input: { tile: TileCoord; orientation?: number; bays?: number; name?: string },
  _options: { trackTiles?: readonly TileCoord[] } = {},
): RailStationPlacementQuote {
  const stateError = validatePlacementState(state);
  if (stateError) return failQuote(stateError);
  if (!isRecord(input)) return failQuote('Station placement input is missing.');
  if (!isTileCoord(input.tile)) return failQuote('Station anchor must be a whole tile coordinate.');
  const orientation = input.orientation ?? 0;
  if (!isWhole(orientation) || orientation < 0 || orientation > 3) {
    return failQuote(`Invalid station orientation: ${String(orientation)}.`);
  }
  const bays = input.bays ?? 1;
  if (!isWhole(bays) || bays < RAIL_STATION_RULES.minBays || bays > RAIL_STATION_RULES.maxBays) {
    return failQuote(
      `Station bays must be a whole number from ${RAIL_STATION_RULES.minBays} to ${RAIL_STATION_RULES.maxBays}.`,
    );
  }
  if (input.name !== undefined) {
    if (typeof input.name !== 'string' || input.name.trim().length === 0 || input.name.length > 80) {
      return failQuote('Station name must be 1-80 characters.');
    }
  }
  const size = state.mapSize;
  if (!inBounds(size, input.tile.x, input.tile.y)) return failQuote('Outside the map.');
  const tiles = stationFootprint(input.tile, orientation);
  for (const tile of tiles) {
    if (!inBounds(size, tile.x, tile.y)) return failQuote('Station footprint is outside the map.');
  }
  const { entry, exit } = stationEntryExit(input.tile, orientation);
  if (!inBounds(size, entry.x, entry.y) || !inBounds(size, exit.x, exit.y)) {
    return failQuote('Station entry or exit tile is outside the map.');
  }
  const heights = state.heights;
  const roads = state.roads;
  const occupied = collectOccupied(state);
  for (const tile of tiles) {
    const index = tile.y * size + tile.x;
    if (heights[index] <= 0) return failQuote('Cannot build on water.');
    if (roads !== undefined && roads[index] === true) return failQuote('Cannot build a station on a road.');
    if (occupied.has(index)) return failQuote('This tile is already in use.');
  }
  const entryIndex = entry.y * size + entry.x;
  const exitIndex = exit.y * size + exit.x;
  if (heights[entryIndex] <= 0 || heights[exitIndex] <= 0) {
    return failQuote('Station entry and exit tiles must be on land.');
  }
  if (occupied.has(entryIndex) || occupied.has(exitIndex)) {
    return failQuote('Station entry or exit tile is blocked.');
  }
  const tracks = getRailTrackTiles(state);
  const trackSet = new Set(tracks.map((tile) => `${tile.x},${tile.y}`));
  let touchesTrack = false;
  const checked = new Set<string>();
  for (const tile of tiles) {
    for (const [dx, dy] of NEIGHBORS_4) {
      const nx = tile.x + dx;
      const ny = tile.y + dy;
      if (!inBounds(size, nx, ny)) continue;
      const key = `${nx},${ny}`;
      if (checked.has(key)) continue;
      checked.add(key);
      if (trackSet.has(key)) touchesTrack = true;
    }
  }
  if (!touchesTrack) return failQuote('Rail stations need an adjacent track tile.');
  // The platform must face rail on its entry/exit edge. The entry tile is the canonical
  // facing edge start; a track that reaches the exit end of the same edge can also serve
  // the station (for example a rival line that ends at the platform edge).
  const entryHasTrack = trackSet.has(`${entry.x},${entry.y}`);
  const exitHasTrack = trackSet.has(`${exit.x},${exit.y}`);
  if (!entryHasTrack && !exitHasTrack) {
    return failQuote('Rail station entry tile must carry rail track.');
  }
  const cost = RAIL_STATION_RULES.baseCost + (bays - 1) * RAIL_STATION_RULES.extraBayCost;
  const adjacentTracks: TileCoord[] = [];
  for (const tile of tiles) {
    for (const [dx, dy] of NEIGHBORS_4) {
      const nx = tile.x + dx;
      const ny = tile.y + dy;
      if (!inBounds(size, nx, ny)) continue;
      if (trackSet.has(`${nx},${ny}`)) adjacentTracks.push({ x: nx, y: ny });
    }
  }
  const uniqueTracks = adjacentTracks.filter(
    (tile, index, list) => list.findIndex((other) => other.x === tile.x && other.y === tile.y) === index,
  );
  return Object.freeze({
    ok: true,
    tile: freezeTileCopy(input.tile),
    orientation,
    bays,
    tiles: Object.freeze(tiles.map(freezeTileCopy)) as TileCoord[],
    entry: freezeTileCopy(entry),
    exit: freezeTileCopy(exit),
    trackTiles: Object.freeze(uniqueTracks.map(freezeTileCopy)) as TileCoord[],
    capacity: RAIL_STATION_RULES.capacityPerBay * bays,
    cost,
  });
}

export function buildRailStation(
  state: GameState,
  input: { tile: TileCoord; orientation?: number; bays?: number; name?: string },
  options: { trackTiles?: readonly TileCoord[] } = {},
): RailStationBuildResult {
  const quote = quoteRailStationPlacement(state, input, options);
  if (!quote.ok) return { ok: false, error: quote.error, quote };
  if (typeof state.money !== 'number' || !Number.isFinite(state.money) || state.money < (quote.cost as number)) {
    return { ok: false, error: 'Not enough money.', quote };
  }
  const current = sanitizeRailStationsState(state.railStations, state.mapSize) ?? createRailStationsState();
  while (current.stations.some((station) => station.id === state.nextId)) state.nextId += 1;
  const id = state.nextId;
  state.nextId += 1;
  const name =
    typeof input.name === 'string' && input.name.trim().length > 0
      ? input.name.trim()
      : `Rail Station ${id}`;
  const record: RailStationRecord = {
    id,
    name,
    tile: copyTile(quote.tile as TileCoord),
    orientation: quote.orientation as number,
    tiles: (quote.tiles as readonly Readonly<TileCoord>[]).map(copyTile),
    entry: copyTile(quote.entry as TileCoord),
    exit: copyTile(quote.exit as TileCoord),
    bays: quote.bays as number,
    trackTiles: (quote.trackTiles as readonly Readonly<TileCoord>[]).map(copyTile),
  };
  current.stations.push(record);
  current.stations.sort((a, b) => a.id - b.id);
  state.railStations = current;
  state.money -= quote.cost as number;
  state.buildSpend =
    (typeof state.buildSpend === 'number' && Number.isFinite(state.buildSpend) ? state.buildSpend : 0) +
    (quote.cost as number);
  return { ok: true, station: freezeRecord(record), quote };
}

export function sanitizeRailStationsState(value: unknown, mapSize: number): RailStationsState | null {
  if (!isWhole(mapSize) || mapSize < 1) return null;
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.stations)) return null;
  const stations: RailStationRecord[] = [];
  const ids = new Set<number>();
  const footprint = new Set<number>();
  for (const raw of value.stations) {
    if (!isRailStationRecord(raw, mapSize)) continue;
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
    stations.push(copyRecord(raw));
  }
  stations.sort((a, b) => a.id - b.id);
  return { version: 1, stations };
}

export function isRailStationRecord(value: unknown, mapSize?: number): value is RailStationRecord {
  if (!isRecord(value)) return false;
  if (!isPositiveInt(value.id)) return false;
  if (typeof value.name !== 'string' || value.name.trim().length === 0 || value.name.length > 80) return false;
  if (!isTileCoord(value.tile)) return false;
  if (!isWhole(value.orientation) || value.orientation < 0 || value.orientation > 3) return false;
  if (!isWhole(value.bays) || value.bays < RAIL_STATION_RULES.minBays || value.bays > RAIL_STATION_RULES.maxBays) return false;
  if (!Array.isArray(value.tiles) || value.tiles.length !== RAIL_STATION_RULES.footprintTiles || !value.tiles.every(isTileCoord)) return false;
  if (!isTileCoord(value.entry) || !isTileCoord(value.exit)) return false;
  if (!Array.isArray(value.trackTiles) || !value.trackTiles.every(isTileCoord)) return false;
  if (mapSize !== undefined) {
    if (!isWhole(mapSize) || mapSize < 1) return false;
    if (!value.tiles.every((tile) => inBounds(mapSize, tile.x, tile.y))) return false;
    if (!inBounds(mapSize, value.tile.x, value.tile.y)) return false;
    if (!inBounds(mapSize, value.entry.x, value.entry.y) || !inBounds(mapSize, value.exit.x, value.exit.y)) return false;
  }
  return true;
}

export function isRailStationsState(value: unknown, mapSize?: number): value is RailStationsState {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.stations)) return false;
  if (!value.stations.every((station) => isRailStationRecord(station, mapSize))) return false;
  const ids = new Set<number>();
  const footprint = new Set<string>();
  for (const station of value.stations as RailStationRecord[]) {
    if (ids.has(station.id)) return false;
    ids.add(station.id);
    for (const tile of station.tiles) {
      const key = `${tile.x},${tile.y}`;
      if (footprint.has(key)) return false;
      footprint.add(key);
    }
  }
  return true;
}

export function createRailStationsState(): RailStationsState {
  return { version: 1, stations: [] };
}

export function readRailStationsState(state: GameState): Readonly<RailStationsState> | null {
  if (!isRecord(state) || !isWhole(state.mapSize) || state.mapSize < 1) return null;
  const clean = sanitizeRailStationsState(state.railStations, state.mapSize);
  if (!clean) return null;
  return Object.freeze({
    version: 1 as const,
    stations: Object.freeze(clean.stations.map((station) => freezeRecord(station))) as RailStationRecord[],
  });
}

export function listRailStations(state: GameState): readonly Readonly<RailStationRecord>[] {
  const clean = readRailStationsState(state);
  return clean ? Object.freeze([...clean.stations]) : Object.freeze([]);
}

export function getRailStationById(state: GameState, id: number): Readonly<RailStationRecord> | null {
  if (!isPositiveInt(id)) return null;
  const clean = readRailStationsState(state);
  if (!clean) return null;
  return clean.stations.find((station) => station.id === id) ?? null;
}

export function getRailStationAt(state: GameState, x: number, y: number): Readonly<RailStationRecord> | null {
  if (!isWhole(x) || !isWhole(y)) return null;
  const clean = readRailStationsState(state);
  if (!clean) return null;
  return clean.stations.find((station) => station.tiles.some((tile) => tile.x === x && tile.y === y)) ?? null;
}

export function removeRailStation(state: GameState, id: number): RailStationRemovalResult {
  const stateError = validatePlacementState(state);
  if (stateError) return { ok: false, error: stateError };
  if (!isPositiveInt(id)) return { ok: false, error: 'Station id must be a positive whole number.' };
  if (state.railStations === undefined) return { ok: false, error: `Unknown station ${id}.` };
  const clean = sanitizeRailStationsState(state.railStations, state.mapSize);
  if (!clean) return { ok: false, error: 'Invalid rail stations state.' };
  const index = clean.stations.findIndex((station) => station.id === id);
  if (index === -1) return { ok: false, error: `Unknown station ${id}.` };
  const [removed] = clean.stations.splice(index, 1);
  state.railStations = clean;
  return {
    ok: true,
    removed: freezeRecord(removed!),
    freedTiles: Object.freeze(removed!.tiles.map(freezeTileCopy)) as TileCoord[],
  };
}

export function removeRailStationAt(state: GameState, x: number, y: number): RailStationRemovalResult {
  if (!isWhole(x) || !isWhole(y)) return { ok: false, error: 'Invalid tile coordinate.' };
  const station = getRailStationAt(state, x, y);
  if (!station) return { ok: false, error: 'No rail station on this tile.' };
  return removeRailStation(state, station.id);
}

export function bulldozeRailStationAt(state: GameState, x: number, y: number): RailStationRemovalResult {
  return removeRailStationAt(state, x, y);
}

// Runtime bay queue for rail stations (one bay per platform).
import { DockBayController } from '../water/docks';

export class RailStationBayController extends DockBayController {}
