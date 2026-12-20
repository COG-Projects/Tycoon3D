import { describe, expect, test } from 'bun:test';
import { COSTS } from '../../src/data/costs';
import { createActions } from '../../src/sim/core/actions';
import { createSimContext } from '../../src/sim/core/state';
import { addVehicle, getFleetFromGameState } from '../../src/sim/fleet/state';
import { tickLiveFleet } from '../../src/sim/fleet/liveTick';
import { placeTownStop } from '../../src/sim/roads/townStops';
import type { Route, RouteOrder } from '../../src/sim/routes/types';
import { getTownAuthorityProgress, isFundBuildingsActive, townAuthorityView } from '../../src/sim/towns/authority';
import { getTownDemandProgress } from '../../src/sim/towns/demand';
import { getTownGrowthProgress } from '../../src/sim/towns/growth';
import { getTownNews, townNewsForTown } from '../../src/sim/towns/news';
import {
  getTownRatingProgress,
  recordTownServiceVisits,
  townRatingGrowthPointsPerBuilding,
  townRatingView,
} from '../../src/sim/towns/rating';
import { deliverToTownStop } from '../../src/sim/towns/stops';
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
    name: 'Rated Town',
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

describe('TWN-015 live town rating and authority integration', () => {
  test('live stop deliveries use the rated growth threshold and record a service visit', () => {
    // Fresh village rating is 30 -> growth factor 0.9 -> rated threshold 9, not 8.
    const fresh = makeWorld(coveredThree());
    const freshStopId = placeStop(fresh);
    const freshRating = townRatingView(fresh, 1);
    expect(freshRating.rating).toBe(30);
    expect(freshRating.growthPointsPerBuilding).toBe(9);
    const direct = deliverToTownStop(fresh, freshStopId, 'bread', 1, {
      minCoveredBuildings: 3,
    });
    expect(direct.demand.growthThreshold).toBe(9);
    expect(direct.demand.growthThreshold).toBe(townRatingGrowthPointsPerBuilding(fresh, 1));

    // Seed 8 reliable visits for rating 100, then let a live truck arrive at the town stop.
    const state = makeWorld(coveredThree());
    state.day = 1;
    state.tickInDay = 0;
    recordTownServiceVisits(
      state,
      1,
      Array.from({ length: 8 }, (_, tick) => ({ tick, reliability: 1 })),
    );
    expect(townRatingView(state, 1).rating).toBe(100);
    const stopId = placeStop(state);
    const route = addTownRoute(state, stopId);
    const truck = addLoadedTruck(state, route.id, 'bread', 4);
    expect(runUntilUnloaded(state, truck)).toBe(true);

    const visits = getTownRatingProgress(state, 1).visits;
    expect(visits).toHaveLength(9);
    expect(visits[8].cargoId).toBe('bread');
    expect(visits[8].amount).toBe(4);
    expect(visits[8].reliability).toBeGreaterThanOrEqual(0);
    expect(visits[8].reliability).toBeLessThanOrEqual(1);
    expect(getTownDemandProgress(state, 1).stock.food).toBe(4);
    expect(getTownGrowthProgress(state, 1).supply.growthPoints).toBe(4);

    // Rating 100 gives threshold 6 on the live arrival. A second delivery of 2 bread
    // reaches 6 points and adds a building; the unrated threshold 8 would not.
    const afterLive = townRatingView(state, 1);
    expect(afterLive.rating).toBeGreaterThanOrEqual(97);
    expect(afterLive.growthPointsPerBuilding).toBe(6);
    const extra = deliverToTownStop(state, stopId, 'bread', 2, {
      minCoveredBuildings: 3,
    });
    expect(extra.demand.growthThreshold).toBe(6);
    expect(extra.demand.growth.buildingsAdded).toHaveLength(1);
    expect(state.towns[0].buildings).toHaveLength(4);
  });

  test('funded buildings action halves the live delivery growth threshold', () => {
    const unfunded = makeWorld(coveredThree());
    const unfundedStop = placeStop(unfunded);
    const unfundedResult = deliverToTownStop(unfunded, unfundedStop, 'bread', 4, {
      minCoveredBuildings: 3,
    });
    expect(unfundedResult.demand.growthThreshold).toBe(9);
    expect(unfundedResult.demand.growth.buildingsAdded).toEqual([]);

    const funded = makeWorld(coveredThree());
    const stopId = placeStop(funded);
    const actions = createActions(createSimContext(funded));
    const result = actions.fundTownBuildings(1);
    expect(result.ok).toBe(true);
    expect(isFundBuildingsActive(funded, 1)).toBe(true);
    const rating = townRatingView(funded, 1);
    expect(rating.growthPointsPerBuilding).toBe(4);
    const delivered = deliverToTownStop(funded, stopId, 'bread', 4, {
      minCoveredBuildings: 3,
    });
    expect(delivered.demand.growthThreshold).toBe(4);
    expect(delivered.demand.growth.buildingsAdded).toHaveLength(1);
    expect(funded.towns[0].buildings).toHaveLength(4);
  });

  test('plant trees and fund buildings are action seam actions with ledger and news', () => {
    const state = makeWorld(coveredThree());
    const actions = createActions(createSimContext(state));

    const trees = actions.plantTrees(1);
    expect(trees.ok).toBe(true);
    expect(state.money).toBe(50_000 - COSTS.plantTrees);
    expect(state.ledger).toHaveLength(1);
    expect(state.ledger[0]).toMatchObject({
      category: 'other_expense',
      amount: -COSTS.plantTrees,
      refId: 1,
    });
    expect(state.ledger[0].note).toContain('Planted trees');
    expect(townAuthorityView(state, 1).authorityRating).toBe(507);
    const treeNews = townNewsForTown(state, 1);
    expect(treeNews).toHaveLength(1);
    expect(treeNews[0].kind).toBe('rating');
    expect(treeNews[0].title).toContain('Trees planted');

    const funded = actions.fundTownBuildings(1);
    expect(funded.ok).toBe(true);
    expect(state.money).toBe(50_000 - COSTS.plantTrees - COSTS.fundTownBuildings);
    expect(state.ledger).toHaveLength(2);
    expect(state.ledger[1]).toMatchObject({
      category: 'other_expense',
      amount: -COSTS.fundTownBuildings,
      refId: 1,
    });
    expect(state.ledger[1].note).toContain('Funded town buildings');
    expect(getTownAuthorityProgress(state, 1).fundBuildingsDays).toBe(90);
    expect(isFundBuildingsActive(state, 1)).toBe(true);
    const news = townNewsForTown(state, 1);
    expect(news).toHaveLength(2);
    expect(news[0].kind).toBe('growth');
    expect(news[0].title).toContain('Buildings funded');
    expect(news[1].kind).toBe('rating');
    expect(getTownNews(state).items).toHaveLength(2);

    // Dispatch uses the same action seam for both actions.
    const dispatchState = makeWorld(coveredThree());
    const dispatchActions = createActions(createSimContext(dispatchState));
    expect(
      dispatchActions.dispatch({ type: 'plantTrees', payload: { townId: 1 } }).ok,
    ).toBe(true);
    expect(
      dispatchActions.dispatch({ type: 'fundTownBuildings', payload: { townId: 1 } }).ok,
    ).toBe(true);
    expect(townAuthorityView(dispatchState, 1).authorityRating).toBe(507);
    expect(isFundBuildingsActive(dispatchState, 1)).toBe(true);

    // Bad payloads, unknown towns and short money fail cleanly without side effects.
    expect(dispatchActions.plantTrees(0)).toEqual({
      ok: false,
      error: 'Town id must be a positive integer.',
    });
    expect(dispatchActions.fundTownBuildings(0)).toEqual({
      ok: false,
      error: 'Town id must be a positive integer.',
    });
    expect(dispatchActions.plantTrees(999)).toEqual({
      ok: false,
      error: 'Unknown town: 999.',
    });
    expect(dispatchActions.fundTownBuildings(999)).toEqual({
      ok: false,
      error: 'Unknown town: 999.',
    });
    expect(dispatchActions.dispatch({ type: 'plantTrees', payload: {} } as never)).toEqual({
      ok: false,
      error: 'Invalid payload for action: plantTrees.',
    });
    expect(dispatchActions.dispatch({ type: 'fundTownBuildings', payload: {} } as never)).toEqual({
      ok: false,
      error: 'Invalid payload for action: fundTownBuildings.',
    });

    const poor = makeWorld(coveredThree());
    const poorActions = createActions(createSimContext(poor));
    poor.money = COSTS.plantTrees - 1;
    const failedTrees = poorActions.plantTrees(1);
    expect(failedTrees.ok).toBe(false);
    expect(failedTrees.error).toContain('Not enough money');
    expect(poor.money).toBe(COSTS.plantTrees - 1);
    expect(poor.ledger).toHaveLength(0);
    expect(getTownAuthorityProgress(poor, 1).authorityRating).toBe(500);
    expect(townNewsForTown(poor, 1)).toEqual([]);

    poor.money = COSTS.fundTownBuildings - 1;
    const failedFund = poorActions.fundTownBuildings(1);
    expect(failedFund.ok).toBe(false);
    expect(failedFund.error).toContain('Not enough money');
    expect(poor.money).toBe(COSTS.fundTownBuildings - 1);
    expect(poor.ledger).toHaveLength(0);
    expect(getTownAuthorityProgress(poor, 1).fundBuildingsDays).toBe(0);
    expect(townNewsForTown(poor, 1)).toEqual([]);
  });

  test('a sparse town stop records no town service visit', () => {
    const state = makeWorld([TOWN_TILE, { x: 6, y: 7 }]);
    const stopId = placeStop(state);
    const route = addTownRoute(state, stopId);
    const truck = addLoadedTruck(state, route.id, 'bread', 4);
    const ctx = createSimContext(state);
    for (let i = 0; i < 40; i++) tickLiveFleet(ctx, null, false);
    expect(truck.units[0].cargo).toEqual({ typeId: 'bread', amount: 4 });
    expect(state.townRating).toBeUndefined();
    expect(state.townDemand).toBeUndefined();
  });
});
