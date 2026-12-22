import type { GameState, TileCoord } from '../types';
import type { VehicleType } from '../../data/vehicles/types';
import { getBaseSpeed, getHillRating } from '../fleet/stats';
import {
  PATHFIND_RULES,
  findRoadPath,
  type RoadPath,
  type RoadPathOptions,
} from './pathfinding';
import { ROAD_GRAPH_RULES, type RoadGraph } from './graph';
import {
  SURFACE_RULES,
  findTruckSurfacePath,
  summarizeTruckSurfacePath,
  type TruckSurfacePath,
} from './surfaces';
import {
  getOneWayStateSignature,
  type OneWayState,
  type ReadonlyOneWayState,
} from './oneway';
import {
  getPathCongestion,
  type CongestionModel,
  type CongestionPathCost,
} from './congestion';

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

// --- Truck road path planner ---

export interface TruckRoadPlanRequest {
  readonly routeId: string | number;
  readonly graph: RoadGraph;
  readonly from: TileCoord;
  readonly to: TileCoord;
  // Truck type: gives hill power (unless hillPower is set) and vehicle speed.
  readonly vehicleType?: VehicleType;
  // Flat top speed when no vehicleType is given. Default Infinity (surface limit applies).
  readonly baseSpeed?: number;
  // Optional hill power override. Defaults to the vehicle type hill rating, or Infinity.
  readonly hillPower?: number;
  // Surface turn time overrides in seconds. Default SURFACE_RULES values.
  readonly turnTime?: number;
  readonly uTurnTime?: number;
  // One-way marks. Explicit oneWay takes precedence over state.oneWay.
  readonly oneWay?: OneWayState | ReadonlyOneWayState | null;
  readonly state?: Pick<GameState, 'oneWay'> | null;
  // Congestion cost view. Busy edges cost more but stay legal.
  readonly congestion?: CongestionModel | null;
  // Multiplier for congestion delay time. Default 1.
  readonly congestionWeight?: number;
}

export interface TruckRoadPlannerOptions {
  // Maximum cached routes. Default PATH_CACHE_RULES.maxEntries.
  readonly maxEntries?: number;
}

export interface TruckRoadPlanResult {
  readonly routeId: string | number;
  readonly graphVersion: number;
  // Planned route with surface cost, congestion view and total cost. Null when no path.
  readonly path: TruckSurfacePath | null;
  // Cost in seconds before congestion (surface travel time + turn time).
  readonly surfaceCost: number;
  // Extra cost in seconds from congestion delay.
  readonly congestionCost: number;
  // Total route cost in seconds: surfaceCost + congestionCost.
  readonly cost: number;
  // Congestion cost view for the route (zeroes when no path).
  readonly congestion: CongestionPathCost;
  readonly hillPower: number;
  readonly hit: boolean;
  readonly replanned: boolean;
  readonly invalidated: boolean;
  readonly fallback: boolean;
  readonly replans: number;
}

export interface TruckRoadPlanner {
  plan(request: TruckRoadPlanRequest): TruckRoadPlanResult;
  // Drop cached routes for one route ID, or every cached route when routeId is omitted.
  invalidate(routeId?: string | number): number;
  clear(): void;
  stats(): PathCacheStats;
}

interface ActiveTruckPlan {
  readonly request: TruckRoadPlanRequest;
  readonly rawOneWay: OneWayState | ReadonlyOneWayState | null;
  readonly hillPower: number;
  readonly turnTime: number;
  readonly uTurnTime: number;
  readonly congestionWeight: number;
}

const ZERO_CONGESTION: CongestionPathCost = Object.freeze({
  edgeCount: 0,
  congestedEdges: 0,
  baseCost: 0,
  delayTicks: 0,
  delaySeconds: 0,
  extraCost: 0,
  totalCost: 0,
});

function truckVehicleSignature(vehicleType: VehicleType | undefined): string {
  if (!vehicleType) return 'none';
  return `${vehicleType.id}:${vehicleType.transport}:${getBaseSpeed(vehicleType)}:${getHillRating(vehicleType) ?? 'none'}`;
}

function truckBaseSpeedSignature(baseSpeed: number | undefined): string {
  if (baseSpeed === undefined || baseSpeed === Infinity) return 'inf';
  if (typeof baseSpeed === 'number' && Number.isFinite(baseSpeed) && baseSpeed > 0) {
    return String(baseSpeed);
  }
  return '0';
}

function congestionModelSignature(model: CongestionModel | null | undefined): string {
  if (!model) return 'none';
  try {
    const edges = model
      .edges()
      .map((edge) => `${edge.fromIndex}>${edge.toIndex}:${edge.count}:${edge.capacity}`)
      .join(',');
    return `cap:${model.edgeCapacity}:base:${model.baseCost}:${edges}`;
  } catch {
    return 'invalid';
  }
}

// Create one cached planner for truck paths that composes surface speed cost, truck hill
// power, one-way marks and a congestion cost view. The cache key includes the road graph
// version, endpoints, hill power, surface turn times, truck speed, one-way marks and the
// congestion view, so unchanged inputs reuse the result and changed inputs or a broken path
// replan. Congestion only changes edge cost; it never makes an edge illegal.
export function createTruckRoadPlanner(
  options: TruckRoadPlannerOptions = {},
): TruckRoadPlanner {
  if (!options || typeof options !== 'object') {
    throw new Error('Truck road planner options must be an object.');
  }
  let active: ActiveTruckPlan | null = null;
  const finder: PathCacheFinder = (graph, from, to) => {
    const activePlan = active;
    if (!activePlan) return null;
    try {
      const found = findTruckSurfacePath(graph, from, to, {
        vehicleType: activePlan.request.vehicleType,
        baseSpeed: activePlan.request.baseSpeed,
        hillPower: activePlan.hillPower,
        turnTime: activePlan.turnTime,
        uTurnTime: activePlan.uTurnTime,
        oneWay: activePlan.rawOneWay,
        congestion: activePlan.request.congestion ?? null,
        congestionWeight: activePlan.congestionWeight,
      });
      if (!found) return null;
      const base = ROAD_GRAPH_RULES.baseEdgeCost;
      let step = 0;
      let slope = 0;
      for (const edge of found.edges) {
        step += base;
        slope += Math.max(0, edge.cost - base);
      }
      const roadPath: RoadPath = {
        path: found.path,
        edges: found.edges,
        directions: found.directions,
        cost: found.totalCost,
        breakdown: {
          step,
          slope,
          turn: found.turnTime,
          total: found.totalCost,
        },
        hillPower: found.hillPower,
        expanded: found.expanded,
      };
      return roadPath;
    } catch {
      return null;
    }
  };
  const cache = createPathCache({ finder, maxEntries: options.maxEntries });
  const latestRouteKey = new Map<string, string>();

  const plan = (request: TruckRoadPlanRequest): TruckRoadPlanResult => {
    if (!request || typeof request !== 'object') {
      throw new Error('Truck road plan request is missing.');
    }
    const baseRouteKey = routeKeyOf(request.routeId);
    const hillPower =
      request.hillPower !== undefined
        ? normalizeHillPower(request.hillPower)
        : normalizeHillPower(
            request.vehicleType ? getHillRating(request.vehicleType) ?? Infinity : Infinity,
          );
    const turnTime = normalizeNonNegative(request.turnTime, SURFACE_RULES.turnTime);
    const uTurnTime = normalizeNonNegative(request.uTurnTime, SURFACE_RULES.uTurnTime);
    const congestionWeight = normalizeNonNegative(request.congestionWeight, 1);
    const rawOneWay = request.oneWay ?? request.state?.oneWay ?? null;
    const oneWaySignature = getOneWayStateSignature(request.graph, rawOneWay);
    const congestionSignature = congestionModelSignature(request.congestion);
    const compositeRouteId = `truck:${JSON.stringify([
      baseRouteKey,
      truckVehicleSignature(request.vehicleType),
      truckBaseSpeedSignature(request.baseSpeed),
      oneWaySignature,
      congestionSignature,
      congestionWeight,
    ])}`;

    let invalidated = false;
    const previousKey = latestRouteKey.get(baseRouteKey);
    if (previousKey !== undefined && previousKey !== compositeRouteId) {
      if (cache.invalidate(previousKey) > 0) invalidated = true;
    }
    latestRouteKey.set(baseRouteKey, compositeRouteId);

    const activePlan: ActiveTruckPlan = {
      request,
      rawOneWay,
      hillPower,
      turnTime,
      uTurnTime,
      congestionWeight,
    };
    let cacheResult: PathCacheResult | null = null;
    let summary: TruckSurfacePath | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      active = activePlan;
      try {
        cacheResult = cache.getPath({
          routeId: compositeRouteId,
          graph: request.graph,
          from: request.from,
          to: request.to,
          hillPower,
          turnCost: turnTime,
          uTurnCost: uTurnTime,
        });
      } finally {
        active = null;
      }
      if (cacheResult.path === null) {
        summary = null;
        break;
      }
      summary = summarizeTruckSurfacePath(
        request.graph,
        cacheResult.path.path,
        cacheResult.path.edges,
        cacheResult.path.directions,
        {
          vehicleType: request.vehicleType,
          baseSpeed: request.baseSpeed,
          hillPower,
          turnTime,
          uTurnTime,
          oneWay: rawOneWay,
          congestion: request.congestion ?? null,
          congestionWeight,
        },
        cacheResult.path.expanded,
      );
      if (summary) break;
      if (cache.invalidate(compositeRouteId) > 0) invalidated = true;
      if (attempt === 1) break;
    }
    if (!cacheResult) throw new Error('Truck road plan did not produce a cache result.');
    if (summary === null && cacheResult.path !== null) {
      // The cached path failed validation twice. Drop it so a later call can replan cleanly.
      if (cache.invalidate(compositeRouteId) > 0) invalidated = true;
    }
    const pathSummary = summary;
    const congestion = pathSummary
      ? pathSummary.congestion
      : request.congestion
        ? getPathCongestion(request.congestion, [])
        : ZERO_CONGESTION;
    return Object.freeze({
      routeId: request.routeId,
      graphVersion: cacheResult.graphVersion,
      path: pathSummary,
      surfaceCost: pathSummary ? pathSummary.cost : 0,
      congestionCost: pathSummary ? pathSummary.congestionCost : 0,
      cost: pathSummary ? pathSummary.totalCost : 0,
      congestion,
      hillPower,
      hit: cacheResult.hit,
      replanned: cacheResult.replanned,
      invalidated: invalidated || cacheResult.invalidated,
      fallback: cacheResult.fallback,
      replans: cacheResult.replans,
    });
  };

  const invalidate = (routeId?: string | number): number => {
    if (routeId === undefined) {
      const removed = cache.invalidate();
      latestRouteKey.clear();
      return removed;
    }
    const baseKey = routeKeyOf(routeId);
    const compositeKey = latestRouteKey.get(baseKey);
    if (compositeKey === undefined) return 0;
    latestRouteKey.delete(baseKey);
    return cache.invalidate(compositeKey);
  };

  const clear = (): void => {
    cache.clear();
    latestRouteKey.clear();
  };

  const stats = (): PathCacheStats => cache.stats();

  return Object.freeze({ plan, invalidate, clear, stats });
}
