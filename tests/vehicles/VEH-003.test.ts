import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
import type { UnlockState } from '../../src/sim/fleet/types';
import {
  VEHICLE_UNLOCKS_KEY,
  applyVehicleUnlocks,
  clearVehicleUnlocks,
  copyVehicleUnlocks,
  isValidVehicleUnlocks,
  loadVehicleUnlocks,
  parseVehicleUnlocks,
  readVehicleUnlocks,
  saveVehicleUnlocks,
  serializeVehicleUnlocks,
  syncUnlocksWithCompany,
  validateVehicleUnlocks,
  type UnlockStorage,
} from '../../src/sim/save/vehicleUnlocks';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import {
  advanceMilestone,
  cloneUnlockState,
  completeContract,
  emptyUnlockState,
  grantVehicleType,
  listAvailableVehicleUnlocks,
  listLockedVehicleUnlocks,
  listVehicleUnlockOptions,
  mergeMilestones,
  setMilestone,
  summarizeVehicleUnlocks,
} from '../../src/sim/unlocks/state';
import { createUnlockState, createVehicleRegistry } from '../../src/sim/unlocks/registry';

const STAGE1_REGISTRY = createVehicleRegistry(STAGE1_VEHICLE_TYPES);

function memoryStorage(): { storage: UnlockStorage; store: Map<string, string> } {
  const store = new Map<string, string>();
  const storage: UnlockStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
  return { storage, store };
}

function installMemoryLocalStorage(): { restore: () => void } {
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
    restore: () => {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
}

function sampleUnlocks(): UnlockState {
  let state = createUnlockState();
  state = advanceMilestone(state, 'deliveries', 3);
  state = setMilestone(state, 'unitsByCargoClass.bulk', 25);
  state = grantVehicleType(state, 'city_van');
  state = completeContract(state, 'fuel_run');
  return state;
}

describe('VEH-003 vehicle unlock state and save', () => {
  test('unlock state operations are pure, dedupe grants and keep the larger milestone', () => {
    const empty = emptyUnlockState();
    const snapshot = JSON.stringify(empty);

    let state = advanceMilestone(empty, 'deliveries', 4);
    expect(state.milestones).toEqual({ deliveries: 4 });
    expect(empty).toEqual(createUnlockState());
    expect(JSON.stringify(empty)).toBe(snapshot);

    // Counters never drop below 0 and inputs stay untouched.
    const back = advanceMilestone(state, 'deliveries', -10);
    expect(back.milestones.deliveries).toBe(0);
    expect(state.milestones.deliveries).toBe(4);

    state = setMilestone(state, 'routes', 2);
    expect(state.milestones).toEqual({ deliveries: 4, routes: 2 });
    expect(() => setMilestone(state, 'routes', -1)).toThrow('non-negative');
    expect(() => setMilestone(state, 'routes', Number.NaN)).toThrow('non-negative');
    expect(() => setMilestone(state, '  ', 1)).toThrow('non-empty');
    expect(() => advanceMilestone(state, 'routes', Number.POSITIVE_INFINITY)).toThrow('finite');

    // mergeMilestones keeps the larger value and ignores invalid counters.
    const merged = mergeMilestones(state, {
      deliveries: 2,
      routes: 7,
      vehiclesOwned: 1,
      '': 50,
      bad: -4,
      worse: Number.NaN,
    } as Record<string, number>);
    expect(merged.milestones).toEqual({ deliveries: 4, routes: 7, vehiclesOwned: 1 });
    expect(state.milestones).toEqual({ deliveries: 4, routes: 2 });

    // Grants and contracts append once and return new objects.
    const once = grantVehicleType(state, 'city_van');
    const twice = grantVehicleType(once, 'city_van');
    expect(twice.unlockedTypeIds).toEqual(['city_van']);
    expect(twice.unlockedTypeIds).not.toBe(once.unlockedTypeIds);
    expect(state.unlockedTypeIds).toEqual([]);

    const contract = completeContract(twice, 'fuel_run');
    const contractAgain = completeContract(contract, 'fuel_run');
    expect(contractAgain.completedContracts).toEqual(['fuel_run']);
    expect(contract.completedContracts).not.toBe(contractAgain.completedContracts);
    expect(() => grantVehicleType(state, '')).toThrow('non-empty');
    expect(() => completeContract(state, '  ')).toThrow('non-empty');

    // Clones are independent.
    const clone = cloneUnlockState(contractAgain);
    expect(clone).toEqual(contractAgain);
    expect(clone).not.toBe(contractAgain);
    expect(clone.milestones).not.toBe(contractAgain.milestones);
    clone.milestones.deliveries = 999;
    clone.unlockedTypeIds.push('box_truck');
    expect(contractAgain.milestones.deliveries).toBe(4);
    expect(contractAgain.unlockedTypeIds).toEqual(['city_van']);
  });

  test('pure selectors list available and locked vehicles with progress from state', () => {
    const state = sampleUnlocks();
    const before = JSON.stringify(state);

    // Year 2000: small_truck starter, city_van from deliveries 3 (needs 1), fuel_tanker from contract.
    const options = listVehicleUnlockOptions(state, 2000, STAGE1_REGISTRY);
    expect(options.map((o) => o.typeId)).toEqual(STAGE1_VEHICLE_TYPES.map((t) => t.id));
    const available = listAvailableVehicleUnlocks(state, 2000, STAGE1_REGISTRY);
    expect(available.map((o) => o.typeId)).toEqual(['small_truck', 'city_van', 'mini_tipper', 'fuel_tanker']);
    for (const option of available) {
      expect(option.unlocked).toBe(true);
      expect(option.remainingNeeds).toEqual([]);
      expect(option.progress.unlocked).toBe(true);
    }

    const locked = listLockedVehicleUnlocks(state, 2000, STAGE1_REGISTRY);
    expect(locked.map((o) => o.typeId)).toEqual([
      'farm_tanker',
      'ice_van',
      'courier_van',
      'box_truck',
      'quarry_tipper',
      'cold_reefer',
      'metro_van',
      'freight_liner',
    ]);
    const farmTanker = locked.find((o) => o.typeId === 'farm_tanker')!;
    expect(farmTanker.unlocked).toBe(false);
    expect(farmTanker.remainingNeeds).toEqual(['deliveries: 3/5 (2 more needed)']);
    expect(farmTanker.progress.milestones).toEqual([
      { stat: 'deliveries', atLeast: 5, current: 3, remaining: 2, met: false },
    ]);
    expect(farmTanker.progress.year).toEqual({ required: 2000, current: 2000, met: true, remaining: 0 });
    const iceVan = locked.find((o) => o.typeId === 'ice_van')!;
    expect(iceVan.remainingNeeds).toEqual([
      'Reach year 2001 (1 year to go)',
      'deliveries: 3/10 (7 more needed)',
    ]);
    expect(iceVan.progress.year.remaining).toBe(1);

    const summary = summarizeVehicleUnlocks(state, 2000, STAGE1_REGISTRY);
    expect(summary.total).toBe(12);
    expect(summary.unlockedCount).toBe(4);
    expect(summary.lockedCount).toBe(8);
    expect(summary.available).toEqual(available);
    expect(summary.locked).toEqual(locked);
    expect(summary.unlockedCount + summary.lockedCount).toBe(summary.total);

    // Later year and more progress unlock more types through the same pure selectors.
    const later = { ...state, milestones: { ...state.milestones, 'unitsByCargoClass.bulk': 100 } };
    const year2005 = summarizeVehicleUnlocks(later, 2005, STAGE1_REGISTRY);
    expect(year2005.available.map((o) => o.typeId)).toContain('mini_tipper');
    expect(year2005.available.map((o) => o.typeId)).toContain('quarry_tipper');
    expect(year2005.available.map((o) => o.typeId)).not.toContain('box_truck');
    expect(year2005.lockedCount).toBeLessThan(summary.lockedCount);

    // Unlock after load: state data from JSON gives the same selectors and options are copies.
    const loaded = parseVehicleUnlocks(serializeVehicleUnlocks(state))!;
    expect(listVehicleUnlockOptions(loaded, 2000, STAGE1_REGISTRY)).toEqual(options);
    const first = listVehicleUnlockOptions(state, 2000, STAGE1_REGISTRY)[0];
    first.remainingNeeds.push('mutated');
    (first.progress.milestones as unknown[]).push('mutated');
    expect(JSON.stringify(state)).toBe(before);
    expect(listVehicleUnlockOptions(state, 2000, STAGE1_REGISTRY)[0].remainingNeeds).toEqual([]);
    expect(listVehicleUnlockOptions(state, 2000, STAGE1_REGISTRY)[0].progress.milestones).toEqual([]);
  });

  test('unlock validation and serialization round-trip valid state and reject bad shapes', () => {
    const state = sampleUnlocks();
    const valid = validateVehicleUnlocks(state);
    expect(valid).toEqual(state);
    expect(valid).not.toBe(state);
    expect(valid!.milestones).not.toBe(state.milestones);
    expect(isValidVehicleUnlocks(state)).toBe(true);
    expect(validateVehicleUnlocks({ unlockedTypeIds: [], milestones: {}, completedContracts: [] })).toEqual(
      createUnlockState(),
    );

    const serialized = serializeVehicleUnlocks(state);
    expect(parseVehicleUnlocks(serialized)).toEqual(state);
    expect(JSON.parse(serialized)).toEqual({
      unlockedTypeIds: ['city_van'],
      milestones: { deliveries: 3, 'unitsByCargoClass.bulk': 25 },
      completedContracts: ['fuel_run'],
    });

    // Duplicate IDs collapse to one, in first-seen order.
    expect(
      validateVehicleUnlocks({
        unlockedTypeIds: ['b', 'a', 'b'],
        milestones: { deliveries: 0 },
        completedContracts: ['x', 'x'],
      }),
    ).toEqual({ unlockedTypeIds: ['b', 'a'], milestones: { deliveries: 0 }, completedContracts: ['x'] });

    const bad: unknown[] = [
      null,
      undefined,
      [],
      'state',
      {},
      { unlockedTypeIds: [], milestones: {} },
      { ...state, unlockedTypeIds: 'city_van' },
      { ...state, unlockedTypeIds: [''] },
      { ...state, unlockedTypeIds: [5] },
      { ...state, completedContracts: [null] },
      { ...state, milestones: [] },
      { ...state, milestones: { '': 1 } },
      { ...state, milestones: { deliveries: -1 } },
      { ...state, milestones: { deliveries: Number.NaN } },
      { ...state, milestones: { deliveries: Number.POSITIVE_INFINITY } },
      { ...state, milestones: { deliveries: '3' } },
      { ...state, milestones: { deliveries: null } },
    ];
    for (const raw of bad) {
      expect(validateVehicleUnlocks(raw)).toBeNull();
      expect(isValidVehicleUnlocks(raw)).toBe(false);
    }
    expect(parseVehicleUnlocks('not json')).toBeNull();
    expect(parseVehicleUnlocks(null as unknown as string)).toBeNull();
    expect(parseVehicleUnlocks('null')).toBeNull();
    expect(parseVehicleUnlocks('{bad')).toBeNull();
    expect(() => serializeVehicleUnlocks({ ...state, milestones: { deliveries: -1 } })).toThrow('invalid');
  });

  test('unlock state saves and loads with the game and survives game save round-trip', () => {
    const memory = installMemoryLocalStorage();
    try {
      const sim = Simulation.newGame(2024);
      expect(sim.state.version).toBe(SAVE_VERSION);
      const game = sim.state;
      const originalGame = JSON.stringify(game);

      // Fresh game starts with empty unlocks and the starter truck available.
      expect(readVehicleUnlocks(game)).toEqual(createUnlockState());
      expect(summarizeVehicleUnlocks(game.unlocks, 2000, STAGE1_REGISTRY).available.map((o) => o.typeId)).toEqual([
        'small_truck',
      ]);

      // Apply unlocks to the game without changing the input game.
      const unlocked = sampleUnlocks();
      const withUnlocks = applyVehicleUnlocks(game, unlocked);
      expect(withUnlocks).not.toBe(game);
      expect(withUnlocks.unlocks).toEqual(unlocked);
      expect(JSON.stringify(game)).toBe(originalGame);
      expect(applyVehicleUnlocks(game, unlocked)).toEqual(withUnlocks);
      expect(() => applyVehicleUnlocks(game, { ...unlocked, milestones: { deliveries: -2 } })).toThrow(
        'invalid unlock state',
      );

      // The game save keeps unlock state through saveGame and loadGame.
      const saved = saveGame(withUnlocks);
      expect(saved).toEqual({ ok: true });
      expect(hasSave()).toBe(true);
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(SAVE_VERSION);
      expect(loaded.state.unlocks).toEqual(unlocked);
      expect(readVehicleUnlocks(loaded.state)).toEqual(unlocked);

      // Unlock after load: loaded state lists the same available and locked vehicles.
      expect(summarizeVehicleUnlocks(loaded.state.unlocks, 2000, STAGE1_REGISTRY)).toEqual(
        summarizeVehicleUnlocks(unlocked, 2000, STAGE1_REGISTRY),
      );
      expect(
        listAvailableVehicleUnlocks(loaded.state.unlocks, 2000, STAGE1_REGISTRY).map((o) => o.typeId),
      ).toEqual(['small_truck', 'city_van', 'mini_tipper', 'fuel_tanker']);

      // Plain JSON validation keeps unlocks too, and readVehicleUnlocks returns a copy.
      const roundTripped = validateGameState(JSON.parse(JSON.stringify(withUnlocks)));
      expect(roundTripped).not.toBeNull();
      expect(roundTripped!.unlocks).toEqual(unlocked);
      const read = readVehicleUnlocks(loaded.state);
      expect(read).not.toBe(loaded.state.unlocks);
      expect(read.milestones).not.toBe(loaded.state.unlocks.milestones);
      read.unlockedTypeIds.push('box_truck');
      expect(loaded.state.unlocks.unlockedTypeIds).toEqual(['city_van']);

      // Invalid game unlocks give a fresh empty state on read, never a crash.
      const broken = { ...game, unlocks: { ...unlocked, milestones: { deliveries: -5 } } };
      expect(readVehicleUnlocks(broken)).toEqual(createUnlockState());
    } finally {
      memory.restore();
    }
  });

  test('company stats sync into game unlocks and standalone storage helpers persist', () => {
    const sim = Simulation.newGame(2024);
    const game = sim.state;
    const withStats = {
      ...applyVehicleUnlocks(game, completeContract(grantVehicleType(createUnlockState(), 'ice_van'), 'fuel_run')),
      company: { ...game.company, stats: { deliveries: 7, routes: 3, 'unitsByCargoClass.bulk': 15, bad: -2 } },
    };

    const synced = syncUnlocksWithCompany(withStats);
    expect(synced).toEqual({
      unlockedTypeIds: ['ice_van'],
      milestones: { deliveries: 7, routes: 3, 'unitsByCargoClass.bulk': 15 },
      completedContracts: ['fuel_run'],
    });
    expect(withStats.unlocks.milestones).toEqual({});
    // Sync is idempotent and never lowers a higher stored counter.
    const higher = { ...withStats, unlocks: setMilestone(withStats.unlocks, 'deliveries', 20) };
    expect(syncUnlocksWithCompany(higher).milestones.deliveries).toBe(20);

    // Standalone storage copy round-trips and clears.
    const { storage, store } = memoryStorage();
    const state = sampleUnlocks();
    expect(loadVehicleUnlocks(storage)).toEqual({ ok: false, error: 'No saved vehicle unlocks found.' });
    expect(saveVehicleUnlocks(state, storage)).toEqual({ ok: true });
    expect(store.has(VEHICLE_UNLOCKS_KEY)).toBe(true);
    expect(loadVehicleUnlocks(storage)).toEqual({ ok: true, state });
    expect(copyVehicleUnlocks(state)).toEqual(state);

    store.set(VEHICLE_UNLOCKS_KEY, '{bad');
    expect(loadVehicleUnlocks(storage)).toEqual({ ok: false, error: 'Saved vehicle unlocks are not valid.' });
    store.set(VEHICLE_UNLOCKS_KEY, JSON.stringify({ ...state, milestones: { deliveries: -1 } }));
    expect(loadVehicleUnlocks(storage).ok).toBe(false);
    store.set(VEHICLE_UNLOCKS_KEY, 'null');
    expect(loadVehicleUnlocks(storage).ok).toBe(false);

    expect(clearVehicleUnlocks(storage)).toBe(true);
    expect(store.has(VEHICLE_UNLOCKS_KEY)).toBe(false);
    expect(loadVehicleUnlocks(storage).ok).toBe(false);

    // Missing storage fails cleanly, and saving an invalid state never writes bad data.
    expect(saveVehicleUnlocks(state, null)).toEqual({ ok: false, error: 'Unlock storage is not available.' });
    expect(loadVehicleUnlocks(null)).toEqual({ ok: false, error: 'Unlock storage is not available.' });
    expect(clearVehicleUnlocks(null)).toBe(false);
    expect(() => saveVehicleUnlocks({ ...state, unlockedTypeIds: [''] }, storage)).not.toThrow();
    expect(store.has(VEHICLE_UNLOCKS_KEY)).toBe(false);
  });

  test('unlock state and save sources are plain TypeScript with no Three.js or render imports', () => {
    const root = path.resolve(import.meta.dir, '../..');
    for (const file of ['src/sim/unlocks/state.ts', 'src/sim/save/vehicleUnlocks.ts']) {
      const source = readFileSync(path.join(root, file), 'utf8');
      expect(source).not.toMatch(/\b(?:from|import|require)\s*\(?\s*['"](?:three|three\/[^'"]*)['"]/);
      expect(source).not.toMatch(/from\s+['"][^'"]*render[^'"]*['"]/);
    }
  });
});
