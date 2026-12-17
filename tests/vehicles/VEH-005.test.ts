import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import type {
  BoatVehicleType,
  PlaneVehicleType,
  TrainLocoVehicleType,
  TrainWagonVehicleType,
  VehicleType,
} from '../../src/data/vehicles/types';
import {
  canCarryCargo,
  canCarryCargoClass,
  getBaseSpeed,
  getClimbGrade,
  getEffectiveReliability,
  getEffectiveSpeed,
  getHillRating,
  getHillSpeedFactor,
  getLoadableUnits,
  getRunningCostForTicks,
  getRunningCostPerDay,
  getRunningCostPerTick,
  getVehicleCapacity,
} from '../../src/sim/fleet/stats';
import { createVehicleRegistry, getVehicleType } from '../../src/sim/unlocks/registry';
import { VEHICLE_STAT_RULES } from '../../src/data/vehicles/stats';

const testLoco: TrainLocoVehicleType = {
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
  hill: 2,
  pullFree: 3,
  maxWagons: 5,
  primaryColor: 0x2f8f83,
  secondaryColor: 0xf1ede2,
  unlock: { starter: false, year: 2000, milestones: [], contract: 'test' },
};

const testWagon: TrainWagonVehicleType = {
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
  unlock: { starter: false, year: 2000, milestones: [], contract: null },
};

const testPlane: PlaneVehicleType = {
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
  cargoClasses: ['general', 'mail', 'chilled', 'heavy'],
  primaryColor: 0x4f7fc4,
  secondaryColor: 0xf4f0df,
  unlock: { starter: false, year: 2000, milestones: [], contract: null },
};

const testBoat: BoatVehicleType = {
  id: 'test_boat',
  name: 'Test Boat',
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
  unlock: { starter: false, year: 2000, milestones: [], contract: null },
};

const registry = createVehicleRegistry([...STAGE1_VEHICLE_TYPES, testLoco, testWagon, testPlane, testBoat]);
const truck = (id: string): VehicleType => getVehicleType(id, registry);

describe('VEH-005 vehicle stats and cargo class rules', () => {
  test('cargo class compatibility follows the type cargoClasses and blocks incompatible cargo', () => {
    const small = truck('small_truck');
    expect(small.cargoClasses).toEqual(['general', 'bulk', 'chilled']);
    for (const cls of ['general', 'bulk', 'chilled'] as const) {
      expect(canCarryCargoClass(small, cls)).toBe(true);
    }
    for (const cls of ['liquid', 'heavy', 'mail'] as const) {
      expect(canCarryCargoClass(small, cls)).toBe(false);
    }
    expect(canCarryCargo(small, 'grain')).toBe(true);
    expect(canCarryCargo(small, 'flour')).toBe(true);
    expect(canCarryCargo(small, 'bread')).toBe(true);
    expect(canCarryCargo(small, 'steel')).toBe(false);
    expect(() => canCarryCargo(small, 'unobtainium')).toThrow('Unknown cargo type: unobtainium');

    const van = truck('city_van');
    expect(van.cargoClasses).toEqual(['general', 'mail']);
    expect(canCarryCargoClass(van, 'mail')).toBe(true);
    expect(canCarryCargo(van, 'flour')).toBe(true);
    expect(canCarryCargo(van, 'grain')).toBe(false);

    const tipper = truck('mini_tipper');
    expect(tipper.cargoClasses).toEqual(['bulk']);
    expect(canCarryCargo(tipper, 'grain')).toBe(true);
    expect(canCarryCargo(tipper, 'flour')).toBe(false);

    const tanker = truck('farm_tanker');
    expect(tanker.cargoClasses).toEqual(['liquid']);
    expect(canCarryCargo(tanker, 'crude_oil')).toBe(true);
    expect(canCarryCargo(tanker, 'grain')).toBe(false);

    const reefer = truck('ice_van');
    expect(reefer.cargoClasses).toEqual(['chilled']);
    expect(canCarryCargo(reefer, 'bread')).toBe(true);
    expect(canCarryCargo(reefer, 'flour')).toBe(false);

    // Trains: the locomotive carries nothing, wagons carry their listed classes.
    expect(canCarryCargoClass(testLoco, 'general')).toBe(false);
    expect(canCarryCargoClass(testLoco, 'bulk')).toBe(false);
    expect(canCarryCargoClass(testWagon, 'general')).toBe(true);
    expect(canCarryCargoClass(testWagon, 'heavy')).toBe(true);
    expect(canCarryCargoClass(testWagon, 'bulk')).toBe(false);
    expect(canCarryCargoClass(testPlane, 'mail')).toBe(true);
    expect(canCarryCargoClass(testPlane, 'bulk')).toBe(false);
    expect(canCarryCargoClass(testBoat, 'bulk')).toBe(true);
    expect(canCarryCargoClass(testBoat, 'chilled')).toBe(false);
  });

  test('capacity and loading stop at capacity and reject incompatible or mixed cargo', () => {
    expect(getVehicleCapacity(truck('small_truck'))).toBe(10);
    expect(getVehicleCapacity(truck('city_van'))).toBe(8);
    expect(getVehicleCapacity(truck('freight_liner'))).toBe(22);
    expect(getVehicleCapacity(testLoco)).toBe(0);
    expect(getVehicleCapacity(testWagon)).toBe(34);
    expect(getVehicleCapacity(testPlane)).toBe(12);
    expect(getVehicleCapacity(testBoat)).toBe(30);

    const small = truck('small_truck');
    expect(getLoadableUnits(small, 'grain', 25)).toBe(10); // stops at capacity 10
    expect(getLoadableUnits(small, 'grain', 4)).toBe(4); // loads what is available
    expect(getLoadableUnits(small, 'grain', 4.9)).toBe(4); // whole units only
    expect(getLoadableUnits(small, 'grain', 0)).toBe(0);
    expect(getLoadableUnits(small, 'grain', -5)).toBe(0);
    expect(getLoadableUnits(small, 'grain', Number.NaN)).toBe(0);

    // Partial load leaves only the free room.
    expect(getLoadableUnits(small, 'grain', 25, { typeId: 'grain', amount: 6 })).toBe(4);
    expect(getLoadableUnits(small, 'grain', 25, { typeId: 'grain', amount: 10 })).toBe(0);
    expect(getLoadableUnits(small, 'grain', 25, { typeId: 'grain', amount: 12 })).toBe(0);
    expect(getLoadableUnits(small, 'grain', 25, { typeId: 'grain', amount: -2 })).toBe(10);
    expect(getLoadableUnits(small, 'grain', 25, { typeId: 'grain', amount: Number.NaN })).toBe(10);

    // A unit holds one cargo type at a time.
    expect(getLoadableUnits(small, 'grain', 25, { typeId: 'flour', amount: 3 })).toBe(0);
    // Incompatible class cannot load at all.
    expect(getLoadableUnits(small, 'steel', 25)).toBe(0);
    expect(getLoadableUnits(truck('mini_tipper'), 'flour', 25)).toBe(0);
    expect(getLoadableUnits(truck('mini_tipper'), 'grain', 25)).toBe(9);
    expect(getLoadableUnits(truck('farm_tanker'), 'crude_oil', 25)).toBe(8);
    expect(getLoadableUnits(truck('farm_tanker'), 'grain', 25)).toBe(0);
    expect(getLoadableUnits(testLoco, 'grain', 100)).toBe(0);
    expect(getLoadableUnits(testWagon, 'steel', 100)).toBe(34);
    expect(getLoadableUnits(testWagon, 'grain', 100)).toBe(0);
    expect(getLoadableUnits(testPlane, 'steel', 100)).toBe(12);
    expect(getLoadableUnits(testPlane, 'crude_oil', 100)).toBe(0);
    expect(getLoadableUnits(testBoat, 'grain', 100)).toBe(30);
    expect(getLoadableUnits(testBoat, 'bread', 100)).toBe(0);
  });

  test('hill power changes speed on climbs and hill rating 1..5 matters', () => {
    expect(VEHICLE_STAT_RULES.hillSpeedPenaltyPerStep).toBe(0.25);
    expect(VEHICLE_STAT_RULES.minHillSpeedFactor).toBe(0.25);

    // Grade is the climb in height levels; downhill and flat are grade 0.
    expect(getClimbGrade(2, 4)).toBe(2);
    expect(getClimbGrade(5, 2)).toBe(0);
    expect(getClimbGrade(3, 3)).toBe(0);
    expect(getClimbGrade(Number.NaN, 4)).toBe(0);

    const small = truck('small_truck'); // speed 2.2, hill 2
    expect(getHillRating(small)).toBe(2);
    expect(getBaseSpeed(small)).toBeCloseTo(2.2, 10);
    expect(getHillSpeedFactor(small, 0)).toBe(1);
    expect(getHillSpeedFactor(small, 2)).toBe(1); // at rating: full speed
    expect(getHillSpeedFactor(small, 3)).toBe(0.75);
    expect(getHillSpeedFactor(small, 4)).toBe(0.5);
    expect(getHillSpeedFactor(small, 5)).toBe(0.25);
    expect(getHillSpeedFactor(small, 20)).toBe(0.25); // floor
    expect(getHillSpeedFactor(small, -3)).toBe(1); // downhill
    expect(getHillSpeedFactor(small, Number.NaN)).toBe(1);

    expect(getEffectiveSpeed(small, 0)).toBeCloseTo(2.2, 10);
    expect(getEffectiveSpeed(small, 3)).toBeCloseTo(1.65, 10);
    expect(getEffectiveSpeed(small, 4)).toBeCloseTo(1.1, 10);
    expect(getEffectiveSpeed(small, 5)).toBeCloseTo(0.55, 10);

    // Higher hill power keeps more speed on the same climb.
    const quarry = truck('quarry_tipper'); // speed 2.1, hill 3
    const box = truck('box_truck'); // speed 2.5, hill 3
    expect(getHillRating(quarry)).toBe(3);
    expect(getEffectiveSpeed(small, 0)).toBeGreaterThan(getEffectiveSpeed(quarry, 0));
    expect(getEffectiveSpeed(quarry, 4)).toBeCloseTo(2.1 * 0.75, 10);
    expect(getEffectiveSpeed(quarry, 4)).toBeGreaterThan(getEffectiveSpeed(small, 4));
    expect(getEffectiveSpeed(box, 4)).toBeCloseTo(2.5 * 0.75, 10);
    expect(getEffectiveSpeed(box, 5)).toBeCloseTo(2.5 * 0.5, 10);

    // Trains: locomotive uses maxSpeed and hill; wagon uses its speedLimit and ignores grade.
    expect(getHillRating(testLoco)).toBe(2);
    expect(getBaseSpeed(testLoco)).toBeCloseTo(3.6, 10);
    expect(getEffectiveSpeed(testLoco, 4)).toBeCloseTo(1.8, 10);
    expect(getHillRating(testWagon)).toBeNull();
    expect(getBaseSpeed(testWagon)).toBeCloseTo(5.5, 10);
    expect(getEffectiveSpeed(testWagon, 5)).toBeCloseTo(5.5, 10);

    // Planes and boats do not use grade.
    expect(getHillRating(testPlane)).toBeNull();
    expect(getEffectiveSpeed(testPlane, 5)).toBeCloseTo(3.5, 10);
    expect(getHillRating(testBoat)).toBeNull();
    expect(getEffectiveSpeed(testBoat, 5)).toBeCloseTo(1.8, 10);
  });

  test('running cost and reliability depend on type, ticks and condition', () => {
    const small = truck('small_truck'); // run 2, rel 0.9
    const box = truck('box_truck'); // run 3.2, rel 0.9
    const courier = truck('courier_van'); // rel 0.92
    const locomotive = testLoco; // run 6.5, rel 0.86

    expect(getRunningCostPerDay(small)).toBe(2);
    expect(getRunningCostPerTick(small)).toBeCloseTo(0.1, 10);
    expect(getRunningCostForTicks(small, 0)).toBe(0);
    expect(getRunningCostForTicks(small, 10)).toBeCloseTo(1, 10);
    expect(getRunningCostForTicks(small, 20)).toBeCloseTo(2, 10);
    expect(getRunningCostForTicks(small, 40)).toBeCloseTo(4, 10);
    expect(getRunningCostForTicks(small, 7.9)).toBeCloseTo(0.7, 10);
    expect(getRunningCostForTicks(small, -5)).toBe(0);
    expect(getRunningCostForTicks(small, Number.NaN)).toBe(0);

    expect(getRunningCostPerDay(box)).toBeCloseTo(3.2, 10);
    expect(getRunningCostPerTick(box)).toBeCloseTo(0.16, 10);
    expect(getRunningCostForTicks(box, 20)).toBeCloseTo(3.2, 10);
    expect(getRunningCostForTicks(box, 20)).toBeGreaterThan(getRunningCostForTicks(small, 20));
    expect(getRunningCostPerDay(locomotive)).toBeCloseTo(6.5, 10);
    expect(getRunningCostForTicks(locomotive, 20)).toBeCloseTo(6.5, 10);

    expect(getEffectiveReliability(small, 1)).toBeCloseTo(0.9, 10);
    expect(getEffectiveReliability(small, 0.5)).toBeCloseTo(0.45, 10);
    expect(getEffectiveReliability(small, 0)).toBe(0);
    expect(getEffectiveReliability(small, -1)).toBe(0);
    expect(getEffectiveReliability(small, 2)).toBeCloseTo(0.9, 10);
    expect(getEffectiveReliability(small, Number.NaN)).toBe(0);
    expect(getEffectiveReliability(courier, 1)).toBeCloseTo(0.92, 10);
    expect(getEffectiveReliability(courier, 1)).toBeGreaterThan(getEffectiveReliability(small, 1));
    expect(getEffectiveReliability(testWagon, 0.5)).toBeCloseTo(0.47, 10);
    expect(getEffectiveReliability(testPlane, 0.5)).toBeCloseTo(0.43, 10);
    expect(getEffectiveReliability(testBoat, 0.5)).toBeCloseTo(0.435, 10);
  });

  test('stat source files are plain TypeScript with no Three.js imports', () => {
    const root = path.resolve(import.meta.dir, '../..');
    for (const rel of ['src/sim/fleet/stats.ts', 'src/data/vehicles/stats.ts']) {
      const source = readFileSync(path.join(root, rel), 'utf8');
      expect(source).not.toMatch(/\b(?:from|import|require)\s*\(?\s*['"](?:three|three\/[^'"]*)['"]/);
    }
  });
});
