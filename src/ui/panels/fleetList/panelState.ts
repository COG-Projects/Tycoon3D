import {
  FLEET_SORT_KEYS,
  FLEET_VIEWS_STORAGE_KEY,
  type FleetListActionResult,
  type FleetListCallbacks,
  type FleetListFilters,
  type FleetListInput,
  type FleetListPanelOptions,
  type FleetListPanelStats,
  type FleetListSaveViewResult,
  type FleetListSavedView,
  type FleetListSort,
  type FleetSortDirection,
  type FleetListSortKey,
  type FleetViewStorage,
} from './types';
import {
  BUILT_IN_VIEWS,
  copyFilters,
  copySort,
  createDefaultFleetFilters,
  filtersEqual,
  isRecord,
  normalizeFleetFilters,
  normalizeFleetSort,
  parseSavedFleetViews,
  serializeSavedFleetViews,
} from './filters';
import { copySavedView, defaultStorage, rowSignature, type FleetListEntry } from './panelHelpers';
import { buildFleetListView, type FleetListView, type FleetRowView } from './rows';

// Shared state, lifecycle, virtualized update/flush and query actions for the FLT-007 panel.

export abstract class FleetListPanelBase {
  readonly id = 'fleetList';

  protected readonly callbacks: FleetListCallbacks;
  protected readonly storage: FleetViewStorage | null;
  protected readonly rowHeight: number;
  protected readonly viewportHeight: number;
  protected readonly overscan: number;

  protected root: HTMLElement | null = null;
  protected skeleton: HTMLElement | null = null;
  protected viewsEl: HTMLElement | null = null;
  protected summaryEl: HTMLElement | null = null;
  protected headerEl: HTMLElement | null = null;
  protected viewportEl: HTMLElement | null = null;
  protected spacerEl: HTMLElement | null = null;
  protected rowsEl: HTMLElement | null = null;
  protected filterControls = new Map<string, HTMLSelectElement>();

  protected input: FleetListInput | null = null;
  protected view: FleetListView | null = null;
  protected filters: FleetListFilters = createDefaultFleetFilters();
  protected sort: FleetListSort = { key: 'name', direction: 'asc' };
  protected activeViewId: string | null = 'all';
  protected savedViews: FleetListSavedView[] = [];
  protected selectedId: number | null = null;
  protected expandedIds = new Set<number>();

  protected rowSignatures = new Map<number, string>();
  protected entrySignatures = new Map<number, string>();
  protected dirtyIds = new Set<number>();
  protected renderedWindowKey = '';
  protected renderedRows: HTMLElement[] = [];
  protected vehicleEls = new Map<number, HTMLElement>();
  protected entries: FleetListEntry[] = [];
  protected lastSpacerHeight = -1;
  protected lastSummary = '';
  protected lastViewsKey = '';

  protected flushScheduled = false;
  protected updateCounter = 0;
  protected skippedUpdates = 0;
  protected flushCounter = 0;
  protected windowRebuilds = 0;
  protected rowPatches = 0;

  protected abstract ensureSkeleton(): void;
  protected abstract renderViews(): void;
  protected abstract renderSummary(view: FleetListView): void;
  protected abstract renderSortHeaders(): void;
  protected abstract syncFilterControls(): void;
  protected abstract buildEntries(rows: readonly FleetRowView[]): FleetListEntry[];
  protected abstract renderWindow(force: boolean): boolean;
  protected abstract patchVehicleRow(el: HTMLElement, row: FleetRowView): void;
  protected abstract applySelection(): void;
  protected abstract handleScroll(): void;
  protected abstract readonly onScroll: () => void;
  protected abstract readonly onClick: (event: Event) => void;
  protected abstract readonly onChange: (event: Event) => void;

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

  protected detachRoot(): void {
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

  protected scheduleFlush(): void {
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

  // --- Saved views storage ---

  protected findView(viewId: string): FleetListSavedView | null {
    const builtIn = BUILT_IN_VIEWS.find((view) => view.id === viewId);
    if (builtIn) return builtIn;
    return this.savedViews.find((view) => view.id === viewId) ?? null;
  }

  protected loadSavedViews(): FleetListSavedView[] {
    if (!this.storage) return [];
    try {
      return parseSavedFleetViews(this.storage.getItem(FLEET_VIEWS_STORAGE_KEY));
    } catch {
      return [];
    }
  }

  protected persistSavedViews(): boolean {
    if (!this.storage) return false;
    try {
      this.storage.setItem(FLEET_VIEWS_STORAGE_KEY, serializeSavedFleetViews(this.savedViews));
      return true;
    } catch {
      return false;
    }
  }

  protected hasVehicle(vehicleId: number): boolean {
    const vehicles = this.input?.fleet.vehicles;
    return Array.isArray(vehicles) && vehicles.some((vehicle) => vehicle.id === vehicleId);
  }
}
