import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_MAP_SIZE,
  MAP_SIZE_LARGE,
  MAP_SIZE_SMALL,
  MAP_SIZES,
  SETTINGS,
} from '../../src/data/settings';
import { readRenderState } from '../../src/render/seams';
import { createRngState } from '../../src/sim/rng';
import { Simulation } from '../../src/sim/simulation';
import {
  createNewGameStateWithMapSize,
  createNewGameWithMapSize,
  generateWorld,
  inMapBounds,
  isSupportedMapSize,
  loadGameWithMapSize,
  mapTileCount,
  normalizeMapSize,
  saveGameWithMapSize,
  tileCoordAt,
  tileIndex,
  tileIndexAt,
  validateGameStateWithMapSize,
} from '../../src/sim/world/mapSize';

type StorageShim = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
};

const shared = new Map<number, Simulation>();
function sharedSim(size: number): Simulation {
  let sim = shared.get(size);
  if (!sim) {
    sim = createNewGameWithMapSize(size, 2024);
    shared.set(size, sim);
  }
  return sim;
}

describe('FND-009 map size support for 128 and 256', () => {
  test('settings expose both sizes and indexing helpers work on either map size', () => {
    expect(MAP_SIZES).toEqual([128, 256]);
    expect(MAP_SIZE_SMALL).toBe(128);
    expect(MAP_SIZE_LARGE).toBe(256);
    expect(DEFAULT_MAP_SIZE).toBe(128);
    expect(SETTINGS.mapSize).toBe(128);

    expect(isSupportedMapSize(128)).toBe(true);
    expect(isSupportedMapSize(256)).toBe(true);
    for (const bad of [64, 192, 0, -128, 128.5, '128', null, undefined, Number.NaN]) {
      expect(isSupportedMapSize(bad)).toBe(false);
    }
    expect(normalizeMapSize(128)).toBe(128);
    expect(normalizeMapSize(256)).toBe(256);
    for (const bad of [64, 192, 0, -128, 128.5, '256', null, Number.NaN]) {
      expect(() => normalizeMapSize(bad)).toThrow(RangeError);
      expect(() => normalizeMapSize(bad)).toThrow('Unsupported map size');
    }

    expect(mapTileCount(128)).toBe(16384);
    expect(mapTileCount(256)).toBe(65536);
    expect(() => mapTileCount(0)).toThrow(RangeError);
    expect(() => mapTileCount(1.5)).toThrow(RangeError);

    for (const size of MAP_SIZES) {
      expect(inMapBounds(size, 0, 0)).toBe(true);
      expect(inMapBounds(size, size - 1, size - 1)).toBe(true);
      expect(inMapBounds(size, size, 0)).toBe(false);
      expect(inMapBounds(size, 0, size)).toBe(false);
      expect(inMapBounds(size, -1, 0)).toBe(false);
      expect(inMapBounds(size, 0, -1)).toBe(false);
      expect(inMapBounds(size, 0.5, 0)).toBe(false);
      expect(inMapBounds(size, Number.NaN, 0)).toBe(false);

      expect(tileIndexAt(size, 0, 0)).toBe(0);
      expect(tileIndexAt(size, size - 1, 0)).toBe(size - 1);
      expect(tileIndexAt(size, 0, 1)).toBe(size);
      expect(tileIndexAt(size, size - 1, size - 1)).toBe(size * size - 1);
      expect(tileIndexAt(size, size, 0)).toBeNull();
      expect(tileIndexAt(size, 0, size)).toBeNull();
      expect(tileIndexAt(size, -1, 0)).toBeNull();
      expect(tileIndexAt(size, 1, Number.NaN)).toBeNull();
      expect(tileIndex(size, size - 1, size - 1)).toBe(size * size - 1);

      for (const [x, y] of [
        [0, 0],
        [size - 1, 0],
        [0, size - 1],
        [size - 1, size - 1],
        [3, 7],
        [Math.floor(size / 2), Math.floor(size / 3)],
      ] as const) {
        const index = tileIndex(size, x, y);
        expect(index).toBe(y * size + x);
        expect(tileCoordAt(size, index)).toEqual({ x, y });
      }
      expect(tileCoordAt(size, size * size - 1)).toEqual({ x: size - 1, y: size - 1 });
      expect(tileCoordAt(size, size * size)).toBeNull();
      expect(tileCoordAt(size, -1)).toBeNull();
      expect(tileCoordAt(size, 1.5)).toBeNull();
      expect(() => tileIndex(size, size, 0)).toThrow(RangeError);
      expect(() => tileIndex(size, 0, -1)).toThrow(RangeError);
      expect(() => tileIndex(size, 0.5, 0)).toThrow(RangeError);
    }
    // A 256 index beyond the 128 map range is invalid on the smaller map.
    expect(tileCoordAt(128, 16384)).toBeNull();
    expect(tileCoordAt(256, 65535)).toEqual({ x: 255, y: 255 });
    expect(tileCoordAt(128, 65535)).toBeNull();
    expect(tileIndexAt(256, 255, 255)).toBe(65535);
    expect(tileIndexAt(128, 128, 128)).toBeNull();
  });

  test('new games generate 128x128 and 256x256 worlds, use mapSize in renderer seams, and simulate', () => {
    for (const size of MAP_SIZES) {
      const sim = sharedSim(size);
      expect(sim.state.mapSize).toBe(size);
      expect(sim.size).toBe(size);
      expect(sim.index(0, 0)).toBe(0);
      expect(sim.index(size - 1, size - 1)).toBe(size * size - 1);
      expect(sim.inBounds(size - 1, size - 1)).toBe(true);
      expect(sim.inBounds(size, 0)).toBe(false);

      expect(sim.state.heights).toHaveLength(size * size);
      expect(sim.state.roads).toHaveLength(size * size);
      expect(sim.state.heights.every((h) => Number.isInteger(h) && h >= 0 && h <= 6)).toBe(true);
      expect(sim.state.industries.length).toBeGreaterThan(0);
      expect(sim.state.towns.length).toBeGreaterThan(0);
      expect(sim.state.rngState).toEqual(createRngState(2024));
      for (const ind of sim.state.industries) {
        expect(ind.tiles.length).toBeGreaterThan(0);
        for (const tile of ind.tiles) expect(tileIndexAt(size, tile.x, tile.y)).not.toBeNull();
      }
      for (const town of sim.state.towns) {
        expect(tileIndexAt(size, town.tile.x, town.tile.y)).not.toBeNull();
        expect(town.buildings.length).toBeGreaterThan(0);
        for (const building of town.buildings) {
          expect(tileIndexAt(size, building.tile.x, building.tile.y)).not.toBeNull();
        }
      }

      // The same seed generates the same world through generateWorld and the state factory.
      const world = generateWorld(size, 2024);
      expect(world.mapSize).toBe(size);
      expect(world.seed).toBe(2024);
      expect(world.heights).toEqual(sim.state.heights);
      expect(world.industries).toEqual(sim.state.industries);
      expect(world.towns).toEqual(sim.state.towns);
      expect(world.nextId).toBe(sim.state.nextId);
      const state = createNewGameStateWithMapSize(size, 2024);
      expect(state.mapSize).toBe(size);
      expect(state.seed).toBe(2024);
      expect(state.heights).toEqual(sim.state.heights);
      expect(state.industries).toEqual(sim.state.industries);
      expect(state.towns).toEqual(sim.state.towns);
      expect(state.roads).toHaveLength(size * size);
      expect(state.rngState).toEqual(createRngState(2024));

      // Renderer seams read dimensions from state.mapSize, never a 128 constant.
      const view = readRenderState({ state: sim.state });
      expect(view.mapSize).toBe(size);
      expect(view.heights).toHaveLength(size * size);
      expect(view.roads).toHaveLength(size * size);
      expect(view.inBounds(size - 1, size - 1)).toBe(true);
      expect(view.inBounds(size, 0)).toBe(false);
      expect(view.inBounds(-1, size - 1)).toBe(false);

      // The simulation advances with the larger state as well.
      expect(() => sim.tick()).not.toThrow();
      expect(sim.state.mapSize).toBe(size);
      expect(sim.state.heights).toHaveLength(size * size);
    }
    expect(createNewGameStateWithMapSize(128, 2024).heights).not.toEqual(
      generateWorld(128, 2025).heights,
    );
  });

  test('saves store mapSize and load back 128x128 and 256x256 through the map-size loaders', () => {
    const globalStore = globalThis as unknown as { localStorage?: StorageShim };
    const previous = globalStore.localStorage;
    const map = new Map<string, string>();
    const fake: StorageShim = {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        map.set(key, value);
      },
      removeItem: (key) => {
        map.delete(key);
      },
      clear: () => {
        map.clear();
      },
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: fake,
      configurable: true,
      writable: true,
    });
    try {
      for (const size of MAP_SIZES) {
        const sim = sharedSim(size);
        expect(SETTINGS.mapSize).toBe(128);
        expect(saveGameWithMapSize(sim.state)).toEqual({ ok: true });

        const rawValues = [...map.values()];
        expect(rawValues).toHaveLength(1);
        const raw = rawValues[0]!;
        const parsed = JSON.parse(raw) as {
          mapSize: number;
          heights: number[];
          roads: boolean[];
          industries: unknown[];
          towns: unknown[];
          rngState: unknown;
        };
        expect(parsed.mapSize).toBe(size);
        expect(parsed.heights).toHaveLength(size * size);
        expect(parsed.roads).toHaveLength(size * size);
        expect(parsed.industries).toEqual(sim.state.industries);
        expect(parsed.towns).toEqual(sim.state.towns);
        expect(parsed.rngState).toEqual(sim.state.rngState);

        const loaded = loadGameWithMapSize();
        expect(loaded.ok).toBe(true);
        if (!loaded.ok) throw new Error(`expected ${size} map save to load`);
        expect(loaded.state.mapSize).toBe(size);
        expect(loaded.state.heights).toHaveLength(size * size);
        expect(loaded.state.roads).toHaveLength(size * size);
        expect(loaded.state.heights).toEqual(sim.state.heights);
        expect(loaded.state.industries).toEqual(sim.state.industries);
        expect(loaded.state.towns).toEqual(sim.state.towns);
        expect(loaded.state.rngState).toEqual(sim.state.rngState);
        // Loading one size must restore the default settings for the rest of the app.
        expect(SETTINGS.mapSize).toBe(128);

        const validated = validateGameStateWithMapSize(parsed);
        expect(validated).not.toBeNull();
        expect(validated!.mapSize).toBe(size);
        expect(validated!.heights).toEqual(parsed.heights);
        expect(SETTINGS.mapSize).toBe(128);

        // Corrupt saves are rejected and still leave SETTINGS unchanged.
        expect(
          validateGameStateWithMapSize({ ...parsed, heights: parsed.heights.slice(0, 2) }),
        ).toBeNull();
        expect(validateGameStateWithMapSize({ ...parsed, mapSize: 192 })).toBeNull();
        expect(SETTINGS.mapSize).toBe(128);

        // A loaded 256 state runs in a new Simulation and keeps its map size.
        const resumed = Simulation.newGame(1);
        resumed.loadState(loaded.state);
        expect(resumed.state.mapSize).toBe(size);
        expect(resumed.size).toBe(size);
        expect(() => resumed.tick()).not.toThrow();
        expect(resumed.state.mapSize).toBe(size);
        expect(resumed.state.heights).toHaveLength(size * size);
        expect(SETTINGS.mapSize).toBe(128);
      }
    } finally {
      if (previous === undefined) {
        delete globalStore.localStorage;
      } else {
        Object.defineProperty(globalThis, 'localStorage', {
          value: previous,
          configurable: true,
          writable: true,
        });
      }
    }
    expect(globalStore.localStorage).toBe(previous);
    expect(SETTINGS.mapSize).toBe(128);
  });
});
