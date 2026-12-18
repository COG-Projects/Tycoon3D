import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  FIRST_NETWORK_SCENARIO,
  INDUSTRY_CHAIN_SCENARIO,
  SCENARIO_COUNT,
  SCENARIO_IDS,
  THREE_SCENARIOS,
  TOWN_SUPPLY_SCENARIO,
  getScenarioDef,
  type ScenarioId,
} from '../../src/data/scenarios/three';
import type { ScenarioDef } from '../../src/data/scenarios/framework';
import {
  refreshScenarioState,
  setupScenario,
  validateScenarioDef,
  validateScenarioRun,
  type ScenarioSetup,
} from '../../src/sim/scenarios/framework';
import { SETTINGS } from '../../src/data/settings';
import type { GameState } from '../../src/sim/types';

const TICKS_PER_DAY = SETTINGS.ticksPerDay;

function currentElapsed(state: GameState): number {
  return state.day * TICKS_PER_DAY + state.tickInDay;
}

function completeGoal(state: GameState, goal: ScenarioDef['goals'][number]): void {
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

function completeAllGoals(state: GameState, def: ScenarioDef): void {
  for (const goal of def.goals) completeGoal(state, goal);
}

function goalState(run: ScenarioSetup['run'], id: string) {
  const goal = run.goals.find((entry) => entry.id === id);
  if (!goal) throw new Error(`Missing goal state ${id}`);
  return goal;
}

describe('RIV-007 three scenarios', () => {
  test('three distinct scenarios exist with valid definitions and starts', () => {
    expect(SCENARIO_COUNT).toBe(3);
    expect(SCENARIO_IDS).toEqual(['first-network', 'town-supply', 'industry-chain']);
    expect(THREE_SCENARIOS).toHaveLength(3);
    expect(Object.isFrozen(THREE_SCENARIOS)).toBe(true);
    expect(THREE_SCENARIOS[0]).toBe(FIRST_NETWORK_SCENARIO);
    expect(THREE_SCENARIOS[1]).toBe(TOWN_SUPPLY_SCENARIO);
    expect(THREE_SCENARIOS[2]).toBe(INDUSTRY_CHAIN_SCENARIO);

    for (const id of SCENARIO_IDS) {
      const def = getScenarioDef(id);
      expect(def.id).toBe(id);
      expect(THREE_SCENARIOS).toContain(def);
      expect(validateScenarioDef(def)).toEqual([]);
    }
    expect(() => getScenarioDef('no-such-scenario')).toThrow('Unknown scenario: no-such-scenario.');
    expect(() => getScenarioDef('')).toThrow('Scenario id must be a non-empty string.');
    expect(() => getScenarioDef(null as never)).toThrow('Scenario id must be a non-empty string.');

    // Distinct starts: ids, names, money, seeds, map sizes, rivals and deadlines differ.
    expect(new Set(THREE_SCENARIOS.map((def) => def.id)).size).toBe(3);
    expect(new Set(THREE_SCENARIOS.map((def) => def.name)).size).toBe(3);
    expect(new Set(THREE_SCENARIOS.map((def) => def.startMoney)).size).toBe(3);
    expect(new Set(THREE_SCENARIOS.map((def) => def.seed)).size).toBe(3);
    expect(new Set(THREE_SCENARIOS.map((def) => def.mapSize)).size).toBe(2);
    expect(new Set(THREE_SCENARIOS.map((def) => def.deadlineDays)).size).toBe(3);
    expect(FIRST_NETWORK_SCENARIO.startMoney).toBeLessThan(TOWN_SUPPLY_SCENARIO.startMoney);
    expect(TOWN_SUPPLY_SCENARIO.startMoney).toBeLessThan(INDUSTRY_CHAIN_SCENARIO.startMoney);
    expect(FIRST_NETWORK_SCENARIO.rivals).toEqual([]);
    expect(TOWN_SUPPLY_SCENARIO.rivals).toHaveLength(1);
    expect(INDUSTRY_CHAIN_SCENARIO.rivals).toHaveLength(2);
    expect(FIRST_NETWORK_SCENARIO.mapSize).toBe(128);
    expect(TOWN_SUPPLY_SCENARIO.mapSize).toBe(128);
    expect(INDUSTRY_CHAIN_SCENARIO.mapSize).toBe(256);

    // Distinct goals: each scenario has its own win condition signature.
    const signatures = THREE_SCENARIOS.map((def) =>
      def.goals
        .map((goal) => `${goal.type}:${goal.stat ?? '-'}:${goal.target}`)
        .sort()
        .join('|'),
    );
    expect(new Set(signatures).size).toBe(3);
    expect(FIRST_NETWORK_SCENARIO.goals.map((goal) => goal.id)).toEqual([
      'first-route',
      'first-vehicle',
      'first-delivery',
    ]);
    expect(TOWN_SUPPLY_SCENARIO.goals.map((goal) => goal.id)).toEqual([
      'supply-deliveries',
      'supply-routes',
      'supply-vehicles',
    ]);
    expect(INDUSTRY_CHAIN_SCENARIO.goals.map((goal) => goal.id)).toEqual([
      'chain-cash',
      'chain-deliveries',
      'chain-routes',
      'chain-vehicles',
    ]);
    for (const def of THREE_SCENARIOS) {
      expect(def.description.length).toBeGreaterThan(20);
      expect(def.goals.length).toBeGreaterThan(0);
      expect(def.unlocks.unlockedTypeIds).toContain('box_truck');
    }
  });

  test('each scenario start state matches its definition and starts running', () => {
    for (const def of THREE_SCENARIOS) {
      const setup = setupScenario(def);
      expect(setup.scenarioId).toBe(def.id);
      expect(setup.state.mapSize).toBe(def.mapSize);
      expect(setup.state.seed).toBe(def.seed);
      expect(setup.state.money).toBe(def.startMoney);
      expect(setup.state.company.cash).toBe(def.startMoney);
      expect(setup.state.scenarioRun).toBeDefined();
      expect(setup.run).toEqual(setup.state.scenarioRun);
      expect(validateScenarioRun(setup.run)).toEqual([]);
      expect(setup.run.scenarioId).toBe(def.id);
      expect(setup.run.seed).toBe(def.seed);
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

    // Named scenarios have the expected starting character.
    const first = setupScenario(FIRST_NETWORK_SCENARIO);
    expect(first.rivals).toEqual([]);
    expect(first.state.money).toBe(45_000);
    const supply = setupScenario(TOWN_SUPPLY_SCENARIO);
    expect(supply.rivals.map((rival) => rival.name)).toEqual(['Market Freight']);
    expect(supply.state.money).toBe(75_000);
    const chain = setupScenario(INDUSTRY_CHAIN_SCENARIO);
    expect(chain.rivals.map((rival) => rival.name)).toEqual(['Foundry Line', 'Steel & Rail']);
    expect(chain.rivals[0].debt).toBe(10_000);
    expect(chain.state.mapSize).toBe(256);
    expect(chain.state.money).toBe(125_000);
  });

  test('every scenario is completable and wins when all goals are met', () => {
    for (const def of THREE_SCENARIOS) {
      const setup = setupScenario(def);
      const state = setup.state;

      // Partial progress keeps the scenario running.
      const firstGoal = def.goals[0];
      completeGoal(state, firstGoal);
      const partial = refreshScenarioState(def, state);
      expect(partial.scenarioId).toBe(def.id);
      expect(partial.status).toBe('running');
      expect(partial.finishedAtTick).toBeNull();
      expect(goalState(partial, firstGoal.id).complete).toBe(true);
      expect(goalState(partial, firstGoal.id).completedAtTick).toBe(currentElapsed(state));
      if (def.goals.length > 1) {
        expect(partial.goals.some((goal) => !goal.complete)).toBe(true);
      } else {
        // Not used by the three cards, but keep the logic explicit.
        expect(partial.status).toBe('won');
      }

      // Complete the remaining goals and refresh at a later tick.
      state.day = 3;
      state.tickInDay = 4;
      const tick = currentElapsed(state);
      for (const goal of def.goals) completeGoal(state, goal);
      const finished = refreshScenarioState(def, state);
      expect(finished.status).toBe('won');
      expect(finished.finishedAtTick).toBe(tick);
      expect(finished.ticks).toBe(tick);
      expect(finished.goals).toHaveLength(def.goals.length);
      expect(finished.goals.every((goal) => goal.complete)).toBe(true);
      expect(finished.goals.every((goal) => goal.completedAtTick !== null)).toBe(true);
      expect(validateScenarioRun(finished)).toEqual([]);
      expect(state.scenarioRun).toEqual(finished);

      // The original first-goal completion time is kept.
      expect(goalState(finished, firstGoal.id).completedAtTick).toBeLessThanOrEqual(tick);

      // A won scenario stays won even if goals fall back below target.
      state.money = 0;
      state.company.stats.deliveries = 0;
      state.routes.length = 0;
      state.vehicles.length = 0;
      const after = refreshScenarioState(def, state);
      expect(after.status).toBe('won');
      expect(after.finishedAtTick).toBe(tick);
    }
  });

  test('scenarios have clear deadlines and lose when time runs out first', () => {
    for (const def of THREE_SCENARIOS) {
      expect(def.deadlineDays).toBeGreaterThan(0);
      const setup = setupScenario(def);
      const state = setup.state;
      state.day = def.deadlineDays as number;
      state.tickInDay = 0;
      const lostAt = def.deadlineDays as number * TICKS_PER_DAY;
      const lost = refreshScenarioState(def, state);
      expect(lost.status).toBe('lost');
      expect(lost.finishedAtTick).toBe(lostAt);
      expect(lost.goals.every((goal) => !goal.complete)).toBe(true);

      // Completing goals after the deadline does not turn the loss into a win.
      completeAllGoals(state, def);
      const after = refreshScenarioState(def, state);
      expect(after.status).toBe('lost');
      expect(after.finishedAtTick).toBe(lostAt);
    }

    // Finishing before the deadline still wins.
    const def = FIRST_NETWORK_SCENARIO;
    const setup = setupScenario(def);
    setup.state.day = (def.deadlineDays as number) - 1;
    setup.state.tickInDay = 0;
    completeAllGoals(setup.state, def);
    const won = refreshScenarioState(def, setup.state);
    expect(won.status).toBe('won');
    expect(won.finishedAtTick).toBe(((def.deadlineDays as number) - 1) * TICKS_PER_DAY);
  });

  test('scenario data is plain TypeScript and lookup covers all ids', () => {
    const text = readFileSync('src/data/scenarios/three.ts', 'utf8');
    expect(text).toContain('Plain TypeScript data, no Three.js');
    expect(text).not.toContain("from 'three'");

    const byId = new Map<string, ScenarioDef>();
    for (const id of SCENARIO_IDS) byId.set(id, getScenarioDef(id as ScenarioId));
    expect(byId.size).toBe(3);
    expect(JSON.parse(JSON.stringify(THREE_SCENARIOS))).toEqual(THREE_SCENARIOS);
  });
});
