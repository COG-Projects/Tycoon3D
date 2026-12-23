// Order reconciliation and conditional order selection for the fleet state machine.

import { getRouteConditionalOrders, nextValidOrderIndex } from '../../routes/plans';
import type { Route, RouteOrder } from '../../routes/types';
import {
  loadLevelPercent,
  resolveConditionalOrder,
  vehicleConditionValues,
} from '../conditionalOrders';
import type { ConditionalOrderContext, StopState } from '../conditionalOrders';
import { LIVE_VEHICLE_REGISTRY, vehicleCapacity } from '../liveMovement';
import { getVehicleReliability } from '../service';
import type { RouteOrderId, VehicleState } from '../types';
import { isInt, isRecord, orderTarget, sameTile } from './helpers';
import type { StateMachineWorld, StopInfo, VehicleMachineState } from './types';

// --- Order reconciliation ---

interface OrderResolution {
  index: number;
  orderId: RouteOrderId | null;
  // True when the vehicle must plan a new leg for a different order.
  changed: boolean;
  // True when orders remain but none is valid.
  allInvalid: boolean;
}

export function resolveOrder(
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

export function orderTargetChanged(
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

// FLT-030: resolve the next order when a vehicle has finished its dwell. Without a conditional
// program this is the next valid order. With a valid program (orderCount matches the plan and
// the live cash is readable) the matching rule branch picks the target order, an 'end' target
// wraps to the first valid order, and a target that stays on the current order is ignored so a
// misconfigured rule cannot trap the vehicle.
export function resolveNextOrderIndex(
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
export function liveCashFromWorld(world: StateMachineWorld): number | null {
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
export function buildConditionalContext(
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
