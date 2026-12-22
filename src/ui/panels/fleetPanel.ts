import { TRANSPORT_KINDS, type FleetState, type TransportKind } from '../../sim/fleet/types';
import type { Route } from '../../sim/routes/types';
import type { VehicleRegistry } from '../../sim/unlocks/registry';
import {
  SAVED_FLEET_VIEW_NAME_MAX,
  createDefaultSavedFleetView,
  normalizeSavedFleetView,
  saveFleetView,
  type SavedFleetView,
} from '../../sim/fleet/state';
import type { GameState } from '../../sim/types';
import { FLEET_TRANSPORT_ICONS, buildFleetListView, type FleetRowView } from './fleetList';
import {
  describeSavedFleetView,
  filterVehiclesBySavedFleetView,
  listSavedFleetViews,
} from './fleetViews';

// UI-004 fleet manager panel. Plain TypeScript and DOM APIs only, no Three.js.
//
// The fleet manager lists every vehicle of every mode (trucks, trains, planes and boats) with
// status, route, cargo, profit and alerts. Row data comes from the FLT-007 fleet list view
// builder (buildFleetListView), so names, modes, unit counts, cargo fill, profit and alerts stay
// in one place. Above the list the panel shows all four modes with vehicle and unit counts and
// mode tabs (All, Trucks, Trains, Planes, Boats). Selecting a vehicle row calls the focus action
// and opens its actions (locate, follow, orders, route assign, clone, sell). The panel never
// changes the fleet state by itself: every action goes through a callback and a refused or
// failed action shows its error message in the panel.

export type FleetPanelMode = TransportKind | 'all';

export const FLEET_PANEL_MODES = [
  'all',
  'truck',
  'train',
  'plane',
  'boat',
] as const satisfies readonly FleetPanelMode[];

export const FLEET_PANEL_MODE_LABELS: Readonly<Record<FleetPanelMode, string>> = {
  all: 'All',
  truck: 'Trucks',
  train: 'Trains',
  plane: 'Planes',
  boat: 'Boats',
};

export function isFleetPanelMode(value: unknown): value is FleetPanelMode {
  return typeof value === 'string' && (FLEET_PANEL_MODES as readonly string[]).includes(value);
}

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

// Unit count text: "1 unit" or "4 units (3 wagons)" for a train with wagons.
export function fleetRowUnitText(
  row: Pick<FleetRowView, 'transport' | 'unitCount' | 'unitSummary'>,
): string {
  if (row.transport === 'train' && row.unitCount > 1) {
    const wagons = row.unitCount - 1;
    return `${row.unitCount} units (${wagons} ${wagons === 1 ? 'wagon' : 'wagons'})`;
  }
  return plural(row.unitCount, 'unit', 'units');
}

// --- View models ---

export interface FleetPanelModeCounts {
  readonly transport: TransportKind;
  readonly label: string;
  readonly icon: string;
  readonly vehicleCount: number;
  readonly unitCount: number;
  readonly alertCount: number;
  readonly text: string;
}

export interface FleetPanelRouteOption {
  readonly id: number;
  readonly name: string;
}

// Service preview for the selected vehicle. The wiring builds it from the live sim state.
export interface FleetServiceView {
  readonly available: boolean;
  readonly cost: number | null;
  readonly reason: string | null;
}

// One valid refit target with its cost and the total capacity after the refit.
export interface FleetRefitTargetView {
  readonly typeId: string;
  readonly name: string;
  readonly cost: number;
  readonly capacity: number;
  readonly durationTicks: number;
}

// Refit preview for the selected vehicle, built by the wiring from the live sim state.
export interface FleetRefitView {
  readonly available: boolean;
  readonly reason: string | null;
  readonly currentCapacity: number;
  readonly unitLabel: string;
  readonly targets: readonly FleetRefitTargetView[];
}

export interface FleetPanelView {
  readonly mode: FleetPanelMode;
  // Counts for all four transport modes, whatever the active mode filter is.
  readonly modes: readonly FleetPanelModeCounts[];
  readonly totalVehicles: number;
  readonly totalUnits: number;
  readonly totalAlerts: number;
  readonly visibleVehicles: number;
  readonly visibleUnits: number;
  // Rows of the active mode, in fleet list order (name, ascending).
  readonly rows: readonly FleetRowView[];
  readonly selectedId: number | null;
  readonly selected: FleetRowView | null;
  // Routes of the selected vehicle's transport kind.
  readonly compatibleRoutes: readonly FleetPanelRouteOption[];
  // Service and refit previews for the selected vehicle, or null when not supplied.
  readonly service: FleetServiceView | null;
  readonly refit: FleetRefitView | null;
  // Saved fleet views (FLT-022) offered by the panel and the view currently applied.
  readonly savedViews: readonly SavedFleetView[];
  readonly activeView: SavedFleetView | null;
}

export interface FleetPanelInput {
  readonly fleet: FleetState;
  readonly registry?: VehicleRegistry;
  readonly mode?: FleetPanelMode;
  readonly selectedId?: number | null;
  readonly service?: FleetServiceView | null;
  readonly refit?: FleetRefitView | null;
  // Saved fleet views to show; when gameState is given, views are read from and saved to
  // gameState.fleetViews with the FLT-022 helpers instead.
  readonly savedViews?: readonly SavedFleetView[] | null;
  readonly activeView?: string | null;
  readonly gameState?: GameState;
}

export type SavedFleetViewFilters = Partial<Omit<SavedFleetView, 'name'>>;

export interface FleetPanelSaveViewResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly view?: SavedFleetView;
  readonly replaced?: boolean;
}

function copyServicePreview(value: FleetServiceView | null | undefined): FleetServiceView | null {
  if (!value || typeof value !== 'object') return null;
  return {
    available: value.available === true,
    cost: typeof value.cost === 'number' && Number.isFinite(value.cost) ? value.cost : null,
    reason:
      typeof value.reason === 'string' && value.reason.trim() !== '' ? value.reason : null,
  };
}

function copyRefitPreview(value: FleetRefitView | null | undefined): FleetRefitView | null {
  if (!value || typeof value !== 'object') return null;
  const targets: FleetRefitTargetView[] = [];
  if (Array.isArray(value.targets)) {
    for (const raw of value.targets) {
      if (!isRecord(raw) || typeof raw.typeId !== 'string' || typeof raw.name !== 'string') continue;
      targets.push({
        typeId: raw.typeId,
        name: raw.name,
        cost: typeof raw.cost === 'number' && Number.isFinite(raw.cost) ? raw.cost : 0,
        capacity: typeof raw.capacity === 'number' && Number.isFinite(raw.capacity) ? raw.capacity : 0,
        durationTicks:
          typeof raw.durationTicks === 'number' && Number.isFinite(raw.durationTicks)
            ? raw.durationTicks
            : 0,
      });
    }
  }
  return {
    available: value.available === true && targets.length > 0,
    reason:
      typeof value.reason === 'string' && value.reason.trim() !== '' ? value.reason : null,
    currentCapacity:
      typeof value.currentCapacity === 'number' && Number.isFinite(value.currentCapacity)
        ? value.currentCapacity
        : 0,
    unitLabel:
      typeof value.unitLabel === 'string' && value.unitLabel.trim() !== ''
        ? value.unitLabel
        : 'Vehicle',
    targets,
  };
}

function money(value: number): string {
  return `$${Math.round(value).toLocaleString('en-US')}`;
}

function copyRow(row: FleetRowView): FleetRowView {
  return {
    ...row,
    cargoClasses: [...row.cargoClasses],
    units: row.units.map((unit) => ({ ...unit })),
  };
}

function copySavedView(view: SavedFleetView): SavedFleetView {
  return {
    name: view.name,
    transport: view.transport,
    vehicleClass: view.vehicleClass,
    status: view.status,
    alert: view.alert,
    routeId: view.routeId,
    groupId: view.groupId,
    profit: view.profit,
  };
}

function copySavedViews(views: readonly SavedFleetView[] | null | undefined): SavedFleetView[] {
  if (!Array.isArray(views)) return [];
  return views.map(copySavedView);
}

// Input views are normalised like FLT-022 UI input and copies are kept, never the caller objects.
function copySavedViewsInput(raw: unknown): SavedFleetView[] {
  if (!Array.isArray(raw)) return [];
  const views: SavedFleetView[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const view = normalizeSavedFleetView(entry);
    if (!view) continue;
    const key = view.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    views.push(view);
  }
  return views;
}

function validateFleetInput(input: unknown): FleetPanelInput {
  if (
    !isRecord(input) ||
    !isRecord(input.fleet) ||
    !Array.isArray(input.fleet.vehicles) ||
    !Array.isArray(input.fleet.routes) ||
    !Array.isArray(input.fleet.groups)
  ) {
    throw new TypeError('Fleet panel needs a fleet state with vehicles, routes and groups.');
  }
  if (input.mode !== undefined && !isFleetPanelMode(input.mode)) {
    throw new TypeError(`Unknown fleet mode: ${String(input.mode)}.`);
  }
  if (
    input.selectedId !== undefined &&
    input.selectedId !== null &&
    (typeof input.selectedId !== 'number' || !Number.isFinite(input.selectedId))
  ) {
    throw new TypeError('Selected vehicle id must be a number or null.');
  }
  if (input.savedViews !== undefined && input.savedViews !== null && !Array.isArray(input.savedViews)) {
    throw new TypeError('Fleet panel saved views must be a list or null.');
  }
  if (input.gameState !== undefined && !isRecord(input.gameState)) {
    throw new TypeError('Fleet panel game state must be an object.');
  }
  if (
    input.activeView !== undefined &&
    input.activeView !== null &&
    typeof input.activeView !== 'string'
  ) {
    throw new TypeError('Fleet panel active view name must be a string or null.');
  }
  return input as unknown as FleetPanelInput;
}

// Build the fleet manager view for one mode. Pure: reads the fleet state and never changes it.
export function buildFleetManagerView(input: FleetPanelInput): FleetPanelView {
  const valid = validateFleetInput(input);
  const mode: FleetPanelMode = valid.mode ?? 'all';
  const selectedId = valid.selectedId ?? null;

  const savedViews =
    valid.gameState !== undefined
      ? copySavedViews(listSavedFleetViews(valid.gameState))
      : valid.savedViews !== undefined
        ? copySavedViewsInput(valid.savedViews)
        : [];
  const activeName = typeof valid.activeView === 'string' ? valid.activeView.trim().toLowerCase() : '';
  const activeView =
    activeName === ''
      ? null
      : (savedViews.find((view) => view.name.toLowerCase() === activeName) ?? null);
  const vehicles = activeView
    ? filterVehiclesBySavedFleetView(valid.fleet.vehicles, activeView, { registry: valid.registry })
    : valid.fleet.vehicles;

  const allView = buildFleetListView({
    fleet: { ...valid.fleet, vehicles },
    registry: valid.registry,
  });
  const allRows = allView.rows.map(copyRow);

  const vehicleCounts = new Map<TransportKind, number>();
  const unitCounts = new Map<TransportKind, number>();
  const alertCounts = new Map<TransportKind, number>();
  for (const kind of TRANSPORT_KINDS) {
    vehicleCounts.set(kind, 0);
    unitCounts.set(kind, 0);
    alertCounts.set(kind, 0);
  }
  let totalUnits = 0;
  let totalAlerts = 0;
  for (const row of allRows) {
    vehicleCounts.set(row.transport, (vehicleCounts.get(row.transport) ?? 0) + 1);
    unitCounts.set(row.transport, (unitCounts.get(row.transport) ?? 0) + row.unitCount);
    totalUnits += row.unitCount;
    if (row.hasAlert) {
      alertCounts.set(row.transport, (alertCounts.get(row.transport) ?? 0) + 1);
      totalAlerts++;
    }
  }
  const modes: FleetPanelModeCounts[] = TRANSPORT_KINDS.map((transport) => {
    const vehicleCount = vehicleCounts.get(transport) ?? 0;
    const unitCount = unitCounts.get(transport) ?? 0;
    const alertCount = alertCounts.get(transport) ?? 0;
    const label = FLEET_PANEL_MODE_LABELS[transport];
    let text = `${plural(vehicleCount, 'vehicle', 'vehicles')} · ${plural(unitCount, 'unit', 'units')}`;
    if (alertCount > 0) text += ` · ${plural(alertCount, 'alert', 'alerts')}`;
    return {
      transport,
      label,
      icon: FLEET_TRANSPORT_ICONS[transport],
      vehicleCount,
      unitCount,
      alertCount,
      text,
    };
  });

  const rows = allRows.filter((row) => mode === 'all' || row.transport === mode).map(copyRow);
  let visibleUnits = 0;
  for (const row of rows) visibleUnits += row.unitCount;

  const selectedRow =
    selectedId === null ? null : (rows.find((row) => row.vehicleId === selectedId) ?? null);
  const selected = selectedRow === null ? null : copyRow(selectedRow);

  const compatibleRoutes: FleetPanelRouteOption[] = [];
  if (selected !== null) {
    for (const route of valid.fleet.routes as readonly Route[]) {
      if (!isRecord(route) || route.transport !== selected.transport) continue;
      if (typeof route.id !== 'number') continue;
      compatibleRoutes.push({
        id: route.id,
        name:
          typeof route.name === 'string' && route.name.trim() !== ''
            ? route.name
            : `Route #${route.id}`,
      });
    }
  }

  return {
    mode,
    modes,
    totalVehicles: allRows.length,
    totalUnits,
    totalAlerts,
    visibleVehicles: rows.length,
    visibleUnits,
    rows,
    selectedId: selected === null ? null : selected.vehicleId,
    selected,
    compatibleRoutes,
    service: copyServicePreview(valid.service),
    refit: copyRefitPreview(valid.refit),
    savedViews: savedViews.map(copySavedView),
    activeView: activeView === null ? null : copySavedView(activeView),
  };
}

// --- Actions (callbacks) ---

// An action returns nothing when it succeeds, or { ok: false, error } to refuse the edit.
export type FleetPanelOutcome = { ok: boolean; error?: string } | void;

export interface FleetPanelActions {
  // Focus the camera on a vehicle. Called when a row is selected and by the Locate action.
  onFocusVehicle?: (vehicleId: number) => FleetPanelOutcome;
  // Follow a vehicle with the camera.
  onFollowVehicle?: (vehicleId: number) => FleetPanelOutcome;
  // Open the orders of the vehicle's route.
  onOpenOrders?: (vehicleId: number, routeId: number) => FleetPanelOutcome;
  // Assign a route to a vehicle, or null to remove its route.
  onAssignRoute?: (vehicleId: number, routeId: number | null) => FleetPanelOutcome;
  // Clone or sell a vehicle at a matching depot.
  onCloneVehicle?: (vehicleId: number) => FleetPanelOutcome;
  onSellVehicle?: (vehicleId: number) => FleetPanelOutcome;
  // Service the vehicle at its depot, or refit it to another type.
  onServiceVehicle?: (vehicleId: number) => FleetPanelOutcome;
  onRefitVehicle?: (vehicleId: number, targetTypeId: string) => FleetPanelOutcome;
  // Mode tab changed (All, Trucks, Trains, Planes, Boats).
  onModeChange?: (mode: FleetPanelMode) => void;
  // Applied saved fleet view changed, or null when the view was cleared.
  onApplyView?: (view: SavedFleetView | null) => void;
}

export interface FleetPanelMessage {
  readonly kind: 'error' | 'info';
  readonly text: string;
  readonly errors: readonly string[];
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

// --- Panel ---

export class FleetPanel {
  readonly id = 'fleetPanel';

  private readonly actions: FleetPanelActions;
  private root: HTMLElement | null = null;
  private fleet: FleetState | null = null;
  private registry: VehicleRegistry | undefined = undefined;
  private mode: FleetPanelMode = 'all';
  private selectedId: number | null = null;
  private servicePreview: FleetServiceView | null = null;
  private refitPreview: FleetRefitView | null = null;
  private refitTargetId: string | null = null;
  private view: FleetPanelView | null = null;
  private message: FleetPanelMessage | null = null;
  private gameState: GameState | null = null;
  private savedViews: SavedFleetView[] = [];
  private activeViewName: string | null = null;
  private pendingViewName = '';

  constructor(actions: FleetPanelActions = {}) {
    this.actions = { ...actions };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Fleet panel needs a root element.');
    }
    // Mounting again keeps one set of listeners: the same root just re-renders, a new root
    // takes over after the old root is cleared and detached.
    if (this.root === root) {
      this.render();
      return;
    }
    if (this.root) {
      if (typeof this.root.removeEventListener === 'function') {
        this.root.removeEventListener('click', this.onClick);
        this.root.removeEventListener('change', this.onChange);
        this.root.removeEventListener('input', this.onInput);
      }
      this.root.replaceChildren();
    }
    this.root = root;
    root.addEventListener('click', this.onClick);
    root.addEventListener('change', this.onChange);
    root.addEventListener('input', this.onInput);
    this.render();
  }

  unmount(): void {
    if (this.root) {
      if (typeof this.root.removeEventListener === 'function') {
        this.root.removeEventListener('click', this.onClick);
        this.root.removeEventListener('change', this.onChange);
        this.root.removeEventListener('input', this.onInput);
      }
      this.root.replaceChildren();
    }
    this.root = null;
  }

  // New fleet state (and optional mode or selection) from the game. The panel reads the fleet
  // state and never changes it.
  update(input: FleetPanelInput): void {
    const valid = validateFleetInput(input);
    this.fleet = valid.fleet;
    this.registry = valid.registry;
    if (valid.mode !== undefined) this.mode = valid.mode;
    if (valid.selectedId !== undefined) this.selectedId = valid.selectedId;
    if (valid.service !== undefined) this.servicePreview = copyServicePreview(valid.service);
    if (valid.refit !== undefined) this.refitPreview = copyRefitPreview(valid.refit);
    if (valid.gameState !== undefined) {
      this.gameState = valid.gameState;
      this.savedViews = copySavedViews(listSavedFleetViews(valid.gameState));
    } else if (valid.savedViews !== undefined) {
      this.gameState = null;
      this.savedViews = copySavedViewsInput(valid.savedViews);
    }
    if (valid.activeView !== undefined) this.activeViewName = valid.activeView;
    if (this.activeViewName !== null && this.findSavedView(this.activeViewName) === null) {
      this.activeViewName = null;
    }
    this.message = null;
    this.render();
    // Drop a selection that is not in the fleet, active view or active mode.
    if (this.view && this.selectedId !== null && this.view.selectedId === null) {
      this.selectedId = null;
    }
  }

  getView(): FleetPanelView | null {
    return this.view;
  }

  getMessage(): FleetPanelMessage | null {
    return this.message ? { ...this.message, errors: [...this.message.errors] } : null;
  }

  getMode(): FleetPanelMode {
    return this.mode;
  }

  getSelectedId(): number | null {
    return this.selectedId;
  }

  getSavedViews(): SavedFleetView[] {
    return copySavedViews(this.savedViews);
  }

  getActiveView(): SavedFleetView | null {
    const found = this.activeViewName === null ? null : this.findSavedView(this.activeViewName);
    return found ? copySavedView(found) : null;
  }

  // Apply a saved fleet view by name (case-insensitive). Null or an empty string clears it.
  applySavedView(name: unknown): boolean {
    if (name === null || name === undefined || name === '') {
      this.activeViewName = null;
      this.message = null;
      this.render();
      this.dropHiddenSelection();
      this.notifyApplyView(null);
      return true;
    }
    const found = this.findSavedView(name);
    if (!found) {
      this.fail([`Unknown saved fleet view: ${describe(name)}.`]);
      return false;
    }
    this.activeViewName = found.name;
    this.message = null;
    this.render();
    this.dropHiddenSelection();
    this.notifyApplyView(found);
    return true;
  }

  // Save a new fleet view (or replace one with the same name) and apply it by default.
  saveView(
    name: unknown,
    filters: SavedFleetViewFilters = {},
    options: { apply?: boolean } = {},
  ): FleetPanelSaveViewResult {
    const rawName = typeof name === 'string' ? name.trim() : '';
    if (rawName.length === 0 || rawName.length > SAVED_FLEET_VIEW_NAME_MAX) {
      const error = `Saved fleet view name must be 1 to ${SAVED_FLEET_VIEW_NAME_MAX} characters.`;
      this.fail([error]);
      return { ok: false, error };
    }
    if (!isRecord(filters)) {
      const error = 'Saved fleet view filters must be an object.';
      this.fail([error]);
      return { ok: false, error };
    }
    const candidate: SavedFleetView = {
      ...createDefaultSavedFleetView(rawName),
      ...(filters as Partial<SavedFleetView>),
      name: rawName,
    };
    let saved: { ok: boolean; error?: string; view?: SavedFleetView; replaced?: boolean };
    if (this.gameState) {
      saved = saveFleetView(this.gameState, candidate);
      if (saved.ok && saved.view) {
        this.savedViews = copySavedViews(listSavedFleetViews(this.gameState));
      }
    } else {
      // No game state connected: validate and store the view with the same FLT-022 helper.
      const scratch = { fleetViews: copySavedViews(this.savedViews) } as unknown as GameState;
      saved = saveFleetView(scratch, candidate);
      if (saved.ok) {
        this.savedViews = copySavedViews(Array.isArray(scratch.fleetViews) ? scratch.fleetViews : []);
      }
    }
    if (!saved.ok || !saved.view) {
      const error = saved.error ?? 'Saved fleet view is not valid.';
      this.fail([error]);
      return { ok: false, error };
    }
    const view = copySavedView(saved.view);
    if (options.apply !== false) this.activeViewName = view.name;
    this.pendingViewName = '';
    this.message = null;
    this.render();
    this.dropHiddenSelection();
    if (options.apply !== false) this.notifyApplyView(view);
    return { ok: true, view, replaced: saved.replaced === true };
  }

  // Save the current filters as a new view: the active view's filters, or the active mode tab.
  saveCurrentView(name: unknown): FleetPanelSaveViewResult {
    const active = this.getActiveView();
    if (active) {
      const { name: _ignored, ...filters } = active;
      return this.saveView(name, filters);
    }
    return this.saveView(name, this.mode === 'all' ? {} : { transport: this.mode });
  }

  private findSavedView(name: unknown): SavedFleetView | null {
    if (typeof name !== 'string') return null;
    const key = name.trim().toLowerCase();
    if (key === '') return null;
    return this.savedViews.find((view) => view.name.toLowerCase() === key) ?? null;
  }

  private dropHiddenSelection(): void {
    if (this.view && this.selectedId !== null && this.view.selectedId === null) {
      this.selectedId = null;
    }
  }

  private notifyApplyView(view: SavedFleetView | null): void {
    const callback = this.actions.onApplyView;
    if (typeof callback !== 'function') return;
    try {
      callback(view ? copySavedView(view) : null);
    } catch {
      // A notification callback error does not break the panel.
    }
  }

  // Switch mode tab: All, Trucks, Trains, Planes or Boats.
  setMode(mode: unknown): boolean {
    if (!isFleetPanelMode(mode)) {
      this.fail([`Unknown fleet mode: ${describe(mode)}.`]);
      return false;
    }
    if (this.mode === mode) return true;
    this.mode = mode;
    this.message = null;
    this.render();
    if (this.view && this.selectedId !== null && this.view.selectedId === null) {
      this.selectedId = null;
    }
    const callback = this.actions.onModeChange;
    if (typeof callback === 'function') {
      try {
        callback(mode);
      } catch (error) {
        this.fail([error instanceof Error ? error.message : String(error)]);
        return false;
      }
    }
    return true;
  }

  // Select a vehicle row: focus it on the map and open its actions.
  selectVehicle(vehicleId: unknown): boolean {
    if (!this.fleet) {
      this.fail(['Fleet panel has no fleet.']);
      return false;
    }
    const id = typeof vehicleId === 'number' ? vehicleId : Number(vehicleId);
    const row = this.view?.rows.find((item) => item.vehicleId === id);
    if (!row) {
      this.fail([`Unknown vehicle: ${describe(vehicleId)}.`]);
      return false;
    }
    this.selectedId = id;
    this.refitTargetId = null;
    this.message = null;
    this.render();
    return this.callFocus(id, false);
  }

  clearSelection(): void {
    this.selectedId = null;
    this.refitTargetId = null;
    this.message = null;
    this.render();
  }

  focusSelected(): boolean {
    const selected = this.selectedRow();
    if (!selected) return false;
    return this.callFocus(selected.vehicleId, true);
  }

  followSelected(): boolean {
    const selected = this.selectedRow();
    if (!selected) return false;
    const callback = this.actions.onFollowVehicle;
    return this.runAction(
      'follow',
      'Follow failed.',
      typeof callback === 'function' ? () => callback(selected.vehicleId) : null,
    );
  }

  openOrdersSelected(): boolean {
    const selected = this.selectedRow();
    if (!selected) return false;
    if (selected.routeId === null) {
      this.fail(['This vehicle has no route.']);
      return false;
    }
    const routeId = selected.routeId;
    const callback = this.actions.onOpenOrders;
    return this.runAction(
      'orders',
      'Open orders failed.',
      typeof callback === 'function' ? () => callback(selected.vehicleId, routeId) : null,
    );
  }

  cloneSelected(): boolean {
    const selected = this.selectedRow();
    if (!selected) return false;
    if (selected.status === 'sold') {
      this.fail(['The vehicle is sold.']);
      return false;
    }
    const callback = this.actions.onCloneVehicle;
    return this.runAction(
      'clone',
      'Clone failed.',
      typeof callback === 'function' ? () => callback(selected.vehicleId) : null,
    );
  }

  sellSelected(): boolean {
    const selected = this.selectedRow();
    if (!selected) return false;
    if (selected.status === 'sold') {
      this.fail(['The vehicle is sold.']);
      return false;
    }
    const callback = this.actions.onSellVehicle;
    return this.runAction(
      'sell',
      'Sell failed.',
      typeof callback === 'function' ? () => callback(selected.vehicleId) : null,
    );
  }

  // Service the selected vehicle at its depot. Invalid states fail with the reason.
  serviceSelected(): boolean {
    const selected = this.selectedRow();
    if (!selected) return false;
    const preview = this.servicePreview;
    if (preview && !preview.available) {
      this.fail([preview.reason ?? 'Service is not available.']);
      return false;
    }
    const callback = this.actions.onServiceVehicle;
    return this.runAction(
      'service',
      'Service failed.',
      typeof callback === 'function' ? () => callback(selected.vehicleId) : null,
    );
  }

  // Refit the selected vehicle to another type. Uses the target picked in the select.
  refitSelected(targetTypeId?: string): boolean {
    const selected = this.selectedRow();
    if (!selected) return false;
    const preview = this.refitPreview;
    if (!preview || !preview.available || preview.targets.length === 0) {
      this.fail([preview?.reason ?? 'No refit targets are available for this vehicle.']);
      return false;
    }
    const wanted = targetTypeId ?? this.refitTargetId ?? preview.targets[0]?.typeId ?? null;
    const target =
      wanted === null ? null : (preview.targets.find((item) => item.typeId === wanted) ?? null);
    if (!target) {
      this.fail([`Unknown refit target: ${describe(targetTypeId)}.`]);
      return false;
    }
    this.refitTargetId = target.typeId;
    const callback = this.actions.onRefitVehicle;
    return this.runAction(
      'refit',
      'Refit failed.',
      typeof callback === 'function' ? () => callback(selected.vehicleId, target.typeId) : null,
    );
  }

  // Assign a route of the selected vehicle's transport kind, or null to remove its route.
  assignRoute(routeId: unknown): boolean {
    const selected = this.selectedRow();
    if (!selected) return false;
    const fleet = this.fleet;
    if (!fleet) {
      this.fail(['Fleet panel has no fleet.']);
      return false;
    }
    let value: number | null;
    if (routeId === null || routeId === undefined || routeId === '') {
      value = null;
    } else {
      value = typeof routeId === 'number' ? routeId : Number(routeId);
      if (!Number.isInteger(value) || value <= 0) {
        this.fail(['Route id must be a positive integer or null.']);
        return false;
      }
    }
    if (value !== null) {
      const route = (fleet.routes as readonly Route[]).find((item) => isRecord(item) && item.id === value);
      if (!route) {
        this.fail([`Unknown route: ${describe(routeId)}.`]);
        return false;
      }
      if (route.transport !== selected.transport) {
        this.fail([
          `Route ${route.id} is not a ${selected.transportLabel.toLowerCase()} route.`,
        ]);
        return false;
      }
    }
    const callback = this.actions.onAssignRoute;
    return this.runAction(
      'assign route',
      'Assign route failed.',
      typeof callback === 'function' ? () => callback(selected.vehicleId, value) : null,
    );
  }

  // --- Internal helpers ---

  private selectedRow(): FleetRowView | null {
    const selected = this.view?.selected ?? null;
    if (!selected) {
      this.fail(['Select a vehicle first.']);
      return null;
    }
    return selected;
  }

  private callFocus(vehicleId: number, required: boolean): boolean {
    const callback = this.actions.onFocusVehicle;
    if (typeof callback !== 'function') {
      if (!required) return true;
      this.fail(['No focus action is connected.']);
      return false;
    }
    let outcome: FleetPanelOutcome;
    try {
      outcome = callback(vehicleId);
    } catch (error) {
      this.fail([error instanceof Error ? error.message : String(error)]);
      return false;
    }
    if (outcome && outcome.ok === false) {
      this.fail([this.errorText(outcome.error, 'Focus failed.')]);
      return false;
    }
    this.message = null;
    this.render();
    return true;
  }

  private runAction(
    label: string,
    fallback: string,
    thunk: (() => FleetPanelOutcome) | null,
  ): boolean {
    if (!thunk) {
      this.fail([`No ${label} action is connected.`]);
      return false;
    }
    let outcome: FleetPanelOutcome;
    try {
      outcome = thunk();
    } catch (error) {
      this.fail([error instanceof Error ? error.message : String(error)]);
      return false;
    }
    if (outcome && outcome.ok === false) {
      this.fail([this.errorText(outcome.error, fallback)]);
      return false;
    }
    this.message = null;
    this.render();
    return true;
  }

  private errorText(error: string | undefined, fallback: string): string {
    return typeof error === 'string' && error.trim() !== '' ? error : fallback;
  }

  private fail(errors: readonly string[]): void {
    const list = errors.length > 0 ? errors.map(String) : ['Fleet action failed.'];
    this.message = { kind: 'error', text: list.join(' '), errors: list };
    this.render();
  }

  private readonly onClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;
    const button = target.closest<HTMLButtonElement>('button[data-action]');
    if (button) {
      if (button.disabled) return;
      const action = button.dataset.action;
      if (action === 'mode') this.setMode(button.dataset.mode);
      else if (action === 'focus') this.focusSelected();
      else if (action === 'follow') this.followSelected();
      else if (action === 'orders') this.openOrdersSelected();
      else if (action === 'clone') this.cloneSelected();
      else if (action === 'sell') this.sellSelected();
      else if (action === 'service') this.serviceSelected();
      else if (action === 'refit') this.refitSelected();
      else if (action === 'close-actions') this.clearSelection();
      else if (action === 'apply-view') this.applySavedView(button.dataset.view ?? null);
      else if (action === 'clear-view') this.applySavedView(null);
      else if (action === 'save-view') this.saveCurrentView(this.pendingViewName);
      return;
    }
    const row = target.closest<HTMLElement>('.fleet-panel-row');
    if (row && row.dataset.vehicleId !== undefined) {
      this.selectVehicle(Number(row.dataset.vehicleId));
    }
  };

  private readonly onChange = (event: Event): void => {
    const target = event.target as (HTMLElement & { value?: string }) | null;
    if (!target || typeof target.dataset !== 'object' || target.dataset === null) return;
    const value = typeof target.value === 'string' ? target.value : '';
    if (target.dataset.role === 'view-name') {
      this.pendingViewName = value;
      return;
    }
    if (target.dataset.role === 'route') {
      this.assignRoute(value === '' ? null : Number(value));
      return;
    }
    if (target.dataset.role === 'refit') {
      const preview = this.refitPreview;
      if (preview && preview.targets.some((item) => item.typeId === value)) {
        this.refitTargetId = value;
        this.render();
      }
    }
  };

  private readonly onInput = (event: Event): void => {
    const target = event.target as (HTMLElement & { value?: string }) | null;
    if (!target || typeof target.dataset !== 'object' || target.dataset === null) return;
    if (target.dataset.role === 'view-name' && typeof target.value === 'string') {
      this.pendingViewName = target.value;
    }
  };

  // --- Rendering ---

  private render(): void {
    const root = this.root;
    if (!root) return;
    root.replaceChildren();
    if (!this.fleet) {
      this.view = null;
      return;
    }
    const view = buildFleetManagerView({
      fleet: this.fleet,
      registry: this.registry,
      mode: this.mode,
      selectedId: this.selectedId,
      service: this.servicePreview,
      refit: this.refitPreview,
      savedViews: this.savedViews,
      activeView: this.activeViewName,
    });
    this.view = view;

    const panel = el('div', 'fleet-panel');
    panel.dataset.mode = view.mode;
    panel.dataset.vehicles = String(view.totalVehicles);
    panel.dataset.units = String(view.totalUnits);

    const head = el('div', 'fleet-panel-head');
    const title = el('h3', 'fleet-panel-title');
    title.textContent = 'Fleet manager';
    const totals = el('span', 'fleet-panel-totals');
    totals.textContent = `${plural(view.totalVehicles, 'vehicle', 'vehicles')} · ${plural(view.totalUnits, 'unit', 'units')} · ${plural(view.totalAlerts, 'alert', 'alerts')}`;
    head.append(title, totals);
    panel.append(head);

    // All modes with their vehicle and unit counts, also when a mode tab filters the rows.
    const modes = el('ul', 'fleet-panel-modes');
    for (const counts of view.modes) {
      const item = el('li', 'fleet-panel-mode');
      item.dataset.transport = counts.transport;
      item.dataset.vehicles = String(counts.vehicleCount);
      item.dataset.units = String(counts.unitCount);
      item.dataset.alerts = String(counts.alertCount);
      item.textContent = `${counts.icon} ${counts.label}: ${counts.text}`;
      modes.append(item);
    }
    panel.append(modes);

    const tabs = el('div', 'fleet-panel-tabs');
    for (const mode of FLEET_PANEL_MODES) {
      const button = el('button', `fleet-panel-tab${mode === view.mode ? ' active' : ''}`);
      button.type = 'button';
      button.dataset.action = 'mode';
      button.dataset.mode = mode;
      const count =
        mode === 'all'
          ? view.totalVehicles
          : (view.modes.find((item) => item.transport === mode)?.vehicleCount ?? 0);
      button.textContent = `${FLEET_PANEL_MODE_LABELS[mode]} (${count})`;
      button.title = mode === 'all' ? 'Show every mode' : `Show ${FLEET_PANEL_MODE_LABELS[mode].toLowerCase()} only`;
      tabs.append(button);
    }
    panel.append(tabs);
    panel.append(this.renderSavedViews(view));

    if (this.message) {
      const message = el('p', `fleet-panel-message ${this.message.kind}`);
      message.dataset.kind = this.message.kind;
      message.textContent = this.message.text;
      panel.append(message);
    }

    const list = el('ul', 'fleet-panel-rows');
    for (const row of view.rows) list.append(this.renderRow(row, view.selectedId === row.vehicleId));
    panel.append(list);

    if (view.rows.length === 0) {
      const empty = el('p', 'fleet-panel-empty');
      empty.textContent =
        view.mode === 'all'
          ? 'No vehicles yet.'
          : `No ${FLEET_PANEL_MODE_LABELS[view.mode].toLowerCase()} yet.`;
      panel.append(empty);
    }

    if (view.selected) {
      panel.append(this.renderActions(view.selected, view.compatibleRoutes, view.service, view.refit));
    }

    root.append(panel);
  }

  // Saved fleet view buttons, a clear button when a view is active, and a save-view field.
  private renderSavedViews(view: FleetPanelView): HTMLElement {
    const bar = el('div', 'fleet-panel-views');
    const label = el('span', 'fleet-panel-views-label');
    label.textContent = 'Saved views';
    bar.append(label);
    const vehicles = this.fleet ? this.fleet.vehicles : [];
    for (const saved of view.savedViews) {
      const count = filterVehiclesBySavedFleetView(vehicles, saved, { registry: this.registry }).length;
      const active =
        view.activeView !== null && view.activeView.name.toLowerCase() === saved.name.toLowerCase();
      const button = el('button', `fleet-panel-view${active ? ' active' : ''}`);
      button.type = 'button';
      button.dataset.action = 'apply-view';
      button.dataset.view = saved.name;
      button.textContent = `${saved.name} (${count})`;
      button.title = describeSavedFleetView(saved);
      if (typeof button.setAttribute === 'function') button.setAttribute('aria-pressed', String(active));
      bar.append(button);
    }
    if (view.activeView !== null) {
      const clear = el('button', 'fleet-panel-view-clear');
      clear.type = 'button';
      clear.dataset.action = 'clear-view';
      clear.textContent = 'Clear view';
      clear.title = `Stop applying ${view.activeView.name}`;
      bar.append(clear);
    }
    const input = el('input', 'fleet-panel-view-name');
    input.type = 'text';
    input.dataset.role = 'view-name';
    input.value = this.pendingViewName;
    input.title = 'Name for the saved fleet view';
    if (typeof input.setAttribute === 'function') input.setAttribute('aria-label', 'Saved fleet view name');
    const save = el('button', 'fleet-panel-save-view');
    save.type = 'button';
    save.dataset.action = 'save-view';
    save.textContent = 'Save view';
    save.title = 'Save the current fleet filters as a saved view';
    bar.append(input, save);
    return bar;
  }

  private renderRow(row: FleetRowView, selected: boolean): HTMLElement {
    const item = el(
      'li',
      `fleet-panel-row${selected ? ' selected' : ''}${row.hasAlert ? ' has-alert' : ''}${row.status === 'sold' ? ' sold' : ''}`,
    );
    item.dataset.vehicleId = String(row.vehicleId);
    item.dataset.transport = row.transport;
    item.dataset.status = row.status;

    const main = el('div', 'fleet-panel-row-main');
    const icon = el('span', 'fleet-panel-row-icon');
    icon.textContent = row.transportIcon;
    const name = el('span', 'fleet-panel-row-name');
    name.textContent = row.name;
    const type = el('span', 'fleet-panel-row-type');
    type.textContent = row.typeName;
    const units = el('span', 'fleet-panel-row-units');
    units.textContent = fleetRowUnitText(row);
    main.append(icon, name, type, units);

    const info = el('div', 'fleet-panel-row-info');

    const status = el('span', 'fleet-panel-row-status');
    status.dataset.status = row.status;
    status.textContent = row.statusLabel;

    const route = el('span', 'fleet-panel-row-route');
    route.textContent = row.routeName !== '' ? row.routeName : 'No route';
    route.title = row.groupName !== '' ? `Group: ${row.groupName}` : 'No group';

    const cargo = el('span', 'fleet-panel-row-cargo');
    cargo.textContent = row.cargoText;
    cargo.dataset.percent = String(row.fillPercent);

    const fill = el('span', 'fleet-panel-fill');
    fill.dataset.percent = String(row.fillPercent);
    fill.style.width = `${row.fillPercent}%`;

    const profit = el('span', 'fleet-panel-row-profit');
    profit.textContent = row.profitText;
    profit.dataset.profit = String(row.profit);

    const alert = el('span', `fleet-panel-row-alert${row.hasAlert ? ' shown' : ''}`);
    alert.textContent = row.alert ?? '—';
    if (row.hasAlert && row.alert !== null) alert.title = row.alert;

    info.append(status, route, cargo, fill, profit, alert);
    item.append(main, info);
    return item;
  }

  private renderActions(
    selected: FleetRowView,
    routes: readonly FleetPanelRouteOption[],
    service: FleetServiceView | null,
    refit: FleetRefitView | null,
  ): HTMLElement {
    const section = el('section', 'fleet-panel-actions');
    section.dataset.vehicleId = String(selected.vehicleId);
    section.dataset.transport = selected.transport;

    const title = el('h4', 'fleet-panel-actions-title');
    title.textContent = `Actions — ${selected.name}`;
    section.append(title);

    const summary = el('p', 'fleet-panel-actions-summary');
    summary.textContent = [
      `${selected.transportIcon} ${selected.transportLabel}`,
      fleetRowUnitText(selected),
      selected.statusLabel,
      selected.routeName !== '' ? selected.routeName : 'No route',
      selected.cargoText,
      selected.profitText,
    ].join(' · ');
    section.append(summary);

    const sold = selected.status === 'sold';
    const hasRoute = selected.routeId !== null;
    const buttons = el('div', 'fleet-panel-actions-buttons');
    buttons.append(
      this.actionButton('focus', 'Locate', 'Focus the camera on this vehicle', false),
      this.actionButton('follow', 'Follow', 'Follow this vehicle with the camera', false),
      this.actionButton(
        'orders',
        'Orders',
        hasRoute ? 'Open the route orders' : 'This vehicle has no route.',
        !hasRoute,
      ),
      this.actionButton('clone', 'Clone', sold ? 'The vehicle is sold.' : 'Clone this vehicle at a depot', sold),
      this.actionButton('sell', 'Sell', sold ? 'The vehicle is sold.' : 'Sell this vehicle at a depot', sold),
      this.actionButton('close-actions', 'Close', 'Close the vehicle actions', false),
    );
    section.append(buttons);

    const routeField = el('label', 'fleet-panel-route-field');
    const routeLabel = el('span', 'fleet-panel-route-label');
    routeLabel.textContent = 'Route';
    const select = el('select', 'fleet-panel-route-select');
    select.dataset.role = 'route';
    select.dataset.vehicleId = String(selected.vehicleId);
    select.title = 'Assign a route to this vehicle';

    const none = el('option', '');
    none.value = '';
    none.textContent = 'No route';
    select.append(none);
    let known = false;
    for (const route of routes) {
      const option = el('option', '');
      option.value = String(route.id);
      option.textContent = route.name;
      select.append(option);
      if (selected.routeId === route.id) known = true;
    }
    // Keep a saved route id visible when the route is not in the compatible list.
    if (selected.routeId !== null && !known) {
      const extra = el('option', '');
      extra.value = String(selected.routeId);
      extra.textContent = `Route #${selected.routeId}`;
      select.append(extra);
    }
    select.value = selected.routeId === null ? '' : String(selected.routeId);
    select.disabled = routes.length === 0 && selected.routeId === null;
    routeField.append(routeLabel, select);
    section.append(routeField);
    if (service !== null || refit !== null) {
      section.append(this.renderServiceRefit(service, refit));
    }
    return section;
  }

  // Service and Refit controls with cost and capacity preview. A disabled button keeps the
  // reason in its title and in the detail line below it.
  private renderServiceRefit(
    service: FleetServiceView | null,
    refit: FleetRefitView | null,
  ): HTMLElement {
    const wrap = el('div', 'fleet-panel-service-refit');
    if (service !== null) {
      const row = el('div', 'fleet-panel-service');
      row.dataset.available = String(service.available);
      row.dataset.cost = service.cost === null ? '' : String(service.cost);
      const title = service.available
        ? `Service this vehicle${service.cost === null ? '' : ` for ${money(service.cost)}`}`
        : (service.reason ?? 'Service is not available.');
      const button = this.actionButton('service', 'Service', title, !service.available);
      const detail = el('span', 'fleet-panel-service-detail');
      detail.textContent = service.available
        ? service.cost === null
          ? 'Ready to service at its depot.'
          : `Service cost: ${money(service.cost)}.`
        : (service.reason ?? 'Service is not available.');
      row.append(button, detail);
      wrap.append(row);
    }
    if (refit !== null) {
      const row = el('div', 'fleet-panel-refit');
      row.dataset.available = String(refit.available);
      row.dataset.currentCapacity = String(refit.currentCapacity);
      const label = el('span', 'fleet-panel-refit-label');
      label.textContent = `Refit (${refit.unitLabel.toLowerCase()})`;
      const chosen =
        refit.targets.find((item) => item.typeId === this.refitTargetId) ??
        refit.targets[0] ??
        null;
      const title =
        refit.available && chosen
          ? `Refit to ${chosen.name} for ${money(chosen.cost)}`
          : (refit.reason ?? 'No refit targets are available for this vehicle.');
      const button = this.actionButton(
        'refit',
        'Refit',
        title,
        !refit.available || chosen === null,
      );
      const detail = el('span', 'fleet-panel-refit-detail');
      detail.dataset.cost = chosen === null ? '' : String(chosen.cost);
      detail.dataset.capacity = chosen === null ? '' : String(chosen.capacity);
      if (refit.available && chosen) {
        detail.textContent = `Refit to ${chosen.name}: cost ${money(chosen.cost)}, capacity ${refit.currentCapacity} → ${chosen.capacity}.`;
      } else {
        detail.textContent = refit.reason ?? 'No refit targets are available for this vehicle.';
      }
      if (refit.available && refit.targets.length > 0) {
        const select = el('select', 'fleet-panel-refit-target');
        select.dataset.role = 'refit';
        select.title = 'Choose a refit target';
        for (const target of refit.targets) {
          const option = el('option', '');
          option.value = target.typeId;
          option.textContent = `${target.name} — ${money(target.cost)}, capacity ${target.capacity}`;
          select.append(option);
        }
        if (chosen) select.value = chosen.typeId;
        row.append(label, select, button, detail);
      } else {
        row.append(label, button, detail);
      }
      wrap.append(row);
    }
    return wrap;
  }

  private actionButton(
    action: string,
    label: string,
    title: string,
    disabled: boolean,
  ): HTMLButtonElement {
    const button = el('button', `fleet-panel-action fleet-panel-action-${action}`);
    button.type = 'button';
    button.dataset.action = action;
    button.textContent = label;
    button.title = title;
    button.disabled = disabled;
    return button;
  }
}

export function createFleetPanel(actions: FleetPanelActions = {}): FleetPanel {
  return new FleetPanel(actions);
}
