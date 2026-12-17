import {
  FLEET_ALERT_KINDS,
  FLEET_ALERT_LABELS,
  isAlertRecoveryAction,
  summarizeAlertReport,
  type AlertFix,
  type AlertRecoveryAction,
  type FleetAlert,
  type FleetAlertGroup,
  type FleetAlertReport,
} from '../../sim/fleet/alerts';

// FLT-012 fleet alerts panel. Shows alerts grouped by cause (for example "3 vehicles on Route 7
// wait at Stop A"), the messages under each cause and one-click fix buttons. Recovery buttons
// call callbacks; the panel never changes fleet state. Plain TypeScript and DOM APIs only, no
// Three.js.

export interface FleetAlertsCallbacks {
  onSelectGroup?: (groupId: string) => void;
  onRecoverVehicle?: (vehicleId: number, action: AlertRecoveryAction) => void;
  onRecoverGroup?: (vehicleIds: readonly number[], action: AlertRecoveryAction) => void;
  onFix?: (fix: AlertFix, group: FleetAlertGroup) => void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

export function formatAlertSummary(report: FleetAlertReport): string {
  const summary = summarizeAlertReport(report);
  if (summary.totalAlerts === 0) return 'No fleet alerts.';
  const alertWord = summary.totalAlerts === 1 ? 'alert' : 'alerts';
  const groupWord = summary.totalGroups === 1 ? 'group' : 'groups';
  const singleVehicle = summary.vehiclesWithAlerts === 1;
  const vehicleWord = singleVehicle ? 'vehicle needs' : 'vehicles need';
  return `${summary.totalAlerts} ${alertWord} in ${summary.totalGroups} ${groupWord} · ${summary.vehiclesWithAlerts} ${vehicleWord} help`;
}

function kindCountsText(report: FleetAlertReport): string {
  const parts: string[] = [];
  for (const kind of FLEET_ALERT_KINDS) {
    const count = report.counts[kind] ?? 0;
    if (count > 0) parts.push(`${FLEET_ALERT_LABELS[kind]} ${count}`);
  }
  return parts.join(' · ');
}

function reportSignature(report: FleetAlertReport): string {
  return JSON.stringify({
    total: report.alerts.length,
    groups: report.groups.map((group) => ({
      id: group.id,
      title: group.title,
      vehicleIds: group.vehicleIds,
      messages: group.messages,
      fixes: group.fixes.map((fix) => fix.action),
    })),
  });
}

export class FleetAlertsPanel {
  readonly id = 'fleetAlerts';

  private readonly callbacks: FleetAlertsCallbacks;
  private root: HTMLElement | null = null;
  private report: FleetAlertReport | null = null;
  private lastSignature = '';
  private selectedGroupId: string | null = null;
  private renderCount = 0;

  constructor(callbacks: FleetAlertsCallbacks = {}) {
    this.callbacks = { ...callbacks };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Fleet alerts panel needs a root element.');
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

  update(report: FleetAlertReport): void {
    if (
      !report ||
      typeof report !== 'object' ||
      !Array.isArray(report.alerts) ||
      !Array.isArray(report.groups) ||
      !report.counts
    ) {
      throw new TypeError('Fleet alerts panel needs an alert report.');
    }
    this.report = report;
    this.render(false);
  }

  getView(): FleetAlertReport | null {
    return this.report;
  }

  getSelectedGroupId(): string | null {
    return this.selectedGroupId;
  }

  getRenderCount(): number {
    return this.renderCount;
  }

  selectGroup(groupId: string | null): boolean {
    if (groupId !== null) {
      if (typeof groupId !== 'string' || !this.report) return false;
      if (!this.report.groups.some((group) => group.id === groupId)) return false;
    }
    if (this.selectedGroupId === groupId) return true;
    this.selectedGroupId = groupId;
    this.applySelection();
    if (groupId !== null) this.callbacks.onSelectGroup?.(groupId);
    return true;
  }

  private applySelection(): void {
    const root = this.root;
    if (!root) return;
    for (const card of root.querySelectorAll<HTMLElement>('.fleet-alert-group')) {
      card.classList.toggle('selected', card.dataset.groupId === this.selectedGroupId);
    }
  }

  private readonly onClick = (event: Event): void => {
    let node = event.target as HTMLElement | null;
    const root = this.root;
    while (node && node !== root) {
      if (node.dataset && typeof node.dataset.action === 'string') break;
      node = node.parentElement;
    }
    if (!node || node === root) return;
    const action = node.dataset.action;
    if (action === 'select-group') {
      const groupId = node.dataset.groupId ?? '';
      if (!groupId) return;
      if (this.selectedGroupId === groupId) {
        this.callbacks.onSelectGroup?.(groupId);
        return;
      }
      this.selectGroup(groupId);
      return;
    }
    if (action === 'recover-vehicle') {
      const vehicleId = Number(node.dataset.vehicleId);
      const recovery = node.dataset.recovery;
      if (!Number.isInteger(vehicleId) || !isAlertRecoveryAction(recovery)) return;
      this.callbacks.onRecoverVehicle?.(vehicleId, recovery);
      return;
    }
    if (action === 'group-fix') {
      const group = this.report?.groups.find((entry) => entry.id === node.dataset.groupId);
      if (!group) return;
      const fix = group.fixes.find((entry) => entry.action === node.dataset.fix);
      if (!fix) return;
      if (isAlertRecoveryAction(fix.action)) {
        this.callbacks.onRecoverGroup?.(group.vehicleIds, fix.action);
      } else {
        this.callbacks.onFix?.(fix, group);
      }
    }
  };

  private render(force: boolean): void {
    const root = this.root;
    if (!root) return;
    const report = this.report;
    if (!report) {
      if (force || this.lastSignature !== '') {
        root.replaceChildren();
        this.lastSignature = '';
      }
      return;
    }
    const signature = reportSignature(report);
    if (!force && signature === this.lastSignature) return;
    this.lastSignature = signature;
    this.renderCount += 1;

    const container = el('section', 'fleet-alerts');
    container.dataset.panel = this.id;
    const summary = el('header', 'fleet-alerts-summary');
    summary.textContent = formatAlertSummary(report);
    container.append(summary);

    if (report.groups.length > 0) {
      const chips = el('div', 'fleet-alert-kinds');
      chips.textContent = kindCountsText(report);
      container.append(chips);
    }

    if (report.groups.length === 0) {
      const empty = el('div', 'fleet-alerts-empty');
      empty.textContent = 'No fleet alerts.';
      container.append(empty);
      root.replaceChildren(container);
      return;
    }

    const list = el('div', 'fleet-alert-groups');
    for (const group of report.groups) {
      list.append(this.renderGroup(report, group));
    }
    container.append(list);
    root.replaceChildren(container);
    this.applySelection();
  }

  private renderGroup(report: FleetAlertReport, group: FleetAlertGroup): HTMLElement {
    const card = el('article', `fleet-alert-group kind-${group.kind}`);
    card.dataset.groupId = group.id;
    card.dataset.kind = group.kind;

    const header = el('header', 'fleet-alert-group-header');
    const title = el('span', 'fleet-alert-title');
    title.textContent = group.title;
    const badge = el('span', 'fleet-alert-count');
    badge.textContent = String(group.count);
    const select = el('button', 'fleet-alert-select');
    select.type = 'button';
    select.dataset.action = 'select-group';
    select.dataset.groupId = group.id;
    select.textContent = 'Select';
    header.append(title, badge, select);
    card.append(header);

    const messages = el('div', 'fleet-alert-messages');
    for (const message of group.messages) {
      const row = el('div', 'fleet-alert-message');
      row.textContent = message;
      messages.append(row);
    }
    card.append(messages);

    const members = el('div', 'fleet-alert-vehicles');
    const alertsByVehicle = new Map<number, FleetAlert>();
    for (const alert of report.alerts) {
      if (group.vehicleIds.includes(alert.vehicleId) && !alertsByVehicle.has(alert.vehicleId)) {
        alertsByVehicle.set(alert.vehicleId, alert);
      }
    }
    for (const vehicleId of group.vehicleIds) {
      const alert = alertsByVehicle.get(vehicleId);
      if (!alert) continue;
      const row = el('div', 'fleet-alert-vehicle');
      row.dataset.vehicleId = String(vehicleId);
      const label = el('span', 'fleet-alert-vehicle-name');
      label.textContent = `${alert.vehicleName}: ${alert.message}`;
      row.append(label);
      for (const fix of alert.fixes) {
        if (!isAlertRecoveryAction(fix.action)) continue;
        const button = el('button', 'fleet-alert-recover');
        button.type = 'button';
        button.dataset.action = 'recover-vehicle';
        button.dataset.vehicleId = String(vehicleId);
        button.dataset.recovery = fix.action;
        button.textContent = fix.label;
        row.append(button);
      }
      members.append(row);
    }
    card.append(members);

    const fixes = el('footer', 'fleet-alert-fixes');
    for (const fix of group.fixes) {
      const button = el('button', 'fleet-alert-fix');
      button.type = 'button';
      button.dataset.action = 'group-fix';
      button.dataset.groupId = group.id;
      button.dataset.fix = fix.action;
      button.dataset.automatic = fix.automatic ? 'true' : 'false';
      button.textContent = fix.label;
      fixes.append(button);
    }
    card.append(fixes);
    return card;
  }
}

export function createFleetAlertsPanel(callbacks: FleetAlertsCallbacks = {}): FleetAlertsPanel {
  return new FleetAlertsPanel(callbacks);
}
