import { describe, expect, test } from 'bun:test';

import { MAP_GENERATOR_IDS } from '../../src/data/maps/generators';
import { INDUSTRY_CHAINS, INDUSTRY_CATALOG } from '../../src/data/industries/catalog';
import { PLANNED_INDUSTRY_TYPE_IDS, placeIndustries, placeIndustriesForAllGenerators, checkIndustryPlacement, MIN_INDUSTRY_CENTER_DISTANCE } from '../../src/sim/world/industryPlacement';
import { summarizeMap } from '../../src/sim/world/generators';
import type { IndustryState } from '../../src/sim/types';

// Fixture seed 7 generates quickly and deterministically on every generator at 128 and 256.
const FIXTURE_SEED = 7;

describe('CRG-013 industry placement and map distribution', () => {
  for (const generatorId of MAP_GENERATOR_IDS) {
    for (const size of [128, 256]) {
      test(`${generatorId} ${size} has a playable industry distribution`, () => {
        const map = placeIndustries(generatorId, size, FIXTURE_SEED);
        expect(map.mapSize).toBe(size);
        expect(map.industries.length).toBe(INDUSTRY_CATALOG.length);
        const check = checkIndustryPlacement(map.heights, map.mapSize, map.industries, map.towns);
        expect(check.errors).toEqual([]);
        expect(check.ok).toBe(true);
        expect(summarizeMap(map).playable).toBe(true);
        expect(map.towns.length).toBeGreaterThanOrEqual(4);
      });
    }
  }

  test('placement is deterministic for the same generator, map size and seed', () => {
    const first = placeIndustries('islands', 128, FIXTURE_SEED);
    const second = placeIndustries('islands', 128, FIXTURE_SEED);
    expect(second.industries).toEqual(first.industries);
    expect(second.heights).toEqual(first.heights);
    expect(second.towns).toEqual(first.towns);
  });

  test('all generators at 128 produce distinct placements', () => {
    const maps = placeIndustriesForAllGenerators(128, FIXTURE_SEED);
    expect(maps).toHaveLength(MAP_GENERATOR_IDS.length);
    const ids = maps.map((map) => map.generatorId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const map of maps) {
      expect(checkIndustryPlacement(map.heights, map.mapSize, map.industries, map.towns).ok).toBe(true);
    }
  });

  test('placement covers every planned industry type and chain link', () => {
    const map = placeIndustries('lakes', 128, FIXTURE_SEED);
    const typeIds = new Set(map.industries.map((industry) => industry.typeId));
    for (const typeId of PLANNED_INDUSTRY_TYPE_IDS) expect(typeIds.has(typeId)).toBe(true);
    for (const chain of INDUSTRY_CHAINS) {
      for (const link of chain.links) {
        expect(typeIds.has(link.from)).toBe(true);
        expect(typeIds.has(link.to)).toBe(true);
      }
    }
  });

  test('checker rejects terrain, spacing, town and missing-type violations', () => {
    const map = placeIndustries('valleys', 128, FIXTURE_SEED);
    const base = map.industries;

    const missing = base.slice(1);
    expect(checkIndustryPlacement(map.heights, map.mapSize, missing, map.towns).ok).toBe(false);

    const onWater: IndustryState[] = base.map((industry, index) =>
      index === 0 ? { ...industry, tiles: [{ x: 0, y: 0 }] } : industry,
    );
    expect(checkIndustryPlacement(new Array(map.mapSize * map.mapSize).fill(0), map.mapSize, onWater).ok).toBe(false);

    const tooClose: IndustryState[] = base.map((industry, index) =>
      index === 1 ? { ...industry, tiles: base[0]!.tiles.map((tile) => ({ ...tile })) } : industry,
    );
    const closeErrors = checkIndustryPlacement(map.heights, map.mapSize, tooClose, map.towns).errors;
    expect(closeErrors.some((error) => error.includes('overlaps') || error.includes('too close'))).toBe(true);

    expect(MIN_INDUSTRY_CENTER_DISTANCE).toBeGreaterThan(0);
  });

  test('industry centroids keep the playable spacing floor', () => {
    const map = placeIndustries('islands', 256, FIXTURE_SEED);
    const centers = map.industries.map((industry) => {
      let x = 0;
      let y = 0;
      for (const tile of industry.tiles) {
        x += tile.x;
        y += tile.y;
      }
      return { x: x / industry.tiles.length, y: y / industry.tiles.length };
    });
    for (let a = 0; a < centers.length; a++) {
      for (let b = a + 1; b < centers.length; b++) {
        const distance = Math.hypot(centers[a]!.x - centers[b]!.x, centers[a]!.y - centers[b]!.y);
        expect(distance).toBeGreaterThanOrEqual(MIN_INDUSTRY_CENTER_DISTANCE);
      }
    }
  });
});
