// Difficulty settings for the economy lane. Plain TypeScript, no Three.js.
//
// ECO-009 follows docs/GAME_DESIGN.md section 7: difficulty changes starting money, loan
// limits, rival strength and event pressure. It never changes the rules, costs or vehicle
// stats. Profiles live in src/data/economy/difficulty.ts; this module validates them, turns
// them into start values and stores the chosen level on the game state.
//
// Start values:
// - startingMoney: player cash for a new game (GameState.money and CompanyState.cash).
// - loanRules: ECO-002 LoanRules with the level's limits and the shared daily interest rate.
// - rivalStrength: multiplier for rival starting capital and expansion pace (RIV-009).
// - rivalStartingCash: SETTINGS.startingMoney * rivalStrength, rounded to whole dollars.
// - eventPressure: multiplier for adverse event pressure (CRG-006, TWN-007, ECO-008).
//
// Normal matches the current defaults exactly: SETTINGS.startingMoney and the ECO-002
// LOAN_RULES limits. The daily interest rate is the same at every level, so difficulty only
// moves loan limits, never the cost of a loan.
//
// Save shape: v9 GameState has no typed difficulty field yet. The chosen level is stored on
// the state as the optional extra root field `difficulty` (DifficultyLevel). v9 validation
// preserves extra root fields and JSON saves keep them, so the choice round-trips through
// Simulation.loadState today. A later save-bump card can promote it to GameState.

import {
  DEFAULT_DIFFICULTY,
  DIFFICULTY_LEVELS,
  DIFFICULTY_PROFILES,
  DIFFICULTY_PROFILE_LIST,
  type DifficultyLevel,
  type DifficultyLoanLimits,
  type DifficultyProfile,
} from '../../data/economy/difficulty';
import { SETTINGS } from '../../data/settings';
import { getLiveTruckView } from '../fleet/state';
import type { GameState } from '../types';
import { LOAN_RULES, type LoanRules } from './loans';

export { DEFAULT_DIFFICULTY, DIFFICULTY_LEVELS };
export type { DifficultyLevel, DifficultyLoanLimits, DifficultyProfile };

// Start values for one difficulty level.
export interface DifficultyStart {
  level: DifficultyLevel;
  name: string;
  // Player cash at the start of a new game, whole dollars.
  startingMoney: number;
  // ECO-002 loan rules with the level's limits and the shared daily interest rate.
  loanRules: LoanRules;
  // Multiplier for rival starting capital and expansion pace (RIV-009).
  rivalStrength: number;
  // Rival cash at the start of a new game, whole dollars.
  rivalStartingCash: number;
  // Multiplier for adverse event pressure.
  eventPressure: number;
}

export interface DifficultySetResult {
  ok: boolean;
  error?: string;
  level?: DifficultyLevel;
  profile?: DifficultyProfile;
  start?: DifficultyStart;
}

// The chosen difficulty lives on the state as an optional extra field until the save schema
// owns it.
type DifficultyHolder = GameState & { difficulty?: unknown };

// --- Internal helpers ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
}

function isPositiveInt(value: unknown): value is number {
  return isWholeNumber(value) && value >= 1;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function cloneLoanLimits(limits: DifficultyLoanLimits): DifficultyLoanLimits {
  return {
    minLoan: limits.minLoan,
    maxLoan: limits.maxLoan,
    maxDebt: limits.maxDebt,
    maxActiveLoans: limits.maxActiveLoans,
  };
}

function cloneProfile(profile: DifficultyProfile): DifficultyProfile {
  return {
    level: profile.level,
    name: profile.name,
    description: profile.description,
    startingMoney: profile.startingMoney,
    loanLimits: cloneLoanLimits(profile.loanLimits),
    rivalStrength: profile.rivalStrength,
    eventPressure: profile.eventPressure,
  };
}

// --- Validation ---

export function isDifficultyLevel(value: unknown): value is DifficultyLevel {
  return typeof value === 'string' && (DIFFICULTY_LEVELS as readonly string[]).includes(value);
}

// Check the difficulty data table. Returns an empty list when valid, otherwise one message
// per problem. Normal must match the shared defaults (SETTINGS.startingMoney and the
// ECO-002 LOAN_RULES limits) so the default game never drifts from the balance baseline.
export function validateDifficultyProfiles(): string[] {
  const errors: string[] = [];
  if (!Array.isArray(DIFFICULTY_PROFILE_LIST) || DIFFICULTY_PROFILE_LIST.length !== DIFFICULTY_LEVELS.length) {
    errors.push('Difficulty profile list must cover every level.');
  }
  for (const level of DIFFICULTY_LEVELS) {
    const profile: unknown = DIFFICULTY_PROFILES[level];
    const label = `Difficulty profile ${level}`;
    if (!isRecord(profile)) {
      errors.push(`${label} must be an object.`);
      continue;
    }
    if (profile.level !== level) {
      errors.push(`${label} must have level ${level}.`);
    }
    if (!isNonEmptyString(profile.name)) {
      errors.push(`${label} needs a name.`);
    }
    if (!isNonEmptyString(profile.description)) {
      errors.push(`${label} needs a description.`);
    }
    if (!isWholeNumber(profile.startingMoney) || profile.startingMoney < 0) {
      errors.push(`${label} startingMoney must be a non-negative whole number.`);
    }
    const limits = profile.loanLimits;
    if (!isRecord(limits)) {
      errors.push(`${label} loanLimits must be an object.`);
    } else {
      if (!isPositiveInt(limits.minLoan)) {
        errors.push(`${label} minLoan must be a positive whole number.`);
      }
      if (!isWholeNumber(limits.maxLoan) || (isPositiveInt(limits.minLoan) && limits.maxLoan < limits.minLoan)) {
        errors.push(`${label} maxLoan must be a whole number of at least minLoan.`);
      }
      if (!isWholeNumber(limits.maxDebt) || limits.maxDebt < 0) {
        errors.push(`${label} maxDebt must be a non-negative whole number.`);
      }
      if (!isPositiveInt(limits.maxActiveLoans)) {
        errors.push(`${label} maxActiveLoans must be a positive whole number.`);
      }
    }
    if (
      typeof profile.rivalStrength !== 'number' ||
      !Number.isFinite(profile.rivalStrength) ||
      profile.rivalStrength <= 0
    ) {
      errors.push(`${label} rivalStrength must be a positive finite number.`);
    }
    if (
      typeof profile.eventPressure !== 'number' ||
      !Number.isFinite(profile.eventPressure) ||
      profile.eventPressure < 0
    ) {
      errors.push(`${label} eventPressure must be a non-negative finite number.`);
    }
  }

  // Normal is the balance baseline: same cash and loan limits as the shared rules.
  const normal: unknown = DIFFICULTY_PROFILES[DEFAULT_DIFFICULTY];
  if (isRecord(normal)) {
    if (normal.startingMoney !== SETTINGS.startingMoney) {
      errors.push(
        `Normal startingMoney ${String(normal.startingMoney)} must match SETTINGS.startingMoney ${SETTINGS.startingMoney}.`,
      );
    }
    const limits = normal.loanLimits;
    if (isRecord(limits)) {
      if (limits.minLoan !== LOAN_RULES.minLoan) {
        errors.push(`Normal minLoan ${String(limits.minLoan)} must match LOAN_RULES.minLoan ${LOAN_RULES.minLoan}.`);
      }
      if (limits.maxLoan !== LOAN_RULES.maxLoan) {
        errors.push(`Normal maxLoan ${String(limits.maxLoan)} must match LOAN_RULES.maxLoan ${LOAN_RULES.maxLoan}.`);
      }
      if (limits.maxDebt !== LOAN_RULES.maxDebt) {
        errors.push(`Normal maxDebt ${String(limits.maxDebt)} must match LOAN_RULES.maxDebt ${LOAN_RULES.maxDebt}.`);
      }
      if (limits.maxActiveLoans !== LOAN_RULES.maxActiveLoans) {
        errors.push(
          `Normal maxActiveLoans ${String(limits.maxActiveLoans)} must match LOAN_RULES.maxActiveLoans ${LOAN_RULES.maxActiveLoans}.`,
        );
      }
    }
  }
  return errors;
}

// --- Profiles and start values ---

function readProfile(level: unknown): DifficultyProfile {
  if (!isDifficultyLevel(level)) {
    throw new Error(`Unknown difficulty: ${String(level)}.`);
  }
  const errors = validateDifficultyProfiles();
  if (errors.length > 0) {
    throw new Error(`Difficulty data is not valid: ${errors[0]}`);
  }
  return cloneProfile(DIFFICULTY_PROFILES[level]);
}

// One difficulty profile, as a fresh copy. Throws on an unknown level.
export function getDifficultyProfile(level: unknown = DEFAULT_DIFFICULTY): DifficultyProfile {
  return readProfile(level);
}

// Every difficulty profile in menu order (easy, normal, hard), as fresh copies.
export function listDifficultyProfiles(): DifficultyProfile[] {
  const errors = validateDifficultyProfiles();
  if (errors.length > 0) {
    throw new Error(`Difficulty data is not valid: ${errors[0]}`);
  }
  return DIFFICULTY_PROFILE_LIST.map((profile) => cloneProfile(profile));
}

// Loan limits for one level, as a fresh copy.
export function getDifficultyLoanLimits(level: unknown = DEFAULT_DIFFICULTY): DifficultyLoanLimits {
  return cloneLoanLimits(readProfile(level).loanLimits);
}

// ECO-002 loan rules for one level: the level's limits with the shared daily interest rate.
// Difficulty never changes the interest rate, so borrowing costs stay the same at every level.
export function getDifficultyLoanRules(level: unknown = DEFAULT_DIFFICULTY): LoanRules {
  const limits = readProfile(level).loanLimits;
  return {
    minLoan: limits.minLoan,
    maxLoan: limits.maxLoan,
    maxDebt: limits.maxDebt,
    maxActiveLoans: limits.maxActiveLoans,
    dailyInterestRate: LOAN_RULES.dailyInterestRate,
  };
}

// Multiplier for rival starting capital and expansion pace (RIV-009).
export function getRivalStrength(level: unknown = DEFAULT_DIFFICULTY): number {
  return readProfile(level).rivalStrength;
}

// Rival starting cash for one level: base cash (default SETTINGS.startingMoney) times the
// level's rival strength, rounded to whole dollars.
export function getRivalStartingCash(
  level: unknown = DEFAULT_DIFFICULTY,
  baseCash: number = SETTINGS.startingMoney,
): number {
  const profile = readProfile(level);
  if (typeof baseCash !== 'number' || !Number.isFinite(baseCash) || baseCash < 0) {
    throw new Error('Rival base cash must be a non-negative finite number.');
  }
  return Math.round(baseCash * profile.rivalStrength);
}

// Multiplier for adverse event pressure.
export function getEventPressure(level: unknown = DEFAULT_DIFFICULTY): number {
  return readProfile(level).eventPressure;
}

// All start values for one level: starting money, loan rules, rival strength and starting
// cash, and event pressure. Nothing here changes rules, costs or vehicle stats.
export function getDifficultyStart(level: unknown = DEFAULT_DIFFICULTY): DifficultyStart {
  const profile = readProfile(level);
  return {
    level: profile.level,
    name: profile.name,
    startingMoney: profile.startingMoney,
    loanRules: getDifficultyLoanRules(profile.level),
    rivalStrength: profile.rivalStrength,
    rivalStartingCash: getRivalStartingCash(profile.level),
    eventPressure: profile.eventPressure,
  };
}

// --- State ---

// The chosen difficulty for a game state. Defaults to normal when no choice was stored.
// Throws when the stored value is not a known level.
export function getDifficulty(state: GameState): DifficultyLevel {
  if (!isRecord(state)) throw new Error('Game state must be an object.');
  const raw: unknown = (state as DifficultyHolder).difficulty;
  if (raw === undefined) return DEFAULT_DIFFICULTY;
  if (!isDifficultyLevel(raw)) throw new Error(`Unknown difficulty: ${String(raw)}.`);
  return raw;
}

function hasGameProgress(state: GameState): boolean {
  return (
    state.day !== 0 ||
    (Array.isArray(state.ledger) && state.ledger.length > 0) ||
    (Array.isArray(state.vehicles) && state.vehicles.length > 0) ||
    getLiveTruckView(state) !== null
  );
}

// Choose a difficulty for a new game: store the level and set GameState.money and
// CompanyState.cash to the level's starting money. Refuses a game that already has progress
// (a later day, ledger entries, vehicles or the legacy truck), so difficulty can never be
// used to reset cash or change loan limits and event pressure mid-game. Rules, costs and
// vehicle stats are not touched.
export function setDifficulty(state: GameState, level: unknown): DifficultySetResult {
  if (!isRecord(state)) return { ok: false, error: 'Game state must be an object.' };
  if (!isDifficultyLevel(level)) return { ok: false, error: `Unknown difficulty: ${String(level)}.` };
  if (typeof state.money !== 'number' || !Number.isFinite(state.money)) {
    return { ok: false, error: 'Game cash must be a finite number.' };
  }
  if (!isRecord(state.company) || typeof state.company.cash !== 'number' || !Number.isFinite(state.company.cash)) {
    return { ok: false, error: 'Game company cash must be a finite number.' };
  }
  if (!isWholeNumber(state.day) || state.day < 0) {
    return { ok: false, error: 'Game day must be a non-negative integer.' };
  }
  if (hasGameProgress(state)) {
    return { ok: false, error: 'Difficulty can only be applied to a new game.' };
  }
  let profile: DifficultyProfile;
  let start: DifficultyStart;
  try {
    profile = readProfile(level);
    start = getDifficultyStart(level);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  (state as DifficultyHolder).difficulty = level;
  state.money = start.startingMoney;
  state.company.cash = start.startingMoney;
  return { ok: true, level, profile, start };
}

// Alias of setDifficulty for new-game setup: store the level and apply its starting cash.
export function applyDifficulty(state: GameState, level: unknown): DifficultySetResult {
  return setDifficulty(state, level);
}

// Check the optional `difficulty` field on a game state. Returns an empty list when valid or
// absent (normal), otherwise one message.
export function validateDifficulty(state: unknown): string[] {
  if (!isRecord(state)) return ['Game state must be an object.'];
  const raw: unknown = state.difficulty;
  if (raw === undefined) return [];
  if (!isDifficultyLevel(raw)) return [`Unknown difficulty: ${String(raw)}.`];
  return [];
}
