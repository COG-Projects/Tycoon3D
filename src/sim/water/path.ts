import type { TileCoord } from '../types';
import {
  WATER_DEPTH_RULES,
  buildWaterDepthMap,
  canShipUseTile,
  isValidWaterTerrain,
  waterMapVersion,
} from './depth';

// RD-019 water pathfinding. Plain TypeScript, no Three.js.
//
// A* on the 4-neighbour water grid. A tile is passable when its depth is at least the ship
// draft (draft 0: depth 0+, draft 1: depth 1+, draft 2: depth 2). Ships never enter shallow
// water or land. Every step costs WATER_PATH_RULES.baseEdgeCost. Ties break on tile index
// so paths are deterministic. Ships share water tiles and never block each other; only
// docks queue by bay (see docks.ts).
//
// Paths cache per route (from > to), water version and draft. The water version comes from
// the height map (depth.ts), so a terrain change makes old cache entries stale. Calls with
// a cache key use WaterPathCache.syncVersion when the water version changes.

export type WaterDirection = 'north' | 'east' | 'south' | 'west';

export interface WaterDirectionStep {
  readonly name: WaterDirection;
  readonly dx: number;
  readonly dy: number;
}

export const WATER_DIRECTIONS: readonly WaterDirectionStep[] = Object.freeze([
  Object.freeze({ name: 'north' as const, dx: 0, dy: -1 }),
  Object.freeze({ name: 'east' as const, dx: 1, dy: 0 }),
  Object.freeze({ name: 'south' as const, dx: 0, dy: 1 }),
  Object.freeze({ name: 'west' as const, dx: -1, dy: 0 }),
]);

export const WATER_PATH_RULES = Object.freeze({
  baseEdgeCost: 1,
  maxCacheEntries: 256,
});

export interface WaterPathSource {
  readonly mapSize: number;
  readonly heights: readonly number[];
}

export interface ShipPath {
  readonly path: readonly Readonly<TileCoord>[];
  readonly steps: number;
  readonly directions: readonly WaterDirection[];
  readonly cost: number;
  readonly draft: number;
  readonly waterVersion: string;
  readonly expanded: number;
  readonly cached: boolean;
}

export interface WaterPathOptions {
  readonly draft?: number;
  readonly cache?: WaterPathCache | null;
  // Override water version. Defaults to waterMapVersion of the height map.
  readonly version?: string | null;
}

function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isWholeCoord(value: unknown): value is TileCoord {
  return (
    typeof value === 'object' &&
    value !== null &&
    isWhole((value as TileCoord).x) &&
    isWhole((value as TileCoord).y)
  );
}

function inBounds(size: number, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < size && y < size;
}

function freezeTile(x: number, y: number): Readonly<TileCoord> {
  return Object.freeze({ x, y });
}

/**
 * Water path cache keyed by water version, route (from > to) and draft.
 * Oldest entry drops when the cache is full. syncVersion(version) drops all entries when
 * the water version changes and returns how many entries were removed.
 */
export class WaterPathCache {
  private entries = new Map<string, ShipPath>();
  private version: string | null = null;
  private readonly limit: number;

  constructor(limit: number = WATER_PATH_RULES.maxCacheEntries) {
    this.limit = isWhole(limit) && limit >= 1 ? limit : WATER_PATH_RULES.maxCacheEntries;
  }

  key(waterVersion: string, from: TileCoord, to: TileCoord, draft: number): string {
    return `${waterVersion}|${from.x},${from.y}>${to.x},${to.y}|d${draft}`;
  }

  get(key: string): ShipPath | null {
    return this.entries.get(key) ?? null;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  set(key: string, path: ShipPath): void {
    if (this.entries.has(key)) {
      this.entries.set(key, path);
      return;
    }
    while (this.entries.size >= this.limit) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.entries.set(key, path);
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }

  get currentVersion(): string | null {
    return this.version;
  }

  syncVersion(version: string | null | undefined): number {
    const next = typeof version === 'string' ? version : null;
    if (this.version === next) return 0;
    const removed = this.entries.size;
    this.entries.clear();
    this.version = next;
    return removed;
  }
}

interface HeapNode {
  index: number;
  f: number;
  g: number;
}

class MinHeap {
  private items: HeapNode[] = [];

  get size(): number {
    return this.items.length;
  }

  push(node: HeapNode): void {
    const items = this.items;
    items.push(node);
    let child = items.length - 1;
    while (child > 0) {
      const parent = (child - 1) >> 1;
      if (this.lessOrEqual(items[parent]!, items[child]!)) break;
      [items[parent], items[child]] = [items[child]!, items[parent]!];
      child = parent;
    }
  }

  pop(): HeapNode | undefined {
    const items = this.items;
    if (items.length === 0) return undefined;
    const top = items[0]!;
    const last = items.pop()!;
    if (items.length === 0) return top;
    items[0] = last;
    let parent = 0;
    for (;;) {
      const left = parent * 2 + 1;
      const right = left + 1;
      let smallest = parent;
      if (left < items.length && this.less(items[left]!, items[smallest]!)) smallest = left;
      if (right < items.length && this.less(items[right]!, items[smallest]!)) smallest = right;
      if (smallest === parent) break;
      [items[parent], items[smallest]] = [items[smallest]!, items[parent]!];
      parent = smallest;
    }
    return top;
  }

  private less(a: HeapNode, b: HeapNode): boolean {
    return a.f < b.f || (a.f === b.f && a.index < b.index);
  }

  private lessOrEqual(a: HeapNode, b: HeapNode): boolean {
    return !this.less(b, a);
  }
}

function freezePath(
  tiles: readonly TileCoord[],
  directions: readonly WaterDirection[],
  draft: number,
  version: string,
  expanded: number,
  cached: boolean,
): ShipPath {
  return Object.freeze({
    path: Object.freeze(tiles.map((tile) => freezeTile(tile.x, tile.y))) as TileCoord[],
    steps: directions.length,
    directions: Object.freeze([...directions]),
    cost: directions.length * WATER_PATH_RULES.baseEdgeCost,
    draft,
    waterVersion: version,
    expanded,
    cached,
  });
}

/**
 * Find a water path for a ship draft. Returns null when from or to is land, out of bounds,
 * shallower than the draft, or disconnected. Ships share water tiles: no occupancy blocks a
 * path. Hit results have cached: true and are frozen copies.
 */
export function findWaterPath(
  state: WaterPathSource | null | undefined,
  from: TileCoord,
  to: TileCoord,
  options: WaterPathOptions = {},
): ShipPath | null {
  if (!state || !isValidWaterTerrain(state.heights, state.mapSize)) return null;
  const size = state.mapSize;
  if (!isWholeCoord(from) || !isWholeCoord(to)) return null;
  if (!inBounds(size, from.x, from.y) || !inBounds(size, to.x, to.y)) return null;
  const draft = options.draft ?? 0;
  if (!isWhole(draft) || draft < 0 || draft > WATER_DEPTH_RULES.maxDepth) return null;

  const depths = buildWaterDepthMap(state.heights, size);
  if (depths.length === 0) return null;
  const startIndex = from.y * size + from.x;
  const goalIndex = to.y * size + to.x;
  if (!canShipUseTile(depths[startIndex], draft)) return null;
  if (!canShipUseTile(depths[goalIndex], draft)) return null;

  const version =
    typeof options.version === 'string' && options.version.length > 0
      ? options.version
      : waterMapVersion(state.heights, size);
  const cache = options.cache ?? null;
  const cacheKey = cache ? cache.key(version, from, to, draft) : null;
  if (cache && cacheKey) {
    const hit = cache.get(cacheKey);
    if (hit) return Object.freeze({ ...hit, cached: true });
  }

  if (startIndex === goalIndex) {
    const result = freezePath([{ x: from.x, y: from.y }], [], draft, version, 0, false);
    if (cache && cacheKey) cache.set(cacheKey, result);
    return result;
  }

  const base = WATER_PATH_RULES.baseEdgeCost;
  const gScore = new Map<number, number>();
  const cameFrom = new Map<number, number>();
  const cameDir = new Map<number, WaterDirection>();
  const closed = new Set<number>();
  const open = new MinHeap();
  const heuristic = (index: number): number => {
    const x = index % size;
    const y = Math.floor(index / size);
    return (Math.abs(x - to.x) + Math.abs(y - to.y)) * base;
  };

  gScore.set(startIndex, 0);
  open.push({ index: startIndex, f: heuristic(startIndex), g: 0 });
  let expanded = 0;
  let found = false;

  while (open.size > 0) {
    const current = open.pop()!;
    if (closed.has(current.index)) continue;
    closed.add(current.index);
    if (current.index === goalIndex) {
      found = true;
      break;
    }
    expanded += 1;
    const cx = current.index % size;
    const cy = Math.floor(current.index / size);
    for (const step of WATER_DIRECTIONS) {
      const nx = cx + step.dx;
      const ny = cy + step.dy;
      if (!inBounds(size, nx, ny)) continue;
      const nextIndex = ny * size + nx;
      if (closed.has(nextIndex)) continue;
      if (!canShipUseTile(depths[nextIndex], draft)) continue;
      const tentative = current.g + base;
      const known = gScore.get(nextIndex);
      if (known !== undefined && known <= tentative) continue;
      gScore.set(nextIndex, tentative);
      cameFrom.set(nextIndex, current.index);
      cameDir.set(nextIndex, step.name);
      open.push({ index: nextIndex, f: tentative + heuristic(nextIndex), g: tentative });
    }
  }

  if (!found) return null;

  const reversed: TileCoord[] = [];
  const directionsReversed: WaterDirection[] = [];
  let cursor: number | undefined = goalIndex;
  while (cursor !== undefined) {
    reversed.push({ x: cursor % size, y: Math.floor(cursor / size) });
    const previous = cameFrom.get(cursor);
    if (previous === undefined) break;
    const dir = cameDir.get(cursor);
    if (dir) directionsReversed.push(dir);
    cursor = previous;
  }
  reversed.reverse();
  directionsReversed.reverse();
  const result = freezePath(reversed, directionsReversed, draft, version, expanded, false);
  if (cache && cacheKey) cache.set(cacheKey, result);
  return result;
}

/**
 * Shared water traffic bookkeeping. Ships share water tiles: any number of ships can be on
 * the same tile and at(x, y) lists all of them in ship id order.
 */
export class SharedWaterTraffic {
  private ships = new Map<number, TileCoord>();

  place(shipId: number, x: number, y: number): boolean {
    if (!isWhole(shipId) || shipId <= 0 || !isWhole(x) || !isWhole(y)) return false;
    this.ships.set(shipId, { x, y });
    return true;
  }

  move(shipId: number, x: number, y: number): boolean {
    if (!this.ships.has(shipId)) return false;
    return this.place(shipId, x, y);
  }

  remove(shipId: number): boolean {
    return this.ships.delete(shipId);
  }

  positionOf(shipId: number): Readonly<TileCoord> | null {
    const tile = this.ships.get(shipId);
    return tile ? freezeTile(tile.x, tile.y) : null;
  }

  at(x: number, y: number): readonly number[] {
    const found: number[] = [];
    for (const [shipId, tile] of this.ships) {
      if (tile.x === x && tile.y === y) found.push(shipId);
    }
    found.sort((a, b) => a - b);
    return Object.freeze(found);
  }

  get shipCount(): number {
    return this.ships.size;
  }

  clear(): void {
    this.ships.clear();
  }
}
