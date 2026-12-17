import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  RAIL_LOCO_TYPES,
  RAIL_VEHICLE_TYPES,
  RAIL_WAGON_TYPES,
} from '../../src/data/vehicles/railRoster';
import {
  getRailMaxWagons,
  isRailLocoType,
  isRailWagonType,
  isValidRailType,
  validateRailType,
} from '../../src/data/vehicles/railTypes';
import {
  isTrainLocoType,
  isTrainWagonType,
  type TrainLocoVehicleType,
  type TrainWagonVehicleType,
  type UnlockMilestoneStat,
} from '../../src/data/vehicles/types';
import {
  computeUnlockProgress,
  createUnlockState,
  createVehicleRegistry,
  listVehicles,
} from '../../src/sim/unlocks/registry';
import { getLockedVehicleNeeds, getUnlockedVehicleTypes } from '../../src/sim/unlocks/rules';

// FLT-015 design section 5.3 locomotive table.
const EXPECTED_LOCOS: readonly {
  id: string;
  name: string;
  cls: 'shunter' | 'freight' | 'heavy' | 'express';
  era: 1 | 2 | 3 | 4;
  year: number;
  cost: number;
  speed: number;
  hill: number;
  pull: number;
  wagons: number;
  run: number;
  rel: number;
  stat: UnlockMilestoneStat;
  atLeast: number;
}[] = [
  { id: 'yard_shunter', name: 'Yard Shunter', cls: 'shunter', era: 1, year: 2000, cost: 8_000, speed: 2.8, hill: 2, pull: 2, wagons: 3, run: 4.0, rel: 0.86, stat: 'vehiclesOwned', atLeast: 4 },
  { id: 'freight_hauler', name: 'Freight Hauler', cls: 'freight', era: 1, year: 2000, cost: 12_000, speed: 3.6, hill: 3, pull: 3, wagons: 5, run: 6.5, rel: 0.86, stat: 'deliveries', atLeast: 30 },
  { id: 'bulk_hauler', name: 'Bulk Hauler', cls: 'heavy', era: 1, year: 2001, cost: 15_000, speed: 3.0, hill: 5, pull: 4, wagons: 6, run: 8.0, rel: 0.84, stat: 'unitsByCargoClass.bulk', atLeast: 100 },
  { id: 'parcel_runner', name: 'Parcel Runner', cls: 'express', era: 1, year: 2001, cost: 14_000, speed: 4.6, hill: 4, pull: 3, wagons: 4, run: 8.5, rel: 0.88, stat: 'routes', atLeast: 5 },
  { id: 'branch_shunter', name: 'Branch Shunter', cls: 'shunter', era: 2, year: 2005, cost: 16_000, speed: 3.4, hill: 3, pull: 3, wagons: 4, run: 6.0, rel: 0.88, stat: 'vehiclesOwned', atLeast: 6 },
  { id: 'mainline_freighter', name: 'Mainline Freighter', cls: 'freight', era: 2, year: 2005, cost: 24_000, speed: 4.2, hill: 4, pull: 4, wagons: 6, run: 10.0, rel: 0.88, stat: 'ownedByTransport.train', atLeast: 2 },
  { id: 'ore_hauler', name: 'Ore Hauler', cls: 'heavy', era: 2, year: 2005, cost: 28_000, speed: 3.4, hill: 5, pull: 5, wagons: 7, run: 12.0, rel: 0.86, stat: 'unitsByCargoClass.bulk', atLeast: 300 },
  { id: 'express_loco', name: 'Express Loco', cls: 'express', era: 2, year: 2005, cost: 26_000, speed: 5.4, hill: 4, pull: 4, wagons: 5, run: 13.0, rel: 0.90, stat: 'routes', atLeast: 10 },
  { id: 'metro_shunter', name: 'Metro Shunter', cls: 'shunter', era: 3, year: 2010, cost: 26_000, speed: 3.8, hill: 3, pull: 4, wagons: 5, run: 7.5, rel: 0.91, stat: 'vehiclesOwned', atLeast: 10 },
  { id: 'intermodal_loco', name: 'Intermodal Loco', cls: 'freight', era: 3, year: 2010, cost: 38_000, speed: 4.8, hill: 4, pull: 5, wagons: 7, run: 13.0, rel: 0.91, stat: 'routes', atLeast: 8 },
  { id: 'heavy_freight', name: 'Heavy Freight', cls: 'heavy', era: 3, year: 2010, cost: 44_000, speed: 3.8, hill: 5, pull: 6, wagons: 8, run: 15.0, rel: 0.89, stat: 'unitsByCargoClass.bulk', atLeast: 600 },
  { id: 'rapid_freight', name: 'Rapid Freight', cls: 'express', era: 3, year: 2010, cost: 42_000, speed: 6.0, hill: 5, pull: 5, wagons: 6, run: 16.0, rel: 0.92, stat: 'deliveries', atLeast: 60 },
  { id: 'e_shunter', name: 'E-Shunter', cls: 'shunter', era: 4, year: 2015, cost: 40_000, speed: 4.2, hill: 4, pull: 4, wagons: 5, run: 4.5, rel: 0.94, stat: 'deliveries', atLeast: 150 },
  { id: 'e_freighter', name: 'E-Freighter', cls: 'freight', era: 4, year: 2015, cost: 58_000, speed: 5.2, hill: 5, pull: 5, wagons: 8, run: 8.0, rel: 0.93, stat: 'ownedByTransport.train', atLeast: 10 },
  { id: 'e_titan', name: 'E-Titan', cls: 'heavy', era: 4, year: 2015, cost: 70_000, speed: 4.2, hill: 5, pull: 7, wagons: 10, run: 9.5, rel: 0.92, stat: 'unitsByCargoClass.bulk', atLeast: 1500 },
  { id: 'e_express', name: 'E-Express', cls: 'express', era: 4, year: 2015, cost: 64_000, speed: 6.8, hill: 5, pull: 6, wagons: 7, run: 10.5, rel: 0.94, stat: 'deliveries', atLeast: 250 },
];

// FLT-015 design section 5.2 wagon table.
const EXPECTED_WAGONS: readonly {
  id: string;
  name: string;
  cargo: readonly string[];
  capacity: number;
  limit: number;
  cost: number;
  run: number;
  rel: number;
}[] = [
  { id: 'open_wagon', name: 'Open Wagon', cargo: ['bulk'], capacity: 40, limit: 4.2, cost: 2_200, run: 1.5, rel: 0.9 },
  { id: 'van_wagon', name: 'Box Wagon', cargo: ['general', 'heavy'], capacity: 34, limit: 5.5, cost: 2_400, run: 1.2, rel: 0.94 },
  { id: 'flat_wagon', name: 'Flat Wagon', cargo: ['heavy', 'general'], capacity: 30, limit: 5.0, cost: 1_900, run: 1.0, rel: 0.92 },
  { id: 'tank_wagon', name: 'Tank Wagon', cargo: ['liquid'], capacity: 36, limit: 4.8, cost: 2_600, run: 1.4, rel: 0.9 },
  { id: 'reefer_wagon', name: 'Reefer Wagon', cargo: ['chilled'], capacity: 30, limit: 5.8, cost: 3_000, run: 2.0, rel: 0.88 },
  { id: 'mail_wagon', name: 'Mail Wagon', cargo: ['mail'], capacity: 24, limit: 6.4, cost: 2_000, run: 1.0, rel: 0.95 },
];

const registry = createVehicleRegistry(RAIL_VEHICLE_TYPES);

describe('VEH-016 rail roster', () => {
  test('roster has 16 locomotives and 6 wagon types with exact IDs and unique names', () => {
    expect(RAIL_LOCO_TYPES.length).toBe(16);
    expect(RAIL_WAGON_TYPES.length).toBe(6);
    expect(RAIL_VEHICLE_TYPES.length).toBe(22);
    expect(RAIL_VEHICLE_TYPES).toEqual([...RAIL_LOCO_TYPES, ...RAIL_WAGON_TYPES]);

    expect(RAIL_LOCO_TYPES.map((t) => t.id)).toEqual(EXPECTED_LOCOS.map((r) => r.id));
    expect(RAIL_WAGON_TYPES.map((t) => t.id)).toEqual(EXPECTED_WAGONS.map((r) => r.id));
    expect(RAIL_LOCO_TYPES.map((t) => t.name)).toEqual(EXPECTED_LOCOS.map((r) => r.name));
    expect(RAIL_WAGON_TYPES.map((t) => t.name)).toEqual(EXPECTED_WAGONS.map((r) => r.name));

    const ids = RAIL_VEHICLE_TYPES.map((t) => t.id);
    expect(new Set(ids).size).toBe(22);
    expect(new Set(RAIL_VEHICLE_TYPES.map((t) => t.name)).size).toBe(22);

    for (const loco of RAIL_LOCO_TYPES) {
      expect(loco.transport).toBe('train');
      expect(loco.role).toBe('loco');
      expect(isTrainLocoType(loco)).toBe(true);
      expect(isRailLocoType(loco)).toBe(true);
      expect(isTrainWagonType(loco)).toBe(false);
      expect(isRailWagonType(loco)).toBe(false);
    }
    for (const wagon of RAIL_WAGON_TYPES) {
      expect(wagon.transport).toBe('train');
      expect(wagon.role).toBe('wagon');
      expect(isTrainWagonType(wagon)).toBe(true);
      expect(isRailWagonType(wagon)).toBe(true);
      expect(isTrainLocoType(wagon)).toBe(false);
      expect(isRailLocoType(wagon)).toBe(false);
    }
  });

  test('locomotives cover 4 rail classes and 4 eras with one loco per class and era', () => {
    expect(RAIL_LOCO_TYPES.map((t) => `${t.vehicleClass}:${t.era}`)).toEqual([
      'shunter:1',
      'freight:1',
      'heavy:1',
      'express:1',
      'shunter:2',
      'freight:2',
      'heavy:2',
      'express:2',
      'shunter:3',
      'freight:3',
      'heavy:3',
      'express:3',
      'shunter:4',
      'freight:4',
      'heavy:4',
      'express:4',
    ]);

    for (const cls of ['shunter', 'freight', 'heavy', 'express'] as const) {
      expect(RAIL_LOCO_TYPES.filter((t) => t.vehicleClass === cls).length).toBe(4);
    }
    for (const era of [1, 2, 3, 4] as const) {
      expect(RAIL_LOCO_TYPES.filter((t) => t.era === era).length).toBe(4);
    }
    for (const cls of ['shunter', 'freight', 'heavy', 'express'] as const) {
      for (const era of [1, 2, 3, 4] as const) {
        const matches = RAIL_LOCO_TYPES.filter((t) => t.vehicleClass === cls && t.era === era);
        expect(matches.length).toBe(1);
      }
    }

    // Era intro years follow the 4-era calendar (era 1 starts 2000, era 4 starts 2015).
    for (const loco of RAIL_LOCO_TYPES) {
      if (loco.era === 1) expect(loco.introYear).toBeGreaterThanOrEqual(2000);
      if (loco.era === 1) expect(loco.introYear).toBeLessThanOrEqual(2004);
      if (loco.era === 2) expect(loco.introYear).toBe(2005);
      if (loco.era === 3) expect(loco.introYear).toBe(2010);
      if (loco.era === 4) expect(loco.introYear).toBe(2015);
    }
  });

  test('every locomotive matches the FLT-015 table: cost, speed, hill, pull, wagons, run, reliability and unlock', () => {
    expect(
      RAIL_LOCO_TYPES.map((t) => [
        t.id,
        t.name,
        t.vehicleClass,
        t.era,
        t.introYear,
        t.purchaseCost,
        t.maxSpeed,
        t.hill,
        t.pullFree,
        t.maxWagons,
        t.runningCostPerDay,
        t.reliability,
      ]),
    ).toEqual(
      EXPECTED_LOCOS.map((r) => [
        r.id,
        r.name,
        r.cls,
        r.era,
        r.year,
        r.cost,
        r.speed,
        r.hill,
        r.pull,
        r.wagons,
        r.run,
        r.rel,
      ]),
    );

    // Exact unlock needs: year plus one milestone counter, no contract.
    expect(
      RAIL_LOCO_TYPES.map(
        (t) =>
          `${t.id}:${t.unlock.starter}:${t.unlock.year}:${t.unlock.contract}:${t.unlock.milestones
            .map((m) => `${m.stat}>=${m.atLeast}`)
            .join(',')}`,
      ),
    ).toEqual(
      EXPECTED_LOCOS.map((r) => `${r.id}:false:${r.year}:null:${r.stat}>=${r.atLeast}`),
    );
    for (const type of RAIL_LOCO_TYPES) {
      expect(type.unlock.milestones.length).toBe(1);
      expect(type.unlock.year).toBe(type.introYear);
    }

    for (const row of EXPECTED_LOCOS) {
      const type = registry.byId.get(row.id) as TrainLocoVehicleType;
      expect(type).toBeDefined();
      expect(isTrainLocoType(type)).toBe(true);
      expect(type.name).toBe(row.name);
      expect(type.transport).toBe('train');
      expect(type.role).toBe('loco');
      expect(type.vehicleClass).toBe(row.cls);
      expect(type.era).toBe(row.era);
      expect(type.introYear).toBe(row.year);
      expect(type.purchaseCost).toBe(row.cost);
      expect(Number.isInteger(type.purchaseCost)).toBe(true);
      expect(type.maxSpeed).toBeCloseTo(row.speed, 10);
      expect(type.hill).toBe(row.hill);
      expect(type.pullFree).toBe(row.pull);
      expect(type.maxWagons).toBe(row.wagons);
      expect(type.runningCostPerDay).toBeCloseTo(row.run, 10);
      expect(type.reliability).toBeCloseTo(row.rel, 10);
      expect(type.primaryColor).toBeGreaterThanOrEqual(0);
      expect(type.primaryColor).toBeLessThanOrEqual(0xffffff);
      expect(type.secondaryColor).toBeGreaterThanOrEqual(0);
      expect(type.secondaryColor).toBeLessThanOrEqual(0xffffff);
      expect(type.unlock).toEqual({
        starter: false,
        year: row.year,
        milestones: [{ stat: row.stat, atLeast: row.atLeast }],
        contract: null,
      });
      expect(getRailMaxWagons(type)).toBe(row.wagons);
      expect(validateRailType(type)).toEqual({ ok: true, errors: [] });
      expect(isValidRailType(type)).toBe(true);
      expect(typeof type.description).toBe('string');
      expect(type.description.length).toBeGreaterThan(0);
    }
  });

  test('every wagon matches the FLT-015 table: cargo classes, capacity, speed limit, cost, run cost and reliability', () => {
    expect(
      RAIL_WAGON_TYPES.map((t) => [
        t.id,
        t.name,
        t.capacity,
        t.speedLimit,
        t.purchaseCost,
        t.runningCostPerDay,
        t.reliability,
      ]),
    ).toEqual(
      EXPECTED_WAGONS.map((r) => [r.id, r.name, r.capacity, r.limit, r.cost, r.run, r.rel]),
    );
    expect(RAIL_WAGON_TYPES.map((t) => `${t.id}:${t.cargoClasses.join('+')}`)).toEqual(
      EXPECTED_WAGONS.map((r) => `${r.id}:${r.cargo.join('+')}`),
    );

    for (const row of EXPECTED_WAGONS) {
      const type = registry.byId.get(row.id) as TrainWagonVehicleType;
      expect(type).toBeDefined();
      expect(isTrainWagonType(type)).toBe(true);
      expect(type.name).toBe(row.name);
      expect(type.transport).toBe('train');
      expect(type.role).toBe('wagon');
      expect(type.vehicleClass).toBe('wagon');
      // One stat line for all eras: era 1 and always unlocked.
      expect(type.era).toBe(1);
      expect(type.introYear).toBe(2000);
      expect(type.capacity).toBe(row.capacity);
      expect(type.speedLimit).toBeCloseTo(row.limit, 10);
      expect(type.purchaseCost).toBe(row.cost);
      expect(Number.isInteger(type.purchaseCost)).toBe(true);
      expect(type.runningCostPerDay).toBeCloseTo(row.run, 10);
      expect(type.reliability).toBeCloseTo(row.rel, 10);
      expect(type.cargoClasses).toEqual([...row.cargo]);
      expect(type.unlock).toEqual({ starter: true, year: null, milestones: [], contract: null });
      expect(validateRailType(type)).toEqual({ ok: true, errors: [] });
      expect(isValidRailType(type)).toBe(true);
      expect(typeof type.description).toBe('string');
      expect(type.description.length).toBeGreaterThan(0);
    }
  });

  test('registry validation passes and selectors filter the 22 rail types by class and role', () => {
    expect(registry.types.length).toBe(22);
    expect(registry.types).toEqual([...RAIL_VEHICLE_TYPES]);
    expect(registry.transports).toEqual(['train']);
    expect(registry.classes).toEqual(['shunter', 'freight', 'heavy', 'express', 'wagon']);
    expect(registry.eras).toEqual([1, 2, 3, 4]);

    for (const type of RAIL_VEHICLE_TYPES) {
      expect(registry.byId.get(type.id)).toBe(type);
      expect(validateRailType(type)).toEqual({ ok: true, errors: [] });
    }

    expect(listVehicles({ transport: 'train', vehicleClass: 'shunter' }, null, 0, registry).length).toBe(4);
    expect(listVehicles({ transport: 'train', vehicleClass: 'freight' }, null, 0, registry).length).toBe(4);
    expect(listVehicles({ transport: 'train', vehicleClass: 'heavy' }, null, 0, registry).length).toBe(4);
    expect(listVehicles({ transport: 'train', vehicleClass: 'express' }, null, 0, registry).length).toBe(4);
    expect(listVehicles({ vehicleClass: 'wagon' }, null, 0, registry).map((t) => t.id)).toEqual(
      RAIL_WAGON_TYPES.map((t) => t.id),
    );
    expect(listVehicles({ transport: 'truck' }, null, 0, registry)).toEqual([]);

    // Registry rejects a broken roster entry.
    expect(() =>
      createVehicleRegistry([...RAIL_VEHICLE_TYPES, { ...RAIL_LOCO_TYPES[0], id: 'bad_loco', maxSpeed: 0 }]),
    ).toThrow('bad_loco: maxSpeed must be greater than 0');
  });

  test('unlock rules match the exact year and milestone for every locomotive and wagon', () => {
    const empty = createUnlockState();
    const yearLabels: Readonly<Record<string, string>> = {
      vehiclesOwned: 'vehicles owned',
      deliveries: 'deliveries',
      'unitsByCargoClass.bulk': 'bulk cargo units',
      routes: 'routes',
      'ownedByTransport.train': 'trains owned',
    };

    for (const row of EXPECTED_LOCOS) {
      const type = registry.byId.get(row.id)!;

      // Year met, one milestone short: stays locked with the exact remaining need.
      const almost = createUnlockState();
      almost.milestones[row.stat] = row.atLeast - 1;
      const before = computeUnlockProgress(type, almost, row.year);
      expect(before.unlocked).toBe(false);
      expect(before.via).toBeNull();
      expect(before.requirementsMet).toBe(false);
      expect(before.year).toEqual({ required: row.year, current: row.year, met: true, remaining: 0 });
      expect(before.milestones).toEqual([
        { stat: row.stat, atLeast: row.atLeast, current: row.atLeast - 1, remaining: 1, met: false },
      ]);
      expect(before.remainingNeeds).toEqual([
        `${yearLabels[row.stat]}: ${row.atLeast - 1}/${row.atLeast} (1 more needed)`,
      ]);

      // Milestone met, one year early: stays locked until the year.
      const early = createUnlockState();
      early.milestones[row.stat] = row.atLeast;
      const earlyProgress = computeUnlockProgress(type, early, row.year - 1);
      expect(earlyProgress.unlocked).toBe(false);
      expect(earlyProgress.via).toBeNull();
      expect(earlyProgress.year).toEqual({
        required: row.year,
        current: row.year - 1,
        met: false,
        remaining: 1,
      });
      expect(earlyProgress.milestones[0].met).toBe(true);
      expect(earlyProgress.remainingNeeds).toEqual([`Reach year ${row.year} (1 year to go)`]);

      // Year and milestone together unlock through the requirements path.
      const done = computeUnlockProgress(type, early, row.year);
      expect(done.unlocked).toBe(true);
      expect(done.via).toBe('requirements');
      expect(done.requirementsMet).toBe(true);
      expect(done.remainingNeeds).toEqual([]);
      expect(done.year.met).toBe(true);
      expect(done.milestones.every((m) => m.met)).toBe(true);

      // Extra progress never locks a type again.
      const extra = createUnlockState();
      extra.milestones[row.stat] = row.atLeast * 2;
      expect(computeUnlockProgress(type, extra, row.year + 10).unlocked).toBe(true);
    }

    // With an empty state at year 2000 no locomotive is unlocked yet.
    for (const type of RAIL_LOCO_TYPES) {
      const progress = computeUnlockProgress(type, empty, 2000);
      expect(progress.unlocked).toBe(false);
      expect(progress.contract).toEqual({ id: null, completed: false });
    }

    // Every wagon is available in any year through the starter path.
    for (const wagon of RAIL_WAGON_TYPES) {
      for (const year of [1999, 2000, 2005, 2015, 2030]) {
        const progress = computeUnlockProgress(wagon, empty, year);
        expect(progress.unlocked).toBe(true);
        expect(progress.via).toBe('starter');
        expect(progress.remainingNeeds).toEqual([]);
      }
    }

    // Selectors: only wagons are unlocked at the start; the 16 locos list their exact needs.
    expect(getUnlockedVehicleTypes(empty, 2000, registry).map((t) => t.id)).toEqual(
      RAIL_WAGON_TYPES.map((t) => t.id),
    );
    const locked = getLockedVehicleNeeds(empty, 2000, registry);
    expect(locked.map((l) => l.typeId)).toEqual(RAIL_LOCO_TYPES.map((t) => t.id));
    for (const item of locked) {
      expect(item.remainingNeeds.length).toBeGreaterThan(0);
      expect(item.progress.unlocked).toBe(false);
    }
    expect(locked.find((l) => l.typeId === 'yard_shunter')!.remainingNeeds).toEqual([
      'vehicles owned: 0/4 (4 more needed)',
    ]);
    expect(locked.find((l) => l.typeId === 'freight_hauler')!.remainingNeeds).toEqual([
      'deliveries: 0/30 (30 more needed)',
    ]);
    expect(locked.find((l) => l.typeId === 'bulk_hauler')!.remainingNeeds).toEqual([
      'Reach year 2001 (1 year to go)',
      'bulk cargo units: 0/100 (100 more needed)',
    ]);
    expect(locked.find((l) => l.typeId === 'mainline_freighter')!.remainingNeeds).toEqual([
      'Reach year 2005 (5 years to go)',
      'trains owned: 0/2 (2 more needed)',
    ]);
    expect(locked.find((l) => l.typeId === 'e_titan')!.remainingNeeds).toEqual([
      'Reach year 2015 (15 years to go)',
      'bulk cargo units: 0/1500 (1500 more needed)',
    ]);

    // A progressed state unlocks locos that meet both year and milestone, and leaves others locked.
    const mid = createUnlockState();
    mid.milestones.vehiclesOwned = 10;
    mid.milestones.deliveries = 60;
    mid.milestones.routes = 8;
    mid.milestones['ownedByTransport.train'] = 2;
    mid.milestones['unitsByCargoClass.bulk'] = 100;
    expect(getUnlockedVehicleTypes(mid, 2010, registry).map((t) => t.id)).toEqual([
      'yard_shunter',
      'freight_hauler',
      'bulk_hauler',
      'parcel_runner',
      'branch_shunter',
      'mainline_freighter',
      'metro_shunter',
      'intermodal_loco',
      'rapid_freight',
      ...RAIL_WAGON_TYPES.map((t) => t.id),
    ]);
  });

  test('rail roster source is plain TypeScript data with no Three.js or render imports', () => {
    const root = path.resolve(import.meta.dir, '../..');
    const source = readFileSync(path.join(root, 'src/data/vehicles/railRoster.ts'), 'utf8');
    expect(source).not.toMatch(/\b(?:from|import|require)\s*\(?\s*['"](?:three|three\/[^'"]*)['"]/);
    expect(source).not.toMatch(/from\s+['"][^'"]*render[^'"]*['"]/);
    expect(source).not.toMatch(/from\s+['"]\.\.\//);
    expect(source).toContain("from './types'");
    expect(source).toContain('RAIL_WAGON_TYPES');
    expect(source).toContain('RAIL_LOCO_TYPES');
    expect(source).toContain('RAIL_VEHICLE_TYPES');
  });
});
