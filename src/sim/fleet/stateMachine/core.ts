// Public fleet state machine tick functions: tickVehicle, tickFleet, replanVehicle and setVehicleOrderIndex.

import { SETTINGS } from '../../../data/settings';
import { getEffectiveOrdersForVehicle, nextValidOrderIndex } from '../../routes/plans';
import { BREAKDOWN_ALERT } from '../service';
import type { VehicleState } from '../types';
import { driveTick, keepPositionOnCurrentTile, walkLegacyPath } from './driving';
import {
  clearDwell,
  clearMovement,
  clearPlannedLeg,
  findRoute,
  findStop,
  isDepotOrder,
  isInt,
  isRecord,
  resetMachinePlan,
  sameTile,
  setIdle,
  updateAlert,
  vehicleHasCargo,
} from './helpers';
import { dwellTick, planLeg } from './legs';
import { orderTargetChanged, resolveOrder } from './orders';
import {
  ALL_ORDERS_INVALID_ALERT,
  getOrCreateMachine,
  type FleetLike,
  type MachineStore,
  type StateMachineOptions,
  type StateMachineWorld,
} from './types';

// --- Public tick functions ---

// Advance one vehicle by one tick. Mutates the vehicle position, status, dwell, path, current
// order, counters and alert, plus its machine record in the store. Route plans are read-only.
export function tickVehicle(
  vehicle: VehicleState,
  fleet: FleetLike,
  machines: MachineStore,
  world: StateMachineWorld,
  options: StateMachineOptions,
): void {
  if (!isRecord(vehicle)) throw new TypeError('tickVehicle needs a vehicle.');
  if (!isRecord(fleet) || !Array.isArray(fleet.routes)) {
    throw new TypeError('tickVehicle needs a fleet with routes.');
  }
  if (!(machines instanceof Map)) throw new TypeError('tickVehicle needs a machine store.');
  if (!isRecord(world) || !isInt(world.mapSize) || world.mapSize < 1) {
    throw new TypeError('tickVehicle needs a world with a positive integer mapSize.');
  }
  if (!isRecord(options) || !isRecord(options.handlers)) {
    throw new TypeError('tickVehicle needs options with handlers.');
  }

  // Depot and paused vehicles are not moved by the route state machine.
  if (
    vehicle.status === 'sold' ||
    vehicle.status === 'paused' ||
    vehicle.status === 'servicing' ||
    vehicle.status === 'queued'
  ) {
    return;
  }

  const ticksPerSecond =
    typeof options.ticksPerSecond === 'number' && options.ticksPerSecond > 0
      ? options.ticksPerSecond
      : SETTINGS.ticksPerSecond;
  const version = typeof world.version === 'number' ? world.version : 0;
  const groups = Array.isArray(fleet.groups) ? fleet.groups : [];

  // Counters run for every tick of the vehicle, including idle and waiting ticks. A full load
  // stop is not part of an active trip.
  if (typeof vehicle.ticksActive !== 'number' || !Number.isFinite(vehicle.ticksActive)) {
    vehicle.ticksActive = 0;
  }
  vehicle.ticksActive += 1;
  if (vehicleHasCargo(vehicle) && !(vehicle.status === 'dwelling' && vehicle.dwellReason === 'fullLoad')) {
    vehicle.tripTicks = (vehicle.tripTicks ?? 0) + 1;
  }

  // A broken-down vehicle holds in place for its full dwell before any route resolution,
  // stop service or order advance. applyReliabilityIncident sets dwelling, clears the path
  // and starts the hold; these ticks count down the hold and the next tick resumes the order.
  if (
    vehicle.status === 'dwelling' &&
    vehicle.alert === BREAKDOWN_ALERT &&
    vehicle.dwellTicks > 0
  ) {
    vehicle.dwellTicks -= 1;
    return;
  }

  const machine = getOrCreateMachine(machines, vehicle.id);

  const route = findRoute(fleet, vehicle.routeId);
  if (route === null) {
    // FLT-017 compatibility: a route-less vehicle that already drives a valid path keeps
    // walking to its last tile, then stops idle. Routed vehicles use their route below.
    if (
      vehicle.routeId === null &&
      vehicle.status === 'driving' &&
      walkLegacyPath(vehicle, world, options, ticksPerSecond)
    ) {
      return;
    }
    // A route-less vehicle held by a breakdown or delay keeps its dwell until it runs out.
    if (vehicle.routeId === null && vehicle.status === 'dwelling' && vehicle.dwellTicks > 0) {
      vehicle.dwellTicks -= 1;
      return;
    }
    setIdle(vehicle, -1, vehicle.routeId !== null ? `Route ${vehicle.routeId} is missing.` : null);
    resetMachinePlan(machine);
    machine.routeId = null;
    machine.currentOrderId = null;
    machine.lastOrderIds = [];
    return;
  }

  if (machine.routeId !== null && machine.routeId !== route.id) {
    // The vehicle switched routes: keep its current tile, drop the old leg and start at the
    // new plan's first valid order.
    if (vehicle.status === 'driving') keepPositionOnCurrentTile(vehicle);
    clearMovement(vehicle);
    clearDwell(vehicle);
    vehicle.currentOrder = -1;
    machine.currentOrderId = null;
    machine.lastOrderIds = [];
    clearPlannedLeg(machine);
  }
  machine.routeId = route.id;

  if (vehicle.transport !== route.transport) {
    setIdle(
      vehicle,
      -1,
      `Route ${route.name} is a ${route.transport} route, not a ${vehicle.transport} route.`,
    );
    machine.currentOrderId = null;
    machine.lastOrderIds = [];
    resetMachinePlan(machine);
    return;
  }

  const orders = getEffectiveOrdersForVehicle(route, vehicle, groups);
  const resolution = resolveOrder(vehicle, orders, machine);

  if (resolution.index === -1) {
    machine.currentOrderId = null;
    machine.lastOrderIds = orders.map((order) => order.id);
    resetMachinePlan(machine);
    if (resolution.allInvalid) setIdle(vehicle, -1, ALL_ORDERS_INVALID_ALERT);
    else setIdle(vehicle, -1, null);
    return;
  }

  const order = orders[resolution.index];
  vehicle.currentOrder = resolution.index;
  machine.currentOrderId = order.id;
  machine.lastOrderIds = orders.map((entry) => entry.id);

  if (resolution.changed) {
    // First leg, or a new order after the old one was removed or expired: drop the old leg and
    // dwell, and plan again from the tile the vehicle is on now.
    clearMovement(vehicle);
    clearDwell(vehicle);
    clearPlannedLeg(machine);
  }

  const handler = options.handlers[vehicle.transport];
  if (!handler) {
    setIdle(vehicle, resolution.index, `No movement handler for ${vehicle.transport}.`);
    clearPlannedLeg(machine);
    machine.plannedVersion = version;
    return;
  }

  const stop = findStop(world, order.stopId);

  // A vehicle that reached its depot order parks there in status idle. Keep it parked until
  // the order list changes instead of planning the same leg again every tick.
  if (
    isDepotOrder(order) &&
    vehicle.status === 'idle' &&
    stop !== null &&
    stop.active !== false &&
    sameTile(vehicle.tile, stop.entryTile)
  ) {
    clearDwell(vehicle);
    clearMovement(vehicle);
    clearPlannedLeg(machine);
    machine.plannedVersion = version;
    return;
  }

  if (resolution.changed || (vehicle.status !== 'driving' && vehicle.status !== 'dwelling')) {
    if (!resolution.changed && vehicle.status === 'waitingForRoute') {
      // Retry a waiting leg only when the world or the order target changed.
      const stopReady = stop !== null && stop.active !== false;
      const targetChanged =
        orderTargetChanged(machine, order, stop) ||
        machine.plannedOrderStatus !== order.status ||
        machine.plannedStopActive !== stopReady;
      if (!targetChanged && machine.plannedVersion === version) return;
    }
    planLeg(vehicle, order, stop, route, world, handler, machine, options);
    return;
  }

  if (vehicle.status === 'driving') {
    driveTick(vehicle, order, stop, route, world, handler, machine, options, version, ticksPerSecond);
    return;
  }

  dwellTick(vehicle, order, stop, route, world, handler, machine, options, orders, resolution.index);
}

// Advance every vehicle in the list by one tick, in list order. Each vehicle keeps its own state.
export function tickFleet(
  vehicles: readonly VehicleState[],
  fleet: FleetLike,
  machines: MachineStore,
  world: StateMachineWorld,
  options: StateMachineOptions,
): void {
  if (!Array.isArray(vehicles)) throw new TypeError('tickFleet needs a vehicle list.');
  for (const vehicle of vehicles) tickVehicle(vehicle, fleet, machines, world, options);
}

// Force a new leg for the vehicle's current order from the tile it is on now. Useful after a
// vehicle is unstuck or after a change outside the world version. Does not advance time.
export function replanVehicle(
  vehicle: VehicleState,
  fleet: FleetLike,
  machines: MachineStore,
  world: StateMachineWorld,
  options: StateMachineOptions,
): void {
  if (!isRecord(vehicle)) throw new TypeError('replanVehicle needs a vehicle.');
  if (!isRecord(fleet) || !Array.isArray(fleet.routes)) {
    throw new TypeError('replanVehicle needs a fleet with routes.');
  }
  if (!(machines instanceof Map)) throw new TypeError('replanVehicle needs a machine store.');
  const version = typeof world.version === 'number' ? world.version : 0;
  const groups = Array.isArray(fleet.groups) ? fleet.groups : [];
  const machine = getOrCreateMachine(machines, vehicle.id);

  if (vehicle.status === 'driving') keepPositionOnCurrentTile(vehicle);

  const route = findRoute(fleet, vehicle.routeId);
  if (route === null) {
    setIdle(vehicle, -1, vehicle.routeId !== null ? `Route ${vehicle.routeId} is missing.` : null);
    resetMachinePlan(machine);
    return;
  }
  if (vehicle.transport !== route.transport) {
    setIdle(vehicle, -1, `Route ${route.name} is a ${route.transport} route, not a ${vehicle.transport} route.`);
    machine.currentOrderId = null;
    resetMachinePlan(machine);
    return;
  }
  if (machine.routeId !== null && machine.routeId !== route.id) {
    // The vehicle switched routes: start from the new plan's first valid order.
    vehicle.currentOrder = -1;
    machine.currentOrderId = null;
    machine.lastOrderIds = [];
    clearPlannedLeg(machine);
  }
  const orders = getEffectiveOrdersForVehicle(route, vehicle, groups);
  machine.routeId = route.id;
  machine.lastOrderIds = orders.map((order) => order.id);
  if (orders.length === 0) {
    setIdle(vehicle, -1, null);
    machine.currentOrderId = null;
    resetMachinePlan(machine);
    return;
  }
  let index =
    machine.currentOrderId === null ? -1 : orders.findIndex((order) => order.id === machine.currentOrderId);
  if (index === -1 || orders[index].status === 'invalid') {
    const start = index === -1 ? Math.max(0, Math.min(vehicle.currentOrder, orders.length - 1)) : index;
    index = nextValidOrderIndex(orders, start, index === -1);
  }
  if (index === -1) {
    setIdle(vehicle, -1, ALL_ORDERS_INVALID_ALERT);
    machine.currentOrderId = null;
    resetMachinePlan(machine);
    return;
  }
  const order = orders[index];
  vehicle.currentOrder = index;
  machine.currentOrderId = order.id;
  clearMovement(vehicle);
  clearDwell(vehicle);
  clearPlannedLeg(machine);
  machine.plannedVersion = version;
  const handler = options.handlers[vehicle.transport];
  if (!handler) {
    setIdle(vehicle, index, `No movement handler for ${vehicle.transport}.`);
    return;
  }
  planLeg(vehicle, order, findStop(world, order.stopId), route, world, handler, machine, options);
}

// Point a vehicle at another order index of its plan (-1 clears it). Clears the machine's order
// id and leg so the next tick resolves the new index against the live plan. Does not advance time.
export function setVehicleOrderIndex(
  vehicle: VehicleState,
  machines: MachineStore,
  orderIndex: number,
): void {
  if (!isRecord(vehicle)) throw new TypeError('setVehicleOrderIndex needs a vehicle.');
  if (!(machines instanceof Map)) throw new TypeError('setVehicleOrderIndex needs a machine store.');
  if (!isInt(orderIndex) || orderIndex < -1) {
    throw new RangeError('Order index must be an integer >= -1.');
  }
  vehicle.currentOrder = orderIndex;
  clearMovement(vehicle);
  clearDwell(vehicle);
  updateAlert(vehicle, null);
  if (
    vehicle.status === 'driving' ||
    vehicle.status === 'dwelling' ||
    vehicle.status === 'waitingForRoute'
  ) {
    vehicle.status = 'idle';
  }
  const machine = machines.get(vehicle.id);
  if (machine) {
    machine.currentOrderId = null;
    machine.lastOrderIds = [];
    resetMachinePlan(machine);
  }
}
