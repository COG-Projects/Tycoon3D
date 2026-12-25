import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CARGO_TYPES } from '../../src/data/cargoTypes';
import { getOrientation } from '../../src/data/orientation';
import { buyVehicle } from '../../src/sim/fleet/actions';
import { findTruckMirror } from '../../src/sim/fleet/state';
import type { VehicleState } from '../../src/sim/fleet/types';
import { DEFAULT_WAIT_TICKS } from '../../src/sim/fleet/orders';
import { getRouteConditionalOrders, validateRoutePlan } from '../../src/sim/routes/plans';
import { Simulation } from '../../src/sim/simulation';
import { FleetWiringController } from '../../src/ui/panels/fleetWiring';
import { OrderWiringController } from '../../src/ui/panels/orderWiring';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const readMainWithWiring = (): string =>
  [
    '../../src/main.ts',
    '../../src/app/wiring/hudPanels.ts',
    '../../src/app/wiring/inputTools.ts',
    '../../src/app/wiring/buildTools.ts',
    '../../src/app/wiring/settingsCamera.ts',
    '../../src/app/wiring/saveMenu.ts',
    '../../src/app/wiring/frameGlue.ts',
  ]
    .map((rel) => fileURLToPath(new URL(rel, import.meta.url)))
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n'))
    .join('\n');

class FakeClassList {
  constructor(private readonly el: FakeElement) {}
  private tokens(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }
  add(...names: string[]): void {
    const tokens = this.tokens();
    for (const name of names) if (!tokens.includes(name)) tokens.push(name);
    this.el.className = [...new Set(tokens)].join(' ');
  }
  remove(...names: string[]): void {
    this.el.className = this.tokens().filter((name) => !names.includes(name)).join(' ');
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
  placeholder = '';
  disabled = false;
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: (event: unknown) => void }> = [];
  readonly classList = new FakeClassList(this);

  constructor(readonly tagName: string) {}

  addEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.push({ type, fn });
  }
  removeEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners = this.listeners.filter((listener) => listener.type !== type || listener.fn !== fn);
  }
  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      if (node.parent) {
        node.parent.children = node.parent.children.filter((child) => child !== node);
      }
      node.parent = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    if (nodes.length > 0) this.append(...nodes);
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

function fakeEl(tag = 'div'): FakeElement {
  return new FakeDocument().createElement(tag);
}

function allText(root: FakeElement): string {
  let text = root.textContent ?? '';
  for (const child of root.children) text += '\n' + allText(child);
  return text;
}

function makeSim(): Simulation {
  const sim = Simulation.newGame(31);
  const size = sim.state.mapSize;
  sim.state.money = 50_000_000;
  sim.state.nextId = Math.max(sim.state.nextId, 5000);
  sim.state.roads = new Array<boolean>(size * size).fill(false);
  sim.state.routes = [];
  sim.state.groups = [];
  sim.state.depots.push({ id: 1, tile: { x: 10, y: 10 }, orientation: 1 });
  const entry = getOrientation(1);
  sim.state.roads[(10 + entry.dy) * size + (10 + entry.dx)] = true;
  sim.state.stations = [];
  return sim;
}

function addStation(sim: Simulation, id: number, x: number, y: number): void {
  sim.state.stations.push({ id, tile: { x, y }, orientation: 0, industryId: null, waiting: 0 });
}

function addTruck(sim: Simulation): VehicleState {
  const result = buyVehicle(sim.state, { transport: 'truck', typeId: 'small_truck', depotId: 1 });
  expect(result.ok).toBe(true);
  const vehicles = sim.state.vehicles;
  return vehicles[vehicles.length - 1] as VehicleState;
}

interface TestRoute {
  id: number;
  name: string;
  transport: 'truck';
  orders: Array<Record<string, unknown>>;
  groupId: number | null;
}

function addRoute(sim: Simulation, id = 900, name = 'Test Route'): TestRoute {
  const route: TestRoute = { id, name, transport: 'truck', orders: [], groupId: null };
  sim.state.routes.push(route as never);
  return route;
}

interface WiringLog {
  notes: string[];
  focuses: number[];
  orders: Array<[number, number]>;
  edited: number[];
}

function makeWiring(sim: Simulation): {
  fleet: FleetWiringController;
  order: OrderWiringController;
  root: FakeElement;
  log: WiringLog;
} {
  const log: WiringLog = { notes: [], focuses: [], orders: [], edited: [] };
  const fleet = new FleetWiringController({
    sim,
    notify: (text, kind) => log.notes.push(`${kind ?? 'info'}:${text}`),
    focusVehicle: (vehicle) => log.focuses.push(vehicle.id),
    followVehicle: () => ({ ok: true }),
    openOrders: (vehicleId, routeId) => log.orders.push([vehicleId, routeId]),
  });
  const order = new OrderWiringController({
    sim,
    notify: (text, kind) => log.notes.push(`${kind ?? 'info'}:${text}`),
    getSelectedVehicleId: () => fleet.fleetPanel.getSelectedId(),
    getSelectedRouteId: () => fleet.routePanel.getSelectedRouteId(),
    onEdited: (routeId) => log.edited.push(routeId),
  });
  const root = fakeEl();
  order.attach(root as unknown as HTMLElement);
  return { fleet, order, root, log };
}

describe('UI-022 order editor selection wiring', () => {
  test('selecting a route in the live route panel opens the full order editor', () => {
    const sim = makeSim();
    addStation(sim, 701, 5, 5);
    addStation(sim, 702, 7, 8);
    addRoute(sim, 900);
    const { fleet, order, root } = makeWiring(sim);
    fleet.mountRoutes(fakeEl() as unknown as HTMLElement);
    order.setActivePanel('routes');
    expect(order.getCurrentRouteId()).toBeNull();
    expect(allText(root)).toContain('Select a vehicle or route to edit its orders.');

    expect(fleet.routePanel.selectRoute(900)).toBe(true);
    order.sync();
    const view = order.editor.getView();
    expect(view).not.toBeNull();
    expect(view?.routeId).toBe(900);
    expect(view?.routeName).toBe('Test Route');
    expect(view?.canAdd).toBe(true);
    expect(view?.stops.map((stop) => stop.id)).toEqual([701, 702]);
    expect(view?.stops[0]?.name).toBe('Truck stop (5,5)');
    expect(view?.stops[1]?.tile).toEqual({ x: 7, y: 8 });
    const rules = view?.ruleOptions.map((option) => option.rule) ?? [];
    for (const rule of ['load', 'full', 'noLoad', 'skip', 'wait', 'transfer']) {
      expect(rules).toContain(rule as never);
    }
    expect(view?.cargoOptions.length).toBe(CARGO_TYPES.length);
    expect(view?.cargoOptions[0]?.id).toBe(CARGO_TYPES[0]?.id);
    expect(allText(root)).toContain('Orders — Test Route');
    expect(allText(root)).toContain('Add stop');
    expect(order.getSource()).toBe('route');
    expect(order.getCurrentRouteId()).toBe(900);
  });

  test('shows noUnload and skipAlways labels and applies them from the live editor', () => {
    const sim = makeSim();
    addStation(sim, 701, 5, 5);
    addStation(sim, 702, 7, 8);
    const route = addRoute(sim, 901, 'Rule Route');
    route.orders = [
      {
        id: 1,
        stopId: 701,
        tile: { x: 5, y: 5 },
        load: 'noUnload',
        status: 'active',
        ghostTicks: 0,
        waitTicks: 0,
        cargoId: null,
      },
      {
        id: 2,
        stopId: 702,
        tile: { x: 7, y: 8 },
        load: 'skipAlways',
        status: 'active',
        ghostTicks: 0,
        waitTicks: 0,
        cargoId: null,
      },
    ];
    const { fleet, order, root } = makeWiring(sim);
    fleet.mountRoutes(fakeEl() as unknown as HTMLElement);
    order.setActivePanel('routes');
    expect(fleet.routePanel.selectRoute(901)).toBe(true);
    order.sync();
    const view = order.editor.getView();
    expect(view?.orders[0]?.loadLabel).toBe('No unload');
    expect(view?.orders[0]?.summary).toBe('No unload');
    expect(view?.orders[1]?.loadLabel).toBe('Skip always');
    expect(view?.orders[1]?.summary).toBe('Skip always');
    const rules = view?.ruleOptions.map((option) => option.rule) ?? [];
    expect(rules).toContain('noUnload' as never);
    expect(rules).toContain('skipAlways' as never);
    expect(allText(root)).toContain('No unload');
    expect(allText(root)).toContain('Skip always');

    // The live editor accepts both new rules and saves them through the wiring.
    expect(order.editor.setRule(0, 'load')).toBe(true);
    expect(route.orders[0]?.load).toBe('load');
    expect(order.editor.setRule(0, 'noUnload')).toBe(true);
    expect(route.orders[0]?.load).toBe('noUnload');
    expect(order.editor.setRule(0, 'skipAlways')).toBe(true);
    expect(route.orders[0]?.load).toBe('skipAlways');
  });

  test('edits opened from a route show wait ticks and cargo filters in the editor', () => {
    const sim = makeSim();
    addStation(sim, 701, 5, 5);
    addRoute(sim, 900);
    const { order, root } = makeWiring(sim);
    order.setActivePanel('routes');
    expect(order.openRoute(900)).toBe(true);
    expect(order.editor.addStop(701)).toBe(true);
    expect(order.editor.setRule(0, 'wait')).toBe(true);
    const view = order.editor.getView();
    expect(view?.orders[0]?.load).toBe('wait');
    expect(view?.orders[0]?.usesWaitTicks).toBe(true);
    expect(view?.orders[0]?.waitTicks).toBe(DEFAULT_WAIT_TICKS);
    expect(allText(root)).toContain('Wait ticks');
    expect(order.editor.setRule(0, 'load')).toBe(true);
    expect(order.editor.setCargoFilter(0, 'grain')).toBe(true);
    const after = order.editor.getView();
    expect(after?.orders[0]?.allowsCargoFilter).toBe(true);
    expect(after?.orders[0]?.cargoId).toBe('grain');
    expect(after?.orders[0]?.cargoName).toBeTruthy();
    expect(allText(root)).toContain('Cargo');
  });

  test('selecting a vehicle opens the editor for its route and reports missing routes', () => {
    const sim = makeSim();
    addStation(sim, 701, 5, 5);
    addRoute(sim, 900);
    const vehicle = addTruck(sim);
    const { fleet, order, root, log } = makeWiring(sim);
    fleet.mountFleet(fakeEl() as unknown as HTMLElement);
    order.setActivePanel('fleet');
    expect(fleet.fleetPanel.assignRoute(900)).toBe(false);
    expect(fleet.fleetPanel.selectVehicle(vehicle.id)).toBe(true);
    // The vehicle has no route yet: the editor shows a hint and the toast explains why.
    order.sync();
    expect(order.getCurrentRouteId()).toBeNull();
    expect(order.getSource()).toBeNull();
    expect(log.notes.some((note) => note.startsWith('info:') && note.includes('has no route yet'))).toBe(true);
    expect(allText(root)).toContain('Select a vehicle or route to edit its orders.');

    fleet.refreshFleet();
    expect(fleet.fleetPanel.assignRoute(900)).toBe(true);
    fleet.refreshFleet();
    fleet.fleetPanel.clearSelection();
    order.sync();
    fleet.fleetPanel.selectVehicle(vehicle.id);
    order.sync();
    expect(order.getCurrentRouteId()).toBe(900);
    expect(order.getSource()).toBe('vehicle');
    expect(order.editor.getView()?.routeId).toBe(900);
    expect(allText(root)).toContain('Orders — Test Route');

    expect(order.openRoute(424242)).toBe(false);
    expect(log.notes.some((note) => note.startsWith('error:') && note.includes('Unknown route'))).toBe(true);
    expect(order.openVehicle(999999)).toBe(false);
  });
});

describe('UI-022 order editor live actions', () => {
  test('add, rule, wait ticks, cargo filter, move and remove edit the live route plan', () => {
    const sim = makeSim();
    addStation(sim, 701, 5, 5);
    addStation(sim, 702, 7, 8);
    const route = addRoute(sim, 900);
    const { order, log } = makeWiring(sim);
    order.setActivePanel('routes');
    expect(order.openRoute(900)).toBe(true);

    expect(order.editor.addStop(701)).toBe(true);
    expect(route.orders).toHaveLength(1);
    const first = route.orders[0] as Record<string, unknown>;
    expect(first.stopId).toBe(701);
    expect(first.tile).toEqual({ x: 5, y: 5 });
    expect(first.load).toBe('load');
    expect(first.status).toBe('active');
    expect(first.waitTicks).toBe(0);
    expect(first.cargoId).toBeNull();
    expect(typeof first.id).toBe('number');
    expect(log.edited).toEqual([900]);

    expect(order.editor.setRule(0, 'wait')).toBe(true);
    expect(route.orders[0]?.load).toBe('wait');
    expect(route.orders[0]?.waitTicks).toBe(DEFAULT_WAIT_TICKS);
    expect(order.editor.setWaitTicks(0, 25)).toBe(true);
    expect(route.orders[0]?.waitTicks).toBe(25);
    expect(order.editor.getView()?.orders[0]?.waitTicks).toBe(25);

    expect(order.editor.setRule(0, 'load')).toBe(true);
    expect(route.orders[0]?.load).toBe('load');
    expect(route.orders[0]?.waitTicks).toBe(0);
    expect(order.editor.setCargoFilter(0, 'grain')).toBe(true);
    expect(route.orders[0]?.cargoId).toBe('grain');
    expect(order.editor.setCargoFilter(0, '')).toBe(true);
    expect(route.orders[0]?.cargoId).toBeNull();

    expect(order.editor.setRule(0, 'transfer')).toBe(true);
    expect(route.orders[0]?.load).toBe('transfer');
    expect(order.editor.setCargoFilter(0, 'milk')).toBe(true);
    expect(route.orders[0]?.cargoId).toBe('milk');
    expect(order.editor.setRule(0, 'full')).toBe(true);
    expect(route.orders[0]?.load).toBe('full');
    expect(route.orders[0]?.cargoId).toBeNull();

    expect(order.editor.addStop(702)).toBe(true);
    expect(route.orders).toHaveLength(2);
    const firstId = route.orders[0]?.id;
    const secondId = route.orders[1]?.id;
    expect(secondId).not.toBe(firstId);
    expect(order.editor.moveOrder(0, 1)).toBe(true);
    expect(route.orders.map((item) => item.id)).toEqual([secondId, firstId]);
    expect(order.editor.moveOrderUp(1)).toBe(true);
    expect(route.orders.map((item) => item.id)).toEqual([firstId, secondId]);
    expect(order.editor.moveOrderDown(0)).toBe(true);
    expect(route.orders.map((item) => item.id)).toEqual([secondId, firstId]);

    expect(order.editor.removeOrder(0)).toBe(true);
    expect(route.orders).toHaveLength(1);
    expect(route.orders[0]?.id).toBe(firstId);
    expect(route.orders[0]?.stopId).toBe(701);
    expect(order.editor.getPlan()?.orders.map((item) => item.id)).toEqual([firstId]);
    expect(order.editor.getView()?.count).toBe(1);
    expect(log.edited.length).toBeGreaterThanOrEqual(8);
    expect(log.notes.some((note) => note.startsWith('error:'))).toBe(false);
  });

  test('keeps vehicles on the edited route on the same order after a list change', () => {
    const sim = makeSim();
    addStation(sim, 701, 5, 5);
    addStation(sim, 702, 7, 8);
    const route = addRoute(sim, 900);
    const vehicle = addTruck(sim);
    const { order } = makeWiring(sim);
    order.setActivePanel('routes');
    order.openRoute(900);
    expect(order.editor.addStop(701)).toBe(true);
    expect(order.editor.addStop(702)).toBe(true);
    const firstId = route.orders[0]?.id as number;
    const secondId = route.orders[1]?.id as number;
    vehicle.routeId = 900;
    vehicle.currentOrder = 1;
    expect(order.editor.removeOrder(0)).toBe(true);
    expect(route.orders.map((item) => item.id)).toEqual([secondId]);
    expect(vehicle.currentOrder).toBe(0);

    expect(order.editor.addStop(701)).toBe(true);
    const addedId = route.orders[1]?.id as number;
    vehicle.currentOrder = 1;
    expect(order.editor.moveOrder(0, 1)).toBe(true);
    expect(route.orders.map((item) => item.id)).toEqual([addedId, secondId]);
    expect(route.orders[vehicle.currentOrder]?.id).toBe(addedId);
    expect(vehicle.currentOrder).toBe(0);
  });

  test('shared group orders are edited through live group actions', () => {
    const sim = makeSim();
    addStation(sim, 701, 5, 5);
    const route = addRoute(sim, 900);
    addTruck(sim);
    const { fleet, order, log } = makeWiring(sim);
    fleet.mountRoutes(fakeEl() as unknown as HTMLElement);
    expect(fleet.routePanel.createGroup('Chain')).toBe(true);
    const group = sim.fleet.groups[0];
    expect(group).toBeDefined();
    expect(fleet.routePanel.addRouteToGroup(group.id, 900)).toBe(true);
    expect(fleet.routePanel.shareOrders(group.id, 900)).toBe(true);
    const shared = sim.fleet.groups[0];
    expect(shared?.sharedOrders).toEqual([]);

    order.setActivePanel('routes');
    expect(order.openRoute(900)).toBe(true);
    expect(order.editor.addStop(701)).toBe(true);
    expect(sim.fleet.groups[0]?.sharedOrders).toHaveLength(1);
    expect(sim.fleet.groups[0]?.sharedOrders?.[0]?.stopId).toBe(701);
    expect(route.orders).toHaveLength(0);
    expect(order.editor.setRule(0, 'full')).toBe(true);
    expect(sim.fleet.groups[0]?.sharedOrders?.[0]?.load).toBe('full');
    expect(route.orders).toHaveLength(0);
    expect(order.editor.getView()?.orders[0]?.load).toBe('full');
    expect(order.editor.moveOrder(0, 0)).toBe(true);
    expect(order.editor.removeOrder(0)).toBe(true);
    expect(sim.fleet.groups[0]?.sharedOrders).toHaveLength(0);
    expect(log.notes.some((note) => note.startsWith('error:'))).toBe(false);
    expect(log.edited).toContain(900);
  });
});

describe('UI-022 order editor validation, legacy truck and reopening', () => {
  test('shows live action validation errors and keeps the old plan', () => {
    const sim = makeSim();
    addStation(sim, 701, 5, 5);
    addStation(sim, 702, 7, 8);
    const route = addRoute(sim, 900);
    const { order, root, log } = makeWiring(sim);
    order.setActivePanel('routes');
    order.openRoute(900);
    expect(order.editor.addStop(701)).toBe(true);
    const planBefore = order.editor.getPlan();

    // A stop that is no longer in the live game state is refused by the live action.
    sim.state.stations = sim.state.stations.filter((station) => station.id !== 702);
    expect(order.editor.addStop(702)).toBe(false);
    expect(order.editor.getMessage()?.kind).toBe('error');
    expect(order.editor.getMessage()?.text).toContain('Unknown stop: 702');
    expect(route.orders).toHaveLength(1);
    expect(order.editor.getPlan()?.orders).toHaveLength(planBefore?.orders.length as number);
    expect(allText(root)).toContain('Unknown stop: 702');

    // An order edit on a route that was removed from the game is refused too.
    const routes = sim.state.routes;
    sim.state.routes = [];
    expect(order.editor.setRule(0, 'full')).toBe(false);
    expect(order.editor.getMessage()?.text).toContain('Unknown route: 900');
    sim.state.routes = routes;
    expect(route.orders[0]?.load).toBe('load');
  });

  test('edits the legacy single truck mirror route and refuses rules the legacy list cannot hold', () => {
    const sim = Simulation.newGame(32);
    const size = sim.state.mapSize;
    sim.state.money = 1_000_000;
    sim.state.roads = new Array<boolean>(size * size).fill(false);
    sim.state.roads[20 * size + 20] = true;
    sim.state.stations = [];
    addStation(sim, 703, 21, 21);
    expect(sim.buyTruck(20, 20).ok).toBe(true);
    sim.tick();
    const truck = sim.state.truck;
    expect(truck).not.toBeNull();
    const mirror = findTruckMirror(sim.state);
    expect(mirror).not.toBeNull();
    const route = sim.state.routes.find((entry) => entry.id === mirror?.routeId);
    expect(route).toBeDefined();
    if (!truck || !route) return;

    const { order, log } = makeWiring(sim);
    order.setActivePanel('routes');
    expect(order.openRoute(route.id)).toBe(true);
    expect(order.editor.addStop(703)).toBe(true);
    expect(route.orders).toHaveLength(1);
    expect(truck.orders).toHaveLength(1);
    expect(truck.orders[0]?.stopId).toBe(703);
    expect(truck.orders[0]?.load).toBe('load');

    expect(order.editor.setRule(0, 'full')).toBe(true);
    expect(route.orders[0]?.load).toBe('full');
    expect(truck.orders[0]?.load).toBe('full');

    // Wait ticks, cargo filters and the other fleet-only rules do not fit the legacy truck.
    expect(order.editor.setRule(0, 'wait')).toBe(false);
    expect(order.editor.getMessage()?.kind).toBe('error');
    expect(order.editor.getMessage()?.text).toContain('single truck supports only');
    expect(route.orders[0]?.load).toBe('full');
    expect(truck.orders[0]?.load).toBe('full');
    expect(order.editor.setRule(0, 'transfer')).toBe(false);
    expect(route.orders[0]?.load).toBe('full');

    // A tick keeps truck and mirror route in step after the order edit.
    sim.tick();
    expect(route.orders).toHaveLength(1);
    expect(route.orders[0]?.load).toBe('full');
    expect(truck.orders).toHaveLength(1);
    expect(truck.orders[0]?.load).toBe('full');
    expect(log.notes.some((note) => note.startsWith('error:'))).toBe(false);
  });

  test('closes and reopens without losing edits and resets on a new game', () => {
    const sim = makeSim();
    addStation(sim, 701, 5, 5);
    addStation(sim, 702, 7, 8);
    const route = addRoute(sim, 900);
    addRoute(sim, 901, 'Other Route');
    const { order, root } = makeWiring(sim);
    order.setActivePanel('routes');
    order.openRoute(900);
    expect(order.editor.addStop(701)).toBe(true);
    expect(order.editor.addStop(702)).toBe(true);
    expect(order.editor.setRule(0, 'wait')).toBe(true);
    expect(order.editor.setWaitTicks(0, 12)).toBe(true);
    expect(order.editor.setCargoFilter(1, 'grain')).toBe(true);
    expect(route.orders).toHaveLength(2);
    const savedIds = route.orders.map((item) => item.id);

    // Close the HUD panel: the editor hides. Reopen it: the edits are still there.
    order.setActivePanel(null);
    expect(root.classList.contains('hidden')).toBe(true);
    expect(allText(root)).not.toContain('Orders — Test Route');
    order.setActivePanel('routes');
    expect(root.classList.contains('hidden')).toBe(false);
    const reopened = order.editor.getView();
    expect(reopened?.routeId).toBe(900);
    expect(reopened?.orders.map((item) => item.orderId)).toEqual(savedIds);
    expect(reopened?.orders[0]?.load).toBe('wait');
    expect(reopened?.orders[0]?.waitTicks).toBe(12);
    expect(reopened?.orders[1]?.cargoId).toBe('grain');
    expect(order.editor.getMessage()).toBeNull();

    // Opening another route and coming back keeps the first route's edits.
    expect(order.openRoute(901)).toBe(true);
    expect(order.editor.getView()?.count).toBe(0);
    expect(order.openRoute(900)).toBe(true);
    expect(order.editor.getView()?.orders.map((item) => item.orderId)).toEqual(savedIds);

    // A new game or loaded save resets the editor and hides it again.
    order.reset();
    expect(root.classList.contains('hidden')).toBe(true);
    expect(order.getCurrentRouteId()).toBeNull();
    expect(order.getSource()).toBeNull();
    order.setActivePanel('routes');
    expect(allText(root)).toContain('Select a vehicle or route to edit its orders.');
  });

  test('closing the selection that opened the editor closes it again', () => {
    const sim = makeSim();
    addStation(sim, 701, 5, 5);
    addRoute(sim, 900);
    const vehicle = addTruck(sim);
    const { fleet, order, root } = makeWiring(sim);
    fleet.mountRoutes(fakeEl() as unknown as HTMLElement);
    order.setActivePanel('routes');
    fleet.routePanel.selectRoute(900);
    order.sync();
    expect(order.getCurrentRouteId()).toBe(900);
    fleet.routePanel.clearSelection();
    order.sync();
    expect(order.getCurrentRouteId()).toBeNull();
    expect(allText(root)).toContain('Select a vehicle or route to edit its orders.');

    fleet.mountFleet(fakeEl() as unknown as HTMLElement);
    order.setActivePanel('fleet');
    vehicle.routeId = 900;
    fleet.refreshFleet();
    fleet.fleetPanel.selectVehicle(vehicle.id);
    order.sync();
    expect(order.getCurrentRouteId()).toBe(900);
    expect(order.getSource()).toBe('vehicle');
    fleet.fleetPanel.clearSelection();
    order.sync();
    expect(order.getCurrentRouteId()).toBeNull();
    expect(order.getSource()).toBeNull();
  });
});

describe('UI-022 depot order targets', () => {
  test('offers a Depot target and creates a Go To depot order without load rules', () => {
    const sim = makeSim();
    addStation(sim, 701, 5, 5);
    addStation(sim, 702, 7, 8);
    const route = addRoute(sim, 900);
    const { order, root } = makeWiring(sim);
    order.setActivePanel('routes');
    expect(order.openRoute(900)).toBe(true);

    const view = order.editor.getView();
    expect(view?.stops.map((stop) => stop.id)).toEqual([701, 702]);
    expect(view?.depots.map((depot) => depot.id)).toEqual([1]);
    expect(view?.depots[0]?.name).toBe('Road depot (10,10)');
    expect(view?.canAddDepot).toBe(true);
    expect(allText(root)).toContain('Add depot target');
    expect(allText(root)).toContain('Road depot (10,10)');

    expect(order.editor.addStop(701)).toBe(true);
    expect(order.editor.addDepot(1)).toBe(true);
    expect(route.orders).toHaveLength(2);
    expect(route.orders[1]).toMatchObject({
      stopId: 1,
      tile: { x: 10, y: 10 },
      target: 'depot',
      load: 'noLoad',
      waitTicks: 0,
      cargoId: null,
      status: 'active',
    });

    const after = order.editor.getView();
    expect(after?.orders[1]?.target).toBe('depot');
    expect(after?.orders[1]?.isDepot).toBe(true);
    expect(after?.orders[1]?.stopName).toBe('Road depot (10,10)');
    expect(after?.orders[1]?.loadLabel).toBe('Depot');
    expect(after?.orders[1]?.summary).toBe('Go to depot');
    expect(after?.orders[1]?.usesWaitTicks).toBe(false);
    expect(after?.orders[1]?.allowsCargoFilter).toBe(false);
    expect(allText(root)).toContain('Go to depot');

    // Depot orders cannot be combined with load rules.
    expect(order.editor.setRule(1, 'full')).toBe(false);
    expect(order.editor.getMessage()?.text).toContain('Depot orders cannot be combined with load rules.');
    expect(route.orders[1]?.load).toBe('noLoad');

    // Save-style JSON round-trip keeps the depot order and its target.
    const saved = JSON.parse(JSON.stringify({ routes: sim.state.routes })) as { routes: unknown[] };
    expect(validateRoutePlan(saved.routes[0])).toEqual({ ok: true, errors: [] });
    const savedRoute = saved.routes[0] as { orders: Array<Record<string, unknown>> };
    expect(savedRoute.orders[1]).toMatchObject({ target: 'depot', stopId: 1, load: 'noLoad' });
  });

  test('a live truck with a depot order drives to the depot and parks idle', () => {
    const sim = makeSim();
    const size = sim.state.mapSize;
    sim.state.depots.push({ id: 2, tile: { x: 15, y: 10 }, orientation: 3 });
    for (const x of [12, 13, 14]) sim.state.roads[10 * size + x] = true;
    const route = addRoute(sim, 901, 'Depot trip');
    route.orders.push({
      id: 801,
      stopId: 2,
      tile: { x: 15, y: 10 },
      target: 'depot',
      load: 'noLoad',
      status: 'active',
      ghostTicks: 0,
      waitTicks: 0,
      cargoId: null,
    });
    const truck = addTruck(sim);
    truck.routeId = 901;
    truck.currentOrder = 0;
    expect(truck.tile).toEqual({ x: 11, y: 10 });

    sim.tick();
    expect(truck.status).toBe('driving');
    let guard = 0;
    while (truck.status === 'driving' && guard++ < 100) sim.tick();
    expect(guard).toBeLessThan(100);
    expect(truck.status).toBe('idle');
    expect(truck.tile).toEqual({ x: 14, y: 10 });
    expect(truck.path).toEqual([]);
    expect(truck.dwellTicks).toBe(0);
    expect(truck.dwellReason).toBeNull();
    expect(truck.currentOrder).toBe(0);
    expect(truck.alert).toBeNull();

    const machine = sim.liveFleetRuntime.machines.get(truck.id);
    const planCount = machine?.planCount ?? 0;
    for (let i = 0; i < 5; i++) sim.tick();
    expect(truck.status).toBe('idle');
    expect(truck.tile).toEqual({ x: 14, y: 10 });
    expect(sim.liveFleetRuntime.machines.get(truck.id)?.planCount).toBe(planCount);
  });
});

describe('UI-022 conditional order authoring', () => {
  test('shows a Conditional section and adds, edits and deletes rules with branch rows', () => {
    const sim = makeSim();
    addStation(sim, 701, 5, 5);
    addStation(sim, 702, 7, 8);
    const route = addRoute(sim, 900);
    const { order, root, log } = makeWiring(sim);
    order.setActivePanel('routes');
    expect(order.openRoute(900)).toBe(true);
    expect(order.editor.addStop(701)).toBe(true);
    expect(order.editor.addStop(702)).toBe(true);

    const click = root.listeners.find((listener) => listener.type === 'click')?.fn;
    const change = root.listeners.find((listener) => listener.type === 'change')?.fn;
    expect(typeof click).toBe('function');
    expect(typeof change).toBe('function');
    const clickTarget = (dataset: Record<string, string>): unknown => {
      const target: Record<string, unknown> = { dataset, disabled: false };
      target.closest = () => target;
      return target;
    };
    const routeProgram = () => getRouteConditionalOrders(route as never);

    // The Conditional section is visible before any rule exists.
    let text = allText(root);
    expect(text).toContain('Conditional orders');
    expect(text).toContain('No conditional rules.');
    expect(text).toContain('Add rule');

    // Click Add rule in the DOM: a rule appears for the first order with one branch row.
    click?.({ target: clickTarget({ action: 'conditional-add-rule' }) });
    let program = order.editor.getConditionalOrders();
    expect(program).not.toBeNull();
    expect(program?.orderCount).toBe(2);
    expect(program?.rules[0]?.id).toBe('rule-1');
    expect(program?.rules[0]?.orderIndex).toBe(0);
    expect(program?.rules[0]?.branches[0]?.when[0]).toEqual({ field: 'needsService', value: true });
    expect(routeProgram()).toEqual(program);
    expect(order.conditionalOrderRows().length).toBe(2);
    text = allText(root);
    expect(text).toContain('If needs service -> next order');
    expect(text).toContain('Otherwise');
    expect(text).toContain('Next order (default)');
    expect(text).toContain('Add branch');
    expect(text).toContain('Delete rule');
    expect(text).toContain('Add condition');
    expect(text).toContain('Otherwise');

    // Change the condition field in the DOM to vehicle age and edit its value and target.
    change?.({
      target: {
        dataset: {
          role: 'conditionalField',
          ruleId: 'rule-1',
          branchIndex: '0',
          conditionIndex: '0',
        },
        value: 'age',
      },
    });
    program = order.editor.getConditionalOrders();
    expect(program?.rules[0]?.branches[0]?.when[0]).toEqual({
      field: 'age',
      op: 'atLeast',
      value: 0,
    });
    expect(routeProgram()).toEqual(program);

    change?.({
      target: {
        dataset: {
          role: 'conditionalValue',
          ruleId: 'rule-1',
          branchIndex: '0',
          conditionIndex: '0',
        },
        value: '1500',
      },
    });
    change?.({
      target: {
        dataset: { role: 'conditionalTarget', ruleId: 'rule-1', branchIndex: '0' },
        value: '1',
      },
    });
    expect(order.editor.getConditionalOrders()?.rules[0]?.branches[0]).toEqual({
      when: [{ field: 'age', op: 'atLeast', value: 1500 }],
      target: 1,
    });
    expect(allText(root)).toContain('If vehicle age at least 1500 ticks -> order 2');

    // Add a branch, set reliability/condition/needs-service tests and otherwise target.
    expect(order.editor.addConditionalBranch('rule-1')).toBe(true);
    expect(
      order.editor.updateConditionalCondition('rule-1', 1, 0, {
        field: 'reliability',
        op: 'lessThan',
        value: 0.5,
      }),
    ).toBe(true);
    expect(order.editor.setConditionalTarget('rule-1', 1, 'end')).toBe(true);
    expect(order.editor.updateConditionalCondition('rule-1', 1, 0, { field: 'condition', op: 'atMost', value: 0.4 })).toBe(true);
    expect(order.editor.setConditionalOtherwise('rule-1', 0)).toBe(true);
    expect(order.editor.addConditionalCondition('rule-1', 0)).toBe(true);
    expect(order.editor.updateConditionalCondition('rule-1', 0, 1, { field: 'needsService', value: false })).toBe(true);
    program = order.editor.getConditionalOrders();
    expect(program?.rules[0]?.branches).toHaveLength(2);
    expect(program?.rules[0]?.branches[1]).toEqual({
      when: [{ field: 'condition', op: 'atMost', value: 0.4 }],
      target: 'end',
    });
    expect(program?.rules[0]?.branches[0]?.when[1]).toEqual({ field: 'needsService', value: false });
    expect(program?.rules[0]?.otherwise).toBe(0);
    expect(routeProgram()).toEqual(program);
    text = allText(root);
    expect(text).toContain('unit condition at most 0.4');
    expect(text).toContain('does not need service');
    expect(text).toContain('End of route');

    // Invalid edits show the validation error and keep the old program.
    const before = order.editor.getConditionalOrders();
    expect(order.editor.updateConditionalCondition('rule-1', 0, 0, { value: -5 })).toBe(false);
    expect(order.editor.getMessage()?.kind).toBe('error');
    expect(order.editor.getMessage()?.text).toContain('non-negative value');
    expect(order.editor.getConditionalOrders()).toEqual(before);
    expect(routeProgram()).toEqual(before);

    // Branch and condition removal guards.
    expect(order.editor.removeConditionalBranch('rule-1', 0)).toBe(true);
    expect(order.editor.getConditionalOrders()?.rules[0]?.branches).toHaveLength(1);
    expect(order.editor.removeConditionalBranch('rule-1', 0)).toBe(false);
    expect(order.editor.getMessage()?.text).toContain('at least one branch');
    expect(order.editor.removeConditionalCondition('rule-1', 0, 0)).toBe(false);
    expect(order.editor.getMessage()?.text).toContain('at least one condition');

    // Delete the rule in the DOM: the route program clears.
    click?.({ target: clickTarget({ action: 'conditional-remove-rule', ruleId: 'rule-1' }) });
    expect(order.editor.getConditionalOrders()).toBeNull();
    expect(routeProgram()).toBeNull();
    expect(allText(root)).toContain('No conditional rules.');

    // A rule saved on the route shows again after the editor reopens.
    expect(order.editor.addConditionalRule(1)).toBe(true);
    expect(order.editor.getView()?.conditional.rules[0]?.orderIndex).toBe(1);
    expect(order.openRoute(900)).toBe(true);
    expect(order.editor.getView()?.conditional.rules).toHaveLength(1);
    expect(order.editor.getView()?.conditional.rules[0]?.branches[0]?.conditionText).toBe('needs service');
    expect(log.notes.some((note) => note.startsWith('error:'))).toBe(false);
  });

  test('conditional rules follow order edits and drop removed rules', () => {
    const sim = makeSim();
    addStation(sim, 701, 5, 5);
    addStation(sim, 702, 7, 8);
    const route = addRoute(sim, 900);
    const { order } = makeWiring(sim);
    order.setActivePanel('routes');
    expect(order.openRoute(900)).toBe(true);
    expect(order.editor.addStop(701)).toBe(true);
    expect(order.editor.addStop(702)).toBe(true);
    expect(order.editor.addConditionalRule(0)).toBe(true);
    expect(order.editor.setConditionalTarget('rule-1', 0, 1)).toBe(true);
    expect(order.editor.getConditionalOrders()?.rules[0]).toEqual({
      id: 'rule-1',
      orderIndex: 0,
      branches: [{ when: [{ field: 'needsService', value: true }], target: 1 }],
      otherwise: null,
    });

    // Move the rule's order to the end: the rule and its target follow their orders.
    expect(order.editor.moveOrder(0, 1)).toBe(true);
    expect(order.editor.getConditionalOrders()?.rules[0]).toEqual({
      id: 'rule-1',
      orderIndex: 1,
      branches: [{ when: [{ field: 'needsService', value: true }], target: 0 }],
      otherwise: null,
    });
    expect(getRouteConditionalOrders(route as never)?.rules[0]?.orderIndex).toBe(1);

    // Remove the order the rule is attached to: the rule is dropped and the program clears.
    expect(order.editor.removeOrder(1)).toBe(true);
    expect(order.editor.getConditionalOrders()).toBeNull();
    expect(getRouteConditionalOrders(route as never)).toBeNull();
    expect(order.editor.getView()?.conditional.rules).toHaveLength(0);
  });

  test('shared group orders refuse conditional edits', () => {
    const sim = makeSim();
    addStation(sim, 701, 5, 5);
    const route = addRoute(sim, 900);
    addTruck(sim);
    const { fleet, order } = makeWiring(sim);
    fleet.mountRoutes(fakeEl() as unknown as HTMLElement);
    expect(fleet.routePanel.createGroup('Chain')).toBe(true);
    const group = sim.fleet.groups[0];
    expect(group).toBeDefined();
    if (!group) return;
    expect(fleet.routePanel.addRouteToGroup(group.id, 900)).toBe(true);
    expect(fleet.routePanel.shareOrders(group.id, 900)).toBe(true);
    order.setActivePanel('routes');
    expect(order.openRoute(900)).toBe(true);
    expect(order.editor.addStop(701)).toBe(true);
    expect(order.editor.addConditionalRule(0)).toBe(false);
    expect(order.editor.getMessage()?.kind).toBe('error');
    expect(order.editor.getMessage()?.text).toContain('sharing group uses shared orders');
    expect(getRouteConditionalOrders(route as never)).toBeNull();
    expect(sim.fleet.groups[0]?.sharedOrders).toHaveLength(1);
  });
});

describe('UI-022 main HUD wiring', () => {
  test('main registers the order editor in the HUD panel host and keeps the legacy order list', () => {
    const main = readMainWithWiring();
    expect(main).toMatch(/import \{ OrderWiringController \} from '(?:\.\.\/\.\.\/|\.\/)ui\/panels\/orderWiring'/);
    expect(main).toContain('orderWiring = new OrderWiringController({');
    expect(main).toContain("const hudHostEl = document.getElementById('hud-host')");
    expect(main).toContain('orderWiring.attach(orderEditorRootEl)');
    expect(main).toContain('getSelectedVehicleId: () => fleetWiring?.fleetPanel.getSelectedId() ?? null');
    expect(main).toContain('getSelectedRouteId: () => fleetWiring?.routePanel.getSelectedRouteId() ?? null');
    expect(main).toContain('orderWiring?.setActivePanel(panelId)');
    expect(main).toContain('orderWiring?.setActivePanel(null)');
    expect(main).toContain('orderWiring?.sync()');
    expect(main).toContain('orderWiring?.reset()');
    // UI-021 panels stay mounted on the shell body.
    expect(main).toContain("hudShell.registerPanel('fleet'");
    expect(main).toContain('fleetWiring?.mountFleet(body)');
    expect(main).toContain("hudShell.registerPanel('routes'");
    expect(main).toContain('fleetWiring?.mountRoutes(body)');
    // The legacy single-truck HUD and its order list are untouched.
    expect(main).toContain('const hud = new Hud({');
    expect(main).toContain('onOrderAdd: () =>');
    expect(main).toContain('onOrdersClear: () =>');
    const coreHud = read('../../src/ui/core/hud.ts');
    expect(coreHud).toContain('new OrdersPanel(callbacks)');
    expect(coreHud).toContain('orders,');
    const wiringSource = read('../../src/ui/panels/orderWiring.ts');
    expect(wiringSource).toContain("from '../../sim/routes/plans'");
    expect(wiringSource).toContain("from '../../sim/fleet/groups'");
    expect(wiringSource).toContain('class OrderWiringController');
  });
});
