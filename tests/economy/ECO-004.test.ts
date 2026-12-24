import { describe, expect, test } from 'bun:test';
import { COSTS } from '../../src/data/costs';
import { SETTINGS } from '../../src/data/settings';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { RAIL_VEHICLE_TYPES } from '../../src/data/vehicles/railRoster';
import type { BoatVehicleType, PlaneVehicleType } from '../../src/data/vehicles/types';
import { validateGameState } from '../../src/save';
import { FLEET_VEHICLE_REGISTRY, buyVehicle, type SellVehicleRequest } from '../../src/sim/fleet/actions';
import { findTruckMirror, validateFleetState } from '../../src/sim/fleet/state';
import type { Depot, VehicleState } from '../../src/sim/fleet/types';
import { ledgerTotals, recordLedgerEntry, reconcileCash, validateLedger } from '../../src/sim/economy/ledger';
import {
  RESALE_RULES,
  getUnitResaleBreakdown,
  getUnitResaleValue,
  getUnitWear,
  getVehicleResaleValue,
  quoteVehicleResale,
  sellVehicleWithResale,
  type ResaleUnitInput,
} from '../../src/sim/economy/resale';
import { Simulation } from '../../src/sim/simulation';
import { createVehicleRegistry, type VehicleRegistry } from '../../src/sim/unlocks/registry';
import type { GameState, LedgerEntry } from '../../src/sim/types';

const SEED = 31337;

const STARTER_UNLOCK = { starter: true, year: null, milestones: [], contract: null } as const;

const SKY_HOPPER: PlaneVehicleType = {
  id: 'sky_hopper',
  name: 'Sky Hopper',
  description: 'Test feeder plane.',
  transport: 'plane',
  vehicleClass: 'feeder',
  era: 1,
  introYear: 2000,
  purchaseCost: 8_000,
  runningCostPerDay: 4,
  reliability: 0.88,
  unlock: { ...STARTER_UNLOCK },
  capacity: 12,
  speedTilesPerSec: 4,
  range: 24,
  minAirport: 'airstrip',
  cargoClasses: ['general', 'mail'],
  primaryColor: 0x2f9e8f,
  secondaryColor: 0xf3f0e4,
};

const RIVER_BARGE: BoatVehicleType = {
  id: 'river_barge',
  name: 'River Barge',
  description: 'Test river barge.',
  transport: 'boat',
  vehicleClass: 'barge',
  era: 1,
  introYear: 2000,
  purchaseCost: 7_000,
  runningCostPerDay: 3.5,
  reliability: 0.86,
  unlock: { ...STARTER_UNLOCK },
  capacity: 40,
  speedTilesPerSec: 1.8,
  draft: 1,
  cargoClasses: ['bulk', 'general'],
  primaryColor: 0x6a4c93,
  secondaryColor: 0xf0e6d2,
};

const TEST_REGISTRY: VehicleRegistry = createVehicleRegistry([
  ...STAGE1_VEHICLE_TYPES,
  ...RAIL_VEHICLE_TYPES,
  SKY_HOPPER,
  RIVER_BARGE,
]);

function unit(
  typeId: string,
  condition = 1,
  mileage = 0,
  ageTicks = 0,
): ResaleUnitInput {
  return { typeId, condition, mileage, ageTicks };
}

function makeFleetDepots(): { rail: Depot; boat: Depot; plane: Depot; road: Depot } {
  return {
    rail: {
      id: 9001,
      kind: 'rail_depot',
      tile: { x: 10, y: 10 },
      orientation: 1,
      tiles: [{ x: 10, y: 10 }],
    },
    boat: {
      id: 9002,
      kind: 'boatyard',
      tile: { x: 12, y: 10 },
      orientation: 2,
      tiles: [{ x: 12, y: 10 }],
    },
    plane: {
      id: 9003,
      kind: 'hangar',
      tile: { x: 14, y: 10 },
      orientation: 3,
      tiles: [{ x: 14, y: 10 }],
    },
    road: {
      id: 9004,
      kind: 'road_depot',
      tile: { x: 16, y: 10 },
      orientation: 0,
      tiles: [{ x: 16, y: 10 }],
    },
  };
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findFreeTile(sim: Simulation): { x: number; y: number } {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (isFreeLand(sim, x, y)) return { x, y };
    }
  }
  throw new Error('No free tile found');
}

// Builds a north-facing road depot with a road on its entry tile (200 + 800 = 1000 spent).
function buildRoadDepot(sim: Simulation): { depotId: number; depotTile: { x: number; y: number } } {
  for (let y = 1; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      expect(sim.buildRoad(x, y - 1).ok).toBe(true);
      expect(sim.buildDepot(x, y, 0).ok).toBe(true);
      const depot = sim.depotAt(x, y);
      if (!depot) throw new Error('Depot missing after build');
      return { depotId: depot.id, depotTile: { x, y } };
    }
  }
  throw new Error('No road depot spot found');
}

describe('ECO-004 vehicle resale value and sale ledger entries', () => {
  test('new vehicles keep their purchase price in resale for every known type', () => {
    expect(RESALE_RULES.ageDepreciationTicks).toBe(SETTINGS.ticksPerDay * 365 * 10);
    expect(RESALE_RULES.mileageDepreciationTiles).toBe(10_000);
    expect(RESALE_RULES.maxWear).toBe(0.75);
    expect(RESALE_RULES.minValueFactor).toBe(0.25);
    expect(RESALE_RULES.minValueFactor).toBeCloseTo(1 - RESALE_RULES.maxWear, 10);

    const small = FLEET_VEHICLE_REGISTRY.byId.get('small_truck');
    expect(small).toBeDefined();
    if (!small) return;
    expect(small.purchaseCost).toBe(3_000);

    const fresh = unit('small_truck');
    expect(getUnitWear(fresh)).toEqual({
      ageWear: 0,
      mileageWear: 0,
      conditionWear: 0,
      totalWear: 0,
    });
    expect(getUnitResaleBreakdown(fresh, small)).toEqual({
      typeId: 'small_truck',
      purchasePrice: 3_000,
      ageTicks: 0,
      mileage: 0,
      condition: 1,
      ageWear: 0,
      mileageWear: 0,
      conditionWear: 0,
      totalWear: 0,
      resaleValue: 3_000,
    });
    expect(getUnitResaleValue(fresh, small)).toBe(3_000);
    expect(getVehicleResaleValue({ units: [fresh] })).toBe(3_000);
    expect(quoteVehicleResale({ units: [fresh] })).toEqual({
      ok: true,
      resale: 3_000,
      breakdown: {
        units: [
          {
            typeId: 'small_truck',
            purchasePrice: 3_000,
            ageTicks: 0,
            mileage: 0,
            condition: 1,
            ageWear: 0,
            mileageWear: 0,
            conditionWear: 0,
            totalWear: 0,
            resaleValue: 3_000,
          },
        ],
        purchaseTotal: 3_000,
        resaleValue: 3_000,
      },
    });

    // Every truck and rail type: fresh is the purchase price, fully worn is the 25% floor.
    expect(FLEET_VEHICLE_REGISTRY.types.length).toBeGreaterThanOrEqual(34);
    for (const type of FLEET_VEHICLE_REGISTRY.types) {
      expect(getUnitResaleValue(unit(type.id), type)).toBe(type.purchaseCost);
      const worn = getUnitResaleValue(unit(type.id, 0, 1_000_000, 10_000_000), type);
      expect(worn).toBe(Math.round(type.purchaseCost * RESALE_RULES.minValueFactor));
      expect(worn).toBeLessThanOrEqual(type.purchaseCost);
    }
  });

  test('resale depends on age, mileage and condition', () => {
    const small = FLEET_VEHICLE_REGISTRY.byId.get('small_truck')!;
    const horizon = RESALE_RULES.ageDepreciationTicks;
    expect(horizon).toBe(73_000);

    // Age alone: 5 years is half wear, which is 1/6 total wear (0.125).
    expect(getUnitWear(unit('small_truck', 1, 0, horizon / 2))).toEqual({
      ageWear: 0.5,
      mileageWear: 0,
      conditionWear: 0,
      totalWear: 0.125,
    });
    expect(getUnitResaleValue(unit('small_truck', 1, 0, horizon / 2), small)).toBe(2_625);
    expect(getUnitResaleValue(unit('small_truck', 1, 0, horizon), small)).toBe(2_250);
    expect(getUnitWear(unit('small_truck', 1, 0, horizon)).ageWear).toBe(1);
    expect(getUnitWear(unit('small_truck', 1, 0, horizon * 5)).ageWear).toBe(1);

    // Mileage alone.
    expect(getUnitWear(unit('small_truck', 1, 5_000, 0))).toEqual({
      ageWear: 0,
      mileageWear: 0.5,
      conditionWear: 0,
      totalWear: 0.125,
    });
    expect(getUnitResaleValue(unit('small_truck', 1, 5_000, 0), small)).toBe(2_625);
    expect(getUnitResaleValue(unit('small_truck', 1, 10_000, 0), small)).toBe(2_250);
    expect(getUnitWear(unit('small_truck', 1, 25_000, 0)).mileageWear).toBe(1);

    // Condition alone.
    expect(getUnitWear(unit('small_truck', 0.5))).toEqual({
      ageWear: 0,
      mileageWear: 0,
      conditionWear: 0.5,
      totalWear: 0.125,
    });
    expect(getUnitResaleValue(unit('small_truck', 0.5), small)).toBe(2_625);
    expect(getUnitResaleValue(unit('small_truck', 0), small)).toBe(2_250);

    // All three together: wear 0.75 * 1.5 / 3 = 0.375, so 62.5% of 3000 = 1875.
    const combined = unit('small_truck', 0.5, 5_000, horizon / 2);
    expect(getUnitWear(combined)).toEqual({
      ageWear: 0.5,
      mileageWear: 0.5,
      conditionWear: 0.5,
      totalWear: 0.375,
    });
    expect(getUnitResaleBreakdown(combined, small)).toEqual({
      typeId: 'small_truck',
      purchasePrice: 3_000,
      ageTicks: 36_500,
      mileage: 5_000,
      condition: 0.5,
      ageWear: 0.5,
      mileageWear: 0.5,
      conditionWear: 0.5,
      totalWear: 0.375,
      resaleValue: 1_875,
    });
    expect(getUnitResaleValue(combined, small)).toBe(1_875);

    // More wear always means a lower value.
    const steps: ResaleUnitInput[] = [
      unit('small_truck', 1, 0, 0),
      unit('small_truck', 1, 1_000, 0),
      unit('small_truck', 0.8, 3_000, 10_000),
      unit('small_truck', 0.4, 7_000, 40_000),
      unit('small_truck', 0, 15_000, 100_000),
    ];
    const values = steps.map((u) => getUnitResaleValue(u, small));
    expect(values[0]).toBe(3_000);
    expect(values[values.length - 1]).toBe(750);
    for (let i = 1; i < values.length; i++) {
      expect(values[i]).toBeLessThan(values[i - 1]);
    }

    // Whole-dollar rounding: condition 0.75 gives wear 0.0625 and 2812.5, which rounds to 2813.
    expect(getUnitWear(unit('small_truck', 0.75)).totalWear).toBe(0.0625);
    expect(getUnitResaleValue(unit('small_truck', 0.75), small)).toBe(2_813);

    // Out-of-range inputs are clamped.
    expect(getUnitWear(unit('small_truck', 2, -50, -5))).toEqual({
      ageWear: 0,
      mileageWear: 0,
      conditionWear: 0,
      totalWear: 0,
    });
    expect(getUnitResaleValue(unit('small_truck', 2, -50, -5), small)).toBe(3_000);
    expect(getUnitWear(unit('small_truck', -3, 999_999, 9_999_999))).toEqual({
      ageWear: 1,
      mileageWear: 1,
      conditionWear: 1,
      totalWear: 0.75,
    });

    // Non-finite values: bad age or mileage counts as no wear; bad condition counts as worn out.
    expect(
      getUnitWear(unit('small_truck', Number.NaN, Number.NaN, Number.NaN)),
    ).toEqual({
      ageWear: 0,
      mileageWear: 0,
      conditionWear: 1,
      totalWear: 0.25,
    });
    const weird = getUnitResaleBreakdown(
      unit('small_truck', Number.NaN, Number.POSITIVE_INFINITY, Number.NaN),
      small,
    );
    expect(weird.ageTicks).toBe(0);
    expect(weird.mileage).toBe(0);
    expect(weird.condition).toBe(0);
    expect(weird.totalWear).toBe(0.25);
    expect(weird.resaleValue).toBe(2_250);
  });

  test('heavily worn vehicles keep the 25% floor and never go negative', () => {
    const small = FLEET_VEHICLE_REGISTRY.byId.get('small_truck')!;
    const tired = unit(
      'small_truck',
      0,
      40_000,
      RESALE_RULES.ageDepreciationTicks * 4,
    );
    expect(getUnitWear(tired).totalWear).toBe(0.75);
    expect(getUnitResaleValue(tired, small)).toBe(750);
    expect(getUnitResaleValue(unit('small_truck', 0, 1e9, 1e12), small)).toBe(750);

    for (const type of FLEET_VEHICLE_REGISTRY.types) {
      const worn = getUnitResaleValue(unit(type.id, 0, 1e9, 1e12), type);
      expect(worn).toBe(Math.round(type.purchaseCost * RESALE_RULES.minValueFactor));
      expect(worn).toBeGreaterThanOrEqual(0);
      expect(worn).toBeLessThanOrEqual(type.purchaseCost);
    }

    // A type with no price is worth zero.
    expect(getUnitResaleValue(tired, { ...small, purchaseCost: 0 })).toBe(0);
    expect(getUnitResaleValue(tired, { ...small, purchaseCost: Number.NaN })).toBe(0);
  });

  test('trains are valued per unit: locomotive plus every wagon', () => {
    const loco = FLEET_VEHICLE_REGISTRY.byId.get('yard_shunter')!;
    const open = FLEET_VEHICLE_REGISTRY.byId.get('open_wagon')!;
    const van = FLEET_VEHICLE_REGISTRY.byId.get('van_wagon')!;
    expect([loco.purchaseCost, open.purchaseCost, van.purchaseCost]).toEqual([8_000, 2_200, 2_400]);

    const freshTrain = {
      units: [unit('yard_shunter'), unit('open_wagon'), unit('van_wagon')],
    };
    const freshQuote = quoteVehicleResale(freshTrain);
    expect(freshQuote.ok).toBe(true);
    if (!freshQuote.ok) return;
    expect(freshQuote.resale).toBe(12_600);
    expect(freshQuote.breakdown.purchaseTotal).toBe(12_600);
    expect(freshQuote.breakdown.resaleValue).toBe(12_600);
    expect(freshQuote.breakdown.units.map((u) => u.typeId)).toEqual([
      'yard_shunter',
      'open_wagon',
      'van_wagon',
    ]);
    expect(freshQuote.breakdown.units.map((u) => u.resaleValue)).toEqual([8_000, 2_200, 2_400]);
    expect(getVehicleResaleValue(freshTrain)).toBe(12_600);

    // Mixed wear: worn loco, aged and driven open wagon, low-condition van wagon.
    const mixedTrain = {
      units: [
        unit('yard_shunter', 0.5),
        unit('open_wagon', 1, 1_000, 7_300),
        unit('van_wagon', 0.2),
      ],
    };
    const mixed = quoteVehicleResale(mixedTrain);
    expect(mixed.ok).toBe(true);
    if (!mixed.ok) return;
    expect(mixed.resale).toBe(11_010);
    expect(mixed.breakdown.purchaseTotal).toBe(12_600);
    expect(mixed.breakdown.units).toEqual([
      {
        typeId: 'yard_shunter',
        purchasePrice: 8_000,
        ageTicks: 0,
        mileage: 0,
        condition: 0.5,
        ageWear: 0,
        mileageWear: 0,
        conditionWear: 0.5,
        totalWear: 0.125,
        resaleValue: 7_000,
      },
      {
        typeId: 'open_wagon',
        purchasePrice: 2_200,
        ageTicks: 7_300,
        mileage: 1_000,
        condition: 1,
        ageWear: 0.1,
        mileageWear: 0.1,
        conditionWear: 0,
        totalWear: 0.05,
        resaleValue: 2_090,
      },
      {
        typeId: 'van_wagon',
        purchasePrice: 2_400,
        ageTicks: 0,
        mileage: 0,
        condition: 0.2,
        ageWear: 0,
        mileageWear: 0,
        conditionWear: 0.8,
        totalWear: 0.2,
        resaleValue: 1_920,
      },
    ]);
    expect(getVehicleResaleValue(mixedTrain)).toBe(11_010);

    // A worn unit only lowers its own share of the train value.
    const wornLoco = {
      units: [unit('yard_shunter', 0, 1e9, 1e12), unit('open_wagon'), unit('van_wagon')],
    };
    expect(getVehicleResaleValue(wornLoco)).toBe(2_000 + 2_200 + 2_400);
    const wornWagon = {
      units: [unit('yard_shunter'), unit('open_wagon', 0, 1e9, 1e12), unit('van_wagon')],
    };
    expect(getVehicleResaleValue(wornWagon)).toBe(8_000 + 550 + 2_400);
    expect(getUnitResaleValue(unit('yard_shunter', 0.5), loco)).toBe(7_000);
    expect(getUnitResaleValue(unit('open_wagon', 1, 1_000, 7_300), open)).toBe(2_090);
    expect(getUnitResaleValue(unit('van_wagon', 0.2), van)).toBe(1_920);

    // Planes and boats are single units valued from their own custom registry types.
    const plane = { units: [unit('sky_hopper', 0.5)] };
    const boat = { units: [unit('river_barge', 0.2)] };
    expect(getVehicleResaleValue(plane, TEST_REGISTRY)).toBe(7_000);
    expect(getVehicleResaleValue(boat, TEST_REGISTRY)).toBe(5_600);

    // A narrower registry falls back to the fleet registry for unit types it lacks.
    const truckOnly = createVehicleRegistry(STAGE1_VEHICLE_TYPES);
    expect(getVehicleResaleValue(mixedTrain, truckOnly)).toBe(11_010);

    // Unknown types and malformed input are errors, not a silent zero.
    const ghost = { units: [unit('ghost_hauler')] };
    expect(quoteVehicleResale(ghost)).toEqual({
      ok: false,
      error: 'Unknown vehicle type: ghost_hauler.',
    });
    expect(() => getVehicleResaleValue(ghost)).toThrow('Unknown vehicle type: ghost_hauler.');
    expect(quoteVehicleResale(null)).toEqual({
      ok: false,
      error: 'Vehicle needs a unit list to value resale.',
    });
    expect(quoteVehicleResale({ units: 'none' })).toEqual({
      ok: false,
      error: 'Vehicle needs a unit list to value resale.',
    });
    expect(quoteVehicleResale({ units: [null] })).toEqual({
      ok: false,
      error: 'Vehicle unit 0 needs a type ID.',
    });
    expect(quoteVehicleResale({ units: [{ condition: 1 }] })).toEqual({
      ok: false,
      error: 'Vehicle unit 0 needs a type ID.',
    });
    expect(quoteVehicleResale({ units: [{ typeId: '', condition: 1 }] })).toEqual({
      ok: false,
      error: 'Vehicle unit 0 needs a type ID.',
    });
    expect(quoteVehicleResale(freshTrain, { byId: null } as unknown as VehicleRegistry)).toEqual({
      ok: false,
      error: 'Resale registry is not valid.',
    });
    expect(quoteVehicleResale({ units: [] })).toEqual({
      ok: true,
      resale: 0,
      breakdown: { units: [], purchaseTotal: 0, resaleValue: 0 },
    });
    expect(getVehicleResaleValue({ units: [] })).toBe(0);
  });

  test('selling new, used and heavily worn trucks credits resale and records vehicle_sale ledger entries', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const opening = state.money;
    const depot = buildRoadDepot(sim);
    expect(state.money).toBe(opening - COSTS.roadPerTile - COSTS.depotBuild);
    recordLedgerEntry(state, {
      category: 'road_build',
      amount: -COSTS.roadPerTile,
      note: 'Built road tile',
    });
    recordLedgerEntry(state, {
      category: 'depot_build',
      amount: -COSTS.depotBuild,
      refId: depot.depotId,
    });

    const buyTruck = (): VehicleState => {
      const beforeMoney = state.money;
      const result = buyVehicle(state, {
        transport: 'truck',
        typeId: 'small_truck',
        depotId: depot.depotId,
      });
      expect(result.ok).toBe(true);
      const vehicle = result.vehicle!;
      const delta = state.money - beforeMoney;
      expect(delta).toBe(-3_000);
      recordLedgerEntry(state, {
        category: 'vehicle_purchase',
        amount: delta,
        refId: vehicle.id,
        note: `Bought ${vehicle.name}`,
      });
      return vehicle;
    };

    const newTruck = buyTruck();
    const usedTruck = buyTruck();
    const wornTruck = buyTruck();
    expect([newTruck.name, usedTruck.name, wornTruck.name]).toEqual([
      'Small Truck 1',
      'Small Truck 2',
      'Small Truck 3',
    ]);
    expect(state.vehicles.length).toBe(3);
    expect(state.money).toBe(opening - 1_000 - 9_000);

    // Used truck: 0.5 on every wear factor -> 1875.
    usedTruck.units[0].condition = 0.5;
    usedTruck.units[0].mileage = 5_000;
    usedTruck.units[0].ageTicks = 36_500;
    expect(getVehicleResaleValue(usedTruck)).toBe(1_875);
    // Heavily worn truck: all factors maxed -> 25% floor of 750.
    wornTruck.units[0].condition = 0;
    wornTruck.units[0].mileage = 50_000;
    wornTruck.units[0].ageTicks = 500_000;
    expect(getVehicleResaleValue(wornTruck)).toBe(750);
    expect(getVehicleResaleValue(newTruck)).toBe(3_000);

    // Day 1: new truck sells for its purchase price.
    state.day = 1;
    let moneyBefore = state.money;
    let nextIdBefore = state.nextId;
    let ledgerCount = state.ledger.length;
    const newSale = sellVehicleWithResale(state, {
      vehicleId: newTruck.id,
      depotId: depot.depotId,
    });
    expect(newSale.ok).toBe(true);
    expect(newSale.resale).toBe(3_000);
    expect(newSale.vehicle?.id).toBe(newTruck.id);
    expect(newSale.ledgerEntry).toEqual({
      id: nextIdBefore,
      day: 1,
      category: 'vehicle_sale',
      amount: 3_000,
      refId: newTruck.id,
      note: 'Sold Small Truck 1',
    });
    expect(state.money).toBe(moneyBefore + 3_000);
    expect(state.ledger.length).toBe(ledgerCount + 1);
    expect(state.vehicles.map((v) => v.id)).toEqual([usedTruck.id, wornTruck.id]);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(state)).not.toBeNull();

    // Day 2: used truck sells for its reduced value.
    state.day = 2;
    moneyBefore = state.money;
    nextIdBefore = state.nextId;
    ledgerCount = state.ledger.length;
    const usedSale = sellVehicleWithResale(state, {
      vehicleId: usedTruck.id,
      depotId: depot.depotId,
    });
    expect(usedSale.ok).toBe(true);
    expect(usedSale.resale).toBe(1_875);
    expect(usedSale.ledgerEntry).toEqual({
      id: nextIdBefore,
      day: 2,
      category: 'vehicle_sale',
      amount: 1_875,
      refId: usedTruck.id,
      note: 'Sold Small Truck 2',
    });
    expect(state.money).toBe(moneyBefore + 1_875);
    expect(state.ledger.length).toBe(ledgerCount + 1);
    expect(state.vehicles.map((v) => v.id)).toEqual([wornTruck.id]);

    // Day 3: heavily worn truck sells for the floor value with a custom note.
    state.day = 3;
    moneyBefore = state.money;
    nextIdBefore = state.nextId;
    ledgerCount = state.ledger.length;
    const wornSale = sellVehicleWithResale(
      state,
      { vehicleId: wornTruck.id, depotId: depot.depotId },
      { note: 'Scrapped at depot' },
    );
    expect(wornSale.ok).toBe(true);
    expect(wornSale.resale).toBe(750);
    expect(wornSale.ledgerEntry).toEqual({
      id: nextIdBefore,
      day: 3,
      category: 'vehicle_sale',
      amount: 750,
      refId: wornTruck.id,
      note: 'Scrapped at depot',
    });
    expect(state.money).toBe(moneyBefore + 750);
    expect(state.ledger.length).toBe(ledgerCount + 1);
    expect(state.vehicles).toEqual([]);

    // Cash, ledger totals and the save all agree.
    expect(state.money).toBe(45_625);
    expect(ledgerTotals(state.ledger)).toEqual({
      count: 8,
      income: 5_625,
      expenses: 10_000,
      net: -4_375,
    });
    const reconciled = reconcileCash(state.ledger, opening, state.money);
    expect(reconciled).toEqual({
      openingCash: opening,
      currentCash: 45_625,
      ledgerTotal: -4_375,
      expectedCash: 45_625,
      difference: 0,
      balanced: true,
    });
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateFleetState(sim.fleet, sim.size)).not.toBeNull();
    expect(validateGameState(state)).not.toBeNull();
  });

  test('selling a train at a rail depot values loco and wagons and records one ledger entry', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const opening = state.money;
    const fleet = makeFleetDepots();
    const options = { fleetDepots: [fleet.rail, fleet.boat, fleet.plane, fleet.road] };

    const bought = buyVehicle(
      state,
      {
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon', 'van_wagon'],
        depotId: fleet.rail.id,
      },
      options,
    );
    expect(bought.ok).toBe(true);
    expect(bought.cost).toBe(12_600);
    const train = bought.vehicle!;
    expect(train.units.map((u) => u.typeId)).toEqual([
      'yard_shunter',
      'open_wagon',
      'van_wagon',
    ]);
    recordLedgerEntry(state, {
      category: 'vehicle_purchase',
      amount: -12_600,
      refId: train.id,
      note: 'Bought Yard Shunter 1',
    });

    // Wear each unit differently.
    train.units[0].condition = 0.5;
    train.units[1].mileage = 1_000;
    train.units[1].ageTicks = 7_300;
    train.units[2].condition = 0.2;
    expect(getVehicleResaleValue(train)).toBe(11_010);

    state.day = 4;
    const moneyBefore = state.money;
    const nextIdBefore = state.nextId;
    const sale = sellVehicleWithResale(
      state,
      { vehicleId: train.id, depotId: fleet.rail.id },
      options,
    );
    expect(sale.ok).toBe(true);
    expect(sale.resale).toBe(11_010);
    expect(sale.vehicle?.id).toBe(train.id);
    expect(sale.ledgerEntry).toEqual({
      id: nextIdBefore,
      day: 4,
      category: 'vehicle_sale',
      amount: 11_010,
      refId: train.id,
      note: 'Sold Yard Shunter 1',
    });
    expect(state.money).toBe(moneyBefore + 11_010);
    expect(state.money).toBe(opening + 11_010 - 12_600);
    expect(state.vehicles).toEqual([]);
    expect(state.ledger.length).toBe(2);
    expect(ledgerTotals(state.ledger)).toEqual({
      count: 2,
      income: 11_010,
      expenses: 12_600,
      net: -1_590,
    });
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateFleetState(sim.fleet, sim.size)).not.toBeNull();
    expect(validateGameState(state)).not.toBeNull();

    // A narrower registry still values the train through the fleet registry fallback.
    const second = buyVehicle(
      state,
      {
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon'],
        depotId: fleet.rail.id,
      },
      options,
    );
    expect(second.ok).toBe(true);
    const truckOnly = createVehicleRegistry(STAGE1_VEHICLE_TYPES);
    const secondSale = sellVehicleWithResale(
      state,
      { vehicleId: second.vehicle!.id, depotId: fleet.rail.id },
      { registry: truckOnly, fleetDepots: options.fleetDepots },
    );
    expect(secondSale.ok).toBe(true);
    expect(secondSale.resale).toBe(10_200);
    expect(secondSale.ledgerEntry).toMatchObject({
      category: 'vehicle_sale',
      amount: 10_200,
      refId: second.vehicle!.id,
      note: 'Sold Yard Shunter 1',
    });
  });

  test('planes and boats sell for their per-unit resale and unknown unit types fail safely', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const opening = state.money;
    const fleet = makeFleetDepots();
    const depots = [fleet.rail, fleet.boat, fleet.plane, fleet.road];
    const options = { registry: TEST_REGISTRY, fleetDepots: depots };

    const buy = (transport: 'plane' | 'boat', typeId: string, depotId: number): VehicleState => {
      const before = state.money;
      const result = buyVehicle(state, { transport, typeId, depotId }, options);
      expect(result.ok).toBe(true);
      const vehicle = result.vehicle!;
      recordLedgerEntry(state, {
        category: 'vehicle_purchase',
        amount: state.money - before,
        refId: vehicle.id,
        note: `Bought ${vehicle.name}`,
      });
      return vehicle;
    };

    const plane = buy('plane', 'sky_hopper', fleet.plane.id);
    const boat = buy('boat', 'river_barge', fleet.boat.id);
    expect(plane.name).toBe('Sky Hopper 1');
    expect(boat.name).toBe('River Barge 1');
    plane.units[0].condition = 0.5;
    boat.units[0].condition = 0.2;
    expect(getVehicleResaleValue(plane, TEST_REGISTRY)).toBe(7_000);
    expect(getVehicleResaleValue(boat, TEST_REGISTRY)).toBe(5_600);
    expect(state.money).toBe(opening - 8_000 - 7_000);

    // Without the custom registry, the boat type is unknown. The sale fails before any change.
    const before = {
      money: state.money,
      nextId: state.nextId,
      ledger: JSON.stringify(state.ledger),
      vehicleIds: state.vehicles.map((v) => v.id),
    };
    const unknownBoat = sellVehicleWithResale(
      state,
      { vehicleId: boat.id, depotId: fleet.boat.id },
      { fleetDepots: depots },
    );
    expect(unknownBoat.ok).toBe(false);
    expect(unknownBoat.error).toBe('Unknown vehicle type: river_barge.');
    expect(unknownBoat.resale).toBeUndefined();
    expect(unknownBoat.vehicle).toBeUndefined();
    expect(unknownBoat.ledgerEntry).toBeUndefined();
    expect(state.money).toBe(before.money);
    expect(state.nextId).toBe(before.nextId);
    expect(JSON.stringify(state.ledger)).toBe(before.ledger);
    expect(state.vehicles.map((v) => v.id)).toEqual(before.vehicleIds);

    // Plane sale with the custom registry.
    state.day = 2;
    let moneyBefore = state.money;
    let nextIdBefore = state.nextId;
    const planeSale = sellVehicleWithResale(
      state,
      { vehicleId: plane.id, depotId: fleet.plane.id },
      options,
    );
    expect(planeSale.ok).toBe(true);
    expect(planeSale.resale).toBe(7_000);
    expect(planeSale.ledgerEntry).toEqual({
      id: nextIdBefore,
      day: 2,
      category: 'vehicle_sale',
      amount: 7_000,
      refId: plane.id,
      note: 'Sold Sky Hopper 1',
    });
    expect(state.money).toBe(moneyBefore + 7_000);

    // Boat sale with the custom registry.
    moneyBefore = state.money;
    nextIdBefore = state.nextId;
    const boatSale = sellVehicleWithResale(
      state,
      { vehicleId: boat.id, depotId: fleet.boat.id },
      options,
    );
    expect(boatSale.ok).toBe(true);
    expect(boatSale.resale).toBe(5_600);
    expect(boatSale.ledgerEntry).toEqual({
      id: nextIdBefore,
      day: 2,
      category: 'vehicle_sale',
      amount: 5_600,
      refId: boat.id,
      note: 'Sold River Barge 1',
    });
    expect(state.money).toBe(moneyBefore + 5_600);
    expect(state.vehicles).toEqual([]);
    expect(state.ledger.length).toBe(4);
    expect(ledgerTotals(state.ledger)).toEqual({
      count: 4,
      income: 12_600,
      expenses: 15_000,
      net: -2_400,
    });
    expect(state.money).toBe(opening - 2_400);
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(state)).not.toBeNull();
  });

  test('selling the legacy truck mirror credits resale, records one ledger entry and clears state.truck', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const opening = state.money;
    const roadTile = findFreeTile(sim);
    expect(sim.buildRoad(roadTile.x, roadTile.y).ok).toBe(true);
    recordLedgerEntry(state, {
      category: 'road_build',
      amount: -COSTS.roadPerTile,
      note: 'Built road tile',
    });
    expect(sim.buyTruck(roadTile.x, roadTile.y).ok).toBe(true);
    const truck = state.truck!;
    recordLedgerEntry(state, {
      category: 'vehicle_purchase',
      amount: -3_000,
      refId: truck.id,
      note: 'Bought Truck 1',
    });
    const depotTile = findFreeTile(sim);
    expect(sim.buildDepot(depotTile.x, depotTile.y, 0).ok).toBe(true);
    const depot = sim.depotAt(depotTile.x, depotTile.y)!;
    recordLedgerEntry(state, {
      category: 'depot_build',
      amount: -COSTS.depotBuild,
      refId: depot.id,
    });

    const mirror = findTruckMirror(state);
    expect(mirror).not.toBeNull();
    if (!mirror) return;
    expect(getVehicleResaleValue(mirror)).toBe(3_000);

    const moneyBefore = state.money;
    const nextIdBefore = state.nextId;
    const sale = sellVehicleWithResale(state, {
      vehicleId: mirror.id,
      depotId: depot.id,
    });
    expect(sale.ok).toBe(true);
    expect(sale.resale).toBe(3_000);
    expect(sale.vehicle?.id).toBe(mirror.id);
    expect(sale.ledgerEntry).toEqual({
      id: nextIdBefore,
      day: 0,
      category: 'vehicle_sale',
      amount: 3_000,
      refId: mirror.id,
      note: 'Sold Truck 1',
    });
    expect(state.money).toBe(moneyBefore + 3_000);
    expect(state.money).toBe(opening - 200 - 3_000 - 800 + 3_000);
    expect(state.truck).toBeNull();
    expect(state.vehicles).toEqual([]);
    expect(state.ledger.length).toBe(4);

    // Ticking does not bring the sold legacy truck back.
    for (let k = 0; k < 25; k++) sim.tick();
    expect(state.truck).toBeNull();
    expect(state.vehicles).toEqual([]);
    expect(findTruckMirror(state)).toBeNull();
    expect(validateFleetState(sim.fleet, sim.size)).not.toBeNull();
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(state)).not.toBeNull();
    // The 25 ticks cross one day rollover: the one dirt road tile adds one maintenance entry.
    const upkeepLines = state.ledger.filter((entry) => entry.category === 'maintenance');
    expect(upkeepLines.length).toBe(1);
    expect(upkeepLines[0]).toMatchObject({ day: 1, category: 'maintenance', amount: -0.05, refId: null });
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    const cents = (value: number): number => Math.round(value * 100) / 100;
    expect(cents(state.money - opening)).toBe(cents(ledgerTotals(state.ledger).net));
  });

  test('failed sales change nothing: bad requests, wrong depot, bad note, ledger and registry', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const depot = buildRoadDepot(sim);
    const bought = buyVehicle(state, {
      transport: 'truck',
      typeId: 'small_truck',
      depotId: depot.depotId,
    });
    expect(bought.ok).toBe(true);
    const truck = bought.vehicle!;
    const fleet = makeFleetDepots();

    const snapshot = (): string =>
      JSON.stringify({
        money: state.money,
        nextId: state.nextId,
        ledger: state.ledger,
        vehicles: state.vehicles,
        truck: state.truck,
      });
    const before = snapshot();
    const badRequests: Array<[unknown, string]> = [
      [null, 'Vehicle sale request must be an object.'],
      [{ vehicleId: 0, depotId: depot.depotId }, 'Vehicle ID must be a positive integer.'],
      [{ vehicleId: 999_999, depotId: depot.depotId }, 'Unknown vehicle: 999999.'],
      [{ vehicleId: truck.id, depotId: 0 }, 'Selling a truck needs a road_depot.'],
      [{ vehicleId: truck.id, depotId: 999_999 }, 'Unknown depot: 999999.'],
    ];
    for (const [request, message] of badRequests) {
      const result = sellVehicleWithResale(state, request as SellVehicleRequest);
      expect(result.ok).toBe(false);
      expect(result.error).toBe(message);
      expect(result.ledgerEntry).toBeUndefined();
    }
    const wrongDepot = sellVehicleWithResale(
      state,
      { vehicleId: truck.id, depotId: fleet.rail.id },
      { fleetDepots: [fleet.rail] },
    );
    expect(wrongDepot.ok).toBe(false);
    expect(wrongDepot.error).toBe(
      `Selling a truck needs a road_depot; depot ${fleet.rail.id} is a rail_depot.`,
    );
    const longNote = sellVehicleWithResale(
      state,
      { vehicleId: truck.id, depotId: depot.depotId },
      { note: 'x'.repeat(201) },
    );
    expect(longNote.ok).toBe(false);
    expect(longNote.error).toBe('Ledger note must be 200 characters or fewer.');
    const badNote = sellVehicleWithResale(
      state,
      { vehicleId: truck.id, depotId: depot.depotId },
      { note: 42 as unknown as string },
    );
    expect(badNote.ok).toBe(false);
    expect(badNote.error).toBe('Ledger note must be a string.');
    const badRegistry = sellVehicleWithResale(
      state,
      { vehicleId: truck.id, depotId: depot.depotId },
      { registry: { byId: null } as unknown as VehicleRegistry },
    );
    expect(badRegistry.ok).toBe(false);
    expect(badRegistry.error).toBe('Resale registry is not valid.');
    expect(snapshot()).toBe(before);
    expect(state.money).toBe(50_000 - 1_000 - 3_000);
    expect(state.vehicles.length).toBe(1);

    // Plain saved-state variants fail before selling when the ledger cannot take the entry.
    const plain = JSON.parse(JSON.stringify(state)) as GameState;
    const plainBefore = JSON.stringify(plain);
    const noLedger = { ...plain, ledger: null as unknown as LedgerEntry[] };
    const r1 = sellVehicleWithResale(noLedger, {
      vehicleId: truck.id,
      depotId: depot.depotId,
    });
    expect(r1.ok).toBe(false);
    expect(r1.error).toBe('Game state needs a ledger list to record the sale.');
    expect(noLedger.money).toBe(plain.money);
    expect(noLedger.vehicles).toEqual(plain.vehicles);

    const badDay = { ...plain, day: -1 };
    const r2 = sellVehicleWithResale(badDay, { vehicleId: truck.id, depotId: depot.depotId });
    expect(r2.ok).toBe(false);
    expect(r2.error).toBe('Game day must be a non-negative integer to record a ledger entry.');
    expect(badDay.money).toBe(plain.money);
    expect(badDay.vehicles).toEqual(plain.vehicles);
    expect(badDay.ledger).toEqual(plain.ledger);

    const badNextId = { ...plain, nextId: 0 };
    const r3 = sellVehicleWithResale(badNextId, {
      vehicleId: truck.id,
      depotId: depot.depotId,
    });
    expect(r3.ok).toBe(false);
    expect(r3.error).toBe('Game nextId must be a positive integer to record a ledger entry.');
    expect(badNextId.money).toBe(plain.money);
    expect(badNextId.vehicles).toEqual(plain.vehicles);
    expect(badNextId.ledger).toEqual(plain.ledger);
    expect(JSON.stringify(plain)).toBe(plainBefore);
  });

  test('resale sales save and load through v8 with their ledger entries', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const opening = state.money;
    const depot = buildRoadDepot(sim);
    recordLedgerEntry(state, {
      category: 'road_build',
      amount: -COSTS.roadPerTile,
    });
    recordLedgerEntry(state, {
      category: 'depot_build',
      amount: -COSTS.depotBuild,
      refId: depot.depotId,
    });
    const first = buyVehicle(state, {
      transport: 'truck',
      typeId: 'small_truck',
      depotId: depot.depotId,
    });
    expect(first.ok).toBe(true);
    const truck = first.vehicle!;
    recordLedgerEntry(state, {
      category: 'vehicle_purchase',
      amount: -3_000,
      refId: truck.id,
    });
    truck.units[0].condition = 0.5;
    truck.units[0].mileage = 5_000;
    truck.units[0].ageTicks = 36_500;
    state.day = 2;
    const sale = sellVehicleWithResale(state, {
      vehicleId: truck.id,
      depotId: depot.depotId,
    });
    expect(sale.ok).toBe(true);
    expect(sale.resale).toBe(1_875);
    expect(sale.ledgerEntry).toBeDefined();

    const plain = JSON.parse(JSON.stringify(state)) as GameState;
    expect(validateGameState(plain)).not.toBeNull();
    expect(validateLedger(plain.ledger, plain.nextId)).toEqual([]);
    expect(plain.vehicles).toEqual([]);
    expect(plain.ledger.length).toBe(4);
    expect(plain.ledger[3]).toEqual(sale.ledgerEntry);
    expect(plain.ledger[3]).toMatchObject({
      day: 2,
      category: 'vehicle_sale',
      amount: 1_875,
      refId: truck.id,
      note: 'Sold Small Truck 1',
    });
    expect(reconcileCash(plain.ledger, opening, plain.money)).toMatchObject({
      balanced: true,
      ledgerTotal: -2_125,
      expectedCash: opening - 2_125,
      difference: 0,
    });
    expect(plain.money).toBe(47_875);

    const restored = Simulation.newGame(SEED);
    restored.loadState(plain);
    expect(restored.state.ledger).toEqual(plain.ledger);
    expect(restored.state.money).toBe(plain.money);
    expect(restored.state.day).toBe(2);
    expect(validateLedger(restored.state.ledger, restored.state.nextId)).toEqual([]);
    expect(reconcileCash(restored.state.ledger, opening, restored.state.money).balanced).toBe(true);

    // Buy and sell again after load: new IDs stay unique and the ledger keeps matching cash.
    const nextIdAfterLoad = restored.state.nextId;
    const moneyBeforeVanBuy = restored.state.money;
    const second = buyVehicle(restored.state, {
      transport: 'truck',
      typeId: 'city_van',
      depotId: depot.depotId,
    });
    expect(second.ok).toBe(true);
    const van = second.vehicle!;
    expect(van.name).toBe('City Van 1');
    expect(restored.state.money).toBe(moneyBeforeVanBuy - 2_600);
    recordLedgerEntry(restored.state, {
      category: 'vehicle_purchase',
      amount: restored.state.money - moneyBeforeVanBuy,
      refId: van.id,
      note: `Bought ${van.name}`,
    });
    const moneyBeforeVanSale = restored.state.money;
    const secondSale = sellVehicleWithResale(restored.state, {
      vehicleId: van.id,
      depotId: depot.depotId,
    });
    expect(secondSale.ok).toBe(true);
    expect(secondSale.resale).toBe(2_600);
    expect(secondSale.ledgerEntry).toMatchObject({
      day: 2,
      category: 'vehicle_sale',
      amount: 2_600,
      refId: van.id,
      note: 'Sold City Van 1',
    });
    expect(secondSale.ledgerEntry!.id).toBeGreaterThan(nextIdAfterLoad);
    expect(restored.state.money).toBe(moneyBeforeVanSale + 2_600);
    expect(restored.state.ledger.length).toBe(6);
    expect(validateGameState(restored.state)).not.toBeNull();
    expect(validateLedger(restored.state.ledger, restored.state.nextId)).toEqual([]);
    expect(reconcileCash(restored.state.ledger, opening, restored.state.money)).toMatchObject({
      balanced: true,
      ledgerTotal: -2_125,
      expectedCash: opening - 2_125,
      difference: 0,
    });

    // A second round trip keeps every entry and stays valid.
    const plainAgain = JSON.parse(JSON.stringify(restored.state)) as GameState;
    expect(validateGameState(plainAgain)).not.toBeNull();
    expect(validateLedger(plainAgain.ledger, plainAgain.nextId)).toEqual([]);
    expect(plainAgain.ledger.length).toBe(6);
    expect(reconcileCash(plainAgain.ledger, opening, plainAgain.money).balanced).toBe(true);
  });
});
