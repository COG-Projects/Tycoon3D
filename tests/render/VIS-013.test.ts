import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { yawForOrientation, type Orientation } from '../../src/data/orientation';
import { tileCenterX, tileCenterZ, tileTopY } from '../../src/render/coords';
import {
  bayLaneWidth,
  baySlotOffset,
  bayStatusColor,
  createDepotTerminalMesh,
  createDepotTerminalMeshes,
  DEPOT_TERMINAL_STYLE,
  DepotTerminalLayer,
  disposeDepotTerminalMeshes,
  getDepotTerminalSignature,
  normalizeDepotBays,
  readDepotTerminalViews,
  serviceIndicatorColor,
  TERMINAL_KIND_COLORS,
  type DepotTerminalState,
  type DepotTerminalView,
} from '../../src/render/models/structures/depotTerminal';
import { placeStop } from '../../src/sim/roads/stops';
import type { GameState } from '../../src/sim/types';

const SIZE = 9;

interface MapOptions {
  heights?: ReadonlyArray<readonly [number, number, number]>;
  roads?: ReadonlyArray<readonly [number, number]>;
}

function makeState(options: MapOptions = {}): GameState {
  const heights = new Array<number>(SIZE * SIZE).fill(1);
  const roads = new Array<boolean>(SIZE * SIZE).fill(false);
  for (const [x, y, height] of options.heights ?? []) heights[y * SIZE + x] = height;
  for (const [x, y] of options.roads ?? []) roads[y * SIZE + x] = true;
  return {
    mapSize: SIZE,
    heights,
    roads,
    money: 100_000,
    buildSpend: 0,
    nextId: 100,
    industries: [],
    towns: [],
    depots: [],
    stations: [],
    stopBays: undefined,
    stopQueues: undefined,
  } as unknown as GameState;
}

function makeView(overrides: Partial<DepotTerminalView> = {}): DepotTerminalView {
  return Object.freeze({
    id: 1,
    kind: 'truck_stop',
    tile: Object.freeze({ x: 2, y: 2 }),
    orientation: 0,
    bays: 1,
    entry: Object.freeze({ x: 2, y: 1 }),
    serviceState: 'idle',
    bayStates: Object.freeze(['free' as const]),
    waitingCount: 0,
    ...overrides,
  });
}

function colorOf(mesh: THREE.Mesh): number {
  return (mesh.material as THREE.MeshLambertMaterial | THREE.MeshBasicMaterial).color.getHex();
}

function named(root: THREE.Object3D, prefix: string): THREE.Object3D[] {
  const found: THREE.Object3D[] = [];
  root.traverse((obj) => {
    if (obj.name === prefix || obj.name.startsWith(`${prefix}-`)) found.push(obj);
  });
  return found;
}

describe('VIS-013 bay math helpers', () => {
  test('normalizes bay counts to 1-4 and lays out lanes centred across the service side', () => {
    expect(normalizeDepotBays(1)).toBe(1);
    expect(normalizeDepotBays(4)).toBe(4);
    expect(normalizeDepotBays(0)).toBe(1);
    expect(normalizeDepotBays(-2)).toBe(1);
    expect(normalizeDepotBays(9)).toBe(4);
    expect(normalizeDepotBays(2.9)).toBe(2);
    expect(normalizeDepotBays(Number.NaN)).toBe(1);
    expect(normalizeDepotBays('3' as never)).toBe(1);

    // A single bay sits in the centre.
    expect(baySlotOffset(0, 1)).toBeCloseTo(0, 10);
    // Two bays mirror around the centre and stay ordered.
    expect(baySlotOffset(0, 2)).toBeLessThan(0);
    expect(baySlotOffset(1, 2)).toBeGreaterThan(0);
    expect(baySlotOffset(0, 2)).toBeCloseTo(-baySlotOffset(1, 2), 10);
    // Bay count clamps out-of-range values and index clamps into the lane list.
    expect(baySlotOffset(5, 2)).toBeCloseTo(baySlotOffset(1, 2), 10);
    expect(baySlotOffset(-3, 2)).toBeCloseTo(baySlotOffset(0, 2), 10);
    expect(baySlotOffset(0, 9)).toBeCloseTo(baySlotOffset(0, 4), 10);

    for (let bays = 1; bays <= 4; bays++) {
      const offsets = Array.from({ length: bays }, (_, i) => baySlotOffset(i, bays));
      for (let i = 1; i < offsets.length; i++) {
        expect(offsets[i]).toBeGreaterThan(offsets[i - 1]);
      }
      // Every lane fits inside the service zone and the lanes are centred.
      for (const offset of offsets) {
        expect(Math.abs(offset)).toBeLessThan(DEPOT_TERMINAL_STYLE.bayZoneWidth / 2);
      }
      expect(offsets.reduce((sum, value) => sum + value, 0)).toBeCloseTo(0, 10);
      const width = bayLaneWidth(bays);
      expect(width).toBeGreaterThan(0);
      const spacing = DEPOT_TERMINAL_STYLE.bayZoneWidth / bays;
      expect(width).toBeLessThan(spacing);
      if (offsets.length > 1) {
        expect(offsets[1] - offsets[0]).toBeCloseTo(spacing, 10);
      }
    }
    // More bays mean narrower lanes.
    expect(bayLaneWidth(4)).toBeLessThan(bayLaneWidth(2));
    expect(bayLaneWidth(2)).toBeLessThanOrEqual(bayLaneWidth(1));
  });

  test('maps bay and service states to distinct colors', () => {
    expect(bayStatusColor('free')).toBe(DEPOT_TERMINAL_STYLE.bayFreeColor);
    expect(bayStatusColor('reserved')).toBe(DEPOT_TERMINAL_STYLE.bayReservedColor);
    expect(bayStatusColor('servicing')).toBe(DEPOT_TERMINAL_STYLE.bayServicingColor);
    expect(new Set([bayStatusColor('free'), bayStatusColor('reserved'), bayStatusColor('servicing')]).size).toBe(3);
    expect(serviceIndicatorColor('idle')).toBe(DEPOT_TERMINAL_STYLE.indicatorIdleColor);
    expect(serviceIndicatorColor('reserved')).toBe(DEPOT_TERMINAL_STYLE.indicatorReservedColor);
    expect(serviceIndicatorColor('servicing')).toBe(DEPOT_TERMINAL_STYLE.indicatorServicingColor);
    expect(serviceIndicatorColor('disconnected')).toBe(DEPOT_TERMINAL_STYLE.indicatorDisconnectedColor);
    expect(new Set(Object.values(TERMINAL_KIND_COLORS)).size).toBe(5);
  });
});

describe('VIS-013 depot and terminal views', () => {
  test('reads depots, truck stops and multi-bay stops with their service state', () => {
    const state = makeState({
      roads: [
        [3, 2],
        [5, 6],
        [4, 1],
      ],
    });
    state.depots = [
      { id: 11, tile: { x: 2, y: 2 }, orientation: 1 }, // entry (3,2) on a road
      { id: 12, tile: { x: 7, y: 7 }, orientation: 0 }, // entry (7,6) off the road network
    ];
    state.stations = [{ id: 21, tile: { x: 5, y: 5 }, orientation: 2, industryId: null, waiting: 0 }];

    // RD-008 multi-bay stops placed through the real placement action.
    const placed = placeStop(state, { kind: 'truck_stop', tile: { x: 4, y: 2 }, orientation: 0, bays: 3 });
    expect(placed.ok).toBe(true);
    const stopId = placed.stop!.id;
    expect(placed.stop!.bays).toBe(3);
    const airport = placeStop(state, { kind: 'airport', tile: { x: 2, y: 6 }, orientation: 0, bays: 2 });
    expect(airport.ok).toBe(true);

    // Queue: bay 0 servicing, bay 1 reserved, one vehicle waiting for a bay.
    state.stopQueues = {
      version: 1,
      nextTicket: 4,
      entries: [
        { vehicleId: 1, stopId, transport: 'truck', ticket: 1, status: 'servicing', bay: 0, arrivedTick: 0 },
        { vehicleId: 2, stopId, transport: 'truck', ticket: 2, status: 'reserved', bay: 1, arrivedTick: 1 },
        { vehicleId: 3, stopId, transport: 'truck', ticket: 3, status: 'waiting', bay: null, arrivedTick: 2 },
      ],
    };

    const views = readDepotTerminalViews(state);
    expect(views.map((view) => [view.id, view.kind, view.bays])).toEqual([
      [11, 'road_depot', 1],
      [12, 'road_depot', 1],
      [21, 'truck_stop', 1],
      [stopId, 'truck_stop', 3],
      [airport.stop!.id, 'airport', 2],
    ]);

    const connectedDepot = views[0]!;
    expect(connectedDepot.orientation).toBe(1);
    expect(connectedDepot.entry).toEqual({ x: 3, y: 2 });
    expect(connectedDepot.serviceState).toBe('idle');
    expect(connectedDepot.bayStates).toEqual(['free']);
    expect(connectedDepot.waitingCount).toBe(0);
    expect(Object.isFrozen(connectedDepot)).toBe(true);

    const disconnectedDepot = views[1]!;
    expect(disconnectedDepot.entry).toEqual({ x: 7, y: 6 });
    expect(disconnectedDepot.serviceState).toBe('disconnected');
    expect(serviceIndicatorColor(disconnectedDepot.serviceState)).toBe(
      DEPOT_TERMINAL_STYLE.indicatorDisconnectedColor,
    );

    const station = views[2]!;
    expect(station.entry).toEqual({ x: 5, y: 6 });
    expect(station.serviceState).toBe('idle');

    const terminal = views[3]!;
    expect(terminal.serviceState).toBe('servicing');
    expect(terminal.bayStates).toEqual(['servicing', 'reserved', 'free']);
    expect(terminal.waitingCount).toBe(1);
    expect(terminal.tile).toEqual({ x: 4, y: 2 });
    expect(terminal.entry).toEqual(placed.stop!.entry);

    const air = views[4]!;
    expect(air.serviceState).toBe('idle');
    expect(air.bays).toBe(2);
    expect(air.bayStates).toEqual(['free', 'free']);

    // A reserved bay without service marks the node as reserved; a waiting queue alone does not.
    state.stopQueues = {
      version: 1,
      nextTicket: 2,
      entries: [
        { vehicleId: 2, stopId, transport: 'truck', ticket: 1, status: 'reserved', bay: 2, arrivedTick: 1 },
      ],
    };
    const reservedView = readDepotTerminalViews(state).find((view) => view.id === stopId)!;
    expect(reservedView.serviceState).toBe('reserved');
    expect(reservedView.bayStates).toEqual(['free', 'free', 'reserved']);

    // A disconnected road stop stays disconnected even when a bay is reserved.
    const offline = makeState();
    const offlineStop = placeStop(offline, {
      kind: 'truck_stop',
      tile: { x: 4, y: 4 },
      orientation: 0,
      bays: 2,
    });
    expect(offlineStop.ok).toBe(true);
    offline.stopQueues = {
      version: 1,
      nextTicket: 2,
      entries: [
        { vehicleId: 1, stopId: offlineStop.stop!.id, transport: 'truck', ticket: 1, status: 'reserved', bay: 1, arrivedTick: 0 },
      ],
    };
    const offlineView = readDepotTerminalViews(offline)[0]!;
    expect(offlineView.serviceState).toBe('disconnected');
    expect(offlineView.bayStates).toEqual(['free', 'reserved']);
  });

  test('ignores malformed or missing state without throwing', () => {
    expect(readDepotTerminalViews({})).toEqual([]);
    expect(readDepotTerminalViews(null as never)).toEqual([]);
    expect(readDepotTerminalViews({ mapSize: 4, depots: [{ id: 1, tile: { x: 1, y: 1 }, orientation: 0 }] }).length).toBe(1);
    expect(
      readDepotTerminalViews({ mapSize: 0, depots: [{ id: 1, tile: { x: 1, y: 1 }, orientation: 2 }] })[0]!.orientation,
    ).toBe(2);
    // Bad bay and orientation values fall back safely.
    const malformed = readDepotTerminalViews({
      mapSize: 4,
      depots: [
        { id: 1, tile: { x: 1, y: 1 }, orientation: 9 as never },
        { id: 1, tile: { x: 2, y: 2 }, orientation: 0 },
        { id: 2, tile: { x: 0, y: 0 }, orientation: 0 },
      ],
      stations: [{ id: 2, tile: { x: 0, y: 0 }, orientation: 0 }],
    });
    expect(malformed.map((view) => view.id)).toEqual([1, 2]);
    expect(malformed[0]!.orientation).toBe(0);
    expect(createDepotTerminalMeshes({})).toBeNull();
    expect(createDepotTerminalMeshes(null as never)).toBeNull();
    expect(createDepotTerminalMeshes({ mapSize: 0, depots: [] })).toBeNull();
  });
});

describe('VIS-013 depot and terminal meshes', () => {
  test('matches bay count and orientation with lanes, arrows and bay markers', () => {
    for (let bays = 1; bays <= 4; bays++) {
      for (const orientation of [0, 1, 2, 3] as Orientation[]) {
        const bayStates = Array.from({ length: bays }, (_, index) =>
          index === 0 ? ('servicing' as const) : index === 1 ? ('reserved' as const) : ('free' as const),
        );
        const view = makeView({
          id: 40 + bays,
          orientation,
          bays,
          bayStates,
          serviceState: bays > 1 ? 'servicing' : 'servicing',
          waitingCount: 2,
        });
        const mesh = createDepotTerminalMesh(view);
        expect(mesh.name).toBe(`depot-terminal-${view.id}`);
        expect(mesh.rotation.y).toBeCloseTo(yawForOrientation(orientation), 10);
        expect(mesh.userData).toMatchObject({
          kind: 'truck_stop',
          id: view.id,
          bays,
          orientation,
          serviceState: 'servicing',
          waitingCount: 2,
        });

        // One bay slot, lane, marker and entry arrow per bay.
        const slots = Array.from({ length: bays }, (_, i) => mesh.getObjectByName(`bay-slot-${i}`));
        expect(slots.every((slot) => slot !== undefined)).toBe(true);
        expect(mesh.getObjectByName(`bay-slot-${bays}`)).toBeUndefined();
        const arrows = named(mesh, 'entry-arrow').filter((obj) => /^entry-arrow-\d+$/.test(obj.name));
        expect(arrows.length).toBe(bays);
        const markers = named(mesh, 'bay-marker').filter((obj) => /^bay-marker-\d+$/.test(obj.name));
        expect(markers.length).toBe(bays);

        for (let i = 0; i < bays; i++) {
          const slot = mesh.getObjectByName(`bay-slot-${i}`) as THREE.Group;
          expect(slot).toBeDefined();
          expect(slot.position.x).toBeCloseTo(baySlotOffset(i, bays), 10);
          expect(slot.position.z).toBe(0);
          expect(slot.userData.bayIndex).toBe(i);
          expect(slot.userData.status).toBe(bayStates[i]);
          expect(slot.getObjectByName(`bay-lane-${i}`)).toBeDefined();
          const marker = slot.getObjectByName(`bay-marker-${i}`) as THREE.Mesh;
          expect(marker).toBeDefined();
          expect(marker.userData.status).toBe(bayStates[i]);
          expect(colorOf(marker)).toBe(bayStatusColor(bayStates[i]!));
          // The lane is narrower than its slot spacing and never wider than the service zone.
          const laneGeometry = (slot.getObjectByName(`bay-lane-${i}`) as THREE.Mesh).geometry as THREE.BoxGeometry;
          expect(laneGeometry.parameters.width).toBeCloseTo(bayLaneWidth(bays), 10);
          expect(laneGeometry.parameters.width).toBeLessThan(DEPOT_TERMINAL_STYLE.bayZoneWidth / bays);

          const arrow = mesh.getObjectByName(`entry-arrow-${i}`) as THREE.Group;
          expect(arrow).toBeDefined();
          expect(arrow.position.x).toBeCloseTo(baySlotOffset(i, bays), 10);
          expect(arrow.position.z).toBeCloseTo(DEPOT_TERMINAL_STYLE.arrowCenterZ, 10);
          expect(arrow.position.y).toBeCloseTo(DEPOT_TERMINAL_STYLE.arrowLift, 10);
          expect(arrow.userData.bayIndex).toBe(i);
          const head = arrow.getObjectByName('entry-arrow-head') as THREE.Mesh;
          expect(head).toBeDefined();
          // The arrow head points into the building (-Z in local space).
          expect(head.rotation.x).toBeCloseTo(-Math.PI / 2, 10);
          expect(head.position.z).toBeLessThan(0);
          expect(colorOf(arrow.getObjectByName('entry-arrow-shaft') as THREE.Mesh)).toBe(
            DEPOT_TERMINAL_STYLE.arrowColor,
          );
        }

        // The service indicator matches the service state; the queue marker shows waiting vehicles.
        const indicator = mesh.getObjectByName('service-indicator') as THREE.Mesh;
        expect(indicator).toBeDefined();
        expect(indicator.userData.serviceState).toBe('servicing');
        expect(colorOf(indicator)).toBe(DEPOT_TERMINAL_STYLE.indicatorServicingColor);
        const queueMarker = mesh.getObjectByName('queue-marker') as THREE.Mesh;
        expect(queueMarker.visible).toBe(true);
        expect(queueMarker.userData.waitingCount).toBe(2);
        expect((mesh.getObjectByName('disconnected-marker') as THREE.Mesh).visible).toBe(false);
      }
    }
  });

  test('shows connected, disconnected and idle states with the matching indicators', () => {
    const idle = createDepotTerminalMesh(
      makeView({ id: 51, kind: 'road_depot', bays: 1, serviceState: 'idle', waitingCount: 0 }),
    );
    expect(colorOf(idle.getObjectByName('service-indicator') as THREE.Mesh)).toBe(
      DEPOT_TERMINAL_STYLE.indicatorIdleColor,
    );
    expect((idle.getObjectByName('disconnected-marker') as THREE.Mesh).visible).toBe(false);
    expect((idle.getObjectByName('queue-marker') as THREE.Mesh).visible).toBe(false);
    expect(colorOf(idle.getObjectByName('building-roof') as THREE.Mesh)).toBe(
      TERMINAL_KIND_COLORS.road_depot,
    );
    expect(idle.getObjectByName('service-door')).toBeDefined();

    const offline = createDepotTerminalMesh(
      makeView({ id: 52, kind: 'truck_stop', bays: 2, serviceState: 'disconnected', waitingCount: 0 }),
    );
    expect(colorOf(offline.getObjectByName('service-indicator') as THREE.Mesh)).toBe(
      DEPOT_TERMINAL_STYLE.indicatorDisconnectedColor,
    );
    expect((offline.getObjectByName('disconnected-marker') as THREE.Mesh).visible).toBe(true);
    expect(colorOf(offline.getObjectByName('building-roof') as THREE.Mesh)).toBe(
      TERMINAL_KIND_COLORS.truck_stop,
    );
    expect(offline.getObjectByName('canopy')).toBeDefined();

    const reserved = createDepotTerminalMesh(
      makeView({
        id: 53,
        kind: 'rail_station',
        bays: 2,
        serviceState: 'reserved',
        bayStates: ['reserved', 'free'],
      }),
    );
    expect(colorOf(reserved.getObjectByName('service-indicator') as THREE.Mesh)).toBe(
      DEPOT_TERMINAL_STYLE.indicatorReservedColor,
    );
    expect(colorOf(reserved.getObjectByName('bay-marker-0') as THREE.Mesh)).toBe(
      DEPOT_TERMINAL_STYLE.bayReservedColor,
    );
    expect(colorOf(reserved.getObjectByName('bay-marker-1') as THREE.Mesh)).toBe(
      DEPOT_TERMINAL_STYLE.bayFreeColor,
    );
  });

  test('places every building on its tile top, skips water and returns null when empty', () => {
    const state = makeState({
      heights: [
        [2, 2, 2],
        [6, 6, 0],
      ],
    });
    state.depots = [
      { id: 1, tile: { x: 2, y: 2 }, orientation: 0 },
      { id: 2, tile: { x: 6, y: 6 }, orientation: 0 }, // water tile: skipped
      { id: 3, tile: { x: 20, y: 20 }, orientation: 0 }, // out of bounds: skipped
    ];

    const root = createDepotTerminalMeshes(state)!;
    expect(root).not.toBeNull();
    expect(root.name).toBe('depot-terminal-meshes');
    expect(root.children.length).toBe(1);
    const mesh = root.children[0]!;
    expect(mesh.name).toBe('depot-terminal-1');
    expect(mesh.position.x).toBeCloseTo(tileCenterX(2, SIZE), 6);
    expect(mesh.position.z).toBeCloseTo(tileCenterZ(2, SIZE), 6);
    expect(mesh.position.y).toBeCloseTo(tileTopY(2), 6);

    // Only water or out-of-bounds buildings produce no mesh root.
    state.depots = [{ id: 2, tile: { x: 6, y: 6 }, orientation: 0 }];
    expect(createDepotTerminalMeshes(state)).toBeNull();
    state.depots = [];
    expect(createDepotTerminalMeshes(state)).toBeNull();
  });

  test('signature changes with layout, bay count, orientation and service state', () => {
    const state = makeState();
    state.depots = [{ id: 1, tile: { x: 2, y: 2 }, orientation: 0 }];
    const base = getDepotTerminalSignature(state);
    expect(getDepotTerminalSignature(state)).toBe(base);

    state.depots = [{ id: 1, tile: { x: 2, y: 2 }, orientation: 1 }];
    const oriented = getDepotTerminalSignature(state);
    expect(oriented).not.toBe(base);

    const placed = placeStop(state, { kind: 'truck_stop', tile: { x: 4, y: 4 }, orientation: 0, bays: 2 });
    expect(placed.ok).toBe(true);
    const stopId = placed.stop!.id;
    const twoBays = getDepotTerminalSignature(state);
    expect(twoBays).not.toBe(oriented);
    expect(getDepotTerminalSignature(state)).toBe(twoBays);

    state.stopQueues = {
      version: 1,
      nextTicket: 2,
      entries: [
        { vehicleId: 1, stopId, transport: 'truck', ticket: 1, status: 'reserved', bay: 0, arrivedTick: 0 },
      ],
    };
    const reserved = getDepotTerminalSignature(state);
    expect(reserved).not.toBe(twoBays);

    state.stopQueues = {
      version: 1,
      nextTicket: 2,
      entries: [
        { vehicleId: 1, stopId, transport: 'truck', ticket: 1, status: 'servicing', bay: 0, arrivedTick: 0 },
      ],
    };
    const servicing = getDepotTerminalSignature(state);
    expect(servicing).not.toBe(reserved);

    // A waiting vehicle changes the signature even when all bays stay free.
    state.stopQueues = {
      version: 1,
      nextTicket: 3,
      entries: [
        { vehicleId: 2, stopId, transport: 'truck', ticket: 2, status: 'waiting', bay: null, arrivedTick: 1 },
      ],
    };
    expect(getDepotTerminalSignature(state)).not.toBe(servicing);

    state.stopQueues = undefined;
    expect(getDepotTerminalSignature(state)).toBe(twoBays);
  });
});

describe('VIS-013 DepotTerminalLayer', () => {
  test('rebuilds only on visible changes and disposes old meshes', () => {
    const state = makeState();
    state.depots = [{ id: 1, tile: { x: 2, y: 2 }, orientation: 0 }];
    const placed = placeStop(state, { kind: 'truck_stop', tile: { x: 4, y: 4 }, orientation: 0, bays: 2 });
    expect(placed.ok).toBe(true);
    const stopId = placed.stop!.id;

    const parent = new THREE.Group();
    const layer = new DepotTerminalLayer();
    expect(layer.group.name).toBe('depot-terminal-layer');
    parent.add(layer.group);

    expect(layer.sync(state)).toBe(true);
    const first = layer.getContent()!;
    expect(first).not.toBeNull();
    expect(first.children.length).toBe(2);
    expect(layer.getSignature()).toBe(getDepotTerminalSignature(state));

    // Unchanged state: no rebuild, same mesh objects.
    expect(layer.sync(state)).toBe(false);
    expect(layer.getContent()).toBe(first);

    // A service state change rebuilds once and disposes the old geometry.
    const marker = first.children[1]!.getObjectByName('bay-marker-0') as THREE.Mesh;
    let disposed = false;
    marker.geometry.addEventListener('dispose', () => {
      disposed = true;
    });
    state.stopQueues = {
      version: 1,
      nextTicket: 2,
      entries: [
        { vehicleId: 1, stopId, transport: 'truck', ticket: 1, status: 'servicing', bay: 1, arrivedTick: 0 },
      ],
    };
    expect(layer.sync(state)).toBe(true);
    const second = layer.getContent()!;
    expect(second).not.toBe(first);
    expect(disposed).toBe(true);
    expect(first.parent).toBeNull();
    const markerAfter = second.children[1]!.getObjectByName('bay-marker-1') as THREE.Mesh;
    expect(colorOf(markerAfter)).toBe(DEPOT_TERMINAL_STYLE.bayServicingColor);
    expect((second.children[1]!.getObjectByName('bay-slot-1') as THREE.Group).userData.status).toBe(
      'servicing',
    );

    // Removing every building removes the content root.
    const secondMarker = second.children[0]!.getObjectByName('service-indicator') as THREE.Mesh;
    let removedDisposed = false;
    secondMarker.geometry.addEventListener('dispose', () => {
      removedDisposed = true;
    });
    state.depots = [];
    state.stopBays = { version: 1, stops: [] };
    state.stopQueues = undefined;
    expect(layer.sync(state)).toBe(true);
    expect(layer.getContent()).toBeNull();
    expect(removedDisposed).toBe(true);
    expect(layer.group.children.length).toBe(0);

    // Sync again with nothing to draw stays a no-op.
    expect(layer.sync(state)).toBe(false);

    layer.sync({
      ...state,
      depots: [{ id: 4, tile: { x: 2, y: 2 }, orientation: 0 }],
    });
    expect(layer.getContent()).not.toBeNull();
    const content = layer.getContent()!;
    layer.dispose();
    expect(layer.getContent()).toBeNull();
    expect(layer.getSignature()).toBeNull();
    expect(content.parent).toBeNull();
    expect(layer.group.parent).toBeNull();
    expect(layer.group.children.length).toBe(0);
    // Disposing twice is safe.
    disposeDepotTerminalMeshes(null);
    disposeDepotTerminalMeshes(content);
  });
});
