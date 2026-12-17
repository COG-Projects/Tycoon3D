// Rival difficulty and catch-up rules (RIV-009). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// Difficulty follows the ECO-009 levels (easy, normal, hard) and changes only rival
// starting capital and rival expansion pace. Rules, costs, cargo payments and vehicle
// stats stay the same at every level. Rival starting capital uses the same rounding as the
// ECO-009 getRivalStartingCash helper and the data is validated to match ECO-009
// rivalStrength, so the two difficulty modules cannot drift apart.
//
// Expansion pace is a multiplier on how often rivals take expansion steps. At normal pace
// 1 a rival expands every baseExpansionDays days; at a higher pace it expands sooner and
// at a lower pace later. Catch-up adds a bonus to a trailing company's expansion pace
// based on its relative gap behind the leader. The leader (or any company tied at the top
// value) gets no bonus at all. Catch-up never changes costs or rules and never reduces the
// leader's pace: it only speeds up trailing companies.

import {
  DEFAULT_DIFFICULTY,
  DIFFICULTY_LEVELS,
  DIFFICULTY_PROFILES,
  type DifficultyLevel,
} from '../../data/economy/difficulty';
import {
  RIVAL_CATCH_UP_RULES,
  RIVAL_DIFFICULTY_PROFILES,
  type RivalCatchUpRules,
  type RivalDifficultyProfileDef,
} from '../../data/rivals/difficulty';
import { SETTINGS } from '../../data/settings';
import { createRivalCompany, type RivalCompanyState } from './company';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isDifficultyLevel(value: unknown): value is DifficultyLevel {
  return typeof value === 'string' && (DIFFICULTY_LEVELS as readonly string[]).includes(value);
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function cloneProfile(profile: RivalDifficultyProfileDef): RivalDifficultyProfileDef {
  return {
    level: profile.level,
    startingCapitalMultiplier: profile.startingCapitalMultiplier,
    expansionPaceMultiplier: profile.expansionPaceMultiplier,
  };
}

// --- Data validation ---

/**
 * Check the rival difficulty data against the ECO-009 profiles and the catch-up rules.
 * Returns an empty list when valid, otherwise one message per problem.
 */
export function validateRivalDifficultyData(): string[] {
  const errors: string[] = [];
  for (const level of DIFFICULTY_LEVELS) {
    const label = `Rival difficulty profile ${level}`;
    const raw: unknown = RIVAL_DIFFICULTY_PROFILES[level];
    if (!isRecord(raw)) {
      errors.push(`${label} must be an object.`);
      continue;
    }
    if (raw.level !== level) errors.push(`${label} must have level ${level}.`);
    if (!isFiniteNumber(raw.startingCapitalMultiplier) || raw.startingCapitalMultiplier <= 0) {
      errors.push(`${label} startingCapitalMultiplier must be a positive finite number.`);
    }
    if (!isFiniteNumber(raw.expansionPaceMultiplier) || raw.expansionPaceMultiplier <= 0) {
      errors.push(`${label} expansionPaceMultiplier must be a positive finite number.`);
    }
    const ecoStrength = DIFFICULTY_PROFILES[level].rivalStrength;
    if (raw.startingCapitalMultiplier !== ecoStrength) {
      errors.push(
        `${label} startingCapitalMultiplier ${String(raw.startingCapitalMultiplier)} must match ECO-009 rivalStrength ${ecoStrength}.`,
      );
    }
    if (raw.expansionPaceMultiplier !== ecoStrength) {
      errors.push(
        `${label} expansionPaceMultiplier ${String(raw.expansionPaceMultiplier)} must match ECO-009 rivalStrength ${ecoStrength}.`,
      );
    }
  }

  const rules: unknown = RIVAL_CATCH_UP_RULES;
  if (!isRecord(rules)) {
    errors.push('Rival catch-up rules must be an object.');
  } else {
    if (!isFiniteNumber(rules.baseExpansionDays) || rules.baseExpansionDays <= 0) {
      errors.push('Rival catch-up baseExpansionDays must be a positive finite number.');
    }
    if (!isFiniteNumber(rules.gapThreshold) || rules.gapThreshold < 0 || rules.gapThreshold > 1) {
      errors.push('Rival catch-up gapThreshold must be a finite number from 0 to 1.');
    }
    if (
      !isFiniteNumber(rules.fullBonusGap) ||
      rules.fullBonusGap > 1 ||
      (isFiniteNumber(rules.gapThreshold) && rules.fullBonusGap <= rules.gapThreshold)
    ) {
      errors.push(
        'Rival catch-up fullBonusGap must be a finite number above gapThreshold and at most 1.',
      );
    }
    if (!isFiniteNumber(rules.maxBonus) || rules.maxBonus < 0 || rules.maxBonus > 1) {
      errors.push('Rival catch-up maxBonus must be a finite number from 0 to 1.');
    }
  }
  return errors;
}

function assertValidData(): void {
  const errors = validateRivalDifficultyData();
  if (errors.length > 0) throw new Error(`Rival difficulty data is not valid: ${errors[0]}`);
}

// --- Profiles and start values ---

/** Fresh copy of one rival difficulty profile. Throws on an unknown level. */
export function getRivalDifficultyProfile(
  level: unknown = DEFAULT_DIFFICULTY,
): RivalDifficultyProfileDef {
  if (!isDifficultyLevel(level)) throw new Error(`Unknown difficulty: ${String(level)}.`);
  assertValidData();
  return cloneProfile(RIVAL_DIFFICULTY_PROFILES[level]);
}

/** Every rival difficulty profile in menu order (easy, normal, hard), as fresh copies. */
export function listRivalDifficultyProfiles(): RivalDifficultyProfileDef[] {
  assertValidData();
  return DIFFICULTY_LEVELS.map((level) => cloneProfile(RIVAL_DIFFICULTY_PROFILES[level]));
}

/**
 * Rival starting cash for one difficulty level: base cash (default SETTINGS.startingMoney)
 * times the level's starting capital multiplier, rounded to whole dollars.
 */
export function rivalStartingCapital(
  level: unknown = DEFAULT_DIFFICULTY,
  baseCash: number = SETTINGS.startingMoney,
): number {
  const profile = getRivalDifficultyProfile(level);
  if (!isFiniteNumber(baseCash) || baseCash < 0) {
    throw new Error('Rival base cash must be a non-negative finite number.');
  }
  return Math.round(baseCash * profile.startingCapitalMultiplier);
}

/** Base rival expansion pace multiplier for one difficulty level, before catch-up. */
export function rivalBasePaceMultiplier(level: unknown = DEFAULT_DIFFICULTY): number {
  return getRivalDifficultyProfile(level).expansionPaceMultiplier;
}

/**
 * Game days between rival expansion steps at the level's base pace, before catch-up.
 * At pace 1 this is baseDays; higher pace gives fewer days and lower pace gives more.
 */
export function rivalExpansionIntervalDays(
  level: unknown = DEFAULT_DIFFICULTY,
  baseDays: number = RIVAL_CATCH_UP_RULES.baseExpansionDays,
): number {
  const pace = rivalBasePaceMultiplier(level);
  if (!isFiniteNumber(baseDays) || baseDays <= 0) {
    throw new Error('Rival expansion base days must be a positive finite number.');
  }
  return baseDays / pace;
}

/**
 * Create one rival company at a difficulty level with the same RIV-001 rules as the
 * player-facing rival company factory. Only the starting cash is scaled by difficulty;
 * the company starts with the same empty fleet, routes and ledger.
 */
export interface ScaledRivalInput {
  id: number;
  name: string;
  /** Rival cash before the difficulty multiplier. Default SETTINGS.startingMoney. */
  baseCash?: number;
  startingDebt?: number;
}

export function createScaledRival(
  level: unknown = DEFAULT_DIFFICULTY,
  input: ScaledRivalInput,
): RivalCompanyState {
  if (!isRecord(input)) throw new Error('Scaled rival input must be an object.');
  const baseCash = input.baseCash === undefined ? SETTINGS.startingMoney : input.baseCash;
  const startingCash = rivalStartingCapital(level, baseCash);
  return createRivalCompany({
    id: input.id,
    name: input.name,
    startingCash,
    startingDebt: input.startingDebt ?? 0,
  });
}

// --- Catch-up rules ---

function assertFiniteNumber(value: unknown, label: string): asserts value is number {
  if (!isFiniteNumber(value)) throw new Error(`${label} must be a finite number.`);
}

/**
 * Relative gap of one company behind the leader, from 0 (at or above the leader) to 1.
 * A company tied with the leader has gap 0. When the leader value is zero or less, a
 * trailing company counts as the full gap.
 */
export function catchUpGap(value: number, leaderValue: number): number {
  assertFiniteNumber(value, 'Company value');
  assertFiniteNumber(leaderValue, 'Leader value');
  if (value >= leaderValue) return 0;
  if (leaderValue <= 0) return 1;
  const gap = (leaderValue - value) / leaderValue;
  return Math.min(1, Math.max(0, gap));
}

/**
 * Catch-up expansion pace bonus share for a company with this value behind a leader with
 * leaderValue. At or within gapThreshold the bonus is 0; it grows in a straight line to
 * maxBonus at fullBonusGap and stays at maxBonus beyond it. The leader (value at or above
 * leaderValue) always gets 0, so catch-up never cheats the leader.
 */
export function catchUpBonus(value: number, leaderValue: number): number {
  const gap = catchUpGap(value, leaderValue);
  const rules: RivalCatchUpRules = RIVAL_CATCH_UP_RULES;
  if (gap <= rules.gapThreshold) return 0;
  if (gap >= rules.fullBonusGap) return rules.maxBonus;
  const share =
    (gap - rules.gapThreshold) / (rules.fullBonusGap - rules.gapThreshold);
  return roundTo(share * rules.maxBonus, 6);
}

/**
 * Effective rival expansion pace multiplier with catch-up: the level's base pace times
 * (1 + catch-up bonus). The leader keeps exactly the level's base pace.
 */
export function rivalPaceWithCatchUp(
  level: unknown,
  value: number,
  leaderValue: number,
): number {
  const profile = getRivalDifficultyProfile(level);
  const bonus = catchUpBonus(value, leaderValue);
  return roundTo(profile.expansionPaceMultiplier * (1 + bonus), 6);
}

export interface CompanyStanding {
  /** Company id, positive and unique in the list. */
  id: number;
  /** Company value used for the leader comparison, a finite number. */
  value: number;
}

export interface RivalCatchUpEntry {
  id: number;
  value: number;
  /** Relative gap behind the leader, 0 for the leader. */
  gap: number;
  /** Catch-up expansion pace bonus share, 0 for every leader. */
  catchUpBonus: number;
  /** Base pace times (1 + catchUpBonus). */
  paceMultiplier: number;
  /** Game days between expansion steps at this pace (baseExpansionDays / paceMultiplier). */
  expansionIntervalDays: number;
}

export interface RivalCatchUpResult {
  level: DifficultyLevel;
  leaderValue: number;
  /** Every company tied at leaderValue; none of them gets a catch-up bonus. */
  leaderIds: number[];
  baseExpansionDays: number;
  entries: RivalCatchUpEntry[];
}

export interface RivalCatchUpOptions {
  /** Base game days between expansion steps at pace 1. Default 10 from the rules data. */
  baseDays?: number;
}

/**
 * Compute the expansion pace and catch-up bonus for every company in a standings list.
 * The company with the highest value (or every company tied at that value) is the leader
 * and gets no bonus. Trailing companies get the scaling bonus from catchUpBonus, which
 * only raises their expansion pace and never changes costs or rules. Entries keep the
 * input order. Inputs must be a non-empty list with unique positive ids and finite values.
 */
export function rivalCatchUpStandings(
  level: unknown = DEFAULT_DIFFICULTY,
  standings: readonly CompanyStanding[],
  options: RivalCatchUpOptions = {},
): RivalCatchUpResult {
  const profile = getRivalDifficultyProfile(level);
  if (!Array.isArray(standings) || standings.length === 0) {
    throw new Error('Rival standings must be a non-empty list.');
  }
  if (!isRecord(options)) throw new Error('Catch-up options must be an object.');
  const baseDays = options.baseDays === undefined ? RIVAL_CATCH_UP_RULES.baseExpansionDays : options.baseDays;
  if (!isFiniteNumber(baseDays) || baseDays <= 0) {
    throw new Error('Rival expansion base days must be a positive finite number.');
  }

  const seen = new Set<number>();
  const parsed: CompanyStanding[] = [];
  standings.forEach((raw, index) => {
    if (!isRecord(raw)) throw new Error(`Rival standing ${index} must be an object.`);
    if (!isPositiveInt(raw.id)) {
      throw new Error(`Rival standing ${index} id must be a positive whole number.`);
    }
    if (seen.has(raw.id)) throw new Error(`Rival standing id ${raw.id} is repeated.`);
    seen.add(raw.id);
    if (!isFiniteNumber(raw.value)) {
      throw new Error(`Rival standing ${raw.id} value must be a finite number.`);
    }
    parsed.push({ id: raw.id, value: raw.value });
  });

  const leaderValue = parsed.reduce((max, entry) => Math.max(max, entry.value), -Infinity);
  const leaderIds = parsed.filter((entry) => entry.value === leaderValue).map((entry) => entry.id);
  const entries: RivalCatchUpEntry[] = parsed.map((entry) => {
    const gap = catchUpGap(entry.value, leaderValue);
    const bonus = catchUpBonus(entry.value, leaderValue);
    const paceMultiplier = roundTo(profile.expansionPaceMultiplier * (1 + bonus), 6);
    return {
      id: entry.id,
      value: entry.value,
      gap,
      catchUpBonus: bonus,
      paceMultiplier,
      expansionIntervalDays: baseDays / paceMultiplier,
    };
  });
  return {
    level: profile.level,
    leaderValue,
    leaderIds,
    baseExpansionDays: baseDays,
    entries,
  };
}
