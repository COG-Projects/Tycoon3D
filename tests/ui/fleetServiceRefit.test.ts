import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { getOrientation } from '../../src/data/orientation';
import { buyVehicle } from '../../src/sim/fleet/actions';
import { getRefitJobForVehicle } from '../../src/sim/fleet/refit';
import type { VehicleState } from '../../src/sim/fleet/types';
import { Simulation } from '../../src/sim/simulation';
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

function findElement(root: FakeElement, test: (el: FakeElement) => boolean): FakeElement | null {
  if (test(root)) return root;
  for (const child of root.children) {
    const found = findElement(child, test);
    if (found) return found;
  }
  return null;
}

function actionButton(root: FakeElement, action: string): FakeElement | null {
  return findElement(
    root,
    (el) => el.tagName === 'BUTTON' && el.dataset.action === action,
  );
}

// --- Live game fixtures ---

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
  const vehicle = vehicles[vehicles.length - 1] as VehicleState;
  return vehicle;
}

function liveVehicle(sim: Simulation, vehicleId: number): VehicleState {
  const vehicle = sim.state.vehicles.find((item) => item.id === vehicleId);
  if (!vehicle) throw new Error(`Vehicle ${vehicleId} not found`);
  return vehicle;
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

describe('FLT-033 fleet panel service and refit', () => {
  test('shows cost and capacity previews and runs live Service with a ledger row and refresh', () => {
    const sim = makeSim();
    const truck = addTruck(sim);
    const unit = liveVehicle(sim, truck.id).units[0]!;
    unit.condition = 0.5;
    const { wiring, notes } = makeWiring(sim);
    const root = fakeEl();
    wiring.mountFleet(root as unknown as HTMLElement);
    expect(wiring.fleetPanel.selectVehicle(truck.id)).toBe(true);

    const view = wiring.fleetPanel.getView();
    expect(view?.service).not.toBeNull();
    expect(view?.service?.available).toBe(true);
    const cost = view?.service?.cost as number;
    expect(cost).toBeGreaterThan(0);
    expect(view?.refit).not.toBeNull();
    expect(view?.refit?.available).toBe(true);
    expect(view?.refit?.targets.length).toBeGreaterThan(0);
    const target = view?.refit?.targets[0];
    expect(target?.cost).toBeGreaterThan(0);
    expect(target?.capacity).toBeGreaterThanOrEqual(0);
    const text = allText(root);
    expect(text).toContain('Service');
    expect(text).toContain('Refit');
    expect(text).toContain(`Service cost: $${cost.toLocaleString('en-US')}.`);
    expect(text).toContain(`Refit to ${target?.name}: cost $${target?.cost.toLocaleString('en-US')}, capacity`);
    expect(actionButton(root, 'service')?.disabled).toBe(false);
    expect(actionButton(root, 'refit')?.disabled).toBe(false);

    const opening = sim.state.money;
    actionButton(root, 'service')?.click();
    expect(sim.state.money).toBe(opening - cost);
    const entry = sim.state.ledger[sim.state.ledger.length - 1];
    expect(entry).toMatchObject({ category: 'service', amount: -cost, refId: truck.id });
    expect(liveVehicle(sim, truck.id).units[0]?.condition).toBe(1);
    expect(notes.some((note) => note.startsWith('info:Serviced'))).toBe(true);

    // After service the button is disabled again with the reason shown.
    const after = wiring.fleetPanel.getView();
    expect(after?.service?.available).toBe(false);
    expect(after?.service?.reason).toContain('like-new');
    expect(actionButton(root, 'service')?.disabled).toBe(true);
    expect(actionButton(root, 'service')?.title).toContain('like-new');
    expect(allText(root)).toContain('like-new');
  });

  test('runs a live Refit for the chosen target with a ledger row, job and refreshed status', () => {
    const sim = makeSim();
    const truck = addTruck(sim);
    const { wiring, notes } = makeWiring(sim);
    const root = fakeEl();
    wiring.mountFleet(root as unknown as HTMLElement);
    expect(wiring.fleetPanel.selectVehicle(truck.id)).toBe(true);

    const targets = wiring.fleetPanel.getView()?.refit?.targets ?? [];
    expect(targets.length).toBeGreaterThanOrEqual(2);
    const chosen = targets[1]!;

    // Changing the target select updates the preview line and the Refit action target.
    const select = findElement(root, (el) => el.tagName === 'SELECT' && el.dataset.role === 'refit');
    expect(select).not.toBeNull();
    select?.change(chosen.typeId);
    expect(allText(root)).toContain(`Refit to ${chosen.name}: cost`);
    expect(allText(root)).toContain(`capacity`);

    const opening = sim.state.money;
    actionButton(root, 'refit')?.click();
    expect(sim.state.money).toBe(opening - chosen.cost);
    const entry = sim.state.ledger[sim.state.ledger.length - 1];
    expect(entry).toMatchObject({ category: 'upgrade', amount: -chosen.cost, refId: truck.id });
    const vehicle = liveVehicle(sim, truck.id);
    expect(vehicle.status).toBe('servicing');
    const job = getRefitJobForVehicle(sim.state, truck.id);
    expect(job?.changes[0]?.toTypeId).toBe(chosen.typeId);
    expect(notes.some((note) => note.startsWith('info:Started'))).toBe(true);

    const after = wiring.fleetPanel.getView();
    expect(after?.refit?.available).toBe(false);
    const reason = after?.refit?.reason ?? '';
    expect(reason.length).toBeGreaterThan(0);
    expect(actionButton(root, 'refit')?.disabled).toBe(true);
    expect(actionButton(root, 'refit')?.title).toBe(reason);
    expect(allText(root)).toContain(reason);
  });

  test('keeps Service and Refit disabled with a reason when the vehicle is not parked or in transit', () => {
    const sim = makeSim();
    const truck = addTruck(sim);
    const { wiring } = makeWiring(sim);
    const root = fakeEl();
    wiring.mountFleet(root as unknown as HTMLElement);
    expect(wiring.fleetPanel.selectVehicle(truck.id)).toBe(true);

    // Away from any matching depot.
    const vehicle = liveVehicle(sim, truck.id);
    const parkedTile = { ...vehicle.tile };
    vehicle.tile = { x: 2, y: 2 };
    wiring.refreshFleet();
    let view = wiring.fleetPanel.getView();
    expect(view?.service?.available).toBe(false);
    expect(view?.service?.reason).toBe('Park the vehicle at a road depot to service it.');
    expect(view?.refit?.available).toBe(false);
    expect(view?.refit?.reason).toBe('Park the vehicle at a road depot to refit it.');
    expect(actionButton(root, 'service')?.disabled).toBe(true);
    expect(actionButton(root, 'refit')?.disabled).toBe(true);
    expect(actionButton(root, 'service')?.title).toContain('Park the vehicle at a road depot');
    expect(allText(root)).toContain('Park the vehicle at a road depot to service it.');
    expect(allText(root)).toContain('Park the vehicle at a road depot to refit it.');
    expect(wiring.fleetPanel.serviceSelected()).toBe(false);
    expect(wiring.fleetPanel.getMessage()?.text).toContain('Park the vehicle at a road depot');
    expect(wiring.fleetPanel.refitSelected()).toBe(false);
    expect(wiring.fleetPanel.getMessage()?.text).toContain('Park the vehicle at a road depot');
    expect(sim.state.ledger).toHaveLength(0);

    // Parked, but in transit.
    vehicle.tile = parkedTile;
    vehicle.status = 'driving';
    vehicle.path = [{ x: parkedTile.x, y: parkedTile.y }];
    vehicle.progress = 0.25;
    wiring.refreshFleet();
    view = wiring.fleetPanel.getView();
    expect(view?.service?.available).toBe(false);
    expect(view?.service?.reason).toContain('in transit');
    expect(view?.refit?.available).toBe(false);
    expect(view?.refit?.reason).toContain('in transit');
    expect(actionButton(root, 'service')?.disabled).toBe(true);
    expect(actionButton(root, 'refit')?.disabled).toBe(true);
    expect(allText(root)).toContain('in transit');
    expect(wiring.fleetPanel.serviceSelected()).toBe(false);
    expect(wiring.fleetPanel.refitSelected()).toBe(false);
    expect(sim.state.ledger).toHaveLength(0);
  });
});
