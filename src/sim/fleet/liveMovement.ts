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
import { getRailGraph, type RailDirection, type RailGraph } from '../rail/graph';
import { findTrainPath, RailBlockController, RailPathCache, type RailOneWayRule } from '../rail/path';
import { RailReservationQueue } from '../rail/reservations';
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
  // RD-034 live tile reservations and optional one-way edge rules. Runtime only; created
  // lazily so older runtimes and saves keep working.
  railReservations?: RailReservationQueue;
  railReservationVersion?: number | null;
  railOneWayEdges?: readonly RailOneWayRule[] | null;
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

// Keep the tile reservation queue and the path cache in step with the rail graph version. A
// new rail version clears old reservations and drops stale cache entries.
function ensureRailReservations(
  rail: LiveRailRuntime,
  state: GameState,
  version?: number,
): RailReservationQueue {
  const current = version ?? railVersionOf(state);
  let queue = rail.railReservations;
  if (!queue) {
    queue = new RailReservationQueue();
    rail.railReservations = queue;
  }
  if (rail.railReservationVersion !== current) {
    queue.clear();
    rail.railReservationVersion = current;
    rail.railGrid = null;
    rail.railGridVersion = null;
    rail.railPaths.syncVersion(current);
  }
  return queue;
}

function activeDrivingTrains(state: GameState): Set<number> {
  const active = new Set<number>();
  const vehicles = Array.isArray(state.vehicles) ? state.vehicles : [];
  for (const vehicle of vehicles) {
    if (vehicle.transport !== 'train') continue;
    if (
      vehicle.status === 'driving' &&
      Array.isArray(vehicle.path) &&
      vehicle.path.length >= 2 &&
      vehicle.pathIndex >= 0 &&
      vehicle.pathIndex < vehicle.path.length - 1
    ) {
      active.add(vehicle.id);
    }
  }
  return active;
}

// Drop reservations and queue spots of trains that are not driving a live leg (sold, paused,
// dwelling or removed). The current train is always kept. Runtime only.
function pruneStaleReservations(
  rail: LiveRailRuntime,
  state: GameState,
  keepTrainId: number,
): void {
  const queue = rail.railReservations;
  if (!queue) return;
  const active = activeDrivingTrains(state);
  active.add(keepTrainId);
  for (const reservation of queue.table.reservations()) {
    if (!active.has(reservation.trainId)) queue.release(reservation.trainId);
  }
  for (const waitingId of queue.waiting()) {
    if (!active.has(waitingId)) queue.cancelWaiting(waitingId);
  }
}

function releaseTrainRail(rail: LiveRailRuntime, trainId: number): void {
  rail.railReservations?.release(trainId);
  rail.railBlocks.abandon(trainId);
  rail.railHeld.delete(trainId);
  rail.railTrains.delete(trainId);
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

// True when the rest of this train's path shares a tile with the holder's live reservation.
// A missing/empty holder reservation is treated as overlapping so plain block occupancy stays
// conservative when a train has no reservation state.
function pathSharesReservation(
  queue: RailReservationQueue,
  holder: number,
  path: readonly TileCoord[],
  pathIndex: number,
): boolean {
  const holderTiles = queue.table.tilesOf(holder);
  if (holderTiles.length === 0) return true;
  const keys = new Set(holderTiles.map((tile) => `${tile.x},${tile.y}`));
  for (let i = Math.max(0, pathIndex); i < path.length; i++) {
    const tile = path[i];
    if (tile && keys.has(`${tile.x},${tile.y}`)) return true;
  }
  return false;
}

// Request a block for the train. A block held by another train whose reservation is tile-
// disjoint from our remaining path does not block us: that train can hold the same automatic
// block on another branch of a Y junction. Otherwise the block controller queues us in FIFO
// order and we wait at the block boundary with a clear alert.
function enterRailBlock(
  rail: LiveRailRuntime,
  queue: RailReservationQueue,
  trainId: number,
  blockId: number,
  path: readonly TileCoord[],
  pathIndex: number,
  allowClaim = true,
): 'enter' | 'wait' {
  const holder = rail.railBlocks.holder(blockId);
  if (holder !== null && holder !== trainId) {
    if (!pathSharesReservation(queue, holder, path, pathIndex)) return 'enter';
    rail.railBlocks.requestEntry(trainId, blockId);
    return 'wait';
  }
  // A train waiting for a reservation must not claim a free block it cannot move in:
  // that block would then block the reserving train and deadlock both. It may pass when
  // the block is free or tile-disjoint, and still queues behind an overlapping holder.
  if (holder === null && !allowClaim) return 'enter';
  if (rail.railBlocks.requestEntry(trainId, blockId) === 'wait') return 'wait';
  holdBlock(rail, trainId, blockId);
  return 'enter';
}

function blockWaitAlert(rail: LiveRailRuntime, trainId: number, blockId: number): string {
  const holder = rail.railBlocks.holder(blockId);
  if (holder !== null && holder !== trainId) {
    return `Waiting for rail block ${blockId} held by train ${holder}.`;
  }
  return `Waiting for rail block ${blockId} to clear.`;
}

const ONE_WAY_DELTAS: Readonly<Record<RailDirection, { readonly dx: number; readonly dy: number }>> = {
  north: { dx: 0, dy: -1 },
  east: { dx: 1, dy: 0 },
  south: { dx: 0, dy: 1 },
  west: { dx: -1, dy: 0 },
};

// One-way signals on the live rail graph become explicit one-way edge rules for path
// planning: travel through a one-way signal tile is allowed only in its facing direction.
function oneWayEdgesFromGraph(graph: RailGraph): RailOneWayRule[] {
  const rules: RailOneWayRule[] = [];
  for (const signal of graph.signals ?? []) {
    if (!signal.oneWay) continue;
    const step = ONE_WAY_DELTAS[signal.dir];
    if (!step) continue;
    const here = { x: signal.x, y: signal.y };
    const before = { x: signal.x - step.dx, y: signal.y - step.dy };
    const after = { x: signal.x + step.dx, y: signal.y + step.dy };
    if (graph.hasRail(before.x, before.y)) rules.push({ from: before, to: here });
    if (graph.hasRail(after.x, after.y)) rules.push({ from: here, to: after });
  }
  return rules;
}

function runtimeOneWayEdges(rail: LiveRailRuntime | null, graph: RailGraph | null): readonly RailOneWayRule[] {
  if (rail && rail.railOneWayEdges !== undefined) return rail.railOneWayEdges ?? [];
  return graph ? oneWayEdgesFromGraph(graph) : [];
}

function edgeKey(from: TileCoord, to: TileCoord): string {
  return `${from.x},${from.y}>${to.x},${to.y}`;
}

// Same semantics as findTrainPath: a rule from -> to blocks the reverse edge unless the
// reverse edge also has a rule.
function buildOneWayBlocker(
  rules: readonly RailOneWayRule[] | null | undefined,
): (from: TileCoord, to: TileCoord) => boolean {
  if (!rules || rules.length === 0) return () => false;
  const allowed = new Set<string>();
  const blocked = new Set<string>();
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object' || !rule.from || !rule.to) continue;
    const from = rule.from;
    const to = rule.to;
    if (
      !Number.isInteger(from.x) ||
      !Number.isInteger(from.y) ||
      !Number.isInteger(to.x) ||
      !Number.isInteger(to.y) ||
      (from.x === to.x && from.y === to.y)
    ) {
      continue;
    }
    allowed.add(edgeKey(from, to));
    blocked.add(edgeKey(to, from));
  }
  for (const key of allowed) blocked.delete(key);
  return (from: TileCoord, to: TileCoord): boolean => blocked.has(edgeKey(from, to));
}

function earlierWaiterAtTile(
  queue: RailReservationQueue,
  trainId: number,
  tile: TileCoord,
): number | null {
  for (const waitingId of queue.waiting()) {
    if (waitingId === trainId) break;
    const pending = queue.pendingOf(waitingId);
    if (pending && pending.some((entry) => entry.x === tile.x && entry.y === tile.y)) {
      return waitingId;
    }
  }
  return null;
}

function nextRailBlockReason(
  queue: RailReservationQueue,
  trainId: number,
  from: TileCoord,
  to: TileCoord,
  oneWayBlocked: (from: TileCoord, to: TileCoord) => boolean,
  occupiedBy: (tile: TileCoord) => number | null,
): string | null {
  if (oneWayBlocked(from, to)) {
    return `One-way rail edge blocks travel from (${from.x},${from.y}) to (${to.x},${to.y}).`;
  }
  const occupant = occupiedBy(to);
  if (occupant !== null && occupant !== trainId) {
    return `Waiting for rail block at (${to.x},${to.y}): train ${occupant} is on the track.`;
  }
  const holder = queue.table.holderAt(to.x, to.y);
  if (holder !== null && holder !== trainId) {
    return `Waiting for rail block at (${to.x},${to.y}) reserved by train ${holder}.`;
  }
  if (queue.positionOf(trainId) >= 0) {
    const ahead = earlierWaiterAtTile(queue, trainId, to);
    if (ahead !== null) {
      return `Waiting for rail block at (${to.x},${to.y}) behind train ${ahead} in the rail reservation queue.`;
    }
  }
  return null;
}

function graphStepAllowed(
  graph: RailGraph,
  from: TileCoord,
  to: TileCoord,
): boolean {
  const size = graph.mapSize;
  if (
    !Number.isInteger(from.x) ||
    !Number.isInteger(from.y) ||
    !Number.isInteger(to.x) ||
    !Number.isInteger(to.y) ||
    from.x < 0 ||
    from.y < 0 ||
    to.x < 0 ||
    to.y < 0 ||
    from.x >= size ||
    from.y >= size ||
    to.x >= size ||
    to.y >= size
  ) {
    return false;
  }
  const edge = graph.edgeBetween(from.y * size + from.x, to.y * size + to.x);
  return edge !== null && edge.ok;
}

function occupiedByOtherTrain(state: GameState, trainId: number, tile: TileCoord): number | null {
  const vehicles = Array.isArray(state.vehicles) ? state.vehicles : [];
  for (const vehicle of vehicles) {
    // A dwelling train at a station shares the entry tile through the bay queue; only an
    // active driving train blocks the tile for others.
    if (vehicle.id === trainId || vehicle.transport !== 'train' || vehicle.status !== 'driving') {
      continue;
    }
    if (vehicle.tile && vehicle.tile.x === tile.x && vehicle.tile.y === tile.y) return vehicle.id;
  }
  return null;
}

function waitAtRailBlock(
  pathIndex: number,
  from: TileCoord,
  to: TileCoord,
  alert: string,
): DriveResult {
  return {
    progress: 0.999999,
    pathIndex,
    tile: copyTile(from),
    lastDir: { dx: to.x - from.x, dy: to.y - from.y },
    arrived: false,
    alert,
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

// Train drive over the rail path with tile reservations (RD-030/RD-034). The train holds
// its reserved tiles, releases each tile it leaves, and stops on its current tile with a
// wait alert when the next tile is reserved by another train or held by an earlier waiter.
// All reservations are released on arrival, replan or when the train stops driving.
function driveTrain(request: DriveRequest, rail: LiveRailRuntime, state: GameState): DriveResult {
  const { vehicle, ticksPerSecond } = request;
  const path = vehicle.path;
  const n = path.length;
  let pathIndex = vehicle.pathIndex;
  const queue = ensureRailReservations(rail, state);
  pruneStaleReservations(rail, state, vehicle.id);
  let graph: RailGraph | null = null;
  try {
    graph = getRailGraph(state);
  } catch {
    graph = null;
  }
  const blockAt = (tile: TileCoord | null | undefined): number => {
    if (!graph || !tile || !Number.isInteger(tile.x) || !Number.isInteger(tile.y)) return 0;
    return graph.blockAt(tile.x, tile.y);
  };
  const oneWayBlocked = buildOneWayBlocker(runtimeOneWayEdges(rail, graph));
  const occupiedBy = (tile: TileCoord): number | null => occupiedByOtherTrain(state, vehicle.id, tile);
  if (n < 2 || pathIndex < 0 || pathIndex >= n - 1) {
    releaseTrainRail(rail, vehicle.id);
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

  // A loaded leg may arrive without a planLeg call: reserve its remaining tiles now. A
  // waiting train refreshes its pending path from its current position and keeps its place.
  if (queue.table.reservationOf(vehicle.id) === null && queue.positionOf(vehicle.id) < 0) {
    queue.request(vehicle.id, path.slice(pathIndex));
  }
  if (queue.positionOf(vehicle.id) >= 0) {
    queue.request(vehicle.id, path.slice(pathIndex));
  }

  // Keep automatic block occupancy in step with reservations. A disjoint branch in the same
  // block passes; an overlapping path waits at the block boundary.
  const startTile = path[pathIndex];
  if (startTile) {
    const startBlock = blockAt(startTile);
    if (startBlock > 0) {
      const startWaiting = queue.positionOf(vehicle.id) >= 0;
      const entered = enterRailBlock(
        rail,
        queue,
        vehicle.id,
        startBlock,
        path,
        pathIndex,
        !startWaiting,
      );
      if (entered === 'wait') {
        const nextTile = path[pathIndex + 1] ?? startTile;
        return waitAtRailBlock(
          pathIndex,
          startTile,
          nextTile,
          blockWaitAlert(rail, vehicle.id, startBlock),
        );
      }
      releaseOtherBlocks(rail, vehicle.id, startBlock);
    }
  }

  const speed = fleetVehicleSpeed(vehicle);
  const safeSpeed = speed > 0 ? speed : 1;
  const step = safeSpeed / (ticksPerSecond > 0 ? ticksPerSecond : SETTINGS.ticksPerSecond);
  let progress = (vehicle.progress ?? 0) + step;
  rail.railTrains.add(vehicle.id);

  let guard = 0;
  while (progress >= 1 && guard++ < 1024) {
    const from = path[pathIndex];
    if (!from) break;
    if (pathIndex >= n - 2) {
      const to = path[n - 1];
      if (!to) break;
      if (graph && !graphStepAllowed(graph, from, to)) {
        releaseTrainRail(rail, vehicle.id);
        throw new Error(
          `Rail edge from (${from.x},${from.y}) to (${to.x},${to.y}) is closed; replanning.`,
        );
      }
      const waiting = queue.positionOf(vehicle.id) >= 0;
      const toBlock = blockAt(to);
      if (toBlock > 0) {
        const held = rail.railHeld.get(vehicle.id);
        if (!held || !held.has(toBlock)) {
          const entered = enterRailBlock(
            rail,
            queue,
            vehicle.id,
            toBlock,
            path,
            pathIndex,
            !waiting,
          );
          if (entered === 'wait') {
            return waitAtRailBlock(
              pathIndex,
              from,
              to,
              blockWaitAlert(rail, vehicle.id, toBlock),
            );
          }
        }
        releaseOtherBlocks(rail, vehicle.id, toBlock);
      }
      const blocked = nextRailBlockReason(
        queue,
        vehicle.id,
        from,
        to,
        oneWayBlocked,
        occupiedBy,
      );
      if (blocked !== null) {
        return waitAtRailBlock(pathIndex, from, to, blocked);
      }
      releaseTrainRail(rail, vehicle.id);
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
    if (graph && !graphStepAllowed(graph, from, to)) {
      releaseTrainRail(rail, vehicle.id);
      throw new Error(
        `Rail edge from (${from.x},${from.y}) to (${to.x},${to.y}) is closed; replanning.`,
      );
    }
    const waiting = queue.positionOf(vehicle.id) >= 0;
    const toBlock = blockAt(to);
    if (toBlock > 0) {
      const held = rail.railHeld.get(vehicle.id);
      if (!held || !held.has(toBlock)) {
        const entered = enterRailBlock(
          rail,
          queue,
          vehicle.id,
          toBlock,
          path,
          pathIndex,
          !waiting,
        );
        if (entered === 'wait') {
          return waitAtRailBlock(
            pathIndex,
            from,
            to,
            blockWaitAlert(rail, vehicle.id, toBlock),
          );
        }
      }
      releaseOtherBlocks(rail, vehicle.id, toBlock);
    }
    const blocked = nextRailBlockReason(
      queue,
      vehicle.id,
      from,
      to,
      oneWayBlocked,
      occupiedBy,
    );
    if (blocked !== null) {
      return waitAtRailBlock(pathIndex, from, to, blocked);
    }
    progress -= 1;
    pathIndex += 1;
    if (waiting) {
      // Update the queued path so a later promotion never reserves tiles already left.
      queue.request(vehicle.id, path.slice(pathIndex));
    } else {
      queue.releaseTiles(vehicle.id, [from]);
    }
  }
  if (progress >= 1) progress = 0.999999;
  const from = path[pathIndex];
  const to = path[pathIndex + 1];
  if (!from || !to) {
    releaseTrainRail(rail, vehicle.id);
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
// runtime in world.data.rail it passes live tile reservations and one-way edge rules to
// findTrainPath, reserves the chosen path in the FIFO RailReservationQueue and uses the rail
// path cache.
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
      let queue: RailReservationQueue | null = null;
      if (rail) {
        queue = ensureRailReservations(rail, state, graph.graphVersion);
        pruneStaleReservations(rail, state, vehicle.id);
        // Replanning drops the old leg reservation and block claims, then promotes waiters.
        releaseTrainRail(rail, vehicle.id);
      }
      const target = request.stop.entryTile;
      const hillPower = trainHillPower(vehicle);
      if (!graph.hasRail(vehicle.tile.x, vehicle.tile.y)) {
        return {
          ok: false,
          alert: `No rail route to stop ${request.stop.id} at (${target.x},${target.y}). Waiting for a rail connection.`,
        };
      }
      const oneWayEdges = runtimeOneWayEdges(rail, graph);
      const hasOtherReservations =
        queue !== null && queue.table.reservations().some((entry) => entry.trainId !== vehicle.id);
      let path = findTrainPath(graph, vehicle.tile, target, {
        hillPower,
        trainId: vehicle.id,
        reservations: hasOtherReservations && queue ? queue.table : null,
        oneWayEdges,
        cache: rail ? rail.railPaths : null,
      });
      if (!path && hasOtherReservations) {
        // Reserved tiles block the route. Plan the free path so the train can queue in FIFO
        // order, drive up to the reservation boundary and wait there with an alert.
        path = findTrainPath(graph, vehicle.tile, target, {
          hillPower,
          oneWayEdges,
          cache: rail ? rail.railPaths : null,
        });
      }
      if (!path) {
        return {
          ok: false,
          alert: `No rail route to stop ${request.stop.id} at (${target.x},${target.y}). Waiting for a rail connection.`,
        };
      }
      if (queue) {
        if (path.path.length > 1) {
          const requestResult = queue.request(vehicle.id, path);
          if (!requestResult.ok) {
            return {
              ok: false,
              alert: `No rail route to stop ${request.stop.id} at (${target.x},${target.y}). Waiting for a rail connection.`,
            };
          }
        } else {
          queue.release(vehicle.id);
        }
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
      const rail = liveRailFromWorld(request.world);
      const oneWayBlocked = buildOneWayBlocker(runtimeOneWayEdges(rail, graph));
      const start = Math.max(0, request.vehicle.pathIndex);
      for (let i = start; i < path.length; i++) {
        const tile = path[i];
        if (!tile || !graph.hasRail(tile.x, tile.y)) return false;
        if (i > start) {
          const previous = path[i - 1];
          if (!previous) return false;
          if (!graphStepAllowed(graph, previous, tile)) return false;
          if (oneWayBlocked(previous, tile)) return false;
        }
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
