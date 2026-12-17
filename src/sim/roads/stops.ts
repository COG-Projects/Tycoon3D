import { COSTS } from '../../data/costs';
import { getOrientation, isOrientation, type Orientation } from '../../data/orientation';
import { SETTINGS } from '../../data/settings';
import { catchmentRadius as computeCatchmentRadius, stopRoadReach } from '../cargo/catchment';
import {
  STOP_KINDS,
  isStopKind,
  type Stop,
  type StopId,
  type StopKind,
} from '../fleet/types';
import type { ActionResult, GameState, TileCoord } from '../types';

// RD-008 multi-bay stops and terminals. Plain TypeScript, no Three.js.
//
// Every stop kind (truck_stop, rail_station, dock, airport) supports 1-4 bays with a
// footprint, an entry tile and an exit tile. Cargo capacity and catchment scale with bays:
// capacity = 10 * bays, catchment radius = 4 + (bays - 1) tiles and road reach = 2 * radius
// from CRG-007. The same rules apply to rail stations, docks and airports (FLT-015).
//
// Footprints by kind and orientation (orientation points at the service side):
// - truck_stop: 1x1 anchor. Entry is the facing neighbor, exit is the rear neighbor.
// - rail_station: 1x3 platform line across the facing axis. Entry and exit are the two
//   track-side ends. A placement needs an adjacent track tile from options.trackTiles.
// - dock: 1x1 shore anchor facing water. Entry and exit are the water access tile in front.
// - airport: 3x3 airfield centered on the anchor. Entry and exit sit past the runway ends.
//
// Placements live in the optional GameState.stopBays field as plain JSON:
// { version: 1, stops: [{ id, kind, name, tile, orientation, tiles, entry, exit, bays,
// industryId }] }. saveGame stores it and the save validators preserve it on load; saves
// without the field start with no multi-bay stops. This module does not change cash or the
// ledger; build cost estimates are exposed for the build tools and planner.

export const STOP_BAY_RULES = Object.freeze({
  minBays: 1,
  maxBays: 4,
  capacityPerBay: SETTINGS.stopCargoCap,
});

export type StopFootprintKind = 'single' | 'platform' | 'shore' | 'airfield';

export interface StopKindDefinition {
  readonly kind: StopKind;
  readonly label: string;
  readonly footprint: StopFootprintKind;
  readonly footprintTileCount: number;
  // Cost estimate for one bay, and for each extra bay above one.
  readonly baseCost: number;
  readonly extraBayCost: number;
}

export const STOP_KIND_DEFS: Readonly<Record<StopKind, StopKindDefinition>> = Object.freeze({
  truck_stop: Object.freeze({
    kind: 'truck_stop' as const,
    label: 'Truck Stop',
    footprint: 'single' as const,
    footprintTileCount: 1,
    baseCost: COSTS.stationBuild,
    extraBayCost: 150,
  }),
  rail_station: Object.freeze({
    kind: 'rail_station' as const,
    label: 'Rail Station',
    footprint: 'platform' as const,
    footprintTileCount: 3,
    baseCost: 1800,
    extraBayCost: 1200,
  }),
  dock: Object.freeze({
    kind: 'dock' as const,
    label: 'Dock',
    footprint: 'shore' as const,
    footprintTileCount: 1,
    baseCost: 3000,
    extraBayCost: 2500,
  }),
  airport: Object.freeze({
    kind: 'airport' as const,
    label: 'Airport',
    footprint: 'airfield' as const,
    footprintTileCount: 9,
    baseCost: 6000,
    extraBayCost: 4500,
  }),
});

export const MULTI_BAY_STOP_KINDS: readonly StopKind[] = Object.freeze([...STOP_KINDS]);

export interface StopBayRecord {
  id: StopId;
  kind: StopKind;
  name: string;
  // Anchor tile. Always one of tiles.
  tile: TileCoord;
  orientation: Orientation;
  // Every footprint tile, once, sorted by y then x.
  tiles: TileCoord[];
  // Service tile where vehicles enter the stop.
  entry: TileCoord;
  // Service tile where vehicles leave the stop.
  exit: TileCoord;
  bays: number;
  industryId: number | null;
}

export interface StopBaysState {
  version: 1;
  stops: StopBayRecord[];
}

export interface ReadonlyStopBayRecord {
  readonly id: StopId;
  readonly kind: StopKind;
  readonly name: string;
  readonly tile: Readonly<TileCoord>;
  readonly orientation: Orientation;
  readonly tiles: readonly Readonly<TileCoord>[];
  readonly entry: Readonly<TileCoord>;
  readonly exit: Readonly<TileCoord>;
  readonly bays: number;
  readonly industryId: number | null;
}

export interface ReadonlyStopBaysState {
  readonly version: 1;
  readonly stops: readonly ReadonlyStopBayRecord[];
}

declare module '../types' {
  interface GameState {
    stopBays?: StopBaysState;
  }
}

export interface StopBayStats {
  readonly bays: number;
  readonly capacity: number;
  readonly catchmentRadius: number;
  readonly roadReach: number;
}

export interface StopLayout {
  readonly kind: StopKind;
  readonly anchor: TileCoord;
  readonly orientation: Orientation;
  readonly tiles: TileCoord[];
  readonly entry: TileCoord;
  readonly exit: TileCoord;
}

export interface StopPlacementInput {
  readonly kind: StopKind;
  readonly tile: TileCoord;
  readonly orientation?: Orientation;
  readonly bays?: number;
  readonly name?: string;
  readonly industryId?: number | null;
}

export interface StopPlacementOptions {
  // Track tiles for rail station adjacency checks. Required to place a rail_station.
  readonly trackTiles?: readonly TileCoord[] | null;
}

export interface StopPlacementQuote extends ActionResult {
  readonly kind?: StopKind;
  readonly tile?: TileCoord;
  readonly orientation?: Orientation;
  readonly bays?: number;
  readonly tiles?: readonly TileCoord[];
  readonly entry?: TileCoord;
  readonly exit?: TileCoord;
  readonly capacity?: number;
  readonly catchmentRadius?: number;
  readonly roadReach?: number;
  readonly cost?: number;
}

export interface StopPlacementResult extends ActionResult {
  stop?: ReadonlyStopBayRecord;
  quote?: StopPlacementQuote;
}

export interface StopBayUpdateResult extends ActionResult {
  stop?: ReadonlyStopBayRecord;
  addedCost?: number;
  capacity?: number;
  catchmentRadius?: number;
  roadReach?: number;
}

export interface StopRemovalResult extends ActionResult {
  removed?: ReadonlyStopBayRecord;
  freedTiles?: readonly TileCoord[];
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

function inBounds(size: number, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < size && y < size;
}

function tileKey(x: number, y: number): string {
  return `${x},${y}`;
}

function compareTiles(a: TileCoord, b: TileCoord): number {
  return a.y - b.y || a.x - b.x;
}

function copyTile(tile: Readonly<TileCoord>): TileCoord {
  return { x: tile.x, y: tile.y };
}

function copyRecord(record: ReadonlyStopBayRecord): StopBayRecord {
  return {
    id: record.id,
    kind: record.kind,
    name: record.name,
    tile: copyTile(record.tile),
    orientation: record.orientation,
    tiles: record.tiles.map(copyTile),
    entry: copyTile(record.entry),
    exit: copyTile(record.exit),
    bays: record.bays,
    industryId: record.industryId,
  };
}

function freezeRecord(record: ReadonlyStopBayRecord): ReadonlyStopBayRecord {
  return Object.freeze({
    id: record.id,
    kind: record.kind,
    name: record.name,
    tile: Object.freeze(copyTile(record.tile)),
    orientation: record.orientation,
    tiles: Object.freeze(record.tiles.map((tile) => Object.freeze(copyTile(tile)))),
    entry: Object.freeze(copyTile(record.entry)),
    exit: Object.freeze(copyTile(record.exit)),
    bays: record.bays,
    industryId: record.industryId,
  });
}

function freezeState(state: StopBaysState): ReadonlyStopBaysState {
  return Object.freeze({
    version: 1 as const,
    stops: Object.freeze(state.stops.map(freezeRecord)),
  });
}

function fail(error: string): ActionResult {
  return Object.freeze({ ok: false, error });
}

function succeed(): ActionResult {
  return Object.freeze({ ok: true });
}

export function assertStopBays(bays: unknown): asserts bays is number {
  if (!isWhole(bays) || bays < STOP_BAY_RULES.minBays || bays > STOP_BAY_RULES.maxBays) {
    throw new Error(
      `Stop bays must be a whole number from ${STOP_BAY_RULES.minBays} to ${STOP_BAY_RULES.maxBays}.`,
    );
  }
}

/** Cargo units a stop can hold with this many bays (10 per bay). */
export function stopCargoCapacity(bays: number): number {
  assertStopBays(bays);
  return STOP_BAY_RULES.capacityPerBay * bays;
}

/** Capacity and CRG-007 catchment values for a bay count. */
export function getStopBayStats(bays: number): StopBayStats {
  assertStopBays(bays);
  return Object.freeze({
    bays,
    capacity: stopCargoCapacity(bays),
    catchmentRadius: computeCatchmentRadius(bays),
    roadReach: stopRoadReach(bays),
  });
}

/** Cost estimate for a stop with this kind and bay count. */
export function stopBuildCost(kind: StopKind, bays = 1): number {
  if (!isStopKind(kind)) throw new Error(`Unknown stop kind: ${String(kind)}.`);
  assertStopBays(bays);
  const def = STOP_KIND_DEFS[kind];
  return def.baseCost + (bays - 1) * def.extraBayCost;
}

/** Footprint, entry and exit tiles for a stop anchor and orientation. */
export function getStopLayout(
  kind: StopKind,
  anchor: TileCoord,
  orientation: Orientation = 0,
): StopLayout {
  if (!isStopKind(kind)) throw new Error(`Unknown stop kind: ${String(kind)}.`);
  if (!isTileCoord(anchor)) throw new Error('Stop anchor must be a whole tile coordinate.');
  if (!isOrientation(orientation)) throw new Error(`Invalid stop orientation: ${String(orientation)}.`);
  const direction = getOrientation(orientation);
  const dx = direction.dx;
  const dy = direction.dy;
  const px = -dy;
  const py = dx;
  const x = anchor.x;
  const y = anchor.y;

  let tiles: TileCoord[];
  let entry: TileCoord;
  let exit: TileCoord;
  switch (kind) {
    case 'truck_stop':
      tiles = [{ x, y }];
      entry = { x: x + dx, y: y + dy };
      exit = { x: x - dx, y: y - dy };
      break;
    case 'rail_station':
      // Platform line perpendicular to the facing direction, on the track side.
      tiles = [
        { x, y },
        { x: x + px, y: y + py },
        { x: x - px, y: y - py },
      ];
      entry = { x: x + dx + px, y: y + dy + py };
      exit = { x: x + dx - px, y: y + dy - py };
      break;
    case 'dock':
      // A single-tile dock enters and leaves through the same water access tile.
      tiles = [{ x, y }];
      entry = { x: x + dx, y: y + dy };
      exit = { x: x + dx, y: y + dy };
      break;
    case 'airport': {
      tiles = [];
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) tiles.push({ x: x + ox, y: y + oy });
      }
      entry = { x: x + 2 * dx, y: y + 2 * dy };
      exit = { x: x - 2 * dx, y: y - 2 * dy };
      break;
    }
  }
  tiles.sort(compareTiles);
  return Object.freeze({
    kind,
    anchor: Object.freeze(copyTile(anchor)),
    orientation,
    tiles: Object.freeze(tiles.map((tile) => Object.freeze(tile))) as TileCoord[],
    entry: Object.freeze(entry),
    exit: Object.freeze(exit),
  });
}

function layoutMatches(record: Pick<StopBayRecord, 'kind' | 'tile' | 'orientation' | 'tiles' | 'entry' | 'exit'>): boolean {
  let layout: StopLayout;
  try {
    layout = getStopLayout(record.kind, record.tile, record.orientation);
  } catch {
    return false;
  }
  if (record.tiles.length !== layout.tiles.length) return false;
  const recordSorted = [...record.tiles].sort(compareTiles);
  for (let i = 0; i < layout.tiles.length; i++) {
    const a = recordSorted[i];
    const b = layout.tiles[i];
    if (a.x !== b.x || a.y !== b.y) return false;
  }
  return (
    record.entry.x === layout.entry.x &&
    record.entry.y === layout.entry.y &&
    record.exit.x === layout.exit.x &&
    record.exit.y === layout.exit.y
  );
}

function isStopRecordShape(value: unknown): value is StopBayRecord {
  if (!isRecord(value)) return false;
  if (!isPositiveInt(value.id) || !isStopKind(value.kind)) return false;
  if (typeof value.name !== 'string' || value.name.trim().length === 0 || value.name.length > 80) {
    return false;
  }
  if (!isTileCoord(value.tile) || !isOrientation(value.orientation)) return false;
  if (!isWhole(value.bays) || value.bays < STOP_BAY_RULES.minBays || value.bays > STOP_BAY_RULES.maxBays) {
    return false;
  }
  if (!Array.isArray(value.tiles) || value.tiles.length === 0 || !value.tiles.every(isTileCoord)) {
    return false;
  }
  if (!isTileCoord(value.entry) || !isTileCoord(value.exit)) return false;
  if (value.industryId !== null && !isPositiveInt(value.industryId)) return false;
  return true;
}

/** True when a value is a complete, geometry-correct stop record. */
export function isStopBayRecord(value: unknown, mapSize?: number): value is StopBayRecord {
  if (!isStopRecordShape(value)) return false;
  if (mapSize !== undefined) {
    if (!isWhole(mapSize) || mapSize < 1) return false;
    if (!inBounds(mapSize, value.tile.x, value.tile.y)) return false;
    if (!inBounds(mapSize, value.entry.x, value.entry.y)) return false;
    if (!inBounds(mapSize, value.exit.x, value.exit.y)) return false;
    if (!value.tiles.every((tile) => inBounds(mapSize, tile.x, tile.y))) return false;
  }
  if (!layoutMatches(value)) return false;
  // No duplicate footprint tiles.
  const seen = new Set<string>();
  for (const tile of value.tiles) {
    const key = tileKey(tile.x, tile.y);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

// Clean copy of a stop bays state. Invalid records, out-of-bounds records, duplicate ids and
// overlapping footprints are dropped. Returns null when the state wrapper itself is invalid.
export function sanitizeStopBaysState(value: unknown, mapSize: number): StopBaysState | null {
  if (!isWhole(mapSize) || mapSize < 1) return null;
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.stops)) return null;
  const stops: StopBayRecord[] = [];
  const ids = new Set<number>();
  const footprint = new Set<number>();
  for (const raw of value.stops) {
    if (!isStopBayRecord(raw, mapSize)) continue;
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
    stops.push(copyRecord(raw));
  }
  stops.sort((a, b) => a.id - b.id);
  return { version: 1, stops };
}

/** Strict check for a complete stop bays state with unique ids and no footprint overlap. */
export function isStopBaysState(value: unknown, mapSize?: number): value is StopBaysState {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.stops)) return false;
  if (!value.stops.every((stop) => isStopBayRecord(stop, mapSize))) return false;
  const ids = new Set<number>();
  const footprint = new Set<string>();
  for (const stop of value.stops as StopBayRecord[]) {
    if (ids.has(stop.id)) return false;
    ids.add(stop.id);
    for (const tile of stop.tiles) {
      const key = tileKey(tile.x, tile.y);
      if (footprint.has(key)) return false;
      footprint.add(key);
    }
  }
  return true;
}

export function createStopBaysState(): StopBaysState {
  return { version: 1, stops: [] };
}

/** Read the stored multi-bay state without changing it. Null when absent or invalid. */
export function readStopBaysState(state: GameState): ReadonlyStopBaysState | null {
  if (!isRecord(state) || !isWhole(state.mapSize) || state.mapSize < 1) return null;
  const clean = sanitizeStopBaysState((state as GameState).stopBays, state.mapSize);
  return clean ? freezeState(clean) : null;
}

/** Return a frozen clean copy, creating an empty state when absent or invalid. */
export function ensureStopBaysState(state: GameState): ReadonlyStopBaysState {
  if (!isRecord(state) || !isWhole(state.mapSize) || state.mapSize < 1) {
    throw new Error('Invalid map state.');
  }
  const clean = sanitizeStopBaysState(state.stopBays, state.mapSize) ?? createStopBaysState();
  state.stopBays = clean;
  return freezeState(clean);
}

/** Replace the stored state with a validated clean copy. */
export function setStopBaysState(state: GameState, value: unknown): ActionResult {
  if (!isRecord(state) || !isWhole(state.mapSize) || state.mapSize < 1) {
    return fail('Invalid map state.');
  }
  const clean = sanitizeStopBaysState(value, state.mapSize);
  if (!clean) return fail('Invalid stop bays state.');
  state.stopBays = clean;
  return succeed();
}

export function serializeStopBaysState(value: StopBaysState): string {
  return JSON.stringify(value);
}

export function parseStopBaysState(serialized: string, mapSize: number): StopBaysState | null {
  let raw: unknown;
  try {
    raw = JSON.parse(serialized);
  } catch {
    return null;
  }
  return sanitizeStopBaysState(raw, mapSize);
}

/** Read-only stop by id, or null when missing. */
export function getStopById(state: GameState, stopId: StopId): ReadonlyStopBayRecord | null {
  if (!isPositiveInt(stopId)) return null;
  const clean = readStopBaysState(state);
  if (!clean) return null;
  const found = clean.stops.find((stop) => stop.id === stopId);
  return found ? freezeRecord(found) : null;
}

/** Read-only stop whose footprint covers this tile, or null. */
export function getStopAt(state: GameState, x: number, y: number): ReadonlyStopBayRecord | null {
  if (!isWhole(x) || !isWhole(y)) return null;
  const clean = readStopBaysState(state);
  if (!clean) return null;
  const found = clean.stops.find((stop) => stop.tiles.some((tile) => tile.x === x && tile.y === y));
  return found ? freezeRecord(found) : null;
}

/** Convert a multi-bay record to the fleet Stop shape used by CRG-007 catchment and routes. */
export function toFleetStop(record: ReadonlyStopBayRecord): Stop {
  if (!isStopBayRecord(record)) throw new Error('Invalid stop record.');
  return {
    id: record.id,
    kind: record.kind,
    name: record.name,
    tile: copyTile(record.tile),
    orientation: record.orientation,
    tiles: record.tiles.map(copyTile),
    bays: record.bays,
    industryId: record.industryId,
  };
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
  const clean = sanitizeStopBaysState(state.stopBays, size);
  for (const stop of clean?.stops ?? []) {
    for (const tile of stop.tiles) add(tile.x, tile.y);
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

function failQuote(error: string): StopPlacementQuote {
  return Object.freeze({ ok: false, error });
}

function parseTrackTiles(
  options: StopPlacementOptions,
  mapSize: number,
): { ok: true; tracks: Set<number> } | { ok: false; error: string } {
  const tracks = new Set<number>();
  const raw = options.trackTiles;
  if (raw === undefined || raw === null) return { ok: true, tracks };
  if (!Array.isArray(raw)) return { ok: false, error: 'trackTiles must be a list of tile coordinates.' };
  for (const tile of raw) {
    if (!isTileCoord(tile) || !inBounds(mapSize, tile.x, tile.y)) {
      return { ok: false, error: 'Track tile is outside the map.' };
    }
    tracks.add(tile.y * mapSize + tile.x);
  }
  return { ok: true, tracks };
}

/** Validate a placement and return footprint, entry/exit tiles, capacity, catchment and cost. */
export function quoteStopPlacement(
  state: GameState,
  input: StopPlacementInput,
  options: StopPlacementOptions = {},
): StopPlacementQuote {
  const stateError = validatePlacementState(state);
  if (stateError) return failQuote(stateError);
  if (!isRecord(options)) return failQuote('Placement options must be an object.');
  if (!isRecord(input)) return failQuote('Stop placement input is missing.');
  if (!isStopKind(input.kind)) return failQuote(`Unknown stop kind: ${String(input.kind)}.`);
  if (!isTileCoord(input.tile)) return failQuote('Stop anchor must be a whole tile coordinate.');
  const orientation = input.orientation ?? 0;
  if (!isOrientation(orientation)) return failQuote(`Invalid stop orientation: ${String(orientation)}.`);
  const bays = input.bays ?? 1;
  if (!isWhole(bays) || bays < STOP_BAY_RULES.minBays || bays > STOP_BAY_RULES.maxBays) {
    return failQuote(
      `Stop bays must be a whole number from ${STOP_BAY_RULES.minBays} to ${STOP_BAY_RULES.maxBays}.`,
    );
  }
  if (input.name !== undefined) {
    if (
      typeof input.name !== 'string' ||
      input.name.trim().length === 0 ||
      input.name.length > 80
    ) {
      return failQuote('Stop name must be 1-80 characters.');
    }
  }
  if (
    input.industryId !== undefined &&
    input.industryId !== null &&
    !isPositiveInt(input.industryId)
  ) {
    return failQuote('Industry id must be a positive whole number or null.');
  }

  const size = state.mapSize;
  if (!inBounds(size, input.tile.x, input.tile.y)) return failQuote('Outside the map.');
  const layout = getStopLayout(input.kind, input.tile, orientation);
  for (const tile of layout.tiles) {
    if (!inBounds(size, tile.x, tile.y)) return failQuote('Stop footprint is outside the map.');
  }
  if (!inBounds(size, layout.entry.x, layout.entry.y) || !inBounds(size, layout.exit.x, layout.exit.y)) {
    return failQuote('Stop entry or exit tile is outside the map.');
  }

  const heights = state.heights;
  const roads = state.roads;
  const occupied = collectOccupied(state);
  for (const tile of layout.tiles) {
    const index = tile.y * size + tile.x;
    if (heights[index] <= 0) return failQuote('Cannot build on water.');
    if (roads !== undefined && roads[index] === true) return failQuote('Cannot build a stop on a road.');
    if (occupied.has(index)) return failQuote('This tile is already in use.');
  }
  const entryIndex = layout.entry.y * size + layout.entry.x;
  const exitIndex = layout.exit.y * size + layout.exit.x;

  switch (input.kind) {
    case 'truck_stop': {
      if (heights[entryIndex] <= 0 || heights[exitIndex] <= 0) {
        return failQuote('Truck stop entry and exit tiles must be on land.');
      }
      if (occupied.has(entryIndex) || occupied.has(exitIndex)) {
        return failQuote('Truck stop entry or exit tile is blocked.');
      }
      break;
    }
    case 'rail_station': {
      if (heights[entryIndex] <= 0 || heights[exitIndex] <= 0) {
        return failQuote('Rail station entry and exit tiles must be on land.');
      }
      if (occupied.has(entryIndex) || occupied.has(exitIndex)) {
        return failQuote('Rail station entry or exit tile is blocked.');
      }
      const tracksResult = parseTrackTiles(options, size);
      if (!tracksResult.ok) return failQuote(tracksResult.error);
      let touchesTrack = false;
      const checked = new Set<number>();
      for (const tile of layout.tiles) {
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          const nx = tile.x + dx;
          const ny = tile.y + dy;
          if (!inBounds(size, nx, ny)) continue;
          const index = ny * size + nx;
          if (checked.has(index)) continue;
          checked.add(index);
          if (tracksResult.tracks.has(index)) touchesTrack = true;
        }
      }
      if (!touchesTrack) return failQuote('Rail stations need an adjacent track tile.');
      break;
    }
    case 'dock': {
      if (heights[entryIndex] > 0) return failQuote('Dock must face a water tile.');
      break;
    }
    case 'airport': {
      let minHeight = Infinity;
      let maxHeight = -Infinity;
      for (const tile of layout.tiles) {
        const height = heights[tile.y * size + tile.x];
        if (height < minHeight) minHeight = height;
        if (height > maxHeight) maxHeight = height;
      }
      if (maxHeight - minHeight > 1) {
        return failQuote('Airport footprint must be nearly flat (height difference at most 1).');
      }
      if (heights[entryIndex] <= 0 || heights[exitIndex] <= 0) {
        return failQuote('Airport entry and exit tiles must be on land.');
      }
      if (occupied.has(entryIndex) || occupied.has(exitIndex)) {
        return failQuote('Airport entry or exit tile is blocked.');
      }
      break;
    }
  }

  const stats = getStopBayStats(bays);
  return Object.freeze({
    ok: true,
    kind: input.kind,
    tile: Object.freeze(copyTile(input.tile)),
    orientation,
    bays,
    tiles: Object.freeze(layout.tiles.map((tile) => Object.freeze(copyTile(tile)))),
    entry: Object.freeze(copyTile(layout.entry)),
    exit: Object.freeze(copyTile(layout.exit)),
    capacity: stats.capacity,
    catchmentRadius: stats.catchmentRadius,
    roadReach: stats.roadReach,
    cost: stopBuildCost(input.kind, bays),
  }) as StopPlacementQuote;
}

/** Place a multi-bay stop. Takes the next id from GameState.nextId and keeps the state clean. */
export function placeStop(
  state: GameState,
  input: StopPlacementInput,
  options: StopPlacementOptions = {},
): StopPlacementResult {
  const quote = quoteStopPlacement(state, input, options);
  if (!quote.ok) return { ok: false, error: quote.error, quote };
  const current = sanitizeStopBaysState(state.stopBays, state.mapSize) ?? createStopBaysState();
  // Skip any id already used by a stored stop so ids are never reused.
  while (current.stops.some((stop) => stop.id === state.nextId)) state.nextId += 1;
  const id = state.nextId;
  state.nextId += 1;
  const def = STOP_KIND_DEFS[input.kind];
  const name =
    typeof input.name === 'string' && input.name.trim().length > 0
      ? input.name.trim()
      : `${def.label} ${id}`;
  const record: StopBayRecord = {
    id,
    kind: input.kind,
    name,
    tile: copyTile(quote.tile as TileCoord),
    orientation: quote.orientation as Orientation,
    tiles: (quote.tiles as readonly Readonly<TileCoord>[]).map(copyTile),
    entry: copyTile(quote.entry as TileCoord),
    exit: copyTile(quote.exit as TileCoord),
    bays: quote.bays as number,
    industryId: input.industryId ?? null,
  };
  current.stops.push(record);
  current.stops.sort((a, b) => a.id - b.id);
  state.stopBays = current;
  return { ok: true, stop: freezeRecord(record), quote };
}

/** Add one bay to a stop, up to the four-bay maximum. Capacity and catchment grow with it. */
export function addStopBay(state: GameState, stopId: StopId): StopBayUpdateResult {
  const stateError = validatePlacementState(state);
  if (stateError) return { ok: false, error: stateError };
  if (!isPositiveInt(stopId)) return { ok: false, error: 'Stop id must be a positive whole number.' };
  if (state.stopBays !== undefined) {
    const clean = sanitizeStopBaysState(state.stopBays, state.mapSize);
    if (!clean) return { ok: false, error: 'Invalid stop bays state.' };
  }
  const clean = sanitizeStopBaysState(state.stopBays, state.mapSize) ?? createStopBaysState();
  const record = clean.stops.find((stop) => stop.id === stopId);
  if (!record) return { ok: false, error: `Unknown stop ${stopId}.` };
  if (record.bays >= STOP_BAY_RULES.maxBays) {
    return {
      ok: false,
      error: `Stop ${stopId} already has the maximum of ${STOP_BAY_RULES.maxBays} bays.`,
    };
  }
  record.bays += 1;
  state.stopBays = clean;
  const stats = getStopBayStats(record.bays);
  return {
    ok: true,
    stop: freezeRecord(record),
    addedCost: STOP_KIND_DEFS[record.kind].extraBayCost,
    capacity: stats.capacity,
    catchmentRadius: stats.catchmentRadius,
    roadReach: stats.roadReach,
  };
}

/** Remove a stop by id. Its footprint is freed for new stops and its id is not reused. */
export function removeStop(state: GameState, stopId: StopId): StopRemovalResult {
  const stateError = validatePlacementState(state);
  if (stateError) return { ok: false, error: stateError };
  if (!isPositiveInt(stopId)) return { ok: false, error: 'Stop id must be a positive whole number.' };
  if (state.stopBays === undefined) return { ok: false, error: `Unknown stop ${stopId}.` };
  const clean = sanitizeStopBaysState(state.stopBays, state.mapSize);
  if (!clean) return { ok: false, error: 'Invalid stop bays state.' };
  const index = clean.stops.findIndex((stop) => stop.id === stopId);
  if (index === -1) return { ok: false, error: `Unknown stop ${stopId}.` };
  const [removed] = clean.stops.splice(index, 1);
  state.stopBays = clean;
  return {
    ok: true,
    removed: freezeRecord(removed),
    freedTiles: Object.freeze(removed.tiles.map((tile) => Object.freeze(copyTile(tile)))),
  };
}

/** Remove the stop whose footprint covers this tile. */
export function removeStopAt(
  state: GameState,
  x: number,
  y: number,
): StopRemovalResult {
  if (!isWhole(x) || !isWhole(y)) return { ok: false, error: 'Invalid tile coordinate.' };
  const stop = getStopAt(state, x, y);
  if (!stop) return { ok: false, error: 'No stop on this tile.' };
  return removeStop(state, stop.id);
}
