import type { TileCoord } from '../types';
import {
  getRoadEdgeGrade,
  readTileSlope,
  type RoadEdgeGrade,
} from '../world/slopes';

// Grade-aware road graph (RD-001). Plain TypeScript, no Three.js.
//
// The road grid is a boolean per tile. This module turns it into road tiles and directed
// edges for pathfinding, traffic and rendering. Every edge stores the heights of both
// endpoints, the height delta, slope, grade, direction, surface and base cost. Edges above
// the WLD-006 road grade limit (or touching water) stay in the data with ok=false and are
// left out of the default passable adjacency, so pathfinding sees only usable connections.
//
// createRoadGraph(host) keeps a live graph over a Simulation-like host. update() rebuilds
// the graph from the current state and bumps host.graphVersion when the graph changed.

export const ROAD_SURFACES = ['dirt', 'paved', 'highway'] as const;
export type RoadSurface = (typeof ROAD_SURFACES)[number];

export type RoadDirection = 'north' | 'east' | 'south' | 'west';

export const ROAD_GRAPH_RULES = Object.freeze({
  baseEdgeCost: 1,
  // Each grade point adds this much traversal cost to an edge before turn and queue costs.
  slopeCostPerGrade: 1,
});

export interface RoadTile {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly height: number;
  // Largest height difference to an in-bounds 4-neighbor, from WLD-006 slopes.
  readonly slope: number;
  readonly grade: number;
  readonly surface: RoadSurface;
}

export interface RoadEdge extends RoadEdgeGrade {
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly direction: RoadDirection;
  readonly surface: RoadSurface;
  // Base traversal cost for this directed edge, including the slope cost.
  readonly cost: number;
}

export interface RoadGraphSource {
  readonly mapSize: number;
  readonly heights: readonly number[];
  readonly roads: readonly boolean[];
}

export interface RoadGraphOptions {
  // Surface of each road tile. Default 'dirt'. An edge takes the surface of its from tile.
  surface?: RoadSurface | ((index: number) => RoadSurface);
}

export interface RoadGraphData {
  readonly mapSize: number;
  readonly tiles: readonly RoadTile[];
  readonly edges: readonly RoadEdge[];
}

export interface RoadGraphHost {
  readonly state: RoadGraphSource;
  graphVersion: number;
}

export interface RoadGraphQueryOptions {
  // Include edges with ok=false (too steep or water). Default false.
  includeBlocked?: boolean;
}

export interface RoadGraph {
  readonly mapSize: number;
  readonly tiles: readonly RoadTile[];
  readonly edges: readonly RoadEdge[];
  readonly graphVersion: number;
  tileAt(x: number, y: number): RoadTile | null;
  hasRoad(x: number, y: number): boolean;
  edgesFrom(index: number, options?: RoadGraphQueryOptions): readonly RoadEdge[];
  neighbors(index: number, options?: RoadGraphQueryOptions): readonly number[];
  edgeBetween(fromIndex: number, toIndex: number): RoadEdge | null;
  // Passable-road component number for a tile. 0 means no road or outside the map.
  componentAt(x: number, y: number): number;
  // Rebuild from the host state. Bumps host.graphVersion when the graph changed.
  update(): boolean;
}

const DIRECTIONS: ReadonlyArray<{
  readonly name: RoadDirection;
  readonly dx: number;
  readonly dy: number;
}> = [
  { name: 'north', dx: 0, dy: -1 },
  { name: 'east', dx: 1, dy: 0 },
  { name: 'south', dx: 0, dy: 1 },
  { name: 'west', dx: -1, dy: 0 },
];

const EMPTY_EDGES: readonly RoadEdge[] = Object.freeze([]);
const EMPTY_NEIGHBORS: readonly number[] = Object.freeze([]);

function assertSurface(value: unknown): RoadSurface {
  if (typeof value === 'string' && (ROAD_SURFACES as readonly string[]).includes(value)) {
    return value as RoadSurface;
  }
  throw new Error(`Unknown road surface: ${String(value)}.`);
}

function resolveSurfaceOption(
  option: RoadGraphOptions['surface'],
): (index: number) => RoadSurface {
  if (option === undefined) return () => 'dirt';
  if (typeof option === 'function') {
    return (index: number): RoadSurface => assertSurface(option(index));
  }
  const constant = assertSurface(option);
  return () => constant;
}

interface BuiltRoadGraph {
  readonly data: RoadGraphData;
  readonly signature: string;
  readonly tileByIndex: ReadonlyMap<number, RoadTile>;
  readonly allByFrom: ReadonlyMap<number, readonly RoadEdge[]>;
  readonly passableByFrom: ReadonlyMap<number, readonly RoadEdge[]>;
  readonly allNeighborsByFrom: ReadonlyMap<number, readonly number[]>;
  readonly passableNeighborsByFrom: ReadonlyMap<number, readonly number[]>;
  readonly components: Int32Array;
}

function buildInternal(
  source: RoadGraphSource,
  surfaceFor: (index: number) => RoadSurface,
): BuiltRoadGraph {
  if (!source || typeof source !== 'object') throw new Error('Road graph source is missing.');
  const mapSize = source.mapSize;
  if (!Number.isInteger(mapSize) || mapSize < 1) {
    throw new Error('Map size must be a positive integer.');
  }
  const count = mapSize * mapSize;
  const heights = source.heights;
  const roads = source.roads;
  if (!Array.isArray(heights) && !ArrayBuffer.isView(heights)) {
    throw new Error('Heights must have mapSize * mapSize entries.');
  }
  if (!Array.isArray(roads) && !ArrayBuffer.isView(roads)) {
    throw new Error('Roads must have mapSize * mapSize entries.');
  }
  if (heights.length !== count) throw new Error('Heights must have mapSize * mapSize entries.');
  if (roads.length !== count) throw new Error('Roads must have mapSize * mapSize entries.');
  for (let i = 0; i < count; i++) {
    const height = heights[i];
    if (typeof height !== 'number' || !Number.isFinite(height)) {
      throw new Error('Heights must be finite numbers.');
    }
  }

  const tiles: RoadTile[] = [];
  const tileByIndex = new Map<number, RoadTile>();
  const tileSurface = new Map<number, RoadSurface>();

  for (let y = 0; y < mapSize; y++) {
    for (let x = 0; x < mapSize; x++) {
      const index = y * mapSize + x;
      if (roads[index] !== true) continue;
      const slope = readTileSlope(heights, mapSize, x, y);
      if (!slope) continue;
      const surface = surfaceFor(index);
      const tile: RoadTile = Object.freeze({
        index,
        x,
        y,
        height: slope.height,
        slope: slope.slope,
        grade: slope.grade,
        surface,
      });
      tiles.push(tile);
      tileByIndex.set(index, tile);
      tileSurface.set(index, surface);
    }
  }

  const edges: RoadEdge[] = [];
  const allByFrom = new Map<number, RoadEdge[]>();
  const passableByFrom = new Map<number, RoadEdge[]>();
  const allNeighborsByFrom = new Map<number, number[]>();
  const passableNeighborsByFrom = new Map<number, number[]>();

  for (const tile of tiles) {
    for (const step of DIRECTIONS) {
      const nx = tile.x + step.dx;
      const ny = tile.y + step.dy;
      if (nx < 0 || ny < 0 || nx >= mapSize || ny >= mapSize) continue;
      const neighborIndex = ny * mapSize + nx;
      if (roads[neighborIndex] !== true) continue;
      const from: TileCoord = { x: tile.x, y: tile.y };
      const to: TileCoord = { x: nx, y: ny };
      const base = getRoadEdgeGrade(heights, mapSize, from, to);
      if (!base) continue;
      const surface = tileSurface.get(tile.index) ?? 'dirt';
      const edge: RoadEdge = Object.freeze({
        ...base,
        fromIndex: tile.index,
        toIndex: neighborIndex,
        direction: step.name,
        surface,
        cost:
          ROAD_GRAPH_RULES.baseEdgeCost + ROAD_GRAPH_RULES.slopeCostPerGrade * base.grade,
      });
      edges.push(edge);
      const fromList = allByFrom.get(tile.index);
      if (fromList) fromList.push(edge);
      else allByFrom.set(tile.index, [edge]);
      const allNeighbors = allNeighborsByFrom.get(tile.index);
      if (allNeighbors) allNeighbors.push(neighborIndex);
      else allNeighborsByFrom.set(tile.index, [neighborIndex]);
      if (base.ok) {
        const passableList = passableByFrom.get(tile.index);
        if (passableList) passableList.push(edge);
        else passableByFrom.set(tile.index, [edge]);
        const passableNeighbors = passableNeighborsByFrom.get(tile.index);
        if (passableNeighbors) passableNeighbors.push(neighborIndex);
        else passableNeighborsByFrom.set(tile.index, [neighborIndex]);
      }
    }
  }

  const frozenAllByFrom = new Map<number, readonly RoadEdge[]>();
  for (const [index, list] of allByFrom) frozenAllByFrom.set(index, Object.freeze(list));
  const frozenPassableByFrom = new Map<number, readonly RoadEdge[]>();
  for (const [index, list] of passableByFrom) {
    frozenPassableByFrom.set(index, Object.freeze(list));
  }
  const frozenAllNeighborsByFrom = new Map<number, readonly number[]>();
  for (const [index, list] of allNeighborsByFrom) {
    frozenAllNeighborsByFrom.set(index, Object.freeze(list));
  }
  const frozenPassableNeighborsByFrom = new Map<number, readonly number[]>();
  for (const [index, list] of passableNeighborsByFrom) {
    frozenPassableNeighborsByFrom.set(index, Object.freeze(list));
  }

  // Passable-road components. Non-road tiles and water edges do not connect components.
  const components = new Int32Array(count);
  const queue = new Int32Array(count);
  let componentCount = 0;
  for (const tile of tiles) {
    if (components[tile.index] !== 0) continue;
    componentCount += 1;
    let head = 0;
    let tail = 0;
    queue[tail++] = tile.index;
    components[tile.index] = componentCount;
    while (head < tail) {
      const current = queue[head++];
      const neighbors = passableNeighborsByFrom.get(current);
      if (!neighbors) continue;
      for (const neighbor of neighbors) {
        if (components[neighbor] !== 0) continue;
        components[neighbor] = componentCount;
        queue[tail++] = neighbor;
      }
    }
  }

  const frozenTiles = Object.freeze(tiles);
  const frozenEdges = Object.freeze(edges);
  const data: RoadGraphData = Object.freeze({
    mapSize,
    tiles: frozenTiles,
    edges: frozenEdges,
  });

  // Change signature covers every value that affects the graph.
  const parts: string[] = [`size:${mapSize}`];
  for (const tile of frozenTiles) {
    parts.push(
      `t:${tile.index}:${tile.height}:${tile.slope}:${tile.grade}:${tile.surface}`,
    );
  }
  for (const edge of frozenEdges) {
    parts.push(
      `e:${edge.fromIndex}>${edge.toIndex}:${edge.direction}:${edge.fromHeight}:${edge.toHeight}:` +
        `${edge.slope}:${edge.grade}:${edge.ok ? 1 : 0}:${edge.surface}:${edge.cost}`,
    );
  }
  for (let i = 0; i < count; i++) {
    if (components[i] !== 0) parts.push(`c:${i}:${components[i]}`);
  }
  const signature = parts.join('|');

  return {
    data,
    signature,
    tileByIndex,
    allByFrom: frozenAllByFrom,
    passableByFrom: frozenPassableByFrom,
    allNeighborsByFrom: frozenAllNeighborsByFrom,
    passableNeighborsByFrom: frozenPassableNeighborsByFrom,
    components,
  };
}

// Build one immutable road graph snapshot from heights and a boolean road grid.
export function buildRoadGraph(
  source: RoadGraphSource,
  options: RoadGraphOptions = {},
): RoadGraphData {
  const surfaceFor = resolveSurfaceOption(options.surface);
  return buildInternal(source, surfaceFor).data;
}

// Live road graph over a Simulation-like host. update() rebuilds from host.state and bumps
// host.graphVersion only when road tiles, heights, surfaces or edges changed.
export function createRoadGraph(host: RoadGraphHost, options: RoadGraphOptions = {}): RoadGraph {
  if (!host || typeof host !== 'object' || !host.state) {
    throw new Error('Road graph host is missing.');
  }
  if (typeof host.graphVersion !== 'number' || !Number.isFinite(host.graphVersion)) {
    throw new Error('Graph version must be a finite number.');
  }
  const surfaceFor = resolveSurfaceOption(options.surface);
  let current = buildInternal(host.state, surfaceFor);
  let version = host.graphVersion;

  const tileAt = (x: number, y: number): RoadTile | null => {
    if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
    const size = current.data.mapSize;
    if (x < 0 || y < 0 || x >= size || y >= size) return null;
    return current.tileByIndex.get(y * size + x) ?? null;
  };

  const hasRoad = (x: number, y: number): boolean => tileAt(x, y) !== null;

  const edgesFrom = (
    index: number,
    query: RoadGraphQueryOptions = {},
  ): readonly RoadEdge[] => {
    const map = query.includeBlocked ? current.allByFrom : current.passableByFrom;
    return map.get(index) ?? EMPTY_EDGES;
  };

  const neighbors = (
    index: number,
    query: RoadGraphQueryOptions = {},
  ): readonly number[] => {
    const map = query.includeBlocked
      ? current.allNeighborsByFrom
      : current.passableNeighborsByFrom;
    return map.get(index) ?? EMPTY_NEIGHBORS;
  };

  const edgeBetween = (fromIndex: number, toIndex: number): RoadEdge | null => {
    const list = current.allByFrom.get(fromIndex);
    if (!list) return null;
    return list.find((edge) => edge.toIndex === toIndex) ?? null;
  };

  const componentAt = (x: number, y: number): number => {
    if (!Number.isInteger(x) || !Number.isInteger(y)) return 0;
    const size = current.data.mapSize;
    if (x < 0 || y < 0 || x >= size || y >= size) return 0;
    return current.components[y * size + x] ?? 0;
  };

  const graph: RoadGraph = {
    get mapSize(): number {
      return current.data.mapSize;
    },
    get tiles(): readonly RoadTile[] {
      return current.data.tiles;
    },
    get edges(): readonly RoadEdge[] {
      return current.data.edges;
    },
    get graphVersion(): number {
      return version;
    },
    tileAt,
    hasRoad,
    edgesFrom,
    neighbors,
    edgeBetween,
    componentAt,
    update(): boolean {
      version = host.graphVersion;
      const next = buildInternal(host.state, surfaceFor);
      if (next.signature === current.signature) return false;
      current = next;
      host.graphVersion += 1;
      version = host.graphVersion;
      return true;
    },
  };
  return Object.freeze(graph);
}
