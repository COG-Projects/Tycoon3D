// Scenario definition data contract (RIV-006). Plain TypeScript data, no Three.js.
// Scenarios describe a complete start: start money, map size, seed, goals, rivals and
// unlocks. Scenario content cards (RIV-007, RIV-008) add definitions that use these types;
// src/sim/scenarios/framework.ts validates definitions, builds the start state and tracks
// goals. All fields are plain JSON data so definitions and run state can be saved.

import type { MapSizeSetting } from '../settings';

/** Goal kinds the scenario framework can measure from the live game state. */
export const SCENARIO_GOAL_TYPES = ['cash', 'stat', 'routes', 'vehicles'] as const;
export type ScenarioGoalType = (typeof SCENARIO_GOAL_TYPES)[number];

export interface ScenarioGoalDef {
  id: string;
  name: string;
  description?: string;
  type: ScenarioGoalType;
  /** Target value the player must reach. Positive whole number. */
  target: number;
  /** Company stat key for type 'stat', for example 'deliveries'. Required for 'stat'. */
  stat?: string;
}

export interface ScenarioRivalDef {
  /** Stable rival company id, positive and unique within the scenario. */
  id: number;
  name: string;
  /** Rival starting cash in whole dollars, zero or more. */
  startingCash: number;
  /** Rival starting loan debt in whole dollars, zero or more. Default 0. */
  startingDebt?: number;
}

export interface ScenarioUnlocksDef {
  /** Vehicle type ids available from the start of the scenario. */
  unlockedTypeIds?: readonly string[];
  /** Milestone counters granted at scenario start, keyed by stat id. */
  milestones?: Readonly<Record<string, number>>;
  /** Contract ids already marked complete at scenario start. */
  completedContracts?: readonly string[];
}

export interface ScenarioDef {
  id: string;
  name: string;
  description: string;
  /** Player starting cash in whole dollars, zero or more. */
  startMoney: number;
  /** Map size: 128 or 256. The seed generates the same world for this size every time. */
  mapSize: MapSizeSetting;
  /** Deterministic world seed, an unsigned 32-bit whole number. */
  seed: number;
  /** Goals that must all be complete to win. At least one goal is required. */
  goals: readonly ScenarioGoalDef[];
  /** Rival companies at scenario start. May be empty for a solo scenario. */
  rivals: readonly ScenarioRivalDef[];
  /** Starting vehicle unlocks, milestones and completed contracts. */
  unlocks: ScenarioUnlocksDef;
  /** Optional time limit in game days. If it passes before all goals are met, the player loses. */
  deadlineDays?: number;
}
