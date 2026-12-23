import {
  isCargoClass,
  isTransportKind,
  isVehicleStatus,
} from '../../../sim/fleet/types';
import {
  FLEET_SORT_KEYS,
  FLEET_VIEWS_STORAGE_VERSION,
  type FleetListFilters,
  type FleetListSavedView,
  type FleetListSort,
  type FleetListSortKey,
} from './types';

// --- Pure helpers ---

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function copyFilters(filters: FleetListFilters): FleetListFilters {
  return { ...filters };
}

export function copySort(sort: FleetListSort): FleetListSort {
  return { key: sort.key, direction: sort.direction };
}

export function copyView(view: FleetListSavedView): FleetListSavedView {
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

export const BUILT_IN_VIEWS: readonly FleetListSavedView[] = createBuiltInFleetViews();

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
