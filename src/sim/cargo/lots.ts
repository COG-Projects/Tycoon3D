// Aged cargo lots and decay. Plain TypeScript, no Three.js. All state is plain JSON data.
//
// A lot holds whole units of one cargo, its age in ticks, its source and its holder.
// Age is measured in simulation ticks: 20 ticks per game day.
//
// Value follows the cargo age profile:
// - full value through freshDays;
// - after freshDays, value drops by decayPerDay of full value per game day;
// - value reaches zero on spoilDays, and the lot is removed at that age.
//
// Waiting cargo can pile up. Lots merge only when cargo, source, holder, owner and ageTicks
// all match, so age and source stay exact. A merged pile keeps the smallest lot id and the
// summed amount. Every returned list is sorted by lot id and does not depend on input
// order, so save, load and merge are deterministic. Spoiled lots are removed everywhere.

import type { CargoAgeProfile } from '../../data/cargo/catalog';
import type { CargoLot } from '../fleet/types';
import { SIM_CARGO_BY_ID, getSimCargo } from './types';
import { TICKS_PER_DAY } from './recipes';

/** Save shape version for a saved lot store. Not the game save version. */
export const LOTS_SAVE_VERSION = 1;

export interface SavedLots {
  version: typeof LOTS_SAVE_VERSION;
  lots: CargoLot[];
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

function byLotId(a: CargoLot, b: CargoLot): number {
  return a.id - b.id;
}

function assertTicks(ticks: number): void {
  if (!isNonNegInt(ticks)) {
    throw new Error('Cargo ticks must be a whole number that is zero or more.');
  }
}

function readLotFields(raw: unknown, label: string): CargoLot {
  if (!isRecord(raw)) throw new Error(`${label} must be an object.`);
  if (!isPositiveInt(raw.id)) {
    throw new Error(`${label} id must be a whole number that is at least 1.`);
  }
  if (typeof raw.cargoId !== 'string' || !SIM_CARGO_BY_ID.has(raw.cargoId)) {
    throw new Error(`${label} has unknown cargo: ${String(raw.cargoId)}.`);
  }
  if (!isPositiveInt(raw.amount)) {
    throw new Error(`${label} amount must be a whole number that is at least 1.`);
  }
  if (!isNonNegInt(raw.ageTicks)) {
    throw new Error(`${label} ageTicks must be a whole number that is zero or more.`);
  }
  if (raw.sourceId !== null && !isPositiveInt(raw.sourceId)) {
    throw new Error(`${label} sourceId must be null or a whole number that is at least 1.`);
  }
  if (raw.stopId !== null && !isPositiveInt(raw.stopId)) {
    throw new Error(`${label} stopId must be null or a whole number that is at least 1.`);
  }
  if (raw.ownerCompanyId !== null && !isPositiveInt(raw.ownerCompanyId)) {
    throw new Error(`${label} ownerCompanyId must be null or a whole number that is at least 1.`);
  }
  return {
    id: raw.id,
    cargoId: raw.cargoId,
    amount: raw.amount,
    ageTicks: raw.ageTicks,
    sourceId: raw.sourceId,
    stopId: raw.stopId,
    ownerCompanyId: raw.ownerCompanyId,
  };
}

/** Check a lot and return a clean copy with only the CargoLot fields. */
function assertValidLot(lot: unknown, label = 'Cargo lot'): CargoLot {
  return readLotFields(lot, label);
}

/** Age in game days for a whole number of ticks (20 ticks per day). */
export function ageDays(ageTicks: number): number {
  assertTicks(ageTicks);
  return ageTicks / TICKS_PER_DAY;
}

/** Ticks a cargo keeps its full value. */
export function freshTicksFor(cargoId: string): number {
  return getSimCargo(cargoId).age.freshDays * TICKS_PER_DAY;
}

/** Ticks until a cargo spoils and its lots are removed. */
export function spoilTicksFor(cargoId: string): number {
  return getSimCargo(cargoId).age.spoilDays * TICKS_PER_DAY;
}

/** Value factor 0..1 for an age profile at an age in game days. */
export function valueFactorAtDays(profile: CargoAgeProfile, ageInDays: number): number {
  if (!isRecord(profile)) throw new Error('Cargo age profile is missing.');
  if (typeof ageInDays !== 'number' || !Number.isFinite(ageInDays) || ageInDays < 0) {
    throw new Error('Cargo age in days must be zero or more.');
  }
  if (ageInDays >= profile.spoilDays) return 0;
  if (ageInDays <= profile.freshDays) return 1;
  const factor = 1 - profile.decayPerDay * (ageInDays - profile.freshDays);
  return factor > 0 ? factor : 0;
}

/** Value factor 0..1 for a cargo at an age in ticks. Spoiled cargo has factor 0. */
export function cargoValueFactor(cargoId: string, ageTicks: number): number {
  const profile = getSimCargo(cargoId).age;
  assertTicks(ageTicks);
  if (ageTicks >= profile.spoilDays * TICKS_PER_DAY) return 0;
  return valueFactorAtDays(profile, ageTicks / TICKS_PER_DAY);
}

/** Value factor 0..1 for one lot. */
export function lotValueFactor(lot: Pick<CargoLot, 'cargoId' | 'ageTicks'>): number {
  return cargoValueFactor(lot.cargoId, lot.ageTicks);
}

/** Full value of one unit at this age: pay rate per unit per tile times the value factor. */
export function lotUnitValue(lot: Pick<CargoLot, 'cargoId' | 'ageTicks'>): number {
  const cargo = getSimCargo(lot.cargoId);
  return cargo.payRatePerUnitPerTile * cargoValueFactor(cargo.id, lot.ageTicks);
}

/** True when a lot has reached its spoil day and must be removed. */
export function isLotSpoiled(lot: Pick<CargoLot, 'cargoId' | 'ageTicks'>): boolean {
  const spoilTicks = spoilTicksFor(lot.cargoId);
  assertTicks(lot.ageTicks);
  return lot.ageTicks >= spoilTicks;
}

/** Whole ticks until a lot spoils; 0 when it is already spoiled. */
export function ticksUntilSpoiled(lot: Pick<CargoLot, 'cargoId' | 'ageTicks'>): number {
  const spoilTicks = spoilTicksFor(lot.cargoId);
  assertTicks(lot.ageTicks);
  const left = spoilTicks - lot.ageTicks;
  return left > 0 ? left : 0;
}

/**
 * Age one lot by a whole number of ticks.
 * Returns a new lot, or null when the lot reaches its spoil day and must be removed.
 * Id, cargo, amount, source, stop and owner do not change.
 */
export function ageLot(lot: CargoLot, ticks: number): CargoLot | null {
  const clean = assertValidLot(lot);
  assertTicks(ticks);
  const aged: CargoLot = { ...clean, ageTicks: clean.ageTicks + ticks };
  return isLotSpoiled(aged) ? null : aged;
}

/**
 * Age every lot by a whole number of ticks. Spoiled lots are removed.
 * Returns a new list sorted by lot id; input order and input lots do not change.
 */
export function ageLots(lots: readonly CargoLot[], ticks: number): CargoLot[] {
  if (!Array.isArray(lots)) throw new Error('Cargo lots must be a list.');
  assertTicks(ticks);
  const aged: CargoLot[] = [];
  for (const lot of lots) {
    const next = ageLot(lot, ticks);
    if (next !== null) aged.push(next);
  }
  return aged.sort(byLotId);
}

function lotMergeKey(lot: CargoLot): string {
  return JSON.stringify([lot.cargoId, lot.sourceId, lot.stopId, lot.ownerCompanyId, lot.ageTicks]);
}

/**
 * Merge lots that share cargo, source, holder, owner and ageTicks into one pile.
 * The pile keeps the smallest lot id and the summed amount. Spoiled lots are removed.
 * The result is sorted by lot id and is the same for any input order.
 */
export function mergeLots(lots: readonly CargoLot[]): CargoLot[] {
  if (!Array.isArray(lots)) throw new Error('Cargo lots must be a list.');
  const cleaned = lots.map((lot) => assertValidLot(lot));
  const seenIds = new Set<number>();
  for (const lot of cleaned) {
    if (seenIds.has(lot.id)) throw new Error(`Cargo lot id ${lot.id} is repeated.`);
    seenIds.add(lot.id);
  }
  cleaned.sort(byLotId);
  const piles = new Map<string, CargoLot>();
  for (const lot of cleaned) {
    if (isLotSpoiled(lot)) continue;
    const key = lotMergeKey(lot);
    const pile = piles.get(key);
    if (pile) pile.amount += lot.amount;
    else piles.set(key, lot);
  }
  return [...piles.values()].sort(byLotId);
}

/**
 * Add one lot to a store and merge deterministically.
 * The new lot joins a pile with the same merger key; spoiled lots are removed.
 */
export function addLot(lots: readonly CargoLot[], lot: CargoLot): CargoLot[] {
  if (!Array.isArray(lots)) throw new Error('Cargo lots must be a list.');
  return mergeLots([...lots, lot]);
}

/**
 * Plain JSON snapshot of a lot store.
 * Lots are checked, spoiled lots are removed, matching piles are merged and the list is
 * sorted by lot id. The snapshot holds fresh objects and does not share state with the input.
 */
export function saveLots(lots: readonly CargoLot[]): SavedLots {
  return { version: LOTS_SAVE_VERSION, lots: mergeLots(lots) };
}

/**
 * Load a saved lot snapshot.
 * Checks every field and the version, drops spoiled lots, merges matching piles and sorts
 * by lot id. Throws a clear error for bad save data. The input data is not changed.
 */
export function loadLots(saved: unknown): CargoLot[] {
  if (!isRecord(saved)) throw new Error('Saved cargo lots must be an object.');
  if (saved.version !== LOTS_SAVE_VERSION) {
    throw new Error(`Unsupported cargo lot save version: ${String(saved.version)}.`);
  }
  if (!Array.isArray(saved.lots)) throw new Error('Saved cargo lots must hold a lots list.');
  const seenIds = new Map<number, number>();
  const lots: CargoLot[] = [];
  saved.lots.forEach((raw, index) => {
    const lot = readLotFields(raw, `Cargo lot ${index}`);
    const firstIndex = seenIds.get(lot.id);
    if (firstIndex !== undefined) {
      throw new Error(`Cargo lot ${index} repeats id ${lot.id} from cargo lot ${firstIndex}.`);
    }
    seenIds.set(lot.id, index);
    lots.push(lot);
  });
  return mergeLots(lots);
}
