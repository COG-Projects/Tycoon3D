import { describe, expect, test } from 'bun:test';
import { createSimContext } from '../../src/sim/core/state';
import { collectLiveStops, tickLiveFleet } from '../../src/sim/fleet/liveTick';
import { addVehicle, getFleetFromGameState } from '../../src/sim/fleet/state';
import type { Route, RouteOrder } from '../../src/sim/routes/types';
import { TOWN_STOP_RULES, placeTownStop, townStopCoverage } from '../../src/sim/roads/townStops';
import {
  advanceTownDemandDays,
  getTownDemandProgress,
  townPaymentFactor,
} from '../../src/sim/towns/demand';
import { getTownGrowthProgress } from '../../src/sim/towns/growth';
import { deliverMailToTown } from '../../src/sim/towns/mail';
import { townRatingGrowthPointsPerBuilding } from '../../src/sim/towns/rating';
import {
  deliverToTownStop,
  liveTownStopInfo,
  townStopView,
} from '../../src/sim/towns/stops';
import type { GameState, TileCoord, TownBuilding, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

const SIZE = 15;
const TOWN_TILE: TileCoord = { x: 7, y: 7 };
const STOP_TILE: TileCoord = { x: 7, y: 6 };
const ROAD_ENTRY: TileCoord = { x: 8, y: 6 };
const VEHICLE_START: TileCoord = { x: 10, y: 6 };

function makeBuilding(tile: TileCoord): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTown(buildingTiles: TileCoord[]): TownState {
  return {
    id: 1,
    name: 'Coverage Town',
    kind: 'village',
    tile: { ...TOWN_TILE },
    buildings: buildingTiles.map(makeBuilding),
  };
}

function makeWorld(buildingTiles: TileCoord[]): GameState {
  const roads = new Array<boolean>(SIZE * SIZE).fill(false);
  for (const tile of [ROAD_ENTRY, { x: 9, y: 6 }, VEHICLE_START]) {
    roads[tile.y * SIZE + tile.x] = true;
  }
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
    nextId: 100,
    industries: [],
    towns: [makeTown(buildingTiles)],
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

function coveredThree(): TileCoord[] {
  return [TOWN_TILE, { x: 6, y: 7 }, { x: 8, y: 7 }];
}

function coveredTwo(): TileCoord[] {
  return [TOWN_TILE, { x: 6, y: 7 }];
}

function placeStop(state: GameState): number {
  const placed = placeTownStop(state, 1, { tile: STOP_TILE });
  expect(placed.ok).toBe(true);
  const stopId = placed.stop?.id;
  if (typeof stopId !== 'number') throw new Error('Town stop placement failed.');
  return stopId;
}

function addTownRoute(state: GameState, stopId: number): Route {
  const order: RouteOrder = {
    id: state.nextId++,
    stopId,
    tile: { ...STOP_TILE },
    load: 'noLoad',
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  };
  const route: Route = {
    id: state.nextId++,
    name: 'Town delivery',
    transport: 'truck',
    orders: [order],
    groupId: null,
  };
  state.routes.push(route);
  return route;
}

function addLoadedTruck(state: GameState, routeId: number, cargoId: string, amount: number) {
  return addVehicle(
    getFleetFromGameState(state),
    {
      name: 'Town Hauler',
      transport: 'truck',
      typeId: 'small_truck',
      tile: { ...VEHICLE_START },
      routeId,
      currentOrder: 0,
      status: 'idle',
      units: [{ typeId: 'small_truck', cargo: { typeId: cargoId, amount } }],
    },
    () => state.nextId++,
  );
}

function runUntilUnloaded(state: GameState, truck: ReturnType<typeof addLoadedTruck>): boolean {
  const ctx = createSimContext(state);
  for (let i = 0; i < 40; i++) {
    tickLiveFleet(ctx, null, false);
    if (truck.units[0].cargo === null) return true;
  }
  return false;
}

describe('TWN-014 live town stops and building coverage', () => {
  test('town stop coverage counts covered buildings and deliverToTownStop enforces the 3-building gate', () => {
    expect(TOWN_STOP_RULES.minTownBuildings).toBe(3);

    const state = makeWorld(coveredThree());
    const stopId = placeStop(state);
    const coverage = townStopCoverage(state, stopId);
    expect(coverage.servesTown).toBe(true);
    expect(coverage.roadConnected).toBe(true);
    expect(coverage.coveredTownBuildingCount).toBe(3);
    expect(townStopView(state, stopId).coveredTownBuildingCount).toBe(3);
    expect(liveTownStopInfo(state, stopId)).toEqual({
      stopId,
      townId: 1,
      coveredTownBuildings: 3,
      acceptsTownDemand: true,
    });

    const delivered = deliverToTownStop(state, stopId, 'bread', 4, {
      minCoveredBuildings: TOWN_STOP_RULES.minTownBuildings,
    });
    expect(delivered.stopId).toBe(stopId);
    expect(delivered.townId).toBe(1);
    expect(delivered.demand.stock).toBe(4);
    expect(delivered.demand.growth.totalGrowthPoints).toBe(4);
    expect(getTownDemandProgress(state, 1).stock.food).toBe(4);
    expect(getTownGrowthProgress(state, 1).supply.delivered).toEqual({ bread: 4 });

    const sparse = makeWorld(coveredTwo());
    const sparseStopId = placeStop(sparse);
    const sparseCoverage = townStopCoverage(sparse, sparseStopId);
    expect(sparseCoverage.coveredTownBuildingCount).toBe(2);
    expect(liveTownStopInfo(sparse, sparseStopId)).toEqual({
      stopId: sparseStopId,
      townId: 1,
      coveredTownBuildings: 2,
      acceptsTownDemand: false,
    });
    expect(() =>
      deliverToTownStop(sparse, sparseStopId, 'bread', 2, {
        minCoveredBuildings: TOWN_STOP_RULES.minTownBuildings,
      }),
    ).toThrow('fewer than 3 town buildings');
    expect(sparse.townDemand).toBeUndefined();
  });

  test('a live vehicle unloads at a town stop with 3 covered buildings and records a town delivery', () => {
    const state = makeWorld(coveredThree());
    // Settle one short day so the town payment factor is not neutral (rating 0 -> 0.8).
    advanceTownDemandDays(state, 1, 1);
    expect(townPaymentFactor(state, 1)).toBeCloseTo(0.8, 10);

    const stopId = placeStop(state);
    const liveStops = collectLiveStops(state);
    const info = liveStops.infos.find((stop) => stop.id === stopId);
    expect(info).toMatchObject({
      id: stopId,
      kind: 'truck_stop',
      tile: { x: STOP_TILE.x, y: STOP_TILE.y },
      entryTile: { x: ROAD_ENTRY.x, y: ROAD_ENTRY.y },
    });
    const definition = liveStops.definitions.find((stop) => stop.id === stopId);
    expect(definition).toMatchObject({
      id: stopId,
      kind: 'truck_stop',
      bays: 1,
      industryId: null,
      tile: { x: STOP_TILE.x, y: STOP_TILE.y },
      tiles: [{ x: STOP_TILE.x, y: STOP_TILE.y }],
    });

    const route = addTownRoute(state, stopId);
    const truck = addLoadedTruck(state, route.id, 'bread', 4);
    expect(runUntilUnloaded(state, truck)).toBe(true);

    expect(truck.units[0].cargo).toBeNull();
    expect(truck.trips).toBe(1);
    // Base pay 203 with the 0.8 town payment factor rounds to 162.
    expect(truck.incomeTotal).toBe(162);
    expect(state.money).toBe(50_000 + truck.incomeTotal);
    expect(state.ledger.some((entry) => entry.category === 'delivery' && entry.refId === truck.id)).toBe(true);

    const progress = getTownDemandProgress(state, 1);
    expect(progress.stock.food).toBe(4);
    expect(progress.delivered.food).toBe(4);
    expect(progress.deliveredByCargo).toEqual({ bread: 4 });
    expect(getTownGrowthProgress(state, 1).supply.delivered).toEqual({ bread: 4 });
    expect(getTownGrowthProgress(state, 1).supply.growthPoints).toBe(4);
  });

  test('a town stop with fewer than 3 covered buildings accepts nothing for town demand', () => {
    const state = makeWorld(coveredTwo());
    const stopId = placeStop(state);
    expect(townStopCoverage(state, stopId).coveredTownBuildingCount).toBe(2);

    const route = addTownRoute(state, stopId);
    const truck = addLoadedTruck(state, route.id, 'bread', 4);
    const ctx = createSimContext(state);
    for (let i = 0; i < 40; i++) tickLiveFleet(ctx, null, false);

    expect(truck.units[0].cargo).toEqual({ typeId: 'bread', amount: 4 });
    expect(truck.trips).toBe(0);
    expect(truck.incomeTotal).toBe(0);
    expect(state.money).toBe(50_000);
    expect(state.townDemand).toBeUndefined();
  });

  test('mail unloaded at a town stop feeds mail demand and rated growth', () => {
    const directState = makeWorld(coveredThree());
    const direct = deliverMailToTown(directState, 1, 'mail', 3);

    const stopState = makeWorld(coveredThree());
    const stopId = placeStop(stopState);
    const delivered = deliverToTownStop(stopState, stopId, 'mail', 3, {
      minCoveredBuildings: TOWN_STOP_RULES.minTownBuildings,
    });
    expect(delivered.demand.category).toBe('mail');
    expect(delivered.demand.stock).toBe(direct.stock);
    expect(delivered.demand.delivered).toBe(direct.delivered);
    expect(delivered.demand.stockByCategory).toEqual(getTownDemandProgress(directState, 1).stock);
    expect(delivered.demand.growth).toEqual(direct.growth);
    // TWN-015: the stop path uses deliverToRatedTown (fresh rating 30 -> threshold 9),
    // while the direct mail helper keeps the unrated town demand threshold (8).
    expect(direct.growthThreshold).toBe(8);
    expect(delivered.demand.growthThreshold).toBe(townRatingGrowthPointsPerBuilding(stopState, 1));
    expect(delivered.demand.growthThreshold).toBe(9);
    expect(getTownGrowthProgress(stopState, 1).supply.delivered).toEqual({ mail: 3 });
    expect(getTownGrowthProgress(directState, 1).supply.delivered).toEqual({ mail: 3 });

    // The same mail unload through a live vehicle reaches the town demand and growth state.
    const liveState = makeWorld(coveredThree());
    const liveStopId = placeStop(liveState);
    const route = addTownRoute(liveState, liveStopId);
    const truck = addLoadedTruck(liveState, route.id, 'mail', 3);
    expect(runUntilUnloaded(liveState, truck)).toBe(true);
    expect(truck.units[0].cargo).toBeNull();
    expect(truck.trips).toBe(1);
    expect(getTownDemandProgress(liveState, 1).deliveredByCargo).toEqual({ mail: 3 });
    expect(getTownGrowthProgress(liveState, 1).supply.delivered).toEqual({ mail: 3 });
  });
});
