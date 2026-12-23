import { VEHICLE_STATUSES } from '../../../sim/fleet/types';
import {
  FLEET_LIST_COLUMNS,
  FLEET_LIST_COLUMN_LABELS,
  FLEET_SERVICE_CONDITION,
  FLEET_STATUS_LABELS,
  type FleetListCallbacks,
  type FleetListColumn,
  type FleetListPanelOptions,
  type FleetListSortKey,
} from './types';
import type { FleetListView, FleetRowView, FleetUnitView } from './rows';
import {
  childElements,
  entryKey,
  findFilterControlValue,
  makeEl,
  patchForFilterControl,
  type FleetListEntry,
} from './panelHelpers';
import { FleetListPanelBase } from './panelState';

// Concrete DOM skeleton, virtualized row rendering and event wiring for the FLT-007 panel.

export class FleetListPanel extends FleetListPanelBase {
  // --- Skeleton ---

  protected ensureSkeleton(): void {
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

  protected makeFilterSelect(filter: string, label: string, options: Array<[string, string]>): HTMLSelectElement {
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

  protected renderViews(): void {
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

  protected renderSummary(view: FleetListView): void {
    if (!this.summaryEl) return;
    const text = `Showing ${view.filteredCount} of ${view.totalCount} vehicles`;
    if (text === this.lastSummary) return;
    this.lastSummary = text;
    this.summaryEl.textContent = text;
  }

  protected renderSortHeaders(): void {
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

  protected syncFilterControls(): void {
    for (const [filter, select] of this.filterControls) {
      const value = findFilterControlValue(this.filters, filter);
      if (select.value !== value) select.value = value;
    }
  }

  protected buildEntries(rows: readonly FleetRowView[]): FleetListEntry[] {
    const entries: FleetListEntry[] = [];
    for (const row of rows) {
      entries.push({ kind: 'vehicle', row });
      if (this.expandedIds.has(row.vehicleId) && row.units.length > 1) {
        for (const unit of row.units) entries.push({ kind: 'unit', row, unit });
      }
    }
    return entries;
  }

  protected windowFor(entryCount: number): { start: number; end: number } {
    const scrollTop = this.viewportEl ? Math.max(0, this.viewportEl.scrollTop) : 0;
    const first = Math.floor(scrollTop / this.rowHeight);
    const visible = Math.ceil(this.viewportHeight / this.rowHeight);
    const start = Math.max(0, first - this.overscan);
    const end = Math.min(entryCount, first + visible + this.overscan + 1);
    return { start, end };
  }

  protected renderWindow(force: boolean): boolean {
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

  protected createVehicleRow(row: FleetRowView): HTMLElement {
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

  protected patchVehicleRow(el: HTMLElement, row: FleetRowView): void {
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

  protected createUnitRow(row: FleetRowView, unit: FleetUnitView): HTMLElement {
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

  protected applySelection(): void {
    for (const el of this.renderedRows) {
      if (el.classList.contains('fleet-unit-row')) continue;
      const id = Number(el.dataset.vehicleId);
      el.classList.toggle('selected', this.selectedId !== null && id === this.selectedId);
    }
  }

  // --- Events ---

  protected handleScroll(): void {
    if (!this.root || !this.viewportEl) return;
    this.renderWindow(false);
  }

  protected readonly onScroll = (): void => {
    this.handleScroll();
  };

  protected findAction(target: EventTarget | null): HTMLElement | null {
    let node = target as HTMLElement | null;
    const root = this.root;
    while (node && node !== root) {
      if (node.dataset && typeof node.dataset.action === 'string') return node;
      node = node.parentElement;
    }
    return null;
  }

  protected findRow(target: EventTarget | null): HTMLElement | null {
    let node = target as HTMLElement | null;
    const root = this.root;
    while (node && node !== root) {
      if (node.classList && node.classList.contains('fleet-row')) return node;
      node = node.parentElement;
    }
    return null;
  }

  protected readonly onClick = (event: Event): void => {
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

  protected readonly onChange = (event: Event): void => {
    const target = event.target as HTMLSelectElement | null;
    if (!target || !target.dataset || typeof target.dataset.filter !== 'string') return;
    const patch = patchForFilterControl(target.dataset.filter, String(target.value));
    if (Object.keys(patch).length > 0) this.patchFilters(patch);
  };
}

export function createFleetListPanel(
  callbacks: FleetListCallbacks = {},
  options: FleetListPanelOptions = {},
): FleetListPanel {
  return new FleetListPanel(callbacks, options);
}
