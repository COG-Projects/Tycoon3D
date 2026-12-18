import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  DESERT_CROSSING_SCENARIO,
  FIVE_PLUS_SANDBOX_COUNT,
  FIVE_PLUS_SANDBOX_IDS,
  FIVE_PLUS_SANDBOX_SCENARIOS,
  FIVE_SCENARIO_COUNT,
  FIVE_SCENARIO_IDS,
  FIVE_SCENARIOS,
  ISLAND_HOPPING_SCENARIO,
  SANDBOX_SCENARIO,
  SANDBOX_SCENARIO_ID,
  COASTAL_TRADE_SCENARIO,
  MOUNTAIN_PASS_SCENARIO,
  RIVER_BASIN_SCENARIO,
  getFiveScenarioDef,
  type FivePlusSandboxId,
} from '../../src/data/scenarios/five';
import { TICKS_PER_DAY } from '../../src/sim/cargo/recipes';
import { validateScenarioDef } from '../../src/sim/scenarios/framework';
import {
  refreshFiveScenarioState,
  setupFiveScenario,
  validateFiveScenarioDef,
  validateFiveScenarioRun,
} from '../../src/sim/scenarios/five';
import type { GameState } from '../../src/sim/types';

function currentElapsed(state: GameState): number {
  return state.day * TICKS_PER_DAY + state.tickInDay;
}

function completeGoal(state: GameState, goal: (typeof FIVE_PLUS_SANDBOX_SCENARIOS)[number]['goals'][number]): void {
  switch (goal.type) {
    case 'cash':
      state.money = Math.max(state.money, goal.target);
      state.company.cash = state.money;
      break;
    case 'stat':
      state.company.stats[goal.stat as string] = goal.target;
      break;
    case 'routes':
      while (state.routes.length < goal.target) {
        state.routes.push({
          id: 9000 + state.routes.length,
        } as unknown as (typeof state.routes)[number]);
      }
      break;
    case 'vehicles':
      while (state.vehicles.length < goal.target) {
        state.vehicles.push({
          id: 8000 + state.vehicles.length,
        } as unknown as (typeof state.vehicles)[number]);
      }
      break;
  }
}

function completeAllGoals(state: GameState, def: (typeof FIVE_PLUS_SANDBOX_SCENARIOS)[number]): void {
  for (const goal of def.goals) completeGoal(state, goal);
}

function goalState(run: ReturnType<typeof setupFiveScenario>['run'], id: string) {
  const goal = run.goals.find((entry) => entry.id === id);
  if (!goal) throw new Error(`Missing goal state ${id}`);
  return goal;
}

describe('RIV-008 five scenarios and sandbox', () => {
  test('five scenarios plus sandbox are distinct and valid', () => {
    expect(FIVE_SCENARIO_COUNT).toBe(5);
    expect(FIVE_PLUS_SANDBOX_COUNT).toBe(6);
    expect(FIVE_SCENARIO_IDS).toEqual([
      'coastal-trade',
      'mountain-pass',
      'river-basin',
      'desert-crossing',
      'island-hopping',
    ]);
    expect(FIVE_PLUS_SANDBOX_IDS).toEqual([...FIVE_SCENARIO_IDS, 'sandbox']);
    expect(FIVE_SCENARIOS).toHaveLength(5);
    expect(FIVE_PLUS_SANDBOX_SCENARIOS).toHaveLength(6);
    expect(FIVE_PLUS_SANDBOX_SCENARIOS[5]).toBe(SANDBOX_SCENARIO);
    expect(SANDBOX_SCENARIO_ID).toBe('sandbox');

    for (const id of FIVE_PLUS_SANDBOX_IDS) {
      const def = getFiveScenarioDef(id);
      expect(def.id).toBe(id);
      expect(validateScenarioDef(def)).toEqual([]);
      expect(validateFiveScenarioDef(def)).toEqual([]);
    }
    expect(() => getFiveScenarioDef('no-such-scenario')).toThrow('Unknown scenario: no-such-scenario.');
    expect(() => getFiveScenarioDef('')).toThrow('Scenario id must be a non-empty string.');

    // Distinct starts: ids, names, money, seeds and goal signatures.
    expect(new Set(FIVE_PLUS_SANDBOX_SCENARIOS.map((def) => def.id)).size).toBe(6);
    expect(new Set(FIVE_PLUS_SANDBOX_SCENARIOS.map((def) => def.name)).size).toBe(6);
    expect(new Set(FIVE_PLUS_SANDBOX_SCENARIOS.map((def) => def.startMoney)).size).toBe(6);
    expect(new Set(FIVE_PLUS_SANDBOX_SCENARIOS.map((def) => def.seed)).size).toBe(6);
    const signatures = FIVE_PLUS_SANDBOX_SCENARIOS.map((def) =>
      def.goals
        .map((goal) => `${goal.type}:${goal.stat ?? '-'}:${goal.target}`)
        .sort()
        .join('|'),
    );
    expect(new Set(signatures).size).toBe(6);
    expect(new Set(FIVE_PLUS_SANDBOX_SCENARIOS.map((def) => def.rivals.length)).size).toBe(3);
    expect(SANDBOX_SCENARIO.rivals).toEqual([]);
    expect(SANDBOX_SCENARIO.deadlineDays).toBeUndefined();
    for (const def of FIVE_SCENARIOS) {
      expect(def.deadlineDays).toBeGreaterThan(0);
      expect(def.description.length).toBeGreaterThan(20);
      expect(def.goals.length).toBeGreaterThan(0);
      expect(def.unlocks.unlockedTypeIds).toContain('box_truck');
    }
    expect(MOUNTAIN_PASS_SCENARIO.startMoney).toBeLessThan(COASTAL_TRADE_SCENARIO.startMoney);
    expect(RIVER_BASIN_SCENARIO.mapSize).toBe(256);
    expect(ISLAND_HOPPING_SCENARIO.mapSize).toBe(256);
    expect(DESERT_CROSSING_SCENARIO.rivals).toHaveLength(2);
  });

  test('each scenario and sandbox starts with the expected state', () => {
    for (const def of FIVE_PLUS_SANDBOX_SCENARIOS) {
      const setup = setupFiveScenario(def.id);
      expect(setup.scenarioId).toBe(def.id);
      expect(setup.state.mapSize).toBe(def.mapSize);
      expect(setup.state.seed).toBe(def.seed);
      expect(setup.state.money).toBe(def.startMoney);
      expect(setup.state.company.cash).toBe(def.startMoney);
      expect(setup.state.scenarioRun).toBeDefined();
      expect(setup.run).toEqual(setup.state.scenarioRun);
      expect(validateFiveScenarioRun(setup.run)).toEqual([]);
      expect(setup.run.scenarioId).toBe(def.id);
      expect(setup.run.ticks).toBe(0);
      expect(setup.run.status).toBe('running');
      expect(setup.run.finishedAtTick).toBeNull();
      expect(setup.run.goals).toHaveLength(def.goals.length);
      expect(setup.state.unlocks.unlockedTypeIds).toEqual(
        expect.arrayContaining(def.unlocks.unlockedTypeIds ?? []),
      );
      for (const goal of def.goals) {
        const runGoal = goalState(setup.run, goal.id);
        expect(runGoal.target).toBe(goal.target);
        expect(runGoal.complete).toBe(false);
        expect(runGoal.completedAtTick).toBeNull();
        expect(runGoal.value).toBeLessThan(goal.target);
        if (goal.type === 'cash') expect(runGoal.value).toBe(def.startMoney);
        else expect(runGoal.value).toBe(0);
      }
      expect(setup.rivals).toHaveLength(def.rivals.length);
      def.rivals.forEach((rivalDef, index) => {
        const rival = setup.rivals[index];
        expect(rival.id).toBe(rivalDef.id);
        expect(rival.name).toBe(rivalDef.name);
        expect(rival.cash).toBe(rivalDef.startingCash);
        expect(rival.debt).toBe(rivalDef.startingDebt ?? 0);
        expect(rival.vehicles).toEqual([]);
        expect(rival.routes).toEqual([]);
      });
    }

    const sandbox = setupFiveScenario('sandbox');
    expect(sandbox.rivals).toEqual([]);
    expect(sandbox.state.money).toBe(250_000);
    expect(sandbox.state.mapSize).toBe(256);
    expect(sandbox.run.goals[0].target).toBe(1_000_000);
  });

  test('each scenario and sandbox is completable and wins when all goals are met', () => {
    for (const def of FIVE_SCENARIOS) {
      const setup = setupFiveScenario(def.id);
      const state = setup.state;

      const firstGoal = def.goals[0];
      completeGoal(state, firstGoal);
      const partial = refreshFiveScenarioState(def.id, state);
      expect(partial.scenarioId).toBe(def.id);
      expect(partial.status).toBe('running');
      expect(partial.finishedAtTick).toBeNull();
      expect(goalState(partial, firstGoal.id).complete).toBe(true);
      expect(goalState(partial, firstGoal.id).completedAtTick).toBe(currentElapsed(state));
      if (def.goals.length > 1) {
        expect(partial.goals.some((goal) => !goal.complete)).toBe(true);
      }

      state.day = 3;
      state.tickInDay = 4;
      const tick = currentElapsed(state);
      completeAllGoals(state, def);
      const finished = refreshFiveScenarioState(def.id, state);
      expect(finished.status).toBe('won');
      expect(finished.finishedAtTick).toBe(tick);
      expect(finished.ticks).toBe(tick);
      expect(finished.goals).toHaveLength(def.goals.length);
      expect(finished.goals.every((goal) => goal.complete)).toBe(true);
      expect(finished.goals.every((goal) => goal.completedAtTick !== null)).toBe(true);
      expect(validateFiveScenarioRun(finished)).toEqual([]);
      expect(state.scenarioRun).toEqual(finished);

      state.money = 0;
      state.company.stats.deliveries = 0;
      state.routes.length = 0;
      state.vehicles.length = 0;
      const after = refreshFiveScenarioState(def.id, state);
      expect(after.status).toBe('won');
      expect(after.finishedAtTick).toBe(tick);
    }
  });

  test('deadline scenarios lose when time runs out before completion', () => {
    for (const def of FIVE_SCENARIOS) {
      const setup = setupFiveScenario(def.id);
      const state = setup.state;
      state.day = def.deadlineDays as number;
      state.tickInDay = 0;
      const lostAt = (def.deadlineDays as number) * TICKS_PER_DAY;
      const lost = refreshFiveScenarioState(def.id, state);
      expect(lost.status).toBe('lost');
      expect(lost.finishedAtTick).toBe(lostAt);
      expect(lost.goals.every((goal) => !goal.complete)).toBe(true);

      completeAllGoals(state, def);
      const after = refreshFiveScenarioState(def.id, state);
      expect(after.status).toBe('lost');
      expect(after.finishedAtTick).toBe(lostAt);
    }

    const def = COASTAL_TRADE_SCENARIO;
    const setup = setupFiveScenario(def.id);
    setup.state.day = (def.deadlineDays as number) - 1;
    setup.state.tickInDay = 0;
    completeAllGoals(setup.state, def);
    const won = refreshFiveScenarioState(def.id, setup.state);
    expect(won.status).toBe('won');
    expect(won.finishedAtTick).toBe(((def.deadlineDays as number) - 1) * TICKS_PER_DAY);
  });

  test('sandbox has no deadline and stays selectable', () => {
    const def = SANDBOX_SCENARIO;
    expect(def.deadlineDays).toBeUndefined();
    const setup = setupFiveScenario('sandbox');
    expect(setup.state.money).toBe(250_000);
    expect(setup.state.mapSize).toBe(256);
    expect(setup.rivals).toEqual([]);
    expect(setup.run.status).toBe('running');
    expect(setup.run.goals).toHaveLength(1);
    expect(setup.run.goals[0].target).toBe(1_000_000);
    expect(setup.run.goals[0].complete).toBe(false);
    completeAllGoals(setup.state, def);
    const finished = refreshFiveScenarioState('sandbox', setup.state);
    expect(finished.status).toBe('won');
    expect(finished.finishedAtTick).toBe(0);
  });

  test('five scenario modules are plain TypeScript and lookup covers all ids', () => {
    for (const file of ['src/data/scenarios/five.ts', 'src/sim/scenarios/five.ts']) {
      const text = readFileSync(file, 'utf8');
      expect(text).toContain('Plain TypeScript');
      expect(text).not.toContain("from 'three'");
    }
    for (const id of FIVE_PLUS_SANDBOX_IDS) {
      const def = getFiveScenarioDef(id as FivePlusSandboxId);
      expect(def.id).toBe(id);
    }
    expect(JSON.parse(JSON.stringify(FIVE_PLUS_SANDBOX_SCENARIOS))).toEqual(
      FIVE_PLUS_SANDBOX_SCENARIOS,
    );
  });
});
