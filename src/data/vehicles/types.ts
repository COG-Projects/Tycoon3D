import type { CargoClass as CatalogCargoClass } from '../cargo/catalog';

// Vehicle registry schema. Plain TypeScript data, no Three.js imports.
// The truck roster in docs/GAME_DESIGN.md section 4 and the FLT-015 fleet design use these types.

export type CargoClass = CatalogCargoClass;

// Cargo classes from src/data/cargo/catalog.ts. Kept as a runtime list for validation and UI.
export const CARGO_CLASSES = [
  'general',
  'bulk',
  'liquid',
  'chilled',
  'heavy',
  'mail',
] as const satisfies readonly CargoClass[];

export const VEHICLE_TRANSPORTS = ['truck', 'train', 'plane', 'boat'] as const;
export type TransportKind = (typeof VEHICLE_TRANSPORTS)[number];

export const VEHICLE_ERAS = [1, 2, 3, 4] as const;
export type VehicleEra = (typeof VEHICLE_ERAS)[number];

export const HILL_RATINGS = [1, 2, 3, 4, 5] as const;
export type HillRating = (typeof HILL_RATINGS)[number];

export const TRUCK_CLASSES = ['van', 'box', 'tipper', 'tanker', 'reefer', 'articulated'] as const;
export type TruckClass = (typeof TRUCK_CLASSES)[number];

export const TRAIN_CLASSES = ['shunter', 'freight', 'heavy', 'express'] as const;
export type TrainClass = (typeof TRAIN_CLASSES)[number];

export const WAGON_CLASSES = ['wagon'] as const;
export type WagonClass = (typeof WAGON_CLASSES)[number];

export const PLANE_CLASSES = ['feeder', 'regional', 'jet', 'wide_body'] as const;
export type PlaneClass = (typeof PLANE_CLASSES)[number];

export const BOAT_CLASSES = ['barge', 'coaster', 'tanker', 'container'] as const;
export type BoatClass = (typeof BOAT_CLASSES)[number];

export const VEHICLE_CLASSES = [
  ...TRUCK_CLASSES,
  ...TRAIN_CLASSES,
  ...WAGON_CLASSES,
  ...PLANE_CLASSES,
  ...BOAT_CLASSES,
] as const;
export type VehicleClass = (typeof VEHICLE_CLASSES)[number];

export const AIRPORT_CLASSES = ['airstrip', 'regional', 'international'] as const;
export type AirportClass = (typeof AIRPORT_CLASSES)[number];

// Water depth from FLT-015: 0 shore, 1 coastal, 2 deep.
export const SHIP_DRAFTS = [0, 1, 2] as const;
export type ShipDraft = (typeof SHIP_DRAFTS)[number];

// Milestone counters used by unlock rules. Keys match UnlockState.milestones in src/sim/fleet/types.ts.
export const UNLOCK_MILESTONE_STATS = [
  'deliveries',
  'routes',
  'vehiclesOwned',
  'companyValue',
  'ownedByTransport.truck',
  'ownedByTransport.train',
  'ownedByTransport.plane',
  'ownedByTransport.boat',
  'unitsByCargoClass.general',
  'unitsByCargoClass.bulk',
  'unitsByCargoClass.liquid',
  'unitsByCargoClass.chilled',
  'unitsByCargoClass.heavy',
  'unitsByCargoClass.mail',
] as const;
export type UnlockMilestoneStat = (typeof UNLOCK_MILESTONE_STATS)[number];

export interface UnlockMilestone {
  stat: UnlockMilestoneStat;
  atLeast: number;
}

// Deterministic unlock rule.
// A starter type is always available.
// Otherwise the type unlocks when the year and all milestones are met, or when the named contract
// is completed (the contract path works even before the year and milestones are met).
export interface UnlockRule {
  starter: boolean;
  year: number | null;
  milestones: readonly UnlockMilestone[];
  contract: string | null;
}

export interface VehicleTypeBase {
  id: string;
  name: string;
  description: string;
  era: VehicleEra;
  introYear: number;
  purchaseCost: number;
  runningCostPerDay: number;
  // Base reliability 0..1 before age and wear.
  reliability: number;
  unlock: UnlockRule;
}

export interface TruckVehicleType extends VehicleTypeBase {
  transport: 'truck';
  vehicleClass: TruckClass;
  capacity: number;
  speedTilesPerSec: number;
  hill: HillRating;
  cargoClasses: readonly CargoClass[];
  cabColor: number;
  boxColor: number;
}

export interface TrainLocoVehicleType extends VehicleTypeBase {
  transport: 'train';
  role: 'loco';
  vehicleClass: TrainClass;
  maxSpeed: number;
  hill: HillRating;
  // Loaded wagons pulled at full hill rating.
  pullFree: number;
  maxWagons: number;
  primaryColor: number;
  secondaryColor: number;
}

export interface TrainWagonVehicleType extends VehicleTypeBase {
  transport: 'train';
  role: 'wagon';
  vehicleClass: WagonClass;
  capacity: number;
  speedLimit: number;
  cargoClasses: readonly CargoClass[];
  primaryColor: number;
  secondaryColor: number;
}

export interface PlaneVehicleType extends VehicleTypeBase {
  transport: 'plane';
  vehicleClass: PlaneClass;
  capacity: number;
  speedTilesPerSec: number;
  // Maximum direct distance in tiles between two airports on a route leg.
  range: number;
  minAirport: AirportClass;
  cargoClasses: readonly CargoClass[];
  primaryColor: number;
  secondaryColor: number;
}

export interface BoatVehicleType extends VehicleTypeBase {
  transport: 'boat';
  vehicleClass: BoatClass;
  capacity: number;
  speedTilesPerSec: number;
  draft: ShipDraft;
  cargoClasses: readonly CargoClass[];
  primaryColor: number;
  secondaryColor: number;
}

export type VehicleType =
  | TruckVehicleType
  | TrainLocoVehicleType
  | TrainWagonVehicleType
  | PlaneVehicleType
  | BoatVehicleType;

export function isTruckVehicleType(type: VehicleType): type is TruckVehicleType {
  return type.transport === 'truck';
}

export function isTrainLocoType(type: VehicleType): type is TrainLocoVehicleType {
  return type.transport === 'train' && type.role === 'loco';
}

export function isTrainWagonType(type: VehicleType): type is TrainWagonVehicleType {
  return type.transport === 'train' && type.role === 'wagon';
}

export function isPlaneVehicleType(type: VehicleType): type is PlaneVehicleType {
  return type.transport === 'plane';
}

export function isBoatVehicleType(type: VehicleType): type is BoatVehicleType {
  return type.transport === 'boat';
}
