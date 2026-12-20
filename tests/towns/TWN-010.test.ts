import { describe, expect, test } from 'bun:test';
import { ECONOMY } from '../../src/data/costs';
import { SETTINGS } from '../../src/data/settings';
import { getTruckType } from '../../src/data/truckTypes';
import { createSimContext } from '../../src/sim/core/state';
import { addOrderAt, buildRoad, buildStation, buyTruck } from '../../src/sim/core/systems';
import { createUnlockState } from '../../src/sim/unlocks/registry';
import {
  advanceTownDemandDays,
  getTownDemand,
  getTownDemandProgress,
  liveStationTownCoverage,
  townDemandPayment,
  townDemandRating,
  townPaymentFactor,
} from '../../src/sim/towns/demand';
import { getTownGrowthProgress } from '../../src/sim/towns/growth';
import type { GameState, TileCoord, TownBuilding, TownKind, TownState } from '../../src/sim/types';

const SIZE = 15;

function makeBuilding(tile: TileCoord): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTown(id: number, kind: TownKind, tile: TileCoord, extra: TileCoord[] = []): TownState {
  return {
    id,
    name: `Test ${kind} ${id}`,
    kind,
    tile: { ...tile },
    buildings: [makeBuilding(tile), ...extra.map(makeBuilding)],
  };
}

function makeWorld(towns: TownState[]): GameState {
  return {
    version: 9,
    seed: 1,
    mapSize: SIZE,
    heights: new Array<number>(SIZE * SIZE).fill(1),
    roads: new Array<boolean>(SIZE * SIZE).fill(false),
    money: 50_000,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries: [],
    towns,
    depots: [],
    stations: [],
    truck: null,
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

function setRoad(state: GameState, tile: TileCoord): void {
  state.roads[tile.y * state.mapSize + tile.x] = true;
}

// Build a north/south/west/east-facing live station with its entry road and a truck parked
// on the entry tile. Orientation 1 faces east: entry = station tile + (1, 0).
function setupLiveStation(state: GameState, stationTile: TileCoord, cargoId: string, amount: number) {
  const ctx = createSimContext(state);
  const entry = { x: stationTile.x + 1, y: stationTile.y };
  setRoad(state, entry);
  const built = buildStation(ctx, stationTile.x, stationTile.y, 1);
  if (!built.ok) throw new Error(`buildStation failed: ${built.error}`);
  const bought = buyTruck(ctx, entry.x, entry.y);
  if (!bought.ok) throw new Error(`buyTruck failed: ${bought.error}`);
  const truck = state.truck;
  const station = state.stations[0];
  if (!truck || !station) throw new Error('Live station setup failed');
  truck.cargo = { typeId: cargoId, amount };
  truck.tripDistance = 10;
  truck.tripTicks = 10;
  return { ctx, truck, station, entry };
}

describe('TWN-010 live town unloads', () => {
  test('a live truck unloads town cargo at a stop with no industry and town coverage', () => {
    const state = makeWorld([makeTown(1, 'village', { x: 7, y: 7 })]);
    // Settle one short day so the town payment factor is not neutral (rating 0 -> factor 0.8).
    advanceTownDemandDays(state, 1, 1);
    expect(townDemandRating(state, 1)).toBe(0);
    expect(townPaymentFactor(state, 1)).toBeCloseTo(0.8, 10);

    const { ctx, truck, station, entry } = setupLiveStation(state, { x: 7, y: 6 }, 'bread', 4);
    expect(station.industryId).toBeNull();
    const coverage = liveStationTownCoverage(state, station);
    expect(coverage).toEqual({ stopId: station.id, townId: 1, townIds: [1], buildingCount: 1 });

    const truckType = getTruckType(truck.typeId);
    const idealTicks = (10 / truckType.speedTilesPerSec) * SETTINGS.ticksPerSecond;
    expect(truck.tripTicks).toBeLessThan(idealTicks);
    const basePayment = Math.round(ECONOMY.deliveryFee + 3.15 * 4 * 10 * ECONOMY.timeFactorMax);
    expect(basePayment).toBe(291);
    const expectedPayment = townDemandPayment(state, 1, basePayment);
    expect(expectedPayment.factor).toBeCloseTo(0.8, 10);
    expect(expectedPayment.payment).toBe(233);

    const moneyBefore = state.money;
    const ledgerBefore = state.ledger.length;
    const delivered = addOrderAt(ctx, 7, 6);
    expect(delivered.ok).toBe(true);

    // The truck unloaded all town-demand cargo and was paid with the town factor.
    expect(truck.cargo).toBeNull();
    expect(truck.status).toBe('dwelling');
    expect(truck.dwellReason).toBe('dwell');
    expect(truck.dwellTicks).toBe(SETTINGS.stationDwellTicks);
    expect(truck.tile).toEqual(entry);
    expect(truck.trips).toBe(1);
    expect(truck.incomeTotal).toBe(expectedPayment.payment);
    expect(state.money).toBe(moneyBefore + expectedPayment.payment);
    expect(state.money).toBeLessThan(moneyBefore + basePayment);
    expect(truck.tripDistance).toBe(0);
    expect(truck.tripTicks).toBe(0);

    // One delivery ledger row carries the adjusted payment.
    expect(state.ledger.length).toBe(ledgerBefore + 1);
    const entryRow = state.ledger[state.ledger.length - 1];
    expect(entryRow.category).toBe('delivery');
    expect(entryRow.amount).toBe(expectedPayment.payment);
    expect(entryRow.refId).toBe(truck.id);

    // The unload records a TWN-003 town delivery and feeds town growth.
    const progress = getTownDemandProgress(state, 1);
    expect(progress.stock.food).toBe(4);
    expect(progress.delivered.food).toBe(4);
    expect(progress.deliveredByCargo).toEqual({ bread: 4 });
    expect(progress.settledDays).toBe(1);
    const growth = getTownGrowthProgress(state, 1);
    expect(growth.supply.delivered).toEqual({ bread: 4 });
    expect(growth.supply.growthPoints).toBe(4);
  });

  test('a stop with no town coverage records no town delivery', () => {
    // The town is far away and the single entry road does not reach it.
    const state = makeWorld([makeTown(1, 'village', { x: 1, y: 1 })]);
    const { ctx, truck, station } = setupLiveStation(state, { x: 7, y: 11 }, 'bread', 3);
    expect(station.industryId).toBeNull();
    expect(liveStationTownCoverage(state, station)).toBeNull();

    const moneyBefore = state.money;
    const ledgerBefore = state.ledger.length;
    expect(addOrderAt(ctx, 7, 11).ok).toBe(true);

    expect(truck.cargo).toEqual({ typeId: 'bread', amount: 3 });
    expect(truck.trips).toBe(0);
    expect(truck.incomeTotal).toBe(0);
    expect(state.money).toBe(moneyBefore);
    expect(state.ledger.length).toBe(ledgerBefore);
    expect(state.townDemand).toBeUndefined();
    expect(truck.status).toBe('dwelling');
    expect(truck.dwellTicks).toBe(SETTINGS.stationDwellTicks);
  });

  test('a world with no towns records no town delivery at an industry-less stop', () => {
    const state = makeWorld([]);
    const { ctx, truck, station } = setupLiveStation(state, { x: 7, y: 6 }, 'milk', 2);
    expect(station.industryId).toBeNull();
    expect(liveStationTownCoverage(state, station)).toBeNull();

    const moneyBefore = state.money;
    expect(addOrderAt(ctx, 7, 6).ok).toBe(true);
    expect(truck.cargo).toEqual({ typeId: 'milk', amount: 2 });
    expect(truck.trips).toBe(0);
    expect(state.money).toBe(moneyBefore);
    expect(getTownDemand(state).towns).toEqual({});
  });

  test('cargo towns do not demand is not unloaded as a town delivery', () => {
    const state = makeWorld([makeTown(1, 'village', { x: 7, y: 7 })]);
    const { ctx, truck, station } = setupLiveStation(state, { x: 7, y: 6 }, 'grain', 5);
    expect(liveStationTownCoverage(state, station)).toEqual({
      stopId: station.id,
      townId: 1,
      townIds: [1],
      buildingCount: 1,
    });
    const moneyBefore = state.money;
    expect(addOrderAt(ctx, 7, 6).ok).toBe(true);
    expect(truck.cargo).toEqual({ typeId: 'grain', amount: 5 });
    expect(truck.trips).toBe(0);
    expect(truck.incomeTotal).toBe(0);
    expect(state.money).toBe(moneyBefore);
    expect(state.townDemand).toBeUndefined();
  });

  test('station town coverage uses stop catchment, counts buildings and picks deterministically', () => {
    // Station tile (7, 6): local radius 4 covers buildings within Manhattan distance 4.
    const near = makeTown(1, 'village', { x: 7, y: 7 });
    const overlapping = makeTown(2, 'village', { x: 6, y: 6 }, [{ x: 7, y: 5 }]);
    const state = makeWorld([near, overlapping]);
    const coverage = liveStationTownCoverage(state, {
      id: 5,
      tile: { x: 7, y: 6 },
      orientation: 1,
    });
    // Town 2 has 2 covered buildings (6,6) and (7,5); town 1 has 1 (7,7).
    expect(coverage).toEqual({ stopId: 5, townId: 2, townIds: [1, 2], buildingCount: 2 });

    // A tie on building count picks the lower town id.
    const tied = makeTown(1, 'village', { x: 7, y: 7 }, [{ x: 8, y: 8 }]);
    const tieState = makeWorld([tied, overlapping]);
    expect(liveStationTownCoverage(tieState, { id: 5, tile: { x: 7, y: 6 }, orientation: 1 })).toEqual({
      stopId: 5,
      townId: 1,
      townIds: [1, 2],
      buildingCount: 2,
    });

    // Distance 4 from the station tile is covered; distance 5 is out of range.
    const edge = makeWorld([makeTown(1, 'village', { x: 7, y: 10 })]);
    expect(
      liveStationTownCoverage(edge, { id: 5, tile: { x: 7, y: 6 }, orientation: 1 }),
    ).toEqual({ stopId: 5, townId: 1, townIds: [1], buildingCount: 1 });
    const outside = makeWorld([makeTown(1, 'village', { x: 7, y: 11 })]);
    expect(
      liveStationTownCoverage(outside, { id: 5, tile: { x: 7, y: 6 }, orientation: 1 }),
    ).toBeNull();
  });
});
