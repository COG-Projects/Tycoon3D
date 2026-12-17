import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { BoatVehicleType, PlaneVehicleType, VehicleType } from '../../../src/data/vehicles/types';
import { FLEET_VEHICLE_REGISTRY } from '../../../src/sim/fleet/actions';
import {
  ALERT_RECOVERY_ACTIONS,
  FLEET_ALERT_KINDS,
  alertTransportKinds,
  buildFleetAlerts,
  getVehicleCargoCounts,
  isAlertRecoveryAction,
  recoverVehicle,
  recoverVehicles,
  summarizeAlertReport,
  totalVehicleCargo,
  type AlertStopInfo,
  type FleetAlertSource,
} from '../../../src/sim/fleet/alerts';
import { getHillRating } from '../../../src/sim/fleet/stats';
import {
  createMachineStore,
  createTruckMovementHandler,
  tickVehicle,
  type MachineStore,
  type StateMachineOptions,
  type StateMachineWorld,
} from '../../../src/sim/fleet/stateMachine';
import type { FleetState, TransportKind, VehicleStatus, VehicleUnit } from '../../../src/sim/fleet/types';
import type { Route, RouteGroup, RouteOrder } from '../../../src/sim/routes/types';
import { createVehicleRegistry } from '../../../src/sim/unlocks/registry';
import {
  FleetAlertsPanel,
  createFleetAlertsPanel,
  formatAlertSummary,
  type FleetAlertsCallbacks,
} from '../../../src/ui/panels/fleetAlerts';

// --- Registry with synthetic plane and boat types ---

const testPlane: PlaneVehicleType = {
  id: 'sky_test',
  name: 'Sky Test',
  description: 'Synthetic regional plane for alert tests.',
  transport: 'plane',
  vehicleClass: 'regional',
  era: 2,
  introYear: 2000,
  purchaseCost: 12_000,
  runningCostPerDay: 7,
  reliability: 0.86,
  capacity: 12,
  speedTilesPerSec: 3.5,
  range: 5,
  minAirport: 'regional',
  cargoClasses: ['general', 'mail', 'chilled', 'heavy'],
  primaryColor: 0x4f7fc4,
  secondaryColor: 0xf4f0df,
  unlock: { starter: false, year: 2000, milestones: [], contract: null },
};

const testBoat: BoatVehicleType = {
  id: 'ship_test',
  name: 'Ship Test',
  description: 'Synthetic coaster for alert tests.',
  transport: 'boat',
  vehicleClass: 'coaster',
  era: 1,
  introYear: 2000,
  purchaseCost: 9_000,
  runningCostPerDay: 4.5,
  reliability: 0.87,
  capacity: 30,
  speedTilesPerSec: 1.8,
  draft: 2,
  cargoClasses: ['bulk', 'general'],
  primaryColor: 0x8a5a36,
  secondaryColor: 0xf4f0df,
  unlock: { starter: false, year: 2000, milestones: [], contract: null },
};

const REGISTRY = createVehicleRegistry([...FLEET_VEHICLE_REGISTRY.types, testPlane, testBoat]);

function typeOf(id: string): VehicleType {
  const type = REGISTRY.byId.get(id) ?? FLEET_VEHICLE_REGISTRY.byId.get(id);
  if (!type) throw new Error(`Missing test type ${id}`);
  return type;
}

const LOCO_TYPE = 'yard_shunter';
const LOCO_HILL = getHillRating(typeOf(LOCO_TYPE)) ?? 0;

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

function makeStop(id: number, x: number, y: number, extra: Partial<AlertStopInfo> = {}): AlertStopInfo {
  return {
    id,
    name: extra.name ?? `Stop ${id}`,
    kind: 'truck_stop',
    tile: { x, y },
    entryTile: { x, y },
    active: true,
    ...extra,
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
  condition = 1,
): VehicleUnit {
  return { id, typeId, condition, mileage: 0, ageTicks: 0, cargo };
}

interface VehicleOpts {
  routeId?: number | null;
  groupId?: number | null;
  status?: VehicleStatus;
  currentOrder?: number;
  tile?: { x: number; y: number };
  alert?: string | null;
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
    tile: opts.tile ?? { x: 0, y: 0 },
    lastDir: { dx: 0, dy: 0 },
    currentOrder: opts.currentOrder ?? (opts.routeId === null || opts.routeId === undefined ? -1 : 0),
    path: [],
    pathIndex: 0,
    progress: 0,
    status: opts.status ?? 'idle',
    dwellTicks: 0,
    dwellReason: null,
    alert: opts.alert ?? null,
    tripDistance: 0,
    tripTicks: 0,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
  };
}

function truck(
  id: number,
  opts: VehicleOpts & { cargo?: { typeId: string; amount: number } | null; condition?: number } = {},
): VehicleState {
  return makeVehicle(id, `Truck ${id}`, 'truck', 'small_truck', [
    makeUnit(id * 10, 'small_truck', opts.cargo ?? null, opts.condition ?? 1),
  ], opts);
}

function plane(id: number, opts: VehicleOpts = {}): VehicleState {
  return makeVehicle(id, `Plane ${id}`, 'plane', 'sky_test', [makeUnit(id * 10, 'sky_test')], opts);
}

function boat(id: number, opts: VehicleOpts = {}): VehicleState {
  return makeVehicle(id, `Ship ${id}`, 'boat', 'ship_test', [makeUnit(id * 10, 'ship_test')], opts);
}

function train(id: number, unitTypeIds: string[], opts: VehicleOpts = {}): VehicleState {
  return makeVehicle(
    id,
    `Train ${id}`,
    'train',
    unitTypeIds[0] ?? LOCO_TYPE,
    unitTypeIds.map((typeId, index) => makeUnit(id * 10 + index, typeId)),
    opts,
  );
}

function kindsOf(source: FleetAlertSource): string[] {
  return buildFleetAlerts(source).alerts.map((alert) => alert.kind);
}

function alertsOf(source: FleetAlertSource) {
  return buildFleetAlerts(source).alerts;
}

// --- World helpers ---

const MAP_SIZE = 10;

function roadWorld(roads: Array<[number, number]>, stops: AlertStopInfo[] = []): StateMachineWorld {
  const grid = new Array<boolean>(MAP_SIZE * MAP_SIZE).fill(false);
  for (const [x, y] of roads) grid[y * MAP_SIZE + x] = true;
  return { mapSize: MAP_SIZE, roads: grid, stops };
}

const TRUCK_OPTIONS: StateMachineOptions = { handlers: { truck: createTruckMovementHandler() } };
const NO_HANDLERS: StateMachineOptions = { handlers: {} };

function makeFleetState(vehicles: VehicleState[], routes: Route[], groups: RouteGroup[] = []): FleetState {
  return {
    vehicles,
    routes,
    groups,
    stops: [],
    depots: [],
    cargoLots: [],
    unlocks: { unlockedTypeIds: [], milestones: {}, completedContracts: [] },
  };
}

// --- Minimal fake DOM for the alerts panel ---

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

// --- Detection tests ---

describe('FLT-012 alert detection', () => {
  test('covers broken paths, full stops, no compatible cargo and idle vehicles', () => {
    // Broken path: a truck waiting for a road connection.
    const waitingRoute = makeRoute(1, 'Town Line', 'truck', [makeOrder(501, 101, 1, 1), makeOrder(502, 102, 4, 1)]);
    const waiting = truck(11, { routeId: 1, status: 'waitingForRoute', alert: 'No route to stop 101 at (1,1). Waiting for a road connection.' });
    const broken = alertsOf({ vehicles: [waiting], routes: [waitingRoute], stops: [makeStop(101, 1, 1), makeStop(102, 4, 1)] });
    expect(broken.map((alert) => alert.kind)).toEqual(['broken_path']);
    expect(broken[0].message).toBe('No route to stop 101 at (1,1). Waiting for a road connection.');
    expect(broken[0].stopId).toBe(101);
    expect(broken[0].orderId).toBe(501);
    expect(broken[0].fixes.map((fix) => fix.action)).toEqual(['replan', 'skip']);
    expect(broken[0].fixes.every((fix) => fix.automatic)).toBe(true);

    // Ghost order and missing stop are broken paths too.
    const ghostRoute = makeRoute(2, 'Ghost Line', 'truck', [makeOrder(511, 201, 3, 3, { status: 'ghost' })]);
    const ghostAlerts = alertsOf({
      vehicles: [makeVehicle(12, 'Truck 12', 'truck', 'small_truck', [makeUnit(120, 'small_truck')], { routeId: 2, status: 'driving', currentOrder: 0 })],
      routes: [ghostRoute],
      stops: [makeStop(201, 3, 3)],
    });
    expect(ghostAlerts.map((alert) => alert.kind)).toEqual(['broken_path']);
    expect(ghostAlerts[0].message).toContain('Stop removed at (3,3)');

    const missingStopAlerts = alertsOf({
      vehicles: [makeVehicle(13, 'Truck 13', 'truck', 'small_truck', [makeUnit(130, 'small_truck')], { routeId: 2, status: 'driving' })],
      routes: [makeRoute(2, 'Ghost Line', 'truck', [makeOrder(512, 999, 5, 5, { status: 'active' })])],
      stops: [],
    });
    expect(missingStopAlerts.map((alert) => alert.kind)).toEqual(['broken_path']);
    expect(missingStopAlerts[0].message).toBe('Stop missing at (5,5). Waiting for a stop.');
    expect(missingStopAlerts[0].stopName).toBe('Stop 999');

    const inactiveAlerts = alertsOf({
      vehicles: [makeVehicle(14, 'Truck 14', 'truck', 'small_truck', [makeUnit(140, 'small_truck')], { routeId: 2, status: 'driving' })],
      routes: [makeRoute(2, 'Ghost Line', 'truck', [makeOrder(513, 202, 6, 6)])],
      stops: [makeStop(202, 6, 6, { name: 'Closed Yard', active: false })],
    });
    expect(inactiveAlerts.map((alert) => alert.kind)).toEqual(['broken_path']);
    expect(inactiveAlerts[0].message).toBe('Stop 202 is not connected. Waiting for it to open.');

    // Full stop store.
    const fullRoute = makeRoute(3, 'Full Line', 'truck', [makeOrder(521, 301, 1, 1)]);
    const fullAlerts = alertsOf({
      vehicles: [truck(15, { routeId: 3, status: 'driving' })],
      routes: [fullRoute],
      stops: [makeStop(301, 1, 1, { name: 'Store Yard', storageCapacity: 100, storedUnits: 100 })],
    });
    expect(fullAlerts.map((alert) => alert.kind)).toEqual(['full_stop']);
    expect(fullAlerts[0].message).toBe('Store Yard is full (100/100 units).');
    expect(fullAlerts[0].fixes.map((fix) => fix.action)).toEqual(['skip', 'change_order_rule']);
    const notFull = alertsOf({
      vehicles: [truck(15, { routeId: 3, status: 'driving' })],
      routes: [fullRoute],
      stops: [makeStop(301, 1, 1, { name: 'Store Yard', storageCapacity: 100, storedUnits: 99 })],
    });
    expect(notFull).toEqual([]);

    // No compatible cargo: small truck cannot carry liquid fuel.
    const cargoRoute = makeRoute(4, 'Cargo Line', 'truck', [makeOrder(531, 401, 1, 1)]);
    const incompatible = alertsOf({
      vehicles: [truck(16, { routeId: 4, status: 'driving' })],
      routes: [cargoRoute],
      stops: [makeStop(401, 1, 1, { name: 'Fuel Dock', cargoWaiting: { fuel: 8 } })],
    });
    expect(incompatible.map((alert) => alert.kind)).toEqual(['no_compatible_cargo']);
    expect(incompatible[0].message).toBe('No compatible cargo at Fuel Dock for this vehicle.');
    expect(incompatible[0].fixes.map((fix) => fix.action)).toEqual(['change_order_rule', 'skip']);
    expect(incompatible[0].fixes[0].automatic).toBe(false);
    expect(incompatible[0].fixes[1].automatic).toBe(true);

    // Compatible waiting cargo gives no alert.
    const compatible = alertsOf({
      vehicles: [truck(16, { routeId: 4, status: 'driving' })],
      routes: [cargoRoute],
      stops: [makeStop(401, 1, 1, { name: 'Fuel Dock', cargoWaiting: { grain: 8 } })],
    });
    expect(compatible).toEqual([]);

    // Order cargo filter with no matching cargo waiting.
    const filteredAlerts = alertsOf({
      vehicles: [truck(17, { routeId: 4, status: 'driving' })],
      routes: [makeRoute(4, 'Cargo Line', 'truck', [makeOrder(532, 401, 1, 1, { cargoId: 'fuel' })])],
      stops: [makeStop(401, 1, 1, { name: 'Fuel Dock', cargoWaiting: { grain: 8 } })],
    });
    expect(filteredAlerts.map((alert) => alert.kind)).toEqual(['no_compatible_cargo']);
    expect(filteredAlerts[0].message).toBe('No fuel cargo waiting at Fuel Dock.');

    // Full load order with no compatible cargo waiting.
    const fullLoadAlerts = alertsOf({
      vehicles: [truck(18, { routeId: 4, status: 'driving' })],
      routes: [makeRoute(4, 'Cargo Line', 'truck', [makeOrder(533, 401, 1, 1, { load: 'full' })])],
      stops: [makeStop(401, 1, 1, { name: 'Fuel Dock', cargoWaiting: { fuel: 8 } })],
    });
    expect(fullLoadAlerts.map((alert) => alert.kind)).toEqual(['no_compatible_cargo']);
    expect(fullLoadAlerts[0].message).toBe('No compatible cargo at Fuel Dock to fill the vehicle.');
    const fullLoadEmpty = alertsOf({
      vehicles: [truck(18, { routeId: 4, status: 'driving' })],
      routes: [makeRoute(4, 'Cargo Line', 'truck', [makeOrder(534, 401, 1, 1, { load: 'full' })])],
      stops: [makeStop(401, 1, 1, { name: 'Fuel Dock' })],
    });
    expect(fullLoadEmpty.map((alert) => alert.kind)).toEqual(['no_compatible_cargo']);

    // Idle vehicles: no route and idle on a route.
    const unassigned = alertsOf({ vehicles: [truck(19)], routes: [] });
    expect(unassigned.map((alert) => alert.kind)).toEqual(['idle']);
    expect(unassigned[0].message).toBe('No route assigned.');
    expect(unassigned[0].fixes.map((fix) => fix.action)).toEqual(['assign_route']);
    expect(unassigned[0].fixes[0].automatic).toBe(false);

    const idleOnRoute = alertsOf({
      vehicles: [truck(20, { routeId: 1, status: 'idle', alert: null })],
      routes: [waitingRoute],
      stops: [makeStop(101, 1, 1), makeStop(102, 4, 1)],
    });
    expect(idleOnRoute.map((alert) => alert.kind)).toEqual(['idle']);
    expect(idleOnRoute[0].message).toBe('Vehicle is idle on Route Town Line.');
    expect(idleOnRoute[0].fixes.map((fix) => fix.action)).toEqual(['replan', 'release']);
    expect(idleOnRoute[0].routeName).toBe('Town Line');

    // Low condition alert and threshold.
    const cargoStop = makeStop(401, 1, 1);
    const low = alertsOf({ vehicles: [truck(21, { routeId: 4, status: 'driving', condition: 0.1 })], routes: [cargoRoute], stops: [cargoStop] });
    expect(low.map((alert) => alert.kind)).toEqual(['low_condition']);
    expect(low[0].message).toBe('Unit small_truck condition is low (10%).');
    expect(low[0].fixes.map((fix) => fix.action)).toEqual(['send_to_depot']);
    const boundary = alertsOf({ vehicles: [truck(21, { routeId: 4, status: 'driving', condition: 0.3 })], routes: [cargoRoute], stops: [cargoStop] });
    expect(boundary).toEqual([]);
    const customThreshold = alertsOf({
      vehicles: [truck(21, { routeId: 4, status: 'driving', condition: 0.5 })],
      routes: [cargoRoute],
      stops: [cargoStop],
      lowConditionThreshold: 0.6,
    });
    expect(customThreshold.map((alert) => alert.kind)).toEqual(['low_condition']);
  });

  test('reports no-route cases: missing route, wrong transport, empty and invalid orders', () => {
    const missing = alertsOf({ vehicles: [truck(31, { routeId: 999, status: 'idle' })], routes: [] });
    expect(missing.map((alert) => alert.kind)).toEqual(['no_route']);
    expect(missing[0].message).toBe('Route 999 is missing.');
    expect(missing[0].fixes.map((fix) => fix.action)).toEqual(['release']);

    const wrongKindRoute = makeRoute(1, 'Rail Line', 'train', [makeOrder(501, 101, 1, 1)]);
    const wrong = alertsOf({
      vehicles: [truck(32, { routeId: 1, status: 'idle' })],
      routes: [wrongKindRoute],
      stops: [makeStop(101, 1, 1)],
    });
    expect(wrong.map((alert) => alert.kind)).toEqual(['no_route']);
    expect(wrong[0].message).toBe('Route Rail Line is a train route, not a truck route.');
    expect(wrong[0].fixes.map((fix) => fix.action)).toEqual(['assign_route', 'release']);

    const empty = alertsOf({
      vehicles: [truck(33, { routeId: 2, status: 'idle' })],
      routes: [makeRoute(2, 'Empty Route', 'truck', [])],
    });
    expect(empty.map((alert) => alert.kind)).toEqual(['no_route']);
    expect(empty[0].message).toBe('Route Empty Route has no orders.');

    const invalid = alertsOf({
      vehicles: [truck(34, { routeId: 3, status: 'idle' })],
      routes: [makeRoute(3, 'Dead Route', 'truck', [makeOrder(511, 101, 1, 1, { status: 'invalid' })])],
      stops: [makeStop(101, 1, 1)],
    });
    expect(invalid.map((alert) => alert.kind)).toEqual(['no_route']);
    expect(invalid[0].message).toBe('All orders are invalid. Remove them or add a new stop.');
    expect(invalid[0].fixes.map((fix) => fix.action)).toEqual(['change_order_rule', 'release']);
  });

  test('reports plane range, airport size, ship draft and hill alerts', () => {
    // Range: leg between two airports is 40 tiles, plane range is 5.
    const longRoute = makeRoute(10, 'Long Air', 'plane', [makeOrder(601, 301, 0, 0), makeOrder(602, 302, 40, 0)]);
    const rangeAlerts = alertsOf({
      vehicles: [plane(41, { routeId: 10, status: 'driving' })],
      routes: [longRoute],
      stops: [
        makeStop(301, 0, 0, { kind: 'airport', name: 'North Field', airportClass: 'international' }),
        makeStop(302, 40, 0, { kind: 'airport', name: 'South Field', airportClass: 'international' }),
      ],
      registry: REGISTRY,
    });
    expect(rangeAlerts.map((alert) => alert.kind)).toEqual(['mode_range']);
    expect(rangeAlerts[0].message).toBe('Plane range 5 is too short for the 40-tile leg to North Field.');
    expect(rangeAlerts[0].fixes.map((fix) => fix.action)).toEqual(['assign_route', 'skip']);
    expect(rangeAlerts[0].transport).toBe('plane');

    // Range passes on a short leg.
    const shortRoute = makeRoute(10, 'Long Air', 'plane', [makeOrder(601, 301, 0, 0), makeOrder(602, 302, 4, 0)]);
    expect(
      alertsOf({
        vehicles: [plane(41, { routeId: 10, status: 'driving' })],
        routes: [shortRoute],
        stops: [makeStop(301, 0, 0, { kind: 'airport', airportClass: 'international' }), makeStop(302, 4, 0, { kind: 'airport', airportClass: 'international' })],
        registry: REGISTRY,
      }),
    ).toEqual([]);

    // Airport size: regional plane needs a regional airport, stop is an airstrip.
    const sizeAlerts = alertsOf({
      vehicles: [plane(42, { routeId: 10, status: 'driving' })],
      routes: [shortRoute],
      stops: [
        makeStop(301, 0, 0, { kind: 'airport', name: 'Grass Strip', airportClass: 'airstrip' }),
        makeStop(302, 4, 0, { kind: 'airport', airportClass: 'international' }),
      ],
      registry: REGISTRY,
    });
    expect(sizeAlerts.map((alert) => alert.kind)).toEqual(['mode_airport']);
    expect(sizeAlerts[0].message).toBe('Airport Grass Strip (airstrip) is too small for Sky Test (needs regional).');
    expect(sizeAlerts[0].fixes.map((fix) => fix.action)).toEqual(['skip', 'assign_route']);

    // Draft: boat needs depth 2, dock has depth 1.
    const seaRoute = makeRoute(11, 'Sea Lane', 'boat', [makeOrder(611, 401, 0, 0), makeOrder(612, 402, 5, 1)]);
    const draftAlerts = alertsOf({
      vehicles: [boat(43, { routeId: 11, status: 'driving' })],
      routes: [seaRoute],
      stops: [
        makeStop(401, 0, 0, { kind: 'dock', name: 'Shallow Dock', depth: 1 }),
        makeStop(402, 5, 1, { kind: 'dock', name: 'Deep Dock', depth: 2 }),
      ],
      registry: REGISTRY,
    });
    expect(draftAlerts.map((alert) => alert.kind)).toEqual(['mode_draft']);
    expect(draftAlerts[0].message).toBe('Ship draft 2 is too deep for Shallow Dock (depth 1).');
    expect(draftAlerts[0].fixes.map((fix) => fix.action)).toEqual(['skip', 'assign_route']);
    expect(
      alertsOf({
        vehicles: [boat(43, { routeId: 11, status: 'driving' })],
        routes: [seaRoute],
        stops: [makeStop(401, 0, 0, { kind: 'dock', depth: 2 }), makeStop(402, 5, 1, { kind: 'dock', depth: 2 })],
        registry: REGISTRY,
      }),
    ).toEqual([]);

    // Hill: truck hill rating 2 on a grade 3 stop.
    const hillRoute = makeRoute(12, 'Hill Line', 'truck', [makeOrder(621, 501, 0, 0), makeOrder(622, 502, 4, 0)]);
    const hillAlerts = alertsOf({
      vehicles: [truck(44, { routeId: 12, status: 'driving' })],
      routes: [hillRoute],
      stops: [makeStop(501, 0, 0, { name: 'Hill Top', maxGrade: 3 }), makeStop(502, 4, 0)],
      registry: REGISTRY,
    });
    expect(hillAlerts.map((alert) => alert.kind)).toEqual(['mode_hill']);
    expect(hillAlerts[0].message).toBe(`Hill grade 3 is too steep for ${typeOf('small_truck').name} (rating 2).`);

    // Hill: train locomotive hill rating checked with valid wagons (no wagon alert).
    const railRoute = makeRoute(13, 'Rail Hill', 'train', [makeOrder(631, 601, 0, 0), makeOrder(632, 602, 4, 0)]);
    const railHill = alertsOf({
      vehicles: [train(45, [LOCO_TYPE, 'open_wagon'], { routeId: 13, status: 'driving' })],
      routes: [railRoute],
      stops: [makeStop(601, 0, 0, { kind: 'rail_station', name: 'Summit', maxGrade: LOCO_HILL + 1 }), makeStop(602, 4, 0, { kind: 'rail_station' })],
      registry: REGISTRY,
    });
    expect(railHill.map((alert) => alert.kind)).toEqual(['mode_hill']);
    expect(railHill[0].message).toBe(`Hill grade ${LOCO_HILL + 1} is too steep for ${typeOf(LOCO_TYPE).name} (rating ${LOCO_HILL}).`);
    expect(
      alertsOf({
        vehicles: [train(45, [LOCO_TYPE, 'open_wagon'], { routeId: 13, status: 'driving' })],
        routes: [railRoute],
        stops: [makeStop(601, 0, 0, { kind: 'rail_station', maxGrade: LOCO_HILL }), makeStop(602, 4, 0, { kind: 'rail_station' })],
        registry: REGISTRY,
      }),
    ).toEqual([]);
  });

  test('reports train wagon fit alerts for missing, wrong and incompatible units', () => {
    const railRoute = makeRoute(20, 'Rail Line', 'train', [makeOrder(701, 101, 0, 0), makeOrder(702, 102, 4, 0)]);
    const stops = [makeStop(101, 0, 0, { kind: 'rail_station', name: 'Rail Yard' }), makeStop(102, 4, 0, { kind: 'rail_station' })];

    const noWagons = alertsOf({
      vehicles: [train(51, [LOCO_TYPE], { routeId: 20, status: 'driving' })],
      routes: [railRoute],
      stops,
      registry: REGISTRY,
    });
    expect(noWagons.map((alert) => alert.kind)).toEqual(['mode_wagon']);
    expect(noWagons[0].message).toBe('Train has no wagons to carry cargo.');
    expect(noWagons[0].fixes.map((fix) => fix.action)).toEqual(['add_wagon', 'change_order_rule']);
    expect(noWagons[0].fixes.every((fix) => !fix.automatic)).toBe(true);

    // A lone locomotive on a route with no loading orders is fine.
    const noLoadRoute = makeRoute(20, 'Rail Line', 'train', [makeOrder(703, 101, 0, 0, { load: 'noLoad' }), makeOrder(704, 102, 4, 0, { load: 'noLoad' })]);
    expect(
      alertsOf({
        vehicles: [train(51, [LOCO_TYPE], { routeId: 20, status: 'driving' })],
        routes: [noLoadRoute],
        stops,
        registry: REGISTRY,
      }),
    ).toEqual([]);

    const badLead = alertsOf({
      vehicles: [train(52, ['open_wagon', 'open_wagon'], { routeId: 20, status: 'driving' })],
      routes: [railRoute],
      stops,
      registry: REGISTRY,
    });
    expect(badLead.map((alert) => alert.kind)).toEqual(['mode_wagon']);
    expect(badLead[0].message).toBe('Lead unit open_wagon is not a locomotive.');

    const badTrailer = alertsOf({
      vehicles: [train(53, [LOCO_TYPE, 'open_wagon', LOCO_TYPE], { routeId: 20, status: 'driving' })],
      routes: [railRoute],
      stops,
      registry: REGISTRY,
    });
    expect(badTrailer.map((alert) => alert.kind)).toEqual(['mode_wagon']);
    expect(badTrailer[0].message).toBe(`Unit ${LOCO_TYPE} is not a wagon.`);
    expect(badTrailer[0].fixes.map((fix) => fix.action)).toEqual(['add_wagon', 'change_order_rule']);

    // Open wagon carries bulk only; mail waiting needs a different wagon.
    const incompatible = alertsOf({
      vehicles: [train(54, [LOCO_TYPE, 'open_wagon'], { routeId: 20, status: 'driving' })],
      routes: [railRoute],
      stops: [makeStop(101, 0, 0, { kind: 'rail_station', name: 'Rail Yard', cargoWaiting: { mail: 4 } }), makeStop(102, 4, 0, { kind: 'rail_station' })],
      registry: REGISTRY,
    });
    expect(incompatible.map((alert) => alert.kind)).toEqual(['mode_wagon']);
    expect(incompatible[0].message).toBe('No wagon can carry cargo waiting at Rail Yard.');

    const compatible = alertsOf({
      vehicles: [train(54, [LOCO_TYPE, 'open_wagon'], { routeId: 20, status: 'driving' })],
      routes: [railRoute],
      stops: [makeStop(101, 0, 0, { kind: 'rail_station', name: 'Rail Yard', cargoWaiting: { grain: 4 } }), makeStop(102, 4, 0, { kind: 'rail_station' })],
      registry: REGISTRY,
    });
    expect(compatible).toEqual([]);
  });

  test('groups alerts by cause, route and stop with vehicle lists and fixes', () => {
    const route1 = makeRoute(1, 'Route 7', 'truck', [makeOrder(801, 101, 1, 1), makeOrder(802, 102, 5, 1)]);
    const route2 = makeRoute(2, 'Route 8', 'truck', [makeOrder(811, 101, 1, 1)]);
    const stops = [makeStop(101, 1, 1, { name: 'Stop A' }), makeStop(102, 5, 1, { name: 'Stop B' })];
    const vehicles = [
      truck(61, { routeId: 1, status: 'waitingForRoute', alert: 'No route to stop 101 at (1,1). Waiting for a road connection.' }),
      truck(62, { routeId: 1, status: 'waitingForRoute', alert: 'No route to stop 101 at (1,1). Waiting for a road connection.' }),
      truck(63, { routeId: 1, status: 'waitingForRoute', alert: 'No route to stop 101 at (1,1). Waiting for a road connection.' }),
      truck(64, { routeId: 2, status: 'waitingForRoute', alert: 'No route to stop 101 at (1,1). Waiting for a road connection.' }),
      truck(65, { routeId: 1, status: 'idle' }),
      truck(66),
      truck(67, { routeId: 1, status: 'driving', condition: 0.1 }),
    ];
    const report = buildFleetAlerts({ vehicles, routes: [route1, route2], stops });
    expect(report.alerts.length).toBe(7);
    expect(report.groups.length).toBe(5);

    const brokenGroup = report.groups.find((group) => group.kind === 'broken_path' && group.routeId === 1)!;
    expect(brokenGroup.count).toBe(3);
    expect(brokenGroup.vehicleIds).toEqual([61, 62, 63]);
    expect(brokenGroup.title).toBe('3 vehicles on Route 7 wait at Stop A');
    expect(brokenGroup.messages).toEqual(['No route to stop 101 at (1,1). Waiting for a road connection.']);
    expect(brokenGroup.stopId).toBe(101);
    expect(brokenGroup.stopName).toBe('Stop A');
    expect(brokenGroup.fixes.map((fix) => fix.action)).toEqual(['replan', 'skip']);
    expect(brokenGroup.id).toBe('broken_path:1:101');

    const brokenRoute2 = report.groups.find((group) => group.kind === 'broken_path' && group.routeId === 2)!;
    expect(brokenRoute2.title).toBe('1 vehicle on Route 8 waits at Stop A');
    expect(brokenRoute2.vehicleIds).toEqual([64]);

    const singleIdle = report.groups.find((group) => group.kind === 'idle' && group.routeId === 1)!;
    expect(singleIdle.title).toBe('1 vehicle is idle on Route 7');
    expect(singleIdle.messages).toEqual(['Vehicle is idle on Route 7.']);
    expect(singleIdle.fixes.map((fix) => fix.action)).toEqual(['replan', 'release']);

    const unassignedGroup = report.groups.find((group) => group.kind === 'idle' && group.routeId === null)!;
    expect(unassignedGroup.title).toBe('1 vehicle is idle');
    expect(unassignedGroup.fixes.map((fix) => fix.action)).toEqual(['assign_route']);

    // Low condition groups by route, even with several causes on that route.
    const serviceGroup = report.groups.find((group) => group.kind === 'low_condition')!;
    expect(serviceGroup.title).toBe('1 vehicle needs service on Route 7');
    expect(serviceGroup.stopId).toBeNull();
    expect(serviceGroup.vehicleIds).toEqual([67]);

    // Per-vehicle map and counts.
    expect(report.byVehicle.get(61)?.map((alert) => alert.kind)).toEqual(['broken_path']);
    expect(report.byVehicle.get(66)?.map((alert) => alert.kind)).toEqual(['idle']);
    expect(report.byVehicle.get(67)?.map((alert) => alert.kind)).toEqual(['low_condition']);
    expect(report.counts.broken_path).toBe(4);
    expect(report.counts.idle).toBe(2);
    expect(report.counts.low_condition).toBe(1);
    for (const kind of FLEET_ALERT_KINDS) {
      expect(typeof report.counts[kind]).toBe('number');
    }

    const summary = summarizeAlertReport(report);
    expect(summary.totalAlerts).toBe(7);
    expect(summary.totalGroups).toBe(5);
    expect(summary.vehiclesWithAlerts).toBe(7);
    expect(alertTransportKinds(report.alerts)).toEqual(['truck']);

    // Several messages and fixes merge in one group; fixes stay capped at two.
    const mixed = buildFleetAlerts({
      vehicles: [
        truck(71, { routeId: 1, status: 'waitingForRoute', alert: 'No route to stop 101 at (1,1). Waiting for a road connection.' }),
        truck(72, { routeId: 1, status: 'waitingForRoute', alert: 'Movement handler for truck failed: boom' }),
      ],
      routes: [route1],
      stops,
    });
    expect(mixed.groups).toHaveLength(1);
    expect(mixed.groups[0].count).toBe(2);
    expect(mixed.groups[0].messages).toEqual([
      'No route to stop 101 at (1,1). Waiting for a road connection.',
      'Movement handler for truck failed: boom',
    ]);
    expect(mixed.groups[0].fixes.map((fix) => fix.action)).toEqual(['replan', 'skip']);
  });

  test('skips sold, paused, servicing and queued vehicles; unknown types and empty fleets are safe', () => {
    const route = makeRoute(1, 'Town Line', 'truck', [makeOrder(901, 101, 1, 1)]);
    const stops = [makeStop(101, 1, 1)];
    const pausedLow = truck(81, { routeId: 1, status: 'paused', condition: 0.1 });
    const pausedFine = truck(82, { routeId: 1, status: 'paused' });
    const sold = truck(83, { routeId: null, status: 'sold', condition: 0.05 });
    const servicing = truck(84, { routeId: 1, status: 'servicing' });
    const queued = truck(85, { routeId: 1, status: 'queued' });
    const report = buildFleetAlerts({ vehicles: [pausedLow, pausedFine, sold, servicing, queued], routes: [route], stops });
    expect(report.alerts.map((alert) => alert.kind)).toEqual(['low_condition']);
    expect(report.alerts[0].vehicleId).toBe(81);

    const empty = buildFleetAlerts({ vehicles: [], routes: [] });
    expect(empty.alerts).toEqual([]);
    expect(empty.groups).toEqual([]);
    expect(empty.byVehicle.size).toBe(0);
    expect(summarizeAlertReport(empty)).toEqual({
      totalAlerts: 0,
      totalGroups: 0,
      vehiclesWithAlerts: 0,
      counts: expect.objectContaining({ broken_path: 0 }),
    });
    expect(alertTransportKinds([])).toEqual([]);

    // Unknown type IDs skip mode checks without throwing.
    const unknownPlane = makeVehicle(86, 'Mystery Plane', 'plane', 'missing_type', [makeUnit(860, 'missing_type')], {
      routeId: 2,
      status: 'driving',
    });
    const unknownReport = buildFleetAlerts({
      vehicles: [unknownPlane],
      routes: [makeRoute(2, 'Air Line', 'plane', [makeOrder(911, 201, 0, 0), makeOrder(912, 202, 40, 0)])],
      stops: [makeStop(201, 0, 0, { kind: 'airport', airportClass: 'airstrip' }), makeStop(202, 40, 0, { kind: 'airport' })],
      registry: REGISTRY,
    });
    expect(unknownReport.alerts).toEqual([]);

    // Missing optional lists default to empty.
    const minimal = buildFleetAlerts({
      vehicles: [truck(87, { routeId: 3, status: 'idle' })],
      routes: [makeRoute(3, 'Bare Route', 'truck', [makeOrder(921, 301, 0, 0)])],
    });
    expect(minimal.alerts.map((alert) => alert.kind)).toEqual(['broken_path']);
    expect(minimal.alerts[0].message).toBe('Stop missing at (0,0). Waiting for a stop.');

    // Bad inputs fail with TypeErrors or RangeErrors.
    expect(() => buildFleetAlerts(null as unknown as FleetAlertSource)).toThrow(TypeError);
    expect(() => buildFleetAlerts({ vehicles: [], routes: null } as unknown as FleetAlertSource)).toThrow(TypeError);
    expect(() => buildFleetAlerts({ vehicles: null, routes: [] } as unknown as FleetAlertSource)).toThrow(TypeError);
    expect(() => buildFleetAlerts({ vehicles: [], routes: [], groups: {} as unknown as RouteGroup[] })).toThrow(TypeError);
    expect(() => buildFleetAlerts({ vehicles: [], routes: [], stops: {} as unknown as AlertStopInfo[] })).toThrow(TypeError);
    expect(() => buildFleetAlerts({ vehicles: [], routes: [], lowConditionThreshold: 2 })).toThrow(RangeError);
    expect(() => buildFleetAlerts({ vehicles: [], routes: [], lowConditionThreshold: Number.NaN })).toThrow(RangeError);
    expect(() => buildFleetAlerts({ vehicles: [], routes: [], registry: {} as never })).toThrow(TypeError);
  });

  test('shared group orders drive the alert stop for member vehicles', () => {
    const sharedOrders: RouteOrder[] = [
      makeOrder(951, 101, 1, 1),
      makeOrder(952, 102, 5, 1, { status: 'ghost' }),
    ];
    const groups: RouteGroup[] = [
      { id: 7, name: 'Shared', routeIds: [4], vehicleIds: [], sharedOrders, color: null },
    ];
    const route = makeRoute(4, 'Route 4', 'truck', [makeOrder(941, 103, 9, 9)], 7);
    const report = buildFleetAlerts({
      vehicles: [truck(91, { routeId: 4, groupId: 7, status: 'driving', currentOrder: 1 })],
      routes: [route],
      groups,
      stops: [makeStop(101, 1, 1), makeStop(102, 5, 1, { name: 'Ghost Stop' }), makeStop(103, 9, 9)],
    });
    expect(report.alerts.map((alert) => alert.kind)).toEqual(['broken_path']);
    expect(report.alerts[0].stopId).toBe(102);
    expect(report.alerts[0].orderId).toBe(952);
    expect(report.alerts[0].message).toBe('Stop removed at (5,1). Waiting for it to be rebuilt.');
  });
});

// --- Recovery tests ---

describe('FLT-012 recovery actions', () => {
  test('replan rebuilds the leg and keeps cargo after roads are restored', () => {
    const route = makeRoute(1, 'Town Line', 'truck', [makeOrder(501, 101, 1, 1), makeOrder(502, 102, 4, 1)]);
    const stops = [makeStop(101, 1, 1), makeStop(102, 4, 1)];
    const cargo = { typeId: 'grain', amount: 4 };
    const vehicle = truck(101, { routeId: 1, tile: { x: 2, y: 2 }, cargo, status: 'idle' });
    const fleet = makeFleetState([vehicle], [route]);
    const machines: MachineStore = createMachineStore();
    const blockedWorld = roadWorld([], stops);

    tickVehicle(vehicle, fleet, machines, blockedWorld, TRUCK_OPTIONS);
    expect(vehicle.status).toBe('waitingForRoute');
    expect(vehicle.alert).toContain('No route to stop 101');

    // Roads now connect the truck at (2,2) to both stops.
    const openWorld = roadWorld([[2, 2], [1, 1], [2, 1], [3, 1], [4, 1]], stops);
    const result = recoverVehicle(fleet, machines, openWorld, TRUCK_OPTIONS, 101, 'replan');
    expect(result.ok).toBe(true);
    expect(result.action).toBe('replan');
    expect(result.vehicleId).toBe(101);
    expect(result.routeId).toBe(1);
    expect(result.orderIndex).toBe(0);
    expect(result.cargoUnitsBefore).toBe(4);
    expect(result.cargoUnitsAfter).toBe(4);
    expect(result.message).toContain('Replanned Truck 101');
    expect(vehicle.status).toBe('driving');
    expect(vehicle.alert).toBeNull();
    expect(vehicle.path).toEqual([{ x: 2, y: 2 }, { x: 2, y: 1 }, { x: 1, y: 1 }]);
    expect(vehicle.units[0].cargo).toEqual(cargo);
    expect(getVehicleCargoCounts(vehicle)).toEqual({ grain: 4 });

    // Tick forward: the truck arrives without losing cargo.
    for (let i = 0; i < 60 && vehicle.status !== 'dwelling'; i++) {
      tickVehicle(vehicle, fleet, machines, openWorld, TRUCK_OPTIONS);
    }
    expect(vehicle.status).toBe('dwelling');
    expect(vehicle.tile).toEqual({ x: 1, y: 1 });
    expect(totalVehicleCargo(vehicle)).toBe(4);

    // Replan failure cases.
    const noRoute = recoverVehicle(fleet, machines, openWorld, TRUCK_OPTIONS, 999, 'replan');
    expect(noRoute.ok).toBe(false);
    expect(noRoute.message).toBe('Vehicle 999 not found.');
    const idleVehicle = truck(102);
    const fleetWithIdle = makeFleetState([vehicle, idleVehicle], [route]);
    const idleResult = recoverVehicle(fleetWithIdle, machines, openWorld, TRUCK_OPTIONS, 102, 'replan');
    expect(idleResult.ok).toBe(false);
    expect(idleResult.message).toBe('Truck 102 has no route.');
    const wrongRoute = makeRoute(2, 'Rail Line', 'train', [makeOrder(511, 201, 1, 1)]);
    const wrongVehicle = truck(103, { routeId: 2, status: 'driving' });
    const wrongFleet = makeFleetState([wrongVehicle], [wrongRoute]);
    const wrongResult = recoverVehicle(wrongFleet, machines, openWorld, TRUCK_OPTIONS, 103, 'replan');
    expect(wrongResult.ok).toBe(false);
    expect(wrongResult.message).toBe('Route Rail Line is a train route, not a truck route.');
    const missingRouteVehicle = truck(104, { routeId: 555, status: 'driving' });
    const missingResult = recoverVehicle(makeFleetState([missingRouteVehicle], []), machines, openWorld, TRUCK_OPTIONS, 104, 'replan');
    expect(missingResult.ok).toBe(false);
    expect(missingResult.message).toBe('Route 555 is missing.');
  });

  test('skip moves past the blocked order and keeps cargo', () => {
    const route = makeRoute(1, 'Three Stop', 'truck', [
      makeOrder(601, 101, 1, 1),
      makeOrder(602, 102, 2, 2, { status: 'invalid' }),
      makeOrder(603, 103, 1, 4),
    ]);
    const stops = [makeStop(101, 1, 1), makeStop(102, 2, 2), makeStop(103, 1, 4)];
    const cargo = { typeId: 'grain', amount: 4 };
    const vehicle = truck(111, { routeId: 1, tile: { x: 1, y: 1 }, cargo, status: 'idle', currentOrder: 0 });
    const fleet = makeFleetState([vehicle], [route]);
    const machines: MachineStore = createMachineStore();
    const world = roadWorld([[1, 1], [1, 2], [1, 3], [1, 4]], stops);

    // Let the machine record the current order ID first.
    tickVehicle(vehicle, fleet, machines, world, TRUCK_OPTIONS);
    expect(machines.get(111)?.currentOrderId).toBe(601);

    const result = recoverVehicle(fleet, machines, world, TRUCK_OPTIONS, 111, 'skip');
    expect(result.ok).toBe(true);
    expect(result.action).toBe('skip');
    expect(result.orderIndex).toBe(2);
    expect(result.routeId).toBe(1);
    expect(result.message).toBe('Skipped Truck 111 to stop 103. Cargo stays on board.');
    expect(vehicle.currentOrder).toBe(2);
    expect(vehicle.status).toBe('idle');
    expect(vehicle.units[0].cargo).toEqual(cargo);
    expect(totalVehicleCargo(vehicle)).toBe(4);

    // Next tick plans the next valid order (the invalid order is skipped).
    tickVehicle(vehicle, fleet, machines, world, TRUCK_OPTIONS);
    expect(vehicle.currentOrder).toBe(2);
    expect(machines.get(111)?.currentOrderId).toBe(603);
    expect(vehicle.status).toBe('driving');
    expect(vehicle.path[vehicle.path.length - 1]).toEqual({ x: 1, y: 4 });
    expect(vehicle.units[0].cargo).toEqual(cargo);

    // Skip fails when there is no other valid order to move to.
    const singleRoute = makeRoute(2, 'Single Stop', 'truck', [
      makeOrder(611, 101, 1, 1),
      makeOrder(612, 102, 2, 2, { status: 'invalid' }),
    ]);
    const single = truck(112, { routeId: 2, tile: { x: 1, y: 1 }, cargo, status: 'idle', currentOrder: 0 });
    const singleFleet = makeFleetState([single], [singleRoute]);
    const singleMachines = createMachineStore();
    const singleResult = recoverVehicle(singleFleet, singleMachines, world, TRUCK_OPTIONS, 112, 'skip');
    expect(singleResult.ok).toBe(false);
    expect(singleResult.message).toBe('No other valid order to skip to on Route Single Stop.');
    expect(single.currentOrder).toBe(0);
    expect(totalVehicleCargo(single)).toBe(4);

    // Skip fails with an empty route or no current order.
    const emptyRoute = makeRoute(3, 'Empty Route', 'truck', []);
    const emptyVehicle = truck(113, { routeId: 3, status: 'idle', currentOrder: -1 });
    const emptyResult = recoverVehicle(makeFleetState([emptyVehicle], [emptyRoute]), createMachineStore(), world, TRUCK_OPTIONS, 113, 'skip');
    expect(emptyResult.ok).toBe(false);
    expect(emptyResult.message).toBe('Route Empty Route has no orders to skip.');
    const noCurrent = truck(114, { routeId: 1, status: 'idle', currentOrder: -1 });
    const noCurrentResult = recoverVehicle(makeFleetState([noCurrent], [route]), createMachineStore(), world, TRUCK_OPTIONS, 114, 'skip');
    expect(noCurrentResult.ok).toBe(false);
    expect(noCurrentResult.message).toBe('Truck 114 has no current order to skip.');

    // Skip follows group shared orders and leaves the route plan untouched.
    const sharedOrders: RouteOrder[] = [makeOrder(621, 101, 1, 1), makeOrder(622, 103, 1, 4)];
    const groups: RouteGroup[] = [{ id: 9, name: 'Shared', routeIds: [4], vehicleIds: [], sharedOrders, color: null }];
    const sharedRoute = makeRoute(4, 'Shared Route', 'truck', [makeOrder(631, 102, 2, 2)], 9);
    const sharedVehicle = truck(115, { routeId: 4, groupId: 9, tile: { x: 1, y: 1 }, cargo, status: 'idle', currentOrder: 0 });
    const sharedFleet = makeFleetState([sharedVehicle], [sharedRoute], groups);
    const sharedResult = recoverVehicle(sharedFleet, createMachineStore(), world, TRUCK_OPTIONS, 115, 'skip');
    expect(sharedResult.ok).toBe(true);
    expect(sharedResult.orderIndex).toBe(1);
    expect(sharedResult.message).toBe('Skipped Truck 115 to stop 103. Cargo stays on board.');
    expect(sharedRoute.orders.map((order) => order.id)).toEqual([631]);
    expect(groups[0].sharedOrders?.map((order) => order.id)).toEqual([621, 622]);
    expect(totalVehicleCargo(sharedVehicle)).toBe(4);
  });

  test('release unassigns the vehicle and keeps its cargo', () => {
    const route = makeRoute(1, 'Town Line', 'truck', [makeOrder(701, 101, 1, 1)]);
    const groups: RouteGroup[] = [{ id: 5, name: 'Chain', routeIds: [1], vehicleIds: [121], sharedOrders: null, color: null }];
    const cargo = { typeId: 'grain', amount: 4 };
    const vehicle = truck(121, { routeId: 1, groupId: 5, tile: { x: 1, y: 1 }, cargo, status: 'driving', alert: 'Stuck.' });
    const fleet = makeFleetState([vehicle], [route], groups);
    const machines = createMachineStore();
    const world = roadWorld([[1, 1]], [makeStop(101, 1, 1)]);

    const result = recoverVehicle(fleet, machines, world, NO_HANDLERS, 121, 'release');
    expect(result.ok).toBe(true);
    expect(result.action).toBe('release');
    expect(result.routeId).toBeNull();
    expect(result.orderIndex).toBe(-1);
    expect(result.message).toBe('Released Truck 121 from Route Town Line. Cargo stays on board.');
    expect(result.cargoUnitsBefore).toBe(4);
    expect(result.cargoUnitsAfter).toBe(4);
    expect(vehicle.routeId).toBeNull();
    expect(vehicle.groupId).toBeNull();
    expect(vehicle.currentOrder).toBe(-1);
    expect(vehicle.status).toBe('idle');
    expect(vehicle.alert).toBeNull();
    expect(vehicle.path).toEqual([]);
    expect(vehicle.units[0].cargo).toEqual(cargo);
    expect(getVehicleCargoCounts(vehicle)).toEqual({ grain: 4 });
    // The group and route plans are not edited by release.
    expect(route.orders).toHaveLength(1);
    expect(groups[0].vehicleIds).toEqual([121]);

    // Releasing again is safe and keeps cargo.
    const again = recoverVehicle(fleet, machines, world, NO_HANDLERS, 121, 'release');
    expect(again.ok).toBe(true);
    expect(again.message).toBe('Released Truck 121. Cargo stays on board.');
    expect(totalVehicleCargo(vehicle)).toBe(4);

    // Release works for a vehicle on a missing or wrong-kind route too.
    const wrongVehicle = truck(122, { routeId: 2, cargo, status: 'idle' });
    const missingRouteVehicle = truck(123, { routeId: 777, cargo, status: 'idle' });
    const wrongResult = recoverVehicle(makeFleetState([wrongVehicle], [makeRoute(2, 'Rail', 'train', [])]), machines, world, NO_HANDLERS, 122, 'release');
    expect(wrongResult.ok).toBe(true);
    expect(wrongResult.routeId).toBeNull();
    expect(wrongVehicle.routeId).toBeNull();
    expect(totalVehicleCargo(wrongVehicle)).toBe(4);
    const missingResult = recoverVehicle(makeFleetState([missingRouteVehicle], []), machines, world, NO_HANDLERS, 123, 'release');
    expect(missingResult.ok).toBe(true);
    expect(missingResult.message).toBe('Released Truck 123. Cargo stays on board.');
    expect(totalVehicleCargo(missingRouteVehicle)).toBe(4);

    // Releasing a train keeps all wagon cargo.
    const railCargoTrain = makeVehicle(124, 'Train 124', 'train', LOCO_TYPE, [
      makeUnit(1240, LOCO_TYPE),
      makeUnit(1241, 'open_wagon', { typeId: 'grain', amount: 12 }),
      makeUnit(1242, 'open_wagon', { typeId: 'grain', amount: 8 }),
    ], { routeId: 3, status: 'driving' });
    const railRoute = makeRoute(3, 'Rail', 'train', [makeOrder(711, 201, 0, 0)]);
    const trainResult = recoverVehicle(makeFleetState([railCargoTrain], [railRoute]), createMachineStore(), world, NO_HANDLERS, 124, 'release');
    expect(trainResult.ok).toBe(true);
    expect(trainResult.cargoUnitsBefore).toBe(20);
    expect(trainResult.cargoUnitsAfter).toBe(20);
    expect(getVehicleCargoCounts(railCargoTrain)).toEqual({ grain: 20 });
    expect(railCargoTrain.units[1].cargo).toEqual({ typeId: 'grain', amount: 12 });
    expect(railCargoTrain.units[2].cargo).toEqual({ typeId: 'grain', amount: 8 });
  });

  test('group recovery applies one action to every vehicle and validates input', () => {
    const route = makeRoute(1, 'Town Line', 'truck', [makeOrder(801, 101, 1, 1), makeOrder(802, 102, 4, 1)]);
    const stops = [makeStop(101, 1, 1), makeStop(102, 4, 1)];
    const cargo = { typeId: 'grain', amount: 4 };
    const vehicles = [
      truck(131, { routeId: 1, tile: { x: 2, y: 2 }, cargo, status: 'idle' }),
      truck(132, { routeId: 1, tile: { x: 2, y: 2 }, cargo, status: 'idle' }),
    ];
    const fleet = makeFleetState(vehicles, [route]);
    const machines = createMachineStore();
    tickVehicle(vehicles[0], fleet, machines, roadWorld([], stops), TRUCK_OPTIONS);
    tickVehicle(vehicles[1], fleet, machines, roadWorld([], stops), TRUCK_OPTIONS);
    const report = buildFleetAlerts({ vehicles, routes: [route], stops });
    const group = report.groups[0];
    expect(group.kind).toBe('broken_path');
    expect(group.vehicleIds).toEqual([131, 132]);

    const openWorld = roadWorld([[2, 2], [1, 1], [2, 1], [3, 1], [4, 1]], stops);
    const results = recoverVehicles(fleet, machines, openWorld, TRUCK_OPTIONS, group.vehicleIds, 'replan');
    expect(results).toHaveLength(2);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(results.map((result) => result.vehicleId)).toEqual([131, 132]);
    expect(vehicles.every((vehicle) => vehicle.status === 'driving')).toBe(true);
    expect(vehicles.every((vehicle) => vehicle.units[0].cargo?.amount === 4)).toBe(true);
    expect(buildFleetAlerts({ vehicles, routes: [route], stops }).alerts).toEqual([]);

    // Group skip on another pair.
    const skipPair = [
      truck(133, { routeId: 1, tile: { x: 1, y: 1 }, cargo, status: 'idle', currentOrder: 0 }),
      truck(134, { routeId: 1, tile: { x: 1, y: 1 }, cargo, status: 'idle', currentOrder: 0 }),
    ];
    const skipFleet = makeFleetState(skipPair, [route]);
    const skipResults = recoverVehicles(skipFleet, createMachineStore(), openWorld, TRUCK_OPTIONS, [133, 134], 'skip');
    expect(skipResults.every((result) => result.ok)).toBe(true);
    expect(skipPair.every((vehicle) => vehicle.currentOrder === 1)).toBe(true);
    expect(skipPair.every((vehicle) => vehicle.units[0].cargo?.amount === 4)).toBe(true);

    // Missing vehicle in a group returns a failed entry without touching the rest.
    const mixedResults = recoverVehicles(fleet, machines, openWorld, TRUCK_OPTIONS, [131, 999], 'release');
    expect(mixedResults.map((result) => result.ok)).toEqual([true, false]);
    expect(vehicles[0].routeId).toBeNull();
    expect(totalVehicleCargo(vehicles[0])).toBe(4);

    // Cargo helpers handle multi-unit trains and zero amounts.
    const helperTrain = makeVehicle(141, 'Train 141', 'train', LOCO_TYPE, [
      makeUnit(1410, LOCO_TYPE),
      makeUnit(1411, 'open_wagon', { typeId: 'grain', amount: 5 }),
      makeUnit(1412, 'open_wagon', { typeId: 'grain', amount: 7 }),
      makeUnit(1413, 'van_wagon', { typeId: 'mail', amount: 0 }),
    ]);
    expect(getVehicleCargoCounts(helperTrain)).toEqual({ grain: 12 });
    expect(totalVehicleCargo(helperTrain)).toBe(12);
    expect(getVehicleCargoCounts(truck(142))).toEqual({});

    // Recovery action list and guard.
    expect([...ALERT_RECOVERY_ACTIONS]).toEqual(['replan', 'skip', 'release']);
    expect(isAlertRecoveryAction('replan')).toBe(true);
    expect(isAlertRecoveryAction('sell')).toBe(false);
    expect(isAlertRecoveryAction(null)).toBe(false);

    // Bad recovery inputs throw clear errors.
    expect(() => recoverVehicle(null as unknown as FleetState, machines, openWorld, TRUCK_OPTIONS, 131, 'replan')).toThrow(TypeError);
    expect(() => recoverVehicle({ vehicles: [] } as unknown as FleetState, machines, openWorld, TRUCK_OPTIONS, 131, 'replan')).toThrow(TypeError);
    expect(() => recoverVehicle(fleet, [] as unknown as MachineStore, openWorld, TRUCK_OPTIONS, 131, 'replan')).toThrow(TypeError);
    expect(() => recoverVehicle(fleet, machines, { mapSize: 0 }, TRUCK_OPTIONS, 131, 'replan')).toThrow(TypeError);
    expect(() => recoverVehicle(fleet, machines, openWorld, {} as StateMachineOptions, 131, 'replan')).toThrow(TypeError);
    expect(() => recoverVehicle(fleet, machines, openWorld, TRUCK_OPTIONS, 0, 'replan')).toThrow(TypeError);
    expect(() => recoverVehicle(fleet, machines, openWorld, TRUCK_OPTIONS, 131, 'teleport' as never)).toThrow(TypeError);
    expect(() => recoverVehicles(fleet, machines, openWorld, TRUCK_OPTIONS, 'bad' as unknown as number[], 'replan')).toThrow(TypeError);
    expect(() => recoverVehicles(fleet, machines, openWorld, TRUCK_OPTIONS, [0], 'replan')).toThrow(TypeError);
    expect(() => recoverVehicles(fleet, machines, openWorld, TRUCK_OPTIONS, [1.5], 'replan')).toThrow(TypeError);
    expect(() => recoverVehicles(fleet, machines, openWorld, TRUCK_OPTIONS, [131], 'teleport' as never)).toThrow(TypeError);
  });
});

// --- Panel tests ---

function makePanelFixture() {
  const route = makeRoute(1, 'Route 7', 'truck', [makeOrder(801, 101, 1, 1), makeOrder(802, 102, 5, 1)]);
  const fullRoute = makeRoute(2, 'Route 8', 'truck', [makeOrder(811, 201, 1, 1)]);
  const stops = [
    makeStop(101, 1, 1, { name: 'Stop A' }),
    makeStop(102, 5, 1, { name: 'Stop B' }),
    makeStop(201, 1, 1, { name: 'Store Yard', storageCapacity: 50, storedUnits: 50 }),
  ];
  const vehicles = [
    truck(151, { routeId: 1, status: 'waitingForRoute', alert: 'No route to stop 101 at (1,1). Waiting for a road connection.' }),
    truck(152, { routeId: 1, status: 'waitingForRoute', alert: 'No route to stop 101 at (1,1). Waiting for a road connection.' }),
    truck(153, { routeId: 2, status: 'driving' }),
    truck(154),
  ];
  return { report: buildFleetAlerts({ vehicles, routes: [route, fullRoute], stops }), vehicles, routes: [route, fullRoute], stops };
}

describe('FLT-012 fleet alerts panel', () => {
  test('renders grouped alerts with messages, vehicles and fix buttons', () => {
    const { report } = makePanelFixture();
    const selectedGroups: string[] = [];
    const recoveredVehicles: Array<{ id: number; action: string }> = [];
    const recoveredGroups: Array<{ ids: readonly number[]; action: string }> = [];
    const fixes: Array<{ action: string; groupId: string }> = [];
    const callbacks: FleetAlertsCallbacks = {
      onSelectGroup: (id) => selectedGroups.push(id),
      onRecoverVehicle: (id, action) => recoveredVehicles.push({ id, action }),
      onRecoverGroup: (ids, action) => recoveredGroups.push({ ids, action }),
      onFix: (fix, group) => fixes.push({ action: fix.action, groupId: group.id }),
    };
    const panel = createFleetAlertsPanel(callbacks);
    expect(panel).toBeInstanceOf(FleetAlertsPanel);
    expect(panel.id).toBe('fleetAlerts');
    expect(formatAlertSummary(report)).toBe('4 alerts in 3 groups · 4 vehicles need help');
    expect(() => panel.mount(null as unknown as HTMLElement)).toThrow(TypeError);
    expect(() => panel.update(null as unknown as never)).toThrow(TypeError);

    const root = fakeRoot();
    panel.mount(root);
    expect(root.children).toHaveLength(0);
    panel.update(report);
    expect(panel.getView()).toBe(report);
    expect(panel.getRenderCount()).toBe(1);

    expect(oneByClass(root, 'fleet-alerts-summary').textContent).toBe('4 alerts in 3 groups · 4 vehicles need help');
    expect(oneByClass(root, 'fleet-alert-kinds').textContent).toBe('Broken path 2 · Stop is full 1 · Idle 1');

    const cards = byClass(root, 'fleet-alert-group');
    expect(cards.map((card) => card.dataset.kind)).toEqual(['broken_path', 'full_stop', 'idle']);
    const brokenCard = cards[0];
    expect(brokenCard.dataset.groupId).toBe('broken_path:1:101');
    expect(brokenCard.classList.contains('kind-broken_path')).toBe(true);
    expect(brokenCard.children[0].children[0].textContent).toBe('2 vehicles on Route 7 wait at Stop A');
    expect(brokenCard.children[0].children[1].textContent).toBe('2');
    expect(byClass(brokenCard, 'fleet-alert-message').map((row) => row.textContent)).toEqual([
      'No route to stop 101 at (1,1). Waiting for a road connection.',
    ]);
    const vehicleRows = byClass(brokenCard, 'fleet-alert-vehicle');
    expect(vehicleRows.map((row) => row.dataset.vehicleId)).toEqual(['151', '152']);
    expect(vehicleRows[0].children[0].textContent).toBe(
      'Truck 151: No route to stop 101 at (1,1). Waiting for a road connection.',
    );
    expect(byClass(vehicleRows[0], 'fleet-alert-recover').map((button) => button.dataset.recovery)).toEqual(['replan', 'skip']);
    expect(byClass(brokenCard, 'fleet-alert-fix').map((button) => button.dataset.fix)).toEqual(['replan', 'skip']);

    const fullCard = cards[1];
    expect(fullCard.children[0].children[0].textContent).toBe('1 vehicle on Route 8: Store Yard is full');
    expect(byClass(fullCard, 'fleet-alert-fix').map((button) => button.dataset.fix)).toEqual([
      'skip',
      'change_order_rule',
    ]);
    expect(byClass(fullCard, 'fleet-alert-fix').map((button) => button.dataset.automatic)).toEqual(['true', 'false']);
    expect(byClass(fullCard, 'fleet-alert-vehicle')[0].children.length).toBe(2);
    expect(byClass(cards[2], 'fleet-alert-vehicle')[0].children.length).toBe(1);

    // Vehicle level recovery button.
    byClass(vehicleRows[0], 'fleet-alert-recover')[0].click();
    expect(recoveredVehicles).toEqual([{ id: 151, action: 'replan' }]);
    byClass(vehicleRows[1], 'fleet-alert-recover')[1].click();
    expect(recoveredVehicles[1]).toEqual({ id: 152, action: 'skip' });

    // Group level automatic fix calls onRecoverGroup with the group vehicle IDs.
    byClass(brokenCard, 'fleet-alert-fix')[0].click();
    expect(recoveredGroups).toEqual([{ ids: [151, 152], action: 'replan' }]);
    // Group level non-automatic fix calls onFix.
    byClass(fullCard, 'fleet-alert-fix')[1].click();
    expect(fixes).toEqual([{ action: 'change_order_rule', groupId: 'full_stop:2:201' }]);
  });

  test('selection, re-render skipping, mount reuse, unmount and empty state', () => {
    const { report } = makePanelFixture();
    const selectedGroups: string[] = [];
    const recoveredGroups: Array<{ ids: readonly number[]; action: string }> = [];
    const panel = new FleetAlertsPanel({
      onSelectGroup: (id) => selectedGroups.push(id),
      onRecoverGroup: (ids, action) => recoveredGroups.push({ ids, action }),
    });
    const root = fakeRoot();
    panel.mount(root);
    panel.update(report);
    expect(panel.getRenderCount()).toBe(1);

    // Same report object or identical data does not rebuild the DOM.
    panel.update(report);
    panel.update(makePanelFixture().report);
    expect(panel.getRenderCount()).toBe(1);

    const cards = byClass(root, 'fleet-alert-group');
    const select = byClass(cards[0], 'fleet-alert-select')[0];
    select.click();
    expect(panel.getSelectedGroupId()).toBe('broken_path:1:101');
    expect(selectedGroups).toEqual(['broken_path:1:101']);
    expect(cards[0].classList.contains('selected')).toBe(true);
    expect(cards[1].classList.contains('selected')).toBe(false);
    select.click();
    expect(selectedGroups).toEqual(['broken_path:1:101', 'broken_path:1:101']);
    expect(panel.selectGroup('full_stop:2:201')).toBe(true);
    expect(panel.getSelectedGroupId()).toBe('full_stop:2:201');
    expect(selectedGroups).toEqual(['broken_path:1:101', 'broken_path:1:101', 'full_stop:2:201']);
    expect(cards[0].classList.contains('selected')).toBe(false);
    expect(cards[1].classList.contains('selected')).toBe(true);
    expect(panel.selectGroup('missing')).toBe(false);
    expect(panel.selectGroup(null)).toBe(true);
    expect(panel.getSelectedGroupId()).toBeNull();
    expect(byClass(root, 'fleet-alert-group').every((card) => !card.classList.contains('selected'))).toBe(true);

    // Selection survives a re-render when the group still exists.
    panel.selectGroup('broken_path:1:101');
    const changed = buildFleetAlerts({
      vehicles: [truck(151, { routeId: 1, status: 'waitingForRoute', alert: 'No route to stop 101 at (1,1). Waiting for a road connection.' })],
      routes: makePanelFixture().routes,
      stops: makePanelFixture().stops,
    });
    panel.update(changed);
    expect(panel.getRenderCount()).toBe(2);
    expect(oneByClass(root, 'fleet-alerts-summary').textContent).toBe('1 alert in 1 group · 1 vehicle needs help');
    expect(byClass(root, 'fleet-alert-group')).toHaveLength(1);
    expect(oneByClass(root, 'fleet-alert-group').classList.contains('selected')).toBe(true);
    expect(panel.getSelectedGroupId()).toBe('broken_path:1:101');

    // Mounting on the same root again does not duplicate the panel or the click listener.
    panel.mount(root);
    expect(byClass(root, 'fleet-alerts')).toHaveLength(1);
    expect(panel.getRenderCount()).toBe(3);
    panel.update(changed);
    expect(panel.getRenderCount()).toBe(3);
    byClass(byClass(root, 'fleet-alert-group')[0], 'fleet-alert-fix')[0].click();
    expect(recoveredGroups).toEqual([{ ids: [151], action: 'replan' }]);

    // Unmount clears the DOM and stops callbacks from old buttons.
    panel.unmount();
    expect(root.children).toHaveLength(0);
    panel.update(changed);
    expect(byClass(root, 'fleet-alert-group')).toHaveLength(0);

    // Empty report state.
    panel.unmount();
    const emptyPanel = createFleetAlertsPanel();
    const emptyRoot = fakeRoot();
    const emptyReport = buildFleetAlerts({ vehicles: [], routes: [] });
    expect(formatAlertSummary(emptyReport)).toBe('No fleet alerts.');
    emptyPanel.mount(emptyRoot);
    emptyPanel.update(emptyReport);
    expect(oneByClass(emptyRoot, 'fleet-alerts-summary').textContent).toBe('No fleet alerts.');
    expect(oneByClass(emptyRoot, 'fleet-alerts-empty').textContent).toBe('No fleet alerts.');
    expect(byClass(emptyRoot, 'fleet-alert-group')).toEqual([]);
    // Remounting renders the latest view again.
    const againRoot = fakeRoot();
    panel.mount(againRoot);
    expect(byClass(againRoot, 'fleet-alert-group')).toHaveLength(1);
  });

  test('source purity holds for the alert engine and panel', () => {
    const alertsSource = readFileSync(
      fileURLToPath(new URL('../../../src/sim/fleet/alerts.ts', import.meta.url)),
      'utf8',
    );
    const panelSource = readFileSync(
      fileURLToPath(new URL('../../../src/ui/panels/fleetAlerts.ts', import.meta.url)),
      'utf8',
    );
    expect(alertsSource).not.toMatch(/from\s+['"]three/);
    expect(alertsSource).not.toMatch(/\/render\//);
    expect(alertsSource).not.toMatch(/from\s+['"]\.\.\/\.\.\/ui\//);
    expect(panelSource).not.toMatch(/from\s+['"]three/);
    expect(panelSource).not.toMatch(/\/render\//);
    expect(panelSource).not.toMatch(/innerHTML/);
    expect(panelSource).not.toMatch(/requestAnimationFrame/);
  });
});
