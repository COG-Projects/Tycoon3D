import * as THREE from 'three';
import { getOrientation, yawForOrientation, type Orientation } from '../../../data/orientation';
import { readStopQueueState } from '../../../sim/fleet/queueState';
import type { StopKind } from '../../../sim/fleet/types';
import { readStopBaysState } from '../../../sim/roads/stops';
import type { GameState, TileCoord } from '../../../sim/types';
import { tileCenterX, tileCenterZ, tileTopY } from '../../coords';

// VIS-013 depot and terminal visuals. Visual-only: reads depot, truck stop and multi-bay
// stop state (RD-008) plus stop queue state (RD-009); never writes simulation state.
//
// Every road depot and terminal gets:
// - one bay lane per bay (1 to 4), laid out across the service side of the building so
//   the lane count and widths always match the bay count;
// - one yellow entry arrow per bay, pointing from the entry side into the building;
// - bay markers that show the service state of each bay (free, reserved or servicing);
// - a service indicator beacon on the roof and a queue marker when vehicles are waiting;
// - a red disconnected marker when a depot or truck stop cannot reach the road network.
//
// The whole building turns with its orientation: local +Z is the service side, matching
// the existing depot and truck stop meshes in src/render/structures.ts.

export type TerminalKind = 'road_depot' | StopKind;
export type BayStatus = 'free' | 'reserved' | 'servicing';
export type TerminalServiceState = 'idle' | 'reserved' | 'servicing' | 'disconnected';

export const DEPOT_TERMINAL_STYLE = Object.freeze({
  minBays: 1,
  maxBays: 4,
  bayZoneWidth: 0.78,
  bayLaneDepth: 0.42,
  bayLaneCenterZ: 0.28,
  bayMarkerDepth: 0.1,
  bayMarkerCenterZ: 0.28,
  bayMarkerHeight: 0.036,
  arrowCenterZ: 0.4,
  arrowLift: 0.03,
  arrowColor: 0xfacc15,
  arrowBorderColor: 0x1f2937,
  bayLaneColor: 0x4b5563,
  bayFreeColor: 0x9ca3af,
  bayReservedColor: 0xf59e0b,
  bayServicingColor: 0x22c55e,
  wallColor: 0xc9b38c,
  depotRoofColor: 0xa33b32,
  darkColor: 0x2f353c,
  poleColor: 0x3f4650,
  disconnectedColor: 0xef4444,
  queueMarkerColor: 0x38bdf8,
  indicatorIdleColor: 0x64748b,
  indicatorReservedColor: 0xf59e0b,
  indicatorServicingColor: 0x22c55e,
  indicatorDisconnectedColor: 0xef4444,
});

export const TERMINAL_KIND_COLORS: Readonly<Record<TerminalKind, number>> = Object.freeze({
  road_depot: DEPOT_TERMINAL_STYLE.depotRoofColor,
  truck_stop: 0x4f8fbf,
  rail_station: 0xa855f7,
  dock: 0x2f9e8f,
  airport: 0xe0a13a,
});

export interface DepotTerminalView {
  readonly id: number;
  readonly kind: TerminalKind;
  readonly tile: TileCoord;
  readonly orientation: Orientation;
  readonly bays: number;
  // Service tile where vehicles enter, next to the building on its facing side.
  readonly entry: TileCoord;
  readonly serviceState: TerminalServiceState;
  readonly bayStates: readonly BayStatus[];
  readonly waitingCount: number;
}

export interface DepotTerminalState {
  readonly mapSize?: number;
  readonly heights?: readonly number[];
  readonly roads?: readonly boolean[];
  readonly depots?: readonly { id: number; tile: TileCoord; orientation: Orientation }[];
  readonly stations?: readonly {
    id: number;
    tile: TileCoord;
    orientation: Orientation;
    industryId?: number | null;
  }[];
  readonly stopBays?: unknown;
  readonly stopQueues?: unknown;
}

function isTileCoord(value: unknown): value is TileCoord {
  return (
    !!value &&
    typeof value === 'object' &&
    Number.isInteger((value as TileCoord).x) &&
    Number.isInteger((value as TileCoord).y)
  );
}

function isOrientationValue(value: unknown): value is Orientation {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

function asArray<T>(value: unknown): readonly T[] {
  return Array.isArray(value) ? (value as readonly T[]) : [];
}

// Clamp a bay count to the RD-008 rule (1 to 4 whole bays). Invalid values use one bay.
export function normalizeDepotBays(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  const whole = Math.floor(value);
  if (whole < DEPOT_TERMINAL_STYLE.minBays) return DEPOT_TERMINAL_STYLE.minBays;
  if (whole > DEPOT_TERMINAL_STYLE.maxBays) return DEPOT_TERMINAL_STYLE.maxBays;
  return whole;
}

// Local X offset of bay lane `index` for a building with `bays` bays. Lanes sit side by
// side across the service side and stay centred, so 1 bay is at 0 and 2 to 4 bays spread.
export function baySlotOffset(index: number, bays: number): number {
  const count = normalizeDepotBays(bays);
  const safeIndex = Math.max(0, Math.min(count - 1, Math.floor(Number.isFinite(index) ? index : 0)));
  const spacing = DEPOT_TERMINAL_STYLE.bayZoneWidth / count;
  return (safeIndex + 0.5) * spacing - DEPOT_TERMINAL_STYLE.bayZoneWidth / 2;
}

// Width of one bay lane for this bay count. Lanes shrink as the count grows.
export function bayLaneWidth(bays: number): number {
  const count = normalizeDepotBays(bays);
  const spacing = DEPOT_TERMINAL_STYLE.bayZoneWidth / count;
  return Math.min(0.26, spacing - 0.045);
}

export function bayStatusColor(status: BayStatus): number {
  if (status === 'servicing') return DEPOT_TERMINAL_STYLE.bayServicingColor;
  if (status === 'reserved') return DEPOT_TERMINAL_STYLE.bayReservedColor;
  return DEPOT_TERMINAL_STYLE.bayFreeColor;
}

export function serviceIndicatorColor(state: TerminalServiceState): number {
  if (state === 'disconnected') return DEPOT_TERMINAL_STYLE.indicatorDisconnectedColor;
  if (state === 'servicing') return DEPOT_TERMINAL_STYLE.indicatorServicingColor;
  if (state === 'reserved') return DEPOT_TERMINAL_STYLE.indicatorReservedColor;
  return DEPOT_TERMINAL_STYLE.indicatorIdleColor;
}

function entryTileFor(tile: TileCoord, orientation: Orientation): TileCoord {
  const info = getOrientation(orientation);
  return { x: tile.x + info.dx, y: tile.y + info.dy };
}

function entryOnRoad(state: DepotTerminalState, entry: TileCoord): boolean {
  const size = state.mapSize;
  const roads = state.roads;
  if (!Number.isInteger(size) || !size || size < 1 || !Array.isArray(roads)) return true;
  if (!isTileCoord(entry) || entry.x < 0 || entry.y < 0 || entry.x >= size || entry.y >= size) return false;
  return roads[entry.y * size + entry.x] === true;
}

interface QueueInfo {
  readonly bayStates: readonly BayStatus[];
  readonly waitingCount: number;
}

function readQueueInfo(state: DepotTerminalState, stopId: number, bays: number): QueueInfo {
  const bayStates: BayStatus[] = [];
  for (let i = 0; i < bays; i++) bayStates.push('free');
  let waitingCount = 0;
  let queue: ReturnType<typeof readStopQueueState> = null;
  try {
    queue = readStopQueueState(state as GameState);
  } catch {
    queue = null;
  }
  if (!queue) return { bayStates, waitingCount };
  for (const entry of queue.entries) {
    if (!entry || entry.stopId !== stopId) continue;
    if (entry.status === 'waiting') {
      waitingCount++;
      continue;
    }
    if (entry.status === 'reserved' || entry.status === 'servicing') {
      const bay = entry.bay;
      if (typeof bay === 'number' && Number.isInteger(bay) && bay >= 0 && bay < bays) {
        // Servicing wins over reserved if two entries ever claim the same bay.
        if (entry.status === 'servicing' || bayStates[bay] === 'free') bayStates[bay] = entry.status;
      }
    }
  }
  return { bayStates, waitingCount };
}

function serviceStateFor(
  disconnected: boolean,
  bayStates: readonly BayStatus[],
): TerminalServiceState {
  if (disconnected) return 'disconnected';
  if (bayStates.some((status) => status === 'servicing')) return 'servicing';
  if (bayStates.some((status) => status === 'reserved')) return 'reserved';
  return 'idle';
}

// Read every depot and terminal that needs visuals from the state, in stable order:
// road depots first, then legacy truck stops, then RD-008 multi-bay stops. Never writes.
export function readDepotTerminalViews(state: DepotTerminalState): DepotTerminalView[] {
  if (!state || typeof state !== 'object') return [];
  const views: DepotTerminalView[] = [];
  const seenIds = new Set<number>();

  for (const depot of asArray<{ id: number; tile: TileCoord; orientation: Orientation }>(state.depots)) {
    if (!depot || typeof depot.id !== 'number' || !isTileCoord(depot.tile)) continue;
    if (seenIds.has(depot.id)) continue;
    seenIds.add(depot.id);
    const orientation: Orientation = isOrientationValue(depot.orientation) ? depot.orientation : 0;
    const entry = entryTileFor(depot.tile, orientation);
    const disconnected = !entryOnRoad(state, entry);
    const { bayStates, waitingCount } = readQueueInfo(state, depot.id, 1);
    views.push(
      Object.freeze({
        id: depot.id,
        kind: 'road_depot' as const,
        tile: Object.freeze({ x: depot.tile.x, y: depot.tile.y }),
        orientation,
        bays: 1,
        entry: Object.freeze(entry),
        serviceState: disconnected ? 'disconnected' : 'idle',
        bayStates: Object.freeze(bayStates),
        waitingCount,
      }),
    );
  }

  for (const station of asArray<{ id: number; tile: TileCoord; orientation: Orientation }>(state.stations)) {
    if (!station || typeof station.id !== 'number' || !isTileCoord(station.tile)) continue;
    if (seenIds.has(station.id)) continue;
    seenIds.add(station.id);
    const orientation: Orientation = isOrientationValue(station.orientation) ? station.orientation : 0;
    const entry = entryTileFor(station.tile, orientation);
    const disconnected = !entryOnRoad(state, entry);
    const { bayStates, waitingCount } = readQueueInfo(state, station.id, 1);
    views.push(
      Object.freeze({
        id: station.id,
        kind: 'truck_stop' as const,
        tile: Object.freeze({ x: station.tile.x, y: station.tile.y }),
        orientation,
        bays: 1,
        entry: Object.freeze(entry),
        serviceState: serviceStateFor(disconnected, bayStates),
        bayStates: Object.freeze(bayStates),
        waitingCount,
      }),
    );
  }

  let multiBay: ReturnType<typeof readStopBaysState> = null;
  try {
    multiBay = readStopBaysState(state as GameState);
  } catch {
    multiBay = null;
  }
  if (multiBay) {
    for (const stop of multiBay.stops) {
      if (!stop || typeof stop.id !== 'number' || !isTileCoord(stop.tile)) continue;
      if (seenIds.has(stop.id)) continue;
      seenIds.add(stop.id);
      const orientation: Orientation = isOrientationValue(stop.orientation) ? stop.orientation : 0;
      const bays = normalizeDepotBays(stop.bays);
      const entry = isTileCoord(stop.entry) ? { x: stop.entry.x, y: stop.entry.y } : entryTileFor(stop.tile, orientation);
      // Only road stops check the road network; rail, water and air stops have their own links.
      const disconnected = stop.kind === 'truck_stop' && !entryOnRoad(state, entry);
      const { bayStates, waitingCount } = readQueueInfo(state, stop.id, bays);
      views.push(
        Object.freeze({
          id: stop.id,
          kind: stop.kind,
          tile: Object.freeze({ x: stop.tile.x, y: stop.tile.y }),
          orientation,
          bays,
          entry: Object.freeze(entry),
          serviceState: serviceStateFor(disconnected, bayStates),
          bayStates: Object.freeze(bayStates),
          waitingCount,
        }),
      );
    }
  }
  return views;
}

function box(
  name: string,
  size: readonly [number, number, number],
  position: readonly [number, number, number],
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size[0], size[1], size[2]), material);
  mesh.name = name;
  mesh.position.set(position[0], position[1], position[2]);
  return mesh;
}

// Flat yellow arrow on the ground. Local -Z is the travel direction into the building.
function createEntryArrow(name: string, width: number): THREE.Group {
  const group = new THREE.Group();
  group.name = name;
  const style = DEPOT_TERMINAL_STYLE;
  const shaftMat = new THREE.MeshBasicMaterial({ color: style.arrowColor });
  const borderMat = new THREE.MeshBasicMaterial({ color: style.arrowBorderColor });
  const shaftLength = 0.12;
  const border = box('entry-arrow-border', [width + 0.05, 0.018, shaftLength + 0.1], [0, 0.012, 0.02], borderMat);
  const shaft = box('entry-arrow-shaft', [width, 0.024, shaftLength], [0, 0.02, 0.03], shaftMat);
  const head = new THREE.Mesh(new THREE.ConeGeometry(width * 0.95, 0.13, 3), shaftMat);
  head.name = 'entry-arrow-head';
  head.rotation.x = -Math.PI / 2;
  head.position.set(0, 0.02, -0.055);
  group.add(border, shaft, head);
  return group;
}

// Build the mesh group for one depot or terminal view. Local +Z is the service side.
export function createDepotTerminalMesh(view: DepotTerminalView): THREE.Group {
  const style = DEPOT_TERMINAL_STYLE;
  const group = new THREE.Group();
  const bays = normalizeDepotBays(view.bays);
  const orientation: Orientation = isOrientationValue(view.orientation) ? view.orientation : 0;
  const kind: TerminalKind = view.kind;
  group.name = `depot-terminal-${view.id}`;
  group.rotation.y = yawForOrientation(orientation);

  const wallMat = new THREE.MeshLambertMaterial({ color: style.wallColor });
  const roofMat = new THREE.MeshLambertMaterial({ color: TERMINAL_KIND_COLORS[kind] ?? style.depotRoofColor });
  const darkMat = new THREE.MeshLambertMaterial({ color: style.darkColor });
  const laneMat = new THREE.MeshLambertMaterial({ color: style.bayLaneColor });

  // Building body. The service side faces +Z; the building sits in the back of the tile.
  const isDepot = kind === 'road_depot' || kind === 'rail_station';
  const bodyHeight = isDepot ? 0.36 : 0.28;
  group.add(box('building-body', [0.72, bodyHeight, 0.42], [0, bodyHeight / 2, -0.14], wallMat));
  group.add(
    box(
      'building-roof',
      [0.78, 0.09, 0.48],
      [0, bodyHeight + 0.045, -0.14],
      roofMat,
    ),
  );

  if (isDepot) {
    group.add(box('service-door', [0.44, bodyHeight * 0.72, 0.025], [0, bodyHeight * 0.36, 0.075], darkMat));
  } else {
    // Canopy posts at the corners of the service side.
    const postMat = new THREE.MeshLambertMaterial({ color: style.poleColor });
    for (const x of [-0.3, 0.3]) {
      group.add(box(`canopy-post-${x < 0 ? 'left' : 'right'}`, [0.045, 0.3, 0.045], [x, 0.4, 0.06], postMat));
    }
    group.add(box('canopy', [0.74, 0.055, 0.46], [0, 0.57, -0.12], roofMat));
  }

  // Bay lanes across the service side, plus one entry arrow per bay.
  const laneWidth = bayLaneWidth(bays);
  const bayStates = view.bayStates ?? [];
  for (let i = 0; i < bays; i++) {
    const x = baySlotOffset(i, bays);
    const status: BayStatus =
      bayStates[i] === 'servicing' || bayStates[i] === 'reserved' ? bayStates[i] : 'free';
    const bayGroup = new THREE.Group();
    bayGroup.name = `bay-slot-${i}`;
    bayGroup.userData = Object.freeze({ bayIndex: i, status });
    bayGroup.add(
      box(
        `bay-lane-${i}`,
        [laneWidth, 0.026, style.bayLaneDepth],
        [0, 0.013, style.bayLaneCenterZ],
        laneMat,
      ),
    );
    const marker = box(
      `bay-marker-${i}`,
      [laneWidth * 0.72, style.bayMarkerHeight, style.bayMarkerDepth],
      [0, 0.045, style.bayMarkerCenterZ],
      new THREE.MeshLambertMaterial({ color: bayStatusColor(status) }),
    );
    marker.userData = Object.freeze({ status });
    bayGroup.add(marker);
    bayGroup.position.set(x, 0, 0);
    group.add(bayGroup);
    group.add((() => {
      const arrow = createEntryArrow(`entry-arrow-${i}`, Math.min(0.16, laneWidth * 0.8));
      arrow.position.set(x, style.arrowLift, style.arrowCenterZ);
      arrow.userData = Object.freeze({ bayIndex: i });
      return arrow;
    })());
  }

  // Service indicator beacon on the roof.
  const beaconMat = new THREE.MeshLambertMaterial({
    color: serviceIndicatorColor(view.serviceState),
  });
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), beaconMat);
  beacon.name = 'service-indicator';
  beacon.position.set(0, bodyHeight + 0.22, -0.14);
  beacon.userData = Object.freeze({ serviceState: view.serviceState });
  group.add(beacon);
  group.add(
    box('service-indicator-pole', [0.035, 0.16, 0.035], [0, bodyHeight + 0.14, -0.14], darkMat),
  );

  // Queue marker shows when vehicles are waiting for a bay.
  const queueMarker = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.075),
    new THREE.MeshBasicMaterial({ color: style.queueMarkerColor }),
  );
  queueMarker.name = 'queue-marker';
  queueMarker.position.set(-0.36, 0.55, 0.18);
  queueMarker.visible = (view.waitingCount ?? 0) > 0;
  queueMarker.userData = Object.freeze({ waitingCount: view.waitingCount ?? 0 });
  group.add(queueMarker);

  // Disconnected marker when the entry tile is not on the road network.
  const disconnected = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.13),
    new THREE.MeshBasicMaterial({ color: style.disconnectedColor }),
  );
  disconnected.name = 'disconnected-marker';
  disconnected.position.set(0, 1.0, 0);
  disconnected.visible = view.serviceState === 'disconnected';
  group.add(disconnected);

  group.userData = Object.freeze({
    kind,
    id: view.id,
    bays,
    orientation,
    serviceState: view.serviceState,
    bayStates: Object.freeze(bays === 0 ? [] : Array.from({ length: bays }, (_, i) => bayStates[i] ?? 'free')),
    waitingCount: view.waitingCount ?? 0,
  });
  return group;
}

// Build all depot and terminal meshes for a state. Returns null when there is nothing to draw.
export function createDepotTerminalMeshes(state: DepotTerminalState): THREE.Group | null {
  if (!state || typeof state !== 'object') return null;
  const size = state.mapSize;
  if (!Number.isInteger(size) || !size || size < 1) return null;
  const heights = state.heights;
  const views = readDepotTerminalViews(state);
  if (views.length === 0) return null;

  const root = new THREE.Group();
  root.name = 'depot-terminal-meshes';
  let added = 0;
  for (const view of views) {
    const { x, y } = view.tile;
    if (x < 0 || y < 0 || x >= size || y >= size) continue;
    const height = Array.isArray(heights) ? heights[y * size + x] : 1;
    if (typeof height === 'number' && height <= 0) continue;
    const mesh = createDepotTerminalMesh(view);
    const top = typeof height === 'number' && height > 0 ? tileTopY(height) : 0;
    mesh.position.set(tileCenterX(x, size), top, tileCenterZ(y, size));
    root.add(mesh);
    added++;
  }
  if (added === 0) {
    disposeDepotTerminalMeshes(root);
    return null;
  }
  return root;
}

// Stable signature of the visible depot and terminal layout. Changes when a building is
// added or removed, a bay count or orientation changes, or a bay service state changes.
export function getDepotTerminalSignature(state: DepotTerminalState): string {
  const size = Number.isInteger(state?.mapSize) && (state?.mapSize ?? 0) > 0 ? (state?.mapSize as number) : 0;
  const heights = state?.heights;
  const views = readDepotTerminalViews(state);
  return JSON.stringify({
    size,
    items: views.map((view) => {
      const h = size > 0 && Array.isArray(heights) ? heights[view.tile.y * size + view.tile.x] : 1;
      return [
        view.id,
        view.kind,
        view.tile.x,
        view.tile.y,
        view.orientation,
        view.bays,
        view.entry.x,
        view.entry.y,
        view.serviceState,
        view.bayStates.join(','),
        view.waitingCount,
        typeof h === 'number' ? h : 1,
      ].join(':');
    }),
  });
}

// Free every geometry and material under a depot and terminal mesh root, each once.
export function disposeDepotTerminalMeshes(group: THREE.Group | null | undefined): void {
  if (!group) return;
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.geometry) geometries.add(mesh.geometry);
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) if (entry) materials.add(entry);
    } else if (material) {
      materials.add(material);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  group.clear();
  group.removeFromParent();
}

// Keeps depot and terminal meshes in step with the state. sync() rebuilds only when the
// visible layout signature changes; an unchanged layout leaves the meshes untouched.
export class DepotTerminalLayer {
  readonly group = new THREE.Group();
  private content: THREE.Group | null = null;
  private signature: string | null = null;

  constructor() {
    this.group.name = 'depot-terminal-layer';
  }

  // Sync with the state. Returns true when the meshes were rebuilt or removed.
  sync(state: DepotTerminalState): boolean {
    const nextSignature = getDepotTerminalSignature(state);
    if (nextSignature === this.signature) return false;
    this.signature = nextSignature;
    if (this.content) {
      this.group.remove(this.content);
      disposeDepotTerminalMeshes(this.content);
      this.content = null;
    }
    const built = createDepotTerminalMeshes(state);
    if (built) {
      this.content = built;
      this.group.add(built);
    }
    return true;
  }

  getContent(): THREE.Group | null {
    return this.content;
  }

  getSignature(): string | null {
    return this.signature;
  }

  dispose(): void {
    if (this.content) {
      this.group.remove(this.content);
      disposeDepotTerminalMeshes(this.content);
      this.content = null;
    }
    this.signature = null;
    this.group.clear();
    this.group.removeFromParent();
  }
}
