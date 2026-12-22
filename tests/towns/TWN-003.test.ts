import { describe, expect, test } from 'bun:test';
import {
  loadGame,
  saveGame,
  validateGameState,
} from '../../src/save';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { createNewGameState } from '../../src/sim/core/state';
import { calculatePayment, type PaymentInput, type PaymentVehicle } from '../../src/sim/cargo/payments';
import { TICKS_PER_DAY } from '../../src/sim/cargo/recipes';
import { TOWN_GROWTH_RULES } from '../../src/sim/towns/growth';
import {
  TOWN_DEMAND_CATEGORIES,
  TOWN_DEMAND_RATES,
  TOWN_DEMAND_RULES,
  advanceAllTownDemand,
  advanceTownDemand,
  advanceTownDemandDays,
  calculateTownDeliveryPayment,
  createTownDemandProgress,
  createTownDemandState,
  deliverToTownDemand,
  getTownDemand,
  getTownDemandProgress,
  loadTownDemand,
  saveTownDemand,
  townDemandFor,
  townDemandPayment,
  townDemandRatesFor,
  townDemandRating,
  townDemandSatisfaction,
  townDemandTotals,
  townDemandView,
  townGrowthFactor,
  townGrowthPointsPerBuilding,
  townPaymentFactor,
  validateTownDemandState,
  type GameStateWithTownDemand,
  type TownDemandCounts,
} from '../../src/sim/towns/demand';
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

function makeTownWorld(options: { kind?: TownKind; towns?: TownState[] } = {}): GameState {
  const size = 15;
  const towns = options.towns ?? [makeTown(1, options.kind ?? 'village')];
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
    towns,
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

function zeroCounts(): TownDemandCounts {
  return { food: 0, goods: 0, fuel: 0, mail: 0 };
}

function installMemoryStorage(): { restore: () => void } {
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
    restore: () => {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
}

function truckVehicleFor(cargoId: string): PaymentVehicle {
  const truck =
    STAGE1_VEHICLE_TYPES.find((type) => type.id === 'small_truck') ?? STAGE1_VEHICLE_TYPES[0];
  if (!truck) throw new Error('No truck type found.');
  return { transport: 'truck', unitTypes: [truck] };
}

function paymentInput(cargoId: string): PaymentInput {
  return {
    cargoId,
    amount: 4,
    distanceTiles: 10,
    tripTicks: 10,
    vehicle: truckVehicleFor(cargoId),
  };
}

describe('TWN-003 town demand', () => {
  test('each town kind demands food, goods, fuel and mail with daily rates', () => {
    // Every kind has positive whole daily rates for all four categories.
    for (const kind of ['village', 'town', 'city'] as const) {
      const rates = TOWN_DEMAND_RATES[kind];
      expect(Object.keys(rates).sort()).toEqual([...TOWN_DEMAND_CATEGORIES].sort());
      for (const category of TOWN_DEMAND_CATEGORIES) {
        expect(Number.isInteger(rates[category])).toBe(true);
        expect(rates[category]).toBeGreaterThan(0);
      }
      const returned = townDemandRatesFor(kind);
      expect(returned).toEqual(rates);
      returned.food = 999;
      expect(TOWN_DEMAND_RATES[kind].food).toBe(rates.food);
    }
    expect(TOWN_DEMAND_RATES.city.food).toBeGreaterThan(TOWN_DEMAND_RATES.town.food);
    expect(TOWN_DEMAND_RATES.town.food).toBeGreaterThan(TOWN_DEMAND_RATES.village.food);
    expect(TOWN_DEMAND_RATES.city.goods).toBeGreaterThan(TOWN_DEMAND_RATES.village.goods);
    expect(() => townDemandRatesFor('metropolis')).toThrow('Unknown town kind');

    const state = makeTownWorld();
    expect(getTownDemand(state)).toEqual(createTownDemandState());
    expect(townDemandFor(state, 1)).toEqual(TOWN_DEMAND_RATES.village);
    expect(() => townDemandFor(state, 999)).toThrow('Unknown town');

    const progress = createTownDemandProgress(1);
    expect(progress).toEqual({
      townId: 1,
      ticksIntoDay: 0,
      stock: zeroCounts(),
      delivered: zeroCounts(),
      consumed: zeroCounts(),
      shortage: zeroCounts(),
      deliveredByCargo: {},
      settledDays: 0,
      fullDays: 0,
      partialDays: 0,
      shortageDays: 0,
      lastDayDemand: 0,
      lastDayShortage: 0,
      lastSatisfaction: 1,
    });
    expect(() => createTownDemandProgress(0)).toThrow('positive integer');

    // Before any day settles the town is neutral: no stock, rating 100, neutral factors.
    const view = townDemandView(state, 1);
    expect(view).toEqual({
      townId: 1,
      kind: 'village',
      dailyRates: TOWN_DEMAND_RATES.village,
      stock: zeroCounts(),
      delivered: zeroCounts(),
      consumed: zeroCounts(),
      shortage: zeroCounts(),
      deliveredByCargo: {},
      ticksIntoDay: 0,
      settledDays: 0,
      fullDays: 0,
      partialDays: 0,
      shortageDays: 0,
      lastDayDemand: 0,
      lastDayShortage: 0,
      lastSatisfaction: 1,
      satisfaction: 1,
      rating: 100,
      growthFactor: 1,
      growthPointsPerBuilding: TOWN_GROWTH_RULES.growthPointsPerBuilding,
      paymentFactor: 1,
    });

    // Every kind settles its own daily rates.
    for (const kind of ['village', 'town', 'city'] as const) {
      const kindState = makeTownWorld({ kind });
      advanceTownDemandDays(kindState, 1, 1);
      const totals = townDemandTotals(kindState, 1);
      expect(totals.dailyRates).toEqual(TOWN_DEMAND_RATES[kind]);
      expect(totals.totalConsumed).toBe(0);
      expect(totals.totalShortage).toBe(
        TOWN_DEMAND_CATEGORIES.reduce((sum, category) => sum + TOWN_DEMAND_RATES[kind][category], 0),
      );
      expect(totals.shortage).toEqual(TOWN_DEMAND_RATES[kind]);
      expect(totals.settledDays).toBe(1);
      expect(totals.shortageDays).toBe(1);
      expect(totals.fullDays).toBe(0);
      expect(totals.partialDays).toBe(0);
    }

    // Tick boundaries: partial ticks do not settle; TICKS_PER_DAY ticks settle one day.
    expect(advanceTownDemand(state, 1, 0).days).toEqual([]);
    expect(getTownDemandProgress(state, 1).ticksIntoDay).toBe(0);
    expect(advanceTownDemand(state, 1, 1).days).toEqual([]);
    expect(getTownDemandProgress(state, 1).ticksIntoDay).toBe(1);
    expect(advanceTownDemand(state, 1, TICKS_PER_DAY - 2).days).toEqual([]);
    expect(getTownDemandProgress(state, 1).ticksIntoDay).toBe(TICKS_PER_DAY - 1);
    expect(advanceTownDemand(state, 1, 1).days).toHaveLength(1);
    expect(getTownDemandProgress(state, 1).ticksIntoDay).toBe(0);
    expect(() => advanceTownDemand(state, 1, -1)).toThrow('whole number');
    expect(() => advanceTownDemand(state, 1, 1.5)).toThrow('whole number');
    expect(() => advanceTownDemand(state, 999, 1)).toThrow('Unknown town');
    expect(() => advanceTownDemandDays(state, 1, -1)).toThrow('whole number');
    expect(() => advanceTownDemandDays(state, 1, 0.5)).toThrow('whole number');

    // All-town advance processes each town.
    const multi = makeTownWorld({
      towns: [makeTown(1, 'village', { x: 7, y: 7 }), makeTown(2, 'village', { x: 2, y: 2 })],
    });
    const results = advanceAllTownDemand(multi, TICKS_PER_DAY);
    expect(results).toHaveLength(2);
    expect(results.map((result) => result.townId)).toEqual([1, 2]);
    expect(results.every((result) => result.settledDays === 1)).toBe(true);
    expect(() => advanceAllTownDemand(multi, -1)).toThrow('whole number');
  });

  test('deliveries fill stock for every town-demand cargo and reject bad input', () => {
    const state = makeTownWorld();
    const bread = deliverToTownDemand(state, 1, 'bread', 3);
    expect(bread.townId).toBe(1);
    expect(bread.cargoId).toBe('bread');
    expect(bread.category).toBe('food');
    expect(bread.amount).toBe(3);
    expect(bread.stock).toBe(3);
    expect(bread.delivered).toBe(3);
    expect(bread.stockByCategory).toEqual({ food: 3, goods: 0, fuel: 0, mail: 0 });
    expect(bread.growthThreshold).toBe(8);
    expect(bread.growth.growthPointsEarned).toBe(3);
    expect(bread.growth.buildingsAdded).toEqual([]);
    expect(getTownDemandProgress(state, 1).stock).toEqual({ food: 3, goods: 0, fuel: 0, mail: 0 });
    expect(getTownDemandProgress(state, 1).deliveredByCargo).toEqual({ bread: 3 });

    const goods = deliverToTownDemand(state, 1, 'goods', 2);
    expect(goods.category).toBe('goods');
    expect(goods.stock).toBe(2);
    expect(goods.growth.growthPointsEarned).toBe(4);
    expect(goods.growth.totalGrowthPoints).toBe(7);
    expect(getTownDemandProgress(state, 1).deliveredByCargo).toEqual({ bread: 3, goods: 2 });

    // All six town-demand cargos map to the right category and stock.
    const cargoChecks: Array<{
      cargoId: string;
      category: 'food' | 'goods' | 'fuel' | 'mail';
      amount: number;
    }> = [
      { cargoId: 'bread', category: 'food', amount: 2 },
      { cargoId: 'milk', category: 'food', amount: 3 },
      { cargoId: 'goods', category: 'goods', amount: 4 },
      { cargoId: 'fuel', category: 'fuel', amount: 5 },
      { cargoId: 'mail', category: 'mail', amount: 2 },
      { cargoId: 'parcels', category: 'mail', amount: 3 },
    ];
    for (const check of cargoChecks) {
      const fresh = makeTownWorld();
      const result = deliverToTownDemand(fresh, 1, check.cargoId, check.amount);
      expect(result.category).toBe(check.category);
      expect(result.stock).toBe(check.amount);
      expect(result.delivered).toBe(check.amount);
      expect(result.stockByCategory[check.category]).toBe(check.amount);
      const progress = getTownDemandProgress(fresh, 1);
      expect(progress.stock[check.category]).toBe(check.amount);
      expect(progress.delivered[check.category]).toBe(check.amount);
      expect(progress.deliveredByCargo).toEqual({ [check.cargoId]: check.amount });
      expect(result.growth.growthPointsEarned).toBeGreaterThan(0);
    }

    // Zero is accepted and changes nothing; bad cargo or amounts are refused.
    const before = JSON.stringify(getTownDemand(state));
    const zero = deliverToTownDemand(state, 1, 'bread', 0);
    expect(zero.stock).toBe(3);
    expect(zero.delivered).toBe(3);
    expect(zero.growth.buildingsAdded).toEqual([]);
    expect(JSON.stringify(getTownDemand(state))).toBe(before);
    expect(() => deliverToTownDemand(state, 1, 'grain', 1)).toThrow('not accepted by towns');
    expect(() => deliverToTownDemand(state, 1, 'not_a_cargo', 1)).toThrow('Unknown cargo');
    expect(() => deliverToTownDemand(state, 1, 'bread', -1)).toThrow('whole number');
    expect(() => deliverToTownDemand(state, 1, 'bread', 1.5)).toThrow('whole number');
    expect(() => deliverToTownDemand(state, 999, 'bread', 1)).toThrow('Unknown town');
    expect(() => deliverToTownDemand(state, 0, 'bread', 1)).toThrow('positive integer');
    expect(JSON.stringify(getTownDemand(state))).toBe(before);
  });

  test('consumes daily stock and records shortage when demand is not met', () => {
    const state = makeTownWorld();
    // Village daily rates: food 2, goods 1, fuel 1, mail 1.
    deliverToTownDemand(state, 1, 'bread', 6);
    deliverToTownDemand(state, 1, 'fuel', 2);
    deliverToTownDemand(state, 1, 'mail', 1);
    expect(getTownDemandProgress(state, 1).stock).toEqual({ food: 6, goods: 0, fuel: 2, mail: 1 });

    // 19 ticks do not settle a day yet.
    const partialTicks = advanceTownDemand(state, 1, TICKS_PER_DAY - 1);
    expect(partialTicks.days).toEqual([]);
    expect(getTownDemandProgress(state, 1).ticksIntoDay).toBe(TICKS_PER_DAY - 1);
    expect(getTownDemandProgress(state, 1).stock).toEqual({ food: 6, goods: 0, fuel: 2, mail: 1 });

    // The next tick settles day 1. Food and goods are short? Food 2 is eaten, goods are short.
    const day1 = advanceTownDemand(state, 1, 1);
    expect(day1.days).toEqual([
      {
        day: 1,
        demand: { food: 2, goods: 1, fuel: 1, mail: 1 },
        consumed: { food: 2, goods: 0, fuel: 1, mail: 1 },
        shortage: { food: 0, goods: 1, fuel: 0, mail: 0 },
        satisfaction: 0.8,
      },
    ]);
    const progress = getTownDemandProgress(state, 1);
    expect(progress.ticksIntoDay).toBe(0);
    expect(progress.stock).toEqual({ food: 4, goods: 0, fuel: 1, mail: 0 });
    expect(progress.consumed).toEqual({ food: 2, goods: 0, fuel: 1, mail: 1 });
    expect(progress.shortage).toEqual({ food: 0, goods: 1, fuel: 0, mail: 0 });
    expect(progress.settledDays).toBe(1);
    expect(progress.fullDays).toBe(0);
    expect(progress.partialDays).toBe(1);
    expect(progress.shortageDays).toBe(0);
    expect(progress.lastDayDemand).toBe(5);
    expect(progress.lastDayShortage).toBe(1);
    expect(progress.lastSatisfaction).toBeCloseTo(0.8, 10);
    expect(day1.rating).toBe(80);
    expect(day1.growthFactor).toBeCloseTo(1.1, 10);
    expect(day1.paymentFactor).toBeCloseTo(1.12, 10);

    // Day 2: food and fuel are eaten; goods and mail are short.
    const day2 = advanceTownDemandDays(state, 1, 1);
    expect(day2.days).toEqual([
      {
        day: 2,
        demand: { food: 2, goods: 1, fuel: 1, mail: 1 },
        consumed: { food: 2, goods: 0, fuel: 1, mail: 0 },
        shortage: { food: 0, goods: 1, fuel: 0, mail: 1 },
        satisfaction: 0.6,
      },
    ]);
    expect(progress.stock).toEqual({ food: 2, goods: 0, fuel: 0, mail: 0 });
    expect(progress.consumed).toEqual({ food: 4, goods: 0, fuel: 2, mail: 1 });
    expect(progress.shortage).toEqual({ food: 0, goods: 2, fuel: 0, mail: 1 });
    expect(progress.settledDays).toBe(2);
    expect(progress.partialDays).toBe(2);
    expect(progress.lastDayDemand).toBe(5);
    expect(progress.lastDayShortage).toBe(2);
    expect(progress.lastSatisfaction).toBeCloseTo(0.6, 10);
    // Cumulative satisfaction 7 / 10 = 0.7. Rating = 100 * (0.6 * 0.7 + 0.4 * 0.6) = 66.
    expect(townDemandSatisfaction(state, 1)).toBeCloseTo(0.7, 10);
    expect(townDemandRating(state, 1)).toBe(66);
    expect(day2.rating).toBe(66);
    expect(day2.growthFactor).toBeCloseTo(0.95, 10);
    expect(day2.paymentFactor).toBeCloseTo(1.064, 10);

    const totals = townDemandTotals(state, 1);
    expect(totals).toEqual({
      townId: 1,
      dailyRates: { food: 2, goods: 1, fuel: 1, mail: 1 },
      stock: { food: 2, goods: 0, fuel: 0, mail: 0 },
      delivered: { food: 6, goods: 0, fuel: 2, mail: 1 },
      consumed: { food: 4, goods: 0, fuel: 2, mail: 1 },
      shortage: { food: 0, goods: 2, fuel: 0, mail: 1 },
      totalDelivered: 9,
      totalConsumed: 7,
      totalShortage: 3,
      settledDays: 2,
      fullDays: 0,
      partialDays: 2,
      shortageDays: 0,
    });

    // Today's stock covers today's demand; the next day consumes the rest and is short.
    const day3 = advanceTownDemandDays(state, 1, 1);
    expect(day3.days[0].consumed).toEqual({ food: 2, goods: 0, fuel: 0, mail: 0 });
    expect(day3.days[0].shortage).toEqual({ food: 0, goods: 1, fuel: 1, mail: 1 });
    expect(day3.days[0].satisfaction).toBeCloseTo(0.4, 10);
    expect(progress.stock).toEqual({ food: 0, goods: 0, fuel: 0, mail: 0 });
    expect(progress.consumed).toEqual({ food: 6, goods: 0, fuel: 2, mail: 1 });
    expect(progress.shortage).toEqual({ food: 0, goods: 3, fuel: 1, mail: 2 });
    expect(progress.partialDays).toBe(3);

    // A town with no stock for a whole day reports a total shortage day.
    const empty = makeTownWorld();
    const emptyDay = advanceTownDemandDays(empty, 1, 1);
    expect(emptyDay.days[0].consumed).toEqual(zeroCounts());
    expect(emptyDay.days[0].shortage).toEqual({ food: 2, goods: 1, fuel: 1, mail: 1 });
    expect(emptyDay.days[0].satisfaction).toBe(0);
    expect(getTownDemandProgress(empty, 1).shortageDays).toBe(1);
    expect(emptyDay.rating).toBe(0);
  });

  test('demand affects growth, rating and payments', () => {
    // Full supply on day 1: all four categories met.
    const fullState = makeTownWorld();
    const fullDeliveries: Array<[string, number]> = [
      ['bread', 2],
      ['goods', 1],
      ['fuel', 1],
      ['mail', 1],
    ];
    for (const [cargoId, amount] of fullDeliveries) {
      const delivery = deliverToTownDemand(fullState, 1, cargoId, amount);
      expect(delivery.growthThreshold).toBe(8);
    }
    expect(getTownDemandProgress(fullState, 1).stock).toEqual({
      food: 2,
      goods: 1,
      fuel: 1,
      mail: 1,
    });
    expect(fullState.towns[0].buildings).toHaveLength(1);
    const fullDay = advanceTownDemandDays(fullState, 1, 1);
    expect(fullDay.days[0].satisfaction).toBe(1);
    expect(getTownDemandProgress(fullState, 1).fullDays).toBe(1);
    expect(townDemandRating(fullState, 1)).toBe(100);
    expect(townGrowthFactor(fullState, 1)).toBe(TOWN_DEMAND_RULES.growthFactorMax);
    expect(townGrowthPointsPerBuilding(fullState, 1)).toBe(6);
    expect(townPaymentFactor(fullState, 1)).toBe(TOWN_DEMAND_RULES.paymentFactorMax);

    // No supply on day 1: total shortage.
    const shortState = makeTownWorld();
    const shortDay = advanceTownDemandDays(shortState, 1, 1);
    expect(shortDay.days[0].satisfaction).toBe(0);
    expect(getTownDemandProgress(shortState, 1).shortageDays).toBe(1);
    expect(townDemandRating(shortState, 1)).toBe(0);
    expect(townGrowthFactor(shortState, 1)).toBe(TOWN_DEMAND_RULES.growthFactorMin);
    expect(townGrowthPointsPerBuilding(shortState, 1)).toBe(16);
    expect(townPaymentFactor(shortState, 1)).toBe(TOWN_DEMAND_RULES.paymentFactorMin);

    // Growth: the well-supplied town needs fewer goods to add a building.
    // fullState has 6 saved growth points; 1 good adds 2 points and crosses the 6 point cost.
    const fullGrowth = deliverToTownDemand(fullState, 1, 'goods', 1);
    expect(fullGrowth.growthThreshold).toBe(6);
    expect(fullGrowth.growth.buildingsAdded).toHaveLength(1);
    expect(fullGrowth.growth.totalGrowthPoints).toBe(8);
    expect(fullGrowth.growth.unspentGrowthPoints).toBe(2);
    expect(fullState.towns[0].buildings).toHaveLength(2);

    // shortState needs 16 points: 4 goods add 8 points (no building), 4 more add the building.
    const shortFirst = deliverToTownDemand(shortState, 1, 'goods', 4);
    expect(shortFirst.growthThreshold).toBe(16);
    expect(shortFirst.growth.buildingsAdded).toEqual([]);
    expect(shortFirst.growth.unspentGrowthPoints).toBe(8);
    expect(shortState.towns[0].buildings).toHaveLength(1);
    const shortSecond = deliverToTownDemand(shortState, 1, 'goods', 4);
    expect(shortSecond.growth.buildingsAdded).toHaveLength(1);
    expect(shortSecond.growth.totalGrowthPoints).toBe(16);
    expect(shortSecond.growth.unspentGrowthPoints).toBe(0);
    expect(shortState.towns[0].buildings).toHaveLength(2);

    // Rating recovers after a fully supplied day: lifetime 5/10, last day 1 -> rating 70.
    for (const [cargoId, amount] of fullDeliveries) {
      deliverToTownDemand(shortState, 1, cargoId, amount);
    }
    const recoveredDay = advanceTownDemandDays(shortState, 1, 1);
    expect(recoveredDay.days[0].satisfaction).toBe(1);
    expect(townDemandSatisfaction(shortState, 1)).toBeCloseTo(0.5, 10);
    expect(recoveredDay.rating).toBe(70);
    expect(townDemandRating(shortState, 1)).toBe(70);
    expect(townGrowthFactor(shortState, 1)).toBe(TOWN_DEMAND_RULES.growthFactorMax);
    expect(townGrowthPointsPerBuilding(shortState, 1)).toBe(6);
    expect(townPaymentFactor(shortState, 1)).toBeCloseTo(1.08, 10);

    // Payments: the CRG-010 base payment is scaled by demand.
    const input = paymentInput('bread');
    const base = calculatePayment(input);
    expect(base.payment).toBeGreaterThan(0);
    const fresh = makeTownWorld();
    const neutralPayment = calculateTownDeliveryPayment(fresh, 1, input);
    expect(neutralPayment.payment).toBe(base.payment);
    expect(neutralPayment.basePayment).toBe(base.payment);
    expect(neutralPayment.demandFactor).toBe(1);
    expect(neutralPayment.townId).toBe(1);

    const fullPayment = calculateTownDeliveryPayment(fullState, 1, input);
    expect(fullPayment.basePayment).toBe(base.payment);
    expect(fullPayment.demandFactor).toBe(1.2);
    expect(fullPayment.payment).toBe(Math.round(base.payment * 1.2));
    expect(fullPayment.payment).toBeGreaterThan(base.payment);

    const starved = makeTownWorld();
    advanceTownDemandDays(starved, 1, 1);
    const starvedPayment = calculateTownDeliveryPayment(starved, 1, input);
    expect(starvedPayment.demandFactor).toBe(0.8);
    expect(starvedPayment.basePayment).toBe(base.payment);
    expect(starvedPayment.payment).toBe(Math.round(base.payment * 0.8));
    expect(starvedPayment.payment).toBeLessThan(base.payment);

    const partialPayment = calculateTownDeliveryPayment(shortState, 1, input);
    expect(partialPayment.demandFactor).toBeCloseTo(1.08, 10);
    expect(partialPayment.payment).toBe(Math.round(base.payment * 1.08));

    expect(townDemandPayment(fullState, 1, 100)).toEqual({
      basePayment: 100,
      factor: 1.2,
      rating: 100,
      payment: 120,
    });
    expect(townDemandPayment(starved, 1, 100)).toEqual({
      basePayment: 100,
      factor: 0.8,
      rating: 0,
      payment: 80,
    });
    expect(townDemandPayment(fresh, 1, 100)).toEqual({
      basePayment: 100,
      factor: 1,
      rating: 100,
      payment: 100,
    });
    expect(() => townDemandPayment(fresh, 1, -1)).toThrow('Base payment');
    expect(() => townDemandPayment(fresh, 1, Number.NaN)).toThrow('Base payment');
    expect(() => calculateTownDeliveryPayment(fresh, 999, input)).toThrow('Unknown town');
  });

  test('town demand state is save-safe and validates bad data', () => {
    const state = makeTownWorld();
    deliverToTownDemand(state, 1, 'bread', 4);
    deliverToTownDemand(state, 1, 'fuel', 1);
    advanceTownDemandDays(state, 1, 1);
    expect(validateTownDemandState(state.townDemand, state.towns)).toEqual([]);
    expect(validateTownDemandState(null)).toEqual(['Town demand state must be an object.']);
    expect(validateTownDemandState({ version: 2, towns: {} }).join(' ')).toContain('version');
    expect(validateTownDemandState({ version: 1, towns: { 999: {} } }).join(' ')).toContain(
      '999',
    );
    const baseProgress = cloneState(getTownDemandProgress(state, 1));
    const badChecks: Array<[string, Record<string, unknown>, string]> = [
      ['ticksIntoDay', { ...baseProgress, ticksIntoDay: TICKS_PER_DAY }, 'ticksIntoDay'],
      ['lastSatisfaction', { ...baseProgress, lastSatisfaction: 1.5 }, 'lastSatisfaction'],
      ['day totals', { ...baseProgress, fullDays: 5 }, 'add up to settledDays'],
      [
        'shortage over demand',
        { ...baseProgress, lastDayDemand: 1, lastDayShortage: 2 },
        'lastDayShortage',
      ],
      [
        'unknown cargo',
        { ...baseProgress, deliveredByCargo: { not_a_cargo: 1 } },
        'unknown delivered cargo',
      ],
      [
        'negative stock',
        { ...baseProgress, stock: { food: -1, goods: 0, fuel: 0, mail: 0 } },
        'stock.food',
      ],
    ];
    for (const [, bad, message] of badChecks) {
      expect(
        validateTownDemandState({ version: 1, towns: { '1': bad } }).join(' '),
      ).toContain(message);
    }
    expect(
      validateTownDemandState(
        { version: 1, towns: { '99': { ...baseProgress, townId: 99 } } },
        state.towns,
      ).join(' '),
    ).toContain('unknown town id 99');

    // Component save/load as plain JSON.
    const save = saveTownDemand(state);
    expect(save.version).toBe(TOWN_DEMAND_RULES.saveVersion);
    expect(JSON.parse(JSON.stringify(save))).toEqual(save);
    const restoredState = cloneState(state);
    delete (restoredState as GameStateWithTownDemand).townDemand;
    const loaded = loadTownDemand(restoredState, JSON.parse(JSON.stringify(save)));
    expect(loaded).toEqual(state.townDemand);
    expect(loaded).not.toBe(state.townDemand);
    advanceTownDemandDays(state, 1, 1);
    advanceTownDemandDays(restoredState, 1, 1);
    expect(restoredState.townDemand).toEqual(state.townDemand);
    expect(restoredState.towns).toEqual(state.towns);
    expect(() => loadTownDemand(state, { version: 2, demand: save.demand })).toThrow(
      'Unsupported town demand save version',
    );
    expect(() => loadTownDemand(state, { version: 1, demand: { version: 1, towns: [] } })).toThrow(
      'Invalid town demand save',
    );

    // Full game save and load on a generated map keeps the demand root field.
    const gameState = createNewGameState(2024);
    const town = gameState.towns.find((item) => item.kind === 'city') ?? gameState.towns[0];
    deliverToTownDemand(gameState, town.id, 'bread', 4);
    deliverToTownDemand(gameState, town.id, 'goods', 2);
    advanceTownDemand(gameState, town.id, 3);
    const snapshot = JSON.parse(JSON.stringify(gameState)) as GameState;
    expect((snapshot as GameStateWithTownDemand).townDemand).toEqual(gameState.townDemand);
    expect(validateGameState(snapshot)).not.toBeNull();
    expect((validateGameState(snapshot) as GameStateWithTownDemand).townDemand).toEqual(
      gameState.townDemand,
    );
    const storage = installMemoryStorage();
    try {
      expect(saveGame(gameState)).toEqual({ ok: true });
      const loadedGame = loadGame();
      expect(loadedGame.ok).toBe(true);
      if (!loadedGame.ok) return;
      expect((loadedGame.state as GameStateWithTownDemand).townDemand).toEqual(gameState.townDemand);
      expect(loadedGame.state.towns).toEqual(gameState.towns);
      const liveNext = advanceTownDemand(gameState, town.id, TICKS_PER_DAY);
      const loadedTown = loadedGame.state.towns.find((item) => item.id === town.id);
      if (!loadedTown) throw new Error('Loaded town is missing.');
      const loadedNext = advanceTownDemand(loadedGame.state, town.id, TICKS_PER_DAY);
      expect(loadedNext).toEqual(liveNext);
      expect((loadedGame.state as GameStateWithTownDemand).townDemand).toEqual(gameState.townDemand);
    } finally {
      storage.restore();
    }
  });

  test('town demand rules and state are deterministic plain data', () => {
    expect(TOWN_DEMAND_RULES.lifetimeRatingWeight + TOWN_DEMAND_RULES.lastDayRatingWeight).toBe(1);
    expect(JSON.parse(JSON.stringify(TOWN_DEMAND_RULES))).toEqual(TOWN_DEMAND_RULES);
    for (const kind of ['village', 'town', 'city'] as const) {
      expect(townDemandRatesFor(kind)).toEqual(townDemandRatesFor(kind));
      expect(JSON.parse(JSON.stringify(TOWN_DEMAND_RATES[kind]))).toEqual(TOWN_DEMAND_RATES[kind]);
    }
    const a = createTownDemandState();
    const b = createTownDemandState();
    expect(a).toEqual(b);
    expect(JSON.parse(JSON.stringify(a))).toEqual(a);
  });
});
