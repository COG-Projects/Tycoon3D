import {
  CARGO_CLASSES,
  HILL_RATINGS,
  TRAIN_CLASSES,
  UNLOCK_MILESTONE_STATS,
  VEHICLE_ERAS,
  WAGON_CLASSES,
} from './types';
import type {
  CargoClass,
  TrainLocoVehicleType,
  TrainWagonVehicleType,
} from './types';

// Rail vehicle type schema and validation for train locomotives and wagons.
// Plain TypeScript data, no Three.js imports.
// FLT-015 design: a train consist has one locomotive plus 0..10 wagons.
// The locomotive carries no cargo and has maxSpeed, hill, pullFree and maxWagons.
// Wagons carry cargo classes and have capacity and a speedLimit.
// The full rail roster with 16 locomotives and 6 wagon types comes with VEH-016.

export type RailLocoType = TrainLocoVehicleType;
export type RailWagonType = TrainWagonVehicleType;
export type RailVehicleType = RailLocoType | RailWagonType;

export const RAIL_ROLES = ['loco', 'wagon'] as const;
export type RailRole = (typeof RAIL_ROLES)[number];

// Hard consist limits from the FLT-015 design. A locomotive maxWagons value cannot pass this cap.
export const RAIL_CONSIST_LIMITS = {
  locosPerTrain: 1,
  minWagons: 0,
  maxWagons: 10,
} as const;

export interface RailTypeCheckResult {
  ok: boolean;
  errors: string[];
}

// --- Type guards ---

export function isRailLocoType(value: unknown): value is RailLocoType {
  return isRecord(value) && value.transport === 'train' && value.role === 'loco';
}

export function isRailWagonType(value: unknown): value is RailWagonType {
  return isRecord(value) && value.transport === 'train' && value.role === 'wagon';
}

export function isRailVehicleType(value: unknown): value is RailVehicleType {
  return isRailLocoType(value) || isRailWagonType(value);
}

// --- Rail selectors ---

// Cargo classes a rail unit can carry. Locomotives carry nothing; wagons carry their own list.
// Returns a fresh list so callers cannot change the type data.
export function getRailCargoClasses(type: RailVehicleType): CargoClass[] {
  return type.role === 'wagon' ? [...type.cargoClasses] : [];
}

// Wagons one locomotive can pull: its maxWagons, capped by the rail consist limit of 10.
export function getRailMaxWagons(loco: RailLocoType): number {
  return Math.min(loco.maxWagons, RAIL_CONSIST_LIMITS.maxWagons);
}

// --- Rail type validation ---

// Check unknown data as a rail vehicle type. Covers transport, role, class, era, cargo classes,
// stats, colors and the unlock rule. Returns every error found.
export function validateRailType(value: unknown): RailTypeCheckResult {
  const errors: string[] = [];
  if (!isRecord(value)) return { ok: false, errors: ['Rail vehicle type must be an object.'] };

  const id = value.id;
  const label = typeof id === 'string' && id.trim().length > 0 ? id : 'Rail vehicle type';
  if (!isNonEmptyString(id)) errors.push('Rail vehicle type needs an id.');
  if (!isNonEmptyString(value.name)) errors.push(`${label}: name must be a non-empty string.`);
  if (!isNonEmptyString(value.description)) errors.push(`${label}: description must be a non-empty string.`);
  if (value.transport !== 'train') errors.push(`${label}: transport must be train.`);
  if (value.role !== 'loco' && value.role !== 'wagon') {
    errors.push(`${label}: role must be loco or wagon.`);
  }
  if (!includes(VEHICLE_ERAS, value.era)) errors.push(`${label}: era must be 1, 2, 3 or 4.`);

  const introYear = value.introYear;
  const introYearValid = isPositiveInt(introYear);
  if (!introYearValid) errors.push(`${label}: introYear must be a positive integer.`);
  if (!isPositiveInt(value.purchaseCost)) errors.push(`${label}: purchaseCost must be a positive integer.`);
  if (!isFiniteNumber(value.runningCostPerDay) || value.runningCostPerDay <= 0) {
    errors.push(`${label}: runningCostPerDay must be greater than 0.`);
  }
  const reliability = value.reliability;
  if (!isFiniteNumber(reliability) || reliability <= 0 || reliability > 1) {
    errors.push(`${label}: reliability must be in (0, 1].`);
  }
  if (!isColor(value.primaryColor)) errors.push(`${label}: primaryColor must be a 24-bit RGB integer.`);
  if (!isColor(value.secondaryColor)) errors.push(`${label}: secondaryColor must be a 24-bit RGB integer.`);

  errors.push(...validateUnlockRule(value.unlock, label, introYearValid ? introYear : null));

  if (value.role === 'loco') {
    if (!includes(TRAIN_CLASSES, value.vehicleClass)) {
      errors.push(`${label}: locomotive class must be shunter, freight, heavy or express.`);
    }
    if (!isFiniteNumber(value.maxSpeed) || value.maxSpeed <= 0) {
      errors.push(`${label}: maxSpeed must be greater than 0.`);
    }
    if (!includes(HILL_RATINGS, value.hill)) errors.push(`${label}: hill must be 1 to 5.`);
    const pullFree = value.pullFree;
    const pullFreeValid = isNonNegativeInt(pullFree);
    if (!pullFreeValid) errors.push(`${label}: pullFree must be a non-negative integer.`);
    const maxWagons = value.maxWagons;
    const maxWagonsValid = isPositiveInt(maxWagons);
    if (!maxWagonsValid) {
      errors.push(`${label}: maxWagons must be a positive integer.`);
    } else if (maxWagons > RAIL_CONSIST_LIMITS.maxWagons) {
      errors.push(`${label}: maxWagons must be at most ${RAIL_CONSIST_LIMITS.maxWagons}.`);
    }
    if (pullFreeValid && maxWagonsValid && pullFree > maxWagons) {
      errors.push(`${label}: pullFree cannot be more than maxWagons.`);
    }
    if ('cargoClasses' in value && value.cargoClasses !== undefined) {
      errors.push(`${label}: a locomotive cannot list cargo classes.`);
    }
  } else if (value.role === 'wagon') {
    if (!includes(WAGON_CLASSES, value.vehicleClass)) errors.push(`${label}: wagon class must be wagon.`);
    if (!isPositiveInt(value.capacity)) errors.push(`${label}: capacity must be a positive integer.`);
    if (!isFiniteNumber(value.speedLimit) || value.speedLimit <= 0) {
      errors.push(`${label}: speedLimit must be greater than 0.`);
    }
    const classes = value.cargoClasses;
    if (!Array.isArray(classes) || classes.length === 0) {
      errors.push(`${label}: wagon needs at least one cargo class.`);
    } else {
      const seen = new Set<string>();
      for (const cls of classes) {
        if (!includes(CARGO_CLASSES, cls)) {
          errors.push(`${label}: unknown cargo class ${String(cls)}.`);
        } else if (seen.has(cls)) {
          errors.push(`${label}: duplicate cargo class ${cls}.`);
        } else {
          seen.add(cls);
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

export function isValidRailType(value: unknown): boolean {
  return validateRailType(value).ok;
}

function validateUnlockRule(unlock: unknown, label: string, introYear: number | null): string[] {
  if (!isRecord(unlock)) return [`${label}: unlock rule is missing.`];
  const errors: string[] = [];

  if (typeof unlock.starter !== 'boolean') errors.push(`${label}: unlock.starter must be a boolean.`);

  const year = unlock.year;
  if (year !== null) {
    if (!isPositiveInt(year)) {
      errors.push(`${label}: unlock.year must be null or an integer year.`);
    } else if (introYear !== null && year < introYear) {
      errors.push(`${label}: unlock.year must be at or after introYear.`);
    }
  }

  const milestones = unlock.milestones;
  let milestoneCount = 0;
  if (!Array.isArray(milestones)) {
    errors.push(`${label}: unlock.milestones must be a list.`);
  } else {
    milestoneCount = milestones.length;
    const seen = new Set<string>();
    for (const milestone of milestones) {
      if (!isRecord(milestone)) {
        errors.push(`${label}: each unlock milestone must be an object.`);
        continue;
      }
      const stat = milestone.stat;
      if (!includes(UNLOCK_MILESTONE_STATS, stat)) {
        errors.push(`${label}: unknown milestone stat ${String(stat)}.`);
      } else if (seen.has(stat)) {
        errors.push(`${label}: duplicate milestone stat ${stat}.`);
      } else {
        seen.add(stat);
      }
      if (!isFiniteNumber(milestone.atLeast) || milestone.atLeast <= 0) {
        errors.push(`${label}: milestone ${String(stat)} needs a positive target.`);
      }
    }
  }

  const contract = unlock.contract;
  if (contract !== null && !isNonEmptyString(contract)) {
    errors.push(`${label}: unlock.contract must be null or a non-empty id.`);
  }

  if (unlock.starter === true) {
    if (year !== null || milestoneCount > 0 || contract !== null) {
      errors.push(`${label}: a starter type cannot also have unlock conditions.`);
    }
  } else if (unlock.starter === false) {
    if (year === null && milestoneCount === 0 && contract === null) {
      errors.push(`${label}: a non-starter type needs a year, milestone or contract unlock.`);
    }
  }

  return errors;
}

function includes<T extends string | number>(list: readonly T[], v: unknown): v is T {
  if (typeof v !== 'string' && typeof v !== 'number') return false;
  return (list as readonly (string | number)[]).includes(v);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0;
}

function isNonNegativeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function isColor(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffff;
}
