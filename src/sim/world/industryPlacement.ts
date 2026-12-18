// Industry placement and map distribution (CRG-013). Plain TypeScript, no Three.js.
//
// WLD-003 generators place every planned industry on a flat land pad, spread out and
// steered by the catalog placement hints, before towns are placed around them. This
// module is the CRG-013 view on top of that distribution:
// - placeIndustries runs one generator, map size and seed;
// - placeIndustriesForAllGenerators runs every generator for one map size and seed;
// - checkIndustryPlacement validates the distribution: all planned industry types once,
//   level land footprints with no overlap, hills and near-water placement hints met when
//   the map offers them, a playable spacing between industry centers, towns clear of
//   industry tiles and every catalog chain link covered by placed industries.
//
// Placement is deterministic: the same generator, map size and seed give the same map.

import {
  INDUSTRY_CHAINS as CATALOG_CHAINS,
  INDUSTRY_CATALOG,
} from '../../data/industries/catalog';
import { MAP_GENERATOR_IDS, type MapGeneratorId } from '../../data/maps/generators';
import { generateMap, type GeneratedMap } from './generators';
import { TOWN_PLACEMENT_RULES } from './townPlacement';
import { meetsPlacementHint, placementHintFor } from '../industryPlacement';
import type { IndustryState, TileCoord, TownState } from '../types';

export interface IndustryPlacementCheck {
  readonly ok: boolean;
  readonly errors: readonly string[];
}

// Minimum distance in tiles between two industry centers for a playable distribution.
// The generator prefers SETTINGS.industryMinDistance and relaxes toward this floor on
// crowded maps. It is also the smallest spacing in its placement step list that keeps
// footprints visually separate.
export const MIN_INDUSTRY_CENTER_DISTANCE = 4;

function isWhole(value: number): boolean {
  return Number.isInteger(value);
}

function inBounds(size: number, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < size && y < size;
}

function tileKey(size: number, x: number, y: number): number {
  return y * size + x;
}

function centroid(tiles: readonly TileCoord[]): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (const tile of tiles) {
    x += tile.x;
    y += tile.y;
  }
  const count = tiles.length || 1;
  return { x: x / count, y: y / count };
}

/** Run one map generator with its industry distribution. Deterministic per seed. */
export function placeIndustries(generatorId: MapGeneratorId, mapSize: number, seed: number): GeneratedMap {
  return generateMap(generatorId, mapSize, seed);
}

/** Run every generator at one map size and seed, in catalog order. */
export function placeIndustriesForAllGenerators(mapSize: number, seed: number): GeneratedMap[] {
  return MAP_GENERATOR_IDS.map((id) => generateMap(id, mapSize, seed));
}

/** Planned industry type ids in catalog order. */
export const PLANNED_INDUSTRY_TYPE_IDS: readonly string[] = Object.freeze(
  INDUSTRY_CATALOG.map((industry) => industry.id),
);

/**
 * Check an industry distribution against the CRG-013 acceptance checks.
 * Returns ok with no errors only when:
 * - every planned industry type appears exactly once;
 * - every footprint is in bounds on level land, does not overlap another industry;
 * - hills and near-water catalog hints are met on maps that can offer them;
 * - industry centers keep at least MIN_INDUSTRY_CENTER_DISTANCE tiles between them;
 * - towns keep TOWN_PLACEMENT_RULES.industryMargin tiles clear of industry tiles;
 * - every catalog chain industry type (both ends of every link) is placed.
 */
export function checkIndustryPlacement(
  heights: readonly number[],
  size: number,
  industries: readonly IndustryState[],
  towns: readonly TownState[] = [],
): IndustryPlacementCheck {
  const errors: string[] = [];
  if (!isWhole(size) || size < 1) {
    return { ok: false, errors: ['Map size must be a positive integer.'] };
  }
  if (!Array.isArray(heights) || heights.length !== size * size) {
    return { ok: false, errors: ['Heights must have mapSize * mapSize entries.'] };
  }
  if (!Array.isArray(industries)) {
    return { ok: false, errors: ['Industries must be an array.'] };
  }
  if (industries.length !== PLANNED_INDUSTRY_TYPE_IDS.length) {
    errors.push(`Expected ${PLANNED_INDUSTRY_TYPE_IDS.length} industries, got ${industries.length}.`);
  }

  const hasHills = heights.some((height) => height >= 2);
  const touchesWaterPossible = heights.some((height) => height <= 0);

  const ids = new Set<number>();
  const typeCounts = new Map<string, number>();
  const occupied = new Set<number>();
  const centers: Array<{ id: number; x: number; y: number }> = [];

  for (let index = 0; index < industries.length; index++) {
    const industry = industries[index]!;
    if (typeof industry.id !== 'number' || !isWhole(industry.id)) {
      errors.push(`Industry ${index} needs an integer id.`);
      continue;
    }
    if (ids.has(industry.id)) errors.push(`Duplicate industry id ${industry.id}.`);
    ids.add(industry.id);
    if (typeof industry.typeId !== 'string' || !PLANNED_INDUSTRY_TYPE_IDS.includes(industry.typeId)) {
      errors.push(`Industry ${industry.id} has an unknown type ${String(industry.typeId)}.`);
      continue;
    }
    typeCounts.set(industry.typeId, (typeCounts.get(industry.typeId) ?? 0) + 1);
    if (!Array.isArray(industry.tiles) || industry.tiles.length === 0) {
      errors.push(`Industry ${industry.id} needs a non-empty footprint.`);
      continue;
    }

    let padHeight = -1;
    let level = true;
    for (const tile of industry.tiles) {
      if (!isWhole(tile.x) || !isWhole(tile.y) || !inBounds(size, tile.x, tile.y)) {
        errors.push(`Industry ${industry.id} has an out-of-bounds tile.`);
        level = false;
        continue;
      }
      const key = tileKey(size, tile.x, tile.y);
      if (occupied.has(key)) errors.push(`Industry ${industry.id} overlaps another industry.`);
      occupied.add(key);
      const height = heights[key]!;
      if (height <= 0) {
        errors.push(`Industry ${industry.id} sits on water.`);
        level = false;
        continue;
      }
      if (padHeight === -1) padHeight = height;
      else if (height !== padHeight) level = false;
    }
    if (!level) errors.push(`Industry ${industry.id} footprint is not level.`);
    if (padHeight <= 0) errors.push(`Industry ${industry.id} has no valid land pad.`);

    const hint = placementHintFor(industry.typeId);
    const hintPossible =
      (!(hint.minPadHeight > 1) || hasHills) && (!hint.nearWater || touchesWaterPossible);
    if (hintPossible && level && !meetsPlacementHint(industry.typeId, heights, size, industry.tiles)) {
      errors.push(`Industry ${industry.id} does not meet its terrain placement hint.`);
    }

    centers.push({ id: industry.id, ...centroid(industry.tiles) });
  }

  for (const typeId of PLANNED_INDUSTRY_TYPE_IDS) {
    const count = typeCounts.get(typeId) ?? 0;
    if (count === 0) errors.push(`Missing industry type ${typeId}.`);
    if (count > 1) errors.push(`Industry type ${typeId} is placed ${count} times.`);
  }

  for (let a = 0; a < centers.length; a++) {
    for (let b = a + 1; b < centers.length; b++) {
      const first = centers[a]!;
      const second = centers[b]!;
      const distance = Math.hypot(first.x - second.x, first.y - second.y);
      if (distance < MIN_INDUSTRY_CENTER_DISTANCE) {
        errors.push(
          `Industries ${first.id} and ${second.id} are too close (${distance.toFixed(1)} < ${MIN_INDUSTRY_CENTER_DISTANCE} tiles).`,
        );
      }
    }
  }

  for (const chain of CATALOG_CHAINS) {
    for (const link of chain.links) {
      for (const industryTypeId of [link.from, link.to]) {
        if ((typeCounts.get(industryTypeId) ?? 0) !== 1) {
          errors.push(
            `Chain ${chain.id} needs industry type ${industryTypeId} for cargo ${link.cargoId}.`,
          );
        }
      }
    }
  }

  const margin = TOWN_PLACEMENT_RULES.industryMargin;
  const townTiles: TileCoord[] = [];
  for (const town of towns) {
    if (Array.isArray(town.buildings)) {
      for (const building of town.buildings) townTiles.push(building.tile);
    }
    if (town.tile) townTiles.push(town.tile);
  }
  for (const industry of industries) {
    for (const tile of industry.tiles) {
      for (const townTile of townTiles) {
        if (Math.abs(tile.x - townTile.x) <= margin && Math.abs(tile.y - townTile.y) <= margin) {
          errors.push(`Industry ${industry.id} is too close to a town.`);
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}
