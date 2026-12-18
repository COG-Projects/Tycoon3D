import {
  FLEET_ALERT_LABELS,
  buildFleetAlerts,
  type FleetAlert,
  type FleetAlertKind,
  type FleetAlertSource,
} from '../../sim/fleet/alerts';
import type { TransportKind } from '../../sim/fleet/types';
import { formatMoney } from '../core/widgets';

// UI-009 alerts and notification center. Plain TypeScript and DOM APIs only, no Three.js.
//
// The center lists fleet alerts from FLT-012 (stuck trucks, full stops and other vehicle
// alerts), cash warnings and unlock notices. Clicking an alert selects the relevant truck,
// stop, route, cash view or unlock. The panel never changes simulation state by itself:
// every action goes through a callback and a refused or failed action shows its error message
// in the panel.

// --- Constants ---

export const ALERT_CATEGORIES = ['stuck', 'full_stop', 'cash', 'unlock', 'other'] as const;
export type AlertCategory = (typeof ALERT_CATEGORIES)[number];
export const ALERT_CATEGORY_LABELS: Readonly<Record<AlertCategory, string>> = {
  stuck: 'Stuck',
  full_stop: 'Full stops',
  cash: 'Cash',
  unlock: 'Unlocks',
  other: 'Other',
};
export const ALERT_FILTERS = ['all', ...ALERT_CATEGORIES] as const;
export type AlertFilter = (typeof ALERT_FILTERS)[number];
export const ALERT_FILTER_LABELS: Readonly<Record<AlertFilter, string>> = {
  all: 'All',
  stuck: 'Stuck',
  full_stop: 'Full stops',
  cash: 'Cash',
  unlock: 'Unlocks',
  other: 'Other',
};
export const ALERT_SEVERITIES = ['critical', 'warning', 'info'] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];
export const ALERT_SEVERITY_LABELS: Readonly<Record<AlertSeverity, string>> = {
  critical: 'Critical',
  warning: 'Warning',
  info: 'Info',
};

export function isAlertFilter(value: unknown): value is AlertFilter {
  return typeof value === 'string' && (ALERT_FILTERS as readonly string[]).includes(value);
}

export type AlertCashKind = 'cash_negative' | 'cash_low';
export type AlertKind = FleetAlertKind | AlertCashKind | 'unlock';

export type AlertTarget =
  | { readonly type: 'vehicle'; readonly vehicleId: number }
  | { readonly type: 'stop'; readonly stopId: number }
  | { readonly type: 'route'; readonly routeId: number }
  | { readonly type: 'cash' }
  | { readonly type: 'unlock'; readonly typeId: string };

export interface AlertItem {
  readonly id: string;
  readonly category: AlertCategory;
  readonly kind: AlertKind;
  readonly severity: AlertSeverity;
  readonly title: string;
  readonly message: string;
  readonly vehicleId: number | null;
  readonly vehicleName: string;
  readonly stopId: number | null;
  readonly stopName: string;
  readonly routeId: number | null;
  readonly routeName: string;
  readonly transport: TransportKind | null;
  readonly day: number | null;
  readonly typeId: string | null;
  readonly actionLabel: string;
}

export interface AlertCenterView {
  readonly items: readonly AlertItem[];
  readonly total: number;
  readonly counts: Readonly<Record<AlertCategory, number>>;
  readonly filter: AlertFilter;
  readonly visible: readonly AlertItem[];
  readonly criticalCount: number;
  readonly warningCount: number;
  readonly infoCount: number;
  readonly selectedId: string | null;
  readonly selected: AlertItem | null;
  readonly dismissedCount: number;
}

export interface AlertCashInput {
  readonly money: number;
  readonly dailyNet: number;
  readonly warningDays?: number;
}

export interface AlertUnlockNotice {
  readonly typeId: string;
  readonly name: string;
  readonly transport?: TransportKind;
  readonly day?: number | null;
}

export interface AlertCenterInput {
  readonly fleet: FleetAlertSource;
  readonly cash?: AlertCashInput;
  readonly unlocks?: readonly AlertUnlockNotice[];
  readonly filter?: AlertFilter;
  readonly selectedId?: string | null;
  readonly dismissed?: readonly string[];
  readonly day?: number | null;
}

export interface AlertCenterActions {
  onSelectAlert?: (item: AlertItem, target: AlertTarget) => void;
  onDismiss?: (alertId: string) => void;
}

export interface AlertCenterMessage {
  readonly kind: 'error' | 'info';
  readonly text: string;
  readonly errors: readonly string[];
}

// --- Helpers ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTransportKind(value: unknown): value is TransportKind {
  return value === 'truck' || value === 'train' || value === 'plane' || value === 'boat';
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

function emptyCounts(): Record<AlertCategory, number> {
  const counts = {} as Record<AlertCategory, number>;
  for (const category of ALERT_CATEGORIES) counts[category] = 0;
  return counts;
}

function fleetCategory(kind: FleetAlertKind): AlertCategory {
  if (kind === 'full_stop') return 'full_stop';
  if (kind === 'broken_path' || kind === 'no_route' || kind === 'idle') return 'stuck';
  return 'other';
}

function fleetSeverity(kind: FleetAlertKind): AlertSeverity {
  if (kind === 'broken_path' || kind === 'no_route') return 'critical';
  return 'warning';
}

function transportLabel(kind: TransportKind | null): string {
  if (kind === 'truck') return 'Truck';
  if (kind === 'train') return 'Train';
  if (kind === 'plane') return 'Plane';
  if (kind === 'boat') return 'Boat';
  return '';
}

const SEVERITY_RANK: Readonly<Record<AlertSeverity, number>> = {
  critical: 0,
  warning: 1,
  info: 2,
};
const CATEGORY_RANK: Readonly<Record<AlertCategory, number>> = {
  stuck: 0,
  full_stop: 1,
  cash: 2,
  unlock: 3,
  other: 4,
};

const ALERT_EMPTY_TEXT: Readonly<Record<AlertCategory, string>> = {
  stuck: 'No stuck vehicles.',
  full_stop: 'No full stops.',
  cash: 'No cash warnings.',
  unlock: 'No unlocks yet.',
  other: 'No other alerts.',
};

export function alertTarget(item: Pick<AlertItem, 'category' | 'vehicleId' | 'stopId' | 'routeId' | 'typeId'>): AlertTarget | null {
  if (item.category === 'cash') return { type: 'cash' };
  if (item.category === 'unlock' && item.typeId !== null) {
    return { type: 'unlock', typeId: item.typeId };
  }
  if (item.category === 'full_stop') {
    if (item.stopId !== null) return { type: 'stop', stopId: item.stopId };
    if (item.vehicleId !== null) return { type: 'vehicle', vehicleId: item.vehicleId };
    if (item.routeId !== null) return { type: 'route', routeId: item.routeId };
    return null;
  }
  if (item.vehicleId !== null) return { type: 'vehicle', vehicleId: item.vehicleId };
  if (item.stopId !== null) return { type: 'stop', stopId: item.stopId };
  if (item.routeId !== null) return { type: 'route', routeId: item.routeId };
  return null;
}

function actionLabelFor(target: AlertTarget | null): string {
  if (target === null) return 'Open';
  if (target.type === 'vehicle') return 'Show truck';
  if (target.type === 'stop') return 'Show stop';
  if (target.type === 'route') return 'Show route';
  if (target.type === 'cash') return 'Open finance';
  return 'Open dealership';
}

function validateInput(input: unknown): AlertCenterInput {
  if (
    !isRecord(input) ||
    !isRecord(input.fleet) ||
    !Array.isArray(input.fleet.vehicles) ||
    !Array.isArray(input.fleet.routes)
  ) {
    throw new TypeError('Alert center needs a fleet with vehicles and routes.');
  }
  if (input.fleet.groups !== undefined && !Array.isArray(input.fleet.groups)) {
    throw new TypeError('Alert center fleet groups must be a list.');
  }
  if (input.fleet.stops !== undefined && !Array.isArray(input.fleet.stops)) {
    throw new TypeError('Alert center fleet stops must be a list.');
  }
  if (input.cash !== undefined) {
    if (
      !isRecord(input.cash) ||
      typeof input.cash.money !== 'number' ||
      !Number.isFinite(input.cash.money) ||
      typeof input.cash.dailyNet !== 'number' ||
      !Number.isFinite(input.cash.dailyNet)
    ) {
      throw new TypeError('Alert cash needs numeric money and dailyNet.');
    }
    if (
      input.cash.warningDays !== undefined &&
      (typeof input.cash.warningDays !== 'number' ||
        !Number.isFinite(input.cash.warningDays) ||
        input.cash.warningDays < 0)
    ) {
      throw new TypeError('Alert cash warningDays must be a non-negative number.');
    }
  }
  if (input.unlocks !== undefined) {
    if (!Array.isArray(input.unlocks)) throw new TypeError('Alert unlocks must be a list.');
    for (const entry of input.unlocks) {
      if (
        !isRecord(entry) ||
        typeof entry.typeId !== 'string' ||
        entry.typeId.trim() === '' ||
        typeof entry.name !== 'string' ||
        entry.name.trim() === ''
      ) {
        throw new TypeError('Alert unlock needs a typeId and a name.');
      }
      if (entry.transport !== undefined && !isTransportKind(entry.transport)) {
        throw new TypeError(`Alert unlock has unknown transport: ${String(entry.transport)}.`);
      }
      if (
        entry.day !== undefined &&
        entry.day !== null &&
        (typeof entry.day !== 'number' || !Number.isFinite(entry.day) || entry.day < 0)
      ) {
        throw new TypeError('Alert unlock day must be a non-negative number or null.');
      }
    }
  }
  if (
    input.day !== undefined &&
    input.day !== null &&
    (typeof input.day !== 'number' || !Number.isFinite(input.day) || input.day < 0)
  ) {
    throw new TypeError('Alert day must be a non-negative number or null.');
  }
  if (input.filter !== undefined && !isAlertFilter(input.filter)) {
    throw new TypeError(`Unknown alert filter: ${String(input.filter)}.`);
  }
  if (
    input.selectedId !== undefined &&
    input.selectedId !== null &&
    (typeof input.selectedId !== 'string' || input.selectedId.trim() === '')
  ) {
    throw new TypeError('Selected alert id must be a string or null.');
  }
  if (
    input.dismissed !== undefined &&
    (!Array.isArray(input.dismissed) ||
      input.dismissed.some((id) => typeof id !== 'string' || id.trim() === ''))
  ) {
    throw new TypeError('Alert dismissed ids must be a list of strings.');
  }
  return input as unknown as AlertCenterInput;
}

function buildCashItems(cash: AlertCashInput, day: number | null): AlertItem[] {
  const items: AlertItem[] = [];
  if (cash.money < 0) {
    const base = {
      id: 'cash:negative',
      category: 'cash' as const,
      kind: 'cash_negative' as const,
      severity: 'critical' as const,
      title: 'Cash below zero',
      message: `Cash is below zero (${formatMoney(cash.money)}).`,
      vehicleId: null,
      vehicleName: '',
      stopId: null,
      stopName: '',
      routeId: null,
      routeName: '',
      transport: null,
      day,
      typeId: null,
    };
    items.push({ ...base, actionLabel: actionLabelFor(alertTarget(base)) });
  } else if (cash.dailyNet < 0) {
    const warningDays = cash.warningDays ?? 7;
    const runway = cash.money / -cash.dailyNet;
    if (runway <= warningDays) {
      const days = Math.floor(runway);
      const message =
        days <= 0
          ? `Cash runs out today at ${formatMoney(cash.dailyNet)}/day.`
          : `Cash runs out in ${plural(days, 'day', 'days')} at ${formatMoney(cash.dailyNet)}/day.`;
      const base = {
        id: 'cash:low',
        category: 'cash' as const,
        kind: 'cash_low' as const,
        severity: 'warning' as const,
        title: 'Low cash',
        message,
        vehicleId: null,
        vehicleName: '',
        stopId: null,
        stopName: '',
        routeId: null,
        routeName: '',
        transport: null,
        day,
        typeId: null,
      };
      items.push({ ...base, actionLabel: actionLabelFor(alertTarget(base)) });
    }
  }
  return items;
}

function buildUnlockItems(notices: readonly AlertUnlockNotice[], fallbackDay: number | null): AlertItem[] {
  const seen = new Set<string>();
  const items: AlertItem[] = [];
  for (const notice of notices) {
    const id = `unlock:${notice.typeId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const day = notice.day === undefined ? fallbackDay : notice.day;
    const kindText =
      notice.transport !== undefined
        ? `${notice.name} (${transportLabel(notice.transport)}) is now available.`
        : `${notice.name} is now available.`;
    const base = {
      id,
      category: 'unlock' as const,
      kind: 'unlock' as const,
      severity: 'info' as const,
      title: `Unlocked: ${notice.name}`,
      message: kindText,
      vehicleId: null,
      vehicleName: '',
      stopId: null,
      stopName: '',
      routeId: null,
      routeName: '',
      transport: notice.transport ?? null,
      day,
      typeId: notice.typeId,
    };
    items.push({ ...base, actionLabel: actionLabelFor(alertTarget(base)) });
  }
  return items;
}

function fleetAlertItem(alert: FleetAlert, day: number | null): AlertItem {
  const category = fleetCategory(alert.kind);
  const severity = fleetSeverity(alert.kind);
  const base = {
    id: `fleet:${alert.id}`,
    category,
    kind: alert.kind,
    severity,
    title: `${alert.vehicleName}: ${FLEET_ALERT_LABELS[alert.kind]}`,
    message: alert.message,
    vehicleId: alert.vehicleId,
    vehicleName: alert.vehicleName,
    stopId: alert.stopId,
    stopName: alert.stopName,
    routeId: alert.routeId,
    routeName: alert.routeName,
    transport: alert.transport,
    day,
    typeId: null,
  };
  return { ...base, actionLabel: actionLabelFor(alertTarget(base)) };
}

function compareItems(a: AlertItem, b: AlertItem): number {
  const severityDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
  if (severityDiff !== 0) return severityDiff;
  const categoryDiff = CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category];
  if (categoryDiff !== 0) return categoryDiff;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

// --- View builder ---

export function buildAlertCenterView(input: AlertCenterInput): AlertCenterView {
  const valid = validateInput(input);
  const day = valid.day ?? null;
  const report = buildFleetAlerts(valid.fleet);
  const items: AlertItem[] = [];
  for (const alert of report.alerts) items.push(fleetAlertItem(alert, day));
  if (valid.cash !== undefined) {
    for (const item of buildCashItems(valid.cash, day)) items.push(item);
  }
  if (valid.unlocks !== undefined) {
    for (const item of buildUnlockItems(valid.unlocks, day)) items.push(item);
  }
  items.sort(compareItems);

  const dismissed = new Set(valid.dismissed ?? []);
  const visibleItems = items.filter((item) => !dismissed.has(item.id));

  const counts = emptyCounts();
  let criticalCount = 0;
  let warningCount = 0;
  let infoCount = 0;
  for (const item of visibleItems) {
    counts[item.category] += 1;
    if (item.severity === 'critical') criticalCount += 1;
    else if (item.severity === 'warning') warningCount += 1;
    else infoCount += 1;
  }

  const filter: AlertFilter = valid.filter ?? 'all';
  const visible =
    filter === 'all' ? visibleItems : visibleItems.filter((item) => item.category === filter);

  const selectedId = valid.selectedId ?? null;
  const selected = selectedId === null ? null : (visibleItems.find((item) => item.id === selectedId) ?? null);

  return {
    items: visibleItems,
    total: visibleItems.length,
    counts,
    filter,
    visible,
    criticalCount,
    warningCount,
    infoCount,
    selectedId: selected === null ? null : selected.id,
    selected,
    dismissedCount: dismissed.size,
  };
}

export function emptyAlertText(filter: AlertFilter): string {
  if (filter === 'all') return 'No alerts.';
  return ALERT_EMPTY_TEXT[filter];
}

// --- DOM helpers ---

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

// --- Panel ---

export class AlertCenterPanel {
  readonly id = 'alerts';

  private readonly actions: AlertCenterActions;
  private root: HTMLElement | null = null;
  private fleet: FleetAlertSource | null = null;
  private cash: AlertCashInput | undefined = undefined;
  private unlocks: AlertUnlockNotice[] | undefined = undefined;
  private day: number | null = null;
  private filter: AlertFilter = 'all';
  private selectedId: string | null = null;
  private dismissed = new Set<string>();
  private view: AlertCenterView | null = null;
  private message: AlertCenterMessage | null = null;

  constructor(actions: AlertCenterActions = {}) {
    this.actions = { ...actions };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Alert center needs a root element.');
    }
    if (this.root === root) {
      this.render();
      return;
    }
    if (this.root) {
      this.root.removeEventListener('click', this.onClick);
      this.root.replaceChildren();
    }
    this.root = root;
    root.addEventListener('click', this.onClick);
    this.render();
  }

  unmount(): void {
    if (this.root) {
      this.root.removeEventListener('click', this.onClick);
      this.root.replaceChildren();
    }
    this.root = null;
  }

  update(input: AlertCenterInput): void {
    const valid = validateInput(input);
    this.fleet = valid.fleet;
    this.cash = valid.cash;
    this.unlocks = valid.unlocks ? [...valid.unlocks] : undefined;
    this.day = valid.day ?? null;
    if (valid.filter !== undefined) this.filter = valid.filter;
    if (valid.selectedId !== undefined) this.selectedId = valid.selectedId;
    if (valid.dismissed !== undefined) this.dismissed = new Set(valid.dismissed);
    this.message = null;
    this.render();
    if (this.view && this.selectedId !== null && this.view.selectedId === null) {
      this.selectedId = null;
    }
  }

  getView(): AlertCenterView | null {
    return this.view;
  }

  getMessage(): AlertCenterMessage | null {
    return this.message ? { ...this.message, errors: [...this.message.errors] } : null;
  }

  getSelectedId(): string | null {
    return this.selectedId;
  }

  getFilter(): AlertFilter {
    return this.filter;
  }

  getDismissedIds(): string[] {
    return [...this.dismissed].sort();
  }

  setFilter(filter: unknown): boolean {
    if (!isAlertFilter(filter)) {
      this.fail([`Unknown alert filter: ${describe(filter)}.`]);
      return false;
    }
    if (this.filter === filter) return true;
    this.filter = filter;
    this.message = null;
    this.render();
    return true;
  }

  selectAlert(alertId: unknown): boolean {
    if (!this.view) {
      this.fail(['Alert center has no alerts.']);
      return false;
    }
    if (typeof alertId !== 'string' || alertId.trim() === '') {
      this.fail([`Unknown alert: ${describe(alertId)}.`]);
      return false;
    }
    const item = this.view.items.find((entry) => entry.id === alertId);
    if (!item) {
      this.fail([`Unknown alert: ${alertId}.`]);
      return false;
    }
    this.selectedId = item.id;
    this.message = null;
    this.render();
    const target = alertTarget(item);
    const callback = this.actions.onSelectAlert;
    if (typeof callback === 'function' && target !== null) {
      try {
        callback({ ...item }, target);
      } catch (error) {
        this.fail([error instanceof Error ? error.message : String(error)]);
        return false;
      }
    }
    return true;
  }

  clearSelection(): void {
    this.selectedId = null;
    this.message = null;
    this.render();
  }

  dismissAlert(alertId: unknown): boolean {
    if (!this.view) {
      this.fail(['Alert center has no alerts.']);
      return false;
    }
    if (typeof alertId !== 'string' || alertId.trim() === '') {
      this.fail([`Unknown alert: ${describe(alertId)}.`]);
      return false;
    }
    const item = this.view.items.find((entry) => entry.id === alertId);
    if (!item) {
      this.fail([`Unknown alert: ${alertId}.`]);
      return false;
    }
    const callback = this.actions.onDismiss;
    if (typeof callback === 'function') {
      try {
        callback(alertId);
      } catch (error) {
        this.fail([error instanceof Error ? error.message : String(error)]);
        return false;
      }
    }
    this.dismissed.add(alertId);
    if (this.selectedId === alertId) this.selectedId = null;
    this.message = null;
    this.render();
    return true;
  }

  clearDismissed(): void {
    this.dismissed.clear();
    this.message = null;
    this.render();
  }

  private fail(errors: readonly string[]): void {
    const list = errors.length > 0 ? errors.map(String) : ['Alert action failed.'];
    this.message = { kind: 'error', text: list.join(' '), errors: list };
    this.render();
  }

  private readonly onClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;
    const button = target.closest<HTMLButtonElement>('button[data-action]');
    if (!button || button.disabled) return;
    const action = button.dataset.action;
    if (action === 'filter') this.setFilter(button.dataset.filter);
    else if (action === 'select-alert') this.selectAlert(button.dataset.alertId);
    else if (action === 'dismiss') this.dismissAlert(button.dataset.alertId);
  };

  private render(): void {
    const root = this.root;
    if (!root) return;
    root.replaceChildren();
    if (!this.fleet) {
      this.view = null;
      return;
    }
    const view = buildAlertCenterView({
      fleet: this.fleet,
      cash: this.cash,
      unlocks: this.unlocks,
      day: this.day,
      filter: this.filter,
      selectedId: this.selectedId,
      dismissed: [...this.dismissed],
    });
    this.view = view;

    const panel = el('div', 'alert-center');
    panel.dataset.filter = view.filter;
    panel.dataset.count = String(view.total);
    panel.dataset.selected = view.selectedId ?? '';

    const head = el('div', 'alert-center-head');
    const title = el('h3', 'alert-center-title');
    title.textContent = 'Alerts';
    const summary = el('span', 'alert-center-summary');
    summary.textContent =
      `${plural(view.total, 'alert', 'alerts')} · ` +
      `${view.criticalCount} critical · ${view.warningCount} warning · ${view.infoCount} info`;
    head.append(title, summary);
    panel.append(head);

    if (this.message) {
      const message = el('p', `alert-center-message ${this.message.kind}`);
      message.dataset.kind = this.message.kind;
      message.textContent = this.message.text;
      panel.append(message);
    }

    const tabs = el('div', 'alert-center-tabs');
    for (const filter of ALERT_FILTERS) {
      const button = el('button', `alert-center-tab${filter === view.filter ? ' active' : ''}`);
      button.type = 'button';
      button.dataset.action = 'filter';
      button.dataset.filter = filter;
      const count = filter === 'all' ? view.total : view.counts[filter];
      button.textContent = `${ALERT_FILTER_LABELS[filter]} (${count})`;
      button.title = `Show ${ALERT_FILTER_LABELS[filter].toLowerCase()} alerts`;
      tabs.append(button);
    }
    panel.append(tabs);

    if (view.visible.length === 0) {
      const empty = el('p', 'alert-center-empty');
      empty.textContent = emptyAlertText(view.filter);
      panel.append(empty);
    } else {
      const list = el('ul', 'alert-center-list');
      for (const item of view.visible) {
        list.append(this.renderItem(item, view.selectedId === item.id));
      }
      panel.append(list);
    }
    root.append(panel);
  }

  private renderItem(item: AlertItem, selected: boolean): HTMLElement {
    const target = alertTarget(item);
    const element = el('li', `alert-center-item category-${item.category} severity-${item.severity}${selected ? ' selected' : ''}`);
    element.dataset.alertId = item.id;
    element.dataset.category = item.category;
    element.dataset.kind = item.kind;
    element.dataset.severity = item.severity;
    if (target !== null) element.dataset.target = target.type;
    if (item.vehicleId !== null) element.dataset.vehicleId = String(item.vehicleId);
    if (item.stopId !== null) element.dataset.stopId = String(item.stopId);
    if (item.routeId !== null) element.dataset.routeId = String(item.routeId);
    if (item.typeId !== null) element.dataset.typeId = item.typeId;

    const select = el('button', 'alert-center-item-button');
    select.type = 'button';
    select.dataset.action = 'select-alert';
    select.dataset.alertId = item.id;
    select.title = item.actionLabel;

    const badge = el('span', `alert-center-severity severity-${item.severity}`);
    badge.textContent = ALERT_SEVERITY_LABELS[item.severity];
    const title = el('span', 'alert-center-item-title');
    title.textContent = item.title;
    const message = el('span', 'alert-center-item-message');
    message.textContent = item.message;
    const meta = el('span', 'alert-center-item-meta');
    const bits: string[] = [];
    if (item.vehicleName !== '') bits.push(item.vehicleName);
    if (item.stopName !== '') bits.push(`Stop: ${item.stopName}`);
    if (item.routeName !== '') bits.push(`Route: ${item.routeName}`);
    if (item.day !== null) bits.push(`Day ${Math.floor(item.day)}`);
    bits.push(item.actionLabel);
    meta.textContent = bits.join(' · ');

    select.append(badge, title, message, meta);

    const dismiss = el('button', 'alert-center-dismiss');
    dismiss.type = 'button';
    dismiss.dataset.action = 'dismiss';
    dismiss.dataset.alertId = item.id;
    dismiss.textContent = 'Dismiss';
    dismiss.title = 'Hide this alert';

    element.append(select, dismiss);
    return element;
  }
}

export function createAlertCenterPanel(actions: AlertCenterActions = {}): AlertCenterPanel {
  return new AlertCenterPanel(actions);
}
