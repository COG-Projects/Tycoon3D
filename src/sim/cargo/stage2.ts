// Stage 2 cargo coverage helpers (CRG-002). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// The helpers read the accepted cargo, industry and recipe catalogs to prove that the
// expanded cargo roster is complete for the living network:
// - validateStage2CargoData checks the roster has at least 12 cargos, unique ids, the
//   allowed classes, at least 12 distinct pay rates, every shared age profile, valid age
//   values and values that match the cargo catalog.
// - stage2CargoRoute lists the recipes and industries that make and take one cargo, the
//   catalog chains that carry it, and its class, rate and age profile.
// - validateStage2ChainCoverage checks every cargo is produced by a recipe, consumed by
//   a recipe, and carried by a chain link from a producer industry to a consumer industry.
// - stage2CargoStats summarizes the roster counts by class, age profile and town demand.
//
// The helpers are pure: they never change the catalog or the roster, and they have no
// wall clock or unseeded random.

import {
  CARGO_AGE_PROFILES,
  CARGO_BY_ID,
  type CargoClass,
} from '../../data/cargo/catalog';
import {
  STAGE2_CARGO_CLASSES,
  STAGE2_CARGO_ROSTER,
  STAGE2_MIN_CARGO_TYPES,
  STAGE2_ROSTER_IDS,
  getStage2CargoData,
  type Stage2CargoData,
} from '../../data/cargo/stage2';
import type { CargoAgeProfileName, TownDemandCategory } from '../../data/cargo/types';
import {
  INDUSTRY_CATALOG,
  INDUSTRY_CHAINS,
  RECIPE_CATALOG,
  type RecipeDef,
} from '../../data/industries/catalog';

export interface Stage2CargoRoute {
  cargoId: string;
  cargoClass: CargoClass;
  payRatePerUnitPerTile: number;
  ageProfile: CargoAgeProfileName | null;
  townDemand: TownDemandCategory | null;
  /** Industry ids whose recipes make this cargo as an output or by-product. */
  producedBy: readonly string[];
  /** Industry ids whose recipes take this cargo as an input. */
  consumedBy: readonly string[];
  /** Recipe ids that make this cargo. */
  producerRecipes: readonly string[];
  /** Recipe ids that take this cargo as an input. */
  consumerRecipes: readonly string[];
  /** Catalog chain ids with a link for this cargo. */
  chains: readonly string[];
}

export interface Stage2CargoStats {
  cargoCount: number;
  classCounts: Record<CargoClass, number>;
  distinctRates: number;
  ageProfileCounts: Record<string, number>;
  townDemandCounts: Record<TownDemandCategory, number>;
  producedCargoCount: number;
  consumedCargoCount: number;
  chainCoveredCargoCount: number;
  chainsUsed: readonly string[];
}

function recipeMakesCargo(recipe: RecipeDef, cargoId: string): boolean {
  return [...recipe.outputs, ...recipe.byproducts].some((io) => io.cargoId === cargoId);
}

function recipeTakesCargo(recipe: RecipeDef, cargoId: string): boolean {
  return recipe.inputs.some((io) => io.cargoId === cargoId);
}

function recipesForCargo(cargoId: string, side: 'make' | 'take'): string[] {
  return RECIPE_CATALOG.filter((recipe) =>
    side === 'make' ? recipeMakesCargo(recipe, cargoId) : recipeTakesCargo(recipe, cargoId),
  ).map((recipe) => recipe.id);
}

function industriesForRecipes(recipeIds: readonly string[]): string[] {
  const wanted = new Set(recipeIds);
  return INDUSTRY_CATALOG.filter((industry) =>
    industry.recipeIds.some((recipeId) => wanted.has(recipeId)),
  ).map((industry) => industry.id);
}

function chainsForCargo(cargoId: string): string[] {
  return INDUSTRY_CHAINS.filter((chain) =>
    chain.links.some((link) => link.cargoId === cargoId),
  ).map((chain) => chain.id);
}

/** Supply, demand, chains and stats for one cargo. Throws for unknown ids. */
export function stage2CargoRoute(cargoId: string): Stage2CargoRoute {
  const cargo = getStage2CargoData(cargoId);
  const producerRecipes = recipesForCargo(cargo.id, 'make');
  const consumerRecipes = recipesForCargo(cargo.id, 'take');
  return {
    cargoId: cargo.id,
    cargoClass: cargo.cargoClass,
    payRatePerUnitPerTile: cargo.payRatePerUnitPerTile,
    ageProfile: cargo.ageProfile,
    townDemand: cargo.townDemand,
    producedBy: industriesForRecipes(producerRecipes),
    consumedBy: industriesForRecipes(consumerRecipes),
    producerRecipes,
    consumerRecipes,
    chains: chainsForCargo(cargo.id),
  };
}

/** Routes for every Stage 2 cargo, in catalog order. */
export const STAGE2_CARGO_ROUTES: readonly Stage2CargoRoute[] = STAGE2_CARGO_ROSTER.map((cargo) =>
  stage2CargoRoute(cargo.id),
);

/** Whole-roster counts used by the Stage 2 tests and summary UI. */
export function stage2CargoStats(
  roster: readonly Stage2CargoData[] = STAGE2_CARGO_ROSTER,
  routes: readonly Stage2CargoRoute[] = STAGE2_CARGO_ROUTES,
): Stage2CargoStats {
  const classCounts = {
    general: 0,
    bulk: 0,
    liquid: 0,
    chilled: 0,
    heavy: 0,
    mail: 0,
  } as Record<CargoClass, number>;
  const ageProfileCounts: Record<string, number> = {};
  const townDemandCounts = { food: 0, goods: 0, fuel: 0, mail: 0 } as Record<
    TownDemandCategory,
    number
  >;
  const rates = new Set<number>();
  for (const cargo of roster) {
    classCounts[cargo.cargoClass] += 1;
    const profile = cargo.ageProfile ?? 'custom';
    ageProfileCounts[profile] = (ageProfileCounts[profile] ?? 0) + 1;
    if (cargo.townDemand !== null) townDemandCounts[cargo.townDemand] += 1;
    rates.add(cargo.payRatePerUnitPerTile);
  }
  const chainsUsed = new Set<string>();
  for (const route of routes) {
    for (const chain of route.chains) chainsUsed.add(chain);
  }
  return {
    cargoCount: roster.length,
    classCounts,
    distinctRates: rates.size,
    ageProfileCounts,
    townDemandCounts,
    producedCargoCount: routes.filter((route) => route.producedBy.length > 0).length,
    consumedCargoCount: routes.filter((route) => route.consumedBy.length > 0).length,
    chainCoveredCargoCount: routes.filter((route) => route.chains.length > 0).length,
    chainsUsed: [...chainsUsed].sort(),
  };
}

function profileMatches(cargo: Stage2CargoData): boolean {
  const profile = cargo.ageProfile;
  if (profile === null) return false;
  const shared = CARGO_AGE_PROFILES[profile as keyof typeof CARGO_AGE_PROFILES];
  if (!shared) return false;
  return (
    shared.freshDays === cargo.age.freshDays &&
    shared.decayPerDay === cargo.age.decayPerDay &&
    shared.spoilDays === cargo.age.spoilDays
  );
}

/**
 * Validate the Stage 2 cargo roster data. Returns one message per problem, or an empty
 * list when the roster has at least 12 cargos with unique ids, all six classes, at least
 * 12 distinct pay rates, every shared age profile and values that match the catalog.
 */
export function validateStage2CargoData(
  roster: readonly Stage2CargoData[] = STAGE2_CARGO_ROSTER,
): string[] {
  const errors: string[] = [];
  if (!Array.isArray(roster)) return ['Stage 2 cargo roster must be a list.'];
  if (roster.length < STAGE2_MIN_CARGO_TYPES) {
    errors.push(
      `Stage 2 needs at least ${STAGE2_MIN_CARGO_TYPES} cargo types, got ${roster.length}.`,
    );
  }
  const ids = new Set<string>();
  const rates = new Set<number>();
  const profiles = new Set<string>();
  const classes = new Set<CargoClass>();

  for (const cargo of roster) {
    if (!cargo || typeof cargo !== 'object') {
      errors.push('Stage 2 cargo entry must be an object.');
      continue;
    }
    if (typeof cargo.id !== 'string' || cargo.id.length === 0) {
      errors.push('Stage 2 cargo id is required.');
      continue;
    }
    if (ids.has(cargo.id)) errors.push(`Duplicate Stage 2 cargo id: ${cargo.id}.`);
    ids.add(cargo.id);
    const catalog = CARGO_BY_ID.get(cargo.id);
    if (!catalog) {
      errors.push(`Unknown cargo: ${cargo.id}.`);
      continue;
    }
    if (!STAGE2_CARGO_CLASSES.includes(cargo.cargoClass)) {
      errors.push(`Cargo ${cargo.id} has an unknown cargo class: ${String(cargo.cargoClass)}.`);
    }
    classes.add(cargo.cargoClass);
    if (
      typeof cargo.payRatePerUnitPerTile !== 'number' ||
      !Number.isFinite(cargo.payRatePerUnitPerTile) ||
      cargo.payRatePerUnitPerTile <= 0
    ) {
      errors.push(`Cargo ${cargo.id} needs a positive pay rate.`);
    } else {
      rates.add(cargo.payRatePerUnitPerTile);
    }
    if (!cargo.age || typeof cargo.age !== 'object') {
      errors.push(`Cargo ${cargo.id} needs an age profile.`);
    } else {
      const { freshDays, decayPerDay, spoilDays } = cargo.age;
      if (!Number.isInteger(freshDays) || freshDays < 0) {
        errors.push(`Cargo ${cargo.id} freshDays must be a whole number that is zero or more.`);
      }
      if (!(decayPerDay > 0 && decayPerDay <= 1)) {
        errors.push(`Cargo ${cargo.id} decayPerDay must be above zero and at most 1.`);
      }
      if (!Number.isInteger(spoilDays) || spoilDays <= freshDays) {
        errors.push(`Cargo ${cargo.id} spoilDays must be greater than freshDays.`);
      }
      if (!profileMatches(cargo)) {
        errors.push(`Cargo ${cargo.id} ageProfile must match a shared age profile.`);
      }
      profiles.add(`${freshDays}|${decayPerDay}|${spoilDays}`);
    }
    if (
      cargo.name !== catalog.name ||
      cargo.cargoClass !== catalog.cargoClass ||
      cargo.payRatePerUnitPerTile !== catalog.payRatePerUnitPerTile ||
      cargo.townDemand !== catalog.townDemand ||
      cargo.age.freshDays !== catalog.age.freshDays ||
      cargo.age.decayPerDay !== catalog.age.decayPerDay ||
      cargo.age.spoilDays !== catalog.age.spoilDays
    ) {
      errors.push(`Cargo ${cargo.id} does not match the cargo catalog.`);
    }
  }

  for (const cargoClass of STAGE2_CARGO_CLASSES) {
    if (!classes.has(cargoClass)) {
      errors.push(`Stage 2 cargo needs a ${cargoClass} cargo.`);
    }
  }
  if (rates.size < STAGE2_MIN_CARGO_TYPES) {
    errors.push(
      `Stage 2 cargo needs at least ${STAGE2_MIN_CARGO_TYPES} distinct pay rates, got ${rates.size}.`,
    );
  }
  const sharedProfileCount = Object.keys(CARGO_AGE_PROFILES).length;
  if (profiles.size < sharedProfileCount) {
    errors.push(
      `Stage 2 cargo needs ${sharedProfileCount} distinct age profiles, got ${profiles.size}.`,
    );
  }
  return errors;
}

/**
 * Validate production, consumption and chain coverage for a list of cargo ids.
 * Every cargo must be made by a recipe, taken by a recipe, carried by a catalog chain,
 * and have at least one chain link whose source industry makes it and destination
 * industry takes it.
 */
export function validateStage2ChainCoverage(
  cargoIds: readonly string[] = STAGE2_ROSTER_IDS,
): string[] {
  const errors: string[] = [];
  if (!Array.isArray(cargoIds)) return ['Cargo ids must be a list.'];
  for (const cargoId of cargoIds) {
    if (!CARGO_BY_ID.has(cargoId)) {
      errors.push(`Unknown cargo: ${String(cargoId)}.`);
      continue;
    }
    const route = stage2CargoRoute(cargoId);
    if (route.producedBy.length === 0 || route.producerRecipes.length === 0) {
      errors.push(`Cargo ${cargoId} is not produced by any industry.`);
    }
    if (route.consumedBy.length === 0 || route.consumerRecipes.length === 0) {
      errors.push(`Cargo ${cargoId} is not consumed by any industry.`);
    }
    if (route.chains.length === 0) {
      errors.push(`Cargo ${cargoId} is not covered by any industry chain.`);
      continue;
    }
    const validLink = INDUSTRY_CHAINS.some((chain) =>
      chain.links.some(
        (link) =>
          link.cargoId === cargoId &&
          route.producedBy.includes(link.from) &&
          route.consumedBy.includes(link.to),
      ),
    );
    if (!validLink) {
      errors.push(
        `Cargo ${cargoId} has no chain link from a producer industry to a consumer industry.`,
      );
    }
  }
  return errors;
}
