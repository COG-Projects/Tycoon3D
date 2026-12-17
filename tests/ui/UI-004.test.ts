import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createFleetState } from '../../src/sim/fleet/state';
import type {
  FleetState,
  TransportKind,
  VehicleState,
  VehicleStatus,
  VehicleUnit,
} from '../../src/sim/fleet/types';
import {
  FLEET_PANEL_MODES,
  FLEET_PANEL_MODE_LABELS,
  FleetPanel,
  buildFleetManagerView,
  createFleetPanel,
  fleetRowUnitText,
  isFleetPanelMode,
  type FleetPanelActions,
  type FleetPanelInput,
  type FleetPanelMode,
  type FleetPanelOutcome,
} from '../../src/ui/panels/fleetPanel';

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
  style: Record<string, string> = {};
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

function actionButton(root: FakeElement, action: string): FakeElement {
  const found = actionsNamed(root, action);
  if (found.length === 0) throw new Error(`Missing action button ${action}`);
  return found[0];
}

function rowById(root: FakeElement, vehicleId: number): FakeElement {
  const row = byClass(root, 'fleet-panel-row').find(
    (item) => item.dataset.vehicleId === String(vehicleId),
  );
  if (!row) throw new Error(`Missing fleet row ${vehicleId}`);
  return row;
}

function modeItem(root: FakeElement, transport: TransportKind): FakeElement {
  const item = byClass(root, 'fleet-panel-mode').find(
    (node) => node.dataset.transport === transport,
  );
  if (!item) throw new Error(`Missing mode item ${transport}`);
  return item;
}

function makeRoot(): FakeElement {
  return new FakeDocument().createElement('div');
}

// --- Fleet fixtures ---

function makeUnit(
  id: number,
  typeId: string,
  condition = 1,
  ageTicks = 0,
  cargo: { typeId: string; amount: number } | null = null,
): VehicleUnit {
  return { id, typeId, condition, mileage: 0, ageTicks, cargo };
}

interface VehicleOptions {
  routeId?: number | null;
  groupId?: number | null;
  status?: VehicleStatus;
  alert?: string | null;
  incomeTotal?: number;
  runningCostTotal?: number;
  ticksActive?: number;
}

function makeVehicle(
  id: number,
  name: string,
  transport: TransportKind,
  typeId: string,
  units: VehicleUnit[],
  options: VehicleOptions = {},
): VehicleState {
  return {
    id,
    name,
    transport,
    typeId,
    units,
    routeId: options.routeId ?? null,
    groupId: options.groupId ?? null,
    tile: { x: 0, y: 0 },
    lastDir: { dx: 0, dy: 0 },
    currentOrder: options.routeId === undefined || options.routeId === null ? -1 : 0,
    path: [],
    pathIndex: 0,
    progress: 0,
    status: options.status ?? 'idle',
    dwellTicks: 0,
    dwellReason: null,
    alert: options.alert ?? null,
    tripDistance: 0,
    tripTicks: 0,
    ticksActive: options.ticksActive ?? 200,
    trips: 0,
    incomeTotal: options.incomeTotal ?? 0,
    runningCostTotal: options.runningCostTotal ?? 0,
  };
}

function makeFleet(): FleetState {
  const fleet = createFleetState();
  fleet.routes.push(
    { id: 7, name: 'Grain Run', transport: 'truck', orders: [], groupId: null },
    { id: 8, name: 'Rail Line', transport: 'train', orders: [], groupId: null },
  );
  // Truck 1: driving, on Grain Run, 5/10 Grain, profit $400 ($40/day), no alert.
  fleet.vehicles.push(
    makeVehicle(
      1,
      'Alpha Truck',
      'truck',
      'small_truck',
      [makeUnit(101, 'small_truck', 0.95, 100, { typeId: 'grain', amount: 5 })],
      {
        routeId: 7,
        status: 'driving',
        incomeTotal: 500,
        runningCostTotal: 100,
        ticksActive: 200,
      },
    ),
  );
  // Truck 2: idle, no route, alert, small profit, empty.
  fleet.vehicles.push(
    makeVehicle(2, 'Bravo Truck', 'truck', 'small_truck', [makeUnit(201, 'small_truck')], {
      status: 'idle',
      alert: 'Broken path',
      incomeTotal: 100,
      runningCostTotal: 50,
      ticksActive: 200,
    }),
  );
  // Train 501: loco + 3 wagons, 12/102 Grain, driving on Rail Line, profit $4,000 ($200/day).
  fleet.vehicles.push(
    makeVehicle(
      501,
      'Cargo Train',
      'train',
      'yard_shunter',
      [
        makeUnit(5010, 'yard_shunter', 0.9, 400),
        makeUnit(5011, 'van_wagon', 0.85, 420, { typeId: 'grain', amount: 12 }),
        makeUnit(5012, 'van_wagon', 0.8, 430),
        makeUnit(5013, 'van_wagon', 0.9, 440),
      ],
      {
        routeId: 8,
        status: 'driving',
        incomeTotal: 5000,
        runningCostTotal: 1000,
        ticksActive: 400,
      },
    ),
  );
  // Boat 601: paused, no route, losing $100 (-$10/day).
  fleet.vehicles.push(
    makeVehicle(601, 'Island Boat', 'boat', 'river_barge', [makeUnit(6010, 'river_barge')], {
      status: 'paused',
      incomeTotal: 0,
      runningCostTotal: 100,
      ticksActive: 200,
    }),
  );
  return fleet;
}

interface Calls {
  focus: number[];
  follow: number[];
  orders: Array<[number, number]>;
  assign: Array<[number, number | null]>;
  clone: number[];
  sell: number[];
  modes: FleetPanelMode[];
}

interface Recorder {
  calls: Calls;
  outcomes: {
    focus?: FleetPanelOutcome;
    follow?: FleetPanelOutcome;
    orders?: FleetPanelOutcome;
    assign?: FleetPanelOutcome;
    clone?: FleetPanelOutcome;
    sell?: FleetPanelOutcome;
  };
  actions: FleetPanelActions;
}

function recorder(): Recorder {
  const calls: Calls = {
    focus: [],
    follow: [],
    orders: [],
    assign: [],
    clone: [],
    sell: [],
    modes: [],
  };
  const outcomes: Recorder['outcomes'] = {};
  return {
    calls,
    outcomes,
    actions: {
      onFocusVehicle: (vehicleId) => {
        calls.focus.push(vehicleId);
        return outcomes.focus;
      },
      onFollowVehicle: (vehicleId) => {
        calls.follow.push(vehicleId);
        return outcomes.follow;
      },
      onOpenOrders: (vehicleId, routeId) => {
        calls.orders.push([vehicleId, routeId]);
        return outcomes.orders;
      },
      onAssignRoute: (vehicleId, routeId) => {
        calls.assign.push([vehicleId, routeId]);
        return outcomes.assign;
      },
      onCloneVehicle: (vehicleId) => {
        calls.clone.push(vehicleId);
        return outcomes.clone;
      },
      onSellVehicle: (vehicleId) => {
        calls.sell.push(vehicleId);
        return outcomes.sell;
      },
      onModeChange: (mode) => {
        calls.modes.push(mode);
      },
    },
  };
}

// --- View builder tests ---

describe('UI-004 fleet manager view builder', () => {
  test('lists vehicles of all modes with status, route, cargo, profit, alerts and unit counts', () => {
    const fleet = makeFleet();
    const snapshot = JSON.stringify(fleet);
    const view = buildFleetManagerView({ fleet });
    expect(JSON.stringify(fleet)).toBe(snapshot);

    expect(view.mode).toBe('all');
    expect(view.totalVehicles).toBe(4);
    expect(view.totalUnits).toBe(7);
    expect(view.totalAlerts).toBe(1);
    expect(view.visibleVehicles).toBe(4);
    expect(view.visibleUnits).toBe(7);
    expect(view.selectedId).toBeNull();
    expect(view.selected).toBeNull();
    expect(view.compatibleRoutes).toEqual([]);

    // Mode counts cover every mode, even when a vehicle of that mode is missing.
    expect(view.modes.map((mode) => mode.transport)).toEqual(['truck', 'train', 'plane', 'boat']);
    const [truckMode, trainMode, planeMode, boatMode] = view.modes;
    expect(truckMode.label).toBe('Trucks');
    expect(truckMode.vehicleCount).toBe(2);
    expect(truckMode.unitCount).toBe(2);
    expect(truckMode.alertCount).toBe(1);
    expect(truckMode.text).toBe('2 vehicles · 2 units · 1 alert');
    expect(truckMode.icon).toBe('🚚');
    expect(trainMode.vehicleCount).toBe(1);
    expect(trainMode.unitCount).toBe(4);
    expect(trainMode.alertCount).toBe(0);
    expect(trainMode.text).toBe('1 vehicle · 4 units');
    expect(planeMode.vehicleCount).toBe(0);
    expect(planeMode.unitCount).toBe(0);
    expect(planeMode.text).toBe('0 vehicles · 0 units');
    expect(boatMode.vehicleCount).toBe(1);
    expect(boatMode.unitCount).toBe(1);
    expect(boatMode.text).toBe('1 vehicle · 1 unit');

    // Rows are sorted by name and carry every fleet list field.
    expect(view.rows.map((row) => row.name)).toEqual([
      'Alpha Truck',
      'Bravo Truck',
      'Cargo Train',
      'Island Boat',
    ]);

    const alpha = view.rows[0];
    expect(alpha.vehicleId).toBe(1);
    expect(alpha.transport).toBe('truck');
    expect(alpha.transportLabel).toBe('Truck');
    expect(alpha.typeName).toBe('Small Truck');
    expect(alpha.unitCount).toBe(1);
    expect(fleetRowUnitText(alpha)).toBe('1 unit');
    expect(alpha.status).toBe('driving');
    expect(alpha.statusLabel).toBe('Driving');
    expect(alpha.routeName).toBe('Grain Run');
    expect(alpha.cargoText).toBe('5/10 Grain');
    expect(alpha.fillPercent).toBe(50);
    expect(alpha.profit).toBe(400);
    expect(alpha.profitPerDay).toBe(40);
    expect(alpha.profitText).toBe('$400 ($40/day)');
    expect(alpha.hasAlert).toBe(false);
    expect(alpha.alert).toBeNull();

    const bravo = view.rows[1];
    expect(bravo.statusLabel).toBe('Idle');
    expect(bravo.routeName).toBe('');
    expect(bravo.cargoText).toBe('Empty');
    expect(bravo.profitText).toBe('$50 ($5/day)');
    expect(bravo.hasAlert).toBe(true);
    expect(bravo.alert).toBe('Broken path');

    const train = view.rows[2];
    expect(train.vehicleId).toBe(501);
    expect(train.transport).toBe('train');
    expect(train.unitCount).toBe(4);
    expect(train.unitSummary).toBe('3 wagons');
    expect(fleetRowUnitText(train)).toBe('4 units (3 wagons)');
    expect(train.statusLabel).toBe('Driving');
    expect(train.routeName).toBe('Rail Line');
    expect(train.cargoText).toBe('12/102 Grain');
    expect(train.profitText).toBe('$4,000 ($200/day)');

    const boat = view.rows[3];
    expect(boat.vehicleId).toBe(601);
    expect(boat.transport).toBe('boat');
    expect(fleetRowUnitText(boat)).toBe('1 unit');
    expect(boat.statusLabel).toBe('Paused');
    expect(boat.routeName).toBe('');
    expect(boat.cargoText).toBe('Empty');
    expect(boat.hasAlert).toBe(false);
    expect(boat.profitText).toBe('-$100 (-$10/day)');

    // Returned rows are copies: changing them does not change the fleet state.
    view.rows[0].units[0].condition = 0.1;
    view.rows[0].cargoClasses.push('mail');
    expect(fleet.vehicles[0].units[0].condition).toBe(0.95);
    expect(fleet.vehicles[0].units[0].typeId).toBe('small_truck');
  });

  test('filters rows by mode but keeps counts for every mode, and resolves the selection', () => {
    const fleet = makeFleet();
    const truckView = buildFleetManagerView({ fleet, mode: 'truck' });
    expect(truckView.mode).toBe('truck');
    expect(truckView.rows.map((row) => row.vehicleId)).toEqual([1, 2]);
    expect(truckView.visibleVehicles).toBe(2);
    expect(truckView.visibleUnits).toBe(2);
    // Mode totals still cover the whole fleet.
    expect(truckView.totalVehicles).toBe(4);
    expect(truckView.totalUnits).toBe(7);
    expect(truckView.modes.map((mode) => mode.vehicleCount)).toEqual([2, 1, 0, 1]);
    expect(truckView.modes.map((mode) => mode.unitCount)).toEqual([2, 4, 0, 1]);

    const trainView = buildFleetManagerView({ fleet, mode: 'train', selectedId: 501 });
    expect(trainView.rows.map((row) => row.vehicleId)).toEqual([501]);
    expect(trainView.selectedId).toBe(501);
    expect(trainView.selected?.name).toBe('Cargo Train');
    expect(trainView.compatibleRoutes).toEqual([{ id: 8, name: 'Rail Line' }]);

    // A selected vehicle hidden by the mode filter is not selected in the view.
    const hidden = buildFleetManagerView({ fleet, mode: 'truck', selectedId: 501 });
    expect(hidden.selectedId).toBeNull();
    expect(hidden.selected).toBeNull();
    expect(hidden.compatibleRoutes).toEqual([]);

    // Unknown selection id resolves to no selection.
    const unknown = buildFleetManagerView({ fleet, selectedId: 999 });
    expect(unknown.selectedId).toBeNull();
    expect(unknown.selected).toBeNull();

    // Boat with no boat routes has no compatible routes.
    const boatView = buildFleetManagerView({ fleet, mode: 'boat', selectedId: 601 });
    expect(boatView.selected?.name).toBe('Island Boat');
    expect(boatView.compatibleRoutes).toEqual([]);

    expect(fleetRowUnitText({ transport: 'truck', unitCount: 1, unitSummary: '1 unit' })).toBe(
      '1 unit',
    );
    expect(fleetRowUnitText({ transport: 'train', unitCount: 2, unitSummary: '1 wagon' })).toBe(
      '2 units (1 wagon)',
    );
    expect(fleetRowUnitText({ transport: 'train', unitCount: 1, unitSummary: '1 unit' })).toBe(
      '1 unit',
    );
  });

  test('rejects bad input, unknown modes and bad selection ids', () => {
    const fleet = makeFleet();
    expect(() => buildFleetManagerView(null as unknown as FleetPanelInput)).toThrow(
      'Fleet panel needs a fleet state with vehicles, routes and groups.',
    );
    expect(() =>
      buildFleetManagerView({ fleet: { vehicles: [] } as unknown as FleetState }),
    ).toThrow('Fleet panel needs a fleet state with vehicles, routes and groups.');
    expect(() =>
      buildFleetManagerView({ fleet, mode: 'ship' as unknown as FleetPanelMode }),
    ).toThrow('Unknown fleet mode: ship.');
    expect(() =>
      buildFleetManagerView({ fleet, selectedId: 'x' as unknown as number }),
    ).toThrow('Selected vehicle id must be a number or null.');

    expect(FLEET_PANEL_MODES).toEqual(['all', 'truck', 'train', 'plane', 'boat']);
    expect(FLEET_PANEL_MODE_LABELS).toEqual({
      all: 'All',
      truck: 'Trucks',
      train: 'Trains',
      plane: 'Planes',
      boat: 'Boats',
    });
    expect(isFleetPanelMode('all')).toBe(true);
    expect(isFleetPanelMode('boat')).toBe(true);
    expect(isFleetPanelMode('ship')).toBe(false);
    expect(isFleetPanelMode(null)).toBe(false);
    expect(isFleetPanelMode(3)).toBe(false);
  });
});

// --- Panel tests ---

describe('UI-004 fleet manager panel', () => {
  test('renders mode counts, unit counts, tabs and rows with status, route, cargo, profit and alerts', () => {
    const fleet = makeFleet();
    const root = makeRoot();
    const panel = new FleetPanel();
    panel.mount(root);
    panel.update({ fleet });

    expect(one(root, 'fleet-panel-title').textContent).toBe('Fleet manager');
    expect(one(root, 'fleet-panel-totals').textContent).toBe('4 vehicles · 7 units · 1 alert');
    const surface = one(root, 'fleet-panel');
    expect(surface.dataset.mode).toBe('all');
    expect(surface.dataset.vehicles).toBe('4');
    expect(surface.dataset.units).toBe('7');

    // All four modes with vehicle and unit counts are shown.
    const modes = byClass(root, 'fleet-panel-mode');
    expect(modes.length).toBe(4);
    expect(modes.map((item) => item.dataset.transport)).toEqual(['truck', 'train', 'plane', 'boat']);
    expect(modes.map((item) => item.textContent)).toEqual([
      '🚚 Trucks: 2 vehicles · 2 units · 1 alert',
      '🚆 Trains: 1 vehicle · 4 units',
      '✈ Planes: 0 vehicles · 0 units',
      '⛴ Boats: 1 vehicle · 1 unit',
    ]);
    expect(modeItem(root, 'truck').dataset.vehicles).toBe('2');
    expect(modeItem(root, 'truck').dataset.units).toBe('2');
    expect(modeItem(root, 'truck').dataset.alerts).toBe('1');
    expect(modeItem(root, 'train').dataset.vehicles).toBe('1');
    expect(modeItem(root, 'train').dataset.units).toBe('4');
    expect(modeItem(root, 'plane').dataset.vehicles).toBe('0');
    expect(modeItem(root, 'plane').dataset.units).toBe('0');
    expect(modeItem(root, 'boat').dataset.vehicles).toBe('1');
    expect(modeItem(root, 'boat').dataset.units).toBe('1');

    // Mode tabs with vehicle counts, All active.
    const tabs = byClass(root, 'fleet-panel-tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'All (4)',
      'Trucks (2)',
      'Trains (1)',
      'Planes (0)',
      'Boats (1)',
    ]);
    expect(tabs.map((tab) => tab.dataset.mode)).toEqual(['all', 'truck', 'train', 'plane', 'boat']);
    expect(tabs[0].classList.contains('active')).toBe(true);
    expect(tabs[1].classList.contains('active')).toBe(false);

    // Rows: status, route, cargo, profit, alerts and unit counts.
    const rows = byClass(root, 'fleet-panel-row');
    expect(rows.map((row) => row.dataset.vehicleId)).toEqual(['1', '2', '501', '601']);
    expect(rows.map((row) => row.dataset.transport)).toEqual(['truck', 'truck', 'train', 'boat']);
    expect(rows.map((row) => row.dataset.status)).toEqual(['driving', 'idle', 'driving', 'paused']);

    const alpha = rowById(root, 1);
    expect(byClass(alpha, 'fleet-panel-row-icon')[0].textContent).toBe('🚚');
    expect(byClass(alpha, 'fleet-panel-row-name')[0].textContent).toBe('Alpha Truck');
    expect(byClass(alpha, 'fleet-panel-row-type')[0].textContent).toBe('Small Truck');
    expect(byClass(alpha, 'fleet-panel-row-units')[0].textContent).toBe('1 unit');
    expect(byClass(alpha, 'fleet-panel-row-status')[0].textContent).toBe('Driving');
    expect(byClass(alpha, 'fleet-panel-row-route')[0].textContent).toBe('Grain Run');
    expect(byClass(alpha, 'fleet-panel-row-cargo')[0].textContent).toBe('5/10 Grain');
    expect(byClass(alpha, 'fleet-panel-row-cargo')[0].dataset.percent).toBe('50');
    expect(byClass(alpha, 'fleet-panel-fill')[0].dataset.percent).toBe('50');
    expect(byClass(alpha, 'fleet-panel-fill')[0].style.width).toBe('50%');
    expect(byClass(alpha, 'fleet-panel-row-profit')[0].textContent).toBe('$400 ($40/day)');
    expect(byClass(alpha, 'fleet-panel-row-profit')[0].dataset.profit).toBe('400');
    expect(byClass(alpha, 'fleet-panel-row-alert')[0].textContent).toBe('—');
    expect(alpha.classList.contains('has-alert')).toBe(false);
    expect(alpha.classList.contains('selected')).toBe(false);

    const bravo = rowById(root, 2);
    expect(byClass(bravo, 'fleet-panel-row-status')[0].textContent).toBe('Idle');
    expect(byClass(bravo, 'fleet-panel-row-route')[0].textContent).toBe('No route');
    expect(byClass(bravo, 'fleet-panel-row-cargo')[0].textContent).toBe('Empty');
    expect(byClass(bravo, 'fleet-panel-row-profit')[0].textContent).toBe('$50 ($5/day)');
    expect(byClass(bravo, 'fleet-panel-row-alert')[0].textContent).toBe('Broken path');
    expect(bravo.classList.contains('has-alert')).toBe(true);

    const train = rowById(root, 501);
    expect(byClass(train, 'fleet-panel-row-icon')[0].textContent).toBe('🚆');
    expect(byClass(train, 'fleet-panel-row-name')[0].textContent).toBe('Cargo Train');
    expect(byClass(train, 'fleet-panel-row-units')[0].textContent).toBe('4 units (3 wagons)');
    expect(byClass(train, 'fleet-panel-row-status')[0].textContent).toBe('Driving');
    expect(byClass(train, 'fleet-panel-row-route')[0].textContent).toBe('Rail Line');
    expect(byClass(train, 'fleet-panel-row-cargo')[0].textContent).toBe('12/102 Grain');
    expect(byClass(train, 'fleet-panel-row-profit')[0].textContent).toBe('$4,000 ($200/day)');
    expect(byClass(train, 'fleet-panel-row-alert')[0].textContent).toBe('—');

    const boat = rowById(root, 601);
    expect(byClass(boat, 'fleet-panel-row-icon')[0].textContent).toBe('⛴');
    expect(byClass(boat, 'fleet-panel-row-units')[0].textContent).toBe('1 unit');
    expect(byClass(boat, 'fleet-panel-row-status')[0].textContent).toBe('Paused');
    expect(byClass(boat, 'fleet-panel-row-profit')[0].textContent).toBe('-$100 (-$10/day)');
    expect(byClass(boat, 'fleet-panel-row-alert')[0].textContent).toBe('—');

    // No vehicle is selected: no actions drawer is open yet.
    expect(byClass(root, 'fleet-panel-actions').length).toBe(0);

    // Empty fleet and filtered empty mode show helpful text.
    panel.update({ fleet: createFleetState() });
    expect(byClass(root, 'fleet-panel-row').length).toBe(0);
    expect(one(root, 'fleet-panel-empty').textContent).toBe('No vehicles yet.');
    expect(one(root, 'fleet-panel-totals').textContent).toBe('0 vehicles · 0 units · 0 alerts');
    expect(byClass(root, 'fleet-panel-tab')[0].textContent).toBe('All (0)');
    expect(modeItem(root, 'boat').dataset.vehicles).toBe('0');

    panel.update({ fleet: makeFleet(), mode: 'plane' });
    expect(byClass(root, 'fleet-panel-row').length).toBe(0);
    expect(one(root, 'fleet-panel-empty').textContent).toBe('No planes yet.');
    expect(one(root, 'fleet-panel-totals').textContent).toBe('4 vehicles · 7 units · 1 alert');

    // The view is a snapshot: a fleet change only shows after update().
    const fleet2 = makeFleet();
    panel.update({ fleet: fleet2, mode: 'all' });
    expect(byClass(root, 'fleet-panel-row-name')[0].textContent).toBe('Alpha Truck');
    fleet2.vehicles[0].name = 'Renamed Truck';
    expect(byClass(root, 'fleet-panel-row-name')[0].textContent).toBe('Alpha Truck');
    expect(panel.getView()!.rows[0].name).toBe('Alpha Truck');
    panel.update({ fleet: fleet2 });
    // Rows sort by name, so the renamed truck (-R-) moves to the end.
    expect(byClass(root, 'fleet-panel-row-name').map((node) => node.textContent)).toEqual([
      'Bravo Truck',
      'Cargo Train',
      'Island Boat',
      'Renamed Truck',
    ]);
  });

  test('selecting a truck focuses it, opens its actions and calls action callbacks', () => {
    const fleet = makeFleet();
    const rec = recorder();
    const root = makeRoot();
    const panel = createFleetPanel(rec.actions);
    panel.mount(root);
    panel.update({ fleet });

    // Click a child of the row: the whole row selects.
    byClass(rowById(root, 1), 'fleet-panel-row-name')[0].click();
    expect(rec.calls.focus).toEqual([1]);
    expect(panel.getSelectedId()).toBe(1);
    expect(rowById(root, 1).classList.contains('selected')).toBe(true);
    expect(rowById(root, 2).classList.contains('selected')).toBe(false);
    expect(panel.getView()!.selected?.vehicleId).toBe(1);

    // Actions drawer opens with the selected vehicle summary.
    const drawer = one(root, 'fleet-panel-actions');
    expect(drawer.dataset.vehicleId).toBe('1');
    expect(drawer.dataset.transport).toBe('truck');
    expect(one(root, 'fleet-panel-actions-title').textContent).toBe('Actions — Alpha Truck');
    expect(one(root, 'fleet-panel-actions-summary').textContent).toBe(
      '🚚 Truck · 1 unit · Driving · Grain Run · 5/10 Grain · $400 ($40/day)',
    );
    expect(actionButton(root, 'focus').textContent).toBe('Locate');
    expect(actionButton(root, 'follow').textContent).toBe('Follow');
    expect(actionButton(root, 'orders').textContent).toBe('Orders');
    expect(actionButton(root, 'orders').disabled).toBe(false);
    expect(actionButton(root, 'clone').textContent).toBe('Clone');
    expect(actionButton(root, 'clone').disabled).toBe(false);
    expect(actionButton(root, 'sell').textContent).toBe('Sell');
    expect(actionButton(root, 'sell').disabled).toBe(false);
    expect(actionButton(root, 'close-actions').textContent).toBe('Close');

    // Route picker lists only routes of the truck mode.
    const routeSelect = byRole(root, 'route')[0];
    expect(routeSelect.tagName).toBe('SELECT');
    expect(routeSelect.children.map((option) => option.textContent)).toEqual([
      'No route',
      'Grain Run',
    ]);
    expect(routeSelect.children.map((option) => option.value)).toEqual(['', '7']);
    expect(routeSelect.value).toBe('7');
    expect(routeSelect.disabled).toBe(false);

    // Action buttons call the connected callbacks for the selected vehicle.
    actionButton(root, 'focus').click();
    actionButton(root, 'follow').click();
    actionButton(root, 'orders').click();
    actionButton(root, 'clone').click();
    actionButton(root, 'sell').click();
    expect(rec.calls.focus).toEqual([1, 1]);
    expect(rec.calls.follow).toEqual([1]);
    expect(rec.calls.orders).toEqual([[1, 7]]);
    expect(rec.calls.clone).toEqual([1]);
    expect(rec.calls.sell).toEqual([1]);
    expect(panel.getMessage()).toBeNull();

    // Route picker change assigns a route or clears it.
    byRole(root, 'route')[0].change('');
    expect(rec.calls.assign).toEqual([[1, null]]);
    byRole(root, 'route')[0].change('7');
    expect(rec.calls.assign).toEqual([
      [1, null],
      [1, 7],
    ]);

    // Close the actions drawer.
    actionButton(root, 'close-actions').click();
    expect(byClass(root, 'fleet-panel-actions').length).toBe(0);
    expect(panel.getSelectedId()).toBeNull();
    expect(rowById(root, 1).classList.contains('selected')).toBe(false);
    expect(rec.calls.focus).toEqual([1, 1]);

    // Selecting the train opens its actions, its unit counts and only train routes.
    rowById(root, 501).click();
    expect(rec.calls.focus).toEqual([1, 1, 501]);
    expect(one(root, 'fleet-panel-actions-title').textContent).toBe('Actions — Cargo Train');
    expect(one(root, 'fleet-panel-actions-summary').textContent).toBe(
      '🚆 Train · 4 units (3 wagons) · Driving · Rail Line · 12/102 Grain · $4,000 ($200/day)',
    );
    const trainRouteSelect = byRole(root, 'route')[0];
    expect(trainRouteSelect.children.map((option) => option.textContent)).toEqual([
      'No route',
      'Rail Line',
    ]);
    expect(trainRouteSelect.value).toBe('8');
    trainRouteSelect.change('8');
    expect(rec.calls.assign[2]).toEqual([501, 8]);

    // Truck without a route: Orders is disabled with a reason.
    rowById(root, 2).click();
    expect(rec.calls.focus).toEqual([1, 1, 501, 2]);
    expect(one(root, 'fleet-panel-actions-title').textContent).toBe('Actions — Bravo Truck');
    expect(actionButton(root, 'orders').disabled).toBe(true);
    expect(actionButton(root, 'orders').title).toBe('This vehicle has no route.');
    actionButton(root, 'orders').click();
    expect(rec.calls.orders).toEqual([[1, 7]]);
    expect(byRole(root, 'route')[0].value).toBe('');

    // Selecting the same row again focuses it again and keeps the actions open.
    rowById(root, 2).click();
    expect(rec.calls.focus).toEqual([1, 1, 501, 2, 2]);
    expect(byClass(root, 'fleet-panel-actions').length).toBe(1);

    // Unknown vehicle ids fail and keep the selection and its actions.
    expect(panel.selectVehicle(999)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown vehicle: 999.']);
    expect(one(root, 'fleet-panel-message').textContent).toBe('Unknown vehicle: 999.');
    expect(panel.getSelectedId()).toBe(2);
    expect(byClass(root, 'fleet-panel-actions').length).toBe(1);

    // Closing clears the error message too.
    panel.clearSelection();
    expect(panel.getSelectedId()).toBeNull();
    expect(panel.getMessage()).toBeNull();
    expect(byClass(root, 'fleet-panel-message').length).toBe(0);
  });

  test('mode tabs filter rows, keep all mode counts and clear hidden selections', () => {
    const fleet = makeFleet();
    const rec = recorder();
    const root = makeRoot();
    const panel = new FleetPanel(rec.actions);
    panel.mount(root);
    panel.update({ fleet });

    // Select the train, then switch to the Trucks tab.
    rowById(root, 501).click();
    expect(panel.getSelectedId()).toBe(501);
    const truckTab = byClass(root, 'fleet-panel-tab').find((tab) => tab.dataset.mode === 'truck')!;
    truckTab.click();
    expect(rec.calls.modes).toEqual(['truck']);
    expect(panel.getMode()).toBe('truck');
    expect(panel.getView()!.mode).toBe('truck');
    expect(byClass(root, 'fleet-panel-row').map((row) => row.dataset.vehicleId)).toEqual(['1', '2']);
    // Train selection is hidden by the filter, so it clears and the drawer closes.
    expect(panel.getSelectedId()).toBeNull();
    expect(byClass(root, 'fleet-panel-actions').length).toBe(0);

    // All mode counts stay visible and keep covering the whole fleet.
    expect(byClass(root, 'fleet-panel-mode').length).toBe(4);
    expect(modeItem(root, 'train').dataset.vehicles).toBe('1');
    expect(modeItem(root, 'train').dataset.units).toBe('4');
    expect(modeItem(root, 'boat').dataset.units).toBe('1');
    expect(modeItem(root, 'truck').textContent).toBe('🚚 Trucks: 2 vehicles · 2 units · 1 alert');
    expect(one(root, 'fleet-panel-totals').textContent).toBe('4 vehicles · 7 units · 1 alert');
    const tabs = byClass(root, 'fleet-panel-tab');
    expect(tabs.find((tab) => tab.dataset.mode === 'truck')!.classList.contains('active')).toBe(true);
    expect(tabs.find((tab) => tab.dataset.mode === 'all')!.classList.contains('active')).toBe(false);
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'All (4)',
      'Trucks (2)',
      'Trains (1)',
      'Planes (0)',
      'Boats (1)',
    ]);

    // Selecting a visible vehicle now works and shows truck routes.
    rowById(root, 1).click();
    expect(rec.calls.focus).toEqual([501, 1]);
    expect(byRole(root, 'route')[0].children.map((option) => option.textContent)).toEqual([
      'No route',
      'Grain Run',
    ]);

    // Switch to Trains tab through the DOM.
    byClass(root, 'fleet-panel-tab').find((tab) => tab.dataset.mode === 'train')!.click();
    expect(rec.calls.modes).toEqual(['truck', 'train']);
    expect(byClass(root, 'fleet-panel-row').map((row) => row.dataset.vehicleId)).toEqual(['501']);
    expect(panel.getSelectedId()).toBeNull();
    rowById(root, 501).click();
    expect(panel.getSelectedId()).toBe(501);
    expect(actionButton(root, 'orders').disabled).toBe(false);

    // Back to All through the DOM.
    byClass(root, 'fleet-panel-tab').find((tab) => tab.dataset.mode === 'all')!.click();
    expect(rec.calls.modes).toEqual(['truck', 'train', 'all']);
    expect(byClass(root, 'fleet-panel-row').length).toBe(4);
    // The train is still selected after returning to All.
    expect(panel.getSelectedId()).toBe(501);
    expect(one(root, 'fleet-panel-actions-title').textContent).toBe('Actions — Cargo Train');

    // Unknown mode fails and keeps the current mode; the same mode is a no-op.
    expect(panel.setMode('ship')).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown fleet mode: ship.']);
    expect(panel.getMode()).toBe('all');
    expect(panel.setMode('all')).toBe(true);
    expect(rec.calls.modes).toEqual(['truck', 'train', 'all']);

    // update() can set the mode and keeps a selection that is still visible.
    panel.update({ fleet, mode: 'train' });
    expect(panel.getMode()).toBe('train');
    expect(byClass(root, 'fleet-panel-row').map((row) => row.dataset.vehicleId)).toEqual(['501']);
    expect(panel.getSelectedId()).toBe(501);
    expect(one(root, 'fleet-panel-actions-title').textContent).toBe('Actions — Cargo Train');
    expect(rec.calls.focus).toEqual([501, 1, 501]);

    // A mode that hides the selected vehicle clears it and closes the drawer.
    panel.update({ fleet, mode: 'truck' });
    expect(byClass(root, 'fleet-panel-row').map((row) => row.dataset.vehicleId)).toEqual(['1', '2']);
    expect(panel.getSelectedId()).toBeNull();
    expect(byClass(root, 'fleet-panel-actions').length).toBe(0);

    panel.update({ fleet, mode: 'all', selectedId: 501 });
    expect(panel.getSelectedId()).toBe(501);
    expect(one(root, 'fleet-panel-actions-title').textContent).toBe('Actions — Cargo Train');
    // Update selection does not call the focus action.
    expect(rec.calls.focus).toEqual([501, 1, 501]);

    // update() with a new mode hides the selection; update() without a mode keeps it.
    panel.update({ fleet });
    expect(panel.getMode()).toBe('all');
    expect(panel.getSelectedId()).toBe(501);
    panel.update({ fleet, mode: 'truck' });
    expect(panel.getSelectedId()).toBeNull();
    expect(byClass(root, 'fleet-panel-actions').length).toBe(0);

    // A vehicle removed from the fleet clears the selection.
    panel.update({ fleet, mode: 'train', selectedId: 501 });
    expect(panel.getSelectedId()).toBe(501);
    const shorter = makeFleet();
    shorter.vehicles = shorter.vehicles.filter((vehicle) => vehicle.id !== 501);
    panel.update({ fleet: shorter, mode: 'train' });
    expect(panel.getSelectedId()).toBeNull();
    expect(byClass(root, 'fleet-panel-row').length).toBe(0);
    expect(one(root, 'fleet-panel-empty').textContent).toBe('No trains yet.');
  });

  test('shows action errors and keeps the selection, and disables actions for sold vehicles', () => {
    const fleet = makeFleet();
    fleet.vehicles.push(
      makeVehicle(9, 'Zulu Sold', 'truck', 'small_truck', [makeUnit(901, 'small_truck')], {
        status: 'sold',
        incomeTotal: 300,
        runningCostTotal: 100,
      }),
    );
    const rec = recorder();
    const root = makeRoot();
    const panel = new FleetPanel(rec.actions);
    panel.mount(root);
    panel.update({ fleet });

    // Sold vehicle: clone and sell are disabled, Orders is disabled too (no route).
    const soldRow = rowById(root, 9);
    expect(soldRow.classList.contains('sold')).toBe(true);
    expect(byClass(soldRow, 'fleet-panel-row-status')[0].textContent).toBe('Sold');
    soldRow.click();
    expect(panel.getSelectedId()).toBe(9);
    expect(actionButton(root, 'clone').disabled).toBe(true);
    expect(actionButton(root, 'clone').title).toBe('The vehicle is sold.');
    expect(actionButton(root, 'sell').disabled).toBe(true);
    expect(actionButton(root, 'sell').title).toBe('The vehicle is sold.');
    expect(actionButton(root, 'orders').disabled).toBe(true);
    actionButton(root, 'clone').click();
    actionButton(root, 'sell').click();
    expect(rec.calls.clone).toEqual([]);
    expect(rec.calls.sell).toEqual([]);
    expect(panel.cloneSelected()).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['The vehicle is sold.']);
    expect(panel.sellSelected()).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['The vehicle is sold.']);

    // Action refusals show the action error text and keep the selection open.
    rowById(root, 1).click();
    rec.outcomes.sell = { ok: false, error: 'Vehicle must be at a depot to sell.' };
    actionButton(root, 'sell').click();
    expect(panel.getMessage()!.errors).toEqual(['Vehicle must be at a depot to sell.']);
    expect(one(root, 'fleet-panel-message').dataset.kind).toBe('error');
    expect(one(root, 'fleet-panel-actions-title').textContent).toBe('Actions — Alpha Truck');

    // Refusal without text uses the fallback message.
    rec.outcomes.clone = { ok: false };
    expect(panel.cloneSelected()).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Clone failed.']);

    // Throwing actions show the thrown message.
    rec.outcomes.follow = undefined;
    const throwing = recorder();
    throwing.actions.onFollowVehicle = () => {
      throw new Error('Camera busy.');
    };
    throwing.actions.onOpenOrders = () => {
      throw new Error('No route orders.');
    };
    const throwRoot = makeRoot();
    const throwPanel = new FleetPanel(throwing.actions);
    throwPanel.mount(throwRoot);
    throwPanel.update({ fleet });
    rowById(throwRoot, 1).click();
    actionButton(throwRoot, 'follow').click();
    expect(throwPanel.getMessage()!.errors).toEqual(['Camera busy.']);
    actionButton(throwRoot, 'orders').click();
    expect(throwPanel.getMessage()!.errors).toEqual(['No route orders.']);
    expect(throwPanel.getSelectedId()).toBe(1);

    // Focus refusal still selects the vehicle and opens its actions, then shows the error.
    rec.outcomes.focus = { ok: false, error: 'Camera is off.' };
    panel.clearSelection();
    expect(panel.selectVehicle(1)).toBe(false);
    expect(rec.calls.focus).toContain(1);
    expect(panel.getMessage()!.errors).toEqual(['Camera is off.']);
    expect(panel.getSelectedId()).toBe(1);
    expect(byClass(root, 'fleet-panel-actions').length).toBe(1);
    rec.outcomes.focus = undefined;

    // Route validation before any action call.
    const assignCallsBefore = rec.calls.assign.length;
    expect(panel.assignRoute(999)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Unknown route: 999.']);
    expect(panel.assignRoute(8)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Route 8 is not a truck route.']);
    expect(panel.assignRoute('abc')).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Route id must be a positive integer or null.']);
    expect(panel.assignRoute(0)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Route id must be a positive integer or null.']);
    expect(panel.assignRoute(7.5)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Route id must be a positive integer or null.']);
    expect(rec.calls.assign.length).toBe(assignCallsBefore);

    // Route action refusal shows its error text.
    rec.outcomes.assign = { ok: false, error: 'Route is locked.' };
    expect(panel.assignRoute(7)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Route is locked.']);
    expect(rec.calls.assign[assignCallsBefore]).toEqual([1, 7]);
    rec.outcomes.assign = undefined;
    expect(panel.assignRoute(null)).toBe(true);
    expect(rec.calls.assign[rec.calls.assign.length - 1]).toEqual([1, null]);
    expect(panel.getMessage()).toBeNull();

    // Train route checks use the train mode.
    rowById(root, 501).click();
    expect(panel.assignRoute(7)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Route 7 is not a train route.']);
    expect(panel.assignRoute(8)).toBe(true);
    expect(rec.calls.assign[rec.calls.assign.length - 1]).toEqual([501, 8]);

    // Boat with no boat routes: picker disabled, clearing the route is still allowed.
    rowById(root, 601).click();
    expect(byRole(root, 'route')[0].disabled).toBe(true);
    expect(byRole(root, 'route')[0].children.map((option) => option.textContent)).toEqual([
      'No route',
    ]);
    expect(panel.assignRoute(null)).toBe(true);
    expect(rec.calls.assign[rec.calls.assign.length - 1]).toEqual([601, null]);

    // With no selection every action is refused.
    panel.clearSelection();
    expect(panel.focusSelected()).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Select a vehicle first.']);
    expect(panel.followSelected()).toBe(false);
    expect(panel.openOrdersSelected()).toBe(false);
    expect(panel.cloneSelected()).toBe(false);
    expect(panel.sellSelected()).toBe(false);
    expect(panel.assignRoute(7)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['Select a vehicle first.']);
  });

  test('handles missing action callbacks, mode callback errors and mount life cycle', () => {
    const fleet = makeFleet();
    const root = makeRoot();
    const panel = new FleetPanel();
    panel.mount(root);
    panel.update({ fleet });

    // Selecting without a focus callback still selects and opens actions.
    rowById(root, 1).click();
    expect(panel.getMessage()).toBeNull();
    expect(panel.getSelectedId()).toBe(1);
    expect(byClass(root, 'fleet-panel-actions').length).toBe(1);

    // Every action needs its callback and says so when it is missing.
    actionButton(root, 'focus').click();
    expect(panel.getMessage()!.errors).toEqual(['No focus action is connected.']);
    actionButton(root, 'follow').click();
    expect(panel.getMessage()!.errors).toEqual(['No follow action is connected.']);
    actionButton(root, 'orders').click();
    expect(panel.getMessage()!.errors).toEqual(['No orders action is connected.']);
    actionButton(root, 'clone').click();
    expect(panel.getMessage()!.errors).toEqual(['No clone action is connected.']);
    actionButton(root, 'sell').click();
    expect(panel.getMessage()!.errors).toEqual(['No sell action is connected.']);
    expect(panel.assignRoute(7)).toBe(false);
    expect(panel.getMessage()!.errors).toEqual(['No assign route action is connected.']);
    expect(panel.getSelectedId()).toBe(1);
    expect(byClass(root, 'fleet-panel-actions').length).toBe(1);

    // Mode callback errors are shown.
    const blockedRoot = makeRoot();
    const blocked = new FleetPanel({
      onModeChange: () => {
        throw new Error('Mode blocked.');
      },
    });
    blocked.mount(blockedRoot);
    blocked.update({ fleet });
    expect(blocked.setMode('truck')).toBe(false);
    expect(blocked.getMessage()!.errors).toEqual(['Mode blocked.']);
    expect(blocked.getMode()).toBe('truck');
    expect(byClass(blockedRoot, 'fleet-panel-row').length).toBe(2);

    // Mounting on the same root keeps one listener.
    const rec = recorder();
    const liveRoot = makeRoot();
    const live = new FleetPanel(rec.actions);
    live.mount(liveRoot);
    live.update({ fleet });
    live.mount(liveRoot);
    rowById(liveRoot, 1).click();
    expect(rec.calls.focus).toEqual([1]);

    // Mounting on a new root clears the old root and moves the listeners.
    const secondRoot = makeRoot();
    live.mount(secondRoot);
    expect(liveRoot.children.length).toBe(0);
    rowById(secondRoot, 2).click();
    expect(rec.calls.focus).toEqual([1, 2]);
    expect(byClass(liveRoot, 'fleet-panel-row').length).toBe(0);

    // Unmount clears the root; a later mount renders the last fleet data again.
    live.unmount();
    expect(secondRoot.children.length).toBe(0);
    const thirdRoot = makeRoot();
    live.mount(thirdRoot);
    expect(byClass(thirdRoot, 'fleet-panel-row').length).toBe(4);
    rowById(thirdRoot, 1).click();
    expect(rec.calls.focus).toEqual([1, 2, 1]);

    // A fresh panel has no view and no fleet until update().
    const fresh = new FleetPanel();
    expect(fresh.getView()).toBeNull();
    expect(fresh.getMessage()).toBeNull();
    expect(fresh.getSelectedId()).toBeNull();
    expect(fresh.getMode()).toBe('all');
    expect(fresh.selectVehicle(1)).toBe(false);
    expect(fresh.getMessage()!.errors).toEqual(['Fleet panel has no fleet.']);

    // Bad inputs are rejected.
    expect(() => panel.mount(null as unknown as HTMLElement)).toThrow(
      'Fleet panel needs a root element.',
    );
    expect(() => panel.update(null as unknown as FleetPanelInput)).toThrow(
      'Fleet panel needs a fleet state with vehicles, routes and groups.',
    );
    expect(() =>
      panel.update({ fleet, mode: 'ship' as unknown as FleetPanelMode }),
    ).toThrow('Unknown fleet mode: ship.');
    expect(() =>
      panel.update({ fleet, selectedId: 'x' as unknown as number }),
    ).toThrow('Selected vehicle id must be a number or null.');
  });
});
