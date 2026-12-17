import {
  INDUSTRY_CATALOG,
  getRecipe,
  type IndustryModelId,
  type IndustryTypeDef,
  type RecipeDef,
} from './industries/catalog';

export type IndustryKind = 'producer' | 'processor' | 'consumer';

// Low-poly model builders that exist in src/render/industryModels.ts.
export type IndustryModel =
  | 'farm'
  | 'mill'
  | 'bakery'
  | 'market'
  | 'logging_camp'
  | 'sawmill'
  | 'furniture_workshop'
  | 'furniture_store';

// Offset from the anchor tile. Anchor tile [0, 0] is always part of the footprint.
export type TileOffset = readonly [dx: number, dy: number];

export interface IndustryType {
  id: string;
  name: string;
  kind: IndustryKind;
  // Cargo this industry buys, or null when it needs no input.
  inputCargoId: string | null;
  // Cargo this industry makes, or null when it only buys goods.
  outputCargoId: string | null;
  description: string;
  // Which low-poly model the renderer builds for this industry.
  model: IndustryModel;
  // Irregular multi-tile footprint, in canonical orientation.
  footprint: readonly TileOffset[];
  wallColor: number;
  roofColor: number;
  accentColor: number;
  // Output units made per day (producers and processors).
  productionPerDay: number;
  // Hard cap for output stock (and cargo waiting at linked stops).
  maxStock: number;
  // Hard cap for input stock at processors.
  inputCap: number;
}

// Rotate a tile offset clockwise on the map by 0..3 quarter turns.
export function rotateOffset(dx: number, dy: number, rotation: number): [number, number] {
  switch (rotation & 3) {
    case 1:
      return [-dy, dx];
    case 2:
      return [-dx, -dy];
    case 3:
      return [dy, -dx];
    default:
      return [dx, dy];
  }
}

// Each catalog model maps to one of the existing live model builders until dedicated model
// tasks add builders for the new catalog models. The first eight map to themselves.
export const INDUSTRY_MODEL_BUILDERS: Readonly<Record<IndustryModelId, IndustryModel>> = {
  farm: 'farm',
  mill: 'mill',
  bakery: 'bakery',
  market: 'market',
  logging_camp: 'logging_camp',
  sawmill: 'sawmill',
  furniture_workshop: 'furniture_workshop',
  furniture_store: 'furniture_store',
  dairy: 'farm',
  cold_store: 'market',
  quarry: 'logging_camp',
  mine: 'logging_camp',
  coal_mine: 'logging_camp',
  steel_mill: 'mill',
  machine_works: 'furniture_workshop',
  factory: 'furniture_workshop',
  oil_well: 'logging_camp',
  refinery: 'mill',
  fuel_depot: 'market',
  power_plant: 'furniture_workshop',
  chemical_plant: 'furniture_workshop',
  pharmacy: 'furniture_store',
  post_office: 'furniture_store',
  sorting_hub: 'sawmill',
};

// The legacy simulation view gives each industry one primary input and one primary output.
// Most types take the first input and first output of their catalog recipes (outputs before
// by-products). Sorting hubs take parcels as their primary input so parcels has a live buyer;
// mail stays the post office's primary output.
const PRIMARY_INPUT_OVERRIDES: Readonly<Record<string, string>> = {
  sorting_hub: 'parcels',
};

function recipesOf(def: IndustryTypeDef): RecipeDef[] {
  return def.recipeIds.map((id) => getRecipe(id));
}

function primaryOutputFor(def: IndustryTypeDef, recipes: readonly RecipeDef[]): string | null {
  if (def.kind === 'consumer') return null;
  for (const recipe of recipes) {
    for (const io of [...recipe.outputs, ...recipe.byproducts]) return io.cargoId;
  }
  throw new Error(`Producer or processor has no output recipe: ${def.id}`);
}

function primaryInputFor(def: IndustryTypeDef, recipes: readonly RecipeDef[]): string | null {
  if (def.kind === 'producer') return null;
  const override = PRIMARY_INPUT_OVERRIDES[def.id];
  if (override !== undefined) {
    if (!recipes.some((recipe) => recipe.inputs.some((io) => io.cargoId === override))) {
      throw new Error(`Primary input ${override} is not a recipe input of ${def.id}`);
    }
    return override;
  }
  for (const recipe of recipes) {
    for (const io of recipe.inputs) return io.cargoId;
  }
  throw new Error(`Processor or consumer has no input recipe: ${def.id}`);
}

function dailyRateFor(outputCargoId: string | null, recipes: readonly RecipeDef[]): number {
  if (outputCargoId === null) return 0;
  let rate = 0;
  for (const recipe of recipes) {
    for (const io of [...recipe.outputs, ...recipe.byproducts]) {
      if (io.cargoId === outputCargoId) rate += io.amount * recipe.batchesPerDay;
    }
  }
  return rate;
}

function liveIndustryType(def: IndustryTypeDef): IndustryType {
  const recipes = recipesOf(def);
  const inputCargoId = primaryInputFor(def, recipes);
  const outputCargoId = primaryOutputFor(def, recipes);
  return {
    id: def.id,
    name: def.name,
    kind: def.kind,
    inputCargoId,
    outputCargoId,
    description: def.description,
    model: INDUSTRY_MODEL_BUILDERS[def.model],
    footprint: def.footprint,
    wallColor: def.wallColor,
    roofColor: def.roofColor,
    accentColor: def.accentColor,
    productionPerDay: dailyRateFor(outputCargoId, recipes),
    maxStock: def.storage.outputCap,
    inputCap: def.storage.inputCap,
  };
}

// Live industry types: all 24 catalog entries in catalog order. The first eight keep their
// ids, names, footprints, colors and rates. Later entries fill the legacy single input/output
// fields from their catalog recipes.
export const INDUSTRY_TYPES: IndustryType[] = INDUSTRY_CATALOG.map(liveIndustryType);

export interface IndustryChain {
  id: string;
  name: string;
  steps: readonly string[];
}

// The supply chains shown in the HUD. Each step delivers its output to the next step.
export const INDUSTRY_CHAINS: readonly IndustryChain[] = [
  { id: 'food', name: 'Food', steps: ['farm', 'mill', 'bakery', 'market'] },
  { id: 'timber', name: 'Timber', steps: ['logging_camp', 'sawmill', 'furniture_workshop', 'furniture_store'] },
];

export function getIndustryType(id: string): IndustryType {
  const type = INDUSTRY_TYPES.find((t) => t.id === id);
  if (!type) throw new Error(`Unknown industry type: ${id}`);
  return type;
}

// The map gets one industry of each type, in this order, spread over the land.
export const INDUSTRY_PLAN: readonly string[] = INDUSTRY_TYPES.map((t) => t.id);
