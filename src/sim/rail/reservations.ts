import type { TileCoord } from '../types';
import type { RailReservationView, TrainPath } from './path';

// RD-030 rail path reservations through junctions and one-way rail. Plain TypeScript, no Three.js.
//
// A rail reservation is the set of tiles a train has reserved along its path. Trains reserve
// tiles instead of whole blocks, so two trains can enter the same automatic block at once
// when their reserved tile sets do not overlap (for example on two branches of a Y junction).
// When paths overlap (a merge), the first train keeps its reservation and the second waits
// in FIFO order until the blocking tiles are released.
//
// RailReservationTable stores one active reservation per train: tile -> train id. reserve()
// takes a TrainPath or a tile list and is atomic: on conflict the old reservation stays
// unchanged and the result lists the conflicting tiles and holders. releaseTiles() frees
// listed tiles (advance along a path), release() frees all tiles of one train, and the
// table implements RailReservationView so findTrainPath can route around reserved tiles.
//
// RailReservationQueue adds FIFO waiting on top of a table. request() reserves at once when
// the path is free and shares no tile with an earlier waiter; otherwise the train waits in
// FIFO order. release() and releaseTiles() promote waiting trains in order as soon as their
// path is free, so trains merging through one junction serialize while independent branches
// keep moving.

export interface RailReservationConflict {
  readonly x: number;
  readonly y: number;
  readonly holder: number;
}

export interface RailReservation {
  readonly trainId: number;
  readonly tiles: readonly Readonly<TileCoord>[];
  readonly path: TrainPath | null;
  readonly graphVersion: number | null;
  readonly blocks: readonly number[];
}

export interface RailReserveResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly reservation: RailReservation | null;
  readonly conflicts: readonly RailReservationConflict[];
}

export interface RailReservationRequestResult {
  readonly ok: boolean;
  readonly error?: string;
  // reserved: the train holds the requested path; waiting: queued; invalid: bad input.
  readonly status: 'reserved' | 'waiting' | 'invalid';
  // The reservation the train holds after the request (null when it holds none).
  readonly reservation: RailReservation | null;
  // Tiles of the request held by other trains, in path order.
  readonly conflicts: readonly RailReservationConflict[];
  // 0-based place in the wait queue, or -1 when the train is not waiting.
  readonly position: number;
  readonly waitingCount: number;
}

export interface RailReleaseResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly released: boolean;
  readonly releasedTiles: number;
  // Reservations granted to waiting trains, in grant order.
  readonly granted: readonly RailReservation[];
}

interface StoredReservation {
  tiles: readonly Readonly<TileCoord>[];
  path: TrainPath | null;
  graphVersion: number | null;
  blocks: readonly number[];
}

interface WaitingRequest {
  readonly trainId: number;
  readonly tiles: readonly Readonly<TileCoord>[];
  readonly path: TrainPath | null;
}

const EMPTY_CONFLICTS: readonly RailReservationConflict[] = Object.freeze([]);
const EMPTY_TILES: readonly Readonly<TileCoord>[] = Object.freeze([]);
const EMPTY_RESERVATIONS: readonly RailReservation[] = Object.freeze([]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isPositiveInt(value: unknown): value is number {
  return isWhole(value) && value >= 1;
}

function tileKey(x: number, y: number): string {
  return `${x},${y}`;
}

function freezeTile(tile: Readonly<TileCoord>): Readonly<TileCoord> {
  return Object.freeze({ x: tile.x, y: tile.y });
}

function freezeTiles(tiles: readonly Readonly<TileCoord>[]): readonly Readonly<TileCoord>[] {
  return Object.freeze(tiles.map(freezeTile));
}

type PreparedInput =
  | { readonly ok: true; readonly tiles: readonly Readonly<TileCoord>[]; readonly path: TrainPath | null }
  | { readonly ok: false; readonly error: string };

// Accept a TrainPath or a plain tile list. Tiles must have whole, non-negative coordinates;
// duplicate tiles are dropped while keeping the first position. An empty list is rejected.
function prepareInput(input: unknown): PreparedInput {
  let rawTiles: unknown;
  let path: TrainPath | null = null;
  if (Array.isArray(input)) {
    rawTiles = input;
  } else if (isRecord(input) && Array.isArray((input as { path?: unknown }).path)) {
    path = input as unknown as TrainPath;
    rawTiles = path.path;
  } else {
    return { ok: false, error: 'A rail reservation needs a tile list or a train path.' };
  }
  if ((rawTiles as readonly unknown[]).length === 0) {
    return { ok: false, error: 'A rail reservation needs at least one tile.' };
  }
  const seen = new Set<string>();
  const tiles: Readonly<TileCoord>[] = [];
  for (const entry of rawTiles as readonly unknown[]) {
    if (!isRecord(entry) || !isWhole(entry.x) || !isWhole(entry.y) || entry.x < 0 || entry.y < 0) {
      return { ok: false, error: 'Reservation tiles must have whole, non-negative coordinates.' };
    }
    const key = tileKey(entry.x, entry.y);
    if (seen.has(key)) continue;
    seen.add(key);
    tiles.push(Object.freeze({ x: entry.x, y: entry.y }));
  }
  return { ok: true, tiles, path };
}

// Table of rail tile reservations, one active reservation per train.
export class RailReservationTable implements RailReservationView {
  private readonly byTile = new Map<string, number>();
  private readonly byTrain = new Map<number, StoredReservation>();

  get tileCount(): number {
    return this.byTile.size;
  }

  get trainCount(): number {
    return this.byTrain.size;
  }

  // Train holding the tile, or null when the tile is free or has bad coordinates.
  holderAt(x: number, y: number): number | null {
    if (!isWhole(x) || !isWhole(y)) return null;
    return this.byTile.get(tileKey(x, y)) ?? null;
  }

  // RailReservationView: true when the tile is reserved by a train other than trainId.
  // Without trainId any holder counts.
  isReserved(x: number, y: number, trainId?: number | null): boolean {
    const holder = this.holderAt(x, y);
    if (holder === null) return false;
    return trainId === undefined || trainId === null ? true : holder !== trainId;
  }

  // Stable text of every reserved tile and holder, used in path cache keys.
  signature(): string {
    return [...this.byTile.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .map(([key, holder]) => `${key}=${holder}`)
      .join(';');
  }

  // Tiles of the requested path held by other trains, in path order, one entry per tile.
  conflicts(
    trainId: number,
    tiles: readonly Readonly<TileCoord>[],
  ): readonly RailReservationConflict[] {
    if (!Array.isArray(tiles)) return EMPTY_CONFLICTS;
    const seen = new Set<string>();
    const conflicts: RailReservationConflict[] = [];
    for (const tile of tiles) {
      if (!isRecord(tile) || !isWhole(tile.x) || !isWhole(tile.y)) continue;
      const key = tileKey(tile.x, tile.y);
      if (seen.has(key)) continue;
      seen.add(key);
      const holder = this.byTile.get(key);
      if (holder !== undefined && holder !== trainId) {
        conflicts.push(Object.freeze({ x: tile.x, y: tile.y, holder }));
      }
    }
    return conflicts.length === 0 ? EMPTY_CONFLICTS : Object.freeze(conflicts);
  }

  canReserve(trainId: number, input: readonly TileCoord[] | TrainPath): boolean {
    if (!isPositiveInt(trainId)) return false;
    const prepared = prepareInput(input);
    if (!prepared.ok) return false;
    return this.conflicts(trainId, prepared.tiles).length === 0;
  }

  // Reserve a path or tile list for one train. A train's own tiles never conflict with its
  // new request: a successful reserve replaces the train's old reservation atomically.
  // On conflict nothing changes and the result lists the conflicting tiles and holders.
  reserve(trainId: number, input: readonly TileCoord[] | TrainPath): RailReserveResult {
    if (!isPositiveInt(trainId)) {
      return Object.freeze({
        ok: false,
        error: 'Train id must be a positive whole number.',
        reservation: null,
        conflicts: EMPTY_CONFLICTS,
      });
    }
    const prepared = prepareInput(input);
    if (!prepared.ok) {
      return Object.freeze({
        ok: false,
        error: prepared.error,
        reservation: null,
        conflicts: EMPTY_CONFLICTS,
      });
    }
    const conflicts = this.conflicts(trainId, prepared.tiles);
    if (conflicts.length > 0) {
      return Object.freeze({
        ok: false,
        error: 'Path is reserved by another train.',
        reservation: null,
        conflicts,
      });
    }
    this.dropTrain(trainId);
    for (const tile of prepared.tiles) {
      this.byTile.set(tileKey(tile.x, tile.y), trainId);
    }
    const path = prepared.path;
    const stored: StoredReservation = {
      tiles: freezeTiles(prepared.tiles),
      path,
      graphVersion: path ? path.graphVersion : null,
      blocks: path ? Object.freeze([...path.blocks]) : Object.freeze([]),
    };
    this.byTrain.set(trainId, stored);
    return Object.freeze({
      ok: true,
      reservation: this.snapshot(trainId),
      conflicts: EMPTY_CONFLICTS,
    });
  }

  // Free every tile held by one train. Returns the number of tiles released (0 when none).
  release(trainId: number): number {
    if (!isPositiveInt(trainId)) return 0;
    return this.dropTrain(trainId);
  }

  // Free listed tiles held by one train (the passed prefix of its path). Returns how many
  // tiles were released. A reservation emptied by this call is removed.
  releaseTiles(trainId: number, tiles: readonly TileCoord[]): number {
    if (!isPositiveInt(trainId) || !Array.isArray(tiles)) return 0;
    const stored = this.byTrain.get(trainId);
    if (!stored) return 0;
    const releaseKeys = new Set<string>();
    for (const tile of tiles) {
      if (!isRecord(tile) || !isWhole(tile.x) || !isWhole(tile.y)) continue;
      releaseKeys.add(tileKey(tile.x, tile.y));
    }
    if (releaseKeys.size === 0) return 0;
    let removed = 0;
    const remaining: Readonly<TileCoord>[] = [];
    for (const tile of stored.tiles) {
      const key = tileKey(tile.x, tile.y);
      if (releaseKeys.has(key)) {
        if (this.byTile.get(key) === trainId) this.byTile.delete(key);
        removed += 1;
      } else {
        remaining.push(tile);
      }
    }
    if (removed === 0) return 0;
    stored.tiles = freezeTiles(remaining);
    if (stored.tiles.length === 0) {
      this.byTrain.delete(trainId);
    } else {
      // The remaining tiles are a suffix, not the original path.
      stored.path = null;
      stored.blocks = Object.freeze([]);
    }
    return removed;
  }

  reservationOf(trainId: number): RailReservation | null {
    if (!isPositiveInt(trainId)) return null;
    return this.snapshot(trainId);
  }

  tilesOf(trainId: number): readonly Readonly<TileCoord>[] {
    const reservation = this.reservationOf(trainId);
    return reservation ? reservation.tiles : EMPTY_TILES;
  }

  // Frozen snapshot of all reservations, sorted by train id.
  reservations(): readonly RailReservation[] {
    if (this.byTrain.size === 0) return EMPTY_RESERVATIONS;
    const ids = [...this.byTrain.keys()].sort((a, b) => a - b);
    const list: RailReservation[] = [];
    for (const id of ids) {
      const snap = this.snapshot(id);
      if (snap) list.push(snap);
    }
    return Object.freeze(list);
  }

  clear(): void {
    this.byTile.clear();
    this.byTrain.clear();
  }

  private dropTrain(trainId: number): number {
    const stored = this.byTrain.get(trainId);
    if (!stored) return 0;
    let removed = 0;
    for (const tile of stored.tiles) {
      const key = tileKey(tile.x, tile.y);
      if (this.byTile.get(key) === trainId) {
        this.byTile.delete(key);
        removed += 1;
      }
    }
    this.byTrain.delete(trainId);
    return removed;
  }

  private snapshot(trainId: number): RailReservation | null {
    const stored = this.byTrain.get(trainId);
    if (!stored) return null;
    return Object.freeze({
      trainId,
      tiles: freezeTiles(stored.tiles),
      path: stored.path,
      graphVersion: stored.graphVersion,
      blocks: Object.freeze([...stored.blocks]),
    });
  }
}

// Reservation table with a FIFO wait queue for trains that want overlapping paths.
export class RailReservationQueue {
  readonly table: RailReservationTable;
  private readonly waiters = new Map<number, WaitingRequest>();

  constructor(table: RailReservationTable = new RailReservationTable()) {
    this.table = table;
  }

  get waitingCount(): number {
    return this.waiters.size;
  }

  // Train ids in wait order.
  waiting(): readonly number[] {
    return Object.freeze([...this.waiters.keys()]);
  }

  // 0-based wait position, or -1 when the train is not waiting.
  positionOf(trainId: number): number {
    let index = 0;
    for (const id of this.waiters.keys()) {
      if (id === trainId) return index;
      index += 1;
    }
    return -1;
  }

  // Tiles the train is waiting for, or null when it is not waiting.
  pendingOf(trainId: number): readonly Readonly<TileCoord>[] | null {
    const entry = this.waiters.get(trainId);
    return entry ? freezeTiles(entry.tiles) : null;
  }

  // Ask for a reservation now. The train gets it at once when its tiles are free and do not
  // overlap the request of an earlier waiting train; otherwise it waits in FIFO order.
  // Repeating a request for a waiting train updates its pending path and keeps its place.
  request(trainId: number, input: readonly TileCoord[] | TrainPath): RailReservationRequestResult {
    if (!isPositiveInt(trainId)) {
      return invalidRequest('Train id must be a positive whole number.', this.waiters.size);
    }
    const prepared = prepareInput(input);
    if (!prepared.ok) return invalidRequest(prepared.error, this.waiters.size);
    const tiles = freezeTiles(prepared.tiles);
    const path = prepared.path;
    const overlapsEarlierWaiter = this.overlapsEarlierWaiter(trainId, tiles);
    let conflicts = this.table.conflicts(trainId, tiles);
    if (!overlapsEarlierWaiter && conflicts.length === 0) {
      const attempt = this.table.reserve(trainId, path ?? tiles);
      if (attempt.ok && attempt.reservation) {
        this.waiters.delete(trainId);
        return Object.freeze({
          ok: true,
          status: 'reserved',
          reservation: attempt.reservation,
          conflicts: EMPTY_CONFLICTS,
          position: -1,
          waitingCount: this.waiters.size,
        });
      }
      if (attempt.conflicts.length === 0) {
        return invalidRequest(attempt.error ?? 'Cannot reserve this rail path.', this.waiters.size);
      }
      conflicts = attempt.conflicts;
    }
    // Map.set keeps the original position when the train is already waiting.
    this.waiters.set(trainId, Object.freeze({ trainId, tiles, path }));
    return Object.freeze({
      ok: true,
      status: 'waiting',
      reservation: this.table.reservationOf(trainId),
      conflicts,
      position: this.positionOf(trainId),
      waitingCount: this.waiters.size,
    });
  }

  // Drop a waiting train without touching any reservation it still holds.
  cancelWaiting(trainId: number): boolean {
    return this.waiters.delete(trainId);
  }

  // Release every tile of one train and its wait-queue spot, then promote waiters.
  release(trainId: number): RailReleaseResult {
    if (!isPositiveInt(trainId)) {
      return invalidRelease('Train id must be a positive whole number.');
    }
    const removedWaiter = this.waiters.delete(trainId);
    const releasedTiles = this.table.release(trainId);
    const granted = this.promote();
    return Object.freeze({
      ok: true,
      released: removedWaiter || releasedTiles > 0,
      releasedTiles,
      granted,
    });
  }

  // Release listed tiles of a train (for example the tile it just left), then promote waiters.
  releaseTiles(trainId: number, tiles: readonly TileCoord[]): RailReleaseResult {
    if (!isPositiveInt(trainId)) {
      return invalidRelease('Train id must be a positive whole number.');
    }
    if (!Array.isArray(tiles)) {
      return invalidRelease('Released tiles must be a list of tile coordinates.');
    }
    const releasedTiles = this.table.releaseTiles(trainId, tiles);
    const granted = this.promote();
    return Object.freeze({
      ok: true,
      released: releasedTiles > 0,
      releasedTiles,
      granted,
    });
  }

  clear(): void {
    this.waiters.clear();
    this.table.clear();
  }

  // True when tiles overlap the pending request of a waiter ahead of trainId in the queue.
  private overlapsEarlierWaiter(
    trainId: number,
    tiles: readonly Readonly<TileCoord>[],
  ): boolean {
    const keys = new Set(tiles.map((tile) => tileKey(tile.x, tile.y)));
    for (const [id, entry] of this.waiters) {
      if (id === trainId) break;
      if (entry.tiles.some((tile) => keys.has(tileKey(tile.x, tile.y)))) return true;
    }
    return false;
  }

  // Grant waiting trains in FIFO order while their path is free and does not overlap any
  // waiter that stays ahead of them. Independent later waiters may pass a blocked waiter.
  private promote(): readonly RailReservation[] {
    const granted: RailReservation[] = [];
    for (const [trainId, entry] of [...this.waiters.entries()]) {
      if (this.table.conflicts(trainId, entry.tiles).length > 0) continue;
      if (this.overlapsEarlierWaiter(trainId, entry.tiles)) continue;
      const attempt = this.table.reserve(trainId, entry.path ?? entry.tiles);
      if (!attempt.ok || !attempt.reservation) continue;
      this.waiters.delete(trainId);
      granted.push(attempt.reservation);
    }
    return granted.length === 0 ? EMPTY_RESERVATIONS : Object.freeze(granted);
  }
}

function invalidRequest(error: string, waitingCount: number): RailReservationRequestResult {
  return Object.freeze({
    ok: false,
    error,
    status: 'invalid',
    reservation: null,
    conflicts: EMPTY_CONFLICTS,
    position: -1,
    waitingCount,
  });
}

function invalidRelease(error: string): RailReleaseResult {
  return Object.freeze({
    ok: false,
    error,
    released: false,
    releasedTiles: 0,
    granted: EMPTY_RESERVATIONS,
  });
}
