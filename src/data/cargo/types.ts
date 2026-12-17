// Cargo data types for the Stage 1 simulation paths.
// They build on the accepted cargo catalog (src/data/cargo/catalog.ts), which stays
// the single source of truth for cargo values. Plain TypeScript data: no Three.js.

import {
  CARGO_AGE_PROFILES,
  type CargoAgeProfile,
  type CargoClass,
  type CargoTypeDef,
  type TownDemandCategory,
  type TownDemandType,
} from './catalog';

export type { CargoAgeProfile, CargoClass, CargoTypeDef, TownDemandCategory, TownDemandType };
export { CARGO_AGE_PROFILES };

/** Names of the shared age profiles in the cargo catalog. */
export type CargoAgeProfileName = keyof typeof CARGO_AGE_PROFILES;

/** One live cargo as the Stage 1 simulation paths read it. */
export interface Stage1CargoData {
  id: string;
  name: string;
  description: string;
  cargoClass: CargoClass;
  /** Payment per unit per tile at full freshness, before the time factor. */
  payRatePerUnitPerTile: number;
  color: number;
  /** Town demand category, or null when only industries buy this cargo. */
  townDemand: TownDemandCategory | null;
  /** Full-value days, decay per day and spoil day for this cargo. */
  age: CargoAgeProfile;
  /** Name of the shared age profile with the same values, or null for a custom profile. */
  ageProfile: CargoAgeProfileName | null;
}
