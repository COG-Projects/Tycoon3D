// Station rating and service quality. Plain TypeScript, no Three.js. All state is plain JSON data.
//
// A station rating is a whole number 0..100 built from three parts:
// - Service frequency (weight 0.45): vehicle visits in the last 20 game days (400 ticks).
//   8 visits in the window give a full score.
// - Reliability (weight 0.30): mean effective reliability (0..1) of those visits. No visits
//   give 0.
// - Waiting cargo age (weight 0.25): amount-weighted mean CRG-008 value factor of the cargo
//   waiting at the stop. Fresh cargo gives 1; old cargo gives less; no waiting cargo gives 1.
//
// The rating drives supply: supplyMultiplier is 0.5 at rating 0, 1 at rating 50 and 1.5 at
// rating 100. Every stop id can be rated, whatever its kind. A hub is rated from the visits of
// all its member stops and its shared company-owned store lots (CRG-007), so hub transfer
// stops count for station rating. The result holds plain data for the UI: rating, label,
// part scores, visit and waiting counts and the supply multiplier.

import type { StopHub } from './catchment';
import type { CargoLot, StopId } from '../fleet/types';
import { lotValueFactor } from './lots';
import { TICKS_PER_DAY } from './recipes';

export const RATING_RULES = {
  /** Lowest and highest whole rating. */
  minRating: 0,
  maxRating: 100,
  /** Service history window in game days. */
  windowDays: 20,
  /** Visits in the window that give a full frequency score. */
  targetVisits: 8,
  frequencyWeight: 0.45,
  reliabilityWeight: 0.3,
  cargoAgeWeight: 0.25,
  minSupplyMultiplier: 0.5,
  maxSupplyMultiplier: 1.5,
} as const;

/** Length of the service history window in ticks (20 game days). */
export const RATING_WINDOW_TICKS = RATING_RULES.windowDays * TICKS_PER_DAY;

export type RatingLabel = 'poor' | 'fair' | 'good' | 'excellent';

/** Player-facing text for each rating label, for the UI. */
export const RATING_LABELS: Readonly<Record<RatingLabel, string>> = {
  poor: 'Poor',
  fair: 'Fair',
  good: 'Good',
  excellent: 'Excellent',
};

/** One vehicle visit at a stop. */
export interface StationVisit {
  /** Tick when the vehicle stopped at the stop. */
  tick: number;
  /** Effective reliability 0..1 of the visiting vehicle or train consist. */
  reliability: number;
}

/** Service history for one stop, whatever its kind. */
export interface StationRatingState {
  stopId: StopId;
  /** Visits, oldest first. Tick values never decrease. */
  visits: StationVisit[];
}

/** Plain rating data for one stop or one hub, ready for the UI. */
export interface StationRating {
  tick: number;
  /** Whole rating 0..100. */
  rating: number;
  label: RatingLabel;
  /** 0..1 share of the target visit count reached in the window. */
  frequencyScore: number;
  /** 0..1 mean effective reliability of visits in the window; 0 with no visits. */
  reliabilityScore: number;
  /** 0..1 amount-weighted value factor of waiting cargo; 1 when no cargo waits. */
  cargoAgeScore: number;
  /** Whole visits in the window. */
  visitsInWindow: number;
  /** Whole cargo units waiting. */
  waitingAmount: number;
  /** Supply rate multiplier from the rating (0.5..1.5). */
  supplyMultiplier: number;
}

interface WaitingSummary {
  amount: number;
  score: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function assertTick(tick: unknown): asserts tick is number {
  if (!isNonNegInt(tick)) {
    throw new Error('Tick must be a whole number that is zero or more.');
  }
}

function assertReliability(reliability: unknown): asserts reliability is number {
  if (typeof reliability !== 'number' || !Number.isFinite(reliability) || reliability < 0 || reliability > 1) {
    throw new Error('Visit reliability must be a number from 0 to 1.');
  }
}

function assertStopId(stopId: unknown): asserts stopId is number {
  if (!isPositiveInt(stopId)) {
    throw new Error('Stop id must be a whole number that is at least 1.');
  }
}

function assertVisitsList(visits: unknown): asserts visits is StationVisit[] {
  if (!Array.isArray(visits)) throw new Error('Station rating state visits must be a list.');
}

/** Empty service history for one stop of any kind. */
export function createStationRatingState(stopId: StopId): StationRatingState {
  assertStopId(stopId);
  return { stopId, visits: [] };
}

/**
 * Record one vehicle visit at a stop. Reliability is the effective reliability of the
 * serving vehicle (0..1). Visits must be recorded in tick order; visits outside the rating
 * window are dropped from the state. Returns a copy of the stored visit.
 */
export function recordStationVisit(
  state: StationRatingState,
  tick: number,
  reliability: number,
): StationVisit {
  if (!isRecord(state)) throw new Error('Station rating state is missing.');
  assertStopId(state.stopId);
  assertVisitsList(state.visits);
  assertTick(tick);
  assertReliability(reliability);
  const last = state.visits[state.visits.length - 1];
  if (last !== undefined) {
    if (!isRecord(last) || !isNonNegInt(last.tick)) {
      throw new Error('Station visit tick must be a whole number that is zero or more.');
    }
    if (tick < last.tick) {
      throw new Error(
        `Station visit tick ${tick} is before the last visit at tick ${last.tick}.`,
      );
    }
  }
  const visit: StationVisit = { tick, reliability };
  state.visits.push(visit);
  const windowStart = tick - RATING_WINDOW_TICKS;
  while (state.visits.length > 0 && state.visits[0].tick <= windowStart) {
    state.visits.shift();
  }
  return { tick, reliability };
}

/** UI label for a rating: 80+ excellent, 60+ good, 40+ fair, below 40 poor. */
export function ratingLabel(rating: number): RatingLabel {
  if (typeof rating !== 'number' || !Number.isFinite(rating)) {
    throw new Error('Rating must be a finite number.');
  }
  const value = Math.min(RATING_RULES.maxRating, Math.max(RATING_RULES.minRating, rating));
  if (value >= 80) return 'excellent';
  if (value >= 60) return 'good';
  if (value >= 40) return 'fair';
  return 'poor';
}

/**
 * Supply rate multiplier for a rating: 0.5 at rating 0, 1 at rating 50 and 1.5 at rating 100,
 * in a straight line. Ratings outside 0..100 are clamped.
 */
export function supplyMultiplier(rating: number): number {
  if (typeof rating !== 'number' || !Number.isFinite(rating)) {
    throw new Error('Rating must be a finite number.');
  }
  const clamped = Math.min(RATING_RULES.maxRating, Math.max(RATING_RULES.minRating, rating));
  const share = clamped / RATING_RULES.maxRating;
  const multiplier =
    RATING_RULES.minSupplyMultiplier +
    (RATING_RULES.maxSupplyMultiplier - RATING_RULES.minSupplyMultiplier) * share;
  return Math.round(multiplier * 10000) / 10000;
}

function summarizeWaitingLots(lots: readonly CargoLot[]): WaitingSummary {
  if (!Array.isArray(lots)) throw new Error('Waiting cargo lots must be a list.');
  if (lots.length === 0) return { amount: 0, score: 1 };
  const sorted = [...lots].sort((a, b) => a.id - b.id);
  const seenIds = new Set<number>();
  let total = 0;
  let weighted = 0;
  for (const entry of sorted) {
    if (!isRecord(entry)) throw new Error('Waiting cargo lot must be an object.');
    const lot = entry as unknown as CargoLot;
    if (!isPositiveInt(lot.id)) {
      throw new Error('Waiting cargo lot id must be a whole number that is at least 1.');
    }
    if (seenIds.has(lot.id)) throw new Error(`Cargo lot id ${lot.id} is repeated.`);
    seenIds.add(lot.id);
    if (!isPositiveInt(lot.amount)) {
      throw new Error(
        `Waiting cargo lot ${lot.id} amount must be a whole number that is at least 1.`,
      );
    }
    const factor = lotValueFactor({ cargoId: lot.cargoId, ageTicks: lot.ageTicks });
    total += lot.amount;
    weighted += lot.amount * factor;
  }
  return { amount: total, score: weighted / total };
}

/** Amount-weighted mean CRG-008 value factor of waiting cargo; 1 when no cargo waits. */
export function waitingCargoAgeScore(lots: readonly CargoLot[]): number {
  return summarizeWaitingLots(lots).score;
}

/**
 * Rate one stop at a tick from its service history and the cargo waiting at it.
 * Waiting lots are used as given; pass only the lots held at this stop.
 */
export function stationRating(
  state: StationRatingState,
  tick: number,
  waitingLots: readonly CargoLot[] = [],
): StationRating {
  if (!isRecord(state)) throw new Error('Station rating state is missing.');
  assertStopId(state.stopId);
  assertVisitsList(state.visits);
  assertTick(tick);
  const windowStart = tick - RATING_WINDOW_TICKS;
  let visitsInWindow = 0;
  let reliabilityTotal = 0;
  for (const visit of state.visits) {
    if (!isRecord(visit)) throw new Error('Station visit must be an object.');
    if (!isNonNegInt(visit.tick)) {
      throw new Error('Station visit tick must be a whole number that is zero or more.');
    }
    assertReliability(visit.reliability);
    if (visit.tick > tick) {
      throw new Error(
        `Station visit tick ${visit.tick} is after the rating tick ${tick}.`,
      );
    }
    if (visit.tick > windowStart) {
      visitsInWindow++;
      reliabilityTotal += visit.reliability;
    }
  }
  const waiting = summarizeWaitingLots(waitingLots);
  const frequencyScore = Math.min(1, visitsInWindow / RATING_RULES.targetVisits);
  const reliabilityScore = visitsInWindow === 0 ? 0 : reliabilityTotal / visitsInWindow;
  const cargoAgeScore = waiting.score;
  const raw =
    100 *
    (RATING_RULES.frequencyWeight * frequencyScore +
      RATING_RULES.reliabilityWeight * reliabilityScore +
      RATING_RULES.cargoAgeWeight * cargoAgeScore);
  const rating = Math.min(
    RATING_RULES.maxRating,
    Math.max(RATING_RULES.minRating, Math.round(raw)),
  );
  return {
    tick,
    rating,
    label: ratingLabel(rating),
    frequencyScore,
    reliabilityScore,
    cargoAgeScore,
    visitsInWindow,
    waitingAmount: waiting.amount,
    supplyMultiplier: supplyMultiplier(rating),
  };
}

/**
 * Rate a hub from the visits of all its member stops and its shared cargo store.
 * By default the waiting cargo is the hub store lots (CRG-007 company-owned lots); pass
 * waitingLots to include other cargo at the hub stops.
 */
export function hubRating(
  hub: Pick<StopHub, 'stopIds' | 'storeLots'>,
  states: readonly StationRatingState[],
  tick: number,
  waitingLots?: readonly CargoLot[],
): StationRating {
  if (!isRecord(hub)) throw new Error('Hub is missing.');
  if (!Array.isArray(hub.stopIds) || hub.stopIds.length < 2) {
    throw new Error('Hub rating needs at least two stop ids.');
  }
  const memberIds = new Set<number>();
  for (const stopId of hub.stopIds) {
    assertStopId(stopId);
    if (memberIds.has(stopId)) throw new Error('Hub stop ids must be unique.');
    memberIds.add(stopId);
  }
  if (!Array.isArray(hub.storeLots)) throw new Error('Hub store lots must be a list.');
  if (!Array.isArray(states)) throw new Error('Station rating states must be a list.');
  assertTick(tick);
  const combined: StationRatingState = { stopId: hub.stopIds[0], visits: [] };
  for (const state of states) {
    if (!isRecord(state) || !isPositiveInt(state.stopId) || !Array.isArray(state.visits)) {
      throw new Error('Station rating state needs a positive stop id and a visits list.');
    }
    if (!memberIds.has(state.stopId)) continue;
    for (const visit of state.visits) {
      if (!isRecord(visit) || !isNonNegInt(visit.tick)) {
        throw new Error('Station visit tick must be a whole number that is zero or more.');
      }
      assertReliability(visit.reliability);
      combined.visits.push({ tick: visit.tick, reliability: visit.reliability });
    }
  }
  const lots = waitingLots ?? hub.storeLots;
  return stationRating(combined, tick, lots);
}
