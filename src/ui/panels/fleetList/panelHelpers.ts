import { isTransportKind, isVehicleStatus } from '../../../sim/fleet/types';
import { copyView } from './filters';
import type { FleetRowView, FleetUnitView } from './rows';
import type { FleetListFilters, FleetListSavedView, FleetViewStorage } from './types';

// Shared row helpers and small DOM/storage utilities for the FLT-007 fleet list panel.

export type FleetListEntry =
  | { readonly kind: 'vehicle'; readonly row: FleetRowView }
  | { readonly kind: 'unit'; readonly row: FleetRowView; readonly unit: FleetUnitView };

export function entryKey(entry: FleetListEntry): string {
  return entry.kind === 'vehicle'
    ? `v:${entry.row.vehicleId}`
    : `u:${entry.row.vehicleId}:${entry.unit.index}`;
}

export function rowSignature(row: FleetRowView): string {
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

export function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

// HTMLCollection has no Array methods in browsers, so copy child elements before searching.
export function childElements(parent: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let i = 0; i < parent.children.length; i++) out.push(parent.children[i] as HTMLElement);
  return out;
}

export function defaultStorage(): FleetViewStorage | null {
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

export function copySavedView(view: FleetListSavedView): FleetListSavedView {
  return copyView(view);
}

export function findFilterControlValue(filters: FleetListFilters, filter: string): string {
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

export function patchForFilterControl(filter: string, value: string): Partial<FleetListFilters> {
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
