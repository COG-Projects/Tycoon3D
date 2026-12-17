import * as THREE from 'three';
import { SLOPE_RULES } from '../../sim/world/slopes';
import { TILE_SIZE } from '../constants';
import { tileCornerX, tileCornerZ, tileTopY } from '../coords';
import { createTerrainMesh, type TerrainSurface } from '../terrain';

// VIS-001 terrain layer: grade-aware terrain visuals on top of the existing terrain mesh.
//
// The base mesh draws heights and smooth natural slopes. This layer adds two readable
// overlays that work in top-down and orbit views:
// - Pad curbs mark the perimeter of flat pads. Plain pad borders are cream, uphill edges
//   are cool blue and downhill edges are warm amber, so ramps and height changes read at a
//   glance. Curbs with a land neighbour at a height difference up to the road grade limit
//   are also reported as ramp edges.
// - Contour lines follow every shared edge between land tiles of different heights where at
//   least one side is natural ground, making elevation steps on hills readable.
//
// The layer only reads TerrainSurface and writes geometry under its own group.

export type PadSide = 'north' | 'east' | 'south' | 'west';

export interface TerrainPadBoundary {
  readonly x: number;
  readonly y: number;
  readonly side: PadSide;
  readonly height: number;
  readonly neighborLand: boolean;
  readonly neighborFlat: boolean;
  // Neighbor height when the neighbor is land, otherwise null.
  readonly neighborHeight: number | null;
  // neighborHeight - height when the neighbor is land, otherwise 0.
  readonly heightDelta: number;
  readonly gradeChange: boolean;
  // True on a flat pad edge where the land neighbor differs by one road-legal step or less.
  readonly ramp: boolean;
}

export interface TerrainContourEdge {
  readonly a: { readonly x: number; readonly y: number };
  readonly b: { readonly x: number; readonly y: number };
  readonly direction: 'east' | 'south';
  readonly aHeight: number;
  readonly bHeight: number;
  readonly heightDelta: number;
  readonly aFlat: boolean;
  readonly bFlat: boolean;
}

export interface TerrainLayerData {
  readonly surface: TerrainSurface;
  readonly flatTiles: number;
  readonly slopedTiles: number;
  readonly padBoundaries: readonly TerrainPadBoundary[];
  readonly rampEdges: readonly TerrainPadBoundary[];
  readonly contourEdges: readonly TerrainContourEdge[];
  readonly gradeChangeEdges: number;
}

export const TERRAIN_LAYER_STYLE = Object.freeze({
  curbWidth: 0.055,
  curbLift: 0.014,
  contourLift: 0.022,
  curbColor: 0xefe3c4,
  uphillColor: 0x78c4e6,
  downhillColor: 0xf0b24a,
  contourColor: 0xe9f3d2,
  contourOpacity: 0.55,
});

interface SideSpec {
  readonly side: PadSide;
  readonly dx: number;
  readonly dy: number;
}

const SIDES: readonly SideSpec[] = [
  { side: 'north', dx: 0, dy: -1 },
  { side: 'east', dx: 1, dy: 0 },
  { side: 'south', dx: 0, dy: 1 },
  { side: 'west', dx: -1, dy: 0 },
];

function isPadBoundary(
  flat: Uint8Array,
  heights: readonly number[],
  size: number,
  x: number,
  y: number,
): { land: boolean; flat: boolean; h: number | null } {
  if (x < 0 || y < 0 || x >= size || y >= size) {
    return { land: false, flat: false, h: null };
  }
  const i = y * size + x;
  const neighborHeight = heights[i];
  if (neighborHeight <= 0) return { land: false, flat: false, h: null };
  return { land: true, flat: flat[i] === 1, h: neighborHeight };
}

// Read grade facts from a TerrainSurface without changing it.
export function buildTerrainLayerData(surface: TerrainSurface): TerrainLayerData {
  if (!surface || !Number.isInteger(surface.size) || surface.size <= 0) {
    throw new Error('Terrain surface with a positive map size is required.');
  }
  const { size, heights, flat } = surface;
  if (heights.length !== size * size || flat.length !== size * size) {
    throw new Error('Terrain surface arrays must have mapSize * mapSize entries.');
  }

  const flatTilesCount = { value: 0 };
  const padBoundaries: TerrainPadBoundary[] = [];
  const contourEdges: TerrainContourEdge[] = [];
  let slopedTiles = 0;
  let gradeChangeEdges = 0;

  const landHeight = (x: number, y: number): number | null => {
    if (x < 0 || y < 0 || x >= size || y >= size) return null;
    const h = heights[y * size + x];
    return h > 0 ? h : null;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const t = y * size + x;
      const h = heights[t];
      if (h <= 0) continue;
      const isFlat = flat[t] === 1;
      if (isFlat) flatTilesCount.value += 1;

      if (!isFlat) {
        let hasHeightStep = false;
        for (const spec of SIDES) {
          const nh = landHeight(x + spec.dx, y + spec.dy);
          if (nh !== null && nh !== h) {
            hasHeightStep = true;
            break;
          }
        }
        if (hasHeightStep) slopedTiles += 1;
      }

      for (const spec of SIDES) {
        const nx = x + spec.dx;
        const ny = y + spec.dy;
        if (isFlat) {
          const neighbor = isPadBoundary(flat, heights, size, nx, ny);
          const boundary =
            !neighbor.land || !neighbor.flat || neighbor.h !== h;
          if (boundary) {
            const delta = neighbor.h !== null ? neighbor.h - h : 0;
            const gradeChange = neighbor.land && neighbor.h !== h;
            const ramp =
              neighbor.land &&
              delta !== 0 &&
              Math.abs(delta) <= Math.max(1, SLOPE_RULES.maxRoadGrade);
            padBoundaries.push(
              Object.freeze({
                x,
                y,
                side: spec.side,
                height: h,
                neighborLand: neighbor.land,
                neighborFlat: neighbor.flat,
                neighborHeight: neighbor.h,
                heightDelta: delta,
                gradeChange,
                ramp,
              }),
            );
          }
        }

        // Count each shared tile pair once (east and south only).
        if (spec.side !== 'east' && spec.side !== 'south') continue;
        const neighborH = landHeight(nx, ny);
        if (neighborH === null || neighborH === h) continue;
        gradeChangeEdges += 1;
        const neighborFlat = flat[ny * size + nx] === 1;
        if (!isFlat || !neighborFlat) {
          contourEdges.push(
            Object.freeze({
              a: Object.freeze({ x, y }),
              b: Object.freeze({ x: nx, y: ny }),
              direction: spec.side,
              aHeight: h,
              bHeight: neighborH,
              heightDelta: neighborH - h,
              aFlat: isFlat,
              bFlat: neighborFlat,
            }),
          );
        }
      }
    }
  }

  return Object.freeze({
    surface,
    flatTiles: flatTilesCount.value,
    slopedTiles,
    padBoundaries: Object.freeze(padBoundaries),
    rampEdges: Object.freeze(padBoundaries.filter((boundary) => boundary.ramp)),
    contourEdges: Object.freeze(contourEdges),
    gradeChangeEdges,
  });
}

function edgeColor(boundary: TerrainPadBoundary): THREE.Color {
  if (boundary.gradeChange) {
    return new THREE.Color(
      boundary.heightDelta > 0
        ? TERRAIN_LAYER_STYLE.uphillColor
        : TERRAIN_LAYER_STYLE.downhillColor,
    );
  }
  return new THREE.Color(TERRAIN_LAYER_STYLE.curbColor);
}

function pushUpQuad(
  positions: number[],
  colors: number[],
  xMin: number,
  xMax: number,
  zMin: number,
  zMax: number,
  y: number,
  color: THREE.Color,
): void {
  // Up-facing winding: SW -> SE -> NE, then SW -> NE -> NW (zMin is north, zMax is south).
  positions.push(
    xMin, y, zMax,
    xMax, y, zMax,
    xMax, y, zMin,
    xMin, y, zMax,
    xMax, y, zMin,
    xMin, y, zMin,
  );
  for (let i = 0; i < 6; i++) colors.push(color.r, color.g, color.b);
}

function createCurbMesh(data: TerrainLayerData): THREE.Mesh | null {
  const positions: number[] = [];
  const colors: number[] = [];
  const { size } = data.surface;
  const width = TERRAIN_LAYER_STYLE.curbWidth;
  const lift = TERRAIN_LAYER_STYLE.curbLift;

  for (const boundary of data.padBoundaries) {
    const x0 = tileCornerX(boundary.x, size);
    const z0 = tileCornerZ(boundary.y, size);
    const x1 = x0 + TILE_SIZE;
    const z1 = z0 + TILE_SIZE;
    const y = tileTopY(boundary.height) + lift;
    const color = edgeColor(boundary);

    if (boundary.side === 'north') {
      pushUpQuad(positions, colors, x0, x1, z0, z0 + width, y, color);
    } else if (boundary.side === 'south') {
      pushUpQuad(positions, colors, x0, x1, z1 - width, z1, y, color);
    } else if (boundary.side === 'west') {
      pushUpQuad(positions, colors, x0, x0 + width, z0, z1, y, color);
    } else {
      pushUpQuad(positions, colors, x1 - width, x1, z0, z1, y, color);
    }
  }

  if (positions.length === 0) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'terrain-layer-pad-curbs';
  return mesh;
}

function createContourLines(data: TerrainLayerData): THREE.LineSegments | null {
  const positions: number[] = [];
  const { size, tileY } = data.surface;
  const lift = TERRAIN_LAYER_STYLE.contourLift;

  const tileCornerY = (tx: number, ty: number, corner: number): number =>
    tileY[(ty * size + tx) * 4 + corner];

  for (const edge of data.contourEdges) {
    if (edge.direction === 'east') {
      const x = tileCornerX(edge.a.x + 1, size);
      const z0 = tileCornerZ(edge.a.y, size);
      const z1 = z0 + TILE_SIZE;
      const yNorth =
        Math.max(
          tileCornerY(edge.a.x, edge.a.y, 1),
          tileCornerY(edge.b.x, edge.b.y, 0),
        ) + lift;
      const ySouth =
        Math.max(
          tileCornerY(edge.a.x, edge.a.y, 3),
          tileCornerY(edge.b.x, edge.b.y, 2),
        ) + lift;
      positions.push(x, yNorth, z0, x, ySouth, z1);
    } else {
      const z = tileCornerZ(edge.a.y + 1, size);
      const x0 = tileCornerX(edge.a.x, size);
      const x1 = x0 + TILE_SIZE;
      const yWest =
        Math.max(
          tileCornerY(edge.a.x, edge.a.y, 2),
          tileCornerY(edge.b.x, edge.b.y, 0),
        ) + lift;
      const yEast =
        Math.max(
          tileCornerY(edge.a.x, edge.a.y, 3),
          tileCornerY(edge.b.x, edge.b.y, 1),
        ) + lift;
      positions.push(x0, yWest, z, x1, yEast, z);
    }
  }

  if (positions.length === 0) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeBoundingSphere();
  const material = new THREE.LineBasicMaterial({
    color: TERRAIN_LAYER_STYLE.contourColor,
    transparent: true,
    opacity: TERRAIN_LAYER_STYLE.contourOpacity,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(geometry, material);
  lines.name = 'terrain-layer-contours';
  lines.renderOrder = 1;
  return lines;
}

// Build the terrain layer group: base terrain, pad curbs and height contour lines.
export function createTerrainLayer(surface: TerrainSurface, seed: number): THREE.Group {
  const data = buildTerrainLayerData(surface);
  const group = new THREE.Group();
  group.name = 'terrain-layer';

  const base = createTerrainMesh(surface, seed);
  base.name = 'terrain-layer-base';
  group.add(base);

  const curbs = createCurbMesh(data);
  if (curbs) group.add(curbs);
  const contours = createContourLines(data);
  if (contours) group.add(contours);

  group.userData = {
    flatTiles: data.flatTiles,
    slopedTiles: data.slopedTiles,
    padBoundaries: data.padBoundaries.length,
    rampEdges: data.rampEdges.length,
    contourEdges: data.contourEdges.length,
    gradeChangeEdges: data.gradeChangeEdges,
  };
  return group;
}

// Free every geometry and material in a terrain layer group.
export function disposeTerrainLayer(group: THREE.Group): void {
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh && !(object as THREE.LineSegments).isLineSegments) return;
    const instanced = object as THREE.InstancedMesh;
    if (instanced.isInstancedMesh) instanced.dispose();
    mesh.geometry?.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) entry.dispose();
    } else if (material) {
      material.dispose();
    }
  });
  group.clear();
}
