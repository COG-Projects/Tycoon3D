import { describe, expect, test } from 'bun:test';
import { BASE_VEHICLE_TYPES } from '../../../src/data/vehicles/base';
import type { TruckVehicleType, VehicleType } from '../../../src/data/vehicles/types';
import type { UnlockState } from '../../../src/sim/fleet/types';
import {
  VEHICLE_REGISTRY,
  computeUnlockProgress,
  createUnlockState,
  createVehicleRegistry,
  getAvailableVehicles,
  getLockedVehicles,
  getUnlockProgress,
  isVehicleAvailable,
  isVehicleTypeAvailable,
  listVehicles,
} from '../../../src/sim/unlocks/registry';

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

function testTypes(): VehicleType[] {
  return [
    ...BASE_VEHICLE_TYPES,
    truck('city_van', {
      vehicleClass: 'van',
      purchaseCost: 2_600,
      runningCostPerDay: 1.5,
      speedTilesPerSec: 2.8,
      capacity: 8,
      reliability: 0.92,
      cargoClasses: ['general', 'mail', 'chilled'],
      unlock: {
        starter: false,
        year: 2000,
        milestones: [{ stat: 'deliveries', atLeast: 1 }],
        contract: null,
      },
    }),
    truck('box_truck', {
      era: 2,
      introYear: 2005,
      purchaseCost: 6_000,
      unlock: {
        starter: false,
        year: 2005,
        milestones: [{ stat: 'vehiclesOwned', atLeast: 3 }],
        contract: null,
      },
    }),
    truck('fuel_tanker', {
      vehicleClass: 'tanker',
      era: 2,
      introYear: 2005,
      cargoClasses: ['liquid'],
      unlock: { starter: false, year: 2005, milestones: [], contract: 'fuel_run' },
    }),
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
  ];
}

const registry = createVehicleRegistry(testTypes());

describe('FND-008 unlock selectors', () => {
  test('starter access: small_truck is available at the start with an empty state', () => {
    const state = createUnlockState();
    expect(state).toEqual({ unlockedTypeIds: [], milestones: {}, completedContracts: [] });
    expect(createUnlockState()).not.toBe(state);

    const progress = getUnlockProgress('small_truck', state, 2000, registry);
    expect(progress.unlocked).toBe(true);
    expect(progress.via).toBe('starter');
    expect(progress.starter).toBe(true);
    expect(progress.requirementsMet).toBe(false);
    expect(progress.remainingNeeds).toEqual([]);

    expect(isVehicleTypeAvailable('small_truck', state, 2000, registry)).toBe(true);
    expect(getAvailableVehicles(state, 2000, registry).map((type) => type.id)).toEqual(['small_truck']);
    expect(getLockedVehicles(state, 2000, registry).map((type) => type.id)).toContain('city_van');
    expect(getLockedVehicles(state, 2000, registry).map((type) => type.id)).not.toContain('small_truck');
    expect(isVehicleAvailable(registry.byId.get('small_truck') as VehicleType, state, 0)).toBe(true);
  });

  test('year gating: a year-only type stays locked until its year', () => {
    const state = createUnlockState();
    const before = getUnlockProgress('year_only', state, 2004, registry);
    expect(before.unlocked).toBe(false);
    expect(before.via).toBeNull();
    expect(before.requirementsMet).toBe(false);
    expect(before.year).toEqual({ required: 2005, current: 2004, met: false, remaining: 1 });
    expect(before.milestones).toEqual([]);
    expect(before.remainingNeeds).toEqual(['Reach year 2005 (1 year to go)']);

    const sameYear = getUnlockProgress('year_only', state, 2005, registry);
    expect(sameYear.unlocked).toBe(true);
    expect(sameYear.via).toBe('requirements');
    expect(sameYear.requirementsMet).toBe(true);
    expect(sameYear.year).toEqual({ required: 2005, current: 2005, met: true, remaining: 0 });
    expect(sameYear.remainingNeeds).toEqual([]);

    expect(isVehicleTypeAvailable('year_only', state, 2004, registry)).toBe(false);
    expect(isVehicleTypeAvailable('year_only', state, 2010, registry)).toBe(true);
  });

  test('milestone progress: shows exact remaining needs and unlocks when met', () => {
    const state = createUnlockState();
    state.milestones['unitsByCargoClass.bulk'] = 40;
    const partial = getUnlockProgress('mile_only', state, 2000, registry);
    expect(partial.unlocked).toBe(false);
    expect(partial.milestones).toEqual([
      { stat: 'unitsByCargoClass.bulk', atLeast: 100, current: 40, remaining: 60, met: false },
    ]);
    expect(partial.year).toEqual({ required: null, current: 2000, met: true, remaining: 0 });
    expect(partial.remainingNeeds).toEqual(['bulk cargo units: 40/100 (60 more needed)']);

    state.milestones['unitsByCargoClass.bulk'] = 100;
    const done = getUnlockProgress('mile_only', state, 2000, registry);
    expect(done.unlocked).toBe(true);
    expect(done.via).toBe('requirements');
    expect(done.milestones[0].met).toBe(true);
    expect(done.milestones[0].remaining).toBe(0);
    expect(done.remainingNeeds).toEqual([]);

    // A missing milestone key counts as 0.
    const empty = createUnlockState();
    const zero = getUnlockProgress('mile_only', empty, 2000, registry);
    expect(zero.milestones[0].current).toBe(0);
    expect(zero.milestones[0].remaining).toBe(100);

    // Year and milestone must both be met when a rule has both.
    const box = getUnlockProgress('box_truck', empty, 2004, registry);
    expect(box.unlocked).toBe(false);
    expect(box.year.met).toBe(false);
    expect(box.milestones[0]).toEqual({
      stat: 'vehiclesOwned',
      atLeast: 3,
      current: 0,
      remaining: 3,
      met: false,
    });
    expect(box.remainingNeeds.length).toBe(2);

    empty.milestones.vehiclesOwned = 3;
    const boxBeforeYear = getUnlockProgress('box_truck', empty, 2004, registry);
    expect(boxBeforeYear.unlocked).toBe(false);
    expect(boxBeforeYear.milestones[0].met).toBe(true);
    expect(boxBeforeYear.remainingNeeds).toEqual(['Reach year 2005 (1 year to go)']);
    expect(getUnlockProgress('box_truck', empty, 2005, registry).unlocked).toBe(true);
  });

  test('contract unlock: a completed contract unlocks the type even before year or milestones', () => {
    const state = createUnlockState();
    const locked = getUnlockProgress('contract_only', state, 2030, registry);
    expect(locked.unlocked).toBe(false);
    expect(locked.requirementsMet).toBe(false);
    expect(locked.contract).toEqual({ id: 'chem_run', completed: false });
    expect(locked.remainingNeeds).toEqual(['or complete contract chem_run']);

    state.completedContracts.push('chem_run');
    const unlocked = getUnlockProgress('contract_only', state, 2000, registry);
    expect(unlocked.unlocked).toBe(true);
    expect(unlocked.via).toBe('contract');
    expect(unlocked.requirementsMet).toBe(false);
    expect(unlocked.contract.completed).toBe(true);
    expect(unlocked.remainingNeeds).toEqual([]);

    // A year plus contract rule also opens early through the contract.
    const early = createUnlockState();
    early.completedContracts.push('fuel_run');
    const fuel = getUnlockProgress('fuel_tanker', early, 2001, registry);
    expect(fuel.unlocked).toBe(true);
    expect(fuel.via).toBe('contract');
    expect(fuel.year.met).toBe(false);
  });

  test('combined unlock: year and milestones together, with the contract as the early path', () => {
    const state = createUnlockState();
    state.milestones.deliveries = 50;
    state.milestones.routes = 2;

    const partial = getUnlockProgress('combined', state, 2009, registry);
    expect(partial.unlocked).toBe(false);
    expect(partial.requirementsMet).toBe(false);
    expect(partial.year.remaining).toBe(1);
    expect(partial.milestones).toEqual([
      { stat: 'deliveries', atLeast: 50, current: 50, remaining: 0, met: true },
      { stat: 'routes', atLeast: 5, current: 2, remaining: 3, met: false },
    ]);
    expect(partial.remainingNeeds).toEqual([
      'Reach year 2010 (1 year to go)',
      'routes: 2/5 (3 more needed)',
      'or complete contract clean_fuel',
    ]);

    state.milestones.routes = 5;
    expect(getUnlockProgress('combined', state, 2009, registry).unlocked).toBe(false);
    const done = getUnlockProgress('combined', state, 2010, registry);
    expect(done.unlocked).toBe(true);
    expect(done.via).toBe('requirements');
    expect(done.requirementsMet).toBe(true);
    expect(done.remainingNeeds).toEqual([]);

    const early = createUnlockState();
    early.completedContracts.push('clean_fuel');
    const byContract = getUnlockProgress('combined', early, 2000, registry);
    expect(byContract.unlocked).toBe(true);
    expect(byContract.via).toBe('contract');
    expect(byContract.requirementsMet).toBe(false);
  });

  test('granted ids unlock a type ahead of its requirements', () => {
    const state = createUnlockState();
    state.unlockedTypeIds.push('box_truck');
    const granted = getUnlockProgress('box_truck', state, 2000, registry);
    expect(granted.unlocked).toBe(true);
    expect(granted.via).toBe('granted');
    expect(granted.requirementsMet).toBe(false);
    expect(granted.remainingNeeds).toEqual([]);
    expect(getLockedVehicles(state, 2000, registry).map((type) => type.id)).not.toContain('box_truck');
  });

  test('list selectors filter by transport, class, era and availability', () => {
    const state = createUnlockState();
    expect(listVehicles({}, null, 0, registry).map((type) => type.id)).toEqual(registry.types.map((type) => type.id));
    expect(listVehicles({ transport: 'truck' }, null, 0, registry).length).toBe(registry.types.length);
    expect(listVehicles({ transport: 'boat' }, null, 0, registry)).toEqual([]);
    expect(listVehicles({ vehicleClass: 'van' }, null, 0, registry).map((type) => type.id)).toEqual(['city_van']);
    expect(listVehicles({ era: 2 }, null, 0, registry).map((type) => type.id)).toEqual([
      'box_truck',
      'fuel_tanker',
      'year_only',
      'mile_only',
    ]);
    expect(
      listVehicles({ availability: 'available' }, state, 2000, registry).map((type) => type.id),
    ).toEqual(['small_truck']);
    expect(
      listVehicles({ availability: 'locked' }, state, 2000, registry).map((type) => type.id),
    ).not.toContain('small_truck');
    expect(
      listVehicles({ transport: 'truck', vehicleClass: 'tipper', availability: 'locked' }, state, 2000, registry).map(
        (type) => type.id,
      ),
    ).toEqual(['mile_only']);
    expect(() => listVehicles({ availability: 'available' }, null, 2000, registry)).toThrow('needs an unlock state');
  });

  test('selectors are pure and do not mutate state', () => {
    const state = createUnlockState();
    state.milestones.deliveries = 10;
    state.completedContracts.push('fuel_run');
    const before = JSON.stringify(state);

    const a = getUnlockProgress('combined', state, 2008, registry);
    const b = getUnlockProgress('combined', state, 2008, registry);
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    expect(a.milestones).not.toBe(b.milestones);
    computeUnlockProgress(VEHICLE_REGISTRY.types[0], state, 2000);
    getAvailableVehicles(state, 2000, registry);
    getLockedVehicles(state, 2000, registry);
    isVehicleAvailable(VEHICLE_REGISTRY.types[0], state, 2000);
    isVehicleTypeAvailable('small_truck', state, 2000, registry);
    listVehicles({ availability: 'locked' }, state, 2000, registry);

    expect(JSON.stringify(state)).toBe(before);
  });

  test('unknown type ids throw and the default registry uses starter data', () => {
    const state = createUnlockState();
    expect(() => getUnlockProgress('no_such_type', state, 2000, registry)).toThrow(
      'Unknown vehicle type: no_such_type',
    );
    expect(getAvailableVehicles(state, 2000).map((type) => type.id)).toEqual(['small_truck']);
    expect(listVehicles({ transport: 'truck' }).map((type) => type.id)).toEqual(['small_truck']);
  });
});
