import { describe, expect, test } from 'bun:test';

import { INDUSTRY_PLAN } from '../../src/data/industries';
import { generateMap, summarizeMap } from '../../src/sim/world/generators';
import { checkIndustryPlacement } from '../../src/sim/world/industryPlacement';

const GENERATORS = ['islands', 'lakes', 'valleys'] as const;
const SEEDS = [42, 7, 14, 1, 2, 3, 2024, 12345] as const;
// A failing full scan used to take about 150 seconds. A valid map places in well under
// one second; this generous bound only catches a full-scan hang.
const MAX_MAP_MS = 10_000;

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

interface LandComponents {
  ids: Int32Array;
  sizes: number[];
}

function landComponents(heights: readonly number[], size: number): LandComponents {
  const count = size * size;
  const ids = new Int32Array(count).fill(-1);
  const sizes: number[] = [];
  const queue = new Int32Array(count);
  for (let start = 0; start < count; start++) {
    if (heights[start] <= 0 || ids[start] !== -1) continue;
    const id = sizes.length;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    ids[start] = id;
    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % size;
      const cy = (cur - cx) / size;
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const ni = ny * size + nx;
        if (heights[ni] <= 0 || ids[ni] !== -1) continue;
        ids[ni] = id;
        queue[tail++] = ni;
      }
    }
    sizes.push(tail);
  }
  return { ids, sizes };
}

function remainingComponentCount(
  heights: readonly number[],
  size: number,
  components: LandComponents,
  componentId: number,
  blocked: Uint8Array,
): number {
  const count = size * size;
  const seen = new Uint8Array(count);
  const queue = new Int32Array(count);
  let componentsLeft = 0;
  for (let start = 0; start < count; start++) {
    if (components.ids[start] !== componentId || blocked[start] || seen[start]) continue;
    componentsLeft++;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % size;
      const cy = (cur - cx) / size;
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const ni = ny * size + nx;
        if (seen[ni] || blocked[ni] || heights[ni] <= 0 || components.ids[ni] !== componentId) {
          continue;
        }
        seen[ni] = 1;
        queue[tail++] = ni;
      }
    }
  }
  return componentsLeft;
}

describe('CRG-023 large-map industry placement', () => {
  test('islands at 256 with seed 42 places all industries without a long scan', () => {
    const started = performance.now();
    const map = generateMap('islands', 256, 42);
    const elapsed = performance.now() - started;

    expect(elapsed, `generateMap islands 256 seed 42 took ${Math.round(elapsed)} ms`).toBeLessThan(
      MAX_MAP_MS,
    );
    expect(map.industries).toHaveLength(INDUSTRY_PLAN.length);
    expect(map.industries.map((industry) => industry.typeId)).toEqual([...INDUSTRY_PLAN]);
    const check = checkIndustryPlacement(map.heights, map.mapSize, map.industries, map.towns);
    expect(check.errors).toEqual([]);
    expect(check.ok).toBe(true);
    expect(summarizeMap(map).playable).toBe(true);
  }, 20_000);

  test('islands seed 42 terrain has detached land and placement splits no land component', () => {
    const map = generateMap('islands', 256, 42);
    const size = map.mapSize;
    const components = landComponents(map.heights, size);
    // The islands generator can leave small detached pieces of coast in the sea.
    expect(components.sizes.length).toBeGreaterThan(1);

    const blocked = new Uint8Array(size * size);
    for (const industry of map.industries) {
      for (const tile of industry.tiles) blocked[tile.y * size + tile.x] = 1;
    }
    for (let id = 0; id < components.sizes.length; id++) {
      const remaining = remainingComponentCount(map.heights, size, components, id, blocked);
      expect(remaining, `component ${id}`).toBeLessThanOrEqual(1);
    }
  }, 20_000);

  test('islands, lakes and valleys at 256 place all industries on several seeds', () => {
    for (const generatorId of GENERATORS) {
      for (const seed of SEEDS) {
        const label = `${generatorId} 256 seed ${seed}`;
        const started = performance.now();
        const map = generateMap(generatorId, 256, seed);
        const elapsed = performance.now() - started;

        expect(elapsed, `${label} took ${Math.round(elapsed)} ms`).toBeLessThan(MAX_MAP_MS);
        expect(map.industries, label).toHaveLength(INDUSTRY_PLAN.length);
        expect(map.industries.map((industry) => industry.typeId), label).toEqual([...INDUSTRY_PLAN]);
        const check = checkIndustryPlacement(map.heights, map.mapSize, map.industries, map.towns);
        expect(check.errors, label).toEqual([]);
        expect(check.ok, label).toBe(true);
        expect(summarizeMap(map).playable, label).toBe(true);
      }
    }
  }, 60_000);

  test('islands at 256 with seed 42 is deterministic', () => {
    const first = generateMap('islands', 256, 42);
    const second = generateMap('islands', 256, 42);
    expect(second.industries).toEqual(first.industries);
    expect(second.towns).toEqual(first.towns);
  }, 20_000);
});
