import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { buildBridge, BRIDGE_RULES, removeBridgeAtTile } from '../../src/sim/roads/bridges';
import { buildTunnel, removeTunnel } from '../../src/sim/roads/tunnels';
import type { GameState } from '../../src/sim/types';
import { TILE_SIZE } from '../../src/render/constants';
import { tileCenterX, tileCenterZ, tileTopY } from '../../src/render/coords';
import {
  BRIDGE_TUNNEL_MESH_STYLE,
  BridgeTunnelMeshLayer,
  createBridgeTunnelMeshes,
  disposeBridgeTunnelMeshes,
  getBridgeTunnelMeshSignature,
  spanDirection,
  type BridgeTunnelRenderState,
} from '../../src/render/models/road/bridgeTunnelMeshes';
import { getBridgeRenderSpans, BRIDGE_ROAD_STYLE } from '../../src/render/models/road/bridges';
import { getTunnelRenderSpans, TUNNEL_ROAD_STYLE } from '../../src/render/models/road/tunnels';

interface MapOptions {
  size?: number;
  fill?: number;
  heights?: ReadonlyArray<readonly [number, number, number]>;
  roads?: ReadonlyArray<readonly [number, number]>;
  money?: number;
  nextId?: number;
}

const SIZE = 9;
const BRIDGE_FROM = { x: 2, y: 4 };
const BRIDGE_TO = { x: 6, y: 4 };
const BRIDGE_GAP = [
  { x: 3, y: 4 },
  { x: 4, y: 4 },
  { x: 5, y: 4 },
];
const TUNNEL_FROM = { x: 7, y: 1 };
const TUNNEL_TO = { x: 7, y: 4 };
const TUNNEL_GAP = [
  { x: 7, y: 2 },
  { x: 7, y: 3 },
];

function makeState(options: MapOptions = {}): GameState {
  const size = options.size ?? SIZE;
  const fill = options.fill ?? 1;
  const heights = new Array<number>(size * size).fill(fill);
  const roads = new Array<boolean>(size * size).fill(false);
  for (const [x, y, height] of options.heights ?? []) heights[y * size + x] = height;
  for (const [x, y] of options.roads ?? []) roads[y * size + x] = true;
  return {
    mapSize: size,
    heights,
    roads,
    money: options.money ?? 100_000,
    buildSpend: 0,
    nextId: options.nextId ?? 1,
  } as unknown as GameState;
}

// 9 x 9 map with a water channel on row 4 and a hill column on x = 7.
function bridgeTunnelWorld(): GameState {
  return makeState({
    heights: [
      [3, 4, 0],
      [4, 4, 0],
      [5, 4, 0],
      [7, 2, 2],
      [7, 3, 2],
    ],
    roads: [
      [2, 4],
      [6, 4],
      [7, 1],
      [7, 4],
    ],
  });
}

function meshesOf(root: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh) meshes.push(mesh);
  });
  return meshes;
}

function named(root: THREE.Object3D, name: string): THREE.Object3D {
  const found = root.getObjectByName(name);
  if (!found) throw new Error(`Missing object ${name}`);
  return found;
}

function namedCount(root: THREE.Object3D, name: string): number {
  let count = 0;
  root.traverse((object) => {
    if (object.name === name) count += 1;
  });
  return count;
}

function track(root: THREE.Object3D): {
  geometries: Map<THREE.BufferGeometry, number>;
  materials: Map<THREE.Material, number>;
  countG: (geometry: THREE.BufferGeometry) => number;
  countM: (material: THREE.Material) => number;
} {
  const geometries = new Map<THREE.BufferGeometry, number>();
  const materials = new Map<THREE.Material, number>();
  for (const mesh of meshesOf(root)) {
    if (!geometries.has(mesh.geometry)) {
      geometries.set(mesh.geometry, 0);
      mesh.geometry.addEventListener('dispose', () => {
        geometries.set(mesh.geometry, (geometries.get(mesh.geometry) ?? 0) + 1);
      });
    }
    const material = mesh.material as THREE.Material;
    if (!materials.has(material)) {
      materials.set(material, 0);
      material.addEventListener('dispose', () => {
        materials.set(material, (materials.get(material) ?? 0) + 1);
      });
    }
  }
  return {
    geometries,
    materials,
    countG: (geometry) => geometries.get(geometry) ?? 0,
    countM: (material) => materials.get(material) ?? 0,
  };
}

describe('VIS-012 bridge and tunnel meshes', () => {
  test('direction helpers and arrows point from the from end to the to end', () => {
    const cases: Array<[{ x: number; y: number }, { x: number; y: number }, number, number]> = [
      [{ x: 2, y: 4 }, { x: 6, y: 4 }, 1, 0],
      [{ x: 6, y: 4 }, { x: 2, y: 4 }, -1, -Math.PI],
      [{ x: 7, y: 1 }, { x: 7, y: 4 }, 1, -Math.PI / 2],
      [{ x: 7, y: 4 }, { x: 7, y: 1 }, -1, Math.PI / 2],
    ];
    for (const [from, to, axisSign, yaw] of cases) {
      const direction = spanDirection(from, to);
      expect(direction.yaw).toBeCloseTo(yaw, 9);
      expect(direction.x).toBeCloseTo(yaw === 0 || Math.abs(yaw) === Math.PI ? axisSign : 0, 9);
      expect(direction.y).toBeCloseTo(yaw === 0 || Math.abs(yaw) === Math.PI ? 0 : axisSign, 9);
      // Local +X of a rotated arrow points along the span direction in world space.
      const world = new THREE.Vector3(1, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), direction.yaw);
      expect(world.x).toBeCloseTo(direction.x, 9);
      expect(world.z).toBeCloseTo(direction.y, 9);
    }
    expect(spanDirection({ x: 3, y: 3 }, { x: 3, y: 3 })).toEqual({ x: 0, y: 0, yaw: 0 });
  });

  test('renders clear bridge portals, spans, piers and direction arrows', () => {
    const state = bridgeTunnelWorld();
    const built = buildBridge(state, BRIDGE_FROM, BRIDGE_TO);
    expect(built.ok).toBe(true);
    const bridgeId = built.bridge!.id;
    const decidedDeckHeight = Math.max(
      state.heights[BRIDGE_FROM.y * SIZE + BRIDGE_FROM.x]!,
      state.heights[BRIDGE_TO.y * SIZE + BRIDGE_TO.x]!,
    );
    expect(built.bridge!.deckHeight).toBe(decidedDeckHeight);

    const root = createBridgeTunnelMeshes(state as BridgeTunnelRenderState)!;
    expect(root).not.toBeNull();
    expect(root.name).toBe('bridge-tunnel-meshes');
    expect(root.userData.bridgeCount).toBe(1);
    expect(root.userData.tunnelCount).toBe(0);
    expect(root.userData.bridgeIds).toEqual([bridgeId]);
    const bridgeRoot = named(root, 'bridge-meshes');
    expect(root.getObjectByName('tunnel-meshes')).toBeUndefined();

    const spanGroup = named(bridgeRoot, `bridge-mesh-${bridgeId}`) as THREE.Group;
    const spans = getBridgeRenderSpans(state as never);
    const span = spans[0]!;
    expect(spanGroup.position.x).toBeCloseTo(span.centerX, 9);
    expect(spanGroup.position.z).toBeCloseTo(span.centerZ, 9);
    expect(spanGroup.position.y).toBe(0);
    expect(spanGroup.rotation.y).toBe(0); // horizontal deck runs along local +X
    expect(spanGroup.userData).toMatchObject({
      kind: 'bridge',
      bridgeId,
      axis: 'horizontal',
      length: BRIDGE_GAP.length,
      deckTiles: BRIDGE_GAP.length,
      deckHeight: decidedDeckHeight,
    });
    expect(spanGroup.userData.from).toEqual(BRIDGE_FROM);
    expect(spanGroup.userData.to).toEqual(BRIDGE_TO);
    expect(spanGroup.userData.direction).toEqual({ x: 1, y: 0, yaw: 0 });

    // Deck, side beam, two rails and one pier per gap tile.
    const deck = named(spanGroup, 'bridge-deck') as THREE.Mesh;
    expect(namedCount(spanGroup, 'bridge-deck')).toBe(1);
    expect(namedCount(spanGroup, 'bridge-side')).toBe(1);
    expect(namedCount(spanGroup, 'bridge-rail')).toBe(2);
    expect(namedCount(spanGroup, 'bridge-pier')).toBe(BRIDGE_GAP.length);
    expect(deck.position.y).toBeCloseTo(span.deckY - BRIDGE_ROAD_STYLE.deckThickness / 2, 9);
    const deckWidth = (deck.geometry as THREE.BoxGeometry).parameters.width;
    expect(deckWidth).toBeCloseTo(span.length * TILE_SIZE, 9);

    // Gateway portals at both road ends: two posts and a cap each.
    for (const end of ['start', 'end'] as const) {
      const portal = named(spanGroup, `bridge-portal-${end}`) as THREE.Group;
      expect(namedCount(portal, 'bridge-portal-post')).toBe(2);
      expect(namedCount(portal, 'bridge-portal-cap')).toBe(1);
      expect(portal.position.y).toBeCloseTo(span.deckY, 9);
      expect(Math.abs(portal.position.x)).toBeCloseTo(span.worldLength / 2, 9);
    }
    const startPortal = named(spanGroup, 'bridge-portal-start');
    const endPortal = named(spanGroup, 'bridge-portal-end');
    expect(startPortal.position.x).toBeCloseTo(-span.worldLength / 2, 9);
    expect(endPortal.position.x).toBeCloseTo(span.worldLength / 2, 9);

    // One direction arrow per gap tile, on the deck surface, pointing east.
    for (let i = 0; i < BRIDGE_GAP.length; i++) {
      const tile = BRIDGE_GAP[i]!;
      const arrow = named(bridgeRoot, `bridge-direction-arrow-${bridgeId}-${i + 1}`);
      expect(arrow.position.x).toBeCloseTo(tileCenterX(tile.x, SIZE), 9);
      expect(arrow.position.z).toBeCloseTo(tileCenterZ(tile.y, SIZE), 9);
      expect(arrow.position.y).toBeCloseTo(span.deckY + BRIDGE_TUNNEL_MESH_STYLE.arrowLift, 9);
      expect(arrow.rotation.y).toBe(0);
      expect(arrow.userData.kind).toBe('bridge-direction');
      expect(arrow.userData.direction).toEqual({ x: 1, y: 0, yaw: 0 });
      expect(named(arrow, `bridge-direction-arrow-${bridgeId}-${i + 1}-border`)).toBeInstanceOf(THREE.Mesh);
      expect(named(arrow, `bridge-direction-arrow-${bridgeId}-${i + 1}-inner`)).toBeInstanceOf(THREE.Mesh);
    }
    expect(namedCount(bridgeRoot, 'bridge-direction-arrow')).toBe(0); // only indexed names
    expect(meshesOf(bridgeRoot).length).toBeGreaterThan(10);

    // A bridge built in the opposite direction points its arrows west.
    const reverseState = makeState({
      heights: [
        [3, 7, 0],
        [4, 7, 0],
      ],
      roads: [
        [2, 7],
        [5, 7],
      ],
    });
    const reverse = buildBridge(reverseState, { x: 5, y: 7 }, { x: 2, y: 7 });
    expect(reverse.ok).toBe(true);
    const reverseId = reverse.bridge!.id;
    const reverseRoot = createBridgeTunnelMeshes(reverseState as BridgeTunnelRenderState)!;
    const reverseSpan = named(reverseRoot, `bridge-mesh-${reverseId}`);
    expect(reverseSpan.userData.direction.x).toBe(-1);
    expect(reverseSpan.userData.direction.y).toBe(0);
    expect(reverseSpan.userData.direction.yaw).toBeCloseTo(-Math.PI, 9);
    const reverseArrow = named(reverseRoot, `bridge-direction-arrow-${reverseId}-1`);
    expect(reverseArrow.rotation.y).toBeCloseTo(-Math.PI, 9);
    const worldDir = new THREE.Vector3(1, 0, 0).applyAxisAngle(
      new THREE.Vector3(0, 1, 0),
      reverseArrow.rotation.y,
    );
    expect(worldDir.x).toBeCloseTo(-1, 9);
    expect(worldDir.z).toBeCloseTo(0, 9);
  });

  test('renders tunnel portals, mouths, tube and direction arrows', () => {
    const state = bridgeTunnelWorld();
    const built = buildTunnel(state, TUNNEL_FROM, TUNNEL_TO);
    expect(built.ok).toBe(true);
    const tunnelId = built.tunnel!.id;
    expect(built.tunnel!.portalHeight).toBe(1);
    expect(built.tunnel!.hillHeight).toBe(2);

    const root = createBridgeTunnelMeshes(state as BridgeTunnelRenderState)!;
    expect(root).not.toBeNull();
    expect(root.userData.tunnelCount).toBe(1);
    expect(root.userData.bridgeCount).toBe(0);
    expect(root.userData.tunnelIds).toEqual([tunnelId]);
    const tunnelRoot = named(root, 'tunnel-meshes');
    expect(root.getObjectByName('bridge-meshes')).toBeUndefined();

    const spanGroup = named(tunnelRoot, `tunnel-mesh-${tunnelId}`);
    const spans = getTunnelRenderSpans(state as never);
    const span = spans[0]!;
    expect(spanGroup.position.x).toBe(0);
    expect(spanGroup.position.z).toBe(0);
    expect(spanGroup.userData).toMatchObject({
      kind: 'tunnel',
      tunnelId,
      axis: 'vertical',
      length: TUNNEL_GAP.length,
      interiorTiles: TUNNEL_GAP.length,
      portalHeight: 1,
      hillHeight: 2,
    });
    expect(spanGroup.userData.from).toEqual(TUNNEL_FROM);
    expect(spanGroup.userData.to).toEqual(TUNNEL_TO);
    const expectedYaw = -Math.PI / 2; // from y=1 down to y=4 is world +Z
    expect(spanGroup.userData.direction.x).toBe(0);
    expect(spanGroup.userData.direction.y).toBe(1);
    expect(spanGroup.userData.direction.yaw).toBeCloseTo(expectedYaw, 9);

    // Two portal arches with posts, lintel, keystone cap and a dark mouth on the outer face.
    for (const endName of ['start', 'end'] as const) {
      const portal = named(spanGroup, `tunnel-portal-${endName}`) as THREE.Group;
      expect(namedCount(portal, 'tunnel-portal-post')).toBe(2);
      expect(namedCount(portal, 'tunnel-portal-lintel')).toBe(1);
      expect(namedCount(portal, 'tunnel-portal-cap')).toBe(1);
      const mouth = named(portal, 'tunnel-mouth') as THREE.Mesh;
      expect(mouth).toBeInstanceOf(THREE.Mesh);
      // Local +X points from -> to, so the start mouth faces -X and the end mouth +X.
      expect(Math.sign(mouth.position.x)).toBe(endName === 'start' ? -1 : 1);
      expect(portal.rotation.y).toBeCloseTo(expectedYaw, 9);
      expect(portal.position.y).toBeCloseTo(tileTopY(1) + TUNNEL_ROAD_STYLE.lift, 9);
    }
    const startPortal = named(spanGroup, 'tunnel-portal-start');
    const endPortal = named(spanGroup, 'tunnel-portal-end');
    expect(startPortal.position.x).toBeCloseTo(tileCenterX(TUNNEL_FROM.x, SIZE), 9);
    expect(startPortal.position.z).toBeCloseTo(tileCenterZ(TUNNEL_FROM.y, SIZE) + TILE_SIZE / 2, 9);
    expect(endPortal.position.x).toBeCloseTo(tileCenterX(TUNNEL_TO.x, SIZE), 9);
    expect(endPortal.position.z).toBeCloseTo(tileCenterZ(TUNNEL_TO.y, SIZE) - TILE_SIZE / 2, 9);

    // The dark tube runs between the portals, aligned with the travel direction.
    const tube = named(spanGroup, 'tunnel-tube') as THREE.Mesh;
    expect(tube.position.x).toBeCloseTo(span.centerX, 9);
    expect(tube.position.z).toBeCloseTo(span.centerZ, 9);
    expect(tube.position.y).toBeCloseTo(span.tubeY, 9);
    expect(tube.rotation.y).toBeCloseTo(expectedYaw, 9);
    const tubeLength = (tube.geometry as THREE.BoxGeometry).parameters.width;
    expect(tubeLength).toBeCloseTo(span.length * TILE_SIZE, 9);

    // One arrow at each portal tile, both pointing south (+Z) along the drive.
    for (const [suffix, tile] of [
      ['start', TUNNEL_FROM],
      ['end', TUNNEL_TO],
    ] as const) {
      const arrow = named(tunnelRoot, `tunnel-direction-arrow-${tunnelId}-${suffix}`);
      expect(arrow.position.x).toBeCloseTo(tileCenterX(tile.x, SIZE), 9);
      expect(arrow.position.z).toBeCloseTo(tileCenterZ(tile.y, SIZE), 9);
      expect(arrow.rotation.y).toBeCloseTo(expectedYaw, 9);
      expect(arrow.userData.kind).toBe('tunnel-direction');
      expect(arrow.userData.direction).toEqual({ x: 0, y: 1, yaw: arrow.userData.direction.yaw });
      const worldDir = new THREE.Vector3(1, 0, 0).applyAxisAngle(
        new THREE.Vector3(0, 1, 0),
        arrow.rotation.y,
      );
      expect(worldDir.x).toBeCloseTo(0, 9);
      expect(worldDir.z).toBeCloseTo(1, 9);
      const inner = named(arrow, `tunnel-direction-arrow-${tunnelId}-${suffix}-inner`) as THREE.Mesh;
      expect((inner.material as THREE.MeshBasicMaterial).color.getHex()).toBe(
        BRIDGE_TUNNEL_MESH_STYLE.arrowColor,
      );
    }
  });

  test('returns null for empty, invalid or span-free states and disposes every resource once', () => {
    const empty = makeState();
    expect(createBridgeTunnelMeshes(empty as BridgeTunnelRenderState)).toBeNull();
    const invalid = { mapSize: 4, heights: [1], roads: [false], bridges: undefined, tunnels: undefined };
    expect(createBridgeTunnelMeshes(invalid as unknown as BridgeTunnelRenderState)).toBeNull();

    // A bridge whose endpoint road was removed is invalid and draws nothing.
    const state = bridgeTunnelWorld();
    expect(buildBridge(state, BRIDGE_FROM, BRIDGE_TO).ok).toBe(true);
    state.roads[BRIDGE_FROM.y * SIZE + BRIDGE_FROM.x] = false;
    expect(createBridgeTunnelMeshes(state as BridgeTunnelRenderState)).toBeNull();
    expect(getBridgeRenderSpans(state as never)).toHaveLength(0);

    // Dispose frees each geometry and material exactly once, even where meshes share them.
    const builtState = bridgeTunnelWorld();
    expect(buildBridge(builtState, BRIDGE_FROM, BRIDGE_TO).ok).toBe(true);
    expect(buildTunnel(builtState, TUNNEL_FROM, TUNNEL_TO).ok).toBe(true);
    const root = createBridgeTunnelMeshes(builtState as BridgeTunnelRenderState)!;
    expect(root.userData.bridgeCount).toBe(1);
    expect(root.userData.tunnelCount).toBe(1);
    const holder = new THREE.Group();
    holder.add(root);
    const tracker = track(root);
    expect(tracker.geometries.size).toBeGreaterThan(10);
    expect(tracker.materials.size).toBeGreaterThan(5);

    disposeBridgeTunnelMeshes(root);
    expect(root.parent).toBeNull();
    expect(holder.children).toHaveLength(0);
    expect(root.children).toHaveLength(0);
    for (const geometry of tracker.geometries.keys()) {
      expect(tracker.countG(geometry)).toBe(1);
    }
    for (const material of tracker.materials.keys()) {
      expect(tracker.countM(material)).toBe(1);
    }
    expect(() => disposeBridgeTunnelMeshes(root)).not.toThrow();
    expect(() => disposeBridgeTunnelMeshes(null)).not.toThrow();
  });

  test('BridgeTunnelMeshLayer updates when bridges, tunnels and roads change', () => {
    const state = bridgeTunnelWorld();
    const layer = new BridgeTunnelMeshLayer();
    const scene = new THREE.Group();
    scene.add(layer.group);
    expect(layer.group.name).toBe('bridge-tunnel-layer');
    expect(layer.getSignature()).toBeNull();
    expect(layer.getContent()).toBeNull();

    // First sync records the empty layout and builds nothing.
    layer.sync(state as BridgeTunnelRenderState);
    expect(layer.getContent()).toBeNull();
    expect(layer.getSignature()).not.toBeNull();
    expect(layer.sync(state as BridgeTunnelRenderState)).toBe(false);

    // Build a bridge: the next sync adds the bridge meshes.
    const bridge = buildBridge(state, BRIDGE_FROM, BRIDGE_TO);
    expect(bridge.ok).toBe(true);
    const bridgeId = bridge.bridge!.id;
    expect(layer.sync(state as BridgeTunnelRenderState)).toBe(true);
    const firstContent = layer.getContent()!;
    expect(firstContent).not.toBeNull();
    expect(layer.group.children).toEqual([firstContent]);
    expect(firstContent.userData.bridgeCount).toBe(1);
    expect(firstContent.userData.tunnelCount).toBe(0);
    expect(named(firstContent, `bridge-mesh-${bridgeId}`)).toBeInstanceOf(THREE.Group);

    // Syncing again with no change keeps the same content object and frees nothing.
    const contentTracker = track(firstContent);
    expect(layer.sync(state as BridgeTunnelRenderState)).toBe(false);
    expect(layer.getContent()).toBe(firstContent);
    for (const geometry of contentTracker.geometries.keys()) {
      expect(contentTracker.countG(geometry)).toBe(0);
    }

    // A road edit that does not change the span layout does not rebuild the meshes.
    state.roads[0] = true;
    const oldSignature = getBridgeTunnelMeshSignature(state as BridgeTunnelRenderState);
    expect(layer.sync(state as BridgeTunnelRenderState)).toBe(false);
    expect(layer.getContent()).toBe(firstContent);

    // Build a tunnel: the sync rebuilds with both spans and disposes the old meshes.
    const tunnel = buildTunnel(state, TUNNEL_FROM, TUNNEL_TO);
    expect(tunnel.ok).toBe(true);
    const tunnelId = tunnel.tunnel!.id;
    expect(getBridgeTunnelMeshSignature(state as BridgeTunnelRenderState)).not.toBe(oldSignature);
    expect(layer.sync(state as BridgeTunnelRenderState)).toBe(true);
    const secondContent = layer.getContent()!;
    expect(secondContent).not.toBe(firstContent);
    expect(secondContent.userData.bridgeCount).toBe(1);
    expect(secondContent.userData.tunnelCount).toBe(1);
    expect(named(secondContent, `tunnel-mesh-${tunnelId}`)).toBeInstanceOf(THREE.Group);
    expect(layer.group.children).toEqual([secondContent]);
    for (const geometry of contentTracker.geometries.keys()) {
      expect(contentTracker.countG(geometry)).toBe(1);
    }

    // Bulldozing any bridge span tile removes the bridge on the next sync.
    const bulldozed = removeBridgeAtTile(state, BRIDGE_GAP[1]!.x, BRIDGE_GAP[1]!.y);
    expect(bulldozed.ok).toBe(true);
    expect(bulldozed.removed).toEqual([bridgeId]);
    const secondTracker = track(secondContent);
    expect(layer.sync(state as BridgeTunnelRenderState)).toBe(true);
    const thirdContent = layer.getContent()!;
    expect(thirdContent.userData.bridgeCount).toBe(0);
    expect(thirdContent.userData.tunnelCount).toBe(1);
    expect(thirdContent.getObjectByName(`bridge-mesh-${bridgeId}`)).toBeUndefined();
    expect(named(thirdContent, `tunnel-mesh-${tunnelId}`)).toBeInstanceOf(THREE.Group);
    for (const geometry of secondTracker.geometries.keys()) {
      expect(secondTracker.countG(geometry)).toBe(1);
    }

    // Removing the road at the tunnel portal invalidates the tunnel and clears content.
    state.roads[TUNNEL_FROM.y * SIZE + TUNNEL_FROM.x] = false;
    const thirdTracker = track(thirdContent);
    expect(layer.sync(state as BridgeTunnelRenderState)).toBe(true);
    expect(layer.getContent()).toBeNull();
    expect(layer.group.children).toHaveLength(0);
    for (const geometry of thirdTracker.geometries.keys()) {
      expect(thirdTracker.countG(geometry)).toBe(1);
    }

    // The invalid span is still stored, so clear it like a bulldoze does before rebuilding.
    expect(removeTunnel(state, tunnelId).removed).toEqual([tunnelId]);
    // Restore the road and build a fresh tunnel; removing it by id clears content again.
    state.roads[TUNNEL_FROM.y * SIZE + TUNNEL_FROM.x] = true;
    const secondTunnel = buildTunnel(state, TUNNEL_FROM, TUNNEL_TO);
    expect(secondTunnel.ok).toBe(true);
    expect(layer.sync(state as BridgeTunnelRenderState)).toBe(true);
    const fourthContent = layer.getContent()!;
    expect(fourthContent.userData.tunnelIds).toEqual([secondTunnel.tunnel!.id]);
    const removed = removeTunnel(state, secondTunnel.tunnel!.id);
    expect(removed.ok).toBe(true);
    expect(removed.removed).toEqual([secondTunnel.tunnel!.id]);
    expect(layer.sync(state as BridgeTunnelRenderState)).toBe(true);
    expect(layer.getContent()).toBeNull();

    // Dispose frees any remaining content and detaches the layer.
    expect(buildBridge(state, BRIDGE_FROM, BRIDGE_TO).ok).toBe(true);
    expect(layer.sync(state as BridgeTunnelRenderState)).toBe(true);
    const lastContent = layer.getContent()!;
    const lastTracker = track(lastContent);
    layer.dispose();
    expect(layer.getContent()).toBeNull();
    expect(layer.getSignature()).toBeNull();
    expect(layer.group.children).toHaveLength(0);
    expect(layer.group.parent).toBeNull();
    expect(scene.children).toHaveLength(0);
    for (const geometry of lastTracker.geometries.keys()) {
      expect(lastTracker.countG(geometry)).toBe(1);
    }
    expect(() => layer.dispose()).not.toThrow();
    expect(BRIDGE_RULES.maxSpan).toBeGreaterThanOrEqual(BRIDGE_GAP.length);
  });
});
