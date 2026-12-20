import { describe, expect, test } from 'bun:test';
import { buildRailLine, buildRailTile, getRailGraph, sanitizeRailState } from '../../../src/sim/rail/graph';
import {
  buildRailSignal,
  checkRailSignal,
  listRailSignals,
  railSignalAt,
  removeRailSignal,
  sanitizeRailSignals,
} from '../../../src/sim/rail/signals';
import { findTrainPath } from '../../../src/sim/rail/path';
import type { GameState } from '../../../src/sim/types';

function makeState(size = 9): GameState {
  return {
    mapSize: size,
    heights: new Array<number>(size * size).fill(1),
    roads: new Array<boolean>(size * size).fill(false),
    money: 10_000,
    buildSpend: 0,
    nextId: 1,
  } as unknown as GameState;
}

function lineState(): GameState {
  const state = makeState();
  const built = buildRailLine(state, { x: 1, y: 4 }, { x: 7, y: 4 });
  if (!built.ok) throw new Error(built.error ?? 'rail line failed');
  return state;
}

function tileIndex(x: number, y: number): number {
  return y * 9 + x;
}

describe('RD-026 rail signal tiles and split automatic blocks', () => {
  test('two signals on a straight line split the graph into three blocks and removing one merges them', () => {
    const state = lineState();
    expect(state.rail?.graphVersion).toBe(1);
    expect(getRailGraph(state).blocks).toHaveLength(1);
    expect(getRailGraph(state).signals).toEqual([]);

    const first = buildRailSignal(state, 2, 4, 'east', true);
    const second = buildRailSignal(state, 5, 4, 'east', false);
    expect(first.ok).toBe(true);
    expect(first.signal).toEqual({ x: 2, y: 4, dir: 'east', oneWay: true });
    expect(second.ok).toBe(true);
    expect(state.rail?.graphVersion).toBe(3);
    expect(state.rail?.signals).toEqual([
      { x: 2, y: 4, dir: 'east', oneWay: true },
      { x: 5, y: 4, dir: 'east', oneWay: false },
    ]);
    expect(listRailSignals(state)).toEqual([
      { x: 2, y: 4, dir: 'east', oneWay: true },
      { x: 5, y: 4, dir: 'east', oneWay: false },
    ]);
    expect(railSignalAt(state, 2, 4)).toEqual({ x: 2, y: 4, dir: 'east', oneWay: true });
    expect(railSignalAt(state, 4, 4)).toBeNull();

    const graph = getRailGraph(state);
    expect(graph.signals).toHaveLength(2);
    expect(graph.signalAt(5, 4)).toEqual({ x: 5, y: 4, dir: 'east', oneWay: false });
    expect(graph.blocks).toHaveLength(3);
    expect(graph.blocks.map((block) => block.id)).toEqual([1, 2, 3]);
    expect(graph.blocks.map((block) => block.tiles.map((tile) => tile.x))).toEqual([
      [1],
      [2, 3, 4],
      [5, 6, 7],
    ]);
    expect(graph.tiles.map((tile) => tile.blockId)).toEqual([1, 2, 2, 2, 3, 3, 3]);
    expect(graph.blockAt(1, 4)).toBe(1);
    expect(graph.blockAt(2, 4)).toBe(2);
    expect(graph.blockAt(4, 4)).toBe(2);
    expect(graph.blockAt(5, 4)).toBe(3);
    expect(graph.blockAt(7, 4)).toBe(3);

    // Removing the first signal merges its two blocks; the second signal still splits.
    const removedFirst = removeRailSignal(state, 2, 4);
    expect(removedFirst).toEqual({ ok: true, removed: 1 });
    expect(state.rail?.graphVersion).toBe(4);
    expect(state.rail?.signals).toEqual([{ x: 5, y: 4, dir: 'east', oneWay: false }]);
    const twoBlocks = getRailGraph(state);
    expect(twoBlocks.blocks.map((block) => block.tiles.map((tile) => tile.x))).toEqual([
      [1, 2, 3, 4],
      [5, 6, 7],
    ]);

    // Removing the last signal restores one automatic whole-group block.
    const removedLast = removeRailSignal(state, 5, 4);
    expect(removedLast).toEqual({ ok: true, removed: 1 });
    expect(state.rail?.graphVersion).toBe(5);
    expect(state.rail?.signals).toBeUndefined();
    const merged = getRailGraph(state);
    expect(merged.blocks).toHaveLength(1);
    expect(merged.blocks[0]!.tiles.map((tile) => tile.x)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(merged.tiles.every((tile) => tile.blockId === 1)).toBe(true);
    expect(removeRailSignal(state, 5, 4)).toEqual({ ok: true, removed: 0 });
    expect(removeRailSignal(state, -1, 4).ok).toBe(false);
  });

  test('signal direction sets block orientation and one-way signals block reverse travel', () => {
    const east = lineState();
    expect(buildRailSignal(east, 3, 4, 'east', true).ok).toBe(true);
    const eastGraph = getRailGraph(east);
    // Signal at x=3 belongs to the block in front (east): [1,2] | [3,4,5,6,7].
    expect(eastGraph.blocks.map((block) => block.tiles.map((tile) => tile.x))).toEqual([
      [1, 2],
      [3, 4, 5, 6, 7],
    ]);
    // Travel east through the signal works; travel west from behind the signal is blocked.
    expect(eastGraph.edgeBetween(tileIndex(2, 4), tileIndex(3, 4))).not.toBeNull();
    expect(eastGraph.edgeBetween(tileIndex(3, 4), tileIndex(2, 4))).toBeNull();
    expect(eastGraph.edgeBetween(tileIndex(3, 4), tileIndex(4, 4))).not.toBeNull();
    expect(eastGraph.edgeBetween(tileIndex(4, 4), tileIndex(3, 4))).toBeNull();
    expect(findTrainPath(eastGraph, { x: 1, y: 4 }, { x: 7, y: 4 })?.path.map((tile) => tile.x)).toEqual([
      1, 2, 3, 4, 5, 6, 7,
    ]);
    expect(findTrainPath(eastGraph, { x: 7, y: 4 }, { x: 1, y: 4 })).toBeNull();

    // A two-way signal still splits blocks but lets trains pass both ways.
    const twoWay = lineState();
    expect(buildRailSignal(twoWay, 3, 4, 'east', false).ok).toBe(true);
    const twoWayGraph = getRailGraph(twoWay);
    expect(twoWayGraph.blocks).toHaveLength(2);
    expect(twoWayGraph.edgeBetween(tileIndex(2, 4), tileIndex(3, 4))).not.toBeNull();
    expect(twoWayGraph.edgeBetween(tileIndex(3, 4), tileIndex(2, 4))).not.toBeNull();
    expect(findTrainPath(twoWayGraph, { x: 7, y: 4 }, { x: 1, y: 4 })?.path).toHaveLength(7);

    // A west-facing signal belongs to the block west of its tile.
    const west = lineState();
    expect(buildRailSignal(west, 3, 4, 'west', false).ok).toBe(true);
    expect(getRailGraph(west).blocks.map((block) => block.tiles.map((tile) => tile.x))).toEqual([
      [1, 2, 3],
      [4, 5, 6, 7],
    ]);
  });

  test('placement rules require a rail tile and reject bad directions, duplicates, crossings and junctions', () => {
    const empty = makeState();
    expect(checkRailSignal(empty, 2, 4, 'east', false)).toEqual({
      ok: false,
      error: 'Signals must be built on a rail tile.',
    });
    expect(buildRailSignal(empty, 2, 4, 'east', false).ok).toBe(false);

    const state = lineState();
    expect(checkRailSignal(state, 2, 4, 'up' as never, false)).toEqual({
      ok: false,
      error: 'Signal direction must be north, east, south or west.',
    });
    expect(checkRailSignal(state, 2, 4, 'east', 'yes' as never)).toEqual({
      ok: false,
      error: 'Signal one-way flag must be true or false.',
    });
    expect(checkRailSignal(state, -1, 4, 'east', false).ok).toBe(false);
    expect(checkRailSignal(state, 6, 6, 'east', false).ok).toBe(false);

    // Road crossings reject signals.
    state.roads![tileIndex(4, 4)] = true;
    expect(checkRailSignal(state, 4, 4, 'east', false)).toEqual({
      ok: false,
      error: 'Signals cannot be placed on a road crossing.',
    });
    expect(buildRailSignal(state, 4, 4, 'east', false).ok).toBe(false);
    state.roads![tileIndex(4, 4)] = false;

    // Duplicate signals reject; removing a missing signal is a safe no-op.
    expect(buildRailSignal(state, 2, 4, 'east', false).ok).toBe(true);
    expect(buildRailSignal(state, 2, 4, 'east', true)).toEqual({
      ok: false,
      error: 'A rail signal already exists here.',
    });

    // A junction tile (degree > 2) rejects signals.
    const junction = lineState();
    expect(buildRailTile(junction, 4, 3).ok).toBe(true);
    expect(checkRailSignal(junction, 4, 4, 'east', false)).toEqual({
      ok: false,
      error: 'Signals cannot be placed on a rail junction.',
    });
    expect(buildRailSignal(junction, 4, 4, 'east', false).ok).toBe(false);
    // Straight non-junction tiles next to the branch still accept signals.
    expect(buildRailSignal(junction, 2, 4, 'east', false).ok).toBe(true);
  });

  test('sanitizeRailState keeps valid signals and drops bad entries, and signal state round-trips through JSON', () => {
    const state = lineState();
    expect(buildRailSignal(state, 2, 4, 'east', true).ok).toBe(true);
    expect(buildRailSignal(state, 6, 4, 'west', false).ok).toBe(true);
    expect(buildRailSignal(state, 4, 4, 'east', false).ok).toBe(true);
    const saved = JSON.parse(JSON.stringify(state)) as GameState;
    // Tile (4,4) becomes a road crossing: its signal is invalid when roads are supplied.
    saved.roads![tileIndex(4, 4)] = true;
    const raw = saved.rail as unknown as Record<string, unknown>;
    const validA = { x: 2, y: 4, dir: 'east', oneWay: true };
    const validB = { x: 6, y: 4, dir: 'west', oneWay: false };
    raw.signals = [
      validA,
      'junk',
      { x: 2.5, y: 4, dir: 'east', oneWay: false },
      { x: 0, y: 0, dir: 'east', oneWay: false },
      { x: 3, y: 4, dir: 'up', oneWay: false },
      { x: 3, y: 4, dir: 'east', oneWay: 'yes' },
      { x: 3, y: 4, dir: 'east' },
      { x: 4, y: 4, dir: 'east', oneWay: false },
      { x: 2, y: 4, dir: 'west', oneWay: false },
      validB,
    ];
    const clean = sanitizeRailState(raw, 9, saved.heights, saved.roads);
    expect(clean).not.toBeNull();
    expect(clean!.signals).toEqual([validA, validB]);
    expect(Object.isFrozen(clean)).toBe(true);
    expect(Object.isFrozen(clean!.signals)).toBe(true);
    expect(Object.isFrozen(clean!.signals![0])).toBe(true);
    // Two valid signals split the line into three blocks: [1], [2..6], [7]
    // (the dropped crossing signal at 4 leaves its tile in the middle block).
    expect(clean!.tiles.map((tile) => tile.blockId)).toEqual([1, 2, 2, 2, 2, 2, 3]);

    // Dropping the roads argument keeps the crossing signal too; bad entries still go.
    const withoutRoads = sanitizeRailState(raw, 9, saved.heights);
    expect(withoutRoads?.signals?.map((signal) => signal.x)).toEqual([2, 4, 6]);

    // Junction signals are dropped by sanitize as well.
    const junction = lineState();
    expect(buildRailTile(junction, 4, 3).ok).toBe(true);
    const junctionRaw = JSON.parse(JSON.stringify(junction)) as GameState;
    (junctionRaw.rail as unknown as Record<string, unknown>).signals = [
      { x: 4, y: 4, dir: 'east', oneWay: false },
      { x: 2, y: 4, dir: 'east', oneWay: false },
    ];
    const junctionClean = sanitizeRailState(junctionRaw.rail, 9, junctionRaw.heights, junctionRaw.roads);
    expect(junctionClean?.signals?.map((signal) => signal.x)).toEqual([2]);

    // Valid signal state survives a JSON save/load round trip and keeps its split blocks.
    const roundTrip = JSON.parse(JSON.stringify(state)) as GameState;
    const reloaded = sanitizeRailState(roundTrip.rail, roundTrip.mapSize, roundTrip.heights, roundTrip.roads);
    expect(reloaded?.signals).toEqual(roundTrip.rail?.signals);
    expect(reloaded?.tiles).toEqual(roundTrip.rail?.tiles);
    expect(getRailGraph(roundTrip).blocks.map((block) => block.id)).toEqual([1, 2, 3, 4]);

    // Direct sanitizer helper drops malformed entries and uses the same rules.
    const direct = sanitizeRailSignals(
      [validA, { x: 2, y: 4, dir: 'east', oneWay: false }, null],
      reloaded!.tiles,
      { mapSize: 9, roads: roundTrip.roads },
    );
    expect(direct).toEqual([validA]);
  });
});
