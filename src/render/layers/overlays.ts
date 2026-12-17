import * as THREE from 'three';
import { computeCatchment } from '../../sim/cargo/catchment';
import type { CoveredTile } from '../../sim/cargo/catchment';
import type { Stop, StopKind, TransportKind } from '../../sim/fleet/types';
import { getEffectiveOrders } from '../../sim/routes/plans';
import type { RouteGroup, RouteOrder } from '../../sim/routes/types';
import {
  FLOW_RULES,
  getCongestionHint,
  getCongestionRatio,
  type CongestionLevel,
  type FlowEdgeData,
  type FlowSnapshot,
  type FlowTracker,
} from '../../sim/roads/flow';
import type { Simulation } from '../../sim/simulation';
import type { StationState, TileCoord } from '../../sim/types';
import { TILE_SIZE, WATER_LEVEL } from '../constants';
import { tileCenterX, tileCenterZ, tileTopY, worldToTileX, worldToTileY } from '../coords';

// VIS-009 network overlays: route lines, flow lines and catchment.
//
// The layer only reads simulation data and never changes it:
// - Route lines read state.routes, state.groups and the effective order plan of each route.
//   Group colors override the per-transport route color. A route line joins its stop tiles in
//   order and closes the loop from the last stop back to the first. Repeated legs (a two-stop
//   route driving back and forth) are drawn once.
// - Flow lines read flow overlay data (RD-011): a FlowSnapshot, its edge list or a FlowTracker.
//   Each directed road edge becomes a ribbon whose width grows with congestion and whose color
//   follows the congestion hint. Opposite directions on the same tile pair sit side by side.
// - Catchment reads truck stops and roads through computeCatchment (CRG-007). Each stop gets
//   flat tiles for its covered tiles, tinted by stop kind and faded by distance.
//
// Geometry helpers are pure apart from creating Three.js objects:
// - collectRouteLines / collectFlowLines / collectCatchmentAreas / collectNetworkOverlays
//   return frozen plain data.
// - createNetworkOverlayGroup(data, scene) builds a Three.js group with one child group per
//   overlay kind: network-overlay-routes, network-overlay-flow and network-overlay-catchment.
// - NetworkOverlayLayer keeps visibility state (master toggle plus one toggle per kind and map
//   modes), rebuilds meshes only when the collected data or terrain changed, and disposes them.

export const OVERLAY_KINDS = ['routes', 'flow', 'catchment'] as const;
export type OverlayKind = (typeof OVERLAY_KINDS)[number];

export const OVERLAY_MODES = ['all', 'routes', 'flow', 'catchment', 'none'] as const;
export type OverlayMode = (typeof OVERLAY_MODES)[number];

export function isOverlayKind(value: unknown): value is OverlayKind {
  return typeof value === 'string' && (OVERLAY_KINDS as readonly string[]).includes(value);
}

export const OVERLAY_GROUP_NAMES: Readonly<Record<OverlayKind, string>> = Object.freeze({
  routes: 'network-overlay-routes',
  flow: 'network-overlay-flow',
  catchment: 'network-overlay-catchment',
});

export const NETWORK_OVERLAY_STYLE = Object.freeze({
  // Above road decks (+0.028), centre markings (+0.042) and one-way arrows (+0.06).
  lift: 0.09,
  routeWidth: 0.14,
  routeStep: 0.5,
  routeOpacity: 0.92,
  routeColors: Object.freeze({
    truck: 0x3b82f6,
    train: 0xa855f7,
    plane: 0xf59e0b,
    boat: 0x06b6d4,
  }) as Readonly<Record<TransportKind, number>>,
  flowMinWidth: 0.07,
  flowMaxWidth: 0.22,
  flowOpacity: 0.9,
  flowPairOffset: 0.1,
  flowColors: Object.freeze({
    free: 0x22c55e,
    busy: 0xf59e0b,
    jammed: 0xef4444,
  }) as Readonly<Record<CongestionLevel, number>>,
  catchmentInset: 0.05,
  catchmentOpacity: 0.34,
  catchmentColors: Object.freeze({
    truck_stop: 0x38bdf8,
    rail_station: 0xa78bfa,
    dock: 0x2dd4bf,
    airport: 0xfb923c,
  }) as Readonly<Record<StopKind, number>>,
});

export interface RouteOverlayPoint {
  readonly orderId: number;
  readonly stopId: number;
  readonly tile: TileCoord;
  readonly status: RouteOrder['status'];
  readonly load: RouteOrder['load'];
}

export interface RouteOverlaySegment {
  readonly from: TileCoord;
  readonly to: TileCoord;
}

export interface RouteOverlayLine {
  readonly id: string;
  readonly routeId: number;
  readonly name: string;
  readonly transport: TransportKind;
  readonly groupId: number | null;
  readonly color: number;
  readonly points: readonly RouteOverlayPoint[];
  readonly segments: readonly RouteOverlaySegment[];
  // True when the route loops from its last stop back to its first.
  readonly closed: boolean;
}

export interface FlowOverlayLine {
  readonly id: string;
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly from: TileCoord;
  readonly to: TileCoord;
  readonly count: number;
  readonly capacity: number;
  // count / capacity clamped to 0..1.
  readonly congestion: number;
  readonly hint: CongestionLevel;
  readonly width: number;
  readonly color: number;
  readonly direction: FlowEdgeData['direction'];
}

export interface CatchmentOverlayArea {
  readonly id: string;
  readonly stopId: number;
  readonly name: string;
  readonly kind: StopKind;
  readonly bays: number;
  readonly radius: number;
  readonly roadReach: number;
  readonly roadConnected: boolean;
  readonly color: number;
  readonly tiles: readonly CoveredTile[];
}

export interface NetworkOverlayCounts {
  readonly routes: number;
  readonly routePoints: number;
  readonly routeSegments: number;
  readonly flowEdges: number;
  readonly flowTrips: number;
  readonly catchmentStops: number;
  readonly catchmentTiles: number;
}

export interface NetworkOverlayData {
  readonly routes: readonly RouteOverlayLine[];
  readonly flow: readonly FlowOverlayLine[];
  readonly catchment: readonly CatchmentOverlayArea[];
  readonly counts: NetworkOverlayCounts;
}

export type FlowOverlayInput =
  | FlowSnapshot
  | readonly FlowEdgeData[]
  | FlowTracker
  | null
  | undefined;

export interface OverlayScene {
  readonly mapSize: number;
  readonly heights: readonly number[];
}

// --- Small value helpers ---

function freezeTile(tile: TileCoord): Readonly<TileCoord> {
  return Object.freeze({ x: tile.x, y: tile.y });
}

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isTileCoord(value: unknown): value is TileCoord {
  if (!value || typeof value !== 'object') return false;
  const tile = value as { x?: unknown; y?: unknown };
  return isInt(tile.x) && isInt(tile.y);
}

function inBounds(tile: TileCoord, size: number): boolean {
  return tile.x >= 0 && tile.y >= 0 && tile.x < size && tile.y < size;
}

function tileFromIndex(index: number, size: number): TileCoord | null {
  if (!isInt(index) || index < 0 || index >= size * size) return null;
  return { x: index % size, y: Math.floor(index / size) };
}

function tileKey(tile: TileCoord): string {
  return `${tile.x},${tile.y}`;
}

function pairKey(a: TileCoord, b: TileCoord): string {
  const ak = tileKey(a);
  const bk = tileKey(b);
  return ak < bk ? `${ak}|${bk}` : `${bk}|${ak}`;
}

// --- Route lines ---

function resolveRouteOrders(route: { orders?: unknown }, groups: readonly RouteGroup[]): readonly RouteOrder[] {
  if (!Array.isArray(route.orders)) return [];
  try {
    return getEffectiveOrders(route as Parameters<typeof getEffectiveOrders>[0], groups);
  } catch {
    return route.orders as RouteOrder[];
  }
}

function routeSegments(points: readonly RouteOverlayPoint[]): RouteOverlaySegment[] {
  const segments: RouteOverlaySegment[] = [];
  if (points.length < 2) return segments;
  const seen = new Set<string>();
  for (let i = 0; i < points.length; i++) {
    const from = points[i].tile;
    const to = points[(i + 1) % points.length].tile;
    if (from.x === to.x && from.y === to.y) continue;
    const key = pairKey(from, to);
    if (seen.has(key)) continue;
    seen.add(key);
    segments.push(Object.freeze({ from: freezeTile(from), to: freezeTile(to) }));
  }
  return segments;
}

// Route lines for every route in the simulation, in state.routes order.
export function collectRouteLines(sim: Simulation): readonly RouteOverlayLine[] {
  const state = sim.state;
  const size = state.mapSize;
  const routes = Array.isArray(state.routes) ? state.routes : [];
  const groups = Array.isArray(state.groups) ? state.groups : [];
  const groupById = new Map<number, RouteGroup>();
  for (const group of groups) {
    if (group && isInt(group.id)) groupById.set(group.id, group);
  }

  const lines: RouteOverlayLine[] = [];
  for (const route of routes) {
    if (!route || typeof route !== 'object' || !isInt(route.id)) continue;
    const orders = resolveRouteOrders(route, groups);
    const points: RouteOverlayPoint[] = [];
    for (const order of orders) {
      if (!order || typeof order !== 'object' || !isTileCoord(order.tile)) continue;
      if (order.status === 'invalid') continue;
      const tile = freezeTile(order.tile);
      if (!inBounds(tile, size)) continue;
      points.push(
        Object.freeze({
          orderId: isInt(order.id) ? order.id : 0,
          stopId: isInt(order.stopId) ? order.stopId : 0,
          tile,
          status: order.status === 'ghost' ? 'ghost' : 'active',
          load: (order.load ?? 'load') as RouteOrder['load'],
        }),
      );
    }
    const groupId = isInt(route.groupId) ? route.groupId : null;
    const group = groupId !== null ? groupById.get(groupId) ?? null : null;
    const groupColor =
      group && isInt(group.color) && group.color >= 0 && group.color <= 0xffffff ? group.color : null;
    const transport: TransportKind =
      route.transport in NETWORK_OVERLAY_STYLE.routeColors ? route.transport : 'truck';
    const color = groupColor ?? NETWORK_OVERLAY_STYLE.routeColors[transport];
    const closed = points.length >= 2;
    const frozenPoints = Object.freeze(points);
    const segments = Object.freeze(routeSegments(frozenPoints));
    lines.push(
      Object.freeze({
        id: `route:${route.id}`,
        routeId: route.id,
        name: typeof route.name === 'string' && route.name.trim().length > 0 ? route.name : `Route ${route.id}`,
        transport,
        groupId,
        color,
        points: frozenPoints,
        segments,
        closed,
      }),
    );
  }
  return Object.freeze(lines);
}

// --- Flow lines ---

function readFlowEdges(flow: FlowOverlayInput): readonly FlowEdgeData[] {
  const raw: unknown = flow;
  if (raw === null || raw === undefined || typeof raw !== 'object') return [];
  if (Array.isArray(raw)) return raw as readonly FlowEdgeData[];
  const record = raw as { edges?: unknown; snapshot?: unknown };
  if (Array.isArray(record.edges)) return record.edges as readonly FlowEdgeData[];
  if (typeof record.snapshot === 'function') {
    try {
      const snapshot = (record.snapshot as () => unknown)();
      if (snapshot && typeof snapshot === 'object') {
        const edges = (snapshot as { edges?: unknown }).edges;
        if (Array.isArray(edges)) return edges as readonly FlowEdgeData[];
      }
    } catch {
      return [];
    }
  }
  return [];
}

function readHint(edge: FlowEdgeData, count: number, capacity: number): CongestionLevel {
  if (edge.hint === 'free' || edge.hint === 'busy' || edge.hint === 'jammed') return edge.hint;
  return getCongestionHint(count, capacity);
}

// Flow lines for each directed road edge with trips in the current flow data.
export function collectFlowLines(sim: Simulation, flow?: FlowOverlayInput): readonly FlowOverlayLine[] {
  const size = sim.state.mapSize;
  const rawEdges = readFlowEdges(flow);
  const lines: FlowOverlayLine[] = [];
  const seen = new Set<string>();
  for (const edge of rawEdges) {
    if (!edge || typeof edge !== 'object') continue;
    const count = typeof edge.count === 'number' && Number.isFinite(edge.count) ? edge.count : 0;
    if (count <= 0) continue;
    const from = isTileCoord(edge.from) ? freezeTile(edge.from) : tileFromIndex(edge.fromIndex, size);
    const to = isTileCoord(edge.to) ? freezeTile(edge.to) : tileFromIndex(edge.toIndex, size);
    if (!from || !to) continue;
    if (from.x === to.x && from.y === to.y) continue;
    if (!inBounds(from, size) || !inBounds(to, size)) continue;
    const id = `flow:${tileKey(from)}>${tileKey(to)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const capacity =
      typeof edge.capacity === 'number' && Number.isFinite(edge.capacity) && edge.capacity > 0
        ? edge.capacity
        : FLOW_RULES.edgeCapacityPerTick;
    const hint = readHint(edge, count, capacity);
    const rawCongestion =
      typeof edge.congestion === 'number' && Number.isFinite(edge.congestion)
        ? edge.congestion
        : getCongestionRatio(count, capacity);
    const congestion = Math.max(0, Math.min(1, rawCongestion));
    const style = NETWORK_OVERLAY_STYLE;
    const width = style.flowMinWidth + (style.flowMaxWidth - style.flowMinWidth) * congestion;
    const direction =
      edge.direction === 'north' || edge.direction === 'east' || edge.direction === 'south' || edge.direction === 'west'
        ? edge.direction
        : null;
    lines.push(
      Object.freeze({
        id,
        fromIndex: isInt(edge.fromIndex) ? edge.fromIndex : from.y * size + from.x,
        toIndex: isInt(edge.toIndex) ? edge.toIndex : to.y * size + to.x,
        from,
        to,
        count,
        capacity,
        congestion,
        hint,
        width,
        color: style.flowColors[hint],
        direction,
      }),
    );
  }
  lines.sort((a, b) => a.fromIndex - b.fromIndex || a.toIndex - b.toIndex);
  return Object.freeze(lines);
}

// --- Catchment ---

function stopFromStation(station: StationState, name: string): Stop {
  return {
    id: station.id,
    kind: 'truck_stop',
    name,
    tile: { x: station.tile.x, y: station.tile.y },
    orientation: station.orientation,
    tiles: [{ x: station.tile.x, y: station.tile.y }],
    bays: 1,
    industryId: station.industryId ?? null,
  };
}

// Catchment area for every truck stop in the simulation, in state.stations order.
export function collectCatchmentAreas(sim: Simulation): readonly CatchmentOverlayArea[] {
  const state = sim.state;
  const size = state.mapSize;
  const roads = Array.isArray(state.roads) ? state.roads : [];
  if (roads.length !== size * size) return Object.freeze([]);
  const stations = Array.isArray(state.stations) ? state.stations : [];
  const world = { mapSize: size, roads };
  const areas: CatchmentOverlayArea[] = [];
  for (const station of stations) {
    if (!station || typeof station !== 'object' || !isInt(station.id) || !isTileCoord(station.tile)) continue;
    if (!inBounds(station.tile, size)) continue;
    let name = `Truck stop (${station.tile.x},${station.tile.y})`;
    try {
      const computed = sim.stationName(station);
      if (typeof computed === 'string' && computed.length > 0) name = computed;
    } catch {
      // Fall back to the tile based name above.
    }
    const stop = stopFromStation(station, name);
    let catchment;
    try {
      catchment = computeCatchment(stop, world);
    } catch {
      continue;
    }
    const tiles = Object.freeze(
      catchment.tiles.map((tile) =>
        Object.freeze({ x: tile.x, y: tile.y, distance: tile.distance, via: tile.via }),
      ),
    );
    areas.push(
      Object.freeze({
        id: `catchment:${station.id}`,
        stopId: station.id,
        name,
        kind: stop.kind,
        bays: catchment.bays,
        radius: catchment.radius,
        roadReach: catchment.roadReach,
        roadConnected: catchment.roadConnected,
        color: NETWORK_OVERLAY_STYLE.catchmentColors[stop.kind],
        tiles,
      }),
    );
  }
  return Object.freeze(areas);
}

// --- Combined collection ---

export function collectNetworkOverlays(sim: Simulation, flow?: FlowOverlayInput): NetworkOverlayData {
  const routes = collectRouteLines(sim);
  const flowLines = collectFlowLines(sim, flow);
  const catchment = collectCatchmentAreas(sim);
  let routePoints = 0;
  let routeSegments = 0;
  for (const line of routes) {
    routePoints += line.points.length;
    routeSegments += line.segments.length;
  }
  let flowTrips = 0;
  for (const line of flowLines) flowTrips += line.count;
  let catchmentTiles = 0;
  for (const area of catchment) catchmentTiles += area.tiles.length;
  return Object.freeze({
    routes,
    flow: flowLines,
    catchment,
    counts: Object.freeze({
      routes: routes.length,
      routePoints,
      routeSegments,
      flowEdges: flowLines.length,
      flowTrips,
      catchmentStops: catchment.length,
      catchmentTiles,
    }),
  });
}

// --- Scene geometry ---

function sceneHeights(scene: OverlayScene): readonly number[] {
  return Array.isArray(scene.heights) ? scene.heights : [];
}

function groundAtTile(scene: OverlayScene, x: number, y: number): number {
  if (!isInt(x) || !isInt(y)) return WATER_LEVEL;
  if (!inBounds({ x, y }, scene.mapSize)) return WATER_LEVEL;
  const h = sceneHeights(scene)[y * scene.mapSize + x];
  return typeof h === 'number' && Number.isFinite(h) && h > 0 ? tileTopY(h) : WATER_LEVEL;
}

function groundAtWorld(scene: OverlayScene, wx: number, wz: number): number {
  const size = scene.mapSize;
  if (!isInt(size) || size < 1) return WATER_LEVEL;
  const tx = Math.min(size - 1, Math.max(0, worldToTileX(wx, size)));
  const ty = Math.min(size - 1, Math.max(0, worldToTileY(wz, size)));
  return groundAtTile(scene, tx, ty);
}

interface Vertex3 {
  x: number;
  y: number;
  z: number;
}

function pushQuad(
  positions: number[],
  colors: number[] | null,
  color: THREE.Color | null,
  a: Vertex3,
  b: Vertex3,
  c: Vertex3,
  d: Vertex3,
): void {
  positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  positions.push(a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z);
  if (colors && color) {
    for (let i = 0; i < 6; i++) colors.push(color.r, color.g, color.b);
  }
}

function appendRouteRibbon(
  positions: number[],
  segment: RouteOverlaySegment,
  scene: OverlayScene,
): void {
  const size = scene.mapSize;
  const ax = tileCenterX(segment.from.x, size);
  const az = tileCenterZ(segment.from.y, size);
  const bx = tileCenterX(segment.to.x, size);
  const bz = tileCenterZ(segment.to.y, size);
  const dx = bx - ax;
  const dz = bz - az;
  const length = Math.hypot(dx, dz);
  if (length < 1e-6) return;
  const style = NETWORK_OVERLAY_STYLE;
  const half = style.routeWidth / 2;
  const px = (-dz / length) * half;
  const pz = (dx / length) * half;
  const steps = Math.max(1, Math.ceil(length / style.routeStep));
  let prevLeft: Vertex3 | null = null;
  let prevRight: Vertex3 | null = null;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = ax + dx * t;
    const z = az + dz * t;
    const y = groundAtWorld(scene, x, z) + style.lift;
    const left: Vertex3 = { x: x + px, y, z: z + pz };
    const right: Vertex3 = { x: x - px, y, z: z - pz };
    if (prevLeft && prevRight) {
      positions.push(
        prevLeft.x, prevLeft.y, prevLeft.z,
        prevRight.x, prevRight.y, prevRight.z,
        right.x, right.y, right.z,
      );
      positions.push(
        prevLeft.x, prevLeft.y, prevLeft.z,
        right.x, right.y, right.z,
        left.x, left.y, left.z,
      );
    }
    prevLeft = left;
    prevRight = right;
  }
}

function createRouteMesh(line: RouteOverlayLine, scene: OverlayScene): THREE.Mesh | null {
  const positions: number[] = [];
  for (const segment of line.segments) appendRouteRibbon(positions, segment, scene);
  if (positions.length === 0) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeBoundingSphere();
  const material = new THREE.MeshBasicMaterial({
    color: line.color,
    transparent: true,
    opacity: NETWORK_OVERLAY_STYLE.routeOpacity,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `overlay-route-${line.routeId}`;
  mesh.renderOrder = 3;
  mesh.userData = {
    overlay: 'routes',
    routeId: line.routeId,
    color: line.color,
    points: line.points.length,
    segments: line.segments.length,
  };
  return mesh;
}

function createFlowMesh(lines: readonly FlowOverlayLine[], scene: OverlayScene): THREE.Mesh | null {
  if (lines.length === 0) return null;
  const size = scene.mapSize;
  const style = NETWORK_OVERLAY_STYLE;
  const pairs = new Map<string, number>();
  for (const line of lines) {
    const key = pairKey(line.from, line.to);
    pairs.set(key, (pairs.get(key) ?? 0) + 1);
  }
  const positions: number[] = [];
  const colors: number[] = [];
  const color = new THREE.Color();
  for (const line of lines) {
    const ax = tileCenterX(line.from.x, size);
    const az = tileCenterZ(line.from.y, size);
    const bx = tileCenterX(line.to.x, size);
    const bz = tileCenterZ(line.to.y, size);
    const dx = bx - ax;
    const dz = bz - az;
    const length = Math.hypot(dx, dz);
    if (length < 1e-6) continue;
    const ux = dx / length;
    const uz = dz / length;
    const nx = -uz;
    const nz = ux;
    const offset = (pairs.get(pairKey(line.from, line.to)) ?? 0) > 1 ? style.flowPairOffset : 0;
    const half = line.width / 2;
    const sx = ax + nx * offset;
    const sz = az + nz * offset;
    const ex = bx + nx * offset;
    const ez = bz + nz * offset;
    const yA = groundAtTile(scene, line.from.x, line.from.y) + style.lift;
    const yB = groundAtTile(scene, line.to.x, line.to.y) + style.lift;
    color.setHex(line.color);
    pushQuad(
      positions,
      colors,
      color,
      { x: sx + nx * half, y: yA, z: sz + nz * half },
      { x: sx - nx * half, y: yA, z: sz - nz * half },
      { x: ex - nx * half, y: yB, z: ez - nz * half },
      { x: ex + nx * half, y: yB, z: ez + nz * half },
    );
  }
  if (positions.length === 0) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeBoundingSphere();
  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: style.flowOpacity,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'overlay-flow-lines';
  mesh.renderOrder = 4;
  const hints: Record<CongestionLevel, number> = { free: 0, busy: 0, jammed: 0 };
  for (const line of lines) hints[line.hint] += 1;
  mesh.userData = { overlay: 'flow', edges: lines.length, hints };
  return mesh;
}

function createCatchmentMesh(area: CatchmentOverlayArea, scene: OverlayScene): THREE.Mesh | null {
  if (area.tiles.length === 0) return null;
  const size = scene.mapSize;
  const style = NETWORK_OVERLAY_STYLE;
  const half = TILE_SIZE / 2 - style.catchmentInset;
  const base = new THREE.Color(area.color);
  const color = new THREE.Color();
  const positions: number[] = [];
  const colors: number[] = [];
  for (const tile of area.tiles) {
    const cx = tileCenterX(tile.x, size);
    const cz = tileCenterZ(tile.y, size);
    const y = groundAtTile(scene, tile.x, tile.y) + style.lift;
    const viaFactor = tile.via === 'stop' ? 1.12 : tile.via === 'road' ? 0.95 : 0.82;
    const radius = area.radius > 0 ? area.radius : 1;
    const distanceFade = 1 - 0.3 * Math.min(1, tile.distance / radius);
    color.copy(base).multiplyScalar(viaFactor * distanceFade);
    color.r = Math.min(1, color.r);
    color.g = Math.min(1, color.g);
    color.b = Math.min(1, color.b);
    pushQuad(
      positions,
      colors,
      color,
      { x: cx - half, y, z: cz + half },
      { x: cx + half, y, z: cz + half },
      { x: cx + half, y, z: cz - half },
      { x: cx - half, y, z: cz - half },
    );
  }
  if (positions.length === 0) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeBoundingSphere();
  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: style.catchmentOpacity,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `overlay-catchment-${area.stopId}`;
  mesh.renderOrder = 2;
  mesh.userData = {
    overlay: 'catchment',
    stopId: area.stopId,
    kind: area.kind,
    color: area.color,
    tiles: area.tiles.length,
    radius: area.radius,
    roadReach: area.roadReach,
    roadConnected: area.roadConnected,
  };
  return mesh;
}

function disposeObject(root: THREE.Object3D): void {
  const meshes: THREE.Mesh[] = [];
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh) meshes.push(mesh);
  });
  for (const mesh of meshes) {
    mesh.geometry?.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) entry.dispose();
    } else if (material) {
      material.dispose();
    }
    mesh.removeFromParent();
  }
}

function clearGroup(group: THREE.Group): void {
  for (const child of [...group.children]) {
    group.remove(child);
    disposeObject(child);
  }
}

function populateRouteGroup(
  group: THREE.Group,
  lines: readonly RouteOverlayLine[],
  scene: OverlayScene,
): void {
  clearGroup(group);
  for (const line of lines) {
    const mesh = createRouteMesh(line, scene);
    if (mesh) group.add(mesh);
  }
}

function populateFlowGroup(
  group: THREE.Group,
  lines: readonly FlowOverlayLine[],
  scene: OverlayScene,
): void {
  clearGroup(group);
  const mesh = createFlowMesh(lines, scene);
  if (mesh) group.add(mesh);
}

function populateCatchmentGroup(
  group: THREE.Group,
  areas: readonly CatchmentOverlayArea[],
  scene: OverlayScene,
): void {
  clearGroup(group);
  for (const area of areas) {
    const mesh = createCatchmentMesh(area, scene);
    if (mesh) group.add(mesh);
  }
}

function makeKindGroup(kind: OverlayKind): THREE.Group {
  const group = new THREE.Group();
  group.name = OVERLAY_GROUP_NAMES[kind];
  return group;
}

// Build a fresh overlay group for collected data. The returned group has one child group per
// overlay kind with the kind meshes inside; counts live in group.userData.
export function createNetworkOverlayGroup(data: NetworkOverlayData, scene: OverlayScene): THREE.Group {
  const group = new THREE.Group();
  group.name = 'network-overlay';
  const routes = makeKindGroup('routes');
  const flow = makeKindGroup('flow');
  const catchment = makeKindGroup('catchment');
  populateRouteGroup(routes, data.routes, scene);
  populateFlowGroup(flow, data.flow, scene);
  populateCatchmentGroup(catchment, data.catchment, scene);
  group.add(routes, flow, catchment);
  group.userData = { ...data.counts };
  return group;
}

// Free every geometry and material under a network overlay group and remove its children.
export function disposeNetworkOverlay(group: THREE.Group): void {
  clearGroup(group);
}

// --- Change signature ---

function hashValue(hash: number, value: number): number {
  const v = Number.isFinite(value) ? Math.round(value * 10000) : 0;
  return Math.imul(hash ^ (v | 0), 16777619) >>> 0;
}

function hashString(hash: number, value: string): number {
  let h = hash >>> 0;
  for (let i = 0; i < value.length; i++) {
    h = Math.imul(h ^ value.charCodeAt(i), 16777619) >>> 0;
  }
  return h;
}

// Compact deterministic signature of collected overlay data plus terrain. Used by the layer to
// rebuild meshes only when something it draws has changed.
export function networkOverlaySignature(data: NetworkOverlayData, scene?: OverlayScene): string {
  let h = 2166136261;
  if (scene) {
    h = hashValue(h, scene.mapSize);
    const heights = sceneHeights(scene);
    h = hashValue(h, heights.length);
    for (let i = 0; i < heights.length; i++) h = hashValue(h, heights[i]);
  }
  h = hashValue(h, data.routes.length);
  for (const line of data.routes) {
    h = hashString(h, line.id);
    h = hashString(h, line.name);
    h = hashString(h, line.transport);
    h = hashValue(h, line.routeId);
    h = hashValue(h, line.groupId ?? -1);
    h = hashValue(h, line.color);
    h = hashValue(h, line.closed ? 1 : 0);
    h = hashValue(h, line.points.length);
    for (const point of line.points) {
      h = hashValue(h, point.orderId);
      h = hashValue(h, point.stopId);
      h = hashValue(h, point.tile.x);
      h = hashValue(h, point.tile.y);
      h = hashString(h, point.status);
      h = hashString(h, point.load);
    }
    h = hashValue(h, line.segments.length);
    for (const segment of line.segments) {
      h = hashValue(h, segment.from.x);
      h = hashValue(h, segment.from.y);
      h = hashValue(h, segment.to.x);
      h = hashValue(h, segment.to.y);
    }
  }
  h = hashValue(h, data.flow.length);
  for (const line of data.flow) {
    h = hashString(h, line.id);
    h = hashValue(h, line.fromIndex);
    h = hashValue(h, line.toIndex);
    h = hashValue(h, line.count);
    h = hashValue(h, line.capacity);
    h = hashValue(h, line.congestion);
    h = hashString(h, line.hint);
    h = hashValue(h, line.width);
    h = hashValue(h, line.color);
    h = hashString(h, line.direction ?? '');
  }
  h = hashValue(h, data.catchment.length);
  for (const area of data.catchment) {
    h = hashString(h, area.id);
    h = hashString(h, area.name);
    h = hashString(h, area.kind);
    h = hashValue(h, area.stopId);
    h = hashValue(h, area.radius);
    h = hashValue(h, area.roadReach);
    h = hashValue(h, area.roadConnected ? 1 : 0);
    h = hashValue(h, area.color);
    h = hashValue(h, area.tiles.length);
    for (const tile of area.tiles) {
      h = hashValue(h, tile.x);
      h = hashValue(h, tile.y);
      h = hashValue(h, tile.distance);
      h = hashString(h, tile.via);
    }
  }
  return h.toString(16);
}

// --- Stateful overlay layer ---

export interface NetworkOverlayLayerOptions {
  readonly visible?: boolean;
  readonly kinds?: Partial<Record<OverlayKind, boolean>>;
}

// Stateful overlay layer: keeps the master toggle, per-kind toggles and the current meshes.
export class NetworkOverlayLayer {
  readonly group = new THREE.Group();
  private readonly kindGroups: Record<OverlayKind, THREE.Group>;
  private isVisible: boolean;
  private readonly kindVisible: Record<OverlayKind, boolean>;
  private currentData: NetworkOverlayData | null = null;
  private currentSignature = '';

  constructor(options: NetworkOverlayLayerOptions = {}) {
    this.group.name = 'network-overlay';
    this.isVisible = options.visible ?? true;
    this.kindVisible = {
      routes: options.kinds?.routes ?? true,
      flow: options.kinds?.flow ?? true,
      catchment: options.kinds?.catchment ?? true,
    };
    this.kindGroups = {
      routes: makeKindGroup('routes'),
      flow: makeKindGroup('flow'),
      catchment: makeKindGroup('catchment'),
    };
    for (const kind of OVERLAY_KINDS) this.group.add(this.kindGroups[kind]);
    this.applyVisibility();
  }

  get visible(): boolean {
    return this.isVisible;
  }

  get data(): NetworkOverlayData | null {
    return this.currentData;
  }

  get kinds(): Readonly<Record<OverlayKind, boolean>> {
    return Object.freeze({ ...this.kindVisible });
  }

  kindGroup(kind: OverlayKind): THREE.Group {
    return this.kindGroups[kind];
  }

  isKindVisible(kind: OverlayKind): boolean {
    return this.kindVisible[kind] === true;
  }

  setVisible(visible: boolean): void {
    this.isVisible = !!visible;
    this.applyVisibility();
  }

  toggle(): boolean {
    this.setVisible(!this.isVisible);
    return this.isVisible;
  }

  setKindVisible(kind: OverlayKind, visible: boolean): void {
    if (!isOverlayKind(kind)) return;
    this.kindVisible[kind] = !!visible;
    this.applyVisibility();
  }

  toggleKind(kind: OverlayKind): boolean {
    if (!isOverlayKind(kind)) return false;
    this.kindVisible[kind] = !this.kindVisible[kind];
    this.applyVisibility();
    return this.kindVisible[kind];
  }

  // Show one overlay kind alone ('routes', 'flow' or 'catchment'), all kinds ('all') or none
  // ('none'). The master toggle is left unchanged.
  setMode(mode: OverlayMode): void {
    if (mode === 'all') {
      for (const kind of OVERLAY_KINDS) this.kindVisible[kind] = true;
    } else if (mode === 'none') {
      for (const kind of OVERLAY_KINDS) this.kindVisible[kind] = false;
    } else if (isOverlayKind(mode)) {
      for (const kind of OVERLAY_KINDS) this.kindVisible[kind] = kind === mode;
    } else {
      return;
    }
    this.applyVisibility();
  }

  update(sim: Simulation, flow?: FlowOverlayInput): NetworkOverlayData {
    const scene: OverlayScene = { mapSize: sim.state.mapSize, heights: sim.state.heights };
    const data = collectNetworkOverlays(sim, flow);
    const signature = networkOverlaySignature(data, scene);
    if (!this.currentData || signature !== this.currentSignature) {
      this.currentData = data;
      this.currentSignature = signature;
      this.rebuild(data, scene);
    } else {
      this.currentData = data;
    }
    this.applyVisibility();
    return data;
  }

  dispose(): void {
    for (const kind of OVERLAY_KINDS) clearGroup(this.kindGroups[kind]);
    this.currentData = null;
    this.currentSignature = '';
    this.group.userData = {};
  }

  private rebuild(data: NetworkOverlayData, scene: OverlayScene): void {
    populateRouteGroup(this.kindGroups.routes, data.routes, scene);
    populateFlowGroup(this.kindGroups.flow, data.flow, scene);
    populateCatchmentGroup(this.kindGroups.catchment, data.catchment, scene);
    this.group.userData = { ...data.counts };
  }

  private applyVisibility(): void {
    this.group.visible = this.isVisible;
    for (const kind of OVERLAY_KINDS) {
      this.kindGroups[kind].visible = this.isVisible && this.kindVisible[kind];
    }
  }
}

export function createNetworkOverlayLayer(options: NetworkOverlayLayerOptions = {}): NetworkOverlayLayer {
  return new NetworkOverlayLayer(options);
}
