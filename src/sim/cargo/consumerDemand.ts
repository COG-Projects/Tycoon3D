// Consumer demand tracker for industry consumers and town supply.
// Plain TypeScript, no Three.js. All state is plain JSON data.
// Consumer recipes come from the canonical CRG-015 catalog only; callers never
// pass recipe data. Demand is fixed point at 1,000,000 units per cargo unit per tick.

import {
  CARGO_BY_ID,
  TOWN_DEMAND_TYPES,
  getCargo,
  type TownDemandCategory,
} from '../../data/cargo/catalog';
import {
  INDUSTRY_CATALOG,
  getIndustry,
  getRecipe,
  type RecipeDef,
  type RecipeIo,
} from '../../data/industries/catalog';
import {
  PROGRESS_PER_BATCH,
  RECIPE_RATE_SCALE,
  TICKS_PER_DAY,
  progressPerTick,
} from './recipes';

export type CargoCounts = Record<string, number>;

/** Most whole units of one cargo a consumer keeps in stock before it turns deliveries away. */
export const CONSUMER_STOCK_CAP = 10;

/** Fixed-point scale for demand: 1,000,000 means one whole cargo unit per tick. */
export const DEMAND_PER_TICK_SCALE = RECIPE_RATE_SCALE;

export interface ConsumerDemandState {
  industryId: string;
  /** Whole units of cargo on hand, keyed by cargo id. Each stays at or below CONSUMER_STOCK_CAP. */
  stock: CargoCounts;
  /** Fixed-point progress toward the next consumed batch, keyed by consumer recipe id. */
  progress: Record<string, number>;
  /** Whole units consumed so far, keyed by cargo id. */
  consumed: CargoCounts;
  /** Whole units accepted from deliveries so far, keyed by cargo id. */
  delivered: CargoCounts;
  /** Fixed-point cargo units demanded so far, keyed by cargo id (scale: DEMAND_PER_TICK_SCALE). */
  demanded: CargoCounts;
}

export interface ConsumerBatch {
  industryId: string;
  recipeId: string;
  inputs: readonly RecipeIo[];
}

export interface ConsumerDemandTick {
  industryId: string;
  /** Whole units consumed during this tick, keyed by cargo id. */
  consumed: CargoCounts;
  /** Fixed-point cargo units demanded during this tick, keyed by cargo id. */
  demanded: CargoCounts;
  /** Batches consumed during this tick. */
  batches: ConsumerBatch[];
  /** True when at least one consumer recipe paused because an input was missing. */
  paused: boolean;
}

export interface ConsumerDemandSummary {
  industryId: string;
  ticks: number;
  consumed: CargoCounts;
  demanded: CargoCounts;
  batches: ConsumerBatch[];
  /** Ticks in which at least one recipe was paused. */
  pausedTicks: number;
}

export interface ConsumerDelivery {
  accepted: number;
  rejected: number;
}

function addCounts(target: CargoCounts, source: CargoCounts): void {
  for (const [cargoId, amount] of Object.entries(source)) {
    target[cargoId] = (target[cargoId] ?? 0) + amount;
  }
}

/** Canonical consumer recipes for an industry, in catalog order. Empty for non-consumers. */
export function consumerRecipesFor(industryId: string): RecipeDef[] {
  const industry = getIndustry(industryId);
  if (industry.kind !== 'consumer') return [];
  return industry.recipeIds.map((recipeId) => getRecipe(recipeId));
}

/** Fixed-point cargo units a consumer recipe wants per tick, before input amounts. */
function recipeDemandPerTick(recipe: RecipeDef): number {
  return Math.round(progressPerTick(recipe) / TICKS_PER_DAY);
}

/**
 * Fixed-point cargo units this consumer wants per tick, keyed by cargo id.
 * A 2.0 per day recipe for bread gives 100,000 per tick (0.1 bread per tick).
 */
export function consumerDemandPerTick(industryId: string): CargoCounts {
  const demand: CargoCounts = {};
  for (const recipe of consumerRecipesFor(industryId)) {
    const step = recipeDemandPerTick(recipe);
    for (const io of recipe.inputs) {
      demand[io.cargoId] = (demand[io.cargoId] ?? 0) + io.amount * step;
    }
  }
  return demand;
}

/** Fixed-point cargo units demanded per tick by every consumer industry, summed by cargo. */
export function totalConsumerDemandPerTick(): CargoCounts {
  const totals: CargoCounts = {};
  for (const industry of INDUSTRY_CATALOG) {
    if (industry.kind !== 'consumer') continue;
    addCounts(totals, consumerDemandPerTick(industry.id));
  }
  return totals;
}

/** True when this consumer takes the cargo in one of its canonical recipes. */
export function consumerAcceptsCargo(industryId: string, cargoId: string): boolean {
  if (!CARGO_BY_ID.has(cargoId)) return false;
  return consumerRecipesFor(industryId).some((recipe) =>
    recipe.inputs.some((io) => io.cargoId === cargoId),
  );
}

/** Build demand state for one consumer industry. Stock is copied and checked. */
export function createConsumerDemandState(
  industryId: string,
  initialStock: CargoCounts = {},
): ConsumerDemandState {
  const industry = getIndustry(industryId);
  if (industry.kind !== 'consumer') {
    throw new Error(`Industry ${industryId} is not a consumer.`);
  }
  const recipes = consumerRecipesFor(industryId);
  const accepted = new Set(
    recipes.flatMap((recipe) => recipe.inputs.map((io) => io.cargoId)),
  );
  const stock: CargoCounts = {};
  for (const [cargoId, amount] of Object.entries(initialStock)) {
    if (!accepted.has(cargoId)) {
      throw new Error(`Consumer ${industryId} does not take cargo ${cargoId}.`);
    }
    if (!Number.isInteger(amount) || amount < 0) {
      throw new Error(`Stock for ${cargoId} must be a whole number of units that is zero or more.`);
    }
    if (amount > CONSUMER_STOCK_CAP) {
      throw new Error(`Stock for ${cargoId} is above the consumer stock cap of ${CONSUMER_STOCK_CAP}.`);
    }
    if (amount > 0) stock[cargoId] = amount;
  }
  const progress: Record<string, number> = {};
  for (const recipe of recipes) progress[recipe.id] = 0;
  return { industryId, stock, progress, consumed: {}, delivered: {}, demanded: {} };
}

/**
 * Deliver whole units of cargo to a consumer. Units over the stock cap are rejected.
 * Throws for bad amounts, unknown cargos or cargos this consumer does not take.
 */
export function deliverToConsumer(
  state: ConsumerDemandState,
  cargoId: string,
  amount: number,
): ConsumerDelivery {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error('Delivery amount must be a whole number that is zero or more.');
  }
  if (!CARGO_BY_ID.has(cargoId)) throw new Error(`Unknown cargo: ${cargoId}`);
  if (!consumerAcceptsCargo(state.industryId, cargoId)) {
    throw new Error(`Consumer ${state.industryId} does not take cargo ${cargoId}.`);
  }
  const room = Math.max(0, CONSUMER_STOCK_CAP - (state.stock[cargoId] ?? 0));
  const accepted = Math.min(amount, room);
  const rejected = amount - accepted;
  if (accepted > 0) {
    state.stock[cargoId] = (state.stock[cargoId] ?? 0) + accepted;
    state.delivered[cargoId] = (state.delivered[cargoId] ?? 0) + accepted;
  }
  return { accepted, rejected };
}

/**
 * Advance one consumer industry by one tick.
 * Demand accrues per tick for every canonical consumer recipe. A recipe pauses
 * at one full batch of progress when its input stock runs short, then resumes
 * as soon as a delivery arrives. Stock only falls when a whole batch is consumed.
 */
export function tickConsumerDemand(state: ConsumerDemandState): ConsumerDemandTick {
  const industry = getIndustry(state.industryId);
  if (industry.kind !== 'consumer') {
    throw new Error(`Industry ${state.industryId} is not a consumer.`);
  }
  const result: ConsumerDemandTick = {
    industryId: state.industryId,
    consumed: {},
    demanded: {},
    batches: [],
    paused: false,
  };

  for (const recipeId of industry.recipeIds) {
    const recipe = getRecipe(recipeId);
    // Accrue the fixed-point demand for this tick and expose it per cargo.
    const step = recipeDemandPerTick(recipe);
    for (const io of recipe.inputs) {
      const wanted = io.amount * step;
      state.demanded[io.cargoId] = (state.demanded[io.cargoId] ?? 0) + wanted;
      result.demanded[io.cargoId] = (result.demanded[io.cargoId] ?? 0) + wanted;
    }

    // Advance batch progress; a due batch consumes whole units when stock allows.
    let progress = (state.progress[recipe.id] ?? 0) + progressPerTick(recipe);
    while (progress >= PROGRESS_PER_BATCH) {
      const ready = recipe.inputs.every((io) => (state.stock[io.cargoId] ?? 0) >= io.amount);
      if (!ready) {
        progress = PROGRESS_PER_BATCH;
        result.paused = true;
        break;
      }
      for (const io of recipe.inputs) {
        const left = (state.stock[io.cargoId] ?? 0) - io.amount;
        if (left === 0) delete state.stock[io.cargoId];
        else state.stock[io.cargoId] = left;
        state.consumed[io.cargoId] = (state.consumed[io.cargoId] ?? 0) + io.amount;
        result.consumed[io.cargoId] = (result.consumed[io.cargoId] ?? 0) + io.amount;
      }
      result.batches.push({
        industryId: state.industryId,
        recipeId: recipe.id,
        inputs: recipe.inputs,
      });
      progress -= PROGRESS_PER_BATCH;
    }
    state.progress[recipe.id] = progress;
  }
  return result;
}

/** Advance one consumer by several ticks and return the combined totals. */
export function advanceConsumerDemand(state: ConsumerDemandState, ticks: number): ConsumerDemandSummary {
  if (!Number.isInteger(ticks) || ticks < 0) {
    throw new Error('Ticks must be a whole number that is zero or more.');
  }
  const summary: ConsumerDemandSummary = {
    industryId: state.industryId,
    ticks,
    consumed: {},
    demanded: {},
    batches: [],
    pausedTicks: 0,
  };
  for (let i = 0; i < ticks; i++) {
    const tick = tickConsumerDemand(state);
    addCounts(summary.consumed, tick.consumed);
    addCounts(summary.demanded, tick.demanded);
    summary.batches.push(...tick.batches);
    if (tick.paused) summary.pausedTicks++;
  }
  return summary;
}

/**
 * Fixed-point demand not yet met, keyed by cargo id.
 * Consumed units count at DEMAND_PER_TICK_SCALE per unit, so the result is the
 * gap between cumulative demand and cumulative supply.
 */
export function consumerUnmetDemand(state: ConsumerDemandState): CargoCounts {
  const unmet: CargoCounts = {};
  for (const [cargoId, demandedFixed] of Object.entries(state.demanded)) {
    const consumedFixed = (state.consumed[cargoId] ?? 0) * DEMAND_PER_TICK_SCALE;
    const gap = demandedFixed - consumedFixed;
    if (gap > 0) unmet[cargoId] = gap;
  }
  return unmet;
}

/** Share of cumulative demand met so far per cargo, from 0 to 1; 1 when no demand yet. */
export function consumerSatisfaction(state: ConsumerDemandState): CargoCounts {
  const satisfaction: CargoCounts = {};
  for (const [cargoId, demandedFixed] of Object.entries(state.demanded)) {
    if (demandedFixed <= 0) {
      satisfaction[cargoId] = 1;
      continue;
    }
    const consumedFixed = (state.consumed[cargoId] ?? 0) * DEMAND_PER_TICK_SCALE;
    satisfaction[cargoId] =
      consumedFixed >= demandedFixed ? 1 : consumedFixed / demandedFixed;
  }
  return satisfaction;
}

// --- Town supply tracking ---

export interface TownSupplyState {
  /** Whole units delivered to town stops, keyed by cargo id. */
  delivered: CargoCounts;
  /** Whole units delivered per town demand category. */
  byCategory: Record<TownDemandCategory, number>;
  /** Growth points earned from deliveries, using growthPerUnit from the catalog. */
  growthPoints: number;
}

export function createTownSupplyState(): TownSupplyState {
  return { delivered: {}, byCategory: { food: 0, goods: 0, fuel: 0, mail: 0 }, growthPoints: 0 };
}

/**
 * Deliver whole units of cargo to a town stop.
 * Only cargos with a townDemand category are accepted. Throws otherwise.
 */
export function deliverToTown(state: TownSupplyState, cargoId: string, amount: number): void {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error('Delivery amount must be a whole number that is zero or more.');
  }
  const cargo = getCargo(cargoId);
  if (cargo.townDemand === null) {
    throw new Error(`Cargo ${cargoId} is not accepted by towns.`);
  }
  const demand = TOWN_DEMAND_TYPES.find((entry) => entry.category === cargo.townDemand);
  if (!demand) throw new Error(`Unknown town demand category: ${cargo.townDemand}`);
  if (amount === 0) return;
  state.delivered[cargoId] = (state.delivered[cargoId] ?? 0) + amount;
  state.byCategory[cargo.townDemand] += amount;
  state.growthPoints += amount * demand.growthPerUnit;
}
