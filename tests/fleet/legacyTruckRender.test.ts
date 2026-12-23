import { describe, expect, test } from 'bun:test';
import { readVehicleSources } from '../../src/audio/positional';
import { tileCenterX, tileCenterZ } from '../../src/render/coords';
import { readFollowTarget } from '../../src/render/core/cameraFollow';
import { readTruckCargoFill } from '../../src/render/models/truck/cargo';
import { getRenderSeam } from '../../src/render/seams';
import { findTruckMirror } from '../../src/sim/fleet/state';
import { Simulation } from '../../src/sim/simulation';

const SIZE = 8;
const SEED = 11;

// Build a real simulation with a flat 8x8 map, one road tile and a bought truck.
// Buying the truck puts it in state.vehicles as a fleet vehicle, so the render and
// audio callers read the live truck from fleet state.
function setupFleetTruck(x = 2, y = 2): Simulation {
  const sim = Simulation.newGame(SEED);
  sim.state.mapSize = SIZE;
  sim.state.heights = new Array<number>(SIZE * SIZE).fill(2);
  sim.state.roads = new Array<boolean>(SIZE * SIZE).fill(false);
  sim.state.roads[y * SIZE + x] = true;
  sim.state.money = 1_000_000;
  const bought = sim.buyTruck(x, y);
  if (!bought.ok) throw new Error(`buyTruck failed: ${bought.error}`);
  return sim;
}

describe('FLT-056 render and audio callers read truck data from fleet state', () => {
  test('render seam, cargo gauge and follow target read the live truck fleet vehicle', () => {
    const empty = Simulation.newGame(SEED);
    expect(getRenderSeam(empty).state.truck).toBeNull();
    expect(readTruckCargoFill(empty)).toBeNull();
    expect(readFollowTarget(empty)).toBeNull();

    const sim = setupFleetTruck(2, 2);
    const truck = findTruckMirror(sim.state);
    expect(truck).not.toBeNull();
    if (!truck) return;
    expect(sim.state.vehicles).toContain(truck);
    expect(truck.transport).toBe('truck');

    const render = getRenderSeam(sim);
    const view = render.state.truck;
    expect(view).not.toBeNull();
    if (!view) return;
    expect(Object.isFrozen(view)).toBe(true);
    expect(view.id).toBe(truck.id);
    expect(view.typeId).toBe(truck.typeId);
    expect(view.tile).toEqual({ x: truck.tile.x, y: truck.tile.y });
    expect(view.cargoTypeId).toBeNull();
    expect(view.cargoAmount).toBe(0);
    expect(view.alert).toBe(truck.alert);
    expect(view.pose).toEqual(render.state.truckPose());

    // Changing the fleet vehicle changes the next render view, cargo gauge and follow target.
    truck.tile = { x: 5, y: 3 };
    truck.lastDir = { dx: 1, dy: 0 };
    truck.units[0]!.cargo = { typeId: 'grain', amount: 4 };
    truck.alert = 'No route';
    const live = render.state.truck;
    expect(live).not.toBeNull();
    if (!live) return;
    expect(live.id).toBe(truck.id);
    expect(live.tile).toEqual({ x: 5, y: 3 });
    expect(live.cargoTypeId).toBe('grain');
    expect(live.cargoAmount).toBe(4);
    expect(live.alert).toBe('No route');

    const cargo = readTruckCargoFill(sim);
    expect(cargo).not.toBeNull();
    expect(cargo?.cargoTypeId).toBe('grain');
    expect(cargo?.amount).toBe(4);

    const target = readFollowTarget(sim);
    expect(target).not.toBeNull();
    expect(target?.vehicleId).toBeNull();
    expect(target?.tile).toEqual({ x: 5, y: 3 });
    expect(target?.poseX).toBe(5);
    expect(target?.poseY).toBe(3);
  });

  test('audio sources list the live truck once as a fleet vehicle', () => {
    const sim = setupFleetTruck(2, 2);
    const truck = findTruckMirror(sim.state);
    expect(truck).not.toBeNull();
    if (!truck) return;

    const sources = readVehicleSources(sim.state);
    const roadSources = sources.filter((source) => source.kind === 'road');
    expect(roadSources).toHaveLength(1);
    expect(roadSources[0]!.id).toBe(`vehicle:${truck.id}`);
    expect(roadSources[0]!.x).toBeCloseTo(tileCenterX(2, SIZE), 9);
    expect(roadSources[0]!.z).toBeCloseTo(tileCenterZ(2, SIZE), 9);
    expect(sources.some((source) => source.id.startsWith('truck:'))).toBe(false);

    // A driving fleet vehicle is interpolated along its leg and marked moving.
    truck.status = 'driving';
    truck.tile = { x: 1, y: 1 };
    truck.path = [
      { x: 1, y: 1 },
      { x: 3, y: 1 },
    ];
    truck.pathIndex = 0;
    truck.progress = 0.5;
    const moving = readVehicleSources(sim.state).find((source) => source.id === `vehicle:${truck.id}`);
    expect(moving).toBeDefined();
    expect(moving?.moving).toBe(true);
    expect(moving?.x).toBeCloseTo(tileCenterX(2, SIZE), 9);
    expect(moving?.z).toBeCloseTo(tileCenterZ(1, SIZE), 9);

    // A legacy truck-only state has no fleet vehicles, so it gives no audio source.
    const legacyOnly = {
      mapSize: SIZE,
      heights: new Array<number>(SIZE * SIZE).fill(2),
      truck: { id: 1, status: 'idle', tile: { x: 2, y: 2 } },
    };
    expect(readVehicleSources(legacyOnly)).toEqual([]);
  });
});
