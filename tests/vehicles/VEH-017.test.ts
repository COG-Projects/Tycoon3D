import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SHIP_VEHICLE_TYPES } from '../../src/data/vehicles/ships';
import {
  BOAT_CLASSES,
  CARGO_CLASSES,
  VEHICLE_ERAS,
  isBoatVehicleType,
  type BoatClass,
  type CargoClass,
  type VehicleEra,
} from '../../src/data/vehicles/types';
import {
  computeUnlockProgress,
  createUnlockState,
  createVehicleRegistry,
  getLockedVehicles,
  listVehicles,
} from '../../src/sim/unlocks/registry';
import { completeContract } from '../../src/sim/unlocks/state';

interface ExpectedShip {
  id: string;
  name: string;
  vehicleClass: BoatClass;
  era: VehicleEra;
  introYear: number;
  purchaseCost: number;
  capacity: number;
  speedTilesPerSec: number;
  draft: 0 | 1 | 2;
  runningCostPerDay: number;
  reliability: number;
  cargoClasses: CargoClass[];
  milestones: { stat: string; atLeast: number }[];
  contract: string | null;
}

const EXPECTED: ExpectedShip[] = [
  { id: 'river_barge', name: 'River Barge', vehicleClass: 'barge', era: 1, introYear: 2000, purchaseCost: 9_000, capacity: 30, speedTilesPerSec: 1.8, draft: 0, runningCostPerDay: 4.5, reliability: 0.87, cargoClasses: ['bulk', 'general'], milestones: [{ stat: 'routes', atLeast: 10 }], contract: null },
  { id: 'coastal_coaster', name: 'Coastal Coaster', vehicleClass: 'coaster', era: 1, introYear: 2000, purchaseCost: 22_000, capacity: 56, speedTilesPerSec: 2.4, draft: 1, runningCostPerDay: 9, reliability: 0.86, cargoClasses: ['general', 'bulk', 'heavy'], milestones: [{ stat: 'vehiclesOwned', atLeast: 30 }], contract: null },
  { id: 'harbour_tanker', name: 'Harbour Tanker', vehicleClass: 'tanker', era: 1, introYear: 2001, purchaseCost: 30_000, capacity: 60, speedTilesPerSec: 2.2, draft: 1, runningCostPerDay: 12, reliability: 0.85, cargoClasses: ['liquid'], milestones: [], contract: 'fuel_run' },
  { id: 'container_coaster', name: 'Container Coaster', vehicleClass: 'container', era: 1, introYear: 2001, purchaseCost: 48_000, capacity: 110, speedTilesPerSec: 2.6, draft: 2, runningCostPerDay: 20, reliability: 0.84, cargoClasses: ['general', 'heavy', 'chilled'], milestones: [{ stat: 'companyValue', atLeast: 250_000 }], contract: null },
  { id: 'canal_barge', name: 'Canal Barge', vehicleClass: 'barge', era: 2, introYear: 2005, purchaseCost: 15_000, capacity: 44, speedTilesPerSec: 2.2, draft: 0, runningCostPerDay: 6, reliability: 0.89, cargoClasses: ['bulk', 'general'], milestones: [{ stat: 'routes', atLeast: 20 }], contract: null },
  { id: 'coastal_freighter', name: 'Coastal Freighter', vehicleClass: 'coaster', era: 2, introYear: 2005, purchaseCost: 38_000, capacity: 84, speedTilesPerSec: 2.9, draft: 1, runningCostPerDay: 12, reliability: 0.89, cargoClasses: ['general', 'bulk', 'heavy'], milestones: [{ stat: 'deliveries', atLeast: 100 }], contract: null },
  { id: 'product_tanker', name: 'Product Tanker', vehicleClass: 'tanker', era: 2, introYear: 2005, purchaseCost: 52_000, capacity: 92, speedTilesPerSec: 2.7, draft: 1, runningCostPerDay: 16, reliability: 0.88, cargoClasses: ['liquid'], milestones: [], contract: 'chem_run' },
  { id: 'boxship', name: 'Boxship', vehicleClass: 'container', era: 2, introYear: 2005, purchaseCost: 82_000, capacity: 170, speedTilesPerSec: 3.1, draft: 2, runningCostPerDay: 27, reliability: 0.87, cargoClasses: ['general', 'heavy', 'chilled'], milestones: [{ stat: 'ownedByTransport.boat', atLeast: 3 }], contract: null },
  { id: 'metro_barge', name: 'Metro Barge', vehicleClass: 'barge', era: 3, introYear: 2010, purchaseCost: 24_000, capacity: 60, speedTilesPerSec: 2.6, draft: 0, runningCostPerDay: 7.5, reliability: 0.91, cargoClasses: ['bulk', 'general'], milestones: [{ stat: 'routes', atLeast: 30 }], contract: null },
  { id: 'ocean_coaster', name: 'Ocean Coaster', vehicleClass: 'coaster', era: 3, introYear: 2010, purchaseCost: 60_000, capacity: 120, speedTilesPerSec: 3.4, draft: 1, runningCostPerDay: 16, reliability: 0.91, cargoClasses: ['general', 'bulk', 'heavy'], milestones: [{ stat: 'deliveries', atLeast: 200 }], contract: null },
  { id: 'supertanker', name: 'Supertanker', vehicleClass: 'tanker', era: 3, introYear: 2010, purchaseCost: 85_000, capacity: 150, speedTilesPerSec: 3.1, draft: 1, runningCostPerDay: 22, reliability: 0.9, cargoClasses: ['liquid'], milestones: [{ stat: 'unitsByCargoClass.liquid', atLeast: 500 }], contract: null },
  { id: 'container_liner', name: 'Container Liner', vehicleClass: 'container', era: 3, introYear: 2010, purchaseCost: 130_000, capacity: 250, speedTilesPerSec: 3.6, draft: 2, runningCostPerDay: 36, reliability: 0.89, cargoClasses: ['general', 'heavy', 'chilled'], milestones: [{ stat: 'companyValue', atLeast: 2_000_000 }], contract: null },
  { id: 'e_barge', name: 'E-Barge', vehicleClass: 'barge', era: 4, introYear: 2015, purchaseCost: 40_000, capacity: 80, speedTilesPerSec: 3, draft: 0, runningCostPerDay: 4.5, reliability: 0.93, cargoClasses: ['bulk', 'general'], milestones: [{ stat: 'routes', atLeast: 50 }], contract: null },
  { id: 'e_coaster', name: 'E-Coaster', vehicleClass: 'coaster', era: 4, introYear: 2015, purchaseCost: 92_000, capacity: 150, speedTilesPerSec: 3.8, draft: 1, runningCostPerDay: 9.5, reliability: 0.93, cargoClasses: ['general', 'bulk', 'heavy'], milestones: [{ stat: 'deliveries', atLeast: 400 }], contract: null },
  { id: 'e_ship_tanker', name: 'E-Tanker', vehicleClass: 'tanker', era: 4, introYear: 2015, purchaseCost: 130_000, capacity: 190, speedTilesPerSec: 3.5, draft: 1, runningCostPerDay: 13, reliability: 0.92, cargoClasses: ['liquid'], milestones: [{ stat: 'unitsByCargoClass.liquid', atLeast: 1_000 }], contract: null },
  { id: 'e_container_liner', name: 'E-Container Liner', vehicleClass: 'container', era: 4, introYear: 2015, purchaseCost: 210_000, capacity: 320, speedTilesPerSec: 4, draft: 2, runningCostPerDay: 21, reliability: 0.92, cargoClasses: ['general', 'heavy', 'chilled'], milestones: [{ stat: 'ownedByTransport.boat', atLeast: 15 }], contract: null },
];

const REGISTRY = createVehicleRegistry(SHIP_VEHICLE_TYPES);

function ship(id: string) {
  const type = SHIP_VEHICLE_TYPES.find((candidate) => candidate.id === id);
  if (!type) throw new Error(`Missing ship ${id}`);
  return type;
}

describe('VEH-017 ship roster', () => {
  test('matches the FLT-015 ship table with 16 ships across 4 classes and 4 eras', () => {
    expect(SHIP_VEHICLE_TYPES.length).toBe(16);
    expect(EXPECTED.length).toBe(16);
    expect(SHIP_VEHICLE_TYPES.map((type) => type.id)).toEqual(EXPECTED.map((item) => item.id));
    expect(new Set(SHIP_VEHICLE_TYPES.map((type) => type.id)).size).toBe(16);
    expect(new Set(SHIP_VEHICLE_TYPES.map((type) => type.name)).size).toBe(16);

    for (const type of SHIP_VEHICLE_TYPES) {
      expect(type.transport).toBe('boat');
      expect(isBoatVehicleType(type)).toBe(true);
      expect(BOAT_CLASSES).toContain(type.vehicleClass);
      expect(VEHICLE_ERAS).toContain(type.era);
      expect(type.unlock.starter).toBe(false);
      expect(type.unlock.year).toBe(type.introYear);
      expect(type.description.trim().length).toBeGreaterThan(0);
    }

    const counts = SHIP_VEHICLE_TYPES.reduce(
      (acc, type) => {
        acc.byClass[type.vehicleClass]++;
        acc.byEra[type.era]++;
        return acc;
      },
      {
        byClass: { barge: 0, coaster: 0, tanker: 0, container: 0 } as Record<BoatClass, number>,
        byEra: { 1: 0, 2: 0, 3: 0, 4: 0 } as Record<VehicleEra, number>,
      },
    );
    expect(counts.byClass).toEqual({ barge: 4, coaster: 4, tanker: 4, container: 4 });
    expect(counts.byEra).toEqual({ 1: 4, 2: 4, 3: 4, 4: 4 });
  });

  test('every ship matches its stats, draft and cargo classes', () => {
    for (const expected of EXPECTED) {
      const type = ship(expected.id);
      expect(type.name).toBe(expected.name);
      expect(type.vehicleClass).toBe(expected.vehicleClass);
      expect(type.era).toBe(expected.era);
      expect(type.introYear).toBe(expected.introYear);
      expect(type.purchaseCost).toBe(expected.purchaseCost);
      expect(type.capacity).toBe(expected.capacity);
      expect(type.speedTilesPerSec).toBeCloseTo(expected.speedTilesPerSec, 10);
      expect(type.draft).toBe(expected.draft);
      expect(type.runningCostPerDay).toBeCloseTo(expected.runningCostPerDay, 10);
      expect(type.reliability).toBeCloseTo(expected.reliability, 10);
      expect([...type.cargoClasses]).toEqual(expected.cargoClasses);
      expect(type.unlock.milestones).toEqual(expected.milestones as typeof type.unlock.milestones);
      expect(type.unlock.contract).toBe(expected.contract);
      expect(type.id).toMatch(/^[a-z][a-z0-9_]*$/);
      for (const cargoClass of type.cargoClasses) expect(CARGO_CLASSES).toContain(cargoClass);
      for (const color of [type.primaryColor, type.secondaryColor]) {
        expect(Number.isInteger(color)).toBe(true);
        expect(color).toBeGreaterThanOrEqual(0);
        expect(color).toBeLessThanOrEqual(0xffffff);
      }
      expect(JSON.parse(JSON.stringify(type))).toEqual(type);
    }

    // Draft and cargo classes are fixed by class.
    for (const type of SHIP_VEHICLE_TYPES) {
      if (type.vehicleClass === 'barge') {
        expect(type.draft).toBe(0);
        expect([...type.cargoClasses]).toEqual(['bulk', 'general']);
      } else if (type.vehicleClass === 'coaster') {
        expect(type.draft).toBe(1);
        expect([...type.cargoClasses]).toEqual(['general', 'bulk', 'heavy']);
      } else if (type.vehicleClass === 'tanker') {
        expect(type.draft).toBe(1);
        expect([...type.cargoClasses]).toEqual(['liquid']);
      } else {
        expect(type.draft).toBe(2);
        expect([...type.cargoClasses]).toEqual(['general', 'heavy', 'chilled']);
      }
    }
  });

  test('registry validation passes and selectors filter ships', () => {
    expect(REGISTRY.types.length).toBe(16);
    expect(REGISTRY.byId.size).toBe(16);
    expect([...REGISTRY.transports]).toEqual(['boat']);
    expect([...REGISTRY.classes].sort()).toEqual(['barge', 'coaster', 'container', 'tanker']);
    expect([...REGISTRY.eras]).toEqual([1, 2, 3, 4]);

    const lockedAtStart = getLockedVehicles(createUnlockState(), 2000, REGISTRY);
    expect(lockedAtStart.length).toBe(16);
    const barges = listVehicles({ transport: 'boat', vehicleClass: 'barge' }, null, 0, REGISTRY);
    expect(barges.map((type) => type.id)).toEqual(['river_barge', 'canal_barge', 'metro_barge', 'e_barge']);
    const era4 = listVehicles({ transport: 'boat', era: 4 }, null, 0, REGISTRY);
    expect(era4.map((type) => type.id)).toEqual(['e_barge', 'e_coaster', 'e_ship_tanker', 'e_container_liner']);
  });

  test('unlock rules match year, milestone and contract needs', () => {
    for (const expected of EXPECTED) {
      const type = ship(expected.id);
      const early = createUnlockState();
      for (const milestone of expected.milestones) early.milestones[milestone.stat] = milestone.atLeast;
      expect(computeUnlockProgress(type, early, expected.introYear - 1).unlocked).toBe(false);

      if (expected.contract === null) {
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
      } else {
        expect(type.unlock.milestones).toEqual([]);
        const earlyContract = computeUnlockProgress(type, createUnlockState(), expected.introYear - 1);
        expect(earlyContract.unlocked).toBe(false);
        expect(earlyContract.contract).toEqual({ id: expected.contract, completed: false });
        const contractState = completeContract(createUnlockState(), expected.contract);
        const byContract = computeUnlockProgress(type, contractState, expected.introYear - 1);
        expect(byContract.unlocked).toBe(true);
        expect(byContract.via).toBe('contract');
      }
    }
  });

  test('ship data source is plain TypeScript with no Three.js imports', () => {
    const source = readFileSync(fileURLToPath(new URL('../../src/data/vehicles/ships.ts', import.meta.url)), 'utf8');
    expect(source).not.toContain("from 'three'");
    expect(source).not.toContain('from "three"');
    expect(source).not.toContain('/render/');
  });
});
