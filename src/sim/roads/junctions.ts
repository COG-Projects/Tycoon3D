import type { TileCoord } from '../types';
import { SLOPE_RULES } from '../world/slopes';
import {
  ROAD_GRAPH_RULES,
  type RoadDirection,
  type RoadEdge,
  type RoadGraph,
} from './graph';
import { isRoadEdgeUsable } from './pathfinding';

// Junction turn costs and lane rules (RD-007), ready for one-way roads (RD-005).
//
// Every road tile becomes a junction node with its incoming and outgoing edge directions.
// For each incoming/outgoing pair the node records the turn kind, whether the turn is
// allowed and its cost. Right-hand traffic is assumed (map x east, y south):
//   straight = straightCost (0), right turn = rightTurnCost (1), left turn = leftTurnCost (2),
//   U-turn = uTurnCost (4).
// U-turns are blocked by default at tiles with two or more connections (junctions and
// through tiles) and stay legal at dead ends so a vehicle can leave. A per-tile rule can
// override blockUTurn or mark the tile one-way: a one-way tile allows only traffic that
// arrives and leaves in its one-way direction (straight through that tile). Turn records
// carry reason 'one-way' or 'u-turn blocked' when disallowed.
//
// findJunctionPath runs A* with the junction turn table: it only takes allowed turns,
// charges the junction turn cost and rejects U-turns where blocked. Slope and hill power
// rules match RD-002 (edge costs include slope, water rejected, uphill climbs above
// hillPower rejected). Junctions are rebuilt from the road graph; the map itself is plain
// frozen data for pathfinding, simulation and renderer overlays.

export type TurnKind = 'straight' | 'right' | 'left' | 'u-turn';
export type DisallowedTurnReason = 'one-way' | 'u-turn blocked';
export type JunctionKind =
  | 'isolated'
  | 'dead-end'
  | 'straight'
  | 'corner'
  | 't-junction'
  | 'crossroads';

export const JUNCTION_RULES = Object.freeze({
  straightCost: 0,
  rightTurnCost: 1,
  leftTurnCost: 2,
  uTurnCost: 4,
});

export interface TileJunctionRule {
  // One-way tile: only travel in this direction may enter and leave the tile.
  readonly oneWay?: RoadDirection | null;
  // Override the default U-turn blocking for this tile.
  readonly blockUTurn?: boolean;
}

export type JunctionRuleLookup =
  | ReadonlyMap<number, TileJunctionRule>
  | ((index: number) => TileJunctionRule | null | undefined);

export interface JunctionOptions {
  straightCost?: number;
  rightTurnCost?: number;
  leftTurnCost?: number;
  uTurnCost?: number;
  // Default true: block U-turns on tiles with 2+ connections; dead ends stay allowed.
  blockUTurns?: boolean;
  // One-way and U-turn overrides per tile index, ready for RD-005 one-way roads.
  rules?: JunctionRuleLookup;
}

export interface JunctionTurn {
  // Direction of travel entering the tile.
  readonly incoming: RoadDirection;
  // Direction of travel leaving the tile.
  readonly outgoing: RoadDirection;
  readonly kind: TurnKind;
  readonly allowed: boolean;
  readonly cost: number;
  readonly reason?: DisallowedTurnReason;
}

export interface JunctionNode {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  // Number of geometric road connections (0..4).
  readonly degree: number;
  readonly kind: JunctionKind;
  // Geometric neighbor sides with a road connection, sorted north/east/south/west.
  readonly connections: readonly RoadDirection[];
  // Directions of travel of edges entering this tile.
  readonly incoming: readonly RoadDirection[];
  // Directions of travel of edges leaving this tile.
  readonly outgoing: readonly RoadDirection[];
  readonly allowedIncoming: readonly RoadDirection[];
  readonly allowedOutgoing: readonly RoadDirection[];
  readonly oneWay: RoadDirection | null;
  readonly blockUTurn: boolean;
  readonly turns: readonly JunctionTurn[];
}

export interface JunctionMap {
  readonly mapSize: number;
  readonly nodes: readonly JunctionNode[];
  nodeAt(x: number, y: number): JunctionNode | null;
  nodeForIndex(index: number): JunctionNode | null;
  isJunction(x: number, y: number): boolean;
  getTurn(index: number, incoming: RoadDirection, outgoing: RoadDirection): JunctionTurn | null;
  canTurn(index: number, incoming: RoadDirection, outgoing: RoadDirection): boolean;
  canEnter(index: number, incoming: RoadDirection): boolean;
  canLeave(index: number, outgoing: RoadDirection): boolean;
  turnCost(index: number, incoming: RoadDirection, outgoing: RoadDirection): number | null;
}

export interface JunctionPathOptions {
  hillPower?: number;
  junction?: JunctionOptions;
  // Prebuilt junction map for the same graph. Takes precedence over junction options.
  junctions?: JunctionMap;
}

export interface JunctionPathCost {
  readonly step: number;
  readonly slope: number;
  readonly turn: number;
  readonly total: number;
}

export interface JunctionPath {
  readonly path: TileCoord[];
  readonly edges: RoadEdge[];
  readonly directions: RoadDirection[];
  readonly turns: JunctionTurn[];
  readonly cost: number;
  readonly breakdown: JunctionPathCost;
  readonly expanded: number;
}

const DIRECTION_ORDER: readonly RoadDirection[] = ['north', 'east', 'south', 'west'];
const SLOT: Record<RoadDirection, number> = { north: 0, east: 1, south: 2, west: 3 };
const OPPOSITE_BY_SLOT: readonly RoadDirection[] = ['south', 'west', 'north', 'east'];
const RIGHT_BY_SLOT: readonly RoadDirection[] = ['east', 'south', 'west', 'north'];
const NONE_SLOT = 4;
const STATE_STRIDE = 5;

function isRoadDirection(value: unknown): value is RoadDirection {
  return (
    value === 'north' || value === 'east' || value === 'south' || value === 'west'
  );
}

export function oppositeRoadDirection(direction: RoadDirection): RoadDirection {
  return OPPOSITE_BY_SLOT[SLOT[direction]];
}

export function getTurnKind(
  incoming: RoadDirection,
  outgoing: RoadDirection,
): TurnKind {
  if (incoming === outgoing) return 'straight';
  if (oppositeRoadDirection(incoming) === outgoing) return 'u-turn';
  const slot = SLOT[incoming];
  if (RIGHT_BY_SLOT[slot] === outgoing) return 'right';
  return 'left';
}

interface ResolvedJunctionCosts {
  readonly straight: number;
  readonly right: number;
  readonly left: number;
  readonly uTurn: number;
}

function nonNegativeCost(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, value);
}

function resolveCosts(options: JunctionOptions): ResolvedJunctionCosts {
  return {
    straight: nonNegativeCost(options.straightCost, JUNCTION_RULES.straightCost),
    right: nonNegativeCost(options.rightTurnCost, JUNCTION_RULES.rightTurnCost),
    left: nonNegativeCost(options.leftTurnCost, JUNCTION_RULES.leftTurnCost),
    uTurn: nonNegativeCost(options.uTurnCost, JUNCTION_RULES.uTurnCost),
  };
}

function costForKind(kind: TurnKind, costs: ResolvedJunctionCosts): number {
  switch (kind) {
    case 'straight':
      return costs.straight;
    case 'right':
      return costs.right;
    case 'left':
      return costs.left;
    case 'u-turn':
      return costs.uTurn;
  }
}

function readRule(
  lookup: JunctionRuleLookup | undefined,
  index: number,
): TileJunctionRule | null {
  if (!lookup) return null;
  if (typeof lookup === 'function') return lookup(index) ?? null;
  return lookup.get(index) ?? null;
}

function sortedDirections(directions: Iterable<RoadDirection>): RoadDirection[] {
  const set = new Set<RoadDirection>();
  for (const direction of directions) set.add(direction);
  return Array.from(set).sort((a, b) => SLOT[a] - SLOT[b]);
}

export function buildJunctionMap(
  graph: RoadGraph,
  options: JunctionOptions = {},
): JunctionMap {
  if (!graph || typeof graph !== 'object' || !Array.isArray(graph.tiles)) {
    throw new Error('Junction map needs a road graph.');
  }
  if (
    options.rules !== undefined &&
    typeof options.rules !== 'function' &&
    (typeof options.rules !== 'object' ||
      options.rules === null ||
      typeof (options.rules as { get?: unknown }).get !== 'function')
  ) {
    throw new Error('Junction rules must be a map or a function.');
  }
  const costs = resolveCosts(options);
  const blockUTurnsDefault = options.blockUTurns ?? true;

  // Directed adjacency from the road graph; water edges never connect junctions.
  const outgoingSets = new Map<number, Set<RoadDirection>>();
  const incomingSets = new Map<number, Set<RoadDirection>>();
  const addDirection = (
    map: Map<number, Set<RoadDirection>>,
    index: number,
    direction: RoadDirection,
  ): void => {
    let set = map.get(index);
    if (!set) {
      set = new Set<RoadDirection>();
      map.set(index, set);
    }
    set.add(direction);
  };
  for (const edge of graph.edges) {
    if (
      edge.fromHeight <= SLOPE_RULES.waterHeight ||
      edge.toHeight <= SLOPE_RULES.waterHeight
    ) {
      continue;
    }
    addDirection(outgoingSets, edge.fromIndex, edge.direction);
    addDirection(incomingSets, edge.toIndex, edge.direction);
  }

  const nodes: JunctionNode[] = [];
  const nodeByIndex = new Map<number, JunctionNode>();
  const turnByKey = new Map<number, Map<string, JunctionTurn>>();

  for (const tile of graph.tiles) {
    const outgoing = sortedDirections(outgoingSets.get(tile.index) ?? []);
    const incoming = sortedDirections(incomingSets.get(tile.index) ?? []);

    // Geometric neighbor sides: outgoing direction is the side left toward, incoming
    // travel direction came from the opposite side.
    const connectionSet = new Set<RoadDirection>();
    for (const direction of outgoing) connectionSet.add(direction);
    for (const direction of incoming) connectionSet.add(oppositeRoadDirection(direction));
    const connections = sortedDirections(connectionSet);
    const degree = connections.length;

    let kind: JunctionKind;
    if (degree === 0) kind = 'isolated';
    else if (degree === 1) kind = 'dead-end';
    else if (degree === 2) {
      kind = oppositeRoadDirection(connections[0]) === connections[1] ? 'straight' : 'corner';
    } else if (degree === 3) kind = 't-junction';
    else kind = 'crossroads';

    const rule = readRule(options.rules, tile.index);
    let oneWay: RoadDirection | null = null;
    if (rule && rule.oneWay !== undefined && rule.oneWay !== null) {
      if (!isRoadDirection(rule.oneWay)) {
        throw new Error(`Unknown junction one-way direction: ${String(rule.oneWay)}.`);
      }
      oneWay = rule.oneWay;
    }
    const defaultBlockUTurn = blockUTurnsDefault && degree >= 2;
    const blockUTurn =
      rule && rule.blockUTurn !== undefined ? Boolean(rule.blockUTurn) : defaultBlockUTurn;

    const allowedIncoming =
      oneWay === null ? incoming : incoming.filter((direction) => direction === oneWay);
    const allowedOutgoing =
      oneWay === null ? outgoing : outgoing.filter((direction) => direction === oneWay);

    const turns: JunctionTurn[] = [];
    const lookup = new Map<string, JunctionTurn>();
    for (const incomingDirection of incoming) {
      for (const outgoingDirection of outgoing) {
        const turnKind = getTurnKind(incomingDirection, outgoingDirection);
        let allowed = true;
        let reason: DisallowedTurnReason | undefined;
        if (
          oneWay !== null &&
          !(incomingDirection === oneWay && outgoingDirection === oneWay)
        ) {
          allowed = false;
          reason = 'one-way';
        } else if (turnKind === 'u-turn' && blockUTurn) {
          allowed = false;
          reason = 'u-turn blocked';
        }
        const cost = costForKind(turnKind, costs);
        const turn: JunctionTurn = Object.freeze(
          reason === undefined
            ? {
                incoming: incomingDirection,
                outgoing: outgoingDirection,
                kind: turnKind,
                allowed,
                cost,
              }
            : {
                incoming: incomingDirection,
                outgoing: outgoingDirection,
                kind: turnKind,
                allowed,
                cost,
                reason,
              },
        );
        turns.push(turn);
        lookup.set(`${incomingDirection}>${outgoingDirection}`, turn);
      }
    }

    const node: JunctionNode = Object.freeze({
      index: tile.index,
      x: tile.x,
      y: tile.y,
      degree,
      kind,
      connections: Object.freeze(connections),
      incoming: Object.freeze(incoming),
      outgoing: Object.freeze(outgoing),
      allowedIncoming: Object.freeze(allowedIncoming),
      allowedOutgoing: Object.freeze(allowedOutgoing),
      oneWay,
      blockUTurn,
      turns: Object.freeze(turns),
    });
    nodes.push(node);
    nodeByIndex.set(tile.index, node);
    turnByKey.set(tile.index, lookup);
  }

  const mapSize = graph.mapSize;
  const frozenNodes = Object.freeze(nodes);

  const nodeForIndex = (index: number): JunctionNode | null => {
    if (!Number.isInteger(index)) return null;
    return nodeByIndex.get(index) ?? null;
  };

  const nodeAt = (x: number, y: number): JunctionNode | null => {
    if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
    if (x < 0 || y < 0 || x >= mapSize || y >= mapSize) return null;
    return nodeByIndex.get(y * mapSize + x) ?? null;
  };

  const getTurn = (
    index: number,
    incoming: RoadDirection,
    outgoing: RoadDirection,
  ): JunctionTurn | null => {
    if (!isRoadDirection(incoming) || !isRoadDirection(outgoing)) return null;
    return turnByKey.get(index)?.get(`${incoming}>${outgoing}`) ?? null;
  };

  const canTurn = (
    index: number,
    incoming: RoadDirection,
    outgoing: RoadDirection,
  ): boolean => getTurn(index, incoming, outgoing)?.allowed ?? false;

  const canEnter = (index: number, incoming: RoadDirection): boolean => {
    if (!isRoadDirection(incoming)) return false;
    return nodeForIndex(index)?.allowedIncoming.includes(incoming) ?? false;
  };

  const canLeave = (index: number, outgoing: RoadDirection): boolean => {
    if (!isRoadDirection(outgoing)) return false;
    return nodeForIndex(index)?.allowedOutgoing.includes(outgoing) ?? false;
  };

  const turnCost = (
    index: number,
    incoming: RoadDirection,
    outgoing: RoadDirection,
  ): number | null => {
    const turn = getTurn(index, incoming, outgoing);
    return turn && turn.allowed ? turn.cost : null;
  };

  const isJunction = (x: number, y: number): boolean => {
    const node = nodeAt(x, y);
    return node !== null && node.degree >= 3;
  };

  return Object.freeze({
    mapSize,
    nodes: frozenNodes,
    nodeAt,
    nodeForIndex,
    isJunction,
    getTurn,
    canTurn,
    canEnter,
    canLeave,
    turnCost,
  });
}

function tileIndexAt(graph: RoadGraph, tile: TileCoord): number | null {
  if (!tile || typeof tile !== 'object') return null;
  const { x, y } = tile;
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (!graph.hasRoad(x, y)) return null;
  return y * graph.mapSize + x;
}

// Junction-aware A* over the road graph. Legal turns come from the junction map; U-turns
// blocked there are never taken. Costs include edge base + slope cost and junction turn
// cost. Returns null when no legal path exists.
export function findJunctionPath(
  graph: RoadGraph,
  from: TileCoord,
  to: TileCoord,
  options: JunctionPathOptions = {},
): JunctionPath | null {
  if (!graph || !from || !to) return null;
  const junctions = options.junctions ?? buildJunctionMap(graph, options.junction ?? {});
  const size = graph.mapSize;
  const startIndex = tileIndexAt(graph, from);
  const goalIndex = tileIndexAt(graph, to);
  if (startIndex === null || goalIndex === null) return null;
  if (!junctions.nodeForIndex(startIndex) || !junctions.nodeForIndex(goalIndex)) return null;

  if (startIndex === goalIndex) {
    const breakdown: JunctionPathCost = Object.freeze({
      step: 0,
      slope: 0,
      turn: 0,
      total: 0,
    });
    return {
      path: [{ x: from.x, y: from.y }],
      edges: [],
      directions: [],
      turns: [],
      cost: 0,
      breakdown,
      expanded: 0,
    };
  }

  const hillPower = options.hillPower;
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
    const s = heapState[a];
    heapState[a] = heapState[b];
    heapState[b] = s;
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
    const currentNode = junctions.nodeForIndex(tileIndex);
    if (!currentNode) continue;
    const currentG = gScore[state];
    const edges = graph.edgesFrom(tileIndex, { includeBlocked: true });
    for (const edge of edges) {
      if (!isRoadEdgeUsable(edge, hillPower)) continue;
      const destination = junctions.nodeForIndex(edge.toIndex);
      if (!destination) continue;
      // Arriving at a one-way tile is only legal in its allowed direction.
      if (!destination.allowedIncoming.includes(edge.direction)) continue;
      let turnCostValue = 0;
      if (incomingSlot === NONE_SLOT) {
        if (!currentNode.allowedOutgoing.includes(edge.direction)) continue;
      } else {
        const incomingDirection = DIRECTION_ORDER[incomingSlot];
        const turn = junctions.getTurn(tileIndex, incomingDirection, edge.direction);
        if (!turn || !turn.allowed) continue;
        turnCostValue = turn.cost;
      }
      const nextSlot: number = SLOT[edge.direction];
      const nextState = edge.toIndex * STATE_STRIDE + nextSlot;
      if (closed[nextState] === 1) continue;
      const tentative = currentG + edge.cost + turnCostValue;
      if (tentative < gScore[nextState]) {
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
    if (!edge || !isRoadEdgeUsable(edge, hillPower)) return null;
    edges.push(edge);
    directions.push(edge.direction);
  }
  const turns: JunctionTurn[] = [];
  for (let i = 1; i < path.length - 1; i++) {
    const turn = junctions.getTurn(
      tileIndexes[i],
      edges[i - 1].direction,
      edges[i].direction,
    );
    if (!turn || !turn.allowed) return null;
    turns.push(turn);
  }

  let step = 0;
  let slope = 0;
  let turnTotal = 0;
  for (const edge of edges) {
    step += baseCost;
    slope += Math.max(0, edge.cost - baseCost);
  }
  for (const turn of turns) turnTotal += turn.cost;
  const breakdown: JunctionPathCost = Object.freeze({
    step,
    slope,
    turn: turnTotal,
    total: step + slope + turnTotal,
  });

  return {
    path,
    edges,
    directions,
    turns,
    cost: breakdown.total,
    breakdown,
    expanded,
  };
}
