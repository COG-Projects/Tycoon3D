import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
import { addVehicle } from '../../src/sim/fleet/state';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { GameState, TileCoord } from '../../src/sim/types';

const SEED = 2024;
const TRUCK_COUNT = 100;
const STORAGE_KEY = `tycoon3d.save.v${SAVE_VERSION}`;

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

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findFreeLand(sim: Simulation): TileCoord {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (isFreeLand(sim, x, y)) return { x, y };
    }
  }
  throw new Error('Generated map has no free land tile');
}

// Deterministic 100-truck state: one depot-free fleet route with 100 idle trucks on free land,
// then enough ticks to advance the date and charge daily running costs.
function buildHundredTruckState(seed: number): GameState {
  const sim = Simulation.newGame(seed);
  const tile = findFreeLand(sim);
  const routeId = sim.state.nextId++;
  sim.state.routes.push({
    id: routeId,
    name: 'Route 1',
    transport: 'truck',
    orders: [],
    groupId: null,
  });
  const fleet = sim.fleet;
  for (let i = 0; i < TRUCK_COUNT; i++) {
    addVehicle(
      fleet,
      {
        name: `Truck ${i + 1}`,
        transport: 'truck',
        typeId: SETTINGS.defaultTruckTypeId,
        routeId,
        tile: { x: tile.x, y: tile.y },
      },
      () => sim.state.nextId++,
    );
  }
  for (let k = 0; k < SETTINGS.ticksPerDay + 5; k++) sim.tick();
  return sim.state;
}

describe('FND-012 deterministic 100-truck save round-trip', () => {
  test('a 100-truck state saves, loads and deep-equals the original after normalization', () => {
    const storage = installMemoryStorage();
    try {
      const state = buildHundredTruckState(SEED);
      expect(state.vehicles.length).toBe(TRUCK_COUNT);
      expect(state.vehicles.every((v) => v.transport === 'truck')).toBe(true);
      expect(state.routes.length).toBe(1);
      expect(state.day).toBe(1);
      expect(state.tickInDay).toBe(5);
      expect(state.money).not.toBe(SETTINGS.startingMoney);
      expect(state.vehicles[0].runningCostTotal).toBeGreaterThan(0);

      // Normalize through JSON the same way a save file does, then validate.
      const normalized = JSON.parse(JSON.stringify(state)) as GameState;
      const validated = validateGameState(normalized);
      expect(validated).not.toBeNull();
      if (!validated) return;
      expect(validated).toEqual(state);
      expect(validated.vehicles.length).toBe(TRUCK_COUNT);

      expect(hasSave()).toBe(false);
      expect(saveGame(state)).toEqual({ ok: true });
      expect(hasSave()).toBe(true);
      expect(storage.store.has(STORAGE_KEY)).toBe(true);

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state).toEqual(state);
      expect(loaded.state).toEqual(normalized);
      expect(loaded.state.vehicles.length).toBe(TRUCK_COUNT);
      expect(loaded.state.vehicles).toEqual(state.vehicles);
      expect(loaded.state.routes).toEqual(state.routes);
      expect(JSON.stringify(loaded.state)).toBe(JSON.stringify(state));

      // Saving the loaded state again keeps the exact same JSON.
      storage.store.clear();
      expect(saveGame(loaded.state)).toEqual({ ok: true });
      expect(storage.store.get(STORAGE_KEY)).toBe(JSON.stringify(state));
    } finally {
      storage.restore();
    }
  });

  test('runs twice with the same seed and produces identical JSON', () => {
    const first = buildHundredTruckState(SEED);
    const second = buildHundredTruckState(SEED);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first).toEqual(second);
    expect(first.vehicles.length).toBe(TRUCK_COUNT);

    const storage = installMemoryStorage();
    try {
      expect(saveGame(first)).toEqual({ ok: true });
      const firstStored = storage.store.get(STORAGE_KEY);
      expect(firstStored).toBe(JSON.stringify(first));
      expect(saveGame(second)).toEqual({ ok: true });
      expect(storage.store.get(STORAGE_KEY)).toBe(firstStored);

      const loadedFirst = loadGame();
      expect(loadedFirst.ok).toBe(true);
      if (!loadedFirst.ok) return;
      const firstLoadedJson = JSON.stringify(loadedFirst.state);
      expect(firstLoadedJson).toBe(firstStored);

      storage.store.clear();
      expect(saveGame(second)).toEqual({ ok: true });
      const loadedSecond = loadGame();
      expect(loadedSecond.ok).toBe(true);
      if (!loadedSecond.ok) return;
      expect(JSON.stringify(loadedSecond.state)).toBe(firstStored);
      expect(loadedSecond.state).toEqual(loadedFirst.state);
    } finally {
      storage.restore();
    }
  });

  test('fails when a required top-level or nested field is dropped', () => {
    const state = buildHundredTruckState(SEED);
    const base = JSON.stringify(state);

    const topLevelFields = [
      'version',
      'mapSize',
      'heights',
      'roads',
      'money',
      'buildSpend',
      'day',
      'tickInDay',
      'seed',
      'nextId',
      'industries',
      'depots',
      'stations',
      'towns',
      'company',
      'ledger',
      'unlocks',
      'vehicles',
      'routes',
      'groups',
    ];
    for (const field of topLevelFields) {
      const dropped = JSON.parse(base) as Record<string, unknown>;
      delete dropped[field];
      expect(validateGameState(dropped)).toBeNull();
    }

    // The legacy truck field is optional in v15: a save without it is the migrated shape.
    const noLegacyTruck = JSON.parse(base) as Record<string, unknown>;
    delete noLegacyTruck.truck;
    const withoutTruck = validateGameState(noLegacyTruck);
    expect(withoutTruck).not.toBeNull();
    expect(withoutTruck && 'truck' in withoutTruck).toBe(false);
    if (withoutTruck) expect(withoutTruck.vehicles.length).toBe(TRUCK_COUNT);

    const dropVehicleField = JSON.parse(base) as GameState;
    delete (dropVehicleField.vehicles[0] as unknown as Record<string, unknown>).runningCostTotal;
    expect(validateGameState(dropVehicleField)).toBeNull();

    const dropUnitField = JSON.parse(base) as GameState;
    delete (dropUnitField.vehicles[0].units[0] as unknown as Record<string, unknown>).condition;
    expect(validateGameState(dropUnitField)).toBeNull();

    const dropRouteField = JSON.parse(base) as GameState;
    delete (dropRouteField.routes[0] as unknown as Record<string, unknown>).orders;
    expect(validateGameState(dropRouteField)).toBeNull();

    const dropCompanyField = JSON.parse(base) as GameState;
    delete (dropCompanyField.company as unknown as Record<string, unknown>).cash;
    expect(validateGameState(dropCompanyField)).toBeNull();

    // A save file with a dropped required field must also fail through loadGame.
    const storage = installMemoryStorage();
    try {
      expect(saveGame(state)).toEqual({ ok: true });
      const tampered = JSON.parse(base) as GameState;
      delete (tampered.vehicles[0] as unknown as Record<string, unknown>).runningCostTotal;
      storage.store.set(STORAGE_KEY, JSON.stringify(tampered));
      const loaded = loadGame();
      expect(loaded.ok).toBe(false);
      if (!loaded.ok) expect(loaded.error).toBe('Saved game is not valid.');
    } finally {
      storage.restore();
    }
  });
});
