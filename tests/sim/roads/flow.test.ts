import { describe, expect, test } from 'bun:test';
import { createRoadGraph } from '../../../src/sim/roads/graph';
import {
  FLOW_RULES,
  createFlowTracker,
  getCongestionHint,
  getCongestionRatio,
  recordEdgeOnFlow,
} from '../../../src/sim/roads/flow';
import type { TileCoord } from '../../../src/sim/types';

function index(size: number, x: number, y: number): number {
  return y * size + x;
}

describe('RD-011 flow overlay data', () => {
  test('aggregates vehicle trips per directed edge in the current tick', () => {
    const flow = createFlowTracker();
    expect(flow.tick).toBe(0);
    expect(flow.snapshot()).toEqual({
      tick: 0,
      totalTrips: 0,
      edgeCount: 0,
      peakCount: 0,
      congestedEdges: 0,
      edges: [],
    });
    expect(flow.getCount(0, 1)).toBe(0);
    expect(flow.getEdge(0, 1)).toBeNull();
    expect(flow.getHint(0, 1)).toBe('free');

    expect(flow.recordEdgeTrip(0, 1)).toBe(1);
    expect(flow.recordEdgeTrip(0, 1)).toBe(2);
    expect(flow.recordEdgeTrip(0, 1)).toBe(3);
    // Reverse direction is a separate directed edge.
    expect(flow.recordEdgeTrip(1, 0)).toBe(1);
    expect(flow.getCount(0, 1)).toBe(3);
    expect(flow.getCount(1, 0)).toBe(1);
    expect(flow.getHint(0, 1)).toBe('busy');
    expect(flow.getHint(1, 0)).toBe('free');

    const mid = flow.snapshot();
    expect(mid.tick).toBe(0);
    expect(mid.totalTrips).toBe(4);
    expect(mid.edgeCount).toBe(2);
    expect(mid.peakCount).toBe(3);
    expect(mid.congestedEdges).toBe(1);
    expect(mid.edges.map((edge) => [edge.fromIndex, edge.toIndex, edge.count])).toEqual([
      [0, 1, 3],
      [1, 0, 1],
    ]);
    expect(mid.edges[0]).toMatchObject({
      fromIndex: 0,
      toIndex: 1,
      count: 3,
      capacity: FLOW_RULES.edgeCapacityPerTick,
      hint: 'busy',
    });
    expect(mid.edges[0].congestion).toBeCloseTo(0.75, 10);
    expect(mid.edges[1].congestion).toBeCloseTo(0.25, 10);
    expect(Object.isFrozen(mid)).toBe(true);
    expect(Object.isFrozen(mid.edges)).toBe(true);
    expect(Object.isFrozen(mid.edges[0])).toBe(true);
    expect(flow.getEdge(0, 1)).toMatchObject({ count: 3, hint: 'busy' });
    expect(flow.edges()).toEqual(mid.edges);

    // Further records do not mutate an earlier snapshot.
    expect(flow.recordEdgeTrip(0, 1)).toBe(4);
    expect(mid.edges[0].count).toBe(3);
    expect(flow.getHint(0, 1)).toBe('jammed');
    expect(flow.snapshot().congestedEdges).toBe(1);

    // Full edge refs keep tile coordinates and direction, and the index helper works.
    const east = {
      fromIndex: index(4, 1, 1),
      toIndex: index(4, 2, 1),
      from: { x: 1, y: 1 },
      to: { x: 2, y: 1 },
      direction: 'east' as const,
    };
    expect(flow.recordTrip(east, 2)).toBe(2);
    expect(flow.recordTrip({ fromIndex: 5, toIndex: 6 })).toBe(3);
    const edge = flow.getEdge(5, 6);
    expect(edge).toMatchObject({
      fromIndex: 5,
      toIndex: 6,
      from: { x: 1, y: 1 },
      to: { x: 2, y: 1 },
      direction: 'east',
      count: 3,
      hint: 'busy',
    });

    // Map size derives coordinates for index-only records.
    const mapped = createFlowTracker({ mapSize: 4 });
    mapped.recordEdgeTrip(5, 6);
    expect(mapped.getEdge(5, 6)).toMatchObject({
      from: { x: 1, y: 1 },
      to: { x: 2, y: 1 },
      direction: null,
      count: 1,
    });
    expect(mapped.getEdge(100, 101)).toBeNull();
    mapped.recordEdgeTrip(100, 101);
    expect(mapped.getEdge(100, 101)?.from).toBeNull();

    // Reading edges from a real road graph edge records the full edge metadata.
    const size = 4;
    const roads = new Array<boolean>(size * size).fill(false);
    roads[index(size, 0, 1)] = true;
    roads[index(size, 1, 1)] = true;
    const graph = createRoadGraph({
      state: {
        mapSize: size,
        heights: new Array<number>(size * size).fill(1),
        roads,
      },
      graphVersion: 0,
    });
    const roadEdge = graph.edgesFrom(index(size, 0, 1))[0];
    expect(roadEdge).toBeDefined();
    expect(recordEdgeOnFlow(mapped, roadEdge)).toBe(1);
    expect(mapped.getEdge(index(size, 0, 1), index(size, 1, 1))).toMatchObject({
      from: { x: 0, y: 1 },
      to: { x: 1, y: 1 },
      direction: 'east',
      count: 1,
    });
  });

  test('records every edge of a tile path and ignores invalid path data', () => {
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
    const flow = createFlowTracker({ mapSize: size });
    const path: TileCoord[] = [
      { x: 0, y: 1 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
    ];
    expect(flow.recordPath(graph, path)).toBe(3);
    expect(flow.getCount(index(size, 0, 1), index(size, 1, 1))).toBe(1);
    expect(flow.getCount(index(size, 1, 1), index(size, 2, 1))).toBe(1);
    expect(flow.getCount(index(size, 2, 1), index(size, 3, 1))).toBe(1);
    expect(flow.getEdge(index(size, 0, 1), index(size, 1, 1))).toMatchObject({
      direction: 'east',
      from: { x: 0, y: 1 },
      to: { x: 1, y: 1 },
      count: 1,
    });
    expect(flow.snapshot().totalTrips).toBe(3);
    expect(flow.snapshot().edgeCount).toBe(3);

    // Amount applies to every edge; a path with a missing road skips that edge.
    expect(flow.recordPath(graph, path, 2)).toBe(3);
    expect(flow.getCount(index(size, 0, 1), index(size, 1, 1))).toBe(3);
    const partial = flow.recordPath(graph, [
      { x: 0, y: 1 },
      { x: 1, y: 1 },
      { x: 1, y: 2 },
      { x: 0, y: 2 },
    ]);
    expect(partial).toBe(1);
    expect(flow.getCount(index(size, 0, 1), index(size, 1, 1))).toBe(4);
    expect(flow.getHint(index(size, 0, 1), index(size, 1, 1))).toBe('jammed');

    // Invalid path calls record nothing.
    expect(flow.recordPath(graph, [{ x: 0, y: 1 }])).toBe(0);
    expect(flow.recordPath(graph, path, 0)).toBe(0);
    expect(flow.recordPath(graph, path, -2)).toBe(0);
    expect(flow.recordPath(graph, path, Number.NaN)).toBe(0);
    expect(flow.recordPath(null as never, path)).toBe(0);
    expect(flow.recordPath(graph, null as never)).toBe(0);
  });

  test('resets edge counts each tick and separates tick buckets', () => {
    const flow = createFlowTracker();
    flow.recordEdgeTrip(0, 1, 2);
    flow.recordEdgeTrip(1, 2, 3);
    expect(flow.snapshot().totalTrips).toBe(5);
    expect(flow.snapshot().edgeCount).toBe(2);

    // reset() clears counts for the current tick but keeps the tick number.
    flow.reset();
    expect(flow.tick).toBe(0);
    expect(flow.snapshot()).toEqual({
      tick: 0,
      totalTrips: 0,
      edgeCount: 0,
      peakCount: 0,
      congestedEdges: 0,
      edges: [],
    });
    expect(flow.getCount(0, 1)).toBe(0);
    expect(flow.getEdge(0, 1)).toBeNull();
    expect(flow.getHint(0, 1)).toBe('free');
    expect(flow.recordEdgeTrip(0, 1)).toBe(1);

    // beginTick() clears counts and advances the tick counter.
    expect(flow.beginTick()).toBe(1);
    expect(flow.tick).toBe(1);
    expect(flow.snapshot().totalTrips).toBe(0);
    expect(flow.snapshot().tick).toBe(1);
    flow.recordEdgeTrip(0, 1, 4);
    expect(flow.getHint(0, 1)).toBe('jammed');
    expect(flow.beginTick()).toBe(2);
    expect(flow.snapshot().totalTrips).toBe(0);
    expect(flow.snapshot().edges).toEqual([]);

    // Explicit tick numbers are accepted.
    expect(flow.beginTick(10)).toBe(10);
    expect(flow.tick).toBe(10);
    flow.recordEdgeTrip(2, 3, 2);
    expect(flow.snapshot().tick).toBe(10);
    expect(flow.getCount(0, 1)).toBe(0);
    expect(flow.getCount(2, 3)).toBe(2);
    expect(flow.beginTick()).toBe(11);

    // clear() resets counts and the tick number.
    flow.recordEdgeTrip(2, 3);
    flow.clear();
    expect(flow.tick).toBe(0);
    expect(flow.snapshot().totalTrips).toBe(0);
    expect(flow.snapshot().edges).toEqual([]);

    expect(() => flow.beginTick(-1)).toThrow('non-negative integer');
    expect(() => flow.beginTick(1.5)).toThrow('non-negative integer');
    expect(() => flow.beginTick(Number.NaN)).toThrow('non-negative integer');
  });

  test('exposes deterministic congestion hints for free, busy and jammed edges', () => {
    expect(FLOW_RULES).toEqual({
      edgeCapacityPerTick: 4,
      busyRatio: 0.5,
      jammedRatio: 1,
    });
    expect(getCongestionRatio(0, 4)).toBe(0);
    expect(getCongestionRatio(1, 4)).toBe(0.25);
    expect(getCongestionRatio(2, 4)).toBe(0.5);
    expect(getCongestionRatio(4, 4)).toBe(1);
    expect(getCongestionRatio(9, 4)).toBe(2.25);
    expect(getCongestionRatio(-1, 4)).toBe(0);
    expect(getCongestionRatio(Number.NaN, 4)).toBe(0);
    expect(getCongestionRatio(2, 0)).toBe(0);
    expect(getCongestionRatio(2, Number.NaN)).toBe(0);

    expect(getCongestionHint(0)).toBe('free');
    expect(getCongestionHint(-1)).toBe('free');
    expect(getCongestionHint(1)).toBe('free');
    expect(getCongestionHint(2)).toBe('busy');
    expect(getCongestionHint(3)).toBe('busy');
    expect(getCongestionHint(4)).toBe('jammed');
    expect(getCongestionHint(10)).toBe('jammed');
    expect(getCongestionHint(1, 2)).toBe('busy');
    expect(getCongestionHint(2, 2)).toBe('jammed');
    expect(getCongestionHint(4, 10)).toBe('free');
    expect(getCongestionHint(5, 10)).toBe('busy');
    expect(getCongestionHint(10, 10)).toBe('jammed');
    expect(getCongestionHint(3, 0)).toBe('free');
    expect(getCongestionHint(Number.NaN, 4)).toBe('free');

    // Default capacity thresholds in a tracker snapshot.
    const flow = createFlowTracker();
    flow.recordEdgeTrip(0, 1, 1);
    flow.recordEdgeTrip(1, 2, 2);
    flow.recordEdgeTrip(2, 3, 4);
    flow.recordEdgeTrip(3, 4, 9);
    const snapshot = flow.snapshot();
    expect(snapshot.edges.map((edge) => [edge.count, edge.hint, edge.congestion])).toEqual([
      [1, 'free', 0.25],
      [2, 'busy', 0.5],
      [4, 'jammed', 1],
      [9, 'jammed', 1],
    ]);
    expect(snapshot.congestedEdges).toBe(3);
    expect(snapshot.peakCount).toBe(9);
    expect(snapshot.totalTrips).toBe(16);

    // Custom capacities and per-edge capacity functions change the hints.
    const tight = createFlowTracker({ edgeCapacity: 2 });
    tight.recordEdgeTrip(0, 1, 1);
    tight.recordEdgeTrip(1, 2, 2);
    expect(tight.getHint(0, 1)).toBe('busy');
    expect(tight.getHint(1, 2)).toBe('jammed');
    expect(tight.getEdge(0, 1)?.capacity).toBe(2);
    expect(tight.getEdge(0, 1)?.congestion).toBe(0.5);

    const perEdge = createFlowTracker({
      edgeCapacity: 4,
      capacityFor: (fromIndex, toIndex) => {
        if (fromIndex === 0 && toIndex === 1) return 2;
        if (fromIndex === 2) throw new Error('bad capacity');
        if (fromIndex === 3) return -1;
        return 8;
      },
    });
    perEdge.recordEdgeTrip(0, 1, 1);
    perEdge.recordEdgeTrip(1, 2, 1);
    perEdge.recordEdgeTrip(2, 3, 4);
    perEdge.recordEdgeTrip(3, 4, 4);
    expect(perEdge.getEdge(0, 1)).toMatchObject({ capacity: 2, hint: 'busy', congestion: 0.5 });
    expect(perEdge.getEdge(1, 2)).toMatchObject({ capacity: 8, hint: 'free', congestion: 0.125 });
    // Throwing and invalid capacity functions fall back to the base capacity of 4.
    expect(perEdge.getEdge(2, 3)).toMatchObject({ capacity: 4, hint: 'jammed', congestion: 1 });
    expect(perEdge.getEdge(3, 4)).toMatchObject({ capacity: 4, hint: 'jammed', congestion: 1 });
    expect(perEdge.snapshot().congestedEdges).toBe(3);

    // Invalid tracker options are rejected.
    expect(() => createFlowTracker({ mapSize: 0 })).toThrow('map size');
    expect(() => createFlowTracker({ mapSize: 1.5 })).toThrow('map size');
    expect(() => createFlowTracker({ edgeCapacity: 0 })).toThrow('capacity');
    expect(() => createFlowTracker({ edgeCapacity: -2 })).toThrow('capacity');
    expect(() => createFlowTracker({ edgeCapacity: Number.NaN })).toThrow('capacity');
    expect(() =>
      createFlowTracker({ capacityFor: 'nope' as never }),
    ).toThrow('capacityFor');
  });

  test('ignores malformed trip records without creating edges', () => {
    const flow = createFlowTracker();
    expect(flow.recordEdgeTrip(-1, 1)).toBe(0);
    expect(flow.recordEdgeTrip(0, -1)).toBe(0);
    expect(flow.recordEdgeTrip(1.5, 2)).toBe(0);
    expect(flow.recordEdgeTrip(2, 2)).toBe(0);
    expect(flow.recordEdgeTrip(Number.NaN, 2)).toBe(0);
    expect(flow.recordEdgeTrip(0, 1, 0)).toBe(0);
    expect(flow.recordEdgeTrip(0, 1, -3)).toBe(0);
    expect(flow.recordEdgeTrip(0, 1, Number.NaN)).toBe(0);
    expect(flow.recordEdgeTrip(0, 1, Infinity)).toBe(0);
    expect(flow.recordTrip(null as never)).toBe(0);
    expect(flow.snapshot()).toMatchObject({ edgeCount: 0, totalTrips: 0, edges: [] });

    // Fractional amounts floor; undefined defaults to one trip.
    expect(flow.recordEdgeTrip(0, 1, 2.9)).toBe(2);
    expect(flow.recordEdgeTrip(0, 1)).toBe(3);
    // Bad coordinate/direction metadata is ignored, not stored.
    expect(
      flow.recordTrip(
        {
          fromIndex: 4,
          toIndex: 5,
          from: { x: 0.5, y: 1 },
          to: { x: 2, y: 1 },
          direction: 'up' as never,
        },
        1,
      ),
    ).toBe(1);
    const edge = flow.getEdge(4, 5);
    expect(edge).toMatchObject({ from: null, to: { x: 2, y: 1 }, direction: null });
    expect(flow.getEdge(-1, 1)).toBeNull();
    expect(flow.getCount(1.2, 3)).toBe(0);
    expect(flow.getHint(-1, 1)).toBe('free');
  });
});
