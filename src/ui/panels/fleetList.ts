import { getCargoType } from '../../data/cargoTypes';
import { SETTINGS } from '../../data/settings';
import type { VehicleType } from '../../data/vehicles/types';
import { FLEET_VEHICLE_REGISTRY } from '../../sim/fleet/actions';
import { getVehicleCapacity } from '../../sim/fleet/stats';
import {
  CARGO_CLASSES,
  TRANSPORT_KINDS,
  VEHICLE_STATUSES,
  isCargoClass,
  isTransportKind,
  isVehicleStatus,
  type CargoClass,
  type FleetState,
  type TransportKind,
  type VehicleState,
  type VehicleStatus,
} from '../../sim/fleet/types';
import type { VehicleRegistry } from '../../sim/unlocks/registry';
import { formatMoney } from '../core/widgets';

// FLT-007 fleet manager list: one virtualized list for trucks, trains, planes and boats.
// Pure view builders read a FleetState and return display rows (status, route, group, cargo,
// capacity, profit, alert, units, age, condition). The panel renders only the visible window
// of rows, patches rows from a dirty set and never rebuilds the whole list on every frame.
// Saved views (built-in and player-saved filters) live in localStorage or an injected storage.
// Plain TypeScript and DOM APIs only, no Three.js.

export const FLEET_LIST_COLUMNS = [
  'name',
  'transport',
  'class',
  'units',
  'route',
  'group',
  'cargo',
  'status',
  'profit',
  'alert',
  'age',
  'condition',
] as const;
export type FleetListColumn = (typeof FLEET_LIST_COLUMNS)[number];

export const FLEET_LIST_COLUMN_LABELS: Readonly<Record<FleetListColumn, string>> = {
  name: 'Name',
  transport: 'Transport',
  class: 'Class',
  units: 'Units',
  route: 'Route',
  group: 'Group',
  cargo: 'Cargo',
  status: 'Status',
  profit: 'Profit',
  alert: 'Alert',
  age: 'Age',
  condition: 'Condition',
};

export const FLEET_SORT_KEYS = FLEET_LIST_COLUMNS;
export type FleetListSortKey = FleetListColumn;
export type FleetSortDirection = 'asc' | 'desc';

export interface FleetListSort {
  readonly key: FleetListSortKey;
  readonly direction: FleetSortDirection;
}

export const FLEET_TRANSPORT_LABELS: Readonly<Record<TransportKind, string>> = {
  truck: 'Truck',
  train: 'Train',
  plane: 'Plane',
  boat: 'Boat',
};

export const FLEET_TRANSPORT_ICONS: Readonly<Record<TransportKind, string>> = {
  truck: '🚚',
  train: '🚆',
  plane: '✈',
  boat: '⛴',
};

export const FLEET_STATUS_LABELS: Readonly<Record<VehicleStatus, string>> = {
  idle: 'Idle',
  driving: 'Driving',
  dwelling: 'At stop',
  waitingForRoute: 'Waiting for route',
  queued: 'Queued',
  servicing: 'Servicing',
  sold: 'Sold',
  paused: 'Paused',
};

// Units with condition below this value need service and match the Needs service view.
export const FLEET_SERVICE_CONDITION = 0.5;

export const FLEET_VIEWS_STORAGE_KEY = 'tycoon3d.fleetList.views.v1';
export const FLEET_VIEWS_STORAGE_VERSION = 1;

export interface FleetListFilters {
  transport: TransportKind | 'all';
  status: VehicleStatus | 'all';
  alert: 'all' | 'alert' | 'clear';
  routeId: number | 'all';
  groupId: number | 'all';
  vehicleClass: string | 'all';
  cargoClass: CargoClass | 'all';
  era: number | 'all';
  profit: 'all' | 'profit' | 'loss';
  condition: 'all' | 'needsService' | 'good';
  ageMinYears: number | null;
  ageMaxYears: number | null;
}

export interface FleetListSavedView {
  readonly id: string;
  readonly name: string;
  readonly builtIn: boolean;
  readonly filters: FleetListFilters;
  readonly sort: FleetListSort;
}

export interface FleetViewStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

// --- Pure helpers ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function copyFilters(filters: FleetListFilters): FleetListFilters {
  return { ...filters };
}

function copySort(sort: FleetListSort): FleetListSort {
  return { key: sort.key, direction: sort.direction };
}

function copyView(view: FleetListSavedView): FleetListSavedView {
  return {
    id: view.id,
    name: view.name,
    builtIn: view.builtIn,
    filters: copyFilters(view.filters),
    sort: copySort(view.sort),
  };
}

export function createDefaultFleetFilters(): FleetListFilters {
  return {
    transport: 'all',
    status: 'all',
    alert: 'all',
    routeId: 'all',
    groupId: 'all',
    vehicleClass: 'all',
    cargoClass: 'all',
    era: 'all',
    profit: 'all',
    condition: 'all',
    ageMinYears: null,
    ageMaxYears: null,
  };
}

export function normalizeFleetFilters(raw: unknown): FleetListFilters {
  const out = createDefaultFleetFilters();
  if (!isRecord(raw)) return out;
  if (raw.transport === 'all' || isTransportKind(raw.transport)) out.transport = raw.transport;
  if (raw.status === 'all' || isVehicleStatus(raw.status)) out.status = raw.status;
  if (raw.alert === 'all' || raw.alert === 'alert' || raw.alert === 'clear') out.alert = raw.alert;
  if (raw.routeId === 'all') out.routeId = 'all';
  else if (typeof raw.routeId === 'number' && Number.isInteger(raw.routeId) && raw.routeId > 0) {
    out.routeId = raw.routeId;
  }
  if (raw.groupId === 'all') out.groupId = 'all';
  else if (typeof raw.groupId === 'number' && Number.isInteger(raw.groupId) && raw.groupId > 0) {
    out.groupId = raw.groupId;
  }
  if (typeof raw.vehicleClass === 'string' && raw.vehicleClass.trim() !== '') {
    out.vehicleClass = raw.vehicleClass.trim();
  }
  if (raw.cargoClass === 'all' || isCargoClass(raw.cargoClass)) out.cargoClass = raw.cargoClass;
  if (raw.era === 'all') out.era = 'all';
  else if (typeof raw.era === 'number' && Number.isInteger(raw.era) && raw.era >= 0) {
    out.era = raw.era;
  }
  if (raw.profit === 'all' || raw.profit === 'profit' || raw.profit === 'loss') {
    out.profit = raw.profit;
  }
  if (raw.condition === 'all' || raw.condition === 'needsService' || raw.condition === 'good') {
    out.condition = raw.condition;
  }
  if (typeof raw.ageMinYears === 'number' && Number.isFinite(raw.ageMinYears) && raw.ageMinYears >= 0) {
    out.ageMinYears = raw.ageMinYears;
  }
  if (typeof raw.ageMaxYears === 'number' && Number.isFinite(raw.ageMaxYears) && raw.ageMaxYears >= 0) {
    out.ageMaxYears = raw.ageMaxYears;
  }
  return out;
}

export function normalizeFleetSort(raw: unknown): FleetListSort {
  const out: FleetListSort = { key: 'name', direction: 'asc' };
  if (!isRecord(raw)) return out;
  if (typeof raw.key === 'string' && (FLEET_SORT_KEYS as readonly string[]).includes(raw.key)) {
    return {
      key: raw.key as FleetListSortKey,
      direction: raw.direction === 'desc' ? 'desc' : 'asc',
    };
  }
  return out;
}

export function filtersEqual(a: FleetListFilters, b: FleetListFilters): boolean {
  for (const key of Object.keys(a) as Array<keyof FleetListFilters>) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export function createBuiltInFleetViews(): FleetListSavedView[] {
  const base = createDefaultFleetFilters();
  const make = (
    id: string,
    name: string,
    filters: Partial<FleetListFilters>,
    sort: FleetListSort = { key: 'name', direction: 'asc' },
  ): FleetListSavedView => ({
    id,
    name,
    builtIn: true,
    filters: normalizeFleetFilters({ ...base, ...filters }),
    sort: copySort(sort),
  });
  return [
    make('all', 'All', {}),
    make('trucks', 'Trucks', { transport: 'truck' }),
    make('trains', 'Trains', { transport: 'train' }),
    make('boats', 'Boats', { transport: 'boat' }),
    make('planes', 'Planes', { transport: 'plane' }),
    make('idle', 'Idle', { status: 'idle' }),
    make('alerts', 'Alerts', { alert: 'alert' }, { key: 'alert', direction: 'desc' }),
    make('needs-service', 'Needs service', { condition: 'needsService' }),
    make('losing-money', 'Losing money', { profit: 'loss' }),
  ];
}

const BUILT_IN_VIEWS: readonly FleetListSavedView[] = createBuiltInFleetViews();

export function parseSavedFleetViews(raw: string | null): FleetListSavedView[] {
  if (typeof raw !== 'string' || raw.trim() === '') return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isRecord(data) || data.version !== FLEET_VIEWS_STORAGE_VERSION || !Array.isArray(data.views)) {
    return [];
  }
  const names = new Set(BUILT_IN_VIEWS.map((view) => view.name.toLowerCase()));
  const views: FleetListSavedView[] = [];
  for (const entry of data.views) {
    if (!isRecord(entry) || typeof entry.name !== 'string') continue;
    const name = entry.name.trim();
    if (name === '') continue;
    const key = name.toLowerCase();
    if (names.has(key)) continue;
    names.add(key);
    views.push({
      id: `saved:${key}`,
      name,
      builtIn: false,
      filters: normalizeFleetFilters(entry.filters),
      sort: normalizeFleetSort(entry.sort),
    });
  }
  return views;
}

export function serializeSavedFleetViews(views: readonly FleetListSavedView[]): string {
  return JSON.stringify({
    version: FLEET_VIEWS_STORAGE_VERSION,
    views: views
      .filter((view) => !view.builtIn)
      .map((view) => ({
        name: view.name,
        filters: copyFilters(view.filters),
        sort: copySort(view.sort),
      })),
  });
}

// --- Row view model ---

export interface FleetUnitView {
  readonly unitId: number;
  readonly index: number;
  readonly typeId: string;
  readonly typeName: string;
  readonly role: 'loco' | 'wagon' | null;
  readonly vehicleClass: string;
  readonly capacity: number;
  readonly condition: number;
  readonly conditionText: string;
  readonly cargoId: string | null;
  readonly cargoName: string | null;
  readonly cargoAmount: number;
  readonly cargoText: string;
}

export interface FleetRowView {
  readonly vehicleId: number;
  readonly name: string;
  readonly transport: TransportKind;
  readonly transportLabel: string;
  readonly transportIcon: string;
  readonly typeId: string;
  readonly typeName: string;
  readonly vehicleClass: string;
  readonly era: number | null;
  readonly cargoClasses: readonly CargoClass[];
  readonly unitCount: number;
  readonly unitSummary: string;
  readonly units: readonly FleetUnitView[];
  readonly routeId: number | null;
  readonly routeName: string;
  readonly groupId: number | null;
  readonly groupName: string;
  readonly cargoId: string | null;
  readonly cargoName: string;
  readonly cargoAmount: number;
  readonly capacity: number;
  readonly fillRatio: number;
  readonly fillPercent: number;
  readonly cargoText: string;
  readonly hasMixedCargo: boolean;
  readonly status: VehicleStatus;
  readonly statusLabel: string;
  readonly profit: number;
  readonly profitPerDay: number;
  readonly profitText: string;
  readonly alert: string | null;
  readonly hasAlert: boolean;
  readonly alertText: string;
  readonly ageTicks: number;
  readonly ageYears: number;
  readonly ageText: string;
  readonly condition: number;
  readonly conditionText: string;
  readonly needsService: boolean;
}

export interface FleetListViewInput {
  fleet: FleetState;
  registry?: VehicleRegistry;
  filters?: unknown;
  sort?: unknown;
}

export interface FleetListView {
  readonly totalCount: number;
  readonly filteredCount: number;
  readonly filters: FleetListFilters;
  readonly sort: FleetListSort;
  readonly rows: readonly FleetRowView[];
}

function cargoDisplayName(cargoId: string): string {
  try {
    return getCargoType(cargoId).name;
  } catch {
    return cargoId;
  }
}

function resolveType(typeId: string, registry: VehicleRegistry): VehicleType | null {
  return registry.byId.get(typeId) ?? FLEET_VEHICLE_REGISTRY.byId.get(typeId) ?? null;
}

function buildUnitView(
  unit: VehicleState['units'][number],
  index: number,
  registry: VehicleRegistry,
): FleetUnitView {
  const type = resolveType(unit.typeId, registry);
  const role = type && type.transport === 'train' ? type.role : null;
  const capacity = type ? getVehicleCapacity(type) : 0;
  const cargoAmount = unit.cargo ? unit.cargo.amount : 0;
  const cargoId = unit.cargo ? unit.cargo.typeId : null;
  const cargoName = cargoId === null ? null : cargoDisplayName(cargoId);
  const condition = Number.isFinite(unit.condition) ? Math.min(1, Math.max(0, unit.condition)) : 0;
  return {
    unitId: unit.id,
    index,
    typeId: unit.typeId,
    typeName: type ? type.name : unit.typeId,
    role,
    vehicleClass: type ? type.vehicleClass : '',
    capacity,
    condition,
    conditionText: `${Math.round(condition * 100)}%`,
    cargoId,
    cargoName,
    cargoAmount,
    cargoText: cargoAmount > 0 && cargoName !== null ? `${cargoAmount} ${cargoName}` : 'Empty',
  };
}

function buildRow(
  vehicle: VehicleState,
  routeNames: ReadonlyMap<number, string>,
  groupNames: ReadonlyMap<number, string>,
  registry: VehicleRegistry,
): FleetRowView {
  const leadType = resolveType(vehicle.typeId, registry);
  const units = vehicle.units.map((unit, index) => buildUnitView(unit, index, registry));
  let capacity = 0;
  let cargoAmount = 0;
  let condition = 1;
  let ageTicks = 0;
  const cargoTotals = new Map<string, number>();
  const classSet = new Set<CargoClass>();
  for (let i = 0; i < vehicle.units.length; i++) {
    const unit = vehicle.units[i];
    const view = units[i];
    capacity += view.capacity;
    if (unit.cargo && unit.cargo.amount > 0) {
      cargoAmount += unit.cargo.amount;
      cargoTotals.set(unit.cargo.typeId, (cargoTotals.get(unit.cargo.typeId) ?? 0) + unit.cargo.amount);
    }
    if (view.condition < condition) condition = view.condition;
    if (unit.ageTicks > ageTicks) ageTicks = unit.ageTicks;
    const type = resolveType(unit.typeId, registry);
    if (type) {
      // Train locomotives carry no cargo and have no cargo class list.
      const classes = (type as { cargoClasses?: readonly CargoClass[] }).cargoClasses;
      if (Array.isArray(classes)) {
        for (const cls of classes) classSet.add(cls);
      }
    }
  }
  const cargoClasses = CARGO_CLASSES.filter((cls) => classSet.has(cls));
  const cargoIds = [...cargoTotals.keys()];
  const hasMixedCargo = cargoIds.length > 1;
  const cargoId = cargoIds.length === 1 ? cargoIds[0] : null;
  const cargoName =
    cargoIds.length === 0
      ? 'Empty'
      : cargoIds.length === 1
        ? cargoDisplayName(cargoIds[0])
        : 'Mixed';
  const fillRatio = capacity > 0 ? Math.min(1, Math.max(0, cargoAmount / capacity)) : 0;
  const fillPercent = Math.round(fillRatio * 100);
  const cargoText =
    cargoAmount <= 0
      ? 'Empty'
      : `${cargoAmount}/${capacity}${cargoIds.length === 1 ? ` ${cargoName}` : ' mixed'}`;

  const income = Number.isFinite(vehicle.incomeTotal) ? vehicle.incomeTotal : 0;
  const running = Number.isFinite(vehicle.runningCostTotal) ? vehicle.runningCostTotal : 0;
  const net = income - running;
  const profit = Math.round(net);
  const profitPerDay =
    vehicle.ticksActive > 0 ? Math.round((net * SETTINGS.ticksPerDay) / vehicle.ticksActive) : 0;
  const alert = vehicle.alert !== null && vehicle.alert.trim() !== '' ? vehicle.alert : null;
  const ageYears = ageTicks / (SETTINGS.ticksPerDay * 365);
  const unitCount = units.length;
  const unitSummary =
    vehicle.transport === 'train'
      ? unitCount > 1
        ? `${unitCount - 1} ${unitCount - 1 === 1 ? 'wagon' : 'wagons'}`
        : '1 unit'
      : '1 unit';
  const routeId = vehicle.routeId;
  const groupId = vehicle.groupId;

  return {
    vehicleId: vehicle.id,
    name: vehicle.name,
    transport: vehicle.transport,
    transportLabel: FLEET_TRANSPORT_LABELS[vehicle.transport],
    transportIcon: FLEET_TRANSPORT_ICONS[vehicle.transport],
    typeId: vehicle.typeId,
    typeName: leadType ? leadType.name : vehicle.typeId,
    vehicleClass: leadType ? leadType.vehicleClass : '',
    era: leadType ? leadType.era : null,
    cargoClasses,
    unitCount,
    unitSummary,
    units,
    routeId,
    routeName: routeId === null ? '' : (routeNames.get(routeId) ?? ''),
    groupId,
    groupName: groupId === null ? '' : (groupNames.get(groupId) ?? ''),
    cargoId,
    cargoName,
    cargoAmount,
    capacity,
    fillRatio,
    fillPercent,
    cargoText,
    hasMixedCargo,
    status: vehicle.status,
    statusLabel: FLEET_STATUS_LABELS[vehicle.status] ?? vehicle.status,
    profit,
    profitPerDay,
    profitText: `${formatMoney(profit)} (${formatMoney(profitPerDay)}/day)`,
    alert,
    hasAlert: alert !== null,
    alertText: alert ?? '—',
    ageTicks,
    ageYears,
    ageText: `${ageYears.toFixed(1)} yrs`,
    condition,
    conditionText: `${Math.round(condition * 100)}%`,
    needsService: condition < FLEET_SERVICE_CONDITION,
  };
}

export function matchesFleetFilters(row: FleetRowView, filters: FleetListFilters): boolean {
  if (filters.transport !== 'all' && row.transport !== filters.transport) return false;
  if (filters.status !== 'all' && row.status !== filters.status) return false;
  if (filters.alert === 'alert' && !row.hasAlert) return false;
  if (filters.alert === 'clear' && row.hasAlert) return false;
  if (filters.routeId !== 'all' && row.routeId !== filters.routeId) return false;
  if (filters.groupId !== 'all' && row.groupId !== filters.groupId) return false;
  if (filters.vehicleClass !== 'all' && row.vehicleClass !== filters.vehicleClass) return false;
  if (filters.cargoClass !== 'all' && !row.cargoClasses.includes(filters.cargoClass)) return false;
  if (filters.era !== 'all' && row.era !== filters.era) return false;
  if (filters.profit === 'profit' && row.profit <= 0) return false;
  if (filters.profit === 'loss' && row.profit >= 0) return false;
  if (filters.condition === 'needsService' && !row.needsService) return false;
  if (filters.condition === 'good' && row.needsService) return false;
  if (filters.ageMinYears !== null && row.ageYears < filters.ageMinYears) return false;
  if (filters.ageMaxYears !== null && row.ageYears > filters.ageMaxYears) return false;
  return true;
}

function compareText(a: string, b: string): number {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareNumber(a: number, b: number): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function primaryCompare(a: FleetRowView, b: FleetRowView, key: FleetListSortKey): number {
  switch (key) {
    case 'name':
      return compareText(a.name, b.name);
    case 'transport':
      return compareNumber(TRANSPORT_KINDS.indexOf(a.transport), TRANSPORT_KINDS.indexOf(b.transport));
    case 'class': {
      const cls = compareText(a.vehicleClass, b.vehicleClass);
      return cls !== 0 ? cls : compareText(a.typeName, b.typeName);
    }
    case 'units':
      return compareNumber(a.unitCount, b.unitCount);
    case 'route': {
      const route = compareText(a.routeName, b.routeName);
      if (route !== 0) return route;
      return compareNumber(a.routeId ?? -1, b.routeId ?? -1);
    }
    case 'group': {
      const group = compareText(a.groupName, b.groupName);
      if (group !== 0) return group;
      return compareNumber(a.groupId ?? -1, b.groupId ?? -1);
    }
    case 'cargo':
      return compareNumber(a.fillRatio, b.fillRatio);
    case 'status':
      return compareNumber(VEHICLE_STATUSES.indexOf(a.status), VEHICLE_STATUSES.indexOf(b.status));
    case 'profit':
      return compareNumber(a.profit, b.profit);
    case 'alert': {
      if (a.hasAlert !== b.hasAlert) return a.hasAlert ? 1 : -1;
      return compareText(a.alert ?? '', b.alert ?? '');
    }
    case 'age':
      return compareNumber(a.ageTicks, b.ageTicks);
    case 'condition':
      return compareNumber(a.condition, b.condition);
  }
}

export function sortFleetRows(
  rows: readonly FleetRowView[],
  sort: FleetListSort,
): FleetRowView[] {
  const factor = sort.direction === 'desc' ? -1 : 1;
  return rows.slice().sort((a, b) => {
    const primary = primaryCompare(a, b, sort.key) * factor;
    if (primary !== 0) return primary;
    const name = compareText(a.name, b.name);
    if (name !== 0) return name;
    return compareNumber(a.vehicleId, b.vehicleId);
  });
}

// Build the fleet list view model: every vehicle becomes a row, then filters apply and the
// result is sorted with a deterministic vehicle id tie-break. Pure: the fleet is not changed.
export function buildFleetListView(input: FleetListViewInput): FleetListView {
  if (
    !isRecord(input) ||
    !isRecord(input.fleet) ||
    !Array.isArray(input.fleet.vehicles) ||
    !Array.isArray(input.fleet.routes) ||
    !Array.isArray(input.fleet.groups)
  ) {
    throw new TypeError('Fleet list view needs a fleet state with vehicles, routes and groups.');
  }
  const registry = input.registry ?? FLEET_VEHICLE_REGISTRY;
  const filters = normalizeFleetFilters(input.filters);
  const sort = normalizeFleetSort(input.sort);
  const routeNames = new Map<number, string>();
  for (const route of input.fleet.routes) routeNames.set(route.id, route.name);
  const groupNames = new Map<number, string>();
  for (const group of input.fleet.groups) groupNames.set(group.id, group.name);

  const allRows: FleetRowView[] = [];
  for (const vehicle of input.fleet.vehicles) {
    allRows.push(buildRow(vehicle, routeNames, groupNames, registry));
  }
  const filtered = allRows.filter((row) => matchesFleetFilters(row, filters));
  return {
    totalCount: allRows.length,
    filteredCount: filtered.length,
    filters,
    sort,
    rows: sortFleetRows(filtered, sort),
  };
}

// --- Panel ---

export interface FleetListInput {
  fleet: FleetState;
  registry?: VehicleRegistry;
}

export interface FleetListCallbacks {
  onSelect?: (vehicleId: number, row: FleetRowView) => void;
  onSaveViewRequest?: () => void;
}

export interface FleetListPanelOptions {
  storage?: FleetViewStorage | null;
  rowHeight?: number;
  viewportHeight?: number;
  overscan?: number;
}

export interface FleetListPanelStats {
  readonly updates: number;
  readonly skippedUpdates: number;
  readonly flushes: number;
  readonly windowRebuilds: number;
  readonly rowPatches: number;
  readonly renderedRows: number;
}

export interface FleetListSaveViewResult {
  readonly ok: boolean;
  readonly view?: FleetListSavedView;
  readonly persisted?: boolean;
  readonly error?: string;
}

export type FleetListActionResult =
  | { readonly ok: true; readonly view?: FleetListSavedView }
  | { readonly ok: false; readonly error: string };

type FleetListEntry =
  | { readonly kind: 'vehicle'; readonly row: FleetRowView }
  | { readonly kind: 'unit'; readonly row: FleetRowView; readonly unit: FleetUnitView };

function entryKey(entry: FleetListEntry): string {
  return entry.kind === 'vehicle'
    ? `v:${entry.row.vehicleId}`
    : `u:${entry.row.vehicleId}:${entry.unit.index}`;
}

function rowSignature(row: FleetRowView): string {
  const units = row.units
    .map(
      (unit) =>
        `${unit.unitId}:${unit.typeName}:${unit.role ?? ''}:${unit.capacity}:${unit.conditionText}:${unit.cargoId ?? ''}:${unit.cargoAmount}`,
    )
    .join(',');
  return [
    row.name,
    row.transport,
    row.typeName,
    row.vehicleClass,
    row.unitSummary,
    row.routeId ?? '',
    row.routeName,
    row.groupId ?? '',
    row.groupName,
    row.cargoId ?? '',
    row.cargoName,
    row.cargoAmount,
    row.capacity,
    row.fillPercent,
    row.cargoText,
    row.hasMixedCargo ? '1' : '0',
    row.status,
    row.profit,
    row.profitPerDay,
    row.profitText,
    row.alert ?? '',
    row.ageText,
    row.conditionText,
    row.needsService ? '1' : '0',
    units,
  ].join('|');
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

// HTMLCollection has no Array methods in browsers, so copy child elements before searching.
function childElements(parent: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let i = 0; i < parent.children.length; i++) out.push(parent.children[i] as HTMLElement);
  return out;
}

function defaultStorage(): FleetViewStorage | null {
  try {
    const candidate = (globalThis as { localStorage?: FleetViewStorage }).localStorage;
    if (
      candidate &&
      typeof candidate.getItem === 'function' &&
      typeof candidate.setItem === 'function'
    ) {
      return candidate;
    }
  } catch {
    // Storage access can throw in private or sandboxed windows; saved views just stay memory-only.
  }
  return null;
}

function copySavedView(view: FleetListSavedView): FleetListSavedView {
  return copyView(view);
}

function findFilterControlValue(filters: FleetListFilters, filter: string): string {
  switch (filter) {
    case 'transport':
      return filters.transport;
    case 'status':
      return filters.status;
    case 'alert':
      return filters.alert;
    case 'profit':
      return filters.profit;
    case 'condition':
      return filters.condition;
    default:
      return 'all';
  }
}

function patchForFilterControl(filter: string, value: string): Partial<FleetListFilters> {
  switch (filter) {
    case 'transport':
      return { transport: value === 'all' || isTransportKind(value) ? value : 'all' };
    case 'status':
      return { status: value === 'all' || isVehicleStatus(value) ? value : 'all' };
    case 'alert':
      return { alert: value === 'alert' || value === 'clear' ? value : 'all' };
    case 'profit':
      return { profit: value === 'profit' || value === 'loss' ? value : 'all' };
    case 'condition':
      return { condition: value === 'needsService' || value === 'good' ? value : 'all' };
    default:
      return {};
  }
}

export class FleetListPanel {
  readonly id = 'fleetList';

  private readonly callbacks: FleetListCallbacks;
  private readonly storage: FleetViewStorage | null;
  private readonly rowHeight: number;
  private readonly viewportHeight: number;
  private readonly overscan: number;

  private root: HTMLElement | null = null;
  private skeleton: HTMLElement | null = null;
  private viewsEl: HTMLElement | null = null;
  private summaryEl: HTMLElement | null = null;
  private headerEl: HTMLElement | null = null;
  private viewportEl: HTMLElement | null = null;
  private spacerEl: HTMLElement | null = null;
  private rowsEl: HTMLElement | null = null;
  private filterControls = new Map<string, HTMLSelectElement>();

  private input: FleetListInput | null = null;
  private view: FleetListView | null = null;
  private filters: FleetListFilters = createDefaultFleetFilters();
  private sort: FleetListSort = { key: 'name', direction: 'asc' };
  private activeViewId: string | null = 'all';
  private savedViews: FleetListSavedView[] = [];
  private selectedId: number | null = null;
  private expandedIds = new Set<number>();

  private rowSignatures = new Map<number, string>();
  private entrySignatures = new Map<number, string>();
  private dirtyIds = new Set<number>();
  private renderedWindowKey = '';
  private renderedRows: HTMLElement[] = [];
  private vehicleEls = new Map<number, HTMLElement>();
  private entries: FleetListEntry[] = [];
  private lastSpacerHeight = -1;
  private lastSummary = '';
  private lastViewsKey = '';

  private flushScheduled = false;
  private updateCounter = 0;
  private skippedUpdates = 0;
  private flushCounter = 0;
  private windowRebuilds = 0;
  private rowPatches = 0;

  constructor(callbacks: FleetListCallbacks = {}, options: FleetListPanelOptions = {}) {
    this.callbacks = { ...callbacks };
    this.storage = options.storage === undefined ? defaultStorage() : options.storage;
    this.rowHeight =
      typeof options.rowHeight === 'number' && options.rowHeight > 0 ? options.rowHeight : 30;
    this.viewportHeight =
      typeof options.viewportHeight === 'number' && options.viewportHeight > 0
        ? options.viewportHeight
        : 300;
    this.overscan =
      typeof options.overscan === 'number' && options.overscan >= 0 ? Math.floor(options.overscan) : 2;
    this.savedViews = this.loadSavedViews();
  }

  // --- Lifecycle ---

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Fleet list panel needs a root element.');
    }
    if (this.root === root) {
      this.flush();
      return;
    }
    if (this.root) this.detachRoot();
    this.root = root;
    root.addEventListener('click', this.onClick);
    root.addEventListener('change', this.onChange);
    this.skeleton = null;
    this.renderedWindowKey = '';
    this.lastSpacerHeight = -1;
    this.lastSummary = '';
    this.lastViewsKey = '';
    this.flush();
  }

  unmount(): void {
    if (this.root) this.detachRoot();
    this.root = null;
    this.skeleton = null;
    this.flushScheduled = false;
  }

  private detachRoot(): void {
    const root = this.root;
    if (!root) return;
    root.removeEventListener('click', this.onClick);
    root.removeEventListener('change', this.onChange);
    if (this.viewportEl) this.viewportEl.removeEventListener('scroll', this.onScroll);
    root.replaceChildren();
    this.rowsEl = null;
    this.vehicleEls.clear();
    this.renderedRows = [];
    this.renderedWindowKey = '';
  }

  // --- Data updates ---

  update(input: FleetListInput): void {
    if (
      !isRecord(input) ||
      !isRecord(input.fleet) ||
      !Array.isArray(input.fleet.vehicles) ||
      !Array.isArray(input.fleet.routes) ||
      !Array.isArray(input.fleet.groups)
    ) {
      throw new TypeError('Fleet list needs a fleet state with vehicles, routes and groups.');
    }
    this.input = input;
    this.updateCounter++;

    // Build the next view once to find out which rows changed. Unchanged frames do zero DOM work.
    const next = buildFleetListView({
      fleet: input.fleet,
      registry: input.registry,
      filters: this.filters,
      sort: this.sort,
    });
    const nextSignatures = new Map<number, string>();
    const nextEntrySignatures = new Map<number, string>();
    const nextIds = new Set<number>();
    for (const row of next.rows) {
      nextIds.add(row.vehicleId);
      nextEntrySignatures.set(row.vehicleId, rowSignature(row));
    }
    for (const [id, sig] of nextEntrySignatures) nextSignatures.set(id, sig);
    let changed = next.rows.length !== this.view?.rows.length || next.totalCount !== this.view?.totalCount;
    if (!changed) {
      for (const row of next.rows) {
        if (this.entrySignatures.get(row.vehicleId) !== nextEntrySignatures.get(row.vehicleId)) {
          changed = true;
          break;
        }
        if (this.rowSignatures.get(row.vehicleId) !== nextSignatures.get(row.vehicleId)) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) {
      // Keep the latest fleet reference for later selection/expansion work without touching DOM.
      this.view = next;
      this.skippedUpdates++;
      return;
    }

    // Keep earlier dirty rows until the batched flush runs, so several updates in one frame
    // all get patched. Comparing against the previous pending signatures finds each new change.
    const previousSignatures = this.entrySignatures;
    for (const [id, sig] of nextEntrySignatures) {
      if (previousSignatures.get(id) !== sig) this.dirtyIds.add(id);
    }
    for (const id of previousSignatures.keys()) {
      if (!nextIds.has(id)) this.dirtyIds.add(id);
    }
    this.rowSignatures = nextSignatures;
    this.entrySignatures = nextEntrySignatures;
    this.view = next;
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushScheduled || !this.root) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      if (!this.flushScheduled) return;
      this.flushScheduled = false;
      this.flush();
    });
  }

  // Apply pending DOM writes now. Safe to call at any time.
  flush(): void {
    this.flushScheduled = false;
    const root = this.root;
    const input = this.input;
    if (!root || !input) return;
    this.ensureSkeleton();
    const view = buildFleetListView({
      fleet: input.fleet,
      registry: input.registry,
      filters: this.filters,
      sort: this.sort,
    });
    this.view = view;

    const signatures = new Map<number, string>();
    const entrySignatures = new Map<number, string>();
    for (const row of view.rows) {
      const sig = rowSignature(row);
      signatures.set(row.vehicleId, sig);
      entrySignatures.set(row.vehicleId, sig);
    }
    this.rowSignatures = signatures;
    this.entrySignatures = entrySignatures;

    this.renderViews();
    this.renderSummary(view);
    this.renderSortHeaders();
    this.syncFilterControls();

    this.entries = this.buildEntries(view.rows);
    const rebuildForExpandedDirty =
      this.dirtyIds.size > 0 &&
      [...this.dirtyIds].some((id) => this.expandedIds.has(id) && this.vehicleEls.has(id));
    const rebuilt = this.renderWindow(rebuildForExpandedDirty);
    if (!rebuilt) {
      let patches = 0;
      for (const id of this.dirtyIds) {
        const el = this.vehicleEls.get(id);
        const row = view.rows.find((candidate) => candidate.vehicleId === id);
        if (!el || !row) continue;
        this.patchVehicleRow(el, row);
        patches++;
      }
      this.rowPatches += patches;
    }
    this.dirtyIds.clear();
    this.flushCounter++;
  }

  // --- Query and user actions ---

  getView(): FleetListView | null {
    return this.view;
  }

  getFilters(): FleetListFilters {
    return copyFilters(this.filters);
  }

  getSort(): FleetListSort {
    return copySort(this.sort);
  }

  getActiveViewId(): string | null {
    return this.activeViewId;
  }

  getSelectedId(): number | null {
    return this.selectedId;
  }

  getExpandedIds(): number[] {
    return [...this.expandedIds].sort((a, b) => a - b);
  }

  getStat(): FleetListPanelStats {
    return {
      updates: this.updateCounter,
      skippedUpdates: this.skippedUpdates,
      flushes: this.flushCounter,
      windowRebuilds: this.windowRebuilds,
      rowPatches: this.rowPatches,
      renderedRows: this.renderedRows.length,
    };
  }

  getRenderedVehicleIds(): number[] {
    return this.renderedRows
      .filter((el) => !el.classList.contains('fleet-unit-row'))
      .map((el) => Number(el.dataset.vehicleId));
  }

  getViews(): FleetListSavedView[] {
    return [...BUILT_IN_VIEWS.map(copySavedView), ...this.savedViews.map(copySavedView)];
  }

  getSavedViews(): FleetListSavedView[] {
    return this.savedViews.map(copySavedView);
  }

  setFilters(raw: unknown): void {
    const next = normalizeFleetFilters(raw);
    if (filtersEqual(next, this.filters) && this.activeViewId === null) return;
    this.filters = next;
    this.activeViewId = null;
    this.flush();
  }

  patchFilters(patch: Partial<FleetListFilters>): void {
    this.setFilters({ ...this.filters, ...patch });
  }

  resetFilters(): void {
    this.setFilters(createDefaultFleetFilters());
  }

  setSort(rawSort: unknown): void {
    const next = normalizeFleetSort(rawSort);
    if (next.key === this.sort.key && next.direction === this.sort.direction && this.activeViewId === null) {
      return;
    }
    this.sort = next;
    this.activeViewId = null;
    this.flush();
  }

  toggleSort(key: FleetListSortKey): void {
    if (!(FLEET_SORT_KEYS as readonly string[]).includes(key)) return;
    const direction: FleetSortDirection = this.sort.key === key && this.sort.direction === 'asc' ? 'desc' : 'asc';
    this.setSort({ key, direction });
  }

  applyView(viewId: string): FleetListActionResult {
    const view = this.findView(viewId);
    if (!view) return { ok: false, error: `Unknown fleet view: ${String(viewId)}.` };
    this.filters = copyFilters(view.filters);
    this.sort = copySort(view.sort);
    this.activeViewId = view.id;
    this.flush();
    return { ok: true, view: copySavedView(view) };
  }

  saveCurrentView(name: string): FleetListSaveViewResult {
    if (typeof name !== 'string' || name.trim() === '') {
      return { ok: false, error: 'View name must be a non-empty string.' };
    }
    const trimmed = name.trim();
    const key = trimmed.toLowerCase();
    const taken = [...BUILT_IN_VIEWS, ...this.savedViews].some((view) => view.name.toLowerCase() === key);
    if (taken) return { ok: false, error: `A view named "${trimmed}" already exists.` };
    const view: FleetListSavedView = {
      id: `saved:${key}`,
      name: trimmed,
      builtIn: false,
      filters: copyFilters(this.filters),
      sort: copySort(this.sort),
    };
    this.savedViews.push(view);
    const persisted = this.persistSavedViews();
    this.renderViews();
    return { ok: true, view: copySavedView(view), persisted };
  }

  deleteSavedView(viewId: string): FleetListActionResult {
    const builtIn = BUILT_IN_VIEWS.find((view) => view.id === viewId);
    if (builtIn) return { ok: false, error: 'Built-in views cannot be deleted.' };
    const index = this.savedViews.findIndex((view) => view.id === viewId);
    if (index === -1) return { ok: false, error: `Unknown fleet view: ${String(viewId)}.` };
    const [removed] = this.savedViews.splice(index, 1);
    if (this.activeViewId === viewId) this.activeViewId = null;
    this.persistSavedViews();
    this.renderViews();
    return { ok: true, view: copySavedView(removed) };
  }

  selectVehicle(vehicleId: number | null): boolean {
    if (vehicleId !== null) {
      if (!Number.isInteger(vehicleId) || !this.hasVehicle(vehicleId)) return false;
    }
    if (this.selectedId === vehicleId) return true;
    this.selectedId = vehicleId;
    this.applySelection();
    if (vehicleId !== null) {
      const row = this.view?.rows.find((candidate) => candidate.vehicleId === vehicleId);
      if (row) this.callbacks.onSelect?.(vehicleId, row);
    }
    return true;
  }

  setExpanded(vehicleId: number, expanded: boolean): boolean {
    if (!Number.isInteger(vehicleId) || !this.hasVehicle(vehicleId)) return false;
    const has = this.expandedIds.has(vehicleId);
    if (expanded === has) return true;
    if (expanded) this.expandedIds.add(vehicleId);
    else this.expandedIds.delete(vehicleId);
    this.flush();
    return true;
  }

  toggleExpanded(vehicleId: number): boolean {
    return this.setExpanded(vehicleId, !this.expandedIds.has(vehicleId));
  }

  // Scroll to a row index and render that window right away.
  scrollToRow(rowIndex: number): void {
    const viewport = this.viewportEl;
    if (!viewport) return;
    const index = Math.max(0, Math.floor(Number.isFinite(rowIndex) ? rowIndex : 0));
    viewport.scrollTop = index * this.rowHeight;
    this.handleScroll();
  }

  // --- Skeleton ---

  private ensureSkeleton(): void {
    if (this.skeleton || !this.root) return;
    const root = this.root;
    root.replaceChildren();
    const panel = makeEl('div', 'fleet-list');
    const toolbar = makeEl('div', 'fleet-list-toolbar');
    const views = makeEl('div', 'fleet-list-views');
    views.setAttribute('role', 'tablist');
    const saveButton = makeEl('button', 'fleet-list-save-view');
    saveButton.type = 'button';
    saveButton.dataset.action = 'save-view';
    saveButton.textContent = 'Save view…';
    saveButton.title = 'Save the current filters and sort as a fleet view';
    toolbar.append(views, saveButton);

    const controls = makeEl('div', 'fleet-list-controls');
    controls.append(
      this.makeFilterSelect('transport', 'Transport', [
        ['all', 'All transport'],
        ['truck', 'Trucks'],
        ['train', 'Trains'],
        ['plane', 'Planes'],
        ['boat', 'Boats'],
      ]),
      this.makeFilterSelect('status', 'Status', [
        ['all', 'All statuses'],
        ...VEHICLE_STATUSES.map((status): [string, string] => [status, FLEET_STATUS_LABELS[status]]),
      ]),
      this.makeFilterSelect('alert', 'Alerts', [
        ['all', 'All alerts'],
        ['alert', 'With alert'],
        ['clear', 'No alert'],
      ]),
      this.makeFilterSelect('profit', 'Profit', [
        ['all', 'All profit'],
        ['profit', 'Making profit'],
        ['loss', 'Losing money'],
      ]),
      this.makeFilterSelect('condition', 'Condition', [
        ['all', 'All condition'],
        ['needsService', 'Needs service'],
        ['good', 'Good condition'],
      ]),
    );
    const reset = makeEl('button', 'fleet-list-reset');
    reset.type = 'button';
    reset.dataset.action = 'reset-filters';
    reset.textContent = 'Reset filters';
    controls.append(reset);

    const summary = makeEl('p', 'fleet-list-summary');

    const header = makeEl('div', 'fleet-list-header');
    header.setAttribute('role', 'row');
    for (const column of FLEET_LIST_COLUMNS) {
      const button = makeEl('button', 'fleet-list-sort');
      button.type = 'button';
      button.dataset.action = 'sort';
      button.dataset.sortKey = column;
      button.dataset.column = column;
      button.textContent = FLEET_LIST_COLUMN_LABELS[column];
      header.append(button);
    }

    const viewport = makeEl('div', 'fleet-list-viewport');
    viewport.setAttribute('role', 'grid');
    viewport.setAttribute('tabindex', '0');
    viewport.style.height = `${this.viewportHeight}px`;
    viewport.style.overflowY = 'auto';
    viewport.style.position = 'relative';
    const spacer = makeEl('div', 'fleet-list-spacer');
    spacer.style.position = 'relative';
    const rows = makeEl('div', 'fleet-list-rows');
    rows.style.position = 'absolute';
    rows.style.left = '0';
    rows.style.right = '0';
    spacer.append(rows);
    viewport.append(spacer);
    viewport.addEventListener('scroll', this.onScroll);

    panel.append(toolbar, controls, summary, header, viewport);
    root.append(panel);

    this.skeleton = panel;
    this.viewsEl = views;
    this.summaryEl = summary;
    this.headerEl = header;
    this.viewportEl = viewport;
    this.spacerEl = spacer;
    this.rowsEl = rows;
    this.lastSummary = '';
    this.lastViewsKey = '';
    this.lastSpacerHeight = -1;
  }

  private makeFilterSelect(filter: string, label: string, options: Array<[string, string]>): HTMLSelectElement {
    const select = document.createElement('select');
    select.className = 'fleet-list-filter';
    select.dataset.filter = filter;
    select.title = label;
    select.setAttribute('aria-label', label);
    for (const [value, text] of options) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      select.append(option);
    }
    select.value = 'all';
    this.filterControls.set(filter, select);
    return select;
  }

  // --- Rendering ---

  private renderViews(): void {
    const views = this.getViews();
    const key = `${this.activeViewId ?? ''}|${views.map((view) => view.id).join(',')}`;
    if (key === this.lastViewsKey || !this.viewsEl) return;
    this.lastViewsKey = key;
    this.viewsEl.replaceChildren();
    for (const view of views) {
      const button = makeEl(
        'button',
        `fleet-list-view${view.id === this.activeViewId ? ' active' : ''}${view.builtIn ? ' built-in' : ' saved'}`,
      );
      button.type = 'button';
      button.dataset.action = 'view';
      button.dataset.viewId = view.id;
      button.textContent = view.name;
      button.title = view.builtIn ? `${view.name} view` : `Saved view: ${view.name}`;
      if (view.id === this.activeViewId) button.setAttribute('aria-pressed', 'true');
      this.viewsEl.append(button);
      if (!view.builtIn) {
        const remove = makeEl('button', 'fleet-list-delete-view');
        remove.type = 'button';
        remove.dataset.action = 'delete-view';
        remove.dataset.viewId = view.id;
        remove.textContent = '×';
        remove.title = `Delete saved view ${view.name}`;
        this.viewsEl.append(remove);
      }
    }
  }

  private renderSummary(view: FleetListView): void {
    if (!this.summaryEl) return;
    const text = `Showing ${view.filteredCount} of ${view.totalCount} vehicles`;
    if (text === this.lastSummary) return;
    this.lastSummary = text;
    this.summaryEl.textContent = text;
  }

  private renderSortHeaders(): void {
    if (!this.headerEl) return;
    for (const child of this.headerEl.children) {
      const button = child as HTMLElement;
      const key = button.dataset.sortKey as FleetListSortKey | undefined;
      if (!key) continue;
      const active = key === this.sort.key;
      button.classList.toggle('active', active);
      const arrow = active ? (this.sort.direction === 'asc' ? ' ↑' : ' ↓') : '';
      button.textContent = `${FLEET_LIST_COLUMN_LABELS[key]}${arrow}`;
      if (active) button.dataset.sortDirection = this.sort.direction;
      else delete button.dataset.sortDirection;
    }
  }

  private syncFilterControls(): void {
    for (const [filter, select] of this.filterControls) {
      const value = findFilterControlValue(this.filters, filter);
      if (select.value !== value) select.value = value;
    }
  }

  private buildEntries(rows: readonly FleetRowView[]): FleetListEntry[] {
    const entries: FleetListEntry[] = [];
    for (const row of rows) {
      entries.push({ kind: 'vehicle', row });
      if (this.expandedIds.has(row.vehicleId) && row.units.length > 1) {
        for (const unit of row.units) entries.push({ kind: 'unit', row, unit });
      }
    }
    return entries;
  }

  private windowFor(entryCount: number): { start: number; end: number } {
    const scrollTop = this.viewportEl ? Math.max(0, this.viewportEl.scrollTop) : 0;
    const first = Math.floor(scrollTop / this.rowHeight);
    const visible = Math.ceil(this.viewportHeight / this.rowHeight);
    const start = Math.max(0, first - this.overscan);
    const end = Math.min(entryCount, first + visible + this.overscan + 1);
    return { start, end };
  }

  private renderWindow(force: boolean): boolean {
    const rowsEl = this.rowsEl;
    const spacer = this.spacerEl;
    if (!rowsEl || !spacer) return false;
    const totalHeight = this.entries.length * this.rowHeight;
    if (totalHeight !== this.lastSpacerHeight) {
      this.lastSpacerHeight = totalHeight;
      spacer.style.height = `${totalHeight}px`;
    }
    const { start, end } = this.windowFor(this.entries.length);
    const windowEntries = this.entries.slice(start, end);
    const key = `${start}:${end}:${windowEntries.map(entryKey).join('|')}`;
    if (!force && key === this.renderedWindowKey) return false;

    rowsEl.style.top = `${start * this.rowHeight}px`;
    rowsEl.replaceChildren();
    this.renderedRows = [];
    this.vehicleEls.clear();
    for (const entry of windowEntries) {
      const el =
        entry.kind === 'vehicle'
          ? this.createVehicleRow(entry.row)
          : this.createUnitRow(entry.row, entry.unit);
      if (entry.kind === 'vehicle') this.vehicleEls.set(entry.row.vehicleId, el);
      rowsEl.append(el);
      this.renderedRows.push(el);
    }
    this.renderedWindowKey = key;
    this.windowRebuilds++;
    this.applySelection();
    return true;
  }

  private createVehicleRow(row: FleetRowView): HTMLElement {
    const el = makeEl('div', 'fleet-row');
    el.dataset.vehicleId = String(row.vehicleId);
    el.dataset.transport = row.transport;
    el.dataset.status = row.status;
    el.setAttribute('role', 'row');
    if (row.hasAlert) el.classList.add('has-alert');
    const cells = new Map<FleetListColumn, HTMLElement>();
    for (const column of FLEET_LIST_COLUMNS) {
      const cell = makeEl('span', `fleet-cell fleet-cell-${column}`);
      cell.dataset.column = column;
      cells.set(column, cell);
    }
    const nameCell = cells.get('name') as HTMLElement;
    if (row.transport === 'train' && row.units.length > 1) {
      const expand = makeEl('button', 'fleet-expand');
      expand.type = 'button';
      expand.dataset.action = 'expand';
      expand.dataset.vehicleId = String(row.vehicleId);
      expand.title = 'Show train units';
      expand.textContent = this.expandedIds.has(row.vehicleId) ? '▾' : '▸';
      expand.disabled = false;
      nameCell.append(expand);
    }
    const nameText = makeEl('span', 'fleet-row-name');
    nameCell.append(nameText);
    const cargoCell = cells.get('cargo') as HTMLElement;
    const cargoBar = makeEl('span', 'fleet-cargo-bar');
    const cargoFill = makeEl('span', 'fleet-cargo-fill');
    cargoBar.append(cargoFill);
    const cargoText = makeEl('span', 'fleet-cargo-text');
    cargoCell.append(cargoBar, cargoText);
    const alertCell = cells.get('alert') as HTMLElement;
    const alertBadge = makeEl('span', 'fleet-alert-badge');
    alertCell.append(alertBadge);
    for (const column of FLEET_LIST_COLUMNS) el.append(cells.get(column) as HTMLElement);
    this.patchVehicleRow(el, row);
    return el;
  }

  private patchVehicleRow(el: HTMLElement, row: FleetRowView): void {
    const cells = new Map<string, HTMLElement>();
    for (const child of el.children) {
      const column = (child as HTMLElement).dataset?.column;
      if (column) cells.set(column, child as HTMLElement);
    }
    el.dataset.transport = row.transport;
    el.dataset.status = row.status;
    el.classList.toggle('has-alert', row.hasAlert);
    el.classList.toggle('selected', this.selectedId === row.vehicleId);
    el.classList.toggle('expanded', this.expandedIds.has(row.vehicleId));

    const setText = (column: FleetListColumn, text: string): void => {
      const cell = cells.get(column);
      if (cell) cell.textContent = text;
    };
    const nameCell = cells.get('name');
    if (nameCell) {
      const children = childElements(nameCell);
      const expand = children.find((child) => child.dataset?.action === 'expand');
      const nameText = children.find((child) => child.dataset?.action !== 'expand');
      if (expand) {
        const expanded = this.expandedIds.has(row.vehicleId);
        expand.textContent = expanded ? '▾' : '▸';
        expand.title = expanded ? 'Hide train units' : 'Show train units';
      }
      if (nameText) nameText.textContent = row.name;
    }
    const transportCell = cells.get('transport');
    if (transportCell) transportCell.textContent = `${row.transportIcon} ${row.transportLabel}`;
    const classCell = cells.get('class');
    if (classCell) classCell.textContent = row.vehicleClass ? `${row.typeName} (${row.vehicleClass})` : row.typeName;
    setText('units', row.unitSummary);
    setText('route', row.routeName || '—');
    setText('group', row.groupName || '—');
    const cargoCell = cells.get('cargo');
    if (cargoCell) {
      const children = childElements(cargoCell);
      const bar = children.find((child) => child.classList.contains('fleet-cargo-bar'));
      const fill = bar ? childElements(bar)[0] : undefined;
      if (fill) fill.style.width = `${row.fillPercent}%`;
      if (bar) {
        bar.classList.toggle('full', row.fillPercent >= 100);
        bar.classList.toggle('mixed', row.hasMixedCargo);
      }
      const text = children.find((child) => child.classList.contains('fleet-cargo-text'));
      if (text) text.textContent = row.cargoText;
    }
    const statusCell = cells.get('status');
    if (statusCell) statusCell.textContent = row.statusLabel;
    const profitCell = cells.get('profit');
    if (profitCell) {
      profitCell.textContent = row.profitText;
      profitCell.classList.toggle('negative', row.profit < 0);
      profitCell.classList.toggle('positive', row.profit > 0);
    }
    const alertCell = cells.get('alert');
    if (alertCell) {
      const badge = childElements(alertCell).find((child) =>
        child.classList.contains('fleet-alert-badge'),
      );
      if (badge) badge.textContent = row.hasAlert ? `⚠ ${row.alertText}` : '—';
      alertCell.classList.toggle('has-alert', row.hasAlert);
    }
    setText('age', row.ageText);
    const conditionCell = cells.get('condition');
    if (conditionCell) {
      conditionCell.textContent = row.conditionText;
      conditionCell.classList.toggle('low', row.needsService);
    }
  }

  private createUnitRow(row: FleetRowView, unit: FleetUnitView): HTMLElement {
    const el = makeEl('div', 'fleet-row fleet-unit-row');
    el.dataset.unitOf = String(row.vehicleId);
    el.dataset.unitId = String(unit.unitId);
    el.setAttribute('role', 'row');
    const label = makeEl('span', 'fleet-cell fleet-cell-name');
    label.textContent = `↳ Unit ${unit.index + 1}: ${unit.typeName}${unit.role ? ` (${unit.role})` : ''}`;
    const cargo = makeEl('span', 'fleet-cell fleet-cell-cargo');
    cargo.textContent =
      unit.capacity > 0 ? `${unit.cargoText} / ${unit.capacity}` : unit.cargoText;
    const condition = makeEl('span', 'fleet-cell fleet-cell-condition');
    condition.textContent = unit.conditionText;
    if (unit.condition < FLEET_SERVICE_CONDITION) condition.classList.add('low');
    el.append(label, cargo, condition);
    return el;
  }

  private applySelection(): void {
    for (const el of this.renderedRows) {
      if (el.classList.contains('fleet-unit-row')) continue;
      const id = Number(el.dataset.vehicleId);
      el.classList.toggle('selected', this.selectedId !== null && id === this.selectedId);
    }
  }

  // --- Events ---

  private handleScroll(): void {
    if (!this.root || !this.viewportEl) return;
    this.renderWindow(false);
  }

  private readonly onScroll = (): void => {
    this.handleScroll();
  };

  private findAction(target: EventTarget | null): HTMLElement | null {
    let node = target as HTMLElement | null;
    const root = this.root;
    while (node && node !== root) {
      if (node.dataset && typeof node.dataset.action === 'string') return node;
      node = node.parentElement;
    }
    return null;
  }

  private findRow(target: EventTarget | null): HTMLElement | null {
    let node = target as HTMLElement | null;
    const root = this.root;
    while (node && node !== root) {
      if (node.classList && node.classList.contains('fleet-row')) return node;
      node = node.parentElement;
    }
    return null;
  }

  private readonly onClick = (event: Event): void => {
    const actionEl = this.findAction(event.target);
    if (actionEl) {
      const action = actionEl.dataset.action;
      if (action === 'sort') {
        const key = actionEl.dataset.sortKey as FleetListSortKey | undefined;
        if (key) this.toggleSort(key);
        return;
      }
      if (action === 'view') {
        const viewId = actionEl.dataset.viewId;
        if (viewId) this.applyView(viewId);
        return;
      }
      if (action === 'delete-view') {
        const viewId = actionEl.dataset.viewId;
        if (viewId) this.deleteSavedView(viewId);
        return;
      }
      if (action === 'reset-filters') {
        this.resetFilters();
        return;
      }
      if (action === 'save-view') {
        this.callbacks.onSaveViewRequest?.();
        return;
      }
      if (action === 'expand') {
        const id = Number(actionEl.dataset.vehicleId);
        if (Number.isInteger(id)) this.toggleExpanded(id);
        return;
      }
    }
    const rowEl = this.findRow(event.target);
    if (!rowEl || rowEl.classList.contains('fleet-unit-row')) return;
    const id = Number(rowEl.dataset.vehicleId);
    if (Number.isInteger(id)) this.selectVehicle(id);
  };

  private readonly onChange = (event: Event): void => {
    const target = event.target as HTMLSelectElement | null;
    if (!target || !target.dataset || typeof target.dataset.filter !== 'string') return;
    const patch = patchForFilterControl(target.dataset.filter, String(target.value));
    if (Object.keys(patch).length > 0) this.patchFilters(patch);
  };

  // --- Saved views storage ---

  private findView(viewId: string): FleetListSavedView | null {
    const builtIn = BUILT_IN_VIEWS.find((view) => view.id === viewId);
    if (builtIn) return builtIn;
    return this.savedViews.find((view) => view.id === viewId) ?? null;
  }

  private loadSavedViews(): FleetListSavedView[] {
    if (!this.storage) return [];
    try {
      return parseSavedFleetViews(this.storage.getItem(FLEET_VIEWS_STORAGE_KEY));
    } catch {
      return [];
    }
  }

  private persistSavedViews(): boolean {
    if (!this.storage) return false;
    try {
      this.storage.setItem(FLEET_VIEWS_STORAGE_KEY, serializeSavedFleetViews(this.savedViews));
      return true;
    } catch {
      return false;
    }
  }

  private hasVehicle(vehicleId: number): boolean {
    const vehicles = this.input?.fleet.vehicles;
    return Array.isArray(vehicles) && vehicles.some((vehicle) => vehicle.id === vehicleId);
  }
}

export function createFleetListPanel(
  callbacks: FleetListCallbacks = {},
  options: FleetListPanelOptions = {},
): FleetListPanel {
  return new FleetListPanel(callbacks, options);
}
