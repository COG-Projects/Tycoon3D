// Three Stage 2 scenario definitions (RIV-007). Plain TypeScript data, no Three.js.
// All fields follow the RIV-006 scenario definition contract in ./framework.ts, so
// validateScenarioDef / setupScenario work on every entry without special cases.
//
// The three scenarios have distinct starts and clear win conditions:
// - First Network: solo start, low cash, buy one vehicle, open one route and finish one
//   delivery. Goals: routes >= 1, vehicles >= 1, deliveries >= 1.
// - Town Supply: mid cash with one rival. Goals: 2 routes, 2 vehicles and 12 deliveries
//   before the 80-day deadline.
// - Industry Chain: large map and high cash with two rivals. Goals: $160,000 cash,
//   3 routes, 4 vehicles and 24 deliveries before the 120-day deadline.

import type { ScenarioDef } from './framework';

export const SCENARIO_IDS = ['first-network', 'town-supply', 'industry-chain'] as const;
export type ScenarioId = (typeof SCENARIO_IDS)[number];

export const SCENARIO_COUNT = 3;

/** First Network: the easy solo start that teaches buying, routes and delivery. */
export const FIRST_NETWORK_SCENARIO: ScenarioDef = {
  id: 'first-network',
  name: 'First Network',
  description:
    'Start solo with a small budget. Buy your first vehicle, open your first route and finish one delivery to build your first network.',
  startMoney: 45_000,
  mapSize: 128,
  seed: 10_101,
  goals: [
    { id: 'first-route', name: 'Open your first route', type: 'routes', target: 1 },
    { id: 'first-vehicle', name: 'Buy your first vehicle', type: 'vehicles', target: 1 },
    {
      id: 'first-delivery',
      name: 'Complete one delivery',
      description: 'Deliver cargo once to any town or industry customer.',
      type: 'stat',
      stat: 'deliveries',
      target: 1,
    },
  ],
  rivals: [],
  unlocks: {
    unlockedTypeIds: ['box_truck'],
  },
  deadlineDays: 40,
};

/** Town Supply: keep towns stocked with two routes and steady deliveries. */
export const TOWN_SUPPLY_SCENARIO: ScenarioDef = {
  id: 'town-supply',
  name: 'Town Supply',
  description:
    'Keep towns stocked with food, goods and fuel. Run two town routes with two vehicles and complete 12 deliveries before the deadline.',
  startMoney: 75_000,
  mapSize: 128,
  seed: 20_202,
  goals: [
    {
      id: 'supply-deliveries',
      name: 'Supply towns with 12 deliveries',
      description: 'Deliver town demand cargo such as food, goods, fuel or mail.',
      type: 'stat',
      stat: 'deliveries',
      target: 12,
    },
    { id: 'supply-routes', name: 'Run two town routes', type: 'routes', target: 2 },
    { id: 'supply-vehicles', name: 'Run two vehicles', type: 'vehicles', target: 2 },
  ],
  rivals: [{ id: 2, name: 'Market Freight', startingCash: 60_000 }],
  unlocks: {
    unlockedTypeIds: ['box_truck'],
  },
  deadlineDays: 80,
};

/** Industry Chain: connect producers, processors and consumers on a larger map. */
export const INDUSTRY_CHAIN_SCENARIO: ScenarioDef = {
  id: 'industry-chain',
  name: 'Industry Chain',
  description:
    'Connect producers, processors and towns into a full industry chain. Reach $160,000 cash with three routes, four vehicles and 24 deliveries before the deadline.',
  startMoney: 125_000,
  mapSize: 256,
  seed: 30_303,
  goals: [
    {
      id: 'chain-cash',
      name: 'Reach $160,000 cash',
      description: 'Grow company cash to $160,000 or more.',
      type: 'cash',
      target: 160_000,
    },
    {
      id: 'chain-deliveries',
      name: 'Complete 24 industry deliveries',
      description: 'Deliver cargo along producer, processor and consumer lanes.',
      type: 'stat',
      stat: 'deliveries',
      target: 24,
    },
    { id: 'chain-routes', name: 'Run three routes', type: 'routes', target: 3 },
    { id: 'chain-vehicles', name: 'Run four vehicles', type: 'vehicles', target: 4 },
  ],
  rivals: [
    { id: 2, name: 'Foundry Line', startingCash: 110_000, startingDebt: 10_000 },
    { id: 3, name: 'Steel & Rail', startingCash: 130_000 },
  ],
  unlocks: {
    unlockedTypeIds: ['box_truck'],
    milestones: { deliveries: 0 },
  },
  deadlineDays: 120,
};

/** The three scenarios in display order. */
export const THREE_SCENARIOS: readonly ScenarioDef[] = Object.freeze([
  FIRST_NETWORK_SCENARIO,
  TOWN_SUPPLY_SCENARIO,
  INDUSTRY_CHAIN_SCENARIO,
]);

const SCENARIOS_BY_ID: Readonly<Record<ScenarioId, ScenarioDef>> = Object.freeze({
  'first-network': FIRST_NETWORK_SCENARIO,
  'town-supply': TOWN_SUPPLY_SCENARIO,
  'industry-chain': INDUSTRY_CHAIN_SCENARIO,
});

/** Look up a scenario definition by id. Throws for an unknown id. */
export function getScenarioDef(id: string): ScenarioDef {
  if (typeof id !== 'string' || id.length === 0) {
    throw new Error('Scenario id must be a non-empty string.');
  }
  const def = (SCENARIOS_BY_ID as Readonly<Record<string, ScenarioDef>>)[id];
  if (!def) throw new Error(`Unknown scenario: ${id}.`);
  return def;
}
