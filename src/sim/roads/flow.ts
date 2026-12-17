import type { TileCoord } from '../types';
import type { RoadDirection, RoadEdge, RoadGraph } from './graph';

// Flow overlay data (RD-011).
//
// The simulation records one trip per vehicle per directed road edge during a tick. The
// tracker aggregates counts per edge for the current tick, resets the edge bucket at each
// tick boundary (beginTick/reset) and exposes counts plus congestion hints for overlays.
// Directed edges stay separate, so eastbound and westbound traffic do not mix.
//
// Capacity defaults to FLOW_RULES.edgeCapacityPerTick. Congestion hints are deterministic:
// ratio = count / capacity; below busyRatio is free, from busyRatio is busy and from
// jammedRatio is jammed. Snapshot objects are frozen plain data for renderer use.

export const FLOW_RULES = Object.freeze({
  edgeCapacityPerTick: 4,
  busyRatio: 0.5,
  jammedRatio: 1,
});

export type CongestionLevel = 'free' | 'busy' | 'jammed';

export interface FlowEdgeRef {
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly from?: TileCoord;
  readonly to?: TileCoord;
  readonly direction?: RoadDirection;
}

export interface FlowEdgeData {
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly from: TileCoord | null;
  readonly to: TileCoord | null;
  readonly direction: RoadDirection | null;
  // Vehicle trips recorded on this directed edge in the current tick.
  readonly count: number;
  readonly capacity: number;
  // count / capacity clamped to 0..1 for overlay intensity.
  readonly congestion: number;
  readonly hint: CongestionLevel;
}

export interface FlowSnapshot {
  readonly tick: number;
  readonly totalTrips: number;
  readonly edgeCount: number;
  readonly peakCount: number;
  readonly congestedEdges: number;
  readonly edges: readonly FlowEdgeData[];
}

export interface FlowTrackerOptions {
  // Map size used to derive tile coordinates for index-only trip records.
  mapSize?: number;
  // Trips per tick before an edge is jammed. Default FLOW_RULES.edgeCapacityPerTick.
  edgeCapacity?: number;
  // Optional per-edge capacity override. Invalid or throwing results use edgeCapacity.
  capacityFor?: (fromIndex: number, toIndex: number) => number;
}

export interface FlowTracker {
  readonly tick: number;
  // Record trips on one directed edge. Returns the edge's count for the current tick.
  recordTrip(edge: FlowEdgeRef, amount?: number): number;
  recordEdgeTrip(fromIndex: number, toIndex: number, amount?: number): number;
  // Record trips on every directed edge along a tile path. Returns the edge count recorded.
  recordPath(graph: RoadGraph, path: readonly TileCoord[], amount?: number): number;
  getCount(fromIndex: number, toIndex: number): number;
  getEdge(fromIndex: number, toIndex: number): FlowEdgeData | null;
  getHint(fromIndex: number, toIndex: number): CongestionLevel;
  edges(): readonly FlowEdgeData[];
  snapshot(): FlowSnapshot;
  // Reset the current tick's edge counts, keeping the tick number.
  reset(): void;
  // Reset edge counts and move to the next tick (or the given tick number).
  beginTick(tick?: number): number;
  // Reset edge counts and tick number to zero.
  clear(): void;
}

interface InternalEdge {
  readonly fromIndex: number;
  readonly toIndex: number;
  count: number;
  from: TileCoord | null;
  to: TileCoord | null;
  direction: RoadDirection | null;
}

function isIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function edgeKey(fromIndex: number, toIndex: number): string {
  return `${fromIndex}>${toIndex}`;
}

function normalizeAmount(amount: number | undefined): number {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return 0;
  if (amount <= 0) return 0;
  return Math.floor(amount);
}

function copyCoord(coord: TileCoord | undefined): TileCoord | null {
  if (!coord || typeof coord !== 'object') return null;
  const { x, y } = coord;
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
  return Object.freeze({ x, y });
}

function readDirection(value: RoadDirection | undefined): RoadDirection | null {
  if (value === 'north' || value === 'east' || value === 'south' || value === 'west') {
    return value;
  }
  return null;
}

// count / capacity ratio for an edge. Invalid or non-positive input gives 0.
export function getCongestionRatio(
  count: number,
  capacity: number = FLOW_RULES.edgeCapacityPerTick,
): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  if (!Number.isFinite(capacity) || capacity <= 0) return 0;
  return count / capacity;
}

// Deterministic congestion level for a trip count against an edge capacity.
export function getCongestionHint(
  count: number,
  capacity: number = FLOW_RULES.edgeCapacityPerTick,
): CongestionLevel {
  if (!Number.isFinite(count) || count <= 0) return 'free';
  if (!Number.isFinite(capacity) || capacity <= 0) return 'free';
  const ratio = count / capacity;
  if (ratio >= FLOW_RULES.jammedRatio) return 'jammed';
  if (ratio >= FLOW_RULES.busyRatio) return 'busy';
  return 'free';
}

export function createFlowTracker(options: FlowTrackerOptions = {}): FlowTracker {
  const { mapSize } = options;
  if (mapSize !== undefined && (!Number.isInteger(mapSize) || mapSize < 1)) {
    throw new Error('Flow map size must be a positive integer.');
  }
  const edgeCapacity = options.edgeCapacity ?? FLOW_RULES.edgeCapacityPerTick;
  if (typeof edgeCapacity !== 'number' || !Number.isFinite(edgeCapacity) || edgeCapacity <= 0) {
    throw new Error('Flow edge capacity must be a positive finite number.');
  }
  if (options.capacityFor !== undefined && typeof options.capacityFor !== 'function') {
    throw new Error('Flow capacityFor must be a function.');
  }
  const capacityFor = options.capacityFor;

  const entries = new Map<string, InternalEdge>();
  let currentTick = 0;

  const deriveCoord = (index: number): TileCoord | null => {
    if (mapSize === undefined) return null;
    if (index < 0 || index >= mapSize * mapSize) return null;
    return Object.freeze({ x: index % mapSize, y: Math.floor(index / mapSize) });
  };

  const capacityAt = (fromIndex: number, toIndex: number): number => {
    if (capacityFor) {
      try {
        const value = capacityFor(fromIndex, toIndex);
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
      } catch {
        // Fall back to the base capacity on bad custom capacity logic.
      }
    }
    return edgeCapacity;
  };

  const toEdgeData = (entry: InternalEdge): FlowEdgeData => {
    const capacity = capacityAt(entry.fromIndex, entry.toIndex);
    const ratio = getCongestionRatio(entry.count, capacity);
    return Object.freeze({
      fromIndex: entry.fromIndex,
      toIndex: entry.toIndex,
      from: entry.from ?? deriveCoord(entry.fromIndex),
      to: entry.to ?? deriveCoord(entry.toIndex),
      direction: entry.direction,
      count: entry.count,
      capacity,
      congestion: Math.min(1, ratio),
      hint: getCongestionHint(entry.count, capacity),
    });
  };

  const recordTrip = (edge: FlowEdgeRef, amount = 1): number => {
    if (!edge || typeof edge !== 'object') return 0;
    const { fromIndex, toIndex } = edge;
    if (!isIndex(fromIndex) || !isIndex(toIndex) || fromIndex === toIndex) return 0;
    const delta = normalizeAmount(amount);
    if (delta <= 0) return 0;
    const key = edgeKey(fromIndex, toIndex);
    let entry = entries.get(key);
    if (!entry) {
      entry = {
        fromIndex,
        toIndex,
        count: 0,
        from: null,
        to: null,
        direction: null,
      };
      entries.set(key, entry);
    }
    entry.count += delta;
    const from = copyCoord(edge.from);
    if (from) entry.from = from;
    const to = copyCoord(edge.to);
    if (to) entry.to = to;
    const direction = readDirection(edge.direction);
    if (direction) entry.direction = direction;
    return entry.count;
  };

  const recordEdgeTrip = (fromIndex: number, toIndex: number, amount = 1): number =>
    recordTrip({ fromIndex, toIndex }, amount);

  const recordPath = (
    graph: RoadGraph,
    path: readonly TileCoord[],
    amount = 1,
  ): number => {
    if (!graph || typeof graph !== 'object' || !Array.isArray(path) || path.length < 2) {
      return 0;
    }
    const size = graph.mapSize;
    if (!Number.isInteger(size) || size < 1) return 0;
    const delta = normalizeAmount(amount);
    if (delta <= 0) return 0;
    let recorded = 0;
    for (let i = 1; i < path.length; i++) {
      const previous = path[i - 1];
      const current = path[i];
      if (!previous || !current) continue;
      if (
        !Number.isInteger(previous.x) ||
        !Number.isInteger(previous.y) ||
        !Number.isInteger(current.x) ||
        !Number.isInteger(current.y)
      ) {
        continue;
      }
      const fromIndex = previous.y * size + previous.x;
      const toIndex = current.y * size + current.x;
      const edge = graph.edgeBetween(fromIndex, toIndex);
      if (!edge) continue;
      recordTrip(edge, delta);
      recorded += 1;
    }
    return recorded;
  };

  const getCount = (fromIndex: number, toIndex: number): number => {
    if (!isIndex(fromIndex) || !isIndex(toIndex)) return 0;
    return entries.get(edgeKey(fromIndex, toIndex))?.count ?? 0;
  };

  const getEdge = (fromIndex: number, toIndex: number): FlowEdgeData | null => {
    if (!isIndex(fromIndex) || !isIndex(toIndex)) return null;
    const entry = entries.get(edgeKey(fromIndex, toIndex));
    return entry ? toEdgeData(entry) : null;
  };

  const getHint = (fromIndex: number, toIndex: number): CongestionLevel => {
    if (!isIndex(fromIndex) || !isIndex(toIndex)) return 'free';
    const entry = entries.get(edgeKey(fromIndex, toIndex));
    if (!entry) return 'free';
    return getCongestionHint(entry.count, capacityAt(entry.fromIndex, entry.toIndex));
  };

  const buildEdges = (): readonly FlowEdgeData[] => {
    const list = Array.from(entries.values(), toEdgeData);
    list.sort((a, b) => a.fromIndex - b.fromIndex || a.toIndex - b.toIndex);
    return Object.freeze(list);
  };

  const snapshot = (): FlowSnapshot => {
    const edges = buildEdges();
    let totalTrips = 0;
    let peakCount = 0;
    let congestedEdges = 0;
    for (const edge of edges) {
      totalTrips += edge.count;
      if (edge.count > peakCount) peakCount = edge.count;
      if (edge.hint !== 'free') congestedEdges += 1;
    }
    return Object.freeze({
      tick: currentTick,
      totalTrips,
      edgeCount: edges.length,
      peakCount,
      congestedEdges,
      edges,
    });
  };

  const reset = (): void => {
    entries.clear();
  };

  const beginTick = (tick?: number): number => {
    if (
      tick !== undefined &&
      (typeof tick !== 'number' || !Number.isInteger(tick) || tick < 0)
    ) {
      throw new Error('Flow tick must be a non-negative integer.');
    }
    entries.clear();
    currentTick = tick === undefined ? currentTick + 1 : tick;
    return currentTick;
  };

  const clear = (): void => {
    entries.clear();
    currentTick = 0;
  };

  const tracker: FlowTracker = {
    get tick(): number {
      return currentTick;
    },
    recordTrip,
    recordEdgeTrip,
    recordPath,
    getCount,
    getEdge,
    getHint,
    edges: buildEdges,
    snapshot,
    reset,
    beginTick,
    clear,
  };
  return Object.freeze(tracker);
}

// Convenience type guard for code that receives a RoadEdge from the road graph.
export function recordEdgeOnFlow(flow: FlowTracker, edge: RoadEdge, amount = 1): number {
  return flow.recordTrip(edge, amount);
}
