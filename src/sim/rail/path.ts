import { getClimbGrade } from '../fleet/stats';
import { PATHFIND_RULES } from '../roads/pathfinding';
import type { TileCoord } from '../types';
import { RAIL_GRAPH_RULES, type RailDirection, type RailEdge, type RailGraph } from './graph';

// RD-016 rail pathfinding and automatic block occupancy. Plain TypeScript, no Three.js.
//
// findTrainPath runs A* over the rail graph. Turn states (tile, incoming direction) charge
// turn and U-turn costs exactly like RD-002 road A*. Uphill edges above the train's
// effective hill rating (loco hill reduced by wagons above pullFree) are rejected; downhill
// and flat edges stay usable, and every grade point adds RAIL_GRAPH_RULES slope cost.
// Automatic block occupancy blocks entering any automatic block held by another train.
//
// RailPathCache keys paths by rail graph version, route (from -> to), hill rating and the
// blocked-block signature. A graph version bump makes old keys miss, and syncVersion drops
// stale entries. RailBlockController is the block queue: a second train that asks for an
// occupied block waits in FIFO order and is granted the block when the holder leaves.
//
// RD-030 adds RailReservationView in options.reservations: tiles reserved by other trains
// are skipped like walls while unreserved tiles in the same automatic block stay open.
// options.oneWayEdges rejects reverse travel on directed one-way edges. Both options are
// part of the path cache key; a reservation view without signature() skips the cache.

export const TRAIN_HILL_MIN = 1;
export const TRAIN_HILL_MAX = 5;
export const RAIL_PATH_CACHE_LIMIT = 128;

// Effective train hill rating 1..5 from the locomotive hill, loaded wagons and pullFree:
// max(1, loco.hill - max(0, ceil((loadedWagons - pullFree) / 4))).
export function effectiveTrainHill(
  locoHill: number,
  loadedWagons = 0,
  pullFree = 0,
): number {
  const hill = Number.isFinite(locoHill)
    ? Math.min(TRAIN_HILL_MAX, Math.max(TRAIN_HILL_MIN, Math.floor(locoHill)))
    : TRAIN_HILL_MIN;
  const loaded = Number.isFinite(loadedWagons) ? Math.max(0, Math.floor(loadedWagons)) : 0;
  const free = Number.isFinite(pullFree) ? Math.max(0, Math.floor(pullFree)) : 0;
  const over = Math.max(0, loaded - free);
  const drop = over === 0 ? 0 : Math.ceil(over / 4);
  return Math.max(TRAIN_HILL_MIN, hill - drop);
}

export interface BlockOccupancyView {
  // True when this block is held by a train other than trainId.
  isOccupied(blockId: number, trainId?: number | null): boolean;
}

// RD-030 view of reserved rail tiles. isReserved is true when (x, y) is reserved by a
// train other than trainId. An optional signature() lets the path cache tell reservation
// states and owners apart; without it a search with reservations skips the cache.
export interface RailReservationView {
  isReserved(x: number, y: number, trainId?: number | null): boolean;
  signature?(trainId?: number | null): string;
}

// RD-030 one-way rail edge rule: travel from -> to is allowed, the reverse is rejected.
export interface RailOneWayRule {
  readonly from: TileCoord;
  readonly to: TileCoord;
}

// Simple block holder table. One train can hold many blocks; each block has one holder.
export class BlockOccupancy implements BlockOccupancyView {
  private readonly holders = new Map<number, number>();

  holder(blockId: number): number | null {
    return this.holders.get(blockId) ?? null;
  }

  isOccupied(blockId: number, trainId?: number | null): boolean {
    const holder = this.holders.get(blockId);
    if (holder === undefined) return false;
    return trainId === undefined || trainId === null ? true : holder !== trainId;
  }

  claim(blockId: number, trainId: number): boolean {
    if (!Number.isInteger(blockId) || blockId < 1) return false;
    if (!Number.isInteger(trainId) || trainId < 1) return false;
    const holder = this.holders.get(blockId);
    if (holder !== undefined && holder !== trainId) return false;
    this.holders.set(blockId, trainId);
    return true;
  }

  release(blockId: number, trainId: number): boolean {
    if (this.holders.get(blockId) !== trainId) return false;
    this.holders.delete(blockId);
    return true;
  }

  releaseAll(trainId: number): readonly number[] {
    const released: number[] = [];
    for (const [blockId, holder] of [...this.holders.entries()]) {
      if (holder !== trainId) continue;
      this.holders.delete(blockId);
      released.push(blockId);
    }
    released.sort((a, b) => a - b);
    return Object.freeze(released);
  }

  // Blocks currently held by another train, sorted. These block a train's path search.
  blockedBlocks(trainId?: number | null): readonly number[] {
    const blocked: number[] = [];
    for (const [blockId, holder] of this.holders.entries()) {
      if (trainId === undefined || trainId === null || holder !== trainId) blocked.push(blockId);
    }
    blocked.sort((a, b) => a - b);
    return Object.freeze(blocked);
  }

  occupiedBlocks(): readonly number[] {
    const blocks = [...this.holders.keys()].sort((a, b) => a - b);
    return Object.freeze(blocks);
  }

  clear(): void {
    this.holders.clear();
  }
}

export interface BlockLeaveGrant {
  readonly blockId: number;
  readonly granted: number | null;
}

// Automatic block queue. requestEntry claims a free block or queues the train in FIFO
// order; releaseBlock hands the block to the first waiting train, which then continues.
export class RailBlockController implements BlockOccupancyView {
  private readonly blocks = new BlockOccupancy();
  private readonly queues = new Map<number, number[]>();

  holder(blockId: number): number | null {
    return this.blocks.holder(blockId);
  }

  isOccupied(blockId: number, trainId?: number | null): boolean {
    return this.blocks.isOccupied(blockId, trainId);
  }

  blockedBlocks(trainId?: number | null): readonly number[] {
    return this.blocks.blockedBlocks(trainId);
  }

  requestEntry(trainId: number, blockId: number): 'enter' | 'wait' {
    if (!Number.isInteger(trainId) || trainId < 1 || !Number.isInteger(blockId) || blockId < 1) {
      return 'wait';
    }
    if (this.blocks.claim(blockId, trainId)) {
      this.removeWaiter(blockId, trainId);
      return 'enter';
    }
    if (this.blocks.holder(blockId) === trainId) return 'enter';
    const queue = this.queueFor(blockId);
    if (!queue.includes(trainId)) queue.push(trainId);
    return 'wait';
  }

  // Release one block held by trainId and grant it to the first waiting train, if any.
  releaseBlock(trainId: number, blockId: number): readonly number[] {
    if (!this.blocks.release(blockId, trainId)) return Object.freeze([]);
    const granted = this.grantNext(blockId);
    return Object.freeze(granted === null ? [] : [granted]);
  }

  // Release every block held by trainId and report the grants made.
  releaseAll(trainId: number): readonly BlockLeaveGrant[] {
    const released = this.blocks.releaseAll(trainId);
    const grants: BlockLeaveGrant[] = [];
    for (const blockId of released) {
      const granted = this.grantNext(blockId);
      grants.push(Object.freeze({ blockId, granted }));
    }
    return Object.freeze(grants);
  }

  // Remove a train from every wait queue and release its blocks (grants go to the next).
  abandon(trainId: number): void {
    for (const [blockId, queue] of [...this.queues.entries()]) {
      const kept = queue.filter((id) => id !== trainId);
      if (kept.length === 0) this.queues.delete(blockId);
      else this.queues.set(blockId, kept);
    }
    this.releaseAll(trainId);
  }

  waiting(blockId: number): readonly number[] {
    return Object.freeze([...(this.queues.get(blockId) ?? [])]);
  }

  waitingCount(blockId: number): number {
    return this.queues.get(blockId)?.length ?? 0;
  }

  positionOf(trainId: number, blockId: number): number {
    const queue = this.queues.get(blockId);
    if (!queue) return -1;
    return queue.indexOf(trainId);
  }

  clear(): void {
    this.blocks.clear();
    this.queues.clear();
  }

  private queueFor(blockId: number): number[] {
    let queue = this.queues.get(blockId);
    if (!queue) {
      queue = [];
      this.queues.set(blockId, queue);
    }
    return queue;
  }

  private removeWaiter(blockId: number, trainId: number): void {
    const queue = this.queues.get(blockId);
    if (!queue) return;
    const next = queue.filter((id) => id !== trainId);
    if (next.length === 0) this.queues.delete(blockId);
    else this.queues.set(blockId, next);
  }

  private grantNext(blockId: number): number | null {
    const queue = this.queues.get(blockId);
    if (!queue || queue.length === 0) return null;
    while (queue.length > 0) {
      const next = queue.shift() as number;
      if (this.blocks.claim(blockId, next)) {
        if (queue.length === 0) this.queues.delete(blockId);
        return next;
      }
    }
    this.queues.delete(blockId);
    return null;
  }
}

// Cache of computed train paths, keyed by graph version, route, hill rating, blocked
// automatic blocks and optional reservation/one-way signature. A newer rail graph version
// makes old keys unreachable; syncVersion also drops stale entries so the cache does not
// grow without limit.
export class RailPathCache {
  private readonly entries = new Map<string, TrainPath>();

  get size(): number {
    return this.entries.size;
  }

  key(
    graphVersion: number,
    from: TileCoord,
    to: TileCoord,
    hillPower: number,
    blockedBlocks: readonly number[],
    signature = '',
  ): string {
    const blocked = [...blockedBlocks].sort((a, b) => a - b).join('.');
    const hill = Number.isFinite(hillPower) ? hillPower : 'inf';
    const base = `${graphVersion}|${from.x},${from.y}>${to.x},${to.y}|h${hill}|b${blocked}`;
    return signature ? `${base}|${signature}` : base;
  }

  get(key: string): TrainPath | null {
    return this.entries.get(key) ?? null;
  }

  set(key: string, path: TrainPath): void {
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, path);
    while (this.entries.size > RAIL_PATH_CACHE_LIMIT) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  // Drop every entry whose graph version is not the given version. Returns dropped count.
  syncVersion(graphVersion: number): number {
    const prefix = `${graphVersion}|`;
    let dropped = 0;
    for (const key of [...this.entries.keys()]) {
      if (!key.startsWith(prefix)) {
        this.entries.delete(key);
        dropped += 1;
      }
    }
    return dropped;
  }

  clear(): void {
    this.entries.clear();
  }
}

export interface TrainPathOptions {
  // Explicit effective hill rating. Infinity removes the climb limit.
  hillPower?: number;
  // Locomotive hill rating 1..5; used with loadedWagons and pullFree when hillPower is absent.
  locoHill?: number;
  loadedWagons?: number;
  pullFree?: number;
  // Occupied automatic blocks, usually a BlockOccupancy or RailBlockController.
  occupancy?: BlockOccupancyView | null;
  // Train that owns this path search. Blocks held by this train are allowed.
  trainId?: number | null;
  // RD-030 reserved tiles held by other trains. A path cannot enter or end on a tile
  // reserved by another train; unreserved tiles in the same block stay open.
  reservations?: RailReservationView | null;
  // RD-030 one-way rails: travel from -> to is allowed, the reverse edge is rejected.
  oneWayEdges?: readonly RailOneWayRule[] | null;
  // Path cache keyed by graph version, route, hill rating and blocked blocks.
  cache?: RailPathCache | null;
  turnCost?: number;
  uTurnCost?: number;
}

export interface TrainPathBreakdown {
  readonly step: number;
  readonly slope: number;
  readonly turn: number;
  readonly total: number;
}

export interface TrainPath {
  readonly path: readonly TileCoord[];
  readonly edges: readonly RailEdge[];
  readonly directions: readonly RailDirection[];
  readonly cost: number;
  readonly breakdown: TrainPathBreakdown;
  readonly hillPower: number;
  readonly expanded: number;
  readonly blocks: readonly number[];
  readonly graphVersion: number;
  readonly cached: boolean;
}

const DIRECTION_SLOT: Readonly<Record<RailDirection, number>> = {
  north: 0,
  east: 1,
  south: 2,
  west: 3,
};
const OPPOSITE_SLOT: readonly number[] = [2, 3, 0, 1];
const NONE_SLOT = 4;
const STATE_STRIDE = 5;

function normalizeHill(value: number): number {
  if (value === Infinity) return Infinity;
  if (!Number.isFinite(value)) return TRAIN_HILL_MIN;
  return Math.max(TRAIN_HILL_MIN, Math.floor(value));
}

function normalizeNonNegative(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, value);
}

function turnCostFor(
  previousSlot: number,
  nextSlot: number,
  turnCost: number,
  uTurnCost: number,
): number {
  if (previousSlot === NONE_SLOT || previousSlot === nextSlot) return 0;
  if (OPPOSITE_SLOT[previousSlot] === nextSlot) return uTurnCost;
  return turnCost;
}

function edgeIsUsable(edge: RailEdge, hillLimit: number): boolean {
  if (!edge.ok) return false;
  const climb = getClimbGrade(edge.fromHeight, edge.toHeight);
  return climb <= hillLimit;
}

function tileIndexAt(graph: RailGraph, tile: TileCoord): number | null {
  if (!tile || typeof tile !== 'object') return null;
  if (!Number.isInteger(tile.x) || !Number.isInteger(tile.y)) return null;
  if (!graph.hasRail(tile.x, tile.y)) return null;
  return tile.y * graph.mapSize + tile.x;
}

// Hill rating for one search from explicit options.
export function resolveTrainHill(options: TrainPathOptions = {}): number {
  if (options.hillPower !== undefined) return normalizeHill(options.hillPower);
  return effectiveTrainHill(
    options.locoHill ?? TRAIN_HILL_MIN,
    options.loadedWagons ?? 0,
    options.pullFree ?? 0,
  );
}

function edgeKey(fromX: number, fromY: number, toX: number, toY: number): string {
  return `${fromX},${fromY}>${toX},${toY}`;
}

// RD-030 one-way rules: each rule from -> to rejects travel to -> from. When both
// directions are listed as rules, both stay allowed.
function oneWayReverseEdges(
  rules: readonly RailOneWayRule[] | null | undefined,
): ReadonlySet<string> {
  const allowed = new Set<string>();
  const blocked = new Set<string>();
  if (!rules) return blocked;
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object' || !rule.from || !rule.to) continue;
    const from = rule.from;
    const to = rule.to;
    if (
      !Number.isInteger(from.x) ||
      !Number.isInteger(from.y) ||
      !Number.isInteger(to.x) ||
      !Number.isInteger(to.y)
    ) {
      continue;
    }
    if (from.x === to.x && from.y === to.y) continue;
    allowed.add(edgeKey(from.x, from.y, to.x, to.y));
    blocked.add(edgeKey(to.x, to.y, from.x, from.y));
  }
  for (const key of allowed) blocked.delete(key);
  return blocked;
}

function oneWayRuleSignature(rules: readonly RailOneWayRule[] | null | undefined): string {
  if (!rules || rules.length === 0) return '';
  const keys = new Set<string>();
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object' || !rule.from || !rule.to) continue;
    const from = rule.from;
    const to = rule.to;
    if (
      !Number.isInteger(from.x) ||
      !Number.isInteger(from.y) ||
      !Number.isInteger(to.x) ||
      !Number.isInteger(to.y)
    ) {
      continue;
    }
    keys.add(edgeKey(from.x, from.y, to.x, to.y));
  }
  if (keys.size === 0) return '';
  return `ow:${[...keys].sort().join(',')}`;
}

// A* over the rail graph from one rail tile to another. Returns null when no usable path
// exists (missing rail, too steep for the effective train hill rating, a block held by
// another train, a tile reserved by another train, or a blocked one-way edge). Results are
// returned from and stored in options.cache when provided.
export function findTrainPath(
  graph: RailGraph,
  from: TileCoord,
  to: TileCoord,
  options: TrainPathOptions = {},
): TrainPath | null {
  if (!graph || !from || !to) return null;
  const size = graph.mapSize;
  const startIndex = tileIndexAt(graph, from);
  const goalIndex = tileIndexAt(graph, to);
  if (startIndex === null || goalIndex === null) return null;

  const hillLimit = resolveTrainHill(options);
  const turnCost = normalizeNonNegative(options.turnCost, PATHFIND_RULES.turnCost);
  const uTurnCost = normalizeNonNegative(options.uTurnCost, PATHFIND_RULES.uTurnCost);
  const occupancy = options.occupancy ?? null;
  const trainId = options.trainId ?? null;
  const reservations = options.reservations ?? null;
  const oneWayBlocked = oneWayReverseEdges(options.oneWayEdges);
  const oneWaySignature = oneWayRuleSignature(options.oneWayEdges);
  const reservedByOther = (x: number, y: number): boolean =>
    reservations !== null && reservations.isReserved(x, y, trainId);

  const blockedBlocks: number[] = [];
  if (occupancy) {
    for (const block of graph.blocks) {
      if (occupancy.isOccupied(block.id, trainId)) blockedBlocks.push(block.id);
    }
  }
  blockedBlocks.sort((a, b) => a - b);
  const blockedSet = new Set(blockedBlocks);

  // A train cannot start or end inside a block held by another train, or on a tile
  // reserved by another train.
  const startBlock = graph.blockAt(from.x, from.y);
  const goalBlock = graph.blockAt(to.x, to.y);
  if (blockedSet.has(startBlock) || blockedSet.has(goalBlock)) return null;
  if (reservedByOther(from.x, from.y) || reservedByOther(to.x, to.y)) return null;

  const cache = options.cache ?? null;
  // Reservation and one-way state is part of the cache key. The reservation signature
  // includes the searching train id because a train may use its own reserved tiles.
  // A reservation view without signature() disables the cache so stale paths never leak.
  let cacheSignature = '';
  let cacheAllowed = true;
  if (reservations) {
    if (typeof reservations.signature === 'function') {
      const owner = trainId === null ? 'any' : String(trainId);
      cacheSignature = `r${owner}:${reservations.signature(trainId)}`;
    } else {
      cacheAllowed = false;
    }
  }
  if (oneWaySignature) {
    cacheSignature = cacheSignature ? `${cacheSignature}|${oneWaySignature}` : oneWaySignature;
  }
  const cacheKey = cache && cacheAllowed
    ? cache.key(graph.graphVersion, from, to, hillLimit, blockedBlocks, cacheSignature)
    : null;
  if (cache && cacheKey) {
    const hit = cache.get(cacheKey);
    if (hit) return Object.freeze({ ...hit, cached: true });
  }

  if (startIndex === goalIndex) {
    const result: TrainPath = Object.freeze({
      path: Object.freeze([Object.freeze({ x: from.x, y: from.y })]),
      edges: Object.freeze([]),
      directions: Object.freeze([]),
      cost: 0,
      breakdown: Object.freeze({ step: 0, slope: 0, turn: 0, total: 0 }),
      hillPower: hillLimit,
      expanded: 0,
      blocks: Object.freeze(startBlock > 0 ? [startBlock] : []),
      graphVersion: graph.graphVersion,
      cached: false,
    });
    if (cache && cacheKey) cache.set(cacheKey, result);
    return result;
  }

  const goalX = to.x;
  const goalY = to.y;
  const stateCount = size * size * STATE_STRIDE;
  const gScore = new Float64Array(stateCount);
  gScore.fill(Infinity);
  const previous = new Int32Array(stateCount);
  previous.fill(-1);
  const closed = new Uint8Array(stateCount);

  const heapState: number[] = [];
  const heapF: number[] = [];
  const heapH: number[] = [];
  const less = (a: number, b: number): boolean => {
    if (heapF[a] !== heapF[b]) return heapF[a]! < heapF[b]!;
    if (heapH[a] !== heapH[b]) return heapH[a]! < heapH[b]!;
    return heapState[a]! < heapState[b]!;
  };
  const swap = (a: number, b: number): void => {
    const state = heapState[a]!;
    heapState[a] = heapState[b]!;
    heapState[b] = state;
    const f = heapF[a]!;
    heapF[a] = heapF[b]!;
    heapF[b] = f;
    const h = heapH[a]!;
    heapH[a] = heapH[b]!;
    heapH[b] = h;
  };
  const push = (state: number, f: number, h: number): void => {
    let index = heapState.length;
    heapState.push(state);
    heapF.push(f);
    heapH.push(h);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (!less(index, parent)) break;
      swap(index, parent);
      index = parent;
    }
  };
  const pop = (): number => {
    const top = heapState[0]!;
    const lastState = heapState.pop() as number;
    const lastF = heapF.pop() as number;
    const lastH = heapH.pop() as number;
    const length = heapState.length;
    if (length > 0) {
      heapState[0] = lastState;
      heapF[0] = lastF;
      heapH[0] = lastH;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (left < length && less(left, smallest)) smallest = left;
        if (right < length && less(right, smallest)) smallest = right;
        if (smallest === index) break;
        swap(index, smallest);
        index = smallest;
      }
    }
    return top;
  };

  const baseCost = RAIL_GRAPH_RULES.baseEdgeCost;
  const heuristic = (tileIndex: number): number => {
    const x = tileIndex % size;
    const y = (tileIndex / size) | 0;
    return (Math.abs(x - goalX) + Math.abs(y - goalY)) * baseCost;
  };

  const startState = startIndex * STATE_STRIDE + NONE_SLOT;
  gScore[startState] = 0;
  const startH = heuristic(startIndex);
  push(startState, startH, startH);
  let expanded = 0;
  let goalState = -1;

  while (heapState.length > 0) {
    const state = pop();
    if (closed[state] === 1) continue;
    closed[state] = 1;
    expanded += 1;
    const tileIndex = (state / STATE_STRIDE) | 0;
    if (tileIndex === goalIndex) {
      goalState = state;
      break;
    }
    const incomingSlot = state % STATE_STRIDE;
    const currentG = gScore[state]!;
    for (const edge of graph.edgesFrom(tileIndex)) {
      if (blockedSet.has(edge.blockId)) continue;
      if (!edgeIsUsable(edge, hillLimit)) continue;
      if (oneWayBlocked.has(edgeKey(edge.from.x, edge.from.y, edge.to.x, edge.to.y))) continue;
      if (reservedByOther(edge.to.x, edge.to.y)) continue;
      const nextSlot = DIRECTION_SLOT[edge.direction];
      const nextState = edge.toIndex * STATE_STRIDE + nextSlot;
      if (closed[nextState] === 1) continue;
      const turn = turnCostFor(incomingSlot, nextSlot, turnCost, uTurnCost);
      const tentative = currentG + edge.cost + turn;
      if (tentative < gScore[nextState]!) {
        gScore[nextState] = tentative;
        previous[nextState] = state;
        const h = heuristic(edge.toIndex);
        push(nextState, tentative + h, h);
      }
    }
  }

  if (goalState === -1) return null;

  const tileIndexes: number[] = [];
  let cursor = goalState;
  for (;;) {
    tileIndexes.push((cursor / STATE_STRIDE) | 0);
    if (cursor === startState) break;
    const parent = previous[cursor]!;
    if (parent < 0) return null;
    cursor = parent;
  }
  tileIndexes.reverse();

  const path: TileCoord[] = [];
  for (const index of tileIndexes) {
    path.push(Object.freeze({ x: index % size, y: (index / size) | 0 }));
  }
  const edges: RailEdge[] = [];
  const directions: RailDirection[] = [];
  const blocks: number[] = [];
  let step = 0;
  let slope = 0;
  let turn = 0;
  let previousSlot = NONE_SLOT;
  for (let i = 1; i < tileIndexes.length; i++) {
    const edge = graph.edgeBetween(tileIndexes[i - 1]!, tileIndexes[i]!);
    if (!edge || !edgeIsUsable(edge, hillLimit) || blockedSet.has(edge.blockId)) return null;
    if (oneWayBlocked.has(edgeKey(edge.from.x, edge.from.y, edge.to.x, edge.to.y))) return null;
    if (reservedByOther(edge.to.x, edge.to.y)) return null;
    edges.push(edge);
    directions.push(edge.direction);
    if (!blocks.includes(edge.blockId)) blocks.push(edge.blockId);
    const nextSlot = DIRECTION_SLOT[edge.direction];
    step += RAIL_GRAPH_RULES.baseEdgeCost;
    slope += Math.max(0, edge.cost - RAIL_GRAPH_RULES.baseEdgeCost);
    turn += turnCostFor(previousSlot, nextSlot, turnCost, uTurnCost);
    previousSlot = nextSlot;
  }

  const result: TrainPath = Object.freeze({
    path: Object.freeze(path),
    edges: Object.freeze(edges),
    directions: Object.freeze(directions),
    cost: step + slope + turn,
    breakdown: Object.freeze({ step, slope, turn, total: step + slope + turn }),
    hillPower: hillLimit,
    expanded,
    blocks: Object.freeze(blocks),
    graphVersion: graph.graphVersion,
    cached: false,
  });
  if (cache && cacheKey) cache.set(cacheKey, result);
  return result;
}
