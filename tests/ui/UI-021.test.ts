import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getOrientation } from '../../src/data/orientation';
import { buyVehicle } from '../../src/sim/fleet/actions';
import type { VehicleState } from '../../src/sim/fleet/types';
import { Simulation } from '../../src/sim/simulation';
import { FleetWiringController } from '../../src/ui/panels/fleetWiring';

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
  placeholder = '';
  htmlFor = '';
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
  matches(selector: string): boolean {
    if (selector === 'button[data-action]') {
      return this.tagName === 'BUTTON' && this.dataset.action !== undefined;
    }
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    return this.tagName === selector.toUpperCase();
  }
  closest(selector: string): FakeElement | null {
    let node: FakeElement | null = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parent;
    }
    return null;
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
  return sim;
}

function addTruck(sim: Simulation): VehicleState {
  const result = buyVehicle(sim.state, { transport: 'truck', typeId: 'small_truck', depotId: 1 });
  expect(result.ok).toBe(true);
  const vehicles = sim.state.vehicles;
  return vehicles[vehicles.length - 1] as VehicleState;
}

function addRoute(sim: Simulation, id = 900): { id: number; name: string; transport: 'truck'; orders: []; groupId: null } {
  const route = { id, name: 'Test Route', transport: 'truck' as const, orders: [] as [], groupId: null };
  sim.state.routes.push(route);
  return route;
}

interface HostLog {
  notes: string[];
  focuses: number[];
  follows: number[];
  orders: Array<[number, number]>;
  openRoutes: number;
  openBuy: number;
}

function makeWiring(sim: Simulation): { wiring: FleetWiringController; log: HostLog } {
  const log: HostLog = { notes: [], focuses: [], follows: [], orders: [], openRoutes: 0, openBuy: 0 };
  const wiring = new FleetWiringController({
    sim,
    notify: (text, kind) => log.notes.push(`${kind ?? 'info'}:${text}`),
    focusVehicle: (vehicle) => log.focuses.push(vehicle.id),
    followVehicle: (vehicleId) => {
      log.follows.push(vehicleId);
      return { ok: true };
    },
    openOrders: (vehicleId, routeId) => log.orders.push([vehicleId, routeId]),
    openRoutes: () => {
      log.openRoutes += 1;
    },
    openBuy: () => {
      log.openBuy += 1;
    },
  });
  return { wiring, log };
}

describe('UI-021 fleet manager wiring', () => {
  test('opens from live HUD with live vehicles and runs focus, follow, route assign, orders, clone and sell', () => {
    const sim = makeSim();
    const vehicle = addTruck(sim);
    const route = addRoute(sim);
    const { wiring, log } = makeWiring(sim);
    const root = fakeEl();
    wiring.mountFleet(root as unknown as HTMLElement);
    const view = wiring.fleetPanel.getView();
    expect(view?.totalVehicles).toBe(1);
    expect(view?.rows[0]?.name).toBe(vehicle.name);
    expect(view?.rows[0]?.vehicleId).toBe(vehicle.id);
    expect(allText(root)).toContain('Fleet manager');
    expect(allText(root)).toContain(vehicle.name);

    expect(wiring.fleetPanel.selectVehicle(vehicle.id)).toBe(true);
    expect(log.focuses).toEqual([vehicle.id]);
    expect(wiring.fleetPanel.focusSelected()).toBe(true);
    expect(log.focuses).toEqual([vehicle.id, vehicle.id]);
    expect(wiring.fleetPanel.followSelected()).toBe(true);
    expect(log.follows).toEqual([vehicle.id]);

    expect(wiring.fleetPanel.assignRoute(route.id)).toBe(true);
    expect((sim.state.vehicles.find((v) => v.id === vehicle.id) as VehicleState).routeId).toBe(route.id);
    expect(wiring.fleetPanel.getView()?.rows[0]?.routeId).toBe(route.id);
    expect(log.notes.some((note) => note.includes('Assigned'))).toBe(true);

    expect(wiring.fleetPanel.openOrdersSelected()).toBe(true);
    expect(log.orders).toEqual([[vehicle.id, route.id]]);

    expect(wiring.fleetPanel.cloneSelected()).toBe(true);
    const afterClone = sim.state.vehicles.length;
    expect(afterClone).toBe(2);
    expect(log.notes.some((note) => note.startsWith('info:Cloned'))).toBe(true);

    const clone = sim.state.vehicles.find((v) => v.id !== vehicle.id) as VehicleState;
    wiring.refreshFleet();
    expect(wiring.fleetPanel.selectVehicle(clone.id)).toBe(true);
    expect(wiring.fleetPanel.sellSelected()).toBe(true);
    expect(log.notes.some((note) => note.startsWith('info:Sold'))).toBe(true);
    expect(sim.state.vehicles.length).toBeLessThan(afterClone + 1);
  });

  test('shows clear errors for missing depots, unknown routes and bad group input', () => {
    const sim = makeSim();
    const vehicle = addTruck(sim);
    const { wiring, log } = makeWiring(sim);
    const fleetRoot = fakeEl();
    wiring.mountFleet(fleetRoot as unknown as HTMLElement);
    expect(wiring.fleetPanel.selectVehicle(vehicle.id)).toBe(true);
    expect(wiring.fleetPanel.assignRoute(424242)).toBe(false);
    expect(wiring.fleetPanel.getMessage()?.kind).toBe('error');
    expect(wiring.fleetPanel.getMessage()?.text).toContain('Unknown route');

    wiring.routePanel.mount(fakeEl() as unknown as HTMLElement);
    wiring.mountRoutes(fakeEl() as unknown as HTMLElement);
    expect(wiring.routePanel.createGroup('')).toBe(false);
    expect(wiring.routePanel.getMessage()?.kind).toBe('error');

    sim.state.depots.length = 0;
    expect(wiring.fleetPanel.cloneSelected()).toBe(false);
    expect(wiring.fleetPanel.getMessage()?.text).toContain('road depot');
    expect(wiring.fleetPanel.sellSelected()).toBe(false);
    expect(wiring.fleetPanel.getMessage()?.text).toContain('road depot');
    expect(log.notes.some((note) => note.startsWith('error:'))).toBe(true);
  });

  test('keeps 100+ vehicles readable in rows and totals', () => {
    const sim = makeSim();
    for (let i = 0; i < 105; i++) addTruck(sim);
    const { wiring } = makeWiring(sim);
    const root = fakeEl();
    wiring.mountFleet(root as unknown as HTMLElement);
    const view = wiring.fleetPanel.getView();
    expect(view?.totalVehicles).toBe(105);
    expect(view?.rows.length).toBe(105);
    expect(view?.visibleVehicles).toBe(105);
    expect(view?.rows[0]?.name).toBeTruthy();
    expect(view?.rows[104]?.name).toBeTruthy();
    expect(allText(root)).toContain('105 vehicles');
    expect(wiring.fleetPanel.setMode('train')).toBe(true);
    expect(wiring.fleetPanel.getView()?.rows.length).toBe(0);
    expect(wiring.fleetPanel.setMode('all')).toBe(true);
    expect(wiring.fleetPanel.getView()?.rows.length).toBe(105);
  });

  test('single-truck legacy play stays visible and followable', () => {
    const sim = Simulation.newGame(32);
    const size = sim.state.mapSize;
    sim.state.money = 1_000_000;
    sim.state.roads = new Array<boolean>(size * size).fill(false);
    sim.state.roads[20 * size + 20] = true;
    expect(sim.buyTruck(20, 20).ok).toBe(true);
    const { wiring, log } = makeWiring(sim);
    wiring.mountFleet(fakeEl() as unknown as HTMLElement);
    const view = wiring.fleetPanel.getView();
    expect(view?.totalVehicles).toBe(1);
    expect(view?.rows[0]?.name).toBe(sim.state.truck?.name);
    const legacyId = view?.rows[0]?.vehicleId as number;
    expect(wiring.fleetPanel.selectVehicle(legacyId)).toBe(true);
    expect(log.focuses).toEqual([legacyId]);
    expect(wiring.fleetPanel.followSelected()).toBe(true);
    expect(log.follows).toEqual([legacyId]);
    // The legacy truck cannot be reassigned from the panel; the error is shown.
    expect(wiring.fleetPanel.assignRoute(null)).toBe(false);
    expect(wiring.fleetPanel.getMessage()?.kind).toBe('error');
    expect(wiring.fleetPanel.getMessage()?.text).toContain('legacy truck');
    expect(wiring.fleetPanel.followSelected()).toBe(true);
    expect(sim.state.truck?.tile).toEqual({ x: 20, y: 20 });
  });
});

describe('UI-021 route and finance wiring', () => {
  test('route panel reads live routes and runs real group actions', () => {
    const sim = makeSim();
    const vehicle = addTruck(sim);
    const route = addRoute(sim);
    const { wiring, log } = makeWiring(sim);
    const root = fakeEl();
    wiring.mountRoutes(root as unknown as HTMLElement);
    expect(allText(root)).toContain('Route and group manager');
    expect(allText(root)).toContain(route.name);
    expect(wiring.routePanel.getView()?.routes.length).toBe(1);

    expect(wiring.routePanel.createGroup('Chain')).toBe(true);
    const group = sim.fleet.groups[0];
    expect(group?.name).toBe('Chain');
    expect(wiring.routePanel.getSelectedGroupId()).toBe(group?.id as number);

    expect(wiring.routePanel.addRouteToGroup(group.id, route.id)).toBe(true);
    expect(sim.state.routes.find((r) => r.id === route.id)?.groupId).toBe(group.id);
    expect(wiring.routePanel.addVehicleToGroup(group.id, vehicle.id)).toBe(true);
    expect(sim.state.vehicles.find((v) => v.id === vehicle.id)?.groupId).toBe(group.id);

    expect(wiring.routePanel.renameGroup(group.id, 'Chain 2')).toBe(true);
    expect(sim.fleet.groups[0]?.name).toBe('Chain 2');
    expect(wiring.routePanel.setGroupColor(group.id, 0x336699)).toBe(true);
    expect(sim.fleet.groups[0]?.color).toBe(0x336699);
    expect(wiring.routePanel.shareOrders(group.id, route.id)).toBe(true);
    expect(wiring.routePanel.getMessage()).toBeNull();
    expect(wiring.routePanel.stopSharing(group.id)).toBe(true);
    expect(log.notes.some((note) => note.includes('group'))).toBe(true);

    expect(wiring.routePanel.removeVehicleFromGroup(group.id, vehicle.id)).toBe(true);
    expect(sim.state.vehicles.find((v) => v.id === vehicle.id)?.groupId).toBeNull();
    expect(wiring.routePanel.removeRouteFromGroup(group.id, route.id)).toBe(true);
    expect(wiring.routePanel.removeGroup(group.id)).toBe(true);
    expect(sim.fleet.groups.length).toBe(0);
  });
});

describe('UI-021 alert center wiring and recovery', () => {
  test('alert panel reads live alerts, focuses the vehicle and runs recovery; dismiss works', () => {
    const sim = makeSim();
    const vehicle = addTruck(sim);
    const { wiring, log } = makeWiring(sim);
    const root = fakeEl();
    wiring.mountAlerts(root as unknown as HTMLElement);
    const view = wiring.alertPanel.getView();
    expect(view).not.toBeNull();
    const item = view?.items.find((entry) => entry.vehicleId === vehicle.id);
    expect(item).toBeDefined();
    expect(item?.kind).toBe('idle');
    expect(allText(root)).toContain('Alerts');
    expect(allText(root)).toContain('No route assigned');

    expect(wiring.alertPanel.selectAlert(item?.id)).toBe(true);
    expect(log.focuses).toEqual([vehicle.id]);
    expect(log.notes.some((note) => note.includes(`Released ${vehicle.name}`))).toBe(true);
    expect(wiring.alertPanel.getMessage()).toBeNull();

    const alertId = item?.id as string;
    expect(wiring.alertPanel.dismissAlert(alertId)).toBe(true);
    wiring.refreshAlerts();
    expect(wiring.alertPanel.getDismissedIds()).toContain(alertId);
    expect(wiring.alertPanel.getView()?.dismissedCount).toBeGreaterThanOrEqual(1);
    expect(wiring.alertPanel.getView()?.items.some((entry) => entry.id === alertId)).toBe(false);
  });

  test('recovery shows clear errors for unknown vehicles', () => {
    const sim = makeSim();
    addTruck(sim);
    const { wiring, log } = makeWiring(sim);
    const missing = wiring.recoverVehicle(99999, 'replan');
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain('Unknown vehicle');
    expect(log.notes.some((note) => note.startsWith('error:'))).toBe(true);
  });

  test('resets selections and dismissals on a new game or load', () => {
    const sim = makeSim();
    const vehicle = addTruck(sim);
    const { wiring } = makeWiring(sim);
    wiring.mountAlerts(fakeEl() as unknown as HTMLElement);
    wiring.mountFleet(fakeEl() as unknown as HTMLElement);
    wiring.alertPanel.dismissAlert('cash:low');
    wiring.reset();
    expect(wiring.alertPanel.getDismissedIds()).toEqual([]);
    wiring.mountFleet(fakeEl() as unknown as HTMLElement);
    expect(wiring.fleetPanel.getSelectedId()).toBeNull();
    expect(wiring.fleetPanel.getView()?.totalVehicles).toBe(1);
    expect(wiring.fleetPanel.getView()?.rows[0]?.vehicleId).toBe(vehicle.id);
  });
});

describe('UI-021 main HUD wiring', () => {
  test('main registers live fleet, route and alert panels and real action callbacks', () => {
    const source = readMainWithWiring();
    expect(source).toMatch(/import \{ FleetWiringController \} from '(?:\.\.\/\.\.\/|\.\/)ui\/panels\/fleetWiring'/);
    expect(source).toContain('fleetWiring = new FleetWiringController({');
    expect(source).toContain("hudShell.registerPanel('fleet'");
    expect(source).toContain('fleetWiring?.mountFleet(body)');
    expect(source).toContain("hudShell.registerPanel('routes'");
    expect(source).toContain('fleetWiring?.mountRoutes(body)');
    expect(source).toContain("hudShell.registerPanel('alerts'");
    expect(source).toContain('fleetWiring?.mountAlerts(body)');
    expect(source).toContain('focusVehicle: (vehicle) =>');
    expect(source).toContain('followVehicle: (vehicleId) =>');
    expect(source).toContain('openOrders: (_vehicleId, routeId) =>');
    expect(source).toContain('fleetWiring?.reset()');
  });
});
