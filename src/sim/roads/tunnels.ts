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

// RD-004 tunnels. Plain TypeScript, no Three.js.
//
// A tunnel connects two road portal tiles through a hill in a straight line. Tunnel
// state is { version: 1, nextId: 1, tunnels: [...] } stored on the optional
// state.tunnels field. Each span stores its two portal tiles, axis, interior length,
// portal height, hill height and build cost; the interior tiles are recomputed from the
// portals (tunnelGapTiles) and are not road tiles in the boolean road grid.
//
// Build rules check the money cost, length limit and portal grade: both portals need
// a road on land, the portal height difference is limited, every interior tile must be
// hill terrain at least BRIDGE-style cover above the portal height, the interior must
// have no road, the length must fit TUNNEL_RULES.maxLength and the cost must fit
// TUNNEL_RULES.maxCost. findTunnelPath adds the tunnel interior edges to a road graph
// view and runs the RD-002 grade-aware A* over it, so vehicles path through tunnels
// without changing the road grid. Removing a tunnel by id or by bulldozing a portal or
// interior tile removes the span; the next path search rebuilds the view and the tunnel
// edge is gone, while portal roads and the road graph stay intact.

export type TunnelAxis = 'horizontal' | 'vertical';

export const TUNNEL_RULES = Object.freeze({
  version: 1,
  // Longest interior in tiles between the two road portals.
  maxLength: 8,
  // Flat build cost, per interior tile cost and per hill height level cost.
  baseCost: 500,
  costPerTile: 150,
  costPerHillLevel: 100,
  // Highest allowed tunnel build cost.
  maxCost: 2500,
  // Highest allowed height difference between the two portals, in height levels.
  maxPortalGradeSteps: 1,
  // Minimum hill cover above the portal height level for every interior tile.
  minCover: 1,
  // Extra traversal cost per tunnel interior tile on top of the road base edge cost.
  interiorExtraCostPerTile: 2,
});

export interface TunnelSpan {
  id: number;
  axis: TunnelAxis;
  from: TileCoord;
  to: TileCoord;
  // Number of interior tiles between from and to (exclusive of the portals).
  length: number;
  // Portal height level: max(height of from, height of to).
  portalHeight: number;
  // Highest terrain height level among the interior tiles.
  hillHeight: number;
  // Build cost paid when the tunnel was built.
  cost: number;
}

export interface TunnelState {
  version: 1;
  nextId: number;
  tunnels: TunnelSpan[];
}

export interface ReadonlyTunnelSpan {
  readonly id: number;
  readonly axis: TunnelAxis;
  readonly from: Readonly<TileCoord>;
  readonly to: Readonly<TileCoord>;
  readonly length: number;
  readonly portalHeight: number;
  readonly hillHeight: number;
  readonly cost: number;
}

export interface ReadonlyTunnelState {
  readonly version: 1;
  readonly nextId: number;
  readonly tunnels: readonly ReadonlyTunnelSpan[];
}

declare module '../types' {
  interface GameState {
    tunnels?: TunnelState;
  }
}

export interface TunnelCheck {
  readonly ok: boolean;
  readonly error?: string;
  readonly from?: TileCoord;
  readonly to?: TileCoord;
  readonly axis?: TunnelAxis;
  readonly length?: number;
  readonly portalHeight?: number;
  readonly hillHeight?: number;
  readonly cost?: number;
  readonly interiorTiles?: readonly TileCoord[];
}

export interface TunnelBuildResult extends ActionResult {
  readonly tunnel?: ReadonlyTunnelSpan;
  readonly cost?: number;
}

export interface TunnelRemovalResult extends ActionResult {
  readonly removed: readonly number[];
}

export interface TunnelVersionHost {
  graphVersion: number;
}

export interface TunnelPathOptions extends RoadPathOptions {
  // Explicit tunnel state. Takes precedence over state.tunnels.
  tunnels?: unknown;
  // Game state carrying tunnels; only the tunnels field is read.
  state?: Pick<GameState, 'tunnels'> | null;
}

export interface TunnelPath extends RoadPath {
  // Tunnel ids crossed by the path, in travel order.
  readonly tunnels: readonly number[];
  // Interior tunnel tiles crossed by the path, in travel order.
  readonly tunnelTiles: readonly TileCoord[];
}

interface TunnelRoadEdge extends RoadEdge {
  readonly tunnelId: number;
  readonly interiorTile: boolean;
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

function freezeSpan(span: TunnelSpan): ReadonlyTunnelSpan {
  return Object.freeze({
    id: span.id,
    axis: span.axis,
    from: freezeTile(span.from),
    to: freezeTile(span.to),
    length: span.length,
    portalHeight: span.portalHeight,
    hillHeight: span.hillHeight,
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

// Axis of a straight tunnel between two portal tiles, or null when the tiles do not
// share a row or a column (or are the same tile).
export function tunnelAxis(from: TileCoord, to: TileCoord): TunnelAxis | null {
  if (!isTileCoord(from) || !isTileCoord(to)) return null;
  if (from.x === to.x && from.y === to.y) return null;
  if (from.y === to.y) return 'horizontal';
  if (from.x === to.x) return 'vertical';
  return null;
}

// All tiles of a span from -> to, inclusive of both portals, in travel order.
export function tunnelSpanTiles(from: TileCoord, to: TileCoord): TileCoord[] {
  const axis = tunnelAxis(from, to);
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

// Interior tiles between the two portals, in travel order. Empty for bad input.
export function tunnelGapTiles(from: TileCoord, to: TileCoord): TileCoord[] {
  const tiles = tunnelSpanTiles(from, to);
  return tiles.length <= 2 ? [] : tiles.slice(1, -1);
}

// Build cost of a tunnel: flat cost, per interior tile and per hill height level.
export function tunnelCost(interiorLength: number, hillHeight: number): number {
  const length = Number.isFinite(interiorLength) ? Math.max(0, Math.floor(interiorLength)) : 0;
  const hill = Number.isFinite(hillHeight) ? Math.max(0, Math.floor(hillHeight)) : 0;
  return (
    TUNNEL_RULES.baseCost +
    TUNNEL_RULES.costPerTile * length +
    TUNNEL_RULES.costPerHillLevel * hill
  );
}

// Lenient read for rendering and save round-trips: returns a frozen copy, or null when
// the value is not tunnel state. With mapSize/heights/roads, spans invalid against that
// terrain are dropped instead of returned.
export function sanitizeTunnelState(
  raw: unknown,
  mapSize?: number,
  heights?: readonly number[],
  roads?: readonly boolean[],
): ReadonlyTunnelState | null {
  if (!isRecord(raw) || raw.version !== 1) return null;
  if (!Array.isArray(raw.tunnels)) return null;
  const rawNextId = isWholeCoord(raw.nextId) && raw.nextId >= 1 ? raw.nextId : 1;
  const checkedSize =
    typeof mapSize === 'number' && Number.isInteger(mapSize) && mapSize >= 1 ? mapSize : null;
  const hasHeights =
    heights !== undefined && checkedSize !== null && heights.length === checkedSize * checkedSize;
  const hasRoads =
    roads !== undefined && checkedSize !== null && roads.length === checkedSize * checkedSize;

  const spans: TunnelSpan[] = [];
  const seenIds = new Set<number>();
  const occupied = new Set<number>();
  for (const entry of raw.tunnels) {
    if (!isRecord(entry)) continue;
    if (!isWholeCoord(entry.id) || entry.id < 1 || seenIds.has(entry.id)) continue;
    const from = entry.from;
    const to = entry.to;
    if (!isTileCoord(from) || !isTileCoord(to)) continue;
    const axis = tunnelAxis(from, to);
    if (!axis) continue;
    const gapTiles = tunnelGapTiles(from, to);
    const length = gapTiles.length;
    if (length < 1 || length > TUNNEL_RULES.maxLength) continue;
    if (!isWholeCoord(entry.length) || entry.length !== length) continue;
    if (!isWholeCoord(entry.portalHeight) || entry.portalHeight <= SLOPE_RULES.waterHeight) continue;
    if (!isWholeCoord(entry.hillHeight) || entry.hillHeight <= entry.portalHeight) continue;
    if (typeof entry.cost !== 'number' || !Number.isFinite(entry.cost) || entry.cost < 0) continue;
    if (entry.cost > TUNNEL_RULES.maxCost) continue;

    if (checkedSize !== null) {
      const allTiles = tunnelSpanTiles(from, to);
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
        if (entry.portalHeight !== Math.max(fromHeight, toHeight)) continue;
        if (Math.abs(fromHeight - toHeight) > TUNNEL_RULES.maxPortalGradeSteps) continue;
        let hillHeight = 0;
        let terrainOk = true;
        for (const tile of gapTiles) {
          const gapHeight = heightsArray[tile.y * checkedSize + tile.x];
          if (typeof gapHeight !== 'number' || !Number.isFinite(gapHeight)) {
            terrainOk = false;
            break;
          }
          if (gapHeight - entry.portalHeight < TUNNEL_RULES.minCover) {
            terrainOk = false;
            break;
          }
          if (gapHeight > hillHeight) hillHeight = gapHeight;
        }
        if (!terrainOk) continue;
        if (entry.hillHeight !== hillHeight) continue;
        if (entry.cost !== tunnelCost(length, hillHeight)) continue;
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
      portalHeight: entry.portalHeight,
      hillHeight: entry.hillHeight,
      cost: entry.cost,
    });
  }
  spans.sort((a, b) => a.id - b.id);
  const maxId = spans.reduce((max, span) => Math.max(max, span.id), 0);
  return Object.freeze({
    version: 1 as const,
    nextId: Math.max(rawNextId, maxId + 1),
    tunnels: Object.freeze(spans.map(freezeSpan)),
  });
}

// True when the value is tunnel state. With mapSize, tiles must be inside the map.
export function isTunnelState(value: unknown, mapSize?: number): value is TunnelState {
  const checked = sanitizeTunnelState(value, mapSize);
  if (!checked) return false;
  if (mapSize === undefined) return true;
  const raw = value as TunnelState;
  return Array.isArray(raw.tunnels) && raw.tunnels.length === checked.tunnels.length;
}

// Frozen sorted copy of the tunnels on a game state. Bad or missing state gives [].
export function listTunnels(
  state: Pick<GameState, 'tunnels' | 'mapSize'> | null | undefined,
): readonly ReadonlyTunnelSpan[] {
  if (!state) return Object.freeze([]);
  const checked = sanitizeTunnelState(state.tunnels, state.mapSize);
  return checked ? checked.tunnels : Object.freeze([]);
}

function ensureMutableTunnelState(state: GameState): TunnelState {
  const existing = sanitizeTunnelState(state.tunnels);
  if (existing && state.tunnels && existing.tunnels.length === state.tunnels.tunnels.length) {
    return state.tunnels;
  }
  const fresh: TunnelState = { version: 1, nextId: existing?.nextId ?? 1, tunnels: [] };
  state.tunnels = fresh;
  return fresh;
}

function existingSpans(state: GameState): readonly ReadonlyTunnelSpan[] {
  const checked = sanitizeTunnelState(state.tunnels);
  return checked ? checked.tunnels : Object.freeze([]);
}

// Check one tunnel span from -> to against terrain, roads, portal grade, length, cost
// limit and overlap. Returns cost and heights when the tunnel can be built.
export function checkTunnel(state: GameState, from: TileCoord, to: TileCoord): TunnelCheck {
  if (!validTerrain(state)) return fail('Invalid terrain state.');
  if (!isTileCoord(from) || !isTileCoord(to)) return fail('Tunnel portals must be on the map.');
  const size = state.mapSize;
  for (const tile of [from, to]) {
    if (tile.x < 0 || tile.y < 0 || tile.x >= size || tile.y >= size) {
      return fail('Tunnel portals must be on the map.');
    }
  }
  const axis = tunnelAxis(from, to);
  if (!axis) return fail('Tunnels must run in a straight line along one axis.');
  const gapTiles = tunnelGapTiles(from, to);
  const length = gapTiles.length;
  if (length < 1) return fail('Tunnel portals must be at least 2 tiles apart.');
  if (length > TUNNEL_RULES.maxLength) {
    return fail(`Tunnel is too long (max ${TUNNEL_RULES.maxLength} tiles).`);
  }
  if (!hasRoad(state, from.x, from.y) || !hasRoad(state, to.x, to.y)) {
    return fail('Tunnel portals need a road.');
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
    return fail('Tunnel portals must be on land.');
  }
  if (Math.abs(fromHeight - toHeight) > TUNNEL_RULES.maxPortalGradeSteps) {
    return fail('Tunnel portals are too far apart in height.');
  }
  const portalHeight = Math.max(fromHeight, toHeight);
  let hillHeight = 0;
  for (const tile of gapTiles) {
    const gapHeight = heightAt(state, tile.x, tile.y);
    if (typeof gapHeight !== 'number' || !Number.isFinite(gapHeight)) {
      return fail('Invalid terrain state.');
    }
    if (gapHeight - portalHeight < TUNNEL_RULES.minCover) {
      return fail('Tunnel can only pass through a hill.');
    }
    if (hasRoad(state, tile.x, tile.y)) {
      return fail('Tunnel gap tile already has a road.');
    }
    if (gapHeight > hillHeight) hillHeight = gapHeight;
  }
  const cost = tunnelCost(length, hillHeight);
  if (cost > TUNNEL_RULES.maxCost) {
    return fail('Tunnel cost is too high.');
  }
  const newIndexes = new Set(bridgeTilesIndexes(from, to, size));
  for (const span of existingSpans(state)) {
    for (const index of bridgeTilesIndexes(span.from, span.to, size)) {
      if (newIndexes.has(index)) {
        return fail('Tunnel overlaps an existing tunnel.');
      }
    }
  }
  return Object.freeze({
    ok: true,
    from: freezeTile(from),
    to: freezeTile(to),
    axis,
    length,
    portalHeight,
    hillHeight,
    cost,
    interiorTiles: Object.freeze(gapTiles.map(freezeTile)),
  });
}

function bridgeTilesIndexes(from: TileCoord, to: TileCoord, size: number): number[] {
  return tunnelSpanTiles(from, to).map((tile) => tile.y * size + tile.x);
}

export function canPlaceTunnel(state: GameState, from: TileCoord, to: TileCoord): boolean {
  return checkTunnel(state, from, to).ok;
}

// Build one tunnel: validate, check money, deduct the cost, add build spend and store
// the span with a stable id from state.nextId.
export function buildTunnel(state: GameState, from: TileCoord, to: TileCoord): TunnelBuildResult {
  const checked = checkTunnel(state, from, to);
  if (
    !checked.ok ||
    !checked.from ||
    !checked.to ||
    !checked.axis ||
    checked.length === undefined ||
    checked.portalHeight === undefined ||
    checked.hillHeight === undefined
  ) {
    return { ok: false, error: checked.error ?? 'Cannot build this tunnel.' };
  }
  const cost = checked.cost ?? tunnelCost(checked.length, checked.hillHeight);
  if (typeof state.money !== 'number' || !Number.isFinite(state.money) || state.money < cost) {
    return { ok: false, error: 'Not enough money.' };
  }
  const tunnelState = ensureMutableTunnelState(state);
  const maxExisting = tunnelState.tunnels.reduce((max, span) => Math.max(max, span.id), 0);
  const stateNext = isWholeCoord(state.nextId) && state.nextId >= 1 ? state.nextId : 1;
  const id = Math.max(stateNext, tunnelState.nextId, maxExisting + 1);
  state.nextId = id + 1;
  tunnelState.nextId = id + 1;
  const stored: TunnelSpan = {
    id,
    axis: checked.axis,
    from: copyTile(checked.from),
    to: copyTile(checked.to),
    length: checked.length,
    portalHeight: checked.portalHeight,
    hillHeight: checked.hillHeight,
    cost,
  };
  tunnelState.tunnels.push(stored);
  tunnelState.tunnels.sort((a, b) => a.id - b.id);
  state.money -= cost;
  state.buildSpend = (typeof state.buildSpend === 'number' ? state.buildSpend : 0) + cost;
  return Object.freeze({
    ok: true,
    cost,
    tunnel: freezeSpan(stored),
  });
}

// Remove one tunnel by id. Returns ok with removed [] when the id is not present.
export function removeTunnel(
  state: GameState,
  tunnelId: number,
  host?: TunnelVersionHost,
): TunnelRemovalResult {
  if (!isWholeCoord(tunnelId)) return { ok: false, error: 'Invalid tunnel id.', removed: [] };
  if (!state || typeof state !== 'object') {
    return { ok: false, error: 'Invalid game state.', removed: [] };
  }
  const tunnelState = ensureMutableTunnelState(state);
  const before = tunnelState.tunnels.length;
  tunnelState.tunnels = tunnelState.tunnels.filter((span) => span.id !== tunnelId);
  const removed = before === tunnelState.tunnels.length ? [] : [tunnelId];
  if (removed.length > 0 && host) host.graphVersion += 1;
  return { ok: true, removed: Object.freeze(removed) };
}

// Remove every tunnel that touches tile (x, y): any interior tile or either portal.
// Used by bulldoze so the road graph and tunnel paths never keep a dangling span.
export function removeTunnelAtTile(
  state: GameState,
  x: number,
  y: number,
  host?: TunnelVersionHost,
): TunnelRemovalResult {
  if (!isWholeCoord(x) || !isWholeCoord(y)) {
    return { ok: false, error: 'Invalid tile coordinates.', removed: [] };
  }
  if (!state || typeof state !== 'object' || !validTerrain(state)) {
    return { ok: false, error: 'Invalid terrain state.', removed: [] };
  }
  if (x < 0 || y < 0 || x >= state.mapSize || y >= state.mapSize) {
    return { ok: true, removed: Object.freeze([]) };
  }
  const tunnelState = ensureMutableTunnelState(state);
  const removed: number[] = [];
  tunnelState.tunnels = tunnelState.tunnels.filter((span) => {
    const touches = tunnelSpanTiles(span.from, span.to).some(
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

export function bulldozeTunnelAt(
  state: GameState,
  x: number,
  y: number,
  host?: TunnelVersionHost,
): TunnelRemovalResult {
  return removeTunnelAtTile(state, x, y, host);
}

// The tunnel span whose portal or interior is on tile (x, y), or null.
export function getTunnelAt(
  state: Pick<GameState, 'tunnels' | 'mapSize'> | null | undefined,
  x: number,
  y: number,
): ReadonlyTunnelSpan | null {
  if (!state || !isWholeCoord(x) || !isWholeCoord(y)) return null;
  for (const span of listTunnels(state)) {
    if (tunnelSpanTiles(span.from, span.to).some((tile) => tile.x === x && tile.y === y)) {
      return span;
    }
  }
  return null;
}

// True when the tile is an interior tunnel tile (not a portal).
export function isTunnelInteriorTile(
  state: Pick<GameState, 'tunnels' | 'mapSize'> | null | undefined,
  x: number,
  y: number,
): boolean {
  if (!state || !isWholeCoord(x) || !isWholeCoord(y)) return false;
  for (const span of listTunnels(state)) {
    if (tunnelGapTiles(span.from, span.to).some((tile) => tile.x === x && tile.y === y)) {
      return true;
    }
  }
  return false;
}

// --- Pathfinding through tunnels ---

function tunnelDirection(from: TileCoord, to: TileCoord): RoadDirection {
  if (to.x > from.x) return 'east';
  if (to.x < from.x) return 'west';
  if (to.y > from.y) return 'south';
  return 'north';
}

function validTunnelSpansForGraph(
  graph: RoadGraph,
  raw: unknown,
): readonly ReadonlyTunnelSpan[] {
  const checked = sanitizeTunnelState(raw, graph.mapSize);
  if (!checked) return Object.freeze([]);
  const spans: ReadonlyTunnelSpan[] = [];
  const occupied = new Set<number>();
  for (const span of checked.tunnels) {
    if (!graph.hasRoad(span.from.x, span.from.y) || !graph.hasRoad(span.to.x, span.to.y)) {
      continue;
    }
    const tiles = tunnelSpanTiles(span.from, span.to);
    let conflict = false;
    for (const tile of tiles) {
      const index = tile.y * graph.mapSize + tile.x;
      const isPortal =
        (tile.x === span.from.x && tile.y === span.from.y) ||
        (tile.x === span.to.x && tile.y === span.to.y);
      if (occupied.has(index)) {
        conflict = true;
        break;
      }
      if (isPortal) continue;
      if (graph.hasRoad(tile.x, tile.y)) {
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

function createTunneledGraph(
  graph: RoadGraph,
  spans: readonly ReadonlyTunnelSpan[],
): RoadGraph {
  if (spans.length === 0) return graph;
  const size = graph.mapSize;
  const virtualTiles = new Map<number, RoadTile>();
  const virtualByFrom = new Map<number, TunnelRoadEdge[]>();
  const virtualEdgeByPair = new Map<string, TunnelRoadEdge>();
  const allVirtualEdges: TunnelRoadEdge[] = [];
  const edgeCost = ROAD_GRAPH_RULES.baseEdgeCost + TUNNEL_RULES.interiorExtraCostPerTile;
  const limit = SLOPE_RULES.maxRoadGrade;

  for (const span of spans) {
    const chain = tunnelSpanTiles(span.from, span.to);
    const interiorIndexes = new Set<number>();
    for (let i = 1; i < chain.length - 1; i++) {
      const tile = chain[i]!;
      const index = tile.y * size + tile.x;
      interiorIndexes.add(index);
      virtualTiles.set(
        index,
        Object.freeze({
          index,
          x: tile.x,
          y: tile.y,
          height: span.portalHeight,
          slope: 0,
          grade: 0,
          surface: 'paved' as const,
        }),
      );
    }
    for (let i = 0; i < chain.length - 1; i++) {
      const a = chain[i]!;
      const b = chain[i + 1]!;
      const aIndex = a.y * size + a.x;
      const bIndex = b.y * size + b.x;
      const pairs: Array<{
        fromTile: TileCoord;
        toTile: TileCoord;
        fromIndex: number;
        toIndex: number;
      }> = [
        { fromTile: a, toTile: b, fromIndex: aIndex, toIndex: bIndex },
        { fromTile: b, toTile: a, fromIndex: bIndex, toIndex: aIndex },
      ];
      for (const pair of pairs) {
        const edge: TunnelRoadEdge = Object.freeze({
          from: freezeTile(pair.fromTile),
          to: freezeTile(pair.toTile),
          fromHeight: span.portalHeight,
          toHeight: span.portalHeight,
          heightDelta: 0,
          slope: 0,
          grade: 0,
          limit,
          ok: true,
          fromIndex: pair.fromIndex,
          toIndex: pair.toIndex,
          direction: tunnelDirection(pair.fromTile, pair.toTile),
          surface: 'paved' as const,
          cost: edgeCost,
          tunnelId: span.id,
          interiorTile: interiorIndexes.has(pair.toIndex),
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

  const proxy: RoadGraph = {
    mapSize: size,
    tiles: Object.freeze([...graph.tiles, ...virtualTiles.values()]),
    edges: Object.freeze([...graph.edges, ...allVirtualEdges]),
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
      return Object.freeze(edgesFrom(index, query).map((edge) => edge.toIndex));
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

// Grade-aware A* over a road graph plus its tunnel spans. Vehicles drive through the
// tunnel interior between the two road portals; hill power, turn costs and slope costs
// follow RD-002. Returns null when no usable path exists.
export function findTunnelPath(
  graph: RoadGraph,
  from: TileCoord,
  to: TileCoord,
  options: TunnelPathOptions = {},
): TunnelPath | null {
  if (!graph || !from || !to) return null;
  const raw = options.tunnels !== undefined ? options.tunnels : options.state?.tunnels;
  const spans = validTunnelSpansForGraph(graph, raw);
  if (spans.length === 0) {
    const plain = findRoadPath(graph, from, to, options);
    if (!plain) return null;
    return Object.freeze({
      ...plain,
      tunnels: Object.freeze([]),
      tunnelTiles: Object.freeze([]),
    });
  }
  const tunneled = createTunneledGraph(graph, spans);
  const result = findRoadPath(tunneled, from, to, options);
  if (!result) return null;
  const tunnelIds: number[] = [];
  const tunnelTiles: TileCoord[] = [];
  const interiorIndexes = new Set<number>();
  for (const span of spans) {
    for (const tile of tunnelGapTiles(span.from, span.to)) {
      interiorIndexes.add(tile.y * graph.mapSize + tile.x);
    }
  }
  for (const edge of result.edges) {
    const tunnelEdge = edge as TunnelRoadEdge;
    if (typeof tunnelEdge.tunnelId !== 'number') continue;
    if (!tunnelIds.includes(tunnelEdge.tunnelId)) tunnelIds.push(tunnelEdge.tunnelId);
    if (interiorIndexes.has(edge.toIndex)) {
      const seen = tunnelTiles.some((tile) => tile.x === edge.to.x && tile.y === edge.to.y);
      if (!seen) tunnelTiles.push(freezeTile(edge.to));
    }
  }
  return Object.freeze({
    ...result,
    tunnels: Object.freeze(tunnelIds),
    tunnelTiles: Object.freeze(tunnelTiles),
  });
}

export { findRoadPath };
