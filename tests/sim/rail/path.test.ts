import { describe, expect, test } from 'bun:test';
import { PATHFIND_RULES } from '../../../src/sim/roads/pathfinding';
import { buildRailLine, buildRailTile, getRailGraph, RAIL_GRAPH_RULES } from '../../../src/sim/rail/graph';
import {
  BlockOccupancy,
  RAIL_PATH_CACHE_LIMIT,
  RailBlockController,
  RailPathCache,
  TRAIN_HILL_MAX,
  TRAIN_HILL_MIN,
  effectiveTrainHill,
  findTrainPath,
} from '../../../src/sim/rail/path';
import type { GameState } from '../../../src/sim/types';

interface MapOptions {
  size?: number;
  fill?: number;
  heights?: ReadonlyArray<readonly [number, number, number]>;
  money?: number;
}

function makeState(options: MapOptions = {}): GameState {
  const size = options.size ?? 9;
  const fill = options.fill ?? 1;
  const heights = new Array<number>(size * size).fill(fill);
  for (const [x, y, height] of options.heights ?? []) heights[y * size + x] = height;
  return {
    mapSize: size,
    heights,
    money: options.money ?? 10_000,
    buildSpend: 0,
    nextId: 1,
  } as unknown as GameState;
}

function flatLineState(): GameState {
  const state = makeState({ fill: 1 });
  expect(buildRailLine(state, { x: 1, y: 4 }, { x: 6, y: 4 }).ok).toBe(true);
  return state;
}

describe('RD-016 rail pathfinding and blocks', () => {
  test('effectiveTrainHill reduces the loco hill with loaded wagons over pullFree', () => {
    expect(TRAIN_HILL_MIN).toBe(1);
    expect(TRAIN_HILL_MAX).toBe(5);
    expect(effectiveTrainHill(3, 0, 0)).toBe(3);
    expect(effectiveTrainHill(3, 2, 2)).toBe(3);
    expect(effectiveTrainHill(3, 3, 2)).toBe(2);
    expect(effectiveTrainHill(3, 6, 2)).toBe(2);
    expect(effectiveTrainHill(3, 7, 2)).toBe(1);
    expect(effectiveTrainHill(3, 30, 2)).toBe(1);
    expect(effectiveTrainHill(1, 10, 0)).toBe(1);
    expect(effectiveTrainHill(5, 0, 0)).toBe(5);
    expect(effectiveTrainHill(5, 13, 0)).toBe(1);
    expect(effectiveTrainHill(4, 8, 0)).toBe(2);
    expect(effectiveTrainHill(2.9, 0, 0)).toBe(2);
    expect(effectiveTrainHill(Number.NaN, 1, 0)).toBe(1);
    expect(effectiveTrainHill(3, -5, 0)).toBe(3);
    expect(effectiveTrainHill(3, 5, -2)).toBe(1);
    expect(effectiveTrainHill(9, 0, 0)).toBe(5);
  });

  test('findTrainPath uses turn costs, grade costs and the effective train hill rating', () => {
    const state = flatLineState();
    const graph = getRailGraph(state);
    const base = RAIL_GRAPH_RULES.baseEdgeCost;
    const perGrade = RAIL_GRAPH_RULES.slopeCostPerGrade;

    const path = findTrainPath(graph, { x: 1, y: 4 }, { x: 6, y: 4 }, { locoHill: 3 });
    expect(path).not.toBeNull();
    expect(path!.path.map((tile) => tile.x)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(path!.path.every((tile) => tile.y === 4)).toBe(true);
    expect(path!.edges).toHaveLength(5);
    expect(path!.directions).toEqual(['east', 'east', 'east', 'east', 'east']);
    expect(path!.hillPower).toBe(3);
    expect(path!.cost).toBe(5 * base);
    expect(path!.breakdown).toEqual({ step: 5 * base, slope: 0, turn: 0, total: 5 * base });
    expect(path!.blocks).toEqual([1]);
    expect(path!.graphVersion).toBe(graph.graphVersion);
    expect(path!.cached).toBe(false);
    expect(path!.expanded).toBeGreaterThan(0);
    expect(Object.isFrozen(path)).toBe(true);
    expect(Object.isFrozen(path!.path)).toBe(true);
    expect(Object.isFrozen(path!.path[0])).toBe(true);

    // Start equals goal: one tile, zero cost, still reports its block.
    const same = findTrainPath(graph, { x: 3, y: 4 }, { x: 3, y: 4 });
    expect(same).not.toBeNull();
    expect(same!.path).toEqual([{ x: 3, y: 4 }]);
    expect(same!.edges).toEqual([]);
    expect(same!.cost).toBe(0);
    expect(same!.blocks).toEqual([1]);
    expect(same!.expanded).toBe(0);

    // Missing rail or disconnected targets give null.
    expect(findTrainPath(graph, { x: 0, y: 0 }, { x: 6, y: 4 })).toBeNull();
    expect(findTrainPath(graph, { x: 1, y: 4 }, { x: 8, y: 8 })).toBeNull();
    expect(findTrainPath(graph, { x: 1, y: 4 }, { x: 1, y: 4 }, { hillPower: Number.NaN })).not.toBeNull();

    const disconnected = makeState();
    expect(buildRailLine(disconnected, { x: 1, y: 1 }, { x: 3, y: 1 }).ok).toBe(true);
    expect(buildRailLine(disconnected, { x: 1, y: 6 }, { x: 3, y: 6 }).ok).toBe(true);
    const twoBlocks = getRailGraph(disconnected);
    expect(twoBlocks.blocks.map((block) => block.id)).toEqual([1, 2]);
    expect(findTrainPath(twoBlocks, { x: 1, y: 1 }, { x: 3, y: 6 })).toBeNull();
    const block2 = findTrainPath(twoBlocks, { x: 3, y: 6 }, { x: 1, y: 6 });
    expect(block2!.blocks).toEqual([2]);
    expect(block2!.cost).toBe(2 * base);

    // L-shaped route: one 90 degree turn costs PATHFIND_RULES.turnCost.
    const corner = makeState();
    expect(buildRailLine(corner, { x: 1, y: 1 }, { x: 1, y: 3 }).ok).toBe(true);
    expect(buildRailLine(corner, { x: 2, y: 3 }, { x: 3, y: 3 }).ok).toBe(true);
    const cornerGraph = getRailGraph(corner);
    const turned = findTrainPath(cornerGraph, { x: 1, y: 1 }, { x: 3, y: 3 });
    expect(turned).not.toBeNull();
    expect(turned!.directions).toEqual(['south', 'south', 'east', 'east']);
    expect(turned!.breakdown).toEqual({
      step: 4 * base,
      slope: 0,
      turn: PATHFIND_RULES.turnCost,
      total: 4 * base + PATHFIND_RULES.turnCost,
    });
    expect(turned!.blocks).toEqual([1]);
    const expensiveTurn = findTrainPath(
      cornerGraph,
      { x: 1, y: 1 },
      { x: 3, y: 3 },
      { turnCost: 5 },
    );
    expect(expensiveTurn!.cost).toBe(4 * base + 5);
    expect(expensiveTurn!.breakdown.turn).toBe(5);

    // Grade 2 ramp: loco hill 1 cannot climb, hill 2 can, downhill works either way.
    const ramp = makeState({
      fill: 1,
      heights: [
        [3, 2, 3],
        [4, 2, 3],
      ],
    });
    const built = buildRailLine(ramp, { x: 1, y: 2 }, { x: 4, y: 2 });
    expect(built.ok).toBe(true);
    expect(built.cost).toBe(80 + 140 + 140 + 140);
    const rampGraph = getRailGraph(ramp);
    expect(rampGraph.edgeBetween(2 * 9 + 2, 2 * 9 + 3)!.grade).toBe(2);
    expect(rampGraph.edgeBetween(2 * 9 + 2, 2 * 9 + 3)!.cost).toBe(base + perGrade * 2);

    expect(findTrainPath(rampGraph, { x: 1, y: 2 }, { x: 4, y: 2 }, { hillPower: 1 })).toBeNull();
    expect(findTrainPath(rampGraph, { x: 1, y: 2 }, { x: 4, y: 2 }, { locoHill: 1 })).toBeNull();
    const climbed = findTrainPath(rampGraph, { x: 1, y: 2 }, { x: 4, y: 2 }, { locoHill: 2 });
    expect(climbed).not.toBeNull();
    expect(climbed!.hillPower).toBe(2);
    expect(climbed!.cost).toBe(3 * base + 2 * perGrade);
    expect(climbed!.breakdown).toEqual({
      step: 3 * base,
      slope: 2 * perGrade,
      turn: 0,
      total: 3 * base + 2 * perGrade,
    });

    // Loaded wagons reduce the effective hill rating of a loco with hill 3, pullFree 1.
    expect(
      findTrainPath(rampGraph, { x: 1, y: 2 }, { x: 4, y: 2 }, {
        locoHill: 3,
        loadedWagons: 5,
        pullFree: 1,
      })!.hillPower,
    ).toBe(2);
    expect(
      findTrainPath(rampGraph, { x: 1, y: 2 }, { x: 4, y: 2 }, {
        locoHill: 3,
        loadedWagons: 5,
        pullFree: 1,
      }),
    ).not.toBeNull();
    expect(
      findTrainPath(rampGraph, { x: 1, y: 2 }, { x: 4, y: 2 }, {
        locoHill: 3,
        loadedWagons: 9,
        pullFree: 1,
      }),
    ).toBeNull();

    // Downhill does not need hill power and still pays grade cost.
    const downhill = findTrainPath(rampGraph, { x: 4, y: 2 }, { x: 1, y: 2 }, { hillPower: 1 });
    expect(downhill).not.toBeNull();
    expect(downhill!.directions).toEqual(['west', 'west', 'west']);
    expect(downhill!.cost).toBe(3 * base + 2 * perGrade);
    expect(downhill!.breakdown.slope).toBe(2 * perGrade);

    // Explicit Infinity hill power removes the climb limit.
    expect(
      findTrainPath(rampGraph, { x: 1, y: 2 }, { x: 4, y: 2 }, { hillPower: Infinity })!.hillPower,
    ).toBe(Infinity);
  });

  test('path cache is keyed by graph version, route, hill rating and blocked blocks', () => {
    const state = flatLineState();
    const graph1 = getRailGraph(state);
    const cache = new RailPathCache();
    const from = { x: 1, y: 4 };
    const to = { x: 6, y: 4 };

    const first = findTrainPath(graph1, from, to, { locoHill: 3, cache });
    expect(first!.cached).toBe(false);
    expect(cache.size).toBe(1);
    const second = findTrainPath(graph1, from, to, { locoHill: 3, cache });
    expect(second!.cached).toBe(true);
    expect(second!.path).toEqual(first!.path);
    expect(second!.cost).toBe(first!.cost);
    expect(second!.graphVersion).toBe(first!.graphVersion);
    expect(second).not.toBe(first);
    expect(cache.size).toBe(1);

    // Different route, hill rating and graph version produce different keys.
    const keyBase = cache.key(1, from, to, 3, []);
    expect(cache.key(1, from, to, 3, [])).toBe(keyBase);
    expect(cache.key(1, from, to, 3, [2, 1])).toBe(cache.key(1, from, to, 3, [1, 2]));
    expect(cache.key(2, from, to, 3, [])).not.toBe(keyBase);
    expect(cache.key(1, from, { x: 5, y: 4 }, 3, [])).not.toBe(keyBase);
    expect(cache.key(1, from, to, 5, [])).not.toBe(keyBase);
    expect(cache.key(1, from, to, 3, [1])).not.toBe(keyBase);
    expect(cache.key(1, from, to, Infinity, [])).toContain('|hinf|');

    const shorter = findTrainPath(graph1, from, { x: 5, y: 4 }, { locoHill: 3, cache });
    expect(shorter!.cached).toBe(false);
    expect(shorter!.cost).toBe(4 * RAIL_GRAPH_RULES.baseEdgeCost);
    expect(cache.size).toBe(2);

    const stronger = findTrainPath(graph1, from, to, { locoHill: 5, cache });
    expect(stronger!.cached).toBe(false);
    expect(cache.size).toBe(3);

    // Building rail bumps graphVersion, so new searches miss and syncVersion drops old keys.
    expect(buildRailTile(state, 7, 4).ok).toBe(true);
    const graph2 = getRailGraph(state);
    expect(graph2.graphVersion).toBe(graph1.graphVersion + 1);
    expect(cache.syncVersion(graph2.graphVersion)).toBe(3);
    expect(cache.size).toBe(0);
    const afterBuild = findTrainPath(graph2, from, to, { locoHill: 3, cache });
    expect(afterBuild!.cached).toBe(false);
    expect(afterBuild!.graphVersion).toBe(graph2.graphVersion);
    expect(afterBuild!.path).toEqual(first!.path);
    expect(cache.size).toBe(1);
    expect(cache.has(cache.key(graph2.graphVersion, from, to, 3, []))).toBe(true);
    expect(cache.get(cache.key(graph2.graphVersion, from, to, 3, []))).not.toBeNull();

    // Blocked-block signature is part of the key and a blocked search is not cached.
    const controller = new RailBlockController();
    expect(controller.requestEntry(10, 1)).toBe('enter');
    const blockedCache = new RailPathCache();
    expect(
      findTrainPath(graph2, from, to, { locoHill: 3, cache: blockedCache, occupancy: controller, trainId: 20 }),
    ).toBeNull();
    expect(blockedCache.size).toBe(0);
    const own = findTrainPath(graph2, from, to, {
      locoHill: 3,
      cache: blockedCache,
      occupancy: controller,
      trainId: 10,
    });
    expect(own!.cached).toBe(false);
    expect(blockedCache.size).toBe(1);
    expect(controller.releaseBlock(10, 1)).toEqual([]);
    const afterRelease = findTrainPath(graph2, from, to, {
      locoHill: 3,
      cache: blockedCache,
      occupancy: controller,
      trainId: 20,
    });
    // After the release the key matches the owner's path again, so it is a cache hit.
    expect(afterRelease!.cached).toBe(true);
    expect(afterRelease!.path).toEqual(own!.path);
    expect(blockedCache.size).toBe(1);

    // Cache clear and size limit.
    cache.clear();
    expect(cache.size).toBe(0);
    const tiny = new RailPathCache();
    for (let i = 0; i < RAIL_PATH_CACHE_LIMIT + 5; i++) {
      tiny.set(tiny.key(1, { x: i, y: 0 }, { x: i + 1, y: 0 }, 3, []), first!);
    }
    expect(tiny.size).toBe(RAIL_PATH_CACHE_LIMIT);
    expect(tiny.get(tiny.key(1, { x: 0, y: 0 }, { x: 1, y: 0 }, 3, []))).toBeNull();
    expect(
      tiny.get(tiny.key(1, { x: RAIL_PATH_CACHE_LIMIT + 4, y: 0 }, { x: RAIL_PATH_CACHE_LIMIT + 5, y: 0 }, 3, [])),
    ).not.toBeNull();
  });

  test('automatic blocks stop a second train and the queue grants the block when the first leaves', () => {
    const state = flatLineState();
    const graph = getRailGraph(state);
    const from = { x: 1, y: 4 };
    const to = { x: 6, y: 4 };

    // Direct occupancy table.
    const occupancy = new BlockOccupancy();
    expect(occupancy.claim(1, 10)).toBe(true);
    expect(occupancy.claim(1, 20)).toBe(false);
    expect(occupancy.claim(0, 10)).toBe(false);
    expect(occupancy.claim(1, 0)).toBe(false);
    expect(occupancy.holder(1)).toBe(10);
    expect(occupancy.isOccupied(1)).toBe(true);
    expect(occupancy.isOccupied(1, 10)).toBe(false);
    expect(occupancy.isOccupied(1, 20)).toBe(true);
    expect(occupancy.isOccupied(2)).toBe(false);
    expect(occupancy.blockedBlocks(10)).toEqual([]);
    expect(occupancy.blockedBlocks(20)).toEqual([1]);
    expect(occupancy.blockedBlocks()).toEqual([1]);
    expect(occupancy.occupiedBlocks()).toEqual([1]);
    expect(occupancy.release(1, 20)).toBe(false);
    expect(occupancy.claim(2, 10)).toBe(true);
    expect(occupancy.blockedBlocks(20)).toEqual([1, 2]);
    expect(occupancy.releaseAll(10)).toEqual([1, 2]);
    expect(occupancy.blockedBlocks()).toEqual([]);
    expect(occupancy.release(1, 10)).toBe(false);

    // Queue: train 10 holds block 1, trains 20 and 30 wait in FIFO order.
    const controller = new RailBlockController();
    expect(controller.requestEntry(0, 1)).toBe('wait');
    expect(controller.requestEntry(10, 0)).toBe('wait');
    expect(controller.requestEntry(10, 1)).toBe('enter');
    expect(controller.holder(1)).toBe(10);
    expect(controller.requestEntry(20, 1)).toBe('wait');
    expect(controller.requestEntry(30, 1)).toBe('wait');
    expect(controller.waiting(1)).toEqual([20, 30]);
    expect(controller.waitingCount(1)).toBe(2);
    expect(controller.positionOf(20, 1)).toBe(0);
    expect(controller.positionOf(30, 1)).toBe(1);
    expect(controller.positionOf(40, 1)).toBe(-1);
    // Asking again does not duplicate the waiter; the holder re-entering stays 'enter'.
    expect(controller.requestEntry(20, 1)).toBe('wait');
    expect(controller.requestEntry(10, 1)).toBe('enter');
    expect(controller.waiting(1)).toEqual([20, 30]);

    // The second train waits: the block blocks its path search while train 10 holds it.
    expect(controller.isOccupied(1, 20)).toBe(true);
    expect(controller.isOccupied(1, 10)).toBe(false);
    expect(
      findTrainPath(graph, from, to, { occupancy: controller, trainId: 20 }),
    ).toBeNull();
    expect(findTrainPath(graph, from, to, { occupancy: controller, trainId: null })).toBeNull();
    const ownerPath = findTrainPath(graph, from, to, { occupancy: controller, trainId: 10 });
    expect(ownerPath).not.toBeNull();
    expect(ownerPath!.blocks).toEqual([1]);

    // A path in another automatic block is not blocked by block 1.
    expect(buildRailLine(state, { x: 1, y: 7 }, { x: 4, y: 7 }).ok).toBe(true);
    const twoBlocks = getRailGraph(state);
    expect(twoBlocks.blocks.map((block) => block.id)).toEqual([1, 2]);
    expect(controller.requestEntry(40, 2)).toBe('enter');
    expect(
      findTrainPath(twoBlocks, { x: 1, y: 7 }, { x: 4, y: 7 }, { occupancy: controller, trainId: 50 }),
    ).toBeNull();
    expect(controller.releaseBlock(40, 2)).toEqual([]);
    // Block 1 is still held by train 10, but train 20 can run in the free block 2.
    const otherBlockPath = findTrainPath(
      twoBlocks,
      { x: 1, y: 7 },
      { x: 4, y: 7 },
      { occupancy: controller, trainId: 20 },
    );
    expect(otherBlockPath).not.toBeNull();
    expect(otherBlockPath!.blocks).toEqual([2]);

    // Train 10 leaves block 1: the block goes to waiting train 20, which continues.
    expect(controller.releaseBlock(10, 1)).toEqual([20]);
    expect(controller.holder(1)).toBe(20);
    expect(controller.waiting(1)).toEqual([30]);
    expect(controller.waitingCount(1)).toBe(1);
    expect(controller.releaseBlock(10, 1)).toEqual([]);
    const secondPath = findTrainPath(graph, from, to, { occupancy: controller, trainId: 20 });
    expect(secondPath).not.toBeNull();
    expect(secondPath!.blocks).toEqual([1]);

    // When train 20 leaves, train 30 gets its turn, then the block becomes free.
    expect(controller.releaseBlock(20, 1)).toEqual([30]);
    expect(controller.holder(1)).toBe(30);
    expect(controller.waiting(1)).toEqual([]);
    expect(controller.waitingCount(1)).toBe(0);
    expect(controller.releaseBlock(30, 1)).toEqual([]);
    expect(controller.holder(1)).toBeNull();
    expect(controller.isOccupied(1)).toBe(false);
    expect(controller.requestEntry(50, 1)).toBe('enter');
    expect(controller.releaseBlock(50, 1)).toEqual([]);

    // releaseAll reports each grant; abandon removes a waiting train from the queue.
    expect(controller.requestEntry(60, 1)).toBe('enter');
    expect(controller.requestEntry(70, 1)).toBe('wait');
    expect(controller.releaseAll(60)).toEqual([{ blockId: 1, granted: 70 }]);
    expect(controller.holder(1)).toBe(70);
    expect(controller.requestEntry(80, 1)).toBe('wait');
    controller.abandon(80);
    expect(controller.waiting(1)).toEqual([]);
    expect(controller.holder(1)).toBe(70);
    controller.abandon(70);
    expect(controller.holder(1)).toBeNull();
    expect(controller.waiting(1)).toEqual([]);
    controller.clear();
    expect(controller.holder(1)).toBeNull();
    expect(controller.waitingCount(1)).toBe(0);
  });
});
