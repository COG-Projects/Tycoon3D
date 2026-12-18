import { describe, expect, test } from 'bun:test';
import { BRIDGE_RULES, bridgeCost } from '../../../src/sim/roads/bridges';
import { TUNNEL_RULES, tunnelCost } from '../../../src/sim/roads/tunnels';
import { buildRailLine } from '../../../src/sim/rail/graph';
import {
  RAIL_BRIDGE_RULES,
  RAIL_TUNNEL_RULES,
  buildRailBridge,
  buildRailTunnel,
  canPlaceRailBridge,
  canPlaceRailTunnel,
  checkRailBridge,
  checkRailTunnel,
  getRailBridgeAt,
  getRailTunnelAt,
  isRailBridgeDeckTile,
  isRailTunnelInteriorTile,
  listRailBridges,
  listRailTunnels,
  railBridgeBlocksWater,
  railBridgeClearanceAt,
  railBridgeCost,
  railTunnelCost,
  removeRailBridge,
  removeRailTunnel,
} from '../../../src/sim/rail/bridges';
import {
  buildRailCrossing,
  createRailCrossingState,
  crossingStatus,
  isRailCrossing,
  isRailCrossingState,
  listRailCrossings,
  releaseCrossing,
  removeRailCrossing,
  requestCrossing,
  syncRailCrossings,
} from '../../../src/sim/rail/crossings';
import { findWaterPath } from '../../../src/sim/water/path';
import type { GameState, TileCoord } from '../../../src/sim/types';

interface MapOptions {
  size?: number;
  fill?: number;
  heights?: ReadonlyArray<readonly [number, number, number]>;
  roads?: ReadonlyArray<readonly [number, number]>;
  rail?: ReadonlyArray<readonly [number, number]>;
  money?: number;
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
    money: 100_000,
    buildSpend: 0,
    nextId: 1,
  } as unknown as GameState;
  for (const [x, y] of options.rail ?? []) {
    const built = buildRailLine(state, { x, y }, { x, y });
    if (!built.ok) throw new Error(`rail setup failed at ${x},${y}: ${built.error}`);
  }
  // Rail setup is free: tests set the money they want to start with.
  state.money = options.money ?? 10_000;
  state.buildSpend = 0;
  return state;
}

// 9 x 9 map: a water channel at x = 3..5 on row 4, rail ends at (2,4) and (6,4).
function railBridgeState(money = 10_000): GameState {
  return makeState({
    heights: [
      [3, 4, 0],
      [4, 4, 0],
      [5, 4, 0],
    ],
    rail: [
      [2, 4],
      [6, 4],
    ],
    money,
  });
}

// 9 x 9 map: a hill at x = 3..5 on row 4 (height 3), rail portals at (2,4) and (6,4).
function railTunnelState(money = 10_000): GameState {
  return makeState({
    heights: [
      [3, 4, 3],
      [4, 4, 3],
      [5, 4, 3],
    ],
    rail: [
      [2, 4],
      [6, 4],
    ],
    money,
  });
}

function tile(x: number, y: number): TileCoord {
  return { x, y };
}

describe('RD-017 rail bridges and tunnels', () => {
  test('rail bridges use road span, grade and cost rules at 2x road cost', () => {
    expect(RAIL_BRIDGE_RULES.costMultiplier).toBe(2);
    expect(RAIL_BRIDGE_RULES.maxSpan).toBe(BRIDGE_RULES.maxSpan);
    expect(RAIL_BRIDGE_RULES.maxDeckGradeSteps).toBe(BRIDGE_RULES.maxDeckGradeSteps);
    expect(RAIL_BRIDGE_RULES.minClearance).toBe(BRIDGE_RULES.minClearance);
    expect(railBridgeCost(3)).toBe(2 * bridgeCost(3));
    expect(railBridgeCost(3)).toBe(2 * (150 + 60 * 3));

    const state = railBridgeState();
    const check = checkRailBridge(state, tile(2, 4), tile(6, 4));
    expect(check.ok).toBe(true);
    expect(check.axis).toBe('horizontal');
    expect(check.length).toBe(3);
    expect(check.deckHeight).toBe(1);
    expect(check.cost).toBe(660);
    expect(check.gapTiles).toEqual([tile(3, 4), tile(4, 4), tile(5, 4)]);
    expect(canPlaceRailBridge(state, tile(2, 4), tile(6, 4))).toBe(true);

    const moneyBefore = state.money;
    const spendBefore = state.buildSpend;
    const built = buildRailBridge(state, tile(2, 4), tile(6, 4));
    expect(built.ok).toBe(true);
    expect(built.cost).toBe(660);
    expect(built.bridge?.id).toBe(1);
    expect(state.money).toBe(moneyBefore - 660);
    expect(state.buildSpend).toBe(spendBefore + 660);
    expect(listRailBridges(state).length).toBe(1);
    expect(getRailBridgeAt(state, 4, 4)?.id).toBe(1);
    expect(isRailBridgeDeckTile(state, 4, 4)).toBe(true);
    expect(isRailBridgeDeckTile(state, 2, 4)).toBe(false);

    // Overlap is rejected.
    const overlap = checkRailBridge(state, tile(2, 4), tile(6, 4));
    expect(overlap.ok).toBe(false);
    expect(overlap.error).toBe('Rail bridge overlaps an existing rail bridge.');

    // No rail ends.
    const noRail = makeState({
      heights: [
        [3, 4, 0],
        [4, 4, 0],
        [5, 4, 0],
      ],
    });
    expect(checkRailBridge(noRail, tile(2, 4), tile(6, 4)).error).toBe(
      'Rail bridge ends need rail track.',
    );

    // Diagonal is rejected.
    expect(checkRailBridge(state, tile(2, 4), tile(6, 5)).error).toBe(
      'Rail bridges must run in a straight line along one axis.',
    );

    // Too long: 9 gap tiles on an 11 x 11 map.
    const long = makeState({
      size: 11,
      heights: Array.from({ length: 9 }, (_, i) => [i + 1, 4, 0] as const),
      rail: [
        [0, 4],
        [10, 4],
      ],
    });
    expect(checkRailBridge(long, tile(0, 4), tile(10, 4)).error).toBe(
      `Rail bridge span is too long (max ${BRIDGE_RULES.maxSpan} tiles).`,
    );

    // Grade gap between ends is limited.
    const grade = makeState({
      heights: [
        [3, 4, 1],
        [4, 4, 1],
        [5, 4, 1],
        [6, 4, 3],
      ],
      rail: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(checkRailBridge(grade, tile(2, 4), tile(6, 4)).error).toBe(
      'Rail bridge ends are too far apart in height.',
    );

    // Gap ground must be water or low ground.
    const high = makeState({
      heights: [
        [3, 4, 0],
        [4, 4, 2],
        [5, 4, 0],
      ],
      rail: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(checkRailBridge(high, tile(2, 4), tile(6, 4)).error).toBe(
      'Rail bridge can only cross water or low ground.',
    );

    // Not enough money.
    const poor = railBridgeState(100);
    expect(buildRailBridge(poor, tile(2, 4), tile(6, 4))).toEqual({
      ok: false,
      error: 'Not enough money.',
    });

    // Remove by id.
    const removed = removeRailBridge(state, 1);
    expect(removed).toEqual({ ok: true, removed: [1] });
    expect(listRailBridges(state).length).toBe(0);
    expect(removeRailBridge(state, 99)).toEqual({ ok: true, removed: [] });
    expect(removeRailBridge(state, 1.5)).toEqual({
      ok: false,
      error: 'Invalid rail bridge id.',
      removed: [],
    });
  });

  test('rail tunnels use road grade, cover and cost rules at 2x road cost', () => {
    expect(RAIL_TUNNEL_RULES.costMultiplier).toBe(2);
    expect(RAIL_TUNNEL_RULES.maxLength).toBe(TUNNEL_RULES.maxLength);
    expect(RAIL_TUNNEL_RULES.maxPortalGradeSteps).toBe(TUNNEL_RULES.maxPortalGradeSteps);
    expect(RAIL_TUNNEL_RULES.minCover).toBe(TUNNEL_RULES.minCover);
    expect(RAIL_TUNNEL_RULES.maxCost).toBe(2 * TUNNEL_RULES.maxCost);
    expect(railTunnelCost(3, 3)).toBe(2 * tunnelCost(3, 3));
    expect(railTunnelCost(3, 3)).toBe(2 * (500 + 150 * 3 + 100 * 3));

    const state = railTunnelState();
    const check = checkRailTunnel(state, tile(2, 4), tile(6, 4));
    expect(check.ok).toBe(true);
    expect(check.axis).toBe('horizontal');
    expect(check.length).toBe(3);
    expect(check.portalHeight).toBe(1);
    expect(check.hillHeight).toBe(3);
    expect(check.cost).toBe(2500);
    expect(check.interiorTiles).toEqual([tile(3, 4), tile(4, 4), tile(5, 4)]);
    expect(canPlaceRailTunnel(state, tile(2, 4), tile(6, 4))).toBe(true);

    const moneyBefore = state.money;
    const spendBefore = state.buildSpend;
    const built = buildRailTunnel(state, tile(2, 4), tile(6, 4));
    expect(built.ok).toBe(true);
    expect(built.cost).toBe(2500);
    expect(built.tunnel?.id).toBe(1);
    expect(state.money).toBe(moneyBefore - 2500);
    expect(state.buildSpend).toBe(spendBefore + 2500);
    expect(listRailTunnels(state).length).toBe(1);
    expect(getRailTunnelAt(state, 4, 4)?.id).toBe(1);
    expect(isRailTunnelInteriorTile(state, 4, 4)).toBe(true);
    expect(isRailTunnelInteriorTile(state, 2, 4)).toBe(false);

    // Overlap is rejected.
    expect(checkRailTunnel(state, tile(2, 4), tile(6, 4)).error).toBe(
      'Rail tunnel overlaps an existing rail tunnel.',
    );

    // No hill.
    const flat = makeState({
      rail: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(checkRailTunnel(flat, tile(2, 4), tile(6, 4)).error).toBe(
      'Rail tunnel can only pass through a hill.',
    );

    // No rail portals.
    const noRail = makeState({
      heights: [
        [3, 4, 3],
        [4, 4, 3],
        [5, 4, 3],
      ],
    });
    expect(checkRailTunnel(noRail, tile(2, 4), tile(6, 4)).error).toBe(
      'Rail tunnel portals need rail track.',
    );

    // Portal grade gap is limited.
    const grade = makeState({
      fill: 4,
      heights: [
        [2, 4, 2],
        [3, 4, 4],
        [4, 4, 5],
        [5, 4, 5],
        [6, 4, 4],
      ],
      rail: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(checkRailTunnel(grade, tile(2, 4), tile(6, 4)).error).toBe(
      'Rail tunnel portals are too far apart in height.',
    );

    // Cost cap is 2x the road tunnel cap.
    const tall = makeState({
      fill: 16,
      heights: [
        [3, 4, 18],
        [4, 4, 20],
        [5, 4, 18],
      ],
      rail: [
        [2, 4],
        [6, 4],
      ],
    });
    expect(checkRailTunnel(tall, tile(2, 4), tile(6, 4)).error).toBe(
      'Rail tunnel cost is too high.',
    );

    // Not enough money.
    const poor = railTunnelState(100);
    expect(buildRailTunnel(poor, tile(2, 4), tile(6, 4))).toEqual({
      ok: false,
      error: 'Not enough money.',
    });

    // Remove by id.
    expect(removeRailTunnel(state, 1)).toEqual({ ok: true, removed: [1] });
    expect(listRailTunnels(state).length).toBe(0);
    expect(removeRailTunnel(state, 99)).toEqual({ ok: true, removed: [] });
    expect(removeRailTunnel(state, 1.5)).toEqual({
      ok: false,
      error: 'Invalid rail tunnel id.',
      removed: [],
    });
  });

  test('boats pass under rail bridges over water', () => {
    const state = railBridgeState();
    const before = findWaterPath(state, tile(3, 4), tile(5, 4), { draft: 0 });
    expect(before).not.toBeNull();
    expect(before?.path.map((entry) => `${entry.x},${entry.y}`)).toEqual([
      '3,4',
      '4,4',
      '5,4',
    ]);

    const built = buildRailBridge(state, tile(2, 4), tile(6, 4));
    expect(built.ok).toBe(true);

    // The water tile under the deck stays open: the boat path is the same.
    expect(railBridgeBlocksWater(state, 4, 4)).toBe(false);
    expect(railBridgeBlocksWater(state, 2, 4)).toBe(false);
    expect(railBridgeClearanceAt(state, 4, 4)).toBe(1);
    expect(railBridgeClearanceAt(state, 2, 4)).toBeNull();
    expect(railBridgeClearanceAt(state, 4, 4)!).toBeGreaterThanOrEqual(
      RAIL_BRIDGE_RULES.minClearance,
    );

    const after = findWaterPath(state, tile(3, 4), tile(5, 4), { draft: 0 });
    expect(after).not.toBeNull();
    expect(after?.path.map((entry) => `${entry.x},${entry.y}`)).toEqual([
      '3,4',
      '4,4',
      '5,4',
    ]);
    expect(after?.steps).toBe(before?.steps);
  });

  test('rail tracks cross a road at grade and the crossing list follows the tiles', () => {
    const state = makeState({ roads: [[4, 4]] });
    expect(isRailCrossing(state, 4, 4)).toBe(false);

    const built = buildRailCrossing(state, 4, 4);
    expect(built.ok).toBe(true);
    expect(built.crossing).toEqual({ id: 1, x: 4, y: 4 });
    expect(isRailCrossing(state, 4, 4)).toBe(true);
    expect(state.roads[4 * 9 + 4]).toBe(true);
    expect(listRailCrossings(state)).toEqual([{ id: 1, x: 4, y: 4 }]);
    expect(isRailCrossingState(state.railCrossings)).toBe(true);
    expect(state.railCrossings?.nextId).toBe(2);

    // A tile without a road cannot be a crossing.
    const noRoad = buildRailCrossing(state, 5, 4);
    expect(noRoad.ok).toBe(false);
    expect(noRoad.error).toBe('Rail crossing needs a road on this tile.');

    // A tile that already has rail cannot be a crossing again.
    const again = buildRailCrossing(state, 4, 4);
    expect(again.ok).toBe(false);
    expect(again.error).toBe('Rail track already exists here.');

    // Removing the rail keeps the road and drops the crossing.
    const removed = removeRailCrossing(state, 4, 4);
    expect(removed.ok).toBe(true);
    expect(isRailCrossing(state, 4, 4)).toBe(false);
    expect(state.roads[4 * 9 + 4]).toBe(true);
    expect(listRailCrossings(state)).toEqual([]);
    expect(state.railCrossings?.locks).toEqual({});

    // Sync keeps stable ids for crossings that stay.
    const two = makeState({
      roads: [
        [4, 4],
        [4, 5],
      ],
    });
    buildRailCrossing(two, 4, 4);
    buildRailCrossing(two, 4, 5);
    expect(listRailCrossings(two).map((crossing) => crossing.id)).toEqual([1, 2]);
    removeRailCrossing(two, 4, 4);
    expect(listRailCrossings(two)).toEqual([{ id: 2, x: 4, y: 5 }]);
    expect(createRailCrossingState()).toEqual({
      version: 1,
      nextId: 1,
      crossings: [],
      locks: {},
    });
    expect(syncRailCrossings(two).crossings.length).toBe(1);
  });

  test('road and rail traffic alternate at a crossing by block rule', () => {
    const state = makeState({ roads: [[4, 4]] });
    buildRailCrossing(state, 4, 4);

    // Road goes first.
    const road1 = requestCrossing(state, 4, 4, 'road', 'truck-1', 10);
    expect(road1).toEqual({ ok: true, granted: true, holder: 'road', waiting: 0 });
    // Same vehicle asking again keeps the crossing.
    expect(requestCrossing(state, 4, 4, 'road', 'truck-1', 11).granted).toBe(true);

    // Rail waits while road holds the block.
    const rail1 = requestCrossing(state, 4, 4, 'rail', 'train-1', 12);
    expect(rail1.ok).toBe(true);
    expect(rail1.granted).toBe(false);
    expect(rail1.holder).toBe('road');
    expect(rail1.waiting).toBe(1);
    // A second request from the same train does not queue twice.
    expect(requestCrossing(state, 4, 4, 'rail', 'train-1', 13).waiting).toBe(1);

    // A second road truck queues behind the rail train.
    const road2 = requestCrossing(state, 4, 4, 'road', 'truck-2', 14);
    expect(road2.granted).toBe(false);
    expect(road2.waiting).toBe(2);

    const status = crossingStatus(state, 4, 4);
    expect(status?.holder).toBe('road');
    expect(status?.holderVehicle).toBe('truck-1');
    expect(status?.waiting.map((waiter) => waiter.vehicleId)).toEqual(['train-1', 'truck-2']);

    // Wrong vehicle cannot release the block.
    expect(releaseCrossing(state, 4, 4, 'road', 'truck-2')).toEqual({
      ok: true,
      released: false,
      next: null,
    });

    // Road leaves: rail goes next (alternation), not the waiting road truck.
    const first = releaseCrossing(state, 4, 4, 'road', 'truck-1');
    expect(first.ok).toBe(true);
    expect(first.released).toBe(true);
    expect(first.next).toEqual({ kind: 'rail', vehicleId: 'train-1', tick: 12 });
    expect(crossingStatus(state, 4, 4)?.holder).toBe('rail');
    expect(crossingStatus(state, 4, 4)?.holderVehicle).toBe('train-1');

    // A new rail train waits behind the road truck now.
    const rail2 = requestCrossing(state, 4, 4, 'rail', 'train-2', 20);
    expect(rail2.granted).toBe(false);
    expect(rail2.waiting).toBe(2);

    // Rail leaves: road goes next.
    const second = releaseCrossing(state, 4, 4, 'rail', 'train-1');
    expect(second.next).toEqual({ kind: 'road', vehicleId: 'truck-2', tick: 14 });
    expect(crossingStatus(state, 4, 4)?.holder).toBe('road');

    // Road leaves: rail goes next again.
    const third = releaseCrossing(state, 4, 4, 'road', 'truck-2');
    expect(third.next).toEqual({ kind: 'rail', vehicleId: 'train-2', tick: 20 });

    // Last one leaves: crossing is free.
    const last = releaseCrossing(state, 4, 4, 'rail', 'train-2');
    expect(last).toEqual({ ok: true, released: true, next: null });
    expect(crossingStatus(state, 4, 4)?.holder).toBeNull();
    expect(crossingStatus(state, 4, 4)?.last).toBe('rail');

    // With one kind waiting, that kind goes next even if it went last.
    requestCrossing(state, 4, 4, 'rail', 'train-3', 30);
    requestCrossing(state, 4, 4, 'rail', 'train-4', 31);
    expect(crossingStatus(state, 4, 4)?.waiting.length).toBe(1);
    expect(releaseCrossing(state, 4, 4, 'rail', 'train-3').next).toEqual({
      kind: 'rail',
      vehicleId: 'train-4',
      tick: 31,
    });

    // No crossing at a plain tile.
    expect(requestCrossing(state, 0, 0, 'road', 'truck-9')).toEqual({
      ok: false,
      error: 'No rail crossing here.',
      granted: false,
    });
    expect(releaseCrossing(state, 0, 0, 'road', 'truck-9')).toEqual({
      ok: false,
      error: 'No rail crossing here.',
      released: false,
    });
    expect(crossingStatus(state, 0, 0)).toBeNull();
    expect(requestCrossing(state, 4, 4, 'boat' as never, 'ship-1').ok).toBe(false);
    expect(requestCrossing(state, 4, 4, 'road', '').ok).toBe(false);
  });

  test('rail bridge, tunnel and crossing state round trips through JSON', () => {
    const state = railBridgeState();
    buildRailBridge(state, tile(2, 4), tile(6, 4));
    const tunnel = railTunnelState();
    buildRailTunnel(tunnel, tile(2, 4), tile(6, 4));
    state.railTunnels = tunnel.railTunnels;
    const copy = JSON.parse(JSON.stringify(state)) as GameState;
    expect(listRailBridges(copy).length).toBe(1);
    expect(listRailBridges(copy)[0].cost).toBe(660);
    expect(listRailTunnels(copy).length).toBe(1);
    expect(listRailTunnels(copy)[0].cost).toBe(2500);
    expect(getRailBridgeAt(copy, 4, 4)?.id).toBe(1);
    expect(getRailTunnelAt(copy, 4, 4)?.id).toBe(1);

    const crossing = makeState({ roads: [[4, 4]] });
    buildRailCrossing(crossing, 4, 4);
    requestCrossing(crossing, 4, 4, 'road', 'truck-1', 5);
    requestCrossing(crossing, 4, 4, 'rail', 'train-1', 6);
    const crossingCopy = JSON.parse(JSON.stringify(crossing)) as GameState;
    expect(listRailCrossings(crossingCopy)).toEqual([{ id: 1, x: 4, y: 4 }]);
    const status = crossingStatus(crossingCopy, 4, 4);
    expect(status?.holder).toBe('road');
    expect(status?.waiting.map((waiter) => waiter.vehicleId)).toEqual(['train-1']);
    expect(releaseCrossing(crossingCopy, 4, 4, 'road', 'truck-1').next?.vehicleId).toBe(
      'train-1',
    );
  });
});
