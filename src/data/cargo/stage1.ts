// Stage 1 cargo data: the live 19-cargo roster (CRG-019) with payment rate, cargo
// class, age profile and town demand for the Stage 1 simulation paths.
// Every value comes from the accepted cargo catalog (src/data/cargo/catalog.ts),
// which stays the single source of truth. This module adds no second cargo list.
// Plain TypeScript data: no Three.js.

import { CARGO_AGE_PROFILES, CARGO_CATALOG, TOWN_DEMAND_TYPES } from './catalog';
import type {
  CargoAgeProfile,
  CargoAgeProfileName,
  CargoClass,
  CargoTypeDef,
  Stage1CargoData,
  TownDemandCategory,
  TownDemandType,
} from './types';

/** Every live cargo id, in cargo catalog order. */
export const STAGE1_ROSTER_IDS: readonly string[] = CARGO_CATALOG.map((cargo) => cargo.id);

/** Name of the shared age profile with the same values, or null for a custom profile. */
export function ageProfileNameFor(age: CargoAgeProfile): CargoAgeProfileName | null {
  for (const [name, profile] of Object.entries(CARGO_AGE_PROFILES)) {
    if (
      profile.freshDays === age.freshDays &&
      profile.decayPerDay === age.decayPerDay &&
      profile.spoilDays === age.spoilDays
    ) {
      return name as CargoAgeProfileName;
    }
  }
  return null;
}

/** Stage 1 view of one catalog cargo. Values are copied, never changed. */
export function toStage1CargoData(cargo: CargoTypeDef): Stage1CargoData {
  return {
    id: cargo.id,
    name: cargo.name,
    description: cargo.description,
    cargoClass: cargo.cargoClass,
    payRatePerUnitPerTile: cargo.payRatePerUnitPerTile,
    color: cargo.color,
    townDemand: cargo.townDemand,
    age: cargo.age,
    ageProfile: ageProfileNameFor(cargo.age),
  };
}

/** Stage 1 cargo data for every live cargo, in cargo catalog order. */
export const STAGE1_CARGO_ROSTER: readonly Stage1CargoData[] = CARGO_CATALOG.map(toStage1CargoData);

export const STAGE1_ROSTER_BY_ID: ReadonlyMap<string, Stage1CargoData> = new Map(
  STAGE1_CARGO_ROSTER.map((cargo): [string, Stage1CargoData] => [cargo.id, cargo]),
);

/** Look up one live cargo's Stage 1 data. Throws for unknown ids. */
export function getStage1CargoData(id: string): Stage1CargoData {
  const cargo = STAGE1_ROSTER_BY_ID.get(id);
  if (!cargo) throw new Error(`Unknown Stage 1 cargo: ${id}`);
  return cargo;
}

/** Live cargos in one cargo class, in catalog order. */
export function stage1CargosInClass(cargoClass: CargoClass): Stage1CargoData[] {
  return STAGE1_CARGO_ROSTER.filter((cargo) => cargo.cargoClass === cargoClass);
}

/** Live cargos towns accept in one demand category, in catalog order. */
export function stage1CargosForTownDemand(category: TownDemandCategory): Stage1CargoData[] {
  return STAGE1_CARGO_ROSTER.filter((cargo) => cargo.townDemand === category);
}

/** Town demand data for one live cargo, or null when towns do not take it. */
export function stage1TownDemandFor(cargoId: string): TownDemandType | null {
  const cargo = getStage1CargoData(cargoId);
  if (cargo.townDemand === null) return null;
  const demand = TOWN_DEMAND_TYPES.find((entry) => entry.category === cargo.townDemand);
  if (!demand) throw new Error(`Unknown town demand category: ${cargo.townDemand}`);
  return demand;
}

/** Town demand over the live roster by category, in catalog order. */
export const STAGE1_TOWN_DEMAND: Readonly<Record<TownDemandCategory, readonly Stage1CargoData[]>> = {
  food: stage1CargosForTownDemand('food'),
  goods: stage1CargosForTownDemand('goods'),
  fuel: stage1CargosForTownDemand('fuel'),
  mail: stage1CargosForTownDemand('mail'),
};
