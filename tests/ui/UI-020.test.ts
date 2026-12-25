import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getOrientation } from '../../src/data/orientation';
import { Simulation } from '../../src/sim/simulation';
import { advanceMilestone } from '../../src/sim/unlocks/state';
import { DEALERSHIP_VEHICLE_REGISTRY } from '../../src/ui/panels/dealership';
import {
  BuyVehicleController,
  buildBuySelection,
  buyVehicleAtTile,
  checkBuyAtTile,
  collectFleetDepots,
  findMatchingDepot,
  gameYear,
} from '../../src/ui/panels/buyVehicle';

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
  currentTarget: FakeElement | null;
}

class FakeElement {
  parent: FakeElement | null = null;
  id = '';
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  title = '';
  type = '';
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

  click(): void {
    if (this.disabled) return;
    const event: FakeEvent = { type: 'click', target: this, currentTarget: this };
    let node: FakeElement | null = this;
    while (node) {
      event.currentTarget = node;
      for (const listener of [...node.listeners]) {
        if (listener.type === 'click') listener.fn(event);
      }
      node = node.parent;
    }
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

function newState() {
  const sim = Simulation.newGame();
  sim.state.money = 1_000_000;
  return sim.state;
}

function addRoadDepot(state: ReturnType<typeof newState>, id = 1, x = 10, y = 10) {
  state.depots.push({ id, tile: { x, y }, orientation: 1 });
  const entry = getOrientation(1);
  state.roads[(y + entry.dy) * state.mapSize + (x + entry.dx)] = true;
  return { x, y };
}

function addRailDepot(state: ReturnType<typeof newState>, id = 5, x = 20, y = 20) {
  state.railDepots = {
    version: 1,
    depots: [
      {
        id,
        name: 'Test Rail Depot',
        tile: { x, y },
        tiles: [
          { x, y },
          { x: x + 1, y },
          { x, y: y + 1 },
          { x: x + 1, y: y + 1 },
        ],
        trackTiles: [],
      },
    ],
  };
  return { x, y };
}

describe('UI-020 buy selection', () => {
  test('builds a starter truck selection with name, cost and depot hint', () => {
    const state = newState();
    const res = buildBuySelection(state, { transport: 'truck', typeId: 'small_truck' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.selection.transport).toBe('truck');
    expect(res.selection.typeName).toBe('Small Truck');
    expect(res.selection.displayName).toBe('Small Truck');
    expect(res.selection.cost).toBe(3_000);
    expect(res.selection.depotKind).toBe('road_depot');
    expect(res.selection.depotLabel).toBe('road depot');
    expect(res.selection.wagonTypeIds).toEqual([]);
  });

  test('rejects locked, unknown and wrong-transport models with clear errors', () => {
    const state = newState();
    const locked = buildBuySelection(state, { transport: 'truck', typeId: 'city_van' });
    expect(locked.ok).toBe(false);
    if (!locked.ok) expect(locked.error).toContain('locked');
    const unknown = buildBuySelection(state, { transport: 'truck', typeId: 'not_a_type' });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error).toContain('Unknown vehicle type');
    const wrong = buildBuySelection(state, { transport: 'plane', typeId: 'small_truck' });
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.error).toContain('not a plane');
  });

  test('builds a train consist selection with wagon cost and rejects invalid wagons', () => {
    const state = newState();
    state.unlocks = advanceMilestone(state.unlocks, 'vehiclesOwned', 4);
    const res = buildBuySelection(state, {
      transport: 'train',
      typeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'open_wagon'],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.selection.displayName).toBe('Yard Shunter + 2 wagons');
    expect(res.selection.wagonTypeIds).toEqual(['open_wagon', 'open_wagon']);
    const loco = DEALERSHIP_VEHICLE_REGISTRY.byId.get('yard_shunter');
    const wagon = DEALERSHIP_VEHICLE_REGISTRY.byId.get('open_wagon');
    expect(res.selection.cost).toBe((loco?.purchaseCost ?? 0) + 2 * (wagon?.purchaseCost ?? 0));
    expect(res.selection.depotKind).toBe('rail_depot');

    const bad = buildBuySelection(state, {
      transport: 'train',
      typeId: 'yard_shunter',
      wagonTypeIds: ['small_truck'],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('not valid');
  });
});

describe('UI-020 depots and tile checks', () => {
  test('collects legacy road depots and rail depots with matching kinds', () => {
    const state = newState();
    addRoadDepot(state);
    addRailDepot(state);
    const depots = collectFleetDepots(state);
    expect(depots.some((d) => d.id === 1 && d.kind === 'road_depot')).toBe(true);
    expect(depots.some((d) => d.id === 5 && d.kind === 'rail_depot')).toBe(true);
    expect(findMatchingDepot(state, { x: 10, y: 10 }, 'truck')?.id).toBe(1);
    expect(findMatchingDepot(state, { x: 20, y: 20 }, 'train')?.id).toBe(5);
    expect(findMatchingDepot(state, { x: 20, y: 20 }, 'truck')).toBeNull();
  });

  test('accepts a plain road tile for the starter truck and a road depot for trucks', () => {
    const state = newState();
    const depotTile = addRoadDepot(state);
    const roadTile = { x: 30, y: 30 };
    state.roads[30 * state.mapSize + 30] = true;
    const built = buildBuySelection(state, { transport: 'truck', typeId: 'small_truck' });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(checkBuyAtTile(state, built.selection, roadTile).ok).toBe(true);
    expect(checkBuyAtTile(state, built.selection, roadTile).onRoad).toBe(true);
    const atDepot = checkBuyAtTile(state, built.selection, depotTile);
    expect(atDepot.ok).toBe(true);
    expect(atDepot.depotId).toBe(1);
  });

  test('shows clear errors for wrong depot kind, missing money and locked models', () => {
    const state = newState();
    const railTile = addRailDepot(state);
    const truck = buildBuySelection(state, { transport: 'truck', typeId: 'small_truck' });
    expect(truck.ok).toBe(true);
    if (!truck.ok) return;
    const wrongDepot = checkBuyAtTile(state, truck.selection, railTile);
    expect(wrongDepot.ok).toBe(false);
    expect(wrongDepot.error).toContain('needs a road depot');
    expect(wrongDepot.error).toContain('rail depot');

    const noDepot = checkBuyAtTile(state, truck.selection, { x: 2, y: 2 });
    expect(noDepot.ok).toBe(false);
    expect(noDepot.error).toContain('needs a road depot');

    state.money = 100;
    const poor = checkBuyAtTile(state, truck.selection, { x: 2, y: 2 });
    expect(poor.ok).toBe(false);
    expect(poor.error).toContain('Not enough money');
    expect(poor.error).toContain('Small Truck');

    state.money = 1_000_000;
    const old = gameYear(state);
    expect(old).toBe(2000);
    state.day = 365 * 6;
    expect(gameYear(state)).toBeGreaterThan(2000);
  });
});

describe('UI-020 purchases', () => {
  test('buys more than one vehicle at a matching fleet depot and deducts cost each time', () => {
    const state = newState();
    const depotTile = addRoadDepot(state);
    const built = buildBuySelection(state, { transport: 'truck', typeId: 'small_truck' });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const before = state.vehicles.length;
    const first = buyVehicleAtTile(state, built.selection, depotTile);
    expect(first.ok).toBe(true);
    expect(first.cost).toBe(3_000);
    expect(first.fleetCount).toBe(before + 1);
    const second = buyVehicleAtTile(state, built.selection, depotTile);
    expect(second.ok).toBe(true);
    expect(second.fleetCount).toBe(before + 2);
    expect(state.vehicles.length).toBe(before + 2);
    expect(state.money).toBe(1_000_000 - 6_000);
    expect(state.vehicles.filter((v) => v.name.startsWith('Small Truck')).length).toBeGreaterThanOrEqual(2);
  });

  test('buys a train consist at a rail depot with its wagons and cost', () => {
    const state = newState();
    state.unlocks = advanceMilestone(state.unlocks, 'vehiclesOwned', 4);
    const railTile = addRailDepot(state);
    const built = buildBuySelection(state, {
      transport: 'train',
      typeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon'],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const before = state.vehicles.length;
    const res = buyVehicleAtTile(state, built.selection, railTile);
    expect(res.ok).toBe(true);
    expect(res.cost).toBe(built.selection.cost);
    expect(res.fleetCount).toBe(before + 1);
    expect(state.money).toBe(1_000_000 - built.selection.cost);
    const bought = state.vehicles[state.vehicles.length - 1] as unknown as {
      transport?: string;
      units?: Array<{ typeId?: string }>;
    };
    expect(bought.transport).toBe('train');
    expect(bought.units?.length).toBe(2);
    expect(bought.units?.[0]?.typeId).toBe('yard_shunter');
    expect(bought.units?.[1]?.typeId).toBe('open_wagon');
  });

  test('uses the legacy truck callback for a plain road tile and returns its error', () => {
    const state = newState();
    state.roads[30 * state.mapSize + 30] = true;
    const built = buildBuySelection(state, { transport: 'truck', typeId: 'small_truck' });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const calls: Array<{ x: number; y: number; typeId: string }> = [];
    const ok = buyVehicleAtTile(state, built.selection, { x: 30, y: 30 }, {
      buyLegacyTruck: (x, y, typeId) => {
        calls.push({ x, y, typeId });
        return { ok: true };
      },
    });
    expect(ok.ok).toBe(true);
    expect(calls).toEqual([{ x: 30, y: 30, typeId: 'small_truck' }]);
    const fail = buyVehicleAtTile(state, built.selection, { x: 30, y: 30 }, {
      buyLegacyTruck: () => ({ ok: false, error: 'No money.' }),
    });
    expect(fail.ok).toBe(false);
    expect(fail.error).toBe('No money.');
  });

  test('keeps the legacy one-truck rule on plain road tiles and points to a depot', () => {
    const sim = Simulation.newGame();
    const state = sim.state;
    state.money = 1_000_000;
    state.roads[30 * state.mapSize + 30] = true;
    const bought = sim.buyTruck(30, 30);
    expect(bought.ok).toBe(true);
    expect(state.truck).not.toBeNull();
    const built = buildBuySelection(state, { transport: 'truck', typeId: 'small_truck' });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const check = checkBuyAtTile(state, built.selection, { x: 30, y: 30 });
    expect(check.ok).toBe(false);
    expect(check.error).toContain('road depot');
  });
});

describe('UI-020 controller and main wiring', () => {
  test('picker selects an unlocked model, then buys it on a later click', () => {
    const state = newState();
    state.roads[30 * state.mapSize + 30] = true;
    const selected: string[] = [];
    const controller = new BuyVehicleController({ onSelect: (s) => selected.push(s.displayName) });
    const root = fakeEl();
    controller.mountPicker(root as unknown as HTMLElement, state);
    controller.getPanel().buy('small_truck');
    expect(selected).toEqual(['Small Truck']);
    expect(controller.getSelection()?.typeId).toBe('small_truck');
    const check = controller.checkAtTile(state, { x: 30, y: 30 });
    expect(check.ok).toBe(true);
    let legacyCalls = 0;
    const res = controller.buyAtTile(state, { x: 30, y: 30 }, {
      buyLegacyTruck: () => {
        legacyCalls += 1;
        return { ok: true };
      },
    });
    expect(res.ok).toBe(true);
    expect(legacyCalls).toBe(1);
    expect(controller.getSelection()?.typeId).toBe('small_truck');
  });

  test('picker rejects a locked model and keeps no selection', () => {
    const state = newState();
    const selected: string[] = [];
    const controller = new BuyVehicleController({ onSelect: (s) => selected.push(s.typeId) });
    controller.mountPicker(fakeEl() as unknown as HTMLElement, state);
    controller.getPanel().setTab('train');
    controller.getPanel().buy('express_loco');
    expect(selected).toEqual([]);
    expect(controller.getSelection()).toBeNull();
    expect(controller.getPanel().getMessage()?.kind).toBe('error');
  });

  test('main.ts wires the picker, buy tool, cursor cost and toasts', () => {
    const source = readMainWithWiring();
    expect(source).toMatch(/import \{[^}]*\bBuyVehicleController\b[^}]*\} from '(?:\.\.\/\.\.\/|\.\/)ui\/panels\/buyVehicle'/);
    expect(source).toContain("hudShell.registerPanel('buy'");
    expect(source).toContain('buyVehicle.mountPicker(body, sim.state)');
    expect(source).toContain('buyVehicle.checkAtTile(sim.state');
    expect(source).toContain('formatMoney(selection.cost)');
    expect(source).toContain('hudShell?.open(\'buy\')');
    expect(source).toContain('buyLegacyTruck: (x, y, typeId) => actions.buyTruck(x, y, typeId)');
    expect(source).not.toContain("if (next === 'buytruck' && sim.state.truck)");
  });
});
