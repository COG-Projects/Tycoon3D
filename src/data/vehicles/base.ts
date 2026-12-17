import type { VehicleType } from './types';

// Starter vehicle data for the registry.
// The rest of the 24-truck roster arrives with VEH-001, VEH-010 and VEH-011. Train, plane and boat
// rosters arrive with their own cards (FLT-015 VEH-013 to VEH-016).
// Stats for small_truck match the live src/data/truckTypes.ts entry and docs/GAME_DESIGN.md.
export const BASE_VEHICLE_TYPES: readonly VehicleType[] = [
  {
    id: 'small_truck',
    name: 'Small Truck',
    description: 'A cheap, sturdy truck for short routes.',
    transport: 'truck',
    vehicleClass: 'box',
    era: 1,
    introYear: 2000,
    purchaseCost: 3_000,
    runningCostPerDay: 2,
    speedTilesPerSec: 2.2,
    capacity: 10,
    hill: 2,
    reliability: 0.9,
    // The starter keeps every Stage 0 chain (grain, flour, bread, logs, planks, furniture) playable.
    cargoClasses: ['general', 'bulk', 'chilled'],
    cabColor: 0xd6493a,
    boxColor: 0xf1ede2,
    unlock: { starter: true, year: null, milestones: [], contract: null },
  },
];
