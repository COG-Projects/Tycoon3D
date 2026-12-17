// World wiring for the industry stock and production simulation (CRG-011).
// Plain TypeScript, no Three.js.
//
// GameState carries the production world maps for the live game: state.recipes
// (producers and processors) and state.consumerDemand (consumers), both part of the v9
// save (CRG-021), plus the seeded RNG state (FND-005). This module binds the pure
// production simulation (src/sim/cargo/production.ts) to a GameState:
// - ensureProductionWorld fills missing runtime entries from the legacy single-view
//   industry stock and creates the seeded RNG state from the game seed when it is missing;
// - advanceWorldProduction, deliverWorldCargo, takeWorldCargo and worldProductionStock run
//   the production rules on the live state;
// - saveWorldProduction and loadWorldProduction copy the production state and the seeded
//   RNG state in and out as a versioned plain JSON save.
// The legacy single-view IndustryState.stock/inputStock fields stay with the core tick
// until a wiring card adopts this module.

import { getIndustry } from '../../data/industries/catalog';
import {
  advanceProduction,
  deliverCargoToIndustry,
  loadProduction,
  productionStock,
  saveProduction,
  takeIndustryStock,
  type IndustryDelivery,
  type ProductionSave,
  type ProductionTickResult,
  type ProductionWorld,
  type StockWithdrawal,
} from '../cargo/production';
import type { ConsumerDemandState } from '../cargo/consumerDemand';
import { createIndustryRuntimeState } from '../cargo/runtime';
import type { RecipeRuntimeState } from '../cargo/recipes';
import { createRngState, isRngState } from '../rng';
import type { GameState } from '../types';

/**
 * Return the production world bound to a GameState.
 * Existing recipe and consumer demand state is kept as is. Missing entries for the live
 * industries are built from the legacy stock pair, and a missing or invalid seeded RNG
 * state is created from the game seed. The returned world shares the state's maps and
 * RNG object, so production changes apply to the state directly.
 */
export function ensureProductionWorld(state: GameState): ProductionWorld {
  let rng = state.rngState;
  if (!isRngState(rng)) {
    rng = createRngState(state.seed);
    state.rngState = rng;
  }
  if (!state.recipes) state.recipes = {};
  if (!state.consumerDemand) state.consumerDemand = {};
  const industries = Array.isArray(state.industries) ? state.industries : [];
  for (const ind of industries) {
    const industry = getIndustry(ind.typeId);
    if (state.recipes[ind.typeId] !== undefined) continue;
    if (state.consumerDemand[ind.typeId] !== undefined) continue;
    const runtime = createIndustryRuntimeState(
      ind.typeId,
      ind.stock ?? 0,
      ind.inputStock ?? 0,
    );
    if (industry.kind === 'consumer') {
      state.consumerDemand[ind.typeId] = runtime as ConsumerDemandState;
    } else {
      state.recipes[ind.typeId] = runtime as RecipeRuntimeState;
    }
  }
  return { rng, recipes: state.recipes, consumerDemand: state.consumerDemand };
}

/** Advance industry production on a GameState by a whole number of ticks. */
export function advanceWorldProduction(state: GameState, ticks = 1): ProductionTickResult {
  return advanceProduction(ensureProductionWorld(state), ticks);
}

/** Deliver cargo to an industry on a GameState and return accepted and rejected units. */
export function deliverWorldCargo(
  state: GameState,
  typeId: string,
  cargoId: string,
  amount: number,
): IndustryDelivery {
  return deliverCargoToIndustry(ensureProductionWorld(state), typeId, cargoId, amount);
}

/** Take cargo out of an industry store on a GameState. */
export function takeWorldCargo(
  state: GameState,
  typeId: string,
  cargoId: string,
  amount: number,
): StockWithdrawal {
  return takeIndustryStock(ensureProductionWorld(state), typeId, cargoId, amount);
}

/** Whole units of one cargo on hand at an industry on a GameState. */
export function worldProductionStock(state: GameState, typeId: string, cargoId: string): number {
  return productionStock(ensureProductionWorld(state), typeId, cargoId);
}

/** Save the production state and seeded RNG state of a GameState as plain JSON. */
export function saveWorldProduction(state: GameState): ProductionSave {
  return saveProduction(ensureProductionWorld(state));
}

/**
 * Load a production save into a GameState, replacing its recipe and consumer demand maps
 * and seeded RNG state. Returns the loaded production world bound to the state.
 */
export function loadWorldProduction(state: GameState, raw: unknown): ProductionWorld {
  const world = loadProduction(raw);
  state.recipes = world.recipes;
  state.consumerDemand = world.consumerDemand;
  state.rngState = world.rng;
  return world;
}
