import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { BoatVehicleType, PlaneVehicleType, VehicleType } from '../../../src/data/vehicles/types';
import { SETTINGS } from '../../../src/data/settings';
import { FLEET_VEHICLE_REGISTRY } from '../../../src/sim/fleet/actions';
import type {
  CargoLot,
  Stop,
  TransportKind,
  VehicleState,
  VehicleUnit,
} from '../../../src/sim/fleet/types';
import type { Route, RouteGroup, RouteOrder } from '../../../src/sim/routes/types';
import {
  ledgerTotals,
  recordBuildExpense,
  recordDeliveryIncome,
  recordOtherExpense,
  recordOtherIncome,
  recordRunningCost,
  recordServiceExpense,
  recordUpgradeExpense,
  recordVehiclePurchase,
} from '../../../src/sim/economy/ledger';
import type { GameState, LedgerEntry } from '../../../src/sim/types';
import {
  HUB_RADIUS_TILES,
  ORDER_LOAD_LABELS,
  RouteFinanceManager,
  aggregateRouteFinance,
  buildRouteManagerView,
  getRouteManagerTickKey,
  type RouteManagerSource,
} from '../../../src/sim/routes/manager';
import {
  RouteFinancePanel,
  createRouteFinancePanel,
  formatSignedMoney,
} from '../../../src/ui/panels/routeFinance';
import { createVehicleRegistry } from '../../../src/sim/unlocks/registry';

// --- Synthetic plane and boat types (the default registry holds trucks and rail) ---

const testPlane: PlaneVehicleType = {
  id: 'sky_test',
  name: 'Sky Test',
  description: 'Synthetic feeder aircraft for route manager tests.',
  transport: 'plane',
  vehicleClass: 'feeder',
  era: 2,
  introYear: 2000,
  purchaseCost: 12_000,
  runningCostPerDay: 7,
  reliability: 0.86,
  capacity: 12,
  speedTilesPerSec: 3.5,
  range: 32,
  minAirport: 'airstrip',
  cargoClasses: ['general', 'mail', 'chilled', 'heavy'],
  primaryColor: 0x4f7fc4,
  secondaryColor: 0xf4f0df,
  unlock: { starter: false, year: 2000, milestones: [], contract: null },
};

const testBoat: BoatVehicleType = {
  id: 'barge_test',
  name: 'Barge Test',
  description: 'Synthetic river barge for route manager tests.',
  transport: 'boat',
  vehicleClass: 'barge',
  era: 1,
  introYear: 2000,
  purchaseCost: 9_000,
  runningCostPerDay: 4.5,
  reliability: 0.87,
  capacity: 30,
  speedTilesPerSec: 1.8,
  draft: 0,
  cargoClasses: ['bulk', 'general'],
  primaryColor: 0x8a5a36,
  secondaryColor: 0xf4f0df,
  unlock: { starter: false, year: 2000, milestones: [], contract: null },
};

const REGISTRY = createVehicleRegistry([
  ...FLEET_VEHICLE_REGISTRY.types,
  testPlane,
  testBoat,
]);

function typeOf(id: string): VehicleType {
  const type = REGISTRY.byId.get(id);
  if (!type) throw new Error(`Missing test type ${id}`);
  return type;
}

const SMALL_TRUCK_CAPACITY = typeOf('small_truck').transport === 'truck' ? typeOf('small_truck').capacity : 0;
const OPEN_WAGON_CAPACITY = typeOf('open_wagon').transport === 'train' ? (typeOf('open_wagon') as { capacity: number }).capacity : 0;
const VAN_WAGON_CAPACITY = typeOf('van_wagon').transport === 'train' ? (typeOf('van_wagon') as { capacity: number }).capacity : 0;

// --- Fixture helpers ---

function makeOrder(
  id: number,
  stopId: number,
  x: number,
  y: number,
  extra: Partial<RouteOrder> = {},
): RouteOrder {
  return {
    id,
    stopId,
    tile: { x, y },
    load: 'load',
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
    ...extra,
  };
}

function makeStop(id: number, kind: Stop['kind'], name: string, x: number, y: number): Stop {
  return {
    id,
    kind,
    name,
    tile: { x, y },
    orientation: 0,
    tiles: [{ x, y }],
    bays: 1,
    industryId: null,
  };
}

function makeRoute(
  id: number,
  name: string,
  transport: TransportKind,
  orders: RouteOrder[],
  groupId: number | null = null,
): Route {
  return { id, name, transport, orders, groupId };
}

function makeUnit(
  id: number,
  typeId: string,
  cargo: { typeId: string; amount: number } | null = null,
): VehicleUnit {
  return { id, typeId, condition: 1, mileage: 0, ageTicks: 100, cargo };
}

interface VehicleOpts {
  routeId?: number | null;
  groupId?: number | null;
  status?: VehicleState['status'];
  currentOrder?: number;
  incomeTotal?: number;
  runningCostTotal?: number;
}

function makeVehicle(
  id: number,
  name: string,
  transport: TransportKind,
  typeId: string,
  units: VehicleUnit[],
  opts: VehicleOpts = {},
): VehicleState {
  return {
    id,
    name,
    transport,
    typeId,
    units,
    routeId: opts.routeId ?? null,
    groupId: opts.groupId ?? null,
    tile: { x: 0, y: 0 },
    lastDir: { dx: 0, dy: 0 },
    currentOrder: opts.currentOrder ?? (opts.routeId === null || opts.routeId === undefined ? -1 : 0),
    path: [],
    pathIndex: 0,
    progress: 0,
    status: opts.status ?? 'idle',
    dwellTicks: 0,
    dwellReason: null,
    alert: null,
    tripDistance: 0,
    tripTicks: 0,
    ticksActive: 200,
    trips: 0,
    incomeTotal: opts.incomeTotal ?? 0,
    runningCostTotal: opts.runningCostTotal ?? 0,
  };
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

interface Fixture {
  source: RouteManagerSource;
  ledgerState: { day: number; tickInDay: number; nextId: number; money: number; ledger: LedgerEntry[] };
  routes: Route[];
  vehicles: VehicleState[];
  stops: Stop[];
  groups: RouteGroup[];
  cargoLots: CargoLot[];
}

function makeFixture(): Fixture {
  const stops: Stop[] = [
    makeStop(101, 'truck_stop', 'Town Yard', 1, 1),
    makeStop(102, 'truck_stop', 'Farm Stop', 4, 1),
    makeStop(201, 'rail_station', 'Town Rail', 2, 1),
    makeStop(202, 'dock', 'Harbour Dock', 14, 10),
    makeStop(301, 'airport', 'Harbour Air', 16, 12),
  ];

  const sharedOrders: RouteOrder[] = [
    makeOrder(351, 101, 1, 1, { load: 'full' }),
    makeOrder(352, 102, 4, 1, { load: 'noLoad' }),
  ];
  const groups: RouteGroup[] = [
    { id: 10, name: 'Global Chain', routeIds: [1, 2, 3, 4], vehicleIds: [], sharedOrders: null, color: null },
    { id: 11, name: 'Truck Direct', routeIds: [], vehicleIds: [401], sharedOrders: null, color: 0x336699 },
    { id: 14, name: 'Shared Local', routeIds: [5], vehicleIds: [], sharedOrders: sharedOrders, color: null },
  ];

  const routes: Route[] = [
    makeRoute(1, 'Grain Line', 'truck', [
      makeOrder(301, 101, 1, 1),
      makeOrder(302, 102, 4, 1, { load: 'full' }),
    ], 10),
    makeRoute(2, 'Ore Rail', 'train', [
      makeOrder(311, 201, 2, 1, { load: 'skip' }),
      makeOrder(312, 202, 14, 10, { load: 'transfer', cargoId: 'grain', status: 'ghost', ghostTicks: 5 }),
    ], 10),
    makeRoute(3, 'Island Ferry', 'boat', [makeOrder(321, 202, 14, 10)], 10),
    makeRoute(4, 'Sky Hop', 'plane', [
      makeOrder(331, 301, 16, 12, { load: 'wait', waitTicks: 15 }),
      makeOrder(332, 999, 20, 14, { status: 'invalid' }),
    ], 10),
    makeRoute(5, 'Shared Shuttle', 'truck', [
      makeOrder(341, 101, 1, 1),
      makeOrder(342, 102, 4, 1),
    ], 14),
  ];

  const vehicles: VehicleState[] = [
    makeVehicle(401, 'Truck A', 'truck', 'small_truck', [
      makeUnit(4010, 'small_truck', { typeId: 'grain', amount: 4 }),
    ], { routeId: 1, status: 'driving', incomeTotal: 120, runningCostTotal: 40 }),
    makeVehicle(402, 'Truck B', 'truck', 'small_truck', [makeUnit(4020, 'small_truck')], {
      routeId: 1,
      status: 'idle',
    }),
    makeVehicle(403, 'Train C', 'train', 'yard_shunter', [
      makeUnit(4030, 'yard_shunter'),
      makeUnit(4031, 'open_wagon', { typeId: 'grain', amount: 10 }),
      makeUnit(4032, 'van_wagon'),
    ], { routeId: 2, status: 'driving', incomeTotal: 2500, runningCostTotal: 320 }),
    makeVehicle(404, 'Boat D', 'boat', 'barge_test', [
      makeUnit(4040, 'barge_test', { typeId: 'coal', amount: 20 }),
    ], { routeId: 3, status: 'driving', incomeTotal: 800, runningCostTotal: 150 }),
    makeVehicle(405, 'Plane E', 'plane', 'sky_test', [
      makeUnit(4050, 'sky_test', { typeId: 'mail', amount: 3 }),
    ], { routeId: 4, status: 'dwelling', incomeTotal: 1600, runningCostTotal: 95 }),
    makeVehicle(406, 'Loose Truck', 'truck', 'small_truck', [makeUnit(4060, 'small_truck')], {
      routeId: null,
      status: 'idle',
    }),
  ];

  const cargoLots: CargoLot[] = [
    { id: 701, cargoId: 'grain', amount: 7, ageTicks: 4, sourceId: null, stopId: 101, ownerCompanyId: null },
    { id: 702, cargoId: 'grain', amount: 3, ageTicks: 2, sourceId: null, stopId: 102, ownerCompanyId: null },
    { id: 703, cargoId: 'mail', amount: 5, ageTicks: 1, sourceId: null, stopId: 202, ownerCompanyId: null },
    { id: 704, cargoId: 'grain', amount: 9, ageTicks: 1, sourceId: null, stopId: null, ownerCompanyId: null },
  ];

  const ledgerState = { day: 5, tickInDay: 3, nextId: 900, money: 50_000, ledger: [] as LedgerEntry[] };
  const game = ledgerState as unknown as GameState;

  // Ledger lines cover every transport kind, purchases, running costs, services and upgrades.
  recordDeliveryIncome(game, { amount: 1000.5, refId: 401, note: 'Grain run' });
  recordRunningCost(game, { amount: 200.25, refId: 401 });
  recordRunningCost(game, { amount: 50, refId: 402 });
  recordVehiclePurchase(game, { amount: 3000, refId: 403 });
  recordDeliveryIncome(game, { amount: 2500, refId: 403, note: 'Ore delivery' });
  recordServiceExpense(game, { amount: 120.5, refId: 403 });
  recordDeliveryIncome(game, { amount: 800, refId: 404 });
  recordRunningCost(game, { amount: 150, refId: 404 });
  recordDeliveryIncome(game, { amount: 1600, refId: 405 });
  recordUpgradeExpense(game, { amount: 95.25, refId: 405 });
  // Unassigned lines: road build, other cost with no ref, vehicle with no route, unknown ref.
  recordBuildExpense(game, { kind: 'road', amount: 500 });
  recordOtherExpense(game, { amount: 300 });
  recordOtherIncome(game, { amount: 25, refId: 406 });
  recordOtherExpense(game, { amount: 10, refId: 9999 });

  const source: RouteManagerSource = {
    day: ledgerState.day,
    tickInDay: ledgerState.tickInDay,
    vehicles,
    routes,
    groups,
    ledger: ledgerState.ledger,
    stops,
    cargoLots,
    registry: REGISTRY,
  };
  return { source, ledgerState, routes, vehicles, stops, groups, cargoLots };
}

function routeView(fixture: Fixture, routeId: number) {
  const view = buildRouteManagerView(fixture.source);
  const route = view.routes.find((entry) => entry.routeId === routeId);
  if (!route) throw new Error(`Missing route ${routeId}`);
  return route;
}

// --- Minimal fake DOM for the route finance panel ---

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
  target: FakeElement | null;
}

class FakeElement {
  parentElement: FakeElement | null = null;
  className = '';
  textContent = '';
  title = '';
  type = '';
  disabled = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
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
      node.parentElement = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    if (nodes.length > 0) this.append(...nodes);
  }

  dispatchEvent(raw: { type: string }): FakeEvent {
    const event: FakeEvent = { type: raw.type, target: this };
    let node: FakeElement | null = this;
    while (node) {
      for (const listener of [...node.listeners]) {
        if (listener.type === event.type) listener.fn(event);
      }
      node = node.parentElement;
    }
    return event;
  }

  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click' });
  }

  querySelectorAll(selector: string): FakeElement[] {
    const name = selector.startsWith('.') ? selector.slice(1) : selector;
    const out: FakeElement[] = [];
    const walk = (parent: FakeElement): void => {
      for (const child of parent.children) {
        if (child.classList.contains(name)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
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

function fakeRoot(): FakeElement {
  return new FakeDocument().createElement('div');
}

function allElements(root: FakeElement): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (node: FakeElement): void => {
    out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

function byClass(root: FakeElement, className: string): FakeElement[] {
  return allElements(root).filter((node) => node.classList.contains(className));
}

function oneByClass(root: FakeElement, className: string): FakeElement {
  const found = byClass(root, className);
  expect(found.length).toBe(1);
  return found[0];
}

// --- Tests ---

describe('FLT-008 route manager and route P&L', () => {
  test('shows stops, vehicles, cargo, income, cost and profit per route for every transport kind', () => {
    const fixture = makeFixture();
    const view = buildRouteManagerView(fixture.source);
    expect(view.tickKey).toBe('5:3');
    expect(view.elapsedTicks).toBe(5 * SETTINGS.ticksPerDay + 3);
    expect(view.routes.map((route) => route.routeId)).toEqual([1, 2, 3, 4, 5]);
    expect(new Set(view.routes.map((route) => route.transport))).toEqual(
      new Set(['truck', 'train', 'boat', 'plane']),
    );

    const route1 = routeView(fixture, 1);
    expect(route1.name).toBe('Grain Line');
    expect(route1.transportLabel).toBe('Truck');
    expect(route1.groupName).toBe('Global Chain');
    expect(route1.sharesOrders).toBe(false);
    expect(route1.orderCount).toBe(2);
    expect(route1.stops.map((stop) => stop.stopId)).toEqual([101, 102]);
    expect(route1.stops[0].name).toBe('Town Yard');
    expect(route1.stops[0].kind).toBe('truck_stop');
    expect(route1.stops[0].kindLabel).toBe('Truck stop');
    expect(ORDER_LOAD_LABELS.noUnload).toBe('No unload');
    expect(ORDER_LOAD_LABELS.skipAlways).toBe('Skip always');
    expect(route1.stops[0].loadLabel).toBe('Load if available');
    expect(route1.stops[0].cargoWaiting).toBe(7);
    expect(route1.stops[1].loadLabel).toBe('Full load');
    expect(route1.stops[1].cargoWaiting).toBe(3);
    expect(route1.cargoWaiting).toBe(10);
    expect(route1.stops[0].hubId).toBe('hub:101');
    expect(route1.stops[0].hubName).toBe('Town Yard + Farm Stop + Town Rail');
    expect(route1.stops[0].hubKinds).toEqual(['truck', 'train']);
    expect(route1.hubIds).toEqual(['hub:101']);

    expect(route1.vehicleCount).toBe(2);
    expect(route1.vehicles.map((vehicle) => vehicle.vehicleId)).toEqual([401, 402]);
    expect(route1.vehicles[0].name).toBe('Truck A');
    expect(route1.vehicles[0].cargoAmount).toBe(4);
    expect(route1.vehicles[0].cargoKinds).toEqual(['grain']);
    expect(route1.vehicles[1].cargoAmount).toBe(0);
    expect(route1.unitCount).toBe(2);
    expect(route1.capacity).toBe(SMALL_TRUCK_CAPACITY * 2);
    expect(route1.cargoAmount).toBe(4);
    expect(route1.loadFactor).toBeCloseTo(4 / (SMALL_TRUCK_CAPACITY * 2), 6);
    expect(route1.loadPercent).toBe(Math.round((4 / (SMALL_TRUCK_CAPACITY * 2)) * 100));
    expect(route1.income).toBe(1000.5);
    expect(route1.cost).toBe(250.25);
    expect(route1.profit).toBe(750.25);
    expect(route1.incomeEntries).toBe(1);
    expect(route1.costEntries).toBe(2);
    expect(route1.profitPerDay).toBe(roundCents((750.25 * SETTINGS.ticksPerDay) / 103));

    // Train route: loco + wagons, ghost transfer order, hub at both stops.
    const route2 = routeView(fixture, 2);
    expect(route2.transportLabel).toBe('Train');
    expect(route2.stops[0].loadLabel).toBe('Skip when full or empty');
    expect(route2.stops[1].loadLabel).toBe('Transfer');
    expect(route2.stops[1].status).toBe('ghost');
    expect(route2.stops[1].statusLabel).toBe('Ghost');
    expect(route2.hubIds.sort()).toEqual(['hub:101', 'hub:202']);
    expect(route2.unitCount).toBe(3);
    expect(route2.capacity).toBe(OPEN_WAGON_CAPACITY + VAN_WAGON_CAPACITY);
    expect(route2.cargoAmount).toBe(10);
    expect(route2.vehicles[0].transport).toBe('train');
    expect(route2.income).toBe(2500);
    expect(route2.cost).toBe(3120.5);
    expect(route2.profit).toBe(-620.5);

    // Boat and plane routes use the registry capacities for their modes.
    const route3 = routeView(fixture, 3);
    expect(route3.transportLabel).toBe('Boat');
    expect(route3.capacity).toBe(30);
    expect(route3.cargoAmount).toBe(20);
    expect(route3.loadPercent).toBe(67);
    expect(route3.income).toBe(800);
    expect(route3.cost).toBe(150);
    expect(route3.profit).toBe(650);
    expect(route3.stops[0].hubName).toBe('Harbour Dock + Harbour Air');
    expect(route3.stops[0].hubKinds).toEqual(['train', 'plane', 'boat']);

    const route4 = routeView(fixture, 4);
    expect(route4.transportLabel).toBe('Plane');
    expect(route4.stops[0].loadLabel).toBe('Wait');
    expect(route4.stops[1].stopId).toBe(999);
    expect(route4.stops[1].name).toBe('Stop 999');
    expect(route4.stops[1].kind).toBe('unknown');
    expect(route4.stops[1].kindLabel).toBe('Unknown stop');
    expect(route4.stops[1].statusLabel).toBe('Invalid');
    expect(route4.stops[1].hubId).toBeNull();
    expect(route4.capacity).toBe(12);
    expect(route4.cargoAmount).toBe(3);
    expect(route4.income).toBe(1600);
    expect(route4.cost).toBe(95.25);
    expect(route4.profit).toBe(1504.75);
    expect(route4.hubIds).toEqual(['hub:202']);

    // Group shared orders replace the route's own orders for stops.
    const route5 = routeView(fixture, 5);
    expect(route5.name).toBe('Shared Shuttle');
    expect(route5.groupName).toBe('Shared Local');
    expect(route5.sharesOrders).toBe(true);
    expect(route5.orderCount).toBe(2);
    expect(route5.stops.map((stop) => stop.stopId)).toEqual([101, 102]);
    expect(route5.stops[0].load).toBe('full');
    expect(route5.stops[1].load).toBe('noLoad');
  });

  test('includes zero-truck routes with zero P&L and keeps hubs and chains across modes', () => {
    const fixture = makeFixture();
    const view = buildRouteManagerView(fixture.source);
    const empty = view.routes.find((route) => route.routeId === 5)!;
    expect(empty.vehicleCount).toBe(0);
    expect(empty.vehicles).toEqual([]);
    expect(empty.unitCount).toBe(0);
    expect(empty.capacity).toBe(0);
    expect(empty.cargoAmount).toBe(0);
    expect(empty.loadFactor).toBe(0);
    expect(empty.loadPercent).toBe(0);
    expect(empty.income).toBe(0);
    expect(empty.cost).toBe(0);
    expect(empty.profit).toBe(0);
    expect(empty.profitPerDay).toBe(0);
    expect(empty.incomeEntries).toBe(0);
    expect(empty.costEntries).toBe(0);
    expect(empty.stops).toHaveLength(2);

    // Hubs: different stop kinds within 4 tiles merge; membership comes from stop positions.
    expect(HUB_RADIUS_TILES).toBe(4);
    expect(view.hubs.map((hub) => hub.hubId)).toEqual(['hub:101', 'hub:202']);
    const hub101 = view.hubs[0];
    expect(hub101.stopIds).toEqual([101, 102, 201]);
    expect(hub101.kinds).toEqual(['truck_stop', 'rail_station']);
    expect(hub101.routeIds).toEqual([1, 2, 5]);
    expect(hub101.transportKinds).toEqual(['truck', 'train']);
    const hub202 = view.hubs[1];
    expect(hub202.stopIds).toEqual([202, 301]);
    expect(hub202.stopNames).toEqual(['Harbour Dock', 'Harbour Air']);
    expect(hub202.kinds).toEqual(['dock', 'airport']);
    expect(hub202.routeIds).toEqual([2, 3, 4]);
    expect(hub202.transportKinds).toEqual(['train', 'plane', 'boat']);

    // Chain P&L by group: truck + train + boat + plane under one group.
    const chain = view.groups.find((group) => group.groupId === 10)!;
    expect(chain.name).toBe('Global Chain');
    expect(chain.routeIds).toEqual([1, 2, 3, 4]);
    expect(chain.transportKinds).toEqual(['truck', 'train', 'plane', 'boat']);
    expect(chain.vehicleIds).toEqual([401, 402, 403, 404, 405]);
    expect(chain.vehicleCount).toBe(5);
    expect(chain.unitCount).toBe(2 + 3 + 1 + 1);
    expect(chain.capacity).toBe(SMALL_TRUCK_CAPACITY * 2 + OPEN_WAGON_CAPACITY + VAN_WAGON_CAPACITY + 30 + 12);
    expect(chain.cargoAmount).toBe(4 + 10 + 20 + 3);
    expect(chain.income).toBe(5900.5);
    expect(chain.cost).toBe(3616);
    expect(chain.profit).toBe(2284.5);
    expect(chain.profitPerDay).toBe(roundCents((2284.5 * SETTINGS.ticksPerDay) / 103));

    // A group holding a vehicle directly counts that vehicle's ledger lines and kind only.
    const direct = view.groups.find((group) => group.groupId === 11)!;
    expect(direct.name).toBe('Truck Direct');
    expect(direct.vehicleIds).toEqual([401]);
    expect(direct.routeIds).toEqual([]);
    expect(direct.transportKinds).toEqual(['truck']);
    expect(direct.income).toBe(1000.5);
    expect(direct.cost).toBe(200.25);
    expect(direct.profit).toBe(800.25);

    // A zero-vehicle shared group has zero chain P&L.
    const shared = view.groups.find((group) => group.groupId === 14)!;
    expect(shared.vehicleIds).toEqual([]);
    expect(shared.routeIds).toEqual([5]);
    expect(shared.income).toBe(0);
    expect(shared.cost).toBe(0);
    expect(shared.profit).toBe(0);

    // A route with no stops and no vehicles still appears with zero numbers.
    const bare = buildRouteManagerView({
      day: 0,
      tickInDay: 0,
      vehicles: [],
      routes: [makeRoute(90, 'Bare Route', 'truck', [])],
      ledger: [],
      registry: REGISTRY,
    });
    expect(bare.routes).toHaveLength(1);
    expect(bare.routes[0].stops).toEqual([]);
    expect(bare.routes[0].vehicles).toEqual([]);
    expect(bare.routes[0].profit).toBe(0);
    expect(bare.routes[0].profitPerDay).toBe(0);
    expect(bare.totals).toEqual({ income: 0, cost: 0, profit: 0 });
    expect(bare.reconciliation.balanced).toBe(true);
    expect(bare.hubs).toEqual([]);
    expect(bare.groups).toEqual([]);
  });

  test('P&L totals plus unassigned lines match ledger totals for every entry', () => {
    const fixture = makeFixture();
    const view = buildRouteManagerView(fixture.source);
    const rec = view.reconciliation;
    expect(view.totals).toEqual({ income: 5900.5, cost: 3616, profit: 2284.5 });
    expect(rec.routes).toEqual(view.totals);
    expect(rec.unassigned).toEqual({ income: 25, cost: 810, profit: -785, entryCount: 4 });
    expect(rec.ledger).toEqual({ income: 5925.5, cost: 4426, net: 1499.5, count: 14 });
    expect(rec.balanced).toBe(true);
    expect(rec.difference).toEqual({ income: 0, cost: 0, profit: 0 });

    // The aggregated ledger helper agrees with the manager's ledger totals.
    const totals = ledgerTotals(fixture.ledgerState.ledger);
    expect(totals.income).toBe(rec.ledger.income);
    expect(totals.expenses).toBe(rec.ledger.cost);
    expect(totals.net).toBe(rec.ledger.net);
    expect(totals.count).toBe(rec.ledger.count);

    // Sum of route profits plus unassigned profit equals the ledger net.
    const routeProfit = view.routes.reduce((sum, route) => sum + route.profit, 0);
    expect(roundCents(routeProfit + rec.unassigned.profit)).toBe(totals.net);
    expect(roundCents(view.routes.reduce((sum, route) => sum + route.income, 0))).toBe(rec.routes.income);
    expect(roundCents(view.routes.reduce((sum, route) => sum + route.cost, 0))).toBe(rec.routes.cost);

    // Every ledger entry is counted once: route entry counts plus unassigned count.
    const routeEntries = view.routes.reduce((sum, route) => sum + route.incomeEntries + route.costEntries, 0);
    expect(routeEntries + rec.unassigned.entryCount).toBe(fixture.ledgerState.ledger.length);

    // Fractional costs still reconcile to the cent.
    const fractional = makeFixture();
    fractional.ledgerState.ledger.push({
      id: fractional.ledgerState.nextId++,
      day: fractional.ledgerState.day,
      category: 'running_cost',
      amount: -0.1,
      refId: 401,
      note: 'tiny cost',
    });
    fractional.ledgerState.ledger.push({
      id: fractional.ledgerState.nextId++,
      day: fractional.ledgerState.day,
      category: 'running_cost',
      amount: -0.2,
      refId: 401,
      note: 'tiny cost 2',
    });
    const fractionalView = buildRouteManagerView(fractional.source);
    expect(fractionalView.reconciliation.balanced).toBe(true);
    expect(fractionalView.routes[0].cost).toBe(250.55);
    expect(fractionalView.routes[0].profit).toBe(749.95);
  });

  test('manager aggregates once per tick and refreshes on the next tick or on demand', () => {
    const fixture = makeFixture();
    const manager = new RouteFinanceManager();
    expect(manager.getView()).toBeNull();
    expect(manager.getTickKey()).toBeNull();
    expect(manager.aggregationCount).toBe(0);
    expect(getRouteManagerTickKey(fixture.source)).toBe('5:3');

    const first = manager.update(fixture.source);
    expect(manager.aggregationCount).toBe(1);
    expect(manager.getTickKey()).toBe('5:3');
    expect(manager.getView()).toBe(first);

    // Many calls in the same tick return the same cached view without aggregating again.
    for (let i = 0; i < 10; i++) {
      const again = manager.update(fixture.source);
      expect(again).toBe(first);
    }
    expect(manager.aggregationCount).toBe(1);

    // Changes in the same tick are not aggregated until the next tick.
    recordDeliveryIncome(fixture.ledgerState as unknown as GameState, {
      amount: 400,
      refId: 401,
      note: 'Late same-tick delivery',
    });
    fixture.vehicles[0].status = 'dwelling';
    const cached = manager.update(fixture.source);
    expect(cached).toBe(first);
    expect(cached.routes[0].income).toBe(1000.5);
    expect(manager.aggregationCount).toBe(1);

    // Next tick aggregates again and sees the new ledger line.
    fixture.source = { ...fixture.source, tickInDay: 4 };
    (fixture.source as { tickInDay: number }).tickInDay = 4;
    const nextTick = manager.update(fixture.source);
    expect(nextTick).not.toBe(first);
    expect(nextTick.tickKey).toBe('5:4');
    expect(nextTick.routes[0].income).toBe(1400.5);
    expect(nextTick.routes[0].profit).toBe(1150.25);
    expect(nextTick.routes[0].vehicles[0].status).toBe('dwelling');
    expect(nextTick.reconciliation.balanced).toBe(true);
    expect(manager.aggregationCount).toBe(2);

    // Same tick with force recomputes immediately.
    recordDeliveryIncome(fixture.ledgerState as unknown as GameState, {
      amount: 100,
      refId: 402,
      note: 'Forced same-tick delivery',
    });
    const forced = manager.update(fixture.source, { force: true });
    expect(manager.aggregationCount).toBe(3);
    expect(forced.routes[0].income).toBe(1500.5);
    expect(forced.reconciliation.balanced).toBe(true);

    // invalidate drops the cache for the same tick.
    const before = manager.update(fixture.source);
    expect(manager.aggregationCount).toBe(3);
    expect(before).toBe(forced);
    manager.invalidate();
    expect(manager.getView()).toBeNull();
    expect(manager.getTickKey()).toBeNull();
    const afterInvalidate = manager.update(fixture.source);
    expect(manager.aggregationCount).toBe(4);
    expect(afterInvalidate.routes[0].income).toBe(1500.5);

    // Day rollover changes the key and aggregates again; elapsed time updates profit/day.
    fixture.source = { ...fixture.source, day: 6, tickInDay: 0 };
    const nextDay = manager.update(fixture.source);
    expect(nextDay.tickKey).toBe('6:0');
    expect(nextDay.elapsedTicks).toBe(120);
    expect(manager.aggregationCount).toBe(5);
    expect(nextDay.routes[0].profit).toBe(1250.25);
    expect(nextDay.routes[0].profitPerDay).toBe(roundCents((1250.25 * 20) / 120));

    // Pure aggregate helper always computes fresh and matches the manager.
    const pure = aggregateRouteFinance(fixture.source);
    expect(pure).not.toBe(nextDay);
    expect(pure.routes[0].income).toBe(nextDay.routes[0].income);
    expect(manager.aggregationCount).toBe(5);
  });

  test('handles missing routes, unknown groups, unassigned entries and bad input safely', () => {
    const fixture = makeFixture();
    // Vehicles pointing at a missing route and ledger refId on them are unassigned.
    fixture.vehicles.push(
      makeVehicle(407, 'Lost Truck', 'truck', 'small_truck', [makeUnit(4070, 'small_truck')], {
        routeId: 777,
      }),
    );
    recordDeliveryIncome(fixture.ledgerState as unknown as GameState, {
      amount: 60,
      refId: 407,
      note: 'Delivery on missing route',
    });
    // Route pointing at a missing group is still listed with no group name.
    fixture.routes.push(makeRoute(6, 'Orphan Route', 'truck', [makeOrder(361, 101, 1, 1)], 555));
    // A route with a train vehicle on a truck route still lists it in state data.
    const view = buildRouteManagerView(fixture.source);
    const orphan = view.routes.find((route) => route.routeId === 6)!;
    expect(orphan.groupId).toBeNull();
    expect(orphan.groupName).toBe('');
    expect(orphan.vehicleCount).toBe(0);
    expect(orphan.transportLabel).toBe('Truck');
    const lostRoute = view.routes.find((route) => route.routeId === 777);
    expect(lostRoute).toBeUndefined();
    expect(view.reconciliation.unassigned.income).toBe(25 + 60);
    expect(view.reconciliation.unassigned.entryCount).toBe(5);
    expect(view.reconciliation.balanced).toBe(true);

    // Empty lists are fine.
    const empty = buildRouteManagerView({
      day: 0,
      tickInDay: 0,
      vehicles: [],
      routes: [],
      groups: [],
      ledger: [],
      stops: [],
      cargoLots: [],
    });
    expect(empty.routes).toEqual([]);
    expect(empty.groups).toEqual([]);
    expect(empty.hubs).toEqual([]);
    expect(empty.totals).toEqual({ income: 0, cost: 0, profit: 0 });
    expect(empty.reconciliation.balanced).toBe(true);

    // Bad sources fail with clear TypeErrors.
    expect(() => buildRouteManagerView(null as unknown as RouteManagerSource)).toThrow(TypeError);
    expect(() =>
      buildRouteManagerView({ day: 0, tickInDay: 0, vehicles: [], routes: [] } as unknown as RouteManagerSource),
    ).toThrow(TypeError);
    expect(() =>
      buildRouteManagerView({ ...fixture.source, day: -1 }),
    ).toThrow(TypeError);
    expect(() =>
      buildRouteManagerView({ ...fixture.source, tickInDay: 1.5 }),
    ).toThrow(TypeError);
    expect(() =>
      buildRouteManagerView({ ...fixture.source, groups: 'bad' as unknown as RouteGroup[] }),
    ).toThrow(TypeError);
    expect(() =>
      buildRouteManagerView({ ...fixture.source, stops: {} as unknown as Stop[] }),
    ).toThrow(TypeError);
    expect(() => getRouteManagerTickKey(null as unknown as RouteManagerSource)).toThrow(TypeError);
    const manager = new RouteFinanceManager();
    expect(() => manager.update(null as unknown as RouteManagerSource)).toThrow(TypeError);
    expect(manager.aggregationCount).toBe(0);
  });
});

describe('FLT-008 route finance panel', () => {
  test('renders route cards, stops, vehicles, hubs, groups and ledger reconciliation', () => {
    const fixture = makeFixture();
    const view = buildRouteManagerView(fixture.source);
    const selected: number[] = [];
    const panel = createRouteFinancePanel({ onSelectRoute: (id) => selected.push(id) });
    expect(panel).toBeInstanceOf(RouteFinancePanel);
    expect(panel.id).toBe('routeFinance');
    expect(() => panel.mount(null as unknown as HTMLElement)).toThrow(TypeError);
    expect(() => panel.update(null as unknown as RouteManagerView)).toThrow(TypeError);

    const root = fakeRoot();
    panel.mount(root);
    expect(root.children).toHaveLength(0);
    panel.update(view);
    expect(panel.getView()).toBe(view);
    expect(oneByClass(root, 'route-finance-summary').textContent).toBe(
      '5 routes · 5 vehicles · Income $5,901 · Cost $3,616 · Profit +$2,285',
    );
    const rec = oneByClass(root, 'route-finance-reconciliation');
    expect(rec.classList.contains('balanced')).toBe(true);
    expect(rec.dataset.balanced).toBe('true');
    expect(rec.textContent).toContain('Matches ledger totals');
    expect(rec.textContent).toContain('Unassigned -$785');

    const groupCards = byClass(root, 'route-group-card');
    expect(groupCards.map((card) => card.dataset.groupId)).toEqual(['10', '11', '14']);
    expect(groupCards[0].children[0].children[0].textContent).toBe('Global Chain');
    expect(groupCards[0].children[0].children[1].textContent).toBe('Truck → Train → Plane → Boat');
    expect(groupCards[0].children[1].textContent).toContain('profit +$2,285');

    const hubCards = byClass(root, 'route-hub-card');
    expect(hubCards.map((card) => card.dataset.hubId)).toEqual(['hub:101', 'hub:202']);
    expect(hubCards[1].children[0].textContent).toBe('Harbour Dock + Harbour Air');
    expect(hubCards[1].children[1].textContent).toContain('Train → Plane → Boat');

    const routeCards = byClass(root, 'route-card');
    expect(routeCards.map((card) => card.dataset.routeId)).toEqual(['1', '2', '3', '4', '5']);
    const route1 = routeCards[0];
    expect(route1.children[0].children[0].textContent).toContain('Grain Line');
    expect(route1.children[0].children[1].textContent).toBe('Truck · Group: Global Chain');
    expect(route1.children[0].children[2].textContent).toBe('+$750');
    expect(route1.children[0].children[3].dataset.action).toBe('select-route');

    const stops1 = route1.children[1].children;
    expect(stops1).toHaveLength(2);
    expect(stops1[0].children[0].textContent).toContain('Town Yard (Truck stop) · Load if available · Hub: Town Yard + Farm Stop + Town Rail · 7 waiting');
    expect(stops1[1].children[0].textContent).toContain('Farm Stop (Truck stop) · Full load');
    expect(stops1[0].children[1].textContent).toBe('hub:101');

    const vehicles1 = route1.children[2].children;
    expect(vehicles1).toHaveLength(2);
    expect(vehicles1[0].textContent).toContain('Truck A (Truck, driving)');
    expect(vehicles1[0].textContent).toContain(`cargo 4/${SMALL_TRUCK_CAPACITY}`);

    const stats = new Map(
      byClass(route1, 'route-stat').map((item) => [item.dataset.stat, item.children[1].textContent]),
    );
    expect(stats.get('vehicles')).toBe('2');
    expect(stats.get('units')).toBe('2');
    expect(stats.get('capacity')).toBe(String(SMALL_TRUCK_CAPACITY * 2));
    expect(stats.get('cargo')).toBe(`4/${SMALL_TRUCK_CAPACITY * 2}`);
    expect(stats.get('load')).toBe(`${routeView(fixture, 1).loadPercent}%`);
    expect(stats.get('waiting')).toBe('10');
    expect(stats.get('income')).toBe('$1,001');
    expect(stats.get('cost')).toBe('$250');
    expect(stats.get('profit')).toBe('+$750');
    expect(stats.get('profitPerDay')).toContain('/day');
    expect(stats.get('hubs')).toBe('hub:101');

    // Zero-truck shared route shows an empty vehicle note and shared-order meta.
    const route5 = routeCards[4];
    expect(route5.classList.contains('empty')).toBe(true);
    expect(route5.children[0].children[1].textContent).toBe('Truck · Group: Shared Local · Shared orders');
    expect(route5.children[2].children[0].classList.contains('route-empty-vehicles')).toBe(true);
    expect(route5.children[2].children[0].textContent).toBe('No vehicles assigned.');
    const trainCard = routeCards[1];
    expect(trainCard.children[0].children[2].textContent).toBe('-$620');
    expect(trainCard.children[0].children[2].classList.contains('negative')).toBe(true);
    // Confirm status labels for ghost and invalid stops render.
    expect(trainCard.children[1].children[1].children[0].textContent).toContain('[Ghost]');
    expect(routeCards[3].children[1].children[1].children[0].textContent).toContain('[Invalid]');
  });

  test('selection, re-render skipping, mount reuse and unmount behave safely', () => {
    const fixture = makeFixture();
    const view = buildRouteManagerView(fixture.source);
    const selected: number[] = [];
    const panel = new RouteFinancePanel({ onSelectRoute: (id) => selected.push(id) });
    const root = fakeRoot();
    panel.mount(root);
    panel.update(view);
    expect(panel.getRenderCount()).toBe(1);

    // Updating with the same view object or identical data does not rebuild the DOM.
    panel.update(view);
    panel.update(buildRouteManagerView(fixture.source));
    expect(panel.getRenderCount()).toBe(1);

    const cards = byClass(root, 'route-card');
    const selectButton = cards[0].children[0].children[3];
    selectButton.click();
    expect(panel.getSelectedRouteId()).toBe(1);
    expect(selected).toEqual([1]);
    expect(cards[0].classList.contains('selected')).toBe(true);
    expect(cards[1].classList.contains('selected')).toBe(false);
    // Clicking the select button of the selected route notifies again without changing selection.
    selectButton.click();
    expect(panel.getSelectedRouteId()).toBe(1);
    expect(selected).toEqual([1, 1]);

    cards[2].children[0].children[3].click();
    expect(panel.getSelectedRouteId()).toBe(3);
    expect(selected).toEqual([1, 1, 3]);
    expect(cards[0].classList.contains('selected')).toBe(false);
    expect(cards[2].classList.contains('selected')).toBe(true);
    expect(panel.selectRoute(999)).toBe(false);
    expect(panel.selectRoute(null)).toBe(true);
    expect(panel.getSelectedRouteId()).toBeNull();
    expect(byClass(root, 'route-card').every((card) => !card.classList.contains('selected'))).toBe(true);

    // A new tick view re-renders with the new numbers.
    recordDeliveryIncome(fixture.ledgerState as unknown as GameState, { amount: 50, refId: 404 });
    const nextView = buildRouteManagerView({ ...fixture.source, tickInDay: 4 });
    panel.update(nextView);
    expect(panel.getRenderCount()).toBe(2);
    expect(byClass(root, 'route-card')[2].children[0].children[2].textContent).toBe('+$700');
    expect(oneByClass(root, 'route-finance-summary').textContent).toContain('Income $5,951');

    // Mounting on the same root again does not duplicate the panel or the listener.
    panel.mount(root);
    expect(byClass(root, 'route-finance')).toHaveLength(1);
    expect(panel.getRenderCount()).toBe(3);
    byClass(root, 'route-select')[0].click();
    expect(selected.at(-1)).toBe(1);

    // Unmount clears the DOM and stops callbacks from old buttons.
    panel.unmount();
    expect(root.children).toHaveLength(0);
    panel.update(nextView);
    expect(byClass(root, 'route-card')).toHaveLength(0);

    // Remount renders the latest view again.
    panel.mount(root);
    expect(byClass(root, 'route-card')).toHaveLength(5);
    expect(formatSignedMoney(0)).toBe('$0');
    expect(formatSignedMoney(-12.4)).toBe('-$12');
    expect(formatSignedMoney(99)).toBe('+$99');
  });

  test('manager view renders no-routes state and source purity holds', () => {
    const emptyView = buildRouteManagerView({
      day: 0,
      tickInDay: 0,
      vehicles: [],
      routes: [],
      ledger: [],
    });
    const panel = createRouteFinancePanel();
    const root = fakeRoot();
    panel.mount(root);
    panel.update(emptyView);
    expect(oneByClass(root, 'route-finance-empty').textContent).toBe('No routes yet.');
    expect(byClass(root, 'route-card')).toEqual([]);
    expect(byClass(root, 'route-group-card')).toEqual([]);
    expect(byClass(root, 'route-hub-card')).toEqual([]);

    const managerSource = readFileSync(
      fileURLToPath(new URL('../../../src/sim/routes/manager.ts', import.meta.url)),
      'utf8',
    );
    const panelSource = readFileSync(
      fileURLToPath(new URL('../../../src/ui/panels/routeFinance.ts', import.meta.url)),
      'utf8',
    );
    expect(managerSource).not.toMatch(/from\s+['"]three/);
    expect(managerSource).not.toMatch(/\/render\//);
    expect(managerSource).not.toMatch(/from\s+['"]\.\.\/ui\//);
    expect(panelSource).not.toMatch(/from\s+['"]three/);
    expect(panelSource).not.toMatch(/\/render\//);
    expect(panelSource).not.toMatch(/innerHTML/);
    expect(panelSource).not.toMatch(/requestAnimationFrame/);
  });
});
