import * as THREE from 'three';
import { WATER_LEVEL } from './constants';
import { tileCenterX, tileCenterZ, worldToTileX, worldToTileY } from './coords';
import { createForestMesh } from './forest';
import { buildInstancedLayer, mergeParts, part, type InstanceRecord } from './geometryUtils';
import { fbm, hash01, valueNoise } from './noise';
import { surfaceHeightAt, surfaceSpread, type TerrainSurface } from './terrain';

// Visual-only rural life: crop field patches, wooden fences, signposts and hay bales.
// Props are placed from the map seed and the drawn terrain, never on water, beaches,
// roads, towns, industries, forest tiles or highlands. They sit inside their grass tile
// and stay clear of the flat pad and forest instances of neighbouring tiles.
//
// Renderer hook (not owned by this card): call createRuralPropsMesh(terrainSurface, seed)
// once on world rebuild, add the group to worldGroup, and call disposeRuralPropsMesh on
// rebuild/dispose. The layer reads sim-derived surface data only and never mutates state.

export interface RuralPropCounts {
  fields: number;
  fences: number;
  signposts: number;
  hayBales: number;
  total: number;
}

// Share of flat-ish lowland grass that becomes field patches; taken from each seed's own
// score distribution so every new game gets a comparable amount of farmland.
const FIELD_SHARE = 0.18;
const FENCE_CHANCE = 0.45;
const SIGNPOST_CHANCE = 0.36;
const HAY_BY_FIELD_CHANCE = 0.42;
const HAY_MEADOW_CHANCE = 0.018;

// Minimum/maximum slope spreads allowed for each prop footprint, and how far the geometry
// is sunk into the ground so no edge floats on a slope.
const FIELD_HALF = 0.37;
const FIELD_MAX_SPREAD = 0.055;
const FIELD_SINK = 0.005;
const FENCE_EDGE_OFFSET = 0.39;
const FENCE_MAX_SPREAD = 0.12;
const FENCE_SINK = 0.02;
const SIGN_OFFSET = 0.3;
const SIGN_MAX_SPREAD = 0.08;
const SIGN_SINK = 0.02;
const BALE_SINK = 0.035;
const BALE_MAX_SPREAD = 0.06;

const CARDINALS: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [1, 0],
  [0, -1],
  [-1, 0],
];

const SHORE_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

interface GrassTile {
  t: number;
  tx: number;
  ty: number;
  cx: number;
  cz: number;
  h: number;
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 1;
  const pos = Math.max(0, Math.min(sorted.length - 1, (sorted.length - 1) * q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function touchesWater(heights: number[], size: number, tx: number, ty: number): boolean {
  for (const [dx, dy] of SHORE_DIRS) {
    const nx = tx + dx;
    const ny = ty + dy;
    if (nx < 0 || ny < 0 || nx >= size || ny >= size || heights[ny * size + nx] <= 0) return true;
  }
  return false;
}

function disposeGroupDeep(group: THREE.Object3D): void {
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const inst = obj as THREE.InstancedMesh;
    if (inst.isInstancedMesh) inst.dispose();
    mesh.geometry.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const m of material) m.dispose();
    } else if (material) {
      material.dispose();
    }
  });
}

// Exact tiles that hold at least one tree or bush in the forest layer, so rural props
// never share a tile with forest instances. The temporary forest layer is disposed here.
function forestOccupiedTiles(surface: TerrainSurface, seed: number): Set<number> {
  const forest = createForestMesh(surface, seed);
  const occupied = new Set<number>();
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const size = surface.size;
  for (const child of forest.children) {
    const mesh = child as THREE.InstancedMesh;
    if (!mesh.isInstancedMesh) continue;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      position.setFromMatrixPosition(matrix);
      const tx = worldToTileX(position.x, size);
      const ty = worldToTileY(position.z, size);
      if (tx >= 0 && ty >= 0 && tx < size && ty < size) occupied.add(ty * size + tx);
    }
  }
  disposeGroupDeep(forest);
  return occupied;
}

// Min and max drawn ground height over a square footprint centred on (wx, wz).
function footprintHeights(
  surface: TerrainSurface,
  wx: number,
  wz: number,
  half: number,
): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < 4; i++) {
    const sx = i === 0 || i === 3 ? -half : half;
    const sz = i < 2 ? -half : half;
    const y = surfaceHeightAt(surface, wx + sx, wz + sz);
    if (y < min) min = y;
    if (y > max) max = y;
  }
  return { min, max };
}

function fieldScore(tx: number, ty: number, seed: number): number {
  const region = fbm(tx * 0.085 + 1.7, ty * 0.085 + 4.3, seed + 7101, 2);
  const detail = valueNoise(tx * 0.27 + 5.1, ty * 0.27 + 2.6, seed + 7102);
  return region + (detail - 0.5) * 0.07;
}

function fieldTint(tx: number, ty: number, seed: number): THREE.Color {
  const shade = 0.9 + hash01(tx, ty, seed + 7120) * 0.16;
  const crop = hash01(tx * 3 + 1, ty * 5 + 2, seed + 7121);
  if (crop < 0.45) return new THREE.Color(shade, shade * 0.98, shade * 0.9); // wheat
  if (crop < 0.8) return new THREE.Color(shade * 0.86, shade * 0.97, shade * 0.72); // young crop
  return new THREE.Color(shade * 0.94, shade * 0.86, shade * 0.74); // ripe / plowed
}

function woodTint(h1: number, h2: number, h3: number): THREE.Color {
  const b = 0.9 + h1 * 0.16;
  return new THREE.Color(Math.min(1.08, b * (0.98 + h2 * 0.06)), Math.min(1.06, b * (0.93 + h3 * 0.06)), b * 0.86);
}

// Raised soil bed with three crop rows running along Z (local origin at the bed bottom).
function createFieldGeometry(): THREE.BufferGeometry {
  const parts = [part(new THREE.BoxGeometry(0.78, 0.055, 0.78), 0x8c6a46, 0, 0.0275, 0)];
  for (const x of [-0.24, 0, 0.24]) {
    parts.push(part(new THREE.BoxGeometry(0.13, 0.04, 0.68), 0xd9b75c, x, 0.062, 0));
  }
  return mergeParts(parts);
}

// Post-and-rail fence segment 0.78 long along X; posts reach 0.1 below the origin so they
// stay planted on gentle slopes.
function createFenceGeometry(): THREE.BufferGeometry {
  return mergeParts([
    part(new THREE.BoxGeometry(0.055, 0.36, 0.055), 0x7a5a3c, -0.36, 0.08, 0),
    part(new THREE.BoxGeometry(0.055, 0.36, 0.055), 0x7a5a3c, 0.36, 0.08, 0),
    part(new THREE.BoxGeometry(0.78, 0.05, 0.035), 0x9a744a, 0, 0.11, 0),
    part(new THREE.BoxGeometry(0.78, 0.05, 0.035), 0x9a744a, 0, 0.2, 0),
  ]);
}

// Wooden post with a cream board and a coloured stripe; the board faces local +Z.
function createSignpostGeometry(): THREE.BufferGeometry {
  return mergeParts([
    part(new THREE.BoxGeometry(0.05, 0.5, 0.05), 0x6b5138, 0, 0.15, 0),
    part(new THREE.BoxGeometry(0.3, 0.17, 0.035), 0xf2e6c8, 0, 0.38, 0.025),
    part(new THREE.BoxGeometry(0.28, 0.05, 0.04), 0x2f7fa8, 0, 0.38, 0.03),
  ]);
}

// Round hay bale lying on its side, bottom at local y = 0.
function createHayBaleGeometry(): THREE.BufferGeometry {
  return mergeParts([
    part(new THREE.CylinderGeometry(0.17, 0.17, 0.31, 10, 1).rotateZ(Math.PI / 2), 0xd8b25a, 0, 0.17, 0),
    part(new THREE.CylinderGeometry(0.176, 0.176, 0.028, 10, 1).rotateZ(Math.PI / 2), 0xecd07c, -0.155, 0.17, 0),
    part(new THREE.CylinderGeometry(0.176, 0.176, 0.028, 10, 1).rotateZ(Math.PI / 2), 0xecd07c, 0.155, 0.17, 0),
  ]);
}

// Build the rural props layer for the current terrain and flat mask. Four instanced draw
// calls: field patches, fences, signposts and hay bales. Props stay inside their grass tile.
export function createRuralPropsMesh(surface: TerrainSurface, seed: number): THREE.Group {
  const { size, heights, flat } = surface;
  const forestTiles = forestOccupiedTiles(surface, seed);

  const fields: InstanceRecord[] = [];
  const fences: InstanceRecord[] = [];
  const signposts: InstanceRecord[] = [];
  const hayBales: InstanceRecord[] = [];

  const eligible = new Uint8Array(size * size);
  const grass: GrassTile[] = [];
  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      const t = ty * size + tx;
      const h = heights[t];
      if (h < 1 || h > 4) continue; // water (0) and highlands (5, 6) are never grass
      if (flat[t]) continue; // roads, towns, industries, depots and stations
      if (forestTiles.has(t)) continue;
      if (touchesWater(heights, size, tx, ty)) continue; // beach fringe
      const cx = tileCenterX(tx, size);
      const cz = tileCenterZ(ty, size);
      if (surfaceHeightAt(surface, cx, cz) <= WATER_LEVEL + 0.12) continue;
      eligible[t] = 1;
      grass.push({ t, tx, ty, cx, cz, h });
    }
  }

  // Field patches: the seed's flattest, top-scoring lowland grass tiles form crop blocks.
  const fieldTiles = new Set<number>();
  const scores = new Map<number, { tile: GrassTile; score: number; min: number; max: number }>();
  const fieldPool: number[] = [];
  for (const tile of grass) {
    if (tile.h > 3) continue;
    const bounds = footprintHeights(surface, tile.cx, tile.cz, FIELD_HALF);
    if (bounds.max - bounds.min > FIELD_MAX_SPREAD) continue;
    const score = fieldScore(tile.tx, tile.ty, seed);
    scores.set(tile.t, { tile, score, min: bounds.min, max: bounds.max });
    fieldPool.push(score);
  }
  fieldPool.sort((a, b) => a - b);
  const fieldThreshold = fieldPool.length > 0 ? quantile(fieldPool, 1 - FIELD_SHARE) : 1;
  for (const [t, entry] of scores) {
    if (entry.score <= fieldThreshold) continue;
    const { tile, min } = entry;
    fieldTiles.add(t);
    fields.push({
      x: tile.cx,
      y: min - FIELD_SINK,
      z: tile.cz,
      rot: 0,
      sx: 1,
      sy: 1,
      sz: 1,
      color: fieldTint(tile.tx, tile.ty, seed),
    });
  }

  // Fences hug the shared edge toward a field patch or flat pad (road / structure).
  const fenceTiles = new Set<number>();
  for (const tile of grass) {
    if (fieldTiles.has(tile.t)) continue;
    const dirs: Array<readonly [number, number]> = [];
    for (const dir of CARDINALS) {
      const nx = tile.tx + dir[0];
      const ny = tile.ty + dir[1];
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const nt = ny * size + nx;
      if (flat[nt] || fieldTiles.has(nt)) dirs.push(dir);
    }
    if (dirs.length === 0) continue;
    if (hash01(tile.tx, tile.ty, seed + 7210) >= FENCE_CHANCE) continue;
    const pick = dirs[Math.floor(hash01(tile.tx, tile.ty, seed + 7211) * dirs.length) % dirs.length];
    const px = tile.cx + pick[0] * FENCE_EDGE_OFFSET;
    const pz = tile.cz + pick[1] * FENCE_EDGE_OFFSET;
    if (surfaceSpread(surface, px, pz, 0.4) > FENCE_MAX_SPREAD) continue;
    const ground = surfaceHeightAt(surface, px, pz);
    if (ground <= WATER_LEVEL + 0.1) continue;
    fenceTiles.add(tile.t);
    fences.push({
      x: px,
      y: ground - FENCE_SINK,
      z: pz,
      rot: pick[0] === 0 ? 0 : Math.PI / 2,
      sx: 1,
      sy: 1,
      sz: 1,
      color: woodTint(
        hash01(tile.tx, tile.ty, seed + 7212),
        hash01(tile.tx + 3, tile.ty + 5, seed + 7213),
        hash01(tile.tx + 7, tile.ty + 2, seed + 7214),
      ),
    });
  }

  // Signposts sit on grass beside a flat pad and face it.
  const signTiles = new Set<number>();
  for (const tile of grass) {
    if (fieldTiles.has(tile.t) || fenceTiles.has(tile.t)) continue;
    const flatDirs: Array<readonly [number, number]> = [];
    for (const dir of CARDINALS) {
      const nx = tile.tx + dir[0];
      const ny = tile.ty + dir[1];
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      if (flat[ny * size + nx]) flatDirs.push(dir);
    }
    if (flatDirs.length === 0) continue;
    if (hash01(tile.tx, tile.ty, seed + 7310) >= SIGNPOST_CHANCE) continue;
    const pick = flatDirs[Math.floor(hash01(tile.tx, tile.ty, seed + 7311) * flatDirs.length) % flatDirs.length];
    const px = tile.cx + pick[0] * SIGN_OFFSET;
    const pz = tile.cz + pick[1] * SIGN_OFFSET;
    if (surfaceSpread(surface, px, pz, 0.09) > SIGN_MAX_SPREAD) continue;
    const ground = surfaceHeightAt(surface, px, pz);
    if (ground <= WATER_LEVEL + 0.1) continue;
    signTiles.add(tile.t);
    signposts.push({
      x: px,
      y: ground - SIGN_SINK,
      z: pz,
      rot: Math.atan2(pick[0], pick[1]),
      sx: 1,
      sy: 1,
      sz: 1,
      color: woodTint(
        hash01(tile.tx + 1, tile.ty + 4, seed + 7312),
        hash01(tile.tx + 6, tile.ty + 3, seed + 7313),
        hash01(tile.tx + 2, tile.ty + 8, seed + 7314),
      ),
    });
  }

  // Hay bales cluster beside fields, with rare lone bales out on lowland meadows.
  for (const tile of grass) {
    if (fieldTiles.has(tile.t) || fenceTiles.has(tile.t) || signTiles.has(tile.t)) continue;
    const nearField = CARDINALS.some((dir) => {
      const nx = tile.tx + dir[0];
      const ny = tile.ty + dir[1];
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) return false;
      return fieldTiles.has(ny * size + nx);
    });
    const roll = hash01(tile.tx, tile.ty, seed + 7410);
    let chosen = false;
    if (nearField && roll < HAY_BY_FIELD_CHANCE) chosen = true;
    else if (tile.h <= 2 && roll < HAY_MEADOW_CHANCE) chosen = true;
    if (!chosen) continue;
    const count = nearField && hash01(tile.tx + 4, tile.ty + 9, seed + 7411) < 0.35 ? 2 : 1;
    for (let i = 0; i < count; i++) {
      const baseX = count === 1 ? 0 : i === 0 ? 0.1 : -0.11;
      const baseZ = count === 1 ? 0 : i === 0 ? -0.08 : 0.1;
      const bx = tile.cx + baseX + (hash01(tile.tx * 5 + i, tile.ty * 7 + i, seed + 7412) - 0.5) * 0.06;
      const bz = tile.cz + baseZ + (hash01(tile.tx * 3 + i, tile.ty * 5 + i, seed + 7413) - 0.5) * 0.06;
      if (surfaceSpread(surface, bx, bz, 0.2) > BALE_MAX_SPREAD) continue;
      const ground = surfaceHeightAt(surface, bx, bz);
      if (ground <= WATER_LEVEL + 0.12) continue;
      const shade = 0.9 + hash01(tile.tx + i * 7, tile.ty + i * 3, seed + 7414) * 0.16;
      hayBales.push({
        x: bx,
        y: ground - BALE_SINK,
        z: bz,
        rot: hash01(tile.tx + i * 3, tile.ty + i * 11, seed + 7415) * Math.PI * 2,
        sx: 1,
        sy: 1,
        sz: 1,
        color: new THREE.Color(Math.min(1.08, shade), shade * 0.95, shade * 0.78),
      });
    }
  }

  const group = new THREE.Group();
  group.name = 'rural-props';
  const fieldMesh = buildInstancedLayer(createFieldGeometry(), fields, 'rural-fields');
  if (fieldMesh) group.add(fieldMesh);
  const fenceMesh = buildInstancedLayer(createFenceGeometry(), fences, 'rural-fences');
  if (fenceMesh) group.add(fenceMesh);
  const signMesh = buildInstancedLayer(createSignpostGeometry(), signposts, 'rural-signposts');
  if (signMesh) group.add(signMesh);
  const baleMesh = buildInstancedLayer(createHayBaleGeometry(), hayBales, 'rural-hay-bales');
  if (baleMesh) group.add(baleMesh);

  const counts: RuralPropCounts = {
    fields: fields.length,
    fences: fences.length,
    signposts: signposts.length,
    hayBales: hayBales.length,
    total: fields.length + fences.length + signposts.length + hayBales.length,
  };
  group.userData = counts;
  return group;
}

// Free every geometry, material and instance buffer in a rural props group.
export function disposeRuralPropsMesh(group: THREE.Group): void {
  disposeGroupDeep(group);
  group.clear();
}
