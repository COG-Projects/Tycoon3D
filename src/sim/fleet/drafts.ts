import { isTrainLocoType, isTrainWagonType } from '../../data/vehicles/types';
import type { VehicleType } from '../../data/vehicles/types';
import { VEHICLE_REGISTRY, type VehicleRegistry } from '../unlocks/registry';
import { isDepotKind, isTransportKind } from './types';
import type { FleetState, StopKind, TransportKind } from './types';
import { DEPOT_KIND_FOR_TRANSPORT } from './draftTypes';
import type { RouteDraft } from './draftTypes';
import { isOrderLoadRule } from '../routes/types';
import type { OrderLoadRule, Route, RouteOrder } from '../routes/types';
import type { TileCoord } from '../types';
import type { IdSource } from './state';

// Pure draft checks and route creation for trucks, trains, planes and boats.
// Nothing here changes a draft. Only commitRouteDraft changes the FleetState, and only after
// every check passes.

export const STOP_KIND_FOR_TRANSPORT: Readonly<Record<TransportKind, StopKind>> = {
  truck: 'truck_stop',
  train: 'rail_station',
  plane: 'airport',
  boat: 'dock',
};

export interface DraftCheckResult {
  ok: boolean;
  errors: string[];
}

export type RouteCommitResult =
  | { ok: true; route: Route }
  | { ok: false; errors: string[] };

// Check a vehicle draft against the vehicle registry. Train drafts need a locomotive lead type
// and wagon types for the rest of the consist.
export function validateVehicleDraft(
  draft: unknown,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): DraftCheckResult {
  const errors: string[] = [];
  if (!isRecord(draft)) return { ok: false, errors: ['Vehicle draft must be an object.'] };

  if (typeof draft.name !== 'string') errors.push('Vehicle draft name must be a string.');
  if (draft.depotId !== null && !isPositiveInt(draft.depotId)) {
    errors.push('Vehicle draft depotId must be a positive integer or null.');
  }
  if (draft.routeId !== null && !isPositiveInt(draft.routeId)) {
    errors.push('Vehicle draft routeId must be a positive integer or null.');
  }
  if (draft.groupId !== null && !isPositiveInt(draft.groupId)) {
    errors.push('Vehicle draft groupId must be a positive integer or null.');
  }

  const transport = draft.transport;
  if (!isTransportKind(transport)) {
    errors.push(`Unknown vehicle transport: ${String(transport)}.`);
    return { ok: false, errors };
  }

  const typeId = draft.typeId;
  let leadType: VehicleType | null = null;
  if (typeof typeId !== 'string' || typeId.trim().length === 0) {
    errors.push('Vehicle draft typeId must be a non-empty string.');
  } else {
    leadType = registry.byId.get(typeId) ?? null;
    if (!leadType) {
      errors.push(`Unknown vehicle type: ${typeId}.`);
    } else if (leadType.transport !== transport) {
      errors.push(`Vehicle type ${typeId} is a ${leadType.transport}, not a ${transport}.`);
    } else if (transport === 'train' && !isTrainLocoType(leadType)) {
      errors.push(`Train lead type ${typeId} must be a locomotive.`);
    }
  }

  if (transport === 'train') {
    const wagonTypeIds = draft.wagonTypeIds;
    if (!Array.isArray(wagonTypeIds)) {
      errors.push('Train vehicle draft needs a wagonTypeIds list.');
    } else {
      for (const wagonId of wagonTypeIds) {
        if (typeof wagonId !== 'string' || wagonId.trim().length === 0) {
          errors.push('Train wagon type IDs must be non-empty strings.');
          continue;
        }
        const wagonType = registry.byId.get(wagonId);
        if (!wagonType) errors.push(`Unknown wagon type: ${wagonId}.`);
        else if (!isTrainWagonType(wagonType)) errors.push(`Type ${wagonId} is not a wagon.`);
      }
      if (leadType && leadType.transport === 'train' && isTrainLocoType(leadType)) {
        if (wagonTypeIds.length > leadType.maxWagons) {
          errors.push(`Locomotive ${leadType.id} can pull at most ${leadType.maxWagons} wagons.`);
        }
      }
    }
  } else if (draft.wagonTypeIds !== undefined) {
    errors.push('Only train drafts can list wagon type IDs.');
  }

  return { ok: errors.length === 0, errors };
}

export function isValidVehicleDraft(
  draft: unknown,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): boolean {
  return validateVehicleDraft(draft, registry).ok;
}

// Check a depot assignment. New drafts use a depot kind that matches their transport.
// Existing vehicles need a real vehicle in the fleet when a fleet is supplied.
export function validateDepotAssignment(
  assignment: unknown,
  fleet?: FleetState,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): DraftCheckResult {
  const errors: string[] = [];
  if (!isRecord(assignment)) return { ok: false, errors: ['Depot assignment must be an object.'] };

  const transport = assignment.transport;
  const depotKind = assignment.depotKind;
  if (!isTransportKind(transport)) {
    errors.push(`Unknown assignment transport: ${String(transport)}.`);
  } else if (!isDepotKind(depotKind)) {
    errors.push(`Unknown depot kind: ${String(depotKind)}.`);
  } else {
    const expected = DEPOT_KIND_FOR_TRANSPORT[transport];
    if (depotKind !== expected) {
      errors.push(`Depot kind ${depotKind} does not fit transport ${transport}; needs ${expected}.`);
    }
  }

  const depotId = assignment.depotId;
  if (!isPositiveInt(depotId)) errors.push('Depot assignment depotId must be a positive integer.');

  const vehicleId = assignment.vehicleId;
  const vehicleDraft = assignment.vehicleDraft;
  const hasVehicle = vehicleId !== null;
  const hasDraft = vehicleDraft !== null;
  if (hasVehicle === hasDraft) {
    errors.push('Depot assignment needs exactly one of vehicleId or vehicleDraft.');
  }
  if (hasVehicle && !isPositiveInt(vehicleId)) {
    errors.push('Depot assignment vehicleId must be a positive integer or null.');
  }
  if (hasDraft) {
    const draftCheck = validateVehicleDraft(vehicleDraft, registry);
    for (const error of draftCheck.errors) errors.push(`Vehicle draft: ${error}`);
    if (isRecord(vehicleDraft)) {
      if (isTransportKind(transport) && vehicleDraft.transport !== transport) {
        errors.push('Vehicle draft transport must match the assignment transport.');
      }
      if (
        isPositiveInt(depotId) &&
        vehicleDraft.depotId !== null &&
        vehicleDraft.depotId !== depotId
      ) {
        errors.push('Vehicle draft depotId must match the assignment depotId.');
      }
    }
  }

  if (fleet) {
    if (isPositiveInt(depotId)) {
      const depot = fleet.depots.find((d) => d.id === depotId);
      if (!depot) errors.push(`Unknown depot: ${depotId}.`);
      else if (isDepotKind(depotKind) && depot.kind !== depotKind) {
        errors.push(`Depot ${depotId} is a ${depot.kind}, not a ${depotKind}.`);
      }
    }
    if (hasVehicle && isPositiveInt(vehicleId)) {
      const vehicle = fleet.vehicles.find((v) => v.id === vehicleId);
      if (!vehicle) errors.push(`Unknown vehicle: ${vehicleId}.`);
      else if (isTransportKind(transport) && vehicle.transport !== transport) {
        errors.push(`Vehicle ${vehicleId} is a ${vehicle.transport}, not a ${transport}.`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

export function isValidDepotAssignment(
  assignment: unknown,
  fleet?: FleetState,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): boolean {
  return validateDepotAssignment(assignment, fleet, registry).ok;
}

// Check a route draft against the fleet stops and groups.
export function validateRouteDraft(draft: unknown, fleet: FleetState): DraftCheckResult {
  const errors: string[] = [];
  if (!isRecord(draft)) return { ok: false, errors: ['Route draft must be an object.'] };

  if (typeof draft.name !== 'string' || draft.name.trim().length === 0) {
    errors.push('Route draft needs a non-empty name.');
  }

  const transport = draft.transport;
  if (!isTransportKind(transport)) {
    errors.push(`Unknown route transport: ${String(transport)}.`);
  }

  const groupId = draft.groupId;
  if (groupId !== null) {
    if (!isPositiveInt(groupId)) errors.push('Route draft groupId must be a positive integer or null.');
    else if (!fleet.groups.some((g) => g.id === groupId)) errors.push(`Unknown route group: ${groupId}.`);
  }

  const orders = draft.orders;
  if (!Array.isArray(orders)) {
    errors.push('Route draft needs an orders list.');
    return { ok: false, errors };
  }

  const expectedStopKind = isTransportKind(transport) ? STOP_KIND_FOR_TRANSPORT[transport] : null;
  for (let index = 0; index < orders.length; index++) {
    const raw = orders[index];
    const label = `Order ${index}`;
    if (!isRecord(raw)) {
      errors.push(`${label} must be an object.`);
      continue;
    }

    const stopId = raw.stopId;
    const stop = isPositiveInt(stopId) ? (fleet.stops.find((s) => s.id === stopId) ?? null) : null;
    if (!stop) {
      errors.push(`${label} points at unknown stop ${String(stopId)}.`);
    } else {
      if (!isTile(raw.tile)) {
        errors.push(`${label} needs a tile with integer x and y.`);
      } else if (raw.tile.x !== stop.tile.x || raw.tile.y !== stop.tile.y) {
        errors.push(`${label} tile does not match stop ${stop.id}.`);
      }
      if (expectedStopKind && stop.kind !== expectedStopKind) {
        errors.push(`${label} stop ${stop.id} is a ${stop.kind}; transport ${String(transport)} needs ${expectedStopKind}.`);
      }
    }

    const load = raw.load;
    if (!isOrderLoadRule(load)) {
      errors.push(`${label} has unknown load rule ${String(load)}.`);
    } else {
      const waitTicks = raw.waitTicks;
      if (!isNonNegInt(waitTicks)) {
        errors.push(`${label} waitTicks must be a non-negative integer.`);
      } else if (load === 'wait' && waitTicks <= 0) {
        errors.push(`${label} wait order needs positive waitTicks.`);
      } else if (load !== 'wait' && waitTicks !== 0) {
        errors.push(`${label} waitTicks must be 0 unless load is wait.`);
      }

      const cargoId = raw.cargoId;
      if (cargoId !== null && (typeof cargoId !== 'string' || cargoId.trim().length === 0)) {
        errors.push(`${label} cargoId must be a non-empty string or null.`);
      } else if (cargoId !== null && load !== 'load' && load !== 'transfer') {
        errors.push(`${label} cargoId is only allowed on load or transfer orders.`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

export function isValidRouteDraft(draft: unknown, fleet: FleetState): boolean {
  return validateRouteDraft(draft, fleet).ok;
}

// Create a route in the fleet from a valid draft. Route and order IDs come from the caller's
// allocator in route-then-orders order, so repeated runs with the same allocator give the same IDs.
export function commitRouteDraft(
  fleet: FleetState,
  draft: unknown,
  allocateId: IdSource,
): RouteCommitResult {
  if (typeof allocateId !== 'function') throw new Error('commitRouteDraft needs an id allocator.');
  const check = validateRouteDraft(draft, fleet);
  if (!check.ok) return { ok: false, errors: check.errors };

  const valid = draft as RouteDraft;
  const usedIds = collectFleetIds(fleet);
  const takeId = (): number => {
    const id = allocateId();
    if (!isPositiveInt(id)) throw new Error('Id allocator must return a positive integer.');
    if (usedIds.has(id)) throw new Error(`Id ${id} is already used.`);
    usedIds.add(id);
    return id;
  };

  // Allocate every ID before changing the fleet so a bad allocator cannot leave a partial route.
  const routeId = takeId();
  const orders: RouteOrder[] = valid.orders.map((call) => ({
    id: takeId(),
    stopId: call.stopId,
    tile: { x: call.tile.x, y: call.tile.y },
    load: call.load as OrderLoadRule,
    status: 'active',
    ghostTicks: 0,
    waitTicks: call.waitTicks,
    cargoId: call.cargoId,
  }));
  const route: Route = {
    id: routeId,
    name: valid.name,
    transport: valid.transport,
    orders,
    groupId: valid.groupId,
  };

  fleet.routes.push(route);
  if (valid.groupId !== null) {
    const group = fleet.groups.find((g) => g.id === valid.groupId);
    if (group && !group.routeIds.includes(routeId)) group.routeIds.push(routeId);
  }
  return { ok: true, route };
}

function collectFleetIds(fleet: FleetState): Set<number> {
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

function isTile(v: unknown): v is TileCoord {
  return isRecord(v) && isInt(v.x) && isInt(v.y);
}
