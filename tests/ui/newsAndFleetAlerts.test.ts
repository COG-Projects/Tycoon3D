import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { buildFleetAlerts, type FleetAlert, type FleetAlertGroup, type FleetAlertReport, type AlertFix } from '../../src/sim/fleet/alerts';
import { Simulation } from '../../src/sim/simulation';
import { addTownNewsItem, createTownNewsState } from '../../src/sim/towns/news';
import {
  FleetAlertsPanel,
  createFleetAlertsPanel,
  formatAlertSummary,
  type FleetAlertsCallbacks,
} from '../../src/ui/panels/fleetAlerts';
import { SelectionController } from '../../src/ui/panels/selection';

class FakeClassList {
  constructor(private readonly el: FakeElement) {}
  private tokens(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }
  private write(tokens: string[]): void {
    this.el.className = [...new Set(tokens)].join(' ');
  }
  add(...names: string[]): void {
    const tokens = this.tokens();
    for (const name of names) if (!tokens.includes(name)) tokens.push(name);
    this.write(tokens);
  }
  remove(...names: string[]): void {
    this.write(this.tokens().filter((name) => !names.includes(name)));
  }
  contains(name: string): boolean {
    return this.tokens().includes(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.contains(name) : !!force;
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

interface FakeEvent {
  type: string;
  target: FakeElement;
}

class FakeElement {
  id = '';
  className = '';
  textContent = '';
  title = '';
  type = '';
  disabled = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  listeners: Array<{ type: string; fn: (event: FakeEvent) => void }> = [];
  readonly classList = new FakeClassList(this);

  constructor(readonly tagName: string) {}

  addEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners.push({ type, fn });
  }

  removeEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners = this.listeners.filter((listener) => listener.type !== type || listener.fn !== fn);
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      if (node.parent) node.parent.children = node.parent.children.filter((child) => child !== node);
      node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.textContent = '';
    if (nodes.length > 0) this.append(...nodes);
  }

  dispatchEvent(type: string): FakeEvent {
    const event: FakeEvent = { type, target: this };
    let node: FakeElement | null = this;
    while (node) {
      for (const listener of [...node.listeners]) {
        if (listener.type === type) listener.fn(event);
      }
      node = node.parent;
    }
    return event;
  }

  click(): void {
    if (this.disabled) return;
    this.dispatchEvent('click');
  }

  focus(): void {}

  closest(selector: string): FakeElement | null {
    let node: FakeElement | null = this;
    while (node) {
      if (selector.startsWith('.') && node.classList.contains(selector.slice(1))) return node;
      node = node.parent;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const matches: FakeElement[] = [];
    const wantedClass = selector.startsWith('.') ? selector.slice(1) : null;
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (wantedClass && child.classList.contains(wantedClass)) matches.push(child);
        visit(child);
      }
    };
    visit(this);
    return matches;
  }
}

class FakeDocument {
  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase());
  }
}

let previousDocument: unknown;

beforeEach(() => {
  previousDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = new FakeDocument();
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = previousDocument;
});

function byClass(root: FakeElement, className: string): FakeElement[] {
  return root.querySelectorAll(`.${className}`);
}

function textOf(root: FakeElement): string {
  let text = root.textContent;
  for (const child of root.children) text += '\n' + textOf(child);
  return text;
}

function makeReport(): FleetAlertReport {
  const replan: AlertFix = { id: 'replan', label: 'Replan', action: 'replan', automatic: true };
  const orderRule: AlertFix = {
    id: 'change_order_rule',
    label: 'Change order rule',
    action: 'change_order_rule',
    automatic: false,
  };
  const alerts: FleetAlert[] = [7, 8].map((vehicleId) => ({
    id: `alert-${vehicleId}`,
    kind: 'broken_path',
    vehicleId,
    vehicleName: `Truck ${vehicleId}`,
    transport: 'truck',
    routeId: 1,
    routeName: 'Route 1',
    stopId: 2,
    stopName: 'Stop B',
    orderId: 10,
    orderIndex: 0,
    message: 'No route to Stop B.',
    fixes: [replan],
  }));
  const group: FleetAlertGroup = {
    id: 'broken_path:1:2',
    kind: 'broken_path',
    label: 'Broken path',
    title: '2 vehicles on Route 1 wait at Stop B',
    routeId: 1,
    routeName: 'Route 1',
    stopId: 2,
    stopName: 'Stop B',
    vehicleIds: [7, 8],
    count: 2,
    messages: ['No route to Stop B.'],
    fixes: [replan, orderRule],
  };
  return {
    alerts,
    groups: [group],
    byVehicle: new Map([
      [7, [alerts[0]!]],
      [8, [alerts[1]!]],
    ]),
    counts: { broken_path: 2 },
  } as unknown as FleetAlertReport;
}

describe('UI-060 town news in the town info panel', () => {
  test('shows the selected town feed, updates live and never writes simulation state', () => {
    const sim = Simulation.newGame(31);
    const town = sim.state.towns[0]!;
    (sim.state as unknown as { townNews?: unknown }).townNews = createTownNewsState();
    const item = addTownNewsItem(sim.state, {
      kind: 'growth',
      townId: town.id,
      title: `${town.name} grew`,
      message: 'Added 1 new building.',
      severity: 'good',
      day: 2,
      tick: 10,
      dedupeKey: 'ui-060:growth:1',
      data: { buildings: 2 },
    });
    expect(item).not.toBeNull();

    const snapshot = JSON.stringify(sim.state);
    const selection = new SelectionController({ sim });
    const root = new FakeElement('SECTION');
    root.className = 'panel selection-info hidden';
    selection.attach(root as unknown as HTMLElement);

    expect(selection.selectTown(town.id)).toBe(true);
    expect(root.classList.contains('hidden')).toBe(false);
    expect(selection.townPanel.getView()?.townId).toBe(town.id);
    expect(selection.townNewsPanel.getView()?.townId).toBeUndefined();
    expect(selection.townNewsPanel.getView()?.total).toBe(1);
    expect(selection.townNewsPanel.getView()?.counts.growth).toBe(1);
    expect(selection.townNewsPanel.getView()?.items[0]?.title).toBe(`${town.name} grew`);
    expect(textOf(root)).toContain('Town news');
    expect(textOf(root)).toContain(`${town.name} grew`);
    expect(textOf(root)).toContain('Added 1 new building.');
    const rows = byClass(root, 'town-news-item');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.dataset.townId).toBe(String(town.id));

    // Clicking a news row selects its town through the panel callback.
    rows[0]!.click();
    expect(selection.getCurrent()).toEqual({ kind: 'town', id: town.id });

    // Live tick refresh shows a second item without rebuilding the town info view.
    addTownNewsItem(sim.state, {
      kind: 'shortage',
      townId: town.id,
      title: `${town.name} needs mail`,
      message: 'Mail shortage worsened.',
      severity: 'warning',
      day: 2,
      tick: 12,
      dedupeKey: 'ui-060:shortage:1',
      data: { amount: 3 },
    });
    sim.state.tickInDay += 1;
    selection.refreshIfChanged();
    expect(selection.townNewsPanel.getView()?.total).toBe(2);
    expect(selection.townNewsPanel.getView()?.counts.shortage).toBe(1);
    expect(byClass(root, 'town-news-item')).toHaveLength(2);

    // Switching to an industry hides the town hosts and clears the town views.
    expect(selection.selectIndustry(sim.state.industries[0]!.id)).toBe(true);
    expect(selection.townNewsPanel.getView()?.total).toBe(0);
    expect(selection.townPanel.getView()).toBeNull();

    // Selection refresh only reads state; the town news helper never adds fields to it.
    const clean = Simulation.newGame(37);
    const cleanTown = clean.state.towns[0]!;
    const cleanSnapshot = JSON.stringify(clean.state);
    const cleanSelection = new SelectionController({ sim: clean });
    const cleanRoot = new FakeElement('SECTION');
    cleanSelection.attach(cleanRoot as unknown as HTMLElement);
    cleanSelection.selectTown(cleanTown.id);
    cleanSelection.refresh();
    expect('townNews' in (clean.state as unknown as Record<string, unknown>)).toBe(false);
    expect(JSON.stringify(clean.state)).toBe(cleanSnapshot);
    expect(JSON.stringify(sim.state)).not.toBe(snapshot);

    selection.detach();
    cleanSelection.detach();
  });

  test('deduplicates identical news items in the displayed feed', () => {
    const sim = Simulation.newGame(41);
    const town = sim.state.towns[0]!;
    (sim.state as unknown as { townNews?: unknown }).townNews = createTownNewsState();
    const draft = {
      kind: 'rating' as const,
      townId: town.id,
      title: 'Rating up',
      message: 'Rating rose.',
      dedupeKey: 'ui-060:rating:same',
    };
    expect(addTownNewsItem(sim.state, draft)).not.toBeNull();
    expect(addTownNewsItem(sim.state, draft)).toBeNull();
    const selection = new SelectionController({ sim });
    const root = new FakeElement('SECTION');
    selection.attach(root as unknown as HTMLElement);
    selection.selectTown(town.id);
    expect(selection.townNewsPanel.getView()?.total).toBe(1);
    expect(selection.townNewsPanel.getView()?.counts.rating).toBe(1);
    selection.detach();
  });
});

describe('UI-060 grouped fleet alerts panel', () => {
  test('mounts grouped alerts with select-focus and per-vehicle, group and manual fix actions', () => {
    const report = makeReport();
    expect(formatAlertSummary(buildFleetAlerts({ vehicles: [], routes: [] }))).toBe('No fleet alerts.');
    const selectedGroups: string[] = [];
    const recoveredVehicles: Array<{ id: number; action: string }> = [];
    const recoveredGroups: Array<{ ids: readonly number[]; action: string }> = [];
    const fixes: Array<{ action: string; groupId: string }> = [];
    const callbacks: FleetAlertsCallbacks = {
      onSelectGroup: (groupId) => selectedGroups.push(groupId),
      onRecoverVehicle: (vehicleId, action) => recoveredVehicles.push({ id: vehicleId, action }),
      onRecoverGroup: (vehicleIds, action) => recoveredGroups.push({ ids: vehicleIds, action }),
      onFix: (fix, group) => fixes.push({ action: fix.action, groupId: group.id }),
    };
    const panel = createFleetAlertsPanel(callbacks);
    expect(panel).toBeInstanceOf(FleetAlertsPanel);
    expect(panel.id).toBe('fleetAlerts');

    const root = new FakeElement('DIV');
    panel.mount(root as unknown as HTMLElement);
    panel.update(report);
    expect(panel.getRenderCount()).toBe(1);
    expect(panel.getView()).toBe(report);
    expect(byClass(root, 'fleet-alerts')).toHaveLength(1);
    expect(byClass(root, 'fleet-alerts-summary')[0]!.textContent).toBe(
      '2 alerts in 1 group · 2 vehicles need help',
    );
    expect(byClass(root, 'fleet-alert-kinds')[0]!.textContent).toBe('Broken path 2');
    const cards = byClass(root, 'fleet-alert-group');
    expect(cards).toHaveLength(1);
    expect(cards[0]!.dataset.groupId).toBe('broken_path:1:2');
    expect(textOf(cards[0]!)).toContain('2 vehicles on Route 1 wait at Stop B');
    expect(byClass(cards[0]!, 'fleet-alert-vehicle')).toHaveLength(2);

    // Selecting a group focuses it through the callback and marks it selected.
    byClass(cards[0]!, 'fleet-alert-select')[0]!.click();
    expect(selectedGroups).toEqual(['broken_path:1:2']);
    expect(panel.getSelectedGroupId()).toBe('broken_path:1:2');
    expect(cards[0]!.classList.contains('selected')).toBe(true);

    // Per-vehicle recovery button calls back with the vehicle id and action.
    const vehicleButtons = byClass(cards[0]!, 'fleet-alert-recover');
    expect(vehicleButtons.map((button) => button.dataset.vehicleId)).toEqual(['7', '8']);
    vehicleButtons[1]!.click();
    expect(recoveredVehicles).toEqual([{ id: 8, action: 'replan' }]);

    // Group automatic fix recovers every vehicle in the group; manual fix uses onFix.
    const fixButtons = byClass(cards[0]!, 'fleet-alert-fix');
    expect(fixButtons.map((button) => button.dataset.fix)).toEqual(['replan', 'change_order_rule']);
    fixButtons[0]!.click();
    expect(recoveredGroups).toEqual([{ ids: [7, 8], action: 'replan' }]);
    fixButtons[1]!.click();
    expect(fixes).toEqual([{ action: 'change_order_rule', groupId: 'broken_path:1:2' }]);

    // An unchanged report does not rebuild the grouped view.
    panel.update(makeReport());
    expect(panel.getRenderCount()).toBe(1);

    panel.unmount();
    expect(root.children).toHaveLength(0);
  });

  test('renders the empty grouped alert state and recovers on remount', () => {
    const panel = new FleetAlertsPanel();
    const root = new FakeElement('DIV');
    panel.mount(root as unknown as HTMLElement);
    panel.update(buildFleetAlerts({ vehicles: [], routes: [] }));
    expect(byClass(root, 'fleet-alerts-summary')[0]!.textContent).toBe('No fleet alerts.');
    expect(byClass(root, 'fleet-alerts-empty')[0]!.textContent).toBe('No fleet alerts.');
    expect(byClass(root, 'fleet-alert-group')).toHaveLength(0);
    panel.update(makeReport());
    expect(byClass(root, 'fleet-alert-group')).toHaveLength(1);
    panel.unmount();
    const secondRoot = new FakeElement('DIV');
    panel.mount(secondRoot as unknown as HTMLElement);
    expect(byClass(secondRoot, 'fleet-alert-group')).toHaveLength(1);
    panel.unmount();
  });
});
