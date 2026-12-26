import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { getOrientation } from '../../src/data/orientation';
import type {
  BoatVehicleType,
  PlaneVehicleType,
  TruckVehicleType,
} from '../../src/data/vehicles/types';
import { buyVehicle } from '../../src/sim/fleet/actions';
import {
  createDefaultSavedFleetView,
  getFleetViews,
  saveFleetView,
  type SavedFleetView,
} from '../../src/sim/fleet/state';
import type { VehicleState } from '../../src/sim/fleet/types';
import { Simulation } from '../../src/sim/simulation';
import type { GameState } from '../../src/sim/types';
import {
  createUnlockState,
  createVehicleRegistry,
} from '../../src/sim/unlocks/registry';
import { advanceMilestone } from '../../src/sim/unlocks/state';
import { BuyVehicleController, gameYear } from '../../src/ui/panels/buyVehicle';
import { DealershipPanel, type DealershipBuyRequest } from '../../src/ui/panels/dealership';
import { FleetPanel, buildFleetManagerView } from '../../src/ui/panels/fleetPanel';
import {
  cloneSavedFleetView,
  findSavedFleetView,
} from '../../src/ui/panels/fleetViews';
import { FleetWiringController } from '../../src/ui/panels/fleetWiring';

// --- Minimal fake DOM ---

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
  removeChild(node: FakeElement): FakeElement {
    const index = this.children.indexOf(node);
    if (index >= 0) {
      this.children.splice(index, 1);
      node.parent = null;
    }
    return node;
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

function all(root: FakeElement): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (node: FakeElement): void => {
    out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

function allText(root: FakeElement): string {
  let text = root.textContent ?? '';
  for (const child of root.children) text += '\n' + allText(child);
  return text;
}

function findElement(root: FakeElement, test: (el: FakeElement) => boolean): FakeElement | null {
  if (test(root)) return root;
  for (const child of root.children) {
    const found = findElement(child, test);
    if (found) return found;
  }
  return null;
}

function actionButton(
  root: FakeElement,
  action: string,
  data: Record<string, string> = {},
): FakeElement | null {
  return findElement(root, (el) => {
    if (el.tagName !== 'BUTTON' || el.dataset.action !== action) return false;
    for (const [key, value] of Object.entries(data)) {
      if (el.dataset[key] !== value) return false;
    }
    return true;
  });
}

// --- Fleet fixtures ---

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

function makeWiring(sim: Simulation): { wiring: FleetWiringController; notes: string[] } {
  const notes: string[] = [];
  const wiring = new FleetWiringController({
    sim,
    notify: (text, kind) => notes.push(`${kind ?? 'info'}:${text}`),
    focusVehicle: () => {},
  });
  return { wiring, notes };
}

describe('saved fleet views in the fleet panel', () => {
  test('refreshFleet passes the live game state and saved views and applies a view through onApplyView', () => {
    const sim = makeSim();
    const alertTruck = addTruck(sim);
    const profitTruck = addTruck(sim);
    alertTruck.alert = 'Fuel low';
    profitTruck.incomeTotal = 500;
    profitTruck.runningCostTotal = 100;
    saveFleetView(sim.state, { ...createDefaultSavedFleetView('Trucks with alerts'), alert: 'alert' });
    saveFleetView(sim.state, { ...createDefaultSavedFleetView('In profit'), profit: 'profit' });

    const { wiring, notes } = makeWiring(sim);
    const root = fakeEl();
    wiring.mountFleet(root as unknown as HTMLElement);

    let view = wiring.fleetPanel.getView()!;
    expect(view.savedViews.map((entry) => entry.name)).toEqual(['Trucks with alerts', 'In profit']);
    expect(view.activeView).toBeNull();
    expect(view.rows).toHaveLength(2);
    expect(view.hiddenByView).toBe(0);
    expect(allText(root)).toContain('Saved views');
    expect(actionButton(root, 'apply-view', { viewName: 'Trucks with alerts' })).not.toBeNull();

    // Apply through the onApplyView sink: the wiring stores the view and refreshFleet filters.
    expect(wiring.fleetPanel.applySavedView('trucks WITH alerts')).toBe(true);
    expect(notes).toContain('info:Applied saved view Trucks with alerts.');
    view = wiring.fleetPanel.getView()!;
    expect(view.activeView?.name).toBe('Trucks with alerts');
    expect(view.rows.map((row) => row.vehicleId)).toEqual([alertTruck.id]);
    expect(view.hiddenByView).toBe(1);
    expect(view.totalVehicles).toBe(2);
    expect(wiring.fleetPanel.getActiveView()?.alert).toBe('alert');
    expect(allText(root)).toContain('View: Trucks with alerts (1 hidden)');
    expect(getFleetViews(sim.state)).toHaveLength(2);

    // refreshFleet reads the saved views of the live game state and keeps the applied view.
    saveFleetView(sim.state, { ...createDefaultSavedFleetView('Fuel alerts'), alert: 'alert' });
    wiring.refreshFleet();
    view = wiring.fleetPanel.getView()!;
    expect(view.savedViews.map((entry) => entry.name)).toEqual([
      'Trucks with alerts',
      'In profit',
      'Fuel alerts',
    ]);
    expect(view.activeView?.name).toBe('Trucks with alerts');
    expect(view.rows.map((row) => row.vehicleId)).toEqual([alertTruck.id]);

    // A rendered saved-view button applies another view through the same sink.
    const profitButton = actionButton(root, 'apply-view', { viewName: 'In profit' });
    expect(profitButton?.disabled).toBe(false);
    profitButton?.click();
    view = wiring.fleetPanel.getView()!;
    expect(view.activeView?.name).toBe('In profit');
    expect(view.rows.map((row) => row.vehicleId)).toEqual([profitTruck.id]);
    expect(view.hiddenByView).toBe(1);
    expect(notes).toContain('info:Applied saved view In profit.');

    // Clearing through the rendered button goes through the sink with null.
    const clearButton = actionButton(root, 'clear-view');
    expect(clearButton).not.toBeNull();
    clearButton?.click();
    view = wiring.fleetPanel.getView()!;
    expect(view.activeView).toBeNull();
    expect(view.rows).toHaveLength(2);
    expect(view.hiddenByView).toBe(0);
    expect(wiring.fleetPanel.getActiveView()).toBeNull();
    expect(notes).toContain('info:Showing all vehicles.');

    // Unknown views are refused with a message and leave the list unchanged.
    expect(wiring.fleetPanel.applySavedView('No such view')).toBe(false);
    expect(wiring.fleetPanel.getMessage()?.text).toBe('Unknown saved fleet view: No such view.');
    expect(wiring.fleetPanel.getView()?.rows).toHaveLength(2);
    const refused = wiring.applySavedView(createDefaultSavedFleetView('Missing'));
    expect(refused).toEqual({ ok: false, error: 'Unknown saved fleet view: Missing.' });
    expect(notes).toContain('error:Unknown saved fleet view: Missing.');
    expect(wiring.applySavedView({ ...createDefaultSavedFleetView('x'), name: '   ' })).toEqual({
      ok: false,
      error: 'Saved fleet view is not valid.',
    });

    // reset drops the applied view and refreshFleet shows every vehicle again.
    expect(wiring.fleetPanel.applySavedView('Trucks with alerts')).toBe(true);
    wiring.reset();
    wiring.refreshFleet();
    view = wiring.fleetPanel.getView()!;
    expect(view.activeView).toBeNull();
    expect(view.rows).toHaveLength(2);
  });

  test('the fleet panel saves a new view through onSaveView into the live game state', () => {
    const sim = makeSim();
    const first = addTruck(sim);
    const second = addTruck(sim);
    first.alert = 'Breakdown';
    const { wiring, notes } = makeWiring(sim);
    const root = fakeEl();
    wiring.mountFleet(root as unknown as HTMLElement);

    expect(wiring.fleetPanel.saveView('Broken trucks', { transport: 'truck', alert: 'alert' })).toBe(
      true,
    );
    expect(getFleetViews(sim.state).map((entry) => entry.name)).toEqual(['Broken trucks']);
    expect(getFleetViews(sim.state)[0]).toEqual({
      name: 'Broken trucks',
      transport: 'truck',
      vehicleClass: 'all',
      status: 'all',
      alert: 'alert',
      routeId: 'all',
      groupId: 'all',
      profit: 'all',
    });
    expect(notes).toContain('info:Saved fleet view Broken trucks.');
    expect(wiring.fleetPanel.getMessage()).toEqual({
      kind: 'info',
      text: 'Saved fleet view Broken trucks.',
      errors: [],
    });

    // The saved view is in the refreshed list and can be applied right away.
    let view = wiring.fleetPanel.getView()!;
    expect(view.savedViews.map((entry) => entry.name)).toEqual(['Broken trucks']);
    expect(allText(root)).toContain('Broken trucks');
    expect(wiring.fleetPanel.applySavedView('Broken trucks')).toBe(true);
    view = wiring.fleetPanel.getView()!;
    expect(view.rows.map((row) => row.vehicleId)).toEqual([first.id]);

    // Saving the same name again updates the view in place and re-applies it to the list.
    first.alert = null;
    second.alert = 'Engine hot';
    expect(wiring.fleetPanel.saveView('Broken trucks', { alert: 'alert' })).toBe(true);
    expect(getFleetViews(sim.state)).toHaveLength(1);
    expect(notes).toContain('info:Updated fleet view Broken trucks.');
    view = wiring.fleetPanel.getView()!;
    expect(view.rows.map((row) => row.vehicleId)).toEqual([second.id]);

    // Without a transport criterion the active mode tab is saved.
    expect(wiring.fleetPanel.setMode('truck')).toBe(true);
    expect(wiring.fleetPanel.saveView('Truck tab', {})).toBe(true);
    expect(getFleetViews(sim.state).find((entry) => entry.name === 'Truck tab')?.transport).toBe(
      'truck',
    );
    expect(wiring.fleetPanel.getView()?.savedViews.map((entry) => entry.name)).toEqual([
      'Broken trucks',
      'Truck tab',
    ]);

    // Invalid names are refused with a clear message.
    expect(wiring.fleetPanel.saveView('   ')).toBe(false);
    expect(wiring.fleetPanel.getMessage()?.text).toBe(
      'Saved fleet view name must be 1 to 60 characters.',
    );
    expect(wiring.fleetPanel.saveView('x'.repeat(61))).toBe(false);
    expect(getFleetViews(sim.state)).toHaveLength(2);

    // A panel without a save sink refuses to save.
    const bare = new FleetPanel();
    bare.update({ fleet: sim.fleet });
    expect(bare.saveView('No sink')).toBe(false);
    expect(bare.getMessage()?.text).toBe('No save view action is connected.');
  });

  test('the fleet panel applies saved views without a sink and validates saved-view input', () => {
    const sim = makeSim();
    const alertTruck = addTruck(sim);
    const calmTruck = addTruck(sim);
    alertTruck.alert = 'Low fuel';

    const panel = new FleetPanel();
    const root = fakeEl();
    panel.mount(root as unknown as HTMLElement);
    const alerts: SavedFleetView = { ...createDefaultSavedFleetView('Alerts'), alert: 'alert' };
    panel.update({ fleet: sim.fleet, savedViews: [cloneSavedFleetView(alerts)] });

    let view = panel.getView()!;
    expect(view.savedViews.map((entry) => entry.name)).toEqual(['Alerts']);
    expect(view.activeView).toBeNull();
    expect(allText(root)).toContain('Saved views');

    // Applying works locally when no sink is connected and drops a selection the view hides.
    expect(panel.selectVehicle(calmTruck.id)).toBe(true);
    expect(panel.getSelectedId()).toBe(calmTruck.id);
    expect(panel.applySavedView('alerts')).toBe(true);
    view = panel.getView()!;
    expect(view.activeView?.name).toBe('Alerts');
    expect(view.rows.map((row) => row.vehicleId)).toEqual([alertTruck.id]);
    expect(view.hiddenByView).toBe(1);
    expect(view.selectedId).toBeNull();
    expect(panel.getSelectedId()).toBeNull();

    // The saved view and the mode tab narrow the rows together.
    expect(panel.setMode('train')).toBe(true);
    view = panel.getView()!;
    expect(view.rows).toHaveLength(0);
    expect(view.hiddenByView).toBe(0);
    expect(allText(root)).toContain('No vehicles match Alerts.');
    expect(panel.setMode('all')).toBe(true);

    expect(panel.clearAppliedView()).toBe(true);
    view = panel.getView()!;
    expect(view.activeView).toBeNull();
    expect(view.hiddenByView).toBe(0);
    expect(panel.clearAppliedView()).toBe(true);

    // Missing and unknown names fail with messages.
    expect(panel.applySavedView('')).toBe(false);
    expect(panel.getMessage()?.text).toBe('Saved fleet view name must be a non-empty string.');
    expect(panel.applySavedView('Missing')).toBe(false);
    expect(panel.getMessage()?.text).toBe('Unknown saved fleet view: Missing.');

    // Saved views of the live game state feed the panel when savedViews is omitted.
    saveFleetView(sim.state, { ...createDefaultSavedFleetView('From state'), transport: 'truck' });
    panel.update({ fleet: sim.fleet, gameState: sim.state });
    expect(panel.getView()?.savedViews.map((entry) => entry.name)).toEqual(['From state']);
    expect(panel.getSavedViews()[0]?.name).toBe('From state');

    // Saved views are returned as copies, and the view builder validates saved views input.
    const copy = panel.getSavedViews()[0]!;
    copy.name = 'Changed';
    expect(panel.getSavedViews()[0]?.name).toBe('From state');
    expect(buildFleetManagerView({ fleet: sim.fleet, gameState: sim.state }).savedViews).toHaveLength(1);
    expect(
      () => buildFleetManagerView({ fleet: sim.fleet, savedViews: 'nope' as never }),
    ).toThrow('Saved fleet views must be a list.');
    expect(() =>
      buildFleetManagerView({ fleet: sim.fleet, activeView: 'nope' as never }),
    ).toThrow('Active saved fleet view must be an object or null.');

    // Saved fleet view helpers read the state by case-insensitive name.
    expect(findSavedFleetView(sim.state, '  from STATE ')?.name).toBe('From state');
    expect(findSavedFleetView(sim.state, 'missing')).toBeNull();
    expect(findSavedFleetView(sim.state, '   ')).toBeNull();
    const fresh = cloneSavedFleetView(alerts);
    fresh.alert = 'clear';
    expect(alerts.alert).toBe('alert');
  });
});

// --- Dealership fixtures ---

const ALPHA_TRUCK: TruckVehicleType = {
  id: 'alpha_truck',
  name: 'Alpha Truck',
  description: 'Starter box truck for dealership tests.',
  transport: 'truck',
  vehicleClass: 'box',
  era: 1,
  introYear: 2000,
  purchaseCost: 3_000,
  runningCostPerDay: 2,
  speedTilesPerSec: 2.2,
  capacity: 10,
  hill: 2,
  reliability: 0.9,
  cargoClasses: ['general', 'bulk'],
  cabColor: 0xd6493a,
  boxColor: 0xf1ede2,
  unlock: { starter: true, year: null, milestones: [], contract: null },
};

const BETA_VAN: TruckVehicleType = {
  id: 'beta_van',
  name: 'Beta Van',
  description: 'Fast van for parcels and mail in town.',
  transport: 'truck',
  vehicleClass: 'van',
  era: 1,
  introYear: 2001,
  purchaseCost: 2_600,
  runningCostPerDay: 1.5,
  speedTilesPerSec: 2.8,
  capacity: 8,
  hill: 2,
  reliability: 0.92,
  cargoClasses: ['general', 'mail'],
  cabColor: 0xd6493a,
  boxColor: 0xf1ede2,
  unlock: { starter: false, year: 2001, milestones: [{ stat: 'routes', atLeast: 3 }], contract: null },
};

const SKY_PLANE: PlaneVehicleType = {
  id: 'sky_test',
  name: 'Sky Test',
  description: 'Synthetic feeder aircraft for dealership tests.',
  transport: 'plane',
  vehicleClass: 'feeder',
  era: 1,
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
  unlock: { starter: false, year: 2000, milestones: [{ stat: 'routes', atLeast: 10 }], contract: null },
};

const GAMMA_TIPPER: TruckVehicleType = {
  id: 'gamma_tipper',
  name: 'Gamma Tipper',
  description: 'Heavy tipper for bulk ore and stone.',
  transport: 'truck',
  vehicleClass: 'tipper',
  era: 2,
  introYear: 2005,
  purchaseCost: 9_000,
  runningCostPerDay: 5,
  speedTilesPerSec: 1.8,
  capacity: 22,
  hill: 3,
  reliability: 0.84,
  cargoClasses: ['bulk', 'heavy'],
  cabColor: 0xd6493a,
  boxColor: 0xf1ede2,
  unlock: { starter: false, year: 2005, milestones: [{ stat: 'deliveries', atLeast: 10 }], contract: null },
};

const BARGE_BOAT: BoatVehicleType = {
  id: 'barge_test',
  name: 'Barge Test',
  description: 'Synthetic river barge for dealership tests.',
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
  unlock: { starter: false, year: 2000, milestones: [{ stat: 'routes', atLeast: 5 }], contract: null },
};

const DEALER_REGISTRY = createVehicleRegistry([
  ALPHA_TRUCK,
  BETA_VAN,
  SKY_PLANE,
  GAMMA_TIPPER,
  BARGE_BOAT,
]);

function cardIds(root: FakeElement): string[] {
  return all(root)
    .filter((node) => node.classList.contains('dealership-card'))
    .map((node) => node.dataset.typeId ?? '');
}

function progressedUnlocks() {
  return advanceMilestone(
    advanceMilestone(createUnlockState(), 'routes', 3),
    'deliveries',
    10,
  );
}

describe('dealership filters in the dealership panel', () => {
  test('filters cards with dealershipFilters and respects unlock progress for the current game year', () => {
    const panel = new DealershipPanel();
    const root = fakeEl();
    panel.mount(root as unknown as HTMLElement);

    // No game data yet: no cards, no comparison, no filtered types.
    expect(root.children).toHaveLength(0);
    expect(panel.getFilteredTypes()).toEqual([]);
    expect(panel.getFilterOptions('availability')).toEqual([]);

    const fresh = createUnlockState();
    panel.update({ unlockState: fresh, year: 2000, registry: DEALER_REGISTRY });
    expect(root.children).toHaveLength(1);
    expect(cardIds(root)).toEqual(['alpha_truck', 'beta_van', 'gamma_tipper']);
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual([
      'alpha_truck',
      'beta_van',
      'sky_test',
      'gamma_tipper',
      'barge_test',
    ]);

    // Available trucks at year 2000: only the starter. Locked trucks and other modes are hidden.
    expect(panel.setFilters({ transport: 'truck', availability: 'available' })).toEqual({
      transport: 'truck',
      availability: 'available',
    });
    expect(panel.getFilters()).toEqual({ transport: 'truck', availability: 'available' });
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual(['alpha_truck']);
    expect(cardIds(root)).toEqual(['alpha_truck']);
    expect(panel.getView()?.cards.map((card) => card.typeId)).toEqual(['alpha_truck']);
    expect(panel.getView()?.tabs.find((tab) => tab.transport === 'truck')).toMatchObject({
      totalCount: 1,
      availableCount: 1,
      lockedCount: 0,
    });
    expect(allText(root)).toContain('Truck (1/1)');

    // Meeting milestones does not unlock a type before its year.
    panel.update({ unlockState: progressedUnlocks(), year: 2000, registry: DEALER_REGISTRY });
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual(['alpha_truck']);
    expect(cardIds(root)).toEqual(['alpha_truck']);

    // In year 2001 the van unlocks (year 2001 and 3 routes met); the tipper waits for 2005.
    panel.update({ unlockState: progressedUnlocks(), year: 2001, registry: DEALER_REGISTRY });
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual(['alpha_truck', 'beta_van']);
    expect(cardIds(root)).toEqual(['alpha_truck', 'beta_van']);
    expect(allText(root)).toContain('Truck (2/2)');

    // In year 2005 every truck unlocks; the tipper needs its deliveries milestone too.
    panel.update({ unlockState: fresh, year: 2005, registry: DEALER_REGISTRY });
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual(['alpha_truck']);
    panel.update({ unlockState: progressedUnlocks(), year: 2005, registry: DEALER_REGISTRY });
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual([
      'alpha_truck',
      'beta_van',
      'gamma_tipper',
    ]);
    expect(cardIds(root)).toEqual(['alpha_truck', 'beta_van', 'gamma_tipper']);

    // The locked filter shows only the types still locked in the current year.
    panel.setFilters({ transport: 'truck', availability: 'locked' });
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual([]);
    panel.update({ unlockState: progressedUnlocks(), year: 2001, registry: DEALER_REGISTRY });
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual(['gamma_tipper']);
    expect(cardIds(root)).toEqual(['gamma_tipper']);

    // Class, cargo, era, range, draft and text filters narrow the list.
    panel.setFilters({ vehicleClass: 'van' });
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual(['beta_van']);
    expect(cardIds(root)).toEqual(['beta_van']);
    panel.setFilters({ query: ' VAN ' });
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual(['beta_van']);
    panel.setFilters({ cargoClass: 'mail' });
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual(['beta_van', 'sky_test']);
    panel.setFilters({ era: 2 });
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual(['gamma_tipper']);
    panel.setFilters({ transport: 'plane', airport: 'airstrip', minRange: 30 });
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual(['sky_test']);
    panel.setFilters({ transport: 'boat', draft: 0 });
    expect(panel.getFilteredTypes().map((type) => type.id)).toEqual(['barge_test']);

    // The filter stays applied across tab changes.
    panel.setFilters({ availability: 'available' });
    panel.update({ unlockState: progressedUnlocks(), year: 2005, registry: DEALER_REGISTRY });
    expect(cardIds(root)).toEqual(['alpha_truck', 'beta_van', 'gamma_tipper']);
    panel.setTab('plane');
    expect(cardIds(root)).toEqual([]);
    expect(allText(root)).toContain('No plane types yet.');
    panel.setTab('truck');
    expect(cardIds(root)).toEqual(['alpha_truck', 'beta_van', 'gamma_tipper']);

    // Filter options count availability for the current unlock state and year.
    expect(panel.getFilterOptions('availability')).toEqual([
      { value: 'available', label: 'available', count: 3 },
      { value: 'locked', label: 'locked', count: 2 },
    ]);
    panel.update({ unlockState: fresh, year: 2000, registry: DEALER_REGISTRY });
    expect(panel.getFilterOptions('availability')).toEqual([
      { value: 'available', label: 'available', count: 1 },
      { value: 'locked', label: 'locked', count: 4 },
    ]);

    // Invalid criteria throw and keep the previous filter.
    expect(() => panel.setFilters({ availability: 'maybe' })).toThrow(
      'Dealership filter availability must be all, available or locked.',
    );
    expect(panel.getFilters()).toEqual({ availability: 'available' });

    // Clearing the filter restores every card of the active tab.
    panel.clearFilters();
    expect(panel.getFilters()).toEqual({});
    expect(panel.getFilteredTypes()).toHaveLength(5);
    expect(cardIds(root)).toEqual(['alpha_truck', 'beta_van', 'gamma_tipper']);
    expect(root.children).toHaveLength(1);
  });

  test('compares two vehicle types with dealershipFilters and renders the comparison', () => {
    const panel = new DealershipPanel();
    const root = fakeEl();
    panel.mount(root as unknown as HTMLElement);
    panel.update({ unlockState: createUnlockState(), year: 2000, registry: DEALER_REGISTRY });

    const comparison = panel.compareVehicles('alpha_truck', 'beta_van');
    expect(comparison.leftId).toBe('alpha_truck');
    expect(comparison.rightId).toBe('beta_van');
    expect(comparison.leftName).toBe('Alpha Truck');
    expect(comparison.rightName).toBe('Beta Van');
    expect(comparison.rows.map((row) => row.field)).toEqual([
      'transport',
      'vehicleClass',
      'era',
      'introYear',
      'purchaseCost',
      'runningCostPerDay',
      'reliability',
      'capacity',
      'speed',
      'hill',
      'range',
      'draft',
      'airport',
      'cargoClasses',
    ]);
    const row = (field: string) => comparison.rows.find((entry) => entry.field === field)!;
    expect(row('purchaseCost')).toMatchObject({
      label: 'Purchase cost',
      left: '3000',
      right: '2600',
      better: 'right',
    });
    expect(row('capacity')).toMatchObject({ left: '10', right: '8', better: 'left' });
    expect(row('speed')).toMatchObject({ left: '2.2', right: '2.8', better: 'right' });
    expect(row('reliability')).toMatchObject({ left: '0.9', right: '0.92', better: 'right' });
    expect(row('hill')).toMatchObject({ left: '2', right: '2', better: 'equal' });
    expect(row('vehicleClass')).toMatchObject({ left: 'box', right: 'van', better: 'n/a' });
    expect(row('cargoClasses')).toMatchObject({
      left: 'general, bulk',
      right: 'general, mail',
      better: 'n/a',
    });

    // The comparison is stored and returned as a copy.
    const stored = panel.getComparison()!;
    expect(stored).toEqual(comparison);
    stored.rows[0]!.left = 'changed';
    expect(panel.getComparison()?.rows[0]?.left).toBe(comparison.rows[0]!.left);

    // The comparison renders under the mounted cards with real values and better flags.
    expect(root.children).toHaveLength(2);
    const box = root.children[1]!;
    expect(box.classList.contains('dealership-compare')).toBe(true);
    expect(box.dataset.role).toBe('comparison');
    expect(box.dataset.leftId).toBe('alpha_truck');
    expect(box.dataset.rightId).toBe('beta_van');
    const text = allText(box);
    expect(text).toContain('Compare: Alpha Truck vs Beta Van');
    expect(text).toContain('Purchase cost: 3000 vs 2600');
    expect(text).toContain('Capacity: 10 vs 8');
    expect(text).toContain('Alpha Truck better on');
    const compareRow = (field: string) => findElement(box, (entry) => entry.dataset.field === field);
    expect(compareRow('capacity')?.dataset.better).toBe('left');
    expect(compareRow('purchaseCost')?.dataset.better).toBe('right');
    expect(compareRow('vehicleClass')?.dataset.better).toBe('n/a');

    // Setting a filter clears the comparison; on the truck tab a plane filter shows no cards.
    panel.setFilters({ transport: 'plane' });
    expect(panel.getComparison()).toBeNull();
    expect(root.children).toHaveLength(1);
    expect(cardIds(root)).toEqual([]);
    panel.setTab('plane');
    expect(cardIds(root)).toEqual(['sky_test']);
    // Comparison still works for types hidden by the current filter and tab.
    panel.setFilters({ transport: 'plane' });
    const planeVsBoat = panel.compareVehicles('sky_test', 'barge_test');
    expect(planeVsBoat.rows.find((entry) => entry.field === 'range')).toMatchObject({
      left: '32',
      right: '0',
      better: 'left',
    });
    expect(planeVsBoat.rows.find((entry) => entry.field === 'airport')).toMatchObject({
      left: 'airstrip',
      right: 'n/a',
      better: 'n/a',
    });
    expect(root.children).toHaveLength(2);

    // A tab change clears the comparison, and clearComparison removes it from the DOM.
    panel.setTab('truck');
    expect(panel.getComparison()).toBeNull();
    expect(root.children).toHaveLength(1);
    const trucks = panel.compareVehicles('alpha_truck', 'gamma_tipper');
    expect(trucks.rows.find((entry) => entry.field === 'capacity')).toMatchObject({
      left: '10',
      right: '22',
      better: 'right',
    });
    expect(root.children).toHaveLength(2);
    panel.clearComparison();
    expect(panel.getComparison()).toBeNull();
    expect(root.children).toHaveLength(1);

    // An update clears the comparison.
    panel.compareVehicles('alpha_truck', 'beta_van');
    expect(panel.getComparison()).not.toBeNull();
    panel.update({ unlockState: createUnlockState(), year: 2000, registry: DEALER_REGISTRY });
    expect(panel.getComparison()).toBeNull();
    expect(root.children).toHaveLength(1);

    // Unknown ids throw.
    expect(() => panel.compareVehicles('nope', 'alpha_truck')).toThrow(
      'Unknown vehicle type: nope.',
    );
    expect(() => panel.compareVehicles('alpha_truck', 'nope')).toThrow(
      'Unknown vehicle type: nope.',
    );
    expect(() => panel.compareVehicles('', 'alpha_truck')).toThrow('Unknown vehicle type');

    // Comparing before mounting stores the comparison without touching the DOM.
    const unmounted = new DealershipPanel();
    unmounted.update({ unlockState: createUnlockState(), year: 2000, registry: DEALER_REGISTRY });
    expect(unmounted.compareVehicles('alpha_truck', 'beta_van').rows).toHaveLength(14);
    expect(unmounted.getComparison()?.rightId).toBe('beta_van');
  });

  test('BuyVehicleController filters and compares through the picker for the current game year', () => {
    const sim = Simulation.newGame(31);
    const state: GameState = sim.state;
    state.unlocks = progressedUnlocks();
    const dayForYear = (year: number): number => {
      for (let day = 0; day < 365 * 200; day += 1) {
        if (gameYear({ day } as GameState) === year) return day;
      }
      throw new Error(`No day found for year ${year}`);
    };
    state.day = dayForYear(2001);

    const controller = new BuyVehicleController();
    const root = fakeEl();
    controller.mountPicker(root as unknown as HTMLElement, state, DEALER_REGISTRY);
    expect(controller.getPanel().getView()?.year).toBe(2001);

    expect(controller.setFilters({ transport: 'truck', availability: 'available' })).toEqual({
      transport: 'truck',
      availability: 'available',
    });
    expect(controller.getFilters()).toEqual({ transport: 'truck', availability: 'available' });
    expect(controller.getFilteredTypes().map((type) => type.id)).toEqual([
      'alpha_truck',
      'beta_van',
    ]);
    expect(cardIds(root)).toEqual(['alpha_truck', 'beta_van']);

    // Advancing the game year opens the tipper without touching the unlock state. A refresh
    // without a registry keeps the registry of the last mount.
    state.day = dayForYear(2005);
    controller.refreshPicker(state);
    expect(controller.getPanel().getView()?.year).toBe(2005);
    expect(controller.getFilteredTypes().map((type) => type.id)).toEqual([
      'alpha_truck',
      'beta_van',
      'gamma_tipper',
    ]);
    expect(cardIds(root)).toEqual(['alpha_truck', 'beta_van', 'gamma_tipper']);

    // Comparison and filter options read the same live registry and year.
    const comparison = controller.compareVehicles('alpha_truck', 'beta_van');
    expect(comparison.rows.find((entry) => entry.field === 'capacity')).toMatchObject({
      left: '10',
      right: '8',
      better: 'left',
    });
    expect(controller.getComparison()?.rightId).toBe('beta_van');
    expect(root.children).toHaveLength(2);
    controller.clearComparison();
    expect(controller.getComparison()).toBeNull();
    expect(root.children).toHaveLength(1);
    expect(controller.getFilterOptions('availability')).toEqual([
      { value: 'available', label: 'available', count: 3 },
      { value: 'locked', label: 'locked', count: 2 },
    ]);

    controller.clearFilters();
    expect(controller.getFilters()).toEqual({});
    expect(controller.getFilteredTypes()).toHaveLength(5);
    expect(cardIds(root)).toEqual(['alpha_truck', 'beta_van', 'gamma_tipper']);
  });

  test('keeps the mounted comparison in step with cards panel clicks and keeps consist picks through filters', () => {
    const buys: DealershipBuyRequest[] = [];
    const panel = new DealershipPanel({
      onBuy: (request) => {
        buys.push(request);
      },
    });
    const root = fakeEl();
    panel.mount(root as unknown as HTMLElement);
    const unlock = advanceMilestone(createUnlockState(), 'vehiclesOwned', 4);
    panel.update({ unlockState: unlock, year: 2000 });
    const comparisonBox = () =>
      findElement(root, (node) => node.dataset.role === 'comparison');
    const comparisonInStep = () =>
      (comparisonBox() !== null) === (panel.getComparison() !== null);

    // Compare two trucks: the block is mounted under the cards.
    panel.compareVehicles('small_truck', 'city_van');
    expect(comparisonBox()).not.toBeNull();
    expect(root.children).toHaveLength(2);

    // A cards-panel buy click re-renders the cards and keeps the block and the state.
    const truckBuy = actionButton(root, 'buy', { typeId: 'small_truck' });
    expect(truckBuy).not.toBeNull();
    truckBuy!.click();
    expect(buys).toEqual([{ transport: 'truck', typeId: 'small_truck' }]);
    expect(panel.getComparison()?.leftId).toBe('small_truck');
    expect(comparisonBox()).not.toBeNull();
    expect(comparisonInStep()).toBe(true);
    expect(root.children).toHaveLength(2);

    // A cards-panel tab click clears both the mounted block and getComparison().
    const trainTab = actionButton(root, 'tab', { transport: 'train' });
    expect(trainTab).not.toBeNull();
    trainTab!.click();
    expect(panel.getTab()).toBe('train');
    expect(panel.getComparison()).toBeNull();
    expect(comparisonBox()).toBeNull();
    expect(comparisonInStep()).toBe(true);
    expect(root.children).toHaveLength(1);

    // A fresh comparison stays mounted through consist clicks and a consist buy click.
    panel.compareVehicles('small_truck', 'city_van');
    expect(comparisonBox()).not.toBeNull();
    actionButton(root, 'select-loco', { typeId: 'yard_shunter' })!.click();
    expect(panel.getConsist()).toEqual({ locoTypeId: 'yard_shunter', wagonTypeIds: [] });
    expect(panel.getComparison()).not.toBeNull();
    expect(comparisonBox()).not.toBeNull();
    expect(comparisonInStep()).toBe(true);
    actionButton(root, 'add-wagon', { typeId: 'open_wagon' })!.click();
    actionButton(root, 'add-wagon', { typeId: 'van_wagon' })!.click();
    expect(panel.getConsist()).toEqual({
      locoTypeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'van_wagon'],
    });
    expect(comparisonInStep()).toBe(true);
    expect(comparisonBox()).not.toBeNull();
    const buyConsist = findElement(root, (node) => node.classList.contains('dealership-buy-consist'));
    expect(buyConsist).not.toBeNull();
    buyConsist!.click();
    expect(buys).toHaveLength(2);
    expect(buys[1]).toEqual({
      transport: 'train',
      typeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'van_wagon'],
    });
    expect(panel.getComparison()).not.toBeNull();
    expect(comparisonBox()).not.toBeNull();
    expect(comparisonInStep()).toBe(true);

    // A filter that hides the chosen locomotive and wagons keeps every consist pick.
    panel.setFilters({ transport: 'truck' });
    expect(panel.getComparison()).toBeNull();
    expect(comparisonBox()).toBeNull();
    expect(root.children).toHaveLength(1);
    // Cards, tab counts and unlock needs follow the filtered view: no train cards remain.
    expect(panel.getFilteredTypes().every((type) => type.transport === 'truck')).toBe(true);
    expect(panel.getView()?.cards.map((card) => card.typeId)).toEqual([]);
    expect(allText(root)).toContain('No train types yet.');
    expect(allText(root)).toContain('Train (0/0)');
    // Every pick is kept and the consist shows live stats from the full live registry.
    expect(panel.getConsist()).toEqual({
      locoTypeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'van_wagon'],
    });
    expect(panel.getView()?.consistBuilder).toEqual({
      locoTypeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'van_wagon'],
    });
    expect(panel.getView()?.consist?.locoName).toBe('Yard Shunter');
    expect(panel.getView()?.consist?.wagonTypeIds).toEqual(['open_wagon', 'van_wagon']);
    expect(panel.getView()?.consist?.purchaseCost).toBe(12_600);
    expect(allText(root)).toContain('Yard Shunter + 2 of 3 wagons');
    expect(allText(root)).toContain('Box Wagon (34, general, heavy)');
    // The consist buy validates against the live registry, not the narrowed filter view.
    const filteredBuyConsist = findElement(root, (node) =>
      node.classList.contains('dealership-buy-consist'),
    );
    expect(filteredBuyConsist).not.toBeNull();
    filteredBuyConsist!.click();
    expect(buys).toHaveLength(3);
    expect(buys[2]).toEqual({
      transport: 'train',
      typeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'van_wagon'],
    });
    expect(panel.getMessage()).toBeNull();
    // An update with the filter still active keeps the picks as well.
    panel.update({ unlockState: unlock, year: 2000 });
    expect(panel.getConsist()).toEqual({
      locoTypeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'van_wagon'],
    });
    expect(panel.getFilteredTypes().every((type) => type.transport === 'truck')).toBe(true);

    // A filter that hides only the chosen wagons (not the locomotive) keeps them too.
    panel.setFilters({ query: 'shunter' });
    expect(panel.getFilteredTypes().map((type) => type.id)).toContain('yard_shunter');
    expect(panel.getFilteredTypes().map((type) => type.id)).not.toContain('open_wagon');
    expect(panel.getView()?.cards.map((card) => card.typeId)).toContain('yard_shunter');
    expect(panel.getView()?.cards.map((card) => card.typeId)).not.toContain('open_wagon');
    expect(panel.getConsist()).toEqual({
      locoTypeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'van_wagon'],
    });
    expect(panel.getView()?.consist?.wagonTypeIds).toEqual(['open_wagon', 'van_wagon']);
    expect(allText(root)).toContain('Yard Shunter + 2 of 3 wagons');
    // Picks hidden by the filter still validate against the full live registry.
    panel.addWagon('reefer_wagon');
    expect(panel.getMessage()).toBeNull();
    expect(panel.getConsist()).toEqual({
      locoTypeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'van_wagon', 'reefer_wagon'],
    });
    expect(panel.getView()?.consist?.wagonCount).toBe(3);
    expect(allText(root)).toContain('Yard Shunter + 3 of 3 wagons');

    // Locked picks still drop against the live unlock state while the filter is active.
    panel.update({ unlockState: createUnlockState(), year: 2000 });
    expect(panel.getConsist()).toEqual({ locoTypeId: null, wagonTypeIds: [] });
    expect(panel.getView()?.consist).toBeNull();

    // After an external clear of the shared root, mounting again restores cards and comparison.
    panel.compareVehicles('small_truck', 'city_van');
    root.replaceChildren();
    expect(root.children).toHaveLength(0);
    panel.mount(root as unknown as HTMLElement);
    expect(root.children).toHaveLength(2);
    expect(root.children[0].classList.contains('dealership-panel')).toBe(true);
    expect(root.children[1].dataset.role).toBe('comparison');
    expect(panel.getComparison()).not.toBeNull();
    expect(comparisonInStep()).toBe(true);
    expect(panel.getTab()).toBe('train');
  });
});
