import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { validateRouteGroup } from '../../../src/sim/routes/groups';
import { validateRoutePlan } from '../../../src/sim/routes/plans';
import {
  applyRouteTemplate,
  applyTemplateToGroup,
  copyRouteTemplate,
  editRouteTemplate,
  editTemplateInList,
  isValidRouteTemplate,
  matchesConsistRecipe,
  saveGroupTemplate,
  saveRouteTemplate,
  validateRouteTemplate,
  type RouteTemplate,
  type TemplateConsistRecipe,
} from '../../../src/sim/routes/templates';
import type { Route, RouteGroup, RouteOrder } from '../../../src/sim/routes/types';
import {
  RouteTemplatesPanel,
  createRouteTemplatesPanel,
  formatTemplateConsist,
  formatTemplateHints,
  formatTemplateStops,
} from '../../../src/ui/panels/routeTemplates';

function order(
  id: number,
  stopId: number,
  load: RouteOrder['load'],
  extra: Partial<RouteOrder> = {},
): RouteOrder {
  return {
    id,
    stopId,
    tile: { x: stopId, y: 2 },
    load,
    status: 'active',
    ghostTicks: 0,
    waitTicks: load === 'wait' ? 5 : 0,
    cargoId: load === 'load' || load === 'transfer' ? null : null,
    ...extra,
  };
}

const truckRoute: Route = {
  id: 10,
  name: 'Grain Shuttle',
  transport: 'truck',
  groupId: null,
  orders: [
    order(1, 101, 'full'),
    order(2, 102, 'load', { cargoId: 'grain' }),
    order(3, 103, 'wait', { waitTicks: 12 }),
  ],
};

const trainRoute: Route = {
  id: 20,
  name: 'Bulk Rail',
  transport: 'train',
  groupId: null,
  orders: [order(4, 201, 'full'), order(5, 202, 'transfer', { cargoId: 'grain' })],
};

const sharedOrders: RouteOrder[] = [
  order(6, 301, 'skip'),
  order(7, 302, 'noLoad'),
];

const group: RouteGroup = {
  id: 30,
  name: 'Chain Group',
  routeIds: [10, 20],
  vehicleIds: [1, 2],
  sharedOrders: sharedOrders.map((entry) => ({ ...entry, tile: { ...entry.tile } })),
  color: 0x336699,
};

// --- Minimal fake DOM for the route templates panel ---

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

function byClass(root: FakeElement, className: string): FakeElement[] {
  return allElements(root).filter((node) => node.classList.contains(className));
}

function byAction(root: FakeElement, action: string, templateId?: number): FakeElement[] {
  return allElements(root).filter(
    (node) =>
      node.dataset.action === action &&
      (templateId === undefined || Number(node.dataset.templateId) === templateId),
  );
}

describe('FLT-006 route templates', () => {
  test('saves a route as a template with stops, load rules, transport kind and hints', () => {
    const result = saveRouteTemplate(truckRoute, {
      id: 1,
      name: 'Grain Shuttle Template',
      vehicleClassHints: ['box', 'tipper'],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const template = result.template;
    expect(validateRouteTemplate(template).ok).toBe(true);
    expect(template.id).toBe(1);
    expect(template.name).toBe('Grain Shuttle Template');
    expect(template.transport).toBe('truck');
    expect(template.vehicleClassHints).toEqual(['box', 'tipper']);
    expect(template.consistRecipe).toBeNull();
    expect(template.orders).toEqual([
      { stopId: 101, tile: { x: 101, y: 2 }, load: 'full', waitTicks: 0, cargoId: null },
      { stopId: 102, tile: { x: 102, y: 2 }, load: 'load', waitTicks: 0, cargoId: 'grain' },
      { stopId: 103, tile: { x: 103, y: 2 }, load: 'wait', waitTicks: 12, cargoId: null },
    ]);

    // Independent copies, JSON-serializable and template orders leave out live status/id.
    expect('status' in template.orders[0]).toBe(false);
    expect('id' in template.orders[0]).toBe(false);
    const copy = copyRouteTemplate(template);
    expect(copy).toEqual(template);
    expect(copy).not.toBe(template);
    copy.orders[0].tile.x = 999;
    copy.vehicleClassHints.push('reefer');
    expect(template.orders[0].tile.x).toBe(101);
    expect(template.vehicleClassHints).toEqual(['box', 'tipper']);
    expect(JSON.parse(JSON.stringify(template))).toEqual(template);
  });

  test('includes transport kind and train consist recipe in templates', () => {
    const recipe: TemplateConsistRecipe = {
      typeId: 'freight_hauler',
      wagonTypeIds: ['open_wagon', 'open_wagon', 'van_wagon'],
    };
    const result = saveRouteTemplate(trainRoute, {
      id: 2,
      name: 'Bulk Train Template',
      consistRecipe: recipe,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const template = result.template;
    expect(template.transport).toBe('train');
    expect(template.consistRecipe).toEqual(recipe);
    // The class hint defaults to the lead type's vehicle class.
    expect(template.vehicleClassHints).toEqual(['freight']);
    expect(isValidRouteTemplate(template)).toBe(true);
    expect(
      matchesConsistRecipe(template.consistRecipe, [
        { typeId: 'freight_hauler' },
        { typeId: 'open_wagon' },
        { typeId: 'open_wagon' },
        { typeId: 'van_wagon' },
      ]),
    ).toBe(true);
    expect(
      matchesConsistRecipe(template.consistRecipe, [
        { typeId: 'freight_hauler' },
        { typeId: 'open_wagon' },
      ]),
    ).toBe(false);
    expect(matchesConsistRecipe(template.consistRecipe, [{ typeId: 'yard_shunter' }])).toBe(false);
    expect(matchesConsistRecipe(null, [{ typeId: 'small_truck' }])).toBe(false);

    // Plane and boat templates keep their transport kind and class hints.
    const planeRoute: Route = {
      id: 21,
      name: 'Air Mail',
      transport: 'plane',
      groupId: null,
      orders: [order(8, 401, 'load', { cargoId: 'mail' })],
    };
    const plane = saveRouteTemplate(planeRoute, {
      id: 3,
      name: 'Air Mail Template',
      vehicleClassHints: ['feeder'],
    });
    expect(plane.ok).toBe(true);
    if (plane.ok) {
      expect(plane.template.transport).toBe('plane');
      expect(plane.template.vehicleClassHints).toEqual(['feeder']);
      expect(plane.template.consistRecipe).toBeNull();
    }
    const boatRoute: Route = {
      id: 22,
      name: 'Harbour Run',
      transport: 'boat',
      groupId: null,
      orders: [order(9, 501, 'noLoad')],
    };
    const boat = saveRouteTemplate(boatRoute, {
      id: 4,
      name: 'Harbour Template',
      vehicleClassHints: ['barge'],
    });
    expect(boat.ok).toBe(true);
    if (boat.ok) expect(boat.template.transport).toBe('boat');
  });

  test('saves group shared orders as a template and rejects groups without shared orders', () => {
    const saved = saveGroupTemplate(group, 'truck', {
      id: 5,
      name: 'Group Shared Template',
      vehicleClassHints: ['van'],
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.template.transport).toBe('truck');
    expect(saved.template.orders.map((o) => o.stopId)).toEqual([301, 302]);
    expect(saved.template.orders.map((o) => o.load)).toEqual(['skip', 'noLoad']);

    const noShared: RouteGroup = { ...group, id: 31, sharedOrders: null };
    const failed = saveGroupTemplate(noShared, 'truck', { id: 6, name: 'No Shared' });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.errors.join(' ')).toContain('shared orders');

    const badTransport = saveGroupTemplate(group, 'rocket' as unknown as 'truck', {
      id: 7,
      name: 'Bad Transport',
    });
    expect(badTransport.ok).toBe(false);
  });

  test('applies a template to new routes and groups with fresh order ids', () => {
    const saved = saveRouteTemplate(truckRoute, {
      id: 1,
      name: 'Shuttle Template',
      vehicleClassHints: ['box'],
    });
    if (!saved.ok) throw new Error('template failed');
    const template = saved.template;

    let nextId = 500;
    const applied = applyRouteTemplate(template, {
      id: 77,
      name: 'New Shuttle',
      groupId: null,
      allocateId: () => nextId++,
    });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.route.id).toBe(77);
    expect(applied.route.name).toBe('New Shuttle');
    expect(applied.route.transport).toBe('truck');
    expect(validateRoutePlan(applied.route).ok).toBe(true);
    expect(applied.route.orders.map((o) => o.id)).toEqual([500, 501, 502]);
    expect(applied.route.orders.map((o) => o.stopId)).toEqual([101, 102, 103]);
    expect(applied.route.orders.map((o) => o.load)).toEqual(['full', 'load', 'wait']);
    expect(applied.route.orders[1].cargoId).toBe('grain');
    expect(applied.route.orders[2].waitTicks).toBe(12);
    expect(applied.route.orders.every((o) => o.status === 'active' && o.ghostTicks === 0)).toBe(true);
    // The template keeps its own order data.
    expect(template.orders.length).toBe(3);
    expect('id' in template.orders[0]).toBe(false);

    // Apply to a new group fills sharedOrders with fresh ids.
    let groupNext = 900;
    const appliedGroup = applyTemplateToGroup(template, {
      id: 88,
      name: 'New Group',
      routeIds: [10],
      vehicleIds: [1],
      color: 0x112233,
      allocateId: () => groupNext++,
    });
    expect(appliedGroup.ok).toBe(true);
    if (!appliedGroup.ok) return;
    expect(appliedGroup.group.id).toBe(88);
    expect(appliedGroup.group.name).toBe('New Group');
    expect(appliedGroup.group.routeIds).toEqual([10]);
    expect(appliedGroup.group.vehicleIds).toEqual([1]);
    expect(appliedGroup.group.color).toBe(0x112233);
    expect(appliedGroup.group.sharedOrders).not.toBeNull();
    expect(appliedGroup.group.sharedOrders?.map((o) => o.id)).toEqual([900, 901, 902]);
    expect(validateRouteGroup(appliedGroup.group).ok).toBe(true);

    // FLT-015: a group can hold routes of different transport kinds. A truck template's
    // shared orders work in a group whose member routes are truck and train routes.
    let mixedNext = 950;
    const mixed = applyTemplateToGroup(template, {
      id: 89,
      name: 'Truck + Train Chain',
      routeIds: [truckRoute.id, trainRoute.id],
      vehicleIds: [1, 2, 3],
      allocateId: () => mixedNext++,
    });
    expect(mixed.ok).toBe(true);
    if (!mixed.ok) return;
    expect(mixed.group.routeIds).toEqual([truckRoute.id, trainRoute.id]);
    expect(validateRouteGroup(mixed.group).ok).toBe(true);
    expect(mixed.group.sharedOrders?.map((o) => o.stopId)).toEqual([101, 102, 103]);
    expect(mixed.group.sharedOrders?.every((o) => o.status === 'active')).toBe(true);

    // Group options are validated.
    const badColor = applyTemplateToGroup(template, {
      id: 90,
      name: 'Bad Color',
      color: -1,
      allocateId: () => 1,
    });
    expect(badColor.ok).toBe(false);
    const badNames = applyRouteTemplate(template, {
      id: 91,
      name: '',
      allocateId: () => 1,
    });
    expect(badNames.ok).toBe(false);
  });

  test('rejects bad templates, missing allocators and repeated order ids', () => {
    const saved = saveRouteTemplate(truckRoute, { id: 1, name: 'Valid' });
    if (!saved.ok) throw new Error('template failed');
    const template = saved.template;

    expect(validateRouteTemplate(null).ok).toBe(false);
    expect(validateRouteTemplate({ ...template, id: 0 }).ok).toBe(false);
    expect(validateRouteTemplate({ ...template, name: '   ' }).ok).toBe(false);
    expect(validateRouteTemplate({ ...template, name: 'x'.repeat(81) }).ok).toBe(false);
    expect(validateRouteTemplate({ ...template, transport: 'rocket' }).ok).toBe(false);
    expect(validateRouteTemplate({ ...template, orders: 'nope' }).ok).toBe(false);
    expect(
      validateRouteTemplate({
        ...template,
        orders: [{ ...template.orders[0], load: 'bogus' }],
      }).ok,
    ).toBe(false);
    expect(
      validateRouteTemplate({
        ...template,
        orders: [{ ...template.orders[0], extra: 1 }],
      }).ok,
    ).toBe(false);
    expect(validateRouteTemplate({ ...template, vehicleClassHints: ['plane_turbo'] }).ok).toBe(false);
    expect(validateRouteTemplate({ ...template, vehicleClassHints: ['box', 'box'] }).ok).toBe(false);
    expect(validateRouteTemplate({ ...template, vehicleClassHints: ['box'] }).ok).toBe(true);
    expect(validateRouteTemplate({ ...template, unknownField: true }).ok).toBe(false);
    expect(
      validateRouteTemplate({
        ...template,
        consistRecipe: { typeId: 'no_such_type', wagonTypeIds: [] },
      }).ok,
    ).toBe(false);
    expect(
      validateRouteTemplate({
        ...template,
        consistRecipe: { typeId: 'freight_hauler', wagonTypeIds: [] },
      }).ok,
    ).toBe(false);
    expect(
      validateRouteTemplate({
        ...template,
        transport: 'train',
        vehicleClassHints: ['freight'],
        consistRecipe: { typeId: 'freight_hauler', wagonTypeIds: ['open_wagon'] },
      }).ok,
    ).toBe(true);
    expect(
      validateRouteTemplate({
        ...template,
        transport: 'train',
        vehicleClassHints: ['freight'],
        consistRecipe: { typeId: 'open_wagon', wagonTypeIds: [] },
      }).ok,
    ).toBe(false);
    expect(
      validateRouteTemplate({
        ...template,
        transport: 'train',
        vehicleClassHints: ['freight'],
        consistRecipe: { typeId: 'freight_hauler', wagonTypeIds: ['small_truck'] },
      }).ok,
    ).toBe(false);
    expect(
      validateRouteTemplate({
        ...template,
        transport: 'truck',
        vehicleClassHints: ['box'],
        consistRecipe: { typeId: 'small_truck', wagonTypeIds: ['open_wagon'] },
      }).ok,
    ).toBe(false);
    expect(
      validateRouteTemplate({
        ...template,
        transport: 'truck',
        vehicleClassHints: ['box'],
        consistRecipe: { typeId: 'small_truck', wagonTypeIds: [] },
      }).ok,
    ).toBe(true);

    // Save rejects invalid source routes and options.
    expect(saveRouteTemplate({ ...truckRoute, name: '' }, { id: 1, name: 'x' }).ok).toBe(false);
    expect(saveRouteTemplate(truckRoute, { id: 0, name: 'x' }).ok).toBe(false);

    // Apply rejects a bad allocator and repeated ids.
    const missingAllocator = applyRouteTemplate(template, {
      id: 92,
      name: 'No Allocator',
      allocateId: undefined as unknown as () => number,
    });
    expect(missingAllocator.ok).toBe(false);
    const repeated = applyRouteTemplate(template, {
      id: 93,
      name: 'Repeated Ids',
      allocateId: () => 7,
    });
    expect(repeated.ok).toBe(false);
    if (!repeated.ok) expect(repeated.errors.join(' ')).toContain('repeated');
    const badAllocator = applyTemplateToGroup(template, {
      id: 94,
      name: 'Bad Allocate',
      allocateId: () => 0,
    });
    expect(badAllocator.ok).toBe(false);
    const badTemplate = applyRouteTemplate({ ...template, transport: 'rocket' }, {
      id: 95,
      name: 'Bad Template',
      allocateId: () => 1,
    });
    expect(badTemplate.ok).toBe(false);
  });

  test('edits templates without changing the input and validates the merged result', () => {
    const saved = saveRouteTemplate(truckRoute, {
      id: 1,
      name: 'Original',
      vehicleClassHints: ['box'],
    });
    if (!saved.ok) throw new Error('template failed');
    const template = saved.template;

    const edited = editRouteTemplate(template, {
      name: 'Edited',
      vehicleClassHints: ['box', 'reefer'],
      orders: [
        { stopId: 104, tile: { x: 104, y: 4 }, load: 'full', waitTicks: 0, cargoId: null },
      ],
    });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.template.name).toBe('Edited');
    expect(edited.template.vehicleClassHints).toEqual(['box', 'reefer']);
    expect(edited.template.orders.length).toBe(1);
    expect(edited.template.orders[0].stopId).toBe(104);
    // Original stays unchanged.
    expect(template.name).toBe('Original');
    expect(template.orders.length).toBe(3);
    expect(template.vehicleClassHints).toEqual(['box']);

    const trainEdited = editRouteTemplate(template, {
      transport: 'train',
      vehicleClassHints: ['freight'],
      consistRecipe: { typeId: 'freight_hauler', wagonTypeIds: ['open_wagon'] },
    });
    expect(trainEdited.ok).toBe(true);
    if (trainEdited.ok) expect(trainEdited.template.transport).toBe('train');

    // A patch that breaks validation fails and names the problem.
    const badHint = editRouteTemplate(template, { vehicleClassHints: ['wagon'] });
    expect(badHint.ok).toBe(false);
    if (!badHint.ok) expect(badHint.errors.join(' ')).toContain('not a truck vehicle class');
    const badRecipe = editRouteTemplate(template, {
      consistRecipe: { typeId: 'no_such_type', wagonTypeIds: [] },
    });
    expect(badRecipe.ok).toBe(false);
    expect(editRouteTemplate(template, {}).ok).toBe(false);
    expect(editRouteTemplate(template, { id: 2 }).ok).toBe(false);
    expect(editRouteTemplate({ ...template, name: '' }, { name: 'ok' }).ok).toBe(false);

    // Edit by id in a list.
    const savedTrain = saveRouteTemplate(trainRoute, { id: 2, name: 'Train' });
    if (!savedTrain.ok) throw new Error('train template failed');
    const list: RouteTemplate[] = [template, savedTrain.template];
    const listEdited = editTemplateInList(list, 2, { name: 'Train Edited' });
    expect(listEdited.ok).toBe(true);
    if (listEdited.ok) expect(listEdited.template.name).toBe('Train Edited');
    const missing = editTemplateInList(list, 999, { name: 'Missing' });
    expect(missing.ok).toBe(false);
  });

  test('panel renders templates, stops, hints and consist and calls callbacks', () => {
    const truckTemplate = saveRouteTemplate(truckRoute, {
      id: 1,
      name: 'Truck Template',
      vehicleClassHints: ['box'],
    });
    const trainTemplate = saveRouteTemplate(trainRoute, {
      id: 2,
      name: 'Train Template',
      consistRecipe: { typeId: 'freight_hauler', wagonTypeIds: ['open_wagon', 'van_wagon'] },
    });
    if (!truckTemplate.ok || !trainTemplate.ok) throw new Error('template failed');
    const templates = [truckTemplate.template, trainTemplate.template];

    expect(formatTemplateConsist(null)).toBe('Any vehicle');
    expect(formatTemplateConsist({ typeId: 'freight_hauler', wagonTypeIds: ['open_wagon'] })).toBe(
      'freight_hauler + open_wagon',
    );
    expect(formatTemplateHints([])).toBe('No class hint');
    expect(formatTemplateHints(['box', 'reefer'])).toBe('box, reefer');
    expect(formatTemplateStops(templates[0])).toContain('Stop 101');
    expect(formatTemplateStops(templates[0])).toContain('Full load');
    expect(formatTemplateStops(templates[0])).toContain('Wait 12t');
    expect(formatTemplateStops(templates[0])).toContain('(grain)');
    expect(formatTemplateStops({ ...templates[0], orders: [] })).toBe('No stops');

    const calls: string[] = [];
    const selected: number[] = [];
    const panel: RouteTemplatesPanel = createRouteTemplatesPanel({
      onSelectTemplate: (id) => selected.push(id),
      onCreateTemplate: () => calls.push('create'),
      onApplyToRoute: (id) => calls.push(`apply-route:${id}`),
      onApplyToGroup: (id) => calls.push(`apply-group:${id}`),
      onEditTemplate: (id) => calls.push(`edit:${id}`),
      onDeleteTemplate: (id) => calls.push(`delete:${id}`),
    });
    expect(panel.id).toBe('routeTemplates');
    const root = fakeRoot();
    panel.mount(root);
    expect(panel.getRenderCount()).toBe(0);

    // Empty state before the first update.
    expect(byClass(root, 'route-templates').length).toBe(0);
    panel.update(templates);
    expect(panel.getRenderCount()).toBe(1);
    expect(byClass(root, 'route-templates').length).toBe(1);
    expect(byClass(root, 'template-card').length).toBe(2);
    expect(byClass(root, 'route-templates-summary')[0].textContent).toBe('2 templates');
    const cards = byClass(root, 'template-card');
    expect(cards[0].dataset.templateId).toBe('1');
    expect(cards[1].dataset.templateId).toBe('2');
    expect(byClass(cards[0], 'template-transport')[0].textContent).toBe('Truck');
    expect(byClass(cards[0], 'template-title')[0].textContent).toContain('Truck Template');
    expect(byClass(cards[0], 'template-stops')[0].textContent).toContain('Stop 102');
    expect(byClass(cards[0], 'template-meta')[0].textContent).toBe(
      'Classes: box · Consist: Any vehicle',
    );
    expect(byClass(cards[1], 'template-meta')[0].textContent).toBe(
      'Classes: freight · Consist: freight_hauler + open_wagon, van_wagon',
    );

    // Same signature skips a re-render; a changed list renders again.
    panel.update(templates.map((template) => copyRouteTemplate(template)));
    expect(panel.getRenderCount()).toBe(1);
    panel.update(templates.slice(0, 1));
    expect(panel.getRenderCount()).toBe(2);
    expect(byClass(root, 'template-card').length).toBe(1);
    panel.update(templates);
    expect(panel.getRenderCount()).toBe(3);

    byAction(root, 'create-template')[0].click();
    expect(calls).toEqual(['create']);

    // Selecting a template toggles the selected class and fires the callback once.
    const title = byClass(root, 'template-title')[0];
    title.click();
    expect(panel.getSelectedTemplateId()).toBe(1);
    expect(selected).toEqual([1]);
    expect(byClass(root, 'template-card')[0].classList.contains('selected')).toBe(true);
    expect(panel.selectTemplate(1)).toBe(true);
    expect(selected).toEqual([1]);
    title.click();
    expect(selected).toEqual([1, 1]);
    expect(panel.selectTemplate(999)).toBe(false);
    expect(panel.selectTemplate(null)).toBe(true);
    expect(panel.getSelectedTemplateId()).toBeNull();
    expect(byClass(root, 'template-card')[0].classList.contains('selected')).toBe(false);

    byAction(root, 'apply-route', 1)[0].click();
    byAction(root, 'apply-group', 2)[0].click();
    byAction(root, 'edit-template', 1)[0].click();
    byAction(root, 'delete-template', 2)[0].click();
    expect(calls).toEqual([
      'create',
      'apply-route:1',
      'apply-group:2',
      'edit:1',
      'delete:2',
    ]);

    // Bad update throws; unmount clears the root and detaches listeners.
    expect(() => panel.update(null as unknown as RouteTemplate[])).toThrow(TypeError);
    panel.unmount();
    expect(root.children.length).toBe(0);
    expect(panel.getRenderCount()).toBe(3);

    // Empty template list shows the empty message.
    const emptyRoot = fakeRoot();
    const emptyPanel = new RouteTemplatesPanel();
    emptyPanel.mount(emptyRoot);
    emptyPanel.update([]);
    expect(byClass(emptyRoot, 'route-templates-empty')[0].textContent).toBe(
      'No saved route templates.',
    );
    expect(byClass(emptyRoot, 'route-templates-summary')[0].textContent).toBe('0 templates');
    expect(() => emptyPanel.mount(null as unknown as HTMLElement)).toThrow(TypeError);
  });

  test('source purity: templates module has no Three.js or DOM imports', () => {
    const source = require('node:fs').readFileSync(
      require('node:path').join(process.cwd(), 'src/sim/routes/templates.ts'),
      'utf8',
    ) as string;
    expect(source).not.toContain('three');
    expect(source).not.toContain('document.');
    expect(source).not.toContain('window.');
  });
});
