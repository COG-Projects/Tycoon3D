import { describe, expect, test } from 'bun:test';
import {
  WATER_DEPTH_RULES,
  buildWaterDepthMap,
  depthAt,
  getWaterDepthMap,
  isLandTile,
  isWaterTile,
  isValidWaterTerrain,
  waterDepthAt,
  waterMapVersion,
  waterVersionOf,
} from '../../../src/sim/water/depth';
import type { GameState } from '../../../src/sim/types';

function heightsFor(
  size: number,
  fill: number,
  edits: ReadonlyArray<readonly [number, number, number]> = [],
): number[] {
  const heights = new Array<number>(size * size).fill(fill);
  for (const [x, y, height] of edits) heights[y * size + x] = height;
  return heights;
}

function stateFor(size: number, heights: number[]): GameState {
  return { mapSize: size, heights } as unknown as GameState;
}

// Independent reference for the RD-019 depth rule: land is height > 0; water depth 0 when a
// 4-neighbour is land, 1 when land is within Chebyshev distance 2, and 2 otherwise.
function referenceDepth(heights: readonly number[], size: number, x: number, y: number): number {
  const isLand = (tx: number, ty: number): boolean =>
    tx >= 0 && ty >= 0 && tx < size && ty < size && heights[ty * size + tx]! > 0;
  if (x < 0 || y < 0 || x >= size || y >= size) return WATER_DEPTH_RULES.landDepth;
  if (heights[y * size + x]! > 0) return WATER_DEPTH_RULES.landDepth;
  if (isLand(x, y - 1) || isLand(x + 1, y) || isLand(x, y + 1) || isLand(x - 1, y)) {
    return WATER_DEPTH_RULES.shoreDepth;
  }
  for (let dy = -WATER_DEPTH_RULES.coastalRange; dy <= WATER_DEPTH_RULES.coastalRange; dy++) {
    for (let dx = -WATER_DEPTH_RULES.coastalRange; dx <= WATER_DEPTH_RULES.coastalRange; dx++) {
      if (dx === 0 && dy === 0) continue;
      if (isLand(x + dx, y + dy)) return WATER_DEPTH_RULES.coastalDepth;
    }
  }
  return WATER_DEPTH_RULES.deepDepth;
}

// Every tile of the map must equal waterDepthAt, the independent depth rule and depthAt.
function expectMapMatchesPerTile(heights: number[], size: number): number[] {
  const state = stateFor(size, heights);
  const map = buildWaterDepthMap(heights, size);
  expect(map).toHaveLength(size * size);
  expect(isValidWaterTerrain(heights, size)).toBe(true);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const index = y * size + x;
      const direct = waterDepthAt(heights, size, x, y);
      const expected = referenceDepth(heights, size, x, y);
      expect(map[index]).toBe(direct);
      expect(direct).toBe(expected);
      expect(depthAt(state, x, y)).toBe(expected);
      expect(isLandTile(heights, size, x, y)).toBe(expected === WATER_DEPTH_RULES.landDepth);
      expect(isWaterTile(heights, size, x, y)).toBe(expected !== WATER_DEPTH_RULES.landDepth);
    }
  }
  expect(getWaterDepthMap(state)).toEqual(map);
  expect(Object.isFrozen(getWaterDepthMap(state))).toBe(true);
  return map;
}

// Override the array's own every() so a test can count full-terrain validation passes
// (isValidWaterTerrain checks every height with heights.every).
function withValidationCounter(heights: number[]): { heights: number[]; calls: () => number } {
  let calls = 0;
  const realEvery = Array.prototype.every;
  Object.defineProperty(heights, 'every', {
    configurable: true,
    writable: true,
    value: function (
      this: number[],
      predicate: (value: number, index: number, array: number[]) => unknown,
    ): boolean {
      calls += 1;
      return realEvery.call(this, predicate);
    },
  });
  return { heights, calls: () => calls };
}

const MIXED_SIZE = 11;
// 11x11 water with a 3x3 land block at x=3..5, y=2..4, a land bar at (8,8)-(9,8) and a
// corner land tile at (0,10). The map has land, shore (0), coastal (1) and deep (2) tiles.
const MIXED_EDITS: ReadonlyArray<readonly [number, number, number]> = [
  [3, 2, 2],
  [4, 2, 2],
  [5, 2, 2],
  [3, 3, 2],
  [4, 3, 2],
  [5, 3, 2],
  [3, 4, 2],
  [4, 4, 2],
  [5, 4, 2],
  [8, 8, 1],
  [9, 8, 1],
  [0, 10, 0.5],
];

function mixedHeights(): number[] {
  return heightsFor(MIXED_SIZE, -3, MIXED_EDITS);
}

describe('RD-039 water depth map', () => {
  test('depth map equals waterDepthAt for every tile on a map with land, shore, coast and deep water', () => {
    const heights = mixedHeights();
    const map = expectMapMatchesPerTile(heights, MIXED_SIZE);

    // All four depth values occur, with the expected anchors.
    expect(new Set(map)).toEqual(new Set([-1, 0, 1, 2]));
    expect(map[3 * MIXED_SIZE + 4]).toBe(-1); // land block
    expect(map[2 * MIXED_SIZE + 2]).toBe(0); // water next to the land block
    expect(map[2 * MIXED_SIZE + 1]).toBe(1); // land within 2 tiles
    expect(map[0 * MIXED_SIZE + 0]).toBe(2); // no land within 2 tiles
    expect(map[10 * MIXED_SIZE + 0]).toBe(-1); // corner land tile (0,10)
    expect(map[10 * MIXED_SIZE + 1]).toBe(0); // water next to the corner land tile
    expect(map[9 * MIXED_SIZE + 8]).toBe(0); // water next to the land bar

    // Small edge maps: 1x1 land, 1x1 water and all-water 2x2.
    expect(buildWaterDepthMap([1], 1)).toEqual([-1]);
    expect(buildWaterDepthMap([0], 1)).toEqual([2]);
    expect(buildWaterDepthMap([-1, 0, 0, -2], 2)).toEqual([2, 2, 2, 2]);

    // 3x3 water with one corner land tile: shore and coastal only, no deep water.
    const corner = heightsFor(3, -1, [[0, 0, 1]]);
    expect(buildWaterDepthMap(corner, 3)).toEqual([-1, 0, 1, 0, 1, 1, 1, 1, 1]);
    expectMapMatchesPerTile(corner, 3);
  });

  test('edited-height maps keep the map equal to waterDepthAt for every tile', () => {
    const size = MIXED_SIZE;
    const heights = mixedHeights();
    let version = waterVersionOf(stateFor(size, heights));
    expectMapMatchesPerTile(heights, size);

    const edits: Array<[number, number, number]> = [
      [4, 3, 0], // land becomes water
      [0, 0, 1.25], // water becomes land
      [6, 3, -0.5], // water height changes magnitude but stays water
      [9, 8, -2], // land bar tile becomes water
      [10, 10, 0.001], // tiny positive height is land
      [5, 5, 0], // zero height is water
      [3, 2, 4], // land height value changes but stays land
    ];
    for (const [x, y, height] of edits) {
      heights[y * size + x] = height;
      const map = expectMapMatchesPerTile(heights, size);
      expect(new Set(map)).toEqual(new Set([-1, 0, 1, 2]));
      const next = waterVersionOf(stateFor(size, heights));
      expect(next).not.toBe(version);
      version = next;
    }

    // All-land and all-water maps, then a deterministic scattered pattern of land and water.
    expectMapMatchesPerTile(heightsFor(size, 1), size);
    expect(buildWaterDepthMap(heightsFor(size, 1), size)).toEqual(
      new Array(size * size).fill(-1),
    );
    expect(buildWaterDepthMap(heightsFor(size, 0), size)).toEqual(
      new Array(size * size).fill(2),
    );
    const scattered = new Array<number>(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        scattered[y * size + x] = (x * 3 + y * 5) % 11 === 0 ? 1 : -1;
      }
    }
    const scatteredMap = expectMapMatchesPerTile(scattered, size);
    expect(new Set(scatteredMap)).toEqual(new Set([-1, 0, 1, 2]));
  });

  test('invalid terrain and outside coordinates keep public helpers safe', () => {
    const size = 5;
    const heights = heightsFor(size, -1, [
      [2, 2, 1],
      [2, 3, 1],
      [3, 2, 1],
    ]);
    expect(isValidWaterTerrain(heights, size)).toBe(true);
    const state = stateFor(size, heights);
    const map = buildWaterDepthMap(heights, size);
    expect(map).toEqual(expectMapMatchesPerTile(heights, size));

    // Water version format and stability for a valid map.
    const version = waterMapVersion(heights, size);
    expect(version).toMatch(/^w1:[0-9a-f]{8}$/);
    expect(waterVersionOf(state)).toBe(version);
    expect(waterMapVersion([...heights], size)).toBe(version);

    // Out-of-bounds and fractional coordinates report -1 / false on a valid map.
    for (const [x, y] of [
      [-1, 0],
      [0, -1],
      [size, 0],
      [0, size],
      [1.5, 2],
      [2, Number.NaN],
      [Number.POSITIVE_INFINITY, 0],
    ] as const) {
      expect(waterDepthAt(heights, size, x, y)).toBe(WATER_DEPTH_RULES.landDepth);
      expect(depthAt(state, x, y)).toBe(WATER_DEPTH_RULES.landDepth);
      expect(isLandTile(heights, size, x, y)).toBe(false);
      expect(isWaterTile(heights, size, x, y)).toBe(false);
    }

    // Invalid height maps: empty map, -1 depth and false land/water results everywhere.
    const nanAtWater = heightsFor(size, -1, [
      [2, 2, 1],
      [0, 0, Number.NaN],
    ]);
    const nanAtLand = heightsFor(size, -1, [
      [2, 2, Number.NaN],
    ]);
    const infinite = [...heights.slice(0, -1), Number.POSITIVE_INFINITY];
    const short = heights.slice(0, size * size - 1);
    const invalidCases: Array<[unknown, unknown]> = [
      [[], 9],
      [heights, 0],
      [heights, -2],
      [heights, size - 1],
      [heights, size + 1],
      [heights, 2.5],
      [heights, String(size)],
      [short, size],
      [infinite, size],
      [nanAtWater, size],
      [nanAtLand, size],
      ['nope', size],
      [null, size],
      [heights, null],
    ];
    for (const [rawHeights, rawSize] of invalidCases) {
      expect(buildWaterDepthMap(rawHeights as number[], rawSize as number)).toEqual([]);
      expect(waterDepthAt(rawHeights as number[], rawSize as number, 0, 0)).toBe(-1);
      expect(waterDepthAt(rawHeights as number[], rawSize as number, 2, 2)).toBe(-1);
      expect(isLandTile(rawHeights as number[], rawSize as number, 2, 2)).toBe(false);
      expect(isWaterTile(rawHeights as number[], rawSize as number, 0, 0)).toBe(false);
      expect(waterMapVersion(rawHeights as number[], rawSize as number)).toBe('w1:invalid');
      const badState = stateFor(rawSize as number, rawHeights as number[]);
      expect(depthAt(badState, 0, 0)).toBe(-1);
      expect(depthAt(badState, 2, 2)).toBe(-1);
      expect(getWaterDepthMap(badState)).toEqual([]);
      expect(Object.isFrozen(getWaterDepthMap(badState))).toBe(true);
      expect(waterVersionOf(badState)).toBe('w1:invalid');
    }
    expect(buildWaterDepthMap(nanAtWater, size)).toEqual([]);
    expect(buildWaterDepthMap(nanAtLand, size)).toEqual([]);
    expect(depthAt(null, 0, 0)).toBe(-1);
    expect(depthAt(undefined, 0, 0)).toBe(-1);
    expect(getWaterDepthMap(null)).toEqual([]);
    expect(getWaterDepthMap(undefined)).toEqual([]);
    expect(waterVersionOf(null)).toBe('w1:invalid');
    expect(waterVersionOf(undefined)).toBe('w1:invalid');
  });

  test('buildWaterDepthMap validates the terrain once and public helpers validate once per call', () => {
    // buildWaterDepthMap: one full-terrain validation for the whole map, not per tile or neighbour.
    const built = withValidationCounter(mixedHeights());
    const map = buildWaterDepthMap(built.heights, MIXED_SIZE);
    expect(built.calls()).toBe(1);
    expect(map).toEqual(buildWaterDepthMap(mixedHeights(), MIXED_SIZE));

    // A larger map still validates once.
    const largeEdits: Array<[number, number, number]> = [];
    for (let y = 10; y < 30; y++) for (let x = 12; x < 36; x++) largeEdits.push([x, y, 2]);
    const large = withValidationCounter(heightsFor(64, -1, largeEdits));
    expect(buildWaterDepthMap(large.heights, 64)).toHaveLength(64 * 64);
    expect(large.calls()).toBe(1);

    // waterDepthAt validates once per call, even on shore and coastal tiles that check many neighbours.
    const probe = withValidationCounter(mixedHeights());
    expect(waterDepthAt(probe.heights, MIXED_SIZE, 2, 2)).toBe(0);
    expect(probe.calls()).toBe(1);
    expect(waterDepthAt(probe.heights, MIXED_SIZE, 1, 2)).toBe(1);
    expect(probe.calls()).toBe(2);
    expect(waterDepthAt(probe.heights, MIXED_SIZE, 0, 0)).toBe(2);
    expect(probe.calls()).toBe(3);
    expect(waterDepthAt(probe.heights, MIXED_SIZE, -1, 0)).toBe(-1);
    expect(probe.calls()).toBe(4);

    // isLandTile and isWaterTile keep their own validation: once per call.
    const tiles = withValidationCounter(mixedHeights());
    expect(isLandTile(tiles.heights, MIXED_SIZE, 3, 2)).toBe(true);
    expect(tiles.calls()).toBe(1);
    expect(isLandTile(tiles.heights, MIXED_SIZE, 10, 10)).toBe(false);
    expect(tiles.calls()).toBe(2);
    expect(isWaterTile(tiles.heights, MIXED_SIZE, 0, 0)).toBe(true);
    expect(tiles.calls()).toBe(3);
    expect(isWaterTile(tiles.heights, MIXED_SIZE, 3, 2)).toBe(false);
    expect(tiles.calls()).toBe(4);

    // Invalid terrain: one validation, then the empty map and -1 result.
    const invalid = mixedHeights();
    invalid[0] = Number.NaN;
    const bad = withValidationCounter(invalid);
    expect(buildWaterDepthMap(bad.heights, MIXED_SIZE)).toEqual([]);
    expect(bad.calls()).toBe(1);
    expect(waterDepthAt(bad.heights, MIXED_SIZE, 2, 2)).toBe(-1);
    expect(bad.calls()).toBe(2);
    expect(isLandTile(bad.heights, MIXED_SIZE, 3, 2)).toBe(false);
    expect(bad.calls()).toBe(3);
    expect(isWaterTile(bad.heights, MIXED_SIZE, 2, 2)).toBe(false);
    expect(bad.calls()).toBe(4);
  });
});
