import type { GameState, TileCoord } from '../types';
import { getEffectiveSpeed, getHillRating } from '../fleet/stats';
import type { VehicleType } from '../../data/vehicles/types';
import {
  DEFAULT_ROAD_SURFACE,
  ROAD_SURFACE_DEFS,
  ROAD_SURFACE_IDS,
  getNextRoadSurface,
  getRoadSurfaceDef,
  getRoadSurfaceTier,
  isRoadSurfaceId,
  type RoadSurfaceDef,
  type RoadSurfaceId,
} from '../../data/roads';
import {
  type RoadDirection,
  type RoadEdge,
  type RoadGraph,
  type RoadSurface,
} from './graph';
import { isRoadEdgeUsable } from './pathfinding';
import {
  CONGESTION_RULES,
  createCongestionModel,
  getPathCongestion,
  type CongestionModel,
  type CongestionPathCost,
} from './congestion';
import {
  createOneWayRestrictedGraph,
  type OneWayState,
  type ReadonlyOneWayState,
} from './oneway';

// Road surface rules (RD-006): build/upgrade/maintenance costs, speed limits and
// surface-aware pathfinding. Edge travel time in A* is one tile divided by the slower of
// the vehicle speed on that edge (including hill slowdown and hill power limits) and the
// road surface speed limit. Turn time penalties keep routes simple and deterministic.

export const SURFACE_RULES = Object.freeze({
  defaultSurface: DEFAULT_ROAD_SURFACE,
  // Turn time penalty in seconds for 90 degree turns and U-turns in surface A*.
  turnTime: 0.25,
  uTurnTime: 0.5,
});

export interface SurfaceSpeedOptions {
  // Vehicle type from the vehicle registry. Its base speed, hill power and hill slowdown
  // apply before the surface speed limit caps the result.
  vehicleType?: VehicleType;
  // Flat top speed in tiles per second when no vehicle type is given. Default Infinity,
  // so the surface speed limit itself applies.
  baseSpeed?: number;
  // Climb grade used for the hill speed factor when a vehicle type is given.
  grade?: number;
}

export interface SurfaceTravelOptions extends SurfaceSpeedOptions {
  // Tile count; fractional counts floor to whole tiles.
  tiles?: number;
}

export interface SurfacePathOptions {
  vehicleType?: VehicleType;
  // Flat top speed when no vehicle type is given. Default Infinity (surface limit applies).
  baseSpeed?: number;
  // Vehicle hill power. Defaults to the vehicle type's hill rating, or Infinity.
  hillPower?: number;
  // Turn time penalties in seconds. Negative/non-finite values fall back to the rules.
  turnTime?: number;
  uTurnTime?: number;
}

export interface SurfacePath {
  readonly path: TileCoord[];
  readonly edges: RoadEdge[];
  readonly directions: RoadDirection[];
  // Surface of each traversed edge, aligned with edges.
  readonly surfaces: RoadSurfaceId[];
  // Travel time over edges in seconds.
  readonly travelTime: number;
  // Turn time over intermediate turns in seconds.
  readonly turnTime: number;
  // Total A* cost in seconds (travelTime + turnTime).
  readonly cost: number;
  readonly expanded: number;
}

export interface TruckSurfacePathOptions extends SurfacePathOptions {
  // One-way marks applied to the route. Edge marks block the reverse edge and tile marks
  // only allow travel through the tile in the marked direction. Explicit oneWay takes
  // precedence over state.oneWay.
  oneWay?: OneWayState | ReadonlyOneWayState | null;
  state?: Pick<GameState, 'oneWay'> | null;
  // Congestion cost view. A busy edge adds time cost but never becomes illegal.
  congestion?: CongestionModel | null;
  // Multiplier for congestion delay time in A* and totalCost. Default 1.
  congestionWeight?: number;
}

export interface TruckSurfacePath extends SurfacePath {
  readonly hillPower: number;
  // Congestion cost view for the planned edges (zero extra cost when no model is given).
  readonly congestion: CongestionPathCost;
  // Extra route cost in seconds from congestion delay: delaySeconds * costPerDelayTick * weight.
  readonly congestionCost: number;
  // Surface cost plus congestion cost in seconds (travelTime + turnTime + congestionCost).
  readonly totalCost: number;
}

const DIRECTION_SLOT: Record<RoadDirection, number> = {
  north: 0,
  east: 1,
  south: 2,
  west: 3,
};
const OPPOSITE_SLOT: readonly number[] = [2, 3, 0, 1];
const NONE_SLOT = 4;
const STATE_STRIDE = 5;
const MAX_SURFACE_SPEED = Math.max(
  ...ROAD_SURFACE_DEFS.map((def) => def.speedLimitTilesPerSec),
);
const NO_CONGESTION_MODEL = createCongestionModel({ baseCost: 0 });

function assertSurface(surface: RoadSurface | RoadSurfaceId): RoadSurfaceId {
  if (!isRoadSurfaceId(surface)) {
    throw new Error(`Unknown road surface: ${String(surface)}.`);
  }
  return surface;
}

function normalizeCount(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

function normalizeNonNegative(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, value);
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export function getSurfaceDef(surface: RoadSurfaceId): RoadSurfaceDef {
  return getRoadSurfaceDef(assertSurface(surface));
}

export function getSurfaceSpeedLimit(surface: RoadSurfaceId): number {
  return getSurfaceDef(surface).speedLimitTilesPerSec;
}

export function getSurfaceMaintenancePerTilePerDay(surface: RoadSurfaceId): number {
  return getSurfaceDef(surface).maintenancePerTilePerDay;
}

// Build cost for a number of tiles of one surface. Dirt keeps COSTS.roadPerTile.
export function getSurfaceBuildCost(surface: RoadSurfaceId, tiles = 1): number {
  const count = normalizeCount(tiles);
  if (count === 0) return 0;
  return Math.round(getSurfaceDef(surface).buildCostPerTile * count);
}

// Upgrade cost from one surface to a higher tier for a number of tiles. Same surface is 0;
// downgrades and unknown surfaces throw. Multi-tier upgrades sum the intermediate steps.
export function getSurfaceUpgradeCost(
  from: RoadSurfaceId,
  to: RoadSurfaceId,
  tiles = 1,
): number {
  assertSurface(from);
  assertSurface(to);
  if (from === to) return 0;
  const fromTier = getRoadSurfaceTier(from);
  const toTier = getRoadSurfaceTier(to);
  if (toTier < fromTier) {
    throw new Error(`Cannot downgrade road surface from ${from} to ${to}.`);
  }
  const count = normalizeCount(tiles);
  if (count === 0) return 0;
  let perTile = 0;
  for (let tier = fromTier + 1; tier <= toTier; tier++) {
    perTile += getRoadSurfaceDef(ROAD_SURFACE_IDS[tier]).upgradeCostPerTile;
  }
  return Math.round(perTile * count);
}

// Maintenance cost in money for tiles over a number of days, rounded to cents.
export function getSurfaceMaintenanceCost(
  surface: RoadSurfaceId,
  tiles = 1,
  days = 1,
): number {
  const count = normalizeCount(tiles);
  const dayCount = normalizeCount(days);
  if (count === 0 || dayCount === 0) return 0;
  return roundMoney(getSurfaceDef(surface).maintenancePerTilePerDay * count * dayCount);
}

// Effective speed on a surface in tiles per second. Vehicle type speed and hill slowdown
// apply first; the surface speed limit then caps the result.
export function getSurfaceSpeed(
  surface: RoadSurfaceId,
  options: SurfaceSpeedOptions = {},
): number {
  const limit = getSurfaceSpeedLimit(surface);
  const grade = options.grade ?? 0;
  let base: number;
  if (options.vehicleType) {
    base = getEffectiveSpeed(options.vehicleType, grade);
  } else if (options.baseSpeed === undefined || options.baseSpeed === Infinity) {
    base = Infinity;
  } else if (
    typeof options.baseSpeed === 'number' &&
    Number.isFinite(options.baseSpeed) &&
    options.baseSpeed > 0
  ) {
    base = options.baseSpeed;
  } else {
    base = 0;
  }
  if (base <= 0) return 0;
  return Math.min(base, limit);
}

export function getVehicleSpeedOnSurface(
  vehicleType: VehicleType,
  surface: RoadSurfaceId,
  grade = 0,
): number {
  return getSurfaceSpeed(surface, { vehicleType, grade });
}

// Travel time in seconds for tiles on one surface. Zero tiles costs 0; zero speed costs
// Infinity. Fractional tile counts floor to whole tiles.
export function getSurfaceTravelTime(
  surface: RoadSurfaceId,
  tiles: number,
  options: SurfaceTravelOptions = {},
): number {
  const count = normalizeCount(tiles);
  if (count === 0) return 0;
  const speed = getSurfaceSpeed(surface, options);
  if (speed <= 0) return Infinity;
  return count / speed;
}

function tileIndexAt(graph: RoadGraph, tile: TileCoord): number | null {
  if (!tile || typeof tile !== 'object') return null;
  const { x, y } = tile;
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (!graph.hasRoad(x, y)) return null;
  return y * graph.mapSize + x;
}

function turnTimeFor(
  previousSlot: number,
  nextSlot: number,
  turnTime: number,
  uTurnTime: number,
): number {
  if (previousSlot === NONE_SLOT || previousSlot === nextSlot) return 0;
  if (OPPOSITE_SLOT[previousSlot] === nextSlot) return uTurnTime;
  return turnTime;
}

function edgeSpeed(edge: RoadEdge, options: SurfacePathOptions): number {
  return getSurfaceSpeed(edge.surface, {
    vehicleType: options.vehicleType,
    baseSpeed: options.baseSpeed,
    grade: edge.grade,
  });
}

function resolveTruckHillPower(options: TruckSurfacePathOptions): number {
  const raw =
    options.hillPower ??
    (options.vehicleType ? getHillRating(options.vehicleType) ?? Infinity : Infinity);
  if (raw === undefined || raw === Infinity) return Infinity;
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.floor(raw));
}

function resolveSurfaceTurnTimes(options: TruckSurfacePathOptions): {
  turnTime: number;
  uTurnTime: number;
} {
  return {
    turnTime: normalizeNonNegative(options.turnTime, SURFACE_RULES.turnTime),
    uTurnTime: normalizeNonNegative(options.uTurnTime, SURFACE_RULES.uTurnTime),
  };
}

function resolveCongestionWeight(options: TruckSurfacePathOptions): number {
  return normalizeNonNegative(options.congestionWeight, 1);
}

function edgeCongestionSeconds(
  model: CongestionModel | null | undefined,
  edge: RoadEdge,
  weight: number,
): number {
  if (!model || weight === 0) return 0;
  const data = model.getEdge(edge.fromIndex, edge.toIndex);
  if (!data) return 0;
  return (data.extraCost / CONGESTION_RULES.ticksPerSecond) * weight;
}

function buildTruckSurfacePath(
  path: TileCoord[],
  edges: RoadEdge[],
  directions: RoadDirection[],
  options: TruckSurfacePathOptions,
  hillPower: number,
  expanded: number,
): TruckSurfacePath | null {
  const surfaceOptions: SurfacePathOptions = {
    vehicleType: options.vehicleType,
    baseSpeed: options.baseSpeed,
  };
  const { turnTime, uTurnTime } = resolveSurfaceTurnTimes(options);
  const surfaces: RoadSurfaceId[] = [];
  let travelTime = 0;
  for (const edge of edges) {
    const speed = edgeSpeed(edge, surfaceOptions);
    if (!Number.isFinite(speed) || speed <= 0) return null;
    travelTime += 1 / speed;
    surfaces.push(assertSurface(edge.surface));
  }
  let totalTurnTime = 0;
  for (let i = 1; i < directions.length; i++) {
    totalTurnTime += turnTimeFor(
      DIRECTION_SLOT[directions[i - 1]],
      DIRECTION_SLOT[directions[i]],
      turnTime,
      uTurnTime,
    );
  }
  const model = options.congestion ?? null;
  const weight = resolveCongestionWeight(options);
  const congestion = getPathCongestion(model ?? NO_CONGESTION_MODEL, edges);
  const congestionCost = model
    ? congestion.delaySeconds * CONGESTION_RULES.costPerDelayTick * weight
    : 0;
  const cost = travelTime + totalTurnTime;
  return {
    path,
    edges,
    directions,
    surfaces,
    travelTime,
    turnTime: totalTurnTime,
    cost,
    expanded,
    hillPower,
    congestion,
    congestionCost,
    totalCost: cost + congestionCost,
  };
}

function searchTruckSurfacePath(
  graph: RoadGraph,
  from: TileCoord,
  to: TileCoord,
  options: TruckSurfacePathOptions,
): TruckSurfacePath | null {
  if (!graph || !from || !to) return null;
  const rawOneWay = options.oneWay ?? options.state?.oneWay ?? null;
  const workingGraph = rawOneWay
    ? createOneWayRestrictedGraph(graph, rawOneWay)
    : graph;
  const size = workingGraph.mapSize;
  const startIndex = tileIndexAt(workingGraph, from);
  const goalIndex = tileIndexAt(workingGraph, to);
  if (startIndex === null || goalIndex === null) return null;

  const { turnTime, uTurnTime } = resolveSurfaceTurnTimes(options);
  const hillPower = resolveTruckHillPower(options);
  const vehicleBase = options.vehicleType
    ? getEffectiveSpeed(options.vehicleType, 0)
    : options.baseSpeed === undefined || options.baseSpeed === Infinity
      ? Infinity
      : typeof options.baseSpeed === 'number' &&
          Number.isFinite(options.baseSpeed) &&
          options.baseSpeed > 0
        ? options.baseSpeed
        : 0;
  const maxSpeed = Math.min(vehicleBase, MAX_SURFACE_SPEED);
  if (startIndex !== goalIndex && maxSpeed <= 0) return null;

  if (startIndex === goalIndex) {
    return buildTruckSurfacePath(
      [{ x: from.x, y: from.y }],
      [],
      [],
      options,
      hillPower,
      0,
    );
  }

  const model = options.congestion ?? null;
  const weight = resolveCongestionWeight(options);
  const goalX = to.x;
  const goalY = to.y;
  const stateCount = size * size * STATE_STRIDE;
  const gScore = new Float64Array(stateCount);
  gScore.fill(Infinity);
  const previous = new Int32Array(stateCount);
  previous.fill(-1);
  const closed = new Uint8Array(stateCount);

  const heapState: number[] = [];
  const heapF: number[] = [];
  const heapH: number[] = [];
  const less = (a: number, b: number): boolean => {
    if (heapF[a] !== heapF[b]) return heapF[a] < heapF[b];
    if (heapH[a] !== heapH[b]) return heapH[a] < heapH[b];
    return heapState[a] < heapState[b];
  };
  const swap = (a: number, b: number): void => {
    const s = heapState[a];
    heapState[a] = heapState[b];
    heapState[b] = s;
    const f = heapF[a];
    heapF[a] = heapF[b];
    heapF[b] = f;
    const h = heapH[a];
    heapH[a] = heapH[b];
    heapH[b] = h;
  };
  const push = (state: number, f: number, h: number): void => {
    let index = heapState.length;
    heapState.push(state);
    heapF.push(f);
    heapH.push(h);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (!less(index, parent)) break;
      swap(index, parent);
      index = parent;
    }
  };
  const pop = (): number => {
    const top = heapState[0];
    const lastState = heapState.pop() as number;
    const lastF = heapF.pop() as number;
    const lastH = heapH.pop() as number;
    const length = heapState.length;
    if (length > 0) {
      heapState[0] = lastState;
      heapF[0] = lastF;
      heapH[0] = lastH;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (left < length && less(left, smallest)) smallest = left;
        if (right < length && less(right, smallest)) smallest = right;
        if (smallest === index) break;
        swap(index, smallest);
        index = smallest;
      }
    }
    return top;
  };

  const heuristic = (tileIndex: number): number => {
    const x = tileIndex % size;
    const y = (tileIndex / size) | 0;
    return (Math.abs(x - goalX) + Math.abs(y - goalY)) / maxSpeed;
  };

  const startState = startIndex * STATE_STRIDE + NONE_SLOT;
  gScore[startState] = 0;
  const startH = heuristic(startIndex);
  push(startState, startH, startH);
  let expanded = 0;
  let goalState = -1;

  while (heapState.length > 0) {
    const state = pop();
    if (closed[state] === 1) continue;
    closed[state] = 1;
    expanded += 1;
    const tileIndex = (state / STATE_STRIDE) | 0;
    if (tileIndex === goalIndex) {
      goalState = state;
      break;
    }
    const incomingSlot = state % STATE_STRIDE;
    const currentG = gScore[state];
    const edges = workingGraph.edgesFrom(tileIndex, { includeBlocked: true });
    for (const edge of edges) {
      if (!isRoadEdgeUsable(edge, hillPower)) continue;
      const speed = edgeSpeed(edge, options);
      if (!Number.isFinite(speed) || speed <= 0) continue;
      const nextSlot = DIRECTION_SLOT[edge.direction];
      const nextState = edge.toIndex * STATE_STRIDE + nextSlot;
      if (closed[nextState] === 1) continue;
      const turn = turnTimeFor(incomingSlot, nextSlot, turnTime, uTurnTime);
      const penalty = edgeCongestionSeconds(model, edge, weight);
      const tentative = currentG + 1 / speed + turn + penalty;
      if (tentative < gScore[nextState]) {
        gScore[nextState] = tentative;
        previous[nextState] = state;
        const h = heuristic(edge.toIndex);
        push(nextState, tentative + h, h);
      }
    }
  }

  if (goalState === -1) return null;

  const tileIndexes: number[] = [];
  let cursor = goalState;
  for (;;) {
    tileIndexes.push((cursor / STATE_STRIDE) | 0);
    if (cursor === startState) break;
    const parent = previous[cursor];
    if (parent < 0) return null;
    cursor = parent;
  }
  tileIndexes.reverse();

  const path: TileCoord[] = [];
  for (const index of tileIndexes) {
    path.push({ x: index % size, y: (index / size) | 0 });
  }
  const edges: RoadEdge[] = [];
  const directions: RoadDirection[] = [];
  for (let i = 1; i < tileIndexes.length; i++) {
    const edge = workingGraph.edgeBetween(tileIndexes[i - 1], tileIndexes[i]);
    if (!edge || !isRoadEdgeUsable(edge, hillPower)) return null;
    const speed = edgeSpeed(edge, options);
    if (!Number.isFinite(speed) || speed <= 0) return null;
    edges.push(edge);
    directions.push(edge.direction);
  }
  return buildTruckSurfacePath(path, edges, directions, options, hillPower, expanded);
}

// Surface-aware A* over the road graph. Slower surfaces, hill slowdown and surface speed
// limits increase travel time. Uphill edges above hillPower and water edges are rejected.
export function findSurfacePath(
  graph: RoadGraph,
  from: TileCoord,
  to: TileCoord,
  options: SurfacePathOptions = {},
): SurfacePath | null {
  const found = searchTruckSurfacePath(graph, from, to, options);
  if (!found) return null;
  return {
    path: found.path,
    edges: found.edges,
    directions: found.directions,
    surfaces: found.surfaces,
    travelTime: found.travelTime,
    turnTime: found.turnTime,
    cost: found.cost,
    expanded: found.expanded,
  };
}

// Truck pathfinder that composes surface speed cost and hill power with one-way marks and
// an optional congestion cost view. Busy edges add cost but never lose legality.
export function findTruckSurfacePath(
  graph: RoadGraph,
  from: TileCoord,
  to: TileCoord,
  options: TruckSurfacePathOptions = {},
): TruckSurfacePath | null {
  return searchTruckSurfacePath(graph, from, to, options);
}

// Rebuild the full truck surface path view for a known route and check that it is still
// legal for this graph, vehicle, hill power and one-way state. Returns null when any tile,
// edge or one-way rule no longer allows the route.
export function summarizeTruckSurfacePath(
  graph: RoadGraph,
  path: readonly TileCoord[],
  edges: readonly RoadEdge[],
  directions: readonly RoadDirection[],
  options: TruckSurfacePathOptions = {},
  expanded = 0,
): TruckSurfacePath | null {
  if (
    !graph ||
    typeof graph !== 'object' ||
    !Array.isArray(path) ||
    path.length === 0 ||
    !Array.isArray(edges) ||
    !Array.isArray(directions)
  ) {
    return null;
  }
  if (edges.length !== path.length - 1 || directions.length !== edges.length) return null;
  const rawOneWay = options.oneWay ?? options.state?.oneWay ?? null;
  const workingGraph = rawOneWay
    ? createOneWayRestrictedGraph(graph, rawOneWay)
    : graph;
  const size = workingGraph.mapSize;
  if (!Number.isInteger(size) || size < 1 || !Array.isArray(workingGraph.tiles)) return null;
  const hillPower = resolveTruckHillPower(options);
  const checkedEdges: RoadEdge[] = [];
  const checkedDirections: RoadDirection[] = [];
  const copyPath: TileCoord[] = [];
  let previousIndex: number | null = null;
  for (let i = 0; i < path.length; i++) {
    const tile = path[i];
    if (!tile || typeof tile !== 'object') return null;
    const { x, y } = tile;
    if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
    if (x < 0 || y < 0 || x >= size || y >= size) return null;
    if (!workingGraph.hasRoad(x, y)) return null;
    const index = y * size + x;
    if (i > 0) {
      if (previousIndex === null) return null;
      const actual = workingGraph.edgeBetween(previousIndex, index);
      if (!actual || !isRoadEdgeUsable(actual, hillPower)) return null;
      const expected = edges[i - 1];
      if (
        !expected ||
        expected.fromIndex !== previousIndex ||
        expected.toIndex !== index ||
        directions[i - 1] !== actual.direction
      ) {
        return null;
      }
      const speed = getSurfaceSpeed(actual.surface, {
        vehicleType: options.vehicleType,
        baseSpeed: options.baseSpeed,
        grade: actual.grade,
      });
      if (!Number.isFinite(speed) || speed <= 0) return null;
      checkedEdges.push(actual);
      checkedDirections.push(actual.direction);
    }
    copyPath.push({ x, y });
    previousIndex = index;
  }
  return buildTruckSurfacePath(
    copyPath,
    checkedEdges,
    checkedDirections,
    options,
    hillPower,
    Number.isFinite(expanded) ? expanded : 0,
  );
}

export { getNextRoadSurface };
