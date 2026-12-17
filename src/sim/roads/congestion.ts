import {
  FLOW_RULES,
  getCongestionHint,
  type CongestionLevel,
  type FlowEdgeData,
  type FlowSnapshot,
  type FlowTracker,
} from './flow';
import { ROAD_GRAPH_RULES, type RoadEdge } from './graph';

// Road congestion model (RD-013). Plain TypeScript, no Three.js.
//
// Traffic on a directed road edge is compared with the edge capacity (trips per tick).
// The level thresholds are the same as the RD-011 flow overlay data (FLOW_RULES):
//   ratio = count / capacity
//   ratio <  busyRatio   -> 'free'   (no delay, no extra cost)
//   ratio >= busyRatio   -> 'busy'   (1-3 extra ticks, linear between the thresholds)
//   ratio >= jammedRatio -> 'jammed' (4 extra ticks, +4 ticks per full capacity above jammed)
// Delay is capped at maxDelayTicks. Extra pathfinding cost is delayTicks * costPerDelayTick.
// Every result is deterministic from count, capacity and base edge cost, so identical
// inputs always give identical JSON. Free-flow edges add nothing.
//
// A congestion model stores traffic counts per directed edge, can load counts from flow
// overlay data (FlowTracker, FlowSnapshot or a list of FlowEdgeData), and returns edge and
// path delay/cost. `congestionFromFlow` derives the same delay and cost data directly from
// a flow snapshot without a model. Flow data already shows the level as `hint` and the
// clamped ratio as `congestion`; the model reports the same values for the same counts.

export const CONGESTION_RULES = Object.freeze({
  busyRatio: FLOW_RULES.busyRatio,
  jammedRatio: FLOW_RULES.jammedRatio,
  // Extra ticks on a busy edge at the busy threshold.
  minBusyDelayTicks: 1,
  // Extra ticks on a jammed edge at exactly the jammed threshold.
  jammedDelayTicks: 4,
  // Extra ticks for each full capacity above the jammed threshold.
  overloadDelayTicksPerCapacity: 4,
  // Hard cap on extra ticks per edge.
  maxDelayTicks: 8,
  // Extra path cost per tick of delay.
  costPerDelayTick: 1,
  ticksPerSecond: 10,
});

export interface CongestionEdgeInput {
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly count: number;
  readonly capacity?: number;
  // Edge cost before congestion, including slope cost. Default ROAD_GRAPH_RULES.baseEdgeCost.
  readonly baseCost?: number;
}

export interface CongestionEdgeData {
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly count: number;
  readonly capacity: number;
  // count / capacity (0 when count is 0).
  readonly ratio: number;
  // count / capacity clamped to 0..1 for overlays, same as FlowEdgeData.congestion.
  readonly congestion: number;
  // Same level as FlowEdgeData.hint for the same count and capacity.
  readonly hint: CongestionLevel;
  readonly delayTicks: number;
  readonly delaySeconds: number;
  readonly baseCost: number;
  readonly extraCost: number;
  readonly totalCost: number;
}

export interface CongestionSnapshot {
  readonly edgeCapacity: number;
  readonly edgeCount: number;
  readonly totalTraffic: number;
  readonly busyEdges: number;
  readonly jammedEdges: number;
  readonly totalDelayTicks: number;
  readonly totalDelaySeconds: number;
  readonly totalExtraCost: number;
  readonly edges: readonly CongestionEdgeData[];
}

export interface CongestionPathCost {
  readonly edgeCount: number;
  readonly congestedEdges: number;
  readonly baseCost: number;
  readonly delayTicks: number;
  readonly delaySeconds: number;
  readonly extraCost: number;
  readonly totalCost: number;
}

export interface CongestionModelOptions {
  // Trips per tick before an edge is jammed. Default FLOW_RULES.edgeCapacityPerTick.
  readonly edgeCapacity?: number;
  // Optional per-edge capacity override. Invalid or throwing results use edgeCapacity.
  readonly capacityFor?: (fromIndex: number, toIndex: number) => number;
  // Base edge cost when no explicit cost is given. Default ROAD_GRAPH_RULES.baseEdgeCost.
  readonly baseCost?: number;
  // Optional per-edge base cost override. Invalid or throwing results use baseCost.
  readonly baseCostFor?: (fromIndex: number, toIndex: number) => number;
}

export interface CongestionModel {
  readonly edgeCapacity: number;
  readonly baseCost: number;
  // Add trips to a directed edge. Returns the edge count after the update, or 0 if ignored.
  recordTraffic(fromIndex: number, toIndex: number, amount?: number): number;
  // Replace the count of a directed edge. Zero or less removes the edge; returns the count.
  setTraffic(fromIndex: number, toIndex: number, count: number): number;
  getTraffic(fromIndex: number, toIndex: number): number;
  // Replace traffic with the counts (and capacities) from flow overlay data. Returns the number of edges loaded.
  loadFlow(flow: FlowSnapshot | FlowTracker | readonly FlowEdgeData[]): number;
  clear(): void;
  // Congestion data for an edge with traffic, or null when the edge has no traffic.
  getEdge(fromIndex: number, toIndex: number): CongestionEdgeData | null;
  getHint(fromIndex: number, toIndex: number): CongestionLevel;
  getDelayTicks(fromIndex: number, toIndex: number): number;
  getExtraCost(fromIndex: number, toIndex: number): number;
  // Base edge cost before congestion.
  getBaseCost(fromIndex: number, toIndex: number, baseCost?: number): number;
  // Base edge cost plus congestion extra cost. Free or unknown edges return the base cost.
  getEdgeCost(fromIndex: number, toIndex: number, baseCost?: number): number;
  edges(): readonly CongestionEdgeData[];
  snapshot(): CongestionSnapshot;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function edgeKey(fromIndex: number, toIndex: number): string {
  return `${fromIndex}>${toIndex}`;
}

function isEdgeRef(fromIndex: unknown, toIndex: unknown): boolean {
  return isIndex(fromIndex) && isIndex(toIndex) && fromIndex !== toIndex;
}

// Traffic counts are whole trips: negative, non-finite or fractional values floor to whole trips.
export function normalizeCongestionCount(count: number): number {
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) return 0;
  return Math.floor(count);
}

export function normalizeCongestionCapacity(capacity: number | undefined): number {
  if (typeof capacity !== 'number' || !Number.isFinite(capacity) || capacity <= 0) {
    return FLOW_RULES.edgeCapacityPerTick;
  }
  return capacity;
}

function normalizeBaseCost(baseCost: number | undefined): number {
  if (typeof baseCost !== 'number' || !Number.isFinite(baseCost) || baseCost < 0) {
    return ROAD_GRAPH_RULES.baseEdgeCost;
  }
  return baseCost;
}

// Absorbs binary floating point error on exact delay steps (for example 2/3 of capacity).
const DELAY_STEP_EPSILON = 1e-9;

// Extra ticks a vehicle loses on an edge with this trip count and capacity.
export function getCongestionDelayTicks(count: number, capacity?: number): number {
  const trips = normalizeCongestionCount(count);
  if (trips === 0) return 0;
  const edgeCapacity = normalizeCongestionCapacity(capacity);
  const ratio = trips / edgeCapacity;
  const hint = getCongestionHint(trips, edgeCapacity);
  if (hint === 'free') return 0;
  if (hint === 'busy') {
    const progress =
      (ratio - CONGESTION_RULES.busyRatio) /
      (CONGESTION_RULES.jammedRatio - CONGESTION_RULES.busyRatio);
    const span = CONGESTION_RULES.jammedDelayTicks - CONGESTION_RULES.minBusyDelayTicks;
    const delay =
      CONGESTION_RULES.minBusyDelayTicks + Math.floor(progress * span + DELAY_STEP_EPSILON);
    return Math.min(CONGESTION_RULES.jammedDelayTicks - 1, delay);
  }
  const overload = ratio - CONGESTION_RULES.jammedRatio;
  const delay =
    CONGESTION_RULES.jammedDelayTicks +
    Math.floor(
      overload * CONGESTION_RULES.overloadDelayTicksPerCapacity + DELAY_STEP_EPSILON,
    );
  return Math.min(CONGESTION_RULES.maxDelayTicks, delay);
}

// Extra pathfinding cost for an edge with this trip count and capacity.
export function getCongestionExtraCost(count: number, capacity?: number): number {
  return getCongestionDelayTicks(count, capacity) * CONGESTION_RULES.costPerDelayTick;
}

// Full congestion data for one directed edge. Returns null for a malformed edge reference.
export function getEdgeCongestion(input: CongestionEdgeInput): CongestionEdgeData | null {
  if (!isRecord(input)) return null;
  const { fromIndex, toIndex } = input;
  if (!isEdgeRef(fromIndex, toIndex)) return null;
  const count = normalizeCongestionCount(input.count);
  const capacity = normalizeCongestionCapacity(input.capacity);
  const baseCost = normalizeBaseCost(input.baseCost);
  const ratio = count / capacity;
  const hint = getCongestionHint(count, capacity);
  const delayTicks = getCongestionDelayTicks(count, capacity);
  const extraCost = delayTicks * CONGESTION_RULES.costPerDelayTick;
  return Object.freeze({
    fromIndex,
    toIndex,
    count,
    capacity,
    ratio,
    congestion: Math.min(1, ratio),
    hint,
    delayTicks,
    delaySeconds: delayTicks / CONGESTION_RULES.ticksPerSecond,
    baseCost,
    extraCost,
    totalCost: baseCost + extraCost,
  });
}

// Congestion data for one flow overlay edge. Uses the flow edge's own count and capacity,
// so hint and congestion always match the flow data.
export function getFlowEdgeCongestion(
  edge: FlowEdgeData,
  baseCost?: number,
): CongestionEdgeData | null {
  if (!isRecord(edge)) return null;
  return getEdgeCongestion({
    fromIndex: edge.fromIndex,
    toIndex: edge.toIndex,
    count: edge.count,
    capacity: edge.capacity,
    baseCost,
  });
}

function compareEdges(a: CongestionEdgeData, b: CongestionEdgeData): number {
  return a.fromIndex - b.fromIndex || a.toIndex - b.toIndex;
}

// Derive delay and cost data for every edge in flow overlay data, sorted by edge.
export function congestionFromFlow(
  flow: FlowSnapshot | readonly FlowEdgeData[],
  options: { readonly baseCost?: number } = {},
): readonly CongestionEdgeData[] {
  const rawEdges: readonly unknown[] = Array.isArray(flow)
    ? flow
    : isRecord(flow) && Array.isArray(flow.edges)
      ? flow.edges
      : [];
  const baseCost = isRecord(options) ? options.baseCost : undefined;
  const list: CongestionEdgeData[] = [];
  for (const raw of rawEdges) {
    const data = getFlowEdgeCongestion(raw as FlowEdgeData, baseCost);
    if (data) list.push(data);
  }
  list.sort(compareEdges);
  return Object.freeze(list.map((edge) => Object.freeze(edge)));
}

function flowEdgesOf(flow: FlowSnapshot | FlowTracker | readonly FlowEdgeData[] | unknown): readonly FlowEdgeData[] {
  if (Array.isArray(flow)) return flow as readonly FlowEdgeData[];
  if (!isRecord(flow)) return [];
  const snapshotFn = (flow as { snapshot?: unknown }).snapshot;
  if (typeof snapshotFn === 'function') {
    try {
      const snapshot = (snapshotFn as () => unknown).call(flow);
      if (isRecord(snapshot) && Array.isArray(snapshot.edges)) {
        return snapshot.edges as readonly FlowEdgeData[];
      }
    } catch {
      return [];
    }
    return [];
  }
  if (Array.isArray(flow.edges)) return flow.edges as readonly FlowEdgeData[];
  return [];
}

export function createCongestionModel(options: CongestionModelOptions = {}): CongestionModel {
  if (!isRecord(options)) throw new Error('Congestion model options must be an object.');
  const edgeCapacity = options.edgeCapacity ?? FLOW_RULES.edgeCapacityPerTick;
  if (typeof edgeCapacity !== 'number' || !Number.isFinite(edgeCapacity) || edgeCapacity <= 0) {
    throw new Error('Congestion edge capacity must be a positive finite number.');
  }
  const baseCost = options.baseCost ?? ROAD_GRAPH_RULES.baseEdgeCost;
  if (typeof baseCost !== 'number' || !Number.isFinite(baseCost) || baseCost < 0) {
    throw new Error('Congestion base cost must be a non-negative finite number.');
  }
  if (options.capacityFor !== undefined && typeof options.capacityFor !== 'function') {
    throw new Error('Congestion capacityFor must be a function.');
  }
  if (options.baseCostFor !== undefined && typeof options.baseCostFor !== 'function') {
    throw new Error('Congestion baseCostFor must be a function.');
  }
  const capacityFor = options.capacityFor;
  const baseCostFor = options.baseCostFor;

  const counts = new Map<string, number>();
  const refs = new Map<string, { readonly fromIndex: number; readonly toIndex: number }>();
  // Capacities that came with flow edge data; manual traffic uses capacityFor/edgeCapacity.
  const flowCapacities = new Map<string, number>();

  const resolveCapacity = (fromIndex: number, toIndex: number, key: string): number => {
    const fixed = flowCapacities.get(key);
    if (fixed !== undefined) return fixed;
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

  const resolveBaseCost = (fromIndex: number, toIndex: number, explicit?: number): number => {
    if (explicit !== undefined) {
      if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit >= 0) return explicit;
    }
    if (baseCostFor) {
      try {
        const value = baseCostFor(fromIndex, toIndex);
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
      } catch {
        // Fall back to the base cost on bad custom cost logic.
      }
    }
    return baseCost;
  };

  const buildEdge = (
    fromIndex: number,
    toIndex: number,
    count: number,
    key: string,
  ): CongestionEdgeData => {
    const capacity = resolveCapacity(fromIndex, toIndex, key);
    const data = getEdgeCongestion({
      fromIndex,
      toIndex,
      count,
      capacity,
      baseCost: resolveBaseCost(fromIndex, toIndex),
    });
    if (!data) throw new Error('Invalid congestion edge.');
    return data;
  };

  const recordTraffic = (fromIndex: number, toIndex: number, amount = 1): number => {
    if (!isEdgeRef(fromIndex, toIndex)) return 0;
    const delta = normalizeCongestionCount(amount);
    if (delta <= 0) return 0;
    const key = edgeKey(fromIndex, toIndex);
    const next = (counts.get(key) ?? 0) + delta;
    counts.set(key, next);
    if (!refs.has(key)) refs.set(key, { fromIndex, toIndex });
    return next;
  };

  const setTraffic = (fromIndex: number, toIndex: number, count: number): number => {
    if (!isEdgeRef(fromIndex, toIndex)) return 0;
    const next = normalizeCongestionCount(count);
    const key = edgeKey(fromIndex, toIndex);
    if (next <= 0) {
      counts.delete(key);
      refs.delete(key);
      flowCapacities.delete(key);
      return 0;
    }
    counts.set(key, next);
    if (!refs.has(key)) refs.set(key, { fromIndex, toIndex });
    return next;
  };

  const getTraffic = (fromIndex: number, toIndex: number): number => {
    if (!isEdgeRef(fromIndex, toIndex)) return 0;
    return counts.get(edgeKey(fromIndex, toIndex)) ?? 0;
  };

  const clear = (): void => {
    counts.clear();
    refs.clear();
    flowCapacities.clear();
  };

  const loadFlow = (flow: FlowSnapshot | FlowTracker | readonly FlowEdgeData[]): number => {
    clear();
    const rawEdges = flowEdgesOf(flow);
    let loaded = 0;
    for (const raw of rawEdges) {
      if (!isRecord(raw)) continue;
      const { fromIndex, toIndex } = raw;
      if (!isEdgeRef(fromIndex, toIndex)) continue;
      const count = normalizeCongestionCount(raw.count as number);
      if (count <= 0) continue;
      const key = edgeKey(fromIndex, toIndex);
      const existing = counts.get(key) ?? 0;
      counts.set(key, existing + count);
      if (!refs.has(key)) refs.set(key, { fromIndex, toIndex });
      const capacity = raw.capacity;
      if (typeof capacity === 'number' && Number.isFinite(capacity) && capacity > 0) {
        flowCapacities.set(key, capacity);
      }
      loaded += 1;
    }
    return loaded;
  };

  const getEdge = (fromIndex: number, toIndex: number): CongestionEdgeData | null => {
    if (!isEdgeRef(fromIndex, toIndex)) return null;
    const key = edgeKey(fromIndex, toIndex);
    const count = counts.get(key);
    if (count === undefined) return null;
    return buildEdge(fromIndex, toIndex, count, key);
  };

  const getHint = (fromIndex: number, toIndex: number): CongestionLevel => {
    if (!isEdgeRef(fromIndex, toIndex)) return 'free';
    const key = edgeKey(fromIndex, toIndex);
    const count = counts.get(key);
    if (count === undefined) return 'free';
    return getCongestionHint(count, resolveCapacity(fromIndex, toIndex, key));
  };

  const getDelayTicks = (fromIndex: number, toIndex: number): number => {
    if (!isEdgeRef(fromIndex, toIndex)) return 0;
    const key = edgeKey(fromIndex, toIndex);
    const count = counts.get(key);
    if (count === undefined) return 0;
    return getCongestionDelayTicks(count, resolveCapacity(fromIndex, toIndex, key));
  };

  const getExtraCost = (fromIndex: number, toIndex: number): number => {
    return getDelayTicks(fromIndex, toIndex) * CONGESTION_RULES.costPerDelayTick;
  };

  const getBaseCost = (fromIndex: number, toIndex: number, explicit?: number): number => {
    if (!isEdgeRef(fromIndex, toIndex)) return normalizeBaseCost(explicit);
    return resolveBaseCost(fromIndex, toIndex, explicit);
  };

  const getEdgeCost = (fromIndex: number, toIndex: number, explicit?: number): number => {
    const edgeBase = getBaseCost(fromIndex, toIndex, explicit);
    if (!isEdgeRef(fromIndex, toIndex)) return edgeBase;
    return edgeBase + getExtraCost(fromIndex, toIndex);
  };

  const edges = (): readonly CongestionEdgeData[] => {
    const list: CongestionEdgeData[] = [];
    for (const [key, ref] of refs) {
      const count = counts.get(key);
      if (count === undefined) continue;
      list.push(buildEdge(ref.fromIndex, ref.toIndex, count, key));
    }
    list.sort(compareEdges);
    return Object.freeze(list);
  };

  const snapshot = (): CongestionSnapshot => {
    const list = edges();
    let totalTraffic = 0;
    let busyEdges = 0;
    let jammedEdges = 0;
    let totalDelayTicks = 0;
    let totalExtraCost = 0;
    for (const edge of list) {
      totalTraffic += edge.count;
      if (edge.hint === 'busy') busyEdges += 1;
      else if (edge.hint === 'jammed') jammedEdges += 1;
      totalDelayTicks += edge.delayTicks;
      totalExtraCost += edge.extraCost;
    }
    return Object.freeze({
      edgeCapacity,
      edgeCount: list.length,
      totalTraffic,
      busyEdges,
      jammedEdges,
      totalDelayTicks,
      totalDelaySeconds: totalDelayTicks / CONGESTION_RULES.ticksPerSecond,
      totalExtraCost,
      edges: list,
    });
  };

  const model: CongestionModel = {
    edgeCapacity,
    baseCost,
    recordTraffic,
    setTraffic,
    getTraffic,
    loadFlow,
    clear,
    getEdge,
    getHint,
    getDelayTicks,
    getExtraCost,
    getBaseCost,
    getEdgeCost,
    edges,
    snapshot,
  };
  return Object.freeze(model);
}

// Delay and cost of a road edge list (for example RoadPath.edges) under a congestion model.
// Each edge base cost comes from edge.cost (including slope cost), or the model base cost
// when the edge has no valid cost. Edges with no traffic add no delay or extra cost.
export function getPathCongestion(
  model: CongestionModel,
  edges: readonly Pick<RoadEdge, 'fromIndex' | 'toIndex' | 'cost'>[],
): CongestionPathCost {
  if (!model || !Array.isArray(edges)) {
    return Object.freeze({
      edgeCount: 0,
      congestedEdges: 0,
      baseCost: 0,
      delayTicks: 0,
      delaySeconds: 0,
      extraCost: 0,
      totalCost: 0,
    });
  }
  let edgeCount = 0;
  let congestedEdges = 0;
  let baseTotal = 0;
  let delayTicks = 0;
  let extraCost = 0;
  for (const edge of edges) {
    if (!isRecord(edge)) continue;
    const rawFrom = (edge as { fromIndex?: unknown }).fromIndex;
    const rawTo = (edge as { toIndex?: unknown }).toIndex;
    if (!isEdgeRef(rawFrom, rawTo)) continue;
    const fromIndex = rawFrom as number;
    const toIndex = rawTo as number;
    const rawCost = (edge as { cost?: unknown }).cost;
    const explicitCost =
      typeof rawCost === 'number' && Number.isFinite(rawCost) && rawCost >= 0
        ? rawCost
        : undefined;
    edgeCount += 1;
    baseTotal += model.getBaseCost(fromIndex, toIndex, explicitCost);
    const data = model.getEdge(fromIndex, toIndex);
    if (!data) continue;
    delayTicks += data.delayTicks;
    extraCost += data.extraCost;
    if (data.hint !== 'free') congestedEdges += 1;
  }
  return Object.freeze({
    edgeCount,
    congestedEdges,
    baseCost: baseTotal,
    delayTicks,
    delaySeconds: delayTicks / CONGESTION_RULES.ticksPerSecond,
    extraCost,
    totalCost: baseTotal + extraCost,
  });
}
