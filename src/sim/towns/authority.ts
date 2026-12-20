// Local town authority (TWN-012). Plain TypeScript, no Three.js. All results are plain JSON.
//
// Each town has a local authority rating from -1000 to 1000, starting at 500:
// - Bulldozing player roads, depots or truck stops inside the town influence area lowers it
//   (road -18, depot or stop -50). Town buildings still cannot be bulldozed.
// - Planting trees raises it by 7 up to the maximum rating, costs COSTS.plantTrees and adds a
//   town news item (kind 'rating').
// - An active station action raises it (+12) through recordTownAction 'station-active'.
// - While the rating is below the starting rating it recovers +5 per game month (30 days).
// - buildStation inside the town influence area is refused below -200 with a clear error.
// - fundTownBuildings costs COSTS.fundTownBuildings, records an expense and sets
//   fundBuildingsDays = 90. While funded days remain, rating.ts halves the growth threshold.
//
// State lives in the optional extra root field `townAuthority` on GameState:
//   { version: 1, towns: { [townId]: { townId, authorityRating, fundBuildingsDays, lastDay,
//     treePlantings } } }
// The v9 save validator keeps extra root fields, so saves round-trip the authority state.
// The day clock is lazy: getTownAuthorityProgress syncs funded days and monthly recovery
// against state.day, so no live tick hook is needed.

import { COSTS } from '../../data/costs';
import { getTownType } from '../../data/towns';
import { recordLedgerEntry } from '../economy/ledger';
import type { GameState, TileCoord, TownState } from '../types';
import { addTownNewsItem } from './news';

export const TOWN_AUTHORITY_ACTIONS = [
  'bulldoze-road',
  'bulldoze-building',
  'plant-trees',
  'station-active',
] as const;
export type TownAuthorityAction = (typeof TOWN_AUTHORITY_ACTIONS)[number];

export const TOWN_AUTHORITY_RULES = Object.freeze({
  saveVersion: 1,
  startRating: 500,
  minRating: -1000,
  maxRating: 1000,
  stationGateRating: -200,
  // Extra tiles beyond the town kind radius that count as inside the town.
  influenceSlack: 2,
  roadBulldozePenalty: 18,
  buildingBulldozePenalty: 50,
  treePlantGain: 7,
  activeStationGain: 12,
  monthlyRecovery: 5,
  daysPerMonth: 30,
  fundBuildingsDays: 90,
  // The growth threshold is divided by this while funded days remain.
  fundBuildingsGrowthDivisor: 2,
});

export interface TownAuthorityProgress {
  townId: number;
  /** Local authority rating from -1000 to 1000. Starts at 500. */
  authorityRating: number;
  /** Funded building days still active, 0..90. */
  fundBuildingsDays: number;
  /** Last game day the lazy clock synced this progress to. */
  lastDay: number;
  /** Number of tree planting actions, used for unique news keys. */
  treePlantings: number;
}

export interface TownAuthorityState {
  version: number;
  towns: Record<string, TownAuthorityProgress>;
}

export interface TownAuthoritySave {
  version: number;
  authority: TownAuthorityState;
}

export type GameStateWithTownAuthority = GameState & { townAuthority?: TownAuthorityState };

export interface TownAuthorityResult {
  ok: boolean;
  error?: string;
  townId?: number;
  cost?: number;
  authorityRating?: number;
  fundBuildingsDays?: number;
  newsItemId?: number | null;
}

/** Plain authority data for one town, ready for the UI and tests. */
export interface TownAuthorityView {
  townId: number;
  name: string;
  authorityRating: number;
  stationGateRating: number;
  canBuildStation: boolean;
  fundBuildingsDays: number;
  fundBuildingsActive: boolean;
  treePlantings: number;
  influenceRadius: number;
  monthlyRecovery: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isAuthorityAction(value: unknown): value is TownAuthorityAction {
  return typeof value === 'string' && (TOWN_AUTHORITY_ACTIONS as readonly string[]).includes(value);
}

function currentDay(state: GameState): number {
  return typeof state.day === 'number' && Number.isFinite(state.day) && state.day > 0
    ? Math.floor(state.day)
    : 0;
}

function requireTown(state: GameState, townId: number): TownState {
  if (!state || !Array.isArray(state.towns)) {
    throw new Error('Town authority needs a game state with towns.');
  }
  if (!Number.isInteger(townId) || townId < 1) {
    throw new Error('Town id must be a positive integer.');
  }
  const town = state.towns.find((item) => item.id === townId);
  if (!town) throw new Error(`Unknown town: ${townId}.`);
  return town;
}

function clampRating(value: number): number {
  return Math.max(TOWN_AUTHORITY_RULES.minRating, Math.min(TOWN_AUTHORITY_RULES.maxRating, value));
}

// --- Save validation and helpers ---

export function createTownAuthorityState(): TownAuthorityState {
  return { version: TOWN_AUTHORITY_RULES.saveVersion, towns: {} };
}

export function createTownAuthorityProgress(townId: number, day = 0): TownAuthorityProgress {
  if (!Number.isInteger(townId) || townId < 1) {
    throw new Error('Town id must be a positive integer.');
  }
  if (!isNonNegativeInt(day)) {
    throw new Error('Town authority day must be a whole number that is zero or more.');
  }
  return {
    townId,
    authorityRating: TOWN_AUTHORITY_RULES.startRating,
    fundBuildingsDays: 0,
    lastDay: day,
    treePlantings: 0,
  };
}

/** Validate town authority state. Returns one message per problem, or an empty list when valid. */
export function validateTownAuthorityState(
  raw: unknown,
  towns?: readonly TownState[],
): string[] {
  const errors: string[] = [];
  if (!isRecord(raw)) return ['Town authority state must be an object.'];
  if (raw.version !== TOWN_AUTHORITY_RULES.saveVersion) {
    errors.push(`Town authority version must be ${TOWN_AUTHORITY_RULES.saveVersion}.`);
  }
  if (!isRecord(raw.towns)) {
    errors.push('Town authority towns must be an object.');
    return errors;
  }
  const knownTownIds = towns ? new Set(towns.map((town) => town.id)) : null;
  for (const [key, value] of Object.entries(raw.towns)) {
    const where = `Town authority progress ${key}`;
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
    if (
      typeof value.authorityRating !== 'number' ||
      !Number.isInteger(value.authorityRating) ||
      value.authorityRating < TOWN_AUTHORITY_RULES.minRating ||
      value.authorityRating > TOWN_AUTHORITY_RULES.maxRating
    ) {
      errors.push(
        `${where}: authorityRating must be a whole number from ${TOWN_AUTHORITY_RULES.minRating} to ${TOWN_AUTHORITY_RULES.maxRating}.`,
      );
    }
    if (
      !isNonNegativeInt(value.fundBuildingsDays) ||
      value.fundBuildingsDays > TOWN_AUTHORITY_RULES.fundBuildingsDays
    ) {
      errors.push(
        `${where}: fundBuildingsDays must be a whole number from 0 to ${TOWN_AUTHORITY_RULES.fundBuildingsDays}.`,
      );
    }
    if (!isNonNegativeInt(value.lastDay)) {
      errors.push(`${where}: lastDay must be a whole number that is zero or more.`);
    }
    if (!isNonNegativeInt(value.treePlantings)) {
      errors.push(`${where}: treePlantings must be a whole number that is zero or more.`);
    }
  }
  return errors;
}

/** Read the authority state on a game state, creating an empty one when missing or invalid. */
export function getTownAuthority(state: GameState): TownAuthorityState {
  if (!isRecord(state)) throw new Error('Town authority needs a game state.');
  const holder = state as GameStateWithTownAuthority;
  if (holder.townAuthority !== undefined) {
    const errors = validateTownAuthorityState(holder.townAuthority, state.towns);
    if (errors.length === 0) return holder.townAuthority;
  }
  const fresh = createTownAuthorityState();
  holder.townAuthority = fresh;
  return fresh;
}

function syncClock(progress: TownAuthorityProgress, day: number): void {
  if (day <= progress.lastDay) return;
  const elapsed = day - progress.lastDay;
  if (progress.fundBuildingsDays > 0) {
    progress.fundBuildingsDays = Math.max(0, progress.fundBuildingsDays - elapsed);
  }
  if (progress.authorityRating < TOWN_AUTHORITY_RULES.startRating) {
    const months =
      Math.floor(day / TOWN_AUTHORITY_RULES.daysPerMonth) -
      Math.floor(progress.lastDay / TOWN_AUTHORITY_RULES.daysPerMonth);
    if (months > 0) {
      progress.authorityRating = Math.min(
        TOWN_AUTHORITY_RULES.startRating,
        progress.authorityRating + months * TOWN_AUTHORITY_RULES.monthlyRecovery,
      );
    }
  }
  progress.lastDay = day;
}

/** Authority progress for one town, created fresh when missing and synced to the current day. */
export function getTownAuthorityProgress(state: GameState, townId: number): TownAuthorityProgress {
  const town = requireTown(state, townId);
  const authority = getTownAuthority(state);
  const key = String(town.id);
  let progress = authority.towns[key];
  if (!progress) {
    progress = createTownAuthorityProgress(town.id, currentDay(state));
    authority.towns[key] = progress;
  }
  syncClock(progress, currentDay(state));
  return progress;
}

/** Versioned plain JSON save of the town authority state. */
export function saveTownAuthority(state: GameState): TownAuthoritySave {
  const authority = getTownAuthority(state);
  const errors = validateTownAuthorityState(authority, state.towns);
  if (errors.length > 0) throw new Error(`Cannot save town authority: ${errors.join(' ')}`);
  return {
    version: TOWN_AUTHORITY_RULES.saveVersion,
    authority: clonePlain(authority),
  };
}

/** Load a versioned town authority save onto a game state. Throws on bad saves. */
export function loadTownAuthority(state: GameState, raw: unknown): TownAuthorityState {
  if (!isRecord(raw)) throw new Error('Town authority save must be an object.');
  if (raw.version !== TOWN_AUTHORITY_RULES.saveVersion) {
    throw new Error(`Unsupported town authority save version: ${String(raw.version)}.`);
  }
  const errors = validateTownAuthorityState(raw.authority, state.towns);
  if (errors.length > 0) throw new Error(`Invalid town authority save: ${errors.join(' ')}`);
  const authority = clonePlain(raw.authority as TownAuthorityState);
  (state as GameStateWithTownAuthority).townAuthority = authority;
  return authority;
}

// --- Town influence area ---

/** Radius in tiles that counts as inside a town for local authority actions and gates. */
export function townAuthorityInfluenceRadius(town: TownState): number {
  return getTownType(town.kind).radius + TOWN_AUTHORITY_RULES.influenceSlack;
}

/** True when a tile is inside the town influence area (town center plus kind radius). */
export function isTileInTownAuthorityArea(
  town: Pick<TownState, 'kind' | 'tile'>,
  tile: TileCoord,
): boolean {
  if (!isRecord(town) || !isRecord(tile)) return false;
  if (!isRecord(town.tile) || !isRecord(tile)) return false;
  const radius = townAuthorityInfluenceRadius(town as TownState);
  const dx = tile.x - town.tile.x;
  const dy = tile.y - town.tile.y;
  return dx * dx + dy * dy <= radius * radius;
}

/** Every town whose influence area covers the tile, in town id order. */
export function townsInAuthorityArea(state: GameState, tile: TileCoord): TownState[] {
  if (!isRecord(state) || !Array.isArray(state.towns) || !isRecord(tile)) return [];
  return state.towns.filter((town) => isTileInTownAuthorityArea(town, tile));
}

// --- Rating actions ---

/** Whole local authority rating -1000..1000 for one town. Starts at 500. */
export function getAuthorityRating(state: GameState, townId: number): number {
  return getTownAuthorityProgress(state, townId).authorityRating;
}

/**
 * Record one local authority action for a town and return the new rating.
 * Road bulldozing lowers the rating by 18, depot/stop bulldozing by 50, planting trees
 * raises it by 7 up to the maximum rating, and an active station raises it by 12.
 */
export function recordTownAction(
  state: GameState,
  townId: number,
  action: TownAuthorityAction,
): number {
  if (!isAuthorityAction(action)) {
    throw new Error(`Unknown town authority action: ${String(action)}.`);
  }
  const progress = getTownAuthorityProgress(state, townId);
  if (action === 'plant-trees') {
    if (progress.authorityRating < TOWN_AUTHORITY_RULES.maxRating) {
      progress.authorityRating = clampRating(
        progress.authorityRating + TOWN_AUTHORITY_RULES.treePlantGain,
      );
    }
    progress.treePlantings += 1;
    return progress.authorityRating;
  }
  const delta =
    action === 'bulldoze-road'
      ? -TOWN_AUTHORITY_RULES.roadBulldozePenalty
      : action === 'bulldoze-building'
        ? -TOWN_AUTHORITY_RULES.buildingBulldozePenalty
        : TOWN_AUTHORITY_RULES.activeStationGain;
  progress.authorityRating = clampRating(progress.authorityRating + delta);
  return progress.authorityRating;
}

/**
 * Record a bulldoze-type action for every town whose influence area covers the tile.
 * Returns the town ids that were affected.
 */
export function recordTownActionInArea(
  state: GameState,
  tile: TileCoord,
  action: TownAuthorityAction,
): number[] {
  if (action === 'plant-trees' || action === 'station-active') {
    throw new Error(`Action ${action} needs a town id, not a tile.`);
  }
  const townIds = townsInAuthorityArea(state, tile).map((town) => town.id);
  for (const townId of townIds) recordTownAction(state, townId, action);
  return townIds;
}

/**
 * Permission gate for a new truck stop: towns whose influence area covers the tile refuse
 * when their local authority rating is below -200. Returns the first refusal clearly.
 */
export function stationAuthorityGate(
  state: GameState,
  tile: TileCoord,
): { ok: true } | { ok: false; error: string } {
  for (const town of townsInAuthorityArea(state, tile)) {
    const rating = getAuthorityRating(state, town.id);
    if (rating < TOWN_AUTHORITY_RULES.stationGateRating) {
      return {
        ok: false,
        error: `${town.name} local authority refuses a station here: rating ${rating} is below ${TOWN_AUTHORITY_RULES.stationGateRating}.`,
      };
    }
  }
  return { ok: true };
}

/** True while funded building days remain for the town. */
export function isFundBuildingsActive(state: GameState, townId: number): boolean {
  return getTownAuthorityProgress(state, townId).fundBuildingsDays > 0;
}

/** Whole local authority view for one town. Created on demand and plain JSON. */
export function townAuthorityView(state: GameState, townId: number): TownAuthorityView {
  const town = requireTown(state, townId);
  const progress = getTownAuthorityProgress(state, town.id);
  return {
    townId: town.id,
    name: town.name,
    authorityRating: progress.authorityRating,
    stationGateRating: TOWN_AUTHORITY_RULES.stationGateRating,
    canBuildStation: progress.authorityRating >= TOWN_AUTHORITY_RULES.stationGateRating,
    fundBuildingsDays: progress.fundBuildingsDays,
    fundBuildingsActive: progress.fundBuildingsDays > 0,
    treePlantings: progress.treePlantings,
    influenceRadius: townAuthorityInfluenceRadius(town),
    monthlyRecovery: TOWN_AUTHORITY_RULES.monthlyRecovery,
  };
}

// --- Local authority actions ---

/**
 * Fund new buildings in a town. Costs COSTS.fundTownBuildings, records the expense and sets
 * fundBuildingsDays = 90 so the growth threshold is halved while the days remain.
 */
export function fundTownBuildings(state: GameState, townId: number): TownAuthorityResult {
  const town = requireTown(state, townId);
  const progress = getTownAuthorityProgress(state, town.id);
  const cost = COSTS.fundTownBuildings;
  if (typeof state.money !== 'number' || !Number.isFinite(state.money) || state.money < cost) {
    return {
      ok: false,
      error: `Not enough money to fund town buildings (needs $${cost}).`,
    };
  }
  state.money -= cost;
  recordLedgerEntry(state, {
    category: 'other_expense',
    amount: -cost,
    refId: town.id,
    note: `Funded town buildings in ${town.name}`,
  });
  progress.fundBuildingsDays = TOWN_AUTHORITY_RULES.fundBuildingsDays;
  const news = addTownNewsItem(state, {
    kind: 'growth',
    townId: town.id,
    title: `Buildings funded in ${town.name}`,
    message: `${town.name} will grow faster for ${TOWN_AUTHORITY_RULES.fundBuildingsDays} days.`,
    severity: 'good',
    dedupeKey: `fund:${town.id}:${currentDay(state)}`,
    data: { fundBuildingsDays: progress.fundBuildingsDays },
  });
  return {
    ok: true,
    townId: town.id,
    cost,
    authorityRating: progress.authorityRating,
    fundBuildingsDays: progress.fundBuildingsDays,
    newsItemId: news ? news.id : null,
  };
}

/**
 * Plant trees in a town. Costs COSTS.plantTrees, records the expense, raises the local
 * authority rating by 7 up to the maximum and adds a town news item.
 */
export function plantTrees(state: GameState, townId: number): TownAuthorityResult {
  const town = requireTown(state, townId);
  const cost = COSTS.plantTrees;
  if (typeof state.money !== 'number' || !Number.isFinite(state.money) || state.money < cost) {
    return {
      ok: false,
      error: `Not enough money to plant trees (needs $${cost}).`,
    };
  }
  state.money -= cost;
  recordLedgerEntry(state, {
    category: 'other_expense',
    amount: -cost,
    refId: town.id,
    note: `Planted trees in ${town.name}`,
  });
  const authorityRating = recordTownAction(state, town.id, 'plant-trees');
  const progress = getTownAuthorityProgress(state, town.id);
  const news = addTownNewsItem(state, {
    kind: 'rating',
    townId: town.id,
    title: `Trees planted in ${town.name}`,
    message: `${town.name} local authority rating is now ${authorityRating}.`,
    severity: 'good',
    dedupeKey: `trees:${town.id}:${progress.treePlantings}`,
    data: { authorityRating },
  });
  return {
    ok: true,
    townId: town.id,
    cost,
    authorityRating,
    newsItemId: news ? news.id : null,
  };
}
