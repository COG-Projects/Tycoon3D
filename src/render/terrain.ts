import * as THREE from 'three';
import { LEVEL_HEIGHT, TILE_SIZE, WATER_LEVEL } from './constants';
import { tileCenterX, tileCenterZ, tileCornerX, tileCornerZ, tileTopY } from './coords';
import { hash01, valueNoise } from './noise';

// The ground is drawn as smooth hills. The simulation still uses one whole number height per tile.
// Each tile corner gets the average height of the tiles around it, so slopes blend into each other.
// Tiles with a road, depot, truck stop, industry or town become flat pads at their own tile height.

export interface TerrainSurface {
  size: number;
  heights: number[];
  // 1 where a tile is a flat pad (road or structure).
  flat: Uint8Array;
  // Corner heights used by natural tiles, (size + 1) * (size + 1), row by row in y.
  cornerY: Float32Array;
  // Corner normals used by natural tiles, 3 numbers per corner.
  cornerN: Float32Array;
  // Drawn corner heights for every tile: size * size * 4, order NW, NE, SW, SE.
  tileY: Float32Array;
}

// One clear color per elevation level (height 1..6). Lowland is fresh green, upland turns
// olive and gold, and the highest ground turns to warm rock and cool stone.
const LEVEL_COLORS = [0x7fc35d, 0x69b257, 0x88af5c, 0xa8a267, 0xb7a07c, 0xaeaaa4];
const MEADOW_SUN = new THREE.Color(0x9ccb63);
const MEADOW_COOL = new THREE.Color(0x5aa158);
const ROCK = new THREE.Color(0xaaa499);
const ROCK_DARK = new THREE.Color(0x8d887e);
const SAND = new THREE.Color(0xe2d4a8);
const WET_SAND = new THREE.Color(0xc7b485);
const SIDE_EARTH = new THREE.Color(0x8c7758);

const TUFT_LOW = [0x4f8d3f, 0x5d9a45, 0x6fa64d, 0x7fb257].map((hex) => new THREE.Color(hex));
const TUFT_HIGH = [0x7f9048, 0x8c9850, 0x9da35a].map((hex) => new THREE.Color(hex));
const FLOWER_COLORS = [0xfff6dd, 0xf7de67, 0xf3a8b9, 0xc9b3ef, 0xffc978].map((hex) => new THREE.Color(hex));
const BOULDER_COLORS = [0x99958c, 0xaaa59c, 0x8c8982, 0xb2aca0].map((hex) => new THREE.Color(hex));

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

export function createTerrainSurface(heights: number[], size: number, flat: Uint8Array): TerrainSurface {
  const stride = size + 1;
  const cornerCount = stride * stride;
  const rawY = new Float32Array(cornerCount);
  const padY = new Float32Array(cornerCount).fill(-1);

  const heightAt = (x: number, y: number): number =>
    x >= 0 && y >= 0 && x < size && y < size ? heights[y * size + x] : 0;

  // Corner heights from the up to 4 tiles around each corner. A corner on the shoreline
  // sits just below the water line, so the water plane cuts the smooth slope into a natural coast.
  // Corners under open water sit on the sea bed, below the water plane.
  const seabedY = -0.25;
  const shoreY = WATER_LEVEL - 0.03;
  for (let cy = 0; cy <= size; cy++) {
    for (let cx = 0; cx <= size; cx++) {
      let sum = 0;
      let land = 0;
      for (let dy = -1; dy <= 0; dy++) {
        for (let dx = -1; dx <= 0; dx++) {
          const h = heightAt(cx + dx, cy + dy);
          if (h > 0) {
            sum += tileTopY(h);
            land++;
          }
        }
      }
      const i = cy * stride + cx;
      if (land === 4) rawY[i] = sum / 4;
      else if (land === 0) rawY[i] = seabedY;
      else rawY[i] = shoreY;
    }
  }

  // Built tiles become flat pads. A corner shared by two pads takes the higher pad.
  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      if (!flat[ty * size + tx]) continue;
      const h = heights[ty * size + tx];
      if (h <= 0) continue;
      const y = tileTopY(h);
      const corners: ReadonlyArray<readonly [number, number]> = [
        [tx, ty],
        [tx + 1, ty],
        [tx, ty + 1],
        [tx + 1, ty + 1],
      ];
      for (const [cx, cy] of corners) {
        const i = cy * stride + cx;
        if (y > padY[i]) padY[i] = y;
      }
    }
  }

  // Natural tiles next to a pad rise or fall to the pad height at the shared corner.
  const cornerY = new Float32Array(cornerCount);
  for (let i = 0; i < cornerCount; i++) cornerY[i] = padY[i] >= 0 ? padY[i] : rawY[i];

  // Smooth normals from the corner height field.
  const cornerN = new Float32Array(cornerCount * 3);
  for (let cy = 0; cy <= size; cy++) {
    for (let cx = 0; cx <= size; cx++) {
      const xl = Math.max(0, cx - 1);
      const xr = Math.min(size, cx + 1);
      const yt = Math.max(0, cy - 1);
      const yb = Math.min(size, cy + 1);
      const yl = cornerY[cy * stride + xl];
      const yr = cornerY[cy * stride + xr];
      const yu = cornerY[yt * stride + cx];
      const yd = cornerY[yb * stride + cx];
      const nx = -(yr - yl) / ((xr - xl) * TILE_SIZE);
      const nz = -(yd - yu) / ((yb - yt) * TILE_SIZE);
      const len = Math.hypot(nx, 1, nz) || 1;
      const i = (cy * stride + cx) * 3;
      cornerN[i] = nx / len;
      cornerN[i + 1] = 1 / len;
      cornerN[i + 2] = nz / len;
    }
  }

  const tileY = new Float32Array(size * size * 4);
  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      const t = ty * size + tx;
      const base = t * 4;
      if (heights[t] > 0 && flat[t]) {
        const y = tileTopY(heights[t]);
        tileY[base] = y;
        tileY[base + 1] = y;
        tileY[base + 2] = y;
        tileY[base + 3] = y;
      } else {
        tileY[base] = cornerY[ty * stride + tx];
        tileY[base + 1] = cornerY[ty * stride + tx + 1];
        tileY[base + 2] = cornerY[(ty + 1) * stride + tx];
        tileY[base + 3] = cornerY[(ty + 1) * stride + tx + 1];
      }
    }
  }

  return { size, heights, flat, cornerY, cornerN, tileY };
}

// Height of the drawn ground at a world position. Follows the flat pads and the smooth hills.
export function surfaceHeightAt(surface: TerrainSurface, worldX: number, worldZ: number): number {
  const { size, heights, tileY } = surface;
  const fx = worldX / TILE_SIZE + size / 2;
  const fz = worldZ / TILE_SIZE + size / 2;
  const tx = Math.max(0, Math.min(size - 1, Math.floor(fx)));
  const ty = Math.max(0, Math.min(size - 1, Math.floor(fz)));
  const u = Math.max(0, Math.min(1, fx - tx));
  const v = Math.max(0, Math.min(1, fz - ty));
  const t = ty * size + tx;
  if (heights[t] <= 0) return WATER_LEVEL;
  const base = t * 4;
  const yNW = tileY[base];
  const yNE = tileY[base + 1];
  const ySW = tileY[base + 2];
  const ySE = tileY[base + 3];
  const north = yNW + (yNE - yNW) * u;
  const south = ySW + (ySE - ySW) * u;
  return north + (south - north) * v;
}

// Height range across a small square around a world point. Catches diagonal slopes that an
// axis-only check can miss, so props do not hang over a hillside.
export function surfaceSpread(surface: TerrainSurface, worldX: number, worldZ: number, radius: number): number {
  const a = surfaceHeightAt(surface, worldX - radius, worldZ - radius);
  const b = surfaceHeightAt(surface, worldX + radius, worldZ - radius);
  const c = surfaceHeightAt(surface, worldX - radius, worldZ + radius);
  const d = surfaceHeightAt(surface, worldX + radius, worldZ + radius);
  return Math.max(a, b, c, d) - Math.min(a, b, c, d);
}

// Base color per land tile. Each level gets its own clear color, with soft meadow or rock
// variation, a very light checker and a small jitter so tiles stay readable without hard noise.
function buildTileColors(heights: number[], size: number, flat: Uint8Array, seed: number): Float32Array {
  const colors = new Float32Array(size * size * 3);
  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      const t = ty * size + tx;
      const h = heights[t];
      if (h <= 0) continue;
      const level = Math.max(0, Math.min(LEVEL_COLORS.length - 1, h - 1));
      const c = new THREE.Color(LEVEL_COLORS[level]);
      if (h <= 3) {
        const n = valueNoise(tx * 0.11, ty * 0.11, seed + 211);
        const k = Math.min(0.3, Math.abs(n - 0.5) * 0.6);
        c.lerp(n >= 0.5 ? MEADOW_SUN : MEADOW_COOL, k);
      } else {
        const n = valueNoise(tx * 0.13 + 5.2, ty * 0.13 + 1.7, seed + 223);
        if (n > 0.5) c.lerp(ROCK, (n - 0.5) * 0.3);
        // Broken rock mottling keeps high ground from reading as one flat slab.
        c.lerp(ROCK_DARK, hash01(tx, ty, seed + 229) * 0.2);
      }
      // Flat pads stay clean and even under roads and buildings.
      const checker = flat[t] ? 1 : ((tx + ty) & 1) === 0 ? 0.992 : 1.008;
      const jitter =
        h >= 4 ? 0.95 + hash01(tx, ty, seed + 53) * 0.1 : 0.982 + hash01(tx, ty, seed + 53) * 0.036;
      c.multiplyScalar(checker * jitter);
      colors[t * 3] = c.r;
      colors[t * 3 + 1] = c.g;
      colors[t * 3 + 2] = c.b;
    }
  }
  return colors;
}

function cornerColor(
  tileH: number,
  tileX: number,
  tileY: number,
  cx: number,
  cy: number,
  y: number,
  normalY: number,
  seed: number,
  size: number,
  heights: number[],
  flat: Uint8Array,
  tileColors: Float32Array,
): THREE.Color {
  const t = tileY * size + tileX;
  const o = t * 3;
  let r = tileColors[o];
  let g = tileColors[o + 1];
  let b = tileColors[o + 2];

  // Natural tiles borrow a little color from the other tiles around the corner.
  // This softens the steps between elevation colors into gentle gradients.
  if (!flat[t]) {
    let nr = 0;
    let ng = 0;
    let nb = 0;
    let n = 0;
    for (let dy = -1; dy <= 0; dy++) {
      for (let dx = -1; dx <= 0; dx++) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        if (nx === tileX && ny === tileY) continue;
        const ni = ny * size + nx;
        if (heights[ni] <= 0) continue;
        const no = ni * 3;
        nr += tileColors[no];
        ng += tileColors[no + 1];
        nb += tileColors[no + 2];
        n++;
      }
    }
    if (n > 0) {
      const k = 0.36;
      const f = k / n;
      r = r * (1 - k) + nr * f;
      g = g * (1 - k) + ng * f;
      b = b * (1 - k) + nb * f;
    }
  }

  const c = new THREE.Color(r, g, b);
  const level = Math.max(0, Math.min(LEVEL_COLORS.length - 1, tileH - 1));
  const tileLevelY = tileTopY(Math.max(1, tileH));
  c.multiplyScalar(1 + Math.max(-1, Math.min(1, (y - tileLevelY) / LEVEL_HEIGHT)) * 0.05);

  // Steeper slopes show a little bare rock, mostly on higher ground.
  const steep = clamp01((0.965 - normalY) / 0.18);
  if (steep > 0) c.lerp(ROCK, steep * (0.32 + (level / 5) * 0.34));

  // A narrow pale beach at the waterline, with a darker wet strip right at the water.
  const sand = clamp01((0.27 - y) / 0.18);
  if (sand > 0) {
    c.lerp(SAND, sand * 0.78);
    const wet = clamp01((WATER_LEVEL + 0.04 - y) / 0.08);
    if (wet > 0) c.lerp(WET_SAND, wet * 0.42);
  }

  // Soft large-scale light variation across the island.
  const n = valueNoise(cx * 0.12, cy * 0.12, seed + 37);
  c.multiplyScalar(0.96 + n * 0.08);
  return c;
}

// Build one mesh for the whole island: smooth sloped tiles, flat pads, short walls where pads
// meet at different heights, and a smooth coast where the water plane cuts the shore slopes.
export function createTerrainMesh(surface: TerrainSurface, seed: number): THREE.Mesh {
  const { size, heights, flat, cornerN, tileY } = surface;
  const stride = size + 1;
  const tileColors = buildTileColors(heights, size, flat, seed);
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];

  type V3 = [number, number, number];

  const pushVertex = (x: number, y: number, z: number, n: V3, c: THREE.Color): void => {
    positions.push(x, y, z);
    normals.push(n[0], n[1], n[2]);
    colors.push(c.r, c.g, c.b);
  };
  const pushTri = (p1: V3, n1: V3, c1: THREE.Color, p2: V3, n2: V3, c2: THREE.Color, p3: V3, n3: V3, c3: THREE.Color): void => {
    pushVertex(p1[0], p1[1], p1[2], n1, c1);
    pushVertex(p2[0], p2[1], p2[2], n2, c2);
    pushVertex(p3[0], p3[1], p3[2], n3, c3);
  };
  // Side wall between two ground points. Double-sided material, so winding does not matter.
  const pushSideQuad = (
    ax: number,
    az: number,
    aTop: number,
    aBottom: number,
    bx: number,
    bz: number,
    bTop: number,
    bBottom: number,
    n: V3,
    c: THREE.Color,
  ): void => {
    const A: V3 = [ax, aBottom, az];
    const B: V3 = [bx, bBottom, bz];
    const C: V3 = [bx, bTop, bz];
    const D: V3 = [ax, aTop, az];
    pushVertex(A[0], A[1], A[2], n, c);
    pushVertex(B[0], B[1], B[2], n, c);
    pushVertex(C[0], C[1], C[2], n, c);
    pushVertex(A[0], A[1], A[2], n, c);
    pushVertex(C[0], C[1], C[2], n, c);
    pushVertex(D[0], D[1], D[2], n, c);
  };

  const isLand = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < size && y < size && heights[y * size + x] > 0;
  const cornerNormal = (cx: number, cy: number): V3 => {
    const i = (cy * stride + cx) * 3;
    return [cornerN[i], cornerN[i + 1], cornerN[i + 2]];
  };
  const cornerNormalY = (cx: number, cy: number): number => cornerN[(cy * stride + cx) * 3 + 1];

  const up: V3 = [0, 1, 0];
  const north: V3 = [0, 0, -1];
  const south: V3 = [0, 0, 1];
  const west: V3 = [-1, 0, 0];
  const east: V3 = [1, 0, 0];

  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      const t = ty * size + tx;

      const x0 = tileCornerX(tx, size);
      const x1 = x0 + TILE_SIZE;
      const z0 = tileCornerZ(ty, size);
      const z1 = z0 + TILE_SIZE;

      const base = t * 4;
      const yNW = tileY[base];
      const yNE = tileY[base + 1];
      const ySW = tileY[base + 2];
      const ySE = tileY[base + 3];

      const isPad = heights[t] > 0 && flat[t] === 1;
      const nNW = isPad ? up : cornerNormal(tx, ty);
      const nNE = isPad ? up : cornerNormal(tx + 1, ty);
      const nSW = isPad ? up : cornerNormal(tx, ty + 1);
      const nSE = isPad ? up : cornerNormal(tx + 1, ty + 1);

      const tileH = heights[t];
      const colorAt = (
        tileX: number,
        tileY2: number,
        cx: number,
        cy: number,
        y: number,
        normalY: number,
      ): THREE.Color =>
        cornerColor(tileH, tileX, tileY2, cx, cy, y, normalY, seed, size, heights, flat, tileColors);
      const cNW = colorAt(tx, ty, tx, ty, yNW, cornerNormalY(tx, ty));
      const cNE = colorAt(tx, ty, tx + 1, ty, yNE, cornerNormalY(tx + 1, ty));
      const cSW = colorAt(tx, ty, tx, ty + 1, ySW, cornerNormalY(tx, ty + 1));
      const cSE = colorAt(tx, ty, tx + 1, ty + 1, ySE, cornerNormalY(tx + 1, ty + 1));

      // Corners in the up-facing order used everywhere in the renderer.
      const A: V3 = [x0, ySW, z1]; // south-west
      const B: V3 = [x1, ySE, z1]; // south-east
      const C: V3 = [x1, yNE, z0]; // north-east
      const D: V3 = [x0, yNW, z0]; // north-west

      // Split the tile along the diagonal with the smaller height step.
      if (Math.abs(yNW - ySE) <= Math.abs(yNE - ySW)) {
        pushTri(A, nSW, cSW, B, nSE, cSE, D, nNW, cNW);
        pushTri(B, nSE, cSE, C, nNE, cNE, D, nNW, cNW);
      } else {
        pushTri(A, nSW, cSW, B, nSE, cSE, C, nNE, cNE);
        pushTri(A, nSW, cSW, C, nNE, cNE, D, nNW, cNW);
      }

      const sideColor = SIDE_EARTH.clone().multiplyScalar(0.94 + 0.1 * valueNoise(tx * 0.4, ty * 0.4, seed + 11));

      if (heights[t] <= 0) continue;

      // North edge: short wall where two land tiles meet at different heights (pad steps).
      const northBase = ((ty - 1) * size + tx) * 4;
      if (isLand(tx, ty - 1)) {
        const nNWy = tileY[northBase + 2];
        const nNEy = tileY[northBase + 3];
        if (yNW !== nNWy || yNE !== nNEy) {
          pushSideQuad(x0, z0, yNW, nNWy, x1, z0, yNE, nNEy, north, sideColor);
        }
      }

      // West edge.
      const westBase = (ty * size + tx - 1) * 4;
      if (isLand(tx - 1, ty)) {
        const nNWy = tileY[westBase + 1];
        const nSWy = tileY[westBase + 3];
        if (yNW !== nNWy || ySW !== nSWy) {
          pushSideQuad(x0, z0, yNW, nNWy, x0, z1, ySW, nSWy, west, sideColor);
        }
      }

      // South edge.
      const southBase = ((ty + 1) * size + tx) * 4;
      if (isLand(tx, ty + 1)) {
        const nNWy = tileY[southBase];
        const nNEy = tileY[southBase + 1];
        if (ySW !== nNWy || ySE !== nNEy) {
          pushSideQuad(x0, z1, ySW, nNWy, x1, z1, ySE, nNEy, south, sideColor);
        }
      }

      // East edge.
      const eastBase = (ty * size + tx + 1) * 4;
      if (isLand(tx + 1, ty)) {
        const nNWy = tileY[eastBase];
        const nSWy = tileY[eastBase + 2];
        if (yNE !== nNWy || ySE !== nSWy) {
          pushSideQuad(x1, z0, yNE, nNWy, x1, z1, ySE, nSWy, east, sideColor);
        }
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeBoundingSphere();
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'terrain';
  return mesh;
}

// Thin lines on every tile edge, following the drawn ground. Toggled with G in the renderer.
export function createGridMesh(surface: TerrainSurface): THREE.LineSegments {
  const { size, heights, tileY } = surface;
  const positions: number[] = [];
  const lift = 0.032;

  const push = (x: number, y: number, z: number): void => {
    positions.push(x, y, z);
  };
  const edge = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number): void => {
    push(x1, y1 + lift, z1);
    push(x2, y2 + lift, z2);
  };

  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      const t = ty * size + tx;
      if (heights[t] <= 0) continue;
      const x0 = tileCornerX(tx, size);
      const x1 = x0 + TILE_SIZE;
      const z0 = tileCornerZ(ty, size);
      const z1 = z0 + TILE_SIZE;
      const base = t * 4;
      const yNW = tileY[base];
      const yNE = tileY[base + 1];
      const ySW = tileY[base + 2];
      const ySE = tileY[base + 3];
      edge(x0, ySW, z1, x1, ySE, z1); // south
      edge(x1, ySE, z1, x1, yNE, z0); // east
      edge(x1, yNE, z0, x0, yNW, z0); // north
      edge(x0, yNW, z0, x0, ySW, z1); // west
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeBoundingSphere();
  const material = new THREE.LineBasicMaterial({
    color: 0x173425,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(geometry, material);
  lines.name = 'tile-grid';
  lines.visible = false;
  lines.renderOrder = 2;
  return lines;
}

export function createWaterMesh(size: number): THREE.Mesh {
  const span = (size + 340) * TILE_SIZE;
  const geometry = new THREE.PlaneGeometry(span, span);
  geometry.rotateX(-Math.PI / 2);
  const material = new THREE.MeshLambertMaterial({ color: 0x3f8fc4 });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.y = WATER_LEVEL;
  mesh.name = 'water';
  return mesh;
}

interface DetailInstance {
  x: number;
  y: number;
  z: number;
  rot: number;
  sx: number;
  sy: number;
  sz: number;
  color: THREE.Color;
}

// Three short blades in a small fan. Both windings face the camera, so the tuft shows from all sides.
function createTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  for (let i = 0; i < 3; i++) {
    const a = 0.55 + (i * Math.PI * 2) / 3;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const px = -dz;
    const pz = dx;
    const bx = dx * 0.022;
    const bz = dz * 0.022;
    const w = 0.026;
    const left: [number, number, number] = [bx + px * w, 0, bz + pz * w];
    const right: [number, number, number] = [bx - px * w, 0, bz - pz * w];
    const tip: [number, number, number] = [dx * 0.095, 0.2, dz * 0.095];
    positions.push(...left, ...right, ...tip, ...right, ...left, ...tip);
    for (let v = 0; v < 6; v++) normals.push(0, 1, 0);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geometry;
}

function buildInstances(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  records: DetailInstance[],
  name: string,
): THREE.InstancedMesh | null {
  if (records.length === 0) {
    geometry.dispose();
    material.dispose();
    return null;
  }
  const mesh = new THREE.InstancedMesh(geometry, material, records.length);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    dummy.position.set(r.x, r.y, r.z);
    dummy.rotation.set(0, r.rot, 0);
    dummy.scale.set(r.sx, r.sy, r.sz);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    mesh.setColorAt(i, r.color);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.name = name;
  // The group spans the whole island as one layer, so there is nothing small to cull.
  mesh.frustumCulled = false;
  return mesh;
}

// Small low-poly ground details: grass tufts, wildflower specks and boulders. They sit on the
// drawn ground, stay off flat pads and beaches, and are separate from the pick targets.
// All are drawn with instanced meshes: three draw calls for the whole island.
export function createTerrainDetailsMesh(surface: TerrainSurface, seed: number): THREE.Group {
  const { size, heights, flat } = surface;
  const tufts: DetailInstance[] = [];
  const flowers: DetailInstance[] = [];
  const boulders: DetailInstance[] = [];
  const dirs: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      const t = ty * size + tx;
      const h = heights[t];
      if (h <= 0 || flat[t]) continue;

      let shore = false;
      for (const [dx, dy] of dirs) {
        const nx = tx + dx;
        const ny = ty + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size || heights[ny * size + nx] <= 0) {
          shore = true;
          break;
        }
      }

      const cx = tileCenterX(tx, size);
      const cz = tileCenterZ(ty, size);

      // Grass tufts on open natural ground, denser in the lowlands.
      const density = h === 1 ? 0.42 : h === 2 ? 0.36 : h === 3 ? 0.26 : 0.16;
      if (!shore && h <= 4 && hash01(tx, ty, seed + 3011) < density) {
        const count = hash01(tx, ty, seed + 3012) < 0.35 ? 2 : 1;
        for (let c = 0; c < count; c++) {
          const wx = cx + (hash01(tx * 3 + c, ty * 5 + 1, seed + 3013) - 0.5) * 0.72;
          const wz = cz + (hash01(tx * 5 + 2, ty * 3 + c, seed + 3014) - 0.5) * 0.72;
          const scale = 0.65 + hash01(tx + c * 7, ty + c * 11, seed + 3015) * 0.55;
          const palette = h <= 2 ? TUFT_LOW : TUFT_HIGH;
          const base = palette[Math.floor(hash01(tx + c, ty + c, seed + 3016) * palette.length) % palette.length];
          const shade = 0.92 + hash01(tx + c * 2, ty + c * 3, seed + 3017) * 0.16;
          tufts.push({
            x: wx,
            y: surfaceHeightAt(surface, wx, wz),
            z: wz,
            rot: hash01(tx + c * 5, ty + c * 7, seed + 3018) * Math.PI * 2,
            sx: scale,
            sy: scale * (0.85 + hash01(tx + c, ty + 9, seed + 3019) * 0.35),
            sz: scale,
            color: base.clone().multiplyScalar(shade),
          });
        }
      }

      // Small wildflower clusters in the grass.
      if (!shore && h <= 3 && hash01(tx, ty, seed + 3111) < 0.045) {
        const count = 2 + Math.floor(hash01(tx, ty, seed + 3112) * 2.99);
        for (let i = 0; i < count; i++) {
          const wx = cx + (hash01(tx * 7 + i, ty * 3 + 2, seed + 3113) - 0.5) * 0.58;
          const wz = cz + (hash01(tx * 3 + 5, ty * 7 + i, seed + 3114) - 0.5) * 0.58;
          const base = FLOWER_COLORS[Math.floor(hash01(tx + i, ty + i * 3, seed + 3115) * FLOWER_COLORS.length) % FLOWER_COLORS.length];
          const shade = 0.9 + hash01(tx + i * 2, ty + 4, seed + 3116) * 0.16;
          const scale = 0.62 + hash01(tx + 2, ty + i, seed + 3117) * 0.36;
          flowers.push({
            x: wx,
            y: surfaceHeightAt(surface, wx, wz) + 0.02,
            z: wz,
            rot: Math.PI / 4,
            sx: scale,
            sy: scale,
            sz: scale,
            color: base.clone().multiplyScalar(shade),
          });
        }
      }

      // Boulders cluster on higher ground, with a rare small rock on the lowland grass.
      // They stay off shore tiles and need dry ground so none can sit in the water.
      const chance = h >= 5 ? 0.09 : h >= 3 ? 0.065 : h === 2 ? 0.035 : 0.008;
      if (!shore && hash01(tx, ty, seed + 3211) < chance) {
        const wx = cx + (hash01(tx * 3 + 9, ty * 5 + 4, seed + 3212) - 0.5) * 0.56;
        const wz = cz + (hash01(tx * 5 + 6, ty * 3 + 9, seed + 3213) - 0.5) * 0.56;
        const ground = surfaceHeightAt(surface, wx, wz);
        if (ground > WATER_LEVEL + 0.08) {
          const scale = 0.55 + hash01(tx + 3, ty + 5, seed + 3214) * 0.7;
          const sy = scale * (0.62 + hash01(tx + 8, ty + 2, seed + 3215) * 0.28);
          const base = BOULDER_COLORS[Math.floor(hash01(tx + 4, ty + 4, seed + 3216) * BOULDER_COLORS.length) % BOULDER_COLORS.length];
          const shade = 0.92 + hash01(tx + 6, ty + 6, seed + 3217) * 0.16;
          boulders.push({
            x: wx,
            y: ground + 0.2 * sy * 0.55,
            z: wz,
            rot: hash01(tx + 7, ty + 1, seed + 3218) * Math.PI * 2,
            sx: scale * (0.85 + hash01(tx + 1, ty + 7, seed + 3219) * 0.35),
            sy,
            sz: scale * (0.85 + hash01(tx + 2, ty + 8, seed + 3220) * 0.35),
            color: base.clone().multiplyScalar(shade),
          });
        }
      }
    }
  }

  const group = new THREE.Group();
  group.name = 'terrain-details';

  const tuftMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const tuftMesh = buildInstances(createTuftGeometry(), tuftMat, tufts, 'terrain-tufts');
  if (tuftMesh) group.add(tuftMesh);

  const flowerGeo = new THREE.OctahedronGeometry(0.06, 0);
  flowerGeo.scale(1, 0.65, 1);
  const flowerMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const flowerMesh = buildInstances(flowerGeo, flowerMat, flowers, 'terrain-flowers');
  if (flowerMesh) group.add(flowerMesh);

  const boulderMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const boulderMesh = buildInstances(new THREE.DodecahedronGeometry(0.2, 0), boulderMat, boulders, 'terrain-boulders');
  if (boulderMesh) group.add(boulderMesh);

  group.userData = { tufts: tufts.length, flowers: flowers.length, boulders: boulders.length };
  return group;
}
