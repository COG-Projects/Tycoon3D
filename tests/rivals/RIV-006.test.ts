import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ScenarioDef } from '../../src/data/scenarios/framework';
import { SETTINGS } from '../../src/data/settings';
import {
  createRivalCompany,
  loadRivalCompanies,
  saveRivalCompanies,
  validateRivalCompany,
} from '../../src/sim/rivals/company';
import {
  createScenarioRun,
  measureScenarioGoal,
  refreshScenarioState,
  setupScenario,
  updateScenarioRun,
  validateScenarioDef,
  validateScenarioRun,
  type ScenarioRunState,
} from '../../src/sim/scenarios/framework';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { GameState } from '../../src/sim/types';
import { createRngState } from '../../src/sim/rng';
import { saveGame, loadGame, validateGameState } from '../../src/save';

const SEED = 12_345;
const TICKS_PER_DAY = SETTINGS.ticksPerDay;

const BASE_SCENARIO: ScenarioDef = {
  id: 'test-valley',
  name: 'Test Valley',
  description: 'A small scenario for the framework tests.',
  startMoney: 60_000,
  mapSize: 128,
  seed: SEED,
  goals: [
    { id: 'cash', name: 'Earn cash', type: 'cash', target: 80_000 },
    { id: 'deliveries', name: 'Deliver cargo', type: 'stat', stat: 'deliveries', target: 5 },
    { id: 'routes', name: 'Open routes', type: 'routes', target: 2 },
    { id: 'fleet', name: 'Own a vehicle', type: 'vehicles', target: 1 },
  ],
  rivals: [
    { id: 2, name: 'Rival Freight', startingCash: 45_000 },
    { id: 3, name: 'Rival Rail', startingCash: 55_000, startingDebt: 5_000 },
  ],
  unlocks: {
    unlockedTypeIds: ['box_truck'],
    milestones: { deliveries: 2 },
    completedContracts: ['starter_contract'],
  },
  deadlineDays: 40,
};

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

function goalState(run: ScenarioRunState, id: string) {
  const goal = run.goals.find((entry) => entry.id === id);
  if (!goal) throw new Error(`Missing goal state ${id}`);
  return goal;
}

function stateSnapshot(state: GameState): unknown {
  return JSON.parse(JSON.stringify(state)) as unknown;
}

describe('RIV-006 scenario framework', () => {
  test('validates scenario definitions: money, map, seed, goals, rivals and unlocks', () => {
    expect(validateScenarioDef(BASE_SCENARIO)).toEqual([]);

    // Rivals and goals may be empty only where allowed: goals need at least one entry.
    const solo = { ...BASE_SCENARIO, id: 'solo', rivals: [], deadlineDays: undefined };
    expect(validateScenarioDef(solo)).toEqual([]);
    expect(validateScenarioDef({ ...BASE_SCENARIO, unlocks: {} })).toEqual([]);

    const invalid: Array<[string, unknown, string]> = [
      ['null definition', null, 'object'],
      ['list definition', [], 'object'],
      ['empty id', { ...BASE_SCENARIO, id: ' ' }, 'id'],
      ['empty name', { ...BASE_SCENARIO, name: '' }, 'name'],
      ['empty description', { ...BASE_SCENARIO, description: '' }, 'description'],
      ['negative startMoney', { ...BASE_SCENARIO, startMoney: -1 }, 'startMoney'],
      ['fractional startMoney', { ...BASE_SCENARIO, startMoney: 100.5 }, 'startMoney'],
      ['bad mapSize', { ...BASE_SCENARIO, mapSize: 64 }, 'mapSize'],
      ['negative seed', { ...BASE_SCENARIO, seed: -1 }, 'seed'],
      ['fractional seed', { ...BASE_SCENARIO, seed: 1.5 }, 'seed'],
      ['overflow seed', { ...BASE_SCENARIO, seed: 0x1_0000_0000 }, 'seed'],
      ['empty goals', { ...BASE_SCENARIO, goals: [] }, 'goals'],
      ['goal not an object', { ...BASE_SCENARIO, goals: ['cash'] }, 'goal 0'],
      [
        'duplicate goal ids',
        {
          ...BASE_SCENARIO,
          goals: [
            { id: 'dup', name: 'A', type: 'cash', target: 1 },
            { id: 'dup', name: 'B', type: 'cash', target: 2 },
          ],
        },
        'repeated',
      ],
      [
        'unknown goal type',
        { ...BASE_SCENARIO, goals: [{ id: 'g', name: 'G', type: 'fame', target: 1 }] },
        'unknown goal type',
      ],
      [
        'zero goal target',
        { ...BASE_SCENARIO, goals: [{ id: 'g', name: 'G', type: 'cash', target: 0 }] },
        'target',
      ],
      [
        'fractional goal target',
        { ...BASE_SCENARIO, goals: [{ id: 'g', name: 'G', type: 'routes', target: 1.5 }] },
        'target',
      ],
      [
        'stat goal without stat key',
        { ...BASE_SCENARIO, goals: [{ id: 'g', name: 'G', type: 'stat', target: 1 }] },
        'stat key',
      ],
      [
        'rival duplicate id',
        {
          ...BASE_SCENARIO,
          rivals: [
            { id: 2, name: 'A', startingCash: 100 },
            { id: 2, name: 'B', startingCash: 200 },
          ],
        },
        'repeated',
      ],
      [
        'rival negative cash',
        { ...BASE_SCENARIO, rivals: [{ id: 2, name: 'A', startingCash: -1 }] },
        'startingCash',
      ],
      [
        'rival negative debt',
        {
          ...BASE_SCENARIO,
          rivals: [{ id: 2, name: 'A', startingCash: 100, startingDebt: -1 }],
        },
        'startingDebt',
      ],
      ['unlocks not object', { ...BASE_SCENARIO, unlocks: null }, 'unlocks'],
      [
        'unknown unlocked vehicle type',
        { ...BASE_SCENARIO, unlocks: { unlockedTypeIds: ['not_a_vehicle'] } },
        'unknown',
      ],
      [
        'repeated unlocked type',
        { ...BASE_SCENARIO, unlocks: { unlockedTypeIds: ['box_truck', 'box_truck'] } },
        'repeated',
      ],
      [
        'negative milestone',
        { ...BASE_SCENARIO, unlocks: { milestones: { deliveries: -1 } } },
        'milestone',
      ],
      [
        'bad completed contract',
        { ...BASE_SCENARIO, unlocks: { completedContracts: [''] } },
        'completed contract',
      ],
      ['zero deadlineDays', { ...BASE_SCENARIO, deadlineDays: 0 }, 'deadlineDays'],
      ['fractional deadlineDays', { ...BASE_SCENARIO, deadlineDays: 2.5 }, 'deadlineDays'],
    ];
    for (const [label, raw, pattern] of invalid) {
      const errors = validateScenarioDef(raw);
      if (errors.length === 0) throw new Error(`Expected validation errors for ${label}`);
      expect(errors.join(' ').toLowerCase()).toContain(pattern.toLowerCase());
      expect(() => setupScenario(raw as ScenarioDef)).toThrow('Invalid scenario definition');
    }

    // Goal measurement rejects malformed goals and unknown types.
    expect(() => measureScenarioGoal(null as never, {} as GameState)).toThrow('goal');
    expect(() =>
      measureScenarioGoal({ id: 'g', name: 'G', type: 'fame', target: 1 } as never, {
        money: 0,
      } as GameState),
    ).toThrow('Unknown scenario goal type');
    expect(() =>
      measureScenarioGoal({ id: 'g', name: 'G', type: 'stat', target: 1 }, {
        money: 0,
        company: { stats: {} },
      } as GameState),
    ).toThrow('stat key');
  });

  test('setup applies money, map, seed, rivals, unlocks and is deterministic', () => {
    const setup = setupScenario(BASE_SCENARIO);
    const { state, rivals, run } = setup;
    expect(setup.scenarioId).toBe('test-valley');

    // Start money goes to both the player cash and the company cash.
    expect(state.version).toBe(SAVE_VERSION);
    expect(state.seed).toBe(SEED);
    expect(state.mapSize).toBe(128);
    expect(state.money).toBe(60_000);
    expect(state.company.cash).toBe(60_000);
    expect(state.rngState).toEqual(createRngState(SEED));
    expect(state.heights).toHaveLength(128 * 128);
    expect(state.roads).toHaveLength(128 * 128);
    expect(state.industries.length).toBeGreaterThan(0);
    expect(state.towns.length).toBeGreaterThan(0);

    // Unlocks: granted vehicle types, milestone counters and completed contracts.
    expect(state.unlocks.unlockedTypeIds).toEqual(['box_truck']);
    expect(state.unlocks.milestones).toEqual({ deliveries: 2 });
    expect(state.unlocks.completedContracts).toEqual(['starter_contract']);

    // Rivals use the shared rival company rules with the scenario cash and debt.
    expect(rivals).toHaveLength(2);
    expect(rivals[0]).toEqual(
      createRivalCompany({ id: 2, name: 'Rival Freight', startingCash: 45_000 }),
    );
    expect(rivals[1]).toEqual(
      createRivalCompany({
        id: 3,
        name: 'Rival Rail',
        startingCash: 55_000,
        startingDebt: 5_000,
      }),
    );
    for (const rival of rivals) expect(validateRivalCompany(rival)).toEqual([]);

    // Initial run: all goals measured at tick 0, none complete yet, status running.
    expect(run).toEqual({
      scenarioId: 'test-valley',
      seed: SEED,
      ticks: 0,
      status: 'running',
      finishedAtTick: null,
      goals: [
        { id: 'cash', value: 60_000, target: 80_000, complete: false, completedAtTick: null },
        { id: 'deliveries', value: 0, target: 5, complete: false, completedAtTick: null },
        { id: 'routes', value: 0, target: 2, complete: false, completedAtTick: null },
        { id: 'fleet', value: 0, target: 1, complete: false, completedAtTick: null },
      ],
    });
    expect(state.scenarioRun).toEqual(run);
    expect(state.scenarioRun).not.toBe(run);
    expect(validateScenarioRun(state.scenarioRun)).toEqual([]);

    // Same definition gives the same setup, with fresh independent objects.
    const again = setupScenario(BASE_SCENARIO);
    expect(stateSnapshot(again.state)).toEqual(stateSnapshot(state));
    expect(again.rivals).toEqual(rivals);
    expect(again.run).toEqual(run);
    expect(again.state).not.toBe(state);
    expect(again.state.heights).not.toBe(state.heights);
    expect(again.state.scenarioRun).not.toBe(state.scenarioRun);

    // A different seed changes the world; the setup still follows the definition.
    const otherSeed = setupScenario({ ...BASE_SCENARIO, id: 'other-seed', seed: SEED + 1 });
    expect(otherSeed.state.seed).toBe(SEED + 1);
    expect(otherSeed.state.heights).not.toEqual(state.heights);
    expect(otherSeed.run.scenarioId).toBe('other-seed');

    // The 256x256 map from FND-009 is supported through the same definition field.
    const large = setupScenario({
      ...BASE_SCENARIO,
      id: 'large-map',
      mapSize: 256,
      rivals: [],
      unlocks: {},
    });
    expect(large.state.mapSize).toBe(256);
    expect(large.state.heights).toHaveLength(256 * 256);
    expect(large.state.industries.length).toBeGreaterThan(0);
    expect(large.rivals).toEqual([]);
    expect(large.state.unlocks).toEqual({
      unlockedTypeIds: [],
      milestones: {},
      completedContracts: [],
    });

    // An empty unlocks block is fine and grants nothing beyond the starter rules.
    const noUnlocks = setupScenario({ ...BASE_SCENARIO, id: 'bare', unlocks: {} });
    expect(noUnlocks.state.unlocks).toEqual({
      unlockedTypeIds: [],
      milestones: {},
      completedContracts: [],
    });
  });

  test('tracks goals, win, loss by deadline and keeps the first finished result', () => {
    const setup = setupScenario(BASE_SCENARIO);
    const def = BASE_SCENARIO;
    const state = setup.state;

    // Goal tracking is pure: updating does not change the input run or the state.
    const initial = setup.run;
    const unchanged = updateScenarioRun(initial, def, state);
    expect(unchanged).toEqual(initial);
    expect(initial.status).toBe('running');

    // Cash goal completes at tick 3 and keeps that tick as more time passes.
    state.tickInDay = 3;
    state.money = 80_000;
    const atTick3 = updateScenarioRun(initial, def, state);
    expect(atTick3.status).toBe('running');
    expect(atTick3.ticks).toBe(3);
    expect(goalState(atTick3, 'cash')).toEqual({
      id: 'cash',
      value: 80_000,
      target: 80_000,
      complete: true,
      completedAtTick: 3,
    });
    expect(goalState(atTick3, 'deliveries').complete).toBe(false);
    expect(initial.status).toBe('running');
    expect(initial.goals[0]?.complete).toBe(false);

    // Stat goal reads company.stats and completes at tick 5.
    state.tickInDay = 5;
    state.company.stats.deliveries = 5;
    const atTick5 = updateScenarioRun(atTick3, def, state);
    expect(goalState(atTick5, 'cash').completedAtTick).toBe(3);
    expect(goalState(atTick5, 'deliveries')).toEqual({
      id: 'deliveries',
      value: 5,
      target: 5,
      complete: true,
      completedAtTick: 5,
    });
    expect(atTick5.status).toBe('running');

    // Routes and vehicles goals count the fleet arrays. Meeting every goal wins at tick 7.
    state.tickInDay = 7;
    state.routes.push({} as never, {} as never);
    state.vehicles.push({} as never);
    const won = updateScenarioRun(atTick5, def, state);
    expect(goalState(won, 'routes')).toMatchObject({ value: 2, complete: true, completedAtTick: 7 });
    expect(goalState(won, 'fleet')).toMatchObject({ value: 1, complete: true, completedAtTick: 7 });
    expect(won.status).toBe('won');
    expect(won.finishedAtTick).toBe(7);
    expect(won.ticks).toBe(7);
    expect(validateScenarioRun(won)).toEqual([]);

    // A finished scenario keeps its won status even if cash later falls.
    state.tickInDay = 9;
    state.money = 1_000;
    const afterWin = updateScenarioRun(won, def, state);
    expect(afterWin.status).toBe('won');
    expect(afterWin.finishedAtTick).toBe(7);
    expect(goalState(afterWin, 'cash')).toMatchObject({ value: 1_000, complete: false });
    expect(goalState(afterWin, 'cash').completedAtTick).toBeNull();

    // Deadline: one goal that is not met within deadlineDays loses when the time is up.
    const timed: ScenarioDef = {
      ...BASE_SCENARIO,
      id: 'timed',
      goals: [{ id: 'cash', name: 'Big cash', type: 'cash', target: 90_000 }],
      deadlineDays: 2,
      unlocks: {},
      rivals: [],
    };
    const timedSetup = setupScenario(timed);
    const timedState = timedSetup.state;
    timedState.day = 1;
    timedState.tickInDay = TICKS_PER_DAY - 1;
    expect(updateScenarioRun(timedSetup.run, timed, timedState).status).toBe('running');
    timedState.day = 2;
    timedState.tickInDay = 0;
    const lost = updateScenarioRun(timedSetup.run, timed, timedState);
    expect(lost.status).toBe('lost');
    expect(lost.finishedAtTick).toBe(2 * TICKS_PER_DAY);
    expect(lost.ticks).toBe(2 * TICKS_PER_DAY);
    expect(lost.goals[0]).toMatchObject({ value: 60_000, complete: false });

    // Meeting the last goal exactly at the deadline is a win: win is checked first.
    const edgeSetup = setupScenario(timed);
    edgeSetup.state.day = 2;
    edgeSetup.state.tickInDay = 0;
    edgeSetup.state.money = 90_000;
    const edgeWin = updateScenarioRun(edgeSetup.run, timed, edgeSetup.state);
    expect(edgeWin.status).toBe('won');
    expect(edgeWin.finishedAtTick).toBe(2 * TICKS_PER_DAY);

    // A goal already met at the start counts at tick 0; all goals met at start wins at 0.
    const easy: ScenarioDef = {
      ...BASE_SCENARIO,
      id: 'easy',
      startMoney: 10_000,
      goals: [{ id: 'cash', name: 'Cash', type: 'cash', target: 5_000 }],
      deadlineDays: undefined,
      unlocks: {},
      rivals: [],
    };
    const easySetup = setupScenario(easy);
    expect(easySetup.run.status).toBe('won');
    expect(easySetup.run.finishedAtTick).toBe(0);
    expect(goalState(easySetup.run, 'cash')).toMatchObject({
      value: 10_000,
      complete: true,
      completedAtTick: 0,
    });

    // Run and definition mismatch, bad runs and bad states are refused.
    const otherDef = { ...def, id: 'another' };
    expect(() => updateScenarioRun(initial, otherDef, state)).toThrow('not another');
    expect(() => updateScenarioRun(null as never, def, state)).toThrow('Invalid scenario run');
    expect(() => updateScenarioRun(initial, def, { day: -1 } as GameState)).toThrow('day');
    expect(validateScenarioRun(null)).toEqual(['Scenario run must be an object.']);
    expect(validateScenarioRun({ ...initial, status: 'paused' }).join(' ')).toContain('status');
    expect(validateScenarioRun({ ...initial, finishedAtTick: 1 }).join(' ')).toContain(
      'finishedAtTick',
    );
    expect(
      validateScenarioRun({
        ...initial,
        status: 'won',
        finishedAtTick: null,
      }).join(' '),
    ).toContain('finishedAtTick');
    expect(
      validateScenarioRun({
        ...initial,
        goals: [{ id: 'cash', value: 0, target: 1, complete: true, completedAtTick: null }],
      }).join(' '),
    ).toContain('completedAtTick');
  });

  test('scenario run is save-safe: JSON saves, loadGame and rivals round-trip', () => {
    const def: ScenarioDef = {
      ...BASE_SCENARIO,
      id: 'save-test',
      goals: [
        { id: 'cash', name: 'Earn cash', type: 'cash', target: 70_000 },
        { id: 'deliveries', name: 'Deliver cargo', type: 'stat', stat: 'deliveries', target: 3 },
      ],
    };
    const setup = setupScenario(def);
    const state = setup.state;

    // refreshScenarioState updates the run stored on the state after progress.
    state.tickInDay = 4;
    state.money = 65_000;
    state.company.stats.deliveries = 2;
    const mid = refreshScenarioState(def, state);
    expect(mid.status).toBe('running');
    expect(mid.ticks).toBe(4);
    expect(goalState(mid, 'cash')).toMatchObject({ value: 65_000, complete: false });
    expect(goalState(mid, 'deliveries')).toMatchObject({ value: 2, complete: false });
    expect(state.scenarioRun).toEqual(mid);

    state.tickInDay = 6;
    state.money = 70_000;
    state.company.stats.deliveries = 3;
    const won = refreshScenarioState(def, state);
    expect(won.status).toBe('won');
    expect(won.finishedAtTick).toBe(6);
    expect(state.scenarioRun).toEqual(won);

    // v9 save validation accepts the state and keeps the scenarioRun root field.
    expect(validateGameState(JSON.parse(JSON.stringify(state)))).not.toBeNull();
    expect(validateGameState(stateSnapshot(state))?.scenarioRun).toEqual(won);

    const storage = installMemoryStorage();
    try {
      expect(saveGame(state)).toEqual({ ok: true });
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.scenarioRun).toEqual(won);
      expect(validateScenarioRun(loaded.state.scenarioRun)).toEqual([]);
      expect(loaded.state.money).toBe(70_000);
      expect(loaded.state.company.stats.deliveries).toBe(3);
      expect(loaded.state.unlocks).toEqual(state.unlocks);

      // The loaded state continues the scenario exactly like the live state.
      const sim = Simulation.newGame(1);
      sim.loadState(loaded.state);
      expect(sim.state.scenarioRun).toEqual(won);
      const continued = refreshScenarioState(def, loaded.state);
      expect(continued).toEqual(won);

      // Rebuilding a missing run on the loaded state measures the same progress.
      delete loaded.state.scenarioRun;
      const recreated = refreshScenarioState(def, loaded.state);
      expect(recreated).toEqual(won);
      expect(recreated.scenarioId).toBe('save-test');
      expect(loaded.state.scenarioRun).toEqual(won);
    } finally {
      storage.restore();
    }

    // Rivals save and load with the existing RIV-001 helpers without loss.
    const savedRivals = JSON.parse(JSON.stringify(saveRivalCompanies(setup.rivals)));
    const loadedRivals = loadRivalCompanies(savedRivals);
    expect(loadedRivals).toEqual(setup.rivals);
    expect(loadedRivals).not.toBe(setup.rivals);

    // A malformed stored run is refused without changing the state.
    const broken = createScenarioRun(def, setup.state);
    const badState = { ...setup.state, scenarioRun: { ...broken, status: 'paused' } } as GameState;
    expect(() => refreshScenarioState(def, badState)).toThrow('Invalid scenario run');
    expect(badState.scenarioRun?.status).toBe('paused');
    expect(() => refreshScenarioState({ ...def, id: 'other' }, setup.state)).toThrow('not other');
  });

  test('scenario framework modules are plain TypeScript with no Three.js or unseeded random', () => {
    const root = path.resolve(import.meta.dir, '../..');
    for (const relative of ['src/sim/scenarios/framework.ts', 'src/data/scenarios/framework.ts']) {
      const source = readFileSync(path.join(root, relative), 'utf8');
      const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(code).not.toMatch(/\bMath\.random\b/);
      expect(source).not.toMatch(/\bMath\.random\b/);
      expect(source).not.toMatch(/\bDate\.now\b/);
      expect(source).not.toMatch(
        /\b(?:from|import|require)\s*\(?\s*['"](?:three|three\/[^'"]*)['"]/,
      );
      expect(source).not.toMatch(
        /\b(?:from|import)\s*\(?\s*['"][^'"]*(?:render\/|ui\/|audio\/)['"]/,
      );
    }
  });
});
