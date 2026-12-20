import { AIRCRAFT_VEHICLE_TYPES } from '../../data/vehicles/aircraft';
import { RAIL_LOCO_TYPES, RAIL_VEHICLE_TYPES } from '../../data/vehicles/railRoster';
import { SHIP_VEHICLE_TYPES } from '../../data/vehicles/ships';
import { STAGE1_VEHICLE_TYPES } from '../../data/vehicles/stage1';
import { STAGE2_VEHICLE_TYPES } from '../../data/vehicles/stage2';
import { STAGE3_VEHICLE_TYPES } from '../../data/vehicles/stage3';
import type { VehicleType } from '../../data/vehicles/types';
import { SETTINGS } from '../../data/settings';
import { flightDistance } from '../air/flight';
import type { PaymentVehicle } from '../cargo/payments';
import { getRailGraph, type RailGraph } from '../rail/graph';
import { findTrainPath, RailBlockController, RailPathCache } from '../rail/path';
import { createVehicleRegistry, VEHICLE_REGISTRY, type VehicleRegistry } from '../unlocks/registry';
import { WATER_DEPTH_RULES } from '../water/depth';
import type { GameState, TileCoord } from '../types';
import type {
  DriveRequest,
  DriveResult,
  MovementHandler,
  PathUsableRequest,
  PlanLegRequest,
  PlanLegResult,
} from './stateMachine';
import type { VehicleState } from './types';

// FLT-025 live movement handlers for train, boat and plane. The truck handler stays in
// stateMachine.ts. Train plans over the rail graph, boat plans over the water depth graph and
// plane flies a direct line between the vehicle tile and the stop entry tile. The live tick
// passes the game state through StateMachineWorld.data; handlers fail with a clear alert when
// the needed network data is missing.

export interface LiveRailRuntime {
  readonly railBlocks: RailBlockController;
  readonly railPaths: RailPathCache;
  readonly railHeld: Map<number, Set<number>>;
  readonly railTrains: Set<number>;
  railGridVersion: number | null;
  railGrid: Int32Array | null;
}

export interface LiveMovementData {
  readonly state: GameState;
  readonly rail?: LiveRailRuntime;
}

function buildLiveRegistry(): VehicleRegistry {
  const byId = new Map<string, VehicleType>();
  const lists: readonly (readonly VehicleType[])[] = [
    VEHICLE_REGISTRY.types,
    STAGE1_VEHICLE_TYPES,
    STAGE2_VEHICLE_TYPES,
    STAGE3_VEHICLE_TYPES,
    RAIL_VEHICLE_TYPES,
    AIRCRAFT_VEHICLE_TYPES,
    SHIP_VEHICLE_TYPES,
  ];
  for (const list of lists) {
    for (const type of list) if (!byId.has(type.id)) byId.set(type.id, type);
  }
  return createVehicleRegistry([...byId.values()]);
}

// Every vehicle type in the game (trucks, rail, aircraft and ships). Used for live speed,
// capacity, reliability and payment lookups.
export const LIVE_VEHICLE_REGISTRY: VehicleRegistry = buildLiveRegistry();

export function liveVehicleType(typeId: string): VehicleType | null {
  return LIVE_VEHICLE_REGISTRY.byId.get(typeId) ?? null;
}

// Top speed of one unit type in tiles per second. Unknown types return 0.
export function unitTypeSpeed(typeId: string): number {
  const type = liveVehicleType(typeId);
  if (!type) return 0;
  if (type.transport === 'train') {
    if ('role' in type && type.role === 'loco') return type.maxSpeed;
    if ('speedLimit' in type) return type.speedLimit;
    return 0;
  }
  if ('speedTilesPerSec' in type) return type.speedTilesPerSec;
  return 0;
}

// Vehicle speed in tiles per second: the slowest positive unit speed, or 1 tile/s when the
// type stats are unknown (same fallback as the truck handler).
export function fleetVehicleSpeed(vehicle: VehicleState): number {
  let speed = Infinity;
  for (const unit of vehicle.units) {
    const s = unitTypeSpeed(unit.typeId);
    if (s > 0) speed = Math.min(speed, s);
  }
  return Number.isFinite(speed) ? speed : 1;
}

// Daily running cost of one unit type. LIVE_VEHICLE_REGISTRY covers trucks (all stages), every
// rail locomotive and wagon, aircraft and ships.
function unitRunningCostPerDay(typeId: string): number {
  return liveVehicleType(typeId)?.runningCostPerDay ?? 0;
}

// Daily running cost of one fleet vehicle, summed over its units.
export function fleetVehicleRunningCostPerDay(vehicle: VehicleState): number {
  let total = 0;
  for (const unit of vehicle.units) total += unitRunningCostPerDay(unit.typeId);
  return total;
}

// Cargo capacity of one unit type in units. Locomotives add 0.
export function unitTypeCapacity(typeId: string): number {
  const type = liveVehicleType(typeId);
  if (!type) return 0;
  if (type.transport === 'train') {
    if ('role' in type && type.role === 'wagon') return type.capacity;
    return 0;
  }
  return 'capacity' in type ? type.capacity : 0;
}

export function vehicleCapacity(vehicle: VehicleState): number {
  let total = 0;
  for (const unit of vehicle.units) total += unitTypeCapacity(unit.typeId);
  return total;
}

export function vehiclePaymentVehicle(vehicle: VehicleState): PaymentVehicle | null {
  const unitTypes: VehicleType[] = [];
  for (const unit of vehicle.units) {
    const type = liveVehicleType(unit.typeId);
    if (type) unitTypes.push(type);
  }
  if (unitTypes.length === 0) return null;
  return { transport: vehicle.transport, unitTypes };
}

export function shipDraft(typeId: string): number {
  const type = liveVehicleType(typeId);
  if (!type || type.transport !== 'boat') return 0;
  return type.draft;
}

export function planeRange(typeId: string): number {
  const type = liveVehicleType(typeId);
  if (!type || type.transport !== 'plane') return 0;
  return type.range;
}

function liveStateFromWorld(world: { readonly data?: unknown }): GameState | null {
  const data = world.data as Partial<LiveMovementData> | null | undefined;
  if (!data || typeof data !== 'object' || !data.state) return null;
  return data.state;
}

function liveRailFromWorld(world: { readonly data?: unknown }): LiveRailRuntime | null {
  const data = world.data as Partial<LiveMovementData> | null | undefined;
  if (!data || typeof data !== 'object') return null;
  const rail = data.rail as Partial<LiveRailRuntime> | null | undefined;
  if (!rail || typeof rail !== 'object') return null;
  if (!rail.railBlocks || !rail.railPaths || !rail.railHeld || !rail.railTrains) return null;
  if (typeof rail.railBlocks.requestEntry !== 'function') return null;
  return rail as LiveRailRuntime;
}

function railVersionOf(state: GameState): number {
  const raw = state.rail;
  if (!raw || typeof raw !== 'object') return 0;
  const version = raw.graphVersion;
  return typeof version === 'number' && Number.isInteger(version) && version >= 0 ? version : 0;
}

// Keep a tile -> block id grid and the path cache in step with the rail graph version. A new
// rail version makes old cache keys unreachable and drops them.
function ensureRailGrid(rail: LiveRailRuntime, state: GameState, graph?: RailGraph): void {
  const size = state.mapSize;
  const expected = size * size;
  let version = graph ? graph.graphVersion : railVersionOf(state);
  if (rail.railGridVersion === version && rail.railGrid && rail.railGrid.length === expected) return;
  let resolved = graph;
  if (!resolved) {
    try {
      resolved = getRailGraph(state);
    } catch {
      rail.railGrid = null;
      rail.railGridVersion = null;
      return;
    }
  }
  version = resolved.graphVersion;
  const grid = new Int32Array(expected);
  for (const tile of resolved.tiles) {
    if (tile.x < 0 || tile.y < 0 || tile.x >= size || tile.y >= size) continue;
    grid[tile.y * size + tile.x] = tile.blockId;
  }
  rail.railGrid = grid;
  rail.railGridVersion = version;
  rail.railPaths.syncVersion(version);
}

function railBlockAt(rail: LiveRailRuntime, state: GameState, tile: TileCoord | null | undefined): number {
  if (!tile) return 0;
  const size = state.mapSize;
  if (!Number.isInteger(tile.x) || !Number.isInteger(tile.y)) return 0;
  if (tile.x < 0 || tile.y < 0 || tile.x >= size || tile.y >= size) return 0;
  ensureRailGrid(rail, state);
  const grid = rail.railGrid;
  if (!grid || grid.length !== size * size) return 0;
  return grid[tile.y * size + tile.x] ?? 0;
}

function holdBlock(rail: LiveRailRuntime, trainId: number, blockId: number): void {
  let held = rail.railHeld.get(trainId);
  if (!held) {
    held = new Set<number>();
    rail.railHeld.set(trainId, held);
  }
  held.add(blockId);
  rail.railTrains.add(trainId);
}

function releaseOtherBlocks(rail: LiveRailRuntime, trainId: number, keepBlock: number): void {
  const held = rail.railHeld.get(trainId);
  if (!held) return;
  for (const blockId of [...held]) {
    if (blockId === keepBlock) continue;
    rail.railBlocks.releaseBlock(trainId, blockId);
    held.delete(blockId);
  }
}

function releaseTrainBlocks(rail: LiveRailRuntime, trainId: number): void {
  rail.railBlocks.releaseAll(trainId);
  rail.railHeld.delete(trainId);
  rail.railTrains.delete(trainId);
}

function blockWaitAlert(rail: LiveRailRuntime, trainId: number, blockId: number): string {
  const holder = rail.railBlocks.holder(blockId);
  if (holder !== null && holder !== trainId) {
    return `Waiting for rail block ${blockId} held by train ${holder}.`;
  }
  return `Waiting for rail block ${blockId} to clear.`;
}

function waitAtBlock(
  rail: LiveRailRuntime,
  trainId: number,
  pathIndex: number,
  from: TileCoord,
  to: TileCoord,
  blockId: number,
): DriveResult {
  return {
    progress: 0.999999,
    pathIndex,
    tile: copyTile(from),
    lastDir: { dx: to.x - from.x, dy: to.y - from.y },
    arrived: false,
    alert: blockWaitAlert(rail, trainId, blockId),
  };
}

function copyTile(tile: TileCoord): TileCoord {
  return { x: tile.x, y: tile.y };
}

function sameTile(a: TileCoord | null | undefined, b: TileCoord | null | undefined): boolean {
  return !!a && !!b && a.x === b.x && a.y === b.y;
}

// Walk a path at a fixed speed. Shared by train, boat and plane handlers.
function drivePath(request: DriveRequest, speed: number): DriveResult {
  const { vehicle, ticksPerSecond } = request;
  const path = vehicle.path;
  const n = path.length;
  const index = vehicle.pathIndex;
  if (n < 2 || index < 0 || index >= n - 1) {
    const last = n > 0 ? path[n - 1] : vehicle.tile;
    const before = n > 1 ? path[n - 2] : last;
    return {
      progress: 0,
      pathIndex: Math.max(0, n - 1),
      tile: copyTile(last),
      lastDir: { dx: last.x - before.x, dy: last.y - before.y },
      arrived: true,
    };
  }
  const safeSpeed = speed > 0 ? speed : 1;
  const step = safeSpeed / (ticksPerSecond > 0 ? ticksPerSecond : SETTINGS.ticksPerSecond);
  let progress = (vehicle.progress ?? 0) + step;
  let pathIndex = index;
  let guard = 0;
  while (progress >= 1 && guard++ < 1024) {
    progress -= 1;
    if (pathIndex >= n - 2) {
      const from = path[n - 2];
      const to = path[n - 1];
      return {
        progress: 0,
        pathIndex: n - 1,
        tile: copyTile(to),
        lastDir: { dx: to.x - from.x, dy: to.y - from.y },
        arrived: true,
      };
    }
    pathIndex += 1;
  }
  if (progress >= 1) progress = 0.999999;
  const from = path[pathIndex];
  const to = path[pathIndex + 1];
  return {
    progress,
    pathIndex,
    tile: copyTile(from),
    lastDir: { dx: to.x - from.x, dy: to.y - from.y },
    arrived: false,
  };
}

// Direct tile line from -> to. Stops at the first and last tile; one tile per step on the
// longer axis so travel time grows with distance.
function directPath(from: TileCoord, to: TileCoord): TileCoord[] {
  if (sameTile(from, to)) return [copyTile(from)];
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const steps = Math.max(Math.abs(dx), Math.abs(dy));
  const path: TileCoord[] = [];
  let lastKey = '';
  for (let i = 0; i <= steps; i++) {
    const x = Math.round(from.x + (dx * i) / steps);
    const y = Math.round(from.y + (dy * i) / steps);
    const key = `${x},${y}`;
    if (key === lastKey) continue;
    path.push({ x, y });
    lastKey = key;
  }
  const first = path[0];
  const last = path[path.length - 1];
  if (!sameTile(first, from)) path.unshift(copyTile(from));
  if (!sameTile(last, to)) path.push(copyTile(to));
  return path;
}

function trainHillPower(vehicle: VehicleState): number {
  const locoId = vehicle.units[0]?.typeId ?? vehicle.typeId;
  const loco = RAIL_LOCO_TYPES.find((type) => type.id === locoId);
  return loco ? loco.hill : 1;
}

// Train drive over the rail path with automatic block occupancy. The train must hold the
// block of its current tile and the block it enters next; a held block stops it on the
// current tile with a waiting alert. Blocks are released when the train moves into another
// block and when it arrives, so the next queued train can proceed.
function driveTrain(request: DriveRequest, rail: LiveRailRuntime, state: GameState): DriveResult {
  const { vehicle, ticksPerSecond } = request;
  const path = vehicle.path;
  const n = path.length;
  let pathIndex = vehicle.pathIndex;
  if (n < 2 || pathIndex < 0 || pathIndex >= n - 1) {
    releaseTrainBlocks(rail, vehicle.id);
    const last = n > 0 ? path[n - 1] : vehicle.tile;
    const before = n > 1 ? path[n - 2] : last;
    return {
      progress: 0,
      pathIndex: Math.max(0, n - 1),
      tile: copyTile(last),
      lastDir: { dx: last.x - before.x, dy: last.y - before.y },
      arrived: true,
    };
  }
  const speed = fleetVehicleSpeed(vehicle);
  const safeSpeed = speed > 0 ? speed : 1;
  const step = safeSpeed / (ticksPerSecond > 0 ? ticksPerSecond : SETTINGS.ticksPerSecond);
  let progress = (vehicle.progress ?? 0) + step;
  rail.railTrains.add(vehicle.id);

  // Hold the block the train is parked on before it can move or wait at the next block.
  const startTile = path[pathIndex];
  if (startTile) {
    const startBlock = railBlockAt(rail, state, startTile);
    if (startBlock > 0) {
      const held = rail.railHeld.get(vehicle.id);
      if (!held || !held.has(startBlock)) {
        if (rail.railBlocks.requestEntry(vehicle.id, startBlock) === 'wait') {
          const nextTile = path[pathIndex + 1] ?? startTile;
          return waitAtBlock(rail, vehicle.id, pathIndex, startTile, nextTile, startBlock);
        }
        holdBlock(rail, vehicle.id, startBlock);
      }
      releaseOtherBlocks(rail, vehicle.id, startBlock);
    }
  }

  let guard = 0;
  while (progress >= 1 && guard++ < 1024) {
    const from = path[pathIndex];
    if (!from) break;
    if (pathIndex >= n - 2) {
      const to = path[n - 1];
      if (!to) break;
      const toBlock = railBlockAt(rail, state, to);
      if (toBlock > 0) {
        const held = rail.railHeld.get(vehicle.id);
        if (!held || !held.has(toBlock)) {
          if (rail.railBlocks.requestEntry(vehicle.id, toBlock) === 'wait') {
            return waitAtBlock(rail, vehicle.id, pathIndex, from, to, toBlock);
          }
          holdBlock(rail, vehicle.id, toBlock);
        }
      }
      releaseTrainBlocks(rail, vehicle.id);
      return {
        progress: 0,
        pathIndex: n - 1,
        tile: copyTile(to),
        lastDir: { dx: to.x - from.x, dy: to.y - from.y },
        arrived: true,
      };
    }
    const to = path[pathIndex + 1];
    if (!to) break;
    const toBlock = railBlockAt(rail, state, to);
    if (toBlock > 0) {
      const held = rail.railHeld.get(vehicle.id);
      if (!held || !held.has(toBlock)) {
        if (rail.railBlocks.requestEntry(vehicle.id, toBlock) === 'wait') {
          return waitAtBlock(rail, vehicle.id, pathIndex, from, to, toBlock);
        }
        holdBlock(rail, vehicle.id, toBlock);
      }
      releaseOtherBlocks(rail, vehicle.id, toBlock);
    }
    progress -= 1;
    pathIndex += 1;
  }
  if (progress >= 1) progress = 0.999999;
  const from = path[pathIndex];
  const to = path[pathIndex + 1];
  if (!from || !to) {
    releaseTrainBlocks(rail, vehicle.id);
    const last = path[path.length - 1] ?? vehicle.tile;
    return {
      progress: 0,
      pathIndex: Math.max(0, n - 1),
      tile: copyTile(last),
      lastDir: { dx: 0, dy: 0 },
      arrived: true,
    };
  }
  return {
    progress,
    pathIndex,
    tile: copyTile(from),
    lastDir: { dx: to.x - from.x, dy: to.y - from.y },
    arrived: false,
    alert: null,
  };
}

// Train movement over the rail graph in GameState.rail. Needs world.data.state. With a rail
// runtime in world.data.rail it uses automatic block occupancy and the rail path cache.
export function createTrainMovementHandler(): MovementHandler {
  return {
    transport: 'train',

    planLeg(request: PlanLegRequest): PlanLegResult {
      const state = liveStateFromWorld(request.world);
      if (!state) return { ok: false, alert: 'Rail network is not available.' };
      let graph: RailGraph;
      try {
        graph = getRailGraph(state);
      } catch {
        return { ok: false, alert: 'Rail network is not available.' };
      }
      const rail = liveRailFromWorld(request.world);
      const vehicle = request.vehicle;
      if (rail) {
        releaseTrainBlocks(rail, vehicle.id);
        ensureRailGrid(rail, state, graph);
      }
      const target = request.stop.entryTile;
      const hillPower = trainHillPower(vehicle);
      if (!graph.hasRail(vehicle.tile.x, vehicle.tile.y)) {
        return {
          ok: false,
          alert: `No rail route to stop ${request.stop.id} at (${target.x},${target.y}). Waiting for a rail connection.`,
        };
      }
      let path = findTrainPath(graph, vehicle.tile, target, {
        hillPower,
        occupancy: rail ? rail.railBlocks : null,
        trainId: rail ? vehicle.id : null,
        cache: rail ? rail.railPaths : null,
      });
      if (!path && rail) {
        // The search skips blocks held by another train. Plan the free path so the train
        // can drive up to the block boundary and wait there with an alert.
        path = findTrainPath(graph, vehicle.tile, target, { hillPower, cache: rail.railPaths });
      }
      if (!path) {
        return {
          ok: false,
          alert: `No rail route to stop ${request.stop.id} at (${target.x},${target.y}). Waiting for a rail connection.`,
        };
      }
      return { ok: true, path: path.path.map(copyTile) };
    },

    drive(request: DriveRequest): DriveResult {
      const state = liveStateFromWorld(request.world);
      const rail = liveRailFromWorld(request.world);
      if (state && rail) return driveTrain(request, rail, state);
      return drivePath(request, fleetVehicleSpeed(request.vehicle));
    },

    isPathUsable(request: PathUsableRequest): boolean {
      const state = liveStateFromWorld(request.world);
      if (!state) return false;
      const path = request.vehicle.path;
      if (!Array.isArray(path) || path.length < 2) return false;
      if (!sameTile(path[path.length - 1], request.stop.entryTile)) return false;
      let graph: ReturnType<typeof getRailGraph>;
      try {
        graph = getRailGraph(state);
      } catch {
        return false;
      }
      for (let i = Math.max(0, request.vehicle.pathIndex); i < path.length; i++) {
        const tile = path[i];
        if (!tile || !graph.hasRail(tile.x, tile.y)) return false;
      }
      return true;
    },
  };
}

// Water depth map for one state: 0 shore, 1 coastal, 2 deep, -1 land. Built in one pass so a
// plan or path check never re-validates the height map per tile.
function liveWaterDepths(state: GameState): Int8Array {
  const size = state.mapSize;
  const heights = state.heights;
  const depths = new Int8Array(size * size);
  const landAt = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < size && y < size && heights[y * size + x] > 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const index = y * size + x;
      if (heights[index] > 0) {
        depths[index] = WATER_DEPTH_RULES.landDepth;
        continue;
      }
      let depth = WATER_DEPTH_RULES.deepDepth;
      let near = false;
      for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
        if (landAt(x + dx, y + dy)) {
          near = true;
          break;
        }
      }
      if (near) depth = WATER_DEPTH_RULES.shoreDepth;
      else {
        const range = WATER_DEPTH_RULES.coastalRange;
        for (let dy = -range; dy <= range && depth === WATER_DEPTH_RULES.deepDepth; dy++) {
          for (let dx = -range; dx <= range; dx++) {
            if (dx === 0 && dy === 0) continue;
            if (landAt(x + dx, y + dy)) {
              depth = WATER_DEPTH_RULES.coastalDepth;
              break;
            }
          }
        }
      }
      depths[index] = depth;
    }
  }
  return depths;
}

function shipCanUse(depth: number, draft: number): boolean {
  return depth >= 0 && depth <= WATER_DEPTH_RULES.maxDepth && draft >= 0 && draft <= WATER_DEPTH_RULES.maxDepth && depth >= draft;
}

// Shortest water route from -> to for a ship draft over the live depth map. Returns null when
// either end is too shallow or the water tiles are not connected.
function findLiveWaterPath(state: GameState, from: TileCoord, to: TileCoord, draft: number): TileCoord[] | null {
  const size = state.mapSize;
  const inBounds = (t: TileCoord): boolean => t.x >= 0 && t.y >= 0 && t.x < size && t.y < size;
  if (!inBounds(from) || !inBounds(to)) return null;
  const depths = liveWaterDepths(state);
  const start = from.y * size + from.x;
  const goal = to.y * size + to.x;
  if (!shipCanUse(depths[start], draft) || !shipCanUse(depths[goal], draft)) return null;
  if (start === goal) return [copyTile(from)];
  const parent = new Int32Array(size * size).fill(-1);
  const queue = new Int32Array(size * size);
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  parent[start] = start;
  const steps: readonly (readonly [number, number])[] = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  let found = false;
  while (head < tail) {
    const current = queue[head++];
    if (current === goal) {
      found = true;
      break;
    }
    const cx = current % size;
    const cy = Math.floor(current / size);
    for (const [dx, dy] of steps) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const next = ny * size + nx;
      if (parent[next] !== -1) continue;
      if (!shipCanUse(depths[next], draft)) continue;
      parent[next] = current;
      queue[tail++] = next;
    }
  }
  if (!found) return null;
  const path: TileCoord[] = [];
  let cursor = goal;
  while (true) {
    path.push({ x: cursor % size, y: Math.floor(cursor / size) });
    if (cursor === start) break;
    cursor = parent[cursor];
  }
  path.reverse();
  return path;
}

// Boat movement over the water depth graph. Needs world.data.state for heights and map size.
export function createBoatMovementHandler(): MovementHandler {
  return {
    transport: 'boat',

    planLeg(request: PlanLegRequest): PlanLegResult {
      const state = liveStateFromWorld(request.world);
      if (!state) return { ok: false, alert: 'Water network is not available.' };
      const draft = shipDraft(request.vehicle.typeId);
      const target = request.stop.entryTile;
      const path = findLiveWaterPath(state, request.vehicle.tile, target, draft);
      if (!path) {
        return {
          ok: false,
          alert: `No water route to stop ${request.stop.id} at (${target.x},${target.y}). Waiting for a water connection.`,
        };
      }
      return { ok: true, path: path.map(copyTile) };
    },

    drive(request: DriveRequest): DriveResult {
      return drivePath(request, fleetVehicleSpeed(request.vehicle));
    },

    isPathUsable(request: PathUsableRequest): boolean {
      const state = liveStateFromWorld(request.world);
      if (!state) return false;
      const path = request.vehicle.path;
      if (!Array.isArray(path) || path.length < 2) return false;
      if (!sameTile(path[path.length - 1], request.stop.entryTile)) return false;
      let depths: Int8Array;
      try {
        depths = liveWaterDepths(state);
      } catch {
        return false;
      }
      const draft = shipDraft(request.vehicle.typeId);
      for (let i = Math.max(0, request.vehicle.pathIndex); i < path.length; i++) {
        const tile = path[i];
        if (!tile) return false;
        if (tile.x < 0 || tile.y < 0 || tile.x >= state.mapSize || tile.y >= state.mapSize) return false;
        if (!shipCanUse(depths[tile.y * state.mapSize + tile.x], draft)) return false;
      }
      return true;
    },
  };
}

// Plane movement on a direct line from the vehicle tile to the stop entry tile. Needs no
// network; checks the aircraft range when the type is known.
export function createPlaneMovementHandler(): MovementHandler {
  return {
    transport: 'plane',

    planLeg(request: PlanLegRequest): PlanLegResult {
      const from = request.vehicle.tile;
      const target = request.stop.entryTile;
      const distance = flightDistance(from, target);
      const range = planeRange(request.vehicle.typeId);
      if (range > 0 && distance > range) {
        return {
          ok: false,
          alert: `Stop ${request.stop.id} at (${target.x},${target.y}) is out of range for this aircraft.`,
        };
      }
      return { ok: true, path: directPath(from, target) };
    },

    drive(request: DriveRequest): DriveResult {
      return drivePath(request, fleetVehicleSpeed(request.vehicle));
    },

    isPathUsable(request: PathUsableRequest): boolean {
      const path = request.vehicle.path;
      if (!Array.isArray(path) || path.length < 2) return false;
      return sameTile(path[path.length - 1], request.stop.entryTile);
    },
  };
}
