import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { getOrientation } from '../../src/data/orientation';
import { recordDeliveryIncome, recordRunningCost } from '../../src/sim/economy/ledger';
import { buyVehicle } from '../../src/sim/fleet/actions';
import { findTruckMirror } from '../../src/sim/fleet/state';
import type { VehicleState } from '../../src/sim/fleet/types';
import { buildRouteManagerView } from '../../src/sim/routes/manager';
import {
  applyTemplateToGroupOrders,
  applyTemplateToRoutePlan,
  saveRouteTemplate,
} from '../../src/sim/routes/templates';
import type { Route, RouteGroup, RouteOrder } from '../../src/sim/routes/types';
import { Simulation } from '../../src/sim/simulation';
import type { GameState } from '../../src/sim/types';
import { OrderWiringController } from '../../src/ui/panels/orderWiring';
import { createRouteFinancePanel, formatSignedMoney } from '../../src/ui/panels/routeFinance';
import {
  createRouteTemplatesPanel,
  createRouteTemplatesWiring,
} from '../../src/ui/panels/routeTemplates';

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
}

class FakeElement {
  parentElement: FakeElement | null = null;
  className = '';
  textContent = '';
  title = '';
  type = '';
  disabled = false;
  hidden = false;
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

function allText(root: FakeElement): string {
  let text = root.textContent ?? '';
  for (const child of root.children) text += '\n' + allText(child);
  return text;
}

function byClass(root: FakeElement, className: string): FakeElement[] {
  return allElements(root).filter((node) => node.classList.contains(className));
}

function oneByClass(root: FakeElement, className: string): FakeElement {
  const found = byClass(root, className);
  expect(found.length).toBe(1);
  return found[0];
}

function clickTemplateAction(root: FakeElement, action: string, templateId?: number): void {
  const found = allElements(root).filter(
    (node) =>
      node.dataset.action === action &&
      (templateId === undefined || Number(node.dataset.templateId) === templateId),
  );
  expect(found.length).toBeGreaterThan(0);
  found[0].click();
}

// --- Simulation fixtures ---

function makeSim(): Simulation {
  const sim = Simulation.newGame(31);
  const size = sim.state.mapSize;
  sim.state.money = 50_000_000;
  sim.state.nextId = Math.max(sim.state.nextId, 5000);
  sim.state.roads = new Array<boolean>(size * size).fill(false);
  sim.state.routes = [];
  sim.state.groups = [];
  sim.state.stations = [];
  sim.state.ledger = [];
  sim.state.depots.push({ id: 1, tile: { x: 10, y: 10 }, orientation: 1 });
  const entry = getOrientation(1);
  sim.state.roads[(10 + entry.dy) * size + (10 + entry.dx)] = true;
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

function grainOrders(): RouteOrder[] {
  return [
    {
      id: 11,
      stopId: 701,
      tile: { x: 5, y: 5 },
      load: 'load',
      status: 'active',
      ghostTicks: 0,
      waitTicks: 0,
      cargoId: null,
    },
    {
      id: 12,
      stopId: 702,
      tile: { x: 8, y: 5 },
      load: 'full',
      status: 'active',
      ghostTicks: 0,
      waitTicks: 0,
      cargoId: null,
    },
  ];
}

function singleOrder(id: number, stopId: number, x: number, y: number): RouteOrder {
  return {
    id,
    stopId,
    tile: { x, y },
    load: 'noLoad',
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  };
}

function makeTemplateSim(): Simulation {
  const sim = makeSim();
  addStation(sim, 701, 5, 5);
  addStation(sim, 702, 8, 5);
  const routes: Route[] = [
    { id: 900, name: 'Grain Shuttle', transport: 'truck', orders: grainOrders(), groupId: null },
    {
      id: 901,
      name: 'Local Loop',
      transport: 'truck',
      orders: [singleOrder(21, 701, 5, 5)],
      groupId: null,
    },
    {
      id: 902,
      name: 'Short Hop',
      transport: 'truck',
      orders: [singleOrder(22, 702, 8, 5)],
      groupId: null,
    },
  ];
  sim.state.routes.push(...routes);
  return sim;
}

function findRoute(sim: Simulation, routeId: number): Route {
  const route = sim.state.routes.find((entry) => entry.id === routeId);
  if (!route) throw new Error(`Missing route ${routeId}`);
  return route;
}

describe('UI-061 live route finance and route templates', () => {
  test('live route finance panel shows route profit, load factor and group chain P&L', () => {
    const sim = makeSim();
    addStation(sim, 701, 5, 5);
    addStation(sim, 702, 8, 5);
    const route: Route = {
      id: 900,
      name: 'Grain Shuttle',
      transport: 'truck',
      orders: grainOrders(),
      groupId: 77,
    };
    sim.state.routes.push(route);
    sim.state.groups.push({
      id: 77,
      name: 'Global Chain',
      routeIds: [900],
      vehicleIds: [],
      sharedOrders: null,
      color: null,
    });
    const truck = addTruck(sim);
    truck.routeId = 900;
    truck.currentOrder = 0;
    const game = sim.state as unknown as GameState;
    recordDeliveryIncome(game, { amount: 1200, refId: truck.id, note: 'Grain run' });
    recordRunningCost(game, { amount: 300, refId: truck.id });
    sim.state.groups[0].vehicleIds.push(truck.id);

    const view = buildRouteManagerView({
      day: sim.state.day,
      tickInDay: sim.state.tickInDay,
      vehicles: sim.state.vehicles,
      routes: sim.state.routes,
      groups: sim.state.groups,
      ledger: sim.state.ledger,
    });
    expect(view.routes.length).toBe(1);
    expect(view.routes[0].income).toBe(1200);
    expect(view.routes[0].cost).toBe(300);
    expect(view.routes[0].profit).toBe(900);
    expect(view.groups.length).toBe(1);

    const root = fakeRoot();
    const selected: number[] = [];
    const panel = createRouteFinancePanel({ onSelectRoute: (routeId) => selected.push(routeId) });
    panel.mount(root);
    panel.update(view);

    expect(oneByClass(root, 'route-finance')).toBeDefined();
    expect(oneByClass(root, 'route-profit').textContent).toBe(formatSignedMoney(view.routes[0].profit));
    const text = allText(root);
    expect(text).toContain('Load factor');
    expect(text).toContain(`${view.routes[0].loadPercent}%`);
    expect(text).toContain('Chain P&L by group');
    const groupCard = oneByClass(root, 'route-group-card');
    expect(groupCard.dataset.groupId).toBe('77');
    expect(allText(groupCard)).toContain('Global Chain');
    expect(allText(groupCard)).toContain(`${formatSignedMoney(view.groups[0].profitPerDay)}/day`);

    oneByClass(root, 'route-select').click();
    expect(selected).toEqual([900]);
    panel.unmount();
  });

  test('route panel lists, saves, applies, edits and deletes templates through the live controller', () => {
    const sim = makeTemplateSim();
    const notices: string[] = [];
    const editedRoutes: number[] = [];
    const wiring = new OrderWiringController({
      sim,
      notify: (text, kind) => notices.push(`${kind ?? 'info'}:${text}`),
      onEdited: (routeId) => editedRoutes.push(routeId),
    });

    const saved = wiring.saveRouteAsTemplate(900, 'Grain Express');
    expect(saved.ok).toBe(true);
    expect(saved.templateId).toBe(1);
    const templates = wiring.getTemplates();
    expect(templates.length).toBe(1);
    expect(templates[0].name).toBe('Grain Express');
    expect(templates[0].orders.map((order) => order.stopId)).toEqual([701, 702]);
    expect(templates[0].orders.map((order) => order.load)).toEqual(['load', 'full']);

    // The saved template is independent from the live route.
    findRoute(sim, 900).orders[0].stopId = 555;
    expect(wiring.getTemplates()[0].orders[0].stopId).toBe(701);

    const root = fakeRoot();
    const selection: { routeId: number | null; groupId: number | null } = {
      routeId: 901,
      groupId: null,
    };
    const panelErrors: string[] = [];
    let panel: ReturnType<typeof createRouteTemplatesPanel> | null = null;
    panel = createRouteTemplatesPanel({
      onCreateTemplate: () => {
        if (selection.routeId === null) return;
        const outcome = wiring.saveRouteAsTemplate(selection.routeId);
        if (!outcome.ok) panelErrors.push(outcome.error ?? '');
        panel?.update(wiring.getTemplates());
      },
      onApplyToRoute: (templateId) => {
        if (selection.routeId === null) return;
        const outcome = wiring.applyTemplateToRoute(templateId, selection.routeId);
        if (!outcome.ok) panelErrors.push(outcome.error ?? '');
        panel?.update(wiring.getTemplates());
      },
      onApplyToGroup: (templateId) => {
        if (selection.groupId === null) return;
        const outcome = wiring.applyTemplateToGroup(templateId, selection.groupId);
        if (!outcome.ok) panelErrors.push(outcome.error ?? '');
        panel?.update(wiring.getTemplates());
      },
      onEditTemplate: (templateId) => {
        const outcome = wiring.editTemplate(templateId, { name: 'Fast Grain' });
        if (!outcome.ok) panelErrors.push(outcome.error ?? '');
        panel?.update(wiring.getTemplates());
      },
      onDeleteTemplate: (templateId) => {
        const outcome = wiring.deleteTemplate(templateId);
        if (!outcome.ok) panelErrors.push(outcome.error ?? '');
        panel?.update(wiring.getTemplates());
      },
    });
    panel.mount(root);
    panel.update(wiring.getTemplates());
    expect(allText(root)).toContain('Grain Express');
    expect(byClass(root, 'template-card').length).toBe(1);

    // Apply to route: fresh order ids replace the route's own orders.
    clickTemplateAction(root, 'apply-route', 1);
    const route901 = findRoute(sim, 901);
    expect(route901.orders.map((order) => order.stopId)).toEqual([701, 702]);
    expect(route901.orders.map((order) => order.load)).toEqual(['load', 'full']);
    expect(route901.orders.map((order) => order.id)).not.toContain(11);
    expect(route901.orders[0].id).not.toBe(route901.orders[1].id);
    expect(editedRoutes).toContain(901);

    // Edit template from the panel.
    clickTemplateAction(root, 'edit-template', 1);
    expect(wiring.getTemplates()[0].name).toBe('Fast Grain');
    expect(allText(root)).toContain('Fast Grain');

    // Save the current route as a second template with the default name.
    clickTemplateAction(root, 'create-template');
    expect(wiring.getTemplates().length).toBe(2);
    expect(wiring.getTemplates()[1].name).toBe('Local Loop template');
    expect(allText(root)).toContain('Local Loop template');

    // Group apply fills shared orders; route apply on a sharing route is refused.
    const group: RouteGroup = {
      id: 77,
      name: 'Chain Group',
      routeIds: [901],
      vehicleIds: [],
      sharedOrders: null,
      color: null,
    };
    sim.state.groups.push(group);
    route901.groupId = 77;
    selection.groupId = 77;
    clickTemplateAction(root, 'apply-group', 1);
    expect(group.sharedOrders?.map((order) => order.stopId)).toEqual([701, 702]);
    const refused = wiring.applyTemplateToRoute(1, 901);
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('shared group orders');
    clickTemplateAction(root, 'apply-route', 1);
    expect(panelErrors[panelErrors.length - 1]).toContain('shared group orders');

    // Delete the second template from the panel.
    clickTemplateAction(root, 'delete-template', 2);
    expect(wiring.getTemplates().map((template) => template.name)).toEqual(['Fast Grain']);
    expect(allText(root)).not.toContain('Local Loop template');
    expect(panelErrors.length).toBe(1);
    expect(notices.some((line) => line.includes('Saved route template'))).toBe(true);
    panel.unmount();
  });

  test('group apply replaces shared orders and keeps member vehicle order indexes valid', () => {
    const sim = makeTemplateSim();
    const wiring = new OrderWiringController({ sim });
    const twoStop = wiring.saveRouteAsTemplate(900, 'Two Stop');
    const oneStop = wiring.saveRouteAsTemplate(902, 'One Stop');
    expect(twoStop.ok).toBe(true);
    expect(oneStop.ok).toBe(true);

    const truck = addTruck(sim);
    truck.routeId = 901;
    truck.currentOrder = 0;
    const route901 = findRoute(sim, 901);
    expect(wiring.applyTemplateToRoute(1, 901).ok).toBe(true);
    expect(route901.orders.length).toBe(2);
    truck.currentOrder = 1;

    const group: RouteGroup = {
      id: 77,
      name: 'Chain Group',
      routeIds: [901, 902],
      vehicleIds: [truck.id],
      sharedOrders: null,
      color: null,
    };
    sim.state.groups.push(group);
    route901.groupId = 77;
    findRoute(sim, 902).groupId = 77;

    const applied = wiring.applyTemplateToGroup(2, 77);
    expect(applied.ok).toBe(true);
    expect(group.sharedOrders?.map((order) => order.stopId)).toEqual([702]);
    expect(group.sharedOrders?.length).toBe(1);
    expect(truck.currentOrder).toBe(0);
    expect(group.routeIds).toEqual([901, 902]);
    expect(group.vehicleIds).toEqual([truck.id]);

    // Saving a template from a sharing route uses the group's effective shared orders.
    findRoute(sim, 901).orders = [singleOrder(99, 701, 5, 5)];
    const fromShared = wiring.saveRouteAsTemplate(901, 'Shared Orders');
    expect(fromShared.ok).toBe(true);
    const sharedTemplate = wiring.getTemplates().find((template) => template.name === 'Shared Orders');
    expect(sharedTemplate?.orders.map((order) => order.stopId)).toEqual([702]);

    const unknown = wiring.applyTemplateToGroup(2, 999);
    expect(unknown.ok).toBe(false);
    expect(unknown.error).toContain('Unknown route group');
  });

  test('cross-transport templates are refused from the template panel wiring', () => {
    const sim = makeTemplateSim();
    const notices: Array<{ text: string; kind: string }> = [];
    let refreshes = 0;
    const wiring = new OrderWiringController({ sim });
    sim.state.routes.push({
      id: 905,
      name: 'Bulk Rail',
      transport: 'train',
      orders: [singleOrder(41, 702, 8, 5)],
      groupId: null,
    });
    const railSaved = wiring.saveRouteAsTemplate(905, 'Bulk Rail Template');
    expect(railSaved.ok).toBe(true);
    const selection: { routeId: number | null; groupId: number | null } = {
      routeId: 901,
      groupId: null,
    };
    const callbacks = createRouteTemplatesWiring({
      source: () => wiring,
      selectedRouteId: () => selection.routeId,
      selectedGroupId: () => selection.groupId,
      notify: (text, kind) => notices.push({ text, kind }),
      refresh: () => {
        refreshes++;
      },
    });
    callbacks.onApplyToRoute?.(1);
    expect(notices[notices.length - 1]?.kind).toBe('error');
    expect(notices[notices.length - 1]?.text).toContain('does not match route transport');
    expect(refreshes).toBe(1);
    expect(findRoute(sim, 901).orders.map((order) => order.stopId)).toEqual([701]);

    // Selection checks notify the player and skip the source when nothing is selected.
    selection.routeId = null;
    selection.groupId = null;
    callbacks.onCreateTemplate?.();
    expect(notices[notices.length - 1]?.text).toBe('Select a route to save as a template.');
    callbacks.onApplyToRoute?.(1);
    expect(notices[notices.length - 1]?.text).toBe('Select a route to apply the template to.');
    callbacks.onApplyToGroup?.(1);
    expect(notices[notices.length - 1]?.text).toBe('Select a group to apply the template to.');
    expect(refreshes).toBe(1);
  });

  test('route template wiring actions save, apply, edit, cancel and delete through one host', () => {
    const sim = makeTemplateSim();
    const wiring = new OrderWiringController({ sim });
    expect(wiring.saveRouteAsTemplate(900, 'Grain Express').ok).toBe(true);
    const notices: Array<{ text: string; kind: string }> = [];
    let refreshes = 0;
    const selection: { routeId: number | null; groupId: number | null; prompt: string | null } = {
      routeId: 901,
      groupId: null,
      prompt: 'Prompted Name',
    };
    const callbacks = createRouteTemplatesWiring({
      source: () => wiring,
      selectedRouteId: () => selection.routeId,
      selectedGroupId: () => selection.groupId,
      askTemplateName: () => selection.prompt,
      notify: (text, kind) => notices.push({ text, kind }),
      refresh: () => {
        refreshes++;
      },
    });

    callbacks.onApplyToRoute?.(1);
    expect(findRoute(sim, 901).orders.map((order) => order.stopId)).toEqual([701, 702]);
    expect(refreshes).toBe(1);
    expect(notices.some((entry) => entry.kind === 'error')).toBe(false);

    callbacks.onEditTemplate?.(1);
    expect(wiring.getTemplates()[0].name).toBe('Prompted Name');
    expect(refreshes).toBe(2);

    // A cancelled name prompt changes nothing.
    selection.prompt = null;
    callbacks.onEditTemplate?.(1);
    expect(wiring.getTemplates()[0].name).toBe('Prompted Name');
    expect(refreshes).toBe(2);

    callbacks.onEditTemplate?.(99);
    expect(notices[notices.length - 1]?.text).toBe('Unknown route template.');

    callbacks.onDeleteTemplate?.(1);
    expect(wiring.getTemplates().length).toBe(0);
    expect(refreshes).toBe(3);
    expect(notices.some((entry) => entry.kind === 'error')).toBe(true);
  });

  test('legacy single truck mirror route refuses non-legacy rules but accepts compatible templates', () => {
    const sim = Simulation.newGame(32);
    const size = sim.state.mapSize;
    sim.state.money = 1_000_000;
    sim.state.roads = new Array<boolean>(size * size).fill(false);
    sim.state.roads[20 * size + 20] = true;
    sim.state.stations = [];
    addStation(sim, 701, 5, 5);
    addStation(sim, 702, 7, 8);
    expect(sim.buyTruck(20, 20).ok).toBe(true);
    sim.tick();
    const truck = sim.state.truck;
    expect(truck).not.toBeNull();
    const mirror = findTruckMirror(sim.state);
    expect(mirror).not.toBeNull();
    if (!truck || !mirror || mirror.routeId === null) return;
    const mirrorRoute = findRoute(sim, mirror.routeId);
    sim.state.routes.push(
      { id: 900, name: 'Grain Shuttle', transport: 'truck', orders: grainOrders(), groupId: null },
      {
        id: 906,
        name: 'Wait Route',
        transport: 'truck',
        orders: [
          {
            id: 31,
            stopId: 701,
            tile: { x: 5, y: 5 },
            load: 'wait',
            status: 'active',
            ghostTicks: 0,
            waitTicks: 5,
            cargoId: null,
          },
        ],
        groupId: null,
      },
    );
    const wiring = new OrderWiringController({ sim });
    expect(wiring.saveRouteAsTemplate(906, 'Wait Template').ok).toBe(true);
    expect(wiring.saveRouteAsTemplate(900, 'Grain Express').ok).toBe(true);

    const beforeRoute = JSON.stringify(mirrorRoute.orders);
    const beforeTruck = JSON.stringify(truck.orders);
    const beforeNextId = sim.state.nextId;
    const refused = wiring.applyTemplateToRoute(1, mirrorRoute.id);
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('single truck supports only');
    expect(sim.state.nextId).toBe(beforeNextId);
    expect(JSON.stringify(mirrorRoute.orders)).toBe(beforeRoute);
    expect(JSON.stringify(truck.orders)).toBe(beforeTruck);

    const applied = wiring.applyTemplateToRoute(2, mirrorRoute.id);
    expect(applied.ok).toBe(true);
    expect(mirrorRoute.orders.map((order) => order.stopId)).toEqual([701, 702]);
    expect(mirrorRoute.orders.map((order) => order.load)).toEqual(['load', 'full']);
    expect(truck.orders.map((order) => order.stopId)).toEqual([701, 702]);
    expect(truck.orders.map((order) => order.load)).toEqual(['load', 'full']);
  });

  test('order panel lists templates and offers apply and save actions on the open route', () => {
    const sim = makeTemplateSim();
    const notices: string[] = [];
    const wiring = new OrderWiringController({
      sim,
      notify: (text, kind) => notices.push(`${kind ?? 'info'}:${text}`),
    });
    expect(wiring.saveRouteAsTemplate(900, 'Grain Express').ok).toBe(true);

    const root = fakeRoot();
    wiring.attach(root);
    wiring.setActivePanel('routes');
    expect(wiring.openRoute(901)).toBe(true);
    const section = oneByClass(root, 'order-templates');
    expect(allText(section)).toContain('Route templates (1)');
    expect(allText(section)).toContain('Grain Express');

    oneByClass(root, 'order-template-apply').click();
    expect(findRoute(sim, 901).orders.map((order) => order.stopId)).toEqual([701, 702]);
    expect(allText(oneByClass(root, 'order-templates'))).toContain('Route templates (1)');

    oneByClass(root, 'order-template-save').click();
    expect(wiring.getTemplates().map((template) => template.name)).toEqual([
      'Grain Express',
      'Local Loop template',
    ]);
    expect(byClass(root, 'order-template').length).toBe(2);
    expect(notices.some((line) => line.includes('Applied template Grain Express'))).toBe(true);
    wiring.detach();
  });

  test('template apply helpers copy orders, keep route identity and reject invalid inputs', () => {
    const route: Route = {
      id: 5,
      name: 'Base Route',
      transport: 'truck',
      orders: grainOrders(),
      groupId: null,
    };
    const saved = saveRouteTemplate(route, { id: 1, name: 'Base Template' });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    let nextRouteId = 100;
    const applied = applyTemplateToRoutePlan(
      saved.template,
      { id: 5, name: 'Base Route', transport: 'truck', orders: [], groupId: null },
      { allocateId: () => nextRouteId++ },
    );
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.route.id).toBe(5);
    expect(applied.route.name).toBe('Base Route');
    expect(applied.route.orders.map((order) => order.id)).toEqual([100, 101]);
    applied.route.orders[0].stopId = 999;
    expect(saved.template.orders[0].stopId).toBe(701);

    let nextGroupOrderId = 200;
    const group: RouteGroup = {
      id: 9,
      name: 'Chain Group',
      routeIds: [5],
      vehicleIds: [7],
      sharedOrders: null,
      color: 0x112233,
    };
    const grouped = applyTemplateToGroupOrders(saved.template, group, {
      allocateId: () => nextGroupOrderId++,
    });
    expect(grouped.ok).toBe(true);
    if (!grouped.ok) return;
    expect(grouped.group.sharedOrders?.map((order) => order.id)).toEqual([200, 201]);
    expect(grouped.group.routeIds).toEqual([5]);
    expect(grouped.group.vehicleIds).toEqual([7]);
    expect(grouped.group.color).toBe(0x112233);
    grouped.group.sharedOrders![0].stopId = 777;
    expect(saved.template.orders[0].stopId).toBe(701);

    const railSaved = saveRouteTemplate(
      { id: 6, name: 'Rail Route', transport: 'train', orders: grainOrders(), groupId: null },
      { id: 2, name: 'Rail Template' },
    );
    expect(railSaved.ok).toBe(true);
    if (railSaved.ok) {
      let mismatchCalls = 0;
      const mismatch = applyTemplateToRoutePlan(railSaved.template, route, {
        allocateId: () => {
          mismatchCalls++;
          return 1;
        },
      });
      expect(mismatch.ok).toBe(false);
      if (!mismatch.ok) expect(mismatch.errors[0]).toContain('does not match route transport');
      expect(mismatchCalls).toBe(0);
    }
    expect(applyTemplateToRoutePlan(saved.template, { bogus: true }, { allocateId: () => 1 }).ok).toBe(false);
    expect(
      applyTemplateToRoutePlan(
        saved.template,
        { id: 5, name: 'Base Route', transport: 'truck', orders: [], groupId: null },
        { allocateId: () => 0 },
      ).ok,
    ).toBe(false);
    expect(applyTemplateToGroupOrders(saved.template, {}, { allocateId: () => 1 }).ok).toBe(false);
  });
});
