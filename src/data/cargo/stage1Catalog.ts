// Stage 1 cargo catalog: the 13 Stage 1 additions beyond the six live routes.
// These entries already exist in the accepted CRG-015 cargo catalog
// (src/data/cargo/catalog.ts), which stays the single source of truth for stats.
// This module exposes the Stage 1 set and its supply, demand and chain routes.
// It adds no new cargo ids and does not edit catalog.ts. Use CARGO_CATALOG for
// the full roster, including the live entries. Plain TypeScript data: no Three.js.

import { CARGO_BY_ID, type CargoTypeDef } from './catalog';
import {
  INDUSTRY_CATALOG,
  INDUSTRY_CHAINS,
  RECIPE_CATALOG,
  getRecipe,
  type RecipeDef,
} from '../industries/catalog';

/** The six cargo types already live in the game through src/data/cargoTypes.ts. */
export const LIVE_CARGO_IDS = ['grain', 'flour', 'bread', 'logs', 'planks', 'furniture'] as const;

/** Stage 1 cargo entries beyond the live routes, in cargo catalog order. */
export const STAGE1_NEW_CARGO_IDS = [
  'milk',
  'stone',
  'iron_ore',
  'coal',
  'steel',
  'machinery',
  'goods',
  'crude_oil',
  'fuel',
  'chemicals',
  'medicine',
  'mail',
  'parcels',
] as const;

export type Stage1CargoId = (typeof STAGE1_NEW_CARGO_IDS)[number];

function requireCatalogCargo(id: string): CargoTypeDef {
  const cargo = CARGO_BY_ID.get(id);
  if (!cargo) throw new Error(`Stage 1 cargo is not in the cargo catalog: ${id}`);
  return cargo;
}

/** Stage 1 cargo entries with payment rate, cargo class, town demand and age profile. */
export const STAGE1_CARGO_CATALOG: readonly CargoTypeDef[] = STAGE1_NEW_CARGO_IDS.map(requireCatalogCargo);

export const STAGE1_CARGO_BY_ID: ReadonlyMap<string, CargoTypeDef> = new Map(
  STAGE1_CARGO_CATALOG.map((cargo): [string, CargoTypeDef] => [cargo.id, cargo]),
);

/** Look up one Stage 1 cargo entry. Throws for live or unknown cargos. */
export function getStage1Cargo(id: string): CargoTypeDef {
  const cargo = STAGE1_CARGO_BY_ID.get(id);
  if (!cargo) throw new Error(`Unknown Stage 1 cargo: ${id}`);
  return cargo;
}

/** Where one Stage 1 cargo is made, who buys it, and which chains carry it. */
export interface Stage1CargoRoute {
  cargoId: string;
  /** Industry ids whose recipes make this cargo as an output or by-product. */
  producedBy: readonly string[];
  /** Industry ids whose recipes take this cargo as an input. */
  consumedBy: readonly string[];
  /** Recipe ids that make this cargo. */
  producerRecipes: readonly string[];
  /** Recipe ids that take this cargo as an input. */
  consumerRecipes: readonly string[];
  /** Chain ids with a handoff link for this cargo. */
  chains: readonly string[];
}

function recipeTouchesCargo(recipe: RecipeDef, cargoId: string, side: 'input' | 'output'): boolean {
  if (side === 'input') return recipe.inputs.some((io) => io.cargoId === cargoId);
  return [...recipe.outputs, ...recipe.byproducts].some((io) => io.cargoId === cargoId);
}

function recipesForCargo(cargoId: string, side: 'input' | 'output'): string[] {
  return RECIPE_CATALOG.filter((recipe) => recipeTouchesCargo(recipe, cargoId, side)).map(
    (recipe) => recipe.id,
  );
}

function industriesForCargo(cargoId: string, side: 'input' | 'output'): string[] {
  return INDUSTRY_CATALOG.filter((industry) =>
    industry.recipeIds.some((recipeId) =>
      recipeTouchesCargo(getRecipe(recipeId), cargoId, side),
    ),
  ).map((industry) => industry.id);
}

/** Supply, demand and chains for one Stage 1 cargo entry. Throws for other ids. */
export function stage1CargoRoute(cargoId: string): Stage1CargoRoute {
  const cargo = getStage1Cargo(cargoId);
  return {
    cargoId: cargo.id,
    producedBy: industriesForCargo(cargo.id, 'output'),
    consumedBy: industriesForCargo(cargo.id, 'input'),
    producerRecipes: recipesForCargo(cargo.id, 'output'),
    consumerRecipes: recipesForCargo(cargo.id, 'input'),
    chains: INDUSTRY_CHAINS.filter((chain) =>
      chain.links.some((link) => link.cargoId === cargo.id),
    ).map((chain) => chain.id),
  };
}

/** True when a Stage 1 cargo is made by a recipe, bought by an industry and carried by a chain. */
export function isStage1CargoPlayable(cargoId: string): boolean {
  if (!STAGE1_CARGO_BY_ID.has(cargoId)) return false;
  const route = stage1CargoRoute(cargoId);
  return route.producedBy.length > 0 && route.consumedBy.length > 0 && route.chains.length > 0;
}

/** Routes for every Stage 1 cargo entry, in cargo catalog order. */
export const STAGE1_CARGO_ROUTES: readonly Stage1CargoRoute[] = STAGE1_CARGO_CATALOG.map((cargo) =>
  stage1CargoRoute(cargo.id),
);
