// Simulation wiring for recipe runtime state (CRG-004) and consumer demand state (CRG-016).
// Plain TypeScript, no Three.js. Runtime state is keyed by live industry type id and lives on
// GameState so it saves with the game. Legacy IndustryState.stock/inputStock stay intact for
// the single input/output view and existing simulation rules.

import { getIndustryType } from '../../data/industries';
import {
  inputCargosForIndustry,
  outputCargosForIndustry,
} from '../../data/industries/catalog';
import type { GameState, IndustryState } from '../types';
import {
  CONSUMER_STOCK_CAP,
  consumerAcceptsCargo,
  createConsumerDemandState,
  deliverToConsumer,
  tickConsumerDemand,
  type ConsumerDemandState,
} from './consumerDemand';
import {
  createRecipeState,
  productionRecipesFor,
  tickRecipeState,
  type RecipeRuntimeState,
  type StockMap,
} from './recipes';

export interface IndustryRuntimeMaps {
  recipes: Record<string, RecipeRuntimeState>;
  consumerDemand: Record<string, ConsumerDemandState>;
}

export interface RuntimeDelivery {
  accepted: number;
  rejected: number;
}

const STOCK_EPSILON = 1e-9;

/** Whole units present in a legacy fractional stock value, never more than the value. */
export function wholeUnitsFromLegacyStock(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value + STOCK_EPSILON);
}

/** Build the runtime state for one industry type from its legacy stock fields. */
export function createIndustryRuntimeState(
  typeId: string,
  legacyStock = 0,
  legacyInputStock = 0,
): RecipeRuntimeState | ConsumerDemandState {
  const type = getIndustryType(typeId);
  if (type.kind === 'consumer') return createConsumerDemandState(typeId);

  const initialStock: StockMap = {};
  if (type.outputCargoId) {
    const amount = wholeUnitsFromLegacyStock(legacyStock);
    if (amount > 0) initialStock[type.outputCargoId] = Math.min(amount, type.maxStock);
  }
  if (type.inputCargoId) {
    const amount = wholeUnitsFromLegacyStock(legacyInputStock);
    if (amount > 0) initialStock[type.inputCargoId] = Math.min(amount, type.inputCap);
  }
  return createRecipeState(typeId, initialStock);
}

/** Build runtime maps with one entry per distinct industry type in the state. */
export function createIndustryRuntimeMaps(industries: readonly IndustryState[]): IndustryRuntimeMaps {
  const recipes: Record<string, RecipeRuntimeState> = {};
  const consumerDemand: Record<string, ConsumerDemandState> = {};
  for (const ind of industries) {
    if (recipes[ind.typeId] || consumerDemand[ind.typeId]) continue;
    const type = getIndustryType(ind.typeId);
    const runtime = createIndustryRuntimeState(ind.typeId, ind.stock, ind.inputStock);
    if (type.kind === 'consumer') {
      consumerDemand[ind.typeId] = runtime as ConsumerDemandState;
    } else {
      recipes[ind.typeId] = runtime as RecipeRuntimeState;
    }
  }
  return { recipes, consumerDemand };
}

/** Advance every recipe and consumer demand state by one tick. Deterministic key order. */
export function tickIndustryRuntime(state: GameState): void {
  const recipes = state.recipes ?? {};
  for (const typeId of Object.keys(recipes).sort()) {
    const runtime = recipes[typeId];
    if (runtime) tickRecipeState(runtime);
  }
  const demand = state.consumerDemand ?? {};
  for (const typeId of Object.keys(demand).sort()) {
    const runtime = demand[typeId];
    if (runtime) tickConsumerDemand(runtime);
  }
}

/** True when a production recipe of this industry takes the cargo as an input. */
export function productionAcceptsCargo(typeId: string, cargoId: string): boolean {
  const type = getIndustryType(typeId);
  if (type.kind === 'consumer') return false;
  return productionRecipesFor(typeId).some((recipe) =>
    recipe.inputs.some((io) => io.cargoId === cargoId),
  );
}

/** True when the recipe or consumer demand engine accepts this cargo at the industry. */
export function runtimeAcceptsCargo(typeId: string, cargoId: string): boolean {
  const type = getIndustryType(typeId);
  if (type.kind === 'consumer') return consumerAcceptsCargo(typeId, cargoId);
  return productionAcceptsCargo(typeId, cargoId);
}

/** Cargo ids a live stop can take from a vehicle, from its canonical recipes. */
export function runtimeInputCargos(typeId: string): string[] {
  return inputCargosForIndustry(typeId);
}

/** Cargo ids a live stop can supply from its recipe store: outputs and by-products. */
export function runtimeOutputCargos(typeId: string): string[] {
  const type = getIndustryType(typeId);
  if (type.kind === 'consumer') return [];
  return outputCargosForIndustry(typeId);
}

/** Whole units of one cargo in an industry's runtime store. 0 when none. */
export function runtimeStock(state: GameState, typeId: string, cargoId: string): number {
  const type = getIndustryType(typeId);
  if (type.kind === 'consumer') {
    return state.consumerDemand?.[typeId]?.stock[cargoId] ?? 0;
  }
  return state.recipes?.[typeId]?.stock[cargoId] ?? 0;
}

/** Whole units of room left in the runtime store for one accepted cargo. 0 when not accepted. */
export function runtimeRoom(state: GameState, typeId: string, cargoId: string): number {
  if (!runtimeAcceptsCargo(typeId, cargoId)) return 0;
  const type = getIndustryType(typeId);
  const cap = type.kind === 'consumer' ? CONSUMER_STOCK_CAP : type.inputCap;
  return Math.max(0, cap - runtimeStock(state, typeId, cargoId));
}

/** Whole units on hand at a linked stop's industry, from recipe outputs and by-products. */
export interface StationRecipeSupply {
  cargoId: string;
  amount: number;
}

/** Live stop supply for one truck stop: all whole recipe outputs and by-products on hand. */
export function stationRecipeSupply(state: GameState, stationId: number): StationRecipeSupply[] {
  const station = state.stations?.find((entry) => entry.id === stationId);
  if (!station || station.industryId === null) return [];
  const industry = state.industries?.find((entry) => entry.id === station.industryId);
  if (!industry) return [];
  const type = getIndustryType(industry.typeId);
  if (type.kind === 'consumer') return [];
  const runtime = state.recipes?.[industry.typeId];
  if (!runtime) return [];
  const supply: StationRecipeSupply[] = [];
  for (const cargoId of runtimeOutputCargos(industry.typeId)) {
    const amount = wholeUnitsFromLegacyStock(runtime.stock[cargoId] ?? 0);
    if (amount > 0) supply.push({ cargoId, amount });
  }
  return supply;
}

/**
 * Take whole units of a production output or by-product out of recipe stock.
 * Returns the units actually taken, never more than the stock on hand.
 */
export function takeProductionOutput(
  state: GameState,
  typeId: string,
  cargoId: string,
  amount: number,
): number {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error('Withdrawal amount must be a whole number that is zero or more.');
  }
  if (amount === 0) return 0;
  const runtime = state.recipes?.[typeId];
  if (!runtime) return 0;
  const available = runtime.stock[cargoId] ?? 0;
  const taken = Math.min(available, amount);
  if (taken > 0) {
    const remaining = available - taken;
    if (remaining === 0) delete runtime.stock[cargoId];
    else runtime.stock[cargoId] = remaining;
  }
  return taken;
}

/**
 * Record a truck delivery into recipe or consumer demand runtime state. Units over the
 * input cap or consumer stock cap are rejected. Does not touch legacy industry fields.
 */
export function recordRuntimeDelivery(
  state: GameState,
  typeId: string,
  cargoId: string,
  amount: number,
): RuntimeDelivery {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error('Delivery amount must be a whole number that is zero or more.');
  }
  if (amount === 0) return { accepted: 0, rejected: 0 };
  const type = getIndustryType(typeId);
  if (type.kind === 'consumer') {
    const demand = state.consumerDemand?.[typeId];
    if (!demand || !consumerAcceptsCargo(typeId, cargoId)) {
      return { accepted: 0, rejected: amount };
    }
    return deliverToConsumer(demand, cargoId, amount);
  }

  const recipes = state.recipes?.[typeId];
  if (!recipes || !productionAcceptsCargo(typeId, cargoId)) {
    return { accepted: 0, rejected: amount };
  }
  const room = Math.max(0, type.inputCap - (recipes.stock[cargoId] ?? 0));
  const accepted = Math.min(amount, room);
  if (accepted > 0) {
    recipes.stock[cargoId] = (recipes.stock[cargoId] ?? 0) + accepted;
  }
  return { accepted, rejected: amount - accepted };
}

