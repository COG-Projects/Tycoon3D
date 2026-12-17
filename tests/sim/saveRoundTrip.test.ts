import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { hasSave, loadGame, saveGame } from '../../src/save';
import { formatDate } from '../../src/sim/date';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { TileCoord } from '../../src/sim/types';

const SEED = 2024;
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

// A mid-game state with connected roads, a truck, a stop with two orders and an advanced date.
function buildMidGameState(seed: number): Simulation {
  const sim = Simulation.newGame(seed);
  let built = false;
  for (let y = 1; y < sim.size && !built; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      if (!sim.adjacentIndustry(x, y)) continue;
      if (!sim.buildStation(x, y, 0).ok) continue;
      const entry: TileCoord = { x, y: y - 1 };
      if (!sim.buildRoad(entry.x, entry.y).ok) continue;
      // Add a connected road tile next to the entry when one is free.
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, -1],
      ] as const) {
        if (!isFreeLand(sim, entry.x + dx, entry.y + dy)) continue;
        if (sim.buildRoad(entry.x + dx, entry.y + dy).ok) break;
      }
      if (!sim.buyTruck(entry.x, entry.y).ok) continue;
      const first = sim.addOrderAt(x, y);
      const second = sim.addOrderAt(entry.x, entry.y);
      if (!first.ok || !second.ok) {
        throw new Error(`addOrderAt failed: ${first.error ?? ''} ${second.error ?? ''}`);
      }
      built = true;
      break;
    }
  }
  if (!built) throw new Error('Could not build the round-trip game setup');
  for (let k = 0; k < SETTINGS.ticksPerDay * 2 + 5; k++) sim.tick();
  return sim;
}

describe('FND-017 save round-trip smoke test', () => {
  test('real saveGame/loadGame round-trips a full mid-game state byte for byte', () => {
    const storage = installMemoryStorage();
    try {
      const sim = buildMidGameState(SEED);
      const state = sim.state;
      const truck = state.truck;
      expect(truck).not.toBeNull();
      if (!truck) return;
      expect(state.roads.some((road) => road)).toBe(true);
      expect(truck.orders.length).toBe(2);
      expect(state.day).toBe(2);
      expect(state.tickInDay).toBe(5);
      expect(state.money).not.toBe(SETTINGS.startingMoney);
      expect(formatDate(state.day, SETTINGS.startYear)).toBe('3 Jan 2000');

      // The original state must validate and serialize through the real save path.
      const originalJson = JSON.stringify(state);
      expect(hasSave()).toBe(false);
      expect(saveGame(state)).toEqual({ ok: true });
      expect(hasSave()).toBe(true);
      expect(storage.store.has(STORAGE_KEY)).toBe(true);
      expect(storage.store.get(STORAGE_KEY)).toBe(originalJson);

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      const loadedState = loaded.state;

      // Byte-for-byte JSON equality through the real loadGame path.
      const loadedJson = JSON.stringify(loadedState);
      expect(loadedJson).toBe(originalJson);
      expect(loadedState.roads).toEqual(state.roads);
      expect(loadedState.truck).toEqual(truck);
      expect(loadedState.truck?.orders).toEqual(truck.orders);
      expect(loadedState.day).toBe(state.day);
      expect(loadedState.tickInDay).toBe(state.tickInDay);
      expect(loadedState.money).toBe(state.money);
      expect(loadedState.company).toEqual(state.company);
      expect(loadedState.vehicles).toEqual(state.vehicles);
      expect(loadedState.routes).toEqual(state.routes);
      expect(loadedState.groups).toEqual(state.groups);
      expect(loadedState.unlocks).toEqual(state.unlocks);
      expect(loadedState.ledger).toEqual(state.ledger);

      // Saving the loaded state again keeps the exact same bytes.
      storage.store.clear();
      expect(saveGame(loadedState)).toEqual({ ok: true });
      expect(storage.store.get(STORAGE_KEY)).toBe(originalJson);
      const loadedAgain = loadGame();
      expect(loadedAgain.ok).toBe(true);
      if (!loadedAgain.ok) return;
      expect(JSON.stringify(loadedAgain.state)).toBe(originalJson);
    } finally {
      storage.restore();
    }
  });
});
