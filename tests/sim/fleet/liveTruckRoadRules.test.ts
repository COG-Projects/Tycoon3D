import { describe, expect, test } from 'bun:test';
import { createSimContext } from '../../../src/sim/core/state';
import { collectLiveStops, tickLiveFleet } from '../../../src/sim/fleet/liveTick';
import { addVehicle, getFleetFromGameState } from '../../../src/sim/fleet/state';
import {
  createTruckMovementHandler,
  type StateMachineWorld,
} from '../../../src/sim/fleet/stateMachine';
import { markOneWayTile, readOneWayState } from '../../../src/sim/roads/oneway';
import type { Route, RouteOrder } from '../../../src/sim/routes/types';
import type { GameState, TileCoord } from '../../../src/sim/types';
import { createUnlockState } from '../../../src/sim/unlocks/registry';

const SIZE = 12;

function indexOf(x: number, y: number): number {
  return y * SIZE + x;
}

function makeState(roadTiles: TileCoord[], heights = new Array<number>(SIZE * SIZE).fill(1)): GameState {
  const roads = new Array<boolean>(SIZE * SIZE).fill(false);
  for (const tile of roadTiles) roads[indexOf(tile.x, tile.y)] = true;
  return {
    version: 1,
    seed: 1,
    mapSize: SIZE,
    heights,
    roads,
    money: 50_000,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries: [],
    towns: [],
    depots: [],
    stations: [
      { id: 7, tile: { x: 9, y: 2 }, orientation: 0, industryId: null, waiting: 0 },
    ],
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

function addRoute(state: GameState, stopTile: TileCoord): Route {
  const order: RouteOrder = {
    id: state.nextId++,
    stopId: 7,
    tile: { ...stopTile },
    load: 'noLoad',
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  };
  const route: Route = {
    id: state.nextId++,
    name: 'Live road line',
    transport: 'truck',
    orders: [order],
    groupId: null,
  };
  state.routes.push(route);
  return route;
}

function addTruck(state: GameState, route: Route, tile: TileCoord) {
  return addVehicle(
    getFleetFromGameState(state),
    {
      name: 'Road Rules Truck',
      transport: 'truck',
      typeId: 'small_truck',
      tile: { ...tile },
      routeId: route.id,
      currentOrder: 0,
      status: 'idle',
      units: [{ typeId: 'small_truck' }],
    },
    () => state.nextId++,
  );
}

function horizontal(fromX: number, toX: number, y: number): TileCoord[] {
  const tiles: TileCoord[] = [];
  for (let x = fromX; x <= toX; x++) tiles.push({ x, y });
  return tiles;
}

function liveWorld(state: GameState, ctx: ReturnType<typeof createSimContext>): StateMachineWorld {
  const runtime = ctx.fleet!;
  const stops = collectLiveStops(state);
  return {
    mapSize: state.mapSize,
    roads: state.roads,
    stops: stops.definitions,
    version: ctx.graphVersion,
    data: {
      state,
      roadRules: {
        graph: runtime.roadGraph!,
        planner: runtime.roadPlanner,
        oneWay: readOneWayState(state),
        congestion: runtime.roadCongestion,
        flow: runtime.roadFlow,
      },
    },
  };
}

describe('RD-037 live truck road rules', () => {
  test('live truck plans with the path cache and keeps its leg across an unrelated road edit', () => {
    const state = makeState(horizontal(1, 9, 1));
    const route = addRoute(state, { x: 9, y: 2 });
    const truck = addTruck(state, route, { x: 1, y: 1 });
    const ctx = createSimContext(state);
    tickLiveFleet(ctx, null, false);

    const runtime = ctx.fleet!;
    const machine = runtime.machines.get(truck.id)!;
    expect(truck.status).toBe('driving');
    expect(machine.planCount).toBe(1);
    expect(truck.path).toEqual(horizontal(1, 9, 1));
    expect(runtime.roadGraph).not.toBeNull();
    expect(runtime.roadPlanner.stats().misses).toBeGreaterThanOrEqual(1);

    // Calling the live handler again for the same leg hits the RD-036 path cache.
    const stops = collectLiveStops(state);
    const stop = stops.infos.find((info) => info.id === 7)!;
    const world = liveWorld(state, ctx);
    const handler = createTruckMovementHandler();
    const first = handler.planLeg({ vehicle: truck, order: route.orders[0]!, stop, route, world });
    const second = handler.planLeg({ vehicle: truck, order: route.orders[0]!, stop, route, world });
    expect(first.ok).toBe(true);
    expect(second).toEqual(first);
    expect(runtime.roadPlanner.stats().hits).toBeGreaterThanOrEqual(1);

    // An unrelated road edit bumps the version. The remaining path is still usable, so the
    // machine keeps the leg and does not call planLeg again.
    const pathBefore = truck.path.map((tile) => ({ ...tile }));
    state.roads[indexOf(2, 4)] = true;
    ctx.graphVersion += 1;
    ctx.roadVersion += 1;
    tickLiveFleet(ctx, null, false);
    expect(runtime.roadGraphVersion).toBe(ctx.graphVersion);
    expect(machine.planCount).toBe(1);
    expect(truck.path).toEqual(pathBefore);
  });

  test('a one-way tile edit replans a live truck and the new path obeys the one-way rule', () => {
    const roadTiles = [
      ...horizontal(1, 9, 1),
      ...horizontal(3, 9, 2),
      { x: 3, y: 2 },
      { x: 9, y: 2 },
    ];
    // Keep the station tile clear of roads: use a second station entry at (9,1).
    const state = makeState(roadTiles);
    const route = addRoute(state, { x: 9, y: 2 });
    const truck = addTruck(state, route, { x: 1, y: 1 });
    const ctx = createSimContext(state);
    tickLiveFleet(ctx, null, false);

    const runtime = ctx.fleet!;
    const machine = runtime.machines.get(truck.id)!;
    expect(machine.planCount).toBe(1);
    expect(truck.path).toContainEqual({ x: 5, y: 1 });

    expect(markOneWayTile(state, 5, 1, 'west')).toEqual({ ok: true });
    tickLiveFleet(ctx, null, false);

    expect(machine.planCount).toBe(2);
    expect(truck.status).toBe('driving');
    expect(truck.path).not.toContainEqual({ x: 5, y: 1 });
    expect(truck.path).toContainEqual({ x: 5, y: 2 });
    expect(truck.path[0]).toEqual({ ...truck.tile });
  });

  test('live truck hill power avoids a steep direct edge and takes a flat detour', () => {
    const heights = new Array<number>(SIZE * SIZE).fill(1);
    heights[indexOf(3, 1)] = 4; // climb grade 3 from (2,1) to (3,1); small_truck hill is 2.
    const roadTiles = [
      ...horizontal(1, 5, 1),
      ...horizontal(2, 4, 2),
      { x: 2, y: 2 },
      { x: 4, y: 2 },
    ];
    const state = makeState(roadTiles, heights);
    // Move the stop entry to (5,1): station tile (5,2) is clear of the detour.
    state.stations = [{ id: 7, tile: { x: 5, y: 2 }, orientation: 0, industryId: null, waiting: 0 }];
    const route = addRoute(state, { x: 5, y: 2 });
    const truck = addTruck(state, route, { x: 1, y: 1 });
    const ctx = createSimContext(state);
    tickLiveFleet(ctx, null, false);

    expect(truck.status).toBe('driving');
    expect(truck.path).toContainEqual({ x: 3, y: 2 });
    expect(truck.path).not.toContainEqual({ x: 3, y: 1 });
  });

  test('live truck tile steps feed road flow and the congestion model', () => {
    const state = makeState(horizontal(1, 9, 1));
    const route = addRoute(state, { x: 9, y: 2 });
    const truck = addTruck(state, route, { x: 1, y: 1 });
    const ctx = createSimContext(state);
    const runtime = ctx.fleet!;

    let moved = false;
    for (let i = 0; i < 30; i++) {
      tickLiveFleet(ctx, null, false);
      if (truck.tile.x > 1) {
        moved = true;
        break;
      }
    }
    expect(moved).toBe(true);

    const from = indexOf(1, 1);
    const to = indexOf(2, 1);
    expect(runtime.roadFlow.getCount(from, to)).toBeGreaterThanOrEqual(1);
    expect(runtime.roadFlow.snapshot().totalTrips).toBeGreaterThanOrEqual(1);
    const congestion = runtime.roadCongestion.getEdge(from, to);
    expect(congestion).not.toBeNull();
    expect(congestion?.count).toBeGreaterThanOrEqual(1);
  });
});
