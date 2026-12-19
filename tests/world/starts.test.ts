import { describe, expect, test } from 'bun:test';
import { MAP_GENERATOR_IDS } from '../../src/data/maps/generators';
import { generateMap } from '../../src/sim/world/generators';
import { generateWorld } from '../../src/sim/world/generate';
import {
  START_PLACEMENT_RULES,
  getStartAccess,
  isBuildableStartTile,
  placeFairStarts,
  type FairStartPlacement,
  type FairStartPlan,
  type StartWorld,
} from '../../src/sim/world/starts';
import { getTileHeight, readTileSlope } from '../../src/sim/world/slopes';

function countBuildableSquare(
  heights: readonly number[],
  size: number,
  x: number,
  y: number,
  radius: number,
): number {
  let count = 0;
  for (let oy = -radius; oy <= radius; oy++) {
    for (let ox = -radius; ox <= radius; ox++) {
      if (isBuildableStartTile(heights, size, x + ox, y + oy)) count++;
    }
  }
  return count;
}

function expectedNearestIndustry(
  world: StartWorld,
  x: number,
  y: number,
): { id: number | null; typeId: string | null; distance: number | null } {
  let best: { id: number; typeId: string; distance: number } | null = null;
  for (const industry of world.industries ?? []) {
    for (const tile of industry.tiles ?? [industry.tile]) {
      const distance = Math.hypot(tile.x - x, tile.y - y);
      if (
        best === null ||
        distance < best.distance - 1e-9 ||
        (Math.abs(distance - best.distance) <= 1e-9 && industry.id < best.id)
      ) {
        best = { id: industry.id, typeId: industry.typeId, distance };
      }
    }
  }
  return best
    ? { id: best.id, typeId: best.typeId, distance: best.distance }
    : { id: null, typeId: null, distance: null };
}

function expectedNearestTown(
  world: StartWorld,
  x: number,
  y: number,
): { id: number | null; name: string | null; distance: number | null } {
  let best: { id: number; name: string; distance: number } | null = null;
  for (const town of world.towns ?? []) {
    const distance = Math.hypot(town.tile.x - x, town.tile.y - y);
    if (
      best === null ||
      distance < best.distance - 1e-9 ||
      (Math.abs(distance - best.distance) <= 1e-9 && town.id < best.id)
    ) {
      best = { id: town.id, name: town.name, distance };
    }
  }
  return best
    ? { id: best.id, name: best.name, distance: best.distance }
    : { id: null, name: null, distance: null };
}

function validatePlacement(world: StartWorld, start: FairStartPlacement, accessRadius: number): void {
  const size = world.mapSize;
  const { x, y } = start.tile;
  expect(x).toBeGreaterThanOrEqual(0);
  expect(y).toBeGreaterThanOrEqual(0);
  expect(x).toBeLessThan(size);
  expect(y).toBeLessThan(size);
  expect(isBuildableStartTile(world.heights, size, x, y)).toBe(true);
  const slope = readTileSlope(world.heights, size, x, y);
  expect(slope).not.toBeNull();
  expect(slope!.structureBuildable).toBe(true);
  expect(slope!.slope).toBe(0);
  const height = getTileHeight(world.heights, size, x, y);
  expect(height).not.toBeNull();
  expect(height).toBe(start.height);
  expect(Number.isInteger(height)).toBe(true);
  expect(height!).toBeGreaterThan(0);
  expect(world.heights[y * size + x]).toBe(height);
  for (const industry of world.industries ?? []) {
    for (const tile of industry.tiles ?? [industry.tile]) {
      expect(tile.x === x && tile.y === y).toBe(false);
    }
  }
  for (const town of world.towns ?? []) {
    expect(town.tile.x === x && town.tile.y === y).toBe(false);
    for (const building of town.buildings ?? []) {
      expect(building.tile.x === x && building.tile.y === y).toBe(false);
    }
  }
  expect(start.flatLandTiles).toBe(countBuildableSquare(world.heights, size, x, y, accessRadius));
  expect(start.flatLandTiles).toBeGreaterThanOrEqual(1);
  expect(start.flatLandTiles).toBeLessThanOrEqual((2 * accessRadius + 1) ** 2);
  const industry = expectedNearestIndustry(world, x, y);
  expect(start.industryId).toBe(industry.id);
  expect(start.industryTypeId).toBe(industry.typeId);
  if (industry.distance === null) {
    expect(start.industryDistance).toBeNull();
  } else {
    expect(start.industryDistance).not.toBeNull();
    expect(start.industryDistance!).toBeCloseTo(industry.distance, 10);
  }
  const town = expectedNearestTown(world, x, y);
  expect(start.townId).toBe(town.id);
  expect(start.townName).toBe(town.name);
  if (town.distance === null) {
    expect(start.townDistance).toBeNull();
  } else {
    expect(start.townDistance).not.toBeNull();
    expect(start.townDistance!).toBeCloseTo(town.distance, 10);
  }
  expect(start.quality).toBeCloseTo(
    start.flatLandTiles * 2 - (start.industryDistance ?? 0) - (start.townDistance ?? 0),
    9,
  );
  const access = getStartAccess(world, start.tile, accessRadius);
  expect(access).not.toBeNull();
  expect(access!.flatLandTiles).toBe(start.flatLandTiles);
  expect(access!.industryId).toBe(start.industryId);
  expect(access!.townId).toBe(start.townId);
  if (start.industryDistance !== null) {
    expect(access!.industryDistance!).toBeCloseTo(start.industryDistance, 10);
  }
  if (start.townDistance !== null) {
    expect(access!.townDistance!).toBeCloseTo(start.townDistance, 10);
  }
}

function validatePlan(world: StartWorld, plan: FairStartPlan): void {
  expect(Object.isFrozen(plan)).toBe(true);
  expect(Object.isFrozen(plan.starts)).toBe(true);
  expect(Object.isFrozen(plan.fairness)).toBe(true);
  expect(plan.mapSize).toBe(world.mapSize);
  expect(plan.seed).toBe(world.seed ?? 1);
  expect(plan.companies + plan.rivals).toBe(plan.starts.length);
  expect(Number.isInteger(plan.accessRadius)).toBe(true);
  expect(plan.accessRadius).toBeGreaterThanOrEqual(1);
  expect(plan.minSeparation).toBeGreaterThanOrEqual(0);
  const ids = new Set<number>();
  const names = new Set<string>();
  const tiles = new Set<string>();
  for (const start of plan.starts) {
    expect(Object.isFrozen(start)).toBe(true);
    expect(Object.isFrozen(start.tile)).toBe(true);
    expect(ids.has(start.id)).toBe(false);
    ids.add(start.id);
    expect(names.has(start.name)).toBe(false);
    names.add(start.name);
    const key = `${start.tile.x},${start.tile.y}`;
    expect(tiles.has(key)).toBe(false);
    tiles.add(key);
    validatePlacement(world, start, plan.accessRadius);
  }
  for (let i = 0; i < plan.starts.length; i++) {
    const start = plan.starts[i]!;
    expect(start.id).toBe(i + 1);
    if (i < plan.companies) {
      expect(start.kind).toBe('company');
      expect(start.name).toBe(`Company ${i + 1}`);
    } else {
      expect(start.kind).toBe('rival');
      expect(start.name).toBe(`Rival ${i - plan.companies + 1}`);
    }
  }
  let minPair = Number.POSITIVE_INFINITY;
  for (let a = 0; a < plan.starts.length; a++) {
    for (let b = a + 1; b < plan.starts.length; b++) {
      const first = plan.starts[a]!.tile;
      const second = plan.starts[b]!.tile;
      const distance = Math.hypot(first.x - second.x, first.y - second.y);
      expect(distance).toBeGreaterThanOrEqual(plan.minSeparation - 1e-9);
      if (distance < minPair) minPair = distance;
    }
  }
  const flat = plan.starts.map((start) => start.flatLandTiles);
  const minFlat = Math.min(...flat);
  const maxFlat = Math.max(...flat);
  const indDistances = plan.starts.map((start) => start.industryDistance ?? 0);
  const townDistances = plan.starts.map((start) => start.townDistance ?? 0);
  const indSpread = Math.max(...indDistances) - Math.min(...indDistances);
  const townSpread = Math.max(...townDistances) - Math.min(...townDistances);
  const fairness = plan.fairness;
  expect(fairness.minFlatLandTiles).toBe(minFlat);
  expect(fairness.maxFlatLandTiles).toBe(maxFlat);
  expect(fairness.flatLandRatio).toBeCloseTo(minFlat / maxFlat, 10);
  expect(fairness.industryDistanceSpread).toBeCloseTo(indSpread, 10);
  expect(fairness.townDistanceSpread).toBeCloseTo(townSpread, 10);
  expect(fairness.maxIndustryDistance).toBeCloseTo(Math.max(...indDistances), 10);
  expect(fairness.maxTownDistance).toBeCloseTo(Math.max(...townDistances), 10);
  if (plan.starts.length >= 2) expect(fairness.minimumPairDistance).toBeCloseTo(minPair, 10);
  else expect(fairness.minimumPairDistance).toBe(0);
  expect(fairness.flatLandRatio).toBeGreaterThanOrEqual(START_PLACEMENT_RULES.fairnessFlatRatio - 1e-9);
  expect(fairness.industryDistanceSpread).toBeLessThanOrEqual(START_PLACEMENT_RULES.fairnessDistanceSpread + 1e-9);
  expect(fairness.townDistanceSpread).toBeLessThanOrEqual(START_PLACEMENT_RULES.fairnessDistanceSpread + 1e-9);
  expect(fairness.fair).toBe(true);
  expect(plan.starts[0]!.quality).toBeGreaterThanOrEqual(
    Math.max(...plan.starts.map((start) => start.quality)) - 1e-9,
  );
}

describe('WLD-007 fair start placement', () => {
  test('rules, validation, water/slope avoidance and multiple company/rival starts', () => {
    expect(Object.isFrozen(START_PLACEMENT_RULES)).toBe(true);
    expect(START_PLACEMENT_RULES.defaultCompanies).toBe(1);
    expect(START_PLACEMENT_RULES.defaultRivals).toBe(1);
    expect(START_PLACEMENT_RULES.accessRadius).toBeGreaterThan(0);
    expect(START_PLACEMENT_RULES.minSeparation).toBeGreaterThan(0);
    expect(START_PLACEMENT_RULES.fairnessFlatRatio).toBeGreaterThan(0);
    expect(START_PLACEMENT_RULES.fairnessFlatRatio).toBeLessThanOrEqual(1);
    expect(START_PLACEMENT_RULES.maxAccessDistance).toBeGreaterThan(0);

    const size = 64;
    const flat = new Array<number>(size * size).fill(1);
    const flatWorld: StartWorld = { mapSize: size, heights: flat, seed: 42 };
    const smallOpts = { minSeparation: 8, accessRadius: 4, minFlatLandTiles: 4 };
    const flatPlan = placeFairStarts(flatWorld, smallOpts);
    expect(flatPlan.starts).toHaveLength(2);
    expect(flatPlan.fairness.fair).toBe(true);
    for (const start of flatPlan.starts) {
      expect(start.height).toBe(1);
      expect(start.industryId).toBeNull();
      expect(start.industryTypeId).toBeNull();
      expect(start.industryDistance).toBeNull();
      expect(start.townId).toBeNull();
      expect(start.townName).toBeNull();
      expect(start.townDistance).toBeNull();
      expect(start.flatLandTiles).toBe((2 * 4 + 1) ** 2);
      expect(isBuildableStartTile(flat, size, start.tile.x, start.tile.y)).toBe(true);
    }
    expect(flatPlan.fairness.flatLandRatio).toBe(1);
    expect(flatPlan.fairness.industryDistanceSpread).toBe(0);
    expect(flatPlan.fairness.townDistanceSpread).toBe(0);
    expect(flatPlan.fairness.minimumPairDistance).toBeGreaterThanOrEqual(8);
    expect(placeFairStarts(flatWorld, smallOpts)).toEqual(flatPlan);

    const multiPlan = placeFairStarts(flatWorld, { ...smallOpts, companies: 2, rivals: 1 });
    expect(multiPlan.starts.map((start) => start.kind)).toEqual(['company', 'company', 'rival']);
    expect(multiPlan.starts.map((start) => start.name)).toEqual(['Company 1', 'Company 2', 'Rival 1']);
    expect(multiPlan.starts.map((start) => start.id)).toEqual([1, 2, 3]);
    expect(multiPlan.fairness.fair).toBe(true);
    expect(new Set(multiPlan.starts.map((start) => `${start.tile.x},${start.tile.y}`)).size).toBe(3);
    validatePlan(flatWorld, multiPlan);

    const mixedSize = 48;
    const mixed = new Array<number>(mixedSize * mixedSize).fill(1);
    for (let y = 0; y < mixedSize; y++) {
      for (let x = 0; x < mixedSize; x++) {
        if (x < 14) mixed[y * mixedSize + x] = 0;
        // Steep checkerboard ridge on the right: every tile touches a 2-step slope.
        if (x >= 34) mixed[y * mixedSize + x] = (x + y) % 2 === 0 ? 3 : 1;
      }
    }
    const mixedWorld: StartWorld = { mapSize: mixedSize, heights: mixed, seed: 7 };
    const mixedOpts = {
      companies: 1,
      rivals: 2,
      minSeparation: 8,
      accessRadius: 3,
      minFlatLandTiles: 4,
    };
    const mixedPlan = placeFairStarts(mixedWorld, mixedOpts);
    expect(mixedPlan.starts).toHaveLength(3);
    expect(mixedPlan.fairness.fair).toBe(true);
    for (const start of mixedPlan.starts) {
      expect(start.tile.x).toBeGreaterThanOrEqual(14);
      expect(start.tile.x).toBeLessThan(34);
      expect(start.height).toBe(1);
      expect(mixed[start.tile.y * mixedSize + start.tile.x]).toBe(1);
      expect(readTileSlope(mixed, mixedSize, start.tile.x, start.tile.y)!.slope).toBe(0);
      expect(readTileSlope(mixed, mixedSize, start.tile.x, start.tile.y)!.structureBuildable).toBe(true);
    }
    expect(placeFairStarts(mixedWorld, mixedOpts)).toEqual(mixedPlan);

    const occupiedWorld: StartWorld = {
      mapSize: 32,
      heights: new Array<number>(32 * 32).fill(1),
      seed: 3,
      industries: [
        {
          id: 1,
          typeId: 'farm',
          tile: { x: 16, y: 16 },
          tiles: [{ x: 16, y: 16 }, { x: 17, y: 16 }],
        },
      ],
      towns: [
        {
          id: 2,
          name: 'Testville',
          tile: { x: 10, y: 10 },
          buildings: [{ tile: { x: 10, y: 10 } }, { tile: { x: 11, y: 10 } }],
        },
      ],
    };
    const occupiedPlan = placeFairStarts(occupiedWorld, {
      minSeparation: 6,
      accessRadius: 3,
      minFlatLandTiles: 4,
      maxAccessDistance: 40,
    });
    expect(occupiedPlan.fairness.fair).toBe(true);
    validatePlan(occupiedWorld, occupiedPlan);
    for (const start of occupiedPlan.starts) {
      const key = `${start.tile.x},${start.tile.y}`;
      expect(['16,16', '17,16', '10,10', '11,10']).not.toContain(key);
    }

    expect(() => placeFairStarts(null as never)).toThrow(TypeError);
    expect(() => placeFairStarts({ mapSize: 0, heights: [] })).toThrow(RangeError);
    expect(() => placeFairStarts({ mapSize: 8, heights: [1, 2, 3] })).toThrow(
      'Heights must have mapSize * mapSize entries.',
    );
    expect(() =>
      placeFairStarts({ mapSize: 8, heights: new Array(64).fill(1), industries: null as never }),
    ).toThrow(TypeError);
    expect(() => placeFairStarts(flatWorld, { companies: 0, rivals: 0 })).toThrow(RangeError);
    expect(() => placeFairStarts(flatWorld, { companies: -1 })).toThrow(RangeError);
    expect(() => placeFairStarts(flatWorld, { rivals: 1.5 })).toThrow(RangeError);
    expect(() => placeFairStarts(flatWorld, { accessRadius: 0 })).toThrow(RangeError);
    expect(() => placeFairStarts(flatWorld, { minFlatLandTiles: 0 })).toThrow(RangeError);
    expect(() => placeFairStarts(flatWorld, { minSeparation: -1 })).toThrow(RangeError);
    expect(() => placeFairStarts(flatWorld, { fairnessFlatRatio: 0 })).toThrow(RangeError);
    expect(() => placeFairStarts(flatWorld, { fairnessFlatRatio: 1.2 })).toThrow(RangeError);
    expect(() => placeFairStarts(flatWorld, { fairnessDistanceSpread: -1 })).toThrow(RangeError);
    const allWater: StartWorld = { mapSize: 16, heights: new Array(16 * 16).fill(0) };
    expect(() =>
      placeFairStarts(allWater, { accessRadius: 2, minFlatLandTiles: 1, minSeparation: 2 }),
    ).toThrow('Not enough fair start sites');
    const tiny: StartWorld = { mapSize: 8, heights: new Array(64).fill(1) };
    expect(() => placeFairStarts(tiny)).toThrow('fair start');
    expect(getStartAccess(allWater, { x: 0, y: 0 })).toBeNull();
    expect(getStartAccess(flatWorld, { x: -1, y: 0 })).toBeNull();
    expect(getStartAccess(flatWorld, { x: 0, y: 0 }, 2)).not.toBeNull();
  });

  test('20 seeds give deterministic, fair and comparable starts on 128x128 maps', () => {
    const seenSeeds: number[] = [];
    const ratios: number[] = [];
    const industrySpreads: number[] = [];
    const townSpreads: number[] = [];
    for (let seed = 1; seed <= 20; seed++) {
      seenSeeds.push(seed);
      const world = generateWorld(128, seed);
      const plan = placeFairStarts(world);
      const again = placeFairStarts(world);
      expect(again).toEqual(plan);
      expect(plan.mapSize).toBe(128);
      expect(plan.seed).toBe(seed);
      expect(plan.companies).toBe(1);
      expect(plan.rivals).toBe(1);
      expect(plan.starts).toHaveLength(2);
      expect(plan.starts[0]!.kind).toBe('company');
      expect(plan.starts[1]!.kind).toBe('rival');
      expect(plan.accessRadius).toBe(START_PLACEMENT_RULES.accessRadius);
      expect(plan.minSeparation).toBe(START_PLACEMENT_RULES.minSeparation);
      for (const start of plan.starts) {
        expect(start.flatLandTiles).toBeGreaterThanOrEqual(START_PLACEMENT_RULES.minFlatLandTiles);
        expect(start.industryDistance).not.toBeNull();
        expect(start.industryDistance!).toBeLessThanOrEqual(START_PLACEMENT_RULES.maxAccessDistance + 1e-9);
        expect(start.townDistance).not.toBeNull();
        expect(start.townDistance!).toBeLessThanOrEqual(START_PLACEMENT_RULES.maxAccessDistance + 1e-9);
      }
      validatePlan(world, plan);
      ratios.push(plan.fairness.flatLandRatio);
      industrySpreads.push(plan.fairness.industryDistanceSpread);
      townSpreads.push(plan.fairness.townDistanceSpread);
    }
    expect(seenSeeds).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(Math.min(...ratios)).toBeGreaterThanOrEqual(START_PLACEMENT_RULES.fairnessFlatRatio);
    expect(Math.max(...industrySpreads)).toBeLessThanOrEqual(START_PLACEMENT_RULES.fairnessDistanceSpread);
    expect(Math.max(...townSpreads)).toBeLessThanOrEqual(START_PLACEMENT_RULES.fairnessDistanceSpread);
    expect(Math.min(...industrySpreads)).toBeGreaterThanOrEqual(0);
    expect(Math.min(...townSpreads)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...ratios)).toBeLessThanOrEqual(1);
  }, 30_000);

  test('works on 256x256 maps, all three generators, and larger company/rival sets', () => {
    const world256 = generateWorld(256, 2024);
    const plan256 = placeFairStarts(world256);
    expect(plan256.mapSize).toBe(256);
    expect(plan256.seed).toBe(2024);
    expect(plan256.starts).toHaveLength(2);
    expect(placeFairStarts(world256)).toEqual(plan256);
    validatePlan(world256, plan256);

    const four = placeFairStarts(world256, { companies: 2, rivals: 2 });
    expect(four.starts).toHaveLength(4);
    expect(four.starts.map((start) => start.kind)).toEqual(['company', 'company', 'rival', 'rival']);
    expect(four.starts.map((start) => start.name)).toEqual(['Company 1', 'Company 2', 'Rival 1', 'Rival 2']);
    validatePlan(world256, four);

    for (const generatorId of MAP_GENERATOR_IDS) {
      for (const size of [128, 256] as const) {
        const map = generateMap(generatorId, size, 777);
        const plan = placeFairStarts(map);
        expect(plan.mapSize).toBe(size);
        expect(plan.seed).toBe(777);
        expect(plan.starts).toHaveLength(2);
        expect(plan.fairness.fair).toBe(true);
        validatePlan(map, plan);
        expect(placeFairStarts(map)).toEqual(plan);
      }
    }
  }, 60_000);
});
