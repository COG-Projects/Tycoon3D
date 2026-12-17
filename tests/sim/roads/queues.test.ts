import { describe, expect, test } from 'bun:test';
import { loadGame, saveGame } from '../../../src/save';
import {
  createStopQueueState,
  detectQueueDeadlocks,
  ensureStopQueueState,
  getQueueStateEntry,
  isStopQueueState,
  parseStopQueueState,
  readStopQueueState,
  sanitizeStopQueueState,
  serializeStopQueueState,
  setStopQueueState,
  STOP_QUEUE_STATE_VERSION,
  QUEUE_STATE_RULES,
  type QueueEntry,
  type QueueStatus,
  type StopQueueState,
} from '../../../src/sim/fleet/queueState';
import type { TransportKind } from '../../../src/sim/fleet/types';
import {
  beginService,
  detectStopQueueDeadlocks,
  getQueueEntry,
  getStopQueue,
  getStopQueuePosition,
  leaveQueue,
  queueRuntimeSnapshot,
  readStopQueue,
  releaseBay,
  requestBay,
} from '../../../src/sim/roads/queues';
import { placeStop, type StopPlacementOptions } from '../../../src/sim/roads/stops';
import { SAVE_VERSION, Simulation } from '../../../src/sim/simulation';
import type { GameState, TileCoord } from '../../../src/sim/types';

function makeState(size = 16): GameState {
  return {
    mapSize: size,
    heights: new Array<number>(size * size).fill(1),
    roads: new Array<boolean>(size * size).fill(false),
    nextId: 1,
  } as unknown as GameState;
}

function placeTruckStop(state: GameState, x: number, y: number, bays = 1): number {
  const result = placeStop(state, {
    kind: 'truck_stop',
    tile: { x, y },
    orientation: 1,
    bays,
  });
  if (!result.ok || !result.stop) throw new Error(result.error ?? 'Truck stop placement failed');
  return result.stop.id;
}

function placeKind(
  state: GameState,
  kind: 'rail_station' | 'dock' | 'airport',
  x: number,
  y: number,
  bays: number,
  options: StopPlacementOptions = {},
): number {
  const result = placeStop(state, { kind, tile: { x, y }, orientation: 1, bays }, options);
  if (!result.ok || !result.stop) throw new Error(result.error ?? `${kind} placement failed`);
  return result.stop.id;
}

function makeQueueWorld(): {
  state: GameState;
  oneBay: number;
  otherOneBay: number;
  fourBay: number;
  twoBay: number;
  rail: number;
  dock: number;
  airport: number;
} {
  const state = makeState(16);
  // Water tile in front of the dock at (13, 10), facing east.
  state.heights[10 * 16 + 14] = 0;
  const oneBay = placeTruckStop(state, 2, 2, 1);
  const otherOneBay = placeTruckStop(state, 2, 6, 1);
  const fourBay = placeTruckStop(state, 2, 10, 4);
  const twoBay = placeTruckStop(state, 8, 2, 2);
  const rail = placeKind(state, 'rail_station', 8, 6, 2, { trackTiles: [{ x: 9, y: 6 }] });
  const dock = placeKind(state, 'dock', 13, 10, 2);
  const airport = placeKind(state, 'airport', 5, 12, 2);
  return { state, oneBay, otherOneBay, fourBay, twoBay, rail, dock, airport };
}

function qEntry(
  vehicleId: number,
  stopId: number,
  ticket: number,
  status: QueueStatus,
  bay: number | null,
  transport: TransportKind = 'truck',
  arrivedTick = 0,
): QueueEntry {
  return { vehicleId, stopId, transport, ticket, status, bay, arrivedTick };
}

interface MemoryStorage {
  restore: () => void;
}

function installMemoryStorage(): MemoryStorage {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  const previous = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = mockStorage;
  return {
    restore: () => {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const index = sim.index(x, y);
  if (sim.state.heights[index] <= 0) return false;
  if (sim.state.roads[index]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findVerticalFreeLand(sim: Simulation): TileCoord {
  for (let y = 2; y < sim.size - 2; y++) {
    for (let x = 1; x < sim.size - 1; x++) {
      if (
        isFreeLand(sim, x, y) &&
        isFreeLand(sim, x, y - 1) &&
        isFreeLand(sim, x, y + 1)
      ) {
        return { x, y };
      }
    }
  }
  throw new Error('Generated map has no three-tile free land column');
}

describe('RD-009 truck queues and bay reservation', () => {
  test('two trucks: one bay reserves for the first and queues the second, then promotes on release', () => {
    const { state, oneBay } = makeQueueWorld();
    expect(oneBay).toBe(1);

    const first = requestBay(state, oneBay, 'truck', 1, { arrivedTick: 5 });
    expect(first).toMatchObject({
      ok: true,
      assignedBay: 0,
      queuePosition: null,
      waitingBefore: 0,
      alreadyQueued: false,
      deadlocked: false,
      entry: {
        vehicleId: 1,
        stopId: oneBay,
        transport: 'truck',
        ticket: 1,
        status: 'reserved',
        bay: 0,
        arrivedTick: 5,
      },
    });
    expect(Object.isFrozen(first.entry)).toBe(true);

    const second = requestBay(state, oneBay, 'truck', 2, { arrivedTick: 6 });
    expect(second).toMatchObject({
      ok: true,
      assignedBay: null,
      queuePosition: 0,
      waitingBefore: 0,
      alreadyQueued: false,
      deadlocked: false,
      entry: {
        vehicleId: 2,
        stopId: oneBay,
        transport: 'truck',
        ticket: 2,
        status: 'waiting',
        bay: null,
        arrivedTick: 6,
      },
    });

    // Repeating a request returns the same ticket and does not allocate a new one.
    const repeated = requestBay(state, oneBay, 'truck', 2);
    expect(repeated.ok).toBe(true);
    expect(repeated.alreadyQueued).toBe(true);
    expect(repeated.entry?.ticket).toBe(2);
    expect(repeated.queuePosition).toBe(0);
    expect(state.stopQueues?.nextTicket).toBe(3);
    expect(requestBay(state, oneBay, 'truck', 1).alreadyQueued).toBe(true);

    const viewFull = getStopQueue(state, oneBay);
    expect(viewFull).toEqual({
      stopId: oneBay,
      kind: 'truck_stop',
      bays: 1,
      occupied: [first.entry!],
      waiting: [second.entry!],
      freeBays: [],
    });
    expect(Object.isFrozen(viewFull)).toBe(true);
    expect(getStopQueuePosition(state, oneBay, 1)).toBeNull();
    expect(getStopQueuePosition(state, oneBay, 2)).toBe(0);

    const service = beginService(state, oneBay, 1);
    expect(service.ok).toBe(true);
    expect(service.alreadyServicing).toBe(false);
    expect(service.entry).toMatchObject({ status: 'servicing', bay: 0 });
    const again = beginService(state, oneBay, 1);
    expect(again.ok).toBe(true);
    expect(again.alreadyServicing).toBe(true);

    const released = releaseBay(state, oneBay, 1);
    expect(released.ok).toBe(true);
    expect(released.released).toMatchObject({ vehicleId: 1, status: 'servicing', bay: 0 });
    expect(released.freedBay).toBe(0);
    expect(released.deadlocked).toBe(false);
    expect(released.promoted).toHaveLength(1);
    expect(released.promoted![0]).toMatchObject({
      vehicleId: 2,
      stopId: oneBay,
      ticket: 2,
      status: 'reserved',
      bay: 0,
    });

    expect(getQueueEntry(state, oneBay, 1)).toBeNull();
    expect(getQueueEntry(state, oneBay, 2)).toMatchObject({ status: 'reserved', bay: 0 });
    expect(getStopQueuePosition(state, oneBay, 2)).toBeNull();
    expect(getStopQueue(state, oneBay)).toEqual({
      stopId: oneBay,
      kind: 'truck_stop',
      bays: 1,
      occupied: [released.promoted![0]],
      waiting: [],
      freeBays: [],
    });

    // The promoted truck still has to begin service before it is servicing.
    expect(beginService(state, oneBay, 2)).toMatchObject({ ok: true, alreadyServicing: false });
    expect(getQueueEntry(state, oneBay, 2)?.status).toBe('servicing');
  });

  test('four trucks: four-bay terminal reserves bays in order and promotes the next waiting truck', () => {
    const { state, fourBay } = makeQueueWorld();
    expect(fourBay).toBe(3);

    for (let truck = 1; truck <= 4; truck++) {
      const result = requestBay(state, fourBay, 'truck', truck, { arrivedTick: truck });
      expect(result).toMatchObject({
        ok: true,
        assignedBay: truck - 1,
        queuePosition: null,
        alreadyQueued: false,
        deadlocked: false,
      });
      expect(result.entry).toMatchObject({
        vehicleId: truck,
        stopId: fourBay,
        ticket: truck,
        status: 'reserved',
        bay: truck - 1,
        arrivedTick: truck,
      });
    }
    expect(getStopQueue(state, fourBay)?.freeBays).toEqual([]);

    const fifth = requestBay(state, fourBay, 'truck', 5, { arrivedTick: 5 });
    expect(fifth).toMatchObject({
      ok: true,
      assignedBay: null,
      queuePosition: 0,
      waitingBefore: 0,
      entry: { vehicleId: 5, ticket: 5, status: 'waiting', bay: null },
    });
    const sixth = requestBay(state, fourBay, 'truck', 6, { arrivedTick: 6 });
    expect(sixth).toMatchObject({
      ok: true,
      assignedBay: null,
      queuePosition: 1,
      waitingBefore: 1,
      entry: { vehicleId: 6, ticket: 6, status: 'waiting', bay: null },
    });

    expect(beginService(state, fourBay, 2)).toMatchObject({ ok: true });
    const released = releaseBay(state, fourBay, 2);
    expect(released.ok).toBe(true);
    expect(released.freedBay).toBe(1);
    expect(released.promoted).toHaveLength(1);
    expect(released.promoted![0]).toMatchObject({ vehicleId: 5, ticket: 5, status: 'reserved', bay: 1 });
    expect(getStopQueuePosition(state, fourBay, 6)).toBe(0);

    const view = getStopQueue(state, fourBay);
    expect(view?.occupied.map((entry) => [entry.vehicleId, entry.bay, entry.status])).toEqual([
      [1, 0, 'reserved'],
      [5, 1, 'reserved'],
      [3, 2, 'reserved'],
      [4, 3, 'reserved'],
    ]);
    expect(view?.waiting.map((entry) => entry.vehicleId)).toEqual([6]);
    expect(view?.freeBays).toEqual([]);

    // The runtime snapshot lists occupied bays in bay order, not waiting vehicles.
    const snapshot = queueRuntimeSnapshot(state.stopQueues!);
    expect(snapshot.map((entry) => [entry.vehicleId, entry.bay])).toEqual([
      [1, 0],
      [5, 1],
      [3, 2],
      [4, 3],
    ]);
    expect(Object.isFrozen(snapshot[0])).toBe(true);

    // A waiting truck can leave the line without changing any bay.
    const left = leaveQueue(state, fourBay, 6);
    expect(left.ok).toBe(true);
    expect(left.removed).toMatchObject({ vehicleId: 6, ticket: 6, status: 'waiting' });
    expect(getQueueEntry(state, fourBay, 6)).toBeNull();
    expect(getStopQueue(state, fourBay)?.waiting).toEqual([]);
    expect(getStopQueue(state, fourBay)?.occupied.map((entry) => entry.vehicleId)).toEqual([1, 5, 3, 4]);
    expect(leaveQueue(state, fourBay, 6).ok).toBe(false);

    // Releasing a bay with nobody waiting leaves it free; the next truck takes the lowest free bay.
    const freed = releaseBay(state, fourBay, 4);
    expect(freed).toMatchObject({ ok: true, freedBay: 3, promoted: [] });
    expect(getStopQueue(state, fourBay)?.freeBays).toEqual([3]);
    const seventh = requestBay(state, fourBay, 'truck', 7);
    expect(seventh).toMatchObject({
      ok: true,
      assignedBay: 3,
      queuePosition: null,
      entry: { vehicleId: 7, ticket: 7, status: 'reserved', bay: 3 },
    });
    expect(state.stopQueues?.nextTicket).toBe(8);
  });

  test('full terminal: queue order by ticket, cars never touch roads, and promotions follow ticket order', () => {
    const { state, twoBay } = makeQueueWorld();
    const before = JSON.stringify({ ...state, stopQueues: undefined });
    expect((state as unknown as Record<string, unknown>).junctions).toBeUndefined();

    expect(requestBay(state, twoBay, 'truck', 1).assignedBay).toBe(0);
    expect(requestBay(state, twoBay, 'truck', 2).assignedBay).toBe(1);
    expect(requestBay(state, twoBay, 'truck', 3)).toMatchObject({ queuePosition: 0, assignedBay: null });
    expect(requestBay(state, twoBay, 'truck', 4)).toMatchObject({ queuePosition: 1, assignedBay: null });
    expect(requestBay(state, twoBay, 'truck', 5)).toMatchObject({ queuePosition: 2, assignedBay: null });

    // The full terminal view shows both bays occupied and three trucks waiting in arrival order.
    const full = getStopQueue(state, twoBay);
    expect(full?.bays).toBe(2);
    expect(full?.occupied.map((entry) => [entry.vehicleId, entry.bay])).toEqual([
      [1, 0],
      [2, 1],
    ]);
    expect(full?.waiting.map((entry) => [entry.vehicleId, entry.ticket])).toEqual([
      [3, 3],
      [4, 4],
      [5, 5],
    ]);
    expect(full?.freeBays).toEqual([]);

    // Requesting again for a truck that is already in the line keeps its place.
    const repeated = requestBay(state, twoBay, 'truck', 4);
    expect(repeated).toMatchObject({ ok: true, alreadyQueued: true, queuePosition: 1, assignedBay: null });
    expect(repeated.entry?.ticket).toBe(4);
    expect(state.stopQueues?.nextTicket).toBe(6);

    // Leave the middle of the line: the truck behind moves up, no bay changes.
    expect(leaveQueue(state, twoBay, 4)).toMatchObject({ ok: true, removed: { vehicleId: 4 } });
    expect(getStopQueuePosition(state, twoBay, 5)).toBe(1);
    expect(getStopQueue(state, twoBay)?.occupied.map((entry) => entry.vehicleId)).toEqual([1, 2]);

    // Releasing bay 0 promotes truck 3; releasing bay 1 promotes truck 5.
    const releaseFirst = releaseBay(state, twoBay, 1);
    expect(releaseFirst).toMatchObject({ ok: true, freedBay: 0 });
    expect(releaseFirst.promoted?.map((entry) => [entry.vehicleId, entry.bay])).toEqual([[3, 0]]);
    expect(getStopQueuePosition(state, twoBay, 5)).toBe(0);

    const releaseSecond = releaseBay(state, twoBay, 2);
    expect(releaseSecond).toMatchObject({ ok: true, freedBay: 1 });
    expect(releaseSecond.promoted?.map((entry) => [entry.vehicleId, entry.bay])).toEqual([[5, 1]]);
    expect(getStopQueue(state, twoBay)?.waiting).toEqual([]);
    expect(getStopQueue(state, twoBay)?.freeBays).toEqual([]);

    expect(releaseBay(state, twoBay, 3)).toMatchObject({ ok: true, freedBay: 0, promoted: [] });
    expect(getStopQueue(state, twoBay)?.freeBays).toEqual([0]);

    // Queue operations never change roads, vehicles or any field other than stopQueues.
    expect(JSON.stringify({ ...state, stopQueues: undefined })).toBe(before);
    expect(Object.keys(state).sort()).toEqual(['heights', 'mapSize', 'nextId', 'roads', 'stopBays', 'stopQueues']);
    expect(state.roads.every((road) => road === false)).toBe(true);
  });

  test('same queue rules apply to rail stations, docks and airports (FLT-015)', () => {
    const { state, oneBay, rail, dock, airport } = makeQueueWorld();
    expect(getStopQueue(state, rail)?.kind).toBe('rail_station');
    expect(getStopQueue(state, dock)?.kind).toBe('dock');
    expect(getStopQueue(state, airport)?.kind).toBe('airport');

    const cases: Array<{ stopId: number; transport: TransportKind; kind: string }> = [
      { stopId: rail, transport: 'train', kind: 'rail_station' },
      { stopId: dock, transport: 'boat', kind: 'dock' },
      { stopId: airport, transport: 'plane', kind: 'airport' },
    ];
    let vehicleId = 10;
    for (const item of cases) {
      const firstId = vehicleId++;
      const secondId = vehicleId++;
      const thirdId = vehicleId++;
      const first = requestBay(state, item.stopId, item.transport, firstId, { arrivedTick: 1 });
      expect(first).toMatchObject({ ok: true, assignedBay: 0, entry: { status: 'reserved', bay: 0 } });
      expect(first.entry?.transport).toBe(item.transport);

      const second = requestBay(state, item.stopId, item.transport, secondId, { arrivedTick: 2 });
      expect(second).toMatchObject({ ok: true, assignedBay: 1, entry: { status: 'reserved', bay: 1 } });

      const third = requestBay(state, item.stopId, item.transport, thirdId, { arrivedTick: 3 });
      expect(third).toMatchObject({ ok: true, assignedBay: null, queuePosition: 0 });
      expect(third.entry).toMatchObject({ status: 'waiting', bay: null, transport: item.transport });

      const view = getStopQueue(state, item.stopId);
      expect(view?.kind).toBe(item.kind);
      expect(view?.occupied.map((entry) => entry.transport)).toEqual([item.transport, item.transport]);
      expect(view?.waiting.map((entry) => entry.vehicleId)).toEqual([thirdId]);
      expect(view?.freeBays).toEqual([]);

      const released = releaseBay(state, item.stopId, firstId);
      expect(released).toMatchObject({ ok: true, freedBay: 0 });
      expect(released.promoted?.map((entry) => [entry.vehicleId, entry.bay, entry.status])).toEqual([
        [thirdId, 0, 'reserved'],
      ]);
      expect(beginService(state, item.stopId, thirdId)).toMatchObject({ ok: true, alreadyServicing: false });
    }

    // A vehicle must use the stop kind that matches its transport.
    expect(requestBay(state, oneBay, 'train', 90)).toMatchObject({
      ok: false,
      error: 'Transport train needs a rail_station, not truck_stop.',
    });
    expect(requestBay(state, dock, 'truck', 91)).toMatchObject({
      ok: false,
      error: 'Transport truck needs a truck_stop, not dock.',
    });
    expect(requestBay(state, airport, 'boat', 92)).toMatchObject({
      ok: false,
      error: 'Transport boat needs a dock, not airport.',
    });
    expect(requestBay(state, rail, 'plane', 93)).toMatchObject({
      ok: false,
      error: 'Transport plane needs an airport, not rail_station.',
    });
    expect(getQueueEntry(state, dock, 91)).toBeNull();
    expect(getQueueEntry(state, oneBay, 90)).toBeNull();

    // Ids that were rejected did not consume tickets or create entries.
    const ticketsBefore = state.stopQueues?.nextTicket;
    expect(requestBay(state, oneBay, 'steamroller' as TransportKind, 94).ok).toBe(false);
    expect(state.stopQueues?.nextTicket).toBe(ticketsBefore);
  });

  test('rejects bad input, conflicting requests and invalid stored queue state', () => {
    const { state, oneBay, otherOneBay } = makeQueueWorld();
    expect(requestBay(null as unknown as GameState, oneBay, 'truck', 1)).toEqual({
      ok: false,
      error: 'Game state is missing.',
    });
    expect(requestBay(state, 0, 'truck', 1).error).toContain('Stop id');
    expect(requestBay(state, 1.5, 'truck', 1).error).toContain('Stop id');
    expect(requestBay(state, 999, 'truck', 1)).toEqual({ ok: false, error: 'Unknown stop 999.' });
    expect(requestBay(state, oneBay, 'hovercraft' as TransportKind, 1).error).toContain('Unknown transport');
    expect(requestBay(state, oneBay, 'truck', 0).error).toContain('Vehicle id');
    expect(requestBay(state, oneBay, 'truck', -3).error).toContain('Vehicle id');
    expect(requestBay(state, oneBay, 'truck', 1.5).error).toContain('Vehicle id');
    expect(requestBay(state, oneBay, 'truck', 1, null as never)).toEqual({
      ok: false,
      error: 'Queue request options must be an object.',
    });
    expect(requestBay(state, oneBay, 'truck', 1, { arrivedTick: -1 }).error).toContain('arrivedTick');
    expect(requestBay(state, oneBay, 'truck', 1, { arrivedTick: 1.5 }).error).toContain('arrivedTick');
    expect(state.stopQueues).toBeUndefined();

    const first = requestBay(state, oneBay, 'truck', 1);
    expect(first.ok).toBe(true);
    expect(first.entry?.arrivedTick).toBe(0);

    // A truck holding a bay may request another stop (hold-and-wait), but it cannot wait at two stops.
    expect(requestBay(state, otherOneBay, 'truck', 1)).toMatchObject({
      ok: true,
      assignedBay: 0,
      entry: { stopId: otherOneBay, status: 'reserved', ticket: 2 },
    });
    const second = requestBay(state, otherOneBay, 'truck', 2);
    expect(second).toMatchObject({ ok: true, assignedBay: null, entry: { status: 'waiting', ticket: 3 } });
    expect(requestBay(state, oneBay, 'truck', 2)).toMatchObject({
      ok: false,
      error: `Vehicle 2 is already waiting at stop ${otherOneBay}.`,
    });

    // Service, release and leave each check the current queue status.
    expect(beginService(state, oneBay, 2).error).toContain('not queued');
    expect(releaseBay(state, oneBay, 2).error).toContain('not queued');
    expect(leaveQueue(state, oneBay, 2).error).toContain('not queued');
    const third = requestBay(state, oneBay, 'truck', 3);
    expect(third).toMatchObject({ ok: true, queuePosition: 0 });
    expect(beginService(state, oneBay, 3)).toMatchObject({
      ok: false,
      error: `Vehicle 3 has no reserved bay at stop ${oneBay}.`,
    });
    expect(releaseBay(state, oneBay, 3)).toMatchObject({
      ok: false,
      error: `Vehicle 3 is waiting at stop ${oneBay}, not holding a bay.`,
    });
    expect(leaveQueue(state, oneBay, 3).ok).toBe(true);
    expect(leaveQueue(state, oneBay, 1)).toMatchObject({
      ok: false,
      error: `Vehicle 1 holds a bay at stop ${oneBay}; release it instead.`,
    });
    expect(beginService(state, 999, 1)).toEqual({ ok: false, error: 'Unknown stop 999.' });
    expect(releaseBay(state, oneBay, 0).error).toContain('Vehicle id');
    expect(leaveQueue(state, 0, 1).error).toContain('Stop id');

    // Invalid stored queue state is rejected, not overwritten.
    const broken = makeState(16);
    const brokenStop = placeTruckStop(broken, 2, 2, 1);
    broken.stopQueues = { version: 2, nextTicket: 1, entries: [] } as unknown as StopQueueState;
    expect(requestBay(broken, brokenStop, 'truck', 1)).toEqual({
      ok: false,
      error: 'Invalid stop queue state.',
    });
    expect(beginService(broken, brokenStop, 1).error).toBe('Invalid stop queue state.');
    expect(releaseBay(broken, brokenStop, 1).error).toBe('Invalid stop queue state.');
    expect(leaveQueue(broken, brokenStop, 1).error).toBe('Invalid stop queue state.');
    expect(getStopQueue(broken, brokenStop)).toBeNull();
    expect(() => detectStopQueueDeadlocks(broken)).toThrow('Invalid stop queue state.');
    expect(broken.stopQueues).toEqual({ version: 2, nextTicket: 1, entries: [] });

    // Read helpers return null for bad ids and absent data instead of throwing.
    expect(getQueueEntry(state, 0, 1)).toBeNull();
    expect(getQueueEntry(state, oneBay, 0)).toBeNull();
    expect(getQueueEntry(state, oneBay, 999)).toBeNull();
    expect(getStopQueuePosition(state, oneBay, 0)).toBeNull();
    expect(getStopQueuePosition(state, 0, 1)).toBeNull();
    expect(getStopQueuePosition(state, oneBay, 999)).toBeNull();
    expect(getStopQueue(state, 0)).toBeNull();
    expect(getStopQueue(state, 999)).toBeNull();
    expect(getStopQueue(null as unknown as GameState, oneBay)).toBeNull();
    expect(getStopQueue(makeState(16), 1)).toBeNull();

    const emptyState = makeState(16);
    expect(readStopQueue(emptyState)).toBeNull();
    const emptyStop = placeTruckStop(emptyState, 2, 2, 2);
    expect(getStopQueue(emptyState, emptyStop)).toEqual({
      stopId: emptyStop,
      kind: 'truck_stop',
      bays: 2,
      occupied: [],
      waiting: [],
      freeBays: [0, 1],
    });
    expect(detectStopQueueDeadlocks(emptyState)).toEqual({
      deadlocked: false,
      vehicleIds: [],
      stopIds: [],
      edges: [],
      cycles: [],
    });
    expect(() => detectStopQueueDeadlocks(null as unknown as GameState)).toThrow('Game state is missing.');
  });

  test('queue state is deterministic, canonical and saved across saveGame and loadGame', () => {
    const { state, twoBay, oneBay } = makeQueueWorld();
    expect(requestBay(state, twoBay, 'truck', 4, { arrivedTick: 2 }).ok).toBe(true);
    expect(requestBay(state, oneBay, 'truck', 2, { arrivedTick: 1 }).ok).toBe(true);
    expect(requestBay(state, twoBay, 'truck', 1, { arrivedTick: 2 }).ok).toBe(true);
    expect(requestBay(state, oneBay, 'truck', 1, { arrivedTick: 1 }).ok).toBe(true);
    expect(requestBay(state, twoBay, 'truck', 3, { arrivedTick: 3 }).ok).toBe(true);
    expect(requestBay(state, twoBay, 'truck', 2, { arrivedTick: 3 }).ok).toBe(true);

    const stored = state.stopQueues!;
    expect(stored.version).toBe(STOP_QUEUE_STATE_VERSION);
    expect(stored.nextTicket).toBe(7);
    // Canonical order: stopId, then ticket, then vehicleId.
    expect(stored.entries.map((entry) => [entry.stopId, entry.vehicleId, entry.status, entry.bay])).toEqual([
      [oneBay, 2, 'reserved', 0],
      [oneBay, 1, 'waiting', null],
      [twoBay, 4, 'reserved', 0],
      [twoBay, 1, 'reserved', 1],
      [twoBay, 3, 'waiting', null],
      [twoBay, 2, 'waiting', null],
    ]);
    const serialized = serializeStopQueueState(stored);
    expect(serialized).toBe(JSON.stringify(stored));
    expect(JSON.parse(serialized)).toEqual(JSON.parse(JSON.stringify(stored)));

    // Replaying the same requests on a fresh world gives the same queue state, byte for byte.
    const replay = makeQueueWorld();
    expect(requestBay(replay.state, replay.twoBay, 'truck', 4, { arrivedTick: 2 }).ok).toBe(true);
    expect(requestBay(replay.state, replay.oneBay, 'truck', 2, { arrivedTick: 1 }).ok).toBe(true);
    expect(requestBay(replay.state, replay.twoBay, 'truck', 1, { arrivedTick: 2 }).ok).toBe(true);
    expect(requestBay(replay.state, replay.oneBay, 'truck', 1, { arrivedTick: 1 }).ok).toBe(true);
    expect(requestBay(replay.state, replay.twoBay, 'truck', 3, { arrivedTick: 3 }).ok).toBe(true);
    expect(requestBay(replay.state, replay.twoBay, 'truck', 2, { arrivedTick: 3 }).ok).toBe(true);
    expect(serializeStopQueueState(replay.state.stopQueues!)).toBe(serialized);
    expect(JSON.stringify(replay.state.stopQueues)).toBe(JSON.stringify(stored));

    // Reading is a clean frozen copy: changing the returned entries fails and clears nothing.
    const read = readStopQueueState(state);
    expect(read).not.toBeNull();
    expect(Object.isFrozen(read)).toBe(true);
    expect(Object.isFrozen(read!.entries)).toBe(true);
    expect(Object.isFrozen(read!.entries[0])).toBe(true);
    expect(serializeStopQueueState(read!)).toBe(serialized);
    expect(readStopQueue(state)?.nextTicket).toBe(7);
    expect(getQueueStateEntry(stored, twoBay, 3)).toMatchObject({ status: 'waiting', ticket: 5 });
    expect(getQueueStateEntry(stored, 999, 3)).toBeNull();

    // Save and load a live game: the queue state survives the v9 validator and JSON round-trip.
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(2024);
      const anchor = findVerticalFreeLand(sim);
      const placed = placeStop(sim.state, {
        kind: 'truck_stop',
        tile: anchor,
        orientation: 0,
        bays: 2,
        name: 'Queue Save Test',
      });
      expect(placed.ok).toBe(true);
      if (!placed.ok || !placed.stop) throw new Error('Placement failed');
      const stopId = placed.stop.id;

      expect(requestBay(sim.state, stopId, 'truck', 1, { arrivedTick: 10 })).toMatchObject({
        ok: true,
        assignedBay: 0,
      });
      expect(requestBay(sim.state, stopId, 'truck', 2, { arrivedTick: 11 })).toMatchObject({
        ok: true,
        assignedBay: 1,
      });
      expect(requestBay(sim.state, stopId, 'truck', 3, { arrivedTick: 12 })).toMatchObject({
        ok: true,
        queuePosition: 0,
      });
      expect(beginService(sim.state, stopId, 1)).toMatchObject({ ok: true });
      const savedSerialized = serializeStopQueueState(sim.state.stopQueues!);
      expect(savedSerialized).toContain('"status":"servicing"');
      expect(savedSerialized).toContain('"status":"waiting"');

      expect(saveGame(sim.state)).toEqual({ ok: true });
      expect(localStorage.getItem(`tycoon3d.save.v${SAVE_VERSION}`)).not.toBeNull();
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      const loadedState = loaded.state;
      expect(loadedState.stopQueues).toEqual(sim.state.stopQueues);
      expect(readStopQueueState(loadedState)).toEqual(readStopQueueState(sim.state));
      expect(serializeStopQueueState(loadedState.stopQueues!)).toBe(savedSerialized);
      expect(getStopQueue(loadedState, stopId)).toEqual(getStopQueue(sim.state, stopId));
      expect(detectStopQueueDeadlocks(loadedState)).toEqual({
        deadlocked: false,
        vehicleIds: [],
        stopIds: [],
        edges: [],
        cycles: [],
      });

      // The loaded queue continues to work: releasing truck 1 promotes truck 3 to bay 0.
      const released = releaseBay(loadedState, stopId, 1);
      expect(released).toMatchObject({ ok: true, freedBay: 0 });
      expect(released.promoted?.map((entry) => [entry.vehicleId, entry.bay, entry.status])).toEqual([
        [3, 0, 'reserved'],
      ]);
      expect(getStopQueue(loadedState, stopId)?.occupied.map((entry) => [entry.vehicleId, entry.bay])).toEqual([
        [3, 0],
        [2, 1],
      ]);
    } finally {
      storage.restore();
    }
  });

  test('queueState helpers sanitize, strictly validate, serialize and parse stored queues', () => {
    expect(STOP_QUEUE_STATE_VERSION).toBe(1);
    expect(QUEUE_STATE_RULES).toEqual({ maxBays: 4 });
    expect(Object.isFrozen(QUEUE_STATE_RULES)).toBe(true);
    expect(createStopQueueState()).toEqual({ version: 1, nextTicket: 1, entries: [] });
    expect(isStopQueueState(createStopQueueState())).toBe(true);
    expect(isStopQueueState(null)).toBe(false);
    expect(isStopQueueState({ version: 2, nextTicket: 1, entries: [] })).toBe(false);
    expect(isStopQueueState({ version: 1, nextTicket: 0, entries: [] })).toBe(false);

    const valid = {
      version: 1,
      nextTicket: 8,
      entries: [
        qEntry(1, 1, 1, 'reserved', 0),
        qEntry(2, 1, 2, 'waiting', null),
        qEntry(3, 1, 4, 'servicing', 1),
        qEntry(1, 2, 5, 'reserved', 0),
      ],
    };
    expect(isStopQueueState(valid)).toBe(true);
    const clean = sanitizeStopQueueState(valid)!;
    expect(clean.nextTicket).toBe(8);
    expect(clean.entries.map((entry) => [entry.stopId, entry.ticket, entry.vehicleId])).toEqual([
      [1, 1, 1],
      [1, 2, 2],
      [1, 4, 3],
      [2, 5, 1],
    ]);
    expect(isStopQueueState(clean)).toBe(true);
    // sanitize returns a copy, not the same object.
    expect(clean.entries[0]).not.toBe(valid.entries[0]);

    const dirty = {
      version: 1,
      nextTicket: 2,
      entries: [
        qEntry(1, 1, 1, 'reserved', 0),
        qEntry(2, 1, 1, 'waiting', null), // duplicate ticket, later vehicle loses
        qEntry(1, 1, 2, 'waiting', null), // duplicate pair and waiting where it holds a bay
        qEntry(3, 1, 3, 'reserved', 0), // duplicate bay at stop 1
        qEntry(4, 1, 4, 'waiting', 0), // waiting must have a null bay
        qEntry(5, 1, 5, 'reserved', 4), // bay 4 is out of range
        qEntry(6, 1, 6, 'waiting', null), // kept
        qEntry(6, 2, 7, 'waiting', null), // second waiting stop for vehicle 6 is dropped
        qEntry(7, 1, 8, 'waiting', null), // kept, moves nextTicket to 9
        'not an entry',
      ],
    };
    expect(isStopQueueState(dirty)).toBe(false);
    const cleaned = sanitizeStopQueueState(dirty)!;
    expect(cleaned.nextTicket).toBe(9);
    expect(cleaned.entries.map((entry) => [entry.vehicleId, entry.stopId, entry.ticket, entry.status])).toEqual([
      [1, 1, 1, 'reserved'],
      [6, 1, 6, 'waiting'],
      [7, 1, 8, 'waiting'],
    ]);
    expect(isStopQueueState(cleaned)).toBe(true);
    expect(sanitizeStopQueueState(null)).toBeNull();
    expect(sanitizeStopQueueState({ version: 1, nextTicket: 1 })).toBeNull();
    expect(sanitizeStopQueueState({ ...valid, nextTicket: 0 })).toBeNull();

    // Serialization is stable and strict parsing rejects malformed or corrupt data.
    const serialized = serializeStopQueueState(valid);
    expect(serialized).toBe(JSON.stringify(clean));
    const parsed = parseStopQueueState(serialized);
    expect(parsed).toEqual(clean);
    expect(serializeStopQueueState(parsed!)).toBe(serialized);
    expect(parseStopQueueState('{not json')).toBeNull();
    expect(parseStopQueueState(JSON.stringify({ ...clean, version: 2 }))).toBeNull();
    expect(parseStopQueueState(JSON.stringify({ ...clean, nextTicket: 1 }))).toBeNull();
    expect(
      parseStopQueueState(
        JSON.stringify({
          version: 1,
          nextTicket: 2,
          entries: [qEntry(1, 1, 1, 'waiting', 0)],
        }),
      ),
    ).toBeNull();
    expect(
      parseStopQueueState(
        JSON.stringify({
          version: 1,
          nextTicket: 3,
          entries: [qEntry(1, 1, 1, 'reserved', 0), qEntry(2, 1, 2, 'reserved', 0)],
        }),
      ),
    ).toBeNull();
    expect(() => serializeStopQueueState({ version: 2 } as never)).toThrow('Invalid stop queue state.');

    // set/get/ensure on a game state.
    const state = makeState(16);
    expect(readStopQueueState(state)).toBeNull();
    expect(setStopQueueState(state, { version: 2, nextTicket: 1, entries: [] })).toEqual({
      ok: false,
      error: 'Invalid stop queue state.',
    });
    expect(state.stopQueues).toBeUndefined();
    expect(setStopQueueState(state, valid)).toEqual({ ok: true });
    expect(state.stopQueues).toEqual(clean);
    expect(state.stopQueues).not.toBe(valid);
    expect(parseStopQueueState(serializeStopQueueState(state.stopQueues!))).toEqual(clean);

    const fresh = makeState(16);
    const ensured = ensureStopQueueState(fresh);
    expect(ensured).toEqual({ version: 1, nextTicket: 1, entries: [] });
    expect(Object.isFrozen(ensured)).toBe(true);
    expect(fresh.stopQueues).toEqual({ version: 1, nextTicket: 1, entries: [] });
    expect(() => ensureStopQueueState(null as unknown as GameState)).toThrow('Game state is missing.');
    expect(setStopQueueState(null as unknown as GameState, valid)).toEqual({
      ok: false,
      error: 'Game state is missing.',
    });
  });

  test('deadlock detection finds wait-for cycles, reports edges and clears after release', () => {
    const { state, oneBay, otherOneBay } = makeQueueWorld();
    const stopA = oneBay;
    const stopB = otherOneBay;

    expect(requestBay(state, stopA, 'truck', 1)).toMatchObject({ ok: true, assignedBay: 0, deadlocked: false });
    expect(requestBay(state, stopB, 'truck', 2)).toMatchObject({ ok: true, assignedBay: 0, deadlocked: false });

    // Truck 1 holds a bay at A and waits at B. Truck 2 holds B, so no cycle yet.
    const holdAndWait = requestBay(state, stopB, 'truck', 1);
    expect(holdAndWait).toMatchObject({
      ok: true,
      assignedBay: null,
      queuePosition: 0,
      deadlocked: false,
      entry: { stopId: stopB, status: 'waiting', ticket: 3 },
    });

    // Truck 2 waits at A, which truck 1 holds: a two-truck wait-for cycle.
    const cycleClosed = requestBay(state, stopA, 'truck', 2);
    expect(cycleClosed).toMatchObject({
      ok: true,
      assignedBay: null,
      queuePosition: 0,
      deadlocked: true,
      entry: { stopId: stopA, status: 'waiting', ticket: 4 },
    });
    const report = detectStopQueueDeadlocks(state);
    expect(report).toEqual({
      deadlocked: true,
      vehicleIds: [1, 2],
      stopIds: [stopA, stopB].sort((a, b) => a - b),
      edges: [
        { fromVehicleId: 1, toVehicleId: 2, stopId: stopB },
        { fromVehicleId: 2, toVehicleId: 1, stopId: stopA },
      ],
      cycles: [[1, 2]],
    });
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.cycles)).toBe(true);
    expect(Object.isFrozen(report.cycles[0])).toBe(true);

    // Re-requesting an existing entry while deadlocked still reports the deadlock.
    expect(requestBay(state, stopB, 'truck', 1)).toMatchObject({ ok: true, alreadyQueued: true, deadlocked: true });

    // Releasing truck 2's bay at B promotes truck 1 into that bay.
    const released = releaseBay(state, stopB, 2);
    expect(released.ok).toBe(true);
    expect(released.freedBay).toBe(0);
    expect(released.promoted?.map((entry) => [entry.vehicleId, entry.bay])).toEqual([[1, 0]]);
    expect(released.deadlocked).toBe(false);

    // Truck 1 now holds A and B and is not waiting, so truck 2's wait at A can clear.
    const after = detectStopQueueDeadlocks(state);
    expect(after).toEqual({
      deadlocked: false,
      vehicleIds: [],
      stopIds: [],
      edges: [],
      cycles: [],
    });
    expect(getQueueEntry(state, stopB, 1)).toMatchObject({ status: 'reserved', bay: 0 });
    expect(getQueueEntry(state, stopA, 2)).toMatchObject({ status: 'waiting', bay: null });

    // Releasing truck 1 at A promotes truck 2 and finishes the recovery.
    const finish = releaseBay(state, stopA, 1);
    expect(finish.ok).toBe(true);
    expect(finish.freedBay).toBe(0);
    expect(finish.promoted?.map((entry) => [entry.vehicleId, entry.bay])).toEqual([[2, 0]]);
    expect(finish.deadlocked).toBe(false);
    expect(getStopQueuePosition(state, stopA, 2)).toBeNull();
    expect(detectStopQueueDeadlocks(state).deadlocked).toBe(false);
  });

  test('deadlock detection handles three-truck cycles, no-false-positive cases and invalid capacities', () => {
    // Three trucks in a ring: 1 holds A waits B, 2 holds B waits C, 3 holds C waits A.
    const ring: StopQueueState = {
      version: 1,
      nextTicket: 7,
      entries: [
        qEntry(1, 1, 1, 'reserved', 0),
        qEntry(2, 2, 2, 'reserved', 0),
        qEntry(3, 3, 3, 'reserved', 0),
        qEntry(1, 2, 4, 'waiting', null),
        qEntry(2, 3, 5, 'waiting', null),
        qEntry(3, 1, 6, 'waiting', null),
      ],
    };
    expect(isStopQueueState(ring)).toBe(true);
    const capacities = [
      { id: 1, bays: 1 },
      { id: 2, bays: 1 },
      { id: 3, bays: 1 },
    ];
    expect(detectQueueDeadlocks(ring, capacities)).toEqual({
      deadlocked: true,
      vehicleIds: [1, 2, 3],
      stopIds: [1, 2, 3],
      edges: [
        { fromVehicleId: 1, toVehicleId: 2, stopId: 2 },
        { fromVehicleId: 2, toVehicleId: 3, stopId: 3 },
        { fromVehicleId: 3, toVehicleId: 1, stopId: 1 },
      ],
      cycles: [[1, 2, 3]],
    });

    // A single extra bay at any stop in the ring breaks the cycle.
    const withExtraBay = detectQueueDeadlocks(ring, [
      { id: 1, bays: 2 },
      { id: 2, bays: 1 },
      { id: 3, bays: 1 },
    ]);
    expect(withExtraBay).toEqual({ deadlocked: false, vehicleIds: [], stopIds: [], edges: [], cycles: [] });

    // Two independent cycles are both reported, canonically ordered.
    const twoCycles: StopQueueState = {
      version: 1,
      nextTicket: 9,
      entries: [
        qEntry(1, 1, 1, 'reserved', 0),
        qEntry(2, 2, 2, 'reserved', 0),
        qEntry(3, 3, 3, 'reserved', 0),
        qEntry(4, 4, 4, 'reserved', 0),
        qEntry(1, 2, 5, 'waiting', null),
        qEntry(2, 1, 6, 'waiting', null),
        qEntry(3, 4, 7, 'waiting', null),
        qEntry(4, 3, 8, 'waiting', null),
      ],
    };
    const cyclesReport = detectQueueDeadlocks(twoCycles, [
      { id: 1, bays: 1 },
      { id: 2, bays: 1 },
      { id: 3, bays: 1 },
      { id: 4, bays: 1 },
    ]);
    expect(cyclesReport.deadlocked).toBe(true);
    expect(cyclesReport.vehicleIds).toEqual([1, 2, 3, 4]);
    expect(cyclesReport.cycles).toEqual([
      [1, 2],
      [3, 4],
    ]);

    // A truck waiting behind a holder that can finish is not a deadlock.
    const simpleWait: StopQueueState = {
      version: 1,
      nextTicket: 3,
      entries: [qEntry(1, 1, 1, 'reserved', 0), qEntry(2, 1, 2, 'waiting', null)],
    };
    expect(detectQueueDeadlocks(simpleWait, [{ id: 1, bays: 1 }]).deadlocked).toBe(false);

    // A free bay at a multi-bay stop means the waiting truck can eventually enter.
    const freeBay: StopQueueState = {
      version: 1,
      nextTicket: 3,
      entries: [qEntry(1, 1, 1, 'servicing', 0), qEntry(2, 1, 2, 'waiting', null)],
    };
    expect(detectQueueDeadlocks(freeBay, [{ id: 1, bays: 2 }]).deadlocked).toBe(false);

    // Without stop capacities, a stop with no holders cannot be proven free.
    const unknownCapacity: StopQueueState = {
      version: 1,
      nextTicket: 2,
      entries: [qEntry(1, 9, 1, 'waiting', null)],
    };
    expect(detectQueueDeadlocks(unknownCapacity)).toEqual({
      deadlocked: true,
      vehicleIds: [1],
      stopIds: [9],
      edges: [],
      cycles: [],
    });
    expect(detectQueueDeadlocks(unknownCapacity, [{ id: 9, bays: 1 }]).deadlocked).toBe(false);

    // Invalid queue states and capacities throw clear errors.
    expect(() => detectQueueDeadlocks({ version: 2 } as never)).toThrow('Invalid stop queue state.');
    expect(() => detectQueueDeadlocks(simpleWait, 'bad' as never)).toThrow('Stop capacities must be a list.');
    for (const badStops of [
      [{ id: 1, bays: 0 }],
      [{ id: 1, bays: 5 }],
      [{ id: 1, bays: 1 }, { id: 1, bays: 1 }],
      [{ id: 0, bays: 1 }],
      [{ id: 1.5, bays: 1 }],
    ]) {
      expect(() => detectQueueDeadlocks(simpleWait, badStops as never)).toThrow(
        'Stop capacities need a unique positive id and 1-4 bays.',
      );
    }
  });
});
