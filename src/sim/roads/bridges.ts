import type { ActionResult, GameState, TileCoord } from '../types';
import { SLOPE_RULES } from '../world/slopes';
import {
  ROAD_GRAPH_RULES,
  type RoadDirection,
  type RoadEdge,
  type RoadGraph,
  type RoadGraphQueryOptions,
  type RoadTile,
} from './graph';
import { findRoadPath, type RoadPath, type RoadPathOptions } from './pathfinding';

// RD-003 bridges. Plain TypeScript, no Three.js.
//
// A bridge spans water or low ground in a straight line between two road end tiles.
// Bridge state is { version: 1, nextId: 1, bridges: [...] } stored on the optional
// state.bridges field. Each span stores its endpoints, axis, gap length, deck height
// and build cost; interior gap tiles are bridge deck tiles and are not road tiles in
// the boolean road grid.
//
// Build rules check the money cost, span limit and grade: both ends need a road on
// land, the height gap between the ends is limited, every gap tile must be water or
// low ground below the deck, and the gap length must fit BRIDGE_RULES.maxSpan.
// findBridgePath adds the bridge deck edges to a road graph view and runs the RD-002
// grade-aware A* over it, so vehicles path across bridges without changing the road
// grid. Removing a bridge (by id or by bulldozing any span tile) removes the span from
// state.bridges; the next findBridgePath call rebuilds the view and the bridge edge is
// gone, while the endpoint roads and the road graph stay intact.

export type BridgeAxis = 'horizontal' | 'vertical';

export const BRIDGE_RULES = Object.freeze({
  version: 1,
  // Longest gap in tiles between the two road ends.
  maxSpan: 8,
  // Flat build cost plus a per-gap-tile cost.
  baseCost: 150,
  costPerTile: 60,
  // Extra traversal cost per bridge tile on top of the road base edge cost.
  deckExtraCostPerTile: 2,
  // Highest terrain level (besides water level 0) a bridge may cross.
  maxLowGroundHeight: 1,
  // Highest allowed height difference between the two bridge ends, in height levels.
  maxDeckGradeSteps: 1,
  // Minimum height from the ground below the bridge up to the deck.
  minClearance: 1,
});

export interface BridgeSpan {
  id: number;
  axis: BridgeAxis;
  from: TileCoord;
  to: TileCoord;
  // Number of gap tiles between from and to (exclusive of the endpoints).
  length: number;
  // Deck top height level. Derivation: max(height of from, height of to).
  deckHeight: number;
  // Build cost paid when the bridge was built.
  cost: number;
}

export interface BridgeState {
  version: 1;
  nextId: number;
  bridges: BridgeSpan[];
}

export interface ReadonlyBridgeSpan {
  readonly id: number;
  readonly axis: BridgeAxis;
  readonly from: Readonly<TileCoord>;
  readonly to: Readonly<TileCoord>;
  readonly length: number;
  readonly deckHeight: number;
  readonly cost: number;
}

export interface ReadonlyBridgeState {
  readonly version: 1;
  readonly nextId: number;
  readonly bridges: readonly ReadonlyBridgeSpan[];
}

declare module '../types' {
  interface GameState {
    bridges?: BridgeState;
  }
}

export interface BridgeCheck {
  readonly ok: boolean;
  readonly error?: string;
  readonly from?: TileCoord;
  readonly to?: TileCoord;
  readonly axis?: BridgeAxis;
  readonly length?: number;
  readonly deckHeight?: number;
  readonly cost?: number;
  readonly gapTiles?: readonly TileCoord[];
}

export interface BridgeBuildResult extends ActionResult {
  readonly bridge?: ReadonlyBridgeSpan;
  readonly cost?: number;
}

export interface BridgeRemovalResult extends ActionResult {
  readonly removed: readonly number[];
}

export interface BridgeVersionHost {
  graphVersion: number;
}

export interface BridgePathOptions extends RoadPathOptions {
  // Explicit bridge state. Takes precedence over state.bridges.
  bridges?: unknown;
  // Game state carrying bridges; only the bridges field is read.
  state?: Pick<GameState, 'bridges'> | null;
}

export interface BridgePath extends RoadPath {
  // Bridge ids crossed by the path, in travel order.
  readonly bridges: readonly number[];
  // Interior deck tiles crossed by the path, in travel order.
  readonly bridgeTiles: readonly TileCoord[];
}

interface BridgeRoadEdge extends RoadEdge {
  readonly bridgeId: number;
  readonly deckTile: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWholeCoord(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isTileCoord(value: unknown): value is TileCoord {
  return isRecord(value) && isWholeCoord(value.x) && isWholeCoord(value.y);
}

function copyTile(tile: TileCoord): TileCoord {
  return { x: tile.x, y: tile.y };
}

function freezeTile(tile: TileCoord): Readonly<TileCoord> {
  return Object.freeze({ x: tile.x, y: tile.y });
}

function freezeSpan(span: BridgeSpan): ReadonlyBridgeSpan {
  return Object.freeze({
    id: span.id,
    axis: span.axis,
    from: freezeTile(span.from),
    to: freezeTile(span.to),
    length: span.length,
    deckHeight: span.deckHeight,
    cost: span.cost,
  });
}

function fail(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

function validTerrain(state: GameState): boolean {
  if (!state || typeof state !== 'object') return false;
  const size = state.mapSize;
  if (!Number.isInteger(size) || size < 1) return false;
  const count = size * size;
  if (!Array.isArray(state.heights) && !ArrayBuffer.isView(state.heights)) return false;
  if (!Array.isArray(state.roads) && !ArrayBuffer.isView(state.roads)) return false;
  if (state.heights.length !== count || state.roads.length !== count) return false;
  return true;
}

function heightAt(state: GameState, x: number, y: number): number {
  return state.heights[y * state.mapSize + x] as number;
}

function hasRoad(state: GameState, x: number, y: number): boolean {
  return state.roads[y * state.mapSize + x] === true;
}

// Axis of a straight bridge between two tiles, or null when the tiles do not share a
// row or a column (or are the same tile).
export function bridgeAxis(from: TileCoord, to: TileCoord): BridgeAxis | null {
  if (!isTileCoord(from) || !isTileCoord(to)) return null;
  if (from.x === to.x && from.y === to.y) return null;
  if (from.y === to.y) return 'horizontal';
  if (from.x === to.x) return 'vertical';
  return null;
}

// All tiles of a span from -> to, inclusive of both road ends, in travel order.
export function bridgeSpanTiles(from: TileCoord, to: TileCoord): TileCoord[] {
  const axis = bridgeAxis(from, to);
  if (!axis) return [];
  const tiles: TileCoord[] = [];
  const dx = Math.sign(to.x - from.x);
  const dy = Math.sign(to.y - from.y);
  const steps = Math.abs(to.x - from.x) + Math.abs(to.y - from.y);
  for (let i = 0; i <= steps; i++) {
    tiles.push({ x: from.x + dx * i, y: from.y + dy * i });
  }
  return tiles;
}

// Interior gap tiles between the two road ends, in travel order. Empty for bad input.
export function bridgeGapTiles(from: TileCoord, to: TileCoord): TileCoord[] {
  const tiles = bridgeSpanTiles(from, to);
  return tiles.length <= 2 ? [] : tiles.slice(1, -1);
}

// Build cost of a bridge with this many gap tiles. Rounded to whole money units.
export function bridgeCost(gapLength: number): number {
  const length = Number.isFinite(gapLength) ? Math.max(0, Math.floor(gapLength)) : 0;
  return BRIDGE_RULES.baseCost + BRIDGE_RULES.costPerTile * length;
}

// Lenient read for rendering and save round-trips: returns a frozen copy, or null when
// the value is not bridge state. With mapSize/heights/roads, spans outside the map or
// invalid against that terrain are dropped instead of returned.
export function sanitizeBridgeState(
  raw: unknown,
  mapSize?: number,
  heights?: readonly number[],
  roads?: readonly boolean[],
): ReadonlyBridgeState | null {
  if (!isRecord(raw) || raw.version !== 1) return null;
  if (!Array.isArray(raw.bridges)) return null;
  const rawNextId = isWholeCoord(raw.nextId) && raw.nextId >= 1 ? raw.nextId : 1;
  const checkedSize = typeof mapSize === 'number' && Number.isInteger(mapSize) && mapSize >= 1 ? mapSize : null;
  const hasHeights =
    checkedSize !== null && heights !== undefined && heights.length === checkedSize * checkedSize;
  const hasRoads =
    checkedSize !== null && roads !== undefined && roads.length === checkedSize * checkedSize;

  const spans: BridgeSpan[] = [];
  const seenIds = new Set<number>();
  const occupied = new Set<number>();
  for (const entry of raw.bridges) {
    if (!isRecord(entry)) continue;
    if (!isWholeCoord(entry.id) || entry.id < 1 || seenIds.has(entry.id)) continue;
    const from = entry.from;
    const to = entry.to;
    if (!isTileCoord(from) || !isTileCoord(to)) continue;
    const axis = bridgeAxis(from, to);
    if (!axis) continue;
    const gapTiles = bridgeGapTiles(from, to);
    const length = gapTiles.length;
    if (length < 1 || length > BRIDGE_RULES.maxSpan) continue;
    if (!isWholeCoord(entry.length) || entry.length !== length) continue;
    if (!isWholeCoord(entry.deckHeight) || entry.deckHeight <= SLOPE_RULES.waterHeight) continue;
    if (typeof entry.cost !== 'number' || !Number.isFinite(entry.cost) || entry.cost < 0) continue;

    if (checkedSize !== null) {
      const allTiles = bridgeSpanTiles(from, to);
      if (
        from.x < 0 ||
        from.y < 0 ||
        to.x < 0 ||
        to.y < 0 ||
        from.x >= checkedSize ||
        from.y >= checkedSize ||
        to.x >= checkedSize ||
        to.y >= checkedSize
      ) {
        continue;
      }
      let overlap = false;
      for (const tile of allTiles) {
        const index = tile.y * checkedSize + tile.x;
        if (occupied.has(index)) {
          overlap = true;
          break;
        }
      }
      if (overlap) continue;
      if (hasHeights) {
        const heightsArray = heights as readonly number[];
        const fromHeight = heightsArray[from.y * checkedSize + from.x];
        const toHeight = heightsArray[to.y * checkedSize + to.x];
        if (typeof fromHeight !== 'number' || typeof toHeight !== 'number') continue;
        if (fromHeight <= SLOPE_RULES.waterHeight || toHeight <= SLOPE_RULES.waterHeight) continue;
        if (entry.deckHeight !== Math.max(fromHeight, toHeight)) continue;
        let terrainOk = true;
        for (const tile of gapTiles) {
          const gapHeight = heightsArray[tile.y * checkedSize + tile.x];
          if (typeof gapHeight !== 'number' || !Number.isFinite(gapHeight)) {
            terrainOk = false;
            break;
          }
          if (gapHeight > BRIDGE_RULES.maxLowGroundHeight) {
            terrainOk = false;
            break;
          }
          if (entry.deckHeight - gapHeight < BRIDGE_RULES.minClearance) {
            terrainOk = false;
            break;
          }
        }
        if (!terrainOk) continue;
      }
      if (hasRoads) {
        const roadsArray = roads as readonly boolean[];
        if (
          roadsArray[from.y * checkedSize + from.x] !== true ||
          roadsArray[to.y * checkedSize + to.x] !== true
        ) {
          continue;
        }
        let gapRoad = false;
        for (const tile of gapTiles) {
          if (roadsArray[tile.y * checkedSize + tile.x] === true) {
            gapRoad = true;
            break;
          }
        }
        if (gapRoad) continue;
      }
      for (const tile of allTiles) occupied.add(tile.y * checkedSize + tile.x);
    }

    seenIds.add(entry.id);
    spans.push({
      id: entry.id,
      axis,
      from: copyTile(from),
      to: copyTile(to),
      length,
      deckHeight: entry.deckHeight,
      cost: entry.cost,
    });
  }
  spans.sort((a, b) => a.id - b.id);
  const maxId = spans.reduce((max, span) => Math.max(max, span.id), 0);
  const nextId = Math.max(rawNextId, maxId + 1);
  return Object.freeze({
    version: 1 as const,
    nextId,
    bridges: Object.freeze(spans.map(freezeSpan)),
  });
}

// True when the value is bridge state. With mapSize, tiles must be inside the map.
export function isBridgeState(value: unknown, mapSize?: number): value is BridgeState {
  const checked = sanitizeBridgeState(value, mapSize);
  if (!checked) return false;
  if (mapSize === undefined) return true;
  const raw = value as BridgeState;
  return Array.isArray(raw.bridges) && raw.bridges.length === checked.bridges.length;
}

// Frozen sorted copy of the bridges on a game state. Bad or missing state gives [].
export function listBridges(state: Pick<GameState, 'bridges' | 'mapSize'> | null | undefined): readonly ReadonlyBridgeSpan[] {
  if (!state) return Object.freeze([]);
  const checked = sanitizeBridgeState(state.bridges, state.mapSize);
  return checked ? checked.bridges : Object.freeze([]);
}

function ensureMutableBridgeState(state: GameState): BridgeState {
  const existing = sanitizeBridgeState(state.bridges);
  if (existing && state.bridges && existing.bridges.length === state.bridges.bridges.length) {
    return state.bridges;
  }
  const fresh: BridgeState = { version: 1, nextId: existing?.nextId ?? 1, bridges: [] };
  state.bridges = fresh;
  return fresh;
}

function existingSpans(state: GameState): readonly ReadonlyBridgeSpan[] {
  const checked = sanitizeBridgeState(state.bridges);
  return checked ? checked.bridges : Object.freeze([]);
}

// Check one bridge span from -> to against terrain, roads, grade, span limit, overlap
// and money-independent rules. Returns the cost and deck height when it can be built.
export function checkBridge(state: GameState, from: TileCoord, to: TileCoord): BridgeCheck {
  if (!validTerrain(state)) return fail('Invalid terrain state.');
  if (!isTileCoord(from) || !isTileCoord(to)) return fail('Bridge ends must be on the map.');
  const size = state.mapSize;
  for (const tile of [from, to]) {
    if (tile.x < 0 || tile.y < 0 || tile.x >= size || tile.y >= size) {
      return fail('Bridge ends must be on the map.');
    }
  }
  const axis = bridgeAxis(from, to);
  if (!axis) return fail('Bridges must run in a straight line along one axis.');
  const gapTiles = bridgeGapTiles(from, to);
  const length = gapTiles.length;
  if (length < 1) return fail('Bridge ends must be at least 2 tiles apart.');
  if (length > BRIDGE_RULES.maxSpan) {
    return fail(`Bridge span is too long (max ${BRIDGE_RULES.maxSpan} tiles).`);
  }
  if (!hasRoad(state, from.x, from.y) || !hasRoad(state, to.x, to.y)) {
    return fail('Bridge ends need a road.');
  }
  const fromHeight = heightAt(state, from.x, from.y);
  const toHeight = heightAt(state, to.x, to.y);
  if (
    typeof fromHeight !== 'number' ||
    typeof toHeight !== 'number' ||
    !Number.isFinite(fromHeight) ||
    !Number.isFinite(toHeight)
  ) {
    return fail('Invalid terrain state.');
  }
  if (fromHeight <= SLOPE_RULES.waterHeight || toHeight <= SLOPE_RULES.waterHeight) {
    return fail('Bridge ends must be on land.');
  }
  if (Math.abs(fromHeight - toHeight) > BRIDGE_RULES.maxDeckGradeSteps) {
    return fail('Bridge ends are too far apart in height.');
  }
  const deckHeight = Math.max(fromHeight, toHeight);
  for (const tile of gapTiles) {
    const gapHeight = heightAt(state, tile.x, tile.y);
    if (typeof gapHeight !== 'number' || !Number.isFinite(gapHeight)) {
      return fail('Invalid terrain state.');
    }
    if (gapHeight > BRIDGE_RULES.maxLowGroundHeight) {
      return fail('Bridge can only cross water or low ground.');
    }
    if (deckHeight - gapHeight < BRIDGE_RULES.minClearance) {
      return fail('Bridge must clear the ground below.');
    }
    if (hasRoad(state, tile.x, tile.y)) {
      return fail('Bridge gap tile already has a road.');
    }
  }
  const newTiles = bridgeSpanTiles(from, to);
  const newIndexes = new Set(newTiles.map((tile) => tile.y * size + tile.x));
  for (const span of existingSpans(state)) {
    for (const tile of bridgeSpanTiles(span.from, span.to)) {
      if (newIndexes.has(tile.y * size + tile.x)) {
        return fail('Bridge overlaps an existing bridge.');
      }
    }
  }
  const cost = bridgeCost(length);
  return Object.freeze({
    ok: true,
    from: freezeTile(from),
    to: freezeTile(to),
    axis,
    length,
    deckHeight,
    cost,
    gapTiles: Object.freeze(gapTiles.map(freezeTile)),
  });
}

// True when the span tiles fit on the map and do not touch any existing bridge.
export function canPlaceBridge(state: GameState, from: TileCoord, to: TileCoord): boolean {
  return checkBridge(state, from, to).ok;
}

// Build one bridge: validate, check money, deduct the cost, add build spend and store
// the span with a stable id from state.nextId.
export function buildBridge(state: GameState, from: TileCoord, to: TileCoord): BridgeBuildResult {
  const checked = checkBridge(state, from, to);
  if (!checked.ok || !checked.from || !checked.to || !checked.axis || checked.length === undefined) {
    return { ok: false, error: checked.error ?? 'Cannot build this bridge.' };
  }
  const cost = checked.cost ?? bridgeCost(checked.length);
  if (typeof state.money !== 'number' || !Number.isFinite(state.money) || state.money < cost) {
    return { ok: false, error: 'Not enough money.' };
  }
  const bridgeState = ensureMutableBridgeState(state);
  const maxExisting = bridgeState.bridges.reduce((max, span) => Math.max(max, span.id), 0);
  const stateNext = isWholeCoord(state.nextId) && state.nextId >= 1 ? state.nextId : 1;
  const id = Math.max(stateNext, bridgeState.nextId, maxExisting + 1);
  state.nextId = id + 1;
  bridgeState.nextId = id + 1;
  const stored: BridgeSpan = {
    id,
    axis: checked.axis,
    from: copyTile(checked.from),
    to: copyTile(checked.to),
    length: checked.length,
    deckHeight: checked.deckHeight ?? 1,
    cost,
  };
  bridgeState.bridges.push(stored);
  bridgeState.bridges.sort((a, b) => a.id - b.id);
  state.money -= cost;
  state.buildSpend = (typeof state.buildSpend === 'number' ? state.buildSpend : 0) + cost;
  return Object.freeze({
    ok: true,
    cost,
    bridge: freezeSpan(stored),
  });
}

// Remove one bridge by id. Returns ok with removed [] when the id is not present.
export function removeBridge(
  state: GameState,
  bridgeId: number,
  host?: BridgeVersionHost,
): BridgeRemovalResult {
  if (!isWholeCoord(bridgeId)) return { ok: false, error: 'Invalid bridge id.', removed: [] };
  if (!state || typeof state !== 'object') {
    return { ok: false, error: 'Invalid game state.', removed: [] };
  }
  const bridgeState = ensureMutableBridgeState(state);
  const before = bridgeState.bridges.length;
  bridgeState.bridges = bridgeState.bridges.filter((span) => span.id !== bridgeId);
  const removed = before === bridgeState.bridges.length ? [] : [bridgeId];
  if (removed.length > 0 && host) host.graphVersion += 1;
  return { ok: true, removed: Object.freeze(removed) };
}

// Remove every bridge that touches tile (x, y): any deck tile or either road end.
// Used by bulldoze so the road graph and bridge paths never keep a dangling span.
export function removeBridgeAtTile(
  state: GameState,
  x: number,
  y: number,
  host?: BridgeVersionHost,
): BridgeRemovalResult {
  if (!isWholeCoord(x) || !isWholeCoord(y)) {
    return { ok: false, error: 'Invalid tile coordinates.', removed: [] };
  }
  if (!state || typeof state !== 'object' || !validTerrain(state)) {
    return { ok: false, error: 'Invalid terrain state.', removed: [] };
  }
  if (x < 0 || y < 0 || x >= state.mapSize || y >= state.mapSize) {
    return { ok: true, removed: Object.freeze([]) };
  }
  const bridgeState = ensureMutableBridgeState(state);
  const removed: number[] = [];
  bridgeState.bridges = bridgeState.bridges.filter((span) => {
    const touches = bridgeSpanTiles(span.from, span.to).some(
      (tile) => tile.x === x && tile.y === y,
    );
    if (touches) {
      removed.push(span.id);
      return false;
    }
    return true;
  });
  removed.sort((a, b) => a - b);
  if (removed.length > 0 && host) host.graphVersion += 1;
  return { ok: true, removed: Object.freeze(removed) };
}

export function bulldozeBridgeAt(
  state: GameState,
  x: number,
  y: number,
  host?: BridgeVersionHost,
): BridgeRemovalResult {
  return removeBridgeAtTile(state, x, y, host);
}

// The bridge span whose deck or road end is on tile (x, y), or null.
export function getBridgeAt(
  state: Pick<GameState, 'bridges' | 'mapSize'> | null | undefined,
  x: number,
  y: number,
): ReadonlyBridgeSpan | null {
  if (!state || !isWholeCoord(x) || !isWholeCoord(y)) return null;
  for (const span of listBridges(state)) {
    if (bridgeSpanTiles(span.from, span.to).some((tile) => tile.x === x && tile.y === y)) {
      return span;
    }
  }
  return null;
}

// True when the tile is an interior bridge deck tile (not a road end).
export function isBridgeDeckTile(
  state: Pick<GameState, 'bridges' | 'mapSize'> | null | undefined,
  x: number,
  y: number,
): boolean {
  if (!state || !isWholeCoord(x) || !isWholeCoord(y)) return false;
  for (const span of listBridges(state)) {
    if (bridgeGapTiles(span.from, span.to).some((tile) => tile.x === x && tile.y === y)) {
      return true;
    }
  }
  return false;
}

// --- Pathfinding over bridges ---

function bridgeDirection(from: TileCoord, to: TileCoord): RoadDirection {
  if (to.x > from.x) return 'east';
  if (to.x < from.x) return 'west';
  if (to.y > from.y) return 'south';
  return 'north';
}

function validBridgeSpansForGraph(
  graph: RoadGraph,
  raw: unknown,
): readonly ReadonlyBridgeSpan[] {
  const checked = sanitizeBridgeState(raw, graph.mapSize);
  if (!checked) return Object.freeze([]);
  const spans: ReadonlyBridgeSpan[] = [];
  const occupied = new Set<number>();
  for (const span of checked.bridges) {
    if (!graph.hasRoad(span.from.x, span.from.y) || !graph.hasRoad(span.to.x, span.to.y)) {
      continue;
    }
    const tiles = bridgeSpanTiles(span.from, span.to);
    let conflict = false;
    for (const tile of tiles) {
      const index = tile.y * graph.mapSize + tile.x;
      if (occupied.has(index) || graph.hasRoad(tile.x, tile.y)) {
        // Endpoint tiles are road tiles by design; only the gap tiles must be free.
        if (
          (tile.x === span.from.x && tile.y === span.from.y) ||
          (tile.x === span.to.x && tile.y === span.to.y)
        ) {
          if (occupied.has(index)) {
            conflict = true;
            break;
          }
          continue;
        }
        conflict = true;
        break;
      }
    }
    if (conflict) continue;
    for (const tile of tiles) occupied.add(tile.y * graph.mapSize + tile.x);
    spans.push(span);
  }
  return Object.freeze(spans);
}

function createBridgedGraph(
  graph: RoadGraph,
  spans: readonly ReadonlyBridgeSpan[],
): RoadGraph {
  if (spans.length === 0) return graph;
  const size = graph.mapSize;
  const virtualTiles = new Map<number, RoadTile>();
  const virtualByFrom = new Map<number, BridgeRoadEdge[]>();
  const virtualEdgeByPair = new Map<string, BridgeRoadEdge>();
  const allVirtualEdges: BridgeRoadEdge[] = [];
  const edgeCost = ROAD_GRAPH_RULES.baseEdgeCost + BRIDGE_RULES.deckExtraCostPerTile;
  const limit = SLOPE_RULES.maxRoadGrade;

  for (const span of spans) {
    const chain = bridgeSpanTiles(span.from, span.to);
    const gapIndexes = new Set<number>();
    for (let i = 1; i < chain.length - 1; i++) {
      const tile = chain[i]!;
      const index = tile.y * size + tile.x;
      gapIndexes.add(index);
      const roadTile: RoadTile = Object.freeze({
        index,
        x: tile.x,
        y: tile.y,
        height: span.deckHeight,
        slope: 0,
        grade: 0,
        surface: 'paved' as const,
      });
      virtualTiles.set(index, roadTile);
    }
    for (let i = 0; i < chain.length - 1; i++) {
      const a = chain[i]!;
      const b = chain[i + 1]!;
      const aIndex = a.y * size + a.x;
      const bIndex = b.y * size + b.x;
      const pairs: Array<{ fromTile: TileCoord; toTile: TileCoord; fromIndex: number; toIndex: number }> = [
        { fromTile: a, toTile: b, fromIndex: aIndex, toIndex: bIndex },
        { fromTile: b, toTile: a, fromIndex: bIndex, toIndex: aIndex },
      ];
      for (const pair of pairs) {
        const edge: BridgeRoadEdge = Object.freeze({
          from: freezeTile(pair.fromTile),
          to: freezeTile(pair.toTile),
          fromHeight: span.deckHeight,
          toHeight: span.deckHeight,
          heightDelta: 0,
          slope: 0,
          grade: 0,
          limit,
          ok: true,
          fromIndex: pair.fromIndex,
          toIndex: pair.toIndex,
          direction: bridgeDirection(pair.fromTile, pair.toTile),
          surface: 'paved' as const,
          cost: edgeCost,
          bridgeId: span.id,
          deckTile: gapIndexes.has(pair.toIndex),
        });
        allVirtualEdges.push(edge);
        const list = virtualByFrom.get(pair.fromIndex);
        if (list) list.push(edge);
        else virtualByFrom.set(pair.fromIndex, [edge]);
        virtualEdgeByPair.set(`${pair.fromIndex}>${pair.toIndex}`, edge);
      }
    }
  }

  const edgesFrom: RoadGraph['edgesFrom'] = (index: number, query?: RoadGraphQueryOptions) => {
    const base = graph.edgesFrom(index, query);
    const extra = virtualByFrom.get(index);
    if (!extra || extra.length === 0) return base;
    if (base.length === 0) return Object.freeze([...extra]);
    return Object.freeze([...base, ...extra]);
  };

  const tiles = Object.freeze([...graph.tiles, ...virtualTiles.values()]);
  const edges = Object.freeze([...graph.edges, ...allVirtualEdges]);

  const proxy: RoadGraph = {
    mapSize: size,
    tiles,
    edges,
    get graphVersion(): number {
      return graph.graphVersion;
    },
    tileAt(x: number, y: number): RoadTile | null {
      if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
      if (x < 0 || y < 0 || x >= size || y >= size) return null;
      return graph.tileAt(x, y) ?? virtualTiles.get(y * size + x) ?? null;
    },
    hasRoad(x: number, y: number): boolean {
      if (!Number.isInteger(x) || !Number.isInteger(y)) return false;
      if (x < 0 || y < 0 || x >= size || y >= size) return false;
      return graph.hasRoad(x, y) || virtualTiles.has(y * size + x);
    },
    edgesFrom,
    neighbors(index: number, query?: RoadGraphQueryOptions): readonly number[] {
      const list = edgesFrom(index, query);
      return Object.freeze(list.map((edge) => edge.toIndex));
    },
    edgeBetween(fromIndex: number, toIndex: number): RoadEdge | null {
      return (
        virtualEdgeByPair.get(`${fromIndex}>${toIndex}`) ??
        graph.edgeBetween(fromIndex, toIndex) ??
        null
      );
    },
    componentAt(x: number, y: number): number {
      return graph.componentAt(x, y);
    },
    update(): boolean {
      return graph.update();
    },
  };
  return Object.freeze(proxy);
}

// Grade-aware A* over a road graph plus its bridge spans. Vehicles can drive across
// bridge deck tiles between the two road ends; hill power, turn costs and slope costs
// follow RD-002. Returns null when no usable path exists.
export function findBridgePath(
  graph: RoadGraph,
  from: TileCoord,
  to: TileCoord,
  options: BridgePathOptions = {},
): BridgePath | null {
  if (!graph || !from || !to) return null;
  const raw = options.bridges !== undefined ? options.bridges : options.state?.bridges;
  const spans = validBridgeSpansForGraph(graph, raw);
  if (spans.length === 0) {
    const plain = findRoadPath(graph, from, to, options);
    if (!plain) return null;
    return Object.freeze({
      ...plain,
      bridges: Object.freeze([]),
      bridgeTiles: Object.freeze([]),
    });
  }
  const bridged = createBridgedGraph(graph, spans);
  const result = findRoadPath(bridged, from, to, options);
  if (!result) return null;
  const bridgeIds: number[] = [];
  const bridgeTiles: TileCoord[] = [];
  const deckIndexes = new Set<number>();
  for (const span of spans) {
    for (const tile of bridgeGapTiles(span.from, span.to)) {
      deckIndexes.add(tile.y * graph.mapSize + tile.x);
    }
  }
  for (const edge of result.edges) {
    const bridgeEdge = edge as BridgeRoadEdge;
    if (typeof bridgeEdge.bridgeId !== 'number') continue;
    if (!bridgeIds.includes(bridgeEdge.bridgeId)) bridgeIds.push(bridgeEdge.bridgeId);
    if (deckIndexes.has(edge.toIndex)) {
      const seen = bridgeTiles.some((tile) => tile.x === edge.to.x && tile.y === edge.to.y);
      if (!seen) bridgeTiles.push(freezeTile(edge.to));
    }
  }
  return Object.freeze({
    ...result,
    bridges: Object.freeze(bridgeIds),
    bridgeTiles: Object.freeze(bridgeTiles),
  });
}

export { findRoadPath };
