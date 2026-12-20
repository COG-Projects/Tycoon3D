// Cargo catalog: the source of truth for every cargo in the game.
// Plain TypeScript data. It must never import Three.js.
// Design notes: docs/design/industry-chains.md.

export type CargoClass = 'general' | 'bulk' | 'liquid' | 'chilled' | 'heavy' | 'mail';

export type TownDemandCategory = 'food' | 'goods' | 'fuel' | 'mail';

export interface CargoAgeProfile {
  /** Game days the cargo keeps its full value. */
  freshDays: number;
  /** Fraction of the full value lost per game day after freshDays (0..1). */
  decayPerDay: number;
  /** The cargo becomes worthless and is removed after this many game days. */
  spoilDays: number;
}

export interface CargoTypeDef {
  id: string;
  name: string;
  description: string;
  cargoClass: CargoClass;
  /** Payment per unit per tile of trip at full freshness, before the time factor. */
  payRatePerUnitPerTile: number;
  /** Colour used for legends and the truck cargo box (0xRRGGBB). */
  color: number;
  /** Towns accept this cargo for growth, or null when only industries buy it. */
  townDemand: TownDemandCategory | null;
  age: CargoAgeProfile;
}

// Every profile loses value at a steady rate and reaches zero at its spoil day.
export const CARGO_AGE_PROFILES = {
  dry: { freshDays: 30, decayPerDay: 0.01, spoilDays: 130 },
  post: { freshDays: 5, decayPerDay: 0.05, spoilDays: 25 },
  bread: { freshDays: 4, decayPerDay: 0.1, spoilDays: 14 },
  milk: { freshDays: 3, decayPerDay: 0.1, spoilDays: 13 },
  medicine: { freshDays: 10, decayPerDay: 0.1, spoilDays: 20 },
} as const satisfies Record<string, CargoAgeProfile>;

export interface TownDemandType {
  category: TownDemandCategory;
  name: string;
  /** Growth points a town gets from one delivered unit of this category. */
  growthPerUnit: number;
  description: string;
}

// Towns grow from food, goods, fuel and mail, as set out in docs/GAME_DESIGN.md.
export const TOWN_DEMAND_TYPES: readonly TownDemandType[] = [
  {
    category: 'food',
    name: 'Food',
    growthPerUnit: 1,
    description: 'Bread and milk feed the town.',
  },
  {
    category: 'goods',
    name: 'Goods',
    growthPerUnit: 2,
    description: 'Household goods grow shops and homes.',
  },
  {
    category: 'fuel',
    name: 'Fuel',
    growthPerUnit: 1,
    description: 'Fuel keeps homes and workshops running.',
  },
  {
    category: 'mail',
    name: 'Mail',
    growthPerUnit: 1,
    description: 'Letters and parcels connect the town to the network.',
  },
];

// The first six cargos keep the values of the live src/data/cargoTypes.ts data.
export const CARGO_CATALOG: readonly CargoTypeDef[] = [
  {
    id: 'grain',
    name: 'Grain',
    description: 'Raw grain from farms. Mills turn it into flour.',
    cargoClass: 'bulk',
    payRatePerUnitPerTile: 1.45,
    color: 0xd9b04a,
    townDemand: null,
    age: CARGO_AGE_PROFILES.dry,
  },
  {
    id: 'flour',
    name: 'Flour',
    description: 'Milled grain. Bakeries turn it into bread.',
    cargoClass: 'general',
    payRatePerUnitPerTile: 2.15,
    color: 0xf2e8cf,
    townDemand: null,
    age: CARGO_AGE_PROFILES.dry,
  },
  {
    id: 'bread',
    name: 'Bread',
    description: 'Fresh bread for markets.',
    cargoClass: 'chilled',
    payRatePerUnitPerTile: 3.15,
    color: 0xc9853f,
    townDemand: 'food',
    age: CARGO_AGE_PROFILES.bread,
  },
  {
    id: 'logs',
    name: 'Logs',
    description: 'Cut timber from logging camps. Sawmills turn it into planks.',
    cargoClass: 'bulk',
    payRatePerUnitPerTile: 1.35,
    color: 0x8a5a36,
    townDemand: null,
    age: CARGO_AGE_PROFILES.dry,
  },
  {
    id: 'planks',
    name: 'Planks',
    description: 'Cut planks. Furniture workshops turn them into furniture.',
    cargoClass: 'general',
    payRatePerUnitPerTile: 2.05,
    color: 0xdcb780,
    townDemand: null,
    age: CARGO_AGE_PROFILES.dry,
  },
  {
    id: 'furniture',
    name: 'Furniture',
    description: 'Finished furniture for furniture stores.',
    cargoClass: 'general',
    payRatePerUnitPerTile: 3.4,
    color: 0x2f8f83,
    townDemand: null,
    age: CARGO_AGE_PROFILES.dry,
  },
  {
    id: 'milk',
    name: 'Milk',
    description: 'Fresh milk from dairies. Cold stores and town stops buy it.',
    cargoClass: 'chilled',
    payRatePerUnitPerTile: 1.8,
    color: 0xf4f0df,
    townDemand: 'food',
    age: CARGO_AGE_PROFILES.milk,
  },
  {
    id: 'stone',
    name: 'Stone',
    description: 'Crushed stone from quarries. Steel mills use it to smelt iron ore.',
    cargoClass: 'bulk',
    payRatePerUnitPerTile: 1.3,
    color: 0xa8a39a,
    townDemand: null,
    age: CARGO_AGE_PROFILES.dry,
  },
  {
    id: 'iron_ore',
    name: 'Iron Ore',
    description: 'Iron ore from mines. Steel mills smelt it into steel.',
    cargoClass: 'bulk',
    payRatePerUnitPerTile: 1.5,
    color: 0x9a6a55,
    townDemand: null,
    age: CARGO_AGE_PROFILES.dry,
  },
  {
    id: 'coal',
    name: 'Coal',
    description: 'Coal from coal mines. Power plants burn it for power.',
    cargoClass: 'bulk',
    payRatePerUnitPerTile: 1.25,
    color: 0x3b3d42,
    townDemand: null,
    age: CARGO_AGE_PROFILES.dry,
  },
  {
    id: 'steel',
    name: 'Steel',
    description: 'Steel from steel mills. Machine works and factories use it.',
    cargoClass: 'heavy',
    payRatePerUnitPerTile: 2.35,
    color: 0x8fa3b5,
    townDemand: null,
    age: CARGO_AGE_PROFILES.dry,
  },
  {
    id: 'machinery',
    name: 'Machinery',
    description: 'Machinery from machine works. Markets sell it.',
    cargoClass: 'heavy',
    payRatePerUnitPerTile: 3.2,
    color: 0x6c7a89,
    townDemand: null,
    age: CARGO_AGE_PROFILES.dry,
  },
  {
    id: 'goods',
    name: 'Goods',
    description: 'Factory goods. Markets and town stops buy them.',
    cargoClass: 'general',
    payRatePerUnitPerTile: 3.05,
    color: 0xc45a7a,
    townDemand: 'goods',
    age: CARGO_AGE_PROFILES.dry,
  },
  {
    id: 'crude_oil',
    name: 'Crude Oil',
    description: 'Crude oil from oil wells. Refineries turn it into fuel and chemicals.',
    cargoClass: 'liquid',
    payRatePerUnitPerTile: 1.65,
    color: 0x3a3330,
    townDemand: null,
    age: CARGO_AGE_PROFILES.dry,
  },
  {
    id: 'fuel',
    name: 'Fuel',
    description: 'Fuel from refineries. Fuel depots, power plants and town stops buy it.',
    cargoClass: 'liquid',
    payRatePerUnitPerTile: 2.75,
    color: 0xe07a2f,
    townDemand: 'fuel',
    age: CARGO_AGE_PROFILES.dry,
  },
  {
    id: 'chemicals',
    name: 'Chemicals',
    description: 'Chemicals made as a by-product of refining oil. Chemical plants turn them into medicine.',
    cargoClass: 'liquid',
    payRatePerUnitPerTile: 2.4,
    color: 0x7667b8,
    townDemand: null,
    age: CARGO_AGE_PROFILES.dry,
  },
  {
    id: 'medicine',
    name: 'Medicine',
    description: 'Medicine from chemical plants. Pharmacies sell it.',
    cargoClass: 'chilled',
    payRatePerUnitPerTile: 3.6,
    color: 0xd9536a,
    townDemand: null,
    age: CARGO_AGE_PROFILES.medicine,
  },
  {
    id: 'mail',
    name: 'Mail',
    description: 'Letters from post offices. Sorting hubs and town stops take them.',
    cargoClass: 'mail',
    payRatePerUnitPerTile: 2.3,
    color: 0x4f7fc4,
    townDemand: 'mail',
    age: CARGO_AGE_PROFILES.post,
  },
  {
    id: 'parcels',
    name: 'Parcels',
    description: 'Parcels from post offices. Sorting hubs and town stops take them.',
    cargoClass: 'general',
    payRatePerUnitPerTile: 2.5,
    color: 0xc9a25a,
    townDemand: 'mail',
    age: CARGO_AGE_PROFILES.post,
  },
];

export const CARGO_BY_ID: ReadonlyMap<string, CargoTypeDef> = new Map(
  CARGO_CATALOG.map((cargo): [string, CargoTypeDef] => [cargo.id, cargo]),
);

export function getCargo(id: string): CargoTypeDef {
  const cargo = CARGO_BY_ID.get(id);
  if (!cargo) throw new Error(`Unknown cargo type: ${id}`);
  return cargo;
}

export function getTownDemandCargos(category: TownDemandCategory): CargoTypeDef[] {
  return CARGO_CATALOG.filter((cargo) => cargo.townDemand === category);
}

// Town demand by category, built from the townDemand field on each cargo.
export const TOWN_DEMAND: Readonly<Record<TownDemandCategory, readonly CargoTypeDef[]>> = {
  food: getTownDemandCargos('food'),
  goods: getTownDemandCargos('goods'),
  fuel: getTownDemandCargos('fuel'),
  mail: getTownDemandCargos('mail'),
};
