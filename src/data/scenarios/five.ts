// Five Stage 3 scenario definitions plus sandbox (RIV-008). Plain TypeScript data, no
// Three.js. All fields follow the RIV-006 scenario definition contract in ./framework.ts.
//
// Each scenario has a distinct start, goal and rival setup:
// - Coastal Trade: medium cash, one rival, deliveries and routes on a 128 map.
// - Mountain Pass: tight cash, two rivals, vehicles and routes through hills.
// - River Basin: large 256 map, one rival, cash and delivery goals.
// - Desert Crossing: medium cash, two rivals, four vehicles and three routes.
// - Island Hopping: high cash, two rivals, five vehicles on a 256 map.
// - Sandbox: very high cash, no rivals, no deadline and a single long-term cash goal.

import type { ScenarioDef } from './framework';

export const FIVE_SCENARIO_IDS = [
  'coastal-trade',
  'mountain-pass',
  'river-basin',
  'desert-crossing',
  'island-hopping',
] as const;
export type FiveScenarioId = (typeof FIVE_SCENARIO_IDS)[number];

export const SANDBOX_SCENARIO_ID = 'sandbox' as const;
export type SandboxScenarioId = typeof SANDBOX_SCENARIO_ID;

export const FIVE_PLUS_SANDBOX_IDS = [
  ...FIVE_SCENARIO_IDS,
  SANDBOX_SCENARIO_ID,
] as const;
export type FivePlusSandboxId = (typeof FIVE_PLUS_SANDBOX_IDS)[number];

export const FIVE_SCENARIO_COUNT = 5;
export const FIVE_PLUS_SANDBOX_COUNT = 6;

/** Coastal Trade: a balanced 128-map route and delivery scenario. */
export const COASTAL_TRADE_SCENARIO: ScenarioDef = {
  id: 'coastal-trade',
  name: 'Coastal Trade',
  description:
    'Build a coastal freight network. Move cargo between harbour towns, open two routes and complete 15 deliveries before the deadline.',
  startMoney: 65_000,
  mapSize: 128,
  seed: 40_404,
  goals: [
    {
      id: 'coastal-deliveries',
      name: 'Complete 15 deliveries',
      description: 'Deliver cargo along coastal lanes.',
      type: 'stat',
      stat: 'deliveries',
      target: 15,
    },
    { id: 'coastal-routes', name: 'Open two routes', type: 'routes', target: 2 },
  ],
  rivals: [{ id: 2, name: 'Harbour Haul', startingCash: 55_000 }],
  unlocks: { unlockedTypeIds: ['box_truck'] },
  deadlineDays: 50,
};

/** Mountain Pass: tight cash and two rivals, with an emphasis on vehicles. */
export const MOUNTAIN_PASS_SCENARIO: ScenarioDef = {
  id: 'mountain-pass',
  name: 'Mountain Pass',
  description:
    'Climb through mountain passes with a tight budget. Run three vehicles and two routes while two rivals compete for the same cargo.',
  startMoney: 55_000,
  mapSize: 128,
  seed: 50_505,
  goals: [
    {
      id: 'mountain-deliveries',
      name: 'Complete 10 deliveries',
      description: 'Deliver cargo over mountain routes.',
      type: 'stat',
      stat: 'deliveries',
      target: 10,
    },
    { id: 'mountain-routes', name: 'Open two routes', type: 'routes', target: 2 },
    { id: 'mountain-vehicles', name: 'Run three vehicles', type: 'vehicles', target: 3 },
  ],
  rivals: [
    { id: 2, name: 'Peak Freight', startingCash: 50_000 },
    { id: 3, name: 'Alpine Rail', startingCash: 60_000, startingDebt: 5_000 },
  ],
  unlocks: { unlockedTypeIds: ['box_truck'] },
  deadlineDays: 70,
};

/** River Basin: a larger map with cash and delivery goals. */
export const RIVER_BASIN_SCENARIO: ScenarioDef = {
  id: 'river-basin',
  name: 'River Basin',
  description:
    'Connect river towns and industries on a larger map. Reach $120,000 cash, complete 18 deliveries and open three routes.',
  startMoney: 90_000,
  mapSize: 256,
  seed: 60_606,
  goals: [
    {
      id: 'river-cash',
      name: 'Reach $120,000 cash',
      description: 'Grow company cash to $120,000 or more.',
      type: 'cash',
      target: 120_000,
    },
    {
      id: 'river-deliveries',
      name: 'Complete 18 deliveries',
      description: 'Deliver cargo along river lanes.',
      type: 'stat',
      stat: 'deliveries',
      target: 18,
    },
    { id: 'river-routes', name: 'Open three routes', type: 'routes', target: 3 },
  ],
  rivals: [{ id: 2, name: 'River Line', startingCash: 80_000 }],
  unlocks: { unlockedTypeIds: ['box_truck'] },
  deadlineDays: 90,
};

/** Desert Crossing: medium cash, two rivals and a focus on fleet size. */
export const DESERT_CROSSING_SCENARIO: ScenarioDef = {
  id: 'desert-crossing',
  name: 'Desert Crossing',
  description:
    'Cross the desert with a medium budget. Run four vehicles and three routes while two rivals race for the same contracts.',
  startMoney: 70_000,
  mapSize: 128,
  seed: 70_707,
  goals: [
    {
      id: 'desert-deliveries',
      name: 'Complete 14 deliveries',
      description: 'Deliver cargo across the desert.',
      type: 'stat',
      stat: 'deliveries',
      target: 14,
    },
    { id: 'desert-routes', name: 'Open three routes', type: 'routes', target: 3 },
    { id: 'desert-vehicles', name: 'Run four vehicles', type: 'vehicles', target: 4 },
  ],
  rivals: [
    { id: 2, name: 'Dune Freight', startingCash: 65_000 },
    { id: 3, name: 'Sand Rail', startingCash: 75_000, startingDebt: 5_000 },
  ],
  unlocks: { unlockedTypeIds: ['box_truck'] },
  deadlineDays: 60,
};

/** Island Hopping: high cash, two rivals and a five-vehicle fleet on a 256 map. */
export const ISLAND_HOPPING_SCENARIO: ScenarioDef = {
  id: 'island-hopping',
  name: 'Island Hopping',
  description:
    'Hop between islands on a large map. Reach $150,000 cash, complete 20 deliveries and run five vehicles before the deadline.',
  startMoney: 100_000,
  mapSize: 256,
  seed: 80_808,
  goals: [
    {
      id: 'island-cash',
      name: 'Reach $150,000 cash',
      description: 'Grow company cash to $150,000 or more.',
      type: 'cash',
      target: 150_000,
    },
    {
      id: 'island-deliveries',
      name: 'Complete 20 deliveries',
      description: 'Deliver cargo between islands.',
      type: 'stat',
      stat: 'deliveries',
      target: 20,
    },
    { id: 'island-vehicles', name: 'Run five vehicles', type: 'vehicles', target: 5 },
  ],
  rivals: [
    { id: 2, name: 'Island Line', startingCash: 90_000 },
    { id: 3, name: 'Sea Freight', startingCash: 95_000 },
  ],
  unlocks: { unlockedTypeIds: ['box_truck'] },
  deadlineDays: 100,
};

/** Sandbox: very high starting cash, no rivals, no deadline and one long-term cash goal. */
export const SANDBOX_SCENARIO: ScenarioDef = {
  id: 'sandbox',
  name: 'Sandbox',
  description:
    'A free-play sandbox with very high starting cash, no rivals and no deadline. Build any network you like and chase a long-term cash goal.',
  startMoney: 250_000,
  mapSize: 256,
  seed: 90_909,
  goals: [
    {
      id: 'sandbox-cash',
      name: 'Reach $1,000,000 cash',
      description: 'Grow company cash to $1,000,000 or more.',
      type: 'cash',
      target: 1_000_000,
    },
  ],
  rivals: [],
  unlocks: { unlockedTypeIds: ['box_truck'] },
};

/** The five scenarios in display order. */
export const FIVE_SCENARIOS: readonly ScenarioDef[] = Object.freeze([
  COASTAL_TRADE_SCENARIO,
  MOUNTAIN_PASS_SCENARIO,
  RIVER_BASIN_SCENARIO,
  DESERT_CROSSING_SCENARIO,
  ISLAND_HOPPING_SCENARIO,
]);

/** The five scenarios plus the sandbox in display order. */
export const FIVE_PLUS_SANDBOX_SCENARIOS: readonly ScenarioDef[] = Object.freeze([
  ...FIVE_SCENARIOS,
  SANDBOX_SCENARIO,
]);

const SCENARIOS_BY_ID: Readonly<Record<FivePlusSandboxId, ScenarioDef>> = Object.freeze({
  'coastal-trade': COASTAL_TRADE_SCENARIO,
  'mountain-pass': MOUNTAIN_PASS_SCENARIO,
  'river-basin': RIVER_BASIN_SCENARIO,
  'desert-crossing': DESERT_CROSSING_SCENARIO,
  'island-hopping': ISLAND_HOPPING_SCENARIO,
  sandbox: SANDBOX_SCENARIO,
});

/** Look up one of the five scenarios or the sandbox by id. Throws for an unknown id. */
export function getFiveScenarioDef(id: string): ScenarioDef {
  if (typeof id !== 'string' || id.length === 0) {
    throw new Error('Scenario id must be a non-empty string.');
  }
  const def = (SCENARIOS_BY_ID as Readonly<Record<string, ScenarioDef>>)[id];
  if (!def) throw new Error(`Unknown scenario: ${id}.`);
  return def;
}
