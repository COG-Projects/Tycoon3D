// Five Stage 3 scenarios plus sandbox (RIV-008). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// These scenarios reuse the RIV-006 scenario framework and add no new rules. Setup and
// goal tracking work through setupScenario, refreshScenarioState and updateScenarioRun.

import {
  FIVE_PLUS_SANDBOX_COUNT,
  FIVE_PLUS_SANDBOX_IDS,
  FIVE_PLUS_SANDBOX_SCENARIOS,
  FIVE_SCENARIO_COUNT,
  FIVE_SCENARIO_IDS,
  FIVE_SCENARIOS,
  SANDBOX_SCENARIO,
  SANDBOX_SCENARIO_ID,
  getFiveScenarioDef,
  type FivePlusSandboxId,
} from '../../data/scenarios/five';
import {
  refreshScenarioState,
  setupScenario,
  validateScenarioDef,
  validateScenarioRun,
  type ScenarioRunState,
  type ScenarioSetup,
} from './framework';

export {
  FIVE_PLUS_SANDBOX_COUNT,
  FIVE_PLUS_SANDBOX_IDS,
  FIVE_PLUS_SANDBOX_SCENARIOS,
  FIVE_SCENARIO_COUNT,
  FIVE_SCENARIO_IDS,
  FIVE_SCENARIOS,
  SANDBOX_SCENARIO,
  SANDBOX_SCENARIO_ID,
  getFiveScenarioDef,
};
export type { FivePlusSandboxId };

/** Set up one of the five scenarios or the sandbox by id. */
export function setupFiveScenario(id: string): ScenarioSetup {
  return setupScenario(getFiveScenarioDef(id));
}

/** Refresh the scenario run stored on a game state for one of these scenarios. */
export function refreshFiveScenarioState(id: string, state: Parameters<typeof refreshScenarioState>[1]): ScenarioRunState {
  return refreshScenarioState(getFiveScenarioDef(id), state);
}

/** Validate one of the five scenario definitions or the sandbox definition. */
export function validateFiveScenarioDef(def: unknown): string[] {
  return validateScenarioDef(def);
}

/** Validate a scenario run for one of these scenarios. */
export function validateFiveScenarioRun(raw: unknown): string[] {
  return validateScenarioRun(raw);
}

export type { ScenarioDef } from '../../data/scenarios/framework';
export type { ScenarioRunState, ScenarioSetup };
