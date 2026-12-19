import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { addVehicle } from '../../src/sim/fleet/state';
import { Simulation } from '../../src/sim/simulation';
import type { TileCoord } from '../../src/sim/types';
import {
  MAP_MODES,
  MAP_MODE_INFO,
  MapModesPanel,
  buildMapModeView,
  collectMapModeNetwork,
  createMapModesPanel,
  isMapMode,
  mapModeForOverlay,
  nextMapMode,
  overlayForMapMode,
} from '../../src/ui/panels/mapModes';
import {
  MinimapController,
  buildMinimapView,
  createMinimapController,
} from '../../src/ui/panels/minimap';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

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

interface DrawOp {
  op: string;
  color: string | undefined;
  args: number[];
}

class FakeContext2D {
  fillStyle = '';
  strokeStyle = '';
  lineWidth = 0;
  ops: DrawOp[] = [];
  clearRect(...args: number[]): void {
    this.ops.push({ op: 'clearRect', color: undefined, args });
  }
  fillRect(...args: number[]): void {
    this.ops.push({ op: 'fillRect', color: this.fillStyle, args });
  }
  strokeRect(...args: number[]): void {
    this.ops.push({ op: 'strokeRect', color: this.strokeStyle, args });
  }
  beginPath(): void {
    this.ops.push({ op: 'beginPath', color: undefined, args: [] });
  }
  arc(...args: number[]): void {
    this.ops.push({ op: 'arc', color: this.fillStyle || this.strokeStyle, args });
  }
  fill(): void {
    this.ops.push({ op: 'fill', color: this.fillStyle, args: [] });
  }
  stroke(): void {
    this.ops.push({ op: 'stroke', color: this.strokeStyle, args: [] });
  }
  save(): void {}
  restore(): void {}
}

class FakeElement {
  parent: FakeElement | null = null;
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes: Record<string, string> = {};
  title = '';
  type = '';
  width = 0;
  height = 0;
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: (event: unknown) => void }> = [];
  readonly classList = new FakeClassList(this);
  readonly ctx = new FakeContext2D();

  constructor(readonly tagName: string) {}

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  getContext(kind: string): FakeContext2D | null {
    return this.tagName === 'CANVAS' && kind === '2d' ? this.ctx : null;
  }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: this.width || 160, height: this.height || 160 };
  }
  addEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.push({ type, fn });
  }
  removeEventListener(type: string, fn: (event: unknown) => void): void {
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
  click(event: Record<string, unknown> = {}): void {
    if (this.disabled) return;
    const payload = { type: 'click', target: this, ...event };
    for (const listener of [...this.listeners]) {
      if (listener.type === 'click') listener.fn(payload);
    }
  }
  private fire(type: string, event: Record<string, unknown>): void {
    const payload = { type, target: this, ...event };
    let node: FakeElement | null = this;
    while (node) {
      for (const listener of [...node.listeners]) {
        if (listener.type === type) listener.fn(payload);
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

function walk(node: FakeElement, visit: (el: FakeElement) => void): void {
  visit(node);
  for (const child of node.children) walk(child, visit);
}

function nodes(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement[] {
  const found: FakeElement[] = [];
  walk(root, (el) => {
    if (predicate(el)) found.push(el);
  });
  return found;
}

function allText(root: FakeElement): string {
  let text = root.textContent ?? '';
  for (const child of root.children) text += '\n' + allText(child);
  return text;
}

function order(id: number, x: number, y: number, stopId = id) {
  return {
    id,
    stopId,
    tile: { x, y },
    load: 'load' as const,
    status: 'active' as const,
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  };
}

function addRoute(
  sim: Simulation,
  id: number,
  name: string,
  transport: 'truck' | 'train' | 'plane' | 'boat',
  points: Array<[number, number]>,
  groupId: number | null = null,
): void {
  sim.state.routes.push({
    id,
    name,
    transport,
    orders: points.map(([x, y], index) => order(id * 100 + index + 1, x, y)),
    groupId,
  });
}

function setupNetworkSim(): Simulation {
  const sim = Simulation.newGame(31);
  sim.state.nextId = Math.max(sim.state.nextId, 500);
  sim.state.routes = [];
  sim.state.groups = [];
  sim.state.stations = [];
  addRoute(sim, 1, 'Truck Line', 'truck', [[4, 4], [10, 4]]);
  addRoute(sim, 2, 'Rail Line', 'train', [[10, 10], [20, 10]]);
  addRoute(sim, 3, 'Water Line', 'boat', [[30, 30], [30, 40]]);
  addRoute(sim, 4, 'Air Line', 'plane', [[50, 50], [60, 60]]);
  const anyState = sim.state as unknown as Record<string, unknown>;
  sim.state.stations.push({
    id: 1,
    tile: { x: 10, y: 10 },
    orientation: 0,
    industryId: null,
    waiting: 0,
  });
  anyState.railStations = {
    version: 1,
    stations: [{ id: 2, name: 'Central Station', tile: { x: 11, y: 10 } }],
  };
  anyState.docks = {
    version: 1,
    docks: [{ id: 3, name: 'Harbor Dock', tile: { x: 10, y: 11 } }],
  };
  anyState.airports = {
    version: 1,
    airports: [{ id: 4, name: 'City Airport', tile: { x: 11, y: 11 } }],
  };
  return sim;
}

function setupMinimapSim(): Simulation {
  const sim = Simulation.newGame(32);
  const size = sim.state.mapSize;
  sim.state.nextId = Math.max(sim.state.nextId, 500);
  sim.state.roads = new Array<boolean>(size * size).fill(false);
  for (const [x, y] of [
    [10, 10],
    [11, 10],
    [12, 10],
    [20, 20],
  ] as Array<[number, number]>) {
    sim.state.roads[y * size + x] = true;
  }
  sim.state.towns = [
    {
      id: 101,
      name: 'Test Town',
      kind: 'village' as never,
      tile: { x: 30, y: 30 },
      buildings: [],
    },
  ];
  sim.state.industries = [
    {
      id: 201,
      typeId: 'farm',
      tile: { x: 40, y: 40 },
      rotation: 0,
      tiles: [{ x: 40, y: 40 }],
      stock: 0,
      inputStock: 0,
    },
  ];
  const truck = addVehicle(
    sim.fleet,
    {
      name: 'Alert Truck',
      transport: 'truck',
      typeId: 'small_truck',
      routeId: null,
      tile: { x: 12, y: 10 },
      status: 'idle',
    },
    () => sim.state.nextId++,
  );
  truck.alert = 'Stuck waiting for route.';
  const train = addVehicle(
    sim.fleet,
    {
      name: 'Fast Train',
      transport: 'train',
      typeId: 'small_truck' as never,
      routeId: null,
      tile: { x: 50, y: 50 },
      status: 'idle',
    },
    () => sim.state.nextId++,
  );
  train.alert = null;
  return sim;
}

describe('UI-008 map modes', () => {
  test('exposes normal, flow, catchment and route modes mapped to overlay modes', () => {
    expect(MAP_MODES).toEqual(['normal', 'flow', 'catchment', 'route']);
    for (const mode of MAP_MODES) {
      const info = MAP_MODE_INFO[mode];
      expect(info.mode).toBe(mode);
      expect(info.label.length).toBeGreaterThan(0);
      expect(info.description.length).toBeGreaterThan(0);
      expect(overlayForMapMode(mode)).toBe(info.overlay);
    }
    expect(overlayForMapMode('normal')).toBe('none');
    expect(overlayForMapMode('flow')).toBe('flow');
    expect(overlayForMapMode('catchment')).toBe('catchment');
    expect(overlayForMapMode('route')).toBe('routes');
    expect(mapModeForOverlay('none')).toBe('normal');
    expect(mapModeForOverlay('flow')).toBe('flow');
    expect(mapModeForOverlay('catchment')).toBe('catchment');
    expect(mapModeForOverlay('routes')).toBe('route');
    expect(mapModeForOverlay('all')).toBe('route');
    expect(mapModeForOverlay('bogus')).toBe('normal');
    expect(nextMapMode('normal')).toBe('flow');
    expect(nextMapMode('flow')).toBe('catchment');
    expect(nextMapMode('catchment')).toBe('route');
    expect(nextMapMode('route')).toBe('normal');
    expect(isMapMode('route')).toBe(true);
    expect(isMapMode('traffic')).toBe(false);
  });

  test('collects truck, rail, water and air routes plus multimodal hubs', () => {
    const sim = setupNetworkSim();
    const network = collectMapModeNetwork(sim);
    expect(network.truckRoutes).toBe(1);
    expect(network.railRoutes).toBe(1);
    expect(network.waterRoutes).toBe(1);
    expect(network.airRoutes).toBe(1);
    expect(network.routes.length).toBe(4);
    const rail = network.routes.find((line) => line.transport === 'train');
    expect(rail?.name).toBe('Rail Line');
    expect(rail?.points).toEqual([
      { x: 10, y: 10 },
      { x: 20, y: 10 },
    ]);
    expect(rail?.segments.length).toBe(1);
    expect(rail?.closed).toBe(true);
    expect(rail?.color).toBe(0xa855f7);
    const water = network.routes.find((line) => line.transport === 'boat');
    expect(water?.segments.length).toBe(1);
    const air = network.routes.find((line) => line.transport === 'plane');
    expect(air?.segments.length).toBe(1);

    // Nearby truck, rail, dock and airport stops form one multimodal hub.
    expect(network.hubs.length).toBeGreaterThanOrEqual(1);
    const hub = network.hubs[0];
    expect(hub?.kinds).toContain('truck_stop');
    expect(hub?.kinds).toContain('rail_station');
    expect(hub?.kinds).toContain('dock');
    expect(hub?.kinds).toContain('airport');
    expect(hub?.name).toContain('Central Station');
    expect(hub?.name).toContain('Harbor Dock');
    expect(hub?.name).toContain('City Airport');
    const view = buildMapModeView('route', sim);
    expect(view.mode).toBe('route');
    expect(view.overlay).toBe('routes');
    expect(view.summary).toContain('Rail routes 1');
    expect(view.summary).toContain('Water routes 1');
    expect(view.summary).toContain('Air routes 1');
    expect(view.summary).toContain('Hubs 1');
  });

  test('map-mode stops and hubs exclude boatyards and hangars but keep real docks and airports', () => {
    const sim = Simulation.newGame(34);
    sim.state.routes = [];
    sim.state.groups = [];
    sim.state.stations = [];
    const anyState = sim.state as unknown as Record<string, unknown>;
    // Hub 1: a truck stop next to a real dock and airport, plus a boatyard and hangar beside
    // them. Hub 2: real cargo/deep docks and regional/international airports near a truck stop.
    // The rail halts near the isolated boatyard and hangar must not form hubs with them.
    sim.state.stations.push(
      { id: 1, tile: { x: 10, y: 10 }, orientation: 0, industryId: null, waiting: 0 },
      { id: 2, tile: { x: 50, y: 11 }, orientation: 0, industryId: null, waiting: 0 },
    );
    anyState.railStations = {
      version: 1,
      stations: [
        { id: 7, name: 'West Halt', tile: { x: 30, y: 30 } },
        { id: 9, name: 'East Halt', tile: { x: 40, y: 40 } },
      ],
    };
    anyState.docks = {
      version: 1,
      docks: [
        { id: 3, kind: 'river_dock', name: 'Harbor Dock', tile: { x: 10, y: 11 } },
        { id: 5, kind: 'boatyard', name: 'Boat Yard', tile: { x: 11, y: 11 } },
        { id: 8, kind: 'boatyard', name: 'Rail Yard', tile: { x: 31, y: 31 } },
        { id: 21, kind: 'cargo_harbour', name: 'Cargo Harbour', tile: { x: 50, y: 10 } },
        { id: 23, kind: 'deep_port', name: 'Deep Port', tile: { x: 50, y: 12 } },
      ],
    };
    anyState.airports = {
      version: 1,
      airports: [
        { id: 4, kind: 'airstrip', name: 'City Airport', tile: { x: 11, y: 11 } },
        { id: 6, kind: 'hangar', name: 'Main Hangar', tile: { x: 12, y: 11 } },
        { id: 10, kind: 'hangar', name: 'Rail Hangar', tile: { x: 41, y: 41 } },
        { id: 22, kind: 'regional', name: 'Regional Field', tile: { x: 51, y: 10 } },
        { id: 24, kind: 'international', name: 'International Field', tile: { x: 51, y: 12 } },
      ],
    };

    const network = collectMapModeNetwork(sim);
    expect(network.hubs.length).toBe(2);

    const first = network.hubs.find((hub) => hub.stopIds.includes(1));
    expect(first).toBeDefined();
    expect(first?.stopIds).toEqual([1, 200_003, 300_004]);
    expect(first?.stopIds).not.toContain(200_005);
    expect(first?.stopIds).not.toContain(300_006);
    expect(first?.name).not.toContain('Boat Yard');
    expect(first?.name).not.toContain('Main Hangar');

    const second = network.hubs.find((hub) => hub.stopIds.includes(2));
    expect(second).toBeDefined();
    expect(second?.stopIds).toEqual([2, 200_021, 200_023, 300_022, 300_024]);

    // Boatyards and hangars never join a hub, so the rail halts stay single-kind groups.
    for (const hub of network.hubs) {
      expect(hub.stopIds).not.toContain(200_008);
      expect(hub.stopIds).not.toContain(300_010);
      expect(hub.stopIds).not.toContain(100_007);
      expect(hub.stopIds).not.toContain(100_009);
    }
  });

  test('panel switches modes, notifies the overlay host and shows rail water air routes and hubs', () => {
    const sim = setupNetworkSim();
    const modeCalls: Array<[string, string]> = [];
    const overlayCalls: string[] = [];
    const panel = createMapModesPanel({
      mode: 'normal',
      onMode: (mode, overlay) => modeCalls.push([mode, overlay]),
      setOverlayMode: (overlay) => overlayCalls.push(overlay),
    });
    expect(panel).toBeInstanceOf(MapModesPanel);
    const root = fakeEl();
    panel.mount(root as unknown as HTMLElement);
    panel.update(sim);
    const buttons = nodes(root, (el) => el.classList.contains('map-mode-btn'));
    expect(buttons.map((button) => button.dataset.mapMode)).toEqual([
      'normal',
      'flow',
      'catchment',
      'route',
    ]);
    expect(panel.getMode()).toBe('normal');
    expect(panel.getOverlayMode()).toBe('none');
    expect(panel.getView()?.summary).toContain('Hubs 1');
    expect(allText(root)).toContain('Rail routes: 1');
    expect(allText(root)).toContain('Water routes: 1');
    expect(allText(root)).toContain('Air routes: 1');
    expect(allText(root)).toContain('Hubs: 1');
    const routeItems = nodes(root, (el) => el.classList.contains('map-mode-route'));
    expect(routeItems.map((item) => item.dataset.transport).sort()).toEqual(['boat', 'plane', 'train']);
    expect(allText(root)).toContain('Rail route: Rail Line');
    expect(allText(root)).toContain('Water route: Water Line');
    expect(allText(root)).toContain('Air route: Air Line');
    const hubItems = nodes(root, (el) => el.classList.contains('map-mode-hub'));
    expect(hubItems.length).toBeGreaterThanOrEqual(1);
    expect(allText(root)).toContain('Hub:');
    expect(allText(root)).toContain('Central Station');

    const flowButton = buttons.find((button) => button.dataset.mapMode === 'flow') as FakeElement;
    flowButton.click();
    expect(panel.getMode()).toBe('flow');
    expect(panel.getOverlayMode()).toBe('flow');
    expect(overlayCalls).toEqual(['flow']);
    expect(modeCalls).toEqual([['flow', 'flow']]);
    expect(flowButton.classList.contains('active')).toBe(true);
    expect(allText(root)).toContain('Flow:');

    expect(panel.setMode('catchment')).toBe(true);
    expect(overlayCalls).toEqual(['flow', 'catchment']);
    expect(panel.setMode('nope' as never)).toBe(false);
    expect(panel.getMode()).toBe('catchment');

    // Overlay changes from the live hotkey sync back without calling the host again.
    expect(panel.syncFromOverlay('routes')).toBe('route');
    expect(panel.getMode()).toBe('route');
    expect(panel.getOverlayMode()).toBe('routes');
    expect(overlayCalls).toEqual(['flow', 'catchment']);
    expect(panel.cycleMode()).toBe('normal');
    expect(overlayCalls).toEqual(['flow', 'catchment', 'none']);

    panel.unmount();
    expect(root.children.length).toBe(0);
  });
});

describe('UI-008 minimap', () => {
  test('view shows roads, towns, industries, trucks, other vehicles and alerts', () => {
    const sim = setupMinimapSim();
    const view = buildMinimapView({
      sim,
      viewport: { center: { x: 12, y: 10 }, spanTiles: 20 },
    });
    expect(view.counts.roads).toBe(4);
    expect(view.roads).toContainEqual({ x: 10, y: 10 });
    expect(view.roads).toContainEqual({ x: 20, y: 20 });
    expect(view.counts.towns).toBe(1);
    expect(view.towns[0]?.name).toBe('Test Town');
    expect(view.counts.industries).toBe(1);
    expect(view.industries[0]?.typeId).toBe('farm');
    expect(view.counts.vehicles).toBe(2);
    expect(view.counts.trucks).toBe(1);
    expect(view.counts.alerts).toBe(1);
    expect(view.alerts[0]?.message).toBe('Stuck waiting for route.');
    expect(view.alerts[0]?.vehicleId).toBe(view.vehicles.find((v) => v.name === 'Alert Truck')?.id);
    const kinds = new Set(view.markers.map((marker) => marker.kind));
    expect(kinds.has('town')).toBe(true);
    expect(kinds.has('industry')).toBe(true);
    expect(kinds.has('truck')).toBe(true);
    expect(kinds.has('vehicle')).toBe(true);
    expect(kinds.has('alert')).toBe(true);
    const alertMarker = view.markers.find((marker) => marker.kind === 'alert');
    expect(alertMarker?.tile).toEqual({ x: 12, y: 10 });
    expect(alertMarker?.color).toBe('#ff4d4d');
    expect(view.viewport).not.toBeNull();
    expect(view.viewport?.width).toBeGreaterThan(0);
    expect(view.viewport?.width).toBeLessThanOrEqual(sim.state.mapSize);
    const townMarker = view.markers.find((marker) => marker.kind === 'town');
    expect(townMarker?.label).toBe('Test Town');
  });

  test('large 256x256 maps sample roads so the minimap stays readable', () => {
    const size = 256;
    const roads = new Array<boolean>(size * size).fill(false);
    for (let y = 0; y < size; y += 2) {
      for (let x = 0; x < size; x++) roads[y * size + x] = true;
    }
    const sim = {
      state: {
        mapSize: size,
        roads,
        towns: [],
        industries: [],
        vehicles: [],
      },
      fleet: { vehicles: [] },
    } as unknown as Simulation;
    const view = buildMinimapView({ sim });
    expect(view.mapSize).toBe(256);
    expect(view.roadCount).toBe(size * (size / 2));
    expect(view.roadsSampled).toBe(true);
    expect(view.roads.length).toBeLessThanOrEqual(8000);
    expect(view.roads.length).toBeGreaterThan(0);
    for (const tile of view.roads.slice(0, 20)) {
      expect(tile.x).toBeGreaterThanOrEqual(0);
      expect(tile.x).toBeLessThan(256);
      expect(tile.y).toBeGreaterThanOrEqual(0);
      expect(tile.y).toBeLessThan(256);
    }
  });

  test('controller draws layers on the canvas, shows legend/alerts and navigates by click', () => {
    const sim = setupMinimapSim();
    const nav: TileCoord[] = [];
    const controller = createMinimapController({
      canvasSize: 160,
      onNavigate: (tile) => nav.push(tile),
    });
    expect(controller).toBeInstanceOf(MinimapController);
    const root = fakeEl();
    controller.mount(root as unknown as HTMLElement);
    controller.update({
      sim,
      viewport: { center: { x: 12, y: 10 }, spanTiles: 20 },
    });
    const view = controller.getView();
    expect(view?.counts.alerts).toBe(1);

    const canvas = controller.getCanvas() as unknown as FakeElement;
    expect(canvas).not.toBeNull();
    expect(canvas.width).toBe(160);
    expect(canvas.height).toBe(160);
    const ops = canvas.ctx.ops;
    const fillColors = new Set(ops.filter((op) => op.op === 'fillRect').map((op) => op.color));
    expect(fillColors.has('#8b98a5')).toBe(true);
    expect(fillColors.has('#f4d35e')).toBe(true);
    expect(fillColors.has('#15221a')).toBe(true);
    expect(ops.some((op) => op.op === 'arc' && op.color === '#f28c28')).toBe(true);
    expect(ops.some((op) => op.op === 'arc' && op.color === '#4ade80')).toBe(true);
    expect(ops.some((op) => op.op === 'arc' && op.color === '#60a5fa')).toBe(true);
    expect(ops.some((op) => op.op === 'stroke' && op.color === '#ff4d4d')).toBe(true);
    expect(ops.some((op) => op.op === 'strokeRect' && op.color === '#ffffff')).toBe(true);

    const text = allText(root);
    expect(text).toContain('Roads: 4');
    expect(text).toContain('Towns: 1');
    expect(text).toContain('Industries: 1');
    expect(text).toContain('Trucks: 1');
    expect(text).toContain('Alerts: 1');
    expect(text).toContain('Alert Truck: Stuck waiting for route.');

    expect(controller.tileAtPixel(0, 0)).toEqual({ x: 0, y: 0 });
    expect(controller.tileAtPixel(159, 159)?.x).toBe(sim.state.mapSize - 1);
    expect(controller.navigateTo(12, 10)).toBe(true);
    expect(nav).toEqual([{ x: 12, y: 10 }]);
    expect(controller.navigateTo(-1, 10)).toBe(false);
    expect(controller.navigateTo(999, 10)).toBe(false);
    expect(nav.length).toBe(1);

    // Click near the middle maps to a map tile through onNavigate.
    canvas.click({ offsetX: 80, offsetY: 80 });
    expect(nav.length).toBe(2);
    expect(nav[1]?.x).toBe(Math.floor((80 / 160) * sim.state.mapSize));

    // Updating with no alerts shows the empty alert message.
    const calmSim = Simulation.newGame(33);
    controller.update({ sim: calmSim });
    expect(allText(root)).toContain('No vehicle alerts.');
    expect(controller.getView()?.counts.alerts).toBe(0);

    controller.unmount();
    expect(root.children.length).toBe(0);
  });

  test('modules stay UI-only and do not import Three.js', () => {
    const modes = read('../../src/ui/panels/mapModes.ts');
    const minimap = read('../../src/ui/panels/minimap.ts');
    expect(modes).not.toContain("from 'three'");
    expect(minimap).not.toContain("from 'three'");
    expect(minimap).toContain('buildMinimapView');
    expect(modes).toContain('deriveHubs');
  });
});
