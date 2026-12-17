import { describe, expect, test } from 'bun:test';
import { createRoadGraph, type RoadGraph } from '../../../src/sim/roads/graph';
import {
  PATH_CACHE_RULES,
  createPathCache,
  type PathCacheFinder,
} from '../../../src/sim/roads/pathCache';
import { findRoadPath, type RoadPathOptions } from '../../../src/sim/roads/pathfinding';
import type { TileCoord } from '../../../src/sim/types';

function index(size: number, x: number, y: number): number {
  return y * size + x;
}

function makeSource(
  size: number,
  roadTiles: Array<[number, number]>,
  heights?: number[],
): { mapSize: number; heights: number[]; roads: boolean[] } {
  const roads = new Array<boolean>(size * size).fill(false);
  for (const [x, y] of roadTiles) roads[index(size, x, y)] = true;
  return {
    mapSize: size,
    heights: heights ?? new Array<number>(size * size).fill(1),
    roads,
  };
}

function countingFinder(): {
  calls: number;
  finder: PathCacheFinder;
} {
  const state = {
    calls: 0,
    finder: ((graph, from, to, options) => {
      state.calls += 1;
      return findRoadPath(graph, from, to, options);
    }) as PathCacheFinder,
  };
  return state;
}

function coordKey(path: readonly TileCoord[]): string[] {
  return path.map((tile) => `${tile.x},${tile.y}`);
}

describe('RD-010 path cache and replan on graph version', () => {
  test('caches paths per route and reuses the cache without replanning', () => {
    const size = 5;
    const source = makeSource(
      size,
      Array.from({ length: 5 }, (_, x) => [x, 2] as [number, number]),
    );
    const graph = createRoadGraph({ state: source, graphVersion: 0 });
    const counter = countingFinder();
    const cache = createPathCache({ finder: counter.finder });
    expect(cache.stats()).toEqual({
      entries: 0,
      hits: 0,
      misses: 0,
      replans: 0,
      invalidations: 0,
      fallbacks: 0,
      evictions: 0,
    });
    expect(PATH_CACHE_RULES.maxEntries).toBe(512);

    const r1 = { routeId: 'r1', graph, from: { x: 0, y: 2 }, to: { x: 4, y: 2 } };
    const first = cache.getPath(r1);
    expect(first.hit).toBe(false);
    expect(first.replanned).toBe(true);
    expect(first.invalidated).toBe(false);
    expect(first.fallback).toBe(false);
    expect(first.replans).toBe(1);
    expect(first.graphVersion).toBe(0);
    expect(coordKey(first.path!.path)).toEqual(['0,2', '1,2', '2,2', '3,2', '4,2']);
    expect(first.path!.cost).toBe(4);
    expect(counter.calls).toBe(1);
    expect(cache.stats()).toEqual({
      entries: 1,
      hits: 0,
      misses: 1,
      replans: 1,
      invalidations: 0,
      fallbacks: 0,
      evictions: 0,
    });

    // Repeated request is a cache hit: same path object, no finder call.
    const second = cache.getPath(r1);
    expect(second.hit).toBe(true);
    expect(second.replanned).toBe(false);
    expect(second.invalidated).toBe(false);
    expect(second.fallback).toBe(false);
    expect(second.replans).toBe(1);
    expect(second.path).toBe(first.path);
    expect(counter.calls).toBe(1);
    expect(cache.stats().hits).toBe(1);
    expect(cache.stats().entries).toBe(1);

    // Explicit defaults normalize to the same cache key and still hit.
    const defaults = cache.getPath({
      ...r1,
      hillPower: Infinity,
      turnCost: 1,
      uTurnCost: 2,
    });
    expect(defaults.hit).toBe(true);
    expect(defaults.replanned).toBe(false);
    expect(counter.calls).toBe(1);
    expect(cache.stats().hits).toBe(2);

    // A second route gets its own cache entry.
    const r2 = { routeId: 'r2', graph, from: { x: 4, y: 2 }, to: { x: 0, y: 2 } };
    const reverse = cache.getPath(r2);
    expect(reverse.hit).toBe(false);
    expect(reverse.replanned).toBe(true);
    expect(reverse.replans).toBe(1);
    expect(coordKey(reverse.path!.path)).toEqual(['4,2', '3,2', '2,2', '1,2', '0,2']);
    expect(reverse.path!.directions.every((direction) => direction === 'west')).toBe(true);
    expect(counter.calls).toBe(2);
    expect(cache.stats().entries).toBe(2);
    expect(cache.routeIds().sort()).toEqual(['r1', 'r2']);
    expect(cache.getPath(r2).hit).toBe(true);
    expect(cache.getPath(r1).hit).toBe(true);
    expect(counter.calls).toBe(2);
    expect(cache.stats().hits).toBe(4);
    expect(cache.stats().misses).toBe(2);

    const entry = cache.getEntry('r1');
    expect(entry).not.toBeNull();
    expect(entry).toMatchObject({
      routeId: 'r1',
      graphVersion: 0,
      from: { x: 0, y: 2 },
      to: { x: 4, y: 2 },
      options: { hillPower: Infinity, turnCost: 1, uTurnCost: 2 },
      fallback: false,
      replans: 1,
    });
    expect(entry!.path).toBe(first.path);
    expect(Object.isFrozen(entry)).toBe(true);
    expect(cache.getEntry('missing')).toBeNull();

    // Numeric and string route IDs are distinct.
    const numeric = cache.getPath({
      routeId: 7,
      graph,
      from: { x: 0, y: 2 },
      to: { x: 2, y: 2 },
    });
    const stringy = cache.getPath({
      routeId: '7',
      graph,
      from: { x: 1, y: 2 },
      to: { x: 3, y: 2 },
    });
    expect(numeric.hit).toBe(false);
    expect(stringy.hit).toBe(false);
    expect(counter.calls).toBe(4);
    expect(cache.stats().entries).toBe(4);

    // Changing a vehicle constraint invalidates the route and replans.
    const hillLimited = cache.getPath({ ...r1, hillPower: 1 });
    expect(hillLimited.hit).toBe(false);
    expect(hillLimited.replanned).toBe(true);
    expect(hillLimited.invalidated).toBe(true);
    expect(hillLimited.replans).toBe(2);
    expect(hillLimited.path!.cost).toBe(4);
    expect(counter.calls).toBe(5);
    expect(cache.stats().invalidations).toBe(1);
    expect(cache.getPath({ ...r1, hillPower: 1 }).hit).toBe(true);
    expect(counter.calls).toBe(5);

    // Editing the route endpoints invalidates the same route and replans.
    const edited = cache.getPath({
      routeId: 'r1',
      graph,
      from: { x: 0, y: 2 },
      to: { x: 3, y: 2 },
      hillPower: 1,
    });
    expect(edited.hit).toBe(false);
    expect(edited.invalidated).toBe(true);
    expect(edited.replanned).toBe(true);
    expect(edited.replans).toBe(3);
    expect(coordKey(edited.path!.path)).toEqual(['0,2', '1,2', '2,2', '3,2']);
    expect(counter.calls).toBe(6);
    expect(cache.stats().invalidations).toBe(2);

    // A cached no-path result is reused too (negative cache).
    const r3 = { routeId: 'r3', graph, from: { x: 0, y: 0 }, to: { x: 4, y: 4 } };
    const noPath = cache.getPath(r3);
    expect(noPath.hit).toBe(false);
    expect(noPath.path).toBeNull();
    expect(noPath.replanned).toBe(true);
    expect(noPath.replans).toBe(1);
    expect(counter.calls).toBe(7);
    const cachedNoPath = cache.getPath(r3);
    expect(cachedNoPath.hit).toBe(true);
    expect(cachedNoPath.path).toBeNull();
    expect(cachedNoPath.replanned).toBe(false);
    expect(counter.calls).toBe(7);
    expect(cache.getEntry('r3')!.path).toBeNull();
  });

  test('graph version changes invalidate affected routes and trigger replan', () => {
    const size = 5;
    const roadTiles: Array<[number, number]> = [];
    for (let x = 0; x < size; x++) roadTiles.push([x, 0], [x, 1]);
    const source = makeSource(size, roadTiles);
    const host = { state: source, graphVersion: 0 };
    const graph = createRoadGraph(host);
    const counter = countingFinder();
    const cache = createPathCache({ finder: counter.finder });
    const r1 = { routeId: 'r1', graph, from: { x: 0, y: 1 }, to: { x: 4, y: 1 } };
    const r2 = { routeId: 'r2', graph, from: { x: 0, y: 0 }, to: { x: 4, y: 0 } };

    const firstR1 = cache.getPath(r1);
    expect(firstR1.hit).toBe(false);
    expect(coordKey(firstR1.path!.path)).toEqual(['0,1', '1,1', '2,1', '3,1', '4,1']);
    expect(firstR1.path!.cost).toBe(4);
    const firstR2 = cache.getPath(r2);
    expect(firstR2.hit).toBe(false);
    expect(firstR2.path!.cost).toBe(4);
    expect(counter.calls).toBe(2);
    expect(cache.getPath(r1).hit).toBe(true);
    expect(cache.getPath(r2).hit).toBe(true);
    expect(counter.calls).toBe(2);
    expect(cache.stats()).toMatchObject({
      entries: 2,
      hits: 2,
      misses: 2,
      replans: 2,
      invalidations: 0,
    });

    // Build road change: remove the middle tile of row 1. The graph bumps graphVersion.
    source.roads[index(size, 2, 1)] = false;
    expect(graph.update()).toBe(true);
    const newVersion = graph.graphVersion;
    expect(newVersion).toBeGreaterThan(0);
    expect(counter.calls).toBe(2);

    // r1 was cached under the old graph version: invalidated and replanned along the detour.
    const replannedR1 = cache.getPath(r1);
    expect(replannedR1.hit).toBe(false);
    expect(replannedR1.invalidated).toBe(true);
    expect(replannedR1.replanned).toBe(true);
    expect(replannedR1.graphVersion).toBe(newVersion);
    expect(replannedR1.replans).toBe(2);
    expect(coordKey(replannedR1.path!.path)).toEqual([
      '0,1',
      '0,0',
      '1,0',
      '2,0',
      '3,0',
      '4,0',
      '4,1',
    ]);
    expect(replannedR1.path!.cost).toBe(8);
    expect(counter.calls).toBe(3);

    // The new result is cached under the new version and hits on repeat.
    const hitR1 = cache.getPath(r1);
    expect(hitR1.hit).toBe(true);
    expect(hitR1.invalidated).toBe(false);
    expect(hitR1.replanned).toBe(false);
    expect(hitR1.path).toBe(replannedR1.path);
    expect(hitR1.graphVersion).toBe(newVersion);
    expect(counter.calls).toBe(3);

    // r2 is also stale on the new graph version and replans once, even though its path is flat.
    const replannedR2 = cache.getPath(r2);
    expect(replannedR2.hit).toBe(false);
    expect(replannedR2.invalidated).toBe(true);
    expect(replannedR2.replanned).toBe(true);
    expect(replannedR2.graphVersion).toBe(newVersion);
    expect(replannedR2.replans).toBe(2);
    expect(replannedR2.path!.cost).toBe(4);
    expect(counter.calls).toBe(4);
    expect(cache.getPath(r2).hit).toBe(true);
    expect(counter.calls).toBe(4);
    expect(cache.stats()).toMatchObject({
      entries: 2,
      hits: 4,
      misses: 4,
      replans: 4,
      invalidations: 2,
      fallbacks: 0,
    });

    // A graph update that changes nothing keeps the version and cache hits.
    expect(graph.update()).toBe(false);
    expect(graph.graphVersion).toBe(newVersion);
    expect(cache.getPath(r1).hit).toBe(true);
    expect(counter.calls).toBe(4);

    // A second graph change removes the goal tile; the route replans to a cached no-path.
    source.roads[index(size, 4, 1)] = false;
    expect(graph.update()).toBe(true);
    const nextVersion = graph.graphVersion;
    expect(nextVersion).toBeGreaterThan(newVersion);
    const noPathR1 = cache.getPath(r1);
    expect(noPathR1.hit).toBe(false);
    expect(noPathR1.invalidated).toBe(true);
    expect(noPathR1.replanned).toBe(true);
    expect(noPathR1.path).toBeNull();
    expect(noPathR1.graphVersion).toBe(nextVersion);
    expect(noPathR1.replans).toBe(3);
    expect(counter.calls).toBe(5);
    const cachedNoPath = cache.getPath(r1);
    expect(cachedNoPath.hit).toBe(true);
    expect(cachedNoPath.path).toBeNull();
    expect(cachedNoPath.replanned).toBe(false);
    expect(counter.calls).toBe(5);

    // Proactive invalidation drops entries from older graph versions.
    const removed = cache.invalidateStale(graph.graphVersion);
    expect(removed).toBe(1);
    expect(cache.stats().entries).toBe(1);
    expect(cache.stats().invalidations).toBe(4);
    expect(cache.invalidateStale(graph.graphVersion)).toBe(0);
    const freshR2 = cache.getPath(r2);
    expect(freshR2.hit).toBe(false);
    expect(freshR2.invalidated).toBe(false);
    expect(freshR2.replanned).toBe(true);
    expect(freshR2.replans).toBe(1);
    expect(freshR2.graphVersion).toBe(nextVersion);
    expect(counter.calls).toBe(6);
  });

  test('falls back to another finder on errors or when the primary returns no path', () => {
    const size = 4;
    const source = makeSource(size, [
      [0, 1],
      [1, 1],
      [2, 1],
    ]);
    const graph = createRoadGraph({ state: source, graphVersion: 0 });
    const request = {
      routeId: 'r1',
      graph,
      from: { x: 0, y: 1 },
      to: { x: 2, y: 1 },
    };
    const expected = findRoadPath(graph, request.from, request.to)!;

    // Primary throws: the injected fallback finder supplies the path and the flag is set.
    let primaryCalls = 0;
    let fallbackCalls = 0;
    const throwingCache = createPathCache({
      finder: () => {
        primaryCalls += 1;
        throw new Error('primary failed');
      },
      fallbackFinder: (g, from, to, options) => {
        fallbackCalls += 1;
        return findRoadPath(g, from, to, options);
      },
    });
    const recovered = throwingCache.getPath(request);
    expect(recovered.hit).toBe(false);
    expect(recovered.replanned).toBe(true);
    expect(recovered.fallback).toBe(true);
    expect(recovered.path!.cost).toBe(expected.cost);
    expect(coordKey(recovered.path!.path)).toEqual(['0,1', '1,1', '2,1']);
    expect(primaryCalls).toBe(1);
    expect(fallbackCalls).toBe(1);
    expect(throwingCache.stats()).toMatchObject({
      entries: 1,
      hits: 0,
      misses: 1,
      replans: 1,
      fallbacks: 1,
    });
    const cachedRecovered = throwingCache.getPath(request);
    expect(cachedRecovered.hit).toBe(true);
    expect(cachedRecovered.fallback).toBe(true);
    expect(cachedRecovered.replanned).toBe(false);
    expect(primaryCalls).toBe(1);
    expect(fallbackCalls).toBe(1);
    expect(throwingCache.stats().hits).toBe(1);
    expect(throwingCache.getEntry('r1')!.fallback).toBe(true);

    // Primary returns null: a provided fallback finder runs and its result is cached.
    let nullPrimaryCalls = 0;
    let nullFallbackCalls = 0;
    const nullPrimaryCache = createPathCache({
      finder: () => {
        nullPrimaryCalls += 1;
        return null;
      },
      fallbackFinder: (g, from, to, options) => {
        nullFallbackCalls += 1;
        return findRoadPath(g, from, to, options);
      },
    });
    const fallbackFound = nullPrimaryCache.getPath(request);
    expect(fallbackFound.fallback).toBe(true);
    expect(fallbackFound.path).not.toBeNull();
    expect(fallbackFound.path!.cost).toBe(2);
    expect(nullPrimaryCalls).toBe(1);
    expect(nullFallbackCalls).toBe(1);
    expect(nullPrimaryCache.stats().fallbacks).toBe(1);
    expect(nullPrimaryCache.getPath(request).hit).toBe(true);
    expect(nullPrimaryCalls).toBe(1);
    expect(nullFallbackCalls).toBe(1);

    // Primary throws and fallback also throws: result is a cached no-path, no exception.
    let bothPrimary = 0;
    let bothFallback = 0;
    const bothThrowCache = createPathCache({
      finder: () => {
        bothPrimary += 1;
        throw new Error('primary');
      },
      fallbackFinder: () => {
        bothFallback += 1;
        throw new Error('fallback');
      },
    });
    const bothFailed = bothThrowCache.getPath(request);
    expect(bothFailed.path).toBeNull();
    expect(bothFailed.fallback).toBe(true);
    expect(bothFailed.replanned).toBe(true);
    expect(bothPrimary).toBe(1);
    expect(bothFallback).toBe(1);
    expect(bothThrowCache.stats()).toMatchObject({ entries: 1, fallbacks: 1 });
    const bothCached = bothThrowCache.getPath(request);
    expect(bothCached.hit).toBe(true);
    expect(bothCached.path).toBeNull();
    expect(bothCached.fallback).toBe(true);
    expect(bothPrimary).toBe(1);
    expect(bothFallback).toBe(1);

    // No fallback finder and a throwing primary: built-in A* is the fallback.
    let defaultFallbackPrimary = 0;
    const builtInFallbackCache = createPathCache({
      finder: () => {
        defaultFallbackPrimary += 1;
        throw new Error('custom failure');
      },
    });
    const builtIn = builtInFallbackCache.getPath(request);
    expect(builtIn.fallback).toBe(true);
    expect(builtIn.path!.cost).toBe(2);
    expect(defaultFallbackPrimary).toBe(1);
    expect(builtInFallbackCache.stats().fallbacks).toBe(1);
    expect(builtInFallbackCache.getPath(request).hit).toBe(true);

    // Primary returns null with no fallback: no path is cached without a fallback flag.
    let nullCalls = 0;
    const nullCache = createPathCache({
      finder: () => {
        nullCalls += 1;
        return null;
      },
    });
    const noFallback = nullCache.getPath(request);
    expect(noFallback.path).toBeNull();
    expect(noFallback.fallback).toBe(false);
    expect(noFallback.replanned).toBe(true);
    expect(nullCalls).toBe(1);
    expect(nullCache.getPath(request).hit).toBe(true);
    expect(nullCalls).toBe(1);

    // Primary returns null and fallback returns null: cached no-path with fallback flag.
    const emptyFallbackCache = createPathCache({
      finder: () => null,
      fallbackFinder: () => null,
    });
    const empty = emptyFallbackCache.getPath(request);
    expect(empty.path).toBeNull();
    expect(empty.fallback).toBe(true);
    expect(emptyFallbackCache.stats().fallbacks).toBe(1);
    expect(emptyFallbackCache.getPath(request).hit).toBe(true);
  });

  test('bounds cache entries with LRU eviction and supports explicit invalidation', () => {
    const size = 5;
    const source = makeSource(
      size,
      Array.from({ length: 5 }, (_, x) => [x, 2] as [number, number]),
    );
    const graph = createRoadGraph({ state: source, graphVersion: 0 });
    const counter = countingFinder();
    const cache = createPathCache({ finder: counter.finder, maxEntries: 2 });
    const req = (routeId: string, x: number) => ({
      routeId,
      graph,
      from: { x: 0, y: 2 },
      to: { x, y: 2 },
    });

    expect(cache.getPath(req('r1', 1)).hit).toBe(false);
    expect(cache.getPath(req('r2', 2)).hit).toBe(false);
    expect(cache.stats().entries).toBe(2);
    expect(cache.stats().evictions).toBe(0);

    // Hit r1 so r2 becomes the least recently used entry.
    expect(cache.getPath(req('r1', 1)).hit).toBe(true);
    expect(counter.calls).toBe(2);

    // Adding r3 evicts r2.
    expect(cache.getPath(req('r3', 3)).hit).toBe(false);
    expect(counter.calls).toBe(3);
    expect(cache.stats().entries).toBe(2);
    expect(cache.stats().evictions).toBe(1);
    expect(cache.routeIds().sort()).toEqual(['r1', 'r3']);
    expect(cache.getPath(req('r1', 1)).hit).toBe(true);
    expect(counter.calls).toBe(3);

    // r2 was evicted: it is planned again and evicts r3 (now least recently used).
    expect(cache.getPath(req('r2', 2)).hit).toBe(false);
    expect(counter.calls).toBe(4);
    expect(cache.stats().evictions).toBe(2);
    expect(cache.routeIds().sort()).toEqual(['r1', 'r2']);
    expect(cache.getPath(req('r3', 3)).hit).toBe(false);
    expect(counter.calls).toBe(5);
    expect(cache.stats().evictions).toBe(3);
    expect(cache.routeIds().sort()).toEqual(['r2', 'r3']);
    expect(cache.getPath(req('r3', 3)).hit).toBe(true);
    expect(counter.calls).toBe(5);

    // Explicit invalidation removes one route or all routes.
    expect(cache.invalidate('r2')).toBe(1);
    expect(cache.invalidate('r2')).toBe(0);
    expect(cache.stats().entries).toBe(1);
    expect(cache.getPath(req('r2', 2)).hit).toBe(false);
    expect(counter.calls).toBe(6);
    expect(cache.stats().entries).toBe(2);
    const removedAll = cache.invalidate();
    expect(removedAll).toBe(2);
    expect(cache.stats().entries).toBe(0);
    expect(cache.routeIds()).toEqual([]);
    expect(cache.getEntry('r2')).toBeNull();

    // clear() empties entries without throwing; stats snapshot is frozen.
    expect(cache.getPath(req('r4', 4)).hit).toBe(false);
    expect(counter.calls).toBe(7);
    expect(cache.stats().entries).toBe(1);
    cache.clear();
    expect(cache.stats().entries).toBe(0);
    expect(cache.routeIds()).toEqual([]);
    const snapshot = cache.stats();
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(snapshot.hits).toBeGreaterThan(0);

    // Invalid setup is rejected clearly.
    expect(() => createPathCache({ maxEntries: 0 })).toThrow('maxEntries');
    expect(() => createPathCache({ maxEntries: -1 })).toThrow('maxEntries');
    expect(() => createPathCache({ maxEntries: 1.5 })).toThrow('maxEntries');
    expect(() =>
      cache.getPath({ ...req('bad', 1), routeId: '' }),
    ).toThrow('route ID');
    expect(() =>
      cache.getPath({ ...req('bad', 1), routeId: Number.NaN }),
    ).toThrow('route ID');
    expect(() =>
      cache.getPath({ ...req('bad', 1), from: { x: 0.5, y: 2 } }),
    ).toThrow('integers');
    expect(() =>
      cache.getPath({ ...req('bad', 1), graph: null as never }),
    ).toThrow('road graph');
    expect(() =>
      cache.getPath({ routeId: 'bad' } as never),
    ).toThrow();
    expect(() => cache.invalidateStale(Number.NaN)).toThrow('Graph version');
  });

  test('uses normalized path options as part of the route key and passes them to finders', () => {
    const size = 4;
    const source = makeSource(size, [
      [0, 1],
      [1, 1],
      [2, 1],
    ]);
    const graph = createRoadGraph({ state: source, graphVersion: 0 });
    const seen: Array<RoadPathOptions> = [];
    const cache = createPathCache({
      finder: (g, from, to, options) => {
        seen.push(options);
        return findRoadPath(g, from, to, options);
      },
    });
    const request = {
      routeId: 'constraints',
      graph,
      from: { x: 0, y: 1 },
      to: { x: 2, y: 1 },
    };
    expect(cache.getPath({ ...request, turnCost: -4, uTurnCost: Number.NaN }).hit).toBe(false);
    expect(seen[0]).toEqual({ hillPower: Infinity, turnCost: 0, uTurnCost: 2 });
    expect(cache.getPath({ ...request, turnCost: 0, uTurnCost: 2 }).hit).toBe(true);
    expect(seen).toHaveLength(1);
    const limited = cache.getPath({ ...request, hillPower: 1, turnCost: 0, uTurnCost: 2 });
    expect(limited.hit).toBe(false);
    expect(limited.invalidated).toBe(true);
    expect(limited.replans).toBe(2);
    expect(seen[1]).toEqual({ hillPower: 1, turnCost: 0, uTurnCost: 2 });
    expect(limited.path!.cost).toBe(2);
    expect(cache.getEntry('constraints')!.options).toEqual({
      hillPower: 1,
      turnCost: 0,
      uTurnCost: 2,
    });
    // Same constraints after normalization hit again.
    expect(cache.getPath({ ...request, hillPower: 1.9, turnCost: 0, uTurnCost: 2 }).hit).toBe(true);
    expect(seen).toHaveLength(2);
  });
});
