import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { findTruckMirror, getLiveTruckView } from '../../src/sim/fleet/state';
import { Simulation } from '../../src/sim/simulation';
import type { GameState } from '../../src/sim/types';
import { readHudSnapshot } from '../../src/ui/core/panels';
import {
  buildBuySelection,
  checkBuyAtTile,
} from '../../src/ui/panels/buyVehicle';
import { createSaveSlotMetadata } from '../../src/ui/panels/menu';
import { OrderWiringController } from '../../src/ui/panels/orderWiring';

const SIZE = 8;
const SEED = 11;

// Build a real simulation with a flat 8x8 map, one road tile and a bought truck.
// Buying the truck puts it in state.vehicles as a fleet vehicle, so the UI callers
// read the live truck from fleet state.
function setupFleetTruck(x = 2, y = 2): Simulation {
  const sim = Simulation.newGame(SEED);
  sim.state.mapSize = SIZE;
  sim.state.heights = new Array<number>(SIZE * SIZE).fill(2);
  sim.state.roads = new Array<boolean>(SIZE * SIZE).fill(false);
  sim.state.roads[y * SIZE + x] = true;
  sim.state.money = 1_000_000;
  const bought = sim.buyTruck(x, y);
  if (!bought.ok) throw new Error(`buyTruck failed: ${bought.error}`);
  return sim;
}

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

describe('FLT-057 UI callers read truck data from fleet state', () => {
  test('HUD snapshot dwell reason follows the live fleet truck view', () => {
    const empty = Simulation.newGame(SEED);
    expect(readHudSnapshot(empty).truck).toBeNull();
    expect(readHudSnapshot(empty).truckDwellReason).toBeNull();

    const sim = setupFleetTruck(2, 2);
    const mirror = findTruckMirror(sim.state);
    expect(mirror).not.toBeNull();
    expect(getLiveTruckView(sim.state)).not.toBeNull();
    if (!mirror) return;

    expect(readHudSnapshot(sim).truck).not.toBeNull();
    expect(readHudSnapshot(sim).truckDwellReason).toBeNull();

    // The dwell reason comes through the live view of the fleet vehicle.
    mirror.dwellReason = 'fullLoad';
    mirror.dwellTicks = 4;
    mirror.status = 'dwelling';
    expect(readHudSnapshot(sim).truckDwellReason).toBe('fullLoad');

    mirror.dwellReason = 'dwell';
    expect(readHudSnapshot(sim).truckDwellReason).toBe('dwell');
  });

  test('menu slot metadata counts the live truck from fleet state', () => {
    const sim = setupFleetTruck(2, 2);
    expect(createSaveSlotMetadata(sim.state).trucks).toBe(1);

    const empty = Simulation.newGame(SEED);
    expect(createSaveSlotMetadata(empty.state).trucks).toBe(0);

    // A plain state with only the live truck view (no fleet list) still counts one truck.
    const legacyOnly = {
      company: { name: 'Solo Haul' },
      day: 3,
      money: 500,
      vehicles: [],
      truck: { id: 1 },
    } as unknown as GameState;
    expect(createSaveSlotMetadata(legacyOnly).trucks).toBe(1);
    const noTruck = { ...legacyOnly, truck: null } as unknown as GameState;
    expect(createSaveSlotMetadata(noTruck).trucks).toBe(0);
  });

  test('road-tile truck purchase check uses the live truck from fleet state', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.mapSize = SIZE;
    sim.state.roads = new Array<boolean>(SIZE * SIZE).fill(false);
    sim.state.roads[3 * SIZE + 3] = true;
    sim.state.money = 1_000_000;
    const roadTile = { x: 3, y: 3 };

    const built = buildBuySelection(sim.state, { transport: 'truck', typeId: 'small_truck' });
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    // No live truck yet: the starter truck can be bought on a plain road tile.
    const before = checkBuyAtTile(sim.state, built.selection, roadTile);
    expect(before.ok).toBe(true);
    expect(before.onRoad).toBe(true);

    // A bought fleet truck becomes the live view, so the road-tile starter purchase is refused.
    expect(sim.buyTruck(3, 3).ok).toBe(true);
    expect(findTruckMirror(sim.state)).not.toBeNull();
    const after = checkBuyAtTile(sim.state, built.selection, roadTile);
    expect(after.ok).toBe(false);
    expect(after.error).toBe('You already have a truck. Click a road depot to add another vehicle.');
  });

  test('order editor mirrors edits to the live truck view orders on the legacy mirror route', () => {
    const sim = Simulation.newGame(32);
    const size = sim.state.mapSize;
    sim.state.money = 1_000_000;
    sim.state.roads = new Array<boolean>(size * size).fill(false);
    sim.state.roads[20 * size + 20] = true;
    sim.state.stations = [];
    sim.state.stations.push({
      id: 703,
      tile: { x: 21, y: 21 },
      orientation: 0,
      industryId: null,
      waiting: 0,
    });
    expect(sim.buyTruck(20, 20).ok).toBe(true);
    sim.tick();

    const truck = getLiveTruckView(sim.state);
    expect(truck).not.toBeNull();
    const mirror = findTruckMirror(sim.state);
    expect(mirror).not.toBeNull();
    const route = sim.state.routes.find((entry) => entry.id === mirror?.routeId);
    expect(route).toBeDefined();
    if (!truck || !route) return;

    const notes: string[] = [];
    const order = new OrderWiringController({
      sim,
      notify: (text, kind) => notes.push(`${kind ?? 'info'}:${text}`),
      getSelectedVehicleId: () => null,
      getSelectedRouteId: () => null,
    });
    order.attach(new FakeElement('DIV') as unknown as HTMLElement);
    order.setActivePanel('routes');
    expect(order.openRoute(route.id)).toBe(true);

    // Edits on the mirror route update the live truck view order list.
    expect(order.editor.addStop(703)).toBe(true);
    expect(route.orders).toHaveLength(1);
    expect(truck.orders).toHaveLength(1);
    expect(truck.orders[0]?.stopId).toBe(703);
    expect(truck.orders[0]?.load).toBe('load');

    expect(order.editor.setRule(0, 'full')).toBe(true);
    expect(route.orders[0]?.load).toBe('full');
    expect(truck.orders[0]?.load).toBe('full');

    // Rules the legacy single truck cannot hold are still refused with the same message.
    expect(order.editor.setRule(0, 'wait')).toBe(false);
    expect(order.editor.getMessage()?.kind).toBe('error');
    expect(order.editor.getMessage()?.text).toContain('single truck supports only');
    expect(route.orders[0]?.load).toBe('full');
    expect(truck.orders[0]?.load).toBe('full');

    // A tick keeps the truck view and the mirror route in step after the edit.
    sim.tick();
    expect(route.orders).toHaveLength(1);
    expect(route.orders[0]?.load).toBe('full');
    expect(truck.orders).toHaveLength(1);
    expect(truck.orders[0]?.load).toBe('full');
    expect(notes.some((note) => note.startsWith('error:'))).toBe(false);
  });
});
