import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { COSTS } from '../../src/data/costs';
import { getCargoType } from '../../src/data/cargoTypes';
import { INDUSTRY_CHAINS } from '../../src/data/industries';
import { SETTINGS } from '../../src/data/settings';
import { getTruckType } from '../../src/data/truckTypes';
import { formatDate } from '../../src/sim/date';
import { Simulation } from '../../src/sim/simulation';
import { readHudSnapshot, HudPanelGroup, type HudPanel, type HudSnapshot } from '../../src/ui/core/panels';
import { Hud, type HudCallbacks } from '../../src/ui/hud';
import { CursorInfoPanel } from '../../src/ui/panels/cursorInfo';
import { OrdersPanel, ProfitPanel, TruckPanel } from '../../src/ui/panels/ordersPanel';
import { ToastPanel } from '../../src/ui/panels/toast';
import { ToolbarPanel } from '../../src/ui/panels/toolbar';
import { TopBarPanel } from '../../src/ui/panels/topBar';
import { formatMoney } from '../../src/ui/core/widgets';
import type { UiTruckView } from '../../src/ui/seams';
import type { TruckProfit, TruckState } from '../../src/sim/types';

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

class FakeNode {
  parent: FakeElement | null = null;
}

class FakeTextNode extends FakeNode {
  constructor(public textContent: string) {
    super();
  }
}

class FakeElement extends FakeNode {
  id = '';
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: Array<FakeElement | FakeTextNode> = [];
  listeners: Array<{ type: string; fn: (event: FakeEvent) => void }> = [];
  disabled = false;
  title = '';
  type = '';
  offsetWidth = 100;
  offsetHeight = 20;
  blurred = 0;
  readonly classList = new FakeClassList(this);

  constructor(readonly tagName: string) {
    super();
  }

  addEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners.push({ type, fn });
  }

  append(...nodes: Array<FakeElement | FakeTextNode>): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: Array<FakeElement | FakeTextNode>): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    if (nodes.length > 0) this.append(...nodes);
  }

  blur(): void {
    this.blurred++;
  }

  matches(selector: string): boolean {
    if (selector === 'button[data-action]') {
      return this.tagName === 'BUTTON' && this.dataset.action !== undefined;
    }
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    if (selector.startsWith('#')) return this.id === selector.slice(1);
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
    this.dispatch('click');
  }

  private dispatch(type: string): void {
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
}

interface FakeEvent {
  type: string;
  target: FakeElement | null;
  currentTarget: FakeElement | null;
}

class FakeDocument {
  private readonly byId = new Map<string, FakeElement>();

  add(id: string, tag = 'div', className = ''): FakeElement {
    const el = new FakeElement(tag.toUpperCase());
    el.id = id;
    el.className = className;
    this.byId.set(id, el);
    return el;
  }

  getElementById(id: string): FakeElement | null {
    return this.byId.get(id) ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    if (selector === '#speed-controls button') return this.byId.get('speed-controls')?.children as FakeElement[];
    if (selector === '#toolbar button') return this.byId.get('toolbar')?.children as FakeElement[];
    throw new Error(`Unsupported fake selector: ${selector}`);
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase());
  }

  createTextNode(text: string): FakeTextNode {
    return new FakeTextNode(text);
  }
}

interface FakeWindow {
  innerWidth: number;
  innerHeight: number;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

interface FakeDom {
  doc: FakeDocument;
  win: FakeWindow;
  el(id: string): FakeElement;
  speedButtons: FakeElement[];
  toolButtons: FakeElement[];
  timers: Map<number, () => void>;
  clearedTimers: number[];
  buttons(parent: FakeElement): FakeElement[];
}

function makeFakeDom(): FakeDom {
  const doc = new FakeDocument();
  doc.add('money', 'span', 'value');
  doc.add('date', 'span', 'value');
  const speedControls = doc.add('speed-controls');
  const speedButtons: FakeElement[] = [];
  for (const speed of [0, 1, 2, 4]) {
    const button = doc.add(`speed-${speed}`, 'button');
    button.dataset.speed = String(speed);
    speedControls.append(button);
    speedButtons.push(button);
  }
  doc.add('btn-save', 'button');
  doc.add('btn-load', 'button');
  const toolbar = doc.add('toolbar', 'nav', 'panel');
  const toolButtons: FakeElement[] = [];
  for (const tool of ['view', 'road', 'bulldoze', 'depot', 'station', 'buytruck', 'orders']) {
    const button = doc.add(`tool-${tool}`, 'button');
    button.dataset.tool = tool;
    toolbar.append(button);
    toolButtons.push(button);
  }
  doc.add('road-panel', 'section', 'panel hidden');
  doc.add('road-mode-build', 'button');
  doc.add('road-mode-remove', 'button');
  doc.add('road-hint', 'p');
  doc.add('chains-list');
  doc.add('road-cost', 'span');
  doc.add('depot-cost', 'span');
  doc.add('station-cost', 'span');
  doc.add('truck-cost', 'span');
  doc.add('truck-empty');
  doc.add('truck-info', 'div', 'hidden');
  doc.add('truck-name', 'span');
  doc.add('truck-status', 'span');
  doc.add('truck-cargo', 'span');
  doc.add('truck-alert', 'div', 'alert hidden');
  doc.add('profit-panel', 'section', 'panel hidden');
  doc.add('profit-income', 'span');
  doc.add('profit-running', 'span');
  doc.add('profit-invested', 'span');
  doc.add('profit-payback', 'span');
  doc.add('orders-panel', 'section', 'panel hidden');
  doc.add('orders-empty', 'p');
  doc.add('orders-list', 'div');
  doc.add('btn-order-add', 'button');
  doc.add('btn-orders-clear', 'button');
  doc.add('cursor-info', 'div', 'hidden');
  doc.add('toast', 'div');

  const timers = new Map<number, () => void>();
  const clearedTimers: number[] = [];
  let nextTimer = 1;
  const win: FakeWindow = {
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout(fn: () => void) {
      const id = nextTimer++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout(id: number) {
      clearedTimers.push(id);
      timers.delete(id);
    },
  };

  return {
    doc,
    win,
    el: (id) => doc.getElementById(id)!,
    speedButtons,
    toolButtons,
    timers,
    clearedTimers,
    buttons: (parent) => parent.children.filter((child): child is FakeElement => child instanceof FakeElement),
  };
}

let activeDom: FakeDom | null = null;
let previousDocument: unknown;
let previousWindow: unknown;

beforeEach(() => {
  activeDom = makeFakeDom();
  previousDocument = (globalThis as { document?: unknown }).document;
  previousWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { document?: unknown }).document = activeDom.doc;
  (globalThis as { window?: unknown }).window = activeDom.win;
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = previousDocument;
  (globalThis as { window?: unknown }).window = previousWindow;
  activeDom = null;
});

interface CallbackRecord {
  cb: HudCallbacks;
  readonly tools: string[];
  readonly speeds: number[];
  readonly saves: number;
  readonly loads: number;
  readonly roadModes: string[];
  readonly orderAdds: number;
  readonly orderRemoves: number[];
  readonly orderMoves: Array<[number, number]>;
  readonly orderLoads: number[];
  readonly orderClears: number;
}

function callbacks(): CallbackRecord {
  const state = {
    tools: [] as string[],
    speeds: [] as number[],
    saves: 0,
    loads: 0,
    roadModes: [] as string[],
    orderAdds: 0,
    orderRemoves: [] as number[],
    orderMoves: [] as Array<[number, number]>,
    orderLoads: [] as number[],
    orderClears: 0,
  };
  const cb: HudCallbacks = {
    onTool: (tool) => state.tools.push(tool),
    onSpeed: (speed) => state.speeds.push(speed),
    onSave: () => {
      state.saves++;
    },
    onLoad: () => {
      state.loads++;
    },
    onRoadMode: (mode) => state.roadModes.push(mode),
    onOrderAdd: () => {
      state.orderAdds++;
    },
    onOrderRemove: (index) => state.orderRemoves.push(index),
    onOrderMove: (index, dir) => state.orderMoves.push([index, dir]),
    onOrderLoad: (index) => state.orderLoads.push(index),
    onOrdersClear: () => {
      state.orderClears++;
    },
  };
  return {
    cb,
    get tools() {
      return state.tools;
    },
    get speeds() {
      return state.speeds;
    },
    get saves() {
      return state.saves;
    },
    get loads() {
      return state.loads;
    },
    get roadModes() {
      return state.roadModes;
    },
    get orderAdds() {
      return state.orderAdds;
    },
    get orderRemoves() {
      return state.orderRemoves;
    },
    get orderMoves() {
      return state.orderMoves;
    },
    get orderLoads() {
      return state.orderLoads;
    },
    get orderClears() {
      return state.orderClears;
    },
  };
}

function makeOrder(overrides: Partial<UiTruckView['orders'][number]> = {}): UiTruckView['orders'][number] {
  return {
    id: 9,
    stopId: 3,
    tile: { x: 4, y: 5 },
    load: 'full',
    status: 'active',
    ghostTicks: 0,
    label: 'Mill stop',
    detail: 'Grain drop',
    ...overrides,
  };
}

function makeTruck(overrides: Partial<UiTruckView> = {}): UiTruckView {
  return {
    id: 5,
    name: 'Truck 1',
    typeId: 'small_truck',
    tile: { x: 1, y: 2 },
    status: 'driving',
    cargo: { typeId: 'grain', amount: 4 },
    currentOrder: 0,
    orderCount: 1,
    alert: null,
    trips: 1,
    incomeTotal: 500,
    runningCostTotal: 20,
    orders: [makeOrder()],
    ...overrides,
  };
}

const baseProfit: TruckProfit = {
  trips: 1,
  incomePerTrip: 500,
  incomePerMinute: 10,
  runningCostPerMinute: 1,
  netPerMinute: 9,
  investedTotal: 1000,
  paybackMinutes: 50,
  paidBack: false,
};

function makeSnapshot(overrides: Partial<HudSnapshot> = {}): HudSnapshot {
  return Object.freeze({
    seed: 99,
    mapSize: 8,
    day: 3,
    tickInDay: 40,
    money: 1234,
    buildSpend: 500,
    roadVersion: 2,
    structureVersion: 3,
    graphVersion: 4,
    company: { id: 1, name: 'Test Co', cash: 1234, debt: 0, stats: {} },
    truck: null,
    profit: null,
    counts: { industries: 0, depots: 0, stations: 0, towns: 0, vehicles: 0, routes: 0 },
    truckDwellReason: null,
    ...overrides,
  });
}

function fullTruckState(): TruckState {
  return {
    id: 5,
    name: 'Truck 1',
    typeId: 'small_truck',
    tile: { x: 1, y: 2 },
    lastDir: { dx: 1, dy: 0 },
    orders: [{ id: 9, stopId: 3, tile: { x: 4, y: 5 }, load: 'full', status: 'active', ghostTicks: 0 }],
    currentOrder: 0,
    path: [],
    pathIndex: 0,
    progress: 0,
    status: 'dwelling',
    dwellTicks: 5,
    dwellReason: 'fullLoad',
    cargo: { typeId: 'grain', amount: 4 },
    tripDistance: 0,
    tripTicks: 0,
    alert: null,
    ticksActive: 10,
    trips: 1,
    incomeTotal: 500,
    runningCostTotal: 20,
  };
}

describe('UI-001 split HUD panels', () => {
  test('Hud composes separate panels with one shared update contract', () => {
    const dom = activeDom!;
    const { cb } = callbacks();
    const hud = new Hud(cb);
    expect(hud.panelIds()).toEqual([
      'topBar',
      'toolbar',
      'truck',
      'profit',
      'orders',
      'cursorInfo',
      'toast',
    ]);

    // The facade has no DOM logic; each panel module opts into HudPanel.
    const facade = read('../../src/ui/hud.ts');
    expect(facade).not.toMatch(/getElementById|querySelector|document\./);
    expect(facade).toContain("from './core/hud'");
    expect(facade).toContain("from './core/panels'");
    const core = read('../../src/ui/core/hud.ts');
    for (const panel of ['topBar', 'toolbar', 'ordersPanel', 'cursorInfo', 'toast']) {
      expect(core).toContain(`/panels/${panel}`);
    }
    for (const file of ['topBar', 'toolbar', 'ordersPanel', 'cursorInfo', 'toast']) {
      const source = read(`../../src/ui/panels/${file}.ts`);
      expect(source).toMatch(/import type \{[^}]*HudPanel[^}]*\} from '\.\.\/core\/panels'/);
      expect(source).toContain('implements HudPanel');
    }
    expect(read('../../src/ui/panels/topBar.ts')).toContain('update(snapshot: HudSnapshot)');
    expect(read('../../src/ui/panels/toolbar.ts')).toContain('update(snapshot: HudSnapshot)');
    expect(read('../../src/ui/panels/ordersPanel.ts')).toContain('update(snapshot: HudSnapshot)');

    // The facade keeps the old exports used by main.ts.
    expect(formatMoney(1234.4)).toBe('$1,234');
    expect(formatMoney(-50)).toBe('-$50');
    expect(dom.el('road-cost').textContent).toBe(formatMoney(COSTS.roadPerTile));
    expect(dom.el('truck-cost').textContent).toBe(
      formatMoney(getTruckType(SETTINGS.defaultTruckTypeId).purchaseCost),
    );
    expect(dom.el('chains-list').children.length).toBe(INDUSTRY_CHAINS.length);
  });

  test('HudPanelGroup rejects duplicate or empty ids and forwards every update', () => {
    const seen: string[] = [];
    const snapshot = makeSnapshot();
    const group = new HudPanelGroup([
      { id: 'a', update: (state) => seen.push(`a:${state.day}`) },
      { id: 'events' },
      { id: 'b', update: (state) => seen.push(`b:${state.money}`) },
    ]);
    expect(group.ids()).toEqual(['a', 'events', 'b']);
    group.update(snapshot);
    expect(seen).toEqual(['a:3', 'b:1234']);
    expect(() => group.add({ id: 'a' })).toThrow('HUD panel already registered: a.');
    expect(() => group.add({ id: '' })).toThrow('non-empty id');
    const contracts = [
      new TopBarPanel(callbacks().cb),
      new ToolbarPanel(callbacks().cb),
      new TruckPanel(),
      new ProfitPanel(),
      new OrdersPanel(callbacks().cb),
      new CursorInfoPanel(),
      new ToastPanel(),
    ];
    expect(contracts.map((panel) => panel.id)).toEqual([
      'topBar',
      'toolbar',
      'truck',
      'profit',
      'orders',
      'cursorInfo',
      'toast',
    ]);
    for (const panel of contracts) expect(typeof panel).toBe('object');
  });

  test('readHudSnapshot keeps the seam frozen and preserves the truck dwell reason', () => {
    const real = Simulation.newGame(1);
    const empty = readHudSnapshot(real);
    expect(Object.isFrozen(empty)).toBe(true);
    expect(empty.truck).toBeNull();
    expect(empty.truckDwellReason).toBeNull();

    const truck = fullTruckState();
    const fakeSim = {
      state: {
        seed: 99,
        mapSize: 8,
        day: 3,
        tickInDay: 40,
        money: 1234,
        buildSpend: 500,
        company: { id: 1, name: 'Test Co', cash: 1234, debt: 0, stats: {} },
        truck,
        vehicles: [],
        routes: [],
        industries: [],
        depots: [],
        stations: [],
        towns: [],
      },
      roadVersion: 2,
      structureVersion: 3,
      graphVersion: 4,
      describeOrder: () => ({ label: 'Mill stop', detail: 'Grain drop' }),
      getTruckProfit: () => baseProfit,
    } as unknown as Simulation;
    const snapshot = readHudSnapshot(fakeSim);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(snapshot.truckDwellReason).toBe('fullLoad');
    expect(snapshot.truck?.name).toBe('Truck 1');
    expect(snapshot.profit?.netPerMinute).toBe(9);
    expect(snapshot.structureVersion).toBe(3);
  });

  test('top bar and toolbar keep click, state and shortcut-driven behavior', () => {
    const dom = activeDom!;
    const rec = callbacks();
    const hud = new Hud(rec.cb);

    const speed2 = dom.speedButtons.find((b) => b.dataset.speed === '2')!;
    speed2.click();
    expect(rec.speeds).toEqual([2]);
    expect(speed2.blurred).toBe(1);
    hud.setSpeed(2);
    expect(dom.speedButtons.filter((b) => b.classList.contains('active')).map((b) => b.dataset.speed)).toEqual([
      '2',
    ]);

    dom.el('btn-save').click();
    dom.el('btn-load').click();
    expect(rec.saves).toBe(1);
    expect(rec.loads).toBe(1);
    expect(dom.el('btn-save').blurred).toBe(1);
    expect(dom.el('btn-load').blurred).toBe(1);
    hud.setLoadAvailable(false);
    expect(dom.el('btn-load').disabled).toBe(true);
    hud.setLoadAvailable(true);
    expect(dom.el('btn-load').disabled).toBe(false);

    const roadButton = dom.toolButtons.find((b) => b.dataset.tool === 'road')!;
    roadButton.click();
    expect(rec.tools).toEqual(['road']);
    expect(roadButton.blurred).toBe(1);
    hud.setTool('orders');
    expect(dom.toolButtons.filter((b) => b.classList.contains('active')).map((b) => b.dataset.tool)).toEqual([
      'orders',
    ]);

    hud.setRoadPanel(true);
    expect(dom.el('road-panel').classList.contains('hidden')).toBe(false);
    hud.setRoadMode('remove');
    expect(dom.el('road-mode-remove').classList.contains('active')).toBe(true);
    expect(dom.el('road-mode-build').classList.contains('active')).toBe(false);
    expect(dom.el('road-hint').textContent).toContain('Click or drag along existing road');
    dom.el('road-mode-build').click();
    expect(rec.roadModes).toEqual(['build']);
    expect(dom.el('road-mode-build').blurred).toBe(1);
    hud.setRoadMode('build');
    expect(dom.el('road-hint').textContent).toContain('Click a start tile');
    hud.setRoadPanel(false);
    expect(dom.el('road-panel').classList.contains('hidden')).toBe(true);

    const sim = Simulation.newGame(1);
    hud.update(sim);
    expect(dom.el('money').textContent).toBe(formatMoney(sim.state.money));
    expect(dom.el('date').textContent).toBe(formatDate(sim.state.day, SETTINGS.startYear));
    expect(dom.toolButtons.find((b) => b.dataset.tool === 'buytruck')?.disabled).toBe(false);
    expect(dom.toolButtons.find((b) => b.dataset.tool === 'orders')?.disabled).toBe(true);

    // Simulate a truck through a snapshot to check toolbar disabling.
    new ToolbarPanel(rec.cb).update(makeSnapshot({ truck: makeTruck() }));
    expect(dom.toolButtons.find((b) => b.dataset.tool === 'buytruck')?.disabled).toBe(true);
    expect(dom.toolButtons.find((b) => b.dataset.tool === 'orders')?.disabled).toBe(false);
  });

  test('truck and profit panels show live values, cargo, profit and alert text', () => {
    const dom = activeDom!;
    const truckPanel = new TruckPanel();
    const profitPanel = new ProfitPanel();
    const capacity = getTruckType('small_truck').capacity;
    const cargoName = getCargoType('grain').name;

    truckPanel.update(makeSnapshot());
    expect(dom.el('truck-empty').classList.contains('hidden')).toBe(false);
    expect(dom.el('truck-info').classList.contains('hidden')).toBe(true);
    profitPanel.update(makeSnapshot());
    expect(dom.el('profit-panel').classList.contains('hidden')).toBe(true);

    const truck = makeTruck({ status: 'dwelling', alert: 'Waiting for full load' });
    truckPanel.update(makeSnapshot({ truck, truckDwellReason: 'fullLoad', profit: baseProfit }));
    expect(dom.el('truck-empty').classList.contains('hidden')).toBe(true);
    expect(dom.el('truck-info').classList.contains('hidden')).toBe(false);
    expect(dom.el('truck-name').textContent).toBe('Truck 1 (Small Truck)');
    expect(dom.el('truck-status').textContent).toBe(`Waiting for full load (4/${capacity})`);
    expect(dom.el('truck-cargo').textContent).toBe(`4 / ${capacity} ${cargoName}`);
    expect(dom.el('truck-alert').textContent).toBe('Waiting for full load');
    expect(dom.el('truck-alert').classList.contains('hidden')).toBe(false);

    truckPanel.update(makeSnapshot({ truck, truckDwellReason: 'dwell' }));
    expect(dom.el('truck-status').textContent).toBe('At stop');
    truckPanel.update(
      makeSnapshot({ truck: makeTruck({ status: 'driving', currentOrder: 2, cargo: null, alert: null }) }),
    );
    expect(dom.el('truck-status').textContent).toBe('Driving to order 3');
    expect(dom.el('truck-cargo').textContent).toBe(`0 / ${capacity}`);
    expect(dom.el('truck-alert').classList.contains('hidden')).toBe(true);
    truckPanel.update(makeSnapshot({ truck: makeTruck({ status: 'driving', currentOrder: -1 }) }));
    expect(dom.el('truck-status').textContent).toBe('Driving');
    truckPanel.update(makeSnapshot({ truck: makeTruck({ status: 'waitingForRoute' }) }));
    expect(dom.el('truck-status').textContent).toBe('Waiting for route');
    truckPanel.update(makeSnapshot({ truck: makeTruck({ status: 'idle', orders: [] }) }));
    expect(dom.el('truck-status').textContent).toBe('No orders');
    truckPanel.update(makeSnapshot({ truck: makeTruck({ status: 'idle' }) }));
    expect(dom.el('truck-status').textContent).toBe('Idle');
    truckPanel.update(makeSnapshot());

    profitPanel.update(makeSnapshot({ truck: makeTruck(), profit: baseProfit }));
    expect(dom.el('profit-panel').classList.contains('hidden')).toBe(false);
    expect(dom.el('profit-income').textContent).toBe('$500 avg (1 trip)');
    expect(dom.el('profit-running').textContent).toBe('$1/min');
    expect(dom.el('profit-invested').textContent).toBe('$1,000');
    expect(dom.el('profit-payback').textContent).toBe('50.0 min');

    profitPanel.update(
      makeSnapshot({
        truck: makeTruck(),
        profit: { ...baseProfit, trips: 2, incomePerTrip: null, paidBack: true },
      }),
    );
    expect(dom.el('profit-income').textContent).toBe('—');
    expect(dom.el('profit-payback').textContent).toBe('Paid back');

    profitPanel.update(
      makeSnapshot({
        truck: makeTruck(),
        profit: { ...baseProfit, paybackMinutes: null, paidBack: false },
      }),
    );
    expect(dom.el('profit-payback').textContent).toBe('—');
  });

  test('orders panel renders cached rows and sends every order action with the row index', () => {
    const dom = activeDom!;
    const rec = callbacks();
    const panel = new OrdersPanel(rec.cb);
    const orders = [
      makeOrder({ id: 9, label: 'Mill stop', detail: 'Grain drop', load: 'full' }),
      makeOrder({
        id: 10,
        stopId: 4,
        tile: { x: 7, y: 8 },
        load: 'load',
        status: 'ghost',
        ghostTicks: 25,
        label: 'Farm stop',
        detail: '',
      }),
      makeOrder({ id: 11, stopId: 5, load: 'load', status: 'invalid', label: 'Old stop', detail: '' }),
    ];
    const truck = makeTruck({ orders, orderCount: orders.length });
    const snapshot = makeSnapshot({ truck, structureVersion: 3, graphVersion: 4 });
    panel.update(makeSnapshot());
    expect(dom.el('orders-panel').classList.contains('hidden')).toBe(true);

    panel.update(snapshot);
    expect(dom.el('orders-panel').classList.contains('hidden')).toBe(false);
    expect(dom.el('orders-empty').classList.contains('hidden')).toBe(true);
    const rows = dom.el('orders-list').children.filter((c): c is FakeElement => c instanceof FakeElement);
    expect(rows.length).toBe(3);
    expect(rows[0].classList.contains('current')).toBe(true);
    expect(rows[0].dataset.index).toBe('0');
    expect(rows[1].classList.contains('ghost')).toBe(true);
    expect((rows[1].children[1] as FakeElement).classList.contains('hidden')).toBe(true);
    expect(rows[2].classList.contains('invalid')).toBe(true);
    const row0Actions = rows[0].children[2] as FakeElement;
    const loadButton = dom.buttons(row0Actions)[0];
    expect(loadButton.classList.contains('full')).toBe(true);
    expect(loadButton.textContent).toBe('Full load');
    expect(dom.buttons(row0Actions)[1].disabled).toBe(true);
    expect(dom.buttons(row0Actions)[2].disabled).toBe(false);
    const row1Actions = rows[1].children[2] as FakeElement;
    expect(dom.buttons(row1Actions)[0].textContent).toBe('Load if available');
    expect(dom.buttons(row1Actions)[1].disabled).toBe(false);
    expect(dom.buttons(row1Actions)[2].disabled).toBe(false);
    const row2Actions = rows[2].children[2] as FakeElement;
    expect(dom.buttons(row2Actions)[2].disabled).toBe(true);

    loadButton.click();
    expect(rec.orderLoads).toEqual([0]);
    expect(loadButton.blurred).toBe(1);
    dom.buttons(row0Actions)[2].click();
    expect(rec.orderMoves).toEqual([[0, 1]]);
    dom.buttons(row1Actions)[1].click();
    expect(rec.orderMoves).toEqual([
      [0, 1],
      [1, -1],
    ]);
    dom.buttons(row1Actions)[3].click();
    expect(rec.orderRemoves).toEqual([1]);
    dom.el('btn-order-add').click();
    dom.el('btn-orders-clear').click();
    expect(rec.orderAdds).toBe(1);
    expect(rec.orderClears).toBe(1);

    // Same signature keeps the existing row nodes; a structure change rebuilds them.
    const rowBefore = rows[0];
    panel.update(snapshot);
    expect(dom.el('orders-list').children[0]).toBe(rowBefore);
    panel.update(makeSnapshot({ truck, structureVersion: 4, graphVersion: 4 }));
    expect(dom.el('orders-list').children[0]).not.toBe(rowBefore);
    panel.update(makeSnapshot());
    expect(dom.el('orders-panel').classList.contains('hidden')).toBe(true);
  });

  test('cursor info clamps to the viewport and toast shows, dedupes and collapses', () => {
    const dom = activeDom!;
    const cursor = new CursorInfoPanel();
    cursor.showCursorInfo('Tile 4, 5', 10, 20);
    expect(dom.el('cursor-info').textContent).toBe('Tile 4, 5');
    expect(dom.el('cursor-info').classList.contains('hidden')).toBe(false);
    expect(dom.el('cursor-info').style.left).toBe('24px');
    expect(dom.el('cursor-info').style.top).toBe('34px');

    dom.win.innerWidth = 500;
    dom.win.innerHeight = 400;
    cursor.showCursorInfo('Edge', 450, 390);
    expect(dom.el('cursor-info').style.left).toBe('392px');
    expect(dom.el('cursor-info').style.top).toBe('372px');
    cursor.hideCursorInfo();
    expect(dom.el('cursor-info').classList.contains('hidden')).toBe(true);

    const toast = new ToastPanel();
    toast.toast('Game saved.', 'info');
    expect(dom.el('toast').textContent).toBe('Game saved.');
    expect(dom.el('toast').classList.contains('visible')).toBe(true);
    expect(dom.el('toast').classList.contains('error')).toBe(false);
    expect(dom.timers.size).toBe(1);
    const firstId = [...dom.timers.keys()][0];

    // The same text inside 900 ms does not reset the toast.
    toast.toast('Game saved.', 'info');
    expect(dom.timers.size).toBe(1);

    toast.toast('Cannot build here.', 'error');
    expect(dom.el('toast').textContent).toBe('Cannot build here.');
    expect(dom.el('toast').classList.contains('error')).toBe(true);
    expect(dom.clearedTimers).toEqual([firstId]);
    expect(dom.timers.size).toBe(1);
    const secondTimer = [...dom.timers.values()][0];
    secondTimer();
    expect(dom.el('toast').classList.contains('visible')).toBe(false);
  });

  test('main.ts keeps all keyboard shortcuts and HUD hookups after the split', () => {
    const main = readMainWithWiring();
    for (const token of [
      "case 'Space':",
      "case 'Digit1':",
      "case 'Digit2':",
      "case 'Digit3':",
      "case 'Digit4':",
      "case 'Digit5':",
      "case 'Digit6':",
      "case 'Digit7':",
      "case 'KeyI':",
      "case 'KeyR':",
      "case 'KeyB':",
      "case 'KeyM':",
      "case 'Escape':",
    ]) {
      expect(main).toContain(token);
    }
    for (const call of [
      'hud.setSpeed(speed);',
      'hud.setTool(tool);',
      'hud.setRoadPanel(tool',
      'hud.setRoadMode(roadMode);',
      'hud.setLoadAvailable(hasSave());',
      'hud.showCursorInfo(',
      'hud.hideCursorInfo();',
      'hud.toast(',
      'hud.update(sim);',
    ]) {
      expect(main).toContain(call);
    }
  });
});
