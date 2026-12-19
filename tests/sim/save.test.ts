import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { validateLoans } from '../../src/sim/economy/loans';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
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

// A played state with roads, a truck, a depot, a stop and an order on that stop.
function buildPlayedGame(seed: number): Simulation {
  const sim = Simulation.newGame(seed);

  // Two connected road tiles and a truck on the first one.
  let roadTile: TileCoord | null = null;
  for (let y = 0; y < sim.size && !roadTile; y++) {
    for (let x = 0; x + 1 < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x + 1, y)) continue;
      if (!sim.buildRoad(x, y).ok || !sim.buildRoad(x + 1, y).ok) continue;
      if (!sim.buyTruck(x, y).ok) continue;
      roadTile = { x, y };
      break;
    }
  }
  if (!roadTile) throw new Error('Could not build a road and truck');

  // An unconnected depot near the truck.
  let depotBuilt = false;
  for (let y = 1; y < sim.size && !depotBuilt; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      if (sim.buildDepot(x, y, 0).ok) {
        depotBuilt = true;
        break;
      }
    }
  }
  if (!depotBuilt) throw new Error('Could not build a depot');

  // A stop near an industry and an order on it. The truck waits for a route.
  let orderAdded = false;
  for (let y = 1; y < sim.size && !orderAdded; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      if (!sim.adjacentIndustry(x, y)) continue;
      if (!sim.buildStation(x, y, 0).ok) continue;
      if (!sim.addOrderAt(x, y).ok) continue;
      orderAdded = true;
      break;
    }
  }
  if (!orderAdded) throw new Error('Could not build a station and order');
  return sim;
}

describe('save and load', () => {
  test('round-trips a played game with roads, buildings, truck and orders', () => {
    const storage = installMemoryStorage();
    try {
      expect(hasSave()).toBe(false);
      const missing = loadGame();
      expect(missing.ok).toBe(false);
      expect(missing.error).toBe('No saved game found.');

      const sim = buildPlayedGame(SEED);
      const truck = sim.state.truck;
      expect(truck).not.toBeNull();
      if (!truck) return;
      expect(truck.orders.length).toBe(1);
      expect(sim.state.stations.length).toBe(1);
      expect(sim.state.depots.length).toBe(1);
      expect(sim.state.roads.some((r) => r)).toBe(true);

      expect(saveGame(sim.state).ok).toBe(true);
      expect(hasSave()).toBe(true);
      expect(storage.store.has(STORAGE_KEY)).toBe(true);

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(SAVE_VERSION);
      expect(loaded.state).toEqual(sim.state);
      expect(loaded.state.roads).toEqual(sim.state.roads);
      expect(loaded.state.truck?.orders).toEqual(truck.orders);
      expect(loaded.state.money).toBe(sim.state.money);

      // A fresh simulation loaded from the save keeps ticking in step with the original.
      const restored = Simulation.newGame(SEED);
      restored.loadState(loaded.state);
      for (let k = 0; k < 25; k++) {
        sim.tick();
        restored.tick();
      }
      expect(restored.state).toEqual(sim.state);
      expect(restored.state.day).toBe(1);
    } finally {
      storage.restore();
    }
  });

  test('reports corrupt or missing saved data without throwing', () => {
    const storage = installMemoryStorage();
    try {
      storage.store.set(STORAGE_KEY, '{not json');
      expect(hasSave()).toBe(true);
      const corrupt = loadGame();
      expect(corrupt.ok).toBe(false);
      expect(corrupt.error).toBe('Saved game is not valid.');

      const sim = Simulation.newGame(SEED);
      storage.store.set(STORAGE_KEY, JSON.stringify({ ...sim.state, version: SAVE_VERSION + 1 }));
      expect(loadGame().ok).toBe(false);
      expect(loadGame().error).toBe('Saved game is not valid.');
    } finally {
      storage.restore();
    }
  });

  test('validateGameState accepts a fresh and a played state', () => {
    const fresh = Simulation.newGame(SEED).state;
    expect(validateGameState(fresh)).not.toBeNull();
    const played = buildPlayedGame(SEED).state;
    const checked = validateGameState(played);
    expect(checked).not.toBeNull();
    if (checked) {
      expect(checked.seed).toBe(SEED);
      expect(checked.mapSize).toBe(SETTINGS.mapSize);
    }
    // A save made by JSON cloning must also validate.
    expect(validateGameState(JSON.parse(JSON.stringify(played)))).not.toBeNull();
  });

  test('validateGameState rejects wrong versions, shapes and broken rules', () => {
    const base = buildPlayedGame(SEED).state;
    const clone = () => JSON.parse(JSON.stringify(base)) as typeof base;

    expect(validateGameState(null)).toBeNull();
    expect(validateGameState('nope')).toBeNull();
    expect(validateGameState({ ...clone(), version: SAVE_VERSION + 1 })).toBeNull();
    // Unknown old versions are rejected. Valid v5 to v9 saves migrate (see FND-007, CRG-021 and VEH-014 tests).
    expect(validateGameState({ ...clone(), version: 4 })).toBeNull();
    expect(validateGameState({ ...clone(), version: 0 })).toBeNull();
    expect(validateGameState({ ...clone(), mapSize: 64 })).toBeNull();
    expect(validateGameState({ ...clone(), heights: [] })).toBeNull();
    expect(validateGameState({ ...clone(), roads: [] })).toBeNull();
    expect(validateGameState({ ...clone(), money: 'lots' })).toBeNull();

    // A road on water.
    const roadOnWater = clone();
    const water = roadOnWater.heights.findIndex((h) => h === 0);
    expect(water).toBeGreaterThanOrEqual(0);
    roadOnWater.roads[water] = true;
    expect(validateGameState(roadOnWater)).toBeNull();

    // Duplicate ids.
    const duplicate = clone();
    duplicate.industries.push({ ...duplicate.industries[0] });
    expect(validateGameState(duplicate)).toBeNull();

    // nextId must be above every used id.
    const staleNext = clone();
    staleNext.nextId = 1;
    expect(validateGameState(staleNext)).toBeNull();

    // An active order must point at a real stop.
    const missingStop = clone();
    const truck = missingStop.truck;
    expect(truck).not.toBeNull();
    if (!truck) return;
    const id = missingStop.nextId;
    missingStop.nextId++;
    truck.orders.push({
      id,
      stopId: 999999,
      tile: { ...truck.tile },
      load: 'load',
      status: 'active',
      ghostTicks: 0,
    });
    if (truck.currentOrder < 0) truck.currentOrder = 0;
    expect(validateGameState(missingStop)).toBeNull();

    // A truck with impossible fields.
    const badTruck = clone();
    if (badTruck.truck) {
      badTruck.truck.typeId = 'no_such_truck';
      expect(validateGameState(badTruck)).toBeNull();
    }
    const badCargo = clone();
    if (badCargo.truck) {
      badCargo.truck.cargo = { typeId: 'grain', amount: 1e6 };
      expect(validateGameState(badCargo)).toBeNull();
    }
  });

  test('validateV14 requires safe integer money and cash and a non-negative safe seed', () => {
    const base = buildPlayedGame(SEED).state;
    const clone = () => JSON.parse(JSON.stringify(base)) as typeof base;

    // Fractional money is rejected.
    expect(validateGameState({ ...clone(), money: 0.5 })).toBeNull();
    expect(validateGameState({ ...clone(), money: 10.5 })).toBeNull();
    // Huge money beyond the safe integer range is rejected.
    expect(validateGameState({ ...clone(), money: Number.MAX_SAFE_INTEGER + 1 })).toBeNull();
    expect(validateGameState({ ...clone(), money: 1e308 })).toBeNull();
    expect(validateGameState({ ...clone(), money: -1e308 })).toBeNull();
    expect(validateGameState({ ...clone(), money: Number.POSITIVE_INFINITY })).toBeNull();
    expect(validateGameState({ ...clone(), money: Number.NaN })).toBeNull();
    // Negative whole dollars are reachable in play through running costs and stay valid.
    expect(validateGameState({ ...clone(), money: -1 })).not.toBeNull();
    expect(validateGameState({ ...clone(), money: -1_000_000_000 })).not.toBeNull();
    expect(validateGameState({ ...clone(), money: Number.MAX_SAFE_INTEGER })).not.toBeNull();

    // company.cash follows the same safe integer rule.
    const fractionalCash = clone();
    fractionalCash.company.cash = 0.5;
    expect(validateGameState(fractionalCash)).toBeNull();
    const hugeCash = clone();
    hugeCash.company.cash = 1e308;
    expect(validateGameState(hugeCash)).toBeNull();
    const unsafeCash = clone();
    unsafeCash.company.cash = Number.MAX_SAFE_INTEGER + 1;
    expect(validateGameState(unsafeCash)).toBeNull();
    const nanCash = clone();
    nanCash.company.cash = Number.NaN;
    expect(validateGameState(nanCash)).toBeNull();
    const negativeCash = clone();
    negativeCash.company.cash = -999;
    expect(validateGameState(negativeCash)).not.toBeNull();
    const maxCash = clone();
    maxCash.company.cash = Number.MAX_SAFE_INTEGER;
    expect(validateGameState(maxCash)).not.toBeNull();

    // The seed must be a non-negative safe integer.
    expect(validateGameState({ ...clone(), seed: 1.5 })).toBeNull();
    expect(validateGameState({ ...clone(), seed: -1 })).toBeNull();
    expect(validateGameState({ ...clone(), seed: -1.5 })).toBeNull();
    expect(validateGameState({ ...clone(), seed: Number.MAX_SAFE_INTEGER + 1 })).toBeNull();
    expect(validateGameState({ ...clone(), seed: Number.NaN })).toBeNull();
    expect(validateGameState({ ...clone(), seed: Number.POSITIVE_INFINITY })).toBeNull();
    expect(validateGameState({ ...clone(), seed: 0 })).not.toBeNull();
    expect(validateGameState({ ...clone(), seed: SEED })).not.toBeNull();
  });

  test('validateV14 rejects corrupt loan books and keeps valid loans through v13 to v14 migration', () => {
    const base = buildPlayedGame(SEED).state;
    const raw = JSON.parse(JSON.stringify(base)) as Record<string, unknown>;
    const loanId = raw.nextId as number;
    raw.nextId = loanId + 1;
    raw.loans = [
      {
        id: loanId,
        principal: 1_000,
        balance: 1_000,
        dailyRate: 0.001,
        takenDay: 0,
        lastInterestDay: 0,
        interestPaid: 0,
        principalRepaid: 0,
        closedDay: null,
        status: 'active',
      },
    ];
    (raw.company as Record<string, unknown>).debt = 1_000;

    const current = validateGameState(raw);
    expect(current).not.toBeNull();
    expect(validateLoans(current)).toEqual([]);
    expect((current as unknown as { loans: unknown[] }).loans).toEqual(raw.loans);

    // Garbage loan books and debt mismatches are rejected by validateV14GameState.
    expect(validateGameState({ ...raw, loans: 'garbage' })).toBeNull();
    expect(validateGameState({ ...raw, loans: [null] })).toBeNull();
    expect(
      validateGameState({
        ...raw,
        loans: [{ id: loanId, status: 'active', balance: -50, principal: 'x' }],
      }),
    ).toBeNull();
    expect(
      validateGameState({ ...raw, company: { ...(raw.company as object), debt: 0 } }),
    ).toBeNull();
    // Valid loans without the array but with debt must also fail.
    expect(
      validateGameState({ ...raw, loans: undefined, company: { ...(raw.company as object), debt: 1_000 } }),
    ).toBeNull();

    // A v13 save with loans migrates to v14 and keeps the loan book valid.
    const v13 = JSON.parse(JSON.stringify(raw)) as Record<string, unknown>;
    v13.version = 13;
    delete v13.fleetViews;
    const migrated = validateGameState(v13);
    expect(migrated).not.toBeNull();
    expect(migrated?.version).toBe(SAVE_VERSION);
    expect(validateLoans(migrated)).toEqual([]);
    expect((migrated as unknown as { loans: unknown[] }).loans).toEqual(raw.loans);
    expect(migrated?.company.debt).toBe(1_000);

    // A v13 save with garbage loans is rejected after migration.
    expect(validateGameState({ ...v13, loans: 'garbage' })).toBeNull();
    expect(validateGameState({ ...v13, loans: [null] })).toBeNull();
    // A v13 save without loans but with company debt is rejected after migration.
    const v13Debt = JSON.parse(JSON.stringify(v13)) as Record<string, unknown>;
    delete v13Debt.loans;
    (v13Debt.company as Record<string, unknown>).debt = 1_000;
    expect(validateGameState(v13Debt)).toBeNull();
    // A plain v13 save with no debt still migrates cleanly.
    const plainV13 = JSON.parse(JSON.stringify(base)) as Record<string, unknown>;
    plainV13.version = 13;
    delete plainV13.fleetViews;
    const plainMigrated = validateGameState(plainV13);
    expect(plainMigrated).not.toBeNull();
    expect(plainMigrated?.version).toBe(SAVE_VERSION);
    expect(validateLoans(plainMigrated)).toEqual([]);
  });
});
