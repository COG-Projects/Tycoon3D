import { isTransportKind } from '../fleet/types';
import type { GroupId, RouteId, RouteOrderId, StopId, TransportKind } from '../fleet/types';
import { readSavedConditionalProgram } from '../fleet/conditionalOrders';
import type {
  ConditionalOrderProgram,
  ConditionalOrderRule,
  ConditionalTarget,
} from '../fleet/conditionalOrders';
import type { OrderStatus } from '../types';
import { isOrderLoadRule, isOrderTargetKind } from './types';
import type { OrderLoadRule, OrderTargetKind, Route, RouteGroup, RouteOrder } from './types';

// FLT-003 shared route plans. A route holds one shared order plan (a list of RouteOrder) and
// each vehicle keeps its own progress in VehicleState. These helpers validate and copy plans,
// edit a plan without changing the input, resolve group shared orders and remap a vehicle's
// current order after a plan edit. Plain TypeScript, no Three.js. Pure functions unless noted.

// Load rules that may carry a cargo filter.
export const PLAN_CARGO_FILTER_RULES: readonly OrderLoadRule[] = ['load', 'transfer'];

export interface PlanCheckResult {
  ok: boolean;
  errors: string[];
}

// A normalized, independent copy of a route and its order plan.
export interface RoutePlan {
  id: RouteId;
  name: string;
  transport: TransportKind;
  groupId: GroupId | null;
  orders: RouteOrder[];
}

export type PlanEditResult =
  | { ok: true; plan: RoutePlan }
  | { ok: false; errors: string[] };

// New order fields. Missing values get their defaults: load 'load', status 'active', ghost 0,
// wait 0, cargo null. An id is given or made by the id allocator.
export interface OrderInput {
  id?: RouteOrderId;
  stopId: StopId;
  tile: RouteOrder['tile'];
  // Target kind. Omitted or 'stop' targets a stop; 'depot' targets a depot tile.
  target?: OrderTargetKind;
  load?: OrderLoadRule;
  status?: OrderStatus;
  ghostTicks?: number;
  waitTicks?: number;
  cargoId?: string | null;
}

export interface NewRoutePlanInput {
  id: RouteId;
  name: string;
  transport: TransportKind;
  groupId?: GroupId | null;
  orders?: readonly OrderInput[];
}

// --- Validation ---

function validateOrder(raw: unknown, label: string): string[] {
  if (!isRecord(raw)) return [`${label} must be an object.`];
  const errors: string[] = [];
  if (!isPositiveInt(raw.id)) errors.push(`${label} id must be a positive integer.`);
  if (!isPositiveInt(raw.stopId)) errors.push(`${label} stopId must be a positive integer.`);
  if (!isTile(raw.tile)) errors.push(`${label} tile needs integer x and y.`);
  const target = raw.target === undefined ? 'stop' : raw.target;
  if (!isOrderTargetKind(target)) {
    errors.push(`${label} target must be stop or depot.`);
  }
  const depot = target === 'depot';
  const load = raw.load;
  if (!isOrderLoadRule(load)) {
    errors.push(`${label} has unknown load rule ${String(load)}.`);
  } else if (depot) {
    // A depot order is a Go To depot target, not a stop call: no load rule applies.
    if (load !== 'noLoad') {
      errors.push(`${label} depot orders cannot be combined with load rules.`);
    }
    if (!isNonNegInt(raw.waitTicks)) {
      errors.push(`${label} waitTicks must be a non-negative integer.`);
    } else if (raw.waitTicks !== 0) {
      errors.push(`${label} depot orders cannot use wait ticks.`);
    }
    const cargoId = raw.cargoId;
    if (cargoId !== null && (typeof cargoId !== 'string' || cargoId.trim().length === 0)) {
      errors.push(`${label} cargoId must be a non-empty string or null.`);
    } else if (cargoId !== null) {
      errors.push(`${label} depot orders cannot use a cargo filter.`);
    }
  } else {
    if (!isNonNegInt(raw.waitTicks)) {
      errors.push(`${label} waitTicks must be a non-negative integer.`);
    } else if (load === 'wait' && raw.waitTicks <= 0) {
      errors.push(`${label} wait order needs positive waitTicks.`);
    } else if (load !== 'wait' && raw.waitTicks !== 0) {
      errors.push(`${label} waitTicks must be 0 unless load is wait.`);
    }
    const cargoId = raw.cargoId;
    if (cargoId !== null && (typeof cargoId !== 'string' || cargoId.trim().length === 0)) {
      errors.push(`${label} cargoId must be a non-empty string or null.`);
    } else if (cargoId !== null && !PLAN_CARGO_FILTER_RULES.includes(load)) {
      errors.push(`${label} cargoId is only allowed on load or transfer orders.`);
    }
  }
  if (raw.status !== 'active' && raw.status !== 'ghost' && raw.status !== 'invalid') {
    errors.push(`${label} status must be active, ghost or invalid.`);
  }
  if (!isNonNegInt(raw.ghostTicks)) errors.push(`${label} ghostTicks must be a non-negative integer.`);
  return errors;
}

// Check one complete order (with id). Returns every error found.
export function validateRouteOrder(raw: unknown): string[] {
  return validateOrder(raw, 'Order');
}

export function isValidRouteOrder(raw: unknown): boolean {
  return validateRouteOrder(raw).length === 0;
}

// Check a route plan: id, name, transport kind, group id and every order with unique order ids.
export function validateRoutePlan(route: unknown): PlanCheckResult {
  const errors: string[] = [];
  if (!isRecord(route)) return { ok: false, errors: ['Route plan must be an object.'] };
  if (!isPositiveInt(route.id)) errors.push('Route id must be a positive integer.');
  if (typeof route.name !== 'string' || route.name.trim().length === 0) {
    errors.push('Route name must be a non-empty string.');
  }
  if (!isTransportKind(route.transport)) {
    errors.push(`Unknown route transport: ${String(route.transport)}.`);
  }
  if (route.groupId !== null && !isPositiveInt(route.groupId)) {
    errors.push('Route groupId must be a positive integer or null.');
  }
  if (!Array.isArray(route.orders)) {
    errors.push('Route orders must be a list.');
  } else {
    const seen = new Set<number>();
    route.orders.forEach((order: unknown, index: number) => {
      for (const error of validateOrder(order, `Order ${index}`)) errors.push(error);
      if (isRecord(order) && isPositiveInt(order.id)) {
        if (seen.has(order.id)) errors.push(`Duplicate order id ${order.id}.`);
        seen.add(order.id);
      }
    });
  }
  return { ok: errors.length === 0, errors };
}

export function isValidRoutePlan(route: unknown): boolean {
  return validateRoutePlan(route).ok;
}

// --- Copies ---

export function copyRouteOrder(order: RouteOrder): RouteOrder {
  const copy: RouteOrder = {
    id: order.id,
    stopId: order.stopId,
    tile: { x: order.tile.x, y: order.tile.y },
    load: order.load,
    status: order.status,
    ghostTicks: order.ghostTicks,
    waitTicks: order.waitTicks,
    cargoId: order.cargoId,
  };
  if (order.target !== undefined) copy.target = order.target;
  return copy;
}

export function copyRouteOrders(orders: readonly RouteOrder[]): RouteOrder[] {
  return orders.map(copyRouteOrder);
}

// Validate and return an independent plan copy. Throws with every error when the plan is invalid.
export function getRoutePlan(route: unknown): RoutePlan {
  const check = validateRoutePlan(route);
  if (!check.ok) throw new Error(`Invalid route plan: ${check.errors.join(' ')}`);
  const valid = route as Route;
  return {
    id: valid.id,
    name: valid.name,
    transport: valid.transport,
    groupId: valid.groupId,
    orders: copyRouteOrders(valid.orders),
  };
}

// Build a new valid route plan. Order ids missing from the input come from allocateId.
export function createRoutePlan(input: NewRoutePlanInput, allocateId?: () => number): RoutePlan {
  if (!isRecord(input)) throw new Error('Invalid route plan: Route plan input must be an object.');
  const baseCheck = validateRoutePlan({
    id: input.id,
    name: input.name,
    transport: input.transport,
    groupId: input.groupId ?? null,
    orders: [],
  });
  if (!baseCheck.ok) throw new Error(`Invalid route plan: ${baseCheck.errors.join(' ')}`);
  const rawOrders: readonly OrderInput[] = input.orders ?? [];
  if (!Array.isArray(rawOrders)) throw new Error('Invalid route plan: Route orders must be a list.');

  const orders: RouteOrder[] = [];
  const seen = new Set<number>();
  rawOrders.forEach((raw: OrderInput, index: number) => {
    if (!isRecord(raw)) throw new Error(`Invalid route plan: Order ${index} must be an object.`);
    let id = raw.id;
    if (id === undefined) {
      if (typeof allocateId !== 'function') {
        throw new Error('Invalid route plan: Adding an order needs an id allocator.');
      }
      id = allocateId();
    }
    const candidate = orderFromInput(raw, id);
    const errors = validateOrder(candidate, `Order ${index}`);
    if (isPositiveInt(id)) {
      if (seen.has(id)) errors.push(`Duplicate order id ${id}.`);
      seen.add(id);
    }
    if (errors.length > 0) throw new Error(`Invalid route plan: ${errors.join(' ')}`);
    orders.push(copyRouteOrder(candidate as unknown as RouteOrder));
  });

  return {
    id: input.id,
    name: input.name,
    transport: input.transport,
    groupId: input.groupId ?? null,
    orders,
  };
}

// --- Plan edits (each returns a new plan and leaves the input plan unchanged) ---

// Add one stop call at index, or append it when index is omitted. Missing order ids come from
// allocateId. Refuses duplicate ids, bad fields and out of range indexes.
export function addPlanOrder(
  plan: unknown,
  order: OrderInput,
  index?: number,
  allocateId?: () => number,
): PlanEditResult {
  const check = validateRoutePlan(plan);
  if (!check.ok) return { ok: false, errors: check.errors };
  const current = getRoutePlan(plan);
  const errors: string[] = [];
  const at = index === undefined ? current.orders.length : index;
  if (!isInt(at) || at < 0 || at > current.orders.length) {
    errors.push(`Order index ${describe(index)} is out of range.`);
  }
  if (!isRecord(order)) return { ok: false, errors: [...errors, 'Order input must be an object.'] };
  const hasAllocator = typeof allocateId === 'function';
  let id = order.id;
  if (id === undefined) {
    if (!hasAllocator) errors.push('Adding an order needs an id allocator.');
    else id = allocateId();
  }
  const candidate = orderFromInput(order, id);
  for (const error of validateOrder(candidate, 'Order')) {
    // Only a missing allocator function suppresses the id error; a bad allocator result fails.
    if (id === undefined && !hasAllocator && error === 'Order id must be a positive integer.') continue;
    errors.push(error);
  }
  if (isPositiveInt(id) && current.orders.some((existing) => existing.id === id)) {
    errors.push(`Duplicate order id ${id}.`);
  }
  if (errors.length > 0) return { ok: false, errors };
  const orders = current.orders.map(copyRouteOrder);
  orders.splice(at, 0, copyRouteOrder(candidate as unknown as RouteOrder));
  return { ok: true, plan: { ...current, orders } };
}

// Remove the stop call at index.
export function removePlanOrder(plan: unknown, index: number): PlanEditResult {
  const check = validateRoutePlan(plan);
  if (!check.ok) return { ok: false, errors: check.errors };
  const current = getRoutePlan(plan);
  if (!isInt(index) || index < 0 || index >= current.orders.length) {
    return { ok: false, errors: [`Order index ${describe(index)} is out of range.`] };
  }
  const orders = current.orders.filter((_, i) => i !== index).map(copyRouteOrder);
  return { ok: true, plan: { ...current, orders } };
}

// Move the stop call at fromIndex to toIndex. Both indexes are positions in the orders list.
export function movePlanOrder(plan: unknown, fromIndex: number, toIndex: number): PlanEditResult {
  const check = validateRoutePlan(plan);
  if (!check.ok) return { ok: false, errors: check.errors };
  const current = getRoutePlan(plan);
  const last = current.orders.length - 1;
  const errors: string[] = [];
  if (!isInt(fromIndex) || fromIndex < 0 || fromIndex > last) {
    errors.push(`Order fromIndex ${describe(fromIndex)} is out of range.`);
  }
  if (!isInt(toIndex) || toIndex < 0 || toIndex > last) {
    errors.push(`Order toIndex ${describe(toIndex)} is out of range.`);
  }
  if (errors.length > 0) return { ok: false, errors };
  const orders = current.orders.map(copyRouteOrder);
  const [moved] = orders.splice(fromIndex, 1);
  orders.splice(toIndex, 0, moved);
  return { ok: true, plan: { ...current, orders } };
}

// Fields a plan order patch may change. The order id stays stable across edits.
export const PLAN_ORDER_PATCH_FIELDS = [
  'stopId',
  'tile',
  'target',
  'load',
  'status',
  'ghostTicks',
  'waitTicks',
  'cargoId',
] as const;

// Update the order at index with a patch. The merged order must pass the order rules.
export function updatePlanOrder(plan: unknown, index: number, patch: unknown): PlanEditResult {
  const check = validateRoutePlan(plan);
  if (!check.ok) return { ok: false, errors: check.errors };
  const current = getRoutePlan(plan);
  const errors: string[] = [];
  if (!isInt(index) || index < 0 || index >= current.orders.length) {
    errors.push(`Order index ${describe(index)} is out of range.`);
  }
  if (!isRecord(patch)) {
    errors.push('Order patch must be an object.');
  } else {
    const keys = Object.keys(patch);
    if (keys.length === 0) errors.push('Order patch needs at least one field.');
    for (const key of keys) {
      if (!(PLAN_ORDER_PATCH_FIELDS as readonly string[]).includes(key)) {
        errors.push(`Order patch has unknown field ${key}.`);
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const merged = { ...current.orders[index], ...(patch as Record<string, unknown>) };
  const mergedErrors = validateOrder(merged, 'Order');
  if (mergedErrors.length > 0) return { ok: false, errors: mergedErrors };
  const updated = copyRouteOrder(merged as unknown as RouteOrder);
  const orders = current.orders.map((order, i) => (i === index ? updated : copyRouteOrder(order)));
  return { ok: true, plan: { ...current, orders } };
}

// --- Group shared orders and effective plans ---

// The group that owns a route, or null when the route has no group or the group is missing.
export function findRouteGroup(route: Route, groups: readonly RouteGroup[] = []): RouteGroup | null {
  if (!route || route.groupId === null || route.groupId === undefined) return null;
  return groups.find((group) => group.id === route.groupId) ?? null;
}

// The shared order list a vehicle on this route follows: the group's sharedOrders when the group
// has them, otherwise the route's own orders. Returns copies.
export function getEffectiveOrders(route: Route, groups: readonly RouteGroup[] = []): RouteOrder[] {
  const group = findRouteGroup(route, groups);
  if (group && Array.isArray(group.sharedOrders) && group.sharedOrders !== null) {
    return copyRouteOrders(group.sharedOrders);
  }
  return copyRouteOrders(route.orders);
}

// Effective orders for one vehicle: a group the vehicle belongs to and that has sharedOrders
// replaces the route group and the route plan. Falls back to the route's effective orders.
export function getEffectiveOrdersForVehicle(
  route: Route,
  vehicle: { readonly groupId: GroupId | null },
  groups: readonly RouteGroup[] = [],
): RouteOrder[] {
  const groupId = vehicle && vehicle.groupId !== undefined ? vehicle.groupId : null;
  const group = groupId === null ? null : (groups.find((entry) => entry.id === groupId) ?? null);
  if (group && Array.isArray(group.sharedOrders) && group.sharedOrders !== null) {
    return copyRouteOrders(group.sharedOrders);
  }
  return getEffectiveOrders(route, groups);
}

// The effective plan a vehicle on this route follows. Group shared orders replace the route's
// own orders; the route plan itself is never changed. Throws on an invalid plan or shared list.
export function getEffectivePlan(route: unknown, groups: readonly RouteGroup[] = []): RoutePlan {
  const plan = getRoutePlan(route);
  const group = findRouteGroup(route as Route, groups);
  if (group && group.sharedOrders !== null) {
    if (!Array.isArray(group.sharedOrders)) {
      throw new Error('Invalid route plan: Shared orders must be a list.');
    }
    const candidate: RoutePlan = { ...plan, orders: copyRouteOrders(group.sharedOrders) };
    const check = validateRoutePlan(candidate);
    if (!check.ok) throw new Error(`Invalid route plan: ${check.errors.join(' ')}`);
    return candidate;
  }
  return plan;
}

// Share one order list across a group. The group gets copies of the orders; pass null to stop
// sharing and let each route use its own orders again.
export function setGroupSharedOrders(
  group: RouteGroup,
  orders: readonly RouteOrder[] | null,
): RouteGroup {
  if (!isRecord(group)) throw new TypeError('Route group must be an object.');
  const sharedOrders = orders === null ? null : copyRouteOrders(orders);
  return { ...group, sharedOrders };
}

// --- Order progression helpers ---

export function findOrderIndexById(orders: readonly Pick<RouteOrder, 'id'>[], orderId: number): number {
  return orders.findIndex((order) => order.id === orderId);
}

// Find the next order whose status is not 'invalid'. Scans forward from start and wraps.
// includeStart true checks start first; false checks start last, after a full lap.
export function nextValidOrderIndex(
  orders: readonly Pick<RouteOrder, 'status'>[],
  start: number,
  includeStart = true,
): number {
  const n = orders.length;
  if (n === 0) return -1;
  let origin = Number.isInteger(start) ? start : 0;
  let checkStart = includeStart;
  if (origin < 0) {
    origin = 0;
    checkStart = true;
  }
  const firstStep = checkStart ? 0 : 1;
  const endStep = checkStart ? n : n + 1;
  for (let step = firstStep; step < endStep; step++) {
    const idx = (((origin + step) % n) + n) % n;
    if (orders[idx].status !== 'invalid') return idx;
  }
  return -1;
}

// Remap a vehicle's current order index after the shared plan changed from previousOrders to
// nextOrders. The vehicle keeps following the same order id when it still exists. When its
// current order was removed or became invalid, it moves to the next valid order starting at its
// old position and wrapping. Returns -1 when no valid order is left.
export function reconcileOrderIndex(
  previousOrders: readonly RouteOrder[],
  nextOrders: readonly RouteOrder[],
  currentOrder: number,
): number {
  if (nextOrders.length === 0) return -1;
  const current =
    currentOrder >= 0 && currentOrder < previousOrders.length ? previousOrders[currentOrder] : null;
  if (!current) return nextValidOrderIndex(nextOrders, 0, true);
  const sameIndex = findOrderIndexById(nextOrders, current.id);
  if (sameIndex !== -1) {
    if (nextOrders[sameIndex].status !== 'invalid') return sameIndex;
    return nextValidOrderIndex(nextOrders, sameIndex, false);
  }
  // The current order was removed: continue from the order now at its old position.
  const start = Math.min(Math.max(currentOrder, 0), nextOrders.length - 1);
  return nextValidOrderIndex(nextOrders, start, true);
}

// Count down the grace ticks of ghost orders on a live shared plan. When ghostTicks reaches 0 the
// order becomes invalid. This mutates the given orders and returns how many became invalid.
export function advanceGhostTimers(orders: RouteOrder[], ticks = 1): number {
  if (!Array.isArray(orders)) throw new TypeError('Orders must be a list.');
  if (!isInt(ticks) || ticks < 0) {
    throw new RangeError('Ghost timer ticks must be a non-negative integer.');
  }
  let expired = 0;
  for (const order of orders) {
    if (order.status !== 'ghost') continue;
    order.ghostTicks = Math.max(0, order.ghostTicks - ticks);
    if (order.ghostTicks === 0) {
      order.status = 'invalid';
      expired++;
    }
  }
  return expired;
}

// --- Route conditional orders (FLT-030) ---

// The conditional-order program attached to a live route, or null when none is set or the
// stored value is not a valid program. The program is plain JSON data on the route object,
// so it round-trips through the game save with the route; invalid or corrupt data reads as
// null. FLT-030 resolves it in the live order flow (state machine) when a vehicle advances
// order and FLT-034 authors it in the order editor.
export function getRouteConditionalOrders(route: Route): ConditionalOrderProgram | null {
  if (!isRecord(route)) return null;
  const raw = (route as unknown as Record<string, unknown>).conditionalOrders;
  if (raw === undefined || raw === null) return null;
  const parsed = readSavedConditionalProgram(raw);
  return parsed.ok ? parsed.program : null;
}

export type RouteConditionalResult =
  | { ok: true; program: ConditionalOrderProgram | null }
  | { ok: false; errors: string[] };

// Validate and attach a conditional-order program to a live route. `orders` is the route's own
// order list and the program orderCount always mirrors its length. A null program, or a valid
// program with no rules, clears the route's conditional orders.
export function setRouteConditionalOrders(
  route: Route,
  orders: readonly RouteOrder[],
  rawProgram: unknown,
): RouteConditionalResult {
  if (!isRecord(route)) return { ok: false, errors: ['Route must be an object.'] };
  const target = route as unknown as Record<string, unknown>;
  if (!Array.isArray(orders)) return { ok: false, errors: ['Route orders must be a list.'] };
  if (rawProgram === null || rawProgram === undefined) {
    delete target.conditionalOrders;
    return { ok: true, program: null };
  }
  const raw = isRecord(rawProgram) ? { ...rawProgram, orderCount: orders.length } : rawProgram;
  const parsed = readSavedConditionalProgram(raw);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  if (parsed.program.rules.length === 0) {
    delete target.conditionalOrders;
    return { ok: true, program: null };
  }
  target.conditionalOrders = parsed.program;
  return { ok: true, program: parsed.program };
}

// Keep a route's conditional rules aligned after its order list changed. A rule follows the
// order it was attached to (matched by order id); rules whose order was removed are dropped.
// Numeric targets follow their order too and fall back to 'next' when that order was removed.
// Returns null when no rule survives or the rebuilt program is not valid.
export function reconcileRouteConditionalOrders(
  program: ConditionalOrderProgram | null,
  previousOrders: readonly RouteOrder[],
  nextOrders: readonly RouteOrder[],
): ConditionalOrderProgram | null {
  if (program === null || !Array.isArray(previousOrders) || !Array.isArray(nextOrders)) return null;
  if (nextOrders.length === 0) return null;
  const nextIndexById = new Map<number, number>();
  nextOrders.forEach((order, index) => nextIndexById.set(order.id, index));
  const rules: ConditionalOrderRule[] = [];
  const used = new Set<number>();
  for (const rule of program.rules) {
    const previousOrder = previousOrders[rule.orderIndex];
    const nextIndex = previousOrder ? nextIndexById.get(previousOrder.id) : undefined;
    if (nextIndex === undefined || used.has(nextIndex)) continue;
    used.add(nextIndex);
    rules.push({
      id: rule.id,
      orderIndex: nextIndex,
      branches: rule.branches.map((branch) => ({
        when: branch.when.map((condition) => ({ ...condition })),
        target: remapConditionalTarget(branch.target, previousOrders, nextIndexById),
      })),
      otherwise:
        rule.otherwise === null
          ? null
          : remapConditionalTarget(rule.otherwise, previousOrders, nextIndexById),
    });
  }
  if (rules.length === 0) return null;
  const parsed = readSavedConditionalProgram({
    version: 1,
    orderCount: nextOrders.length,
    rules,
    maxHopGuard: program.maxHopGuard,
  });
  return parsed.ok ? parsed.program : null;
}

function remapConditionalTarget(
  target: ConditionalTarget,
  previousOrders: readonly RouteOrder[],
  nextIndexById: ReadonlyMap<number, number>,
): ConditionalTarget {
  if (target === 'next' || target === 'end') return target;
  const previousOrder = previousOrders[target];
  const nextIndex = previousOrder ? nextIndexById.get(previousOrder.id) : undefined;
  return nextIndex === undefined ? 'next' : nextIndex;
}

// --- Internal helpers ---

function orderFromInput(input: OrderInput, id: RouteOrderId | undefined): Record<string, unknown> {
  const raw = input as unknown as Record<string, unknown>;
  const target = raw.target;
  const depot = target === 'depot';
  return {
    id,
    stopId: raw.stopId,
    tile: raw.tile,
    target,
    load: raw.load ?? (depot ? 'noLoad' : 'load'),
    status: raw.status ?? 'active',
    ghostTicks: raw.ghostTicks ?? 0,
    waitTicks: raw.waitTicks ?? 0,
    cargoId: raw.cargoId ?? null,
  };
}

function describe(value: unknown): string {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value;
  return JSON.stringify(value) ?? String(value);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

function isPositiveInt(v: unknown): v is number {
  return isInt(v) && v > 0;
}

function isNonNegInt(v: unknown): v is number {
  return isInt(v) && v >= 0;
}

function isTile(v: unknown): v is { x: number; y: number } {
  return isRecord(v) && isInt(v.x) && isInt(v.y);
}
