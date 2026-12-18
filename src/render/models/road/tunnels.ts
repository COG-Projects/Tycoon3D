import * as THREE from 'three';
import {
  sanitizeTunnelState,
  tunnelGapTiles,
  type TunnelAxis,
} from '../../../sim/roads/tunnels';
import type { GameState, TileCoord } from '../../../sim/types';
import { TILE_SIZE } from '../../constants';
import { tileCenterX, tileCenterZ, tileTopY } from '../../coords';

// RD-004 tunnel road models. Visual-only: reads state.tunnels, heights and roads and
// never writes simulation state.
//
// Pure layout (getTunnelRenderSpans) turns each valid tunnel span into world positions
// for its two portals, interior tiles and underground tube. createTunnelRoadMeshes
// builds one group per tunnel with two portal arches (two posts and a lintel each) and
// one dark interior tube between them. Invalid or out-of-bounds spans are ignored. The
// mesh builder returns null when there is nothing to draw.

export type TunnelRenderState = Pick<GameState, 'mapSize' | 'heights' | 'roads' | 'tunnels'>;

export const TUNNEL_ROAD_STYLE = Object.freeze({
  portalColor: 0x57534e,
  archColor: 0x78716c,
  tubeColor: 0x1f2937,
  roadWidth: TILE_SIZE * 0.82,
  portalDepth: 0.16,
  postWidth: 0.12,
  postHeight: 0.55,
  lintelHeight: 0.16,
  tubeWidth: TILE_SIZE * 0.66,
  tubeHeight: 0.3,
  // Tube top sits this far below the portal road surface.
  tubeDrop: 0.12,
  // Lift of the portal arch base above the terrain.
  lift: 0.02,
});

export interface TunnelPortalPosition {
  readonly tile: Readonly<TileCoord>;
  readonly worldX: number;
  readonly worldY: number;
  readonly worldZ: number;
  // Yaw around world Y for the arch: local Z runs across the road opening.
  readonly rotationY: number;
}

export interface TunnelRenderSpan {
  readonly tunnelId: number;
  readonly axis: TunnelAxis;
  readonly from: Readonly<TileCoord>;
  readonly to: Readonly<TileCoord>;
  // Interior tiles, in travel order from -> to.
  readonly tiles: readonly Readonly<TileCoord>[];
  readonly length: number;
  readonly portalHeight: number;
  readonly hillHeight: number;
  // World Y of the portal road surface.
  readonly mouthY: number;
  readonly startPortal: TunnelPortalPosition;
  readonly endPortal: TunnelPortalPosition;
  readonly centerX: number;
  readonly centerZ: number;
  readonly rotationY: number;
  readonly worldLength: number;
  // World Y of the underground tube center.
  readonly tubeY: number;
}

function freezeTile(tile: TileCoord): Readonly<TileCoord> {
  return Object.freeze({ x: tile.x, y: tile.y });
}

function validRenderState(state: TunnelRenderState): boolean {
  if (!state || typeof state !== 'object') return false;
  const size = state.mapSize;
  if (!Number.isInteger(size) || size < 1) return false;
  const count = size * size;
  if (!Array.isArray(state.heights) || !Array.isArray(state.roads)) return false;
  return state.heights.length === count && state.roads.length === count;
}

// Pure layout for all valid tunnel spans, in id order. Never throws; bad state gives [].
export function getTunnelRenderSpans(
  state: TunnelRenderState,
): readonly TunnelRenderSpan[] {
  if (!validRenderState(state)) return Object.freeze([]);
  const size = state.mapSize;
  const checked = sanitizeTunnelState(state.tunnels, size, state.heights, state.roads);
  if (!checked || checked.tunnels.length === 0) return Object.freeze([]);
  const spans: TunnelRenderSpan[] = [];
  const style = TUNNEL_ROAD_STYLE;
  for (const span of checked.tunnels) {
    const tiles = tunnelGapTiles(span.from, span.to);
    if (tiles.length === 0) continue;
    const rotationY = span.axis === 'horizontal' ? 0 : Math.PI / 2;
    const mouthY = tileTopY(span.portalHeight) + style.lift;
    const dx = Math.sign(span.to.x - span.from.x);
    const dy = Math.sign(span.to.y - span.from.y);
    const half = TILE_SIZE / 2;
    const startPortal: TunnelPortalPosition = Object.freeze({
      tile: freezeTile(span.from),
      worldX: tileCenterX(span.from.x, size) + dx * half,
      worldY: mouthY,
      worldZ: tileCenterZ(span.from.y, size) + dy * half,
      rotationY,
    });
    const endPortal: TunnelPortalPosition = Object.freeze({
      tile: freezeTile(span.to),
      worldX: tileCenterX(span.to.x, size) - dx * half,
      worldY: mouthY,
      worldZ: tileCenterZ(span.to.y, size) - dy * half,
      rotationY,
    });
    spans.push(
      Object.freeze({
        tunnelId: span.id,
        axis: span.axis,
        from: freezeTile(span.from),
        to: freezeTile(span.to),
        tiles: Object.freeze(tiles.map(freezeTile)),
        length: span.length,
        portalHeight: span.portalHeight,
        hillHeight: span.hillHeight,
        mouthY,
        startPortal,
        endPortal,
        centerX: (startPortal.worldX + endPortal.worldX) / 2,
        centerZ: (startPortal.worldZ + endPortal.worldZ) / 2,
        rotationY,
        worldLength: span.length * TILE_SIZE,
        tubeY: mouthY - style.tubeDrop - style.tubeHeight / 2,
      }),
    );
  }
  return Object.freeze(spans);
}

function buildPortal(
  portal: TunnelPortalPosition,
  portalMaterial: THREE.Material,
  archMaterial: THREE.Material,
  style: typeof TUNNEL_ROAD_STYLE,
): THREE.Group {
  const portalGroup = new THREE.Group();
  portalGroup.name = 'tunnel-portal';
  portalGroup.position.set(portal.worldX, portal.worldY, portal.worldZ);
  portalGroup.rotation.y = portal.rotationY;

  const postLateral = style.roadWidth / 2 + style.postWidth / 2;
  for (const sideSign of [-1, 1]) {
    const post = new THREE.Mesh(
      new THREE.BoxGeometry(style.portalDepth, style.postHeight, style.postWidth),
      portalMaterial,
    );
    post.name = 'tunnel-post';
    post.position.set(0, style.postHeight / 2, sideSign * postLateral);
    portalGroup.add(post);
  }
  const lintel = new THREE.Mesh(
    new THREE.BoxGeometry(
      style.portalDepth,
      style.lintelHeight,
      style.roadWidth + style.postWidth * 2,
    ),
    archMaterial,
  );
  lintel.name = 'tunnel-lintel';
  lintel.position.set(0, style.postHeight + style.lintelHeight / 2, 0);
  portalGroup.add(lintel);
  return portalGroup;
}

// Build the visual tunnel group: one span group per valid tunnel with two portal arches
// and one dark underground tube. Returns null when there is nothing to draw.
export function createTunnelRoadMeshes(state: TunnelRenderState): THREE.Group | null {
  const spans = getTunnelRenderSpans(state);
  if (spans.length === 0) return null;
  const style = TUNNEL_ROAD_STYLE;
  const portalMaterial = new THREE.MeshLambertMaterial({ color: style.portalColor });
  const archMaterial = new THREE.MeshLambertMaterial({ color: style.archColor });
  const tubeMaterial = new THREE.MeshLambertMaterial({ color: style.tubeColor });
  const group = new THREE.Group();
  group.name = 'tunnel-road-models';
  let interiorTileCount = 0;

  for (const span of spans) {
    const spanGroup = new THREE.Group();
    spanGroup.name = `tunnel-span-${span.tunnelId}`;
    spanGroup.userData = Object.freeze({
      tunnelId: span.tunnelId,
      axis: span.axis,
      length: span.length,
      interiorTiles: span.tiles.length,
      portalHeight: span.portalHeight,
      hillHeight: span.hillHeight,
    });

    spanGroup.add(buildPortal(span.startPortal, portalMaterial, archMaterial, style));
    spanGroup.add(buildPortal(span.endPortal, portalMaterial, archMaterial, style));

    const tube = new THREE.Mesh(
      new THREE.BoxGeometry(
        span.length * TILE_SIZE,
        style.tubeHeight,
        style.tubeWidth,
      ),
      tubeMaterial,
    );
    tube.name = 'tunnel-tube';
    tube.position.set(span.centerX, span.tubeY, span.centerZ);
    tube.rotation.y = span.rotationY;
    spanGroup.add(tube);

    interiorTileCount += span.tiles.length;
    group.add(spanGroup);
  }

  group.userData = Object.freeze({
    tunnelCount: spans.length,
    portalCount: spans.length * 2,
    interiorTileCount,
    tunnelIds: Object.freeze(spans.map((span) => span.tunnelId)),
  });
  return group;
}

// Free every geometry and material in the group and clear its children. Safe on null.
export function disposeTunnelRoadMeshes(group: THREE.Group | null | undefined): void {
  if (!group) return;
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) entry.dispose();
    } else if (material) {
      material.dispose();
    }
  });
  group.clear();
}
