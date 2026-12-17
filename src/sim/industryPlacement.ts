import { getIndustry, type IndustryLandscape } from '../data/industries/catalog';
import type { TileCoord } from './types';

// Placement hints come from the industry catalog. The generator uses the terrain rules
// below to steer hills and near-water industries, then falls back to any valid site so no
// industry type is dropped.
export interface PlacementHint {
  landscape: IndustryLandscape;
  minTownDistance: number;
  nearWater: boolean;
  // Lowest pad height that satisfies the hint. Hills types need a pad above height 1.
  minPadHeight: number;
}

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

// Placement hint for a live or catalog industry type. Throws for unknown ids.
export function placementHintFor(typeId: string): PlacementHint {
  const placement = getIndustry(typeId).placement;
  return {
    landscape: placement.landscape,
    minTownDistance: placement.minTownDistance,
    nearWater: placement.nearWater,
    minPadHeight: placement.landscape === 'hills' ? 2 : 1,
  };
}

// Common land height of a footprint when every tile is in bounds and sits on one land
// height. Returns -1 when the footprint leaves the map, touches water or has steps.
export function footprintPadHeight(
  heights: readonly number[],
  size: number,
  tiles: readonly TileCoord[],
): number {
  const first = tiles[0];
  if (!first) return -1;
  if (first.x < 0 || first.y < 0 || first.x >= size || first.y >= size) return -1;
  const pad = heights[first.y * size + first.x];
  if (pad <= 0) return -1;
  for (let i = 1; i < tiles.length; i++) {
    const t = tiles[i];
    if (t.x < 0 || t.y < 0 || t.x >= size || t.y >= size) return -1;
    if (heights[t.y * size + t.x] !== pad) return -1;
  }
  return pad;
}

// True when any footprint tile has water on a side (not a corner) inside the map.
export function footprintTouchesWater(
  heights: readonly number[],
  size: number,
  tiles: readonly TileCoord[],
): boolean {
  for (const t of tiles) {
    for (const [dx, dy] of NEIGHBOURS) {
      const x = t.x + dx;
      const y = t.y + dy;
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      if (heights[y * size + x] <= 0) return true;
    }
  }
  return false;
}

// True when a footprint satisfies the terrain part of a placement hint: hills types need a
// pad above height 1 and near-water types need a side next to water. Other hints add no
// terrain rule here.
export function checkPlacementHint(
  hint: PlacementHint,
  heights: readonly number[],
  size: number,
  tiles: readonly TileCoord[],
): boolean {
  const pad = footprintPadHeight(heights, size, tiles);
  if (pad < hint.minPadHeight) return false;
  if (hint.nearWater && !footprintTouchesWater(heights, size, tiles)) return false;
  return true;
}

// Look up the catalog hint for typeId and check it against the footprint.
export function meetsPlacementHint(
  typeId: string,
  heights: readonly number[],
  size: number,
  tiles: readonly TileCoord[],
): boolean {
  return checkPlacementHint(placementHintFor(typeId), heights, size, tiles);
}
