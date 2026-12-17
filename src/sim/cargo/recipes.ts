// Pure recipe engine for industries. Plain TypeScript, no Three.js.
// It turns the industry catalog recipes into deterministic production:
// inputs are consumed, outputs and optional by-products are made, and a recipe
// pauses when an input is missing or its output store is full.
// Game logic owns what happens around it (deliveries, demand, events, saves).
// Consumer recipes (town demand) are not run here; CRG-012 uses the same
// fixed-point scale through progressPerTick so every catalog rate shares one unit.

import { CARGO_BY_ID } from '../../data/cargo/catalog';
import {
  getIndustry,
  getRecipe,
  type IndustryTypeDef,
  type RecipeDef,
  type RecipeIo,
} from '../../data/industries/catalog';
import { SETTINGS } from '../../data/settings';

// Fixed-point progress units added per tick for a recipe that makes 1 batch per day.
// All catalog rates have at most two decimals, so one million units keeps
// per-tick progress exact with integers.
export const RECIPE_RATE_SCALE = 1_000_000;

/** Simulation ticks in one game day. */
export const TICKS_PER_DAY = SETTINGS.ticksPerDay;

/** Fixed-point progress that equals one finished batch. */
export const PROGRESS_PER_BATCH = RECIPE_RATE_SCALE * TICKS_PER_DAY;

/** Cargo units keyed by cargo id. */
export type StockMap = Record<string, number>;

export interface RecipeRuntimeState {
  industryId: string;
  /** Cargo units on hand. Inputs and outputs share this store. */
  stock: StockMap;
  /** Fixed-point progress toward the next batch, keyed by production recipe id. */
  progress: Record<string, number>;
}

/** One batch completed by a recipe. */
export interface RecipeBatch {
  industryId: string;
  recipeId: string;
  inputs: readonly RecipeIo[];
  outputs: readonly RecipeIo[];
  byproducts: readonly RecipeIo[];
}

function isProductionKind(kind: IndustryTypeDef['kind']): boolean {
  return kind === 'producer' || kind === 'processor';
}

/**
 * Fixed-point progress a recipe adds in one simulation tick.
 * Also usable for consumer daily demand in CRG-012: a 1.5 per day recipe adds
 * 1,500,000 units per tick, so 30,000,000 units per day.
 */
export function progressPerTick(recipe: RecipeDef): number {
  return Math.round(recipe.batchesPerDay * RECIPE_RATE_SCALE);
}

/** Production recipes (producer and processor kinds) for an industry, in catalog order. */
export function productionRecipesFor(industryId: string): RecipeDef[] {
  const industry = getIndustry(industryId);
  if (!isProductionKind(industry.kind)) return [];
  return industry.recipeIds.map((recipeId) => getRecipe(recipeId));
}

/** Build the runtime state for one industry. Stock is copied and checked. */
export function createRecipeState(industryId: string, initialStock: StockMap = {}): RecipeRuntimeState {
  const industry = getIndustry(industryId);
  const stock: StockMap = {};
  for (const [cargoId, amount] of Object.entries(initialStock)) {
    if (!CARGO_BY_ID.has(cargoId)) throw new Error(`Unknown cargo: ${cargoId}`);
    if (!Number.isInteger(amount) || amount < 0) {
      throw new Error(`Stock for ${cargoId} must be a whole number of units that is zero or more.`);
    }
    if (amount > 0) stock[cargoId] = amount;
  }
  const progress: Record<string, number> = {};
  if (isProductionKind(industry.kind)) {
    for (const recipeId of industry.recipeIds) progress[recipeId] = 0;
  }
  return { industryId, stock, progress };
}

function hasInputs(state: RecipeRuntimeState, recipe: RecipeDef): boolean {
  for (const io of recipe.inputs) {
    if ((state.stock[io.cargoId] ?? 0) < io.amount) return false;
  }
  return true;
}

function outputsFit(industry: IndustryTypeDef, state: RecipeRuntimeState, recipe: RecipeDef): boolean {
  const needed: StockMap = {};
  for (const io of [...recipe.outputs, ...recipe.byproducts]) {
    needed[io.cargoId] = (needed[io.cargoId] ?? 0) + io.amount;
  }
  for (const [cargoId, amount] of Object.entries(needed)) {
    if ((state.stock[cargoId] ?? 0) + amount > industry.storage.outputCap) return false;
  }
  return true;
}

/** Canonical catalog recipe for an id this industry owns, or null. */
function catalogRecipeFor(state: RecipeRuntimeState, recipeId: string): RecipeDef | null {
  const industry = getIndustry(state.industryId);
  if (!isProductionKind(industry.kind) || !industry.recipeIds.includes(recipeId)) return null;
  return getRecipe(recipeId);
}

function canRunCanonical(industry: IndustryTypeDef, state: RecipeRuntimeState, recipe: RecipeDef): boolean {
  return hasInputs(state, recipe) && outputsFit(industry, state, recipe);
}

/**
 * True when the industry owns the recipe and can run one full batch right now.
 * The catalog recipe for recipe.id is always used, never caller-supplied fields.
 */
export function canRunRecipe(state: RecipeRuntimeState, recipe: RecipeDef): boolean {
  const canonical = catalogRecipeFor(state, recipe.id);
  if (!canonical) return false;
  return canRunCanonical(getIndustry(state.industryId), state, canonical);
}

function addStock(state: RecipeRuntimeState, cargoId: string, delta: number): void {
  const next = (state.stock[cargoId] ?? 0) + delta;
  if (next === 0) delete state.stock[cargoId];
  else state.stock[cargoId] = next;
}

/**
 * Run one batch of a recipe now: consume all inputs, then add all outputs and by-products.
 * Uses the catalog recipe for recipe.id, so a forged recipe object cannot change stock.
 * Throws and changes nothing when the recipe cannot run for this state.
 */
export function runRecipe(state: RecipeRuntimeState, recipe: RecipeDef): RecipeBatch {
  const canonical = catalogRecipeFor(state, recipe.id);
  if (!canonical) {
    throw new Error(`Recipe ${recipe.id} cannot run for industry ${state.industryId}.`);
  }
  const industry = getIndustry(state.industryId);
  if (!canRunCanonical(industry, state, canonical)) {
    throw new Error(`Recipe ${recipe.id} cannot run for industry ${state.industryId}.`);
  }
  for (const io of canonical.inputs) addStock(state, io.cargoId, -io.amount);
  for (const io of canonical.outputs) addStock(state, io.cargoId, io.amount);
  for (const io of canonical.byproducts) addStock(state, io.cargoId, io.amount);
  return {
    industryId: state.industryId,
    recipeId: canonical.id,
    inputs: canonical.inputs,
    outputs: canonical.outputs,
    byproducts: canonical.byproducts,
  };
}

/**
 * Advance an industry by one simulation tick.
 * Returns the batches that finished during this tick.
 * A recipe that is missing inputs or has no room for its outputs holds at one
 * full batch of progress. It resumes as soon as the player delivers the missing
 * cargo or takes cargo away.
 */
export function tickRecipeState(state: RecipeRuntimeState): RecipeBatch[] {
  const industry = getIndustry(state.industryId);
  if (!isProductionKind(industry.kind)) return [];
  const completed: RecipeBatch[] = [];
  for (const recipe of productionRecipesFor(state.industryId)) {
    let progress = (state.progress[recipe.id] ?? 0) + progressPerTick(recipe);
    while (progress >= PROGRESS_PER_BATCH) {
      if (!canRunRecipe(state, recipe)) {
        progress = PROGRESS_PER_BATCH;
        break;
      }
      completed.push(runRecipe(state, recipe));
      progress -= PROGRESS_PER_BATCH;
    }
    state.progress[recipe.id] = progress;
  }
  return completed;
}

/** Advance an industry by several simulation ticks and return every batch made. */
export function advanceRecipeState(state: RecipeRuntimeState, ticks: number): RecipeBatch[] {
  if (!Number.isInteger(ticks) || ticks < 0) {
    throw new Error('Ticks must be a whole number that is zero or more.');
  }
  const completed: RecipeBatch[] = [];
  for (let tick = 0; tick < ticks; tick++) {
    for (const batch of tickRecipeState(state)) completed.push(batch);
  }
  return completed;
}
