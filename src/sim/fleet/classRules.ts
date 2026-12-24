import type {
  CargoClass,
  TruckClass,
  TruckVehicleType,
  VehicleEra,
  VehicleType,
} from '../../data/vehicles/types';
import { CARGO_CLASSES, TRUCK_CLASSES, VEHICLE_ERAS } from '../../data/vehicles/types';
import { SIM_CARGO_TYPES } from '../cargo/types';
import { canCarryCargoClass } from './stats';

// Pure truck class and variant rules. Plain TypeScript, no Three.js.
// Six truck classes: Van, Box, Tipper, Tanker, Reefer and Articulated.
// Heavy and electric are variants inside those classes, not extra classes:
// - Heavy variants are the heavy_* trucks in Tipper and Articulated.
// - Electric variants are the Era 4 E-series trucks.
// The rules describe each class role, cargo fit and the trade-offs of each variant.

export type TruckVariant = 'standard' | 'heavy' | 'electric';

export interface TruckClassRule {
  class: TruckClass;
  label: string;
  job: string;
  // Cargo classes the class is designed to carry. A type can still carry any class in its own
  // cargoClasses list (the starter small_truck is the exception for bulk and chilled).
  cargoClasses: readonly CargoClass[];
}

export const TRUCK_CLASS_RULES: Readonly<Record<TruckClass, TruckClassRule>> = {
  van: {
    class: 'van',
    label: 'Van',
    job: 'Light, fast, small loads: parcels, mail and food.',
    cargoClasses: ['general', 'mail'],
  },
  box: {
    class: 'box',
    label: 'Box',
    job: 'General freight: goods, mail and furniture.',
    cargoClasses: ['general', 'mail'],
  },
  tipper: {
    class: 'tipper',
    label: 'Tipper',
    job: 'Bulk cargo: ore, coal, sand and grain.',
    cargoClasses: ['bulk'],
  },
  tanker: {
    class: 'tanker',
    label: 'Tanker',
    job: 'Liquids: fuel, chemicals and milk.',
    cargoClasses: ['liquid'],
  },
  reefer: {
    class: 'reefer',
    label: 'Reefer',
    job: 'Temperature-controlled cargo: food, fish and medicine.',
    cargoClasses: ['chilled'],
  },
  articulated: {
    class: 'articulated',
    label: 'Articulated',
    job: 'Heavy haul: goods, steel, machinery and containers.',
    cargoClasses: ['general', 'heavy'],
  },
};

export interface TruckVariantRule {
  variant: TruckVariant;
  label: string;
  summary: string;
  // Trade-off profile against standard types of the same class.
  purchaseCost: 'standard' | 'higher' | 'highest';
  runningCost: 'standard' | 'higher' | 'lower';
  capacity: 'standard' | 'higher';
  hill: 'standard' | 'higher';
  // How the variant is unlocked.
  unlock: string;
}

export const TRUCK_VARIANT_RULES: Readonly<Record<TruckVariant, TruckVariantRule>> = {
  standard: {
    variant: 'standard',
    label: 'Standard',
    summary: 'Balanced base truck for its class and era.',
    purchaseCost: 'standard',
    runningCost: 'standard',
    capacity: 'standard',
    hill: 'standard',
    unlock: 'The year and milestone needs of its era.',
  },
  heavy: {
    variant: 'heavy',
    label: 'Heavy',
    summary:
      'More capacity and hill power for its class, with a higher purchase price and a higher daily running cost.',
    purchaseCost: 'higher',
    runningCost: 'higher',
    capacity: 'higher',
    hill: 'higher',
    unlock: 'Late-era milestones: 100 bulk units for the Heavy Tipper, 15 trucks for the Heavy Hauler.',
  },
  electric: {
    variant: 'electric',
    label: 'Electric',
    summary:
      'The highest purchase price, but the lowest daily running cost, top hill rating and highest reliability in its class.',
    purchaseCost: 'highest',
    runningCost: 'lower',
    capacity: 'higher',
    hill: 'higher',
    unlock: 'Era 4 needs: Year 2015 plus 100 deliveries (E-Van) or 8 routes (E-Box).',
  },
};

export function getTruckClassRule(vehicleClass: TruckClass): TruckClassRule {
  const rule = TRUCK_CLASS_RULES[vehicleClass];
  if (!rule) throw new Error(`Unknown truck class: ${String(vehicleClass)}.`);
  return rule;
}

export function getTruckClassLabel(vehicleClass: TruckClass): string {
  return getTruckClassRule(vehicleClass).label;
}

// Variant of a truck type: Era 4 is electric, heavy_* ids are heavy, all others are standard.
export function getTruckVariant(type: TruckVehicleType): TruckVariant {
  if (type.era === 4) return 'electric';
  if (type.id.startsWith('heavy_')) return 'heavy';
  return 'standard';
}

export function getTruckVariantRule(type: TruckVehicleType): TruckVariantRule {
  return TRUCK_VARIANT_RULES[getTruckVariant(type)];
}

export function getTruckTypesForClass(
  types: readonly TruckVehicleType[],
  vehicleClass: TruckClass,
): TruckVehicleType[] {
  return types.filter((type) => type.vehicleClass === vehicleClass);
}

export function getTruckTypesForEra(
  types: readonly TruckVehicleType[],
  era: VehicleEra,
): TruckVehicleType[] {
  return types.filter((type) => type.era === era);
}

// Cargo classes from the class role that this type can actually carry.
export function getClassCargoFit(type: TruckVehicleType): CargoClass[] {
  const role = getTruckClassRule(type.vehicleClass).cargoClasses;
  return role.filter((cargoClass) => type.cargoClasses.includes(cargoClass));
}

// Truck types that can carry a cargo class, in roster order.
export function getTruckTypesForCargo(
  types: readonly TruckVehicleType[],
  cargoClass: CargoClass,
): TruckVehicleType[] {
  return types.filter((type) => type.cargoClasses.includes(cargoClass));
}

// Cargo classes one vehicle unit type can carry, in catalog order. Train locomotives carry no cargo.
export function getUnitCargoClasses(type: VehicleType): CargoClass[] {
  return CARGO_CLASSES.filter((cargoClass) => canCarryCargoClass(type, cargoClass));
}

// Live cargo ids one vehicle unit type can carry, in cargo catalog order.
export function getUnitCargoIds(type: VehicleType): string[] {
  return SIM_CARGO_TYPES.filter((cargo) => canCarryCargoClass(type, cargo.cargoClass)).map(
    (cargo) => cargo.id,
  );
}

// True when one vehicle unit type can carry a live cargo id. Unknown ids never fit.
export function unitCanCarryCargo(type: VehicleType, cargoId: string): boolean {
  return SIM_CARGO_TYPES.some(
    (cargo) => cargo.id === cargoId && canCarryCargoClass(type, cargo.cargoClass),
  );
}

export interface TruckComparison {
  purchaseCost: number;
  runningCostPerDay: number;
  capacity: number;
  speedTilesPerSec: number;
  hill: number;
  reliability: number;
  era: number;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

// Field-by-field difference a - b. Positive means a is larger.
export function compareTruckTypes(a: TruckVehicleType, b: TruckVehicleType): TruckComparison {
  return {
    purchaseCost: a.purchaseCost - b.purchaseCost,
    runningCostPerDay: round3(a.runningCostPerDay - b.runningCostPerDay),
    capacity: a.capacity - b.capacity,
    speedTilesPerSec: round3(a.speedTilesPerSec - b.speedTilesPerSec),
    hill: a.hill - b.hill,
    reliability: round3(a.reliability - b.reliability),
    era: a.era - b.era,
  };
}

export interface TruckRosterSummary {
  total: number;
  byClass: Record<TruckClass, number>;
  byEra: Record<VehicleEra, number>;
}

export function summarizeTruckRoster(types: readonly TruckVehicleType[]): TruckRosterSummary {
  const byClass = {} as Record<TruckClass, number>;
  for (const cls of TRUCK_CLASSES) byClass[cls] = 0;
  const byEra = {} as Record<VehicleEra, number>;
  for (const era of VEHICLE_ERAS) byEra[era] = 0;
  for (const type of types) {
    byClass[type.vehicleClass]++;
    byEra[type.era]++;
  }
  return { total: types.length, byClass, byEra };
}
