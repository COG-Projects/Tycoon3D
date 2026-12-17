import type { TileCoord } from '../types';
import { getClimbGrade } from '../fleet/stats';
import { SLOPE_RULES } from '../world/slopes';
import {
  ROAD_GRAPH_RULES,
  type RoadDirection,
  type RoadEdge,
  type RoadGraph,
} from './graph';

// Grade-aware A* over the RD-001 road graph.
//
// The search state is (tile, incoming direction) so turn costs are charged when the
// direction of travel changes. Every edge carries its height delta, slope grade and base
// cost from the road graph; the edge cost already includes the slope cost per grade.
// Uphill edges above the vehicle hill power are rejected, as are water edges. Steep graph
// edges marked ok=false for the generic road build limit stay usable only when the
// vehicle's hill power can climb them (the uphill climb grade is within hillPower).
// Downhill grades do not need hill power; they still pay the edge slope cost.

export const PATHFIND_RULES = Object.freeze({
  // Extra cost for a 90 degree turn at a tile.
  turnCost: 1,
  // Extra cost for a 180 degree turn / U-turn.
  uTurnCost: 2,
});

export interface RoadPathOptions {
  // Vehicle hill rating (hill power). Uphill edges with climb grade above this are rejected.
  // Default Infinity (no hill limit).
  hillPower?: number;
  // Override the 90 degree turn cost. Negative or non-finite values fall back to the rule.
  turnCost?: number;
  // Override the U-turn cost. Negative or non-finite values fall back to the rule.
  uTurnCost?: number;
}

export interface PathCostBreakdown {
  readonly step: number;
  readonly slope: number;
  readonly turn: number;
  readonly total: number;
}

export interface RoadPath {
  readonly path: TileCoord[];
  readonly edges: RoadEdge[];
  readonly directions: RoadDirection[];
  readonly cost: number;
  readonly breakdown: PathCostBreakdown;
  readonly hillPower: number;
  readonly expanded: number;
}

const DIRECTION_NAMES: readonly RoadDirection[] = ['north', 'east', 'south', 'west'];
const OPPOSITE_SLOT: readonly number[] = [2, 3, 0, 1];
const NONE_SLOT = 4;
const STATE_STRIDE = 5;
const GRADE_TOO_STEEP_ERROR = 'Grade too steep for a road.';

function directionSlot(direction: RoadDirection): number {
  switch (direction) {
    case 'north':
      return 0;
    case 'east':
      return 1;
    case 'south':
      return 2;
    case 'west':
      return 3;
  }
}

function normalizeNonNegative(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, value);
}

function normalizeHillPower(value: number | undefined): number {
  if (value === undefined || value === Infinity) return Infinity;
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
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

function edgeIsUsable(edge: RoadEdge, hillLimit: number): boolean {
  if (
    edge.fromHeight <= SLOPE_RULES.waterHeight ||
    edge.toHeight <= SLOPE_RULES.waterHeight
  ) {
    return false;
  }
  if (!edge.ok && edge.error !== GRADE_TOO_STEEP_ERROR) return false;
  const climb = getClimbGrade(edge.fromHeight, edge.toHeight);
  return climb <= hillLimit;
}

// True when an edge can be traversed by a vehicle with this hill power.
// Water edges are always rejected; uphill climbs above the hill power are rejected.
export function isRoadEdgeUsable(
  edge: RoadEdge | null | undefined,
  hillPower: number | undefined = Infinity,
): boolean {
  if (!edge) return false;
  return edgeIsUsable(edge, normalizeHillPower(hillPower));
}

function tileIndexAt(graph: RoadGraph, tile: TileCoord): number | null {
  if (!tile || typeof tile !== 'object') return null;
  const { x, y } = tile;
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (!graph.hasRoad(x, y)) return null;
  return y * graph.mapSize + x;
}

// Total cost of an explicit tile path using the same edge, slope and turn rules as A*.
// Returns null for an empty path, non-adjacent tiles, missing/non-road tiles, water edges
// or edges above the hill power.
export function computePathCost(
  graph: RoadGraph,
  tiles: readonly TileCoord[],
  options: RoadPathOptions = {},
): PathCostBreakdown | null {
  if (!graph || !Array.isArray(tiles) || tiles.length === 0) return null;
  const hillLimit = normalizeHillPower(options.hillPower);
  const turnCost = normalizeNonNegative(options.turnCost, PATHFIND_RULES.turnCost);
  const uTurnCost = normalizeNonNegative(options.uTurnCost, PATHFIND_RULES.uTurnCost);

  let previousIndex = -1;
  let previousSlot = NONE_SLOT;
  let step = 0;
  let slope = 0;
  let turn = 0;

  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i];
    const index = tileIndexAt(graph, tile);
    if (index === null) return null;
    if (i > 0) {
      const previousTile = tiles[i - 1];
      if (Math.abs(tile.x - previousTile.x) + Math.abs(tile.y - previousTile.y) !== 1) {
        return null;
      }
      const edge = graph.edgeBetween(previousIndex, index);
      if (!edge || !edgeIsUsable(edge, hillLimit)) return null;
      const slot = directionSlot(edge.direction);
      step += ROAD_GRAPH_RULES.baseEdgeCost;
      slope += Math.max(0, edge.cost - ROAD_GRAPH_RULES.baseEdgeCost);
      turn += turnCostFor(previousSlot, slot, turnCost, uTurnCost);
      previousSlot = slot;
    }
    previousIndex = index;
  }

  return Object.freeze({ step, slope, turn, total: step + slope + turn });
}

// A* path over the road graph from one road tile to another. Returns null when no usable
// path exists. Ramps are found by edge grade and rejected when the climb exceeds hillPower.
export function findRoadPath(
  graph: RoadGraph,
  from: TileCoord,
  to: TileCoord,
  options: RoadPathOptions = {},
): RoadPath | null {
  if (!graph || !from || !to) return null;
  const size = graph.mapSize;
  const startIndex = tileIndexAt(graph, from);
  const goalIndex = tileIndexAt(graph, to);
  if (startIndex === null || goalIndex === null) return null;

  const hillLimit = normalizeHillPower(options.hillPower);
  const turnCost = normalizeNonNegative(options.turnCost, PATHFIND_RULES.turnCost);
  const uTurnCost = normalizeNonNegative(options.uTurnCost, PATHFIND_RULES.uTurnCost);

  if (startIndex === goalIndex) {
    const breakdown = Object.freeze({ step: 0, slope: 0, turn: 0, total: 0 });
    return {
      path: [{ x: from.x, y: from.y }],
      edges: [],
      directions: [],
      cost: 0,
      breakdown,
      hillPower: hillLimit,
      expanded: 0,
    };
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
    if (heapF[a] !== heapF[b]) return heapF[a] < heapF[b];
    if (heapH[a] !== heapH[b]) return heapH[a] < heapH[b];
    return heapState[a] < heapState[b];
  };
  const swap = (a: number, b: number): void => {
    const state = heapState[a];
    heapState[a] = heapState[b];
    heapState[b] = state;
    const f = heapF[a];
    heapF[a] = heapF[b];
    heapF[b] = f;
    const h = heapH[a];
    heapH[a] = heapH[b];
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
    const top = heapState[0];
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

  const baseCost = ROAD_GRAPH_RULES.baseEdgeCost;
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
    const currentG = gScore[state];
    const edges = graph.edgesFrom(tileIndex, { includeBlocked: true });
    for (const edge of edges) {
      if (!edgeIsUsable(edge, hillLimit)) continue;
      const nextSlot = directionSlot(edge.direction);
      const nextState = edge.toIndex * STATE_STRIDE + nextSlot;
      if (closed[nextState] === 1) continue;
      const turn = turnCostFor(incomingSlot, nextSlot, turnCost, uTurnCost);
      const tentative = currentG + edge.cost + turn;
      if (tentative < gScore[nextState]) {
        gScore[nextState] = tentative;
        previous[nextState] = state;
        const h = heuristic(edge.toIndex);
        push(nextState, tentative + h, h);
      }
    }
  }

  if (goalState === -1) return null;

  // Rebuild the tile chain from the winning goal state.
  const tileIndexes: number[] = [];
  let cursor = goalState;
  for (;;) {
    tileIndexes.push((cursor / STATE_STRIDE) | 0);
    if (cursor === startState) break;
    const parent = previous[cursor];
    if (parent < 0) return null;
    cursor = parent;
  }
  tileIndexes.reverse();

  const path: TileCoord[] = [];
  for (const index of tileIndexes) {
    path.push({ x: index % size, y: (index / size) | 0 });
  }
  const edges: RoadEdge[] = [];
  const directions: RoadDirection[] = [];
  for (let i = 1; i < tileIndexes.length; i++) {
    const edge = graph.edgeBetween(tileIndexes[i - 1], tileIndexes[i]);
    if (!edge || !edgeIsUsable(edge, hillLimit)) return null;
    edges.push(edge);
    directions.push(edge.direction);
  }

  const breakdown = computePathCost(graph, path, {
    hillPower: hillLimit,
    turnCost,
    uTurnCost,
  });
  if (!breakdown) return null;

  return {
    path,
    edges,
    directions,
    cost: breakdown.total,
    breakdown,
    hillPower: hillLimit,
    expanded,
  };
}

export { DIRECTION_NAMES as ROAD_DIRECTIONS };
