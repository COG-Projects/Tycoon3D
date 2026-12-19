import { describe, expect, test } from 'bun:test';
import { loadGame, saveGame, validateGameState } from '../../src/save';
import { startLiveScenario } from '../../src/sim/scenarios/live';
import { Simulation } from '../../src/sim/simulation';
import type { GameState } from '../../src/sim/types';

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
    clear: () => store.clear(),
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

function cloneState(state: GameState): Record<string, unknown> {
  return JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
}

describe('RIV-012 save validation of live rival world fields', () => {
  const base = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'normal' }).state;

  test('a valid live state passes and keeps the optional fields', () => {
    const parsed = cloneState(base);
    const valid = validateGameState(parsed);
    expect(valid).not.toBeNull();
    expect(valid?.difficulty).toBe('normal');
    expect(valid?.rivals).toHaveLength(1);
    expect(valid?.rivalMarket?.companies).toHaveLength(2);
    expect(valid?.scenarioRun?.scenarioId).toBe('coastal-trade');
  });

  test('an invalid difficulty rejects the save', () => {
    const state = cloneState(base);
    state.difficulty = 'insane';
    expect(validateGameState(state)).toBeNull();
    state.difficulty = 3;
    expect(validateGameState(state)).toBeNull();
  });

  test('invalid rivals reject the save', () => {
    const notList = cloneState(base);
    notList.rivals = 'nope';
    expect(validateGameState(notList)).toBeNull();

    const playerId = cloneState(base);
    const rival = (base.rivals![0] as unknown as Record<string, unknown>);
    playerId.rivals = [{ ...rival, id: 1 }];
    expect(validateGameState(playerId)).toBeNull();

    const duplicate = cloneState(base);
    duplicate.rivals = [rival, { ...rival }];
    expect(validateGameState(duplicate)).toBeNull();

    const badCompany = cloneState(base);
    badCompany.rivals = [{ ...rival, name: '' }];
    expect(validateGameState(badCompany)).toBeNull();
  });

  test('an invalid market rejects the save', () => {
    const badVersion = cloneState(base);
    badVersion.rivalMarket = { ...(base.rivalMarket as unknown as Record<string, unknown>), version: 2 };
    expect(validateGameState(badVersion)).toBeNull();

    const unknownCargo = cloneState(base);
    unknownCargo.rivalMarket = {
      ...(base.rivalMarket as unknown as Record<string, unknown>),
      delivered: { not_a_cargo: { nw: { '1': 3 } } },
    };
    expect(validateGameState(unknownCargo)).toBeNull();

    const negativeUnits = cloneState(base);
    negativeUnits.rivalMarket = {
      ...(base.rivalMarket as unknown as Record<string, unknown>),
      delivered: { coal: { nw: { '1': 0 } } },
    };
    expect(validateGameState(negativeUnits)).toBeNull();

    const notObject = cloneState(base);
    notObject.rivalMarket = null;
    expect(validateGameState(notObject)).toBeNull();
  });

  test('an invalid scenario run rejects the save', () => {
    const badStatus = cloneState(base);
    badStatus.scenarioRun = { ...(base.scenarioRun as unknown as Record<string, unknown>), status: 'paused' };
    expect(validateGameState(badStatus)).toBeNull();

    const missingId = cloneState(base);
    missingId.scenarioRun = {
      ...(base.scenarioRun as unknown as Record<string, unknown>),
      scenarioId: '',
    };
    expect(validateGameState(missingId)).toBeNull();
  });

  test('saves without the optional fields keep validating', () => {
    const sim = Simulation.newGame(5);
    const parsed = cloneState(sim.state);
    delete parsed.difficulty;
    delete parsed.rivals;
    delete parsed.rivalMarket;
    delete parsed.scenarioRun;
    expect(validateGameState(parsed)).not.toBeNull();
    for (const field of ['difficulty', 'rivals', 'rivalMarket', 'scenarioRun']) {
      const copy = cloneState(sim.state);
      delete copy[field];
      expect(validateGameState(copy)).not.toBeNull();
    }
  });

  test('saveGame and loadGame round-trip the live world fields', () => {
    const storage = installMemoryStorage();
    try {
      const setup = startLiveScenario({ scenarioId: 'mountain-pass', difficulty: 'hard' });
      expect(saveGame(setup.state)).toEqual({ ok: true });
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.difficulty).toBe('hard');
      expect(loaded.state.rivals).toEqual(setup.state.rivals);
      expect(loaded.state.rivalMarket).toEqual(setup.state.rivalMarket);
      expect(loaded.state.scenarioRun).toEqual(setup.state.scenarioRun);
      expect(loaded.state.rivals).toHaveLength(2);

      // Corrupting the stored save is refused on load.
      const key = Array.from(storage.store.keys())[0];
      const raw = JSON.parse(storage.store.get(key)!) as Record<string, unknown>;
      raw.difficulty = 'insane';
      storage.store.set(key, JSON.stringify(raw));
      const bad = loadGame();
      expect(bad.ok).toBe(false);
    } finally {
      storage.restore();
    }
  });
});
