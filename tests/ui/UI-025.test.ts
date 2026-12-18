import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  VehicleInfoPanel,
  buildVehicleInfoView,
  createVehicleInfoPanel,
} from '../../src/ui/panels/vehicleInfo';
import type { GameState } from '../../src/sim/types';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

// --- Minimal DOM fakes ---

class FakeElement {
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;

  constructor(readonly tagName: string) {}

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
    if (node.className.split(/\s+/).includes(className)) out.push(node);
  });
  return out;
}

function one(root: FakeElement, className: string): FakeElement {
  const found = byClass(root, className);
  expect(found.length).toBe(1);
  return found[0]!;
}

function fieldValue(root: FakeElement, key: string): string {
  const rows = byClass(root, `vehicle-info-row-${key}`);
  expect(rows.length).toBe(1);
  const values = byClass(rows[0]!, 'vehicle-info-row-value');
  expect(values.length).toBe(1);
  return values[0]!.textContent;
}

// --- Fixtures ---

function makeVehicle(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    name: 'Truck 1',
    transport: 'truck',
    typeId: 'stage1_truck',
    units: [
      {
        id: 1,
        typeId: 'stage1_truck',
        condition: 0.9,
        odometer: 10,
        cargo: { typeId: 'grain', amount: 4 },
      },
    ],
    routeId: 1,
    groupId: null,
    tile: { x: 5, y: 6 },
    lastDir: 0,
    currentOrder: 0,
    path: [],
    pathIndex: 0,
    progress: 0,
    status: 'moving',
    dwellTicks: 0,
    dwellReason: 'service',
    alert: null,
    tripDistance: 3,
    tripTicks: 10,
    ageTicks: 200,
    unitsDriven: 3,
    incomeTotal: 500,
    runningCostTotal: 100,
    ...overrides,
  };
}

function makeState(
  vehicles: Record<string, unknown>[] = [makeVehicle()],
  routes: Record<string, unknown>[] = [{ id: 1, name: 'Grain run', transport: 'truck' }],
): GameState {
  return {
    version: 12,
    seed: 1,
    mapSize: 32,
    heights: [],
    roads: [],
    money: 1000,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 10,
    industries: [],
    towns: [],
    depots: [],
    stations: [],
    truck: null,
    vehicles,
    routes,
    groups: [],
    unlocks: {},
    ledger: [],
    recipes: {},
    consumerDemand: {},
  } as unknown as GameState;
}

function snapshot(state: GameState): string {
  return JSON.stringify(state);
}

// --- Tests ---

describe('UI-025 vehicle info view', () => {
  test('shows type, status, cargo, route and profit for a selected vehicle', () => {
    const state = makeState();
    const view = buildVehicleInfoView(state, 1)!;
    expect(view.vehicleId).toBe(1);
    expect(view.name).toBe('Truck 1');
    expect(view.transport).toBe('truck');
    expect(view.status).toBe('moving');
    expect(view.statusLabel).not.toBe('');
    expect(view.cargoAmount).toBe(4);
    expect(view.cargoText.toLowerCase()).toContain('grain');
    expect(view.routeId).toBe(1);
    expect(view.routeName).toBe('Grain run');
    expect(view.routeSummary).toBe('Grain run');
    expect(view.profit).toBe(400);
    expect(view.profitText).toContain('400');
    expect(view.profitSummary).toContain('400');
    expect(view.typeSummary).toContain(view.typeName);
    expect(view.cargoSummary).toContain('of');
    expect(view.unitSummary).toBeTruthy();
  });

  test('shows type when route is missing and an alert when present', () => {
    const state = makeState(
      [makeVehicle({ id: 2, name: 'Lone truck', routeId: null, status: 'idle', alert: 'No route' })],
      [],
    );
    const view = buildVehicleInfoView(state, 2)!;
    expect(view.routeId).toBeNull();
    expect(view.routeSummary).toBe('No route');
    expect(view.statusSummary).toContain('No route');
    expect(view.alert).toBe('No route');
    expect(view.profitSummary).toBe(view.profitText);
  });

  test('shows train units list for a multi-unit train', () => {
    const state = makeState([
      makeVehicle({
        id: 3,
        name: 'Train 1',
        transport: 'train',
        typeId: 'stage1_loco',
        units: [
          { id: 11, typeId: 'stage1_loco', condition: 0.8, odometer: 0, cargo: null },
          { id: 12, typeId: 'stage1_wagon', condition: 0.7, odometer: 0, cargo: { typeId: 'grain', amount: 6 } },
        ],
      }),
    ]);
    const view = buildVehicleInfoView(state, 3)!;
    expect(view.transport).toBe('train');
    expect(view.units.length).toBe(2);
    expect(view.unitSummary).toBeTruthy();
  });

  test('returns null for unknown ids and throws for invalid ids or malformed state', () => {
    const state = makeState();
    expect(buildVehicleInfoView(state, 99)).toBeNull();
    expect(() => buildVehicleInfoView(state, 0)).toThrow(TypeError);
    expect(() => buildVehicleInfoView(state, 1.5)).toThrow(TypeError);
    expect(() => buildVehicleInfoView({} as GameState, 1)).toThrow(TypeError);
    expect(() => buildVehicleInfoView(null as unknown as GameState, 1)).toThrow(TypeError);
  });

  test('never writes to the simulation state', () => {
    const state = makeState([makeVehicle(), makeVehicle({ id: 2, name: 'Truck 2' })]);
    const before = snapshot(state);
    const root = new FakeElement('DIV');
    const panel = createVehicleInfoPanel();
    panel.mount(root as unknown as HTMLElement);
    panel.update({ state, vehicleId: 1 });
    panel.update({ state, vehicleId: 2 });
    panel.update({ state, vehicleId: 99 });
    panel.update({ state, vehicleId: null });
    expect(snapshot(state)).toBe(before);
  });

  test('source stays pure: no Three.js imports and no fleet mutation helpers', () => {
    const src = read('../../src/ui/panels/vehicleInfo.ts');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/from ['"]three['"]/);
    expect(code).not.toMatch(/setVehicleRoute|assignRoute|cloneVehicle|sellVehicle|buyVehicle|\.push\s*\(/);
  });
});

describe('UI-025 vehicle info panel DOM', () => {
  test('renders type, status, cargo, route and profit rows', () => {
    const state = makeState();
    const root = new FakeElement('DIV');
    const panel = new VehicleInfoPanel();
    panel.mount(root as unknown as HTMLElement);
    expect(one(root, 'vehicle-info-empty').textContent).toBe('Select a vehicle to see its details.');

    panel.update({ state, vehicleId: 1 });
    const rootEl = one(root, 'vehicle-info');
    expect(rootEl.dataset.vehicleId).toBe('1');
    expect(rootEl.dataset.transport).toBe('truck');
    expect(rootEl.dataset.status).toBe('moving');
    expect(rootEl.dataset.hasVehicle).toBe('true');
    expect(one(root, 'vehicle-info-title').textContent).toBe('Truck 1');
    expect(one(root, 'vehicle-info-transport').textContent).not.toBe('');
    expect(fieldValue(root, 'type')).toContain('stage1_truck');
    expect(fieldValue(root, 'status').length).toBeGreaterThan(0);
    expect(fieldValue(root, 'cargo').toLowerCase()).toContain('grain');
    expect(fieldValue(root, 'route')).toBe('Grain run');
    expect(fieldValue(root, 'profit')).toContain('400');
    expect(fieldValue(root, 'condition')).toContain('%');
    expect(byClass(root, 'vehicle-info-alert').length).toBe(0);
    expect(panel.getView()!.name).toBe('Truck 1');
    expect(panel.getMessage()).toBeNull();
  });

  test('renders alert and unit list for a train', () => {
    const state = makeState([
      makeVehicle({
        id: 3,
        name: 'Train 1',
        transport: 'train',
        units: [
          { id: 11, typeId: 'stage1_loco', condition: 0.8, odometer: 0, cargo: null },
          { id: 12, typeId: 'stage1_wagon', condition: 0.7, odometer: 0, cargo: { typeId: 'grain', amount: 6 } },
        ],
        alert: 'Low fuel',
      }),
    ]);
    const root = new FakeElement('DIV');
    const panel = createVehicleInfoPanel();
    panel.mount(root as unknown as HTMLElement);
    panel.update({ state, vehicleId: 3 });
    expect(byClass(root, 'vehicle-info-alert').length).toBe(1);
    expect(one(root, 'vehicle-info-alert').textContent).toBe('Low fuel');
    expect(byClass(root, 'vehicle-info-unit').length).toBe(2);
    expect(fieldValue(root, 'status')).toContain('Low fuel');
  });

  test('shows unknown-vehicle message and empty state', () => {
    const state = makeState();
    const root = new FakeElement('DIV');
    const panel = createVehicleInfoPanel();
    panel.mount(root as unknown as HTMLElement);
    panel.update({ state, vehicleId: 42 });
    expect(one(root, 'vehicle-info').dataset.hasVehicle).toBe('false');
    expect(one(root, 'vehicle-info-message').textContent).toBe('Vehicle 42 was not found.');
    expect(panel.getView()).toBeNull();
    expect(panel.getMessage()!.kind).toBe('info');

    panel.update({ state, vehicleId: null });
    expect(one(root, 'vehicle-info-empty').textContent).toBe('Select a vehicle to see its details.');
  });

  test('remounts cleanly and unmount removes content', () => {
    const state = makeState();
    const root = new FakeElement('DIV');
    const panel = createVehicleInfoPanel();
    panel.mount(root as unknown as HTMLElement);
    panel.update({ state, vehicleId: 1 });
    panel.mount(root as unknown as HTMLElement);
    expect(byClass(root, 'vehicle-info').length).toBe(1);
    panel.unmount();
    expect(root.children.length).toBe(0);
    expect(() => panel.mount(null as unknown as HTMLElement)).toThrow(TypeError);
  });
});
