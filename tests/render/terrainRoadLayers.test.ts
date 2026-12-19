import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { Renderer } from '../../src/render/renderer';
import { Simulation } from '../../src/sim/simulation';

const SEED = 12345;
const SIZE = 16;

function idx(x: number, y: number): number {
  return y * SIZE + x;
}

function makeSim(): Simulation {
  const sim = Simulation.newGame(SEED);
  sim.state.mapSize = SIZE;
  sim.state.heights = new Array<number>(SIZE * SIZE).fill(2);
  sim.state.roads = new Array<boolean>(SIZE * SIZE).fill(false);
  // One road ramp pair (height 2 to height 3) and one flat road tile.
  sim.state.heights[idx(4, 2)] = 3;
  sim.state.roads[idx(2, 2)] = true;
  sim.state.roads[idx(3, 2)] = true;
  sim.state.roads[idx(4, 2)] = true;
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

function makeFakeWebgl(): Record<string, unknown> & { renders: number } {
  const fake: Record<string, unknown> & { renders: number } = {
    renders: 0,
    setPixelRatio: () => {},
    setSize: () => {},
    render: () => {
      fake.renders += 1;
    },
  };
  return fake;
}

interface WindowStub {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  addEventListener: (type: string, listener: unknown) => void;
  removeEventListener: (type: string, listener: unknown) => void;
}

function installWindowStub(): () => void {
  const previous = (globalThis as { window?: unknown }).window;
  const listeners = new Map<string, Set<unknown>>();
  const stub: WindowStub = {
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    addEventListener: (type, listener) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener: (type, listener) => {
      listeners.get(type)?.delete(listener);
    },
  };
  (globalThis as { window?: unknown }).window = stub;
  return () => {
    (globalThis as { window?: unknown }).window = previous;
  };
}

function makeRenderer(): { renderer: Renderer } {
  const fake = makeFakeWebgl();
  const renderer = new Renderer({} as HTMLCanvasElement, fake as unknown as THREE.WebGLRenderer);
  return { renderer };
}

function firstGeometry(root: THREE.Object3D): THREE.BufferGeometry | undefined {
  let geometry: THREE.BufferGeometry | undefined;
  root.traverse((object) => {
    if (geometry) return;
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry) geometry = mesh.geometry;
  });
  return geometry;
}

describe('VIS-030 live terrain and road layers', () => {
  test('Renderer mounts the terrain layer and road layer groups in the live scene', () => {
    const restoreWindow = installWindowStub();
    try {
      const sim = makeSim();
      const { renderer } = makeRenderer();

      renderer.rebuildWorld(sim);
      renderer.sync(sim, 10);

      const terrainLayer = renderer.getTerrainLayer();
      const roadLayer = renderer.getRoadLayer();
      expect(terrainLayer).not.toBeNull();
      expect(roadLayer).not.toBeNull();
      if (!terrainLayer || !roadLayer) return;

      // Both VIS-001 layer groups are children of the live world group.
      expect(terrainLayer.name).toBe('terrain-layer');
      expect(roadLayer.name).toBe('road-layer');
      expect(renderer.scene.getObjectByName('terrain-layer')).toBe(terrainLayer);
      expect(renderer.scene.getObjectByName('road-layer')).toBe(roadLayer);
      expect(terrainLayer.parent).not.toBeNull();
      expect(roadLayer.parent).not.toBeNull();

      // The terrain layer carries the base terrain mesh plus the pad curbs layer.
      expect(terrainLayer.getObjectByName('terrain-layer-base')).toBeDefined();
      expect(terrainLayer.getObjectByName('terrain-layer-pad-curbs')).toBeDefined();
      // The road layer carries the grade-aware deck and markings.
      expect(roadLayer.getObjectByName('road-layer-deck')).toBeDefined();
      expect(roadLayer.getObjectByName('road-layer-markings')).toBeDefined();
      expect(roadLayer.userData.roadTiles).toBe(3);
      expect(roadLayer.userData.rampEdges).toBeGreaterThan(0);
      expect(renderer.getRoadDeckMesh()).not.toBeNull();

      // pickTile still raycasts the terrain layer and returns an in-bounds tile.
      const canvas = renderer.canvas as unknown as { getBoundingClientRect?: () => unknown };
      canvas.getBoundingClientRect = () => ({
        left: 0,
        top: 0,
        right: 800,
        bottom: 600,
        width: 800,
        height: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      const picked = renderer.pickTile(400, 300);
      expect(picked).not.toBeNull();
      if (!picked) return;
      expect(picked.x).toBeGreaterThanOrEqual(0);
      expect(picked.x).toBeLessThan(SIZE);
      expect(picked.y).toBeGreaterThanOrEqual(0);
      expect(picked.y).toBeLessThan(SIZE);

      renderer.dispose();
    } finally {
      restoreWindow();
    }
  });

  test('world reset disposes old layers and rebuilds both from the new world', () => {
    const restoreWindow = installWindowStub();
    try {
      const sim = makeSim();
      const { renderer } = makeRenderer();

      renderer.rebuildWorld(sim);
      renderer.sync(sim, 10);
      const firstTerrain = renderer.getTerrainLayer()!;
      const firstRoad = renderer.getRoadLayer()!;
      expect(firstTerrain).toBeTruthy();
      expect(firstRoad).toBeTruthy();
      const terrainGeometry = firstGeometry(firstTerrain);
      const roadGeometry = firstGeometry(firstRoad);
      expect(terrainGeometry).toBeDefined();
      expect(roadGeometry).toBeDefined();
      let terrainDisposed = false;
      let roadDisposed = false;
      terrainGeometry!.addEventListener('dispose', () => {
        terrainDisposed = true;
      });
      roadGeometry!.addEventListener('dispose', () => {
        roadDisposed = true;
      });

      // Reset the world: old layer groups are removed and disposed, new ones are mounted.
      const fresh = makeSim();
      renderer.rebuildWorld(fresh);
      renderer.sync(fresh, 11);

      expect(terrainDisposed).toBe(true);
      expect(roadDisposed).toBe(true);
      expect(firstTerrain.parent).toBeNull();
      expect(firstRoad.parent).toBeNull();
      const nextTerrain = renderer.getTerrainLayer()!;
      const nextRoad = renderer.getRoadLayer()!;
      expect(nextTerrain).not.toBe(firstTerrain);
      expect(nextRoad).not.toBe(firstRoad);
      expect(nextTerrain.parent).not.toBeNull();
      expect(nextRoad.parent).not.toBeNull();
      expect(renderer.scene.getObjectByName('terrain-layer')).toBe(nextTerrain);
      expect(renderer.scene.getObjectByName('road-layer')).toBe(nextRoad);

      renderer.dispose();
    } finally {
      restoreWindow();
    }
  });

  test('a road change rebuilds only the road layer and dispose frees both layers', () => {
    const restoreWindow = installWindowStub();
    try {
      const sim = makeSim();
      const { renderer } = makeRenderer();
      renderer.rebuildWorld(sim);
      renderer.sync(sim, 10);

      const terrainBefore = renderer.getTerrainLayer()!;
      const roadBefore = renderer.getRoadLayer()!;
      expect(roadBefore.userData.roadTiles).toBe(3);
      const roadGeometry = firstGeometry(roadBefore)!;
      let disposed = false;
      roadGeometry.addEventListener('dispose', () => {
        disposed = true;
      });

      // Build one more road through the simulation: sync rebuilds the road layer only.
      sim.state.roads[idx(5, 2)] = true;
      sim.roadVersion += 1;
      renderer.sync(sim, 11);
      expect(disposed).toBe(true);
      expect(roadBefore.parent).toBeNull();
      const roadAfter = renderer.getRoadLayer()!;
      expect(roadAfter).not.toBe(roadBefore);
      expect(roadAfter.userData.roadTiles).toBe(4);
      const terrainAfter = renderer.getTerrainLayer()!;
      expect(terrainAfter).not.toBeNull();
      expect(terrainAfter.parent).not.toBeNull();

      renderer.dispose();
      expect(renderer.getTerrainLayer()).toBeNull();
      expect(renderer.getRoadLayer()).toBeNull();
      expect(renderer.getRoadDeckMesh()).toBeNull();
      expect(terrainBefore.parent).toBeNull();
      expect(terrainAfter.parent).toBeNull();
      expect(roadAfter.parent).toBeNull();
      expect(() => renderer.dispose()).not.toThrow();
    } finally {
      restoreWindow();
    }
  });
});
