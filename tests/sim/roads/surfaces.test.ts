import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_ROAD_SURFACE,
  ROAD_SURFACE_BY_ID,
  ROAD_SURFACE_DEFS,
  ROAD_SURFACE_IDS,
  getNextRoadSurface,
  getRoadSurfaceDef,
  getRoadSurfaceTier,
  isRoadSurfaceId,
  type RoadSurfaceId,
} from '../../../src/data/roads';
import { STAGE1_VEHICLE_TYPES } from '../../../src/data/vehicles/stage1';
import type { VehicleType } from '../../../src/data/vehicles/types';
import { createRoadGraph } from '../../../src/sim/roads/graph';
import {
  SURFACE_RULES,
  findSurfacePath,
  getSurfaceBuildCost,
  getSurfaceDef,
  getSurfaceMaintenanceCost,
  getSurfaceMaintenancePerTilePerDay,
  getSurfaceSpeed,
  getSurfaceSpeedLimit,
  getSurfaceTravelTime,
  getSurfaceUpgradeCost,
  getVehicleSpeedOnSurface,
} from '../../../src/sim/roads/surfaces';

function index(size: number, x: number, y: number): number {
  return y * size + x;
}

function truck(id: string): VehicleType {
  const type = STAGE1_VEHICLE_TYPES.find((candidate) => candidate.id === id);
  if (!type) throw new Error(`Missing truck ${id}`);
  return type;
}

function twoRowGraph(): ReturnType<typeof createRoadGraph> {
  const size = 7;
  const roads = new Array<boolean>(size * size).fill(false);
  for (let y = 0; y < 2; y++) {
    for (let x = 0; x < size; x++) roads[index(size, x, y)] = true;
  }
  return createRoadGraph(
    {
      state: {
        mapSize: size,
        heights: new Array<number>(size * size).fill(1),
        roads,
      },
      graphVersion: 0,
    },
    {
      // Top row is fast highway; bottom row is slow dirt.
      surface: (tileIndex) => (tileIndex < size ? 'highway' : 'dirt'),
    },
  );
}

describe('RD-006 road surfaces and speed limits', () => {
  test('defines dirt, paved and highway surfaces with distinct costs, speeds and upkeep', () => {
    expect(ROAD_SURFACE_IDS).toEqual(['dirt', 'paved', 'highway']);
    expect(DEFAULT_ROAD_SURFACE).toBe('dirt');
    expect(ROAD_SURFACE_DEFS).toHaveLength(3);
    expect(Object.isFrozen(ROAD_SURFACE_DEFS)).toBe(true);
    expect(ROAD_SURFACE_DEFS.every((def) => Object.isFrozen(def))).toBe(true);
    expect(ROAD_SURFACE_DEFS.map((def) => def.id)).toEqual(['dirt', 'paved', 'highway']);
    expect(ROAD_SURFACE_DEFS.map((def) => def.buildCostPerTile)).toEqual([200, 450, 900]);
    expect(ROAD_SURFACE_DEFS.map((def) => def.upgradeCostPerTile)).toEqual([0, 250, 450]);
    expect(ROAD_SURFACE_DEFS.map((def) => def.speedLimitTilesPerSec)).toEqual([1.8, 2.8, 3.6]);
    expect(ROAD_SURFACE_DEFS.map((def) => def.maintenancePerTilePerDay)).toEqual([
      0.05, 0.12, 0.25,
    ]);
    expect(ROAD_SURFACE_DEFS.every((def) => def.name.length > 0)).toBe(true);

    // Build cost, speed limit and maintenance all rise from dirt to highway.
    for (let i = 1; i < ROAD_SURFACE_DEFS.length; i++) {
      expect(ROAD_SURFACE_DEFS[i].buildCostPerTile).toBeGreaterThan(
        ROAD_SURFACE_DEFS[i - 1].buildCostPerTile,
      );
      expect(ROAD_SURFACE_DEFS[i].speedLimitTilesPerSec).toBeGreaterThan(
        ROAD_SURFACE_DEFS[i - 1].speedLimitTilesPerSec,
      );
      expect(ROAD_SURFACE_DEFS[i].maintenancePerTilePerDay).toBeGreaterThan(
        ROAD_SURFACE_DEFS[i - 1].maintenancePerTilePerDay,
      );
    }

    expect(ROAD_SURFACE_BY_ID.dirt).toBe(ROAD_SURFACE_DEFS[0]);
    expect(getRoadSurfaceDef('paved')).toBe(ROAD_SURFACE_DEFS[1]);
    expect(getSurfaceDef('highway')).toBe(ROAD_SURFACE_DEFS[2]);
    expect(isRoadSurfaceId('dirt')).toBe(true);
    expect(isRoadSurfaceId('paved')).toBe(true);
    expect(isRoadSurfaceId('highway')).toBe(true);
    expect(isRoadSurfaceId('gravel')).toBe(false);
    expect(isRoadSurfaceId(null)).toBe(false);
    expect(getRoadSurfaceTier('dirt')).toBe(0);
    expect(getRoadSurfaceTier('paved')).toBe(1);
    expect(getRoadSurfaceTier('highway')).toBe(2);
    expect(getNextRoadSurface('dirt')).toBe('paved');
    expect(getNextRoadSurface('paved')).toBe('highway');
    expect(getNextRoadSurface('highway')).toBeNull();
    expect(() => getRoadSurfaceDef('gravel' as RoadSurfaceId)).toThrow('Unknown road surface');
    expect(() => getSurfaceDef('gravel' as RoadSurfaceId)).toThrow('Unknown road surface');
    expect(() => getNextRoadSurface('gravel' as RoadSurfaceId)).toThrow('Unknown road surface');
    expect(SURFACE_RULES).toEqual({
      defaultSurface: 'dirt',
      turnTime: 0.25,
      uTurnTime: 0.5,
    });
  });

  test('build, upgrade and maintenance costs differ per surface and validate input', () => {
    expect(getSurfaceBuildCost('dirt')).toBe(200);
    expect(getSurfaceBuildCost('paved')).toBe(450);
    expect(getSurfaceBuildCost('highway')).toBe(900);
    expect(getSurfaceBuildCost('dirt', 5)).toBe(1000);
    expect(getSurfaceBuildCost('paved', 5)).toBe(2250);
    expect(getSurfaceBuildCost('highway', 5)).toBe(4500);
    expect(getSurfaceBuildCost('paved', 2.9)).toBe(900);
    expect(getSurfaceBuildCost('paved', 0)).toBe(0);
    expect(getSurfaceBuildCost('paved', -3)).toBe(0);
    expect(getSurfaceBuildCost('paved', Number.NaN)).toBe(0);
    expect(() => getSurfaceBuildCost('gravel' as RoadSurfaceId)).toThrow('Unknown road surface');

    expect(getSurfaceUpgradeCost('dirt', 'dirt')).toBe(0);
    expect(getSurfaceUpgradeCost('paved', 'paved')).toBe(0);
    expect(getSurfaceUpgradeCost('dirt', 'paved')).toBe(250);
    expect(getSurfaceUpgradeCost('paved', 'highway')).toBe(450);
    // Dirt to highway pays both upgrade steps: 250 + 450.
    expect(getSurfaceUpgradeCost('dirt', 'highway')).toBe(700);
    expect(getSurfaceUpgradeCost('dirt', 'paved', 10)).toBe(2500);
    expect(getSurfaceUpgradeCost('dirt', 'highway', 10)).toBe(7000);
    expect(getSurfaceUpgradeCost('dirt', 'highway', 0)).toBe(0);
    expect(() => getSurfaceUpgradeCost('paved', 'dirt')).toThrow('downgrade');
    expect(() => getSurfaceUpgradeCost('highway', 'paved')).toThrow('downgrade');
    expect(() => getSurfaceUpgradeCost('dirt', 'gravel' as RoadSurfaceId)).toThrow(
      'Unknown road surface',
    );

    expect(getSurfaceMaintenancePerTilePerDay('dirt')).toBe(0.05);
    expect(getSurfaceMaintenancePerTilePerDay('paved')).toBe(0.12);
    expect(getSurfaceMaintenancePerTilePerDay('highway')).toBe(0.25);
    expect(getSurfaceMaintenanceCost('dirt', 10)).toBe(0.5);
    expect(getSurfaceMaintenanceCost('paved', 10)).toBe(1.2);
    expect(getSurfaceMaintenanceCost('highway', 10)).toBe(2.5);
    expect(getSurfaceMaintenanceCost('dirt', 10, 30)).toBe(15);
    expect(getSurfaceMaintenanceCost('paved', 10, 30)).toBe(36);
    expect(getSurfaceMaintenanceCost('highway', 10, 30)).toBe(75);
    expect(getSurfaceMaintenanceCost('paved', 0, 30)).toBe(0);
    expect(getSurfaceMaintenanceCost('paved', 10, 0)).toBe(0);
    expect(getSurfaceMaintenanceCost('paved', -1, 5)).toBe(0);
    expect(getSurfaceMaintenanceCost('paved', 10, Number.NaN)).toBe(0);
    expect(getSurfaceMaintenanceCost('paved', 1, 30) * 10).toBeCloseTo(
      getSurfaceMaintenanceCost('paved', 10, 30),
      10,
    );
    expect(() => getSurfaceMaintenancePerTilePerDay('gravel' as RoadSurfaceId)).toThrow(
      'Unknown road surface',
    );
  });

  test('travel time per surface decreases from dirt to highway and vehicle speed obeys speed limits', () => {
    expect(getSurfaceSpeedLimit('dirt')).toBe(1.8);
    expect(getSurfaceSpeedLimit('paved')).toBe(2.8);
    expect(getSurfaceSpeedLimit('highway')).toBe(3.6);

    // Default base speed is Infinity, so the surface limit applies directly.
    const dirtTime = getSurfaceTravelTime('dirt', 10);
    const pavedTime = getSurfaceTravelTime('paved', 10);
    const highwayTime = getSurfaceTravelTime('highway', 10);
    expect(dirtTime).toBeCloseTo(10 / 1.8, 10);
    expect(pavedTime).toBeCloseTo(10 / 2.8, 10);
    expect(highwayTime).toBeCloseTo(10 / 3.6, 10);
    expect(dirtTime).toBeGreaterThan(pavedTime);
    expect(pavedTime).toBeGreaterThan(highwayTime);
    expect(getSurfaceTravelTime('dirt', 10, { baseSpeed: 10 })).toBeCloseTo(dirtTime, 10);
    expect(getSurfaceTravelTime('paved', 10, { baseSpeed: 2 })).toBeCloseTo(5, 10);
    expect(getSurfaceTravelTime('highway', 10, { baseSpeed: 2 })).toBeCloseTo(5, 10);
    expect(getSurfaceTravelTime('dirt', 10, { baseSpeed: 2 })).toBeCloseTo(10 / 1.8, 10);
    expect(getSurfaceTravelTime('dirt', 0)).toBe(0);
    expect(getSurfaceTravelTime('dirt', 10, { baseSpeed: 0 })).toBe(Infinity);
    expect(getSurfaceTravelTime('dirt', 10, { baseSpeed: -2 })).toBe(Infinity);
    expect(() => getSurfaceTravelTime('gravel' as RoadSurfaceId, 5)).toThrow(
      'Unknown road surface',
    );

    expect(getSurfaceSpeed('dirt')).toBe(1.8);
    expect(getSurfaceSpeed('paved')).toBe(2.8);
    expect(getSurfaceSpeed('highway')).toBe(3.6);
    expect(getSurfaceSpeed('dirt', { baseSpeed: 10 })).toBe(1.8);
    expect(getSurfaceSpeed('paved', { baseSpeed: 2 })).toBe(2);
    expect(getSurfaceSpeed('highway', { baseSpeed: Infinity })).toBe(3.6);
    expect(getSurfaceSpeed('highway', { baseSpeed: 0 })).toBe(0);
    expect(getSurfaceSpeed('highway', { baseSpeed: Number.NaN })).toBe(0);

    // Vehicle speeds cap at the surface limit; hill slowdown applies before the cap.
    const small = truck('small_truck'); // speed 2.2, hill 2
    const metro = truck('metro_van'); // speed 3.4, hill 4
    expect(getVehicleSpeedOnSurface(small, 'dirt')).toBeCloseTo(1.8, 10);
    expect(getVehicleSpeedOnSurface(small, 'paved')).toBeCloseTo(2.2, 10);
    expect(getVehicleSpeedOnSurface(small, 'highway')).toBeCloseTo(2.2, 10);
    expect(getVehicleSpeedOnSurface(small, 'dirt', 2)).toBeCloseTo(1.8, 10);
    expect(getVehicleSpeedOnSurface(small, 'paved', 3)).toBeCloseTo(2.2 * 0.75, 10);
    expect(getVehicleSpeedOnSurface(small, 'highway', 3)).toBeCloseTo(2.2 * 0.75, 10);
    expect(getVehicleSpeedOnSurface(metro, 'dirt')).toBeCloseTo(1.8, 10);
    expect(getVehicleSpeedOnSurface(metro, 'paved')).toBeCloseTo(2.8, 10);
    expect(getVehicleSpeedOnSurface(metro, 'highway')).toBeCloseTo(3.4, 10);
    expect(getVehicleSpeedOnSurface(metro, 'highway', 5)).toBeCloseTo(3.4 * 0.75, 10);
    expect(getSurfaceTravelTime('dirt', 10, { vehicleType: small })).toBeCloseTo(10 / 1.8, 10);
    expect(getSurfaceTravelTime('highway', 10, { vehicleType: small })).toBeCloseTo(
      10 / 2.2,
      10,
    );
    expect(getSurfaceTravelTime('highway', 10, { vehicleType: metro })).toBeCloseTo(
      10 / 3.4,
      10,
    );
    expect(getSurfaceSpeed('paved', { vehicleType: small, grade: 1 })).toBeCloseTo(2.2, 10);
  });

  test('surface-aware A* uses surface limits, vehicle speed and turn penalties', () => {
    const graph = twoRowGraph();
    expect(graph.tileAt(0, 0)?.surface).toBe('highway');
    expect(graph.tileAt(0, 1)?.surface).toBe('dirt');
    expect(graph.edgeBetween(index(7, 0, 1), index(7, 0, 0))?.surface).toBe('dirt');
    expect(graph.edgeBetween(index(7, 0, 0), index(7, 1, 0))?.surface).toBe('highway');

    const from = { x: 0, y: 1 };
    const to = { x: 6, y: 1 };

    // Fast vehicle: dirt direct route (6 tiles / 1.8 = 3.333 s) loses to the longer highway
    // detour with two turns: 1 dirt edge + 7 highway edges = 2.5 s travel + 0.5 s turns = 3.0 s.
    const fast = findSurfacePath(graph, from, to, { baseSpeed: 10 });
    expect(fast).not.toBeNull();
    expect(fast!.path.map((tile) => `${tile.x},${tile.y}`)).toEqual([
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
    expect(fast!.directions).toEqual([
      'north',
      'east',
      'east',
      'east',
      'east',
      'east',
      'east',
      'south',
    ]);
    expect(fast!.edges).toHaveLength(8);
    expect(fast!.surfaces).toEqual([
      'dirt',
      'highway',
      'highway',
      'highway',
      'highway',
      'highway',
      'highway',
      'highway',
    ]);
    expect(fast!.travelTime).toBeCloseTo(1 / 1.8 + 7 / 3.6, 10);
    expect(fast!.turnTime).toBeCloseTo(2 * SURFACE_RULES.turnTime, 10);
    expect(fast!.cost).toBeCloseTo(3, 10);
    expect(fast!.cost).toBeCloseTo(fast!.travelTime + fast!.turnTime, 10);
    expect(fast!.expanded).toBeGreaterThan(0);
    // Direct dirt travel time is slower than the chosen detour total.
    expect(getSurfaceTravelTime('dirt', 6, { baseSpeed: 10 })).toBeGreaterThan(fast!.cost);

    // Slow base speed: both surfaces are capped below their limits, so the straight dirt
    // route (6 edges) beats the 8-edge detour plus turns.
    const slow = findSurfacePath(graph, from, to, { baseSpeed: 1.5 });
    expect(slow).not.toBeNull();
    expect(slow!.path.map((tile) => `${tile.x},${tile.y}`)).toEqual([
      '0,1',
      '1,1',
      '2,1',
      '3,1',
      '4,1',
      '5,1',
      '6,1',
    ]);
    expect(slow!.directions).toEqual(['east', 'east', 'east', 'east', 'east', 'east']);
    expect(slow!.surfaces).toEqual(['dirt', 'dirt', 'dirt', 'dirt', 'dirt', 'dirt']);
    expect(slow!.travelTime).toBeCloseTo(6 / 1.5, 10);
    expect(slow!.turnTime).toBe(0);
    expect(slow!.cost).toBeCloseTo(4, 10);

    // Turn time is part of the route cost: huge turn penalties keep the straight route.
    const straightByTurns = findSurfacePath(graph, from, to, {
      baseSpeed: 10,
      turnTime: 10,
      uTurnTime: 20,
    });
    expect(straightByTurns).not.toBeNull();
    expect(straightByTurns!.directions).toEqual([
      'east',
      'east',
      'east',
      'east',
      'east',
      'east',
    ]);
    expect(straightByTurns!.cost).toBeCloseTo(6 / 1.8, 10);
    expect(straightByTurns!.turnTime).toBe(0);
    // Zero turn penalties still prefer the faster highway detour.
    const noTurnPenalty = findSurfacePath(graph, from, to, {
      baseSpeed: 10,
      turnTime: 0,
      uTurnTime: 0,
    });
    expect(noTurnPenalty!.surfaces[1]).toBe('highway');
    expect(noTurnPenalty!.travelTime).toBeCloseTo(2.5, 10);
    expect(noTurnPenalty!.turnTime).toBe(0);
    expect(noTurnPenalty!.cost).toBeCloseTo(2.5, 10);
    // Negative turn penalties clamp to zero.
    const clampedTurn = findSurfacePath(graph, from, to, {
      baseSpeed: 10,
      turnTime: -5,
      uTurnTime: Number.NaN,
    });
    expect(clampedTurn!.turnTime).toBe(0);
    expect(clampedTurn!.cost).toBeCloseTo(2.5, 10);

    // Vehicle type caps speed: small truck (2.2 top speed) takes the dirt direct route,
    // metro van (3.4 top speed) is fast enough to prefer the highway detour.
    const small = truck('small_truck');
    const metro = truck('metro_van');
    const smallRoute = findSurfacePath(graph, from, to, { vehicleType: small });
    expect(smallRoute).not.toBeNull();
    expect(smallRoute!.directions).toEqual([
      'east',
      'east',
      'east',
      'east',
      'east',
      'east',
    ]);
    expect(smallRoute!.surfaces).toEqual(['dirt', 'dirt', 'dirt', 'dirt', 'dirt', 'dirt']);
    expect(smallRoute!.travelTime).toBeCloseTo(6 / 1.8, 10);
    expect(smallRoute!.turnTime).toBe(0);
    expect(smallRoute!.cost).toBeCloseTo(6 / 1.8, 10);

    const metroRoute = findSurfacePath(graph, from, to, { vehicleType: metro });
    expect(metroRoute).not.toBeNull();
    expect(metroRoute!.path[1]).toEqual({ x: 0, y: 0 });
    expect(metroRoute!.surfaces).toEqual([
      'dirt',
      'highway',
      'highway',
      'highway',
      'highway',
      'highway',
      'highway',
      'highway',
    ]);
    expect(metroRoute!.travelTime).toBeCloseTo(1 / 1.8 + 7 / 3.4, 10);
    expect(metroRoute!.turnTime).toBeCloseTo(0.5, 10);
    expect(metroRoute!.cost).toBeCloseTo(1 / 1.8 + 7 / 3.4 + 0.5, 10);
    expect(metroRoute!.cost).toBeLessThan(smallRoute!.cost);
  });

  test('surface A* respects hill power, ramp speed, endpoints and no-path cases', () => {
    const size = 4;
    const rampHeights = new Array<number>(size * size).fill(1);
    rampHeights[index(size, 1, 1)] = 2;
    rampHeights[index(size, 2, 1)] = 2;
    const rampRoads = new Array<boolean>(size * size).fill(false);
    for (const x of [0, 1, 2]) rampRoads[index(size, x, 1)] = true;
    const rampGraph = createRoadGraph({
      state: { mapSize: size, heights: rampHeights, roads: rampRoads },
      graphVersion: 0,
    });
    const from = { x: 0, y: 1 };
    const to = { x: 2, y: 1 };
    const route = findSurfacePath(rampGraph, from, to, { baseSpeed: 10, hillPower: 1 });
    expect(route).not.toBeNull();
    expect(route!.path).toHaveLength(3);
    expect(route!.surfaces).toEqual(['dirt', 'dirt']);
    expect(route!.directions).toEqual(['east', 'east']);
    expect(route!.travelTime).toBeCloseTo(2 / 1.8, 10);
    expect(route!.turnTime).toBe(0);
    expect(route!.cost).toBeCloseTo(2 / 1.8, 10);
    expect(findSurfacePath(rampGraph, from, to, { baseSpeed: 10, hillPower: 0 })).toBeNull();

    // Vehicle hill rating comes from the vehicle type unless hillPower overrides it.
    const cliffHeights = new Array<number>(size * size).fill(1);
    cliffHeights[index(size, 1, 1)] = 4; // climb grade 3 from (0,1)
    const cliffRoads = new Array<boolean>(size * size).fill(false);
    cliffRoads[index(size, 0, 1)] = true;
    cliffRoads[index(size, 1, 1)] = true;
    const cliffGraph = createRoadGraph({
      state: { mapSize: size, heights: cliffHeights, roads: cliffRoads },
      graphVersion: 0,
    });
    const small = truck('small_truck'); // hill 2
    const metro = truck('metro_van'); // hill 4
    expect(
      findSurfacePath(cliffGraph, { x: 0, y: 1 }, { x: 1, y: 1 }, { vehicleType: small }),
    ).toBeNull();
    const climbed = findSurfacePath(
      cliffGraph,
      { x: 0, y: 1 },
      { x: 1, y: 1 },
      { vehicleType: metro },
    );
    expect(climbed).not.toBeNull();
    expect(climbed!.cost).toBeCloseTo(1 / 1.8, 10);
    expect(
      findSurfacePath(cliffGraph, { x: 0, y: 1 }, { x: 1, y: 1 }, {
        vehicleType: small,
        hillPower: 3,
      }),
    ).not.toBeNull();

    // Start equals goal on a road is a zero-cost one-tile route.
    const stay = findSurfacePath(rampGraph, from, from, { baseSpeed: 10 });
    expect(stay).not.toBeNull();
    expect(stay!.path).toEqual([{ x: 0, y: 1 }]);
    expect(stay!.edges).toEqual([]);
    expect(stay!.directions).toEqual([]);
    expect(stay!.surfaces).toEqual([]);
    expect(stay!.travelTime).toBe(0);
    expect(stay!.turnTime).toBe(0);
    expect(stay!.cost).toBe(0);
    expect(stay!.expanded).toBe(0);

    // Invalid speed, off-road tiles, bad coordinates, disconnected roads and water.
    expect(findSurfacePath(rampGraph, from, to, { baseSpeed: 0 })).toBeNull();
    expect(findSurfacePath(rampGraph, { x: 3, y: 3 }, { x: 3, y: 3 })).toBeNull();
    expect(findSurfacePath(rampGraph, { x: -1, y: 1 }, to)).toBeNull();
    expect(findSurfacePath(rampGraph, from, { x: 4, y: 1 })).toBeNull();
    expect(findSurfacePath(rampGraph, { x: 0.5, y: 1 }, to)).toBeNull();
    expect(findSurfacePath(rampGraph, null as never, to)).toBeNull();
    expect(findSurfacePath(rampGraph, from, null as never)).toBeNull();

    const disconnectedRoads = new Array<boolean>(size * size).fill(false);
    disconnectedRoads[index(size, 0, 1)] = true;
    disconnectedRoads[index(size, 3, 3)] = true;
    const disconnectedGraph = createRoadGraph({
      state: {
        mapSize: size,
        heights: new Array<number>(size * size).fill(1),
        roads: disconnectedRoads,
      },
      graphVersion: 0,
    });
    expect(
      findSurfacePath(disconnectedGraph, { x: 0, y: 1 }, { x: 3, y: 3 }, { baseSpeed: 10 }),
    ).toBeNull();

    const waterHeights = new Array<number>(size * size).fill(1);
    waterHeights[index(size, 1, 1)] = 0;
    const waterRoads = new Array<boolean>(size * size).fill(false);
    waterRoads[index(size, 0, 1)] = true;
    waterRoads[index(size, 1, 1)] = true;
    const waterGraph = createRoadGraph({
      state: { mapSize: size, heights: waterHeights, roads: waterRoads },
      graphVersion: 0,
    });
    expect(
      findSurfacePath(waterGraph, { x: 0, y: 1 }, { x: 1, y: 1 }, {
        baseSpeed: 10,
        hillPower: 99,
      }),
    ).toBeNull();
  });
});
