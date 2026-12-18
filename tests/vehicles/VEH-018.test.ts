import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AIRCRAFT_VEHICLE_TYPES } from '../../src/data/vehicles/aircraft';
import {
  AIRPORT_CLASSES,
  CARGO_CLASSES,
  PLANE_CLASSES,
  VEHICLE_ERAS,
  isPlaneVehicleType,
  type AirportClass,
  type CargoClass,
  type PlaneClass,
  type VehicleEra,
} from '../../src/data/vehicles/types';
import {
  computeUnlockProgress,
  createUnlockState,
  createVehicleRegistry,
  getLockedVehicles,
  listVehicles,
} from '../../src/sim/unlocks/registry';

interface ExpectedAircraft {
  id: string;
  name: string;
  vehicleClass: PlaneClass;
  era: VehicleEra;
  introYear: number;
  purchaseCost: number;
  capacity: number;
  speedTilesPerSec: number;
  range: number;
  minAirport: AirportClass;
  runningCostPerDay: number;
  reliability: number;
  cargoClasses: CargoClass[];
  milestones: { stat: string; atLeast: number }[];
}

const EXPECTED: ExpectedAircraft[] = [
  { id: 'sky_hopper', name: 'Sky Hopper', vehicleClass: 'feeder', era: 1, introYear: 2000, purchaseCost: 12_000, capacity: 12, speedTilesPerSec: 3.5, range: 32, minAirport: 'airstrip', runningCostPerDay: 7, reliability: 0.86, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'routes', atLeast: 15 }] },
  { id: 'cargo_twin', name: 'Cargo Twin', vehicleClass: 'regional', era: 1, introYear: 2000, purchaseCost: 26_000, capacity: 26, speedTilesPerSec: 4.2, range: 64, minAirport: 'regional', runningCostPerDay: 13, reliability: 0.86, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'vehiclesOwned', atLeast: 20 }] },
  { id: 'freight_jet', name: 'Freight Jet', vehicleClass: 'jet', era: 1, introYear: 2001, purchaseCost: 52_000, capacity: 48, speedTilesPerSec: 6, range: 120, minAirport: 'international', runningCostPerDay: 24, reliability: 0.85, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'companyValue', atLeast: 250_000 }] },
  { id: 'sky_cruiser', name: 'Sky Cruiser', vehicleClass: 'wide_body', era: 1, introYear: 2001, purchaseCost: 95_000, capacity: 90, speedTilesPerSec: 6.2, range: 240, minAirport: 'international', runningCostPerDay: 42, reliability: 0.84, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'ownedByTransport.plane', atLeast: 3 }] },
  { id: 'field_hopper', name: 'Field Hopper', vehicleClass: 'feeder', era: 2, introYear: 2005, purchaseCost: 20_000, capacity: 16, speedTilesPerSec: 3.8, range: 36, minAirport: 'airstrip', runningCostPerDay: 9, reliability: 0.89, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'routes', atLeast: 15 }] },
  { id: 'regional_cargo', name: 'Regional Cargo', vehicleClass: 'regional', era: 2, introYear: 2005, purchaseCost: 42_000, capacity: 36, speedTilesPerSec: 4.7, range: 72, minAirport: 'regional', runningCostPerDay: 17, reliability: 0.89, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'deliveries', atLeast: 30 }] },
  { id: 'jet_freighter', name: 'Jet Freighter', vehicleClass: 'jet', era: 2, introYear: 2005, purchaseCost: 80_000, capacity: 64, speedTilesPerSec: 6.6, range: 135, minAirport: 'international', runningCostPerDay: 30, reliability: 0.88, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'companyValue', atLeast: 750_000 }] },
  { id: 'wide_body', name: 'Wide-Body', vehicleClass: 'wide_body', era: 2, introYear: 2005, purchaseCost: 150_000, capacity: 120, speedTilesPerSec: 6.8, range: 270, minAirport: 'international', runningCostPerDay: 54, reliability: 0.87, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'ownedByTransport.plane', atLeast: 5 }] },
  { id: 'metro_hopper', name: 'Metro Hopper', vehicleClass: 'feeder', era: 3, introYear: 2010, purchaseCost: 30_000, capacity: 20, speedTilesPerSec: 4.2, range: 40, minAirport: 'airstrip', runningCostPerDay: 11, reliability: 0.91, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'routes', atLeast: 25 }] },
  { id: 'regional_freighter', name: 'Regional Freighter', vehicleClass: 'regional', era: 3, introYear: 2010, purchaseCost: 62_000, capacity: 48, speedTilesPerSec: 5.2, range: 80, minAirport: 'regional', runningCostPerDay: 21, reliability: 0.91, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'deliveries', atLeast: 80 }] },
  { id: 'long_jet', name: 'Long Jet', vehicleClass: 'jet', era: 3, introYear: 2010, purchaseCost: 115_000, capacity: 84, speedTilesPerSec: 7.2, range: 150, minAirport: 'international', runningCostPerDay: 36, reliability: 0.9, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'companyValue', atLeast: 2_000_000 }] },
  { id: 'jumbo_freighter', name: 'Jumbo Freighter', vehicleClass: 'wide_body', era: 3, introYear: 2010, purchaseCost: 220_000, capacity: 160, speedTilesPerSec: 7.4, range: 300, minAirport: 'international', runningCostPerDay: 64, reliability: 0.89, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'ownedByTransport.plane', atLeast: 10 }] },
  { id: 'e_hopper', name: 'E-Hopper', vehicleClass: 'feeder', era: 4, introYear: 2015, purchaseCost: 48_000, capacity: 24, speedTilesPerSec: 4.6, range: 44, minAirport: 'airstrip', runningCostPerDay: 6, reliability: 0.93, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'routes', atLeast: 40 }] },
  { id: 'e_regional', name: 'E-Regional', vehicleClass: 'regional', era: 4, introYear: 2015, purchaseCost: 95_000, capacity: 56, speedTilesPerSec: 5.6, range: 90, minAirport: 'regional', runningCostPerDay: 12, reliability: 0.93, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'deliveries', atLeast: 150 }] },
  { id: 'e_jet', name: 'E-Jet', vehicleClass: 'jet', era: 4, introYear: 2015, purchaseCost: 170_000, capacity: 100, speedTilesPerSec: 7.6, range: 170, minAirport: 'international', runningCostPerDay: 22, reliability: 0.92, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'companyValue', atLeast: 5_000_000 }] },
  { id: 'e_jumbo', name: 'E-Jumbo', vehicleClass: 'wide_body', era: 4, introYear: 2015, purchaseCost: 320_000, capacity: 190, speedTilesPerSec: 7.8, range: 340, minAirport: 'international', runningCostPerDay: 38, reliability: 0.92, cargoClasses: ['general', 'mail', 'chilled', 'heavy'], milestones: [{ stat: 'ownedByTransport.plane', atLeast: 20 }] },
];

const REGISTRY = createVehicleRegistry(AIRCRAFT_VEHICLE_TYPES);

function aircraft(id: string) {
  const type = AIRCRAFT_VEHICLE_TYPES.find((candidate) => candidate.id === id);
  if (!type) throw new Error(`Missing aircraft ${id}`);
  return type;
}

describe('VEH-018 aircraft roster', () => {
  test('matches the FLT-015 aircraft table with 16 aircraft across 4 classes and 4 eras', () => {
    expect(AIRCRAFT_VEHICLE_TYPES.length).toBe(16);
    expect(EXPECTED.length).toBe(16);
    expect(AIRCRAFT_VEHICLE_TYPES.map((type) => type.id)).toEqual(EXPECTED.map((item) => item.id));
    expect(new Set(AIRCRAFT_VEHICLE_TYPES.map((type) => type.id)).size).toBe(16);
    expect(new Set(AIRCRAFT_VEHICLE_TYPES.map((type) => type.name)).size).toBe(16);

    for (const type of AIRCRAFT_VEHICLE_TYPES) {
      expect(type.transport).toBe('plane');
      expect(isPlaneVehicleType(type)).toBe(true);
      expect(PLANE_CLASSES).toContain(type.vehicleClass);
      expect(VEHICLE_ERAS).toContain(type.era);
      expect(type.unlock.starter).toBe(false);
      expect(type.unlock.year).toBe(type.introYear);
      expect(type.unlock.contract).toBeNull();
      expect(type.description.trim().length).toBeGreaterThan(0);
    }

    const counts = AIRCRAFT_VEHICLE_TYPES.reduce(
      (acc, type) => {
        acc.byClass[type.vehicleClass]++;
        acc.byEra[type.era]++;
        return acc;
      },
      {
        byClass: { feeder: 0, regional: 0, jet: 0, wide_body: 0 } as Record<PlaneClass, number>,
        byEra: { 1: 0, 2: 0, 3: 0, 4: 0 } as Record<VehicleEra, number>,
      },
    );
    expect(counts.byClass).toEqual({ feeder: 4, regional: 4, jet: 4, wide_body: 4 });
    expect(counts.byEra).toEqual({ 1: 4, 2: 4, 3: 4, 4: 4 });
  });

  test('every aircraft matches its stats, range, airport and cargo classes', () => {
    for (const expected of EXPECTED) {
      const type = aircraft(expected.id);
      expect(type.name).toBe(expected.name);
      expect(type.vehicleClass).toBe(expected.vehicleClass);
      expect(type.era).toBe(expected.era);
      expect(type.introYear).toBe(expected.introYear);
      expect(type.purchaseCost).toBe(expected.purchaseCost);
      expect(type.capacity).toBe(expected.capacity);
      expect(type.speedTilesPerSec).toBeCloseTo(expected.speedTilesPerSec, 10);
      expect(type.range).toBe(expected.range);
      expect(type.minAirport).toBe(expected.minAirport);
      expect(type.runningCostPerDay).toBeCloseTo(expected.runningCostPerDay, 10);
      expect(type.reliability).toBeCloseTo(expected.reliability, 10);
      expect([...type.cargoClasses]).toEqual(expected.cargoClasses);
      expect(type.unlock.milestones).toEqual(expected.milestones as typeof type.unlock.milestones);
      expect(type.id).toMatch(/^[a-z][a-z0-9_]*$/);
      for (const cargoClass of type.cargoClasses) expect(CARGO_CLASSES).toContain(cargoClass);
      expect(AIRPORT_CLASSES).toContain(type.minAirport);
      for (const color of [type.primaryColor, type.secondaryColor]) {
        expect(Number.isInteger(color)).toBe(true);
        expect(color).toBeGreaterThanOrEqual(0);
        expect(color).toBeLessThanOrEqual(0xffffff);
      }
      expect(JSON.parse(JSON.stringify(type))).toEqual(type);
    }

    // Class rules: minimum airport and cargo classes are fixed by class.
    for (const type of AIRCRAFT_VEHICLE_TYPES) {
      expect([...type.cargoClasses]).toEqual(['general', 'mail', 'chilled', 'heavy']);
      if (type.vehicleClass === 'feeder') expect(type.minAirport).toBe('airstrip');
      else if (type.vehicleClass === 'regional') expect(type.minAirport).toBe('regional');
      else expect(type.minAirport).toBe('international');
    }
    // Range and capacity grow with era inside each class.
    for (const cls of PLANE_CLASSES) {
      const line = AIRCRAFT_VEHICLE_TYPES.filter((type) => type.vehicleClass === cls);
      for (let i = 1; i < line.length; i++) {
        expect(line[i]!.range).toBeGreaterThan(line[i - 1]!.range);
        expect(line[i]!.capacity).toBeGreaterThan(line[i - 1]!.capacity);
      }
    }
  });

  test('registry validation passes and selectors filter aircraft', () => {
    expect(REGISTRY.types.length).toBe(16);
    expect(REGISTRY.byId.size).toBe(16);
    expect([...REGISTRY.transports]).toEqual(['plane']);
    expect([...REGISTRY.classes].sort()).toEqual(['feeder', 'jet', 'regional', 'wide_body']);
    expect([...REGISTRY.eras]).toEqual([1, 2, 3, 4]);

    const lockedAtStart = getLockedVehicles(createUnlockState(), 2000, REGISTRY);
    expect(lockedAtStart.length).toBe(16);
    const feeders = listVehicles({ transport: 'plane', vehicleClass: 'feeder' }, null, 0, REGISTRY);
    expect(feeders.map((type) => type.id)).toEqual(['sky_hopper', 'field_hopper', 'metro_hopper', 'e_hopper']);
    const era4 = listVehicles({ transport: 'plane', era: 4 }, null, 0, REGISTRY);
    expect(era4.map((type) => type.id)).toEqual(['e_hopper', 'e_regional', 'e_jet', 'e_jumbo']);
  });

  test('unlock rules match year and milestone needs', () => {
    for (const expected of EXPECTED) {
      const type = aircraft(expected.id);
      const early = createUnlockState();
      for (const milestone of expected.milestones) early.milestones[milestone.stat] = milestone.atLeast;
      expect(computeUnlockProgress(type, early, expected.introYear - 1).unlocked).toBe(false);

      const fresh = computeUnlockProgress(type, createUnlockState(), expected.introYear);
      expect(fresh.unlocked).toBe(false);
      expect(fresh.milestones.map((item) => ({ stat: item.stat, atLeast: item.atLeast, current: item.current }))).toEqual(
        expected.milestones.map((item) => ({ ...item, current: 0 })),
      );

      const ready = createUnlockState();
      for (const milestone of expected.milestones) ready.milestones[milestone.stat] = milestone.atLeast;
      const unlocked = computeUnlockProgress(type, ready, expected.introYear);
      expect(unlocked.unlocked).toBe(true);
      expect(unlocked.via).toBe('requirements');
    }
  });

  test('aircraft data source is plain TypeScript with no Three.js imports', () => {
    const source = readFileSync(fileURLToPath(new URL('../../src/data/vehicles/aircraft.ts', import.meta.url)), 'utf8');
    expect(source).not.toContain("from 'three'");
    expect(source).not.toContain('from "three"');
    expect(source).not.toContain('/render/');
  });
});
