import { describe, expect, test } from 'bun:test';
import { ECONOMY } from '../../src/data/costs';
import { getCargoType } from '../../src/data/cargoTypes';
import { SETTINGS } from '../../src/data/settings';
import { getTruckType } from '../../src/data/truckTypes';
import { createSimContext } from '../../src/sim/core/state';
import { tick } from '../../src/sim/core/tick';
import {
  advanceTownDemandDays,
  getTownDemandProgress,
  settleTownUnload,
  townDemandPayment,
  townPaymentFactor,
  type GameStateWithTownDemand,
} from '../../src/sim/towns/demand';
import type { GameState, TileCoord, TownBuilding, TownState, TruckState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

const SIZE = 15;
const CENTER: TileCoord = { x: 7, y: 7 };
// A stop with no industry next to the town: anchor (7,6), entry road (8,6).
const STATION_TILE: TileCoord = { x: 7, y: 6 };
const ENTRY_TILE: TileCoord = { x: 8, y: 6 };
const STATION_ID = 100;
const TRUCK_ID = 50;

function makeBuilding(tile: TileCoord): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTown(id: number, tile: TileCoord): TownState {
  return {
    id,
    name: `Testville ${id}`,
    kind: 'village',
    tile: { ...tile },
    buildings: [makeBuilding(tile)],
  };
}

function makeTruck(stopId: number, stopTile: TileCoord, entryTile: TileCoord, typeId: string, amount: number): TruckState {
  return {
    id: TRUCK_ID,
    name: 'Truck 1',
    typeId: 'small_truck',
    tile: { ...entryTile },
    lastDir: { dx: 1, dy: 0 },
    orders: [
      {
        id: 60,
        stopId,
        tile: { ...stopTile },
        load: 'load',
        status: 'active',
        ghostTicks: 0,
      },
    ],
    currentOrder: 0,
    // A one-tile path arrives at the current stop on the next tick.
    path: [{ ...entryTile }],
    pathIndex: 0,
    progress: 0,
    status: 'driving',
    dwellTicks: 0,
    dwellReason: null,
    cargo: { typeId, amount },
    tripDistance: 10,
    tripTicks: 10,
    alert: null,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
  };
}

function makeWorld(options: {
  stationTile?: TileCoord;
  entryTile?: TileCoord;
  cargo?: { typeId: string; amount: number } | null;
} = {}): GameState {
  const stationTile = options.stationTile ?? STATION_TILE;
  const entryTile = options.entryTile ?? ENTRY_TILE;
  const roads = new Array<boolean>(SIZE * SIZE).fill(false);
  roads[entryTile.y * SIZE + entryTile.x] = true;
  const truck = makeTruck(
    STATION_ID,
    stationTile,
    entryTile,
    options.cargo ? options.cargo.typeId : 'bread',
    options.cargo ? options.cargo.amount : 4,
  );
  return {
    version: 9,
    seed: 1,
    mapSize: SIZE,
    heights: new Array<number>(SIZE * SIZE).fill(1),
    roads,
    money: 50_000,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 101,
    industries: [],
    towns: [makeTown(1, CENTER)],
    depots: [],
    stations: [
      {
        id: STATION_ID,
        tile: { ...stationTile },
        orientation: 1,
        industryId: null,
        waiting: 0,
      },
    ],
    truck,
    company: { id: 1, name: 'Tycoon Transport', cash: 50_000, debt: 0, stats: {} },
    vehicles: [],
    routes: [],
    groups: [],
    unlocks: createUnlockState(),
    ledger: [],
    recipes: {},
    consumerDemand: {},
  };
}

function baseDeliveryPayment(truck: TruckState, amount: number, cargoId: string): number {
  const cargoType = getCargoType(cargoId);
  const truckType = getTruckType(truck.typeId);
  const distance = Math.max(1, truck.tripDistance);
  const idealTicks = (distance / truckType.speedTilesPerSec) * SETTINGS.ticksPerSecond;
  const late = Math.max(0, (truck.tripTicks - idealTicks) / Math.max(1, idealTicks));
  const timeFactor = Math.max(
    ECONOMY.timeFactorMin,
    Math.min(ECONOMY.timeFactorMax, ECONOMY.timeFactorMax - ECONOMY.timeFactorDrop * late),
  );
  return Math.round(
    ECONOMY.deliveryFee + cargoType.payRatePerUnitPerTile * amount * distance * timeFactor,
  );
}

describe('TWN-010 live town unloads', () => {
  test('a live truck unloading at a stop with no industry records a town delivery', () => {
    const state = makeWorld();
    const base = baseDeliveryPayment(state.truck as TruckState, 4, 'bread');
    expect(base).toBeGreaterThan(0);
    const ctx = createSimContext(state);

    tick(ctx);

    // The bread fills the town food stock through the existing TWN-003 delivery rules.
    const progress = getTownDemandProgress(state, 1);
    expect(progress.stock.food).toBe(4);
    expect(progress.delivered.food).toBe(4);
    expect(progress.deliveredByCargo).toEqual({ bread: 4 });
    expect(progress.ticksIntoDay).toBe(0);
    expect(progress.settledDays).toBe(0);
    // The truck is empty and back to a normal dwell at the stop.
    expect(state.truck?.cargo).toBeNull();
    expect(state.truck?.status).toBe('dwelling');
    expect(state.truck?.dwellTicks).toBe(SETTINGS.stationDwellTicks);
    expect(state.truck?.tripDistance).toBe(0);
    expect(state.truck?.tripTicks).toBe(0);
    // Before any day settles the town factor is 1, so the full base payment is booked.
    expect(townPaymentFactor(state, 1)).toBe(1);
    expect(state.money).toBe(50_000 + base);
    expect(state.truck?.incomeTotal).toBe(base);
    expect(state.truck?.trips).toBe(1);
    expect(state.ledger).toHaveLength(1);
    expect(state.ledger[0].category).toBe('delivery');
    expect(state.ledger[0].amount).toBe(base);
    expect(state.ledger[0].refId).toBe(TRUCK_ID);
    expect(state.ledger[0].note).toBe(`Town delivery at stop ${STATION_ID}`);
    // Growth from the delivery uses the TWN-001 delivery rules too.
    expect(progress.lastDayDemand).toBe(0);
    expect(state.towns[0].buildings.length).toBeGreaterThanOrEqual(1);
  });

  test('the town payment factor from existing town rules adjusts the unload payment', () => {
    const state = makeWorld();
    // One day with no stock settles a total shortage: rating 0 gives the minimum factor 0.8.
    advanceTownDemandDays(state, 1, 1);
    expect(townPaymentFactor(state, 1)).toBe(0.8);
    const base = baseDeliveryPayment(state.truck as TruckState, 4, 'bread');
    const expected = townDemandPayment(state, 1, base);
    expect(expected.factor).toBe(0.8);
    expect(expected.payment).toBe(Math.round(base * 0.8));
    const ctx = createSimContext(state);

    tick(ctx);

    expect(state.money).toBe(50_000 + expected.payment);
    expect(state.truck?.incomeTotal).toBe(expected.payment);
    expect(state.ledger[0].amount).toBe(expected.payment);
    expect(expected.payment).toBeLessThan(base);
    const progress = getTownDemandProgress(state, 1);
    expect(progress.stock.food).toBe(4);
    expect(progress.settledDays).toBe(1);
  });

  test('a stop with no town coverage records no town delivery', () => {
    // Stop on the far side of the map, out of range of the town building at (7,7).
    const state = makeWorld({ stationTile: { x: 1, y: 6 }, entryTile: { x: 2, y: 6 } });
    const ctx = createSimContext(state);
    const moneyBefore = state.money;

    tick(ctx);

    expect((state as GameStateWithTownDemand).townDemand).toBeUndefined();
    expect(state.truck?.status).toBe('dwelling');
    expect(state.truck?.cargo).toEqual({ typeId: 'bread', amount: 4 });
    expect(state.truck?.trips).toBe(0);
    expect(state.truck?.incomeTotal).toBe(0);
    expect(state.money).toBe(moneyBefore);
    expect(state.ledger).toHaveLength(0);
  });

  test('cargo that towns do not accept is not unloaded as a town delivery', () => {
    const state = makeWorld({ cargo: { typeId: 'grain', amount: 4 } });
    const ctx = createSimContext(state);
    const moneyBefore = state.money;

    tick(ctx);

    expect((state as GameStateWithTownDemand).townDemand).toBeUndefined();
    expect(state.truck?.status).toBe('dwelling');
    expect(state.truck?.cargo).toEqual({ typeId: 'grain', amount: 4 });
    expect(state.truck?.trips).toBe(0);
    expect(state.money).toBe(moneyBefore);
    expect(state.ledger).toHaveLength(0);
  });

  test('settleTownUnload records stock and applies the existing town factor', () => {
    const state = makeWorld();
    expect(() => settleTownUnload(state, 1, 'bread', 2, -1)).toThrow('Base payment');
    expect(() => settleTownUnload(state, 1, 'bread', 2, Number.NaN)).toThrow('Base payment');
    expect(() => settleTownUnload(state, 1, 'grain', 4, 100)).toThrow('not accepted by towns');
    expect(() => settleTownUnload(state, 999, 'bread', 2, 100)).toThrow('Unknown town');
    expect(getTownDemandProgress(state, 1).stock.food).toBe(0);

    const neutral = settleTownUnload(state, 1, 'bread', 2, 100);
    expect(neutral.townId).toBe(1);
    expect(neutral.category).toBe('food');
    expect(neutral.amount).toBe(2);
    expect(neutral.basePayment).toBe(100);
    expect(neutral.paymentFactor).toBe(1);
    expect(neutral.payment).toBe(100);
    expect(neutral.delivery.stock).toBe(2);
    expect(neutral.delivery.growth.growthPointsEarned).toBe(2);

    // The day settles the 2 bread against the 5 daily demand units (rating 40 -> factor 0.96).
    advanceTownDemandDays(state, 1, 1);
    const adjusted = settleTownUnload(state, 1, 'fuel', 1, 100);
    expect(adjusted.paymentFactor).toBe(0.96);
    expect(adjusted.payment).toBe(96);
    expect(adjusted.delivery.stockByCategory).toEqual({ food: 0, goods: 0, fuel: 1, mail: 0 });
    expect(townDemandPayment(state, 1, 100).payment).toBe(adjusted.payment);
    expect(townPaymentFactor(state, 1)).toBe(adjusted.paymentFactor);
  });
});
