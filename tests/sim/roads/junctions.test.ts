import { describe, expect, test } from 'bun:test';
import { createRoadGraph, type RoadGraph } from '../../../src/sim/roads/graph';
import {
  JUNCTION_RULES,
  buildJunctionMap,
  findJunctionPath,
  getTurnKind,
  oppositeRoadDirection,
  type TileJunctionRule,
} from '../../../src/sim/roads/junctions';

function index(size: number, x: number, y: number): number {
  return y * size + x;
}

function makeGraph(
  size: number,
  roadTiles: Array<[number, number]>,
  heights?: number[],
): RoadGraph {
  const roads = new Array<boolean>(size * size).fill(false);
  for (const [x, y] of roadTiles) roads[index(size, x, y)] = true;
  return createRoadGraph({
    state: {
      mapSize: size,
      heights: heights ?? new Array<number>(size * size).fill(1),
      roads,
    },
    graphVersion: 0,
  });
}

function tGraph(): { graph: RoadGraph; size: number; center: number } {
  const size = 5;
  const roadTiles: Array<[number, number]> = [];
  for (let x = 0; x < 5; x++) roadTiles.push([x, 2]);
  roadTiles.push([2, 0], [2, 1]);
  return { graph: makeGraph(size, roadTiles), size, center: index(size, 2, 2) };
}

function crossGraph(): { graph: RoadGraph; center: number } {
  const size = 5;
  const roadTiles: Array<[number, number]> = [];
  for (let x = 0; x < 5; x++) roadTiles.push([x, 2]);
  for (let y = 0; y < 5; y++) roadTiles.push([2, y]);
  return { graph: makeGraph(size, roadTiles), center: index(size, 2, 2) };
}

describe('RD-007 junction turn costs and lane rules', () => {
  test('T-junctions and crossroads record turns, allowed flags, reasons and costs', () => {
    expect(JUNCTION_RULES).toEqual({
      straightCost: 0,
      rightTurnCost: 1,
      leftTurnCost: 2,
      uTurnCost: 4,
    });
    expect(oppositeRoadDirection('north')).toBe('south');
    expect(oppositeRoadDirection('east')).toBe('west');
    expect(oppositeRoadDirection('south')).toBe('north');
    expect(oppositeRoadDirection('west')).toBe('east');
    expect(getTurnKind('east', 'east')).toBe('straight');
    expect(getTurnKind('east', 'south')).toBe('right');
    expect(getTurnKind('east', 'north')).toBe('left');
    expect(getTurnKind('east', 'west')).toBe('u-turn');
    expect(getTurnKind('south', 'west')).toBe('right');
    expect(getTurnKind('south', 'east')).toBe('left');
    expect(getTurnKind('west', 'north')).toBe('right');
    expect(getTurnKind('west', 'south')).toBe('left');
    expect(getTurnKind('north', 'east')).toBe('right');
    expect(getTurnKind('north', 'west')).toBe('left');

    const { graph, center } = tGraph();
    const junctions = buildJunctionMap(graph);
    const node = junctions.nodeAt(2, 2);
    expect(node).not.toBeNull();
    expect(node).toMatchObject({
      index: center,
      x: 2,
      y: 2,
      degree: 3,
      kind: 't-junction',
      connections: ['north', 'east', 'west'],
      incoming: ['east', 'south', 'west'],
      outgoing: ['north', 'east', 'west'],
      allowedIncoming: ['east', 'south', 'west'],
      allowedOutgoing: ['north', 'east', 'west'],
      oneWay: null,
      blockUTurn: true,
    });
    expect(node!.turns).toHaveLength(9);
    expect(junctions.isJunction(2, 2)).toBe(true);
    expect(junctions.isJunction(1, 2)).toBe(false);
    expect(junctions.nodeForIndex(center)).toBe(node);

    const straightEast = junctions.getTurn(center, 'east', 'east');
    expect(straightEast).toEqual({
      incoming: 'east',
      outgoing: 'east',
      kind: 'straight',
      allowed: true,
      cost: 0,
    });
    expect(straightEast?.reason).toBeUndefined();
    expect(junctions.getTurn(center, 'west', 'west')).toMatchObject({
      kind: 'straight',
      allowed: true,
      cost: 0,
    });
    expect(junctions.getTurn(center, 'east', 'north')).toMatchObject({
      kind: 'left',
      allowed: true,
      cost: 2,
    });
    expect(junctions.getTurn(center, 'south', 'west')).toMatchObject({
      kind: 'right',
      allowed: true,
      cost: 1,
    });
    expect(junctions.getTurn(center, 'south', 'east')).toMatchObject({
      kind: 'left',
      allowed: true,
      cost: 2,
    });
    expect(junctions.getTurn(center, 'west', 'north')).toMatchObject({
      kind: 'right',
      allowed: true,
      cost: 1,
    });
    for (const [incoming, outgoing] of [
      ['east', 'west'],
      ['south', 'north'],
      ['west', 'east'],
    ] as const) {
      const uTurn = junctions.getTurn(center, incoming, outgoing);
      expect(uTurn).toMatchObject({
        kind: 'u-turn',
        allowed: false,
        cost: 4,
        reason: 'u-turn blocked',
      });
      expect(uTurn?.reason).toBe('u-turn blocked');
      expect(junctions.canTurn(center, incoming, outgoing)).toBe(false);
      expect(junctions.turnCost(center, incoming, outgoing)).toBeNull();
    }
    expect(junctions.canTurn(center, 'east', 'east')).toBe(true);
    expect(junctions.turnCost(center, 'east', 'east')).toBe(0);
    expect(junctions.turnCost(center, 'east', 'north')).toBe(2);
    expect(junctions.turnCost(center, 'south', 'west')).toBe(1);
    expect(junctions.canEnter(center, 'east')).toBe(true);
    expect(junctions.canEnter(center, 'south')).toBe(true);
    expect(junctions.canEnter(center, 'north')).toBe(false);
    expect(junctions.canLeave(center, 'north')).toBe(true);
    expect(junctions.canLeave(center, 'east')).toBe(true);
    expect(junctions.canLeave(center, 'south')).toBe(false);
    expect(junctions.getTurn(center, 'north', 'north')).toBeNull();
    expect(junctions.getTurn(center, 'north' as never, 'east' as never)).toBeNull();
    expect(junctions.getTurn(-5, 'east', 'east')).toBeNull();

    const turns = node!.turns;
    expect(turns.filter((turn) => turn.kind === 'straight')).toHaveLength(2);
    expect(turns.filter((turn) => turn.kind === 'right')).toHaveLength(2);
    expect(turns.filter((turn) => turn.kind === 'left')).toHaveLength(2);
    expect(turns.filter((turn) => turn.kind === 'u-turn')).toHaveLength(3);
    expect(turns.filter((turn) => turn.allowed)).toHaveLength(6);
    expect(turns.filter((turn) => !turn.allowed).every((turn) => turn.reason === 'u-turn blocked')).toBe(
      true,
    );
    expect(turns.every((turn) => Object.isFrozen(turn))).toBe(true);
    expect(Object.isFrozen(node)).toBe(true);
    expect(Object.isFrozen(node!.turns)).toBe(true);
    expect(Object.isFrozen(junctions.nodes)).toBe(true);
    expect(Object.isFrozen(junctions)).toBe(true);

    // Crossroads: four connections, 16 turns, 4 blocked U-turns, right cheaper than left.
    const cross = crossGraph();
    const crossJunctions = buildJunctionMap(cross.graph);
    const centerNode = crossJunctions.nodeAt(2, 2)!;
    expect(centerNode).toMatchObject({
      index: cross.center,
      degree: 4,
      kind: 'crossroads',
      connections: ['north', 'east', 'south', 'west'],
      incoming: ['north', 'east', 'south', 'west'],
      outgoing: ['north', 'east', 'south', 'west'],
    });
    expect(centerNode.turns).toHaveLength(16);
    expect(centerNode.turns.filter((turn) => turn.kind === 'straight')).toHaveLength(4);
    expect(centerNode.turns.filter((turn) => turn.kind === 'right')).toHaveLength(4);
    expect(centerNode.turns.filter((turn) => turn.kind === 'left')).toHaveLength(4);
    expect(centerNode.turns.filter((turn) => turn.kind === 'u-turn')).toHaveLength(4);
    expect(centerNode.turns.filter((turn) => turn.allowed)).toHaveLength(12);
    expect(centerNode.turns.filter((turn) => !turn.allowed)).toHaveLength(4);
    expect(centerNode.turns.filter((turn) => !turn.allowed).every((turn) => turn.reason === 'u-turn blocked')).toBe(
      true,
    );
    expect(crossJunctions.isJunction(2, 2)).toBe(true);
    expect(crossJunctions.isJunction(0, 2)).toBe(false);
    expect(crossJunctions.getTurn(cross.center, 'north', 'east')).toMatchObject({
      kind: 'right',
      cost: 1,
      allowed: true,
    });
    expect(crossJunctions.getTurn(cross.center, 'north', 'west')).toMatchObject({
      kind: 'left',
      cost: 2,
      allowed: true,
    });
    expect(crossJunctions.getTurn(cross.center, 'north', 'south')).toMatchObject({
      kind: 'u-turn',
      allowed: false,
      reason: 'u-turn blocked',
    });
  });

  test('classifies dead ends, straight tiles, corners and isolated tiles; dead-end U-turns stay legal', () => {
    const size = 4;
    const roads: Array<[number, number]> = [
      [0, 0],
      [1, 0],
      [2, 0],
      [2, 1],
      [2, 2],
      [3, 2],
      [0, 3],
    ];
    const graph = makeGraph(size, roads);
    const junctions = buildJunctionMap(graph);
    expect(junctions.nodeAt(0, 0)).toMatchObject({ degree: 1, kind: 'dead-end' });
    expect(junctions.nodeAt(1, 0)).toMatchObject({ degree: 2, kind: 'straight' });
    expect(junctions.nodeAt(2, 0)).toMatchObject({ degree: 2, kind: 'corner' });
    expect(junctions.nodeAt(2, 1)).toMatchObject({ degree: 2, kind: 'straight' });
    expect(junctions.nodeAt(3, 2)).toMatchObject({ degree: 1, kind: 'dead-end' });
    expect(junctions.nodeAt(0, 3)).toMatchObject({
      degree: 0,
      kind: 'isolated',
      connections: [],
      incoming: [],
      outgoing: [],
      turns: [],
      blockUTurn: false,
    });
    expect(junctions.nodes).toHaveLength(roads.length);
    expect(junctions.nodeAt(0, 2)).toBeNull();
    expect(junctions.nodeAt(-1, 0)).toBeNull();
    expect(junctions.nodeAt(0.5, 0)).toBeNull();

    // Dead end (0,0): only edge east leaving; entering from east travels west.
    const deadEnd = junctions.nodeAt(0, 0)!;
    expect(deadEnd.incoming).toEqual(['west']);
    expect(deadEnd.outgoing).toEqual(['east']);
    expect(deadEnd.blockUTurn).toBe(false);
    expect(deadEnd.turns).toHaveLength(1);
    expect(deadEnd.turns[0]).toMatchObject({
      incoming: 'west',
      outgoing: 'east',
      kind: 'u-turn',
      allowed: true,
      cost: 4,
    });
    expect(junctions.canTurn(index(size, 0, 0), 'west', 'east')).toBe(true);
    expect(junctions.turnCost(index(size, 0, 0), 'west', 'east')).toBe(4);
    expect(junctions.isJunction(0, 0)).toBe(false);
    expect(junctions.isJunction(2, 0)).toBe(false);

    // Straight through tile (1,0) still blocks U-turns (degree 2).
    const through = junctions.nodeAt(1, 0)!;
    expect(through.blockUTurn).toBe(true);
    expect(through.turns.filter((turn) => turn.allowed).map((turn) => [turn.incoming, turn.outgoing])).toEqual([
      ['east', 'east'],
      ['west', 'west'],
    ]);
    expect(junctions.getTurn(index(size, 1, 0), 'east', 'west')).toMatchObject({
      kind: 'u-turn',
      allowed: false,
      reason: 'u-turn blocked',
    });

    // Options can allow U-turns everywhere or block them at dead ends too.
    const allowAll = buildJunctionMap(graph, { blockUTurns: false });
    expect(allowAll.getTurn(index(size, 1, 0), 'east', 'west')).toMatchObject({
      allowed: true,
      cost: 4,
    });
    const blockedDeadEnd = buildJunctionMap(graph, {
      rules: new Map<number, TileJunctionRule>([[index(size, 0, 0), { blockUTurn: true }]]),
    });
    expect(blockedDeadEnd.getTurn(index(size, 0, 0), 'west', 'east')).toMatchObject({
      allowed: false,
      reason: 'u-turn blocked',
    });
    expect(blockedDeadEnd.nodeAt(0, 0)?.blockUTurn).toBe(true);
  });

  test('one-way-ready rules restrict allowed directions and pathfinding respects them', () => {
    const { graph, size, center } = tGraph();
    const rules = new Map<number, TileJunctionRule>([[center, { oneWay: 'east' }]]);
    const junctions = buildJunctionMap(graph, { rules });
    const node = junctions.nodeAt(2, 2)!;
    expect(node.oneWay).toBe('east');
    expect(node.allowedIncoming).toEqual(['east']);
    expect(node.allowedOutgoing).toEqual(['east']);
    expect(node.incoming).toEqual(['east', 'south', 'west']);
    expect(node.outgoing).toEqual(['north', 'east', 'west']);
    expect(node.turns).toHaveLength(9);
    const allowedTurns = node.turns.filter((turn) => turn.allowed);
    expect(allowedTurns).toHaveLength(1);
    expect(allowedTurns[0]).toMatchObject({
      incoming: 'east',
      outgoing: 'east',
      kind: 'straight',
      cost: 0,
      allowed: true,
    });
    expect(allowedTurns[0].reason).toBeUndefined();
    for (const turn of node.turns) {
      if (turn.allowed) continue;
      expect(turn.reason).toBe('one-way');
      expect(turn.cost).toBeGreaterThanOrEqual(0);
    }
    expect(junctions.getTurn(center, 'east', 'east')?.allowed).toBe(true);
    expect(junctions.getTurn(center, 'east', 'north')).toMatchObject({
      kind: 'left',
      allowed: false,
      reason: 'one-way',
    });
    expect(junctions.getTurn(center, 'east', 'west')).toMatchObject({
      kind: 'u-turn',
      allowed: false,
      reason: 'one-way',
    });
    expect(junctions.getTurn(center, 'south', 'east')).toMatchObject({
      allowed: false,
      reason: 'one-way',
    });
    expect(junctions.canEnter(center, 'east')).toBe(true);
    expect(junctions.canEnter(center, 'south')).toBe(false);
    expect(junctions.canLeave(center, 'east')).toBe(true);
    expect(junctions.canLeave(center, 'north')).toBe(false);
    expect(junctions.turnCost(center, 'east', 'east')).toBe(0);
    expect(junctions.turnCost(center, 'east', 'north')).toBeNull();

    // Function lookup works the same as a map and may ignore other tiles.
    const lookup = buildJunctionMap(graph, {
      rules: (tileIndex) => (tileIndex === center ? { oneWay: 'west' } : undefined),
    });
    expect(lookup.nodeAt(2, 2)?.oneWay).toBe('west');
    expect(lookup.nodeAt(2, 2)?.allowedOutgoing).toEqual(['west']);
    expect(lookup.nodeAt(2, 1)?.oneWay).toBeNull();

    // Round trip through the one-way tile eastwards is allowed; westwards is blocked.
    const oneWayMap = buildJunctionMap(graph, { rules });
    const east = findJunctionPath(
      graph,
      { x: 0, y: 2 },
      { x: 4, y: 2 },
      { junctions: oneWayMap },
    );
    expect(east).not.toBeNull();
    expect(east!.directions).toEqual(['east', 'east', 'east', 'east']);
    expect(east!.cost).toBe(4);
    expect(east!.breakdown).toEqual({ step: 4, slope: 0, turn: 0, total: 4 });
    expect(east!.turns.every((turn) => turn.allowed)).toBe(true);
    const west = findJunctionPath(
      graph,
      { x: 4, y: 2 },
      { x: 0, y: 2 },
      { junctions: oneWayMap },
    );
    expect(west).toBeNull();

    // A path that needs to enter the one-way tile at all is blocked when starting or
    // ending on the wrong side.
    expect(
      findJunctionPath(graph, { x: 2, y: 0 }, { x: 0, y: 2 }, { junctions: oneWayMap }),
    ).toBeNull();
    expect(
      findJunctionPath(graph, { x: 0, y: 2 }, { x: 2, y: 0 }, { junctions: oneWayMap }),
    ).toBeNull();
    // The junction options shorthand builds the same restricted map.
    expect(
      findJunctionPath(graph, { x: 4, y: 2 }, { x: 0, y: 2 }, {
        junction: { rules },
      }),
    ).toBeNull();
    // Without the one-way rule the same westbound trip is legal.
    const open = findJunctionPath(graph, { x: 4, y: 2 }, { x: 0, y: 2 });
    expect(open).not.toBeNull();
    expect(open!.directions).toEqual(['west', 'west', 'west', 'west']);
    expect(open!.cost).toBe(4);

    // Invalid one-way values and rule lookups are rejected.
    const badRules = new Map<number, TileJunctionRule>([
      [center, { oneWay: 'northwest' as never }],
    ]);
    expect(() => buildJunctionMap(graph, { rules: badRules })).toThrow('one-way');
    expect(() => buildJunctionMap(graph, { rules: [] as never })).toThrow('rules');
  });

  test('pathfinding prefers legal, cheaper turns and avoids blocked U-turns', () => {
    const size = 3;
    const roadTiles: Array<[number, number]> = [];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) roadTiles.push([x, y]);
    }
    const graph = makeGraph(size, roadTiles);
    const junctions = buildJunctionMap(graph);

    // From (0,0) to (2,2): east-east-south-south has one cheap right turn (cost 5);
    // south-south-east-east has one left turn (cost 6). A* picks the cheaper right turn.
    const rightTurnRoute = findJunctionPath(graph, { x: 0, y: 0 }, { x: 2, y: 2 }, {
      junctions,
    });
    expect(rightTurnRoute).not.toBeNull();
    expect(rightTurnRoute!.path.map((tile) => `${tile.x},${tile.y}`)).toEqual([
      '0,0',
      '1,0',
      '2,0',
      '2,1',
      '2,2',
    ]);
    expect(rightTurnRoute!.directions).toEqual(['east', 'east', 'south', 'south']);
    expect(rightTurnRoute!.breakdown).toEqual({ step: 4, slope: 0, turn: 1, total: 5 });
    expect(rightTurnRoute!.cost).toBe(5);
    expect(rightTurnRoute!.turns.map((turn) => [turn.kind, turn.cost, turn.allowed])).toEqual([
      ['straight', 0, true],
      ['right', 1, true],
      ['straight', 0, true],
    ]);
    expect(rightTurnRoute!.turns.every((turn) => turn.allowed)).toBe(true);
    expect(rightTurnRoute!.turns.some((turn) => turn.kind === 'u-turn')).toBe(false);

    // Making left turns free and right turns expensive flips the preferred route.
    const leftTurnRoute = findJunctionPath(graph, { x: 0, y: 0 }, { x: 2, y: 2 }, {
      junction: { leftTurnCost: 0, rightTurnCost: 5 },
    });
    expect(leftTurnRoute).not.toBeNull();
    expect(leftTurnRoute!.path.map((tile) => `${tile.x},${tile.y}`)).toEqual([
      '0,0',
      '0,1',
      '0,2',
      '1,2',
      '2,2',
    ]);
    expect(leftTurnRoute!.directions).toEqual(['south', 'south', 'east', 'east']);
    expect(leftTurnRoute!.breakdown).toEqual({ step: 4, slope: 0, turn: 0, total: 4 });
    expect(leftTurnRoute!.cost).toBe(4);

    // Every intermediate turn on a T-junction route is legal and uses junction costs.
    const { graph: tRoads, size: tSize } = tGraph();
    const tJunctions = buildJunctionMap(tRoads);
    const tRoute = findJunctionPath(tRoads, { x: 2, y: 0 }, { x: 0, y: 2 }, {
      junctions: tJunctions,
    });
    expect(tRoute).not.toBeNull();
    expect(tRoute!.path.map((tile) => `${tile.x},${tile.y}`)).toEqual([
      '2,0',
      '2,1',
      '2,2',
      '1,2',
      '0,2',
    ]);
    // Enters the T center heading south and turns right (west) for cost 1.
    expect(tRoute!.breakdown).toEqual({ step: 4, slope: 0, turn: 1, total: 5 });
    expect(tRoute!.turns.map((turn) => turn.kind)).toEqual(['straight', 'right', 'straight']);
    expect(tRoute!.turns[1]).toMatchObject({
      incoming: 'south',
      outgoing: 'west',
      kind: 'right',
      cost: 1,
      allowed: true,
    });
    // A blocked U-turn turn is never part of a returned route.
    for (let i = 0; i < tRoute!.turns.length; i++) {
      const turn = tRoute!.turns[i];
      expect(turn.allowed).toBe(true);
      expect(turn.reason).toBeUndefined();
      expect(
        tJunctions.canTurn(
          tRoute!.path[i + 1].y * tSize + tRoute!.path[i + 1].x,
          turn.incoming,
          turn.outgoing,
        ),
      ).toBe(true);
    }

    // Dead-end U-turn behaves as a legal expensive turn in the map, while through tiles
    // keep it blocked; the pathfinder never needs or uses a blocked U-turn.
    const deadEnd = findJunctionPath(
      makeGraph(4, [
        [0, 0],
        [1, 0],
        [2, 0],
      ]),
      { x: 2, y: 0 },
      { x: 0, y: 0 },
    );
    expect(deadEnd).not.toBeNull();
    expect(deadEnd!.cost).toBe(2);
    expect(deadEnd!.turns).toHaveLength(1);
    expect(deadEnd!.turns[0]).toMatchObject({ kind: 'straight', cost: 0, allowed: true });
  });

  test('respects hill power, ramp slope costs, no-path cases and invalid options', () => {
    const size = 4;
    const heights = new Array<number>(size * size).fill(1);
    heights[index(size, 1, 1)] = 2;
    heights[index(size, 2, 1)] = 2;
    const graph = makeGraph(
      size,
      [
        [0, 1],
        [1, 1],
        [2, 1],
      ],
      heights,
    );
    const from = { x: 0, y: 1 };
    const to = { x: 2, y: 1 };
    const route = findJunctionPath(graph, from, to);
    expect(route).not.toBeNull();
    expect(route!.path.map((tile) => `${tile.x},${tile.y}`)).toEqual(['0,1', '1,1', '2,1']);
    // First edge is a grade 1 ramp (cost 2), second edge flat (cost 1); straight turns free.
    expect(route!.edges.map((edge) => edge.cost)).toEqual([2, 1]);
    expect(route!.breakdown).toEqual({ step: 2, slope: 1, turn: 0, total: 3 });
    expect(route!.cost).toBe(3);
    expect(route!.turns).toHaveLength(1);
    expect(route!.turns[0]).toMatchObject({ kind: 'straight', cost: 0, allowed: true });
    expect(findJunctionPath(graph, from, to, { hillPower: 1 })!.cost).toBe(3);
    expect(findJunctionPath(graph, from, to, { hillPower: 0 })).toBeNull();

    // Same tile, bad coordinates, off-road tiles and disconnected roads return null (or 0 cost).
    const stay = findJunctionPath(graph, from, from);
    expect(stay).not.toBeNull();
    expect(stay!.cost).toBe(0);
    expect(stay!.path).toHaveLength(1);
    expect(stay!.breakdown).toEqual({ step: 0, slope: 0, turn: 0, total: 0 });
    expect(findJunctionPath(graph, { x: 3, y: 3 }, { x: 3, y: 3 })).toBeNull();
    expect(findJunctionPath(graph, { x: -1, y: 1 }, to)).toBeNull();
    expect(findJunctionPath(graph, { x: 0, y: 1 }, { x: 4, y: 1 })).toBeNull();
    expect(findJunctionPath(graph, { x: 0.5, y: 1 }, to)).toBeNull();
    expect(findJunctionPath(graph, null as never, to)).toBeNull();
    const disconnected = makeGraph(size, [
      [0, 1],
      [1, 1],
      [3, 3],
    ]);
    expect(findJunctionPath(disconnected, { x: 0, y: 1 }, { x: 3, y: 3 })).toBeNull();

    // Custom costs normalize negative and non-finite values.
    const custom = buildJunctionMap(crossGraph().graph, {
      leftTurnCost: -5,
      rightTurnCost: Number.NaN,
      straightCost: 0.5,
      uTurnCost: 7,
    });
    const center = custom.nodeAt(2, 2)!;
    expect(center.turns.find((turn) => turn.kind === 'straight')?.cost).toBe(0.5);
    expect(center.turns.find((turn) => turn.kind === 'right')?.cost).toBe(1);
    expect(center.turns.find((turn) => turn.kind === 'left')?.cost).toBe(0);
    expect(center.turns.find((turn) => turn.kind === 'u-turn')?.cost).toBe(7);
    expect(center.turns.find((turn) => turn.kind === 'u-turn')?.allowed).toBe(false);

    // Bad graph/options are rejected.
    expect(() => buildJunctionMap(null as never)).toThrow('road graph');
    expect(() =>
      buildJunctionMap(graph, { rules: 'nope' as never }),
    ).toThrow('rules');
  });
});
