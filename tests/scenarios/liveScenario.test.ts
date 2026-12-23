import { describe, expect, test } from 'bun:test';
import { DIFFICULTY_LEVELS, DIFFICULTY_PROFILES } from '../../src/data/economy/difficulty';
import {
  COASTAL_TRADE_SCENARIO,
  FIVE_PLUS_SANDBOX_SCENARIOS,
  SANDBOX_SCENARIO,
} from '../../src/data/scenarios/five';
import { MAP_SIZES } from '../../src/data/settings';
import { loadGame, saveGame, validateGameState } from '../../src/save';
import { TICKS_PER_DAY } from '../../src/sim/cargo/recipes';
import { getDifficultyProfile } from '../../src/sim/economy/difficulty';
import { rivalStartingCapital } from '../../src/sim/rivals/difficulty';
import { advanceRivalRuntime, findScenarioDef, validateRivalWorldSave } from '../../src/sim/rivals/runtime';
import { validateScenarioRun } from '../../src/sim/scenarios/framework';
import {
  DEFAULT_LIVE_SCENARIO_ID,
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

describe('UI-071 live scenario start choices', () => {
  test('every scenario and the sandbox starts on 128 and 256 maps with the chosen seed', () => {
    for (const def of FIVE_PLUS_SANDBOX_SCENARIOS) {
      // Default start keeps the scenario definition map size and seed.
      const fallback = startLiveScenario({ scenarioId: def.id });
      expect(fallback.mapSize).toBe(def.mapSize);
      expect(fallback.seed).toBe(def.seed);
      expect(fallback.state.mapSize).toBe(def.mapSize);
      expect(fallback.state.seed).toBe(def.seed);
      expect(fallback.state.scenarioRun?.seed).toBe(def.seed);

      for (const mapSize of MAP_SIZES) {
        const setup = startLiveScenario({
          scenarioId: def.id,
          mapSize,
          seed: 12_345,
          difficulty: 'normal',
        });
        expect(setup.scenarioId).toBe(def.id);
        expect(setup.scenarioName).toBe(def.name);
        expect(setup.description).toBe(def.description);
        expect(setup.mapSize).toBe(mapSize);
        expect(setup.seed).toBe(12_345);
        expect(setup.startMoney).toBe(def.startMoney);
        expect(setup.deadlineDays).toBe(def.deadlineDays ?? null);
        expect(setup.state.mapSize).toBe(mapSize);
        expect(setup.state.seed).toBe(12_345);
        expect(setup.state.heights.length).toBe(mapSize * mapSize);
        expect(setup.state.money).toBe(def.startMoney);
        expect(setup.state.company.cash).toBe(def.startMoney);
        expect(setup.state.scenarioRun?.scenarioId).toBe(def.id);
        expect(setup.state.scenarioRun?.seed).toBe(12_345);
        expect(setup.run).toEqual(setup.state.scenarioRun);
        expect(validateScenarioRun(setup.state.scenarioRun)).toEqual([]);
        expect(validateRivalWorldSave(setup.state)).toEqual([]);

        // Every selected goal is returned with its real target and start value.
        expect(setup.goals).toHaveLength(def.goals.length);
        expect(setup.goals.map((goal) => goal.id)).toEqual(def.goals.map((goal) => goal.id));
        for (let i = 0; i < def.goals.length; i++) {
          const goalDef = def.goals[i]!;
          const goal = setup.goals[i]!;
          const runGoal = setup.run.goals[i]!;
          expect(goal.name).toBe(goalDef.name);
          expect(goal.description).toBe(goalDef.description ?? '');
          expect(goal.type).toBe(goalDef.type);
          expect(goal.stat).toBe(goalDef.stat ?? null);
          expect(goal.target).toBe(goalDef.target);
          expect(goal.value).toBe(runGoal.value);
          expect(goal.target).toBe(runGoal.target);
          expect(goal.complete).toBe(runGoal.complete);
          expect(goal.completedAtTick).toBe(runGoal.completedAtTick);
          expect(Number.isFinite(goal.target)).toBe(true);
          expect(Number.isFinite(goal.value)).toBe(true);
          expect(goal.complete).toBe(false);
          expect(goal.completedAtTick).toBeNull();
          if (goal.type === 'cash') {
            expect(goal.value).toBe(def.startMoney);
          } else {
            expect(goal.value).toBe(0);
          }
        }

        // The market regions cover the chosen map size.
        const last = setup.market.regions[setup.market.regions.length - 1]!;
        expect(last.maxX).toBe(mapSize - 1);
        expect(last.maxY).toBe(mapSize - 1);
      }
    }
  });

  test('the same choices give the same start; another seed or map size gives a different world', () => {
    const choices = { scenarioId: 'coastal-trade', difficulty: 'hard', mapSize: 256, seed: 77 } as const;
    const first = startLiveScenario(choices);
    const second = startLiveScenario({
      seed: 77,
      mapSize: 256,
      difficulty: 'hard',
      scenarioId: 'coastal-trade',
    });
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(JSON.stringify(second.state)).toBe(JSON.stringify(first.state));
    expect(first.state.mapSize).toBe(256);
    expect(first.state.seed).toBe(77);

    // Explicit defaults equal the implicit defaults.
    const implicit = startLiveScenario({ scenarioId: 'coastal-trade' });
    const explicit = startLiveScenario({
      scenarioId: 'coastal-trade',
      mapSize: COASTAL_TRADE_SCENARIO.mapSize,
      seed: COASTAL_TRADE_SCENARIO.seed,
      difficulty: 'normal',
    });
    expect(JSON.stringify(explicit)).toBe(JSON.stringify(implicit));

    // A different seed changes the world, the state and the scenario run seed.
    const otherSeed = startLiveScenario({ ...choices, seed: 78 });
    expect(otherSeed.state.seed).toBe(78);
    expect(otherSeed.state.scenarioRun?.seed).toBe(78);
    expect(otherSeed.state.heights.length).toBe(256 * 256);
    expect(otherSeed.state.heights).not.toEqual(first.state.heights);

    // A smaller map changes the world size and the height map.
    const smallMap = startLiveScenario({ ...choices, mapSize: 128 });
    expect(smallMap.state.mapSize).toBe(128);
    expect(smallMap.state.seed).toBe(77);
    expect(smallMap.state.heights.length).toBe(128 * 128);
    expect(smallMap.state.heights).not.toEqual(first.state.heights);

    // The world depends only on map size and seed, not on difficulty.
    const easySmall = startLiveScenario({
      scenarioId: 'coastal-trade',
      difficulty: 'easy',
      mapSize: 128,
      seed: 77,
    });
    expect(JSON.stringify(easySmall.state.heights)).toBe(JSON.stringify(smallMap.state.heights));
  });

  test('the setup returns the selected goals and difficulty profile with real numbers', () => {
    const coastal = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'normal' });
    expect(coastal.scenarioName).toBe('Coastal Trade');
    expect(coastal.description).toBe(COASTAL_TRADE_SCENARIO.description);
    expect(coastal.mapSize).toBe(128);
    expect(coastal.seed).toBe(40_404);
    expect(coastal.startMoney).toBe(65_000);
    expect(coastal.deadlineDays).toBe(50);
    expect(coastal.goals).toEqual([
      {
        id: 'coastal-deliveries',
        name: 'Complete 15 deliveries',
        description: 'Deliver cargo along coastal lanes.',
        type: 'stat',
        stat: 'deliveries',
        target: 15,
        value: 0,
        complete: false,
        completedAtTick: null,
      },
      {
        id: 'coastal-routes',
        name: 'Open two routes',
        description: '',
        type: 'routes',
        stat: null,
        target: 2,
        value: 0,
        complete: false,
        completedAtTick: null,
      },
    ]);
    expect(coastal.difficultyProfile).toEqual(DIFFICULTY_PROFILES.normal);
    expect(coastal.difficultyProfile).toEqual(getDifficultyProfile('normal'));

    const river = startLiveScenario({ scenarioId: 'river-basin' });
    expect(river.mapSize).toBe(256);
    expect(river.seed).toBe(60_606);
    expect(river.startMoney).toBe(90_000);
    expect(river.deadlineDays).toBe(90);
    expect(river.goals.map((goal) => [goal.id, goal.type, goal.target, goal.value])).toEqual([
      ['river-cash', 'cash', 120_000, 90_000],
      ['river-deliveries', 'stat', 18, 0],
      ['river-routes', 'routes', 3, 0],
    ]);

    const sandbox = startLiveScenario({});
    expect(sandbox.scenarioId).toBe(DEFAULT_LIVE_SCENARIO_ID);
    expect(sandbox.scenarioId).toBe(SANDBOX_SCENARIO.id);
    expect(sandbox.scenarioName).toBe('Sandbox');
    expect(sandbox.mapSize).toBe(256);
    expect(sandbox.seed).toBe(90_909);
    expect(sandbox.startMoney).toBe(250_000);
    expect(sandbox.deadlineDays).toBeNull();
    expect(sandbox.goals).toEqual([
      {
        id: 'sandbox-cash',
        name: 'Reach $1,000,000 cash',
        description: 'Grow company cash to $1,000,000 or more.',
        type: 'cash',
        stat: null,
        target: 1_000_000,
        value: 250_000,
        complete: false,
        completedAtTick: null,
      },
    ]);
    expect(sandbox.rivals.map((rival) => rival.id)).toEqual(DEFAULT_SANDBOX_RIVALS.map((rival) => rival.id));
    expect(sandbox.rivals.map((rival) => rival.name)).toEqual(DEFAULT_SANDBOX_RIVALS.map((rival) => rival.name));
    expect(sandbox.rivals.map((rival) => rival.cash)).toEqual([50_000, 50_000]);
    expect(sandbox.state.money).toBe(250_000);
    expect(sandbox.state.rivals).toEqual(sandbox.rivals);
    expect(sandbox.market.regions[0]?.maxX).toBe(127);

    // A Stage 2 scenario also accepts a chosen map size and seed.
    const firstNetwork = startLiveScenario({ scenarioId: 'first-network', mapSize: 256, seed: 3 });
    expect(firstNetwork.scenarioId).toBe('first-network');
    expect(firstNetwork.state.mapSize).toBe(256);
    expect(firstNetwork.state.seed).toBe(3);
    expect(firstNetwork.state.heights.length).toBe(256 * 256);
    expect(firstNetwork.goals.map((goal) => goal.id)).toEqual(
      findScenarioDef('first-network')!.goals.map((goal) => goal.id),
    );
    expect(
      firstNetwork.goals.every((goal) => Number.isFinite(goal.target) && Number.isFinite(goal.value)),
    ).toBe(true);
    expect(validateRivalWorldSave(firstNetwork.state)).toEqual([]);
  });

  test('difficulty applies the real profile numbers and scales rival cash', () => {
    const expected = {
      easy: { startingMoney: 75_000, maxDebt: 50_000, rivalStrength: 0.75, eventPressure: 0.75, rivalCash: 41_250 },
      normal: { startingMoney: 50_000, maxDebt: 20_000, rivalStrength: 1, eventPressure: 1, rivalCash: 55_000 },
      hard: { startingMoney: 25_000, maxDebt: 8_000, rivalStrength: 1.25, eventPressure: 1.25, rivalCash: 68_750 },
    } as const;
    for (const level of DIFFICULTY_LEVELS) {
      const setup = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: level });
      const want = expected[level];
      expect(setup.difficulty).toBe(level);
      expect(setup.state.difficulty).toBe(level);
      expect(setup.difficultyProfile).toEqual(DIFFICULTY_PROFILES[level]);
      expect(setup.difficultyProfile.level).toBe(level);
      expect(setup.difficultyProfile.startingMoney).toBe(want.startingMoney);
      expect(setup.difficultyProfile.loanLimits.maxDebt).toBe(want.maxDebt);
      expect(setup.difficultyProfile.rivalStrength).toBe(want.rivalStrength);
      expect(setup.difficultyProfile.eventPressure).toBe(want.eventPressure);
      // Rival cash uses the real rival strength on the scenario rival's starting cash.
      expect(setup.rivals[0]?.cash).toBe(want.rivalCash);
      expect(setup.rivals[0]?.cash).toBe(rivalStartingCapital(level, 55_000));
      expect(setup.rivals[0]?.debt).toBe(0);
      // Scenario start money is part of the scenario definition; difficulty scales rivals only.
      expect(setup.state.money).toBe(COASTAL_TRADE_SCENARIO.startMoney);
      expect(validateRivalWorldSave(setup.state)).toEqual([]);
    }

    const mountainHard = startLiveScenario({ scenarioId: 'mountain-pass', difficulty: 'hard' });
    expect(mountainHard.rivals.map((rival) => [rival.id, rival.name, rival.cash, rival.debt])).toEqual([
      [2, 'Peak Freight', 62_500, 0],
      [3, 'Alpine Rail', 75_000, 5_000],
    ]);
    expect(mountainHard.state.rivals).toEqual(mountainHard.rivals);

    const sandboxEasy = startLiveSandbox('easy');
    expect(sandboxEasy.rivals.map((rival) => rival.cash)).toEqual([37_500, 37_500]);
    expect(sandboxEasy.difficultyProfile.startingMoney).toBe(75_000);
  });

  test('invalid map sizes, seeds, difficulty and scenario ids are rejected', () => {
    for (const mapSize of [64, 0, 512, 128.5, '256', null, Number.NaN]) {
      expect(() => startLiveScenario({ mapSize: mapSize as never })).toThrow('Map size must be 128 or 256.');
    }
    for (const seed of [-1, 1.5, 4_294_967_296, Number.NaN, Infinity, '42', null]) {
      expect(() => startLiveScenario({ seed: seed as never })).toThrow(
        'Seed must be a whole number from 0 to 4294967295.',
      );
    }
    // Boundary seeds are accepted.
    for (const seed of [0, 4_294_967_295]) {
      const setup = startLiveScenario({ scenarioId: 'coastal-trade', seed });
      expect(setup.seed).toBe(seed);
      expect(setup.state.seed).toBe(seed);
      expect(setup.state.scenarioRun?.seed).toBe(seed);
    }
    // Invalid choices are rejected for scenarios that have their own map size and seed.
    expect(() => startLiveScenario({ scenarioId: 'river-basin', mapSize: 512 as never })).toThrow(
      'Map size must be 128 or 256.',
    );
    expect(() => startLiveScenario({ scenarioId: 'river-basin', seed: -5 })).toThrow(
      'Seed must be a whole number',
    );

    expect(() => startLiveScenario({ scenarioId: 'no-such-scenario' })).toThrow('Unknown scenario');
    expect(() => startLiveScenario({ scenarioId: '   ' })).toThrow('Scenario id');
    expect(() => startLiveScenario({ difficulty: 'insane' as never })).toThrow('Unknown difficulty');
    expect(() => startLiveScenario(null as never)).toThrow('Live scenario input');
    expect(() => startLiveScenario([] as never)).toThrow('Live scenario input');
  });

  test('a 256-map start with a chosen seed plays, updates goals and survives save and load', () => {
    const storage = installMemoryStorage();
    try {
      const setup = startLiveScenario({
        scenarioId: 'coastal-trade',
        difficulty: 'easy',
        mapSize: 256,
        seed: 4_242,
      });
      const state = setup.state;
      expect(state.mapSize).toBe(256);
      expect(state.seed).toBe(4_242);
      expect(state.money).toBe(65_000);
      expect(state.difficulty).toBe('easy');
      expect(state.rivals?.[0]?.cash).toBe(41_250);
      expect(validateGameState(JSON.parse(JSON.stringify(state)))).not.toBeNull();

      expect(saveGame(state)).toEqual({ ok: true });
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.mapSize).toBe(256);
      expect(loaded.state.seed).toBe(4_242);
      expect(loaded.state.difficulty).toBe('easy');
      expect(loaded.state.rivals).toEqual(state.rivals);
      expect(loaded.state.rivalMarket).toEqual(state.rivalMarket);
      expect(loaded.state.scenarioRun).toEqual(state.scenarioRun);
      expect(validateRivalWorldSave(loaded.state)).toEqual([]);

      // The loaded 256-map state runs: one day of ticks advances rivals and scenario goals.
      const sim = Simulation.newGame(1);
      sim.loadState(loaded.state);
      const live: GameState = loaded.state;
      expect(live.scenarioRun?.goals.map((goal) => goal.value)).toEqual([0, 0]);
      for (let i = 0; i < TICKS_PER_DAY; i++) sim.tick();
      expect(live.day).toBe(1);
      expect(live.scenarioRun?.ticks).toBe(TICKS_PER_DAY);
      expect(live.scenarioRun?.goals[0]?.value).toBe(0);
      expect(live.rivals?.[0]?.day).toBe(1);
      expect(live.rivalMarket?.day).toBe(1);

      // Goal progress reaches the run and wins the scenario.
      live.company.stats.deliveries = 15;
      while (live.routes.length < 2) {
        live.routes.push({ id: 900 + live.routes.length } as never);
      }
      live.day = 2;
      live.tickInDay = 0;
      const result = advanceRivalRuntime(live, { expand: false });
      expect(result.scenario?.status).toBe('won');
      expect(live.scenarioRun?.status).toBe('won');
      expect(live.scenarioRun?.finishedAtTick).toBe(2 * TICKS_PER_DAY);
      expect(live.scenarioRun?.goals.every((goal) => goal.complete)).toBe(true);
      expect(live.rivalMarket?.day).toBe(2);
    } finally {
      storage.restore();
    }
  });
});
