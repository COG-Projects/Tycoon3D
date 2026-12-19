// Live new-game setup from scenarios and sandbox (RIV-012). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// startLiveScenario builds a complete live start:
// - the world, start money, unlocks and scenario run come from setupScenario (RIV-006);
// - rival companies come from the scenario definition and are scaled by difficulty with
//   the RIV-009 rule (starting cash multiplier only; costs and rules stay the same);
// - the sandbox uses the default sandbox rivals because its definition has none;
// - the chosen difficulty, rivals and market state are attached to the game state as
//   optional root fields so they round-trip through save and load;
// - the market starts with the player company plus every rival.
//
// The setup is deterministic: the same id and difficulty always give the same state.

import type { DifficultyLevel } from '../../data/economy/difficulty';
import { SETTINGS } from '../../data/settings';
import { SANDBOX_SCENARIO_ID } from '../../data/scenarios/five';
import type { ScenarioDef } from '../../data/scenarios/framework';
import { isDifficultyLevel } from '../economy/difficulty';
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
}

export interface LiveScenarioSetup extends RivalWorldSetup {
  scenarioId: string;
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

/**
 * Start a live game from a scenario or sandbox with the chosen difficulty. Creates the
 * rival companies for the scenario (or the default sandbox rivals), attaches the rivals,
 * market state and difficulty to the game state and returns the complete setup.
 * The same id and difficulty always produce the same plain JSON setup.
 */
export function startLiveScenario(input: LiveScenarioInput = {}): LiveScenarioSetup {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('Live scenario input must be an object.');
  }
  const scenarioId = normalizeScenarioId(input.scenarioId);
  const difficulty = normalizeDifficulty(input.difficulty);
  const def = findScenarioDef(scenarioId);
  if (!def) throw new Error(`Unknown scenario: ${scenarioId}.`);

  const base = setupScenario(def);
  const rivals = buildRivals(def, difficulty);
  const world = attachRivalWorld(base.state, rivals, difficulty);
  const run = base.state.scenarioRun;
  if (!run) throw new Error(`Scenario ${scenarioId} did not create a scenario run.`);
  return {
    scenarioId: def.id,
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
