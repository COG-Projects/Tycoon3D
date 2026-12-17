import { SETTINGS } from '../../data/settings';
import { normalizeSeed } from '../rng';
import type { TileCoord } from '../types';

// WLD-005 rivers and forests. Plain TypeScript only: no DOM, Three.js or Math.random.
//
// Rivers carve connected water channels from inland sources to existing water or the map
// edge, avoiding industries, town buildings and river mouths that would cut the land apart.
// Forests place connected clusters of harvestable tree tiles on remaining land, avoiding
// water, industry footprints and town buildings. Both features are deterministic from the
// world seed and can be saved and loaded as plain JSON.

export const TERRAIN_FEATURES_VERSION = 1 as const;

export const TERRAIN_FEATURE_RULES = Object.freeze({
  // Rivers target two channels on standard maps and three on large maps.
  riverCount: 2,
  riverCountLarge: 3,
  largeMapSize: 256,
  // Sources prefer high ground that is at least this far from water or the map edge.
  minSourceWaterDistance: 6,
  minRiverLength: 8,
  // River paths avoid steep uphill moves through the cost term and keep a gentle shape.
  riverHeightCost: 0.35,
  riverNoiseCost: 0.8,
  // Spacing between river sources, scaled by map size.
  minSourceSpacing: 10,
  // Forests cover a seeded share of remaining land in connected clusters.
  forestLandPerForest: 1_200,
  minForests: 2,
  maxForests: 12,
  minForestTiles: 8,
  maxForestTiles: 16,
  minForestCenterSpacing: 4,
  treesPerTileMin: 3,
  treesPerTileMax: 6,
  logsPerTree: 4,
});

export interface FeatureIndustry {
  readonly tiles: readonly TileCoord[];
}

export interface FeatureTownBuilding {
  readonly tile: TileCoord;
}

export interface FeatureTown {
  readonly tile: TileCoord;
  readonly buildings: readonly FeatureTownBuilding[];
}

export interface FeatureWorld {
  readonly mapSize: number;
  readonly seed: number;
  readonly heights: readonly number[];
  readonly industries?: readonly FeatureIndustry[];
  readonly towns?: readonly FeatureTown[];
}

export interface RiverFeature {
  readonly id: number;
  readonly name: string;
  readonly source: TileCoord;
  readonly mouth: TileCoord;
  readonly tiles: readonly TileCoord[];
  readonly length: number;
  readonly sourceHeight: number;
  readonly joinedExistingWater: boolean;
  readonly reachedBoundary: boolean;
}

export interface TreeTile {
  readonly x: number;
  readonly y: number;
  readonly height: number;
  readonly forestId: number;
  readonly trees: number;
  readonly logs: number;
  readonly harvestable: true;
}

export interface ForestFeature {
  readonly id: number;
  readonly name: string;
  readonly center: TileCoord;
  readonly tiles: readonly TreeTile[];
  readonly tileCount: number;
  readonly treeCount: number;
  readonly totalLogs: number;
  readonly harvestable: boolean;
}

export interface TerrainFeatures {
  readonly version: typeof TERRAIN_FEATURES_VERSION;
  readonly seed: number;
  readonly mapSize: number;
  readonly heights: readonly number[];
  readonly rivers: readonly RiverFeature[];
  readonly forests: readonly ForestFeature[];
}

export interface SavedTerrainFeatures {
  readonly version: number;
  readonly seed: number;
  readonly mapSize: number;
  readonly heights: readonly number[];
  readonly rivers: readonly RiverFeature[];
  readonly forests: readonly ForestFeature[];
}

type Dir = readonly [number, number];
const DIRS: readonly Dir[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeFeaturesSeed(seed: number): number {
  return normalizeSeed(seed);
}

function seedHash(seed: number, salt: number): number {
  let h = Math.imul((seed >>> 0) ^ salt, 2654435761) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519) >>> 0;
  h ^= h >>> 13;
  return h >>> 0;
}

function tileNoise(x: number, y: number, seed: number): number {
  let h =
    Math.imul(x + 1, 374761393) ^
    Math.imul(y + 1, 668265263) ^
    Math.imul(seed + 1, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function coordKey(x: number, y: number): string {
  return `${x},${y}`;
}

function isInBounds(size: number, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < size && y < size;
}

function validateWorld(world: FeatureWorld): void {
  if (!isRecord(world)) throw new Error('Feature world is required.');
  if (!Number.isInteger(world.mapSize) || world.mapSize < 1) {
    throw new Error('Map size must be a positive integer.');
  }
  const count = world.mapSize * world.mapSize;
  if (!Array.isArray(world.heights) || world.heights.length !== count) {
    throw new Error('Heights must have mapSize * mapSize entries.');
  }
  for (let i = 0; i < count; i++) {
    const height = world.heights[i];
    if (
      typeof height !== 'number' ||
      !Number.isInteger(height) ||
      height < 0 ||
      height > SETTINGS.maxLandHeight
    ) {
      throw new Error(
        `Height at index ${i} must be an integer from 0 to ${SETTINGS.maxLandHeight}.`,
      );
    }
  }
}

function collectOccupied(world: FeatureWorld): Uint8Array {
  const size = world.mapSize;
  const occupied = new Uint8Array(size * size);
  const mark = (tile: TileCoord | undefined): void => {
    if (!tile || !Number.isInteger(tile.x) || !Number.isInteger(tile.y)) return;
    if (!isInBounds(size, tile.x, tile.y)) return;
    occupied[tile.y * size + tile.x] = 1;
  };
  for (const industry of world.industries ?? []) {
    for (const tile of industry.tiles ?? []) mark(tile);
  }
  for (const town of world.towns ?? []) {
    mark(town.tile);
    for (const building of town.buildings ?? []) mark(building.tile);
  }
  return occupied;
}

function distanceToWater(heights: readonly number[], size: number): Int32Array {
  const count = size * size;
  const dist = new Int32Array(count).fill(-1);
  const queue = new Int32Array(count);
  let head = 0;
  let tail = 0;
  const push = (index: number, value: number): void => {
    if (dist[index] !== -1) return;
    dist[index] = value;
    queue[tail++] = index;
  };
  for (let i = 0; i < count; i++) {
    if (heights[i]! <= 0) push(i, 0);
  }
  // Treat the map edge as one step from sea so maps without lakes still get rivers.
  for (let x = 0; x < size; x++) {
    push(x, 1);
    push((size - 1) * size + x, 1);
  }
  for (let y = 0; y < size; y++) {
    push(y * size, 1);
    push(y * size + size - 1, 1);
  }
  while (head < tail) {
    const cur = queue[head++]!;
    const cx = cur % size;
    const cy = (cur - cx) / size;
    const next = dist[cur]! + 1;
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!isInBounds(size, nx, ny)) continue;
      const ni = ny * size + nx;
      if (dist[ni] !== -1 || heights[ni]! <= 0) continue;
      dist[ni] = next;
      queue[tail++] = ni;
    }
  }
  return dist;
}

function landStillConnected(heights: readonly number[], size: number): boolean {
  const count = size * size;
  let first = -1;
  let landCount = 0;
  for (let i = 0; i < count; i++) {
    if (heights[i]! > 0) {
      landCount += 1;
      if (first === -1) first = i;
    }
  }
  if (first === -1) return true;
  const seen = new Uint8Array(count);
  const queue = new Int32Array(count);
  let head = 0;
  let tail = 0;
  queue[tail++] = first;
  seen[first] = 1;
  let seenCount = 0;
  while (head < tail) {
    const cur = queue[head++]!;
    seenCount += 1;
    const cx = cur % size;
    const cy = (cur - cx) / size;
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!isInBounds(size, nx, ny)) continue;
      const ni = ny * size + nx;
      if (seen[ni] || heights[ni]! <= 0) continue;
      seen[ni] = 1;
      queue[tail++] = ni;
    }
  }
  return seenCount === landCount;
}

class MinHeap {
  private readonly costs: number[] = [];
  private readonly indices: number[] = [];

  get size(): number {
    return this.indices.length;
  }

  push(cost: number, index: number): void {
    const costs = this.costs;
    const indices = this.indices;
    let i = indices.length;
    costs.push(cost);
    indices.push(index);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (costs[parent]! <= cost) break;
      costs[i] = costs[parent]!;
      indices[i] = indices[parent]!;
      i = parent;
    }
    costs[i] = cost;
    indices[i] = index;
  }

  pop(): readonly [number, number] | undefined {
    const n = this.indices.length;
    if (n === 0) return undefined;
    const topCost = this.costs[0]!;
    const topIndex = this.indices[0]!;
    const lastCost = this.costs.pop()!;
    const lastIndex = this.indices.pop()!;
    const len = n - 1;
    if (len > 0) {
      const costs = this.costs;
      const indices = this.indices;
      let i = 0;
      for (;;) {
        let child = i * 2 + 1;
        if (child >= len) break;
        const right = child + 1;
        if (right < len && costs[right]! < costs[child]!) child = right;
        if (costs[child]! >= lastCost) break;
        costs[i] = costs[child]!;
        indices[i] = indices[child]!;
        i = child;
      }
      costs[i] = lastCost;
      indices[i] = lastIndex;
    }
    return [topCost, topIndex];
  }
}

interface TraceResult {
  readonly tiles: number[];
  readonly joinedExistingWater: boolean;
  readonly reachedBoundary: boolean;
}

function traceRiver(
  heights: readonly number[],
  size: number,
  source: number,
  occupied: Uint8Array,
  seed: number,
): TraceResult | null {
  const count = size * size;
  const dist = new Float64Array(count).fill(Number.POSITIVE_INFINITY);
  const prev = new Int32Array(count).fill(-1);
  const heap = new MinHeap();
  dist[source] = 0;
  heap.push(0, source);
  let bestCost = Number.POSITIVE_INFINITY;
  let bestCurrent = -1;
  let bestWater = -1;
  let bestBoundary = false;

  while (heap.size > 0) {
    const top = heap.pop();
    if (!top) break;
    const [d, cur] = top;
    if (d > dist[cur]! + 1e-9) continue;
    if (d >= bestCost - 1e-9) break;
    const cx = cur % size;
    const cy = (cur - cx) / size;
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!isInBounds(size, nx, ny)) {
        const cost = d + 1;
        if (cost < bestCost - 1e-9) {
          bestCost = cost;
          bestCurrent = cur;
          bestWater = -1;
          bestBoundary = true;
        }
        continue;
      }
      const ni = ny * size + nx;
      if (heights[ni]! <= 0) {
        const cost = d + 1;
        if (cost < bestCost - 1e-9) {
          bestCost = cost;
          bestCurrent = cur;
          bestWater = ni;
          bestBoundary = false;
        }
        continue;
      }
      if (occupied[ni]) continue;
      const stepCost =
        1 +
        heights[ni]! * TERRAIN_FEATURE_RULES.riverHeightCost +
        tileNoise(nx, ny, seed) * TERRAIN_FEATURE_RULES.riverNoiseCost;
      const next = d + stepCost;
      if (next < dist[ni]! - 1e-9 && next < bestCost - 1e-9) {
        dist[ni] = next;
        prev[ni] = cur;
        heap.push(next, ni);
      }
    }
  }
  if (bestCurrent === -1) return null;
  const reversed: number[] = [];
  let cursor = bestCurrent;
  let guard = 0;
  while (cursor !== -1 && guard++ <= count) {
    reversed.push(cursor);
    if (cursor === source) break;
    cursor = prev[cursor]!;
  }
  if (reversed[reversed.length - 1] !== source) return null;
  reversed.reverse();
  if (bestWater >= 0) reversed.push(bestWater);
  return {
    tiles: reversed,
    joinedExistingWater: bestWater >= 0,
    reachedBoundary: bestBoundary,
  };
}

function sourceCandidates(
  heights: readonly number[],
  size: number,
  occupied: Uint8Array,
  seed: number,
  wanted: number,
): number[] {
  const dist = distanceToWater(heights, size);
  const rules = TERRAIN_FEATURE_RULES;
  const thresholds = [rules.minSourceWaterDistance, 4, 2, 1];
  let best: number[] = [];
  for (const threshold of thresholds) {
    const scored: Array<{ index: number; score: number }> = [];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        if (heights[i]! <= 0 || occupied[i]) continue;
        if (dist[i]! < threshold) continue;
        const jitter = tileNoise(x, y, seed ^ 0x51f15e);
        const score = heights[i]! * 12 + dist[i]! * 2 + jitter * 6;
        scored.push({ index: i, score });
      }
    }
    scored.sort((a, b) => b.score - a.score || a.index - b.index);
    best = scored.map((entry) => entry.index);
    if (best.length >= wanted) return best;
  }
  return best;
}

interface RiverBuild {
  readonly heights: number[];
  readonly rivers: RiverFeature[];
}

function carveRivers(
  originalHeights: readonly number[],
  size: number,
  occupied: Uint8Array,
  seed: number,
): RiverBuild {
  const heights = originalHeights.slice();
  const rules = TERRAIN_FEATURE_RULES;
  const wanted = size >= rules.largeMapSize ? rules.riverCountLarge : rules.riverCount;
  const candidates = sourceCandidates(originalHeights, size, occupied, seed, wanted);
  const rivers: RiverFeature[] = [];
  const spacing = Math.max(
    4,
    Math.round((Math.min(size, 256) / 128) * rules.minSourceSpacing),
  );
  const pathSeed = seedHash(seed, 0x7a3c9e21);

  const attemptWithSpacing = (minSpacing: number): void => {
    for (const candidate of candidates) {
      if (rivers.length >= wanted) break;
      if (heights[candidate]! <= 0) continue;
      const sx = candidate % size;
      const sy = (candidate - sx) / size;
      if (
        rivers.some(
          (river) => Math.hypot(river.source.x - sx, river.source.y - sy) < minSpacing,
        )
      ) {
        continue;
      }
      const trace = traceRiver(heights, size, candidate, occupied, pathSeed);
      if (!trace || trace.tiles.length < rules.minRiverLength) continue;
      const backup = trace.tiles.map((index) => heights[index]!);
      for (const index of trace.tiles) heights[index] = 0;
      if (!landStillConnected(heights, size)) {
        for (let i = 0; i < trace.tiles.length; i++) heights[trace.tiles[i]!] = backup[i]!;
        continue;
      }
      const tiles: TileCoord[] = trace.tiles.map((index) => {
        const x = index % size;
        return Object.freeze({ x, y: (index - x) / size });
      });
      const id = rivers.length + 1;
      rivers.push(
        Object.freeze({
          id,
          name: `River ${id}`,
          source: tiles[0]!,
          mouth: tiles[tiles.length - 1]!,
          tiles: Object.freeze(tiles),
          length: tiles.length,
          sourceHeight: originalHeights[candidate]!,
          joinedExistingWater: trace.joinedExistingWater,
          reachedBoundary: trace.reachedBoundary,
        }),
      );
    }
  };

  attemptWithSpacing(spacing);
  if (rivers.length < wanted) attemptWithSpacing(0);
  return { heights, rivers };
}

function forestCandidates(
  heights: readonly number[],
  size: number,
  occupied: Uint8Array,
  seed: number,
): number[] {
  const scored: Array<{ index: number; score: number }> = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (heights[i]! <= 0 || occupied[i]) continue;
      scored.push({ index: i, score: tileNoise(x, y, seed ^ 0x0f0e57) });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((entry) => entry.index);
}

function plantForests(
  heights: readonly number[],
  size: number,
  occupied: Uint8Array,
  seed: number,
): ForestFeature[] {
  const rules = TERRAIN_FEATURE_RULES;
  const count = size * size;
  let landTiles = 0;
  for (let i = 0; i < count; i++) if (heights[i]! > 0 && !occupied[i]) landTiles += 1;
  if (landTiles < rules.minForestTiles) return [];
  const targetForests =
    landTiles < rules.minForestTiles * 2
      ? 1
      : Math.max(rules.minForests, Math.min(rules.maxForests, Math.round(landTiles / rules.forestLandPerForest)));
  const candidates = forestCandidates(heights, size, occupied, seed);
  const rng = mulberry32(seedHash(seed, 0x62f4b8d1));
  const used = new Uint8Array(count);
  const centers: TileCoord[] = [];
  const forests: ForestFeature[] = [];
  const minCenterSpacing =
    size >= 128
      ? rules.minForestCenterSpacing
      : Math.min(3, rules.minForestCenterSpacing);
  const isFreeLand = (index: number): boolean => {
    const x = index % size;
    const y = (index - x) / size;
    return (
      isInBounds(size, x, y) &&
      heights[index]! > 0 &&
      occupied[index] !== 1 &&
      used[index] !== 1
    );
  };

  for (const centerIndex of candidates) {
    if (forests.length >= targetForests) break;
    if (used[centerIndex] || !isFreeLand(centerIndex)) continue;
    const centerX = centerIndex % size;
    const centerY = (centerIndex - centerX) / size;
    if (
      centers.some(
        (center) => Math.hypot(center.x - centerX, center.y - centerY) < minCenterSpacing,
      )
    ) {
      continue;
    }
    const targetSize =
      rules.minForestTiles +
      Math.floor(rng() * (rules.maxForestTiles - rules.minForestTiles + 1));
    const cluster: number[] = [];
    const localSeen = new Set<number>();
    const frontier: number[] = [centerIndex];
    while (cluster.length < targetSize && frontier.length > 0) {
      const pick = Math.floor(rng() * frontier.length);
      const index = frontier[pick]!;
      frontier[pick] = frontier[frontier.length - 1]!;
      frontier.pop();
      if (localSeen.has(index) || !isFreeLand(index)) continue;
      localSeen.add(index);
      cluster.push(index);
      const x = index % size;
      const y = (index - x) / size;
      for (const [dx, dy] of DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (!isInBounds(size, nx, ny)) continue;
        const ni = ny * size + nx;
        if (localSeen.has(ni) || !isFreeLand(ni)) continue;
        frontier.push(ni);
      }
    }
    if (cluster.length < rules.minForestTiles) continue;
    cluster.sort((a, b) => {
      const ay = Math.floor(a / size);
      const by = Math.floor(b / size);
      if (ay !== by) return ay - by;
      return (a % size) - (b % size);
    });
    const id = forests.length + 1;
    const tiles: TreeTile[] = [];
    for (const index of cluster) {
      used[index] = 1;
      const x = index % size;
      const y = (index - x) / size;
      const trees =
        rules.treesPerTileMin +
        Math.floor(rng() * (rules.treesPerTileMax - rules.treesPerTileMin + 1));
      tiles.push(
        Object.freeze({
          x,
          y,
          height: heights[index]!,
          forestId: id,
          trees,
          logs: trees * rules.logsPerTree,
          harvestable: true as const,
        }),
      );
    }
    const tileCount = tiles.length;
    const treeCount = tiles.reduce((total, tile) => total + tile.trees, 0);
    const totalLogs = tiles.reduce((total, tile) => total + tile.logs, 0);
    forests.push(
      Object.freeze({
        id,
        name: `Forest ${id}`,
        center: Object.freeze({ x: centerX, y: centerY }),
        tiles: Object.freeze(tiles),
        tileCount,
        treeCount,
        totalLogs,
        harvestable: true,
      }),
    );
    centers.push(Object.freeze({ x: centerX, y: centerY }));
  }
  return forests;
}

function freezeFeatures(
  seed: number,
  mapSize: number,
  heights: readonly number[],
  rivers: readonly RiverFeature[],
  forests: readonly ForestFeature[],
): TerrainFeatures {
  return Object.freeze({
    version: TERRAIN_FEATURES_VERSION,
    seed,
    mapSize,
    heights: Object.freeze(heights.slice()),
    rivers: Object.freeze(rivers.slice()),
    forests: Object.freeze(forests.slice()),
  });
}

/** Generate deterministic rivers and forests for a generated world. */
export function generateTerrainFeatures(world: FeatureWorld): TerrainFeatures {
  validateWorld(world);
  const size = world.mapSize;
  const seed = normalizeFeaturesSeed(world.seed);
  const occupied = collectOccupied(world);
  const rivers = carveRivers(world.heights, size, occupied, seed);
  const forests = plantForests(rivers.heights, size, occupied, seed);
  return freezeFeatures(seed, size, rivers.heights, rivers.rivers, forests);
}

export function countHarvestableTreeTiles(features: TerrainFeatures): number {
  let total = 0;
  for (const forest of features.forests) total += forest.tileCount;
  return total;
}

function copyRiver(river: RiverFeature): RiverFeature {
  return {
    id: river.id,
    name: river.name,
    source: { x: river.source.x, y: river.source.y },
    mouth: { x: river.mouth.x, y: river.mouth.y },
    tiles: river.tiles.map((tile) => ({ x: tile.x, y: tile.y })),
    length: river.length,
    sourceHeight: river.sourceHeight,
    joinedExistingWater: river.joinedExistingWater,
    reachedBoundary: river.reachedBoundary,
  };
}

function copyForest(forest: ForestFeature): ForestFeature {
  return {
    id: forest.id,
    name: forest.name,
    center: { x: forest.center.x, y: forest.center.y },
    tiles: forest.tiles.map((tile) => ({ ...tile })),
    tileCount: forest.tileCount,
    treeCount: forest.treeCount,
    totalLogs: forest.totalLogs,
    harvestable: forest.harvestable,
  };
}

/** Convert terrain features into a plain JSON-safe saved record. */
export function saveTerrainFeatures(features: TerrainFeatures): SavedTerrainFeatures {
  if (!isRecord(features)) throw new Error('Terrain features are required.');
  if (features.version !== TERRAIN_FEATURES_VERSION) {
    throw new Error(`Unsupported terrain feature version: ${String(features.version)}.`);
  }
  return {
    version: features.version,
    seed: features.seed,
    mapSize: features.mapSize,
    heights: [...features.heights],
    rivers: features.rivers.map(copyRiver),
    forests: features.forests.map(copyForest),
  };
}

/** Serialize terrain features to a canonical JSON string for saves. */
export function serializeTerrainFeatures(features: TerrainFeatures): string {
  return JSON.stringify(saveTerrainFeatures(features));
}

function readNonNegativeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer.`);
  }
  return value;
}

function readPositiveInt(value: unknown, label: string): number {
  const parsed = readNonNegativeInt(value, label);
  if (parsed < 1) throw new Error(`${label} must be at least 1.`);
  return parsed;
}

function readNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string.`);
  }
  return value;
}

function readCoord(value: unknown, label: string, size: number): TileCoord {
  if (!isRecord(value)) throw new Error(`${label} must be a tile coordinate.`);
  const x = readNonNegativeInt(value.x, `${label}.x`);
  const y = readNonNegativeInt(value.y, `${label}.y`);
  if (!isInBounds(size, x, y)) throw new Error(`${label} is outside the map.`);
  return { x, y };
}

function parseRiver(value: unknown, index: number, size: number): RiverFeature {
  const label = `River ${index + 1}`;
  if (!isRecord(value)) throw new Error(`${label} must be an object.`);
  const id = readPositiveInt(value.id, `${label}.id`);
  const name = readNonEmptyString(value.name, `${label}.name`);
  if (!Array.isArray(value.tiles) || value.tiles.length === 0) {
    throw new Error(`${label}.tiles must be a non-empty list.`);
  }
  const tiles = value.tiles.map((tile, tileIndex) =>
    Object.freeze(readCoord(tile, `${label}.tiles[${tileIndex}]`, size)),
  );
  for (let i = 1; i < tiles.length; i++) {
    const a = tiles[i - 1]!;
    const b = tiles[i]!;
    if (Math.abs(a.x - b.x) + Math.abs(a.y - b.y) !== 1) {
      throw new Error(`${label} tiles must form a connected 4-neighbor path.`);
    }
  }
  const source = readCoord(value.source, `${label}.source`, size);
  const mouth = readCoord(value.mouth, `${label}.mouth`, size);
  if (source.x !== tiles[0]!.x || source.y !== tiles[0]!.y) {
    throw new Error(`${label}.source must match the first tile.`);
  }
  const last = tiles[tiles.length - 1]!;
  if (mouth.x !== last.x || mouth.y !== last.y) {
    throw new Error(`${label}.mouth must match the last tile.`);
  }
  const length = readPositiveInt(value.length, `${label}.length`);
  if (length !== tiles.length) throw new Error(`${label}.length must match its tiles.`);
  const sourceHeight = readPositiveInt(value.sourceHeight, `${label}.sourceHeight`);
  if (typeof value.joinedExistingWater !== 'boolean') {
    throw new Error(`${label}.joinedExistingWater must be a boolean.`);
  }
  if (typeof value.reachedBoundary !== 'boolean') {
    throw new Error(`${label}.reachedBoundary must be a boolean.`);
  }
  if (value.joinedExistingWater === false && value.reachedBoundary === false) {
    throw new Error(`${label} must join water or reach the map boundary.`);
  }
  return Object.freeze({
    id,
    name,
    source: Object.freeze(source),
    mouth: Object.freeze(mouth),
    tiles: Object.freeze(tiles),
    length,
    sourceHeight,
    joinedExistingWater: value.joinedExistingWater,
    reachedBoundary: value.reachedBoundary,
  });
}

function parseForest(
  value: unknown,
  index: number,
  size: number,
  heights: readonly number[],
  usedTreeTiles: Set<string>,
): ForestFeature {
  const label = `Forest ${index + 1}`;
  if (!isRecord(value)) throw new Error(`${label} must be an object.`);
  const id = readPositiveInt(value.id, `${label}.id`);
  const name = readNonEmptyString(value.name, `${label}.name`);
  const center = readCoord(value.center, `${label}.center`, size);
  if (!Array.isArray(value.tiles) || value.tiles.length === 0) {
    throw new Error(`${label}.tiles must be a non-empty list.`);
  }
  const tiles: TreeTile[] = [];
  let treeCount = 0;
  let totalLogs = 0;
  let centerInTiles = false;
  for (let tileIndex = 0; tileIndex < value.tiles.length; tileIndex++) {
    const raw = value.tiles[tileIndex];
    const tileLabel = `${label}.tiles[${tileIndex}]`;
    if (!isRecord(raw)) throw new Error(`${tileLabel} must be an object.`);
    const x = readNonNegativeInt(raw.x, `${tileLabel}.x`);
    const y = readNonNegativeInt(raw.y, `${tileLabel}.y`);
    if (!isInBounds(size, x, y)) throw new Error(`${tileLabel} is outside the map.`);
    const key = coordKey(x, y);
    if (usedTreeTiles.has(key)) throw new Error(`${tileLabel} duplicates another tree tile.`);
    usedTreeTiles.add(key);
    const height = readPositiveInt(raw.height, `${tileLabel}.height`);
    if (height !== heights[y * size + x]) {
      throw new Error(`${tileLabel}.height must match the saved terrain height.`);
    }
    if (heights[y * size + x]! <= 0) {
      throw new Error(`${tileLabel} cannot stand on water.`);
    }
    const forestId = readPositiveInt(raw.forestId, `${tileLabel}.forestId`);
    if (forestId !== id) throw new Error(`${tileLabel}.forestId must match its forest.`);
    const trees = readPositiveInt(raw.trees, `${tileLabel}.trees`);
    const logs = readPositiveInt(raw.logs, `${tileLabel}.logs`);
    if (raw.harvestable !== true) throw new Error(`${tileLabel}.harvestable must be true.`);
    if (x === center.x && y === center.y) centerInTiles = true;
    treeCount += trees;
    totalLogs += logs;
    tiles.push(
      Object.freeze({
        x,
        y,
        height,
        forestId,
        trees,
        logs,
        harvestable: true as const,
      }),
    );
  }
  const tileSet = new Set(tiles.map((tile) => coordKey(tile.x, tile.y)));
  const reached = new Set<string>([coordKey(tiles[0]!.x, tiles[0]!.y)]);
  const queue = [tiles[0]!];
  while (queue.length > 0) {
    const cur = queue.pop()!;
    for (const [dx, dy] of DIRS) {
      const key = coordKey(cur.x + dx, cur.y + dy);
      if (!tileSet.has(key) || reached.has(key)) continue;
      reached.add(key);
      const next = tiles.find((tile) => tile.x === cur.x + dx && tile.y === cur.y + dy)!;
      queue.push(next);
    }
  }
  if (reached.size !== tiles.length) {
    throw new Error(`${label}.tiles must form one connected cluster.`);
  }
  if (!centerInTiles) throw new Error(`${label}.center must be one of its tree tiles.`);
  const tileCount = readPositiveInt(value.tileCount, `${label}.tileCount`);
  if (tileCount !== tiles.length) throw new Error(`${label}.tileCount must match its tiles.`);
  const savedTreeCount = readPositiveInt(value.treeCount, `${label}.treeCount`);
  if (savedTreeCount !== treeCount) throw new Error(`${label}.treeCount must match its tiles.`);
  const savedLogs = readPositiveInt(value.totalLogs, `${label}.totalLogs`);
  if (savedLogs !== totalLogs) throw new Error(`${label}.totalLogs must match its tiles.`);
  if (value.harvestable !== true) throw new Error(`${label}.harvestable must be true.`);
  return Object.freeze({
    id,
    name,
    center: Object.freeze(center),
    tiles: Object.freeze(tiles),
    tileCount,
    treeCount,
    totalLogs,
    harvestable: true,
  });
}

/** Validate and load terrain features from a saved record or JSON string. */
export function loadTerrainFeatures(input: string | SavedTerrainFeatures): TerrainFeatures {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      throw new Error('Saved terrain features are not valid JSON.');
    }
  }
  if (!isRecord(raw)) throw new Error('Saved terrain features must be an object.');
  if (raw.version !== TERRAIN_FEATURES_VERSION) {
    throw new Error(`Unsupported terrain feature version: ${String(raw.version)}.`);
  }
  const seed = readNonNegativeInt(raw.seed, 'seed');
  const mapSize = readPositiveInt(raw.mapSize, 'mapSize');
  const count = mapSize * mapSize;
  if (!Array.isArray(raw.heights) || raw.heights.length !== count) {
    throw new Error('Saved heights must have mapSize * mapSize entries.');
  }
  const heights: number[] = [];
  for (let i = 0; i < count; i++) {
    const height = raw.heights[i];
    if (
      typeof height !== 'number' ||
      !Number.isInteger(height) ||
      height < 0 ||
      height > SETTINGS.maxLandHeight
    ) {
      throw new Error(
        `Saved height at index ${i} must be an integer from 0 to ${SETTINGS.maxLandHeight}.`,
      );
    }
    heights.push(height);
  }
  if (!Array.isArray(raw.rivers) || !Array.isArray(raw.forests)) {
    throw new Error('Saved terrain features need rivers and forests lists.');
  }
  const riverIds = new Set<number>();
  const rivers: RiverFeature[] = raw.rivers.map((value, index) => {
    const river = parseRiver(value, index, mapSize);
    if (riverIds.has(river.id)) throw new Error(`Duplicate river id: ${river.id}.`);
    riverIds.add(river.id);
    for (const tile of river.tiles) {
      if (heights[tile.y * mapSize + tile.x] !== 0) {
        throw new Error(`River ${river.id} tile (${tile.x},${tile.y}) must be carved water.`);
      }
    }
    return river;
  });
  const forestIds = new Set<number>();
  const usedTreeTiles = new Set<string>();
  const forests: ForestFeature[] = raw.forests.map((value, index) => {
    const forest = parseForest(value, index, mapSize, heights, usedTreeTiles);
    if (forestIds.has(forest.id)) throw new Error(`Duplicate forest id: ${forest.id}.`);
    forestIds.add(forest.id);
    return forest;
  });
  return freezeFeatures(seed, mapSize, heights, rivers, forests);
}
