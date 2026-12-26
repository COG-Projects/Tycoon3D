import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { COSTS } from '../../src/data/costs';
import { getOrientation } from '../../src/data/orientation';
import { createActions } from '../../src/sim/core/actions';
import { createEventBus, type GameEvent } from '../../src/sim/core/events';
import { findTruckMirror, getLiveTruckView } from '../../src/sim/fleet/state';
import { Simulation } from '../../src/sim/simulation';
import type { GameState, TileCoord, TruckState } from '../../src/sim/types';
import type { RenderLayer } from '../../src/render/contracts';
import {
  createRenderEventQueue,
  createRenderLayerRegistry,
  createRenderSeam,
  getRenderSeam,
  readRenderState,
  type RenderStateSource,
} from '../../src/render/seams';
import type { UiPanel } from '../../src/ui/contracts';
import {
  createUiActionPort,
  createUiEventPort,
  createUiPanelRegistry,
  createUiSeam,
  getUiSeam,
  readUiState,
  UI_ACTION_METHODS,
  type UiReadableState,
  type UiStateSource,
} from '../../src/ui/seams';

const ROOT = resolve(import.meta.dir, '..', '..');

function findBuildableRoadTiles(sim: Simulation, count: number): TileCoord[] {
  const tiles: TileCoord[] = [];
  for (let y = 0; y < sim.size && tiles.length < count; y++) {
    for (let x = 0; x < sim.size && tiles.length < count; x++) {
      if (sim.checkRoad(x, y).ok) tiles.push({ x, y });
    }
  }
  if (tiles.length < count) throw new Error('Not enough buildable road tiles');
  return tiles;
}

function fakeUiSource(): { source: UiStateSource; state: UiReadableState } {
  const truck: TruckState = {
    id: 5,
    name: 'Truck 1',
    typeId: 'box_truck',
    tile: { x: 1, y: 2 },
    lastDir: { dx: 1, dy: 0 },
    orders: [
      { id: 9, stopId: 3, tile: { x: 4, y: 5 }, load: 'full', status: 'active', ghostTicks: 0 },
    ],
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
    alert: 'Waiting for full load',
    ticksActive: 10,
    trips: 1,
    incomeTotal: 500,
    runningCostTotal: 20,
  };
  const state: UiReadableState = {
    seed: 99,
    mapSize: 8,
    day: 3,
    tickInDay: 40,
    money: 1234,
    buildSpend: 500,
    company: { id: 1, name: 'Test Co', cash: 1234, debt: 0, stats: { deliveries: 2 } },
    truck,
    vehicles: [],
    routes: [],
    industries: [],
    depots: [],
    stations: [],
    towns: [],
  };
  const source: UiStateSource = {
    state,
    roadVersion: 2,
    structureVersion: 3,
    graphVersion: 4,
    describeOrder: (order) => ({ label: `Stop ${order.id}`, detail: `${order.load} load` }),
    getTruckProfit: () => ({
      trips: 1,
      incomePerTrip: 500,
      incomePerMinute: 10,
      runningCostPerMinute: 1,
      netPerMinute: 9,
      investedTotal: 1000,
      paybackMinutes: 50,
      paidBack: false,
    }),
  };
  return { source, state };
}

function expectFrozenTree(value: unknown): void {
  expect(Object.isFrozen(value)).toBe(true);
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (entry && typeof entry === 'object') expectFrozenTree(entry);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      if (entry && typeof entry === 'object') expectFrozenTree(entry);
    }
  }
}

const DIRECT_MUTATION_PATTERNS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: 'assign sim.state', pattern: /\bsim\.state\s*=(?!=)/ },
  {
    name: 'assign sim.state field',
    pattern: /\bsim\.state(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])+\s*=(?!=)/,
  },
  {
    name: 'mutate sim.state array',
    pattern:
      /\bsim\.state(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])+\.(?:push|pop|splice|shift|unshift|sort|reverse|fill|copyWithin|set)\s*\(/,
  },
  {
    name: 'call mutating simulation method',
    pattern:
      /\bsim\.(?:tick|buildRoad|buildRoadLine|removeRoad|removeRoadLine|buildDepot|buildStation|bulldoze|buyTruck|addOrderAt|removeOrder|moveOrder|setOrderLoad|toggleOrderLoad|clearOrders|loadState)\s*\(/,
  },
  { name: 'Object.assign into sim.state', pattern: /Object\.assign\(\s*sim\.state\b/ },
  { name: 'delete sim.state field', pattern: /\bdelete\s+sim\.state\b/ },
];

function findDirectMutations(text: string): string[] {
  const hits: string[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    for (const { name, pattern } of DIRECT_MUTATION_PATTERNS) {
      if (pattern.test(lines[i])) hits.push(`line ${i + 1}: ${name}`);
    }
  }
  return hits;
}

function collectSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collectSourceFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.ts')) files.push(full);
  }
  return files;
}

describe('FND-010 UI and render seams', () => {
  test('readUiState returns a deep-frozen narrow snapshot copy', () => {
    const { source, state } = fakeUiSource();
    const snapshot = readUiState(source);

    expectFrozenTree(snapshot);
    expect(snapshot.money).toBe(1234);
    expect(snapshot.mapSize).toBe(8);
    expect(snapshot.roadVersion).toBe(2);
    expect(snapshot.company).toEqual({
      id: 1,
      name: 'Test Co',
      cash: 1234,
      debt: 0,
      stats: { deliveries: 2 },
    });
    expect(snapshot.counts).toEqual({
      industries: 0,
      depots: 0,
      stations: 0,
      towns: 0,
      vehicles: 0,
      routes: 0,
    });
    expect(snapshot.truck).not.toBeNull();
    expect(snapshot.truck?.orders).toHaveLength(1);
    expect(snapshot.truck?.orders[0]).toMatchObject({
      id: 9,
      load: 'full',
      status: 'active',
      label: 'Stop 9',
      detail: 'full load',
    });
    expect(snapshot.truck?.cargo).toEqual({ typeId: 'grain', amount: 4 });
    expect(snapshot.profit?.netPerMinute).toBe(9);

    // The snapshot is a copy. Later source changes do not change it.
    state.money = 999;
    state.company.stats.deliveries = 77;
    state.truck!.orders[0].load = 'load';
    state.truck!.cargo!.amount = 0;
    expect(snapshot.money).toBe(1234);
    expect(snapshot.company.stats.deliveries).toBe(2);
    expect(snapshot.truck?.orders[0].load).toBe('full');
    expect(snapshot.truck?.cargo?.amount).toBe(4);

    expect(() => {
      (snapshot as { money: number }).money = 0;
    }).toThrow();
    expect(() => {
      (snapshot.truck!.orders[0] as { load: string }).load = 'load';
    }).toThrow();

    // A source without the optional query hooks still gives a valid snapshot.
    const bare = readUiState({ state });
    expect(bare.truck?.orders[0]).toMatchObject({ label: '#9', detail: '' });
    expect(bare.profit).toBeNull();
  });

  test('readUiState reads the live truck from fleet state and yields null without one', () => {
    const empty = Simulation.newGame(11);
    expect(readUiState({ state: empty.state }).truck).toBeNull();
    expect(readUiState({ state: empty.state }).counts.vehicles).toBe(0);

    // A bought truck lives in state.vehicles; the seam reads it through the live truck view.
    const sim = Simulation.newGame(11);
    const size = 8;
    sim.state.mapSize = size;
    sim.state.heights = new Array<number>(size * size).fill(2);
    sim.state.roads = new Array<boolean>(size * size).fill(false);
    sim.state.roads[2 * size + 2] = true;
    sim.state.money = 1_000_000;
    expect(sim.buyTruck(2, 2).ok).toBe(true);
    sim.tick();

    const mirror = findTruckMirror(sim.state);
    const live = getLiveTruckView(sim.state);
    expect(mirror).not.toBeNull();
    expect(live).not.toBeNull();
    if (!mirror || !live) return;

    const source: UiStateSource = {
      state: sim.state,
      describeOrder: (order) => ({ label: `Stop ${order.id}`, detail: order.load }),
    };
    const snapshot = readUiState(source);
    expectFrozenTree(snapshot);
    expect(snapshot.counts.vehicles).toBe(1);
    expect(snapshot.truck).not.toBeNull();
    expect(snapshot.truck?.id).toBe(live.id);
    expect(snapshot.truck?.name).toBe(mirror.name);
    expect(snapshot.truck?.typeId).toBe(mirror.typeId);
    expect(snapshot.truck?.tile).toEqual({ x: mirror.tile.x, y: mirror.tile.y });
    expect(snapshot.truck?.cargo).toBeNull();
    expect(snapshot.profit).toBeNull();

    // Changing the fleet vehicle changes the next snapshot; the frozen copy stays the same.
    mirror.tile = { x: 5, y: 3 };
    mirror.status = 'driving';
    mirror.alert = 'No route';
    mirror.units[0]!.cargo = { typeId: 'grain', amount: 4 };
    const moved = readUiState(source);
    expect(moved.truck?.tile).toEqual({ x: 5, y: 3 });
    expect(moved.truck?.status).toBe('driving');
    expect(moved.truck?.alert).toBe('No route');
    expect(moved.truck?.cargo).toEqual({ typeId: 'grain', amount: 4 });
    expect(snapshot.truck?.tile).toEqual({ x: 2, y: 2 });
    expect(snapshot.truck?.cargo).toBeNull();

    // Selling the live truck clears the snapshot truck view.
    sim.state.truck = null;
    expect(readUiState(source).truck).toBeNull();
  });

  test('UI action port exposes only UI action methods', () => {
    const sim = Simulation.newGame(101);
    const actions = createActions(sim);
    const port = createUiActionPort(actions);

    expect(Object.isFrozen(port)).toBe(true);
    expect(Object.keys(port).sort()).toEqual([...UI_ACTION_METHODS].sort());
    expect('tick' in port).toBe(false);
    expect('events' in port).toBe(false);
    expect(port.checkRoad(0, 0).ok).toBe(actions.checkRoad(0, 0).ok);
    expect(() => createUiActionPort({} as never)).toThrow(TypeError);
  });

  test('UI seam reads live state, dispatches actions and gets frozen events', () => {
    const sim = Simulation.newGame(4242);
    const seam = createUiSeam(sim);
    const [tile] = findBuildableRoadTiles(sim, 1);
    const before = seam.state.snapshot();

    const events: GameEvent[] = [];
    const off = seam.events.subscribe('roadBuilt', (event) => events.push(event));
    expect(seam.events.activeSubscriptions).toBe(1);
    expect(seam.events.listenerCount('roadBuilt')).toBe(1);

    const result = seam.actions.dispatch({ type: 'buildRoad', payload: tile });
    expect(result.ok).toBe(true);

    const after = seam.state.snapshot();
    expect(after.money).toBe(before.money - COSTS.roadPerTile);
    expect(after.roadVersion).toBe(sim.roadVersion);
    expect(after.counts).toEqual(before.counts);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('roadBuilt');
    expect(events[0].payload).toMatchObject({
      tiles: [tile],
      cost: COSTS.roadPerTile,
      money: after.money,
    });
    expectFrozenTree(events[0]);

    off();
    expect(seam.events.activeSubscriptions).toBe(0);
    expect(seam.events.listenerCount('roadBuilt')).toBe(0);

    const wildcard = createEventBus();
    expect(wildcard.listenerCount()).toBe(0);
    const port = createUiEventPort(wildcard);
    const seen: string[] = [];
    port.subscribe((event) => seen.push(event.type));
    wildcard.emit('ordersCleared', { count: 1 });
    expect(seen).toEqual(['ordersCleared']);
    port.dispose();
    expect(port.activeSubscriptions).toBe(0);
    expect(() => port.subscribe(() => {})).toThrow();
    expect(() => port.subscribe('roadBuilt', () => {})).toThrow();

    seam.dispose();
    expect(seam.events.listenerCount()).toBe(0);
  });

  test('UI panel registry mounts, updates and unmounts panels in order and isolates errors', () => {
    const calls: string[] = [];
    const errors: string[] = [];
    const received: number[] = [];
    const panel = (id: string, update?: (state: unknown) => void): UiPanel => ({
      id,
      mount: () => calls.push(`mount:${id}`),
      update: (state) => {
        received.push((state as { day: number }).day);
        update?.(state);
      },
      unmount: () => calls.push(`unmount:${id}`),
    });

    const panels = createUiPanelRegistry({
      onError: (error, failed) => errors.push(`${failed.id}:${(error as Error).message}`),
    });
    const offA = panels.register(panel('a', () => calls.push('update:a')));
    panels.register(panel('b', () => { throw new Error('boom'); }));
    panels.register(panel('c'));
    const root = {} as HTMLElement;

    expect(panels.ids()).toEqual(['a', 'b', 'c']);
    expect(panels.size).toBe(3);
    expect(panels.has('b')).toBe(true);
    expect(panels.get('a')?.id).toBe('a');
    expect(() => panels.register(panel('a'))).toThrow();

    panels.mount(root);
    expect(calls).toEqual(['mount:a', 'mount:b', 'mount:c']);
    panels.mount(root);
    expect(calls).toEqual(['mount:a', 'mount:b', 'mount:c']);

    const { source } = fakeUiSource();
    panels.update(readUiState(source));
    expect(received).toEqual([3, 3, 3]);
    expect(calls).toContain('update:a');
    expect(errors).toEqual(['b:boom']);

    expect(offA()).toBeUndefined();
    expect(panels.has('a')).toBe(false);
    expect(calls.at(-1)).toBe('unmount:a');
    expect(panels.unregister('a')).toBe(false);

    panels.unmount();
    expect(calls.slice(-2)).toEqual(['unmount:c', 'unmount:b']);
    panels.dispose();
    expect(panels.size).toBe(0);
    expect(() => panels.register(panel('d'))).toThrow();
  });

  test('render state view exposes live narrow read-only simulation data', () => {
    const sim = Simulation.newGame(777);
    const view = readRenderState(sim);

    expect(Object.isFrozen(view)).toBe(true);
    expect('money' in view).toBe(false);
    expect('ledger' in view).toBe(false);
    expect('orders' in view).toBe(false);
    expect('state' in view).toBe(false);
    expect(view.mapSize).toBe(sim.size);
    expect(view.seed).toBe(sim.state.seed);
    expect(view.heights.length).toBe(sim.size * sim.size);
    expect(view.roads.length).toBe(sim.size * sim.size);
    expect(view.roadVersion).toBe(sim.roadVersion);
    expect(view.structureVersion).toBe(sim.structureVersion);
    expect(view.graphVersion).toBe(sim.graphVersion);
    expect(view.industries.length).toBe(sim.state.industries.length);
    expect(view.truck).toBeNull();
    expect(view.truckPose()).toBeNull();
    expect(view.inBounds(0, 0)).toBe(true);
    expect(view.inBounds(-1, 0)).toBe(false);
    expect(view.inBounds(sim.size, 0)).toBe(false);
    expect(Object.isFrozen(view.company)).toBe(true);

    const industryTile = sim.state.industries[0].tiles[0];
    expect(view.hasStructureAt(industryTile.x, industryTile.y)).toBe(true);
    const town = sim.state.towns[0];
    const building = town.buildings[0];
    expect(view.townBuildingAt(building.tile.x, building.tile.y)?.town.id).toBe(town.id);
    expect(() => {
      (view as { seed: number }).seed = 1;
    }).toThrow();

    // Fallback queries work for a minimal source without facade methods.
    const state = {
      seed: 5,
      mapSize: 4,
      heights: new Array(16).fill(1),
      roads: new Array(16).fill(false),
      industries: [],
      depots: [{ id: 1, tile: { x: 1, y: 1 }, orientation: 0 as const }],
      stations: [],
      towns: [],
      truck: null,
      company: sim.state.company,
    } as unknown as GameState;
    const roads = state.roads;
    const o = getOrientation(0);
    roads[(1 + o.dy) * 4 + (1 + o.dx)] = true;
    const fallback = readRenderState({ state } as RenderStateSource);
    expect(fallback.hasStructureAt(1, 1)).toBe(true);
    expect(fallback.townBuildingAt(0, 0)).toBeNull();
    expect(fallback.adjacentIndustry(0, 0)).toBeNull();
    expect(fallback.isDepotActive(state.depots[0])).toBe(true);
  });

  test('render event queue filters types, bounds its buffer, drains and disposes', () => {
    const bus = createEventBus();
    const queue = createRenderEventQueue(bus, { types: ['roadBuilt', 'roadRemoved'], limit: 2 });
    const seen: string[] = [];
    const off = queue.subscribe((event) => seen.push(`all:${event.type}`));
    const offBuilt = queue.subscribe('roadBuilt', (event) => seen.push(`built:${event.payload.cost}`));

    expect(() => createRenderEventQueue(bus, { limit: 0 })).toThrow(RangeError);

    bus.emit('roadRemoved', { tiles: [{ x: 0, y: 0 }] });
    bus.emit('depotBuilt', {
      depotId: 1,
      tile: { x: 0, y: 0 },
      orientation: 0,
      cost: 1,
      money: 2,
    });
    bus.emit('roadBuilt', { tiles: [{ x: 1, y: 1 }], cost: 10, money: 90 });
    bus.emit('roadRemoved', { tiles: [{ x: 2, y: 2 }] });

    expect(seen).toEqual([
      'all:roadRemoved',
      'all:depotBuilt',
      'all:roadBuilt',
      'built:10',
      'all:roadRemoved',
    ]);
    expect(queue.pending).toBe(2);
    expect(queue.dropped).toBe(1);
    const drained = queue.drain();
    expect(drained.map((event) => event.type)).toEqual(['roadBuilt', 'roadRemoved']);
    expect(Object.isFrozen(drained)).toBe(true);
    expect(Object.isFrozen(drained[0])).toBe(true);
    expect(queue.pending).toBe(0);
    expect(queue.drain()).toHaveLength(0);

    off();
    offBuilt();
    bus.emit('roadBuilt', { tiles: [{ x: 3, y: 3 }], cost: 5, money: 85 });
    expect(seen).toHaveLength(5);
    expect(queue.pending).toBe(1);

    queue.dispose();
    expect(queue.pending).toBe(0);
    expect(() => queue.subscribe(() => {})).toThrow();
    bus.emit('roadBuilt', { tiles: [{ x: 4, y: 4 }], cost: 5, money: 80 });
    expect(queue.pending).toBe(0);
  });

  test('render layer registry orders lifecycle calls, handles errors and disposes', () => {
    const calls: string[] = [];
    const errors: string[] = [];
    const layer = (id: string, order?: number): RenderLayer => ({
      id,
      order,
      init: () => calls.push(`init:${id}`),
      update: (_context, dt) => calls.push(`update:${id}:${dt}`),
      dispose: () => calls.push(`dispose:${id}`),
    });
    const registry = createRenderLayerRegistry({
      onError: (error, failed) => errors.push(`${failed.id}:${(error as Error).message}`),
    });

    const offLate = registry.register(layer('late', 5));
    registry.register({
      id: 'broken',
      order: 1,
      update: () => {
        calls.push('update:broken:0.5');
        throw new Error('bad layer');
      },
      dispose: () => calls.push('dispose:broken'),
    });
    registry.register(layer('first', 1));
    registry.register(layer('early', 0));
    expect(registry.size).toBe(4);
    expect(registry.has('early')).toBe(true);
    expect(registry.get('first')?.id).toBe('first');
    expect(() => registry.register(layer('early'))).toThrow();

    registry.init({ frame: 1 });
    registry.init({ frame: 2 });
    registry.update({ frame: 3 }, 0.5);
    expect(calls).toEqual([
      'init:early',
      'init:first',
      'init:late',
      'update:early:0.5',
      'update:broken:0.5',
      'update:first:0.5',
      'update:late:0.5',
    ]);
    expect(errors).toEqual(['broken:bad layer']);

    offLate();
    expect(registry.unregister('late')).toBe(false);
    expect(registry.unregister('first')).toBe(true);
    expect(calls.at(-1)).toBe('dispose:first');

    registry.dispose();
    expect(calls.slice(-3)).toEqual(['dispose:first', 'dispose:early', 'dispose:broken']);
    expect(registry.size).toBe(0);
    expect(() => registry.register(layer('new'))).toThrow();
  });

  test('UI and render seams share one event feed when given the same actions', () => {
    const sim = Simulation.newGame(5150);
    const actions = createActions(sim);
    const ui = createUiSeam(sim, { actions });
    const render = createRenderSeam(sim, { actions, queue: { limit: 8 } });
    const tiles = findBuildableRoadTiles(sim, 2);

    const uiEvents: GameEvent[] = [];
    const renderEvents: GameEvent[] = [];
    const offUi = ui.events.subscribe('roadBuilt', (event) => uiEvents.push(event));
    const offRender = render.subscribe((event) => renderEvents.push(event));
    const before = render.state.roadVersion;
    const beforeMoney = ui.state.snapshot().money;

    const result = ui.actions.dispatch({ type: 'buildRoad', payload: tiles[0] });
    expect(result.ok).toBe(true);
    expect(uiEvents).toHaveLength(1);
    expect(renderEvents).toHaveLength(1);
    expect(renderEvents[0].type).toBe('roadBuilt');
    expect(ui.state.snapshot().money).toBe(beforeMoney - COSTS.roadPerTile);
    expect(render.state.roadVersion).toBeGreaterThan(before);
    expect(render.state.roadVersion).toBe(ui.state.snapshot().roadVersion);
    expect(render.events.pending).toBe(1);
    const drained = render.events.drain();
    expect(drained).toHaveLength(1);
    expect(drained[0].type).toBe('roadBuilt');
    expect(render.events.pending).toBe(0);

    offUi();
    offRender();
    expect(ui.actions.dispatch({ type: 'buildRoad', payload: tiles[1] }).ok).toBe(true);
    expect(uiEvents).toHaveLength(1);
    expect(renderEvents).toHaveLength(1);
    expect(render.events.pending).toBe(1);
    expect(render.events.drain()).toHaveLength(1);

    ui.dispose();
    render.dispose();
  });

  test('cached seams are reused per simulation and released on dispose', () => {
    const sim = Simulation.newGame(606);
    const ui = getUiSeam(sim);
    expect(getUiSeam(sim)).toBe(ui);
    ui.dispose();
    const nextUi = getUiSeam(sim);
    expect(nextUi).not.toBe(ui);
    nextUi.dispose();

    const render = getRenderSeam(sim);
    expect(getRenderSeam(sim)).toBe(render);
    render.dispose();
    const nextRender = getRenderSeam(sim);
    expect(nextRender).not.toBe(render);
    nextRender.dispose();
  });

  test('UI and render modules do not mutate simulation state directly', () => {
    const files = [
      ...collectSourceFiles(join(ROOT, 'src', 'ui')),
      ...collectSourceFiles(join(ROOT, 'src', 'render')),
    ];
    expect(files.length).toBeGreaterThanOrEqual(20);

    const failures: string[] = [];
    for (const file of files) {
      const hits = findDirectMutations(readFileSync(file, 'utf8'));
      if (hits.length > 0) failures.push(`${relative(ROOT, file)}: ${hits.join(', ')}`);
    }
    expect(failures).toEqual([]);

    // Prove the scanner flags each kind of direct mutation and ignores read-only calls.
    const bad = [
      'sim.state = other;',
      'sim.state.money = 10;',
      'sim.state.roads[0] = true;',
      'sim.state.truck.orders.push(order);',
      'sim.tick();',
      'sim.buildRoad(1, 2);',
      'sim.loadState(state);',
      'Object.assign(sim.state, patch);',
      'delete sim.state.truck;',
    ].join('\n');
    expect(findDirectMutations(bad)).toHaveLength(9);
    const safe = [
      'const money = sim.state.money;',
      'const ok = sim.state.roads[i];',
      'const view = { state: sim.state };',
      'sim.checkRoad(1, 2);',
      'sim.getTruckPose();',
      'const state = { free: [] }; state.free.push(1);',
    ].join('\n');
    expect(findDirectMutations(safe)).toEqual([]);
  });
});
