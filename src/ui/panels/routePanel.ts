import {
  ORDER_LOAD_LABELS,
  ORDER_STATUS_LABELS,
  ROUTE_TRANSPORT_ICONS,
  ROUTE_TRANSPORT_LABELS,
  STOP_KIND_LABELS,
  buildRouteManagerView,
  type RouteFinanceView,
  type RouteManagerSource,
  type RouteStopView,
} from '../../sim/routes/manager';
import { TRANSPORT_KINDS, type Stop, type TransportKind, type VehicleState } from '../../sim/fleet/types';
import type { Route, RouteGroup } from '../../sim/routes/types';
import { formatMoney } from '../core/widgets';

// UI-005 route and group manager panel. Plain TypeScript and DOM APIs only, no Three.js.
//
// The panel shows every route with its stops (effective orders), vehicles, shared orders flag,
// load and P&L. Route finance and group chain P&L come from the FLT-008 route manager view
// (buildRouteManagerView), so ledger totals stay in one place. Group data (members and shared
// orders) comes from the source groups of FLT-005.
//
// Players create groups, edit them (rename, color, remove) and assign routes, vehicles and
// shared orders to them. The panel never changes fleet state by itself: every edit goes through
// a callback and a refused or failed edit shows its error message in the panel. Group actions
// follow the FLT-005 rules in src/sim/fleet/groups.ts; the panel checks the same basic inputs
// (known ids, member lists, name and color) before it calls a callback.

export const GROUP_COLOR_OPTIONS = [
  { value: null, label: 'No color' },
  { value: 0xd94f4f, label: 'Red' },
  { value: 0xe07b39, label: 'Orange' },
  { value: 0xd8c14a, label: 'Yellow' },
  { value: 0x4f9d5d, label: 'Green' },
  { value: 0x4f7fd9, label: 'Blue' },
  { value: 0x8a5fd9, label: 'Purple' },
] as const satisfies readonly { readonly value: number | null; readonly label: string }[];

// --- View models ---

export interface RoutePanelGroupRouteView {
  readonly routeId: number;
  readonly name: string;
  readonly transport: TransportKind;
  readonly transportLabel: string;
  readonly transportIcon: string;
  readonly orderCount: number;
  readonly sharesOrders: boolean;
}

export interface RoutePanelGroupVehicleView {
  readonly vehicleId: number;
  readonly name: string;
  readonly transport: TransportKind;
  readonly transportLabel: string;
  readonly transportIcon: string;
}

export interface RoutePanelSharedOrderView {
  readonly index: number;
  readonly orderId: number;
  readonly stopId: number;
  readonly stopName: string;
  readonly kindLabel: string;
  readonly loadLabel: string;
  readonly statusLabel: string;
  readonly summary: string;
}

export interface RoutePanelGroupView {
  readonly groupId: number;
  readonly name: string;
  readonly color: number | null;
  readonly colorLabel: string;
  readonly routes: readonly RoutePanelGroupRouteView[];
  readonly vehicles: readonly RoutePanelGroupVehicleView[];
  readonly transportKinds: readonly TransportKind[];
  readonly transportIcons: string;
  readonly sharesOrders: boolean;
  readonly sharedOrders: readonly RoutePanelSharedOrderView[];
  readonly sharedOrderCount: number;
  // Stops across the group's member routes when the group does not share orders.
  readonly ownOrderCount: number;
  readonly income: number;
  readonly cost: number;
  readonly profit: number;
  readonly profitPerDay: number;
  readonly profitText: string;
  // Routes and vehicles that are not in this group yet (adding one moves it out of any group).
  readonly addableRoutes: readonly RoutePanelGroupRouteView[];
  readonly addableVehicles: readonly RoutePanelGroupVehicleView[];
  // Choices to start shared orders from: group member routes first, then the other routes.
  readonly shareSources: readonly RoutePanelGroupRouteView[];
}

export interface RoutePanelView {
  readonly routes: readonly RouteFinanceView[];
  readonly groups: readonly RoutePanelGroupView[];
  readonly totals: {
    readonly income: number;
    readonly cost: number;
    readonly profit: number;
  };
  readonly selectedRouteId: number | null;
  readonly selectedRoute: RouteFinanceView | null;
  readonly selectedGroupId: number | null;
  readonly selectedGroup: RoutePanelGroupView | null;
}

export interface RoutePanelInput {
  readonly source: RouteManagerSource;
  readonly selectedRouteId?: number | null;
  readonly selectedGroupId?: number | null;
}

// --- Actions (callbacks) ---

// An action returns nothing when it succeeds, or a refusal to show in the panel. A successful
// group creation may return the new groupId so the panel selects the new group.
export type RoutePanelOutcome =
  | { ok: boolean; error?: string; groupId?: number }
  | void;

export interface RouteGroupEdit {
  readonly name?: string;
  readonly color?: number | null;
}

export interface RoutePanelActions {
  onSelectRoute?: (routeId: number) => void;
  onSelectGroup?: (groupId: number) => void;
  // Create a group (FLT-005 createGroup).
  onCreateGroup?: (input: { name: string }) => RoutePanelOutcome;
  // Edit a group (FLT-005 renameGroup and setGroupColor).
  onEditGroup?: (groupId: number, edit: RouteGroupEdit) => RoutePanelOutcome;
  // Remove a group (FLT-005 removeGroup).
  onRemoveGroup?: (groupId: number) => RoutePanelOutcome;
  // Assign routes and vehicles to groups (FLT-005 add/remove membership).
  onAddRouteToGroup?: (groupId: number, routeId: number) => RoutePanelOutcome;
  onRemoveRouteFromGroup?: (groupId: number, routeId: number) => RoutePanelOutcome;
  onAddVehicleToGroup?: (groupId: number, vehicleId: number) => RoutePanelOutcome;
  onRemoveVehicleFromGroup?: (groupId: number, vehicleId: number) => RoutePanelOutcome;
  // Share the orders of a route with every group member, or stop sharing.
  onShareOrders?: (groupId: number, routeId: number) => RoutePanelOutcome;
  onStopSharing?: (groupId: number) => RoutePanelOutcome;
}

export interface RoutePanelMessage {
  readonly kind: 'error' | 'info';
  readonly text: string;
  readonly errors: readonly string[];
}

// --- Helpers ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'string') return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function signedMoney(value: number): string {
  const rounded = Math.round(value);
  if (rounded > 0) return `+${formatMoney(rounded)}`;
  return formatMoney(rounded);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isColor(value: unknown): value is number {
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

function validateInput(input: unknown): RoutePanelInput {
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

// --- DOM helpers ---

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

// --- Panel ---

export class RoutePanel {
  readonly id = 'routePanel';

  private readonly actions: RoutePanelActions;
  private root: HTMLElement | null = null;
  private source: RouteManagerSource | null = null;
  private selectedRouteId: number | null = null;
  private selectedGroupId: number | null = null;
  private view: RoutePanelView | null = null;
  private message: RoutePanelMessage | null = null;
  private newGroupName = '';
  private readonly shareChoices = new Map<number, number>();

  constructor(actions: RoutePanelActions = {}) {
    this.actions = { ...actions };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Route panel needs a root element.');
    }
    if (this.root === root) {
      this.render();
      return;
    }
    if (this.root) {
      this.root.removeEventListener('click', this.onClick);
      this.root.removeEventListener('change', this.onChange);
      this.root.removeEventListener('input', this.onChange);
      this.root.replaceChildren();
    }
    this.root = root;
    root.addEventListener('click', this.onClick);
    root.addEventListener('change', this.onChange);
    root.addEventListener('input', this.onChange);
    this.render();
  }

  unmount(): void {
    if (this.root) {
      this.root.removeEventListener('click', this.onClick);
      this.root.removeEventListener('change', this.onChange);
      this.root.removeEventListener('input', this.onChange);
      this.root.replaceChildren();
    }
    this.root = null;
  }

  // New source state (and optional selection) from the game. The panel reads the state and
  // never changes it.
  update(input: RoutePanelInput): void {
    const valid = validateInput(input);
    this.source = valid.source;
    if (valid.selectedRouteId !== undefined) this.selectedRouteId = valid.selectedRouteId;
    if (valid.selectedGroupId !== undefined) this.selectedGroupId = valid.selectedGroupId;
    this.message = null;
    this.render();
    if (this.view) {
      if (this.selectedRouteId !== null && this.view.selectedRouteId === null) {
        this.selectedRouteId = null;
      }
      if (this.selectedGroupId !== null && this.view.selectedGroupId === null) {
        this.selectedGroupId = null;
      }
    }
  }

  getView(): RoutePanelView | null {
    return this.view;
  }

  getMessage(): RoutePanelMessage | null {
    return this.message ? { ...this.message, errors: [...this.message.errors] } : null;
  }

  getSelectedRouteId(): number | null {
    return this.selectedRouteId;
  }

  getSelectedGroupId(): number | null {
    return this.selectedGroupId;
  }

  getNewGroupName(): string {
    return this.newGroupName;
  }

  // --- Selection ---

  selectRoute(routeId: unknown): boolean {
    if (!this.source) {
      this.fail(['Route panel has no routes.']);
      return false;
    }
    const id = typeof routeId === 'number' ? routeId : Number(routeId);
    const exists = (this.source.routes as readonly Route[]).some((route) => route.id === id);
    if (!isPositiveInt(id) || !exists) {
      this.fail([`Unknown route: ${describe(routeId)}.`]);
      return false;
    }
    this.selectedRouteId = id;
    this.message = null;
    this.render();
    const callback = this.actions.onSelectRoute;
    if (typeof callback === 'function') {
      try {
        callback(id);
      } catch (error) {
        this.fail([error instanceof Error ? error.message : String(error)]);
        return false;
      }
    }
    return true;
  }

  selectGroup(groupId: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    this.selectedGroupId = group.id;
    this.message = null;
    this.render();
    const callback = this.actions.onSelectGroup;
    if (typeof callback === 'function') {
      try {
        callback(group.id);
      } catch (error) {
        this.fail([error instanceof Error ? error.message : String(error)]);
        return false;
      }
    }
    return true;
  }

  clearSelection(): void {
    this.selectedRouteId = null;
    this.selectedGroupId = null;
    this.message = null;
    this.render();
  }

  // --- Group lifecycle ---

  // Create a group with the typed name (or the given name). Trims the name before the callback.
  createGroup(name?: unknown): boolean {
    if (!this.source) {
      this.fail(['Route panel has no routes.']);
      return false;
    }
    const raw = name === undefined ? this.newGroupName : name;
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      this.fail(['Group name must be a non-empty string.']);
      return false;
    }
    const trimmed = raw.trim();
    const callback = this.actions.onCreateGroup;
    if (typeof callback !== 'function') {
      this.fail(['No create group action is connected.']);
      return false;
    }
    const outcome = this.call('Create group failed.', () => callback({ name: trimmed }));
    if (outcome === null) return false;
    this.newGroupName = '';
    this.message = null;
    if (outcome && typeof outcome.groupId === 'number') this.selectedGroupId = outcome.groupId;
    this.render();
    return true;
  }

  setNewGroupName(name: string): void {
    this.newGroupName = name;
  }

  // Rename a group, or set its color with color === undefined. Other fields stay unchanged.
  editGroup(groupId: unknown, edit: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    if (!isRecord(edit)) {
      this.fail(['Group edit must be an object.']);
      return false;
    }
    const patch: { name?: string; color?: number | null } = {};
    if (edit.name !== undefined) {
      if (typeof edit.name !== 'string' || edit.name.trim().length === 0) {
        this.fail(['Group name must be a non-empty string.']);
        return false;
      }
      patch.name = edit.name.trim();
    }
    if (edit.color !== undefined) {
      if (edit.color !== null && !isColor(edit.color)) {
        this.fail(['Group color must be an integer from 0 to 16777215 or null.']);
        return false;
      }
      patch.color = edit.color as number | null;
    }
    if (patch.name === undefined && patch.color === undefined) {
      this.fail(['Group edit needs a name or a color.']);
      return false;
    }
    const callback = this.actions.onEditGroup;
    if (typeof callback !== 'function') {
      this.fail(['No edit group action is connected.']);
      return false;
    }
    if (this.call('Edit group failed.', () => callback(group.id, patch)) === null) {
      return false;
    }
    this.message = null;
    this.render();
    return true;
  }

  renameGroup(groupId: unknown, name: unknown): boolean {
    return this.editGroup(groupId, { name });
  }

  setGroupColor(groupId: unknown, color: unknown): boolean {
    if (color === '') return this.editGroup(groupId, { color: null });
    if (color === null || color === undefined) return this.editGroup(groupId, { color: null });
    const value = typeof color === 'number' ? color : Number(color);
    if (!isColor(value)) {
      this.fail(['Group color must be an integer from 0 to 16777215 or null.']);
      return false;
    }
    return this.editGroup(groupId, { color: value });
  }

  removeGroup(groupId: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    const callback = this.actions.onRemoveGroup;
    if (typeof callback !== 'function') {
      this.fail(['No remove group action is connected.']);
      return false;
    }
    if (this.call('Remove group failed.', () => callback(group.id)) === null) {
      return false;
    }
    this.message = null;
    if (this.selectedGroupId === group.id) this.selectedGroupId = null;
    this.shareChoices.delete(group.id);
    this.render();
    return true;
  }

  // --- Membership ---

  addRouteToGroup(groupId: unknown, routeId: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    const route = this.findRoute(routeId);
    if (!route) {
      this.fail([`Unknown route: ${describe(routeId)}.`]);
      return false;
    }
    if (group.routeIds.includes(route.id)) {
      this.fail([`Route ${route.id} is already in group ${group.id}.`]);
      return false;
    }
    const callback = this.actions.onAddRouteToGroup;
    if (typeof callback !== 'function') {
      this.fail(['No add route action is connected.']);
      return false;
    }
    if (
      this.call('Add route failed.', () => callback(group.id, route.id)) === null
    ) {
      return false;
    }
    this.message = null;
    this.render();
    return true;
  }

  removeRouteFromGroup(groupId: unknown, routeId: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    const id = typeof routeId === 'number' ? routeId : Number(routeId);
    if (!isPositiveInt(id) || !group.routeIds.includes(id)) {
      this.fail([`Route ${describe(routeId)} is not in group ${group.id}.`]);
      return false;
    }
    const callback = this.actions.onRemoveRouteFromGroup;
    if (typeof callback !== 'function') {
      this.fail(['No remove route action is connected.']);
      return false;
    }
    if (
      this.call('Remove route failed.', () => callback(group.id, id)) === null
    ) {
      return false;
    }
    this.message = null;
    this.render();
    return true;
  }

  addVehicleToGroup(groupId: unknown, vehicleId: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    const vehicle = this.findVehicle(vehicleId);
    if (!vehicle) {
      this.fail([`Unknown vehicle: ${describe(vehicleId)}.`]);
      return false;
    }
    if (group.vehicleIds.includes(vehicle.id)) {
      this.fail([`Vehicle ${vehicle.id} is already in group ${group.id}.`]);
      return false;
    }
    const callback = this.actions.onAddVehicleToGroup;
    if (typeof callback !== 'function') {
      this.fail(['No add vehicle action is connected.']);
      return false;
    }
    if (
      this.call('Add vehicle failed.', () => callback(group.id, vehicle.id)) === null
    ) {
      return false;
    }
    this.message = null;
    this.render();
    return true;
  }

  removeVehicleFromGroup(groupId: unknown, vehicleId: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    const id = typeof vehicleId === 'number' ? vehicleId : Number(vehicleId);
    if (!isPositiveInt(id) || !group.vehicleIds.includes(id)) {
      this.fail([`Vehicle ${describe(vehicleId)} is not in group ${group.id}.`]);
      return false;
    }
    const callback = this.actions.onRemoveVehicleFromGroup;
    if (typeof callback !== 'function') {
      this.fail(['No remove vehicle action is connected.']);
      return false;
    }
    if (
      this.call('Remove vehicle failed.', () => callback(group.id, id)) === null
    ) {
      return false;
    }
    this.message = null;
    this.render();
    return true;
  }

  // --- Shared orders ---

  // Start shared orders on a group from one route's orders. Uses the route picked in the
  // share source select, or the first member route with orders, or the first route.
  shareOrders(groupId: unknown, routeId?: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    if (group.sharedOrders !== null) {
      this.fail([`Group ${group.id} already shares orders.`]);
      return false;
    }
    let target: number | null;
    if (routeId !== undefined && routeId !== null && routeId !== '') {
      const route = this.findRoute(routeId);
      if (!route) {
        this.fail([`Unknown route: ${describe(routeId)}.`]);
        return false;
      }
      target = route.id;
    } else {
      const chosen = this.shareChoices.get(group.id);
      const member = group.routeIds.find((id) => this.findRoute(id) !== null);
      target =
        chosen !== undefined && this.findRoute(chosen) !== null
          ? chosen
          : (member ?? this.firstRouteId());
    }
    if (target === null) {
      this.fail(['No route available to copy orders from.']);
      return false;
    }
    const callback = this.actions.onShareOrders;
    if (typeof callback !== 'function') {
      this.fail(['No share orders action is connected.']);
      return false;
    }
    if (
      this.call('Share orders failed.', () => callback(group.id, target)) === null
    ) {
      return false;
    }
    this.message = null;
    this.shareChoices.delete(group.id);
    this.render();
    return true;
  }

  chooseShareSource(groupId: unknown, routeId: unknown): void {
    const group = this.findGroup(groupId);
    if (!group) return;
    const id = typeof routeId === 'number' ? routeId : Number(routeId);
    if (isPositiveInt(id)) this.shareChoices.set(group.id, id);
  }

  stopSharing(groupId: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    if (group.sharedOrders === null) {
      this.fail([`Group ${group.id} does not share orders.`]);
      return false;
    }
    const callback = this.actions.onStopSharing;
    if (typeof callback !== 'function') {
      this.fail(['No stop sharing action is connected.']);
      return false;
    }
    if (this.call('Stop sharing failed.', () => callback(group.id)) === null) {
      return false;
    }
    this.message = null;
    this.render();
    return true;
  }

  // --- Internal helpers ---

  private findGroup(groupId: unknown): RouteGroup | null {
    const groups = (this.source?.groups ?? []) as readonly RouteGroup[];
    if (typeof groupId === 'number') {
      return groups.find((group) => group.id === groupId) ?? null;
    }
    return groups.find((group) => String(group.id) === String(groupId)) ?? null;
  }

  private findRoute(routeId: unknown): Route | null {
    const routes = (this.source?.routes ?? []) as readonly Route[];
    if (typeof routeId === 'number') {
      return routes.find((route) => route.id === routeId) ?? null;
    }
    return routes.find((route) => String(route.id) === String(routeId)) ?? null;
  }

  private findVehicle(vehicleId: unknown): VehicleState | null {
    const vehicles = this.source?.vehicles ?? [];
    if (typeof vehicleId === 'number') {
      return vehicles.find((vehicle) => vehicle.id === vehicleId) ?? null;
    }
    return vehicles.find((vehicle) => String(vehicle.id) === String(vehicleId)) ?? null;
  }

  private firstRouteId(): number | null {
    const routes = (this.source?.routes ?? []) as readonly Route[];
    return routes.length > 0 ? routes[0].id : null;
  }

  // Call an action callback. Returns the outcome when it succeeds, or null after showing the
  // failure message.
  private call(
    fallback: string,
    thunk: () => RoutePanelOutcome,
  ): RoutePanelOutcome | null {
    let outcome: RoutePanelOutcome;
    try {
      outcome = thunk();
    } catch (error) {
      this.fail([error instanceof Error ? error.message : String(error)]);
      return null;
    }
    if (outcome && outcome.ok === false) {
      const text =
        typeof outcome.error === 'string' && outcome.error.trim() !== '' ? outcome.error : fallback;
      this.fail([text]);
      return null;
    }
    return outcome;
  }

  private fail(errors: readonly string[]): void {
    const list = errors.length > 0 ? errors.map(String) : ['Route action failed.'];
    this.message = { kind: 'error', text: list.join(' '), errors: list };
    this.render();
  }

  private readonly onClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;
    const button = target.closest<HTMLButtonElement>('button[data-action]');
    if (!button) return;
    if (button.disabled) return;
    const action = button.dataset.action;
    const groupId = button.dataset.groupId;
    if (action === 'select-route') this.selectRoute(button.dataset.routeId);
    else if (action === 'select-group') this.selectGroup(groupId);
    else if (action === 'create-group') this.createGroup();
    else if (action === 'remove-group') this.removeGroup(groupId);
    else if (action === 'remove-route') this.removeRouteFromGroup(groupId, button.dataset.routeId);
    else if (action === 'remove-vehicle') {
      this.removeVehicleFromGroup(groupId, button.dataset.vehicleId);
    } else if (action === 'share-orders') this.shareOrders(groupId);
    else if (action === 'stop-sharing') this.stopSharing(groupId);
    else if (action === 'clear-selection') this.clearSelection();
  };

  private readonly onChange = (event: Event): void => {
    const target = event.target as (HTMLElement & { value?: string }) | null;
    if (!target || typeof target.dataset !== 'object' || target.dataset === null) return;
    const role = target.dataset.role;
    if (typeof role !== 'string') return;
    const value = typeof target.value === 'string' ? target.value : '';
    const groupId = target.dataset.groupId;
    if (role === 'new-group-name') {
      this.newGroupName = value;
    } else if (role === 'group-name') {
      this.renameGroup(groupId, value);
    } else if (role === 'group-color') {
      this.setGroupColor(groupId, value);
    } else if (role === 'add-route') {
      if (value !== '') this.addRouteToGroup(groupId, Number(value));
    } else if (role === 'add-vehicle') {
      if (value !== '') this.addVehicleToGroup(groupId, Number(value));
    } else if (role === 'share-route') {
      if (value !== '') this.chooseShareSource(groupId, Number(value));
    }
  };

  // --- Rendering ---

  private render(): void {
    const root = this.root;
    if (!root) return;
    root.replaceChildren();
    if (!this.source) {
      this.view = null;
      return;
    }
    const view = buildRoutePanelView({
      source: this.source,
      selectedRouteId: this.selectedRouteId,
      selectedGroupId: this.selectedGroupId,
    });
    this.view = view;

    const panel = el('div', 'route-panel');
    panel.dataset.groups = String(view.groups.length);
    panel.dataset.routes = String(view.routes.length);
    panel.dataset.groupId = view.selectedGroupId === null ? '' : String(view.selectedGroupId);
    panel.dataset.routeId = view.selectedRouteId === null ? '' : String(view.selectedRouteId);

    const head = el('div', 'route-panel-head');
    const title = el('h3', 'route-panel-title');
    title.textContent = 'Route and group manager';
    const totals = el('span', 'route-panel-totals');
    const vehicleCount = view.routes.reduce((sum, route) => sum + route.vehicleCount, 0);
    totals.textContent =
      `${plural(view.routes.length, 'route', 'routes')} · ` +
      `${plural(view.groups.length, 'group', 'groups')} · ` +
      `${plural(vehicleCount, 'vehicle', 'vehicles')} · ` +
      `Income ${formatMoney(view.totals.income)} · Cost ${formatMoney(view.totals.cost)} · ` +
      `Profit ${signedMoney(view.totals.profit)}`;
    head.append(title, totals);
    panel.append(head);

    if (this.message) {
      const message = el('p', `route-panel-message ${this.message.kind}`);
      message.dataset.kind = this.message.kind;
      message.textContent = this.message.text;
      panel.append(message);
    }

    panel.append(this.renderCreate());
    panel.append(this.renderGroups(view));
    panel.append(this.renderRoutes(view.routes));
    root.append(panel);
  }

  private renderCreate(): HTMLElement {
    const section = el('section', 'route-panel-create');
    const text = el('label', 'route-panel-create-text');
    text.textContent = 'New group';
    text.htmlFor = 'route-panel-new-group-name';
    const input = el('input', 'route-panel-create-input');
    input.id = 'route-panel-new-group-name';
    input.type = 'text';
    input.dataset.role = 'new-group-name';
    input.value = this.newGroupName;
    input.placeholder = 'Group name';
    input.title = 'Name for a new route group';
    const button = el('button', 'route-panel-create-button');
    button.type = 'button';
    button.dataset.action = 'create-group';
    button.textContent = 'Create group';
    button.title = 'Create a route group with this name';
    section.append(text, input, button);
    return section;
  }

  private renderGroups(view: RoutePanelView): HTMLElement {
    const section = el('section', 'route-panel-groups');
    const title = el('h4', 'route-panel-section-title');
    title.textContent = `Groups (${view.groups.length})`;
    section.append(title);
    if (view.groups.length === 0) {
      const empty = el('p', 'route-panel-empty');
      empty.textContent = 'No groups yet. Type a name and create one.';
      section.append(empty);
      return section;
    }
    const list = el('ul', 'route-panel-group-list');
    for (const group of view.groups) {
      list.append(this.renderGroup(group, view.selectedGroupId === group.groupId));
    }
    section.append(list);
    return section;
  }

  private renderGroup(group: RoutePanelGroupView, selected: boolean): HTMLElement {
    const item = el('li', `route-panel-group${selected ? ' selected' : ''}`);
    item.dataset.groupId = String(group.groupId);
    item.dataset.routes = String(group.routes.length);
    item.dataset.vehicles = String(group.vehicles.length);
    item.dataset.shared = String(group.sharesOrders);

    const head = el('div', 'route-panel-group-head');
    const name = el('strong', 'route-panel-group-name');
    name.textContent = group.name;
    const kinds = el('span', 'route-panel-group-kinds');
    kinds.textContent = group.transportIcons !== '' ? group.transportIcons : 'No members';
    const profit = el('span', `route-panel-group-profit${group.profit < 0 ? ' negative' : group.profit > 0 ? ' positive' : ''}`);
    profit.dataset.profit = String(group.profit);
    profit.textContent = signedMoney(group.profit);
    const select = el('button', 'route-panel-group-select');
    select.type = 'button';
    select.dataset.action = 'select-group';
    select.dataset.groupId = String(group.groupId);
    select.textContent = selected ? 'Selected' : 'Edit';
    select.title = 'Select this group';
    head.append(name, kinds, profit, select);
    item.append(head);

    const members = el('p', 'route-panel-group-members');
    const routeNames = group.routes.map((route) => route.name);
    const vehicleNames = group.vehicles.map((vehicle) => vehicle.name);
    members.textContent =
      `Routes: ${routeNames.length > 0 ? routeNames.join(', ') : 'None'} · ` +
      `Vehicles: ${vehicleNames.length > 0 ? vehicleNames.join(', ') : 'None'}`;
    item.append(members);

    const orders = el('p', 'route-panel-group-orders');
    orders.dataset.shared = String(group.sharesOrders);
    orders.textContent = group.sharesOrders
      ? `Shared orders: ${plural(group.sharedOrderCount, 'stop', 'stops')}`
      : `Own orders: ${plural(group.ownOrderCount, 'stop', 'stops')} across member routes`;
    item.append(orders);

    if (group.sharedOrders.length > 0) {
      const list = el('ol', 'route-panel-shared-orders');
      for (const order of group.sharedOrders) {
        const row = el('li', 'route-panel-shared-order');
        row.dataset.orderId = String(order.orderId);
        row.dataset.stopId = String(order.stopId);
        const status = order.statusLabel !== 'Active' ? ` [${order.statusLabel}]` : '';
        row.textContent = `${order.summary}${status}`;
        list.append(row);
      }
      item.append(list);
    }

    const pl = el('p', 'route-panel-group-pl');
    pl.textContent = group.profitText;
    item.append(pl);

    if (selected) item.append(this.renderGroupEditor(group));
    return item;
  }

  private renderGroupEditor(group: RoutePanelGroupView): HTMLElement {
    const editor = el('div', 'route-panel-group-editor');
    editor.dataset.groupId = String(group.groupId);

    // Rename: edit the name field and confirm with Enter or blur (change event).
    const nameField = el('label', 'route-panel-group-name-field');
    const nameText = el('span', 'route-panel-group-field-label');
    nameText.textContent = 'Name';
    const nameInput = el('input', 'route-panel-group-name-input');
    nameInput.type = 'text';
    nameInput.dataset.role = 'group-name';
    nameInput.dataset.groupId = String(group.groupId);
    nameInput.value = group.name;
    nameInput.title = 'Group name';
    nameField.append(nameText, nameInput);
    editor.append(nameField);

    // Color picker from the palette plus a custom saved color.
    const colorField = el('label', 'route-panel-group-color-field');
    const colorText = el('span', 'route-panel-group-field-label');
    colorText.textContent = 'Color';
    const colorSelect = el('select', 'route-panel-group-color-select');
    colorSelect.dataset.role = 'group-color';
    colorSelect.dataset.groupId = String(group.groupId);
    colorSelect.title = 'Group map color';
    for (const option of GROUP_COLOR_OPTIONS) {
      const node = el('option', '');
      node.value = option.value === null ? '' : String(option.value);
      node.textContent = option.label;
      colorSelect.append(node);
    }
    if (
      group.color !== null &&
      !GROUP_COLOR_OPTIONS.some((option) => option.value === group.color)
    ) {
      const extra = el('option', '');
      extra.value = String(group.color);
      extra.textContent = group.colorLabel;
      colorSelect.append(extra);
    }
    colorSelect.value = group.color === null ? '' : String(group.color);
    colorField.append(colorText, colorSelect);
    editor.append(colorField);

    // Members with remove buttons.
    const memberRoutes = el('ul', 'route-panel-group-member-routes');
    if (group.routes.length === 0) {
      const none = el('li', 'route-panel-empty');
      none.textContent = 'No routes in this group.';
      memberRoutes.append(none);
    }
    for (const route of group.routes) {
      const row = el('li', 'route-panel-group-member');
      row.dataset.routeId = String(route.routeId);
      const text = el('span', 'route-panel-group-member-text');
      text.textContent =
        `${route.transportIcon} ${route.name} (${route.transportLabel}, ` +
        `${plural(route.orderCount, 'stop', 'stops')})`;
      const remove = el('button', 'route-panel-group-remove-route');
      remove.type = 'button';
      remove.dataset.action = 'remove-route';
      remove.dataset.groupId = String(group.groupId);
      remove.dataset.routeId = String(route.routeId);
      remove.textContent = 'Remove route';
      remove.title = `Remove ${route.name} from ${group.name}`;
      row.append(text, remove);
      memberRoutes.append(row);
    }
    editor.append(memberRoutes);

    const memberVehicles = el('ul', 'route-panel-group-member-vehicles');
    if (group.vehicles.length === 0) {
      const none = el('li', 'route-panel-empty');
      none.textContent = 'No vehicles in this group.';
      memberVehicles.append(none);
    }
    for (const vehicle of group.vehicles) {
      const row = el('li', 'route-panel-group-member');
      row.dataset.vehicleId = String(vehicle.vehicleId);
      const text = el('span', 'route-panel-group-member-text');
      text.textContent = `${vehicle.transportIcon} ${vehicle.name} (${vehicle.transportLabel})`;
      const remove = el('button', 'route-panel-group-remove-vehicle');
      remove.type = 'button';
      remove.dataset.action = 'remove-vehicle';
      remove.dataset.groupId = String(group.groupId);
      remove.dataset.vehicleId = String(vehicle.vehicleId);
      remove.textContent = 'Remove vehicle';
      remove.title = `Remove ${vehicle.name} from ${group.name}`;
      row.append(text, remove);
      memberVehicles.append(row);
    }
    editor.append(memberVehicles);

    // Assign a route or vehicle to the group.
    const addRoute = el('select', 'route-panel-group-add-route');
    addRoute.dataset.role = 'add-route';
    addRoute.dataset.groupId = String(group.groupId);
    addRoute.title = 'Assign a route to this group';
    addRoute.disabled = group.addableRoutes.length === 0;
    const addRouteFirst = el('option', '');
    addRouteFirst.value = '';
    addRouteFirst.textContent = group.addableRoutes.length === 0 ? 'All routes in group' : 'Add route…';
    addRoute.append(addRouteFirst);
    for (const route of group.addableRoutes) {
      const option = el('option', '');
      option.value = String(route.routeId);
      option.textContent = `${route.transportIcon} ${route.name}`;
      addRoute.append(option);
    }
    editor.append(addRoute);

    const addVehicle = el('select', 'route-panel-group-add-vehicle');
    addVehicle.dataset.role = 'add-vehicle';
    addVehicle.dataset.groupId = String(group.groupId);
    addVehicle.title = 'Assign a vehicle to this group';
    addVehicle.disabled = group.addableVehicles.length === 0;
    const addVehicleFirst = el('option', '');
    addVehicleFirst.value = '';
    addVehicleFirst.textContent =
      group.addableVehicles.length === 0 ? 'All vehicles in group' : 'Add vehicle…';
    addVehicle.append(addVehicleFirst);
    for (const vehicle of group.addableVehicles) {
      const option = el('option', '');
      option.value = String(vehicle.vehicleId);
      option.textContent = `${vehicle.transportIcon} ${vehicle.name}`;
      addVehicle.append(option);
    }
    editor.append(addVehicle);

    // Shared orders: start from a route and stop sharing.
    if (!group.sharesOrders) {
      const shareField = el('label', 'route-panel-group-share-field');
      const shareText = el('span', 'route-panel-group-field-label');
      shareText.textContent = 'Share orders';
      const shareSelect = el('select', 'route-panel-group-share-select');
      shareSelect.dataset.role = 'share-route';
      shareSelect.dataset.groupId = String(group.groupId);
      shareSelect.title = 'Copy the orders of this route to every group member';
      const placeholder = el('option', '');
      placeholder.value = '';
      placeholder.textContent = 'Copy orders from…';
      shareSelect.append(placeholder);
      const chosen = this.shareChoices.get(group.groupId);
      if (chosen !== undefined && group.shareSources.some((route) => route.routeId === chosen)) {
        shareSelect.value = String(chosen);
      }
      for (const route of group.shareSources) {
        const option = el('option', '');
        option.value = String(route.routeId);
        option.textContent = `${route.transportIcon} ${route.name} (${plural(route.orderCount, 'stop', 'stops')})`;
        shareSelect.append(option);
      }
      shareSelect.disabled = group.shareSources.length === 0;
      shareField.append(shareText, shareSelect);
      editor.append(shareField);
      const shareButton = el('button', 'route-panel-group-share');
      shareButton.type = 'button';
      shareButton.dataset.action = 'share-orders';
      shareButton.dataset.groupId = String(group.groupId);
      shareButton.textContent = 'Share orders';
      shareButton.title = 'Every member route uses the shared order list';
      shareButton.disabled = group.shareSources.length === 0;
      editor.append(shareButton);
    } else {
      const stop = el('button', 'route-panel-group-stop-sharing');
      stop.type = 'button';
      stop.dataset.action = 'stop-sharing';
      stop.dataset.groupId = String(group.groupId);
      stop.textContent = 'Stop sharing orders';
      stop.title = 'Copy the shared orders back into each member route';
      editor.append(stop);
    }

    const remove = el('button', 'route-panel-group-remove');
    remove.type = 'button';
    remove.dataset.action = 'remove-group';
    remove.dataset.groupId = String(group.groupId);
    remove.textContent = 'Remove group';
    remove.title = 'Remove this group; its routes and vehicles stay in the fleet';
    editor.append(remove);

    return editor;
  }

  private renderRoutes(routes: readonly RouteFinanceView[]): HTMLElement {
    const section = el('section', 'route-panel-routes');
    const title = el('h4', 'route-panel-section-title');
    title.textContent = `Routes (${routes.length})`;
    section.append(title);
    if (routes.length === 0) {
      const empty = el('p', 'route-panel-empty');
      empty.textContent = 'No routes yet.';
      section.append(empty);
      return section;
    }
    for (const route of routes) section.append(this.renderRoute(route));
    return section;
  }

  private renderRoute(route: RouteFinanceView): HTMLElement {
    const card = el(
      'article',
      `route-panel-route${route.vehicleCount === 0 ? ' empty' : ''}${this.selectedRouteId === route.routeId ? ' selected' : ''}`,
    );
    card.dataset.routeId = String(route.routeId);
    card.dataset.transport = route.transport;
    card.dataset.shared = String(route.sharesOrders);

    const head = el('div', 'route-panel-route-head');
    const name = el('h4', 'route-panel-route-name');
    name.textContent = `${route.transportIcon} ${route.name}`.trim();
    const meta = el('span', 'route-panel-route-meta');
    const metaParts = [route.transportLabel];
    if (route.groupName !== '') metaParts.push(`Group: ${route.groupName}`);
    if (route.sharesOrders) metaParts.push(`Shared orders (${route.orderCount})`);
    meta.textContent = metaParts.join(' · ');
    const profit = el(
      'span',
      `route-panel-route-profit${route.profit < 0 ? ' negative' : route.profit > 0 ? ' positive' : ''}`,
    );
    profit.dataset.profit = String(route.profit);
    profit.textContent = signedMoney(route.profit);
    const select = el('button', 'route-panel-route-select');
    select.type = 'button';
    select.dataset.action = 'select-route';
    select.dataset.routeId = String(route.routeId);
    select.textContent = 'Select';
    select.title = 'Select this route';
    head.append(name, meta, profit, select);
    card.append(head);

    const stops = el('ol', 'route-panel-stops');
    if (route.stops.length === 0) {
      const none = el('li', 'route-panel-empty');
      none.textContent = 'No stops on this route.';
      stops.append(none);
    }
    for (const stop of route.stops) stops.append(this.renderStop(stop));
    card.append(stops);

    const vehicles = el('ul', 'route-panel-vehicles');
    if (route.vehicles.length === 0) {
      const none = el('li', 'route-panel-empty');
      none.textContent = 'No vehicles assigned.';
      vehicles.append(none);
    }
    for (const vehicle of route.vehicles) {
      const item = el('li', 'route-panel-vehicle');
      item.dataset.vehicleId = String(vehicle.vehicleId);
      item.dataset.transport = vehicle.transport;
      const cargo = vehicle.cargoAmount > 0 ? ` · cargo ${vehicle.cargoAmount}/${vehicle.capacity}` : '';
      item.textContent =
        `${vehicle.name} (${vehicle.transportLabel}, ${vehicle.status}) · ` +
        `${plural(vehicle.unitCount, 'unit', 'units')}${cargo}`;
      vehicles.append(item);
    }
    card.append(vehicles);

    const pl = el('dl', 'route-panel-pl');
    const addStat = (key: string, label: string, value: string): void => {
      const item = el('div', 'route-panel-stat');
      item.dataset.stat = key;
      const dt = el('dt', 'route-panel-stat-label');
      dt.textContent = label;
      const dd = el('dd', 'route-panel-stat-value');
      dd.textContent = value;
      item.append(dt, dd);
      pl.append(item);
    };
    addStat('income', 'Income', formatMoney(route.income));
    addStat('cost', 'Cost', formatMoney(route.cost));
    addStat('profit', 'Profit', signedMoney(route.profit));
    addStat('profitPerDay', 'Profit/day', `${signedMoney(route.profitPerDay)}/day`);
    card.append(pl);
    return card;
  }

  private renderStop(stop: RouteStopView): HTMLElement {
    const item = el('li', 'route-panel-stop');
    item.dataset.stopId = String(stop.stopId);
    item.dataset.load = stop.load;
    const status = stop.status !== 'active' ? ` [${stop.statusLabel}]` : '';
    const hub = stop.hubName !== null ? ` · Hub: ${stop.hubName}` : '';
    item.textContent = `${stop.name} (${stop.kindLabel}) · ${stop.loadLabel}${status}${hub}`;
    return item;
  }
}

export function createRoutePanel(actions: RoutePanelActions = {}): RoutePanel {
  return new RoutePanel(actions);
}
