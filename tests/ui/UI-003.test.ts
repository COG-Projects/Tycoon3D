import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { CARGO_TYPES } from '../../src/data/cargoTypes';
import {
  DEFAULT_WAIT_TICKS,
  getOrderRuleOptions,
  orderRuleErrors,
} from '../../src/sim/fleet/orders';
import type { RoutePlan } from '../../src/sim/routes/plans';
import type { OrderLoadRule, RouteOrder } from '../../src/sim/routes/types';
import {
  OrderEditorPanel,
  buildOrderEditorView,
  createOrderEditorPanel,
  defaultOrderEditorCargoOptions,
  nextOrderId,
  type OrderAddRequest,
  type OrderEditorActions,
  type OrderEditorCargoOption,
  type OrderEditorStopOption,
  type OrderMoveRequest,
  type OrderRemoveRequest,
  type OrderUpdateRequest,
} from '../../src/ui/panels/orderEditor';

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
  min = '';
  step = '';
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

// --- Query helpers ---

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

function byRole(root: FakeElement, role: string): FakeElement[] {
  const out: FakeElement[] = [];
  walk(root, (node) => {
    if (node.dataset.role === role) out.push(node);
  });
  return out;
}

function actionsNamed(root: FakeElement, action: string): FakeElement[] {
  const out: FakeElement[] = [];
  walk(root, (node) => {
    if (node.tagName === 'BUTTON' && node.dataset.action === action) out.push(node);
  });
  return out;
}

function rowButton(root: FakeElement, rowIndex: number, action: string): FakeElement {
  const rows = byClass(root, 'order-editor-order');
  const row = rows[rowIndex];
  if (!row) throw new Error(`Missing order row ${rowIndex}`);
  const button = actionsNamed(row, action)[0];
  if (!button) throw new Error(`Missing button ${action} in row ${rowIndex}`);
  return button;
}

// --- Fixtures ---

const STOPS: OrderEditorStopOption[] = [
  { id: 10, name: 'Farm', tile: { x: 2, y: 3 } },
  { id: 20, name: 'Mill', tile: { x: 8, y: 3 } },
  { id: 30, name: 'Bakery', tile: { x: 12, y: 7 } },
];

const CARGO: OrderEditorCargoOption[] = [
  { id: 'grain', name: 'Grain' },
  { id: 'flour', name: 'Flour' },
];

const STOP_TILES: Record<number, { x: number; y: number }> = {
  10: { x: 2, y: 3 },
  20: { x: 8, y: 3 },
  30: { x: 12, y: 7 },
};

function makeOrder(
  id: number,
  stopId: number,
  load: OrderLoadRule = 'load',
  waitTicks = 0,
  cargoId: string | null = null,
): RouteOrder {
  return {
    id,
    stopId,
    tile: { ...(STOP_TILES[stopId] ?? { x: 0, y: 0 }) },
    load,
    status: 'active',
    ghostTicks: 0,
    waitTicks,
    cargoId,
  };
}

function makeRoute(orders: RouteOrder[], overrides: Partial<RoutePlan> = {}): RoutePlan {
  return {
    id: 5,
    name: 'Grain Run',
    transport: 'truck',
    groupId: null,
    orders,
    ...overrides,
  };
}

function makeRoot(): FakeElement {
  return new FakeDocument().createElement('div');
}

interface Recorder {
  adds: OrderAddRequest[];
  removes: OrderRemoveRequest[];
  moves: OrderMoveRequest[];
  updates: OrderUpdateRequest[];
  actions: OrderEditorActions;
}

function recorder(): Recorder {
  const adds: OrderAddRequest[] = [];
  const removes: OrderRemoveRequest[] = [];
  const moves: OrderMoveRequest[] = [];
  const updates: OrderUpdateRequest[] = [];
  return {
    adds,
    removes,
    moves,
    updates,
    actions: {
      onAddOrder: (request) => {
        adds.push(request);
      },
      onRemoveOrder: (request) => {
        removes.push(request);
      },
      onMoveOrder: (request) => {
        moves.push(request);
      },
      onUpdateOrder: (request) => {
        updates.push(request);
      },
    },
  };
}

// --- Tests ---

describe('UI-003 order editor view builder', () => {
  test('builds rule summaries, stop names, cargo names and rule choices without changing the input', () => {
    const orders = [makeOrder(1, 10, 'load', 0, 'grain'), makeOrder(2, 20, 'wait', 40)];
    const route = makeRoute(orders);
    const snapshot = JSON.stringify(route);

    const view = buildOrderEditorView({ route, stops: STOPS, cargoOptions: CARGO });
    expect(view.routeId).toBe(5);
    expect(view.routeName).toBe('Grain Run');
    expect(view.transport).toBe('truck');
    expect(view.count).toBe(2);
    expect(view.valid).toBe(true);
    expect(view.errors).toEqual([]);
    expect(view.canAdd).toBe(true);
    expect(JSON.stringify(route)).toBe(snapshot);

    const first = view.orders[0];
    expect(first.index).toBe(0);
    expect(first.orderId).toBe(1);
    expect(first.stopName).toBe('Farm');
    expect(first.load).toBe('load');
    expect(first.loadLabel).toBe('Load if available');
    expect(first.summary).toBe('Load if available (grain)');
    expect(first.cargoId).toBe('grain');
    expect(first.cargoName).toBe('Grain');
    expect(first.allowsCargoFilter).toBe(true);
    expect(first.usesWaitTicks).toBe(false);
    expect(first.description).toBe(
      'Unload accepted cargo, load what is waiting, then leave after the normal stop wait.',
    );
    expect(first.isFirst).toBe(true);
    expect(first.isLast).toBe(false);
    expect(first.valid).toBe(true);
    expect(first.errors).toEqual([]);

    const second = view.orders[1];
    expect(second.stopName).toBe('Mill');
    expect(second.summary).toBe('Wait 40 ticks');
    expect(second.waitTicks).toBe(40);
    expect(second.usesWaitTicks).toBe(true);
    expect(second.allowsCargoFilter).toBe(false);
    expect(second.isFirst).toBe(false);
    expect(second.isLast).toBe(true);
    expect(second.cargoName).toBeNull();

    // Base rules only: five options, transfer is opt-in.
    expect(view.ruleOptions.map((option) => option.rule)).toEqual(
      getOrderRuleOptions(false).map((option) => option.rule),
    );
    expect(view.ruleOptions.some((option) => option.rule === 'transfer')).toBe(false);
    expect(view.ruleOptions[0].label).toBe('Load if available');
    expect(view.ruleOptions[0].allowsCargoFilter).toBe(true);
    expect(view.ruleOptions.find((option) => option.rule === 'wait')?.usesWaitTicks).toBe(true);

    const withTransfer = buildOrderEditorView({
      route,
      stops: STOPS,
      cargoOptions: CARGO,
      includeTransfer: true,
    });
    expect(withTransfer.ruleOptions.map((option) => option.rule)).toEqual([
      'load',
      'full',
      'noLoad',
      'skip',
      'wait',
      'transfer',
    ]);

    // Returned lists are copies, not references to the input.
    expect(view.stops[0]).not.toBe(STOPS[0]);
    expect(view.stops[0].tile).not.toBe(STOPS[0].tile);
    expect(view.cargoOptions[0]).not.toBe(CARGO[0]);
    view.stops[0].tile.x = 99;
    view.cargoOptions[0].name = 'Changed';
    expect(STOPS[0].tile.x).toBe(2);
    expect(CARGO[0].name).toBe('Grain');
  });

  test('shows a saved transfer order, unknown rules, unknown stops and plan errors', () => {
    // A transfer order stays visible even when transfer is not offered as a new choice.
    const transferRoute = makeRoute([makeOrder(1, 10, 'transfer', 0, 'flour')]);
    const transferView = buildOrderEditorView({
      route: transferRoute,
      stops: STOPS,
      cargoOptions: CARGO,
    });
    expect(transferView.ruleOptions.some((option) => option.rule === 'transfer')).toBe(true);
    expect(transferView.orders[0].summary).toBe('Transfer (flour)');
    expect(transferView.orders[0].cargoName).toBe('Flour');
    expect(transferView.valid).toBe(true);

    // Unknown cargo filter id falls back to the raw id as cargo name.
    const unknownCargo = buildOrderEditorView({
      route: makeRoute([makeOrder(1, 99, 'load', 0, 'spice')]),
      stops: STOPS,
      cargoOptions: CARGO,
    });
    expect(unknownCargo.orders[0].stopName).toBe('Stop #99');
    expect(unknownCargo.orders[0].cargoName).toBe('spice');
    expect(unknownCargo.orders[0].valid).toBe(true);

    // An unknown saved rule is a per-order validation error and still gets a readable row.
    const badOrder = {
      ...makeOrder(1, 10),
      load: 'bogus' as unknown as OrderLoadRule,
    };
    const badView = buildOrderEditorView({ route: makeRoute([badOrder]), stops: STOPS });
    expect(badView.valid).toBe(false);
    expect(badView.orders[0].valid).toBe(false);
    expect(badView.orders[0].errors).toEqual(['Unknown order rule: bogus.']);
    expect(badView.orders[0].errors).toEqual(orderRuleErrors(badOrder));
    expect(badView.orders[0].summary).toBe('Invalid rule: bogus');

    // An invalid plan shows plan errors.
    const badPlan = buildOrderEditorView({
      route: makeRoute([makeOrder(1, 10)], { id: 0, name: '' }),
      stops: STOPS,
    });
    expect(badPlan.valid).toBe(false);
    expect(badPlan.errors).toContain('Route id must be a positive integer.');
    expect(badPlan.errors).toContain('Route name must be a non-empty string.');

    expect(() => buildOrderEditorView({ route: null as unknown as RoutePlan })).toThrow(
      'Order editor needs a route plan.',
    );
  });

  test('default cargo options come from the cargo catalog and nextOrderId skips used ids', () => {
    const defaults = defaultOrderEditorCargoOptions();
    expect(defaults.length).toBe(CARGO_TYPES.length);
    expect(defaults[0]).toEqual({ id: CARGO_TYPES[0].id, name: CARGO_TYPES[0].name });

    const view = buildOrderEditorView({ route: makeRoute([]), stops: [] });
    expect(view.cargoOptions.length).toBe(CARGO_TYPES.length);
    expect(view.canAdd).toBe(false);
    expect(view.count).toBe(0);

    expect(nextOrderId(makeRoute([]))).toBe(1);
    expect(nextOrderId(makeRoute([makeOrder(4, 10), makeOrder(2, 20)]))).toBe(5);
    expect(nextOrderId(makeRoute([makeOrder(7, 10), makeOrder(11, 20)]))).toBe(12);
    expect(nextOrderId(null)).toBe(1);
  });
});

describe('UI-003 order editor panel', () => {
  test('adds stops, reorders them and removes them through action callbacks', () => {
    const rec = recorder();
    const root = makeRoot();
    const panel = new OrderEditorPanel(rec.actions);
    const route = makeRoute([makeOrder(1, 10, 'load'), makeOrder(2, 20, 'wait', 40)]);
    const snapshot = JSON.stringify(route);
    panel.mount(root);
    panel.update({ route, stops: STOPS, cargoOptions: CARGO });

    expect(JSON.stringify(route)).toBe(snapshot);
    expect(byClass(root, 'order-editor-title')[0].textContent).toBe('Orders — Grain Run');
    expect(byClass(root, 'order-editor-count')[0].textContent).toBe('2 stops');
    expect(byClass(root, 'order-editor-order').length).toBe(2);
    expect(root.children.length).toBe(1);

    // Add the first picker stop (Farm) at the end. It gets the next free order id.
    actionsNamed(root, 'add')[0].click();
    expect(rec.adds.length).toBe(1);
    const firstAdd = rec.adds[0];
    expect(firstAdd.routeId).toBe(5);
    expect(firstAdd.index).toBe(2);
    expect(firstAdd.order.id).toBe(3);
    expect(firstAdd.order.stopId).toBe(10);
    expect(firstAdd.order.tile).toEqual({ x: 2, y: 3 });
    expect(firstAdd.order.load).toBe('load');
    expect(firstAdd.order.waitTicks).toBe(0);
    expect(firstAdd.order.cargoId).toBeNull();
    expect(firstAdd.order.status).toBe('active');
    expect(firstAdd.plan.orders.length).toBe(3);
    expect(panel.getPlan()!.orders.map((order) => order.id)).toEqual([1, 2, 3]);
    expect(byClass(root, 'order-editor-order').length).toBe(3);
    expect(panel.getMessage()).toBeNull();

    // Pick Bakery in the stop picker, then add it.
    const stopPicker = byRole(root, 'stop')[0];
    expect(stopPicker.tagName).toBe('SELECT');
    expect(stopPicker.children.map((option) => option.textContent)).toEqual([
      'Farm',
      'Mill',
      'Bakery',
    ]);
    stopPicker.change('30');
    expect(panel.getSelectedStopId()).toBe(30);
    actionsNamed(root, 'add')[0].click();
    expect(rec.adds.length).toBe(2);
    expect(rec.adds[1].index).toBe(3);
    expect(rec.adds[1].order.id).toBe(4);
    expect(rec.adds[1].order.stopId).toBe(30);
    expect(rec.adds[1].order.tile).toEqual({ x: 12, y: 7 });
    expect(panel.getPlan()!.orders.map((order) => order.id)).toEqual([1, 2, 3, 4]);

    // Edge buttons are disabled: first row cannot move up, last row cannot move down.
    expect(rowButton(root, 0, 'move-up').disabled).toBe(true);
    expect(rowButton(root, 0, 'move-down').disabled).toBe(false);
    expect(rowButton(root, 3, 'move-up').disabled).toBe(false);
    expect(rowButton(root, 3, 'move-down').disabled).toBe(true);
    rowButton(root, 0, 'move-up').click();
    rowButton(root, 3, 'move-down').click();
    expect(rec.moves.length).toBe(0);
    expect(panel.getMessage()).toBeNull();

    // Move the first stop down one place.
    rowButton(root, 0, 'move-down').click();
    expect(rec.moves.length).toBe(1);
    expect(rec.moves[0].routeId).toBe(5);
    expect(rec.moves[0].fromIndex).toBe(0);
    expect(rec.moves[0].toIndex).toBe(1);
    expect(rec.moves[0].orderId).toBe(1);
    expect(rec.moves[0].plan.orders.map((order) => order.id)).toEqual([2, 1, 3, 4]);
    expect(panel.getPlan()!.orders.map((order) => order.id)).toEqual([2, 1, 3, 4]);
    expect(byClass(root, 'order-editor-order')[1].children[0].children[1].textContent).toBe('Farm');

    // Move that stop back up.
    rowButton(root, 1, 'move-up').click();
    expect(rec.moves.length).toBe(2);
    expect(rec.moves[1].fromIndex).toBe(1);
    expect(rec.moves[1].toIndex).toBe(0);
    expect(rec.moves[1].orderId).toBe(1);
    expect(panel.getPlan()!.orders.map((order) => order.id)).toEqual([1, 2, 3, 4]);

    // Remove the second stop (Mill).
    rowButton(root, 1, 'remove').click();
    expect(rec.removes.length).toBe(1);
    expect(rec.removes[0].routeId).toBe(5);
    expect(rec.removes[0].index).toBe(1);
    expect(rec.removes[0].order.id).toBe(2);
    expect(rec.removes[0].order.stopId).toBe(20);
    expect(rec.removes[0].plan.orders.map((order) => order.id)).toEqual([1, 3, 4]);
    expect(panel.getPlan()!.orders.map((order) => order.id)).toEqual([1, 3, 4]);
    expect(byClass(root, 'order-editor-order').length).toBe(3);
    expect(byClass(root, 'order-editor-count')[0].textContent).toBe('3 stops');

    // Remove the rest: empty state text shows up.
    panel.removeOrder(0);
    panel.removeOrder(0);
    panel.removeOrder(0);
    expect(rec.removes.length).toBe(4);
    expect(panel.getView()!.count).toBe(0);
    expect(one(root, 'order-editor-empty').textContent).toBe(
      'No stops yet. Add a stop to start this route.',
    );
    expect(one(root, 'order-editor-count').textContent).toBe('0 stops');
  });

  test('edits load rules, wait ticks and cargo filters through controls and callbacks', () => {
    const rec = recorder();
    const root = makeRoot();
    const panel = createOrderEditorPanel(rec.actions);
    panel.mount(root);
    panel.update({
      route: makeRoute([makeOrder(1, 10, 'load', 0, 'grain')]),
      stops: STOPS,
      cargoOptions: CARGO,
      includeTransfer: true,
    });

    // Rule picker lists the base rules plus transfer.
    let ruleSelect = byRole(root, 'rule')[0];
    expect(ruleSelect.tagName).toBe('SELECT');
    expect(ruleSelect.children.map((option) => option.textContent)).toEqual([
      'Load if available',
      'Full load',
      'No load',
      'Skip',
      'Wait',
      'Transfer',
    ]);
    expect(ruleSelect.value).toBe('load');
    expect(byRole(root, 'waitTicks').length).toBe(0);
    expect(byRole(root, 'cargoFilter').length).toBe(1);
    expect(byRole(root, 'cargoFilter')[0].value).toBe('grain');
    expect(byRole(root, 'cargoFilter')[0].children[0].textContent).toBe('Any compatible cargo');

    // Switch load -> wait: default wait ticks and dropped cargo filter.
    ruleSelect.change('wait');
    expect(rec.updates.length).toBe(1);
    let update = rec.updates[0];
    expect(update.routeId).toBe(5);
    expect(update.index).toBe(0);
    expect(update.orderId).toBe(1);
    expect(update.patch).toEqual({ load: 'wait' });
    expect(update.rule).toEqual({ load: 'wait', waitTicks: DEFAULT_WAIT_TICKS, cargoId: null });
    expect(update.order.load).toBe('wait');
    expect(update.order.waitTicks).toBe(DEFAULT_WAIT_TICKS);
    expect(update.order.cargoId).toBeNull();
    expect(update.plan.orders[0].load).toBe('wait');
    expect(panel.getMessage()).toBeNull();

    // Wait ticks field appears with the default, cargo filter field is gone.
    ruleSelect = byRole(root, 'rule')[0];
    expect(ruleSelect.value).toBe('wait');
    expect(byRole(root, 'cargoFilter').length).toBe(0);
    let waitInput = byRole(root, 'waitTicks')[0];
    expect(waitInput.tagName).toBe('INPUT');
    expect(waitInput.value).toBe(String(DEFAULT_WAIT_TICKS));
    expect(byClass(root, 'order-editor-order-summary')[0].textContent).toBe(
      `Wait ${DEFAULT_WAIT_TICKS} ticks`,
    );

    // Change wait ticks.
    waitInput.change('15');
    expect(rec.updates.length).toBe(2);
    update = rec.updates[1];
    expect(update.patch).toEqual({ waitTicks: 15 });
    expect(update.rule).toEqual({ load: 'wait', waitTicks: 15, cargoId: null });
    expect(update.order.waitTicks).toBe(15);
    expect(byClass(root, 'order-editor-order-summary')[0].textContent).toBe('Wait 15 ticks');
    expect(byRole(root, 'waitTicks')[0].value).toBe('15');

    // Switch wait -> transfer: wait ticks go back to 0, cargo filter is allowed again.
    byRole(root, 'rule')[0].change('transfer');
    expect(rec.updates.length).toBe(3);
    update = rec.updates[2];
    expect(update.patch).toEqual({ load: 'transfer' });
    expect(update.rule).toEqual({ load: 'transfer', waitTicks: 0, cargoId: null });
    expect(byRole(root, 'waitTicks').length).toBe(0);
    expect(byRole(root, 'cargoFilter').length).toBe(1);
    expect(byRole(root, 'cargoFilter')[0].value).toBe('');

    // Choose a cargo filter for the transfer order.
    byRole(root, 'cargoFilter')[0].change('flour');
    expect(rec.updates.length).toBe(4);
    update = rec.updates[3];
    expect(update.patch).toEqual({ cargoId: 'flour' });
    expect(update.rule).toEqual({ load: 'transfer', waitTicks: 0, cargoId: 'flour' });
    expect(update.order.cargoId).toBe('flour');
    expect(byClass(root, 'order-editor-order-summary')[0].textContent).toBe('Transfer (flour)');

    // Back to "any cargo" clears the filter.
    byRole(root, 'cargoFilter')[0].change('');
    expect(rec.updates.length).toBe(5);
    update = rec.updates[4];
    expect(update.patch).toEqual({ cargoId: null });
    expect(update.rule.cargoId).toBeNull();
    expect(byClass(root, 'order-editor-order-summary')[0].textContent).toBe('Transfer');

    // Switch transfer -> full: cargo filter goes away and is cleared.
    byRole(root, 'rule')[0].change('full');
    expect(rec.updates.length).toBe(6);
    update = rec.updates[5];
    expect(update.patch).toEqual({ load: 'full' });
    expect(update.rule).toEqual({ load: 'full', waitTicks: 0, cargoId: null });
    expect(byRole(root, 'cargoFilter').length).toBe(0);
    expect(byRole(root, 'waitTicks').length).toBe(0);
    expect(byClass(root, 'order-editor-order-desc')[0].textContent).toBe(
      'Load compatible cargo and wait until the vehicle is full or no more compatible cargo can arrive.',
    );
    expect(byClass(root, 'order-editor-order')[0].dataset.rule).toBe('full');

    // A load order takes a trimmed cargo id from the picker.
    panel.setRule(0, 'load');
    expect(rec.updates.length).toBe(7);
    expect(rec.updates[6].rule).toEqual({ load: 'load', waitTicks: 0, cargoId: null });
    byRole(root, 'cargoFilter')[0].change('  grain  ');
    expect(rec.updates.length).toBe(8);
    expect(rec.updates[7].patch).toEqual({ cargoId: 'grain' });
    expect(rec.updates[7].rule.cargoId).toBe('grain');
    expect(rec.updates[7].order.cargoId).toBe('grain');
  });

  test('shows validation errors and keeps the old plan when checks or actions fail', () => {
    const rec = recorder();
    const failing: OrderEditorActions = {
      onAddOrder: (request) => {
        rec.adds.push(request);
        return { ok: false };
      },
      onRemoveOrder: (request) => {
        rec.removes.push(request);
        throw new Error('Fleet is busy.');
      },
      onMoveOrder: (request) => {
        rec.moves.push(request);
        return { ok: false, error: 'Route is in use.' };
      },
      onUpdateOrder: (request) => {
        rec.updates.push(request);
        return { ok: false, error: '  ' };
      },
    };
    const root = makeRoot();
    const panel = new OrderEditorPanel(failing);
    panel.mount(root);
    panel.update({
      route: makeRoute([makeOrder(1, 10, 'wait', 40), makeOrder(2, 20, 'full')]),
      stops: STOPS,
      cargoOptions: CARGO,
    });

    // Invalid wait ticks from the number field: 0 is too small for a wait order.
    const waitInput = byRole(root, 'waitTicks')[0];
    waitInput.change('0');
    expect(rec.updates.length).toBe(0);
    expect(panel.getMessage()!.errors).toEqual(['Wait orders need waitTicks of at least 1.']);
    expect(one(root, 'order-editor-message').textContent).toBe(
      'Wait orders need waitTicks of at least 1.',
    );
    expect(one(root, 'order-editor-message').dataset.kind).toBe('error');
    expect(panel.getPlan()!.orders[0].waitTicks).toBe(40);
    expect(byRole(root, 'waitTicks')[0].value).toBe('40');

    // Non-numeric wait ticks fail the integer check.
    byRole(root, 'waitTicks')[0].change('abc');
    expect(rec.updates.length).toBe(0);
    expect(panel.getMessage()!.errors).toEqual(['Order waitTicks must be a non-negative integer.']);

    // A full order refuses wait ticks.
    panel.setWaitTicks(1, 10);
    expect(rec.updates.length).toBe(0);
    expect(panel.getMessage()!.errors).toEqual([
      'Order waitTicks must be 0 unless the rule is wait.',
    ]);

    // Cargo filters are refused on rules that do not allow them.
    panel.setCargoFilter(1, 'grain');
    expect(rec.updates.length).toBe(0);
    expect(panel.getMessage()!.errors).toEqual([
      'Order cargoId is only allowed on load or transfer rules.',
    ]);
    expect(byClass(root, 'order-editor-order')[1].classList.contains('invalid')).toBe(false);

    // Unknown rule choice fails validation from FLT-004.
    panel.setRule(0, 'bogus');
    expect(rec.updates.length).toBe(0);
    expect(panel.getMessage()!.errors).toEqual(['Unknown order rule: bogus.']);
    expect(panel.getView()!.orders[0].load).toBe('wait');

    // Out of range indexes fail with plan errors.
    panel.setRule(9, 'load');
    expect(panel.getMessage()!.errors).toEqual(['Order index 9 is out of range.']);
    panel.removeOrder(5);
    expect(panel.getMessage()!.errors).toEqual(['Order index 5 is out of range.']);
    panel.moveOrderUp(0);
    expect(panel.getMessage()!.errors).toEqual(['Order toIndex -1 is out of range.']);
    panel.moveOrderDown(1);
    expect(panel.getMessage()!.errors).toEqual(['Order toIndex 2 is out of range.']);

    // Unknown stop id fails before any action call.
    const addsBefore = rec.adds.length;
    expect(panel.addStop(999)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown stop: 999.']);
    expect(rec.adds.length).toBe(addsBefore);

    // Action refusal shows the action error text.
    expect(panel.moveOrderDown(0)).toBe(false);
    expect(rec.moves.length).toBe(1);
    expect(panel.getMessage()!.errors).toEqual(['Route is in use.']);
    expect(panel.getPlan()!.orders.map((order) => order.id)).toEqual([1, 2]);

    // Action refusal without text uses the fallback message.
    expect(panel.addStop()).toBe(false);
    expect(rec.adds.length).toBe(1);
    expect(panel.getMessage()!.errors).toEqual(['Add order failed.']);
    expect(panel.getPlan()!.orders.length).toBe(2);

    // Action that throws shows the thrown message.
    expect(panel.removeOrder(0)).toBe(false);
    expect(rec.removes.length).toBe(1);
    expect(panel.getMessage()!.errors).toEqual(['Fleet is busy.']);
    expect(panel.getPlan()!.orders.map((order) => order.id)).toEqual([1, 2]);

    // Action refusal with blank text uses the fallback message.
    panel.setRule(0, 'load');
    expect(rec.updates.length).toBe(1);
    expect(rec.updates[0].rule.load).toBe('load');
    expect(panel.getMessage()!.errors).toEqual(['Update order failed.']);
    expect(panel.getPlan()!.orders[0].load).toBe('wait');

    // A later successful edit clears the error message.
    const good = recorder();
    const goodRoot = makeRoot();
    const goodPanel = new OrderEditorPanel(good.actions);
    goodPanel.mount(goodRoot);
    goodPanel.update({ route: makeRoute([makeOrder(1, 10, 'load')]), stops: STOPS });
    goodPanel.setRule(0, 'skip');
    expect(good.updates.length).toBe(1);
    expect(goodPanel.getMessage()).toBeNull();
    expect(byClass(goodRoot, 'order-editor-message').length).toBe(0);
  });

  test('shows plan and saved-order validation errors in the DOM', () => {
    const rec = recorder();
    const root = makeRoot();
    const panel = new OrderEditorPanel(rec.actions);
    panel.mount(root);

    // Invalid saved load rule on an order.
    const badOrder = { ...makeOrder(1, 10), load: 'bogus' as unknown as OrderLoadRule };
    panel.update({ route: makeRoute([badOrder]), stops: STOPS });
    expect(panel.getView()!.valid).toBe(false);
    expect(byClass(root, 'order-editor-order')[0].classList.contains('invalid')).toBe(true);
    const orderErrors = one(root, 'order-editor-order-errors');
    expect(orderErrors.children.map((node) => node.textContent)).toEqual([
      'Unknown order rule: bogus.',
    ]);
    expect(panel.setRule(0, 'load')).toBe(false);
    expect(rec.updates.length).toBe(0);
    expect(panel.getMessage()!.errors).toContain('Unknown order rule: bogus.');

    // Invalid route plan: plan errors render and edits are refused.
    panel.update({ route: makeRoute([makeOrder(1, 10)], { id: 0, name: '' }), stops: STOPS });
    const planErrors = one(root, 'order-editor-plan-errors');
    expect(planErrors.children.map((node) => node.textContent)).toEqual([
      'Route id must be a positive integer.',
      'Route name must be a non-empty string.',
    ]);
    expect(root.children[0].dataset.valid).toBe('false');
    const updatesBefore = rec.updates.length;
    panel.setRule(0, 'full');
    expect(rec.updates.length).toBe(updatesBefore);
    expect(panel.getMessage()!.errors).toContain('Route id must be a positive integer.');
  });

  test('handles missing actions, empty stop lists, mount life cycle and input copies', () => {
    const root = makeRoot();
    const panel = new OrderEditorPanel();
    panel.mount(root);
    panel.update({ route: makeRoute([makeOrder(1, 10, 'load')]), stops: [] });

    // No stops to add: add button disabled, adding is refused.
    expect(actionsNamed(root, 'add')[0].disabled).toBe(true);
    expect(byClass(root, 'order-editor-add-hint')[0].textContent).toBe('No stops available to add.');
    expect(panel.addStop()).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['No stops available to add.']);
    expect(panel.getMessage()!.text).toBe('No stops available to add.');

    // With a stop, a missing action callback refuses the edit.
    panel.update({ route: makeRoute([makeOrder(1, 10, 'load')]), stops: STOPS });
    expect(panel.addStop()).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['No add action is connected.']);
    expect(panel.getPlan()!.orders.length).toBe(1);
    expect(panel.removeOrder(0)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['No remove action is connected.']);
    expect(panel.moveOrder(0, 0)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['No move action is connected.']);
    expect(panel.setRule(0, 'noLoad')).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['No update action is connected.']);
    expect(panel.getPlan()!.orders[0].load).toBe('load');

    // A custom id allocator drives the id of a new order, and insert at index works.
    const rec = recorder();
    let nextId = 100;
    const insertRoot = makeRoot();
    const insertPanel = new OrderEditorPanel(rec.actions);
    insertPanel.mount(insertRoot);
    insertPanel.update({
      route: makeRoute([makeOrder(1, 10, 'load')]),
      stops: STOPS,
      defaultRule: 'full',
      allocateOrderId: () => nextId++,
    });
    expect(insertPanel.addStop(20, 0)).toBe(true);
    expect(rec.adds[0].order.id).toBe(100);
    expect(rec.adds[0].index).toBe(0);
    expect(rec.adds[0].order.load).toBe('full');
    expect(rec.adds[0].order.stopId).toBe(20);
    expect(insertPanel.getPlan()!.orders.map((order) => order.id)).toEqual([100, 1]);

    // A throwing id allocator surfaces its error and keeps the old plan.
    const failingRoot = makeRoot();
    const failingPanel = new OrderEditorPanel(rec.actions);
    failingPanel.mount(failingRoot);
    failingPanel.update({
      route: makeRoute([makeOrder(1, 10, 'load')]),
      stops: STOPS,
      allocateOrderId: () => {
        throw new Error('Id pool is empty.');
      },
    });
    expect(failingPanel.addStop()).toBe(false);
    expect(failingPanel.getMessage()!.errors).toEqual(['Id pool is empty.']);
    expect(failingPanel.getPlan()!.orders.length).toBe(1);

    // A bad allocator result (0) fails the order validation.
    failingPanel.update({
      route: makeRoute([makeOrder(1, 10, 'load')]),
      stops: STOPS,
      allocateOrderId: () => 0,
    });
    expect(failingPanel.addStop()).toBe(false);
    expect(failingPanel.getMessage()!.errors).toEqual(['Order id must be a positive integer.']);

    // The panel works on copies: changing the input route or the returned plan changes nothing.
    const input = makeRoute([makeOrder(1, 10, 'load')]);
    panel.update({ route: input, stops: STOPS });
    input.orders.push(makeOrder(2, 20, 'load'));
    input.name = 'Mutated';
    expect(panel.getView()!.count).toBe(1);
    expect(panel.getView()!.routeName).toBe('Grain Run');
    const copy = panel.getPlan()!;
    copy.orders.push(makeOrder(3, 30, 'load'));
    copy.name = 'Other';
    expect(panel.getPlan()!.orders.length).toBe(1);
    expect(panel.getPlan()!.name).toBe('Grain Run');

    // Mounting again on the same root keeps one listener; a new root replaces the old one.
    const rec2 = recorder();
    const mountPanel = new OrderEditorPanel(rec2.actions);
    const firstRoot = makeRoot();
    const secondRoot = makeRoot();
    mountPanel.mount(firstRoot);
    mountPanel.update({ route: makeRoute([makeOrder(1, 10, 'load')]), stops: STOPS });
    mountPanel.mount(firstRoot);
    actionsNamed(firstRoot, 'add')[0].click();
    expect(rec2.adds.length).toBe(1);
    mountPanel.mount(secondRoot);
    expect(firstRoot.children.length).toBe(0);
    actionsNamed(secondRoot, 'add')[0].click();
    expect(rec2.adds.length).toBe(2);
    expect(byClass(firstRoot, 'order-editor').length).toBe(0);

    // Removing the click target after unmount does nothing.
    mountPanel.unmount();
    expect(secondRoot.children.length).toBe(0);
    actionsNamed(secondRoot, 'add')[0]?.click();
    expect(rec2.adds.length).toBe(2);

    // Bad inputs are rejected.
    expect(() => panel.update(null as unknown as Parameters<OrderEditorPanel['update']>[0])).toThrow(
      'Order editor needs a route plan.',
    );
    expect(() => panel.mount(null as unknown as HTMLElement)).toThrow(
      'Order editor needs a root element.',
    );
  });
});
