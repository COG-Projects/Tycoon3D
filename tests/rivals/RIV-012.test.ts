import { describe, expect, test } from 'bun:test';
import { COASTAL_TRADE_SCENARIO, SANDBOX_SCENARIO } from '../../src/data/scenarios/five';
import { SETTINGS } from '../../src/data/settings';
import { loadGame, saveGame, validateGameState } from '../../src/save';
import { TICKS_PER_DAY } from '../../src/sim/cargo/recipes';
import {
  advanceRivalRuntime,
  attachRivalWorld,
  findScenarioDef,
  validateMarketField,
  validateRivalWorldSave,
  validateRivalsField,
} from '../../src/sim/rivals/runtime';
import { buyRivalVehicle } from '../../src/sim/rivals/company';
import { rivalStartingCapital } from '../../src/sim/rivals/difficulty';
import { validateScenarioRun } from '../../src/sim/scenarios/framework';
import {
  DEFAULT_SANDBOX_RIVALS,
  startLiveSandbox,
  startLiveScenario,
} from '../../src/sim/scenarios/live';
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

function nextDay(state: GameState): void {
  state.day += 1;
  state.tickInDay = 0;
}

describe('RIV-012 live scenario setup', () => {
  test('a scenario starts a live game with rivals, market, run and difficulty', () => {
    const setup = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'normal' });
    expect(setup.scenarioId).toBe('coastal-trade');
    expect(setup.difficulty).toBe('normal');
    expect(setup.state.difficulty).toBe('normal');
    expect(setup.state.scenarioRun?.scenarioId).toBe('coastal-trade');
    expect(validateScenarioRun(setup.state.scenarioRun)).toEqual([]);
    expect(setup.run).toEqual(setup.state.scenarioRun);

    // Scenario start money and scenario rivals are kept at normal difficulty.
    expect(setup.state.money).toBe(COASTAL_TRADE_SCENARIO.startMoney);
    expect(setup.state.company.cash).toBe(COASTAL_TRADE_SCENARIO.startMoney);
    expect(setup.rivals).toHaveLength(COASTAL_TRADE_SCENARIO.rivals.length);
    expect(setup.rivals[0].id).toBe(2);
    expect(setup.rivals[0].name).toBe('Harbour Haul');
    expect(setup.rivals[0].cash).toBe(55_000);
    expect(setup.state.rivals).toEqual(setup.rivals);

    // Market has the player company and every rival, with default quadrant regions.
    const market = setup.state.rivalMarket;
    expect(market).toBeTruthy();
    if (!market) return;
    expect(market.day).toBe(0);
    expect(market.companies).toEqual([
      { id: 1, name: setup.state.company.name, isPlayer: true },
      { id: 2, name: 'Harbour Haul', isPlayer: false },
    ]);
    expect(market.regions).toHaveLength(4);
    expect(market.delivered).toEqual({});
    expect(market.awards).toEqual([]);
    expect(setup.market).toEqual(market);

    expect(validateRivalWorldSave(setup.state)).toEqual([]);
    expect(validateRivalWorldSave(JSON.parse(JSON.stringify(setup.state)))).toEqual([]);

    // Same id and difficulty always give the same deterministic start.
    const again = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'normal' });
    expect(JSON.stringify(again.state)).toBe(JSON.stringify(setup.state));
  });

  test('difficulty scales rival starting capital and stores the choice', () => {
    const base = COASTAL_TRADE_SCENARIO.rivals[0].startingCash;
    for (const level of ['easy', 'normal', 'hard'] as const) {
      const setup = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: level });
      expect(setup.difficulty).toBe(level);
      expect(setup.state.difficulty).toBe(level);
      expect(setup.rivals[0].cash).toBe(rivalStartingCapital(level, base));
      // Player start money stays the scenario value; only rivals scale with difficulty.
      expect(setup.state.money).toBe(COASTAL_TRADE_SCENARIO.startMoney);
    }
    const easy = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'easy' });
    const hard = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'hard' });
    expect(easy.rivals[0].cash).toBeLessThan(hard.rivals[0].cash);
  });

  test('sandbox starts with default rival companies and a running sandbox scenario', () => {
    const setup = startLiveSandbox('hard');
    expect(setup.scenarioId).toBe(SANDBOX_SCENARIO.id);
    expect(setup.state.scenarioRun?.scenarioId).toBe('sandbox');
    expect(setup.state.scenarioRun?.status).toBe('running');
    expect(SANDBOX_SCENARIO.rivals).toHaveLength(0);
    expect(setup.rivals.map((rival) => rival.id)).toEqual(DEFAULT_SANDBOX_RIVALS.map((rival) => rival.id));
    for (const rival of setup.rivals) {
      expect(rival.cash).toBe(rivalStartingCapital('hard', SETTINGS.startingMoney));
      expect(typeof rival.name).toBe('string');
    }
    const market = setup.state.rivalMarket;
    expect(market?.companies.map((company) => company.id)).toEqual([1, 2, 3]);
    expect(market?.companies.filter((company) => !company.isPlayer)).toHaveLength(2);
    expect(validateRivalWorldSave(setup.state)).toEqual([]);
  });

  test('a Stage 2 scenario id is accepted and unknown ids are refused', () => {
    const def = findScenarioDef('first-network');
    expect(def?.id).toBe('first-network');
    const setup = startLiveScenario({ scenarioId: 'first-network' });
    expect(setup.state.scenarioRun?.scenarioId).toBe('first-network');
    expect(validateRivalWorldSave(setup.state)).toEqual([]);

    expect(() => startLiveScenario({ scenarioId: 'no-such-scenario' })).toThrow('Unknown scenario');
    expect(() => startLiveScenario({ scenarioId: '  ' })).toThrow('Scenario id');
    expect(() => startLiveSandbox('insane' as never)).toThrow('Unknown difficulty');
    expect(() => startLiveScenario(null as never)).toThrow('Live scenario input');
  });

  test('attachRivalWorld refuses invalid rivals and the player company id', () => {
    const setup = startLiveSandbox('normal');
    const rival = setup.rivals[0];
    expect(() => attachRivalWorld(setup.state, [{ ...rival, id: 1 }], 'normal')).toThrow('belongs to the player');
    expect(() => attachRivalWorld(setup.state, [rival, { ...rival }], 'normal')).toThrow('Duplicate rival company id');
    expect(() => attachRivalWorld(setup.state, [{ ...rival, name: '' }], 'normal')).toThrow('Invalid rival');
    expect(() => attachRivalWorld(setup.state, setup.rivals, 'insane')).toThrow('Unknown difficulty');
  });
});

describe('RIV-012 rival runtime tick helper', () => {
  test('advances rival days, syncs market day and is idempotent per day', () => {
    const setup = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'normal' });
    const state = setup.state;
    const rival = state.rivals![0];
    // Buy a truck so daily running costs are charged.
    const bought = buyRivalVehicle(rival, { transport: 'truck', typeId: 'box_truck' });
    expect(bought.ok).toBe(true);

    const firstDay = advanceRivalRuntime(state, { expand: false });
    // Still day 0: nothing is due yet.
    expect(firstDay.changed).toBe(false);
    expect(rival.day).toBe(0);

    nextDay(state);
    const result = advanceRivalRuntime(state, { expand: false });
    expect(result.changed).toBe(true);
    expect(result.day).toBe(1);
    expect(rival.day).toBe(1);
    expect(result.rivals).toHaveLength(1);
    expect(result.rivals[0].id).toBe(2);
    expect(result.rivals[0].runningCost).toBeGreaterThan(0);
    expect(rival.ledger.some((entry) => entry.category === 'running_cost')).toBe(true);
    expect(result.marketDay).toBe(1);
    expect(state.rivalMarket?.day).toBe(1);
    expect(result.scenario?.ticks).toBe(TICKS_PER_DAY);
    expect(result.scenarioError).toBeNull();

    // Calling again for the same day changes nothing.
    const rivalCash = rival.cash;
    const ledgerLength = rival.ledger.length;
    const repeat = advanceRivalRuntime(state, { expand: false });
    expect(repeat.changed).toBe(false);
    expect(rival.day).toBe(1);
    expect(rival.cash).toBe(rivalCash);
    expect(rival.ledger.length).toBe(ledgerLength);
  });

  test('runs fleet management on the difficulty expansion pace interval', () => {
    // Hard difficulty expands sooner than normal: 10 / 1.25 = 8 days vs 10 days.
    const setup = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'hard' });
    const state = setup.state;
    const rival = state.rivals![0];
    // Day 7 is before the first hard expansion interval day (8).
    for (let i = 0; i < 7; i++) nextDay(state);
    const before = advanceRivalRuntime(state, { expand: false });
    expect(before.rivals[0].expanded).toBe(false);
    expect(rival.day).toBe(7);
    nextDay(state);
    const due = advanceRivalRuntime(state);
    expect(due.rivals[0].expanded).toBe(true);
    expect(due.rivals[0].fleet).toBeDefined();
    expect(rival.day).toBe(8);
    // The same day does not expand twice.
    const repeat = advanceRivalRuntime(state);
    expect(repeat.changed).toBe(false);
    expect(repeat.rivals[0].expanded).toBe(false);
  });

  test('updates the scenario run against the live state and follows the deadline', () => {
    const won = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'normal' });
    const state = won.state;
    state.company.stats.deliveries = 15;
    while (state.routes.length < 2) {
      state.routes.push({ id: 900 + state.routes.length } as never);
    }
    nextDay(state);
    const result = advanceRivalRuntime(state, { expand: false });
    expect(result.scenario?.status).toBe('won');
    expect(state.scenarioRun?.status).toBe('won');
    expect(state.scenarioRun?.finishedAtTick).toBe(state.day * TICKS_PER_DAY);

    const lost = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'normal' });
    const lostState = lost.state;
    const deadline = COASTAL_TRADE_SCENARIO.deadlineDays ?? 1;
    lostState.day = deadline;
    lostState.tickInDay = 0;
    const lostResult = advanceRivalRuntime(lostState, { expand: false });
    expect(lostResult.scenario?.status).toBe('lost');
    expect(lostState.scenarioRun?.status).toBe('lost');
  });

  test('a state without live rival fields is a safe no-op', () => {
    const sim = Simulation.newGame(7);
    const before = JSON.stringify(sim.state);
    const result = advanceRivalRuntime(sim.state);
    expect(result.changed).toBe(false);
    expect(result.rivals).toEqual([]);
    expect(result.scenario).toBeNull();
    expect(result.marketDay).toBeNull();
    expect(JSON.stringify(sim.state)).toBe(before);
  });
});

describe('RIV-012 live world save round-trip', () => {
  test('rivals, market, scenario run and difficulty survive save and load', () => {
    const storage = installMemoryStorage();
    try {
      const setup = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'easy' });
      const state = setup.state;
      const rival = state.rivals![0];
      expect(buyRivalVehicle(rival, { transport: 'truck', typeId: 'box_truck' }).ok).toBe(true);
      nextDay(state);
      advanceRivalRuntime(state, { expand: false });

      expect(validateGameState(JSON.parse(JSON.stringify(state)))).not.toBeNull();
      expect(saveGame(state)).toEqual({ ok: true });
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;

      expect(loaded.state.difficulty).toBe('easy');
      expect(loaded.state.rivals).toEqual(state.rivals);
      expect(loaded.state.rivalMarket).toEqual(state.rivalMarket);
      expect(loaded.state.scenarioRun).toEqual(state.scenarioRun);
      expect(validateRivalWorldSave(loaded.state)).toEqual([]);
      expect(validateScenarioRun(loaded.state.scenarioRun)).toEqual([]);

      // The loaded state continues deterministically the same as the live state.
      for (let i = 0; i < 3; i++) {
        nextDay(state);
        nextDay(loaded.state);
        const a = advanceRivalRuntime(state, { expand: false });
        const b = advanceRivalRuntime(loaded.state, { expand: false });
        expect(JSON.stringify(b)).toBe(JSON.stringify(a));
      }
      expect(JSON.stringify(loaded.state.rivals)).toBe(JSON.stringify(state.rivals));
      expect(JSON.stringify(loaded.state.rivalMarket)).toBe(JSON.stringify(state.rivalMarket));
      expect(JSON.stringify(loaded.state.scenarioRun)).toBe(JSON.stringify(state.scenarioRun));
    } finally {
      storage.restore();
    }
  });

  test('a state without the optional live rival fields still validates', () => {
    const sim = Simulation.newGame(11);
    const plain = JSON.parse(JSON.stringify(sim.state)) as GameState;
    delete plain.difficulty;
    delete plain.rivals;
    delete plain.rivalMarket;
    delete plain.scenarioRun;
    expect(validateGameState(plain)).not.toBeNull();
    expect(validateRivalWorldSave(plain)).toEqual([]);
  });

  test('field validators reject malformed values', () => {
    const setup = startLiveSandbox('normal');
    expect(validateRivalsField('nope')).toEqual(['Rivals must be a list.']);
    expect(validateRivalsField([{ ...setup.rivals[0], id: 1 }]).join(' ')).toContain('player company');
    expect(validateRivalsField([setup.rivals[0], { ...setup.rivals[0] }]).join(' ')).toContain('duplicate rival id');
    expect(validateMarketField({ ...setup.market, version: 99 }).length).toBeGreaterThan(0);
    expect(validateMarketField(null).length).toBeGreaterThan(0);
  });
});
