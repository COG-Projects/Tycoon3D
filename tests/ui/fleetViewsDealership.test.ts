import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { getOrientation } from '../../src/data/orientation';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import type { VehicleType } from '../../src/data/vehicles/types';
import { createFleetState, createDefaultSavedFleetView, getFleetViews, saveFleetView, type SavedFleetView } from '../../src/sim/fleet/state';
import type {
  FleetState,
  TransportKind,
  VehicleState,
  VehicleStatus,
  VehicleUnit,
} from '../../src/sim/fleet/types';
import type { GameState } from '../../src/sim/types';
import { buyVehicle } from '../../src/sim/fleet/actions';
import { Simulation } from '../../src/sim/simulation';
import { createUnlockState, createVehicleRegistry } from '../../src/sim/unlocks/registry';
import {
  BuyVehicleController,
  filterBuyableVehicleTypes,
  gameYear,
} from '../../src/ui/panels/buyVehicle';
import {
  DEALERSHIP_VEHICLE_REGISTRY,
  DealershipPanel,
  createDealershipPanel,
} from '../../src/ui/panels/dealership';
import {
  compareDealershipVehicles,
  filterDealershipVehicles,
  type DealershipFilterCriteria,
} from '../../src/ui/panels/dealershipFilters';
import {
  buildFleetManagerView,
  createFleetPanel,
  type FleetPanelInput,
} from '../../src/ui/panels/fleetPanel';
import { FleetWiringController } from '../../src/ui/panels/fleetWiring';

// UI-062: saved fleet views mounted in the fleet panel, and dealership filters plus
// side-by-side comparison mounted in the dealership panel with unlock progress for the
// current game year. Behavior tests only: no src file is read as text.

// --- Minimal fake DOM with class selectors and bubbling events ---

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
  currentTarget: FakeElement;
}

type FakeListener = (event: FakeEvent) => void;

class FakeElement {
  parent: FakeElement | null = null;
  className = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  textContent = '';
  title = '';
  type = '';
  value = '';
  disabled = false;
  hidden = false;
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: FakeListener }> = [];
  attributes: Record<string, string> = {};
  readonly classList = new FakeClassList(this);

  constructor(readonly tagName: string) {}

  addEventListener(type: string, fn: FakeListener): void {
    this.listeners.push({ type, fn });
  }

  removeEventListener(type: string, fn: FakeListener): void {
    this.listeners = this.listeners.filter((listener) => listener.type !== type || listener.fn !== fn);
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      if (node.parent) node.remove();
      node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    if (nodes.length > 0) this.append(...nodes);
  }

  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  matches(selector: string): boolean {
    for (const part of selector.split(',').map((entry) => entry.trim())) {
      if (part === 'button[data-action]') {
        if (this.tagName === 'BUTTON' && this.dataset.action !== undefined) return true;
        continue;
      }
      if (part === 'button[disabled]') {
        if (this.tagName === 'BUTTON' && this.disabled) return true;
        continue;
      }
      if (part.startsWith('.')) {
        if (this.classList.contains(part.slice(1))) return true;
        continue;
      }
      if (this.tagName === part.toUpperCase()) return true;
    }
    return false;
  }

  closest(selector: string): FakeElement | null {
    let node: FakeElement | null = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parent;
    }
    return null;
  }

  private descendants(): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.descendants().find((node) => node.matches(selector)) ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.descendants().filter((node) => node.matches(selector));
  }

  private fire(type: string): void {
    const event: FakeEvent = { type, target: this, currentTarget: this };
    let node: FakeElement | null = this;
    while (node) {
      event.currentTarget = node;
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

  input(value: string): void {
    this.value = value;
    this.fire('input');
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

function makeRoot(): FakeElement {
  return new FakeElement('DIV');
}

function all(root: FakeElement): FakeElement[] {
  const out: FakeElement[] = [];
  const visit = (node: FakeElement): void => {
    out.push(node);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return out;
}

function byClass(root: FakeElement, className: string): FakeElement[] {
  return all(root).filter((node) => node.classList.contains(className));
}

function one(root: FakeElement, className: string): FakeElement {
  const found = byClass(root, className);
  if (found.length !== 1) throw new Error(`Expected one .${className}, found ${found.length}`);
  return found[0]!;
}

function byAction(root: FakeElement, action: string): FakeElement[] {
  return all(root).filter((node) => node.tagName === 'BUTTON' && node.dataset.action === action);
}

function actionWith(root: FakeElement, action: string, value: string): FakeElement {
  const found = byAction(root, action).find((node) => node.dataset.value === value);
  if (!found) throw new Error(`No ${action} button with value ${value}`);
  return found;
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
    currentOrder: options.routeId ? 0 : -1,
    path: [],
    pathIndex: 0,
    progress: 0,
    status: options.status ?? 'idle',
    dwellTicks: 0,
    dwellReason: null,
    alert: options.alert ?? null,
    tripDistance: 0,
    tripTicks: 0,
    ticksActive: 200,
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
  fleet.vehicles.push(
    makeVehicle(
      1,
      'Alpha Truck',
      'truck',
      'small_truck',
      [makeUnit(101, 'small_truck', 0.95, 100, { typeId: 'grain', amount: 5 })],
      { routeId: 7, status: 'driving', incomeTotal: 500, runningCostTotal: 100 },
    ),
    makeVehicle(2, 'Bravo Truck', 'truck', 'small_truck', [makeUnit(201, 'small_truck')], {
      status: 'idle',
      alert: 'Broken path',
      incomeTotal: 100,
      runningCostTotal: 50,
    }),
    makeVehicle(
      501,
      'Cargo Train',
      'train',
      'yard_shunter',
      [
        makeUnit(5010, 'yard_shunter', 0.9, 400),
        makeUnit(5011, 'van_wagon', 0.85, 420, { typeId: 'grain', amount: 12 }),
      ],
      { routeId: 8, status: 'driving', incomeTotal: 5000, runningCostTotal: 1000 },
    ),
    makeVehicle(601, 'Island Boat', 'boat', 'river_barge', [makeUnit(6010, 'river_barge')], {
      status: 'paused',
      incomeTotal: 200,
      runningCostTotal: 300,
    }),
  );
  return fleet;
}

function makeView(name: string, filters: Partial<Omit<SavedFleetView, 'name'>> = {}): SavedFleetView {
  return { ...createDefaultSavedFleetView(name), ...filters };
}

function fleetGameState(): GameState {
  return { fleetViews: [] } as unknown as GameState;
}

// --- Dealership fixtures ---

const baseTruck = STAGE1_VEHICLE_TYPES.find((type) => type.id === 'small_truck')!;

const futureTruck: VehicleType = {
  ...baseTruck,
  id: 'test_future_truck',
  name: 'Future Truck',
  vehicleClass: 'tipper',
  introYear: 2010,
  purchaseCost: 9000,
  capacity: (baseTruck as { capacity: number }).capacity * 2,
  unlock: { starter: false, year: 2010, milestones: [], contract: null },
};

const limitedTruck: VehicleType = {
  ...baseTruck,
  id: 'test_limited_truck',
  name: 'Limited Truck',
  introYear: 2010,
  purchaseCost: 5000,
  unlock: { starter: false, year: 2010, milestones: [{ stat: 'routes', atLeast: 50 }], contract: null },
};

const testRegistry = createVehicleRegistry([baseTruck, futureTruck, limitedTruck]);
const testUnlock = createUnlockState();

function dealershipPanel(): {
  panel: DealershipPanel;
  root: FakeElement;
  buys: string[];
  filterChanges: DealershipFilterCriteria[];
} {
  const buys: string[] = [];
  const filterChanges: DealershipFilterCriteria[] = [];
  const panel = createDealershipPanel({
    onBuy: (request) => {
      buys.push(request.typeId);
      return { ok: true };
    },
    onFilterChange: (criteria) => filterChanges.push(criteria),
  });
  const root = makeRoot();
  panel.mount(root as unknown as HTMLElement);
  panel.update({ unlockState: testUnlock, year: 2000, registry: testRegistry });
  return { panel, root, buys, filterChanges };
}

function cardsInDom(root: FakeElement): string[] {
  return byClass(root, 'dealership-card')
    .filter((card) => !card.hidden)
    .map((card) => card.dataset.typeId ?? '');
}

function dayForYear(year: number): number {
  if (!Number.isFinite(year)) return 0;
  let day = 0;
  while (gameYear({ day, unlocks: createUnlockState() } as unknown as GameState) < year) {
    day += 365;
  }
  return day;
}

// --- Fleet saved views ---

describe('fleet panel saved views', () => {
  test('buildFleetManagerView applies a saved view and combines it with the mode tab', () => {
    const fleet = makeFleet();
    const views = [
      makeView('Alerted trucks', { transport: 'truck', status: 'idle', alert: 'alert' }),
      makeView('Loss makers', { profit: 'loss' }),
      makeView('Grain Run', { routeId: 7 }),
    ];

    const plain = buildFleetManagerView({ fleet });
    expect(plain.rows.map((row) => row.vehicleId)).toEqual([1, 2, 501, 601]);
    expect(plain.savedViews).toEqual([]);
    expect(plain.activeView).toBeNull();

    const filtered = buildFleetManagerView({
      fleet,
      savedViews: views,
      activeView: 'alerted trucks',
    });
    expect(filtered.rows.map((row) => row.vehicleId)).toEqual([2]);
    expect(filtered.totalVehicles).toBe(1);
    expect(filtered.visibleVehicles).toBe(1);
    expect(filtered.activeView?.name).toBe('Alerted trucks');
    expect(filtered.savedViews.map((view) => view.name)).toEqual([
      'Alerted trucks',
      'Loss makers',
      'Grain Run',
    ]);

    const truckMode = buildFleetManagerView({
      fleet,
      mode: 'truck',
      savedViews: views,
      activeView: 'Alerted trucks',
    });
    expect(truckMode.rows.map((row) => row.vehicleId)).toEqual([2]);

    expect(
      buildFleetManagerView({ fleet, savedViews: views, activeView: 'Loss makers' }).rows.map(
        (row) => row.vehicleId,
      ),
    ).toEqual([601]);
    expect(
      buildFleetManagerView({ fleet, savedViews: views, activeView: 'Grain Run' }).rows.map(
        (row) => row.vehicleId,
      ),
    ).toEqual([1]);
    // Unknown view names fall back to the full fleet.
    expect(
      buildFleetManagerView({ fleet, savedViews: views, activeView: 'Missing view' }).rows.length,
    ).toBe(4);
  });

  test('panel applies, clears and saves views into gameState.fleetViews', () => {
    const fleet = makeFleet();
    const gameState = fleetGameState();
    expect(
      saveFleetView(
        gameState,
        makeView('Alerted trucks', { transport: 'truck', status: 'idle', alert: 'alert' }),
      ).ok,
    ).toBe(true);
    expect(saveFleetView(gameState, makeView('Loss makers', { profit: 'loss' })).ok).toBe(true);

    const applied: Array<string | null> = [];
    const panel = createFleetPanel({ onApplyView: (view) => applied.push(view?.name ?? null) });
    const root = makeRoot();
    panel.mount(root as unknown as HTMLElement);
    panel.update({ fleet, gameState } satisfies FleetPanelInput);

    expect(panel.getSavedViews().map((view) => view.name)).toEqual(['Alerted trucks', 'Loss makers']);
    expect(byClass(root, 'fleet-panel-view').map((button) => button.textContent)).toEqual([
      'Alerted trucks (1)',
      'Loss makers (1)',
    ]);
    expect(byClass(root, 'fleet-panel-row').map((row) => row.dataset.vehicleId)).toEqual([
      '1',
      '2',
      '501',
      '601',
    ]);

    const alertedButton = byClass(root, 'fleet-panel-view').find(
      (button) => button.dataset.view === 'Alerted trucks',
    )!;
    alertedButton.click();
    expect(panel.getActiveView()?.name).toBe('Alerted trucks');
    expect(panel.getView()!.rows.map((row) => row.vehicleId)).toEqual([2]);
    expect(byClass(root, 'fleet-panel-row').map((row) => row.dataset.vehicleId)).toEqual(['2']);
    expect(applied).toEqual(['Alerted trucks']);

    byAction(root, 'clear-view')[0]!.click();
    expect(panel.getActiveView()).toBeNull();
    expect(panel.getView()!.rows.length).toBe(4);
    expect(applied).toEqual(['Alerted trucks', null]);

    // Save the current mode tab as a new view through the real input, save button and state.
    panel.setMode('train');
    const nameInput = one(root, 'fleet-panel-view-name');
    nameInput.input('Train watch');
    byAction(root, 'save-view')[0]!.click();
    expect(getFleetViews(gameState).map((view) => view.name)).toEqual([
      'Alerted trucks',
      'Loss makers',
      'Train watch',
    ]);
    expect(panel.getActiveView()?.name).toBe('Train watch');
    expect(getFleetViews(gameState).find((view) => view.name === 'Train watch')?.transport).toBe(
      'train',
    );
    expect(panel.getView()!.rows.map((row) => row.vehicleId)).toEqual([501]);
    expect(byClass(root, 'fleet-panel-row').map((row) => row.dataset.vehicleId)).toEqual(['501']);
    expect(applied[applied.length - 1]).toBe('Train watch');

    // Replacing an existing name updates it in the game state, case-insensitively.
    const replaced = panel.saveView('train watch', { profit: 'profit' });
    expect(replaced.ok).toBe(true);
    expect(replaced.replaced).toBe(true);
    expect(getFleetViews(gameState).filter((view) => view.name.toLowerCase() === 'train watch').length).toBe(1);
    expect(getFleetViews(gameState).find((view) => view.name.toLowerCase() === 'train watch')?.profit).toBe('profit');

    // Saving with apply: false keeps the active view unchanged.
    const noApply = panel.saveView(
      'Train profits',
      { transport: 'train', profit: 'profit' },
      { apply: false },
    );
    expect(noApply.ok).toBe(true);
    expect(panel.getActiveView()?.name).toBe('train watch');

    // Invalid name and invalid filter values fail with a clear message and no state change.
    const before = getFleetViews(gameState).length;
    const blank = panel.saveView('   ');
    expect(blank.ok).toBe(false);
    expect(panel.getMessage()?.kind).toBe('error');
    expect(blank.error).toContain('Saved fleet view name');
    const invalid = panel.saveView('Bad view', { transport: 'spaceship' as TransportKind });
    expect(invalid.ok).toBe(false);
    expect(panel.getMessage()?.errors.join(' ')).toContain('transport');
    expect(getFleetViews(gameState).length).toBe(before);
    expect(panel.applySavedView('Missing view')).toBe(false);
    expect(panel.getMessage()?.errors[0]).toContain('Unknown saved fleet view');
  });

  test('panel works with an explicit savedViews list and keeps saved views in memory', () => {
    const fleet = makeFleet();
    const views = [makeView('Loss makers', { profit: 'loss' }), makeView('Grain Run', { routeId: 7 })];
    const panel = createFleetPanel();
    const root = makeRoot();
    panel.mount(root as unknown as HTMLElement);
    panel.update({ fleet, savedViews: views });

    expect(panel.applySavedView('loss makers')).toBe(true);
    expect(panel.getView()!.rows.map((row) => row.vehicleId)).toEqual([601]);
    expect(panel.applySavedView('nope')).toBe(false);
    expect(panel.getActiveView()?.name).toBe('Loss makers');

    const saved = panel.saveView('Route 7', { routeId: 7 });
    expect(saved.ok).toBe(true);
    expect(panel.getSavedViews().map((view) => view.name)).toEqual(['Loss makers', 'Grain Run', 'Route 7']);
    expect(panel.getActiveView()?.name).toBe('Route 7');
    expect(panel.getView()!.rows.map((row) => row.vehicleId)).toEqual([1]);
    expect(byClass(root, 'fleet-panel-row').map((row) => row.dataset.vehicleId)).toEqual(['1']);

    expect(panel.applySavedView(null)).toBe(true);
    expect(panel.getActiveView()).toBeNull();
    expect(panel.getView()!.rows.length).toBe(4);
  });

  test('live fleet wiring mounts saved views from sim.state and saves new views into it', () => {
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
    expect(buyVehicle(sim.state, { transport: 'truck', typeId: 'small_truck', depotId: 1 }).ok).toBe(true);
    expect(buyVehicle(sim.state, { transport: 'truck', typeId: 'small_truck', depotId: 1 }).ok).toBe(true);
    const trucks = sim.state.vehicles.slice(-2);
    const quietTruck = trucks[0]!;
    const alertedTruck = trucks[1]!;
    alertedTruck.alert = 'Broken path';
    expect(saveFleetView(sim.state, makeView('Alerted trucks', { alert: 'alert' })).ok).toBe(true);

    const wiring = new FleetWiringController({ sim, notify: () => {} });
    const root = makeRoot();
    wiring.mountFleet(root as unknown as HTMLElement);

    // The live panel gets the saved view from sim.state.fleetViews (not an empty list).
    expect(wiring.fleetPanel.getSavedViews().map((view) => view.name)).toEqual(['Alerted trucks']);
    expect(byClass(root, 'fleet-panel-view').map((button) => button.textContent)).toEqual([
      'Alerted trucks (1)',
    ]);
    expect(byClass(root, 'fleet-panel-row').length).toBe(2);

    // Clicking the view button in the mounted panel filters live rows to the alerted truck.
    byClass(root, 'fleet-panel-view')
      .find((button) => button.dataset.view === 'Alerted trucks')!
      .click();
    expect(wiring.fleetPanel.getActiveView()?.name).toBe('Alerted trucks');
    expect(wiring.fleetPanel.getView()!.rows.map((row) => row.vehicleId)).toEqual([
      alertedTruck.id,
    ]);
    expect(byClass(root, 'fleet-panel-row').map((row) => row.dataset.vehicleId)).toEqual([
      String(alertedTruck.id),
    ]);

    // Name and save a new view from the live panel: it is written to sim.state.fleetViews.
    one(root, 'fleet-panel-view-name').input('Alerted copy');
    byAction(root, 'save-view')[0]!.click();
    expect(getFleetViews(sim.state).map((view) => view.name)).toEqual([
      'Alerted trucks',
      'Alerted copy',
    ]);
    expect(getFleetViews(sim.state).find((view) => view.name === 'Alerted copy')?.alert).toBe(
      'alert',
    );
    expect(wiring.fleetPanel.getActiveView()?.name).toBe('Alerted copy');
    expect(byClass(root, 'fleet-panel-view').map((button) => button.textContent)).toEqual([
      'Alerted trucks (1)',
      'Alerted copy (1)',
    ]);

    // Another view added to sim.state.fleetViews shows up after refreshFleet, and the
    // active view survives the refresh through the controller's onApplyView sink.
    expect(saveFleetView(sim.state, makeView('Loss makers', { profit: 'loss' })).ok).toBe(true);
    wiring.refreshFleet();
    expect(byClass(root, 'fleet-panel-view').map((button) => button.textContent)).toEqual([
      'Alerted trucks (1)',
      'Alerted copy (1)',
      'Loss makers (0)',
    ]);
    expect(wiring.fleetPanel.getActiveView()?.name).toBe('Alerted copy');
    expect(wiring.fleetPanel.getView()!.rows.map((row) => row.vehicleId)).toEqual([
      alertedTruck.id,
    ]);
    expect(wiring.fleetPanel.getView()!.rows.some((row) => row.vehicleId === quietTruck.id)).toBe(
      false,
    );

    // Clearing the view restores every row; reset() also drops the active view on reload.
    byClass(root, 'fleet-panel-view')
      .find((button) => button.dataset.view === 'Alerted trucks')!
      .click();
    expect(wiring.fleetPanel.getActiveView()?.name).toBe('Alerted trucks');
    wiring.reset();
    wiring.refreshFleet();
    expect(wiring.fleetPanel.getActiveView()).toBeNull();
    expect(wiring.fleetPanel.getView()!.rows.length).toBe(2);
    expect(byClass(root, 'fleet-panel-row').length).toBe(2);
  });
});

// --- Dealership filters and comparison ---

describe('dealership panel filters and comparison', () => {
  test('filters respect unlock progress for the current game year', () => {
    const { panel } = dealershipPanel();
    const allTruckIds = testRegistry.types.map((type) => type.id);
    expect(panel.getView()!.cards.map((card) => card.typeId)).toEqual(allTruckIds);

    panel.setFilter({ availability: 'available' });
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual(['small_truck']);
    expect(panel.getView()!.cards.map((card) => card.typeId)).toEqual(['small_truck']);
    expect(panel.getView()!.available.every((card) => card.unlocked)).toBe(true);
    expect(panel.getView()!.locked).toEqual([]);

    panel.setFilter({ availability: 'locked' });
    expect(panel.getView()!.cards.map((card) => card.typeId)).toEqual([
      'test_future_truck',
      'test_limited_truck',
    ]);
    expect(panel.getView()!.locked.every((card) => card.locked)).toBe(true);

    // A later year unlocks the year-based truck; the milestone-only truck stays locked.
    panel.setFilter({ availability: 'available' });
    panel.update({ unlockState: testUnlock, year: 2015, registry: testRegistry });
    expect(panel.getView()!.year).toBe(2015);
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual([
      'small_truck',
      'test_future_truck',
    ]);
    expect(panel.getView()!.cards.map((card) => card.typeId)).toEqual([
      'small_truck',
      'test_future_truck',
    ]);
    const expected = filterDealershipVehicles(testRegistry.types, testUnlock, 2015, {
      availability: 'available',
    });
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual(expected.map((type) => type.id));

    panel.setFilter({ availability: 'locked' });
    expect(panel.getView()!.cards.map((card) => card.typeId)).toEqual(['test_limited_truck']);
  });

  test('class, query and clear filters run through dealershipFilters', () => {
    const { panel } = dealershipPanel();
    panel.update({ unlockState: testUnlock, year: 2015, registry: testRegistry });

    panel.setFilter({ vehicleClass: 'tipper' });
    expect(panel.getFilter().vehicleClass).toBe('tipper');
    expect(panel.getView()!.cards.map((card) => card.typeId)).toEqual(['test_future_truck']);
    expect(panel.getFilteredTypes().map((type) => type.vehicleClass)).toEqual(['tipper']);

    panel.setFilter({ query: 'limited' });
    expect(panel.getView()!.cards.map((card) => card.typeId)).toEqual(['test_limited_truck']);

    panel.setFilter({ vehicleClass: 'box', query: 'future' });
    expect(panel.getView()!.cards.map((card) => card.typeId)).toEqual([]);
    expect(panel.getFilteredTypes()).toEqual([]);

    expect(panel.setFilter(null)).toEqual({});
    expect(panel.getFilter()).toEqual({});
    expect(panel.getView()!.cards.length).toBe(3);
    expect(() => panel.setFilter({ availability: 'sometimes' })).toThrow(
      'Dealership filter availability must be all, available or locked.',
    );
    panel.clearFilter();
    expect(panel.getFilter()).toEqual({});
  });

  test('compares two vehicle types side by side', () => {
    const { panel } = dealershipPanel();
    expect(panel.getComparison()).toBeNull();
    expect(panel.setCompare('small_truck', 'test_future_truck')).toBe(true);
    const comparison = panel.getComparison();
    expect(comparison).toEqual(compareDealershipVehicles(baseTruck, futureTruck));
    expect(comparison?.leftId).toBe('small_truck');
    expect(comparison?.rightId).toBe('test_future_truck');
    const costRow = comparison!.rows.find((row) => row.field === 'purchaseCost')!;
    expect(costRow.left).toBe('3000');
    expect(costRow.right).toBe('9000');
    expect(costRow.better).toBe('left');
    const capacityRow = comparison!.rows.find((row) => row.field === 'capacity')!;
    expect(capacityRow.better).toBe('right');

    expect(panel.setCompare('small_truck', 'missing_type')).toBe(false);
    expect(panel.getComparison()).toEqual(comparison);
    panel.clearComparison();
    expect(panel.getComparison()).toBeNull();
    expect(panel.setCompare(null, null)).toBe(true);
  });

  test('mounts filter controls and the comparison table in the DOM without breaking cards', () => {
    const { panel, root, buys, filterChanges } = dealershipPanel();
    expect(cardsInDom(root)).toEqual(['small_truck', 'test_future_truck', 'test_limited_truck']);
    expect(byClass(root, 'dealership-filters').length).toBe(1);

    // Availability button filters the visible cards in the DOM.
    actionWith(root, 'dealership-filter-availability', 'available').click();
    expect(panel.getFilter().availability).toBe('available');
    expect(cardsInDom(root)).toEqual(['small_truck']);
    expect(filterChanges.length).toBe(1);

    byAction(root, 'dealership-filter-clear')[0]!.click();
    expect(filterChanges.length).toBe(2);
    expect(panel.getFilter()).toEqual({});
    expect(cardsInDom(root)).toEqual(['small_truck', 'test_future_truck', 'test_limited_truck']);

    // Query input filters live; clearing through change restores every card.
    const queryInput = one(root, 'dealership-filter-query');
    queryInput.input('future');
    expect(panel.getFilter().query).toBe('future');
    expect(cardsInDom(root)).toEqual(['test_future_truck']);
    const queryAgain = one(root, 'dealership-filter-query');
    queryAgain.change('');
    expect(panel.getFilter().query).toBeUndefined();
    expect(cardsInDom(root)).toEqual(['small_truck', 'test_future_truck', 'test_limited_truck']);

    // Class filter and the empty-filter message.
    actionWith(root, 'dealership-filter-class', 'tipper').click();
    expect(cardsInDom(root)).toEqual(['test_future_truck']);
    one(root, 'dealership-filter-query').change('no-such-truck');
    expect(cardsInDom(root)).toEqual([]);
    expect(byClass(root, 'dealership-filter-empty').length).toBe(1);
    byAction(root, 'dealership-filter-clear')[0]!.click();
    expect(cardsInDom(root)).toEqual(['small_truck', 'test_future_truck', 'test_limited_truck']);

    // Compare selects render the side-by-side table.
    let leftSelect = all(root).find((node) => node.dataset.role === 'dealership-compare-left')!;
    leftSelect.change('small_truck');
    let rightSelect = all(root).find((node) => node.dataset.role === 'dealership-compare-right')!;
    rightSelect.change('test_future_truck');
    expect(panel.getComparison()?.leftId).toBe('small_truck');
    expect(panel.getComparison()?.rightId).toBe('test_future_truck');
    const table = one(root, 'dealership-comparison');
    expect(table.dataset.left).toBe('small_truck');
    expect(table.dataset.right).toBe('test_future_truck');
    expect(one(root, 'dealership-comparison-title').textContent).toBe('Small Truck vs Future Truck');
    const costRow = byClass(root, 'dealership-comparison-row').find((row) => row.dataset.field === 'purchaseCost')!;
    expect(costRow.dataset.better).toBe('left');
    expect(byClass(root, 'dealership-comparison-left').length).toBeGreaterThan(10);

    // Buying still works through the cards panel, and the filter bar is re-added after its render.
    panel.update({ unlockState: testUnlock, year: 2015, registry: testRegistry });
    const buyButton = all(root).find(
      (node) => node.tagName === 'BUTTON' && node.dataset.action === 'buy' && node.dataset.typeId === 'test_future_truck',
    )!;
    buyButton.click();
    expect(buys).toEqual(['test_future_truck']);
    expect(byClass(root, 'dealership-filters').length).toBe(1);
    leftSelect = all(root).find((node) => node.dataset.role === 'dealership-compare-left')!;
    expect(leftSelect.value).toBe('small_truck');
    rightSelect = all(root).find((node) => node.dataset.role === 'dealership-compare-right')!;
    expect(rightSelect.value).toBe('test_future_truck');

    // Switching transport tabs keeps the filter bar mounted.
    const trainTab = all(root).find(
      (node) => node.tagName === 'BUTTON' && node.dataset.action === 'tab' && node.dataset.transport === 'train',
    )!;
    trainTab.click();
    expect(panel.getTab()).toBe('train');
    expect(byClass(root, 'dealership-filters').length).toBe(1);
    expect(byClass(root, 'dealership-card').length).toBe(0);
  });

  test('buy helpers filter for the current game year and controller delegates filters', () => {
    const state = {
      day: 0,
      unlocks: createUnlockState(),
    } as unknown as GameState;
    const yearNow = gameYear(state);
    expect(yearNow).toBeLessThan(2010);
    expect(
      filterBuyableVehicleTypes(state, 'truck', { availability: 'available' }, testRegistry).map(
        (type) => type.id,
      ),
    ).toEqual(['small_truck']);

    const later = { day: dayForYear(2015), unlocks: createUnlockState() } as unknown as GameState;
    expect(gameYear(later)).toBeGreaterThanOrEqual(2015);
    const laterAvailable = filterBuyableVehicleTypes(
      later,
      'truck',
      { availability: 'available' },
      testRegistry,
    );
    expect(laterAvailable.map((type) => type.id)).toEqual(['small_truck', 'test_future_truck']);
    expect(filterBuyableVehicleTypes(later, 'truck', { query: 'future' }, testRegistry).map((type) => type.id)).toEqual([
      'test_future_truck',
    ]);

    const controller = new BuyVehicleController();
    const pickerRoot = makeRoot();
    controller.mountPicker(pickerRoot as unknown as HTMLElement, later, testRegistry);
    controller.setFilter({ availability: 'available' });
    expect(controller.getFilter()).toEqual({ availability: 'available' });
    expect(controller.getFilteredTypes(testRegistry).map((type) => type.id)).toEqual([
      'small_truck',
      'test_future_truck',
    ]);
    const options = controller.getFilterOptions('availability');
    expect(options.find((option) => option.value === 'available')?.count).toBe(2);
    expect(options.find((option) => option.value === 'locked')?.count).toBe(1);
    expect(cardsInDom(pickerRoot)).toEqual(['small_truck', 'test_future_truck']);
    expect(controller.setCompare('small_truck', 'test_future_truck')).toBe(true);
    expect(controller.getComparison()).toEqual(compareDealershipVehicles(baseTruck, futureTruck));
    expect(controller.setCompare('small_truck', 'nope')).toBe(false);
    controller.clearFilter();
    expect(controller.getFilter()).toEqual({});
    expect(controller.getFilteredTypes(testRegistry).length).toBe(3);

    // Default registry path still filters with the live game state's year.
    const realState = { day: 0, unlocks: createUnlockState() } as unknown as GameState;
    const realAvailable = filterBuyableVehicleTypes(
      realState,
      'truck',
      { availability: 'available' },
      DEALERSHIP_VEHICLE_REGISTRY,
    );
    expect(realAvailable.map((type) => type.id)).toEqual(['small_truck']);
  });
});
