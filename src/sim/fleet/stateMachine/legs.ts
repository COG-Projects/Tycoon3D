// Leg planning, stop arrival, dwell timing and order advance for the fleet state machine.

import { SETTINGS } from '../../../data/settings';
import type { Route, RouteOrder } from '../../routes/types';
import type { DwellReason, TileCoord } from '../../types';
import type { VehicleState } from '../types';
import { resolveNextOrderIndex } from './orders';
import {
  clearDwell,
  clearMovement,
  clearPlannedLeg,
  copyTile,
  errorMessage,
  findStop,
  isDepotOrder,
  isRecord,
  isTile,
  sameTile,
  setIdle,
  setWaiting,
  updateAlert,
  vehicleHasCargo,
} from './helpers';
import {
  ALL_ORDERS_INVALID_ALERT,
  type MovementHandler,
  type StateMachineOptions,
  type StateMachineWorld,
  type StopArrivalOutcome,
  type StopDwellOutcome,
  type StopInfo,
  type VehicleMachineState,
} from './types';

// --- Planning ---

export function planLeg(
  vehicle: VehicleState,
  order: RouteOrder,
  stop: StopInfo | null,
  route: Route,
  world: StateMachineWorld,
  handler: MovementHandler,
  machine: VehicleMachineState,
  options: StateMachineOptions,
): void {
  const version = typeof world.version === 'number' ? world.version : 0;
  machine.planCount += 1;
  machine.plannedVersion = version;
  const depot = isDepotOrder(order);
  machine.plannedOrderId = order.id;
  machine.plannedOrderTile = copyTile(order.tile);
  machine.plannedStopId = order.stopId;
  machine.plannedOrderTarget = depot ? 'depot' : 'stop';
  machine.plannedOrderStatus = order.status;
  machine.plannedStopActive = stop !== null && stop.active !== false;
  machine.plannedTarget = stop && isTile(stop.entryTile) ? copyTile(stop.entryTile) : null;

  if (order.status === 'ghost') {
    setWaiting(
      vehicle,
      depot
        ? `Depot removed at (${order.tile.x},${order.tile.y}). Waiting for it to be rebuilt.`
        : `Stop removed at (${order.tile.x},${order.tile.y}). Waiting for it to be rebuilt.`,
    );
    return;
  }
  if (stop === null) {
    setWaiting(
      vehicle,
      depot
        ? `Depot missing at (${order.tile.x},${order.tile.y}). Waiting for a depot.`
        : `Stop missing at (${order.tile.x},${order.tile.y}). Waiting for a stop.`,
    );
    return;
  }
  if (!isTile(stop.entryTile)) {
    setWaiting(
      vehicle,
      depot
        ? `Depot ${stop.id} has no entry tile. Waiting for a depot.`
        : `Stop ${stop.id} has no entry tile. Waiting for a stop.`,
    );
    return;
  }
  if (stop.active === false) {
    setWaiting(
      vehicle,
      depot
        ? `Depot ${stop.id} is not connected. Waiting for it to open.`
        : `Stop ${stop.id} is not connected. Waiting for it to open.`,
    );
    return;
  }
  if (!isTile(vehicle.tile)) {
    setWaiting(vehicle, 'Vehicle has no tile. Waiting for a position.');
    return;
  }

  let result: unknown;
  try {
    result = handler.planLeg({ vehicle, order, stop, route, world });
  } catch (error) {
    setWaiting(vehicle, `Movement handler for ${vehicle.transport} failed: ${errorMessage(error)}`);
    return;
  }
  if (!isRecord(result) || typeof result.ok !== 'boolean') {
    setWaiting(vehicle, `Movement handler for ${vehicle.transport} returned an invalid plan result.`);
    return;
  }
  if (result.ok === false) {
    const alert =
      typeof result.alert === 'string' && result.alert.length > 0
        ? result.alert
        : `No route to ${depot ? 'depot' : 'stop'} ${stop.id} at (${stop.entryTile.x},${stop.entryTile.y}). Waiting for a route.`;
    setWaiting(vehicle, alert);
    return;
  }
  const rawPath = result.path;
  if (!Array.isArray(rawPath) || rawPath.length === 0) {
    setWaiting(vehicle, `Movement handler for ${vehicle.transport} returned an invalid path.`);
    return;
  }
  const path: TileCoord[] = [];
  for (const tile of rawPath) {
    if (!isTile(tile)) {
      setWaiting(vehicle, `Movement handler for ${vehicle.transport} returned an invalid path.`);
      return;
    }
    path.push(copyTile(tile));
  }
  if (!sameTile(path[0], vehicle.tile)) {
    setWaiting(vehicle, 'Movement handler returned a path that does not start at the vehicle tile.');
    return;
  }

  clearDwell(vehicle);
  updateAlert(vehicle, null);
  vehicle.path = path;
  vehicle.pathIndex = 0;
  vehicle.progress = 0;
  vehicle.status = 'driving';

  if (path.length < 2) {
    // Already at the stop entry tile.
    arriveAtStop(vehicle, order, stop, route, world, options, machine, version);
    return;
  }
  const from = path[0];
  const to = path[1];
  vehicle.tile = copyTile(from);
  vehicle.lastDir = { dx: to.x - from.x, dy: to.y - from.y };
}

// --- Arrival and dwell ---

export function arriveAtStop(
  vehicle: VehicleState,
  order: RouteOrder,
  stop: StopInfo,
  route: Route,
  world: StateMachineWorld,
  options: StateMachineOptions,
  machine: VehicleMachineState,
  version: number,
): void {
  if (vehicleHasCargo(vehicle) && Array.isArray(vehicle.path) && vehicle.path.length >= 2) {
    vehicle.tripDistance = (vehicle.tripDistance ?? 0) + (vehicle.path.length - 1);
  }
  if (isDepotOrder(order)) {
    // Depot orders park the vehicle at the depot: no stop service, dwell or order advance.
    clearMovement(vehicle);
    clearDwell(vehicle);
    updateAlert(vehicle, null);
    vehicle.status = 'idle';
    clearPlannedLeg(machine);
    machine.plannedVersion = version;
    return;
  }
  clearMovement(vehicle);
  clearDwell(vehicle);
  updateAlert(vehicle, null);
  vehicle.status = 'dwelling';

  // skipAlways passes the stop without stop service, dwell, unloading or loading. The next
  // tick advances straight to the next order (see dwellTick).
  if (order.load === 'skipAlways') {
    vehicle.dwellTicks = 0;
    vehicle.dwellReason = 'dwell';
    clearPlannedLeg(machine);
    machine.plannedVersion = version;
    return;
  }

  let outcome: StopArrivalOutcome | void = undefined;
  const service = options.stopService;
  if (service?.arrive) {
    try {
      outcome = service.arrive({ vehicle, order, stop, route, world });
    } catch (error) {
      updateAlert(vehicle, `Stop service failed: ${errorMessage(error)}`);
      outcome = undefined;
    }
  }
  if (isRecord(outcome)) {
    if (outcome.dwellTicks !== undefined || outcome.dwellReason !== undefined) {
      applyDwellTiming(
        vehicle,
        outcome.dwellTicks,
        isDwellReasonValue(outcome.dwellReason) ? outcome.dwellReason : undefined,
      );
    } else {
      applyDefaultDwell(vehicle, order);
    }
    if (typeof outcome.alert === 'string') updateAlert(vehicle, outcome.alert);
    else if (outcome.alert === null) updateAlert(vehicle, null);
  } else {
    applyDefaultDwell(vehicle, order);
  }

  clearPlannedLeg(machine);
  machine.plannedVersion = version;
}

export function dwellTick(
  vehicle: VehicleState,
  order: RouteOrder,
  stop: StopInfo | null,
  route: Route,
  world: StateMachineWorld,
  handler: MovementHandler,
  machine: VehicleMachineState,
  options: StateMachineOptions,
  orders: readonly RouteOrder[],
  currentIndex: number,
): void {
  // A reliability delay or breakdown stops a driving vehicle in place: applyReliabilityIncident
  // clears the path and sets dwelling, but the planned leg is still on the machine (a real stop
  // arrival clears it in arriveAtStop). Hold the vehicle for the dwell without stop service or
  // order advance, then replan the same order from the current tile.
  const interruptedLeg =
    machine.plannedOrderId !== null && (!Array.isArray(vehicle.path) || vehicle.path.length === 0);
  if (interruptedLeg) {
    if (vehicle.dwellTicks > 0) {
      vehicle.dwellTicks -= 1;
      return;
    }
    clearDwell(vehicle);
    clearMovement(vehicle);
    clearPlannedLeg(machine);
    planLeg(vehicle, order, stop, route, world, handler, machine, options);
    return;
  }

  // A depot order never dwells at a stop: park when the target is reachable, otherwise plan
  // the depot leg again so the waiting alert reflects the missing or closed depot.
  if (isDepotOrder(order)) {
    clearDwell(vehicle);
    clearMovement(vehicle);
    clearPlannedLeg(machine);
    if (stop === null || stop.active === false || order.status !== 'active') {
      planLeg(vehicle, order, stop, route, world, handler, machine, options);
      return;
    }
    vehicle.status = 'idle';
    machine.plannedVersion = typeof world.version === 'number' ? world.version : 0;
    return;
  }

  // Stop or order became unavailable while dwelling: planLeg records the right waiting alert.
  if (stop === null || stop.active === false || order.status !== 'active') {
    clearDwell(vehicle);
    clearMovement(vehicle);
    clearPlannedLeg(machine);
    planLeg(vehicle, order, stop, route, world, handler, machine, options);
    return;
  }

  const version = typeof world.version === 'number' ? world.version : 0;
  machine.plannedVersion = version;
  let leaveNow = false;
  const service = options.stopService;
  if (order.load !== 'skipAlways' && service?.dwell) {
    let outcome: StopDwellOutcome | void = undefined;
    try {
      outcome = service.dwell({ vehicle, order, stop, route, world });
    } catch (error) {
      updateAlert(vehicle, `Stop service failed: ${errorMessage(error)}`);
      outcome = undefined;
    }
    if (isRecord(outcome)) {
      if (outcome.dwellTicks !== undefined || outcome.dwellReason !== undefined) {
        applyDwellTiming(
          vehicle,
          outcome.dwellTicks ?? vehicle.dwellTicks,
          isDwellReasonValue(outcome.dwellReason) ? outcome.dwellReason : undefined,
        );
      }
      if (typeof outcome.alert === 'string') updateAlert(vehicle, outcome.alert);
      else if (outcome.alert === null) updateAlert(vehicle, null);
      if (outcome.leave === true) leaveNow = true;
    }
  }

  if (!leaveNow) {
    // A full load waits with zero dwell ticks until the stop service ends the wait.
    if (vehicle.dwellReason === 'fullLoad') return;
    if (vehicle.dwellTicks > 0) {
      vehicle.dwellTicks -= 1;
      return;
    }
  }

  const nextIndex = resolveNextOrderIndex(vehicle, route, orders, currentIndex, stop, world);
  clearDwell(vehicle);
  clearMovement(vehicle);
  clearPlannedLeg(machine);
  if (nextIndex === -1) {
    setIdle(vehicle, -1, ALL_ORDERS_INVALID_ALERT);
    machine.currentOrderId = null;
    return;
  }
  vehicle.currentOrder = nextIndex;
  machine.currentOrderId = orders[nextIndex].id;
  planLeg(
    vehicle,
    orders[nextIndex],
    findStop(world, orders[nextIndex].stopId),
    route,
    world,
    handler,
    machine,
    options,
  );
}

export function applyDefaultDwell(vehicle: VehicleState, order: RouteOrder): void {
  if (order.load === 'wait' && order.waitTicks > 0) {
    vehicle.dwellTicks = order.waitTicks;
  } else {
    vehicle.dwellTicks = SETTINGS.stationDwellTicks;
  }
  vehicle.dwellReason = 'dwell';
}

export function applyDwellTiming(
  vehicle: VehicleState,
  dwellTicks: unknown,
  dwellReason: DwellReason | undefined,
): void {
  if (typeof dwellTicks === 'number' && Number.isFinite(dwellTicks) && dwellTicks >= 0) {
    vehicle.dwellTicks = Math.floor(dwellTicks);
  }
  if (dwellReason === 'dwell' || dwellReason === 'fullLoad' || dwellReason === null) {
    vehicle.dwellReason = dwellReason;
  }
  if (vehicle.dwellReason === 'fullLoad') {
    vehicle.dwellTicks = 0;
  } else if (vehicle.dwellReason === null && vehicle.dwellTicks > 0) {
    vehicle.dwellReason = 'dwell';
  }
}

export function isDwellReasonValue(value: unknown): value is DwellReason | undefined {
  return value === 'dwell' || value === 'fullLoad' || value === null || value === undefined;
}
