import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { createCompanyLivery, createCustomLivery } from '../../src/data/vehicles/liveries';
import { Renderer } from '../../src/render/renderer';
import { readCompanyLivery } from '../../src/render/truck';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { GameState, TileCoord } from '../../src/sim/types';

const SEED = 2024;
const CURRENT_KEY = `tycoon3d.save.v${SAVE_VERSION}`;

interface MemoryStorage {
  restore: () => void;
  store: Map<string, string>;
}

function installMemoryStorage(): MemoryStorage {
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
  return {
    store,
    restore: () => {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
}

interface WindowStub {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  addEventListener: (type: string, listener: unknown) => void;
}

function installWindowStub(): () => void {
  const previous = (globalThis as { window?: unknown }).window;
  const stub: WindowStub = {
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    addEventListener: () => {},
  };
  (globalThis as { window?: unknown }).window = stub;
  return () => {
    (globalThis as { window?: unknown }).window = previous;
  };
}

function makeFakeWebgl(): { renders: number; setPixelRatio: () => void; setSize: () => void; render: () => void } {
  const fake = {
    renders: 0,
    setPixelRatio: () => {},
    setSize: () => {},
    render: () => {
      fake.renders++;
    },
  };
  return fake;
}

function meshColors(group: THREE.Group): { cab: number; box: number } {
  const cab = group.getObjectByName('cab');
  const cargo = group.getObjectByName('cargo');
  if (!(cab instanceof THREE.Mesh) || !(cargo instanceof THREE.Mesh)) {
    throw new Error('Truck mesh is missing its cab or cargo box.');
  }
  return {
    cab: (cab.material as THREE.MeshLambertMaterial).color.getHex(),
    box: (cargo.material as THREE.MeshLambertMaterial).color.getHex(),
  };
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function buildTruckGame(seed: number): Simulation {
  const sim = Simulation.newGame(seed);
  let found: TileCoord | null = null;
  for (let y = 0; y < sim.size && !found; y++) {
    for (let x = 0; x + 1 < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x + 1, y)) continue;
      if (!sim.buildRoad(x, y).ok || !sim.buildRoad(x + 1, y).ok) continue;
      if (!sim.buyTruck(x, y).ok) continue;
      found = { x, y };
      break;
    }
  }
  if (!found) throw new Error('Could not build a road and truck.');
  return sim;
}

function cloneRaw(state: GameState): Record<string, unknown> {
  return JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
}

// v9 save from before the typed livery field: no company.livery.
function toPreLiveryV9(state: GameState): Record<string, unknown> {
  const raw = cloneRaw(state);
  const company = raw.company as Record<string, unknown>;
  delete company.livery;
  raw.version = 9;
  return raw;
}

// v8 save: no livery and no v9 recipe/demand runtime maps.
function toV8(state: GameState): Record<string, unknown> {
  const raw = toPreLiveryV9(state);
  delete raw.recipes;
  delete raw.consumerDemand;
  raw.version = 8;
  return raw;
}

// v7 save: no company/fleet fields either.
function toV7(state: GameState): Record<string, unknown> {
  const raw = toV8(state);
  delete raw.company;
  delete raw.vehicles;
  delete raw.routes;
  delete raw.groups;
  delete raw.unlocks;
  delete raw.ledger;
  raw.version = 7;
  return raw;
}

// v6 towns only hold id, name and center tile.
function toV6(state: GameState): Record<string, unknown> {
  const raw = toV7(state);
  raw.towns = (raw.towns as Array<Record<string, unknown>>).map((t) => ({
    id: t.id,
    name: t.name,
    tile: t.tile,
  }));
  raw.version = 6;
  return raw;
}

// v5 saves have no towns yet.
function toV5(state: GameState): Record<string, unknown> {
  const raw = toV6(state);
  delete raw.towns;
  raw.version = 5;
  return raw;
}

describe('VEH-014 typed company livery and save v10', () => {
  test('new games start with SAVE_VERSION 10 and the typed company_red livery', () => {
    expect(SAVE_VERSION).toBe(11);
    const state = Simulation.newGame(SEED).state;
    expect(state.version).toBe(11);
    expect(state.company.livery).toEqual(createCompanyLivery('company_red'));
    expect(state.company.livery).toEqual(createCompanyLivery());
    expect(readCompanyLivery(state)).toEqual(createCompanyLivery('company_red'));
  });

  test('save and load round-trip the chosen livery under the v10 key', () => {
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(SEED);
      const custom = createCustomLivery(0x112233, 0x445566, 'band');
      sim.state.company.livery = custom;

      expect(validateGameState(JSON.parse(JSON.stringify(sim.state)))).not.toBeNull();
      expect(saveGame(sim.state).ok).toBe(true);
      expect(storage.store.has(CURRENT_KEY)).toBe(true);
      expect(hasSave()).toBe(true);

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(11);
      expect(loaded.state.company.livery).toEqual(custom);
      expect(readCompanyLivery(loaded.state)).toEqual(custom);
      expect(loaded.state).toEqual(sim.state);

      // Preset liveries round-trip too.
      const blue = createCompanyLivery('ocean_blue');
      sim.state.company.livery = blue;
      expect(saveGame(sim.state).ok).toBe(true);
      const loadedBlue = loadGame();
      expect(loadedBlue.ok).toBe(true);
      if (!loadedBlue.ok) return;
      expect(loadedBlue.state.company.livery).toEqual(blue);
      expect(readCompanyLivery(loadedBlue.state)).toEqual(blue);
    } finally {
      storage.restore();
    }
  });

  test('migration from v5, v6, v7 and v8 saves reaches v10 with company_red', () => {
    const fresh = Simulation.newGame(SEED).state;
    for (const make of [toV5, toV6, toV7, toV8]) {
      const legacy = make(fresh);
      const migrated = validateGameState(legacy);
      expect(migrated).not.toBeNull();
      if (!migrated) continue;
      expect(migrated.version).toBe(11);
      expect(migrated.company.livery).toEqual(createCompanyLivery('company_red'));
      expect(migrated.company.name).toBe('Tycoon Transport');
      expect(migrated.company.cash).toBe(fresh.money);
      expect(readCompanyLivery(migrated)).toEqual(createCompanyLivery('company_red'));
    }
  });

  test('pre-livery v9 saves migrate to v10 with company_red and keep recipe/demand state', () => {
    const fresh = Simulation.newGame(SEED).state;
    const preLivery = toPreLiveryV9(fresh);
    const migrated = validateGameState(preLivery);
    expect(migrated).not.toBeNull();
    if (!migrated) return;
    expect(migrated.version).toBe(11);
    expect(migrated.company.livery).toEqual(createCompanyLivery('company_red'));
    expect(migrated.recipes).toEqual(fresh.recipes);
    expect(migrated.consumerDemand).toEqual(fresh.consumerDemand);
    expect(migrated.industries).toEqual(fresh.industries);
    expect(migrated.towns).toEqual(fresh.towns);

    // A v9 save that already carries a valid custom livery keeps it.
    const withLivery = toPreLiveryV9(fresh);
    const custom = createCustomLivery(0x0a0b0c, 0xd0e0f0, 'stripe');
    (withLivery.company as Record<string, unknown>).livery = custom;
    const kept = validateGameState(withLivery);
    expect(kept).not.toBeNull();
    if (!kept) return;
    expect(kept.version).toBe(11);
    expect(kept.company.livery).toEqual(custom);
  });

  test('invalid saved livery falls back to company_red on migration, load and read', () => {
    const fresh = Simulation.newGame(SEED).state;
    const blue = createCompanyLivery('ocean_blue');
    const invalid = { ...blue, primaryColor: 0xffffff };

    // Migration normalizes an invalid livery on an older save.
    const badV9 = toPreLiveryV9(fresh);
    (badV9.company as Record<string, unknown>).livery = invalid;
    const migrated = validateGameState(badV9);
    expect(migrated).not.toBeNull();
    if (!migrated) return;
    expect(migrated.version).toBe(11);
    expect(migrated.company.livery).toEqual(createCompanyLivery('company_red'));

    // A current v10 state with invalid livery still reads as company_red.
    const badCurrent = Simulation.newGame(SEED);
    (badCurrent.state.company as unknown as { livery: unknown }).livery = invalid;
    expect(readCompanyLivery(badCurrent.state)).toEqual(createCompanyLivery('company_red'));
    (badCurrent.state.company as unknown as { livery: unknown }).livery = 'ocean_blue';
    expect(readCompanyLivery(badCurrent.state)).toEqual(createCompanyLivery('company_red'));
    (badCurrent.state.company as unknown as { livery: unknown }).livery = undefined;
    expect(readCompanyLivery(badCurrent.state)).toEqual(createCompanyLivery('company_red'));

    // Loading a v10 state through Simulation.loadState normalizes invalid livery to company_red.
    const loaded = Simulation.newGame(SEED + 1);
    const state = Simulation.newGame(SEED).state;
    (state.company as unknown as { livery: unknown }).livery = invalid;
    loaded.loadState(state);
    expect(loaded.state.company.livery).toEqual(createCompanyLivery('company_red'));
    expect(loaded.state.version).toBe(11);
  });

  test('renderer keeps the loaded truck colors on reload without a version regression', () => {
    const restoreWindow = installWindowStub();
    const storage = installMemoryStorage();
    try {
      const sim = buildTruckGame(SEED);
      const custom = createCustomLivery(0x112233, 0x445566, 'band');
      sim.state.company.livery = custom;
      expect(saveGame(sim.state).ok).toBe(true);
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(11);

      const restored = Simulation.newGame(SEED + 7);
      restored.loadState(loaded.state);
      expect(restored.state.version).toBe(11);
      expect(restored.state.company.livery).toEqual(custom);

      const renderer = new Renderer(
        {} as HTMLCanvasElement,
        makeFakeWebgl() as unknown as THREE.WebGLRenderer,
      );
      renderer.rebuildWorld(restored);
      renderer.sync(restored, 10);
      const truck = renderer.scene.getObjectByName('truck') as THREE.Group | undefined;
      expect(truck).toBeDefined();
      if (!truck) return;
      expect(meshColors(truck)).toEqual({ cab: 0x112233, box: 0x445566 });
      expect(restored.state.version).toBe(11);

      // A pre-livery v9 save migrated and loaded renders the default company_red colors.
      const preLivery = toPreLiveryV9(sim.state);
      const migrated = validateGameState(preLivery);
      expect(migrated).not.toBeNull();
      if (!migrated) return;
      const oldSim = Simulation.newGame(SEED + 8);
      oldSim.loadState(migrated);
      const second = new Renderer(
        {} as HTMLCanvasElement,
        makeFakeWebgl() as unknown as THREE.WebGLRenderer,
      );
      second.rebuildWorld(oldSim);
      second.sync(oldSim, 10);
      const oldTruck = second.scene.getObjectByName('truck') as THREE.Group | undefined;
      expect(oldTruck).toBeDefined();
      if (!oldTruck) return;
      expect(meshColors(oldTruck)).toEqual({ cab: 0xd6493a, box: 0xf1ede2 });
      expect(oldSim.state.version).toBe(11);
    } finally {
      storage.restore();
      restoreWindow();
    }
  });
});
