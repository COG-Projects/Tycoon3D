// VEH-012 dealership filters and comparison. Pure TypeScript, no Three.js.
//
// Filters are plain data so they can be used by the dealership panel, keyboard handlers and
// screen readers. Every filter is optional; an unset filter accepts every vehicle. Availability
// is derived from unlock progress for the current game year.

import {
  isBoatVehicleType,
  isPlaneVehicleType,
  type CargoClass,
  type TransportKind,
  type VehicleClass,
  type VehicleEra,
  type VehicleType,
} from '../../data/vehicles/types';
import type { UnlockState } from '../../sim/fleet/types';
import { computeUnlockProgress } from '../../sim/unlocks/registry';

export type DealershipAvailability = 'available' | 'locked' | 'all';

export interface DealershipFilterCriteria {
  transport?: TransportKind | null;
  vehicleClass?: VehicleClass | null;
  era?: VehicleEra | null;
  cargoClass?: CargoClass | null;
  availability?: DealershipAvailability;
  // Plane-only range filter in tiles.
  minRange?: number | null;
  maxRange?: number | null;
  // Boat-only draft filter.
  draft?: number | null;
  // Plane-only airport filter.
  airport?: string | null;
  // Text search over id, name and description.
  query?: string | null;
}

export const DEALERSHIP_FILTER_KEYS = [
  'transport',
  'vehicleClass',
  'era',
  'cargoClass',
  'availability',
  'minRange',
  'maxRange',
  'draft',
  'airport',
  'query',
] as const;

export const DEALERSHIP_AVAILABILITIES: readonly DealershipAvailability[] = ['all', 'available', 'locked'];

export function isDealershipAvailability(value: unknown): value is DealershipAvailability {
  return typeof value === 'string' && (DEALERSHIP_AVAILABILITIES as readonly string[]).includes(value);
}

export function normalizeDealershipFilterCriteria(raw: unknown): DealershipFilterCriteria {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Dealership filter criteria must be an object.');
  }
  const record = raw as Record<string, unknown>;
  const criteria: DealershipFilterCriteria = {};
  if (record.transport !== undefined && record.transport !== null) {
    if (typeof record.transport !== 'string') throw new Error('Dealership filter transport must be a string or null.');
    criteria.transport = record.transport as TransportKind;
  }
  if (record.vehicleClass !== undefined && record.vehicleClass !== null) {
    if (typeof record.vehicleClass !== 'string') throw new Error('Dealership filter vehicleClass must be a string or null.');
    criteria.vehicleClass = record.vehicleClass as VehicleClass;
  }
  if (record.era !== undefined && record.era !== null) {
    if (typeof record.era !== 'number' || !Number.isInteger(record.era)) {
      throw new Error('Dealership filter era must be an integer or null.');
    }
    criteria.era = record.era as VehicleEra;
  }
  if (record.cargoClass !== undefined && record.cargoClass !== null) {
    if (typeof record.cargoClass !== 'string') throw new Error('Dealership filter cargoClass must be a string or null.');
    criteria.cargoClass = record.cargoClass as CargoClass;
  }
  if (record.availability !== undefined && record.availability !== null) {
    if (!isDealershipAvailability(record.availability)) {
      throw new Error('Dealership filter availability must be all, available or locked.');
    }
    criteria.availability = record.availability;
  }
  if (record.minRange !== undefined && record.minRange !== null) {
    if (typeof record.minRange !== 'number' || !Number.isFinite(record.minRange) || record.minRange < 0) {
      throw new Error('Dealership filter minRange must be a non-negative number or null.');
    }
    criteria.minRange = record.minRange;
  }
  if (record.maxRange !== undefined && record.maxRange !== null) {
    if (typeof record.maxRange !== 'number' || !Number.isFinite(record.maxRange) || record.maxRange < 0) {
      throw new Error('Dealership filter maxRange must be a non-negative number or null.');
    }
    criteria.maxRange = record.maxRange;
  }
  if (record.draft !== undefined && record.draft !== null) {
    if (typeof record.draft !== 'number' || !Number.isInteger(record.draft) || record.draft < 0) {
      throw new Error('Dealership filter draft must be a non-negative integer or null.');
    }
    criteria.draft = record.draft;
  }
  if (record.airport !== undefined && record.airport !== null) {
    if (typeof record.airport !== 'string') throw new Error('Dealership filter airport must be a string or null.');
    criteria.airport = record.airport;
  }
  if (record.query !== undefined && record.query !== null) {
    if (typeof record.query !== 'string') throw new Error('Dealership filter query must be a string or null.');
    criteria.query = record.query;
  }
  return criteria;
}

export function dealershipAvailability(
  type: VehicleType,
  unlockState: UnlockState,
  year: number,
): 'available' | 'locked' {
  return computeUnlockProgress(type, unlockState, year).unlocked ? 'available' : 'locked';
}

function vehicleRange(type: VehicleType): number | null {
  return isPlaneVehicleType(type) ? type.range : null;
}

function vehicleDraft(type: VehicleType): number | null {
  return isBoatVehicleType(type) ? type.draft : null;
}

function vehicleAirport(type: VehicleType): string | null {
  return isPlaneVehicleType(type) ? type.minAirport : null;
}

function cargoClassesOf(type: VehicleType): readonly CargoClass[] {
  return 'cargoClasses' in type ? (type.cargoClasses as readonly CargoClass[]) : [];
}

function matchesTransport(type: VehicleType, criteria: DealershipFilterCriteria): boolean {
  if (criteria.transport === undefined || criteria.transport === null) return true;
  return type.transport === criteria.transport;
}

function matchesClass(type: VehicleType, criteria: DealershipFilterCriteria): boolean {
  if (criteria.vehicleClass === undefined || criteria.vehicleClass === null) return true;
  return type.vehicleClass === criteria.vehicleClass;
}

function matchesEra(type: VehicleType, criteria: DealershipFilterCriteria): boolean {
  if (criteria.era === undefined || criteria.era === null) return true;
  return type.era === criteria.era;
}

function matchesCargo(type: VehicleType, criteria: DealershipFilterCriteria): boolean {
  if (criteria.cargoClass === undefined || criteria.cargoClass === null) return true;
      return cargoClassesOf(type).includes(criteria.cargoClass as CargoClass);
}

function matchesAvailability(
  type: VehicleType,
  unlockState: UnlockState,
  year: number,
  criteria: DealershipFilterCriteria,
): boolean {
  const availability = criteria.availability ?? 'all';
  if (availability === 'all') return true;
  return dealershipAvailability(type, unlockState, year) === availability;
}

function matchesRange(type: VehicleType, criteria: DealershipFilterCriteria): boolean {
  const range = vehicleRange(type);
  if (range === null) {
    return criteria.minRange === undefined || criteria.minRange === null || criteria.minRange <= 0;
  }
  if (criteria.minRange !== undefined && criteria.minRange !== null && range < criteria.minRange) return false;
  if (criteria.maxRange !== undefined && criteria.maxRange !== null && range > criteria.maxRange) return false;
  return true;
}

function matchesDraft(type: VehicleType, criteria: DealershipFilterCriteria): boolean {
  if (criteria.draft === undefined || criteria.draft === null) return true;
  const draft = vehicleDraft(type);
  return draft !== null && draft === criteria.draft;
}

function matchesAirport(type: VehicleType, criteria: DealershipFilterCriteria): boolean {
  if (criteria.airport === undefined || criteria.airport === null) return true;
  const airport = vehicleAirport(type);
  return airport !== null && airport === criteria.airport;
}

function matchesQuery(type: VehicleType, criteria: DealershipFilterCriteria): boolean {
  if (criteria.query === undefined || criteria.query === null || criteria.query.trim().length === 0) return true;
  const query = criteria.query.trim().toLowerCase();
  return (
    type.id.toLowerCase().includes(query) ||
    type.name.toLowerCase().includes(query) ||
    type.description.toLowerCase().includes(query)
  );
}

export function matchesDealershipFilter(
  type: VehicleType,
  unlockState: UnlockState,
  year: number,
  criteria: DealershipFilterCriteria = {},
): boolean {
  const normalized = normalizeDealershipFilterCriteria(criteria);
  return (
    matchesTransport(type, normalized) &&
    matchesClass(type, normalized) &&
    matchesEra(type, normalized) &&
    matchesCargo(type, normalized) &&
    matchesAvailability(type, unlockState, year, normalized) &&
    matchesRange(type, normalized) &&
    matchesDraft(type, normalized) &&
    matchesAirport(type, normalized) &&
    matchesQuery(type, normalized)
  );
}

export function filterDealershipVehicles(
  types: readonly VehicleType[],
  unlockState: UnlockState,
  year: number,
  criteria: DealershipFilterCriteria = {},
): VehicleType[] {
  if (!Array.isArray(types)) throw new Error('Dealership vehicle list must be an array.');
  const normalized = normalizeDealershipFilterCriteria(criteria);
  return types.filter((type) => matchesDealershipFilter(type, unlockState, year, normalized));
}

export interface DealershipFilterOption {
  readonly value: string;
  readonly label: string;
  readonly count: number;
}

// Options for one filter dimension, with counts for the current year and unlock state.
export function dealershipFilterOptions(
  types: readonly VehicleType[],
  unlockState: UnlockState,
  year: number,
  dimension: 'transport' | 'vehicleClass' | 'era' | 'cargoClass' | 'availability' | 'airport' | 'draft',
): DealershipFilterOption[] {
  const values = new Map<string, number>();
  for (const type of types) {
    let key: string | null = null;
    switch (dimension) {
      case 'transport':
        key = type.transport;
        break;
      case 'vehicleClass':
        key = type.vehicleClass;
        break;
      case 'era':
        key = String(type.era);
        break;
      case 'cargoClass':
        for (const cargoClass of cargoClassesOf(type)) {
          values.set(cargoClass, (values.get(cargoClass) ?? 0) + 1);
        }
        key = null;
        break;
      case 'availability':
        key = dealershipAvailability(type, unlockState, year);
        break;
      case 'airport': {
        const airport = vehicleAirport(type);
        if (airport !== null) key = airport;
        break;
      }
      case 'draft': {
        const draft = vehicleDraft(type);
        if (draft !== null) key = String(draft);
        break;
      }
    }
    if (key !== null) values.set(key, (values.get(key) ?? 0) + 1);
  }
  return [...values.entries()]
    .map(([value, count]) => ({ value, label: value, count }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export interface DealershipComparisonRow {
  readonly field: string;
  readonly label: string;
  readonly left: string;
  readonly right: string;
  readonly better: 'left' | 'right' | 'equal' | 'n/a';
}

export interface DealershipComparison {
  readonly leftId: string;
  readonly rightId: string;
  readonly leftName: string;
  readonly rightName: string;
  readonly rows: readonly DealershipComparisonRow[];
}

function statValue(type: VehicleType, field: string): number | string {
  switch (field) {
    case 'transport':
      return type.transport;
    case 'vehicleClass':
      return type.vehicleClass;
    case 'era':
      return type.era;
    case 'introYear':
      return type.introYear;
    case 'purchaseCost':
      return type.purchaseCost;
    case 'runningCostPerDay':
      return type.runningCostPerDay;
    case 'reliability':
      return type.reliability;
    case 'capacity':
      return 'capacity' in type ? type.capacity : 0;
    case 'speed':
      return 'speedTilesPerSec' in type
        ? type.speedTilesPerSec
        : 'maxSpeed' in type
          ? type.maxSpeed
          : 0;
    case 'hill':
      return 'hill' in type ? type.hill : 0;
    case 'range':
      return vehicleRange(type) ?? 0;
    case 'draft':
      return vehicleDraft(type) ?? 0;
    case 'airport':
      return vehicleAirport(type) ?? 'n/a';
    case 'cargoClasses':
      return cargoClassesOf(type).join(', ');
    default:
      return '';
  }
}

const COMPARISON_FIELDS: readonly { field: string; label: string; numeric: boolean; higherBetter: boolean }[] = [
  { field: 'transport', label: 'Transport', numeric: false, higherBetter: false },
  { field: 'vehicleClass', label: 'Class', numeric: false, higherBetter: false },
  { field: 'era', label: 'Era', numeric: true, higherBetter: true },
  { field: 'introYear', label: 'Intro year', numeric: true, higherBetter: false },
  { field: 'purchaseCost', label: 'Purchase cost', numeric: true, higherBetter: false },
  { field: 'runningCostPerDay', label: 'Running cost/day', numeric: true, higherBetter: false },
  { field: 'reliability', label: 'Reliability', numeric: true, higherBetter: true },
  { field: 'capacity', label: 'Capacity', numeric: true, higherBetter: true },
  { field: 'speed', label: 'Speed', numeric: true, higherBetter: true },
  { field: 'hill', label: 'Hill', numeric: true, higherBetter: true },
  { field: 'range', label: 'Range', numeric: true, higherBetter: true },
  { field: 'draft', label: 'Draft', numeric: true, higherBetter: false },
  { field: 'airport', label: 'Airport', numeric: false, higherBetter: false },
  { field: 'cargoClasses', label: 'Cargo classes', numeric: false, higherBetter: false },
];

export function compareDealershipVehicles(left: VehicleType, right: VehicleType): DealershipComparison {
  if (!left || !right) throw new Error('Dealership comparison needs two vehicles.');
  const rows: DealershipComparisonRow[] = COMPARISON_FIELDS.map((field) => {
    const leftValue = statValue(left, field.field);
    const rightValue = statValue(right, field.field);
    let better: DealershipComparisonRow['better'] = 'n/a';
    if (field.numeric) {
      if (leftValue === rightValue) better = 'equal';
      else if (field.higherBetter) better = leftValue > rightValue ? 'left' : 'right';
      else better = leftValue < rightValue ? 'left' : 'right';
    } else {
      better = leftValue === rightValue ? 'equal' : 'n/a';
    }
    return {
      field: field.field,
      label: field.label,
      left: String(leftValue),
      right: String(rightValue),
      better,
    };
  });
  return {
    leftId: left.id,
    rightId: right.id,
    leftName: left.name,
    rightName: right.name,
    rows,
  };
}

// Keyboard and screen-reader helpers. These return plain actions and attributes so the panel
// can stay thin and testable.

export type DealershipFilterKeyAction = 'next' | 'previous' | 'select' | 'clear' | 'search' | 'none';

export function dealershipFilterKeyboardAction(key: string): DealershipFilterKeyAction {
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return 'next';
    case 'ArrowLeft':
    case 'ArrowUp':
      return 'previous';
    case 'Enter':
    case ' ':
      return 'select';
    case 'Escape':
      return 'clear';
    default:
      if (key.length === 1) return 'search';
      return 'none';
  }
}

export function dealershipFilterAria(
  dimension: string,
  value: string,
  selected: boolean,
  count: number,
): Record<string, string | number | boolean> {
  if (typeof dimension !== 'string' || dimension.length === 0) {
    throw new Error('Dealership filter dimension must be a non-empty string.');
  }
  return {
    role: 'button',
    'aria-pressed': selected,
    'aria-label': `${dimension} filter: ${value}, ${count} vehicles`,
    tabIndex: 0,
  };
}

// True when at least one criterion narrows the dealership list. An 'all' availability and a
// blank query do not narrow it. Invalid criteria throw the same errors as the filter itself.
export function hasActiveDealershipFilter(criteria: DealershipFilterCriteria = {}): boolean {
  const normalized = normalizeDealershipFilterCriteria(criteria);
  return (
    (normalized.transport !== undefined && normalized.transport !== null) ||
    (normalized.vehicleClass !== undefined && normalized.vehicleClass !== null) ||
    (normalized.era !== undefined && normalized.era !== null) ||
    (normalized.cargoClass !== undefined && normalized.cargoClass !== null) ||
    (normalized.availability !== undefined && normalized.availability !== 'all') ||
    (normalized.minRange !== undefined && normalized.minRange !== null) ||
    (normalized.maxRange !== undefined && normalized.maxRange !== null) ||
    (normalized.draft !== undefined && normalized.draft !== null) ||
    (normalized.airport !== undefined && normalized.airport !== null) ||
    (normalized.query !== undefined && normalized.query !== null && normalized.query.trim() !== '')
  );
}

// Find one vehicle type by id in a list of types, or null when it is not there.
export function findDealershipType(
  types: readonly VehicleType[],
  typeId: unknown,
): VehicleType | null {
  if (!Array.isArray(types) || typeof typeId !== 'string' || typeId.trim() === '') return null;
  const id = typeId.trim();
  return types.find((type) => type.id === id) ?? null;
}

// Fresh copy of a comparison so callers cannot change the stored rows.
export function cloneDealershipComparison(comparison: DealershipComparison): DealershipComparison {
  return {
    leftId: comparison.leftId,
    rightId: comparison.rightId,
    leftName: comparison.leftName,
    rightName: comparison.rightName,
    rows: comparison.rows.map((row) => ({ ...row })),
  };
}
