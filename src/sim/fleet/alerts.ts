import { CARGO_BY_ID } from '../../data/cargo/catalog';
import type { AirportClass, VehicleType } from '../../data/vehicles/types';
import { AIRPORT_CLASSES, isPlaneVehicleType, isBoatVehicleType, isTrainWagonType } from '../../data/vehicles/types';
import { FLEET_VEHICLE_REGISTRY } from './actions';
import { ORDER_RULE_INFO, isKnownOrderRule } from './orders';
import { BREAKDOWN_ALERT } from './service';
import { canCarryCargoClass, getHillRating } from './stats';
import type { VehicleRegistry } from '../unlocks/registry';
import { getEffectiveOrdersForVehicle, nextValidOrderIndex } from '../routes/plans';
import type { Route, RouteGroup, RouteOrder } from '../routes/types';
import {
  replanVehicle,
  setVehicleOrderIndex,
  type MachineStore,
  type StateMachineOptions,
  type StateMachineWorld,
  type StopInfo,
} from './stateMachine';
import { TRANSPORT_KINDS } from './types';
import type { FleetState, StopId, TransportKind, VehicleState } from './types';

// FLT-012 fleet alerts and stuck-vehicle recovery. Plain TypeScript, no Three.js.
// Alert detection is pure and read-only. Recovery actions call the FLT-003 state machine
// helpers (replan, skip, release) and never change vehicle units, so cargo stays on board.
// Alerts group by cause, route and stop (design section 10.4), for example
// "3 vehicles on Route 7 wait at Stop A".

// --- Alert kinds and fixes ---

export const FLEET_ALERT_KINDS = [
  'no_route',
  'broken_path',
  'full_stop',
  'no_compatible_cargo',
  'idle',
  'mode_range',
  'mode_airport',
  'mode_draft',
  'mode_hill',
  'mode_wagon',
  'low_condition',
  'breakdown',
] as const;
export type FleetAlertKind = (typeof FLEET_ALERT_KINDS)[number];

export const FLEET_ALERT_LABELS: Readonly<Record<FleetAlertKind, string>> = {
  no_route: 'Needs a route',
  broken_path: 'Broken path',
  full_stop: 'Stop is full',
  no_compatible_cargo: 'No compatible cargo',
  idle: 'Idle',
  mode_range: 'Out of range',
  mode_airport: 'Airport too small',
  mode_draft: 'Draft too deep',
  mode_hill: 'Hill too steep',
  mode_wagon: 'Wagon fit',
  low_condition: 'Low condition',
  breakdown: 'Breakdown',
};

export const ALERT_RECOVERY_ACTIONS = ['replan', 'skip', 'release'] as const;
export type AlertRecoveryAction = (typeof ALERT_RECOVERY_ACTIONS)[number];

export function isAlertRecoveryAction(value: unknown): value is AlertRecoveryAction {
  return typeof value === 'string' && (ALERT_RECOVERY_ACTIONS as readonly string[]).includes(value);
}

export type AlertFixAction =
  | AlertRecoveryAction
  | 'change_order_rule'
  | 'add_wagon'
  | 'send_to_depot'
  | 'sell'
  | 'assign_route';

export interface AlertFix {
  readonly id: string;
  readonly label: string;
  readonly action: AlertFixAction;
  // True when this agent can run the fix with recoverVehicle / recoverVehicles.
  readonly automatic: boolean;
}

function recoveryFix(action: AlertRecoveryAction): AlertFix {
  if (action === 'replan') return { id: 'replan', label: 'Replan', action, automatic: true };
  if (action === 'skip') return { id: 'skip', label: 'Skip stop', action, automatic: true };
  return { id: 'release', label: 'Release vehicle', action, automatic: true };
}

const FIX_EDIT_ORDERS: AlertFix = {
  id: 'change_order_rule',
  label: 'Change order rule',
  action: 'change_order_rule',
  automatic: false,
};
const FIX_ADD_WAGON: AlertFix = { id: 'add_wagon', label: 'Add wagon', action: 'add_wagon', automatic: false };
const FIX_SERVICE: AlertFix = {
  id: 'send_to_depot',
  label: 'Send to depot',
  action: 'send_to_depot',
  automatic: false,
};
const FIX_ASSIGN_ROUTE: AlertFix = {
  id: 'assign_route',
  label: 'Reassign route',
  action: 'assign_route',
  automatic: false,
};

// --- Input types ---

// Stop data the fleet mode rules read. All mode fields are optional: a stop without mode data
// skips those checks instead of reporting a false alert.
export interface AlertStopInfo extends StopInfo {
  readonly name?: string;
  // Airport size class the stop supports. Compared with the plane's minAirport.
  readonly airportClass?: AirportClass;
  // Water depth at the stop approach: 0 shore, 1 coastal, 2 deep. Compared with the ship draft.
  readonly depth?: number;
  // Steepest climb grade on the leg into this stop, in grade points.
  readonly maxGrade?: number;
  // Cargo units waiting at the stop, by cargo ID.
  readonly cargoWaiting?: Readonly<Record<string, number>>;
  // Cargo store size in units and units currently held. Full when stored >= capacity.
  readonly storageCapacity?: number;
  readonly storedUnits?: number;
}

export interface FleetAlertSource {
  readonly vehicles: readonly VehicleState[];
  readonly routes: readonly Route[];
  readonly groups?: readonly RouteGroup[];
  readonly stops?: readonly AlertStopInfo[];
  // Vehicle registry for mode stats and cargo classes. Default: FLEET_VEHICLE_REGISTRY.
  readonly registry?: VehicleRegistry;
  // Units with condition below this value get a low_condition alert. Default 0.3.
  readonly lowConditionThreshold?: number;
}

export interface FleetAlert {
  readonly id: string;
  readonly kind: FleetAlertKind;
  readonly vehicleId: number;
  readonly vehicleName: string;
  readonly transport: TransportKind;
  readonly routeId: number | null;
  readonly routeName: string;
  readonly stopId: number | null;
  readonly stopName: string;
  readonly orderId: number | null;
  readonly orderIndex: number;
  readonly message: string;
  readonly fixes: readonly AlertFix[];
}

export interface FleetAlertGroup {
  readonly id: string;
  readonly kind: FleetAlertKind;
  readonly label: string;
  readonly title: string;
  readonly routeId: number | null;
  readonly routeName: string;
  readonly stopId: number | null;
  readonly stopName: string;
  readonly vehicleIds: readonly number[];
  readonly count: number;
  readonly messages: readonly string[];
  readonly fixes: readonly AlertFix[];
}

export interface FleetAlertReport {
  readonly alerts: readonly FleetAlert[];
  readonly groups: readonly FleetAlertGroup[];
  readonly byVehicle: ReadonlyMap<number, readonly FleetAlert[]>;
  readonly counts: Readonly<Record<FleetAlertKind, number>>;
}

// --- Alert detection ---

interface AlertDraft {
  kind: FleetAlertKind;
  vehicleId: number;
  stopId: number | null;
  orderId: number | null;
  orderIndex: number;
  message: string;
  fixes: readonly AlertFix[];
}

function emptyCounts(): Record<FleetAlertKind, number> {
  const counts = {} as Record<FleetAlertKind, number>;
  for (const kind of FLEET_ALERT_KINDS) counts[kind] = 0;
  return counts;
}

function stopLabel(stop: AlertStopInfo | null, stopId: StopId | null): string {
  if (stop !== null) return stop.name && stop.name.trim().length > 0 ? stop.name : `Stop ${stop.id}`;
  return stopId !== null ? `stop ${stopId}` : 'the stop';
}

function routeDisplay(name: string): string {
  return name.trim().startsWith('Route ') ? name : `Route ${name}`;
}

function getType(registry: VehicleRegistry, typeId: string): VehicleType | null {
  return registry.byId.get(typeId) ?? FLEET_VEHICLE_REGISTRY.byId.get(typeId) ?? null;
}

function unitTypes(vehicle: VehicleState, registry: VehicleRegistry): VehicleType[] {
  const types: VehicleType[] = [];
  for (const unit of vehicle.units) {
    const type = getType(registry, unit.typeId);
    if (type) types.push(type);
  }
  return types;
}

function cargoClassIndex(cargoId: string): string | null {
  return CARGO_BY_ID.get(cargoId)?.cargoClass ?? null;
}

function unitCanCarry(unitType: VehicleType, cargoId: string): boolean {
  const cargoClass = cargoClassIndex(cargoId);
  if (cargoClass === null) return false;
  return canCarryCargoClass(unitType, cargoClass as Parameters<typeof canCarryCargoClass>[1]);
}

function waitingEntries(stop: AlertStopInfo, filter: string | null): Array<{ cargoId: string; amount: number }> {
  const source = stop.cargoWaiting;
  if (!source) return [];
  const out: Array<{ cargoId: string; amount: number }> = [];
  for (const [cargoId, raw] of Object.entries(source)) {
    if (filter !== null && cargoId !== filter) continue;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) out.push({ cargoId, amount: Math.floor(raw) });
  }
  return out;
}

function hasAnyWaiting(stop: AlertStopInfo): boolean {
  const source = stop.cargoWaiting;
  if (!source) return false;
  return Object.values(source).some((raw) => typeof raw === 'number' && raw > 0);
}

function currentOrderFor(
  orders: readonly RouteOrder[],
  vehicle: VehicleState,
  machineOrderId: number | null | undefined,
): number {
  if (orders.length === 0) return -1;
  if (typeof machineOrderId === 'number') {
    const byId = orders.findIndex((order) => order.id === machineOrderId);
    if (byId !== -1 && orders[byId].status !== 'invalid') return byId;
  }
  const stored = vehicle.currentOrder;
  if (Number.isInteger(stored) && stored >= 0 && stored < orders.length && orders[stored].status !== 'invalid') {
    return stored;
  }
  return nextValidOrderIndex(orders, 0, true);
}

function legDistance(orders: readonly RouteOrder[], index: number): number {
  if (index < 0 || orders.length < 2) return 0;
  const from = orders[(index - 1 + orders.length) % orders.length].tile;
  const to = orders[index].tile;
  return Math.hypot(to.x - from.x, to.y - from.y);
}

function roundDistance(value: number): number {
  return Math.round(value * 100) / 100;
}

function detectVehicleAlerts(
  vehicle: VehicleState,
  source: FleetAlertSource,
  registry: VehicleRegistry,
  groups: readonly RouteGroup[],
  stops: readonly AlertStopInfo[],
  machineOrderId: number | null | undefined,
  threshold: number,
): AlertDraft[] {
  const drafts: AlertDraft[] = [];
  const add = (
    kind: FleetAlertKind,
    message: string,
    fixes: readonly AlertFix[],
    stopId: number | null = null,
    orderId: number | null = null,
    orderIndex = -1,
  ): void => {
    drafts.push({ kind, vehicleId: vehicle.id, stopId, orderId, orderIndex, message, fixes });
  };

  // Sold vehicles leave the fleet and never alert.
  if (vehicle.status === 'sold') return drafts;

  // Low condition is checked before the other status filters so paused vehicles still show it.
  let lowUnit: { typeId: string; condition: number } | null = null;
  for (const unit of vehicle.units) {
    if (!Number.isFinite(unit.condition)) continue;
    if (unit.condition < threshold && (lowUnit === null || unit.condition < lowUnit.condition)) {
      lowUnit = { typeId: unit.typeId, condition: unit.condition };
    }
  }
  if (lowUnit !== null) {
    const pct = Math.round(Math.max(0, lowUnit.condition) * 100);
    add('low_condition', `Unit ${lowUnit.typeId} condition is low (${pct}%).`, [FIX_SERVICE]);
  }

  // Breakdowns are flagged by the reliability incident and cleared by depot service or recovery.
  if (vehicle.alert === BREAKDOWN_ALERT) {
    add('breakdown', BREAKDOWN_ALERT, [recoveryFix('skip'), FIX_SERVICE]);
  }

  if (
    vehicle.status === 'paused' ||
    vehicle.status === 'servicing' ||
    vehicle.status === 'queued'
  ) {
    return drafts;
  }

  // No route assigned: idle alert with an assign fix.
  if (vehicle.routeId === null) {
    add('idle', 'No route assigned.', [FIX_ASSIGN_ROUTE]);
    return drafts;
  }

  const route = source.routes.find((entry) => entry.id === vehicle.routeId) ?? null;
  if (route === null) {
    add('no_route', `Route ${vehicle.routeId} is missing.`, [recoveryFix('release')]);
    return drafts;
  }
  if (route.transport !== vehicle.transport) {
    add(
      'no_route',
      `Route ${route.name} is a ${route.transport} route, not a ${vehicle.transport} route.`,
      [FIX_ASSIGN_ROUTE, recoveryFix('release')],
    );
    return drafts;
  }

  const orders = getEffectiveOrdersForVehicle(route, vehicle, groups);
  if (orders.length === 0) {
    add('no_route', `Route ${route.name} has no orders.`, [FIX_EDIT_ORDERS, recoveryFix('release')]);
    return drafts;
  }

  const index = currentOrderFor(orders, vehicle, machineOrderId);
  if (index === -1) {
    add(
      'no_route',
      'All orders are invalid. Remove them or add a new stop.',
      [FIX_EDIT_ORDERS, recoveryFix('release')],
      null,
      null,
    );
    return drafts;
  }

  const order = orders[index];
  const stop = stops.find((entry) => entry.id === order.stopId) ?? null;
  const stopName = stopLabel(stop, order.stopId);
  const stopId = order.stopId;
  const orderId = order.id;
  const orderIndex = index;

  // Broken paths and ghost or missing stops.
  if (vehicle.status === 'waitingForRoute') {
    add(
      'broken_path',
      vehicle.alert && vehicle.alert.trim().length > 0 ? vehicle.alert : `Waiting for a route to ${stopName}.`,
      [recoveryFix('replan'), recoveryFix('skip')],
      stopId,
      orderId,
      orderIndex,
    );
  } else if (order.status === 'ghost') {
    add(
      'broken_path',
      `Stop removed at (${order.tile.x},${order.tile.y}). Waiting for it to be rebuilt.`,
      [recoveryFix('replan'), recoveryFix('skip')],
      stopId,
      orderId,
      orderIndex,
    );
  } else if (stop === null) {
    add(
      'broken_path',
      `Stop missing at (${order.tile.x},${order.tile.y}). Waiting for a stop.`,
      [recoveryFix('replan'), recoveryFix('skip')],
      stopId,
      orderId,
      orderIndex,
    );
  } else if (stop.active === false) {
    add(
      'broken_path',
      `Stop ${stop.id} is not connected. Waiting for it to open.`,
      [recoveryFix('replan'), recoveryFix('skip')],
      stopId,
      orderId,
      orderIndex,
    );
  } else if (vehicle.status === 'idle') {
    add(
      'idle',
      vehicle.alert && vehicle.alert.trim().length > 0 ? vehicle.alert : `Vehicle is idle on ${routeDisplay(route.name)}.`,
      [recoveryFix('replan'), recoveryFix('release')],
      stopId,
      orderId,
      orderIndex,
    );
  }

  if (stop === null) return drafts;

  // Full stop: the stop store cannot take more cargo.
  if (
    typeof stop.storageCapacity === 'number' &&
    Number.isFinite(stop.storageCapacity) &&
    stop.storageCapacity > 0 &&
    typeof stop.storedUnits === 'number' &&
    Number.isFinite(stop.storedUnits) &&
    stop.storedUnits >= stop.storageCapacity
  ) {
    add(
      'full_stop',
      `${stopName} is full (${Math.floor(stop.storedUnits)}/${Math.floor(stop.storageCapacity)} units).`,
      [recoveryFix('skip'), FIX_EDIT_ORDERS],
      stopId,
      orderId,
      orderIndex,
    );
  }

  const ruleInfo = isKnownOrderRule(order.load) ? ORDER_RULE_INFO[order.load] : null;
  const types = unitTypes(vehicle, registry);

  // Cargo compatibility and full load checks.
  if (ruleInfo !== null && ruleInfo.loadsCargo) {
    const filter = ruleInfo.allowsCargoFilter && typeof order.cargoId === 'string' ? order.cargoId : null;
    const entries = waitingEntries(stop, filter);
    const anyWaiting = hasAnyWaiting(stop);
    const anyCompatible = entries.some((entry) => types.some((type) => unitCanCarry(type, entry.cargoId)));

    if (entries.length > 0 && !anyCompatible) {
      if (vehicle.transport === 'train') {
        add(
          'mode_wagon',
          `No wagon can carry cargo waiting at ${stopName}.`,
          [FIX_ADD_WAGON, FIX_EDIT_ORDERS],
          stopId,
          orderId,
          orderIndex,
        );
      } else {
        add(
          'no_compatible_cargo',
          order.load === 'full'
            ? `No compatible cargo at ${stopName} to fill the vehicle.`
            : `No compatible cargo at ${stopName} for this vehicle.`,
          [FIX_EDIT_ORDERS, recoveryFix('skip')],
          stopId,
          orderId,
          orderIndex,
        );
      }
    } else if (entries.length === 0 && filter !== null && anyWaiting) {
      add(
        'no_compatible_cargo',
        `No ${filter} cargo waiting at ${stopName}.`,
        [FIX_EDIT_ORDERS, recoveryFix('skip')],
        stopId,
        orderId,
        orderIndex,
      );
    } else if (order.load === 'full' && !anyCompatible) {
      add(
        'no_compatible_cargo',
        `No compatible cargo at ${stopName} to fill the vehicle.`,
        [FIX_EDIT_ORDERS, recoveryFix('skip')],
        stopId,
        orderId,
        orderIndex,
      );
    }
  }

  // Mode alerts. Each one reads the optional mode data on the stop and the vehicle registry.
  const leadType = getType(registry, vehicle.typeId);
  if (leadType !== null) {
    if (vehicle.transport === 'plane' && isPlaneVehicleType(leadType)) {
      const distance = legDistance(orders, index);
      if (distance > 0 && distance > leadType.range + 1e-9) {
        add(
          'mode_range',
          `Plane range ${leadType.range} is too short for the ${roundDistance(distance)}-tile leg to ${stopName}.`,
          [FIX_ASSIGN_ROUTE, recoveryFix('skip')],
          stopId,
          orderId,
          orderIndex,
        );
      }
      if (stop.airportClass !== undefined) {
        const need = AIRPORT_CLASSES.indexOf(leadType.minAirport);
        const have = AIRPORT_CLASSES.indexOf(stop.airportClass);
        if (have >= 0 && need > have) {
          add(
            'mode_airport',
            `Airport ${stopName} (${stop.airportClass}) is too small for ${leadType.name} (needs ${leadType.minAirport}).`,
            [recoveryFix('skip'), FIX_ASSIGN_ROUTE],
            stopId,
            orderId,
            orderIndex,
          );
        }
      }
    }

    if (vehicle.transport === 'boat' && isBoatVehicleType(leadType) && typeof stop.depth === 'number' && Number.isFinite(stop.depth)) {
      if (leadType.draft > stop.depth) {
        add(
          'mode_draft',
          `Ship draft ${leadType.draft} is too deep for ${stopName} (depth ${stop.depth}).`,
          [recoveryFix('skip'), FIX_ASSIGN_ROUTE],
          stopId,
          orderId,
          orderIndex,
        );
      }
    }

    if (vehicle.transport === 'truck' || vehicle.transport === 'train') {
      const hill = getHillRating(leadType);
      if (hill !== null && typeof stop.maxGrade === 'number' && Number.isFinite(stop.maxGrade) && stop.maxGrade > hill) {
        add(
          'mode_hill',
          `Hill grade ${stop.maxGrade} is too steep for ${leadType.name} (rating ${hill}).`,
          [recoveryFix('skip'), FIX_ASSIGN_ROUTE],
          stopId,
          orderId,
          orderIndex,
        );
      }
    }
  }

  // Train wagon fit: lead must be a locomotive, trailing units must be wagons, and a loading
  // route needs at least one wagon.
  if (vehicle.transport === 'train' && vehicle.units.length > 0) {
    const lead = getType(registry, vehicle.units[0].typeId);
    if (lead !== null && (lead.transport !== 'train' || lead.role !== 'loco')) {
      add(
        'mode_wagon',
        `Lead unit ${vehicle.units[0].typeId} is not a locomotive.`,
        [FIX_EDIT_ORDERS, FIX_ADD_WAGON],
        stopId,
        orderId,
        orderIndex,
      );
    }
    let badTrailer: string | null = null;
    for (let i = 1; i < vehicle.units.length; i++) {
      const type = getType(registry, vehicle.units[i].typeId);
      if (type === null || !isTrainWagonType(type)) {
        badTrailer = vehicle.units[i].typeId;
        break;
      }
    }
    if (badTrailer !== null) {
      add(
        'mode_wagon',
        `Unit ${badTrailer} is not a wagon.`,
        [FIX_ADD_WAGON, FIX_EDIT_ORDERS],
        stopId,
        orderId,
        orderIndex,
      );
    } else if (vehicle.units.length < 2) {
      const loadsSomething = orders.some((entry) => {
        if (entry.status === 'invalid') return false;
        return isKnownOrderRule(entry.load) && ORDER_RULE_INFO[entry.load].loadsCargo;
      });
      if (loadsSomething) {
        add(
          'mode_wagon',
          'Train has no wagons to carry cargo.',
          [FIX_ADD_WAGON, FIX_EDIT_ORDERS],
          stopId,
          orderId,
          orderIndex,
        );
      }
    }
  }

  return drafts;
}

export function buildFleetAlerts(source: FleetAlertSource): FleetAlertReport {
  if (!isRecord(source)) throw new TypeError('buildFleetAlerts needs an alert source.');
  if (!Array.isArray(source.vehicles)) throw new TypeError('Alert source needs a vehicles list.');
  if (!Array.isArray(source.routes)) throw new TypeError('Alert source needs a routes list.');
  if (source.groups !== undefined && !Array.isArray(source.groups)) {
    throw new TypeError('Alert source groups must be a list.');
  }
  if (source.stops !== undefined && !Array.isArray(source.stops)) {
    throw new TypeError('Alert source stops must be a list.');
  }
  const threshold = source.lowConditionThreshold === undefined ? 0.3 : source.lowConditionThreshold;
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new RangeError('Low condition threshold must be a number from 0 to 1.');
  }
  const registry = source.registry ?? FLEET_VEHICLE_REGISTRY;
  if (!isRecord(registry) || !(registry.byId instanceof Map)) {
    throw new TypeError('Alert source registry must be a vehicle registry.');
  }
  const groups = source.groups ?? [];
  const stops = (source.stops ?? []) as readonly AlertStopInfo[];

  // Optional machine data is not part of the source: the vehicle's stored order index is used.
  const alerts: FleetAlert[] = [];
  const counts = emptyCounts();
  const byVehicle = new Map<number, FleetAlert[]>();
  const routeById = new Map<number, Route>();
  for (const route of source.routes) routeById.set(route.id, route);
  const stopById = new Map<number, AlertStopInfo>();
  for (const stop of stops) stopById.set(stop.id, stop);

  for (const vehicle of source.vehicles) {
    const drafts = detectVehicleAlerts(vehicle, source, registry, groups, stops, undefined, threshold);
    for (const draft of drafts) {
      const route = vehicle.routeId !== null ? routeById.get(vehicle.routeId) ?? null : null;
      const stop = draft.stopId !== null ? stopById.get(draft.stopId) ?? null : null;
      const alert: FleetAlert = {
        id: `${draft.kind}:${vehicle.id}:${draft.stopId ?? '-'}:${draft.orderId ?? '-'}`,
        kind: draft.kind,
        vehicleId: vehicle.id,
        vehicleName: vehicle.name,
        transport: vehicle.transport,
        routeId: route !== null ? route.id : null,
        routeName: route !== null ? route.name : '',
        stopId: draft.stopId,
        stopName: stop !== null ? stopLabel(stop, draft.stopId) : draft.stopId !== null ? `Stop ${draft.stopId}` : '',
        orderId: draft.orderId,
        orderIndex: draft.orderIndex,
        message: draft.message,
        fixes: [...draft.fixes],
      };
      alerts.push(alert);
      counts[alert.kind] += 1;
      const list = byVehicle.get(vehicle.id);
      if (list) list.push(alert);
      else byVehicle.set(vehicle.id, [alert]);
    }
  }

  const groupsOut = groupAlerts(alerts);
  return { alerts, groups: groupsOut, byVehicle, counts };
}

// --- Grouping ---

const GROUP_CAUSES: Readonly<Record<FleetAlertKind, (count: number, routeName: string, stopName: string) => string>> = {
  no_route: (n, route) => `${n} vehicle${n === 1 ? '' : 's'}${route ? ` on ${route}` : ''} need${n === 1 ? 's' : ''} a route`,
  broken_path: (n, route, stop) =>
    `${n} vehicle${n === 1 ? '' : 's'}${route ? ` on ${route}` : ''} wait${n === 1 ? 's' : ''} at ${stop || 'a missing stop'}`,
  full_stop: (n, route, stop) => `${n} vehicle${n === 1 ? '' : 's'} on ${route}: ${stop} is full`,
  no_compatible_cargo: (n, route, stop) =>
    `${n} vehicle${n === 1 ? ' has' : 's have'} no compatible cargo at ${stop}${route ? ` on ${route}` : ''}`,
  idle: (n, route) => `${n} vehicle${n === 1 ? ' is' : 's are'} idle${route ? ` on ${route}` : ''}`,
  mode_range: (n, route, stop) => `${n} plane${n === 1 ? '' : 's'} on ${route} out of range for ${stop}`,
  mode_airport: (n, route, stop) => `${n} plane${n === 1 ? '' : 's'} on ${route}: airport too small at ${stop}`,
  mode_draft: (n, route, stop) => `${n} ship${n === 1 ? '' : 's'} on ${route}: draft too deep for ${stop}`,
  mode_hill: (n, route, stop) => `${n} vehicle${n === 1 ? '' : 's'} on ${route}: hill too steep at ${stop}`,
  mode_wagon: (n, route, stop) => `${n} train${n === 1 ? '' : 's'} on ${route}: wagon fit${stop ? ` at ${stop}` : ''}`,
  low_condition: (n, route) => `${n} vehicle${n === 1 ? ' needs' : 's need'} service${route ? ` on ${route}` : ''}`,
  breakdown: (n, route) =>
    `${n} vehicle${n === 1 ? ' is' : 's are'} broken down${route ? ` on ${route}` : ''}`,
};

function groupAlerts(alerts: readonly FleetAlert[]): FleetAlertGroup[] {
  const map = new Map<string, FleetAlert[]>();
  for (const alert of alerts) {
    const key = `${alert.kind}:${alert.routeId ?? '-'}:${alert.stopId ?? '-'}`;
    const list = map.get(key);
    if (list) list.push(alert);
    else map.set(key, [alert]);
  }
  const out: FleetAlertGroup[] = [];
  for (const [key, members] of map) {
    const first = members[0];
    const vehicleIds: number[] = [];
    const seen = new Set<number>();
    const messages: string[] = [];
    for (const member of members) {
      if (!seen.has(member.vehicleId)) {
        seen.add(member.vehicleId);
        vehicleIds.push(member.vehicleId);
      }
      if (!messages.includes(member.message)) messages.push(member.message);
    }
    const fixes: AlertFix[] = [];
    for (const member of members) {
      for (const fix of member.fixes) {
        if (fixes.length >= 2) break;
        if (!fixes.some((entry) => entry.action === fix.action)) fixes.push(fix);
      }
      if (fixes.length >= 2) break;
    }
    const count = vehicleIds.length;
    const titleFor = GROUP_CAUSES[first.kind];
    out.push({
      id: key,
      kind: first.kind,
      label: FLEET_ALERT_LABELS[first.kind],
      title: titleFor(count, first.routeName, first.stopName),
      routeId: first.routeId,
      routeName: first.routeName,
      stopId: first.stopId,
      stopName: first.stopName,
      vehicleIds,
      count,
      messages,
      fixes,
    });
  }
  return out;
}

// --- Recovery actions ---

export interface AlertRecoveryResult {
  readonly ok: boolean;
  readonly action: AlertRecoveryAction;
  readonly vehicleId: number;
  readonly message: string;
  readonly routeId: number | null;
  readonly orderIndex: number;
  readonly cargoUnitsBefore: number;
  readonly cargoUnitsAfter: number;
}

export function getVehicleCargoCounts(vehicle: VehicleState): Record<string, number> {
  const counts: Record<string, number> = {};
  if (!Array.isArray(vehicle.units)) return counts;
  for (const unit of vehicle.units) {
    const cargo = unit.cargo;
    if (!cargo || typeof cargo.amount !== 'number' || !Number.isFinite(cargo.amount) || cargo.amount <= 0) continue;
    counts[cargo.typeId] = (counts[cargo.typeId] ?? 0) + cargo.amount;
  }
  return counts;
}

export function totalVehicleCargo(vehicle: VehicleState): number {
  let total = 0;
  for (const amount of Object.values(getVehicleCargoCounts(vehicle))) total += amount;
  return total;
}

function validateRecoveryInput(
  fleet: FleetState,
  machines: MachineStore,
  world: StateMachineWorld,
  options: StateMachineOptions,
  vehicleId: number,
  action: AlertRecoveryAction,
): void {
  if (!isRecord(fleet) || !Array.isArray(fleet.vehicles) || !Array.isArray(fleet.routes)) {
    throw new TypeError('recoverVehicle needs a fleet with vehicles and routes.');
  }
  if (fleet.groups !== undefined && !Array.isArray(fleet.groups)) {
    throw new TypeError('recoverVehicle needs a fleet groups list.');
  }
  if (!(machines instanceof Map)) throw new TypeError('recoverVehicle needs a machine store.');
  if (!isRecord(world) || !Number.isInteger(world.mapSize) || world.mapSize < 1) {
    throw new TypeError('recoverVehicle needs a world with a positive integer mapSize.');
  }
  if (!isRecord(options) || !isRecord(options.handlers)) {
    throw new TypeError('recoverVehicle needs options with handlers.');
  }
  if (!Number.isInteger(vehicleId) || vehicleId < 1) {
    throw new TypeError('Vehicle ID must be a positive integer.');
  }
  if (!isAlertRecoveryAction(action)) {
    throw new TypeError(`Unknown recovery action: ${String(action)}.`);
  }
}

function clearBreakdownAlert(vehicle: VehicleState): void {
  if (vehicle.alert === BREAKDOWN_ALERT) vehicle.alert = null;
}

function recoverOne(
  fleet: FleetState,
  machines: MachineStore,
  world: StateMachineWorld,
  options: StateMachineOptions,
  vehicleId: number,
  action: AlertRecoveryAction,
): AlertRecoveryResult {
  const vehicle = fleet.vehicles.find((entry) => entry.id === vehicleId) ?? null;
  if (vehicle === null) {
    return {
      ok: false,
      action,
      vehicleId,
      message: `Vehicle ${vehicleId} not found.`,
      routeId: null,
      orderIndex: -1,
      cargoUnitsBefore: 0,
      cargoUnitsAfter: 0,
    };
  }
  const cargoBefore = totalVehicleCargo(vehicle);
  const fail = (message: string): AlertRecoveryResult => ({
    ok: false,
    action,
    vehicleId,
    message,
    routeId: vehicle.routeId,
    orderIndex: vehicle.currentOrder,
    cargoUnitsBefore: cargoBefore,
    cargoUnitsAfter: totalVehicleCargo(vehicle),
  });
  const groups = fleet.groups ?? [];

  if (action === 'release') {
    const route = vehicle.routeId !== null ? fleet.routes.find((entry) => entry.id === vehicle.routeId) ?? null : null;
    vehicle.routeId = null;
    vehicle.groupId = null;
    setVehicleOrderIndex(vehicle, machines, -1);
    vehicle.alert = null;
    const after = totalVehicleCargo(vehicle);
    if (after !== cargoBefore) throw new Error('Release recovery must not change vehicle cargo.');
    return {
      ok: true,
      action,
      vehicleId,
      message: route
        ? `Released ${vehicle.name} from Route ${route.name}. Cargo stays on board.`
        : `Released ${vehicle.name}. Cargo stays on board.`,
      routeId: null,
      orderIndex: -1,
      cargoUnitsBefore: cargoBefore,
      cargoUnitsAfter: after,
    };
  }

  if (vehicle.routeId === null) return fail(`${vehicle.name} has no route.`);
  const route = fleet.routes.find((entry) => entry.id === vehicle.routeId) ?? null;
  if (route === null) return fail(`Route ${vehicle.routeId} is missing.`);
  if (route.transport !== vehicle.transport) {
    return fail(`Route ${route.name} is a ${route.transport} route, not a ${vehicle.transport} route.`);
  }

  if (action === 'replan') {
    clearBreakdownAlert(vehicle);
    replanVehicle(vehicle, fleet, machines, world, options);
    const after = totalVehicleCargo(vehicle);
    if (after !== cargoBefore) throw new Error('Replan recovery must not change vehicle cargo.');
    const alert = vehicle.alert ? ` ${vehicle.alert}` : '';
    return {
      ok: true,
      action,
      vehicleId,
      message: `Replanned ${vehicle.name} from (${vehicle.tile.x},${vehicle.tile.y}).${alert}`,
      routeId: vehicle.routeId,
      orderIndex: vehicle.currentOrder,
      cargoUnitsBefore: cargoBefore,
      cargoUnitsAfter: after,
    };
  }

  // action === 'skip'
  const orders = getEffectiveOrdersForVehicle(route, vehicle, groups);
  if (orders.length === 0) return fail(`Route ${route.name} has no orders to skip.`);
  const machine = machines.get(vehicle.id) ?? null;
  const machineOrderId = machine?.currentOrderId ?? null;
  let currentIndex = -1;
  if (machineOrderId !== null) {
    const byId = orders.findIndex((order) => order.id === machineOrderId && order.status !== 'invalid');
    if (byId !== -1) currentIndex = byId;
  }
  if (currentIndex === -1) {
    const stored = vehicle.currentOrder;
    if (Number.isInteger(stored) && stored >= 0 && stored < orders.length && orders[stored].status !== 'invalid') {
      currentIndex = stored;
    }
  }
  if (currentIndex === -1) return fail(`${vehicle.name} has no current order to skip.`);
  const nextIndex = nextValidOrderIndex(orders, currentIndex, false);
  if (nextIndex === -1 || nextIndex === currentIndex) {
    return fail(`No other valid order to skip to on Route ${route.name}.`);
  }
  clearBreakdownAlert(vehicle);
  setVehicleOrderIndex(vehicle, machines, nextIndex);
  const after = totalVehicleCargo(vehicle);
  if (after !== cargoBefore) throw new Error('Skip recovery must not change vehicle cargo.');
  return {
    ok: true,
    action,
    vehicleId,
    message: `Skipped ${vehicle.name} to stop ${orders[nextIndex].stopId}. Cargo stays on board.`,
    routeId: vehicle.routeId,
    orderIndex: nextIndex,
    cargoUnitsBefore: cargoBefore,
    cargoUnitsAfter: after,
  };
}

// Replan, skip the current stop or release one vehicle from its route. Cargo stays on board.
export function recoverVehicle(
  fleet: FleetState,
  machines: MachineStore,
  world: StateMachineWorld,
  options: StateMachineOptions,
  vehicleId: number,
  action: AlertRecoveryAction,
): AlertRecoveryResult {
  validateRecoveryInput(fleet, machines, world, options, vehicleId, action);
  return recoverOne(fleet, machines, world, options, vehicleId, action);
}

// Run one recovery action for every vehicle in a group or list, in list order.
export function recoverVehicles(
  fleet: FleetState,
  machines: MachineStore,
  world: StateMachineWorld,
  options: StateMachineOptions,
  vehicleIds: readonly number[],
  action: AlertRecoveryAction,
): AlertRecoveryResult[] {
  validateRecoveryInput(fleet, machines, world, options, 1, action);
  if (!Array.isArray(vehicleIds)) throw new TypeError('recoverVehicles needs a vehicle ID list.');
  for (const id of vehicleIds) {
    if (!Number.isInteger(id) || id < 1) throw new TypeError('Vehicle IDs must be positive integers.');
  }
  return vehicleIds.map((id) => recoverOne(fleet, machines, world, options, id, action));
}

// Alert counts for fleet summaries and panel headers.
export function summarizeAlertReport(report: FleetAlertReport): {
  totalAlerts: number;
  totalGroups: number;
  vehiclesWithAlerts: number;
  counts: Readonly<Record<FleetAlertKind, number>>;
} {
  const vehicles = new Set<number>();
  for (const alert of report.alerts) vehicles.add(alert.vehicleId);
  return {
    totalAlerts: report.alerts.length,
    totalGroups: report.groups.length,
    vehiclesWithAlerts: vehicles.size,
    counts: report.counts,
  };
}

// Transport kinds covered by a set of alerts, in canonical order.
export function alertTransportKinds(alerts: readonly FleetAlert[]): TransportKind[] {
  const set = new Set<TransportKind>();
  for (const alert of alerts) set.add(alert.transport);
  return TRANSPORT_KINDS.filter((kind) => set.has(kind));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
