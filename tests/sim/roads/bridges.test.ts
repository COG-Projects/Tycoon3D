import { describe, expect, test } from 'bun:test';
import { createRoadGraph, ROAD_GRAPH_RULES } from '../../../src/sim/roads/graph';
import {
  BRIDGE_RULES,
  bridgeAxis,
  bridgeCost,
  bridgeGapTiles,
  bridgeSpanTiles,
  buildBridge,
  bulldozeBridgeAt,
  canPlaceBridge,
  checkBridge,
  findBridgePath,
  findRoadPath,
  getBridgeAt,
  isBridgeDeckTile,
  isBridgeState,
  listBridges,
  removeBridge,
  removeBridgeAtTile,
  sanitizeBridgeState,
  type BridgeState,
} from '../../../src/sim/roads/bridges';
import type { GameState } from '../../../src/sim/types';
import { TILE_SIZE } from '../../../src/render/constants';
import { tileCenterX, tileCenterZ, tileTopY } from '../../../src/render/coords';
import {
  BRIDGE_ROAD_STYLE,
  createBridgeRoadMeshes,
  disposeBridgeRoadMeshes,
  getBridgeRenderSpans,
} from '../../../src/render/models/road/bridges';

interface MapOptions {
  size?: number;
  fill?: number;
  heights?: ReadonlyArray<readonly [number, number, number]>;
  roads?: ReadonlyArray<readonly [number, number]>;
  money?: number;
  nextId?: number;
  bridges?: BridgeState;
}

function makeState(options: MapOptions = {}): GameState {
  const size = options.size ?? 9;
  const fill = options.fill ?? 1;
  const heights = new Array<number>(size * size).fill(fill);
  const roads = new Array<boolean>(size * size).fill(false);
  for (const [x, y, height] of options.heights ?? []) heights[y * size + x] = height;
  for (const [x, y] of options.roads ?? []) roads[y * size + x] = true;
  const state = {
    mapSize: size,
    heights,
    roads,
    money: options.money ?? 10_000,
    buildSpend: 0,
    nextId: options.nextId ?? 1,
  } as unknown as GameState;
  if (options.bridges) state.bridges = options.bridges;
  return state;
}

// 9 x 9 map: a water channel at x = 3..5 on row 4, road ends at (2,4) and (6,4).
function waterCrossingState(money = 10_000): GameState {
  return makeState({
    size: 9,
    fill: 1,
    heights: [
      [3, 4, 0],
      [4, 4, 0],
      [5, 4, 0],
    ],
    roads: [
      [2, 4],
      [6, 4],
    ],
    money,
    nextId: 7,
  });
}

function graphOf(state: GameState) {
  const host = { state, graphVersion: 0 };
  return { host, graph: createRoadGraph(host) };
}

const ROW4: ReadonlyArray<readonly [number, number]> = [
  [0, 4],
  [1, 4],
  [2, 4],
  [6, 4],
  [7, 4],
];

// 9 x 9 map with a road line on row 4, a water channel at x = 3..5 and a one-level
// ramp at (0,4) height 2 down to (1,4) height 1.
function pathState(money = 10_000): GameState {
  return makeState({
    size: 9,
    fill: 1,
    heights: [
      [0, 4, 2],
      [3, 4, 0],
      [4, 4, 0],
      [5, 4, 0],
    ],
    roads: ROW4 as ReadonlyArray<readonly [number, number]>,
    money,
    nextId: 1,
  });
}

describe('RD-003 bridges', () => {
  test('checkBridge enforces span, grade, terrain, road and overlap rules', () => {
    expect(BRIDGE_RULES.maxSpan).toBe(8);
    expect(BRIDGE_RULES.maxLowGroundHeight).toBe(1);
    expect(BRIDGE_RULES.minClearance).toBe(1);
    expect(bridgeCost(0)).toBe(BRIDGE_RULES.baseCost);
    expect(bridgeCost(3)).toBe(BRIDGE_RULES.baseCost + BRIDGE_RULES.costPerTile * 3);
    expect(bridgeCost(-5)).toBe(BRIDGE_RULES.baseCost);
    expect(bridgeCost(Number.NaN)).toBe(BRIDGE_RULES.baseCost);

    expect(bridgeAxis({ x: 2, y: 4 }, { x: 6, y: 4 })).toBe('horizontal');
    expect(bridgeAxis({ x: 4, y: 2 }, { x: 4, y: 6 })).toBe('vertical');
    expect(bridgeAxis({ x: 2, y: 4 }, { x: 6, y: 5 })).toBeNull();
    expect(bridgeAxis({ x: 2, y: 4 }, { x: 2, y: 4 })).toBeNull();
    expect(bridgeSpanTiles({ x: 2, y: 4 }, { x: 5, y: 4 })).toEqual([
      { x: 2, y: 4 },
      { x: 3, y: 4 },
      { x: 4, y: 4 },
      { x: 5, y: 4 },
    ]);
    expect(bridgeGapTiles({ x: 2, y: 4 }, { x: 5, y: 4 })).toEqual([
      { x: 3, y: 4 },
      { x: 4, y: 4 },
    ]);
    expect(bridgeGapTiles({ x: 2, y: 4 }, { x: 3, y: 4 })).toEqual([]);

    // Water crossing: accepted.
    const state = waterCrossingState();
    const ok = checkBridge(state, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(ok.ok).toBe(true);
    expect(ok.axis).toBe('horizontal');
    expect(ok.length).toBe(3);
    expect(ok.deckHeight).toBe(1);
    expect(ok.cost).toBe(150 + 60 * 3);
    expect(ok.gapTiles).toEqual([
      { x: 3, y: 4 },
      { x: 4, y: 4 },
      { x: 5, y: 4 },
    ]);
    expect(Object.isFrozen(ok)).toBe(true);
    expect(canPlaceBridge(state, { x: 2, y: 4 }, { x: 6, y: 4 })).toBe(true);
    // Reversed ends are the same valid span.
    const reversed = checkBridge(state, { x: 6, y: 4 }, { x: 2, y: 4 });
    expect(reversed.ok).toBe(true);
    expect(reversed.gapTiles).toEqual([
      { x: 5, y: 4 },
      { x: 4, y: 4 },
      { x: 3, y: 4 },
    ]);

    // Vertical water crossing.
    const verticalState = makeState({
      size: 9,
      fill: 1,
      heights: [
        [4, 3, 0],
        [4, 4, 0],
        [4, 5, 0],
      ],
      roads: [
        [4, 2],
        [4, 6],
      ],
    });
    const vertical = checkBridge(verticalState, { x: 4, y: 2 }, { x: 4, y: 6 });
    expect(vertical.ok).toBe(true);
    expect(vertical.axis).toBe('vertical');
    expect(vertical.length).toBe(3);

    // Low ground below a higher deck: accepted when the deck clears it.
    const lowGround = makeState({
      size: 9,
      fill: 2,
      heights: [
        [3, 4, 1],
        [4, 4, 0],
        [5, 4, 1],
      ],
      roads: [
        [2, 4],
        [6, 4],
      ],
    });
    const overLow = checkBridge(lowGround, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(overLow.ok).toBe(true);
    expect(overLow.deckHeight).toBe(2);
    expect(overLow.length).toBe(3);

    // Geometry errors.
    expect(checkBridge(state, { x: 2, y: 4 }, { x: 6, y: 5 }).error).toContain('straight line');
    expect(checkBridge(state, { x: 2, y: 4 }, { x: 2, y: 4 }).error).toContain('straight line');
    expect(checkBridge(state, { x: 2, y: 4 }, { x: 3, y: 4 }).error).toContain('at least 2 tiles');
    expect(checkBridge(state, { x: -1, y: 4 }, { x: 6, y: 4 }).error).toContain('on the map');
    expect(checkBridge(state, { x: 2, y: 4 }, { x: 9, y: 4 }).error).toContain('on the map');
    expect(checkBridge(state, { x: 1, y: 4 }, { x: 6, y: 4 }).error).toBe('Bridge ends need a road.');
    expect(checkBridge(state, { x: 2, y: 4 }, { x: 7, y: 4 }).error).toBe('Bridge ends need a road.');

    // Water endpoint.
    const waterEnd = makeState({
      size: 9,
      fill: 0,
      heights: [[2, 4, 1]],
      roads: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(checkBridge(waterEnd, { x: 2, y: 4 }, { x: 6, y: 4 }).error).toBe(
      'Bridge ends must be on land.',
    );

    // End height difference above the grade limit.
    const steepEnds = makeState({
      size: 9,
      fill: 1,
      heights: [
        [2, 4, 3],
        [3, 4, 0],
        [4, 4, 0],
      ],
      roads: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(checkBridge(steepEnds, { x: 2, y: 4 }, { x: 6, y: 4 }).error).toBe(
      'Bridge ends are too far apart in height.',
    );
    // One height level difference is within the grade limit.
    const rampEnds = makeState({
      size: 9,
      fill: 1,
      heights: [
        [2, 4, 2],
        [3, 4, 0],
        [4, 4, 0],
        [5, 4, 0],
      ],
      roads: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(checkBridge(rampEnds, { x: 2, y: 4 }, { x: 6, y: 4 }).ok).toBe(true);

    // High ground in the gap.
    const highGap = makeState({
      size: 9,
      fill: 1,
      heights: [
        [3, 4, 0],
        [4, 4, 2],
        [5, 4, 0],
      ],
      roads: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(checkBridge(highGap, { x: 2, y: 4 }, { x: 6, y: 4 }).error).toBe(
      'Bridge can only cross water or low ground.',
    );

    // Low ground at the same height as the deck has no clearance.
    const noClearance = makeState({
      size: 9,
      fill: 1,
      heights: [
        [3, 4, 1],
        [4, 4, 0],
        [5, 4, 0],
      ],
      roads: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(checkBridge(noClearance, { x: 2, y: 4 }, { x: 6, y: 4 }).error).toBe(
      'Bridge must clear the ground below.',
    );

    // Road already in the gap.
    const gapRoad = makeState({
      size: 9,
      fill: 1,
      heights: [
        [3, 4, 0],
        [4, 4, 0],
        [5, 4, 0],
      ],
      roads: [
        [2, 4],
        [4, 4],
        [6, 4],
      ],
    });
    expect(checkBridge(gapRoad, { x: 2, y: 4 }, { x: 6, y: 4 }).error).toBe(
      'Bridge gap tile already has a road.',
    );

    // Span too long: gap 9 > maxSpan 8; gap 8 is accepted.
    const longState = makeState({
      size: 13,
      fill: 1,
      heights: [
        ...Array.from({ length: 8 }, (_, i) => [i + 2, 4, 0] as const),
        ...Array.from({ length: 9 }, (_, i) => [i + 2, 8, 0] as const),
      ],
      roads: [
        [1, 4],
        [10, 4],
        [1, 8],
        [11, 8],
      ],
    });
    expect(checkBridge(longState, { x: 1, y: 8 }, { x: 11, y: 8 }).error).toBe(
      `Bridge span is too long (max ${BRIDGE_RULES.maxSpan} tiles).`,
    );
    expect(checkBridge(longState, { x: 1, y: 4 }, { x: 10, y: 4 }).ok).toBe(true);
    expect(checkBridge(longState, { x: 1, y: 4 }, { x: 10, y: 4 }).length).toBe(8);

    // Overlap with an existing bridge.
    expect(buildBridge(state, { x: 2, y: 4 }, { x: 6, y: 4 }).ok).toBe(true);
    expect(checkBridge(state, { x: 6, y: 4 }, { x: 2, y: 4 }).error).toBe(
      'Bridge overlaps an existing bridge.',
    );
    expect(checkBridge(null as unknown as GameState, { x: 2, y: 4 }, { x: 6, y: 4 }).ok).toBe(false);
  });

  test('buildBridge charges cost, stores stable ids and round-trips bridge state', () => {
    const state = waterCrossingState(1000);
    const before = JSON.stringify({ money: state.money, buildSpend: state.buildSpend });
    expect(before).toBe('{"money":1000,"buildSpend":0}');

    const built = buildBridge(state, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(built.ok).toBe(true);
    expect(built.cost).toBe(330);
    expect(built.error).toBeUndefined();
    expect(built.bridge).toEqual({
      id: 7,
      axis: 'horizontal',
      from: { x: 2, y: 4 },
      to: { x: 6, y: 4 },
      length: 3,
      deckHeight: 1,
      cost: 330,
    });
    expect(Object.isFrozen(built)).toBe(true);
    expect(state.money).toBe(670);
    expect(state.buildSpend).toBe(330);
    expect(state.nextId).toBe(8);
    expect(state.bridges).toEqual({
      version: 1,
      nextId: 8,
      bridges: [
        {
          id: 7,
          axis: 'horizontal',
          from: { x: 2, y: 4 },
          to: { x: 6, y: 4 },
          length: 3,
          deckHeight: 1,
          cost: 330,
        },
      ],
    });

    const listed = listBridges(state);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.id).toBe(7);
    expect(Object.isFrozen(listed)).toBe(true);
    expect(Object.isFrozen(listed[0])).toBe(true);
    expect(getBridgeAt(state, 4, 4)?.id).toBe(7);
    expect(getBridgeAt(state, 2, 4)?.id).toBe(7);
    expect(getBridgeAt(state, 6, 4)?.id).toBe(7);
    expect(getBridgeAt(state, 0, 0)).toBeNull();
    expect(getBridgeAt(state, Number.NaN, 4)).toBeNull();
    expect(isBridgeDeckTile(state, 4, 4)).toBe(true);
    expect(isBridgeDeckTile(state, 2, 4)).toBe(false);
    expect(isBridgeDeckTile(null, 4, 4)).toBe(false);

    // Overlapping and too-expensive builds leave state unchanged.
    const moneyBefore = state.money;
    const overlap = buildBridge(state, { x: 6, y: 4 }, { x: 2, y: 4 });
    expect(overlap.ok).toBe(false);
    expect(overlap.error).toBe('Bridge overlaps an existing bridge.');
    expect(state.money).toBe(moneyBefore);
    expect(listBridges(state)).toHaveLength(1);

    const poor = waterCrossingState(100);
    const noMoney = buildBridge(poor, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(noMoney.ok).toBe(false);
    expect(noMoney.error).toBe('Not enough money.');
    expect(poor.money).toBe(100);
    expect(poor.buildSpend).toBe(0);
    expect(poor.nextId).toBe(7);
    expect(poor.bridges).toBeUndefined();

    // Two disjoint bridges get distinct stable ids in id order.
    const two = makeState({
      size: 11,
      fill: 1,
      heights: [
        [3, 2, 0],
        [4, 2, 0],
        [5, 2, 0],
        [3, 8, 0],
        [4, 8, 0],
        [5, 8, 0],
      ],
      roads: [
        [2, 2],
        [6, 2],
        [2, 8],
        [6, 8],
      ],
      money: 5000,
      nextId: 20,
    });
    const first = buildBridge(two, { x: 2, y: 8 }, { x: 6, y: 8 });
    const second = buildBridge(two, { x: 2, y: 2 }, { x: 6, y: 2 });
    expect(first.bridge?.id).toBe(20);
    expect(second.bridge?.id).toBe(21);
    expect(two.nextId).toBe(22);
    expect(two.money).toBe(5000 - 660);
    expect(listBridges(two).map((span) => span.id)).toEqual([20, 21]);
    expect(getBridgeAt(two, 4, 2)?.id).toBe(21);
    expect(getBridgeAt(two, 4, 8)?.id).toBe(20);

    // JSON save round-trip keeps the spans.
    const saved = JSON.parse(JSON.stringify(two)) as GameState;
    expect(isBridgeState(saved.bridges, 11)).toBe(true);
    const clean = sanitizeBridgeState(saved.bridges, 11, saved.heights, saved.roads);
    expect(clean?.bridges.map((span) => span.id)).toEqual([20, 21]);
    expect(clean?.bridges[0]).toEqual(listBridges(two)[0]!);
    expect(listBridges(saved).map((span) => span.id)).toEqual([20, 21]);
  });

  test('sanitizeBridgeState rejects bad shapes and drops invalid spans with terrain', () => {
    expect(sanitizeBridgeState(null)).toBeNull();
    expect(sanitizeBridgeState({ version: 2, nextId: 1, bridges: [] })).toBeNull();
    expect(sanitizeBridgeState({ version: 1, nextId: 1, bridges: 'x' })).toBeNull();
    expect(isBridgeState({ version: 1, nextId: 1, bridges: [] })).toBe(true);
    expect(isBridgeState({ version: 1, nextId: 1, bridges: [] }, 9)).toBe(true);

    const valid = {
      version: 1,
      nextId: 5,
      bridges: [
        {
          id: 3,
          axis: 'horizontal',
          from: { x: 2, y: 4 },
          to: { x: 6, y: 4 },
          length: 3,
          deckHeight: 1,
          cost: 330,
        },
      ],
    };
    expect(isBridgeState(valid, 9)).toBe(true);
    expect(isBridgeState(valid, 5)).toBe(false);

    const dirty = {
      version: 1,
      nextId: 1,
      bridges: [
        { id: 'x', axis: 'horizontal', from: { x: 2, y: 4 }, to: { x: 6, y: 4 }, length: 3, deckHeight: 1, cost: 330 },
        { id: 1, axis: 'horizontal', from: { x: 2, y: 4 }, to: { x: 6, y: 5 }, length: 3, deckHeight: 1, cost: 330 },
        { id: 2, axis: 'horizontal', from: { x: 2, y: 4 }, to: { x: 3, y: 4 }, length: 0, deckHeight: 1, cost: 330 },
        { id: 3, axis: 'horizontal', from: { x: 2, y: 4 }, to: { x: 6, y: 4 }, length: 99, deckHeight: 1, cost: 330 },
        { id: 4, axis: 'horizontal', from: { x: 2, y: 4 }, to: { x: 6, y: 4 }, length: 3, deckHeight: 1, cost: 330 },
        { id: 4, axis: 'horizontal', from: { x: 2, y: 4 }, to: { x: 6, y: 4 }, length: 3, deckHeight: 1, cost: 330 },
        'junk',
      ],
    };
    const cleaned = sanitizeBridgeState(dirty, 9);
    expect(cleaned?.bridges.map((span) => span.id)).toEqual([4]);
    expect(cleaned?.nextId).toBe(5);

    // With terrain, spans on missing roads or over high ground are dropped.
    const noRoadCtx = sanitizeBridgeState(valid, 9, new Array(81).fill(1), new Array(81).fill(false));
    expect(noRoadCtx?.bridges).toHaveLength(0);
    const highCtx = makeState({ size: 9, fill: 2, roads: [[2, 4], [6, 4], [1, 4], [7, 4]] });
    const badTerrain = sanitizeBridgeState(valid, 9, highCtx.heights, highCtx.roads);
    expect(badTerrain?.bridges).toHaveLength(0);
  });

  test('findBridgePath routes trucks over the deck, across ramps and within hill power', () => {
    const state = pathState();
    const { graph } = graphOf(state);
    // No bridge yet: the road ends are disconnected.
    expect(findRoadPath(graph, { x: 1, y: 4 }, { x: 7, y: 4 })).toBeNull();
    const noBridge = findBridgePath(graph, { x: 1, y: 4 }, { x: 7, y: 4 });
    expect(noBridge).toBeNull();

    const built = buildBridge(state, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(built.ok).toBe(true);
    const bridgeId = built.bridge!.id;

    // The road grid itself is unchanged by the bridge.
    expect(state.roads[4 * 9 + 4]).toBe(false);
    expect(findRoadPath(graph, { x: 1, y: 4 }, { x: 7, y: 4 })).toBeNull();

    const path = findBridgePath(graph, { x: 1, y: 4 }, { x: 7, y: 4 }, { state });
    expect(path).not.toBeNull();
    expect(path!.path).toEqual([
      { x: 1, y: 4 },
      { x: 2, y: 4 },
      { x: 3, y: 4 },
      { x: 4, y: 4 },
      { x: 5, y: 4 },
      { x: 6, y: 4 },
      { x: 7, y: 4 },
    ]);
    expect(path!.bridges).toEqual([bridgeId]);
    expect(path!.bridgeTiles).toEqual([
      { x: 3, y: 4 },
      { x: 4, y: 4 },
      { x: 5, y: 4 },
    ]);
    expect(path!.edges).toHaveLength(6);
    expect(path!.edges.map((edge) => edge.direction)).toEqual([
      'east',
      'east',
      'east',
      'east',
      'east',
      'east',
    ]);
    // 2 road steps (cost 1 each) + 4 bridge deck steps (cost 1 + 2 extra each).
    const base = ROAD_GRAPH_RULES.baseEdgeCost;
    const deckEdgeCost = base + BRIDGE_RULES.deckExtraCostPerTile;
    expect(path!.cost).toBe(2 * base + 4 * deckEdgeCost);
    expect(path!.breakdown).toEqual({
      step: 6 * base,
      slope: 4 * BRIDGE_RULES.deckExtraCostPerTile,
      turn: 0,
      total: 2 * base + 4 * deckEdgeCost,
    });
    expect(Object.isFrozen(path)).toBe(true);
    expect(Object.isFrozen(path!.bridges)).toBe(true);

    // Reverse direction is symmetric and lists the deck tiles in reverse order.
    const back = findBridgePath(graph, { x: 7, y: 4 }, { x: 1, y: 4 }, { state });
    expect(back).not.toBeNull();
    expect(back!.path.map((tile) => tile.x)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(back!.bridges).toEqual([bridgeId]);
    expect(back!.bridgeTiles).toEqual([
      { x: 5, y: 4 },
      { x: 4, y: 4 },
      { x: 3, y: 4 },
    ]);
    expect(back!.cost).toBe(path!.cost);
    expect(back!.directions).toEqual(['west', 'west', 'west', 'west', 'west', 'west']);

    // Direct endpoint-to-endpoint path: 4 deck steps only.
    const direct = findBridgePath(graph, { x: 2, y: 4 }, { x: 6, y: 4 }, { state });
    expect(direct!.path).toEqual([
      { x: 2, y: 4 },
      { x: 3, y: 4 },
      { x: 4, y: 4 },
      { x: 5, y: 4 },
      { x: 6, y: 4 },
    ]);
    expect(direct!.cost).toBe(4 * deckEdgeCost);
    expect(direct!.bridges).toEqual([bridgeId]);

    // Hill power: the ramp at (0,4) height 2 -> (1,4) height 1 is downhill going east
    // and uphill going west.
    const downhill = findBridgePath(
      graph,
      { x: 0, y: 4 },
      { x: 6, y: 4 },
      { state, hillPower: 0 },
    );
    expect(downhill).not.toBeNull();
    expect(downhill!.path[0]).toEqual({ x: 0, y: 4 });
    expect(downhill!.path[downhill!.path.length - 1]).toEqual({ x: 6, y: 4 });
    expect(downhill!.bridges).toEqual([bridgeId]);
    expect(downhill!.breakdown.slope).toBeGreaterThan(4 * BRIDGE_RULES.deckExtraCostPerTile);

    const uphillBlocked = findBridgePath(
      graph,
      { x: 6, y: 4 },
      { x: 0, y: 4 },
      { state, hillPower: 0 },
    );
    expect(uphillBlocked).toBeNull();
    const uphillAllowed = findBridgePath(
      graph,
      { x: 6, y: 4 },
      { x: 0, y: 4 },
      { state, hillPower: 1 },
    );
    expect(uphillAllowed).not.toBeNull();
    expect(uphillAllowed!.bridges).toEqual([bridgeId]);

    // Invalid spans in the options are ignored safely.
    const badBridges = {
      version: 1,
      nextId: 2,
      bridges: [
        {
          id: 1,
          axis: 'horizontal',
          from: { x: 1, y: 4 },
          to: { x: 5, y: 4 },
          length: 3,
          deckHeight: 1,
          cost: 330,
        },
      ],
    };
    expect(findBridgePath(graph, { x: 1, y: 4 }, { x: 7, y: 4 }, { bridges: badBridges })).toBeNull();
    expect(
      findBridgePath(graph, { x: 1, y: 4 }, { x: 7, y: 4 }, { bridges: 'nonsense' }),
    ).toBeNull();
    // Path without a bridge (same component) returns empty bridge lists.
    const local = findBridgePath(graph, { x: 1, y: 4 }, { x: 2, y: 4 }, { state });
    expect(local!.path).toEqual([
      { x: 1, y: 4 },
      { x: 2, y: 4 },
    ]);
    expect(local!.bridges).toEqual([]);
    expect(local!.bridgeTiles).toEqual([]);
  });

  test('bulldozing a bridge removes the span, bumps graph version and keeps roads safe', () => {
    const state = pathState();
    const { host, graph } = graphOf(state);
    const built = buildBridge(state, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(built.ok).toBe(true);
    const bridgeId = built.bridge!.id;
    expect(findBridgePath(graph, { x: 1, y: 4 }, { x: 6, y: 4 }, { state })).not.toBeNull();

    // Bulldoze a deck tile: the whole span goes, the graph version bumps.
    const versionHost = { graphVersion: 4 };
    const removed = removeBridgeAtTile(state, 4, 4, versionHost);
    expect(removed).toEqual({ ok: true, removed: [bridgeId] });
    expect(versionHost.graphVersion).toBe(5);
    expect(state.bridges?.bridges).toEqual([]);
    expect(listBridges(state)).toHaveLength(0);
    expect(isBridgeDeckTile(state, 4, 4)).toBe(false);
    expect(getBridgeAt(state, 4, 4)).toBeNull();
    // The road ends and the road grid stay intact.
    expect(state.roads[4 * 9 + 2]).toBe(true);
    expect(state.roads[4 * 9 + 6]).toBe(true);
    expect(state.roads[4 * 9 + 4]).toBe(false);
    expect(findBridgePath(graph, { x: 1, y: 4 }, { x: 6, y: 4 }, { state })).toBeNull();
    // Rebuilding the road graph from the state gives the same safe result.
    const rebuilt = graphOf(state).graph;
    expect(findBridgePath(rebuilt, { x: 1, y: 4 }, { x: 6, y: 4 }, { state })).toBeNull();
    expect(findRoadPath(rebuilt, { x: 1, y: 4 }, { x: 2, y: 4 })).not.toBeNull();

    // Second bulldoze on an empty tile is a safe no-op.
    const noop = removeBridgeAtTile(state, 4, 4, versionHost);
    expect(noop).toEqual({ ok: true, removed: [] });
    expect(versionHost.graphVersion).toBe(5);
    expect(removeBridgeAtTile(state, -1, 0).ok).toBe(true);
    expect(removeBridgeAtTile(state, 99, 0).ok).toBe(true);
    expect(removeBridgeAtTile(state, 1.5, 0).ok).toBe(false);
    expect(removeBridgeAtTile(state, 0, 0, host).ok).toBe(true);

    // Bulldozing an endpoint road tile removes its attached bridge too.
    const second = buildBridge(state, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(second.ok).toBe(true);
    expect(second.bridge!.id).toBe(bridgeId + 1);
    const byEnd = bulldozeBridgeAt(state, 2, 4, versionHost);
    expect(byEnd).toEqual({ ok: true, removed: [second.bridge!.id] });
    expect(versionHost.graphVersion).toBe(6);
    expect(listBridges(state)).toHaveLength(0);
    expect(findBridgePath(graph, { x: 1, y: 4 }, { x: 6, y: 4 }, { state })).toBeNull();

    // Remove by id also works; unknown ids are a safe no-op.
    const third = buildBridge(state, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(removeBridge(state, 999).removed).toEqual([]);
    const byId = removeBridge(state, third.bridge!.id, versionHost);
    expect(byId).toEqual({ ok: true, removed: [third.bridge!.id] });
    expect(versionHost.graphVersion).toBe(7);
    expect(removeBridge(state, 1.5).ok).toBe(false);
    expect(listBridges(state)).toHaveLength(0);
    expect(findBridgePath(graph, { x: 1, y: 4 }, { x: 6, y: 4 }, { state })).toBeNull();

    // Two bridges: removing one leaves the other usable.
    const two = makeState({
      size: 11,
      fill: 1,
      heights: [
        [3, 2, 0],
        [4, 2, 0],
        [5, 2, 0],
        [3, 8, 0],
        [4, 8, 0],
        [5, 8, 0],
      ],
      roads: [
        [2, 2],
        [6, 2],
        [2, 8],
        [6, 8],
      ],
      money: 5000,
    });
    const first = buildBridge(two, { x: 2, y: 2 }, { x: 6, y: 2 });
    const last = buildBridge(two, { x: 2, y: 8 }, { x: 6, y: 8 });
    const twoGraph = graphOf(two).graph;
    expect(findBridgePath(twoGraph, { x: 2, y: 2 }, { x: 6, y: 2 }, { state: two })?.bridges).toEqual([
      first.bridge!.id,
    ]);
    expect(findBridgePath(twoGraph, { x: 2, y: 8 }, { x: 6, y: 8 }, { state: two })?.bridges).toEqual([
      last.bridge!.id,
    ]);
    removeBridgeAtTile(two, 4, 2);
    expect(findBridgePath(twoGraph, { x: 2, y: 2 }, { x: 6, y: 2 }, { state: two })).toBeNull();
    expect(findBridgePath(twoGraph, { x: 2, y: 8 }, { x: 6, y: 8 }, { state: two })?.bridges).toEqual([
      last.bridge!.id,
    ]);
    expect(listBridges(two).map((span) => span.id)).toEqual([last.bridge!.id]);
  });

  test('bridge render layout and meshes follow spans and clean up safely', () => {
    const state = waterCrossingState();
    const { graph } = graphOf(state);
    const built = buildBridge(state, { x: 2, y: 4 }, { x: 6, y: 4 });
    const bridgeId = built.bridge!.id;

    const spans = getBridgeRenderSpans(state);
    expect(spans).toHaveLength(1);
    expect(Object.isFrozen(spans)).toBe(true);
    expect(Object.isFrozen(spans[0])).toBe(true);
    const span = spans[0]!;
    expect(span.bridgeId).toBe(bridgeId);
    expect(span.axis).toBe('horizontal');
    expect(span.from).toEqual({ x: 2, y: 4 });
    expect(span.to).toEqual({ x: 6, y: 4 });
    expect(span.tiles).toEqual([
      { x: 3, y: 4 },
      { x: 4, y: 4 },
      { x: 5, y: 4 },
    ]);
    expect(span.length).toBe(3);
    expect(span.deckHeight).toBe(1);
    expect(span.deckY).toBeCloseTo(tileTopY(1) + BRIDGE_ROAD_STYLE.lift, 10);
    expect(span.startX).toBeCloseTo(tileCenterX(2, 9), 10);
    expect(span.endX).toBeCloseTo(tileCenterX(6, 9), 10);
    expect(span.centerX).toBeCloseTo(tileCenterX(4, 9), 10);
    expect(span.centerZ).toBeCloseTo(tileCenterZ(4, 9), 10);
    expect(span.startZ).toBeCloseTo(tileCenterZ(4, 9), 10);
    expect(span.rotationY).toBe(0);
    expect(span.worldLength).toBeCloseTo(3 * TILE_SIZE, 10);

    // Vertical bridge: rotated a quarter turn around Y.
    const verticalState = makeState({
      size: 9,
      fill: 1,
      heights: [
        [4, 3, 0],
        [4, 4, 0],
        [4, 5, 0],
      ],
      roads: [
        [4, 2],
        [4, 6],
      ],
    });
    expect(buildBridge(verticalState, { x: 4, y: 2 }, { x: 4, y: 6 }).ok).toBe(true);
    const vertical = getBridgeRenderSpans(verticalState);
    expect(vertical).toHaveLength(1);
    expect(vertical[0]!.axis).toBe('vertical');
    expect(vertical[0]!.rotationY).toBeCloseTo(Math.PI / 2, 10);
    expect(vertical[0]!.centerX).toBeCloseTo(tileCenterX(4, 9), 10);
    expect(vertical[0]!.centerZ).toBeCloseTo(tileCenterZ(4, 9), 10);
    expect(vertical[0]!.deckY).toBeCloseTo(tileTopY(1) + BRIDGE_ROAD_STYLE.lift, 10);

    // Empty and invalid states give no layout and no mesh group.
    expect(getBridgeRenderSpans(pathState())).toEqual([]);
    expect(getBridgeRenderSpans(null as unknown as typeof state)).toEqual([]);
    expect(
      getBridgeRenderSpans({ ...state, heights: [] } as unknown as typeof state),
    ).toEqual([]);
    expect(createBridgeRoadMeshes(pathState())).toBeNull();
    expect(createBridgeRoadMeshes(null as unknown as typeof state)).toBeNull();
    disposeBridgeRoadMeshes(null);
    disposeBridgeRoadMeshes(undefined);

    // Mesh group: deck, side, two rails and one pier per gap tile.
    const before = JSON.stringify(state.bridges);
    const group = createBridgeRoadMeshes(state);
    expect(group).not.toBeNull();
    expect(JSON.stringify(state.bridges)).toBe(before);
    expect(group!.name).toBe('bridge-road-models');
    expect(group!.children).toHaveLength(1);
    expect(group!.userData).toEqual({
      spanCount: 1,
      deckTileCount: 3,
      bridgeIds: [bridgeId],
    });
    expect(Object.isFrozen(group!.userData)).toBe(true);
    const spanGroup = group!.children[0]!;
    expect(spanGroup.name).toBe(`bridge-span-${bridgeId}`);
    expect(spanGroup.position.x).toBeCloseTo(span.centerX, 10);
    expect(spanGroup.position.z).toBeCloseTo(span.centerZ, 10);
    expect(spanGroup.rotation.y).toBe(0);
    expect(spanGroup.userData).toEqual({
      bridgeId,
      axis: 'horizontal',
      length: 3,
      deckTiles: 3,
      deckHeight: 1,
    });
    const names = spanGroup.children.map((child) => child.name).sort();
    expect(names).toEqual([
      'bridge-deck',
      'bridge-pier',
      'bridge-pier',
      'bridge-pier',
      'bridge-rail',
      'bridge-rail',
      'bridge-side',
    ]);
    const deck = spanGroup.children.find((child) => child.name === 'bridge-deck') as {
      position: { y: number };
      geometry: { parameters: { width: number; height: number; depth: number } };
    };
    expect(deck.position.y).toBeCloseTo(span.deckY - BRIDGE_ROAD_STYLE.deckThickness / 2, 10);
    expect(deck.geometry.parameters.width).toBeCloseTo(3 * TILE_SIZE, 10);
    expect(deck.geometry.parameters.height).toBeCloseTo(BRIDGE_ROAD_STYLE.deckThickness, 10);
    expect(deck.geometry.parameters.depth).toBeCloseTo(BRIDGE_ROAD_STYLE.roadWidth, 10);
    const piers = spanGroup.children.filter((child) => child.name === 'bridge-pier');
    expect(piers.map((pier) => pier.position.x)).toEqual([-1, 0, 1]);

    disposeBridgeRoadMeshes(group);
    expect(group!.children).toHaveLength(0);
    disposeBridgeRoadMeshes(group);

    // Two spans: both render in id order with summed deck tiles.
    const two = makeState({
      size: 11,
      fill: 1,
      heights: [
        [3, 2, 0],
        [4, 2, 0],
        [5, 2, 0],
        [3, 8, 0],
        [4, 8, 0],
        [5, 8, 0],
      ],
      roads: [
        [2, 2],
        [6, 2],
        [2, 8],
        [6, 8],
      ],
      money: 5000,
    });
    const a = buildBridge(two, { x: 2, y: 8 }, { x: 6, y: 8 }).bridge!.id;
    const b = buildBridge(two, { x: 2, y: 2 }, { x: 6, y: 2 }).bridge!.id;
    expect(getBridgeRenderSpans(two).map((entry) => entry.bridgeId)).toEqual([a, b]);
    const twoGroup = createBridgeRoadMeshes(two);
    expect(twoGroup!.userData).toEqual({
      spanCount: 2,
      deckTileCount: 6,
      bridgeIds: [a, b],
    });
    expect(twoGroup!.children.map((child) => child.name)).toEqual([
      `bridge-span-${a}`,
      `bridge-span-${b}`,
    ]);
    disposeBridgeRoadMeshes(twoGroup);
    expect(twoGroup!.children).toHaveLength(0);
  });
});
