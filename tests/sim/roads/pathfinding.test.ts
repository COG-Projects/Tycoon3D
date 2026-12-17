import { describe, expect, test } from 'bun:test';
import {
  buildRoadGraph,
  createRoadGraph,
  type RoadGraph,
} from '../../../src/sim/roads/graph';
import {
  PATHFIND_RULES,
  computePathCost,
  findRoadPath,
  isRoadEdgeUsable,
} from '../../../src/sim/roads/pathfinding';
import {
  findPath,
  findRoadPath as findRoadPathFromSim,
  type SimPathOptions,
} from '../../../src/sim/pathfinding';
import type { TileCoord } from '../../../src/sim/types';

function index(size: number, x: number, y: number): number {
  return y * size + x;
}

function makeGraph(
  size: number,
  heights: number[],
  roadTiles: Array<[number, number]>,
): RoadGraph {
  const roads = new Array<boolean>(size * size).fill(false);
  for (const [x, y] of roadTiles) roads[index(size, x, y)] = true;
  return createRoadGraph({ state: { mapSize: size, heights, roads }, graphVersion: 0 });
}

function coords(path: readonly TileCoord[]): string[] {
  return path.map((tile) => `${tile.x},${tile.y}`);
}

function flat(size: number, height = 1): number[] {
  return new Array<number>(size * size).fill(height);
}

function turnCount(directions: readonly string[]): number {
  let turns = 0;
  for (let i = 1; i < directions.length; i++) {
    if (directions[i] !== directions[i - 1]) turns += 1;
  }
  return turns;
}

describe('RD-002 ramps and grade-aware A*', () => {
  test('finds the shortest path on a flat road with zero slope and zero turn costs', () => {
    const size = 5;
    const heights = flat(size);
    const roads: Array<[number, number]> = [];
    for (let x = 0; x < size; x++) roads.push([x, 1]);
    const graph = makeGraph(size, heights, roads);

    const from = { x: 0, y: 1 };
    const to = { x: 4, y: 1 };
    const result = findRoadPath(graph, from, to);
    expect(result).not.toBeNull();
    expect(coords(result!.path)).toEqual(['0,1', '1,1', '2,1', '3,1', '4,1']);
    expect(result!.path).toHaveLength(5);
    expect(result!.edges).toHaveLength(4);
    expect(result!.edges.every((edge) => edge.direction === 'east')).toBe(true);
    expect(result!.directions).toEqual(['east', 'east', 'east', 'east']);
    expect(result!.cost).toBe(4);
    expect(result!.breakdown).toEqual({ step: 4, slope: 0, turn: 0, total: 4 });
    expect(result!.hillPower).toBe(Infinity);
    expect(result!.expanded).toBeGreaterThan(0);
    expect(computePathCost(graph, result!.path)).toEqual(result!.breakdown);

    // Reverse direction is symmetric on flat ground.
    const reverse = findRoadPath(graph, to, from);
    expect(reverse).not.toBeNull();
    expect(reverse!.directions).toEqual(['west', 'west', 'west', 'west']);
    expect(reverse!.cost).toBe(4);
    expect(reverse!.breakdown.turn).toBe(0);

    // Deterministic repeated runs.
    const again = findRoadPath(graph, from, to);
    expect(coords(again!.path)).toEqual(coords(result!.path));
    expect(again!.cost).toBe(result!.cost);

    // A single-tile path costs nothing.
    const stay = findRoadPath(graph, from, from);
    expect(stay).not.toBeNull();
    expect(coords(stay!.path)).toEqual(['0,1']);
    expect(stay!.cost).toBe(0);
    expect(stay!.breakdown).toEqual({ step: 0, slope: 0, turn: 0, total: 0 });
    expect(stay!.edges).toEqual([]);
    expect(stay!.directions).toEqual([]);
    expect(computePathCost(graph, [{ x: 0, y: 1 }])).toEqual({
      step: 0,
      slope: 0,
      turn: 0,
      total: 0,
    });
    expect(PATHFIND_RULES.turnCost).toBe(1);
    expect(PATHFIND_RULES.uTurnCost).toBe(2);
  });

  test('includes turn costs in path cost and prefers fewer turns', () => {
    const size = 4;
    const graph = makeGraph(size, flat(size), [
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [3, 1],
      [0, 2],
      [1, 2],
      [2, 2],
      [3, 2],
      [0, 3],
      [1, 3],
      [2, 3],
      [3, 3],
    ]);

    // Manhattan shortest path has 4 steps. Both shortest shapes have one turn: cost 4 + 1.
    const result = findRoadPath(graph, { x: 0, y: 0 }, { x: 3, y: 1 });
    expect(result).not.toBeNull();
    expect(result!.path).toHaveLength(5);
    expect(result!.directions).toHaveLength(4);
    expect(result!.breakdown.step).toBe(4);
    expect(result!.breakdown.slope).toBe(0);
    expect(result!.breakdown.turn).toBe(1);
    expect(result!.breakdown.total).toBe(5);
    expect(result!.cost).toBe(5);
    expect(turnCount(result!.directions)).toBe(1);

    // A zigzag path with the same 4 steps and 3 turns costs more: turn cost is real.
    const zigzag: TileCoord[] = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
    ];
    const zigzagCost = computePathCost(graph, zigzag);
    expect(zigzagCost).toEqual({ step: 4, slope: 0, turn: 2, total: 6 });
    expect(result!.cost).toBeLessThan(zigzagCost!.total);

    // Turn-cost overrides change the path cost; zero turn cost gives the bare step cost.
    expect(computePathCost(graph, zigzag, { turnCost: 0.5, uTurnCost: 3 })).toEqual({
      step: 4,
      slope: 0,
      turn: 1,
      total: 5,
    });
    const noTurns = findRoadPath(graph, { x: 0, y: 0 }, { x: 3, y: 1 }, { turnCost: 0 });
    expect(noTurns).not.toBeNull();
    expect(noTurns!.breakdown.turn).toBe(0);
    expect(noTurns!.cost).toBe(4);
    expect(turnCount(noTurns!.directions)).toBe(1);

    // Negative overrides clamp to zero; U-turns use the U-turn cost.
    expect(computePathCost(graph, zigzag, { turnCost: -5 }).turn).toBe(0);
    const uTurn: TileCoord[] = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 1 },
    ];
    expect(computePathCost(graph, uTurn)).toEqual({
      step: 3,
      slope: 0,
      turn: PATHFIND_RULES.uTurnCost + PATHFIND_RULES.turnCost,
      total: 3 + PATHFIND_RULES.uTurnCost + PATHFIND_RULES.turnCost,
    });
    expect(computePathCost(graph, uTurn, { uTurnCost: 5, turnCost: 0.25 })).toEqual({
      step: 3,
      slope: 0,
      turn: 5.25,
      total: 8.25,
    });
    expect(findRoadPath(graph, { x: 0, y: 0 }, { x: 3, y: 1 }, { turnCost: 5, uTurnCost: 9 })!.cost).toBe(9);
  });

  test('includes slope costs on ramps and finds paths across ramps', () => {
    const size = 4;
    const heights = flat(size);
    heights[index(size, 1, 1)] = 2;
    heights[index(size, 2, 1)] = 2;
    const graph = makeGraph(size, heights, [
      [0, 1],
      [1, 1],
      [2, 1],
    ]);
    const result = findRoadPath(graph, { x: 0, y: 1 }, { x: 2, y: 1 });
    expect(result).not.toBeNull();
    expect(coords(result!.path)).toEqual(['0,1', '1,1', '2,1']);
    expect(result!.directions).toEqual(['east', 'east']);
    // First edge is a grade 1 ramp: base 1 + slope 1 = 2. Second edge is flat: base 1.
    expect(result!.edges.map((edge) => edge.cost)).toEqual([2, 1]);
    expect(result!.edges[0]).toMatchObject({
      fromHeight: 1,
      toHeight: 2,
      heightDelta: 1,
      slope: 1,
      grade: 1,
      ok: true,
      cost: 2,
    });
    expect(result!.edges[1]).toMatchObject({
      fromHeight: 2,
      toHeight: 2,
      heightDelta: 0,
      slope: 0,
      grade: 0,
      ok: true,
      cost: 1,
    });
    expect(result!.breakdown).toEqual({ step: 2, slope: 1, turn: 0, total: 3 });
    expect(result!.cost).toBe(3);
    expect(computePathCost(graph, result!.path)).toEqual(result!.breakdown);

    // The same two flat edges cost 2, so the ramp adds exactly its slope cost.
    const flatGraph = makeGraph(
      size,
      flat(size),
      [
        [0, 1],
        [1, 1],
        [2, 1],
      ],
    );
    const flatResult = findRoadPath(flatGraph, { x: 0, y: 1 }, { x: 2, y: 1 });
    expect(flatResult!.cost).toBe(2);
    expect(flatResult!.breakdown).toEqual({ step: 2, slope: 0, turn: 0, total: 2 });
    expect(result!.cost - flatResult!.cost).toBe(1);

    // Downhill uses the same slope cost and is allowed.
    const downhill = findRoadPath(graph, { x: 2, y: 1 }, { x: 0, y: 1 });
    expect(downhill).not.toBeNull();
    expect(downhill!.cost).toBe(3);
    expect(downhill!.breakdown).toEqual({ step: 2, slope: 1, turn: 0, total: 3 });
    expect(downhill!.edges[1]).toMatchObject({ fromHeight: 2, toHeight: 1, heightDelta: -1 });
  });

  test('rejects edges above the vehicle hill power and routes around them when possible', () => {
    const size = 4;
    const heights = flat(size);
    // Direct route: S(0,1) h1 -> M(1,1) h3 (climb 2) -> G(2,1) h3 flat.
    // Detour: S(0,1) h1 -> (0,0) h1 -> (1,0) h2 -> (2,0) h3 -> G(2,1) h3.
    heights[index(size, 1, 1)] = 3;
    heights[index(size, 2, 1)] = 3;
    heights[index(size, 1, 0)] = 2;
    heights[index(size, 2, 0)] = 3;
    const roadTiles: Array<[number, number]> = [
      [0, 1],
      [1, 1],
      [2, 1],
      [0, 0],
      [1, 0],
      [2, 0],
    ];
    const graph = makeGraph(size, heights, roadTiles);
    const from = { x: 0, y: 1 };
    const to = { x: 2, y: 1 };
    const steep = graph.edgeBetween(index(size, 0, 1), index(size, 1, 1));
    expect(steep).not.toBeNull();
    expect(steep).toMatchObject({
      heightDelta: 2,
      slope: 2,
      grade: 2,
      ok: false,
      error: 'Grade too steep for a road.',
      cost: 3,
    });

    // Hill power 1 cannot climb the grade 2 cliff edge and takes the ramp detour.
    const hill1 = findRoadPath(graph, from, to, { hillPower: 1 });
    expect(hill1).not.toBeNull();
    expect(coords(hill1!.path)).toEqual(['0,1', '0,0', '1,0', '2,0', '2,1']);
    expect(hill1!.edges).toHaveLength(4);
    expect(hill1!.edges.every((edge) => edge.ok && edge.grade <= 1)).toBe(true);
    expect(hill1!.directions).toEqual(['north', 'east', 'east', 'south']);
    expect(hill1!.breakdown).toEqual({ step: 4, slope: 2, turn: 2, total: 8 });
    expect(hill1!.cost).toBe(8);
    expect(hill1!.hillPower).toBe(1);

    // Hill power 2 can climb the steep direct edge: 2 steps, slope 2, no turns, cost 4.
    const hill2 = findRoadPath(graph, from, to, { hillPower: 2 });
    expect(hill2).not.toBeNull();
    expect(coords(hill2!.path)).toEqual(['0,1', '1,1', '2,1']);
    expect(hill2!.edges[0].ok).toBe(false);
    expect(hill2!.edges[0].error).toBe('Grade too steep for a road.');
    expect(hill2!.directions).toEqual(['east', 'east']);
    expect(hill2!.breakdown).toEqual({ step: 2, slope: 2, turn: 0, total: 4 });
    expect(hill2!.cost).toBe(4);
    expect(hill2!.hillPower).toBe(2);

    // Hill power 0 cannot climb any uphill ramp; all routes to the higher goal fail.
    expect(findRoadPath(graph, from, to, { hillPower: 0 })).toBeNull();
    expect(findRoadPath(graph, from, to, { hillPower: -3 })).toBeNull();
    expect(findRoadPath(graph, from, to, { hillPower: 1 })!.cost).toBe(8);

    // Edge usability follows the same hill rules.
    expect(isRoadEdgeUsable(steep, 1)).toBe(false);
    expect(isRoadEdgeUsable(steep, 2)).toBe(true);
    expect(isRoadEdgeUsable(steep, 5)).toBe(true);
    expect(isRoadEdgeUsable(steep)).toBe(true);
    expect(isRoadEdgeUsable(steep, Number.NaN)).toBe(false);
    expect(isRoadEdgeUsable(null)).toBe(false);

    // Downhill steep edges ignore hill power (climb grade 0) but still pay slope cost.
    const downhill = graph.edgeBetween(index(size, 1, 1), index(size, 2, 1));
    expect(downhill).toMatchObject({ heightDelta: 0, ok: true });
    const steepDown = graph.edgeBetween(index(size, 1, 0), index(size, 0, 0));
    expect(steepDown).toMatchObject({ heightDelta: -1, grade: 1, ok: true });
    expect(isRoadEdgeUsable(steepDown, 0)).toBe(true);
    const steepCliffDown = makeGraph(
      size,
      [1, 1, 1, 1, 1, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      [
        [0, 1],
        [1, 1],
      ],
    ).edgeBetween(index(size, 1, 1), index(size, 0, 1));
    expect(steepCliffDown).toMatchObject({
      fromHeight: 3,
      toHeight: 1,
      heightDelta: -2,
      grade: 2,
      ok: false,
      error: 'Grade too steep for a road.',
    });
    expect(isRoadEdgeUsable(steepCliffDown, 1)).toBe(true);
    expect(isRoadEdgeUsable(steepCliffDown, 0)).toBe(true);

    // Small ramp edges obey hill power too.
    const rampGraph = makeGraph(
      size,
      [1, 1, 1, 1, 1, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      [
        [0, 1],
        [1, 1],
      ],
    );
    const ramp = rampGraph.edgeBetween(index(size, 0, 1), index(size, 1, 1));
    expect(ramp).toMatchObject({ grade: 1, ok: true, cost: 2 });
    expect(isRoadEdgeUsable(ramp, 0)).toBe(false);
    expect(isRoadEdgeUsable(ramp, 1)).toBe(true);
    expect(findRoadPath(rampGraph, { x: 0, y: 1 }, { x: 1, y: 1 }, { hillPower: 0 })).toBeNull();
    expect(findRoadPath(rampGraph, { x: 0, y: 1 }, { x: 1, y: 1 }, { hillPower: 1 })!.cost).toBe(2);

    // Water edges are rejected even with unlimited hill power.
    const waterHeights = flat(size);
    waterHeights[index(size, 1, 0)] = 0;
    const waterGraph = makeGraph(size, waterHeights, [
      [0, 0],
      [1, 0],
    ]);
    const waterEdge = waterGraph.edgeBetween(index(size, 0, 0), index(size, 1, 0));
    expect(waterEdge).toMatchObject({
      ok: false,
      error: 'Cannot build a road on water.',
      fromHeight: 1,
      toHeight: 0,
    });
    expect(isRoadEdgeUsable(waterEdge, 5)).toBe(false);
    expect(isRoadEdgeUsable(waterEdge)).toBe(false);
    expect(findRoadPath(waterGraph, { x: 0, y: 0 }, { x: 1, y: 0 }, { hillPower: 99 })).toBeNull();
    expect(computePathCost(waterGraph, [{ x: 0, y: 0 }, { x: 1, y: 0 }])).toBeNull();
  });

  test('returns null for disconnected roads, missing tiles, bad coordinates and blocked paths', () => {
    const size = 5;
    const heights = flat(size);
    const roadTiles: Array<[number, number]> = [];
    for (let x = 0; x < size; x++) roadTiles.push([x, 0]);
    for (const x of [0, 1, 3, 4]) roadTiles.push([x, 1]);
    roadTiles.push([3, 3]);
    const roads = new Array<boolean>(size * size).fill(false);
    for (const [x, y] of roadTiles) roads[index(size, x, y)] = true;
    const host = { state: { mapSize: size, heights, roads }, graphVersion: 0 };
    const graph = createRoadGraph(host);

    // The row-1 gap at (2,1) forces a detour over row 0: 6 steps and 2 turns -> cost 8.
    const detour = findRoadPath(graph, { x: 0, y: 1 }, { x: 4, y: 1 });
    expect(detour).not.toBeNull();
    expect(detour!.path).toHaveLength(7);
    expect(detour!.path.some((tile) => tile.x === 2 && tile.y === 1)).toBe(false);
    expect(coords(detour!.path)).toEqual([
      '0,1',
      '0,0',
      '1,0',
      '2,0',
      '3,0',
      '4,0',
      '4,1',
    ]);
    expect(detour!.directions).toEqual(['north', 'east', 'east', 'east', 'east', 'south']);
    expect(detour!.breakdown).toEqual({ step: 6, slope: 0, turn: 2, total: 8 });
    expect(detour!.cost).toBe(8);
    for (let i = 1; i < detour!.path.length; i++) {
      const a = detour!.path[i - 1];
      const b = detour!.path[i];
      expect(Math.abs(a.x - b.x) + Math.abs(a.y - b.y)).toBe(1);
    }

    // Separate road component and missing endpoints return null.
    expect(findRoadPath(graph, { x: 0, y: 1 }, { x: 3, y: 3 })).toBeNull();
    expect(findRoadPath(graph, { x: 3, y: 3 }, { x: 4, y: 1 })).toBeNull();
    expect(findRoadPath(graph, { x: 2, y: 1 }, { x: 4, y: 1 })).toBeNull();
    expect(findRoadPath(graph, { x: 0, y: 1 }, { x: 2, y: 1 })).toBeNull();
    expect(findRoadPath(graph, { x: 0, y: 1 }, { x: 2, y: 2 })).toBeNull();
    expect(findRoadPath(graph, { x: 0, y: 1 }, { x: 4, y: 4 })).toBeNull();
    expect(findRoadPath(graph, { x: -1, y: 0 }, { x: 1, y: 0 })).toBeNull();
    expect(findRoadPath(graph, { x: 0, y: 0 }, { x: 5, y: 0 })).toBeNull();
    expect(findRoadPath(graph, { x: 0.5, y: 0 }, { x: 1, y: 0 })).toBeNull();
    expect(findRoadPath(graph, { x: 2, y: 1 }, { x: 2, y: 1 })).toBeNull();
    expect(findRoadPath(graph, null as never, { x: 1, y: 0 })).toBeNull();
    expect(findRoadPath(graph, null as never, null as never)).toBeNull();

    // Removing a key road breaks the only detour; the graph update invalidates the path.
    roads[index(size, 2, 0)] = false;
    expect(graph.update()).toBe(true);
    expect(findRoadPath(graph, { x: 0, y: 1 }, { x: 4, y: 1 })).toBeNull();
    expect(computePathCost(graph, detour!.path)).toBeNull();

    // No-path with a hill limit on a cliff.
    const cliffSize = 4;
    const cliffHeights = flat(cliffSize);
    cliffHeights[index(cliffSize, 1, 1)] = 3;
    const cliff = makeGraph(cliffSize, cliffHeights, [
      [0, 1],
      [1, 1],
      [2, 1],
    ]);
    const cliffHeights2 = flat(cliffSize);
    cliffHeights2[index(cliffSize, 1, 1)] = 3;
    const noPathGraph = makeGraph(cliffSize, cliffHeights2, [
      [0, 1],
      [1, 1],
      [2, 1],
    ]);
    expect(findRoadPath(cliff, { x: 0, y: 1 }, { x: 2, y: 1 }, { hillPower: 1 })).toBeNull();
    expect(findRoadPath(noPathGraph, { x: 0, y: 1 }, { x: 2, y: 1 }, { hillPower: 2 })).not.toBeNull();
  });

  test('computePathCost validates explicit paths and uses the same rules as A*', () => {
    const size = 4;
    const heights = flat(size);
    heights[index(size, 1, 1)] = 2;
    heights[index(size, 2, 1)] = 2;
    const graph = makeGraph(size, heights, [
      [0, 1],
      [1, 1],
      [2, 1],
    ]);
    const validPath: TileCoord[] = [
      { x: 0, y: 1 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
    ];
    const cost = computePathCost(graph, validPath);
    expect(cost).toEqual({ step: 2, slope: 1, turn: 0, total: 3 });
    expect(computePathCost(graph, validPath, { hillPower: 0 })).toBeNull();
    expect(computePathCost(graph, validPath, { hillPower: 1 })).toEqual(cost);

    // Invalid paths: empty, off-road, non-neighbor, missing edge, bad coordinates.
    expect(computePathCost(graph, [])).toBeNull();
    expect(computePathCost(graph, [{ x: 3, y: 3 }])).toBeNull();
    expect(computePathCost(graph, [{ x: 0, y: 0 }])).toBeNull();
    expect(computePathCost(graph, [{ x: 0, y: 1 }, { x: 2, y: 1 }])).toBeNull();
    expect(computePathCost(graph, [{ x: 0, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 1 }])).toBeNull();
    expect(computePathCost(graph, [{ x: 0, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 0 }])).toBeNull();
    expect(computePathCost(graph, [{ x: 0.5, y: 1 }])).toBeNull();
    expect(computePathCost(graph, [{ x: 0, y: 1 }, { x: 2, y: 1 }], { hillPower: 2 })).toBeNull();

    // Pure build data has no query methods; buildRoadGraph + graph reads agree.
    const roads = new Array<boolean>(size * size).fill(false);
    roads[index(size, 0, 1)] = true;
    roads[index(size, 1, 1)] = true;
    roads[index(size, 2, 1)] = true;
    expect(buildRoadGraph({ mapSize: size, heights, roads }).edges).toHaveLength(4);
    expect(computePathCost(graph, validPath)!.total).toBe(
      findRoadPath(graph, { x: 0, y: 1 }, { x: 2, y: 1 })!.cost,
    );
  });

  test('legacy findPath keeps BFS without heights and uses grade-aware A* with heights', () => {
    const size = 4;
    const heights = flat(size);
    heights[index(size, 1, 1)] = 3;
    heights[index(size, 2, 1)] = 3;
    heights[index(size, 1, 0)] = 2;
    heights[index(size, 2, 0)] = 3;
    const roadTiles: Array<[number, number]> = [
      [0, 1],
      [1, 1],
      [2, 1],
      [0, 0],
      [1, 0],
      [2, 0],
    ];
    const roads = new Array<boolean>(size * size).fill(false);
    for (const [x, y] of roadTiles) roads[index(size, x, y)] = true;
    const graph = makeGraph(size, heights, roadTiles);

    // Legacy call ignores heights because none are given: it takes the 2-step steep route.
    const legacy = findPath(roads, size, { x: 0, y: 1 }, { x: 2, y: 1 });
    expect(coords(legacy!)).toEqual(['0,1', '1,1', '2,1']);

    // With heights and hill power, findPath routes like grade-aware A*.
    const options: SimPathOptions = { heights, hillPower: 1 };
    const hill1 = findPath(roads, size, { x: 0, y: 1 }, { x: 2, y: 1 }, options);
    expect(coords(hill1!)).toEqual(['0,1', '0,0', '1,0', '2,0', '2,1']);
    expect(coords(hill1!)).toEqual(
      coords(findRoadPath(graph, { x: 0, y: 1 }, { x: 2, y: 1 }, options)!.path),
    );
    const hill2 = findPath(roads, size, { x: 0, y: 1 }, { x: 2, y: 1 }, {
      heights,
      hillPower: 2,
    });
    expect(coords(hill2!)).toEqual(['0,1', '1,1', '2,1']);
    expect(findPath(roads, size, { x: 0, y: 1 }, { x: 2, y: 1 }, {
      heights,
      hillPower: 0,
    })).toBeNull();

    // Legacy pathfinding still handles gaps as before.
    const gapRoads = new Array<boolean>(size * size).fill(false);
    gapRoads[index(size, 0, 0)] = true;
    gapRoads[index(size, 1, 0)] = true;
    gapRoads[index(size, 2, 0)] = true;
    expect(coords(findPath(gapRoads, size, { x: 0, y: 0 }, { x: 2, y: 0 })!)).toEqual([
      '0,0',
      '1,0',
      '2,0',
    ]);
    expect(findPath(gapRoads, size, { x: 0, y: 0 }, { x: 3, y: 0 })).toBeNull();

    // Bad heights/size data returns null instead of throwing.
    expect(findPath(roads, size, { x: 0, y: 1 }, { x: 2, y: 1 }, {
      heights: heights.slice(1),
      hillPower: 1,
    })).toBeNull();
    expect(findPath(roads, size, { x: 0, y: 1 }, { x: 2, y: 1 }, {
      heights,
      hillPower: 1,
    })).not.toBeNull();
    expect(findPath(roads, size, { x: 0, y: 1 }, { x: 2, y: 1 }, {
      heights,
      hillPower: 1,
      turnCost: 0,
    })).not.toBeNull();
    expect(findRoadPathFromSim).toBe(findRoadPath);
  });
});
