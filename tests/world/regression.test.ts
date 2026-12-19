import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { INDUSTRY_PLAN } from '../../src/data/industries';
import {
  MAP_GENERATOR_IDS,
  getMapGenerator,
  type MapGeneratorId,
} from '../../src/data/maps/generators';
import { SETTINGS } from '../../src/data/settings';
import { checkWorld } from '../../src/sim/world/generate';
import {
  generateMap,
  summarizeMap,
  type GeneratedMap,
  type MapGeneratorPreview,
} from '../../src/sim/world/generators';

// WLD-010 world gen regression seeds.
//
// Fixed generator, map size and seed cases lock down:
// - heights (whole levels, water/land/flat/hill counts, connected land, max height),
// - water (water tiles, water fraction, preview counts and sampled thumbnail),
// - industries (all planned types, pad heights, footprints, anchors, no overlap),
// - towns (buildings on flat lowland, center building, no overlap, ids and names),
// - preview summaries and SHA-256 fingerprints of heights, industries, towns and preview.
//
// Any drift in terrain, industry or town generation changes a hash and fails these tests.
// Non-determinism fails the fresh-generation comparison. Update the golden table only when a
// card asks for a deliberate world generation change.

interface GoldenSeed {
  readonly generatorId: MapGeneratorId;
  readonly mapSize: 128 | 256;
  readonly seed: number;
  readonly heights: string;
  readonly industries: string;
  readonly towns: string;
  readonly preview: string;
  readonly waterTiles: number;
  readonly flatLandTiles: number;
  readonly hillTiles: number;
  readonly maxHeight: number;
  readonly lakeCount: number;
  readonly townCount: number;
  readonly townBuildingCount: number;
  readonly firstTownId: number;
  readonly nextId: number;
  readonly playable: boolean;
}

const GOLDEN_SEEDS: readonly GoldenSeed[] = [
  {
    generatorId: 'lakes',
    mapSize: 128,
    seed: 1,
    heights: 'b272e7c0946eb973',
    industries: '5a13fb6f71caf0b9',
    towns: 'be7eadeff98a5235',
    preview: '7e451643c90aeb5a',
    waterTiles: 10975,
    flatLandTiles: 4541,
    hillTiles: 868,
    maxHeight: 3,
    lakeCount: 11,
    townCount: 6,
    townBuildingCount: 85,
    firstTownId: 25,
    nextId: 31,
    playable: true,
  },
  {
    generatorId: 'valleys',
    mapSize: 128,
    seed: 7,
    heights: 'd3a89b18e9ab3d84',
    industries: '784b54727559c924',
    towns: '4efbdf8adc8d03d5',
    preview: '16871a0ed2bcc3e2',
    waterTiles: 9217,
    flatLandTiles: 3322,
    hillTiles: 3845,
    maxHeight: 6,
    lakeCount: 4,
    townCount: 6,
    townBuildingCount: 85,
    firstTownId: 25,
    nextId: 31,
    playable: true,
  },
  {
    generatorId: 'islands',
    mapSize: 128,
    seed: 42,
    heights: '02f1f9db670a3391',
    industries: 'ce3f4b96d7114734',
    towns: '0955eef46c29992f',
    preview: '21f2e04f5e864de0',
    waterTiles: 9064,
    flatLandTiles: 3776,
    hillTiles: 3544,
    maxHeight: 6,
    lakeCount: 3,
    townCount: 6,
    townBuildingCount: 85,
    firstTownId: 25,
    nextId: 31,
    playable: true,
  },
  {
    generatorId: 'lakes',
    mapSize: 128,
    seed: 1337,
    heights: 'ff51cd086be446ff',
    industries: '95732204aa564a48',
    towns: 'e2092b5de5e2bc0f',
    preview: '1e603fefc874a29a',
    waterTiles: 9054,
    flatLandTiles: 4707,
    hillTiles: 2623,
    maxHeight: 3,
    lakeCount: 16,
    townCount: 6,
    townBuildingCount: 85,
    firstTownId: 25,
    nextId: 31,
    playable: true,
  },
  {
    generatorId: 'valleys',
    mapSize: 128,
    seed: 2024,
    heights: '92a4615f6c38c893',
    industries: 'a4a152aa32b4e0a7',
    towns: '161333f3e7a2a936',
    preview: '75cf9a038f1eadf8',
    waterTiles: 8590,
    flatLandTiles: 3259,
    hillTiles: 4535,
    maxHeight: 6,
    lakeCount: 3,
    townCount: 6,
    townBuildingCount: 85,
    firstTownId: 25,
    nextId: 31,
    playable: true,
  },
  {
    generatorId: 'islands',
    mapSize: 128,
    seed: 9001,
    heights: '189a5aa833f250f5',
    industries: '427299d922b5a0c7',
    towns: '1a37dc50b21e7a0d',
    preview: '8066b62519209cc0',
    waterTiles: 9155,
    flatLandTiles: 5526,
    hillTiles: 1703,
    maxHeight: 6,
    lakeCount: 4,
    townCount: 6,
    townBuildingCount: 85,
    firstTownId: 25,
    nextId: 31,
    playable: true,
  },
  {
    generatorId: 'lakes',
    mapSize: 128,
    seed: 12345,
    heights: 'd61ff6149c62c502',
    industries: 'bff23c1266562573',
    towns: '14bd50151b99205b',
    preview: 'dae46bd6b2ae3818',
    waterTiles: 8781,
    flatLandTiles: 3652,
    hillTiles: 3951,
    maxHeight: 3,
    lakeCount: 11,
    townCount: 6,
    townBuildingCount: 85,
    firstTownId: 25,
    nextId: 31,
    playable: true,
  },
  {
    generatorId: 'valleys',
    mapSize: 128,
    seed: 31337,
    heights: 'c6b697cb6c9f5617',
    industries: '2d85c8ec4b7f1f1f',
    towns: 'b82796e83e52e260',
    preview: 'c1fc4ad057a679c9',
    waterTiles: 8518,
    flatLandTiles: 3735,
    hillTiles: 4131,
    maxHeight: 6,
    lakeCount: 3,
    townCount: 6,
    townBuildingCount: 85,
    firstTownId: 25,
    nextId: 31,
    playable: true,
  },
  {
    generatorId: 'islands',
    mapSize: 128,
    seed: 65537,
    heights: 'b52872422e38d677',
    industries: '37b45cda1896c73d',
    towns: '6372e9aacc90258e',
    preview: '19e0a0b23e3f9656',
    waterTiles: 9546,
    flatLandTiles: 3406,
    hillTiles: 3432,
    maxHeight: 6,
    lakeCount: 6,
    townCount: 6,
    townBuildingCount: 85,
    firstTownId: 25,
    nextId: 31,
    playable: true,
  },
  {
    generatorId: 'lakes',
    mapSize: 128,
    seed: 123456,
    heights: '21febc6fdf5b765f',
    industries: '7addf9889a50d464',
    towns: '2bddd68b02e849bf',
    preview: '9c26c8329ca21097',
    waterTiles: 8122,
    flatLandTiles: 4911,
    hillTiles: 3351,
    maxHeight: 3,
    lakeCount: 10,
    townCount: 6,
    townBuildingCount: 85,
    firstTownId: 25,
    nextId: 31,
    playable: true,
  },
  {
    generatorId: 'valleys',
    mapSize: 256,
    seed: 424242,
    heights: '2af0105ba3f5fbba',
    industries: '672dc72f5001abae',
    towns: '1be6cbbe228d51c3',
    preview: 'e2976f5510381ca4',
    waterTiles: 33097,
    flatLandTiles: 13192,
    hillTiles: 19247,
    maxHeight: 6,
    lakeCount: 4,
    townCount: 6,
    townBuildingCount: 85,
    firstTownId: 25,
    nextId: 31,
    playable: true,
  },
  {
    generatorId: 'lakes',
    mapSize: 256,
    seed: 987654321,
    heights: '9a624bb83d00346f',
    industries: '8009104108ca1c26',
    towns: '7175b34a7918a20c',
    preview: '10517387bf6c62ad',
    waterTiles: 35586,
    flatLandTiles: 13902,
    hillTiles: 16048,
    maxHeight: 3,
    lakeCount: 13,
    townCount: 6,
    townBuildingCount: 85,
    firstTownId: 25,
    nextId: 31,
    playable: true,
  },
  {
    generatorId: 'islands',
    mapSize: 256,
    seed: 2024,
    heights: '5eea0546c4ccca8e',
    industries: '747735a4b09141c6',
    towns: '4369420a1225774d',
    preview: '75ff00e3d312f721',
    waterTiles: 33521,
    flatLandTiles: 25399,
    hillTiles: 6616,
    maxHeight: 6,
    lakeCount: 4,
    townCount: 6,
    townBuildingCount: 85,
    firstTownId: 25,
    nextId: 31,
    playable: true,
  },
];

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}

function seedLabel(golden: GoldenSeed): string {
  return `${golden.generatorId} ${golden.mapSize}x${golden.mapSize} seed ${golden.seed}`;
}

const cache = new Map<string, { map: GeneratedMap; preview: MapGeneratorPreview }>();

function cachedMap(golden: GoldenSeed): { map: GeneratedMap; preview: MapGeneratorPreview } {
  const key = `${golden.generatorId}:${golden.mapSize}:${golden.seed}`;
  let entry = cache.get(key);
  if (!entry) {
    const map = generateMap(golden.generatorId, golden.mapSize, golden.seed);
    entry = { map, preview: summarizeMap(map) };
    cache.set(key, entry);
  }
  return entry;
}

function largestLandComponentSize(heights: readonly number[], size: number): number {
  const count = size * size;
  const seen = new Uint8Array(count);
  const queue = new Int32Array(count);
  const dirs: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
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
      for (const [dx, dy] of dirs) {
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

function expectGoldenCounts(golden: GoldenSeed): void {
  const label = seedLabel(golden);
  const { map, preview } = cachedMap(golden);

  expect(map.generatorId, label).toBe(golden.generatorId);
  expect(map.mapSize, label).toBe(golden.mapSize);
  expect(map.seed, label).toBe(golden.seed);

  expect(hash(map.heights), label).toBe(golden.heights);
  expect(hash(map.industries), label).toBe(golden.industries);
  expect(hash(map.towns), label).toBe(golden.towns);
  expect(hash(preview), label).toBe(golden.preview);

  expect(preview.waterTiles, label).toBe(golden.waterTiles);
  expect(preview.flatLandTiles, label).toBe(golden.flatLandTiles);
  expect(preview.hillTiles, label).toBe(golden.hillTiles);
  expect(preview.maxHeight, label).toBe(golden.maxHeight);
  expect(preview.lakeCount, label).toBe(golden.lakeCount);
  expect(preview.townCount, label).toBe(golden.townCount);
  expect(preview.townBuildingCount, label).toBe(golden.townBuildingCount);
  expect(map.towns.length, label).toBe(golden.townCount);
  expect(
    map.towns.reduce((sum, town) => sum + town.buildings.length, 0),
    label,
  ).toBe(golden.townBuildingCount);
  expect(map.firstTownId, label).toBe(golden.firstTownId);
  expect(map.nextId, label).toBe(golden.nextId);
  expect(preview.nextId, label).toBe(golden.nextId);
  expect(preview.playable, label).toBe(golden.playable);
}

function expectMapInvariants(golden: GoldenSeed): void {
  const label = seedLabel(golden);
  const { map, preview } = cachedMap(golden);
  const size = golden.mapSize;
  const tileCount = size * size;

  // Heights: whole levels in range, water, flat lowland and hills all present.
  expect(map.heights.length, label).toBe(tileCount);
  let waterTiles = 0;
  let flatLandTiles = 0;
  let hillTiles = 0;
  let maxHeight = 0;
  let badHeights = 0;
  for (const height of map.heights) {
    if (!Number.isInteger(height) || height < 0 || height > SETTINGS.maxLandHeight) {
      badHeights += 1;
      continue;
    }
    if (height === 0) waterTiles += 1;
    else if (height === 1) flatLandTiles += 1;
    else hillTiles += 1;
    if (height > maxHeight) maxHeight = height;
  }
  expect(badHeights, label).toBe(0);
  const landTiles = flatLandTiles + hillTiles;
  expect(waterTiles, label).toBeGreaterThan(0);
  expect(landTiles, label).toBeGreaterThan(0);
  expect(flatLandTiles, label).toBeGreaterThan(0);
  expect(waterTiles + landTiles, label).toBe(tileCount);
  expect(maxHeight, label).toBeGreaterThanOrEqual(1);
  expect(maxHeight, label).toBeLessThanOrEqual(SETTINGS.maxLandHeight);
  if (golden.generatorId === 'lakes') {
    expect(maxHeight, label).toBeLessThanOrEqual(3);
  }
  expect(largestLandComponentSize(map.heights, size), label).toBe(landTiles);

  // Water and preview summary match the generated tiles.
  expect(preview.generatorId, label).toBe(golden.generatorId);
  expect(preview.generatorName, label).toBe(getMapGenerator(golden.generatorId).name);
  expect(preview.mapSize, label).toBe(size);
  expect(preview.seed, label).toBe(golden.seed);
  expect(preview.tileCount, label).toBe(tileCount);
  expect(preview.waterTiles, label).toBe(waterTiles);
  expect(preview.landTiles, label).toBe(landTiles);
  expect(preview.flatLandTiles, label).toBe(flatLandTiles);
  expect(preview.hillTiles, label).toBe(hillTiles);
  expect(preview.maxHeight, label).toBe(maxHeight);
  expect(preview.waterFraction, label).toBe(waterTiles / tileCount);
  expect(preview.landFraction, label).toBe(landTiles / tileCount);
  expect(preview.flatFraction, label).toBe(flatLandTiles / tileCount);
  expect(preview.hillFraction, label).toBe(hillTiles / tileCount);
  expect(preview.waterFraction, label).toBeGreaterThan(0);
  expect(preview.waterFraction, label).toBeLessThan(1);
  expect(preview.enclosedWaterTiles, label).toBeGreaterThanOrEqual(0);
  expect(preview.enclosedWaterTiles, label).toBeLessThanOrEqual(waterTiles);
  expect(preview.lakeCount, label).toBeGreaterThanOrEqual(0);
  expect(preview.playable, label).toBe(true);
  expect(preview.previewSize, label).toBe(16);
  expect(preview.preview.length, label).toBe(256);
  let previewMismatches = 0;
  for (let gy = 0; gy < 16; gy++) {
    for (let gx = 0; gx < 16; gx++) {
      const x = Math.min(size - 1, Math.floor(((gx + 0.5) * size) / 16));
      const y = Math.min(size - 1, Math.floor(((gy + 0.5) * size) / 16));
      if (preview.preview[gy * 16 + gx] !== map.heights[y * size + x]) previewMismatches += 1;
    }
  }
  expect(previewMismatches, label).toBe(0);
  expect(preview.summaryText, label).toContain(preview.generatorName);
  expect(preview.summaryText, label).toContain(`${INDUSTRY_PLAN.length} industries`);
  expect(preview.summaryText, label).toContain(`${map.towns.length} towns`);

  // Industries: planned list, unique ids, flat land pads, anchors in footprints, no overlap.
  expect(map.industries.length, label).toBe(INDUSTRY_PLAN.length);
  expect(map.industries.map((industry) => industry.typeId), label).toEqual([...INDUSTRY_PLAN]);
  expect(preview.industryCount, label).toBe(map.industries.length);
  const industryIds = new Set<number>();
  const industryTiles = new Set<number>();
  let industryProblems = 0;
  let industryTileCount = 0;
  for (const industry of map.industries) {
    if (!Number.isInteger(industry.id) || industry.id < 1 || industryIds.has(industry.id)) {
      industryProblems += 1;
    }
    industryIds.add(industry.id);
    if (industry.tiles.length === 0) {
      industryProblems += 1;
      continue;
    }
    const firstTile = industry.tiles[0]!;
    const padHeight = map.heights[firstTile.y * size + firstTile.x];
    if (padHeight === undefined || padHeight <= 0) industryProblems += 1;
    if (!industry.tiles.some((tile) => tile.x === industry.tile.x && tile.y === industry.tile.y)) {
      industryProblems += 1;
    }
    for (const tile of industry.tiles) {
      if (tile.x < 0 || tile.y < 0 || tile.x >= size || tile.y >= size) {
        industryProblems += 1;
        continue;
      }
      const index = tile.y * size + tile.x;
      if (industryTiles.has(index)) industryProblems += 1;
      industryTiles.add(index);
      if (map.heights[index] !== padHeight) industryProblems += 1;
      industryTileCount += 1;
    }
  }
  expect(industryProblems, label).toBe(0);
  expect(industryTiles.size, label).toBe(industryTileCount);
  expect(industryTileCount, label).toBeGreaterThan(0);
  const highestIndustryId = map.industries.reduce((max, industry) => Math.max(max, industry.id), 0);
  expect(map.firstTownId, label).toBe(highestIndustryId + 1);

  // Towns: unique ids and names, buildings on flat lowland, center building, no overlaps.
  expect(map.towns.length, label).toBeGreaterThanOrEqual(4);
  expect(map.towns.length, label).toBeLessThanOrEqual(6);
  expect(map.towns.length, label).toBe(preview.townCount);
  const townIds = new Set<number>();
  const townNames = new Set<string>();
  const townTiles = new Set<number>();
  let townProblems = 0;
  let townBuildingCount = 0;
  for (const town of map.towns) {
    if (!Number.isInteger(town.id) || town.id < 1 || townIds.has(town.id)) townProblems += 1;
    townIds.add(town.id);
    if (typeof town.name !== 'string' || town.name.length === 0 || townNames.has(town.name)) {
      townProblems += 1;
    }
    townNames.add(town.name);
    if (town.buildings.length === 0) {
      townProblems += 1;
      continue;
    }
    let centerIsBuilding = false;
    for (const building of town.buildings) {
      const { x, y } = building.tile;
      if (x < 0 || y < 0 || x >= size || y >= size) {
        townProblems += 1;
        continue;
      }
      const index = y * size + x;
      if (townTiles.has(index) || industryTiles.has(index)) townProblems += 1;
      townTiles.add(index);
      if (map.heights[index] !== 1) townProblems += 1;
      if (x === town.tile.x && y === town.tile.y) centerIsBuilding = true;
      townBuildingCount += 1;
    }
    if (!centerIsBuilding) townProblems += 1;
  }
  expect(townProblems, label).toBe(0);
  expect(townTiles.size, label).toBe(townBuildingCount);
  expect(townBuildingCount, label).toBe(preview.townBuildingCount);
  expect(map.nextId, label).toBe(map.firstTownId + map.towns.length);
  expect(preview.nextId, label).toBe(map.nextId);

  const check = checkWorld(map);
  expect(check.ok, label).toBe(true);
  expect(check.errors, label).toEqual([]);
}

describe('WLD-010 world gen regression seeds', () => {
  test('at least 10 fixed seeds match golden height, water, industry and town hashes', () => {
    expect(GOLDEN_SEEDS.length).toBeGreaterThanOrEqual(10);
    for (const golden of GOLDEN_SEEDS) {
      expect(golden.seed, 'seed').toBeGreaterThan(0);
      expect(Number.isInteger(golden.seed), 'seed').toBe(true);
      expectGoldenCounts(golden);
    }
  }, 30_000);

  test('fixed seeds satisfy height, water, industry and town invariants', () => {
    for (const golden of GOLDEN_SEEDS) {
      expectMapInvariants(golden);
    }
  });

  test('fixed seeds stay deterministic across fresh generation runs', () => {
    for (const golden of GOLDEN_SEEDS) {
      const label = seedLabel(golden);
      const first = cachedMap(golden);
      const freshMap = generateMap(golden.generatorId, golden.mapSize, golden.seed);
      const freshPreview = summarizeMap(freshMap);

      expect(freshMap.heights, label).toEqual(first.map.heights);
      expect(freshMap.industries, label).toEqual(first.map.industries);
      expect(freshMap.towns, label).toEqual(first.map.towns);
      expect(freshPreview, label).toEqual(first.preview);
      expect(hash(freshMap.heights), label).toBe(golden.heights);
      expect(hash(freshMap.industries), label).toBe(golden.industries);
      expect(hash(freshMap.towns), label).toBe(golden.towns);
      expect(hash(freshPreview), label).toBe(golden.preview);
      expect(freshMap.firstTownId, label).toBe(first.map.firstTownId);
      expect(freshMap.nextId, label).toBe(first.map.nextId);
    }
  }, 30_000);

  test('golden seed table covers all generators and both map sizes with distinct maps', () => {
    const keys = GOLDEN_SEEDS.map(
      (golden) => `${golden.generatorId}:${golden.mapSize}:${golden.seed}`,
    );
    expect(new Set(keys).size).toBe(GOLDEN_SEEDS.length);
    const generators = new Set(GOLDEN_SEEDS.map((golden) => golden.generatorId));
    const sizes = new Set(GOLDEN_SEEDS.map((golden) => golden.mapSize));
    expect([...generators].sort()).toEqual([...MAP_GENERATOR_IDS].sort());
    expect([...sizes].sort()).toEqual([128, 256]);
    for (const generatorId of MAP_GENERATOR_IDS) {
      for (const mapSize of [128, 256] as const) {
        expect(
          GOLDEN_SEEDS.some(
            (golden) => golden.generatorId === generatorId && golden.mapSize === mapSize,
          ),
          `${generatorId} at ${mapSize}`,
        ).toBe(true);
      }
    }
    const heightHashes = GOLDEN_SEEDS.map((golden) => golden.heights);
    expect(new Set(heightHashes).size).toBe(GOLDEN_SEEDS.length);
  });
});
