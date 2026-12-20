import { describe, expect, test } from 'bun:test';
import { getTownType, TOWN_TYPES } from '../../src/data/towns';
import {
  TOWN_DEMAND_RATES,
  TOWN_DEMAND_RULES,
  advanceTownDemandDays,
  deliverToTownDemand,
  getTownDemandProgress,
  loadTownDemand,
  recordLiveTownDelivery,
  saveTownDemand,
  townDemandView,
  townGrowthFactor,
  townGrowthGoalFor,
  townGrowthGoalMet,
  townGrowthGoalProgress,
  townGrowthPointsPerBuilding,
  validateTownDemandState,
} from '../../src/sim/towns/demand';
import { TOWN_GROWTH_RULES } from '../../src/sim/towns/growth';
import type { GameState, TownBuilding, TownKind, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

const CENTER = { x: 7, y: 7 };

function makeBuilding(tile: { x: number; y: number }): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTown(id: number, kind: TownKind, tile = CENTER): TownState {
  return {
    id,
    name: `Test ${kind} ${id}`,
    kind,
    tile: { ...tile },
    buildings: [makeBuilding(tile)],
  };
}

function makeWorld(kind: TownKind): GameState {
  const size = 15;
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
    towns: [makeTown(1, kind)],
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
  } as unknown as GameState;
}

describe('TWN-013 town growth cargo goals', () => {
  test('each town kind has its goal: city goods, town food, village none', () => {
    expect(getTownType('village').growthGoal).toBeNull();
    expect(getTownType('town').growthGoal).toEqual({ category: 'food', amount: 4 });
    expect(getTownType('city').growthGoal).toEqual({ category: 'goods', amount: 4 });
    expect(TOWN_TYPES.map((type) => type.id)).toEqual(['village', 'town', 'city']);
    for (const type of TOWN_TYPES) {
      if (type.growthGoal === null) continue;
      expect(type.growthGoal.amount).toBeGreaterThan(0);
      expect(Number.isInteger(type.growthGoal.amount)).toBe(true);
      expect(type.growthGoal.amount).toBe(
        TOWN_DEMAND_RATES[type.id][type.growthGoal.category],
      );
    }
    expect(getTownType('town').growthGoal?.category).toBe('food');
    expect(getTownType('city').growthGoal?.category).toBe('goods');

    // The helper returns a copy so callers cannot change the data table.
    const goal = townGrowthGoalFor('city');
    expect(goal).toEqual({ category: 'goods', amount: 4 });
    (goal as { amount: number }).amount = 99;
    expect(townGrowthGoalFor('city')).toEqual({ category: 'goods', amount: 4 });
    expect(townGrowthGoalFor('town')).toEqual({ category: 'food', amount: 4 });
    expect(townGrowthGoalFor('village')).toBeNull();
    expect(() => townGrowthGoalFor('metropolis')).toThrow('Unknown town kind');

    // A fresh town has no settled goal result yet, and old progress shapes are unchanged.
    const city = makeWorld('city');
    expect(townGrowthGoalMet(city, 1)).toBeNull();
    expect(townGrowthGoalProgress(city, 1)).toEqual({
      townId: 1,
      kind: 'city',
      category: 'goods',
      target: 4,
      deliveredToday: 0,
      lastDayDelivered: 0,
      lastDayGoalMet: null,
      goalDaysMet: 0,
    });
    expect('goalDeliveryBase' in getTownDemandProgress(city, 1)).toBe(false);
    expect('lastDayGoalMet' in getTownDemandProgress(city, 1)).toBe(false);
    expect(() => townGrowthGoalProgress(city, 999)).toThrow('Unknown town');
    expect(() => townGrowthGoalMet(city, 0)).toThrow('positive integer');

    const village = makeWorld('village');
    expect(townGrowthGoalMet(village, 1)).toBeNull();
    expect(townGrowthGoalProgress(village, 1)).toEqual({
      townId: 1,
      kind: 'village',
      category: null,
      target: null,
      deliveredToday: 0,
      lastDayDelivered: 0,
      lastDayGoalMet: null,
      goalDaysMet: 0,
    });
  });

  test('a city grows fast only on goods, a town on food and a village has no goal', () => {
    // City with full non-goal demand: high rating, but no goods means slow growth.
    const cityFood = makeWorld('city');
    deliverToTownDemand(cityFood, 1, 'bread', 8);
    deliverToTownDemand(cityFood, 1, 'fuel', 4);
    deliverToTownDemand(cityFood, 1, 'mail', 3);
    const cityFoodDay = advanceTownDemandDays(cityFood, 1, 1);
    expect(cityFoodDay.days[0].shortage).toEqual({ food: 0, goods: 4, fuel: 0, mail: 0 });
    expect(cityFoodDay.goalMet).toBe(false);
    expect(townGrowthGoalMet(cityFood, 1)).toBe(false);
    expect(townGrowthGoalProgress(cityFood, 1)).toMatchObject({
      category: 'goods',
      target: 4,
      deliveredToday: 0,
      lastDayDelivered: 0,
      lastDayGoalMet: false,
      goalDaysMet: 0,
    });
    expect(townDemandView(cityFood, 1).rating).toBeGreaterThanOrEqual(75);
    expect(townGrowthFactor(cityFood, 1)).toBe(TOWN_DEMAND_RULES.goalUnmetGrowthFactor);
    expect(townGrowthPointsPerBuilding(cityFood, 1)).toBe(16);
    expect(townDemandView(cityFood, 1).growthPointsPerBuilding).toBe(16);

    // City with only the goods goal met: low demand satisfaction, but fast growth.
    const cityGoods = makeWorld('city');
    deliverToTownDemand(cityGoods, 1, 'goods', 4);
    const cityGoodsDay = advanceTownDemandDays(cityGoods, 1, 1);
    expect(cityGoodsDay.days[0].consumed.goods).toBe(4);
    expect(cityGoodsDay.days[0].shortage).toEqual({ food: 8, goods: 0, fuel: 4, mail: 3 });
    expect(cityGoodsDay.goalMet).toBe(true);
    expect(townGrowthGoalMet(cityGoods, 1)).toBe(true);
    expect(townGrowthGoalProgress(cityGoods, 1)).toMatchObject({
      category: 'goods',
      deliveredToday: 0,
      lastDayDelivered: 4,
      lastDayGoalMet: true,
      goalDaysMet: 1,
    });
    expect(townDemandView(cityGoods, 1).rating).toBeLessThan(50);
    expect(townGrowthFactor(cityGoods, 1)).toBe(TOWN_DEMAND_RULES.goalMetGrowthFactor);
    expect(townGrowthPointsPerBuilding(cityGoods, 1)).toBe(6);
    expect(cityGoodsDay.growthFactor).toBe(1.25);

    // Town: food meets the goal; full goods, fuel and mail without food misses it.
    const townFood = makeWorld('town');
    deliverToTownDemand(townFood, 1, 'bread', 4);
    const townFoodDay = advanceTownDemandDays(townFood, 1, 1);
    expect(townFoodDay.goalMet).toBe(true);
    expect(townGrowthGoalMet(townFood, 1)).toBe(true);
    expect(townGrowthFactor(townFood, 1)).toBe(1.25);
    expect(townGrowthPointsPerBuilding(townFood, 1)).toBe(6);

    const townNoFood = makeWorld('town');
    deliverToTownDemand(townNoFood, 1, 'goods', 2);
    deliverToTownDemand(townNoFood, 1, 'fuel', 2);
    deliverToTownDemand(townNoFood, 1, 'mail', 2);
    const townNoFoodDay = advanceTownDemandDays(townNoFood, 1, 1);
    expect(townNoFoodDay.goalMet).toBe(false);
    expect(townGrowthGoalMet(townNoFood, 1)).toBe(false);
    expect(townGrowthGoalProgress(townNoFood, 1)).toMatchObject({
      category: 'food',
      lastDayGoalMet: false,
      goalDaysMet: 0,
    });
    expect(townDemandView(townNoFood, 1).rating).toBeGreaterThanOrEqual(55);
    expect(townGrowthFactor(townNoFood, 1)).toBe(0.5);
    expect(townGrowthPointsPerBuilding(townNoFood, 1)).toBe(16);
    expect(townDemandView(townNoFood, 1).growthFactor).toBe(0.5);

    // Village has no goal: growth still follows demand satisfaction only.
    const villageFull = makeWorld('village');
    deliverToTownDemand(villageFull, 1, 'bread', 2);
    deliverToTownDemand(villageFull, 1, 'goods', 1);
    deliverToTownDemand(villageFull, 1, 'fuel', 1);
    deliverToTownDemand(villageFull, 1, 'mail', 1);
    const villageFullDay = advanceTownDemandDays(villageFull, 1, 1);
    expect(villageFullDay.goalMet).toBeNull();
    expect(townGrowthGoalMet(villageFull, 1)).toBeNull();
    expect(townGrowthFactor(villageFull, 1)).toBe(TOWN_DEMAND_RULES.growthFactorMax);
    expect(townGrowthPointsPerBuilding(villageFull, 1)).toBe(6);
    const villageShort = makeWorld('village');
    const villageShortDay = advanceTownDemandDays(villageShort, 1, 1);
    expect(villageShortDay.goalMet).toBeNull();
    expect(townGrowthGoalMet(villageShort, 1)).toBeNull();
    expect(townGrowthFactor(villageShort, 1)).toBe(TOWN_DEMAND_RULES.growthFactorMin);
    expect(townGrowthPointsPerBuilding(villageShort, 1)).toBe(16);
    expect(townGrowthGoalProgress(villageFull, 1)).toMatchObject({
      category: null,
      target: null,
      deliveredToday: 0,
      lastDayGoalMet: null,
      goalDaysMet: 0,
    });
  });

  test('the goal resets each day and counts only goal cargo delivered within the day', () => {
    const state = makeWorld('city');
    expect(townGrowthGoalMet(state, 1)).toBeNull();

    // Day 0: 6 goods in two batches; the city eats 4 and keeps 2 in stock.
    deliverToTownDemand(state, 1, 'goods', 2);
    expect(townGrowthGoalProgress(state, 1).deliveredToday).toBe(2);
    deliverToTownDemand(state, 1, 'goods', 4);
    expect(townGrowthGoalProgress(state, 1).deliveredToday).toBe(6);
    const day1 = advanceTownDemandDays(state, 1, 1);
    expect(day1.goalMet).toBe(true);
    expect(townGrowthGoalMet(state, 1)).toBe(true);
    expect(getTownDemandProgress(state, 1).stock.goods).toBe(2);
    expect(townGrowthGoalProgress(state, 1)).toMatchObject({
      deliveredToday: 0,
      lastDayDelivered: 6,
      lastDayGoalMet: true,
      goalDaysMet: 1,
    });
    expect(townGrowthFactor(state, 1)).toBe(TOWN_DEMAND_RULES.goalMetGrowthFactor);

    // Day 1: the 2 goods in stock are eaten, but no goods are delivered today: goal missed.
    const day2 = advanceTownDemandDays(state, 1, 1);
    expect(day2.days[0].consumed.goods).toBe(2);
    expect(day2.days[0].shortage.goods).toBe(2);
    expect(day2.goalMet).toBe(false);
    expect(townGrowthGoalMet(state, 1)).toBe(false);
    expect(townGrowthGoalProgress(state, 1)).toMatchObject({
      deliveredToday: 0,
      lastDayDelivered: 0,
      lastDayGoalMet: false,
      goalDaysMet: 1,
    });
    expect(townGrowthFactor(state, 1)).toBe(TOWN_DEMAND_RULES.goalUnmetGrowthFactor);

    // Day 2: 2 goods are below the 4 good goal: missed, and the count resets again.
    deliverToTownDemand(state, 1, 'goods', 2);
    expect(townGrowthGoalProgress(state, 1).deliveredToday).toBe(2);
    const day3 = advanceTownDemandDays(state, 1, 1);
    expect(day3.goalMet).toBe(false);
    expect(townGrowthGoalProgress(state, 1)).toMatchObject({
      deliveredToday: 0,
      lastDayDelivered: 2,
      lastDayGoalMet: false,
      goalDaysMet: 1,
    });

    // Days 3 and 4: 2 goods each day do not add up across days; both days miss the goal.
    deliverToTownDemand(state, 1, 'goods', 2);
    expect(advanceTownDemandDays(state, 1, 1).goalMet).toBe(false);
    deliverToTownDemand(state, 1, 'goods', 2);
    expect(advanceTownDemandDays(state, 1, 1).goalMet).toBe(false);
    expect(townGrowthGoalProgress(state, 1)).toMatchObject({
      lastDayDelivered: 2,
      lastDayGoalMet: false,
      goalDaysMet: 1,
    });

    // Day 5: 4 goods meet the goal again and the met-day count rises to 2.
    deliverToTownDemand(state, 1, 'goods', 4);
    const day6 = advanceTownDemandDays(state, 1, 1);
    expect(day6.goalMet).toBe(true);
    expect(townGrowthGoalProgress(state, 1)).toMatchObject({
      deliveredToday: 0,
      lastDayDelivered: 4,
      lastDayGoalMet: true,
      goalDaysMet: 2,
    });

    // A multi-day advance settles each day with an empty goal count: both days missed.
    const multi = advanceTownDemandDays(state, 1, 2);
    expect(multi.days).toHaveLength(2);
    expect(multi.days[0].day).toBe(7);
    expect(multi.days[1].day).toBe(8);
    expect(multi.goalMet).toBe(false);
    expect(townGrowthGoalProgress(state, 1)).toMatchObject({
      deliveredToday: 0,
      lastDayDelivered: 0,
      lastDayGoalMet: false,
      goalDaysMet: 2,
    });
    expect(getTownDemandProgress(state, 1).goalDeliveryBase).toBe(
      getTownDemandProgress(state, 1).delivered.goods,
    );
  });

  test('growth uses the met or unmet goal for the next building threshold', () => {
    // Met city day: after the first settled day the next building costs 6 points.
    const met = makeWorld('city');
    expect(townGrowthFactor(met, 1)).toBe(1);
    expect(townGrowthPointsPerBuilding(met, 1)).toBe(TOWN_GROWTH_RULES.growthPointsPerBuilding);
    const firstDelivery = deliverToTownDemand(met, 1, 'goods', 6);
    // Neutral before the first settle: threshold 8, 12 points -> one building, 4 left.
    expect(firstDelivery.growthThreshold).toBe(8);
    expect(firstDelivery.growth.growthPointsEarned).toBe(12);
    expect(firstDelivery.growth.buildingsAdded).toHaveLength(1);
    expect(firstDelivery.growth.unspentGrowthPoints).toBe(4);
    const metDay = advanceTownDemandDays(met, 1, 1);
    expect(metDay.goalMet).toBe(true);
    expect(townGrowthGoalMet(met, 1)).toBe(true);
    expect(townGrowthFactor(met, 1)).toBe(1.25);
    expect(townGrowthPointsPerBuilding(met, 1)).toBe(6);
    const buildingsAfterMet = met.towns[0].buildings.length;
    expect(buildingsAfterMet).toBe(2);
    // 3 goods = 6 points reach the fast 6-point threshold and add a building.
    const fast = deliverToTownDemand(met, 1, 'goods', 3);
    expect(fast.growthThreshold).toBe(6);
    expect(fast.growth.growthPointsEarned).toBe(6);
    expect(fast.growth.buildingsAdded).toHaveLength(1);
    expect(fast.growth.unspentGrowthPoints).toBe(4);
    expect(met.towns[0].buildings).toHaveLength(buildingsAfterMet + 1);

    // Missed city day: no goods that day makes the next building cost 16 points.
    const missed = makeWorld('city');
    const missedDay = advanceTownDemandDays(missed, 1, 1);
    expect(missedDay.goalMet).toBe(false);
    expect(townGrowthGoalMet(missed, 1)).toBe(false);
    expect(townGrowthFactor(missed, 1)).toBe(0.5);
    expect(townGrowthPointsPerBuilding(missed, 1)).toBe(16);
    const buildingsMissed = missed.towns[0].buildings.length;
    const small = deliverToTownDemand(missed, 1, 'goods', 3);
    expect(small.growthThreshold).toBe(16);
    expect(small.growth.growthPointsEarned).toBe(6);
    expect(small.growth.buildingsAdded).toEqual([]);
    expect(small.growth.unspentGrowthPoints).toBe(6);
    expect(missed.towns[0].buildings).toHaveLength(buildingsMissed);
    // 5 more goods (10 points) reach 16 points and add one building.
    const enough = deliverToTownDemand(missed, 1, 'goods', 5);
    expect(enough.growthThreshold).toBe(16);
    expect(enough.growth.growthPointsEarned).toBe(10);
    expect(enough.growth.totalGrowthPoints).toBe(16);
    expect(enough.growth.buildingsAdded).toHaveLength(1);
    expect(enough.growth.unspentGrowthPoints).toBe(0);
    expect(missed.towns[0].buildings).toHaveLength(buildingsMissed + 1);

    // Town: food is the goal. A starved day costs 16; a day with 4 food costs 6.
    const town = makeWorld('town');
    const townStarved = advanceTownDemandDays(town, 1, 1);
    expect(townStarved.goalMet).toBe(false);
    expect(townGrowthPointsPerBuilding(town, 1)).toBe(16);
    deliverToTownDemand(town, 1, 'bread', 4);
    const townFed = advanceTownDemandDays(town, 1, 1);
    expect(townFed.goalMet).toBe(true);
    expect(townGrowthFactor(town, 1)).toBe(1.25);
    expect(townGrowthPointsPerBuilding(town, 1)).toBe(6);
    // 3 food (3 points) plus the 4 points left from the fed day reach the 6-point threshold.
    const townSmall = deliverToTownDemand(town, 1, 'bread', 3);
    expect(townSmall.growthThreshold).toBe(6);
    expect(townSmall.growth.growthPointsEarned).toBe(3);
    expect(townSmall.growth.buildingsAdded).toHaveLength(1);
    expect(townSmall.growth.unspentGrowthPoints).toBe(1);
  });

  test('goal fields survive save/load, validate bad data and keep old saves valid', () => {
    const state = makeWorld('city');
    const live = recordLiveTownDelivery(state, 1, 'goods', 4);
    expect(live.category).toBe('goods');
    expect(townGrowthGoalProgress(state, 1).deliveredToday).toBe(4);
    expect(townGrowthGoalMet(state, 1)).toBeNull();
    const day = advanceTownDemandDays(state, 1, 1);
    expect(day.goalMet).toBe(true);
    expect(townGrowthGoalMet(state, 1)).toBe(true);
    expect(validateTownDemandState(state.townDemand, state.towns)).toEqual([]);

    // Component save/load keeps the optional goal fields.
    const save = saveTownDemand(state);
    expect(JSON.parse(JSON.stringify(save))).toEqual(save);
    const savedProgress = save.demand.towns['1'];
    expect(savedProgress.goalDeliveryBase).toBe(4);
    expect(savedProgress.lastDayGoalDelivered).toBe(4);
    expect(savedProgress.lastDayGoalMet).toBe(true);
    expect(savedProgress.goalDaysMet).toBe(1);
    const restored = makeWorld('city');
    const loaded = loadTownDemand(restored, JSON.parse(JSON.stringify(save)));
    expect(loaded).toEqual(state.townDemand);
    expect(townGrowthGoalMet(restored, 1)).toBe(true);
    expect(townGrowthFactor(restored, 1)).toBe(1.25);
    // Continuing from the loaded state counts new deliveries in a fresh goal day.
    deliverToTownDemand(restored, 1, 'goods', 2);
    expect(townGrowthGoalProgress(restored, 1).deliveredToday).toBe(2);
    expect(advanceTownDemandDays(restored, 1, 1).goalMet).toBe(false);

    // Old saves without the optional goal fields stay valid and start a fresh goal day.
    const legacySave = JSON.parse(JSON.stringify(save));
    const legacyProgress = legacySave.demand.towns['1'] as Record<string, unknown>;
    delete legacyProgress.goalDeliveryBase;
    delete legacyProgress.lastDayGoalDelivered;
    delete legacyProgress.lastDayGoalMet;
    delete legacyProgress.goalDaysMet;
    expect(validateTownDemandState(legacySave.demand, state.towns)).toEqual([]);
    const legacy = makeWorld('city');
    loadTownDemand(legacy, legacySave);
    expect(townGrowthGoalMet(legacy, 1)).toBe(false);
    expect(townGrowthFactor(legacy, 1)).toBe(0.5);
    expect(townGrowthGoalProgress(legacy, 1)).toMatchObject({
      deliveredToday: 0,
      lastDayDelivered: 0,
      lastDayGoalMet: false,
      goalDaysMet: 0,
    });
    // Deliveries after the old save loads count toward the restarted day.
    deliverToTownDemand(legacy, 1, 'goods', 2);
    expect(townGrowthGoalProgress(legacy, 1).deliveredToday).toBe(2);
    const legacyDay = advanceTownDemandDays(legacy, 1, 1);
    expect(legacyDay.goalMet).toBe(false);
    expect(townGrowthGoalProgress(legacy, 1)).toMatchObject({
      lastDayDelivered: 2,
      lastDayGoalMet: false,
      goalDaysMet: 0,
    });
    deliverToTownDemand(legacy, 1, 'goods', 4);
    expect(townGrowthGoalProgress(legacy, 1).deliveredToday).toBe(4);
    const legacyNext = advanceTownDemandDays(legacy, 1, 1);
    expect(legacyNext.goalMet).toBe(true);
    expect(townGrowthGoalProgress(legacy, 1)).toMatchObject({
      lastDayDelivered: 4,
      lastDayGoalMet: true,
      goalDaysMet: 1,
    });

    // Bad optional goal fields are rejected with clear messages.
    const base = save.demand.towns['1'] as unknown as Record<string, unknown>;
    const badCases: Array<[Record<string, unknown>, string]> = [
      [{ ...base, lastDayGoalMet: 'yes' }, 'lastDayGoalMet'],
      [{ ...base, goalDaysMet: -1 }, 'goalDaysMet'],
      [{ ...base, goalDeliveryBase: 1.5 }, 'goalDeliveryBase'],
      [{ ...base, lastDayGoalDelivered: -2 }, 'lastDayGoalDelivered'],
    ];
    for (const [bad, field] of badCases) {
      const errors = validateTownDemandState({ version: 1, towns: { '1': bad } });
      expect(errors.join(' ')).toContain(field);
    }
    // null lastDayGoalMet is valid, as is an older save without any goal fields.
    expect(
      validateTownDemandState({ version: 1, towns: { '1': { ...base, lastDayGoalMet: null } } }),
    ).toEqual([]);
  });
});
