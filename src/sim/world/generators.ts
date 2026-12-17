import { INDUSTRY_PLAN } from '../../data/industries';
import {
  DEFAULT_MAP_GENERATOR_ID,
  getMapGenerator,
  type MapGeneratorDefinition,
  type MapGeneratorId,
} from '../../data/maps/generators';
import { DEFAULT_MAP_SIZE, SETTINGS, type MapSizeSetting } from '../../data/settings';
import { generateIndustries } from '../industryGen';
import { normalizeSeed } from '../rng';
import { generateHeights } from '../terrain';
import { generateTowns } from '../townGen';
import type { IndustryState, TownState } from '../types';
import { checkWorld } from './generate';
import { normalizeMapSize } from './mapSize';

// WLD-003 three seeded map generators: lakes, valleys and islands.
//
// Every generator builds on the WLD-001 terrain pipeline (heights, rivers, lakes, hills)
// with a generator-specific, seed-specific shape pass, then places the planned industries
// and towns so every map is playable at 128x128 and 256x256. The same generator, map size
// and seed always give identical heights, industries and towns.
//
// Preview summaries are pure data (no rendering): land, water, flat and hill fractions,
// enclosed lake count, industries, towns, a playability check, a short text line and a
// 16x16 height thumbnail.

export const MAP_PREVIEW_SIZE = 16;

export type GeneratedMapSize = MapSizeSetting;

export interface GeneratedMap {
  readonly generatorId: MapGeneratorId;
  readonly mapSize: GeneratedMapSize;
  readonly seed: number;
  readonly heights: number[];
  readonly industries: IndustryState[];
  readonly towns: TownState[];
  readonly firstTownId: number;
  readonly nextId: number;
}

export interface MapGeneratorPreview {
  readonly generatorId: MapGeneratorId;
  readonly generatorName: string;
  readonly description: string;
  readonly feature: string;
  readonly mapSize: GeneratedMapSize;
  readonly seed: number;
  readonly tileCount: number;
  readonly waterTiles: number;
  readonly landTiles: number;
  readonly flatLandTiles: number;
  readonly hillTiles: number;
  readonly waterFraction: number;
  readonly landFraction: number;
  readonly flatFraction: number;
  readonly hillFraction: number;
  readonly maxHeight: number;
  readonly minLandHeight: number;
  readonly enclosedWaterTiles: number;
  readonly lakeCount: number;
  readonly industryCount: number;
  readonly townCount: number;
  readonly townBuildingCount: number;
  readonly nextId: number;
  readonly playable: boolean;
  readonly summaryText: string;
  readonly previewSize: number;
  readonly preview: readonly number[];
}

export interface GeneratedMapWithPreview {
  readonly map: GeneratedMap;
  readonly preview: MapGeneratorPreview;
}

const DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function hash2(ix: number, iy: number, seed: number): number {
  let h =
    Math.imul(ix + 1, 374761393) ^
    Math.imul(iy + 1, 668265263) ^
    Math.imul(seed + 1, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function valueNoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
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

function largestLandComponent(heights: readonly number[], size: number): number {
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
      for (const [dx, dy] of DIRS) {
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

function countLand(heights: readonly number[]): number {
  let land = 0;
  for (const height of heights) if (height > 0) land++;
  return land;
}

// 4-neighbor BFS distance from water (water tiles = 0, land = 1+). Map edges count as sea
// so islands keep a water margin for lakes and ridges.
function distanceToWater(heights: readonly number[], size: number): Int16Array {
  const count = size * size;
  const dist = new Int16Array(count).fill(-1);
  const queue = new Int32Array(count);
  let head = 0;
  let tail = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (heights[i]! <= 0) {
        dist[i] = 0;
        queue[tail++] = i;
      } else if (x === 0 || y === 0 || x === size - 1 || y === size - 1) {
        dist[i] = 1;
        queue[tail++] = i;
      }
    }
  }
  while (head < tail) {
    const cur = queue[head++]!;
    const cx = cur % size;
    const cy = (cur - cx) / size;
    const next = dist[cur]! + 1;
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const ni = ny * size + nx;
      if (dist[ni] !== -1 || heights[ni]! <= 0) continue;
      dist[ni] = next;
      queue[tail++] = ni;
    }
  }
  return dist;
}

function seedHash(seed: number, salt: number): number {
  let h = Math.imul((seed >>> 0) ^ salt, 2654435761) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519) >>> 0;
  h ^= h >>> 13;
  return h >>> 0;
}

// --- Lakes: low rolling lowlands with many enclosed lakes ---

function shapeLakes(size: number, seed: number): number[] {
  const heights = generateHeights(size, seed ^ 0x1a2b3c4d);
  const count = size * size;
  const maxH = SETTINGS.maxLandHeight;

  // Lakes is the gentle lowland generator: cap hills at height 2 (or slightly more if the
  // base seed has tall peaks) so plains and lakes dominate.
  const cap = Math.min(maxH, 3);
  for (let i = 0; i < count; i++) {
    if (heights[i]! > cap) heights[i] = cap;
  }

  const dist = distanceToWater(heights, size);
  const rng = mulberry32(seedHash(seed, 0x2c1b3e59));
  const lakes: Array<{ x: number; y: number; r: number }> = [];
  const targetLakes = 7;

  for (let pass = 0; pass < 2 && lakes.length < targetLakes; pass++) {
    const attempts = pass === 0 ? 700 : 500;
    const minRadius = pass === 0 ? 2.3 : 1.6;
    const maxRadius = pass === 0 ? 4.0 : 2.6;
    const spacingExtra = pass === 0 ? 3 : 2;
    for (let attempt = 0; attempt < attempts && lakes.length < targetLakes; attempt++) {
      const radius = minRadius + rng() * (maxRadius - minRadius);
      const margin = Math.ceil(radius + 3);
      if (size <= margin * 2) break;
      const cx = margin + Math.floor(rng() * (size - margin * 2));
      const cy = margin + Math.floor(rng() * (size - margin * 2));
      const ci = cy * size + cx;
      if (heights[ci]! <= 0) continue;
      // Keep a full land ring around the new lake so it is an enclosed lake, not a river.
      if (dist[ci]! <= radius + 2.5) continue;
      if (lakes.some((lake) => Math.hypot(lake.x - cx, lake.y - cy) < lake.r + radius + spacingExtra)) {
        continue;
      }
      const carve: number[] = [];
      const rr = Math.ceil(radius + 1.2);
      let ok = true;
      for (let oy = -rr; oy <= rr && ok; oy++) {
        for (let ox = -rr; ox <= rr; ox++) {
          const x = cx + ox;
          const y = cy + oy;
          if (x < 0 || y < 0 || x >= size || y >= size) {
            ok = false;
            break;
          }
          const d =
            Math.hypot(ox, oy) +
            (valueNoise(x * 0.33 + 4.1, y * 0.33 + 8.7, seed + 777) - 0.5) * 1.0;
          if (d > radius) continue;
          const i = y * size + x;
          if (heights[i]! <= 0) {
            ok = false;
            break;
          }
          carve.push(i);
        }
      }
      if (!ok || carve.length < 8) continue;
      const backup = carve.map((i) => heights[i]!);
      for (const i of carve) heights[i] = 0;
      const land = countLand(heights);
      if (largestLandComponent(heights, size) < land) {
        for (let k = 0; k < carve.length; k++) heights[carve[k]!] = backup[k]!;
        continue;
      }
      lakes.push({ x: cx, y: cy, r: radius });
    }
  }
  return heights;
}

// --- Valleys: broad winding flat valleys between high ridges ---

function shapeValleys(size: number, seed: number): number[] {
  const heights = generateHeights(size, seed ^ 0x55aa1234);
  const maxH = SETTINGS.maxLandHeight;
  const dist = distanceToWater(heights, size);
  const h = seedHash(seed, 0x7d31c2a5);
  const phaseA = ((h & 0xffff) / 0xffff) * Math.PI * 2;
  const phaseB = (((h >>> 16) & 0xffff) / 0xffff) * Math.PI * 2;
  const width = Math.max(4, size * 0.08);
  const edge = Math.max(2, size * 0.035);
  const ridgeScale = 0.062;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (heights[i]! <= 0) continue;
      // Two crossing winding valley floors: a mostly horizontal valley and a mostly
      // vertical valley. Their floors are flat lowland at height 1.
      const yFloor = size * (0.4 + 0.1 * Math.sin((x / size) * Math.PI * 2 * 1.25 + phaseA));
      const xFloor = size * (0.58 + 0.09 * Math.sin((y / size) * Math.PI * 2 * 1.15 + phaseB));
      const lane = Math.min(Math.abs(y - yFloor), Math.abs(x - xFloor));
      const valley = 1 - smoothstep(width * 0.62, width * 1.35, lane);
      if (valley >= 0.999) {
        heights[i] = 1;
        continue;
      }
      const inland = smoothstep(1, Math.min(9, edge + 7), dist[i]!);
      const ridge = valueNoise(x * ridgeScale + 2.3, y * ridgeScale + 6.1, seed + 888);
      const ridge2 = valueNoise(x * ridgeScale * 2.3 + 7.7, y * ridgeScale * 2.3 + 1.9, seed + 1777);
      const shape = 0.35 + 0.5 * ridge + 0.15 * ridge2;
      const levels = Math.round(shape * inland * (1 - valley) * (maxH - 1));
      heights[i] = Math.max(1, Math.min(maxH, 1 + levels));
    }
  }
  return heights;
}

// --- Islands: sea channels split the land into lobes joined by narrow land bridges ---

function tryCarveChannel(
  heights: number[],
  size: number,
  kind: 'horizontal' | 'vertical',
  centerFraction: number,
  amplitude: number,
  frequency: number,
  phase: number,
  halfWidth: number,
  preferredBridges: readonly number[],
): boolean {
  const bandByColumn: Array<Array<{ index: number; height: number }>> = [];
  for (let t = 0; t < size; t++) {
    const centerFrac =
      centerFraction +
      amplitude * Math.sin((t / size) * Math.PI * 2 * frequency + phase);
    const center = Math.round(size * centerFrac);
    const band: Array<{ index: number; height: number }> = [];
    for (let off = -halfWidth; off <= halfWidth; off++) {
      const x = kind === 'horizontal' ? t : center + off;
      const y = kind === 'horizontal' ? center + off : t;
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      const index = y * size + x;
      band.push({ index, height: heights[index]! });
    }
    bandByColumn.push(band);
  }

  const carved: number[] = [];
  let anyCarved = false;
  for (const band of bandByColumn) {
    for (const tile of band) {
      if (heights[tile.index]! > 0) {
        heights[tile.index] = 0;
        carved.push(tile.index);
        anyCarved = true;
      }
    }
  }
  if (!anyCarved) return false;

  const land = countLand(heights);
  // The channel either carved new water or followed existing water. If land stays connected
  // (for example the channel joins two existing water bodies), keep the carved channel.
  if (largestLandComponent(heights, size) === land) return true;

  // Candidate bridge columns: every tile of the channel band there was land, so restoring
  // the column reconnects the two sides across the whole channel width.
  const candidates: Array<{ t: number; distance: number; band: Array<{ index: number; height: number }> }> = [];
  for (let t = 0; t < size; t++) {
    const band = bandByColumn[t]!;
    if (band.length !== halfWidth * 2 + 1) continue;
    if (!band.every((tile) => tile.height > 0)) continue;
    const frac = t / (size - 1);
    const distance = Math.min(...preferredBridges.map((preferred) => Math.abs(frac - preferred)));
    candidates.push({ t, distance, band });
  }
  candidates.sort((a, b) => a.distance - b.distance || a.t - b.t);

  for (const candidate of candidates) {
    for (const tile of candidate.band) heights[tile.index] = tile.height;
    if (largestLandComponent(heights, size) === land) return true;
    // Not enough; carve this column again and try another bridge.
    for (const tile of candidate.band) heights[tile.index] = 0;
  }

  // No bridge worked. The caller restores its backup heights so the map stays connected.
  return false;
}

function shapeIslands(size: number, seed: number): number[] {
  const base = generateHeights(size, seed ^ 0x7f3c9a11);
  const heights = base.slice();
  const halfWidth = size >= 256 ? 2 : 1;
  const h = seedHash(seed, 0x4b8e1d27);
  const phaseA = ((h & 0xffff) / 0xffff) * Math.PI * 2;
  const phaseB = (((h >>> 16) & 0xffff) / 0xffff) * Math.PI * 2;
  const phases = [phaseA, phaseB, (phaseA + Math.PI * 0.7) % (Math.PI * 2)];
  const channels: Array<{
    kind: 'horizontal' | 'vertical';
    center: number;
    amp: number;
    freq: number;
    phase: number;
    bridges: readonly number[];
  }> = [
    { kind: 'horizontal', center: 0.4, amp: 0.085, freq: 1.15, phase: phases[0]!, bridges: [0.3, 0.72] },
    { kind: 'vertical', center: 0.6, amp: 0.075, freq: 1.25, phase: phases[1]!, bridges: [0.32, 0.7] },
    { kind: 'horizontal', center: 0.7, amp: 0.06, freq: 0.9, phase: phases[2]!, bridges: [0.46] },
  ];

  for (const channel of channels) {
    const backup = heights.slice();
    const ok = tryCarveChannel(
      heights,
      size,
      channel.kind,
      channel.center,
      channel.amp,
      channel.freq,
      channel.phase,
      halfWidth,
      channel.bridges,
    );
    if (!ok) {
      for (let i = 0; i < heights.length; i++) heights[i] = backup[i]!;
    }
  }
  return heights;
}

function buildHeights(generatorId: MapGeneratorId, size: number, seed: number): number[] {
  switch (generatorId) {
    case 'lakes':
      return shapeLakes(size, seed);
    case 'valleys':
      return shapeValleys(size, seed);
    case 'islands':
      return shapeIslands(size, seed);
    default:
      throw new RangeError(`Unknown map generator: ${String(generatorId)}.`);
  }
}

function buildMap(generatorId: MapGeneratorId, size: GeneratedMapSize, seed: number): GeneratedMap {
  const heights = buildHeights(generatorId, size, seed);
  const industries = generateIndustries(heights, size, seed);
  const industryTiles = industries.flatMap((industry) => industry.tiles);
  const firstTownId = industries.reduce((max, industry) => Math.max(max, industry.id), 0) + 1;
  const towns = generateTowns(heights, size, seed, industryTiles, firstTownId);
  const nextId = firstTownId + towns.length;
  return {
    generatorId,
    mapSize: size,
    seed,
    heights,
    industries,
    towns,
    firstTownId,
    nextId,
  };
}

export function generateMap(
  generatorId: string = DEFAULT_MAP_GENERATOR_ID,
  mapSize: number = DEFAULT_MAP_SIZE,
  seed: number = 1,
): GeneratedMap {
  const definition = getMapGenerator(generatorId);
  const size = normalizeMapSize(mapSize);
  const effectiveSeed = normalizeSeed(seed);
  const map = buildMap(definition.id, size, effectiveSeed);
  const mapWithId = Object.freeze({ ...map, generatorId: definition.id });
  return mapWithId;
}

function analyzeWater(heights: readonly number[], size: number): {
  waterTiles: number;
  enclosedWaterTiles: number;
  lakeCount: number;
} {
  const count = size * size;
  const edgeWater = new Uint8Array(count);
  const queue = new Int32Array(count);
  let head = 0;
  let tail = 0;
  const push = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = y * size + x;
    if (edgeWater[i] || heights[i]! > 0) return;
    edgeWater[i] = 1;
    queue[tail++] = i;
  };
  for (let x = 0; x < size; x++) {
    push(x, 0);
    push(x, size - 1);
  }
  for (let y = 0; y < size; y++) {
    push(0, y);
    push(size - 1, y);
  }
  while (head < tail) {
    const cur = queue[head++]!;
    const cx = cur % size;
    const cy = (cur - cx) / size;
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const ni = ny * size + nx;
      if (edgeWater[ni] || heights[ni]! > 0) continue;
      edgeWater[ni] = 1;
      queue[tail++] = ni;
    }
  }
  let waterTiles = 0;
  let enclosedWaterTiles = 0;
  for (let i = 0; i < count; i++) {
    if (heights[i]! > 0) continue;
    waterTiles++;
    if (!edgeWater[i]) enclosedWaterTiles++;
  }
  // Count connected enclosed lake bodies (water components not reachable from the map edge).
  const seen = new Uint8Array(count);
  let lakeCount = 0;
  for (let start = 0; start < count; start++) {
    if (heights[start]! > 0 || edgeWater[start] || seen[start]) continue;
    lakeCount++;
    let qHead = 0;
    let qTail = 0;
    queue[qTail++] = start;
    seen[start] = 1;
    while (qHead < qTail) {
      const cur = queue[qHead++]!;
      const cx = cur % size;
      const cy = (cur - cx) / size;
      for (const [dx, dy] of DIRS) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const ni = ny * size + nx;
        if (seen[ni] || edgeWater[ni] || heights[ni]! > 0) continue;
        seen[ni] = 1;
        queue[qTail++] = ni;
      }
    }
  }
  return { waterTiles, enclosedWaterTiles, lakeCount };
}

export function summarizeMap(map: GeneratedMap): MapGeneratorPreview {
  const definition: MapGeneratorDefinition = getMapGenerator(map.generatorId);
  const size = map.mapSize;
  const tileCount = size * size;
  let waterTiles = 0;
  let flatLandTiles = 0;
  let hillTiles = 0;
  let maxHeight = 0;
  let minLandHeight = Number.POSITIVE_INFINITY;
  for (const height of map.heights) {
    if (height <= 0) {
      waterTiles++;
      continue;
    }
    if (height === 1) flatLandTiles++;
    else hillTiles++;
    if (height > maxHeight) maxHeight = height;
    if (height < minLandHeight) minLandHeight = height;
  }
  const landTiles = flatLandTiles + hillTiles;
  const water = analyzeWater(map.heights, size);
  const townBuildingCount = map.towns.reduce((total, town) => total + town.buildings.length, 0);
  const check = checkWorld(map);
  const playable =
    check.ok &&
    map.industries.length === INDUSTRY_PLAN.length &&
    map.towns.length >= 4 &&
    waterTiles > 0 &&
    flatLandTiles > 0;
  const waterFraction = tileCount > 0 ? waterTiles / tileCount : 0;
  const landFraction = tileCount > 0 ? landTiles / tileCount : 0;
  const flatFraction = tileCount > 0 ? flatLandTiles / tileCount : 0;
  const hillFraction = tileCount > 0 ? hillTiles / tileCount : 0;
  const preview: number[] = [];
  for (let gy = 0; gy < MAP_PREVIEW_SIZE; gy++) {
    for (let gx = 0; gx < MAP_PREVIEW_SIZE; gx++) {
      const x = Math.min(size - 1, Math.floor(((gx + 0.5) * size) / MAP_PREVIEW_SIZE));
      const y = Math.min(size - 1, Math.floor(((gy + 0.5) * size) / MAP_PREVIEW_SIZE));
      preview.push(map.heights[y * size + x] ?? 0);
    }
  }
  const summaryText =
    `${definition.name}: ${Math.round(landFraction * 100)}% land, ` +
    `${Math.round(waterFraction * 100)}% water, ${Math.round(hillFraction * 100)}% hills, ` +
    `${water.lakeCount} ${water.lakeCount === 1 ? 'lake' : 'lakes'}, ` +
    `${map.industries.length} industries, ${map.towns.length} towns.`;
  return Object.freeze({
    generatorId: definition.id,
    generatorName: definition.name,
    description: definition.description,
    feature: definition.feature,
    mapSize: size,
    seed: map.seed,
    tileCount,
    waterTiles,
    landTiles,
    flatLandTiles,
    hillTiles,
    waterFraction,
    landFraction,
    flatFraction,
    hillFraction,
    maxHeight,
    minLandHeight: Number.isFinite(minLandHeight) ? minLandHeight : 0,
    enclosedWaterTiles: water.enclosedWaterTiles,
    lakeCount: water.lakeCount,
    industryCount: map.industries.length,
    townCount: map.towns.length,
    townBuildingCount,
    nextId: map.nextId,
    playable,
    summaryText,
    previewSize: MAP_PREVIEW_SIZE,
    preview: Object.freeze(preview),
  });
}

export function generateMapWithPreview(
  generatorId: string = DEFAULT_MAP_GENERATOR_ID,
  mapSize: number = DEFAULT_MAP_SIZE,
  seed: number = 1,
): GeneratedMapWithPreview {
  const map = generateMap(generatorId, mapSize, seed);
  return Object.freeze({ map, preview: summarizeMap(map) });
}

export function previewMapGenerator(
  generatorId: string = DEFAULT_MAP_GENERATOR_ID,
  mapSize: number = DEFAULT_MAP_SIZE,
  seed: number = 1,
): MapGeneratorPreview {
  return generateMapWithPreview(generatorId, mapSize, seed).preview;
}
