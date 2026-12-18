import { STAGE1_VEHICLE_TYPES } from './stage1';
import { STAGE2_VEHICLE_TYPES } from './stage2';
import type { TruckVehicleType } from './types';

// Stage 3 truck roster: the final 4 electric trucks bring the truck roster to 24 types across
// 6 classes and 4 eras. Stats, costs, eras, intro years and unlock conditions match
// docs/GAME_DESIGN.md section 4.
// All four are Era 4 E-series electric variants: e_tipper, e_tanker, e_reefer and e_hauler.
// Plain TypeScript data, no Three.js imports.
export const STAGE3_VEHICLE_TYPES: readonly TruckVehicleType[] = [
  {
    id: 'e_tipper',
    name: 'E-Tipper',
    description: 'An electric tipper for quiet, steep bulk runs with low running cost.',
    transport: 'truck',
    vehicleClass: 'tipper',
    era: 4,
    introYear: 2015,
    purchaseCost: 21_000,
    runningCostPerDay: 3.4,
    speedTilesPerSec: 2.5,
    capacity: 26,
    hill: 5,
    reliability: 0.92,
    cargoClasses: ['bulk'],
    cabColor: 0x1f8f6a,
    boxColor: 0xd9e8df,
    unlock: {
      starter: false,
      year: 2015,
      milestones: [{ stat: 'unitsByCargoClass.bulk', atLeast: 200 }],
      contract: null,
    },
  },
  {
    id: 'e_tanker',
    name: 'E-Tanker',
    description: 'An electric tanker for clean liquid hauls with strong hill power.',
    transport: 'truck',
    vehicleClass: 'tanker',
    era: 4,
    introYear: 2015,
    purchaseCost: 23_000,
    runningCostPerDay: 3.6,
    speedTilesPerSec: 2.7,
    capacity: 24,
    hill: 5,
    reliability: 0.91,
    cargoClasses: ['liquid'],
    cabColor: 0x2b6f8f,
    boxColor: 0xe3edf2,
    unlock: {
      starter: false,
      year: 2015,
      milestones: [],
      contract: 'clean_fuel',
    },
  },
  {
    id: 'e_reefer',
    name: 'E-Reefer',
    description: 'An electric reefer that holds deep cold across long late-era routes.',
    transport: 'truck',
    vehicleClass: 'reefer',
    era: 4,
    introYear: 2015,
    purchaseCost: 24_000,
    runningCostPerDay: 3.8,
    speedTilesPerSec: 3,
    capacity: 24,
    hill: 5,
    reliability: 0.93,
    cargoClasses: ['chilled'],
    cabColor: 0x1f7f9c,
    boxColor: 0xf2fafc,
    unlock: {
      starter: false,
      year: 2015,
      milestones: [{ stat: 'deliveries', atLeast: 80 }],
      contract: null,
    },
  },
  {
    id: 'e_hauler',
    name: 'E-Hauler',
    description: 'A flagship electric articulated hauler for the largest late-era loads.',
    transport: 'truck',
    vehicleClass: 'articulated',
    era: 4,
    introYear: 2015,
    purchaseCost: 34_000,
    runningCostPerDay: 5.5,
    speedTilesPerSec: 2.5,
    capacity: 40,
    hill: 5,
    reliability: 0.9,
    cargoClasses: ['general', 'heavy'],
    cabColor: 0x3a7d5c,
    boxColor: 0xe8e4d8,
    unlock: {
      starter: false,
      year: 2015,
      milestones: [
        { stat: 'ownedByTransport.truck', atLeast: 40 },
        { stat: 'companyValue', atLeast: 500_000 },
      ],
      contract: null,
    },
  },
];

// All 24 truck types in roster order: 12 Stage 1 + 8 Stage 2 + 4 Stage 3.
export const ALL_TRUCK_TYPES: readonly TruckVehicleType[] = [
  ...STAGE1_VEHICLE_TYPES,
  ...STAGE2_VEHICLE_TYPES,
  ...STAGE3_VEHICLE_TYPES,
];
