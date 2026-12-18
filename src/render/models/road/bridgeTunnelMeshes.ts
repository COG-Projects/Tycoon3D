import * as THREE from 'three';
import type { TileCoord } from '../../../sim/types';
import { TILE_SIZE } from '../../constants';
import { tileCenterX, tileCenterZ, tileTopY } from '../../coords';
import {
  BRIDGE_ROAD_STYLE,
  getBridgeRenderSpans,
  type BridgeRenderSpan,
  type BridgeRenderState,
} from './bridges';
import {
  TUNNEL_ROAD_STYLE,
  getTunnelRenderSpans,
  type TunnelPortalPosition,
  type TunnelRenderSpan,
  type TunnelRenderState,
} from './tunnels';

// VIS-012 bridge and tunnel road meshes. Visual-only: reads map terrain, road tiles and
// the RD-003 bridge / RD-004 tunnel state; never writes simulation state.
//
// Every valid span from the RD-003/RD-004 layout gets clear portals, a readable span
// and yellow direction arrows that point from the span's `from` end to its `to` end:
// - Bridges: grey deck, dark side beam and white rails over one pier per gap tile, plus
//   a gateway portal (two posts and a cap) at both road ends and one deck arrow on every
//   gap tile.
// - Tunnels: a dark tube between two portal arches (posts, lintel and keystone cap), a
//   dark tunnel mouth on the outer portal face, and one road arrow on each portal tile.
//
// BridgeTunnelMeshLayer keeps the meshes in sync with the state. It rebuilds only when
// the span layout changes (bridge or tunnel built/removed, or a road tile that made a
// span valid is built or removed). Unrelated road edits keep the existing meshes.

export type BridgeTunnelRenderState = BridgeRenderState & TunnelRenderState;

export const BRIDGE_TUNNEL_MESH_STYLE = Object.freeze({
  // Bridge end portals (gateways).
  bridgePortalColor: 0x57534e,
  bridgePortalCapColor: 0xf3f4f6,
  bridgePortalWidth: 0.15,
  bridgePortalHeight: 0.7,
  bridgePortalCapHeight: 0.12,
  // Tunnel portal details.
  tunnelPortalCapColor: 0xf3f4f6,
  tunnelCapHeight: 0.085,
  tunnelMouthDepth: 0.03,
  // Direction arrows on the deck and the road at the portals.
  arrowColor: 0xfacc15,
  arrowBorderColor: 0x1f2937,
  arrowLength: 0.44,
  arrowWidth: 0.28,
  arrowLift: 0.04,
  arrowBorderScale: 1.32,
  arrowBorderDrop: 0.006,
});

export interface SpanDirection {
  // Tile-space step from the from end to the to end, one axis is 0.
  readonly x: number;
  readonly y: number;
  // Yaw around world Y so a local +X direction arrow points from -> to.
  readonly yaw: number;
}

// Direction from one end tile to the other. Zero for equal tiles.
export function spanDirection(from: TileCoord, to: TileCoord): SpanDirection {
  const x = Math.sign(to.x - from.x);
  const y = Math.sign(to.y - from.y);
  const rawYaw = Math.atan2(-y, x);
  return Object.freeze({ x, y, yaw: rawYaw === 0 ? 0 : rawYaw });
}

function freezeTile(tile: TileCoord): { readonly x: number; readonly y: number } {
  return Object.freeze({ x: tile.x, y: tile.y });
}

function freezeDirection(direction: SpanDirection): SpanDirection {
  return Object.freeze({ x: direction.x, y: direction.y, yaw: direction.yaw });
}

// Flat arrow geometry in the XZ plane, pointing +X and centered on the origin.
function createArrowGeometry(length: number, width: number): THREE.BufferGeometry {
  const halfLength = length / 2;
  const headLength = length * 0.44;
  const shaftEnd = halfLength - headLength;
  const shaftHalf = width * 0.3;
  const headHalf = width / 2;
  const tail = -halfLength;
  const points: Array<[number, number]> = [];
  const pushTri = (a: [number, number], b: [number, number], c: [number, number]): void => {
    points.push(a, b, c);
  };
  // Shaft quad.
  pushTri([tail, -shaftHalf], [shaftEnd, -shaftHalf], [shaftEnd, shaftHalf]);
  pushTri([tail, -shaftHalf], [shaftEnd, shaftHalf], [tail, shaftHalf]);
  // Head triangle.
  pushTri([shaftEnd + 0.01, -headHalf], [halfLength, 0], [shaftEnd + 0.01, headHalf]);

  const positions: number[] = [];
  for (const [x, z] of points) positions.push(x, 0, z);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

// One direction arrow: a dark border arrow under a yellow arrow, lying flat at y = 0.
function createDirectionArrow(name: string): THREE.Group {
  const style = BRIDGE_TUNNEL_MESH_STYLE;
  const group = new THREE.Group();
  group.name = name;

  const border = new THREE.Mesh(
    createArrowGeometry(style.arrowLength * style.arrowBorderScale, style.arrowWidth * style.arrowBorderScale),
    new THREE.MeshBasicMaterial({ color: style.arrowBorderColor, side: THREE.DoubleSide }),
  );
  border.name = `${name}-border`;
  border.position.y = -style.arrowBorderDrop;
  group.add(border);

  const inner = new THREE.Mesh(
    createArrowGeometry(style.arrowLength, style.arrowWidth),
    new THREE.MeshBasicMaterial({ color: style.arrowColor, side: THREE.DoubleSide }),
  );
  inner.name = `${name}-inner`;
  group.add(inner);
  return group;
}

interface SpanMaterials {
  readonly deck: THREE.MeshLambertMaterial;
  readonly side: THREE.MeshLambertMaterial;
  readonly rail: THREE.MeshLambertMaterial;
  readonly pier: THREE.MeshLambertMaterial;
  readonly portal: THREE.MeshLambertMaterial;
  readonly cap: THREE.MeshLambertMaterial;
}

function createBridgeMaterials(): SpanMaterials {
  const style = BRIDGE_ROAD_STYLE;
  const meshStyle = BRIDGE_TUNNEL_MESH_STYLE;
  return {
    deck: new THREE.MeshLambertMaterial({ color: style.deckColor }),
    side: new THREE.MeshLambertMaterial({ color: style.sideColor }),
    rail: new THREE.MeshLambertMaterial({ color: style.railColor }),
    pier: new THREE.MeshLambertMaterial({ color: style.pierColor }),
    portal: new THREE.MeshLambertMaterial({ color: meshStyle.bridgePortalColor }),
    cap: new THREE.MeshLambertMaterial({ color: meshStyle.bridgePortalCapColor }),
  };
}

function buildBridgePortal(
  endSign: number,
  endName: 'start' | 'end',
  span: BridgeRenderSpan,
  materials: SpanMaterials,
): THREE.Group {
  const style = BRIDGE_ROAD_STYLE;
  const meshStyle = BRIDGE_TUNNEL_MESH_STYLE;
  const portal = new THREE.Group();
  portal.name = `bridge-portal-${endName}`;
  // Span-local X runs along the deck; the deck top is at world Y = span.deckY.
  portal.position.set(endSign * (span.worldLength / 2), span.deckY, 0);

  const lateral = style.roadWidth / 2 + meshStyle.bridgePortalWidth / 2;
  const postGeometry = new THREE.BoxGeometry(
    meshStyle.bridgePortalWidth,
    meshStyle.bridgePortalHeight,
    meshStyle.bridgePortalWidth,
  );
  for (const sideSign of [-1, 1]) {
    const post = new THREE.Mesh(postGeometry, materials.portal);
    post.name = 'bridge-portal-post';
    post.position.set(0, meshStyle.bridgePortalHeight / 2, sideSign * lateral);
    portal.add(post);
  }
  const cap = new THREE.Mesh(
    new THREE.BoxGeometry(
      meshStyle.bridgePortalWidth * 1.5,
      meshStyle.bridgePortalCapHeight,
      style.roadWidth + meshStyle.bridgePortalWidth * 2 + 0.1,
    ),
    materials.cap,
  );
  cap.name = 'bridge-portal-cap';
  cap.position.set(0, meshStyle.bridgePortalHeight + meshStyle.bridgePortalCapHeight / 2, 0);
  portal.add(cap);
  return portal;
}

function buildBridgeSpan(
  span: BridgeRenderSpan,
  heights: readonly number[],
  size: number,
  parent: THREE.Group,
): void {
  const style = BRIDGE_ROAD_STYLE;
  const direction = spanDirection(span.from, span.to);
  const spanGroup = new THREE.Group();
  spanGroup.name = `bridge-mesh-${span.bridgeId}`;
  spanGroup.position.set(span.centerX, 0, span.centerZ);
  spanGroup.rotation.y = span.rotationY;
  spanGroup.userData = Object.freeze({
    kind: 'bridge',
    bridgeId: span.bridgeId,
    axis: span.axis,
    length: span.length,
    deckTiles: span.tiles.length,
    deckHeight: span.deckHeight,
    from: freezeTile(span.from),
    to: freezeTile(span.to),
    direction: freezeDirection(direction),
  });

  const materials = createBridgeMaterials();

  // Deck and dark side beam under it. The deck top sits at deckY.
  const deck = new THREE.Mesh(
    new THREE.BoxGeometry(span.worldLength, style.deckThickness, style.roadWidth),
    materials.deck,
  );
  deck.name = 'bridge-deck';
  deck.position.set(0, span.deckY - style.deckThickness / 2, 0);
  spanGroup.add(deck);

  const side = new THREE.Mesh(
    new THREE.BoxGeometry(span.worldLength, style.deckThickness * 0.6, style.roadWidth * 0.96),
    materials.side,
  );
  side.name = 'bridge-side';
  side.position.set(0, span.deckY - style.deckThickness * 1.15, 0);
  spanGroup.add(side);

  // White rails on both deck edges.
  const railLateral = style.roadWidth / 2 + style.railWidth / 2;
  for (const sideSign of [-1, 1]) {
    const rail = new THREE.Mesh(
      new THREE.BoxGeometry(span.worldLength, style.railHeight, style.railWidth),
      materials.rail,
    );
    rail.name = 'bridge-rail';
    rail.position.set(0, span.deckY + style.railHeight / 2, sideSign * railLateral);
    spanGroup.add(rail);
  }

  // Gateway portals at the two road ends.
  spanGroup.add(buildBridgePortal(-1, 'start', span, materials));
  spanGroup.add(buildBridgePortal(1, 'end', span, materials));

  // One pier per interior gap tile, from the ground below up to the deck underside.
  const firstX = -(span.length - 1) * TILE_SIZE * 0.5;
  for (let i = 0; i < span.tiles.length; i++) {
    const tile = span.tiles[i]!;
    const groundHeight = heights[tile.y * size + tile.x] ?? 0;
    const groundY = tileTopY(groundHeight);
    const deckBottom = span.deckY - style.deckThickness;
    const pierHeight = Math.max(0.05, deckBottom - groundY);
    const pier = new THREE.Mesh(
      new THREE.BoxGeometry(style.pierWidth, pierHeight, style.roadWidth * 0.55),
      materials.pier,
    );
    pier.name = 'bridge-pier';
    pier.position.set(firstX + i * TILE_SIZE, groundY + pierHeight / 2, 0);
    spanGroup.add(pier);
  }

  parent.add(spanGroup);

  // One direction arrow on every gap tile, pointing from -> to in world space.
  const arrowY = span.deckY + BRIDGE_TUNNEL_MESH_STYLE.arrowLift;
  for (let i = 0; i < span.tiles.length; i++) {
    const tile = span.tiles[i]!;
    const arrow = createDirectionArrow(`bridge-direction-arrow-${span.bridgeId}-${i + 1}`);
    arrow.position.set(tileCenterX(tile.x, size), arrowY, tileCenterZ(tile.y, size));
    arrow.rotation.y = direction.yaw;
    arrow.userData = Object.freeze({
      kind: 'bridge-direction',
      bridgeId: span.bridgeId,
      tile: freezeTile(tile),
      direction: freezeDirection(direction),
    });
    parent.add(arrow);
  }
}

interface TunnelMaterials {
  readonly portal: THREE.MeshLambertMaterial;
  readonly arch: THREE.MeshLambertMaterial;
  readonly tube: THREE.MeshLambertMaterial;
  readonly cap: THREE.MeshLambertMaterial;
  readonly mouth: THREE.MeshLambertMaterial;
}

function createTunnelMaterials(): TunnelMaterials {
  const style = TUNNEL_ROAD_STYLE;
  const meshStyle = BRIDGE_TUNNEL_MESH_STYLE;
  return {
    portal: new THREE.MeshLambertMaterial({ color: style.portalColor }),
    arch: new THREE.MeshLambertMaterial({ color: style.archColor }),
    tube: new THREE.MeshLambertMaterial({ color: style.tubeColor }),
    cap: new THREE.MeshLambertMaterial({ color: meshStyle.tunnelPortalCapColor }),
    mouth: new THREE.MeshLambertMaterial({ color: style.tubeColor }),
  };
}

// Portal arch for one tunnel end. The portal group is rotated so local +X points from
// the from portal to the to portal; the dark mouth sits on the outer face.
function buildTunnelPortal(
  portal: TunnelPortalPosition,
  isStart: boolean,
  yaw: number,
  materials: TunnelMaterials,
): THREE.Group {
  const style = TUNNEL_ROAD_STYLE;
  const meshStyle = BRIDGE_TUNNEL_MESH_STYLE;
  const group = new THREE.Group();
  group.name = isStart ? 'tunnel-portal-start' : 'tunnel-portal-end';
  group.position.set(portal.worldX, portal.worldY, portal.worldZ);
  group.rotation.y = yaw;

  const lateral = style.roadWidth / 2 + style.postWidth / 2;
  for (const sideSign of [-1, 1]) {
    const post = new THREE.Mesh(
      new THREE.BoxGeometry(style.portalDepth, style.postHeight, style.postWidth),
      materials.portal,
    );
    post.name = 'tunnel-portal-post';
    post.position.set(0, style.postHeight / 2, sideSign * lateral);
    group.add(post);
  }
  const lintel = new THREE.Mesh(
    new THREE.BoxGeometry(
      style.portalDepth,
      style.lintelHeight,
      style.roadWidth + style.postWidth * 2,
    ),
    materials.arch,
  );
  lintel.name = 'tunnel-portal-lintel';
  lintel.position.set(0, style.postHeight + style.lintelHeight / 2, 0);
  group.add(lintel);

  const cap = new THREE.Mesh(
    new THREE.BoxGeometry(
      style.portalDepth + 0.06,
      meshStyle.tunnelCapHeight,
      style.roadWidth * 0.46,
    ),
    materials.cap,
  );
  cap.name = 'tunnel-portal-cap';
  cap.position.set(0, style.postHeight + style.lintelHeight + meshStyle.tunnelCapHeight / 2, 0);
  group.add(cap);

  const mouth = new THREE.Mesh(
    new THREE.BoxGeometry(
      meshStyle.tunnelMouthDepth,
      style.postHeight * 0.78,
      style.roadWidth * 0.94,
    ),
    materials.mouth,
  );
  mouth.name = 'tunnel-mouth';
  mouth.position.set(
    (isStart ? -1 : 1) * (style.portalDepth / 2 + meshStyle.tunnelMouthDepth / 2 + 0.004),
    style.postHeight * 0.41,
    0,
  );
  group.add(mouth);
  return group;
}

function buildTunnelSpan(
  span: TunnelRenderSpan,
  heights: readonly number[],
  size: number,
  parent: THREE.Group,
): void {
  const style = TUNNEL_ROAD_STYLE;
  const direction = spanDirection(span.from, span.to);
  const spanGroup = new THREE.Group();
  spanGroup.name = `tunnel-mesh-${span.tunnelId}`;
  spanGroup.userData = Object.freeze({
    kind: 'tunnel',
    tunnelId: span.tunnelId,
    axis: span.axis,
    length: span.length,
    interiorTiles: span.tiles.length,
    portalHeight: span.portalHeight,
    hillHeight: span.hillHeight,
    from: freezeTile(span.from),
    to: freezeTile(span.to),
    direction: freezeDirection(direction),
  });
  const materials = createTunnelMaterials();

  spanGroup.add(buildTunnelPortal(span.startPortal, true, direction.yaw, materials));
  spanGroup.add(buildTunnelPortal(span.endPortal, false, direction.yaw, materials));

  // Dark underground tube between the two portals.
  const tube = new THREE.Mesh(
    new THREE.BoxGeometry(span.length * TILE_SIZE, style.tubeHeight, style.tubeWidth),
    materials.tube,
  );
  tube.name = 'tunnel-tube';
  tube.position.set(span.centerX, span.tubeY, span.centerZ);
  tube.rotation.y = direction.yaw;
  spanGroup.add(tube);

  parent.add(spanGroup);

  // Direction arrows on the road at both portal tiles, pointing from -> to.
  const arrowY = tileTopY(span.portalHeight) + BRIDGE_TUNNEL_MESH_STYLE.arrowLift + 0.015;
  const ends: ReadonlyArray<readonly [string, TileCoord]> = [
    ['start', span.from],
    ['end', span.to],
  ];
  for (const [endName, tile] of ends) {
    const arrow = createDirectionArrow(`tunnel-direction-arrow-${span.tunnelId}-${endName}`);
    const height = heights[tile.y * size + tile.x] ?? span.portalHeight;
    arrow.position.set(tileCenterX(tile.x, size), Math.max(arrowY, tileTopY(height) + 0.05), tileCenterZ(tile.y, size));
    arrow.rotation.y = direction.yaw;
    arrow.userData = Object.freeze({
      kind: 'tunnel-direction',
      tunnelId: span.tunnelId,
      tile: freezeTile(tile),
      direction: freezeDirection(direction),
    });
    parent.add(arrow);
  }
}

// Build the enhanced bridge and tunnel meshes for a state. Returns null when there are no
// valid spans. The returned root has 'bridge-meshes' and 'tunnel-meshes' children.
export function createBridgeTunnelMeshes(state: BridgeTunnelRenderState): THREE.Group | null {
  if (!state || !Number.isInteger(state.mapSize) || state.mapSize < 1) return null;
  if (!Array.isArray(state.heights) || !Array.isArray(state.roads)) return null;
  const size = state.mapSize;
  if (state.heights.length !== size * size || state.roads.length !== size * size) return null;

  const bridges = getBridgeRenderSpans(state);
  const tunnels = getTunnelRenderSpans(state);
  if (bridges.length === 0 && tunnels.length === 0) return null;

  const root = new THREE.Group();
  root.name = 'bridge-tunnel-meshes';

  if (bridges.length > 0) {
    const bridgeRoot = new THREE.Group();
    bridgeRoot.name = 'bridge-meshes';
    for (const span of bridges) buildBridgeSpan(span, state.heights, size, bridgeRoot);
    root.add(bridgeRoot);
  }
  if (tunnels.length > 0) {
    const tunnelRoot = new THREE.Group();
    tunnelRoot.name = 'tunnel-meshes';
    for (const span of tunnels) buildTunnelSpan(span, state.heights, size, tunnelRoot);
    root.add(tunnelRoot);
  }

  root.userData = Object.freeze({
    bridgeCount: bridges.length,
    tunnelCount: tunnels.length,
    bridgeIds: Object.freeze(bridges.map((span) => span.bridgeId)),
    tunnelIds: Object.freeze(tunnels.map((span) => span.tunnelId)),
  });
  return root;
}

// Stable signature of the current valid span layout. Changes when a bridge or tunnel is
// built or removed, or when a road tile that a span depends on changes.
export function getBridgeTunnelMeshSignature(state: BridgeTunnelRenderState): string {
  const bridges = getBridgeRenderSpans(state);
  const tunnels = getTunnelRenderSpans(state);
  const bridgeKeys = bridges.map((span) =>
    [
      span.bridgeId,
      span.axis,
      span.from.x,
      span.from.y,
      span.to.x,
      span.to.y,
      span.length,
      span.deckHeight,
      span.deckY.toFixed(4),
      span.centerX.toFixed(4),
      span.centerZ.toFixed(4),
    ].join(':'),
  );
  const tunnelKeys = tunnels.map((span) =>
    [
      span.tunnelId,
      span.axis,
      span.from.x,
      span.from.y,
      span.to.x,
      span.to.y,
      span.length,
      span.portalHeight,
      span.hillHeight,
      span.mouthY.toFixed(4),
      span.centerX.toFixed(4),
      span.centerZ.toFixed(4),
    ].join(':'),
  );
  return JSON.stringify({ size: state.mapSize, bridges: bridgeKeys, tunnels: tunnelKeys });
}

// Free every geometry and material under a bridge/tunnel mesh root (each resource once).
export function disposeBridgeTunnelMeshes(group: THREE.Group | null | undefined): void {
  if (!group) return;
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    geometries.add(mesh.geometry);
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

// Keeps bridge and tunnel meshes in step with the state. sync() rebuilds only when the
// valid span layout signature changes; an unchanged layout leaves the meshes untouched.
export class BridgeTunnelMeshLayer {
  readonly group = new THREE.Group();
  private content: THREE.Group | null = null;
  private signature: string | null = null;

  constructor() {
    this.group.name = 'bridge-tunnel-layer';
  }

  // Sync with the state. Returns true when the meshes were rebuilt or removed.
  sync(state: BridgeTunnelRenderState): boolean {
    const nextSignature = getBridgeTunnelMeshSignature(state);
    if (nextSignature === this.signature) return false;
    this.signature = nextSignature;

    if (this.content) {
      this.group.remove(this.content);
      disposeBridgeTunnelMeshes(this.content);
      this.content = null;
    }
    const built = createBridgeTunnelMeshes(state);
    if (built) {
      this.content = built;
      this.group.add(built);
    }
    return true;
  }

  // Current mesh root, or null when there are no valid spans.
  getContent(): THREE.Group | null {
    return this.content;
  }

  // Signature of the last synced layout, or null before the first sync.
  getSignature(): string | null {
    return this.signature;
  }

  // Free the meshes and remove the layer from its parent.
  dispose(): void {
    if (this.content) {
      this.group.remove(this.content);
      disposeBridgeTunnelMeshes(this.content);
      this.content = null;
    }
    this.signature = null;
    this.group.clear();
    this.group.removeFromParent();
  }
}
