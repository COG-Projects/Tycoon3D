import { describe, expect, test } from 'bun:test';
import {
  TOWN_GROWTH_GOALS,
  townGrowthGoalFor,
} from '../../src/data/towns';
import { createUnlockState } from '../../src/sim/unlocks/registry';
import {
  advanceTownDemandDays,
  deliverToTownDemand,
  getTownDemandProgress,
  loadTownDemand,
  saveTownDemand,
  townGrowthGoalDelivered,
  townGrowthGoalFactor,
  townGrowthGoalForTown,
  townGrowthGoalMet,
  townGrowthPointsPerBuilding,
  validateTownDemandState,
} from '../../src/sim/towns/demand';
import type { GameState, TownBuilding, TownKind, TownState } from '../../src/sim/types';

function makeBuilding(tile: { x: number; y: number }): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTown(id: number, kind: TownKind, tile: { x: number; y: number }): TownState {
  return {
    id,
    name: `Test ${kind} ${id}`,
    kind,
    tile: { ...tile },
    buildings: [makeBuilding(tile)],
  };
}

function makeTownWorld(kind: TownKind, center = { x: 10, y: 10 }, size = 21): GameState {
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
    towns: [makeTown(1, kind, center)],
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

function cloneState<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('TWN-013 town growth cargo goals', () => {
  test('each town kind has one growth goal: city goods, town food, village none', () => {
    expect(TOWN_GROWTH_GOALS.village).toBeNull();
    expect(TOWN_GROWTH_GOALS.town).toEqual({ category: 'food', amount: 1 });
    expect(TOWN_GROWTH_GOALS.city).toEqual({ category: 'goods', amount: 1 });
    expect(townGrowthGoalFor('village')).toBeNull();
    expect(townGrowthGoalFor('town')).toEqual({ category: 'food', amount: 1 });
    expect(townGrowthGoalFor('city')).toEqual({ category: 'goods', amount: 1 });
    expect(() => townGrowthGoalFor('metropolis')).toThrow('Unknown town kind');

    const village = makeTownWorld('village');
    expect(townGrowthGoalForTown(village, 1)).toBeNull();
    expect(townGrowthGoalDelivered(village, 1)).toBe(0);
    expect(townGrowthGoalMet(village, 1)).toBe(true);
    expect(townGrowthGoalFactor(village, 1)).toBe(1);
  });

  test('only the goal category meets the daily goal', () => {
    const city = makeTownWorld('city');
    expect(townGrowthGoalMet(city, 1)).toBe(false);
    expect(townGrowthGoalFactor(city, 1)).toBe(1);
    expect(townGrowthPointsPerBuilding(city, 1)).toBe(8);

    // Food is not the city goal: the goal stays unmet and growth stays neutral.
    const food = deliverToTownDemand(city, 1, 'bread', 1);
    expect(food.growthThreshold).toBe(8);
    expect(townGrowthGoalDelivered(city, 1)).toBe(0);
    expect(townGrowthGoalMet(city, 1)).toBe(false);
    expect(townGrowthGoalFactor(city, 1)).toBe(1);

    // Goods meet the city goal and speed growth.
    const goods = deliverToTownDemand(city, 1, 'goods', 1);
    expect(goods.growthThreshold).toBe(6);
    expect(townGrowthGoalDelivered(city, 1)).toBe(1);
    expect(townGrowthGoalMet(city, 1)).toBe(true);
    expect(townGrowthGoalFactor(city, 1)).toBe(1.25);
    expect(getTownDemandProgress(city, 1).goalDelivered).toBe(1);

    const town = makeTownWorld('town');
    expect(townGrowthGoalMet(town, 1)).toBe(false);
    const townGoods = deliverToTownDemand(town, 1, 'goods', 1);
    expect(townGoods.growthThreshold).toBe(8);
    expect(townGrowthGoalDelivered(town, 1)).toBe(0);
    expect(townGrowthGoalMet(town, 1)).toBe(false);

    const townFood = deliverToTownDemand(town, 1, 'bread', 1);
    expect(townFood.growthThreshold).toBe(6);
    expect(townGrowthGoalMet(town, 1)).toBe(true);
    // Milk is also a food cargo and counts toward the same town goal.
    deliverToTownDemand(town, 1, 'milk', 1);
    expect(townGrowthGoalDelivered(town, 1)).toBe(2);
    expect(townGrowthGoalMet(town, 1)).toBe(true);

    const village = makeTownWorld('village');
    const villageBread = deliverToTownDemand(village, 1, 'bread', 1);
    expect(villageBread.growthThreshold).toBe(8);
    expect(townGrowthGoalFactor(village, 1)).toBe(1);
    expect(getTownDemandProgress(village, 1).goalDelivered).toBeUndefined();
  });

  test('met and unmet goals change growth outcomes', () => {
    // City: 6 growth points from goods meets the goal and adds a building.
    const goodsCity = makeTownWorld('city');
    const goods = deliverToTownDemand(goodsCity, 1, 'goods', 3);
    expect(goods.growthThreshold).toBe(6);
    expect(goods.growth.growthPointsEarned).toBe(6);
    expect(goods.growth.buildingsAdded).toHaveLength(1);

    // City: the same 6 growth points from non-goal food does not add a building.
    const foodCity = makeTownWorld('city');
    const cityFood = deliverToTownDemand(foodCity, 1, 'bread', 6);
    expect(cityFood.growthThreshold).toBe(8);
    expect(cityFood.growth.growthPointsEarned).toBe(6);
    expect(cityFood.growth.buildingsAdded).toEqual([]);

    // Town: 6 growth points from goal food adds a building.
    const foodTown = makeTownWorld('town');
    const townFood = deliverToTownDemand(foodTown, 1, 'bread', 6);
    expect(townFood.growthThreshold).toBe(6);
    expect(townFood.growth.growthPointsEarned).toBe(6);
    expect(townFood.growth.buildingsAdded).toHaveLength(1);

    // Town: the same 6 growth points from non-goal goods does not add a building.
    const goodsTown = makeTownWorld('town');
    const townGoods = deliverToTownDemand(goodsTown, 1, 'goods', 3);
    expect(townGoods.growthThreshold).toBe(8);
    expect(townGoods.growth.growthPointsEarned).toBe(6);
    expect(townGoods.growth.buildingsAdded).toEqual([]);

    // Village has no goal: neutral threshold of 8 applies to every cargo.
    const village = makeTownWorld('village');
    const partial = deliverToTownDemand(village, 1, 'goods', 3);
    expect(partial.growthThreshold).toBe(8);
    expect(partial.growth.buildingsAdded).toEqual([]);
    const villageGrowth = deliverToTownDemand(village, 1, 'goods', 1);
    expect(villageGrowth.growthThreshold).toBe(8);
    expect(villageGrowth.growth.buildingsAdded).toHaveLength(1);
  });

  test('the daily goal resets when each day settles and old goals do not carry over', () => {
    const city = makeTownWorld('city');
    deliverToTownDemand(city, 1, 'goods', 1);
    expect(getTownDemandProgress(city, 1).goalDelivered).toBe(1);
    expect(townGrowthGoalMet(city, 1)).toBe(true);

    advanceTownDemandDays(city, 1, 1);
    const progress = getTownDemandProgress(city, 1);
    expect(progress.goalDelivered).toBe(0);
    expect(progress.lastDayGoalMet).toBe(true);
    expect(townGrowthGoalDelivered(city, 1)).toBe(0);
    expect(townGrowthGoalMet(city, 1)).toBe(false);

    // A second day with no deliveries resets to unmet.
    advanceTownDemandDays(city, 1, 1);
    expect(progress.goalDelivered).toBe(0);
    expect(progress.lastDayGoalMet).toBe(false);
    expect(townGrowthGoalMet(city, 1)).toBe(false);

    // New deliveries on the next day count from zero again.
    deliverToTownDemand(city, 1, 'goods', 1);
    expect(progress.goalDelivered).toBe(1);
    expect(townGrowthGoalMet(city, 1)).toBe(true);

    // A town's food goal also resets each day.
    const town = makeTownWorld('town');
    deliverToTownDemand(town, 1, 'milk', 1);
    expect(townGrowthGoalMet(town, 1)).toBe(true);
    advanceTownDemandDays(town, 1, 1);
    const townProgress = getTownDemandProgress(town, 1);
    expect(townProgress.goalDelivered).toBe(0);
    expect(townProgress.lastDayGoalMet).toBe(true);
    expect(townGrowthGoalMet(town, 1)).toBe(false);

    // A village never gets goal fields.
    const village = makeTownWorld('village');
    advanceTownDemandDays(village, 1, 1);
    const villageProgress = getTownDemandProgress(village, 1);
    expect(villageProgress.goalDelivered).toBeUndefined();
    expect(villageProgress.lastDayGoalMet).toBeUndefined();
  });

  test('goal progress is save-safe and validates bad values', () => {
    const state = makeTownWorld('city');
    deliverToTownDemand(state, 1, 'goods', 1);
    advanceTownDemandDays(state, 1, 1);
    expect(validateTownDemandState(state.townDemand, state.towns)).toEqual([]);

    const base = cloneState(getTownDemandProgress(state, 1));
    const badChecks: Array<[string, Record<string, unknown>, string]> = [
      ['negative goal', { ...base, goalDelivered: -1 }, 'goalDelivered'],
      ['fractional goal', { ...base, goalDelivered: 1.5 }, 'goalDelivered'],
      ['bad goal flag', { ...base, lastDayGoalMet: 'yes' }, 'lastDayGoalMet'],
    ];
    for (const [, bad, message] of badChecks) {
      expect(
        validateTownDemandState({ version: 1, towns: { '1': bad } }).join(' '),
      ).toContain(message);
    }

    // Old progress without the goal fields stays valid.
    const legacy = { ...base };
    delete legacy.goalDelivered;
    delete legacy.lastDayGoalMet;
    expect(validateTownDemandState({ version: 1, towns: { '1': legacy } }, state.towns)).toEqual([]);

    const save = saveTownDemand(state);
    const restored = makeTownWorld('city');
    const loaded = loadTownDemand(restored, JSON.parse(JSON.stringify(save)));
    expect(loaded).toEqual(state.townDemand);
  });
});
