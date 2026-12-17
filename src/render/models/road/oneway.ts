import * as THREE from 'three';
import type { RoadDirection } from '../../../sim/roads/graph';
import { sanitizeOneWayState } from '../../../sim/roads/oneway';
import type { GameState, TileCoord } from '../../../sim/types';
import { tileCenterX, tileCenterZ, tileTopY } from '../../coords';

// RD-005 one-way road arrow overlay. Visual-only, reads state.oneWay and never writes it.
//
// Each one-way tile rule gets a bright amber arrow at the tile center. Each one-way edge
// mark gets an arrow at the midpoint between its two road tiles. Every arrow has a dark
// border underneath so it stays readable on light and dark road textures. Arrows lie
// above the road markings (tileTopY + lift) and point along the allowed travel direction:
// east +X, south +Z, west -X, north -Z.

export type OneWayRenderState = Pick<GameState, 'mapSize' | 'heights' | 'roads' | 'oneWay'>;

export const ONE_WAY_ROAD_STYLE = Object.freeze({
  arrowColor: 0xfacc15,
  borderColor: 0x1f2937,
  arrowLength: 0.46,
  arrowWidth: 0.3,
  shaftWidth: 0.11,
  headLength: 0.2,
  borderScale: 1.28,
  // Above the road surface (+0.03) and road center markings (+0.042).
  lift: 0.06,
  borderDrop: 0.006,
});

export interface OneWayMarkerData {
  readonly kind: 'tile' | 'edge';
  // Anchor tile: the marked tile for tile rules, the allowed origin tile for edge marks.
  readonly tile: TileCoord;
  readonly from: TileCoord | null;
  readonly to: TileCoord | null;
  readonly direction: RoadDirection;
  // Rotation around world Y so a local +X arrow points along the road direction.
  readonly rotationY: number;
  readonly worldX: number;
  readonly worldY: number;
  readonly worldZ: number;
}

const MARKER_OFFSETS: Record<RoadDirection, readonly [number, number]> = {
  north: [0, -1],
  east: [1, 0],
  south: [0, 1],
  west: [-1, 0],
};

// Yaw in radians for a local arrow pointing +X (east) to face the road direction.
export function oneWayDirectionYaw(direction: RoadDirection): number {
  switch (direction) {
    case 'east':
      return 0;
    case 'south':
      return -Math.PI / 2;
    case 'west':
      return Math.PI;
    case 'north':
      return Math.PI / 2;
  }
}

function freezeCoord(coord: TileCoord): Readonly<TileCoord> {
  return Object.freeze({ x: coord.x, y: coord.y });
}

function heightAt(state: OneWayRenderState, x: number, y: number): number | null {
  const height = state.heights[y * state.mapSize + x];
  return typeof height === 'number' && Number.isFinite(height) && height > 0 ? height : null;
}

// Pure marker layout for tests, labels and the mesh builder. Invalid/out-of-bounds one-way
// marks and marks on missing roads/heights are ignored. Returns a frozen list in a stable
// order: tile rules first, then edge marks.
export function getOneWayMarkerData(
  state: OneWayRenderState,
): readonly OneWayMarkerData[] {
  if (!state || !Number.isInteger(state.mapSize) || state.mapSize < 1) return Object.freeze([]);
  if (!Array.isArray(state.heights) || !Array.isArray(state.roads)) return Object.freeze([]);
  const size = state.mapSize;
  if (state.heights.length !== size * size || state.roads.length !== size * size) {
    return Object.freeze([]);
  }
  const oneWay = sanitizeOneWayState(state.oneWay, size, state.roads);
  if (!oneWay || (oneWay.tiles.length === 0 && oneWay.edges.length === 0)) {
    return Object.freeze([]);
  }
  const markers: OneWayMarkerData[] = [];

  for (const tile of oneWay.tiles) {
    const height = heightAt(state, tile.x, tile.y);
    if (height === null) continue;
    markers.push(
      Object.freeze({
        kind: 'tile' as const,
        tile: freezeCoord(tile),
        from: null,
        to: null,
        direction: tile.direction,
        rotationY: oneWayDirectionYaw(tile.direction),
        worldX: tileCenterX(tile.x, size),
        worldY: tileTopY(height) + ONE_WAY_ROAD_STYLE.lift,
        worldZ: tileCenterZ(tile.y, size),
      }),
    );
  }

  for (const edge of oneWay.edges) {
    const fromHeight = heightAt(state, edge.from.x, edge.from.y);
    const toHeight = heightAt(state, edge.to.x, edge.to.y);
    if (fromHeight === null || toHeight === null) continue;
    const [dx, dy] = MARKER_OFFSETS[edge.direction];
    const to = { x: edge.from.x + dx, y: edge.from.y + dy };
    if (to.x !== edge.to.x || to.y !== edge.to.y) continue;
    markers.push(
      Object.freeze({
        kind: 'edge' as const,
        tile: freezeCoord(edge.from),
        from: freezeCoord(edge.from),
        to: freezeCoord(edge.to),
        direction: edge.direction,
        rotationY: oneWayDirectionYaw(edge.direction),
        worldX: (tileCenterX(edge.from.x, size) + tileCenterX(edge.to.x, size)) / 2,
        worldY: tileTopY((fromHeight + toHeight) / 2) + ONE_WAY_ROAD_STYLE.lift,
        worldZ: (tileCenterZ(edge.from.y, size) + tileCenterZ(edge.to.y, size)) / 2,
      }),
    );
  }
  return Object.freeze(markers);
}

interface LocalPoint {
  readonly x: number;
  readonly z: number;
}

function arrowPolygon(
  length: number,
  width: number,
  shaftWidth: number,
  headLength: number,
): readonly (readonly [LocalPoint, LocalPoint, LocalPoint])[] {
  const halfLength = length / 2;
  const halfShaft = shaftWidth / 2;
  const halfHead = width / 2;
  const shaftEnd = halfLength - headLength;
  const tail = -halfLength;
  const a: LocalPoint = { x: tail, z: -halfShaft };
  const b: LocalPoint = { x: shaftEnd, z: -halfShaft };
  const c: LocalPoint = { x: shaftEnd, z: halfShaft };
  const d: LocalPoint = { x: tail, z: halfShaft };
  const headLeft: LocalPoint = { x: shaftEnd, z: -halfHead };
  const headRight: LocalPoint = { x: shaftEnd, z: halfHead };
  const tip: LocalPoint = { x: halfLength, z: 0 };
  // Winding gives an upward (+Y) normal for a flat arrow lying in the XZ plane.
  return [
    [a, c, b],
    [a, d, c],
    [headLeft, headRight, tip],
  ];
}

interface ArrowGeometryBuffers {
  positions: number[];
  normals: number[];
  colors: number[];
}

function pushArrow(
  buffers: ArrowGeometryBuffers,
  marker: OneWayMarkerData,
  scale: number,
  color: number,
  y: number,
): void {
  const style = ONE_WAY_ROAD_STYLE;
  const triangles = arrowPolygon(
    style.arrowLength * scale,
    style.arrowWidth * scale,
    style.shaftWidth * scale,
    style.headLength * scale,
  );
  const cos = Math.cos(marker.rotationY);
  const sin = Math.sin(marker.rotationY);
  const c = new THREE.Color(color);
  for (const triangle of triangles) {
    for (const point of triangle) {
      // Rotate local (x, z) around Y to face the travel direction.
      const worldX = marker.worldX + point.x * cos + point.z * sin;
      const worldZ = marker.worldZ - point.x * sin + point.z * cos;
      buffers.positions.push(worldX, y, worldZ);
      buffers.normals.push(0, 1, 0);
      buffers.colors.push(c.r, c.g, c.b);
    }
  }
}

// Build one merged mesh for all one-way arrows. Returns null when there is nothing to draw.
export function createOneWayRoadMarkers(state: OneWayRenderState): THREE.Group | null {
  const markers = getOneWayMarkerData(state);
  if (markers.length === 0) return null;
  const buffers: ArrowGeometryBuffers = { positions: [], normals: [], colors: [] };
  const style = ONE_WAY_ROAD_STYLE;
  for (const marker of markers) {
    pushArrow(
      buffers,
      marker,
      style.borderScale,
      style.borderColor,
      marker.worldY - style.borderDrop,
    );
    pushArrow(buffers, marker, 1, style.arrowColor, marker.worldY);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(buffers.positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(buffers.normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(buffers.colors, 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'one-way-arrows';
  const tileCount = markers.filter((marker) => marker.kind === 'tile').length;
  const edgeCount = markers.length - tileCount;
  mesh.userData = Object.freeze({ markerCount: markers.length, tileCount, edgeCount });
  const group = new THREE.Group();
  group.name = 'one-way-road-markers';
  group.userData = Object.freeze({ markerCount: markers.length, tileCount, edgeCount });
  group.add(mesh);
  return group;
}

export function disposeOneWayRoadMarkers(group: THREE.Group | null | undefined): void {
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
