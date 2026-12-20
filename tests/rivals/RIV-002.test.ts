import { describe, expect, test } from 'bun:test';
import { COSTS } from '../../src/data/costs';
import { getIndustry } from '../../src/data/industries/catalog';
import { SETTINGS } from '../../src/data/settings';
import type { VehicleType } from '../../src/data/vehicles/types';
import { computeCatchment, stopServesIndustry, stopServesTown } from '../../src/sim/cargo/catchment';
import { calculatePayment } from '../../src/sim/cargo/payments';
import { createRecipeState, tickRecipeState } from '../../src/sim/cargo/recipes';
import { FLEET_VEHICLE_REGISTRY } from '../../src/sim/fleet/actions';
import type { RivalCompanyState } from '../../src/sim/rivals/company';
import {
  PLANNER_RULES,
  planRivalNetwork,
  type NetworkPlanResult,
  type PlannedRoute,
  type PlannedStop,
} from '../../src/sim/rivals/planner';
import type { GameState, IndustryState, TileCoord, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';
import { checkRoadBuild, checkStructureBuild } from '../../src/sim/world/slopes';

const DEFAULT_SIZE = 30;
const ROAD_Y = 10;
const MONEY = 100_000;

interface IndustrySpec {
  id?: number;
  typeId: string;
  x: number;
  y: number;
  tiles?: TileCoord[];
}

interface TownSpec {
  id?: number;
  name?: string;
  kind?: 'village' | 'town' | 'city';
  x: number;
  y: number;
  buildings?: TileCoord[];
}

interface WorldOptions {
  size?: number;
  heights?: number[];
  roads?: boolean[];
  industries?: IndustrySpec[];
  towns?: TownSpec[];
  money?: number;
}

function rectTiles(x: number, y: number, width = 2, height = 2): TileCoord[] {
  const tiles: TileCoord[] = [];
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) tiles.push({ x: x + dx, y: y + dy });
  }
  return tiles;
}

function makeWorld(options: WorldOptions = {}): GameState {
  const size = options.size ?? DEFAULT_SIZE;
  const heights = options.heights ?? new Array<number>(size * size).fill(1);
  const roads = options.roads ?? new Array<boolean>(size * size).fill(false);
  const industries: IndustryState[] = (options.industries ?? []).map((spec, index) => ({
    id: spec.id ?? index + 1,
    typeId: spec.typeId,
    tile: { x: spec.x, y: spec.y },
    rotation: 0,
    tiles: (spec.tiles ?? rectTiles(spec.x, spec.y)).map((tile) => ({ ...tile })),
    stock: 0,
    inputStock: 0,
  }));
  const towns: TownState[] = (options.towns ?? []).map((spec, index) => {
    const buildings = spec.buildings ?? [
      { x: spec.x, y: spec.y },
      { x: spec.x + 1, y: spec.y },
      { x: spec.x, y: spec.y + 1 },
    ];
    return {
      id: spec.id ?? index + 1,
      name: spec.name ?? `Town ${index + 1}`,
      kind: spec.kind ?? 'town',
      tile: { x: spec.x, y: spec.y },
      buildings: buildings.map((tile) => ({
        tile: { ...tile },
        variant: 0,
        floors: 1,
        rotation: 0,
      })),
    };
  });
  return {
    version: 9,
    seed: 1,
    mapSize: size,
    heights,
    roads,
    money: options.money ?? MONEY,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries,
    towns,
    depots: [],
    stations: [],
    truck: null,
    company: {
      id: 1,
      name: 'Tycoon Transport',
      cash: options.money ?? MONEY,
      debt: 0,
      stats: {},
    },
    vehicles: [],
    routes: [],
    groups: [],
    unlocks: createUnlockState(),
    ledger: [],
    recipes: {},
    consumerDemand: {},
  };
}

function roadsOnRow(
  size: number,
  y: number,
  segments: ReadonlyArray<readonly [number, number]> = [[0, size - 1]],
): boolean[] {
  const roads = new Array<boolean>(size * size).fill(false);
  for (const [from, to] of segments) {
    for (let x = from; x <= to; x++) roads[y * size + x] = true;
  }
  return roads;
}

function setHeightRect(
  heights: number[],
  size: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  height: number,
): void {
  for (let y = y1; y <= y2; y++) {
    for (let x = x1; x <= x2; x++) heights[y * size + x] = height;
  }
}

function makeRoadWorld(
  options: {
    size?: number;
    industries?: IndustrySpec[];
    towns?: TownSpec[];
    roadSegments?: ReadonlyArray<readonly [number, number]>;
    money?: number;
  } = {},
): GameState {
  const size = options.size ?? DEFAULT_SIZE;
  return makeWorld({
    size,
    roads: roadsOnRow(size, ROAD_Y, options.roadSegments),
    industries: options.industries,
    towns: options.towns,
    money: options.money,
  });
}

function expectRouteShape(plan: PlannedRoute): void {
  expect(plan.totalCost).toBe(plan.buildCost + plan.vehicleCost);
  expect(plan.loadPerTrip).toBeGreaterThanOrEqual(1);
  expect(plan.loadPerTrip).toBeLessThanOrEqual(plan.vehicle.capacity);
  expect(plan.loadPerTrip).toBeLessThanOrEqual(SETTINGS.stopCargoCap);
  expect(plan.roundTripDistanceTiles).toBeGreaterThanOrEqual(plan.distanceTiles);
  expect(plan.estimatedRevenuePerDay).toBeGreaterThan(0);
  expect(plan.estimatedProfitPerDay).toBeGreaterThanOrEqual(1);
  expect(plan.estimatedProfitPerDay).toBe(
    plan.estimatedRevenuePerDay - plan.estimatedRunningCostPerDay,
  );
  expect(plan.paybackDays).not.toBeNull();
  expect(plan.paybackDays as number).toBeGreaterThan(0);
  expect(plan.stops).toHaveLength(2);
  expect(plan.stops[0].role).toBe('pickup');
  expect(plan.stops[1].role).toBe('delivery');
  expect(plan.stops[0].servesTarget).toBe(true);
  expect(plan.stops[1].servesTarget).toBe(true);
}

function verifyStopServes(
  state: GameState,
  stop: PlannedStop,
  target: { kind: 'industry' | 'town'; id: number },
): void {
  const synthetic = {
    id: 0,
    kind: stop.kind,
    name: stop.name,
    tile: { ...stop.tile },
    orientation: stop.orientation,
    tiles: stop.tiles.map((tile) => ({ ...tile })),
    bays: stop.bays,
    industryId: stop.industryId,
  };
  const catchment = computeCatchment(synthetic, {
    mapSize: state.mapSize,
    roads: state.roads,
  });
  if (target.kind === 'industry') {
    const industry = state.industries.find((item) => item.id === target.id);
    expect(industry).toBeDefined();
    expect(stopServesIndustry(catchment, industry!)).toBe(true);
  } else {
    const town = state.towns.find((item) => item.id === target.id);
    expect(town).toBeDefined();
    expect(stopServesTown(catchment, town!)).toBe(true);
  }
}

function expectPathTiles(
  state: GameState,
  path: TileCoord[],
  predicate: (tile: TileCoord) => boolean,
): void {
  expect(path.length).toBeGreaterThanOrEqual(2);
  for (const tile of path) {
    expect(tile.x).toBeGreaterThanOrEqual(0);
    expect(tile.y).toBeGreaterThanOrEqual(0);
    expect(tile.x).toBeLessThan(state.mapSize);
    expect(tile.y).toBeLessThan(state.mapSize);
    expect(predicate(tile)).toBe(true);
  }
  for (let i = 1; i < path.length; i++) {
    const distance = Math.abs(path[i].x - path[i - 1].x) + Math.abs(path[i].y - path[i - 1].y);
    expect(distance).toBe(1);
  }
}

function skipFor(
  result: NetworkPlanResult,
  cargoId: string,
  destinationKind: 'industry' | 'town',
  destinationId: number,
) {
  return result.skipped.find(
    (item) =>
      item.cargoId === cargoId &&
      item.destination.kind === destinationKind &&
      item.destination.id === destinationId,
  );
}

function isWaterAdjacent(state: GameState, tile: TileCoord): boolean {
  for (const [dx, dy] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    const x = tile.x + dx;
    const y = tile.y + dy;
    if (x < 0 || y < 0 || x >= state.mapSize || y >= state.mapSize) continue;
    if (state.heights[y * state.mapSize + x] <= 0) return true;
  }
  return false;
}

function waterDepthAt(state: GameState, tile: TileCoord): number {
  let nearestLand = Infinity;
  for (let y = 0; y < state.mapSize; y++) {
    for (let x = 0; x < state.mapSize; x++) {
      if (state.heights[y * state.mapSize + x] <= 0) continue;
      const distance = Math.abs(x - tile.x) + Math.abs(y - tile.y);
      if (distance < nearestLand) nearestLand = distance;
    }
  }
  if (nearestLand <= 1) return 0;
  if (nearestLand === 2) return 1;
  return 2;
}

describe('RIV-002 AI network planner', () => {
  test('plans an industry-to-industry truck route on the road graph with catchment stops', () => {
    const state = makeRoadWorld({
      industries: [
        { typeId: 'farm', x: 2, y: 5 },
        { typeId: 'mill', x: 21, y: 5 },
      ],
    });
    const before = JSON.stringify(state);

    const result = planRivalNetwork(state, null, { modes: ['truck'] });

    expect(result.evaluatedLanes).toBe(1);
    expect(result.skipped).toHaveLength(0);
    expect(result.plans).toHaveLength(1);
    const plan = result.plans[0];
    expectRouteShape(plan);
    expect(plan.transport).toBe('truck');
    expect(plan.cargoId).toBe('grain');
    expect(plan.source).toMatchObject({ kind: 'industry', id: 1, name: 'Farm', typeId: 'farm' });
    expect(plan.destination).toMatchObject({
      kind: 'industry',
      id: 2,
      name: 'Grain Mill',
      typeId: 'mill',
    });
    expect(plan.availableUnitsPerDay).toBe(1.4);
    expect(plan.stops[0].kind).toBe('truck_stop');
    expect(plan.stops[1].kind).toBe('truck_stop');
    expect(plan.stops[0].roadConnected).toBe(true);
    expect(plan.stops[1].roadConnected).toBe(true);
    verifyStopServes(state, plan.stops[0], { kind: 'industry', id: 1 });
    verifyStopServes(state, plan.stops[1], { kind: 'industry', id: 2 });

    for (const stop of plan.stops) {
      expect(stop.routeTile.x).toBeGreaterThanOrEqual(0);
      expect(stop.routeTile.y).toBeGreaterThanOrEqual(0);
      expect(state.roads[stop.routeTile.y * state.mapSize + stop.routeTile.x]).toBe(true);
    }
    expectPathTiles(state, plan.path, (tile) => state.roads[tile.y * state.mapSize + tile.x]);
    expect(plan.path[0]).toEqual(plan.stops[0].routeTile);
    expect(plan.path[plan.path.length - 1]).toEqual(plan.stops[1].routeTile);
    expect(plan.distanceTiles).toBe(plan.path.length - 1);

    expect(plan.vehicle.transport).toBe('truck');
    expect(plan.vehicle.cargoClasses).toContain('bulk');
    expect(plan.vehicleCost).toBe(plan.vehicle.purchaseCost);
    expect(plan.vehicleCost).toBeGreaterThanOrEqual(3_000);
    expect(plan.buildCost).toBe(2 * COSTS.stationBuild);
    expect(plan.totalCost).toBe(plan.buildCost + plan.vehicleCost);
    expect(result.spent).toBe(plan.totalCost);
    expect(result.remainingBudget).toBe(result.budget - plan.totalCost);
    expect(result.budget).toBe(MONEY);
    expect(JSON.stringify(state)).toBe(before);

    const again = planRivalNetwork(state, null, { modes: ['truck'] });
    expect(again).toEqual(result);
  });

  test('chooses the more profitable compatible cargo lane to a town', () => {
    const state = makeRoadWorld({
      industries: [{ typeId: 'post_office', x: 2, y: 5 }],
      towns: [{ name: 'Postville', kind: 'town', x: 21, y: 5 }],
    });

    const result = planRivalNetwork(state, null, { modes: ['truck'], maxPlans: 1 });

    expect(result.evaluatedLanes).toBe(2);
    expect(result.plans).toHaveLength(1);
    const plan = result.plans[0];
    expectRouteShape(plan);
    expect(plan.cargoId).toBe('mail');
    expect(plan.transport).toBe('truck');
    expect(plan.source).toMatchObject({ kind: 'industry', typeId: 'post_office' });
    expect(plan.destination).toMatchObject({ kind: 'town', id: 1, name: 'Postville' });
    expect(plan.stops[0].kind).toBe('truck_stop');
    expect(plan.stops[1].kind).toBe('truck_stop');
    verifyStopServes(state, plan.stops[0], { kind: 'industry', id: 1 });
    verifyStopServes(state, plan.stops[1], { kind: 'town', id: 1 });
    expectPathTiles(state, plan.path, (tile) => state.roads[tile.y * state.mapSize + tile.x]);

    const parcels = skipFor(result, 'parcels', 'town', 1);
    expect(parcels).toBeDefined();
    expect(parcels!.reason).toBe('max_plans');
  });

  test('respects the company cash, explicit budget and reserve cash', () => {
    const state = makeRoadWorld({
      industries: [{ typeId: 'post_office', x: 2, y: 5 }],
      towns: [{ kind: 'town', x: 21, y: 5 }],
    });
    // Mail and parcels both use the city van: 2600 vehicle + 2 * 200 truck stops = 3000.
    const company = { cash: 2_999 } as RivalCompanyState;

    const fromCompany = planRivalNetwork(state, company, {
      modes: ['truck'],
      maxPlans: 2,
    });
    expect(fromCompany.budget).toBe(2_999);
    expect(fromCompany.plans).toHaveLength(0);
    expect(fromCompany.spent).toBe(0);
    expect(fromCompany.remainingBudget).toBe(2_999);
    expect(fromCompany.skipped).toHaveLength(2);
    for (const item of fromCompany.skipped) expect(item.reason).toBe('budget');

    const justEnough = planRivalNetwork(
      state,
      { cash: 3_000 } as RivalCompanyState,
      { modes: ['truck'], maxPlans: 2 },
    );
    expect(justEnough.plans).toHaveLength(1);
    expect(justEnough.plans[0].cargoId).toBe('mail');
    expect(justEnough.plans[0].vehicle.typeId).toBe('city_van');
    expect(justEnough.plans[0].totalCost).toBe(3_000);
    expect(justEnough.spent).toBe(3_000);
    expect(justEnough.remainingBudget).toBe(0);
    expect(justEnough.skipped).toHaveLength(1);
    expect(skipFor(justEnough, 'parcels', 'town', 1)!.reason).toBe('budget');

    const reserve = planRivalNetwork(state, null, {
      modes: ['truck'],
      budget: 4_600,
      reserveCash: 2_000,
      maxPlans: 1,
    });
    expect(reserve.budget).toBe(2_600);
    expect(reserve.plans).toHaveLength(0);
    expect(reserve.skipped[0].reason).toBe('budget');

    state.money = 2_999;
    const fromStateMoney = planRivalNetwork(state, null, { modes: ['truck'], maxPlans: 1 });
    expect(fromStateMoney.budget).toBe(2_999);
    expect(fromStateMoney.plans).toHaveLength(0);
    expect(fromStateMoney.skipped[0].reason).toBe('budget');
  });

  test('skips a lane with no road path when the road graph is disconnected', () => {
    const state = makeRoadWorld({
      industries: [
        { typeId: 'farm', x: 2, y: 5 },
        { typeId: 'mill', x: 23, y: 5 },
      ],
      roadSegments: [
        [0, 4],
        [22, 29],
      ],
    });

    const result = planRivalNetwork(state, null, { modes: ['truck'] });

    expect(result.evaluatedLanes).toBe(1);
    expect(result.plans).toHaveLength(0);
    expect(result.spent).toBe(0);
    expect(result.skipped).toHaveLength(1);
    const skipped = result.skipped[0];
    expect(skipped.cargoId).toBe('grain');
    expect(skipped.reason).toBe('no_path');
    expect(skipped.detail).toContain('No road path');
  });

  test('respects road grade limits on steep terrain', () => {
    const size = 26;
    const heights = new Array<number>(size * size).fill(1);
    setHeightRect(heights, size, 14, 0, size - 1, size - 1, 7);
    const state = makeWorld({
      size,
      heights,
      roads: roadsOnRow(size, ROAD_Y),
      industries: [
        { typeId: 'farm', x: 2, y: 5 },
        { typeId: 'mill', x: 17, y: 5 },
      ],
      money: 200_000,
    });

    const result = planRivalNetwork(state, null, { modes: ['truck', 'train'] });

    expect(result.evaluatedLanes).toBe(1);
    expect(result.plans).toHaveLength(0);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toBe('grade');
    expect(result.skipped[0].detail.toLowerCase()).toContain('hill power');
  });

  test('rejects a lane when no stop can be placed with a valid catchment', () => {
    const size = 16;
    const heights = new Array<number>(size * size).fill(0);
    setHeightRect(heights, size, 1, 1, 2, 2, 1);
    setHeightRect(heights, size, 11, 1, 12, 2, 1);
    const state = makeWorld({
      size,
      heights,
      industries: [{ typeId: 'bakery', x: 1, y: 1, tiles: rectTiles(1, 1) }],
      towns: [
        {
          kind: 'town',
          x: 11,
          y: 1,
          buildings: rectTiles(11, 1),
        },
      ],
    });

    const result = planRivalNetwork(state, null, { modes: ['truck', 'train', 'plane', 'boat'] });

    expect(result.evaluatedLanes).toBe(1);
    expect(result.plans).toHaveLength(0);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].cargoId).toBe('bread');
    expect(result.skipped[0].reason).toBe('catchment');
    expect(result.skipped[0].detail.toLowerCase()).toContain('catchment');
  });

  test('considers a profitable rail route when no road or water route exists', () => {
    const state = makeWorld({
      size: 30,
      industries: [
        { typeId: 'farm', x: 2, y: 5 },
        { typeId: 'mill', x: 21, y: 5 },
      ],
      money: 100_000,
    });

    const result = planRivalNetwork(state, null, { maxPlans: 1 });

    expect(result.plans).toHaveLength(1);
    const plan = result.plans[0];
    expectRouteShape(plan);
    expect(plan.transport).toBe('train');
    expect(plan.cargoId).toBe('grain');
    expect(plan.stops[0].kind).toBe('rail_station');
    expect(plan.stops[1].kind).toBe('rail_station');
    verifyStopServes(state, plan.stops[0], { kind: 'industry', id: 1 });
    verifyStopServes(state, plan.stops[1], { kind: 'industry', id: 2 });
    expect(plan.vehicle.unitTypeIds.length).toBeGreaterThanOrEqual(2);
    expect(plan.vehicle.hillPower).not.toBeNull();
    expectPathTiles(
      state,
      plan.path,
      (tile) => state.heights[tile.y * state.mapSize + tile.x] > 0,
    );
    expect(plan.path[0]).toEqual(plan.stops[0].routeTile);
    expect(plan.path[plan.path.length - 1]).toEqual(plan.stops[0].routeTile);
    expect(plan.path).toContainEqual(plan.stops[1].routeTile);
    expect(plan.roundTripDistanceTiles).toBe(2 * plan.distanceTiles);
    expect(plan.path.length - 1).toBe(plan.roundTripDistanceTiles);
    expect(plan.trackTiles).toBeGreaterThan(0);
    expect(plan.trackTiles).toBeLessThanOrEqual(plan.path.length - 1);
    for (const stop of plan.stops) {
      expect(stop.tiles).toHaveLength(3);
      for (const tile of stop.tiles) {
        expect(checkStructureBuild(state.heights, state.mapSize, tile.x, tile.y).ok).toBe(true);
      }
      const adjacent = stop.tiles.some(
        (tile) =>
          Math.abs(tile.x - stop.routeTile.x) + Math.abs(tile.y - stop.routeTile.y) === 1,
      );
      expect(adjacent).toBe(true);
    }
    const expectedTrack = plan.trackTiles * PLANNER_RULES.railTrackCostPerTile;
    expect(plan.buildCost).toBe(2 * PLANNER_RULES.railStationCost + expectedTrack);
    expect(plan.stops[0].buildCost).toBe(PLANNER_RULES.railStationCost);
    expect(plan.vehicle.unitTypeIds.length).toBeGreaterThanOrEqual(2);
    expect(plan.vehicleCost).toBe(plan.vehicle.purchaseCost);
    expect(plan.vehicleCost).toBeGreaterThanOrEqual(8_000);
    expect(plan.totalCost).toBeLessThanOrEqual(result.budget);
    expect(result.spent).toBe(plan.totalCost);
  });

  test('considers a profitable water route over a water depth channel', () => {
    const size = 26;
    const heights = new Array<number>(size * size).fill(1);
    for (let y = 0; y < size; y++) {
      for (let x = 9; x <= 15; x++) heights[y * size + x] = 0;
    }
    const state = makeWorld({
      size,
      heights,
      industries: [
        { typeId: 'quarry', x: 4, y: 5 },
        { typeId: 'steel_mill', x: 18, y: 5 },
      ],
      money: 100_000,
    });

    const result = planRivalNetwork(state, null, { maxPlans: 1 });

    expect(result.plans).toHaveLength(1);
    const plan = result.plans[0];
    expectRouteShape(plan);
    expect(plan.transport).toBe('boat');
    expect(plan.cargoId).toBe('stone');
    expect(plan.stops[0].kind).toBe('dock');
    expect(plan.stops[1].kind).toBe('dock');
    verifyStopServes(state, plan.stops[0], { kind: 'industry', id: 1 });
    verifyStopServes(state, plan.stops[1], { kind: 'industry', id: 2 });
    expect(plan.vehicle.draft).not.toBeNull();
    const draft = plan.vehicle.draft as number;
    expectPathTiles(state, plan.path, (tile) => {
      return state.heights[tile.y * state.mapSize + tile.x] <= 0;
    });
    expect(plan.path[0]).toEqual(plan.stops[0].routeTile);
    expect(plan.path[plan.path.length - 1]).toEqual(plan.stops[1].routeTile);
    expect(plan.distanceTiles).toBe(plan.path.length - 1);
    const dockCost = PLANNER_RULES.dockCosts[draft];
    expect(plan.buildCost).toBe(2 * dockCost);
    expect(plan.stops[0].buildCost).toBe(dockCost);
    expect(plan.vehicleCost).toBeLessThanOrEqual(48_000);
    expect(plan.totalCost).toBeLessThanOrEqual(result.budget);
  });

  test('considers a profitable air route where boats and trains cannot serve', () => {
    const size = 26;
    const heights = new Array<number>(size * size).fill(1);
    for (let y = 0; y < size; y++) {
      for (let x = 8; x <= 14; x++) heights[y * size + x] = 0;
    }
    const state = makeWorld({
      size,
      heights,
      industries: [{ typeId: 'post_office', x: 3, y: 5 }],
      towns: [
        {
          name: 'Airtown',
          kind: 'town',
          x: 19,
          y: 5,
          buildings: [
            { x: 19, y: 5 },
            { x: 20, y: 5 },
            { x: 19, y: 6 },
          ],
        },
      ],
      money: 200_000,
    });

    const result = planRivalNetwork(state, null, { maxPlans: 1 });

    expect(result.plans).toHaveLength(1);
    const plan = result.plans[0];
    expectRouteShape(plan);
    expect(plan.transport).toBe('plane');
    expect(plan.cargoId).toBe('mail');
    expect(plan.stops[0].kind).toBe('airport');
    expect(plan.stops[1].kind).toBe('airport');
    verifyStopServes(state, plan.stops[0], { kind: 'industry', id: 1 });
    verifyStopServes(state, plan.stops[1], { kind: 'town', id: 1 });
    expect(plan.vehicle.range).not.toBeNull();
    expect(plan.distanceTiles).toBeLessThanOrEqual(plan.vehicle.range as number);
    expect(plan.path).toHaveLength(2);
    expect(plan.path[0]).toEqual(plan.stops[0].routeTile);
    expect(plan.path[1]).toEqual(plan.stops[1].routeTile);
    const tier = plan.vehicle.minStopTier as number;
    const airportCost = PLANNER_RULES.airportCosts[tier];
    expect(plan.buildCost).toBe(2 * airportCost);
    expect(plan.stops[0].buildCost).toBe(airportCost);
    expect(plan.totalCost).toBeLessThanOrEqual(result.budget);
    const parcels = skipFor(result, 'parcels', 'town', 1);
    expect(parcels).toBeDefined();
    expect(parcels!.reason).toBe('max_plans');
  });

  test('compares all land modes and picks the mode with the highest daily profit', () => {
    const state = makeRoadWorld({
      industries: [{ typeId: 'bakery', x: 2, y: 5 }],
      towns: [{ kind: 'town', x: 21, y: 5 }],
    });
    const modes = ['truck', 'train', 'plane'] as const;
    const single = modes.map((mode) => {
      const result = planRivalNetwork(state, null, { modes: [mode], maxPlans: 1 });
      expect(result.plans).toHaveLength(1);
      expect(result.plans[0].estimatedProfitPerDay).toBeGreaterThan(0);
      return result.plans[0];
    });
    const best = [...single].sort((a, b) => b.estimatedProfitPerDay - a.estimatedProfitPerDay)[0];

    const result = planRivalNetwork(state, null, {
      modes,
      maxPlans: 1,
    });

    expect(result.plans).toHaveLength(1);
    const plan = result.plans[0];
    expectRouteShape(plan);
    expect(plan.transport).toBe(best.transport);
    expect(plan.estimatedProfitPerDay).toBeGreaterThanOrEqual(best.estimatedProfitPerDay);
    expect(plan.cargoId).toBe('bread');
    expect(plan.totalCost).toBe(plan.buildCost + plan.vehicleCost);
  });

  test('rejects feasible routes below the profit threshold', () => {
    const state = makeRoadWorld({
      industries: [{ typeId: 'bakery', x: 2, y: 5 }],
      towns: [{ kind: 'town', x: 21, y: 5 }],
    });

    const result = planRivalNetwork(state, null, {
      modes: ['plane'],
      maxPlans: 1,
      minProfitPerDay: 100_000,
    });

    expect(result.evaluatedLanes).toBe(1);
    expect(result.plans).toHaveLength(0);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toBe('unprofitable');
    expect(result.skipped[0].detail).toContain('below the minimum');
  });

  test('caps route load by source output storage and stop cargo limits for huge vehicles', () => {
    const size = 26;
    const heights = new Array<number>(size * size).fill(1);
    for (let y = 0; y < size; y++) {
      for (let x = 9; x <= 15; x++) heights[y * size + x] = 0;
    }
    const boatState = makeWorld({
      size,
      heights,
      industries: [
        { typeId: 'quarry', x: 4, y: 5 },
        { typeId: 'steel_mill', x: 18, y: 5 },
      ],
      money: 100_000,
    });
    const boatResult = planRivalNetwork(boatState, null, { modes: ['boat'], maxPlans: 1 });
    expect(boatResult.plans).toHaveLength(1);
    const boat = boatResult.plans[0];
    expectRouteShape(boat);
    expect(boat.transport).toBe('boat');
    expect(boat.vehicle.capacity).toBeGreaterThan(SETTINGS.stopCargoCap);
    expect(boat.loadPerTrip).toBe(
      Math.min(
        boat.vehicle.capacity,
        getIndustry('quarry').storage.outputCap,
        getIndustry('steel_mill').storage.inputCap,
        SETTINGS.stopCargoCap,
      ),
    );
    expect(boat.loadPerTrip).toBe(SETTINGS.stopCargoCap);
    expect(boat.loadPerTrip).toBeLessThan(boat.vehicle.capacity);
    const boatUnit = {
      id: boat.vehicle.typeId,
      transport: 'boat',
      speedTilesPerSec: boat.vehicle.speedTilesPerSec,
      cargoClasses: boat.vehicle.cargoClasses,
    } as unknown as VehicleType;
    const travelTicks = Math.ceil(
      (boat.distanceTiles / boat.vehicle.speedTilesPerSec) * SETTINGS.ticksPerSecond,
    );
    const roundTripTicks = 2 * travelTicks + 2 * PLANNER_RULES.boatDwellTicks;
    const cappedTrips = Math.min(
      SETTINGS.ticksPerDay / roundTripTicks,
      boat.availableUnitsPerDay / boat.loadPerTrip,
    );
    const cappedPayment = calculatePayment({
      cargoId: boat.cargoId,
      amount: boat.loadPerTrip,
      distanceTiles: boat.distanceTiles,
      tripTicks: travelTicks,
      vehicle: { transport: 'boat', unitTypes: [boatUnit] },
    }).payment;
    expect(boat.estimatedRevenuePerDay).toBe(Math.round(cappedPayment * cappedTrips));
    const fullPayment = calculatePayment({
      cargoId: boat.cargoId,
      amount: boat.vehicle.capacity,
      distanceTiles: boat.distanceTiles,
      tripTicks: travelTicks,
      vehicle: { transport: 'boat', unitTypes: [boatUnit] },
    }).payment;
    const fullTrips = Math.min(
      SETTINGS.ticksPerDay / roundTripTicks,
      boat.availableUnitsPerDay / boat.vehicle.capacity,
    );
    expect(boat.estimatedRevenuePerDay).toBeGreaterThan(
      Math.round(fullPayment * fullTrips),
    );

    const planeState = makeWorld({
      industries: [
        { typeId: 'steel_mill', x: 2, y: 5 },
        { typeId: 'machine_works', x: 21, y: 5 },
      ],
      money: 250_000,
    });
    const planeResult = planRivalNetwork(planeState, null, { modes: ['plane'], maxPlans: 1 });
    expect(planeResult.plans).toHaveLength(1);
    const plane = planeResult.plans[0];
    expectRouteShape(plane);
    expect(plane.transport).toBe('plane');
    expect(plane.cargoId).toBe('steel');
    expect(plane.loadPerTrip).toBe(
      Math.min(
        plane.vehicle.capacity,
        getIndustry('steel_mill').storage.outputCap,
        getIndustry('machine_works').storage.inputCap,
        SETTINGS.stopCargoCap,
      ),
    );
    expect(plane.loadPerTrip).toBe(SETTINGS.stopCargoCap);
    expect(plane.vehicle.typeId).not.toBe('sky_cruiser');
    expect(plane.vehicle.capacity).toBeGreaterThanOrEqual(plane.loadPerTrip);
    expect(plane.estimatedProfitPerDay).toBeGreaterThan(0);
  });

  test('rejects inland docks and accepts only water-adjacent dock footprints', () => {
    const inlandHeights = new Array<number>(28 * 28).fill(1);
    for (let y = 0; y < 28; y++) {
      for (let x = 22; x <= 27; x++) inlandHeights[y * 28 + x] = 0;
    }
    const inlandState = makeWorld({
      size: 28,
      heights: inlandHeights,
      industries: [
        { typeId: 'oil_well', x: 2, y: 5 },
        { typeId: 'refinery', x: 12, y: 5 },
      ],
      money: 100_000,
    });
    const inlandResult = planRivalNetwork(inlandState, null, { modes: ['boat'] });
    expect(inlandResult.evaluatedLanes).toBe(1);
    expect(inlandResult.plans).toHaveLength(0);
    expect(inlandResult.skipped).toHaveLength(1);
    expect(inlandResult.skipped[0].reason).toBe('placement');
    expect(inlandResult.skipped[0].detail.toLowerCase()).toContain('dock');

    const size = 26;
    const shoreHeights = new Array<number>(size * size).fill(1);
    for (let y = 0; y < size; y++) {
      for (let x = 9; x <= 15; x++) shoreHeights[y * size + x] = 0;
    }
    const shoreState = makeWorld({
      size,
      heights: shoreHeights,
      industries: [
        { typeId: 'oil_well', x: 3, y: 5 },
        { typeId: 'refinery', x: 18, y: 5 },
      ],
      money: 100_000,
    });
    const shoreResult = planRivalNetwork(shoreState, null, { modes: ['boat'], maxPlans: 1 });
    expect(shoreResult.plans).toHaveLength(1);
    const plan = shoreResult.plans[0];
    expectRouteShape(plan);
    expect(plan.transport).toBe('boat');
    expect(plan.vehicle.draft).toBe(1);
    const draft = plan.vehicle.draft as number;
    const sizeTiles = PLANNER_RULES.dockFootprintSizes[draft];
    expect(plan.buildCost).toBe(2 * PLANNER_RULES.dockCosts[draft]);
    for (const stop of plan.stops) {
      expect(stop.kind).toBe('dock');
      expect(stop.bays).toBe(PLANNER_RULES.dockBays[draft]);
      expect(stop.tiles).toHaveLength(sizeTiles * sizeTiles);
      for (const tile of stop.tiles) {
        expect(shoreState.heights[tile.y * shoreState.mapSize + tile.x]).toBeGreaterThan(0);
      }
      expect(stop.tiles.some((tile) => isWaterAdjacent(shoreState, tile))).toBe(true);
      expect(shoreState.heights[stop.routeTile.y * shoreState.mapSize + stop.routeTile.x]).toBeLessThanOrEqual(0);
      expect(waterDepthAt(shoreState, stop.routeTile)).toBeGreaterThanOrEqual(draft);
    }
  });

  test('rejects deep-draft docks in shallow water while allowing shallow-draft docks', () => {
    const size = 24;
    const heights = new Array<number>(size * size).fill(1);
    for (let y = 0; y < size; y++) {
      for (let x = 10; x <= 13; x++) heights[y * size + x] = 0;
    }
    const state = makeWorld({
      size,
      heights,
      industries: [
        { typeId: 'quarry', x: 5, y: 5 },
        { typeId: 'steel_mill', x: 16, y: 5 },
        { typeId: 'bakery', x: 5, y: 12 },
      ],
      towns: [{ kind: 'town', x: 16, y: 12 }],
      money: 200_000,
    });

    const result = planRivalNetwork(state, null, { modes: ['boat'], maxPlans: 1 });
    expect(result.evaluatedLanes).toBe(2);
    expect(result.plans).toHaveLength(1);
    const plan = result.plans[0];
    expect(plan.transport).toBe('boat');
    expect(plan.cargoId).toBe('stone');
    expect(plan.vehicle.draft).toBe(0);
    expectRouteShape(plan);
    const bread = skipFor(result, 'bread', 'town', 1);
    expect(bread).toBeDefined();
    expect(bread!.reason).toBe('placement');
    expect(bread!.detail.toLowerCase()).toContain('dock');
  });

  test('rejects unbuildable rail station and airport sites', () => {
    const size = 26;
    const rough = new Array<number>(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) rough[y * size + x] = (x + y) % 2 === 0 ? 1 : 3;
    }
    const railState = makeWorld({
      size,
      heights: [...rough],
      industries: [
        { typeId: 'farm', x: 2, y: 5 },
        { typeId: 'mill', x: 21, y: 5 },
      ],
      money: 100_000,
    });
    const railResult = planRivalNetwork(railState, null, { modes: ['train'] });
    expect(railResult.plans).toHaveLength(0);
    expect(railResult.skipped).toHaveLength(1);
    expect(railResult.skipped[0].reason).toBe('placement');
    expect(railResult.skipped[0].detail.toLowerCase()).toContain('rail station');

    const planeState = makeWorld({
      size,
      heights: [...rough],
      industries: [{ typeId: 'bakery', x: 3, y: 6 }],
      towns: [{ kind: 'town', x: 20, y: 6 }],
      money: 200_000,
    });
    const planeResult = planRivalNetwork(planeState, null, { modes: ['plane'] });
    expect(planeResult.plans).toHaveLength(0);
    expect(planeResult.skipped).toHaveLength(1);
    expect(planeResult.skipped[0].reason).toBe('placement');
    expect(planeResult.skipped[0].detail.toLowerCase()).toContain('airport');
  });

  test('rail plans include the return path and charge for all round-trip track tiles', () => {
    const size = 28;
    const heights = new Array<number>(size * size).fill(1);
    setHeightRect(heights, size, 15, 0, size - 1, size - 1, 7);
    const rampHeights = [2, 3, 4, 5, 6, 7];
    for (let i = 0; i < rampHeights.length; i++) heights[9 + i] = rampHeights[i];
    const state = makeWorld({
      size,
      heights,
      industries: [
        { typeId: 'farm', x: 2, y: 5 },
        { typeId: 'mill', x: 20, y: 5 },
      ],
      money: 300_000,
    });

    const result = planRivalNetwork(state, null, { modes: ['train'], maxPlans: 1 });
    expect(result.plans).toHaveLength(1);
    const plan = result.plans[0];
    expectRouteShape(plan);
    expect(plan.transport).toBe('train');
    expect(plan.cargoId).toBe('grain');
    expectPathTiles(
      state,
      plan.path,
      (tile) => state.heights[tile.y * state.mapSize + tile.x] > 0,
    );
    expect(plan.path[0]).toEqual(plan.stops[0].routeTile);
    expect(plan.path[plan.path.length - 1]).toEqual(plan.stops[0].routeTile);
    const deliveryIndex = plan.path.findIndex(
      (tile) => tile.x === plan.stops[1].routeTile.x && tile.y === plan.stops[1].routeTile.y,
    );
    expect(deliveryIndex).toBeGreaterThan(0);
    expect(plan.path.length - 1).toBe(plan.roundTripDistanceTiles);
    expect(plan.roundTripDistanceTiles).toBeLessThan(2 * plan.distanceTiles);
    const outboundTiles = new Set(
      plan.path.slice(0, deliveryIndex + 1).map((tile) => `${tile.x},${tile.y}`),
    );
    const uniquePathTiles = new Set(plan.path.map((tile) => `${tile.x},${tile.y}`));
    expect(plan.trackTiles).toBe(uniquePathTiles.size);
    expect(plan.trackTiles).toBeGreaterThan(outboundTiles.size);
    expect(plan.trackTiles).toBeLessThan(plan.path.length);
    expect(plan.buildCost).toBe(
      2 * PLANNER_RULES.railStationCost +
        plan.trackTiles * PLANNER_RULES.railTrackCostPerTile,
    );
    for (const stop of plan.stops) {
      expect(stop.tiles).toHaveLength(3);
      for (const tile of stop.tiles) {
        expect(checkStructureBuild(state.heights, state.mapSize, tile.x, tile.y).ok).toBe(true);
      }
    }
  });

  test('compares train, boat and plane when all three modes are feasible', () => {
    const size = 30;
    const heights = new Array<number>(size * size).fill(1);
    for (let y = 8; y <= 14; y++) {
      for (let x = 0; x <= 23; x++) heights[y * size + x] = 0;
    }
    const state = makeWorld({
      size,
      heights,
      industries: [{ typeId: 'bakery', x: 4, y: 3 }],
      towns: [
        {
          name: 'Bridge Town',
          kind: 'town',
          x: 4,
          y: 19,
          buildings: [
            { x: 4, y: 19 },
            { x: 5, y: 19 },
            { x: 4, y: 20 },
          ],
        },
      ],
      money: 250_000,
    });
    const modes = ['train', 'boat', 'plane'] as const;
    const single = modes.map((mode) => {
      const result = planRivalNetwork(state, null, { modes: [mode], maxPlans: 1, budget: 250_000 });
      expect(result.plans).toHaveLength(1);
      const plan = result.plans[0];
      expect(plan.transport).toBe(mode);
      expect(plan.cargoId).toBe('bread');
      expect(plan.estimatedProfitPerDay).toBeGreaterThan(0);
      expectRouteShape(plan);
      for (const stop of plan.stops) {
        for (const tile of stop.tiles) {
          expect(state.heights[tile.y * state.mapSize + tile.x]).toBeGreaterThan(0);
        }
      }
      return plan;
    });
    const byMode = new Map(single.map((plan) => [plan.transport, plan]));
    const train = byMode.get('train')!;
    const boat = byMode.get('boat')!;
    const plane = byMode.get('plane')!;
    expect(train.stops.every((stop) => stop.kind === 'rail_station')).toBe(true);
    expect(train.stops.every((stop) => stop.tiles.length === 3)).toBe(true);
    expect(
      train.stops.every((stop) =>
        stop.tiles.every((tile) =>
          checkStructureBuild(state.heights, state.mapSize, tile.x, tile.y).ok,
        ),
      ),
    ).toBe(true);
    expect(boat.stops.every((stop) => stop.kind === 'dock')).toBe(true);
    expect(boat.vehicle.draft).toBe(2);
    expect(boat.stops.every((stop) => stop.tiles.length === 9)).toBe(true);
    expect(boat.stops.every((stop) => stop.bays === 4)).toBe(true);
    for (const stop of boat.stops) {
      expect(stop.tiles.some((tile) => isWaterAdjacent(state, tile))).toBe(true);
      expect(waterDepthAt(state, stop.routeTile)).toBeGreaterThanOrEqual(2);
    }
    expect(boat.buildCost).toBe(2 * PLANNER_RULES.dockCosts[2]);
    expect(plane.stops.every((stop) => stop.kind === 'airport')).toBe(true);
    expect(
      plane.stops.every((stop) =>
        stop.tiles.every((tile) => checkRoadBuild(state.heights, state.mapSize, tile.x, tile.y).ok),
      ),
    ).toBe(true);
    const best = [...single].sort(
      (a, b) => b.estimatedProfitPerDay - a.estimatedProfitPerDay,
    )[0];

    const all = planRivalNetwork(state, null, { modes, maxPlans: 1, budget: 250_000 });
    expect(all.plans).toHaveLength(1);
    expect(all.plans[0].transport).toBe(best.transport);
    expect(all.plans[0].estimatedProfitPerDay).toBeGreaterThanOrEqual(
      best.estimatedProfitPerDay,
    );
  });

  test('rejects plane routes beyond the aircraft range limit', () => {
    // Use a lane longer than the 340-tile range of the longest-range real plane (e_jumbo).
    const size = 400;
    const state = makeWorld({
      size,
      industries: [{ typeId: 'bakery', x: 4, y: 5 }],
      towns: [
        {
          kind: 'town',
          x: 391,
          y: 5,
          buildings: [
            { x: 391, y: 5 },
            { x: 392, y: 5 },
            { x: 391, y: 6 },
          ],
        },
      ],
      money: 1_000_000,
    });

    const result = planRivalNetwork(state, null, { modes: ['plane'], maxPlans: 1 });
    expect(result.evaluatedLanes).toBe(1);
    expect(result.plans).toHaveLength(0);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].cargoId).toBe('bread');
    expect(result.skipped[0].reason).toBe('range');
    expect(result.skipped[0].detail).toContain('range');
  });

  test('route profit estimate matches a simulated route cycle', () => {
    const state = makeRoadWorld({
      industries: [{ typeId: 'dairy', x: 2, y: 5 }],
      towns: [{ name: 'Cycle Town', kind: 'town', x: 21, y: 5 }],
    });
    const result = planRivalNetwork(state, null, { modes: ['truck'], maxPlans: 1 });
    expect(result.plans).toHaveLength(1);
    const plan = result.plans[0];
    expectRouteShape(plan);
    expect(plan.transport).toBe('truck');
    expect(plan.cargoId).toBe('milk');

    const occupiedTiles = new Set<string>();
    for (const industry of state.industries) {
      for (const tile of industry.tiles) occupiedTiles.add(`${tile.x},${tile.y}`);
    }
    for (const town of state.towns) {
      for (const building of town.buildings ?? []) {
        occupiedTiles.add(`${building.tile.x},${building.tile.y}`);
      }
    }
    for (const stop of plan.stops) {
      const index = stop.tile.y * state.mapSize + stop.tile.x;
      expect(state.heights[index]).toBeGreaterThan(0);
      expect(state.roads[index]).toBe(false);
      expect(occupiedTiles.has(`${stop.tile.x},${stop.tile.y}`)).toBe(false);
      expect(state.roads[stop.routeTile.y * state.mapSize + stop.routeTile.x]).toBe(true);
    }

    const sourceDef = getIndustry('dairy');
    const truckType = FLEET_VEHICLE_REGISTRY.byId.get(plan.vehicle.typeId);
    expect(truckType).toBeDefined();
    if (!truckType || truckType.transport !== 'truck') throw new Error('Expected a truck type.');
    const loadLimit = Math.min(
      plan.vehicle.capacity,
      sourceDef.storage.outputCap,
      SETTINGS.stopCargoCap,
    );
    expect(plan.loadPerTrip).toBe(loadLimit);
    const travelTicks = Math.max(
      1,
      Math.ceil((plan.distanceTiles / truckType.speedTilesPerSec) * SETTINGS.ticksPerSecond),
    );
    const dwellTicks = SETTINGS.stationDwellTicks;
    const warmupDays = 200;
    const measureDays = 600;
    const totalTicks = (warmupDays + measureDays) * SETTINGS.ticksPerDay;
    const measureFromTick = warmupDays * SETTINGS.ticksPerDay;
    const recipeState = createRecipeState('dairy');
    const cargoId = plan.cargoId;
    let waiting = 0;
    let cargo = 0;
    let tripTicks = 0;
    let timer = 0;
    let status: 'atSource' | 'dwellSource' | 'outbound' | 'dwellDest' | 'return' = 'atSource';
    let measuredRevenue = 0;
    let measuredRunning = 0;
    let deliveries = 0;

    for (let tick = 0; tick < totalTicks; tick++) {
      tickRecipeState(recipeState);
      const sourceStock = Math.floor(recipeState.stock[cargoId] ?? 0);
      const moved = Math.max(0, Math.min(SETTINGS.stopCargoCap - waiting, sourceStock));
      if (moved > 0) {
        waiting += moved;
        recipeState.stock[cargoId] = sourceStock - moved;
      }
      if (tick >= measureFromTick) {
        measuredRunning += truckType.runningCostPerDay / SETTINGS.ticksPerDay;
      }
      if (status === 'return') {
        timer--;
        if (timer <= 0) status = 'atSource';
      }
      if (status === 'atSource' && waiting >= loadLimit) {
        waiting -= loadLimit;
        cargo = loadLimit;
        tripTicks = 0;
        status = 'dwellSource';
        timer = dwellTicks;
      }
      if (status === 'dwellSource') {
        tripTicks++;
        timer--;
        if (timer <= 0) {
          status = 'outbound';
          timer = travelTicks;
        }
      } else if (status === 'outbound') {
        tripTicks++;
        timer--;
        if (timer <= 0) {
          const payment = calculatePayment({
            cargoId: plan.cargoId,
            amount: cargo,
            distanceTiles: plan.distanceTiles,
            tripTicks,
            vehicle: { transport: 'truck', unitTypes: [truckType] },
          }).payment;
          if (tick >= measureFromTick) {
            measuredRevenue += payment;
            deliveries++;
          }
          cargo = 0;
          status = 'dwellDest';
          timer = dwellTicks;
        }
      } else if (status === 'dwellDest') {
        timer--;
        if (timer <= 0) {
          status = 'return';
          timer = travelTicks;
        }
      }
    }

    expect(deliveries).toBeGreaterThan(0);
    const simulatedProfitPerDay = (measuredRevenue - measuredRunning) / measureDays;
    const tolerance = Math.max(3, Math.abs(plan.estimatedProfitPerDay) * 0.03);
    expect(Math.abs(simulatedProfitPerDay - plan.estimatedProfitPerDay)).toBeLessThanOrEqual(
      tolerance,
    );
  });
});
