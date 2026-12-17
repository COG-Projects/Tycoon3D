import type { GameState } from '../types';
import { isTransportKind, type TransportKind } from './types';

// RD-009 stop queue persistence and deadlock detection. Plain TypeScript, no Three.js.
//
// Queue state lives on the optional GameState.stopQueues field as plain JSON:
// { version: 1, nextTicket: number, entries: QueueEntry[] }. Each entry is one vehicle's
// request at one stop:
//   { vehicleId, stopId, transport, ticket, status, bay, arrivedTick }.
// - status 'waiting' has bay null and waits in ticket order for a free bay at the stop.
// - status 'reserved' has a bay index 0..3 and holds that bay until service starts/leaves.
// - status 'servicing' has a bay index and is being served; it still holds the bay.
// Entries are stored sorted by stopId, ticket, vehicleId so saving is deterministic.
//
// A vehicle may hold bays at more than one stop and wait at one other stop (hold-and-wait,
// for example a train occupying a platform while waiting to enter the next station). A
// vehicle may not wait at two stops at once, wait at the stop where it already holds a bay,
// or share a ticket/bay with another entry. Deadlocks are wait-for cycles among vehicles
// that hold bays while waiting for bays held by other stuck vehicles. Waiting vehicles,
// holders that can finish and free bays at non-full stops are eliminated before cycles are
// reported, so a free bay at a multi-bay terminal does not cause a false deadlock.

export const STOP_QUEUE_STATE_VERSION = 1 as const;
export const QUEUE_STATE_RULES = Object.freeze({
  maxBays: 4,
});
export const QUEUE_STATUSES = ['waiting', 'reserved', 'servicing'] as const;
export type QueueStatus = (typeof QUEUE_STATUSES)[number];

export interface QueueEntry {
  vehicleId: number;
  stopId: number;
  transport: TransportKind;
  // Monotonic arrival ticket. Lower tickets are served first.
  ticket: number;
  status: QueueStatus;
  // Bay index 0..3 for reserved/servicing, null while waiting.
  bay: number | null;
  // Deterministic tick supplied on arrival (for stats and reports).
  arrivedTick: number;
}

export interface StopQueueState {
  version: 1;
  // Next free arrival ticket. Tickets never repeat and never decrease.
  nextTicket: number;
  entries: QueueEntry[];
}

export interface ReadonlyQueueEntry {
  readonly vehicleId: number;
  readonly stopId: number;
  readonly transport: TransportKind;
  readonly ticket: number;
  readonly status: QueueStatus;
  readonly bay: number | null;
  readonly arrivedTick: number;
}

export interface ReadonlyStopQueueState {
  readonly version: 1;
  readonly nextTicket: number;
  readonly entries: readonly ReadonlyQueueEntry[];
}

export interface QueueStopCapacity {
  readonly id: number;
  readonly bays: number;
}

export interface QueueWaitEdge {
  readonly fromVehicleId: number;
  readonly toVehicleId: number;
  readonly stopId: number;
}

export interface QueueDeadlockReport {
  readonly deadlocked: boolean;
  // Every stuck waiting vehicle, ascending.
  readonly vehicleIds: readonly number[];
  // Stops where stuck vehicles are waiting, ascending.
  readonly stopIds: readonly number[];
  // Wait-for edges among stuck vehicles: waiting vehicle -> bay holder at the same stop.
  readonly edges: readonly QueueWaitEdge[];
  // Simple cycles among stuck vehicles, each canonicalized with its smallest vehicle first.
  readonly cycles: readonly (readonly number[])[];
}

declare module '../types' {
  interface GameState {
    stopQueues?: StopQueueState;
  }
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

export function isQueueStatus(value: unknown): value is QueueStatus {
  return typeof value === 'string' && (QUEUE_STATUSES as readonly string[]).includes(value);
}

function isQueueEntryShape(value: unknown): value is QueueEntry {
  if (!isRecord(value)) return false;
  if (!isPositiveInt(value.vehicleId) || !isPositiveInt(value.stopId)) return false;
  if (!isTransportKind(value.transport)) return false;
  if (!isPositiveInt(value.ticket)) return false;
  if (!isQueueStatus(value.status)) return false;
  if (!isWhole(value.arrivedTick) || value.arrivedTick < 0) return false;
  if (value.status === 'waiting') {
    return value.bay === null;
  }
  return (
    isWhole(value.bay) &&
    value.bay >= 0 &&
    value.bay < QUEUE_STATE_RULES.maxBays
  );
}

function copyEntry(entry: ReadonlyQueueEntry): QueueEntry {
  return {
    vehicleId: entry.vehicleId,
    stopId: entry.stopId,
    transport: entry.transport,
    ticket: entry.ticket,
    status: entry.status,
    bay: entry.bay,
    arrivedTick: entry.arrivedTick,
  };
}

function freezeEntry(entry: ReadonlyQueueEntry): ReadonlyQueueEntry {
  return Object.freeze(copyEntry(entry));
}

function compareCanonical(a: ReadonlyQueueEntry, b: ReadonlyQueueEntry): number {
  return a.stopId - b.stopId || a.ticket - b.ticket || a.vehicleId - b.vehicleId;
}

function compareTicketOrder(a: ReadonlyQueueEntry, b: ReadonlyQueueEntry): number {
  return a.ticket - b.ticket || a.stopId - b.stopId || a.vehicleId - b.vehicleId;
}

export function createStopQueueState(): StopQueueState {
  return {
    version: STOP_QUEUE_STATE_VERSION,
    nextTicket: 1,
    entries: [],
  };
}

function cloneQueueState(state: StopQueueState): StopQueueState {
  const entries = [...state.entries].sort(compareCanonical).map((entry) => copyEntry(entry));
  return {
    version: STOP_QUEUE_STATE_VERSION,
    nextTicket: state.nextTicket,
    entries,
  };
}

function freezeQueueState(state: StopQueueState): ReadonlyStopQueueState {
  const entries = [...state.entries].sort(compareCanonical).map((entry) => freezeEntry(entry));
  return Object.freeze({
    version: STOP_QUEUE_STATE_VERSION,
    nextTicket: state.nextTicket,
    entries: Object.freeze(entries),
  });
}

function validateWaitInvariants(entries: readonly QueueEntry[]): string | null {
  const waitingStopByVehicle = new Map<number, number>();
  const heldStopsByVehicle = new Map<number, Set<number>>();
  for (const entry of entries) {
    if (entry.status === 'waiting') {
      if (waitingStopByVehicle.has(entry.vehicleId)) {
        return 'A vehicle can wait at only one stop.';
      }
      waitingStopByVehicle.set(entry.vehicleId, entry.stopId);
    } else {
      const stops = heldStopsByVehicle.get(entry.vehicleId) ?? new Set<number>();
      stops.add(entry.stopId);
      heldStopsByVehicle.set(entry.vehicleId, stops);
    }
  }
  for (const [vehicleId, stopId] of waitingStopByVehicle) {
    if (heldStopsByVehicle.get(vehicleId)?.has(stopId)) {
      return 'A vehicle cannot wait at a stop where it already holds a bay.';
    }
  }
  return null;
}

/** Strict shape and invariant check for a stop queue state. */
export function isStopQueueState(value: unknown): value is StopQueueState {
  if (!isRecord(value)) return false;
  if (value.version !== STOP_QUEUE_STATE_VERSION) return false;
  if (!isPositiveInt(value.nextTicket)) return false;
  if (!Array.isArray(value.entries)) return false;
  if (!value.entries.every(isQueueEntryShape)) return false;
  const entries = value.entries as QueueEntry[];
  const tickets = new Set<number>();
  const pairs = new Set<string>();
  const bays = new Set<string>();
  for (const entry of entries) {
    if (entry.ticket >= value.nextTicket) return false;
    if (tickets.has(entry.ticket)) return false;
    tickets.add(entry.ticket);
    const pair = `${entry.vehicleId}:${entry.stopId}`;
    if (pairs.has(pair)) return false;
    pairs.add(pair);
    if (entry.status !== 'waiting') {
      const bayKey = `${entry.stopId}:${String(entry.bay)}`;
      if (bays.has(bayKey)) return false;
      bays.add(bayKey);
    }
  }
  return validateWaitInvariants(entries) === null;
}

// Clean copy of a queue state. Invalid entries, duplicate tickets/pairs/bays and conflicts
// are dropped (earlier tickets win); entries are sorted canonically. Returns null when the
// state wrapper itself is invalid.
export function sanitizeStopQueueState(value: unknown): StopQueueState | null {
  if (!isRecord(value) || value.version !== STOP_QUEUE_STATE_VERSION) return null;
  if (!isPositiveInt(value.nextTicket) || !Array.isArray(value.entries)) return null;
  const candidates: QueueEntry[] = [];
  for (const raw of value.entries) {
    if (isQueueEntryShape(raw)) candidates.push(copyEntry(raw));
  }
  candidates.sort(compareTicketOrder);
  const tickets = new Set<number>();
  const pairs = new Set<string>();
  const bays = new Set<string>();
  const filtered: QueueEntry[] = [];
  for (const entry of candidates) {
    if (tickets.has(entry.ticket)) continue;
    const pair = `${entry.vehicleId}:${entry.stopId}`;
    if (pairs.has(pair)) continue;
    if (entry.status !== 'waiting') {
      const bayKey = `${entry.stopId}:${String(entry.bay)}`;
      if (bays.has(bayKey)) continue;
      bays.add(bayKey);
    }
    tickets.add(entry.ticket);
    pairs.add(pair);
    filtered.push(entry);
  }
  // Enforce wait invariants in ticket order so earlier requests stay.
  const sortedByTicket = [...filtered].sort(compareTicketOrder);
  const waitingVehicle = new Set<number>();
  const waitingStopByVehicle = new Map<number, number>();
  const heldStopsByVehicle = new Map<number, Set<number>>();
  const kept: QueueEntry[] = [];
  for (const entry of sortedByTicket) {
    if (entry.status === 'waiting') {
      if (waitingVehicle.has(entry.vehicleId)) continue;
      if (heldStopsByVehicle.get(entry.vehicleId)?.has(entry.stopId)) continue;
      waitingVehicle.add(entry.vehicleId);
      waitingStopByVehicle.set(entry.vehicleId, entry.stopId);
      kept.push(entry);
    } else {
      if (waitingStopByVehicle.get(entry.vehicleId) === entry.stopId) continue;
      const stops = heldStopsByVehicle.get(entry.vehicleId) ?? new Set<number>();
      stops.add(entry.stopId);
      heldStopsByVehicle.set(entry.vehicleId, stops);
      kept.push(entry);
    }
  }
  kept.sort(compareCanonical);
  let maxTicket = 0;
  for (const entry of kept) if (entry.ticket > maxTicket) maxTicket = entry.ticket;
  return {
    version: STOP_QUEUE_STATE_VERSION,
    nextTicket: Math.max(value.nextTicket, maxTicket + 1),
    entries: kept,
  };
}

/** Read the stored queue state without changing it. Null when absent or invalid. */
export function readStopQueueState(state: GameState): ReadonlyStopQueueState | null {
  if (!isRecord(state) || state.stopQueues === undefined) return null;
  const clean = sanitizeStopQueueState(state.stopQueues);
  return clean ? freezeQueueState(clean) : null;
}

/** Return a frozen clean copy, creating an empty state when absent or invalid. */
export function ensureStopQueueState(state: GameState): ReadonlyStopQueueState {
  if (!isRecord(state)) throw new Error('Game state is missing.');
  const clean = sanitizeStopQueueState(state.stopQueues) ?? createStopQueueState();
  state.stopQueues = clean;
  return freezeQueueState(clean);
}

/** Replace the stored state with a strictly validated copy. */
export function setStopQueueState(state: GameState, value: unknown): { ok: boolean; error?: string } {
  if (!isRecord(state)) return Object.freeze({ ok: false, error: 'Game state is missing.' });
  if (!isStopQueueState(value)) {
    return Object.freeze({ ok: false, error: 'Invalid stop queue state.' });
  }
  state.stopQueues = cloneQueueState(value);
  return Object.freeze({ ok: true });
}

/** Deterministic JSON string for a queue state, sorted canonically. */
export function serializeStopQueueState(value: StopQueueState | ReadonlyStopQueueState): string {
  const clean = sanitizeStopQueueState(value);
  if (!clean) throw new Error('Invalid stop queue state.');
  return JSON.stringify(clean);
}

export function parseStopQueueState(serialized: string): StopQueueState | null {
  let raw: unknown;
  try {
    raw = JSON.parse(serialized);
  } catch {
    return null;
  }
  if (!isStopQueueState(raw)) return null;
  return sanitizeStopQueueState(raw);
}

/** Read-only snapshot of one queue entry. */
export function getQueueStateEntry(
  queue: StopQueueState | ReadonlyStopQueueState,
  stopId: number,
  vehicleId: number,
): ReadonlyQueueEntry | null {
  if (!isPositiveInt(stopId) || !isPositiveInt(vehicleId)) return null;
  const clean = sanitizeStopQueueState(queue);
  if (!clean) return null;
  const found = clean.entries.find((entry) => entry.stopId === stopId && entry.vehicleId === vehicleId);
  return found ? freezeEntry(found) : null;
}

/**
 * Detect stop queue deadlocks with a wait-for reduction.
 *
 * A vehicle waiting at a stop needs one of that stop's bays. A stop has an eventually free
 * bay when a bay is currently free (when stop capacities are supplied) or when any holder
 * at the stop can eventually finish. A holder can finish when it is not waiting, or when
 * its own wait becomes satisfiable; finishing releases every bay it holds. Repeat to a
 * fixed point. Any waiting vehicle whose stop never gets an eventually free bay is stuck.
 * Cycles among stuck vehicles are reported as canonical simple vehicle cycles. When stop
 * capacities are omitted, a stop with no holders cannot be proven to have a free bay.
 */
export function detectQueueDeadlocks(
  queue: StopQueueState | ReadonlyStopQueueState,
  stops: readonly QueueStopCapacity[] = [],
): QueueDeadlockReport {
  if (!isStopQueueState(queue)) throw new Error('Invalid stop queue state.');
  if (!Array.isArray(stops)) throw new Error('Stop capacities must be a list.');
  const capacities = new Map<number, number>();
  for (const stop of stops) {
    if (!isRecord(stop) || !isPositiveInt(stop.id) || !isWhole(stop.bays) || stop.bays < 1 || stop.bays > QUEUE_STATE_RULES.maxBays) {
      throw new Error('Stop capacities need a unique positive id and 1-4 bays.');
    }
    if (capacities.has(stop.id)) {
      throw new Error('Stop capacities need a unique positive id and 1-4 bays.');
    }
    capacities.set(stop.id, stop.bays);
  }

  const entries = [...queue.entries].sort(compareTicketOrder);
  const waitingEntries = entries.filter((entry) => entry.status === 'waiting');
  const holdingEntries = entries.filter((entry) => entry.status !== 'waiting' && entry.bay !== null);
  const waitingByVehicle = new Map<number, QueueEntry>();
  for (const entry of waitingEntries) waitingByVehicle.set(entry.vehicleId, entry);
  const holdersByStop = new Map<number, QueueEntry[]>();
  for (const entry of holdingEntries) {
    const list = holdersByStop.get(entry.stopId) ?? [];
    list.push(entry);
    holdersByStop.set(entry.stopId, list);
  }

  const eventuallyFreeStops = new Set<number>();
  for (const [stopId, bays] of capacities) {
    const holders = holdersByStop.get(stopId)?.length ?? 0;
    if (holders < bays) eventuallyFreeStops.add(stopId);
  }
  const completable = new Set<number>();
  for (const entry of holdingEntries) {
    if (!waitingByVehicle.has(entry.vehicleId)) completable.add(entry.vehicleId);
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const entry of holdingEntries) {
      if (!completable.has(entry.vehicleId)) continue;
      if (!eventuallyFreeStops.has(entry.stopId)) {
        eventuallyFreeStops.add(entry.stopId);
        changed = true;
      }
    }
    for (const entry of waitingEntries) {
      if (completable.has(entry.vehicleId)) continue;
      if (eventuallyFreeStops.has(entry.stopId)) {
        completable.add(entry.vehicleId);
        changed = true;
      }
    }
  }

  const deadWaiting = waitingEntries.filter((entry) => !completable.has(entry.vehicleId));
  if (deadWaiting.length === 0) {
    return Object.freeze({
      deadlocked: false,
      vehicleIds: Object.freeze([]),
      stopIds: Object.freeze([]),
      edges: Object.freeze([]),
      cycles: Object.freeze([]),
    });
  }

  const vehicleIds = [...new Set(deadWaiting.map((entry) => entry.vehicleId))].sort((a, b) => a - b);
  const stopIds = [...new Set(deadWaiting.map((entry) => entry.stopId))].sort((a, b) => a - b);
  const deadVehicles = new Set(vehicleIds);
  const edgeMap = new Map<string, QueueWaitEdge>();
  for (const waiting of deadWaiting) {
    for (const holder of holdersByStop.get(waiting.stopId) ?? []) {
      if (holder.vehicleId === waiting.vehicleId || !deadVehicles.has(holder.vehicleId)) continue;
      const key = `${waiting.vehicleId}>${holder.vehicleId}@${waiting.stopId}`;
      if (!edgeMap.has(key)) {
        edgeMap.set(
          key,
          Object.freeze({
            fromVehicleId: waiting.vehicleId,
            toVehicleId: holder.vehicleId,
            stopId: waiting.stopId,
          }),
        );
      }
    }
  }
  const edges = [...edgeMap.values()].sort(
    (a, b) =>
      a.fromVehicleId - b.fromVehicleId ||
      a.toVehicleId - b.toVehicleId ||
      a.stopId - b.stopId,
  );

  const adjacency = new Map<number, number[]>();
  for (const id of vehicleIds) adjacency.set(id, []);
  for (const edge of edges) adjacency.get(edge.fromVehicleId)!.push(edge.toVehicleId);
  for (const list of adjacency.values()) list.sort((a, b) => a - b);

  // Simple cycles, each found from its smallest vehicle id.
  const cycles: (readonly number[])[] = [];
  const seenCycles = new Set<string>();
  for (const start of vehicleIds) {
    const path: number[] = [start];
    const onPath = new Set<number>([start]);
    const visit = (current: number): void => {
      for (const next of adjacency.get(current) ?? []) {
        if (next === start) {
          if (path.length >= 2) {
            const key = path.join(',');
            if (!seenCycles.has(key)) {
              seenCycles.add(key);
              cycles.push(Object.freeze([...path]));
            }
          }
          continue;
        }
        if (next <= start || onPath.has(next)) continue;
        onPath.add(next);
        path.push(next);
        visit(next);
        path.pop();
        onPath.delete(next);
      }
    };
    visit(start);
  }
  cycles.sort((a, b) => a.length - b.length || a.join(',').localeCompare(b.join(',')));

  return Object.freeze({
    deadlocked: true,
    vehicleIds: Object.freeze(vehicleIds),
    stopIds: Object.freeze(stopIds),
    edges: Object.freeze(edges),
    cycles: Object.freeze(cycles.map((cycle) => Object.freeze(cycle))),
  });
}
