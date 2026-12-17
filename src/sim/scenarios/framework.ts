// Scenario framework (RIV-006). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// A scenario definition (src/data/scenarios/framework.ts) describes a complete start:
// - startMoney: player cash in whole dollars;
// - mapSize and seed: deterministic world generation through the FND-009 map-size factory;
// - goals: measurable targets over player cash, company stats, routes and vehicles;
// - rivals: AI companies created with the shared RIV-001 company rules and starting cash;
// - unlocks: vehicle types granted at the start, milestone counters and completed contracts.
//
// setupScenario is deterministic: the same definition always gives the same state, rivals
// and scenario run. The scenario run is stored on the game state as the optional extra root
// field `scenarioRun`. The v9 save validator preserves extra root fields, so JSON saves keep
// it and loadGame/Simulation.loadState restore it. Rivals save with saveRivalCompanies (RIV-001).
//
// Goal tracking is pure: updateScenarioRun reads state and returns a new run state. A
// scenario is won when every goal is complete. An optional deadlineDays limit marks the
// scenario lost when the elapsed game time reaches the limit before every goal is complete.
// Once won or lost, the status stays at the first finished result.

import {
  SCENARIO_GOAL_TYPES,
  type ScenarioDef,
  type ScenarioGoalDef,
  type ScenarioRivalDef,
  type ScenarioUnlocksDef,
} from '../../data/scenarios/framework';
import { MAP_SIZES } from '../../data/settings';
import { TICKS_PER_DAY } from '../cargo/recipes';
import { FLEET_VEHICLE_REGISTRY } from '../fleet/actions';
import {
  createRivalCompany,
  validateRivalCompany,
  type RivalCompanyState,
} from '../rivals/company';
import type { GameState } from '../types';
import { createUnlockState } from '../unlocks/registry';
import { createNewGameStateWithMapSize } from '../world/mapSize';

export type ScenarioStatus = 'running' | 'won' | 'lost';

export interface ScenarioGoalState {
  id: string;
  /** Latest measured value from the game state. */
  value: number;
  target: number;
  complete: boolean;
  /** Elapsed scenario ticks when the goal first completed, or null. */
  completedAtTick: number | null;
}

export interface ScenarioRunState {
  scenarioId: string;
  seed: number;
  /** Elapsed game ticks since the scenario started. */
  ticks: number;
  status: ScenarioStatus;
  /** Elapsed tick when the scenario was won or lost, or null while running. */
  finishedAtTick: number | null;
  goals: ScenarioGoalState[];
}

export interface ScenarioSetup {
  scenarioId: string;
  /** New game state with the scenario money, world, unlocks and scenario run attached. */
  state: GameState;
  /** Rival companies with the scenario starting cash and debt. */
  rivals: RivalCompanyState[];
  /** Initial scenario run, also stored as state.scenarioRun. */
  run: ScenarioRunState;
}

// The scenario run lives on the game state as an optional extra root field until a save
// schema card owns it. v9 validation keeps extra root fields and JSON saves store them.
declare module '../types' {
  interface GameState {
    scenarioRun?: ScenarioRunState;
  }
}

const UINT32_MAX = 0xffffffff;
const SCENARIO_STATUSES: readonly ScenarioStatus[] = ['running', 'won', 'lost'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// --- Definition validation ---

function validateGoal(raw: unknown, index: number, seen: Set<string>, errors: string[]): void {
  const label = `Scenario goal ${index}`;
  if (!isRecord(raw)) {
    errors.push(`${label} must be an object.`);
    return;
  }
  if (!isNonEmptyString(raw.id)) {
    errors.push(`${label} needs an id.`);
  } else if (seen.has(raw.id)) {
    errors.push(`Scenario goal id ${raw.id} is repeated.`);
  } else {
    seen.add(raw.id);
  }
  if (!isNonEmptyString(raw.name)) errors.push(`${label} needs a name.`);
  if (raw.description !== undefined && typeof raw.description !== 'string') {
    errors.push(`${label} description must be a string.`);
  }
  const goalType = raw.type;
  if (
    typeof goalType !== 'string' ||
    !(SCENARIO_GOAL_TYPES as readonly string[]).includes(goalType)
  ) {
    errors.push(`${label} has unknown goal type: ${String(goalType)}.`);
  }
  if (!isPositiveInt(raw.target)) {
    errors.push(`${label} target must be a positive whole number.`);
  }
  if (goalType === 'stat' && !isNonEmptyString(raw.stat)) {
    errors.push(`${label} of type stat needs a stat key.`);
  } else if (raw.stat !== undefined && !isNonEmptyString(raw.stat)) {
    errors.push(`${label} stat key must be a non-empty string.`);
  }
}

function validateRival(raw: unknown, index: number, seen: Set<number>, errors: string[]): void {
  const label = `Scenario rival ${index}`;
  if (!isRecord(raw)) {
    errors.push(`${label} must be an object.`);
    return;
  }
  if (!isPositiveInt(raw.id)) {
    errors.push(`${label} id must be a positive whole number.`);
  } else if (seen.has(raw.id)) {
    errors.push(`Scenario rival id ${raw.id} is repeated.`);
  } else {
    seen.add(raw.id);
  }
  if (!isNonEmptyString(raw.name)) errors.push(`${label} needs a name.`);
  if (!isNonNegInt(raw.startingCash)) {
    errors.push(`${label} startingCash must be a whole number that is zero or more.`);
  }
  if (raw.startingDebt !== undefined && !isNonNegInt(raw.startingDebt)) {
    errors.push(`${label} startingDebt must be a whole number that is zero or more.`);
  }
}

function validateUnlocks(raw: unknown, errors: string[]): void {
  if (!isRecord(raw)) {
    errors.push('Scenario unlocks must be an object.');
    return;
  }
  const unlocks = raw as Record<string, unknown>;
  if (unlocks.unlockedTypeIds !== undefined) {
    if (!Array.isArray(unlocks.unlockedTypeIds)) {
      errors.push('Scenario unlockedTypeIds must be a list.');
    } else {
      const seen = new Set<string>();
      for (const rawId of unlocks.unlockedTypeIds as readonly unknown[]) {
        if (!isNonEmptyString(rawId)) {
          errors.push('Scenario unlocked vehicle type ids must be non-empty strings.');
          continue;
        }
        if (seen.has(rawId)) {
          errors.push(`Scenario unlocked vehicle type ${rawId} is repeated.`);
          continue;
        }
        seen.add(rawId);
        if (!FLEET_VEHICLE_REGISTRY.byId.has(rawId)) {
          errors.push(`Scenario unlocked vehicle type is unknown: ${rawId}.`);
        }
      }
    }
  }
  if (unlocks.milestones !== undefined) {
    if (!isRecord(unlocks.milestones)) {
      errors.push('Scenario unlock milestones must be an object.');
    } else {
      for (const [key, value] of Object.entries(unlocks.milestones)) {
        if (key.trim().length === 0) {
          errors.push('Scenario unlock milestone keys must be non-empty.');
        }
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
          errors.push(
            `Scenario unlock milestone ${key} must be a finite number that is zero or more.`,
          );
        }
      }
    }
  }
  if (unlocks.completedContracts !== undefined) {
    if (!Array.isArray(unlocks.completedContracts)) {
      errors.push('Scenario completedContracts must be a list.');
    } else {
      const seen = new Set<string>();
      for (const rawId of unlocks.completedContracts as readonly unknown[]) {
        if (!isNonEmptyString(rawId)) {
          errors.push('Scenario completed contract ids must be non-empty strings.');
          continue;
        }
        if (seen.has(rawId)) {
          errors.push(`Scenario completed contract ${rawId} is repeated.`);
          continue;
        }
        seen.add(rawId);
      }
    }
  }
}

/**
 * Check a scenario definition. Returns an empty list when valid, otherwise one message per
 * problem. Covers start money, map size, seed, goals, rivals, unlocks and the deadline.
 */
export function validateScenarioDef(raw: unknown): string[] {
  if (!isRecord(raw)) return ['Scenario definition must be an object.'];
  const def = raw as Record<string, unknown>;
  const errors: string[] = [];

  if (!isNonEmptyString(def.id)) errors.push('Scenario id must be a non-empty string.');
  if (!isNonEmptyString(def.name)) errors.push('Scenario name must be a non-empty string.');
  if (!isNonEmptyString(def.description)) {
    errors.push('Scenario description must be a non-empty string.');
  }
  if (!isNonNegInt(def.startMoney)) {
    errors.push('Scenario startMoney must be a whole number that is zero or more.');
  }
  if (
    typeof def.mapSize !== 'number' ||
    !(MAP_SIZES as readonly number[]).includes(def.mapSize)
  ) {
    errors.push(
      `Scenario mapSize must be one of: ${MAP_SIZES.join(', ')}.`,
    );
  }
  if (!isNonNegInt(def.seed) || def.seed > UINT32_MAX) {
    errors.push('Scenario seed must be an unsigned 32-bit whole number.');
  }

  if (!Array.isArray(def.goals) || def.goals.length === 0) {
    errors.push('Scenario goals must be a non-empty list.');
  } else {
    const seen = new Set<string>();
    (def.goals as readonly unknown[]).forEach((goal, index) =>
      validateGoal(goal, index, seen, errors),
    );
  }

  if (!Array.isArray(def.rivals)) {
    errors.push('Scenario rivals must be a list.');
  } else {
    const seen = new Set<number>();
    (def.rivals as readonly unknown[]).forEach((rival, index) =>
      validateRival(rival, index, seen, errors),
    );
  }

  validateUnlocks(def.unlocks, errors);

  if (def.deadlineDays !== undefined && !isPositiveInt(def.deadlineDays)) {
    errors.push('Scenario deadlineDays must be a positive whole number.');
  }
  return errors;
}

function assertValidScenarioDef(def: ScenarioDef): void {
  const errors = validateScenarioDef(def);
  if (errors.length > 0) throw new Error(`Invalid scenario definition: ${errors.join(' ')}`);
}

// --- Goal measurement and tracking ---

function elapsedTicks(state: GameState): number {
  if (!isRecord(state)) throw new Error('Game state must be an object.');
  if (
    !isNonNegInt(state.day) ||
    !isNonNegInt(state.tickInDay) ||
    state.tickInDay >= TICKS_PER_DAY
  ) {
    throw new Error('Game state needs a valid day and tickInDay.');
  }
  return state.day * TICKS_PER_DAY + state.tickInDay;
}

/**
 * Current value of one goal on a game state: player cash, a company stat counter, the
 * number of routes or the number of vehicles. Missing stats count as 0.
 */
export function measureScenarioGoal(goal: ScenarioGoalDef, state: GameState): number {
  if (!isRecord(goal)) throw new Error('Scenario goal must be an object.');
  if (!(SCENARIO_GOAL_TYPES as readonly string[]).includes(goal.type)) {
    throw new Error(`Unknown scenario goal type: ${String(goal.type)}.`);
  }
  if (!isRecord(state)) throw new Error('Game state must be an object.');
  switch (goal.type) {
    case 'cash':
      return typeof state.money === 'number' && Number.isFinite(state.money) ? state.money : 0;
    case 'stat': {
      if (!isNonEmptyString(goal.stat)) throw new Error('Stat goal needs a stat key.');
      const stats =
        isRecord(state.company) && isRecord(state.company.stats) ? state.company.stats : {};
      const value = stats[goal.stat];
      return typeof value === 'number' && Number.isFinite(value) ? value : 0;
    }
    case 'routes':
      return Array.isArray(state.routes) ? state.routes.length : 0;
    case 'vehicles':
      return Array.isArray(state.vehicles) ? state.vehicles.length : 0;
  }
  throw new Error(`Unknown scenario goal type: ${String((goal as { type?: unknown }).type)}.`);
}

/** Check a saved or live scenario run state. Returns problems, empty when valid. */
export function validateScenarioRun(raw: unknown): string[] {
  if (!isRecord(raw)) return ['Scenario run must be an object.'];
  const errors: string[] = [];
  if (!isNonEmptyString(raw.scenarioId)) errors.push('Scenario run needs a scenario id.');
  if (!isNonNegInt(raw.seed) || raw.seed > UINT32_MAX) {
    errors.push('Scenario run seed must be an unsigned 32-bit whole number.');
  }
  if (!isNonNegInt(raw.ticks)) {
    errors.push('Scenario run ticks must be a whole number that is zero or more.');
  }
  const statusOk =
    typeof raw.status === 'string' &&
    (SCENARIO_STATUSES as readonly string[]).includes(raw.status);
  if (!statusOk) errors.push('Scenario run status must be running, won or lost.');
  if (raw.finishedAtTick !== null && !isNonNegInt(raw.finishedAtTick)) {
    errors.push('Scenario run finishedAtTick must be null or a whole number that is zero or more.');
  } else if (raw.status === 'running' && raw.finishedAtTick !== null) {
    errors.push('Running scenario must not have finishedAtTick.');
  } else if ((raw.status === 'won' || raw.status === 'lost') && raw.finishedAtTick === null) {
    errors.push('Finished scenario needs finishedAtTick.');
  }

  if (!Array.isArray(raw.goals)) {
    errors.push('Scenario run goals must be a list.');
  } else {
    const seen = new Set<string>();
    (raw.goals as readonly unknown[]).forEach((rawGoal, index) => {
      const label = `Scenario run goal ${index}`;
      if (!isRecord(rawGoal)) {
        errors.push(`${label} must be an object.`);
        return;
      }
      if (!isNonEmptyString(rawGoal.id)) {
        errors.push(`${label} needs an id.`);
      } else if (seen.has(rawGoal.id)) {
        errors.push(`Scenario run goal id ${rawGoal.id} is repeated.`);
      } else {
        seen.add(rawGoal.id);
      }
      if (typeof rawGoal.value !== 'number' || !Number.isFinite(rawGoal.value)) {
        errors.push(`${label} value must be a finite number.`);
      }
      if (!isPositiveInt(rawGoal.target)) {
        errors.push(`${label} target must be a positive whole number.`);
      }
      if (typeof rawGoal.complete !== 'boolean') {
        errors.push(`${label} complete must be true or false.`);
      }
      if (rawGoal.completedAtTick !== null && !isNonNegInt(rawGoal.completedAtTick)) {
        errors.push(`${label} completedAtTick must be null or a whole number that is zero or more.`);
      } else if (rawGoal.complete === true && rawGoal.completedAtTick === null) {
        errors.push(`${label} completed goal needs completedAtTick.`);
      } else if (rawGoal.complete === false && rawGoal.completedAtTick !== null) {
        errors.push(`${label} incomplete goal must not have completedAtTick.`);
      }
    });
  }
  return errors;
}

/**
 * Build the initial scenario run for a definition and game state at the current tick.
 * Measures every goal right away, so a goal already met at the start counts at tick 0.
 */
export function createScenarioRun(def: ScenarioDef, state: GameState): ScenarioRunState {
  assertValidScenarioDef(def);
  elapsedTicks(state);
  const initial: ScenarioRunState = {
    scenarioId: def.id,
    seed: state.seed,
    ticks: 0,
    status: 'running',
    finishedAtTick: null,
    goals: def.goals.map((goal) => ({
      id: goal.id,
      value: 0,
      target: goal.target,
      complete: false,
      completedAtTick: null,
    })),
  };
  return updateScenarioRun(initial, def, state);
}

/**
 * Track goals against the live game state and return a new scenario run. Does not change
 * the input run or the state. Each goal keeps the tick when it first completed. All goals
 * complete gives status 'won'; reaching the optional deadline first gives status 'lost'.
 */
export function updateScenarioRun(
  run: ScenarioRunState,
  def: ScenarioDef,
  state: GameState,
): ScenarioRunState {
  assertValidScenarioDef(def);
  const runErrors = validateScenarioRun(run);
  if (runErrors.length > 0) throw new Error(`Invalid scenario run state: ${runErrors.join(' ')}`);
  if (run.scenarioId !== def.id) {
    throw new Error(`Scenario run is for ${run.scenarioId}, not ${def.id}.`);
  }
  const elapsed = elapsedTicks(state);
  const previous = new Map(run.goals.map((goal) => [goal.id, goal]));
  const goals: ScenarioGoalState[] = def.goals.map((goal) => {
    const value = measureScenarioGoal(goal, state);
    const complete = value >= goal.target;
    const before = previous.get(goal.id);
    const completedAtTick = complete
      ? before && before.complete && before.completedAtTick !== null
        ? before.completedAtTick
        : elapsed
      : null;
    return { id: goal.id, value, target: goal.target, complete, completedAtTick };
  });

  let status: ScenarioStatus = run.status;
  let finishedAtTick = run.finishedAtTick;
  if (status === 'running') {
    if (goals.every((goal) => goal.complete)) {
      status = 'won';
      finishedAtTick = elapsed;
    } else if (
      def.deadlineDays !== undefined &&
      elapsed >= def.deadlineDays * TICKS_PER_DAY
    ) {
      status = 'lost';
      finishedAtTick = elapsed;
    } else {
      finishedAtTick = null;
    }
  }
  return {
    scenarioId: def.id,
    seed: run.seed,
    ticks: elapsed,
    status,
    finishedAtTick,
    goals,
  };
}

/**
 * Update the scenario run stored on a game state and store a fresh copy back on it.
 * Creates the run when the state has none yet. Throws on a malformed stored run or a run
 * that belongs to a different scenario.
 */
export function refreshScenarioState(def: ScenarioDef, state: GameState): ScenarioRunState {
  assertValidScenarioDef(def);
  if (!isRecord(state)) throw new Error('Game state must be an object.');
  const existing: unknown = state.scenarioRun;
  let next: ScenarioRunState;
  if (existing === undefined) {
    next = createScenarioRun(def, state);
  } else {
    const errors = validateScenarioRun(existing);
    if (errors.length > 0) throw new Error(`Invalid scenario run state: ${errors.join(' ')}`);
    const run = existing as ScenarioRunState;
    if (run.scenarioId !== def.id) {
      throw new Error(`Scenario run is for ${run.scenarioId}, not ${def.id}.`);
    }
    next = updateScenarioRun(run, def, state);
  }
  state.scenarioRun = clonePlain(next);
  return next;
}

// --- Scenario setup ---

function applyScenarioUnlocks(def: ScenarioUnlocksDef) {
  const unlocks = createUnlockState();
  for (const id of def.unlockedTypeIds ?? []) {
    if (!unlocks.unlockedTypeIds.includes(id)) unlocks.unlockedTypeIds.push(id);
  }
  const milestones = def.milestones ?? {};
  for (const key of Object.keys(milestones).sort()) {
    unlocks.milestones[key] = milestones[key];
  }
  for (const id of def.completedContracts ?? []) {
    if (!unlocks.completedContracts.includes(id)) unlocks.completedContracts.push(id);
  }
  return unlocks;
}

/**
 * Build the deterministic start for a scenario. The world comes from mapSize and seed,
 * player money and company cash become startMoney, unlocks come from the definition, rivals
 * come from createRivalCompany with the definition cash and debt, and the initial scenario
 * run is stored on the state as state.scenarioRun. The same definition always gives the
 * same setup.
 */
export function setupScenario(def: ScenarioDef): ScenarioSetup {
  assertValidScenarioDef(def);
  const state = createNewGameStateWithMapSize(def.mapSize, def.seed);
  state.money = def.startMoney;
  state.company.cash = def.startMoney;
  state.unlocks = applyScenarioUnlocks(def.unlocks);

  const rivals: RivalCompanyState[] = def.rivals.map((rival: ScenarioRivalDef) => {
    const company = createRivalCompany({
      id: rival.id,
      name: rival.name,
      startingCash: rival.startingCash,
      startingDebt: rival.startingDebt ?? 0,
    });
    const errors = validateRivalCompany(company);
    if (errors.length > 0) {
      throw new Error(`Invalid scenario rival ${rival.id}: ${errors.join(' ')}`);
    }
    return company;
  });

  const run = createScenarioRun(def, state);
  state.scenarioRun = clonePlain(run);
  return { scenarioId: def.id, state, rivals, run };
}
