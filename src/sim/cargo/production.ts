// Industry stock and production simulation (CRG-011). Plain TypeScript, no Three.js.
// All state is plain JSON data.
//
// A production world holds one runtime state per industry type id:
// - producers and processors use the CRG-004 fixed-point recipe engine (multi-input
//   recipes, outputs, by-products and output storage caps);
// - consumers use the CRG-016 consumer demand tracker (compatible cargo only, a stock
//   cap and daily consumption).
//
// Producers make stock at their catalog rate per day up to the output storage cap.
// Processors turn inputs into outputs when every input is on hand and all outputs fit.
// Missing inputs or a full output store pause a recipe at one full batch of progress,
// and it resumes when cargo arrives or stock leaves. Consumers accept compatible cargo
// up to CONSUMER_STOCK_CAP and consume it as demand accrues. No money changes here;
// delivery payment is CRG-010.
//
// Production runs on the seeded RNG (FND-005). A world created with a seed starts every
// production recipe at a seeded point in its batch cycle (progress 0 to one batch - 1)
// and keeps that RNG state in its save. Base production after that is deterministic from
// the catalog, so the same seed and the same actions always give the same stock. All
// random numbers come from src/sim/rng.ts; this module never calls Math.random().

import { CARGO_BY_ID } from '../../data/cargo/catalog';
import { getIndustry, getRecipe, type IndustryTypeDef } from '../../data/industries/catalog';
import { createRngState, isRngState, nextInt, type RngState } from '../rng';
import type { GameState } from '../types';
import {
  CONSUMER_STOCK_CAP,
  consumerAcceptsCargo,
  consumerRecipesFor,
  createConsumerDemandState,
  deliverToConsumer,
  tickConsumerDemand,
  type CargoCounts,
  type ConsumerDemandState,
} from './consumerDemand';
import {
  PROGRESS_PER_BATCH,
  TICKS_PER_DAY,
  createRecipeState,
  productionRecipesFor,
  tickRecipeState,
  type RecipeBatch,
  type RecipeRuntimeState,
  type StockMap,
} from './recipes';

/** Save shape version for a saved production world. Not the game save version. */
export const PRODUCTION_SAVE_VERSION = 1;

/** One production simulation: recipe states for producers/processors and demand for consumers. */
export interface ProductionWorld {
  /** Seeded RNG state (FND-005), saved with the production world. */
  rng: RngState;
  /** Producer and processor recipe state, keyed by industry type id. */
  recipes: Record<string, RecipeRuntimeState>;
  /** Consumer demand state, keyed by industry type id. */
  consumerDemand: Record<string, ConsumerDemandState>;
}

/** One industry to create in a new production world. */
export interface ProductionIndustrySeed {
  typeId: string;
  /** Whole cargo units on hand before the first tick, keyed by cargo id. */
  stock?: StockMap;
}

export interface CreateProductionOptions {
  /**
   * Seed for the production RNG. When set, each production recipe starts at a seeded
   * point in its batch cycle. When omitted, every recipe starts at progress 0.
   */
  seed?: number;
}

/** Result of delivering cargo to an industry. */
export interface IndustryDelivery {
  accepted: number;
  rejected: number;
}

/** Result of taking cargo out of an industry store. */
export interface StockWithdrawal {
  /** Whole units taken out. */
  taken: number;
  /** Whole units left in the store after the withdrawal. */
  remaining: number;
}

/** Result of advancing a production world by one or more ticks. */
export interface ProductionTickResult {
  ticks: number;
  /** Production batches completed, in tick, industry and recipe order. */
  batches: RecipeBatch[];
  /** Whole cargo units produced (outputs and by-products), summed by industry type id. */
  produced: Record<string, CargoCounts>;
  /** Total whole cargo units produced (outputs and by-products). */
  producedUnits: number;
  /** Whole cargo units consumed by consumers, summed by industry type id. */
  consumed: Record<string, CargoCounts>;
  /** Total whole cargo units consumed by consumers. */
  consumedUnits: number;
  /** Industry type ids whose consumer recipes paused on missing input at least once. */
  paused: string[];
}

/** Versioned plain JSON save of a production world. */
export interface ProductionSave {
  version: typeof PRODUCTION_SAVE_VERSION;
  rng: RngState;
  recipes: Record<string, RecipeRuntimeState>;
  consumerDemand: Record<string, ConsumerDemandState>;
}

interface CargoRoles {
  inputs: Set<string>;
  outputs: Set<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function lexicalCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cargoRolesFor(industry: IndustryTypeDef): CargoRoles {
  const inputs = new Set<string>();
  const outputs = new Set<string>();
  for (const recipeId of industry.recipeIds) {
    const recipe = getRecipe(recipeId);
    for (const io of recipe.inputs) inputs.add(io.cargoId);
    for (const io of recipe.outputs) outputs.add(io.cargoId);
    for (const io of recipe.byproducts) outputs.add(io.cargoId);
  }
  return { inputs, outputs };
}

/** Most units of one cargo a producer or processor store holds, or null when it cannot hold it. */
function producerCargoCap(industry: IndustryTypeDef, roles: CargoRoles, cargoId: string): number | null {
  if (!CARGO_BY_ID.has(cargoId)) return null;
  const isInput = roles.inputs.has(cargoId);
  const isOutput = roles.outputs.has(cargoId);
  if (isInput && isOutput) {
    return Math.max(industry.storage.inputCap, industry.storage.outputCap);
  }
  if (isInput) return industry.storage.inputCap;
  if (isOutput) return industry.storage.outputCap;
  return null;
}

/** Check and copy a stock map. Zero entries are dropped, so a clean map holds whole units above 0. */
function cleanStockMap(
  raw: unknown,
  label: string,
  resolveCap: (cargoId: string) => number | null,
): StockMap {
  if (!isRecord(raw)) throw new Error(`${label} stock must be an object.`);
  const stock: StockMap = {};
  for (const [cargoId, amount] of Object.entries(raw)) {
    if (!CARGO_BY_ID.has(cargoId)) throw new Error(`${label} has unknown cargo: ${cargoId}.`);
    if (!isNonNegativeInt(amount)) {
      throw new Error(`${label} stock for ${cargoId} must be a whole number that is zero or more.`);
    }
    const cap = resolveCap(cargoId);
    if (cap === null) throw new Error(`${label} does not store cargo ${cargoId}.`);
    if (amount > cap) {
      throw new Error(`${label} stock for ${cargoId} is above its cap of ${cap}.`);
    }
    if (amount > 0) stock[cargoId] = amount;
  }
  return stock;
}

function cleanConsumerCounts(
  raw: unknown,
  label: string,
  accepted: ReadonlySet<string>,
  max?: number,
): CargoCounts {
  if (!isRecord(raw)) throw new Error(`${label} must be an object.`);
  const counts: CargoCounts = {};
  for (const [cargoId, amount] of Object.entries(raw)) {
    if (!CARGO_BY_ID.has(cargoId) || !accepted.has(cargoId)) {
      throw new Error(`${label} has cargo this consumer does not take: ${cargoId}.`);
    }
    if (!isNonNegativeInt(amount)) {
      throw new Error(`${label} for ${cargoId} must be a whole number that is zero or more.`);
    }
    if (max !== undefined && amount > max) {
      throw new Error(`${label} for ${cargoId} is above the cap of ${max}.`);
    }
    if (amount > 0) counts[cargoId] = amount;
  }
  return counts;
}

// rng.ts draws only read and write state.rngState, so a minimal host lets a standalone
// production world use the shared seeded RNG without a full GameState.
function rngHost(rng: RngState): GameState {
  return { seed: rng.seed, rngState: rng } as unknown as GameState;
}

function industryStateFor(
  world: ProductionWorld,
  typeId: string,
): {
  industry: IndustryTypeDef;
  state: RecipeRuntimeState | ConsumerDemandState;
  isConsumer: boolean;
} {
  const industry = getIndustry(typeId);
  if (industry.kind === 'consumer') {
    const state = world.consumerDemand[typeId];
    if (!state) throw new Error(`Production world has no consumer industry: ${typeId}.`);
    return { industry, state, isConsumer: true };
  }
  const state = world.recipes[typeId];
  if (!state) throw new Error(`Production world has no producing industry: ${typeId}.`);
  return { industry, state, isConsumer: false };
}

/**
 * Create a production world for a list of industries.
 * Producers and processors get recipe state at their catalog caps; consumers get demand
 * state with CONSUMER_STOCK_CAP. A numeric seed makes the world start each production
 * recipe at a seeded point in its batch cycle using the shared FND-005 RNG.
 */
export function createProductionWorld(
  industries: readonly ProductionIndustrySeed[],
  options: CreateProductionOptions = {},
): ProductionWorld {
  if (!Array.isArray(industries)) throw new Error('Production industries must be a list.');
  if (
    options.seed !== undefined &&
    (typeof options.seed !== 'number' || !Number.isFinite(options.seed))
  ) {
    throw new Error('Production seed must be a finite number.');
  }
  const sorted = [...industries].sort((a, b) => lexicalCompare(a.typeId, b.typeId));
  const seen = new Set<string>();
  const recipes: Record<string, RecipeRuntimeState> = {};
  const consumerDemand: Record<string, ConsumerDemandState> = {};

  for (const seedEntry of sorted) {
    if (!isRecord(seedEntry) || typeof seedEntry.typeId !== 'string') {
      throw new Error('Each production industry seed needs a typeId.');
    }
    const typeId = seedEntry.typeId;
    if (seen.has(typeId)) throw new Error(`Production industry type is repeated: ${typeId}.`);
    seen.add(typeId);
    const industry = getIndustry(typeId);
    const rawStock: unknown = seedEntry.stock === undefined ? {} : seedEntry.stock;
    if (industry.kind === 'consumer') {
      const accepted = new Set(
        consumerRecipesFor(typeId).flatMap((recipe) => recipe.inputs.map((io) => io.cargoId)),
      );
      const stock = cleanStockMap(rawStock, `Consumer ${typeId}`, (cargoId) =>
        accepted.has(cargoId) ? CONSUMER_STOCK_CAP : null,
      );
      consumerDemand[typeId] = createConsumerDemandState(typeId, stock);
    } else {
      const roles = cargoRolesFor(industry);
      const stock = cleanStockMap(rawStock, `Industry ${typeId}`, (cargoId) =>
        producerCargoCap(industry, roles, cargoId),
      );
      const runtime = createRecipeState(typeId, stock);
      recipes[typeId] = runtime;
    }
  }

  const rng = createRngState(options.seed ?? 0);
  if (options.seed !== undefined) {
    for (const typeId of Object.keys(recipes).sort(lexicalCompare)) {
      const runtime = recipes[typeId];
      if (!runtime) continue;
      for (const recipe of productionRecipesFor(typeId)) {
        runtime.progress[recipe.id] = nextInt(rngHost(rng), PROGRESS_PER_BATCH);
      }
    }
  }
  return { rng, recipes, consumerDemand };
}

/**
 * Advance a production world by a whole number of simulation ticks.
 * Producers and processors run their recipes; consumers accrue demand and consume stock.
 * The returned summary lists finished batches and the cargo produced and consumed.
 */
export function advanceProduction(world: ProductionWorld, ticks = 1): ProductionTickResult {
  if (!isRecord(world)) throw new Error('Production world is missing.');
  if (!isNonNegativeInt(ticks)) {
    throw new Error('Production ticks must be a whole number that is zero or more.');
  }
  const result: ProductionTickResult = {
    ticks,
    batches: [],
    produced: {},
    producedUnits: 0,
    consumed: {},
    consumedUnits: 0,
    paused: [],
  };
  if (ticks === 0) return result;
  if (!isRecord(world.recipes)) throw new Error('Production world recipes must be an object.');
  if (!isRecord(world.consumerDemand)) {
    throw new Error('Production world consumerDemand must be an object.');
  }
  const recipeIds = Object.keys(world.recipes).sort(lexicalCompare);
  const consumerIds = Object.keys(world.consumerDemand).sort(lexicalCompare);
  const paused = new Set<string>();

  for (let tick = 0; tick < ticks; tick++) {
    for (const typeId of recipeIds) {
      const runtime = world.recipes[typeId];
      if (!runtime) continue;
      for (const batch of tickRecipeState(runtime)) {
        result.batches.push(batch);
        const counts = result.produced[typeId] ?? (result.produced[typeId] = {});
        for (const io of [...batch.outputs, ...batch.byproducts]) {
          counts[io.cargoId] = (counts[io.cargoId] ?? 0) + io.amount;
          result.producedUnits += io.amount;
        }
      }
    }
    for (const typeId of consumerIds) {
      const runtime = world.consumerDemand[typeId];
      if (!runtime) continue;
      const demand = tickConsumerDemand(runtime);
      for (const [cargoId, amount] of Object.entries(demand.consumed)) {
        const counts = result.consumed[typeId] ?? (result.consumed[typeId] = {});
        counts[cargoId] = (counts[cargoId] ?? 0) + amount;
        result.consumedUnits += amount;
      }
      if (demand.paused && !paused.has(typeId)) {
        paused.add(typeId);
        result.paused.push(typeId);
      }
    }
  }
  return result;
}

/** Advance a production world by whole game days (TICKS_PER_DAY ticks each). */
export function advanceProductionDays(world: ProductionWorld, days = 1): ProductionTickResult {
  if (!isNonNegativeInt(days)) {
    throw new Error('Production days must be a whole number that is zero or more.');
  }
  return advanceProduction(world, days * TICKS_PER_DAY);
}

/** Whole units of one cargo on hand at an industry. 0 when none. */
export function productionStock(world: ProductionWorld, typeId: string, cargoId: string): number {
  if (!CARGO_BY_ID.has(cargoId)) throw new Error(`Unknown cargo: ${cargoId}.`);
  const { state } = industryStateFor(world, typeId);
  return state.stock[cargoId] ?? 0;
}

/**
 * Deliver whole units of cargo to an industry.
 * A consumer accepts only cargos of its canonical recipes, up to CONSUMER_STOCK_CAP.
 * A processor accepts only recipe input cargos, up to its input storage cap per cargo.
 * A producer accepts nothing. Other cargos are rejected, not stored.
 */
export function deliverCargoToIndustry(
  world: ProductionWorld,
  typeId: string,
  cargoId: string,
  amount: number,
): IndustryDelivery {
  if (!isNonNegativeInt(amount)) {
    throw new Error('Delivery amount must be a whole number that is zero or more.');
  }
  const { industry, state, isConsumer } = industryStateFor(world, typeId);
  if (amount === 0) return { accepted: 0, rejected: 0 };
  if (!CARGO_BY_ID.has(cargoId)) return { accepted: 0, rejected: amount };
  if (isConsumer) {
    if (!consumerAcceptsCargo(typeId, cargoId)) return { accepted: 0, rejected: amount };
    return deliverToConsumer(state as ConsumerDemandState, cargoId, amount);
  }
  const takes = productionRecipesFor(typeId).some((recipe) =>
    recipe.inputs.some((io) => io.cargoId === cargoId),
  );
  if (!takes) return { accepted: 0, rejected: amount };
  const runtime = state as RecipeRuntimeState;
  const room = Math.max(0, industry.storage.inputCap - (runtime.stock[cargoId] ?? 0));
  const accepted = Math.min(amount, room);
  if (accepted > 0) runtime.stock[cargoId] = (runtime.stock[cargoId] ?? 0) + accepted;
  return { accepted, rejected: amount - accepted };
}

/**
 * Take whole units of cargo out of an industry store, for example to load a truck.
 * Takes at most the stock on hand and returns what was taken and what is left.
 */
export function takeIndustryStock(
  world: ProductionWorld,
  typeId: string,
  cargoId: string,
  amount: number,
): StockWithdrawal {
  if (!isNonNegativeInt(amount)) {
    throw new Error('Withdrawal amount must be a whole number that is zero or more.');
  }
  if (!CARGO_BY_ID.has(cargoId)) throw new Error(`Unknown cargo: ${cargoId}.`);
  const { state } = industryStateFor(world, typeId);
  const available = state.stock[cargoId] ?? 0;
  const taken = Math.min(amount, available);
  const remaining = available - taken;
  if (taken > 0) {
    if (remaining === 0) delete state.stock[cargoId];
    else state.stock[cargoId] = remaining;
  }
  return { taken, remaining };
}

function parseProgress(
  raw: unknown,
  recipeIds: readonly string[],
  label: string,
  prefix: string,
): Record<string, number> {
  if (!isRecord(raw)) throw new Error(`${prefix} ${label} progress must be an object.`);
  if (Object.keys(raw).length !== recipeIds.length) {
    throw new Error(
      `${prefix} ${label} progress must hold exactly ${recipeIds.length} recipe entries.`,
    );
  }
  const progress: Record<string, number> = {};
  for (const recipeId of recipeIds) {
    if (!Object.prototype.hasOwnProperty.call(raw, recipeId)) {
      throw new Error(`${prefix} ${label} progress is missing recipe ${recipeId}.`);
    }
    const value = raw[recipeId];
    if (!isNonNegativeInt(value) || value > PROGRESS_PER_BATCH) {
      throw new Error(
        `${prefix} ${label} progress for ${recipeId} must be a whole number from 0 to ${PROGRESS_PER_BATCH}.`,
      );
    }
    progress[recipeId] = value;
  }
  return progress;
}

function parseRecipeState(
  typeId: string,
  industry: IndustryTypeDef,
  raw: unknown,
  prefix: string,
): RecipeRuntimeState {
  const label = `industry ${typeId}`;
  if (!isRecord(raw)) throw new Error(`${prefix} ${label} state must be an object.`);
  if (raw.industryId !== typeId) {
    throw new Error(`${prefix} ${label} industryId must be ${typeId}.`);
  }
  const roles = cargoRolesFor(industry);
  const stock = cleanStockMap(raw.stock, `${prefix} ${label}`, (cargoId) =>
    producerCargoCap(industry, roles, cargoId),
  );
  const progress = parseProgress(raw.progress, industry.recipeIds, label, prefix);
  return { industryId: typeId, stock, progress };
}

function parseConsumerState(
  typeId: string,
  industry: IndustryTypeDef,
  raw: unknown,
  prefix: string,
): ConsumerDemandState {
  const label = `consumer ${typeId}`;
  if (!isRecord(raw)) throw new Error(`${prefix} ${label} state must be an object.`);
  if (raw.industryId !== typeId) {
    throw new Error(`${prefix} ${label} industryId must be ${typeId}.`);
  }
  const accepted = new Set(
    consumerRecipesFor(typeId).flatMap((recipe) => recipe.inputs.map((io) => io.cargoId)),
  );
  const stock = cleanConsumerCounts(raw.stock, `${prefix} ${label} stock`, accepted, CONSUMER_STOCK_CAP);
  const consumed = cleanConsumerCounts(raw.consumed, `${prefix} ${label} consumed`, accepted);
  const delivered = cleanConsumerCounts(raw.delivered, `${prefix} ${label} delivered`, accepted);
  const demanded = cleanConsumerCounts(raw.demanded, `${prefix} ${label} demanded`, accepted);
  const progress = parseProgress(raw.progress, industry.recipeIds, label, prefix);
  return { industryId: typeId, stock, progress, consumed, delivered, demanded };
}

function parseProductionSave(raw: unknown, prefix: string): ProductionWorld {
  if (!isRecord(raw)) throw new Error(`${prefix} must be an object.`);
  if (raw.version !== PRODUCTION_SAVE_VERSION) {
    throw new Error(`${prefix} has unsupported version: ${String(raw.version)}.`);
  }
  if (!isRngState(raw.rng)) throw new Error(`${prefix} needs a valid seeded RNG state.`);
  const rng: RngState = { seed: raw.rng.seed, state: raw.rng.state, draws: raw.rng.draws };
  if (!isRecord(raw.recipes)) throw new Error(`${prefix} recipes must be an object.`);
  if (!isRecord(raw.consumerDemand)) throw new Error(`${prefix} consumerDemand must be an object.`);
  const rawRecipes = raw.recipes;
  const rawDemand = raw.consumerDemand;

  const typeIds = new Set([...Object.keys(rawRecipes), ...Object.keys(rawDemand)]);
  const recipes: Record<string, RecipeRuntimeState> = {};
  const consumerDemand: Record<string, ConsumerDemandState> = {};
  for (const typeId of [...typeIds].sort(lexicalCompare)) {
    let industry: IndustryTypeDef;
    try {
      industry = getIndustry(typeId);
    } catch {
      throw new Error(`${prefix} has unknown industry type: ${typeId}.`);
    }
    if (industry.kind === 'consumer') {
      if (Object.prototype.hasOwnProperty.call(rawRecipes, typeId)) {
        throw new Error(`${prefix} puts consumer ${typeId} in recipes.`);
      }
      consumerDemand[typeId] = parseConsumerState(typeId, industry, rawDemand[typeId], prefix);
    } else {
      if (Object.prototype.hasOwnProperty.call(rawDemand, typeId)) {
        throw new Error(`${prefix} puts ${industry.kind} ${typeId} in consumerDemand.`);
      }
      recipes[typeId] = parseRecipeState(typeId, industry, rawRecipes[typeId], prefix);
    }
  }
  return { rng, recipes, consumerDemand };
}

/**
 * Save a production world as a versioned plain JSON object with a deep copy of its
 * state and seeded RNG state. Throws a clear error when the world state is invalid.
 */
export function saveProduction(world: ProductionWorld): ProductionSave {
  if (!isRecord(world)) throw new Error('Cannot save production world: it must be an object.');
  const raw = {
    version: PRODUCTION_SAVE_VERSION,
    rng: world.rng,
    recipes: world.recipes,
    consumerDemand: world.consumerDemand,
  };
  const clean = parseProductionSave(raw, 'Cannot save production world');
  return {
    version: PRODUCTION_SAVE_VERSION,
    rng: clean.rng,
    recipes: clean.recipes,
    consumerDemand: clean.consumerDemand,
  };
}

/**
 * Load a production world from a versioned save object. Checks the version, the seeded
 * RNG state, every industry type, stock cap, recipe progress and consumer count.
 * Returns fresh objects that share nothing with the input.
 */
export function loadProduction(raw: unknown): ProductionWorld {
  return parseProductionSave(raw, 'Invalid production save');
}
