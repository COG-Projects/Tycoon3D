import { describe, expect, test } from 'bun:test';
import { buildRailLine, buildRailTile, getRailGraph } from '../../../src/sim/rail/graph';
import { findTrainPath, RailBlockController, RailPathCache } from '../../../src/sim/rail/path';
import { RailReservationQueue, RailReservationTable } from '../../../src/sim/rail/reservations';
import { buildRailSignal } from '../../../src/sim/rail/signals';
import type { GameState, TileCoord } from '../../../src/sim/types';

function tileKey(tile: Readonly<TileCoord>): string {
  return `${tile.x},${tile.y}`;
}

function makeState(size = 15): GameState {
  return {
    mapSize: size,
    heights: new Array<number>(size * size).fill(1),
    roads: new Array<boolean>(size * size).fill(false),
    money: 100_000,
    buildSpend: 0,
    nextId: 1,
  } as unknown as GameState;
}

// Y junction at (5,7): west arm x=1..4 on y=7, east arm x=6..10 on y=7, north arm
// x=5, y=3..6. A separate straight side line at y=12 does not touch the junction.
function buildYState(): GameState {
  const state = makeState();
  expect(buildRailLine(state, { x: 1, y: 7 }, { x: 4, y: 7 }).ok).toBe(true);
  expect(buildRailLine(state, { x: 6, y: 7 }, { x: 10, y: 7 }).ok).toBe(true);
  expect(buildRailLine(state, { x: 5, y: 3 }, { x: 5, y: 6 }).ok).toBe(true);
  expect(buildRailTile(state, 5, 7).ok).toBe(true);
  expect(buildRailLine(state, { x: 1, y: 12 }, { x: 5, y: 12 }).ok).toBe(true);
  return state;
}

// Straight line x=1..6 on y=4 with an upper loop x=2..5 on y=3.
function buildLoopState(): GameState {
  const state = makeState(9);
  expect(buildRailLine(state, { x: 1, y: 4 }, { x: 6, y: 4 }).ok).toBe(true);
  expect(buildRailLine(state, { x: 2, y: 3 }, { x: 5, y: 3 }).ok).toBe(true);
  return state;
}

describe('RD-030 rail path reservations through junctions and one-way rail', () => {
  test('reservation table reserves tiles, rejects conflicts atomically and releases tiles', () => {
    const table = new RailReservationTable();
    expect(table.tileCount).toBe(0);
    expect(table.trainCount).toBe(0);
    expect(table.reservations()).toEqual([]);
    expect(table.signature()).toBe('');

    const first = table.reserve(10, [{ x: 1, y: 7 }, { x: 2, y: 7 }]);
    expect(first.ok).toBe(true);
    expect(first.error).toBeUndefined();
    expect(first.conflicts).toEqual([]);
    expect(first.reservation?.trainId).toBe(10);
    expect(first.reservation?.tiles).toEqual([{ x: 1, y: 7 }, { x: 2, y: 7 }]);
    expect(first.reservation?.path).toBeNull();
    expect(first.reservation?.graphVersion).toBeNull();
    expect(first.reservation?.blocks).toEqual([]);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.reservation)).toBe(true);
    expect(Object.isFrozen(first.reservation!.tiles)).toBe(true);
    expect(Object.isFrozen(first.reservation!.tiles[0])).toBe(true);
    expect(table.tileCount).toBe(2);
    expect(table.trainCount).toBe(1);
    expect(table.holderAt(1, 7)).toBe(10);
    expect(table.holderAt(3, 7)).toBeNull();
    expect(table.holderAt(1.5, 7)).toBeNull();
    expect(table.isReserved(2, 7)).toBe(true);
    expect(table.isReserved(2, 7, 10)).toBe(false);
    expect(table.isReserved(2, 7, 20)).toBe(true);
    expect(table.isReserved(2, 7, null)).toBe(true);
    expect(table.isReserved(9, 9)).toBe(false);
    expect(table.isReserved(9.5, 9)).toBe(false);
    expect(table.signature()).toBe('1,7=10;2,7=10');

    // Conflicts are listed in path order, one entry per tile, ignoring the train's own tiles.
    expect(
      table.conflicts(20, [
        { x: 2, y: 7 },
        { x: 3, y: 7 },
        { x: 1, y: 7 },
        { x: 2, y: 7 },
      ]),
    ).toEqual([
      { x: 2, y: 7, holder: 10 },
      { x: 1, y: 7, holder: 10 },
    ]);
    expect(table.conflicts(10, [{ x: 1, y: 7 }, { x: 2, y: 7 }])).toEqual([]);
    expect(table.canReserve(20, [{ x: 2, y: 5 }])).toBe(true);
    expect(table.canReserve(20, [{ x: 2, y: 7 }])).toBe(false);
    expect(table.canReserve(10, [{ x: 2, y: 7 }])).toBe(true);
    expect(table.canReserve(0, [{ x: 2, y: 7 }])).toBe(false);
    expect(table.canReserve(20, [])).toBe(false);

    // A conflicting reserve changes nothing.
    const blocked = table.reserve(20, [{ x: 2, y: 7 }, { x: 3, y: 7 }]);
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toBe('Path is reserved by another train.');
    expect(blocked.reservation).toBeNull();
    expect(blocked.conflicts).toEqual([{ x: 2, y: 7, holder: 10 }]);
    expect(table.holderAt(3, 7)).toBeNull();
    expect(table.trainCount).toBe(1);

    // A disjoint reserve succeeds; the holder's own tiles never conflict with its new path.
    const second = table.reserve(20, [{ x: 3, y: 7 }, { x: 4, y: 7 }]);
    expect(second.ok).toBe(true);
    expect(table.holderAt(3, 7)).toBe(20);
    expect(table.signature()).toBe('1,7=10;2,7=10;3,7=20;4,7=20');
    const replace = table.reserve(10, [{ x: 2, y: 7 }, { x: 3, y: 7 }]);
    expect(replace.ok).toBe(false);
    expect(replace.conflicts).toEqual([{ x: 3, y: 7, holder: 20 }]);
    expect(table.tilesOf(10)).toEqual([{ x: 1, y: 7 }, { x: 2, y: 7 }]);
    expect(table.holderAt(1, 7)).toBe(10);
    const own = table.reserve(10, [{ x: 1, y: 7 }, { x: 2, y: 7 }, { x: 5, y: 5 }]);
    expect(own.ok).toBe(true);
    expect(table.tilesOf(10)).toEqual([{ x: 1, y: 7 }, { x: 2, y: 7 }, { x: 5, y: 5 }]);
    expect(table.holderAt(5, 5)).toBe(10);

    // Partial release drops only the listed tiles owned by the train.
    expect(table.releaseTiles(10, [{ x: 1, y: 7 }])).toBe(1);
    expect(table.holderAt(1, 7)).toBeNull();
    expect(table.tilesOf(10)).toEqual([{ x: 2, y: 7 }, { x: 5, y: 5 }]);
    expect(table.releaseTiles(10, [{ x: 9, y: 9 }])).toBe(0);
    expect(table.releaseTiles(10, [{ x: 3, y: 7 }])).toBe(0);
    expect(table.releaseTiles(99, [{ x: 2, y: 7 }])).toBe(0);
    expect(table.releaseTiles(10, [])).toBe(0);

    // Snapshots are sorted by train id and frozen.
    expect(table.reserve(30, [{ x: 8, y: 2 }]).ok).toBe(true);
    expect(table.reservations().map((reservation) => reservation.trainId)).toEqual([10, 20, 30]);
    expect(Object.isFrozen(table.reservations())).toBe(true);
    expect(Object.isFrozen(table.reservations()[0])).toBe(true);
    expect(Object.isFrozen(table.reservations()[0]!.tiles)).toBe(true);
    expect(Object.isFrozen(table.reservations()[0]!.tiles[0])).toBe(true);
    expect(table.reservationOf(99)).toBeNull();
    expect(table.tilesOf(99)).toEqual([]);

    expect(table.release(20)).toBe(2);
    expect(table.holderAt(3, 7)).toBeNull();
    expect(table.release(20)).toBe(0);
    expect(table.release(10)).toBe(2);
    expect(table.release(30)).toBe(1);
    expect(table.tileCount).toBe(0);
    expect(table.trainCount).toBe(0);
    expect(table.signature()).toBe('');

    // Bad ids and tiles are rejected with clear errors.
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      const result = table.reserve(bad, [{ x: 1, y: 1 }]);
      expect(result.ok).toBe(false);
      expect(result.error).toBe('Train id must be a positive whole number.');
      expect(result.reservation).toBeNull();
    }
    expect(table.reserve(1, []).ok).toBe(false);
    expect(table.reserve(1, [{ x: 1.5, y: 1 }]).ok).toBe(false);
    expect(table.reserve(1, [{ x: -1, y: 1 }]).ok).toBe(false);
    expect(table.reserve(1, [{ x: 1 } as never]).ok).toBe(false);
    expect(table.reserve(1, null as never).ok).toBe(false);
    expect(table.reserve(1, 'tiles' as never).ok).toBe(false);
    const duplicates = table.reserve(5, [{ x: 2, y: 2 }, { x: 2, y: 2 }]);
    expect(duplicates.ok).toBe(true);
    expect(duplicates.reservation?.tiles).toEqual([{ x: 2, y: 2 }]);
    table.clear();
    expect(table.tileCount).toBe(0);
    expect(table.trainCount).toBe(0);
  });

  test('findTrainPath routes around reserved tiles and keys the cache by reservation state and owner', () => {
    const state = buildLoopState();
    const graph = getRailGraph(state);
    const table = new RailReservationTable();
    const cache = new RailPathCache();
    const from = { x: 1, y: 4 };
    const to = { x: 6, y: 4 };
    const straight = ['1,4', '2,4', '3,4', '4,4', '5,4', '6,4'];
    const detour = ['1,4', '2,4', '2,3', '3,3', '4,3', '5,3', '5,4', '6,4'];

    const plain = findTrainPath(graph, from, to);
    expect(plain).not.toBeNull();
    expect(plain!.path.map(tileKey)).toEqual(straight);

    // Tile (3,4) is reserved by train 50: train 60 takes the upper loop around it.
    expect(table.reserve(50, [{ x: 3, y: 4 }]).ok).toBe(true);
    const around = findTrainPath(graph, from, to, { reservations: table, trainId: 60, cache });
    expect(around).not.toBeNull();
    expect(around!.path.map(tileKey)).toEqual(detour);
    expect(around!.cached).toBe(false);
    expect(cache.size).toBe(1);
    const aroundCached = findTrainPath(graph, from, to, { reservations: table, trainId: 60, cache });
    expect(aroundCached!.cached).toBe(true);
    expect(aroundCached!.path.map(tileKey)).toEqual(detour);
    expect(cache.size).toBe(1);

    // The holder may use its own reserved tile; its path is cached separately by owner.
    const own = findTrainPath(graph, from, to, { reservations: table, trainId: 50, cache });
    expect(own!.cached).toBe(false);
    expect(own!.path.map(tileKey)).toEqual(straight);
    expect(cache.size).toBe(2);
    const ownAgain = findTrainPath(graph, from, to, { reservations: table, trainId: 50, cache });
    expect(ownAgain!.cached).toBe(true);
    expect(ownAgain!.path.map(tileKey)).toEqual(straight);

    // Another train cannot start or end on a tile reserved by train 50.
    expect(
      findTrainPath(graph, { x: 3, y: 4 }, to, { reservations: table, trainId: 60 }),
    ).toBeNull();
    expect(
      findTrainPath(graph, from, { x: 3, y: 4 }, { reservations: table, trainId: 60 }),
    ).toBeNull();
    expect(
      findTrainPath(graph, { x: 3, y: 4 }, to, { reservations: table, trainId: 50 }),
    ).not.toBeNull();
    const anonymous = findTrainPath(graph, from, to, { reservations: table, trainId: null });
    expect(anonymous).not.toBeNull();
    expect(anonymous!.path.map(tileKey)).toEqual(detour);

    // Releasing the tile returns the straight path and changes the cache signature.
    expect(table.release(50)).toBe(1);
    const cleared = findTrainPath(graph, from, to, { reservations: table, trainId: 60, cache });
    expect(cleared!.cached).toBe(false);
    expect(cleared!.path.map(tileKey)).toEqual(straight);
    expect(cache.size).toBe(3);

    // A reservation view without signature() skips the cache so stale paths cannot leak.
    const opaqueCache = new RailPathCache();
    const open = { isReserved: () => false };
    const openPath = findTrainPath(graph, from, to, { reservations: open, cache: opaqueCache });
    expect(openPath).not.toBeNull();
    expect(openPath!.path.map(tileKey)).toEqual(straight);
    expect(openPath!.cached).toBe(false);
    expect(opaqueCache.size).toBe(0);
    const openAgain = findTrainPath(graph, from, to, { reservations: open, cache: opaqueCache });
    expect(openAgain!.cached).toBe(false);
    expect(opaqueCache.size).toBe(0);
    const closed = { isReserved: () => true };
    expect(findTrainPath(graph, from, to, { reservations: closed })).toBeNull();

    // Keys without a signature stay in the old format.
    const baseKey = cache.key(1, from, to, 3, []);
    expect(baseKey).toBe('1|1,4>6,4|h3|b');
    expect(cache.key(1, from, to, 3, [], 'r60:3,4=50')).not.toBe(baseKey);
  });

  test('two trains on different branches of a Y junction reserve and proceed at the same time', () => {
    const state = buildYState();
    const graph = getRailGraph(state);
    expect(graph.blocks.map((block) => block.tiles.length)).toEqual([14, 5]);
    expect(graph.blockAt(5, 7)).toBe(1);
    expect(graph.neighbors(7 * 15 + 5)).toHaveLength(3);
    const queue = new RailReservationQueue();
    const table = queue.table;

    const northToEast = findTrainPath(
      graph,
      { x: 5, y: 3 },
      { x: 9, y: 7 },
      { reservations: table, trainId: 1 },
    );
    expect(northToEast).not.toBeNull();
    const first = queue.request(1, northToEast!);
    expect(first.ok).toBe(true);
    expect(first.status).toBe('reserved');
    expect(first.position).toBe(-1);
    expect(first.waitingCount).toBe(0);
    expect(first.reservation?.trainId).toBe(1);
    expect(first.reservation?.path).toBe(northToEast);
    expect(first.reservation?.graphVersion).toBe(graph.graphVersion);
    expect(first.reservation?.blocks).toEqual([1]);
    expect(first.reservation?.tiles.map(tileKey)).toEqual([
      '5,3',
      '5,4',
      '5,5',
      '5,6',
      '5,7',
      '6,7',
      '7,7',
      '8,7',
      '9,7',
    ]);

    // Whole-block occupancy would stop the second train, because both are in block 1.
    const blocks = new RailBlockController();
    expect(blocks.requestEntry(1, 1)).toBe('enter');
    expect(
      findTrainPath(graph, { x: 1, y: 7 }, { x: 4, y: 7 }, { occupancy: blocks, trainId: 2 }),
    ).toBeNull();

    // The west approach shares no tile with the north-to-east path, so it is granted at once.
    const westApproach = findTrainPath(
      graph,
      { x: 1, y: 7 },
      { x: 4, y: 7 },
      { reservations: table, trainId: 2 },
    );
    expect(westApproach).not.toBeNull();
    expect(westApproach!.path.map(tileKey)).toEqual(['1,7', '2,7', '3,7', '4,7']);
    const second = queue.request(2, westApproach!);
    expect(second.ok).toBe(true);
    expect(second.status).toBe('reserved');
    expect(second.position).toBe(-1);
    expect(second.waitingCount).toBe(0);
    expect(second.reservation?.trainId).toBe(2);
    expect(second.reservation?.tiles.map(tileKey)).toEqual(['1,7', '2,7', '3,7', '4,7']);
    expect(table.holderAt(5, 7)).toBe(1);
    expect(table.holderAt(4, 7)).toBe(2);
    expect(table.holderAt(1, 7)).toBe(2);
    expect(queue.waiting()).toEqual([]);
    const firstTiles = new Set(table.tilesOf(1).map(tileKey));
    expect(table.tilesOf(2).some((tile) => firstTiles.has(tileKey(tile)))).toBe(false);
    expect(table.trainCount).toBe(2);
    expect(table.tileCount).toBe(13);

    // The west train advances to the junction approach and frees its first tile.
    const advanced = queue.releaseTiles(2, [{ x: 1, y: 7 }]);
    expect(advanced.ok).toBe(true);
    expect(advanced.released).toBe(true);
    expect(advanced.releasedTiles).toBe(1);
    expect(advanced.granted).toEqual([]);
    expect(table.holderAt(1, 7)).toBeNull();
    expect(table.holderAt(2, 7)).toBe(2);
    expect(table.holderAt(5, 7)).toBe(1);
    expect(table.tilesOf(2).map(tileKey)).toEqual(['2,7', '3,7', '4,7']);
    expect(table.reservationOf(2)?.path).toBeNull();
  });

  test('merging trains serialize through the junction in FIFO order while other branches keep moving', () => {
    const state = buildYState();
    const graph = getRailGraph(state);
    const queue = new RailReservationQueue();
    const table = queue.table;

    const northToWest = findTrainPath(graph, { x: 5, y: 3 }, { x: 2, y: 7 });
    const eastToWest = findTrainPath(graph, { x: 9, y: 7 }, { x: 2, y: 7 });
    const farEastToWest = findTrainPath(graph, { x: 10, y: 7 }, { x: 2, y: 7 });
    const sideLine = findTrainPath(graph, { x: 1, y: 12 }, { x: 5, y: 12 });
    expect(northToWest).not.toBeNull();
    expect(eastToWest).not.toBeNull();
    expect(farEastToWest).not.toBeNull();
    expect(sideLine).not.toBeNull();

    expect(queue.request(1, northToWest!).status).toBe('reserved');
    // While train 1 holds the junction and west arm, train 2 cannot plan through them.
    expect(
      findTrainPath(graph, { x: 9, y: 7 }, { x: 2, y: 7 }, { reservations: table, trainId: 2 }),
    ).toBeNull();

    const waiting2 = queue.request(2, eastToWest!);
    expect(waiting2.ok).toBe(true);
    expect(waiting2.status).toBe('waiting');
    expect(waiting2.position).toBe(0);
    expect(waiting2.waitingCount).toBe(1);
    expect(waiting2.reservation).toBeNull();
    expect(waiting2.conflicts).toEqual([
      { x: 5, y: 7, holder: 1 },
      { x: 4, y: 7, holder: 1 },
      { x: 3, y: 7, holder: 1 },
      { x: 2, y: 7, holder: 1 },
    ]);
    expect(table.holderAt(5, 7)).toBe(1);

    const waiting3 = queue.request(3, farEastToWest!);
    expect(waiting3.status).toBe('waiting');
    expect(waiting3.position).toBe(1);
    expect(waiting3.waitingCount).toBe(2);
    expect(queue.waiting()).toEqual([2, 3]);
    expect(queue.positionOf(2)).toBe(0);
    expect(queue.positionOf(3)).toBe(1);
    expect(queue.positionOf(99)).toBe(-1);
    expect(queue.pendingOf(2)?.map(tileKey)).toEqual(eastToWest!.path.map(tileKey));
    expect(queue.pendingOf(99)).toBeNull();
    // Re-requesting keeps the waiter's place in the queue.
    expect(queue.request(2, eastToWest!).position).toBe(0);
    expect(queue.waiting()).toEqual([2, 3]);

    // An unrelated side line is free and shares no tile with the waiters: it goes at once.
    const side = queue.request(4, sideLine!);
    expect(side.ok).toBe(true);
    expect(side.status).toBe('reserved');
    expect(side.reservation?.trainId).toBe(4);
    expect(table.holderAt(3, 12)).toBe(4);
    expect(queue.waiting()).toEqual([2, 3]);

    // Train 1 moves along its path and releases tiles one step at a time.
    const prefix = queue.releaseTiles(1, [
      { x: 5, y: 3 },
      { x: 5, y: 4 },
      { x: 5, y: 5 },
      { x: 5, y: 6 },
    ]);
    expect(prefix).toEqual({ ok: true, released: true, releasedTiles: 4, granted: [] });
    expect(table.holderAt(5, 6)).toBeNull();
    expect(table.holderAt(5, 7)).toBe(1);

    // Train 1 clears the junction tile but still holds the west arm; train 2 still waits.
    const clearedJunction = queue.releaseTiles(1, [{ x: 5, y: 7 }]);
    expect(clearedJunction.releasedTiles).toBe(1);
    expect(clearedJunction.granted).toEqual([]);
    expect(table.holderAt(5, 7)).toBeNull();
    expect(table.holderAt(4, 7)).toBe(1);
    expect(queue.waiting()).toEqual([2, 3]);

    // Train 1 reaches the end of the west arm except its goal tile; train 2 still needs it.
    expect(queue.releaseTiles(1, [{ x: 4, y: 7 }, { x: 3, y: 7 }]).granted).toEqual([]);
    expect(table.holderAt(2, 7)).toBe(1);
    expect(queue.waiting()).toEqual([2, 3]);

    // Train 1 leaves its last tile: train 2 is granted at once, train 3 waits behind it.
    const firstDone = queue.releaseTiles(1, [{ x: 2, y: 7 }]);
    expect(firstDone.releasedTiles).toBe(1);
    expect(firstDone.released).toBe(true);
    expect(firstDone.granted.map((reservation) => reservation.trainId)).toEqual([2]);
    expect(firstDone.granted[0]!.path).toBe(eastToWest);
    expect(table.holderAt(5, 7)).toBe(2);
    expect(table.holderAt(9, 7)).toBe(2);
    expect(queue.waiting()).toEqual([3]);
    expect(queue.positionOf(3)).toBe(0);
    expect(queue.waitingCount).toBe(1);
    expect(table.holderAt(3, 12)).toBe(4);

    const secondDone = queue.release(2);
    expect(secondDone.released).toBe(true);
    expect(secondDone.releasedTiles).toBe(8);
    expect(secondDone.granted.map((reservation) => reservation.trainId)).toEqual([3]);
    expect(table.holderAt(5, 7)).toBe(3);
    expect(queue.waiting()).toEqual([]);
    expect(queue.waitingCount).toBe(0);

    const thirdDone = queue.release(3);
    expect(thirdDone.released).toBe(true);
    expect(thirdDone.releasedTiles).toBe(9);
    expect(thirdDone.granted).toEqual([]);
    expect(table.holderAt(5, 7)).toBeNull();
    expect(table.trainCount).toBe(1);
    expect(table.tilesOf(4).map(tileKey)).toEqual(['1,12', '2,12', '3,12', '4,12', '5,12']);
    const sideDone = queue.release(4);
    expect(sideDone.releasedTiles).toBe(5);
    expect(table.tileCount).toBe(0);
    expect(table.trainCount).toBe(0);
  });

  test('a waiter keeps its place for shared tiles while independent paths still go', () => {
    const state = buildYState();
    const graph = getRailGraph(state);
    const queue = new RailReservationQueue();
    const table = queue.table;
    const eastToWest = findTrainPath(graph, { x: 9, y: 7 }, { x: 2, y: 7 })!;
    const westArmOnly = [{ x: 4, y: 7 }, { x: 3, y: 7 }, { x: 2, y: 7 }];

    // Train 1 holds only the junction tile.
    expect(queue.request(1, [{ x: 5, y: 7 }]).status).toBe('reserved');
    // Train 2 wants the junction and the whole west arm: it waits for the junction tile.
    const waiter = queue.request(2, eastToWest);
    expect(waiter.status).toBe('waiting');
    expect(waiter.position).toBe(0);
    expect(waiter.conflicts).toEqual([{ x: 5, y: 7, holder: 1 }]);
    // The west arm alone is free, but train 3 shares it with earlier waiter train 2.
    const behind = queue.request(3, westArmOnly);
    expect(behind.status).toBe('waiting');
    expect(behind.position).toBe(1);
    expect(behind.conflicts).toEqual([]);
    expect(table.holderAt(4, 7)).toBeNull();
    expect(queue.waiting()).toEqual([2, 3]);
    // An independent line with no overlap starts at once, even while trains 2 and 3 wait.
    expect(queue.request(4, [{ x: 1, y: 12 }, { x: 2, y: 12 }]).status).toBe('reserved');
    expect(queue.waiting()).toEqual([2, 3]);

    // Releasing the junction grants train 2; train 3 now waits behind train 2's reservation.
    const release = queue.release(1);
    expect(release.released).toBe(true);
    expect(release.releasedTiles).toBe(1);
    expect(release.granted.map((reservation) => reservation.trainId)).toEqual([2]);
    expect(table.holderAt(5, 7)).toBe(2);
    expect(table.holderAt(4, 7)).toBe(2);
    expect(queue.waiting()).toEqual([3]);
    expect(queue.positionOf(3)).toBe(0);

    // Cancelling a waiter removes it from the queue without touching its reservation.
    expect(queue.request(5, westArmOnly).status).toBe('waiting');
    expect(queue.positionOf(5)).toBe(1);
    expect(queue.cancelWaiting(5)).toBe(true);
    expect(queue.cancelWaiting(5)).toBe(false);
    expect(queue.pendingOf(5)).toBeNull();
    expect(queue.waiting()).toEqual([3]);

    const done = queue.release(2);
    expect(done.granted.map((reservation) => reservation.trainId)).toEqual([3]);
    expect(table.holderAt(2, 7)).toBe(3);
    expect(table.holderAt(5, 7)).toBeNull();
    expect(queue.waiting()).toEqual([]);
    expect(queue.release(3).releasedTiles).toBe(3);
    expect(queue.release(4).releasedTiles).toBe(2);
    expect(table.tileCount).toBe(0);

    // Invalid requests and releases are reported, not thrown.
    expect(queue.request(0, westArmOnly).status).toBe('invalid');
    expect(queue.request(0, westArmOnly).ok).toBe(false);
    expect(queue.request(1, []).status).toBe('invalid');
    expect(queue.request(1, 'nope' as never).status).toBe('invalid');
    expect(queue.request(1, [{ x: 2.5, y: 2 }]).status).toBe('invalid');
    expect(queue.release(0).ok).toBe(false);
    expect(queue.releaseTiles(0, westArmOnly).ok).toBe(false);
    expect(queue.releaseTiles(1, 'nope' as never).ok).toBe(false);
    expect(queue.releaseTiles(1, []).released).toBe(false);
    expect(queue.release(99).released).toBe(false);
    queue.clear();
    expect(queue.waitingCount).toBe(0);
    expect(table.tileCount).toBe(0);
  });

  test('a one-way rail edge rejects a reverse path', () => {
    const signalState = makeState(9);
    expect(buildRailLine(signalState, { x: 1, y: 4 }, { x: 7, y: 4 }).ok).toBe(true);
    expect(buildRailSignal(signalState, 4, 4, 'east', true).ok).toBe(true);
    const signalGraph = getRailGraph(signalState);
    const forward = findTrainPath(signalGraph, { x: 1, y: 4 }, { x: 7, y: 4 });
    expect(forward).not.toBeNull();
    expect(forward!.directions).toEqual(['east', 'east', 'east', 'east', 'east', 'east']);
    // Signal at (4,4) faces east: east-bound tiles pass, the west edge behind it is gone.
    expect(signalGraph.edgeBetween(4 * 9 + 4, 4 * 9 + 3)).toBeNull();
    expect(signalGraph.edgeBetween(4 * 9 + 3, 4 * 9 + 4)).not.toBeNull();
    expect(findTrainPath(signalGraph, { x: 7, y: 4 }, { x: 1, y: 4 })).toBeNull();
    // A reservation does not open the wrong-way edge.
    const table = new RailReservationTable();
    expect(
      findTrainPath(signalGraph, { x: 7, y: 4 }, { x: 1, y: 4 }, { reservations: table, trainId: 1 }),
    ).toBeNull();

    // Explicit one-way rules reject the reverse traversal on a plain two-way line.
    const plainState = makeState(9);
    expect(buildRailLine(plainState, { x: 1, y: 4 }, { x: 7, y: 4 }).ok).toBe(true);
    const plainGraph = getRailGraph(plainState);
    expect(findTrainPath(plainGraph, { x: 7, y: 4 }, { x: 1, y: 4 })).not.toBeNull();
    const eastRules = [];
    for (let x = 1; x < 7; x++) {
      eastRules.push({ from: { x, y: 4 }, to: { x: x + 1, y: 4 } });
    }
    const allowed = findTrainPath(plainGraph, { x: 1, y: 4 }, { x: 7, y: 4 }, { oneWayEdges: eastRules });
    expect(allowed).not.toBeNull();
    expect(allowed!.path.map(tileKey)).toEqual(['1,4', '2,4', '3,4', '4,4', '5,4', '6,4', '7,4']);
    expect(
      findTrainPath(plainGraph, { x: 7, y: 4 }, { x: 1, y: 4 }, { oneWayEdges: eastRules }),
    ).toBeNull();
    expect(
      findTrainPath(plainGraph, { x: 4, y: 4 }, { x: 3, y: 4 }, { oneWayEdges: eastRules }),
    ).toBeNull();

    // A rule for one edge blocks only that edge's reverse.
    const single = [{ from: { x: 3, y: 4 }, to: { x: 4, y: 4 } }];
    expect(findTrainPath(plainGraph, { x: 4, y: 4 }, { x: 3, y: 4 }, { oneWayEdges: single })).toBeNull();
    expect(findTrainPath(plainGraph, { x: 3, y: 4 }, { x: 4, y: 4 }, { oneWayEdges: single })).not.toBeNull();
    expect(findTrainPath(plainGraph, { x: 2, y: 4 }, { x: 1, y: 4 }, { oneWayEdges: single })).not.toBeNull();
    // Listing both directions as rules keeps the edge two-way.
    const both = [...single, { from: { x: 4, y: 4 }, to: { x: 3, y: 4 } }];
    expect(findTrainPath(plainGraph, { x: 4, y: 4 }, { x: 3, y: 4 }, { oneWayEdges: both })).not.toBeNull();
    // Invalid rules are ignored.
    const badRules = [
      { from: { x: 1.5, y: 4 }, to: { x: 2, y: 4 } },
      { from: { x: 2, y: 4 }, to: { x: 2, y: 4 } },
    ];
    expect(findTrainPath(plainGraph, { x: 1, y: 4 }, { x: 2, y: 4 }, { oneWayEdges: badRules })).not.toBeNull();

    // One-way rules and reservations are part of the path cache key.
    const cache = new RailPathCache();
    const cached = findTrainPath(plainGraph, { x: 1, y: 4 }, { x: 7, y: 4 }, { oneWayEdges: eastRules, cache });
    expect(cached!.cached).toBe(false);
    expect(cache.size).toBe(1);
    const cachedAgain = findTrainPath(plainGraph, { x: 1, y: 4 }, { x: 7, y: 4 }, { oneWayEdges: eastRules, cache });
    expect(cachedAgain!.cached).toBe(true);
    expect(findTrainPath(plainGraph, { x: 7, y: 4 }, { x: 1, y: 4 }, { oneWayEdges: eastRules, cache })).toBeNull();
    expect(cache.size).toBe(1);
    const twoWayCached = findTrainPath(plainGraph, { x: 7, y: 4 }, { x: 1, y: 4 }, { cache });
    expect(twoWayCached).not.toBeNull();
    expect(twoWayCached!.cached).toBe(false);
    expect(cache.size).toBe(2);
    expect(cache.key(1, { x: 1, y: 4 }, { x: 7, y: 4 }, 3, [], 'ow:1,4>2,4')).not.toBe(
      cache.key(1, { x: 1, y: 4 }, { x: 7, y: 4 }, 3, []),
    );
  });
});
