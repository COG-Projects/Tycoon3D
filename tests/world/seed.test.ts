import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { loadGame, saveGame } from '../../src/save';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import { generateHeights } from '../../src/sim/terrain';
import { generateTowns } from '../../src/sim/townGen';
import { createGridMesh, createTerrainSurface } from '../../src/render/terrain';

const SIZE = 128;
const SEED = 12345;

function enclosedWater(heights: number[], size: number): number {
  const edge = new Uint8Array(size * size);
  const queue: number[] = [];
  const push = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = y * size + x;
    if (heights[i] !== 0 || edge[i]) return;
    edge[i] = 1;
    queue.push(i);
  };
  for (let x = 0; x < size; x++) {
    push(x, 0);
    push(x, size - 1);
  }
  for (let y = 0; y < size; y++) {
    push(0, y);
    push(size - 1, y);
  }
  for (let k = 0; k < queue.length; k++) {
    const c = queue[k];
    const cx = c % size;
    const cy = (c / size) | 0;
    push(cx + 1, cy);
    push(cx - 1, cy);
    push(cx, cy + 1);
    push(cx, cy - 1);
  }
  let count = 0;
  for (let i = 0; i < heights.length; i++) {
    if (heights[i] === 0 && !edge[i]) count++;
  }
  return count;
}

describe('Agent 2 Systems world seed', () => {
  test('terrain has flat lowlands, hills, lakes and rivers', () => {
    const a = generateHeights(SIZE, SEED);
    const b = generateHeights(SIZE, SEED);
    expect(a).toEqual(b);
    let water = 0;
    let flat = 0;
    let hills = 0;
    for (const h of a) {
      if (h === 0) water++;
      else if (h === 1) flat++;
      else hills++;
    }
    expect(water).toBeGreaterThan(0);
    expect(flat).toBeGreaterThan(0);
    expect(hills).toBeGreaterThan(0);
    expect(enclosedWater(a, SIZE)).toBeGreaterThan(0);
  });

  test('towns and cities generate deterministically on flat land', () => {
    const heights = generateHeights(SIZE, SEED);
    const a = generateTowns(heights, SIZE, SEED, [], 100);
    const b = generateTowns(heights, SIZE, SEED, [], 100);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThanOrEqual(4);
    expect(new Set(a.map((t) => t.name)).size).toBe(a.length);
    for (const town of a) {
      expect(town.buildings.length).toBeGreaterThan(0);
      for (const building of town.buildings) {
        expect(heights[building.tile.y * SIZE + building.tile.x]).toBe(1);
      }
    }
  });

  test('tile grid mesh is built and starts hidden', () => {
    const heights = generateHeights(32, SEED);
    const surface = createTerrainSurface(heights, 32, new Uint8Array(32 * 32));
    const grid = createGridMesh(surface);
    expect(grid.name).toBe('tile-grid');
    expect(grid.visible).toBe(false);
    expect(grid.geometry.getAttribute('position').count).toBeGreaterThan(0);
  });

  test('map size, save version and town building block match the seed', () => {
    expect(SETTINGS.mapSize).toBe(128);
    expect(SAVE_VERSION).toBe(15);
    const sim = Simulation.newGame(SEED);
    expect(sim.state.towns.length).toBeGreaterThanOrEqual(4);
    const building = sim.state.towns[0].buildings[0];
    expect(sim.townBuildingAt(building.tile.x, building.tile.y)).not.toBeNull();
    expect(sim.checkRoad(building.tile.x, building.tile.y).ok).toBe(false);
  });

  test('save v11 round-trips towns and the single truck', () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
      key: (index: number) => Array.from(store.keys())[index] ?? null,
      get length() {
        return store.size;
      },
    };
    const previous = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = mockStorage;
    try {
      const sim = Simulation.newGame(SEED);
      expect(saveGame(sim.state).ok).toBe(true);
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) {
        expect(loaded.state.version).toBe(SAVE_VERSION);
        expect(loaded.state.mapSize).toBe(128);
        expect(loaded.state.seed).toBe(SEED);
        expect(loaded.state.towns.length).toBe(sim.state.towns.length);
      }
    } finally {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    }
  });
});
