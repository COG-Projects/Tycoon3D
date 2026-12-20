// Town stops: placement, road connection, catchment and bays (TWN-006).
// Plain TypeScript, no Three.js. All state and results are plain JSON data.
//
// A town stop is a multi-bay truck stop (RD-008) tied to one town. Placement rules:
// - the anchor tile is land, has no road and is not occupied (RD-008 stop quote checks);
// - the anchor is inside the town radius plus 0.4 tiles from the town centre;
// - the anchor shares an edge (4-neighbor) with at least one building of that town;
// - the stop faces a road tile: its entry tile (the facing neighbor) must be a road
//   (RD-008 truck_stop layout and CRG-007 access tile); if orientation is omitted, the
//   first orientation 0..3 (N, E, S, W) with a road entry and a valid RD-008 quote wins;
// - the anchor holds 1-4 bays, with capacity 10 per bay, catchment 4 + (bays - 1)
//   tiles and road reach 2 * catchment radius from RD-008 / CRG-007.
//
// Physical stops live in the shared RD-008 GameState.stopBays field. Town-stop links
// live in the optional extra root field `townStops`:
//   { version: 1, stops: [{ stopId, townId }] }
// The v9 save validator preserves extra root fields, so JSON saves keep both stopBays
// and townStops. Removal frees the footprint and never reuses the stop id.

import { getOrientation, isOrientation, type Orientation } from '../../data/orientation';
import { getTownType } from '../../data/towns';
import { computeStopCoverage, type StopCoverage } from '../cargo/catchment';
import type { StopId } from '../fleet/types';
import type { ActionResult, GameState, TileCoord, TownState } from '../types';
import {
  addStopBay,
  getStopAt,
  getStopById,
  placeStop,
  quoteStopPlacement,
  removeStop,
  toFleetStop,
  type ReadonlyStopBayRecord,
  type StopBayRecord,
  type StopBayUpdateResult,
  type StopPlacementQuote,
  type StopRemovalResult,
} from './stops';

export const TOWN_STOP_RULES = Object.freeze({
  saveVersion: 1,
  kind: 'truck_stop' as const,
  radiusSlack: 0.4,
  defaultBays: 1,
  maxBays: 4,
  // Live town stops need at least this many covered buildings of their town.
  minTownBuildings: 3,
});

export interface TownStopLink {
  stopId: number;
  townId: number;
}

export interface TownStopsState {
  version: number;
  stops: TownStopLink[];
}

export interface TownStopPlacementInput {
  tile: TileCoord;
  orientation?: Orientation;
  bays?: number;
  name?: string;
}

export interface TownStopQuote extends ActionResult {
  townId?: number;
  kind?: 'truck_stop';
  tile?: TileCoord;
  orientation?: Orientation;
  bays?: number;
  tiles?: readonly TileCoord[];
  entry?: TileCoord;
  exit?: TileCoord;
  /** Road tile at the stop entry (front neighbor). */
  roadEntry?: TileCoord;
  capacity?: number;
  catchmentRadius?: number;
  roadReach?: number;
  cost?: number;
}

export interface TownStopPlacementResult extends ActionResult {
  townId?: number;
  stop?: ReadonlyStopBayRecord;
  link?: TownStopLink;
  quote?: TownStopQuote;
}

export interface TownStopRemovalResult extends ActionResult {
  removed?: ReadonlyStopBayRecord;
  freedTiles?: readonly TileCoord[];
}

export interface TownStopCoverage {
  stopId: number;
  townId: number;
  coverage: StopCoverage;
  /** True when the entry tile is a road tile and road coverage starts there. */
  roadConnected: boolean;
  /** True when the stop catchment covers at least one building of its town. */
  servesTown: boolean;
  /** Number of buildings of the linked town whose tiles are in the stop catchment. */
  coveredTownBuildingCount: number;
  townIds: number[];
  industryIds: number[];
}

declare module '../types' {
  interface GameState {
    townStops?: TownStopsState;
  }
}

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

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
  return isRecord(value) && isWhole(value.x) && isWhole(value.y);
}

function copyTile(tile: Readonly<TileCoord>): TileCoord {
  return { x: tile.x, y: tile.y };
}

function inBounds(size: number, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < size && y < size;
}

function fail(error: string): ActionResult {
  return Object.freeze({ ok: false, error });
}

function failQuote(error: string): TownStopQuote {
  return Object.freeze({ ok: false, error });
}

function requireTown(state: GameState, townId: number): TownState {
  if (!isRecord(state) || !Array.isArray(state.towns)) {
    throw new Error('Town stops need a game state with towns.');
  }
  if (!isPositiveInt(townId)) throw new Error('Town id must be a positive integer.');
  const town = state.towns.find((item) => item.id === townId);
  if (!town) throw new Error(`Unknown town: ${townId}.`);
  return town;
}

/** Fresh town-stop links state with no stops. */
export function createTownStopsState(): TownStopsState {
  return { version: TOWN_STOP_RULES.saveVersion, stops: [] };
}

/** Validate town-stop links. Returns one message per problem, or an empty list when valid. */
export function validateTownStopsState(
  raw: unknown,
  towns?: readonly TownState[],
): string[] {
  const errors: string[] = [];
  if (!isRecord(raw)) return ['Town stops state must be an object.'];
  if (raw.version !== TOWN_STOP_RULES.saveVersion) {
    errors.push(`Town stops version must be ${TOWN_STOP_RULES.saveVersion}.`);
  }
  if (!Array.isArray(raw.stops)) {
    errors.push('Town stops stops must be a list.');
    return errors;
  }
  const knownTownIds = towns ? new Set(towns.map((town) => town.id)) : null;
  const stopIds = new Set<number>();
  raw.stops.forEach((link, index) => {
    const where = `Town stop link ${index}`;
    if (!isRecord(link)) {
      errors.push(`${where} must be an object.`);
      return;
    }
    if (!isPositiveInt(link.stopId)) {
      errors.push(`${where}: stopId must be a positive whole number.`);
    } else if (stopIds.has(link.stopId)) {
      errors.push(`${where}: stopId ${link.stopId} is repeated.`);
    } else {
      stopIds.add(link.stopId);
    }
    if (!isPositiveInt(link.townId)) {
      errors.push(`${where}: townId must be a positive whole number.`);
    } else if (knownTownIds && !knownTownIds.has(link.townId)) {
      errors.push(`${where}: unknown town id ${link.townId}.`);
    }
  });
  return errors;
}

/** Read town-stop links, creating an empty state when missing or invalid. */
export function getTownStops(state: GameState): TownStopsState {
  if (!isRecord(state) || !Array.isArray(state.towns)) {
    throw new Error('Town stops need a game state with towns.');
  }
  if (state.townStops !== undefined) {
    const errors = validateTownStopsState(state.townStops, state.towns);
    if (errors.length === 0) return state.townStops;
  }
  const fresh = createTownStopsState();
  state.townStops = fresh;
  return fresh;
}

function cleanLinks(state: GameState): TownStopLink[] {
  return getTownStops(state).stops.map((link) => ({ ...link }));
}

function findLink(state: GameState, stopId: number): TownStopLink | null {
  if (!isPositiveInt(stopId)) return null;
  const stateLinks = getTownStops(state);
  const link = stateLinks.stops.find((item) => item.stopId === stopId);
  return link ? { ...link } : null;
}

function roadAt(state: GameState, tile: TileCoord): boolean {
  if (!Array.isArray(state.roads)) return false;
  if (!inBounds(state.mapSize, tile.x, tile.y)) return false;
  return state.roads[tile.y * state.mapSize + tile.x] === true;
}

function isAdjacentToTownBuilding(town: TownState, tile: TileCoord): boolean {
  for (const building of town.buildings) {
    for (const [dx, dy] of NEIGHBOURS) {
      if (building.tile.x + dx === tile.x && building.tile.y + dy === tile.y) return true;
    }
  }
  return false;
}

/**
 * Validate a town-stop placement and quote footprint, entry/exit tiles, road entry,
 * bays, capacity, catchment, road reach and cost.
 */
export function quoteTownStopPlacement(
  state: GameState,
  townId: number,
  input: TownStopPlacementInput,
): TownStopQuote {
  if (!isRecord(state) || !isWhole(state.mapSize) || state.mapSize < 1) {
    return failQuote('Invalid map state.');
  }
  if (!Array.isArray(state.towns)) return failQuote('Invalid map state.');
  if (!isPositiveInt(townId)) return failQuote('Town id must be a positive whole number.');
  const town = state.towns.find((item) => item.id === townId);
  if (!town) return failQuote(`Unknown town ${String(townId)}.`);
  if (!isRecord(input)) return failQuote('Town stop placement input is missing.');
  if (!isTileCoord(input.tile)) return failQuote('Town stop tile must be a whole tile coordinate.');
  const size = state.mapSize;
  if (!inBounds(size, input.tile.x, input.tile.y)) {
    return failQuote('Town stop tile is outside the map.');
  }
  const type = getTownType(town.kind);
  const distance = Math.hypot(input.tile.x - town.tile.x, input.tile.y - town.tile.y);
  if (distance > type.radius + TOWN_STOP_RULES.radiusSlack) {
    return failQuote('Town stop must be within the town radius.');
  }
  if (!isAdjacentToTownBuilding(town, input.tile)) {
    return failQuote('Town stop must be next to a town building.');
  }
  if (input.orientation !== undefined && !isOrientation(input.orientation)) {
    return failQuote(`Invalid stop orientation: ${String(input.orientation)}.`);
  }
  const orientations: Orientation[] =
    input.orientation === undefined ? [0, 1, 2, 3] : [input.orientation];
  let firstQuoteError: string | null = null;
  let anyQuoteOk = false;
  for (const orientation of orientations) {
    const direction = getOrientation(orientation);
    const entry = { x: input.tile.x + direction.dx, y: input.tile.y + direction.dy };
    const entryIsRoad = roadAt(state, entry);
    const quote: StopPlacementQuote = quoteStopPlacement(state, {
      kind: 'truck_stop',
      tile: input.tile,
      orientation,
      bays: input.bays,
      name: input.name,
    });
    if (!quote.ok) {
      if (firstQuoteError === null) firstQuoteError = quote.error ?? 'Stop placement is not valid.';
      continue;
    }
    anyQuoteOk = true;
    if (!entryIsRoad) continue;
    return Object.freeze({
      ok: true,
      townId,
      kind: 'truck_stop' as const,
      tile: copyTile(quote.tile as TileCoord),
      orientation,
      bays: quote.bays as number,
      tiles: (quote.tiles as readonly Readonly<TileCoord>[]).map(copyTile),
      entry: copyTile(quote.entry as TileCoord),
      exit: copyTile(quote.exit as TileCoord),
      roadEntry: copyTile(entry),
      capacity: quote.capacity as number,
      catchmentRadius: quote.catchmentRadius as number,
      roadReach: quote.roadReach as number,
      cost: quote.cost as number,
    });
  }
  if (!anyQuoteOk && firstQuoteError !== null) return failQuote(firstQuoteError);
  return failQuote('Town stop must face a road tile.');
}

/** Place a town stop through the RD-008 stop system and link it to its town. */
export function placeTownStop(
  state: GameState,
  townId: number,
  input: TownStopPlacementInput,
): TownStopPlacementResult {
  const quote = quoteTownStopPlacement(state, townId, input);
  if (!quote.ok) return { ok: false, error: quote.error, quote };
  const placed = placeStop(state, {
    kind: 'truck_stop',
    tile: input.tile,
    orientation: quote.orientation,
    bays: quote.bays,
    name: input.name,
  });
  if (!placed.ok || !placed.stop) {
    return { ok: false, error: placed.error ?? 'Town stop placement failed.', quote };
  }
  const townStops = getTownStops(state);
  const link: TownStopLink = { stopId: placed.stop.id, townId };
  townStops.stops.push(link);
  townStops.stops.sort((a, b) => a.stopId - b.stopId);
  return { ok: true, townId, stop: placed.stop, link: { ...link }, quote };
}

/** Links for one town, sorted by stop id. */
export function townStopLinksForTown(state: GameState, townId: number): TownStopLink[] {
  requireTown(state, townId);
  return cleanLinks(state)
    .filter((link) => link.townId === townId)
    .sort((a, b) => a.stopId - b.stopId);
}

/** All town-stop links, sorted by stop id. */
export function townStopLinks(state: GameState): TownStopLink[] {
  return cleanLinks(state).sort((a, b) => a.stopId - b.stopId);
}

/** Physical stop record for a linked town stop, or null when missing. */
export function getTownStopRecord(
  state: GameState,
  stopId: number,
): { link: TownStopLink; stop: ReadonlyStopBayRecord } | null {
  const link = findLink(state, stopId);
  if (!link) return null;
  const stop = getStopById(state, stopId);
  if (!stop) return null;
  return { link, stop };
}

/** All linked town stops with their physical records, in stop id order. */
export function townStopRecords(state: GameState): Array<{
  link: TownStopLink;
  stop: ReadonlyStopBayRecord;
}> {
  const records: Array<{ link: TownStopLink; stop: ReadonlyStopBayRecord }> = [];
  for (const link of townStopLinks(state)) {
    const stop = getStopById(state, link.stopId);
    if (stop) records.push({ link, stop });
  }
  return records;
}

/** Add one bay to a linked town stop, up to the RD-008 maximum of four. */
export function addTownStopBay(state: GameState, stopId: number): StopBayUpdateResult {
  if (!findLink(state, stopId)) {
    return { ok: false, error: `Unknown town stop ${String(stopId)}.` };
  }
  return addStopBay(state, stopId);
}

/** Catchment, road connection and served towns/industries for one town stop. */
export function townStopCoverage(state: GameState, stopId: number): TownStopCoverage {
  const record = getTownStopRecord(state, stopId);
  if (!record) throw new Error(`Unknown town stop: ${stopId}.`);
  if (!isRecord(state) || !isWhole(state.mapSize) || !Array.isArray(state.roads)) {
    throw new Error('Town stop coverage needs map roads.');
  }
  const coverage = computeStopCoverage(
    toFleetStop(record.stop),
    { mapSize: state.mapSize, roads: state.roads },
    state.industries ?? [],
    state.towns,
  );
  const town = Array.isArray(state.towns)
    ? state.towns.find((item) => item.id === record.link.townId) ?? null
    : null;
  let coveredTownBuildingCount = 0;
  if (town && Array.isArray(town.buildings)) {
    const covered = new Set(
      coverage.catchment.tiles.map((tile) => `${tile.x},${tile.y}`),
    );
    for (const building of town.buildings) {
      if (covered.has(`${building.tile.x},${building.tile.y}`)) coveredTownBuildingCount += 1;
    }
  }
  return {
    stopId,
    townId: record.link.townId,
    coverage,
    roadConnected: coverage.catchment.roadConnected,
    servesTown: coverage.townIds.includes(record.link.townId),
    coveredTownBuildingCount,
    townIds: coverage.townIds,
    industryIds: coverage.industryIds,
  };
}

/** Remove one linked town stop. Its footprint is freed and its id is never reused. */
export function removeTownStop(state: GameState, stopId: number): TownStopRemovalResult {
  if (!isPositiveInt(stopId)) {
    return fail(`Town stop id must be a positive whole number.`);
  }
  const townStops = getTownStops(state);
  const index = townStops.stops.findIndex((link) => link.stopId === stopId);
  if (index === -1) return fail(`Unknown town stop ${stopId}.`);
  const removal: StopRemovalResult = removeStop(state, stopId as StopId);
  if (!removal.ok) return { ok: false, error: removal.error ?? 'Town stop removal failed.' };
  townStops.stops.splice(index, 1);
  return {
    ok: true,
    removed: removal.removed,
    freedTiles: removal.freedTiles,
  };
}

/** Remove the linked town stop whose footprint covers this tile. */
export function removeTownStopAt(
  state: GameState,
  x: number,
  y: number,
): TownStopRemovalResult {
  if (!isWhole(x) || !isWhole(y)) return fail('Invalid tile coordinate.');
  const stop = getStopAt(state, x, y);
  if (!stop) return fail('No town stop on this tile.');
  const link = findLink(state, stop.id);
  if (!link) return fail('No town stop on this tile.');
  return removeTownStop(state, stop.id);
}

export type { StopBayRecord };
