// FLT-007 fleet manager list. Implementation lives in cohesive modules under ./fleetList/.
// Columns: name, transport, class, units, route, group, cargo, status, profit, alert, age, condition.
// This file keeps every public export of the original module as a re-export.

export {
  FLEET_LIST_COLUMNS,
  FLEET_LIST_COLUMN_LABELS,
  FLEET_SERVICE_CONDITION,
  FLEET_SORT_KEYS,
  FLEET_STATUS_LABELS,
  FLEET_TRANSPORT_ICONS,
  FLEET_TRANSPORT_LABELS,
  FLEET_VIEWS_STORAGE_KEY,
  FLEET_VIEWS_STORAGE_VERSION,
} from './fleetList/types';
export type {
  FleetListActionResult,
  FleetListCallbacks,
  FleetListColumn,
  FleetListFilters,
  FleetListInput,
  FleetListPanelOptions,
  FleetListPanelStats,
  FleetListSaveViewResult,
  FleetListSavedView,
  FleetListSort,
  FleetSortDirection,
  FleetListSortKey,
  FleetViewStorage,
} from './fleetList/types';
export {
  createBuiltInFleetViews,
  createDefaultFleetFilters,
  filtersEqual,
  normalizeFleetFilters,
  normalizeFleetSort,
  parseSavedFleetViews,
  serializeSavedFleetViews,
} from './fleetList/filters';
export {
  buildFleetListView,
  matchesFleetFilters,
  sortFleetRows,
} from './fleetList/rows';
export type {
  FleetListView,
  FleetListViewInput,
  FleetRowView,
  FleetUnitView,
} from './fleetList/rows';
export { FleetListPanel, createFleetListPanel } from './fleetList/panel';
