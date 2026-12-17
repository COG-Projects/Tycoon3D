import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FLEET_VEHICLE_REGISTRY } from '../../src/sim/fleet/actions';
import { createFleetState } from '../../src/sim/fleet/state';
import {
  CARGO_CLASSES,
  TRANSPORT_KINDS,
  VEHICLE_STATUSES,
  type FleetState,
  type TransportKind,
  type VehicleState,
  type VehicleStatus,
  type VehicleUnit,
} from '../../src/sim/fleet/types';
import type { RouteGroup } from '../../src/sim/routes/types';
import { createVehicleRegistry } from '../../src/sim/unlocks/registry';
import type { BoatVehicleType, PlaneVehicleType, VehicleType } from '../../src/data/vehicles/types';
import {
  FLEET_LIST_COLUMNS,
  FLEET_SERVICE_CONDITION,
  FLEET_VIEWS_STORAGE_KEY,
  FleetListPanel,
  buildFleetListView,
  createBuiltInFleetViews,
  createDefaultFleetFilters,
  createFleetListPanel,
  filtersEqual,
  matchesFleetFilters,
  normalizeFleetFilters,
  normalizeFleetSort,
  parseSavedFleetViews,
  serializeSavedFleetViews,
  sortFleetRows,
  type FleetListSavedView,
  type FleetRowView,
} from '../../src/ui/panels/fleetList';

// --- Synthetic vehicle types for the plane and boat rows ---

const testPlane: PlaneVehicleType = {
  id: 'sky_test',
  name: 'Sky Test',
  description: 'Synthetic feeder aircraft for fleet list tests.',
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
  description: 'Synthetic river barge for fleet list tests.',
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

function typeOf(typeId: string): VehicleType {
  const type = REGISTRY.byId.get(typeId);
  if (!type) throw new Error(`Missing test type ${typeId}`);
  return type;
}

const SMALL_TRUCK_CAPACITY = typeOf('small_truck').transport === 'truck' ? typeOf('small_truck').capacity : 0;
const TRUCK_CLASS = typeOf('small_truck').vehicleClass;
const TRUCK_ERA = typeOf('small_truck').era;

const OPEN_WAGON_CAPACITY = typeOf('open_wagon').transport === 'train' ? (typeOf('open_wagon') as { capacity: number }).capacity : 0;
const VAN_WAGON_CAPACITY = typeOf('van_wagon').transport === 'train' ? (typeOf('van_wagon') as { capacity: number }).capacity : 0;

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
  currentOrder?: number;
  alert?: string | null;
  incomeTotal?: number;
  runningCostTotal?: number;
  ticksActive?: number;
  condition?: number;
  ageTicks?: number;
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
    currentOrder: options.currentOrder ?? (options.routeId === undefined || options.routeId === null ? -1 : 0),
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

const STATUS_CYCLE: VehicleStatus[] = ['idle', 'driving', 'dwelling', 'waitingForRoute', 'queued'];

function makeFleet(): FleetState {
  const fleet = createFleetState();
  fleet.routes.push(
    { id: 1, name: 'Grain Line', transport: 'truck', orders: [], groupId: null },
    { id: 2, name: 'Ore Rail', transport: 'train', orders: [], groupId: null },
    { id: 3, name: 'Island Ferry', transport: 'boat', orders: [], groupId: null },
    { id: 4, name: 'Sky Hop', transport: 'plane', orders: [], groupId: null },
  );
  const group: RouteGroup = {
    id: 10,
    name: 'Grain Chain',
    routeIds: [1],
    vehicleIds: [],
    sharedOrders: null,
    color: null,
  };
  fleet.groups.push(group);

  // 120 trucks with a spread of status, cargo fill, condition, profit, alerts and age.
  for (let i = 1; i <= 120; i++) {
    const id = 100 + i;
    const cargoAmount = i % 9 === 0 ? 0 : (i % SMALL_TRUCK_CAPACITY) + 1;
    const loss = i % 4 === 0;
    const income = loss ? 100 : 500 + i * 10;
    const running = loss ? 400 : 200;
    const needsService = i % 5 === 0;
    const status = STATUS_CYCLE[i % STATUS_CYCLE.length];
    const alert = i % 10 === 0 ? `Low condition (${i})` : null;
    fleet.vehicles.push(
      makeVehicle(
        id,
        `Truck ${String(i).padStart(3, '0')}`,
        'truck',
        'small_truck',
        [
          makeUnit(
            id * 10,
            'small_truck',
            needsService ? 0.3 : 0.95,
            i * 365 * 20,
            cargoAmount > 0 ? { typeId: 'grain', amount: cargoAmount } : null,
          ),
        ],
        {
          routeId: i % 3 === 0 ? null : 1,
          groupId: i % 6 === 0 ? 10 : null,
          status,
          alert,
          incomeTotal: income,
          runningCostTotal: running,
          ticksActive: 200,
        },
      ),
    );
  }

  // Train 501: loco + 3 wagons, one wagon loaded with grain. Healthy profit.
  fleet.vehicles.push(
    makeVehicle(
      501,
      'Ore Express',
      'train',
      'yard_shunter',
      [
        makeUnit(5010, 'yard_shunter', 0.9, 400),
        makeUnit(5011, 'open_wagon', 0.85, 420, { typeId: 'grain', amount: 12 }),
        makeUnit(5012, 'open_wagon', 0.8, 430, null),
        makeUnit(5013, 'van_wagon', 0.9, 440, null),
      ],
      {
        routeId: 2,
        groupId: 10,
        status: 'driving',
        incomeTotal: 5000,
        runningCostTotal: 1000,
        ticksActive: 400,
      },
    ),
  );

  // Train 502: loco + 1 wagon, needs service, losing money, alert, no route group.
  fleet.vehicles.push(
    makeVehicle(
      502,
      'Empty Shunter',
      'train',
      'yard_shunter',
      [makeUnit(5020, 'yard_shunter', 0.4, 2000), makeUnit(5021, 'open_wagon', 0.45, 2100)],
      {
        routeId: 2,
        status: 'idle',
        alert: 'No compatible wagon',
        incomeTotal: 100,
        runningCostTotal: 400,
        ticksActive: 100,
      },
    ),
  );

  // Plane 503: loaded with mail, profitable.
  fleet.vehicles.push(
    makeVehicle(
      503,
      'Sky Hopper',
      'plane',
      'sky_test',
      [makeUnit(5030, 'sky_test', 1, 100, { typeId: 'mail', amount: 5 })],
      {
        routeId: 4,
        status: 'dwelling',
        incomeTotal: 2500,
        runningCostTotal: 500,
        ticksActive: 200,
      },
    ),
  );

  // Boat 504: half loaded with grain, losing money, alert, old.
  fleet.vehicles.push(
    makeVehicle(
      504,
      'Island Barge',
      'boat',
      'barge_test',
      [makeUnit(5040, 'barge_test', 0.75, 7300, { typeId: 'grain', amount: 18 })],
      {
        routeId: 3,
        status: 'waitingForRoute',
        alert: 'Draft too deep',
        incomeTotal: 200,
        runningCostTotal: 500,
        ticksActive: 200,
      },
    ),
  );
  return fleet;
}

function viewOf(fleet: FleetState, filters: unknown = {}, sort: unknown = {}) {
  return buildFleetListView({ fleet, registry: REGISTRY, filters, sort });
}

function rowFor(fleet: FleetState, vehicleId: number): FleetRowView {
  const view = viewOf(fleet);
  const row = view.rows.find((candidate) => candidate.vehicleId === vehicleId);
  if (!row) throw new Error(`Missing row ${vehicleId}`);
  return row;
}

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
  target: FakeElement | null;
  currentTarget: FakeElement | null;
}

class FakeElement {
  parentElement: FakeElement | null = null;
  id = '';
  className = '';
  textContent = '';
  title = '';
  type = '';
  value = '';
  disabled = false;
  scrollTop = 0;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: (event: FakeEvent) => void }> = [];
  replaceCount = 0;
  private readonly attrs = new Map<string, string>();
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
    this.replaceCount++;
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    if (nodes.length > 0) this.append(...nodes);
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  dispatchEvent(raw: { type: string; target?: FakeElement | null }): FakeEvent {
    const event: FakeEvent = { type: raw.type, target: raw.target ?? this, currentTarget: this };
    let node: FakeElement | null = this;
    while (node) {
      event.currentTarget = node;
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

  trigger(type: string): void {
    this.dispatchEvent({ type });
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

function actionButton(root: FakeElement, action: string, data: Record<string, string> = {}): FakeElement {
  const found = allElements(root).find(
    (node) =>
      node.tagName === 'BUTTON' &&
      node.dataset.action === action &&
      Object.entries(data).every(([key, value]) => node.dataset[key] === value),
  );
  if (!found) throw new Error(`Missing button action=${action} ${JSON.stringify(data)}`);
  return found;
}

function cellOf(row: FakeElement, column: string): FakeElement {
  const cell = row.children.find((child) => child.dataset.column === column);
  if (!cell) throw new Error(`Missing cell ${column}`);
  return cell;
}

function rowEls(root: FakeElement): FakeElement[] {
  return byClass(root, 'fleet-row').filter((el) => !el.classList.contains('fleet-unit-row'));
}

function vehicleRowEl(root: FakeElement, vehicleId: number): FakeElement {
  const found = rowEls(root).find((el) => el.dataset.vehicleId === String(vehicleId));
  if (!found) throw new Error(`Row ${vehicleId} is not rendered`);
  return found;
}

interface MockStorage {
  store: Map<string, string>;
  storage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  writes: Array<{ key: string; value: string }>;
}

function mockStorage(): MockStorage {
  const store = new Map<string, string>();
  const writes: Array<{ key: string; value: string }> = [];
  return {
    store,
    writes,
    storage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
        writes.push({ key, value });
      },
    },
  };
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  await Promise.resolve();
}

function makePanel(storage: MockStorage | null = mockStorage()) {
  const selected: Array<{ vehicleId: number; row: FleetRowView }> = [];
  const panel = createFleetListPanel(
    { onSelect: (vehicleId, row) => selected.push({ vehicleId, row }) },
    { storage: storage ? storage.storage : null, rowHeight: 30, viewportHeight: 90, overscan: 1 },
  );
  const root = fakeRoot();
  panel.mount(root);
  return { panel, root, selected, storage };
}

// --- Pure view model tests ---

describe('FLT-007 fleet list view model', () => {
  test('lists 100+ vehicles of all transports with status, route, group, cargo, capacity, profit and alerts', () => {
    const fleet = makeFleet();
    const view = viewOf(fleet);
    expect(view.totalCount).toBe(124);
    expect(view.filteredCount).toBe(124);
    expect(view.rows).toHaveLength(124);
    expect(view.filters).toEqual(createDefaultFleetFilters());
    expect(view.sort).toEqual({ key: 'name', direction: 'asc' });
    const names = view.rows.map((row) => row.name);
    expect(names).toEqual([...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
    expect(new Set(view.rows.map((row) => row.vehicleId)).size).toBe(124);
    expect(new Set(view.rows.map((row) => row.transport))).toEqual(new Set(TRANSPORT_KINDS));

    const truck = rowFor(fleet, 101);
    expect(truck.transport).toBe('truck');
    expect(truck.transportLabel).toBe('Truck');
    expect(truck.typeName).toBe('Small Truck');
    expect(truck.vehicleClass).toBe(TRUCK_CLASS);
    expect(truck.era).toBe(TRUCK_ERA);
    expect(truck.unitCount).toBe(1);
    expect(truck.unitSummary).toBe('1 unit');
    expect(truck.capacity).toBe(SMALL_TRUCK_CAPACITY);
    expect(truck.cargoAmount).toBe(2);
    expect(truck.cargoName).toBe('Grain');
    expect(truck.cargoText).toBe(`2/${SMALL_TRUCK_CAPACITY} Grain`);
    expect(truck.fillPercent).toBe(Math.round((2 / SMALL_TRUCK_CAPACITY) * 100));
    expect(truck.routeName).toBe('Grain Line');
    expect(truck.status).toBe('driving');
    expect(truck.statusLabel).toBe('Driving');
    expect(truck.profit).toBe(310);
    expect(truck.profitPerDay).toBe(31);
    expect(truck.profitText).toContain('$310');
    expect(truck.hasAlert).toBe(false);
    expect(truck.alertText).toBe('—');

    const emptyTruck = rowFor(fleet, 109);
    expect(emptyTruck.cargoAmount).toBe(0);
    expect(emptyTruck.cargoText).toBe('Empty');
    expect(emptyTruck.fillPercent).toBe(0);
    expect(rowFor(fleet, 110).hasAlert).toBe(true);
    expect(rowFor(fleet, 110).alert).toBe('Low condition (10)');
    expect(rowFor(fleet, 110).needsService).toBe(true);
    expect(rowFor(fleet, 105).needsService).toBe(true);
    expect(rowFor(fleet, 101).needsService).toBe(false);

    const train = rowFor(fleet, 501);
    expect(train.transportLabel).toBe('Train');
    expect(train.unitCount).toBe(4);
    expect(train.unitSummary).toBe('3 wagons');
    expect(train.units.map((unit) => unit.role)).toEqual(['loco', 'wagon', 'wagon', 'wagon']);
    expect(train.units[0].capacity).toBe(0);
    expect(train.capacity).toBe(OPEN_WAGON_CAPACITY * 2 + VAN_WAGON_CAPACITY);
    expect(train.cargoAmount).toBe(12);
    expect(train.cargoName).toBe('Grain');
    expect(train.cargoClasses).toContain('bulk');
    expect(train.routeName).toBe('Ore Rail');
    expect(train.groupName).toBe('Grain Chain');
    expect(train.profit).toBe(4000);
    expect(train.profitPerDay).toBe(200);

    const plane = rowFor(fleet, 503);
    expect(plane.transportLabel).toBe('Plane');
    expect(plane.capacity).toBe(12);
    expect(plane.cargoName).toBe('Mail');
    expect(plane.cargoClasses).toContain('mail');
    expect(plane.era).toBe(2);

    const boat = rowFor(fleet, 504);
    expect(boat.transportLabel).toBe('Boat');
    expect(boat.capacity).toBe(30);
    expect(boat.cargoAmount).toBe(18);
    expect(boat.fillPercent).toBe(60);
    expect(boat.alertText).toBe('Draft too deep');
    expect(boat.profit).toBe(-300);
    expect(boat.profitText).toContain('-$300');
    expect(boat.ageYears).toBeCloseTo(1, 5);
    expect(boat.ageText).toBe('1.0 yrs');

    expect(rowFor(fleet, 502).unitSummary).toBe('1 wagon');
    expect(() => buildFleetListView({ fleet: null as unknown as FleetState })).toThrow(TypeError);
    expect(() =>
      buildFleetListView({ fleet: { vehicles: [], routes: [] } as unknown as FleetState }),
    ).toThrow(TypeError);
  });

  test('filters cover transport, class, era, cargo class, route, group, status, alert, profit, condition and age', () => {
    const fleet = makeFleet();
    expect(viewOf(fleet, { transport: 'truck' }).filteredCount).toBe(120);
    expect(viewOf(fleet, { transport: 'train' }).rows.map((row) => row.vehicleId).sort()).toEqual([501, 502]);
    expect(viewOf(fleet, { transport: 'plane' }).rows.map((row) => row.vehicleId)).toEqual([503]);
    expect(viewOf(fleet, { transport: 'boat' }).rows.map((row) => row.vehicleId)).toEqual([504]);
    expect(viewOf(fleet, { transport: 'truck', status: 'idle' }).rows).toHaveLength(24);
    expect(viewOf(fleet, { routeId: 2 }).filteredCount).toBe(2);
    expect(viewOf(fleet, { groupId: 10 }).filteredCount).toBe(21);
    expect(viewOf(fleet, { groupId: 10 }).rows.some((row) => row.vehicleId === 501)).toBe(true);
    expect(viewOf(fleet, { vehicleClass: 'barge' }).rows.map((row) => row.vehicleId)).toEqual([504]);
    expect(viewOf(fleet, { cargoClass: 'mail' }).rows.map((row) => row.vehicleId)).toEqual([503]);
    const eraRows = viewOf(fleet, { era: 2 }).rows;
    expect(eraRows.every((row) => row.era === 2)).toBe(true);
    expect(eraRows.some((row) => row.vehicleId === 503)).toBe(true);
    expect(viewOf(fleet, { profit: 'loss' }).rows.every((row) => row.profit < 0)).toBe(true);
    expect(viewOf(fleet, { profit: 'loss' }).filteredCount).toBe(32);
    expect(viewOf(fleet, { profit: 'profit' }).rows.every((row) => row.profit > 0)).toBe(true);
    expect(viewOf(fleet, { profit: 'profit' }).filteredCount).toBe(92);
    expect(viewOf(fleet, { alert: 'alert' }).filteredCount).toBe(14);
    expect(viewOf(fleet, { alert: 'alert' }).rows.every((row) => row.hasAlert)).toBe(true);
    expect(viewOf(fleet, { alert: 'alert' }).rows.some((row) => row.vehicleId === 110)).toBe(true);
    expect(viewOf(fleet, { alert: 'alert' }).rows.some((row) => row.vehicleId === 502)).toBe(true);
    expect(viewOf(fleet, { alert: 'alert' }).rows.some((row) => row.vehicleId === 504)).toBe(true);
    expect(viewOf(fleet, { alert: 'clear' }).filteredCount).toBe(110);
    expect(viewOf(fleet, { alert: 'clear' }).rows.every((row) => !row.hasAlert)).toBe(true);
    expect(viewOf(fleet, { condition: 'needsService' }).filteredCount).toBe(25);
    expect(viewOf(fleet, { condition: 'needsService' }).rows.every((row) => row.needsService)).toBe(true);
    expect(viewOf(fleet, { condition: 'needsService' }).rows.some((row) => row.vehicleId === 105)).toBe(true);
    expect(viewOf(fleet, { condition: 'needsService' }).rows.some((row) => row.vehicleId === 502)).toBe(true);
    expect(viewOf(fleet, { condition: 'good' }).filteredCount).toBe(99);
    const trucksOverFive = viewOf(fleet, { ageMinYears: 5 });
    expect(trucksOverFive.rows.every((row) => row.ageYears >= 5)).toBe(true);
    expect(trucksOverFive.rows.some((row) => row.vehicleId === 105)).toBe(true);
    expect(trucksOverFive.rows.some((row) => row.vehicleId === 104)).toBe(false);
    expect(trucksOverFive.rows.some((row) => row.vehicleId === 504)).toBe(false);
    const exactlyFive = viewOf(fleet, { ageMinYears: 5, ageMaxYears: 5 });
    expect(exactlyFive.filteredCount).toBe(1);
    expect(exactlyFive.rows[0].vehicleId).toBe(105);
    expect(exactlyFive.rows[0].ageYears).toBe(5);
    expect(viewOf(fleet, { ageMaxYears: 0 }).filteredCount).toBe(0);
    const combined = viewOf(fleet, { transport: 'train', alert: 'alert', condition: 'needsService' });
    expect(combined.rows.map((row) => row.vehicleId)).toEqual([502]);
    expect(combined.totalCount).toBe(124);

    const truck = rowFor(fleet, 110);
    expect(matchesFleetFilters(truck, createDefaultFleetFilters())).toBe(true);
    expect(matchesFleetFilters(truck, { ...createDefaultFleetFilters(), routeId: 1 })).toBe(true);
    expect(matchesFleetFilters(truck, { ...createDefaultFleetFilters(), routeId: 2 })).toBe(false);
    expect(matchesFleetFilters(truck, { ...createDefaultFleetFilters(), status: 'driving' })).toBe(false);
    expect(matchesFleetFilters(truck, { ...createDefaultFleetFilters(), alert: 'clear' })).toBe(false);
    expect(matchesFleetFilters(truck, { ...createDefaultFleetFilters(), cargoClass: 'mail' })).toBe(false);
    expect(matchesFleetFilters(truck, { ...createDefaultFleetFilters(), vehicleClass: TRUCK_CLASS })).toBe(true);
    expect(matchesFleetFilters(truck, { ...createDefaultFleetFilters(), era: TRUCK_ERA })).toBe(true);
    expect(matchesFleetFilters(truck, { ...createDefaultFleetFilters(), profit: 'profit' })).toBe(true);
    expect(matchesFleetFilters(truck, { ...createDefaultFleetFilters(), profit: 'loss' })).toBe(false);
    expect(
      matchesFleetFilters(rowFor(fleet, 104), { ...createDefaultFleetFilters(), profit: 'loss' }),
    ).toBe(true);
    expect(matchesFleetFilters(truck, { ...createDefaultFleetFilters(), condition: 'good' })).toBe(false);
    expect(matchesFleetFilters(truck, { ...createDefaultFleetFilters(), condition: 'needsService' })).toBe(true);
    const combinedAlerts = viewOf(fleet, { transport: 'truck', status: 'idle', alert: 'alert' });
    expect(combinedAlerts.filteredCount).toBe(12);
    expect(combinedAlerts.rows.every((row) => row.transport === 'truck' && row.status === 'idle' && row.hasAlert)).toBe(true);

    // Bad filter values fall back to defaults instead of throwing.
    const raw = {
      transport: 'submarine',
      status: 'flying',
      alert: 'maybe',
      routeId: -4,
      groupId: 'ten',
      cargoClass: 'rocks',
      era: 1.5,
      profit: 'rich',
      condition: 'broken',
      ageMinYears: -1,
      ageMaxYears: 'old',
      vehicleClass: '   ',
    };
    expect(normalizeFleetFilters(raw)).toEqual(createDefaultFleetFilters());
    expect(normalizeFleetFilters(null)).toEqual(createDefaultFleetFilters());
    const custom = normalizeFleetFilters({
      transport: 'train',
      status: 'idle',
      alert: 'alert',
      routeId: 2,
      groupId: 10,
      vehicleClass: 'heavy',
      cargoClass: 'bulk',
      era: 3,
      profit: 'loss',
      condition: 'needsService',
      ageMinYears: 1,
      ageMaxYears: 10,
    });
    expect(custom).toEqual({
      transport: 'train',
      status: 'idle',
      alert: 'alert',
      routeId: 2,
      groupId: 10,
      vehicleClass: 'heavy',
      cargoClass: 'bulk',
      era: 3,
      profit: 'loss',
      condition: 'needsService',
      ageMinYears: 1,
      ageMaxYears: 10,
    });
    expect(filtersEqual(custom, { ...custom })).toBe(true);
    expect(filtersEqual(custom, createDefaultFleetFilters())).toBe(false);
  });

  test('sorting orders rows by every column with direction and deterministic ties', () => {
    const fleet = makeFleet();
    const base = viewOf(fleet);
    const profitDesc = viewOf(fleet, {}, { key: 'profit', direction: 'desc' });
    expect(profitDesc.rows[0].vehicleId).toBe(501);
    expect(profitDesc.rows[0].profit).toBeGreaterThanOrEqual(profitDesc.rows[1].profit);
    const profitAsc = viewOf(fleet, {}, { key: 'profit', direction: 'asc' });
    expect(profitAsc.rows[0].profit).toBeLessThanOrEqual(profitAsc.rows[1].profit);
    expect(profitAsc.rows.every((row) => row.vehicleId !== 501 || profitAsc.rows.indexOf(row) === profitAsc.rows.length - 1)).toBe(true);

    const cargoDesc = viewOf(fleet, {}, { key: 'cargo', direction: 'desc' });
    expect(cargoDesc.rows[0].fillRatio).toBe(1);
    expect(cargoDesc.rows[1].fillRatio).toBeLessThanOrEqual(cargoDesc.rows[0].fillRatio);

    const alertDesc = viewOf(fleet, {}, { key: 'alert', direction: 'desc' });
    const firstClear = alertDesc.rows.findIndex((row) => !row.hasAlert);
    expect(firstClear).toBeGreaterThan(0);
    expect(alertDesc.rows.slice(0, firstClear).every((row) => row.hasAlert)).toBe(true);
    expect(alertDesc.rows.slice(firstClear).every((row) => !row.hasAlert)).toBe(true);
    expect(firstClear).toBe(14);
    expect(alertDesc.rows[0].alert).toBe('No compatible wagon');
    expect(alertDesc.rows[firstClear - 1].alert).toBe('Draft too deep');

    const transportAsc = viewOf(fleet, {}, { key: 'transport', direction: 'asc' });
    const order = transportAsc.rows.map((row) => TRANSPORT_KINDS.indexOf(row.transport));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(transportAsc.rows[0].transport).toBe('truck');
    expect(transportAsc.rows.at(-1)?.transport).toBe('boat');

    const unitsDesc = viewOf(fleet, {}, { key: 'units', direction: 'desc' });
    expect(unitsDesc.rows[0].vehicleId).toBe(501);
    expect(unitsDesc.rows[0].unitCount).toBe(4);
    expect(unitsDesc.rows[1].unitCount).toBe(2);

    const conditionAsc = viewOf(fleet, {}, { key: 'condition', direction: 'asc' });
    expect(conditionAsc.rows[0].condition).toBeLessThanOrEqual(conditionAsc.rows[1].condition);

    const ageDesc = viewOf(fleet, {}, { key: 'age', direction: 'desc' });
    expect(ageDesc.rows[0].vehicleId).toBe(220);
    expect(ageDesc.rows[0].ageYears).toBe(120);
    expect(ageDesc.rows.some((row) => row.vehicleId === 504 && row.ageYears === 1)).toBe(true);
    const ageAsc = viewOf(fleet, {}, { key: 'age', direction: 'asc' });
    expect(ageAsc.rows[0].ageYears).toBeLessThanOrEqual(ageAsc.rows[1].ageYears);

    const classAsc = viewOf(fleet, {}, { key: 'class', direction: 'asc' });
    const classes = classAsc.rows.map((row) => row.vehicleClass.toLowerCase());
    expect(classes).toEqual([...classes].sort());

    const routeAsc = viewOf(fleet, {}, { key: 'route', direction: 'asc' });
    expect(routeAsc.rows[0].routeName).toBe('');
    const groupAsc = viewOf(fleet, {}, { key: 'group', direction: 'asc' });
    expect(groupAsc.rows[0].groupName).toBe('');

    const statusAsc = viewOf(fleet, {}, { key: 'status', direction: 'asc' });
    const statusOrder = statusAsc.rows.map((row) => VEHICLE_STATUSES.indexOf(row.status));
    expect(statusOrder).toEqual([...statusOrder].sort((a, b) => a - b));

    // Equal primary keys break ties by name, then by vehicle id.
    const tied = viewOf(fleet, { transport: 'truck', status: 'driving' }, { key: 'profit', direction: 'asc' });
    for (let i = 1; i < tied.rows.length; i++) {
      const previous = tied.rows[i - 1];
      const current = tied.rows[i];
      if (previous.profit === current.profit && previous.name === current.name) {
        expect(previous.vehicleId).toBeLessThan(current.vehicleId);
      }
    }
    expect(sortFleetRows(base.rows, { key: 'name', direction: 'asc' }).map((row) => row.vehicleId)).toEqual(
      base.rows.map((row) => row.vehicleId),
    );
    expect(normalizeFleetSort(null)).toEqual({ key: 'name', direction: 'asc' });
    expect(normalizeFleetSort({ key: 'bogus', direction: 'desc' })).toEqual({ key: 'name', direction: 'asc' });
    expect(normalizeFleetSort({ key: 'profit', direction: 'sideways' })).toEqual({ key: 'profit', direction: 'asc' });
    expect(viewOf(fleet, {}, { key: 'bogus', direction: 'desc' }).sort).toEqual({ key: 'name', direction: 'asc' });
  });

  test('built-in views and saved-view filters cover modes, idle, alerts, service, losses and parsing', () => {
    const fleet = makeFleet();
    const views = createBuiltInFleetViews();
    expect(views.map((view) => view.name)).toEqual([
      'All',
      'Trucks',
      'Trains',
      'Boats',
      'Planes',
      'Idle',
      'Alerts',
      'Needs service',
      'Losing money',
    ]);
    expect(views.every((view) => view.builtIn)).toBe(true);
    const byId = new Map(views.map((view) => [view.id, view]));
    const countFor = (id: string): number => {
      const view = byId.get(id)!;
      return viewOf(fleet, view.filters, view.sort).filteredCount;
    };
    expect(countFor('all')).toBe(124);
    expect(countFor('trucks')).toBe(120);
    expect(countFor('trains')).toBe(2);
    expect(countFor('boats')).toBe(1);
    expect(countFor('planes')).toBe(1);
    expect(countFor('idle')).toBe(viewOf(fleet, { status: 'idle' }).filteredCount);
    expect(countFor('alerts')).toBe(14);
    expect(countFor('needs-service')).toBe(25);
    expect(countFor('losing-money')).toBe(32);
    const alertsView = viewOf(fleet, byId.get('alerts')!.filters, byId.get('alerts')!.sort);
    expect(alertsView.rows.slice(0, 14).every((row) => row.hasAlert)).toBe(true);
    expect(alertsView.sort).toEqual({ key: 'alert', direction: 'desc' });

    const saved: FleetListSavedView[] = [
      {
        id: 'saved:old%20trucks',
        name: 'Old trucks',
        builtIn: false,
        filters: normalizeFleetFilters({ transport: 'truck', ageMinYears: 0.5, profit: 'loss' }),
        sort: { key: 'age', direction: 'desc' },
      },
    ];
    const serialized = serializeSavedFleetViews(saved);
    const parsed = parseSavedFleetViews(serialized);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].name).toBe('Old trucks');
    expect(parsed[0].id).toBe('saved:old trucks');
    expect(parsed[0].builtIn).toBe(false);
    expect(parsed[0].filters.transport).toBe('truck');
    expect(parsed[0].filters.ageMinYears).toBe(0.5);
    expect(parsed[0].filters.profit).toBe('loss');
    expect(parsed[0].sort).toEqual({ key: 'age', direction: 'desc' });
    const parsedView = viewOf(fleet, parsed[0].filters, parsed[0].sort);
    expect(parsedView.rows.every((row) => row.transport === 'truck' && row.profit < 0 && row.ageYears >= 0.5)).toBe(true);

    // Bad saved-view data is ignored, duplicate names and built-in names are dropped.
    expect(parseSavedFleetViews(null)).toEqual([]);
    expect(parseSavedFleetViews('{broken')).toEqual([]);
    expect(parseSavedFleetViews(JSON.stringify({ version: 99, views: saved }))).toEqual([]);
    const mixed = JSON.stringify({
      version: 1,
      views: [
        { name: '  ', filters: {} },
        { name: 'Trucks', filters: { transport: 'boat' } },
        { name: 'My view', filters: { transport: 'train' }, sort: { key: 'profit', direction: 'desc' } },
        { name: 'my view', filters: { transport: 'boat' } },
        { name: 42, filters: {} },
        null,
      ],
    });
    const cleaned = parseSavedFleetViews(mixed);
    expect(cleaned.map((view) => view.name)).toEqual(['My view']);
    expect(cleaned[0].filters.transport).toBe('train');
    expect(cleaned[0].sort).toEqual({ key: 'profit', direction: 'desc' });
    expect(serializeSavedFleetViews(createBuiltInFleetViews())).toBe(
      JSON.stringify({ version: 1, views: [] }),
    );
  });
});

// --- Panel tests ---

describe('FLT-007 fleet list panel', () => {
  test('renders a virtualized list of 100+ vehicles with columns, views, filters and summary', async () => {
    const fleet = makeFleet();
    const { panel, root } = makePanel();
    expect(panel.id).toBe('fleetList');
    panel.update({ fleet, registry: REGISTRY });
    await settle();

    const view = panel.getView()!;
    expect(view.totalCount).toBe(124);
    expect(view.filteredCount).toBe(124);
    expect(panel.getFilters()).toEqual(createDefaultFleetFilters());
    expect(panel.getSort()).toEqual({ key: 'name', direction: 'asc' });
    expect(panel.getActiveViewId()).toBe('all');

    expect(oneByClass(root, 'fleet-list-summary').textContent).toBe('Showing 124 of 124 vehicles');
    const headerButtons = byClass(root, 'fleet-list-sort');
    expect(headerButtons.map((button) => button.dataset.sortKey)).toEqual([...FLEET_LIST_COLUMNS]);
    expect(headerButtons.find((button) => button.dataset.sortKey === 'name')!.textContent).toBe('Name ↑');
    expect(headerButtons.find((button) => button.dataset.sortKey === 'name')!.classList.contains('active')).toBe(true);
    expect(headerButtons.find((button) => button.dataset.sortKey === 'profit')!.textContent).toBe('Profit');

    const viewButtons = byClass(root, 'fleet-list-view');
    expect(viewButtons.map((button) => button.dataset.viewId)).toEqual([
      'all',
      'trucks',
      'trains',
      'boats',
      'planes',
      'idle',
      'alerts',
      'needs-service',
      'losing-money',
    ]);
    expect(viewButtons[0].classList.contains('active')).toBe(true);
    expect(byClass(root, 'fleet-list-filter').map((select) => select.dataset.filter)).toEqual([
      'transport',
      'status',
      'alert',
      'profit',
      'condition',
    ]);

    // Virtualization: 90px viewport / 30px rows + 1 overscan renders far fewer than 124 rows.
    const rendered = rowEls(root);
    expect(rendered.length).toBeGreaterThan(0);
    expect(rendered.length).toBeLessThanOrEqual(5);
    expect(byClass(root, 'fleet-unit-row')).toHaveLength(0);
    expect(panel.getStat().renderedRows).toBe(rendered.length);
    expect(oneByClass(root, 'fleet-list-spacer').style.height).toBe(`${124 * 30}px`);
    expect(oneByClass(root, 'fleet-list-rows').style.top).toBe('0px');
    expect(rendered.map((el) => Number(el.dataset.vehicleId))).toEqual(
      view.rows.slice(0, rendered.length).map((row) => row.vehicleId),
    );

    const firstRow = rendered[0];
    const first = view.rows[0];
    expect(cellOf(firstRow, 'name').children.at(-1)!.textContent).toBe(first.name);
    expect(cellOf(firstRow, 'transport').textContent).toContain(first.transportLabel);
    expect(cellOf(firstRow, 'class').textContent).toContain(first.typeName);
    expect(cellOf(firstRow, 'units').textContent).toBe(first.unitSummary);
    expect(cellOf(firstRow, 'route').textContent).toBe(first.routeName || '—');
    expect(cellOf(firstRow, 'group').textContent).toBe(first.groupName || '—');
    expect(cellOf(firstRow, 'cargo').children[1].textContent).toBe(first.cargoText);
    expect(cellOf(firstRow, 'cargo').children[0].children[0].style.width).toBe(`${first.fillPercent}%`);
    expect(cellOf(firstRow, 'status').textContent).toBe(first.statusLabel);
    expect(cellOf(firstRow, 'profit').textContent).toBe(first.profitText);
    expect(cellOf(firstRow, 'alert').children[0].textContent).toBe(first.hasAlert ? `⚠ ${first.alertText}` : '—');
    expect(cellOf(firstRow, 'age').textContent).toBe(first.ageText);
    expect(cellOf(firstRow, 'condition').textContent).toBe(first.conditionText);
  });

  test('sorting, filtering and built-in views update the list immediately', async () => {
    const fleet = makeFleet();
    const { panel, root } = makePanel();
    panel.update({ fleet, registry: REGISTRY });
    await settle();

    // Sort by profit: first click ascending, second click descending.
    const profitHeader = actionButton(root, 'sort', { sortKey: 'profit' });
    profitHeader.click();
    expect(panel.getSort()).toEqual({ key: 'profit', direction: 'asc' });
    expect(panel.getActiveViewId()).toBeNull();
    let rows = rowEls(root);
    expect(Number(rows[0].dataset.vehicleId)).toBe(panel.getView()!.rows[0].vehicleId);
    expect(panel.getView()!.rows[0].profit).toBeLessThanOrEqual(panel.getView()!.rows[1].profit);
    profitHeader.click();
    expect(panel.getSort()).toEqual({ key: 'profit', direction: 'desc' });
    expect(profitHeader.textContent).toBe('Profit ↓');
    expect(profitHeader.classList.contains('active')).toBe(true);
    rows = rowEls(root);
    expect(rows[0].dataset.vehicleId).toBe('501');
    expect(cellOf(rows[0], 'profit').textContent).toContain('$4,000');
    expect(cellOf(rows[0], 'units').textContent).toBe('3 wagons');
    expect(rows[0].classList.contains('has-alert')).toBe(false);

    // Transport filter through the DOM select.
    const transport = byClass(root, 'fleet-list-filter').find(
      (child) => child.dataset.filter === 'transport',
    )!;
    transport.value = 'train';
    transport.trigger('change');
    expect(panel.getFilters().transport).toBe('train');
    expect(oneByClass(root, 'fleet-list-summary').textContent).toBe('Showing 2 of 124 vehicles');
    expect(rowEls(root).map((el) => el.dataset.vehicleId).sort()).toEqual(['501', '502']);
    expect(panel.getActiveViewId()).toBeNull();

    // Idle view through its toolbar button.
    actionButton(root, 'view', { viewId: 'idle' }).click();
    expect(panel.getActiveViewId()).toBe('idle');
    expect(panel.getFilters().status).toBe('idle');
    expect(panel.getFilters().transport).toBe('all');
    expect(panel.getView()!.rows.every((row) => row.status === 'idle')).toBe(true);
    expect(oneByClass(root, 'fleet-list-summary').textContent).toBe(
      `Showing ${panel.getView()!.filteredCount} of 124 vehicles`,
    );
    expect(actionButton(root, 'view', { viewId: 'idle' }).classList.contains('active')).toBe(true);

    // Alerts view shows alerted rows first with alert text and alert class.
    actionButton(root, 'view', { viewId: 'alerts' }).click();
    expect(panel.getSort()).toEqual({ key: 'alert', direction: 'desc' });
    expect(oneByClass(root, 'fleet-list-summary').textContent).toBe('Showing 14 of 124 vehicles');
    rows = rowEls(root);
    expect(rows.length).toBeLessThanOrEqual(5);
    expect(rows.every((el) => el.classList.contains('has-alert'))).toBe(true);
    expect(cellOf(rows[0], 'alert').children[0].textContent).toBe('⚠ No compatible wagon');
    expect(panel.getView()!.rows.map((row) => row.vehicleId).sort((a, b) => a - b)).toEqual([
      110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210, 220, 502, 504,
    ]);

    // Reset filters clears the active view and shows every vehicle again.
    actionButton(root, 'reset-filters').click();
    expect(panel.getFilters()).toEqual(createDefaultFleetFilters());
    expect(panel.getActiveViewId()).toBeNull();
    expect(oneByClass(root, 'fleet-list-summary').textContent).toBe('Showing 124 of 124 vehicles');

    // All built-in views apply cleanly.
    for (const builtIn of createBuiltInFleetViews()) {
      const result = panel.applyView(builtIn.id);
      expect(result.ok).toBe(true);
      expect(panel.getActiveViewId()).toBe(builtIn.id);
      expect(panel.getFilters()).toEqual(builtIn.filters);
    }
    expect(panel.applyView('missing')).toEqual({ ok: false, error: 'Unknown fleet view: missing.' });
  });

  test('selection, train expansion and scrolling work with hit callbacks', async () => {
    const fleet = makeFleet();
    const { panel, root, selected } = makePanel();
    panel.update({ fleet, registry: REGISTRY });
    await settle();

    const firstRow = rowEls(root)[0];
    const firstId = Number(firstRow.dataset.vehicleId);
    cellOf(firstRow, 'name').children.at(-1)!.click();
    expect(panel.getSelectedId()).toBe(firstId);
    expect(firstRow.classList.contains('selected')).toBe(true);
    expect(selected).toHaveLength(1);
    expect(selected[0].vehicleId).toBe(firstId);
    expect(selected[0].row.vehicleId).toBe(firstId);

    const secondRow = rowEls(root)[1];
    const secondId = Number(secondRow.dataset.vehicleId);
    secondRow.click();
    expect(panel.getSelectedId()).toBe(secondId);
    expect(secondRow.classList.contains('selected')).toBe(true);
    expect(firstRow.classList.contains('selected')).toBe(false);
    expect(selected.at(-1)?.vehicleId).toBe(secondId);
    expect(panel.selectVehicle(999999)).toBe(false);
    expect(panel.selectVehicle(firstId)).toBe(true);
    expect(selected.at(-1)?.vehicleId).toBe(firstId);
    expect(panel.selectVehicle(null)).toBe(true);
    expect(panel.getSelectedId()).toBeNull();
    expect(selected).toHaveLength(3);

    // Trains view: expand the 4-unit train to show its unit rows, then collapse.
    actionButton(root, 'view', { viewId: 'trains' }).click();
    expect(rowEls(root)).toHaveLength(2);
    const expand = actionButton(root, 'expand', { vehicleId: '501' });
    expect(expand.textContent).toBe('▸');
    expand.click();
    expect(panel.getExpandedIds()).toEqual([501]);
    panel.scrollToRow(1);
    const unitRows = byClass(root, 'fleet-unit-row');
    expect(unitRows).toHaveLength(4);
    expect(unitRows.map((el) => el.dataset.unitOf)).toEqual(['501', '501', '501', '501']);
    expect(unitRows[0].children[0].textContent).toBe('↳ Unit 1: Yard Shunter (loco)');
    expect(unitRows[1].children[0].textContent).toContain('(wagon)');
    expect(unitRows[1].children[1].textContent).toContain('12 Grain');
    expect(unitRows[1].children[1].textContent).toContain(String(OPEN_WAGON_CAPACITY));
    expect(vehicleRowEl(root, 501).classList.contains('expanded')).toBe(true);
    actionButton(root, 'expand', { vehicleId: '501' }).click();
    expect(panel.getExpandedIds()).toEqual([]);
    expect(byClass(root, 'fleet-unit-row')).toHaveLength(0);
    expect(panel.setExpanded(501, true)).toBe(true);
    expect(panel.setExpanded(501, false)).toBe(true);
    expect(panel.setExpanded(999999, true)).toBe(false);

    // Back to all vehicles and scroll deep into the list.
    actionButton(root, 'reset-filters').click();
    expect(rowEls(root).map((el) => Number(el.dataset.vehicleId))).not.toContain(110);
    const rebuildsBefore = panel.getStat().windowRebuilds;
    panel.scrollToRow(110);
    const scrolledIds = Number(rowEls(root)[0].dataset.vehicleId);
    expect(scrolledIds).toBe(panel.getView()!.rows[109].vehicleId);
    expect(rowEls(root).length).toBeLessThanOrEqual(6);
    expect(panel.getStat().windowRebuilds).toBe(rebuildsBefore + 1);
    expect(allElements(root).find((el) => el.classList.contains('fleet-list-rows'))!.style.top).toBe(
      `${109 * 30}px`,
    );

    // A scroll event without a window change does not rebuild rows.
    const viewport = oneByClass(root, 'fleet-list-viewport');
    viewport.scrollTop = 110 * 30;
    viewport.trigger('scroll');
    expect(panel.getStat().windowRebuilds).toBe(rebuildsBefore + 1);
    viewport.scrollTop = 0;
    viewport.trigger('scroll');
    expect(panel.getStat().windowRebuilds).toBe(rebuildsBefore + 2);
    expect(rowEls(root).map((el) => Number(el.dataset.vehicleId))).toEqual(
      panel.getView()!.rows.slice(0, rowEls(root).length).map((row) => row.vehicleId),
    );
  });

  test('unchanged updates do no DOM work; changed frames patch only dirty visible rows in one batch', async () => {
    const fleet = makeFleet();
    const { panel, root } = makePanel();
    panel.update({ fleet, registry: REGISTRY });
    await settle();
    const initialStats = panel.getStat();
    const rowsBefore = rowEls(root);
    const firstRow = rowsBefore[0];
    const firstId = Number(firstRow.dataset.vehicleId);
    const rowsContainer = oneByClass(root, 'fleet-list-rows');
    const replaceCount = rowsContainer.replaceCount;

    // 30 identical frames: no flushes, no DOM rebuilds, no row patches.
    for (let i = 0; i < 30; i++) panel.update({ fleet, registry: REGISTRY });
    await settle();
    expect(panel.getStat().skippedUpdates).toBe(30);
    expect(panel.getStat().flushes).toBe(initialStats.flushes);
    expect(panel.getStat().windowRebuilds).toBe(initialStats.windowRebuilds);
    expect(panel.getStat().rowPatches).toBe(0);
    expect(rowsContainer.replaceCount).toBe(replaceCount);
    expect(rowEls(root)[0]).toBe(firstRow);

    // Change the first visible vehicle's status, profit and alert in place.
    const firstVehicle = fleet.vehicles.find((vehicle) => vehicle.id === firstId)!;
    firstVehicle.status = 'paused';
    firstVehicle.alert = 'Driver on break';
    firstVehicle.incomeTotal = 99999;
    firstVehicle.runningCostTotal = 1;
    panel.update({ fleet, registry: REGISTRY });
    await settle();
    const afterPatch = panel.getStat();
    expect(afterPatch.flushes).toBe(initialStats.flushes + 1);
    expect(afterPatch.windowRebuilds).toBe(initialStats.windowRebuilds);
    expect(afterPatch.rowPatches).toBe(1);
    expect(rowsContainer.replaceCount).toBe(replaceCount);
    expect(rowEls(root)[0]).toBe(firstRow);
    expect(cellOf(firstRow, 'status').textContent).toBe('Paused');
    expect(cellOf(firstRow, 'alert').children[0].textContent).toBe('⚠ Driver on break');
    expect(firstRow.classList.contains('has-alert')).toBe(true);
    expect(cellOf(firstRow, 'profit').textContent).toBe(
      `${panel.getView()!.rows.find((row) => row.vehicleId === firstId)!.profitText}`,
    );

    // Three synchronous changes before the microtask flush become one batched flush of 3 rows.
    const visibleIds = rowEls(root).map((el) => Number(el.dataset.vehicleId));
    for (const id of visibleIds.slice(0, 3)) {
      const vehicle = fleet.vehicles.find((entry) => entry.id === id)!;
      vehicle.runningCostTotal += 50;
      panel.update({ fleet, registry: REGISTRY });
    }
    await settle();
    const afterBatch = panel.getStat();
    expect(afterBatch.flushes).toBe(afterPatch.flushes + 1);
    expect(afterBatch.windowRebuilds).toBe(afterPatch.windowRebuilds);
    expect(afterBatch.rowPatches).toBe(afterPatch.rowPatches + 3);
    expect(rowsContainer.replaceCount).toBe(replaceCount);
    expect(rowEls(root).map((el) => el.dataset.vehicleId)).toEqual(visibleIds.map(String));

    // 40 single-row changes across frames patch rows without rebuilding the window each time.
    let expectedPatches = afterBatch.rowPatches;
    for (let i = 0; i < 40; i++) {
      const id = visibleIds[i % visibleIds.length];
      const vehicle = fleet.vehicles.find((entry) => entry.id === id)!;
      vehicle.status = i % 2 === 0 ? 'driving' : 'idle';
      vehicle.runningCostTotal += 1;
      panel.update({ fleet, registry: REGISTRY });
      await settle();
      expectedPatches += 1;
    }
    const afterStream = panel.getStat();
    expect(afterStream.rowPatches).toBe(expectedPatches);
    expect(afterStream.windowRebuilds).toBe(afterBatch.windowRebuilds);
    expect(afterStream.flushes).toBe(afterBatch.flushes + 40);
    expect(rowsContainer.replaceCount).toBe(replaceCount);
    expect(rowEls(root).map((el) => Number(el.dataset.vehicleId))).toEqual(visibleIds);

    // A dirty expanded train rebuilds only the visible window, never the whole list.
    actionButton(root, 'view', { viewId: 'trains' }).click();
    actionButton(root, 'expand', { vehicleId: '501' }).click();
    const rebuildsWithUnits = panel.getStat().windowRebuilds;
    const train = fleet.vehicles.find((entry) => entry.id === 501)!;
    train.units[1].cargo = { typeId: 'coal', amount: 4 };
    panel.update({ fleet, registry: REGISTRY });
    await settle();
    expect(panel.getStat().windowRebuilds).toBe(rebuildsWithUnits + 1);
    expect(byClass(root, 'fleet-unit-row')[1].children[1].textContent).toContain('4 Coal');
  });

  test('saved views persist filters and sort, reload, delete and survive bad storage', async () => {
    const fleet = makeFleet();
    const mock = mockStorage();
    const { panel, root } = makePanel(mock);
    panel.update({ fleet, registry: REGISTRY });
    await settle();

    expect(panel.saveCurrentView('')).toEqual({ ok: false, error: 'View name must be a non-empty string.' });
    expect(panel.saveCurrentView('   ')).toEqual({ ok: false, error: 'View name must be a non-empty string.' });
    expect(panel.saveCurrentView('Trucks').ok).toBe(false);
    expect(panel.saveCurrentView('  trucks ')).toEqual({
      ok: false,
      error: 'A view named "trucks" already exists.',
    });
    expect(panel.getSavedViews()).toEqual([]);
    expect(mock.writes).toHaveLength(0);

    panel.setFilters({ transport: 'truck', profit: 'loss' });
    panel.setSort({ key: 'profit', direction: 'asc' });
    const saved = panel.saveCurrentView('  Losing trucks  ');
    expect(saved.ok).toBe(true);
    expect(saved.persisted).toBe(true);
    expect(saved.view?.id).toBe('saved:losing trucks');
    expect(saved.view?.name).toBe('Losing trucks');
    expect(saved.view?.builtIn).toBe(false);
    expect(saved.view?.filters.transport).toBe('truck');
    expect(saved.view?.filters.profit).toBe('loss');
    expect(saved.view?.sort).toEqual({ key: 'profit', direction: 'asc' });
    expect(mock.writes).toHaveLength(1);
    expect(mock.writes[0].key).toBe(FLEET_VIEWS_STORAGE_KEY);
    expect(parseSavedFleetViews(mock.store.get(FLEET_VIEWS_STORAGE_KEY)!)).toHaveLength(1);
    expect(panel.saveCurrentView('Losing trucks')).toEqual({
      ok: false,
      error: 'A view named "Losing trucks" already exists.',
    });

    const savedButton = actionButton(root, 'view', { viewId: 'saved:losing trucks' });
    expect(savedButton.textContent).toBe('Losing trucks');
    expect(savedButton.classList.contains('saved')).toBe(true);
    expect(oneByClass(root, 'fleet-list-views').children).toHaveLength(
      createBuiltInFleetViews().length + 2,
    );
    expect(actionButton(root, 'delete-view', { viewId: 'saved:losing trucks' }).textContent).toBe('×');

    // A fresh panel with the same storage sees the saved view and can apply it.
    panel.resetFilters();
    panel.setSort({ key: 'name', direction: 'asc' });
    actionButton(root, 'view', { viewId: 'saved:losing trucks' }).click();
    expect(panel.getActiveViewId()).toBe('saved:losing trucks');
    expect(panel.getFilters().profit).toBe('loss');
    expect(panel.getSort()).toEqual({ key: 'profit', direction: 'asc' });
    const filteredRows = panel.getView()!.rows;
    expect(filteredRows.length).toBeGreaterThan(0);
    expect(filteredRows.every((row) => row.transport === 'truck' && row.profit < 0)).toBe(true);

    const reopened = makePanel(mock);
    reopened.panel.update({ fleet, registry: REGISTRY });
    await settle();
    expect(reopened.panel.getSavedViews().map((view) => view.name)).toEqual(['Losing trucks']);
    reopened.panel.applyView('saved:losing trucks');
    expect(reopened.panel.getFilters().profit).toBe('loss');
    expect(reopened.panel.getSort()).toEqual({ key: 'profit', direction: 'asc' });
    expect(reopened.panel.getView()!.filteredCount).toBe(panel.getView()!.filteredCount);

    // Built-in views cannot be deleted; saved views can.
    expect(reopened.panel.deleteSavedView('trucks')).toEqual({
      ok: false,
      error: 'Built-in views cannot be deleted.',
    });
    expect(reopened.panel.deleteSavedView('missing')).toEqual({
      ok: false,
      error: 'Unknown fleet view: missing.',
    });
    const deleted = reopened.panel.deleteSavedView('saved:losing trucks');
    expect(deleted.ok).toBe(true);
    expect(reopened.panel.getSavedViews()).toEqual([]);
    expect(parseSavedFleetViews(mock.store.get(FLEET_VIEWS_STORAGE_KEY)!)).toEqual([]);
    expect(reopened.panel.getActiveViewId()).toBeNull();
    expect(
      allElements(reopened.root).some(
        (el) => el.dataset.action === 'view' && el.dataset.viewId === 'saved:losing trucks',
      ),
    ).toBe(false);

    // Corrupt stored data is ignored.
    mock.store.set(FLEET_VIEWS_STORAGE_KEY, '{broken');
    const corrupt = makePanel(mock);
    corrupt.panel.update({ fleet, registry: REGISTRY });
    await settle();
    expect(corrupt.panel.getSavedViews()).toEqual([]);
    expect(corrupt.panel.getViews()).toHaveLength(createBuiltInFleetViews().length);

    // A storage that throws on write keeps the view in memory only.
    const failing = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    };
    const memoryOnly = createFleetListPanel({}, { storage: failing });
    memoryOnly.mount(fakeRoot());
    memoryOnly.update({ fleet, registry: REGISTRY });
    await settle();
    const saveResult = memoryOnly.saveCurrentView('Memory view');
    expect(saveResult.ok).toBe(true);
    expect(saveResult.persisted).toBe(false);
    expect(memoryOnly.getSavedViews().map((view) => view.name)).toEqual(['Memory view']);

    // No storage at all still works in memory.
    const noStorage = createFleetListPanel({}, { storage: null });
    noStorage.mount(fakeRoot());
    noStorage.update({ fleet, registry: REGISTRY });
    await settle();
    expect(noStorage.saveCurrentView('Local only').persisted).toBe(false);
    expect(noStorage.getSavedViews()).toHaveLength(1);
  });

  test('mount, unmount, selection views and save button callback behave safely', async () => {
    const fleet = makeFleet();
    let saveRequests = 0;
    const panel = new FleetListPanel(
      { onSaveViewRequest: () => saveRequests++ },
      { storage: null, viewportHeight: 90, rowHeight: 30, overscan: 1 },
    );
    expect(panel.getView()).toBeNull();
    expect(() => panel.mount(null as unknown as HTMLElement)).toThrow(TypeError);
    expect(() =>
      panel.update({ fleet: { vehicles: [] } as unknown as FleetState }),
    ).toThrow(TypeError);

    // Update before mount computes the view but does not touch DOM or throw.
    panel.update({ fleet, registry: REGISTRY });
    await settle();
    expect(panel.getView()!.totalCount).toBe(124);
    expect(panel.getStat().flushes).toBe(0);

    const root = fakeRoot();
    panel.mount(root);
    expect(byClass(root, 'fleet-list')).toHaveLength(1);
    expect(panel.getStat().flushes).toBe(1);
    expect(rowEls(root).length).toBeLessThanOrEqual(5);

    // Mounting on the same root again flushes without adding a second skeleton or listener.
    panel.mount(root);
    expect(byClass(root, 'fleet-list')).toHaveLength(1);
    actionButton(root, 'save-view').click();
    expect(saveRequests).toBe(1);

    // Clicking a view button navigates the view; expanding a non-train does nothing.
    actionButton(root, 'view', { viewId: 'boats' }).click();
    expect(panel.getView()!.rows.map((row) => row.vehicleId)).toEqual([504]);
    expect(panel.getView()!.rows[0].statusLabel).toBe('Waiting for route');
    expect(allElements(root).some((el) => el.dataset.action === 'expand')).toBe(false);

    const flushesBefore = panel.getStat().flushes;
    panel.unmount();
    expect(root.children).toHaveLength(0);
    panel.update({ fleet, registry: REGISTRY });
    await settle();
    expect(panel.getStat().flushes).toBe(flushesBefore);

    // Remounting after unmount renders fresh content from the latest fleet.
    panel.mount(root);
    expect(byClass(root, 'fleet-list')).toHaveLength(1);
    expect(rowEls(root).length).toBeGreaterThan(0);
    expect(panel.getActiveViewId()).toBe('boats');
    expect(panel.getStat().flushes).toBe(flushesBefore + 1);
  });
});

describe('FLT-007 source purity', () => {
  test('fleet list module is plain TypeScript and DOM APIs only', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../src/ui/panels/fleetList.ts', import.meta.url)),
      'utf8',
    );
    expect(source).not.toMatch(/from\s+['"]three/);
    expect(source).not.toMatch(/import\s*\(\s*['"]three/);
    expect(source).not.toMatch(/\/render\//);
    expect(source).not.toMatch(/innerHTML/);
    expect(source).not.toMatch(/requestAnimationFrame/);
    for (const column of FLEET_LIST_COLUMNS) expect(source).toContain(column);
    expect(FLEET_SERVICE_CONDITION).toBe(0.5);
    expect(CARGO_CLASSES.length).toBeGreaterThan(0);
  });
});
