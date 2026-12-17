import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { BoatVehicleType, PlaneVehicleType } from '../../src/data/vehicles/types';
import { SETTINGS } from '../../src/data/settings';
import { quoteVehicleResale } from '../../src/sim/economy/resale';
import {
  MilestoneUnlockHooks,
  applyMilestoneUnlocks,
  resolveGameYear,
  syncMilestoneUnlocks,
  unlockStateChanged,
} from '../../src/sim/fleet/milestoneHooks';
import type { TransportKind, UnlockState, VehicleState, VehicleUnit, VehicleStatus } from '../../src/sim/fleet/types';
import type { Route } from '../../src/sim/routes/types';
import type { GameState, LedgerEntry } from '../../src/sim/types';
import { createUnlockState, createVehicleRegistry, type VehicleRegistry } from '../../src/sim/unlocks/registry';
import {
  MILESTONE_COUNTER_LABELS,
  MILESTONE_VEHICLE_REGISTRY,
  MilestoneUnlockEmitter,
  UNLOCK_EVENT_TYPE,
  buildMilestoneProgress,
  collectCompanyMilestoneStats,
  countOwnedTransport,
  countUnitsByCargoClass,
  createUnlockEvent,
  emptyMilestoneCounters,
  flattenMilestoneCounters,
  fleetResaleValue,
  milestoneStatLabel,
  newlyUnlockedTypes,
  type UnlockEvent,
} from '../../src/sim/unlocks/milestones';
import { mergeMilestones } from '../../src/sim/unlocks/state';
import { buildDealershipView } from '../../src/ui/panels/dealershipCards';

// --- Registry with synthetic plane and boat types ---

const testPlane: PlaneVehicleType = {
  id: 'sky_test',
  name: 'Sky Test',
  description: 'Synthetic regional plane for milestone tests.',
  transport: 'plane',
  vehicleClass: 'regional',
  era: 2,
  introYear: 2000,
  purchaseCost: 12_000,
  runningCostPerDay: 7,
  reliability: 0.86,
  capacity: 24,
  speedTilesPerSec: 3.5,
  range: 32,
  minAirport: 'regional',
  cargoClasses: ['general', 'mail'],
  primaryColor: 0x4f7fc4,
  secondaryColor: 0xf4f0df,
  unlock: { starter: true, year: null, milestones: [], contract: null },
};

const testBoat: BoatVehicleType = {
  id: 'ship_test',
  name: 'Ship Test',
  description: 'Synthetic coaster for milestone tests.',
  transport: 'boat',
  vehicleClass: 'coaster',
  era: 2,
  introYear: 2000,
  purchaseCost: 9_000,
  runningCostPerDay: 4.5,
  reliability: 0.87,
  capacity: 100,
  speedTilesPerSec: 1.8,
  draft: 1,
  cargoClasses: ['bulk', 'liquid'],
  primaryColor: 0x8a5a36,
  secondaryColor: 0xf4f0df,
  unlock: { starter: true, year: null, milestones: [], contract: null },
};

const REGISTRY: VehicleRegistry = createVehicleRegistry([
  ...MILESTONE_VEHICLE_REGISTRY.types,
  testPlane,
  testBoat,
]);

// --- Fixture helpers ---

function makeUnit(id: number, typeId: string, condition = 1): VehicleUnit {
  return { id, typeId, condition, mileage: 0, ageTicks: 0, cargo: null };
}

function makeVehicle(
  id: number,
  transport: TransportKind,
  typeId: string,
  units: VehicleUnit[],
  status: VehicleStatus = 'idle',
): VehicleState {
  return {
    id,
    name: `${typeId} ${id}`,
    transport,
    typeId,
    units,
    routeId: null,
    groupId: null,
    tile: { x: 0, y: 0 },
    lastDir: { dx: 0, dy: 0 },
    currentOrder: -1,
    path: [],
    pathIndex: 0,
    progress: 0,
    status,
    dwellTicks: 0,
    dwellReason: null,
    alert: null,
    tripDistance: 0,
    tripTicks: 0,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
  };
}

function truckVehicle(id: number, status: VehicleStatus = 'idle', condition = 1): VehicleState {
  return makeVehicle(id, 'truck', 'small_truck', [makeUnit(id * 10, 'small_truck', condition)], status);
}

function trainVehicle(id: number, unitTypeIds: string[] = ['yard_shunter']): VehicleState {
  return makeVehicle(
    id,
    'train',
    unitTypeIds[0],
    unitTypeIds.map((typeId, index) => makeUnit(id * 10 + index, typeId)),
  );
}

function makeRoute(id: number, transport: TransportKind = 'truck'): Route {
  return { id, name: `Route ${id}`, transport, orders: [], groupId: null };
}

function makeLedger(id: number, category: string, amount: number): LedgerEntry {
  return { id, day: 0, category, amount, refId: null, note: '' };
}

function makeGame(overrides: Partial<GameState> = {}): GameState {
  const money = overrides.money ?? 10_000;
  const game: GameState = {
    version: 9,
    seed: 1,
    mapSize: 4,
    heights: new Array(16).fill(1),
    roads: new Array(16).fill(false),
    money,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries: [],
    towns: [],
    depots: [],
    stations: [],
    truck: null,
    company: { id: 1, name: 'Test Co', cash: money, debt: 0, stats: {} },
    vehicles: [],
    routes: [],
    groups: [],
    unlocks: { unlockedTypeIds: [], milestones: {}, completedContracts: [] },
    ledger: [],
    recipes: {},
    consumerDemand: {},
    ...overrides,
  };
  game.company.cash = game.money;
  return game;
}

function sCounters(stats: Record<string, number>): UnlockState {
  return mergeMilestones(createUnlockState(), stats);
}

function typeProgress(state: UnlockState, typeId: string, year = 2000, registry: VehicleRegistry = MILESTONE_VEHICLE_REGISTRY) {
  const found = buildMilestoneProgress(state, year, registry).find((entry) => entry.type.id === typeId);
  if (!found) throw new Error(`Missing type ${typeId}`);
  return found.progress;
}

// --- Tests ---

describe('VEH-009 company milestone counters', () => {
  test('derives deliveries, routes, vehicles, value, transport counts and cargo units', () => {
    const vehicles: VehicleState[] = [
      truckVehicle(1),
      truckVehicle(2),
      trainVehicle(3, ['yard_shunter', 'open_wagon']),
      makeVehicle(4, 'plane', 'sky_test', [makeUnit(40, 'sky_test')]),
      makeVehicle(5, 'boat', 'ship_test', [makeUnit(50, 'ship_test')]),
      truckVehicle(6, 'sold'),
    ];
    const routes = [makeRoute(1), makeRoute(2)];
    const ledger: LedgerEntry[] = [
      makeLedger(1, 'delivery', 250),
      makeLedger(2, 'delivery', 120),
      makeLedger(3, 'delivery', 80),
      makeLedger(4, 'running_cost', -30),
      makeLedger(5, 'delivery', -10),
      makeLedger(6, 'other_income', 50),
    ];
    const unlocks: UnlockState = {
      unlockedTypeIds: [],
      milestones: {},
      completedContracts: ['c1', 'c2'],
    };
    const source = { money: 5_000, ledger, routes, vehicles, company: { stats: {} }, unlocks };
    const stats = collectCompanyMilestoneStats(source, REGISTRY);

    expect(stats.deliveries).toBe(3);
    expect(stats.routes).toBe(2);
    expect(stats.vehiclesOwned).toBe(5);
    expect(stats.ownedByTransport).toEqual({ truck: 2, train: 1, plane: 1, boat: 1 });
    // Two small trucks (10 each: general, bulk, chilled), open wagon (40 bulk), plane (24 general, mail),
    // boat (100 bulk, liquid). The sold truck counts nothing.
    expect(stats.unitsByCargoClass).toEqual({
      general: 44,
      bulk: 160,
      liquid: 100,
      chilled: 20,
      heavy: 0,
      mail: 24,
    });
    expect(stats.contractsCompleted).toBe(2);

    let resaleTotal = 0;
    for (const vehicle of vehicles) {
      if (vehicle.status === 'sold') continue;
      const quote = quoteVehicleResale(vehicle, REGISTRY);
      expect(quote.ok).toBe(true);
      if (quote.ok) resaleTotal += quote.resale;
    }
    expect(fleetResaleValue(vehicles, REGISTRY)).toBe(resaleTotal);
    expect(stats.companyValue).toBe(Math.round(5_000 + resaleTotal));
    expect(stats.companyValue).toBeGreaterThan(5_000);

    // Flattening fills every milestone key, including transport and cargo class keys.
    const flat = flattenMilestoneCounters(stats);
    for (const key of Object.keys(MILESTONE_COUNTER_LABELS)) {
      expect(typeof flat[key]).toBe('number');
    }
    expect(flat.deliveries).toBe(3);
    expect(flat.routes).toBe(2);
    expect(flat.vehiclesOwned).toBe(5);
    expect(flat.companyValue).toBe(stats.companyValue);
    expect(flat['ownedByTransport.truck']).toBe(2);
    expect(flat['ownedByTransport.train']).toBe(1);
    expect(flat['ownedByTransport.plane']).toBe(1);
    expect(flat['ownedByTransport.boat']).toBe(1);
    expect(flat['unitsByCargoClass.general']).toBe(44);
    expect(flat['unitsByCargoClass.bulk']).toBe(160);
    expect(flat['unitsByCargoClass.liquid']).toBe(100);
    expect(flat['unitsByCargoClass.chilled']).toBe(20);
    expect(flat['unitsByCargoClass.heavy']).toBe(0);
    expect(flat['unitsByCargoClass.mail']).toBe(24);
    expect(flat.contractsCompleted).toBe(2);

    // Helper counts match the derived stats.
    expect(countOwnedTransport(vehicles)).toEqual({ truck: 2, train: 1, plane: 1, boat: 1 });
    expect(countUnitsByCargoClass(vehicles, REGISTRY).bulk).toBe(160);
    // Unknown unit types and unitless data never throw and count 0.
    expect(countUnitsByCargoClass([makeVehicle(9, 'truck', 'missing_type', [makeUnit(90, 'missing_type')])], REGISTRY)).toEqual({
      general: 0,
      bulk: 0,
      liquid: 0,
      chilled: 0,
      heavy: 0,
      mail: 0,
    });
    expect(fleetResaleValue([makeVehicle(9, 'truck', 'missing_type', [makeUnit(90, 'missing_type')])], REGISTRY)).toBe(0);

    // Empty company gives all zeros.
    const empty = collectCompanyMilestoneStats({ money: 0, vehicles: [] });
    expect(empty).toEqual(emptyMilestoneCounters());
    expect(flattenMilestoneCounters(empty).deliveries).toBe(0);
    expect(flattenMilestoneCounters(empty)['ownedByTransport.boat']).toBe(0);
    expect(flattenMilestoneCounters(empty)['unitsByCargoClass.mail']).toBe(0);
  });

  test('explicit company stats act as a floor and never reduce derived counters', () => {
    const vehicles = [truckVehicle(1), truckVehicle(2)];
    const source = {
      money: 1_000,
      routes: [makeRoute(1)],
      vehicles,
      ledger: [makeLedger(1, 'delivery', 50)],
      company: {
        stats: {
          deliveries: 9,
          routes: 7,
          vehiclesOwned: 11,
          companyValue: 999_999,
          'ownedByTransport.truck': 4,
          'ownedByTransport.train': 5,
          'unitsByCargoClass.liquid': 55,
          'unitsByCargoClass.bulk': 1,
          contractsCompleted: 3,
        },
      },
    };
    const stats = collectCompanyMilestoneStats(source, REGISTRY);
    expect(stats.deliveries).toBe(9);
    expect(stats.routes).toBe(7);
    expect(stats.vehiclesOwned).toBe(11);
    expect(stats.companyValue).toBe(999_999);
    expect(stats.ownedByTransport.truck).toBe(4);
    expect(stats.ownedByTransport.train).toBe(5);
    expect(stats.unitsByCargoClass.liquid).toBe(55);
    // Derived bulk is 20, larger than the floor of 1.
    expect(stats.unitsByCargoClass.bulk).toBe(20);
    expect(stats.contractsCompleted).toBe(3);

    // Negative cash and dirty stats are clamped to zero.
    const dirty = collectCompanyMilestoneStats({
      money: -500,
      vehicles: [],
      company: { stats: { deliveries: -4, routes: Number.NaN, companyValue: -10 } },
    });
    expect(dirty.deliveries).toBe(0);
    expect(dirty.routes).toBe(0);
    expect(dirty.companyValue).toBe(0);
    expect(milestoneStatLabel('deliveries')).toBe('deliveries');
    expect(milestoneStatLabel('ownedByTransport.boat')).toBe('ships owned');
    expect(milestoneStatLabel('customCounter')).toBe('customCounter');
  });

  test('rejects bad counter input', () => {
    expect(() => collectCompanyMilestoneStats(null as never)).toThrow(TypeError);
    expect(() => collectCompanyMilestoneStats({ money: 0, vehicles: null } as never)).toThrow(TypeError);
    expect(() => collectCompanyMilestoneStats({ money: 0, vehicles: [], ledger: {} } as never)).toThrow(TypeError);
    expect(() => collectCompanyMilestoneStats({ money: 0, vehicles: [], routes: 'bad' } as never)).toThrow(TypeError);
    expect(() => countOwnedTransport(null as never)).toThrow(TypeError);
    expect(() => countUnitsByCargoClass(null as never)).toThrow(TypeError);
    expect(() => fleetResaleValue(null as never)).toThrow(TypeError);
    expect(() => flattenMilestoneCounters(null as never)).toThrow(TypeError);
  });
});

describe('VEH-009 milestone progress and unlock events', () => {
  test('progress shows exact milestone current, target and remaining values', () => {
    const empty = createUnlockState();
    const all = buildMilestoneProgress(empty, 2000);
    expect(all.length).toBe(MILESTONE_VEHICLE_REGISTRY.types.length);

    const starter = typeProgress(empty, 'small_truck');
    expect(starter.unlocked).toBe(true);
    expect(starter.via).toBe('starter');

    const city = typeProgress(empty, 'city_van');
    expect(city.unlocked).toBe(false);
    expect(city.via).toBeNull();
    expect(city.milestones).toEqual([
      { stat: 'deliveries', atLeast: 1, current: 0, remaining: 1, met: false },
    ]);
    expect(city.remainingNeeds).toEqual(['deliveries: 0/1 (1 more needed)']);

    const tipper = typeProgress(empty, 'mini_tipper');
    expect(tipper.unlocked).toBe(false);
    expect(tipper.milestones[0]).toMatchObject({
      stat: 'unitsByCargoClass.bulk',
      atLeast: 20,
      current: 0,
      remaining: 20,
      met: false,
    });

    const oneDelivery = sCounters({ deliveries: 1, 'unitsByCargoClass.bulk': 20 });
    const cityOpen = typeProgress(oneDelivery, 'city_van');
    expect(cityOpen.unlocked).toBe(true);
    expect(cityOpen.via).toBe('requirements');
    expect(cityOpen.remainingNeeds).toEqual([]);
    expect(cityOpen.milestones[0]).toEqual({ stat: 'deliveries', atLeast: 1, current: 1, remaining: 0, met: true });

    const tipperOpen = typeProgress(oneDelivery, 'mini_tipper');
    expect(tipperOpen.unlocked).toBe(true);
    expect(tipperOpen.milestones[0]).toMatchObject({ current: 20, remaining: 0, met: true });

    // Year-gated type: box_truck needs year 2005 and 3 owned trucks.
    const threeTrucks = sCounters({ 'ownedByTransport.truck': 3 });
    expect(typeProgress(threeTrucks, 'box_truck', 2004).unlocked).toBe(false);
    expect(typeProgress(threeTrucks, 'box_truck', 2004).remainingNeeds).toEqual([
      'Reach year 2005 (1 year to go)',
    ]);
    const box2005 = typeProgress(threeTrucks, 'box_truck', 2005);
    expect(box2005.unlocked).toBe(true);
    expect(box2005.via).toBe('requirements');

    // Transport count: mainline_freighter needs year 2005 and 2 trains owned.
    const oneTrain = sCounters({ 'ownedByTransport.train': 1 });
    const twoTrains = sCounters({ 'ownedByTransport.train': 2 });
    expect(typeProgress(oneTrain, 'mainline_freighter', 2005).unlocked).toBe(false);
    expect(typeProgress(oneTrain, 'mainline_freighter', 2005).milestones[0]).toMatchObject({
      stat: 'ownedByTransport.train',
      current: 1,
      atLeast: 2,
      remaining: 1,
      met: false,
    });
    expect(typeProgress(twoTrains, 'mainline_freighter', 2005).unlocked).toBe(true);
  });

  test('newly unlocked types only include types that cross from locked to unlocked', () => {
    const previous = createUnlockState();
    const next = mergeMilestones(previous, { deliveries: 1, 'unitsByCargoClass.bulk': 20 });
    const unlocked = newlyUnlockedTypes(previous, next, 2000);
    expect(unlocked.map((entry) => entry.type.id)).toEqual(['city_van', 'mini_tipper']);
    expect(unlocked.every((entry) => entry.progress.unlocked && entry.progress.via === 'requirements')).toBe(true);

    // Already unlocked before gives no newly unlocked types.
    expect(newlyUnlockedTypes(next, next, 2000)).toEqual([]);
    // Higher milestone values that unlock nothing new give no events.
    const more = mergeMilestones(next, { deliveries: 2 });
    expect(newlyUnlockedTypes(next, more, 2000)).toEqual([]);

    // Year gate is respected: at 2004 only the two milestone types are newly unlocked.
    const withTrucks = mergeMilestones(previous, {
      deliveries: 1,
      'unitsByCargoClass.bulk': 20,
      'ownedByTransport.truck': 3,
    });
    expect(newlyUnlockedTypes(previous, withTrucks, 2004).map((entry) => entry.type.id)).toEqual([
      'city_van',
      'mini_tipper',
      'yard_tractor',
    ]);
    expect(newlyUnlockedTypes(previous, withTrucks, 2005).map((entry) => entry.type.id)).toEqual([
      'city_van',
      'mini_tipper',
      'box_truck',
      'yard_tractor',
    ]);
  });

  test('unlock events carry the type, via, year, day and met milestones', () => {
    const next = sCounters({ deliveries: 1 });
    const city = MILESTONE_VEHICLE_REGISTRY.byId.get('city_van');
    if (!city) throw new Error('Missing city_van');
    const progress = typeProgress(next, 'city_van');
    const event = createUnlockEvent(city, progress, { year: 2000, day: 12.9 });
    expect(event).toEqual({
      type: 'unlock',
      typeId: 'city_van',
      name: 'City Van',
      transport: 'truck',
      vehicleClass: 'van',
      era: 1,
      via: 'requirements',
      year: 2000,
      day: 12,
      milestones: [{ stat: 'deliveries', atLeast: 1, current: 1, remaining: 0, met: true }],
    });
    expect(UNLOCK_EVENT_TYPE).toBe('unlock');
    expect(Object.isFrozen(event)).toBe(true);
    expect(createUnlockEvent(city, progress, { year: 2000 }).day).toBeNull();
    expect(createUnlockEvent(city, progress, { year: 2000, day: -3 }).day).toBeNull();
    expect(createUnlockEvent(city, progress, { year: 2000, day: Number.NaN }).day).toBeNull();

    expect(() => createUnlockEvent(null as never, progress, { year: 2000 })).toThrow(TypeError);
    expect(() => createUnlockEvent(city, null as never, { year: 2000 })).toThrow(TypeError);
    expect(() => createUnlockEvent(city, progress, { year: Number.NaN })).toThrow(TypeError);
  });

  test('the emitter sends one event per type and never repeats a type ID', () => {
    const previous = createUnlockState();
    const next = mergeMilestones(previous, { deliveries: 1, 'unitsByCargoClass.bulk': 20 });
    const candidates = newlyUnlockedTypes(previous, next, 2000);
    const emitter = new MilestoneUnlockEmitter();
    const received: UnlockEvent[] = [];
    const off = emitter.onUnlock((event) => received.push(event));
    expect(emitter.listenerCount()).toBe(1);

    const first = emitter.emitNewUnlocks(candidates, { year: 2000, day: 3 });
    expect(first.map((event) => event.typeId)).toEqual(['city_van', 'mini_tipper']);
    expect(received).toEqual(first);
    expect(emitter.events).toEqual(first);
    expect(emitter.announcedTypeIds).toEqual(['city_van', 'mini_tipper']);
    expect(emitter.hasAnnounced('city_van')).toBe(true);
    expect(emitter.hasAnnounced('small_truck')).toBe(false);

    // Repeated calls with the same or larger candidates emit nothing.
    expect(emitter.emitNewUnlocks(candidates, { year: 2000, day: 4 })).toEqual([]);
    const bigger = mergeMilestones(next, { deliveries: 50 });
    expect(
      emitter.emitNewUnlocks(
        newlyUnlockedTypes(previous, bigger, 2000).filter(
          (entry) => entry.type.id === 'city_van' || entry.type.id === 'mini_tipper',
        ),
        { year: 2000, day: 5 },
      ),
    ).toEqual([]);
    expect(received).toHaveLength(2);
    expect(emitter.listenerCount()).toBe(1);

    // Locked progress returns null and is not announced.
    const lockedType = MILESTONE_VEHICLE_REGISTRY.byId.get('box_truck');
    if (!lockedType) throw new Error('Missing box_truck');
    expect(emitter.emitUnlock(lockedType, typeProgress(previous, 'box_truck', 2000), { year: 2000 })).toBeNull();
    expect(emitter.hasAnnounced('box_truck')).toBe(false);
    expect(emitter.listenerCount()).toBe(1);

    // Unsubscribe stops delivery but history stays.
    off();
    expect(emitter.listenerCount()).toBe(0);
    const fresh = new MilestoneUnlockEmitter();
    expect(fresh.emitNewUnlocks(candidates, { year: 2000, day: 1 })).toHaveLength(2);
    expect(fresh.emitNewUnlocks(candidates, { year: 2000, day: 2 })).toEqual([]);

    // Announced IDs from a previous session never emit again.
    const resumed = new MilestoneUnlockEmitter({ announced: ['city_van'] });
    const resumedEvents = resumed.emitNewUnlocks(candidates, { year: 2000, day: 3 });
    expect(resumedEvents.map((event) => event.typeId)).toEqual(['mini_tipper']);
    expect(resumed.announcedTypeIds).toEqual(['city_van', 'mini_tipper']);

    // Reset clears announced IDs and history so a new game can announce again.
    emitter.reset();
    expect(emitter.events).toEqual([]);
    expect(emitter.announcedTypeIds).toEqual([]);
    expect(emitter.emitNewUnlocks(candidates, { year: 2000, day: 1 }).map((event) => event.typeId)).toEqual([
      'city_van',
      'mini_tipper',
    ]);

    expect(() => emitter.subscribe(null as never)).toThrow(TypeError);
    expect(() => emitter.emitNewUnlocks(null as never, { year: 2000 })).toThrow(TypeError);
  });
});

describe('VEH-009 milestone hooks and dealership updates', () => {
  test('apply syncs counters into game.unlocks, emits unlock events once and updates the dealership', () => {
    const game = makeGame({
      money: 10_000,
      vehicles: [truckVehicle(1)],
      routes: [makeRoute(1)],
      ledger: [makeLedger(1, 'delivery', 250)],
    });
    const beforeView = buildDealershipView({
      unlockState: game.unlocks,
      year: 2000,
      registry: MILESTONE_VEHICLE_REGISTRY,
      transport: 'truck',
    });
    expect(beforeView.available.map((card) => card.typeId)).toEqual(['small_truck']);
    const beforeCity = beforeView.cards.find((card) => card.typeId === 'city_van')!;
    expect(beforeCity.unlocked).toBe(false);
    expect(beforeCity.locked).toBe(true);
    expect(beforeCity.unlock.remainingNeeds).toEqual(['deliveries: 0/1 (1 more needed)']);

    const hooks = new MilestoneUnlockHooks();
    const heard: UnlockEvent[] = [];
    const off = hooks.onUnlock((event) => heard.push(event));
    const result = hooks.apply(game);

    expect(result.year).toBe(2000);
    expect(result.day).toBe(0);
    expect(result.changed).toBe(true);
    expect(result.stats.deliveries).toBe(1);
    expect(result.stats.routes).toBe(1);
    expect(result.stats.vehiclesOwned).toBe(1);
    expect(result.stats.ownedByTransport.truck).toBe(1);
    expect(result.stats.unitsByCargoClass.bulk).toBe(10);
    expect(result.counters.deliveries).toBe(1);
    expect(result.unlockedTypeIds).toEqual(['city_van']);
    expect(result.events.map((event) => event.typeId)).toEqual(['city_van']);
    expect(heard).toEqual(result.events);
    expect(result.events[0].via).toBe('requirements');
    expect(result.events[0].type).toBe('unlock');
    expect(result.events[0].milestones[0].met).toBe(true);
    expect(result.previousState.milestones.deliveries).toBeUndefined();
    expect(game.unlocks.milestones.deliveries).toBe(1);
    expect(game.unlocks.milestones.routes).toBe(1);
    expect(game.unlocks.milestones['ownedByTransport.truck']).toBe(1);
    expect(game.unlocks.milestones['unitsByCargoClass.bulk']).toBe(10);
    expect(result.unlockState.milestones.deliveries).toBe(1);
    expect(result.dealership.year).toBe(2000);
    expect(result.dealership.unlockState.milestones.deliveries).toBe(1);
    expect(hooks.events.map((event) => event.typeId)).toEqual(['city_van']);
    expect(hooks.emitter.hasAnnounced('city_van')).toBe(true);

    // The updated dealership input shows City Van as available and no longer locked.
    const afterView = buildDealershipView({
      unlockState: result.dealership.unlockState,
      year: result.dealership.year,
      registry: MILESTONE_VEHICLE_REGISTRY,
      transport: 'truck',
    });
    expect(afterView.available.map((card) => card.typeId)).toEqual(['small_truck', 'city_van']);
    const afterCity = afterView.cards.find((card) => card.typeId === 'city_van')!;
    expect(afterCity.unlocked).toBe(true);
    expect(afterCity.locked).toBe(false);
    expect(afterCity.unlock.via).toBe('requirements');
    expect(afterCity.unlock.remainingNeeds).toEqual([]);
    expect(afterView.tabs.find((tab) => tab.transport === 'truck')?.availableCount).toBe(2);

    // Applying again with no state change gives no events and no duplicate notifications.
    const again = hooks.apply(game);
    expect(again.changed).toBe(false);
    expect(again.events).toEqual([]);
    expect(again.unlockedTypeIds).toEqual([]);
    expect(heard).toHaveLength(1);
    expect(hooks.events).toHaveLength(1);

    // A new delivery changes counters but unlocks nothing new, so still no duplicate event.
    game.ledger.push(makeLedger(2, 'delivery', 90));
    const third = hooks.apply(game);
    expect(third.changed).toBe(true);
    expect(third.stats.deliveries).toBe(2);
    expect(game.unlocks.milestones.deliveries).toBe(2);
    expect(third.events).toEqual([]);
    expect(third.unlockedTypeIds).toEqual([]);
    expect(heard).toHaveLength(1);
    expect(heard[0].typeId).toBe('city_van');

    off();
    expect(hooks.emitter.listenerCount()).toBe(0);
    hooks.reset();
    expect(hooks.events).toEqual([]);
    expect(hooks.emitter.announcedTypeIds).toEqual([]);
  });

  test('cargo class units and transport counts reach unlock cards', () => {
    // Two small trucks give 20 bulk units and unlock the Mini Tipper at year 2000.
    const bulkGame = makeGame({ vehicles: [truckVehicle(1), truckVehicle(2)] });
    const bulkHooks = new MilestoneUnlockHooks();
    const bulkResult = bulkHooks.apply(bulkGame);
    expect(bulkResult.stats.unitsByCargoClass.bulk).toBe(20);
    expect(bulkResult.stats.ownedByTransport.truck).toBe(2);
    expect(bulkResult.unlockedTypeIds).toEqual(['mini_tipper']);
    expect(bulkResult.events.map((event) => event.typeId)).toEqual(['mini_tipper']);
    expect(bulkResult.events[0].milestones[0]).toEqual({
      stat: 'unitsByCargoClass.bulk',
      atLeast: 20,
      current: 20,
      remaining: 0,
      met: true,
    });
    expect(bulkGame.unlocks.milestones['unitsByCargoClass.bulk']).toBe(20);
    const bulkView = buildDealershipView({
      unlockState: bulkResult.dealership.unlockState,
      year: bulkResult.year,
      registry: MILESTONE_VEHICLE_REGISTRY,
      transport: 'truck',
    });
    const tipperCard = bulkView.cards.find((card) => card.typeId === 'mini_tipper')!;
    expect(tipperCard.unlocked).toBe(true);

    // Two trains unlocked Mainline Freighter in year 2005 (ownedByTransport.train milestone).
    const trainGame = makeGame({ vehicles: [trainVehicle(1), trainVehicle(2)] });
    const trainHooks = new MilestoneUnlockHooks({ year: 2005 });
    const trainResult = trainHooks.apply(trainGame);
    expect(trainResult.stats.ownedByTransport.train).toBe(2);
    expect(trainResult.stats.ownedByTransport.truck).toBe(0);
    expect(trainResult.stats.vehiclesOwned).toBe(2);
    const freighter = trainResult.events.find((event) => event.typeId === 'mainline_freighter');
    expect(freighter).toBeDefined();
    expect(freighter?.transport).toBe('train');
    expect(freighter?.vehicleClass).toBe('freight');
    expect(freighter?.via).toBe('requirements');
    expect(freighter?.milestones).toEqual([
      { stat: 'ownedByTransport.train', atLeast: 2, current: 2, remaining: 0, met: true },
    ]);
    expect(trainGame.unlocks.milestones['ownedByTransport.train']).toBe(2);
    // A third sync does not repeat it.
    const trainAgain = trainHooks.apply(trainGame);
    expect(trainAgain.events).toEqual([]);
    const trainView = buildDealershipView({
      unlockState: trainResult.dealership.unlockState,
      year: trainResult.dealership.year,
      registry: MILESTONE_VEHICLE_REGISTRY,
      transport: 'train',
    });
    expect(trainView.available.some((card) => card.typeId === 'mainline_freighter')).toBe(true);
  });

  test('sync is pure, checks year, and unlockStateChanged detects state changes', () => {
    const game = makeGame({
      vehicles: [truckVehicle(1)],
      ledger: [makeLedger(1, 'delivery', 100)],
    });
    const hooks = new MilestoneUnlockHooks({ startingYear: 2000 });
    const result = hooks.sync(game);
    expect(result.events.map((event) => event.typeId)).toEqual(['city_van']);
    // Pure sync never changes the game state.
    expect(game.unlocks).toEqual({ unlockedTypeIds: [], milestones: {}, completedContracts: [] });
    expect(result.previousState.milestones.deliveries).toBeUndefined();
    expect(result.unlockState.milestones.deliveries).toBe(1);
    expect(result.dealership.unlockState.milestones.deliveries).toBe(1);

    // Applying later still works and emits the event once on the session emitter.
    const applied = hooks.apply(game);
    expect(applied.unlockedTypeIds).toEqual(['city_van']);
    expect(applied.events).toEqual([]);
    expect(hooks.events.map((event) => event.typeId)).toEqual(['city_van']);
    expect(game.unlocks.milestones.deliveries).toBe(1);

    // Year resolution from game day and overrides.
    expect(resolveGameYear({ day: 0 })).toBe(SETTINGS.startYear);
    expect(resolveGameYear({ day: 366 })).toBe(2001);
    expect(resolveGameYear({ day: 1826 })).toBe(2004);
    expect(resolveGameYear({ day: 1827 })).toBe(2005);
    expect(resolveGameYear({ day: 10 }, 2010)).toBe(2010);
    const yearGame = makeGame({ day: 1827 });
    expect(syncMilestoneUnlocks(yearGame).year).toBe(2005);
    expect(syncMilestoneUnlocks(yearGame, { day: 77 }).day).toBe(77);
    expect(syncMilestoneUnlocks(yearGame, { year: 2003 }).year).toBe(2003);
    expect(syncMilestoneUnlocks(yearGame, { year: 2003 }).day).toBe(1827);

    // State comparison helper.
    const empty = createUnlockState();
    expect(unlockStateChanged(empty, createUnlockState())).toBe(false);
    expect(unlockStateChanged(empty, sCounters({ deliveries: 1 }))).toBe(true);
    expect(
      unlockStateChanged(
        { unlockedTypeIds: ['a'], milestones: { deliveries: 1 }, completedContracts: [] },
        { unlockedTypeIds: ['b'], milestones: { deliveries: 1 }, completedContracts: [] },
      ),
    ).toBe(true);
    expect(
      unlockStateChanged(
        { unlockedTypeIds: ['a'], milestones: { deliveries: 1 }, completedContracts: ['c1'] },
        { unlockedTypeIds: ['a'], milestones: { deliveries: 1 }, completedContracts: ['c1', 'c2'] },
      ),
    ).toBe(true);
    expect(
      unlockStateChanged(
        { unlockedTypeIds: ['a'], milestones: { deliveries: 1, routes: 2 }, completedContracts: [] },
        { unlockedTypeIds: ['a'], milestones: { deliveries: 1, routes: 3 }, completedContracts: [] },
      ),
    ).toBe(true);
  });

  test('rejects bad hook input', () => {
    expect(() => syncMilestoneUnlocks(null as never)).toThrow(TypeError);
    expect(() => syncMilestoneUnlocks({ vehicles: null } as never)).toThrow(TypeError);
    expect(() => syncMilestoneUnlocks(makeGame(), { year: Number.NaN })).toThrow(TypeError);
    expect(() => syncMilestoneUnlocks(makeGame(), { startingYear: Infinity })).toThrow(TypeError);
    expect(() => syncMilestoneUnlocks(makeGame(), { day: -1 })).toThrow(TypeError);
    expect(() => syncMilestoneUnlocks(makeGame(), { registry: {} as never })).toThrow(TypeError);
    expect(() => syncMilestoneUnlocks(makeGame(), { emitter: {} as never })).toThrow(TypeError);
    expect(() => syncMilestoneUnlocks(makeGame(), null as never)).toThrow(TypeError);
    expect(() => applyMilestoneUnlocks(null as never)).toThrow(TypeError);
    expect(() => new MilestoneUnlockHooks(null as never)).toThrow(TypeError);
    expect(() => new MilestoneUnlockHooks({ registry: {} as never }).sync(makeGame())).toThrow(TypeError);
    const hooks = new MilestoneUnlockHooks();
    expect(() => hooks.onUnlock(null as never)).toThrow(TypeError);
    expect(() => hooks.subscribe(null as never)).toThrow(TypeError);
    expect(() => buildMilestoneProgress(null as never, 2000)).toThrow(TypeError);
    expect(() => buildMilestoneProgress(createUnlockState(), Number.NaN)).toThrow(TypeError);
    expect(() => newlyUnlockedTypes(null as never, createUnlockState(), 2000)).toThrow(TypeError);
    expect(() => newlyUnlockedTypes(createUnlockState(), createUnlockState(), Number.NaN)).toThrow(TypeError);
  });

  test('source purity holds for the milestone modules', () => {
    const milestonesSource = readFileSync(
      fileURLToPath(new URL('../../src/sim/unlocks/milestones.ts', import.meta.url)),
      'utf8',
    );
    const hooksSource = readFileSync(
      fileURLToPath(new URL('../../src/sim/fleet/milestoneHooks.ts', import.meta.url)),
      'utf8',
    );
    for (const source of [milestonesSource, hooksSource]) {
      expect(source).not.toMatch(/from\s+['"]three/);
      expect(source).not.toMatch(/\/render\//);
      expect(source).not.toMatch(/\/ui\//);
      expect(source).not.toMatch(/innerHTML/);
    }
    // Milestone hooks read the shared save helper but never change locks or write saves.
    expect(hooksSource).not.toMatch(/writeFile|localStorage/);
  });
});
