import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { saveGame, loadGame } from '../../../src/save';
import { tileCenterX, tileCenterZ, tileTopY } from '../../../src/render/coords';
import {
  ONE_WAY_ROAD_STYLE,
  createOneWayRoadMarkers,
  disposeOneWayRoadMarkers,
  getOneWayMarkerData,
  oneWayDirectionYaw,
  type OneWayRenderState,
} from '../../../src/render/models/road/oneway';
import { createRoadGraph, type RoadGraph } from '../../../src/sim/roads/graph';
import {
  canTravelOneWay,
  clearAllOneWay,
  clearOneWayEdge,
  clearOneWayTile,
  createOneWayState,
  ensureOneWayState,
  findOneWayPath,
  getOneWayEdgeMark,
  getOneWayTileDirection,
  isOneWayEdge,
  isOneWayState,
  markOneWayEdge,
  markOneWayTile,
  pruneOneWayState,
  readOneWayState,
  sanitizeOneWayState,
  setOneWayState,
} from '../../../src/sim/roads/oneway';
import { Simulation } from '../../../src/sim/simulation';
import type { GameState, TileCoord } from '../../../src/sim/types';

type StorageShim = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
};

function makeState(size: number, flatHeight = 1): GameState {
  const count = size * size;
  return {
    mapSize: size,
    heights: new Array<number>(count).fill(flatHeight),
    roads: new Array<boolean>(count).fill(false),
  } as unknown as GameState;
}

function addRoads(state: GameState, tiles: TileCoord[]): void {
  for (const tile of tiles) {
    state.roads[tile.y * state.mapSize + tile.x] = true;
  }
}

function graphFor(state: GameState): RoadGraph {
  return createRoadGraph({ state, graphVersion: 0 });
}

function coords(path: { path: TileCoord[] } | null): string[] {
  return (path?.path ?? []).map((tile) => `${tile.x},${tile.y}`);
}

describe('RD-005 one-way roads', () => {
  test('marks one-way tiles and edges, validates input, sanitizes and prunes state', () => {
    const state = makeState(4);
    addRoads(state, [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
      { x: 1, y: 1 },
    ]);
    expect(readOneWayState(state)).toBeNull();
    expect(ensureOneWayState(state)).toEqual({ version: 1, tiles: [], edges: [] });
    expect(state.oneWay).toEqual({ version: 1, tiles: [], edges: [] });
    expect(Object.prototype.propertyIsEnumerable.call(state, 'oneWay')).toBe(true);
    expect(JSON.parse(JSON.stringify(state)).oneWay).toEqual({ version: 1, tiles: [], edges: [] });

    // Tile rules: valid road only, replace on same tile, clear removes.
    expect(markOneWayTile(state, 0, 0, 'east')).toEqual({ ok: true });
    expect(getOneWayTileDirection(state, 0, 0)).toBe('east');
    expect(markOneWayTile(state, 0, 0, 'south')).toEqual({ ok: true });
    expect(getOneWayTileDirection(state, 0, 0)).toBe('south');
    expect(readOneWayState(state)!.tiles).toEqual([{ x: 0, y: 0, direction: 'south' }]);
    expect(markOneWayTile(state, 3, 3, 'east')).toEqual({
      ok: false,
      error: 'No road on this tile.',
    });
    expect(markOneWayTile(state, 4, 0, 'east').ok).toBe(false);
    expect(markOneWayTile(state, 0, 0, 'up' as never).ok).toBe(false);
    expect(getOneWayTileDirection(state, 3, 3)).toBeNull();
    expect(clearOneWayTile(state, 0, 0)).toEqual({ ok: true });
    expect(getOneWayTileDirection(state, 0, 0)).toBeNull();
    expect(clearOneWayTile(state, 0, 0)).toEqual({ ok: true });
    expect(clearOneWayTile(state, 9, 9).ok).toBe(false);

    // Edge rules: mark direction from -> to; the reverse pair is blocked.
    const a = { x: 0, y: 0 };
    const b = { x: 1, y: 0 };
    expect(markOneWayEdge(state, a, b)).toEqual({ ok: true });
    expect(getOneWayEdgeMark(state, a, b)).toEqual({
      from: { x: 0, y: 0 },
      to: { x: 1, y: 0 },
      direction: 'east',
    });
    expect(isOneWayEdge(state, a, b)).toBe(true);
    expect(isOneWayEdge(state, b, a)).toBe(true);
    expect(canTravelOneWay(state, a, b)).toBe(true);
    expect(canTravelOneWay(state, b, a)).toBe(false);
    expect(canTravelOneWay(state, a, { x: 2, y: 0 })).toBe(false);
    expect(canTravelOneWay(state, a, { x: 0, y: 2 })).toBe(false);

    // Re-marking the opposite direction switches the allowed way.
    expect(markOneWayEdge(state, b, a)).toEqual({ ok: true });
    expect(getOneWayEdgeMark(state, a, b)).toEqual({
      from: { x: 1, y: 0 },
      to: { x: 0, y: 0 },
      direction: 'west',
    });
    expect(isOneWayEdge(state, a, b)).toBe(true);
    expect(canTravelOneWay(state, a, b)).toBe(false);
    expect(canTravelOneWay(state, b, a)).toBe(true);
    expect(readOneWayState(state)!.edges).toHaveLength(1);

    // Edge rejections: non-adjacent, non-road, out of bounds.
    expect(markOneWayEdge(state, { x: 0, y: 0 }, { x: 2, y: 0 })).toEqual({
      ok: false,
      error: 'One-way edges need two adjacent tiles.',
    });
    expect(markOneWayEdge(state, { x: 0, y: 0 }, { x: -1, y: 0 }).ok).toBe(false);
    expect(markOneWayEdge(state, { x: 1, y: 1 }, { x: 2, y: 1 })).toEqual({
      ok: false,
      error: 'Both tiles need a road.',
    });
    expect(markOneWayEdge(state, { x: 4, y: 0 }, { x: 3, y: 0 }).ok).toBe(false);
    expect(clearOneWayEdge(state, { x: 2, y: 0 }, { x: 0, y: 0 }).ok).toBe(false);
    expect(clearOneWayEdge(state, b, a)).toEqual({ ok: true });
    expect(isOneWayEdge(state, a, b)).toBe(false);
    expect(canTravelOneWay(state, a, b)).toBe(true);

    // Tile + edge marks save as plain JSON.
    markOneWayTile(state, 1, 0, 'east');
    markOneWayEdge(state, a, b);
    const saved = JSON.parse(JSON.stringify(state)).oneWay;
    expect(saved).toEqual({
      version: 1,
      tiles: [{ x: 1, y: 0, direction: 'east' }],
      edges: [{ from: { x: 0, y: 0 }, to: { x: 1, y: 0 }, direction: 'east' }],
    });
    expect(readOneWayState(state)).toEqual(saved);

    // Sanitize drops out-of-bounds/non-road marks and dedupes; bad shape gives null.
    const raw = {
      version: 1,
      tiles: [
        { x: 1, y: 0, direction: 'north' },
        { x: 3, y: 3, direction: 'east' }, // no road
        { x: 9, y: 9, direction: 'east' }, // outside
      ],
      edges: [
        { from: { x: 0, y: 0 }, to: { x: 1, y: 0 }, direction: 'south' }, // fixed to east
        { from: { x: 0, y: 0 }, to: { x: 2, y: 0 }, direction: 'east' }, // not adjacent
        { from: { x: 0, y: 1 }, to: { x: 0, y: 0 }, direction: 'north' }, // no road at 0,1
      ],
    };
    expect(sanitizeOneWayState(raw, 4, state.roads)).toEqual({
      version: 1,
      tiles: [{ x: 1, y: 0, direction: 'north' }],
      edges: [{ from: { x: 0, y: 0 }, to: { x: 1, y: 0 }, direction: 'east' }],
    });
    expect(sanitizeOneWayState(null, 4, state.roads)).toBeNull();
    expect(sanitizeOneWayState({ version: 2, tiles: [], edges: [] }, 4, state.roads)).toBeNull();
    expect(isOneWayState(createOneWayState())).toBe(true);
    expect(isOneWayState({ version: 1, tiles: [], edges: [{ from: { x: 0, y: 0 }, to: { x: 0, y: 0 }, direction: 'east' }] })).toBe(false);
    expect(setOneWayState(state, { version: 1 })).toEqual({
      ok: false,
      error: 'Invalid one-way state.',
    });
    expect(setOneWayState(state, { version: 1, tiles: [{ x: 2, y: 0, direction: 'west' }], edges: [] })).toEqual({ ok: true });
    expect(getOneWayTileDirection(state, 2, 0)).toBe('west');

    // Prune removes marks whose road tile was removed; valid marks stay.
    clearAllOneWay(state);
    markOneWayTile(state, 0, 0, 'east');
    markOneWayTile(state, 2, 0, 'east');
    markOneWayEdge(state, { x: 1, y: 0 }, { x: 2, y: 0 });
    markOneWayEdge(state, { x: 0, y: 0 }, { x: 1, y: 0 });
    state.roads[0 * 4 + 2] = false; // remove road at (2,0)
    expect(pruneOneWayState(state)).toEqual({ ok: true });
    const pruned = readOneWayState(state)!;
    expect(pruned.tiles).toEqual([{ x: 0, y: 0, direction: 'east' }]);
    expect(pruned.edges).toEqual([
      { from: { x: 0, y: 0 }, to: { x: 1, y: 0 }, direction: 'east' },
    ]);
    expect(ensureOneWayState(state)).toEqual(pruned);

    // Corrupt state is reset safely by ensure/set.
    state.oneWay = { version: 9, tiles: 'bad' } as unknown as typeof state.oneWay;
    expect(readOneWayState(state)).toBeNull();
    expect(ensureOneWayState(state)).toEqual({ version: 1, tiles: [], edges: [] });
    expect(isOneWayState(undefined)).toBe(false);
  });

  test('edge one-way marks block the reverse edge and legal detours are found', () => {
    const state = makeState(4);
    addRoads(state, [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
      { x: 0, y: 1 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
    ]);
    const graph = graphFor(state);
    // One-way east on the top edge (1,0) -> (2,0).
    expect(markOneWayEdge(state, { x: 1, y: 0 }, { x: 2, y: 0 })).toEqual({ ok: true });

    const legal = findOneWayPath(graph, { x: 0, y: 0 }, { x: 2, y: 0 }, { state });
    expect(legal).not.toBeNull();
    expect(coords(legal)).toEqual(['0,0', '1,0', '2,0']);
    expect(legal!.directions).toEqual(['east', 'east']);
    expect(legal!.cost).toBe(2);

    // From (2,0) back to (0,0): direct west is blocked, so the legal path loops around
    // the bottom row: south, west, west, north (4 edges + 2 right turns = 6).
    const detour = findOneWayPath(graph, { x: 2, y: 0 }, { x: 0, y: 0 }, { state });
    expect(detour).not.toBeNull();
    expect(coords(detour)).toEqual(['2,0', '2,1', '1,1', '0,1', '0,0']);
    expect(detour!.directions).toEqual(['south', 'west', 'west', 'north']);
    expect(detour!.cost).toBe(6);

    // One-way east on (0,0) -> (1,0) too: reverse from (1,0) to (0,0) needs the detour.
    expect(markOneWayEdge(state, { x: 0, y: 0 }, { x: 1, y: 0 })).toEqual({ ok: true });
    const reverseDetour = findOneWayPath(graph, { x: 1, y: 0 }, { x: 0, y: 0 }, { state });
    expect(reverseDetour).not.toBeNull();
    expect(coords(reverseDetour)).toEqual(['1,0', '1,1', '0,1', '0,0']);
    expect(reverseDetour!.directions).toEqual(['south', 'west', 'north']);
    expect(reverseDetour!.cost).toBe(5);
    // All top-row travel east is still legal.
    expect(coords(findOneWayPath(graph, { x: 0, y: 0 }, { x: 2, y: 0 }, { state }))).toEqual([
      '0,0',
      '1,0',
      '2,0',
    ]);
  });

  test('illegal paths return null on dead-end one-way edges and tile rules block wrong-way and turns', () => {
    // Dead-end line with one edge marked east: west travel and reverse direction are illegal.
    const line = makeState(4);
    addRoads(line, [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
    ]);
    const lineGraph = graphFor(line);
    markOneWayEdge(line, { x: 0, y: 0 }, { x: 1, y: 0 });
    const east = findOneWayPath(lineGraph, { x: 0, y: 0 }, { x: 2, y: 0 }, { state: line });
    expect(east).not.toBeNull();
    expect(coords(east)).toEqual(['0,0', '1,0', '2,0']);
    expect(east!.directions).toEqual(['east', 'east']);
    expect(findOneWayPath(lineGraph, { x: 1, y: 0 }, { x: 0, y: 0 }, { state: line })).toBeNull();
    expect(findOneWayPath(lineGraph, { x: 2, y: 0 }, { x: 0, y: 0 }, { state: line })).toBeNull();
    expect(findOneWayPath(lineGraph, { x: 0, y: 0 }, { x: 1, y: 0 }, { state: line })).not.toBeNull();
    expect(findOneWayPath(lineGraph, { x: 1, y: 0 }, { x: 2, y: 0 }, { state: line })).not.toBeNull();
    expect(findOneWayPath(lineGraph, { x: 0, y: 0 }, { x: 0, y: 0 }, { state: line })!.cost).toBe(0);
    expect(findOneWayPath(lineGraph, { x: 0, y: 0 }, { x: 3, y: 3 }, { state: line })).toBeNull();
    expect(findOneWayPath(lineGraph, null as never, { x: 0, y: 0 }, { state: line })).toBeNull();

    // Switching the one-way direction reverses which way is legal.
    markOneWayEdge(line, { x: 1, y: 0 }, { x: 0, y: 0 });
    expect(findOneWayPath(lineGraph, { x: 0, y: 0 }, { x: 1, y: 0 }, { state: line })).toBeNull();
    expect(coords(findOneWayPath(lineGraph, { x: 1, y: 0 }, { x: 0, y: 0 }, { state: line }))).toEqual([
      '1,0',
      '0,0',
    ]);

    // Tile one-way east at (1,1) on a straight road plus a south branch at (1,2).
    const tiled = makeState(4);
    addRoads(tiled, [
      { x: 0, y: 1 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
      { x: 1, y: 2 },
    ]);
    const tiledGraph = graphFor(tiled);
    expect(markOneWayTile(tiled, 1, 1, 'east')).toEqual({ ok: true });
    const through = findOneWayPath(tiledGraph, { x: 0, y: 1 }, { x: 3, y: 1 }, { state: tiled });
    expect(through).not.toBeNull();
    expect(coords(through)).toEqual(['0,1', '1,1', '2,1', '3,1']);
    expect(through!.directions).toEqual(['east', 'east', 'east']);
    expect(through!.cost).toBe(3);
    // Wrong-way into, out of and through the one-way tile is illegal.
    expect(findOneWayPath(tiledGraph, { x: 3, y: 1 }, { x: 0, y: 1 }, { state: tiled })).toBeNull();
    expect(findOneWayPath(tiledGraph, { x: 1, y: 1 }, { x: 0, y: 1 }, { state: tiled })).toBeNull();
    expect(findOneWayPath(tiledGraph, { x: 2, y: 1 }, { x: 1, y: 1 }, { state: tiled })).toBeNull();
    expect(findOneWayPath(tiledGraph, { x: 1, y: 2 }, { x: 1, y: 1 }, { state: tiled })).toBeNull();
    expect(findOneWayPath(tiledGraph, { x: 1, y: 1 }, { x: 1, y: 2 }, { state: tiled })).toBeNull();
    expect(findOneWayPath(tiledGraph, { x: 0, y: 1 }, { x: 1, y: 2 }, { state: tiled })).toBeNull();
    // Legal starts/ends on the one-way tile in its allowed direction.
    expect(coords(findOneWayPath(tiledGraph, { x: 1, y: 1 }, { x: 2, y: 1 }, { state: tiled }))).toEqual([
      '1,1',
      '2,1',
    ]);
    expect(coords(findOneWayPath(tiledGraph, { x: 0, y: 1 }, { x: 1, y: 1 }, { state: tiled }))).toEqual([
      '0,1',
      '1,1',
    ]);

    // Combined tile one-way east at (1,1) and edge one-way west at (3,1) -> (2,1).
    const combo = makeState(4);
    addRoads(combo, [
      { x: 0, y: 1 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
    ]);
    const comboGraph = graphFor(combo);
    markOneWayTile(combo, 1, 1, 'east');
    markOneWayEdge(combo, { x: 3, y: 1 }, { x: 2, y: 1 });
    expect(coords(findOneWayPath(comboGraph, { x: 0, y: 1 }, { x: 2, y: 1 }, { state: combo }))).toEqual([
      '0,1',
      '1,1',
      '2,1',
    ]);
    expect(coords(findOneWayPath(comboGraph, { x: 3, y: 1 }, { x: 2, y: 1 }, { state: combo }))).toEqual([
      '3,1',
      '2,1',
    ]);
    expect(findOneWayPath(comboGraph, { x: 0, y: 1 }, { x: 3, y: 1 }, { state: combo })).toBeNull();
    expect(findOneWayPath(comboGraph, { x: 2, y: 1 }, { x: 3, y: 1 }, { state: combo })).toBeNull();
    expect(findOneWayPath(comboGraph, { x: 3, y: 1 }, { x: 0, y: 1 }, { state: combo })).toBeNull();

    // Passing the one-way state explicitly or reading it from state works the same.
    const explicit = findOneWayPath(
      comboGraph,
      { x: 0, y: 1 },
      { x: 2, y: 1 },
      { oneWay: combo.oneWay!, state: { oneWay: undefined } },
    );
    expect(coords(explicit)).toEqual(['0,1', '1,1', '2,1']);
  });

  test('one-way state survives save and load and continues to drive pathfinding', () => {
    const globalStore = globalThis as unknown as { localStorage?: StorageShim };
    const previous = globalStore.localStorage;
    const map = new Map<string, string>();
    const fake: StorageShim = {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        map.set(key, value);
      },
      removeItem: (key) => {
        map.delete(key);
      },
      clear: () => {
        map.clear();
      },
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: fake,
      configurable: true,
      writable: true,
    });
    try {
      const sim = Simulation.newGame(31);
      // Find two adjacent buildable tiles for a short road with one-way marks.
      let pair: [TileCoord, TileCoord] | null = null;
      for (let y = 0; y < sim.size && !pair; y++) {
        for (let x = 0; x < sim.size && !pair; x++) {
          if (!sim.checkRoad(x, y).ok) continue;
          for (const [dx, dy] of [
            [1, 0],
            [0, 1],
          ] as const) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= sim.size || ny >= sim.size) continue;
            if (sim.checkRoad(nx, ny).ok) {
              pair = [
                { x, y },
                { x: nx, y: ny },
              ];
              break;
            }
          }
        }
      }
      expect(pair).not.toBeNull();
      if (!pair) throw new Error('expected adjacent buildable tiles');
      const [a, b] = pair;
      expect(sim.buildRoad(a.x, a.y)).toEqual({ ok: true });
      expect(sim.buildRoad(b.x, b.y)).toEqual({ ok: true });
      const direction = b.x > a.x ? 'east' : 'south';
      expect(markOneWayTile(sim.state, a.x, a.y, direction)).toEqual({ ok: true });
      expect(markOneWayEdge(sim.state, a, b)).toEqual({ ok: true });
      const snapshot = ensureOneWayState(sim.state);
      expect(snapshot.tiles).toHaveLength(1);
      expect(snapshot.edges).toHaveLength(1);

      expect(saveGame(sim.state)).toEqual({ ok: true });
      const raw = [...map.values()][0]!;
      expect(raw).toContain('"oneWay"');
      expect(JSON.parse(raw).oneWay).toEqual(snapshot);

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) throw new Error('expected load to succeed');
      expect(loaded.state.oneWay).toEqual(snapshot);
      expect(readOneWayState(loaded.state)).toEqual(snapshot);
      expect(getOneWayTileDirection(loaded.state, a.x, a.y)).toBe(direction);
      expect(getOneWayEdgeMark(loaded.state, a, b)).not.toBeNull();
      expect(canTravelOneWay(loaded.state, a, b)).toBe(true);
      expect(canTravelOneWay(loaded.state, b, a)).toBe(false);

      const loadedGraph = createRoadGraph({ state: loaded.state, graphVersion: 0 });
      const forward = findOneWayPath(loadedGraph, a, b, { state: loaded.state });
      expect(forward).not.toBeNull();
      expect(coords(forward)).toEqual([`${a.x},${a.y}`, `${b.x},${b.y}`]);
      expect(findOneWayPath(loadedGraph, b, a, { state: loaded.state })).toBeNull();
      const resumed = Simulation.newGame(1);
      resumed.loadState(loaded.state);
      expect(ensureOneWayState(resumed.state)).toEqual(snapshot);
      expect(getOneWayMarkerData(resumed.state).length).toBeGreaterThan(0);
    } finally {
      if (previous === undefined) {
        delete globalStore.localStorage;
      } else {
        Object.defineProperty(globalThis, 'localStorage', {
          value: previous,
          configurable: true,
          writable: true,
        });
      }
    }
    expect(globalStore.localStorage).toBe(previous);
  });

  test('renderer model lays out clear bordered arrows and disposes cleanly', () => {
    expect(ONE_WAY_ROAD_STYLE.arrowColor).not.toBe(ONE_WAY_ROAD_STYLE.borderColor);
    expect(ONE_WAY_ROAD_STYLE.lift).toBeGreaterThan(0.042);
    expect(ONE_WAY_ROAD_STYLE.borderScale).toBeGreaterThan(1);
    expect(Object.isFrozen(ONE_WAY_ROAD_STYLE)).toBe(true);
    expect(oneWayDirectionYaw('east')).toBe(0);
    expect(oneWayDirectionYaw('south')).toBe(-Math.PI / 2);
    expect(oneWayDirectionYaw('west')).toBe(Math.PI);
    expect(oneWayDirectionYaw('north')).toBe(Math.PI / 2);

    const state = makeState(4);
    addRoads(state, [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
      { x: 1, y: 1 },
    ]);
    state.heights[0 * 4 + 1] = 2; // raised tile at (1,0)
    expect(getOneWayMarkerData(state as OneWayRenderState)).toEqual([]);
    expect(createOneWayRoadMarkers(state as OneWayRenderState)).toBeNull();

    markOneWayTile(state, 0, 0, 'east');
    markOneWayTile(state, 1, 0, 'south');
    markOneWayEdge(state, { x: 0, y: 1 }, { x: 1, y: 1 });
    // A tile mark on a raised tile and an edge between different heights are supported.
    markOneWayEdge(state, { x: 0, y: 0 }, { x: 0, y: 1 });
    state.heights[1 * 4 + 0] = 2;

    const markers = getOneWayMarkerData(state as OneWayRenderState);
    expect(markers).toHaveLength(4);
    expect(Object.isFrozen(markers)).toBe(true);
    expect(markers.every((marker) => Object.isFrozen(marker))).toBe(true);
    const tileEast = markers.find((marker) => marker.kind === 'tile' && marker.tile.x === 0 && marker.tile.y === 0)!;
    expect(tileEast).toEqual({
      kind: 'tile',
      tile: { x: 0, y: 0 },
      from: null,
      to: null,
      direction: 'east',
      rotationY: 0,
      worldX: tileCenterX(0, 4),
      worldY: tileTopY(1) + ONE_WAY_ROAD_STYLE.lift,
      worldZ: tileCenterZ(0, 4),
    });
    const tileSouth = markers.find((marker) => marker.kind === 'tile' && marker.tile.x === 1 && marker.tile.y === 0)!;
    expect(tileSouth.direction).toBe('south');
    expect(tileSouth.rotationY).toBe(-Math.PI / 2);
    expect(tileSouth.worldX).toBe(tileCenterX(1, 4));
    expect(tileSouth.worldY).toBe(tileTopY(2) + ONE_WAY_ROAD_STYLE.lift);
    const edgeEast = markers.find((marker) => marker.kind === 'edge' && marker.tile.y === 1 && marker.tile.x === 0 && marker.direction === 'east')!;
    expect(edgeEast.kind).toBe('edge');
    expect(edgeEast.from).toEqual({ x: 0, y: 1 });
    expect(edgeEast.to).toEqual({ x: 1, y: 1 });
    expect(edgeEast.direction).toBe('east');
    expect(edgeEast.rotationY).toBe(0);
    expect(edgeEast.worldX).toBeCloseTo(
      (tileCenterX(0, 4) + tileCenterX(1, 4)) / 2,
      10,
    );
    expect(edgeEast.worldZ).toBeCloseTo(tileCenterZ(1, 4), 10);
    expect(edgeEast.worldY).toBeCloseTo(tileTopY(1.5) + ONE_WAY_ROAD_STYLE.lift, 10);
    const edgeSouth = markers.find((marker) => marker.kind === 'edge' && marker.direction === 'south')!;
    expect(edgeSouth.from).toEqual({ x: 0, y: 0 });
    expect(edgeSouth.to).toEqual({ x: 0, y: 1 });
    expect(edgeSouth.rotationY).toBe(-Math.PI / 2);
    expect(edgeSouth.worldY).toBeCloseTo(tileTopY(1.5) + ONE_WAY_ROAD_STYLE.lift, 10);

    const group = createOneWayRoadMarkers(state as OneWayRenderState);
    expect(group).not.toBeNull();
    if (!group) throw new Error('expected one-way marker group');
    expect(group.name).toBe('one-way-road-markers');
    expect(group.children).toHaveLength(1);
    expect(group.userData).toEqual({ markerCount: 4, tileCount: 2, edgeCount: 2 });
    const mesh = group.children[0] as THREE.Mesh;
    expect(mesh.name).toBe('one-way-arrows');
    expect(mesh.userData).toEqual({ markerCount: 4, tileCount: 2, edgeCount: 2 });
    expect(mesh.material).toBeInstanceOf(THREE.MeshLambertMaterial);
    const material = mesh.material as THREE.MeshLambertMaterial;
    expect(material.vertexColors).toBe(true);
    const geometry = mesh.geometry;
    const position = geometry.getAttribute('position') as THREE.BufferAttribute;
    const normal = geometry.getAttribute('normal') as THREE.BufferAttribute;
    const color = geometry.getAttribute('color') as THREE.BufferAttribute;
    expect(position.count).toBe(4 * 2 * 9);
    expect(normal.count).toBe(position.count);
    expect(color.count).toBe(position.count);
    for (let i = 0; i < normal.count; i++) expect(normal.getY(i)).toBe(1);
    const amber = new THREE.Color(ONE_WAY_ROAD_STYLE.arrowColor);
    const border = new THREE.Color(ONE_WAY_ROAD_STYLE.borderColor);
    let amberCount = 0;
    let borderCount = 0;
    for (let i = 0; i < color.count; i++) {
      const r = color.getX(i);
      const g = color.getY(i);
      const b = color.getZ(i);
      if (Math.abs(r - amber.r) < 1e-5 && Math.abs(g - amber.g) < 1e-5 && Math.abs(b - amber.b) < 1e-5) {
        amberCount += 1;
      }
      if (Math.abs(r - border.r) < 1e-5 && Math.abs(g - border.g) < 1e-5 && Math.abs(b - border.b) < 1e-5) {
        borderCount += 1;
      }
    }
    expect(amberCount).toBe(4 * 9);
    expect(borderCount).toBe(4 * 9);
    geometry.computeBoundingBox();
    expect(geometry.boundingBox).not.toBeNull();
    if (geometry.boundingBox) {
      expect(geometry.boundingBox.max.y).toBeCloseTo(tileTopY(2) + ONE_WAY_ROAD_STYLE.lift, 5);
      expect(geometry.boundingBox.min.y).toBeCloseTo(
        tileTopY(1) + ONE_WAY_ROAD_STYLE.lift - ONE_WAY_ROAD_STYLE.borderDrop,
        5,
      );
    }

    let geometryDisposed = false;
    let materialDisposed = false;
    geometry.addEventListener('dispose', () => {
      geometryDisposed = true;
    });
    material.addEventListener('dispose', () => {
      materialDisposed = true;
    });
    disposeOneWayRoadMarkers(group);
    expect(geometryDisposed).toBe(true);
    expect(materialDisposed).toBe(true);
    expect(group.children).toHaveLength(0);
    expect(() => disposeOneWayRoadMarkers(null)).not.toThrow();
    expect(() => disposeOneWayRoadMarkers(group)).not.toThrow();

    // Invalid state arrays return no markers safely.
    expect(getOneWayMarkerData({ mapSize: 4, heights: [], roads: [], oneWay: state.oneWay })).toEqual([]);
  });
});
