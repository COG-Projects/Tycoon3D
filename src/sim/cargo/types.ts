// Stage 1 simulation cargo types. Plain TypeScript, no Three.js.
// Every live cargo is read through this module: payment rate, cargo class, age
// profile, town demand and town growth weight. Values come from the Stage 1 cargo
// data (src/data/cargo/stage1.ts), which reads the canonical cargo catalog.
// Vehicle/cargo-class compatibility delegates to the fleet stat rules so there is
// one source of truth (src/sim/fleet/stats.ts).

import { STAGE1_CARGO_ROSTER, stage1TownDemandFor } from '../../data/cargo/stage1';
import type {
  CargoAgeProfile,
  CargoAgeProfileName,
  CargoClass,
  Stage1CargoData,
  TownDemandCategory,
} from '../../data/cargo/types';
import { CARGO_CLASSES, type VehicleType } from '../../data/vehicles/types';
import { canCarryCargoClass } from '../fleet/stats';

export type {
  CargoAgeProfile,
  CargoAgeProfileName,
  CargoClass,
  Stage1CargoData,
  TownDemandCategory,
};

/** One live cargo as the Stage 1 simulation paths read it. */
export interface SimCargoType extends Stage1CargoData {
  /** Growth points a town gets from one delivered unit; 0 for cargos towns do not take. */
  townGrowthPerUnit: number;
}

/** Build the simulation view of one Stage 1 cargo row. */
export function toSimCargoType(cargo: Stage1CargoData): SimCargoType {
  const demand = stage1TownDemandFor(cargo.id);
  return { ...cargo, townGrowthPerUnit: demand ? demand.growthPerUnit : 0 };
}

/** Simulation cargo data for every live cargo, in cargo catalog order. */
export const SIM_CARGO_TYPES: readonly SimCargoType[] = STAGE1_CARGO_ROSTER.map(toSimCargoType);

export const SIM_CARGO_BY_ID: ReadonlyMap<string, SimCargoType> = new Map(
  SIM_CARGO_TYPES.map((cargo): [string, SimCargoType] => [cargo.id, cargo]),
);

/** Look up one live cargo for simulation. Throws for unknown ids. */
export function getSimCargo(cargoId: string): SimCargoType {
  const cargo = SIM_CARGO_BY_ID.get(cargoId);
  if (!cargo) throw new Error(`Unknown Stage 1 cargo: ${cargoId}`);
  return cargo;
}

/** Payment rate per unit per tile at full freshness, before the time factor. */
export function simCargoPayRate(cargoId: string): number {
  return getSimCargo(cargoId).payRatePerUnitPerTile;
}

/** Cargo class used for vehicle compatibility. */
export function simCargoClass(cargoId: string): CargoClass {
  return getSimCargo(cargoId).cargoClass;
}

/** Age profile: full-value days, decay per day and spoil day. */
export function simCargoAgeProfile(cargoId: string): CargoAgeProfile {
  return getSimCargo(cargoId).age;
}

/** Town demand category, or null when only industries buy this cargo. */
export function simCargoTownDemand(cargoId: string): TownDemandCategory | null {
  return getSimCargo(cargoId).townDemand;
}

/** Town growth points per delivered unit; 0 when towns do not take this cargo. */
export function simCargoTownGrowth(cargoId: string): number {
  return getSimCargo(cargoId).townGrowthPerUnit;
}

/** Cargo classes a vehicle type can carry, in catalog order. Train locos carry no cargo. */
export function cargoClassesOfVehicle(vehicle: VehicleType): CargoClass[] {
  return CARGO_CLASSES.filter((cargoClass) => canCarryCargoClass(vehicle, cargoClass));
}

/** True when a vehicle type can carry one live cargo. */
export function vehicleCarriesCargo(vehicle: VehicleType, cargoId: string): boolean {
  return canCarryCargoClass(vehicle, getSimCargo(cargoId).cargoClass);
}

/** Vehicle types from a list that can carry one live cargo, in list order. */
export function vehiclesForCargo<T extends VehicleType>(cargoId: string, types: readonly T[]): T[] {
  const cargo = getSimCargo(cargoId);
  return types.filter((type) => canCarryCargoClass(type, cargo.cargoClass));
}

/** Live cargos a vehicle type can carry, in catalog order. */
export function cargosForVehicle(vehicle: VehicleType): SimCargoType[] {
  return SIM_CARGO_TYPES.filter((cargo) => canCarryCargoClass(vehicle, cargo.cargoClass));
}
