import type { CargoClass, FleetState, TransportKind, VehicleStatus } from '../../../sim/fleet/types';
import type { VehicleRegistry } from '../../../sim/unlocks/registry';
import type { FleetRowView } from './rows';

// FLT-007 fleet list constants and public panel contracts.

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

// --- Panel contracts ---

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
