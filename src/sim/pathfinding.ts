import type { TileCoord } from './types';
import { createRoadGraph } from './roads/graph';
import {
  findRoadPath,
  type PathCostBreakdown,
  type RoadPath,
  type RoadPathOptions,
} from './roads/pathfinding';

export { PATHFIND_RULES, computePathCost, isRoadEdgeUsable } from './roads/pathfinding';
export { findRoadPath };
export type { PathCostBreakdown, RoadPath, RoadPathOptions };

const NEIGHBORS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

export interface SimPathOptions extends RoadPathOptions {
  // When heights are given, route finding uses the grade-aware A* over the road graph.
  // Without heights, findPath keeps the original flat-road BFS behavior.
  heights?: readonly number[];
}

// Shortest path over road tiles. Roads connect up, down, left and right.
// The base call (no options.heights) keeps the original flat-road BFS used by legacy
// callers. Passing heights switches to grade-aware A* on the RD-001 road graph.
export function findPath(
  roads: boolean[],
  size: number,
  from: TileCoord,
  to: TileCoord,
  options?: SimPathOptions,
): TileCoord[] | null {
  if (options?.heights) {
    if (!Number.isInteger(size) || size < 1) return null;
    if (!roads || roads.length !== size * size) return null;
    if (options.heights.length !== size * size) return null;
    const host = {
      state: { mapSize: size, heights: options.heights, roads },
      graphVersion: 0,
    };
    const graph = createRoadGraph(host);
    return findRoadPath(graph, from, to, options)?.path ?? null;
  }

  if (from.x === to.x && from.y === to.y) return [{ x: from.x, y: from.y }];
  const start = from.y * size + from.x;
  const goal = to.y * size + to.x;
  if (!roads[start] || !roads[goal]) return null;

  const prev = new Int32Array(size * size).fill(-1);
  prev[start] = start;
  const queue = new Int32Array(size * size);
  let head = 0;
  let tail = 0;
  queue[tail++] = start;

  while (head < tail) {
    const cur = queue[head++];
    if (cur === goal) break;
    const cx = cur % size;
    const cy = (cur / size) | 0;
    for (const [dx, dy] of NEIGHBORS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const ni = ny * size + nx;
      if (!roads[ni] || prev[ni] !== -1) continue;
      prev[ni] = cur;
      queue[tail++] = ni;
    }
  }

  if (prev[goal] === -1) return null;
  const path: TileCoord[] = [];
  let cur = goal;
  while (cur !== start) {
    path.push({ x: cur % size, y: (cur / size) | 0 });
    cur = prev[cur];
  }
  path.push({ x: from.x, y: from.y });
  path.reverse();
  return path;
}
