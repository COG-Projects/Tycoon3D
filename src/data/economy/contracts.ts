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
    description: 'Deliver 40 units of grain to prove the company can keep a promise.',
    goal: 'cargo',
    cargo: 'grain',
    amount: 40,
    deadlineDays: 15,
    reward: 2_500,
    unlock: null,
  },
  {
    id: 'fuel_run',
    name: 'Fuel Run',
    description: 'Deliver 120 units of fuel to open the Fuel Tanker.',
    goal: 'cargo',
    cargo: 'fuel',
    amount: 120,
    deadlineDays: 20,
    reward: 6_000,
    unlock: 'fuel_tanker',
  },
  {
    id: 'chem_run',
    name: 'Chem Run',
    description: 'Deliver 100 units of chemicals to open the Chem Tanker.',
    goal: 'cargo',
    cargo: 'chemicals',
    amount: 100,
    deadlineDays: 25,
    reward: 9_000,
    unlock: 'chem_tanker',
  },
  {
    id: 'clean_fuel',
    name: 'Clean Fuel',
    description: 'Deliver 200 units of fuel to open the E-Tanker.',
    goal: 'cargo',
    cargo: 'fuel',
    amount: 200,
    deadlineDays: 30,
    reward: 14_000,
    unlock: 'e_tanker',
  },
  {
    id: 'rail_haul',
    name: 'Rail Haul',
    description: 'Move 200 cargo units by train.',
    goal: 'rail_units',
    cargo: null,
    amount: 200,
    deadlineDays: 30,
    reward: 5_000,
    unlock: null,
  },
  {
    id: 'sea_delivery',
    name: 'Sea Delivery',
    description: 'Complete 15 deliveries by boat.',
    goal: 'sea_deliveries',
    cargo: null,
    amount: 15,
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
