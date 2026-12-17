import { CARGO_BY_ID } from '../../data/cargo/catalog';
import { getIndustry, getRecipe, type IndustryTypeDef } from '../../data/industries/catalog';
import { getIndustryType } from '../../data/industries';
import { SAVE_VERSION } from '../simulation';
import {
  CONSUMER_STOCK_CAP,
  consumerRecipesFor,
  type ConsumerDemandState,
} from '../cargo/consumerDemand';
import { PROGRESS_PER_BATCH, type RecipeRuntimeState } from '../cargo/recipes';
import { createIndustryRuntimeState } from '../cargo/runtime';
import type { GameState } from '../types';
import { isFiniteNumber, isInt, isRecord, type SaveRecord } from './schema';
import { validateV8GameState } from './v8';

// v8 -> v9: add recipe runtime state for producers/processors and consumer demand state for
// consumers, keyed by industry type id, initialized from the legacy stock pair.

function runtimeMapsFromLegacy(data: SaveRecord): {
  recipes: Record<string, RecipeRuntimeState>;
  consumerDemand: Record<string, ConsumerDemandState>;
} {
  const recipes: Record<string, RecipeRuntimeState> = {};
  const consumerDemand: Record<string, ConsumerDemandState> = {};
  const industries = Array.isArray(data.industries) ? data.industries : [];
  for (const raw of industries) {
    if (!isRecord(raw) || typeof raw.typeId !== 'string') continue;
    const typeId = raw.typeId;
    if (recipes[typeId] || consumerDemand[typeId]) continue;
    let kind: string;
    try {
      kind = getIndustryType(typeId).kind;
    } catch {
      continue;
    }
    const stock = isFiniteNumber(raw.stock) ? raw.stock : 0;
    const inputStock = isFiniteNumber(raw.inputStock) ? raw.inputStock : 0;
    let runtime: RecipeRuntimeState | ConsumerDemandState;
    try {
      runtime = createIndustryRuntimeState(typeId, stock, inputStock);
    } catch {
      continue;
    }
    if (kind === 'consumer') consumerDemand[typeId] = runtime as ConsumerDemandState;
    else recipes[typeId] = runtime as RecipeRuntimeState;
  }
  return { recipes, consumerDemand };
}

export function migrateV8ToV9(data: unknown): SaveRecord {
  if (!isRecord(data)) throw new Error('v8 save must be an object.');
  const runtime = runtimeMapsFromLegacy(data);
  return {
    ...data,
    version: SAVE_VERSION,
    recipes: runtime.recipes,
    consumerDemand: runtime.consumerDemand,
  };
}

function isNonNegativeInt(v: unknown): v is number {
  return isInt(v) && v >= 0;
}

function cargoSets(industry: IndustryTypeDef): { inputs: Set<string>; outputs: Set<string> } {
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

function isWholeCargoCounts(
  v: unknown,
  allowed: ReadonlySet<string>,
  max?: number,
): v is Record<string, number> {
  if (!isRecord(v)) return false;
  for (const [cargoId, amount] of Object.entries(v)) {
    if (!CARGO_BY_ID.has(cargoId) || !allowed.has(cargoId)) return false;
    if (!isNonNegativeInt(amount)) return false;
    if (max !== undefined && amount > max) return false;
  }
  return true;
}

function isRecipeProgress(v: unknown, recipeIds: readonly string[]): boolean {
  if (!isRecord(v)) return false;
  const keys = Object.keys(v);
  if (keys.length !== recipeIds.length) return false;
  for (const recipeId of recipeIds) {
    if (!Object.prototype.hasOwnProperty.call(v, recipeId)) return false;
    const progress = v[recipeId];
    if (!isNonNegativeInt(progress) || progress > PROGRESS_PER_BATCH) return false;
  }
  return true;
}

function isRecipeRuntimeState(
  key: string,
  v: unknown,
  industry: IndustryTypeDef,
): v is RecipeRuntimeState {
  if (!isRecord(v)) return false;
  if (v.industryId !== key) return false;
  if (!isRecord(v.stock)) return false;
  const { inputs, outputs } = cargoSets(industry);
  const allowed = new Set<string>([...inputs, ...outputs]);
  for (const [cargoId, amount] of Object.entries(v.stock)) {
    if (!CARGO_BY_ID.has(cargoId) || !allowed.has(cargoId)) return false;
    if (!isNonNegativeInt(amount)) return false;
    const isInput = inputs.has(cargoId);
    const isOutput = outputs.has(cargoId);
    const cap =
      isInput && isOutput
        ? Math.max(industry.storage.inputCap, industry.storage.outputCap)
        : isInput
          ? industry.storage.inputCap
          : industry.storage.outputCap;
    if (amount > cap) return false;
  }
  return isRecipeProgress(v.progress, industry.recipeIds);
}

function isConsumerDemandState(
  key: string,
  v: unknown,
  industry: IndustryTypeDef,
): v is ConsumerDemandState {
  if (!isRecord(v)) return false;
  if (v.industryId !== key) return false;
  if (industry.kind !== 'consumer') return false;
  const recipes = consumerRecipesFor(key);
  const accepted = new Set(recipes.flatMap((recipe) => recipe.inputs.map((io) => io.cargoId)));
  if (!isWholeCargoCounts(v.stock, accepted, CONSUMER_STOCK_CAP)) return false;
  if (!isWholeCargoCounts(v.consumed, accepted)) return false;
  if (!isWholeCargoCounts(v.delivered, accepted)) return false;
  if (!isWholeCargoCounts(v.demanded, accepted)) return false;
  return isRecipeProgress(v.progress, industry.recipeIds);
}

// Validation of the current v9 save shape: all v8 fields plus recipe and demand runtime state.
export function validateV9GameState(data: unknown): GameState | null {
  const base = validateV8GameState(data);
  if (!base || !isRecord(data)) return null;
  const recipes = data.recipes;
  const consumerDemand = data.consumerDemand;
  if (!isRecord(recipes) || !isRecord(consumerDemand)) return null;

  const requiredRecipes = new Set<string>();
  const requiredDemand = new Set<string>();
  for (const ind of base.industries) {
    const industry = getIndustry(ind.typeId);
    if (industry.kind === 'consumer') requiredDemand.add(ind.typeId);
    else requiredRecipes.add(ind.typeId);
  }

  const recipeKeys = Object.keys(recipes);
  if (recipeKeys.length !== requiredRecipes.size) return null;
  for (const typeId of requiredRecipes) {
    if (!Object.prototype.hasOwnProperty.call(recipes, typeId)) return null;
    if (!isRecipeRuntimeState(typeId, recipes[typeId], getIndustry(typeId))) return null;
  }
  if (recipeKeys.some((key) => !requiredRecipes.has(key))) return null;

  const demandKeys = Object.keys(consumerDemand);
  if (demandKeys.length !== requiredDemand.size) return null;
  for (const typeId of requiredDemand) {
    if (!Object.prototype.hasOwnProperty.call(consumerDemand, typeId)) return null;
    if (!isConsumerDemandState(typeId, consumerDemand[typeId], getIndustry(typeId))) return null;
  }
  if (demandKeys.some((key) => !requiredDemand.has(key))) return null;

  return base;
}
