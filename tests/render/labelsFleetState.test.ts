import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { tileCenterX, tileCenterZ, tileTopY } from '../../src/render/coords';
import {
  collectLabelItems,
  LABEL_WORLD_OFFSET,
  layoutLabels,
} from '../../src/render/layers/labels';
import { findTruckMirror, getFleetFromGameState, removeVehicle } from '../../src/sim/fleet/state';
import { Simulation } from '../../src/sim/simulation';

// VIS-032: the live truck label reads its truck from the fleet vehicle in state.vehicles.

const SIZE = 10;
const SEED = 11;
const HEIGHT = 2;

// Flat map with one road tile and a bought truck. Buying the truck puts it in
// state.vehicles as a fleet vehicle.
function makeSimWithFleetTruck(): Simulation {
  const sim = Simulation.newGame(SEED);
  sim.state.mapSize = SIZE;
  sim.state.heights = new Array<number>(SIZE * SIZE).fill(HEIGHT);
  sim.state.roads = new Array<boolean>(SIZE * SIZE).fill(false);
  sim.state.roads[2 * SIZE + 2] = true;
  sim.state.money = 1_000_000;
  const bought = sim.buyTruck(2, 2);
  if (!bought.ok) throw new Error(`buyTruck failed: ${bought.error}`);
  return sim;
}

function topDownCamera(x: number, z: number, height: number): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(45, 1000 / 700, 0.1, 1000);
  camera.up.set(0, 0, -1);
  camera.position.set(x, tileTopY(HEIGHT) + height, z);
  camera.lookAt(x, tileTopY(HEIGHT), z);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

describe('VIS-032 live truck label from fleet state', () => {
  test('reads the truck name, tile and anchor from its fleet vehicle in state.vehicles', () => {
    const sim = makeSimWithFleetTruck();
    const vehicle = findTruckMirror(sim.state);
    expect(vehicle).not.toBeNull();
    if (!vehicle) return;
    expect(sim.state.vehicles).toContain(vehicle);

    const item = collectLabelItems(sim).find((i) => i.kind === 'truck');
    expect(item).toBeDefined();
    if (!item) return;
    expect(item.id).toBe(`truck:${vehicle.id}`);
    expect(item.text).toBe(vehicle.name);
    expect(item.text).toBe('Truck 1');
    expect(item.tile).toEqual({ x: 2, y: 2 });
    expect(item.x).toBeCloseTo(tileCenterX(2, SIZE), 6);
    expect(item.z).toBeCloseTo(tileCenterZ(2, SIZE), 6);
    expect(item.y).toBeCloseTo(tileTopY(HEIGHT) + LABEL_WORLD_OFFSET.truck, 6);

    // Renaming or moving the fleet vehicle changes the next label.
    vehicle.name = 'Road Runner';
    vehicle.tile = { x: 4, y: 3 };
    const renamed = collectLabelItems(sim).find((i) => i.kind === 'truck');
    expect(renamed).toBeDefined();
    if (!renamed) return;
    expect(renamed.text).toBe('Road Runner');
    expect(renamed.tile).toEqual({ x: 4, y: 3 });
    expect(renamed.x).toBeCloseTo(tileCenterX(4, SIZE), 6);
    expect(renamed.z).toBeCloseTo(tileCenterZ(3, SIZE), 6);
    expect(renamed.y).toBeCloseTo(tileTopY(HEIGHT) + LABEL_WORLD_OFFSET.truck, 6);
    expect(renamed.id).toBe(item.id);

    // A driving fleet vehicle keeps the interpolated anchor between its path tiles.
    vehicle.status = 'driving';
    vehicle.tile = { x: 2, y: 2 };
    vehicle.path = [
      { x: 2, y: 2 },
      { x: 4, y: 2 },
    ];
    vehicle.pathIndex = 0;
    vehicle.progress = 0.5;
    const driving = collectLabelItems(sim).find((i) => i.kind === 'truck');
    expect(driving).toBeDefined();
    if (!driving) return;
    expect(driving.text).toBe('Road Runner');
    expect(driving.tile).toEqual({ x: 2, y: 2 });
    expect(driving.x).toBeCloseTo(tileCenterX(3, SIZE), 6);
    expect(driving.z).toBeCloseTo(tileCenterZ(2, SIZE), 6);
    expect(driving.y).toBeCloseTo(tileTopY(HEIGHT) + LABEL_WORLD_OFFSET.truck, 6);
  });

  test('a map without a truck has no truck label and an empty name falls back to Truck', () => {
    const empty = Simulation.newGame(SEED);
    expect(empty.state.truck).toBeNull();
    expect(empty.state.vehicles).toHaveLength(0);
    expect(collectLabelItems(empty).some((i) => i.kind === 'truck')).toBe(false);

    const sim = makeSimWithFleetTruck();
    const vehicle = findTruckMirror(sim.state);
    expect(vehicle).not.toBeNull();
    if (!vehicle) return;
    vehicle.name = '   ';
    const fallback = collectLabelItems(sim).find((i) => i.kind === 'truck');
    expect(fallback).toBeDefined();
    expect(fallback?.id).toBe(`truck:${vehicle.id}`);
    expect(fallback?.text).toBe('Truck');

    // Removing the fleet vehicle removes the truck label.
    expect(removeVehicle(getFleetFromGameState(sim.state), vehicle.id)).not.toBeNull();
    expect(findTruckMirror(sim.state)).toBeNull();
    expect(collectLabelItems(sim).some((i) => i.kind === 'truck')).toBe(false);
  });

  test('truck label and visibility still come from state.vehicles when the legacy vehicle view is hidden', () => {
    const sim = makeSimWithFleetTruck();
    const vehicle = findTruckMirror(sim.state);
    expect(vehicle).not.toBeNull();
    if (!vehicle) return;
    const camera = topDownCamera(tileCenterX(2, SIZE), tileCenterZ(2, SIZE), 12);
    const before = layoutLabels(collectLabelItems(sim), camera, {
      viewportWidth: 1000,
      viewportHeight: 700,
    });
    const beforeTruck = before.labels.find((l) => l.item.kind === 'truck');
    expect(beforeTruck?.visible).toBe(true);
    expect(beforeTruck?.item.id).toBe(`truck:${vehicle.id}`);
    expect(beforeTruck?.item.text).toBe('Truck 1');
    expect(beforeTruck?.reason).toBeNull();

    // Drop the legacy view while the fleet vehicle stays in state.vehicles.
    Object.defineProperty(sim.state, 'truck', {
      value: null,
      configurable: true,
      enumerable: true,
      writable: true,
    });
    expect(sim.state.truck).toBeNull();

    const items = collectLabelItems(sim);
    const item = items.find((i) => i.kind === 'truck');
    expect(item).toBeDefined();
    if (!item) return;
    expect(item.id).toBe(`truck:${vehicle.id}`);
    expect(item.text).toBe('Truck 1');
    expect(item.tile).toEqual({ x: 2, y: 2 });
    expect(item.x).toBeCloseTo(tileCenterX(2, SIZE), 6);
    expect(item.z).toBeCloseTo(tileCenterZ(2, SIZE), 6);
    expect(item.y).toBeCloseTo(tileTopY(HEIGHT) + LABEL_WORLD_OFFSET.truck, 6);

    const after = layoutLabels(items, camera, { viewportWidth: 1000, viewportHeight: 700 });
    const afterTruck = after.labels.find((l) => l.item.kind === 'truck');
    expect(afterTruck).toBeDefined();
    expect(afterTruck?.visible).toBe(true);
    expect(afterTruck?.reason).toBeNull();
    expect(afterTruck?.item.text).toBe('Truck 1');
    expect(afterTruck?.screenX).toBeCloseTo(beforeTruck!.screenX, 6);
    expect(afterTruck?.screenY).toBeCloseTo(beforeTruck!.screenY, 6);
  });
});
