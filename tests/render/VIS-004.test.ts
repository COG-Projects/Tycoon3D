import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { CARGO_CATALOG } from '../../src/data/cargo/catalog';
import { getStage1CargoData } from '../../src/data/cargo/stage1';
import { getCargoType } from '../../src/data/cargoTypes';
import { getTruckType } from '../../src/data/truckTypes';
import {
  CARGO_CLASS_STYLES,
  CARGO_FILL_BAR_MAX_HEIGHT,
  EMPTY_CLASS_COLOR,
  EMPTY_FILL_COLOR,
  createCargoFillVisual,
  disposeCargoFillVisual,
  getCargoClassStyle,
  getCargoFillData,
  readTruckCargoFill,
  updateCargoFillVisual,
  type CargoFillData,
} from '../../src/render/models/truck/cargo';
import { Simulation } from '../../src/sim/simulation';
import type { TruckState } from '../../src/sim/types';

function makeTruck(typeId: string, cargo: TruckState['cargo']): TruckState {
  return {
    id: 1,
    name: 'Truck 1',
    typeId,
    tile: { x: 2, y: 3 },
    lastDir: { dx: 1, dy: 0 },
    orders: [],
    currentOrder: -1,
    path: [],
    pathIndex: 0,
    progress: 0,
    status: 'idle',
    dwellTicks: 0,
    dwellReason: null,
    cargo,
    tripDistance: 0,
    tripTicks: 0,
    alert: null,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
  };
}

function simWithTruck(typeId: string, cargo: TruckState['cargo']): Simulation {
  const sim = Simulation.newGame(1);
  sim.state.truck = makeTruck(typeId, cargo);
  return sim;
}

function meshNamed(group: THREE.Object3D, name: string): THREE.Mesh {
  const obj = group.getObjectByName(name);
  expect(obj).toBeInstanceOf(THREE.Mesh);
  return obj as THREE.Mesh;
}

function materialColor(mesh: THREE.Mesh): number {
  return (mesh.material as THREE.MeshLambertMaterial).color.getHex();
}

describe('VIS-004 cargo fill visuals', () => {
  test('every live cargo class has a distinct style and every catalog cargo resolves to its class', () => {
    const classes = [...new Set(CARGO_CATALOG.map((cargo) => cargo.cargoClass))];
    expect(classes.length).toBe(6);
    expect(Object.keys(CARGO_CLASS_STYLES).sort()).toEqual([...classes].sort());
    expect(Object.isFrozen(CARGO_CLASS_STYLES)).toBe(true);

    const colors = new Set<number>();
    const shapes = new Set<string>();
    for (const cargoClass of classes) {
      const style = getCargoClassStyle(cargoClass);
      expect(style.id).toBe(cargoClass);
      expect(style.label.length).toBeGreaterThan(2);
      expect(Number.isInteger(style.color)).toBe(true);
      expect(style.color).toBeGreaterThanOrEqual(0);
      expect(style.color).toBeLessThanOrEqual(0xffffff);
      expect(Object.isFrozen(style)).toBe(true);
      colors.add(style.color);
      shapes.add(style.shape);
    }
    expect(colors.size).toBe(classes.length);
    expect(shapes.size).toBe(classes.length);
    expect(() => getCargoClassStyle('unknown' as never)).toThrow('Unknown cargo class');

    for (const cargo of CARGO_CATALOG) {
      const data = getCargoFillData(cargo.id, 2, 10);
      expect(data.cargoTypeId).toBe(cargo.id);
      expect(data.cargoName).toBe(cargo.name);
      expect(data.cargoClass).toBe(cargo.cargoClass);
      expect(data.className).toBe(CARGO_CLASS_STYLES[cargo.cargoClass].label);
      expect(data.classColor).toBe(CARGO_CLASS_STYLES[cargo.cargoClass].color);
      expect(data.fillColor).toBe(cargo.color);
      expect(data.fillColor).toBe(getCargoType(cargo.id).color);
      expect(data.cargoClass).toBe(getStage1CargoData(cargo.id).cargoClass);
      expect(data.amount).toBe(2);
      expect(data.capacity).toBe(10);
      expect(data.fraction).toBeCloseTo(0.2, 10);
      expect(Object.isFrozen(data)).toBe(true);
    }
  });

  test('cargo fill data clamps amounts, handles empty cargo and rejects bad capacity or cargo', () => {
    const partial = getCargoFillData('grain', 4, 10);
    expect(partial).toEqual({
      cargoTypeId: 'grain',
      cargoName: 'Grain',
      cargoClass: 'bulk',
      className: 'Bulk',
      amount: 4,
      capacity: 10,
      fraction: 0.4,
      fillColor: getCargoType('grain').color,
      classColor: getCargoClassStyle('bulk').color,
    });

    expect(getCargoFillData('grain', 0, 10)).toMatchObject({
      cargoTypeId: 'grain',
      cargoClass: 'bulk',
      amount: 0,
      fraction: 0,
    });
    expect(getCargoFillData('grain', 99, 10)).toMatchObject({ amount: 10, fraction: 1 });
    expect(getCargoFillData('grain', -5, 10)).toMatchObject({ amount: 0, fraction: 0 });
    expect(getCargoFillData('grain', Number.NaN, 10)).toMatchObject({ amount: 0, fraction: 0 });

    expect(getCargoFillData(null, 5, 10)).toEqual({
      cargoTypeId: null,
      cargoName: 'Empty',
      cargoClass: null,
      className: 'Empty',
      amount: 0,
      capacity: 10,
      fraction: 0,
      fillColor: EMPTY_FILL_COLOR,
      classColor: EMPTY_CLASS_COLOR,
    });

    for (const capacity of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => getCargoFillData('grain', 1, capacity as number)).toThrow(RangeError);
    }
    expect(() => getCargoFillData('no_such_cargo', 1, 10)).toThrow('Unknown cargo type');
  });

  test('readTruckCargoFill reads simulation state without mutating it', () => {
    const emptySim = Simulation.newGame(1);
    expect(readTruckCargoFill(emptySim)).toBeNull();

    const small = simWithTruck('small_truck', { typeId: 'grain', amount: 4 });
    const truck = small.state.truck!;
    Object.freeze(truck.cargo);
    Object.freeze(truck);
    const before = JSON.stringify({
      money: small.state.money,
      day: small.state.day,
      mapSize: small.state.mapSize,
      truck: small.state.truck,
    });

    const data = readTruckCargoFill(small);
    expect(data).toMatchObject({
      cargoTypeId: 'grain',
      cargoClass: 'bulk',
      amount: 4,
      capacity: getTruckType('small_truck').capacity,
      fraction: 0.4,
    });
    expect(JSON.stringify({
      money: small.state.money,
      day: small.state.day,
      mapSize: small.state.mapSize,
      truck: small.state.truck,
    })).toBe(before);

    const visual = createCargoFillVisual();
    updateCargoFillVisual(visual, small);
    expect(JSON.stringify({
      money: small.state.money,
      day: small.state.day,
      mapSize: small.state.mapSize,
      truck: small.state.truck,
    })).toBe(before);
    disposeCargoFillVisual(visual);

    const box = simWithTruck('box_truck', { typeId: 'flour', amount: 16 });
    expect(readTruckCargoFill(box)).toMatchObject({
      cargoClass: 'general',
      amount: 16,
      capacity: getTruckType('box_truck').capacity,
      fraction: 1,
    });

    const noCargo = simWithTruck('small_truck', null);
    expect(readTruckCargoFill(noCargo)).toMatchObject({
      cargoTypeId: null,
      cargoClass: null,
      amount: 0,
      capacity: getTruckType('small_truck').capacity,
      fraction: 0,
    });
  });

  test('cargo gauge maps amount to fill height and cargo class to color and shape', () => {
    const visual = createCargoFillVisual();
    expect(visual.name).toBe('cargo-fill');
    expect(visual.children.map((child) => child.name)).toEqual([
      'cargo-fill-track',
      'cargo-fill-bar',
      'cargo-fill-badge',
      'cargo-fill-class',
      'cargo-fill-class-stripe',
    ]);
    const track = meshNamed(visual, 'cargo-fill-track');
    const bar = meshNamed(visual, 'cargo-fill-bar');
    const marker = meshNamed(visual, 'cargo-fill-class');
    const stripe = meshNamed(visual, 'cargo-fill-class-stripe');
    expect(bar.visible).toBe(false);
    expect(marker.visible).toBe(false);
    expect(stripe.visible).toBe(false);
    expect(visual.userData).toEqual({
      cargoTypeId: null,
      cargoName: 'Empty',
      cargoClass: null,
      className: 'Empty',
      amount: 0,
      capacity: 0,
      fraction: 0,
      fillColor: EMPTY_FILL_COLOR,
      classColor: EMPTY_CLASS_COLOR,
    });

    visual.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(visual).getSize(new THREE.Vector3());
    expect(bounds.x).toBeLessThanOrEqual(0.48);
    expect(bounds.y).toBeLessThanOrEqual(0.4);
    expect(bounds.z).toBeLessThanOrEqual(0.46);

    const sim = simWithTruck('small_truck', { typeId: 'grain', amount: 4 });
    const data = updateCargoFillVisual(visual, sim);
    expect(data).toEqual(getCargoFillData('grain', 4, 10));
    expect(visual.visible).toBe(true);
    expect(visual.userData).toEqual(data);
    expect(bar.visible).toBe(true);
    expect(bar.scale.y).toBeCloseTo(0.4 * CARGO_FILL_BAR_MAX_HEIGHT, 10);
    expect(materialColor(bar)).toBe(getCargoType('grain').color);
    expect(bar.userData).toMatchObject({ cargoTypeId: 'grain', amount: 4, capacity: 10 });

    visual.updateMatrixWorld(true);
    const partialBox = new THREE.Box3().setFromObject(bar);
    const trackBox = new THREE.Box3().setFromObject(track);
    const partialHeight = partialBox.max.y - partialBox.min.y;
    expect(partialHeight).toBeCloseTo(0.4 * CARGO_FILL_BAR_MAX_HEIGHT, 5);
    expect(partialBox.min.y).toBeGreaterThanOrEqual(trackBox.min.y - 1e-6);
    expect(partialBox.max.y).toBeLessThanOrEqual(trackBox.max.y + 1e-6);

    const bulk = getCargoClassStyle('bulk');
    expect(marker.visible).toBe(true);
    expect(stripe.visible).toBe(true);
    expect(materialColor(marker)).toBe(bulk.color);
    expect(materialColor(stripe)).toBe(bulk.color);
    expect(marker.userData).toEqual({ cargoClass: 'bulk', className: bulk.label, shape: bulk.shape });
    expect(marker.geometry.type).toBe('ConeGeometry');

    // Switching class swaps the marker shape and frees the old geometry.
    const oldMarkerGeometry = marker.geometry;
    let disposedOldGeometry = 0;
    oldMarkerGeometry.addEventListener('dispose', () => disposedOldGeometry++);
    const flourSim = simWithTruck('box_truck', { typeId: 'flour', amount: 16 });
    const full = updateCargoFillVisual(visual, flourSim)!;
    expect(full.amount).toBe(16);
    expect(full.fraction).toBe(1);
    expect(full.cargoClass).toBe('general');
    expect(disposedOldGeometry).toBe(1);
    expect(marker.geometry).not.toBe(oldMarkerGeometry);
    expect(marker.geometry.type).toBe('BoxGeometry');
    expect(marker.userData).toEqual({
      cargoClass: 'general',
      className: getCargoClassStyle('general').label,
      shape: 'crate',
    });
    expect(materialColor(marker)).toBe(getCargoClassStyle('general').color);
    expect(materialColor(stripe)).toBe(getCargoClassStyle('general').color);
    expect(bar.scale.y).toBeCloseTo(CARGO_FILL_BAR_MAX_HEIGHT, 10);
    expect(materialColor(bar)).toBe(getCargoType('flour').color);

    visual.updateMatrixWorld(true);
    const fullBox = new THREE.Box3().setFromObject(bar);
    expect(fullBox.min.y).toBeCloseTo(partialBox.min.y, 5);
    expect(fullBox.max.y - fullBox.min.y).toBeGreaterThan(partialHeight);
    expect(fullBox.max.y).toBeLessThanOrEqual(trackBox.max.y + 1e-6);

    // Another cargo in the same class keeps the marker geometry.
    const generalGeometry = marker.geometry;
    const planksSim = simWithTruck('box_truck', { typeId: 'planks', amount: 4 });
    const planks = updateCargoFillVisual(visual, planksSim)!;
    expect(planks.cargoTypeId).toBe('planks');
    expect(planks.cargoClass).toBe('general');
    expect(marker.geometry).toBe(generalGeometry);
    expect(disposedOldGeometry).toBe(1);
    expect(materialColor(bar)).toBe(getCargoType('planks').color);
    expect(bar.scale.y).toBeCloseTo(0.25 * CARGO_FILL_BAR_MAX_HEIGHT, 10);

    // An empty truck keeps the gauge visible with an empty bar and no class marker.
    const emptySim = simWithTruck('box_truck', null);
    const emptyData = updateCargoFillVisual(visual, emptySim)!;
    expect(visual.visible).toBe(true);
    expect(emptyData.cargoClass).toBeNull();
    expect(emptyData.amount).toBe(0);
    expect(emptyData.capacity).toBe(16);
    expect(visual.userData).toEqual(emptyData);
    expect(bar.visible).toBe(false);
    expect(bar.scale.y).toBe(0);
    expect(marker.visible).toBe(false);
    expect(stripe.visible).toBe(false);

    // No truck hides the whole gauge.
    emptySim.state.truck = null;
    expect(updateCargoFillVisual(visual, emptySim)).toBeNull();
    expect(visual.visible).toBe(false);
    expect(bar.visible).toBe(false);
    expect(marker.visible).toBe(false);
    expect(stripe.visible).toBe(false);
    expect((visual.userData as CargoFillData).capacity).toBe(0);

    expect(() => updateCargoFillVisual(new THREE.Group(), emptySim)).toThrow(
      'not created by createCargoFillVisual',
    );
    disposeCargoFillVisual(visual);
  });

  test('cargo gauge disposal frees every geometry and material resource', () => {
    const visual = createCargoFillVisual();
    updateCargoFillVisual(visual, simWithTruck('small_truck', { typeId: 'grain', amount: 4 }));
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    visual.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      geometries.add(mesh.geometry);
      const material = mesh.material;
      if (Array.isArray(material)) {
        for (const entry of material) materials.add(entry);
      } else {
        materials.add(material);
      }
    });
    expect(geometries.size).toBe(5);
    expect(materials.size).toBe(5);

    let disposed = 0;
    for (const geometry of geometries) geometry.addEventListener('dispose', () => disposed++);
    for (const material of materials) material.addEventListener('dispose', () => disposed++);
    disposeCargoFillVisual(visual);
    expect(disposed).toBe(geometries.size + materials.size);
    expect(visual.children.length).toBe(0);
  });
});
