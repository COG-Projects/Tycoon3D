import { describe, expect, test } from 'bun:test';
import {
  beginTruckRoadTick,
  createMachineStore,
  createTruckMovementHandler,
  tickVehicle,
} from '../../../src/sim/fleet/stateMachine';
import type { StateMachineWorld, StopInfo } from '../../../src/sim/fleet/stateMachine';
import { buyVehicle } from '../../../src/sim/fleet/actions';
import { addVehicle, createFleetState } from '../../../src/sim/fleet/state';
import type { VehicleState } from '../../../src/sim/fleet/types';
import { Simulation } from '../../../src/sim/simulation';
import { createRoutePlan } from '../../../src/sim/routes/plans';
import type { Route } from '../../../src/sim/routes/types';
import type { RoadSurface } from '../../../src/sim/roads/graph';
import type { OneWayState } from '../../../src/sim/roads/oneway';
import type { GameState, TileCoord } from '../../../src/sim/types';

function index(size: number, x: number, y: number): number {
  return y * size + x;
}

function row(size: number, y: number): TileCoord[] {
  const tiles: TileCoord[] = [];
  for (let x = 0; x < size; x++) tiles.push({ x, y });
  return tiles;
}

function coordinates(tiles: readonly TileCoord[]): string[] {
  return tiles.map((tile) => `${tile.x},${tile.y}`);
}

interface Scene {
  state: GameState;
  world: StateMachineWorld;
  roads: boolean[];
  heights: number[];
}

interface SceneOptions {
  water?: TileCoord[];
  steep?: TileCoord[];
  surfaces?: Array<{ x: number; y: number; surface: RoadSurface }>;
  oneWay?: OneWayState;
}

function makeScene(
  size: number,
  roadTiles: readonly TileCoord[],
  options: SceneOptions = {},
): Scene {
  const roads = new Array<boolean>(size * size).fill(false);
  for (const tile of roadTiles) roads[index(size, tile.x, tile.y)] = true;
  const heights = new Array<number>(size * size).fill(1);
  for (const tile of options.water ?? []) heights[index(size, tile.x, tile.y)] = 0;
  for (const tile of options.steep ?? []) heights[index(size, tile.x, tile.y)] = 4;
  const state = {
    mapSize: size,
    roads,
    heights,
    ...(options.surfaces
      ? {
          roadUpkeep: {
            version: 1,
            surfaces: options.surfaces.map((entry) => ({ ...entry })),
            lastMaintenanceDay: 0,
          },
        }
      : {}),
    ...(options.oneWay ? { oneWay: options.oneWay } : {}),
  } as unknown as GameState;
  const world: StateMachineWorld = {
    mapSize: size,
    roads,
    version: 0,
    data: { state },
  };
  return { state, world, roads, heights };
}

function stopAt(tile: TileCoord, id = 1): StopInfo {
  return { id, kind: 'truck_stop', tile: { ...tile }, entryTile: { ...tile } };
}

function vehicleAt(
  id: number,
  typeId: string,
  tile: TileCoord,
  path: readonly TileCoord[] = [],
  pathIndex = 0,
): VehicleState {
  return {
    id,
    typeId,
    transport: 'truck',
    tile: { ...tile },
    path: path.map((entry) => ({ ...entry })),
    pathIndex,
    progress: 0,
    status: 'driving',
  } as unknown as VehicleState;
}

function plan(
  handler: ReturnType<typeof createTruckMovementHandler>,
  vehicle: VehicleState,
  world: StateMachineWorld,
  stop: StopInfo,
  routeId = 1,
) {
  return handler.planLeg({
    vehicle,
    order: { id: 1 } as never,
    stop,
    route: { id: routeId } as unknown as Route,
    world,
  });
}

function usable(
  handler: ReturnType<typeof createTruckMovementHandler>,
  vehicle: VehicleState,
  world: StateMachineWorld,
  stop: StopInfo,
): boolean {
  return (
    handler.isPathUsable?.({
      vehicle,
      order: { id: 1 } as never,
      stop,
      route: { id: 1 } as unknown as Route,
      world,
    }) ?? true
  );
}

function drive(
  handler: ReturnType<typeof createTruckMovementHandler>,
  vehicle: VehicleState,
  world: StateMachineWorld,
  stop: StopInfo,
  ticksPerSecond = 1,
) {
  return handler.drive({
    vehicle,
    order: { id: 1 } as never,
    stop,
    route: { id: 1 } as unknown as Route,
    world,
    ticksPerSecond,
  });
}

describe('live truck road rules', () => {
  test('plans with surfaces and cache, and keeps the path across unrelated road edits', () => {
    const size = 7;
    const tiles = [...row(size, 0), ...row(size, 1)];
    const surfaces = row(size, 0).map((tile) => ({ ...tile, surface: 'highway' as const }));
    const { world } = makeScene(size, tiles, { surfaces });
    const handler = createTruckMovementHandler();
    const target = stopAt({ x: 6, y: 1 });

    const metro = vehicleAt(1, 'metro_van', { x: 0, y: 1 });
    const first = plan(handler, metro, world, target);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    // The fast metro van takes the highway detour along row 0.
    expect(coordinates(first.path)).toEqual([
      '0,1',
      '0,0',
      '1,0',
      '2,0',
      '3,0',
      '4,0',
      '5,0',
      '6,0',
      '6,1',
    ]);

    const before = handler.roadRuntime.planner.stats();
    const cached = plan(handler, metro, world, target);
    expect(cached.ok).toBe(true);
    const after = handler.roadRuntime.planner.stats();
    expect(after.hits).toBe(before.hits + 1);
    expect(after.replans).toBe(before.replans);

    // The small truck takes the direct dirt road along row 1.
    const small = vehicleAt(2, 'small_truck', { x: 0, y: 1 });
    const smallPlan = plan(handler, small, world, target);
    expect(smallPlan.ok).toBe(true);
    if (!smallPlan.ok) return;
    expect(coordinates(smallPlan.path)).toEqual([
      '0,1',
      '1,1',
      '2,1',
      '3,1',
      '4,1',
      '5,1',
      '6,1',
    ]);

    // Unrelated road edit far from the path bumps the graph version, but the current path
    // stays usable and no replan happens.
    const driving = vehicleAt(1, 'metro_van', first.path[1], first.path, 1);
    const versionBefore = handler.roadRuntime.graph.graphVersion;
    const plansBefore = handler.roadRuntime.planner.stats().replans;
    (world.roads as boolean[])[index(size, 2, 5)] = true;
    (world as { version: number }).version = 1;
    expect(usable(handler, driving, world, target)).toBe(true);
    expect(handler.roadRuntime.graph.graphVersion).toBeGreaterThan(versionBefore);
    expect(handler.roadRuntime.planner.stats().replans).toBe(plansBefore);
  });

  test('trucks share cached plans and free-flow traffic keeps the cache key stable', () => {
    const size = 6;
    const { world } = makeScene(size, row(size, 1));
    const handler = createTruckMovementHandler();
    const runtime = handler.roadRuntime;
    const target = stopAt({ x: 5, y: 1 });
    const firstTruck = vehicleAt(1, 'small_truck', { x: 0, y: 1 });
    const secondTruck = vehicleAt(2, 'small_truck', { x: 0, y: 1 });

    const first = plan(handler, firstTruck, world, target);
    expect(first.ok).toBe(true);
    const before = runtime.planner.stats();
    // A second truck at the same tile, of the same type and on the same order, hits the plan.
    const shared = plan(handler, secondTruck, world, target);
    expect(shared.ok).toBe(true);
    if (!shared.ok) return;
    const afterShared = runtime.planner.stats();
    expect(afterShared.hits).toBe(before.hits + 1);
    expect(afterShared.replans).toBe(before.replans);

    // One trip per tick is free flow: the cache key stays stable and the plan is not redone.
    beginTruckRoadTick(runtime, 1);
    runtime.congestion.recordTraffic(index(size, 1, 1), index(size, 2, 1), 1);
    const freeAgain = plan(handler, firstTruck, world, target);
    expect(freeAgain.ok).toBe(true);
    expect(coordinates(freeAgain.ok ? freeAgain.path : [])).toEqual(coordinates(shared.path));
    const afterFree = runtime.planner.stats();
    expect(afterFree.hits).toBe(afterShared.hits + 1);
    expect(afterFree.replans).toBe(afterShared.replans);

    // Busy traffic adds cost, so the planner replans with the congestion view.
    runtime.congestion.recordTraffic(index(size, 1, 1), index(size, 2, 1), 1);
    const busy = plan(handler, firstTruck, world, target);
    expect(busy.ok).toBe(true);
    expect(runtime.planner.stats().replans).toBe(afterFree.replans + 1);
  });

  test('switching worlds on one handler clears traffic and plans from the old world', () => {
    const size = 6;
    const firstWorld = makeScene(size, row(size, 1));
    const secondWorld = makeScene(size, row(size, 1));
    const handler = createTruckMovementHandler();
    const runtime = handler.roadRuntime;
    const target = stopAt({ x: 1, y: 1 });
    const firstTruck = vehicleAt(1, 'small_truck', { x: 0, y: 1 });
    const planned = plan(handler, firstTruck, firstWorld.world, target);
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;

    beginTruckRoadTick(runtime, 1);
    const mover = vehicleAt(1, 'small_truck', planned.path[0], planned.path, 0);
    expect(drive(handler, mover, firstWorld.world, target, 1).arrived).toBe(true);
    expect(runtime.flow.snapshot().totalTrips).toBe(1);
    expect(runtime.planner.stats().entries).toBe(1);

    // A different game state is a different world: old flow, congestion and plans are dropped.
    const secondTruck = vehicleAt(2, 'small_truck', { x: 0, y: 1 });
    const secondPlan = plan(handler, secondTruck, secondWorld.world, target);
    expect(secondPlan.ok).toBe(true);
    expect(runtime.flow.snapshot().totalTrips).toBe(0);
    expect(runtime.congestion.edges().length).toBe(0);
    expect(runtime.planner.stats().entries).toBe(1);
  });

  test('graph sync cache invalidates when roads, heights or upkeep are replaced', () => {
    const size = 7;
    const tiles = [...row(size, 0), ...row(size, 1)];
    const surfaces = row(size, 0).map((tile) => ({ ...tile, surface: 'highway' as const }));
    const { world, state } = makeScene(size, tiles, { surfaces });
    const handler = createTruckMovementHandler();
    const target = stopAt({ x: 6, y: 1 });
    const metro = vehicleAt(1, 'metro_van', { x: 0, y: 1 });

    const first = plan(handler, metro, world, target);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(coordinates(first.path)).toContain('3,0');

    // Replacing the road tile array with the same version still invalidates the sync cache.
    const graphVersionBefore = handler.roadRuntime.graph.graphVersion;
    const replacedRoads = [...(world.roads as boolean[])];
    replacedRoads[index(size, 0, 3)] = true;
    (world as { roads: readonly boolean[] }).roads = replacedRoads;
    const afterRoads = plan(handler, metro, world, target);
    expect(afterRoads.ok).toBe(true);
    expect(handler.roadRuntime.graph.graphVersion).toBeGreaterThan(graphVersionBefore);

    // Replacing roadUpkeep removes the highway surface and sends the van on the direct road.
    (state as { roadUpkeep: unknown }).roadUpkeep = { version: 1, surfaces: [], lastMaintenanceDay: 0 };
    const afterUpkeep = plan(handler, metro, world, target);
    expect(afterUpkeep.ok).toBe(true);
    if (!afterUpkeep.ok) return;
    expect(coordinates(afterUpkeep.path)).toEqual(['0,1', '1,1', '2,1', '3,1', '4,1', '5,1', '6,1']);

    // Replacing the heights array makes the middle tile steep, so a weak truck detours.
    const replacedHeights = new Array<number>(size * size).fill(1);
    replacedHeights[index(size, 3, 1)] = 4;
    (state as { heights: number[] }).heights = replacedHeights;
    const small = vehicleAt(2, 'small_truck', { x: 0, y: 1 });
    const detour = plan(handler, small, world, target);
    expect(detour.ok).toBe(true);
    if (!detour.ok) return;
    expect(coordinates(detour.path)).not.toContain('3,1');
    expect(coordinates(detour.path)).toContain('3,0');
  });

  test('graph sync is not cached when the world has no numeric version', () => {
    const size = 6;
    const { world } = makeScene(size, row(size, 1));
    (world as { version?: number }).version = undefined;
    const handler = createTruckMovementHandler();
    const target = stopAt({ x: 5, y: 1 });
    const truck = vehicleAt(1, 'small_truck', { x: 0, y: 1 });

    const first = plan(handler, truck, world, target);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const driving = vehicleAt(1, 'small_truck', first.path[0], first.path, 0);
    (world.roads as boolean[])[index(size, 3, 1)] = false;
    expect(usable(handler, driving, world, target)).toBe(false);
    (world.roads as boolean[])[index(size, 3, 1)] = true;
    expect(usable(handler, driving, world, target)).toBe(true);
  });

  test('one-way tiles route live trucks around and reject blocked paths', () => {
    const size = 7;
    const tiles = [...row(size, 1), ...row(size, 2), ...row(size, 3)];
    const oneWay: OneWayState = {
      version: 1,
      tiles: [{ x: 3, y: 2, direction: 'west' }],
      edges: [],
    };
    const { world } = makeScene(size, tiles, { oneWay });
    const handler = createTruckMovementHandler();
    const target = stopAt({ x: 6, y: 2 });
    const truck = vehicleAt(1, 'small_truck', { x: 0, y: 2 });

    const planned = plan(handler, truck, world, target);
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    const coords = coordinates(planned.path);
    expect(coords[0]).toBe('0,2');
    expect(coords[coords.length - 1]).toBe('6,2');
    expect(coords).not.toContain('3,2');
    expect(coords.includes('3,1') || coords.includes('3,3')).toBe(true);
    expect(planned.path.length).toBeGreaterThan(7);

    const direct = row(size, 2);
    const crossing = vehicleAt(1, 'small_truck', direct[0], direct, 0);
    expect(usable(handler, crossing, world, target)).toBe(false);

    const detour = vehicleAt(1, 'small_truck', planned.path[0], planned.path, 0);
    expect(usable(handler, detour, world, target)).toBe(true);
  });

  test('drives over roads on water with the legacy fallback and respects one-way marks', () => {
    const size = 5;
    const tiles = row(size, 2);
    const { world } = makeScene(size, tiles, { water: [{ x: 2, y: 2 }] });
    const handler = createTruckMovementHandler();
    const target = stopAt({ x: 4, y: 2 });
    const truck = vehicleAt(1, 'test_truck', { x: 0, y: 2 });

    const planned = plan(handler, truck, world, target);
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(coordinates(planned.path)).toEqual(['0,2', '1,2', '2,2', '3,2', '4,2']);

    const driving = vehicleAt(1, 'test_truck', planned.path[0], planned.path, 0);
    expect(usable(handler, driving, world, target)).toBe(true);

    // Drive across the water tile: the fallback path still advances one tile per tick.
    let current = driving;
    const visited: string[] = [];
    for (let i = 0; i < 4; i++) {
      const step = drive(handler, current, world, target, 1);
      visited.push(`${step.tile.x},${step.tile.y}`);
      current = vehicleAt(1, 'test_truck', step.tile, planned.path, step.pathIndex);
      (current as { progress: number }).progress = step.progress;
    }
    expect(visited).toEqual(['1,2', '2,2', '3,2', '4,2']);

    // A one-way tile still applies to the legacy fallback path.
    const blockedScene = makeScene(size, tiles, {
      water: [{ x: 2, y: 2 }],
      oneWay: { version: 1, tiles: [{ x: 2, y: 2, direction: 'west' }], edges: [] },
    });
    const blockedHandler = createTruckMovementHandler();
    const blocked = plan(blockedHandler, vehicleAt(1, 'test_truck', { x: 0, y: 2 }), blockedScene.world, target);
    expect(blocked.ok).toBe(false);
  });

  test('drives over roads on steep legacy terrain with the legacy fallback', () => {
    const size = 5;
    const tiles = row(size, 2);
    const { world } = makeScene(size, tiles, { steep: [{ x: 2, y: 2 }] });
    const handler = createTruckMovementHandler();
    const target = stopAt({ x: 4, y: 2 });
    const truck = vehicleAt(1, 'test_truck', { x: 0, y: 2 });

    const planned = plan(handler, truck, world, target);
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(coordinates(planned.path)).toEqual(['0,2', '1,2', '2,2', '3,2', '4,2']);

    const driving = vehicleAt(1, 'test_truck', planned.path[0], planned.path, 0);
    expect(usable(handler, driving, world, target)).toBe(true);
    const step = drive(handler, driving, world, target, 1);
    expect(step.tile).toEqual({ x: 1, y: 2 });
    expect(step.pathIndex).toBe(1);
  });

  test('steep legacy roads fall back for a weak truck while hill power chooses a legal detour', () => {
    // Detour around the steep edge: row 1 has a flat detour between (0,2) and (2,2).
    const size = 7;
    const tiles = [
      ...row(size, 1),
      { x: 0, y: 2 },
      { x: 1, y: 2 },
      { x: 2, y: 2 },
    ];
    const surfaces = row(size, 1).map((tile) => ({ ...tile, surface: 'highway' as const }));
    const { world } = makeScene(size, tiles, { surfaces, steep: [{ x: 1, y: 2 }] });
    const handler = createTruckMovementHandler();
    const target = stopAt({ x: 2, y: 2 });

    // The small truck (hill 2) cannot climb the height-4 tile, so it takes the flat detour.
    const small = vehicleAt(1, 'small_truck', { x: 0, y: 2 });
    const smallPlan = plan(handler, small, world, target);
    expect(smallPlan.ok).toBe(true);
    if (!smallPlan.ok) return;
    expect(coordinates(smallPlan.path)).not.toContain('1,2');
    expect(coordinates(smallPlan.path)).toContain('1,1');

    // The metro van (hill 4) can climb the steep tile and takes the direct path.
    const metro = vehicleAt(2, 'metro_van', { x: 0, y: 2 });
    const metroPlan = plan(handler, metro, world, target);
    expect(metroPlan.ok).toBe(true);
    if (!metroPlan.ok) return;
    expect(coordinates(metroPlan.path)).toEqual(['0,2', '1,2', '2,2']);

    // With no alternative road, a weak truck still falls back over the steep legacy tile.
    const onlySteep = makeScene(5, row(5, 2), { steep: [{ x: 2, y: 2 }] });
    const fallbackHandler = createTruckMovementHandler();
    const fallbackTarget = stopAt({ x: 4, y: 2 });
    const before = fallbackHandler.roadRuntime.planner.stats().misses;
    const fallback = plan(fallbackHandler, vehicleAt(1, 'small_truck', { x: 0, y: 2 }), onlySteep.world, fallbackTarget);
    expect(fallback.ok).toBe(true);
    if (!fallback.ok) return;
    expect(coordinates(fallback.path)).toEqual(['0,2', '1,2', '2,2', '3,2', '4,2']);
    expect(fallbackHandler.roadRuntime.planner.stats().misses).toBeGreaterThan(before);
    const driving = vehicleAt(1, 'small_truck', fallback.path[0], fallback.path, 0);
    expect(usable(fallbackHandler, driving, onlySteep.world, fallbackTarget)).toBe(true);
  });

  test('one-way edge marks route live trucks around and reject blocked paths', () => {
    const size = 4;
    const tiles = [...row(size, 0), ...row(size, 1)];
    const oneWay: OneWayState = {
      version: 1,
      tiles: [],
      edges: [{ from: { x: 1, y: 1 }, to: { x: 2, y: 1 }, direction: 'east' }],
    };
    const { world } = makeScene(size, tiles, { oneWay });
    const handler = createTruckMovementHandler();
    const target = stopAt({ x: 0, y: 1 });
    const truck = vehicleAt(1, 'small_truck', { x: 3, y: 1 });

    const planned = plan(handler, truck, world, target);
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(coordinates(planned.path)).toEqual(['3,1', '3,0', '2,0', '1,0', '0,0', '0,1']);

    const direct = [
      { x: 3, y: 1 },
      { x: 2, y: 1 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    const crossing = vehicleAt(1, 'small_truck', direct[0], direct, 0);
    expect(usable(handler, crossing, world, target)).toBe(false);
    const detour = vehicleAt(1, 'small_truck', planned.path[0], planned.path, 0);
    expect(usable(handler, detour, world, target)).toBe(true);
  });

  test('congestion on the direct route diverts a live truck and a new tick clears it', () => {
    const size = 5;
    const tiles = [...row(size, 0), ...row(size, 1)];
    const { world } = makeScene(size, tiles);
    const handler = createTruckMovementHandler();
    const runtime = handler.roadRuntime;
    const target = stopAt({ x: 4, y: 1 });
    const truck = vehicleAt(1, 'small_truck', { x: 0, y: 1 });

    const free = plan(handler, truck, world, target);
    expect(free.ok).toBe(true);
    if (!free.ok) return;
    expect(coordinates(free.path)).toEqual(['0,1', '1,1', '2,1', '3,1', '4,1']);

    beginTruckRoadTick(runtime, 5);
    for (let x = 0; x < 4; x++) runtime.congestion.recordTraffic(index(size, x, 1), index(size, x + 1, 1), 12);
    const jammed = plan(handler, truck, world, target);
    expect(jammed.ok).toBe(true);
    if (!jammed.ok) return;
    expect(coordinates(jammed.path)).toEqual(['0,1', '0,0', '1,0', '2,0', '3,0', '4,0', '4,1']);

    beginTruckRoadTick(runtime, 6);
    const cleared = plan(handler, truck, world, target);
    expect(cleared.ok).toBe(true);
    if (!cleared.ok) return;
    expect(coordinates(cleared.path)).toEqual(['0,1', '1,1', '2,1', '3,1', '4,1']);
  });

  test('the state machine keeps the current truck path when an unrelated road changes', () => {
    const size = 7;
    const { world, state } = makeScene(size, row(size, 1));
    const plannedRoute = createRoutePlan({
      id: 10,
      name: 'Straight line',
      transport: 'truck',
      orders: [{ id: 11, stopId: 1, tile: { x: 5, y: 1 } }],
    });
    const fleet = createFleetState();
    fleet.routes.push(plannedRoute);
    let nextId = 500;
    const truck = addVehicle(
      fleet,
      {
        name: 'Road-rule truck',
        transport: 'truck',
        typeId: 'small_truck',
        routeId: 10,
        tile: { x: 0, y: 1 },
        currentOrder: 0,
      },
      () => nextId++,
    );
    const machines = createMachineStore();
    const handler = createTruckMovementHandler();
    const stop = stopAt({ x: 5, y: 1 });
    const liveWorld: StateMachineWorld = {
      ...world,
      stops: [stop],
      data: { state },
    };
    const options = { handlers: { truck: handler } };

    tickVehicle(truck, fleet, machines, liveWorld, options);
    expect(truck.status).toBe('driving');
    const firstPath = truck.path.map((tile) => `${tile.x},${tile.y}`);
    expect(firstPath).toEqual(['0,1', '1,1', '2,1', '3,1', '4,1', '5,1']);
    const planCount = machines.get(truck.id)?.planCount ?? 0;
    expect(planCount).toBe(1);

    // Add an unrelated road tile and bump the world version: the current path stays.
    (world.roads as boolean[])[index(size, 2, 5)] = true;
    (liveWorld as { version: number }).version = 1;
    for (let i = 0; i < 6; i++) tickVehicle(truck, fleet, machines, liveWorld, options);
    expect(truck.path.map((tile) => `${tile.x},${tile.y}`)).toEqual(firstPath);
    expect(machines.get(truck.id)?.planCount).toBe(planCount);
    expect(handler.roadRuntime.flow.snapshot().totalTrips).toBeGreaterThan(0);
    expect(beginTruckRoadTick(handler.roadRuntime, Number.NaN)).toBeUndefined();
  });

  test('truck steps feed road flow and congestion and reset on a new tick', () => {
    const size = 5;
    const { world } = makeScene(size, row(size, 2));
    const handler = createTruckMovementHandler();
    const runtime = handler.roadRuntime;
    const target = stopAt({ x: 1, y: 2 });
    const truck = vehicleAt(1, 'test_truck', { x: 0, y: 2 });
    const planned = plan(handler, truck, world, target);
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;

    beginTruckRoadTick(runtime, 7);
    const fromIndex = index(size, 0, 2);
    const toIndex = index(size, 1, 2);
    expect(runtime.flow.getEdge(fromIndex, toIndex)).toBeNull();

    const mover = vehicleAt(1, 'test_truck', planned.path[0], planned.path, 0);
    const arrived = drive(handler, mover, world, target, 1);
    expect(arrived.arrived).toBe(true);
    expect(runtime.flow.getEdge(fromIndex, toIndex)?.count).toBe(1);
    expect(runtime.flow.snapshot().totalTrips).toBe(1);
    expect(runtime.congestion.getEdge(fromIndex, toIndex)?.count).toBe(1);

    // A second truck on the same edge in the same tick makes the edge busy.
    const second = drive(handler, mover, world, target, 1);
    expect(second.arrived).toBe(true);
    expect(runtime.flow.getEdge(fromIndex, toIndex)?.count).toBe(2);
    expect(runtime.congestion.getEdge(fromIndex, toIndex)?.count).toBe(2);
    expect(runtime.congestion.getEdge(fromIndex, toIndex)?.hint).toBe('busy');
    // Flow and congestion carry the same per-edge counts without a full flow reload.
    expect(runtime.flow.snapshot().totalTrips).toBe(2);
    expect(runtime.congestion.snapshot().totalTraffic).toBe(2);
    for (const edge of runtime.flow.edges()) {
      expect(runtime.congestion.getTraffic(edge.fromIndex, edge.toIndex)).toBe(edge.count);
      expect(runtime.congestion.getEdge(edge.fromIndex, edge.toIndex)?.count).toBe(edge.count);
    }

    beginTruckRoadTick(runtime, 8);
    expect(runtime.flow.getEdge(fromIndex, toIndex)).toBeNull();
    expect(runtime.congestion.getEdge(fromIndex, toIndex)).toBeNull();
    expect(runtime.flow.edges().length).toBe(0);
    expect(runtime.congestion.edges().length).toBe(0);
    expect(runtime.flow.tick).toBe(8);
  });

  test('the live simulation exposes its road runtime and clears truck flow each tick', () => {
    const sim = Simulation.newGame(31);
    const size = sim.state.mapSize;
    sim.state.money = 50_000_000;
    sim.state.nextId = Math.max(sim.state.nextId, 5000);
    sim.state.roads = new Array<boolean>(size * size).fill(false);
    for (let x = 0; x < size; x++) sim.state.roads[10 * size + x] = true;
    // Station orientation 0 has its road entry one tile north of the station tile.
    sim.state.roads[9 * size + 15] = true;
    sim.state.routes = [];
    sim.state.groups = [];
    sim.state.depots.push({ id: 1, tile: { x: 10, y: 10 }, orientation: 1 });
    sim.state.stations = [{ id: 2, tile: { x: 15, y: 10 }, orientation: 0, industryId: null, waiting: 0 } as never];
    sim.state.routes.push({
      id: 901,
      name: 'Flow line',
      transport: 'truck',
      orders: [
        {
          id: 801,
          stopId: 2,
          tile: { x: 15, y: 10 },
          target: 'stop',
          load: 'noLoad',
          status: 'active',
          ghostTicks: 0,
          waitTicks: 0,
          cargoId: null,
        },
      ],
      groupId: null,
    } as never);
    const bought = buyVehicle(sim.state, { transport: 'truck', typeId: 'small_truck', depotId: 1 });
    expect(bought.ok).toBe(true);
    const truck = sim.state.vehicles[sim.state.vehicles.length - 1] as VehicleState;
    truck.routeId = 901;
    truck.currentOrder = 0;

    const runtime = sim.liveFleetRuntime;
    expect(runtime.truckRoad).toBe(runtime.truckMovement.roadRuntime);
    let sawTrip = false;
    let clearedAfterTrip = false;
    let previousTile = `${truck.tile.x},${truck.tile.y}`;
    for (let i = 0; i < 80; i++) {
      sim.tick();
      const totalTrips = runtime.truckRoad.flow.snapshot().totalTrips;
      const currentTile = `${truck.tile.x},${truck.tile.y}`;
      if (totalTrips > 0) {
        expect(currentTile).not.toBe(previousTile);
        sawTrip = true;
      } else if (sawTrip && currentTile === previousTile) {
        clearedAfterTrip = true;
        break;
      }
      previousTile = currentTile;
    }
    expect(sawTrip).toBe(true);
    expect(clearedAfterTrip).toBe(true);
  });
});
