import { AIRPORT_KIND_DEFS, type AirportKind } from '../air/airports';
import { STOP_KIND_FOR_TRANSPORT } from '../fleet/drafts';
import {
  createStopQueueState,
  detectQueueDeadlocks,
  readStopQueueState,
  sanitizeStopQueueState,
  type QueueDeadlockReport,
  type QueueEntry,
  type ReadonlyQueueEntry,
  type StopQueueState,
} from '../fleet/queueState';
import { isTransportKind, type TransportKind } from '../fleet/types';
import type { ActionResult, GameState } from '../types';
import { DOCK_KIND_DEFS, type DockKind } from '../water/docks';
import { readStopBaysState, type ReadonlyStopBayRecord } from './stops';

// RD-009 queues and bay reservation. Plain TypeScript, no Three.js.
//
// Stop capacities come from RD-008 multi-bay records on GameState.stopBays, plus the legacy
// live stops and stations (truck stops, rail stations, docks and airports) that older saves
// keep in their own lists. A vehicle requests a bay for its transport kind at a matching stop:
// - If a bay is free (and no earlier vehicle is waiting), it gets the lowest free bay with
//   status 'reserved'.
// - Otherwise it takes the next ticket and waits in arrival order with status 'waiting'.
// - Releasing a bay removes the holder and promotes the earliest waiting vehicle to the
//   lowest free bay. Service starts through beginService (reserved -> servicing).
//
// Queues are pure ticket/bay records. They never write roads, vehicle tiles or junction
// state, so waiting vehicles never block a junction. All four stop kinds (truck stops, rail
// stations, docks and airports) use the same queue rules (FLT-015). Vehicles may hold bays
// at other stops while waiting at one stop; detectStopQueueDeadlocks reports cycles via
// queueState.detectQueueDeadlocks. Queue updates are deterministic and sorted canonically
// before being stored on GameState.stopQueues, which saveGame/loadGame preserve as JSON.

export interface QueueRequestOptions {
  readonly arrivedTick?: number;
}

export interface QueueRequestResult extends ActionResult {
  entry?: ReadonlyQueueEntry;
  assignedBay?: number | null;
  // 0-based place among waiting vehicles at the stop, or null when the vehicle has a bay.
  queuePosition?: number | null;
  waitingBefore?: number;
  alreadyQueued?: boolean;
  deadlocked?: boolean;
}

export interface QueueServiceResult extends ActionResult {
  entry?: ReadonlyQueueEntry;
  alreadyServicing?: boolean;
}

export interface QueueReleaseResult extends ActionResult {
  released?: ReadonlyQueueEntry;
  freedBay?: number;
  promoted?: readonly ReadonlyQueueEntry[];
  deadlocked?: boolean;
}

export interface QueueLeaveResult extends ActionResult {
  removed?: ReadonlyQueueEntry;
}

export interface QueueAbandonResult extends ActionResult {
  removed?: ReadonlyQueueEntry;
  promoted?: readonly ReadonlyQueueEntry[];
  deadlocked?: boolean;
}

export interface StopQueueView {
  readonly stopId: number;
  readonly kind: ReadonlyStopBayRecord['kind'];
  readonly bays: number;
  // Reserved and servicing entries, sorted by bay index.
  readonly occupied: readonly ReadonlyQueueEntry[];
  // Waiting entries in service order (lowest ticket first).
  readonly waiting: readonly ReadonlyQueueEntry[];
  readonly freeBays: readonly number[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isPositiveInt(value: unknown): value is number {
  return isWhole(value) && value >= 1;
}

function freezeEntry(entry: Readonly<QueueEntry>): ReadonlyQueueEntry {
  return Object.freeze({
    vehicleId: entry.vehicleId,
    stopId: entry.stopId,
    transport: entry.transport,
    ticket: entry.ticket,
    status: entry.status,
    bay: entry.bay,
    arrivedTick: entry.arrivedTick,
  });
}

function compareCanonical(a: Readonly<QueueEntry>, b: Readonly<QueueEntry>): number {
  return a.stopId - b.stopId || a.ticket - b.ticket || a.vehicleId - b.vehicleId;
}

function sortEntries(queue: StopQueueState): void {
  queue.entries.sort(compareCanonical);
}

function waitingPosition(
  queue: StopQueueState | { readonly entries: readonly Readonly<QueueEntry>[] },
  stopId: number,
  vehicleId: number,
): number | null {
  const waiting = queue.entries
    .filter((entry) => entry.stopId === stopId && entry.status === 'waiting')
    .sort((a, b) => a.ticket - b.ticket || a.vehicleId - b.vehicleId);
  const index = waiting.findIndex((entry) => entry.vehicleId === vehicleId);
  return index === -1 ? null : index;
}

// Assign free bays at one stop to waiting entries in ticket order. Mutates queue entries.
function promoteWaitingAtStop(queue: StopQueueState, stopId: number, bays: number): ReadonlyQueueEntry[] {
  if (!isWhole(bays) || bays < 1) return [];
  const occupied = new Set<number>();
  for (const entry of queue.entries) {
    if (entry.stopId === stopId && entry.status !== 'waiting' && entry.bay !== null) {
      occupied.add(entry.bay);
    }
  }
  const freeBays: number[] = [];
  for (let bay = 0; bay < bays; bay++) {
    if (!occupied.has(bay)) freeBays.push(bay);
  }
  if (freeBays.length === 0) return [];
  const waiting = queue.entries
    .filter((entry) => entry.stopId === stopId && entry.status === 'waiting')
    .sort((a, b) => a.ticket - b.ticket || a.vehicleId - b.vehicleId);
  const promoted: ReadonlyQueueEntry[] = [];
  for (const bay of freeBays) {
    const next = waiting.shift();
    if (!next) break;
    next.status = 'reserved';
    next.bay = bay;
    promoted.push(freezeEntry(next));
  }
  return promoted;
}

interface QueueStop {
  readonly id: number;
  readonly kind: ReadonlyStopBayRecord['kind'];
  readonly bays: number;
}

interface PreparedQueue {
  readonly ok: true;
  readonly queue: StopQueueState;
  readonly stops: readonly QueueStop[];
}

interface PreparedQueueError {
  readonly ok: false;
  readonly error: string;
}

function isBayCount(value: unknown): value is number {
  return isWhole(value) && value >= 1 && value <= 4;
}

// Every stop that can hold a bay: RD-008 stopBays records first, then legacy truck stops,
// rail stations, docks and airports. The first record for an id wins.
function liveQueueStops(state: GameState): QueueStop[] {
  const byId = new Map<number, QueueStop>();
  const add = (id: unknown, kind: ReadonlyStopBayRecord['kind'], bays: unknown): void => {
    if (!isPositiveInt(id) || byId.has(id) || !isBayCount(bays)) return;
    byId.set(id, { id, kind, bays });
  };
  for (const stop of readStopBaysState(state)?.stops ?? []) add(stop.id, stop.kind, stop.bays);
  for (const station of Array.isArray(state.stations) ? state.stations : []) {
    if (!isRecord(station)) continue;
    add(station.id, 'truck_stop', 1);
  }
  for (const station of Array.isArray(state.railStations?.stations) ? state.railStations.stations : []) {
    if (!isRecord(station)) continue;
    add(station.id, 'rail_station', station.bays);
  }
  for (const dock of Array.isArray(state.docks?.docks) ? state.docks.docks : []) {
    if (!isRecord(dock)) continue;
    const def = DOCK_KIND_DEFS[dock.kind as DockKind];
    if (def?.role !== 'stop') continue;
    add(dock.id, 'dock', dock.bays);
  }
  for (const airport of Array.isArray(state.airports?.airports) ? state.airports.airports : []) {
    if (!isRecord(airport)) continue;
    const def = AIRPORT_KIND_DEFS[airport.kind as AirportKind];
    if (def?.role !== 'airport') continue;
    add(airport.id, 'airport', airport.bays);
  }
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

function prepareQueue(state: GameState): PreparedQueue | PreparedQueueError {
  if (!isRecord(state)) return { ok: false, error: 'Game state is missing.' };
  let queue: StopQueueState;
  if (state.stopQueues === undefined) {
    queue = createStopQueueState();
  } else {
    const clean = sanitizeStopQueueState(state.stopQueues);
    if (!clean) return { ok: false, error: 'Invalid stop queue state.' };
    queue = clean;
  }
  const stops = liveQueueStops(state);
  // Promote waiting vehicles when a loaded state has free bays.
  for (const stop of stops) promoteWaitingAtStop(queue, stop.id, stop.bays);
  sortEntries(queue);
  return { ok: true, queue, stops };
}

function findStop(
  prepared: PreparedQueue,
  stopId: unknown,
): { ok: true; stop: QueueStop } | { ok: false; error: string } {
  if (!isPositiveInt(stopId)) return { ok: false, error: 'Stop id must be a positive whole number.' };
  const stop = prepared.stops.find((candidate) => candidate.id === stopId);
  if (!stop) return { ok: false, error: `Unknown stop ${stopId}.` };
  return { ok: true, stop };
}

function stopCapacities(stops: readonly QueueStop[]): readonly { id: number; bays: number }[] {
  return stops.map((stop) => ({ id: stop.id, bays: stop.bays }));
}

function isDeadlocked(queue: StopQueueState, stops: readonly QueueStop[]): boolean {
  return detectQueueDeadlocks(queue, stopCapacities(stops)).deadlocked;
}

function queueRuntimeSnapshot(queue: StopQueueState): ReadonlyQueueEntry[] {
  return queue.entries
    .filter((entry) => entry.status !== 'waiting' && entry.bay !== null)
    .sort((a, b) => (a.bay as number) - (b.bay as number) || a.ticket - b.ticket)
    .map(freezeEntry);
}

/**
 * Promote waiting entries into any free bays and canonicalize the stored queue. Call after a
 * load or an external edit. Returns an error when the stored queue is invalid.
 */
export function syncStopQueues(state: GameState): ActionResult {
  const prepared = prepareQueue(state);
  if (!prepared.ok) return { ok: false, error: prepared.error };
  state.stopQueues = prepared.queue;
  return { ok: true };
}

/**
 * Request a bay for a vehicle at a stop matching its transport kind.
 * Free bay -> reserved (lowest free bay). Full stop -> waiting in ticket order.
 * Repeating a request for the same vehicle and stop returns the existing entry.
 */
export function requestBay(
  state: GameState,
  stopId: number,
  transport: TransportKind,
  vehicleId: number,
  options: QueueRequestOptions = {},
): QueueRequestResult {
  const prepared = prepareQueue(state);
  if (!prepared.ok) return { ok: false, error: prepared.error };
  const foundStop = findStop(prepared, stopId);
  if (!foundStop.ok) return { ok: false, error: foundStop.error };
  const stop = foundStop.stop;
  if (!isTransportKind(transport)) {
    return { ok: false, error: `Unknown transport: ${String(transport)}.` };
  }
  const expectedKind = STOP_KIND_FOR_TRANSPORT[transport];
  if (stop.kind !== expectedKind) {
    const article = expectedKind === 'airport' ? 'an' : 'a';
    return {
      ok: false,
      error: `Transport ${transport} needs ${article} ${expectedKind}, not ${stop.kind}.`,
    };
  }
  if (!isPositiveInt(vehicleId)) {
    return { ok: false, error: 'Vehicle id must be a positive whole number.' };
  }
  if (!isRecord(options)) {
    return { ok: false, error: 'Queue request options must be an object.' };
  }
  const arrivedTick = options.arrivedTick ?? 0;
  if (!isWhole(arrivedTick) || arrivedTick < 0) {
    return { ok: false, error: 'arrivedTick must be a non-negative whole number.' };
  }

  const queue = prepared.queue;
  const existing = queue.entries.find(
    (entry) => entry.stopId === stopId && entry.vehicleId === vehicleId,
  );
  if (existing) {
    sortEntries(queue);
    state.stopQueues = queue;
    const position = existing.status === 'waiting' ? waitingPosition(queue, stopId, vehicleId) : null;
    return {
      ok: true,
      entry: freezeEntry(existing),
      assignedBay: existing.bay,
      queuePosition: position,
      waitingBefore: position ?? 0,
      alreadyQueued: true,
      deadlocked: isDeadlocked(queue, prepared.stops),
    };
  }
  const otherWaiting = queue.entries.find(
    (entry) =>
      entry.vehicleId === vehicleId &&
      entry.status === 'waiting' &&
      entry.stopId !== stopId,
  );
  if (otherWaiting) {
    return {
      ok: false,
      error: `Vehicle ${vehicleId} is already waiting at stop ${otherWaiting.stopId}.`,
    };
  }

  const entry: QueueEntry = {
    vehicleId,
    stopId,
    transport,
    ticket: queue.nextTicket,
    status: 'waiting',
    bay: null,
    arrivedTick,
  };
  queue.nextTicket += 1;
  queue.entries.push(entry);
  promoteWaitingAtStop(queue, stopId, stop.bays);
  sortEntries(queue);
  const finalEntry = queue.entries.find(
    (candidate) => candidate.stopId === stopId && candidate.vehicleId === vehicleId,
  ) as QueueEntry;
  state.stopQueues = queue;
  const position = finalEntry.status === 'waiting' ? waitingPosition(queue, stopId, vehicleId) : null;
  return {
    ok: true,
    entry: freezeEntry(finalEntry),
    assignedBay: finalEntry.bay,
    queuePosition: position,
    waitingBefore: position ?? 0,
    alreadyQueued: false,
    deadlocked: isDeadlocked(queue, prepared.stops),
  };
}

/** Move a reserved bay into service. */
export function beginService(
  state: GameState,
  stopId: number,
  vehicleId: number,
): QueueServiceResult {
  const prepared = prepareQueue(state);
  if (!prepared.ok) return { ok: false, error: prepared.error };
  const foundStop = findStop(prepared, stopId);
  if (!foundStop.ok) return { ok: false, error: foundStop.error };
  if (!isPositiveInt(vehicleId)) {
    return { ok: false, error: 'Vehicle id must be a positive whole number.' };
  }
  const queue = prepared.queue;
  const entry = queue.entries.find(
    (candidate) => candidate.stopId === stopId && candidate.vehicleId === vehicleId,
  );
  if (!entry) {
    return { ok: false, error: `Vehicle ${vehicleId} is not queued at stop ${stopId}.` };
  }
  if (entry.status === 'waiting') {
    return { ok: false, error: `Vehicle ${vehicleId} has no reserved bay at stop ${stopId}.` };
  }
  if (entry.status === 'servicing') {
    state.stopQueues = queue;
    return { ok: true, entry: freezeEntry(entry), alreadyServicing: true };
  }
  entry.status = 'servicing';
  sortEntries(queue);
  state.stopQueues = queue;
  return { ok: true, entry: freezeEntry(entry), alreadyServicing: false };
}

/**
 * Release a reserved or servicing bay, then promote the earliest waiting vehicle to the
 * freed bay. Waiting vehicles at the stop move up in ticket order.
 */
export function releaseBay(
  state: GameState,
  stopId: number,
  vehicleId: number,
): QueueReleaseResult {
  const prepared = prepareQueue(state);
  if (!prepared.ok) return { ok: false, error: prepared.error };
  const foundStop = findStop(prepared, stopId);
  if (!foundStop.ok) return { ok: false, error: foundStop.error };
  if (!isPositiveInt(vehicleId)) {
    return { ok: false, error: 'Vehicle id must be a positive whole number.' };
  }
  const queue = prepared.queue;
  const index = queue.entries.findIndex(
    (entry) => entry.stopId === stopId && entry.vehicleId === vehicleId,
  );
  if (index === -1) {
    return { ok: false, error: `Vehicle ${vehicleId} is not queued at stop ${stopId}.` };
  }
  const entry = queue.entries[index];
  if (entry.status === 'waiting') {
    return {
      ok: false,
      error: `Vehicle ${vehicleId} is waiting at stop ${stopId}, not holding a bay.`,
    };
  }
  queue.entries.splice(index, 1);
  const promoted = promoteWaitingAtStop(queue, stopId, foundStop.stop.bays);
  sortEntries(queue);
  state.stopQueues = queue;
  return {
    ok: true,
    released: freezeEntry(entry),
    freedBay: entry.bay as number,
    promoted: Object.freeze(promoted),
    deadlocked: isDeadlocked(queue, prepared.stops),
  };
}

/**
 * Remove any queue entry for a vehicle at a stop, whatever its status. Promotes the next
 * waiting vehicle when the stop still exists. Used for stale entries after a vehicle leaves
 * or a stop is removed.
 */
export function abandonBay(
  state: GameState,
  stopId: number,
  vehicleId: number,
): QueueAbandonResult {
  const prepared = prepareQueue(state);
  if (!prepared.ok) return { ok: false, error: prepared.error };
  if (!isPositiveInt(stopId) || !isPositiveInt(vehicleId)) {
    return { ok: false, error: 'Stop and vehicle ids must be positive whole numbers.' };
  }
  const queue = prepared.queue;
  const index = queue.entries.findIndex(
    (entry) => entry.stopId === stopId && entry.vehicleId === vehicleId,
  );
  if (index === -1) return { ok: true, promoted: Object.freeze([]) };
  const [entry] = queue.entries.splice(index, 1);
  const foundStop = findStop(prepared, stopId);
  const promoted = foundStop.ok ? promoteWaitingAtStop(queue, stopId, foundStop.stop.bays) : [];
  sortEntries(queue);
  state.stopQueues = queue;
  return {
    ok: true,
    removed: freezeEntry(entry),
    promoted: Object.freeze(promoted),
    deadlocked: foundStop.ok ? isDeadlocked(queue, prepared.stops) : false,
  };
}

/** Cancel a waiting request without changing any bay. */
export function leaveQueue(
  state: GameState,
  stopId: number,
  vehicleId: number,
): QueueLeaveResult {
  const prepared = prepareQueue(state);
  if (!prepared.ok) return { ok: false, error: prepared.error };
  const foundStop = findStop(prepared, stopId);
  if (!foundStop.ok) return { ok: false, error: foundStop.error };
  if (!isPositiveInt(vehicleId)) {
    return { ok: false, error: 'Vehicle id must be a positive whole number.' };
  }
  const queue = prepared.queue;
  const index = queue.entries.findIndex(
    (entry) => entry.stopId === stopId && entry.vehicleId === vehicleId,
  );
  if (index === -1) {
    return { ok: false, error: `Vehicle ${vehicleId} is not queued at stop ${stopId}.` };
  }
  const entry = queue.entries[index];
  if (entry.status !== 'waiting') {
    return {
      ok: false,
      error: `Vehicle ${vehicleId} holds a bay at stop ${stopId}; release it instead.`,
    };
  }
  queue.entries.splice(index, 1);
  sortEntries(queue);
  state.stopQueues = queue;
  return { ok: true, removed: freezeEntry(entry) };
}

/** Read-only queue entry for one vehicle at one stop. */
export function getQueueEntry(
  state: GameState,
  stopId: number,
  vehicleId: number,
): ReadonlyQueueEntry | null {
  if (!isPositiveInt(stopId) || !isPositiveInt(vehicleId)) return null;
  const queue = readStopQueueState(state);
  if (!queue) return null;
  const found = queue.entries.find(
    (entry) => entry.stopId === stopId && entry.vehicleId === vehicleId,
  );
  return found ? freezeEntry(found) : null;
}

/** Waiting position (0 = next) for a vehicle, or null when it is not waiting. */
export function getStopQueuePosition(
  state: GameState,
  stopId: number,
  vehicleId: number,
): number | null {
  if (!isPositiveInt(stopId) || !isPositiveInt(vehicleId)) return null;
  const queue = readStopQueueState(state);
  if (!queue) return null;
  return waitingPosition(queue, stopId, vehicleId);
}

/** Occupied bays, waiting line and free bays for one stop, or null for an unknown stop. */
export function getStopQueue(state: GameState, stopId: number): StopQueueView | null {
  if (!isPositiveInt(stopId)) return null;
  if (!isRecord(state)) return null;
  const stops = liveQueueStops(state);
  const stop = stops.find((candidate) => candidate.id === stopId);
  if (!stop) return null;
  const queueSnapshot = readStopQueueState(state);
  if (state.stopQueues !== undefined && queueSnapshot === null) return null;
  const entries = queueSnapshot?.entries ?? [];
  const atStop = entries.filter((entry) => entry.stopId === stopId);
  const occupied = atStop
    .filter((entry) => entry.status !== 'waiting' && entry.bay !== null)
    .sort((a, b) => (a.bay as number) - (b.bay as number) || a.ticket - b.ticket)
    .map(freezeEntry);
  const waiting = atStop
    .filter((entry) => entry.status === 'waiting')
    .sort((a, b) => a.ticket - b.ticket || a.vehicleId - b.vehicleId)
    .map(freezeEntry);
  const used = new Set(occupied.map((entry) => entry.bay as number));
  const freeBays: number[] = [];
  for (let bay = 0; bay < stop.bays; bay++) if (!used.has(bay)) freeBays.push(bay);
  return Object.freeze({
    stopId,
    kind: stop.kind,
    bays: stop.bays,
    occupied: Object.freeze(occupied),
    waiting: Object.freeze(waiting),
    freeBays: Object.freeze(freeBays),
  });
}

/** Deadlock report for the whole queue state, using live stop bay counts. */
export function detectStopQueueDeadlocks(state: GameState): QueueDeadlockReport {
  if (!isRecord(state)) throw new Error('Game state is missing.');
  let queue: StopQueueState;
  if (state.stopQueues === undefined) {
    queue = createStopQueueState();
  } else {
    const clean = sanitizeStopQueueState(state.stopQueues);
    if (!clean) throw new Error('Invalid stop queue state.');
    queue = clean;
  }
  return detectQueueDeadlocks(queue, stopCapacities(liveQueueStops(state)));
}

/** Snapshot of the canonical queue state (without normalizing promotions). */
export function readStopQueue(state: GameState): Readonly<{ version: 1; nextTicket: number; entries: readonly ReadonlyQueueEntry[] }> | null {
  return readStopQueueState(state);
}

// Re-export a small read-only helper used by tests and UI panels.
export { queueRuntimeSnapshot };
