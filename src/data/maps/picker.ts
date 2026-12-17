import { normalizeSeed } from '../../sim/rng';
import { MAP_PREVIEW_SIZE, previewMapGenerator } from '../../sim/world/generators';
import {
  DEFAULT_MAP_SIZE,
  MAP_SIZE_LARGE,
  MAP_SIZE_SMALL,
  MAP_SIZES,
  type MapSizeSetting,
} from '../settings';
import {
  DEFAULT_MAP_GENERATOR_ID,
  MAP_GENERATORS,
  MAP_GENERATOR_IDS,
  getMapGenerator,
  isMapGeneratorId,
  type MapGeneratorDefinition,
  type MapGeneratorId,
} from './generators';

// WLD-004 seed preview and map picker data.
//
// Pure data and validation for the new game map picker:
// - generator, map size and seed choices with defaults,
// - strict validation and lenient sanitising for selections,
// - seed text parsing, stepping and random seed normalisation,
// - deterministic preview summaries and a 16 x 16 height thumbnail built from WLD-003.
//
// No DOM and no simulation state changes happen here. The panel in
// src/ui/panels/mapPicker.ts renders this data and calls callbacks on start or cancel.

export const MAP_PICKER_VERSION = 1 as const;
export const MAP_PICKER_DEFAULT_SEED = 1;
export const MAP_PICKER_SEED_MIN = 0;
export const MAP_PICKER_SEED_MAX = 0xffffffff;
export const MAP_PICKER_THUMBNAIL_SIZE = MAP_PREVIEW_SIZE;
export const MAP_PICKER_MIN_TOWNS = 4;
export const MAP_MAX_SEED_LABEL = '4294967295';

export const MAP_PICKER_RULES = Object.freeze({
  version: MAP_PICKER_VERSION,
  defaultSeed: MAP_PICKER_DEFAULT_SEED,
  minSeed: MAP_PICKER_SEED_MIN,
  maxSeed: MAP_PICKER_SEED_MAX,
  thumbnailSize: MAP_PICKER_THUMBNAIL_SIZE,
  minTowns: MAP_PICKER_MIN_TOWNS,
  generatorIds: MAP_GENERATOR_IDS,
  mapSizes: MAP_SIZES,
});

export type MapPickerGeneratorChoice = MapGeneratorDefinition;

export interface MapSizeChoice {
  readonly mapSize: MapSizeSetting;
  readonly label: string;
  readonly description: string;
}

export const MAP_PICKER_GENERATORS: readonly MapPickerGeneratorChoice[] = MAP_GENERATORS;

export const MAP_SIZE_CHOICES: readonly MapSizeChoice[] = Object.freeze(
  MAP_SIZES.map((mapSize) =>
    Object.freeze({
      mapSize,
      label: `${mapSize} × ${mapSize}`,
      description:
        mapSize === MAP_SIZE_SMALL
          ? 'Compact map with faster generation and a tight road network.'
          : 'Large map with more industries, towns and room to expand.',
    }),
  ),
);

export type MapPickerCellKind = 'water' | 'lowland' | 'hills';

export const MAP_PICKER_CELL_KINDS: readonly MapPickerCellKind[] = Object.freeze([
  'water',
  'lowland',
  'hills',
]);

export const MAP_PICKER_CELL_LABELS: Readonly<Record<MapPickerCellKind, string>> = Object.freeze({
  water: 'Water',
  lowland: 'Lowland',
  hills: 'Hills',
});

export interface MapPickerSelection {
  readonly generatorId: MapGeneratorId;
  readonly mapSize: MapSizeSetting;
  readonly seed: number;
}

export type MapPickerValidationResult =
  | { readonly ok: true; readonly selection: MapPickerSelection }
  | { readonly ok: false; readonly errors: readonly string[] };

export type MapPickerSeedParseResult =
  | { readonly ok: true; readonly seed: number }
  | { readonly ok: false; readonly error: string };

export interface MapPickerPreviewCell {
  readonly x: number;
  readonly y: number;
  readonly height: number;
  readonly kind: MapPickerCellKind;
}

export interface MapPickerPreview {
  readonly generatorId: MapGeneratorId;
  readonly generatorName: string;
  readonly generatorDescription: string;
  readonly generatorFeature: string;
  readonly mapSize: MapSizeSetting;
  readonly mapSizeLabel: string;
  readonly seed: number;
  readonly tileCount: number;
  readonly landTiles: number;
  readonly waterTiles: number;
  readonly flatLandTiles: number;
  readonly hillTiles: number;
  readonly landPercent: number;
  readonly waterPercent: number;
  readonly flatPercent: number;
  readonly hillPercent: number;
  readonly maxHeight: number;
  readonly lakeCount: number;
  readonly enclosedWaterTiles: number;
  readonly industryCount: number;
  readonly townCount: number;
  readonly townBuildingCount: number;
  readonly playable: boolean;
  readonly summaryText: string;
  readonly thumbnailSize: number;
  readonly cells: readonly MapPickerPreviewCell[];
  readonly warnings: readonly string[];
}

export function seedRangeError(): string {
  return `Seed must be a whole number from ${MAP_PICKER_SEED_MIN} to ${MAP_PICKER_SEED_MAX}.`;
}

export function isMapSizeSetting(value: unknown): value is MapSizeSetting {
  return value === MAP_SIZE_SMALL || value === MAP_SIZE_LARGE;
}

export function isValidPickerSeed(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MAP_PICKER_SEED_MIN &&
    value <= MAP_PICKER_SEED_MAX
  );
}

export function getMapGeneratorChoice(id: unknown): MapGeneratorDefinition {
  if (!isMapGeneratorId(id)) {
    throw new RangeError(`Unknown map generator: ${String(id)}.`);
  }
  return getMapGenerator(id);
}

export function getMapSizeChoice(mapSize: unknown): MapSizeChoice {
  if (!isMapSizeSetting(mapSize)) {
    throw new RangeError(`Unsupported map size: ${String(mapSize)}.`);
  }
  const choice = MAP_SIZE_CHOICES.find((entry) => entry.mapSize === mapSize);
  if (!choice) throw new RangeError(`Unsupported map size: ${String(mapSize)}.`);
  return choice;
}

export function createDefaultMapPickerSelection(): MapPickerSelection {
  return Object.freeze({
    generatorId: DEFAULT_MAP_GENERATOR_ID,
    mapSize: DEFAULT_MAP_SIZE,
    seed: MAP_PICKER_DEFAULT_SEED,
  });
}

export function formatMapPickerSeed(seed: number): string {
  const safe = isValidPickerSeed(seed) ? seed : MAP_PICKER_DEFAULT_SEED;
  return String(safe);
}

// Strict check for a complete selection with a whole seed in range.
export function validateMapPickerSelection(input: unknown): MapPickerValidationResult {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, errors: Object.freeze(['Map picker selection must be an object.']) };
  }
  const raw = input as Record<string, unknown>;
  const errors: string[] = [];
  const generatorId = raw.generatorId;
  if (!isMapGeneratorId(generatorId)) {
    errors.push(`Map generator must be one of: ${MAP_GENERATOR_IDS.join(', ')}.`);
  }
  const mapSize = raw.mapSize;
  if (!isMapSizeSetting(mapSize)) {
    errors.push(`Map size must be ${MAP_SIZE_SMALL} or ${MAP_SIZE_LARGE}.`);
  }
  const seed = raw.seed;
  if (!isValidPickerSeed(seed)) {
    errors.push(seedRangeError());
  }
  if (errors.length > 0) {
    return { ok: false, errors: Object.freeze(errors) };
  }
  return {
    ok: true,
    selection: Object.freeze({
      generatorId: generatorId as MapGeneratorId,
      mapSize: mapSize as MapSizeSetting,
      seed: seed as number,
    }),
  };
}

// Lenient selection for stored or partial input: each invalid field falls back to its default.
export function sanitizeMapPickerSelection(input: unknown): MapPickerSelection {
  const defaults = createDefaultMapPickerSelection();
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return defaults;
  const raw = input as Record<string, unknown>;
  const generatorId = isMapGeneratorId(raw.generatorId) ? raw.generatorId : defaults.generatorId;
  const mapSize = isMapSizeSetting(raw.mapSize) ? raw.mapSize : defaults.mapSize;
  let seed = defaults.seed;
  if (isValidPickerSeed(raw.seed)) {
    seed = raw.seed;
  } else if (typeof raw.seed === 'string') {
    const parsed = parseMapPickerSeedInput(raw.seed);
    if (parsed.ok) seed = parsed.seed;
  }
  return Object.freeze({ generatorId, mapSize, seed });
}

// Parse typed or numeric seed input. Only whole numbers from 0 to 2^32 - 1 are accepted.
export function parseMapPickerSeedInput(value: unknown): MapPickerSeedParseResult {
  if (typeof value === 'number') {
    if (isValidPickerSeed(value)) return { ok: true, seed: value };
    return { ok: false, error: seedRangeError() };
  }
  if (typeof value !== 'string') {
    return { ok: false, error: seedRangeError() };
  }
  const text = value.trim();
  if (text.length === 0) return { ok: false, error: 'Seed is required.' };
  if (!/^\d+$/.test(text)) return { ok: false, error: seedRangeError() };
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || !isValidPickerSeed(parsed)) {
    return { ok: false, error: seedRangeError() };
  }
  return { ok: true, seed: parsed };
}

export function nextMapGeneratorId(current: MapGeneratorId, step = 1): MapGeneratorId {
  const index = MAP_GENERATOR_IDS.indexOf(current);
  const base = index < 0 ? 0 : index;
  const offset = Number.isInteger(step) ? step : 1;
  const count = MAP_GENERATOR_IDS.length;
  const nextIndex = (((base + offset) % count) + count) % count;
  return MAP_GENERATOR_IDS[nextIndex] ?? DEFAULT_MAP_GENERATOR_ID;
}

export function nextMapSize(current: MapSizeSetting, step = 1): MapSizeSetting {
  const index = MAP_SIZES.indexOf(current);
  const base = index < 0 ? 0 : index;
  const offset = Number.isInteger(step) ? step : 1;
  const count = MAP_SIZES.length;
  const nextIndex = (((base + offset) % count) + count) % count;
  return MAP_SIZES[nextIndex] ?? DEFAULT_MAP_SIZE;
}

// Clamp a seed step to the valid seed range.
export function stepMapPickerSeed(seed: number, delta: number): number {
  const base = isValidPickerSeed(seed) ? seed : MAP_PICKER_DEFAULT_SEED;
  const change = Number.isInteger(delta) ? delta : 0;
  return Math.min(MAP_PICKER_SEED_MAX, Math.max(MAP_PICKER_SEED_MIN, base + change));
}

// Default seed source for the Random seed button; avoids Math.random so tests can inject one.
export function defaultMapPickerSeedSource(): number {
  return Date.now();
}

export function createRandomMapPickerSeed(
  source: () => number = defaultMapPickerSeedSource,
): number {
  let raw: number;
  try {
    raw = source();
  } catch {
    raw = MAP_PICKER_DEFAULT_SEED;
  }
  return normalizeSeed(raw);
}

function percent(fraction: number): number {
  if (!Number.isFinite(fraction)) return 0;
  return Math.round(fraction * 100);
}

function cellKindForHeight(height: number): MapPickerCellKind {
  if (height <= 0) return 'water';
  if (height === 1) return 'lowland';
  return 'hills';
}

// Build the deterministic preview view for a selection. Throws RangeError when the selection
// is invalid instead of guessing.
export function buildMapPickerPreview(input: unknown): MapPickerPreview {
  const checked = validateMapPickerSelection(input);
  if (!checked.ok) {
    throw new RangeError(`Invalid map picker selection: ${checked.errors.join(' ')}`);
  }
  const selection = checked.selection;
  const raw = previewMapGenerator(selection.generatorId, selection.mapSize, selection.seed);
  const sizeChoice = getMapSizeChoice(selection.mapSize);
  const thumbnailSize = raw.previewSize;
  const cells: MapPickerPreviewCell[] = [];
  for (let gy = 0; gy < thumbnailSize; gy++) {
    for (let gx = 0; gx < thumbnailSize; gx++) {
      const height = raw.preview[gy * thumbnailSize + gx] ?? 0;
      cells.push(
        Object.freeze({
          x: gx,
          y: gy,
          height,
          kind: cellKindForHeight(height),
        }),
      );
    }
  }
  const warnings: string[] = [];
  if (!raw.playable) {
    warnings.push('This map is not playable with the current generator settings.');
  }
  if (raw.townCount < MAP_PICKER_MIN_TOWNS) {
    warnings.push(`Only ${raw.townCount} towns are placed; at least ${MAP_PICKER_MIN_TOWNS} are needed.`);
  }
  if (raw.industryCount === 0) {
    warnings.push('No industries are placed on this map.');
  }
  const preview: MapPickerPreview = {
    generatorId: selection.generatorId,
    generatorName: raw.generatorName,
    generatorDescription: raw.description,
    generatorFeature: raw.feature,
    mapSize: selection.mapSize,
    mapSizeLabel: sizeChoice.label,
    seed: selection.seed,
    tileCount: raw.tileCount,
    landTiles: raw.landTiles,
    waterTiles: raw.waterTiles,
    flatLandTiles: raw.flatLandTiles,
    hillTiles: raw.hillTiles,
    landPercent: percent(raw.landFraction),
    waterPercent: percent(raw.waterFraction),
    flatPercent: percent(raw.flatFraction),
    hillPercent: percent(raw.hillFraction),
    maxHeight: raw.maxHeight,
    lakeCount: raw.lakeCount,
    enclosedWaterTiles: raw.enclosedWaterTiles,
    industryCount: raw.industryCount,
    townCount: raw.townCount,
    townBuildingCount: raw.townBuildingCount,
    playable: raw.playable,
    summaryText: raw.summaryText,
    thumbnailSize,
    cells: Object.freeze(cells),
    warnings: Object.freeze(warnings),
  };
  return Object.freeze(preview);
}
