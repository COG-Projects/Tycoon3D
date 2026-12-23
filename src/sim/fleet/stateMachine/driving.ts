// Driving ticks, rail crossing gates and legacy route-less path following.

import { isRailCrossing, releaseCrossing, requestCrossing, type CrossingTraffic } from '../../rail/crossings';
import type { Route, RouteOrder } from '../../routes/types';
import type { GameState, TileCoord } from '../../types';
import type { VehicleState } from '../types';
import {
  clearDwell,
  clearMovement,
  clearPlannedLeg,
  copyDir,
  copyTile,
  errorMessage,
  isTile,
  isValidDriveResult,
  sameTile,
  setWaiting,
  updateAlert,
} from './helpers';
import { arriveAtStop, planLeg } from './legs';
import { orderTargetChanged } from './orders';
import type { DriveResult, MovementHandler, StateMachineOptions, StateMachineWorld, StopInfo, VehicleMachineState } from './types';

// Route-less path following from before FLT-025: move along the existing path and become idle
// on arrival. Returns false when there is no usable leg so the caller stops the vehicle.
const LEGACY_ORDER = Object.freeze({
  id: 0,
  stopId: 0,
  tile: Object.freeze({ x: 0, y: 0 }),
  load: 'noLoad',
  status: 'active',
  ghostTicks: 0,
  waitTicks: 0,
  cargoId: null,
}) as unknown as RouteOrder;
const LEGACY_STOP: StopInfo = Object.freeze({
  id: 0,
  tile: Object.freeze({ x: 0, y: 0 }),
  entryTile: Object.freeze({ x: 0, y: 0 }),
});
const LEGACY_ROUTE = Object.freeze({
  id: 0,
  name: '',
  transport: 'truck',
  orders: Object.freeze([]),
  groupId: null,
}) as unknown as Route;

export function walkLegacyPath(
  vehicle: VehicleState,
  world: StateMachineWorld,
  options: StateMachineOptions,
  ticksPerSecond: number,
): boolean {
  if (!Array.isArray(vehicle.path) || vehicle.path.length < 2) return false;
  if (vehicle.pathIndex < 0 || vehicle.pathIndex >= vehicle.path.length - 1) return false;
  const handler = options.handlers[vehicle.transport];
  if (!handler) return false;
  let result: unknown;
  try {
    result = handler.drive({
      vehicle,
      order: LEGACY_ORDER,
      stop: LEGACY_STOP,
      route: LEGACY_ROUTE,
      world,
      ticksPerSecond,
    });
  } catch {
    return false;
  }
  if (!isValidDriveResult(result) || result.pathIndex >= vehicle.path.length || result.progress >= 1) {
    return false;
  }
  vehicle.progress = result.progress;
  vehicle.pathIndex = result.pathIndex;
  vehicle.tile = copyTile(result.tile);
  vehicle.lastDir = copyDir(result.lastDir);
  if (typeof result.alert === 'string') updateAlert(vehicle, result.alert);
  else if (result.alert === null) updateAlert(vehicle, null);
  if (result.arrived) {
    clearMovement(vehicle);
    clearDwell(vehicle);
    vehicle.status = 'idle';
    vehicle.currentOrder = -1;
    updateAlert(vehicle, null);
  }
  return true;
}

// --- Driving ---

export function driveTick(
  vehicle: VehicleState,
  order: RouteOrder,
  stop: StopInfo | null,
  route: Route,
  world: StateMachineWorld,
  handler: MovementHandler,
  machine: VehicleMachineState,
  options: StateMachineOptions,
  version: number,
  ticksPerSecond: number,
): void {
  // Defensive: a driving vehicle needs a path with at least one edge ahead.
  if (!Array.isArray(vehicle.path) || vehicle.path.length < 2 || vehicle.pathIndex >= vehicle.path.length - 1) {
    if (Array.isArray(vehicle.path) && vehicle.path.length === 1 && isTile(vehicle.path[0])) {
      vehicle.tile = copyTile(vehicle.path[0]);
    }
    clearMovement(vehicle);
    clearDwell(vehicle);
    clearPlannedLeg(machine);
    planLeg(vehicle, order, stop, route, world, handler, machine, options);
    return;
  }

  // Adopt an existing leg (for example from a loaded save) when this machine has no record yet.
  if (machine.plannedOrderId === null) {
    // Adopt an existing leg (for example from a loaded save) only when it still ends at this stop.
    const lastTile = vehicle.path[vehicle.path.length - 1];
    if (stop === null || !sameTile(lastTile, stop.entryTile)) {
      keepPositionOnCurrentTile(vehicle);
      clearDwell(vehicle);
      clearPlannedLeg(machine);
      planLeg(vehicle, order, stop, route, world, handler, machine, options);
      return;
    }
    machine.plannedOrderId = order.id;
    machine.plannedOrderTile = copyTile(order.tile);
    machine.plannedStopId = order.stopId;
    machine.plannedOrderStatus = order.status;
    machine.plannedStopActive = stop !== null && stop.active !== false;
    machine.plannedTarget = stop && isTile(stop.entryTile) ? copyTile(stop.entryTile) : null;
    machine.plannedVersion = version;
  }

  if (stop === null) {
    // The stop vanished while driving: planLeg records the waiting alert from the current tile.
    keepPositionOnCurrentTile(vehicle);
    clearDwell(vehicle);
    clearPlannedLeg(machine);
    planLeg(vehicle, order, null, route, world, handler, machine, options);
    return;
  }

  // The order now points at another stop or a new stop position: replan from where we are.
  if (orderTargetChanged(machine, order, stop)) {
    keepPositionOnCurrentTile(vehicle);
    clearDwell(vehicle);
    clearPlannedLeg(machine);
    planLeg(vehicle, order, stop, route, world, handler, machine, options);
    return;
  }

  // The movement network changed: keep the leg when the handler says it is still usable,
  // otherwise replan from the tile the vehicle is on now.
  if (machine.plannedVersion !== version) {
    let usable = false;
    if (handler.isPathUsable) {
      try {
        usable = handler.isPathUsable({ vehicle, order, stop, route, world }) === true;
      } catch {
        usable = false;
      }
    }
    if (usable) {
      machine.plannedVersion = version;
    } else {
      keepPositionOnCurrentTile(vehicle);
      clearDwell(vehicle);
      clearPlannedLeg(machine);
      planLeg(vehicle, order, stop, route, world, handler, machine, options);
      return;
    }
  }

  let result: unknown;
  try {
    result = handler.drive({ vehicle, order, stop, route, world, ticksPerSecond });
  } catch (error) {
    setWaiting(vehicle, `Movement handler for ${vehicle.transport} failed: ${errorMessage(error)}`);
    clearPlannedLeg(machine);
    machine.plannedVersion = version;
    return;
  }
  if (!isValidDriveResult(result) || result.pathIndex >= vehicle.path.length || result.progress >= 1) {
    setWaiting(vehicle, `Movement handler for ${vehicle.transport} returned an invalid drive step.`);
    clearPlannedLeg(machine);
    machine.plannedVersion = version;
    return;
  }

  // RD-031: rail crossings are one-block locks. A road or rail vehicle may only move onto a
  // crossing tile while it holds the crossing; the other kind waits on the tile before it.
  const accepted = applyRailCrossingGate(world, vehicle, result);
  vehicle.progress = accepted.progress;
  vehicle.pathIndex = accepted.pathIndex;
  vehicle.tile = copyTile(accepted.tile);
  vehicle.lastDir = copyDir(accepted.lastDir);
  if (typeof accepted.alert === 'string') updateAlert(vehicle, accepted.alert);
  else if (accepted.alert === null) updateAlert(vehicle, null);

  if (accepted.arrived) {
    arriveAtStop(vehicle, order, stop, route, world, options, machine, version);
  }
}

// Traffic kind of a vehicle for RD-017 crossings: trucks use the road side, trains the rail
// side. Boats and planes never use a crossing tile.
export function crossingTrafficFor(vehicle: VehicleState): CrossingTraffic | null {
  if (vehicle.transport === 'truck') return 'road';
  if (vehicle.transport === 'train') return 'rail';
  return null;
}

export function liveStateFromWorld(world: StateMachineWorld): GameState | null {
  const data = world.data as { state?: GameState } | null | undefined;
  if (!data || typeof data !== 'object') return null;
  const state = data.state;
  if (!state || typeof state !== 'object') return null;
  if (!Number.isInteger(state.mapSize) || state.mapSize < 1) return null;
  return state;
}

// Apply the RD-017 crossing lock to one drive step (RD-031). Without a live game state in
// world.data the drive result passes through unchanged. The vehicle keeps the lock of the
// crossing it stands on; it requests the lock before moving onto each crossing tile ahead.
// The first crossing held by other traffic stops it on the tile before the crossing with an
// alert and places it in the crossing queue. Locks are released when the vehicle moves off
// the crossing or arrives at its stop.
export function applyRailCrossingGate(
  world: StateMachineWorld,
  vehicle: VehicleState,
  result: DriveResult,
): DriveResult {
  const state = liveStateFromWorld(world);
  if (!state) return result;
  const kind = crossingTrafficFor(vehicle);
  if (!kind) return result;
  const path = vehicle.path;
  if (!Array.isArray(path) || path.length < 2) return result;
  const vehicleKey = String(vehicle.id);
  const tick = Number.isFinite(vehicle.ticksActive) ? vehicle.ticksActive : 0;
  const startIndex = Math.max(0, Math.min(vehicle.pathIndex, path.length - 1));
  const endIndex = Math.max(startIndex, Math.min(result.pathIndex, path.length - 1));
  const crossingAt = (tile: TileCoord | undefined): boolean =>
    !!tile && isTile(tile) && isRailCrossing(state, tile.x, tile.y);

  // A vehicle that is already on a crossing must own its lock before it moves further.
  let blockedIndex: number | null = null;
  const startTile = path[startIndex];
  if (crossingAt(startTile)) {
    const own = requestCrossing(state, startTile.x, startTile.y, kind, vehicleKey, tick);
    if (!own.granted) blockedIndex = startIndex;
  }

  // Walk the tiles this step would enter; the first crossing that refuses the vehicle stops
  // it on the tile just before it.
  if (blockedIndex === null) {
    for (let i = startIndex + 1; i <= endIndex; i++) {
      const tile = path[i];
      if (!crossingAt(tile)) continue;
      const request = requestCrossing(state, tile.x, tile.y, kind, vehicleKey, tick);
      if (!request.granted) {
        blockedIndex = i - 1;
        break;
      }
    }
  }

  let accepted: DriveResult = result;
  if (blockedIndex !== null) {
    const before = path[blockedIndex];
    const next = path[Math.min(blockedIndex + 1, path.length - 1)];
    accepted = {
      progress: 0,
      pathIndex: blockedIndex,
      tile: copyTile(before),
      lastDir: { dx: next.x - before.x, dy: next.y - before.y },
      arrived: false,
      alert: `Waiting at the crossing at (${next.x},${next.y}).`,
    };
  }

  // Release every crossing this vehicle used in this step that it is not standing on after
  // the step. Arriving at a stop also releases a crossing under the vehicle.
  const finalTile = accepted.tile;
  const released = new Set<string>();
  for (let i = startIndex; i <= endIndex; i++) {
    const tile = path[i];
    if (!crossingAt(tile)) continue;
    const key = `${tile.x},${tile.y}`;
    if (released.has(key)) continue;
    released.add(key);
    if (sameTile(tile, finalTile)) continue;
    releaseCrossing(state, tile.x, tile.y, kind, vehicleKey);
  }
  if (accepted.arrived && crossingAt(finalTile)) {
    releaseCrossing(state, finalTile.x, finalTile.y, kind, vehicleKey);
  }
  return accepted;
}

// Move the vehicle back onto the tile its current leg starts from before a replan. While driving
// the vehicle tile is always the current path tile, so this keeps the vehicle in place.
export function keepPositionOnCurrentTile(vehicle: VehicleState): void {
  if (!Array.isArray(vehicle.path) || vehicle.path.length < 2) return;
  const index = Math.max(0, Math.min(vehicle.pathIndex, vehicle.path.length - 1));
  const from = vehicle.path[index];
  const to = vehicle.path[index + 1];
  if (!isTile(from)) return;
  if (isTile(to)) vehicle.lastDir = { dx: to.x - from.x, dy: to.y - from.y };
  vehicle.tile = copyTile(from);
}
