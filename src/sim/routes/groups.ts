import {
  addPlanOrder,
  copyRouteOrder,
  copyRouteOrders,
  movePlanOrder,
  removePlanOrder,
  updatePlanOrder,
  validateRouteOrder,
  validateRoutePlan,
} from './plans';
import type { OrderInput, PlanCheckResult, PlanEditResult, RoutePlan } from './plans';
import type { RouteGroup, RouteOrder } from './types';

// FLT-005 route group data and shared order plans. Plain TypeScript, no Three.js. Pure helpers:
// every operation returns a new group and never changes the input group or its orders.
//
// A group holds route IDs and vehicle IDs of any transport kinds (truck, train, plane, boat),
// so one group can follow a chain such as "Grain to Bread". When group.sharedOrders is not null,
// member routes and member vehicles follow that list instead of the route's own orders (see
// getEffectiveOrders / getEffectiveOrdersForVehicle in plans.ts). Editing the shared list here
// and storing the returned group in FleetState updates every member on the next effective-order
// lookup; fleet/groups.ts also remaps member vehicle order indexes deterministically.
//
// Shared orders copied from a route get fresh order IDs from the caller's allocator so they do
// not collide with the source route's order IDs or with another group's shared order list.

export interface GroupOrdersResult {
  ok: boolean;
  errors: string[];
}

export type GroupOrdersEditResult =
  | { ok: true; group: RouteGroup }
  | { ok: false; errors: string[] };

export type SharedOrdersCopyResult =
  | { ok: true; orders: RouteOrder[] }
  | { ok: false; errors: string[] };

// Check a complete group: id, name, member ID lists, color and shared orders.
export function validateRouteGroup(group: unknown): PlanCheckResult {
  const errors: string[] = [];
  if (!isRecord(group)) return { ok: false, errors: ['Route group must be an object.'] };
  if (!isPositiveInt(group.id)) errors.push('Route group id must be a positive integer.');
  if (typeof group.name !== 'string' || group.name.trim().length === 0) {
    errors.push('Route group name must be a non-empty string.');
  }
  validateMemberIds(group.routeIds, 'Route group routeIds', errors);
  validateMemberIds(group.vehicleIds, 'Route group vehicleIds', errors);
  if (group.color !== null && !isColor(group.color)) {
    errors.push('Route group color must be an integer from 0 to 16777215 or null.');
  }
  if (group.sharedOrders !== null) {
    if (!Array.isArray(group.sharedOrders)) {
      errors.push('Route group sharedOrders must be a list or null.');
    } else {
      const seen = new Set<number>();
      group.sharedOrders.forEach((raw: unknown, index: number) => {
        if (!isRecord(raw)) {
          errors.push(`Shared order ${index} must be an object.`);
          return;
        }
        for (const error of validateRouteOrder(raw)) errors.push(`Shared order ${index}: ${error}`);
        if (isPositiveInt(raw.id)) {
          if (seen.has(raw.id)) errors.push(`Duplicate shared order id ${raw.id}.`);
          seen.add(raw.id);
        }
      });
    }
  }
  return { ok: errors.length === 0, errors };
}

export function isValidRouteGroup(group: unknown): boolean {
  return validateRouteGroup(group).ok;
}

// Independent copy of a group with copied member ID lists and copied shared orders.
export function copyRouteGroup(group: RouteGroup): RouteGroup {
  return {
    id: group.id,
    name: group.name,
    routeIds: [...group.routeIds],
    vehicleIds: [...group.vehicleIds],
    sharedOrders: group.sharedOrders === null ? null : copyRouteOrders(group.sharedOrders),
    color: group.color,
  };
}

// Copies of the shared order list, or null when the group does not share orders.
export function getSharedOrders(group: RouteGroup): RouteOrder[] | null {
  return group.sharedOrders === null ? null : copyRouteOrders(group.sharedOrders);
}

// IDs of the shared orders, or an empty list when the group does not share orders.
export function collectSharedOrderIds(group: RouteGroup): number[] {
  return group.sharedOrders === null ? [] : group.sharedOrders.map((order) => order.id);
}

// Validate a list of orders and copy them with fresh IDs from allocateId. The source order IDs
// and reservedIds are never returned. Stops on the first allocator problem and returns errors;
// no input is changed.
export function cloneOrdersWithNewIds(
  orders: unknown,
  allocateId: ((() => number) | undefined),
  reservedIds: ReadonlySet<number> = new Set(),
): SharedOrdersCopyResult {
  if (!Array.isArray(orders)) return { ok: false, errors: ['Orders must be a list.'] };
  const errors: string[] = [];
  orders.forEach((raw: unknown, index: number) => {
    for (const error of validateRouteOrder(raw)) errors.push(`Shared order ${index}: ${error}`);
  });
  if (errors.length > 0) return { ok: false, errors };
  if (typeof allocateId !== 'function') {
    return { ok: false, errors: ['Copying orders needs an id allocator.'] };
  }

  const source = orders as RouteOrder[];
  const used = new Set<number>(reservedIds);
  for (const order of source) used.add(order.id);
  const copied: RouteOrder[] = [];
  for (const order of source) {
    let value: unknown;
    try {
      value = allocateId();
    } catch (error) {
      return {
        ok: false,
        errors: [error instanceof Error ? error.message : 'Id allocator failed while copying orders.'],
      };
    }
    if (!isPositiveInt(value)) {
      return { ok: false, errors: ['Id allocator must return a positive integer.'] };
    }
    if (used.has(value)) {
      return { ok: false, errors: [`Id allocator returned an id already in use: ${value}.`] };
    }
    used.add(value);
    const copy = copyRouteOrder(order);
    copy.id = value;
    copied.push(copy);
  }
  return { ok: true, orders: copied };
}

// Start sharing orders on a group. Source orders are validated and copied with fresh IDs in
// source order. Fails when the group already shares orders or when the allocator is missing or
// returns an invalid, source, or repeated id.
export function shareOrders(
  group: unknown,
  sourceOrders: unknown,
  allocateId?: () => number,
): GroupOrdersEditResult {
  const check = validateRouteGroup(group);
  if (!check.ok) return { ok: false, errors: check.errors };
  const valid = group as RouteGroup;
  if (valid.sharedOrders !== null) {
    return { ok: false, errors: ['Group already shares orders.'] };
  }
  const copied = cloneOrdersWithNewIds(sourceOrders, allocateId);
  if (!copied.ok) return copied;
  return { ok: true, group: copyRouteGroup({ ...valid, sharedOrders: copied.orders }) };
}

// Stop sharing orders on a group. Returns a new group with sharedOrders null; the input group
// and its copy of the shared list stay unchanged. Stopping a group that already shares nothing
// returns a copy unchanged.
export function stopSharingOrders(group: unknown): GroupOrdersEditResult {
  const check = validateRouteGroup(group);
  if (!check.ok) return { ok: false, errors: check.errors };
  const valid = group as RouteGroup;
  return { ok: true, group: copyRouteGroup({ ...valid, sharedOrders: null }) };
}

// Add one stop call to the shared order list at index, or append it when index is omitted.
// A missing order id comes from allocateId; an explicit id must not repeat an existing one.
export function addSharedOrder(
  group: unknown,
  input: unknown,
  index?: number,
  allocateId?: () => number,
): GroupOrdersEditResult {
  let allocate: (() => number) | undefined;
  if (typeof allocateId === 'function') {
    allocate = () => {
      try {
        const value = allocateId();
        return typeof value === 'number' ? value : Number.NaN;
      } catch {
        return Number.NaN;
      }
    };
  }
  return editSharedOrders(group, (plan) =>
    addPlanOrder(plan, input as OrderInput, index, allocate),
  );
}

// Remove the shared order at index.
export function removeSharedOrder(group: unknown, index: number): GroupOrdersEditResult {
  return editSharedOrders(group, (plan) => removePlanOrder(plan, index));
}

// Move the shared order at fromIndex to toIndex.
export function moveSharedOrder(
  group: unknown,
  fromIndex: number,
  toIndex: number,
): GroupOrdersEditResult {
  return editSharedOrders(group, (plan) => movePlanOrder(plan, fromIndex, toIndex));
}

// Update the shared order at index with a patch. The order id stays the same; the merged order
// must pass the order rules.
export function updateSharedOrder(
  group: unknown,
  index: number,
  patch: unknown,
): GroupOrdersEditResult {
  return editSharedOrders(group, (plan) => updatePlanOrder(plan, index, patch));
}

// --- Internal helpers ---

function editSharedOrders(
  group: unknown,
  edit: (plan: RoutePlan) => PlanEditResult,
): GroupOrdersEditResult {
  const check = validateRouteGroup(group);
  if (!check.ok) return { ok: false, errors: check.errors };
  const valid = group as RouteGroup;
  if (valid.sharedOrders === null) {
    return { ok: false, errors: ['Group does not share orders.'] };
  }
  const plan = groupOrderPlan(valid);
  const planCheck = validateRoutePlan(plan);
  if (!planCheck.ok) return { ok: false, errors: planCheck.errors };
  const result = edit(plan);
  if (!result.ok) return { ok: false, errors: result.errors };
  return {
    ok: true,
    group: copyRouteGroup({ ...valid, sharedOrders: copyRouteOrders(result.plan.orders) }),
  };
}

function groupOrderPlan(group: RouteGroup): RoutePlan {
  return {
    id: group.id,
    name: group.name,
    // The transport kind only fills the route plan shape; shared orders do not depend on it.
    transport: 'truck',
    groupId: null,
    orders: copyRouteOrders(group.sharedOrders ?? []),
  };
}

function validateMemberIds(raw: unknown, label: string, errors: string[]): void {
  if (!Array.isArray(raw)) {
    errors.push(`${label} must be a list.`);
    return;
  }
  const seen = new Set<number>();
  for (const id of raw) {
    if (!isPositiveInt(id)) {
      errors.push(`${label} must contain positive integer ids.`);
      continue;
    }
    if (seen.has(id)) {
      errors.push(`${label} has duplicate id ${id}.`);
      continue;
    }
    seen.add(id);
  }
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

function isColor(v: unknown): v is number {
  return isInt(v) && v >= 0 && v <= 0xffffff;
}
