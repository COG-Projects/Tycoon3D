import { SETTINGS } from '../../data/settings';
import type { VehicleType } from '../../data/vehicles/types';
import { FLEET_VEHICLE_REGISTRY } from '../fleet/actions';
import { getVehicleCapacity } from '../fleet/stats';
import {
  TRANSPORT_KINDS,
  type CargoLot,
  type Stop,
  type StopKind,
  type TransportKind,
  type VehicleState,
} from '../fleet/types';
import type { VehicleRegistry } from '../unlocks/registry';
import { getEffectiveOrders } from './plans';
import type { Route, RouteGroup, RouteOrder } from './types';

// FLT-008 route manager and route P&L for every transport kind. Plain TypeScript, no Three.js.
//
// Route finance comes from the ledger (ECO-001): every ledger entry whose refId is a vehicle
// currently assigned to a route counts as route income (positive amount) or route cost
// (negative amount). Entries with no refId, an unknown refId, or a vehicle with no route are
// unassigned. Route totals plus unassigned totals always reconcile with ledgerTotals(ledger).
//
// Routes, groups and hubs cover all modes and chains:
// - Stops come from the route's effective orders (group shared orders included).
// - Stops of different kinds within HUB_RADIUS_TILES tiles form a hub with one shared store;
//   hub membership is derived from stop positions, never stored.
// - A group's chain P&L sums every ledger line of its member routes and member vehicles, so a
//   truck + rail + ship + plane chain reads as one number.
// - RouteFinanceManager caches one aggregation per game tick. Calling update more than once in
//   the same tick returns the same view; a new tick (or invalidate/force) aggregates again.

export const ROUTE_TRANSPORT_LABELS: Readonly<Record<TransportKind, string>> = {
  truck: 'Truck',
  train: 'Train',
  plane: 'Plane',
  boat: 'Boat',
};

export const ROUTE_TRANSPORT_ICONS: Readonly<Record<TransportKind, string>> = {
  truck: '🚚',
  train: '🚆',
  plane: '✈',
  boat: '⛴',
};

export const STOP_KIND_LABELS: Readonly<Record<StopKind, string>> = {
  truck_stop: 'Truck stop',
  rail_station: 'Rail station',
  dock: 'Dock',
  airport: 'Airport',
};

export const ORDER_LOAD_LABELS: Readonly<Record<RouteOrder['load'], string>> = {
  load: 'Load if available',
  full: 'Full load',
  noLoad: 'No load',
  skip: 'Skip when full or empty',
  wait: 'Wait',
  transfer: 'Transfer',
  noUnload: 'No unload',
  skipAlways: 'Skip always',
};

export const ORDER_STATUS_LABELS: Readonly<Record<RouteOrder['status'], string>> = {
  active: 'Active',
  ghost: 'Ghost',
  invalid: 'Invalid',
};

// Stops of different kinds within this Chebyshev tile distance form one hub.
export const HUB_RADIUS_TILES = 4;

export const ROUTE_MANAGER_KEY = 'route-manager';

export interface RouteManagerSource {
  readonly day: number;
  readonly tickInDay: number;
  readonly vehicles: readonly VehicleState[];
  readonly routes: readonly Route[];
  readonly groups?: readonly RouteGroup[];
  readonly ledger: readonly { readonly amount: number; readonly refId: number | null; readonly category?: string }[];
  readonly stops?: readonly Stop[];
  readonly cargoLots?: readonly CargoLot[];
  readonly registry?: VehicleRegistry;
}

export interface RouteStopView {
  readonly stopId: number;
  readonly name: string;
  readonly kind: StopKind | 'unknown';
  readonly kindLabel: string;
  readonly tile: { readonly x: number; readonly y: number };
  readonly load: RouteOrder['load'];
  readonly loadLabel: string;
  readonly status: RouteOrder['status'];
  readonly statusLabel: string;
  readonly hubId: string | null;
  readonly hubName: string | null;
  readonly hubKinds: readonly TransportKind[];
  // Cargo units waiting at this stop from cargoLots (0 when unknown).
  readonly cargoWaiting: number;
}

export interface RouteVehicleView {
  readonly vehicleId: number;
  readonly name: string;
  readonly transport: TransportKind;
  readonly transportLabel: string;
  readonly status: VehicleState['status'];
  readonly unitCount: number;
  readonly capacity: number;
  readonly cargoAmount: number;
  readonly cargoKinds: readonly string[];
  readonly incomeTotal: number;
  readonly runningCostTotal: number;
}

export interface RouteFinanceView {
  readonly routeId: number;
  readonly name: string;
  readonly transport: TransportKind;
  readonly transportLabel: string;
  readonly transportIcon: string;
  readonly groupId: number | null;
  readonly groupName: string;
  readonly sharesOrders: boolean;
  readonly orderCount: number;
  readonly stops: readonly RouteStopView[];
  readonly vehicles: readonly RouteVehicleView[];
  readonly vehicleCount: number;
  readonly unitCount: number;
  readonly capacity: number;
  readonly cargoAmount: number;
  readonly loadFactor: number;
  readonly loadPercent: number;
  readonly cargoWaiting: number;
  // Ledger totals attributed to vehicles on this route (cents-rounded).
  readonly income: number;
  readonly cost: number;
  readonly profit: number;
  readonly profitPerDay: number;
  readonly incomeEntries: number;
  readonly costEntries: number;
  readonly hubIds: readonly string[];
  readonly transportKindsInGroup: readonly TransportKind[];
}

export interface RouteGroupFinanceView {
  readonly groupId: number;
  readonly name: string;
  readonly routeIds: readonly number[];
  readonly vehicleIds: readonly number[];
  readonly transportKinds: readonly TransportKind[];
  readonly vehicleCount: number;
  readonly unitCount: number;
  readonly capacity: number;
  readonly cargoAmount: number;
  readonly loadFactor: number;
  readonly income: number;
  readonly cost: number;
  readonly profit: number;
  readonly profitPerDay: number;
}

export interface RouteHubView {
  readonly hubId: string;
  readonly name: string;
  readonly stopIds: readonly number[];
  readonly stopNames: readonly string[];
  readonly kinds: readonly StopKind[];
  readonly transportKinds: readonly TransportKind[];
  readonly routeIds: readonly number[];
  readonly tile: { readonly x: number; readonly y: number };
}

export interface RouteFinanceTotals {
  readonly income: number;
  readonly cost: number;
  readonly profit: number;
}

export interface RouteReconciliationView {
  readonly routes: RouteFinanceTotals;
  readonly unassigned: RouteFinanceTotals & { readonly entryCount: number };
  readonly ledger: { readonly income: number; readonly cost: number; readonly net: number; readonly count: number };
  // True when routes + unassigned equals ledgerTotals(ledger) (within half a cent).
  readonly balanced: boolean;
  readonly difference: { readonly income: number; readonly cost: number; readonly profit: number };
}

export interface RouteManagerView {
  readonly tickKey: string;
  readonly elapsedTicks: number;
  readonly routes: readonly RouteFinanceView[];
  readonly groups: readonly RouteGroupFinanceView[];
  readonly hubs: readonly RouteHubView[];
  readonly totals: RouteFinanceTotals;
  readonly reconciliation: RouteReconciliationView;
}

// --- Small helpers ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function roundCents(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function resolveType(typeId: string, registry: VehicleRegistry): VehicleType | null {
  return registry.byId.get(typeId) ?? FLEET_VEHICLE_REGISTRY.byId.get(typeId) ?? null;
}

function compareIds(a: number, b: number): number {
  return a - b;
}

// --- Tick key and validation ---

export function getRouteManagerTickKey(source: Pick<RouteManagerSource, 'day' | 'tickInDay'>): string {
  if (
    !isRecord(source) ||
    !Number.isInteger(source.day) ||
    source.day < 0 ||
    !Number.isInteger(source.tickInDay) ||
    source.tickInDay < 0
  ) {
    throw new TypeError('Route manager needs a non-negative integer day and tickInDay.');
  }
  return `${source.day}:${source.tickInDay}`;
}

function validateSource(source: unknown): asserts source is RouteManagerSource {
  if (
    !isRecord(source) ||
    !Array.isArray(source.vehicles) ||
    !Array.isArray(source.routes) ||
    !Array.isArray(source.ledger)
  ) {
    throw new TypeError('Route manager needs a state with vehicles, routes and ledger.');
  }
  getRouteManagerTickKey(source as unknown as RouteManagerSource);
  if (source.groups !== undefined && !Array.isArray(source.groups)) {
    throw new TypeError('Route manager groups must be a list.');
  }
  if (source.stops !== undefined && !Array.isArray(source.stops)) {
    throw new TypeError('Route manager stops must be a list.');
  }
  if (source.cargoLots !== undefined && !Array.isArray(source.cargoLots)) {
    throw new TypeError('Route manager cargoLots must be a list.');
  }
}

// --- Hub derivation ---

interface HubBuild {
  readonly hubs: RouteHubView[];
  readonly hubByStopId: Map<number, RouteHubView>;
}

function buildHubs(
  stops: readonly Stop[],
  routes: readonly Route[],
  ordersByRoute: Map<number, RouteOrder[]>,
): HubBuild {
  const unique: Stop[] = [];
  const seen = new Set<number>();
  for (const stop of stops) {
    if (!stop || !Number.isInteger(stop.id) || seen.has(stop.id)) continue;
    seen.add(stop.id);
    unique.push(stop);
  }
  unique.sort((a, b) => a.id - b.id);

  const parent = new Map<number, number>();
  for (const stop of unique) parent.set(stop.id, stop.id);
  const find = (id: number): number => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root) as number;
    let node = id;
    while (parent.get(node) !== root) {
      const next = parent.get(node) as number;
      parent.set(node, root);
      node = next;
    }
    return root;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
  };

  for (let i = 0; i < unique.length; i++) {
    const a = unique[i];
    for (let j = i + 1; j < unique.length; j++) {
      const b = unique[j];
      if (a.kind === b.kind) continue;
      const dx = Math.abs(a.tile.x - b.tile.x);
      const dy = Math.abs(a.tile.y - b.tile.y);
      if (Math.max(dx, dy) <= HUB_RADIUS_TILES) union(a.id, b.id);
    }
  }

  const components = new Map<number, Stop[]>();
  for (const stop of unique) {
    const root = find(stop.id);
    const list = components.get(root);
    if (list) list.push(stop);
    else components.set(root, [stop]);
  }

  const stopToHub = new Map<number, { hubId: string; hubName: string; kinds: TransportKind[]; stopIds: number[] }>();
  const hubs: RouteHubView[] = [];
  for (const memberStops of components.values()) {
    if (memberStops.length < 2) continue;
    const kinds = new Set<StopKind>();
    for (const stop of memberStops) kinds.add(stop.kind);
    if (kinds.size < 2) continue;
    const sorted = memberStops.slice().sort((a, b) => a.id - b.id);
    const stopIds = sorted.map((stop) => stop.id);
    const stopIdSet = new Set(stopIds);
    const routeIds = new Set<number>();
    const transportKinds = new Set<TransportKind>();
    for (const route of routes) {
      const orders = ordersByRoute.get(route.id) ?? [];
      if (orders.some((order) => stopIdSet.has(order.stopId))) {
        routeIds.add(route.id);
        transportKinds.add(route.transport);
      }
    }
    const hub: RouteHubView = {
      hubId: `hub:${stopIds[0]}`,
      name: sorted.map((stop) => stop.name).join(' + '),
      stopIds,
      stopNames: sorted.map((stop) => stop.name),
      kinds: [...sorted.reduce((set, stop) => set.add(stop.kind), new Set<StopKind>())],
      transportKinds: TRANSPORT_KINDS.filter((kind) => transportKinds.has(kind)),
      routeIds: [...routeIds].sort(compareIds),
      tile: { x: sorted[0].tile.x, y: sorted[0].tile.y },
    };
    hubs.push(hub);
    for (const stopId of stopIds) {
      stopToHub.set(stopId, {
        hubId: hub.hubId,
        hubName: hub.name,
        kinds: [...hub.transportKinds],
        stopIds,
      });
    }
  }
  hubs.sort((a, b) => (a.hubId < b.hubId ? -1 : a.hubId > b.hubId ? 1 : 0));
  return {
    hubs,
    hubByStopId: new Map(
      [...stopToHub.entries()].map(([stopId, info]) => [
        stopId,
        hubs.find((hub) => hub.hubId === info.hubId) as RouteHubView,
      ]),
    ),
  };
}

// --- Vehicle summaries and ledger attribution ---

interface VehicleFinance {
  readonly income: number;
  readonly cost: number;
  readonly incomeEntries: number;
  readonly costEntries: number;
}

function emptyFinance(): VehicleFinance {
  return { income: 0, cost: 0, incomeEntries: 0, costEntries: 0 };
}

function buildVehicleView(
  vehicle: VehicleState,
  registry: VehicleRegistry,
): RouteVehicleView {
  let capacity = 0;
  let cargoAmount = 0;
  const kinds = new Set<string>();
  for (const unit of vehicle.units) {
    const type = resolveType(unit.typeId, registry);
    if (type) capacity += getVehicleCapacity(type);
    if (unit.cargo && unit.cargo.amount > 0) {
      cargoAmount += unit.cargo.amount;
      kinds.add(unit.cargo.typeId);
    }
  }
  return {
    vehicleId: vehicle.id,
    name: vehicle.name,
    transport: vehicle.transport,
    transportLabel: ROUTE_TRANSPORT_LABELS[vehicle.transport] ?? vehicle.transport,
    status: vehicle.status,
    unitCount: vehicle.units.length,
    capacity,
    cargoAmount,
    cargoKinds: [...kinds].sort(),
    incomeTotal: roundCents(Number.isFinite(vehicle.incomeTotal) ? vehicle.incomeTotal : 0),
    runningCostTotal: roundCents(Number.isFinite(vehicle.runningCostTotal) ? vehicle.runningCostTotal : 0),
  };
}

// --- Route manager view ---

export function buildRouteManagerView(source: RouteManagerSource): RouteManagerView {
  validateSource(source);
  const registry = source.registry ?? FLEET_VEHICLE_REGISTRY;
  const groups = source.groups ?? [];
  const stops = source.stops ?? [];
  const cargoLots = source.cargoLots ?? [];
  const tickKey = getRouteManagerTickKey(source);
  const elapsedTicks = source.day * SETTINGS.ticksPerDay + source.tickInDay;

  const vehicleById = new Map<number, VehicleState>();
  for (const vehicle of source.vehicles) vehicleById.set(vehicle.id, vehicle);
  const routeById = new Map<number, Route>();
  for (const route of source.routes) routeById.set(route.id, route);
  const groupById = new Map<number, RouteGroup>();
  for (const group of groups) groupById.set(group.id, group);

  // Effective orders per route: group shared orders replace the route's own orders.
  const ordersByRoute = new Map<number, RouteOrder[]>();
  for (const route of source.routes) {
    ordersByRoute.set(route.id, getEffectiveOrders(route, groups));
  }

  // Ledger attribution: vehicle refId on a known route counts for that route.
  const vehicleRoute = new Map<number, number>();
  for (const vehicle of source.vehicles) {
    if (vehicle.routeId !== null && routeById.has(vehicle.routeId)) {
      vehicleRoute.set(vehicle.id, vehicle.routeId);
    }
  }
  const financeByRoute = new Map<number, VehicleFinance>();
  for (const route of source.routes) financeByRoute.set(route.id, emptyFinance());
  let unassignedIncome = 0;
  let unassignedCost = 0;
  let unassignedEntries = 0;
  for (const entry of source.ledger) {
    if (!entry || typeof entry.amount !== 'number' || !Number.isFinite(entry.amount)) continue;
    if (entry.amount === 0) continue;
    const routeId =
      typeof entry.refId === 'number' && Number.isInteger(entry.refId)
        ? vehicleRoute.get(entry.refId)
        : undefined;
    if (routeId === undefined) {
      unassignedEntries++;
      if (entry.amount > 0) unassignedIncome += entry.amount;
      else unassignedCost -= entry.amount;
      continue;
    }
    const finance = financeByRoute.get(routeId) as VehicleFinance;
    if (entry.amount > 0) {
      financeByRoute.set(routeId, {
        ...finance,
        income: finance.income + entry.amount,
        incomeEntries: finance.incomeEntries + 1,
      });
    } else {
      financeByRoute.set(routeId, {
        ...finance,
        cost: finance.cost - entry.amount,
        costEntries: finance.costEntries + 1,
      });
    }
  }

  // Hub data from stops and their positions.
  const hubBuild = buildHubs(stops, source.routes, ordersByRoute);
  const stopById = new Map<number, Stop>();
  for (const stop of stops) if (stop && Number.isInteger(stop.id)) stopById.set(stop.id, stop);
  const waitingByStop = new Map<number, number>();
  for (const lot of cargoLots) {
    if (!lot || lot.stopId === null || !Number.isFinite(lot.amount) || lot.amount <= 0) continue;
    waitingByStop.set(lot.stopId, (waitingByStop.get(lot.stopId) ?? 0) + lot.amount);
  }

  const vehiclesByRoute = new Map<number, VehicleState[]>();
  for (const route of source.routes) vehiclesByRoute.set(route.id, []);
  for (const vehicle of source.vehicles) {
    if (vehicle.routeId === null) continue;
    const list = vehiclesByRoute.get(vehicle.routeId);
    if (list) list.push(vehicle);
  }

  const routes: RouteFinanceView[] = [];
  for (const route of source.routes) {
    const orders = ordersByRoute.get(route.id) ?? [];
    const routeStops: RouteStopView[] = orders.map((order) => {
      const stop = stopById.get(order.stopId);
      const hub = hubBuild.hubByStopId.get(order.stopId) ?? null;
      const kind = stop ? stop.kind : 'unknown';
      return {
        stopId: order.stopId,
        name: stop ? stop.name : `Stop ${order.stopId}`,
        kind,
        kindLabel: stop ? STOP_KIND_LABELS[stop.kind] : 'Unknown stop',
        tile: { x: order.tile.x, y: order.tile.y },
        load: order.load,
        loadLabel: ORDER_LOAD_LABELS[order.load] ?? order.load,
        status: order.status,
        statusLabel: ORDER_STATUS_LABELS[order.status] ?? order.status,
        hubId: hub ? hub.hubId : null,
        hubName: hub ? hub.name : null,
        hubKinds: hub ? [...hub.transportKinds] : [],
        cargoWaiting: waitingByStop.get(order.stopId) ?? 0,
      };
    });

    const routeVehicles = (vehiclesByRoute.get(route.id) ?? [])
      .slice()
      .sort((a, b) => a.id - b.id)
      .map((vehicle) => buildVehicleView(vehicle, registry));
    let unitCount = 0;
    let capacity = 0;
    let cargoAmount = 0;
    for (const vehicle of routeVehicles) {
      unitCount += vehicle.unitCount;
      capacity += vehicle.capacity;
      cargoAmount += vehicle.cargoAmount;
    }
    const finance = financeByRoute.get(route.id) as VehicleFinance;
    const income = roundCents(finance.income);
    const cost = roundCents(finance.cost);
    const profit = roundCents(income - cost);
    const hubIds = [...new Set(routeStops.map((stop) => stop.hubId).filter((id): id is string => id !== null))];
    const group = route.groupId !== null ? groupById.get(route.groupId) ?? null : null;
    const groupRoutes = group
      ? source.routes.filter((entry) => entry.groupId === group.id || group.routeIds.includes(entry.id))
      : [];
    const groupKinds = new Set<TransportKind>();
    for (const entry of groupRoutes) groupKinds.add(entry.transport);

    routes.push({
      routeId: route.id,
      name: route.name,
      transport: route.transport,
      transportLabel: ROUTE_TRANSPORT_LABELS[route.transport] ?? route.transport,
      transportIcon: ROUTE_TRANSPORT_ICONS[route.transport] ?? '',
      groupId: group ? group.id : null,
      groupName: group ? group.name : '',
      sharesOrders: group !== null && group.sharedOrders !== null,
      orderCount: orders.length,
      stops: routeStops,
      vehicles: routeVehicles,
      vehicleCount: routeVehicles.length,
      unitCount,
      capacity,
      cargoAmount,
      loadFactor: capacity > 0 ? Math.min(1, Math.max(0, cargoAmount / capacity)) : 0,
      loadPercent: capacity > 0 ? Math.round(Math.min(1, Math.max(0, cargoAmount / capacity)) * 100) : 0,
      cargoWaiting: routeStops.reduce((sum, stop) => sum + stop.cargoWaiting, 0),
      income,
      cost,
      profit,
      profitPerDay: elapsedTicks > 0 ? roundCents((profit * SETTINGS.ticksPerDay) / elapsedTicks) : 0,
      incomeEntries: finance.incomeEntries,
      costEntries: finance.costEntries,
      hubIds,
      transportKindsInGroup: TRANSPORT_KINDS.filter((kind) => groupKinds.has(kind)),
    });
  }

  // Group chain P&L over member routes and member vehicles.
  const groupsView: RouteGroupFinanceView[] = [];
  for (const group of groups) {
    const memberRouteIds = new Set<number>();
    for (const route of source.routes) {
      if (route.groupId === group.id || group.routeIds.includes(route.id)) memberRouteIds.add(route.id);
    }
    const memberVehicles = new Map<number, VehicleState>();
    for (const vehicle of source.vehicles) {
      const onMemberRoute = vehicle.routeId !== null && memberRouteIds.has(vehicle.routeId);
      if (vehicle.groupId === group.id || group.vehicleIds.includes(vehicle.id) || onMemberRoute) {
        memberVehicles.set(vehicle.id, vehicle);
      }
    }
    let income = 0;
    let cost = 0;
    for (const entry of source.ledger) {
      if (!entry || typeof entry.amount !== 'number' || !Number.isFinite(entry.amount)) continue;
      if (entry.amount === 0) continue;
      const vehicleId =
        typeof entry.refId === 'number' && Number.isInteger(entry.refId) ? entry.refId : undefined;
      if (vehicleId === undefined || !memberVehicles.has(vehicleId)) continue;
      if (entry.amount > 0) income += entry.amount;
      else cost -= entry.amount;
    }
    let unitCount = 0;
    let capacity = 0;
    let cargoAmount = 0;
    const kinds = new Set<TransportKind>();
    const sortedVehicles = [...memberVehicles.values()].sort((a, b) => a.id - b.id);
    for (const vehicle of sortedVehicles) {
      const view = buildVehicleView(vehicle, registry);
      kinds.add(vehicle.transport);
      unitCount += view.unitCount;
      capacity += view.capacity;
      cargoAmount += view.cargoAmount;
    }
    for (const routeId of memberRouteIds) {
      const route = routeById.get(routeId);
      if (route) kinds.add(route.transport);
    }
    const roundedIncome = roundCents(income);
    const roundedCost = roundCents(cost);
    const profit = roundCents(roundedIncome - roundedCost);
    groupsView.push({
      groupId: group.id,
      name: group.name,
      routeIds: [...memberRouteIds].sort(compareIds),
      vehicleIds: sortedVehicles.map((vehicle) => vehicle.id),
      transportKinds: TRANSPORT_KINDS.filter((kind) => kinds.has(kind)),
      vehicleCount: sortedVehicles.length,
      unitCount,
      capacity,
      cargoAmount,
      loadFactor: capacity > 0 ? Math.min(1, Math.max(0, cargoAmount / capacity)) : 0,
      income: roundedIncome,
      cost: roundedCost,
      profit,
      profitPerDay: elapsedTicks > 0 ? roundCents((profit * SETTINGS.ticksPerDay) / elapsedTicks) : 0,
    });
  }

  const totalsIncome = roundCents(routes.reduce((sum, route) => sum + route.income, 0));
  const totalsCost = roundCents(routes.reduce((sum, route) => sum + route.cost, 0));
  const totalsProfit = roundCents(totalsIncome - totalsCost);
  let ledgerIncome = 0;
  let ledgerCost = 0;
  let ledgerCount = 0;
  for (const entry of source.ledger) {
    if (!entry || typeof entry.amount !== 'number' || !Number.isFinite(entry.amount)) continue;
    if (entry.amount === 0) continue;
    ledgerCount++;
    if (entry.amount > 0) ledgerIncome += entry.amount;
    else ledgerCost -= entry.amount;
  }
  const ledgerIncomeRounded = roundCents(ledgerIncome);
  const ledgerCostRounded = roundCents(ledgerCost);
  const ledgerNet = roundCents(ledgerIncomeRounded - ledgerCostRounded);
  const unassignedIncomeRounded = roundCents(unassignedIncome);
  const unassignedCostRounded = roundCents(unassignedCost);
  const unassignedProfit = roundCents(unassignedIncomeRounded - unassignedCostRounded);
  const diffIncome = roundCents(totalsIncome + unassignedIncomeRounded - ledgerIncomeRounded);
  const diffCost = roundCents(totalsCost + unassignedCostRounded - ledgerCostRounded);
  const diffProfit = roundCents(totalsProfit + unassignedProfit - ledgerNet);
  const balanced =
    Math.abs(diffIncome) <= 0.005 && Math.abs(diffCost) <= 0.005 && Math.abs(diffProfit) <= 0.005;

  return {
    tickKey,
    elapsedTicks,
    routes,
    groups: groupsView,
    hubs: hubBuild.hubs,
    totals: { income: totalsIncome, cost: totalsCost, profit: totalsProfit },
    reconciliation: {
      routes: { income: totalsIncome, cost: totalsCost, profit: totalsProfit },
      unassigned: {
        income: unassignedIncomeRounded,
        cost: unassignedCostRounded,
        profit: unassignedProfit,
        entryCount: unassignedEntries,
      },
      ledger: {
        income: ledgerIncomeRounded,
        cost: ledgerCostRounded,
        net: ledgerNet,
        count: ledgerCount,
      },
      balanced,
      difference: { income: diffIncome, cost: diffCost, profit: diffProfit },
    },
  };
}

// --- Once-per-tick manager ---

export class RouteFinanceManager {
  private cachedTickKey: string | null = null;
  private cachedView: RouteManagerView | null = null;
  private aggregateCalls = 0;

  // Aggregate route P&L once per game tick. Repeated calls in the same tick return the cached
  // view without scanning the fleet or ledger again. Pass force to ignore the cache.
  update(source: RouteManagerSource, options: { force?: boolean } = {}): RouteManagerView {
    validateSource(source);
    const tickKey = getRouteManagerTickKey(source);
    if (!options.force && this.cachedView !== null && this.cachedTickKey === tickKey) {
      return this.cachedView;
    }
    const view = buildRouteManagerView(source);
    this.cachedTickKey = tickKey;
    this.cachedView = view;
    this.aggregateCalls++;
    return view;
  }

  // Drop the cache so the next update aggregates again, even in the same tick.
  invalidate(): void {
    this.cachedTickKey = null;
    this.cachedView = null;
  }

  getTickKey(): string | null {
    return this.cachedTickKey;
  }

  get aggregationCount(): number {
    return this.aggregateCalls;
  }

  getView(): RouteManagerView | null {
    return this.cachedView;
  }
}

// Convenience: aggregate without a manager instance.
export function aggregateRouteFinance(source: RouteManagerSource): RouteManagerView {
  return buildRouteManagerView(source);
}
