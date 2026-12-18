import type { ActionResult, GameState, TileCoord } from '../types';
import {
  buildRailTile,
  checkRailTile,
  removeRailTile,
  type RailBuildResult,
  type RailRemoveResult,
} from './graph';

// RD-017 rail and road crossings. Plain TypeScript, no Three.js.
//
// A crossing is one tile that carries both a road and a rail track. Rail tracks can be
// built across a road at grade with buildRailCrossing; the tile then has both road and
// rail. The crossing is one block: only one traffic kind (road or rail) may hold it at a
// time. Waiting traffic queues in arrival order, and when both kinds wait the crossing
// alternates: the kind that did not go last goes next.
//
// Crossing state is { version: 1, nextId: 1, crossings: [...], locks: {...} } stored on
// the optional state.railCrossings field. Locks are keyed by crossing id.

export type CrossingTraffic = 'road' | 'rail';

export interface RailCrossing {
  readonly id: number;
  readonly x: number;
  readonly y: number;
}

export interface CrossingWaiter {
  readonly kind: CrossingTraffic;
  readonly vehicleId: string;
  readonly tick: number;
}

export interface RailCrossingLock {
  holder: CrossingTraffic | null;
  holderVehicle: string | null;
  last: CrossingTraffic | null;
  waiting: CrossingWaiter[];
}

export interface RailCrossingState {
  version: 1;
  nextId: number;
  crossings: RailCrossing[];
  locks: Record<string, RailCrossingLock>;
}

declare module '../types' {
  interface GameState {
    railCrossings?: RailCrossingState;
  }
}

export interface CrossingRequestResult extends ActionResult {
  readonly granted: boolean;
  readonly holder?: CrossingTraffic;
  readonly waiting?: number;
}

export interface CrossingReleaseResult extends ActionResult {
  readonly released: boolean;
  readonly next?: CrossingWaiter | null;
}

export interface CrossingStatus {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly holder: CrossingTraffic | null;
  readonly holderVehicle: string | null;
  readonly last: CrossingTraffic | null;
  readonly waiting: readonly CrossingWaiter[];
}

export interface RailCrossingBuildResult extends RailBuildResult {
  readonly crossing?: RailCrossing;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isTraffic(value: unknown): value is CrossingTraffic {
  return value === 'road' || value === 'rail';
}

function validState(state: GameState | null | undefined): state is GameState {
  if (!state || typeof state !== 'object') return false;
  const size = state.mapSize;
  if (!Number.isInteger(size) || size < 1) return false;
  if (!Array.isArray(state.heights) && !ArrayBuffer.isView(state.heights)) return false;
  return state.heights.length === size * size;
}

function hasRoad(state: GameState, x: number, y: number): boolean {
  const roads = state.roads;
  if (!Array.isArray(roads) && !ArrayBuffer.isView(roads)) return false;
  return roads[y * state.mapSize + x] === true;
}

function hasRail(state: GameState, x: number, y: number): boolean {
  const tiles = state.rail?.tiles;
  if (!Array.isArray(tiles)) return false;
  return tiles.some((tile) => tile.x === x && tile.y === y);
}

function lockKey(id: number): string {
  return String(id);
}

function freshLock(): RailCrossingLock {
  return { holder: null, holderVehicle: null, last: null, waiting: [] };
}

function ensureCrossingState(state: GameState): RailCrossingState {
  const raw = state.railCrossings;
  if (
    isRecord(raw) &&
    raw.version === 1 &&
    isWhole(raw.nextId) &&
    Array.isArray(raw.crossings) &&
    isRecord(raw.locks)
  ) {
    return raw as unknown as RailCrossingState;
  }
  const fresh: RailCrossingState = { version: 1, nextId: 1, crossings: [], locks: {} };
  state.railCrossings = fresh;
  return fresh;
}

// True when the tile carries both a road and a rail track.
export function isRailCrossing(state: GameState | null | undefined, x: number, y: number): boolean {
  if (!validState(state) || !isWhole(x) || !isWhole(y)) return false;
  const size = state.mapSize;
  if (x < 0 || y < 0 || x >= size || y >= size) return false;
  return hasRoad(state, x, y) && hasRail(state, x, y);
}

// Keep the stored crossing list in step with the road and rail tiles. New crossings get
// a stable id; crossings whose road or rail is gone are removed with their lock.
export function syncRailCrossings(state: GameState): RailCrossingState {
  const crossingState = ensureCrossingState(state);
  const size = state.mapSize;
  const present = new Map<number, { x: number; y: number }>();
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (hasRoad(state, x, y) && hasRail(state, x, y)) present.set(y * size + x, { x, y });
    }
  }
  const kept: RailCrossing[] = [];
  const seen = new Set<number>();
  for (const crossing of crossingState.crossings) {
    if (!isRecord(crossing) || !isWhole(crossing.id)) continue;
    const index = crossing.y * size + crossing.x;
    if (!present.has(index) || seen.has(index)) continue;
    seen.add(index);
    kept.push(crossing);
  }
  for (const [index, tile] of present) {
    if (seen.has(index)) continue;
    const id = crossingState.nextId;
    crossingState.nextId = id + 1;
    kept.push(Object.freeze({ id, x: tile.x, y: tile.y }));
  }
  kept.sort((a, b) => a.y * size + a.x - (b.y * size + b.x));
  crossingState.crossings = kept;
  const validKeys = new Set(kept.map((crossing) => lockKey(crossing.id)));
  for (const key of Object.keys(crossingState.locks)) {
    if (!validKeys.has(key)) delete crossingState.locks[key];
  }
  return crossingState;
}

export function listRailCrossings(state: GameState | null | undefined): readonly RailCrossing[] {
  if (!validState(state)) return Object.freeze([]);
  return Object.freeze(syncRailCrossings(state).crossings.map((crossing) => Object.freeze({ ...crossing })));
}

function findCrossing(state: GameState, x: number, y: number): RailCrossing | null {
  const crossingState = syncRailCrossings(state);
  return crossingState.crossings.find((crossing) => crossing.x === x && crossing.y === y) ?? null;
}

function lockFor(state: GameState, crossing: RailCrossing): RailCrossingLock {
  const crossingState = ensureCrossingState(state);
  const key = lockKey(crossing.id);
  const existing = crossingState.locks[key];
  if (isRecord(existing) && Array.isArray(existing.waiting)) {
    return existing as unknown as RailCrossingLock;
  }
  const lock = freshLock();
  crossingState.locks[key] = lock;
  return lock;
}

function copyWaiter(waiter: CrossingWaiter): CrossingWaiter {
  return Object.freeze({ kind: waiter.kind, vehicleId: waiter.vehicleId, tick: waiter.tick });
}

function grant(lock: RailCrossingLock, waiter: CrossingWaiter): void {
  lock.holder = waiter.kind;
  lock.holderVehicle = waiter.vehicleId;
  lock.last = waiter.kind;
}

// Pick the next waiter. When both kinds wait, the kind that did not go last goes next.
// Within one kind, the first waiter in arrival order goes first.
function pickNext(lock: RailCrossingLock): CrossingWaiter | null {
  if (lock.waiting.length === 0) return null;
  const kinds = new Set(lock.waiting.map((waiter) => waiter.kind));
  let kind: CrossingTraffic;
  if (kinds.size > 1) {
    kind = lock.last === 'road' ? 'rail' : 'road';
  } else {
    kind = lock.waiting[0].kind;
  }
  const index = lock.waiting.findIndex((waiter) => waiter.kind === kind);
  if (index < 0) return null;
  const [next] = lock.waiting.splice(index, 1);
  return next;
}

// Ask to enter the crossing for one vehicle. The request is granted when the crossing is
// free and no one waits ahead. Otherwise the vehicle joins the waiting queue.
export function requestCrossing(
  state: GameState,
  x: number,
  y: number,
  kind: CrossingTraffic,
  vehicleId: string,
  tick = 0,
): CrossingRequestResult {
  if (!validState(state)) return { ok: false, error: 'Invalid game state.', granted: false };
  if (!isTraffic(kind)) return { ok: false, error: 'Unknown traffic kind.', granted: false };
  if (typeof vehicleId !== 'string' || vehicleId.length === 0) {
    return { ok: false, error: 'Vehicle id is required.', granted: false };
  }
  const crossing = findCrossing(state, x, y);
  if (!crossing) return { ok: false, error: 'No rail crossing here.', granted: false };
  const lock = lockFor(state, crossing);
  if (lock.holder === kind && lock.holderVehicle === vehicleId) {
    return { ok: true, granted: true, holder: kind, waiting: lock.waiting.length };
  }
  if (lock.holder === null && lock.waiting.length === 0) {
    grant(lock, { kind, vehicleId, tick });
    return { ok: true, granted: true, holder: kind, waiting: 0 };
  }
  const queued = lock.waiting.some(
    (waiter) => waiter.kind === kind && waiter.vehicleId === vehicleId,
  );
  if (!queued) lock.waiting.push({ kind, vehicleId, tick });
  return {
    ok: true,
    granted: false,
    holder: lock.holder ?? undefined,
    waiting: lock.waiting.length,
  };
}

// Leave the crossing. When the holder leaves, the next waiter is granted at once.
export function releaseCrossing(
  state: GameState,
  x: number,
  y: number,
  kind: CrossingTraffic,
  vehicleId: string,
): CrossingReleaseResult {
  if (!validState(state)) return { ok: false, error: 'Invalid game state.', released: false };
  if (!isTraffic(kind)) return { ok: false, error: 'Unknown traffic kind.', released: false };
  const crossing = findCrossing(state, x, y);
  if (!crossing) return { ok: false, error: 'No rail crossing here.', released: false };
  const lock = lockFor(state, crossing);
  if (lock.holder !== kind || lock.holderVehicle !== vehicleId) {
    return { ok: true, released: false, next: null };
  }
  lock.holder = null;
  lock.holderVehicle = null;
  const next = pickNext(lock);
  if (next) grant(lock, next);
  return { ok: true, released: true, next: next ? copyWaiter(next) : null };
}

// Current holder, last holder and waiting queue for one crossing.
export function crossingStatus(
  state: GameState | null | undefined,
  x: number,
  y: number,
): CrossingStatus | null {
  if (!validState(state)) return null;
  const crossing = findCrossing(state, x, y);
  if (!crossing) return null;
  const lock = lockFor(state, crossing);
  return Object.freeze({
    id: crossing.id,
    x: crossing.x,
    y: crossing.y,
    holder: lock.holder,
    holderVehicle: lock.holderVehicle,
    last: lock.last,
    waiting: Object.freeze(lock.waiting.map(copyWaiter)),
  });
}

// Build a rail track across a road tile at grade. The tile must have a road and pass the
// normal rail tile rules (land, grade limit, no existing rail, money).
export function buildRailCrossing(state: GameState, x: number, y: number): RailCrossingBuildResult {
  if (!validState(state)) return { ok: false, error: 'Invalid game state.' };
  if (!isWhole(x) || !isWhole(y)) return { ok: false, error: 'Rail crossing must be on the map.' };
  const size = state.mapSize;
  if (x < 0 || y < 0 || x >= size || y >= size) {
    return { ok: false, error: 'Rail crossing must be on the map.' };
  }
  if (!hasRoad(state, x, y)) return { ok: false, error: 'Rail crossing needs a road on this tile.' };
  const checked = checkRailTile(state, x, y);
  if (!checked.ok) return { ok: false, error: checked.error ?? 'Cannot build rail here.' };
  const built = buildRailTile(state, x, y);
  if (!built.ok) return built;
  const crossing = findCrossing(state, x, y);
  return { ...built, crossing: crossing ? Object.freeze({ ...crossing }) : undefined };
}

// Remove the rail track from a crossing tile. The road stays.
export function removeRailCrossing(state: GameState, x: number, y: number): RailRemoveResult {
  if (!validState(state)) return { ok: false, error: 'Invalid game state.', removed: 0 };
  if (!isWhole(x) || !isWhole(y)) {
    return { ok: false, error: 'Rail crossing must be on the map.', removed: 0 };
  }
  const result = removeRailTile(state, x, y);
  if (result.ok) syncRailCrossings(state);
  return result;
}

// Crossing tile coordinates for a span, used by callers that draw or inspect a crossing.
export function crossingTile(crossing: RailCrossing): TileCoord {
  return Object.freeze({ x: crossing.x, y: crossing.y });
}

export function isCrossingTraffic(value: unknown): value is CrossingTraffic {
  return isTraffic(value);
}

export function createRailCrossingState(): RailCrossingState {
  return { version: 1, nextId: 1, crossings: [], locks: {} };
}

export function isRailCrossingState(value: unknown): value is RailCrossingState {
  return (
    isRecord(value) &&
    value.version === 1 &&
    isWhole(value.nextId) &&
    Array.isArray(value.crossings) &&
    isRecord(value.locks)
  );
}
