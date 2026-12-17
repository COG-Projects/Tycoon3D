import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { tileCenterX, tileCenterZ, tileTopY } from '../../src/render/coords';
import {
  collectCatchmentAreas,
  collectFlowLines,
  collectNetworkOverlays,
  collectRouteLines,
  createNetworkOverlayGroup,
  createNetworkOverlayLayer,
  disposeNetworkOverlay,
  isOverlayKind,
  NETWORK_OVERLAY_STYLE,
  NetworkOverlayLayer,
  networkOverlaySignature,
  OVERLAY_GROUP_NAMES,
  OVERLAY_KINDS,
  OVERLAY_MODES,
  type NetworkOverlayLayerOptions,
  type OverlayKind,
  type OverlayMode,
} from '../../src/render/layers/overlays';
import { createFlowTracker, FLOW_RULES, type FlowEdgeData } from '../../src/sim/roads/flow';
import type { Route, RouteGroup, RouteOrder } from '../../src/sim/routes/types';
import { Simulation } from '../../src/sim/simulation';
import type { StationState, TileCoord } from '../../src/sim/types';

const SIZE = 8;
const FLAT_HEIGHT = 2;
const FLAT_GROUND = tileTopY(FLAT_HEIGHT);
const LIFT = NETWORK_OVERLAY_STYLE.lift;

function idx(x: number, y: number): number {
  return y * SIZE + x;
}

function makeSim(): Simulation {
  const sim = Simulation.newGame(11);
  sim.state.mapSize = SIZE;
  sim.state.heights = new Array<number>(SIZE * SIZE).fill(FLAT_HEIGHT);
  sim.state.roads = new Array<boolean>(SIZE * SIZE).fill(false);
  sim.state.industries = [];
  sim.state.towns = [];
  sim.state.stations = [];
  sim.state.routes = [];
  sim.state.groups = [];
  return sim;
}

function makeOrder(
  id: number,
  stopId: number,
  tile: TileCoord,
  overrides: Partial<RouteOrder> = {},
): RouteOrder {
  return {
    id,
    stopId,
    tile: { x: tile.x, y: tile.y },
    load: 'load',
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
    ...overrides,
  };
}

function makeRoute(
  id: number,
  name: string,
  transport: Route['transport'],
  orders: RouteOrder[],
  overrides: Partial<Route> = {},
): Route {
  return { id, name, transport, orders, groupId: null, ...overrides };
}

function makeGroup(
  id: number,
  name: string,
  overrides: Partial<RouteGroup> = {},
): RouteGroup {
  return {
    id,
    name,
    routeIds: [],
    vehicleIds: [],
    sharedOrders: null,
    color: null,
    ...overrides,
  };
}

function makeStation(
  id: number,
  tile: TileCoord,
  orientation: StationState['orientation'] = 1,
): StationState {
  return { id, tile: { x: tile.x, y: tile.y }, orientation, industryId: null, waiting: 0 };
}

function routeWorld(): Simulation {
  const sim = makeSim();
  const farmLine = makeRoute(
    11,
    'Farm line',
    'truck',
    [
      makeOrder(1, 101, { x: 1, y: 1 }),
      makeOrder(2, 102, { x: 5, y: 1 }),
      makeOrder(3, 103, { x: 3, y: 4 }),
      makeOrder(4, 104, { x: 2, y: 6 }, { status: 'ghost', ghostTicks: 12 }),
      makeOrder(5, 105, { x: 6, y: 6 }, { status: 'invalid', ghostTicks: 0 }),
    ],
    { groupId: 10 },
  );
  const sharedOrders = [
    makeOrder(201, 106, { x: 3, y: 1 }),
    makeOrder(202, 107, { x: 3, y: 5 }),
  ];
  const railLink = makeRoute(12, 'Rail link', 'train', [makeOrder(301, 108, { x: 7, y: 7 })], {
    groupId: 20,
  });
  const boatLoop = makeRoute(13, '', 'boat', [
    makeOrder(401, 109, { x: 1, y: 5 }),
    makeOrder(402, 109, { x: 1, y: 5 }),
  ]);
  const planeLink = makeRoute(14, 'Air mail', 'plane', [
    makeOrder(501, 110, { x: 6, y: 2 }),
    makeOrder(502, 111, { x: 6, y: 4 }),
  ]);
  const offMap = makeRoute(15, 'Off map', 'truck', [
    makeOrder(601, 112, { x: 20, y: 20 }),
    makeOrder(602, 113, { x: 1, y: 1 }),
  ]);
  sim.state.groups = [
    makeGroup(10, 'Grain chain', { routeIds: [11], color: 0x123456 }),
    makeGroup(20, 'Rail group', { routeIds: [12], sharedOrders }),
  ];
  sim.state.routes = [farmLine, railLink, boatLoop, planeLink, offMap];
  return sim;
}

function flowWorld(): { sim: Simulation; flow: ReturnType<typeof createFlowTracker> } {
  const sim = makeSim();
  const flow = createFlowTracker({ mapSize: SIZE });
  // Free pair in both directions on tiles (1,1) <-> (2,1).
  flow.recordEdgeTrip(idx(1, 1), idx(2, 1));
  flow.recordEdgeTrip(idx(2, 1), idx(1, 1));
  // Jammed edge: 4 trips is the default capacity.
  flow.recordEdgeTrip(idx(3, 1), idx(4, 1), FLOW_RULES.edgeCapacityPerTick);
  // Busy edge: 2 of 4.
  flow.recordEdgeTrip(idx(5, 1), idx(6, 1), 2);
  return { sim, flow };
}

function catchmentWorld(): Simulation {
  const sim = makeSim();
  sim.state.roads[idx(3, 2)] = true;
  sim.state.roads[idx(4, 2)] = true;
  sim.state.stations = [makeStation(101, { x: 2, y: 2 }, 1), makeStation(102, { x: 6, y: 6 }, 0)];
  return sim;
}

function meshNamed(group: THREE.Object3D, name: string): THREE.Mesh | null {
  const found = group.getObjectByName(name);
  return found ? (found as THREE.Mesh) : null;
}

function positionsOf(mesh: THREE.Mesh): THREE.BufferAttribute {
  return mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
}

function colorsOf(mesh: THREE.Mesh): THREE.BufferAttribute {
  return mesh.geometry.getAttribute('color') as THREE.BufferAttribute;
}

function materialOf(mesh: THREE.Mesh): THREE.MeshBasicMaterial {
  return mesh.material as THREE.MeshBasicMaterial;
}

function expectCloseColor(actual: THREE.Color, hex: number): void {
  const expected = new THREE.Color(hex);
  expect(actual.r).toBeCloseTo(expected.r, 5);
  expect(actual.g).toBeCloseTo(expected.g, 5);
  expect(actual.b).toBeCloseTo(expected.b, 5);
}

function expectVertexColor(attribute: THREE.BufferAttribute, index: number, hex: number): void {
  const expected = new THREE.Color(hex);
  expect(attribute.getX(index)).toBeCloseTo(expected.r, 5);
  expect(attribute.getY(index)).toBeCloseTo(expected.g, 5);
  expect(attribute.getZ(index)).toBeCloseTo(expected.b, 5);
}

function meanZ(attribute: THREE.BufferAttribute, firstVertex: number, count: number): number {
  let sum = 0;
  for (let i = 0; i < count; i++) sum += attribute.getZ(firstVertex + i);
  return sum / count;
}

function trackMeshDisposal(mesh: THREE.Mesh): { geometry: boolean; material: boolean } {
  const probe = { geometry: false, material: false };
  mesh.geometry.addEventListener('dispose', () => {
    probe.geometry = true;
  });
  materialOf(mesh).addEventListener('dispose', () => {
    probe.material = true;
  });
  return probe;
}

describe('VIS-009 network overlays', () => {
  test('collects route lines from simulation data and never changes it', () => {
    const sim = routeWorld();
    const before = JSON.stringify({
      routes: sim.state.routes,
      groups: sim.state.groups,
      stations: sim.state.stations,
      heights: sim.state.heights,
      roads: sim.state.roads,
    });

    const lines = collectRouteLines(sim);
    expect(Object.isFrozen(lines)).toBe(true);
    expect(lines).toHaveLength(5);

    const farm = lines.find((line) => line.routeId === 11)!;
    expect(Object.isFrozen(farm)).toBe(true);
    expect(Object.isFrozen(farm.points)).toBe(true);
    expect(Object.isFrozen(farm.segments)).toBe(true);
    expect(farm.id).toBe('route:11');
    expect(farm.name).toBe('Farm line');
    expect(farm.transport).toBe('truck');
    expect(farm.groupId).toBe(10);
    // Group color overrides the transport color.
    expect(farm.color).toBe(0x123456);
    expect(farm.color).not.toBe(NETWORK_OVERLAY_STYLE.routeColors.truck);
    // The invalid order is skipped; the ghost order stays as a point.
    expect(farm.points.map((point) => point.orderId)).toEqual([1, 2, 3, 4]);
    expect(farm.points.map((point) => point.status)).toEqual(['active', 'active', 'active', 'ghost']);
    expect(farm.points[2]!.tile).toEqual({ x: 3, y: 4 });
    expect(Object.isFrozen(farm.points[3]!.tile)).toBe(true);
    // Closed loop: A->B, B->C, C->D, D->A.
    expect(farm.closed).toBe(true);
    expect(farm.segments).toHaveLength(4);
    expect(farm.segments[3]).toEqual({ from: { x: 2, y: 6 }, to: { x: 1, y: 1 } });
    for (const segment of farm.segments) expect(Object.isFrozen(segment)).toBe(true);

    // A group with shared orders replaces the route's own orders; null group color falls back
    // to the transport color.
    const rail = lines.find((line) => line.routeId === 12)!;
    expect(rail.color).toBe(NETWORK_OVERLAY_STYLE.routeColors.train);
    expect(rail.points.map((point) => point.orderId)).toEqual([201, 202]);
    expect(rail.points.map((point) => point.tile)).toEqual([
      { x: 3, y: 1 },
      { x: 3, y: 5 },
    ]);
    expect(rail.segments).toHaveLength(1);

    // Empty name falls back; two identical stop tiles make no segment.
    const boat = lines.find((line) => line.routeId === 13)!;
    expect(boat.name).toBe('Route 13');
    expect(boat.color).toBe(NETWORK_OVERLAY_STYLE.routeColors.boat);
    expect(boat.points).toHaveLength(2);
    expect(boat.closed).toBe(true);
    expect(boat.segments).toHaveLength(0);

    // A two-stop route closes the loop, but the out-and-back leg is drawn once.
    const plane = lines.find((line) => line.routeId === 14)!;
    expect(plane.color).toBe(NETWORK_OVERLAY_STYLE.routeColors.plane);
    expect(plane.segments).toHaveLength(1);
    expect(plane.segments[0]).toEqual({ from: { x: 6, y: 2 }, to: { x: 6, y: 4 } });

    // Out-of-bounds orders are skipped; a one-stop route is not closed and has no segments.
    const offMap = lines.find((line) => line.routeId === 15)!;
    expect(offMap.points.map((point) => point.orderId)).toEqual([602]);
    expect(offMap.closed).toBe(false);
    expect(offMap.segments).toHaveLength(0);

    expect(
      JSON.stringify({
        routes: sim.state.routes,
        groups: sim.state.groups,
        stations: sim.state.stations,
        heights: sim.state.heights,
        roads: sim.state.roads,
      }),
    ).toBe(before);

    const empty = makeSim();
    expect(collectRouteLines(empty)).toEqual([]);
  });

  test('collects flow lines from a tracker, a snapshot or an edge list with congestion hints', () => {
    const { sim, flow } = flowWorld();
    const snapshotBefore = JSON.parse(JSON.stringify(flow.snapshot()));
    const simBefore = JSON.stringify({ heights: sim.state.heights, roads: sim.state.roads });

    const lines = collectFlowLines(sim, flow);
    expect(Object.isFrozen(lines)).toBe(true);
    expect(lines).toHaveLength(4);
    for (const line of lines) expect(Object.isFrozen(line)).toBe(true);

    // Sorted by directed edge index: free, free reverse, jammed, busy.
    expect(lines.map((line) => [line.from.x, line.from.y, line.to.x, line.to.y])).toEqual([
      [1, 1, 2, 1],
      [2, 1, 1, 1],
      [3, 1, 4, 1],
      [5, 1, 6, 1],
    ]);
    expect(lines.map((line) => line.hint)).toEqual(['free', 'free', 'jammed', 'busy']);
    expect(lines.map((line) => line.count)).toEqual([1, 1, 4, 2]);
    expect(lines.map((line) => line.capacity)).toEqual([
      FLOW_RULES.edgeCapacityPerTick,
      FLOW_RULES.edgeCapacityPerTick,
      FLOW_RULES.edgeCapacityPerTick,
      FLOW_RULES.edgeCapacityPerTick,
    ]);
    expect(lines.map((line) => line.congestion)).toEqual([0.25, 0.25, 1, 0.5]);
    expect(lines[0]!.id).toBe('flow:1,1>2,1');
    expect(lines[0]!.fromIndex).toBe(idx(1, 1));
    expect(lines[0]!.toIndex).toBe(idx(2, 1));
    expect(lines[0]!.direction).toBeNull();

    const freeWidth = lines[0]!.width;
    const busyWidth = lines[3]!.width;
    const jammedWidth = lines[2]!.width;
    expect(freeWidth).toBeGreaterThanOrEqual(NETWORK_OVERLAY_STYLE.flowMinWidth);
    expect(busyWidth).toBeGreaterThan(freeWidth);
    expect(jammedWidth).toBeGreaterThan(busyWidth);
    expect(jammedWidth).toBeCloseTo(NETWORK_OVERLAY_STYLE.flowMaxWidth, 6);
    expect(lines[0]!.color).toBe(NETWORK_OVERLAY_STYLE.flowColors.free);
    expect(lines[2]!.color).toBe(NETWORK_OVERLAY_STYLE.flowColors.jammed);
    expect(lines[3]!.color).toBe(NETWORK_OVERLAY_STYLE.flowColors.busy);

    // A snapshot, its edge list and a fresh snapshot give the same result.
    const snapshot = flow.snapshot();
    expect(collectFlowLines(sim, snapshot)).toEqual(lines);
    expect(collectFlowLines(sim, snapshot.edges)).toEqual(lines);
    expect(flow.snapshot()).toEqual(snapshotBefore);
    expect(JSON.stringify({ heights: sim.state.heights, roads: sim.state.roads })).toBe(simBefore);

    // Index-only edges derive their tiles; missing hint and congestion fall back to count rules.
    const raw = [
      {
        fromIndex: idx(1, 1),
        toIndex: idx(2, 1),
        from: null,
        to: null,
        direction: 'east',
        count: 2,
        capacity: 4,
        congestion: Number.NaN,
        hint: 'unknown',
      } as unknown as FlowEdgeData,
    ];
    const derived = collectFlowLines(sim, raw);
    expect(derived).toHaveLength(1);
    expect(derived[0]!.from).toEqual({ x: 1, y: 1 });
    expect(derived[0]!.to).toEqual({ x: 2, y: 1 });
    expect(derived[0]!.hint).toBe('busy');
    expect(derived[0]!.congestion).toBeCloseTo(0.5, 6);
    expect(derived[0]!.direction).toBe('east');

    // Zero-count, self-loop and duplicate directed edges are skipped.
    const messy: FlowEdgeData[] = [
      ...raw,
      {
        fromIndex: idx(1, 1),
        toIndex: idx(2, 1),
        from: null,
        to: null,
        direction: 'east',
        count: 5,
        capacity: 4,
        congestion: 1,
        hint: 'jammed',
      },
      {
        fromIndex: idx(2, 2),
        toIndex: idx(2, 2),
        from: null,
        to: null,
        direction: null,
        count: 1,
        capacity: 4,
        congestion: 0.25,
        hint: 'free',
      },
      {
        fromIndex: idx(1, 1),
        toIndex: idx(2, 1),
        from: { x: 1, y: 1 },
        to: { x: 2, y: 1 },
        direction: null,
        count: 0,
        capacity: 4,
        congestion: 0,
        hint: 'free',
      },
    ];
    expect(collectFlowLines(sim, messy)).toEqual(derived);

    expect(collectFlowLines(sim, null)).toEqual([]);
    expect(collectFlowLines(sim, undefined)).toEqual([]);
    expect(collectFlowLines(sim, [])).toEqual([]);
  });

  test('collects catchment areas from stops and roads without changing simulation data', () => {
    const sim = catchmentWorld();
    const before = JSON.stringify({
      stations: sim.state.stations,
      roads: sim.state.roads,
      heights: sim.state.heights,
    });

    const areas = collectCatchmentAreas(sim);
    expect(Object.isFrozen(areas)).toBe(true);
    expect(areas).toHaveLength(2);
    for (const area of areas) {
      expect(Object.isFrozen(area)).toBe(true);
      expect(Object.isFrozen(area.tiles)).toBe(true);
      for (const tile of area.tiles) expect(Object.isFrozen(tile)).toBe(true);
    }

    const connected = areas.find((area) => area.stopId === 101)!;
    expect(connected.id).toBe('catchment:101');
    expect(connected.name).toBe('Truck stop (2,2)');
    expect(connected.kind).toBe('truck_stop');
    expect(connected.radius).toBe(4);
    expect(connected.roadReach).toBe(8);
    expect(connected.roadConnected).toBe(true);
    expect(connected.color).toBe(NETWORK_OVERLAY_STYLE.catchmentColors.truck_stop);
    const tileAt = (area: typeof connected, x: number, y: number) =>
      area.tiles.find((tile) => tile.x === x && tile.y === y);
    // Stop tile at distance 0, access road tiles via the road walk.
    expect(tileAt(connected, 2, 2)).toEqual({ x: 2, y: 2, distance: 0, via: 'stop' });
    expect(tileAt(connected, 3, 2)).toEqual({ x: 3, y: 2, distance: 1, via: 'road' });
    expect(tileAt(connected, 4, 2)).toEqual({ x: 4, y: 2, distance: 2, via: 'road' });
    // Local radius tiles stay in bounds and are unique.
    expect(tileAt(connected, 2, 5)).toEqual({ x: 2, y: 5, distance: 3, via: 'radius' });
    expect(tileAt(connected, 2, 6)).toEqual({ x: 2, y: 6, distance: 4, via: 'radius' });
    expect(tileAt(connected, 0, 2)).toEqual({ x: 0, y: 2, distance: 2, via: 'radius' });
    expect(tileAt(connected, 2, 7)).toBeUndefined();
    expect(new Set(connected.tiles.map((tile) => `${tile.x},${tile.y}`)).size).toBe(
      connected.tiles.length,
    );
    for (const tile of connected.tiles) {
      expect(tile.x).toBeGreaterThanOrEqual(0);
      expect(tile.y).toBeGreaterThanOrEqual(0);
      expect(tile.x).toBeLessThan(SIZE);
      expect(tile.y).toBeLessThan(SIZE);
    }

    // A stop with no access road gets local radius coverage only.
    const localOnly = areas.find((area) => area.stopId === 102)!;
    expect(localOnly.roadConnected).toBe(false);
    expect(localOnly.tiles.some((tile) => tile.via === 'road')).toBe(false);
    expect(tileAt(localOnly, 6, 6)).toEqual({ x: 6, y: 6, distance: 0, via: 'stop' });
    expect(tileAt(localOnly, 6, 5)).toEqual({ x: 6, y: 5, distance: 1, via: 'radius' });

    // Adding the road in front of the stop opens its road coverage, and the state changed.
    sim.state.roads[idx(6, 5)] = true;
    expect(
      JSON.stringify({
        stations: sim.state.stations,
        roads: sim.state.roads,
        heights: sim.state.heights,
      }),
    ).not.toBe(before);
    const reopened = collectCatchmentAreas(sim).find((area) => area.stopId === 102)!;
    expect(reopened.roadConnected).toBe(true);
    expect(tileAt(reopened, 6, 5)).toEqual({ x: 6, y: 5, distance: 1, via: 'road' });

    // Removing the road restores the original coverage and leaves the input unchanged.
    sim.state.roads[idx(6, 5)] = false;
    expect(collectCatchmentAreas(sim)).toEqual(areas);
    expect(
      JSON.stringify({
        stations: sim.state.stations,
        roads: sim.state.roads,
        heights: sim.state.heights,
      }),
    ).toBe(before);

    const empty = makeSim();
    expect(collectCatchmentAreas(empty)).toEqual([]);
    empty.state.roads = [];
    empty.state.stations = [makeStation(1, { x: 1, y: 1 }, 0)];
    expect(collectCatchmentAreas(empty)).toEqual([]);
  });

  test('createNetworkOverlayGroup draws route, flow and catchment meshes', () => {
    const sim = catchmentWorld();
    // Two-stop route on row y = 1; group color gives the line its color.
    sim.state.groups = [makeGroup(10, 'Grain chain', { routeIds: [11], color: 0x123456 })];
    sim.state.routes = [
      makeRoute(
        11,
        'Farm line',
        'truck',
        [makeOrder(1, 101, { x: 1, y: 1 }), makeOrder(2, 102, { x: 5, y: 1 })],
        { groupId: 10 },
      ),
    ];
    const { flow } = flowWorld();
    const scene = { mapSize: sim.state.mapSize, heights: sim.state.heights };
    const data = collectNetworkOverlays(sim, flow);
    expect(data.counts.routes).toBe(1);
    expect(data.counts.routePoints).toBe(2);
    expect(data.counts.routeSegments).toBe(1);
    expect(data.counts.flowEdges).toBe(4);
    expect(data.counts.flowTrips).toBe(8);
    expect(data.counts.catchmentStops).toBe(2);
    expect(data.counts.catchmentTiles).toBe(data.catchment[0]!.tiles.length + data.catchment[1]!.tiles.length);
    expect(Object.isFrozen(data)).toBe(true);
    expect(Object.isFrozen(data.counts)).toBe(true);

    const group = createNetworkOverlayGroup(data, scene);
    expect(group.name).toBe('network-overlay');
    expect(group.userData).toEqual({ ...data.counts });
    expect(group.children.map((child) => child.name)).toEqual([
      OVERLAY_GROUP_NAMES.routes,
      OVERLAY_GROUP_NAMES.flow,
      OVERLAY_GROUP_NAMES.catchment,
    ]);

    // --- Route mesh ---
    const routeGroup = group.getObjectByName(OVERLAY_GROUP_NAMES.routes) as THREE.Group;
    const routeMesh = meshNamed(routeGroup, 'overlay-route-11')!;
    expect(routeMesh).toBeDefined();
    expect(routeMesh.userData).toEqual({
      overlay: 'routes',
      routeId: 11,
      color: 0x123456,
      points: 2,
      segments: 1,
    });
    expectCloseColor(materialOf(routeMesh).color, 0x123456);
    expect(materialOf(routeMesh).transparent).toBe(true);
    expect(materialOf(routeMesh).opacity).toBe(NETWORK_OVERLAY_STYLE.routeOpacity);
    expect(materialOf(routeMesh).depthWrite).toBe(false);
    const routePositions = positionsOf(routeMesh);
    expect(routePositions.count).toBeGreaterThan(0);
    expect(routePositions.count % 3).toBe(0);
    for (let i = 0; i < routePositions.count; i++) {
      expect(routePositions.getY(i)).toBeCloseTo(FLAT_GROUND + LIFT, 5);
    }
    // Ribbon width spans the route line perpendicular to the segment.
    const routeHalfWidth = NETWORK_OVERLAY_STYLE.routeWidth / 2;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < routePositions.count; i++) {
      minZ = Math.min(minZ, routePositions.getZ(i));
      maxZ = Math.max(maxZ, routePositions.getZ(i));
    }
    const routeZ = tileCenterZ(1, SIZE);
    expect(minZ).toBeCloseTo(routeZ - routeHalfWidth, 5);
    expect(maxZ).toBeCloseTo(routeZ + routeHalfWidth, 5);
    // The ribbon runs from the first stop center to the last stop center.
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < routePositions.count; i++) {
      minX = Math.min(minX, routePositions.getX(i));
      maxX = Math.max(maxX, routePositions.getX(i));
    }
    expect(minX).toBeCloseTo(tileCenterX(1, SIZE), 5);
    expect(maxX).toBeCloseTo(tileCenterX(5, SIZE), 5);

    // Route lines follow terrain: a hill in the middle lifts the line.
    sim.state.heights[idx(3, 1)] = 4;
    const hillyScene = { mapSize: SIZE, heights: sim.state.heights };
    const hilly = createNetworkOverlayGroup(collectNetworkOverlays(sim, flow), hillyScene);
    const hillyMesh = meshNamed(hilly, 'overlay-route-11')!;
    const hillyPositions = positionsOf(hillyMesh);
    let peakY = -Infinity;
    let lowY = Infinity;
    for (let i = 0; i < hillyPositions.count; i++) {
      peakY = Math.max(peakY, hillyPositions.getY(i));
      lowY = Math.min(lowY, hillyPositions.getY(i));
    }
    expect(peakY).toBeCloseTo(tileTopY(4) + LIFT, 5);
    expect(lowY).toBeCloseTo(FLAT_GROUND + LIFT, 5);
    sim.state.heights[idx(3, 1)] = FLAT_HEIGHT;

    // --- Flow mesh ---
    const flowGroup = group.getObjectByName(OVERLAY_GROUP_NAMES.flow) as THREE.Group;
    const flowMesh = meshNamed(flowGroup, 'overlay-flow-lines')!;
    expect(flowMesh).toBeDefined();
    expect(materialOf(flowMesh).vertexColors).toBe(true);
    expect(materialOf(flowMesh).transparent).toBe(true);
    expect(materialOf(flowMesh).opacity).toBe(NETWORK_OVERLAY_STYLE.flowOpacity);
    expect(materialOf(flowMesh).depthWrite).toBe(false);
    const flowPositions = positionsOf(flowMesh);
    const flowColors = colorsOf(flowMesh);
    expect(flowPositions.count).toBe(data.flow.length * 6);
    expect(flowColors.count).toBe(flowPositions.count);
    expect(flowMesh.userData).toEqual({
      overlay: 'flow',
      edges: 4,
      hints: { free: 2, busy: 1, jammed: 1 },
    });
    // Lines are sorted: free, free reverse, jammed, busy.
    for (let i = 0; i < 6; i++) {
      expectVertexColor(flowColors, i, NETWORK_OVERLAY_STYLE.flowColors.free);
      expectVertexColor(flowColors, 12 + i, NETWORK_OVERLAY_STYLE.flowColors.jammed);
      expectVertexColor(flowColors, 18 + i, NETWORK_OVERLAY_STYLE.flowColors.busy);
    }
    // Opposite directions on the same tile pair sit on opposite sides of the tile center line.
    const rowZ = tileCenterZ(1, SIZE);
    expect(meanZ(flowPositions, 0, 6)).toBeCloseTo(rowZ + NETWORK_OVERLAY_STYLE.flowPairOffset, 5);
    expect(meanZ(flowPositions, 6, 6)).toBeCloseTo(rowZ - NETWORK_OVERLAY_STYLE.flowPairOffset, 5);
    // The jammed edge has no reverse pair, so it is centred and at full width.
    let jammedMinZ = Infinity;
    let jammedMaxZ = -Infinity;
    for (let i = 12; i < 18; i++) {
      jammedMinZ = Math.min(jammedMinZ, flowPositions.getZ(i));
      jammedMaxZ = Math.max(jammedMaxZ, flowPositions.getZ(i));
      expect(flowPositions.getY(i)).toBeCloseTo(FLAT_GROUND + LIFT, 5);
      expect(flowPositions.getX(i)).toBeGreaterThanOrEqual(tileCenterX(3, SIZE));
      expect(flowPositions.getX(i)).toBeLessThanOrEqual(tileCenterX(4, SIZE));
    }
    expect(jammedMinZ).toBeCloseTo(rowZ - NETWORK_OVERLAY_STYLE.flowMaxWidth / 2, 5);
    expect(jammedMaxZ).toBeCloseTo(rowZ + NETWORK_OVERLAY_STYLE.flowMaxWidth / 2, 5);

    // --- Catchment meshes ---
    const catchmentGroup = group.getObjectByName(OVERLAY_GROUP_NAMES.catchment) as THREE.Group;
    expect(catchmentGroup.children.map((child) => child.name)).toEqual([
      'overlay-catchment-101',
      'overlay-catchment-102',
    ]);
    const connectedArea = data.catchment[0]!;
    const catchmentMesh = meshNamed(catchmentGroup, 'overlay-catchment-101')!;
    expect(catchmentMesh).toBeDefined();
    expect(materialOf(catchmentMesh).vertexColors).toBe(true);
    expect(materialOf(catchmentMesh).transparent).toBe(true);
    expect(materialOf(catchmentMesh).opacity).toBe(NETWORK_OVERLAY_STYLE.catchmentOpacity);
    expect(materialOf(catchmentMesh).depthWrite).toBe(false);
    expect(catchmentMesh.userData).toEqual({
      overlay: 'catchment',
      stopId: 101,
      kind: 'truck_stop',
      color: NETWORK_OVERLAY_STYLE.catchmentColors.truck_stop,
      tiles: connectedArea.tiles.length,
      radius: 4,
      roadReach: 8,
      roadConnected: true,
    });
    const catchmentPositions = positionsOf(catchmentMesh);
    const catchmentColors = colorsOf(catchmentMesh);
    expect(catchmentPositions.count).toBe(connectedArea.tiles.length * 6);
    expect(catchmentColors.count).toBe(catchmentPositions.count);
    for (let i = 0; i < catchmentPositions.count; i++) {
      expect(catchmentPositions.getY(i)).toBeCloseTo(FLAT_GROUND + LIFT, 5);
      expect(Number.isFinite(catchmentColors.getX(i))).toBe(true);
      expect(catchmentColors.getX(i)).toBeGreaterThanOrEqual(0);
      expect(catchmentColors.getX(i)).toBeLessThanOrEqual(1);
      expect(catchmentColors.getY(i)).toBeGreaterThanOrEqual(0);
      expect(catchmentColors.getY(i)).toBeLessThanOrEqual(1);
      expect(catchmentColors.getZ(i)).toBeGreaterThanOrEqual(0);
      expect(catchmentColors.getZ(i)).toBeLessThanOrEqual(1);
    }
    // Tile quads sit around their tile center and stay inside the tile.
    const half = 0.5 - NETWORK_OVERLAY_STYLE.catchmentInset;
    const firstTile = connectedArea.tiles[0]!;
    const tileX = tileCenterX(firstTile.x, SIZE);
    const tileZ = tileCenterZ(firstTile.y, SIZE);
    for (let i = 0; i < 6; i++) {
      expect(Math.abs(catchmentPositions.getX(i) - tileX)).toBeCloseTo(half, 5);
      expect(Math.abs(catchmentPositions.getZ(i) - tileZ)).toBeCloseTo(half, 5);
    }

    // Disposal frees every geometry and material and empties the group.
    const tracked = [routeMesh, flowMesh, catchmentMesh, meshNamed(catchmentGroup, 'overlay-catchment-102')!].map(
      (mesh) => ({ mesh, probe: trackMeshDisposal(mesh) }),
    );
    disposeNetworkOverlay(group);
    expect(group.children).toHaveLength(0);
    for (const { mesh, probe } of tracked) {
      expect(probe.geometry).toBe(true);
      expect(probe.material).toBe(true);
      expect(mesh.parent).toBeNull();
    }
  });

  test('layer toggles master visibility, kinds and map modes', () => {
    const sim = catchmentWorld();
    const { flow } = flowWorld();
    const layer = createNetworkOverlayLayer();
    expect(layer).toBeInstanceOf(NetworkOverlayLayer);
    expect(layer.visible).toBe(true);
    expect(layer.data).toBeNull();
    expect(layer.group.name).toBe('network-overlay');
    expect(layer.group.visible).toBe(true);
    expect(layer.group.children.map((child) => child.name)).toEqual([
      OVERLAY_GROUP_NAMES.routes,
      OVERLAY_GROUP_NAMES.flow,
      OVERLAY_GROUP_NAMES.catchment,
    ]);
    for (const kind of OVERLAY_KINDS) {
      expect(layer.isKindVisible(kind)).toBe(true);
      expect(layer.kindGroup(kind).name).toBe(OVERLAY_GROUP_NAMES[kind]);
      expect(layer.kindGroup(kind).visible).toBe(true);
    }
    expect(layer.kinds).toEqual({ routes: true, flow: true, catchment: true });
    expect(Object.isFrozen(layer.kinds)).toBe(true);

    const data = layer.update(sim, flow);
    expect(data).toEqual(collectNetworkOverlays(sim, flow));
    expect(layer.data).toEqual(data);
    expect(layer.kindGroup('catchment').children.length).toBe(2);
    expect(layer.kindGroup('flow').children.length).toBe(1);
    expect(layer.group.userData).toEqual({ ...data.counts });

    // Master toggle hides everything and restores the previous kind states.
    layer.setKindVisible('flow', false);
    expect(layer.isKindVisible('flow')).toBe(false);
    expect(layer.kindGroup('flow').visible).toBe(false);
    expect(layer.kindGroup('routes').visible).toBe(true);
    expect(layer.kindGroup('catchment').visible).toBe(true);
    expect(layer.group.visible).toBe(true);

    expect(layer.toggle()).toBe(false);
    expect(layer.visible).toBe(false);
    expect(layer.group.visible).toBe(false);
    for (const kind of OVERLAY_KINDS) expect(layer.kindGroup(kind).visible).toBe(false);
    // The master toggle keeps per-kind state while hidden.
    expect(layer.toggle()).toBe(true);
    expect(layer.group.visible).toBe(true);
    expect(layer.kindGroup('routes').visible).toBe(true);
    expect(layer.kindGroup('flow').visible).toBe(false);
    expect(layer.kindGroup('catchment').visible).toBe(true);

    // Per-kind toggles switch one overlay at a time.
    expect(layer.toggleKind('routes')).toBe(false);
    expect(layer.kindGroup('routes').visible).toBe(false);
    expect(layer.toggleKind('routes')).toBe(true);
    expect(layer.kindGroup('routes').visible).toBe(true);
    layer.setKindVisible('flow', true);
    expect(layer.kindGroup('flow').visible).toBe(true);

    // A copy of the kind flags cannot change the layer.
    const copy = { ...layer.kinds };
    copy.routes = false;
    expect(layer.isKindVisible('routes')).toBe(true);
    expect(layer.kinds.routes).toBe(true);

    // Map modes show one kind alone, all or none without changing the master toggle.
    expect(OVERLAY_MODES).toEqual(['all', 'routes', 'flow', 'catchment', 'none']);
    for (const kind of OVERLAY_KINDS) {
      layer.setMode(kind);
      for (const other of OVERLAY_KINDS) {
        expect(layer.isKindVisible(other)).toBe(other === kind);
        expect(layer.kindGroup(other).visible).toBe(other === kind);
      }
      expect(layer.group.visible).toBe(true);
    }
    layer.setMode('none');
    for (const kind of OVERLAY_KINDS) {
      expect(layer.isKindVisible(kind)).toBe(false);
      expect(layer.kindGroup(kind).visible).toBe(false);
    }
    layer.setMode('all');
    for (const kind of OVERLAY_KINDS) {
      expect(layer.isKindVisible(kind)).toBe(true);
      expect(layer.kindGroup(kind).visible).toBe(true);
    }
    layer.setVisible(false);
    layer.setMode('flow');
    expect(layer.group.visible).toBe(false);
    expect(layer.kindGroup('flow').visible).toBe(false);
    layer.setVisible(true);
    expect(layer.kindGroup('flow').visible).toBe(true);
    expect(layer.kindGroup('routes').visible).toBe(false);
    layer.setMode('all');

    // Unknown kind and mode names are ignored.
    expect(isOverlayKind('routes')).toBe(true);
    expect(isOverlayKind('traffic')).toBe(false);
    layer.setKindVisible('traffic' as OverlayKind, false);
    layer.setMode('traffic' as OverlayMode);
    expect(layer.toggleKind('traffic' as OverlayKind)).toBe(false);
    for (const kind of OVERLAY_KINDS) expect(layer.isKindVisible(kind)).toBe(true);

    // Constructor options set the starting visibility.
    const hiddenOptions: NetworkOverlayLayerOptions = { visible: false, kinds: { flow: false } };
    const hidden = createNetworkOverlayLayer(hiddenOptions);
    expect(hidden.visible).toBe(false);
    expect(hidden.group.visible).toBe(false);
    expect(hidden.isKindVisible('routes')).toBe(true);
    expect(hidden.isKindVisible('flow')).toBe(false);
    expect(hidden.isKindVisible('catchment')).toBe(true);
    hidden.setVisible(true);
    expect(hidden.group.visible).toBe(true);
    expect(hidden.kindGroup('routes').visible).toBe(true);
    expect(hidden.kindGroup('flow').visible).toBe(false);
    expect(hidden.kindGroup('catchment').visible).toBe(true);
  });

  test('layer rebuilds only when data changes and disposes meshes cleanly', () => {
    const sim = catchmentWorld();
    sim.state.routes = [
      makeRoute(11, 'Farm line', 'truck', [
        makeOrder(1, 101, { x: 1, y: 1 }),
        makeOrder(2, 102, { x: 5, y: 1 }),
      ]),
    ];
    const { flow } = flowWorld();
    const layer = createNetworkOverlayLayer();

    const first = layer.update(sim, flow);
    const routeMesh = layer.kindGroup('routes').children[0] as THREE.Mesh;
    const flowMesh = layer.kindGroup('flow').children[0] as THREE.Mesh;
    const catchmentMesh = layer.kindGroup('catchment').children[0] as THREE.Mesh;
    expect(routeMesh.name).toBe('overlay-route-11');
    expect(flowMesh.name).toBe('overlay-flow-lines');
    expect(catchmentMesh.name).toBe('overlay-catchment-101');

    // Same data and terrain: no rebuild, the same mesh objects stay in the group.
    const sameData = layer.update(sim, flow.snapshot());
    expect(sameData).toEqual(first);
    expect(layer.kindGroup('routes').children[0]).toBe(routeMesh);
    expect(layer.kindGroup('flow').children[0]).toBe(flowMesh);
    expect(layer.kindGroup('catchment').children[0]).toBe(catchmentMesh);
    expect(layer.data).toEqual(first);

    // A new stop changes catchment data: meshes are rebuilt and the old ones disposed.
    const probes = [routeMesh, flowMesh, catchmentMesh].map((mesh) => trackMeshDisposal(mesh));
    sim.state.stations = [...sim.state.stations, makeStation(103, { x: 6, y: 2 }, 0)];
    const changed = layer.update(sim, flow);
    expect(changed.catchment).toHaveLength(3);
    expect(changed.counts.catchmentStops).toBe(3);
    for (const probe of probes) {
      expect(probe.geometry).toBe(true);
      expect(probe.material).toBe(true);
    }
    expect(layer.kindGroup('catchment').children).toHaveLength(3);
    const newRouteMesh = layer.kindGroup('routes').children[0] as THREE.Mesh;
    const newFlowMesh = layer.kindGroup('flow').children[0] as THREE.Mesh;
    expect(newRouteMesh).not.toBe(routeMesh);
    expect(newFlowMesh).not.toBe(flowMesh);
    expect(layer.group.userData).toEqual({ ...changed.counts });

    // Flow data change alone replaces the flow mesh and narrows the line when traffic drops.
    const flowPositionsBefore = positionsOf(newFlowMesh);
    let minZBefore = Infinity;
    let maxZBefore = -Infinity;
    for (let i = 0; i < flowPositionsBefore.count; i++) {
      minZBefore = Math.min(minZBefore, flowPositionsBefore.getZ(i));
      maxZBefore = Math.max(maxZBefore, flowPositionsBefore.getZ(i));
    }
    const lightFlow = createFlowTracker({ mapSize: SIZE });
    lightFlow.recordEdgeTrip(idx(5, 1), idx(6, 1));
    const flowProbe = trackMeshDisposal(newFlowMesh);
    layer.update(sim, lightFlow);
    expect(flowProbe.geometry).toBe(true);
    expect(flowProbe.material).toBe(true);
    const lighterFlowMesh = layer.kindGroup('flow').children[0] as THREE.Mesh;
    expect(lighterFlowMesh).not.toBe(newFlowMesh);
    expect(lighterFlowMesh.userData.edges).toBe(1);
    const lighterPositions = positionsOf(lighterFlowMesh);
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < lighterPositions.count; i++) {
      minZ = Math.min(minZ, lighterPositions.getZ(i));
      maxZ = Math.max(maxZ, lighterPositions.getZ(i));
    }
    expect(maxZ - minZ).toBeLessThan(maxZBefore - minZBefore);
    // The route mesh content did not change, but the rebuild batch replaced it too.
    expect(layer.kindGroup('routes').children[0]).not.toBe(newRouteMesh);

    // Terrain height change lifts the route ribbon.
    sim.state.heights[idx(3, 1)] = 4;
    layer.update(sim, lightFlow);
    const liftedMesh = layer.kindGroup('routes').children[0] as THREE.Mesh;
    const liftedPositions = positionsOf(liftedMesh);
    let peak = -Infinity;
    for (let i = 0; i < liftedPositions.count; i++) peak = Math.max(peak, liftedPositions.getY(i));
    expect(peak).toBeCloseTo(tileTopY(4) + LIFT, 5);

    // Signature is deterministic and changes with the data.
    const scene = { mapSize: sim.state.mapSize, heights: sim.state.heights };
    const dataNow = collectNetworkOverlays(sim, lightFlow);
    expect(networkOverlaySignature(dataNow, scene)).toBe(networkOverlaySignature(dataNow, scene));
    expect(networkOverlaySignature(dataNow, scene)).not.toBe(
      networkOverlaySignature(dataNow, { mapSize: SIZE, heights: new Array<number>(SIZE * SIZE).fill(1) }),
    );

    // Reading the sim through the layer never changes the simulation state.
    const stateBeforeUpdate = JSON.stringify({
      routes: sim.state.routes,
      groups: sim.state.groups,
      stations: sim.state.stations,
      roads: sim.state.roads,
      heights: sim.state.heights,
    });
    layer.update(sim, flow);
    expect(
      JSON.stringify({
        routes: sim.state.routes,
        groups: sim.state.groups,
        stations: sim.state.stations,
        roads: sim.state.roads,
        heights: sim.state.heights,
      }),
    ).toBe(stateBeforeUpdate);

    // Dispose frees the current meshes; the layer can still update again afterwards.
    const liveRoute = layer.kindGroup('routes').children[0] as THREE.Mesh;
    const liveFlow = layer.kindGroup('flow').children[0] as THREE.Mesh;
    const liveCatchment = layer.kindGroup('catchment').children[0] as THREE.Mesh;
    const liveProbes = [liveRoute, liveFlow, liveCatchment].map((mesh) => trackMeshDisposal(mesh));
    layer.dispose();
    for (const probe of liveProbes) {
      expect(probe.geometry).toBe(true);
      expect(probe.material).toBe(true);
    }
    expect(layer.data).toBeNull();
    expect(layer.group.userData).toEqual({});
    for (const kind of OVERLAY_KINDS) expect(layer.kindGroup(kind).children).toHaveLength(0);
    const again = layer.update(sim, flow);
    expect(layer.data).toEqual(again);
    expect(layer.kindGroup('routes').children).toHaveLength(1);
    expect(layer.kindGroup('flow').children).toHaveLength(1);
    expect(layer.kindGroup('catchment').children).toHaveLength(3);

    // Visibility state survives updates.
    layer.setKindVisible('flow', false);
    layer.update(sim, lightFlow);
    expect(layer.kindGroup('flow').visible).toBe(false);
    expect(layer.kindGroup('routes').visible).toBe(true);
  });
});
