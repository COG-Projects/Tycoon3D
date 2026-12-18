import { describe, expect, test } from 'bun:test';
import {
  WATER_DEPTHS,
  WATER_DEPTH_RULES,
  buildWaterDepthMap,
  canShipUseTile,
  depthAt,
  getWaterDepthMap,
  isLandTile,
  isWaterDepth,
  isWaterHeight,
  isWaterTile,
  isValidWaterTerrain,
  waterDepthAt,
  waterMapVersion,
  waterVersionOf,
} from '../../../src/sim/water/depth';
import {
  WATER_PATH_RULES,
  SharedWaterTraffic,
  WaterPathCache,
  findWaterPath,
  type ShipPath,
} from '../../../src/sim/water/path';
import {
  DOCK_KINDS,
  DOCK_KIND_DEFS,
  DockBayController,
  buildDock,
  bulldozeDockAt,
  canShipUseDock,
  createDocksState,
  dockAcceptsDraft,
  dockFootprint,
  getDockAt,
  getDockById,
  isDockKind,
  isDockRecord,
  isDocksState,
  listDocks,
  quoteDockPlacement,
  readDocksState,
  removeDock,
  removeDockAt,
  sanitizeDocksState,
  type DockKind,
} from '../../../src/sim/water/docks';
import type { GameState, TileCoord } from '../../../src/sim/types';

function tileKey(tile: Readonly<TileCoord>): string {
  return `${tile.x},${tile.y}`;
}

function makeState(
  size: number,
  fill: number,
  points: ReadonlyArray<readonly [number, number, number]>,
  money = 100_000,
): GameState {
  const heights = new Array<number>(size * size).fill(fill);
  for (const [x, y, height] of points) heights[y * size + x] = height;
  return {
    mapSize: size,
    heights,
    roads: new Array<boolean>(size * size).fill(false),
    money,
    buildSpend: 0,
    nextId: 1,
  } as unknown as GameState;
}

// 12x12 land with a 7x7 lake at x=3..9, y=3..9.
// Depths: shore ring x=3|9 or y=3|9; coastal 1; deep is x=5..7, y=5..7 (Chebyshev > 2 from land).
function lakeState(money = 100_000): GameState {
  const points: [number, number, number][] = [];
  for (let y = 3; y <= 9; y++) {
    for (let x = 3; x <= 9; x++) points.push([x, y, 0]);
  }
  return makeState(12, 1, points, money);
}

// 11x11 land with a 7x7 lake at x=2..8, y=2..8.
// Depths: shore ring x=2|8 or y=2|8; coastal 1; deep is x=4..6, y=4..6.
function wideLakeState(): GameState {
  const points: [number, number, number][] = [];
  for (let y = 2; y <= 8; y++) {
    for (let x = 2; x <= 8; x++) points.push([x, y, 0]);
  }
  return makeState(11, 1, points);
}

describe('RD-019 water depth and docks', () => {
  test('depth map derives shore, coastal and deep from the height map', () => {
    expect(WATER_DEPTH_RULES).toEqual({
      shoreDepth: 0,
      coastalDepth: 1,
      deepDepth: 2,
      landDepth: -1,
      maxDepth: 2,
      coastalRange: 2,
    });
    expect(WATER_DEPTHS).toEqual([0, 1, 2]);
    expect(isWaterDepth(0)).toBe(true);
    expect(isWaterDepth(1)).toBe(true);
    expect(isWaterDepth(2)).toBe(true);
    expect(isWaterDepth(3)).toBe(false);
    expect(isWaterDepth(-1)).toBe(false);
    expect(isWaterDepth(1.5)).toBe(false);
    expect(isWaterDepth('1')).toBe(false);
    expect(isWaterHeight(0)).toBe(true);
    expect(isWaterHeight(-2)).toBe(true);
    expect(isWaterHeight(0.5)).toBe(false);
    expect(isWaterHeight(Number.NaN)).toBe(false);
    expect(isWaterHeight('0')).toBe(false);

    // 9x9 water with a 2x2 island at (0,0)-(1,1).
    const island = makeState(9, 0, [
      [0, 0, 1],
      [1, 0, 1],
      [0, 1, 1],
      [1, 1, 1],
    ]);
    expect(isValidWaterTerrain(island.heights, 9)).toBe(true);
    expect(isValidWaterTerrain(island.heights, 8)).toBe(false);
    expect(isValidWaterTerrain('x', 9)).toBe(false);
    expect(isLandTile(island.heights, 9, 0, 0)).toBe(true);
    expect(isLandTile(island.heights, 9, 2, 0)).toBe(false);
    expect(isLandTile(island.heights, 9, 9, 0)).toBe(false);
    expect(isWaterTile(island.heights, 9, 2, 0)).toBe(true);
    expect(isWaterTile(island.heights, 9, 0, 0)).toBe(false);
    expect(isWaterTile(island.heights, 9, -1, 0)).toBe(false);

    // Land and out of bounds report -1.
    expect(waterDepthAt(island.heights, 9, 0, 0)).toBe(-1);
    expect(waterDepthAt(island.heights, 9, 1, 1)).toBe(-1);
    expect(waterDepthAt(island.heights, 9, -1, 0)).toBe(-1);
    expect(waterDepthAt(island.heights, 9, 0, 9)).toBe(-1);
    expect(waterDepthAt(island.heights, 9, 1.5, 0)).toBe(-1);
    // Depth 0: water next to land in a 4-neighbour tile.
    expect(waterDepthAt(island.heights, 9, 2, 0)).toBe(0);
    expect(waterDepthAt(island.heights, 9, 2, 1)).toBe(0);
    expect(waterDepthAt(island.heights, 9, 0, 2)).toBe(0);
    expect(waterDepthAt(island.heights, 9, 1, 2)).toBe(0);
    // Depth 1: not next to land, but land within 2 tiles (diagonal land counts).
    expect(waterDepthAt(island.heights, 9, 2, 2)).toBe(1);
    expect(waterDepthAt(island.heights, 9, 3, 0)).toBe(1);
    expect(waterDepthAt(island.heights, 9, 3, 1)).toBe(1);
    expect(waterDepthAt(island.heights, 9, 0, 3)).toBe(1);
    expect(waterDepthAt(island.heights, 9, 1, 3)).toBe(1);
    expect(waterDepthAt(island.heights, 9, 3, 3)).toBe(1);
    // Depth 2: no land within 2 tiles.
    expect(waterDepthAt(island.heights, 9, 4, 4)).toBe(2);
    expect(waterDepthAt(island.heights, 9, 4, 0)).toBe(2);
    expect(waterDepthAt(island.heights, 9, 3, 4)).toBe(2);
    expect(waterDepthAt(island.heights, 9, 4, 3)).toBe(2);

    const map = buildWaterDepthMap(island.heights, 9);
    expect(map).toHaveLength(81);
    expect(map[0]).toBe(-1);
    expect(map[2]).toBe(0);
    expect(map[2 * 9 + 2]).toBe(1);
    expect(map[4 * 9 + 4]).toBe(2);
    expect(buildWaterDepthMap([], 9)).toEqual([]);
    expect(buildWaterDepthMap(island.heights, 0)).toEqual([]);

    const frozen = getWaterDepthMap(island);
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(frozen).toEqual(map);
    expect(depthAt(island, 4, 4)).toBe(2);
    expect(depthAt(island, 0, 0)).toBe(-1);
    expect(depthAt(null, 4, 4)).toBe(-1);
    expect(getWaterDepthMap(null)).toEqual([]);
    expect(waterDepthAt([1, 1], 2, 5, 5)).toBe(-1);

    // Water version is a deterministic hash of the height map.
    const version = waterMapVersion(island.heights, 9);
    expect(version).toMatch(/^w1:[0-9a-f]{8}$/);
    expect(waterVersionOf(island)).toBe(version);
    expect(waterMapVersion([...island.heights], 9)).toBe(version);
    expect(waterMapVersion(island.heights, 8)).toBe('w1:invalid');
    expect(waterVersionOf(null)).toBe('w1:invalid');
    const changed = makeState(9, 0, [
      [0, 0, 1],
      [1, 0, 1],
      [0, 1, 1],
      [1, 1, 1],
      [8, 8, 2],
    ]);
    expect(waterVersionOf(changed)).not.toBe(version);
    const afterSave = JSON.parse(JSON.stringify(island)) as GameState;
    expect(waterVersionOf(afterSave)).toBe(version);

    // Draft rules: tile depth must be at least the draft.
    expect(canShipUseTile(0, 0)).toBe(true);
    expect(canShipUseTile(1, 0)).toBe(true);
    expect(canShipUseTile(2, 0)).toBe(true);
    expect(canShipUseTile(-1, 0)).toBe(false);
    expect(canShipUseTile(0, 1)).toBe(false);
    expect(canShipUseTile(1, 1)).toBe(true);
    expect(canShipUseTile(2, 1)).toBe(true);
    expect(canShipUseTile(-1, 1)).toBe(false);
    expect(canShipUseTile(0, 2)).toBe(false);
    expect(canShipUseTile(1, 2)).toBe(false);
    expect(canShipUseTile(2, 2)).toBe(true);
    expect(canShipUseTile(3, 2)).toBe(false);
    expect(canShipUseTile(2, 3)).toBe(false);
    expect(canShipUseTile(2, -1)).toBe(false);
    expect(canShipUseTile(2, 1.5)).toBe(false);
    expect(canShipUseTile(Number.NaN, 1)).toBe(false);
  });

  test('water A* finds paths per draft and caches per route, version and draft', () => {
    const state = wideLakeState();
    expect(WATER_PATH_RULES.baseEdgeCost).toBe(1);
    expect(WATER_PATH_RULES.maxCacheEntries).toBe(256);

    // Draft 0 (barge) uses any water tile, never land.
    const shore = findWaterPath(state, { x: 2, y: 2 }, { x: 8, y: 2 }, { draft: 0 })!;
    expect(shore).not.toBeNull();
    expect(shore.steps).toBe(6);
    expect(shore.cost).toBe(6);
    expect(shore.draft).toBe(0);
    expect(shore.directions).toEqual(['east', 'east', 'east', 'east', 'east', 'east']);
    expect(shore.path.map(tileKey)).toEqual(['2,2', '3,2', '4,2', '5,2', '6,2', '7,2', '8,2']);
    expect(shore.path.every((tile) => depthAt(state, tile.x, tile.y) === 0)).toBe(true);
    expect(shore.cached).toBe(false);
    expect(shore.waterVersion).toBe(waterVersionOf(state));
    expect(shore.expanded).toBeGreaterThan(0);
    expect(Object.isFrozen(shore)).toBe(true);
    expect(Object.isFrozen(shore.path)).toBe(true);
    expect(Object.isFrozen(shore.path[0])).toBe(true);
    expect(Object.isFrozen(shore.directions)).toBe(true);

    // Default draft is 0.
    const south = findWaterPath(state, { x: 2, y: 2 }, { x: 2, y: 8 })!;
    expect(south.steps).toBe(6);
    expect(south.directions).toEqual(['south', 'south', 'south', 'south', 'south', 'south']);

    // Shore ring route around the lake is 12 steps and stays on depth 0.
    const around = findWaterPath(state, { x: 2, y: 2 }, { x: 8, y: 8 }, { draft: 0 })!;
    expect(around.steps).toBe(12);
    expect(around.cost).toBe(12);
    expect(around.directions).toHaveLength(12);
    expect(around.path).toHaveLength(13);
    expect(around.path.every((tile) => depthAt(state, tile.x, tile.y) === 0)).toBe(true);
    for (let i = 1; i < around.path.length; i++) {
      const a = around.path[i - 1]!;
      const b = around.path[i]!;
      expect(Math.abs(a.x - b.x) + Math.abs(a.y - b.y)).toBe(1);
    }

    // Draft 1 (coaster/tanker) never enters shallow water or land.
    const coastal = findWaterPath(state, { x: 3, y: 5 }, { x: 7, y: 5 }, { draft: 1 })!;
    expect(coastal).not.toBeNull();
    expect(coastal.steps).toBe(4);
    expect(coastal.directions).toEqual(['east', 'east', 'east', 'east']);
    expect(coastal.path.every((tile) => depthAt(state, tile.x, tile.y) >= 1)).toBe(true);
    const diagonal = findWaterPath(state, { x: 3, y: 3 }, { x: 7, y: 7 }, { draft: 1 })!;
    expect(diagonal.steps).toBe(8);
    expect(diagonal.path.every((tile) => depthAt(state, tile.x, tile.y) >= 1)).toBe(true);
    expect(findWaterPath(state, { x: 2, y: 2 }, { x: 8, y: 8 }, { draft: 1 })).toBeNull();
    expect(findWaterPath(state, { x: 3, y: 5 }, { x: 2, y: 5 }, { draft: 1 })).toBeNull();

    // Draft 2 (container ship) stays in deep water.
    const deep = findWaterPath(state, { x: 4, y: 4 }, { x: 6, y: 6 }, { draft: 2 })!;
    expect(deep).not.toBeNull();
    expect(deep.steps).toBe(4);
    expect(deep.draft).toBe(2);
    expect(deep.path.every((tile) => depthAt(state, tile.x, tile.y) === 2)).toBe(true);
    expect(findWaterPath(state, { x: 4, y: 4 }, { x: 7, y: 5 }, { draft: 2 })).toBeNull();
    expect(findWaterPath(state, { x: 3, y: 5 }, { x: 5, y: 5 }, { draft: 2 })).toBeNull();
    expect(findWaterPath(state, { x: 4, y: 4 }, { x: 4, y: 4 }, { draft: 2 })!.steps).toBe(0);

    // Land, out of bounds, bad coords and bad drafts give null.
    expect(findWaterPath(state, { x: 0, y: 0 }, { x: 5, y: 5 })).toBeNull();
    expect(findWaterPath(state, { x: 5, y: 5 }, { x: 0, y: 0 })).toBeNull();
    expect(findWaterPath(state, { x: -1, y: 5 }, { x: 5, y: 5 })).toBeNull();
    expect(findWaterPath(state, { x: 5, y: 5 }, { x: 5, y: 11 })).toBeNull();
    expect(findWaterPath(state, { x: 1.5, y: 5 }, { x: 5, y: 5 })).toBeNull();
    expect(findWaterPath(state, { x: 5, y: 5 }, { x: 5, y: 5 }, { draft: 3 })).toBeNull();
    expect(findWaterPath(state, { x: 5, y: 5 }, { x: 5, y: 5 }, { draft: -1 })).toBeNull();
    expect(findWaterPath(state, { x: 5, y: 5 }, { x: 5, y: 5 }, { draft: 1.5 })).toBeNull();
    expect(findWaterPath(null, { x: 5, y: 5 }, { x: 5, y: 5 })).toBeNull();

    // Start equals goal: one tile, zero cost.
    const same = findWaterPath(state, { x: 4, y: 4 }, { x: 4, y: 4 }, { draft: 2 })!;
    expect(same.path).toEqual([{ x: 4, y: 4 }]);
    expect(same.steps).toBe(0);
    expect(same.cost).toBe(0);
    expect(same.directions).toEqual([]);
    expect(same.expanded).toBe(0);
    expect(same.cached).toBe(false);

    // Narrow river channel is all shore (depth 0): barges pass, coasters cannot enter.
    const channel = makeState(7, 1, [
      [0, 3, 0],
      [1, 3, 0],
      [2, 3, 0],
      [3, 3, 0],
      [4, 3, 0],
      [5, 3, 0],
      [6, 3, 0],
    ]);
    for (let x = 0; x < 7; x++) expect(depthAt(channel, x, 3)).toBe(0);
    const barge = findWaterPath(channel, { x: 0, y: 3 }, { x: 6, y: 3 }, { draft: 0 })!;
    expect(barge.steps).toBe(6);
    expect(barge.directions).toEqual(['east', 'east', 'east', 'east', 'east', 'east']);
    expect(findWaterPath(channel, { x: 0, y: 3 }, { x: 6, y: 3 }, { draft: 1 })).toBeNull();

    // Disconnected water gives null.
    const ponds = makeState(9, 1, [
      [1, 1, 0],
      [2, 1, 0],
      [1, 2, 0],
      [2, 2, 0],
      [6, 6, 0],
      [7, 6, 0],
      [6, 7, 0],
      [7, 7, 0],
    ]);
    expect(findWaterPath(ponds, { x: 1, y: 1 }, { x: 7, y: 7 })).toBeNull();
    const pond = findWaterPath(ponds, { x: 1, y: 1 }, { x: 2, y: 2 })!;
    expect(pond.steps).toBe(2);
    expect(pond.path.every((tile) => depthAt(ponds, tile.x, tile.y) === 0)).toBe(true);

    // Cache keyed by route, water version and draft.
    const cache = new WaterPathCache();
    const version = waterVersionOf(state);
    const from = { x: 2, y: 2 };
    const to = { x: 8, y: 8 };
    const first = findWaterPath(state, from, to, { draft: 0, cache })!;
    expect(first.cached).toBe(false);
    expect(cache.size).toBe(1);
    const hit = findWaterPath(state, from, to, { draft: 0, cache })!;
    expect(hit.cached).toBe(true);
    expect(hit.path).toEqual(first.path);
    expect(hit.cost).toBe(first.cost);
    expect(hit.steps).toBe(first.steps);
    expect(hit.draft).toBe(0);
    expect(hit.waterVersion).toBe(version);
    expect(hit).not.toBe(first);
    expect(Object.isFrozen(hit)).toBe(true);
    expect(cache.size).toBe(1);

    const keyBase = cache.key(version, from, to, 0);
    expect(keyBase).toBe(`${version}|2,2>8,8|d0`);
    expect(cache.key(version, from, to, 1)).not.toBe(keyBase);
    expect(cache.key(version, from, { x: 8, y: 2 }, 0)).not.toBe(keyBase);
    expect(cache.key('w1:00000000', from, to, 0)).not.toBe(keyBase);
    expect(cache.has(keyBase)).toBe(true);
    expect(cache.get(keyBase)).not.toBeNull();
    expect(cache.get('missing')).toBeNull();

    // Different draft, different route: cache misses.
    const coastalHit = findWaterPath(state, { x: 3, y: 5 }, { x: 7, y: 5 }, { draft: 1, cache })!;
    expect(coastalHit.cached).toBe(false);
    expect(cache.size).toBe(2);
    const short = findWaterPath(state, from, { x: 8, y: 2 }, { draft: 0, cache })!;
    expect(short.cached).toBe(false);
    expect(cache.size).toBe(3);

    // A height change makes a new water version: old entries do not hit.
    state.heights[0] = 2;
    const version2 = waterVersionOf(state);
    expect(version2).not.toBe(version);
    const fresh = findWaterPath(state, from, to, { draft: 0, cache })!;
    expect(fresh.cached).toBe(false);
    expect(fresh.waterVersion).toBe(version2);
    expect(cache.size).toBe(4);
    expect(cache.syncVersion(version2)).toBe(4);
    expect(cache.size).toBe(0);
    expect(cache.currentVersion).toBe(version2);
    expect(cache.syncVersion(version2)).toBe(0);
    expect(findWaterPath(state, from, to, { draft: 0, cache })!.cached).toBe(false);
    expect(findWaterPath(state, from, to, { draft: 0, cache })!.cached).toBe(true);
    expect(cache.size).toBe(1);

    // First syncVersion only pins the version; entries written under it stay.
    const pinned = new WaterPathCache();
    expect(pinned.syncVersion(version2)).toBe(0);
    expect(pinned.currentVersion).toBe(version2);
    expect(findWaterPath(state, from, to, { draft: 0, cache: pinned })!.cached).toBe(false);
    expect(pinned.size).toBe(1);

    // Cache size limit drops the oldest entry.
    const small = new WaterPathCache(2);
    const routes: [TileCoord, TileCoord][] = [
      [from, { x: 8, y: 2 }],
      [from, { x: 8, y: 8 }],
      [from, { x: 2, y: 8 }],
    ];
    for (const [a, b] of routes) {
      expect(findWaterPath(state, a, b, { draft: 0, cache: small })!.cached).toBe(false);
    }
    expect(small.size).toBe(2);
    expect(small.has(small.key(version2, routes[0]![0], routes[0]![1], 0))).toBe(false);
    expect(small.has(small.key(version2, routes[1]![0], routes[1]![1], 0))).toBe(true);
    expect(small.has(small.key(version2, routes[2]![0], routes[2]![1], 0))).toBe(true);
    small.clear();
    expect(small.size).toBe(0);
    const tiny = new WaterPathCache(0);
    expect(findWaterPath(state, from, to, { draft: 0, cache: tiny })!).not.toBeNull();

    // Ships share water tiles: two ships get the same path at the same time.
    const shipA = findWaterPath(state, from, to, { draft: 0 })!;
    const shipB = findWaterPath(state, from, to, { draft: 0 })!;
    expect(shipA.path).toEqual(shipB.path);
    const traffic = new SharedWaterTraffic();
    expect(traffic.place(10, 4, 4)).toBe(true);
    expect(traffic.place(20, 4, 4)).toBe(true);
    expect(traffic.at(4, 4)).toEqual([10, 20]);
    expect(Object.isFrozen(traffic.at(4, 4))).toBe(true);
    expect(traffic.place(0, 4, 4)).toBe(false);
    expect(traffic.place(30, 4.5, 4)).toBe(false);
    expect(traffic.move(10, 5, 5)).toBe(true);
    expect(traffic.move(99, 5, 5)).toBe(false);
    expect(traffic.at(4, 4)).toEqual([20]);
    expect(traffic.at(5, 5)).toEqual([10]);
    expect(traffic.positionOf(10)).toEqual({ x: 5, y: 5 });
    expect(Object.isFrozen(traffic.positionOf(10))).toBe(true);
    expect(traffic.positionOf(99)).toBeNull();
    expect(traffic.shipCount).toBe(2);
    expect(traffic.remove(20)).toBe(true);
    expect(traffic.remove(20)).toBe(false);
    expect(traffic.shipCount).toBe(1);
    traffic.clear();
    expect(traffic.shipCount).toBe(0);
  });

  test('dock quotes and builds check footprint, access depth and cost', () => {
    expect(DOCK_KINDS).toEqual(['river_dock', 'cargo_harbour', 'deep_port', 'boatyard']);
    expect(DOCK_KIND_DEFS.river_dock).toMatchObject({
      label: 'River Dock',
      role: 'stop',
      footprintSize: 1,
      footprintTiles: 1,
      baseCost: 3000,
      bays: 1,
      maxDraft: 0,
      berthDepth: 0,
      accessRadius: 0,
    });
    expect(DOCK_KIND_DEFS.cargo_harbour).toMatchObject({
      label: 'Cargo Harbour',
      footprintSize: 2,
      footprintTiles: 4,
      baseCost: 14_000,
      bays: 2,
      maxDraft: 1,
      berthDepth: 1,
      accessRadius: 1,
    });
    expect(DOCK_KIND_DEFS.deep_port).toMatchObject({
      label: 'Deep-Water Port',
      footprintSize: 3,
      footprintTiles: 9,
      baseCost: 40_000,
      bays: 4,
      maxDraft: 2,
      berthDepth: 2,
      accessRadius: 2,
    });
    expect(DOCK_KIND_DEFS.boatyard).toMatchObject({
      label: 'Boatyard',
      role: 'depot',
      footprintSize: 2,
      footprintTiles: 4,
      baseCost: 3000,
      bays: 0,
      maxDraft: 2,
      berthDepth: 0,
      accessRadius: 0,
    });
    expect(isDockKind('river_dock')).toBe(true);
    expect(isDockKind('pier')).toBe(false);
    expect(dockFootprint('cargo_harbour', { x: 1, y: 3 }).map(tileKey)).toEqual([
      '1,3',
      '2,3',
      '1,4',
      '2,4',
    ]);
    expect(dockFootprint('deep_port', { x: 0, y: 4 }).map(tileKey)).toEqual([
      '0,4',
      '1,4',
      '2,4',
      '0,5',
      '1,5',
      '2,5',
      '0,6',
      '1,6',
      '2,6',
    ]);
    expect(() => dockFootprint('pier' as DockKind, { x: 0, y: 0 })).toThrow();
    expect(() => dockFootprint('river_dock', { x: 0.5, y: 0 })).toThrow();

    const state = lakeState();
    // River dock: 1x1, touches shore depth 0 water.
    const river = quoteDockPlacement(state, 'river_dock', { x: 2, y: 3 });
    expect(river).toEqual({
      ok: true,
      kind: 'river_dock',
      label: 'River Dock',
      role: 'stop',
      tile: { x: 2, y: 3 },
      tiles: [{ x: 2, y: 3 }],
      entry: { x: 3, y: 3 },
      accessTiles: [{ x: 3, y: 3 }],
      accessDepth: 0,
      maxDraft: 0,
      berthDepth: 0,
      bays: 1,
      footprintTiles: 1,
      cost: 3000,
    });
    expect(Object.isFrozen(river)).toBe(true);
    expect(Object.isFrozen(river.tiles)).toBe(true);

    // Cargo harbour: 2x2, berth depth 1 within one water step of the quay.
    const harbour = quoteDockPlacement(state, 'cargo_harbour', { x: 1, y: 3 });
    expect(harbour.ok).toBe(true);
    expect(harbour.label).toBe('Cargo Harbour');
    expect(harbour.role).toBe('stop');
    expect(harbour.footprintTiles).toBe(4);
    expect((harbour.tiles as readonly TileCoord[]).map(tileKey)).toEqual([
      '1,3',
      '2,3',
      '1,4',
      '2,4',
    ]);
    expect(harbour.entry).toEqual({ x: 4, y: 4 });
    expect((harbour.accessTiles as readonly TileCoord[]).map(tileKey)).toEqual([
      '3,3',
      '4,3',
      '3,4',
      '4,4',
      '3,5',
    ]);
    expect(harbour.accessDepth).toBe(1);
    expect(harbour.maxDraft).toBe(1);
    expect(harbour.berthDepth).toBe(1);
    expect(harbour.bays).toBe(2);
    expect(harbour.cost).toBe(14_000);

    // Deep-water port: 3x3, berth depth 2 within two water steps of the quay.
    const deep = quoteDockPlacement(state, 'deep_port', { x: 0, y: 4 });
    expect(deep.ok).toBe(true);
    expect(deep.label).toBe('Deep-Water Port');
    expect(deep.footprintTiles).toBe(9);
    expect(deep.tiles).toHaveLength(9);
    expect(tileKey(deep.tiles![0]!)).toBe('0,4');
    expect(tileKey(deep.tiles![8]!)).toBe('2,6');
    expect(deep.entry).toEqual({ x: 5, y: 5 });
    expect(deep.accessDepth).toBe(2);
    expect(deep.maxDraft).toBe(2);
    expect(deep.berthDepth).toBe(2);
    expect(deep.bays).toBe(4);
    expect(deep.cost).toBe(40_000);
    expect(depthAt(state, deep.entry!.x, deep.entry!.y)).toBe(2);
    expect(depthAt(state, harbour.entry!.x, harbour.entry!.y)).toBe(1);
    expect(depthAt(state, river.entry!.x, river.entry!.y)).toBe(0);

    // Boatyard: 2x2 depot on shore next to any water, no bays.
    const yard = quoteDockPlacement(state, 'boatyard', { x: 3, y: 1 });
    expect(yard.ok).toBe(true);
    expect(yard.label).toBe('Boatyard');
    expect(yard.role).toBe('depot');
    expect(yard.bays).toBe(0);
    expect(yard.maxDraft).toBe(2);
    expect(yard.berthDepth).toBe(0);
    expect(yard.entry).toEqual({ x: 3, y: 3 });
    expect((yard.tiles as readonly TileCoord[]).map(tileKey)).toEqual([
      '3,1',
      '4,1',
      '3,2',
      '4,2',
    ]);
    expect(yard.cost).toBe(3000);

    // Build all four kinds and pay costs into buildSpend.
    const build = lakeState(100_000);
    const r = buildDock(build, 'river_dock', { x: 10, y: 9 });
    const h = buildDock(build, 'cargo_harbour', { x: 1, y: 3 });
    const d = buildDock(build, 'deep_port', { x: 0, y: 7 });
    const b = buildDock(build, 'boatyard', { x: 3, y: 1 });
    expect(r.ok).toBe(true);
    expect(h.ok).toBe(true);
    expect(d.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect(r.dock).toMatchObject({ id: 1, kind: 'river_dock', name: 'River Dock 1' });
    expect(h.dock).toMatchObject({ id: 2, kind: 'cargo_harbour', name: 'Cargo Harbour 2' });
    expect(d.dock).toMatchObject({ id: 3, kind: 'deep_port', name: 'Deep-Water Port 3' });
    expect(b.dock).toMatchObject({ id: 4, kind: 'boatyard', name: 'Boatyard 4' });
    expect(Object.isFrozen(r.dock)).toBe(true);
    expect(Object.isFrozen(r.dock!.tiles)).toBe(true);
        expect(r.dock).toMatchObject({ tile: { x: 10, y: 9 },
      entry: { x: 9, y: 9 },
      accessTiles: [{ x: 9, y: 9 }],
      accessDepth: 0,
      maxDraft: 0,
      berthDepth: 0,
      bays: 1,
    });
    // Deep port at (0,7) reaches deep water at (5,7).
    expect(d.dock).toMatchObject({
      tile: { x: 0, y: 7 },
      entry: { x: 5, y: 7 },
      accessDepth: 2,
      maxDraft: 2,
      berthDepth: 2,
      bays: 4,
    });
    expect(d.dock!.tiles.map(tileKey)).toEqual([
      '0,7',
      '1,7',
      '2,7',
      '0,8',
      '1,8',
      '2,8',
      '0,9',
      '1,9',
      '2,9',
    ]);
    expect(h.dock).toMatchObject({ entry: { x: 4, y: 4 }, accessDepth: 1 });
    expect(b.dock).toMatchObject({ entry: { x: 3, y: 3 }, accessDepth: 0, bays: 0 });
    expect(build.money).toBe(40_000);
    expect(build.buildSpend).toBe(60_000);
    expect(build.nextId).toBe(5);
    expect(build.docks?.version).toBe(1);
    expect(build.docks?.docks.map((dock) => dock.id)).toEqual([1, 2, 3, 4]);
    expect(build.docks?.docks.map((dock) => dock.kind)).toEqual([
      'river_dock',
      'cargo_harbour',
      'deep_port',
      'boatyard',
    ]);
    expect(build.docks?.docks.map((dock) => dock.bays)).toEqual([1, 2, 4, 0]);
    expect(build.docks?.docks.map((dock) => dock.maxDraft)).toEqual([0, 1, 2, 2]);
    expect(build.docks?.docks.map((dock) => dock.berthDepth)).toEqual([0, 1, 2, 0]);
    const saved = JSON.parse(JSON.stringify(build)) as GameState;
    expect(saved.docks).toEqual(build.docks);
    expect(isDocksState(saved.docks, 12)).toBe(true);

    // Custom name and invalid names.
    const named = buildDock(lakeState(), 'river_dock', { x: 2, y: 3 }, { name: '  Old Quay  ' });
    expect(named.ok).toBe(true);
    expect(named.dock?.name).toBe('Old Quay');
    expect(buildDock(lakeState(), 'river_dock', { x: 2, y: 3 }, { name: '   ' }).error).toBe(
      'Dock name must be 1-80 characters.',
    );
    expect(
      buildDock(lakeState(), 'river_dock', { x: 2, y: 3 }, { name: 'x'.repeat(81) }).error,
    ).toBe('Dock name must be 1-80 characters.');

    // Water, roads and bounds.
    expect(quoteDockPlacement(lakeState(), 'river_dock', { x: 3, y: 3 }).error).toBe(
      'Cannot build on water.',
    );
    expect(quoteDockPlacement(lakeState(), 'cargo_harbour', { x: 2, y: 2 }).error).toBe(
      'Cannot build on water.',
    );
    expect(quoteDockPlacement(lakeState(), 'deep_port', { x: 8, y: 8 }).error).toBe(
      'Cannot build on water.',
    );
    const roady = lakeState();
    roady.roads![9 * 12 + 2] = true;
    expect(quoteDockPlacement(roady, 'river_dock', { x: 2, y: 9 }).error).toBe(
      'Cannot build a dock on a road.',
    );
    expect(quoteDockPlacement(lakeState(), 'river_dock', { x: 12, y: 0 }).error).toBe(
      'Outside the map.',
    );
    expect(quoteDockPlacement(lakeState(), 'river_dock', { x: -1, y: 0 }).error).toBe(
      'Outside the map.',
    );
    expect(quoteDockPlacement(lakeState(), 'river_dock', { x: 1.5, y: 0 }).error).toBe(
      'Dock anchor must be a whole tile coordinate.',
    );
    expect(quoteDockPlacement(lakeState(), 'river_dock', { x: Number.NaN, y: 0 }).error).toBe(
      'Dock anchor must be a whole tile coordinate.',
    );
    expect(quoteDockPlacement(lakeState(), 'deep_port', { x: 10, y: 0 }).error).toBe(
      'Dock footprint is outside the map.',
    );
    expect(quoteDockPlacement(lakeState(), 'cargo_harbour', { x: 11, y: 11 }).error).toBe(
      'Dock footprint is outside the map.',
    );
    expect(quoteDockPlacement(lakeState(), 'pier' as DockKind, { x: 2, y: 9 }).error).toBe(
      'Unknown dock kind: pier.',
    );
    expect(quoteDockPlacement(lakeState(), 'river_dock', null as unknown as TileCoord).error).toBe(
      'Dock anchor must be a whole tile coordinate.',
    );

    // Access rules: no water next to the footprint.
    expect(quoteDockPlacement(lakeState(), 'river_dock', { x: 0, y: 0 }).error).toBe(
      'River Dock needs water access next to it.',
    );
    expect(quoteDockPlacement(lakeState(), 'boatyard', { x: 0, y: 0 }).error).toBe(
      'Boatyard needs water access next to it.',
    );
    expect(quoteDockPlacement(lakeState(), 'cargo_harbour', { x: 0, y: 3 }).error).toBe(
      'Cargo Harbour needs water access next to it.',
    );
    expect(quoteDockPlacement(lakeState(), 'deep_port', { x: 0, y: 0 }).error).toBe(
      'Deep-Water Port needs water access next to it.',
    );

    // Access depth: a 3x3 pond has shore 0 and coastal 1 only, no deep water.
    const pond = makeState(9, 1, [
      [3, 3, 0],
      [4, 3, 0],
      [5, 3, 0],
      [3, 4, 0],
      [4, 4, 0],
      [5, 4, 0],
      [3, 5, 0],
      [4, 5, 0],
      [5, 5, 0],
    ]);
    expect(depthAt(pond, 3, 3)).toBe(0);
    expect(depthAt(pond, 4, 4)).toBe(1);
    expect(quoteDockPlacement(pond, 'river_dock', { x: 2, y: 3 }).ok).toBe(true);
    expect(quoteDockPlacement(pond, 'boatyard', { x: 1, y: 2 }).ok).toBe(true);
    expect(quoteDockPlacement(pond, 'cargo_harbour', { x: 1, y: 2 }).error).toBe(
      'Cargo Harbour needs depth 1 water access.',
    );
    expect(quoteDockPlacement(pond, 'deep_port', { x: 0, y: 2 }).error).toBe(
      'Deep-Water Port needs depth 2 water access.',
    );
    expect(quoteDockPlacement(pond, 'deep_port', { x: 0, y: 2 }).ok).toBe(false);

    // Occupied tiles by docks, stops, industries, depots, stations and towns.
    const base = lakeState();
    expect(buildDock(base, 'river_dock', { x: 2, y: 9 }).ok).toBe(true);
    expect(quoteDockPlacement(base, 'river_dock', { x: 2, y: 9 }).error).toBe(
      'This tile is already in use.',
    );
    const blockers: ((state: GameState) => void)[] = [
      (s) => {
        s.stopBays = {
          version: 1,
          stops: [
            {
              id: 1,
              kind: 'truck_stop',
              name: 'Stop',
              tile: { x: 2, y: 9 },
              orientation: 0,
              tiles: [{ x: 2, y: 9 }],
              entry: { x: 3, y: 9 },
              exit: { x: 1, y: 9 },
              bays: 1,
              industryId: null,
            },
          ],
        };
      },
      (s) => {
        s.industries = [
          {
            id: 1,
            typeId: 'x',
            tile: { x: 2, y: 9 },
            rotation: 0,
            tiles: [{ x: 2, y: 9 }],
            stock: 0,
            inputStock: 0,
          },
        ] as unknown as GameState['industries'];
      },
      (s) => {
        s.depots = [{ id: 1, tile: { x: 2, y: 9 }, orientation: 0 }] as unknown as GameState['depots'];
      },
      (s) => {
        s.stations = [
          { id: 1, tile: { x: 2, y: 9 }, orientation: 0, industryId: null, waiting: 0 },
        ] as unknown as GameState['stations'];
      },
      (s) => {
        s.towns = [
          {
            id: 1,
            name: 'Town',
            kind: 'town',
            tile: { x: 2, y: 9 },
            buildings: [{ tile: { x: 2, y: 9 }, variant: 0, floors: 1, rotation: 0 }],
          },
        ] as unknown as GameState['towns'];
      },
    ];
    for (const block of blockers) {
      const blocked = JSON.parse(JSON.stringify(base)) as GameState;
      block(blocked);
      expect(quoteDockPlacement(blocked, 'river_dock', { x: 2, y: 9 }).error).toBe(
        'This tile is already in use.',
      );
    }

    // Money checks: no dock, no money spent, no docks state created.
    const poorRiver = lakeState(2999);
    const failRiver = buildDock(poorRiver, 'river_dock', { x: 2, y: 9 });
    expect(failRiver.ok).toBe(false);
    expect(failRiver.error).toBe('Not enough money.');
    expect(failRiver.quote?.ok).toBe(true);
    expect(poorRiver.money).toBe(2999);
    expect(poorRiver.buildSpend).toBe(0);
    expect(poorRiver.nextId).toBe(1);
    expect(poorRiver.docks).toBeUndefined();
    expect(buildDock(lakeState(13_999), 'cargo_harbour', { x: 1, y: 3 }).error).toBe(
      'Not enough money.',
    );
    expect(buildDock(lakeState(39_999), 'deep_port', { x: 0, y: 4 }).error).toBe(
      'Not enough money.',
    );
    expect(buildDock(lakeState(2999), 'boatyard', { x: 3, y: 1 }).error).toBe(
      'Not enough money.',
    );

    // Invalid game state.
    expect(quoteDockPlacement(null as unknown as GameState, 'river_dock', { x: 2, y: 9 }).error).toBe(
      'Invalid map state.',
    );
    expect(
      quoteDockPlacement({ ...lakeState(), heights: [] } as unknown as GameState, 'river_dock', {
        x: 2,
        y: 9,
      }).error,
    ).toBe('Terrain heights must cover every map tile.');
    expect(
      quoteDockPlacement({ ...lakeState(), nextId: 0 } as unknown as GameState, 'river_dock', {
        x: 2,
        y: 9,
      }).error,
    ).toBe('Game nextId must be a positive integer.');
  });

  test('dock draft rules, removal and save round trip', () => {
    // Ship draft against dock type.
    expect(dockAcceptsDraft('river_dock', 0)).toBe(true);
    expect(dockAcceptsDraft('river_dock', 1)).toBe(false);
    expect(dockAcceptsDraft('river_dock', 2)).toBe(false);
    expect(dockAcceptsDraft('cargo_harbour', 0)).toBe(true);
    expect(dockAcceptsDraft('cargo_harbour', 1)).toBe(true);
    expect(dockAcceptsDraft('cargo_harbour', 2)).toBe(false);
    expect(dockAcceptsDraft('deep_port', 0)).toBe(true);
    expect(dockAcceptsDraft('deep_port', 1)).toBe(true);
    expect(dockAcceptsDraft('deep_port', 2)).toBe(true);
    expect(dockAcceptsDraft('boatyard', 0)).toBe(false);
    expect(dockAcceptsDraft('boatyard', 1)).toBe(false);
    expect(dockAcceptsDraft('boatyard', 2)).toBe(false);
    expect(dockAcceptsDraft('pier' as DockKind, 0)).toBe(false);
    expect(dockAcceptsDraft('river_dock', -1)).toBe(false);
    expect(dockAcceptsDraft('river_dock', 3)).toBe(false);
    expect(dockAcceptsDraft('river_dock', 0.5)).toBe(false);
    expect(dockAcceptsDraft('river_dock', Number.NaN)).toBe(false);

    const state = lakeState(200_000);
    expect(buildDock(state, 'river_dock', { x: 10, y: 9 }).ok).toBe(true);
    expect(buildDock(state, 'cargo_harbour', { x: 1, y: 3 }).ok).toBe(true);
    expect(buildDock(state, 'deep_port', { x: 0, y: 7 }).ok).toBe(true);
    expect(buildDock(state, 'boatyard', { x: 3, y: 1 }).ok).toBe(true);
    const harbour = getDockById(state, 2)!;
    const yard = getDockById(state, 4)!;
    expect(canShipUseDock(harbour, 1)).toBe(true);
    expect(canShipUseDock(harbour, 2)).toBe(false);
    expect(canShipUseDock(yard, 0)).toBe(false);
    expect(canShipUseDock(null as unknown as typeof harbour, 0)).toBe(false);

    // Read helpers.
    expect(listDocks(state)).toHaveLength(4);
    expect(Object.isFrozen(listDocks(state))).toBe(true);
    expect(Object.isFrozen(listDocks(state)[0])).toBe(true);
    expect(getDockById(state, 3)?.kind).toBe('deep_port');
    expect(getDockById(state, 99)).toBeNull();
    expect(getDockById(state, 0)).toBeNull();
    expect(getDockAt(state, 1, 4)?.id).toBe(2);
    expect(getDockAt(state, 1, 8)?.id).toBe(3);
    expect(getDockAt(state, 5, 5)).toBeNull();
    expect(getDockAt(state, 1.5, 8)).toBeNull();
    expect(readDocksState(state)?.docks).toHaveLength(4);
    expect(Object.isFrozen(readDocksState(state))).toBe(true);
    expect(readDocksState({ ...state, docks: undefined })).toBeNull();
    expect(createDocksState()).toEqual({ version: 1, docks: [] });

    // Removal frees tiles, refunds nothing and keeps ids used.
    const moneyBefore = state.money;
    const removed = removeDock(state, 2);
    expect(removed.ok).toBe(true);
    expect(removed.removed?.kind).toBe('cargo_harbour');
    expect(removed.freedTiles?.map(tileKey)).toEqual(['1,3', '2,3', '1,4', '2,4']);
    expect(Object.isFrozen(removed.freedTiles)).toBe(true);
    expect(state.money).toBe(moneyBefore);
    expect(listDocks(state).map((dock) => dock.id)).toEqual([1, 3, 4]);
    expect(getDockById(state, 2)).toBeNull();
    expect(removeDock(state, 2).error).toBe('Unknown dock 2.');
    expect(removeDock(state, 0).error).toBe('Dock id must be a positive whole number.');
    expect(removeDockAt(state, 1, 8).removed?.id).toBe(3);
    expect(removeDockAt(state, 0, 0).error).toBe('No dock on this tile.');
    expect(removeDockAt(state, 1.5, 0).error).toBe('Invalid tile coordinate.');
    expect(bulldozeDockAt(state, 3, 1).removed?.id).toBe(4);
    expect(getDockById(state, 4)).toBeNull();

    // A removed tile is free to build on again with the next id.
    expect(removeDock(state, 1).ok).toBe(true);
    const rebuilt = buildDock(state, 'cargo_harbour', { x: 1, y: 3 });
    expect(rebuilt.ok).toBe(true);
    expect(rebuilt.dock?.id).toBe(5);
    expect(state.nextId).toBe(6);
    expect(state.money).toBe(moneyBefore - 14_000);

    // Save round trip: plain JSON passes strict and clean checks.
    const saved = JSON.parse(JSON.stringify(state)) as GameState;
    expect(saved.docks).toEqual(state.docks);
    expect(isDocksState(saved.docks, 12)).toBe(true);
    expect(isDocksState(saved.docks)).toBe(true);
    const san = sanitizeDocksState(saved.docks, 12);
    // Deep equality via JSON is enough for plain JSON state; toEqual can disagree on
    // non-serialized values, so compare the serialized forms here.
    expect(JSON.stringify(san)).toBe(JSON.stringify(state.docks));
    expect(JSON.stringify(readDocksState(saved)?.docks)).toBe(JSON.stringify(state.docks?.docks));
    expect(getDockById(saved, 5)?.tiles.map(tileKey)).toEqual(['1,3', '2,3', '1,4', '2,4']);
    expect(isDockRecord(saved.docks!.docks[0], 12)).toBe(true);
    expect(isDockRecord(saved.docks!.docks[0])).toBe(true);
    expect(isDocksState(saved.docks, 5)).toBe(false);
    expect(sanitizeDocksState(saved.docks, 5)).toEqual({ version: 1, docks: [] });

    // Sanitize drops duplicates, overlaps, bad shapes and out-of-bounds records.
    const valid = JSON.parse(JSON.stringify(state.docks)) as GameState['docks'] & object;
    const good = valid.docks[0]!;
    const overlap = JSON.parse(JSON.stringify(good)) as typeof good;
    overlap.id = 50;
    overlap.tile = { x: 1, y: 9 };
    overlap.tiles = [
      { x: 1, y: 9 },
      { x: 2, y: 9 },
      { x: 1, y: 10 },
      { x: 2, y: 10 },
    ];
    // (1,9) is not part of the river dock footprint at (2,9) (1x1); use tile (2,9) overlap.
    overlap.tile = { x: 2, y: 8 };
    overlap.tiles = dockFootprint('cargo_harbour', { x: 2, y: 8 }).map((tile) => ({
      x: tile.x,
      y: tile.y,
    }));
    overlap.entry = { x: 4, y: 8 };
    overlap.accessTiles = [
      { x: 3, y: 8 },
      { x: 4, y: 8 },
    ];
    const badGeometry = JSON.parse(JSON.stringify(valid.docks[0]!)) as typeof good;
    badGeometry.id = 51;
    badGeometry.kind = 'cargo_harbour';
    badGeometry.tile = { x: 10, y: 10 };
    const badBays = JSON.parse(JSON.stringify(valid.docks[0]!)) as typeof good;
    badBays.id = 52;
    badBays.bays = 4;
    const duplicate = JSON.parse(JSON.stringify(good)) as typeof good;
    const outOfBounds = JSON.parse(JSON.stringify(good)) as typeof good;
    outOfBounds.id = 53;
    outOfBounds.tile = { x: 20, y: 20 };
    outOfBounds.tiles = [{ x: 20, y: 20 }];
    outOfBounds.entry = { x: 21, y: 20 };
    outOfBounds.accessTiles = [{ x: 21, y: 20 }];
    const dirty = {
      version: 1,
      docks: [
        good,
        duplicate,
        overlap,
        badGeometry,
        badBays,
        { id: 54, kind: 'pier' },
        { id: 0, kind: 'river_dock' },
        'junk',
        outOfBounds,
      ],
    };
    expect(isDocksState(dirty, 12)).toBe(false);
    const cleaned = sanitizeDocksState(dirty, 12);
    expect(cleaned?.docks.map((dock) => dock.id)).toEqual([good.id, 50]);
    expect(isDocksState(cleaned, 12)).toBe(true);
    expect(sanitizeDocksState(null, 12)).toBeNull();
    expect(sanitizeDocksState({ version: 2, docks: [] }, 12)).toBeNull();
    expect(sanitizeDocksState({ version: 1, docks: 'x' }, 12)).toBeNull();
    expect(sanitizeDocksState({ version: 1, docks: [] }, 0)).toBeNull();
    expect(sanitizeDocksState({ version: 1, docks: [outOfBounds] }, 12)?.docks).toEqual([]);
    expect(sanitizeDocksState({ version: 1, docks: [overlap] }, 12)?.docks.map((d) => d.id)).toEqual([
      50,
    ]);
  });

  test('ships share water tiles and docks queue by bay', () => {
    // Build docks on both ends of water lanes: river, harbour and deep-water port.
    const state = lakeState(200_000);
    const r1 = buildDock(state, 'river_dock', { x: 2, y: 3 });
    const r2 = buildDock(state, 'river_dock', { x: 2, y: 9 });
    const h1 = buildDock(state, 'cargo_harbour', { x: 4, y: 1 });
    const h2 = buildDock(state, 'cargo_harbour', { x: 1, y: 7 });
    const d1 = buildDock(state, 'deep_port', { x: 0, y: 4 });
    const d2 = buildDock(state, 'deep_port', { x: 7, y: 0 });
    for (const built of [r1, r2, h1, h2, d1, d2]) expect(built.ok).toBe(true);
    expect(r1.dock?.entry).toEqual({ x: 3, y: 3 });
    expect(r2.dock?.entry).toEqual({ x: 3, y: 9 });
    expect(h1.dock?.entry).toEqual({ x: 4, y: 4 });
    expect(h2.dock?.entry).toEqual({ x: 4, y: 7 });
    expect(d1.dock?.entry).toEqual({ x: 5, y: 5 });
    expect(d2.dock?.entry).toEqual({ x: 7, y: 5 });
    expect(depthAt(state, 3, 3)).toBe(0);
    expect(depthAt(state, 4, 4)).toBe(1);
    expect(depthAt(state, 4, 7)).toBe(1);
    expect(depthAt(state, 5, 5)).toBe(2);
    expect(depthAt(state, 7, 5)).toBe(2);

    // Boats share water tiles: the same lane works for two ships at the same time.
    const barge1 = findWaterPath(state, r1.dock!.entry, r2.dock!.entry, { draft: 0 })!;
    const barge2 = findWaterPath(state, r1.dock!.entry, r2.dock!.entry, { draft: 0 })!;
    expect(barge1).not.toBeNull();
    expect(barge1.path).toEqual(barge2.path);
    expect(barge1.steps).toBe(6);
    expect(barge1.path.every((tile) => depthAt(state, tile.x, tile.y) >= 0)).toBe(true);
    const traffic = new SharedWaterTraffic();
    expect(traffic.place(1, 3, 6)).toBe(true);
    expect(traffic.place(2, 3, 6)).toBe(true);
    expect(traffic.at(3, 6)).toEqual([1, 2]);
    expect(barge1.path.some((tile) => tile.x === 3 && tile.y === 6)).toBe(true);

    // Harbour berths are coastal water; harbour-to-harbour works for draft 1.
    const coaster = findWaterPath(state, h1.dock!.entry, h2.dock!.entry, { draft: 1 })!;
    expect(coaster).not.toBeNull();
    expect(coaster.steps).toBe(3);
    expect(coaster.path.every((tile) => depthAt(state, tile.x, tile.y) >= 1)).toBe(true);
    expect(findWaterPath(state, h1.dock!.entry, h2.dock!.entry, { draft: 2 })).toBeNull();

    // Deep-water berths are deep water; only draft 2 works berth to berth at depth 2.
    const container = findWaterPath(state, d1.dock!.entry, d2.dock!.entry, { draft: 2 })!;
    expect(container).not.toBeNull();
    expect(container.steps).toBe(2);
    expect(container.directions).toEqual(['east', 'east']);
    expect(container.path.every((tile) => depthAt(state, tile.x, tile.y) === 2)).toBe(true);
    expect(findWaterPath(state, d1.dock!.entry, d2.dock!.entry, { draft: 1 })!.steps).toBe(2);

    // Dock bay queue: harbour 1 (2 bays), harbour 2 (2 bays), river 1 (1 bay).
    const controller = new DockBayController();
    const harbour1Id = h1.dock!.id;
    const harbour2Id = h2.dock!.id;
    const riverId = r1.dock!.id;
    expect(controller.registerDock(harbour2Id, 2)).toBe(true);
    expect(controller.registerDock(riverId, 1)).toBe(true);
    expect(controller.registerDock(harbour1Id, 0)).toBe(false);
    expect(controller.registerDock(0, 1)).toBe(false);
    expect(controller.registerDock(harbour1Id, 5)).toBe(false);
    expect(controller.registerDock(harbour1Id, 1.5)).toBe(false);
    expect(controller.dockCount).toBe(2);
    expect(controller.baysOf(harbour2Id)).toBe(2);
    expect(controller.baysOf(harbour1Id)).toBe(0);

    // Two free bays fill; extra ships wait in FIFO order, no duplicates.
    expect(controller.requestBay(10, harbour2Id)).toBe('enter');
    expect(controller.bayOf(harbour2Id, 10)).toBe(1);
    expect(controller.requestBay(20, harbour2Id)).toBe('enter');
    expect(controller.bayOf(harbour2Id, 20)).toBe(2);
    expect(controller.requestBay(30, harbour2Id)).toBe('wait');
    expect(controller.requestBay(40, harbour2Id)).toBe('wait');
    expect(controller.positionOf(30, harbour2Id)).toBe(0);
    expect(controller.positionOf(40, harbour2Id)).toBe(1);
    expect(controller.positionOf(50, harbour2Id)).toBe(-1);
    expect(controller.requestBay(30, harbour2Id)).toBe('wait');
    expect(controller.requestBay(10, harbour2Id)).toBe('enter');
    expect(controller.occupied(harbour2Id)).toEqual([10, 20]);
    expect(controller.waiting(harbour2Id)).toEqual([30, 40]);
    expect(controller.waitingCount(harbour2Id)).toBe(2);
    expect(Object.isFrozen(controller.occupied(harbour2Id))).toBe(true);
    expect(Object.isFrozen(controller.waiting(harbour2Id))).toBe(true);
    expect(controller.bayOf(harbour2Id, 99)).toBe(0);
    expect(controller.waitingCount(harbour1Id)).toBe(0);
    expect(controller.positionOf(30, 999)).toBe(-1);

    // A single-bay river dock takes one ship and queues the next.
    expect(controller.requestBay(10, riverId)).toBe('enter');
    expect(controller.bayOf(riverId, 10)).toBe(1);
    expect(controller.requestBay(20, riverId)).toBe('wait');
    expect(controller.occupied(riverId)).toEqual([10]);
    expect(controller.waiting(riverId)).toEqual([20]);

    // Release grants the bay to the next waiting ship in order.
    expect(controller.releaseBay(10, harbour2Id)).toBe(30);
    expect(controller.bayOf(harbour2Id, 10)).toBe(0);
    expect(controller.occupied(harbour2Id)).toEqual([20, 30]);
    expect(controller.bayOf(harbour2Id, 20)).toBe(1);
    expect(controller.bayOf(harbour2Id, 30)).toBe(2);
    expect(controller.waiting(harbour2Id)).toEqual([40]);
    expect(controller.releaseBay(20, harbour2Id)).toBe(40);
    expect(controller.occupied(harbour2Id)).toEqual([30, 40]);
    expect(controller.waiting(harbour2Id)).toEqual([]);
    expect(controller.releaseBay(30, harbour2Id)).toBeNull();
    expect(controller.occupied(harbour2Id)).toEqual([40]);
    expect(controller.releaseBay(40, harbour2Id)).toBeNull();
    expect(controller.occupied(harbour2Id)).toEqual([]);
    expect(controller.releaseBay(99, harbour2Id)).toBeNull();
    expect(controller.releaseBay(0, harbour2Id)).toBeNull();
    expect(controller.releaseBay(10, 999)).toBeNull();
    // Releasing a waiting ship drops it from the queue without freeing a bay.
    expect(controller.requestBay(50, harbour2Id)).toBe('enter');
    expect(controller.requestBay(60, harbour2Id)).toBe('enter');
    expect(controller.requestBay(70, harbour2Id)).toBe('wait');
    expect(controller.releaseBay(70, harbour2Id)).toBeNull();
    expect(controller.waiting(harbour2Id)).toEqual([]);
    expect(controller.occupied(harbour2Id)).toEqual([50, 60]);

    // River dock handoff.
    expect(controller.releaseBay(10, riverId)).toBe(20);
    expect(controller.occupied(riverId)).toEqual([20]);
    expect(controller.waiting(riverId)).toEqual([]);
    expect(controller.releaseBay(20, riverId)).toBeNull();
    expect(controller.occupied(riverId)).toEqual([]);

    // releaseAll leaves every bay, drops queue entries and reports each grant.
    expect(controller.requestBay(70, harbour2Id)).toBe('wait');
    expect(controller.releaseAll(50)).toEqual([{ dockId: harbour2Id, granted: 70 }]);
    expect(Object.isFrozen(controller.releaseAll(60))).toBe(true);
    expect(controller.occupied(harbour2Id)).toEqual([70]);
    expect(controller.waiting(harbour2Id)).toEqual([]);
    expect(controller.releaseAll(60)).toEqual([]);
    expect(controller.occupied(harbour2Id)).toEqual([70]);
    expect(controller.requestBay(80, riverId)).toBe('enter');
    expect(controller.requestBay(90, riverId)).toBe('wait');
    expect(controller.releaseAll(80)).toEqual([{ dockId: riverId, granted: 90 }]);
    expect(controller.occupied(riverId)).toEqual([90]);
    expect(controller.waiting(riverId)).toEqual([]);
    expect(controller.releaseAll(999)).toEqual([]);
    expect(controller.releaseAll(0)).toEqual([]);

    // abandon: targeted drop from queue, then release of a bay.
    expect(controller.requestBay(100, riverId)).toBe('wait');
    expect(controller.requestBay(110, riverId)).toBe('wait');
    controller.abandon(110, riverId);
    expect(controller.waiting(riverId)).toEqual([100]);
    expect(controller.requestBay(120, riverId)).toBe('wait');
    expect(controller.waiting(riverId)).toEqual([100, 120]);
    controller.abandon(120);
    expect(controller.waiting(riverId)).toEqual([100]);
    controller.abandon(100, riverId);
    expect(controller.waiting(riverId)).toEqual([]);
    expect(controller.occupied(riverId)).toEqual([90]);
    controller.abandon(90, riverId);
    expect(controller.occupied(riverId)).toEqual([]);
    controller.abandon(0);
    controller.abandon(5, 999);
    expect(controller.occupied(harbour2Id)).toEqual([70]);

    // Unknown docks and invalid ids wait; unregister and clear drop the queue.
    expect(controller.requestBay(10, 999)).toBe('wait');
    expect(controller.requestBay(0, riverId)).toBe('wait');
    expect(controller.requestBay(10, 0)).toBe('wait');
    expect(controller.requestBay(-1, riverId)).toBe('wait');
    controller.unregisterDock(harbour2Id);
    expect(controller.baysOf(harbour2Id)).toBe(0);
    expect(controller.requestBay(10, harbour2Id)).toBe('wait');
    expect(controller.dockCount).toBe(1);
    controller.clear();
    expect(controller.dockCount).toBe(0);
    expect(controller.requestBay(10, riverId)).toBe('wait');
  });
});
