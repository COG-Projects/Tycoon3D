// Live new-game setup from scenarios and sandbox (RIV-012, UI-071). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// startLiveScenario builds a complete live start from the New Game choices:
// - the world, start money, unlocks and scenario run come from setupScenario (RIV-006);
// - mapSize (128 or 256) and seed replace the scenario definition defaults when given, so
//   the New Game picker can start any scenario or the sandbox on either map with a chosen
//   seed;
// - rival companies come from the scenario definition and are scaled by difficulty with
//   the RIV-009 rule (starting cash multiplier only; costs and rules stay the same);
// - the sandbox uses the default sandbox rivals because its definition has none;
// - the chosen difficulty, rivals and market state are attached to the game state as
//   optional root fields so they round-trip through save and load;
// - the market starts with the player company plus every rival;
// - the returned setup carries the real numbers the picker shows: scenario name and
//   description, map size, seed, start money, deadline, every selected goal with its type,
//   target and current value, and the difficulty profile (starting money, loan limits,
//   rival strength, event pressure).
//
// The setup is deterministic: the same scenario, difficulty, map size and seed always give
// the same state.

import type { DifficultyLevel, DifficultyProfile } from '../../data/economy/difficulty';
import type { ScenarioGoalType } from '../../data/scenarios/framework';
import { SANDBOX_SCENARIO_ID } from '../../data/scenarios/five';
import type { ScenarioDef } from '../../data/scenarios/framework';
import { MAP_SIZES, SETTINGS, type MapSizeSetting } from '../../data/settings';
import { getDifficultyProfile, isDifficultyLevel } from '../economy/difficulty';
import { setupScenario, type ScenarioRunState } from './framework';
import { createScaledRival } from '../rivals/difficulty';
import {
  attachRivalWorld,
  findScenarioDef,
  type RivalWorldSetup,
} from '../rivals/runtime';
import type { RivalCompanyState } from '../rivals/company';
import type { GameState } from '../types';

export const DEFAULT_LIVE_SCENARIO_ID = SANDBOX_SCENARIO_ID;
export const DEFAULT_LIVE_DIFFICULTY: DifficultyLevel = 'normal';

// Seeds are unsigned 32-bit whole numbers, the same range as scenario definitions.
const UINT32_MAX = 0xffffffff;

// Default sandbox rivals. Sandbox has no rivals in its definition, so a live sandbox game
// adds these two companies with the shared starting cash (scaled by difficulty).
export const DEFAULT_SANDBOX_RIVALS = Object.freeze([
  Object.freeze({ id: 2, name: 'Coastline Freight' }),
  Object.freeze({ id: 3, name: 'Highland Haulage' }),
]);

export interface LiveScenarioInput {
  /** Scenario or sandbox id. Default 'sandbox'. */
  scenarioId?: string;
  /** Difficulty level: easy, normal or hard. Default 'normal'. */
  difficulty?: DifficultyLevel;
  /** Map size: 128 or 256. Default: the scenario definition map size. */
  mapSize?: MapSizeSetting;
  /** World seed, an unsigned 32-bit whole number. Default: the scenario definition seed. */
  seed?: number;
}

/** One selected goal with its definition values and the live value at the start. */
export interface LiveScenarioGoal {
  id: string;
  name: string;
  description: string;
  type: ScenarioGoalType;
  /** Company stat key for 'stat' goals, otherwise null. */
  stat: string | null;
  /** Target value the player must reach. */
  target: number;
  /** Current value measured on the start state. */
  value: number;
  complete: boolean;
  completedAtTick: number | null;
}

export interface LiveScenarioSetup extends RivalWorldSetup {
  scenarioId: string;
  scenarioName: string;
  description: string;
  /** Chosen map size: 128 or 256. */
  mapSize: MapSizeSetting;
  /** Chosen world seed. */
  seed: number;
  /** Player starting cash in whole dollars. */
  startMoney: number;
  /** Time limit in game days, or null when the scenario has no deadline. */
  deadlineDays: number | null;
  /** Selected goals in definition order, with real targets and start values. */
  goals: LiveScenarioGoal[];
  /** Real numbers for the chosen difficulty level. */
  difficultyProfile: DifficultyProfile;
  state: GameState;
  /** Scenario run stored on the state. */
  run: ScenarioRunState;
}

function normalizeScenarioId(raw: unknown): string {
  if (raw === undefined) return DEFAULT_LIVE_SCENARIO_ID;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new Error('Scenario id must be a non-empty string.');
  }
  const id = raw.trim();
  if (!findScenarioDef(id)) throw new Error(`Unknown scenario: ${id}.`);
  return id;
}

function normalizeDifficulty(raw: unknown): DifficultyLevel {
  if (raw === undefined) return DEFAULT_LIVE_DIFFICULTY;
  if (!isDifficultyLevel(raw)) throw new Error(`Unknown difficulty: ${String(raw)}.`);
  return raw;
}

function normalizeMapSize(raw: unknown, fallback: MapSizeSetting): MapSizeSetting {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'number' || !(MAP_SIZES as readonly number[]).includes(raw)) {
    throw new Error(`Map size must be ${MAP_SIZES.join(' or ')}.`);
  }
  return raw as MapSizeSetting;
}

function normalizeSeed(raw: unknown, fallback: number): number {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > UINT32_MAX) {
    throw new Error(`Seed must be a whole number from 0 to ${UINT32_MAX}.`);
  }
  return raw;
}

function buildRivals(def: ScenarioDef, difficulty: DifficultyLevel): RivalCompanyState[] {
  if (def.id === SANDBOX_SCENARIO_ID) {
    return DEFAULT_SANDBOX_RIVALS.map((rival) =>
      createScaledRival(difficulty, {
        id: rival.id,
        name: rival.name,
        baseCash: SETTINGS.startingMoney,
      }),
    );
  }
  return def.rivals.map((rival) =>
    createScaledRival(difficulty, {
      id: rival.id,
      name: rival.name,
      baseCash: rival.startingCash,
      startingDebt: rival.startingDebt ?? 0,
    }),
  );
}

// Join every selected goal definition with its measured value from the scenario run.
function buildGoals(def: ScenarioDef, run: ScenarioRunState): LiveScenarioGoal[] {
  const progress = new Map(run.goals.map((goal) => [goal.id, goal]));
  return def.goals.map((goal) => {
    const current = progress.get(goal.id);
    return {
      id: goal.id,
      name: goal.name,
      description: goal.description ?? '',
      type: goal.type,
      stat: goal.stat ?? null,
      target: goal.target,
      value: current ? current.value : 0,
      complete: current ? current.complete : false,
      completedAtTick: current ? current.completedAtTick : null,
    };
  });
}

/**
 * Start a live game from a scenario or sandbox with the chosen map size, seed and
 * difficulty. Creates the rivals for the scenario (or the default sandbox rivals), attaches
 * the rivals, market state and difficulty to the game state and returns the complete setup
 * with the real goal and difficulty numbers. Map size and seed default to the scenario
 * definition values. The same choices always produce the same plain JSON setup.
 */
export function startLiveScenario(input: LiveScenarioInput = {}): LiveScenarioSetup {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('Live scenario input must be an object.');
  }
  const scenarioId = normalizeScenarioId(input.scenarioId);
  const difficulty = normalizeDifficulty(input.difficulty);
  const baseDef = findScenarioDef(scenarioId);
  if (!baseDef) throw new Error(`Unknown scenario: ${scenarioId}.`);
  const mapSize = normalizeMapSize(input.mapSize, baseDef.mapSize);
  const seed = normalizeSeed(input.seed, baseDef.seed);
  // Definition copy with the chosen start: goals, money, unlocks and rivals stay as authored.
  const def: ScenarioDef = { ...baseDef, mapSize, seed };

  const base = setupScenario(def);
  const rivals = buildRivals(def, difficulty);
  const world = attachRivalWorld(base.state, rivals, difficulty);
  const run = base.state.scenarioRun;
  if (!run) throw new Error(`Scenario ${scenarioId} did not create a scenario run.`);
  return {
    scenarioId: def.id,
    scenarioName: def.name,
    description: def.description,
    mapSize: def.mapSize,
    seed: def.seed,
    startMoney: def.startMoney,
    deadlineDays: def.deadlineDays ?? null,
    goals: buildGoals(def, run),
    difficultyProfile: getDifficultyProfile(difficulty),
    state: base.state,
    rivals: world.rivals,
    market: world.market,
    difficulty: world.difficulty,
    run,
  };
}

/** Start a live sandbox game with the default sandbox rivals and the chosen difficulty. */
export function startLiveSandbox(
  difficulty: DifficultyLevel = DEFAULT_LIVE_DIFFICULTY,
): LiveScenarioSetup {
  return startLiveScenario({ scenarioId: SANDBOX_SCENARIO_ID, difficulty });
}
