import { describe, expect, test } from 'bun:test';
import {
  RAIL_GRAPH_RULES,
  RAIL_RULES,
  buildRailLine,
  buildRailTile,
  bulldozeRailAt,
  checkRailLine,
  checkRailTile,
  getRailGraph,
  isRailState,
  listRailTiles,
  railLineTiles,
  railTileCost,
  removeRailLine,
  removeRailTile,
  sanitizeRailState,
} from '../../../src/sim/rail/graph';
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

function graphOf(state: GameState) {
  return getRailGraph(state);
}

describe('RD-016 rail track graph', () => {
  test('checkRailTile validates terrain, water, grade limit and duplicates', () => {
    expect(RAIL_RULES.maxGrade).toBe(2);
    expect(RAIL_RULES.baseCost).toBe(80);
    expect(RAIL_RULES.gradeCost).toBe(30);
    expect(railTileCost(0)).toBe(80);
    expect(railTileCost(1)).toBe(110);
    expect(railTileCost(2)).toBe(140);
    expect(railTileCost(-3)).toBe(80);
    expect(railTileCost(Number.NaN)).toBe(80);

    expect(railLineTiles({ x: 1, y: 4 }, { x: 4, y: 4 })).toEqual([
      { x: 1, y: 4 },
      { x: 2, y: 4 },
      { x: 3, y: 4 },
      { x: 4, y: 4 },
    ]);
    expect(railLineTiles({ x: 4, y: 1 }, { x: 4, y: 3 })).toEqual([
      { x: 4, y: 1 },
      { x: 4, y: 2 },
      { x: 4, y: 3 },
    ]);
    expect(railLineTiles({ x: 4, y: 3 }, { x: 4, y: 1 }).map((tile) => tile.y)).toEqual([3, 2, 1]);
    expect(railLineTiles({ x: 1, y: 1 }, { x: 3, y: 2 })).toEqual([]);
    expect(railLineTiles({ x: 1, y: 1 }, { x: 1.5, y: 1 })).toEqual([]);

    // Flat ground and ramps up to grade 2 are allowed.
    const flat = makeState();
    const ok = checkRailTile(flat, 2, 2);
    expect(ok).toEqual({ ok: true, height: 1, grade: 0, cost: 80 });
    expect(Object.isFrozen(ok)).toBe(true);

    const ramp1 = makeState({
      heights: [
        [2, 2, 2],
        [3, 2, 2],
      ],
    });
    const grade1 = checkRailTile(ramp1, 2, 2);
    expect(grade1.ok).toBe(true);
    expect(grade1.grade).toBe(1);
    expect(grade1.cost).toBe(110);

    const ramp2 = makeState({
      heights: [[2, 2, 3]],
    });
    const grade2 = checkRailTile(ramp2, 2, 2);
    expect(grade2.ok).toBe(true);
    expect(grade2.grade).toBe(2);
    expect(grade2.cost).toBe(140);

    // Grade 3 is too steep.
    const cliff = makeState({
      heights: [[2, 2, 4]],
    });
    const tooSteep = checkRailTile(cliff, 2, 2);
    expect(tooSteep.ok).toBe(false);
    expect(tooSteep.error).toBe('Grade too steep for rail.');

    // Water and outside tiles are rejected.
    const pond = makeState({
      heights: [[2, 2, 0]],
    });
    expect(checkRailTile(pond, 2, 2).error).toBe('Cannot build rail on water.');
    expect(checkRailTile(flat, -1, 0).error).toBe('Rail tile must be on the map.');
    expect(checkRailTile(flat, 0, 9).error).toBe('Rail tile must be on the map.');
    expect(checkRailTile(flat, 1.5, 0).error).toBe('Rail tile must be on the map.');
    expect(checkRailTile(null as unknown as GameState, 0, 0).error).toBe('Invalid terrain state.');
    expect(
      checkRailTile({ ...flat, heights: [] } as unknown as GameState, 0, 0).error,
    ).toBe('Invalid terrain state.');

    // Duplicates are rejected once built.
    expect(buildRailTile(flat, 2, 2).ok).toBe(true);
    expect(checkRailTile(flat, 2, 2).error).toBe('Rail track already exists here.');
  });

  test('buildRailTile and buildRailLine check money and terrain and recompute blocks', () => {
    const state = makeState({ money: 1000 });
    const built = buildRailTile(state, 2, 2);
    expect(built.ok).toBe(true);
    expect(built.cost).toBe(80);
    expect(built.tiles).toEqual([{ x: 2, y: 2 }]);
    expect(state.money).toBe(920);
    expect(state.buildSpend).toBe(80);
    expect(state.rail).toEqual({
      version: 1,
      graphVersion: 1,
      tiles: [{ x: 2, y: 2, height: 1, grade: 0, cost: 80, blockId: 1 }],
    });

    // Duplicate build and poor budget change nothing.
    const dup = buildRailTile(state, 2, 2);
    expect(dup.ok).toBe(false);
    expect(dup.error).toBe('Rail track already exists here.');
    expect(state.money).toBe(920);
    expect(state.rail?.graphVersion).toBe(1);

    const poor = makeState({ money: 50 });
    const noMoney = buildRailTile(poor, 2, 2);
    expect(noMoney.ok).toBe(false);
    expect(noMoney.error).toBe('Not enough money.');
    expect(poor.money).toBe(50);
    expect(poor.buildSpend).toBe(0);
    expect(poor.rail).toBeUndefined();

    // A straight line is built atomically and forms one block.
    const line = buildRailLine(state, { x: 1, y: 4 }, { x: 4, y: 4 });
    expect(line.ok).toBe(true);
    expect(line.cost).toBe(320);
    expect(line.tiles).toEqual([
      { x: 1, y: 4 },
      { x: 2, y: 4 },
      { x: 3, y: 4 },
      { x: 4, y: 4 },
    ]);
    expect(state.money).toBe(600);
    expect(state.buildSpend).toBe(400);
    expect(state.rail?.graphVersion).toBe(2);
    expect(state.rail?.tiles).toHaveLength(5);
    expect(state.rail?.tiles.filter((tile) => tile.y === 4).map((tile) => tile.blockId)).toEqual([
      2, 2, 2, 2,
    ]);
    expect(state.rail?.tiles.find((tile) => tile.x === 2 && tile.y === 2)?.blockId).toBe(1);

    // A connector tile merges the two blocks into one.
    const merge = buildRailTile(state, 2, 3);
    expect(merge.ok).toBe(true);
    expect(merge.cost).toBe(80);
    expect(state.money).toBe(520);
    expect(state.rail?.graphVersion).toBe(3);
    expect(new Set(state.rail?.tiles.map((tile) => tile.blockId))).toEqual(new Set([1]));
    const merged = graphOf(state);
    expect(merged.blocks).toHaveLength(1);
    expect(merged.blocks[0]!.id).toBe(1);
    expect(merged.blocks[0]!.tiles).toHaveLength(6);

    // Line failures are atomic: no tiles and no money change.
    const waterLine = makeState({
      fill: 1,
      money: 1000,
      heights: [[3, 4, 0]],
    });
    const planWater = checkRailLine(waterLine, { x: 1, y: 4 }, { x: 4, y: 4 });
    expect(planWater.ok).toBe(false);
    expect(planWater.error).toBe('Cannot build rail on water.');
    expect(planWater.tiles).toHaveLength(4);
    expect(planWater.cost).toBe(0);
    const builtWater = buildRailLine(waterLine, { x: 1, y: 4 }, { x: 4, y: 4 });
    expect(builtWater.ok).toBe(false);
    expect(builtWater.error).toBe('Cannot build rail on water.');
    expect(waterLine.money).toBe(1000);
    expect(waterLine.rail).toBeUndefined();

    const steepLine = makeState({
      fill: 1,
      money: 1000,
      heights: [[3, 4, 4]],
    });
    expect(buildRailLine(steepLine, { x: 1, y: 4 }, { x: 4, y: 4 }).error).toBe(
      'Grade too steep for rail.',
    );
    expect(steepLine.rail).toBeUndefined();

    expect(buildRailLine(state, { x: 1, y: 1 }, { x: 3, y: 2 }).error).toBe(
      'Rail lines must run in a straight line along one axis.',
    );
    const overlap = buildRailLine(state, { x: 0, y: 4 }, { x: 2, y: 4 });
    expect(overlap.ok).toBe(false);
    expect(overlap.error).toBe('Rail track already exists here.');
    expect(state.money).toBe(520);

    const poorLine = makeState({ money: 100 });
    const noLineMoney = buildRailLine(poorLine, { x: 1, y: 4 }, { x: 4, y: 4 });
    expect(noLineMoney.ok).toBe(false);
    expect(noLineMoney.error).toBe('Not enough money.');
    expect(poorLine.money).toBe(100);
    expect(poorLine.rail).toBeUndefined();

    const plan = checkRailLine(makeState(), { x: 1, y: 4 }, { x: 4, y: 4 });
    expect(plan.ok).toBe(true);
    expect(plan.cost).toBe(320);
    expect(Object.isFrozen(plan)).toBe(true);
  });

  test('getRailGraph stores heights, grades, costs and block ids on tiles and edges', () => {
    const state = makeState({
      fill: 1,
      money: 2000,
      heights: [
        [2, 4, 2],
        [3, 4, 3],
        [4, 4, 3],
      ],
    });
    const built = buildRailLine(state, { x: 1, y: 4 }, { x: 5, y: 4 });
    expect(built.ok).toBe(true);
    // Tile grades: 1 (ramp sides), 1, 2 (tall side), 2, 2.
    expect(built.cost).toBe(110 + 110 + 140 + 140 + 140);
    expect(state.rail?.tiles.map((tile) => tile.height)).toEqual([1, 2, 3, 3, 1]);
    expect(state.rail?.tiles.map((tile) => tile.grade)).toEqual([1, 1, 2, 2, 2]);
    expect(state.rail?.tiles.map((tile) => tile.cost)).toEqual([110, 110, 140, 140, 140]);

    const graph = graphOf(state);
    expect(graph.mapSize).toBe(9);
    expect(graph.graphVersion).toBe(1);
    expect(graph.tiles).toHaveLength(5);
    expect(graph.tiles.every((tile) => tile.blockId === 1)).toBe(true);
    expect(graph.edges).toHaveLength(8);
    expect(graph.blocks).toHaveLength(1);
    expect(graph.blocks[0]!.tiles).toHaveLength(5);

    const base = RAIL_GRAPH_RULES.baseEdgeCost;
    const perGrade = RAIL_GRAPH_RULES.slopeCostPerGrade;
    // Uphill ramp edge (1,4) height 1 -> (2,4) height 2.
    const up = graph.edgeBetween(4 * 9 + 1, 4 * 9 + 2)!;
    expect(up).not.toBeNull();
    expect(up.direction).toBe('east');
    expect(up.from).toEqual({ x: 1, y: 4 });
    expect(up.to).toEqual({ x: 2, y: 4 });
    expect(up.fromHeight).toBe(1);
    expect(up.toHeight).toBe(2);
    expect(up.heightDelta).toBe(1);
    expect(up.slope).toBe(1);
    expect(up.grade).toBe(1);
    expect(up.limit).toBe(RAIL_RULES.maxGrade);
    expect(up.ok).toBe(true);
    expect(up.cost).toBe(base + perGrade * 1);
    expect(up.blockId).toBe(1);
    expect(Object.isFrozen(up)).toBe(true);

    // Downhill reverse edge.
    const down = graph.edgeBetween(4 * 9 + 2, 4 * 9 + 1)!;
    expect(down.direction).toBe('west');
    expect(down.heightDelta).toBe(-1);
    expect(down.grade).toBe(1);
    expect(down.cost).toBe(base + perGrade * 1);

    // Flat edge.
    const flat = graph.edgeBetween(4 * 9 + 3, 4 * 9 + 4)!;
    expect(flat.grade).toBe(0);
    expect(flat.heightDelta).toBe(0);
    expect(flat.cost).toBe(base);
    expect(flat.direction).toBe('east');

    // Grade 2 downhill edge (4,4) height 3 -> (5,4) height 1.
    const steep = graph.edgeBetween(4 * 9 + 4, 4 * 9 + 5)!;
    expect(steep.heightDelta).toBe(-2);
    expect(steep.slope).toBe(2);
    expect(steep.grade).toBe(2);
    expect(steep.cost).toBe(base + perGrade * 2);
    expect(steep.direction).toBe('east');

    expect(graph.tileAt(2, 4)).toEqual({
      x: 2,
      y: 4,
      height: 2,
      grade: 1,
      cost: 110,
      blockId: 1,
    });
    expect(graph.tileAt(3, 4)).toEqual({
      x: 3,
      y: 4,
      height: 3,
      grade: 2,
      cost: 140,
      blockId: 1,
    });
    expect(graph.hasRail(1, 4)).toBe(true);
    expect(graph.hasRail(6, 4)).toBe(false);
    expect(graph.tileAt(6, 4)).toBeNull();
    expect(graph.tileAt(-1, 4)).toBeNull();
    expect(graph.tileAt(1.5, 4)).toBeNull();
    expect(graph.blockAt(3, 4)).toBe(1);
    expect(graph.blockAt(0, 0)).toBe(0);
    expect(graph.blockById(1)?.tiles).toHaveLength(5);
    expect(graph.blockById(9)).toBeNull();
    expect(graph.edgesFrom(4 * 9 + 1).map((edge) => edge.direction)).toEqual(['east']);
    expect(graph.edgesFrom(4 * 9 + 3).map((edge) => edge.direction)).toEqual(['east', 'west']);
    expect(graph.neighbors(4 * 9 + 2)).toEqual([4 * 9 + 3, 4 * 9 + 1]);
    expect(graph.edgeBetween(4 * 9 + 1, 4 * 9 + 3)).toBeNull();
    expect(graph.edgesFrom(0)).toEqual([]);
    expect(() => getRailGraph(null as unknown as GameState)).toThrow();
  });

  test('removeRailTile and removeRailLine update the graph and split blocks safely', () => {
    const state = makeState({ fill: 1, money: 2000 });
    const line = buildRailLine(state, { x: 1, y: 4 }, { x: 5, y: 4 });
    expect(line.ok).toBe(true);
    expect(state.money).toBe(2000 - 5 * 80);
    expect(state.rail?.graphVersion).toBe(1);

    // Remove a middle tile: the block splits into two blocks and the version bumps.
    const removed = removeRailTile(state, 3, 4);
    expect(removed).toEqual({ ok: true, removed: 1 });
    expect(state.rail?.graphVersion).toBe(2);
    expect(state.money).toBe(2000 - 400);
    expect(state.rail?.tiles.map((tile) => ({ x: tile.x, blockId: tile.blockId }))).toEqual([
      { x: 1, blockId: 1 },
      { x: 2, blockId: 1 },
      { x: 4, blockId: 2 },
      { x: 5, blockId: 2 },
    ]);
    const split = graphOf(state);
    expect(split.blocks.map((block) => block.id)).toEqual([1, 2]);
    expect(split.blocks[0]!.tiles.map((tile) => tile.x)).toEqual([1, 2]);
    expect(split.blocks[1]!.tiles.map((tile) => tile.x)).toEqual([4, 5]);
    expect(split.hasRail(3, 4)).toBe(false);
    expect(split.tileAt(3, 4)).toBeNull();
    expect(split.blockAt(3, 4)).toBe(0);
    expect(split.edgeBetween(4 * 9 + 2, 4 * 9 + 4)).toBeNull();
    expect(split.edges).toHaveLength(4);

    // Removing a missing tile is a safe no-op.
    const noop = removeRailTile(state, 3, 4);
    expect(noop).toEqual({ ok: true, removed: 0 });
    expect(state.rail?.graphVersion).toBe(2);
    expect(removeRailTile(state, 3, 4).ok).toBe(true);
    expect(removeRailTile(state, -1, 4).ok).toBe(false);
    expect(removeRailTile(state, 9, 4).ok).toBe(false);
    expect(removeRailTile(state, 1.5, 4).ok).toBe(false);

    // Bulldoze alias removes one tile and bumps the version.
    expect(bulldozeRailAt(state, 2, 4)).toEqual({ ok: true, removed: 1 });
    expect(state.rail?.graphVersion).toBe(3);
    expect(state.rail?.tiles.map((tile) => tile.x)).toEqual([1, 4, 5]);

    // Remove a whole line: every tile on the line goes, graph is empty.
    const cleared = removeRailLine(state, { x: 1, y: 4 }, { x: 5, y: 4 });
    expect(cleared).toEqual({ ok: true, removed: 3 });
    expect(state.rail?.graphVersion).toBe(4);
    expect(state.rail?.tiles).toEqual([]);
    expect(state.money).toBe(2000 - 400);
    expect(graphOf(state).tiles).toEqual([]);
    expect(graphOf(state).edges).toEqual([]);
    expect(graphOf(state).blocks).toEqual([]);
    expect(graphOf(state).graphVersion).toBe(4);

    // Missing line removal is a no-op; bad lines fail.
    expect(removeRailLine(state, { x: 1, y: 4 }, { x: 5, y: 4 })).toEqual({ ok: true, removed: 0 });
    expect(state.rail?.graphVersion).toBe(4);
    expect(removeRailLine(state, { x: 1, y: 1 }, { x: 5, y: 5 }).ok).toBe(false);
    expect(removeRailLine(state, { x: -1, y: 4 }, { x: 5, y: 4 }).ok).toBe(false);

    // Rebuild after removal works and starts a fresh block.
    const again = buildRailTile(state, 3, 4);
    expect(again.ok).toBe(true);
    expect(state.rail?.graphVersion).toBe(5);
    expect(state.rail?.tiles).toEqual([
      { x: 3, y: 4, height: 1, grade: 0, cost: 80, blockId: 1 },
    ]);
  });

  test('sanitizeRailState round-trips tiles and drops bad entries', () => {
    const state = makeState({ fill: 1, money: 2000 });
    expect(buildRailLine(state, { x: 1, y: 4 }, { x: 3, y: 4 }).ok).toBe(true);
    expect(buildRailTile(state, 6, 6).ok).toBe(true);
    const saved = JSON.parse(JSON.stringify(state)) as GameState;
    expect(isRailState(saved.rail, 9)).toBe(true);
    expect(isRailState(saved.rail)).toBe(true);
    const clean = sanitizeRailState(saved.rail, 9, saved.heights);
    expect(clean?.tiles.map((tile) => ({ x: tile.x, y: tile.y, blockId: tile.blockId }))).toEqual([
      { x: 1, y: 4, blockId: 1 },
      { x: 2, y: 4, blockId: 1 },
      { x: 3, y: 4, blockId: 1 },
      { x: 6, y: 6, blockId: 2 },
    ]);
    expect(clean?.graphVersion).toBe(state.rail?.graphVersion);
    const original = graphOf(state);
    const reloaded = getRailGraph(saved);
    expect(reloaded.tiles).toEqual(original.tiles);
    expect(reloaded.edges).toEqual(original.edges);
    expect(reloaded.blocks).toEqual(original.blocks);
    expect(reloaded.graphVersion).toBe(original.graphVersion);

    expect(sanitizeRailState(null)).toBeNull();
    expect(sanitizeRailState({ version: 2, graphVersion: 0, tiles: [] })).toBeNull();
    expect(sanitizeRailState({ version: 1, graphVersion: 0, tiles: 'x' })).toBeNull();
    expect(isRailState({ version: 2, graphVersion: 0, tiles: [] })).toBe(false);

    const dirty = {
      version: 1,
      graphVersion: 7,
      tiles: [
        { x: 1, y: 4, height: 1, grade: 0, cost: 80, blockId: 99 },
        { x: 1, y: 4, height: 1, grade: 0, cost: 80, blockId: 99 },
        { x: 2, y: 4, height: 1, grade: 3, cost: 80, blockId: 1 },
        { x: 3, y: 4, height: 1, grade: 0, cost: -5, blockId: 1 },
        { x: 9, y: 4, height: 1, grade: 0, cost: 80, blockId: 1 },
        { x: 4, y: 4, height: 5, grade: 0, cost: 80, blockId: 1 },
        { x: 'a', y: 4, height: 1, grade: 0, cost: 80, blockId: 1 },
        'junk',
      ],
    };
    const cleaned = sanitizeRailState(dirty, 9, new Array(81).fill(1));
    // Out of bounds dropped; water/height mismatch dropped; duplicates dropped.
    expect(cleaned?.tiles.map((tile) => tile.x)).toEqual([1]);
    expect(cleaned?.tiles[0]!.blockId).toBe(1);
    expect(cleaned?.graphVersion).toBe(7);
    // With no map size, out-of-bounds checks are skipped and all shape-valid tiles stay.
    const noMap = sanitizeRailState(dirty);
    expect(noMap?.tiles.map((tile) => `${tile.x},${tile.y}`)).toEqual(['1,4', '4,4', '9,4']);

    const listed = listRailTiles(state);
    expect(listed).toHaveLength(4);
    expect(Object.isFrozen(listed)).toBe(true);
    expect(Object.isFrozen(listed[0])).toBe(true);
    expect(listRailTiles(null)).toEqual([]);
    expect(listRailTiles({ mapSize: 9, rail: undefined })).toEqual([]);
  });
});
