import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { RAIL_LOCO_TYPES, RAIL_VEHICLE_TYPES, RAIL_WAGON_TYPES } from '../../src/data/vehicles/railRoster';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import type {
  BoatVehicleType,
  CargoClass,
  PlaneVehicleType,
  TransportKind,
} from '../../src/data/vehicles/types';
import type { UnlockState } from '../../src/sim/fleet/types';
import { getRemainingUnlockNeeds } from '../../src/sim/unlocks/rules';
import { createUnlockState, createVehicleRegistry } from '../../src/sim/unlocks/registry';
import { advanceMilestone, completeContract } from '../../src/sim/unlocks/state';
import {
  DEALERSHIP_DEPOT_KINDS,
  DEALERSHIP_NEEDS_DEPOT,
  DEALERSHIP_TABS,
  DEALERSHIP_VEHICLE_REGISTRY,
  DealershipCardsPanel,
  addConsistWagon,
  buildConsistView,
  buildDealershipView,
  clearConsistWagons,
  createConsistBuilder,
  removeConsistWagon,
  sanitizeConsistBuilder,
  setConsistLoco,
  type ConsistBuilderState,
  type DealershipBuyOutcome,
  type DealershipBuyRequest,
  type DealershipStat,
  type DealershipVehicleCard,
} from '../../src/ui/panels/dealershipCards';

const testPlane: PlaneVehicleType = {
  id: 'sky_test',
  name: 'Sky Test',
  description: 'Synthetic feeder aircraft for dealership tests.',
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
  unlock: { starter: false, year: 2000, milestones: [{ stat: 'routes', atLeast: 10 }], contract: null },
};

const testJet: PlaneVehicleType = {
  id: 'jet_test',
  name: 'Jet Test',
  description: 'Synthetic regional jet for dealership tests.',
  transport: 'plane',
  vehicleClass: 'regional',
  era: 2,
  introYear: 2005,
  purchaseCost: 30_000,
  runningCostPerDay: 14,
  reliability: 0.88,
  capacity: 40,
  speedTilesPerSec: 6.2,
  range: 80,
  minAirport: 'regional',
  cargoClasses: ['general', 'mail', 'chilled', 'heavy'],
  primaryColor: 0x4f7fc4,
  secondaryColor: 0xf4f0df,
  unlock: {
    starter: false,
    year: 2005,
    milestones: [{ stat: 'ownedByTransport.plane', atLeast: 5 }],
    contract: 'air_run',
  },
};

const testBoat: BoatVehicleType = {
  id: 'barge_test',
  name: 'Barge Test',
  description: 'Synthetic river barge for dealership tests.',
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
  unlock: { starter: false, year: 2000, milestones: [{ stat: 'routes', atLeast: 5 }], contract: null },
};

// Stage 1 trucks, the rail roster and synthetic plane and boat types cover every transport kind.
const REGISTRY = createVehicleRegistry([
  ...STAGE1_VEHICLE_TYPES,
  ...RAIL_VEHICLE_TYPES,
  testPlane,
  testJet,
  testBoat,
]);

const CONTRACT_NAMES: Readonly<Record<string, string>> = {
  fuel_run: 'Fuel Run',
  air_run: 'Air Freight Run',
};

function statLines(card: DealershipVehicleCard): string[] {
  return card.stats.map((stat) => `${stat.label}: ${stat.value}`);
}

function findCard(cards: readonly DealershipVehicleCard[], typeId: string): DealershipVehicleCard {
  const card = cards.find((entry) => entry.typeId === typeId);
  if (!card) throw new Error(`No card ${typeId}`);
  return card;
}

function chainWagons(builder: ConsistBuilderState, wagonIds: readonly string[]): ConsistBuilderState {
  let current = builder;
  for (const id of wagonIds) {
    const result = addConsistWagon(current, id, REGISTRY);
    if (!result.ok) throw new Error(result.error);
    current = result.builder;
  }
  return current;
}

describe('VEH-004 dealership cards', () => {
  test('truck tab lists available and locked cards with stats and exact unlock needs', () => {
    const unlock = createUnlockState();
    const view = buildDealershipView({
      unlockState: unlock,
      year: 2000,
      registry: REGISTRY,
      contractNames: CONTRACT_NAMES,
    });

    expect(view.year).toBe(2000);
    expect(view.transport).toBe('truck');
    expect(view.consist).toBeNull();
    expect(view.consistBuilder).toEqual({ locoTypeId: null, wagonTypeIds: [] });

    // Transport tabs carry counts and the first locked card with its exact needs.
    expect(DEALERSHIP_TABS).toEqual(['truck', 'train', 'plane', 'boat']);
    expect(view.tabs).toEqual([
      {
        transport: 'truck',
        label: 'Truck',
        classes: ['box', 'van', 'tipper', 'tanker', 'reefer'],
        depotKind: 'road_depot',
        totalCount: 12,
        availableCount: 1,
        lockedCount: 11,
        firstLocked: {
          typeId: 'city_van',
          name: 'City Van',
          remainingNeeds: ['deliveries: 0/1 (1 more needed)'],
        },
      },
      {
        transport: 'train',
        label: 'Train',
        classes: ['shunter', 'freight', 'heavy', 'express', 'wagon'],
        depotKind: 'rail_depot',
        totalCount: 22,
        availableCount: 6,
        lockedCount: 16,
        firstLocked: {
          typeId: 'yard_shunter',
          name: 'Yard Shunter',
          remainingNeeds: ['vehicles owned: 0/4 (4 more needed)'],
        },
      },
      {
        transport: 'plane',
        label: 'Plane',
        classes: ['feeder', 'regional'],
        depotKind: 'hangar',
        totalCount: 2,
        availableCount: 0,
        lockedCount: 2,
        firstLocked: {
          typeId: 'sky_test',
          name: 'Sky Test',
          remainingNeeds: ['routes: 0/10 (10 more needed)'],
        },
      },
      {
        transport: 'boat',
        label: 'Boat',
        classes: ['barge'],
        depotKind: 'boatyard',
        totalCount: 1,
        availableCount: 0,
        lockedCount: 1,
        firstLocked: {
          typeId: 'barge_test',
          name: 'Barge Test',
          remainingNeeds: ['routes: 0/5 (5 more needed)'],
        },
      },
    ]);
    expect(view.available.map((card) => card.typeId)).toEqual(['small_truck']);
    expect(view.locked.map((card) => card.typeId)).toEqual([
      'city_van',
      'mini_tipper',
      'farm_tanker',
      'ice_van',
      'courier_van',
      'box_truck',
      'quarry_tipper',
      'fuel_tanker',
      'cold_reefer',
      'metro_van',
      'freight_liner',
    ]);
    // Cards show available first, then locked, each in registry order.
    expect(view.cards.map((card) => card.typeId)).toEqual([
      'small_truck',
      ...view.locked.map((card) => card.typeId),
    ]);
    expect(view.firstLocked).toEqual({
      typeId: 'city_van',
      name: 'City Van',
      remainingNeeds: ['deliveries: 0/1 (1 more needed)'],
    });

    // Every locked card carries the exact remaining needs of the VEH-002/VEH-003 selectors.
    for (const card of view.locked) {
      expect(card.unlock.remainingNeeds).toEqual(
        getRemainingUnlockNeeds(card.typeId, unlock, 2000, REGISTRY),
      );
      expect(card.unlock.remainingNeeds.length).toBeGreaterThan(0);
    }
    for (const card of view.available) {
      expect(card.unlock.remainingNeeds).toEqual([]);
      expect(card.unlock.locked).toBe(false);
    }

    const small = findCard(view.cards, 'small_truck');
    expect(small).toMatchObject({
      typeId: 'small_truck',
      name: 'Small Truck',
      transport: 'truck',
      vehicleClass: 'box',
      role: null,
      era: 1,
      introYear: 2000,
      purchaseCost: 3_000,
      runningCostPerDay: 2,
      reliability: 0.9,
      capacity: 10,
      speed: 2.2,
      hill: 2,
      pullFree: null,
      maxWagons: null,
      range: null,
      minAirport: null,
      draft: null,
      cargoClasses: ['general', 'bulk', 'chilled'],
      depotKind: 'road_depot',
      depotLabel: 'road depot',
      buyHint: 'Needs a road depot.',
      summary: ['Truck', 'Era 1', 'Box'],
      unlocked: true,
      locked: false,
    });
    expect(statLines(small)).toEqual([
      'Capacity: 10',
      'Top speed: 2.2 tiles/s',
      'Hill: 2',
      'Purchase cost: $3,000',
      'Running cost: $2/day',
      'Reliability: 90%',
      'Cargo classes: general, bulk, chilled',
    ]);
    expect(small.unlock).toEqual({
      locked: false,
      via: 'starter',
      year: { required: null, current: 2000, met: true, remaining: 0, text: 'No year requirement' },
      milestones: [],
      contract: { id: null, name: null, completed: false, text: '' },
      remainingNeeds: [],
    });

    // Locked card with a milestone: progress and exact needs.
    const cityVan = findCard(view.cards, 'city_van');
    expect(cityVan.locked).toBe(true);
    expect(cityVan.unlocked).toBe(false);
    expect(cityVan.summary).toEqual(['Truck', 'Era 1', 'Van']);
    expect(statLines(cityVan)).toEqual([
      'Capacity: 8',
      'Top speed: 2.8 tiles/s',
      'Hill: 2',
      'Purchase cost: $2,600',
      'Running cost: $1.5/day',
      'Reliability: 92%',
      'Cargo classes: general, mail',
    ]);
    expect(cityVan.unlock).toEqual({
      locked: true,
      via: null,
      year: { required: 2000, current: 2000, met: true, remaining: 0, text: 'Year 2000 (met: year 2000)' },
      milestones: [
        {
          stat: 'deliveries',
          label: 'deliveries',
          current: 0,
          atLeast: 1,
          remaining: 1,
          met: false,
          text: 'deliveries: 0/1 (1 more needed)',
        },
      ],
      contract: { id: null, name: null, completed: false, text: '' },
      remainingNeeds: ['deliveries: 0/1 (1 more needed)'],
    });

    // Locked card with a year plus a milestone shows both progress lines.
    const iceVan = findCard(view.cards, 'ice_van');
    expect(iceVan.unlock.year).toEqual({
      required: 2001,
      current: 2000,
      met: false,
      remaining: 1,
      text: 'Year 2001 (1 year to go)',
    });
    expect(iceVan.unlock.milestones).toEqual([
      {
        stat: 'deliveries',
        label: 'deliveries',
        current: 0,
        atLeast: 10,
        remaining: 10,
        met: false,
        text: 'deliveries: 0/10 (10 more needed)',
      },
    ]);
    expect(iceVan.unlock.remainingNeeds).toEqual([
      'Reach year 2001 (1 year to go)',
      'deliveries: 0/10 (10 more needed)',
    ]);

    // Locked card with a contract shows the contract name and the exact contract need.
    const fuel = findCard(view.cards, 'fuel_tanker');
    expect(fuel.unlock.year).toEqual({
      required: 2005,
      current: 2000,
      met: false,
      remaining: 5,
      text: 'Year 2005 (5 years to go)',
    });
    expect(fuel.unlock.milestones).toEqual([]);
    expect(fuel.unlock.contract).toEqual({
      id: 'fuel_run',
      name: 'Fuel Run',
      completed: false,
      text: 'Contract Fuel Run (not completed)',
    });
    expect(fuel.unlock.remainingNeeds).toEqual(['or complete contract fuel_run']);

    // Without a name map the contract ID is the name; with progress the card unlocks.
    const unnamed = buildDealershipView({ unlockState: unlock, year: 2000, registry: REGISTRY });
    expect(findCard(unnamed.cards, 'fuel_tanker').unlock.contract).toEqual({
      id: 'fuel_run',
      name: 'fuel_run',
      completed: false,
      text: 'Contract fuel_run (not completed)',
    });

    // More deliveries and a later year unlock more cards through the same pure selectors.
    const later = advanceMilestone(unlock, 'deliveries', 10);
    const laterView = buildDealershipView({ unlockState: later, year: 2001, registry: REGISTRY });
    expect(laterView.available.map((card) => card.typeId)).toEqual([
      'small_truck',
      'city_van',
      'farm_tanker',
      'ice_van',
    ]);
    expect(laterView.locked[0].typeId).toBe('mini_tipper');
    expect(laterView.firstLocked).toEqual({
      typeId: 'mini_tipper',
      name: 'Mini Tipper',
      remainingNeeds: ['bulk cargo units: 0/20 (20 more needed)'],
    });
    expect(findCard(laterView.cards, 'ice_van').unlocked).toBe(true);
    expect(findCard(laterView.cards, 'ice_van').unlock.via).toBe('requirements');

    // Completing the contract unlocks the contract-only card ahead of year and milestones.
    const contractDone = completeContract(unlock, 'fuel_run');
    const contractView = buildDealershipView({
      unlockState: contractDone,
      year: 2000,
      registry: REGISTRY,
      contractNames: CONTRACT_NAMES,
    });
    const fuelDone = findCard(contractView.cards, 'fuel_tanker');
    expect(fuelDone.unlocked).toBe(true);
    expect(fuelDone.unlock.via).toBe('contract');
    expect(fuelDone.unlock.remainingNeeds).toEqual([]);
    expect(fuelDone.unlock.contract).toEqual({
      id: 'fuel_run',
      name: 'Fuel Run',
      completed: true,
      text: 'Contract Fuel Run (completed)',
    });

    // Default registry holds the data files on disk now: 12 stage 1 + 8 stage 2 trucks and 22 rail.
    expect(DEALERSHIP_VEHICLE_REGISTRY.types.length).toBe(42);
    const defaultTruck = buildDealershipView({ unlockState: unlock, year: 2000 });
    expect(defaultTruck.tabs[0]).toMatchObject({ transport: 'truck', totalCount: 20, availableCount: 1 });
    expect(defaultTruck.tabs[1]).toMatchObject({ transport: 'train', totalCount: 22, availableCount: 6 });
    expect(defaultTruck.tabs[2]).toMatchObject({ transport: 'plane', totalCount: 0, availableCount: 0 });
    expect(defaultTruck.tabs[3]).toMatchObject({ transport: 'boat', totalCount: 0, availableCount: 0 });
    const defaultPlane = buildDealershipView({ unlockState: unlock, year: 2000, transport: 'plane' });
    expect(defaultPlane.cards).toEqual([]);
    expect(defaultPlane.firstLocked).toBeNull();
    const defaultBoat = buildDealershipView({ unlockState: unlock, year: 2000, transport: 'boat' });
    expect(defaultBoat.cards).toEqual([]);
    expect(defaultBoat.firstLocked).toBeNull();
  });

  test('views are pure: cards copy their data and reject bad input', () => {
    const unlock = createUnlockState();
    const before = JSON.stringify(unlock);
    const view = buildDealershipView({ unlockState: unlock, year: 2000, registry: REGISTRY });
    const small = view.cards[0];

    // Changing returned cards, lists and progress never touches the unlock state or later views.
    (small.stats as DealershipStat[]).push({ label: 'Hacked', value: '999' });
    (small.summary as string[]).push('mutated');
    (small.cargoClasses as CargoClass[]).push('mail');
    (findCard(view.cards, 'city_van').unlock.remainingNeeds as string[]).push('mutated');
    (findCard(view.cards, 'city_van').unlock.milestones as unknown[]).push('mutated');
    (view.tabs[0].firstLocked!.remainingNeeds as string[]).push('mutated');
    expect(JSON.stringify(unlock)).toBe(before);

    const again = buildDealershipView({ unlockState: unlock, year: 2000, registry: REGISTRY });
    expect(statLines(findCard(again.cards, 'small_truck'))).toEqual([
      'Capacity: 10',
      'Top speed: 2.2 tiles/s',
      'Hill: 2',
      'Purchase cost: $3,000',
      'Running cost: $2/day',
      'Reliability: 90%',
      'Cargo classes: general, bulk, chilled',
    ]);
    expect(findCard(again.cards, 'small_truck').cargoClasses).toEqual(['general', 'bulk', 'chilled']);
    expect(findCard(again.cards, 'city_van').unlock.remainingNeeds).toEqual([
      'deliveries: 0/1 (1 more needed)',
    ]);
    expect(again.tabs[0].firstLocked!.remainingNeeds).toEqual(['deliveries: 0/1 (1 more needed)']);

    // Bad inputs throw clear errors instead of guessing.
    expect(() => buildDealershipView(null as never)).toThrow(
      'Dealership view needs an unlock state and a finite year.',
    );
    expect(() =>
      buildDealershipView({ unlockState: unlock, year: Number.NaN, registry: REGISTRY }),
    ).toThrow('Dealership view needs an unlock state and a finite year.');
    expect(() =>
      buildDealershipView({
        unlockState: unlock,
        year: 2000,
        registry: REGISTRY,
        transport: 'spaceship' as TransportKind,
      }),
    ).toThrow('Unknown dealership tab: spaceship.');
    expect(() =>
      buildDealershipView({
        unlockState: unlock,
        year: 2000,
        registry: REGISTRY,
        consist: { locoTypeId: 7, wagonTypeIds: [] } as unknown as ConsistBuilderState,
      }),
    ).toThrow('Consist builder is not valid.');
  });

  test('train tab is a consist builder with live capacity, speed, hill, running cost and price', () => {
    const unlock = advanceMilestone(createUnlockState(), 'vehiclesOwned', 4);
    const view = buildDealershipView({
      unlockState: unlock,
      year: 2000,
      registry: REGISTRY,
      transport: 'train',
    });

    expect(view.tabs[1]).toMatchObject({
      transport: 'train',
      totalCount: 22,
      availableCount: 7,
      lockedCount: 15,
      firstLocked: {
        typeId: 'freight_hauler',
        name: 'Freight Hauler',
        remainingNeeds: ['deliveries: 0/30 (30 more needed)'],
      },
    });
    // Rail registry order is locomotives then wagons: yard_shunter and all six wagons are open.
    expect(view.available.map((card) => card.typeId)).toEqual([
      'yard_shunter',
      'open_wagon',
      'van_wagon',
      'flat_wagon',
      'tank_wagon',
      'reefer_wagon',
      'mail_wagon',
    ]);
    expect(view.locked).toHaveLength(15);
    expect(view.locked[0].typeId).toBe('freight_hauler');

    const loco = findCard(view.cards, 'yard_shunter');
    expect(loco).toMatchObject({
      role: 'loco',
      vehicleClass: 'shunter',
      capacity: 0,
      speed: 2.8,
      hill: 2,
      pullFree: 2,
      maxWagons: 3,
      cargoClasses: [],
      depotKind: 'rail_depot',
      depotLabel: 'rail depot',
      buyHint: 'Needs a rail depot.',
      summary: ['Train', 'Era 1', 'Shunter', 'Locomotive'],
      unlocked: true,
      locked: false,
    });
    expect(loco.unlock.via).toBe('requirements');
    expect(statLines(loco)).toEqual([
      'Top speed: 2.8 tiles/s',
      'Hill: 2',
      'Pull-free wagons: 2',
      'Max wagons: 3',
      'Purchase cost: $8,000',
      'Running cost: $4/day',
      'Reliability: 86%',
      'Capacity: 0 (wagons carry cargo)',
      'Cargo classes: none',
    ]);

    const wagon = findCard(view.cards, 'open_wagon');
    expect(wagon).toMatchObject({
      role: 'wagon',
      capacity: 40,
      speed: 4.2,
      hill: null,
      pullFree: null,
      maxWagons: null,
      cargoClasses: ['bulk'],
      summary: ['Train', 'Era 1', 'Wagon'],
      unlocked: true,
    });
    expect(statLines(wagon)).toEqual([
      'Capacity: 40',
      'Speed limit: 4.2 tiles/s',
      'Purchase cost: $2,200',
      'Running cost: $1.5/day',
      'Reliability: 90%',
      'Cargo classes: bulk',
    ]);

    // Builder state is immutable and reports errors for bad picks.
    const empty = createConsistBuilder();
    expect(empty).toEqual({ locoTypeId: null, wagonTypeIds: [] });
    expect(setConsistLoco(empty, 'small_truck', REGISTRY)).toEqual({
      ok: false,
      error: 'Type small_truck is not a locomotive.',
    });
    expect(setConsistLoco(empty, 'nope', REGISTRY)).toEqual({
      ok: false,
      error: 'Unknown vehicle type: nope.',
    });
    expect(setConsistLoco(empty, '', REGISTRY)).toEqual({
      ok: false,
      error: 'Unknown vehicle type: .',
    });
    expect(setConsistLoco(null as never, 'yard_shunter', REGISTRY)).toEqual({
      ok: false,
      error: 'Consist builder is not valid.',
    });
    expect(addConsistWagon(empty, 'open_wagon', REGISTRY)).toEqual({
      ok: false,
      error: 'Choose a locomotive before adding wagons.',
    });

    const picked = setConsistLoco(empty, 'yard_shunter', REGISTRY);
    if (!picked.ok) throw new Error(picked.error);
    const withLoco = picked.builder;
    expect(withLoco).toEqual({ locoTypeId: 'yard_shunter', wagonTypeIds: [] });
    expect(empty).toEqual({ locoTypeId: null, wagonTypeIds: [] });
    expect(addConsistWagon(withLoco, 'small_truck', REGISTRY)).toEqual({
      ok: false,
      error: 'Type small_truck is not a wagon.',
    });
    expect(addConsistWagon(withLoco, 'nope', REGISTRY)).toEqual({
      ok: false,
      error: 'Unknown vehicle type: nope.',
    });

    const three = chainWagons(withLoco, ['open_wagon', 'open_wagon', 'open_wagon']);
    expect(three.wagonTypeIds).toEqual(['open_wagon', 'open_wagon', 'open_wagon']);
    expect(withLoco.wagonTypeIds).toEqual([]);
    expect(addConsistWagon(three, 'open_wagon', REGISTRY)).toEqual({
      ok: false,
      error: 'Locomotive yard_shunter can pull at most 3 wagons.',
    });

    // Switching to a smaller locomotive is refused when the chosen wagons do not fit.
    const freightPick = setConsistLoco(createConsistBuilder(), 'freight_hauler', REGISTRY);
    if (!freightPick.ok) throw new Error(freightPick.error);
    const fourBehindFreight = chainWagons(freightPick.builder, [
      'open_wagon',
      'open_wagon',
      'open_wagon',
      'open_wagon',
    ]);
    expect(setConsistLoco(fourBehindFreight, 'yard_shunter', REGISTRY)).toEqual({
      ok: false,
      error: 'Locomotive yard_shunter can pull at most 3 wagons.',
    });
    expect(setConsistLoco(three, 'yard_shunter', REGISTRY)).toEqual({ ok: true, builder: three });

    // Wagon removal checks the index and keeps the input builder.
    expect(removeConsistWagon(three, 3)).toEqual({ ok: false, error: 'Wagon index 3 is out of range.' });
    expect(removeConsistWagon(three, -1)).toEqual({ ok: false, error: 'Wagon index -1 is out of range.' });
    expect(removeConsistWagon(three, 1.5)).toEqual({
      ok: false,
      error: 'Wagon index 1.5 is out of range.',
    });
    const removed = removeConsistWagon(three, 1);
    expect(removed).toEqual({
      ok: true,
      builder: { locoTypeId: 'yard_shunter', wagonTypeIds: ['open_wagon', 'open_wagon'] },
    });
    expect(three.wagonTypeIds).toEqual(['open_wagon', 'open_wagon', 'open_wagon']);
    expect(clearConsistWagons(three)).toEqual({ locoTypeId: 'yard_shunter', wagonTypeIds: [] });
    expect(() => clearConsistWagons({ locoTypeId: 5, wagonTypeIds: [] } as never)).toThrow(
      'Consist builder is not valid.',
    );

    // Live consist stats: yard_shunter + 3 open wagons.
    // speed = min(2.8, 4.2) = 2.8; capacity = 3 * 40 = 120;
    // loaded hill = max(1, 2 - ceil((3 - 2) / 4)) = 1; empty hill = 2;
    // purchase = 8000 + 3 * 2200 = 14600; running = 4 + 3 * 1.5 = 8.5/day.
    const built = buildConsistView(three, REGISTRY);
    expect(built).not.toBeNull();
    const consist = built!;
    expect(consist.locoTypeId).toBe('yard_shunter');
    expect(consist.locoName).toBe('Yard Shunter');
    expect(consist.wagonTypeIds).toEqual(['open_wagon', 'open_wagon', 'open_wagon']);
    expect(consist.wagonCount).toBe(3);
    expect(consist.maxWagons).toBe(3);
    expect(consist.canAddWagon).toBe(false);
    expect(consist.capacity).toBe(120);
    expect(consist.capacityByCargoClass).toEqual({
      general: 0,
      bulk: 120,
      liquid: 0,
      chilled: 0,
      heavy: 0,
      mail: 0,
    });
    expect(consist.speed).toBe(2.8);
    expect(consist.hill).toBe(1);
    expect(consist.hillEmpty).toBe(2);
    expect(consist.runningCostPerDay).toBe(8.5);
    expect(consist.purchaseCost).toBe(14_600);
    expect(consist.wagons).toEqual([
      {
        typeId: 'open_wagon',
        name: 'Open Wagon',
        capacity: 40,
        speedLimit: 4.2,
        purchaseCost: 2_200,
        cargoClasses: ['bulk'],
      },
      {
        typeId: 'open_wagon',
        name: 'Open Wagon',
        capacity: 40,
        speedLimit: 4.2,
        purchaseCost: 2_200,
        cargoClasses: ['bulk'],
      },
      {
        typeId: 'open_wagon',
        name: 'Open Wagon',
        capacity: 40,
        speedLimit: 4.2,
        purchaseCost: 2_200,
        cargoClasses: ['bulk'],
      },
    ]);
    expect(consist.stats).toEqual([
      { label: 'Capacity', value: '120' },
      { label: 'Top speed', value: '2.8 tiles/s' },
      { label: 'Hill (loaded)', value: '1' },
      { label: 'Hill (empty)', value: '2' },
      { label: 'Running cost', value: '$8.5/day' },
      { label: 'Purchase price', value: '$14,600' },
    ]);
    expect(consist.buyRequest).toEqual({
      transport: 'train',
      typeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'open_wagon', 'open_wagon'],
    });

    // Mixed wagons: each cargo class adds only the wagons that can carry it.
    const mixed = chainWagons(withLoco, ['open_wagon', 'van_wagon', 'tank_wagon']);
    const mixedView = buildConsistView(mixed, REGISTRY)!;
    expect(mixedView.capacity).toBe(110);
    expect(mixedView.capacityByCargoClass).toEqual({
      general: 34,
      bulk: 40,
      liquid: 36,
      chilled: 0,
      heavy: 34,
      mail: 0,
    });
    expect(mixedView.speed).toBe(2.8);
    expect(mixedView.hill).toBe(1);
    expect(mixedView.hillEmpty).toBe(2);
    expect(mixedView.runningCostPerDay).toBe(8.1);
    expect(mixedView.purchaseCost).toBe(15_200);
    expect(mixedView.wagons.map((entry) => entry.name)).toEqual(['Open Wagon', 'Box Wagon', 'Tank Wagon']);
    expect(mixedView.canAddWagon).toBe(false);
    expect(mixedView.stats).toEqual([
      { label: 'Capacity', value: '110' },
      { label: 'Top speed', value: '2.8 tiles/s' },
      { label: 'Hill (loaded)', value: '1' },
      { label: 'Hill (empty)', value: '2' },
      { label: 'Running cost', value: '$8.1/day' },
      { label: 'Purchase price', value: '$15,200' },
    ]);

    // Invalid recipes give no consist view.
    expect(buildConsistView(createConsistBuilder(), REGISTRY)).toBeNull();
    expect(buildConsistView({ locoTypeId: 'small_truck', wagonTypeIds: [] }, REGISTRY)).toBeNull();
    expect(
      buildConsistView(
        { locoTypeId: 'yard_shunter', wagonTypeIds: ['open_wagon', 'open_wagon', 'open_wagon', 'open_wagon'] },
        REGISTRY,
      ),
    ).toBeNull();
    expect(buildConsistView({ locoTypeId: 'yard_shunter', wagonTypeIds: ['nope'] }, REGISTRY)).toBeNull();

    // The view carries the consist builder on the train tab and copies the builder state.
    const trainView = buildDealershipView({
      unlockState: unlock,
      year: 2000,
      registry: REGISTRY,
      transport: 'train',
      consist: three,
    });
    expect(trainView.consist).toEqual(consist);
    expect(trainView.consistBuilder).toEqual(three);
    (trainView.consistBuilder.wagonTypeIds as string[]).push('open_wagon');
    expect(three.wagonTypeIds).toEqual(['open_wagon', 'open_wagon', 'open_wagon']);
    const truckView = buildDealershipView({
      unlockState: unlock,
      year: 2000,
      registry: REGISTRY,
      consist: three,
    });
    expect(truckView.consist).toBeNull();
    expect(truckView.consistBuilder).toEqual(three);

    // Locked picks are dropped: a locked locomotive clears the recipe, locked or extra wagons go.
    const freshState = createUnlockState();
    expect(sanitizeConsistBuilder(three, freshState, 2000, REGISTRY)).toEqual({
      locoTypeId: null,
      wagonTypeIds: [],
    });
    expect(sanitizeConsistBuilder(three, unlock, 2000, REGISTRY)).toEqual(three);
    expect(
      sanitizeConsistBuilder(
        {
          locoTypeId: 'yard_shunter',
          wagonTypeIds: ['open_wagon', 'nope', 'small_truck', 'open_wagon', 'open_wagon', 'open_wagon'],
        },
        unlock,
        2000,
        REGISTRY,
      ),
    ).toEqual({ locoTypeId: 'yard_shunter', wagonTypeIds: ['open_wagon', 'open_wagon', 'open_wagon'] });
    const lockedWagon = {
      ...RAIL_WAGON_TYPES[0],
      id: 'secret_wagon',
      name: 'Secret Wagon',
      unlock: { starter: false, year: 2010, milestones: [], contract: null },
    };
    const miniRegistry = createVehicleRegistry([RAIL_LOCO_TYPES[0], RAIL_WAGON_TYPES[0], lockedWagon]);
    expect(
      sanitizeConsistBuilder(
        { locoTypeId: 'yard_shunter', wagonTypeIds: ['secret_wagon', 'open_wagon', 'open_wagon'] },
        unlock,
        2000,
        miniRegistry,
      ),
    ).toEqual({ locoTypeId: 'yard_shunter', wagonTypeIds: ['open_wagon', 'open_wagon'] });
    const lockedTrain = buildDealershipView({
      unlockState: freshState,
      year: 2000,
      registry: REGISTRY,
      transport: 'train',
      consist: three,
    });
    expect(lockedTrain.consist).toBeNull();
    expect(lockedTrain.consistBuilder).toEqual({ locoTypeId: null, wagonTypeIds: [] });
    const miniTrain = buildDealershipView({
      unlockState: unlock,
      year: 2000,
      registry: miniRegistry,
      transport: 'train',
      consist: { locoTypeId: 'yard_shunter', wagonTypeIds: ['open_wagon', 'secret_wagon'] },
    });
    expect(miniTrain.consistBuilder).toEqual({ locoTypeId: 'yard_shunter', wagonTypeIds: ['open_wagon'] });
    expect(miniTrain.consist?.wagonTypeIds).toEqual(['open_wagon']);
  });

  test('plane and boat tabs show mode stats, year and milestone progress and contract names', () => {
    const fresh = createUnlockState();
    const planeView = buildDealershipView({
      unlockState: fresh,
      year: 2000,
      registry: REGISTRY,
      transport: 'plane',
      contractNames: { air_run: 'Air Freight Run' },
    });
    expect(planeView.tabs[2]).toEqual({
      transport: 'plane',
      label: 'Plane',
      classes: ['feeder', 'regional'],
      depotKind: 'hangar',
      totalCount: 2,
      availableCount: 0,
      lockedCount: 2,
      firstLocked: {
        typeId: 'sky_test',
        name: 'Sky Test',
        remainingNeeds: ['routes: 0/10 (10 more needed)'],
      },
    });
    expect(planeView.available).toEqual([]);
    expect(planeView.locked.map((card) => card.typeId)).toEqual(['sky_test', 'jet_test']);
    expect(planeView.cards.map((card) => card.typeId)).toEqual(['sky_test', 'jet_test']);

    const feeder = findCard(planeView.cards, 'sky_test');
    expect(feeder).toMatchObject({
      role: null,
      capacity: 12,
      speed: 3.5,
      hill: null,
      range: 32,
      minAirport: 'airstrip',
      draft: null,
      summary: ['Plane', 'Era 1', 'Feeder'],
      depotKind: 'hangar',
      depotLabel: 'hangar',
      buyHint: 'Needs a hangar.',
      locked: true,
    });
    expect(statLines(feeder)).toEqual([
      'Capacity: 12',
      'Top speed: 3.5 tiles/s',
      'Range: 32 tiles',
      'Min airport: Airstrip',
      'Purchase cost: $12,000',
      'Running cost: $7/day',
      'Reliability: 86%',
      'Cargo classes: general, mail, chilled, heavy',
    ]);
    expect(feeder.unlock).toEqual({
      locked: true,
      via: null,
      year: { required: 2000, current: 2000, met: true, remaining: 0, text: 'Year 2000 (met: year 2000)' },
      milestones: [
        {
          stat: 'routes',
          label: 'routes',
          current: 0,
          atLeast: 10,
          remaining: 10,
          met: false,
          text: 'routes: 0/10 (10 more needed)',
        },
      ],
      contract: { id: null, name: null, completed: false, text: '' },
      remainingNeeds: ['routes: 0/10 (10 more needed)'],
    });

    const jet = findCard(planeView.cards, 'jet_test');
    expect(jet.summary).toEqual(['Plane', 'Era 2', 'Regional']);
    expect(statLines(jet)).toEqual([
      'Capacity: 40',
      'Top speed: 6.2 tiles/s',
      'Range: 80 tiles',
      'Min airport: Regional',
      'Purchase cost: $30,000',
      'Running cost: $14/day',
      'Reliability: 88%',
      'Cargo classes: general, mail, chilled, heavy',
    ]);
    expect(jet.unlock.year).toEqual({
      required: 2005,
      current: 2000,
      met: false,
      remaining: 5,
      text: 'Year 2005 (5 years to go)',
    });
    expect(jet.unlock.milestones).toEqual([
      {
        stat: 'ownedByTransport.plane',
        label: 'planes owned',
        current: 0,
        atLeast: 5,
        remaining: 5,
        met: false,
        text: 'planes owned: 0/5 (5 more needed)',
      },
    ]);
    expect(jet.unlock.contract).toEqual({
      id: 'air_run',
      name: 'Air Freight Run',
      completed: false,
      text: 'Contract Air Freight Run (not completed)',
    });
    expect(jet.unlock.remainingNeeds).toEqual([
      'Reach year 2005 (5 years to go)',
      'planes owned: 0/5 (5 more needed)',
      'or complete contract air_run',
    ]);

    // Routes 10 unlock the feeder plane by requirements.
    const routes10 = advanceMilestone(fresh, 'routes', 10);
    const openPlane = buildDealershipView({
      unlockState: routes10,
      year: 2000,
      registry: REGISTRY,
      transport: 'plane',
    });
    expect(openPlane.available.map((card) => card.typeId)).toEqual(['sky_test']);
    expect(openPlane.locked.map((card) => card.typeId)).toEqual(['jet_test']);
    const openFeeder = findCard(openPlane.cards, 'sky_test');
    expect(openFeeder.unlocked).toBe(true);
    expect(openFeeder.unlock.via).toBe('requirements');
    expect(openFeeder.unlock.remainingNeeds).toEqual([]);
    expect(feeder.unlock.remainingNeeds).toEqual(['routes: 0/10 (10 more needed)']);

    // Completing the contract unlocks the jet before its year and milestone.
    const withContract = completeContract(routes10, 'air_run');
    const contractPlane = buildDealershipView({
      unlockState: withContract,
      year: 2000,
      registry: REGISTRY,
      transport: 'plane',
      contractNames: { air_run: 'Air Freight Run' },
    });
    expect(contractPlane.available.map((card) => card.typeId)).toEqual(['sky_test', 'jet_test']);
    const jetByContract = findCard(contractPlane.cards, 'jet_test');
    expect(jetByContract.unlocked).toBe(true);
    expect(jetByContract.unlock.via).toBe('contract');
    expect(jetByContract.unlock.remainingNeeds).toEqual([]);
    expect(jetByContract.unlock.contract).toEqual({
      id: 'air_run',
      name: 'Air Freight Run',
      completed: true,
      text: 'Contract Air Freight Run (completed)',
    });

    // Year 2005 plus 5 planes unlock the jet by requirements, with met milestone progress.
    const withPlanes = advanceMilestone(routes10, 'ownedByTransport.plane', 5);
    const metPlane = buildDealershipView({
      unlockState: withPlanes,
      year: 2005,
      registry: REGISTRY,
      transport: 'plane',
    });
    const jetMet = findCard(metPlane.cards, 'jet_test');
    expect(jetMet.unlocked).toBe(true);
    expect(jetMet.unlock.via).toBe('requirements');
    expect(jetMet.unlock.year.text).toBe('Year 2005 (met: year 2005)');
    expect(jetMet.unlock.milestones).toEqual([
      {
        stat: 'ownedByTransport.plane',
        label: 'planes owned',
        current: 5,
        atLeast: 5,
        remaining: 0,
        met: true,
        text: 'planes owned: 5/5 (met)',
      },
    ]);

    // Boats: draft and depot hint, locked by routes then unlocked by requirements.
    const boatView = buildDealershipView({
      unlockState: fresh,
      year: 2000,
      registry: REGISTRY,
      transport: 'boat',
    });
    expect(boatView.tabs[3]).toEqual({
      transport: 'boat',
      label: 'Boat',
      classes: ['barge'],
      depotKind: 'boatyard',
      totalCount: 1,
      availableCount: 0,
      lockedCount: 1,
      firstLocked: {
        typeId: 'barge_test',
        name: 'Barge Test',
        remainingNeeds: ['routes: 0/5 (5 more needed)'],
      },
    });
    const barge = findCard(boatView.cards, 'barge_test');
    expect(barge).toMatchObject({
      capacity: 30,
      speed: 1.8,
      hill: null,
      range: null,
      minAirport: null,
      draft: 0,
      summary: ['Boat', 'Era 1', 'Barge'],
      depotKind: 'boatyard',
      depotLabel: 'boatyard',
      buyHint: 'Needs a boatyard.',
      locked: true,
    });
    expect(statLines(barge)).toEqual([
      'Capacity: 30',
      'Top speed: 1.8 tiles/s',
      'Draft: 0 (shore)',
      'Purchase cost: $9,000',
      'Running cost: $4.5/day',
      'Reliability: 87%',
      'Cargo classes: bulk, general',
    ]);
    expect(barge.unlock.year).toEqual({
      required: 2000,
      current: 2000,
      met: true,
      remaining: 0,
      text: 'Year 2000 (met: year 2000)',
    });
    expect(barge.unlock.milestones).toEqual([
      {
        stat: 'routes',
        label: 'routes',
        current: 0,
        atLeast: 5,
        remaining: 5,
        met: false,
        text: 'routes: 0/5 (5 more needed)',
      },
    ]);
    expect(barge.unlock.remainingNeeds).toEqual(['routes: 0/5 (5 more needed)']);
    expect(barge.unlock.contract).toEqual({ id: null, name: null, completed: false, text: '' });

    const routes5 = advanceMilestone(fresh, 'routes', 5);
    const boatOpen = buildDealershipView({
      unlockState: routes5,
      year: 2000,
      registry: REGISTRY,
      transport: 'boat',
    });
    expect(boatOpen.available.map((card) => card.typeId)).toEqual(['barge_test']);
    expect(boatOpen.locked).toEqual([]);
    expect(boatOpen.firstLocked).toBeNull();
    expect(boatOpen.tabs[3]).toMatchObject({ availableCount: 1, lockedCount: 0, firstLocked: null });
    const openBarge = findCard(boatOpen.cards, 'barge_test');
    expect(openBarge.unlocked).toBe(true);
    expect(openBarge.unlock.via).toBe('requirements');
    expect(openBarge.unlock.remainingNeeds).toEqual([]);

    // Every transport kind maps to its depot kind and buy hint.
    expect(DEALERSHIP_DEPOT_KINDS).toEqual({
      truck: 'road_depot',
      train: 'rail_depot',
      plane: 'hangar',
      boat: 'boatyard',
    });
    expect(DEALERSHIP_NEEDS_DEPOT).toEqual({
      truck: 'Needs a road depot.',
      train: 'Needs a rail depot.',
      plane: 'Needs a hangar.',
      boat: 'Needs a boatyard.',
    });
  });

  test('dealership cards source is plain TypeScript and UI logic without Three.js or direct sim actions', () => {
    const source = readFileSync(new URL('../../src/ui/panels/dealershipCards.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/from\s+['"]three['"]/);
    expect(source).not.toMatch(/from\s+['"][^'"]*\/render\//);
    expect(source).not.toMatch(/from\s+['"][^'"]*sim\/fleet\/actions/);
    expect(source).not.toMatch(/from\s+['"][^'"]*simulation/);
    expect(source).not.toMatch(/from\s+['"][^'"]*sim\/types/);
    // Buying goes through the onBuy callback only; the module never calls buyVehicle.
    expect(source).not.toMatch(/\bbuyVehicle\s*\(/);
  });
});

// --- Minimal fake DOM for the panel tests ---

class FakeClassList {
  constructor(private readonly el: FakeElement) {}
  private tokens(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }
  private write(tokens: string[]): void {
    this.el.className = [...new Set(tokens)].join(' ');
  }
  add(...names: string[]): void {
    const tokens = this.tokens();
    for (const name of names) if (!tokens.includes(name)) tokens.push(name);
    this.write(tokens);
  }
  remove(...names: string[]): void {
    this.write(this.tokens().filter((name) => !names.includes(name)));
  }
  contains(name: string): boolean {
    return this.tokens().includes(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.contains(name) : !!force;
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

interface FakeEvent {
  type: string;
  target: FakeElement | null;
  currentTarget: FakeElement | null;
}

class FakeElement {
  parent: FakeElement | null = null;
  id = '';
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  title = '';
  type = '';
  disabled = false;
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: (event: FakeEvent) => void }> = [];
  readonly classList = new FakeClassList(this);

  constructor(readonly tagName: string) {}

  addEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners.push({ type, fn });
  }

  removeEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners = this.listeners.filter((listener) => listener.type !== type || listener.fn !== fn);
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    if (nodes.length > 0) this.append(...nodes);
  }

  matches(selector: string): boolean {
    if (selector === 'button[data-action]') {
      return this.tagName === 'BUTTON' && this.dataset.action !== undefined;
    }
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    return this.tagName === selector.toUpperCase();
  }

  closest(selector: string): FakeElement | null {
    let node: FakeElement | null = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parent;
    }
    return null;
  }

  click(): void {
    const event: FakeEvent = { type: 'click', target: this, currentTarget: this };
    let node: FakeElement | null = this;
    while (node) {
      event.currentTarget = node;
      for (const listener of [...node.listeners]) {
        if (listener.type === 'click') listener.fn(event);
      }
      node = node.parent;
    }
  }
}

class FakeDocument {
  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase());
  }
}

let previousDocument: unknown;

beforeEach(() => {
  previousDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = new FakeDocument();
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = previousDocument;
});

function fakeEl(tag = 'div'): FakeElement {
  return new FakeDocument().createElement(tag);
}

function all(root: FakeElement): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (node: FakeElement): void => {
    out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

function byClass(root: FakeElement, className: string): FakeElement[] {
  return all(root).filter((node) => node.classList.contains(className));
}

function one(root: FakeElement, className: string): FakeElement {
  const found = byClass(root, className);
  expect(found.length).toBe(1);
  return found[0];
}

function cardEl(root: FakeElement, typeId: string): FakeElement {
  const found = byClass(root, 'dealership-card').find((node) => node.dataset.typeId === typeId);
  if (!found) throw new Error(`No card ${typeId}`);
  return found;
}

function buttonEl(
  root: FakeElement,
  action: string,
  opts: { typeId?: string; index?: string; transport?: string } = {},
): FakeElement {
  const found = all(root).find(
    (node) =>
      node.tagName === 'BUTTON' &&
      node.dataset.action === action &&
      (opts.typeId === undefined || node.dataset.typeId === opts.typeId) &&
      (opts.index === undefined || node.dataset.index === opts.index) &&
      (opts.transport === undefined || node.dataset.transport === opts.transport),
  );
  if (!found) throw new Error(`No button ${action}`);
  return found;
}

describe('VEH-004 dealership panel', () => {
  test('renders tabs, available and locked cards with stats and unlock details and calls buy actions', () => {
    const buys: DealershipBuyRequest[] = [];
    const tabs: TransportKind[] = [];
    let outcome: DealershipBuyOutcome | undefined;
    const panel = new DealershipCardsPanel({
      onBuy: (request) => {
        buys.push(request);
        return outcome;
      },
      onTabChange: (transport) => {
        tabs.push(transport);
      },
    });
    const root = fakeEl();
    const currentPanel = (): FakeElement => {
      expect(root.children.length).toBe(1);
      return root.children[0];
    };

    panel.mount(root);
    expect(root.children.length).toBe(0);
    expect(panel.getView()).toBeNull();

    const unlock = createUnlockState();
    const unlockBefore = JSON.stringify(unlock);
    panel.update({
      unlockState: unlock,
      year: 2000,
      registry: REGISTRY,
      contractNames: CONTRACT_NAMES,
    });

    // Tabs: opening tab is Truck; each tab shows available and total counts and its first locked card.
    expect(currentPanel().classList.contains('dealership-panel')).toBe(true);
    const tabButtons = byClass(currentPanel(), 'dealership-tab');
    expect(tabButtons.map((node) => node.textContent)).toEqual([
      'Truck (1/12)',
      'Train (6/22)',
      'Plane (0/2)',
      'Boat (0/1)',
    ]);
    expect(tabButtons.map((node) => node.dataset.transport)).toEqual(['truck', 'train', 'plane', 'boat']);
    expect(tabButtons.filter((node) => node.classList.contains('active')).map((node) => node.dataset.transport)).toEqual([
      'truck',
    ]);
    expect(tabButtons[0].title).toBe('First locked: City Van — deliveries: 0/1 (1 more needed)');
    expect(tabButtons[1].title).toBe('First locked: Yard Shunter — vehicles owned: 0/4 (4 more needed)');
    expect(tabButtons[2].title).toBe('First locked: Sky Test — routes: 0/10 (10 more needed)');
    // The mode line shows the mode, its classes and the first locked card with exact needs.
    expect(one(currentPanel(), 'dealership-tab-summary').textContent).toBe(
      'Truck · Classes: Box, Van, Tipper, Tanker, Reefer · Next unlock: City Van — deliveries: 0/1 (1 more needed)',
    );

    // Available and locked cards are both listed; available cards come first.
    const cards = byClass(currentPanel(), 'dealership-card');
    expect(cards).toHaveLength(12);
    expect(cards[0].dataset.typeId).toBe('small_truck');
    expect(cards[0].classList.contains('available')).toBe(true);
    expect(cards[1].dataset.typeId).toBe('city_van');
    expect(cards[1].classList.contains('locked')).toBe(true);
    expect(panel.getView()!.transport).toBe('truck');
    expect(panel.getView()!.available.map((card) => card.typeId)).toEqual(['small_truck']);
    expect(panel.getView()!.firstLocked).toEqual({
      typeId: 'city_van',
      name: 'City Van',
      remainingNeeds: ['deliveries: 0/1 (1 more needed)'],
    });

    // An available card shows name, summary, stats, depot hint and an enabled Buy button.
    const small = cardEl(currentPanel(), 'small_truck');
    expect(one(small, 'dealership-card-name').textContent).toBe('Small Truck');
    expect(one(small, 'dealership-card-summary').textContent).toBe('Truck · Era 1 · Box');
    expect(byClass(small, 'dealership-stat').map((node) => node.textContent)).toEqual([
      'Capacity: 10',
      'Top speed: 2.2 tiles/s',
      'Hill: 2',
      'Purchase cost: $3,000',
      'Running cost: $2/day',
      'Reliability: 90%',
      'Cargo classes: general, bulk, chilled',
    ]);
    expect(one(small, 'dealership-depot-hint').textContent).toBe('Needs a road depot.');
    expect(byClass(small, 'dealership-unlock')).toHaveLength(0);
    const smallBuy = buttonEl(small, 'buy', { typeId: 'small_truck' });
    expect(smallBuy.textContent).toBe('Buy');
    expect(smallBuy.disabled).toBe(false);

    // A locked card shows the year, milestone progress, contract name and exact needs; buy is disabled.
    const fuel = cardEl(currentPanel(), 'fuel_tanker');
    expect(fuel.classList.contains('locked')).toBe(true);
    expect(one(fuel, 'dealership-unlock-title').textContent).toBe('Locked');
    expect(one(fuel, 'dealership-unlock-year').textContent).toBe('Year 2005 (5 years to go)');
    expect(one(fuel, 'dealership-unlock-year').dataset.met).toBe('false');
    expect(one(fuel, 'dealership-unlock-contract').textContent).toBe('Contract Fuel Run (not completed)');
    expect(one(fuel, 'dealership-unlock-contract').dataset.contractId).toBe('fuel_run');
    expect(one(fuel, 'dealership-unlock-contract').dataset.contractName).toBe('Fuel Run');
    expect(one(fuel, 'dealership-unlock-contract').dataset.completed).toBe('false');
    expect(byClass(fuel, 'dealership-milestone')).toHaveLength(0);
    expect(byClass(fuel, 'dealership-need').map((node) => node.textContent)).toEqual([
      'or complete contract fuel_run',
    ]);
    const fuelBuy = buttonEl(fuel, 'buy', { typeId: 'fuel_tanker' });
    expect(fuelBuy.textContent).toBe('Locked');
    expect(fuelBuy.disabled).toBe(true);

    const ice = cardEl(currentPanel(), 'ice_van');
    expect(one(ice, 'dealership-unlock-year').textContent).toBe('Year 2001 (1 year to go)');
    const milestones = byClass(ice, 'dealership-milestone');
    expect(milestones).toHaveLength(1);
    expect(milestones[0].textContent).toBe('deliveries: 0/10 (10 more needed)');
    expect(milestones[0].dataset.stat).toBe('deliveries');
    expect(milestones[0].dataset.current).toBe('0');
    expect(milestones[0].dataset.atLeast).toBe('10');
    expect(byClass(ice, 'dealership-unlock-contract')).toHaveLength(0);
    expect(byClass(ice, 'dealership-need').map((node) => node.textContent)).toEqual([
      'Reach year 2001 (1 year to go)',
      'deliveries: 0/10 (10 more needed)',
    ]);

    // Clicking a locked card's disabled button calls nothing.
    fuelBuy.click();
    expect(buys).toEqual([]);

    // Clicking Buy calls the action callback with the vehicle type and transport.
    buttonEl(currentPanel(), 'buy', { typeId: 'small_truck' }).click();
    expect(buys).toEqual([{ transport: 'truck', typeId: 'small_truck' }]);
    expect(byClass(currentPanel(), 'dealership-message')).toHaveLength(0);
    expect(panel.getMessage()).toBeNull();

    // A failed action shows its error in the panel; the next success clears it.
    outcome = { ok: false, error: 'No road depot is available.' };
    buttonEl(currentPanel(), 'buy', { typeId: 'small_truck' }).click();
    expect(buys).toHaveLength(2);
    expect(one(currentPanel(), 'dealership-message').textContent).toBe('No road depot is available.');
    expect(one(currentPanel(), 'dealership-message').classList.contains('error')).toBe(true);
    expect(panel.getMessage()).toEqual({ kind: 'error', text: 'No road depot is available.' });

    outcome = { ok: false };
    buttonEl(currentPanel(), 'buy', { typeId: 'small_truck' }).click();
    expect(one(currentPanel(), 'dealership-message').textContent).toBe('Purchase failed.');

    outcome = { ok: true };
    buttonEl(currentPanel(), 'buy', { typeId: 'small_truck' }).click();
    expect(buys).toHaveLength(4);
    expect(byClass(currentPanel(), 'dealership-message')).toHaveLength(0);
    expect(panel.getMessage()).toBeNull();

    // Direct buy calls check the tab, the type and the unlock state without calling the action.
    panel.buy('city_van');
    expect(panel.getMessage()).toEqual({ kind: 'error', text: 'Vehicle type city_van is locked.' });
    panel.buy('open_wagon');
    expect(panel.getMessage()).toEqual({
      kind: 'error',
      text: 'Vehicle type open_wagon is not on the Truck tab.',
    });
    panel.buy('nope');
    expect(panel.getMessage()).toEqual({ kind: 'error', text: 'Unknown vehicle type: nope.' });
    panel.buy();
    expect(panel.getMessage()).toEqual({ kind: 'error', text: 'Unknown vehicle type: .' });
    panel.setTab('spaceship' as TransportKind);
    expect(panel.getMessage()).toEqual({ kind: 'error', text: 'Unknown dealership tab: spaceship.' });
    expect(panel.getTab()).toBe('truck');
    expect(buys).toHaveLength(4);

    // Switching to the Train tab re-renders the cards and the consist builder hint.
    buttonEl(currentPanel(), 'tab', { transport: 'train' }).click();
    expect(panel.getTab()).toBe('train');
    expect(tabs).toEqual(['train']);
    expect(
      byClass(currentPanel(), 'dealership-tab')
        .filter((node) => node.classList.contains('active'))
        .map((node) => node.dataset.transport),
    ).toEqual(['train']);
    expect(byClass(currentPanel(), 'dealership-card')).toHaveLength(22);
    expect(one(currentPanel(), 'dealership-tab-summary').textContent).toBe(
      'Train · Classes: Shunter, Freight, Heavy, Express, Wagon · Next unlock: Yard Shunter — vehicles owned: 0/4 (4 more needed)',
    );
    expect(one(currentPanel(), 'dealership-consist-hint').textContent).toBe(
      'Choose an available locomotive to build a train.',
    );
    expect(byClass(currentPanel(), 'dealership-buy-consist')).toHaveLength(0);
    const lockedLoco = cardEl(currentPanel(), 'yard_shunter');
    expect(lockedLoco.classList.contains('locked')).toBe(true);
    expect(one(lockedLoco, 'dealership-unlock-year').textContent).toBe('Year 2000 (met: year 2000)');
    expect(byClass(lockedLoco, 'dealership-need').map((node) => node.textContent)).toEqual([
      'vehicles owned: 0/4 (4 more needed)',
    ]);
    expect(buttonEl(lockedLoco, 'buy', { typeId: 'yard_shunter' }).disabled).toBe(true);

    // The panel never changed the unlock state.
    expect(JSON.stringify(unlock)).toBe(unlockBefore);
    panel.unmount();
    expect(root.children).toHaveLength(0);
  });

  test('consist builder selects a loco, edits wagons, buys the train and shows action errors', () => {
    const buys: DealershipBuyRequest[] = [];
    const tabs: TransportKind[] = [];
    const consists: ConsistBuilderState[] = [];
    let outcome: DealershipBuyOutcome | undefined;
    const panel = new DealershipCardsPanel({
      onBuy: (request) => {
        buys.push(request);
        return outcome;
      },
      onTabChange: (transport) => {
        tabs.push(transport);
      },
      onConsistChange: (builder) => {
        consists.push(builder);
      },
    });
    const root = fakeEl();
    const currentPanel = (): FakeElement => {
      expect(root.children.length).toBe(1);
      return root.children[0];
    };

    panel.mount(root);
    const fresh = createUnlockState();
    const freshBefore = JSON.stringify(fresh);
    panel.update({ unlockState: fresh, year: 2000, registry: REGISTRY });
    panel.setTab('train');
    expect(tabs).toEqual(['train']);

    // Fresh game: every locomotive is locked, all six wagons are available.
    const freshCards = byClass(currentPanel(), 'dealership-card');
    expect(freshCards).toHaveLength(22);
    expect(freshCards.filter((node) => node.classList.contains('available'))).toHaveLength(6);
    expect(one(currentPanel(), 'dealership-tab-summary').textContent).toBe(
      'Train · Classes: Shunter, Freight, Heavy, Express, Wagon · Next unlock: Yard Shunter — vehicles owned: 0/4 (4 more needed)',
    );
    expect(cardEl(currentPanel(), 'yard_shunter').classList.contains('locked')).toBe(true);
    expect(buttonEl(currentPanel(), 'buy', { typeId: 'yard_shunter' }).textContent).toBe('Locked');
    // No locomotive is available, so no card offers Use as locomotive yet.
    expect(byClass(currentPanel(), 'dealership-select-loco')).toHaveLength(0);

    // Locked or wrong-role picks are refused before they reach the builder.
    panel.selectLoco('yard_shunter');
    expect(panel.getMessage()).toEqual({ kind: 'error', text: 'Vehicle type yard_shunter is locked.' });
    panel.selectLoco('nope');
    expect(panel.getMessage()).toEqual({ kind: 'error', text: 'Unknown vehicle type: nope.' });
    panel.selectLoco('small_truck');
    expect(panel.getMessage()).toEqual({ kind: 'error', text: 'Type small_truck is not a locomotive.' });
    panel.buy();
    expect(panel.getMessage()).toEqual({
      kind: 'error',
      text: 'Choose a locomotive before buying a train.',
    });
    expect(panel.getConsist()).toEqual({ locoTypeId: null, wagonTypeIds: [] });
    expect(consists).toEqual([]);
    expect(buys).toEqual([]);
    expect(JSON.stringify(fresh)).toBe(freshBefore);

    // With 4 vehicles owned the Yard Shunter opens; the train tab becomes a consist builder.
    const progressed = advanceMilestone(createUnlockState(), 'vehiclesOwned', 4);
    const progressedBefore = JSON.stringify(progressed);
    panel.update({ unlockState: progressed, year: 2000, registry: REGISTRY });
    expect(panel.getMessage()).toBeNull();
    expect(one(currentPanel(), 'dealership-tab-summary').textContent).toBe(
      'Train · Classes: Shunter, Freight, Heavy, Express, Wagon · Next unlock: Freight Hauler — deliveries: 0/30 (30 more needed)',
    );
    const progressedCards = byClass(currentPanel(), 'dealership-card');
    expect(progressedCards.filter((node) => node.classList.contains('available'))).toHaveLength(7);
    expect(cardEl(currentPanel(), 'yard_shunter').classList.contains('available')).toBe(true);
    expect(one(currentPanel(), 'dealership-consist-hint').textContent).toBe(
      'Choose an available locomotive to build a train.',
    );

    // Pick the locomotive from its card.
    buttonEl(currentPanel(), 'select-loco', { typeId: 'yard_shunter' }).click();
    expect(panel.getConsist()).toEqual({ locoTypeId: 'yard_shunter', wagonTypeIds: [] });
    expect(consists).toEqual([{ locoTypeId: 'yard_shunter', wagonTypeIds: [] }]);
    expect(one(currentPanel(), 'dealership-consist-summary').textContent).toBe(
      'Yard Shunter + 0 of 3 wagons',
    );
    expect(byClass(currentPanel(), 'dealership-consist-empty')[0].textContent).toBe('No wagons yet.');
    expect(one(currentPanel(), 'dealership-buy-consist').textContent).toBe('Buy train ($8,000)');
    expect(one(currentPanel(), 'dealership-clear-wagons').disabled).toBe(true);
    expect(one(cardEl(currentPanel(), 'yard_shunter'), 'dealership-select-loco').textContent).toBe(
      'Selected locomotive',
    );
    expect(one(cardEl(currentPanel(), 'yard_shunter'), 'dealership-select-loco').classList.contains('active')).toBe(
      true,
    );
    expect(one(currentPanel(), 'dealership-consist-stats').children.map((node) => node.textContent)).toEqual([
      'Capacity: 0',
      'Top speed: 2.8 tiles/s',
      'Hill (loaded): 2',
      'Hill (empty): 2',
      'Running cost: $4/day',
      'Purchase price: $8,000',
    ]);

    // Add one wagon: capacity, price and running cost update live.
    buttonEl(currentPanel(), 'add-wagon', { typeId: 'open_wagon' }).click();
    expect(panel.getConsist()).toEqual({ locoTypeId: 'yard_shunter', wagonTypeIds: ['open_wagon'] });
    expect(consists).toHaveLength(2);
    expect(one(currentPanel(), 'dealership-consist-summary').textContent).toBe(
      'Yard Shunter + 1 of 3 wagons',
    );
    expect(one(currentPanel(), 'dealership-buy-consist').textContent).toBe('Buy train ($10,200)');
    expect(one(currentPanel(), 'dealership-clear-wagons').disabled).toBe(false);
    expect(byClass(currentPanel(), 'dealership-consist-wagon-name').map((node) => node.textContent)).toEqual([
      'Open Wagon (40, bulk)',
    ]);
    expect(one(currentPanel(), 'dealership-consist-stats').children.map((node) => node.textContent)).toEqual([
      'Capacity: 40',
      'Top speed: 2.8 tiles/s',
      'Hill (loaded): 2',
      'Hill (empty): 2',
      'Running cost: $5.5/day',
      'Purchase price: $10,200',
    ]);

    // Three wagons hit the locomotive maxWagons limit; loaded hill drops one step.
    buttonEl(currentPanel(), 'add-wagon', { typeId: 'van_wagon' }).click();
    buttonEl(currentPanel(), 'add-wagon', { typeId: 'tank_wagon' }).click();
    expect(panel.getConsist()).toEqual({
      locoTypeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'van_wagon', 'tank_wagon'],
    });
    expect(one(currentPanel(), 'dealership-consist-summary').textContent).toBe(
      'Yard Shunter + 3 of 3 wagons',
    );
    expect(byClass(currentPanel(), 'dealership-consist-wagon-name').map((node) => node.textContent)).toEqual([
      'Open Wagon (40, bulk)',
      'Box Wagon (34, general, heavy)',
      'Tank Wagon (36, liquid)',
    ]);
    expect(one(currentPanel(), 'dealership-consist-stats').children.map((node) => node.textContent)).toEqual([
      'Capacity: 110',
      'Top speed: 2.8 tiles/s',
      'Hill (loaded): 1',
      'Hill (empty): 2',
      'Running cost: $8.1/day',
      'Purchase price: $15,200',
    ]);
    panel.addWagon('reefer_wagon');
    expect(panel.getMessage()).toEqual({
      kind: 'error',
      text: 'Locomotive yard_shunter can pull at most 3 wagons.',
    });
    expect(one(currentPanel(), 'dealership-message').textContent).toBe(
      'Locomotive yard_shunter can pull at most 3 wagons.',
    );
    expect(panel.getConsist().wagonTypeIds).toEqual(['open_wagon', 'van_wagon', 'tank_wagon']);

    // Remove the middle wagon from its row button; out of range removal shows an error.
    buttonEl(currentPanel(), 'remove-wagon', { index: '1' }).click();
    expect(panel.getConsist()).toEqual({
      locoTypeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'tank_wagon'],
    });
    expect(panel.getMessage()).toBeNull();
    expect(one(currentPanel(), 'dealership-consist-summary').textContent).toBe(
      'Yard Shunter + 2 of 3 wagons',
    );
    expect(one(currentPanel(), 'dealership-buy-consist').textContent).toBe('Buy train ($12,800)');
    expect(byClass(currentPanel(), 'dealership-consist-wagon-name').map((node) => node.textContent)).toEqual([
      'Open Wagon (40, bulk)',
      'Tank Wagon (36, liquid)',
    ]);
    panel.removeWagon(9);
    expect(panel.getMessage()).toEqual({ kind: 'error', text: 'Wagon index 9 is out of range.' });
    expect(panel.getConsist().wagonTypeIds).toEqual(['open_wagon', 'tank_wagon']);

    // Clear wagons, then build a two-wagon train and buy it through the action callback.
    buttonEl(currentPanel(), 'clear-wagons').click();
    expect(panel.getConsist()).toEqual({ locoTypeId: 'yard_shunter', wagonTypeIds: [] });
    expect(one(currentPanel(), 'dealership-consist-empty').textContent).toBe('No wagons yet.');
    expect(one(currentPanel(), 'dealership-buy-consist').textContent).toBe('Buy train ($8,000)');
    buttonEl(currentPanel(), 'add-wagon', { typeId: 'open_wagon' }).click();
    buttonEl(currentPanel(), 'add-wagon', { typeId: 'van_wagon' }).click();
    expect(panel.getConsist().wagonTypeIds).toEqual(['open_wagon', 'van_wagon']);

    one(currentPanel(), 'dealership-buy-consist').click();
    expect(buys).toEqual([
      { transport: 'train', typeId: 'yard_shunter', wagonTypeIds: ['open_wagon', 'van_wagon'] },
    ]);
    expect(byClass(currentPanel(), 'dealership-message')).toHaveLength(0);

    // Updating with the same unlock state keeps the unlocked consist.
    panel.update({ unlockState: progressed, year: 2000, registry: REGISTRY });
    expect(panel.getConsist()).toEqual({
      locoTypeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'van_wagon'],
    });
    expect(one(currentPanel(), 'dealership-buy-consist').textContent).toBe('Buy train ($12,600)');

    // A buy error from the action shows in the panel and keeps the built consist.
    outcome = { ok: false, error: 'A rail depot is required.' };
    one(currentPanel(), 'dealership-buy-consist').click();
    expect(buys).toHaveLength(2);
    expect(one(currentPanel(), 'dealership-message').textContent).toBe('A rail depot is required.');
    expect(panel.getConsist().wagonTypeIds).toEqual(['open_wagon', 'van_wagon']);
    expect(JSON.stringify(progressed)).toBe(progressedBefore);

    // A new game drops the retained consist so a locked locomotive can never be bought.
    panel.update({ unlockState: createUnlockState(), year: 2000, registry: REGISTRY });
    expect(panel.getConsist()).toEqual({ locoTypeId: null, wagonTypeIds: [] });
    expect(panel.getMessage()).toBeNull();
    expect(one(currentPanel(), 'dealership-consist-hint').textContent).toBe(
      'Choose an available locomotive to build a train.',
    );
    expect(byClass(currentPanel(), 'dealership-buy-consist')).toHaveLength(0);
    expect(byClass(currentPanel(), 'dealership-card').filter((node) => node.classList.contains('available'))).toHaveLength(6);
    panel.buy();
    expect(panel.getMessage()).toEqual({
      kind: 'error',
      text: 'Choose a locomotive before buying a train.',
    });
    expect(buys).toHaveLength(2);

    panel.unmount();
    expect(root.children).toHaveLength(0);
  });

  test('consist builder keeps and validates picks against the live registry when the cards registry is filtered', () => {
    const buys: DealershipBuyRequest[] = [];
    const panel = new DealershipCardsPanel({
      onBuy: (request) => {
        buys.push(request);
      },
    });
    const root = fakeEl();
    panel.mount(root);
    const unlock = advanceMilestone(createUnlockState(), 'vehiclesOwned', 4);
    // The cards registry holds trucks only: every train type is hidden from the cards.
    const trucksOnly = createVehicleRegistry(STAGE1_VEHICLE_TYPES);
    panel.setConsistRegistry(REGISTRY);
    panel.update({ unlockState: unlock, year: 2000, registry: trucksOnly });
    panel.setTab('train');
    expect(byClass(root, 'dealership-card')).toHaveLength(0);
    expect(one(root, 'dealership-empty').textContent).toBe('No train types yet.');
    expect(one(root, 'dealership-consist-hint').textContent).toBe(
      'Choose an available locomotive to build a train.',
    );

    // Programmatic picks validate against the live registry, not the narrowed cards registry.
    panel.selectLoco('yard_shunter');
    panel.addWagon('open_wagon');
    panel.addWagon('van_wagon');
    expect(panel.getMessage()).toBeNull();
    expect(panel.getConsist()).toEqual({
      locoTypeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'van_wagon'],
    });
    // Cards stay filtered, while the consist builder shows the live picks and stats.
    const view = panel.getView()!;
    expect(view.transport).toBe('train');
    expect(view.cards).toHaveLength(0);
    expect(view.tabs[1]).toMatchObject({ transport: 'train', totalCount: 0, availableCount: 0 });
    expect(view.consistBuilder).toEqual({
      locoTypeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'van_wagon'],
    });
    expect(view.consist?.locoName).toBe('Yard Shunter');
    expect(view.consist?.wagonTypeIds).toEqual(['open_wagon', 'van_wagon']);
    expect(view.consist?.purchaseCost).toBe(12_600);
    expect(one(root, 'dealership-consist-summary').textContent).toBe(
      'Yard Shunter + 2 of 3 wagons',
    );
    expect(one(root, 'dealership-buy-consist').textContent).toBe('Buy train ($12,600)');

    // An update with the narrowed registry keeps every pick (sanitize uses the live registry).
    panel.update({ unlockState: unlock, year: 2000, registry: trucksOnly });
    expect(panel.getConsist()).toEqual({
      locoTypeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'van_wagon'],
    });
    expect(one(root, 'dealership-consist-summary').textContent).toBe(
      'Yard Shunter + 2 of 3 wagons',
    );

    // Buying the consist uses the live registry too.
    one(root, 'dealership-buy-consist').click();
    expect(buys).toEqual([
      { transport: 'train', typeId: 'yard_shunter', wagonTypeIds: ['open_wagon', 'van_wagon'] },
    ]);
    expect(byClass(root, 'dealership-message')).toHaveLength(0);

    // Locked picks still drop against the live unlock state.
    panel.update({ unlockState: createUnlockState(), year: 2000, registry: trucksOnly });
    expect(panel.getConsist()).toEqual({ locoTypeId: null, wagonTypeIds: [] });
    expect(one(root, 'dealership-consist-hint').textContent).toBe(
      'Choose an available locomotive to build a train.',
    );

    // Without the live registry the cards registry is the consist registry again.
    panel.setConsistRegistry(null);
    panel.update({ unlockState: unlock, year: 2000, registry: trucksOnly });
    panel.selectLoco('yard_shunter');
    expect(panel.getMessage()).toEqual({ kind: 'error', text: 'Unknown vehicle type: yard_shunter.' });
    expect(panel.getConsist()).toEqual({ locoTypeId: null, wagonTypeIds: [] });
    panel.unmount();
    expect(root.children).toHaveLength(0);
  });

  test('mounting again on the same root after an external clear renders the cards and consist again', () => {
    const buys: DealershipBuyRequest[] = [];
    const panel = new DealershipCardsPanel({
      onBuy: (request) => {
        buys.push(request);
      },
    });
    const root = fakeEl();
    const unlock = advanceMilestone(createUnlockState(), 'vehiclesOwned', 4);
    panel.mount(root);
    panel.update({ unlockState: unlock, year: 2000, registry: REGISTRY });
    panel.setTab('train');
    panel.selectLoco('yard_shunter');
    panel.addWagon('open_wagon');
    expect(one(root, 'dealership-consist-summary').textContent).toBe('Yard Shunter + 1 of 3 wagons');

    // The HUD shell clears its shared body between panels; mounting again must re-attach the panel.
    root.replaceChildren();
    expect(root.children).toHaveLength(0);
    panel.mount(root);
    expect(root.children).toHaveLength(1);
    expect(root.children[0].classList.contains('dealership-panel')).toBe(true);
    expect(cardEl(root, 'yard_shunter').classList.contains('available')).toBe(true);
    expect(one(root, 'dealership-consist-summary').textContent).toBe('Yard Shunter + 1 of 3 wagons');
    expect(panel.getConsist()).toEqual({ locoTypeId: 'yard_shunter', wagonTypeIds: ['open_wagon'] });
    one(root, 'dealership-buy-consist').click();
    expect(buys).toEqual([
      { transport: 'train', typeId: 'yard_shunter', wagonTypeIds: ['open_wagon'] },
    ]);

    // An update after an external clear also re-attaches the panel.
    root.replaceChildren();
    panel.update({ unlockState: unlock, year: 2000, registry: REGISTRY });
    expect(root.children).toHaveLength(1);
    expect(root.children[0].classList.contains('dealership-panel')).toBe(true);
    expect(cardEl(root, 'yard_shunter').classList.contains('available')).toBe(true);
    expect(one(root, 'dealership-consist-summary').textContent).toBe('Yard Shunter + 1 of 3 wagons');
    panel.unmount();
    expect(root.children).toHaveLength(0);
  });

  test('a panel without a buy callback or with a throwing callback reports the outcome safely', () => {
    const root = fakeEl();
    const bare = new DealershipCardsPanel();
    bare.mount(root);
    const unlock = createUnlockState();
    const unlockBefore = JSON.stringify(unlock);
    bare.update({ unlockState: unlock, year: 2000, registry: REGISTRY });
    buttonEl(root.children[0], 'buy', { typeId: 'small_truck' }).click();
    expect(one(root.children[0], 'dealership-message').textContent).toBe('No buy action is connected.');
    expect(JSON.stringify(unlock)).toBe(unlockBefore);
    bare.unmount();

    const throwRoot = fakeEl();
    const thrower = new DealershipCardsPanel({
      onBuy: () => {
        throw new Error('boom');
      },
    });
    thrower.mount(throwRoot);
    thrower.update({ unlockState: unlock, year: 2000, registry: REGISTRY });
    buttonEl(throwRoot.children[0], 'buy', { typeId: 'small_truck' }).click();
    expect(one(throwRoot.children[0], 'dealership-message').textContent).toBe('boom');
    thrower.unmount();
    expect(throwRoot.children).toHaveLength(0);

    // Mounting twice keeps one click listener; mounting a new root clears the old root.
    const buys: DealershipBuyRequest[] = [];
    const panel = new DealershipCardsPanel({
      onBuy: (request) => {
        buys.push(request);
      },
    });
    const rootA = fakeEl();
    panel.mount(rootA);
    panel.update({ unlockState: unlock, year: 2000, registry: REGISTRY });
    panel.mount(rootA);
    expect(rootA.children).toHaveLength(1);
    buttonEl(rootA.children[0], 'buy', { typeId: 'small_truck' }).click();
    expect(buys).toHaveLength(1);
    const rootB = fakeEl();
    panel.mount(rootB);
    expect(rootA.children).toHaveLength(0);
    expect(rootB.children).toHaveLength(1);
    buttonEl(rootB.children[0], 'buy', { typeId: 'small_truck' }).click();
    expect(buys).toHaveLength(2);
    panel.unmount();
    expect(rootB.children).toHaveLength(0);
  });
});
