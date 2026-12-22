import { describe, expect, test } from 'bun:test';
import {
  CARGO_BY_ID,
  TOWN_DEMAND_TYPES,
  getCargo,
} from '../../src/data/cargo/catalog';
import {
  INDUSTRY_CATALOG,
  getRecipe,
  recipesForIndustry,
} from '../../src/data/industries/catalog';
import {
  CONSUMER_STOCK_CAP,
  DEMAND_PER_TICK_SCALE,
  advanceConsumerDemand,
  consumerAcceptsCargo,
  consumerDemandPerTick,
  consumerRecipesFor,
  consumerSatisfaction,
  consumerUnmetDemand,
  createConsumerDemandState,
  createTownSupplyState,
  deliverToConsumer,
  deliverToTown,
  tickConsumerDemand,
  totalConsumerDemandPerTick,
  type ConsumerDemandState,
} from '../../src/sim/cargo/consumerDemand';
import { PROGRESS_PER_BATCH, TICKS_PER_DAY, progressPerTick } from '../../src/sim/cargo/recipes';

function stockOf(state: ConsumerDemandState, cargoId: string): number {
  return state.stock[cargoId] ?? 0;
}

const CONSUMERS = INDUSTRY_CATALOG.filter((industry) => industry.kind === 'consumer');

describe('CRG-016 consumer demand tracker', () => {
  test('tracks demand per tick per cargo from canonical catalog recipes only', () => {
    expect(CONSUMERS.length).toBeGreaterThanOrEqual(5);
    expect(DEMAND_PER_TICK_SCALE).toBe(1_000_000);
    expect(CONSUMER_STOCK_CAP).toBeGreaterThan(0);

    for (const industry of CONSUMERS) {
      const recipes = consumerRecipesFor(industry.id);
      expect(recipes).toEqual(recipesForIndustry(industry.id));
      expect(recipes.length).toBeGreaterThan(0);

      // Each recipe is the canonical catalog object, and its per-tick demand is exact.
      const expected: Record<string, number> = {};
      for (const recipe of recipes) {
        expect(recipe).toBe(getRecipe(recipe.id));
        expect(recipe.outputs).toEqual([]);
        expect(recipe.byproducts).toEqual([]);
        expect(progressPerTick(recipe) % TICKS_PER_DAY).toBe(0);
        for (const io of recipe.inputs) {
          const step = (io.amount * progressPerTick(recipe)) / TICKS_PER_DAY;
          expected[io.cargoId] = (expected[io.cargoId] ?? 0) + step;
          expect(recipeDemandScaled(recipe, io.amount)).toBe(step);
        }
      }
      expect(consumerDemandPerTick(industry.id)).toEqual(expected);
      for (const cargoId of Object.keys(expected)) {
        expect(consumerAcceptsCargo(industry.id, cargoId)).toBe(true);
      }
      expect(consumerAcceptsCargo(industry.id, 'grain')).toBe(false);
    }

    // Spot-check catalog rates: market takes 2.0 bread, 1.2 goods and 0.9 machinery per day.
    expect(consumerDemandPerTick('market')).toEqual({
      bread: 100_000,
      goods: 60_000,
      machinery: 45_000,
    });
    expect(consumerDemandPerTick('cold_store')).toEqual({ milk: 75_000 });
    expect(consumerDemandPerTick('power_plant')).toEqual({ coal: 75_000, fuel: 25_000 });
    expect(consumerDemandPerTick('sorting_hub')).toEqual({ mail: 75_000, parcels: 75_000 });

    // Total demand across all consumers, summed by cargo.
    expect(totalConsumerDemandPerTick()).toEqual({
      bread: 100_000,
      goods: 60_000,
      machinery: 45_000,
      milk: 75_000,
      furniture: 75_000,
      fuel: 75_000,
      coal: 75_000,
      medicine: 50_000,
      mail: 75_000,
      parcels: 75_000,
    });

    // Non-consumers have no consumer recipes and cannot hold consumer demand state.
    for (const industry of INDUSTRY_CATALOG) {
      if (industry.kind === 'consumer') continue;
      expect(consumerRecipesFor(industry.id)).toEqual([]);
      expect(consumerDemandPerTick(industry.id)).toEqual({});
      expect(consumerAcceptsCargo(industry.id, 'grain')).toBe(false);
      expect(() => createConsumerDemandState(industry.id)).toThrow('not a consumer');
    }
    expect(consumerAcceptsCargo('market', 'not_a_cargo')).toBe(false);

    // Forged progress keys are ignored: only catalog recipe ids are processed.
    const coldStore = createConsumerDemandState('cold_store');
    delete coldStore.progress.store_milk;
    (coldStore.progress as Record<string, number>).forged_recipe = PROGRESS_PER_BATCH;
    const tick = tickConsumerDemand(coldStore);
    expect(Object.keys(tick.demanded)).toEqual(['milk']);
    expect(tick.consumed).toEqual({});
    expect(coldStore.progress.store_milk).toBe(progressPerTick(getRecipe('store_milk')));
    expect(coldStore.progress.forged_recipe).toBe(PROGRESS_PER_BATCH);
  });

  test('tracks demand and consumes whole units at the catalog rate', () => {
    // Market: 2.0 bread per day. Two bread are eaten in one day, nothing else.
    const market = createConsumerDemandState('market', { bread: 2 });
    const day = advanceConsumerDemand(market, TICKS_PER_DAY);
    expect(day.consumed).toEqual({ bread: 2 });
    expect(day.batches.map((batch) => batch.recipeId)).toEqual(['sell_bread', 'sell_bread']);
    expect(day.demanded).toEqual({ bread: 2_000_000, goods: 1_200_000, machinery: 900_000 });
    expect(market.consumed).toEqual({ bread: 2 });
    expect(market.stock).toEqual({});
    expect(market.progress.sell_bread).toBe(0);
    expect(market.progress.sell_goods).toBe(PROGRESS_PER_BATCH);
    expect(market.progress.sell_machinery).toBe(progressPerTick(getRecipe('sell_machinery')) * TICKS_PER_DAY);
    // Bread runs fine; goods hit one full batch with no stock and pause part of the day.
    expect(day.pausedTicks).toBeGreaterThan(0);

    // Demand keeps accruing while supply is missing, and stock never goes negative.
    const emptyMarket = createConsumerDemandState('market');
    const emptyDay = advanceConsumerDemand(emptyMarket, TICKS_PER_DAY);
    expect(emptyDay.consumed).toEqual({});
    expect(emptyMarket.stock).toEqual({});
    expect(emptyMarket.progress.sell_bread).toBe(PROGRESS_PER_BATCH);
    expect(emptyMarket.demanded).toEqual({ bread: 2_000_000, goods: 1_200_000, machinery: 900_000 });

    // Market: 10 bread fits in the stock cap and is eaten at 2.0 per day.
    const full = createConsumerDemandState('market', { bread: CONSUMER_STOCK_CAP });
    const fiveDays = advanceConsumerDemand(full, 5 * TICKS_PER_DAY);
    expect(fiveDays.consumed).toEqual({ bread: 10 });
    expect(full.consumed).toEqual({ bread: 10 });
    expect(full.stock).toEqual({});
    expect(full.progress.sell_bread).toBe(0);
    expect(full.demanded.bread).toBe(10_000_000);

    // Cold store: 1.5 milk per day, so three days eat four of ten and leave progress.
    const cold = createConsumerDemandState('cold_store', { milk: CONSUMER_STOCK_CAP });
    const threeDays = advanceConsumerDemand(cold, 3 * TICKS_PER_DAY);
    expect(threeDays.consumed).toEqual({ milk: 4 });
    expect(stockOf(cold, 'milk')).toBe(6);
    expect(cold.demanded.milk).toBe(4_500_000);
  });

  test('pauses when stock runs out and resumes when cargo is delivered', () => {
    const cold = createConsumerDemandState('cold_store');
    const emptyDays = advanceConsumerDemand(cold, 2 * TICKS_PER_DAY);
    expect(emptyDays.consumed).toEqual({});
    expect(emptyDays.pausedTicks).toBeGreaterThan(0);
    expect(cold.progress.store_milk).toBe(PROGRESS_PER_BATCH);
    expect(cold.stock).toEqual({});
    expect(cold.demanded.milk).toBe(75_000 * 2 * TICKS_PER_DAY);

    // A paused tick reports paused and holds progress at one batch.
    const pausedTick = tickConsumerDemand(cold);
    expect(pausedTick.paused).toBe(true);
    expect(pausedTick.consumed).toEqual({});
    expect(cold.progress.store_milk).toBe(PROGRESS_PER_BATCH);

    // One milk arrives; the paused batch runs on the next tick and progress restarts from one tick.
    expect(deliverToConsumer(cold, 'milk', 1)).toEqual({ accepted: 1, rejected: 0 });
    const resumed = tickConsumerDemand(cold);
    expect(resumed.paused).toBe(false);
    expect(resumed.consumed).toEqual({ milk: 1 });
    expect(resumed.batches).toHaveLength(1);
    expect(resumed.batches[0].recipeId).toBe('store_milk');
    expect(cold.stock).toEqual({});
    expect(cold.progress.store_milk).toBe(progressPerTick(getRecipe('store_milk')));
    expect(cold.consumed.milk).toBe(1);
    expect(cold.delivered.milk).toBe(1);

    // With no more milk, it pauses again at one full batch after one game day (2 days of ticks).
    const dryDays = advanceConsumerDemand(cold, 3 * TICKS_PER_DAY);
    expect(dryDays.consumed).toEqual({});
    expect(dryDays.pausedTicks).toBeGreaterThan(0);
    expect(cold.progress.store_milk).toBe(PROGRESS_PER_BATCH);
    expect(cold.consumed.milk).toBe(1);

    // Two milk arrive; one is eaten at the paused rate and the second is eaten within a day.
    expect(deliverToConsumer(cold, 'milk', 2)).toEqual({ accepted: 2, rejected: 0 });
    expect(cold.stock.milk).toBe(2);
    const resumedDay = advanceConsumerDemand(cold, TICKS_PER_DAY);
    expect(resumedDay.consumed).toEqual({ milk: 2 });
    expect(cold.stock).toEqual({});
    expect(cold.consumed.milk).toBe(3);
    // 20M paused + 20 ticks of 1.5M, minus two batches: 10M progress left.
    expect(cold.progress.store_milk).toBe(
      progressPerTick(getRecipe('store_milk')) * TICKS_PER_DAY - PROGRESS_PER_BATCH,
    );

    // A multi-recipe consumer resumes only the cargo that arrived.
    const power = createConsumerDemandState('power_plant');
    advanceConsumerDemand(power, 2 * TICKS_PER_DAY);
    expect(power.progress.burn_coal).toBe(PROGRESS_PER_BATCH);
    expect(power.progress.burn_fuel).toBe(PROGRESS_PER_BATCH);
    expect(deliverToConsumer(power, 'coal', 1)).toEqual({ accepted: 1, rejected: 0 });
    const coalTick = tickConsumerDemand(power);
    expect(coalTick.consumed).toEqual({ coal: 1 });
    expect(coalTick.paused).toBe(true);
    expect(power.progress.burn_coal).toBe(progressPerTick(getRecipe('burn_coal')));
    expect(power.progress.burn_fuel).toBe(PROGRESS_PER_BATCH);

    // Cold store does not take bread; bad input is rejected without changes.
    const before = JSON.stringify(cold);
    expect(() => deliverToConsumer(cold, 'bread', 1)).toThrow('does not take cargo bread');
    expect(() => deliverToConsumer(cold, 'not_a_cargo', 1)).toThrow('Unknown cargo');
    expect(() => deliverToConsumer(cold, 'milk', -1)).toThrow('whole number');
    expect(() => deliverToConsumer(cold, 'milk', 1.5)).toThrow('whole number');
    expect(JSON.stringify(cold)).toBe(before);
  });

  test('caps stock, deliveries and daily consumption', () => {
    expect(CONSUMER_STOCK_CAP).toBe(10);

    // Initial stock above the cap is refused.
    expect(() => createConsumerDemandState('market', { bread: CONSUMER_STOCK_CAP + 1 })).toThrow('cap');
    expect(() => createConsumerDemandState('market', { grain: 1 })).toThrow('does not take cargo grain');
    expect(() => createConsumerDemandState('market', { bread: -1 })).toThrow('whole number');
    expect(() => createConsumerDemandState('market', { bread: 1.5 })).toThrow('whole number');
    expect(createConsumerDemandState('market', { bread: CONSUMER_STOCK_CAP }).stock).toEqual({
      bread: CONSUMER_STOCK_CAP,
    });

    // Deliveries over the stock cap are rejected, not stored.
    const market = createConsumerDemandState('market');
    expect(deliverToConsumer(market, 'bread', CONSUMER_STOCK_CAP + 5)).toEqual({
      accepted: CONSUMER_STOCK_CAP,
      rejected: 5,
    });
    expect(market.stock).toEqual({ bread: CONSUMER_STOCK_CAP });
    expect(market.delivered).toEqual({ bread: CONSUMER_STOCK_CAP });
    expect(deliverToConsumer(market, 'bread', 0)).toEqual({ accepted: 0, rejected: 0 });

    // One day consumes at most 2.0 bread even with a full store.
    const day = advanceConsumerDemand(market, TICKS_PER_DAY);
    expect(day.consumed).toEqual({ bread: 2 });
    expect(stockOf(market, 'bread')).toBe(CONSUMER_STOCK_CAP - 2);

    // Room opens at 2 bread/day; fresh deliveries fill only the free space.
    expect(deliverToConsumer(market, 'bread', 5)).toEqual({ accepted: 2, rejected: 3 });
    expect(stockOf(market, 'bread')).toBe(CONSUMER_STOCK_CAP);
    expect(market.delivered.bread).toBe(CONSUMER_STOCK_CAP + 2);

    // More days keep the daily rate cap and never go over the stock cap.
    for (let dayIndex = 0; dayIndex < 10; dayIndex++) {
      const summary = advanceConsumerDemand(market, TICKS_PER_DAY);
      expect(summary.consumed.bread ?? 0).toBeLessThanOrEqual(2);
      expect(stockOf(market, 'bread')).toBeLessThanOrEqual(CONSUMER_STOCK_CAP);
      deliverToConsumer(market, 'bread', 4);
      expect(stockOf(market, 'bread')).toBeLessThanOrEqual(CONSUMER_STOCK_CAP);
    }
    // 2 eaten on the first day plus 10 loop days of 2; 10 + 2 + 10*2 accepted deliveries.
    expect(market.consumed.bread).toBe(2 + 20);
    expect(market.delivered.bread).toBe(CONSUMER_STOCK_CAP + 2 + 20);

    // Progress never exceeds one full batch, even when a recipe is starved.
    const starved = createConsumerDemandState('sorting_hub');
    advanceConsumerDemand(starved, 20 * TICKS_PER_DAY);
    for (const [recipeId, progress] of Object.entries(starved.progress)) {
      expect(progress).toBeGreaterThanOrEqual(0);
      expect(progress).toBeLessThanOrEqual(PROGRESS_PER_BATCH);
      expect(getRecipe(recipeId).batchesPerDay).toBeGreaterThan(0);
    }
    expect(starved.demanded.mail).toBe(75_000 * 20 * TICKS_PER_DAY);
    expect(starved.demanded.parcels).toBe(75_000 * 20 * TICKS_PER_DAY);
    expect(starved.stock).toEqual({});
    expect(() => advanceConsumerDemand(starved, -1)).toThrow('whole number');
    expect(() => advanceConsumerDemand(starved, 1.5)).toThrow('whole number');
    expect(advanceConsumerDemand(starved, 0)).toEqual({
      industryId: 'sorting_hub',
      ticks: 0,
      consumed: {},
      demanded: {},
      batches: [],
      pausedTicks: 0,
    });
  });

  test('is deterministic, JSON-safe and reports growth and town supply metrics', () => {
    const initial = { bread: 4, goods: 3 };
    const a = createConsumerDemandState('market', initial);
    const b = createConsumerDemandState('market', initial);
    expect(a).toEqual(b);
    expect(JSON.parse(JSON.stringify(a))).toEqual(a);

    // Same deliveries and ticks give identical state and totals.
    for (const state of [a, b]) {
      deliverToConsumer(state, 'bread', 3);
      deliverToConsumer(state, 'goods', 2);
      deliverToConsumer(state, 'machinery', 1);
    }
    const aSum = advanceConsumerDemand(a, 3 * TICKS_PER_DAY);
    const bSum = advanceConsumerDemand(b, 3 * TICKS_PER_DAY);
    expect(aSum).toEqual(bSum);
    expect(a).toEqual(b);
    expect(aSum.consumed).toEqual({ bread: 6, goods: 3, machinery: 1 });

    // Save round-trip mid-run continues identically.
    const direct = createConsumerDemandState('power_plant', { coal: 7, fuel: 4 });
    const saved = createConsumerDemandState('power_plant', { coal: 7, fuel: 4 });
    advanceConsumerDemand(direct, 37);
    advanceConsumerDemand(saved, 37);
    const restored = JSON.parse(JSON.stringify(saved)) as ConsumerDemandState;
    expect(restored).toEqual(direct);
    expect(advanceConsumerDemand(restored, 83)).toEqual(advanceConsumerDemand(direct, 83));
    expect(restored).toEqual(direct);

    // Growth metrics: demand met and unmet per cargo.
    const fed = createConsumerDemandState('market', { bread: 4 });
    const twoDays = advanceConsumerDemand(fed, 2 * TICKS_PER_DAY);
    expect(twoDays.consumed).toEqual({ bread: 4 });
    expect(fed.consumed).toEqual({ bread: 4 });
    expect(fed.demanded).toEqual({ bread: 4_000_000, goods: 2_400_000, machinery: 1_800_000 });
    expect(consumerUnmetDemand(fed)).toEqual({ goods: 2_400_000, machinery: 1_800_000 });
    expect(consumerSatisfaction(fed)).toEqual({ bread: 1, goods: 0, machinery: 0 });
    expect(consumerUnmetDemand(createConsumerDemandState('market'))).toEqual({});
    expect(consumerSatisfaction(createConsumerDemandState('market'))).toEqual({});

    // Partial supply shows a satisfaction between 0 and 1.
    const partial = createConsumerDemandState('cold_store', { milk: 1 });
    advanceConsumerDemand(partial, 2 * TICKS_PER_DAY);
    expect(partial.consumed).toEqual({ milk: 1 });
    expect(partial.demanded.milk).toBe(3_000_000);
    expect(consumerUnmetDemand(partial)).toEqual({ milk: 2_000_000 });
    expect(consumerSatisfaction(partial).milk).toBeCloseTo(1 / 3, 10);

    // Town supply: only town demand cargos are accepted, with catalog growth weights.
    const town = createTownSupplyState();
    expect(town).toEqual({
      delivered: {},
      byCategory: { food: 0, goods: 0, fuel: 0, mail: 0 },
      growthPoints: 0,
    });
    deliverToTown(town, 'bread', 3);
    deliverToTown(town, 'milk', 2);
    deliverToTown(town, 'goods', 2);
    deliverToTown(town, 'fuel', 1);
    deliverToTown(town, 'mail', 2);
    deliverToTown(town, 'parcels', 1);
    deliverToTown(town, 'bread', 0);
    expect(town.delivered).toEqual({ bread: 3, milk: 2, goods: 2, fuel: 1, mail: 2, parcels: 1 });
    expect(town.byCategory).toEqual({ food: 5, goods: 2, fuel: 1, mail: 3 });
    // Food 1, goods 2, fuel 1 and mail 1 growth points per unit.
    expect(town.growthPoints).toBe(5 * 1 + 2 * 2 + 1 * 1 + 3 * 1);
    expect(JSON.parse(JSON.stringify(town))).toEqual(town);

    // Every town-demand cargo works and earns its catalog growth weight.
    for (const cargo of CARGO_BY_ID.values()) {
      const fresh = createTownSupplyState();
      if (cargo.townDemand === null) {
        expect(() => deliverToTown(fresh, cargo.id, 1)).toThrow('not accepted by towns');
        expect(fresh).toEqual(createTownSupplyState());
      } else {
        const weight = TOWN_DEMAND_TYPES.find((entry) => entry.category === cargo.townDemand)?.growthPerUnit ?? 0;
        expect(weight).toBeGreaterThan(0);
        deliverToTown(fresh, cargo.id, 2);
        expect(fresh.delivered[cargo.id]).toBe(2);
        expect(fresh.byCategory[cargo.townDemand]).toBe(2);
        expect(fresh.growthPoints).toBe(2 * weight);
      }
    }
    expect(getCargo('bread').townDemand).toBe('food');
    expect(() => deliverToTown(town, 'not_a_cargo', 1)).toThrow('Unknown cargo');
    expect(() => deliverToTown(town, 'bread', -1)).toThrow('whole number');
    expect(() => deliverToTown(town, 'bread', 1.5)).toThrow('whole number');
  });

  test('consumer demand exports are deterministic and JSON-safe at runtime', () => {
    for (const industry of CONSUMERS) {
      const perTick = consumerDemandPerTick(industry.id);
      expect(consumerDemandPerTick(industry.id)).toEqual(perTick);
      expect(JSON.parse(JSON.stringify(perTick))).toEqual(perTick);
      const recipes = consumerRecipesFor(industry.id);
      expect(recipes.length).toBeGreaterThan(0);
      for (const recipe of recipes) {
        for (const input of recipe.inputs) {
          expect(consumerAcceptsCargo(industry.id, input.cargoId)).toBe(true);
          expect(getCargo(input.cargoId).id).toBe(input.cargoId);
        }
      }
      const state = createConsumerDemandState(industry.id);
      expect(JSON.parse(JSON.stringify(state))).toEqual(state);
    }
    expect(totalConsumerDemandPerTick()).toEqual(totalConsumerDemandPerTick());
    expect(JSON.parse(JSON.stringify(totalConsumerDemandPerTick()))).toEqual(
      totalConsumerDemandPerTick(),
    );
  });
});

function recipeDemandScaled(recipe: ReturnType<typeof getRecipe>, amount: number): number {
  return (amount * progressPerTick(recipe)) / TICKS_PER_DAY;
}
