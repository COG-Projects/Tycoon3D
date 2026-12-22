import { describe, expect, test } from 'bun:test';
import { STAGE1_VEHICLE_TYPES } from '../../../src/data/vehicles/stage1';
import type { VehicleType } from '../../../src/data/vehicles/types';
import { createCongestionModel } from '../../../src/sim/roads/congestion';
import {
  createRoadGraph,
  type RoadSurface,
} from '../../../src/sim/roads/graph';
import type { OneWayState } from '../../../src/sim/roads/oneway';
import { createTruckRoadPlanner } from '../../../src/sim/roads/pathCache';
import { getSurfaceSpeed } from '../../../src/sim/roads/surfaces';
import type { TileCoord } from '../../../src/sim/types';

function index(size: number, x: number, y: number): number {
  return y * size + x;
}

function truck(id: string): VehicleType {
  const type = STAGE1_VEHICLE_TYPES.find((candidate) => candidate.id === id);
  if (!type) throw new Error(`Missing truck ${id}.`);
  return type;
}

function makeGraph(
  size: number,
  tiles: Array<[number, number]>,
  options: {
    heights?: number[];
    surface?: RoadSurface | ((tileIndex: number) => RoadSurface);
  } = {},
): {
  graph: ReturnType<typeof createRoadGraph>;
  roads: boolean[];
  heights: number[];
  host: { state: { mapSize: number; heights: number[]; roads: boolean[] }; graphVersion: number };
} {
  const roads = new Array<boolean>(size * size).fill(false);
  for (const [x, y] of tiles) roads[index(size, x, y)] = true;
  const heights = options.heights ?? new Array<number>(size * size).fill(1);
  const state = { mapSize: size, heights, roads };
  const host = { state, graphVersion: 0 };
  const graph = createRoadGraph(
    host,
    options.surface === undefined ? {} : { surface: options.surface },
  );
  return { graph, roads, heights, host };
}

function coords(path: { path: readonly TileCoord[] } | null): string[] {
  return (path?.path ?? []).map((tile) => `${tile.x},${tile.y}`);
}

describe('RD-036 truck road rule planner', () => {
  test('plans with truck hill power and surface cost, reuses cache and replans on graph changes', () => {
    const size = 7;
    const topRow: Array<[number, number]> = [];
    for (let x = 0; x < size; x++) topRow.push([x, 0]);
    const bottomRow: Array<[number, number]> = [];
    for (let x = 0; x < size; x++) bottomRow.push([x, 1]);
    const built = makeGraph(size, [...topRow, ...bottomRow], {
      // Top row is fast highway; bottom row is slow dirt.
      surface: (tileIndex) => (tileIndex < size ? 'highway' : 'dirt'),
    });
    const { graph, host } = built;
    const planner = createTruckRoadPlanner();
    const small = truck('small_truck'); // speed 2.2, hill 2
    const metro = truck('metro_van'); // speed 3.4, hill 4
    const from = { x: 0, y: 1 };
    const to = { x: 6, y: 1 };

    const metroRequest = {
      routeId: 'metro',
      graph,
      from,
      to,
      vehicleType: metro,
    };
    const first = planner.plan(metroRequest);
    expect(first.routeId).toBe('metro');
    expect(first.graphVersion).toBe(0);
    expect(first.hit).toBe(false);
    expect(first.replanned).toBe(true);
    expect(first.invalidated).toBe(false);
    expect(first.replans).toBe(1);
    expect(first.hillPower).toBe(4);
    expect(first.path).not.toBeNull();
    expect(coords(first.path)).toEqual([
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
    expect(first.path!.surfaces).toEqual([
      'dirt',
      'highway',
      'highway',
      'highway',
      'highway',
      'highway',
      'highway',
      'highway',
    ]);
    expect(first.path!.travelTime).toBeCloseTo(1 / 1.8 + 7 / 3.4, 10);
    expect(first.path!.turnTime).toBeCloseTo(0.5, 10);
    expect(first.surfaceCost).toBeCloseTo(first.path!.travelTime + first.path!.turnTime, 10);
    expect(first.congestionCost).toBe(0);
    expect(first.cost).toBeCloseTo(first.surfaceCost, 10);
    expect(first.congestion.edgeCount).toBe(8);
    expect(first.congestion.extraCost).toBe(0);

    const cached = planner.plan(metroRequest);
    expect(cached.hit).toBe(true);
    expect(cached.replanned).toBe(false);
    expect(cached.invalidated).toBe(false);
    expect(cached.replans).toBe(1);
    expect(coords(cached.path)).toEqual(coords(first.path));
    expect(cached.cost).toBeCloseTo(first.cost, 10);
    expect(planner.stats()).toMatchObject({
      entries: 1,
      hits: 1,
      misses: 1,
      replans: 1,
    });

    // The slow small truck takes the direct dirt road instead of the highway detour.
    const smallPlan = planner.plan({
      routeId: 'small',
      graph,
      from,
      to,
      vehicleType: small,
    });
    expect(smallPlan.hit).toBe(false);
    expect(smallPlan.hillPower).toBe(2);
    expect(coords(smallPlan.path)).toEqual(['0,1', '1,1', '2,1', '3,1', '4,1', '5,1', '6,1']);
    expect(smallPlan.surfaceCost).toBeCloseTo(6 / 1.8, 10);
    expect(smallPlan.path!.turnTime).toBe(0);

    // Removing a tile on the cached highway path bumps the graph version and forces a replan.
    built.roads[index(size, 3, 0)] = false;
    expect(graph.update()).toBe(true);
    expect(host.graphVersion).toBe(1);
    const replanned = planner.plan(metroRequest);
    expect(replanned.hit).toBe(false);
    expect(replanned.replanned).toBe(true);
    expect(replanned.invalidated).toBe(true);
    expect(replanned.replans).toBe(2);
    expect(replanned.graphVersion).toBe(1);
    expect(replanned.path).not.toBeNull();
    expect(coords(replanned.path)).toEqual(['0,1', '1,1', '2,1', '3,1', '4,1', '5,1', '6,1']);
    expect(coords(replanned.path)).not.toContain('3,0');

    // The new result is cached and reused until the next road edit.
    const replannedHit = planner.plan(metroRequest);
    expect(replannedHit.hit).toBe(true);
    expect(replannedHit.replanned).toBe(false);
    expect(planner.stats()).toMatchObject({
      entries: 2,
      hits: 2,
      misses: 3,
      replans: 3,
      invalidations: 1,
    });
  });

  test('never travels against a one-way tile or edge and replans when one-way rules change', () => {
    const size = 4;
    const roads: Array<[number, number]> = [];
    for (let x = 0; x < size; x++) roads.push([x, 0], [x, 1]);
    const { graph } = makeGraph(size, roads);
    const planner = createTruckRoadPlanner();
    const small = truck('small_truck');
    const from = { x: 0, y: 0 };
    const to = { x: 3, y: 0 };

    const direct = planner.plan({
      routeId: 'tile-rule',
      graph,
      from,
      to,
      vehicleType: small,
    });
    expect(coords(direct.path)).toEqual(['0,0', '1,0', '2,0', '3,0']);

    // Tile (1,0) only allows westbound travel: the eastbound direct route is illegal.
    const westTile: OneWayState = {
      version: 1,
      tiles: [{ x: 1, y: 0, direction: 'west' }],
      edges: [],
    };
    const detour = planner.plan({
      routeId: 'tile-rule',
      graph,
      from,
      to,
      vehicleType: small,
      oneWay: westTile,
    });
    expect(detour.hit).toBe(false);
    expect(detour.replanned).toBe(true);
    expect(detour.invalidated).toBe(true);
    expect(coords(detour.path)).toEqual(['0,0', '0,1', '1,1', '2,1', '3,1', '3,0']);
    expect(coords(detour.path)).not.toContain('1,0');
    expect(detour.cost).toBeCloseTo(5 / 1.8 + 0.5, 10);

    const detourHit = planner.plan({
      routeId: 'tile-rule',
      graph,
      from,
      to,
      vehicleType: small,
      oneWay: westTile,
    });
    expect(detourHit.hit).toBe(true);
    expect(detourHit.replanned).toBe(false);
    expect(coords(detourHit.path)).toEqual(coords(detour.path));

    // Flipping the same tile east restores the legal direct route.
    const eastTile: OneWayState = {
      version: 1,
      tiles: [{ x: 1, y: 0, direction: 'east' }],
      edges: [],
    };
    const restored = planner.plan({
      routeId: 'tile-rule',
      graph,
      from,
      to,
      vehicleType: small,
      state: { oneWay: eastTile },
    });
    expect(restored.hit).toBe(false);
    expect(restored.replanned).toBe(true);
    expect(restored.invalidated).toBe(true);
    expect(coords(restored.path)).toEqual(['0,0', '1,0', '2,0', '3,0']);

    // Edge (1,0) -> (2,0) is eastbound only; westbound traffic detours around it.
    const eastEdge: OneWayState = {
      version: 1,
      tiles: [],
      edges: [{ from: { x: 1, y: 0 }, to: { x: 2, y: 0 }, direction: 'east' }],
    };
    const edgeDetour = planner.plan({
      routeId: 'edge-rule',
      graph,
      from: { x: 3, y: 0 },
      to: { x: 0, y: 0 },
      vehicleType: small,
      oneWay: eastEdge,
    });
    expect(edgeDetour.path).not.toBeNull();
    const edgePath = coords(edgeDetour.path);
    expect(edgePath[0]).toBe('3,0');
    expect(edgePath[edgePath.length - 1]).toBe('0,0');
    for (let i = 1; i < edgePath.length; i++) {
      expect(`${edgePath[i - 1]}>${edgePath[i]}`).not.toBe('2,0>1,0');
    }
    expect(edgePath).toEqual(['3,0', '3,1', '2,1', '1,1', '0,1', '0,0']);
  });

  test('congestion raises route cost without changing legality and can divert traffic', () => {
    const size = 5;
    const row: Array<[number, number]> = [];
    for (let x = 0; x < size; x++) row.push([x, 1]);
    const straight = makeGraph(size, row);
    const planner = createTruckRoadPlanner();
    const small = truck('small_truck');
    const from = { x: 0, y: 1 };
    const to = { x: 4, y: 1 };
    const request = {
      routeId: 'straight',
      graph: straight.graph,
      from,
      to,
      vehicleType: small,
    };

    const free = planner.plan(request);
    expect(coords(free.path)).toEqual(['0,1', '1,1', '2,1', '3,1', '4,1']);
    const freeCost = free.cost;
    expect(freeCost).toBeCloseTo(4 / 1.8, 10);
    expect(free.congestion.extraCost).toBe(0);

    const model = createCongestionModel({ edgeCapacity: 4 });
    model.recordTraffic(index(size, 0, 1), index(size, 1, 1), 4);
    const busy = planner.plan({ ...request, congestion: model });
    expect(busy.replanned).toBe(true);
    expect(busy.invalidated).toBe(true);
    expect(busy.path).not.toBeNull();
    expect(coords(busy.path)).toEqual(coords(free.path));
    expect(busy.surfaceCost).toBeCloseTo(free.surfaceCost, 10);
    expect(busy.congestion.extraCost).toBe(4);
    expect(busy.congestion.delayTicks).toBe(4);
    expect(busy.congestion.congestedEdges).toBe(1);
    expect(busy.congestionCost).toBeCloseTo(0.4, 10);
    expect(busy.cost).toBeCloseTo(freeCost + 0.4, 10);
    expect(busy.cost).toBeGreaterThan(freeCost);

    const busyHit = planner.plan({ ...request, congestion: model });
    expect(busyHit.hit).toBe(true);
    expect(busyHit.replanned).toBe(false);
    expect(busyHit.cost).toBeCloseTo(busy.cost, 10);

    // A strong congestion cost makes the longer legal detour cheaper than the jammed edge.
    const size2 = 2;
    const square = makeGraph(size2, [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ]);
    const shortPlanner = createTruckRoadPlanner();
    const shortFrom = { x: 0, y: 0 };
    const shortTo = { x: 1, y: 0 };
    const shortFree = shortPlanner.plan({
      routeId: 'short',
      graph: square.graph,
      from: shortFrom,
      to: shortTo,
      vehicleType: small,
    });
    expect(coords(shortFree.path)).toEqual(['0,0', '1,0']);
    expect(shortFree.cost).toBeCloseTo(1 / 1.8, 10);

    const jam = createCongestionModel({ edgeCapacity: 4 });
    jam.recordTraffic(index(size2, 0, 0), index(size2, 1, 0), 4);
    const directStillLegal = shortPlanner.plan({
      routeId: 'short',
      graph: square.graph,
      from: shortFrom,
      to: shortTo,
      vehicleType: small,
      congestion: jam,
    });
    expect(coords(directStillLegal.path)).toEqual(['0,0', '1,0']);
    expect(directStillLegal.cost).toBeCloseTo(1 / 1.8 + 0.4, 10);

    const detoured = shortPlanner.plan({
      routeId: 'short',
      graph: square.graph,
      from: shortFrom,
      to: shortTo,
      vehicleType: small,
      congestion: jam,
      congestionWeight: 5,
    });
    expect(detoured.replanned).toBe(true);
    expect(coords(detoured.path)).toEqual(['0,0', '0,1', '1,1', '1,0']);
    expect(detoured.cost).toBeCloseTo(3 / 1.8 + 0.5, 10);
    expect(detoured.congestion.extraCost).toBe(0);
  });

  test('uses the truck hill rating and supports a hill power override', () => {
    const size = 4;
    const heights = new Array<number>(size * size).fill(1);
    heights[index(size, 1, 1)] = 4; // climb grade 3 from (0,1)
    const { graph } = makeGraph(size, [[0, 1], [1, 1]], { heights });
    const planner = createTruckRoadPlanner();
    const small = truck('small_truck'); // hill 2
    const metro = truck('metro_van'); // hill 4
    const from = { x: 0, y: 1 };
    const to = { x: 1, y: 1 };

    const blocked = planner.plan({
      routeId: 'hill',
      graph,
      from,
      to,
      vehicleType: small,
    });
    expect(blocked.path).toBeNull();
    expect(blocked.hillPower).toBe(2);
    expect(blocked.cost).toBe(0);
    expect(blocked.replanned).toBe(true);
    expect(blocked.congestion).toMatchObject({
      edgeCount: 0,
      extraCost: 0,
    });

    const blockedHit = planner.plan({
      routeId: 'hill',
      graph,
      from,
      to,
      vehicleType: small,
    });
    expect(blockedHit.hit).toBe(true);
    expect(blockedHit.path).toBeNull();
    expect(blockedHit.replanned).toBe(false);

    const climbed = planner.plan({
      routeId: 'hill',
      graph,
      from,
      to,
      vehicleType: metro,
    });
    expect(climbed.replanned).toBe(true);
    expect(climbed.invalidated).toBe(true);
    expect(climbed.hillPower).toBe(4);
    expect(coords(climbed.path)).toEqual(['0,1', '1,1']);
    expect(climbed.cost).toBeCloseTo(1 / 1.8, 10);

    const overridden = planner.plan({
      routeId: 'hill-override',
      graph,
      from,
      to,
      vehicleType: small,
      hillPower: 3,
    });
    expect(overridden.hillPower).toBe(3);
    expect(coords(overridden.path)).toEqual(['0,1', '1,1']);
    const climbSpeed = getSurfaceSpeed('dirt', { vehicleType: small, grade: 3 });
    expect(overridden.cost).toBeCloseTo(1 / climbSpeed, 10);
  });
});
