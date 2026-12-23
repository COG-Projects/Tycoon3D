import { getCargoType } from '../../../data/cargoTypes';
import { SETTINGS } from '../../../data/settings';
import type { VehicleType } from '../../../data/vehicles/types';
import { FLEET_VEHICLE_REGISTRY } from '../../../sim/fleet/actions';
import { getVehicleCapacity } from '../../../sim/fleet/stats';
import {
  CARGO_CLASSES,
  TRANSPORT_KINDS,
  VEHICLE_STATUSES,
  type CargoClass,
  type FleetState,
  type TransportKind,
  type VehicleState,
  type VehicleStatus,
} from '../../../sim/fleet/types';
import type { VehicleRegistry } from '../../../sim/unlocks/registry';
import { formatMoney } from '../../core/widgets';
import { isRecord, normalizeFleetFilters, normalizeFleetSort } from './filters';
import {
  FLEET_SERVICE_CONDITION,
  FLEET_STATUS_LABELS,
  FLEET_TRANSPORT_ICONS,
  FLEET_TRANSPORT_LABELS,
  type FleetListFilters,
  type FleetListSort,
  type FleetListSortKey,
} from './types';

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
