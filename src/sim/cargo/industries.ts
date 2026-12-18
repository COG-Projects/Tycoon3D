// Stage 2 industry simulation helpers (CRG-003). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// The helpers read the accepted industry, recipe, cargo and chain catalogs plus the
// Stage 2 industry roster to describe and validate the industry network:
// - validateStage2IndustryData checks the roster has at least 18 industries with unique
//   ids, known kinds, recipes, models, footprints, storage, placement and catalog values.
// - validateStage2IndustryChainCoverage checks every industry has recipes and appears in
//   at least one industry chain, with producer/processor/consumer cargo coverage.
// - stage2IndustryStats summarizes counts by kind, landscape, model and chain coverage.
// - stage2IndustryFootprint, stage2IndustryPlacementHint and meetsStage2IndustryPlacement
//   expose placement rules for generators and tests.
//
// The helpers are pure: they never change the catalogs or roster, and have no wall clock
// or unseeded random.

import {
  getIndustry,
  getRecipe,
  type IndustryKind,
  type IndustryLandscape,
  type IndustryTypeDef,
  type RecipeDef,
} from '../../data/industries/catalog';
import {
  INDUSTRY_MODEL_BUILDERS,
  getIndustryType,
  rotateOffset,
} from '../../data/industries';
import {
  STAGE2_INDUSTRY_LANDSCAPES,
  STAGE2_INDUSTRY_ROSTER,
  STAGE2_MIN_INDUSTRY_TYPES,
  stage2ChainsForIndustry,
  type Stage2IndustryData,
} from '../../data/industries/stage2';
import { STAGE2_INDUSTRY_KINDS } from '../../data/industries/types';
import {
  footprintPadHeight,
  footprintTouchesWater,
  meetsPlacementHint,
  placementHintFor,
  type PlacementHint,
} from '../industryPlacement';

export interface Stage2IndustryInfo {
  id: string;
  name: string;
  kind: IndustryKind;
  description: string;
  recipeIds: readonly string[];
  model: string;
  modelBuilder: string;
  footprint: readonly (readonly [number, number])[];
  wallColor: number;
  roofColor: number;
  accentColor: number;
  storage: { inputCap: number; outputCap: number };
  placement: { landscape: IndustryLandscape; minTownDistance: number; nearWater: boolean };
  primaryInput: string | null;
  primaryOutput: string | null;
  productionPerDay: number;
  maxStock: number;
  inputCap: number;
  recipes: readonly RecipeDef[];
  producedCargoIds: readonly string[];
  consumedCargoIds: readonly string[];
  chains: readonly string[];
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function infoFor(industry: Stage2IndustryData): Stage2IndustryInfo {
  const def = getIndustry(industry.id);
  const recipes = def.recipeIds.map(getRecipe);
  const producedCargoIds = uniqueSorted(
    recipes.flatMap((recipe) => [...recipe.outputs, ...recipe.byproducts].map((io) => io.cargoId)),
  );
  const consumedCargoIds = uniqueSorted(recipes.flatMap((recipe) => recipe.inputs.map((io) => io.cargoId)));
  const live = getIndustryType(industry.id);
  return {
    id: def.id,
    name: def.name,
    kind: def.kind,
    description: def.description,
    recipeIds: Object.freeze([...def.recipeIds]),
    model: def.model,
    modelBuilder: INDUSTRY_MODEL_BUILDERS[def.model],
    footprint: Object.freeze(def.footprint.map((offset) => Object.freeze([...offset]) as readonly [number, number])),
    wallColor: def.wallColor,
    roofColor: def.roofColor,
    accentColor: def.accentColor,
    storage: Object.freeze({ inputCap: def.storage.inputCap, outputCap: def.storage.outputCap }),
    placement: Object.freeze({
      landscape: def.placement.landscape,
      minTownDistance: def.placement.minTownDistance,
      nearWater: def.placement.nearWater,
    }),
    primaryInput: live.inputCargoId,
    primaryOutput: live.outputCargoId,
    productionPerDay: live.productionPerDay,
    maxStock: live.maxStock,
    inputCap: live.inputCap,
    recipes: Object.freeze([...recipes]),
    producedCargoIds: Object.freeze(producedCargoIds),
    consumedCargoIds: Object.freeze(consumedCargoIds),
    chains: Object.freeze(stage2ChainsForIndustry(def.id).map((chain) => chain.id)),
  };
}

/** Simulation view for every Stage 2 industry, in catalog order. */
export const STAGE2_INDUSTRY_INFOS: readonly Stage2IndustryInfo[] = Object.freeze(
  STAGE2_INDUSTRY_ROSTER.map((industry) => Object.freeze(infoFor(industry))),
);

/** Look up one Stage 2 industry simulation view. Throws for unknown ids. */
export function getStage2IndustryInfo(id: string): Stage2IndustryInfo {
  const info = STAGE2_INDUSTRY_INFOS.find((item) => item.id === id);
  if (!info) throw new Error(`Unknown Stage 2 industry: ${id}`);
  return info;
}

/** Stage 2 industries of one kind, in catalog order. */
export function stage2IndustriesByKind(kind: IndustryKind): Stage2IndustryInfo[] {
  return STAGE2_INDUSTRY_INFOS.filter((industry) => industry.kind === kind);
}

/** Stage 2 industries that make or take one cargo id, in catalog order. */
export function stage2IndustriesForCargo(
  cargoId: string,
  side: 'make' | 'take' = 'make',
): Stage2IndustryInfo[] {
  return STAGE2_INDUSTRY_INFOS.filter((industry) =>
    side === 'make'
      ? industry.producedCargoIds.includes(cargoId)
      : industry.consumedCargoIds.includes(cargoId),
  );
}

/** Stage 2 industries in one industry chain, in catalog order. */
export function stage2IndustriesInChain(chainId: string): Stage2IndustryInfo[] {
  return STAGE2_INDUSTRY_INFOS.filter((industry) => industry.chains.includes(chainId));
}

/** Rotated footprint tile offsets for one industry type. */
export function stage2IndustryFootprint(
  typeId: string,
  rotation = 0,
): readonly (readonly [number, number])[] {
  const def = getIndustry(typeId);
  return def.footprint.map(([dx, dy]: readonly [number, number]) => rotateOffset(dx, dy, rotation));
}

/** Placement hint for one industry type. */
export function stage2IndustryPlacementHint(typeId: string): PlacementHint {
  return placementHintFor(typeId);
}

/** True when a footprint satisfies the terrain part of a placement hint. */
export function meetsStage2IndustryPlacement(
  typeId: string,
  heights: readonly number[],
  size: number,
  tiles: readonly { x: number; y: number }[],
): boolean {
  return meetsPlacementHint(typeId, heights, size, tiles);
}

/** Placement errors for one footprint, or an empty list when it satisfies the hint. */
export function validateStage2IndustryPlacement(
  typeId: string,
  heights: readonly number[],
  size: number,
  tiles: readonly { x: number; y: number }[],
): string[] {
  const errors: string[] = [];
  let industry: ReturnType<typeof getIndustry>;
  try {
    industry = getIndustry(typeId);
  } catch {
    return [`Unknown Stage 2 industry: ${typeId}.`];
  }
  if (tiles.length === 0) errors.push(`Industry ${typeId} needs a non-empty footprint.`);
  const pad = footprintPadHeight(heights, size, tiles);
  if (pad < 0) {
    errors.push(`Industry ${typeId} footprint is out of bounds, touches water, or is not level.`);
  } else {
    const hint = placementHintFor(typeId);
    if (pad < hint.minPadHeight) {
      errors.push(`Industry ${typeId} needs a pad height of at least ${hint.minPadHeight}, got ${pad}.`);
    }
    if (hint.nearWater && !footprintTouchesWater(heights, size, tiles)) {
      errors.push(`Industry ${typeId} needs a site next to water.`);
    }
  }
  void industry;
  return errors;
}

/** Validate the Stage 2 industry roster data. Returns one message per problem. */
export function validateStage2IndustryData(
  roster: readonly Stage2IndustryData[] = STAGE2_INDUSTRY_ROSTER,
): string[] {
  const errors: string[] = [];
  if (!Array.isArray(roster)) return ['Stage 2 industry roster must be a list.'];
  if (roster.length < STAGE2_MIN_INDUSTRY_TYPES) {
    errors.push(`Stage 2 needs at least ${STAGE2_MIN_INDUSTRY_TYPES} industry types, got ${roster.length}.`);
  }
  const ids = new Set<string>();
  const kinds = new Set<IndustryKind>();
  for (const industry of roster) {
    if (!industry || typeof industry !== 'object') {
      errors.push('Stage 2 industry entry must be an object.');
      continue;
    }
    if (typeof industry.id !== 'string' || industry.id.length === 0) {
      errors.push('Stage 2 industry id is required.');
      continue;
    }
    if (ids.has(industry.id)) errors.push(`Duplicate Stage 2 industry id: ${industry.id}.`);
    ids.add(industry.id);
    let catalog: IndustryTypeDef;
    try {
      catalog = getIndustry(industry.id);
    } catch {
      errors.push(`Unknown industry: ${industry.id}.`);
      continue;
    }
    if (!STAGE2_INDUSTRY_KINDS.includes(industry.kind)) {
      errors.push(`Industry ${industry.id} has an unknown kind: ${String(industry.kind)}.`);
    }
    kinds.add(industry.kind);
    if (typeof industry.description !== 'string' || industry.description.length === 0) {
      errors.push(`Industry ${industry.id} needs a description.`);
    }
    if (!Array.isArray(industry.recipeIds) || industry.recipeIds.length === 0) {
      errors.push(`Industry ${industry.id} needs at least one recipe.`);
    } else {
      for (const recipeId of industry.recipeIds) {
        try {
          getRecipe(recipeId);
        } catch {
          errors.push(`Industry ${industry.id} references unknown recipe: ${String(recipeId)}.`);
        }
      }
    }
    if (typeof industry.model !== 'string' || !(industry.model in INDUSTRY_MODEL_BUILDERS)) {
      errors.push(`Industry ${industry.id} has an unknown model: ${String(industry.model)}.`);
    }
    if (!Array.isArray(industry.footprint) || industry.footprint.length === 0) {
      errors.push(`Industry ${industry.id} needs a non-empty footprint.`);
    } else if (!industry.footprint.some(([dx, dy]: readonly [number, number]) => dx === 0 && dy === 0)) {
      errors.push(`Industry ${industry.id} footprint must include the anchor tile [0, 0].`);
    }
    if (!industry.storage || typeof industry.storage !== 'object') {
      errors.push(`Industry ${industry.id} needs storage caps.`);
    } else {
      if (typeof industry.storage.inputCap !== 'number' || industry.storage.inputCap < 0) {
        errors.push(`Industry ${industry.id} inputCap must be a non-negative number.`);
      }
      if (typeof industry.storage.outputCap !== 'number' || industry.storage.outputCap < 0) {
        errors.push(`Industry ${industry.id} outputCap must be a non-negative number.`);
      }
    }
    if (!industry.placement || typeof industry.placement !== 'object') {
      errors.push(`Industry ${industry.id} needs placement hints.`);
    } else {
      if (!STAGE2_INDUSTRY_LANDSCAPES.includes(industry.placement.landscape)) {
        errors.push(`Industry ${industry.id} has an unknown landscape: ${String(industry.placement.landscape)}.`);
      }
      if (typeof industry.placement.minTownDistance !== 'number' || industry.placement.minTownDistance < 0) {
        errors.push(`Industry ${industry.id} minTownDistance must be a non-negative number.`);
      }
      if (typeof industry.placement.nearWater !== 'boolean') {
        errors.push(`Industry ${industry.id} nearWater must be a boolean.`);
      }
    }
    // Catalog values must match.
    if (
      industry.name !== catalog.name ||
      industry.kind !== catalog.kind ||
      industry.description !== catalog.description ||
      industry.model !== catalog.model ||
      industry.wallColor !== catalog.wallColor ||
      industry.roofColor !== catalog.roofColor ||
      industry.accentColor !== catalog.accentColor ||
      industry.storage.inputCap !== catalog.storage.inputCap ||
      industry.storage.outputCap !== catalog.storage.outputCap ||
      industry.placement.landscape !== catalog.placement.landscape ||
      industry.placement.minTownDistance !== catalog.placement.minTownDistance ||
      industry.placement.nearWater !== catalog.placement.nearWater ||
      industry.recipeIds.join(',') !== catalog.recipeIds.join(',')
    ) {
      errors.push(`Industry ${industry.id} does not match the industry catalog.`);
    }
  }
  for (const kind of STAGE2_INDUSTRY_KINDS) {
    if (!kinds.has(kind)) errors.push(`Stage 2 industry needs a ${kind} industry.`);
  }
  return errors;
}

/** Validate production, consumption and chain coverage for a list of industry ids. */
export function validateStage2IndustryChainCoverage(
  industryIds: readonly string[] = STAGE2_INDUSTRY_ROSTER.map((industry) => industry.id),
): string[] {
  const errors: string[] = [];
  if (!Array.isArray(industryIds)) return ['Industry ids must be a list.'];
  for (const industryId of industryIds) {
    let info: Stage2IndustryInfo;
    try {
      info = getStage2IndustryInfo(industryId);
    } catch {
      errors.push(`Unknown industry: ${String(industryId)}.`);
      continue;
    }
    if (info.recipeIds.length === 0) {
      errors.push(`Industry ${industryId} has no recipes.`);
    }
    if (info.kind === 'producer' && info.producedCargoIds.length === 0) {
      errors.push(`Industry ${industryId} produces no cargo.`);
    }
    if (info.kind === 'processor' && (info.consumedCargoIds.length === 0 || info.producedCargoIds.length === 0)) {
      errors.push(`Industry ${industryId} must both consume and produce cargo.`);
    }
    if (info.kind === 'consumer' && info.consumedCargoIds.length === 0) {
      errors.push(`Industry ${industryId} consumes no cargo.`);
    }
    if (info.chains.length === 0) {
      errors.push(`Industry ${industryId} is not covered by any industry chain.`);
    }
  }
  return errors;
}

/** Summary counts for the Stage 2 industry roster. */
export function stage2IndustryStats(): {
  industryCount: number;
  kindCounts: Record<IndustryKind, number>;
  landscapeCounts: Record<IndustryLandscape, number>;
  nearWaterCount: number;
  modelCounts: Record<string, number>;
  recipeCount: number;
  producedCargoCount: number;
  consumedCargoCount: number;
  chainCoveredCount: number;
  chainsUsed: readonly string[];
} {
  const kindCounts: Record<IndustryKind, number> = { producer: 0, processor: 0, consumer: 0 };
  const landscapeCounts: Record<IndustryLandscape, number> = { flat: 0, hills: 0, forest: 0, town: 0 };
  const modelCounts: Record<string, number> = {};
  const produced = new Set<string>();
  const consumed = new Set<string>();
  const chainsUsed = new Set<string>();
  let recipeCount = 0;
  let nearWaterCount = 0;
  let chainCoveredCount = 0;
  for (const industry of STAGE2_INDUSTRY_INFOS) {
    kindCounts[industry.kind] += 1;
    landscapeCounts[industry.placement.landscape] += 1;
    if (industry.placement.nearWater) nearWaterCount += 1;
    modelCounts[industry.model] = (modelCounts[industry.model] ?? 0) + 1;
    recipeCount += industry.recipeIds.length;
    for (const cargoId of industry.producedCargoIds) produced.add(cargoId);
    for (const cargoId of industry.consumedCargoIds) consumed.add(cargoId);
    if (industry.chains.length > 0) chainCoveredCount += 1;
    for (const chainId of industry.chains) chainsUsed.add(chainId);
  }
  return {
    industryCount: STAGE2_INDUSTRY_INFOS.length,
    kindCounts,
    landscapeCounts,
    nearWaterCount,
    modelCounts,
    recipeCount,
    producedCargoCount: produced.size,
    consumedCargoCount: consumed.size,
    chainCoveredCount,
    chainsUsed: [...chainsUsed].sort(),
  };
}
