import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { RouteManagerSource } from '../../src/sim/routes/manager';
import type { Route, RouteGroup, RouteOrder } from '../../src/sim/routes/types';
import type { Stop, TransportKind, VehicleState } from '../../src/sim/fleet/types';
import {
  GROUP_COLOR_OPTIONS,
  RoutePanel,
  buildRoutePanelView,
  createRoutePanel,
  type RouteGroupEdit,
  type RoutePanelActions,
  type RoutePanelInput,
} from '../../src/ui/panels/routePanel';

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
  placeholder = '';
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

function actionsNamed(root: FakeElement, action: string, groupId?: number): FakeElement[] {
  const out: FakeElement[] = [];
  walk(root, (node) => {
    if (node.tagName !== 'BUTTON' || node.dataset.action !== action) return;
    if (groupId !== undefined && node.dataset.groupId !== String(groupId)) return;
    out.push(node);
  });
  return out;
}

function makeRoot(): FakeElement {
  return new FakeDocument().createElement('div');
}

// --- Fixtures ---

const STOPS: Stop[] = [
  { id: 10, kind: 'truck_stop', name: 'Farm', tile: { x: 1, y: 1 } },
  { id: 20, kind: 'truck_stop', name: 'Mill', tile: { x: 5, y: 1 } },
  { id: 30, kind: 'rail_station', name: 'Station', tile: { x: 5, y: 5 } },
].map((stop) => ({ ...stop, orientation: 'north', tiles: [stop.tile], bays: 1, industryId: null })) as unknown as Stop[];

function order(
  id: number,
  stopId: number,
  load: RouteOrder['load'] = 'load',
  waitTicks = 0,
  cargoId: string | null = null,
): RouteOrder {
  const stop = STOPS.find((entry) => entry.id === stopId)!;
  return {
    id,
    stopId,
    tile: { ...stop.tile },
    load,
    status: 'active',
    ghostTicks: 0,
    waitTicks,
    cargoId,
  };
}

function makeVehicle(
  id: number,
  name: string,
  transport: TransportKind,
  routeId: number | null,
  groupId: number | null,
  unitCount = 1,
): VehicleState {
  const units = Array.from({ length: unitCount }, (_, index) => ({
    id: id * 100 + index + 1,
    typeId: `${transport}_basic`,
    cargo: null,
    condition: 1,
    ageTicks: 0,
  }));
  return {
    id,
    name,
    transport,
    typeId: units[0].typeId,
    units,
    routeId,
    groupId,
    tile: { x: 0, y: 0 },
    lastDir: 'east',
    currentOrder: 0,
    path: [],
    pathIndex: 0,
    progress: 0,
    status: 'driving',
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

const ROUTES: Route[] = [
  { id: 1, name: 'Grain Run', transport: 'truck', groupId: 7, orders: [order(1, 10), order(2, 20, 'full')] },
  { id: 2, name: 'Rail Line', transport: 'train', groupId: null, orders: [order(3, 30, 'noLoad')] },
];

const VEHICLES: VehicleState[] = [
  makeVehicle(1, 'Truck 1', 'truck', 1, 7),
  makeVehicle(2, 'Truck 2', 'truck', 1, 7),
  makeVehicle(3, 'Train 1', 'train', 2, null, 2),
];

const GROUPS: RouteGroup[] = [
  {
    id: 7,
    name: 'Grain Chain',
    routeIds: [1],
    vehicleIds: [1, 2],
    sharedOrders: [order(5, 10, 'wait', 20), order(6, 20, 'load', 0, 'grain')],
    color: 0xd94f4f,
  },
];

// Routes 1 and 2, vehicles 1 to 3, group 7 with shared orders. Vehicle 1 earns 10.00 and costs 2.00.
function makeSource(overrides: Partial<RouteManagerSource> = {}): RouteManagerSource {
  return {
    day: 1,
    tickInDay: 0,
    vehicles: VEHICLES,
    routes: ROUTES,
    groups: GROUPS,
    stops: STOPS,
    cargoLots: [],
    ledger: [
      { amount: 1000, refId: 1 },
      { amount: -200, refId: 1 },
    ],
    ...overrides,
  };
}

// Same fleet, but group 8 has no shared orders and only route 2.
function makeUnsharedSource(): RouteManagerSource {
  const groups: RouteGroup[] = [
    {
      id: 8,
      name: 'Rail Only',
      routeIds: [2],
      vehicleIds: [3],
      sharedOrders: null,
      color: null,
    },
  ];
  // Reuse the base routes without a group pointer so group 8 is the only group.
  const routes: Route[] = [
    { ...ROUTES[0], groupId: null },
    { ...ROUTES[1], groupId: 8 },
  ];
  const vehicles: VehicleState[] = [
    makeVehicle(1, 'Truck 1', 'truck', 1, null),
    makeVehicle(2, 'Truck 2', 'truck', 1, null),
    makeVehicle(3, 'Train 1', 'train', 2, 8, 2),
  ];
  return makeSource({ groups, routes, vehicles });
}

interface Recorder {
  calls: string[];
  actions: RoutePanelActions;
}

function recorder(options: { createGroupId?: number; failWith?: string; throwWith?: string } = {}): Recorder {
  const calls: string[] = [];
  const guard = (label: string): { ok: false; error: string } | undefined => {
    calls.push(label);
    if (options.throwWith) throw new Error(options.throwWith);
    if (options.failWith !== undefined) return { ok: false, error: options.failWith };
    return undefined;
  };
  const actions: RoutePanelActions = {
    onSelectRoute: (routeId) => {
      calls.push(`select-route:${routeId}`);
    },
    onSelectGroup: (groupId) => {
      calls.push(`select-group:${groupId}`);
    },
    onCreateGroup: (input) => {
      const failure = guard(`create:${input.name}`);
      if (failure) return failure;
      return options.createGroupId === undefined
        ? undefined
        : { ok: true, groupId: options.createGroupId };
    },
    onEditGroup: (groupId, edit: RouteGroupEdit) => {
      calls.push(`edit:${groupId}:${JSON.stringify(edit)}`);
      if (options.throwWith) throw new Error(options.throwWith);
      if (options.failWith !== undefined) return { ok: false, error: options.failWith };
      return undefined;
    },
    onRemoveGroup: (groupId) => {
      return guard(`remove-group:${groupId}`);
    },
    onAddRouteToGroup: (groupId, routeId) => {
      return guard(`add-route:${groupId}:${routeId}`);
    },
    onRemoveRouteFromGroup: (groupId, routeId) => {
      return guard(`remove-route:${groupId}:${routeId}`);
    },
    onAddVehicleToGroup: (groupId, vehicleId) => {
      return guard(`add-vehicle:${groupId}:${vehicleId}`);
    },
    onRemoveVehicleFromGroup: (groupId, vehicleId) => {
      return guard(`remove-vehicle:${groupId}:${vehicleId}`);
    },
    onShareOrders: (groupId, routeId) => {
      return guard(`share:${groupId}:${routeId}`);
    },
    onStopSharing: (groupId) => {
      return guard(`stop-sharing:${groupId}`);
    },
  };
  return { calls, actions };
}

// --- Tests ---

describe('UI-005 route and group manager view', () => {
  test('shows routes with stops, trucks, shared orders and P&L from the route manager', () => {
    const source = makeSource();
    const snapshot = JSON.stringify(source);
    const view = buildRoutePanelView({ source });

    // The input is read only.
    expect(JSON.stringify(source)).toBe(snapshot);
    expect(view.routes.length).toBe(2);
    expect(view.totals).toEqual({ income: 1000, cost: 200, profit: 800 });
    expect(view.selectedRouteId).toBeNull();
    expect(view.selectedGroupId).toBeNull();

    // Route 1 takes its stops from the group shared orders.
    const grain = view.routes.find((route) => route.routeId === 1)!;
    expect(grain.name).toBe('Grain Run');
    expect(grain.transportLabel).toBe('Truck');
    expect(grain.groupId).toBe(7);
    expect(grain.groupName).toBe('Grain Chain');
    expect(grain.sharesOrders).toBe(true);
    expect(grain.orderCount).toBe(2);
    expect(grain.stops.map((stop) => stop.name)).toEqual(['Farm', 'Mill']);
    expect(grain.stops[0].loadLabel).toBe('Wait');
    expect(grain.stops[1].loadLabel).toBe('Load if available');
    expect(grain.stops[0].kindLabel).toBe('Truck stop');
    expect(grain.vehicleCount).toBe(2);
    expect(grain.vehicles.map((vehicle) => vehicle.name)).toEqual(['Truck 1', 'Truck 2']);
    expect(grain.income).toBe(1000);
    expect(grain.cost).toBe(200);
    expect(grain.profit).toBe(800);
    expect(grain.profitPerDay).toBe(800);

    // Route 2 is a train with its own orders and no earnings.
    const rail = view.routes.find((route) => route.routeId === 2)!;
    expect(rail.transportLabel).toBe('Train');
    expect(rail.sharesOrders).toBe(false);
    expect(rail.stops.length).toBe(1);
    expect(rail.stops[0].name).toBe('Station');
    expect(rail.stops[0].kindLabel).toBe('Rail station');
    expect(rail.stops[0].loadLabel).toBe('No load');
    expect(rail.vehicles[0].unitCount).toBe(2);
    expect(rail.profit).toBe(0);

    // Group 7: members, shared order list and chain P&L.
    expect(view.groups.length).toBe(1);
    const group = view.groups[0];
    expect(group.groupId).toBe(7);
    expect(group.name).toBe('Grain Chain');
    expect(group.color).toBe(0xd94f4f);
    expect(group.colorLabel).toBe('Red');
    expect(group.routes.map((route) => route.routeId)).toEqual([1]);
    expect(group.routes[0].sharesOrders).toBe(true);
    expect(group.routes[0].orderCount).toBe(2);
    expect(group.vehicles.map((vehicle) => vehicle.vehicleId)).toEqual([1, 2]);
    expect(group.transportKinds).toEqual(['truck']);
    expect(group.transportIcons).toBe('🚚');
    expect(group.sharesOrders).toBe(true);
    expect(group.sharedOrderCount).toBe(2);
    expect(group.sharedOrders.map((entry) => entry.summary)).toEqual([
      'Farm (Truck stop) · Wait',
      'Mill (Truck stop) · Load if available',
    ]);
    expect(group.sharedOrders[0].orderId).toBe(5);
    expect(group.sharedOrders[0].stopId).toBe(10);
    expect(group.sharedOrders[0].statusLabel).toBe('Active');
    expect(group.ownOrderCount).toBe(2);
    expect(group.income).toBe(1000);
    expect(group.cost).toBe(200);
    expect(group.profit).toBe(800);
    expect(group.profitPerDay).toBe(800);
    expect(group.profitText).toContain('Profit +');
    expect(group.addableRoutes.map((route) => route.routeId)).toEqual([2]);
    expect(group.addableVehicles.map((vehicle) => vehicle.vehicleId)).toEqual([3]);
    expect(group.shareSources.map((route) => route.routeId)).toEqual([1, 2]);

    // A group that does not share orders shows its own order count.
    const unshared = buildRoutePanelView({ source: makeUnsharedSource() });
    const railGroup = unshared.groups[0];
    expect(railGroup.groupId).toBe(8);
    expect(railGroup.name).toBe('Rail Only');
    expect(railGroup.colorLabel).toBe('No color');
    expect(railGroup.sharesOrders).toBe(false);
    expect(railGroup.sharedOrders).toEqual([]);
    expect(railGroup.sharedOrderCount).toBe(0);
    expect(railGroup.ownOrderCount).toBe(1);
    expect(railGroup.routes[0].sharesOrders).toBe(false);
    expect(railGroup.transportIcons).toBe('🚆');
  });

  test('resolves the selection and rejects bad input', () => {
    const view = buildRoutePanelView({
      source: makeSource(),
      selectedRouteId: 2,
      selectedGroupId: 7,
    });
    expect(view.selectedRouteId).toBe(2);
    expect(view.selectedRoute?.name).toBe('Rail Line');
    expect(view.selectedGroupId).toBe(7);
    expect(view.selectedGroup?.name).toBe('Grain Chain');

    const missing = buildRoutePanelView({
      source: makeSource(),
      selectedRouteId: 999,
      selectedGroupId: 999,
    });
    expect(missing.selectedRouteId).toBeNull();
    expect(missing.selectedRoute).toBeNull();
    expect(missing.selectedGroupId).toBeNull();
    expect(missing.selectedGroup).toBeNull();

    const unknownColor = buildRoutePanelView({
      source: makeSource({
        groups: [{ ...GROUPS[0], color: 0x123456 }],
      }),
    });
    expect(unknownColor.groups[0].colorLabel).toBe('#123456');

    expect(() => buildRoutePanelView(null as unknown as RoutePanelInput)).toThrow(
      'Route panel needs a route manager source with vehicles, routes and ledger.',
    );
    expect(() =>
      buildRoutePanelView({ source: { ...makeSource(), groups: 'bad' } } as unknown as RoutePanelInput),
    ).toThrow('Route panel groups must be a list.');
    expect(() =>
      buildRoutePanelView({ source: makeSource(), selectedRouteId: '1' as unknown as number }),
    ).toThrow('Selected route id must be a number or null.');
    expect(() =>
      buildRoutePanelView({ source: makeSource(), selectedGroupId: '7' as unknown as number }),
    ).toThrow('Selected group id must be a number or null.');
  });
});

describe('UI-005 route and group manager panel', () => {
  test('renders routes and groups and selects them through callbacks', () => {
    const rec = recorder();
    const root = makeRoot();
    const panel = new RoutePanel(rec.actions);
    panel.mount(root);
    expect(panel.getView()).toBeNull();
    expect(root.children.length).toBe(0);

    panel.update({ source: makeSource() });
    expect(one(root, 'route-panel-title').textContent).toBe('Route and group manager');
    expect(one(root, 'route-panel-totals').textContent).toContain('2 routes · 1 group · 3 vehicles');
    expect(one(root, 'route-panel-totals').textContent).toContain('Profit +');
    expect(byClass(root, 'route-panel-message').length).toBe(0);
    expect(byClass(root, 'route-panel-group').length).toBe(1);
    expect(byClass(root, 'route-panel-route').length).toBe(2);
    expect(byClass(root, 'route-panel-route')[0].dataset.routeId).toBe('1');
    expect(byClass(root, 'route-panel-stop').length).toBe(3);
    expect(byClass(root, 'route-panel-vehicle').length).toBe(3);
    expect(byClass(root, 'route-panel-group-editor').length).toBe(0);

    // Group card shows name, members, shared orders and P&L.
    const group = one(root, 'route-panel-group');
    expect(group.dataset.groupId).toBe('7');
    expect(group.dataset.routes).toBe('1');
    expect(group.dataset.vehicles).toBe('2');
    expect(group.dataset.shared).toBe('true');
    expect(one(root, 'route-panel-group-name').textContent).toBe('Grain Chain');
    expect(one(root, 'route-panel-group-members').textContent).toBe(
      'Routes: Grain Run · Vehicles: Truck 1, Truck 2',
    );
    expect(one(root, 'route-panel-group-orders').textContent).toBe('Shared orders: 2 stops');
    expect(byClass(root, 'route-panel-shared-order').map((node) => node.textContent)).toEqual([
      'Farm (Truck stop) · Wait',
      'Mill (Truck stop) · Load if available',
    ]);

    // Route card shows stop rules, load and P&L.
    const grainCard = byClass(root, 'route-panel-route')[0];
    expect(one(grainCard, 'route-panel-route-name').textContent).toBe('🚚 Grain Run');
    expect(one(grainCard, 'route-panel-route-meta').textContent).toBe(
      'Truck · Group: Grain Chain · Shared orders (2)',
    );
    expect(one(grainCard, 'route-panel-route-profit').dataset.profit).toBe('800');
    expect(byClass(grainCard, 'route-panel-stat').map((node) => [node.dataset.stat, node.children[1].textContent])).toEqual([
      ['income', '$1,000'],
      ['cost', '$200'],
      ['profit', '+$800'],
      ['profitPerDay', '+$800/day'],
    ]);

    // Select the group: callback fires and the editor opens.
    actionsNamed(root, 'select-group', 7)[0].click();
    expect(rec.calls).toEqual(['select-group:7']);
    expect(panel.getSelectedGroupId()).toBe(7);
    expect(panel.getMessage()).toBeNull();
    expect(byClass(root, 'route-panel-group-editor').length).toBe(1);
    expect(one(root, 'route-panel-group-editor').dataset.groupId).toBe('7');
    expect(byRole(root, 'group-name')[0].value).toBe('Grain Chain');
    expect(byRole(root, 'group-color')[0].value).toBe(String(0xd94f4f));
    expect(byClass(root, 'route-panel-group').length).toBe(1);

    // Select a route: callback fires and the card is marked.
    actionsNamed(root, 'select-route')[0].click();
    expect(rec.calls).toEqual(['select-group:7', 'select-route:1']);
    expect(panel.getSelectedRouteId()).toBe(1);
    expect(byClass(root, 'route-panel-route')[0].classList.contains('selected')).toBe(true);
    expect(one(root, 'route-panel').dataset.routeId).toBe('1');

    // Selecting the same route again still calls the callback.
    actionsNamed(root, 'select-route')[0].click();
    expect(rec.calls).toEqual(['select-group:7', 'select-route:1', 'select-route:1']);

    // Bad selections show errors and keep the old selection.
    expect(panel.selectRoute(999)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown route: 999.']);
    expect(panel.getSelectedRouteId()).toBe(1);
    expect(panel.selectRoute(0)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown route: 0.']);
    expect(panel.selectGroup(999)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown group: 999.']);
    expect(panel.getSelectedGroupId()).toBe(7);

    // A throwing select callback shows its error.
    const bad = new RoutePanel({
      onSelectRoute: () => {
        throw new Error('Route is busy.');
      },
    });
    const badRoot = makeRoot();
    bad.mount(badRoot);
    bad.update({ source: makeSource() });
    expect(bad.selectRoute(1)).toBe(false);
    expect(bad.getMessage()!.errors).toEqual(['Route is busy.']);
    expect(one(badRoot, 'route-panel-message').dataset.kind).toBe('error');

    // Clear selection resets both ids.
    panel.update({ source: makeSource() });
    panel.clearSelection();
    expect(panel.getSelectedRouteId()).toBeNull();
    expect(panel.getSelectedGroupId()).toBeNull();
    expect(byClass(root, 'route-panel-group-editor').length).toBe(0);
  });

  test('creates groups from the form and handles action results', () => {
    const rec = recorder({ createGroupId: 9 });
    const root = makeRoot();
    const panel = createRoutePanel(rec.actions);
    panel.mount(root);
    panel.update({ source: makeSource() });

    // Typing stores the draft; the create button trims it and passes it to the callback.
    const input = byRole(root, 'new-group-name')[0];
    expect(input.tagName).toBe('INPUT');
    input.change('  Farm Chain  ');
    expect(panel.getNewGroupName()).toBe('  Farm Chain  ');
    actionsNamed(root, 'create-group')[0].click();
    expect(rec.calls).toEqual(['create:Farm Chain']);
    expect(panel.getNewGroupName()).toBe('');
    expect(panel.getMessage()).toBeNull();
    expect(panel.getSelectedGroupId()).toBe(9);
    expect(byRole(root, 'new-group-name')[0].value).toBe('');

    // Empty names fail before any callback.
    expect(panel.createGroup('   ')).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Group name must be a non-empty string.']);
    expect(rec.calls.length).toBe(1);
    expect(panel.createGroup('')).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Group name must be a non-empty string.']);

    // Missing callback refuses the edit.
    const bare = new RoutePanel();
    const bareRoot = makeRoot();
    bare.mount(bareRoot);
    bare.update({ source: makeSource() });
    expect(bare.createGroup('Chain')).toBe(false);
    expect(bare.getMessage()!.errors).toEqual(['No create group action is connected.']);
    expect(bare.getSelectedGroupId()).toBeNull();

    // Refused, blank-error and throwing callbacks show messages.
    const refused = recorder({ failWith: 'Group name is taken.' });
    const refusedRoot = makeRoot();
    const refusedPanel = new RoutePanel(refused.actions);
    refusedPanel.mount(refusedRoot);
    refusedPanel.update({ source: makeSource() });
    expect(refusedPanel.createGroup('Taken')).toBe(false);
    expect(refusedPanel.getMessage()!.errors).toEqual(['Group name is taken.']);
    expect(one(refusedRoot, 'route-panel-message').textContent).toBe('Group name is taken.');

    const fallback = recorder({ failWith: '  ' });
    const fallbackRoot = makeRoot();
    const fallbackPanel = new RoutePanel(fallback.actions);
    fallbackPanel.mount(fallbackRoot);
    fallbackPanel.update({ source: makeSource() });
    expect(fallbackPanel.createGroup('No text')).toBe(false);
    expect(fallbackPanel.getMessage()!.errors).toEqual(['Create group failed.']);

    const thrown = recorder({ throwWith: 'Fleet is locked.' });
    const thrownRoot = makeRoot();
    const thrownPanel = new RoutePanel(thrown.actions);
    thrownPanel.mount(thrownRoot);
    thrownPanel.update({ source: makeSource() });
    expect(thrownPanel.createGroup('Locked')).toBe(false);
    expect(thrownPanel.getMessage()!.errors).toEqual(['Fleet is locked.']);

    // A new update clears the error message.
    panel.update({ source: makeSource() });
    expect(panel.getMessage()).toBeNull();
    expect(panel.getView()!.groups.length).toBe(1);
  });

  test('edits and removes groups: rename, color and remove', () => {
    const rec = recorder();
    const root = makeRoot();
    const panel = new RoutePanel(rec.actions);
    panel.mount(root);
    panel.update({ source: makeSource(), selectedGroupId: 7 });

    // Rename through the name field (change event applies the edit).
    const nameInput = byRole(root, 'group-name')[0];
    expect(nameInput.dataset.groupId).toBe('7');
    nameInput.change('  Bread Chain ');
    expect(rec.calls).toEqual(['edit:7:{"name":"Bread Chain"}']);
    expect(panel.getMessage()).toBeNull();

    // Blank names fail without a callback.
    byRole(root, 'group-name')[0].change('   ');
    expect(rec.calls.length).toBe(1);
    expect(panel.getMessage()!.errors).toEqual(['Group name must be a non-empty string.']);

    // Color palette includes no color plus presets.
    const colorSelect = byRole(root, 'group-color')[0];
    expect(colorSelect.tagName).toBe('SELECT');
    expect(colorSelect.children.map((option) => option.textContent)).toEqual(
      GROUP_COLOR_OPTIONS.map((option) => option.label),
    );
    expect(colorSelect.children[0].value).toBe('');
    colorSelect.change(String(0x4f7fd9));
    expect(rec.calls).toEqual([
      'edit:7:{"name":"Bread Chain"}',
      `edit:7:{"color":${0x4f7fd9}}`,
    ]);
    byRole(root, 'group-color')[0].change('');
    expect(rec.calls[2]).toBe('edit:7:{"color":null}');

    // Non-numeric color fails validation.
    expect(panel.setGroupColor(7, 'abc')).toBe(false);
    expect(panel.getMessage()!.errors).toEqual([
      'Group color must be an integer from 0 to 16777215 or null.',
    ]);
    expect(panel.setGroupColor(7, 0x1000000)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual([
      'Group color must be an integer from 0 to 16777215 or null.',
    ]);
    expect(panel.setGroupColor(7, null)).toBe(true);
    expect(rec.calls[3]).toBe('edit:7:{"color":null}');

    // Direct edit checks.
    expect(panel.editGroup(999, { name: 'X' })).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown group: 999.']);
    expect(panel.editGroup(7, null)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Group edit must be an object.']);
    expect(panel.editGroup(7, {})).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Group edit needs a name or a color.']);
    expect(panel.renameGroup(7, 42)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Group name must be a non-empty string.']);
    expect(panel.editGroup(7, { color: 'red' })).toBe(false);
    expect(panel.getMessage()!.errors).toEqual([
      'Group color must be an integer from 0 to 16777215 or null.',
    ]);

    // A palette-external saved color stays selectable in the list.
    panel.update({
      source: makeSource({ groups: [{ ...GROUPS[0], color: 0x123456 }] }),
      selectedGroupId: 7,
    });
    const extraSelect = byRole(root, 'group-color')[0];
    expect(extraSelect.children[extraSelect.children.length - 1].textContent).toBe('#123456');
    expect(extraSelect.value).toBe(String(0x123456));

    // Missing edit callback.
    const bare = new RoutePanel();
    const bareRoot = makeRoot();
    bare.mount(bareRoot);
    bare.update({ source: makeSource() });
    expect(bare.renameGroup(7, 'New')).toBe(false);
    expect(bare.getMessage()!.errors).toEqual(['No edit group action is connected.']);

    // Refused and throwing edits show messages.
    const refused = recorder({ failWith: 'Name is taken.' });
    const refusedRoot = makeRoot();
    const refusedPanel = new RoutePanel(refused.actions);
    refusedPanel.mount(refusedRoot);
    refusedPanel.update({ source: makeSource() });
    expect(refusedPanel.renameGroup(7, 'Taken')).toBe(false);
    expect(refusedPanel.getMessage()!.errors).toEqual(['Name is taken.']);
    const thrown = recorder({ throwWith: 'Group is locked.' });
    const thrownRoot = makeRoot();
    const thrownPanel = new RoutePanel(thrown.actions);
    thrownPanel.mount(thrownRoot);
    thrownPanel.update({ source: makeSource() });
    expect(thrownPanel.renameGroup(7, 'Locked')).toBe(false);
    expect(thrownPanel.getMessage()!.errors).toEqual(['Group is locked.']);

    // Remove the selected group: callback fires and the selection clears.
    panel.update({ source: makeSource(), selectedGroupId: 7 });
    actionsNamed(root, 'remove-group', 7)[0].click();
    expect(rec.calls[rec.calls.length - 1]).toBe('remove-group:7');
    expect(panel.getSelectedGroupId()).toBeNull();
    expect(byClass(root, 'route-panel-group-editor').length).toBe(0);

    // Remove errors.
    expect(panel.removeGroup(999)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown group: 999.']);
    expect(bare.removeGroup(7)).toBe(false);
    expect(bare.getMessage()!.errors).toEqual(['No remove group action is connected.']);
    const removeFail = recorder({ failWith: '' });
    const removeFailPanel = new RoutePanel(removeFail.actions);
    const removeFailRoot = makeRoot();
    removeFailPanel.mount(removeFailRoot);
    removeFailPanel.update({ source: makeSource() });
    expect(removeFailPanel.removeGroup(7)).toBe(false);
    expect(removeFailPanel.getMessage()!.errors).toEqual(['Remove group failed.']);
  });

  test('assigns routes and vehicles to groups through controls and callbacks', () => {
    const rec = recorder();
    const root = makeRoot();
    const panel = new RoutePanel(rec.actions);
    panel.mount(root);
    panel.update({ source: makeSource(), selectedGroupId: 7 });

    // Member lists have remove buttons.
    const removeRoutes = byClass(root, 'route-panel-group-remove-route');
    expect(removeRoutes.length).toBe(1);
    expect(removeRoutes[0].dataset.routeId).toBe('1');
    expect(removeRoutes[0].dataset.groupId).toBe('7');
    const removeVehicles = byClass(root, 'route-panel-group-remove-vehicle');
    expect(removeVehicles.map((node) => node.dataset.vehicleId)).toEqual(['1', '2']);

    // Add the route 2 (Rail Line) with the assign select.
    const addRoute = byRole(root, 'add-route')[0];
    expect(addRoute.tagName).toBe('SELECT');
    expect(addRoute.children.map((option) => option.textContent)).toEqual([
      'Add route…',
      '🚆 Rail Line',
    ]);
    addRoute.change('2');
    expect(rec.calls).toEqual(['add-route:7:2']);
    expect(panel.getMessage()).toBeNull();

    // Choosing the empty option does nothing.
    byRole(root, 'add-route')[0].change('');
    expect(rec.calls.length).toBe(1);

    // Add vehicle 3 with the assign select.
    const addVehicle = byRole(root, 'add-vehicle')[0];
    expect(addVehicle.children.map((option) => option.textContent)).toEqual([
      'Add vehicle…',
      '🚆 Train 1',
    ]);
    addVehicle.change('3');
    expect(rec.calls).toEqual(['add-route:7:2', 'add-vehicle:7:3']);

    // Remove member route 1 and member vehicle 2 through their buttons.
    byClass(root, 'route-panel-group-remove-route')[0].click();
    expect(rec.calls[2]).toBe('remove-route:7:1');
    byClass(root, 'route-panel-group-remove-vehicle')[1].click();
    expect(rec.calls[3]).toBe('remove-vehicle:7:2');

    // Validation: already in the group, unknown ids.
    expect(panel.addRouteToGroup(7, 1)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Route 1 is already in group 7.']);
    expect(panel.addRouteToGroup(7, 99)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown route: 99.']);
    expect(panel.addVehicleToGroup(7, 1)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Vehicle 1 is already in group 7.']);
    expect(panel.addVehicleToGroup(7, 99)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown vehicle: 99.']);
    expect(panel.removeRouteFromGroup(7, 0)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Route 0 is not in group 7.']);
    expect(panel.removeVehicleFromGroup(7, 'abc')).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Vehicle abc is not in group 7.']);
    expect(panel.addRouteToGroup(999, 1)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown group: 999.']);
    expect(panel.addVehicleToGroup(999, 3)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown group: 999.']);
    expect(panel.removeRouteFromGroup(999, 1)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown group: 999.']);
    expect(panel.removeVehicleFromGroup(999, 1)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown group: 999.']);
    expect(rec.calls.length).toBe(4);

    // Member ids as numbers or strings work.
    expect(panel.addRouteToGroup('7', '2')).toBe(true);
    expect(rec.calls[4]).toBe('add-route:7:2');
    expect(panel.removeVehicleFromGroup('7', '1')).toBe(true);
    expect(rec.calls[5]).toBe('remove-vehicle:7:1');

    // Missing callbacks refuse the assignment.
    const bare = new RoutePanel();
    const bareRoot = makeRoot();
    bare.mount(bareRoot);
    bare.update({ source: makeSource() });
    expect(bare.addRouteToGroup(7, 2)).toBe(false);
    expect(bare.getMessage()!.errors).toEqual(['No add route action is connected.']);
    expect(bare.removeRouteFromGroup(7, 1)).toBe(false);
    expect(bare.getMessage()!.errors).toEqual(['No remove route action is connected.']);
    expect(bare.addVehicleToGroup(7, 3)).toBe(false);
    expect(bare.getMessage()!.errors).toEqual(['No add vehicle action is connected.']);
    expect(bare.removeVehicleFromGroup(7, 1)).toBe(false);
    expect(bare.getMessage()!.errors).toEqual(['No remove vehicle action is connected.']);

    // Refused and throwing callbacks show messages.
    const refused = recorder({ failWith: 'Route is locked.' });
    const refusedRoot = makeRoot();
    const refusedPanel = new RoutePanel(refused.actions);
    refusedPanel.mount(refusedRoot);
    refusedPanel.update({ source: makeSource() });
    expect(refusedPanel.addRouteToGroup(7, 2)).toBe(false);
    expect(refusedPanel.getMessage()!.errors).toEqual(['Route is locked.']);
    const thrown = recorder({ throwWith: 'Fleet is busy.' });
    const thrownRoot = makeRoot();
    const thrownPanel = new RoutePanel(thrown.actions);
    thrownPanel.mount(thrownRoot);
    thrownPanel.update({ source: makeSource() });
    expect(thrownPanel.removeVehicleFromGroup(7, 1)).toBe(false);
    expect(thrownPanel.getMessage()!.errors).toEqual(['Fleet is busy.']);

    // Fallback text when the refusal has no message.
    const emptyFail = recorder({ failWith: ' ' });
    const emptyFailPanel = new RoutePanel(emptyFail.actions);
    const emptyFailRoot = makeRoot();
    emptyFailPanel.mount(emptyFailRoot);
    emptyFailPanel.update({ source: makeSource() });
    expect(emptyFailPanel.addRouteToGroup(7, 2)).toBe(false);
    expect(emptyFailPanel.getMessage()!.errors).toEqual(['Add route failed.']);
    expect(emptyFailPanel.removeRouteFromGroup(7, 1)).toBe(false);
    expect(emptyFailPanel.getMessage()!.errors).toEqual(['Remove route failed.']);
    expect(emptyFailPanel.addVehicleToGroup(7, 3)).toBe(false);
    expect(emptyFailPanel.getMessage()!.errors).toEqual(['Add vehicle failed.']);
    expect(emptyFailPanel.removeVehicleFromGroup(7, 1)).toBe(false);
    expect(emptyFailPanel.getMessage()!.errors).toEqual(['Remove vehicle failed.']);
  });

  test('shares and stops shared orders for groups', () => {
    const rec = recorder();
    const root = makeRoot();
    const panel = new RoutePanel(rec.actions);
    panel.mount(root);
    panel.update({ source: makeSource(), selectedGroupId: 7 });

    // A sharing group shows the stop-sharing button instead of the source select.
    expect(byRole(root, 'share-route').length).toBe(0);
    expect(byClass(root, 'route-panel-group-share').length).toBe(0);
    actionsNamed(root, 'stop-sharing', 7)[0].click();
    expect(rec.calls).toEqual(['stop-sharing:7']);
    expect(panel.getMessage()).toBeNull();

    // A group that does not share orders shows the source select and share button.
    panel.update({ source: makeUnsharedSource(), selectedGroupId: 8 });
    const shareSelect = byRole(root, 'share-route')[0];
    expect(shareSelect.tagName).toBe('SELECT');
    expect(shareSelect.children.map((option) => option.textContent)).toEqual([
      'Copy orders from…',
      '🚆 Rail Line (1 stop)',
      '🚚 Grain Run (2 stops)',
    ]);
    expect(byClass(root, 'route-panel-group-orders')[0].textContent).toBe(
      'Own orders: 1 stop across member routes',
    );

    // Pick route 2, then share orders.
    shareSelect.change('2');
    expect(panel.getMessage()).toBeNull();
    expect(rec.calls.length).toBe(1);
    actionsNamed(root, 'share-orders', 8)[0].click();
    expect(rec.calls[1]).toBe('share:8:2');
    expect(panel.getMessage()).toBeNull();

    // Without a choice, sharing copies from the first member route.
    panel.update({ source: makeUnsharedSource(), selectedGroupId: 8 });
    expect(panel.shareOrders(8)).toBe(true);
    expect(rec.calls[2]).toBe('share:8:2');

    // Explicit route argument wins over the picker choice.
    panel.update({ source: makeUnsharedSource(), selectedGroupId: 8 });
    expect(panel.shareOrders(8, 1)).toBe(true);
    expect(rec.calls[3]).toBe('share:8:1');

    // Validation: already sharing, not sharing, unknown ids.
    panel.update({ source: makeSource(), selectedGroupId: 7 });
    expect(panel.shareOrders(7, 1)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Group 7 already shares orders.']);
    expect(panel.stopSharing(8)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown group: 8.']);
    panel.update({ source: makeUnsharedSource(), selectedGroupId: 8 });
    expect(panel.stopSharing(8)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Group 8 does not share orders.']);
    expect(panel.shareOrders(8, 99)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown route: 99.']);
    expect(panel.shareOrders(999, 1)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown group: 999.']);
    expect(panel.stopSharing(999)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown group: 999.']);

    // Sharing with no route to copy from fails.
    const empty = new RoutePanel(rec.actions);
    const emptyRoot = makeRoot();
    empty.mount(emptyRoot);
    empty.update({
      source: {
        day: 1,
        tickInDay: 0,
        vehicles: [],
        routes: [],
        groups: [{ id: 5, name: 'Empty', routeIds: [], vehicleIds: [], sharedOrders: null, color: null }],
        ledger: [],
      },
      selectedGroupId: 5,
    });
    expect(empty.shareOrders(5)).toBe(false)
    expect(empty.getMessage()!.errors).toEqual(['No route available to copy orders from.']);
    expect(byClass(emptyRoot, 'route-panel-group-share')[0].disabled).toBe(true);
    expect(byClass(emptyRoot, 'route-panel-group-add-route')[0].disabled).toBe(true);
    expect(byClass(emptyRoot, 'route-panel-group-add-vehicle')[0].disabled).toBe(true);
    expect(one(emptyRoot, 'route-panel-group-orders').textContent).toBe(
      'Own orders: 0 stops across member routes',
    );

    // Missing callbacks.
    const bare = new RoutePanel();
    const bareRoot = makeRoot();
    bare.mount(bareRoot);
    bare.update({ source: makeUnsharedSource() });
    expect(bare.shareOrders(8, 2)).toBe(false);
    expect(bare.getMessage()!.errors).toEqual(['No share orders action is connected.']);
    bare.update({ source: makeSource() });
    expect(bare.stopSharing(7)).toBe(false);
    expect(bare.getMessage()!.errors).toEqual(['No stop sharing action is connected.']);

    // Refused and throwing callbacks show messages.
    const refused = recorder({ failWith: 'Stop missing.' });
    const refusedRoot = makeRoot();
    const refusedPanel = new RoutePanel(refused.actions);
    refusedPanel.mount(refusedRoot);
    refusedPanel.update({ source: makeUnsharedSource() });
    expect(refusedPanel.shareOrders(8, 2)).toBe(false);
    expect(refusedPanel.getMessage()!.errors).toEqual(['Stop missing.']);
    const thrown = recorder({ throwWith: 'Orders are locked.' });
    const thrownRoot = makeRoot();
    const thrownPanel = new RoutePanel(thrown.actions);
    thrownPanel.mount(thrownRoot);
    thrownPanel.update({ source: makeSource() });
    expect(thrownPanel.stopSharing(7)).toBe(false);
    expect(thrownPanel.getMessage()!.errors).toEqual(['Orders are locked.']);

    // Fallback text when the refusal has no message.
    const emptyFail = recorder({ failWith: '  ' });
    const emptyFailPanel = new RoutePanel(emptyFail.actions);
    const emptyFailRoot = makeRoot();
    emptyFailPanel.mount(emptyFailRoot);
    emptyFailPanel.update({ source: makeUnsharedSource() });
    expect(emptyFailPanel.shareOrders(8, 2)).toBe(false);
    expect(emptyFailPanel.getMessage()!.errors).toEqual(['Share orders failed.']);
    emptyFailPanel.update({ source: makeSource() });
    expect(emptyFailPanel.stopSharing(7)).toBe(false);
    expect(emptyFailPanel.getMessage()!.errors).toEqual(['Stop sharing failed.']);
  });

  test('handles empty state, mount life cycle, selection cleanup and bad input', () => {
    const rec = recorder();
    const root = makeRoot();
    const panel = new RoutePanel(rec.actions);
    panel.mount(root);

    // Empty fleet: no routes and no groups.
    panel.update({
      source: { day: 1, tickInDay: 0, vehicles: [], routes: [], groups: [], ledger: [] },
    });
    expect(byClass(root, 'route-panel-group').length).toBe(0);
    expect(byClass(root, 'route-panel-route').length).toBe(0);
    expect(byClass(root, 'route-panel-empty').map((node) => node.textContent)).toEqual([
      'No groups yet. Type a name and create one.',
      'No routes yet.',
    ]);
    expect(one(root, 'route-panel-totals').textContent).toContain('0 routes · 0 groups');

    // Selection is dropped when the selected group is gone from the new state.
    panel.update({ source: makeSource(), selectedGroupId: 7, selectedRouteId: 1 });
    expect(panel.getSelectedGroupId()).toBe(7);
    expect(panel.getSelectedRouteId()).toBe(1);
    // An empty update keeps the current selection.
    panel.update({ source: makeSource() });
    expect(panel.getSelectedGroupId()).toBe(7);
    expect(panel.getSelectedRouteId()).toBe(1);
    panel.update({
      source: { day: 1, tickInDay: 0, vehicles: [], routes: [], groups: [], ledger: [] },
    });
    expect(panel.getSelectedGroupId()).toBeNull();
    expect(panel.getSelectedRouteId()).toBeNull();

    // Updating with an unknown selected id clears it after the render.
    panel.update({ source: makeSource(), selectedGroupId: 42, selectedRouteId: 42 });
    expect(panel.getSelectedGroupId()).toBeNull();
    expect(panel.getSelectedRouteId()).toBeNull();
    expect(panel.getView()!.selectedGroupId).toBeNull();

    // Mounting again on the same root keeps one listener.
    const once = recorder();
    const mountPanel = new RoutePanel(once.actions);
    const firstRoot = makeRoot();
    const secondRoot = makeRoot();
    mountPanel.mount(firstRoot);
    mountPanel.update({ source: makeSource() });
    mountPanel.mount(firstRoot);
    actionsNamed(firstRoot, 'select-route')[0].click();
    expect(once.calls).toEqual(['select-route:1']);
    mountPanel.mount(secondRoot);
    expect(firstRoot.children.length).toBe(0);
    actionsNamed(secondRoot, 'select-route')[0].click();
    expect(once.calls).toEqual(['select-route:1', 'select-route:1']);
    expect(byClass(firstRoot, 'route-panel').length).toBe(0);
    expect(byClass(secondRoot, 'route-panel').length).toBe(1);

    // Unmounted panel ignores clicks.
    mountPanel.unmount();
    expect(secondRoot.children.length).toBe(0);
    actionsNamed(secondRoot, 'select-route')[0]?.click();
    expect(once.calls.length).toBe(2);

    // Disabled buttons do nothing.
    const disabledRoot = makeRoot();
    const disabledPanel = new RoutePanel(once.actions);
    disabledPanel.mount(disabledRoot);
    disabledPanel.update({
      source: {
        day: 1,
        tickInDay: 0,
        vehicles: [],
        routes: [],
        groups: [{ id: 5, name: 'Empty', routeIds: [], vehicleIds: [], sharedOrders: null, color: null }],
        ledger: [],
      },
      selectedGroupId: 5,
    });
    byClass(disabledRoot, 'route-panel-group-share')[0].click();
    expect(once.calls.length).toBe(2);
    expect(disabledPanel.getMessage()).toBeNull();

    // Bad inputs are rejected.
    expect(() => panel.update(null as unknown as RoutePanelInput)).toThrow(
      'Route panel needs a route manager source with vehicles, routes and ledger.',
    );
    expect(() =>
      panel.update({ source: { ...makeSource(), routes: 'bad' } } as unknown as RoutePanelInput),
    ).toThrow('Route panel needs a route manager source with vehicles, routes and ledger.');
    expect(() => panel.mount(null as unknown as HTMLElement)).toThrow(
      'Route panel needs a root element.',
    );
    expect(() => createRoutePanel().getView()).not.toThrow();
  });
});
