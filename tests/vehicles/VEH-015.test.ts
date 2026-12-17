import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { CARGO_CLASSES } from '../../src/data/vehicles/types';
import type {
  TrainLocoVehicleType,
  TrainWagonVehicleType,
  VehicleType,
} from '../../src/data/vehicles/types';
import {
  RAIL_CONSIST_LIMITS,
  RAIL_ROLES,
  getRailCargoClasses,
  getRailMaxWagons,
  isRailLocoType,
  isRailVehicleType,
  isRailWagonType,
  isValidRailType,
  validateRailType,
} from '../../src/data/vehicles/railTypes';
import {
  CONSIST_DEPOT_KIND,
  addWagon,
  consistFromVehicle,
  consistToVehicleUnits,
  copyConsist,
  createConsist,
  getConsistCapacity,
  getConsistCapacityByCargoClass,
  getConsistCapacityForCargo,
  getConsistCondition,
  getConsistEffectiveHill,
  getConsistPurchaseCost,
  getConsistRecipe,
  getConsistReliability,
  getConsistRunningCostPerDay,
  getConsistSpeed,
  getLoadedWagonCount,
  getWeakestUnit,
  isValidConsist,
  loadConsistCargo,
  parseConsist,
  removeWagon,
  serializeConsist,
  swapWagon,
  unloadWagon,
  validateConsist,
  type ConsistActionResult,
  type ConsistActionOptions,
  type ConsistLoadResult,
  type TrainConsist,
} from '../../src/sim/fleet/consist';
import { addVehicle, createFleetState } from '../../src/sim/fleet/state';
import type { DepotKind } from '../../src/sim/fleet/types';
import { createVehicleRegistry, type VehicleRegistry } from '../../src/sim/unlocks/registry';

// --- Fixtures from the FLT-015 design tables (section 5.2 and 5.3) ---

function makeLoco(
  overrides: Partial<TrainLocoVehicleType> & { id: string; name: string },
): TrainLocoVehicleType {
  return {
    description: 'Test locomotive.',
    transport: 'train',
    role: 'loco',
    vehicleClass: 'freight',
    era: 1,
    introYear: 2000,
    purchaseCost: 12_000,
    runningCostPerDay: 6.5,
    reliability: 0.86,
    unlock: { starter: false, year: 2000, milestones: [], contract: null },
    maxSpeed: 3.6,
    hill: 3,
    pullFree: 3,
    maxWagons: 5,
    primaryColor: 0x2f8f83,
    secondaryColor: 0xf1ede2,
    ...overrides,
  };
}

function makeWagon(
  overrides: Partial<TrainWagonVehicleType> & { id: string; name: string },
): TrainWagonVehicleType {
  return {
    description: 'Test wagon.',
    transport: 'train',
    role: 'wagon',
    vehicleClass: 'wagon',
    era: 1,
    introYear: 2000,
    purchaseCost: 2_400,
    runningCostPerDay: 1.2,
    reliability: 0.94,
    unlock: { starter: false, year: 2000, milestones: [], contract: null },
    capacity: 34,
    speedLimit: 5.5,
    cargoClasses: ['general', 'heavy'],
    primaryColor: 0x3f7d4e,
    secondaryColor: 0xe8f0e3,
    ...overrides,
  };
}

const yardShunter = makeLoco({
  id: 'yard_shunter',
  name: 'Yard Shunter',
  vehicleClass: 'shunter',
  purchaseCost: 8_000,
  maxSpeed: 2.8,
  hill: 2,
  pullFree: 2,
  maxWagons: 3,
  runningCostPerDay: 4.0,
  reliability: 0.86,
});
const freightHauler = makeLoco({
  id: 'freight_hauler',
  name: 'Freight Hauler',
  purchaseCost: 12_000,
  maxSpeed: 3.6,
  hill: 3,
  pullFree: 3,
  maxWagons: 5,
  runningCostPerDay: 6.5,
  reliability: 0.86,
});
const bulkHauler = makeLoco({
  id: 'bulk_hauler',
  name: 'Bulk Hauler',
  vehicleClass: 'heavy',
  era: 2,
  introYear: 2001,
  unlock: {
    starter: false,
    year: 2001,
    milestones: [{ stat: 'unitsByCargoClass.bulk', atLeast: 100 }],
    contract: null,
  },
  purchaseCost: 15_000,
  maxSpeed: 3.0,
  hill: 5,
  pullFree: 4,
  maxWagons: 6,
  runningCostPerDay: 8.0,
  reliability: 0.84,
});
const expressLoco = makeLoco({
  id: 'express_loco',
  name: 'Express Loco',
  vehicleClass: 'express',
  era: 2,
  introYear: 2005,
  unlock: {
    starter: false,
    year: 2005,
    milestones: [{ stat: 'routes', atLeast: 10 }],
    contract: null,
  },
  purchaseCost: 26_000,
  maxSpeed: 5.4,
  hill: 4,
  pullFree: 4,
  maxWagons: 5,
  runningCostPerDay: 13.0,
  reliability: 0.9,
});
const rapidFreight = makeLoco({
  id: 'rapid_freight',
  name: 'Rapid Freight',
  vehicleClass: 'express',
  era: 3,
  introYear: 2010,
  unlock: {
    starter: false,
    year: 2010,
    milestones: [{ stat: 'deliveries', atLeast: 60 }],
    contract: null,
  },
  purchaseCost: 42_000,
  maxSpeed: 6.0,
  hill: 5,
  pullFree: 5,
  maxWagons: 6,
  runningCostPerDay: 16.0,
  reliability: 0.92,
});
const eTitan = makeLoco({
  id: 'e_titan',
  name: 'E-Titan',
  vehicleClass: 'heavy',
  era: 4,
  introYear: 2015,
  unlock: {
    starter: false,
    year: 2015,
    milestones: [{ stat: 'unitsByCargoClass.bulk', atLeast: 1500 }],
    contract: null,
  },
  purchaseCost: 70_000,
  maxSpeed: 4.2,
  hill: 5,
  pullFree: 7,
  maxWagons: 10,
  runningCostPerDay: 9.5,
  reliability: 0.92,
});

const openWagon = makeWagon({
  id: 'open_wagon',
  name: 'Open Wagon',
  purchaseCost: 2_200,
  runningCostPerDay: 1.5,
  reliability: 0.9,
  capacity: 40,
  speedLimit: 4.2,
  cargoClasses: ['bulk'],
});
const vanWagon = makeWagon({
  id: 'van_wagon',
  name: 'Box Wagon',
  purchaseCost: 2_400,
  runningCostPerDay: 1.2,
  reliability: 0.94,
  capacity: 34,
  speedLimit: 5.5,
  cargoClasses: ['general', 'heavy'],
});
const flatWagon = makeWagon({
  id: 'flat_wagon',
  name: 'Flat Wagon',
  purchaseCost: 1_900,
  runningCostPerDay: 1.0,
  reliability: 0.92,
  capacity: 30,
  speedLimit: 5.0,
  cargoClasses: ['heavy', 'general'],
});
const tankWagon = makeWagon({
  id: 'tank_wagon',
  name: 'Tank Wagon',
  purchaseCost: 2_600,
  runningCostPerDay: 1.4,
  reliability: 0.9,
  capacity: 36,
  speedLimit: 4.8,
  cargoClasses: ['liquid'],
});
const reeferWagon = makeWagon({
  id: 'reefer_wagon',
  name: 'Reefer Wagon',
  purchaseCost: 3_000,
  runningCostPerDay: 2.0,
  reliability: 0.88,
  capacity: 30,
  speedLimit: 5.8,
  cargoClasses: ['chilled'],
});
const mailWagon = makeWagon({
  id: 'mail_wagon',
  name: 'Mail Wagon',
  purchaseCost: 2_000,
  runningCostPerDay: 1.0,
  reliability: 0.95,
  capacity: 24,
  speedLimit: 6.4,
  cargoClasses: ['mail'],
});

const RAIL_TYPES: VehicleType[] = [
  yardShunter,
  freightHauler,
  bulkHauler,
  expressLoco,
  rapidFreight,
  eTitan,
  openWagon,
  vanWagon,
  flatWagon,
  tankWagon,
  reeferWagon,
  mailWagon,
];

// Extra locos with full 10-wagon limits for the hill formula edge cases.
const hillLoco = makeLoco({
  id: 'test_hill_loco',
  name: 'Test Hill Loco',
  hill: 5,
  pullFree: 1,
  maxWagons: 10,
});
const flatHillLoco = makeLoco({
  id: 'flat_hill_loco',
  name: 'Flat Hill Loco',
  hill: 1,
  pullFree: 1,
  maxWagons: 10,
});

const TEST_REGISTRY = createVehicleRegistry([...STAGE1_VEHICLE_TYPES, ...RAIL_TYPES, hillLoco, flatHillLoco]);

const depot = (depotKind: string = 'rail_depot', registry: VehicleRegistry = TEST_REGISTRY): ConsistActionOptions => ({
  depotKind: depotKind as DepotKind,
  registry,
});

function expectOk(result: ConsistActionResult): TrainConsist {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.errors.join('; '));
  return result.consist;
}

function expectFail(result: { ok: boolean; errors?: string[] }, text: string): void {
  expect(result.ok).toBe(false);
  if (!result.ok) {
    const errors = result.errors ?? [];
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join(' ')).toContain(text);
  }
}

function expectLoadOk(
  result: ConsistLoadResult,
): { consist: TrainConsist; loaded: number; remaining: number } {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.errors.join('; '));
  return { consist: result.consist, loaded: result.loaded, remaining: result.remaining };
}

describe('VEH-015 rail types and train consists', () => {
  test('rail types cover locos and wagons with transport, class, era, cargo classes, stats and unlock', () => {
    expect(RAIL_ROLES).toEqual(['loco', 'wagon']);
    expect(RAIL_CONSIST_LIMITS).toEqual({ locosPerTrain: 1, minWagons: 0, maxWagons: 10 });

    for (const type of RAIL_TYPES) {
      expect(validateRailType(type)).toEqual({ ok: true, errors: [] });
      expect(isValidRailType(type)).toBe(true);
    }

    // The accepted registry accepts every rail type fixture.
    const railRegistry = createVehicleRegistry(RAIL_TYPES);
    expect(railRegistry.types.length).toBe(12);
    expect(railRegistry.transports).toEqual(['train']);
    expect(railRegistry.classes).toEqual(['shunter', 'freight', 'heavy', 'express', 'wagon']);
    expect(railRegistry.eras).toEqual([1, 2, 3, 4]);
    for (const type of RAIL_TYPES) expect(railRegistry.byId.get(type.id)).toEqual(type);

    // Guards tell locos, wagons and other vehicles apart.
    expect(isRailLocoType(yardShunter)).toBe(true);
    expect(isRailWagonType(openWagon)).toBe(true);
    expect(isRailVehicleType(yardShunter)).toBe(true);
    expect(isRailVehicleType(openWagon)).toBe(true);
    expect(isRailLocoType(openWagon)).toBe(false);
    expect(isRailWagonType(yardShunter)).toBe(false);
    const truck = STAGE1_VEHICLE_TYPES[0];
    expect(isRailVehicleType(truck)).toBe(false);
    expect(isRailLocoType(truck)).toBe(false);
    expect(isRailWagonType(truck)).toBe(false);
    expect(isRailVehicleType(null)).toBe(false);
    expect(isRailVehicleType({ transport: 'train' })).toBe(false);

    // Cargo classes: locos carry none, wagons carry their own list.
    expect(getRailCargoClasses(yardShunter)).toEqual([]);
    expect(getRailCargoClasses(openWagon)).toEqual(['bulk']);
    expect(getRailCargoClasses(vanWagon)).toEqual(['general', 'heavy']);
    const classes = getRailCargoClasses(vanWagon);
    classes.push('mail');
    expect(vanWagon.cargoClasses).toEqual(['general', 'heavy']);

    // Wagon limit: locomotive maxWagons capped by the rail consist limit of 10.
    expect(getRailMaxWagons(yardShunter)).toBe(3);
    expect(getRailMaxWagons(freightHauler)).toBe(5);
    expect(getRailMaxWagons(expressLoco)).toBe(5);
    expect(getRailMaxWagons(eTitan)).toBe(10);
    expect(getRailMaxWagons(makeLoco({ id: 'wide_loco', name: 'Wide Loco', maxWagons: 14 }))).toBe(10);

    // Bad shapes.
    expect(validateRailType(null)).toEqual({ ok: false, errors: ['Rail vehicle type must be an object.'] });
    expect(validateRailType(42).ok).toBe(false);
    expect(validateRailType('loco').ok).toBe(false);
    expect(isValidRailType(null)).toBe(false);

    // Transport, role, class, era and common stats.
    const bad = (value: unknown, text: string): void => {
      const result = validateRailType(value);
      expect(result.ok).toBe(false);
      expect(result.errors.join(' ')).toContain(text);
      expect(isValidRailType(value)).toBe(false);
    };
    bad({ ...yardShunter, transport: 'truck' }, 'transport must be train');
    bad({ ...yardShunter, role: 'coach' }, 'role must be loco or wagon');
    bad({ ...yardShunter, vehicleClass: 'wagon' }, 'locomotive class must be shunter, freight, heavy or express');
    bad({ ...openWagon, vehicleClass: 'freight' }, 'wagon class must be wagon');
    bad({ ...yardShunter, era: 5 }, 'era must be 1, 2, 3 or 4');
    bad({ ...yardShunter, era: 0 }, 'era must be 1, 2, 3 or 4');
    bad({ ...yardShunter, id: ' ', name: '', description: '' }, 'needs an id');
    bad({ ...yardShunter, name: '' }, 'name must be a non-empty string');
    bad({ ...yardShunter, description: ' ' }, 'description must be a non-empty string');
    bad({ ...yardShunter, introYear: 0 }, 'introYear must be a positive integer');
    bad({ ...yardShunter, purchaseCost: 0 }, 'purchaseCost must be a positive integer');
    bad({ ...yardShunter, purchaseCost: 10.5 }, 'purchaseCost must be a positive integer');
    bad({ ...yardShunter, runningCostPerDay: 0 }, 'runningCostPerDay must be greater than 0');
    bad({ ...yardShunter, runningCostPerDay: Number.NaN }, 'runningCostPerDay must be greater than 0');
    bad({ ...yardShunter, reliability: 0 }, 'reliability must be in (0, 1]');
    bad({ ...yardShunter, reliability: 1.1 }, 'reliability must be in (0, 1]');
    bad({ ...yardShunter, primaryColor: -1 }, 'primaryColor must be a 24-bit RGB integer');
    bad({ ...yardShunter, secondaryColor: 0x1000000 }, 'secondaryColor must be a 24-bit RGB integer');

    // Unlock rules.
    bad({ ...yardShunter, unlock: null }, 'unlock rule is missing');
    bad(
      { ...yardShunter, unlock: { starter: true, year: 2000, milestones: [], contract: null } },
      'starter type cannot also have unlock conditions',
    );
    bad(
      { ...yardShunter, unlock: { starter: false, year: null, milestones: [], contract: null } },
      'needs a year, milestone or contract unlock',
    );
    bad(
      { ...yardShunter, unlock: { starter: false, year: 1999, milestones: [], contract: null } },
      'unlock.year must be at or after introYear',
    );
    bad(
      { ...yardShunter, unlock: { starter: false, year: 2000.5, milestones: [], contract: null } },
      'unlock.year must be null or an integer year',
    );
    bad(
      {
        ...yardShunter,
        unlock: { starter: false, year: 2000, milestones: [{ stat: 'wins', atLeast: 1 }], contract: null },
      },
      'unknown milestone stat wins',
    );
    bad(
      {
        ...yardShunter,
        unlock: {
          starter: false,
          year: 2000,
          milestones: [
            { stat: 'routes', atLeast: 5 },
            { stat: 'routes', atLeast: 10 },
          ],
          contract: null,
        },
      },
      'duplicate milestone stat routes',
    );
    bad(
      {
        ...yardShunter,
        unlock: { starter: false, year: 2000, milestones: [{ stat: 'routes', atLeast: 0 }], contract: null },
      },
      'needs a positive target',
    );
    bad(
      { ...yardShunter, unlock: { starter: false, year: 2000, milestones: [], contract: '  ' } },
      'unlock.contract must be null or a non-empty id',
    );

    // Locomotive stats: maxSpeed, hill, pullFree, maxWagons and no cargo classes.
    bad({ ...yardShunter, maxSpeed: 0 }, 'maxSpeed must be greater than 0');
    bad({ ...yardShunter, hill: 6 }, 'hill must be 1 to 5');
    bad({ ...yardShunter, hill: 0 }, 'hill must be 1 to 5');
    bad({ ...yardShunter, pullFree: -1 }, 'pullFree must be a non-negative integer');
    bad({ ...yardShunter, pullFree: 1.5 }, 'pullFree must be a non-negative integer');
    bad({ ...yardShunter, maxWagons: 0 }, 'maxWagons must be a positive integer');
    bad({ ...yardShunter, maxWagons: 11 }, 'maxWagons must be at most 10');
    bad({ ...yardShunter, pullFree: 6, maxWagons: 5 }, 'pullFree cannot be more than maxWagons');
    bad({ ...yardShunter, cargoClasses: ['bulk'] }, 'a locomotive cannot list cargo classes');

    // Wagon stats: capacity, speedLimit and cargo classes.
    bad({ ...openWagon, capacity: 0 }, 'capacity must be a positive integer');
    bad({ ...openWagon, speedLimit: 0 }, 'speedLimit must be greater than 0');
    bad({ ...openWagon, cargoClasses: [] }, 'wagon needs at least one cargo class');
    bad({ ...openWagon, cargoClasses: ['bulk', 'warp'] }, 'unknown cargo class warp');
    bad({ ...openWagon, cargoClasses: ['bulk', 'bulk'] }, 'duplicate cargo class bulk');
  });

  test('consist rules compute speed, capacity per class, purchase cost and running cost', () => {
    // Design examples: one locomotive plus its wagons.
    const yard = createConsist('yard_shunter', ['van_wagon', 'van_wagon'], TEST_REGISTRY);
    expect(getConsistSpeed(yard, TEST_REGISTRY)).toBe(2.8);
    expect(getConsistPurchaseCost(yard, TEST_REGISTRY)).toBe(12_800);
    expect(getConsistRunningCostPerDay(yard, TEST_REGISTRY)).toBeCloseTo(6.4, 10);
    expect(getConsistCapacity(yard, TEST_REGISTRY)).toBe(68);
    expect(getConsistCapacityByCargoClass(yard, TEST_REGISTRY)).toEqual({
      general: 68,
      bulk: 0,
      liquid: 0,
      chilled: 0,
      heavy: 68,
      mail: 0,
    });

    const bulk = createConsist('bulk_hauler', ['open_wagon', 'open_wagon', 'open_wagon', 'open_wagon', 'open_wagon'], TEST_REGISTRY);
    expect(getConsistSpeed(bulk, TEST_REGISTRY)).toBe(3.0);
    expect(getConsistPurchaseCost(bulk, TEST_REGISTRY)).toBe(26_000);
    expect(getConsistRunningCostPerDay(bulk, TEST_REGISTRY)).toBeCloseTo(15.5, 10);
    expect(getConsistCapacity(bulk, TEST_REGISTRY)).toBe(200);
    expect(getConsistCapacityByCargoClass(bulk, TEST_REGISTRY)).toEqual({
      general: 0,
      bulk: 200,
      liquid: 0,
      chilled: 0,
      heavy: 0,
      mail: 0,
    });

    const parcel = createConsist('rapid_freight', ['mail_wagon', 'mail_wagon', 'mail_wagon', 'mail_wagon'], TEST_REGISTRY);
    expect(getConsistSpeed(parcel, TEST_REGISTRY)).toBe(6.0);
    expect(getConsistPurchaseCost(parcel, TEST_REGISTRY)).toBe(50_000);
    expect(getConsistRunningCostPerDay(parcel, TEST_REGISTRY)).toBeCloseTo(20, 10);
    expect(getConsistCapacity(parcel, TEST_REGISTRY)).toBe(96);
    expect(getConsistCapacityByCargoClass(parcel, TEST_REGISTRY)).toEqual({
      general: 0,
      bulk: 0,
      liquid: 0,
      chilled: 0,
      heavy: 0,
      mail: 96,
    });

    const titan = createConsist('e_titan', Array(10).fill('open_wagon'), TEST_REGISTRY);
    expect(getConsistSpeed(titan, TEST_REGISTRY)).toBe(4.2);
    expect(getConsistPurchaseCost(titan, TEST_REGISTRY)).toBe(92_000);
    expect(getConsistRunningCostPerDay(titan, TEST_REGISTRY)).toBeCloseTo(24.5, 10);
    expect(getConsistCapacity(titan, TEST_REGISTRY)).toBe(400);
    expect(getConsistCapacityByCargoClass(titan, TEST_REGISTRY).bulk).toBe(400);

    // Speed uses the lowest limit: the wagon limit can slow the loco and the loco can slow fast wagons.
    expect(getConsistSpeed(createConsist('express_loco', ['open_wagon'], TEST_REGISTRY), TEST_REGISTRY)).toBe(4.2);
    expect(getConsistSpeed(createConsist('express_loco', ['mail_wagon'], TEST_REGISTRY), TEST_REGISTRY)).toBe(5.4);
    expect(
      getConsistSpeed(createConsist('express_loco', ['flat_wagon', 'mail_wagon'], TEST_REGISTRY), TEST_REGISTRY),
    ).toBe(5.0);
    expect(
      getConsistSpeed(createConsist('rapid_freight', ['open_wagon', 'reefer_wagon'], TEST_REGISTRY), TEST_REGISTRY),
    ).toBe(4.2);

    // Mixed consist: each cargo class adds the capacity of every wagon that carries it.
    const mixed = createConsist(
      'express_loco',
      ['open_wagon', 'van_wagon', 'tank_wagon', 'reefer_wagon', 'mail_wagon'],
      TEST_REGISTRY,
    );
    const before = JSON.stringify(mixed);
    const caps = getConsistCapacityByCargoClass(mixed, TEST_REGISTRY);
    expect(Object.keys(caps)).toEqual([...CARGO_CLASSES]);
    expect(caps).toEqual({ general: 34, bulk: 40, liquid: 36, chilled: 30, heavy: 34, mail: 24 });
    expect(getConsistCapacity(mixed, TEST_REGISTRY)).toBe(164);
    expect(getConsistPurchaseCost(mixed, TEST_REGISTRY)).toBe(26_000 + 2_200 + 2_400 + 2_600 + 3_000 + 2_000);
    expect(getConsistRunningCostPerDay(mixed, TEST_REGISTRY)).toBeCloseTo(13 + 1.5 + 1.2 + 1.4 + 2 + 1, 10);

    // Capacity per cargo ID follows the cargo class of each cargo.
    expect(getConsistCapacityForCargo(mixed, 'grain', TEST_REGISTRY)).toBe(40);
    expect(getConsistCapacityForCargo(mixed, 'logs', TEST_REGISTRY)).toBe(40);
    expect(getConsistCapacityForCargo(mixed, 'stone', TEST_REGISTRY)).toBe(40);
    expect(getConsistCapacityForCargo(mixed, 'coal', TEST_REGISTRY)).toBe(40);
    expect(getConsistCapacityForCargo(mixed, 'flour', TEST_REGISTRY)).toBe(34);
    expect(getConsistCapacityForCargo(mixed, 'parcels', TEST_REGISTRY)).toBe(34);
    expect(getConsistCapacityForCargo(mixed, 'steel', TEST_REGISTRY)).toBe(34);
    expect(getConsistCapacityForCargo(mixed, 'machinery', TEST_REGISTRY)).toBe(34);
    expect(getConsistCapacityForCargo(mixed, 'crude_oil', TEST_REGISTRY)).toBe(36);
    expect(getConsistCapacityForCargo(mixed, 'fuel', TEST_REGISTRY)).toBe(36);
    expect(getConsistCapacityForCargo(mixed, 'chemicals', TEST_REGISTRY)).toBe(36);
    expect(getConsistCapacityForCargo(mixed, 'bread', TEST_REGISTRY)).toBe(30);
    expect(getConsistCapacityForCargo(mixed, 'milk', TEST_REGISTRY)).toBe(30);
    expect(getConsistCapacityForCargo(mixed, 'medicine', TEST_REGISTRY)).toBe(30);
    expect(getConsistCapacityForCargo(mixed, 'mail', TEST_REGISTRY)).toBe(24);
    expect(() => getConsistCapacityForCargo(mixed, 'unobtainium', TEST_REGISTRY)).toThrow(
      'Unknown cargo type: unobtainium.',
    );

    // A lone locomotive has no capacity and no cargo classes.
    const lone = createConsist('yard_shunter', [], TEST_REGISTRY);
    expect(getConsistSpeed(lone, TEST_REGISTRY)).toBe(2.8);
    expect(getConsistPurchaseCost(lone, TEST_REGISTRY)).toBe(8_000);
    expect(getConsistRunningCostPerDay(lone, TEST_REGISTRY)).toBeCloseTo(4, 10);
    expect(getConsistCapacity(lone, TEST_REGISTRY)).toBe(0);
    expect(getConsistCapacityByCargoClass(lone, TEST_REGISTRY)).toEqual({
      general: 0,
      bulk: 0,
      liquid: 0,
      chilled: 0,
      heavy: 0,
      mail: 0,
    });

    // Getters are pure and give fresh objects.
    expect(JSON.stringify(mixed)).toBe(before);
    const capsAgain = getConsistCapacityByCargoClass(mixed, TEST_REGISTRY);
    expect(capsAgain).not.toBe(caps);
    capsAgain.bulk = 999;
    expect(getConsistCapacityByCargoClass(mixed, TEST_REGISTRY).bulk).toBe(40);
    expect(caps.bulk).toBe(40);
  });

  test('effective hill follows the loaded wagon formula and clamps to 1', () => {
    // Formula: max(1, loco.hill - max(0, ceil((loadedWagons - loco.pullFree) / 4))).
    const hillTrain = createConsist('test_hill_loco', Array(10).fill('open_wagon'), TEST_REGISTRY);
    expect(getConsistEffectiveHill(hillTrain, TEST_REGISTRY, 0)).toBe(5);
    expect(getConsistEffectiveHill(hillTrain, TEST_REGISTRY, 1)).toBe(5);
    expect(getConsistEffectiveHill(hillTrain, TEST_REGISTRY, 2)).toBe(4);
    expect(getConsistEffectiveHill(hillTrain, TEST_REGISTRY, 4)).toBe(4);
    expect(getConsistEffectiveHill(hillTrain, TEST_REGISTRY, 5)).toBe(4);
    expect(getConsistEffectiveHill(hillTrain, TEST_REGISTRY, 6)).toBe(3);
    expect(getConsistEffectiveHill(hillTrain, TEST_REGISTRY, 9)).toBe(3);
    expect(getConsistEffectiveHill(hillTrain, TEST_REGISTRY, 10)).toBe(2);

    // Hill never drops below 1.
    const flatTrain = createConsist('flat_hill_loco', Array(10).fill('open_wagon'), TEST_REGISTRY);
    expect(getConsistEffectiveHill(flatTrain, TEST_REGISTRY, 0)).toBe(1);
    expect(getConsistEffectiveHill(flatTrain, TEST_REGISTRY, 1)).toBe(1);
    expect(getConsistEffectiveHill(flatTrain, TEST_REGISTRY, 10)).toBe(1);

    // Design values: yard shunter hill 2, pull 2, 3 wagons.
    const yard = createConsist('yard_shunter', ['van_wagon', 'van_wagon', 'van_wagon'], TEST_REGISTRY);
    expect(getConsistEffectiveHill(yard, TEST_REGISTRY, 0)).toBe(2);
    expect(getConsistEffectiveHill(yard, TEST_REGISTRY, 1)).toBe(2);
    expect(getConsistEffectiveHill(yard, TEST_REGISTRY, 2)).toBe(2);
    expect(getConsistEffectiveHill(yard, TEST_REGISTRY, 3)).toBe(1);

    // Bulk hauler hill 5, pull 4, 6 wagons: 1 loaded over pull drops 1 step.
    const bulk = createConsist('bulk_hauler', Array(6).fill('open_wagon'), TEST_REGISTRY);
    expect(getConsistEffectiveHill(bulk, TEST_REGISTRY, 4)).toBe(5);
    expect(getConsistEffectiveHill(bulk, TEST_REGISTRY, 5)).toBe(4);
    expect(getConsistEffectiveHill(bulk, TEST_REGISTRY, 6)).toBe(4);

    // E-Titan hill 5, pull 7, 10 wagons.
    const titan = createConsist('e_titan', Array(10).fill('open_wagon'), TEST_REGISTRY);
    expect(getConsistEffectiveHill(titan, TEST_REGISTRY, 7)).toBe(5);
    expect(getConsistEffectiveHill(titan, TEST_REGISTRY, 8)).toBe(4);
    expect(getConsistEffectiveHill(titan, TEST_REGISTRY, 10)).toBe(4);

    // Default loaded count reads wagon cargo: only cargo with amount > 0 counts as loaded.
    const defaultYard = createConsist('yard_shunter', ['van_wagon', 'van_wagon', 'van_wagon'], TEST_REGISTRY);
    expect(getLoadedWagonCount(defaultYard)).toBe(0);
    expect(getConsistEffectiveHill(defaultYard, TEST_REGISTRY)).toBe(2);
    defaultYard.wagons[0].cargo = { typeId: 'flour', amount: 10 };
    expect(getLoadedWagonCount(defaultYard)).toBe(1);
    expect(getConsistEffectiveHill(defaultYard, TEST_REGISTRY)).toBe(2);
    defaultYard.wagons[1].cargo = { typeId: 'flour', amount: 0 };
    expect(getLoadedWagonCount(defaultYard)).toBe(1);
    expect(getConsistEffectiveHill(defaultYard, TEST_REGISTRY)).toBe(2);
    defaultYard.wagons[1].cargo = { typeId: 'steel', amount: 5 };
    expect(getLoadedWagonCount(defaultYard)).toBe(2);
    expect(getConsistEffectiveHill(defaultYard, TEST_REGISTRY)).toBe(2);
    defaultYard.wagons[2].cargo = { typeId: 'flour', amount: 1 };
    expect(getLoadedWagonCount(defaultYard)).toBe(3);
    expect(getConsistEffectiveHill(defaultYard, TEST_REGISTRY)).toBe(1);

    // Odd explicit counts floor, clamp to the wagon count, and NaN falls back to the cargo count.
    const yardCheck = createConsist('yard_shunter', ['van_wagon', 'van_wagon', 'van_wagon'], TEST_REGISTRY);
    yardCheck.wagons[0].cargo = { typeId: 'flour', amount: 10 };
    expect(getConsistEffectiveHill(yardCheck, TEST_REGISTRY, -5)).toBe(2);
    expect(getConsistEffectiveHill(yardCheck, TEST_REGISTRY, 2.9)).toBe(2);
    expect(getConsistEffectiveHill(yardCheck, TEST_REGISTRY, 3.9)).toBe(1);
    expect(getConsistEffectiveHill(yardCheck, TEST_REGISTRY, 99)).toBe(1);
    expect(getConsistEffectiveHill(yardCheck, TEST_REGISTRY, Number.NaN)).toBe(2);
    expect(getLoadedWagonCount(yardCheck)).toBe(1);

    expect(() => getLoadedWagonCount({ loco: yardCheck.loco, wagons: [null] } as unknown as TrainConsist)).toThrow(
      'Invalid train consist',
    );
  });

  test('unit condition and reliability use the weakest unit', () => {
    const train = createConsist('freight_hauler', ['open_wagon', 'van_wagon'], TEST_REGISTRY);
    expect(getConsistCondition(train)).toBe(1);
    expect(getWeakestUnit(train)).toEqual({
      role: 'loco',
      index: 0,
      typeId: 'freight_hauler',
      condition: 1,
    });
    expect(getConsistReliability(train, TEST_REGISTRY)).toBeCloseTo(0.86, 10);

    // Weakest unit is the locomotive: base reliability times its own condition.
    const locoWorn = copyConsist(train);
    locoWorn.loco.condition = 0.5;
    locoWorn.wagons[0].condition = 0.9;
    locoWorn.wagons[1].condition = 0.8;
    expect(getConsistCondition(locoWorn)).toBe(0.5);
    expect(getWeakestUnit(locoWorn)).toEqual({
      role: 'loco',
      index: 0,
      typeId: 'freight_hauler',
      condition: 0.5,
    });
    expect(getConsistReliability(locoWorn, TEST_REGISTRY)).toBeCloseTo(0.43, 10);

    // Weakest unit is a wagon.
    const wagonWorn = copyConsist(train);
    wagonWorn.loco.condition = 1;
    wagonWorn.wagons[0].condition = 0.4;
    wagonWorn.wagons[1].condition = 0.9;
    expect(getConsistCondition(wagonWorn)).toBe(0.4);
    expect(getWeakestUnit(wagonWorn)).toEqual({
      role: 'wagon',
      index: 0,
      typeId: 'open_wagon',
      condition: 0.4,
    });
    expect(getConsistReliability(wagonWorn, TEST_REGISTRY)).toBeCloseTo(0.36, 10);

    const secondWagonWorn = copyConsist(train);
    secondWagonWorn.wagons[1].condition = 0.3;
    expect(getConsistCondition(secondWagonWorn)).toBe(0.3);
    expect(getWeakestUnit(secondWagonWorn)).toEqual({
      role: 'wagon',
      index: 1,
      typeId: 'van_wagon',
      condition: 0.3,
    });
    expect(getConsistReliability(secondWagonWorn, TEST_REGISTRY)).toBeCloseTo(0.94 * 0.3, 10);

    // Ties keep the earlier unit: the locomotive first.
    const tie = copyConsist(train);
    tie.loco.condition = 0.5;
    tie.wagons[0].condition = 0.5;
    expect(getWeakestUnit(tie).role).toBe('loco');
    expect(getWeakestUnit(tie).index).toBe(0);
    expect(getConsistCondition(tie)).toBe(0.5);

    // Reliability uses the weakest unit, not the average or the strongest.
    const fastWorn = copyConsist(train);
    fastWorn.loco.condition = 0.9;
    fastWorn.wagons[0].condition = 0.5;
    fastWorn.wagons[1].condition = 1;
    expect(getConsistReliability(fastWorn, TEST_REGISTRY)).toBeCloseTo(0.45, 10);

    // A lone locomotive uses its own condition and reliability.
    const lone = createConsist('yard_shunter', [], TEST_REGISTRY);
    lone.loco.condition = 0.25;
    expect(getConsistCondition(lone)).toBe(0.25);
    expect(getConsistReliability(lone, TEST_REGISTRY)).toBeCloseTo(0.86 * 0.25, 10);

    // Out-of-range conditions fail validation and direct condition reads.
    const badLocoCondition: TrainConsist = { loco: { typeId: 'freight_hauler', condition: 1.2 }, wagons: [] };
    expect(validateConsist(badLocoCondition, TEST_REGISTRY).ok).toBe(false);
    expect(() => getConsistCondition(badLocoCondition)).toThrow('Invalid train consist');
    expect(() => getWeakestUnit(badLocoCondition)).toThrow('Invalid train consist');
    const badWagonCondition: TrainConsist = {
      loco: { typeId: 'freight_hauler', condition: 1 },
      wagons: [{ typeId: 'open_wagon', condition: -0.1, cargo: null }],
    };
    expect(validateConsist(badWagonCondition, TEST_REGISTRY).errors.join(' ')).toContain(
      'Wagon 0 condition must be between 0 and 1.',
    );
    expect(() => getConsistCondition(badWagonCondition)).toThrow('Invalid train consist');
    expect(() => getWeakestUnit(null as unknown as TrainConsist)).toThrow('Invalid train consist');
  });

  test('rail depot actions add, remove and swap wagons and keep one loco within maxWagons', () => {
    expect(CONSIST_DEPOT_KIND).toBe('rail_depot');

    // Construction gives full condition and empty wagons.
    const built = createConsist('yard_shunter', ['van_wagon', 'open_wagon'], TEST_REGISTRY);
    expect(built).toEqual({
      loco: { typeId: 'yard_shunter', condition: 1 },
      wagons: [
        { typeId: 'van_wagon', condition: 1, cargo: null },
        { typeId: 'open_wagon', condition: 1, cargo: null },
      ],
    });
    expect(() => createConsist('small_truck', [], TEST_REGISTRY)).toThrow('Type small_truck is not a locomotive.');
    expect(() => createConsist('nope', [], TEST_REGISTRY)).toThrow('Unknown vehicle type: nope.');
    expect(() => createConsist('yard_shunter', ['nope'], TEST_REGISTRY)).toThrow('Unknown wagon type: nope.');
    expect(() => createConsist('yard_shunter', ['yard_shunter'], TEST_REGISTRY)).toThrow('is not a wagon');
    expect(() => createConsist('yard_shunter', ['small_truck'], TEST_REGISTRY)).toThrow('is not a wagon');
    expect(() => createConsist('yard_shunter', Array(4).fill('open_wagon'), TEST_REGISTRY)).toThrow(
      'Locomotive yard_shunter can pull at most 3 wagons.',
    );
    expect(() => createConsist('', [], TEST_REGISTRY)).toThrow('needs a locomotive type ID');
    expect(() => createConsist('yard_shunter', 'open_wagon' as unknown as unknown[], TEST_REGISTRY)).toThrow(
      'must be a list',
    );

    const railDepot = depot();

    // Add wagons up to maxWagons, then reject the next one.
    const empty = createConsist('yard_shunter', [], TEST_REGISTRY);
    const emptyBefore = JSON.stringify(empty);
    const one = expectOk(addWagon(empty, 'van_wagon', railDepot));
    expect(one.wagons.map((w) => w.typeId)).toEqual(['van_wagon']);
    expect(one.wagons[0]).toEqual({ typeId: 'van_wagon', condition: 1, cargo: null });
    const two = expectOk(addWagon(one, 'open_wagon', railDepot));
    const three = expectOk(addWagon(two, 'tank_wagon', railDepot));
    expect(three.wagons.map((w) => w.typeId)).toEqual(['van_wagon', 'open_wagon', 'tank_wagon']);
    expect(three.loco).toEqual({ typeId: 'yard_shunter', condition: 1 });
    expectFail(addWagon(three, 'flat_wagon', railDepot), 'Locomotive yard_shunter can pull at most 3 wagons.');
    expect(JSON.stringify(empty)).toBe(emptyBefore);
    expect(empty.wagons).toEqual([]);

    // E-Titan pulls its full 10 wagons and rejects an eleventh.
    let titan = createConsist('e_titan', [], TEST_REGISTRY);
    for (let i = 0; i < 10; i++) titan = expectOk(addWagon(titan, 'open_wagon', railDepot));
    expect(titan.wagons.length).toBe(10);
    expectFail(addWagon(titan, 'open_wagon', railDepot), 'Locomotive e_titan can pull at most 10 wagons.');

    // Bad wagon types.
    expectFail(addWagon(one, 'ghost_wagon', railDepot), 'Unknown wagon type: ghost_wagon.');
    expectFail(addWagon(one, 'yard_shunter', railDepot), 'Type yard_shunter is not a wagon.');
    expectFail(addWagon(one, 'small_truck', railDepot), 'Type small_truck is not a wagon.');
    expectFail(addWagon(one, '', railDepot), 'Wagon type ID must be a non-empty string.');
    expectFail(addWagon(one, 7, railDepot), 'Wagon type ID must be a non-empty string.');
    expectFail(addWagon(null, 'open_wagon', railDepot), 'Train consist must be an object.');

    // Results are fresh copies: changing a result never changes the input.
    const loaded = createConsist('freight_hauler', ['open_wagon'], TEST_REGISTRY);
    loaded.wagons[0].cargo = { typeId: 'grain', amount: 10 };
    loaded.wagons[0].condition = 0.6;
    const loadedBefore = JSON.stringify(loaded);
    const added = expectOk(addWagon(loaded, 'van_wagon', railDepot));
    expect(added.wagons[0]).not.toBe(loaded.wagons[0]);
    expect(added.wagons[0].cargo).not.toBe(loaded.wagons[0].cargo);
    added.wagons[0].cargo!.amount = 99;
    added.wagons[0].condition = 0.1;
    added.wagons[1].cargo = { typeId: 'flour', amount: 5 };
    expect(JSON.stringify(loaded)).toBe(loadedBefore);

    // Remove a wagon: the loco stays and other wagons keep their order and data.
    const threeTrain = createConsist('yard_shunter', ['open_wagon', 'van_wagon', 'tank_wagon'], TEST_REGISTRY);
    threeTrain.wagons[0].condition = 0.8;
    threeTrain.wagons[0].cargo = { typeId: 'grain', amount: 12 };
    threeTrain.wagons[2].condition = 0.6;
    const threeBefore = JSON.stringify(threeTrain);
    const removedMiddle = expectOk(removeWagon(threeTrain, 1, railDepot));
    expect(removedMiddle.wagons.map((w) => w.typeId)).toEqual(['open_wagon', 'tank_wagon']);
    expect(removedMiddle.loco).toEqual({ typeId: 'yard_shunter', condition: 1 });
    expect(removedMiddle.wagons[0]).toEqual({ typeId: 'open_wagon', condition: 0.8, cargo: { typeId: 'grain', amount: 12 } });
    expect(removedMiddle.wagons[1]).toEqual({ typeId: 'tank_wagon', condition: 0.6, cargo: null });
    expect(JSON.stringify(threeTrain)).toBe(threeBefore);

    // Removing index 0 removes the first wagon, not the locomotive.
    const removedFirst = expectOk(removeWagon(three, 0, railDepot));
    expect(removedFirst.wagons.map((w) => w.typeId)).toEqual(['open_wagon', 'tank_wagon']);
    expect(removedFirst.loco.typeId).toBe('yard_shunter');

    // Remove every wagon one by one: a lone locomotive is still a valid consist.
    let stripped: TrainConsist = removedFirst;
    stripped = expectOk(removeWagon(stripped, 0, railDepot));
    stripped = expectOk(removeWagon(stripped, 0, railDepot));
    expect(stripped.wagons).toEqual([]);
    expect(stripped.loco).toEqual({ typeId: 'yard_shunter', condition: 1 });
    expect(isValidConsist(stripped, TEST_REGISTRY)).toBe(true);
    expectFail(removeWagon(stripped, 0, railDepot), 'out of range');

    // Bad indexes.
    for (const badIndex of [-1, 3, 1.5, Number.NaN]) {
      expectFail(removeWagon(threeTrain, badIndex, railDepot), 'Wagon index');
      expectFail(removeWagon(threeTrain, badIndex, railDepot), 'out of range');
    }
    expectFail(removeWagon(threeTrain, '0' as unknown as number, railDepot), 'out of range');

    // Only an empty wagon can be removed.
    expectFail(removeWagon(threeTrain, 0, railDepot), 'Wagon 0 still holds 12 grain');
    const zeroCargo = createConsist('yard_shunter', ['open_wagon', 'van_wagon'], TEST_REGISTRY);
    zeroCargo.wagons[0].cargo = { typeId: 'grain', amount: 0 };
    const zeroRemoved = expectOk(removeWagon(zeroCargo, 0, railDepot));
    expect(zeroRemoved.wagons.map((w) => w.typeId)).toEqual(['van_wagon']);

    // Swap a wagon type: condition stays and the loco never changes.
    const swapBase = createConsist('freight_hauler', ['open_wagon', 'van_wagon'], TEST_REGISTRY);
    swapBase.wagons[0].condition = 0.7;
    const swapBefore = JSON.stringify(swapBase);
    const swapped = expectOk(swapWagon(swapBase, 0, 'tank_wagon', railDepot));
    expect(swapped.wagons.map((w) => w.typeId)).toEqual(['tank_wagon', 'van_wagon']);
    expect(swapped.wagons[0].condition).toBe(0.7);
    expect(swapped.wagons[0].cargo).toBeNull();
    expect(swapped.loco).toEqual({ typeId: 'freight_hauler', condition: 1 });
    expect(JSON.stringify(swapBase)).toBe(swapBefore);
    expect(swapped.wagons[0]).not.toBe(swapBase.wagons[0]);

    // Swapping to the same type is allowed and still copies.
    const sameSwap = expectOk(swapWagon(swapBase, 1, 'van_wagon', railDepot));
    expect(sameSwap).toEqual(swapBase);
    expect(sameSwap).not.toBe(swapBase);

    // Bad swap inputs.
    expectFail(swapWagon(swapBase, 0, 'ghost_wagon', railDepot), 'Unknown wagon type: ghost_wagon.');
    expectFail(swapWagon(swapBase, 0, 'yard_shunter', railDepot), 'Type yard_shunter is not a wagon.');
    expectFail(swapWagon(swapBase, 0, 'small_truck', railDepot), 'Type small_truck is not a wagon.');
    expectFail(swapWagon(swapBase, 0, '', railDepot), 'Wagon type ID must be a non-empty string.');
    expectFail(swapWagon(swapBase, 0, 3, railDepot), 'Wagon type ID must be a non-empty string.');
    for (const badIndex of [-1, 2, 1.5, Number.NaN]) {
      expectFail(swapWagon(swapBase, badIndex, 'tank_wagon', railDepot), 'Wagon index');
      expectFail(swapWagon(swapBase, badIndex, 'tank_wagon', railDepot), 'out of range');
    }
    expectFail(swapWagon(createConsist('yard_shunter', [], TEST_REGISTRY), 0, 'open_wagon', railDepot), 'out of range');

    // Loaded wagons can swap only to a wagon type that carries the cargo and has room.
    const vanFlour = createConsist('freight_hauler', ['van_wagon'], TEST_REGISTRY);
    vanFlour.wagons[0].cargo = { typeId: 'flour', amount: 20 };
    vanFlour.wagons[0].condition = 0.8;
    expectFail(swapWagon(vanFlour, 0, 'tank_wagon', railDepot), 'holds flour, which tank_wagon cannot carry');
    const flourToFlat = expectOk(swapWagon(vanFlour, 0, 'flat_wagon', railDepot));
    expect(flourToFlat.wagons[0]).toEqual({
      typeId: 'flat_wagon',
      condition: 0.8,
      cargo: { typeId: 'flour', amount: 20 },
    });
    expect(flourToFlat.wagons[0].cargo).not.toBe(vanFlour.wagons[0].cargo);
    expect(vanFlour.wagons[0].typeId).toBe('van_wagon');

    const vanSteel = createConsist('freight_hauler', ['van_wagon'], TEST_REGISTRY);
    vanSteel.wagons[0].cargo = { typeId: 'steel', amount: 34 };
    expectFail(swapWagon(vanSteel, 0, 'flat_wagon', railDepot), 'exceeds flat_wagon capacity 30');
    expectFail(swapWagon(vanSteel, 0, 'mail_wagon', railDepot), 'holds steel, which mail_wagon cannot carry');
    const steelToVan = expectOk(swapWagon(vanSteel, 0, 'van_wagon', railDepot));
    expect(steelToVan.wagons[0].cargo).toEqual({ typeId: 'steel', amount: 34 });

    const openGrain = createConsist('freight_hauler', ['open_wagon'], TEST_REGISTRY);
    openGrain.wagons[0].cargo = { typeId: 'grain', amount: 40 };
    expectFail(swapWagon(openGrain, 0, 'flat_wagon', railDepot), 'holds grain, which flat_wagon cannot carry');
    const grainToOpen = expectOk(swapWagon(openGrain, 0, 'open_wagon', railDepot));
    expect(grainToOpen.wagons[0].cargo).toEqual({ typeId: 'grain', amount: 40 });

    // Wagon changes need a rail depot: every other depot kind is rejected.
    for (const kind of ['road_depot', 'hangar', 'boatyard', 'truck_stop', 'nope']) {
      const wrong = depot(kind);
      expectFail(addWagon(swapBase, 'open_wagon', wrong), 'Train wagon changes need a rail depot');
      expectFail(removeWagon(swapBase, 0, wrong), 'Train wagon changes need a rail depot');
      expectFail(swapWagon(swapBase, 0, 'tank_wagon', wrong), 'Train wagon changes need a rail depot');
    }
    expectFail(
      addWagon(swapBase, 'open_wagon', undefined as unknown as ConsistActionOptions),
      'Train wagon changes need options with depotKind rail_depot.',
    );
    expectFail(
      removeWagon(swapBase, 0, { depotKind: 'rail_depot', registry: {} as unknown as VehicleRegistry }),
      'Consist action registry is not valid.',
    );
    expect(JSON.stringify(swapBase)).toBe(swapBefore);
  });

  test('mixed-wagon loading fills only compatible wagons and leaves other units unchanged', () => {
    const train = createConsist('freight_hauler', ['open_wagon', 'van_wagon', 'tank_wagon', 'open_wagon'], TEST_REGISTRY);
    const before = JSON.stringify(train);

    // Grain is bulk: both open wagons fill, the van and tank stay empty.
    const grain = expectLoadOk(loadConsistCargo(train, 'grain', 100, TEST_REGISTRY));
    expect(grain.loaded).toBe(80);
    expect(grain.remaining).toBe(20);
    expect(grain.consist.wagons.map((w) => w.cargo)).toEqual([
      { typeId: 'grain', amount: 40 },
      null,
      null,
      { typeId: 'grain', amount: 40 },
    ]);
    expect(grain.consist.loco).toEqual({ typeId: 'freight_hauler', condition: 1 });
    expect(JSON.stringify(train)).toBe(before);

    // The first compatible wagon fills first.
    const grainPartial = expectLoadOk(loadConsistCargo(train, 'grain', 30, TEST_REGISTRY));
    expect(grainPartial.loaded).toBe(30);
    expect(grainPartial.remaining).toBe(0);
    expect(grainPartial.consist.wagons.map((w) => w.cargo)).toEqual([
      { typeId: 'grain', amount: 30 },
      null,
      null,
      null,
    ]);

    // Fractional and zero amounts only load whole cargo units.
    const grainFraction = expectLoadOk(loadConsistCargo(train, 'grain', 4.9, TEST_REGISTRY));
    expect(grainFraction.loaded).toBe(4);
    expect(grainFraction.remaining).toBe(0);
    expect(grainFraction.consist.wagons[0].cargo).toEqual({ typeId: 'grain', amount: 4 });
    const grainZero = expectLoadOk(loadConsistCargo(train, 'grain', 0, TEST_REGISTRY));
    expect(grainZero.loaded).toBe(0);
    expect(grainZero.remaining).toBe(0);
    expect(grainZero.consist.wagons.every((w) => w.cargo === null)).toBe(true);

    // Flour is general: only the van wagon loads.
    const flour = expectLoadOk(loadConsistCargo(train, 'flour', 100, TEST_REGISTRY));
    expect(flour.loaded).toBe(34);
    expect(flour.remaining).toBe(66);
    expect(flour.consist.wagons.map((w) => w.cargo)).toEqual([
      null,
      { typeId: 'flour', amount: 34 },
      null,
      null,
    ]);

    // Crude oil is liquid: only the tank wagon loads.
    const oil = expectLoadOk(loadConsistCargo(train, 'crude_oil', 50, TEST_REGISTRY));
    expect(oil.loaded).toBe(36);
    expect(oil.remaining).toBe(14);
    expect(oil.consist.wagons.map((w) => w.cargo)).toEqual([
      null,
      null,
      { typeId: 'crude_oil', amount: 36 },
      null,
    ]);

    // Steel is heavy: the van wagon carries general and heavy, so it loads.
    const steel = expectLoadOk(loadConsistCargo(train, 'steel', 100, TEST_REGISTRY));
    expect(steel.loaded).toBe(34);
    expect(steel.remaining).toBe(66);
    expect(steel.consist.wagons.map((w) => w.cargo)).toEqual([
      null,
      { typeId: 'steel', amount: 34 },
      null,
      null,
    ]);

    // Bread is chilled: no wagon in this consist can carry it.
    const bread = expectLoadOk(loadConsistCargo(train, 'bread', 100, TEST_REGISTRY));
    expect(bread.loaded).toBe(0);
    expect(bread.remaining).toBe(100);
    expect(bread.consist.wagons.every((w) => w.cargo === null)).toBe(true);

    // Parcels are general cargo: the van wagon loads them.
    const parcels = expectLoadOk(loadConsistCargo(train, 'parcels', 100, TEST_REGISTRY));
    expect(parcels.loaded).toBe(34);
    expect(parcels.consist.wagons[1].cargo).toEqual({ typeId: 'parcels', amount: 34 });

    // Mixed cargo across wagons: top up the same cargo and skip wagons with another cargo.
    const mixed = createConsist('freight_hauler', ['open_wagon', 'van_wagon', 'tank_wagon', 'open_wagon'], TEST_REGISTRY);
    mixed.wagons[0].cargo = { typeId: 'grain', amount: 30 };
    mixed.wagons[1].cargo = { typeId: 'flour', amount: 10 };
    const mixedBefore = JSON.stringify(mixed);
    const topped = expectLoadOk(loadConsistCargo(mixed, 'grain', 50, TEST_REGISTRY));
    expect(topped.loaded).toBe(50);
    expect(topped.remaining).toBe(0);
    expect(topped.consist.wagons.map((w) => w.cargo)).toEqual([
      { typeId: 'grain', amount: 40 },
      { typeId: 'flour', amount: 10 },
      null,
      { typeId: 'grain', amount: 40 },
    ]);
    expect(JSON.stringify(mixed)).toBe(mixedBefore);

    // A wagon that holds one cargo type does not take another compatible cargo type.
    const steelAfterFlour = expectLoadOk(loadConsistCargo(topped.consist, 'steel', 100, TEST_REGISTRY));
    expect(steelAfterFlour.loaded).toBe(0);
    expect(steelAfterFlour.remaining).toBe(100);
    expect(steelAfterFlour.consist.wagons.map((w) => w.cargo)).toEqual(topped.consist.wagons.map((w) => w.cargo));

    // Same cargo tops up the van's flour and leaves the grain and tank wagons alone.
    const moreFlour = expectLoadOk(loadConsistCargo(topped.consist, 'flour', 100, TEST_REGISTRY));
    expect(moreFlour.loaded).toBe(24);
    expect(moreFlour.remaining).toBe(76);
    expect(moreFlour.consist.wagons.map((w) => w.cargo)).toEqual([
      { typeId: 'grain', amount: 40 },
      { typeId: 'flour', amount: 34 },
      null,
      { typeId: 'grain', amount: 40 },
    ]);

    // Results are fresh copies: changing a result never changes the input.
    expect(moreFlour.consist.wagons[1].cargo).not.toBe(mixed.wagons[1].cargo);
    moreFlour.consist.wagons[0].cargo!.amount = 1;
    expect(mixed.wagons[0].cargo).toEqual({ typeId: 'grain', amount: 30 });

    // Bad inputs fail and leave the consist alone.
    expectFail(loadConsistCargo(train, 'unobtainium', 10, TEST_REGISTRY), 'Unknown cargo type: unobtainium.');
    expectFail(loadConsistCargo(train, '', 10, TEST_REGISTRY), 'Cargo ID must be a non-empty string.');
    expectFail(loadConsistCargo(train, null, 10, TEST_REGISTRY), 'Cargo ID must be a non-empty string.');
    for (const badAmount of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expectFail(loadConsistCargo(train, 'grain', badAmount, TEST_REGISTRY), 'Available units must be a non-negative finite number.');
    }
    expectFail(
      loadConsistCargo(train, 'grain', '5' as unknown as number, TEST_REGISTRY),
      'Available units must be a non-negative finite number.',
    );
    expectFail(loadConsistCargo(null, 'grain', 10, TEST_REGISTRY), 'Train consist must be an object.');
    expectFail(
      loadConsistCargo(
        { loco: { typeId: 'freight_hauler', condition: 1 }, wagons: [{ typeId: 'ghost_wagon', condition: 1, cargo: null }] },
        'grain',
        10,
        TEST_REGISTRY,
      ),
      'Unknown wagon type: ghost_wagon.',
    );
    expect(JSON.stringify(train)).toBe(before);
  });

  test('consist validation saves and loads the consist with cargo and conditions', () => {
    const train = createConsist('freight_hauler', ['open_wagon', 'tank_wagon', 'mail_wagon'], TEST_REGISTRY);
    train.wagons[0].cargo = { typeId: 'grain', amount: 30 };
    train.wagons[0].condition = 0.7;
    train.wagons[1].cargo = { typeId: 'crude_oil', amount: 12 };
    train.wagons[1].condition = 0.9;
    train.wagons[2].condition = 0.5;

    expect(validateConsist(train, TEST_REGISTRY)).toEqual({ ok: true, errors: [] });
    expect(isValidConsist(train, TEST_REGISTRY)).toBe(true);

    // Serialize to compact JSON, then parse back to an equal but separate consist.
    const serialized = serializeConsist(train, TEST_REGISTRY);
    expect(typeof serialized).toBe('string');
    expect(JSON.parse(serialized)).toEqual({
      loco: { typeId: 'freight_hauler', condition: 1 },
      wagons: [
        { typeId: 'open_wagon', condition: 0.7, cargo: { typeId: 'grain', amount: 30 } },
        { typeId: 'tank_wagon', condition: 0.9, cargo: { typeId: 'crude_oil', amount: 12 } },
        { typeId: 'mail_wagon', condition: 0.5, cargo: null },
      ],
    });
    expect(serializeConsist(train, TEST_REGISTRY)).toBe(serialized);
    const parsed = parseConsist(serialized, TEST_REGISTRY);
    expect(parsed).toEqual(train);
    expect(parsed).not.toBe(train);
    expect(parsed!.loco).not.toBe(train.loco);
    expect(parsed!.wagons[0]).not.toBe(train.wagons[0]);
    expect(parsed!.wagons[0].cargo).not.toBe(train.wagons[0].cargo);
    parsed!.wagons[0].cargo!.amount = 1;
    parsed!.loco.condition = 0.2;
    parsed!.wagons.push({ typeId: 'open_wagon', condition: 1, cargo: null });
    expect(train.wagons[0].cargo!.amount).toBe(30);
    expect(train.loco.condition).toBe(1);
    expect(train.wagons.length).toBe(3);

    // Copy helper gives an independent deep copy.
    const copy = copyConsist(train);
    expect(copy).toEqual(train);
    expect(copy).not.toBe(train);
    expect(copy.wagons[1].cargo).not.toBe(train.wagons[1].cargo);
    copy.wagons[1].cargo!.amount = 99;
    copy.wagons.pop();
    expect(train.wagons[1].cargo!.amount).toBe(12);
    expect(train.wagons.length).toBe(3);

    // An empty-wagon consist and a lone locomotive round-trip too.
    const lone = createConsist('yard_shunter', [], TEST_REGISTRY);
    expect(parseConsist(serializeConsist(lone, TEST_REGISTRY), TEST_REGISTRY)).toEqual(lone);
    const empty = createConsist('e_titan', Array(10).fill('van_wagon'), TEST_REGISTRY);
    expect(parseConsist(serializeConsist(empty, TEST_REGISTRY), TEST_REGISTRY)).toEqual(empty);

    // Parse returns null for bad JSON, bad shapes and invalid consist data.
    const badConsist = (value: unknown, text: string): void => {
      const result = validateConsist(value, TEST_REGISTRY);
      expect(result.ok).toBe(false);
      expect(result.errors.join(' ')).toContain(text);
      expect(isValidConsist(value, TEST_REGISTRY)).toBe(false);
      expect(parseConsist(JSON.stringify(value), TEST_REGISTRY)).toBeNull();
    };

    for (const badJson of ['not json', '', null, 42, 'null', '[]', '{}']) {
      expect(parseConsist(badJson, TEST_REGISTRY)).toBeNull();
    }
    expect(() => serializeConsist(null, TEST_REGISTRY)).toThrow('Cannot serialize an invalid train consist.');
    expect(() => serializeConsist({ loco: train.loco, wagons: 'none' }, TEST_REGISTRY)).toThrow(
      'Cannot serialize an invalid train consist.',
    );

    badConsist(null, 'Train consist must be an object.');
    badConsist({ wagons: [] }, 'needs exactly one locomotive');
    badConsist({ loco: train.loco }, 'wagons must be a list');
    badConsist({ loco: train.loco, wagons: 'none' }, 'wagons must be a list');
    badConsist({ loco: { typeId: 'open_wagon', condition: 1 }, wagons: [] }, 'Type open_wagon is not a locomotive.');
    badConsist({ loco: { typeId: 'small_truck', condition: 1 }, wagons: [] }, 'Type small_truck is not a locomotive.');
    badConsist({ loco: { typeId: 'ghost_loco', condition: 1 }, wagons: [] }, 'Unknown vehicle type: ghost_loco.');
    badConsist({ loco: { condition: 1 }, wagons: [] }, 'locomotive needs a type ID');
    badConsist({ loco: { typeId: 'freight_hauler', condition: 1.5 }, wagons: [] }, 'locomotive condition must be between 0 and 1');
    badConsist(
      {
        loco: { typeId: 'freight_hauler', condition: 1, cargo: { typeId: 'grain', amount: 1 } },
        wagons: [],
      },
      'A locomotive cannot hold cargo.',
    );
    badConsist(
      { loco: train.loco, wagons: [{ typeId: 'yard_shunter', condition: 1, cargo: null }] },
      'Type yard_shunter is not a wagon.',
    );
    badConsist(
      { loco: train.loco, wagons: [{ typeId: 'small_truck', condition: 1, cargo: null }] },
      'Type small_truck is not a wagon.',
    );
    badConsist(
      { loco: train.loco, wagons: [{ typeId: 'ghost_wagon', condition: 1, cargo: null }] },
      'Unknown wagon type: ghost_wagon.',
    );
    badConsist({ loco: train.loco, wagons: [null] }, 'Wagon 0 must be an object.');
    badConsist(
      { loco: train.loco, wagons: [{ condition: 1, cargo: null }] },
      'Wagon 0 needs a type ID.',
    );
    badConsist(
      { loco: train.loco, wagons: [{ typeId: 'open_wagon', condition: -0.5, cargo: null }] },
      'Wagon 0 condition must be between 0 and 1.',
    );
    badConsist(
      { loco: train.loco, wagons: [{ typeId: 'open_wagon', condition: 1 }] },
      'Wagon 0 cargo must be null or hold a typeId and a whole non-negative amount.',
    );
    badConsist(
      { loco: train.loco, wagons: [{ typeId: 'open_wagon', condition: 1, cargo: { typeId: 'grain', amount: 41 } }] },
      'Wagon 0 load 41 exceeds capacity 40.',
    );
    badConsist(
      { loco: train.loco, wagons: [{ typeId: 'open_wagon', condition: 1, cargo: { typeId: 'grain', amount: -1 } }] },
      'whole non-negative amount',
    );
    badConsist(
      { loco: train.loco, wagons: [{ typeId: 'open_wagon', condition: 1, cargo: { typeId: 'grain', amount: 1.5 } }] },
      'whole non-negative amount',
    );
    badConsist(
      { loco: train.loco, wagons: [{ typeId: 'open_wagon', condition: 1, cargo: { typeId: 'flour', amount: 5 } }] },
      'Wagon 0 type open_wagon cannot carry flour.',
    );
    badConsist(
      { loco: train.loco, wagons: [{ typeId: 'open_wagon', condition: 1, cargo: { typeId: 'unobtainium', amount: 5 } }] },
      'Wagon 0 holds unknown cargo unobtainium.',
    );
    badConsist(
      { loco: train.loco, wagons: [{ typeId: 'open_wagon', condition: 1, cargo: 'grain' }] },
      'whole non-negative amount',
    );
    // The consist keeps one locomotive and obeys maxWagons.
    badConsist(
      { loco: { typeId: 'yard_shunter', condition: 1 }, wagons: Array(4).fill({ typeId: 'open_wagon', condition: 1, cargo: null }) },
      'Locomotive yard_shunter can pull at most 3 wagons.',
    );

    // The default registry holds only the starter truck, so rail types need the rail registry.
    expect(parseConsist(serialized)).toBeNull();
    expect(validateConsist(train).errors.join(' ')).toContain('Unknown vehicle type: freight_hauler.');
    expect(() => serializeConsist(train)).toThrow('Cannot serialize an invalid train consist.');
    expect(() => serializeConsist(train, TEST_REGISTRY)).not.toThrow();
  });

  test('consist bridges saved train vehicles and buy drafts, and railyard unloading clears one wagon', () => {
    const train = createConsist('freight_hauler', ['open_wagon', 'tank_wagon'], TEST_REGISTRY);
    train.loco.condition = 0.85;
    train.wagons[0].condition = 0.8;
    train.wagons[0].cargo = { typeId: 'grain', amount: 25 };
    train.wagons[1].condition = 0.9;
    train.wagons[1].cargo = { typeId: 'crude_oil', amount: 14 };
    const trainBefore = JSON.stringify(train);

    // Recipe fields match TrainVehicleDraft: typeId plus wagonTypeIds.
    const recipe = getConsistRecipe(train);
    expect(recipe).toEqual({ locoTypeId: 'freight_hauler', wagonTypeIds: ['open_wagon', 'tank_wagon'] });
    expect(createConsist(recipe.locoTypeId, recipe.wagonTypeIds, TEST_REGISTRY)).toEqual({
      loco: { typeId: 'freight_hauler', condition: 1 },
      wagons: [
        { typeId: 'open_wagon', condition: 1, cargo: null },
        { typeId: 'tank_wagon', condition: 1, cargo: null },
      ],
    });
    recipe.wagonTypeIds.push('mail_wagon');
    expect(getConsistRecipe(train).wagonTypeIds).toEqual(['open_wagon', 'tank_wagon']);
    expect(() => getConsistRecipe(null as unknown as TrainConsist)).toThrow('Invalid train consist');
    expect(() => getConsistRecipe({ loco: { typeId: '' }, wagons: [] } as unknown as TrainConsist)).toThrow(
      'Invalid train consist',
    );
    expect(() =>
      getConsistRecipe({ loco: { typeId: 'yard_shunter' }, wagons: [null] } as unknown as TrainConsist),
    ).toThrow('Invalid train consist');

    // Consist to VehicleUnit list for a saved train, with allocator IDs in loco-then-wagon order.
    let nextUnitId = 500;
    const units = consistToVehicleUnits(train, () => nextUnitId++, TEST_REGISTRY);
    expect(units.map((u) => u.id)).toEqual([500, 501, 502]);
    expect(units).toEqual([
      { id: 500, typeId: 'freight_hauler', condition: 0.85, mileage: 0, ageTicks: 0, cargo: null },
      { id: 501, typeId: 'open_wagon', condition: 0.8, mileage: 0, ageTicks: 0, cargo: { typeId: 'grain', amount: 25 } },
      { id: 502, typeId: 'tank_wagon', condition: 0.9, mileage: 0, ageTicks: 0, cargo: { typeId: 'crude_oil', amount: 14 } },
    ]);
    expect(units[1].cargo).not.toBe(train.wagons[0].cargo);
    units[1].cargo!.amount = 1;
    expect(train.wagons[0].cargo!.amount).toBe(25);
    expect(() => consistToVehicleUnits(train, () => 0, TEST_REGISTRY)).toThrow('positive integer');
    expect(() => consistToVehicleUnits(train, () => 1.5, TEST_REGISTRY)).toThrow('positive integer');
    expect(() => consistToVehicleUnits(train, () => 7, TEST_REGISTRY)).toThrow('Id 7 is already used.');
    expect(() =>
      consistToVehicleUnits(train, null as unknown as () => number, TEST_REGISTRY),
    ).toThrow('id allocator');
    expect(() => consistToVehicleUnits(null, () => 600, TEST_REGISTRY)).toThrow(
      'Train consist must be an object.',
    );
    expect(() => consistToVehicleUnits(train, () => 600)).toThrow('Unknown vehicle type: freight_hauler.');

    // A real saved train vehicle from the accepted fleet state reads back as the same consist.
    let fleetNext = 700;
    const fleet = createFleetState();
    const vehicle = addVehicle(
      fleet,
      {
        name: 'Freight Hauler 1',
        transport: 'train',
        typeId: 'freight_hauler',
        units: [
          { typeId: train.loco.typeId, condition: train.loco.condition, cargo: null },
          ...train.wagons.map((w) => ({ typeId: w.typeId, condition: w.condition, cargo: w.cargo })),
        ],
        tile: { x: 3, y: 4 },
      },
      () => fleetNext++,
    );
    expect(vehicle.units.map((u) => u.typeId)).toEqual(['freight_hauler', 'open_wagon', 'tank_wagon']);
    const fromVehicle = consistFromVehicle(vehicle, TEST_REGISTRY);
    expect(fromVehicle).toEqual(train);
    expect(fromVehicle).not.toBe(train);
    expect(fromVehicle.wagons[0].cargo).not.toBe(vehicle.units[1].cargo);
    // A saved unit cargo can change without changing the consist read earlier.
    vehicle.units[1].cargo!.amount = 2;
    expect(fromVehicle.wagons[0].cargo!.amount).toBe(25);

    // Plain transport + units data works too, so save migrations can call the bridge directly.
    const plainUnits = [
      { typeId: train.loco.typeId, condition: train.loco.condition, cargo: null },
      ...train.wagons.map((w) => ({ typeId: w.typeId, condition: w.condition, cargo: w.cargo })),
    ];
    expect(consistFromVehicle({ transport: 'train', units: plainUnits }, TEST_REGISTRY)).toEqual(train);

    // Bad vehicles and units are rejected with exact errors.
    expect(() => consistFromVehicle(null, TEST_REGISTRY)).toThrow('consistFromVehicle needs a train vehicle.');
    expect(() => consistFromVehicle({ transport: 'truck', units }, TEST_REGISTRY)).toThrow(
      'consistFromVehicle needs a train vehicle.',
    );
    expect(() => consistFromVehicle({ transport: 'train', units: [] }, TEST_REGISTRY)).toThrow(
      'Train vehicle needs at least one unit.',
    );
    expect(() => consistFromVehicle({ transport: 'train', units: [null] }, TEST_REGISTRY)).toThrow(
      'Train vehicle units must be objects.',
    );
    expect(() =>
      consistFromVehicle(
        { transport: 'train', units: [{ typeId: 'small_truck', condition: 1, cargo: null }] },
        TEST_REGISTRY,
      ),
    ).toThrow('Invalid train vehicle consist');
    expect(() =>
      consistFromVehicle(
        { transport: 'train', units: [{ typeId: 'freight_hauler', condition: 1, cargo: { typeId: 'grain', amount: 1 } }] },
        TEST_REGISTRY,
      ),
    ).toThrow('A locomotive cannot hold cargo.');
    expect(() =>
      consistFromVehicle(
        {
          transport: 'train',
          units: [
            { typeId: 'freight_hauler', condition: 1 },
            ...Array.from({ length: 6 }, () => ({ typeId: 'open_wagon', condition: 1, cargo: null })),
          ],
        },
        TEST_REGISTRY,
      ),
    ).toThrow('can pull at most 5 wagons');
    expect(() =>
      consistFromVehicle(
        {
          transport: 'train',
          units: [
            { typeId: 'freight_hauler', condition: 1 },
            { typeId: 'open_wagon', condition: 1, cargo: { typeId: 'flour', amount: 1 } },
          ],
        },
        TEST_REGISTRY,
      ),
    ).toThrow('cannot carry flour');
    expect(() =>
      consistFromVehicle(
        { transport: 'train', units: [{ typeId: 'freight_hauler', condition: 1 }, null] },
        TEST_REGISTRY,
      ),
    ).toThrow('Wagon 0 must be an object.');

    // Unload clears one wagon in a rail depot so the wagon can then be removed or swapped.
    const unloaded = expectOk(unloadWagon(train, 0, depot()));
    expect(unloaded.wagons[0]).toEqual({ typeId: 'open_wagon', condition: 0.8, cargo: null });
    expect(unloaded.wagons[1]).toEqual({
      typeId: 'tank_wagon',
      condition: 0.9,
      cargo: { typeId: 'crude_oil', amount: 14 },
    });
    expect(unloaded.loco).toEqual({ typeId: 'freight_hauler', condition: 0.85 });
    expect(unloaded.wagons[1].cargo).not.toBe(train.wagons[1].cargo);
    expect(JSON.stringify(train)).toBe(trainBefore);

    // Unloading an empty wagon is allowed and returns a fresh copy.
    const again = expectOk(unloadWagon(unloaded, 0, depot()));
    expect(again).toEqual(unloaded);
    expect(again).not.toBe(unloaded);

    // After unloading, removal and swapping work on the empty wagon.
    const afterUnload = expectOk(removeWagon(unloaded, 0, depot()));
    expect(afterUnload.wagons.map((w) => w.typeId)).toEqual(['tank_wagon']);
    const swappedAfterUnload = expectOk(swapWagon(unloaded, 0, 'mail_wagon', depot()));
    expect(swappedAfterUnload.wagons[0]).toEqual({ typeId: 'mail_wagon', condition: 0.8, cargo: null });

    // Bad indexes, depot kinds and inputs.
    expectFail(unloadWagon(train, -1, depot()), 'out of range');
    expectFail(unloadWagon(train, 2, depot()), 'out of range');
    expectFail(unloadWagon(train, 0.5, depot()), 'out of range');
    expectFail(unloadWagon(createConsist('yard_shunter', [], TEST_REGISTRY), 0, depot()), 'out of range');
    for (const kind of ['road_depot', 'hangar', 'boatyard']) {
      expectFail(unloadWagon(train, 0, depot(kind)), 'Train wagon changes need a rail depot');
    }
    expectFail(
      unloadWagon(train, 0, undefined as unknown as ConsistActionOptions),
      'Train wagon changes need options with depotKind rail_depot.',
    );
    expectFail(unloadWagon(null, 0, depot()), 'Train consist must be an object.');
  });

  test('rail type and consist sources are plain TypeScript with no Three.js or render imports', () => {
    const root = path.resolve(import.meta.dir, '../..');
    for (const rel of ['src/sim/fleet/consist.ts', 'src/data/vehicles/railTypes.ts']) {
      const source = readFileSync(path.join(root, rel), 'utf8');
      expect(source).not.toMatch(/\b(?:from|import|require)\s*\(?\s*['"](?:three|three\/[^'"]*)['"]/);
      expect(source).not.toMatch(/from\s+['"][^'"]*render[^'"]*['"]/);
    }
    // The data layer rail types import only the data layer.
    const railSource = readFileSync(path.join(root, 'src/data/vehicles/railTypes.ts'), 'utf8');
    expect(railSource).not.toMatch(/from\s+['"]\.\.\//);
    expect(railSource).toContain("from './types'");
    // Consist rules read vehicle types and stats from the existing fleet modules.
    const consistSource = readFileSync(path.join(root, 'src/sim/fleet/consist.ts'), 'utf8');
    expect(consistSource).toContain("from '../../data/vehicles/railTypes'");
    expect(consistSource).toContain("from './stats'");
  });
});
