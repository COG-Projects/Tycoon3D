// Local town rating (TWN-005). Plain TypeScript, no Three.js. All results are plain JSON.
//
// Each town has a local rating from 0 to 100 built from three parts:
// - Service frequency (weight 0.4): vehicle visits to the town in the last 20 game days
//   (400 ticks). 8 visits in the window give a full score.
// - Reliability (weight 0.3): mean effective reliability (0..1) of those visits. No visits
//   give 0.
// - Unmet demand (weight 0.3): the TWN-003 demand rating for the town divided by 100.
//   A town that met all demand on its last settled day scores high; a town with shortage
//   scores lower. TWN-003's demand rating recovers as more days are fully supplied.
//
// Rating affects growth: growthFactor is 0.75 at rating 0 and 1.25 at rating 100.
// The points one new building costs are the TWN-003 demand-adjusted cost divided by that
// factor, so a well-rated town grows faster. deliverToRatedTown sends cargo into town
// demand stock and into TWN-001 growth with that rating-adjusted threshold.
//
// The view from townRating() / townRatingView() is plain data for the UI: rating, label,
// part scores, visit counts, demand rating, shortage and growth numbers. Service visits live
// in the optional extra root field `townRating`:
//   { version: 1, towns: { [townId]: { townId, visits: [{ tick, reliability, cargoId?, amount }] } } }
// The v9 save validator keeps extra root fields, so saveGame/loadGame round-trip every visit.

import {
  CARGO_BY_ID,
  getCargo,
  type TownDemandCategory,
} from '../../data/cargo/catalog';
import { TICKS_PER_DAY } from '../cargo/recipes';
import {
  getTownDemandProgress,
  townDemandRating,
  townDemandTotals,
  townGrowthPointsPerBuilding,
} from './demand';
import { townGrowthGoalFor, type TownKind } from '../../data/towns';
import { isFundBuildingsActive, TOWN_AUTHORITY_RULES } from './authority';
import { deliverTownCargo, type TownDeliveryResult } from './growth';
import type { GameState, TownState } from '../types';

export const TOWN_RATING_RULES = Object.freeze({
  saveVersion: 1,
  minRating: 0,
  maxRating: 100,
  windowDays: 20,
  targetVisits: 8,
  frequencyWeight: 0.4,
  reliabilityWeight: 0.3,
  unmetDemandWeight: 0.3,
  minGrowthFactor: 0.75,
  maxGrowthFactor: 1.25,
  poorBelow: 35,
  fairBelow: 60,
  goodBelow: 85,
});

export const TOWN_RATING_WINDOW_TICKS = TOWN_RATING_RULES.windowDays * TICKS_PER_DAY;

export type TownRatingLabel = 'poor' | 'fair' | 'good' | 'excellent';

export const TOWN_RATING_LABELS: Readonly<Record<TownRatingLabel, string>> = {
  poor: 'Poor',
  fair: 'Fair',
  good: 'Good',
  excellent: 'Excellent',
};

export interface TownServiceVisit {
  /** Tick when the vehicle visited the town. Visits are stored in tick order. */
  tick: number;
  /** Effective reliability of the visiting vehicle or consist, 0..1. */
  reliability: number;
  /** Optional cargo carried or delivered on this visit. */
  cargoId?: string;
  /** Whole cargo units on this visit. Default 1. */
  amount: number;
}

export interface TownRatingProgress {
  townId: number;
  visits: TownServiceVisit[];
}

export interface TownRatingState {
  version: number;
  towns: Record<string, TownRatingProgress>;
}

export interface TownRatingSave {
  version: number;
  rating: TownRatingState;
}

export type GameStateWithTownRating = GameState & { townRating?: TownRatingState };

export interface TownServiceInput {
  /** Visit tick. Default: current game tick from state.day and state.tickInDay. */
  tick?: number;
  reliability: number;
  cargoId?: string;
  amount?: number;
}

/** Plain rating data for one town, ready for the UI. */
export interface TownRatingView {
  townId: number;
  name: string;
  kind: TownKind;
  /** Tick the rolling service window is measured at. */
  tick: number;
  /** Whole rating 0..100. */
  rating: number;
  label: TownRatingLabel;
  labelText: string;
  /** 0..1 share of targetVisits reached in the window. */
  frequencyScore: number;
  /** 0..1 mean reliability of visits in the window; 0 with no visits. */
  reliabilityScore: number;
  /** 0..1 TWN-003 demand rating divided by 100. */
  demandScore: number;
  /** TWN-003 demand rating 0..100. */
  demandRating: number;
  /** Whole visits in the window. */
  visitsInWindow: number;
  targetVisits: number;
  /** Mean reliability of visits in the window; 0 with no visits. */
  reliability: number;
  /** Latest recorded visit tick, or null when no visit was recorded. */
  latestVisitTick: number | null;
  /** Cumulative shortage units from TWN-003 town demand. */
  unmetDemand: number;
  /** Growth multiplier from the rating (0.75..1.25). */
  growthFactor: number;
  /** Growth points per building with demand and rating applied. */
  growthPointsPerBuilding: number;
  windowDays: number;
  windowTicks: number;
}

export interface TownRatedDeliveryResult {
  townId: number;
  cargoId: string;
  category: TownDemandCategory;
  amount: number;
  /** Stock of this category after delivery. */
  stock: number;
  /** Delivered units of this category so far. */
  delivered: number;
  /** Growth points per building used for TWN-001 growth. */
  growthThreshold: number;
  growth: TownDeliveryResult;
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

function requireTown(state: GameState, townId: number): TownState {
  if (!state || !Array.isArray(state.towns)) {
    throw new Error('Town rating needs a game state with towns.');
  }
  if (!Number.isInteger(townId) || townId < 1) {
    throw new Error('Town id must be a positive integer.');
  }
  const town = state.towns.find((item) => item.id === townId);
  if (!town) throw new Error(`Unknown town: ${townId}.`);
  return town;
}

/** Current game tick from state.day and state.tickInDay. */
export function gameTick(state: GameState): number {
  const day = typeof state.day === 'number' && Number.isFinite(state.day) ? state.day : 0;
  const tickInDay =
    typeof state.tickInDay === 'number' && Number.isFinite(state.tickInDay) ? state.tickInDay : 0;
  return Math.max(0, Math.floor(day * TICKS_PER_DAY + tickInDay));
}

/** Rating label for a whole rating 0..100. */
export function townRatingLabel(rating: number): TownRatingLabel {
  const value = Number.isFinite(rating) ? rating : 0;
  if (value < TOWN_RATING_RULES.poorBelow) return 'poor';
  if (value < TOWN_RATING_RULES.fairBelow) return 'fair';
  if (value < TOWN_RATING_RULES.goodBelow) return 'good';
  return 'excellent';
}

/** Fresh rating state with no towns. */
export function createTownRatingState(): TownRatingState {
  return { version: TOWN_RATING_RULES.saveVersion, towns: {} };
}

/** Fresh progress for one town with no service visits. */
export function createTownRatingProgress(townId: number): TownRatingProgress {
  if (!Number.isInteger(townId) || townId < 1) {
    throw new Error('Town id must be a positive integer.');
  }
  return { townId, visits: [] };
}

// --- Save validation and helpers ---

/** Validate town rating state. Returns one message per problem, or an empty list when valid. */
export function validateTownRatingState(
  raw: unknown,
  towns?: readonly TownState[],
): string[] {
  const errors: string[] = [];
  if (!isRecord(raw)) return ['Town rating state must be an object.'];
  if (raw.version !== TOWN_RATING_RULES.saveVersion) {
    errors.push(`Town rating version must be ${TOWN_RATING_RULES.saveVersion}.`);
  }
  if (!isRecord(raw.towns)) {
    errors.push('Town rating towns must be an object.');
    return errors;
  }
  const knownTownIds = towns ? new Set(towns.map((town) => town.id)) : null;
  for (const [key, value] of Object.entries(raw.towns)) {
    const where = `Town rating progress ${key}`;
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
    if (!Array.isArray(value.visits)) {
      errors.push(`${where}: visits must be a list.`);
      continue;
    }
    let previousTick = -1;
    value.visits.forEach((visit, index) => {
      const visitWhere = `${where}: visit ${index}`;
      if (!isRecord(visit)) {
        errors.push(`${visitWhere} must be an object.`);
        return;
      }
      if (!isNonNegativeInt(visit.tick)) {
        errors.push(`${visitWhere}: tick must be a whole number that is zero or more.`);
      } else {
        if (visit.tick < previousTick) {
          errors.push(`${visitWhere}: visits must be in tick order.`);
        }
        previousTick = visit.tick;
      }
      if (
        typeof visit.reliability !== 'number' ||
        !Number.isFinite(visit.reliability) ||
        visit.reliability < 0 ||
        visit.reliability > 1
      ) {
        errors.push(`${visitWhere}: reliability must be a number from 0 to 1.`);
      }
      if (!isNonNegativeInt(visit.amount)) {
        errors.push(`${visitWhere}: amount must be a whole number that is zero or more.`);
      }
      if (
        visit.cargoId !== undefined &&
        (typeof visit.cargoId !== 'string' || !CARGO_BY_ID.has(visit.cargoId))
      ) {
        errors.push(`${visitWhere}: unknown cargoId ${String(visit.cargoId)}.`);
      }
    });
  }
  return errors;
}

/** Read the rating state on a game state, creating an empty one when missing or invalid. */
export function getTownRating(state: GameState): TownRatingState {
  if (!isRecord(state)) throw new Error('Town rating needs a game state.');
  const holder = state as GameStateWithTownRating;
  if (holder.townRating !== undefined) {
    const errors = validateTownRatingState(holder.townRating);
    if (errors.length === 0) return holder.townRating;
  }
  const fresh = createTownRatingState();
  holder.townRating = fresh;
  return fresh;
}

/** Rating progress for one town, created empty when missing. */
export function getTownRatingProgress(state: GameState, townId: number): TownRatingProgress {
  const town = requireTown(state, townId);
  const rating = getTownRating(state);
  const key = String(town.id);
  let progress = rating.towns[key];
  if (!progress) {
    progress = createTownRatingProgress(town.id);
    rating.towns[key] = progress;
  }
  return progress;
}

/** Versioned plain JSON save of the town rating state. */
export function saveTownRating(state: GameState): TownRatingSave {
  const rating = getTownRating(state);
  const errors = validateTownRatingState(rating, state.towns);
  if (errors.length > 0) throw new Error(`Cannot save town rating: ${errors.join(' ')}`);
  return {
    version: TOWN_RATING_RULES.saveVersion,
    rating: clonePlain(rating),
  };
}

/** Load a versioned town rating save onto a game state. Throws on bad saves. */
export function loadTownRating(state: GameState, raw: unknown): TownRatingState {
  if (!isRecord(raw)) throw new Error('Town rating save must be an object.');
  if (raw.version !== TOWN_RATING_RULES.saveVersion) {
    throw new Error(`Unsupported town rating save version: ${String(raw.version)}.`);
  }
  const errors = validateTownRatingState(raw.rating, state.towns);
  if (errors.length > 0) throw new Error(`Invalid town rating save: ${errors.join(' ')}`);
  const rating = clonePlain(raw.rating as TownRatingState);
  (state as GameStateWithTownRating).townRating = rating;
  return rating;
}

// --- Service records ---

/**
 * Record one vehicle visit to a town. Visits must arrive in tick order. Visits older than
 * the rolling window relative to the new visit are dropped to keep the state bounded.
 */
export function recordTownService(
  state: GameState,
  townId: number,
  input: TownServiceInput,
): TownServiceVisit {
  if (!isRecord(input)) throw new Error('Town service visit is missing.');
  const town = requireTown(state, townId);
  const progress = getTownRatingProgress(state, town.id);
  const tick = input.tick === undefined ? gameTick(state) : input.tick;
  if (!Number.isInteger(tick) || tick < 0) {
    throw new Error('Town service tick must be a whole number that is zero or more.');
  }
  if (
    typeof input.reliability !== 'number' ||
    !Number.isFinite(input.reliability) ||
    input.reliability < 0 ||
    input.reliability > 1
  ) {
    throw new Error('Town service reliability must be a number from 0 to 1.');
  }
  if (input.cargoId !== undefined && !CARGO_BY_ID.has(input.cargoId)) {
    throw new Error(`Unknown cargo: ${input.cargoId}`);
  }
  const amount = input.amount === undefined ? 1 : input.amount;
  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error('Town service amount must be a whole number that is zero or more.');
  }
  const last = progress.visits[progress.visits.length - 1];
  if (last && tick < last.tick) {
    throw new Error('Town service visits must be recorded in tick order.');
  }
  const visit: TownServiceVisit = { tick, reliability: input.reliability, amount };
  if (input.cargoId !== undefined) visit.cargoId = input.cargoId;
  progress.visits.push(visit);
  const cutoff = tick - TOWN_RATING_WINDOW_TICKS;
  progress.visits = progress.visits.filter((item) => item.tick >= cutoff);
  return { ...visit };
}

/** Record several visits to one town in order. */
export function recordTownServiceVisits(
  state: GameState,
  townId: number,
  visits: readonly TownServiceInput[],
): TownServiceVisit[] {
  if (!Array.isArray(visits)) throw new Error('Town service visits must be a list.');
  requireTown(state, townId);
  return visits.map((visit) => recordTownService(state, townId, visit));
}

// --- Rating, growth and view ---

function referenceTick(state: GameState, progress: TownRatingProgress, tick?: number): number {
  const base = tick === undefined ? gameTick(state) : tick;
  if (!Number.isInteger(base) || base < 0) {
    throw new Error('Town rating tick must be a whole number that is zero or more.');
  }
  const latest = progress.visits.length
    ? progress.visits[progress.visits.length - 1].tick
    : 0;
  return Math.max(base, latest);
}

function activeVisits(progress: TownRatingProgress, tick: number): TownServiceVisit[] {
  return progress.visits.filter(
    (visit) => visit.tick <= tick && tick - visit.tick <= TOWN_RATING_WINDOW_TICKS,
  );
}

/**
 * Full local rating breakdown for one town. The optional tick overrides the window end;
 * the latest recorded visit tick is always used when it is later.
 */
export function townRatingView(state: GameState, townId: number, tick?: number): TownRatingView {
  const town = requireTown(state, townId);
  const progress = getTownRatingProgress(state, town.id);
  const currentTick = referenceTick(state, progress, tick);
  const visits = activeVisits(progress, currentTick);
  const frequencyScore = Math.min(1, visits.length / TOWN_RATING_RULES.targetVisits);
  const reliabilityScore =
    visits.length === 0
      ? 0
      : Math.max(
          0,
          Math.min(
            1,
            visits.reduce((sum, visit) => sum + visit.reliability, 0) / visits.length,
          ),
        );
  const demandRating = townDemandRating(state, town.id);
  const demandScore = demandRating / 100;
  const weighted =
    TOWN_RATING_RULES.frequencyWeight * frequencyScore +
    TOWN_RATING_RULES.reliabilityWeight * reliabilityScore +
    TOWN_RATING_RULES.unmetDemandWeight * demandScore;
  const rating = Math.max(
    TOWN_RATING_RULES.minRating,
    Math.min(TOWN_RATING_RULES.maxRating, Math.round(weighted * 100)),
  );
  const label = townRatingLabel(rating);
  const growthFactor =
    TOWN_RATING_RULES.minGrowthFactor +
    (TOWN_RATING_RULES.maxGrowthFactor - TOWN_RATING_RULES.minGrowthFactor) * (rating / 100);
  const baseThreshold = townGrowthPointsPerBuilding(state, town.id);
  // TWN-012: funded town buildings halve the growth threshold for 90 game days.
  const fundedDivisor = isFundBuildingsActive(state, town.id)
    ? TOWN_AUTHORITY_RULES.fundBuildingsGrowthDivisor
    : 1;
  const growthPointsPerBuilding = Math.max(
    1,
    Math.round(baseThreshold / growthFactor / fundedDivisor),
  );
  const latestVisitTick = progress.visits.length
    ? progress.visits[progress.visits.length - 1].tick
    : null;
  return {
    townId: town.id,
    name: town.name,
    kind: town.kind,
    tick: currentTick,
    rating,
    label,
    labelText: TOWN_RATING_LABELS[label],
    frequencyScore,
    reliabilityScore,
    demandScore,
    demandRating,
    visitsInWindow: visits.length,
    targetVisits: TOWN_RATING_RULES.targetVisits,
    reliability: reliabilityScore,
    latestVisitTick,
    unmetDemand: townDemandTotals(state, town.id).totalShortage,
    growthFactor,
    growthPointsPerBuilding,
    windowDays: TOWN_RATING_RULES.windowDays,
    windowTicks: TOWN_RATING_WINDOW_TICKS,
  };
}

/** Whole local rating 0..100 for one town. */
export function townRating(state: GameState, townId: number, tick?: number): number {
  return townRatingView(state, townId, tick).rating;
}

/** Growth multiplier from the local rating: 0.75 at rating 0 to 1.25 at rating 100. */
export function townRatingGrowthFactor(state: GameState, townId: number, tick?: number): number {
  return townRatingView(state, townId, tick).growthFactor;
}

/** Growth points per building with demand and local rating applied. */
export function townRatingGrowthPointsPerBuilding(
  state: GameState,
  townId: number,
  tick?: number,
): number {
  return townRatingView(state, townId, tick).growthPointsPerBuilding;
}

/**
 * Deliver whole units of a town-demand cargo. The cargo enters the TWN-003 demand stock and
 * feeds TWN-001 growth with the rating-adjusted growth threshold.
 */
export function deliverToRatedTown(
  state: GameState,
  townId: number,
  cargoId: string,
  amount: number,
): TownRatedDeliveryResult {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error('Delivery amount must be a whole number that is zero or more.');
  }
  const town = requireTown(state, townId);
  const cargo = getCargo(cargoId);
  if (cargo.townDemand === null) {
    throw new Error(`Cargo ${cargoId} is not accepted by towns.`);
  }
  const category = cargo.townDemand;
  const progress = getTownDemandProgress(state, town.id);
  if (amount > 0) {
    progress.stock[category] += amount;
    progress.delivered[category] += amount;
    progress.deliveredByCargo[cargoId] = (progress.deliveredByCargo[cargoId] ?? 0) + amount;
    const goal = townGrowthGoalFor(town.kind);
    if (goal && category === goal.category) {
      progress.goalDelivered = (progress.goalDelivered ?? 0) + amount;
    }
  }
  const growthThreshold = townRatingGrowthPointsPerBuilding(state, town.id);
  const growth = deliverTownCargo(state, town.id, cargoId, amount, {
    growthPointsPerBuilding: growthThreshold,
  });
  return {
    townId: town.id,
    cargoId,
    category,
    amount,
    stock: progress.stock[category],
    delivered: progress.delivered[category],
    growthThreshold,
    growth,
  };
}
