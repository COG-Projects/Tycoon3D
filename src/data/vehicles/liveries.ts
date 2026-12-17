import type { TransportKind, TruckVehicleType, VehicleType } from './types';

// Data-driven company liveries for trucks, trains, planes and boats.
// Color values are 24-bit RGB numbers, the same format as vehicle type colors.
// Plain TypeScript data, no Three.js imports.

export const LIVERY_PATTERNS = ['solid', 'stripe', 'split', 'band'] as const;
export type LiveryPattern = (typeof LIVERY_PATTERNS)[number];

export function isLiveryPattern(v: unknown): v is LiveryPattern {
  return typeof v === 'string' && (LIVERY_PATTERNS as readonly string[]).includes(v);
}

// Okabe-Ito colors: a recognized palette that stays distinct for common color vision deficiencies.
export const COLOR_BLIND_SAFE_BASE_COLORS = [
  0xe69f00, // orange
  0x56b4e9, // sky blue
  0x009e73, // bluish green
  0xf0e442, // yellow
  0x0072b2, // blue
  0xd55e00, // vermillion
  0xcc79a7, // reddish purple
  0x000000, // black
] as const;

export interface LiveryPalette {
  id: string;
  name: string;
  description: string;
  primaryColor: number;
  secondaryColor: number;
  pattern: LiveryPattern;
  // True for palettes that use only COLOR_BLIND_SAFE_BASE_COLORS.
  colorBlindSafe: boolean;
}

export const LIVERIES: readonly LiveryPalette[] = [
  {
    id: 'company_red',
    name: 'Classic Red',
    description: 'Warm red body with a cream stripe.',
    primaryColor: 0xd6493a,
    secondaryColor: 0xf1ede2,
    pattern: 'stripe',
    colorBlindSafe: false,
  },
  {
    id: 'ocean_blue',
    name: 'Ocean Blue',
    description: 'Deep blue body with a pale trim.',
    primaryColor: 0x2f6fb0,
    secondaryColor: 0xf2f5f8,
    pattern: 'solid',
    colorBlindSafe: false,
  },
  {
    id: 'forest_green',
    name: 'Forest Green',
    description: 'Green body split with light sage panels.',
    primaryColor: 0x3f7d4e,
    secondaryColor: 0xe8f0e3,
    pattern: 'split',
    colorBlindSafe: false,
  },
  {
    id: 'sunset_orange',
    name: 'Sunset Orange',
    description: 'Bright orange body with charcoal bands.',
    primaryColor: 0xd97a2b,
    secondaryColor: 0x3a2f2b,
    pattern: 'band',
    colorBlindSafe: false,
  },
  {
    id: 'royal_purple',
    name: 'Royal Purple',
    description: 'Purple body with a cream accent.',
    primaryColor: 0x6a4c93,
    secondaryColor: 0xf0e6d2,
    pattern: 'stripe',
    colorBlindSafe: false,
  },
  {
    id: 'graphite_gold',
    name: 'Graphite Gold',
    description: 'Charcoal body with gold bands.',
    primaryColor: 0x3a3f44,
    secondaryColor: 0xe0b84a,
    pattern: 'band',
    colorBlindSafe: false,
  },
  {
    id: 'coastal_teal',
    name: 'Coastal Teal',
    description: 'Teal body with warm white trim.',
    primaryColor: 0x2f8f83,
    secondaryColor: 0xf4f0df,
    pattern: 'solid',
    colorBlindSafe: false,
  },
  {
    id: 'desert_sand',
    name: 'Desert Sand',
    description: 'Sand body split with dark brown panels.',
    primaryColor: 0xc9a25a,
    secondaryColor: 0x5b4636,
    pattern: 'split',
    colorBlindSafe: false,
  },
  {
    id: 'cb_orange_blue',
    name: 'Safe Orange and Blue',
    description: 'Color-blind-safe orange body with blue stripes.',
    primaryColor: 0xe69f00,
    secondaryColor: 0x0072b2,
    pattern: 'stripe',
    colorBlindSafe: true,
  },
  {
    id: 'cb_sky_vermillion',
    name: 'Safe Sky and Vermillion',
    description: 'Color-blind-safe sky blue body split with vermillion.',
    primaryColor: 0x56b4e9,
    secondaryColor: 0xd55e00,
    pattern: 'split',
    colorBlindSafe: true,
  },
  {
    id: 'cb_green_black',
    name: 'Safe Green and Black',
    description: 'Color-blind-safe bluish green body with black bands.',
    primaryColor: 0x009e73,
    secondaryColor: 0x000000,
    pattern: 'band',
    colorBlindSafe: true,
  },
  {
    id: 'cb_yellow_blue',
    name: 'Safe Yellow and Blue',
    description: 'Color-blind-safe yellow body with blue trim.',
    primaryColor: 0xf0e442,
    secondaryColor: 0x0072b2,
    pattern: 'solid',
    colorBlindSafe: true,
  },
  {
    id: 'cb_purple_sky',
    name: 'Safe Purple and Sky',
    description: 'Color-blind-safe reddish purple body with sky blue bands.',
    primaryColor: 0xcc79a7,
    secondaryColor: 0x56b4e9,
    pattern: 'band',
    colorBlindSafe: true,
  },
];

export const DEFAULT_LIVERY_ID = 'company_red';
export const CUSTOM_LIVERY_ID = 'custom';

export function getLivery(id: string): LiveryPalette {
  const palette = LIVERIES.find((livery) => livery.id === id);
  if (!palette) throw new Error(`Unknown livery: ${id}`);
  return palette;
}

export function listLiveries(options: { colorBlindSafeOnly?: boolean } = {}): LiveryPalette[] {
  return options.colorBlindSafeOnly ? LIVERIES.filter((livery) => livery.colorBlindSafe) : [...LIVERIES];
}

export function getColorBlindSafeLiveries(): LiveryPalette[] {
  return listLiveries({ colorBlindSafeOnly: true });
}

// Saved company livery choice. Plain JSON data so the save can store it as-is.
export interface CompanyLivery {
  // Preset palette ID, or CUSTOM_LIVERY_ID for player-picked colors.
  liveryId: string;
  primaryColor: number;
  secondaryColor: number;
  pattern: LiveryPattern;
  colorBlindSafe: boolean;
}

export function createCompanyLivery(paletteId: string = DEFAULT_LIVERY_ID): CompanyLivery {
  const palette = getLivery(paletteId);
  return {
    liveryId: palette.id,
    primaryColor: palette.primaryColor,
    secondaryColor: palette.secondaryColor,
    pattern: palette.pattern,
    colorBlindSafe: palette.colorBlindSafe,
  };
}

export function createCustomLivery(
  primaryColor: number,
  secondaryColor: number,
  pattern: LiveryPattern = 'solid',
): CompanyLivery {
  if (!isColor(primaryColor) || !isColor(secondaryColor)) {
    throw new Error('Company colors must be 24-bit RGB integers.');
  }
  if (!isLiveryPattern(pattern)) throw new Error(`Unknown livery pattern: ${String(pattern)}`);
  return {
    liveryId: CUSTOM_LIVERY_ID,
    primaryColor,
    secondaryColor,
    pattern,
    colorBlindSafe: false,
  };
}

export interface VehicleLiveryColors {
  primaryColor: number;
  secondaryColor: number;
  pattern: LiveryPattern;
}

export interface TruckLiveryColors {
  // Truck cab color and box/body color for the renderer.
  cabColor: number;
  boxColor: number;
  pattern: LiveryPattern;
}

// Colors for one vehicle unit. Trucks use both company livery colors (cab and box).
// Trains (loco and wagons), planes and boats use the company primary with the type accent.
export function getVehicleLiveryColors(livery: CompanyLivery, type: VehicleType): VehicleLiveryColors {
  if (type.transport === 'truck') {
    return {
      primaryColor: livery.primaryColor,
      secondaryColor: livery.secondaryColor,
      pattern: livery.pattern,
    };
  }
  return {
    primaryColor: livery.primaryColor,
    secondaryColor: type.secondaryColor,
    pattern: livery.pattern,
  };
}

// Truck renderer helper: chosen company livery sets cabColor and boxColor.
export function getTruckLiveryColors(livery: CompanyLivery, type: TruckVehicleType): TruckLiveryColors {
  if (type.transport !== 'truck') throw new Error('Truck livery needs a truck type.');
  return {
    cabColor: livery.primaryColor,
    boxColor: livery.secondaryColor,
    pattern: livery.pattern,
  };
}

// Company livery transport coverage. All four modes use the same saved livery choice.
export const LIVERY_TRANSPORTS: readonly TransportKind[] = ['truck', 'train', 'plane', 'boat'];

export function validateCompanyLivery(value: unknown): CompanyLivery | null {
  if (!isRecord(value)) return null;
  const liveryId = value.liveryId;
  const primaryColor = value.primaryColor;
  const secondaryColor = value.secondaryColor;
  const pattern = value.pattern;
  const colorBlindSafe = value.colorBlindSafe;
  if (typeof liveryId !== 'string' || liveryId.length === 0) return null;
  if (!isColor(primaryColor) || !isColor(secondaryColor)) return null;
  if (!isLiveryPattern(pattern)) return null;
  if (typeof colorBlindSafe !== 'boolean') return null;

  if (liveryId === CUSTOM_LIVERY_ID) {
    if (colorBlindSafe) return null;
    return { liveryId, primaryColor, secondaryColor, pattern, colorBlindSafe };
  }

  const palette = LIVERIES.find((livery) => livery.id === liveryId);
  if (!palette) return null;
  if (
    palette.primaryColor !== primaryColor ||
    palette.secondaryColor !== secondaryColor ||
    palette.pattern !== pattern ||
    palette.colorBlindSafe !== colorBlindSafe
  ) {
    return null;
  }
  return { liveryId, primaryColor, secondaryColor, pattern, colorBlindSafe };
}

export function serializeCompanyLivery(livery: CompanyLivery): string {
  const valid = validateCompanyLivery(livery);
  if (!valid) throw new Error('Company livery is not valid.');
  return JSON.stringify(valid);
}

export function parseCompanyLivery(serialized: string): CompanyLivery | null {
  let raw: unknown;
  try {
    raw = JSON.parse(serialized);
  } catch {
    return null;
  }
  return validateCompanyLivery(raw);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isColor(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffff;
}
