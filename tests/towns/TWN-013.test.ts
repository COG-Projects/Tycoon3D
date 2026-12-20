import { describe, expect, test } from 'bun:test';
import { TOWN_TYPES, getTownType } from '../../src/data/towns';
import {
  TOWN_DEMAND_RATES,
  TOWN_DEMAND_RULES,
  advanceTownDemandDays,
  deliverToTownDemand,
  getTownDemand,
  getTownDemandProgress,
  loadTownDemand,
  saveTownDemand,
  townGrowthFactor,
  townGrowthGoal,
  townGrowthGoalForKind,
  townGrowthGoalMet,
  townGrowthPointsPerBuilding,
  validateTownDemandState,
  type GameStateWithTownDemand,
} from '../../src/sim/towns/demand';
import type { GameState, TileCoord, TownBuilding, TownKind, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

const CENTER: TileCoord = { x: 7, y: 7 };

function makeBuilding(tile: TileCoord): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTownWorld(kind: TownKind): GameState {
  const size = 15;
  const town: TownState = {
    id: 1,
    name: `Test ${kind}`,
    kind,
    tile: { ...CENTER },
    buildings: [makeBuilding(CENTER)],
  };
  return {
    version: 9,
    seed: 1,
    mapSize: size,
    heights: new Array<number>(size * size).fill(1),
    roads: new Array<boolean>(size * size).fill(false),
    money: 50_000,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries: [],
    towns: [town],
    depots: [],
    stations: [],
    truck: null,
    company: { id: 1, name: 'Tycoon Transport', cash: 50_000, debt: 0, stats: {} },
    vehicles: [],
    routes: [],
    groups: [],
    unlocks: createUnlockState(),
    ledger: [],
    recipes: {},
    consumerDemand: {},
  };
}

/** Deliver whole daily demand; skip categories set to 0. */
function deliverDay(
  state: GameState,
  kind: TownKind,
  options: { skip?: 'food' | 'goods' | 'fuel' | 'mail' } = {},
): void {
  const rates = TOWN_DEMAND_RATES[kind];
  const cargos: Array<['food' | 'goods' | 'fuel' | 'mail', string]> = [
    ['food', 'bread'],
    ['goods', 'goods'],
    ['fuel', 'fuel'],
    ['mail', 'mail'],
  ];
  for (const [category, cargoId] of cargos) {
    if (category === options.skip) continue;
    deliverToTownDemand(state, 1, cargoId, rates[category]);
  }
}

describe('TWN-013 town growth cargo goals', () => {
  test('a city needs goods, a town needs food and a village has no goal', () => {
    expect(getTownType('village').growthGoal).toBeNull();
    expect(getTownType('town').growthGoal).toBe('food');
    expect(getTownType('city').growthGoal).toBe('goods');
    expect(townGrowthGoalForKind('village')).toBeNull();
    expect(townGrowthGoalForKind('town')).toBe('food');
    expect(townGrowthGoalForKind('city')).toBe('goods');
    expect(() => townGrowthGoalForKind('hamlet')).toThrow('Unknown town kind');
    expect(TOWN_TYPES.map((type) => [type.id, type.growthGoal])).toEqual([
      ['village', null],
      ['town', 'food'],
      ['city', 'goods'],
    ]);

    for (const kind of ['village', 'town', 'city'] as const) {
      const state = makeTownWorld(kind);
      expect(townGrowthGoal(state, 1)).toBe(getTownType(kind).growthGoal);
      expect(townGrowthGoalMet(state, 1)).toBe(true);
      advanceTownDemandDays(state, 1, 1);
      const progress = getTownDemandProgress(state, 1);
      if (kind === 'village') {
        expect(progress.growthGoalMet).toBe(true);
        expect(progress.goalConsumed).toBe(0);
        expect(progress.goalDemand).toBe(0);
        expect(townGrowthGoalMet(state, 1)).toBe(true);
      } else {
        expect(progress.growthGoalMet).toBe(false);
        expect(progress.goalConsumed).toBe(0);
        expect(progress.goalDemand).toBe(TOWN_DEMAND_RATES[kind][kind === 'city' ? 'goods' : 'food']);
        expect(townGrowthGoalMet(state, 1)).toBe(false);
      }
    }
  });

  test('the goal resets each day', () => {
    const city = makeTownWorld('city');
    // Day 1: enough goods for the city's daily goods demand.
    deliverToTownDemand(city, 1, 'goods', TOWN_DEMAND_RATES.city.goods);
    advanceTownDemandDays(city, 1, 1);
    const progress = getTownDemandProgress(city, 1);
    expect(progress.growthGoalMet).toBe(true);
    expect(progress.goalConsumed).toBe(4);
    expect(progress.goalDemand).toBe(4);
    expect(townGrowthGoalMet(city, 1)).toBe(true);

    // Day 2: no goods, so the goal is unmet even though day 1 met it.
    advanceTownDemandDays(city, 1, 1);
    expect(progress.growthGoalMet).toBe(false);
    expect(progress.goalConsumed).toBe(0);
    expect(progress.goalDemand).toBe(4);
    expect(townGrowthGoalMet(city, 1)).toBe(false);

    // Day 3: goods again, so the goal is met again.
    deliverToTownDemand(city, 1, 'goods', 4);
    advanceTownDemandDays(city, 1, 1);
    expect(progress.growthGoalMet).toBe(true);
    expect(progress.goalConsumed).toBe(4);
    expect(townGrowthGoalMet(city, 1)).toBe(true);

    const town = makeTownWorld('town');
    deliverToTownDemand(town, 1, 'bread', TOWN_DEMAND_RATES.town.food);
    advanceTownDemandDays(town, 1, 1);
    const townProgress = getTownDemandProgress(town, 1);
    expect(townGrowthGoalMet(town, 1)).toBe(true);
    expect(townProgress.goalConsumed).toBe(4);
    // Food full but not the goal cargo: the goods category does not count for a town.
    deliverToTownDemand(town, 1, 'goods', 4);
    advanceTownDemandDays(town, 1, 1);
    expect(townGrowthGoalMet(town, 1)).toBe(false);
    expect(townProgress.goalConsumed).toBe(0);
    expect(townProgress.growthGoalMet).toBe(false);
  });

  test('growth uses the met or unmet goal', () => {
    // City: all non-goal demand met (satisfaction > 2/3 gives a base factor above 1),
    // but no goods, so the unmet goal caps growth at neutral 8 points per building.
    const cityWithoutGoods = makeTownWorld('city');
    deliverDay(cityWithoutGoods, 'city', { skip: 'goods' });
    advanceTownDemandDays(cityWithoutGoods, 1, 1);
    const cityProgress = getTownDemandProgress(cityWithoutGoods, 1);
    expect(cityProgress.growthGoalMet).toBe(false);
    expect(cityProgress.lastSatisfaction).toBeCloseTo(15 / 19, 10);
    expect(TOWN_DEMAND_RULES.growthFactorMin + 0.75 * cityProgress.lastSatisfaction).toBeGreaterThan(1);
    expect(townGrowthFactor(cityWithoutGoods, 1)).toBe(TOWN_DEMAND_RULES.growthFactorNeutral);
    expect(townGrowthPointsPerBuilding(cityWithoutGoods, 1)).toBe(8);
    const slowDelivery = deliverToTownDemand(cityWithoutGoods, 1, 'goods', 4);
    expect(slowDelivery.growthThreshold).toBe(8);

    // City: goods on the last day -> goal met -> full-demand fast lane (6 points per building).
    const cityWithGoods = makeTownWorld('city');
    deliverDay(cityWithGoods, 'city');
    advanceTownDemandDays(cityWithGoods, 1, 1);
    expect(getTownDemandProgress(cityWithGoods, 1).growthGoalMet).toBe(true);
    expect(townGrowthFactor(cityWithGoods, 1)).toBe(TOWN_DEMAND_RULES.growthFactorMax);
    expect(townGrowthPointsPerBuilding(cityWithGoods, 1)).toBe(6);
    const fastDelivery = deliverToTownDemand(cityWithGoods, 1, 'goods', 4);
    expect(fastDelivery.growthThreshold).toBe(6);
    expect(fastDelivery.growth.buildingsAdded.length).toBeGreaterThanOrEqual(1);

    // City: goods met on day 1, missed on day 2 -> fast growth stops on day 2.
    const cityMissed = makeTownWorld('city');
    deliverDay(cityMissed, 'city');
    advanceTownDemandDays(cityMissed, 1, 1);
    expect(townGrowthGoalMet(cityMissed, 1)).toBe(true);
    deliverDay(cityMissed, 'city', { skip: 'goods' });
    advanceTownDemandDays(cityMissed, 1, 1);
    expect(townGrowthGoalMet(cityMissed, 1)).toBe(false);
    expect(townGrowthFactor(cityMissed, 1)).toBe(TOWN_DEMAND_RULES.growthFactorNeutral);
    expect(townGrowthPointsPerBuilding(cityMissed, 1)).toBe(8);

    // Town: food is the goal. Full supply with food gives the fast lane.
    const townWithFood = makeTownWorld('town');
    deliverDay(townWithFood, 'town');
    advanceTownDemandDays(townWithFood, 1, 1);
    expect(townGrowthGoalMet(townWithFood, 1)).toBe(true);
    expect(townGrowthFactor(townWithFood, 1)).toBe(TOWN_DEMAND_RULES.growthFactorMax);
    expect(townGrowthPointsPerBuilding(townWithFood, 1)).toBe(6);
    expect(deliverToTownDemand(townWithFood, 1, 'bread', 4).growthThreshold).toBe(6);

    // Town without food: no goal met, so growth is never faster than neutral.
    const townWithoutFood = makeTownWorld('town');
    deliverDay(townWithoutFood, 'town', { skip: 'food' });
    advanceTownDemandDays(townWithoutFood, 1, 1);
    expect(townGrowthGoalMet(townWithoutFood, 1)).toBe(false);
    expect(townGrowthFactor(townWithoutFood, 1)).toBeLessThanOrEqual(
      TOWN_DEMAND_RULES.growthFactorNeutral,
    );
    expect(townGrowthPointsPerBuilding(townWithoutFood, 1)).toBeGreaterThanOrEqual(8);

    // Village: no goal, so full demand keeps the existing fast growth unchanged.
    const village = makeTownWorld('village');
    expect(townGrowthGoal(village, 1)).toBeNull();
    deliverDay(village, 'village');
    advanceTownDemandDays(village, 1, 1);
    expect(getTownDemandProgress(village, 1).growthGoalMet).toBe(true);
    expect(townGrowthFactor(village, 1)).toBe(TOWN_DEMAND_RULES.growthFactorMax);
    expect(townGrowthPointsPerBuilding(village, 1)).toBe(6);
  });

  test('goal state saves, loads and validates, and old progress without goal fields is accepted', () => {
    const state = makeTownWorld('city');
    deliverDay(state, 'city');
    advanceTownDemandDays(state, 1, 1);
    const save = saveTownDemand(state);
    expect(JSON.parse(JSON.stringify(save))).toEqual(save);
    const restored = makeTownWorld('city');
    delete (restored as GameStateWithTownDemand).townDemand;
    const loaded = loadTownDemand(restored, JSON.parse(JSON.stringify(save)));
    expect(loaded).toEqual(state.townDemand);
    expect(townGrowthGoalMet(restored, 1)).toBe(true);
    expect(validateTownDemandState(loaded, restored.towns)).toEqual([]);

    // Old progress without goal fields is valid and counts as unmet after a settled day.
    const oldState = makeTownWorld('city');
    deliverDay(oldState, 'city');
    advanceTownDemandDays(oldState, 1, 1);
    const oldProgress = getTownDemandProgress(oldState, 1);
    delete oldProgress.growthGoalMet;
    delete oldProgress.goalConsumed;
    delete oldProgress.goalDemand;
    expect(validateTownDemandState(getTownDemand(oldState), oldState.towns)).toEqual([]);
    expect(townGrowthGoalMet(oldState, 1)).toBe(false);
    expect(townGrowthFactor(oldState, 1)).toBe(TOWN_DEMAND_RULES.growthFactorNeutral);

    // Bad goal fields are refused.
    const bad = makeTownWorld('city');
    deliverDay(bad, 'city');
    advanceTownDemandDays(bad, 1, 1);
    const badProgress = getTownDemandProgress(bad, 1);
    badProgress.growthGoalMet = 'yes' as never;
    badProgress.goalConsumed = -1;
    badProgress.goalDemand = 1.5;
    const errors = validateTownDemandState(
      (bad as GameStateWithTownDemand).townDemand,
      bad.towns,
    ).join(' ');
    expect(errors).toContain('growthGoalMet');
    expect(errors).toContain('goalConsumed');
    expect(errors).toContain('goalDemand');

    // A fresh progress object keeps the TWN-003 shape: goal fields start absent.
    const fresh = makeTownWorld('city');
    const freshProgress = getTownDemandProgress(fresh, 1);
    expect(freshProgress.growthGoalMet).toBeUndefined();
    expect(freshProgress.goalConsumed).toBeUndefined();
    expect(freshProgress.goalDemand).toBeUndefined();
  });
});
