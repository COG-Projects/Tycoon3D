import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AudioEngine } from '../../src/audio/audioEngine';
import { Director } from '../../src/audio/director';
import {
  ALERT_REPEAT_TICKS,
  CLAIM_LIMIT,
  CueLedger,
  EVENT_CUE_CLASSES,
  EVENT_KEY_LIMIT,
  EVENT_TYPES_BY_CLASS,
  bridgeSimEventActions,
  connectSimEvents,
  eventContentKey,
  eventCueClass,
  eventIdentityKey,
  getSimActions,
  resolveSimEventSource,
  simClockTick,
  type SimEventLike,
  type SimEventSource,
} from '../../src/audio/eventHooks';
import type { MusicEngine } from '../../src/audio/music';
import type { SoundName, SoundPlayOptions } from '../../src/audio/synth';
import { getIndustryType, type IndustryType } from '../../src/data/industries';
import { SETTINGS } from '../../src/data/settings';
import { createEventBus, type EventBus } from '../../src/sim/core/events';
import type { SimActions } from '../../src/sim/core/actions';
import type { Simulation } from '../../src/sim/simulation';
import { Simulation as SimClass } from '../../src/sim/simulation';
import type { GameState, IndustryState, TileCoord } from '../../src/sim/types';

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

const SEED = 31337;

// --- Simulation helpers (read-only setup checks) ---------------------------

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0 || sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findFreeTile(sim: Simulation): TileCoord {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (isFreeLand(sim, x, y)) return { x, y };
    }
  }
  throw new Error('No free tile found');
}

interface StopSpot {
  stationTile: TileCoord;
  entry: TileCoord;
  industry: IndustryState;
  type: IndustryType;
}

function findStopSpots(sim: Simulation): StopSpot[] {
  const spots: StopSpot[] = [];
  for (let y = 1; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      const industry = sim.adjacentIndustry(x, y);
      if (!industry) continue;
      spots.push({
        stationTile: { x, y },
        entry: { x, y: y - 1 },
        industry,
        type: getIndustryType(industry.typeId),
      });
    }
  }
  return spots;
}

function buildFreeGrid(sim: Simulation): Uint8Array {
  const size = sim.size;
  const free = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (isFreeLand(sim, x, y)) free[y * size + x] = 1;
    }
  }
  return free;
}

function findRoadPath(
  size: number,
  free: Uint8Array,
  from: TileCoord,
  to: TileCoord,
  blocked: Set<number>,
): TileCoord[] | null {
  const start = from.y * size + from.x;
  const goal = to.y * size + to.x;
  if (blocked.has(start) || blocked.has(goal)) return null;
  if (free[start] !== 1 || free[goal] !== 1) return null;

  const prev = new Int32Array(size * size).fill(-1);
  const queue = new Int32Array(size * size);
  let head = 0;
  let tail = 0;
  prev[start] = start;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    if (cur === goal) break;
    const cx = cur % size;
    const cy = (cur / size) | 0;
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const ni = ny * size + nx;
      if (free[ni] !== 1 || blocked.has(ni) || prev[ni] !== -1) continue;
      prev[ni] = cur;
      queue[tail++] = ni;
    }
  }
  if (prev[goal] === -1) return null;

  const path: TileCoord[] = [];
  let cur = goal;
  for (;;) {
    path.push({ x: cur % size, y: (cur / size) | 0 });
    if (cur === start) break;
    cur = prev[cur];
  }
  return path.reverse();
}

function findDeliveryPair(sim: Simulation): {
  producer: StopSpot;
  buyer: StopSpot;
  road: TileCoord[];
} {
  const spots = findStopSpots(sim);
  const size = sim.size;
  const free = buildFreeGrid(sim);
  let best: { producer: StopSpot; buyer: StopSpot; road: TileCoord[] } | null = null;
  for (const producer of spots) {
    if (producer.type.kind !== 'producer' || !producer.type.outputCargoId) continue;
    for (const buyer of spots) {
      if (buyer.industry.id === producer.industry.id) continue;
      if (buyer.type.inputCargoId !== producer.type.outputCargoId) continue;
      const blocked = new Set<number>([
        producer.stationTile.y * size + producer.stationTile.x,
        buyer.stationTile.y * size + buyer.stationTile.x,
      ]);
      const road = findRoadPath(size, free, producer.entry, buyer.entry, blocked);
      if (!road) continue;
      if (!best || road.length < best.road.length) best = { producer, buyer, road };
    }
  }
  if (!best) throw new Error('No producer and buyer connected by land were found');
  return best;
}

function setupTruckAtStop(sim: Simulation, actions: SimActions): StopSpot {
  const spots = findStopSpots(sim);
  const spot = spots[0];
  if (!spot) throw new Error('No stop spot found');
  expect(actions.buildStation(spot.stationTile.x, spot.stationTile.y, 0)).toEqual({ ok: true });
  expect(actions.buildRoad(spot.entry.x, spot.entry.y)).toEqual({ ok: true });
  expect(actions.buyTruck(spot.entry.x, spot.entry.y)).toEqual({ ok: true });
  return spot;
}

// --- Audio harness ----------------------------------------------------------

interface Harness {
  sim: Simulation;
  actions: SimActions;
  bus: EventBus;
  director: Director;
  events: SimEventLike[];
  plays: Array<{ name: SoundName; opts?: SoundPlayOptions }>;
  stingers: string[];
  names: () => SoundName[];
  count: (name: SoundName) => number;
  setMuted: (value: boolean) => void;
  setHidden: (value: boolean) => void;
}

function makeHarness(sim: Simulation = SimClass.newGame(SEED)): Harness {
  const connection = connectSimEvents(sim);
  if (!connection || !connection.actions) throw new Error('Expected one audio event connection');
  const actions = connection.actions;
  const bus = actions.events;
  const events: SimEventLike[] = [];
  connection.source.subscribe((event) => {
    events.push(event);
  });
  const plays: Array<{ name: SoundName; opts?: SoundPlayOptions }> = [];
  const stingers: string[] = [];
  let muted = false;
  let hidden = false;
  const engine = {
    play: (name: SoundName, opts?: SoundPlayOptions) => {
      if (muted || hidden) return;
      plays.push({ name, opts });
    },
    setEngine: () => {},
    isMuted: () => muted,
    isHidden: () => hidden,
  };
  const music = {
    setState: () => {},
    setPaused: () => {},
    playStinger: (kind: string) => {
      stingers.push(kind);
    },
  };
  const director = new Director(
    sim,
    engine as unknown as AudioEngine,
    music as unknown as MusicEngine,
  );
  const names = (): SoundName[] => plays.map((play) => play.name);
  return {
    sim,
    actions,
    bus,
    director,
    events,
    plays,
    stingers,
    names,
    count: (name: SoundName) => names().filter((entry) => entry === name).length,
    setMuted: (value: boolean) => {
      muted = value;
    },
    setHidden: (value: boolean) => {
      hidden = value;
    },
  };
}

function emitRaw(bus: EventBus, type: string, payload: unknown, tick = 0): SimEventLike {
  return (
    bus as unknown as { emit(type: string, payload: unknown, tick?: number): SimEventLike }
  ).emit(type, payload, tick);
}

// Advance only the fixed game clock for tests that do not run full sim ticks.
function advanceClock(sim: Simulation, ticks = 1): void {
  for (let i = 0; i < ticks; i++) {
    sim.state.tickInDay += 1;
    if (sim.state.tickInDay >= SETTINGS.ticksPerDay) {
      sim.state.tickInDay = 0;
      sim.state.day += 1;
    }
  }
}

// --- Tests ------------------------------------------------------------------

describe('AUD-003 event hooks', () => {
  test('six event classes are mapped, unknown events are ignored and live wiring is present', () => {
    expect([...EVENT_CUE_CLASSES].sort()).toEqual([
      'alert',
      'buy',
      'delivery',
      'order',
      'route',
      'sell',
    ]);
    for (const cls of EVENT_CUE_CLASSES) {
      const types = EVENT_TYPES_BY_CLASS[cls];
      expect(types.length).toBeGreaterThan(0);
      for (const type of types) expect(eventCueClass(type)).toBe(cls);
    }
    for (const fnd004 of [
      'vehicleBought',
      'orderAdded',
      'orderRemoved',
      'orderMoved',
      'orderLoadChanged',
      'ordersCleared',
      'deliveryPaid',
    ]) {
      expect(eventCueClass(fnd004)).not.toBeNull();
    }
    expect(eventCueClass('roadBuilt')).toBeNull();
    expect(eventCueClass('vehicleBought ')).toBeNull();

    const wiring = stripComments(read('../../src/app/wiring/audio.ts'));
    expect(wiring).toMatch(/connectSimEvents\(sim\)/);
    expect(wiring).toMatch(/bridgeSimEventActions\(sim, connection\)/);
    expect(wiring).toMatch(/installAudio\(sim\)/);
    const director = stripComments(read('../../src/audio/director.ts'));
    expect(director).toMatch(/resolveSimEventSource\(sim\)/);
    expect(director).toMatch(/handleSimEvent\(event\)/);
    expect(director).toMatch(/CueLedger/);
  });

  test('connectSimEvents caches one connection per simulation and prefers a native bus', () => {
    const sim = SimClass.newGame(SEED);
    const first = connectSimEvents(sim);
    const second = connectSimEvents(sim);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(first?.actions).not.toBeNull();
    expect(getSimActions(sim)).toBe(first?.actions ?? null);
    expect(resolveSimEventSource(sim)).toBe(first?.source ?? null);
    expect(connectSimEvents(null)).toBeNull();

    const native = createEventBus();
    const withNative = { marker: true, events: native } as unknown as Simulation;
    const conn = connectSimEvents(withNative);
    expect(conn?.source).toBe(native as unknown as SimEventSource);
    expect(conn?.actions).toBeNull();
    expect(resolveSimEventSource(withNative)).toBe(native as unknown as SimEventSource);
    expect(getSimActions(withNative)).toBeNull();
  });

  test('bridgeSimEventActions routes live facade calls through the event seam once', () => {
    const sim = SimClass.newGame(SEED);
    const connection = connectSimEvents(sim);
    expect(connection).not.toBeNull();
    expect(bridgeSimEventActions(sim, connection)).toBe(true);
    // Calling the bridge again does not stack wrappers.
    expect(bridgeSimEventActions(sim, connection)).toBe(true);
    const h = makeHarness(sim);
    const tile = findFreeTile(sim);
    h.plays.length = 0;

    // Facade calls (what main.ts and the HUD use) emit on the audio bus.
    expect(sim.buildRoad(tile.x, tile.y)).toEqual({ ok: true });
    expect(sim.buyTruck(tile.x, tile.y)).toEqual({ ok: true });
    expect(h.events.some((event) => event.type === 'roadBuilt')).toBe(true);
    expect(h.events.some((event) => event.type === 'vehicleBought')).toBe(true);
    expect(h.count('buyTruck')).toBe(1);

    // The frame diff sees the same purchase and shares the claim.
    h.director.update(false);
    expect(h.count('buyTruck')).toBe(1);

    // Void facade methods keep their return type.
    expect(sim.clearOrders()).toBeUndefined();
  });

  test('buy events play buyTruck once, ignore duplicates and never mutate sim state', () => {
    const sim = SimClass.newGame(SEED);
    const h = makeHarness(sim);
    const tile = findFreeTile(sim);
    expect(h.actions.buildRoad(tile.x, tile.y)).toEqual({ ok: true });
    // Road events are not fleet cues: the hooks stay silent. Sync the frame
    // snapshot so the later update only checks the purchase.
    expect(h.names()).toEqual([]);
    h.director.update(false);
    h.plays.length = 0;

    expect(h.actions.buyTruck(tile.x, tile.y)).toEqual({ ok: true });
    expect(h.names()).toEqual(['buyTruck']);
    const before = JSON.stringify(sim.state);
    const bought = h.events.find((event) => event.type === 'vehicleBought');
    expect(bought).toBeDefined();
    if (!bought) return;
    const tick = bought.tick ?? 0;

    // Replaying the exact recorded event is silent (identity guard).
    emitRaw(h.bus, 'vehicleBought', bought.payload, tick);
    // A shorter duplicate event is blocked by the shared buy claim.
    h.director.handleSimEvent({ type: 'vehicleBought', tick, payload: { vehicleId: 1 } });
    // The frame diff sees the same truck and shares the claim.
    h.director.update(false);
    expect(h.names()).toEqual(['buyTruck']);
    expect(JSON.stringify(sim.state)).toBe(before);
  });

  test('sell events and truck removal play one low coin cue and share the claim', () => {
    const sim = SimClass.newGame(SEED);
    const h = makeHarness(sim);
    const tile = findFreeTile(sim);
    h.actions.buildRoad(tile.x, tile.y);
    h.actions.buyTruck(tile.x, tile.y);
    h.director.update(false);
    h.plays.length = 0;

    const truck = sim.state.truck;
    if (!truck) throw new Error('Truck missing');
    const soldId = truck.id;
    advanceClock(sim);
    sim.state.truck = null;
    const soldState = JSON.stringify(sim.state);
    emitRaw(h.bus, 'vehicleSold', { vehicleId: soldId, resale: 1000 }, simClockTick(sim.state));
    expect(h.plays).toHaveLength(1);
    expect(h.plays[0].name).toBe('coin');
    expect(h.plays[0].opts).toEqual({ pitch: 0.9 });

    // The frame diff and a replay stay silent.
    h.director.update(false);
    h.director.handleSimEvent({
      type: 'vehicleSold',
      tick: simClockTick(sim.state),
      payload: { vehicleId: soldId },
    });
    expect(h.plays).toHaveLength(1);
    expect(JSON.stringify(sim.state)).toBe(soldState);

    // Frame fallback: a truck that disappears without an event still sells.
    const simB = SimClass.newGame(SEED);
    const b = makeHarness(simB);
    const tileB = findFreeTile(simB);
    b.actions.buildRoad(tileB.x, tileB.y);
    b.actions.buyTruck(tileB.x, tileB.y);
    b.director.update(false);
    b.plays.length = 0;
    simB.state.truck = null;
    b.director.update(false);
    expect(b.plays).toHaveLength(1);
    expect(b.plays[0].name).toBe('coin');
    expect(b.plays[0].opts).toEqual({ pitch: 0.9 });
  });

  test('route set/change and clear map to planning cues, play while paused and ignore replays', () => {
    const sim = SimClass.newGame(SEED);
    const h = makeHarness(sim);
    const tile = findFreeTile(sim);
    h.actions.buildRoad(tile.x, tile.y);
    h.actions.buyTruck(tile.x, tile.y);
    h.director.update(false);
    h.plays.length = 0;
    const truck = sim.state.truck;
    if (!truck) throw new Error('Truck missing');

    advanceClock(sim);
    emitRaw(h.bus, 'routeAssigned', { vehicleId: truck.id, routeId: 7 }, simClockTick(sim.state));
    expect(h.names()).toEqual(['orderMove']);

    advanceClock(sim);
    emitRaw(h.bus, 'routeCleared', { vehicleId: truck.id, routeId: 7 }, simClockTick(sim.state));
    expect(h.names()).toEqual(['orderMove', 'ordersClear']);

    // Planning cues still play while paused.
    h.director.update(true);
    advanceClock(sim);
    const pausedTick = simClockTick(sim.state);
    emitRaw(h.bus, 'routeChanged', { vehicleId: truck.id, routeId: 8 }, pausedTick);
    expect(h.names()).toEqual(['orderMove', 'ordersClear', 'orderMove']);

    // A replay of the same event is silent and the hooks never edit state.
    const beforeReplay = JSON.stringify(sim.state);
    h.director.handleSimEvent({
      type: 'routeChanged',
      tick: pausedTick,
      payload: { vehicleId: truck.id, routeId: 8 },
    });
    expect(h.names()).toEqual(['orderMove', 'ordersClear', 'orderMove']);
    expect(JSON.stringify(sim.state)).toBe(beforeReplay);
  });

  test('depart, arrive and recovery events share claims with the frame diff and respect pause', () => {
    const sim = SimClass.newGame(SEED);
    const h = makeHarness(sim);
    const tile = findFreeTile(sim);
    h.actions.buildRoad(tile.x, tile.y);
    h.actions.buyTruck(tile.x, tile.y);
    const truck = sim.state.truck;
    if (!truck) throw new Error('Truck missing');
    h.director.update(false);
    h.plays.length = 0;

    advanceClock(sim);
    truck.status = 'driving';
    emitRaw(h.bus, 'vehicleDeparted', { vehicleId: truck.id }, simClockTick(sim.state));
    expect(h.names()).toEqual(['truckStart']);
    h.director.update(false);
    expect(h.names()).toEqual(['truckStart']);

    advanceClock(sim);
    truck.status = 'dwelling';
    emitRaw(h.bus, 'vehicleArrived', { vehicleId: truck.id }, simClockTick(sim.state));
    expect(h.names()).toEqual(['truckStart', 'truckArrive']);
    h.director.update(false);
    expect(h.names()).toEqual(['truckStart', 'truckArrive']);

    // Waiting for a route, then recovering: both recovery cues play once.
    truck.status = 'waitingForRoute';
    h.director.update(false);
    h.plays.length = 0;
    advanceClock(sim);
    truck.status = 'driving';
    emitRaw(h.bus, 'routeRecovered', { vehicleId: truck.id }, simClockTick(sim.state));
    expect(h.plays.map((play) => play.name)).toEqual(['routeRecovered', 'truckStart']);
    expect(h.plays[1].opts?.delay).toBe(0.14);
    h.director.update(false);
    expect(h.plays.map((play) => play.name)).toEqual(['routeRecovered', 'truckStart']);

    // Paused: motion events stay silent and do not replay after resume.
    h.director.update(true);
    advanceClock(sim);
    truck.status = 'dwelling';
    emitRaw(h.bus, 'vehicleArrived', { vehicleId: truck.id }, simClockTick(sim.state));
    h.director.update(true);
    h.director.update(false);
    expect(h.plays.map((play) => play.name)).toEqual(['routeRecovered', 'truckStart']);

    // Frame fallback: without events the frame diff still plays both cues.
    advanceClock(sim);
    truck.status = 'driving';
    h.director.update(false);
    advanceClock(sim);
    truck.status = 'dwelling';
    h.director.update(false);
    expect(h.plays.map((play) => play.name)).toEqual([
      'routeRecovered',
      'truckStart',
      'truckStart',
      'truckArrive',
    ]);
  });

  test('live order events play each cue once and share claims with the frame diff', () => {
    const sim = SimClass.newGame(SEED);
    const h = makeHarness(sim);
    const spot = setupTruckAtStop(sim, h.actions);
    h.director.update(false);
    h.plays.length = 0;

    // Add the first order: event plays orderAdd; the frame diff stays quiet.
    expect(h.actions.addOrderAt(spot.stationTile.x, spot.stationTile.y)).toEqual({ ok: true });
    expect(h.count('orderAdd')).toBe(1);
    const afterFirstAdd = JSON.stringify(sim.state);
    h.director.update(false);
    expect(h.count('orderAdd')).toBe(1);
    expect(JSON.stringify(sim.state)).toBe(afterFirstAdd);

    // Add a second order at the stop entry tile.
    expect(h.actions.addOrderAt(spot.entry.x, spot.entry.y)).toEqual({ ok: true });
    expect(h.count('orderAdd')).toBe(2);
    h.director.update(false);
    expect(h.count('orderAdd')).toBe(2);
    const truck = sim.state.truck;
    if (!truck) throw new Error('Truck missing');
    expect(truck.orders.length).toBe(2);

    // Replaying a recorded orderAdded event stays silent.
    const added = h.events.find((event) => event.type === 'orderAdded');
    expect(added).toBeDefined();
    if (added) h.director.handleSimEvent(added);
    expect(h.count('orderAdd')).toBe(2);

    // Toggle the load rule: orderLoad once, frame shares the claim.
    expect(h.actions.toggleOrderLoad(0)).toEqual({ ok: true });
    expect(h.count('orderLoad')).toBe(1);
    h.director.update(false);
    expect(h.count('orderLoad')).toBe(1);

    // Move an order: orderMove once, frame move detection shares the claim.
    expect(h.actions.moveOrder(0, 1)).toEqual({ ok: true });
    expect(h.count('orderMove')).toBe(1);
    h.director.update(false);
    expect(h.count('orderMove')).toBe(1);

    // Remove one of two orders: orderRemove once, frame shares the claim.
    expect(h.actions.removeOrder(0)).toEqual({ ok: true });
    expect(h.count('orderRemove')).toBe(1);
    h.director.update(false);
    expect(h.count('orderRemove')).toBe(1);

    // Add two orders and clear all: ordersClear once, frame shares the claims.
    expect(h.actions.addOrderAt(spot.stationTile.x, spot.stationTile.y)).toEqual({ ok: true });
    expect(h.actions.addOrderAt(spot.entry.x, spot.entry.y)).toEqual({ ok: true });
    h.director.update(false);
    expect(h.actions.clearOrders()).toEqual({ ok: true });
    expect(h.count('ordersClear')).toBe(1);
    const afterClear = JSON.stringify(sim.state);
    h.director.update(false);
    expect(h.count('ordersClear')).toBe(1);
    expect(JSON.stringify(sim.state)).toBe(afterClear);
  });

  test('repeated same-tick order moves while paused each play orderMove and the frame diff stays quiet', () => {
    const sim = SimClass.newGame(SEED);
    const h = makeHarness(sim);
    const spot = setupTruckAtStop(sim, h.actions);
    expect(h.actions.addOrderAt(spot.stationTile.x, spot.stationTile.y)).toEqual({ ok: true });
    expect(h.actions.addOrderAt(spot.entry.x, spot.entry.y)).toEqual({ ok: true });
    h.director.update(false);
    h.director.update(true);
    h.plays.length = 0;

    // Three real moves at one frozen paused tick, ending in a repeated order.
    expect(h.actions.moveOrder(0, 1)).toEqual({ ok: true });
    expect(h.actions.moveOrder(0, 1)).toEqual({ ok: true });
    expect(h.actions.moveOrder(0, 1)).toEqual({ ok: true });
    expect(h.count('orderMove')).toBe(3);
    const afterMoves = JSON.stringify(sim.state);
    h.director.update(true);
    expect(h.count('orderMove')).toBe(3);
    h.director.update(false);
    expect(h.count('orderMove')).toBe(3);
    expect(JSON.stringify(sim.state)).toBe(afterMoves);
  });

  test('ghost and rebuilt order events map to ghostStop and stopRebuilt and share frame claims', () => {
    const sim = SimClass.newGame(SEED);
    const h = makeHarness(sim);
    const spot = setupTruckAtStop(sim, h.actions);
    expect(h.actions.addOrderAt(spot.stationTile.x, spot.stationTile.y)).toEqual({ ok: true });
    h.director.update(false);
    h.plays.length = 0;
    const order = sim.state.truck?.orders[0];
    if (!order) throw new Error('Order missing');

    // Event path: ghost plays ghostStop with the order delay once.
    order.status = 'ghost';
    advanceClock(sim);
    const ghostState = JSON.stringify(sim.state);
    emitRaw(h.bus, 'orderGhosted', { orderId: order.id }, simClockTick(sim.state));
    expect(h.count('ghostStop')).toBe(1);
    const ghost = h.plays.find((play) => play.name === 'ghostStop');
    expect(ghost?.opts?.delay).toBe(0.12);
    h.director.update(false);
    expect(h.count('ghostStop')).toBe(1);
    expect(JSON.stringify(sim.state)).toBe(ghostState);

    // Event path: rebuilt plays stopRebuilt once; the frame diff stays quiet.
    order.status = 'active';
    advanceClock(sim);
    emitRaw(h.bus, 'orderRebuilt', { orderId: order.id }, simClockTick(sim.state));
    expect(h.count('stopRebuilt')).toBe(1);
    h.director.update(false);
    expect(h.count('stopRebuilt')).toBe(1);

    // Frame fallback still works for the next ghost/rebuild cycle.
    order.status = 'ghost';
    advanceClock(sim);
    h.director.update(false);
    expect(h.count('ghostStop')).toBe(2);
    order.status = 'active';
    advanceClock(sim);
    h.director.update(false);
    expect(h.count('stopRebuilt')).toBe(2);
  });

  test('live deliveryPaid plays the delivery layers and first stinger once; frame diff and replay stay quiet', () => {
    const sim = SimClass.newGame(SEED);
    const h = makeHarness(sim);
    const { producer, buyer, road } = findDeliveryPair(sim);
    sim.state.money = 1_000_000;
    expect(h.actions.buildStation(producer.stationTile.x, producer.stationTile.y, 0)).toEqual({
      ok: true,
    });
    expect(h.actions.buildStation(buyer.stationTile.x, buyer.stationTile.y, 0)).toEqual({
      ok: true,
    });
    for (const tile of road) {
      expect(h.actions.buildRoad(tile.x, tile.y)).toEqual({ ok: true });
    }
    expect(h.actions.buyTruck(producer.entry.x, producer.entry.y)).toEqual({ ok: true });
    expect(h.actions.addOrderAt(producer.stationTile.x, producer.stationTile.y)).toEqual({
      ok: true,
    });
    expect(h.actions.addOrderAt(buyer.stationTile.x, buyer.stationTile.y)).toEqual({ ok: true });
    const truck = sim.state.truck;
    if (!truck) throw new Error('Truck missing');
    h.director.update(false);
    h.plays.length = 0;
    h.stingers.length = 0;

    const deliveries: SimEventLike[] = [];
    h.bus.subscribe('deliveryPaid', (event) => {
      deliveries.push(event);
    });
    let guard = 0;
    while (deliveries.length === 0 && guard < 8000) {
      h.actions.tick();
      h.director.update(false);
      guard++;
    }
    expect(deliveries.length).toBe(1);
    expect(truck.trips).toBe(1);
    // One delivery coin layer (plus an optional full-load accent), no double play.
    expect(h.count('coin')).toBe(1);
    expect(h.stingers).toEqual(['first']);

    const deliveredState = JSON.stringify(sim.state);
    // The frame diff sees the same paid trip and shares the delivery claim.
    h.director.update(false);
    expect(h.count('coin')).toBe(1);
    expect(h.stingers).toEqual(['first']);

    // Replaying the recorded delivery event is silent and never edits state.
    h.director.handleSimEvent(deliveries[0]);
    expect(h.count('coin')).toBe(1);
    expect(h.stingers).toEqual(['first']);
    expect(JSON.stringify(sim.state)).toBe(deliveredState);
  });

  test('delivery events respect pause and mute, spend claims and play first and payback stingers', () => {
    const sim = SimClass.newGame(SEED);
    const h = makeHarness(sim);
    const tile = findFreeTile(sim);
    h.actions.buildRoad(tile.x, tile.y);
    h.actions.buyTruck(tile.x, tile.y);
    h.director.update(false);
    h.plays.length = 0;
    h.stingers.length = 0;
    const truck = sim.state.truck;
    if (!truck) throw new Error('Truck missing');

    // Paused delivery: silent and no replay after resume.
    h.director.update(true);
    advanceClock(sim);
    const pausedTick = simClockTick(sim.state);
    const pausedEvent: SimEventLike = {
      type: 'deliveryPaid',
      tick: pausedTick,
      payload: {
        vehicleId: truck.id,
        cargoTypeId: 'grain',
        amount: 4,
        payment: 100,
        orderId: 9,
      },
    };
    h.director.handleSimEvent(pausedEvent);
    expect(h.names()).toEqual([]);
    expect(h.stingers).toEqual([]);
    h.director.update(false);
    h.director.handleSimEvent(pausedEvent);
    expect(h.names()).toEqual([]);
    expect(h.stingers).toEqual([]);

    // First delivery and payback: both stingers play once, the coin once.
    truck.trips = 1;
    truck.incomeTotal = 10_000_000;
    truck.runningCostTotal = 0;
    advanceClock(sim);
    emitRaw(
      h.bus,
      'deliveryPaid',
      { vehicleId: truck.id, cargoTypeId: 'grain', amount: 10, payment: 500, orderId: 10 },
      simClockTick(sim.state),
    );
    expect(h.count('coin')).toBe(1);
    expect(h.stingers).toEqual(['first', 'payback']);
    h.director.update(false);
    expect(h.count('coin')).toBe(1);
    expect(h.stingers).toEqual(['first', 'payback']);

    // Muted delivery: silent, claim spent, no replay after unmute.
    h.setMuted(true);
    truck.trips = 2;
    advanceClock(sim);
    const mutedEvent: SimEventLike = {
      type: 'deliveryPaid',
      tick: simClockTick(sim.state),
      payload: {
        vehicleId: truck.id,
        cargoTypeId: 'grain',
        amount: 5,
        payment: 250,
        orderId: 11,
      },
    };
    h.director.handleSimEvent(mutedEvent);
    expect(h.count('coin')).toBe(1);
    h.setMuted(false);
    h.director.update(false);
    h.director.handleSimEvent(mutedEvent);
    expect(h.count('coin')).toBe(1);

    // A later real delivery plays again after the gates open. A new cargo
    // type has its own cargo cue cooldown key.
    truck.trips = 3;
    advanceClock(sim);
    emitRaw(
      h.bus,
      'deliveryPaid',
      { vehicleId: truck.id, cargoTypeId: 'flour', amount: 5, payment: 250, orderId: 12 },
      simClockTick(sim.state),
    );
    expect(h.count('coin')).toBe(2);
    expect(h.stingers).toEqual(['first', 'payback']);
  });

  test('alert events and the waitingForRoute frame path share the alert cue and its 8 s cooldown', () => {
    const sim = SimClass.newGame(SEED);
    const h = makeHarness(sim);
    const tile = findFreeTile(sim);
    h.actions.buildRoad(tile.x, tile.y);
    h.actions.buyTruck(tile.x, tile.y);
    h.director.update(false);
    h.plays.length = 0;
    const truck = sim.state.truck;
    if (!truck) throw new Error('Truck missing');

    truck.status = 'waitingForRoute';
    truck.alert = 'Path changed on the way. Waiting for a route.';
    h.director.update(false);
    expect(h.count('alert')).toBe(1);

    // Same alert within 8 s: the frame path is quiet and the event shares it.
    h.director.update(false);
    expect(h.count('alert')).toBe(1);
    advanceClock(sim, 3);
    emitRaw(
      h.bus,
      'alertRaised',
      { vehicleId: truck.id, alert: truck.alert },
      simClockTick(sim.state),
    );
    expect(h.count('alert')).toBe(1);
    h.director.handleSimEvent({
      type: 'alertRaised',
      tick: simClockTick(sim.state),
      payload: { vehicleId: truck.id, alert: truck.alert },
    });
    expect(h.count('alert')).toBe(1);

    // After 8 s of game time the gentle alert repeats once.
    advanceClock(sim, ALERT_REPEAT_TICKS);
    h.director.update(false);
    expect(h.count('alert')).toBe(2);

    // A changed alert text is a new alert episode and plays at once.
    truck.alert = 'Stop is not available. Waiting for it to come back.';
    h.director.update(false);
    expect(h.count('alert')).toBe(3);

    // Paused alerts are silent and spend the claim so they never replay late.
    h.director.update(true);
    advanceClock(sim, ALERT_REPEAT_TICKS);
    truck.alert = 'Another stuck alert';
    emitRaw(
      h.bus,
      'vehicleStuck',
      { vehicleId: truck.id, alert: truck.alert },
      simClockTick(sim.state),
    );
    expect(h.count('alert')).toBe(3);
    h.director.update(true);
    h.director.update(false);
    expect(h.count('alert')).toBe(3);

    // An event-only alert for another vehicle plays while unpaused.
    advanceClock(sim);
    emitRaw(h.bus, 'vehicleStuck', { vehicleId: 99, alert: 'No route' }, simClockTick(sim.state));
    expect(h.count('alert')).toBe(4);
  });

  test('load resets hooks: recorded and stripped replays stay silent, same-tick actions play once and the generation bumps', () => {
    const sim = SimClass.newGame(SEED);
    const h = makeHarness(sim);
    const tile = findFreeTile(sim);
    h.actions.buildRoad(tile.x, tile.y);
    h.actions.buyTruck(tile.x, tile.y);
    h.director.update(false);
    h.plays.length = 0;

    // A cue and a recorded event before load at tick 0.
    const preLoad = emitRaw(h.bus, 'vehicleSold', { vehicleId: 1 }, 0);
    expect(h.count('coin')).toBe(1);

    const beforeLoad = JSON.stringify(sim.state);
    h.director.handleLoaded();
    expect(h.count('load')).toBe(1);
    expect(JSON.stringify(sim.state)).toBe(beforeLoad);

    // Same-state guard: a second report for the same state plays nothing.
    h.director.handleLoaded();
    expect(h.count('load')).toBe(1);

    // Recorded and stripped replays of the pre-load event stay silent.
    h.director.handleSimEvent(preLoad);
    h.director.handleSimEvent({ type: 'vehicleSold', tick: 0, payload: { vehicleId: 1 } });
    expect(h.count('coin')).toBe(1);

    // A new action at the loaded tick plays: the clock did not move while paused.
    emitRaw(h.bus, 'routeAssigned', { vehicleId: 1, routeId: 4 }, 0);
    expect(h.count('orderMove')).toBe(1);

    // New events after the load tick play on the fresh claim set.
    advanceClock(sim, 2);
    emitRaw(h.bus, 'vehicleSold', { vehicleId: 1 }, simClockTick(sim.state));
    expect(h.count('coin')).toBe(2);

    // Reload an earlier state: a recorded event from the abandoned later
    // timeline and stale ticks before the baseline stay silent.
    const early = JSON.parse(JSON.stringify(sim.state)) as GameState;
    advanceClock(sim, 3);
    const later = emitRaw(h.bus, 'vehicleSold', { vehicleId: 2 }, simClockTick(sim.state));
    expect(h.count('coin')).toBe(3);
    sim.loadState(early);
    const loadedJson = JSON.stringify(sim.state);
    h.director.handleLoaded();
    expect(h.count('load')).toBe(2);
    expect(JSON.stringify(sim.state)).toBe(loadedJson);
    h.director.handleLoaded();
    expect(h.count('load')).toBe(2);

    const loadedTick = simClockTick(sim.state);
    expect(loadedTick).toBe(2);
    h.director.handleSimEvent(later);
    h.director.handleSimEvent({ type: 'vehicleSold', tick: 1, payload: { vehicleId: 9 } });
    emitRaw(h.bus, 'vehicleSold', { vehicleId: 9 }, 1);
    expect(h.count('coin')).toBe(3);

    // A new event at the loaded tick still plays without moving the clock.
    h.director.handleSimEvent({
      type: 'routeAssigned',
      tick: loadedTick,
      payload: { vehicleId: 1, routeId: 9 },
    });
    expect(h.count('orderMove')).toBe(2);
    advanceClock(sim, 1);
    emitRaw(h.bus, 'vehicleSold', { vehicleId: 3 }, simClockTick(sim.state));
    expect(h.count('coin')).toBe(4);
  });

  test('CueLedger bounds keys and claims, shares claims and keeps stable event identities', () => {
    const ledger = new CueLedger();
    expect(ledger.baseline).toBeNull();
    expect(ledger.isStaleTick(5)).toBe(false);
    expect(ledger.claim('buy:1', 0)).toBe(true);
    expect(ledger.claim('buy:1', 0)).toBe(false);
    expect(ledger.hasClaim('buy:1')).toBe(true);
    expect(ledger.hasClaimSince('buy:', 0, 0)).toBe(true);
    expect(ledger.hasClaimSince('buy:', 1, 2)).toBe(false);

    expect(ledger.claimAlert(1, 'no route', 0)).toBe(true);
    expect(ledger.claimAlert(1, 'no route', ALERT_REPEAT_TICKS - 1)).toBe(false);
    expect(ledger.claimAlert(1, 'no route', ALERT_REPEAT_TICKS)).toBe(true);
    expect(ledger.claimAlert(2, 'no route', 1)).toBe(true);
    expect(ledger.claimAlert(1, 'other alert', 1)).toBe(true);

    ledger.release('buy:1');
    expect(ledger.hasClaim('buy:1')).toBe(false);
    expect(ledger.seenEvent('evt:before', 10, null, 'content:before')).toBe(false);

    const generation = ledger.generation;
    ledger.reset(20);
    expect(ledger.generation).toBe(generation + 1);
    expect(ledger.baseline).toBe(20);
    expect(ledger.isStaleTick(20)).toBe(false);
    expect(ledger.isStaleTick(19)).toBe(true);
    expect(ledger.isStaleTick(21)).toBe(false);
    expect(ledger.isStaleTick(undefined)).toBe(false);
    expect(ledger.claimCount).toBe(0);
    expect(ledger.eventKeyCount).toBe(1);

    // Consumed keys survive the reset: recorded and stripped replays of an old
    // event stay silent, while new content at the loaded tick is allowed.
    expect(ledger.seenEvent('evt:before', 21)).toBe(true);
    expect(ledger.seenEvent('evt:other', 21, 'content:before')).toBe(true);
    expect(ledger.seenEvent('evt:new', 21, 'content:new', 'content:new')).toBe(false);

    for (let i = 0; i < EVENT_KEY_LIMIT + 40; i++) ledger.seenEvent(`evt:${i}`, 21);
    expect(ledger.eventKeyCount).toBe(EVENT_KEY_LIMIT);
    expect(ledger.seenEvent(`evt:${EVENT_KEY_LIMIT + 39}`, 21)).toBe(true);
    for (let i = 0; i < CLAIM_LIMIT + 25; i++) ledger.claim(`claim:${i}`, 21);
    expect(ledger.claimCount).toBe(CLAIM_LIMIT);

    // Window claims: the first path wins, the other path is suppressed and a
    // path never suppresses itself.
    const w1 = new CueLedger();
    expect(w1.claimWindow('move:1:idle->driving:', 5, 'event', 4)).toBe(true);
    expect(w1.hasWindowClaim('move:1:idle->driving:', 'event', 4, 5)).toBe(true);
    expect(w1.claimWindow('move:1:idle->driving:', 5, 'frame', 4)).toBe(false);
    expect(w1.claimWindow('move:1:idle->driving:', 5, 'event', 5)).toBe(true);
    const w2 = new CueLedger();
    expect(w2.claimWindow('move:2:dwelling->driving:', 7, 'frame', 6)).toBe(true);
    expect(w2.claimWindow('move:2:dwelling->driving:', 7, 'event', 6)).toBe(false);

    const keyA = eventIdentityKey({
      type: 'orderAdded',
      tick: 4,
      sequence: 1,
      payload: { orderId: 2, stopId: 3 },
    });
    const keyB = eventIdentityKey({
      type: 'orderAdded',
      tick: 4,
      sequence: 1,
      payload: { stopId: 3, orderId: 2 },
    });
    expect(keyA).toBe(keyB);
    expect(
      eventIdentityKey({
        type: 'orderAdded',
        tick: 4,
        sequence: 2,
        payload: { orderId: 2, stopId: 3 },
      }),
    ).not.toBe(keyA);
    expect(eventIdentityKey({ type: 'orderAdded', tick: 5, payload: { orderId: 2 } })).not.toBe(
      keyA,
    );
    expect(
      eventContentKey({ type: 'orderAdded', tick: 4, sequence: 1, payload: { orderId: 2 } }),
    ).toBe(eventContentKey({ type: 'orderAdded', tick: 4, sequence: 9, payload: { orderId: 2 } }));
    expect(simClockTick({ day: 2, tickInDay: 3 })).toBe(2 * SETTINGS.ticksPerDay + 3);
    expect(simClockTick({})).toBe(0);
    expect(simClockTick(null)).toBe(0);
  });

  test('every mapped event type reaches a handler, plays its cue once and ignores a replay without mutating state', () => {
    const routeSetTypes = [
      'routeAssigned',
      'routeSet',
      'routeChanged',
      'vehicleRouteAssigned',
      'vehicleRouteChanged',
    ];
    const routeClearTypes = [
      'routeCleared',
      'routeRemoved',
      'routeUnassigned',
      'vehicleRouteCleared',
    ];
    const routeRecoverTypes = ['routeRecovered', 'vehicleRouteRecovered'];
    const routeArriveTypes = ['vehicleArrived', 'truckArrived', 'vehicleDwelling'];
    const ghostTypes = ['orderGhosted', 'orderGhost', 'ghostOrder'];
    const samples: Array<{ type: string; payload: Record<string, unknown>; expected: SoundName[] }> =
      [];
    for (const type of EVENT_TYPES_BY_CLASS.buy) {
      samples.push({ type, payload: { vehicleId: 1 }, expected: ['buyTruck'] });
    }
    for (const type of EVENT_TYPES_BY_CLASS.sell) {
      samples.push({ type, payload: { vehicleId: 1 }, expected: ['coin'] });
    }
    for (const type of EVENT_TYPES_BY_CLASS.route) {
      if (routeSetTypes.includes(type)) {
        samples.push({
          type,
          payload: { vehicleId: 1, routeId: 5 },
          expected: ['orderMove'],
        });
      } else if (routeClearTypes.includes(type)) {
        samples.push({
          type,
          payload: { vehicleId: 1, routeId: 5 },
          expected: ['ordersClear'],
        });
      } else if (routeRecoverTypes.includes(type)) {
        samples.push({
          type,
          payload: { vehicleId: 1 },
          expected: ['routeRecovered', 'truckStart'],
        });
      } else if (routeArriveTypes.includes(type)) {
        samples.push({ type, payload: { vehicleId: 1 }, expected: ['truckArrive'] });
      } else {
        samples.push({ type, payload: { vehicleId: 1 }, expected: ['truckStart'] });
      }
    }
    for (const type of EVENT_TYPES_BY_CLASS.order) {
      if (type === 'orderAdded') {
        samples.push({
          type,
          payload: { orderId: 1, stopId: 2 },
          expected: ['orderAdd'],
        });
      } else if (type === 'orderRemoved') {
        samples.push({
          type,
          payload: { orderId: 1, stopId: 2 },
          expected: ['ordersClear'],
        });
      } else if (type === 'orderMoved') {
        samples.push({
          type,
          payload: { orderId: 1, stopId: 2, from: 0, to: 1 },
          expected: ['orderMove'],
        });
      } else if (type === 'orderLoadChanged') {
        samples.push({ type, payload: { orderId: 1, load: 'full' }, expected: ['orderLoad'] });
      } else if (type === 'ordersCleared') {
        samples.push({ type, payload: { count: 2 }, expected: ['ordersClear'] });
      } else if (ghostTypes.includes(type)) {
        samples.push({ type, payload: { orderId: 1 }, expected: ['ghostStop'] });
      } else {
        samples.push({ type, payload: { orderId: 1 }, expected: ['stopRebuilt'] });
      }
    }
    for (const type of EVENT_TYPES_BY_CLASS.delivery) {
      samples.push({
        type,
        payload: { vehicleId: 1, cargoTypeId: 'grain', amount: 10, payment: 100 },
        expected: ['coin', 'uiClick'],
      });
    }
    for (const type of EVENT_TYPES_BY_CLASS.alert) {
      samples.push({ type, payload: { vehicleId: 1, alert: 'stuck' }, expected: ['alert'] });
    }

    const covered = new Set(samples.map((sample) => sample.type));
    for (const types of Object.values(EVENT_TYPES_BY_CLASS)) {
      for (const type of types) expect(covered.has(type)).toBe(true);
    }

    for (const sample of samples) {
      const truck = {
        id: 1,
        typeId: 'small_truck',
        status: 'idle',
        dwellReason: null,
        alert: null,
        cargo: null,
        trips: 0,
        orders: [],
      };
      const sim = {
        state: {
          roads: new Uint8Array([0, 0]),
          depots: [],
          stations: [],
          day: 0,
          tickInDay: 0,
          truck,
        },
        roadVersion: 0,
        structureVersion: 0,
        getTruckProfit: () => ({ paidBack: false }),
      } as unknown as Simulation;
      const plays: SoundName[] = [];
      const engine = {
        play: (name: SoundName) => {
          plays.push(name);
        },
        setEngine: () => {},
        isMuted: () => false,
        isHidden: () => false,
      };
      const music = { setState: () => {}, setPaused: () => {}, playStinger: () => {} };
      const bus = createEventBus();
      const director = new Director(
        sim,
        engine as unknown as AudioEngine,
        music as unknown as MusicEngine,
      );
      director.attachEventSource(bus as unknown as SimEventSource);
      const before = JSON.stringify(sim.state);
      const recorded = emitRaw(bus, sample.type, sample.payload, 0);
      expect({ type: sample.type, plays }).toEqual({ type: sample.type, plays: sample.expected });
      director.handleSimEvent(recorded);
      expect({ type: sample.type, plays }).toEqual({ type: sample.type, plays: sample.expected });
      expect(JSON.stringify(sim.state)).toBe(before);
    }
  });

  test('unknown and malformed events are ignored safely without touching state', () => {
    const sim = SimClass.newGame(SEED);
    const h = makeHarness(sim);
    const before = JSON.stringify(sim.state);
    emitRaw(h.bus, 'roadBuilt', { tiles: [], cost: 0, money: 0 }, 0);
    emitRaw(h.bus, 'deliveryPaid', { vehicleId: 5, amount: 0, cargoTypeId: 'grain' }, 0);
    expect(h.names()).toEqual([]);
    expect(() => {
      h.director.handleSimEvent(null as unknown as SimEventLike);
      h.director.handleSimEvent({ type: 'deliveryPaid' });
      h.director.handleSimEvent({ type: 'ordersCleared', payload: null });
      h.director.handleSimEvent({ type: 'notARealEvent', payload: { vehicleId: 1 } });
      h.director.update(false);
    }).not.toThrow();
    expect(h.names()).toEqual([]);
    expect(JSON.stringify(sim.state)).toBe(before);
  });
});
