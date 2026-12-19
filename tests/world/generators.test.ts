import { describe, expect, test } from 'bun:test';
import { INDUSTRY_PLAN } from '../../src/data/industries';
import {
  DEFAULT_MAP_GENERATOR_ID,
  MAP_GENERATORS,
  MAP_GENERATORS_BY_ID,
  MAP_GENERATOR_IDS,
  getMapGenerator,
  isMapGeneratorId,
} from '../../src/data/maps/generators';
import { SETTINGS } from '../../src/data/settings';
import { checkWorld } from '../../src/sim/world/generate';
import {
  MAP_PREVIEW_SIZE,
  generateMap,
  generateMapWithPreview,
  previewMapGenerator,
  summarizeMap,
  type GeneratedMap,
  type GeneratedMapWithPreview,
  type MapGeneratorPreview,
} from '../../src/sim/world/generators';
import type { MapGeneratorId } from '../../src/data/maps/generators';

const SEED = 2024;
const SIZES = [128, 256] as const;
const cache = new Map<string, GeneratedMapWithPreview>();

function cached(id: MapGeneratorId, size: number, seed: number): GeneratedMapWithPreview {
  const key = `${id}:${size}:${seed}`;
  let entry = cache.get(key);
  if (!entry) {
    entry = generateMapWithPreview(id, size, seed);
    cache.set(key, entry);
  }
  return entry;
}

function largestLandComponentSize(heights: readonly number[], size: number): number {
  const count = size * size;
  const seen = new Uint8Array(count);
  const queue = new Int32Array(count);
  let best = 0;
  for (let start = 0; start < count; start++) {
    if (heights[start]! <= 0 || seen[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    while (head < tail) {
      const cur = queue[head++]!;
      const cx = cur % size;
      const cy = (cur - cx) / size;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const ni = ny * size + nx;
        if (heights[ni]! <= 0 || seen[ni]) continue;
        seen[ni] = 1;
        queue[tail++] = ni;
      }
    }
    if (tail > best) best = tail;
  }
  return best;
}

describe('WLD-003 map generators', () => {
  test('catalog defines three frozen generators with unique ids, names and descriptions', () => {
    expect(MAP_GENERATOR_IDS).toEqual(['lakes', 'valleys', 'islands']);
    expect(MAP_GENERATORS).toHaveLength(3);
    expect(MAP_GENERATORS.map((generator) => generator.id)).toEqual([...MAP_GENERATOR_IDS]);
    expect(new Set(MAP_GENERATORS.map((generator) => generator.name)).size).toBe(3);
    expect(new Set(MAP_GENERATORS.map((generator) => generator.description)).size).toBe(3);
    expect(new Set(MAP_GENERATORS.map((generator) => generator.feature)).size).toBe(3);
    expect(Object.isFrozen(MAP_GENERATOR_IDS)).toBe(true);
    expect(Object.isFrozen(MAP_GENERATORS)).toBe(true);
    for (const generator of MAP_GENERATORS) {
      expect(Object.isFrozen(generator)).toBe(true);
      expect(generator.name.length).toBeGreaterThan(0);
      expect(generator.description.length).toBeGreaterThan(0);
      expect(generator.feature.length).toBeGreaterThan(0);
      expect(MAP_GENERATORS_BY_ID[generator.id]).toBe(generator);
      expect(getMapGenerator(generator.id)).toBe(generator);
    }
    expect(Object.isFrozen(MAP_GENERATORS_BY_ID)).toBe(true);
    expect(DEFAULT_MAP_GENERATOR_ID).toBe('lakes');
    expect(isMapGeneratorId('lakes')).toBe(true);
    expect(isMapGeneratorId('valleys')).toBe(true);
    expect(isMapGeneratorId('islands')).toBe(true);
    expect(isMapGeneratorId('islands ')).toBe(false);
    expect(isMapGeneratorId('mountain')).toBe(false);
    expect(isMapGeneratorId(null)).toBe(false);
    expect(() => getMapGenerator('mountain')).toThrow(RangeError);
    expect(() => getMapGenerator('mountain')).toThrow('Unknown map generator');
    expect(() => getMapGenerator('')).toThrow(RangeError);
  });

  test('each generator makes deterministic, valid, playable maps at 128 and 256 and different seeds differ', () => {
    expect(MAP_PREVIEW_SIZE).toBe(16);
    for (const size of SIZES) {
      for (const id of MAP_GENERATOR_IDS) {
        const first = cached(id, size, SEED);
        const map = first.map;
        const preview = first.preview;

        expect(Object.isFrozen(first)).toBe(true);
        expect(Object.isFrozen(preview)).toBe(true);
        expect(Object.isFrozen(preview.preview)).toBe(true);
        expect(map.generatorId).toBe(id);
        expect(map.mapSize).toBe(size);
        expect(map.seed).toBe(SEED);
        expect(map.heights).toHaveLength(size * size);
        expect(map.heights.every((height) => Number.isInteger(height))).toBe(true);
        expect(map.heights.every((height) => height >= 0 && height <= SETTINGS.maxLandHeight)).toBe(true);
        expect(map.heights.some((height) => height === 0)).toBe(true);
        expect(map.heights.some((height) => height > 0)).toBe(true);
        expect(map.heights.some((height) => height === 1)).toBe(true);
        expect(map.industries).toHaveLength(INDUSTRY_PLAN.length);
        expect(map.industries.map((industry) => industry.typeId)).toEqual([...INDUSTRY_PLAN]);
        expect(map.towns.length).toBeGreaterThanOrEqual(4);
        expect(map.towns.length).toBeLessThanOrEqual(6);
        expect(map.nextId).toBe(map.firstTownId + map.towns.length);
        expect(checkWorld(map).ok).toBe(true);
        expect(checkWorld(map).errors).toEqual([]);

        // One connected land mass so roads and industries can reach every town.
        const landTiles = map.heights.reduce((count, height) => count + (height > 0 ? 1 : 0), 0);
        expect(largestLandComponentSize(map.heights, size)).toBe(landTiles);

        // Preview summary matches the map and exposes pure preview data.
        const summary = summarizeMap(map);
        expect(summary).toEqual(preview);
        expect(preview.generatorId).toBe(id);
        expect(preview.generatorName).toBe(getMapGenerator(id).name);
        expect(preview.description).toBe(getMapGenerator(id).description);
        expect(preview.feature).toBe(getMapGenerator(id).feature);
        expect(preview.mapSize).toBe(size);
        expect(preview.seed).toBe(SEED);
        expect(preview.tileCount).toBe(size * size);
        expect(preview.landTiles + preview.waterTiles).toBe(preview.tileCount);
        expect(preview.flatLandTiles + preview.hillTiles).toBe(preview.landTiles);
        expect(preview.waterTiles).toBeGreaterThan(0);
        expect(preview.landTiles).toBeGreaterThan(0);
        expect(preview.flatLandTiles).toBeGreaterThan(0);
        expect(preview.waterFraction).toBe(preview.waterTiles / preview.tileCount);
        expect(preview.landFraction).toBe(preview.landTiles / preview.tileCount);
        expect(preview.flatFraction).toBe(preview.flatLandTiles / preview.tileCount);
        expect(preview.hillFraction).toBe(preview.hillTiles / preview.tileCount);
        expect(preview.landFraction).toBeCloseTo(1 - preview.waterFraction, 12);
        expect(preview.enclosedWaterTiles).toBeGreaterThanOrEqual(0);
        expect(preview.enclosedWaterTiles).toBeLessThanOrEqual(preview.waterTiles);
        expect(preview.industryCount).toBe(INDUSTRY_PLAN.length);
        expect(preview.townCount).toBe(map.towns.length);
        expect(preview.townBuildingCount).toBe(
          map.towns.reduce((total, town) => total + town.buildings.length, 0),
        );
        expect(preview.nextId).toBe(map.nextId);
        expect(preview.playable).toBe(true);
        expect(preview.maxHeight).toBe(Math.max(...map.heights));
        expect(preview.minLandHeight).toBe(Math.min(...map.heights.filter((height) => height > 0)));
        expect(preview.maxHeight).toBeGreaterThanOrEqual(1);
        expect(preview.maxHeight).toBeLessThanOrEqual(SETTINGS.maxLandHeight);
        expect(preview.minLandHeight).toBeGreaterThanOrEqual(1);
        expect(preview.previewSize).toBe(16);
        expect(preview.preview).toHaveLength(256);
        expect(preview.preview.every((height) => Number.isInteger(height))).toBe(true);
        expect(preview.preview.every((height) => height >= 0 && height <= preview.maxHeight)).toBe(true);
        for (let gy = 0; gy < 16; gy++) {
          for (let gx = 0; gx < 16; gx++) {
            const x = Math.min(size - 1, Math.floor(((gx + 0.5) * size) / 16));
            const y = Math.min(size - 1, Math.floor(((gy + 0.5) * size) / 16));
            expect(preview.preview[gy * 16 + gx]).toBe(map.heights[y * size + x]);
          }
        }
        expect(preview.summaryText).toContain(preview.generatorName);
        expect(preview.summaryText).toContain(`${INDUSTRY_PLAN.length} industries`);
        expect(preview.summaryText).toContain(`${map.towns.length} towns`);
        expect(preview.summaryText).toContain('%');
        expect(preview.preview.join(',')).not.toBe('');

        // Same generator, size and seed generate the exact same map.
        const again: GeneratedMap = generateMap(id, size, SEED);
        expect(again.generatorId).toBe(id);
        expect(again.mapSize).toBe(size);
        expect(again.seed).toBe(SEED);
        expect(again.heights).toEqual(map.heights);
        expect(again.industries).toEqual(map.industries);
        expect(again.towns).toEqual(map.towns);
        expect(again.firstTownId).toBe(map.firstTownId);
        expect(again.nextId).toBe(map.nextId);
        expect(summarizeMap(again)).toEqual(preview);

        // A different seed changes the terrain.
        const other = generateMap(id, size, SEED + 1);
        expect(other.generatorId).toBe(id);
        expect(other.mapSize).toBe(size);
        expect(other.seed).toBe(SEED + 1);
        expect(other.heights).not.toEqual(map.heights);
        expect(checkWorld(other).ok).toBe(true);
      }
    }
  }, 60_000);

  test('generators produce distinct maps and terrain signatures at both map sizes', () => {
    for (const size of SIZES) {
      const results = MAP_GENERATOR_IDS.map((id) => cached(id, size, SEED));
      const [lakes, valleys, islands] = results as [
        GeneratedMapWithPreview,
        GeneratedMapWithPreview,
        GeneratedMapWithPreview,
      ];

      // Pairwise distinct worlds and preview thumbnails.
      for (let i = 0; i < results.length; i++) {
        for (let j = i + 1; j < results.length; j++) {
          expect(results[i]!.map.heights).not.toEqual(results[j]!.map.heights);
          expect(results[i]!.map.towns).not.toEqual(results[j]!.map.towns);
          expect(results[i]!.preview.preview).not.toEqual(results[j]!.preview.preview);
          expect(results[i]!.preview.summaryText).not.toBe(results[j]!.preview.summaryText);
        }
      }
      const previewKeys = new Set(
        results.map((result) => result.preview.preview.join(',')),
      );
      expect(previewKeys.size).toBe(3);

      // Lakes: low capped hills and enclosed lakes that are not reachable from the sea.
      expect(lakes.preview.maxHeight).toBeLessThanOrEqual(3);
      expect(lakes.preview.enclosedWaterTiles).toBeGreaterThan(0);
      expect(lakes.preview.lakeCount).toBeGreaterThan(0);
      expect(lakes.map.heights.some((height) => height === 2)).toBe(true);

      // Valleys: high ridges and much more hill land than the lakes lowlands.
      const valleyMax = valleys.preview.maxHeight;
      const lakeMax = lakes.preview.maxHeight;
      expect(valleyMax).toBeGreaterThan(lakeMax);
      expect(valleyMax).toBeGreaterThanOrEqual(4);
      expect(valleys.preview.hillTiles).toBeGreaterThan(0);
      expect(valleys.preview.hillFraction).toBeGreaterThan(lakes.preview.hillFraction);
      expect(valleys.preview.hillFraction).toBeGreaterThan(0.15);
      expect(valleys.preview.flatLandTiles).toBeGreaterThan(0);

      // Islands: playable map with sea channels and connected land bridges.
      expect(islands.preview.playable).toBe(true);
      expect(islands.preview.waterTiles).toBeGreaterThan(0);
      expect(islands.preview.lakeCount).toBeLessThan(lakes.preview.lakeCount);
      expect(islands.map.towns.length).toBeGreaterThanOrEqual(4);
      // Bridges leave one connected landmass across the carved channels.
      const islandLand = islands.map.heights.filter((height) => height > 0).length;
      expect(largestLandComponentSize(islands.map.heights, size)).toBe(islandLand);
      // Every generator keeps one connected land mass.
      for (const result of results) {
        const land = result.map.heights.filter((height) => height > 0).length;
        expect(largestLandComponentSize(result.map.heights, size)).toBe(land);
        expect(result.preview.playable).toBe(true);
      }
    }
  });

  test('preview API is deterministic, validates inputs and works with defaults', () => {
    const cachedPreview = cached('valleys', 128, SEED).preview;
    expect(previewMapGenerator('valleys', 128, SEED)).toEqual(cachedPreview);
    const withPreview = generateMapWithPreview('islands', 128, SEED);
    expect(withPreview.preview).toEqual(cached('islands', 128, SEED).preview);
    expect(withPreview.map.heights).toEqual(cached('islands', 128, SEED).map.heights);
    expect(() => generateMap('unknown' as MapGeneratorId, 128, SEED)).toThrow(RangeError);
    expect(() => previewMapGenerator('mountain', 128, SEED)).toThrow('Unknown map generator');
    expect(() => generateMap('lakes', 192, SEED)).toThrow(RangeError);
    expect(() => generateMap('lakes', 0, SEED)).toThrow(RangeError);
    expect(() => previewMapGenerator('valleys', Number.NaN, SEED)).toThrow(RangeError);
    expect(() => generateMapWithPreview('lakes', 64, SEED)).toThrow('Unsupported map size');

    // Invalid seeds normalize the same way as the rest of the simulation RNG helpers.
    const invalidSeedA = previewMapGenerator('lakes', 128, Number.NaN);
    const invalidSeedB = previewMapGenerator('lakes', 128, Number.NaN);
    expect(invalidSeedA).toEqual(invalidSeedB);
    expect(invalidSeedA.mapSize).toBe(128);
    expect(invalidSeedA.playable).toBe(true);

    // Defaults select the lakes generator on a 128 map with seed 1.
    const defaults = previewMapGenerator();
    expect(defaults.generatorId).toBe(DEFAULT_MAP_GENERATOR_ID);
    expect(defaults.generatorName).toBe('Lakes');
    expect(defaults.mapSize).toBe(128);
    expect(defaults.seed).toBe(1);
    expect(defaults.playable).toBe(true);

    // Kinds are valid preview summaries with plain numbers, arrays and strings.
    for (const preview of [cachedPreview] as MapGeneratorPreview[]) {
      expect(typeof preview.waterFraction).toBe('number');
      expect(Array.isArray(preview.preview)).toBe(true);
      expect(typeof preview.summaryText).toBe('string');
      expect(preview.playable).toBe(true);
    }
  });
});
