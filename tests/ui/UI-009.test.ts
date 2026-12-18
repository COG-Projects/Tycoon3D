import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { FleetAlertSource } from '../../src/sim/fleet/alerts';
import type { AlertStopInfo } from '../../src/sim/fleet/alerts';
import type { Route } from '../../src/sim/routes/types';
import type { RouteOrder } from '../../src/sim/routes/types';
import type { VehicleState, VehicleStatus } from '../../src/sim/fleet/types';
import {
  AlertCenterPanel,
  alertTarget,
  buildAlertCenterView,
  createAlertCenterPanel,
  type AlertCenterActions,
  type AlertCenterInput,
  type AlertItem,
} from '../../src/ui/panels/alerts';

// --- Minimal fake DOM ---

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
  parent: FakeElement | null = null;
  id = '';
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  title = '';
  type = '';
  value = '';
  disabled = false;
  children: FakeElement[] = [];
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
      node.parent = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    if (nodes.length > 0) this.append(...nodes);
  }
  closest(selector: string): FakeElement | null {
    let node: FakeElement | null = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parent;
    }
    return null;
  }
  matches(selector: string): boolean {
    if (selector === 'button[data-action]') {
      return this.tagName === 'BUTTON' && this.dataset.action !== undefined;
    }
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    return this.tagName === selector.toUpperCase();
  }
  private fire(type: string): void {
    const event: FakeEvent = { type, target: this };
    let node: FakeElement | null = this;
    while (node) {
      for (const listener of [...node.listeners]) {
        if (listener.type === type) listener.fn(event);
      }
      node = node.parent;
    }
  }
  click(): void {
    if (this.disabled) return;
    this.fire('click');
  }
  change(value?: string): void {
    if (value !== undefined) this.value = value;
    this.fire('change');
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

function walk(root: FakeElement, visit: (node: FakeElement) => void): void {
  visit(root);
  for (const child of root.children) walk(child, visit);
}
function byClass(root: FakeElement, className: string): FakeElement[] {
  const out: FakeElement[] = [];
  walk(root, (node) => {
    if (node.classList.contains(className)) out.push(node);
  });
  return out;
}
function one(root: FakeElement, className: string): FakeElement {
  const found = byClass(root, className);
  if (found.length === 0) throw new Error(`Missing .${className}`);
  return found[0];
}
function actionsNamed(root: FakeElement, action: string): FakeElement[] {
  const out: FakeElement[] = [];
  walk(root, (node) => {
    if (node.tagName === 'BUTTON' && node.dataset.action === action) out.push(node);
  });
  return out;
}
function makeRoot(): FakeElement {
  return new FakeDocument().createElement('div');
}

// --- Fixtures ---

const STOPS: AlertStopInfo[] = [
  { id: 10, name: 'Farm', active: true },
  { id: 20, name: 'Mill', active: true, storageCapacity: 5, storedUnits: 5 },
] as unknown as AlertStopInfo[];

function order(id: number, stopId: number): RouteOrder {
  return {
    id,
    stopId,
    tile: { x: stopId, y: stopId },
    load: 'load',
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  };
}

const ROUTE1: Route = { id: 1, name: 'Grain Run', transport: 'truck', groupId: null, orders: [order(11, 10), order(12, 20)] };
const ROUTE2: Route = { id: 2, name: 'Paused Line', transport: 'truck', groupId: null, orders: [] };

function makeTruck(
  id: number,
  name: string,
  routeId: number | null,
  status: VehicleStatus,
  currentOrder = 0,
  condition = 1,
): VehicleState {
  return {
    id,
    name,
    transport: 'truck',
    typeId: 'truck_basic',
    units: [{ id: id * 10 + 1, typeId: 'truck_basic', cargo: null, condition, ageTicks: 0 }],
    routeId,
    groupId: null,
    tile: { x: 0, y: 0 },
    lastDir: 'east',
    currentOrder,
    path: [],
    pathIndex: 0,
    progress: 0,
    status,
    dwellTicks: 0,
    dwellReason: 'none',
    alert: null,
    tripDistance: 0,
    tripTicks: 0,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
  } as unknown as VehicleState;
}

const VEHICLES: VehicleState[] = [
  makeTruck(1, 'Truck 1', 1, 'waitingForRoute', 0, 1),
  makeTruck(2, 'Truck 2', 1, 'driving', 1, 1),
  makeTruck(3, 'Truck 3', null, 'idle', 0, 1),
  makeTruck(4, 'Truck 4', 2, 'paused', 0, 0.2),
];

const FLEET_SOURCE: FleetAlertSource = {
  vehicles: VEHICLES,
  routes: [ROUTE1, ROUTE2],
  stops: STOPS,
};

interface Recorder {
  calls: string[];
  actions: AlertCenterActions;
}

function recorder(options: { failWith?: string; throwWith?: string } = {}): Recorder {
  const calls: string[] = [];
  const actions: AlertCenterActions = {
    onSelectAlert: (item, target) => {
      calls.push(`select:${item.id}:${target.type}`);
      if (options.throwWith) throw new Error(options.throwWith);
      if (options.failWith !== undefined) throw new Error(options.failWith || 'Refused.');
    },
    onDismiss: (alertId) => {
      calls.push(`dismiss:${alertId}`);
      if (options.throwWith) throw new Error(options.throwWith);
      if (options.failWith !== undefined) throw new Error(options.failWith || 'Refused.');
    },
  };
  if (options.failWith === 'return') {
    actions.onSelectAlert = (item, target) => {
      calls.push(`select:${item.id}:${target.type}`);
      return undefined;
    };
  }
  return { calls, actions };
}

// --- Tests ---

describe('UI-009 alerts and notification center view', () => {
  test('lists stuck trucks, full stops and other vehicle alerts with correct targets', () => {
    const view = buildAlertCenterView({ fleet: FLEET_SOURCE });
    expect(view.total).toBe(4);
    expect(view.counts).toEqual({ stuck: 2, full_stop: 1, cash: 0, unlock: 0, other: 1 });
    expect(view.criticalCount).toBe(1);
    expect(view.warningCount).toBe(3);
    expect(view.infoCount).toBe(0);
    expect(view.filter).toBe('all');
    expect(view.visible.length).toBe(4);

    const ids = view.items.map((item) => item.id);
    expect(ids).toEqual([
      'fleet:broken_path:1:10:11',
      'fleet:idle:3:-:-',
      'fleet:full_stop:2:20:12',
      'fleet:low_condition:4:-:-',
    ]);

    const stuck = view.items[0];
    expect(stuck.category).toBe('stuck');
    expect(stuck.severity).toBe('critical');
    expect(stuck.title).toBe('Truck 1: Broken path');
    expect(stuck.message).toBe('Waiting for a route to Farm.');
    expect(stuck.vehicleId).toBe(1);
    expect(stuck.stopId).toBe(10);
    expect(stuck.routeId).toBe(1);
    expect(stuck.transport).toBe('truck');
    expect(stuck.actionLabel).toBe('Show truck');
    expect(alertTarget(stuck)).toEqual({ type: 'vehicle', vehicleId: 1 });

    const idle = view.items[1];
    expect(idle.category).toBe('stuck');
    expect(idle.severity).toBe('warning');
    expect(idle.title).toBe('Truck 3: Idle');
    expect(idle.message).toBe('No route assigned.');
    expect(idle.vehicleId).toBe(3);
    expect(idle.stopId).toBeNull();
    expect(idle.routeId).toBeNull();
    expect(idle.actionLabel).toBe('Show truck');
    expect(alertTarget(idle)).toEqual({ type: 'vehicle', vehicleId: 3 });

    const fullStop = view.items[2];
    expect(fullStop.category).toBe('full_stop');
    expect(fullStop.severity).toBe('warning');
    expect(fullStop.title).toBe('Truck 2: Stop is full');
    expect(fullStop.message).toBe('Mill is full (5/5 units).');
    expect(fullStop.vehicleId).toBe(2);
    expect(fullStop.stopId).toBe(20);
    expect(fullStop.routeId).toBe(1);
    expect(fullStop.actionLabel).toBe('Show stop');
    expect(alertTarget(fullStop)).toEqual({ type: 'stop', stopId: 20 });

    const low = view.items[3];
    expect(low.category).toBe('other');
    expect(low.severity).toBe('warning');
    expect(low.title).toBe('Truck 4: Low condition');
    expect(low.vehicleId).toBe(4);
    expect(low.actionLabel).toBe('Show truck');
    expect(alertTarget(low)).toEqual({ type: 'vehicle', vehicleId: 4 });

    // Full stop without a stop falls back to vehicle, then route.
    expect(
      alertTarget({
        category: 'full_stop',
        vehicleId: null,
        stopId: null,
        routeId: 7,
        typeId: null,
      } as Pick<AlertItem, 'category' | 'vehicleId' | 'stopId' | 'routeId' | 'typeId'>),
    ).toEqual({ type: 'route', routeId: 7 });
    expect(
      alertTarget({
        category: 'other',
        vehicleId: null,
        stopId: null,
        routeId: null,
        typeId: null,
      } as Pick<AlertItem, 'category' | 'vehicleId' | 'stopId' | 'routeId' | 'typeId'>),
    ).toBeNull();
  });

  test('adds cash warnings for negative and low cash', () => {
    const negative = buildAlertCenterView({
      fleet: { vehicles: [], routes: [] },
      cash: { money: -250, dailyNet: -10 },
    });
    expect(negative.total).toBe(1);
    expect(negative.items[0].id).toBe('cash:negative');
    expect(negative.items[0].category).toBe('cash');
    expect(negative.items[0].severity).toBe('critical');
    expect(negative.items[0].title).toBe('Cash below zero');
    expect(negative.items[0].message).toBe('Cash is below zero (-$250).');
    expect(negative.items[0].actionLabel).toBe('Open finance');
    expect(alertTarget(negative.items[0])).toEqual({ type: 'cash' });

    const low = buildAlertCenterView({
      fleet: { vehicles: [], routes: [] },
      cash: { money: 5000, dailyNet: -1000 },
    });
    expect(low.total).toBe(1);
    expect(low.items[0].id).toBe('cash:low');
    expect(low.items[0].severity).toBe('warning');
    expect(low.items[0].title).toBe('Low cash');
    expect(low.items[0].message).toBe('Cash runs out in 5 days at -$1,000/day.');
    expect(low.criticalCount).toBe(0);
    expect(low.warningCount).toBe(1);

    const today = buildAlertCenterView({
      fleet: { vehicles: [], routes: [] },
      cash: { money: 0, dailyNet: -100 },
    });
    expect(today.items[0].message).toBe('Cash runs out today at -$100/day.');

    const healthy = buildAlertCenterView({
      fleet: { vehicles: [], routes: [] },
      cash: { money: 50000, dailyNet: -100 },
    });
    expect(healthy.total).toBe(0);

    const shortHorizon = buildAlertCenterView({
      fleet: { vehicles: [], routes: [] },
      cash: { money: 5000, dailyNet: -1000, warningDays: 2 },
    });
    expect(shortHorizon.total).toBe(0);

    const positive = buildAlertCenterView({
      fleet: { vehicles: [], routes: [] },
      cash: { money: 1000, dailyNet: 50 },
    });
    expect(positive.total).toBe(0);
  });

  test('lists unlocks and deduplicates by type id', () => {
    const view = buildAlertCenterView({
      fleet: { vehicles: [], routes: [] },
      unlocks: [
        { typeId: 'truck_big', name: 'Big Truck', transport: 'truck', day: 12 },
        { typeId: 'truck_big', name: 'Duplicate' },
        { typeId: 'plane_fast', name: 'Fast Plane' },
      ],
      day: 5,
    });
    expect(view.total).toBe(2);
    expect(view.counts.unlock).toBe(2);
    expect(view.infoCount).toBe(2);
    const ids = view.items.map((item) => item.id);
    expect(ids).toEqual(['unlock:plane_fast', 'unlock:truck_big']);
    const plane = view.items[0];
    expect(plane.title).toBe('Unlocked: Fast Plane');
    expect(plane.message).toBe('Fast Plane is now available.');
    expect(plane.transport).toBeNull();
    expect(plane.day).toBe(5);
    expect(plane.typeId).toBe('plane_fast');
    expect(plane.actionLabel).toBe('Open dealership');
    expect(alertTarget(plane)).toEqual({ type: 'unlock', typeId: 'plane_fast' });
    const truck = view.items[1];
    expect(truck.message).toBe('Big Truck (Truck) is now available.');
    expect(truck.day).toBe(12);
  });

  test('filters, dismisses and resolves selection', () => {
    const dismissed = buildAlertCenterView({
      fleet: FLEET_SOURCE,
      dismissed: ['fleet:idle:3:-:-'],
    });
    expect(dismissed.total).toBe(3);
    expect(dismissed.dismissedCount).toBe(1);
    expect(dismissed.items.some((item) => item.id === 'fleet:idle:3:-:-')).toBe(false);

    const filtered = buildAlertCenterView({ fleet: FLEET_SOURCE, filter: 'stuck' });
    expect(filtered.filter).toBe('stuck');
    expect(filtered.visible.length).toBe(2);
    expect(filtered.visible.every((item) => item.category === 'stuck')).toBe(true);

    const selected = buildAlertCenterView({
      fleet: FLEET_SOURCE,
      selectedId: 'fleet:full_stop:2:20:12',
    });
    expect(selected.selectedId).toBe('fleet:full_stop:2:20:12');
    expect(selected.selected?.message).toBe('Mill is full (5/5 units).');

    const missing = buildAlertCenterView({ fleet: FLEET_SOURCE, selectedId: 'nope' });
    expect(missing.selectedId).toBeNull();
    expect(missing.selected).toBeNull();

    const empty = buildAlertCenterView({ fleet: { vehicles: [], routes: [] } });
    expect(empty.total).toBe(0);
    expect(empty.visible.length).toBe(0);
  });

  test('rejects bad input', () => {
    expect(() => buildAlertCenterView(null as unknown as AlertCenterInput)).toThrow(
      'Alert center needs a fleet with vehicles and routes.',
    );
    expect(() =>
      buildAlertCenterView({ fleet: { vehicles: 'bad', routes: [] } } as unknown as AlertCenterInput),
    ).toThrow('Alert center needs a fleet with vehicles and routes.');
    expect(() =>
      buildAlertCenterView({
        fleet: { vehicles: [], routes: [] },
        cash: { money: 'bad', dailyNet: 0 },
      } as unknown as AlertCenterInput),
    ).toThrow('Alert cash needs numeric money and dailyNet.');
    expect(() =>
      buildAlertCenterView({
        fleet: { vehicles: [], routes: [] },
        cash: { money: 10, dailyNet: -1, warningDays: -1 },
      } as unknown as AlertCenterInput),
    ).toThrow('Alert cash warningDays must be a non-negative number.');
    expect(() =>
      buildAlertCenterView({
        fleet: { vehicles: [], routes: [] },
        unlocks: 'bad',
      } as unknown as AlertCenterInput),
    ).toThrow('Alert unlocks must be a list.');
    expect(() =>
      buildAlertCenterView({
        fleet: { vehicles: [], routes: [] },
        unlocks: [{ typeId: 'x' }],
      } as unknown as AlertCenterInput),
    ).toThrow('Alert unlock needs a typeId and a name.');
    expect(() =>
      buildAlertCenterView({
        fleet: { vehicles: [], routes: [] },
        unlocks: [{ typeId: 'x', name: 'X', transport: 'car' }],
      } as unknown as AlertCenterInput),
    ).toThrow('Alert unlock has unknown transport: car.');
    expect(() =>
      buildAlertCenterView({
        fleet: { vehicles: [], routes: [] },
        unlocks: [{ typeId: 'x', name: 'X', day: -1 }],
      } as unknown as AlertCenterInput),
    ).toThrow('Alert unlock day must be a non-negative number or null.');
    expect(() =>
      buildAlertCenterView({
        fleet: { vehicles: [], routes: [] },
        day: -1,
      } as unknown as AlertCenterInput),
    ).toThrow('Alert day must be a non-negative number or null.');
    expect(() =>
      buildAlertCenterView({
        fleet: { vehicles: [], routes: [] },
        filter: 'bogus',
      } as unknown as AlertCenterInput),
    ).toThrow('Unknown alert filter: bogus.');
    expect(() =>
      buildAlertCenterView({
        fleet: { vehicles: [], routes: [] },
        selectedId: '',
      } as unknown as AlertCenterInput),
    ).toThrow('Selected alert id must be a string or null.');
    expect(() =>
      buildAlertCenterView({
        fleet: { vehicles: [], routes: [] },
        dismissed: [''],
      } as unknown as AlertCenterInput),
    ).toThrow('Alert dismissed ids must be a list of strings.');
  });
});

describe('UI-009 alerts and notification center panel', () => {
  test('renders alerts and selects the relevant target through callbacks', () => {
    const rec = recorder();
    const root = makeRoot();
    const panel = new AlertCenterPanel(rec.actions);
    panel.mount(root);
    expect(panel.getView()).toBeNull();
    expect(root.children.length).toBe(0);

    panel.update({ fleet: FLEET_SOURCE });
    expect(one(root, 'alert-center-title').textContent).toBe('Alerts');
    expect(one(root, 'alert-center-summary').textContent).toBe('4 alerts · 1 critical · 3 warning · 0 info');
    expect(byClass(root, 'alert-center-message').length).toBe(0);
    expect(byClass(root, 'alert-center-item').length).toBe(4);
    expect(byClass(root, 'alert-center-tab').length).toBe(6);
    expect(one(root, 'alert-center').dataset.filter).toBe('all');
    expect(one(root, 'alert-center').dataset.count).toBe('4');

    const first = byClass(root, 'alert-center-item')[0];
    expect(first.dataset.alertId).toBe('fleet:broken_path:1:10:11');
    expect(first.dataset.category).toBe('stuck');
    expect(first.dataset.kind).toBe('broken_path');
    expect(first.dataset.severity).toBe('critical');
    expect(first.dataset.target).toBe('vehicle');
    expect(first.dataset.vehicleId).toBe('1');
    expect(first.dataset.stopId).toBe('10');
    expect(first.dataset.routeId).toBe('1');
    expect(byClass(first, 'alert-center-item-title')[0].textContent).toBe('Truck 1: Broken path');
    expect(byClass(first, 'alert-center-item-message')[0].textContent).toBe('Waiting for a route to Farm.');
    expect(byClass(first, 'alert-center-severity')[0].textContent).toBe('Critical');

    // Select the first alert: callback fires with the vehicle target.
    actionsNamed(root, 'select-alert')[0].click();
    expect(rec.calls).toEqual(['select:fleet:broken_path:1:10:11:vehicle']);
    expect(panel.getSelectedId()).toBe('fleet:broken_path:1:10:11');
    expect(panel.getMessage()).toBeNull();
    expect(byClass(root, 'alert-center-item')[0].classList.contains('selected')).toBe(true);
    expect(one(root, 'alert-center').dataset.selected).toBe('fleet:broken_path:1:10:11');

    // Selecting the same alert again still calls the callback.
    actionsNamed(root, 'select-alert')[0].click();
    expect(rec.calls).toEqual([
      'select:fleet:broken_path:1:10:11:vehicle',
      'select:fleet:broken_path:1:10:11:vehicle',
    ]);

    // Select the full stop: callback fires with the stop target.
    actionsNamed(root, 'select-alert')[2].click();
    expect(rec.calls[2]).toBe('select:fleet:full_stop:2:20:12:stop');
    expect(panel.getSelectedId()).toBe('fleet:full_stop:2:20:12');
    expect(byClass(root, 'alert-center-item')[2].classList.contains('selected')).toBe(true);

    // Select the idle alert: callback fires with the vehicle target.
    actionsNamed(root, 'select-alert')[1].click();
    expect(rec.calls[3]).toBe('select:fleet:idle:3:-:-:vehicle');

    // Cash and unlock alerts select their own target types.
    const cashRoot = makeRoot();
    const cashPanel = createAlertCenterPanel(rec.actions);
    cashPanel.mount(cashRoot);
    cashPanel.update({
      fleet: { vehicles: [], routes: [] },
      cash: { money: -10, dailyNet: -1 },
      unlocks: [{ typeId: 'truck_big', name: 'Big Truck', transport: 'truck' }],
    });
    const cashItem = byClass(cashRoot, 'alert-center-item')[0];
    expect(cashItem.dataset.target).toBe('cash');
    expect(cashItem.dataset.alertId).toBe('cash:negative');
    const unlockItem = byClass(cashRoot, 'alert-center-item')[1];
    expect(unlockItem.dataset.target).toBe('unlock');
    expect(unlockItem.dataset.typeId).toBe('truck_big');
    actionsNamed(cashRoot, 'select-alert')[0].click();
    expect(rec.calls[4]).toBe('select:cash:negative:cash');
    actionsNamed(cashRoot, 'select-alert')[1].click();
    expect(rec.calls[5]).toBe('select:unlock:truck_big:unlock');

    // Bad selections show errors and keep the old selection.
    expect(panel.selectAlert('nope')).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown alert: nope.']);
    expect(panel.getSelectedId()).toBe('fleet:idle:3:-:-');
    expect(panel.selectAlert('')).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown alert: .']);
    expect(panel.selectAlert(42 as unknown as string)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown alert: 42.']);

    // Clear selection resets the id.
    panel.clearSelection();
    expect(panel.getSelectedId()).toBeNull();
    expect(one(root, 'alert-center').dataset.selected).toBe('');
  });

  test('filters alerts by category and reports empty states', () => {
    const rec = recorder();
    const root = makeRoot();
    const panel = new AlertCenterPanel(rec.actions);
    panel.mount(root);
    panel.update({ fleet: FLEET_SOURCE });

    // Click the stuck tab.
    const stuckTab = actionsNamed(root, 'filter').find((button) => button.dataset.filter === 'stuck')!;
    stuckTab.click();
    expect(panel.getFilter()).toBe('stuck');
    expect(panel.getMessage()).toBeNull();
    expect(one(root, 'alert-center').dataset.filter).toBe('stuck');
    expect(byClass(root, 'alert-center-item').length).toBe(2);
    expect(byClass(root, 'alert-center-item').every((node) => node.dataset.category === 'stuck')).toBe(true);

    // Click the cash tab on a fleet with no cash alerts.
    const cashTab = actionsNamed(root, 'filter').find((button) => button.dataset.filter === 'cash')!;
    cashTab.click();
    expect(panel.getFilter()).toBe('cash');
    expect(byClass(root, 'alert-center-item').length).toBe(0);
    expect(one(root, 'alert-center-empty').textContent).toBe('No cash warnings.');

    // Direct filter changes.
    expect(panel.setFilter('unlock')).toBe(true);
    expect(panel.getFilter()).toBe('unlock');
    expect(panel.setFilter('all')).toBe(true);
    expect(panel.getFilter()).toBe('all');

    // Invalid filter fails without changing the filter.
    expect(panel.setFilter('bogus')).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown alert filter: bogus.']);
    expect(panel.getFilter()).toBe('all');

    // Empty fleet shows the all-alerts empty text.
    panel.update({ fleet: { vehicles: [], routes: [] } });
    expect(byClass(root, 'alert-center-item').length).toBe(0);
    expect(one(root, 'alert-center-empty').textContent).toBe('No alerts.');

    // Missing callback still works for selection.
    const bare = new AlertCenterPanel();
    const bareRoot = makeRoot();
    bare.mount(bareRoot);
    bare.update({ fleet: FLEET_SOURCE });
    expect(bare.selectAlert('fleet:idle:3:-:-')).toBe(true);
    expect(bare.getSelectedId()).toBe('fleet:idle:3:-:-');
    expect(bare.getMessage()).toBeNull();
  });

  test('dismisses alerts and handles callback results', () => {
    const rec = recorder();
    const root = makeRoot();
    const panel = new AlertCenterPanel(rec.actions);
    panel.mount(root);
    panel.update({ fleet: FLEET_SOURCE, selectedId: 'fleet:idle:3:-:-' });

    // Dismiss the selected alert through its button.
    const dismissButtons = actionsNamed(root, 'dismiss');
    const idleDismiss = dismissButtons.find((button) => button.dataset.alertId === 'fleet:idle:3:-:-')!;
    idleDismiss.click();
    expect(rec.calls).toEqual(['dismiss:fleet:idle:3:-:-']);
    expect(panel.getSelectedId()).toBeNull();
    expect(panel.getDismissedIds()).toEqual(['fleet:idle:3:-:-']);
    expect(panel.getView()!.total).toBe(3);
    expect(byClass(root, 'alert-center-item').length).toBe(3);
    expect(byClass(root, 'alert-center-item').some((node) => node.dataset.alertId === 'fleet:idle:3:-:-')).toBe(false);

    // Dismissing an unknown alert fails.
    expect(panel.dismissAlert('nope')).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown alert: nope.']);
    expect(panel.dismissAlert('')).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown alert: .']);

    // Dismissing an alert that is not selected keeps the selection.
    panel.update({ fleet: FLEET_SOURCE, selectedId: 'fleet:broken_path:1:10:11' });
    const fullDismiss = actionsNamed(root, 'dismiss').find(
      (button) => button.dataset.alertId === 'fleet:full_stop:2:20:12',
    )!;
    fullDismiss.click();
    expect(rec.calls[1]).toBe('dismiss:fleet:full_stop:2:20:12');
    expect(panel.getSelectedId()).toBe('fleet:broken_path:1:10:11');

    // Clear dismissed restores the alerts on the next update only if the id is not passed again.
    panel.clearDismissed();
    expect(panel.getDismissedIds()).toEqual([]);
    panel.update({ fleet: FLEET_SOURCE });
    expect(panel.getView()!.total).toBe(4);

    // Refused, blank-error and throwing dismiss callbacks show messages.
    const refused = recorder({ failWith: 'Cannot dismiss.' });
    const refusedRoot = makeRoot();
    const refusedPanel = new AlertCenterPanel(refused.actions);
    refusedPanel.mount(refusedRoot);
    refusedPanel.update({ fleet: FLEET_SOURCE });
    expect(refusedPanel.dismissAlert('fleet:idle:3:-:-')).toBe(false);
    expect(refusedPanel.getMessage()!.errors).toEqual(['Cannot dismiss.']);
    const blank = recorder({ failWith: ' ' });
    const blankRoot = makeRoot();
    const blankPanel = new AlertCenterPanel(blank.actions);
    blankPanel.mount(blankRoot);
    blankPanel.update({ fleet: FLEET_SOURCE });
    expect(blankPanel.dismissAlert('fleet:idle:3:-:-')).toBe(false);
    expect(blankPanel.getMessage()!.errors).toEqual([' ']);
    const thrown = recorder({ throwWith: 'Alerts are locked.' });
    const thrownRoot = makeRoot();
    const thrownPanel = new AlertCenterPanel(thrown.actions);
    thrownPanel.mount(thrownRoot);
    thrownPanel.update({ fleet: FLEET_SOURCE });
    expect(thrownPanel.dismissAlert('fleet:idle:3:-:-')).toBe(false);
    expect(thrownPanel.getMessage()!.errors).toEqual(['Alerts are locked.']);

    // Missing dismiss callback still hides the alert locally.
    const bare = new AlertCenterPanel();
    const bareRoot = makeRoot();
    bare.mount(bareRoot);
    bare.update({ fleet: FLEET_SOURCE });
    expect(bare.dismissAlert('fleet:idle:3:-:-')).toBe(true);
    expect(bare.getDismissedIds()).toEqual(['fleet:idle:3:-:-']);
    expect(bare.getView()!.total).toBe(3);

    // Refused and throwing select callbacks show messages.
    const refusedSelect = recorder({ failWith: 'Cannot select.' });
    const refusedSelectRoot = makeRoot();
    const refusedSelectPanel = new AlertCenterPanel(refusedSelect.actions);
    refusedSelectPanel.mount(refusedSelectRoot);
    refusedSelectPanel.update({ fleet: FLEET_SOURCE });
    expect(refusedSelectPanel.selectAlert('fleet:idle:3:-:-')).toBe(false);
    expect(refusedSelectPanel.getMessage()!.errors).toEqual(['Cannot select.']);
    const thrownSelect = recorder({ throwWith: 'Alerts are locked.' });
    const thrownSelectRoot = makeRoot();
    const thrownSelectPanel = new AlertCenterPanel(thrownSelect.actions);
    thrownSelectPanel.mount(thrownSelectRoot);
    thrownSelectPanel.update({ fleet: FLEET_SOURCE });
    expect(thrownSelectPanel.selectAlert('fleet:idle:3:-:-')).toBe(false);
    expect(thrownSelectPanel.getMessage()!.errors).toEqual(['Alerts are locked.']);
  });

  test('handles empty state, mount life cycle and bad input', () => {
    const rec = recorder();
    const root = makeRoot();
    const panel = new AlertCenterPanel(rec.actions);
    panel.mount(root);

    panel.update({ fleet: { vehicles: [], routes: [] } });
    expect(byClass(root, 'alert-center-item').length).toBe(0);
    expect(one(root, 'alert-center-empty').textContent).toBe('No alerts.');
    expect(one(root, 'alert-center-summary').textContent).toBe('0 alerts · 0 critical · 0 warning · 0 info');
    expect(one(root, 'alert-center').dataset.count).toBe('0');

    // Update with dismissed ids keeps them dismissed.
    panel.update({ fleet: FLEET_SOURCE, dismissed: ['fleet:idle:3:-:-'] });
    expect(panel.getDismissedIds()).toEqual(['fleet:idle:3:-:-']);
    expect(panel.getView()!.total).toBe(3);

    // Mounting again on the same root keeps one listener.
    const once = recorder();
    const mountPanel = new AlertCenterPanel(once.actions);
    const firstRoot = makeRoot();
    const secondRoot = makeRoot();
    mountPanel.mount(firstRoot);
    mountPanel.update({ fleet: FLEET_SOURCE });
    mountPanel.mount(firstRoot);
    actionsNamed(firstRoot, 'select-alert')[0].click();
    expect(once.calls).toEqual(['select:fleet:broken_path:1:10:11:vehicle']);
    mountPanel.mount(secondRoot);
    expect(firstRoot.children.length).toBe(0);
    actionsNamed(secondRoot, 'select-alert')[0].click();
    expect(once.calls).toEqual([
      'select:fleet:broken_path:1:10:11:vehicle',
      'select:fleet:broken_path:1:10:11:vehicle',
    ]);
    expect(byClass(firstRoot, 'alert-center').length).toBe(0);
    expect(byClass(secondRoot, 'alert-center').length).toBe(1);

    // Unmounted panel ignores clicks.
    mountPanel.unmount();
    expect(secondRoot.children.length).toBe(0);
    actionsNamed(secondRoot, 'select-alert')[0]?.click();
    expect(once.calls.length).toBe(2);

    // Bad inputs are rejected.
    expect(() => panel.update(null as unknown as AlertCenterInput)).toThrow(
      'Alert center needs a fleet with vehicles and routes.',
    );
    expect(() =>
      panel.update({ fleet: { vehicles: [], routes: 'bad' } } as unknown as AlertCenterInput),
    ).toThrow('Alert center needs a fleet with vehicles and routes.');
    expect(() => panel.mount(null as unknown as HTMLElement)).toThrow(
      'Alert center needs a root element.',
    );
    expect(() => createAlertCenterPanel().getView()).not.toThrow();
  });
});
