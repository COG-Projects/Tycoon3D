import type { TileCoord } from '../types';
import {
  PATHFIND_RULES,
  findRoadPath,
  type RoadPath,
  type RoadPathOptions,
} from './pathfinding';
import type { RoadGraph } from './graph';

// Route path cache (RD-010). Keeps A* results per route and graph version so 100+ trucks
// do not replan every tick. A request is a cache hit only when the route ID, graph version,
// endpoints and vehicle constraints all match the cached entry. A graph version change or a
// route/constraint edit invalidates that route's entry and triggers a fresh replan.
//
// The cache also supports negative results (no path) per route and version. If the injected
// finder throws, the cache falls back to the built-in grade-aware finder unless a custom
// fallbackFinder is given. If the primary finder returns null and a fallbackFinder exists,
// the fallback finder is tried and the result is marked fallback=true.
//
// Storage is bounded LRU (default 512 routes) so large fleets cannot grow it without limit.

export const PATH_CACHE_RULES = Object.freeze({
  maxEntries: 512,
});

export type PathCacheFinder = (
  graph: RoadGraph,
  from: TileCoord,
  to: TileCoord,
  options: RoadPathOptions,
) => RoadPath | null;

export interface PathCacheOptions {
  // Primary pathfinder. Defaults to the RD-002 grade-aware A* (findRoadPath).
  finder?: PathCacheFinder;
  // Fallback pathfinder used when the primary finder throws or returns null.
  fallbackFinder?: PathCacheFinder;
  // Maximum cached routes for LRU eviction. Default 512. Infinity disables eviction.
  maxEntries?: number;
}

export interface PathCacheRequest extends RoadPathOptions {
  routeId: string | number;
  graph: RoadGraph;
  from: TileCoord;
  to: TileCoord;
}

export interface NormalizedPathOptions {
  readonly hillPower: number;
  readonly turnCost: number;
  readonly uTurnCost: number;
}

export interface CachedPathEntry {
  readonly routeId: string | number;
  readonly graphVersion: number;
  readonly from: TileCoord;
  readonly to: TileCoord;
  readonly options: NormalizedPathOptions;
  readonly path: RoadPath | null;
  readonly fallback: boolean;
  readonly replans: number;
}

export interface PathCacheResult {
  readonly routeId: string | number;
  readonly graphVersion: number;
  // Cached or freshly planned path, or null when no path exists.
  readonly path: RoadPath | null;
  // True when the cached entry answered the request without calling a finder.
  readonly hit: boolean;
  // True when a finder ran for this request.
  readonly replanned: boolean;
  // True when a stale entry (old graph version or route/constraint change) was dropped.
  readonly invalidated: boolean;
  // True when a fallback finder supplied the result.
  readonly fallback: boolean;
  // How many times this route has been planned in its current cache lifetime.
  readonly replans: number;
}

export interface PathCacheStats {
  readonly entries: number;
  readonly hits: number;
  readonly misses: number;
  readonly replans: number;
  readonly invalidations: number;
  readonly fallbacks: number;
  readonly evictions: number;
}

export interface PathCache {
  getPath(request: PathCacheRequest): PathCacheResult;
  getEntry(routeId: string | number): CachedPathEntry | null;
  routeIds(): Array<string | number>;
  // Drop one route's cached path, or every route when routeId is omitted. Returns count removed.
  invalidate(routeId?: string | number): number;
  // Drop entries cached under a different graph version. Returns count removed.
  invalidateStale(graphVersion: number): number;
  // Drop all cached routes without resetting counters.
  clear(): void;
  stats(): PathCacheStats;
}

interface InternalEntry {
  readonly routeId: string | number;
  readonly graphVersion: number;
  readonly from: TileCoord;
  readonly to: TileCoord;
  readonly options: NormalizedPathOptions;
  readonly signature: string;
  readonly path: RoadPath | null;
  readonly fallback: boolean;
  replans: number;
  lastUsed: number;
}

const defaultFinder: PathCacheFinder = (graph, from, to, options) =>
  findRoadPath(graph, from, to, options);

function normalizeNonNegative(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, value);
}

function normalizeHillPower(value: number | undefined): number {
  if (value === undefined || value === Infinity) return Infinity;
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function normalizeOptions(options: RoadPathOptions): NormalizedPathOptions {
  return Object.freeze({
    hillPower: normalizeHillPower(options.hillPower),
    turnCost: normalizeNonNegative(options.turnCost, PATHFIND_RULES.turnCost),
    uTurnCost: normalizeNonNegative(options.uTurnCost, PATHFIND_RULES.uTurnCost),
  });
}

function routeKeyOf(routeId: string | number): string {
  if (typeof routeId === 'string' && routeId.length > 0) return `s:${routeId}`;
  if (typeof routeId === 'number' && Number.isFinite(routeId)) return `n:${routeId}`;
  throw new Error('Path cache request needs a route ID.');
}

function coordOf(tile: TileCoord): TileCoord {
  if (!tile || typeof tile !== 'object') {
    throw new Error('Path cache request needs from and to tiles.');
  }
  const { x, y } = tile;
  if (!Number.isInteger(x) || !Number.isInteger(y)) {
    throw new Error('Path cache request coordinates must be integers.');
  }
  return Object.freeze({ x, y });
}

function requestSignature(
  from: TileCoord,
  to: TileCoord,
  options: NormalizedPathOptions,
): string {
  return (
    `${from.x},${from.y}>${to.x},${to.y}|` +
    `h:${options.hillPower}|t:${options.turnCost}|u:${options.uTurnCost}`
  );
}

function graphVersionOf(graph: RoadGraph): number {
  if (!graph || typeof graph !== 'object') {
    throw new Error('Path cache request needs a road graph.');
  }
  const version = graph.graphVersion;
  if (typeof version !== 'number' || !Number.isFinite(version)) {
    throw new Error('Road graph version must be a finite number.');
  }
  return version;
}

export function createPathCache(options: PathCacheOptions = {}): PathCache {
  const primaryFinder = options.finder ?? defaultFinder;
  const fallbackFinder = options.fallbackFinder;
  const maxEntries = options.maxEntries ?? PATH_CACHE_RULES.maxEntries;
  if (
    maxEntries !== Infinity &&
    (!Number.isInteger(maxEntries) || maxEntries < 1)
  ) {
    throw new Error('Path cache maxEntries must be a positive integer.');
  }

  const entries = new Map<string, InternalEntry>();
  let sequence = 0;
  let hits = 0;
  let misses = 0;
  let replansTotal = 0;
  let invalidations = 0;
  let fallbacks = 0;
  let evictions = 0;

  const snapshotEntry = (entry: InternalEntry): CachedPathEntry =>
    Object.freeze({
      routeId: entry.routeId,
      graphVersion: entry.graphVersion,
      from: entry.from,
      to: entry.to,
      options: entry.options,
      path: entry.path,
      fallback: entry.fallback,
      replans: entry.replans,
    });

  const recordPlannedEntry = (
    request: PathCacheRequest,
    routeKey: string,
    graphVersion: number,
    from: TileCoord,
    to: TileCoord,
    normalized: NormalizedPathOptions,
    signature: string,
    path: RoadPath | null,
    fallback: boolean,
  ): CachedPathEntry => {
    const previous = entries.get(routeKey);
    const replans = (previous?.replans ?? 0) + 1;
    const entry: InternalEntry = {
      routeId: request.routeId,
      graphVersion,
      from,
      to,
      options: normalized,
      signature,
      path,
      fallback,
      replans,
      lastUsed: ++sequence,
    };
    // Delete then set keeps the Map ordered from least to most recently used.
    entries.delete(routeKey);
    entries.set(routeKey, entry);
    while (entries.size > maxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
      evictions += 1;
    }
    return snapshotEntry(entry);
  };

  const runFinder = (
    finder: PathCacheFinder,
    graph: RoadGraph,
    from: TileCoord,
    to: TileCoord,
    finderOptions: RoadPathOptions,
  ): { ok: boolean; path: RoadPath | null } => {
    try {
      return { ok: true, path: finder(graph, from, to, finderOptions) ?? null };
    } catch {
      return { ok: false, path: null };
    }
  };

  const getPath = (request: PathCacheRequest): PathCacheResult => {
    if (!request || typeof request !== 'object') {
      throw new Error('Path cache request is missing.');
    }
    const routeKey = routeKeyOf(request.routeId);
    const graphVersion = graphVersionOf(request.graph);
    const from = coordOf(request.from);
    const to = coordOf(request.to);
    const normalized = normalizeOptions(request);
    const signature = requestSignature(from, to, normalized);

    const existing = entries.get(routeKey);
    if (existing) {
      if (existing.graphVersion !== graphVersion) {
        invalidations += 1;
      } else if (existing.signature !== signature) {
        invalidations += 1;
      } else {
        // Cache hit: reuse the cached path (including a cached no-path result).
        existing.lastUsed = ++sequence;
        entries.delete(routeKey);
        entries.set(routeKey, existing);
        hits += 1;
        return Object.freeze({
          routeId: request.routeId,
          graphVersion,
          path: existing.path,
          hit: true,
          replanned: false,
          invalidated: false,
          fallback: existing.fallback,
          replans: existing.replans,
        });
      }
    }

    const invalidated = existing !== undefined;
    misses += 1;
    replansTotal += 1;
    const finderOptions: RoadPathOptions = {
      hillPower: normalized.hillPower,
      turnCost: normalized.turnCost,
      uTurnCost: normalized.uTurnCost,
    };

    let outcome = runFinder(primaryFinder, request.graph, from, to, finderOptions);
    let usedFallback = false;
    if (!outcome.ok || (outcome.path === null && fallbackFinder)) {
      let chosenFallback: PathCacheFinder | null = null;
      if (fallbackFinder && fallbackFinder !== primaryFinder) {
        chosenFallback = fallbackFinder;
      } else if (!outcome.ok && primaryFinder !== defaultFinder) {
        chosenFallback = defaultFinder;
      }
      if (chosenFallback) {
        usedFallback = true;
        fallbacks += 1;
        outcome = runFinder(chosenFallback, request.graph, from, to, finderOptions);
      }
    }

    const entry = recordPlannedEntry(
      request,
      routeKey,
      graphVersion,
      from,
      to,
      normalized,
      signature,
      outcome.path,
      usedFallback,
    );
    return Object.freeze({
      routeId: request.routeId,
      graphVersion,
      path: entry.path,
      hit: false,
      replanned: true,
      invalidated,
      fallback: entry.fallback,
      replans: entry.replans,
    });
  };

  const getEntry = (routeId: string | number): CachedPathEntry | null => {
    const entry = entries.get(routeKeyOf(routeId));
    return entry ? snapshotEntry(entry) : null;
  };

  const routeIds = (): Array<string | number> =>
    Array.from(entries.values(), (entry) => entry.routeId);

  const invalidate = (routeId?: string | number): number => {
    if (routeId === undefined) {
      const removed = entries.size;
      entries.clear();
      invalidations += removed;
      return removed;
    }
    const key = routeKeyOf(routeId);
    const removed = entries.delete(key) ? 1 : 0;
    invalidations += removed;
    return removed;
  };

  const invalidateStale = (graphVersion: number): number => {
    if (typeof graphVersion !== 'number' || !Number.isFinite(graphVersion)) {
      throw new Error('Graph version must be a finite number.');
    }
    let removed = 0;
    for (const [key, entry] of Array.from(entries.entries())) {
      if (entry.graphVersion === graphVersion) continue;
      entries.delete(key);
      removed += 1;
    }
    invalidations += removed;
    return removed;
  };

  const clear = (): void => {
    entries.clear();
  };

  const stats = (): PathCacheStats =>
    Object.freeze({
      entries: entries.size,
      hits,
      misses,
      replans: replansTotal,
      invalidations,
      fallbacks,
      evictions,
    });

  const cache: PathCache = {
    getPath,
    getEntry,
    routeIds,
    invalidate,
    invalidateStale,
    clear,
    stats,
  };
  return Object.freeze(cache);
}
