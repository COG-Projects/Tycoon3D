import type { ActionResult, GameState, TileCoord } from '../types';
import type { RoadDirection, RoadEdge, RoadGraph, RoadGraphQueryOptions } from './graph';
import {
  findJunctionPath,
  type JunctionOptions,
  type JunctionPath,
  type TileJunctionRule,
} from './junctions';

// RD-005 one-way roads. Plain TypeScript, no Three.js.
//
// Two kinds of one-way marks are supported on the GameState:
//   - Tile rules: a road tile marked with a direction allows travel only in that direction
//     through the tile (straight in and straight out), matching RD-007 TileJunctionRule.
//   - Edge rules: one directed road edge between two adjacent road tiles is allowed and the
//     reverse edge is blocked (switching the mark replaces the opposite direction).
//
// One-way state is { version: 1, tiles: [...], edges: [...] } stored on the optional
// function own state.oneWay field. The field is plain JSON, so saveGame stores it and the
// save validators preserve it on load. findOneWayPath applies both kinds of marks with the
// RD-007 junction turn costs: it removes blocked directed edges from a restricted graph
// view and passes tile one-way rules to findJunctionPath.
//
// The declaration merge below adds the optional field to GameState so existing saves and
// callers without one-way roads keep working unchanged.

export interface OneWayTileMark {
  x: number;
  y: number;
  direction: RoadDirection;
}

export interface OneWayEdgeMark {
  from: TileCoord;
  to: TileCoord;
  direction: RoadDirection;
}

export interface OneWayState {
  version: 1;
  tiles: OneWayTileMark[];
  edges: OneWayEdgeMark[];
}

// Deep readonly view returned by read/ensure helpers.
export interface ReadonlyOneWayState {
  readonly version: 1;
  readonly tiles: readonly Readonly<OneWayTileMark>[];
  readonly edges: readonly {
    readonly from: Readonly<TileCoord>;
    readonly to: Readonly<TileCoord>;
    readonly direction: RoadDirection;
  }[];
}

declare module '../types' {
  interface GameState {
    oneWay?: OneWayState;
  }
}

export interface OneWayPathOptions {
  // Explicit one-way state. Takes precedence over state.oneWay.
  oneWay?: OneWayState | ReadonlyOneWayState | null;
  // Game state carrying oneWay; only the oneWay field is read.
  state?: Pick<GameState, 'oneWay'> | null;
  hillPower?: number;
  // Standard junction options (turn costs, U-turn blocking). Tile one-way rules come from
  // the one-way state, so a rules lookup is intentionally not accepted here.
  junction?: Omit<JunctionOptions, 'rules'>;
}

export type OneWayPath = JunctionPath;

const DIRECTIONS: readonly RoadDirection[] = ['north', 'east', 'south', 'west'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isRoadDirectionValue(value: unknown): value is RoadDirection {
  return (
    typeof value === 'string' && (DIRECTIONS as readonly string[]).includes(value)
  );
}

function isWholeCoord(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isTileCoordIn(value: unknown, mapSize?: number): value is TileCoord {
  if (!isRecord(value) || !isWholeCoord(value.x) || !isWholeCoord(value.y)) return false;
  if (value.x < 0 || value.y < 0) return false;
  if (mapSize !== undefined && (value.x >= mapSize || value.y >= mapSize)) return false;
  return true;
}

function isTileMarkShape(value: unknown): value is OneWayTileMark {
  return (
    isRecord(value) &&
    isWholeCoord(value.x) &&
    isWholeCoord(value.y) &&
    value.x >= 0 &&
    value.y >= 0 &&
    isRoadDirectionValue(value.direction)
  );
}

function isEdgeMarkShape(value: unknown): value is OneWayEdgeMark {
  if (!isRecord(value)) return false;
  if (!isTileCoordIn(value.from) || !isTileCoordIn(value.to)) return false;
  if (!isRoadDirectionValue(value.direction)) return false;
  return Math.abs(value.from.x - value.to.x) + Math.abs(value.from.y - value.to.y) === 1;
}

// Basic shape check, with optional bounds checks when mapSize is given.
export function isOneWayState(value: unknown, mapSize?: number): value is OneWayState {
  if (!isRecord(value) || value.version !== 1) return false;
  if (!Array.isArray(value.tiles) || !Array.isArray(value.edges)) return false;
  if (!value.tiles.every(isTileMarkShape)) return false;
  if (!value.edges.every(isEdgeMarkShape)) return false;
  if (mapSize !== undefined) {
    if (!Number.isInteger(mapSize) || mapSize < 1) return false;
    for (const tile of value.tiles) {
      if (tile.x >= mapSize || tile.y >= mapSize) return false;
    }
    for (const edge of value.edges) {
      if (
        edge.from.x >= mapSize ||
        edge.from.y >= mapSize ||
        edge.to.x >= mapSize ||
        edge.to.y >= mapSize
      ) {
        return false;
      }
    }
  }
  return true;
}

export function createOneWayState(): OneWayState {
  return { version: 1, tiles: [], edges: [] };
}

function directionFromTo(from: TileCoord, to: TileCoord): RoadDirection | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) + Math.abs(dy) !== 1) return null;
  if (dx === 1 && dy === 0) return 'east';
  if (dx === -1 && dy === 0) return 'west';
  if (dx === 0 && dy === 1) return 'south';
  if (dx === 0 && dy === -1) return 'north';
  return null;
}

function pairKey(aIndex: number, bIndex: number): string {
  return aIndex < bIndex ? `${aIndex}:${bIndex}` : `${bIndex}:${aIndex}`;
}

function cloneTileMark(mark: OneWayTileMark): OneWayTileMark {
  return { x: mark.x, y: mark.y, direction: mark.direction };
}

function cloneEdgeMark(mark: OneWayEdgeMark): OneWayEdgeMark {
  return {
    from: { x: mark.from.x, y: mark.from.y },
    to: { x: mark.to.x, y: mark.to.y },
    direction: mark.direction,
  };
}

function snapshotOneWay(state: OneWayState): ReadonlyOneWayState {
  return Object.freeze({
    version: 1 as const,
    tiles: Object.freeze(state.tiles.map((tile) => Object.freeze(cloneTileMark(tile)))),
    edges: Object.freeze(
      state.edges.map((edge) => {
        const copy = cloneEdgeMark(edge);
        return Object.freeze({
          from: Object.freeze(copy.from),
          to: Object.freeze(copy.to),
          direction: copy.direction,
        });
      }),
    ),
  });
}

function sanitizeInternal(
  value: unknown,
  mapSize: number,
  isRoad: (x: number, y: number) => boolean,
): OneWayState | null {
  if (!isRecord(value) || value.version !== 1) return null;
  if (!Array.isArray(value.tiles) || !Array.isArray(value.edges)) return null;
  if (!Number.isInteger(mapSize) || mapSize < 1) return null;

  const tilesByIndex = new Map<number, OneWayTileMark>();
  for (const raw of value.tiles) {
    if (!isTileMarkShape(raw)) continue;
    if (raw.x >= mapSize || raw.y >= mapSize) continue;
    if (!isRoad(raw.x, raw.y)) continue;
    tilesByIndex.set(raw.y * mapSize + raw.x, cloneTileMark(raw));
  }

  const edgesByPair = new Map<string, OneWayEdgeMark>();
  for (const raw of value.edges) {
    if (!isRecord(raw)) continue;
    if (!isTileCoordIn(raw.from, mapSize) || !isTileCoordIn(raw.to, mapSize)) continue;
    const from: TileCoord = { x: raw.from.x, y: raw.from.y };
    const to: TileCoord = { x: raw.to.x, y: raw.to.y };
    const direction = directionFromTo(from, to);
    if (!direction) continue;
    if (!isRoad(from.x, from.y) || !isRoad(to.x, to.y)) continue;
    const fromIndex = from.y * mapSize + from.x;
    const toIndex = to.y * mapSize + to.x;
    edgesByPair.set(pairKey(fromIndex, toIndex), { from, to, direction });
  }

  const tiles = [...tilesByIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map((entry) => entry[1]);
  const edges = [...edgesByPair.values()].sort((a, b) => {
    const aFrom = a.from.y * mapSize + a.from.x;
    const bFrom = b.from.y * mapSize + b.from.x;
    const aTo = a.to.y * mapSize + a.to.x;
    const bTo = b.to.y * mapSize + b.to.x;
    return pairKey(aFrom, aTo) < pairKey(bFrom, bTo) ? -1 : 1;
  });
  return { version: 1, tiles, edges };
}

// Return a clean copy of a one-way state: out-of-bounds marks, marks on non-road tiles,
// non-adjacent edge marks and duplicate entries are dropped. Returns null when the state
// shape itself is not a version 1 one-way state.
export function sanitizeOneWayState(
  value: unknown,
  mapSize: number,
  roads?: readonly boolean[],
): OneWayState | null {
  if (!Number.isInteger(mapSize) || mapSize < 1) return null;
  if (roads !== undefined) {
    if (!Array.isArray(roads) || roads.length !== mapSize * mapSize) return null;
  }
  const isRoad =
    roads === undefined
      ? (x: number, y: number): boolean => x >= 0 && y >= 0 && x < mapSize && y < mapSize
      : (x: number, y: number): boolean =>
          x >= 0 && y >= 0 && x < mapSize && y < mapSize && roads[y * mapSize + x] === true;
  return sanitizeInternal(value, mapSize, isRoad);
}

function roadChecker(state: GameState): (x: number, y: number) => boolean {
  const size = state.mapSize;
  return (x: number, y: number): boolean =>
    y >= 0 &&
    x >= 0 &&
    x < size &&
    y < size &&
    Array.isArray(state.roads) &&
    state.roads[y * size + x] === true;
}

function ensureMutableOneWay(state: GameState): OneWayState {
  const clean = sanitizeInternal(state.oneWay, state.mapSize, roadChecker(state));
  if (!clean) {
    const empty = createOneWayState();
    state.oneWay = empty;
    return empty;
  }
  state.oneWay = clean;
  return clean;
}

// Read the stored one-way state without changing it. Returns null when absent or invalid.
export function readOneWayState(state: GameState): ReadonlyOneWayState | null {
  const clean = sanitizeInternal(state.oneWay, state.mapSize, roadChecker(state));
  return clean ? snapshotOneWay(clean) : null;
}

// Return a frozen clean copy, creating an empty one-way state when absent/invalid.
export function ensureOneWayState(state: GameState): ReadonlyOneWayState {
  return snapshotOneWay(ensureMutableOneWay(state));
}

function fail(error: string): ActionResult {
  return Object.freeze({ ok: false, error });
}

function succeed(): ActionResult {
  return Object.freeze({ ok: true });
}

// Replace the stored one-way state with a validated clean copy.
export function setOneWayState(state: GameState, value: unknown): ActionResult {
  if (!isOneWayState(value)) return fail('Invalid one-way state.');
  const clean = sanitizeInternal(value, state.mapSize, roadChecker(state));
  if (!clean) return fail('Invalid one-way state.');
  state.oneWay = clean;
  return succeed();
}

export function clearAllOneWay(state: GameState): ActionResult {
  state.oneWay = createOneWayState();
  return succeed();
}

// Remove marks whose tile or edge no longer has a road.
export function pruneOneWayState(state: GameState): ActionResult {
  if (state.oneWay === undefined) return succeed();
  ensureMutableOneWay(state);
  return succeed();
}

export function getOneWayTileDirection(
  state: GameState,
  x: number,
  y: number,
): RoadDirection | null {
  const clean = readOneWayState(state);
  if (!clean) return null;
  const tile = clean.tiles.find((entry) => entry.x === x && entry.y === y);
  return tile ? tile.direction : null;
}

export function markOneWayTile(
  state: GameState,
  x: number,
  y: number,
  direction: RoadDirection,
): ActionResult {
  if (!Number.isInteger(state.mapSize) || state.mapSize < 1) return fail('Invalid terrain state.');
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < 0 ||
    y < 0 ||
    x >= state.mapSize ||
    y >= state.mapSize
  ) {
    return fail('Outside the map.');
  }
  if (!isRoadDirectionValue(direction)) {
    return fail(`Unknown road direction: ${String(direction)}.`);
  }
  if (!roadChecker(state)(x, y)) return fail('No road on this tile.');
  const oneWay = ensureMutableOneWay(state);
  const index = y * state.mapSize + x;
  oneWay.tiles = oneWay.tiles.filter((tile) => tile.y * state.mapSize + tile.x !== index);
  oneWay.tiles.push({ x, y, direction });
  oneWay.tiles.sort((a, b) => a.y * state.mapSize + a.x - (b.y * state.mapSize + b.x));
  return succeed();
}

export function clearOneWayTile(state: GameState, x: number, y: number): ActionResult {
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < 0 ||
    y < 0 ||
    x >= state.mapSize ||
    y >= state.mapSize
  ) {
    return fail('Outside the map.');
  }
  if (state.oneWay === undefined) return succeed();
  const oneWay = ensureMutableOneWay(state);
  const index = y * state.mapSize + x;
  oneWay.tiles = oneWay.tiles.filter((tile) => tile.y * state.mapSize + tile.x !== index);
  return succeed();
}

function validateEdgeTiles(
  state: GameState,
  from: TileCoord,
  to: TileCoord,
): { from: TileCoord; to: TileCoord; direction: RoadDirection } | { error: string } {
  if (!isTileCoordIn(from) || !isTileCoordIn(to)) return { error: 'Outside the map.' };
  if (from.x >= state.mapSize || from.y >= state.mapSize || to.x >= state.mapSize || to.y >= state.mapSize) {
    return { error: 'Outside the map.' };
  }
  const direction = directionFromTo(from, to);
  if (!direction) return { error: 'One-way edges need two adjacent tiles.' };
  return { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, direction };
}

export function markOneWayEdge(state: GameState, from: TileCoord, to: TileCoord): ActionResult {
  if (!Number.isInteger(state.mapSize) || state.mapSize < 1) return fail('Invalid terrain state.');
  const checked = validateEdgeTiles(state, from, to);
  if ('error' in checked) return fail(checked.error);
  const hasRoad = roadChecker(state);
  if (!hasRoad(checked.from.x, checked.from.y) || !hasRoad(checked.to.x, checked.to.y)) {
    return fail('Both tiles need a road.');
  }
  const oneWay = ensureMutableOneWay(state);
  const fromIndex = checked.from.y * state.mapSize + checked.from.x;
  const toIndex = checked.to.y * state.mapSize + checked.to.x;
  const key = pairKey(fromIndex, toIndex);
  oneWay.edges = oneWay.edges.filter((edge) => {
    const ef = edge.from.y * state.mapSize + edge.from.x;
    const et = edge.to.y * state.mapSize + edge.to.x;
    return pairKey(ef, et) !== key;
  });
  oneWay.edges.push({
    from: checked.from,
    to: checked.to,
    direction: checked.direction,
  });
  oneWay.edges.sort((a, b) => {
    const af = a.from.y * state.mapSize + a.from.x;
    const at = a.to.y * state.mapSize + a.to.x;
    const bf = b.from.y * state.mapSize + b.from.x;
    const bt = b.to.y * state.mapSize + b.to.x;
    return pairKey(af, at) < pairKey(bf, bt) ? -1 : 1;
  });
  return succeed();
}

export function clearOneWayEdge(state: GameState, from: TileCoord, to: TileCoord): ActionResult {
  const checked = validateEdgeTiles(state, from, to);
  if ('error' in checked) return fail(checked.error);
  if (state.oneWay === undefined) return succeed();
  const oneWay = ensureMutableOneWay(state);
  const fromIndex = checked.from.y * state.mapSize + checked.from.x;
  const toIndex = checked.to.y * state.mapSize + checked.to.x;
  const key = pairKey(fromIndex, toIndex);
  oneWay.edges = oneWay.edges.filter((edge) => {
    const ef = edge.from.y * state.mapSize + edge.from.x;
    const et = edge.to.y * state.mapSize + edge.to.x;
    return pairKey(ef, et) !== key;
  });
  return succeed();
}

export function getOneWayEdgeMark(
  state: GameState,
  a: TileCoord,
  b: TileCoord,
): Readonly<OneWayEdgeMark> | null {
  if (!isTileCoordIn(a) || !isTileCoordIn(b)) return null;
  if (a.x >= state.mapSize || a.y >= state.mapSize || b.x >= state.mapSize || b.y >= state.mapSize) {
    return null;
  }
  const checked = validateEdgeTiles(state, a, b);
  if ('error' in checked) return null;
  const clean = readOneWayState(state);
  if (!clean) return null;
  const ai = a.y * state.mapSize + a.x;
  const bi = b.y * state.mapSize + b.x;
  const key = pairKey(ai, bi);
  for (const edge of clean.edges) {
    const ef = edge.from.y * state.mapSize + edge.from.x;
    const et = edge.to.y * state.mapSize + edge.to.x;
    if (pairKey(ef, et) === key) {
      return Object.freeze({
        from: Object.freeze({ x: edge.from.x, y: edge.from.y }),
        to: Object.freeze({ x: edge.to.x, y: edge.to.y }),
        direction: edge.direction,
      });
    }
  }
  return null;
}

export function isOneWayEdge(state: GameState, a: TileCoord, b: TileCoord): boolean {
  return getOneWayEdgeMark(state, a, b) !== null;
}

// True when travel from -> to is allowed (no mark, or the mark points that way).
export function canTravelOneWay(state: GameState, from: TileCoord, to: TileCoord): boolean {
  if (!isTileCoordIn(from) || !isTileCoordIn(to)) return false;
  if (from.x >= state.mapSize || from.y >= state.mapSize || to.x >= state.mapSize || to.y >= state.mapSize) {
    return false;
  }
  if (directionFromTo(from, to) === null) return false;
  const mark = getOneWayEdgeMark(state, from, to);
  if (!mark) return true;
  return mark.from.x === from.x && mark.from.y === from.y && mark.to.x === to.x && mark.to.y === to.y;
}

function blockedEdgeKeys(oneWay: OneWayState, mapSize: number): Set<string> {
  const allowed = new Set<string>();
  const pairs: Array<{ fromIndex: number; toIndex: number }> = [];
  for (const edge of oneWay.edges) {
    const fromIndex = edge.from.y * mapSize + edge.from.x;
    const toIndex = edge.to.y * mapSize + edge.to.x;
    allowed.add(`${fromIndex}>${toIndex}`);
    pairs.push({ fromIndex, toIndex });
  }
  const blocked = new Set<string>();
  for (const pair of pairs) {
    const reverse = `${pair.toIndex}>${pair.fromIndex}`;
    if (!allowed.has(reverse)) blocked.add(reverse);
  }
  return blocked;
}

function createRestrictedGraph(graph: RoadGraph, blocked: ReadonlySet<string>): RoadGraph {
  if (blocked.size === 0) return graph;
  const edges = Object.freeze(
    graph.edges.filter((edge) => !blocked.has(`${edge.fromIndex}>${edge.toIndex}`)),
  );
  const edgesFrom: RoadGraph['edgesFrom'] = (index, query = {}) => {
    const raw = graph.edgesFrom(index, query);
    if (raw.length === 0) return raw;
    let changed = false;
    const kept: RoadEdge[] = [];
    for (const edge of raw) {
      if (blocked.has(`${edge.fromIndex}>${edge.toIndex}`)) changed = true;
      else kept.push(edge);
    }
    return changed ? Object.freeze(kept) : raw;
  };
  return Object.freeze({
    mapSize: graph.mapSize,
    tiles: graph.tiles,
    edges,
    get graphVersion(): number {
      return graph.graphVersion;
    },
    tileAt: (x: number, y: number) => graph.tileAt(x, y),
    hasRoad: (x: number, y: number) => graph.hasRoad(x, y),
    edgesFrom,
    neighbors: (index: number, query: RoadGraphQueryOptions = {}) => {
      const all = graph.edgesFrom(index, query);
      const kept = edgesFrom(index, query);
      if (kept.length === all.length) return graph.neighbors(index, query);
      return Object.freeze(kept.map((edge) => edge.toIndex));
    },
    edgeBetween: (fromIndex: number, toIndex: number) => {
      if (blocked.has(`${fromIndex}>${toIndex}`)) return null;
      return graph.edgeBetween(fromIndex, toIndex);
    },
    componentAt: (x: number, y: number) => graph.componentAt(x, y),
    update: () => graph.update(),
  });
}

// Canonical signature of the one-way marks that apply to a road graph. Marks on non-road
// tiles, out-of-bounds marks and invalid shapes are dropped, so unchanged marks always give
// the same string and any effective edit gives a new one.
export function getOneWayStateSignature(
  graph: RoadGraph,
  oneWay: OneWayState | ReadonlyOneWayState | null | undefined,
): string {
  if (
    !graph ||
    typeof graph !== 'object' ||
    !Number.isInteger(graph.mapSize) ||
    graph.mapSize < 1
  ) {
    return 'none';
  }
  const clean =
    sanitizeInternal(oneWay, graph.mapSize, (x, y) => graph.hasRoad(x, y)) ??
    createOneWayState();
  return JSON.stringify(clean);
}

// Graph view with both one-way edge marks and one-way tile rules applied. Edge marks block
// the reverse edge; a one-way tile only accepts edges that arrive and leave in its marked
// direction. Surface-aware pathfinders use this view; legality matches findOneWayPath.
export function createOneWayRestrictedGraph(
  graph: RoadGraph,
  oneWay?: OneWayState | ReadonlyOneWayState | null,
): RoadGraph {
  if (
    !graph ||
    typeof graph !== 'object' ||
    !Number.isInteger(graph.mapSize) ||
    graph.mapSize < 1
  ) {
    return graph;
  }
  const clean =
    sanitizeInternal(oneWay, graph.mapSize, (x, y) => graph.hasRoad(x, y)) ??
    createOneWayState();
  const blocked = blockedEdgeKeys(clean, graph.mapSize);
  const tileDirections = new Map<number, RoadDirection>();
  for (const tile of clean.tiles) {
    tileDirections.set(tile.y * graph.mapSize + tile.x, tile.direction);
  }
  if (tileDirections.size > 0) {
    for (const edge of graph.edges) {
      const fromDirection = tileDirections.get(edge.fromIndex);
      const toDirection = tileDirections.get(edge.toIndex);
      if (
        (fromDirection !== undefined && fromDirection !== edge.direction) ||
        (toDirection !== undefined && toDirection !== edge.direction)
      ) {
        blocked.add(`${edge.fromIndex}>${edge.toIndex}`);
      }
    }
  }
  return createRestrictedGraph(graph, blocked);
}

function tileRuleMap(oneWay: OneWayState, mapSize: number): Map<number, TileJunctionRule> {
  const rules = new Map<number, TileJunctionRule>();
  for (const tile of oneWay.tiles) {
    rules.set(tile.y * mapSize + tile.x, Object.freeze({ oneWay: tile.direction }));
  }
  return rules;
}

// Pathfinding that respects one-way tile rules and one-way edge marks. Uses the RD-007
// junction turn table (right-hand traffic, turn costs, U-turns blocked on junctions) and
// returns null when no legal path exists in the allowed direction.
export function findOneWayPath(
  graph: RoadGraph,
  from: TileCoord,
  to: TileCoord,
  options: OneWayPathOptions = {},
): OneWayPath | null {
  if (!graph || !from || !to) return null;
  const raw = options.oneWay ?? options.state?.oneWay ?? null;
  const oneWay =
    sanitizeInternal(raw, graph.mapSize, (x, y) => graph.hasRoad(x, y)) ?? createOneWayState();
  const restricted = createRestrictedGraph(graph, blockedEdgeKeys(oneWay, graph.mapSize));
  const rules = tileRuleMap(oneWay, graph.mapSize);
  const junction: JunctionOptions = { ...(options.junction ?? {}), rules };
  return findJunctionPath(restricted, from, to, {
    hillPower: options.hillPower,
    junction,
  });
}
