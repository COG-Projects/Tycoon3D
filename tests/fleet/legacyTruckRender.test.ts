import { describe, expect, test } from 'bun:test';
import { readVehicleSources } from '../../src/audio/positional';
import { getTruckType } from '../../src/data/truckTypes';
import { readFollowTarget } from '../../src/render/core/cameraFollow';
import { tileCenterX, tileCenterZ } from '../../src/render/coords';
import { TruckAnimator } from '../../src/render/models/truck/animation';
import { readTruckCargoFill } from '../../src/render/models/truck/cargo';
import { readRenderState } from '../../src/render/seams';
import { createTruckMesh } from '../../src/render/truck';
import { Simulation } from '../../src/sim/simulation';
import type { VehicleState } from '../../src/sim/fleet/types';

function simWithTruck(): { sim: Simulation; vehicle: VehicleState } {
  const sim = Simulation.newGame(11);
  let spot: { x: number; y: number } | null = null;
  for (let y = 0; y < sim.size && !spot; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (sim.checkRoad(x, y).ok) {
        spot = { x, y };
        break;
      }
    }
  }
  if (!spot) throw new Error('no buildable road tile');
  expect(sim.buildRoad(spot.x, spot.y).ok).toBe(true);
  expect(sim.buyTruck(spot.x, spot.y).ok).toBe(true);
  const vehicle = sim.state.vehicles.find((entry) => entry.transport === 'truck');
  if (!vehicle) throw new Error('truck vehicle missing from fleet state');
  return { sim, vehicle };
}

describe('legacy truck render and audio callers read fleet state', () => {
  test('positional audio reads one source per fleet vehicle and no legacy truck duplicate', () => {
    const { sim, vehicle } = simWithTruck();
    const sources = readVehicleSources(sim.state);
    expect(sources.map((source) => source.id)).toEqual([`vehicle:${vehicle.id}`]);
    const source = sources[0];
    expect(source.kind).toBe('road');
    expect(source.x).toBeCloseTo(tileCenterX(vehicle.tile.x, sim.state.mapSize), 6);
    expect(source.z).toBeCloseTo(tileCenterZ(vehicle.tile.y, sim.state.mapSize), 6);
  });

  test('default camera follow targets the live truck vehicle from fleet state', () => {
    const { sim, vehicle } = simWithTruck();
    const live = readFollowTarget(sim, null);
    const byId = readFollowTarget(sim, vehicle.id);
    expect(live).not.toBeNull();
    expect(byId).not.toBeNull();
    expect(live?.vehicleId).toBeNull();
    expect(byId?.vehicleId).toBe(vehicle.id);
    expect(live?.name).toBe(vehicle.name);
    expect(live?.x).toBeCloseTo(byId!.x, 10);
    expect(live?.y).toBeCloseTo(byId!.y, 10);
    expect(live?.z).toBeCloseTo(byId!.z, 10);
    expect(live?.poseX).toBe(vehicle.tile.x);
    expect(live?.poseY).toBe(vehicle.tile.y);
  });

  test('truck cargo gauge reads the live truck unit cargo from fleet state', () => {
    const { sim, vehicle } = simWithTruck();
    const capacity = getTruckType(vehicle.typeId).capacity;
    expect(readTruckCargoFill(sim)).toMatchObject({
      cargoTypeId: null,
      amount: 0,
      capacity,
      fraction: 0,
    });
    const unit = vehicle.units[0];
    if (!unit) throw new Error('truck unit missing from fleet state');
    const amount = Math.min(4, capacity);
    unit.cargo = { typeId: 'grain', amount };
    const fill = readTruckCargoFill(sim);
    expect(fill).not.toBeNull();
    expect(fill?.cargoTypeId).toBe('grain');
    expect(fill?.amount).toBe(amount);
    expect(fill?.capacity).toBe(capacity);
    expect(fill?.fraction).toBeCloseTo(amount / capacity, 10);
    expect(readTruckCargoFill(Simulation.newGame(3))).toBeNull();
  });

  test('truck animator follows the live truck driving leg from fleet state', () => {
    const { sim, vehicle } = simWithTruck();
    const start = { x: vehicle.tile.x, y: vehicle.tile.y };
    const next = { x: start.x + 1, y: start.y };
    vehicle.status = 'driving';
    vehicle.path = [start, next];
    vehicle.pathIndex = 0;
    vehicle.progress = 0.5;
    vehicle.lastDir = { dx: 1, dy: 0 };
    const animator = new TruckAnimator(createTruckMesh(getTruckType(vehicle.typeId)));
    const state = animator.updateFromSimulation(sim, 0.05);
    expect(state.moving).toBe(true);
    expect(state.speed).toBe(getTruckType(vehicle.typeId).speedTilesPerSec);
    expect(animator.truck.position.x).toBeCloseTo(tileCenterX(start.x + 0.5, sim.state.mapSize), 6);
    expect(animator.truck.position.z).toBeCloseTo(tileCenterZ(start.y, sim.state.mapSize), 6);
    expect(animator.truck.rotation.y).toBeCloseTo(Math.PI / 2, 6);

    const emptyAnimator = new TruckAnimator(createTruckMesh(getTruckType('small_truck')));
    const parked = emptyAnimator.updateFromSimulation(Simulation.newGame(5), 0.05);
    expect(parked.moving).toBe(false);
    expect(parked.speed).toBe(0);
  });

  test('render seam truck view and pose come from the live fleet truck', () => {
    const { sim, vehicle } = simWithTruck();
    const view = readRenderState(sim);
    expect(view.truck).not.toBeNull();
    expect(view.truck?.id).toBe(vehicle.id);
    expect(view.truck?.typeId).toBe(vehicle.typeId);
    expect(view.truck?.tile).toEqual({ x: vehicle.tile.x, y: vehicle.tile.y });
    expect(view.truck?.cargoTypeId).toBeNull();
    expect(view.truck?.cargoAmount).toBe(0);
    expect(view.truckPose()).toMatchObject({
      x: vehicle.tile.x,
      y: vehicle.tile.y,
      progress: 0,
      from: { x: vehicle.tile.x, y: vehicle.tile.y },
      to: { x: vehicle.tile.x, y: vehicle.tile.y },
    });

    // A second truck in fleet state does not replace the live truck view.
    sim.state.vehicles.push({ ...vehicle, id: 9001, name: 'Truck 2' });
    expect(readRenderState(sim).truck?.id).toBe(vehicle.id);

    const empty = readRenderState(Simulation.newGame(9));
    expect(empty.truck).toBeNull();
    expect(empty.truckPose()).toBeNull();
  });
});
