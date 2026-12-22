import { SETTINGS } from '../../data/settings';
import { STAGE1_VEHICLE_TYPES } from '../../data/vehicles/stage1';
import { BREAKDOWN_ALERT, getVehicleReliability } from './service';
import { STAGE2_VEHICLE_TYPES } from '../../data/vehicles/stage2';
import { findPath } from '../pathfinding';
import { getEffectiveOrdersForVehicle, getRouteConditionalOrders, nextValidOrderIndex } from '../routes/plans';
import {
  loadLevelPercent,
  resolveConditionalOrder,
  vehicleConditionValues,
} from './conditionalOrders';
import type { ConditionalOrderContext, StopState } from './conditionalOrders';
import {
  LIVE_VEHICLE_REGISTRY,
  createBoatMovementHandler,
  createPlaneMovementHandler,
  createTrainMovementHandler,
  vehicleCapacity,
} from './liveMovement';
import { isRailCrossing, releaseCrossing, requestCrossing, type CrossingTraffic } from '../rail/crossings';
import type { Route, RouteGroup, RouteOrder } from '../routes/types';
import type { Dir, DwellReason, GameState, TileCoord } from '../types';
import type {
  RouteId,
  RouteOrderId,
  StopId,
  StopKind,
  TransportKind,
  VehicleId,
  VehicleState,
} from './types';

// FLT-003 fleet state machine. Routes hold shared order plans (src/sim/routes/plans.ts); each
// vehicle runs its own state machine here with its own progress: current order, path, dwell,
// counters and alert. Every tick the machine reconciles the vehicle's current order by order ID
// against the live plan (so route edits remap indexes without touching other vehicles), detects
// moved stops or changed movement networks (path replan) and calls the movement handler of the
// vehicle's transport kind. Shared plans are never changed here. Ghost timers belong to the plan
// (advanceGhostTimers in plans.ts), not to one vehicle.

// --- World and handler contracts ---

export interface StopInfo {
  readonly id: StopId;
  readonly kind?: StopKind;
  readonly tile: TileCoord;
  // Tile where a vehicle serves the stop: road entry, rail platform, dock or airport stand.
  readonly entryTile: TileCoord;
  // A disconnected stop cannot be served until it is active again. Missing or true means active.
  readonly active?: boolean;
}

export interface StateMachineWorld {
  readonly mapSize: number;
  // Road tiles (mapSize * mapSize, indexed y * mapSize + x) for the built-in truck handler.
  readonly roads?: readonly boolean[];
  // Stops vehicles can serve. A missing stop gives a waiting alert.
  readonly stops?: readonly StopInfo[];
  // Movement network version. A change makes driving vehicles check or replan their path and
  // makes waiting vehicles try to plan again.
  readonly version?: number;
  // Extra data for custom movement handlers (rail graph, air lanes, water graph and so on).
  readonly data?: unknown;
}

export interface PlanLegRequest {
  readonly vehicle: Readonly<VehicleState>;
  readonly order: Readonly<RouteOrder>;
  readonly stop: StopInfo;
  readonly route: Readonly<Route>;
  readonly world: StateMachineWorld;
}

export type PlanLegResult =
  | { ok: true; path: readonly TileCoord[] }
  | { ok: false; alert: string | null };

export interface DriveRequest {
  readonly vehicle: Readonly<VehicleState>;
  readonly order: Readonly<RouteOrder>;
  readonly stop: StopInfo;
  readonly route: Readonly<Route>;
  readonly world: StateMachineWorld;
  readonly ticksPerSecond: number;
}

export interface DriveResult {
  readonly progress: number;
  readonly pathIndex: number;
  readonly tile: TileCoord;
  readonly lastDir: Dir;
  readonly arrived: boolean;
  readonly alert?: string | null;
}

export interface PathUsableRequest {
  readonly vehicle: Readonly<VehicleState>;
  readonly order: Readonly<RouteOrder>;
  readonly stop: StopInfo;
  readonly route: Readonly<Route>;
  readonly world: StateMachineWorld;
}

// One movement strategy per transport kind. planLeg makes a path from the vehicle tile to the
// stop entry tile. drive advances one tick and returns the new position; it does not mutate the
// vehicle. isPathUsable runs after a world version change; when it is missing or returns false
// the machine replans from the tile the vehicle is on.
export interface MovementHandler {
  readonly transport: TransportKind;
  planLeg(request: PlanLegRequest): PlanLegResult;
  drive(request: DriveRequest): DriveResult;
  isPathUsable?(request: PathUsableRequest): boolean;
}

// Optional stop service hooks for loading, unloading and dwell rules. Without a service the
// machine uses the order waitTicks (for wait orders) or the default station dwell.
export interface StopArrivalRequest {
  readonly vehicle: VehicleState;
  readonly order: Readonly<RouteOrder>;
  readonly stop: StopInfo;
  readonly route: Readonly<Route>;
  readonly world: StateMachineWorld;
}

export interface StopArrivalOutcome {
  readonly dwellTicks?: number;
  readonly dwellReason?: DwellReason;
  readonly alert?: string | null;
}

export interface StopDwellRequest {
  readonly vehicle: VehicleState;
  readonly order: Readonly<RouteOrder>;
  readonly stop: StopInfo;
  readonly route: Readonly<Route>;
  readonly world: StateMachineWorld;
}

export interface StopDwellOutcome {
  readonly dwellTicks?: number;
  readonly dwellReason?: DwellReason;
  readonly alert?: string | null;
  // True when the stop work is done and the vehicle may leave now.
  readonly leave?: boolean;
}

export interface StopService {
  arrive?(request: StopArrivalRequest): StopArrivalOutcome | void;
  dwell?(request: StopDwellRequest): StopDwellOutcome | void;
}

export interface StateMachineOptions {
  // Movement handler per transport kind. A vehicle whose transport has no handler stops with an
  // alert instead of throwing.
  readonly handlers: Partial<Record<TransportKind, MovementHandler>>;
  readonly ticksPerSecond?: number;
  readonly stopService?: StopService;
}

// The part of the fleet state the state machine reads.
export interface FleetLike {
  readonly routes: readonly Route[];
  readonly groups?: readonly RouteGroup[];
}

// --- Per-vehicle machine record ---

export interface VehicleMachineState {
  readonly vehicleId: VehicleId;
  // Route the vehicle was following on the last tick, or null.
  routeId: RouteId | null;
  // Order ID the vehicle is serving or heading to, or null when it has no valid order.
  currentOrderId: RouteOrderId | null;
  // Order the current leg was planned for, or null when no leg is planned.
  plannedOrderId: RouteOrderId | null;
  plannedOrderTile: TileCoord | null;
  plannedStopId: StopId | null;
  plannedOrderTarget: string | null;
  plannedOrderStatus: string | null;
  plannedStopActive: boolean | null;
  // Stop entry tile the planned path ends at.
  plannedTarget: TileCoord | null;
  // World version when the leg was planned or last checked.
  plannedVersion: number;
  // Effective order IDs from the end of the last tick, used to resume from the old position when
  // the current order is removed from the plan.
  lastOrderIds: RouteOrderId[];
  // Number of planLeg calls made for this vehicle.
  planCount: number;
}

export type MachineStore = Map<VehicleId, VehicleMachineState>;

export function createMachineStore(): MachineStore {
  return new Map();
}

function createMachine(vehicleId: VehicleId): VehicleMachineState {
  return {
    vehicleId,
    routeId: null,
    currentOrderId: null,
    plannedOrderId: null,
    plannedOrderTile: null,
    plannedStopId: null,
    plannedOrderTarget: null,
    plannedOrderStatus: null,
    plannedStopActive: null,
    plannedTarget: null,
    plannedVersion: -1,
    lastOrderIds: [],
    planCount: 0,
  };
}

function getOrCreateMachine(machines: MachineStore, vehicleId: VehicleId): VehicleMachineState {
  let machine = machines.get(vehicleId);
  if (!machine) {
    machine = createMachine(vehicleId);
    machines.set(vehicleId, machine);
  }
  return machine;
}

export const ALL_ORDERS_INVALID_ALERT = 'All orders are invalid. Remove them or add a new stop.';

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

function walkLegacyPath(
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

// --- Order reconciliation ---

interface OrderResolution {
  index: number;
  orderId: RouteOrderId | null;
  // True when the vehicle must plan a new leg for a different order.
  changed: boolean;
  // True when orders remain but none is valid.
  allInvalid: boolean;
}

function resolveOrder(
  vehicle: VehicleState,
  orders: readonly RouteOrder[],
  machine: VehicleMachineState,
): OrderResolution {
  if (orders.length === 0) {
    return { index: -1, orderId: null, changed: true, allInvalid: false };
  }

  if (machine.currentOrderId === null) {
    // First tick for this machine: start at the vehicle's stored order index when it exists.
    const start =
      vehicle.currentOrder >= 0 && vehicle.currentOrder < orders.length ? vehicle.currentOrder : 0;
    const index = nextValidOrderIndex(orders, start, true);
    if (index === -1) return { index: -1, orderId: null, changed: true, allInvalid: true };
    const order = orders[index];
    // A loaded vehicle that is already driving keeps its leg when the current order matches.
    const keepDriving =
      vehicle.status === 'driving' &&
      vehicle.currentOrder === index &&
      Array.isArray(vehicle.path) &&
      vehicle.path.length >= 2;
    return { index, orderId: order.id, changed: !keepDriving, allInvalid: false };
  }

  const oldId = machine.currentOrderId;
  const sameIndex = orders.findIndex((order) => order.id === oldId);
  if (sameIndex !== -1 && orders[sameIndex].status !== 'invalid') {
    // The order still exists: follow its new index (route edits can shift it). The same order id
    // means no replan unless the stop target moved, which the driving flow checks.
    return { index: sameIndex, orderId: oldId, changed: false, allInvalid: false };
  }
  if (sameIndex !== -1) {
    // The current order became invalid: move to the next valid order after it.
    const index = nextValidOrderIndex(orders, sameIndex, false);
    if (index === -1) return { index: -1, orderId: null, changed: true, allInvalid: true };
    return { index, orderId: orders[index].id, changed: true, allInvalid: false };
  }
  // The current order was removed from the plan: continue from the order now at its old position.
  const oldIndex = machine.lastOrderIds.indexOf(oldId);
  const start = oldIndex >= 0 ? Math.min(oldIndex, orders.length - 1) : 0;
  const index = nextValidOrderIndex(orders, start, true);
  if (index === -1) return { index: -1, orderId: null, changed: true, allInvalid: true };
  return { index, orderId: orders[index].id, changed: true, allInvalid: false };
}

function orderTargetChanged(
  machine: VehicleMachineState,
  order: RouteOrder,
  stop: StopInfo | null,
): boolean {
  if (machine.plannedOrderId !== order.id) return true;
  if (machine.plannedStopId !== order.stopId) return true;
  if ((machine.plannedOrderTarget ?? 'stop') !== orderTarget(order)) return true;
  if (!sameTile(machine.plannedOrderTile, order.tile)) return true;
  if (stop === null) return machine.plannedTarget !== null;
  if (!sameTile(machine.plannedTarget, stop.entryTile)) return true;
  return false;
}

// --- Driving ---

function driveTick(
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
function crossingTrafficFor(vehicle: VehicleState): CrossingTraffic | null {
  if (vehicle.transport === 'truck') return 'road';
  if (vehicle.transport === 'train') return 'rail';
  return null;
}

function liveStateFromWorld(world: StateMachineWorld): GameState | null {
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
function applyRailCrossingGate(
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
function keepPositionOnCurrentTile(vehicle: VehicleState): void {
  if (!Array.isArray(vehicle.path) || vehicle.path.length < 2) return;
  const index = Math.max(0, Math.min(vehicle.pathIndex, vehicle.path.length - 1));
  const from = vehicle.path[index];
  const to = vehicle.path[index + 1];
  if (!isTile(from)) return;
  if (isTile(to)) vehicle.lastDir = { dx: to.x - from.x, dy: to.y - from.y };
  vehicle.tile = copyTile(from);
}

// --- Planning ---

function planLeg(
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

function arriveAtStop(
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

function dwellTick(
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

// FLT-030: resolve the next order when a vehicle has finished its dwell. Without a conditional
// program this is the next valid order. With a valid program (orderCount matches the plan and
// the live cash is readable) the matching rule branch picks the target order, an 'end' target
// wraps to the first valid order, and a target that stays on the current order is ignored so a
// misconfigured rule cannot trap the vehicle.
function resolveNextOrderIndex(
  vehicle: VehicleState,
  route: Route,
  orders: readonly RouteOrder[],
  currentIndex: number,
  stop: StopInfo | null,
  world: StateMachineWorld,
): number {
  const plainNext = () => nextValidOrderIndex(orders, currentIndex, false);
  const program = getRouteConditionalOrders(route);
  if (program === null || program.orderCount !== orders.length) return plainNext();
  const current = orders[currentIndex];
  if (!current || current.status !== 'active') return plainNext();
  const cash = liveCashFromWorld(world);
  if (cash === null) return plainNext();
  let target: number | null;
  try {
    target = resolveConditionalOrder(
      program,
      currentIndex,
      buildConditionalContext(vehicle, cash, stop),
    ).target;
  } catch {
    return plainNext();
  }
  if (target === null) return nextValidOrderIndex(orders, orders.length - 1, false);
  if (target === currentIndex || !isInt(target) || target < 0 || target >= orders.length) {
    return plainNext();
  }
  return nextValidOrderIndex(orders, target, true);
}

// Live company cash for conditional orders. The live tick passes the game state in world.data.
function liveCashFromWorld(world: StateMachineWorld): number | null {
  const data = world.data;
  if (!isRecord(data)) return null;
  const state = data.state;
  if (isRecord(state) && typeof state.money === 'number' && Number.isFinite(state.money)) {
    return state.money;
  }
  if (typeof data.cash === 'number' && Number.isFinite(data.cash)) return data.cash;
  return null;
}

// Conditional context at a stop: cargo and capacity come from the vehicle units, the stop state
// comes from the stop (closed when missing or inactive) and the vehicle load level (full,
// hasCargo, empty). 'blocked' is not derived live. FLT-034: age, condition, reliability and
// needs-service come from the vehicle units and getVehicleReliability. A vehicle with no known
// unit type falls back to reliability 1 so the other conditions still evaluate.
function buildConditionalContext(
  vehicle: VehicleState,
  cash: number,
  stop: StopInfo | null,
): ConditionalOrderContext {
  const cargo: Record<string, number> = {};
  const units = Array.isArray(vehicle.units) ? vehicle.units : [];
  for (const unit of units) {
    const load = unit?.cargo;
    if (!load || !(load.amount > 0)) continue;
    cargo[load.typeId] = (cargo[load.typeId] ?? 0) + load.amount;
  }
  const capacity = vehicleCapacity(vehicle);
  const percent = loadLevelPercent(cargo, capacity);
  let stopState: StopState = 'open';
  if (stop === null || stop.active === false) stopState = 'closed';
  else if (percent >= 100) stopState = 'full';
  else if (percent > 0) stopState = 'hasCargo';
  else stopState = 'empty';
  let reliability = 1;
  try {
    reliability = getVehicleReliability(vehicle, LIVE_VEHICLE_REGISTRY);
  } catch {
    reliability = 1;
  }
  return { cargo, capacity, cash, stopState, ...vehicleConditionValues(vehicle, reliability) };
}

function applyDefaultDwell(vehicle: VehicleState, order: RouteOrder): void {
  if (order.load === 'wait' && order.waitTicks > 0) {
    vehicle.dwellTicks = order.waitTicks;
  } else {
    vehicle.dwellTicks = SETTINGS.stationDwellTicks;
  }
  vehicle.dwellReason = 'dwell';
}

function applyDwellTiming(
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

function isDwellReasonValue(value: unknown): value is DwellReason | undefined {
  return value === 'dwell' || value === 'fullLoad' || value === null || value === undefined;
}

// --- State setters and small helpers ---

// A breakdown alert stays on the vehicle until depot service or an explicit recovery action
// clears it. The state machine never clears or replaces it while the vehicle waits, drives,
// arrives or replans.
function updateAlert(vehicle: VehicleState, alert: string | null): void {
  if (vehicle.alert === BREAKDOWN_ALERT) return;
  vehicle.alert = alert;
}

function setWaiting(vehicle: VehicleState, alert: string): void {
  clearMovement(vehicle);
  clearDwell(vehicle);
  vehicle.status = 'waitingForRoute';
  updateAlert(vehicle, alert);
}

function setIdle(vehicle: VehicleState, currentOrder: number, alert: string | null): void {
  clearMovement(vehicle);
  clearDwell(vehicle);
  vehicle.status = 'idle';
  vehicle.currentOrder = currentOrder;
  updateAlert(vehicle, alert);
}

function clearMovement(vehicle: VehicleState): void {
  vehicle.path = [];
  vehicle.pathIndex = 0;
  vehicle.progress = 0;
}

function clearDwell(vehicle: VehicleState): void {
  vehicle.dwellTicks = 0;
  vehicle.dwellReason = null;
}

function clearPlannedLeg(machine: VehicleMachineState): void {
  machine.plannedOrderId = null;
  machine.plannedOrderTile = null;
  machine.plannedStopId = null;
  machine.plannedOrderTarget = null;
  machine.plannedOrderStatus = null;
  machine.plannedStopActive = null;
  machine.plannedTarget = null;
}

function resetMachinePlan(machine: VehicleMachineState): void {
  clearPlannedLeg(machine);
  machine.plannedVersion = -1;
}

function findRoute(fleet: FleetLike, routeId: RouteId | null): Route | null {
  if (routeId === null || routeId === undefined) return null;
  return fleet.routes.find((route) => route.id === routeId) ?? null;
}

// A depot order targets a depot instead of a stop. stopId holds the depot id and tile holds
// the depot tile. Depot orders never run stop service or load rules.
function isDepotOrder(order: RouteOrder): boolean {
  return order.target === 'depot';
}

function orderTarget(order: RouteOrder): 'stop' | 'depot' {
  return isDepotOrder(order) ? 'depot' : 'stop';
}

function findStop(world: StateMachineWorld, stopId: StopId): StopInfo | null {
  const stops = world.stops;
  if (!Array.isArray(stops)) return null;
  return stops.find((stop) => stop.id === stopId) ?? null;
}

function vehicleHasCargo(vehicle: VehicleState): boolean {
  if (!Array.isArray(vehicle.units)) return false;
  return vehicle.units.some(
    (unit) => unit.cargo !== null && typeof unit.cargo.amount === 'number' && unit.cargo.amount > 0,
  );
}

function isValidDriveResult(result: unknown): result is DriveResult {
  if (!isRecord(result)) return false;
  if (typeof result.progress !== 'number' || !Number.isFinite(result.progress) || result.progress < 0) {
    return false;
  }
  if (typeof result.pathIndex !== 'number' || !Number.isInteger(result.pathIndex) || result.pathIndex < 0) {
    return false;
  }
  if (!isTile(result.tile)) return false;
  if (!isRecord(result.lastDir) || !isInt(result.lastDir.dx) || !isInt(result.lastDir.dy)) {
    return false;
  }
  if (typeof result.arrived !== 'boolean') return false;
  return true;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function copyTile(tile: TileCoord): TileCoord {
  return { x: tile.x, y: tile.y };
}

function copyDir(dir: Dir): Dir {
  return { dx: dir.dx, dy: dir.dy };
}

function sameTile(a: TileCoord | null | undefined, b: TileCoord | null | undefined): boolean {
  return !!a && !!b && a.x === b.x && a.y === b.y;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

function isTile(v: unknown): v is TileCoord {
  return isRecord(v) && isInt(v.x) && isInt(v.y);
}

// --- Built-in truck movement handler ---

const TRUCK_TYPE_SPEEDS: ReadonlyMap<string, number> = new Map<string, number>(
  [...STAGE1_VEHICLE_TYPES, ...STAGE2_VEHICLE_TYPES].map((type) => [type.id, type.speedTilesPerSec] as const),
);

function truckSpeed(vehicle: VehicleState): number {
  const speed = TRUCK_TYPE_SPEEDS.get(vehicle.typeId);
  if (typeof speed === 'number' && Number.isFinite(speed) && speed > 0) return speed;
  // Unknown truck type falls back to one tile per second.
  return 1;
}

// Truck movement on the road network: finds a path over world.roads and moves along it at the
// truck type speed. After a world version change the current path stays usable while every tile
// ahead is still a road and the path still ends at the stop entry tile.
export function createTruckMovementHandler(): MovementHandler {
  return {
    transport: 'truck',

    planLeg(request: PlanLegRequest): PlanLegResult {
      const { vehicle, stop, world } = request;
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
      const path = findPath(roads as boolean[], mapSize, vehicle.tile, stop.entryTile);
      if (!path) {
        return {
          ok: false,
          alert: `No route to stop ${stop.id} at (${stop.entryTile.x},${stop.entryTile.y}). Waiting for a road connection.`,
        };
      }
      return { ok: true, path: path.map(copyTile) };
    },

    drive(request: DriveRequest): DriveResult {
      const { vehicle, ticksPerSecond } = request;
      const path = vehicle.path;
      const speed = truckSpeed(vehicle);
      const step = speed / (ticksPerSecond > 0 ? ticksPerSecond : SETTINGS.ticksPerSecond);
      let progress = (vehicle.progress ?? 0) + step;
      let pathIndex = vehicle.pathIndex;
      const n = path.length;
      let guard = 0;

      while (progress >= 1 && guard < 256) {
        guard++;
        progress -= 1;
        if (pathIndex >= n - 2) {
          const from = path[n - 2];
          const arrivedAt = path[n - 1];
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
      return true;
    },
  };
}

// Handlers available by default for all four transport kinds. Train, boat and plane handlers
// need live world data (GameState) through StateMachineWorld.data.
export const DEFAULT_MOVEMENT_HANDLERS: Partial<Record<TransportKind, MovementHandler>> = {
  truck: createTruckMovementHandler(),
  train: createTrainMovementHandler(),
  boat: createBoatMovementHandler(),
  plane: createPlaneMovementHandler(),
};
