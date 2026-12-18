import type { GameState, TileCoord } from '../types';

// RD-020 airports. Plain TypeScript, no Three.js.
//
// Airport kinds from FLT-015 section 3.4 / 7:
// - airstrip: 3x3 flat land, $6,000, 1 bay, accepts Feeder aircraft.
// - regional: 5x5 flat land, $18,000, 2 bays, accepts Feeder and Regional aircraft.
// - international: 7x7 flat land, $45,000, 4 bays, accepts all aircraft.
// - hangar: 2x2 flat land, $2,000, 0 bays, builds/refits/services aircraft.
//
// Placement requires flat land (max height step 1 across the footprint) and no water.
// Records live in the optional GameState.airports field as plain JSON:
// { version: 1, airports: AirportRecord[] }. The runway queue is runtime state
// (AirportRunwayController) and is not saved.

export type AirportKind = 'airstrip' | 'regional' | 'international' | 'hangar';
export type AircraftClass = 'feeder' | 'regional' | 'jet' | 'wide_body';

export const AIRPORT_KINDS: readonly AirportKind[] = Object.freeze([
  'airstrip',
  'regional',
  'international',
  'hangar',
]);

export const AIRCRAFT_CLASSES: readonly AircraftClass[] = Object.freeze([
  'feeder',
  'regional',
  'jet',
  'wide_body',
]);

export interface AirportKindDef {
  readonly kind: AirportKind;
  readonly label: string;
  readonly role: 'airport' | 'hangar';
  readonly footprintSize: number;
  readonly footprintTiles: number;
  readonly baseCost: number;
  readonly bays: number;
  readonly maxAircraftClass: AircraftClass;
  readonly minAircraftClass: AircraftClass;
}

export const AIRPORT_KIND_DEFS: Readonly<Record<AirportKind, AirportKindDef>> = Object.freeze({
  airstrip: Object.freeze({
    kind: 'airstrip' as const,
    label: 'Airstrip',
    role: 'airport' as const,
    footprintSize: 3,
    footprintTiles: 9,
    baseCost: 6000,
    bays: 1,
    maxAircraftClass: 'feeder' as const,
    minAircraftClass: 'feeder' as const,
  }),
  regional: Object.freeze({
    kind: 'regional' as const,
    label: 'Regional Airport',
    role: 'airport' as const,
    footprintSize: 5,
    footprintTiles: 25,
    baseCost: 18000,
    bays: 2,
    maxAircraftClass: 'regional' as const,
    minAircraftClass: 'feeder' as const,
  }),
  international: Object.freeze({
    kind: 'international' as const,
    label: 'International Airport',
    role: 'airport' as const,
    footprintSize: 7,
    footprintTiles: 49,
    baseCost: 45000,
    bays: 4,
    maxAircraftClass: 'wide_body' as const,
    minAircraftClass: 'feeder' as const,
  }),
  hangar: Object.freeze({
    kind: 'hangar' as const,
    label: 'Hangar',
    role: 'hangar' as const,
    footprintSize: 2,
    footprintTiles: 4,
    baseCost: 2000,
    bays: 0,
    maxAircraftClass: 'wide_body' as const,
    minAircraftClass: 'feeder' as const,
  }),
});

export const AIRPORT_RULES = Object.freeze({
  maxBays: 4,
  minBays: 1,
  maxNameLength: 80,
  maxFootprintHeightStep: 1,
});

export interface AirportRecord {
  id: number;
  kind: AirportKind;
  name: string;
  tile: TileCoord;
  tiles: TileCoord[];
  bays: number;
}

export interface AirportsState {
  version: 1;
  airports: AirportRecord[];
}

export interface AirportPlacementQuote {
  readonly ok: boolean;
  readonly error?: string;
  readonly kind?: AirportKind;
  readonly label?: string;
  readonly role?: 'airport' | 'hangar';
  readonly tile?: Readonly<TileCoord>;
  readonly tiles?: readonly Readonly<TileCoord>[];
  readonly bays?: number;
  readonly maxAircraftClass?: AircraftClass;
  readonly cost?: number;
}

export interface AirportBuildResult {
  ok: boolean;
  error?: string;
  airport?: Readonly<AirportRecord>;
  quote?: AirportPlacementQuote;
}

export interface AirportRemovalResult {
  ok: boolean;
  error?: string;
  removed?: Readonly<AirportRecord>;
  freedTiles?: readonly Readonly<TileCoord>[];
}

export interface AirportGrant {
  readonly airportId: number;
  readonly granted: number;
}

declare module '../types' {
  interface GameState {
    airports?: AirportsState;
  }
}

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

function freezeRecord(record: Readonly<AirportRecord>): Readonly<AirportRecord> {
  return Object.freeze({
    id: record.id,
    kind: record.kind,
    name: record.name,
    tile: freezeTileCopy(record.tile),
    tiles: Object.freeze(record.tiles.map(freezeTileCopy)) as TileCoord[],
    bays: record.bays,
  });
}

function copyRecord(record: Readonly<AirportRecord>): AirportRecord {
  return {
    id: record.id,
    kind: record.kind,
    name: record.name,
    tile: copyTile(record.tile),
    tiles: record.tiles.map(copyTile),
    bays: record.bays,
  };
}

export function isAirportKind(value: unknown): value is AirportKind {
  return typeof value === 'string' && (AIRPORT_KINDS as readonly string[]).includes(value);
}

export function isAircraftClass(value: unknown): value is AircraftClass {
  return typeof value === 'string' && (AIRCRAFT_CLASSES as readonly string[]).includes(value);
}

/** Aircraft class rank: feeder 0, regional 1, jet 2, wide_body 3. */
export function aircraftClassRank(value: AircraftClass): number {
  return AIRCRAFT_CLASSES.indexOf(value);
}

/** True when the airport kind can serve this aircraft class. */
export function airportAcceptsAircraft(kind: AirportKind, aircraftClass: AircraftClass): boolean {
  if (!isAirportKind(kind) || !isAircraftClass(aircraftClass)) return false;
  const def = AIRPORT_KIND_DEFS[kind];
  if (def.role !== 'airport') return false;
  return (
    aircraftClassRank(aircraftClass) >= aircraftClassRank(def.minAircraftClass) &&
    aircraftClassRank(aircraftClass) <= aircraftClassRank(def.maxAircraftClass)
  );
}

export function airportFootprint(kind: AirportKind, tile: TileCoord): readonly Readonly<TileCoord>[] {
  if (!isAirportKind(kind)) throw new Error(`Unknown airport kind: ${String(kind)}.`);
  if (!isWholeCoord(tile)) throw new Error('Airport anchor must be a whole tile coordinate.');
  const size = AIRPORT_KIND_DEFS[kind].footprintSize;
  const tiles: TileCoord[] = [];
  for (let oy = 0; oy < size; oy++) {
    for (let ox = 0; ox < size; ox++) tiles.push({ x: tile.x + ox, y: tile.y + oy });
  }
  tiles.sort(compareTiles);
  return Object.freeze(tiles.map(freezeTileCopy));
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
  const clean = sanitizeAirportsState(state.airports, size);
  for (const airport of clean?.airports ?? []) {
    for (const tile of airport.tiles) add(tile.x, tile.y);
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

function failQuote(error: string): AirportPlacementQuote {
  return Object.freeze({ ok: false, error });
}

export function quoteAirportPlacement(
  state: GameState,
  kind: AirportKind,
  tile: TileCoord,
  options: { name?: string } = {},
): AirportPlacementQuote {
  const stateError = validatePlacementState(state);
  if (stateError) return failQuote(stateError);
  if (!isAirportKind(kind)) return failQuote(`Unknown airport kind: ${String(kind)}.`);
  if (!isWholeCoord(tile)) return failQuote('Airport anchor must be a whole tile coordinate.');
  if (options.name !== undefined) {
    if (typeof options.name !== 'string' || options.name.trim().length === 0 || options.name.length > AIRPORT_RULES.maxNameLength) {
      return failQuote('Airport name must be 1-80 characters.');
    }
  }
  const size = state.mapSize;
  if (!inBounds(size, tile.x, tile.y)) return failQuote('Outside the map.');
  const def = AIRPORT_KIND_DEFS[kind];
  const footprint = airportFootprint(kind, tile).map(copyTile);
  for (const point of footprint) {
    if (!inBounds(size, point.x, point.y)) return failQuote('Airport footprint is outside the map.');
  }
  const heights = state.heights;
  const roads = state.roads;
  const occupied = collectOccupied(state);
  let minHeight = Infinity;
  let maxHeight = -Infinity;
  for (const point of footprint) {
    const index = point.y * size + point.x;
    const height = heights[index];
    if (height <= 0) return failQuote('Cannot build on water.');
    if (roads !== undefined && roads[index] === true) return failQuote('Cannot build an airport on a road.');
    if (occupied.has(index)) return failQuote('This tile is already in use.');
    if (height < minHeight) minHeight = height;
    if (height > maxHeight) maxHeight = height;
  }
  if (maxHeight - minHeight > AIRPORT_RULES.maxFootprintHeightStep) {
    return failQuote('Airport footprint must be nearly flat (height difference at most 1).');
  }
  return Object.freeze({
    ok: true,
    kind,
    label: def.label,
    role: def.role,
    tile: freezeTileCopy(tile),
    tiles: Object.freeze(footprint.map(freezeTileCopy)) as TileCoord[],
    bays: def.bays,
    maxAircraftClass: def.maxAircraftClass,
    cost: def.baseCost,
  });
}

export function buildAirport(
  state: GameState,
  kind: AirportKind,
  tile: TileCoord,
  options: { name?: string } = {},
): AirportBuildResult {
  const quote = quoteAirportPlacement(state, kind, tile, options);
  if (!quote.ok) return { ok: false, error: quote.error, quote };
  if (typeof state.money !== 'number' || !Number.isFinite(state.money) || state.money < (quote.cost as number)) {
    return { ok: false, error: 'Not enough money.', quote };
  }
  const current = sanitizeAirportsState(state.airports, state.mapSize) ?? createAirportsState();
  while (current.airports.some((airport) => airport.id === state.nextId)) state.nextId += 1;
  const id = state.nextId;
  state.nextId += 1;
  const def = AIRPORT_KIND_DEFS[kind];
  const name =
    typeof options.name === 'string' && options.name.trim().length > 0
      ? options.name.trim()
      : `${def.label} ${id}`;
  const record: AirportRecord = {
    id,
    kind,
    name,
    tile: copyTile(quote.tile as TileCoord),
    tiles: (quote.tiles as readonly Readonly<TileCoord>[]).map(copyTile),
    bays: quote.bays as number,
  };
  current.airports.push(record);
  current.airports.sort((a, b) => a.id - b.id);
  state.airports = current;
  state.money -= quote.cost as number;
  state.buildSpend =
    (typeof state.buildSpend === 'number' && Number.isFinite(state.buildSpend) ? state.buildSpend : 0) +
    (quote.cost as number);
  return { ok: true, airport: freezeRecord(record), quote };
}

export function sanitizeAirportsState(value: unknown, mapSize: number): AirportsState | null {
  if (!isWhole(mapSize) || mapSize < 1) return null;
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.airports)) return null;
  const airports: AirportRecord[] = [];
  const ids = new Set<number>();
  const footprint = new Set<number>();
  for (const raw of value.airports) {
    if (!isAirportRecord(raw, mapSize)) continue;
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
    airports.push(copyRecord(raw));
  }
  airports.sort((a, b) => a.id - b.id);
  return { version: 1, airports };
}

export function isAirportRecord(value: unknown, mapSize?: number): value is AirportRecord {
  if (!isRecord(value)) return false;
  if (!isPositiveInt(value.id) || !isAirportKind(value.kind)) return false;
  const def = AIRPORT_KIND_DEFS[value.kind];
  if (typeof value.name !== 'string' || value.name.trim().length === 0 || value.name.length > AIRPORT_RULES.maxNameLength) return false;
  if (!isTileCoord(value.tile)) return false;
  if (!Array.isArray(value.tiles) || value.tiles.length !== def.footprintTiles || !value.tiles.every(isTileCoord)) return false;
  if (value.bays !== def.bays) return false;
  if (mapSize !== undefined) {
    if (!isWhole(mapSize) || mapSize < 1) return false;
    if (!value.tiles.every((tile) => inBounds(mapSize, tile.x, tile.y))) return false;
    if (!inBounds(mapSize, value.tile.x, value.tile.y)) return false;
  }
  // Footprint must be the square from the anchor.
  const size = def.footprintSize;
  for (let oy = 0; oy < size; oy++) {
    for (let ox = 0; ox < size; ox++) {
      const expected = { x: value.tile.x + ox, y: value.tile.y + oy };
      if (!value.tiles.some((tile) => tile.x === expected.x && tile.y === expected.y)) return false;
    }
  }
  return true;
}

export function isAirportsState(value: unknown, mapSize?: number): value is AirportsState {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.airports)) return false;
  if (!value.airports.every((airport) => isAirportRecord(airport, mapSize))) return false;
  const ids = new Set<number>();
  const footprint = new Set<string>();
  for (const airport of value.airports as AirportRecord[]) {
    if (ids.has(airport.id)) return false;
    ids.add(airport.id);
    for (const tile of airport.tiles) {
      const key = `${tile.x},${tile.y}`;
      if (footprint.has(key)) return false;
      footprint.add(key);
    }
  }
  return true;
}

export function createAirportsState(): AirportsState {
  return { version: 1, airports: [] };
}

export function readAirportsState(state: GameState): Readonly<AirportsState> | null {
  if (!isRecord(state) || !isWhole(state.mapSize) || state.mapSize < 1) return null;
  const clean = sanitizeAirportsState(state.airports, state.mapSize);
  if (!clean) return null;
  return Object.freeze({
    version: 1 as const,
    airports: Object.freeze(clean.airports.map((airport) => freezeRecord(airport))) as AirportRecord[],
  });
}

export function listAirports(state: GameState): readonly Readonly<AirportRecord>[] {
  const clean = readAirportsState(state);
  return clean ? Object.freeze([...clean.airports]) : Object.freeze([]);
}

export function getAirportById(state: GameState, id: number): Readonly<AirportRecord> | null {
  if (!isPositiveInt(id)) return null;
  const clean = readAirportsState(state);
  if (!clean) return null;
  return clean.airports.find((airport) => airport.id === id) ?? null;
}

export function getAirportAt(state: GameState, x: number, y: number): Readonly<AirportRecord> | null {
  if (!isWhole(x) || !isWhole(y)) return null;
  const clean = readAirportsState(state);
  if (!clean) return null;
  return clean.airports.find((airport) => airport.tiles.some((tile) => tile.x === x && tile.y === y)) ?? null;
}

export function removeAirport(state: GameState, id: number): AirportRemovalResult {
  const stateError = validatePlacementState(state);
  if (stateError) return { ok: false, error: stateError };
  if (!isPositiveInt(id)) return { ok: false, error: 'Airport id must be a positive whole number.' };
  if (state.airports === undefined) return { ok: false, error: `Unknown airport ${id}.` };
  const clean = sanitizeAirportsState(state.airports, state.mapSize);
  if (!clean) return { ok: false, error: 'Invalid airports state.' };
  const index = clean.airports.findIndex((airport) => airport.id === id);
  if (index === -1) return { ok: false, error: `Unknown airport ${id}.` };
  const [removed] = clean.airports.splice(index, 1);
  state.airports = clean;
  return {
    ok: true,
    removed: freezeRecord(removed!),
    freedTiles: Object.freeze(removed!.tiles.map(freezeTileCopy)) as TileCoord[],
  };
}

export function removeAirportAt(state: GameState, x: number, y: number): AirportRemovalResult {
  if (!isWhole(x) || !isWhole(y)) return { ok: false, error: 'Invalid tile coordinate.' };
  const airport = getAirportAt(state, x, y);
  if (!airport) return { ok: false, error: 'No airport on this tile.' };
  return removeAirport(state, airport.id);
}

export function bulldozeAirportAt(state: GameState, x: number, y: number): AirportRemovalResult {
  return removeAirportAt(state, x, y);
}

// Runtime runway queue: one movement at a time per airport, extra planes wait in the air.
import { DockBayController } from '../water/docks';

export class AirportRunwayController extends DockBayController {
  registerAirport(airportId: number, bays: number): boolean {
    return this.registerDock(airportId, bays >= 1 ? 1 : 0);
  }
}
