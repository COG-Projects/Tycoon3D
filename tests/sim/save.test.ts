import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
import { borrowLoan } from '../../src/sim/economy/loans';
import { migrateV13ToV14, validateV14GameState } from '../../src/sim/save/v14';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { GameState, TileCoord } from '../../src/sim/types';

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
});

describe('QA-037 hardened money, seed and loan validation', () => {
  const baseState = () => JSON.parse(JSON.stringify(buildPlayedGame(SEED).state)) as GameState;
  const withField = (patch: Record<string, unknown>) => ({ ...baseState(), ...patch });

  test('money and company.cash must be finite cent-precision numbers', () => {
    expect(validateV14GameState(baseState())).not.toBeNull();
    // Negative dollars and fractional cents from running costs are legal.
    expect(validateV14GameState(withField({ money: -250 }))).not.toBeNull();
    expect(validateV14GameState(withField({ money: 9791.5 }))).not.toBeNull();
    expect(validateV14GameState(withField({ money: -0.01 }))).not.toBeNull();

    for (const bad of [Number.NaN, Infinity, -Infinity, 1e20, Number.MAX_SAFE_INTEGER + 1, '100', null]) {
      expect(validateV14GameState(withField({ money: bad }))).toBeNull();
      expect(validateGameState(withField({ money: bad }))).toBeNull();
    }

    const base = baseState();
    for (const bad of [1e20, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Infinity, -Infinity]) {
      const company = { ...base.company, cash: bad };
      expect(validateV14GameState({ ...base, company })).toBeNull();
      expect(validateGameState({ ...base, company })).toBeNull();
    }
    expect(validateV14GameState({ ...base, company: { ...base.company, cash: -500 } })).not.toBeNull();
    expect(validateV14GameState({ ...base, company: { ...base.company, cash: 123.45 } })).not.toBeNull();
  });

  test('seed must be a non-negative safe integer', () => {
    expect(validateV14GameState(withField({ seed: 0 }))).not.toBeNull();
    expect(validateV14GameState(withField({ seed: SEED }))).not.toBeNull();
    for (const bad of [1.5, -1, -SEED, 1e20, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Infinity, '2024', null]) {
      expect(validateV14GameState(withField({ seed: bad }))).toBeNull();
      expect(validateGameState(withField({ seed: bad }))).toBeNull();
    }
  });

  test('a valid loan save passes and garbage loans are rejected', () => {
    const state = baseState();
    const borrowed = borrowLoan(state, { amount: 2_000 });
    expect(borrowed.ok).toBe(true);
    expect(validateV14GameState(state)).not.toBeNull();
    expect(validateGameState(JSON.parse(JSON.stringify(state)))).not.toBeNull();

    // Garbage loan shapes.
    expect(validateV14GameState({ ...baseState(), loans: 'not-a-list' })).toBeNull();
    expect(validateV14GameState({ ...baseState(), loans: [null] })).toBeNull();
    expect(validateV14GameState({ ...baseState(), loans: [{ id: 'x', principal: 100 }] })).toBeNull();
    expect(validateV14GameState({ ...baseState(), loans: [42] })).toBeNull();
    // Debt without a matching loan is corrupt.
    const debtOnly = baseState();
    debtOnly.company.debt = 5_000;
    expect(validateV14GameState(debtOnly)).toBeNull();
    // A loan amount that disagrees with the tracked debt is corrupt.
    const badDebt = JSON.parse(JSON.stringify(state)) as GameState & { loans?: unknown[] };
    badDebt.company.debt = 1;
    expect(validateV14GameState(badDebt)).toBeNull();
    const badLoan = JSON.parse(JSON.stringify(state)) as GameState & { loans?: Array<Record<string, unknown>> };
    badLoan.loans![0].status = 'open';
    expect(validateV14GameState(badLoan)).toBeNull();
  });

  test('a v13 save with loans migrates to v14 and passes validation', () => {
    const state = baseState();
    expect(borrowLoan(state, { amount: 3_000 }).ok).toBe(true);
    const v13 = JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
    v13.version = 13;
    delete v13.fleetViews;

    const migrated = migrateV13ToV14(v13);
    expect(migrated.version).toBe(14);
    expect(migrated.fleetViews).toEqual([]);
    expect(migrated.loans).toEqual((state as unknown as Record<string, unknown>).loans);
    const checked = validateGameState(v13);
    expect(checked).not.toBeNull();
    expect(checked?.loans).toEqual((state as unknown as Record<string, unknown>).loans);
    expect(checked?.company.debt).toBe(state.company.debt);

    // Corrupt loans in the v13 save are still refused after migration.
    const badLoans = { ...v13, loans: 'garbage' };
    expect(validateGameState(badLoans)).toBeNull();
    const badSeed = { ...v13, seed: 1.5 };
    expect(validateGameState(badSeed)).toBeNull();
  });
});
