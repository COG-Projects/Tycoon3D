import type { GameState } from '../types';

// RD-019 water depth map. Plain TypeScript, no Three.js.
//
// Depth comes from the height map (FLT-015 section 6.1). Water tiles have a height of
// 0 or less (SLOPE_RULES.waterHeight is 0); land tiles have a height above 0.
// - Depth 0 (shore): water tile with land in a 4-neighbour tile.
// - Depth 1 (coastal): water tile that is not next to land, but has land within 2 tiles
//   (Chebyshev distance, so the ring around the shore is 2 tiles thick).
// - Depth 2 (deep): water tile with no land within 2 tiles.
// Land tiles and tiles outside the map report -1 (WATER_DEPTH_RULES.landDepth).
//
// The depth map and water version derive only from the height map, so saves never store
// water tiles. The water version is a deterministic hash of the height map; water paths
// cache by route, water version and ship draft.

export type WaterDepth = 0 | 1 | 2;

export const WATER_DEPTH_RULES = Object.freeze({
  shoreDepth: 0 as WaterDepth,
  coastalDepth: 1 as WaterDepth,
  deepDepth: 2 as WaterDepth,
  landDepth: -1,
  maxDepth: 2 as WaterDepth,
  coastalRange: 2,
});

export const WATER_DEPTHS: readonly WaterDepth[] = Object.freeze([0, 1, 2]);

const NEIGHBORS_4: readonly (readonly [number, number])[] = Object.freeze([
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
]);

export function isWaterDepth(value: unknown): value is WaterDepth {
  return value === 0 || value === 1 || value === 2;
}

/** True when a height value is water (0 or less). */
export function isWaterHeight(height: unknown): boolean {
  return typeof height === 'number' && Number.isFinite(height) && height <= 0;
}

/** True when heights is a full, finite height map for mapSize. */
export function isValidWaterTerrain(
  heights: unknown,
  mapSize: unknown,
): heights is readonly number[] {
  return (
    typeof mapSize === 'number' &&
    Number.isInteger(mapSize) &&
    mapSize >= 1 &&
    Array.isArray(heights) &&
    heights.length === mapSize * mapSize &&
    heights.every((height) => typeof height === 'number' && Number.isFinite(height))
  );
}

function inBounds(size: number, x: number, y: number): boolean {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < size && y < size;
}

export function isLandTile(
  heights: readonly number[],
  mapSize: number,
  x: number,
  y: number,
): boolean {
  if (!isValidWaterTerrain(heights, mapSize) || !inBounds(mapSize, x, y)) return false;
  const height = heights[y * mapSize + x];
  return typeof height === 'number' && Number.isFinite(height) && height > 0;
}

export function isWaterTile(
  heights: readonly number[],
  mapSize: number,
  x: number,
  y: number,
): boolean {
  if (!isValidWaterTerrain(heights, mapSize) || !inBounds(mapSize, x, y)) return false;
  return isWaterHeight(heights[y * mapSize + x]);
}

// Private fast-path helpers. Callers must validate the terrain once with
// isValidWaterTerrain first; these helpers skip the whole-map check, so a map build
// validates the terrain once instead of once per tile and per neighbour.
function isLandAtValid(heights: readonly number[], mapSize: number, x: number, y: number): boolean {
  if (!inBounds(mapSize, x, y)) return false;
  const height = heights[y * mapSize + x];
  return typeof height === 'number' && Number.isFinite(height) && height > 0;
}

function waterDepthAtValid(
  heights: readonly number[],
  mapSize: number,
  x: number,
  y: number,
): number {
  if (!inBounds(mapSize, x, y)) return WATER_DEPTH_RULES.landDepth;
  if (!isWaterHeight(heights[y * mapSize + x])) return WATER_DEPTH_RULES.landDepth;
  // Depth 0: land next to this water tile (4-neighbour).
  for (const [dx, dy] of NEIGHBORS_4) {
    if (isLandAtValid(heights, mapSize, x + dx, y + dy)) return WATER_DEPTH_RULES.shoreDepth;
  }
  // Depth 1: land within 2 tiles (Chebyshev distance).
  const range = WATER_DEPTH_RULES.coastalRange;
  for (let dy = -range; dy <= range; dy++) {
    for (let dx = -range; dx <= range; dx++) {
      if (dx === 0 && dy === 0) continue;
      if (isLandAtValid(heights, mapSize, x + dx, y + dy)) return WATER_DEPTH_RULES.coastalDepth;
    }
  }
  return WATER_DEPTH_RULES.deepDepth;
}

/**
 * Water depth at a tile: 0 shore, 1 coastal, 2 deep, -1 for land or outside the map.
 * Returns -1 when the height map is invalid.
 */
export function waterDepthAt(
  heights: readonly number[],
  mapSize: number,
  x: number,
  y: number,
): number {
  if (!isValidWaterTerrain(heights, mapSize)) return WATER_DEPTH_RULES.landDepth;
  return waterDepthAtValid(heights, mapSize, x, y);
}

/**
 * Build the full depth map for a height map. Length is mapSize * mapSize: depth 0, 1 or 2
 * for water tiles and -1 for land tiles. Returns an empty list for an invalid height map.
 * Validates the terrain once, then uses the private fast path for every tile.
 */
export function buildWaterDepthMap(heights: readonly number[], mapSize: number): number[] {
  if (!isValidWaterTerrain(heights, mapSize)) return [];
  const depths = new Array<number>(mapSize * mapSize).fill(WATER_DEPTH_RULES.landDepth);
  for (let y = 0; y < mapSize; y++) {
    for (let x = 0; x < mapSize; x++) {
      const index = y * mapSize + x;
      if (!isWaterHeight(heights[index])) continue;
      depths[index] = waterDepthAtValid(heights, mapSize, x, y);
    }
  }
  return depths;
}

/** Frozen depth map derived from a game state height map. Empty list when invalid. */
export function getWaterDepthMap(
  state: Pick<GameState, 'heights' | 'mapSize'> | null | undefined,
): readonly number[] {
  if (!state || !isValidWaterTerrain(state.heights, state.mapSize)) {
    return Object.freeze([]) as readonly number[];
  }
  return Object.freeze(buildWaterDepthMap(state.heights, state.mapSize)) as readonly number[];
}

/** Depth at a tile of a game state: 0 shore, 1 coastal, 2 deep, -1 land or invalid. */
export function depthAt(
  state: Pick<GameState, 'heights' | 'mapSize'> | null | undefined,
  x: number,
  y: number,
): number {
  if (!state || !isValidWaterTerrain(state.heights, state.mapSize)) {
    return WATER_DEPTH_RULES.landDepth;
  }
  return waterDepthAt(state.heights, state.mapSize, x, y);
}

/**
 * A ship with this draft can use a tile with this depth. Draft 0 uses any water tile
 * (depth 0 or more), draft 1 needs coastal water (depth 1 or more) and draft 2 needs
 * deep water (depth 2). Land (-1) is never usable.
 */
export function canShipUseTile(depth: unknown, draft: unknown): boolean {
  if (typeof depth !== 'number' || typeof draft !== 'number') return false;
  if (!Number.isInteger(depth) || !Number.isInteger(draft)) return false;
  if (depth < 0 || depth > WATER_DEPTH_RULES.maxDepth) return false;
  if (draft < 0 || draft > WATER_DEPTH_RULES.maxDepth) return false;
  return depth >= draft;
}

/**
 * Deterministic water version from the height map. Changes when any height changes.
 * Format: "w1:<8 hex digits>". Invalid terrain returns "w1:invalid".
 */
export function waterMapVersion(heights: readonly number[], mapSize: number): string {
  if (!isValidWaterTerrain(heights, mapSize)) return 'w1:invalid';
  let hash = 0x811c9dc5;
  const mix = (value: number): void => {
    hash ^= value & 0xff;
    hash = Math.imul(hash, 0x01000193);
    hash ^= Math.floor(value / 256) & 0xff;
    hash = Math.imul(hash, 0x01000193);
  };
  mix(mapSize);
  for (let i = 0; i < heights.length; i++) mix(Math.round(heights[i]! * 1000));
  return `w1:${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/** Water version for a game state. Invalid state returns "w1:invalid". */
export function waterVersionOf(
  state: Pick<GameState, 'heights' | 'mapSize'> | null | undefined,
): string {
  if (!state || !isValidWaterTerrain(state.heights, state.mapSize)) return 'w1:invalid';
  return waterMapVersion(state.heights, state.mapSize);
}
