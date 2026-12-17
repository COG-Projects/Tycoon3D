// Stage 2 cargo data: the expanded 19-cargo roster (CRG-002) built from the accepted
// cargo catalog (src/data/cargo/catalog.ts), which stays the single source of truth for
// every cargo value. This module adds no second cargo list. Plain TypeScript data: no Three.js.

import {
  CARGO_AGE_PROFILES,
  CARGO_CATALOG,
  type CargoAgeProfile,
  type CargoClass,
  type CargoTypeDef,
  type TownDemandCategory,
} from './catalog';
import type { CargoAgeProfileName, Stage1CargoData } from './types';

/** Stage 2 needs at least this many cargo types for the living network. */
export const STAGE2_MIN_CARGO_TYPES = 12;

/** Every Stage 2 cargo id, in catalog order. */
export const STAGE2_ROSTER_IDS: readonly string[] = Object.freeze(
  CARGO_CATALOG.map((cargo) => cargo.id),
);

/** Every cargo class in the Stage 2 roster. */
export const STAGE2_CARGO_CLASSES: readonly CargoClass[] = Object.freeze([
  'general',
  'bulk',
  'liquid',
  'chilled',
  'heavy',
  'mail',
]);

/** Every shared age profile name in the Stage 2 roster. */
export const STAGE2_AGE_PROFILE_NAMES: readonly CargoAgeProfileName[] = Object.freeze(
  Object.keys(CARGO_AGE_PROFILES) as CargoAgeProfileName[],
);

/** One Stage 2 cargo entry with payment, class, town demand and age profile data. */
export interface Stage2CargoData extends Stage1CargoData {}

/** Name of the shared age profile with the same values, or null for a custom profile. */
export function stage2AgeProfileName(age: CargoAgeProfile): CargoAgeProfileName | null {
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

/** Stage 2 view of one catalog cargo. Values are copied, never changed. */
export function toStage2CargoData(cargo: CargoTypeDef): Stage2CargoData {
  return Object.freeze({
    id: cargo.id,
    name: cargo.name,
    description: cargo.description,
    cargoClass: cargo.cargoClass,
    payRatePerUnitPerTile: cargo.payRatePerUnitPerTile,
    color: cargo.color,
    townDemand: cargo.townDemand,
    age: Object.freeze({
      freshDays: cargo.age.freshDays,
      decayPerDay: cargo.age.decayPerDay,
      spoilDays: cargo.age.spoilDays,
    }),
    ageProfile: stage2AgeProfileName(cargo.age),
  });
}

/** Stage 2 cargo data for every catalog cargo, in catalog order. */
export const STAGE2_CARGO_ROSTER: readonly Stage2CargoData[] = Object.freeze(
  CARGO_CATALOG.map(toStage2CargoData),
);

export const STAGE2_CARGO_BY_ID: ReadonlyMap<string, Stage2CargoData> = new Map(
  STAGE2_CARGO_ROSTER.map((cargo): [string, Stage2CargoData] => [cargo.id, cargo]),
);

/** Look up one Stage 2 cargo entry. Throws for unknown ids. */
export function getStage2CargoData(id: string): Stage2CargoData {
  const cargo = STAGE2_CARGO_BY_ID.get(id);
  if (!cargo) throw new Error(`Unknown Stage 2 cargo: ${id}`);
  return cargo;
}

/** Stage 2 cargos in one cargo class, in catalog order. */
export function stage2CargosInClass(cargoClass: CargoClass): Stage2CargoData[] {
  return STAGE2_CARGO_ROSTER.filter((cargo) => cargo.cargoClass === cargoClass);
}

/** Stage 2 cargos towns accept in one demand category, in catalog order. */
export function stage2CargosForTownDemand(category: TownDemandCategory): Stage2CargoData[] {
  return STAGE2_CARGO_ROSTER.filter((cargo) => cargo.townDemand === category);
}

/** Stage 2 cargos that share one age profile, in catalog order. */
export function stage2CargosWithAgeProfile(profile: CargoAgeProfileName): Stage2CargoData[] {
  return STAGE2_CARGO_ROSTER.filter((cargo) => cargo.ageProfile === profile);
}
