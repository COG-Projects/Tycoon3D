import { getEffectiveOrders, getEffectiveOrdersForVehicle, reconcileOrderIndex } from '../routes/plans';
import {
  addSharedOrder,
  cloneOrdersWithNewIds,
  moveSharedOrder,
  removeSharedOrder,
  shareOrders,
  stopSharingOrders,
  updateSharedOrder,
  validateRouteGroup,
} from '../routes/groups';
import type { GroupOrdersEditResult } from '../routes/groups';
import type { Route, RouteGroup, RouteOrder } from '../routes/types';
import type { IdSource } from './state';
import {
  TRANSPORT_KINDS,
  type FleetState,
  type GroupId,
  type RouteId,
  type TransportKind,
  type VehicleId,
  type VehicleState,
} from './types';

// FLT-005 fleet groups: create, rename, color, membership and shared orders over FleetState.
// Plain TypeScript, no Three.js. Membership edits mutate the given FleetState (like addVehicle /
// removeVehicle in state.ts) and keep both sides in sync: group.routeIds lists every member route,
// route.groupId points back, and group.vehicleIds / vehicle.groupId match for vehicles. Lists are
// kept sorted by ID. Each route or vehicle belongs to at most one group; adding a member that is
// in another group moves it.
//
// A group can hold routes and vehicles of different transport kinds (truck, train, plane, boat)
// so one group follows a chain for chain P&L.
//
// Shared orders live on group.sharedOrders. When a group shares orders, member routes and member
// vehicles use that list through plans.ts effective-order helpers. Every shared order edit in
// this module:
//   - validates the group, orders and active order stops,
//   - allocates fresh IDs from the caller's allocator so order IDs stay globally unique,
//   - updates group.sharedOrders and remaps member vehicle order indexes by order ID with
//     reconcileOrderIndex, in ascending vehicle ID order.
// Stopping sharing copies the shared plan into each member route (fresh order IDs per route) so
// routes keep the same stops in the same order after the group stops sharing.

export type GroupActionResult =
  | { ok: true; group: RouteGroup }
  | { ok: false; errors: string[] };

export type GroupReconcileResult =
  | { ok: true; changed: number }
  | { ok: false; errors: string[] };

export interface CreateGroupInput {
  name: string;
  color?: number | null;
  routeIds?: readonly RouteId[];
  vehicleIds?: readonly VehicleId[];
}

// --- Read helpers ---

export function getGroup(fleet: FleetState, groupId: GroupId): RouteGroup | null {
  return fleet.groups.find((group) => group.id === groupId) ?? null;
}

// Member routes in ascending ID order.
export function getGroupRoutes(fleet: FleetState, groupId: GroupId): Route[] {
  const group = getGroup(fleet, groupId);
  if (!group) return [];
  const routes: Route[] = [];
  for (const routeId of sortIds(group.routeIds)) {
    const route = fleet.routes.find((entry) => entry.id === routeId);
    if (route) routes.push(route);
  }
  return routes;
}

// Member vehicles in ascending ID order.
export function getGroupVehicles(fleet: FleetState, groupId: GroupId): VehicleState[] {
  const group = getGroup(fleet, groupId);
  if (!group) return [];
  const vehicles: VehicleState[] = [];
  for (const vehicleId of sortIds(group.vehicleIds)) {
    const vehicle = fleet.vehicles.find((entry) => entry.id === vehicleId);
    if (vehicle) vehicles.push(vehicle);
  }
  return vehicles;
}

// Transport kinds present in a group, in canonical truck, train, plane, boat order. A group can
// hold several kinds for chain P&L. Unknown or empty groups return [].
export function getGroupTransportKinds(fleet: FleetState, groupId: GroupId): TransportKind[] {
  const kinds = new Set<TransportKind>();
  for (const route of getGroupRoutes(fleet, groupId)) kinds.add(route.transport);
  for (const vehicle of getGroupVehicles(fleet, groupId)) kinds.add(vehicle.transport);
  return TRANSPORT_KINDS.filter((kind) => kinds.has(kind));
}

// --- Group lifecycle ---

// Create a group with ID from allocateId. Initial members are checked, moved out of any earlier
// group and attached to the new group. The new group does not share orders yet.
export function createGroup(
  fleet: FleetState,
  input: CreateGroupInput,
  allocateId?: IdSource,
): GroupActionResult {
  if (!isRecord(input)) return failure('Group input must be an object.');
  const errors: string[] = [];
  if (typeof input.name !== 'string' || input.name.trim().length === 0) {
    errors.push('Group name must be a non-empty string.');
  }
  const color: unknown = input.color === undefined ? null : input.color;
  if (color !== null && !isColor(color)) {
    errors.push('Group color must be an integer from 0 to 16777215 or null.');
  }
  const routeIds = readInitialIds(input.routeIds, 'routeIds', errors);
  for (const routeId of routeIds) {
    if (!fleet.routes.some((route) => route.id === routeId)) errors.push(`Unknown route ${routeId}.`);
  }
  const vehicleIds = readInitialIds(input.vehicleIds, 'vehicleIds', errors);
  for (const vehicleId of vehicleIds) {
    if (!fleet.vehicles.some((vehicle) => vehicle.id === vehicleId)) {
      errors.push(`Unknown vehicle ${vehicleId}.`);
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const used = collectUsedIds(fleet);
  const allocated = takeFreshId(allocateId, used, 'Group creation');
  if (!allocated.ok) return allocated;

  const snapshot = captureVehicleOrders(fleet);
  const group: RouteGroup = {
    id: allocated.id,
    name: (input.name as string).trim(),
    routeIds: sortIds(routeIds),
    vehicleIds: sortIds(vehicleIds),
    sharedOrders: null,
    color: color as number | null,
  };
  fleet.groups.push(group);
  attachMembers(fleet, group);
  reconcileCapturedVehicles(fleet, snapshot);
  return { ok: true, group };
}

// Rename a group. The name is stored trimmed and must not be empty.
export function renameGroup(fleet: FleetState, groupId: GroupId, name: string): GroupActionResult {
  const group = getGroup(fleet, groupId);
  if (!group) return failure(`Unknown group ${groupId}.`);
  if (typeof name !== 'string' || name.trim().length === 0) {
    return failure('Group name must be a non-empty string.');
  }
  group.name = name.trim();
  return { ok: true, group };
}

// Set the optional map overlay color (24-bit RGB integer) or null for none.
export function setGroupColor(
  fleet: FleetState,
  groupId: GroupId,
  color: number | null,
): GroupActionResult {
  const group = getGroup(fleet, groupId);
  if (!group) return failure(`Unknown group ${groupId}.`);
  if (color !== null && !isColor(color)) {
    return failure('Group color must be an integer from 0 to 16777215 or null.');
  }
  group.color = color;
  return { ok: true, group };
}

// Remove a group. Its routes and vehicles are detached (groupId null) and stay in the fleet.
// Shared orders on the group are not copied back; edit or stop sharing first to keep them.
export function removeGroup(fleet: FleetState, groupId: GroupId): GroupActionResult {
  const groupIndex = fleet.groups.findIndex((entry) => entry.id === groupId);
  if (groupIndex === -1) return failure(`Unknown group ${groupId}.`);
  const group = fleet.groups[groupIndex];
  const snapshot = captureVehicleOrders(fleet);
  for (const routeId of group.routeIds) {
    const route = fleet.routes.find((entry) => entry.id === routeId);
    if (route && route.groupId === groupId) route.groupId = null;
  }
  for (const vehicleId of group.vehicleIds) {
    const vehicle = fleet.vehicles.find((entry) => entry.id === vehicleId);
    if (vehicle && vehicle.groupId === groupId) vehicle.groupId = null;
  }
  fleet.groups.splice(groupIndex, 1);
  reconcileCapturedVehicles(fleet, snapshot);
  return { ok: true, group };
}

// --- Membership ---

// Add a route (of any transport kind) to a group. If it was in another group it moves here.
// Adding a route that is already a member is a no-op that returns the group.
export function addRouteToGroup(
  fleet: FleetState,
  groupId: GroupId,
  routeId: RouteId,
): GroupActionResult {
  const group = getGroup(fleet, groupId);
  if (!group) return failure(`Unknown group ${groupId}.`);
  const route = fleet.routes.find((entry) => entry.id === routeId);
  if (!route) return failure(`Unknown route ${routeId}.`);
  if (route.groupId === groupId && group.routeIds.includes(routeId)) return { ok: true, group };
  const snapshot = captureVehicleOrders(fleet);
  for (const other of fleet.groups) {
    if (other.id !== groupId && other.routeIds.includes(routeId)) {
      other.routeIds = sortIds(other.routeIds.filter((id) => id !== routeId));
    }
  }
  if (!group.routeIds.includes(routeId)) group.routeIds = sortIds([...group.routeIds, routeId]);
  route.groupId = groupId;
  reconcileCapturedVehicles(fleet, snapshot);
  return { ok: true, group };
}

// Remove a route from a group. Its route.groupId becomes null when it pointed at this group.
export function removeRouteFromGroup(
  fleet: FleetState,
  groupId: GroupId,
  routeId: RouteId,
): GroupActionResult {
  const group = getGroup(fleet, groupId);
  if (!group) return failure(`Unknown group ${groupId}.`);
  const route = fleet.routes.find((entry) => entry.id === routeId);
  if (!route) return failure(`Unknown route ${routeId}.`);
  if (!group.routeIds.includes(routeId)) {
    return failure(`Route ${routeId} is not in group ${groupId}.`);
  }
  const snapshot = captureVehicleOrders(fleet);
  group.routeIds = sortIds(group.routeIds.filter((id) => id !== routeId));
  if (route.groupId === groupId) route.groupId = null;
  reconcileCapturedVehicles(fleet, snapshot);
  return { ok: true, group };
}

// Add a vehicle (truck, train, plane or boat) to a group. If it was in another group it moves
// here. Adding a vehicle that is already a member is a no-op that returns the group.
export function addVehicleToGroup(
  fleet: FleetState,
  groupId: GroupId,
  vehicleId: VehicleId,
): GroupActionResult {
  const group = getGroup(fleet, groupId);
  if (!group) return failure(`Unknown group ${groupId}.`);
  const vehicle = fleet.vehicles.find((entry) => entry.id === vehicleId);
  if (!vehicle) return failure(`Unknown vehicle ${vehicleId}.`);
  if (vehicle.groupId === groupId && group.vehicleIds.includes(vehicleId)) {
    return { ok: true, group };
  }
  const snapshot = captureVehicleOrders(fleet);
  for (const other of fleet.groups) {
    if (other.id !== groupId && other.vehicleIds.includes(vehicleId)) {
      other.vehicleIds = sortIds(other.vehicleIds.filter((id) => id !== vehicleId));
    }
  }
  if (!group.vehicleIds.includes(vehicleId)) {
    group.vehicleIds = sortIds([...group.vehicleIds, vehicleId]);
  }
  vehicle.groupId = groupId;
  reconcileCapturedVehicles(fleet, snapshot);
  return { ok: true, group };
}

// Remove a vehicle from a group. Its vehicle.groupId becomes null when it pointed at this group.
export function removeVehicleFromGroup(
  fleet: FleetState,
  groupId: GroupId,
  vehicleId: VehicleId,
): GroupActionResult {
  const group = getGroup(fleet, groupId);
  if (!group) return failure(`Unknown group ${groupId}.`);
  const vehicle = fleet.vehicles.find((entry) => entry.id === vehicleId);
  if (!vehicle) return failure(`Unknown vehicle ${vehicleId}.`);
  if (!group.vehicleIds.includes(vehicleId)) {
    return failure(`Vehicle ${vehicleId} is not in group ${groupId}.`);
  }
  const snapshot = captureVehicleOrders(fleet);
  group.vehicleIds = sortIds(group.vehicleIds.filter((id) => id !== vehicleId));
  if (vehicle.groupId === groupId) vehicle.groupId = null;
  reconcileCapturedVehicles(fleet, snapshot);
  return { ok: true, group };
}

// --- Shared orders ---

// Start sharing orders on a group from an explicit order list (for example copies of a route's
// orders). Each order gets a fresh ID from allocateId; fields and order sequence are kept. Active
// order stops must exist in fleet.stops. Fails if the group already shares orders.
export function shareGroupOrders(
  fleet: FleetState,
  groupId: GroupId,
  sourceOrders: unknown,
  allocateId?: IdSource,
): GroupActionResult {
  const groupIndex = fleet.groups.findIndex((entry) => entry.id === groupId);
  if (groupIndex === -1) return failure(`Unknown group ${groupId}.`);
  const group = fleet.groups[groupIndex];
  const check = validateRouteGroup(group);
  if (!check.ok) return { ok: false, errors: check.errors };
  if (group.sharedOrders !== null) return failure('Group already shares orders.');

  const used = collectUsedIds(fleet);
  const guarded = guardedIdSource(allocateId, used, 'Sharing orders');
  const result = shareOrders(group, sourceOrders, guarded);
  if (!result.ok) return result;
  const shared = result.group.sharedOrders;
  if (shared === null) return failure('Group shared orders are missing.');
  const stopErrors = unknownStopErrors(fleet, shared);
  if (stopErrors.length > 0) return { ok: false, errors: stopErrors };

  const snapshot = captureVehicleOrders(fleet);
  fleet.groups[groupIndex] = result.group;
  reconcileCapturedVehicles(fleet, snapshot);
  return { ok: true, group: result.group };
}

// Start sharing orders on a group from the effective orders of one route. Convenience wrapper
// around shareGroupOrders with fresh IDs.
export function shareGroupOrdersFromRoute(
  fleet: FleetState,
  groupId: GroupId,
  routeId: RouteId,
  allocateId?: IdSource,
): GroupActionResult {
  if (!getGroup(fleet, groupId)) return failure(`Unknown group ${groupId}.`);
  const route = fleet.routes.find((entry) => entry.id === routeId);
  if (!route) return failure(`Unknown route ${routeId}.`);
  const sourceOrders = getEffectiveOrders(route, fleet.groups);
  return shareGroupOrders(fleet, groupId, sourceOrders, allocateId);
}

// Stop sharing orders. The shared plan is copied into every member route and into the route of
// every member vehicle (fresh order IDs per route, same order sequence) so they keep the plan
// after group.sharedOrders becomes null. Routes owned by another group that still shares orders
// are left alone. Fails without changes if the allocator cannot supply fresh IDs. Stopping a
// group that does not share orders is a no-op that returns the group.
export function stopGroupSharing(
  fleet: FleetState,
  groupId: GroupId,
  allocateId?: IdSource,
): GroupActionResult {
  const groupIndex = fleet.groups.findIndex((entry) => entry.id === groupId);
  if (groupIndex === -1) return failure(`Unknown group ${groupId}.`);
  const group = fleet.groups[groupIndex];
  const check = validateRouteGroup(group);
  if (!check.ok) return { ok: false, errors: check.errors };
  if (group.sharedOrders === null) return { ok: true, group };
  const shared = group.sharedOrders;

  const otherSharing = new Set<number>();
  fleet.groups.forEach((entry, index) => {
    if (index !== groupIndex && entry.sharedOrders !== null) otherSharing.add(entry.id);
  });
  const targetIds = new Set<number>();
  for (const routeId of group.routeIds) {
    if (fleet.routes.some((route) => route.id === routeId)) targetIds.add(routeId);
  }
  for (const vehicleId of group.vehicleIds) {
    const vehicle = fleet.vehicles.find((entry) => entry.id === vehicleId);
    if (vehicle && vehicle.routeId !== null && fleet.routes.some((route) => route.id === vehicle.routeId)) {
      targetIds.add(vehicle.routeId);
    }
  }
  const copyTargets = sortIds([...targetIds])
    .map((routeId) => fleet.routes.find((route) => route.id === routeId) as Route)
    .filter(
      (route) =>
        !(route.groupId !== null && route.groupId !== group.id && otherSharing.has(route.groupId)),
    );

  const snapshot = captureVehicleOrders(fleet);
  const copies = new Map<number, RouteOrder[]>();
  if (copyTargets.length > 0 && shared.length > 0) {
    const copyUsed = new Set(collectUsedIds(fleet));
    const guarded = guardedIdSource(allocateId, copyUsed, 'Stopping shared orders');
    for (const route of copyTargets) {
      const copy = cloneOrdersWithNewIds(shared, guarded, copyUsed);
      if (!copy.ok) return { ok: false, errors: copy.errors };
      copies.set(route.id, copy.orders);
    }
  } else {
    for (const route of copyTargets) copies.set(route.id, []);
  }

  const stopped = stopSharingOrders(group);
  if (!stopped.ok) return stopped;
  for (const route of copyTargets) {
    const orders = copies.get(route.id);
    if (orders !== undefined) route.orders = orders;
  }
  fleet.groups[groupIndex] = stopped.group;
  reconcileCapturedVehicles(fleet, snapshot);
  return { ok: true, group: stopped.group };
}

// Add a stop call to the shared order list. Missing order IDs come from allocateId; new IDs
// must not collide with any ID in the fleet. Active order stops must exist in fleet.stops.
export function addGroupOrder(
  fleet: FleetState,
  groupId: GroupId,
  input: unknown,
  index?: number,
  allocateId?: IdSource,
): GroupActionResult {
  const group = getGroup(fleet, groupId);
  if (!group) return failure(`Unknown group ${groupId}.`);
  const check = validateRouteGroup(group);
  if (!check.ok) return { ok: false, errors: check.errors };
  if (group.sharedOrders === null) return failure('Group does not share orders.');

  let candidate: unknown = input;
  if (isRecord(input) && input.id === undefined) {
    const used = collectUsedIds(fleet);
    const allocated = takeFreshId(allocateId, used, 'Adding an order');
    if (!allocated.ok) return allocated;
    candidate = { ...input, id: allocated.id };
  } else if (isRecord(input) && input.id !== undefined) {
    const id = input.id;
    if (typeof id === 'number') {
      const used = collectUsedIds(fleet);
      // Let the shared order validation report a repeated shared order ID itself.
      if (group.sharedOrders.some((order) => order.id === id)) used.delete(id);
      if (used.has(id)) return failure(`Id ${id} is already used.`);
    }
  }
  return applyGroupOrderEdit(fleet, groupId, (current) =>
    addSharedOrder(current, candidate, index),
  );
}

// Remove the shared order at index and remap member vehicle order indexes.
export function removeGroupOrder(
  fleet: FleetState,
  groupId: GroupId,
  index: number,
): GroupActionResult {
  return applyGroupOrderEdit(fleet, groupId, (group) => removeSharedOrder(group, index));
}

// Move the shared order from fromIndex to toIndex and remap member vehicle order indexes.
export function moveGroupOrder(
  fleet: FleetState,
  groupId: GroupId,
  fromIndex: number,
  toIndex: number,
): GroupActionResult {
  return applyGroupOrderEdit(fleet, groupId, (group) =>
    moveSharedOrder(group, fromIndex, toIndex),
  );
}

// Patch the shared order at index (order ID stays the same) and remap member vehicle order
// indexes. The resulting active order stop must exist in fleet.stops.
export function updateGroupOrder(
  fleet: FleetState,
  groupId: GroupId,
  index: number,
  patch: unknown,
): GroupActionResult {
  return applyGroupOrderEdit(fleet, groupId, (group) => updateSharedOrder(group, index, patch));
}

// Remap member vehicle order indexes after the group's shared list changed from previousOrders
// to the live effective orders. Vehicles are handled in ascending ID order. A vehicle keeps its
// current order ID when it still exists and valid; otherwise it moves to the next valid order
// from its old position (see reconcileOrderIndex in plans.ts). Use this when the group was edited
// through the pure helpers in routes/groups.ts instead of the edit functions above.
export function reconcileGroupVehicles(
  fleet: FleetState,
  groupId: GroupId,
  previousOrders: readonly RouteOrder[],
): GroupReconcileResult {
  const group = getGroup(fleet, groupId);
  if (!group) return failure(`Unknown group ${groupId}.`);
  if (!Array.isArray(previousOrders)) return failure('Previous orders must be a list.');
  let changed = 0;
  const vehicles = fleet.vehicles.slice().sort((a, b) => a.id - b.id);
  for (const vehicle of vehicles) {
    if (vehicle.routeId === null) continue;
    const route = fleet.routes.find((entry) => entry.id === vehicle.routeId);
    if (!route) continue;
    if (vehicle.groupId !== groupId && route.groupId !== groupId) continue;
    const nextOrders = getEffectiveOrdersForVehicle(route, vehicle, fleet.groups);
    const nextIndex = reconcileOrderIndex(previousOrders, nextOrders, vehicle.currentOrder);
    if (vehicle.currentOrder !== nextIndex) {
      vehicle.currentOrder = nextIndex;
      changed++;
    }
  }
  return { ok: true, changed };
}

// --- Internal helpers ---

function applyGroupOrderEdit(
  fleet: FleetState,
  groupId: GroupId,
  edit: (group: RouteGroup) => GroupOrdersEditResult,
): GroupActionResult {
  const groupIndex = fleet.groups.findIndex((entry) => entry.id === groupId);
  if (groupIndex === -1) return failure(`Unknown group ${groupId}.`);
  const group = fleet.groups[groupIndex];
  const result = edit(group);
  if (!result.ok) return result;
  if (result.group.sharedOrders !== null) {
    const stopErrors = unknownStopErrors(fleet, result.group.sharedOrders);
    if (stopErrors.length > 0) return { ok: false, errors: stopErrors };
  }
  const snapshot = captureVehicleOrders(fleet);
  fleet.groups[groupIndex] = result.group;
  reconcileCapturedVehicles(fleet, snapshot);
  return { ok: true, group: result.group };
}

// Attach a newly created group's members, moving them out of any earlier group first.
function attachMembers(fleet: FleetState, group: RouteGroup): void {
  for (const routeId of sortIds(group.routeIds)) {
    for (const other of fleet.groups) {
      if (other.id !== group.id && other.routeIds.includes(routeId)) {
        other.routeIds = sortIds(other.routeIds.filter((id) => id !== routeId));
      }
    }
    const route = fleet.routes.find((entry) => entry.id === routeId);
    if (route) route.groupId = group.id;
  }
  for (const vehicleId of sortIds(group.vehicleIds)) {
    for (const other of fleet.groups) {
      if (other.id !== group.id && other.vehicleIds.includes(vehicleId)) {
        other.vehicleIds = sortIds(other.vehicleIds.filter((id) => id !== vehicleId));
      }
    }
    const vehicle = fleet.vehicles.find((entry) => entry.id === vehicleId);
    if (vehicle) vehicle.groupId = group.id;
  }
}

interface VehicleOrdersSnapshot {
  readonly vehicle: VehicleState;
  readonly route: Route;
  readonly orders: RouteOrder[];
}

// Snapshot every routed vehicle's effective order list before a group change so its current
// order index can be remapped after the change.
function captureVehicleOrders(fleet: FleetState): VehicleOrdersSnapshot[] {
  const snapshot: VehicleOrdersSnapshot[] = [];
  for (const vehicle of fleet.vehicles) {
    if (vehicle.routeId === null) continue;
    const route = fleet.routes.find((entry) => entry.id === vehicle.routeId);
    if (!route) continue;
    snapshot.push({
      vehicle,
      route,
      orders: getEffectiveOrdersForVehicle(route, vehicle, fleet.groups),
    });
  }
  return snapshot.sort((a, b) => a.vehicle.id - b.vehicle.id);
}

// Remap current order indexes after the group data changed. Returns how many vehicles changed.
function reconcileCapturedVehicles(
  fleet: FleetState,
  snapshot: readonly VehicleOrdersSnapshot[],
): number {
  let changed = 0;
  for (const entry of snapshot) {
    if (entry.vehicle.routeId !== entry.route.id) continue;
    const nextOrders = getEffectiveOrdersForVehicle(entry.route, entry.vehicle, fleet.groups);
    const nextIndex = reconcileOrderIndex(entry.orders, nextOrders, entry.vehicle.currentOrder);
    if (entry.vehicle.currentOrder !== nextIndex) {
      entry.vehicle.currentOrder = nextIndex;
      changed++;
    }
  }
  return changed;
}

// Active orders must point at a stop in the fleet, matching validateFleetState.
function unknownStopErrors(fleet: FleetState, orders: readonly RouteOrder[]): string[] {
  const stopIds = new Set((Array.isArray(fleet.stops) ? fleet.stops : []).map((stop) => stop.id));
  const errors: string[] = [];
  for (const order of orders) {
    if (order.status === 'active' && !stopIds.has(order.stopId)) {
      errors.push(`Order ${order.id} points at unknown stop ${order.stopId}.`);
    }
  }
  return errors;
}

function collectUsedIds(fleet: FleetState): Set<number> {
  const ids = new Set<number>();
  for (const vehicle of fleet.vehicles) {
    ids.add(vehicle.id);
    for (const unit of vehicle.units) ids.add(unit.id);
  }
  for (const route of fleet.routes) {
    ids.add(route.id);
    for (const order of route.orders) ids.add(order.id);
  }
  for (const group of fleet.groups) {
    ids.add(group.id);
    if (group.sharedOrders !== null) {
      for (const order of group.sharedOrders) ids.add(order.id);
    }
  }
  for (const stop of fleet.stops) ids.add(stop.id);
  for (const depot of fleet.depots) ids.add(depot.id);
  for (const lot of fleet.cargoLots) ids.add(lot.id);
  return ids;
}

function takeFreshId(
  allocateId: IdSource | undefined,
  used: Set<number>,
  what: string,
): { ok: true; id: number } | { ok: false; errors: string[] } {
  if (typeof allocateId !== 'function') {
    return { ok: false, errors: [`${what} needs an id allocator.`] };
  }
  let id: unknown;
  try {
    id = allocateId();
  } catch (error) {
    return { ok: false, errors: [error instanceof Error ? error.message : 'Id allocator failed.'] };
  }
  if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
    return { ok: false, errors: ['Id allocator must return a positive integer.'] };
  }
  if (used.has(id)) return { ok: false, errors: [`Id ${id} is already used.`] };
  used.add(id);
  return { ok: true, id };
}

// Allocator that records each new ID in usedIds and throws on problems; cloneOrdersWithNewIds
// turns the thrown message into a result error so partial edits never touch the fleet.
function guardedIdSource(
  allocateId: IdSource | undefined,
  used: Set<number>,
  what: string,
): () => number {
  return () => {
    const next = takeFreshId(allocateId, used, what);
    if (!next.ok) throw new Error(next.errors[0]);
    return next.id;
  };
}

function readInitialIds(raw: unknown, label: string, errors: string[]): number[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    errors.push(`Group ${label} must be a list.`);
    return [];
  }
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const id of raw) {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
      errors.push(`Group ${label} must contain positive integer ids.`);
      continue;
    }
    if (seen.has(id)) {
      errors.push(`Group ${label} has duplicate id ${id}.`);
      continue;
    }
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function sortIds(ids: readonly number[]): number[] {
  return ids.slice().sort((a, b) => a - b);
}

function failure(message: string): { ok: false; errors: string[] } {
  return { ok: false, errors: [message] };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isColor(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffff;
}
