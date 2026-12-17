import { describe, expect, test } from 'bun:test';
import { CARGO_CATALOG } from '../../../src/data/cargo/catalog';
import { TRUCK_TYPES } from '../../../src/data/truckTypes';
import { BASE_VEHICLE_TYPES } from '../../../src/data/vehicles/base';
import {
  AIRPORT_CLASSES,
  BOAT_CLASSES,
  CARGO_CLASSES,
  HILL_RATINGS,
  PLANE_CLASSES,
  SHIP_DRAFTS,
  TRAIN_CLASSES,
  TRUCK_CLASSES,
  VEHICLE_CLASSES,
  VEHICLE_ERAS,
  VEHICLE_TRANSPORTS,
  isBoatVehicleType,
  isPlaneVehicleType,
  isTrainLocoType,
  isTrainWagonType,
  isTruckVehicleType,
  type BoatVehicleType,
  type CargoClass,
  type PlaneVehicleType,
  type TrainLocoVehicleType,
  type TrainWagonVehicleType,
  type TruckVehicleType,
  type VehicleType,
} from '../../../src/data/vehicles/types';
import { CARGO_CLASSES as FLEET_CARGO_CLASSES, TRANSPORT_KINDS } from '../../../src/sim/fleet/types';
import { VEHICLE_REGISTRY, createVehicleRegistry, getVehicleType } from '../../../src/sim/unlocks/registry';

function testTruck(vehicleClass: TruckVehicleType['vehicleClass'], era: TruckVehicleType['era']): TruckVehicleType {
  const introYear = 2000 + (era - 1) * 5;
  return {
    id: `test_${vehicleClass}_${era}`,
    name: `Test ${vehicleClass} ${era}`,
    description: 'Synthetic test truck.',
    transport: 'truck',
    vehicleClass,
    era,
    introYear,
    purchaseCost: 3_000 + era * 1_000,
    runningCostPerDay: 2 + era,
    speedTilesPerSec: 2 + era * 0.2,
    capacity: 8 + era * 2,
    hill: era as TruckVehicleType['hill'],
    reliability: 0.8 + era * 0.03,
    cargoClasses: ['general'],
    cabColor: 0x223344,
    boxColor: 0xeeddcc,
    unlock: { starter: false, year: introYear, milestones: [], contract: null },
  };
}

function testOtherTransports(): VehicleType[] {
  const loco: TrainLocoVehicleType = {
    id: 'test_loco',
    name: 'Test Loco',
    description: 'Synthetic test locomotive.',
    transport: 'train',
    role: 'loco',
    vehicleClass: 'freight',
    era: 1,
    introYear: 2000,
    purchaseCost: 12_000,
    runningCostPerDay: 6.5,
    reliability: 0.86,
    maxSpeed: 3.6,
    hill: 3,
    pullFree: 3,
    maxWagons: 5,
    primaryColor: 0x2f8f83,
    secondaryColor: 0xf1ede2,
    unlock: { starter: false, year: 2000, milestones: [{ stat: 'deliveries', atLeast: 30 }], contract: null },
  };
  const wagon: TrainWagonVehicleType = {
    id: 'test_wagon',
    name: 'Test Wagon',
    description: 'Synthetic test wagon.',
    transport: 'train',
    role: 'wagon',
    vehicleClass: 'wagon',
    era: 1,
    introYear: 2000,
    purchaseCost: 2_400,
    runningCostPerDay: 1.2,
    reliability: 0.94,
    capacity: 34,
    speedLimit: 5.5,
    cargoClasses: ['general', 'heavy'],
    primaryColor: 0x2f8f83,
    secondaryColor: 0xf1ede2,
    unlock: { starter: false, year: 2003, milestones: [], contract: null },
  };
  const plane: PlaneVehicleType = {
    id: 'test_plane',
    name: 'Test Plane',
    description: 'Synthetic test aircraft.',
    transport: 'plane',
    vehicleClass: 'feeder',
    era: 1,
    introYear: 2000,
    purchaseCost: 12_000,
    runningCostPerDay: 7,
    reliability: 0.86,
    capacity: 12,
    speedTilesPerSec: 3.5,
    range: 32,
    minAirport: 'airstrip',
    cargoClasses: ['general', 'mail', 'chilled'],
    primaryColor: 0x4f7fc4,
    secondaryColor: 0xf4f0df,
    unlock: { starter: false, year: 2000, milestones: [], contract: 'air_start' },
  };
  const boat: BoatVehicleType = {
    id: 'test_boat',
    name: 'Test Barge',
    description: 'Synthetic test ship.',
    transport: 'boat',
    vehicleClass: 'barge',
    era: 1,
    introYear: 2000,
    purchaseCost: 9_000,
    runningCostPerDay: 4.5,
    reliability: 0.87,
    capacity: 30,
    speedTilesPerSec: 1.8,
    draft: 0,
    cargoClasses: ['bulk', 'general'],
    primaryColor: 0x8a5a36,
    secondaryColor: 0xf4f0df,
    unlock: { starter: false, year: 2000, milestones: [], contract: 'river_start' },
  };
  return [loco, wagon, plane, boat];
}

describe('FND-008 vehicle registry schema and starter data', () => {
  test('schema lists 6 truck classes, 4 eras and all four transport kinds', () => {
    expect([...TRUCK_CLASSES]).toEqual(['van', 'box', 'tipper', 'tanker', 'reefer', 'articulated']);
    expect([...VEHICLE_ERAS]).toEqual([1, 2, 3, 4]);
    expect([...VEHICLE_TRANSPORTS]).toEqual(['truck', 'train', 'plane', 'boat']);
    expect([...VEHICLE_TRANSPORTS]).toEqual([...TRANSPORT_KINDS]);
    expect([...CARGO_CLASSES]).toEqual([...FLEET_CARGO_CLASSES]);
    expect([...HILL_RATINGS]).toEqual([1, 2, 3, 4, 5]);
    expect([...TRAIN_CLASSES]).toEqual(['shunter', 'freight', 'heavy', 'express']);
    expect([...PLANE_CLASSES]).toEqual(['feeder', 'regional', 'jet', 'wide_body']);
    expect([...BOAT_CLASSES]).toEqual(['barge', 'coaster', 'tanker', 'container']);
    expect([...AIRPORT_CLASSES]).toEqual(['airstrip', 'regional', 'international']);
    expect([...SHIP_DRAFTS]).toEqual([0, 1, 2]);
    for (const cls of [...TRUCK_CLASSES, ...TRAIN_CLASSES, ...PLANE_CLASSES, ...BOAT_CLASSES]) {
      expect(VEHICLE_CLASSES).toContain(cls);
    }

    // Every cargo class used by the live cargo catalog is accepted by the schema.
    const catalogClasses = new Set<CargoClass>(CARGO_CATALOG.map((cargo) => cargo.cargoClass));
    for (const cls of catalogClasses) expect(CARGO_CLASSES).toContain(cls);
  });

  test('starter data includes small_truck and matches the live truck data and GAME_DESIGN', () => {
    const starter = BASE_VEHICLE_TYPES.find((type) => type.id === 'small_truck');
    expect(starter).toBeDefined();
    if (!starter || !isTruckVehicleType(starter)) throw new Error('small_truck must be a truck type');

    const live = TRUCK_TYPES.find((truck) => truck.id === 'small_truck');
    expect(live).toBeDefined();
    if (!live) return;

    expect(starter.name).toBe(live.name);
    expect(starter.description).toBe(live.description);
    expect(starter.purchaseCost).toBe(live.purchaseCost);
    expect(starter.runningCostPerDay).toBe(live.runningCostPerDay);
    expect(starter.speedTilesPerSec).toBe(live.speedTilesPerSec);
    expect(starter.capacity).toBe(live.capacity);
    expect(starter.cabColor).toBe(live.cabColor);
    expect(starter.boxColor).toBe(live.boxColor);

    expect(starter.transport).toBe('truck');
    expect(starter.vehicleClass).toBe('box');
    expect(starter.era).toBe(1);
    expect(starter.introYear).toBe(2000);
    expect(starter.hill).toBe(2);
    expect(starter.reliability).toBeCloseTo(0.9, 10);
    expect(starter.unlock).toEqual({ starter: true, year: null, milestones: [], contract: null });
    expect(starter.cargoClasses.length).toBeGreaterThan(0);
    for (const cls of starter.cargoClasses) expect(CARGO_CLASSES).toContain(cls);

    expect(VEHICLE_REGISTRY.byId.get('small_truck')).toBe(starter);
    expect(getVehicleType('small_truck')).toBe(starter);
    expect(() => getVehicleType('unknown_truck')).toThrow('Unknown vehicle type: unknown_truck');
  });

  test('schema holds 24 vehicle types across 6 classes and 4 eras', () => {
    const roster24: TruckVehicleType[] = [];
    for (const vehicleClass of TRUCK_CLASSES) {
      for (const era of VEHICLE_ERAS) roster24.push(testTruck(vehicleClass, era));
    }
    expect(roster24.length).toBe(24);

    const registry = createVehicleRegistry(roster24);
    expect(registry.types.length).toBe(24);
    expect(registry.byId.size).toBe(24);
    expect(registry.classes.length).toBe(6);
    expect([...registry.eras]).toEqual([1, 2, 3, 4]);
    expect([...registry.transports]).toEqual(['truck']);
    for (const type of registry.types) {
      expect(isTruckVehicleType(type)).toBe(true);
      expect(type.purchaseCost).toBeGreaterThan(0);
      expect(type.capacity).toBeGreaterThan(0);
    }
  });

  test('schema supports train, plane and boat vehicle types from FLT-015', () => {
    const extra = testOtherTransports();
    const registry = createVehicleRegistry([...BASE_VEHICLE_TYPES, ...extra]);
    expect([...registry.transports]).toEqual(['truck', 'train', 'plane', 'boat']);
    const loco = registry.byId.get('test_loco');
    const wagon = registry.byId.get('test_wagon');
    const plane = registry.byId.get('test_plane');
    const boat = registry.byId.get('test_boat');
    if (!loco || !wagon || !plane || !boat) throw new Error('missing test transport types');
    expect(isTrainLocoType(loco)).toBe(true);
    expect(isTrainWagonType(wagon)).toBe(true);
    expect(isPlaneVehicleType(plane)).toBe(true);
    expect(isBoatVehicleType(boat)).toBe(true);
    expect(isTruckVehicleType(loco)).toBe(false);
  });

  test('registry rejects duplicate ids and malformed vehicle data', () => {
    const good = testTruck('van', 1);
    expect(() => createVehicleRegistry([good, { ...good }])).toThrow('Duplicate vehicle type id');

    const badRule = testTruck('van', 1);
    badRule.unlock = { starter: false, year: null, milestones: [], contract: null };
    expect(() => createVehicleRegistry([badRule])).toThrow('needs a year, milestone or contract');

    const badStarter = testTruck('van', 1);
    badStarter.unlock = { starter: true, year: 2000, milestones: [], contract: null };
    expect(() => createVehicleRegistry([badStarter])).toThrow('starter type cannot also have');

    const badMilestone = testTruck('van', 1);
    badMilestone.unlock = {
      starter: false,
      year: 2000,
      milestones: [{ stat: 'not_a_stat' as 'deliveries', atLeast: 1 }],
      contract: null,
    };
    expect(() => createVehicleRegistry([badMilestone])).toThrow('unknown milestone stat');

    const badClass = testTruck('van', 1);
    (badClass as { vehicleClass: string }).vehicleClass = 'spaceship';
    expect(() => createVehicleRegistry([badClass])).toThrow('unknown truck class');

    const badYear = testTruck('van', 1);
    badYear.introYear = 2005;
    badYear.unlock = { starter: false, year: 2000, milestones: [], contract: null };
    expect(() => createVehicleRegistry([badYear])).toThrow('at or after introYear');
  });
});
