// Contract definitions for the economy lane. Plain TypeScript data, no Three.js.
//
// docs/GAME_DESIGN.md section 7: contracts are delivery goals with rewards, deadlines and
// optional vehicle unlocks. FLT-015 section 12 adds mode-specific goals: rail units and
// sea deliveries. A contract has one goal:
// - cargo: deliver `amount` units of one cargo type, by any transport.
// - rail_units: move `amount` cargo units by train.
// - sea_deliveries: complete `amount` deliveries by boat.
//
// `unlock` names the vehicle type that opens when the contract completes. The vehicle
// unlock rules also check the contract ID in UnlockState.completedContracts.
//
// ECO-014 tuning: one game day lasts 20 ticks = 2 seconds at 1x speed. A standard map
// places one of each industry type, so one farm makes 1.5 grain/day, and one oil well
// (1.5 crude oil/day) feeds one refinery (0.75 batches/day -> 0.75 fuel + 0.75 chemicals/day).
// Goals and deadlines fit those live rates and the 2-second day:
// - starter_contract: 3 grain; one small truck (4.4 tiles/day at 1x) reaches a farm->mill
//   stop up to ~63 tiles away inside 15 days. On the standard map, 46-63 tile farm->mill
//   routes deliver the first 3 units on days 10-14, inside the deadline.
// - fuel_run: 80 fuel takes ~107 days of refinery output; 150 days. The goal stays above
//   60 units so the ECO-010 partial-progress check (60 units) stays incomplete.
// - chem_run: 12 chemicals takes ~16 days of by-product output; 60 days.
// - clean_fuel: 24 fuel takes ~32 days; 90 days.
// - rail_haul: 40 units is two 20-unit wagon loads; 30 days.
// - sea_delivery: 5 boat stops that sell cargo; 30 days.

export const CONTRACT_GOALS = ['cargo', 'rail_units', 'sea_deliveries'] as const;
export type ContractGoal = (typeof CONTRACT_GOALS)[number];

export interface ContractDefinition {
  id: string;
  name: string;
  description: string;
  goal: ContractGoal;
  // Cargo type ID for cargo goals. Null for mode-specific goals.
  cargo: string | null;
  // Units for cargo and rail_units goals. Delivery count for sea_deliveries goals.
  amount: number;
  // Days from acceptance until the contract expires.
  deadlineDays: number;
  // Cash paid on completion.
  reward: number;
  // Vehicle type ID unlocked on completion, or null.
  unlock: string | null;
}

export const CONTRACT_DEFINITIONS: readonly ContractDefinition[] = [
  {
    id: 'starter_contract',
    name: 'First Grain Run',
    description: 'Deliver 3 units of grain to prove the company can keep a promise.',
    goal: 'cargo',
    cargo: 'grain',
    amount: 3,
    deadlineDays: 15,
    reward: 2_500,
    unlock: null,
  },
  {
    id: 'fuel_run',
    name: 'Fuel Run',
    description: 'Deliver 80 units of fuel to open the Fuel Tanker.',
    goal: 'cargo',
    cargo: 'fuel',
    amount: 80,
    deadlineDays: 150,
    reward: 6_000,
    unlock: 'fuel_tanker',
  },
  {
    id: 'chem_run',
    name: 'Chem Run',
    description: 'Deliver 12 units of chemicals to open the Chem Tanker.',
    goal: 'cargo',
    cargo: 'chemicals',
    amount: 12,
    deadlineDays: 60,
    reward: 9_000,
    unlock: 'chem_tanker',
  },
  {
    id: 'clean_fuel',
    name: 'Clean Fuel',
    description: 'Deliver 24 units of fuel to open the E-Tanker.',
    goal: 'cargo',
    cargo: 'fuel',
    amount: 24,
    deadlineDays: 90,
    reward: 14_000,
    unlock: 'e_tanker',
  },
  {
    id: 'rail_haul',
    name: 'Rail Haul',
    description: 'Move 40 cargo units by train.',
    goal: 'rail_units',
    cargo: null,
    amount: 40,
    deadlineDays: 30,
    reward: 5_000,
    unlock: null,
  },
  {
    id: 'sea_delivery',
    name: 'Sea Delivery',
    description: 'Complete 5 deliveries by boat.',
    goal: 'sea_deliveries',
    cargo: null,
    amount: 5,
    deadlineDays: 30,
    reward: 7_000,
    unlock: null,
  },
];

export function getContractDefinition(id: string): ContractDefinition {
  const definition = CONTRACT_DEFINITIONS.find((contract) => contract.id === id);
  if (!definition) throw new Error(`Unknown contract: ${id}`);
  return definition;
}
