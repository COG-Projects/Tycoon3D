import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { loadGame, saveGame, validateGameState } from '../../src/save';
import { buyRivalVehicle } from '../../src/sim/rivals/company';
import {
  advanceLiveRivals,
  hasLiveRivalState,
  tickLiveRivals,
} from '../../src/sim/rivals/liveTick';
import { advanceRivalRuntime } from '../../src/sim/rivals/runtime';
import { startLiveScenario, startLiveSandbox } from '../../src/sim/scenarios/live';
import { Simulation } from '../../src/sim/simulation';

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

function tickMany(sim: Simulation, ticks: number): void {
  for (let i = 0; i < ticks; i++) sim.tick();
}

describe('RIV-016 live rival day rollover', () => {
  test('a live Simulation tick advances rivals once per game day with running costs, market day and scenario goals', () => {
    const setup = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'normal' });
    const state = setup.state;
    const rival = state.rivals![0]!;
    const bought = buyRivalVehicle(rival, { transport: 'truck', typeId: 'box_truck' });
    expect(bought.ok).toBe(true);
    const rivalCashBefore = rival.cash;
    const rivalLedgerBefore = rival.ledger.length;

    const sim = Simulation.newGame(1);
    sim.loadState(state);

    // Day 0: 19 ticks stay in the same day and pay no rival running cost.
    tickMany(sim, SETTINGS.ticksPerDay - 1);
    expect(state.day).toBe(0);
    expect(rival.day).toBe(0);
    expect(rival.cash).toBe(rivalCashBefore);
    expect(rival.ledger.length).toBe(rivalLedgerBefore);

    // Tick 20 rolls the day and advances the rival runtime once.
    sim.tick();
    expect(state.day).toBe(1);
    expect(rival.day).toBe(1);
    const runningEntries = rival.ledger.filter((entry) => entry.category === 'running_cost');
    expect(runningEntries).toHaveLength(1);
    expect(runningEntries[0]!.amount).toBeLessThan(0);
    expect(runningEntries[0]!.refId).toBe((bought as { ok: true; vehicle: { id: number } }).vehicle.id);
    expect(state.rivalMarket?.day).toBe(1);
    expect(state.scenarioRun?.ticks).toBe(SETTINGS.ticksPerDay);

    // An immediate repeat runtime call on the same day is a no-op.
    const immediateRepeat = advanceRivalRuntime(state, { expand: false });
    expect(immediateRepeat.changed).toBe(false);
    expect(rival.day).toBe(1);
    expect(rival.cash).toBe(rival.cash);

    // A scenario goal updates from the live player state at the rollover.
    const goal = state.scenarioRun?.goals.find((entry) => entry.id === 'coastal-deliveries');
    expect(goal?.value).toBe(0);
    expect(goal?.complete).toBe(false);

    // More ticks in the same day do not advance the rival again.
    const cashAfter = rival.cash;
    const ledgerAfter = rival.ledger.length;
    tickMany(sim, 5);
    expect(state.day).toBe(1);
    expect(rival.day).toBe(1);
    expect(rival.cash).toBe(cashAfter);
    expect(rival.ledger.length).toBe(ledgerAfter);
    expect(state.scenarioRun?.ticks).toBe(SETTINGS.ticksPerDay);

    // A repeat runtime call for the same day never advances the rival again.
    advanceRivalRuntime(state, { expand: false });
    expect(rival.day).toBe(1);
    expect(rival.cash).toBe(cashAfter);
    expect(rival.ledger.length).toBe(ledgerAfter);
  });

  test('live rollover updates scenario goal progress and the market day', () => {
    const setup = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'normal' });
    const state = setup.state;
    state.company.stats.deliveries = 7;
    const sim = Simulation.newGame(2);
    sim.loadState(state);

    tickMany(sim, SETTINGS.ticksPerDay);
    expect(state.day).toBe(1);
    const goal = state.scenarioRun?.goals.find((entry) => entry.id === 'coastal-deliveries');
    expect(goal?.value).toBe(7);
    expect(goal?.complete).toBe(false);
    expect(state.rivalMarket?.day).toBe(1);
    expect(state.rivalMarket?.companies.map((company) => company.id)).toEqual([1, 2]);

    // Goal progress catches up at the next live day rollover.
    state.company.stats.deliveries = 15;
    tickMany(sim, SETTINGS.ticksPerDay);
    expect(state.day).toBe(2);
    const goalNext = state.scenarioRun?.goals.find((entry) => entry.id === 'coastal-deliveries');
    expect(goalNext?.value).toBe(15);
    expect(goalNext?.complete).toBe(true);
    expect(goalNext?.completedAtTick).toBe(2 * SETTINGS.ticksPerDay);
    expect(state.rivalMarket?.day).toBe(2);
  });

  test('rivals run fleet management on the live expansion interval', () => {
    const setup = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'hard' });
    const state = setup.state;
    const rival = state.rivals![0]!;
    // A truck with no route makes a loss, so the fleet turn sells it on the interval day.
    const bought = buyRivalVehicle(rival, { transport: 'truck', typeId: 'box_truck' });
    expect(bought.ok).toBe(true);
    // Keep cash low so the growth planner has no budget after the sale. This test checks
    // the live fleet turn and the loss response; planner growth is covered by RIV-003/004.
    for (const company of state.rivals!) company.cash = 0;
    rival.cash = -6000;
    const sim = Simulation.newGame(3);
    sim.loadState(state);

    // Hard difficulty expands every 8 days (10 / 1.25 from the RIV-009 rules).
    tickMany(sim, 8 * SETTINGS.ticksPerDay);
    expect(state.day).toBe(8);
    expect(rival.day).toBe(8);
    expect(state.rivalMarket?.day).toBe(8);
    expect(rival.vehicles).toHaveLength(0);
    const sale = rival.ledger.find((entry) => entry.category === 'vehicle_sale');
    expect(sale).toBeDefined();
    expect(sale?.amount).toBeGreaterThan(0);

    // The live helper reports that the expansion turn ran at the interval day.
    const fresh = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'hard' }).state;
    fresh.rivals = [fresh.rivals![0]!];
    fresh.rivals[0]!.cash = 0;
    fresh.day = 8;
    fresh.tickInDay = 0;
    const result = tickLiveRivals(fresh);
    expect(result.error).toBeNull();
    expect(result.runtime?.rivals[0]?.expanded).toBe(true);
    expect(result.runtime?.rivals[0]?.fleet).toBeDefined();
    expect(fresh.rivals![0]!.day).toBe(8);
  });

  test('rivals survive save and load with no duplicate advance after load', () => {
    const storage = installMemoryStorage();
    try {
      const setup = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'normal' });
      const state = setup.state;
      const rival = state.rivals![0]!;
      expect(buyRivalVehicle(rival, { transport: 'truck', typeId: 'box_truck' }).ok).toBe(true);
      const sim = Simulation.newGame(4);
      sim.loadState(state);

      tickMany(sim, SETTINGS.ticksPerDay);
      expect(state.day).toBe(1);
      expect(rival.day).toBe(1);
      expect(saveGame(state)).toEqual({ ok: true });
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(validateGameState(JSON.parse(JSON.stringify(loaded.state)))).not.toBeNull();
      expect(loaded.state.rivals).toEqual(state.rivals);
      expect(loaded.state.rivalMarket).toEqual(state.rivalMarket);
      expect(loaded.state.scenarioRun).toEqual(state.scenarioRun);

      const reloaded = Simulation.newGame(5);
      reloaded.loadState(loaded.state);
      const loadedRival = reloaded.state.rivals![0]!;
      const cashAfterLoad = loadedRival.cash;
      const ledgerAfterLoad = loadedRival.ledger.length;

      // Same day after load: a repeat runtime call and more ticks do not advance again.
      const repeat = advanceRivalRuntime(reloaded.state, { expand: false });
      expect(repeat.changed).toBe(false);
      tickMany(reloaded, SETTINGS.ticksPerDay - 1);
      expect(reloaded.state.day).toBe(1);
      expect(loadedRival.day).toBe(1);
      expect(loadedRival.cash).toBe(cashAfterLoad);
      expect(loadedRival.ledger.length).toBe(ledgerAfterLoad);

      // The next day advances exactly one rival day, like the original live game.
      reloaded.tick();
      tickMany(sim, SETTINGS.ticksPerDay);
      expect(reloaded.state.day).toBe(2);
      expect(loadedRival.day).toBe(2);
      expect(sim.state.day).toBe(2);
      expect(rival.day).toBe(2);
      expect(loadedRival.ledger.filter((entry) => entry.category === 'running_cost')).toHaveLength(2);
      expect(JSON.stringify(reloaded.state.rivals)).toBe(JSON.stringify(sim.state.rivals));
      expect(JSON.stringify(reloaded.state.rivalMarket)).toBe(JSON.stringify(sim.state.rivalMarket));
      expect(JSON.stringify(reloaded.state.scenarioRun)).toBe(JSON.stringify(sim.state.scenarioRun));
    } finally {
      storage.restore();
    }
  });

  test('old saves without rival fields keep ticking and bad rival data never stops the tick', () => {
    const plain = Simulation.newGame(7);
    const before = JSON.stringify(plain.state);
    expect(hasLiveRivalState(plain.state)).toBe(false);
    const noop = tickLiveRivals(plain.state);
    expect(noop).toEqual({ runtime: null, advanced: false, error: null });
    expect(JSON.stringify(plain.state)).toBe(before);
    expect(advanceLiveRivals(plain.state)).toEqual({ runtime: null, advanced: false, error: null });

    tickMany(plain, SETTINGS.ticksPerDay);
    expect(plain.state.day).toBe(1);

    // Bad rival data reports an error in the result and the live tick keeps running.
    const bad = Simulation.newGame(8);
    bad.state.difficulty = 'insane' as never;
    bad.state.rivals = [];
    const failed = tickLiveRivals(bad.state);
    expect(failed.advanced).toBe(false);
    expect(failed.runtime).toBeNull();
    expect(failed.error).toContain('Unknown difficulty');
    tickMany(bad, SETTINGS.ticksPerDay);
    expect(bad.state.day).toBe(1);

    // A sandbox live setup has default rivals and advances with the live tick.
    const sandbox = startLiveSandbox('normal');
    const sandboxSim = Simulation.newGame(9);
    sandboxSim.loadState(sandbox.state);
    tickMany(sandboxSim, SETTINGS.ticksPerDay);
    expect(sandbox.state.day).toBe(1);
    expect(sandbox.state.rivals!.every((company) => company.day === 1)).toBe(true);
    expect(sandbox.state.rivalMarket?.day).toBe(1);
  });
});
