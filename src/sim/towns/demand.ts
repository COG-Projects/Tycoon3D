// Town demand for food, goods, fuel and mail (TWN-003). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// Each town kind has daily demand rates per category. Delivered cargo waits in the town
// stock and is consumed when a game day settles (TICKS_PER_DAY ticks). Missing stock is
// recorded as shortage. The demand state lives in the optional extra root field
// `townDemand` on GameState, so v9 save validation and saveGame/loadGame keep it.
//
// Demand drives four outcomes:
// - Growth: each delivery also feeds TWN-001 town growth. A town that met all demand on
//   the last settled day grows 25% faster (6 points per building); a town with shortage
//   grows 50% slower (16 points per building); no demand history is neutral (8 points).
// - Growth goal (TWN-013): a town kind may set one daily growth cargo goal in
//   data/towns.ts (city: goods, town: food, village: none). Units of the goal category
//   delivered between two day settlements count toward that day's goal and the count
//   resets when the day settles. A town with a goal that meets it gets the fast growth
//   factor (1.25, 6 points per building); a town that misses it gets the slow factor
//   (0.5, 16 points). Villages without a goal keep the demand-only growth factor.
// - Rating: a 0..100 local demand rating combines cumulative satisfaction (60%) and the
//   last settled day (40%). Full service gives 100, total shortage gives 0.
// - Payments: town deliveries pay 20% more at rating 100, 20% less at rating 0 and the
//   normal CRG-010 payment before any day has settled (factor 1). The adjustment wraps
//   the shared calculatePayment engine without changing cargo base rates.

import {
  CARGO_BY_ID,
  TOWN_DEMAND_TYPES,
  getCargo,
  type TownDemandCategory,
} from '../../data/cargo/catalog';
import { getTownType, type TownGrowthGoal, type TownKind } from '../../data/towns';
import { calculatePayment, type PaymentInput, type PaymentResult } from '../cargo/payments';
import { TICKS_PER_DAY } from '../cargo/recipes';
import { townStopCoverage, townStopLinks } from '../roads/townStops';
import { TOWN_GROWTH_RULES, deliverTownCargo, type TownDeliveryResult } from './growth';
import type { GameState, TownState } from '../types';

export const TOWN_DEMAND_CATEGORIES: readonly TownDemandCategory[] = ['food', 'goods', 'fuel', 'mail'];

export type TownDemandRates = Record<TownDemandCategory, number>;
export type TownDemandCounts = Record<TownDemandCategory, number>;
export type TownCargoCounts = Record<string, number>;

export const TOWN_DEMAND_RATES: Readonly<Record<TownKind, Readonly<TownDemandRates>>> = {
  village: { food: 2, goods: 1, fuel: 1, mail: 1 },
  town: { food: 4, goods: 2, fuel: 2, mail: 2 },
  city: { food: 8, goods: 4, fuel: 4, mail: 3 },
};

export const TOWN_DEMAND_RULES = Object.freeze({
  saveVersion: 1,
  /** Last-day satisfaction giving the neutral growth rate. */
  neutralSatisfaction: 1,
  growthFactorMin: 0.5,
  growthFactorMax: 1.25,
  /** TWN-013 growth factor for a day whose growth cargo goal was met or missed. */
  goalMetGrowthFactor: 1.25,
  goalUnmetGrowthFactor: 0.5,
  paymentFactorMin: 0.8,
  paymentFactorMax: 1.2,
  /** Weight of lifetime satisfaction in the demand rating; the rest is the last day. */
  lifetimeRatingWeight: 0.6,
  lastDayRatingWeight: 0.4,
});

export interface TownDemandProgress {
  townId: number;
  /** Ticks into the current day, 0 .. TICKS_PER_DAY - 1. */
  ticksIntoDay: number;
  /** Whole units delivered and not yet eaten. */
  stock: TownDemandCounts;
  /** Whole units delivered per category. */
  delivered: TownDemandCounts;
  /** Whole units eaten per category. */
  consumed: TownDemandCounts;
  /** Whole units of demand that could not be met per category. */
  shortage: TownDemandCounts;
  /** Whole units delivered per cargo id. */
  deliveredByCargo: TownCargoCounts;
  settledDays: number;
  /** Settled days with no shortage. */
  fullDays: number;
  /** Settled days with some demand met and some shortage. */
  partialDays: number;
  /** Settled days with no demand met. */
  shortageDays: number;
  lastDayDemand: number;
  lastDayShortage: number;
  /** Demand met share on the last settled day, 0..1 (1 before any day settles). */
  lastSatisfaction: number;
  // TWN-013 optional goal fields, set when a town with a goal settles a day. Older saves
  // without them stay valid and start a fresh goal day at their next settlement.
  /** Cumulative goal-cargo deliveries at the last settlement (start of the current goal day). */
  goalDeliveryBase?: number;
  /** Units of the goal category delivered on the last settled day. */
  lastDayGoalDelivered?: number;
  /** True when the last settled day met the town growth goal, false when it missed. */
  lastDayGoalMet?: boolean | null;
  /** Settled days that met the growth goal. */
  goalDaysMet?: number;
}

export interface TownDemandState {
  version: number;
  towns: Record<string, TownDemandProgress>;
}

export interface TownDemandSave {
  version: number;
  demand: TownDemandState;
}

export type GameStateWithTownDemand = GameState & { townDemand?: TownDemandState };

export interface TownDemandDay {
  /** Settled day count after this day. */
  day: number;
  demand: TownDemandCounts;
  consumed: TownDemandCounts;
  shortage: TownDemandCounts;
  satisfaction: number;
}

export interface TownDemandAdvanceResult {
  townId: number;
  ticks: number;
  days: TownDemandDay[];
  settledDays: number;
  lastSatisfaction: number;
  rating: number;
  growthFactor: number;
  paymentFactor: number;
  /** TWN-013 goal result of the last settled day: true met, false missed, null no goal or no settled day. */
  goalMet: boolean | null;
}

export interface TownDemandDeliveryResult {
  townId: number;
  cargoId: string;
  category: TownDemandCategory;
  amount: number;
  /** Stock of this category after delivery. */
  stock: number;
  /** Delivered units of this category so far. */
  delivered: number;
  stockByCategory: TownDemandCounts;
  /** Growth points per building used for the forwarded TWN-001 delivery. */
  growthThreshold: number;
  growth: TownDeliveryResult;
}

export interface TownDemandTotals {
  townId: number;
  dailyRates: TownDemandRates;
  stock: TownDemandCounts;
  delivered: TownDemandCounts;
  consumed: TownDemandCounts;
  shortage: TownDemandCounts;
  totalDelivered: number;
  totalConsumed: number;
  totalShortage: number;
  settledDays: number;
  fullDays: number;
  partialDays: number;
  shortageDays: number;
}

export interface TownDemandPayment {
  basePayment: number;
  factor: number;
  rating: number;
  payment: number;
}

export interface TownPaymentResult extends PaymentResult {
  townId: number;
  basePayment: number;
  demandFactor: number;
}

export interface TownDemandView {
  townId: number;
  kind: TownKind;
  dailyRates: TownDemandRates;
  stock: TownDemandCounts;
  delivered: TownDemandCounts;
  consumed: TownDemandCounts;
  shortage: TownDemandCounts;
  deliveredByCargo: TownCargoCounts;
  ticksIntoDay: number;
  settledDays: number;
  fullDays: number;
  partialDays: number;
  shortageDays: number;
  lastDayDemand: number;
  lastDayShortage: number;
  lastSatisfaction: number;
  satisfaction: number;
  rating: number;
  growthFactor: number;
  growthPointsPerBuilding: number;
  paymentFactor: number;
}

export interface TownGrowthGoalProgress {
  townId: number;
  kind: TownKind;
  /** Goal cargo category, or null when the town kind has no growth goal. */
  category: TownDemandCategory | null;
  /** Units of the goal category needed per day, or null when there is no goal. */
  target: number | null;
  /** Units of the goal category delivered since the last day settled (current day). */
  deliveredToday: number;
  /** Units of the goal category delivered on the last settled day. */
  lastDayDelivered: number;
  /** True when the last settled day met the goal, false when missed, null for no goal or no settled day. */
  lastDayGoalMet: boolean | null;
  /** Settled days that met the goal. */
  goalDaysMet: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function zeroCounts(): TownDemandCounts {
  return { food: 0, goods: 0, fuel: 0, mail: 0 };
}

function cloneCounts(counts: TownDemandCounts): TownDemandCounts {
  return { food: counts.food, goods: counts.goods, fuel: counts.fuel, mail: counts.mail };
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function requireTown(state: GameState, townId: number): TownState {
  if (!state || !Array.isArray(state.towns)) {
    throw new Error('Town demand needs a game state with towns.');
  }
  if (!Number.isInteger(townId) || townId < 1) {
    throw new Error('Town id must be a positive integer.');
  }
  const town = state.towns.find((item) => item.id === townId);
  if (!town) throw new Error(`Unknown town: ${townId}.`);
  return town;
}

/** Daily demand rates for a town kind. Returns a copy. */
export function townDemandRatesFor(kind: string): TownDemandRates {
  const type = getTownType(kind);
  const rates = TOWN_DEMAND_RATES[type.id];
  return { food: rates.food, goods: rates.goods, fuel: rates.fuel, mail: rates.mail };
}

/** Fresh demand state with no towns. */
export function createTownDemandState(): TownDemandState {
  return { version: TOWN_DEMAND_RULES.saveVersion, towns: {} };
}

/** Fresh progress for one town: empty stock and neutral last satisfaction. */
export function createTownDemandProgress(townId: number): TownDemandProgress {
  if (!Number.isInteger(townId) || townId < 1) {
    throw new Error('Town id must be a positive integer.');
  }
  return {
    townId,
    ticksIntoDay: 0,
    stock: zeroCounts(),
    delivered: zeroCounts(),
    consumed: zeroCounts(),
    shortage: zeroCounts(),
    deliveredByCargo: {},
    settledDays: 0,
    fullDays: 0,
    partialDays: 0,
    shortageDays: 0,
    lastDayDemand: 0,
    lastDayShortage: 0,
    lastSatisfaction: 1,
  };
}

// --- Save validation and helpers ---

function validateCounts(value: unknown, where: string, errors: string[]): void {
  if (!isRecord(value)) {
    errors.push(`${where} must be an object.`);
    return;
  }
  for (const category of TOWN_DEMAND_CATEGORIES) {
    if (!isNonNegativeInt(value[category])) {
      errors.push(`${where}.${category} must be a whole number that is zero or more.`);
    }
  }
}

/** Validate town demand state. Returns one message per problem, or an empty list when valid. */
export function validateTownDemandState(
  raw: unknown,
  towns?: readonly TownState[],
): string[] {
  const errors: string[] = [];
  if (!isRecord(raw)) return ['Town demand state must be an object.'];
  if (raw.version !== TOWN_DEMAND_RULES.saveVersion) {
    errors.push(`Town demand version must be ${TOWN_DEMAND_RULES.saveVersion}.`);
  }
  if (!isRecord(raw.towns)) {
    errors.push('Town demand towns must be an object.');
    return errors;
  }
  const knownTownIds = towns ? new Set(towns.map((town) => town.id)) : null;
  for (const [key, value] of Object.entries(raw.towns)) {
    const where = `Town demand progress ${key}`;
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
    if (!isNonNegativeInt(value.ticksIntoDay) || value.ticksIntoDay >= TICKS_PER_DAY) {
      errors.push(
        `${where}: ticksIntoDay must be a whole number from 0 to ${TICKS_PER_DAY - 1}.`,
      );
    }
    validateCounts(value.stock, `${where}.stock`, errors);
    validateCounts(value.delivered, `${where}.delivered`, errors);
    validateCounts(value.consumed, `${where}.consumed`, errors);
    validateCounts(value.shortage, `${where}.shortage`, errors);
    if (!isRecord(value.deliveredByCargo)) {
      errors.push(`${where}: deliveredByCargo must be an object.`);
    } else {
      for (const [cargoId, amount] of Object.entries(value.deliveredByCargo)) {
        if (!CARGO_BY_ID.has(cargoId)) {
          errors.push(`${where}: unknown delivered cargo ${cargoId}.`);
        }
        if (!isNonNegativeInt(amount)) {
          errors.push(
            `${where}: deliveredByCargo.${cargoId} must be a whole number that is zero or more.`,
          );
        }
      }
    }
    for (const field of [
      'settledDays',
      'fullDays',
      'partialDays',
      'shortageDays',
      'lastDayDemand',
      'lastDayShortage',
    ] as const) {
      if (!isNonNegativeInt(value[field])) {
        errors.push(`${where}: ${field} must be a whole number that is zero or more.`);
      }
    }
    if (
      isNonNegativeInt(value.settledDays) &&
      isNonNegativeInt(value.fullDays) &&
      isNonNegativeInt(value.partialDays) &&
      isNonNegativeInt(value.shortageDays) &&
      value.fullDays + value.partialDays + value.shortageDays !== value.settledDays
    ) {
      errors.push(`${where}: fullDays, partialDays and shortageDays must add up to settledDays.`);
    }
    if (
      isNonNegativeInt(value.lastDayDemand) &&
      isNonNegativeInt(value.lastDayShortage) &&
      value.lastDayShortage > value.lastDayDemand
    ) {
      errors.push(`${where}: lastDayShortage cannot exceed lastDayDemand.`);
    }
    if (
      typeof value.lastSatisfaction !== 'number' ||
      !Number.isFinite(value.lastSatisfaction) ||
      value.lastSatisfaction < 0 ||
      value.lastSatisfaction > 1
    ) {
      errors.push(`${where}: lastSatisfaction must be a number from 0 to 1.`);
    }
    if (
      value.lastDayGoalMet !== undefined &&
      value.lastDayGoalMet !== null &&
      typeof value.lastDayGoalMet !== 'boolean'
    ) {
      errors.push(`${where}: lastDayGoalMet must be true, false or null.`);
    }
    for (const field of ['goalDeliveryBase', 'lastDayGoalDelivered', 'goalDaysMet'] as const) {
      if (value[field] !== undefined && !isNonNegativeInt(value[field])) {
        errors.push(`${where}: ${field} must be a whole number that is zero or more.`);
      }
    }
  }
  return errors;
}

/** Read the demand state on a game state, creating an empty one when missing or invalid. */
export function getTownDemand(state: GameState): TownDemandState {
  if (!isRecord(state)) throw new Error('Town demand needs a game state.');
  const holder = state as GameStateWithTownDemand;
  if (holder.townDemand !== undefined) {
    const errors = validateTownDemandState(holder.townDemand);
    if (errors.length === 0) return holder.townDemand;
  }
  const fresh = createTownDemandState();
  holder.townDemand = fresh;
  return fresh;
}

/** Demand progress for one town, created empty when missing. */
export function getTownDemandProgress(state: GameState, townId: number): TownDemandProgress {
  const town = requireTown(state, townId);
  const demand = getTownDemand(state);
  const key = String(town.id);
  let progress = demand.towns[key];
  if (!progress) {
    progress = createTownDemandProgress(town.id);
    demand.towns[key] = progress;
  } else if (progress.goalDeliveryBase === undefined && progress.settledDays > 0) {
    // Old saves without TWN-013 goal fields: start the goal-day baseline now so only
    // deliveries after this point count toward the current day's goal.
    const goal = getTownType(town.kind).growthGoal;
    if (goal) progress.goalDeliveryBase = progress.delivered[goal.category];
  }
  return progress;
}

/** Versioned plain JSON save of the town demand state. */
export function saveTownDemand(state: GameState): TownDemandSave {
  const demand = getTownDemand(state);
  const errors = validateTownDemandState(demand, state.towns);
  if (errors.length > 0) throw new Error(`Cannot save town demand: ${errors.join(' ')}`);
  return {
    version: TOWN_DEMAND_RULES.saveVersion,
    demand: clonePlain(demand),
  };
}

/** Load a versioned town demand save onto a game state. Throws on bad saves. */
export function loadTownDemand(state: GameState, raw: unknown): TownDemandState {
  if (!isRecord(raw)) throw new Error('Town demand save must be an object.');
  if (raw.version !== TOWN_DEMAND_RULES.saveVersion) {
    throw new Error(`Unsupported town demand save version: ${String(raw.version)}.`);
  }
  const errors = validateTownDemandState(raw.demand, state.towns);
  if (errors.length > 0) throw new Error(`Invalid town demand save: ${errors.join(' ')}`);
  const demand = clonePlain(raw.demand as TownDemandState);
  (state as GameStateWithTownDemand).townDemand = demand;
  return demand;
}

// --- Demand metrics ---

/** Daily demand rates for one town. Returns a copy. */
export function townDemandFor(state: GameState, townId: number): TownDemandRates {
  const town = requireTown(state, townId);
  return townDemandRatesFor(town.kind);
}

function sumCounts(counts: TownDemandCounts): number {
  let total = 0;
  for (const category of TOWN_DEMAND_CATEGORIES) total += counts[category];
  return total;
}

/** Delivery, consumption, stock and shortage totals for one town. Returns copies. */
export function townDemandTotals(state: GameState, townId: number): TownDemandTotals {
  const town = requireTown(state, townId);
  const progress = getTownDemandProgress(state, town.id);
  const consumed = cloneCounts(progress.consumed);
  const shortage = cloneCounts(progress.shortage);
  return {
    townId: town.id,
    dailyRates: townDemandRatesFor(town.kind),
    stock: cloneCounts(progress.stock),
    delivered: cloneCounts(progress.delivered),
    consumed,
    shortage,
    totalDelivered: sumCounts(progress.delivered),
    totalConsumed: sumCounts(consumed),
    totalShortage: sumCounts(shortage),
    settledDays: progress.settledDays,
    fullDays: progress.fullDays,
    partialDays: progress.partialDays,
    shortageDays: progress.shortageDays,
  };
}

/**
 * Cumulative share of town demand met so far, from 0 to 1. 1 before any day settles.
 */
export function townDemandSatisfaction(state: GameState, townId: number): number {
  const progress = getTownDemandProgress(state, townId);
  if (progress.settledDays === 0) return 1;
  const consumed = sumCounts(progress.consumed);
  const shortage = sumCounts(progress.shortage);
  const demand = consumed + shortage;
  return demand > 0 ? consumed / demand : 1;
}

/** Local demand rating, 0..100. 100 before any day settles. */
export function townDemandRating(state: GameState, townId: number): number {
  const progress = getTownDemandProgress(state, townId);
  if (progress.settledDays === 0) return 100;
  const lifetime = townDemandSatisfaction(state, townId);
  const score =
    TOWN_DEMAND_RULES.lifetimeRatingWeight * lifetime +
    TOWN_DEMAND_RULES.lastDayRatingWeight * progress.lastSatisfaction;
  return Math.max(0, Math.min(100, Math.round(score * 100)));
}

// --- Growth cargo goals (TWN-013) ---

function goalBaseline(progress: TownDemandProgress, category: TownDemandCategory): number {
  if (isNonNegativeInt(progress.goalDeliveryBase)) return progress.goalDeliveryBase;
  // Fresh progress has settled no day yet, so all deliveries so far belong to day 0.
  if (progress.settledDays === 0) return 0;
  // Old saves without goal fields start a fresh goal day after their next settlement.
  return progress.delivered[category];
}

/** Daily growth cargo goal for a town kind, or null when the kind has no goal. Returns a copy. */
export function townGrowthGoalFor(kind: string): TownGrowthGoal | null {
  const type = getTownType(kind);
  const goal = type.growthGoal;
  return goal ? { category: goal.category, amount: goal.amount } : null;
}

/** Goal progress for one town: target, units delivered today and the last-day result. */
export function townGrowthGoalProgress(state: GameState, townId: number): TownGrowthGoalProgress {
  const town = requireTown(state, townId);
  const progress = getTownDemandProgress(state, town.id);
  const goal = getTownType(town.kind).growthGoal;
  if (!goal) {
    return {
      townId: town.id,
      kind: town.kind,
      category: null,
      target: null,
      deliveredToday: 0,
      lastDayDelivered: 0,
      lastDayGoalMet: null,
      goalDaysMet: 0,
    };
  }
  const cumulative = progress.delivered[goal.category];
  const deliveredToday = Math.max(0, cumulative - goalBaseline(progress, goal.category));
  return {
    townId: town.id,
    kind: town.kind,
    category: goal.category,
    target: goal.amount,
    deliveredToday,
    lastDayDelivered: progress.lastDayGoalDelivered ?? 0,
    lastDayGoalMet: progress.settledDays > 0 ? progress.lastDayGoalMet === true : null,
    goalDaysMet: progress.goalDaysMet ?? 0,
  };
}

/**
 * True when the town met its growth cargo goal on the last settled day, false when it
 * missed the goal, or null for a town kind with no goal or before any day settles.
 */
export function townGrowthGoalMet(state: GameState, townId: number): boolean | null {
  const town = requireTown(state, townId);
  const goal = getTownType(town.kind).growthGoal;
  if (!goal) return null;
  const progress = getTownDemandProgress(state, town.id);
  if (progress.settledDays === 0) return null;
  return progress.lastDayGoalMet === true;
}

/**
 * Growth multiplier: 1 with no settled day. A town kind with a daily growth goal uses
 * 1.25 when the last settled day met the goal and 0.5 when it missed. Other kinds use
 * 0.5 + 0.75 * last-day demand satisfaction (0.5 at total shortage, 1.25 at full service).
 */
export function townGrowthFactor(state: GameState, townId: number): number {
  const town = requireTown(state, townId);
  const progress = getTownDemandProgress(state, town.id);
  if (progress.settledDays === 0) return 1;
  const goal = getTownType(town.kind).growthGoal;
  if (goal) {
    return progress.lastDayGoalMet === true
      ? TOWN_DEMAND_RULES.goalMetGrowthFactor
      : TOWN_DEMAND_RULES.goalUnmetGrowthFactor;
  }
  return TOWN_DEMAND_RULES.growthFactorMin + 0.75 * progress.lastSatisfaction;
}

/** Growth points TWN-001 growth spends per building, adjusted by demand. */
export function townGrowthPointsPerBuilding(state: GameState, townId: number): number {
  const factor = townGrowthFactor(state, townId);
  return Math.max(1, Math.round(TOWN_GROWTH_RULES.growthPointsPerBuilding / factor));
}

/**
 * Payment multiplier from the demand rating: 1 with no settled day, else 0.8 at rating 0
 * up to 1.2 at rating 100.
 */
export function townPaymentFactor(state: GameState, townId: number): number {
  const progress = getTownDemandProgress(state, townId);
  if (progress.settledDays === 0) return 1;
  const rating = townDemandRating(state, townId);
  return (
    TOWN_DEMAND_RULES.paymentFactorMin +
    (TOWN_DEMAND_RULES.paymentFactorMax - TOWN_DEMAND_RULES.paymentFactorMin) * (rating / 100)
  );
}

/** Snapshot for the UI and for rating. All counts are copies. */
export function townDemandView(state: GameState, townId: number): TownDemandView {
  const town = requireTown(state, townId);
  const progress = getTownDemandProgress(state, town.id);
  return {
    townId: town.id,
    kind: town.kind,
    dailyRates: townDemandRatesFor(town.kind),
    stock: cloneCounts(progress.stock),
    delivered: cloneCounts(progress.delivered),
    consumed: cloneCounts(progress.consumed),
    shortage: cloneCounts(progress.shortage),
    deliveredByCargo: { ...progress.deliveredByCargo },
    ticksIntoDay: progress.ticksIntoDay,
    settledDays: progress.settledDays,
    fullDays: progress.fullDays,
    partialDays: progress.partialDays,
    shortageDays: progress.shortageDays,
    lastDayDemand: progress.lastDayDemand,
    lastDayShortage: progress.lastDayShortage,
    lastSatisfaction: progress.lastSatisfaction,
    satisfaction: townDemandSatisfaction(state, town.id),
    rating: townDemandRating(state, town.id),
    growthFactor: townGrowthFactor(state, town.id),
    growthPointsPerBuilding: townGrowthPointsPerBuilding(state, town.id),
    paymentFactor: townPaymentFactor(state, town.id),
  };
}

// --- Deliveries and daily consumption ---

/**
 * Deliver whole units of a town-demand cargo. The cargo goes into town stock and also
 * forwards to TWN-001 growth with the demand-adjusted points-per-building threshold.
 */
export function deliverToTownDemand(
  state: GameState,
  townId: number,
  cargoId: string,
  amount: number,
): TownDemandDeliveryResult {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error('Delivery amount must be a whole number that is zero or more.');
  }
  const town = requireTown(state, townId);
  const cargo = getCargo(cargoId);
  if (cargo.townDemand === null) {
    throw new Error(`Cargo ${cargoId} is not accepted by towns.`);
  }
  const category = cargo.townDemand;
  if (!TOWN_DEMAND_TYPES.some((entry) => entry.category === category)) {
    throw new Error(`Unknown town demand category: ${category}`);
  }
  const progress = getTownDemandProgress(state, town.id);
  if (amount > 0) {
    progress.stock[category] += amount;
    progress.delivered[category] += amount;
    progress.deliveredByCargo[cargoId] = (progress.deliveredByCargo[cargoId] ?? 0) + amount;
  }
  const growthThreshold = townGrowthPointsPerBuilding(state, town.id);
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
    stockByCategory: cloneCounts(progress.stock),
    growthThreshold,
    growth,
  };
}

/**
 * Advance one town by whole ticks. Each completed day settles the daily demand rates
 * against stock, records consumption and shortage, and updates the last-day satisfaction.
 */
export function advanceTownDemand(
  state: GameState,
  townId: number,
  ticks: number,
): TownDemandAdvanceResult {
  if (!Number.isInteger(ticks) || ticks < 0) {
    throw new Error('Ticks must be a whole number that is zero or more.');
  }
  const town = requireTown(state, townId);
  if (town.kind !== 'village' && town.kind !== 'town' && town.kind !== 'city') {
    throw new Error(`Unknown town kind: ${town.kind}`);
  }
  const progress = getTownDemandProgress(state, town.id);
  const rates = townDemandRatesFor(town.kind);
  const days: TownDemandDay[] = [];
  const settleDay = (): void => {
    const demand = zeroCounts();
    const consumed = zeroCounts();
    const shortage = zeroCounts();
    let dayDemand = 0;
    let dayConsumed = 0;
    let dayShortage = 0;
    for (const category of TOWN_DEMAND_CATEGORIES) {
      const wanted = rates[category];
      demand[category] = wanted;
      dayDemand += wanted;
      const have = progress.stock[category];
      const eat = Math.min(have, wanted);
      progress.stock[category] = have - eat;
      progress.consumed[category] += eat;
      consumed[category] = eat;
      dayConsumed += eat;
      const miss = wanted - eat;
      if (miss > 0) progress.shortage[category] += miss;
      shortage[category] = miss;
      dayShortage += miss;
    }
    // TWN-013: count goal-cargo units delivered since the last settlement and reset the
    // day counter for the new day. This runs before settledDays increments so a fresh
    // town counts all its day-0 deliveries.
    const goal = getTownType(town.kind).growthGoal;
    if (goal) {
      const cumulative = progress.delivered[goal.category];
      const deliveredToday = Math.max(0, cumulative - goalBaseline(progress, goal.category));
      const goalMet = deliveredToday >= goal.amount;
      progress.goalDeliveryBase = cumulative;
      progress.lastDayGoalDelivered = deliveredToday;
      progress.lastDayGoalMet = goalMet;
      progress.goalDaysMet = (progress.goalDaysMet ?? 0) + (goalMet ? 1 : 0);
    }
    progress.settledDays += 1;
    progress.lastDayDemand = dayDemand;
    progress.lastDayShortage = dayShortage;
    const satisfaction = dayDemand > 0 ? dayConsumed / dayDemand : 1;
    progress.lastSatisfaction = satisfaction;
    if (dayShortage === 0) progress.fullDays += 1;
    else if (dayConsumed === 0) progress.shortageDays += 1;
    else progress.partialDays += 1;
    days.push({
      day: progress.settledDays,
      demand,
      consumed,
      shortage,
      satisfaction,
    });
  };

  let remaining = ticks;
  while (remaining > 0) {
    const toDayEnd = TICKS_PER_DAY - progress.ticksIntoDay;
    if (remaining < toDayEnd) {
      progress.ticksIntoDay += remaining;
      remaining = 0;
    } else {
      remaining -= toDayEnd;
      progress.ticksIntoDay = 0;
      settleDay();
    }
  }
  const goal = getTownType(town.kind).growthGoal;
  const goalMet: boolean | null =
    goal && progress.settledDays > 0 ? progress.lastDayGoalMet === true : null;
  return {
    townId: town.id,
    ticks,
    days,
    settledDays: progress.settledDays,
    lastSatisfaction: progress.lastSatisfaction,
    rating: townDemandRating(state, town.id),
    growthFactor: townGrowthFactor(state, town.id),
    paymentFactor: townPaymentFactor(state, town.id),
    goalMet,
  };
}

/** Advance one town by whole game days (days * TICKS_PER_DAY ticks). */
export function advanceTownDemandDays(
  state: GameState,
  townId: number,
  days: number,
): TownDemandAdvanceResult {
  if (!Number.isInteger(days) || days < 0) {
    throw new Error('Days must be a whole number that is zero or more.');
  }
  return advanceTownDemand(state, townId, days * TICKS_PER_DAY);
}

/** Advance every town on the game state by the same number of ticks. */
export function advanceAllTownDemand(
  state: GameState,
  ticks: number,
): TownDemandAdvanceResult[] {
  if (!isRecord(state) || !Array.isArray(state.towns)) {
    throw new Error('Town demand needs a game state with towns.');
  }
  if (!Number.isInteger(ticks) || ticks < 0) {
    throw new Error('Ticks must be a whole number that is zero or more.');
  }
  return state.towns.map((town) => advanceTownDemand(state, town.id, ticks));
}

/** Apply the town payment factor to a whole dollar base payment. */
export function townDemandPayment(
  state: GameState,
  townId: number,
  basePayment: number,
): TownDemandPayment {
  if (typeof basePayment !== 'number' || !Number.isFinite(basePayment) || basePayment < 0) {
    throw new Error('Base payment must be a finite number that is zero or more.');
  }
  const factor = townPaymentFactor(state, townId);
  const rating = townDemandRating(state, townId);
  const payment = Math.max(0, Math.round(basePayment * factor));
  return { basePayment, factor, rating, payment };
}

/**
 * Full CRG-010 delivery payment with the town demand adjustment. The payment field is the
 * adjusted whole dollar amount; basePayment and demandFactor show the breakdown.
 */
export function calculateTownDeliveryPayment(
  state: GameState,
  townId: number,
  input: PaymentInput,
): TownPaymentResult {
  const town = requireTown(state, townId);
  const base = calculatePayment(input);
  const factor = townPaymentFactor(state, town.id);
  return {
    ...base,
    payment: Math.max(0, Math.round(base.payment * factor)),
    townId: town.id,
    basePayment: base.payment,
    demandFactor: factor,
  };
}

// --- Live tick wiring (TWN-009) ---

/** Live delivery into a town: the TWN-003 delivery result plus the current town factors. */
export interface LiveTownDelivery extends TownDemandDeliveryResult {
  /** Town demand rating 0..100 after this delivery. */
  rating: number;
  /** Town payment factor after this delivery from the existing TWN-003 rules. */
  paymentFactor: number;
}

/** Live delivery through a town-linked stop, with the stop and town identifiers. */
export interface LiveTownStopDelivery {
  stopId: number;
  townId: number;
  cargoId: string;
  category: TownDemandCategory;
  amount: number;
  demand: LiveTownDelivery;
  rating: number;
  paymentFactor: number;
}

/** CRG-010 payment for a town-linked stop with the town demand adjustment applied. */
export interface LiveTownStopPayment extends TownPaymentResult {
  stopId: number;
}

/**
 * Advance town demand by one live tick for every town. tick.ts calls this once per live
 * tick, so each town follows the live day clock and settles its day once on the live day
 * rollover. A town with no saved demand progress starts in step with the live clock:
 * state.tickInDay ticks of the current day have already passed before this tick.
 */
export function advanceLiveTownDemand(state: GameState): TownDemandAdvanceResult[] {
  if (!isRecord(state) || !Array.isArray(state.towns)) {
    throw new Error('Town demand needs a game state with towns.');
  }
  if (state.towns.length === 0) return [];
  const demand = getTownDemand(state);
  const tickInDay =
    typeof state.tickInDay === 'number' && Number.isInteger(state.tickInDay) && state.tickInDay >= 0
      ? state.tickInDay % TICKS_PER_DAY
      : 0;
  const results: TownDemandAdvanceResult[] = [];
  for (const town of state.towns) {
    const key = String(town.id);
    if (!demand.towns[key]) {
      const progress = createTownDemandProgress(town.id);
      progress.ticksIntoDay = tickInDay;
      demand.towns[key] = progress;
    }
    results.push(advanceTownDemand(state, town.id, 1));
  }
  return results;
}

/**
 * Record a live delivery of cargo into a town's demand stock. Stock, growth, rating and the
 * payment factor use the existing TWN-003 town rules.
 */
export function recordLiveTownDelivery(
  state: GameState,
  townId: number,
  cargoId: string,
  amount: number,
): LiveTownDelivery {
  const delivery = deliverToTownDemand(state, townId, cargoId, amount);
  return {
    ...delivery,
    rating: townDemandRating(state, delivery.townId),
    paymentFactor: townPaymentFactor(state, delivery.townId),
  };
}

function requireLiveTownStop(state: GameState, stopId: number): number {
  if (!Number.isInteger(stopId) || stopId < 1) {
    throw new Error('Town stop id must be a positive integer.');
  }
  const link = townStopLinks(state).find((entry) => entry.stopId === stopId);
  if (!link) throw new Error(`Unknown town stop: ${String(stopId)}.`);
  const coverage = townStopCoverage(state, stopId);
  if (!coverage.roadConnected) throw new Error('Town stop is not connected to a road.');
  if (!coverage.servesTown) throw new Error('Town stop does not cover its town.');
  return link.townId;
}

/**
 * Record a live delivery of cargo to a stop linked to a town. The stop must be road connected
 * and cover its town, as in the TWN-006 town stop rules. Stock, growth, rating and the
 * payment factor use the existing TWN-003 town rules.
 */
export function recordLiveTownStopDelivery(
  state: GameState,
  stopId: number,
  cargoId: string,
  amount: number,
): LiveTownStopDelivery {
  const townId = requireLiveTownStop(state, stopId);
  const demand = recordLiveTownDelivery(state, townId, cargoId, amount);
  return {
    stopId,
    townId,
    cargoId,
    category: demand.category,
    amount: demand.amount,
    demand,
    rating: demand.rating,
    paymentFactor: demand.paymentFactor,
  };
}

/**
 * Full CRG-010 payment for a delivery to a town-linked stop, adjusted by the town payment
 * factor from the existing TWN-003 town rules.
 */
export function calculateLiveTownStopPayment(
  state: GameState,
  stopId: number,
  input: PaymentInput,
): LiveTownStopPayment {
  const townId = requireLiveTownStop(state, stopId);
  return { ...calculateTownDeliveryPayment(state, townId, input), stopId };
}
