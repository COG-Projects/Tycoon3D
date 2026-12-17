import { describe, expect, test } from 'bun:test';
import {
  CONGESTION_RULES,
  congestionFromFlow,
  createCongestionModel,
  getCongestionDelayTicks,
  getCongestionExtraCost,
  getEdgeCongestion,
  getFlowEdgeCongestion,
  getPathCongestion,
  normalizeCongestionCapacity,
  normalizeCongestionCount,
} from '../../../src/sim/roads/congestion';
import { FLOW_RULES, createFlowTracker } from '../../../src/sim/roads/flow';
import { createRoadGraph } from '../../../src/sim/roads/graph';

function index(size: number, x: number, y: number): number {
  return y * size + x;
}

describe('RD-013 congestion model', () => {
  test('rules use the flow thresholds and free flow adds no delay or cost', () => {
    expect(CONGESTION_RULES).toEqual({
      busyRatio: 0.5,
      jammedRatio: 1,
      minBusyDelayTicks: 1,
      jammedDelayTicks: 4,
      overloadDelayTicksPerCapacity: 4,
      maxDelayTicks: 8,
      costPerDelayTick: 1,
      ticksPerSecond: 10,
    });
    expect(Object.isFrozen(CONGESTION_RULES)).toBe(true);
    expect(CONGESTION_RULES.busyRatio).toBe(FLOW_RULES.busyRatio);
    expect(CONGESTION_RULES.jammedRatio).toBe(FLOW_RULES.jammedRatio);

    expect(normalizeCongestionCount(0)).toBe(0);
    expect(normalizeCongestionCount(-4)).toBe(0);
    expect(normalizeCongestionCount(Number.NaN)).toBe(0);
    expect(normalizeCongestionCount(Number.POSITIVE_INFINITY)).toBe(0);
    expect(normalizeCongestionCount(1)).toBe(1);
    expect(normalizeCongestionCount(3.9)).toBe(3);
    expect(normalizeCongestionCapacity(undefined)).toBe(FLOW_RULES.edgeCapacityPerTick);
    expect(normalizeCongestionCapacity(0)).toBe(FLOW_RULES.edgeCapacityPerTick);
    expect(normalizeCongestionCapacity(-2)).toBe(FLOW_RULES.edgeCapacityPerTick);
    expect(normalizeCongestionCapacity(Number.NaN)).toBe(FLOW_RULES.edgeCapacityPerTick);
    expect(normalizeCongestionCapacity(2)).toBe(2);
    expect(normalizeCongestionCapacity(2.5)).toBe(2.5);
    expect(normalizeCongestionCapacity(8)).toBe(8);

    // Free edges: under half capacity, zero trips or bad counts.
    for (const count of [0, 1, -3, Number.NaN, 1.9]) {
      expect(getCongestionDelayTicks(count, 4)).toBe(0);
      expect(getCongestionExtraCost(count, 4)).toBe(0);
    }
    // Bad capacities fall back to the flow capacity of 4 trips per tick.
    expect(getCongestionDelayTicks(2, 0)).toBe(1);
    expect(getCongestionDelayTicks(4, Number.NaN)).toBe(4);

    const free = getEdgeCongestion({ fromIndex: 0, toIndex: 1, count: 1, capacity: 4, baseCost: 1 });
    expect(free).toEqual({
      fromIndex: 0,
      toIndex: 1,
      count: 1,
      capacity: 4,
      ratio: 0.25,
      congestion: 0.25,
      hint: 'free',
      delayTicks: 0,
      delaySeconds: 0,
      baseCost: 1,
      extraCost: 0,
      totalCost: 1,
    });
    expect(Object.isFrozen(free)).toBe(true);

    const empty = createCongestionModel();
    expect(empty.snapshot()).toEqual({
      edgeCapacity: 4,
      edgeCount: 0,
      totalTraffic: 0,
      busyEdges: 0,
      jammedEdges: 0,
      totalDelayTicks: 0,
      totalDelaySeconds: 0,
      totalExtraCost: 0,
      edges: [],
    });
    expect(empty.getEdge(0, 1)).toBeNull();
    expect(empty.getTraffic(0, 1)).toBe(0);
    expect(empty.getHint(0, 1)).toBe('free');
    expect(empty.getDelayTicks(0, 1)).toBe(0);
    expect(empty.getExtraCost(0, 1)).toBe(0);
    expect(empty.getBaseCost(0, 1)).toBe(1);
    expect(empty.getEdgeCost(0, 1)).toBe(1);
    expect(empty.getEdgeCost(0, 1, 3)).toBe(3);
    expect(empty.edges()).toEqual([]);
  });

  test('busy and jammed edges add delay and cost based on traffic and capacity', () => {
    // Busy: ratio 0.5 gives 1 tick, 0.75 gives 2 ticks, near 1 gives 3 ticks.
    expect(getCongestionDelayTicks(2, 4)).toBe(1);
    expect(getCongestionDelayTicks(3, 4)).toBe(2);
    expect(getCongestionDelayTicks(7, 8)).toBe(3);
    expect(getCongestionDelayTicks(1, 2)).toBe(1);
    expect(getCongestionDelayTicks(3, 5)).toBe(1);
    expect(getCongestionDelayTicks(4, 5)).toBe(2);
    expect(getCongestionDelayTicks(9, 10)).toBe(3);
    expect(getCongestionExtraCost(3, 4)).toBe(2);

    // Jammed: exactly at capacity gives 4 ticks, overload adds 4 ticks per full capacity.
    expect(getCongestionDelayTicks(4, 4)).toBe(4);
    expect(getCongestionDelayTicks(5, 4)).toBe(5);
    expect(getCongestionDelayTicks(6, 4)).toBe(6);
    expect(getCongestionDelayTicks(7, 4)).toBe(7);
    expect(getCongestionDelayTicks(8, 4)).toBe(8);
    expect(getCongestionDelayTicks(12, 4)).toBe(8);
    expect(getCongestionDelayTicks(20, 4)).toBe(8);
    expect(getCongestionDelayTicks(2, 2)).toBe(4);
    expect(getCongestionDelayTicks(3, 2)).toBe(6);
    expect(getCongestionExtraCost(6, 4)).toBe(6);
    expect(getCongestionExtraCost(20, 4)).toBe(8);

    const busy = getEdgeCongestion({ fromIndex: 1, toIndex: 2, count: 3, capacity: 4, baseCost: 1 })!;
    expect(busy).toMatchObject({
      count: 3,
      capacity: 4,
      ratio: 0.75,
      congestion: 0.75,
      hint: 'busy',
      delayTicks: 2,
      delaySeconds: 0.2,
      baseCost: 1,
      extraCost: 2,
      totalCost: 3,
    });

    const jammed = getEdgeCongestion({ fromIndex: 2, toIndex: 3, count: 6, capacity: 4, baseCost: 1 })!;
    expect(jammed).toMatchObject({
      count: 6,
      capacity: 4,
      ratio: 1.5,
      congestion: 1,
      hint: 'jammed',
      delayTicks: 6,
      delaySeconds: 0.6,
      baseCost: 1,
      extraCost: 6,
      totalCost: 7,
    });

    // Extra cost adds to any base cost; fractional base costs stay exact; overload is capped.
    const costly = getEdgeCongestion({ fromIndex: 0, toIndex: 5, count: 3, capacity: 4, baseCost: 2.5 })!;
    expect(costly).toMatchObject({ baseCost: 2.5, extraCost: 2, totalCost: 4.5 });
    const capped = getEdgeCongestion({ fromIndex: 0, toIndex: 6, count: 40, capacity: 4, baseCost: 3 })!;
    expect(capped).toMatchObject({
      ratio: 10,
      congestion: 1,
      hint: 'jammed',
      delayTicks: 8,
      extraCost: 8,
      totalCost: 11,
    });

    // Bad base cost falls back to the graph base cost; bad counts are free.
    expect(getEdgeCongestion({ fromIndex: 0, toIndex: 1, count: 3, capacity: 4, baseCost: -5 })!.totalCost).toBe(3);
    expect(getEdgeCongestion({ fromIndex: 0, toIndex: 1, count: Number.NaN, capacity: 4 })!.hint).toBe('free');
    expect(getEdgeCongestion({ fromIndex: 0, toIndex: 1, count: 2, capacity: 0 })!.capacity).toBe(4);
    expect(getEdgeCongestion({ fromIndex: 0, toIndex: 1 } as never)).toMatchObject({
      count: 0,
      hint: 'free',
      delayTicks: 0,
      totalCost: 1,
    });

    // Malformed edge references are rejected.
    expect(getEdgeCongestion(null as never)).toBeNull();
    expect(getEdgeCongestion({ fromIndex: -1, toIndex: 2, count: 1 })).toBeNull();
    expect(getEdgeCongestion({ fromIndex: 0, toIndex: 1.5, count: 1 })).toBeNull();
    expect(getEdgeCongestion({ fromIndex: 2, toIndex: 2, count: 1 })).toBeNull();
    expect(getEdgeCongestion({ fromIndex: Number.NaN, toIndex: 2, count: 1 })).toBeNull();
  });

  test('congestion levels are visible in flow data and match the flow snapshot', () => {
    const flow = createFlowTracker();
    flow.recordEdgeTrip(0, 1); // 1 of 4: free
    flow.recordEdgeTrip(1, 0); // reverse direction: free
    flow.recordEdgeTrip(1, 2, 3); // 3 of 4: busy
    flow.recordEdgeTrip(2, 3, 6); // 6 of 4: jammed
    const snapshot = flow.snapshot();

    expect(snapshot.edges.map((edge) => [edge.fromIndex, edge.toIndex, edge.count, edge.hint])).toEqual([
      [0, 1, 1, 'free'],
      [1, 0, 1, 'free'],
      [1, 2, 3, 'busy'],
      [2, 3, 6, 'jammed'],
    ]);
    expect(snapshot.edges.map((edge) => edge.congestion)).toEqual([0.25, 0.25, 0.75, 1]);
    expect(snapshot.congestedEdges).toBe(2);

    const model = createCongestionModel();
    expect(model.loadFlow(snapshot)).toBe(4);
    const edges = model.edges();
    expect(edges.map((edge) => [edge.fromIndex, edge.toIndex, edge.count, edge.capacity, edge.congestion, edge.hint])).toEqual([
      [0, 1, 1, 4, 0.25, 'free'],
      [1, 0, 1, 4, 0.25, 'free'],
      [1, 2, 3, 4, 0.75, 'busy'],
      [2, 3, 6, 4, 1, 'jammed'],
    ]);
    expect(edges.map((edge) => edge.delayTicks)).toEqual([0, 0, 2, 6]);
    expect(edges.map((edge) => edge.extraCost)).toEqual([0, 0, 2, 6]);
    expect(edges.map((edge) => edge.totalCost)).toEqual([1, 1, 3, 7]);

    // The model level, intensity and delay agree with the flow overlay for every edge.
    for (const flowEdge of snapshot.edges) {
      const data = model.getEdge(flowEdge.fromIndex, flowEdge.toIndex)!;
      expect(data.hint).toBe(flowEdge.hint);
      expect(data.congestion).toBe(flowEdge.congestion);
      expect(data.count).toBe(flowEdge.count);
      expect(data.capacity).toBe(flowEdge.capacity);
      expect(model.getHint(flowEdge.fromIndex, flowEdge.toIndex)).toBe(flowEdge.hint);
      expect(model.getDelayTicks(flowEdge.fromIndex, flowEdge.toIndex)).toBe(data.delayTicks);
      expect(model.getEdgeCost(flowEdge.fromIndex, flowEdge.toIndex)).toBe(data.totalCost);
    }

    const totals = model.snapshot();
    expect(totals).toMatchObject({
      edgeCapacity: 4,
      edgeCount: 4,
      totalTraffic: 11,
      busyEdges: 1,
      jammedEdges: 1,
      totalDelayTicks: 8,
      totalDelaySeconds: 0.8,
      totalExtraCost: 8,
    });
    expect(totals.edges).toEqual(edges);
    expect(Object.isFrozen(totals)).toBe(true);
    expect(Object.isFrozen(totals.edges)).toBe(true);
    expect(Object.isFrozen(totals.edges[0])).toBe(true);

    // Loading the live flow tracker gives the same result as loading its snapshot.
    const fromTracker = createCongestionModel();
    expect(fromTracker.loadFlow(flow)).toBe(4);
    expect(JSON.stringify(fromTracker.snapshot())).toBe(JSON.stringify(totals));

    // Congestion derived directly from flow data matches the model and honours base cost.
    const derived = congestionFromFlow(snapshot);
    expect(JSON.stringify(derived)).toBe(JSON.stringify(edges));
    const derivedCostly = congestionFromFlow(snapshot, { baseCost: 2 });
    expect(derivedCostly.map((edge) => [edge.fromIndex, edge.toIndex, edge.baseCost, edge.extraCost, edge.totalCost])).toEqual([
      [0, 1, 2, 0, 2],
      [1, 0, 2, 0, 2],
      [1, 2, 2, 2, 4],
      [2, 3, 2, 6, 8],
    ]);
    expect(congestionFromFlow(snapshot.edges)).toEqual(derived);
    expect(congestionFromFlow([])).toEqual([]);
    expect(congestionFromFlow(null as never)).toEqual([]);

    // Flow edge data keeps its own capacity when loaded into a model with another capacity.
    const customFlow = createFlowTracker({
      edgeCapacity: 2,
      capacityFor: (fromIndex, toIndex) => (fromIndex === 0 && toIndex === 1 ? 3 : 2),
    });
    customFlow.recordEdgeTrip(0, 1, 2); // 2 of 3: busy
    customFlow.recordEdgeTrip(1, 2, 2); // 2 of 2: jammed
    const customSnapshot = customFlow.snapshot();
    expect(customSnapshot.edges.map((edge) => [edge.fromIndex, edge.toIndex, edge.capacity, edge.hint])).toEqual([
      [0, 1, 3, 'busy'],
      [1, 2, 2, 'jammed'],
    ]);
    const customModel = createCongestionModel({ edgeCapacity: 10 });
    expect(customModel.loadFlow(customSnapshot)).toBe(2);
    expect(customModel.edges().map((edge) => [edge.fromIndex, edge.toIndex, edge.capacity, edge.hint, edge.delayTicks])).toEqual([
      [0, 1, 3, 'busy', 2],
      [1, 2, 2, 'jammed', 4],
    ]);
    for (const flowEdge of customSnapshot.edges) {
      const data = customModel.getEdge(flowEdge.fromIndex, flowEdge.toIndex)!;
      expect(data.hint).toBe(flowEdge.hint);
      expect(data.congestion).toBe(flowEdge.congestion);
    }

    // Flow edge conversion helper handles single edges and bad input.
    const flowEdge = snapshot.edges[2];
    expect(getFlowEdgeCongestion(flowEdge)).toEqual(model.getEdge(1, 2));
    expect(getFlowEdgeCongestion(flowEdge, 5)).toMatchObject({ baseCost: 5, extraCost: 2, totalCost: 7 });
    expect(getFlowEdgeCongestion(null as never)).toBeNull();
  });

  test('model tracks traffic per directed edge and returns deterministic edge delay and cost', () => {
    const model = createCongestionModel();
    expect(model.edgeCapacity).toBe(4);
    expect(model.baseCost).toBe(1);
    expect(Object.isFrozen(model)).toBe(true);

    expect(model.recordTraffic(0, 1)).toBe(1);
    expect(model.getHint(0, 1)).toBe('free');
    expect(model.recordTraffic(0, 1)).toBe(2);
    expect(model.getHint(0, 1)).toBe('busy');
    expect(model.recordTraffic(0, 1)).toBe(3);
    expect(model.getTraffic(0, 1)).toBe(3);
    expect(model.getEdge(0, 1)).toEqual({
      fromIndex: 0,
      toIndex: 1,
      count: 3,
      capacity: 4,
      ratio: 0.75,
      congestion: 0.75,
      hint: 'busy',
      delayTicks: 2,
      delaySeconds: 0.2,
      baseCost: 1,
      extraCost: 2,
      totalCost: 3,
    });
    expect(model.getDelayTicks(0, 1)).toBe(2);
    expect(model.getExtraCost(0, 1)).toBe(2);
    expect(model.getEdgeCost(0, 1)).toBe(3);
    expect(model.getBaseCost(0, 1, 5)).toBe(5);
    expect(model.getEdgeCost(0, 1, 5)).toBe(7);

    // More trips make the edge jammed; the reverse directed edge stays free.
    expect(model.recordTraffic(0, 1, 3)).toBe(6);
    expect(model.getHint(0, 1)).toBe('jammed');
    expect(model.getEdge(0, 1)).toMatchObject({ delayTicks: 6, extraCost: 6, totalCost: 7 });
    expect(model.getHint(1, 0)).toBe('free');
    expect(model.getEdge(1, 0)).toBeNull();
    expect(model.getEdgeCost(1, 0)).toBe(1);

    // Fractional amounts floor to whole trips; invalid calls do nothing.
    expect(model.recordTraffic(2, 3, 2.9)).toBe(2);
    expect(model.recordTraffic(2, 3)).toBe(3);
    expect(model.getHint(2, 3)).toBe('busy');
    expect(model.recordTraffic(-1, 1)).toBe(0);
    expect(model.recordTraffic(1.5, 2)).toBe(0);
    expect(model.recordTraffic(2, 2)).toBe(0);
    expect(model.recordTraffic(0, 1, 0)).toBe(0);
    expect(model.recordTraffic(0, 1, -2)).toBe(0);
    expect(model.recordTraffic(0, 1, Number.NaN)).toBe(0);
    expect(model.recordTraffic(0, 1, Number.POSITIVE_INFINITY)).toBe(0);
    expect(model.getTraffic(0, 1)).toBe(6);
    expect(model.getTraffic(-1, 1)).toBe(0);
    expect(model.getEdge(2, 2)).toBeNull();
    expect(model.getHint(2, 2)).toBe('free');
    expect(model.getDelayTicks(-1, 2)).toBe(0);
    expect(model.getExtraCost(2, 2)).toBe(0);
    expect(model.getEdgeCost(2, 2, 4)).toBe(4);

    // setTraffic replaces the count, floors it and removes the edge at zero or less.
    expect(model.setTraffic(2, 3, 4)).toBe(4);
    expect(model.getHint(2, 3)).toBe('jammed');
    expect(model.setTraffic(2, 3, 1.9)).toBe(1);
    expect(model.getHint(2, 3)).toBe('free');
    expect(model.setTraffic(2, 3, 0)).toBe(0);
    expect(model.getEdge(2, 3)).toBeNull();
    expect(model.getTraffic(2, 3)).toBe(0);
    expect(model.getEdgeCost(2, 3)).toBe(1);
    expect(model.setTraffic(2, 3, 5)).toBe(5);
    expect(model.setTraffic(2, 3, -1)).toBe(0);
    expect(model.getEdge(2, 3)).toBeNull();
    expect(model.setTraffic(-1, 2, 5)).toBe(0);
    expect(model.setTraffic(2, 2, 5)).toBe(0);

    // Edges are sorted canonically and totals add up.
    model.setTraffic(4, 5, 2);
    model.setTraffic(0, 2, 4);
    const snapshot = model.snapshot();
    expect(snapshot.edges.map((edge) => [edge.fromIndex, edge.toIndex, edge.hint, edge.delayTicks])).toEqual([
      [0, 1, 'jammed', 6],
      [0, 2, 'jammed', 4],
      [4, 5, 'busy', 1],
    ]);
    expect(snapshot).toMatchObject({
      edgeCount: 3,
      totalTraffic: 6 + 4 + 2,
      busyEdges: 1,
      jammedEdges: 2,
      totalDelayTicks: 11,
      totalDelaySeconds: 1.1,
      totalExtraCost: 11,
    });
    expect(Object.isFrozen(snapshot)).toBe(true);

    // Earlier snapshots are stable after more traffic arrives.
    const earlier = model.snapshot();
    model.recordTraffic(4, 5, 10);
    expect(earlier.edges.find((edge) => edge.fromIndex === 4)?.delayTicks).toBe(1);
    expect(model.getEdge(4, 5)?.delayTicks).toBe(8);

    // clear() removes all traffic and capacity snapshots.
    model.clear();
    expect(model.snapshot()).toEqual({
      edgeCapacity: 4,
      edgeCount: 0,
      totalTraffic: 0,
      busyEdges: 0,
      jammedEdges: 0,
      totalDelayTicks: 0,
      totalDelaySeconds: 0,
      totalExtraCost: 0,
      edges: [],
    });
    expect(model.getEdge(4, 5)).toBeNull();

    // Replaying the same traffic gives byte-identical results.
    const replay = createCongestionModel();
    const sequence: Array<[number, number, number]> = [
      [0, 1, 1],
      [0, 1, 1],
      [0, 1, 1],
      [0, 1, 3],
      [2, 3, 2.9],
      [2, 3, 1],
      [4, 5, 2],
    ];
    for (const [from, to, amount] of sequence) replay.recordTraffic(from, to, amount);
    const first = createCongestionModel();
    for (const [from, to, amount] of sequence) first.recordTraffic(from, to, amount);
    expect(JSON.stringify(replay.snapshot())).toBe(JSON.stringify(first.snapshot()));
    expect(JSON.stringify(replay.edges())).toBe(JSON.stringify(first.edges()));
  });

  test('model options set capacity and base costs per edge with safe fallbacks', () => {
    const tight = createCongestionModel({ edgeCapacity: 2, baseCost: 2 });
    expect(tight.edgeCapacity).toBe(2);
    expect(tight.baseCost).toBe(2);
    expect(tight.recordTraffic(0, 1)).toBe(1);
    expect(tight.getEdge(0, 1)).toMatchObject({
      capacity: 2,
      ratio: 0.5,
      hint: 'busy',
      delayTicks: 1,
      extraCost: 1,
      baseCost: 2,
      totalCost: 3,
    });
    expect(tight.getEdgeCost(0, 1)).toBe(3);
    expect(tight.recordTraffic(0, 1)).toBe(2);
    expect(tight.getEdge(0, 1)).toMatchObject({ hint: 'jammed', delayTicks: 4, extraCost: 4, totalCost: 6 });
    expect(tight.getEdgeCost(0, 1)).toBe(6);

    const custom = createCongestionModel({
      edgeCapacity: 4,
      baseCost: 1,
      capacityFor: (fromIndex, toIndex) => {
        if (fromIndex === 0 && toIndex === 1) return 2;
        if (fromIndex === 2) throw new Error('bad capacity');
        if (fromIndex === 3) return -1;
        if (fromIndex === 4) return Number.NaN;
        return 8;
      },
      baseCostFor: (fromIndex, toIndex) => {
        if (fromIndex === 0 && toIndex === 1) return 3;
        if (fromIndex === 2) throw new Error('bad cost');
        if (fromIndex === 3) return -2;
        return 5;
      },
    });
    custom.recordTraffic(0, 1, 1); // capacity 2, base cost 3
    custom.recordTraffic(2, 3, 2); // capacity throws -> 4, cost throws -> 1
    custom.recordTraffic(3, 4, 4); // capacity -1 -> 4, cost -2 -> 1
    custom.recordTraffic(4, 5, 2); // capacity NaN -> 4, cost 5
    custom.recordTraffic(6, 7, 2); // capacity 8 -> free, cost 5
    expect(custom.getEdge(0, 1)).toMatchObject({
      capacity: 2,
      hint: 'busy',
      delayTicks: 1,
      baseCost: 3,
      extraCost: 1,
      totalCost: 4,
    });
    expect(custom.getEdgeCost(0, 1)).toBe(4);
    expect(custom.getBaseCost(0, 1)).toBe(3);
    expect(custom.getEdge(2, 3)).toMatchObject({ capacity: 4, hint: 'busy', delayTicks: 1, baseCost: 1, totalCost: 2 });
    expect(custom.getEdgeCost(2, 3)).toBe(2);
    expect(custom.getEdge(3, 4)).toMatchObject({ capacity: 4, hint: 'jammed', delayTicks: 4, baseCost: 1, totalCost: 5 });
    expect(custom.getEdgeCost(3, 4)).toBe(5);
    expect(custom.getEdge(4, 5)).toMatchObject({ capacity: 4, hint: 'busy', delayTicks: 1, baseCost: 5, totalCost: 6 });
    expect(custom.getEdgeCost(4, 5)).toBe(6);
    expect(custom.getEdge(6, 7)).toMatchObject({ capacity: 8, hint: 'free', delayTicks: 0, baseCost: 5, totalCost: 5 });
    expect(custom.getEdgeCost(6, 7)).toBe(5);
    // An explicit base cost overrides the per-edge lookup.
    expect(custom.getBaseCost(0, 1, 10)).toBe(10);
    expect(custom.getEdgeCost(0, 1, 10)).toBe(11);
    expect(custom.getEdgeCost(0, 1, -1)).toBe(4);

    // Zero base cost is allowed.
    const freeEdges = createCongestionModel({ baseCost: 0 });
    freeEdges.recordTraffic(0, 1, 3);
    expect(freeEdges.getEdgeCost(0, 1)).toBe(2);
    expect(freeEdges.getEdge(0, 1)?.totalCost).toBe(2);

    // Invalid options are rejected.
    expect(() => createCongestionModel(null as never)).toThrow('options must be an object');
    for (const edgeCapacity of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createCongestionModel({ edgeCapacity })).toThrow('edge capacity');
    }
    for (const baseCost of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createCongestionModel({ baseCost })).toThrow('base cost');
    }
    expect(() => createCongestionModel({ capacityFor: 'nope' as never })).toThrow('capacityFor');
    expect(() => createCongestionModel({ baseCostFor: 4 as never })).toThrow('baseCostFor');
  });

  test('path cost sums edge base costs, delay and extra cost on free, busy and jammed edges', () => {
    const size = 4;
    const roads = new Array<boolean>(size * size).fill(false);
    for (let x = 0; x < size; x++) roads[index(size, x, 1)] = true;
    const graph = createRoadGraph({
      state: {
        mapSize: size,
        heights: new Array<number>(size * size).fill(1),
        roads,
      },
      graphVersion: 0,
    });
    const edges = [
      graph.edgeBetween(index(size, 0, 1), index(size, 1, 1))!,
      graph.edgeBetween(index(size, 1, 1), index(size, 2, 1))!,
      graph.edgeBetween(index(size, 2, 1), index(size, 3, 1))!,
    ];
    expect(edges.every((edge) => edge !== null && edge.cost === 1)).toBe(true);

    const model = createCongestionModel();
    expect(getPathCongestion(model, edges)).toEqual({
      edgeCount: 3,
      congestedEdges: 0,
      baseCost: 3,
      delayTicks: 0,
      delaySeconds: 0,
      extraCost: 0,
      totalCost: 3,
    });

    model.recordTraffic(index(size, 0, 1), index(size, 1, 1), 3); // busy: 2 ticks
    model.recordTraffic(index(size, 2, 1), index(size, 3, 1), 6); // jammed: 6 ticks
    // Middle edge has no traffic: free flow.
    const congested = getPathCongestion(model, edges);
    expect(congested).toEqual({
      edgeCount: 3,
      congestedEdges: 2,
      baseCost: 3,
      delayTicks: 8,
      delaySeconds: 0.8,
      extraCost: 8,
      totalCost: 11,
    });
    expect(Object.isFrozen(congested)).toBe(true);

    // A free edge still uses its own base cost; slope cost is included.
    const costed = getPathCongestion(model, [
      { fromIndex: index(size, 0, 1), toIndex: index(size, 1, 1), cost: 3 },
      { fromIndex: index(size, 1, 1), toIndex: index(size, 2, 1), cost: 2 },
    ]);
    expect(costed).toEqual({
      edgeCount: 2,
      congestedEdges: 1,
      baseCost: 5,
      delayTicks: 2,
      delaySeconds: 0.2,
      extraCost: 2,
      totalCost: 7,
    });

    // Invalid edge entries are skipped; a missing cost falls back to the model base cost.
    expect(
      getPathCongestion(model, [
        { fromIndex: index(size, 0, 1), toIndex: index(size, 1, 1), cost: 2 },
        { fromIndex: -1, toIndex: 2, cost: 1 },
        { fromIndex: 2, toIndex: 2, cost: 1 },
        null as never,
      ]),
    ).toEqual({
      edgeCount: 1,
      congestedEdges: 1,
      baseCost: 2,
      delayTicks: 2,
      delaySeconds: 0.2,
      extraCost: 2,
      totalCost: 4,
    });
    expect(
      getPathCongestion(model, [{ fromIndex: 1, toIndex: 2, cost: Number.NaN } as never]),
    ).toEqual({
      edgeCount: 1,
      congestedEdges: 0,
      baseCost: 1,
      delayTicks: 0,
      delaySeconds: 0,
      extraCost: 0,
      totalCost: 1,
    });

    // Path cost with a custom base cost model.
    const custom = createCongestionModel({ baseCost: 2 });
    custom.recordTraffic(0, 1, 4); // capacity 4: jammed 4 ticks
    expect(getPathCongestion(custom, [{ fromIndex: 0, toIndex: 1, cost: Number.NaN } as never])).toEqual({
      edgeCount: 1,
      congestedEdges: 1,
      baseCost: 2,
      delayTicks: 4,
      delaySeconds: 0.4,
      extraCost: 4,
      totalCost: 6,
    });

    // Empty and malformed path inputs return a zero-cost result.
    const zero = {
      edgeCount: 0,
      congestedEdges: 0,
      baseCost: 0,
      delayTicks: 0,
      delaySeconds: 0,
      extraCost: 0,
      totalCost: 0,
    };
    expect(getPathCongestion(model, [])).toEqual(zero);
    expect(getPathCongestion(model, null as never)).toEqual(zero);
    expect(getPathCongestion(null as never, edges)).toEqual(zero);
  });
});
