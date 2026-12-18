// Stage 2 industry data: the expanded industry roster (CRG-003) built from the accepted
// industry catalog (src/data/industries/catalog.ts), which stays the single source of truth
// for every industry value. This module adds no second industry list. Plain TypeScript data:
// no Three.js.

import {
  INDUSTRY_CATALOG,
  INDUSTRY_CHAINS,
  getIndustry,
  getRecipe,
  type IndustryChainDef,
  type IndustryKind,
  type IndustryLandscape,
  type IndustryModelId,
  type IndustryTypeDef,
} from './catalog';
import {
  STAGE2_INDUSTRY_KINDS,
  STAGE2_INDUSTRY_LANDSCAPES,
  STAGE2_MIN_INDUSTRY_TYPES,
  type Stage2IndustryData,
} from './types';

export * from './types';

/** Stage 2 needs at least this many industry types. */
export { STAGE2_MIN_INDUSTRY_TYPES };

/** Every Stage 2 industry id, in catalog order. */
export const STAGE2_INDUSTRY_ROSTER_IDS: readonly string[] = Object.freeze(
  INDUSTRY_CATALOG.map((industry) => industry.id),
);

/** Every industry kind in the Stage 2 roster. */
export const STAGE2_INDUSTRY_KINDS_LIST: readonly IndustryKind[] = Object.freeze([
  ...STAGE2_INDUSTRY_KINDS,
]);

/** Every landscape requested by the Stage 2 roster. */
export const STAGE2_INDUSTRY_LANDSCAPES_LIST: readonly IndustryLandscape[] = Object.freeze([
  ...STAGE2_INDUSTRY_LANDSCAPES,
]);

/** Every industry model id used by the Stage 2 roster. */
export const STAGE2_INDUSTRY_MODEL_IDS: readonly IndustryModelId[] = Object.freeze(
  [...new Set(INDUSTRY_CATALOG.map((industry) => industry.model))],
);

/** One Stage 2 industry entry, copied from the catalog and frozen. */
export function toStage2IndustryData(industry: IndustryTypeDef): Stage2IndustryData {
  return Object.freeze({
    ...industry,
    recipeIds: Object.freeze([...industry.recipeIds]),
    footprint: Object.freeze(industry.footprint.map((offset) => Object.freeze([...offset]) as readonly [number, number])),
    storage: Object.freeze({ ...industry.storage }),
    placement: Object.freeze({ ...industry.placement }),
  });
}

/** Stage 2 industry data for every catalog industry, in catalog order. */
export const STAGE2_INDUSTRY_ROSTER: readonly Stage2IndustryData[] = Object.freeze(
  INDUSTRY_CATALOG.map(toStage2IndustryData),
);

export const STAGE2_INDUSTRY_BY_ID: ReadonlyMap<string, Stage2IndustryData> = new Map(
  STAGE2_INDUSTRY_ROSTER.map((industry): [string, Stage2IndustryData] => [industry.id, industry]),
);

/** Look up one Stage 2 industry entry. Throws for unknown ids. */
export function getStage2IndustryData(id: string): Stage2IndustryData {
  const industry = STAGE2_INDUSTRY_BY_ID.get(id);
  if (!industry) throw new Error(`Unknown Stage 2 industry: ${id}`);
  return industry;
}

/** Stage 2 industries of one kind, in catalog order. */
export function stage2IndustriesInKind(kind: IndustryKind): Stage2IndustryData[] {
  return STAGE2_INDUSTRY_ROSTER.filter((industry) => industry.kind === kind);
}

/** Stage 2 industries that request one landscape, in catalog order. */
export function stage2IndustriesForLandscape(landscape: IndustryLandscape): Stage2IndustryData[] {
  return STAGE2_INDUSTRY_ROSTER.filter((industry) => industry.placement.landscape === landscape);
}

/** Stage 2 industries that request a site near water, in catalog order. */
export function stage2IndustriesNearWater(nearWater = true): Stage2IndustryData[] {
  return STAGE2_INDUSTRY_ROSTER.filter((industry) => industry.placement.nearWater === nearWater);
}

/** Stage 2 industries that use one model id, in catalog order. */
export function stage2IndustriesWithModel(model: IndustryModelId): Stage2IndustryData[] {
  return STAGE2_INDUSTRY_ROSTER.filter((industry) => industry.model === model);
}

/** Stage 2 industries whose recipes include one recipe id, in catalog order. */
export function stage2IndustriesWithRecipe(recipeId: string): Stage2IndustryData[] {
  return STAGE2_INDUSTRY_ROSTER.filter((industry) => industry.recipeIds.includes(recipeId));
}

/** Stage 2 industries that make or take one cargo id, in catalog order. */
export function stage2IndustriesForCargo(
  cargoId: string,
  side: 'make' | 'take' = 'make',
): Stage2IndustryData[] {
  return STAGE2_INDUSTRY_ROSTER.filter((industry) => {
    const recipes = getIndustry(industry.id).recipeIds.map(getRecipe);
    return recipes.some((recipe) =>
      side === 'make'
        ? [...recipe.outputs, ...recipe.byproducts].some((io) => io.cargoId === cargoId)
        : recipe.inputs.some((io) => io.cargoId === cargoId),
    );
  });
}

/** Stage 2 industries in one industry chain, in catalog order. */
export function stage2IndustriesInChain(chainId: string): Stage2IndustryData[] {
  const chain = INDUSTRY_CHAINS.find((item) => item.id === chainId);
  if (!chain) return [];
  const ids = new Set<string>();
  for (const link of chain.links) {
    ids.add(link.from);
    ids.add(link.to);
  }
  return STAGE2_INDUSTRY_ROSTER.filter((industry) => ids.has(industry.id));
}

/** Stage 2 chains that include one industry id, in catalog order. */
export function stage2ChainsForIndustry(industryId: string): IndustryChainDef[] {
  return INDUSTRY_CHAINS.filter((chain) =>
    chain.links.some((link) => link.from === industryId || link.to === industryId),
  );
}
