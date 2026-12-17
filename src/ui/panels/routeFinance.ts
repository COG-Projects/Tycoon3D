import type {
  RouteFinanceView,
  RouteGroupFinanceView,
  RouteHubView,
  RouteManagerView,
  RouteStopView,
  RouteVehicleView,
} from '../../sim/routes/manager';
import { formatMoney } from '../core/widgets';

// FLT-008 route finance panel. Shows the route manager view from src/sim/routes/manager.ts:
// route cards with stops, vehicles, cargo and load factor, income, cost and profit, hub badges,
// group chain P&L and the ledger reconciliation line. The panel only reads the view and calls
// callbacks; it never changes simulation state. Plain TypeScript and DOM APIs only, no Three.js.

export interface RouteFinanceCallbacks {
  onSelectRoute?: (routeId: number) => void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

export function formatSignedMoney(value: number): string {
  const rounded = Math.round(value);
  if (rounded > 0) return `+${formatMoney(rounded)}`;
  return formatMoney(rounded);
}

function transportKindsText(kinds: readonly string[]): string {
  return kinds.length > 0 ? kinds.map((kind) => kind.charAt(0).toUpperCase() + kind.slice(1)).join(' → ') : 'No modes';
}

function loadLabel(stop: RouteStopView): string {
  const parts: string[] = [stop.loadLabel];
  if (stop.status !== 'active') parts.push(`[${stop.statusLabel}]`);
  return parts.join(' ');
}

export class RouteFinancePanel {
  readonly id = 'routeFinance';

  private readonly callbacks: RouteFinanceCallbacks;
  private root: HTMLElement | null = null;
  private view: RouteManagerView | null = null;
  private lastSignature = '';
  private selectedRouteId: number | null = null;
  private renderCount = 0;

  constructor(callbacks: RouteFinanceCallbacks = {}) {
    this.callbacks = { ...callbacks };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Route finance panel needs a root element.');
    }
    if (this.root === root) {
      this.render(true);
      return;
    }
    if (this.root) this.detach();
    this.root = root;
    root.addEventListener('click', this.onClick);
    this.lastSignature = '';
    this.render(true);
  }

  unmount(): void {
    if (this.root) this.detach();
    this.root = null;
  }

  private detach(): void {
    if (!this.root) return;
    this.root.removeEventListener('click', this.onClick);
    this.root.replaceChildren();
  }

  update(view: RouteManagerView): void {
    if (
      !view ||
      typeof view !== 'object' ||
      !Array.isArray(view.routes) ||
      !Array.isArray(view.groups) ||
      !Array.isArray(view.hubs) ||
      !view.totals ||
      !view.reconciliation
    ) {
      throw new TypeError('Route finance panel needs a route manager view.');
    }
    this.view = view;
    this.render(false);
  }

  getView(): RouteManagerView | null {
    return this.view;
  }

  getSelectedRouteId(): number | null {
    return this.selectedRouteId;
  }

  getRenderCount(): number {
    return this.renderCount;
  }

  selectRoute(routeId: number | null): boolean {
    if (routeId !== null) {
      if (!Number.isInteger(routeId) || !this.view) return false;
      if (!this.view.routes.some((route) => route.routeId === routeId)) return false;
    }
    if (this.selectedRouteId === routeId) return true;
    this.selectedRouteId = routeId;
    this.applySelection();
    if (routeId !== null) this.callbacks.onSelectRoute?.(routeId);
    return true;
  }

  private applySelection(): void {
    const root = this.root;
    if (!root) return;
    for (const card of root.querySelectorAll<HTMLElement>('.route-card')) {
      card.classList.toggle('selected', Number(card.dataset.routeId) === this.selectedRouteId);
    }
  }

  private readonly onClick = (event: Event): void => {
    let node = event.target as HTMLElement | null;
    const root = this.root;
    while (node && node !== root) {
      if (node.dataset && typeof node.dataset.action === 'string') break;
      node = node.parentElement;
    }
    if (!node || node === root || node.dataset.action !== 'select-route') return;
    const routeId = Number(node.dataset.routeId);
    if (!Number.isInteger(routeId)) return;
    if (this.selectedRouteId === routeId) {
      this.callbacks.onSelectRoute?.(routeId);
      return;
    }
    this.selectRoute(routeId);
  };

  private render(force: boolean): void {
    const root = this.root;
    if (!root) return;
    const view = this.view;
    if (!view) {
      if (force || this.lastSignature !== '') {
        root.replaceChildren();
        this.lastSignature = '';
      }
      return;
    }
    let signature: string;
    try {
      signature = JSON.stringify(view);
    } catch {
      signature = `${view.tickKey}:${view.routes.length}:${view.groups.length}:${view.hubs.length}`;
    }
    if (!force && signature === this.lastSignature) return;
    this.lastSignature = signature;
    this.renderCount++;

    const panel = el('div', 'route-finance');
    panel.append(this.renderSummary(view));
    panel.append(this.renderReconciliation(view));
    if (view.groups.length > 0) panel.append(this.renderGroups(view.groups));
    if (view.hubs.length > 0) panel.append(this.renderHubs(view.hubs));
    panel.append(this.renderRoutes(view.routes));
    root.replaceChildren(panel);
    this.applySelection();
  }

  private renderSummary(view: RouteManagerView): HTMLElement {
    const summary = el('p', 'route-finance-summary');
    const vehicleCount = view.routes.reduce((sum, route) => sum + route.vehicleCount, 0);
    summary.textContent =
      `${view.routes.length} ${view.routes.length === 1 ? 'route' : 'routes'} · ` +
      `${vehicleCount} ${vehicleCount === 1 ? 'vehicle' : 'vehicles'} · ` +
      `Income ${formatMoney(view.totals.income)} · Cost ${formatMoney(view.totals.cost)} · ` +
      `Profit ${formatSignedMoney(view.totals.profit)}`;
    return summary;
  }

  private renderReconciliation(view: RouteManagerView): HTMLElement {
    const line = el(
      'p',
      `route-finance-reconciliation ${view.reconciliation.balanced ? 'balanced' : 'unbalanced'}`,
    );
    const rec = view.reconciliation;
    const parts = [
      `Ledger income ${formatMoney(rec.ledger.income)}`,
      `cost ${formatMoney(rec.ledger.cost)}`,
      `net ${formatSignedMoney(rec.ledger.net)}`,
      `Routes ${formatSignedMoney(rec.routes.profit)}`,
      `Unassigned ${formatSignedMoney(rec.unassigned.profit)} (${rec.unassigned.entryCount})`,
      rec.balanced
        ? 'Matches ledger totals'
        : `Off by income ${formatSignedMoney(rec.difference.income)} cost ${formatSignedMoney(rec.difference.cost)}`,
    ];
    line.textContent = parts.join(' · ');
    line.dataset.balanced = String(rec.balanced);
    return line;
  }

  private renderGroups(groups: readonly RouteGroupFinanceView[]): HTMLElement {
    const section = el('section', 'route-finance-groups');
    const title = el('h3', 'route-finance-section-title');
    title.textContent = 'Chain P&L by group';
    section.append(title);
    for (const group of groups) {
      const card = el('div', 'route-group-card');
      card.dataset.groupId = String(group.groupId);
      const head = el('div', 'route-group-head');
      const name = el('strong', 'route-group-name');
      name.textContent = group.name;
      const kinds = el('span', 'route-group-kinds');
      kinds.textContent = transportKindsText(group.transportKinds);
      head.append(name, kinds);
      const stats = el('p', 'route-group-stats');
      stats.textContent =
        `${group.routeIds.length} routes · ${group.vehicleCount} vehicles · ` +
        `capacity ${group.capacity} · cargo ${group.cargoAmount} · ` +
        `load ${Math.round(group.loadFactor * 100)}% · income ${formatMoney(group.income)} · ` +
        `cost ${formatMoney(group.cost)} · profit ${formatSignedMoney(group.profit)} · ` +
        `${formatSignedMoney(group.profitPerDay)}/day`;
      card.append(head, stats);
      section.append(card);
    }
    return section;
  }

  private renderHubs(hubs: readonly RouteHubView[]): HTMLElement {
    const section = el('section', 'route-finance-hubs');
    const title = el('h3', 'route-finance-section-title');
    title.textContent = 'Hubs';
    section.append(title);
    for (const hub of hubs) {
      const card = el('div', 'route-hub-card');
      card.dataset.hubId = hub.hubId;
      const name = el('strong', 'route-hub-name');
      name.textContent = hub.name;
      const detail = el('p', 'route-hub-detail');
      detail.textContent =
        `${hub.stopNames.join(' + ')} · modes ${transportKindsText(hub.transportKinds)} · ` +
        `${hub.routeIds.length} ${hub.routeIds.length === 1 ? 'route' : 'routes'}`;
      card.append(name, detail);
      section.append(card);
    }
    return section;
  }

  private renderRoutes(routes: readonly RouteFinanceView[]): HTMLElement {
    const section = el('div', 'route-finance-routes');
    if (routes.length === 0) {
      const empty = el('p', 'route-finance-empty');
      empty.textContent = 'No routes yet.';
      section.append(empty);
      return section;
    }
    for (const route of routes) section.append(this.renderRoute(route));
    return section;
  }

  private renderRoute(route: RouteFinanceView): HTMLElement {
    const card = el('section', `route-card${route.vehicleCount === 0 ? ' empty' : ''}`);
    card.dataset.routeId = String(route.routeId);
    card.dataset.transport = route.transport;

    const head = el('div', 'route-card-head');
    const title = el('h3', 'route-name');
    title.textContent = `${route.transportIcon} ${route.name}`.trim();
    const meta = el('span', 'route-meta');
    const metaParts = [route.transportLabel];
    if (route.groupName !== '') metaParts.push(`Group: ${route.groupName}`);
    if (route.sharesOrders) metaParts.push('Shared orders');
    meta.textContent = metaParts.join(' · ');
    const profit = el('span', 'route-profit');
    profit.textContent = formatSignedMoney(route.profit);
    profit.classList.toggle('negative', route.profit < 0);
    profit.classList.toggle('positive', route.profit > 0);
    const select = el('button', 'route-select');
    select.type = 'button';
    select.dataset.action = 'select-route';
    select.dataset.routeId = String(route.routeId);
    select.textContent = 'Show route';
    select.title = 'Select this route';
    head.append(title, meta, profit, select);
    card.append(head);

    // Stops in order.
    const stops = el('ol', 'route-stops');
    if (route.stops.length === 0) {
      const none = el('li', 'route-stop-empty');
      none.textContent = 'No stops on this route.';
      stops.append(none);
    }
    route.stops.forEach((stop, index) => {
      const item = el('li', 'route-stop');
      item.dataset.stopId = String(stop.stopId);
      item.dataset.index = String(index);
      const text = el('span', 'route-stop-text');
      const stopParts = [`${stop.name} (${stop.kindLabel})`, loadLabel(stop)];
      if (stop.hubName !== null) stopParts.push(`Hub: ${stop.hubName}`);
      if (stop.cargoWaiting > 0) stopParts.push(`${stop.cargoWaiting} waiting`);
      text.textContent = stopParts.join(' · ');
      item.append(text);
      if (stop.hubId !== null) {
        const hub = el('span', 'route-stop-hub');
        hub.textContent = stop.hubId;
        item.append(hub);
      }
      stops.append(item);
    });
    card.append(stops);

    // Vehicles on the route, across all modes.
    const vehicles = el('ul', 'route-vehicles');
    if (route.vehicles.length === 0) {
      const none = el('li', 'route-empty-vehicles');
      none.textContent = 'No vehicles assigned.';
      vehicles.append(none);
    }
    for (const vehicle of route.vehicles) {
      vehicles.append(this.renderVehicle(vehicle));
    }
    card.append(vehicles);

    // Finance and load stats.
    const stats = el('dl', 'route-stats');
    const addStat = (key: string, label: string, value: string): void => {
      const item = el('div', 'route-stat');
      item.dataset.stat = key;
      const dt = el('dt', 'route-stat-label');
      dt.textContent = label;
      const dd = el('dd', 'route-stat-value');
      dd.textContent = value;
      item.append(dt, dd);
      stats.append(item);
    };
    addStat('vehicles', 'Vehicles', String(route.vehicleCount));
    addStat('units', 'Units', String(route.unitCount));
    addStat('capacity', 'Capacity', String(route.capacity));
    addStat('cargo', 'Cargo', `${route.cargoAmount}/${route.capacity}`);
    addStat('load', 'Load factor', `${route.loadPercent}%`);
    addStat('waiting', 'Cargo waiting', String(route.cargoWaiting));
    addStat('income', 'Income', formatMoney(route.income));
    addStat('cost', 'Cost', formatMoney(route.cost));
    addStat('profit', 'Profit', formatSignedMoney(route.profit));
    addStat('profitPerDay', 'Profit/day', `${formatSignedMoney(route.profitPerDay)}/day`);
    addStat('hubs', 'Hubs', route.hubIds.length === 0 ? '—' : route.hubIds.join(', '));
    card.append(stats);
    return card;
  }

  private renderVehicle(vehicle: RouteVehicleView): HTMLElement {
    const item = el('li', 'route-vehicle');
    item.dataset.vehicleId = String(vehicle.vehicleId);
    item.dataset.transport = vehicle.transport;
    const cargo = vehicle.cargoAmount > 0 ? ` · cargo ${vehicle.cargoAmount}/${vehicle.capacity}` : '';
    item.textContent =
      `${vehicle.name} (${vehicle.transportLabel}, ${vehicle.status}) · ` +
      `${vehicle.unitCount} ${vehicle.unitCount === 1 ? 'unit' : 'units'}${cargo}`;
    return item;
  }
}

export function createRouteFinancePanel(callbacks: RouteFinanceCallbacks = {}): RouteFinancePanel {
  return new RouteFinancePanel(callbacks);
}
