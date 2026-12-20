// Industry, recipe and chain catalog: the source of truth for industry content.
// Plain TypeScript data. It must never import Three.js.
// Design notes: docs/design/industry-chains.md.

export type IndustryKind = 'producer' | 'processor' | 'consumer';

export type IndustryModelId =
  | 'farm'
  | 'mill'
  | 'bakery'
  | 'market'
  | 'logging_camp'
  | 'sawmill'
  | 'furniture_workshop'
  | 'furniture_store'
  | 'dairy'
  | 'cold_store'
  | 'quarry'
  | 'mine'
  | 'coal_mine'
  | 'steel_mill'
  | 'machine_works'
  | 'factory'
  | 'oil_well'
  | 'refinery'
  | 'fuel_depot'
  | 'power_plant'
  | 'chemical_plant'
  | 'pharmacy'
  | 'post_office'
  | 'sorting_hub';

// Offset from the anchor tile. Anchor tile [0, 0] is always part of the footprint.
export type TileOffset = readonly [dx: number, dy: number];

export type IndustryLandscape = 'flat' | 'hills' | 'forest' | 'town';

export interface IndustryPlacement {
  landscape: IndustryLandscape;
  /** Minimum distance in tiles from a town centre. 0 means it may sit in a town. */
  minTownDistance: number;
  /** True when the site should be near water (coast or river). */
  nearWater: boolean;
}

export interface IndustryStorage {
  /** Most units of each input cargo a processor can hold. */
  inputCap: number;
  /** Most units of each output cargo the industry can hold. */
  outputCap: number;
}

export interface IndustryTypeDef {
  id: string;
  name: string;
  kind: IndustryKind;
  description: string;
  recipeIds: readonly string[];
  model: IndustryModelId;
  /** Irregular multi-tile footprint in canonical orientation. */
  footprint: readonly TileOffset[];
  wallColor: number;
  roofColor: number;
  accentColor: number;
  storage: IndustryStorage;
  placement: IndustryPlacement;
}

export interface RecipeIo {
  cargoId: string;
  /** Integer units per batch. */
  amount: number;
}

export interface RecipeDef {
  id: string;
  name: string;
  /** Cargo units consumed per batch. Empty for a producer recipe. */
  inputs: readonly RecipeIo[];
  /** Main cargo units made per batch. Empty for a consumer recipe. */
  outputs: readonly RecipeIo[];
  /** Extra cargo units made with the outputs. Empty when there are none. */
  byproducts: readonly RecipeIo[];
  /**
   * Batches per game day (20 ticks) when fully supplied.
   * For a consumer recipe this is the most units the buyer takes per day.
   */
  batchesPerDay: number;
}

export interface ChainLink {
  from: string;
  to: string;
  cargoId: string;
}

export interface IndustryChainDef {
  id: string;
  name: string;
  description: string;
  /**
   * Cargo handoffs between industries. Chains are sets of links, not linear paths,
   * so multi-input recipes and several buyers can share one chain.
   */
  links: readonly ChainLink[];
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

export const RECIPE_CATALOG: readonly RecipeDef[] = [
  // Live food and timber chains (rates match src/data/industries.ts).
  {
    id: 'grow_grain',
    name: 'Grow grain',
    inputs: [],
    outputs: [{ cargoId: 'grain', amount: 1 }],
    byproducts: [],
    batchesPerDay: 1.5,
  },
  {
    id: 'mill_grain',
    name: 'Mill grain',
    inputs: [{ cargoId: 'grain', amount: 1 }],
    outputs: [{ cargoId: 'flour', amount: 1 }],
    byproducts: [],
    batchesPerDay: 1.4,
  },
  {
    id: 'bake_bread',
    name: 'Bake bread',
    inputs: [{ cargoId: 'flour', amount: 1 }],
    outputs: [{ cargoId: 'bread', amount: 1 }],
    byproducts: [],
    batchesPerDay: 1.3,
  },
  {
    id: 'sell_bread',
    name: 'Sell bread',
    inputs: [{ cargoId: 'bread', amount: 1 }],
    outputs: [],
    byproducts: [],
    batchesPerDay: 2.0,
  },
  {
    id: 'sell_goods',
    name: 'Sell goods',
    inputs: [{ cargoId: 'goods', amount: 1 }],
    outputs: [],
    byproducts: [],
    batchesPerDay: 1.2,
  },
  {
    id: 'sell_machinery',
    name: 'Sell machinery',
    inputs: [{ cargoId: 'machinery', amount: 1 }],
    outputs: [],
    byproducts: [],
    batchesPerDay: 0.9,
  },
  {
    id: 'cut_logs',
    name: 'Cut logs',
    inputs: [],
    outputs: [{ cargoId: 'logs', amount: 1 }],
    byproducts: [],
    batchesPerDay: 1.5,
  },
  {
    id: 'saw_logs',
    name: 'Saw logs',
    inputs: [{ cargoId: 'logs', amount: 1 }],
    outputs: [{ cargoId: 'planks', amount: 1 }],
    byproducts: [],
    batchesPerDay: 1.4,
  },
  {
    id: 'make_furniture',
    name: 'Make furniture',
    inputs: [{ cargoId: 'planks', amount: 1 }],
    outputs: [{ cargoId: 'furniture', amount: 1 }],
    byproducts: [],
    batchesPerDay: 1.3,
  },
  {
    id: 'sell_furniture',
    name: 'Sell furniture',
    inputs: [{ cargoId: 'furniture', amount: 1 }],
    outputs: [],
    byproducts: [],
    batchesPerDay: 1.5,
  },
  // Dairy.
  {
    id: 'milk_cows',
    name: 'Milk cows',
    inputs: [],
    outputs: [{ cargoId: 'milk', amount: 1 }],
    byproducts: [],
    batchesPerDay: 1.5,
  },
  {
    id: 'store_milk',
    name: 'Store milk',
    inputs: [{ cargoId: 'milk', amount: 1 }],
    outputs: [],
    byproducts: [],
    batchesPerDay: 1.5,
  },
  // Stone, iron and steel.
  {
    id: 'cut_stone',
    name: 'Cut stone',
    inputs: [],
    outputs: [{ cargoId: 'stone', amount: 1 }],
    byproducts: [],
    batchesPerDay: 1.5,
  },
  {
    id: 'dig_iron_ore',
    name: 'Dig iron ore',
    inputs: [],
    outputs: [{ cargoId: 'iron_ore', amount: 1 }],
    byproducts: [],
    batchesPerDay: 1.5,
  },
  {
    id: 'dig_coal',
    name: 'Dig coal',
    inputs: [],
    outputs: [{ cargoId: 'coal', amount: 1 }],
    byproducts: [],
    batchesPerDay: 1.5,
  },
  {
    id: 'smelt_steel',
    name: 'Smelt steel',
    inputs: [
      { cargoId: 'iron_ore', amount: 1 },
      { cargoId: 'stone', amount: 1 },
    ],
    outputs: [{ cargoId: 'steel', amount: 1 }],
    byproducts: [],
    batchesPerDay: 1.5,
  },
  {
    id: 'build_machinery',
    name: 'Build machinery',
    inputs: [{ cargoId: 'steel', amount: 1 }],
    outputs: [{ cargoId: 'machinery', amount: 1 }],
    byproducts: [],
    batchesPerDay: 0.8,
  },
  {
    id: 'make_goods',
    name: 'Make goods',
    inputs: [
      { cargoId: 'planks', amount: 1 },
      { cargoId: 'steel', amount: 1 },
    ],
    outputs: [{ cargoId: 'goods', amount: 1 }],
    byproducts: [],
    batchesPerDay: 0.7,
  },
  // Oil, fuel and chemicals.
  {
    id: 'pump_oil',
    name: 'Pump oil',
    inputs: [],
    outputs: [{ cargoId: 'crude_oil', amount: 1 }],
    byproducts: [],
    batchesPerDay: 1.5,
  },
  {
    id: 'refine_oil',
    name: 'Refine oil',
    inputs: [{ cargoId: 'crude_oil', amount: 2 }],
    outputs: [{ cargoId: 'fuel', amount: 1 }],
    byproducts: [{ cargoId: 'chemicals', amount: 1 }],
    batchesPerDay: 0.75,
  },
  {
    id: 'sell_fuel',
    name: 'Sell fuel',
    inputs: [{ cargoId: 'fuel', amount: 1 }],
    outputs: [],
    byproducts: [],
    batchesPerDay: 1.0,
  },
  {
    id: 'burn_coal',
    name: 'Burn coal',
    inputs: [{ cargoId: 'coal', amount: 1 }],
    outputs: [],
    byproducts: [],
    batchesPerDay: 1.5,
  },
  {
    id: 'burn_fuel',
    name: 'Burn fuel',
    inputs: [{ cargoId: 'fuel', amount: 1 }],
    outputs: [],
    byproducts: [],
    batchesPerDay: 0.5,
  },
  {
    id: 'make_medicine',
    name: 'Make medicine',
    inputs: [{ cargoId: 'chemicals', amount: 1 }],
    outputs: [{ cargoId: 'medicine', amount: 1 }],
    byproducts: [],
    batchesPerDay: 0.75,
  },
  {
    id: 'sell_medicine',
    name: 'Sell medicine',
    inputs: [{ cargoId: 'medicine', amount: 1 }],
    outputs: [],
    byproducts: [],
    batchesPerDay: 1.0,
  },
  // Post.
  {
    id: 'collect_post',
    name: 'Collect post',
    inputs: [],
    outputs: [
      { cargoId: 'mail', amount: 1 },
      { cargoId: 'parcels', amount: 1 },
    ],
    byproducts: [],
    batchesPerDay: 1.5,
  },
  {
    id: 'sort_mail',
    name: 'Sort mail',
    inputs: [{ cargoId: 'mail', amount: 1 }],
    outputs: [],
    byproducts: [],
    batchesPerDay: 1.5,
  },
  {
    id: 'sort_parcels',
    name: 'Sort parcels',
    inputs: [{ cargoId: 'parcels', amount: 1 }],
    outputs: [],
    byproducts: [],
    batchesPerDay: 1.5,
  },
];

// The first eight industries keep the ids, footprints, colours and models of the live
// src/data/industries.ts data so current saves and the live renderer keep working.
export const INDUSTRY_CATALOG: readonly IndustryTypeDef[] = [
  {
    id: 'farm',
    name: 'Farm',
    kind: 'producer',
    description: 'Grows grain. A truck stop next to the farm loads grain.',
    recipeIds: ['grow_grain'],
    model: 'farm',
    footprint: [
      [-1, 0],
      [0, 0],
      [1, 0],
      [-1, 1],
      [0, 1],
      [1, 1],
      [0, 2],
    ],
    wallColor: 0xf1e2c2,
    roofColor: 0xa64532,
    accentColor: 0xe0b84f,
    storage: { inputCap: 0, outputCap: 10 },
    placement: { landscape: 'flat', minTownDistance: 3, nearWater: false },
  },
  {
    id: 'mill',
    name: 'Grain Mill',
    kind: 'processor',
    description: 'Turns grain into flour. Its stop unloads grain and loads flour.',
    recipeIds: ['mill_grain'],
    model: 'mill',
    footprint: [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [1, 2],
      [2, 2],
    ],
    wallColor: 0xe3d6bd,
    roofColor: 0x8f4b38,
    accentColor: 0xd7a84b,
    storage: { inputCap: 10, outputCap: 10 },
    placement: { landscape: 'flat', minTownDistance: 3, nearWater: false },
  },
  {
    id: 'bakery',
    name: 'Bakery',
    kind: 'processor',
    description: 'Bakes flour into bread. Its stop unloads flour and loads bread.',
    recipeIds: ['bake_bread'],
    model: 'bakery',
    footprint: [
      [-1, 0],
      [0, 0],
      [1, 0],
      [-1, 1],
      [0, 1],
      [0, 2],
    ],
    wallColor: 0xf0dfc0,
    roofColor: 0xa54a36,
    accentColor: 0xe6a23c,
    storage: { inputCap: 10, outputCap: 10 },
    placement: { landscape: 'town', minTownDistance: 0, nearWater: false },
  },
  {
    id: 'market',
    name: 'Market',
    kind: 'consumer',
    description: 'Sells bread, goods and machinery. A truck stop next to it unloads them for money.',
    recipeIds: ['sell_bread', 'sell_goods', 'sell_machinery'],
    model: 'market',
    footprint: [
      [0, 0],
      [1, 0],
      [2, 0],
      [0, 1],
      [1, 1],
      [0, 2],
      [1, 2],
      [2, 2],
    ],
    wallColor: 0xf2e6c8,
    roofColor: 0x2f8f83,
    accentColor: 0xf0b13e,
    storage: { inputCap: 0, outputCap: 0 },
    placement: { landscape: 'town', minTownDistance: 0, nearWater: false },
  },
  {
    id: 'logging_camp',
    name: 'Logging Camp',
    kind: 'producer',
    description: 'Cuts logs in the forest. A truck stop next to it loads logs.',
    recipeIds: ['cut_logs'],
    model: 'logging_camp',
    footprint: [
      [0, 0],
      [1, 0],
      [2, 0],
      [0, 1],
      [1, 1],
      [0, 2],
      [1, 2],
    ],
    wallColor: 0xa5714a,
    roofColor: 0x4d5a3a,
    accentColor: 0xd9b27c,
    storage: { inputCap: 0, outputCap: 10 },
    placement: { landscape: 'forest', minTownDistance: 4, nearWater: false },
  },
  {
    id: 'sawmill',
    name: 'Sawmill',
    kind: 'processor',
    description: 'Cuts logs into planks. Its stop unloads logs and loads planks.',
    recipeIds: ['saw_logs'],
    model: 'sawmill',
    footprint: [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [2, 2],
      [3, 2],
    ],
    wallColor: 0xb28a62,
    roofColor: 0x8f4a3b,
    accentColor: 0xe0c18a,
    storage: { inputCap: 10, outputCap: 10 },
    placement: { landscape: 'forest', minTownDistance: 4, nearWater: false },
  },
  {
    id: 'furniture_workshop',
    name: 'Furniture Workshop',
    kind: 'processor',
    description: 'Makes furniture from planks. Its stop unloads planks and loads furniture.',
    recipeIds: ['make_furniture'],
    model: 'furniture_workshop',
    footprint: [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [0, 2],
      [1, 2],
      [2, 2],
    ],
    wallColor: 0xc98f66,
    roofColor: 0x4f5d68,
    accentColor: 0x3f8f86,
    storage: { inputCap: 10, outputCap: 10 },
    placement: { landscape: 'flat', minTownDistance: 2, nearWater: false },
  },
  {
    id: 'furniture_store',
    name: 'Furniture Store',
    kind: 'consumer',
    description: 'Buys furniture. A truck stop next to it unloads furniture for money.',
    recipeIds: ['sell_furniture'],
    model: 'furniture_store',
    footprint: [
      [0, 0],
      [1, 0],
      [2, 0],
      [2, 1],
      [2, 2],
      [1, 2],
    ],
    wallColor: 0xd8dde0,
    roofColor: 0x34495e,
    accentColor: 0x2f8f83,
    storage: { inputCap: 0, outputCap: 0 },
    placement: { landscape: 'town', minTownDistance: 0, nearWater: false },
  },
  // Dairy.
  {
    id: 'dairy',
    name: 'Dairy',
    kind: 'producer',
    description: 'Produces milk. A truck stop next to the dairy loads milk.',
    recipeIds: ['milk_cows'],
    model: 'dairy',
    footprint: [
      [0, 0],
      [1, 0],
      [-1, 0],
      [-1, 1],
      [0, 1],
      [1, 1],
      [1, 2],
    ],
    wallColor: 0xf3efe2,
    roofColor: 0x3f7d8c,
    accentColor: 0xe8c95a,
    storage: { inputCap: 0, outputCap: 10 },
    placement: { landscape: 'flat', minTownDistance: 4, nearWater: false },
  },
  {
    id: 'cold_store',
    name: 'Cold Store',
    kind: 'consumer',
    description: 'Buys milk from dairies. A truck stop next to it unloads milk for money.',
    recipeIds: ['store_milk'],
    model: 'cold_store',
    footprint: [
      [0, 0],
      [1, 0],
      [2, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [1, 2],
    ],
    wallColor: 0xd6e6ee,
    roofColor: 0x3b6b8f,
    accentColor: 0x8fd3e8,
    storage: { inputCap: 0, outputCap: 0 },
    placement: { landscape: 'town', minTownDistance: 0, nearWater: false },
  },
  // Stone, iron and steel.
  {
    id: 'quarry',
    name: 'Quarry',
    kind: 'producer',
    description: 'Cuts stone. A truck stop next to the quarry loads stone.',
    recipeIds: ['cut_stone'],
    model: 'quarry',
    footprint: [
      [0, 0],
      [1, 0],
      [2, 0],
      [-1, 0],
      [-1, 1],
      [0, 1],
      [1, 1],
      [1, 2],
    ],
    wallColor: 0xcfc8b8,
    roofColor: 0x7d7466,
    accentColor: 0xe0a23a,
    storage: { inputCap: 0, outputCap: 10 },
    placement: { landscape: 'hills', minTownDistance: 5, nearWater: false },
  },
  {
    id: 'mine',
    name: 'Iron Mine',
    kind: 'producer',
    description: 'Digs iron ore. A truck stop next to the mine loads iron ore.',
    recipeIds: ['dig_iron_ore'],
    model: 'mine',
    footprint: [
      [-1, 0],
      [0, 0],
      [1, 0],
      [-1, 1],
      [0, 1],
      [1, 1],
      [-1, 2],
      [0, 2],
    ],
    wallColor: 0x8c7a6b,
    roofColor: 0x4b4640,
    accentColor: 0xd9a441,
    storage: { inputCap: 0, outputCap: 10 },
    placement: { landscape: 'hills', minTownDistance: 5, nearWater: false },
  },
  {
    id: 'coal_mine',
    name: 'Coal Mine',
    kind: 'producer',
    description: 'Digs coal. A truck stop next to the coal mine loads coal.',
    recipeIds: ['dig_coal'],
    model: 'coal_mine',
    footprint: [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [2, 2],
      [3, 2],
      [0, 2],
    ],
    wallColor: 0x5e5a56,
    roofColor: 0x2f2d2b,
    accentColor: 0xe08a2f,
    storage: { inputCap: 0, outputCap: 10 },
    placement: { landscape: 'hills', minTownDistance: 5, nearWater: false },
  },
  {
    id: 'steel_mill',
    name: 'Steel Mill',
    kind: 'processor',
    description: 'Smelts iron ore and stone into steel. Its stop unloads both inputs and loads steel.',
    recipeIds: ['smelt_steel'],
    model: 'steel_mill',
    footprint: [
      [0, 0],
      [1, 0],
      [2, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [3, 1],
      [2, 2],
    ],
    wallColor: 0x9aa5ad,
    roofColor: 0x4c5861,
    accentColor: 0xf08a2e,
    storage: { inputCap: 10, outputCap: 10 },
    placement: { landscape: 'flat', minTownDistance: 4, nearWater: false },
  },
  {
    id: 'machine_works',
    name: 'Machine Works',
    kind: 'processor',
    description: 'Builds machinery from steel. Its stop unloads steel and loads machinery.',
    recipeIds: ['build_machinery'],
    model: 'machine_works',
    footprint: [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [2, 2],
      [1, 2],
      [2, 3],
    ],
    wallColor: 0xb8bcc0,
    roofColor: 0x40566f,
    accentColor: 0xe6b536,
    storage: { inputCap: 10, outputCap: 10 },
    placement: { landscape: 'flat', minTownDistance: 3, nearWater: false },
  },
  {
    id: 'factory',
    name: 'Factory',
    kind: 'processor',
    description: 'Makes goods from planks and steel. Its stop unloads both inputs and loads goods.',
    recipeIds: ['make_goods'],
    model: 'factory',
    footprint: [
      [-1, 0],
      [0, 0],
      [1, 0],
      [-1, 1],
      [0, 1],
      [1, 1],
      [1, 2],
      [2, 2],
    ],
    wallColor: 0xc7b9a4,
    roofColor: 0x6e5346,
    accentColor: 0xc45a7a,
    storage: { inputCap: 10, outputCap: 10 },
    placement: { landscape: 'flat', minTownDistance: 3, nearWater: false },
  },
  // Oil, fuel and chemicals.
  {
    id: 'oil_well',
    name: 'Oil Well',
    kind: 'producer',
    description: 'Pumps crude oil. A truck stop next to the oil well loads crude oil.',
    recipeIds: ['pump_oil'],
    model: 'oil_well',
    footprint: [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [0, 2],
      [-1, 2],
      [-1, 1],
    ],
    wallColor: 0x7b6a5a,
    roofColor: 0x35302c,
    accentColor: 0xe07a2f,
    storage: { inputCap: 0, outputCap: 10 },
    placement: { landscape: 'flat', minTownDistance: 5, nearWater: true },
  },
  {
    id: 'refinery',
    name: 'Oil Refinery',
    kind: 'processor',
    description: 'Refines crude oil into fuel; chemicals are a by-product. Its stop unloads crude oil and loads both.',
    recipeIds: ['refine_oil'],
    model: 'refinery',
    footprint: [
      [0, 0],
      [1, 0],
      [2, 0],
      [0, 1],
      [1, 1],
      [1, 2],
      [2, 2],
      [2, 3],
    ],
    wallColor: 0xb3b7b9,
    roofColor: 0x555e66,
    accentColor: 0x7667b8,
    storage: { inputCap: 10, outputCap: 10 },
    placement: { landscape: 'flat', minTownDistance: 4, nearWater: true },
  },
  {
    id: 'fuel_depot',
    name: 'Fuel Depot',
    kind: 'consumer',
    description: 'Buys fuel from refineries. A truck stop next to it unloads fuel for money.',
    recipeIds: ['sell_fuel'],
    model: 'fuel_depot',
    footprint: [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [3, 1],
      [2, 2],
    ],
    wallColor: 0xd8d5cc,
    roofColor: 0x8a4a2f,
    accentColor: 0xe07a2f,
    storage: { inputCap: 0, outputCap: 0 },
    placement: { landscape: 'town', minTownDistance: 0, nearWater: false },
  },
  {
    id: 'power_plant',
    name: 'Power Plant',
    kind: 'consumer',
    description: 'Burns coal and fuel. A truck stop next to it unloads them for money.',
    recipeIds: ['burn_coal', 'burn_fuel'],
    model: 'power_plant',
    footprint: [
      [0, 0],
      [1, 0],
      [2, 0],
      [0, 1],
      [1, 1],
      [0, 2],
      [1, 2],
      [0, 3],
    ],
    wallColor: 0xa9a49b,
    roofColor: 0x4c4a47,
    accentColor: 0xf2c14e,
    storage: { inputCap: 0, outputCap: 0 },
    placement: { landscape: 'flat', minTownDistance: 6, nearWater: true },
  },
  {
    id: 'chemical_plant',
    name: 'Chemical Plant',
    kind: 'processor',
    description: 'Turns refinery chemicals into medicine. Its stop unloads chemicals and loads medicine.',
    recipeIds: ['make_medicine'],
    model: 'chemical_plant',
    footprint: [
      [0, 0],
      [1, 0],
      [1, 1],
      [2, 1],
      [3, 1],
      [1, 2],
      [2, 2],
      [3, 2],
    ],
    wallColor: 0xd4d8e2,
    roofColor: 0x5a517a,
    accentColor: 0x7667b8,
    storage: { inputCap: 10, outputCap: 10 },
    placement: { landscape: 'flat', minTownDistance: 5, nearWater: true },
  },
  {
    id: 'pharmacy',
    name: 'Pharmacy',
    kind: 'consumer',
    description: 'Buys medicine. A truck stop next to it unloads medicine for money.',
    recipeIds: ['sell_medicine'],
    model: 'pharmacy',
    footprint: [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [1, 2],
    ],
    wallColor: 0xeef1f0,
    roofColor: 0x2f8f68,
    accentColor: 0xd9536a,
    storage: { inputCap: 0, outputCap: 0 },
    placement: { landscape: 'town', minTownDistance: 0, nearWater: false },
  },
  // Post.
  {
    id: 'post_office',
    name: 'Post Office',
    kind: 'producer',
    description: 'Collects mail and parcels. A truck stop next to it loads them.',
    recipeIds: ['collect_post'],
    model: 'post_office',
    footprint: [
      [0, 0],
      [1, 0],
      [2, 0],
      [0, 1],
      [1, 1],
      [0, 2],
    ],
    wallColor: 0xf0e6cf,
    roofColor: 0x9a3f38,
    accentColor: 0xe0b84f,
    storage: { inputCap: 0, outputCap: 10 },
    placement: { landscape: 'town', minTownDistance: 0, nearWater: false },
  },
  {
    id: 'sorting_hub',
    name: 'Sorting Hub',
    kind: 'consumer',
    description: 'Sorts mail and parcels. A truck stop next to it unloads them for money.',
    recipeIds: ['sort_mail', 'sort_parcels'],
    model: 'sorting_hub',
    footprint: [
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [1, 2],
    ],
    wallColor: 0xd9d6cb,
    roofColor: 0x4e6478,
    accentColor: 0xe0b84f,
    storage: { inputCap: 0, outputCap: 0 },
    placement: { landscape: 'flat', minTownDistance: 1, nearWater: false },
  },
];

export const INDUSTRY_CHAINS: readonly IndustryChainDef[] = [
  {
    id: 'food',
    name: 'Food',
    description: 'Grain becomes flour, then bread for the market and nearby towns.',
    links: [
      { from: 'farm', to: 'mill', cargoId: 'grain' },
      { from: 'mill', to: 'bakery', cargoId: 'flour' },
      { from: 'bakery', to: 'market', cargoId: 'bread' },
    ],
  },
  {
    id: 'dairy',
    name: 'Dairy',
    description: 'Milk from dairies goes to cold stores and to town stops.',
    links: [{ from: 'dairy', to: 'cold_store', cargoId: 'milk' }],
  },
  {
    id: 'timber',
    name: 'Timber',
    description: 'Logs become planks, then furniture for the furniture store.',
    links: [
      { from: 'logging_camp', to: 'sawmill', cargoId: 'logs' },
      { from: 'sawmill', to: 'furniture_workshop', cargoId: 'planks' },
      { from: 'furniture_workshop', to: 'furniture_store', cargoId: 'furniture' },
    ],
  },
  {
    id: 'manufacturing',
    name: 'Manufacturing',
    description: 'Stone and iron ore become steel, then machinery for the market.',
    links: [
      { from: 'quarry', to: 'steel_mill', cargoId: 'stone' },
      { from: 'mine', to: 'steel_mill', cargoId: 'iron_ore' },
      { from: 'steel_mill', to: 'machine_works', cargoId: 'steel' },
      { from: 'machine_works', to: 'market', cargoId: 'machinery' },
    ],
  },
  {
    id: 'goods',
    name: 'Goods',
    description: 'Planks and steel become factory goods for the market and nearby towns.',
    links: [
      { from: 'sawmill', to: 'factory', cargoId: 'planks' },
      { from: 'steel_mill', to: 'factory', cargoId: 'steel' },
      { from: 'factory', to: 'market', cargoId: 'goods' },
    ],
  },
  {
    id: 'fuel',
    name: 'Fuel',
    description: 'Crude oil becomes fuel for fuel depots and power plants; coal also feeds power plants.',
    links: [
      { from: 'oil_well', to: 'refinery', cargoId: 'crude_oil' },
      { from: 'refinery', to: 'fuel_depot', cargoId: 'fuel' },
      { from: 'refinery', to: 'power_plant', cargoId: 'fuel' },
      { from: 'coal_mine', to: 'power_plant', cargoId: 'coal' },
    ],
  },
  {
    id: 'medicine',
    name: 'Medicine',
    description: 'Refineries make chemicals as a by-product; chemical plants turn them into medicine for pharmacies.',
    links: [
      { from: 'refinery', to: 'chemical_plant', cargoId: 'chemicals' },
      { from: 'chemical_plant', to: 'pharmacy', cargoId: 'medicine' },
    ],
  },
  {
    id: 'mail',
    name: 'Mail',
    description: 'Post offices collect letters and parcels for sorting hubs and town stops.',
    links: [
      { from: 'post_office', to: 'sorting_hub', cargoId: 'mail' },
      { from: 'post_office', to: 'sorting_hub', cargoId: 'parcels' },
    ],
  },
];

export const RECIPE_BY_ID: ReadonlyMap<string, RecipeDef> = new Map(
  RECIPE_CATALOG.map((recipe): [string, RecipeDef] => [recipe.id, recipe]),
);

export const INDUSTRY_BY_ID: ReadonlyMap<string, IndustryTypeDef> = new Map(
  INDUSTRY_CATALOG.map((industry): [string, IndustryTypeDef] => [industry.id, industry]),
);

export const CHAIN_BY_ID: ReadonlyMap<string, IndustryChainDef> = new Map(
  INDUSTRY_CHAINS.map((chain): [string, IndustryChainDef] => [chain.id, chain]),
);

export function getRecipe(id: string): RecipeDef {
  const recipe = RECIPE_BY_ID.get(id);
  if (!recipe) throw new Error(`Unknown recipe: ${id}`);
  return recipe;
}

export function getIndustry(id: string): IndustryTypeDef {
  const industry = INDUSTRY_BY_ID.get(id);
  if (!industry) throw new Error(`Unknown industry type: ${id}`);
  return industry;
}

export function getChain(id: string): IndustryChainDef {
  const chain = CHAIN_BY_ID.get(id);
  if (!chain) throw new Error(`Unknown industry chain: ${id}`);
  return chain;
}

export function recipesForIndustry(id: string): RecipeDef[] {
  return getIndustry(id).recipeIds.map((recipeId) => getRecipe(recipeId));
}

/** Cargo ids the recipes of one industry take as inputs, in catalog order without repeats. */
export function inputCargosForIndustry(id: string): string[] {
  const seen = new Set<string>();
  const cargos: string[] = [];
  for (const recipe of recipesForIndustry(id)) {
    for (const io of recipe.inputs) {
      if (seen.has(io.cargoId)) continue;
      seen.add(io.cargoId);
      cargos.push(io.cargoId);
    }
  }
  return cargos;
}

/** Cargo ids the recipes of one industry make as outputs or by-products, in catalog order without repeats. */
export function outputCargosForIndustry(id: string): string[] {
  const seen = new Set<string>();
  const cargos: string[] = [];
  for (const recipe of recipesForIndustry(id)) {
    for (const io of [...recipe.outputs, ...recipe.byproducts]) {
      if (seen.has(io.cargoId)) continue;
      seen.add(io.cargoId);
      cargos.push(io.cargoId);
    }
  }
  return cargos;
}
