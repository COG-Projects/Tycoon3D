// Built-in truck movement handler and the default movement handler map.

import { SETTINGS } from '../../../data/settings';
import { STAGE1_VEHICLE_TYPES } from '../../../data/vehicles/stage1';
import { STAGE2_VEHICLE_TYPES } from '../../../data/vehicles/stage2';
import type { VehicleType } from '../../../data/vehicles/types';
import { findPath } from '../../pathfinding';
import { LIVE_VEHICLE_REGISTRY, createBoatMovementHandler, createPlaneMovementHandler, createTrainMovementHandler } from '../liveMovement';
import { createCongestionModel, type CongestionModel } from '../../roads/congestion';
import { createFlowTracker, type FlowTracker } from '../../roads/flow';
import {
  createRoadGraph,
  type RoadDirection,
  type RoadEdge,
  type RoadGraph,
  type RoadGraphSource,
  type RoadSurface,
} from '../../roads/graph';
import { createOneWayRestrictedGraph } from '../../roads/oneway';
import { createTruckRoadPlanner, type TruckRoadPlanner } from '../../roads/pathCache';
import { summarizeTruckSurfacePath } from '../../roads/surfaces';
import { getHillRating } from '../stats';
import type { GameState, TileCoord } from '../../types';
import type { TransportKind, VehicleState } from '../types';
import { copyTile, isTile, sameTile } from './helpers';
import type {
  DriveRequest,
  DriveResult,
  MovementHandler,
  PathUsableRequest,
  PlanLegRequest,
  PlanLegResult,
} from './types';

// --- Built-in truck movement handler ---

const TRUCK_TYPE_SPEEDS: ReadonlyMap<string, number> = new Map<string, number>(
  [...STAGE1_VEHICLE_TYPES, ...STAGE2_VEHICLE_TYPES].map((type) => [type.id, type.speedTilesPerSec] as const),
);

export function truckSpeed(vehicle: VehicleState): number {
  const speed = TRUCK_TYPE_SPEEDS.get(vehicle.typeId);
  if (typeof speed === 'number' && Number.isFinite(speed) && speed > 0) return speed;
  // Unknown truck type falls back to one tile per second.
  return 1;
}

// Road-rule state shared by the live truck handler: the RD-036 graded graph and path cache,
// the RD-011 flow tracker fed by completed truck steps, and the RD-013 congestion model
// loaded from that flow for later leg plans.
export interface TruckRoadHost {
  state: RoadGraphSource;
  graphVersion: number;
}

export interface TruckRoadRuntime {
  readonly planner: TruckRoadPlanner;
  readonly flow: FlowTracker;
  readonly congestion: CongestionModel;
  readonly graph: RoadGraph;
  readonly graphHost: TruckRoadHost;
  readonly surfaceMap: Map<number, RoadSurface>;
  flatSize: number;
  flatHeights: number[];
  // Last world key whose traffic is in flow/congestion. Default handlers are shared, so a
  // world change clears old traffic instead of applying it to the new world.
  worldKey: number | null;
}

interface GraphSyncKey {
  size: number;
  version: number;
  roads: readonly boolean[];
  heights: readonly number[];
  state: GameState | null;
  upkeep: unknown;
}

// Internal cache key for the last graph sync so repeated planLeg calls do not rescan the map.
const graphSyncKeys = new WeakMap<TruckRoadRuntime, GraphSyncKey>();

export interface TruckMovementHandler extends MovementHandler {
  readonly roadRuntime: TruckRoadRuntime;
}

function createTruckRoadRuntime(): TruckRoadRuntime {
  const graphHost: TruckRoadHost = {
    state: { mapSize: 1, heights: [1], roads: [false] },
    graphVersion: 0,
  };
  const surfaceMap = new Map<number, RoadSurface>();
  const graph = createRoadGraph(graphHost, {
    surface: (index) => surfaceMap.get(index) ?? 'dirt',
  });
  return {
    planner: createTruckRoadPlanner(),
    flow: createFlowTracker(),
    congestion: createCongestionModel(),
    graph,
    graphHost,
    surfaceMap,
    flatSize: 0,
    flatHeights: [],
    worldKey: null,
  };
}

function liveStateFromWorld(world: { data?: unknown }): GameState | null {
  const data = world.data as { state?: GameState } | null | undefined;
  if (!data || typeof data !== 'object') return null;
  const state = data.state;
  if (!state || typeof state !== 'object') return null;
  return state;
}

// Build or update the graded road graph for the current world. graph.update() rebuilds only
// when the road tiles, heights or road surfaces changed. When the world has a finite movement
// version, remember the inputs so unchanged maps skip the full signature scan.
function ensureRoadGraph(
  runtime: TruckRoadRuntime,
  world: { mapSize: number; roads?: readonly boolean[]; version?: number; data?: unknown },
): RoadGraph | null {
  const size = world.mapSize;
  const roads = world.roads;
  if (!Array.isArray(roads) || roads.length !== size * size) return null;
  const state = liveStateFromWorld(world);
  let heights: readonly number[];
  if (state && Array.isArray(state.heights) && state.heights.length === size * size) {
    heights = state.heights;
  } else {
    if (runtime.flatSize !== size || runtime.flatHeights.length !== size * size) {
      runtime.flatSize = size;
      runtime.flatHeights = new Array<number>(size * size).fill(1);
    }
    heights = runtime.flatHeights;
  }
  const version = typeof world.version === 'number' && Number.isFinite(world.version) ? world.version : null;
  const upkeep = state?.roadUpkeep;
  // Road edits bump the movement network version; terrain and upkeep actions replace their
  // state objects. Skip the full graph signature scan while all of them are unchanged.
  // Worlds without a numeric movement version are never cached, so direct in-place edits
  // that do not carry a version still rescan.
  if (version !== null) {
    const cached = graphSyncKeys.get(runtime);
    if (
      cached &&
      cached.size === size &&
      cached.version === version &&
      cached.roads === roads &&
      cached.heights === heights &&
      cached.state === state &&
      cached.upkeep === upkeep
    ) {
      return runtime.graph;
    }
  }
  runtime.surfaceMap.clear();
  if (
    upkeep &&
    typeof upkeep === 'object' &&
    upkeep.version === 1 &&
    Number.isInteger(upkeep.lastMaintenanceDay) &&
    upkeep.lastMaintenanceDay >= 0 &&
    Array.isArray(upkeep.surfaces)
  ) {
    // Same order and cleanup as maintenance.sanitizeInternal: later entries replace earlier
    // ones, dirt removes an override and bad entries are skipped.
    for (const entry of upkeep.surfaces) {
      if (!entry || !Number.isInteger(entry.x) || !Number.isInteger(entry.y)) continue;
      if (entry.x < 0 || entry.y < 0 || entry.x >= size || entry.y >= size) continue;
      const tileIndex = entry.y * size + entry.x;
      if (entry.surface === 'dirt') runtime.surfaceMap.delete(tileIndex);
      else if (entry.surface === 'paved' || entry.surface === 'highway') {
        runtime.surfaceMap.set(tileIndex, entry.surface);
      }
    }
  }
  runtime.graphHost.state = { mapSize: size, heights, roads };
  try {
    runtime.graph.update();
  } catch {
    graphSyncKeys.delete(runtime);
    return null;
  }
  if (version !== null) {
    graphSyncKeys.set(runtime, { size, version, roads, heights, state, upkeep });
  } else {
    graphSyncKeys.delete(runtime);
  }
  return runtime.graph;
}

const worldIds = new WeakMap<object, number>();
let nextWorldId = 1;

function roadWorldId(world: object, state: GameState | null): number {
  const key: object | null =
    state ?? (Array.isArray((world as { roads?: unknown }).roads) ? ((world as { roads: object }).roads) : world);
  if (!key || typeof key !== 'object') return 0;
  let id = worldIds.get(key);
  if (id === undefined) {
    id = nextWorldId++;
    worldIds.set(key, id);
  }
  return id;
}

function syncRoadWorld(runtime: TruckRoadRuntime, worldId: number): void {
  if (runtime.worldKey === worldId) return;
  const previous = runtime.worldKey;
  runtime.worldKey = worldId;
  if (previous === null) return;
  runtime.flow.reset();
  runtime.congestion.loadFlow(runtime.flow);
}

// Legacy fallback is only for paths that touch existing road tiles on water or too-steep
// legacy terrain, i.e. edges the graded graph marks blocked. A path rejected only by other
// rules (for example hill power on a normal edge or a one-way mark) does not fall back.
function legacyPathUsesBlockedEdge(
  runtime: TruckRoadRuntime,
  path: readonly TileCoord[],
): boolean {
  const size = runtime.graph.mapSize;
  let blocked = false;
  for (let i = 1; i < path.length; i++) {
    const from = path[i - 1];
    const to = path[i];
    const edge = runtime.graph.edgeBetween(from.y * size + from.x, to.y * size + to.x);
    if (!edge) return false;
    if (!edge.ok) blocked = true;
  }
  return blocked;
}

function truckTypeOf(vehicle: VehicleState): VehicleType | undefined {
  const type = LIVE_VEHICLE_REGISTRY.byId.get(vehicle.typeId);
  return type && type.transport === 'truck' ? type : undefined;
}

function directionOf(from: TileCoord, to: TileCoord): RoadDirection | null {
  if (to.x === from.x + 1 && to.y === from.y) return 'east';
  if (to.x === from.x - 1 && to.y === from.y) return 'west';
  if (to.x === from.x && to.y === from.y + 1) return 'south';
  if (to.x === from.x && to.y === from.y - 1) return 'north';
  return null;
}

function legacyPathAllowedByOneWay(
  runtime: TruckRoadRuntime,
  state: GameState | null,
  path: readonly TileCoord[],
): boolean {
  const oneWay = state?.oneWay;
  if (!oneWay) return true;
  const restricted = createOneWayRestrictedGraph(runtime.graph, oneWay);
  const size = runtime.graph.mapSize;
  for (let i = 1; i < path.length; i++) {
    const from = path[i - 1];
    const to = path[i];
    const fromIndex = from.y * size + from.x;
    const toIndex = to.y * size + to.x;
    if (!restricted.edgeBetween(fromIndex, toIndex)) return false;
  }
  return true;
}

function recordTraversedEdges(
  runtime: TruckRoadRuntime,
  world: { mapSize: number; roads?: readonly boolean[]; data?: unknown },
  path: readonly TileCoord[],
  startIndex: number,
  endIndex: number,
): void {
  const size = world.mapSize;
  for (let i = Math.max(0, startIndex); i < endIndex && i + 1 < path.length; i++) {
    const from = path[i];
    const to = path[i + 1];
    if (!from || !to) continue;
    if (
      !Number.isInteger(from.x) ||
      !Number.isInteger(from.y) ||
      !Number.isInteger(to.x) ||
      !Number.isInteger(to.y)
    ) {
      continue;
    }
    if (from.x < 0 || from.y < 0 || from.x >= size || from.y >= size) continue;
    if (to.x < 0 || to.y < 0 || to.x >= size || to.y >= size) continue;
    const fromIndex = from.y * size + from.x;
    const toIndex = to.y * size + to.x;
    if (fromIndex === toIndex) continue;
    const direction = directionOf(from, to);
    runtime.flow.recordTrip({
      fromIndex,
      toIndex,
      from: { x: from.x, y: from.y },
      to: { x: to.x, y: to.y },
      ...(direction ? { direction } : {}),
    });
    // Keep the congestion counts equal to the flow counts for this tick without rebuilding
    // the whole congestion model from a flow snapshot on every step.
    runtime.congestion.recordTraffic(fromIndex, toIndex, 1);
  }
}

// Start a new flow tick: clear the per-tick edge counts and the congestion view so only the
// new tick's truck steps count as live traffic.
export function beginTruckRoadTick(runtime: TruckRoadRuntime, tick?: number): void {
  if (typeof tick === 'number' && Number.isInteger(tick) && tick >= 0) runtime.flow.beginTick(tick);
  else runtime.flow.beginTick();
  runtime.congestion.clear();
}

// Truck movement on the road network: plans with the RD-036 road-rule helper (graded graph,
// path cache, hill power, surface cost, one-way marks, congestion), keeps the current path
// while it stays usable, and feeds completed steps to road flow and congestion. When the
// road-rule planner finds no path, the legacy road path keeps existing roads on water or
// steep legacy terrain drivable, with one-way marks still enforced.
export function createTruckMovementHandler(): TruckMovementHandler {
  const runtime = createTruckRoadRuntime();

  const handler: TruckMovementHandler = {
    transport: 'truck',
    roadRuntime: runtime,

    planLeg(request: PlanLegRequest): PlanLegResult {
      const { vehicle, order, stop, route, world } = request;
      const roads = world.roads;
      const mapSize = world.mapSize;
      if (!Array.isArray(roads) || roads.length !== mapSize * mapSize) {
        return { ok: false, alert: 'Road network is not available.' };
      }
      if (!isTile(stop.entryTile)) {
        return { ok: false, alert: `Stop ${stop.id} has no entry tile.` };
      }
      if (!isTile(vehicle.tile)) {
        return { ok: false, alert: 'Vehicle has no tile.' };
      }
      const state = liveStateFromWorld(world);
      const worldId = roadWorldId(world, state);
      syncRoadWorld(runtime, worldId);
      const graph = ensureRoadGraph(runtime, world);
      if (graph) {
        try {
          // Free flow adds no path cost, so only pass the congestion view when an edge is busy
          // or jammed. That keeps the plan cache key stable in free traffic and lets trucks
          // with the same type, start tile and target share one cached plan.
          const busyTraffic = runtime.congestion.edges().some((edge) => edge.hint !== 'free');
          const planned = runtime.planner.plan({
            routeId: `truck:${route.id}:${order.id}:${vehicle.typeId}:${vehicle.tile.x},${vehicle.tile.y}>${stop.entryTile.x},${stop.entryTile.y}:${worldId}`,
            graph,
            from: vehicle.tile,
            to: stop.entryTile,
            vehicleType: truckTypeOf(vehicle),
            oneWay: state?.oneWay ?? null,
            state: state ?? null,
            congestion: busyTraffic ? runtime.congestion : null,
          });
          if (planned.path && planned.path.path.length > 0) {
            return { ok: true, path: planned.path.path.map(copyTile) };
          }
        } catch {
          // A broken road-rule plan falls through to the legacy road path.
        }
      }
      const path = findPath(roads as boolean[], mapSize, vehicle.tile, stop.entryTile);
      if (!path) {
        return {
          ok: false,
          alert: `No route to stop ${stop.id} at (${stop.entryTile.x},${stop.entryTile.y}). Waiting for a road connection.`,
        };
      }
      if (graph) {
        if (!legacyPathAllowedByOneWay(runtime, state, path) || !legacyPathUsesBlockedEdge(runtime, path)) {
          return {
            ok: false,
            alert: `No route to stop ${stop.id} at (${stop.entryTile.x},${stop.entryTile.y}). Waiting for a road connection.`,
          };
        }
      }
      return { ok: true, path: path.map(copyTile) };
    },

    drive(request: DriveRequest): DriveResult {
      const { vehicle, world, ticksPerSecond } = request;
      syncRoadWorld(runtime, roadWorldId(world, liveStateFromWorld(world)));
      const path = vehicle.path;
      const speed = truckSpeed(vehicle);
      const step = speed / (ticksPerSecond > 0 ? ticksPerSecond : SETTINGS.ticksPerSecond);
      let progress = (vehicle.progress ?? 0) + step;
      let pathIndex = vehicle.pathIndex;
      const n = path.length;
      const startIndex = vehicle.pathIndex;
      let guard = 0;

      while (progress >= 1 && guard < 256) {
        guard++;
        progress -= 1;
        if (pathIndex >= n - 2) {
          const from = path[n - 2];
          const arrivedAt = path[n - 1];
          recordTraversedEdges(runtime, world, path, startIndex, n - 1);
          return {
            progress: 0,
            pathIndex: n - 1,
            tile: copyTile(arrivedAt),
            lastDir: { dx: arrivedAt.x - from.x, dy: arrivedAt.y - from.y },
            arrived: true,
          };
        }
        pathIndex++;
      }
      if (progress >= 1) progress = 0.999999;

      recordTraversedEdges(runtime, world, path, startIndex, pathIndex);
      const from = path[pathIndex];
      const to = path[pathIndex + 1];
      return {
        progress,
        pathIndex,
        tile: copyTile(from),
        lastDir: { dx: to.x - from.x, dy: to.y - from.y },
        arrived: false,
      };
    },

    isPathUsable(request: PathUsableRequest): boolean {
      const { vehicle, stop, world } = request;
      const roads = world.roads;
      const mapSize = world.mapSize;
      if (!Array.isArray(roads) || roads.length !== mapSize * mapSize) return false;
      if (!isTile(stop.entryTile)) return false;
      const path = vehicle.path;
      if (!Array.isArray(path) || path.length < 2) return false;
      if (vehicle.pathIndex < 0 || vehicle.pathIndex >= path.length - 1) return false;
      const last = path[path.length - 1];
      if (!sameTile(last, stop.entryTile)) return false;
      for (let i = vehicle.pathIndex; i < path.length; i++) {
        const tile = path[i];
        if (!isTile(tile) || tile.x < 0 || tile.y < 0 || tile.x >= mapSize || tile.y >= mapSize) {
          return false;
        }
        if (!roads[tile.y * mapSize + tile.x]) return false;
      }
      const graph = ensureRoadGraph(runtime, world);
      if (!graph) return false;
      const state = liveStateFromWorld(world);
      const remaining = path.slice(vehicle.pathIndex).map(copyTile);
      const edges: RoadEdge[] = [];
      const directions: RoadDirection[] = [];
      for (let i = 1; i < remaining.length; i++) {
        const from = remaining[i - 1];
        const to = remaining[i];
        const edge = graph.edgeBetween(from.y * mapSize + from.x, to.y * mapSize + to.x);
        if (!edge) return false;
        edges.push(edge);
        directions.push(edge.direction);
      }
      const vehicleType = truckTypeOf(vehicle);
      const hillPower = vehicleType ? getHillRating(vehicleType) ?? Infinity : Infinity;
      const summary = summarizeTruckSurfacePath(graph, remaining, edges, directions, {
        vehicleType,
        hillPower,
        oneWay: state?.oneWay ?? null,
        state: state ?? null,
      });
      if (summary) return true;
      // A path that is not legal for the road-rule planner may still be a legacy path over
      // roads on water or steep terrain. Keep it only when it touches a blocked legacy edge,
      // every step exists on the graph and no one-way mark blocks it.
      if (!edges.some((edge) => edge.ok === false)) {
        return false;
      }
      if (!state?.oneWay) return true;
      return legacyPathAllowedByOneWay(runtime, state, remaining);
    },
  };
  return handler;
}

// Handlers available by default for all four transport kinds. Train, boat and plane handlers
// need live world data (GameState) through StateMachineWorld.data.
export const DEFAULT_MOVEMENT_HANDLERS: Partial<Record<TransportKind, MovementHandler>> = {
  truck: createTruckMovementHandler(),
  train: createTrainMovementHandler(),
  boat: createBoatMovementHandler(),
  plane: createPlaneMovementHandler(),
};
