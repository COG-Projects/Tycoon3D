import { describe, expect, test } from 'bun:test';
import {
  loadGame,
  saveGame,
  validateGameState,
} from '../../src/save';
import { createNewGameState } from '../../src/sim/core/state';
import { TICKS_PER_DAY } from '../../src/sim/cargo/recipes';
import { Simulation } from '../../src/sim/simulation';
import {
  advanceTownDemandDays,
  deliverToTownDemand,
  townDemandRating,
  townGrowthPointsPerBuilding,
} from '../../src/sim/towns/demand';
import {
  TOWN_RATING_LABELS,
  TOWN_RATING_RULES,
  TOWN_RATING_WINDOW_TICKS,
  createTownRatingProgress,
  createTownRatingState,
  deliverToRatedTown,
  gameTick,
  getTownRating,
  getTownRatingProgress,
  loadTownRating,
  recordTownService,
  recordTownServiceVisits,
  saveTownRating,
  townRating,
  townRatingGrowthFactor,
  townRatingGrowthPointsPerBuilding,
  townRatingLabel,
  townRatingView,
  validateTownRatingState,
  type GameStateWithTownRating,
} from '../../src/sim/towns/rating';
import type { GameState, TownBuilding, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

const CENTER = { x: 7, y: 7 };

function makeBuilding(tile: { x: number; y: number }): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTownWorld(): GameState {
  const size = 15;
  const town: TownState = {
    id: 1,
    name: 'Testville',
    kind: 'village',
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

function cloneState<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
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

function fullDayDeliveries(state: GameState): void {
  // Village daily demand: food 2, goods 1, fuel 1, mail 1.
  deliverToTownDemand(state, 1, 'bread', 2);
  deliverToTownDemand(state, 1, 'goods', 1);
  deliverToTownDemand(state, 1, 'fuel', 1);
  deliverToTownDemand(state, 1, 'mail', 1);
}

describe('TWN-005 local town rating', () => {
  test('rating responds to service frequency, reliability and unmet demand', () => {
    expect(TOWN_RATING_RULES.windowDays).toBe(20);
    expect(TOWN_RATING_WINDOW_TICKS).toBe(20 * TICKS_PER_DAY);
    expect(TOWN_RATING_LABELS).toEqual({
      poor: 'Poor',
      fair: 'Fair',
      good: 'Good',
      excellent: 'Excellent',
    });
    expect(townRatingLabel(0)).toBe('poor');
    expect(townRatingLabel(34)).toBe('poor');
    expect(townRatingLabel(35)).toBe('fair');
    expect(townRatingLabel(59)).toBe('fair');
    expect(townRatingLabel(60)).toBe('good');
    expect(townRatingLabel(84)).toBe('good');
    expect(townRatingLabel(85)).toBe('excellent');
    expect(townRatingLabel(100)).toBe('excellent');

    // Fresh town with no visits and no settled demand: frequency 0, reliability 0,
    // demand score 1 -> rating 30 (poor).
    const state = makeTownWorld();
    expect(getTownRating(state)).toEqual(createTownRatingState());
    expect(getTownRating(state)).toEqual(getTownRating(state));
    expect(getTownRatingProgress(state, 1)).toEqual({ townId: 1, visits: [] });
    expect(() => createTownRatingProgress(0)).toThrow('positive integer');
    const freshView = townRatingView(state, 1);
    expect(freshView).toEqual({
      townId: 1,
      name: 'Testville',
      kind: 'village',
      tick: 0,
      rating: 30,
      label: 'poor',
      labelText: 'Poor',
      frequencyScore: 0,
      reliabilityScore: 0,
      demandScore: 1,
      demandRating: 100,
      visitsInWindow: 0,
      targetVisits: 8,
      reliability: 0,
      latestVisitTick: null,
      unmetDemand: 0,
      growthFactor: 0.9,
      growthPointsPerBuilding: 9,
      windowDays: 20,
      windowTicks: 400,
    });
    expect(JSON.parse(JSON.stringify(freshView))).toEqual(freshView);
    expect(townRating(state, 1)).toBe(30);

    // Service frequency: 4 of 8 target visits with reliability 1 -> rating 80 (good).
    const partial = recordTownServiceVisits(
      state,
      1,
      [0, 1, 2, 3].map((tick, index) => ({
        tick,
        reliability: 1,
        ...(index === 0 ? { cargoId: 'goods', amount: 2 } : {}),
      })),
    );
    expect(partial).toHaveLength(4);
    expect(partial[0]).toEqual({ tick: 0, reliability: 1, amount: 2, cargoId: 'goods' });
    expect(getTownRatingProgress(state, 1).visits).toHaveLength(4);
    const fourVisits = townRatingView(state, 1, 3);
    expect(fourVisits.frequencyScore).toBe(0.5);
    expect(fourVisits.reliabilityScore).toBe(1);
    expect(fourVisits.demandScore).toBe(1);
    expect(fourVisits.visitsInWindow).toBe(4);
    expect(fourVisits.latestVisitTick).toBe(3);
    expect(fourVisits.rating).toBe(80);
    expect(fourVisits.label).toBe('good');
    expect(fourVisits.labelText).toBe('Good');
    expect(fourVisits.growthFactor).toBeCloseTo(1.15, 10);
    expect(fourVisits.growthPointsPerBuilding).toBe(7);
    expect(townRatingGrowthFactor(state, 1, 3)).toBeCloseTo(1.15, 10);
    expect(townRatingGrowthPointsPerBuilding(state, 1, 3)).toBe(7);

    // 4 more good visits reach the target frequency: rating 100 (excellent).
    recordTownServiceVisits(
      state,
      1,
      [4, 5, 6, 7].map((tick) => ({ tick, reliability: 1 })),
    );
    const fullVisits = townRatingView(state, 1, 7);
    expect(fullVisits.frequencyScore).toBe(1);
    expect(fullVisits.reliabilityScore).toBe(1);
    expect(fullVisits.visitsInWindow).toBe(8);
    expect(fullVisits.rating).toBe(100);
    expect(fullVisits.label).toBe('excellent');
    expect(fullVisits.labelText).toBe('Excellent');
    expect(fullVisits.growthFactor).toBe(1.25);
    expect(fullVisits.growthPointsPerBuilding).toBe(6);

    // Reliability: one visit at 0.5 gives rating 50; 8 unreliable visits give rating 70.
    const reliable = makeTownWorld();
    recordTownService(reliable, 1, { tick: 0, reliability: 0.5 });
    const oneVisit = townRatingView(reliable, 1, 0);
    expect(oneVisit.frequencyScore).toBe(0.125);
    expect(oneVisit.reliabilityScore).toBe(0.5);
    expect(oneVisit.rating).toBe(50);
    expect(oneVisit.label).toBe('fair');
    const unreliable = makeTownWorld();
    recordTownServiceVisits(
      unreliable,
      1,
      Array.from({ length: 8 }, (_, tick) => ({ tick, reliability: 0.2 })),
    );
    const unreliableView = townRatingView(unreliable, 1, 7);
    expect(unreliableView.frequencyScore).toBe(1);
    expect(unreliableView.reliabilityScore).toBeCloseTo(0.2, 10);
    expect(unreliableView.rating).toBe(76);
    expect(unreliableView.rating).toBeLessThan(townRatingView(state, 1, 7).rating);
    const zeroReliability = makeTownWorld();
    recordTownServiceVisits(
      zeroReliability,
      1,
      Array.from({ length: 8 }, (_, tick) => ({ tick, reliability: 0 })),
    );
    expect(townRatingView(zeroReliability, 1, 7).rating).toBe(70);

    // Unmet demand: a starved day drops the demand part to 0 and the rating to 70.
    const hungry = makeTownWorld();
    recordTownServiceVisits(
      hungry,
      1,
      Array.from({ length: 8 }, (_, tick) => ({ tick, reliability: 1 })),
    );
    expect(townRatingView(hungry, 1, 7).rating).toBe(100);
    advanceTownDemandDays(hungry, 1, 1);
    expect(townDemandRating(hungry, 1)).toBe(0);
    const starvedView = townRatingView(hungry, 1, 7);
    expect(starvedView.demandRating).toBe(0);
    expect(starvedView.demandScore).toBe(0);
    expect(starvedView.unmetDemand).toBe(5);
    expect(starvedView.frequencyScore).toBe(1);
    expect(starvedView.reliabilityScore).toBe(1);
    expect(starvedView.rating).toBe(70);
    expect(starvedView.label).toBe('good');

    // Partial demand: only food is supplied, so 3 of 5 units are short -> demand rating 40.
    const partialSupply = makeTownWorld();
    recordTownServiceVisits(
      partialSupply,
      1,
      Array.from({ length: 8 }, (_, tick) => ({ tick, reliability: 1 })),
    );
    deliverToTownDemand(partialSupply, 1, 'bread', 2);
    advanceTownDemandDays(partialSupply, 1, 1);
    expect(townDemandRating(partialSupply, 1)).toBe(40);
    const partialView = townRatingView(partialSupply, 1, 7);
    expect(partialView.demandScore).toBeCloseTo(0.4, 10);
    expect(partialView.unmetDemand).toBe(3);
    expect(partialView.rating).toBe(82);

    // Full demand: all 5 units supplied -> demand rating 100 and rating 100.
    const fullSupply = makeTownWorld();
    recordTownServiceVisits(
      fullSupply,
      1,
      Array.from({ length: 8 }, (_, tick) => ({ tick, reliability: 1 })),
    );
    fullDayDeliveries(fullSupply);
    advanceTownDemandDays(fullSupply, 1, 1);
    expect(townDemandRating(fullSupply, 1)).toBe(100);
    const fedView = townRatingView(fullSupply, 1, 7);
    expect(fedView.demandScore).toBe(1);
    expect(fedView.unmetDemand).toBe(0);
    expect(fedView.rating).toBe(100);

    // Old visits leave the 20 day window and the rating drops until new service arrives.
    const windowed = makeTownWorld();
    recordTownServiceVisits(
      windowed,
      1,
      Array.from({ length: 8 }, (_, tick) => ({ tick, reliability: 0 })),
    );
    expect(townRatingView(windowed, 1, 7).rating).toBe(70);
    const later = TOWN_RATING_WINDOW_TICKS + 10;
    const expired = townRatingView(windowed, 1, later);
    expect(expired.visitsInWindow).toBe(0);
    expect(expired.frequencyScore).toBe(0);
    expect(expired.reliabilityScore).toBe(0);
    expect(expired.rating).toBe(30);
    expect(expired.label).toBe('poor');
    windowed.day = Math.floor(later / TICKS_PER_DAY);
    windowed.tickInDay = later % TICKS_PER_DAY;
    expect(gameTick(windowed)).toBe(later);
    expect(townRatingView(windowed, 1).tick).toBe(later);
    recordTownServiceVisits(
      windowed,
      1,
      Array.from({ length: 8 }, (_, index) => ({ tick: later + index, reliability: 1 })),
    );
    expect(getTownRatingProgress(windowed, 1).visits).toHaveLength(8);
    expect(townRatingView(windowed, 1).rating).toBe(100);

    // Bad service input is refused without changing the visit log.
    const before = JSON.stringify(getTownRating(hungry));
    expect(() => recordTownService(hungry, 1, { tick: 8, reliability: 1.2 })).toThrow(
      'reliability',
    );
    expect(() => recordTownService(hungry, 1, { tick: 8, reliability: -0.1 })).toThrow(
      'reliability',
    );
    expect(() => recordTownService(hungry, 1, { tick: 8, reliability: Number.NaN })).toThrow(
      'reliability',
    );
    expect(() => recordTownService(hungry, 1, { tick: -1, reliability: 1 })).toThrow('tick');
    expect(() => recordTownService(hungry, 1, { tick: 1.5, reliability: 1 })).toThrow('tick');
    expect(() => recordTownService(hungry, 1, { tick: 8, reliability: 1, amount: -1 })).toThrow(
      'amount',
    );
    expect(() => recordTownService(hungry, 1, { tick: 8, reliability: 1, amount: 1.5 })).toThrow(
      'amount',
    );
    expect(() => recordTownService(hungry, 1, { tick: 8, reliability: 1, cargoId: 'nope' })).toThrow(
      'Unknown cargo',
    );
    expect(() => recordTownService(hungry, 1, { tick: 2, reliability: 1 })).toThrow(
      'tick order',
    );
    expect(() => recordTownService(hungry, 999, { tick: 8, reliability: 1 })).toThrow(
      'Unknown town',
    );
    expect(() => recordTownServiceVisits(hungry, 1, null as never)).toThrow('must be a list');
    expect(JSON.stringify(getTownRating(hungry))).toBe(before);
    expect(() => townRatingView(hungry, 1, -1)).toThrow('tick');
    expect(() => townRatingView(hungry, 1, 1.5)).toThrow('tick');
    expect(() => townRatingView(hungry, 999)).toThrow('Unknown town');
  });

  test('covers good, poor and recovering service', () => {
    // Good service: reliable visits on time and a fully supplied day -> rating 100.
    const good = makeTownWorld();
    recordTownServiceVisits(
      good,
      1,
      Array.from({ length: 8 }, (_, tick) => ({ tick, reliability: 1 })),
    );
    fullDayDeliveries(good);
    advanceTownDemandDays(good, 1, 1);
    const goodView = townRatingView(good, 1, 7);
    expect(goodView.rating).toBe(100);
    expect(goodView.label).toBe('excellent');
    expect(goodView.unmetDemand).toBe(0);
    expect(goodView.growthFactor).toBe(1.25);
    expect(goodView.growthPointsPerBuilding).toBe(5);

    // Poor service: no visits and a starved day -> rating 0, high growth cost.
    const poor = makeTownWorld();
    advanceTownDemandDays(poor, 1, 1);
    const poorView = townRatingView(poor, 1);
    expect(poorView.rating).toBe(0);
    expect(poorView.label).toBe('poor');
    expect(poorView.labelText).toBe('Poor');
    expect(poorView.frequencyScore).toBe(0);
    expect(poorView.reliabilityScore).toBe(0);
    expect(poorView.demandRating).toBe(0);
    expect(poorView.demandScore).toBe(0);
    expect(poorView.unmetDemand).toBe(5);
    expect(poorView.growthFactor).toBe(TOWN_RATING_RULES.minGrowthFactor);
    expect(townGrowthPointsPerBuilding(poor, 1)).toBe(16);
    expect(poorView.growthPointsPerBuilding).toBe(21);

    // Recovering service: good visits arrive and the town is fully supplied for a day.
    // Demand rating recovers from 0 to 70, visits give full frequency and reliability,
    // rating rises from 0 to 91. A second supplied day raises it further to 94.
    recordTownServiceVisits(
      poor,
      1,
      Array.from({ length: 8 }, (_, index) => ({ tick: 10 + index, reliability: 1 })),
    );
    fullDayDeliveries(poor);
    advanceTownDemandDays(poor, 1, 1);
    expect(townDemandRating(poor, 1)).toBe(70);
    const recovered = townRatingView(poor, 1, 17);
    expect(recovered.frequencyScore).toBe(1);
    expect(recovered.reliabilityScore).toBe(1);
    expect(recovered.demandScore).toBeCloseTo(0.7, 10);
    expect(recovered.rating).toBe(91);
    expect(recovered.label).toBe('excellent');
    expect(recovered.unmetDemand).toBe(5);
    expect(recovered.growthFactor).toBeCloseTo(1.205, 10);
    expect(recovered.growthPointsPerBuilding).toBe(5);

    fullDayDeliveries(poor);
    advanceTownDemandDays(poor, 1, 1);
    expect(townDemandRating(poor, 1)).toBe(80);
    const better = townRatingView(poor, 1, 17);
    expect(better.demandScore).toBeCloseTo(0.8, 10);
    expect(better.rating).toBe(94);
    expect(better.rating).toBeGreaterThan(recovered.rating);
    expect(better.growthFactor).toBeCloseTo(1.22, 10);
    expect(better.growthPointsPerBuilding).toBe(5);
    expect(better.unmetDemand).toBe(5);

    // A town that never had a shortage scores full demand marks.
    const clean = makeTownWorld();
    recordTownServiceVisits(
      clean,
      1,
      Array.from({ length: 8 }, (_, tick) => ({ tick, reliability: 1 })),
    );
    fullDayDeliveries(clean);
    advanceTownDemandDays(clean, 1, 1);
    const cleanView = townRatingView(clean, 1, 7);
    expect(cleanView.rating).toBe(100);
    expect(cleanView.demandRating).toBe(100);
    expect(cleanView.unmetDemand).toBe(0);
  });

  test('rating affects growth through the rated town delivery path', () => {
    // Good rating: 100 -> growth factor 1.25 -> threshold 6 for a fresh town.
    const goodState = makeTownWorld();
    recordTownServiceVisits(
      goodState,
      1,
      Array.from({ length: 8 }, (_, tick) => ({ tick, reliability: 1 })),
    );
    expect(townRatingView(goodState, 1, 7).growthPointsPerBuilding).toBe(6);
    const goodDelivery = deliverToRatedTown(goodState, 1, 'goods', 3);
    expect(goodDelivery.category).toBe('goods');
    expect(goodDelivery.stock).toBe(3);
    expect(goodDelivery.delivered).toBe(3);
    expect(goodDelivery.growthThreshold).toBe(6);
    expect(goodDelivery.growth.growthPointsEarned).toBe(6);
    expect(goodDelivery.growth.buildingsAdded).toHaveLength(1);
    expect(goodDelivery.growth.totalGrowthPoints).toBe(6);
    expect(goodDelivery.growth.unspentGrowthPoints).toBe(0);
    expect(goodState.towns[0].buildings).toHaveLength(2);
    expect(getTownRatingProgress(goodState, 1).visits).toHaveLength(8);

    // Poor rating: 30 -> growth factor 0.9 -> threshold 9. 3 goods (6 points) are not
    // enough yet; 2 more goods reach 10 points and add the building.
    const poorState = makeTownWorld();
    expect(townRatingView(poorState, 1).rating).toBe(30);
    expect(townRatingView(poorState, 1).growthPointsPerBuilding).toBe(9);
    const poorFirst = deliverToRatedTown(poorState, 1, 'goods', 3);
    expect(poorFirst.growthThreshold).toBe(9);
    expect(poorFirst.growth.buildingsAdded).toEqual([]);
    expect(poorFirst.growth.totalGrowthPoints).toBe(6);
    expect(poorFirst.growth.unspentGrowthPoints).toBe(6);
    expect(poorState.towns[0].buildings).toHaveLength(1);
    const poorSecond = deliverToRatedTown(poorState, 1, 'goods', 2);
    expect(poorSecond.growth.buildingsAdded).toHaveLength(1);
    expect(poorSecond.growth.totalGrowthPoints).toBe(10);
    expect(poorSecond.growth.unspentGrowthPoints).toBe(1);
    expect(poorState.towns[0].buildings).toHaveLength(2);

    // Starved and unvisited town: rating 0 -> threshold 21, so 4 goods are not enough.
    const worstState = makeTownWorld();
    advanceTownDemandDays(worstState, 1, 1);
    expect(townRatingView(worstState, 1).rating).toBe(0);
    expect(townRatingView(worstState, 1).growthPointsPerBuilding).toBe(21);
    const worst = deliverToRatedTown(worstState, 1, 'goods', 4);
    expect(worst.growthThreshold).toBe(21);
    expect(worst.growth.buildingsAdded).toEqual([]);
    expect(worst.growth.unspentGrowthPoints).toBe(8);
    expect(worstState.towns[0].buildings).toHaveLength(1);

    // Zero amount and bad input follow the town demand and cargo rules.
    const zeroState = makeTownWorld();
    const zero = deliverToRatedTown(zeroState, 1, 'bread', 0);
    expect(zero.amount).toBe(0);
    expect(zero.stock).toBe(0);
    expect(zero.growth.buildingsAdded).toEqual([]);
    expect(getTownRatingProgress(zeroState, 1).visits).toEqual([]);
    expect(() => deliverToRatedTown(zeroState, 1, 'grain', 1)).toThrow('not accepted by towns');
    expect(() => deliverToRatedTown(zeroState, 1, 'not_a_cargo', 1)).toThrow('Unknown cargo');
    expect(() => deliverToRatedTown(zeroState, 1, 'bread', -1)).toThrow('whole number');
    expect(() => deliverToRatedTown(zeroState, 1, 'bread', 1.5)).toThrow('whole number');
    expect(() => deliverToRatedTown(zeroState, 999, 'bread', 1)).toThrow('Unknown town');
  });

  test('town rating state is save-safe and validates bad data', () => {
    const state = makeTownWorld();
    recordTownServiceVisits(state, 1, [
      { tick: 0, reliability: 0.8, cargoId: 'bread', amount: 3 },
      { tick: 5, reliability: 1 },
      { tick: 10, reliability: 0.5, cargoId: 'goods', amount: 2 },
    ]);
    expect(validateTownRatingState(state.townRating, state.towns)).toEqual([]);

    // Component save and load as plain JSON.
    const save = saveTownRating(state);
    expect(save.version).toBe(TOWN_RATING_RULES.saveVersion);
    expect(JSON.parse(JSON.stringify(save))).toEqual(save);
    const restored = cloneState(state);
    delete (restored as GameStateWithTownRating).townRating;
    const loaded = loadTownRating(restored, JSON.parse(JSON.stringify(save)));
    expect(loaded).toEqual(state.townRating);
    expect(loaded).not.toBe(state.townRating);
    expect(townRatingView(restored, 1, 10)).toEqual(townRatingView(state, 1, 10));
    recordTownService(state, 1, { tick: 15, reliability: 1 });
    recordTownService(restored, 1, { tick: 15, reliability: 1 });
    expect(restored.townRating).toEqual(state.townRating);
    expect(townRatingView(restored, 1, 15)).toEqual(townRatingView(state, 1, 15));

    // Validation reports each kind of corrupt data.
    expect(validateTownRatingState(null)).toEqual(['Town rating state must be an object.']);
    expect(validateTownRatingState({ version: 2, towns: {} }).join(' ')).toContain('version');
    expect(validateTownRatingState({ version: 1, towns: { 999: {} } }, state.towns).join(' ')).toContain(
      '999',
    );
    const makeBad = (): { version: number; towns: Record<string, Record<string, unknown>> } =>
      cloneState(state.townRating) as unknown as {
        version: number;
        towns: Record<string, Record<string, unknown>>;
      };
    const badVisit = (visit: Record<string, unknown>): string[] =>
      validateTownRatingState({
        version: 1,
        towns: { '1': { townId: 1, visits: [visit] } },
      });
    expect(badVisit({ tick: -1, reliability: 1, amount: 1 }).join(' ')).toContain('tick');
    expect(badVisit({ tick: 0.5, reliability: 1, amount: 1 }).join(' ')).toContain('tick');
    expect(badVisit({ tick: 0, reliability: 1.5, amount: 1 }).join(' ')).toContain(
      'reliability',
    );
    expect(badVisit({ tick: 0, reliability: Number.NaN, amount: 1 }).join(' ')).toContain(
      'reliability',
    );
    expect(badVisit({ tick: 0, reliability: 1, amount: -1 }).join(' ')).toContain('amount');
    expect(badVisit({ tick: 0, reliability: 1, amount: 1.5 }).join(' ')).toContain('amount');
    expect(badVisit({ tick: 0, reliability: 1, amount: 1, cargoId: 'nope' }).join(' ')).toContain(
      'unknown cargoId',
    );
    const unordered = makeBad();
    unordered.towns['1'].visits = [
      { tick: 5, reliability: 1, amount: 1 },
      { tick: 2, reliability: 1, amount: 1 },
    ];
    expect(validateTownRatingState(unordered).join(' ')).toContain('tick order');
    expect(validateTownRatingState({ version: 1, towns: { '1': { townId: 2, visits: [] } } }).join(' ')).toContain(
      'townId must match',
    );
    expect(validateTownRatingState({ version: 1, towns: { '1': { townId: 1, visits: 'no' } } }).join(' ')).toContain(
      'visits must be a list',
    );
    expect(() => loadTownRating(state, { version: 2, rating: save.rating })).toThrow(
      'Unsupported town rating save version',
    );
    expect(() => loadTownRating(state, { version: 1, rating: { version: 1, towns: [] } })).toThrow(
      'Invalid town rating save',
    );

    // Full game save and load on a generated map keeps the rating root field.
    const gameState = createNewGameState(2024);
    const town = gameState.towns.find((item) => item.kind === 'city') ?? gameState.towns[0];
    recordTownServiceVisits(
      gameState,
      town.id,
      Array.from({ length: 8 }, (_, tick) => ({ tick, reliability: 1, cargoId: 'goods', amount: 2 })),
    );
    expect(validateTownRatingState(gameState.townRating, gameState.towns)).toEqual([]);
    const snapshot = JSON.parse(JSON.stringify(gameState)) as GameState;
    expect((snapshot as GameStateWithTownRating).townRating).toEqual(gameState.townRating);
    expect(validateGameState(snapshot)).not.toBeNull();
    expect((validateGameState(snapshot) as GameStateWithTownRating).townRating).toEqual(
      gameState.townRating,
    );
    const storage = installMemoryStorage();
    try {
      expect(saveGame(gameState)).toEqual({ ok: true });
      const loadedGame = loadGame();
      expect(loadedGame.ok).toBe(true);
      if (!loadedGame.ok) return;
      expect((loadedGame.state as GameStateWithTownRating).townRating).toEqual(gameState.townRating);
      expect(townRatingView(loadedGame.state, town.id, 7)).toEqual(
        townRatingView(gameState, town.id, 7),
      );
      const sim = Simulation.newGame(1);
      sim.loadState(loadedGame.state);
      expect((sim.state as GameStateWithTownRating).townRating).toEqual(gameState.townRating);
    } finally {
      storage.restore();
    }
  });

  test('town rating rules and progress are deterministic plain data', () => {
    expect(
      TOWN_RATING_RULES.frequencyWeight +
        TOWN_RATING_RULES.reliabilityWeight +
        TOWN_RATING_RULES.unmetDemandWeight,
    ).toBe(1);
    expect(JSON.parse(JSON.stringify(TOWN_RATING_RULES))).toEqual(TOWN_RATING_RULES);
    const progress = createTownRatingProgress(1);
    expect(createTownRatingProgress(1)).toEqual(progress);
    expect(JSON.parse(JSON.stringify(progress))).toEqual(progress);
    const state = createTownRatingState();
    expect(createTownRatingState()).toEqual(state);
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
  });
});
