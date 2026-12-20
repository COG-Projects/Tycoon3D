import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { Renderer } from '../../src/render/renderer';
import { Simulation } from '../../src/sim/simulation';
import { generateTerrainFeatures } from '../../src/sim/world/features';

// VIS-031: the live Renderer mounts rivers and harvestable forests from the world state and
// the one-way road arrows from state.oneWay, and cleans both groups up on rebuild and dispose.

const SEED = 12345;
const SIZE = 16;

interface WindowStub {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  addEventListener: (type: string, listener: unknown) => void;
  removeEventListener: (type: string, listener: unknown) => void;
}

function installWindowStub(): () => void {
  const previous = (globalThis as { window?: unknown }).window;
  const stub: WindowStub = {
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as { window?: unknown }).window = stub;
  return () => {
    (globalThis as { window?: unknown }).window = previous;
  };
}

function makeRenderer(): Renderer {
  const fake = {
    setPixelRatio: () => {},
    setSize: () => {},
    render: () => {},
  };
  return new Renderer({} as HTMLCanvasElement, fake as unknown as THREE.WebGLRenderer);
}

function idx(x: number, y: number): number {
  return y * SIZE + x;
}

// Flat saved world: the feature generator carves one river and plants harvestable forests on it.
function makeSim(): Simulation {
  const sim = Simulation.newGame(SEED);
  sim.state.mapSize = SIZE;
  sim.state.seed = SEED;
  sim.state.heights = new Array<number>(SIZE * SIZE).fill(2);
  sim.state.roads = new Array<boolean>(SIZE * SIZE).fill(false);
  sim.state.oneWay = undefined;
  sim.state.money = 5_000_000;
  sim.state.truck = null;
  sim.state.vehicles = [];
  sim.state.routes = [];
  sim.state.groups = [];
  sim.state.depots = [];
  sim.state.stations = [];
  sim.state.industries = [];
  sim.state.towns = [];
  return sim;
}

function addOneWay(sim: Simulation): void {
  sim.state.roads[idx(2, 2)] = true;
  sim.state.roads[idx(3, 2)] = true;
  sim.state.oneWay = {
    version: 1,
    tiles: [{ x: 2, y: 2, direction: 'east' }],
    edges: [{ from: { x: 2, y: 2 }, to: { x: 3, y: 2 }, direction: 'east' }],
  };
}

function countNamed(root: THREE.Object3D, name: string): number {
  let count = 0;
  root.traverse((object) => {
    if (object.name === name) count += 1;
  });
  return count;
}

function trackDispose(mesh: THREE.Mesh): { readonly disposed: () => boolean } {
  let disposed = false;
  mesh.geometry.addEventListener('dispose', () => {
    disposed = true;
  });
  return { disposed: () => disposed };
}

describe('VIS-031 live Renderer terrain features and one-way arrows', () => {
  test('mounts river, harvestable forest and one-way arrow groups from the saved world state', () => {
    const restoreWindow = installWindowStub();
    try {
      const sim = makeSim();
      addOneWay(sim);
      const expected = generateTerrainFeatures(sim.state);
      expect(expected.rivers.length).toBeGreaterThan(0);
      expect(expected.rivers.reduce((sum, river) => sum + river.tiles.length, 0)).toBeGreaterThan(0);
      const harvestable = expected.forests.reduce(
        (sum, forest) => sum + forest.tiles.filter((tile) => tile.harvestable).length,
        0,
      );
      expect(harvestable).toBeGreaterThan(0);

      const renderer = makeRenderer();
      renderer.rebuildWorld(sim);
      renderer.sync(sim, 10);

      const features = renderer.scene.getObjectByName('terrain-features') as THREE.Group | undefined;
      expect(features).toBeDefined();
      expect(features!.name).toBe('terrain-features');
      expect(features!.getObjectByName('terrain-features-rivers')).toBeDefined();
      expect(features!.getObjectByName('terrain-features-forests')).toBeDefined();
      expect(features!.userData.riverCount).toBe(expected.rivers.length);
      expect(features!.userData.forestCount).toBe(expected.forests.length);
      expect(features!.userData.harvestableTiles).toBe(harvestable);

      const markers = renderer.scene.getObjectByName('one-way-road-markers') as THREE.Group | undefined;
      expect(markers).toBeDefined();
      expect(markers!.name).toBe('one-way-road-markers');
      expect(markers!.getObjectByName('one-way-arrows')).toBeDefined();
      expect(markers!.userData.markerCount).toBe(2);
      expect(markers!.userData.tileCount).toBe(1);
      expect(markers!.userData.edgeCount).toBe(1);

      expect(countNamed(renderer.scene, 'terrain-features')).toBe(1);
      expect(countNamed(renderer.scene, 'one-way-road-markers')).toBe(1);
      renderer.dispose();
    } finally {
      restoreWindow();
    }
  });

  test('sync replaces one-way arrows when the marks change and removes them when cleared', () => {
    const restoreWindow = installWindowStub();
    try {
      const sim = makeSim();
      addOneWay(sim);
      const renderer = makeRenderer();
      renderer.rebuildWorld(sim);
      renderer.sync(sim, 10);
      const first = renderer.scene.getObjectByName('one-way-road-markers') as THREE.Group;

      // A mark change without a road rebuild still updates the live arrow group.
      sim.state.oneWay = { version: 1, tiles: [{ x: 3, y: 2, direction: 'east' }], edges: [] };
      renderer.sync(sim, 10.1);
      const second = renderer.scene.getObjectByName('one-way-road-markers') as THREE.Group | undefined;
      expect(second).toBeDefined();
      expect(second).not.toBe(first);
      expect(second!.userData.markerCount).toBe(1);
      expect(countNamed(renderer.scene, 'one-way-road-markers')).toBe(1);

      // Clearing the one-way state removes the arrows. The terrain features stay mounted.
      sim.state.oneWay = undefined;
      renderer.sync(sim, 10.2);
      expect(renderer.scene.getObjectByName('one-way-road-markers')).toBeUndefined();
      expect(renderer.scene.getObjectByName('terrain-features')).toBeDefined();

      // Marks on non-road tiles are ignored and leave no empty arrow group behind.
      sim.state.oneWay = { version: 1, tiles: [{ x: 9, y: 9, direction: 'north' }], edges: [] };
      renderer.sync(sim, 10.3);
      expect(renderer.scene.getObjectByName('one-way-road-markers')).toBeUndefined();
      renderer.dispose();
    } finally {
      restoreWindow();
    }
  });

  test('rebuild and dispose free the feature and one-way groups without duplicates', () => {
    const restoreWindow = installWindowStub();
    try {
      const sim = makeSim();
      addOneWay(sim);
      const renderer = makeRenderer();
      renderer.rebuildWorld(sim);
      renderer.sync(sim, 10);

      const firstFeatures = renderer.scene.getObjectByName('terrain-features') as THREE.Group;
      const firstMarkers = renderer.scene.getObjectByName('one-way-road-markers') as THREE.Group;
      const river = trackDispose(firstFeatures.getObjectByName('terrain-features-rivers') as THREE.Mesh);
      const arrows = trackDispose(firstMarkers.getObjectByName('one-way-arrows') as THREE.Mesh);

      // A world rebuild replaces both groups and disposes the old geometries.
      renderer.rebuildWorld(sim);
      renderer.sync(sim, 11);
      expect(river.disposed()).toBe(true);
      expect(arrows.disposed()).toBe(true);
      const secondFeatures = renderer.scene.getObjectByName('terrain-features') as THREE.Group;
      const secondMarkers = renderer.scene.getObjectByName('one-way-road-markers') as THREE.Group;
      expect(secondFeatures).not.toBe(firstFeatures);
      expect(secondMarkers).not.toBe(firstMarkers);
      expect(countNamed(renderer.scene, 'terrain-features')).toBe(1);
      expect(countNamed(renderer.scene, 'one-way-road-markers')).toBe(1);
      expect(secondFeatures.getObjectByName('terrain-features-forests')).toBeDefined();

      const forest = trackDispose(secondFeatures.getObjectByName('terrain-features-forests') as THREE.Mesh);
      const arrowsAgain = trackDispose(secondMarkers.getObjectByName('one-way-arrows') as THREE.Mesh);
      renderer.dispose();
      expect(forest.disposed()).toBe(true);
      expect(arrowsAgain.disposed()).toBe(true);
      expect(renderer.scene.getObjectByName('terrain-features')).toBeUndefined();
      expect(renderer.scene.getObjectByName('one-way-road-markers')).toBeUndefined();
      expect(countNamed(renderer.scene, 'terrain-features')).toBe(0);
      expect(countNamed(renderer.scene, 'one-way-road-markers')).toBe(0);
    } finally {
      restoreWindow();
    }
  });
});
