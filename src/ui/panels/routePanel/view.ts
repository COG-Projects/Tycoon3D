import {
  ORDER_LOAD_LABELS,
  ORDER_STATUS_LABELS,
  ROUTE_TRANSPORT_ICONS,
  ROUTE_TRANSPORT_LABELS,
  STOP_KIND_LABELS,
  buildRouteManagerView,
} from '../../../sim/routes/manager';
import {
  TRANSPORT_KINDS,
  type Stop,
  type TransportKind,
  type VehicleState,
} from '../../../sim/fleet/types';
import type { Route, RouteGroup } from '../../../sim/routes/types';
import { formatMoney } from '../../core/widgets';
import {
  GROUP_COLOR_OPTIONS,
  type RoutePanelGroupRouteView,
  type RoutePanelGroupVehicleView,
  type RoutePanelGroupView,
  type RoutePanelInput,
  type RoutePanelSharedOrderView,
  type RoutePanelView,
} from './types';

// --- Helpers ---

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function describe(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'string') return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function signedMoney(value: number): string {
  const rounded = Math.round(value);
  if (rounded > 0) return `+${formatMoney(rounded)}`;
  return formatMoney(rounded);
}

export function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

export function isColor(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffff;
}

function colorLabel(color: number | null): string {
  if (color === null) return 'No color';
  const known = GROUP_COLOR_OPTIONS.find((option) => option.value === color);
  if (known) return known.label;
  return `#${color.toString(16).padStart(6, '0')}`;
}

function transportLabel(kind: TransportKind): string {
  return ROUTE_TRANSPORT_LABELS[kind] ?? kind;
}

function transportIcon(kind: TransportKind): string {
  return ROUTE_TRANSPORT_ICONS[kind] ?? '';
}

export function validateInput(input: unknown): RoutePanelInput {
  if (
    !isRecord(input) ||
    !isRecord(input.source) ||
    !Array.isArray(input.source.vehicles) ||
    !Array.isArray(input.source.routes) ||
    !Array.isArray(input.source.ledger)
  ) {
    throw new TypeError('Route panel needs a route manager source with vehicles, routes and ledger.');
  }
  if (input.source.groups !== undefined && !Array.isArray(input.source.groups)) {
    throw new TypeError('Route panel groups must be a list.');
  }
  if (
    input.selectedRouteId !== undefined &&
    input.selectedRouteId !== null &&
    (typeof input.selectedRouteId !== 'number' || !Number.isFinite(input.selectedRouteId))
  ) {
    throw new TypeError('Selected route id must be a number or null.');
  }
  if (
    input.selectedGroupId !== undefined &&
    input.selectedGroupId !== null &&
    (typeof input.selectedGroupId !== 'number' || !Number.isFinite(input.selectedGroupId))
  ) {
    throw new TypeError('Selected group id must be a number or null.');
  }
  return input as unknown as RoutePanelInput;
}

function sharedOrderView(
  order: { id: number; stopId: number; load: keyof typeof ORDER_LOAD_LABELS; status: keyof typeof ORDER_STATUS_LABELS },
  index: number,
  stopById: ReadonlyMap<number, Stop>,
): RoutePanelSharedOrderView {
  const stop = stopById.get(order.stopId);
  const stopName = stop ? stop.name : `Stop ${order.stopId}`;
  const kindLabel = stop ? STOP_KIND_LABELS[stop.kind] : 'Unknown stop';
  const loadLabel = ORDER_LOAD_LABELS[order.load] ?? String(order.load);
  const statusLabel = ORDER_STATUS_LABELS[order.status] ?? String(order.status);
  return {
    index,
    orderId: order.id,
    stopId: order.stopId,
    stopName,
    kindLabel,
    loadLabel,
    statusLabel,
    summary: `${stopName} (${kindLabel}) · ${loadLabel}`,
  };
}

// Build the route and group manager view. Pure: reads the source and never changes it.
export function buildRoutePanelView(input: RoutePanelInput): RoutePanelView {
  const valid = validateInput(input);
  const source = valid.source;
  const manager = buildRouteManagerView(source);
  const stops = source.stops ?? [];
  const stopById = new Map<number, Stop>();
  for (const stop of stops) {
    if (stop && Number.isInteger(stop.id)) stopById.set(stop.id, stop);
  }
  const fleetRoutes = source.routes;
  const fleetVehicles = source.vehicles;
  const fleetGroups: readonly RouteGroup[] = source.groups ?? [];
  const routeViewById = new Map(manager.routes.map((route) => [route.routeId, route]));

  const toGroupRoute = (route: Route, sharesOrders: boolean): RoutePanelGroupRouteView => {
    const view = routeViewById.get(route.id);
    return {
      routeId: route.id,
      name: route.name,
      transport: route.transport,
      transportLabel: transportLabel(route.transport),
      transportIcon: transportIcon(route.transport),
      orderCount: view ? view.orderCount : route.orders.length,
      sharesOrders,
    };
  };
  const toGroupVehicle = (vehicle: VehicleState): RoutePanelGroupVehicleView => ({
    vehicleId: vehicle.id,
    name: vehicle.name,
    transport: vehicle.transport,
    transportLabel: transportLabel(vehicle.transport),
    transportIcon: transportIcon(vehicle.transport),
  });

  const sortedGroups = fleetGroups.slice().sort((a, b) => a.id - b.id);
  const groups: RoutePanelGroupView[] = [];
  for (const group of sortedGroups) {
    const finance = manager.groups.find((entry) => entry.groupId === group.id);
    const memberRoutes = fleetRoutes
      .filter((route) => route.groupId === group.id || group.routeIds.includes(route.id))
      .sort((a, b) => a.id - b.id);
    const memberVehicles = fleetVehicles
      .filter(
        (vehicle) => vehicle.groupId === group.id || group.vehicleIds.includes(vehicle.id),
      )
      .sort((a, b) => a.id - b.id);
    const sharesOrders = group.sharedOrders !== null;
    const memberRouteViews = memberRoutes.map((route) => toGroupRoute(route, sharesOrders));
    const memberVehicleViews = memberVehicles.map(toGroupVehicle);
    const memberRouteIds = new Set(memberRouteViews.map((route) => route.routeId));
    const memberVehicleIds = new Set(memberVehicleViews.map((vehicle) => vehicle.vehicleId));

    const sharedOrders =
      group.sharedOrders === null
        ? []
        : group.sharedOrders.map((order, index) => sharedOrderView(order, index, stopById));

    const addableRoutes = fleetRoutes
      .filter((route) => !memberRouteIds.has(route.id))
      .sort((a, b) => a.id - b.id)
      .map((route) => toGroupRoute(route, route.groupId !== null));
    const otherRoutes = fleetRoutes
      .filter((route) => !memberRouteIds.has(route.id))
      .sort((a, b) => a.id - b.id)
      .map((route) => toGroupRoute(route, false));
    const addableVehicles = fleetVehicles
      .filter((vehicle) => !memberVehicleIds.has(vehicle.id))
      .sort((a, b) => a.id - b.id)
      .map(toGroupVehicle);

    const kinds = new Set<TransportKind>();
    for (const route of memberRoutes) kinds.add(route.transport);
    for (const vehicle of memberVehicles) kinds.add(vehicle.transport);
    const transportKinds = TRANSPORT_KINDS.filter((kind) => kinds.has(kind));

    const income = finance ? finance.income : 0;
    const cost = finance ? finance.cost : 0;
    const profit = finance ? finance.profit : 0;
    const profitPerDay = finance ? finance.profitPerDay : 0;

    groups.push({
      groupId: group.id,
      name: group.name,
      color: group.color,
      colorLabel: colorLabel(group.color),
      routes: memberRouteViews,
      vehicles: memberVehicleViews,
      transportKinds,
      transportIcons: transportKinds.map(transportIcon).join(' '),
      sharesOrders,
      sharedOrders,
      sharedOrderCount: sharedOrders.length,
      ownOrderCount: memberRouteViews.reduce((sum, route) => sum + route.orderCount, 0),
      income,
      cost,
      profit,
      profitPerDay,
      profitText:
        `Income ${formatMoney(income)} · Cost ${formatMoney(cost)} · ` +
        `Profit ${signedMoney(profit)} (${signedMoney(profitPerDay)}/day)`,
      addableRoutes,
      addableVehicles,
      shareSources: [...memberRouteViews, ...otherRoutes],
    });
  }

  const selectedRouteId = valid.selectedRouteId ?? null;
  const selectedRoute = selectedRouteId === null ? null : (routeViewById.get(selectedRouteId) ?? null);
  const selectedGroupId = valid.selectedGroupId ?? null;
  const selectedGroup =
    selectedGroupId === null
      ? null
      : (groups.find((group) => group.groupId === selectedGroupId) ?? null);

  return {
    routes: manager.routes,
    groups,
    totals: { ...manager.totals },
    selectedRouteId: selectedRoute === null ? null : selectedRoute.routeId,
    selectedRoute,
    selectedGroupId: selectedGroup === null ? null : selectedGroup.groupId,
    selectedGroup,
  };
}
