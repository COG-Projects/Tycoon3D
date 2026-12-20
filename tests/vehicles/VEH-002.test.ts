import { describe, expect, test } from 'bun:test';
import { BASE_VEHICLE_TYPES } from '../../src/data/vehicles/base';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import type { TruckVehicleType, VehicleType } from '../../src/data/vehicles/types';
import type { UnlockState } from '../../src/sim/fleet/types';
import {
  computeUnlockProgress,
  createUnlockState,
  createVehicleRegistry,
} from '../../src/sim/unlocks/registry';
import {
  evaluateUnlock,
  getLockedVehicleNeeds,
  getRemainingUnlockNeeds,
  getUnlockedVehicleTypes,
  getVehicleUnlockProgress,
} from '../../src/sim/unlocks/rules';

function truck(id: string, overrides: Partial<TruckVehicleType> = {}): TruckVehicleType {
  return {
    id,
    name: id,
    description: 'Test truck.',
    transport: 'truck',
    vehicleClass: 'box',
    era: 1,
    introYear: 2000,
    purchaseCost: 4_000,
    runningCostPerDay: 2,
    reliability: 0.9,
    speedTilesPerSec: 2.2,
    capacity: 10,
    hill: 2,
    cargoClasses: ['general'],
    cabColor: 0x223344,
    boxColor: 0xeeddcc,
    unlock: { starter: false, year: 2000, milestones: [], contract: null },
    ...overrides,
  };
}

function ruleTypes(): VehicleType[] {
  return [
    ...BASE_VEHICLE_TYPES,
    truck('year_only', {
      era: 2,
      introYear: 2005,
      unlock: { starter: false, year: 2005, milestones: [], contract: null },
    }),
    truck('mile_only', {
      vehicleClass: 'tipper',
      era: 2,
      introYear: 2005,
      cargoClasses: ['bulk'],
      unlock: {
        starter: false,
        year: null,
        milestones: [{ stat: 'unitsByCargoClass.bulk', atLeast: 100 }],
        contract: null,
      },
    }),
    truck('contract_only', {
      vehicleClass: 'reefer',
      era: 3,
      introYear: 2010,
      cargoClasses: ['chilled'],
      unlock: { starter: false, year: null, milestones: [], contract: 'chem_run' },
    }),
    truck('combined', {
      vehicleClass: 'articulated',
      era: 3,
      introYear: 2010,
      cargoClasses: ['general', 'heavy'],
      unlock: {
        starter: false,
        year: 2010,
        milestones: [
          { stat: 'deliveries', atLeast: 50 },
          { stat: 'routes', atLeast: 5 },
        ],
        contract: 'clean_fuel',
      },
    }),
    truck('early_contract', {
      vehicleClass: 'tanker',
      era: 2,
      introYear: 2005,
      cargoClasses: ['liquid'],
      unlock: { starter: false, year: 2005, milestones: [], contract: 'fuel_run' },
    }),
  ];
}

const registry = createVehicleRegistry(ruleTypes());
const stage1Registry = createVehicleRegistry(STAGE1_VEHICLE_TYPES);

describe('VEH-002 unlock rules', () => {
  test('starter and year-only rules: gated by year, then unlock deterministically', () => {
    const state = createUnlockState();

    const starter = evaluateUnlock(registry.byId.get('small_truck') as VehicleType, state, 1999);
    expect(starter.unlocked).toBe(true);
    expect(starter.via).toBe('starter');
    expect(starter.starter).toBe(true);
    expect(starter.requirementsMet).toBe(false);
    expect(starter.remainingNeeds).toEqual([]);

    const before = getVehicleUnlockProgress('year_only', state, 2004.9, registry);
    expect(before.unlocked).toBe(false);
    expect(before.via).toBeNull();
    expect(before.requirementsMet).toBe(false);
    expect(before.year).toEqual({ required: 2005, current: 2004, met: false, remaining: 1 });
    expect(before.milestones).toEqual([]);
    expect(before.contract).toEqual({ id: null, completed: false });
    expect(before.remainingNeeds).toEqual(['Reach year 2005 (1 year to go)']);

    const sameYear = getVehicleUnlockProgress('year_only', state, 2005, registry);
    expect(sameYear.unlocked).toBe(true);
    expect(sameYear.via).toBe('requirements');
    expect(sameYear.requirementsMet).toBe(true);
    expect(sameYear.year).toEqual({ required: 2005, current: 2005, met: true, remaining: 0 });
    expect(sameYear.remainingNeeds).toEqual([]);

    const later = getVehicleUnlockProgress('year_only', state, 2030, registry);
    expect(later.unlocked).toBe(true);
    expect(later.via).toBe('requirements');
    expect(getRemainingUnlockNeeds('year_only', state, 2004, registry)).toEqual([
      'Reach year 2005 (1 year to go)',
    ]);
    expect(getRemainingUnlockNeeds('year_only', state, 2005, registry)).toEqual([]);
  });

  test('milestone-only rule: shows exact remaining count and unlocks at the threshold', () => {
    const state = createUnlockState();

    const zero = getVehicleUnlockProgress('mile_only', state, 2000, registry);
    expect(zero.unlocked).toBe(false);
    expect(zero.year).toEqual({ required: null, current: 2000, met: true, remaining: 0 });
    expect(zero.milestones).toEqual([
      { stat: 'unitsByCargoClass.bulk', atLeast: 100, current: 0, remaining: 100, met: false },
    ]);
    expect(zero.remainingNeeds).toEqual(['bulk cargo units: 0/100 (100 more needed)']);

    state.milestones['unitsByCargoClass.bulk'] = 40;
    const partial = getVehicleUnlockProgress('mile_only', state, 2000, registry);
    expect(partial.unlocked).toBe(false);
    expect(partial.milestones).toEqual([
      { stat: 'unitsByCargoClass.bulk', atLeast: 100, current: 40, remaining: 60, met: false },
    ]);
    expect(partial.remainingNeeds).toEqual(['bulk cargo units: 40/100 (60 more needed)']);

    state.milestones['unitsByCargoClass.bulk'] = 99;
    expect(getVehicleUnlockProgress('mile_only', state, 2000, registry).unlocked).toBe(false);

    state.milestones['unitsByCargoClass.bulk'] = 100;
    const done = getVehicleUnlockProgress('mile_only', state, 2000, registry);
    expect(done.unlocked).toBe(true);
    expect(done.via).toBe('requirements');
    expect(done.requirementsMet).toBe(true);
    expect(done.milestones[0]).toEqual({
      stat: 'unitsByCargoClass.bulk',
      atLeast: 100,
      current: 100,
      remaining: 0,
      met: true,
    });
    expect(done.remainingNeeds).toEqual([]);

    // Missing, negative and non-finite counters count as 0.
    const dirty = createUnlockState();
    dirty.milestones['unitsByCargoClass.bulk'] = -25;
    expect(getVehicleUnlockProgress('mile_only', dirty, 2000, registry).milestones[0].current).toBe(0);
    dirty.milestones['unitsByCargoClass.bulk'] = Number.NaN;
    expect(getVehicleUnlockProgress('mile_only', dirty, 2000, registry).milestones[0].remaining).toBe(100);
  });

  test('contract-only rules stay locked until the contract completes', () => {
    const state = createUnlockState();

    const locked = getVehicleUnlockProgress('contract_only', state, 2030, registry);
    expect(locked.unlocked).toBe(false);
    expect(locked.via).toBeNull();
    expect(locked.requirementsMet).toBe(false);
    expect(locked.year).toEqual({ required: null, current: 2030, met: true, remaining: 0 });
    expect(locked.contract).toEqual({ id: 'chem_run', completed: false });
    expect(locked.remainingNeeds).toEqual(['or complete contract chem_run']);

    state.completedContracts.push('chem_run');
    const unlocked = getVehicleUnlockProgress('contract_only', state, 2000, registry);
    expect(unlocked.unlocked).toBe(true);
    expect(unlocked.via).toBe('contract');
    expect(unlocked.requirementsMet).toBe(false);
    expect(unlocked.contract).toEqual({ id: 'chem_run', completed: true });
    expect(unlocked.remainingNeeds).toEqual([]);

    // A contract with no milestones is contract-only: its year is the intro year, not an
    // unlock path, so every year stays locked and only the contract line is listed.
    const earlyState = createUnlockState();
    for (const year of [2000, 2005, 2030]) {
      const earlyLocked = getVehicleUnlockProgress('early_contract', earlyState, year, registry);
      expect(earlyLocked.unlocked).toBe(false);
      expect(earlyLocked.via).toBeNull();
      expect(earlyLocked.requirementsMet).toBe(false);
      expect(earlyLocked.year.required).toBe(2005);
      expect(earlyLocked.remainingNeeds).toEqual(['or complete contract fuel_run']);
    }

    const earlyContract = createUnlockState();
    earlyContract.completedContracts.push('fuel_run');
    const early = getVehicleUnlockProgress('early_contract', earlyContract, 2000, registry);
    expect(early.unlocked).toBe(true);
    expect(early.via).toBe('contract');
    expect(early.year.met).toBe(false);
    expect(early.requirementsMet).toBe(false);
    expect(early.remainingNeeds).toEqual([]);

    const byYear = getVehicleUnlockProgress('early_contract', createUnlockState(), 2005, registry);
    expect(byYear.unlocked).toBe(false);
    expect(byYear.via).toBeNull();
    expect(byYear.requirementsMet).toBe(false);
    expect(byYear.remainingNeeds).toEqual(['or complete contract fuel_run']);
  });

  test('combined rule: year, all milestones and contract as an early path', () => {
    const state = createUnlockState();
    state.milestones.deliveries = 50;
    state.milestones.routes = 2;

    const partial = getVehicleUnlockProgress('combined', state, 2009, registry);
    expect(partial.unlocked).toBe(false);
    expect(partial.via).toBeNull();
    expect(partial.requirementsMet).toBe(false);
    expect(partial.year).toEqual({ required: 2010, current: 2009, met: false, remaining: 1 });
    expect(partial.milestones).toEqual([
      { stat: 'deliveries', atLeast: 50, current: 50, remaining: 0, met: true },
      { stat: 'routes', atLeast: 5, current: 2, remaining: 3, met: false },
    ]);
    expect(partial.contract).toEqual({ id: 'clean_fuel', completed: false });
    expect(partial.remainingNeeds).toEqual([
      'Reach year 2010 (1 year to go)',
      'routes: 2/5 (3 more needed)',
      'or complete contract clean_fuel',
    ]);

    // Milestones met, year still short.
    state.milestones.routes = 5;
    const beforeYear = getVehicleUnlockProgress('combined', state, 2009, registry);
    expect(beforeYear.unlocked).toBe(false);
    expect(beforeYear.milestones.every((m) => m.met)).toBe(true);
    expect(beforeYear.remainingNeeds).toEqual([
      'Reach year 2010 (1 year to go)',
      'or complete contract clean_fuel',
    ]);

    // Year met, one milestone short.
    state.milestones.routes = 4;
    const beforeMilestone = getVehicleUnlockProgress('combined', state, 2010, registry);
    expect(beforeMilestone.unlocked).toBe(false);
    expect(beforeMilestone.remainingNeeds).toEqual([
      'routes: 4/5 (1 more needed)',
      'or complete contract clean_fuel',
    ]);

    // All requirements met unlocks through requirements, even without the contract.
    state.milestones.routes = 5;
    const done = getVehicleUnlockProgress('combined', state, 2010, registry);
    expect(done.unlocked).toBe(true);
    expect(done.via).toBe('requirements');
    expect(done.requirementsMet).toBe(true);
    expect(done.remainingNeeds).toEqual([]);

    // Contract path unlocks early with no year or milestones.
    const early = createUnlockState();
    early.completedContracts.push('clean_fuel');
    const byContract = getVehicleUnlockProgress('combined', early, 2000, registry);
    expect(byContract.unlocked).toBe(true);
    expect(byContract.via).toBe('contract');
    expect(byContract.requirementsMet).toBe(false);
    expect(byContract.year.met).toBe(false);
    expect(byContract.remainingNeeds).toEqual([]);
  });

  test('grants and selectors return unlocked types and exact locked needs', () => {
    const state = createUnlockState();
    state.unlockedTypeIds.push('contract_only');
    const granted = getVehicleUnlockProgress('contract_only', state, 2000, registry);
    expect(granted.unlocked).toBe(true);
    expect(granted.via).toBe('granted');
    expect(granted.requirementsMet).toBe(false);
    expect(granted.remainingNeeds).toEqual([]);

    const unlocked = getUnlockedVehicleTypes(state, 2000, registry);
    expect(unlocked.map((t) => t.id)).toEqual(['small_truck', 'contract_only']);

    const locked = getLockedVehicleNeeds(state, 2000, registry);
    expect(locked.map((l) => l.typeId)).toEqual(['year_only', 'mile_only', 'combined', 'early_contract']);
    expect(locked.map((l) => l.name)).toEqual(['year_only', 'mile_only', 'combined', 'early_contract']);

    expect(locked[0].remainingNeeds).toEqual(['Reach year 2005 (5 years to go)']);
    expect(locked[1].remainingNeeds).toEqual(['bulk cargo units: 0/100 (100 more needed)']);
    expect(locked[2].remainingNeeds).toEqual([
      'Reach year 2010 (10 years to go)',
      'deliveries: 0/50 (50 more needed)',
      'routes: 0/5 (5 more needed)',
      'or complete contract clean_fuel',
    ]);
    expect(locked[3].remainingNeeds).toEqual(['or complete contract fuel_run']);
    for (const item of locked) {
      expect(item.progress.unlocked).toBe(false);
      expect(item.remainingNeeds).toEqual(item.progress.remainingNeeds);
      expect(item.remainingNeeds.length).toBeGreaterThan(0);
    }

    expect(() => getVehicleUnlockProgress('no_such_type', state, 2000, registry)).toThrow(
      'Unknown vehicle type: no_such_type',
    );
    expect(() => getRemainingUnlockNeeds('no_such_type', state, 2000, registry)).toThrow(
      'Unknown vehicle type: no_such_type',
    );
  });

  test('Stage 1 roster unlocks through the real year, milestone and contract rules', () => {
    const empty = createUnlockState();

    expect(getUnlockedVehicleTypes(empty, 2000, stage1Registry).map((t) => t.id)).toEqual(['small_truck']);

    // City Van: year 2000 + first delivery.
    const cityLocked = getVehicleUnlockProgress('city_van', empty, 2000, stage1Registry);
    expect(cityLocked.unlocked).toBe(false);
    expect(cityLocked.remainingNeeds).toEqual(['deliveries: 0/1 (1 more needed)']);
    const oneDelivery = createUnlockState();
    oneDelivery.milestones.deliveries = 1;
    expect(getVehicleUnlockProgress('city_van', oneDelivery, 2000, stage1Registry).unlocked).toBe(true);

    // Mini Tipper: year 2000 + 20 bulk units.
    const bulk19 = createUnlockState();
    bulk19.milestones['unitsByCargoClass.bulk'] = 19;
    const tipperLocked = getVehicleUnlockProgress('mini_tipper', bulk19, 2000, stage1Registry);
    expect(tipperLocked.unlocked).toBe(false);
    expect(tipperLocked.remainingNeeds).toEqual(['bulk cargo units: 19/20 (1 more needed)']);
    bulk19.milestones['unitsByCargoClass.bulk'] = 20;
    expect(getVehicleUnlockProgress('mini_tipper', bulk19, 2000, stage1Registry).unlocked).toBe(true);

    // Box Truck: year 2005 + own 3 trucks.
    const threeTrucks = createUnlockState();
    threeTrucks.milestones['ownedByTransport.truck'] = 3;
    const boxEarly = getVehicleUnlockProgress('box_truck', threeTrucks, 2004, stage1Registry);
    expect(boxEarly.unlocked).toBe(false);
    expect(boxEarly.remainingNeeds).toEqual(['Reach year 2005 (1 year to go)']);
    expect(getVehicleUnlockProgress('box_truck', threeTrucks, 2005, stage1Registry).unlocked).toBe(true);

    // Fuel Tanker: contract-only (Fuel Run, no milestones); the year 2005 is the intro
    // year, not an unlock path, so only the contract opens it.
    const fuel = getVehicleUnlockProgress('fuel_tanker', empty, 2000, stage1Registry);
    expect(fuel.unlocked).toBe(false);
    expect(fuel.remainingNeeds).toEqual(['or complete contract fuel_run']);
    for (const year of [2005, 2015]) {
      const fuelByYear = getVehicleUnlockProgress('fuel_tanker', empty, year, stage1Registry);
      expect(fuelByYear.unlocked).toBe(false);
      expect(fuelByYear.via).toBeNull();
      expect(fuelByYear.requirementsMet).toBe(false);
      expect(fuelByYear.remainingNeeds).toEqual(['or complete contract fuel_run']);
    }
    const fuelContract = createUnlockState();
    fuelContract.completedContracts.push('fuel_run');
    const fuelEarly = getVehicleUnlockProgress('fuel_tanker', fuelContract, 2000, stage1Registry);
    expect(fuelEarly.unlocked).toBe(true);
    expect(fuelEarly.via).toBe('contract');

    // Freight Liner: year 2010 + 5 routes.
    const fiveRoutes = createUnlockState();
    fiveRoutes.milestones.routes = 5;
    expect(getVehicleUnlockProgress('freight_liner', fiveRoutes, 2009, stage1Registry).unlocked).toBe(false);
    expect(getVehicleUnlockProgress('freight_liner', fiveRoutes, 2010, stage1Registry).unlocked).toBe(true);
  });

  test('rules match the accepted registry selectors and stay pure and deterministic', () => {
    const states: UnlockState[] = [
      createUnlockState(),
      {
        unlockedTypeIds: [],
        milestones: { deliveries: 25, 'unitsByCargoClass.bulk': 60, routes: 2 },
        completedContracts: [],
      },
      {
        unlockedTypeIds: ['combined'],
        milestones: { deliveries: 50, routes: 5 },
        completedContracts: ['fuel_run'],
      },
      {
        unlockedTypeIds: ['year_only'],
        milestones: { 'unitsByCargoClass.bulk': 100 },
        completedContracts: ['chem_run', 'clean_fuel'],
      },
    ];

    for (const type of registry.types) {
      for (const year of [1999, 2000, 2004, 2005, 2009, 2010, 2015]) {
        for (const state of states) {
          expect(evaluateUnlock(type, state, year)).toEqual(computeUnlockProgress(type, state, year));
        }
      }
    }

    const state = createUnlockState();
    state.milestones.deliveries = 10;
    state.completedContracts.push('fuel_run');
    const before = JSON.stringify(state);

    const a = getVehicleUnlockProgress('combined', state, 2008, registry);
    const b = getVehicleUnlockProgress('combined', state, 2008, registry);
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    expect(a.milestones).not.toBe(b.milestones);
    expect(a.remainingNeeds).not.toBe(b.remainingNeeds);

    getUnlockedVehicleTypes(state, 2008, registry);
    getLockedVehicleNeeds(state, 2008, registry);
    getRemainingUnlockNeeds('combined', state, 2008, registry);
    evaluateUnlock(registry.byId.get('combined') as VehicleType, state, 2008);
    expect(JSON.stringify(state)).toBe(before);

    // Non-finite years are handled deterministically as year 0.
    const badYear = getVehicleUnlockProgress('year_only', createUnlockState(), Number.NaN, registry);
    expect(badYear.year.current).toBe(0);
    expect(badYear.unlocked).toBe(false);
  });
});
