import { describe, expect, test } from 'bun:test';
import { TRUCK_TYPES } from '../../src/data/truckTypes';
import { BASE_VEHICLE_TYPES } from '../../src/data/vehicles/base';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import {
  CARGO_CLASSES,
  TRUCK_CLASSES,
  VEHICLE_CLASSES,
  VEHICLE_ERAS,
  isTruckVehicleType,
  type TruckClass,
  type TruckVehicleType,
} from '../../src/data/vehicles/types';
import { createVehicleRegistry, getVehicleType } from '../../src/sim/unlocks/registry';

interface ExpectedTruck {
  id: string;
  name: string;
  vehicleClass: TruckClass;
  era: 1 | 2 | 3;
  introYear: number;
  purchaseCost: number;
  capacity: number;
  speedTilesPerSec: number;
  hill: 1 | 2 | 3 | 4 | 5;
  runningCostPerDay: number;
  reliability: number;
  starter: boolean;
  year: number | null;
  milestones: { stat: string; atLeast: number }[];
  contract: string | null;
}

// Exact Stage 1 roster from docs/GAME_DESIGN.md section 4 (12 types, 5 classes, 3 eras).
const EXPECTED: ExpectedTruck[] = [
  {
    id: 'small_truck',
    name: 'Small Truck',
    vehicleClass: 'box',
    era: 1,
    introYear: 2000,
    purchaseCost: 3_000,
    capacity: 10,
    speedTilesPerSec: 2.2,
    hill: 2,
    runningCostPerDay: 2,
    reliability: 0.9,
    starter: true,
    year: null,
    milestones: [],
    contract: null,
  },
  {
    id: 'city_van',
    name: 'City Van',
    vehicleClass: 'van',
    era: 1,
    introYear: 2000,
    purchaseCost: 2_600,
    capacity: 8,
    speedTilesPerSec: 2.8,
    hill: 2,
    runningCostPerDay: 1.5,
    reliability: 0.92,
    starter: false,
    year: 2000,
    milestones: [{ stat: 'deliveries', atLeast: 1 }],
    contract: null,
  },
  {
    id: 'mini_tipper',
    name: 'Mini Tipper',
    vehicleClass: 'tipper',
    era: 1,
    introYear: 2000,
    purchaseCost: 3_400,
    capacity: 9,
    speedTilesPerSec: 1.9,
    hill: 2,
    runningCostPerDay: 2.2,
    reliability: 0.88,
    starter: false,
    year: 2000,
    milestones: [{ stat: 'unitsByCargoClass.bulk', atLeast: 20 }],
    contract: null,
  },
  {
    id: 'farm_tanker',
    name: 'Farm Tanker',
    vehicleClass: 'tanker',
    era: 1,
    introYear: 2000,
    purchaseCost: 3_800,
    capacity: 8,
    speedTilesPerSec: 2,
    hill: 2,
    runningCostPerDay: 2.4,
    reliability: 0.87,
    starter: false,
    year: 2000,
    milestones: [{ stat: 'deliveries', atLeast: 5 }],
    contract: null,
  },
  {
    id: 'ice_van',
    name: 'Ice Van',
    vehicleClass: 'reefer',
    era: 1,
    introYear: 2001,
    purchaseCost: 4_000,
    capacity: 8,
    speedTilesPerSec: 2.3,
    hill: 2,
    runningCostPerDay: 2.5,
    reliability: 0.88,
    starter: false,
    year: 2001,
    milestones: [{ stat: 'deliveries', atLeast: 10 }],
    contract: null,
  },
  {
    id: 'courier_van',
    name: 'Courier Van',
    vehicleClass: 'van',
    era: 2,
    introYear: 2005,
    purchaseCost: 5_200,
    capacity: 12,
    speedTilesPerSec: 3.1,
    hill: 3,
    runningCostPerDay: 2.6,
    reliability: 0.92,
    starter: false,
    year: 2005,
    milestones: [{ stat: 'deliveries', atLeast: 15 }],
    contract: null,
  },
  {
    id: 'box_truck',
    name: 'Box Truck',
    vehicleClass: 'box',
    era: 2,
    introYear: 2005,
    purchaseCost: 6_000,
    capacity: 16,
    speedTilesPerSec: 2.5,
    hill: 3,
    runningCostPerDay: 3.2,
    reliability: 0.9,
    starter: false,
    year: 2005,
    milestones: [{ stat: 'ownedByTransport.truck', atLeast: 3 }],
    contract: null,
  },
  {
    id: 'quarry_tipper',
    name: 'Quarry Tipper',
    vehicleClass: 'tipper',
    era: 2,
    introYear: 2005,
    purchaseCost: 6_800,
    capacity: 16,
    speedTilesPerSec: 2.1,
    hill: 3,
    runningCostPerDay: 3.6,
    reliability: 0.88,
    starter: false,
    year: 2005,
    milestones: [{ stat: 'unitsByCargoClass.bulk', atLeast: 30 }],
    contract: null,
  },
  {
    id: 'fuel_tanker',
    name: 'Fuel Tanker',
    vehicleClass: 'tanker',
    era: 2,
    introYear: 2005,
    purchaseCost: 7_500,
    capacity: 15,
    speedTilesPerSec: 2.3,
    hill: 3,
    runningCostPerDay: 3.8,
    reliability: 0.87,
    starter: false,
    year: 2005,
    milestones: [],
    contract: 'fuel_run',
  },
  {
    id: 'cold_reefer',
    name: 'Cold Reefer',
    vehicleClass: 'reefer',
    era: 2,
    introYear: 2005,
    purchaseCost: 8_000,
    capacity: 14,
    speedTilesPerSec: 2.6,
    hill: 3,
    runningCostPerDay: 4,
    reliability: 0.89,
    starter: false,
    year: 2005,
    milestones: [{ stat: 'deliveries', atLeast: 20 }],
    contract: null,
  },
  {
    id: 'metro_van',
    name: 'Metro Van',
    vehicleClass: 'van',
    era: 3,
    introYear: 2010,
    purchaseCost: 8_500,
    capacity: 16,
    speedTilesPerSec: 3.4,
    hill: 4,
    runningCostPerDay: 3.4,
    reliability: 0.94,
    starter: false,
    year: 2010,
    milestones: [{ stat: 'deliveries', atLeast: 50 }],
    contract: null,
  },
  {
    id: 'freight_liner',
    name: 'Freight Liner',
    vehicleClass: 'box',
    era: 3,
    introYear: 2010,
    purchaseCost: 10_500,
    capacity: 22,
    speedTilesPerSec: 2.8,
    hill: 4,
    runningCostPerDay: 4.4,
    reliability: 0.92,
    starter: false,
    year: 2010,
    milestones: [{ stat: 'routes', atLeast: 5 }],
    contract: null,
  },
];

function byId(id: string): TruckVehicleType {
  const type = STAGE1_VEHICLE_TYPES.find((t) => t.id === id);
  if (!type) throw new Error(`Missing Stage 1 type ${id}`);
  return type;
}

describe('VEH-001 Stage 1 truck roster', () => {
  test('defines 12 truck types across 5 classes and 3 eras', () => {
    expect(STAGE1_VEHICLE_TYPES.length).toBe(12);
    expect(EXPECTED.length).toBe(12);
    expect(STAGE1_VEHICLE_TYPES.map((t) => t.id)).toEqual(EXPECTED.map((e) => e.id));
    expect(new Set(STAGE1_VEHICLE_TYPES.map((t) => t.id)).size).toBe(12);

    const classes = [...new Set(STAGE1_VEHICLE_TYPES.map((t) => t.vehicleClass))].sort();
    expect(classes).toEqual(['box', 'reefer', 'tanker', 'tipper', 'van']);
    expect(classes.length).toBe(5);
    for (const cls of classes) {
      expect(TRUCK_CLASSES).toContain(cls);
      expect(VEHICLE_CLASSES).toContain(cls);
    }

    const eras = [...new Set(STAGE1_VEHICLE_TYPES.map((t) => t.era))].sort((a, b) => a - b);
    expect(eras).toEqual([1, 2, 3]);
    for (const era of eras) expect(VEHICLE_ERAS).toContain(era);

    const counts: Record<string, number> = {};
    for (const type of STAGE1_VEHICLE_TYPES) {
      counts[type.vehicleClass] = (counts[type.vehicleClass] ?? 0) + 1;
    }
    expect(counts).toEqual({ box: 3, van: 3, tipper: 2, tanker: 2, reefer: 2 });

    const grouped: Record<TruckClass, string[]> = {
      van: ['city_van', 'courier_van', 'metro_van'],
      box: ['small_truck', 'box_truck', 'freight_liner'],
      tipper: ['mini_tipper', 'quarry_tipper'],
      tanker: ['farm_tanker', 'fuel_tanker'],
      reefer: ['ice_van', 'cold_reefer'],
      articulated: [],
    };
    for (const cls of TRUCK_CLASSES) {
      const ids = STAGE1_VEHICLE_TYPES.filter((t) => t.vehicleClass === cls).map((t) => t.id);
      expect(ids).toEqual(grouped[cls]);
    }
  });

  test('ids, names and stats match docs/GAME_DESIGN.md', () => {
    for (const expected of EXPECTED) {
      const type = byId(expected.id);
      expect(isTruckVehicleType(type)).toBe(true);
      expect(type.transport).toBe('truck');
      expect(type.name).toBe(expected.name);
      expect(type.vehicleClass).toBe(expected.vehicleClass);
      expect(type.era).toBe(expected.era);
      expect(type.introYear).toBe(expected.introYear);
      expect(type.purchaseCost).toBe(expected.purchaseCost);
      expect(type.capacity).toBe(expected.capacity);
      expect(type.speedTilesPerSec).toBeCloseTo(expected.speedTilesPerSec, 10);
      expect(type.hill).toBe(expected.hill);
      expect(type.runningCostPerDay).toBeCloseTo(expected.runningCostPerDay, 10);
      expect(type.reliability).toBeCloseTo(expected.reliability, 10);
      expect(type.unlock.starter).toBe(expected.starter);
      expect(type.unlock.year).toBe(expected.year);
      expect(type.unlock.milestones).toEqual(expected.milestones as TruckVehicleType['unlock']['milestones']);
      expect(type.unlock.contract).toBe(expected.contract);
    }
  });

  test('small_truck stays the starter and matches the base and live truck data', () => {
    const starter = byId('small_truck');
    expect(starter.unlock).toEqual({ starter: true, year: null, milestones: [], contract: null });
    expect(BASE_VEHICLE_TYPES.length).toBe(1);
    expect(starter).toEqual(BASE_VEHICLE_TYPES[0]);

    const live = TRUCK_TYPES.find((t) => t.id === 'small_truck');
    expect(live).toBeDefined();
    if (!live) return;
    expect(starter.id).toBe(live.id);
    expect(starter.name).toBe(live.name);
    expect(starter.description).toBe(live.description);
    expect(starter.purchaseCost).toBe(live.purchaseCost);
    expect(starter.runningCostPerDay).toBe(live.runningCostPerDay);
    expect(starter.speedTilesPerSec).toBe(live.speedTilesPerSec);
    expect(starter.capacity).toBe(live.capacity);
    expect(starter.cabColor).toBe(live.cabColor);
    expect(starter.boxColor).toBe(live.boxColor);
    expect(starter.cargoClasses).toEqual(['general', 'bulk', 'chilled']);

    for (const type of STAGE1_VEHICLE_TYPES) {
      if (type.id === 'small_truck') continue;
      expect(type.unlock.starter).toBe(false);
      expect(type.unlock.year).toBe(type.introYear);
    }
  });

  test('all 12 types pass registry validation with required fields', () => {
    const registry = createVehicleRegistry(STAGE1_VEHICLE_TYPES);
    expect(registry.types.length).toBe(12);
    expect(registry.byId.size).toBe(12);
    expect([...registry.transports]).toEqual(['truck']);
    expect([...registry.classes].sort()).toEqual(['box', 'reefer', 'tanker', 'tipper', 'van']);
    expect([...registry.eras]).toEqual([1, 2, 3]);
    expect(getVehicleType('fuel_tanker', registry).name).toBe('Fuel Tanker');

    for (const type of STAGE1_VEHICLE_TYPES) {
      expect(type.id.trim().length).toBeGreaterThan(0);
      expect(type.name.trim().length).toBeGreaterThan(0);
      expect(typeof type.description).toBe('string');
      expect(type.description.trim().length).toBeGreaterThan(0);
      expect(Number.isInteger(type.purchaseCost)).toBe(true);
      expect(type.purchaseCost).toBeGreaterThan(0);
      expect(Number.isInteger(type.capacity)).toBe(true);
      expect(type.capacity).toBeGreaterThan(0);
      expect(type.cargoClasses.length).toBeGreaterThan(0);
      for (const cls of type.cargoClasses) expect(CARGO_CLASSES).toContain(cls);
      expect(Number.isInteger(type.cabColor)).toBe(true);
      expect(Number.isInteger(type.boxColor)).toBe(true);
      expect(type.cabColor).toBeGreaterThanOrEqual(0);
      expect(type.boxColor).toBeGreaterThanOrEqual(0);
      expect(type.cabColor).toBeLessThanOrEqual(0xffffff);
      expect(type.boxColor).toBeLessThanOrEqual(0xffffff);
      expect(JSON.parse(JSON.stringify(type))).toEqual(type);
    }

    // Cargo classes fit each class role.
    for (const van of ['city_van', 'courier_van', 'metro_van']) {
      expect(byId(van).cargoClasses).toEqual(['general', 'mail']);
    }
    expect(byId('box_truck').cargoClasses).toEqual(['general', 'mail']);
    expect(byId('freight_liner').cargoClasses).toEqual(['general', 'mail']);
    for (const tipper of ['mini_tipper', 'quarry_tipper']) expect(byId(tipper).cargoClasses).toEqual(['bulk']);
    for (const tanker of ['farm_tanker', 'fuel_tanker']) expect(byId(tanker).cargoClasses).toEqual(['liquid']);
    for (const reefer of ['ice_van', 'cold_reefer']) expect(byId(reefer).cargoClasses).toEqual(['chilled']);
  });
});
