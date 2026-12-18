import { describe, expect, test } from 'bun:test';
import { createRoadGraph, ROAD_GRAPH_RULES } from '../../../src/sim/roads/graph';
import {
  TUNNEL_RULES,
  bulldozeTunnelAt,
  buildTunnel,
  canPlaceTunnel,
  checkTunnel,
  findRoadPath,
  findTunnelPath,
  getTunnelAt,
  isTunnelInteriorTile,
  isTunnelState,
  listTunnels,
  removeTunnel,
  removeTunnelAtTile,
  sanitizeTunnelState,
  tunnelAxis,
  tunnelCost,
  tunnelGapTiles,
  tunnelSpanTiles,
  type TunnelState,
} from '../../../src/sim/roads/tunnels';
import type { GameState } from '../../../src/sim/types';
import { TILE_SIZE } from '../../../src/render/constants';
import { tileCenterX, tileCenterZ, tileTopY } from '../../../src/render/coords';
import {
  TUNNEL_ROAD_STYLE,
  createTunnelRoadMeshes,
  disposeTunnelRoadMeshes,
  getTunnelRenderSpans,
} from '../../../src/render/models/road/tunnels';

interface MapOptions {
  size?: number;
  fill?: number;
  heights?: ReadonlyArray<readonly [number, number, number]>;
  roads?: ReadonlyArray<readonly [number, number]>;
  money?: number;
  nextId?: number;
  tunnels?: TunnelState;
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
  if (options.tunnels) state.tunnels = options.tunnels;
  return state;
}

// 9 x 9 map: a hill at x = 3..5 on row 4 (height 3), road portals at (2,4) and (6,4)
// on land height 1.
function hillCrossingState(money = 10_000): GameState {
  return makeState({
    size: 9,
    fill: 1,
    heights: [
      [3, 4, 3],
      [4, 4, 3],
      [5, 4, 3],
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

// 9 x 9 map with a road line on row 4, a hill at x = 3..5 (height 3) and a ramp at
// (0,4) height 2 down to (1,4) height 1.
function pathState(money = 10_000): GameState {
  return makeState({
    size: 9,
    fill: 1,
    heights: [
      [0, 4, 2],
      [3, 4, 3],
      [4, 4, 3],
      [5, 4, 3],
    ],
    roads: ROW4 as ReadonlyArray<readonly [number, number]>,
    money,
    nextId: 1,
  });
}

describe('RD-004 tunnels', () => {
  test('checkTunnel enforces portals, grade, hill cover, length, cost and overlap rules', () => {
    expect(TUNNEL_RULES.maxLength).toBe(8);
    expect(TUNNEL_RULES.maxCost).toBe(2500);
    expect(TUNNEL_RULES.minCover).toBe(1);
    expect(tunnelCost(0, 0)).toBe(TUNNEL_RULES.baseCost);
    expect(tunnelCost(3, 3)).toBe(
      TUNNEL_RULES.baseCost + TUNNEL_RULES.costPerTile * 3 + TUNNEL_RULES.costPerHillLevel * 3,
    );
    expect(tunnelCost(-5, -2)).toBe(TUNNEL_RULES.baseCost);
    expect(tunnelCost(Number.NaN, 1)).toBe(
      TUNNEL_RULES.baseCost + TUNNEL_RULES.costPerHillLevel,
    );

    expect(tunnelAxis({ x: 2, y: 4 }, { x: 6, y: 4 })).toBe('horizontal');
    expect(tunnelAxis({ x: 4, y: 2 }, { x: 4, y: 6 })).toBe('vertical');
    expect(tunnelAxis({ x: 2, y: 4 }, { x: 6, y: 5 })).toBeNull();
    expect(tunnelAxis({ x: 2, y: 4 }, { x: 2, y: 4 })).toBeNull();
    expect(tunnelSpanTiles({ x: 2, y: 4 }, { x: 5, y: 4 })).toEqual([
      { x: 2, y: 4 },
      { x: 3, y: 4 },
      { x: 4, y: 4 },
      { x: 5, y: 4 },
    ]);
    expect(tunnelGapTiles({ x: 2, y: 4 }, { x: 6, y: 4 })).toEqual([
      { x: 3, y: 4 },
      { x: 4, y: 4 },
      { x: 5, y: 4 },
    ]);
    expect(tunnelGapTiles({ x: 2, y: 4 }, { x: 3, y: 4 })).toEqual([]);

    // Hill crossing: accepted.
    const state = hillCrossingState();
    const ok = checkTunnel(state, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(ok.ok).toBe(true);
    expect(ok.axis).toBe('horizontal');
    expect(ok.length).toBe(3);
    expect(ok.portalHeight).toBe(1);
    expect(ok.hillHeight).toBe(3);
    expect(ok.cost).toBe(500 + 150 * 3 + 100 * 3);
    expect(ok.cost).toBe(1250);
    expect(ok.interiorTiles).toEqual([
      { x: 3, y: 4 },
      { x: 4, y: 4 },
      { x: 5, y: 4 },
    ]);
    expect(Object.isFrozen(ok)).toBe(true);
    expect(canPlaceTunnel(state, { x: 2, y: 4 }, { x: 6, y: 4 })).toBe(true);
    const reversed = checkTunnel(state, { x: 6, y: 4 }, { x: 2, y: 4 });
    expect(reversed.ok).toBe(true);
    expect(reversed.interiorTiles).toEqual([
      { x: 5, y: 4 },
      { x: 4, y: 4 },
      { x: 3, y: 4 },
    ]);

    // Vertical hill crossing with a lower hill.
    const verticalState = makeState({
      size: 9,
      fill: 1,
      heights: [
        [4, 3, 2],
        [4, 4, 2],
        [4, 5, 2],
      ],
      roads: [
        [4, 2],
        [4, 6],
      ],
    });
    const vertical = checkTunnel(verticalState, { x: 4, y: 2 }, { x: 4, y: 6 });
    expect(vertical.ok).toBe(true);
    expect(vertical.axis).toBe('vertical');
    expect(vertical.length).toBe(3);
    expect(vertical.hillHeight).toBe(2);
    expect(vertical.cost).toBe(500 + 150 * 3 + 100 * 2);

    // One height level between the portals is allowed when the hill covers both.
    const rampPortals = makeState({
      size: 9,
      fill: 1,
      heights: [
        [2, 4, 2],
        [3, 4, 3],
        [4, 4, 3],
        [5, 4, 3],
      ],
      roads: [
        [2, 4],
        [6, 4],
      ],
    });
    const ramp = checkTunnel(rampPortals, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(ramp.ok).toBe(true);
    expect(ramp.portalHeight).toBe(2);
    expect(ramp.hillHeight).toBe(3);
    expect(ramp.cost).toBe(500 + 150 * 3 + 100 * 3);

    // Geometry errors.
    expect(checkTunnel(state, { x: 2, y: 4 }, { x: 6, y: 5 }).error).toContain('straight line');
    expect(checkTunnel(state, { x: 2, y: 4 }, { x: 2, y: 4 }).error).toContain('straight line');
    expect(checkTunnel(state, { x: 2, y: 4 }, { x: 3, y: 4 }).error).toContain('at least 2 tiles');
    expect(checkTunnel(state, { x: -1, y: 4 }, { x: 6, y: 4 }).error).toContain('on the map');
    expect(checkTunnel(state, { x: 2, y: 4 }, { x: 9, y: 4 }).error).toContain('on the map');
    expect(checkTunnel(state, { x: 1, y: 4 }, { x: 6, y: 4 }).error).toBe(
      'Tunnel portals need a road.',
    );
    expect(checkTunnel(state, { x: 2, y: 4 }, { x: 7, y: 4 }).error).toBe(
      'Tunnel portals need a road.',
    );

    // Water portal.
    const waterPortal = makeState({
      size: 9,
      fill: 2,
      heights: [
        [3, 4, 3],
        [4, 4, 3],
        [5, 4, 3],
        [6, 4, 0],
      ],
      roads: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(checkTunnel(waterPortal, { x: 2, y: 4 }, { x: 6, y: 4 }).error).toBe(
      'Tunnel portals must be on land.',
    );

    // Portal height difference above the grade limit.
    const steepPortals = makeState({
      size: 9,
      fill: 2,
      heights: [
        [2, 4, 4],
        [3, 4, 3],
        [4, 4, 3],
        [5, 4, 3],
        [6, 4, 1],
      ],
      roads: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(checkTunnel(steepPortals, { x: 2, y: 4 }, { x: 6, y: 4 }).error).toBe(
      'Tunnel portals are too far apart in height.',
    );

    // Low ground instead of a hill.
    const flatGap = makeState({
      size: 9,
      fill: 1,
      roads: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(checkTunnel(flatGap, { x: 2, y: 4 }, { x: 6, y: 4 }).error).toBe(
      'Tunnel can only pass through a hill.',
    );
    // One tile with too little cover rejects the whole tunnel.
    const thinHill = makeState({
      size: 9,
      fill: 1,
      heights: [
        [3, 4, 3],
        [4, 4, 1],
        [5, 4, 3],
      ],
      roads: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(checkTunnel(thinHill, { x: 2, y: 4 }, { x: 6, y: 4 }).error).toBe(
      'Tunnel can only pass through a hill.',
    );

    // Road in the interior.
    const interiorRoad = makeState({
      size: 9,
      fill: 1,
      heights: [
        [3, 4, 3],
        [4, 4, 3],
        [5, 4, 3],
      ],
      roads: [
        [2, 4],
        [4, 4],
        [6, 4],
      ],
    });
    expect(checkTunnel(interiorRoad, { x: 2, y: 4 }, { x: 6, y: 4 }).error).toBe(
      'Tunnel gap tile already has a road.',
    );

    // Length limit: interior 9 is rejected, interior 8 is accepted.
    const longState = makeState({
      size: 13,
      fill: 1,
      heights: [
        ...Array.from({ length: 9 }, (_, i) => [i + 2, 4, 3] as const),
        ...Array.from({ length: 8 }, (_, i) => [i + 2, 8, 3] as const),
      ],
      roads: [
        [1, 4],
        [11, 4],
        [1, 8],
        [10, 8],
      ],
    });
    expect(checkTunnel(longState, { x: 1, y: 4 }, { x: 11, y: 4 }).error).toBe(
      `Tunnel is too long (max ${TUNNEL_RULES.maxLength} tiles).`,
    );
    const longest = checkTunnel(longState, { x: 1, y: 8 }, { x: 10, y: 8 });
    expect(longest.ok).toBe(true);
    expect(longest.length).toBe(8);

    // Cost limit: a very high hill over 8 interior tiles costs more than maxCost.
    const tallHill = makeState({
      size: 11,
      fill: 1,
      heights: [
        ...Array.from({ length: 8 }, (_, i) => [i + 2, 4, 19] as const),
      ],
      roads: [
        [1, 4],
        [10, 4],
      ],
    });
    const cost = tunnelCost(8, 19);
    expect(cost).toBe(500 + 150 * 8 + 100 * 19);
    expect(cost).toBeGreaterThan(TUNNEL_RULES.maxCost);
    expect(checkTunnel(tallHill, { x: 1, y: 4 }, { x: 10, y: 4 }).error).toBe(
      'Tunnel cost is too high.',
    );

    // Overlap with an existing tunnel.
    expect(buildTunnel(state, { x: 2, y: 4 }, { x: 6, y: 4 }).ok).toBe(true);
    expect(checkTunnel(state, { x: 6, y: 4 }, { x: 2, y: 4 }).error).toBe(
      'Tunnel overlaps an existing tunnel.',
    );
    expect(checkTunnel(null as unknown as GameState, { x: 2, y: 4 }, { x: 6, y: 4 }).ok).toBe(false);
  });

  test('buildTunnel charges cost, stores stable ids and round-trips tunnel state', () => {
    const state = hillCrossingState(2000);
    const built = buildTunnel(state, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(built.ok).toBe(true);
    expect(built.cost).toBe(1250);
    expect(built.error).toBeUndefined();
    expect(built.tunnel).toEqual({
      id: 7,
      axis: 'horizontal',
      from: { x: 2, y: 4 },
      to: { x: 6, y: 4 },
      length: 3,
      portalHeight: 1,
      hillHeight: 3,
      cost: 1250,
    });
    expect(Object.isFrozen(built)).toBe(true);
    expect(state.money).toBe(750);
    expect(state.buildSpend).toBe(1250);
    expect(state.nextId).toBe(8);
    expect(state.tunnels).toEqual({
      version: 1,
      nextId: 8,
      tunnels: [
        {
          id: 7,
          axis: 'horizontal',
          from: { x: 2, y: 4 },
          to: { x: 6, y: 4 },
          length: 3,
          portalHeight: 1,
          hillHeight: 3,
          cost: 1250,
        },
      ],
    });

    const listed = listTunnels(state);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.id).toBe(7);
    expect(Object.isFrozen(listed)).toBe(true);
    expect(Object.isFrozen(listed[0])).toBe(true);
    expect(getTunnelAt(state, 4, 4)?.id).toBe(7);
    expect(getTunnelAt(state, 2, 4)?.id).toBe(7);
    expect(getTunnelAt(state, 6, 4)?.id).toBe(7);
    expect(getTunnelAt(state, 0, 0)).toBeNull();
    expect(getTunnelAt(state, Number.NaN, 4)).toBeNull();
    expect(isTunnelInteriorTile(state, 4, 4)).toBe(true);
    expect(isTunnelInteriorTile(state, 2, 4)).toBe(false);
    expect(isTunnelInteriorTile(null, 4, 4)).toBe(false);

    // Overlap and poor budget leave state unchanged.
    const moneyBefore = state.money;
    const overlap = buildTunnel(state, { x: 6, y: 4 }, { x: 2, y: 4 });
    expect(overlap.ok).toBe(false);
    expect(overlap.error).toBe('Tunnel overlaps an existing tunnel.');
    expect(state.money).toBe(moneyBefore);
    expect(listTunnels(state)).toHaveLength(1);

    const poor = hillCrossingState(100);
    const noMoney = buildTunnel(poor, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(noMoney.ok).toBe(false);
    expect(noMoney.error).toBe('Not enough money.');
    expect(poor.money).toBe(100);
    expect(poor.buildSpend).toBe(0);
    expect(poor.nextId).toBe(7);
    expect(poor.tunnels).toBeUndefined();

    // Two disjoint tunnels: distinct stable ids in id order, ids come from state.nextId.
    const two = makeState({
      size: 11,
      fill: 1,
      heights: [
        [3, 2, 2],
        [4, 2, 2],
        [5, 2, 2],
        [3, 8, 4],
        [4, 8, 4],
        [5, 8, 4],
      ],
      roads: [
        [2, 2],
        [6, 2],
        [2, 8],
        [6, 8],
      ],
      money: 10_000,
      nextId: 20,
    });
    const first = buildTunnel(two, { x: 2, y: 8 }, { x: 6, y: 8 });
    const second = buildTunnel(two, { x: 2, y: 2 }, { x: 6, y: 2 });
    expect(first.tunnel?.id).toBe(20);
    expect(second.tunnel?.id).toBe(21);
    expect(first.cost).toBe(500 + 450 + 400);
    expect(second.cost).toBe(500 + 450 + 200);
    expect(two.nextId).toBe(22);
    expect(two.money).toBe(10_000 - first.cost! - second.cost!);
    expect(listTunnels(two).map((span) => span.id)).toEqual([20, 21]);
    expect(getTunnelAt(two, 4, 2)?.id).toBe(21);
    expect(getTunnelAt(two, 4, 8)?.id).toBe(20);

    // JSON save round-trip keeps portals, axis, interior length and hill data.
    const saved = JSON.parse(JSON.stringify(two)) as GameState;
    expect(isTunnelState(saved.tunnels, 11)).toBe(true);
    const clean = sanitizeTunnelState(saved.tunnels, 11, saved.heights, saved.roads);
    expect(clean?.tunnels.map((span) => span.id)).toEqual([20, 21]);
    expect(clean?.tunnels[0]).toEqual(listTunnels(two)[0]!);
    expect(tunnelGapTiles(clean!.tunnels[0]!.from, clean!.tunnels[0]!.to)).toEqual([
      { x: 3, y: 8 },
      { x: 4, y: 8 },
      { x: 5, y: 8 },
    ]);
    expect(listTunnels(saved).map((span) => span.id)).toEqual([20, 21]);
  });

  test('sanitizeTunnelState rejects bad shapes and drops invalid spans with terrain', () => {
    expect(sanitizeTunnelState(null)).toBeNull();
    expect(sanitizeTunnelState({ version: 2, nextId: 1, tunnels: [] })).toBeNull();
    expect(sanitizeTunnelState({ version: 1, nextId: 1, tunnels: 'x' })).toBeNull();
    expect(isTunnelState({ version: 1, nextId: 1, tunnels: [] })).toBe(true);
    expect(isTunnelState({ version: 1, nextId: 1, tunnels: [] }, 9)).toBe(true);

    const valid = {
      version: 1,
      nextId: 5,
      tunnels: [
        {
          id: 3,
          axis: 'horizontal',
          from: { x: 2, y: 4 },
          to: { x: 6, y: 4 },
          length: 3,
          portalHeight: 1,
          hillHeight: 3,
          cost: 1250,
        },
      ],
    };
    expect(isTunnelState(valid, 9)).toBe(true);
    expect(isTunnelState(valid, 5)).toBe(false);

    const dirty = {
      version: 1,
      nextId: 1,
      tunnels: [
        { id: 'x', axis: 'horizontal', from: { x: 2, y: 4 }, to: { x: 6, y: 4 }, length: 3, portalHeight: 1, hillHeight: 3, cost: 1250 },
        { id: 1, axis: 'horizontal', from: { x: 2, y: 4 }, to: { x: 6, y: 5 }, length: 3, portalHeight: 1, hillHeight: 3, cost: 1250 },
        { id: 2, axis: 'horizontal', from: { x: 2, y: 4 }, to: { x: 3, y: 4 }, length: 0, portalHeight: 1, hillHeight: 3, cost: 1250 },
        { id: 3, axis: 'horizontal', from: { x: 2, y: 4 }, to: { x: 6, y: 4 }, length: 99, portalHeight: 1, hillHeight: 3, cost: 1250 },
        { id: 4, axis: 'horizontal', from: { x: 2, y: 4 }, to: { x: 6, y: 4 }, length: 3, portalHeight: 1, hillHeight: 3, cost: 9999 },
        { id: 6, axis: 'horizontal', from: { x: 2, y: 4 }, to: { x: 6, y: 4 }, length: 3, portalHeight: 1, hillHeight: 3, cost: 1250 },
        { id: 6, axis: 'horizontal', from: { x: 2, y: 4 }, to: { x: 6, y: 4 }, length: 3, portalHeight: 1, hillHeight: 3, cost: 1250 },
        'junk',
      ],
    };
    const cleaned = sanitizeTunnelState(dirty, 9);
    expect(cleaned?.tunnels.map((span) => span.id)).toEqual([6]);
    expect(cleaned?.nextId).toBe(7);

    // With terrain, spans on missing portals or without a hill are dropped.
    const noRoadCtx = sanitizeTunnelState(
      valid,
      9,
      new Array(81).fill(3),
      new Array(81).fill(false),
    );
    expect(noRoadCtx?.tunnels).toHaveLength(0);
    const flatCtx = makeState({
      size: 9,
      fill: 1,
      roads: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(sanitizeTunnelState(valid, 9, flatCtx.heights, flatCtx.roads)?.tunnels).toHaveLength(0);
    const wrongHill = makeState({
      size: 9,
      fill: 1,
      heights: [
        [3, 4, 2],
        [4, 4, 2],
        [5, 4, 2],
      ],
      roads: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(
      sanitizeTunnelState(valid, 9, wrongHill.heights, wrongHill.roads)?.tunnels,
    ).toHaveLength(0);
    const hillCtx = hillCrossingState();
    expect(
      sanitizeTunnelState(valid, 9, hillCtx.heights, hillCtx.roads)?.tunnels.map((span) => span.id),
    ).toEqual([3]);
  });

  test('findTunnelPath routes trucks through the tunnel, across ramps and within hill power', () => {
    const state = pathState();
    const { graph } = graphOf(state);
    // No tunnel yet: the portal roads are disconnected.
    expect(findRoadPath(graph, { x: 1, y: 4 }, { x: 7, y: 4 })).toBeNull();
    expect(findTunnelPath(graph, { x: 1, y: 4 }, { x: 7, y: 4 })).toBeNull();

    const built = buildTunnel(state, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(built.ok).toBe(true);
    const tunnelId = built.tunnel!.id;

    // The road grid itself is unchanged by the tunnel.
    expect(state.roads[4 * 9 + 4]).toBe(false);
    expect(findRoadPath(graph, { x: 1, y: 4 }, { x: 7, y: 4 })).toBeNull();

    const path = findTunnelPath(graph, { x: 1, y: 4 }, { x: 7, y: 4 }, { state });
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
    expect(path!.tunnels).toEqual([tunnelId]);
    expect(path!.tunnelTiles).toEqual([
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
    const base = ROAD_GRAPH_RULES.baseEdgeCost;
    const interiorEdgeCost = base + TUNNEL_RULES.interiorExtraCostPerTile;
    expect(path!.cost).toBe(2 * base + 4 * interiorEdgeCost);
    expect(path!.breakdown).toEqual({
      step: 6 * base,
      slope: 4 * TUNNEL_RULES.interiorExtraCostPerTile,
      turn: 0,
      total: 2 * base + 4 * interiorEdgeCost,
    });
    expect(Object.isFrozen(path)).toBe(true);
    expect(Object.isFrozen(path!.tunnels)).toBe(true);

    // Reverse direction is symmetric and lists the interior tiles in reverse order.
    const back = findTunnelPath(graph, { x: 7, y: 4 }, { x: 1, y: 4 }, { state });
    expect(back).not.toBeNull();
    expect(back!.path.map((tile) => tile.x)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(back!.tunnels).toEqual([tunnelId]);
    expect(back!.tunnelTiles).toEqual([
      { x: 5, y: 4 },
      { x: 4, y: 4 },
      { x: 3, y: 4 },
    ]);
    expect(back!.cost).toBe(path!.cost);
    expect(back!.directions).toEqual(['west', 'west', 'west', 'west', 'west', 'west']);

    // Direct portal-to-portal path: 4 tunnel steps only.
    const direct = findTunnelPath(graph, { x: 2, y: 4 }, { x: 6, y: 4 }, { state });
    expect(direct!.path).toEqual([
      { x: 2, y: 4 },
      { x: 3, y: 4 },
      { x: 4, y: 4 },
      { x: 5, y: 4 },
      { x: 6, y: 4 },
    ]);
    expect(direct!.cost).toBe(4 * interiorEdgeCost);
    expect(direct!.tunnels).toEqual([tunnelId]);

    // Hill power: the ramp at (0,4) height 2 -> (1,4) height 1 is downhill going east
    // and uphill going west. The tunnel itself is flat at portal height.
    const downhill = findTunnelPath(
      graph,
      { x: 0, y: 4 },
      { x: 6, y: 4 },
      { state, hillPower: 0 },
    );
    expect(downhill).not.toBeNull();
    expect(downhill!.path[0]).toEqual({ x: 0, y: 4 });
    expect(downhill!.path[downhill!.path.length - 1]).toEqual({ x: 6, y: 4 });
    expect(downhill!.tunnels).toEqual([tunnelId]);
    expect(downhill!.breakdown.slope).toBeGreaterThan(4 * TUNNEL_RULES.interiorExtraCostPerTile);

    const uphillBlocked = findTunnelPath(
      graph,
      { x: 6, y: 4 },
      { x: 0, y: 4 },
      { state, hillPower: 0 },
    );
    expect(uphillBlocked).toBeNull();
    const uphillAllowed = findTunnelPath(
      graph,
      { x: 6, y: 4 },
      { x: 0, y: 4 },
      { state, hillPower: 1 },
    );
    expect(uphillAllowed).not.toBeNull();
    expect(uphillAllowed!.tunnels).toEqual([tunnelId]);

    // Invalid spans in the options are ignored safely.
    const badTunnels = {
      version: 1,
      nextId: 2,
      tunnels: [
        {
          id: 1,
          axis: 'horizontal',
          from: { x: 1, y: 4 },
          to: { x: 5, y: 4 },
          length: 3,
          portalHeight: 1,
          hillHeight: 3,
          cost: 1250,
        },
      ],
    };
    expect(
      findTunnelPath(graph, { x: 1, y: 4 }, { x: 7, y: 4 }, { tunnels: badTunnels }),
    ).toBeNull();
    expect(
      findTunnelPath(graph, { x: 1, y: 4 }, { x: 7, y: 4 }, { tunnels: 'nonsense' }),
    ).toBeNull();
    // Path without a tunnel (same component) returns empty tunnel lists.
    const local = findTunnelPath(graph, { x: 1, y: 4 }, { x: 2, y: 4 }, { state });
    expect(local!.path).toEqual([
      { x: 1, y: 4 },
      { x: 2, y: 4 },
    ]);
    expect(local!.tunnels).toEqual([]);
    expect(local!.tunnelTiles).toEqual([]);
  });

  test('bulldozing a tunnel removes the span, bumps graph version and keeps roads safe', () => {
    const state = pathState();
    const { host, graph } = graphOf(state);
    const built = buildTunnel(state, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(built.ok).toBe(true);
    const tunnelId = built.tunnel!.id;
    expect(findTunnelPath(graph, { x: 1, y: 4 }, { x: 6, y: 4 }, { state })).not.toBeNull();

    // Bulldoze an interior tile: the whole span goes, the graph version bumps.
    const versionHost = { graphVersion: 4 };
    const removed = removeTunnelAtTile(state, 4, 4, versionHost);
    expect(removed).toEqual({ ok: true, removed: [tunnelId] });
    expect(versionHost.graphVersion).toBe(5);
    expect(state.tunnels?.tunnels).toEqual([]);
    expect(listTunnels(state)).toHaveLength(0);
    expect(isTunnelInteriorTile(state, 4, 4)).toBe(false);
    expect(getTunnelAt(state, 4, 4)).toBeNull();
    // Portal roads and the road grid stay intact.
    expect(state.roads[4 * 9 + 2]).toBe(true);
    expect(state.roads[4 * 9 + 6]).toBe(true);
    expect(state.roads[4 * 9 + 4]).toBe(false);
    expect(findTunnelPath(graph, { x: 1, y: 4 }, { x: 6, y: 4 }, { state })).toBeNull();
    // Rebuilding the road graph from the state gives the same safe result.
    const rebuilt = graphOf(state).graph;
    expect(findTunnelPath(rebuilt, { x: 1, y: 4 }, { x: 6, y: 4 }, { state })).toBeNull();
    expect(findRoadPath(rebuilt, { x: 1, y: 4 }, { x: 2, y: 4 })).not.toBeNull();

    // Second bulldoze on an empty tile is a safe no-op.
    const noop = removeTunnelAtTile(state, 4, 4, versionHost);
    expect(noop).toEqual({ ok: true, removed: [] });
    expect(versionHost.graphVersion).toBe(5);
    expect(removeTunnelAtTile(state, -1, 0).ok).toBe(true);
    expect(removeTunnelAtTile(state, 99, 0).ok).toBe(true);
    expect(removeTunnelAtTile(state, 1.5, 0).ok).toBe(false);
    expect(removeTunnelAtTile(state, 0, 0, host).ok).toBe(true);

    // Bulldozing a portal road tile removes its attached tunnel too.
    const second = buildTunnel(state, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(second.ok).toBe(true);
    expect(second.tunnel!.id).toBe(tunnelId + 1);
    const byPortal = bulldozeTunnelAt(state, 2, 4, versionHost);
    expect(byPortal).toEqual({ ok: true, removed: [second.tunnel!.id] });
    expect(versionHost.graphVersion).toBe(6);
    expect(listTunnels(state)).toHaveLength(0);
    expect(findTunnelPath(graph, { x: 1, y: 4 }, { x: 6, y: 4 }, { state })).toBeNull();

    // Remove by id also works; unknown ids are a safe no-op.
    const third = buildTunnel(state, { x: 2, y: 4 }, { x: 6, y: 4 });
    expect(removeTunnel(state, 999).removed).toEqual([]);
    const byId = removeTunnel(state, third.tunnel!.id, versionHost);
    expect(byId).toEqual({ ok: true, removed: [third.tunnel!.id] });
    expect(versionHost.graphVersion).toBe(7);
    expect(removeTunnel(state, 1.5).ok).toBe(false);
    expect(listTunnels(state)).toHaveLength(0);
    expect(findTunnelPath(graph, { x: 1, y: 4 }, { x: 6, y: 4 }, { state })).toBeNull();

    // Two tunnels: removing one leaves the other usable.
    const two = makeState({
      size: 11,
      fill: 1,
      heights: [
        [3, 2, 2],
        [4, 2, 2],
        [5, 2, 2],
        [3, 8, 4],
        [4, 8, 4],
        [5, 8, 4],
      ],
      roads: [
        [2, 2],
        [6, 2],
        [2, 8],
        [6, 8],
      ],
      money: 10_000,
    });
    const first = buildTunnel(two, { x: 2, y: 2 }, { x: 6, y: 2 });
    const last = buildTunnel(two, { x: 2, y: 8 }, { x: 6, y: 8 });
    const twoGraph = graphOf(two).graph;
    expect(findTunnelPath(twoGraph, { x: 2, y: 2 }, { x: 6, y: 2 }, { state: two })?.tunnels).toEqual([
      first.tunnel!.id,
    ]);
    expect(findTunnelPath(twoGraph, { x: 2, y: 8 }, { x: 6, y: 8 }, { state: two })?.tunnels).toEqual([
      last.tunnel!.id,
    ]);
    removeTunnelAtTile(two, 4, 2);
    expect(findTunnelPath(twoGraph, { x: 2, y: 2 }, { x: 6, y: 2 }, { state: two })).toBeNull();
    expect(findTunnelPath(twoGraph, { x: 2, y: 8 }, { x: 6, y: 8 }, { state: two })?.tunnels).toEqual([
      last.tunnel!.id,
    ]);
    expect(listTunnels(two).map((span) => span.id)).toEqual([last.tunnel!.id]);
  });

  test('tunnel render layout and meshes follow spans and clean up safely', () => {
    const state = hillCrossingState();
    const { graph } = graphOf(state);
    const built = buildTunnel(state, { x: 2, y: 4 }, { x: 6, y: 4 });
    const tunnelId = built.tunnel!.id;

    const spans = getTunnelRenderSpans(state);
    expect(spans).toHaveLength(1);
    expect(Object.isFrozen(spans)).toBe(true);
    expect(Object.isFrozen(spans[0])).toBe(true);
    const span = spans[0]!;
    expect(span.tunnelId).toBe(tunnelId);
    expect(span.axis).toBe('horizontal');
    expect(span.from).toEqual({ x: 2, y: 4 });
    expect(span.to).toEqual({ x: 6, y: 4 });
    expect(span.tiles).toEqual([
      { x: 3, y: 4 },
      { x: 4, y: 4 },
      { x: 5, y: 4 },
    ]);
    expect(span.length).toBe(3);
    expect(span.portalHeight).toBe(1);
    expect(span.hillHeight).toBe(3);
    expect(span.mouthY).toBeCloseTo(tileTopY(1) + TUNNEL_ROAD_STYLE.lift, 10);
    expect(span.startPortal.tile).toEqual({ x: 2, y: 4 });
    expect(span.startPortal.worldX).toBeCloseTo(tileCenterX(2, 9) + TILE_SIZE / 2, 10);
    expect(span.startPortal.worldZ).toBeCloseTo(tileCenterZ(4, 9), 10);
    expect(span.startPortal.worldY).toBeCloseTo(span.mouthY, 10);
    expect(span.startPortal.rotationY).toBe(0);
    expect(span.endPortal.tile).toEqual({ x: 6, y: 4 });
    expect(span.endPortal.worldX).toBeCloseTo(tileCenterX(6, 9) - TILE_SIZE / 2, 10);
    expect(span.centerX).toBeCloseTo(tileCenterX(4, 9), 10);
    expect(span.centerZ).toBeCloseTo(tileCenterZ(4, 9), 10);
    expect(span.rotationY).toBe(0);
    expect(span.worldLength).toBeCloseTo(3 * TILE_SIZE, 10);
    expect(span.tubeY).toBeCloseTo(
      span.mouthY - TUNNEL_ROAD_STYLE.tubeDrop - TUNNEL_ROAD_STYLE.tubeHeight / 2,
      10,
    );

    // Vertical tunnel: portals offset along Z and arch rotated a quarter turn.
    const verticalState = makeState({
      size: 9,
      fill: 1,
      heights: [
        [4, 3, 2],
        [4, 4, 2],
        [4, 5, 2],
      ],
      roads: [
        [4, 2],
        [4, 6],
      ],
    });
    expect(buildTunnel(verticalState, { x: 4, y: 2 }, { x: 4, y: 6 }).ok).toBe(true);
    const vertical = getTunnelRenderSpans(verticalState);
    expect(vertical).toHaveLength(1);
    expect(vertical[0]!.axis).toBe('vertical');
    expect(vertical[0]!.rotationY).toBeCloseTo(Math.PI / 2, 10);
    expect(vertical[0]!.startPortal.worldX).toBeCloseTo(tileCenterX(4, 9), 10);
    expect(vertical[0]!.startPortal.worldZ).toBeCloseTo(tileCenterZ(2, 9) + TILE_SIZE / 2, 10);
    expect(vertical[0]!.endPortal.worldZ).toBeCloseTo(tileCenterZ(6, 9) - TILE_SIZE / 2, 10);
    expect(vertical[0]!.centerX).toBeCloseTo(tileCenterX(4, 9), 10);
    expect(vertical[0]!.centerZ).toBeCloseTo(tileCenterZ(4, 9), 10);
    expect(vertical[0]!.mouthY).toBeCloseTo(tileTopY(1) + TUNNEL_ROAD_STYLE.lift, 10);

    // Empty and invalid states give no layout and no mesh group.
    expect(getTunnelRenderSpans(pathState())).toEqual([]);
    expect(getTunnelRenderSpans(null as unknown as typeof state)).toEqual([]);
    expect(
      getTunnelRenderSpans({ ...state, roads: [] } as unknown as typeof state),
    ).toEqual([]);
    expect(createTunnelRoadMeshes(pathState())).toBeNull();
    expect(createTunnelRoadMeshes(null as unknown as typeof state)).toBeNull();
    disposeTunnelRoadMeshes(null);
    disposeTunnelRoadMeshes(undefined);

    // Mesh group: two portal arches (two posts and a lintel each) and one tube.
    const before = JSON.stringify(state.tunnels);
    const group = createTunnelRoadMeshes(state);
    expect(group).not.toBeNull();
    expect(JSON.stringify(state.tunnels)).toBe(before);
    expect(group!.name).toBe('tunnel-road-models');
    expect(group!.children).toHaveLength(1);
    expect(group!.userData).toEqual({
      tunnelCount: 1,
      portalCount: 2,
      interiorTileCount: 3,
      tunnelIds: [tunnelId],
    });
    expect(Object.isFrozen(group!.userData)).toBe(true);
    const spanGroup = group!.children[0]!;
    expect(spanGroup.name).toBe(`tunnel-span-${tunnelId}`);
    expect(spanGroup.userData).toEqual({
      tunnelId,
      axis: 'horizontal',
      length: 3,
      interiorTiles: 3,
      portalHeight: 1,
      hillHeight: 3,
    });
    expect(spanGroup.children).toHaveLength(3);
    const portals = spanGroup.children.filter((child) => child.name === 'tunnel-portal');
    expect(portals).toHaveLength(2);
    expect(portals[0]!.position.x).toBeCloseTo(span.startPortal.worldX, 10);
    expect(portals[0]!.position.y).toBeCloseTo(span.mouthY, 10);
    expect(portals[0]!.position.z).toBeCloseTo(span.startPortal.worldZ, 10);
    expect(portals[1]!.position.x).toBeCloseTo(span.endPortal.worldX, 10);
    for (const portal of portals) {
      const names = portal.children.map((child) => child.name).sort();
      expect(names).toEqual(['tunnel-lintel', 'tunnel-post', 'tunnel-post']);
    }
    const tube = spanGroup.children.find((child) => child.name === 'tunnel-tube') as {
      position: { x: number; y: number; z: number };
      rotation: { y: number };
      geometry: { parameters: { width: number; height: number; depth: number } };
    };
    expect(tube.position.x).toBeCloseTo(span.centerX, 10);
    expect(tube.position.y).toBeCloseTo(span.tubeY, 10);
    expect(tube.position.z).toBeCloseTo(span.centerZ, 10);
    expect(tube.rotation.y).toBe(0);
    expect(tube.geometry.parameters.width).toBeCloseTo(3 * TILE_SIZE, 10);
    expect(tube.geometry.parameters.height).toBeCloseTo(TUNNEL_ROAD_STYLE.tubeHeight, 10);
    expect(tube.geometry.parameters.depth).toBeCloseTo(TUNNEL_ROAD_STYLE.tubeWidth, 10);

    disposeTunnelRoadMeshes(group);
    expect(group!.children).toHaveLength(0);
    disposeTunnelRoadMeshes(group);

    // Two tunnels: both render in id order with summed interior tiles.
    const two = makeState({
      size: 11,
      fill: 1,
      heights: [
        [3, 2, 2],
        [4, 2, 2],
        [5, 2, 2],
        [3, 8, 4],
        [4, 8, 4],
        [5, 8, 4],
      ],
      roads: [
        [2, 2],
        [6, 2],
        [2, 8],
        [6, 8],
      ],
      money: 10_000,
    });
    const a = buildTunnel(two, { x: 2, y: 8 }, { x: 6, y: 8 }).tunnel!.id;
    const b = buildTunnel(two, { x: 2, y: 2 }, { x: 6, y: 2 }).tunnel!.id;
    expect(getTunnelRenderSpans(two).map((entry) => entry.tunnelId)).toEqual([a, b]);
    const twoGroup = createTunnelRoadMeshes(two);
    expect(twoGroup!.userData).toEqual({
      tunnelCount: 2,
      portalCount: 4,
      interiorTileCount: 6,
      tunnelIds: [a, b],
    });
    expect(twoGroup!.children.map((child) => child.name)).toEqual([
      `tunnel-span-${a}`,
      `tunnel-span-${b}`,
    ]);
    disposeTunnelRoadMeshes(twoGroup);
    expect(twoGroup!.children).toHaveLength(0);
  });
});
