import { describe, expect, test } from 'bun:test';
import {
  ROAD_GRAPH_RULES as GRAPH_RULES,
  ROAD_SURFACES,
  buildRoadGraph,
  createRoadGraph,
  type RoadGraphHost,
  type RoadGraphSource,
  type RoadSurface,
} from '../../../src/sim/roads/graph';
import { Simulation } from '../../../src/sim/simulation';
import { SLOPE_RULES } from '../../../src/sim/world/slopes';

function index(size: number, x: number, y: number): number {
  return y * size + x;
}

function makeSource(
  size: number,
  options: { heights?: number[]; roads?: Array<[number, number]> } = {},
): RoadGraphSource & { heights: number[]; roads: boolean[] } {
  const heights = options.heights ?? new Array<number>(size * size).fill(1);
  const roads = new Array<boolean>(size * size).fill(false);
  for (const [x, y] of options.roads ?? []) roads[index(size, x, y)] = true;
  return { mapSize: size, heights, roads };
}

function makeHost(source: RoadGraphSource, graphVersion = 0): RoadGraphHost {
  return { state: source, graphVersion };
}

describe('RD-001 grade-aware road graph', () => {
  test('flat road tiles connect with edges that store height, slope, surface and direction', () => {
    const size = 4;
    const source = makeSource(size, {
      heights: new Array<number>(size * size).fill(2),
      roads: [
        [1, 1],
        [2, 1],
        [1, 2],
      ],
    });
    const data = buildRoadGraph(source);

    expect(data.mapSize).toBe(size);
    expect(data.tiles).toHaveLength(3);
    expect(data.tiles.map((tile) => `${tile.x},${tile.y}`)).toEqual(['1,1', '2,1', '1,2']);
    expect(data.tiles[0]).toEqual({
      index: index(size, 1, 1),
      x: 1,
      y: 1,
      height: 2,
      slope: 0,
      grade: 0,
      surface: 'dirt',
    });
    expect(Object.isFrozen(data.tiles)).toBe(true);
    expect(Object.isFrozen(data.tiles[0])).toBe(true);
    expect(Object.isFrozen(data.edges)).toBe(true);

    // Two adjacent road pairs, both directions each: 4 directed edges.
    expect(data.edges).toHaveLength(4);
    const start = index(size, 1, 1);
    const eastTile = index(size, 2, 1);
    const east = data.edges.find(
      (edge) => edge.fromIndex === start && edge.toIndex === eastTile,
    );
    expect(east).toBeDefined();
    expect(east).toMatchObject({
      fromIndex: start,
      toIndex: eastTile,
      direction: 'east',
      from: { x: 1, y: 1 },
      to: { x: 2, y: 1 },
      fromHeight: 2,
      toHeight: 2,
      heightDelta: 0,
      slope: 0,
      grade: 0,
      limit: SLOPE_RULES.maxRoadGrade,
      surface: 'dirt',
      cost: GRAPH_RULES.baseEdgeCost,
      ok: true,
    });
    expect(east?.error).toBeUndefined();
    expect(Object.isFrozen(east)).toBe(true);

    const west = data.edges.find(
      (edge) => edge.fromIndex === eastTile && edge.toIndex === start,
    );
    expect(west).toMatchObject({ direction: 'west', heightDelta: 0, slope: 0, grade: 0 });
    const southTile = index(size, 1, 2);
    const south = data.edges.find(
      (edge) => edge.fromIndex === start && edge.toIndex === southTile,
    );
    expect(south).toMatchObject({ direction: 'south', heightDelta: 0, ok: true });
    const north = data.edges.find(
      (edge) => edge.fromIndex === southTile && edge.toIndex === start,
    );
    expect(north).toMatchObject({ direction: 'north', heightDelta: 0, ok: true });

    const host = makeHost(source);
    const graph = createRoadGraph(host);
    expect(graph.mapSize).toBe(size);
    expect(graph.tiles).toHaveLength(3);
    expect(graph.hasRoad(1, 1)).toBe(true);
    expect(graph.hasRoad(0, 0)).toBe(false);
    expect(graph.tileAt(2, 1)?.index).toBe(eastTile);
    expect(graph.tileAt(-1, 0)).toBeNull();
    expect(graph.tileAt(0, size)).toBeNull();
    expect(graph.edgesFrom(start).map((edge) => edge.direction)).toEqual(['east', 'south']);
    expect(graph.edgesFrom(start).map((edge) => edge.toIndex)).toEqual([eastTile, southTile]);
    expect(graph.neighbors(start)).toEqual([eastTile, southTile]);
    expect(graph.neighbors(southTile)).toEqual([start]);
    expect(graph.edgesFrom(index(size, 3, 3))).toEqual([]);
    expect(graph.edgeBetween(start, eastTile)?.direction).toBe('east');
    expect(graph.edgeBetween(start, index(size, 3, 3))).toBeNull();
    expect(graph.componentAt(1, 1)).toBeGreaterThan(0);
    expect(graph.componentAt(2, 1)).toBe(graph.componentAt(1, 1));
    expect(graph.componentAt(1, 2)).toBe(graph.componentAt(1, 1));
    expect(graph.componentAt(0, 0)).toBe(0);
    expect(graph.componentAt(-1, 0)).toBe(0);

    // Custom tile surfaces reach tiles and outgoing edges; the reverse edge takes its own tile.
    const surfaced = buildRoadGraph(source, {
      surface: (tileIndex) => (tileIndex === eastTile ? 'highway' : 'paved'),
    });
    expect(surfaced.tiles.map((tile) => tile.surface)).toEqual(['paved', 'highway', 'paved']);
    const surfacedEast = surfaced.edges.find(
      (edge) => edge.fromIndex === start && edge.toIndex === eastTile,
    );
    expect(surfacedEast?.surface).toBe('paved');
    const surfacedWest = surfaced.edges.find(
      (edge) => edge.fromIndex === eastTile && edge.toIndex === start,
    );
    expect(surfacedWest?.surface).toBe('highway');
    expect(ROAD_SURFACES).toEqual(['dirt', 'paved', 'highway']);
    expect(buildRoadGraph(source, { surface: 'paved' }).tiles.every((t) => t.surface === 'paved')).toBe(true);
    expect(() => buildRoadGraph(source, { surface: 'asphalt' as RoadSurface })).toThrow(
      'Unknown road surface',
    );
    expect(() =>
      buildRoadGraph(source, { surface: () => 'mud' as RoadSurface }),
    ).toThrow('Unknown road surface');
  });

  test('ramp edges store height delta, slope and grade; too-steep edges are blocked', () => {
    const size = 4;
    const heights = new Array<number>(size * size).fill(1);
    heights[index(size, 1, 1)] = 2;
    const rampSource = makeSource(size, {
      heights,
      roads: [
        [0, 1],
        [1, 1],
        [2, 1],
      ],
    });
    const ramp = buildRoadGraph(rampSource);
    expect(ramp.tiles).toHaveLength(3);
    expect(ramp.edges).toHaveLength(4);
    const rampTile = ramp.tiles.find((tile) => tile.index === index(size, 1, 1));
    expect(rampTile).toMatchObject({ height: 2, slope: 1, grade: 1 });

    const up = ramp.edges.find(
      (edge) =>
        edge.fromIndex === index(size, 0, 1) && edge.toIndex === index(size, 1, 1),
    );
    expect(up).toMatchObject({
      direction: 'east',
      fromHeight: 1,
      toHeight: 2,
      heightDelta: 1,
      slope: 1,
      grade: 1,
      limit: SLOPE_RULES.maxRoadGrade,
      ok: true,
      cost: GRAPH_RULES.baseEdgeCost + GRAPH_RULES.slopeCostPerGrade,
    });
    const down = ramp.edges.find(
      (edge) =>
        edge.fromIndex === index(size, 1, 1) && edge.toIndex === index(size, 0, 1),
    );
    expect(down).toMatchObject({
      direction: 'west',
      fromHeight: 2,
      toHeight: 1,
      heightDelta: -1,
      slope: 1,
      grade: 1,
      ok: true,
      cost: GRAPH_RULES.baseEdgeCost + GRAPH_RULES.slopeCostPerGrade,
    });
    const downEast = ramp.edges.find(
      (edge) =>
        edge.fromIndex === index(size, 1, 1) && edge.toIndex === index(size, 2, 1),
    );
    expect(downEast).toMatchObject({ heightDelta: -1, slope: 1, grade: 1, ok: true });

    const rampGraph = createRoadGraph(makeHost(rampSource));
    expect(rampGraph.edgesFrom(index(size, 0, 1))).toHaveLength(1);
    expect(rampGraph.neighbors(index(size, 0, 1))).toEqual([index(size, 1, 1)]);
    expect(rampGraph.componentAt(0, 1)).toBe(rampGraph.componentAt(2, 1));

    // A two-step cliff edge on road tiles stays in the data with ok=false.
    const steepHeights = new Array<number>(size * size).fill(1);
    steepHeights[index(size, 1, 1)] = 4;
    const steepSource = makeSource(size, {
      heights: steepHeights,
      roads: [
        [0, 1],
        [1, 1],
      ],
    });
    const steep = buildRoadGraph(steepSource);
    expect(steep.tiles).toHaveLength(2);
    expect(steep.edges).toHaveLength(2);
    for (const edge of steep.edges) {
      expect(edge.ok).toBe(false);
      expect(edge.error).toBe('Grade too steep for a road.');
      expect(edge.grade).toBeGreaterThan(SLOPE_RULES.maxRoadGrade);
    }
    const steepGraph = createRoadGraph(makeHost(steepSource));
    const steepIndex = index(size, 0, 1);
    expect(steepGraph.edgesFrom(steepIndex)).toEqual([]);
    expect(steepGraph.neighbors(steepIndex)).toEqual([]);
    const blocked = steepGraph.edgesFrom(steepIndex, { includeBlocked: true });
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toMatchObject({ ok: false, grade: 3, slope: 3 });
    expect(steepGraph.neighbors(steepIndex, { includeBlocked: true })).toEqual([
      index(size, 1, 1),
    ]);
    expect(steepGraph.edgeBetween(steepIndex, index(size, 1, 1))?.ok).toBe(false);
    expect(steepGraph.componentAt(0, 1)).toBeGreaterThan(0);
    expect(steepGraph.componentAt(1, 1)).toBeGreaterThan(0);
    expect(steepGraph.componentAt(0, 1)).not.toBe(steepGraph.componentAt(1, 1));
  });

  test('disconnected road tiles have no edges and separate components', () => {
    const size = 5;
    const source = makeSource(size, {
      roads: [
        [0, 0],
        [1, 0],
        [2, 0],
        [4, 4],
      ],
    });
    // Remove the middle tile of the row so (0,0) and (2,0) are separated by a gap.
    source.roads[index(size, 1, 0)] = false;
    const graph = createRoadGraph(makeHost(source));
    expect(graph.tiles).toHaveLength(3);
    expect(graph.edges).toHaveLength(0);
    for (const tile of graph.tiles) {
      expect(graph.edgesFrom(tile.index)).toEqual([]);
      expect(graph.neighbors(tile.index)).toEqual([]);
    }
    const a = graph.tileAt(0, 0);
    const b = graph.tileAt(2, 0);
    const far = graph.tileAt(4, 4);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(far).not.toBeNull();
    expect(graph.edgeBetween(a!.index, b!.index)).toBeNull();
    expect(graph.edgeBetween(a!.index, far!.index)).toBeNull();
    expect(graph.componentAt(0, 0)).toBeGreaterThan(0);
    expect(graph.componentAt(2, 0)).toBeGreaterThan(0);
    expect(graph.componentAt(4, 4)).toBeGreaterThan(0);
    expect(graph.componentAt(0, 0)).not.toBe(graph.componentAt(2, 0));
    expect(graph.componentAt(2, 0)).not.toBe(graph.componentAt(4, 4));
    expect(graph.componentAt(1, 0)).toBe(0);

    const data = buildRoadGraph(source);
    expect(data.tiles).toHaveLength(3);
    expect(data.edges).toEqual([]);
  });

  test('graph updates bump host.graphVersion only when the graph changes', () => {
    const size = 6;
    const source = makeSource(size);
    const host = makeHost(source, 3);
    const graph = createRoadGraph(host);

    expect(graph.graphVersion).toBe(3);
    expect(host.graphVersion).toBe(3);
    expect(graph.tiles).toHaveLength(0);
    expect(graph.edges).toHaveLength(0);
    expect(graph.update()).toBe(false);
    expect(host.graphVersion).toBe(3);

    const first = index(size, 1, 1);
    const second = index(size, 2, 1);
    source.roads[first] = true;
    expect(graph.update()).toBe(true);
    expect(host.graphVersion).toBe(4);
    expect(graph.graphVersion).toBe(4);
    expect(graph.tiles).toHaveLength(1);
    expect(graph.edgesFrom(first)).toEqual([]);

    source.roads[second] = true;
    expect(graph.update()).toBe(true);
    expect(host.graphVersion).toBe(5);
    expect(graph.graphVersion).toBe(5);
    expect(graph.edgesFrom(first)).toHaveLength(1);
    expect(graph.edgesFrom(first)[0]).toMatchObject({
      toIndex: second,
      direction: 'east',
      heightDelta: 0,
      ok: true,
    });
    expect(graph.componentAt(1, 1)).toBe(graph.componentAt(2, 1));
    expect(graph.update()).toBe(false);
    expect(host.graphVersion).toBe(5);

    // A terrain change under an existing road edge changes the edge grade and bumps version.
    source.heights[second] = 2;
    expect(graph.update()).toBe(true);
    expect(host.graphVersion).toBe(6);
    expect(graph.edgesFrom(first)[0]).toMatchObject({
      fromHeight: 1,
      toHeight: 2,
      heightDelta: 1,
      slope: 1,
      grade: 1,
      cost: GRAPH_RULES.baseEdgeCost + GRAPH_RULES.slopeCostPerGrade,
    });
    expect(graph.tileAt(2, 1)?.slope).toBe(1);

    // Removing a road removes its edges and bumps version again.
    source.roads[second] = false;
    expect(graph.update()).toBe(true);
    expect(host.graphVersion).toBe(7);
    expect(graph.tiles).toHaveLength(1);
    expect(graph.edges).toHaveLength(0);
    expect(graph.edgesFrom(first)).toEqual([]);

    // An external graphVersion bump is reflected without a second bump.
    host.graphVersion = 10;
    expect(graph.update()).toBe(false);
    expect(host.graphVersion).toBe(10);
    expect(graph.graphVersion).toBe(10);
  });

  test('supports 128 and 256 maps and integrates with the live Simulation graphVersion', () => {
    // 128 x 128 flat map with a 10-tile horizontal road.
    const size128 = 128;
    const heights128 = new Array<number>(size128 * size128).fill(1);
    const roads128: Array<[number, number]> = [];
    for (let x = 10; x < 20; x++) roads128.push([x, 10]);
    const source128 = makeSource(size128, { heights: heights128, roads: roads128 });
    const graph128 = createRoadGraph(makeHost(source128));
    expect(graph128.mapSize).toBe(size128);
    expect(graph128.tiles).toHaveLength(10);
    expect(graph128.edges).toHaveLength(18);
    expect(graph128.tileAt(19, 10)?.index).toBe(index(size128, 19, 10));
    expect(graph128.tileAt(19, 10)?.index).toBe(10 * 128 + 19);
    expect(graph128.edgesFrom(index(size128, 10, 10)).map((edge) => edge.direction)).toEqual([
      'east',
    ]);
    expect(graph128.edgesFrom(index(size128, 19, 10)).map((edge) => edge.direction)).toEqual([
      'west',
    ]);
    expect(graph128.componentAt(10, 10)).toBe(graph128.componentAt(19, 10));
    expect(graph128.componentAt(25, 10)).toBe(0);

    // 256 x 256 flat map with an L-shaped road: 7 tiles, 6 pairs, 12 directed edges.
    const size256 = 256;
    const heights256 = new Array<number>(size256 * size256).fill(1);
    const roads256: Array<[number, number]> = [];
    for (let x = 250; x <= 254; x++) roads256.push([x, 250]);
    roads256.push([250, 251], [250, 252]);
    const fixed256 = makeSource(size256, {
      heights: heights256,
      roads: roads256,
    });
    const data256 = buildRoadGraph(fixed256);
    expect(data256.mapSize).toBe(size256);
    expect(data256.tiles).toHaveLength(7);
    expect(data256.edges).toHaveLength(12);
    const cornerIndex = 250 * 256 + 250;
    expect(data256.tiles.find((tile) => tile.index === cornerIndex)?.x).toBe(250);
    const graph256 = createRoadGraph(makeHost(fixed256));
    expect(graph256.mapSize).toBe(size256);
    expect(graph256.edgesFrom(cornerIndex).map((edge) => edge.direction)).toEqual([
      'east',
      'south',
    ]);
    expect(graph256.tileAt(254, 250)?.index).toBe(250 * 256 + 254);
    expect(graph256.tileAt(250, 252)?.index).toBe(252 * 256 + 250);
    expect(graph256.componentAt(254, 250)).toBe(graph256.componentAt(250, 252));

    // Live Simulation: the graph follows buildRoad and removeRoad and bumps sim.graphVersion.
    const sim = Simulation.newGame(1);
    const live = createRoadGraph(sim);
    expect(live.mapSize).toBe(sim.size);
    expect(live.graphVersion).toBe(sim.graphVersion);
    let first: { x: number; y: number } | null = null;
    let second: { x: number; y: number } | null = null;
    for (let y = 0; y < sim.size && !second; y++) {
      for (let x = 0; x + 1 < sim.size; x++) {
        if (sim.checkRoad(x, y).ok && sim.checkRoad(x + 1, y).ok) {
          first = { x, y };
          second = { x: x + 1, y };
          break;
        }
      }
    }
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    if (!first || !second) return;
    expect(sim.buildRoad(first.x, first.y).ok).toBe(true);
    expect(sim.buildRoad(second.x, second.y).ok).toBe(true);
    const afterBuildVersion = sim.graphVersion;
    expect(live.update()).toBe(true);
    expect(sim.graphVersion).toBeGreaterThan(afterBuildVersion);
    expect(live.graphVersion).toBe(sim.graphVersion);
    expect(live.tiles).toHaveLength(2);
    expect(live.edges).toHaveLength(2);
    const firstIndex = sim.index(first.x, first.y);
    const secondIndex = sim.index(second.x, second.y);
    expect(live.edgesFrom(firstIndex)).toHaveLength(1);
    expect(live.edgesFrom(firstIndex)[0].toIndex).toBe(secondIndex);
    expect(live.componentAt(first.x, first.y)).toBe(live.componentAt(second.x, second.y));
    expect(live.update()).toBe(false);
    expect(sim.graphVersion).toBe(afterBuildVersion + 1);

    expect(sim.removeRoad(second.x, second.y).ok).toBe(true);
    const afterRemoveVersion = sim.graphVersion;
    expect(live.update()).toBe(true);
    expect(sim.graphVersion).toBeGreaterThan(afterRemoveVersion);
    expect(live.graphVersion).toBe(sim.graphVersion);
    expect(live.tiles).toHaveLength(1);
    expect(live.edges).toHaveLength(0);
    expect(live.edgesFrom(firstIndex)).toEqual([]);
  });

  test('graph data is plain JSON and invalid sources or surfaces are rejected', () => {
    const size = 4;
    const source = makeSource(size, {
      roads: [
        [0, 0],
        [1, 0],
      ],
    });
    const data = buildRoadGraph(source);
    const graph = createRoadGraph(makeHost(source));
    expect(JSON.parse(JSON.stringify(graph.tiles))).toEqual(data.tiles);
    expect(JSON.parse(JSON.stringify(graph.edges))).toEqual(data.edges);
    expect(JSON.parse(JSON.stringify(data.edges))[0]).toMatchObject({
      direction: 'east',
      surface: 'dirt',
      ok: true,
    });

    expect(() => buildRoadGraph({ mapSize: 0, heights: [], roads: [] })).toThrow('Map size');
    expect(() => buildRoadGraph({ mapSize: 2, heights: [1, 1, 1], roads: [false, false, false, false] })).toThrow(
      'mapSize * mapSize',
    );
    expect(() => buildRoadGraph({ mapSize: 2, heights: [1, 1, 1, 1], roads: [false, false] })).toThrow(
      'mapSize * mapSize',
    );
    expect(() =>
      buildRoadGraph({ mapSize: 2, heights: [1, Number.NaN, 1, 1], roads: [false, false, false, false] }),
    ).toThrow('finite');
    expect(() =>
      buildRoadGraph({ mapSize: 2, heights: [1, 1, 1, 1], roads: [false, false, false, false] }, {
        surface: 'gravel' as RoadSurface,
      }),
    ).toThrow('Unknown road surface');
    expect(() => createRoadGraph(null as never)).toThrow('host');
    expect(() => createRoadGraph({ state: source, graphVersion: Number.NaN })).toThrow(
      'Graph version',
    );
    expect(GRAPH_RULES.baseEdgeCost).toBe(1);
    expect(GRAPH_RULES.slopeCostPerGrade).toBeGreaterThanOrEqual(0);
  });
});
