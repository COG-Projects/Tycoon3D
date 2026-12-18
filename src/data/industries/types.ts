// Industry data types for the Stage 2 industry roster (CRG-003).
// They build on the accepted industry catalog (src/data/industries/catalog.ts), which
// stays the single source of truth for industry values. Plain TypeScript data: no Three.js.

import type {
  ChainLink,
  IndustryChainDef,
  IndustryKind,
  IndustryLandscape,
  IndustryModelId,
  IndustryPlacement,
  IndustryStorage,
  IndustryTypeDef,
  RecipeDef,
  TileOffset,
} from './catalog';

export type {
  ChainLink,
  IndustryChainDef,
  IndustryKind,
  IndustryLandscape,
  IndustryModelId,
  IndustryPlacement,
  IndustryStorage,
  IndustryTypeDef,
  RecipeDef,
  TileOffset,
};

/** Stage 2 needs at least this many industry types for the living network. */
export const STAGE2_MIN_INDUSTRY_TYPES = 18;

/** Every industry kind in the Stage 2 roster. */
export const STAGE2_INDUSTRY_KINDS: readonly IndustryKind[] = Object.freeze([
  'producer',
  'processor',
  'consumer',
]);

/** Every landscape a Stage 2 industry can request. */
export const STAGE2_INDUSTRY_LANDSCAPES: readonly IndustryLandscape[] = Object.freeze([
  'flat',
  'hills',
  'forest',
  'town',
]);

/** One Stage 2 industry entry. Values come from the industry catalog. */
export interface Stage2IndustryData extends IndustryTypeDef {}
