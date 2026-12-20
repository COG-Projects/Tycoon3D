// Town growth simulation (TWN-001). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// Deliveries of food, goods, fuel or mail to a town earn growth points with the catalog
// growth weights (CRG-016 deliverToTown). Every 8 growth points add one building to the
// town. Growth state lives in the optional extra root field `townGrowth` on GameState:
//   { version: 1, towns: { [townId]: { townId, supply, spentGrowthPoints, buildingsAdded } } }
// The v9 save validator keeps extra root fields, so JSON saves, saveGame/loadGame and
// Simulation.loadState round-trip the growth state.
//
// A new building tile must be:
// - in map bounds,
// - flat buildable land (isTownBuildableTile: no water, no slope, no shoreline),
// - free of roads, industry tiles and the industry clearance margin, depots, stations
//   and buildings of every town,
// - within the town kind radius plus the placement slack,
// - 4-neighbor connected to an existing building of the town.
// Candidate tiles are scanned in a deterministic order (distance from the town center,
// then y, then x). Building variant, floors and rotation come from a pure hash of the town
// id, building count and tile coordinates. There is no wall clock and no unseeded random.

import { CARGO_BY_ID, TOWN_DEMAND_TYPES, getCargo } from '../../data/cargo/catalog';
import { getTownType, type TownKind } from '../../data/towns';
import {
  createTownSupplyState,
  deliverToTown,
  type TownSupplyState,
} from '../cargo/consumerDemand';
import type { GameState, TileCoord, TownBuilding, TownState } from '../types';
import {
  TOWN_PLACEMENT_RULES,
  isReservedForIndustry,
  isTownBuildableTile,
} from '../world/townPlacement';

export const TOWN_GROWTH_RULES = Object.freeze({
  saveVersion: 1,
  growthPointsPerBuilding: 8,
  radiusSlack: 0.4,
  maxBuildingsPerCall: 64,
});

// Slow natural growth (TWN-011): towns grow even without deliveries. An unserved town
// adds one building every 30 (village), 20 (town) or 10 (city) days. A town that met all
// its demand on the last settled day counts two timer steps per day, which speeds growth.
// New buildings use the same connected tiles, appearance and kind radius cap as delivery
// growth. The timer lives in TownGrowthProgress.naturalDays and saves with the growth state.
export const TOWN_NATURAL_GROWTH_RULES = Object.freeze({
  daysByKind: Object.freeze({ village: 30, town: 20, city: 10 } as const),
  fullDemandStepsPerDay: 2,
});

export interface TownGrowthProgress {
  townId: number;
  /** Delivery totals for this town, with the shared CRG-016 town supply shape. */
  supply: TownSupplyState;
  /** Growth points spent on buildings in this town. */
  spentGrowthPoints: number;
  /** Buildings added to this town by growth. */
  buildingsAdded: number;
  /** Natural growth timer steps earned toward the next natural building (TWN-011). */
  naturalDays?: number;
}

export interface TownGrowthState {
  version: number;
  /** Keyed by the town id as a string so the state is plain JSON. */
  towns: Record<string, TownGrowthProgress>;
}

export interface TownGrowthSave {
  version: number;
  growth: TownGrowthState;
}

export type GameStateWithTownGrowth = GameState & { townGrowth?: TownGrowthState };

export interface TownGrowthOptions {
  /** Growth points needed for one building. Default: 8. */
  growthPointsPerBuilding?: number;
}

export interface TownDeliveryResult {
  townId: number;
  cargoId: string;
  amount: number;
  growthPointsEarned: number;
  totalGrowthPoints: number;
  unspentGrowthPoints: number;
  buildingsAdded: TownBuilding[];
}

const DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function readThreshold(options: TownGrowthOptions): number {
  const threshold =
    options.growthPointsPerBuilding === undefined
      ? TOWN_GROWTH_RULES.growthPointsPerBuilding
      : options.growthPointsPerBuilding;
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold <= 0) {
    throw new Error('Town growth pointsPerBuilding must be a finite number above zero.');
  }
  return threshold;
}

function requireTown(state: GameState, townId: number): TownState {
  if (!state || !Array.isArray(state.towns)) {
    throw new Error('Town growth needs a game state with towns.');
  }
  if (!Number.isInteger(townId) || townId < 1) {
    throw new Error('Town id must be a positive integer.');
  }
  const town = state.towns.find((item) => item.id === townId);
  if (!town) throw new Error(`Unknown town: ${townId}.`);
  return town;
}

/** A fresh, empty growth state. */
export function createTownGrowthState(): TownGrowthState {
  return { version: TOWN_GROWTH_RULES.saveVersion, towns: {} };
}

// --- Save validation and helpers ---

/** Validate growth state. Returns one message per problem, or an empty list when valid. */
export function validateTownGrowthState(
  raw: unknown,
  towns?: readonly TownState[],
): string[] {
  const errors: string[] = [];
  if (!isRecord(raw)) return ['Town growth state must be an object.'];
  if (raw.version !== TOWN_GROWTH_RULES.saveVersion) {
    errors.push(`Town growth version must be ${TOWN_GROWTH_RULES.saveVersion}.`);
  }
  if (!isRecord(raw.towns)) {
    errors.push('Town growth towns must be an object.');
    return errors;
  }
  const knownTownIds = towns ? new Set(towns.map((town) => town.id)) : null;
  for (const [key, value] of Object.entries(raw.towns)) {
    const where = `Town growth progress ${key}`;
    if (!/^[1-9]\d*$/.test(key)) {
      errors.push(`${where}: key must be a positive town id.`);
      continue;
    }
    const townId = Number(key);
    if (knownTownIds && !knownTownIds.has(townId)) {
      errors.push(`${where}: unknown town id ${townId}.`);
    }
    if (!isRecord(value)) {
      errors.push(`${where}: must be an object.`);
      continue;
    }
    if (value.townId !== townId) {
      errors.push(`${where}: townId must match the key.`);
    }
    if (!isNonNegativeInt(value.buildingsAdded)) {
      errors.push(`${where}: buildingsAdded must be a whole number that is zero or more.`);
    }
    if (value.naturalDays !== undefined && !isNonNegativeInt(value.naturalDays)) {
      errors.push(`${where}: naturalDays must be a whole number that is zero or more.`);
    }
    if (!isFiniteNonNegative(value.spentGrowthPoints)) {
      errors.push(`${where}: spentGrowthPoints must be a finite number that is zero or more.`);
    }
    if (!isRecord(value.supply)) {
      errors.push(`${where}: supply must be an object.`);
      continue;
    }
    const supply = value.supply;
    if (!isFiniteNonNegative(supply.growthPoints)) {
      errors.push(`${where}: supply.growthPoints must be a finite number that is zero or more.`);
    }
    if (
      isFiniteNonNegative(value.spentGrowthPoints) &&
      isFiniteNonNegative(supply.growthPoints) &&
      value.spentGrowthPoints > supply.growthPoints + 1e-9
    ) {
      errors.push(`${where}: spentGrowthPoints cannot exceed supply.growthPoints.`);
    }
    if (!isRecord(supply.delivered)) {
      errors.push(`${where}: supply.delivered must be an object.`);
    } else {
      for (const [cargoId, amount] of Object.entries(supply.delivered)) {
        if (!CARGO_BY_ID.has(cargoId)) {
          errors.push(`${where}: unknown delivered cargo ${cargoId}.`);
        }
        if (!isNonNegativeInt(amount)) {
          errors.push(`${where}: delivered ${cargoId} must be a whole number that is zero or more.`);
        }
      }
    }
    if (!isRecord(supply.byCategory)) {
      errors.push(`${where}: supply.byCategory must be an object.`);
    } else {
      for (const category of ['food', 'goods', 'fuel', 'mail'] as const) {
        if (!isNonNegativeInt(supply.byCategory[category])) {
          errors.push(`${where}: supply.byCategory.${category} must be a whole number that is zero or more.`);
        }
      }
    }
  }
  return errors;
}

/** Read the growth state on a game state, creating an empty one when missing or invalid. */
export function getTownGrowth(state: GameState): TownGrowthState {
  if (!isRecord(state)) throw new Error('Town growth needs a game state.');
  const holder = state as GameStateWithTownGrowth;
  if (holder.townGrowth !== undefined) {
    const errors = validateTownGrowthState(holder.townGrowth);
    if (errors.length === 0) return holder.townGrowth;
  }
  const fresh = createTownGrowthState();
  holder.townGrowth = fresh;
  return fresh;
}

/** Growth progress for one town. Creates the entry with zero points when missing. */
export function getTownGrowthProgress(
  state: GameState,
  townId: number,
): TownGrowthProgress {
  const town = requireTown(state, townId);
  const growth = getTownGrowth(state);
  const key = String(town.id);
  let progress = growth.towns[key];
  if (!progress) {
          progress = {
        townId: town.id,
        supply: createTownSupplyState(),
        spentGrowthPoints: 0,
        buildingsAdded: 0,
        naturalDays: 0,
      };
    growth.towns[key] = progress;
  }
  return progress;
}

/** Versioned plain JSON save of the town growth state. */
export function saveTownGrowth(state: GameState): TownGrowthSave {
  const growth = getTownGrowth(state);
  const errors = validateTownGrowthState(growth, state.towns);
  if (errors.length > 0) {
    throw new Error(`Cannot save town growth: ${errors.join(' ')}`);
  }
  return {
    version: TOWN_GROWTH_RULES.saveVersion,
    growth: clonePlain(growth),
  };
}

/** Load a versioned town growth save onto a game state. Throws on bad saves. */
export function loadTownGrowth(state: GameState, raw: unknown): TownGrowthState {
  if (!isRecord(raw)) throw new Error('Town growth save must be an object.');
  if (raw.version !== TOWN_GROWTH_RULES.saveVersion) {
    throw new Error(`Unsupported town growth save version: ${String(raw.version)}.`);
  }
  const errors = validateTownGrowthState(raw.growth, state.towns);
  if (errors.length > 0) {
    throw new Error(`Invalid town growth save: ${errors.join(' ')}`);
  }
  const growth = clonePlain(raw.growth as TownGrowthState);
  (state as GameStateWithTownGrowth).townGrowth = growth;
  return growth;
}

// --- Tile rules and growth ---

/**
 * True when a town may add a building on this tile: buildable flat land, no road, no
 * building, depot, station or industry footprint, outside the industry clearance margin,
 * and inside the town kind radius.
 */
export function canTownGrowAt(
  state: GameState,
  townId: number,
  tile: TileCoord,
): boolean {
  const town = requireTown(state, townId);
  if (!isRecord(tile) || !Number.isInteger(tile.x) || !Number.isInteger(tile.y)) return false;
  const size = state.mapSize;
  if (!Number.isInteger(size) || size < 1) return false;
  if (!Array.isArray(state.heights) || state.heights.length !== size * size) return false;
  if (tile.x < 0 || tile.y < 0 || tile.x >= size || tile.y >= size) return false;
  if (!isTownBuildableTile(state.heights, size, tile.x, tile.y)) return false;
  const index = tile.y * size + tile.x;
  if (Array.isArray(state.roads) && state.roads[index] === true) return false;

  const type = getTownType(town.kind);
  const distance = Math.hypot(tile.x - town.tile.x, tile.y - town.tile.y);
  if (distance > type.radius + TOWN_GROWTH_RULES.radiusSlack) return false;

  for (const otherTown of state.towns ?? []) {
    for (const building of otherTown.buildings ?? []) {
      if (building.tile.x === tile.x && building.tile.y === tile.y) return false;
    }
  }
  const industryTiles: TileCoord[] = [];
  for (const industry of state.industries ?? []) {
    for (const industryTile of industry.tiles ?? []) industryTiles.push(industryTile);
  }
  if (isReservedForIndustry(industryTiles, tile.x, tile.y, TOWN_PLACEMENT_RULES.industryMargin)) {
    return false;
  }
  for (const depot of state.depots ?? []) {
    if (depot.tile.x === tile.x && depot.tile.y === tile.y) return false;
  }
  for (const station of state.stations ?? []) {
    if (station.tile.x === tile.x && station.tile.y === tile.y) return false;
  }
  return true;
}

function findGrowthTile(state: GameState, town: TownState): TileCoord | null {
  const size = state.mapSize;
  const seen = new Set<string>();
  const candidates: TileCoord[] = [];
  for (const building of town.buildings) {
    for (const [dx, dy] of DIRS) {
      const x = building.tile.x + dx;
      const y = building.tile.y + dy;
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      const key = `${x},${y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({ x, y });
    }
  }
  candidates.sort((a, b) => {
    const da = Math.hypot(a.x - town.tile.x, a.y - town.tile.y);
    const db = Math.hypot(b.x - town.tile.x, b.y - town.tile.y);
    if (da !== db) return da - db;
    if (a.y !== b.y) return a.y - b.y;
    return a.x - b.x;
  });
  for (const candidate of candidates) {
    if (canTownGrowAt(state, town.id, candidate)) return candidate;
  }
  return null;
}

function hashNumbers(...values: number[]): number {
  let hash = 2166136261;
  for (const value of values) {
    hash ^= value + 0x9e3779b9 + ((hash << 6) >>> 0) + (hash >>> 2);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

function makeBuilding(town: TownState, tile: TileCoord, buildingIndex: number): TownBuilding {
  const type = getTownType(town.kind);
  const seed = hashNumbers(town.id, buildingIndex, tile.x, tile.y);
  const variant = seed % 12;
  const floorSpan = type.floorsMax - type.floorsMin + 1;
  const floors = type.floorsMin + ((seed >>> 8) % floorSpan);
  const rotation = (seed >>> 16) % 4;
  return {
    tile: { x: tile.x, y: tile.y },
    variant,
    floors,
    rotation,
  };
}

/**
 * Spend the growth points this town has earned. Each building costs 8 points. Adds
 * buildings one at a time while points remain and a valid connected tile is free.
 * Returns the buildings added in order.
 */
export function growTown(
  state: GameState,
  townId: number,
  options: TownGrowthOptions = {},
): TownBuilding[] {
  const town = requireTown(state, townId);
  const threshold = readThreshold(options);
  const progress = getTownGrowthProgress(state, town.id);
  const added: TownBuilding[] = [];
  while (
    added.length < TOWN_GROWTH_RULES.maxBuildingsPerCall &&
    progress.supply.growthPoints - progress.spentGrowthPoints >= threshold
  ) {
    const tile = findGrowthTile(state, town);
    if (!tile) break;
    const building = makeBuilding(town, tile, town.buildings.length);
    town.buildings.push(building);
    progress.spentGrowthPoints += threshold;
    progress.buildingsAdded += 1;
    added.push(building);
  }
  return added;
}

export interface TownNaturalGrowthOptions {
  /** True when the town met all its demand on the last settled day. */
  fullDemand?: boolean;
}

export interface TownNaturalGrowthResult {
  townId: number;
  kind: TownKind;
  /** Whole days advanced in this call. */
  days: number;
  /** Timer steps added by this call (days or twice the days with full demand). */
  steps: number;
  stepsPerDay: number;
  /** Days between natural buildings for this town kind at normal speed. */
  intervalDays: number;
  /** Timer steps left toward the next natural building. */
  naturalDays: number;
  buildingsAdded: TownBuilding[];
  naturalBuildings: number;
  totalBuildings: number;
  /** True when no free tile remains inside the kind radius. */
  capped: boolean;
}

/** Days between natural buildings for a town kind with no served demand. */
export function naturalGrowthDaysFor(kind: string): number {
  const type = getTownType(kind);
  return TOWN_NATURAL_GROWTH_RULES.daysByKind[type.id];
}

function naturalTimerDays(progress: TownGrowthProgress): number {
  return isNonNegativeInt(progress.naturalDays) ? progress.naturalDays : 0;
}

/**
 * Advance the slow natural growth timer for one town by whole days (TWN-011). A town with
 * no served demand adds one building every 30 (village), 20 (town) or 10 (city) days. A
 * town that met all its demand on the last settled day counts two timer steps per day, so
 * full demand speeds growth. New buildings use the same connected free tiles and the same
 * kind radius cap as delivery growth; at the cap the timer stays at zero and adds nothing.
 */
export function advanceTownNaturalGrowth(
  state: GameState,
  townId: number,
  days = 1,
  options: TownNaturalGrowthOptions = {},
): TownNaturalGrowthResult {
  if (!isNonNegativeInt(days)) {
    throw new Error('Natural growth days must be a whole number that is zero or more.');
  }
  if (!isRecord(options)) throw new Error('Natural growth options must be an object.');
  const town = requireTown(state, townId);
  const type = getTownType(town.kind);
  const intervalDays = TOWN_NATURAL_GROWTH_RULES.daysByKind[type.id];
  const stepsPerDay =
    options.fullDemand === true ? TOWN_NATURAL_GROWTH_RULES.fullDemandStepsPerDay : 1;
  const steps = days * stepsPerDay;
  const progress = getTownGrowthProgress(state, town.id);
  let timer = naturalTimerDays(progress) + steps;
  const buildingsAdded: TownBuilding[] = [];
  while (buildingsAdded.length < TOWN_GROWTH_RULES.maxBuildingsPerCall && timer >= intervalDays) {
    const tile = findGrowthTile(state, town);
    if (!tile) {
      // The town reached its kind radius cap: hold the timer at zero and stop growing.
      timer = 0;
      break;
    }
    const building = makeBuilding(town, tile, town.buildings.length);
    town.buildings.push(building);
    progress.buildingsAdded += 1;
    buildingsAdded.push(building);
    timer -= intervalDays;
  }
  progress.naturalDays = timer;
  return {
    townId: town.id,
    kind: type.id,
    days,
    steps,
    stepsPerDay,
    intervalDays,
    naturalDays: timer,
    buildingsAdded,
    naturalBuildings: buildingsAdded.length,
    totalBuildings: town.buildings.length,
    capped: findGrowthTile(state, town) === null,
  };
}

/**
 * Deliver whole units of food, goods, fuel or mail to a town. The shared CRG-016 town
 * supply helper validates the cargo and adds catalog growth points. Points are then spent
 * on new buildings through growTown.
 */
export function deliverTownCargo(
  state: GameState,
  townId: number,
  cargoId: string,
  amount: number,
  options: TownGrowthOptions = {},
): TownDeliveryResult {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error('Town delivery amount must be a whole number that is zero or more.');
  }
  const town = requireTown(state, townId);
  const cargo = getCargo(cargoId);
  if (cargo.townDemand === null) {
    throw new Error(`Cargo ${cargoId} is not accepted by towns.`);
  }
  const demand = TOWN_DEMAND_TYPES.find((entry) => entry.category === cargo.townDemand);
  if (!demand) throw new Error(`Unknown town demand category: ${cargo.townDemand}`);
  const progress = getTownGrowthProgress(state, town.id);
  const growthPointsEarned = amount * demand.growthPerUnit;
  deliverToTown(progress.supply, cargoId, amount);
  const buildingsAdded = growTown(state, town.id, options);
  return {
    townId: town.id,
    cargoId,
    amount,
    growthPointsEarned,
    totalGrowthPoints: progress.supply.growthPoints,
    unspentGrowthPoints: progress.supply.growthPoints - progress.spentGrowthPoints,
    buildingsAdded,
  };
}
