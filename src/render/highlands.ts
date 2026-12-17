import * as THREE from 'three';
import { WATER_LEVEL } from './constants';
import { tileCenterX, tileCenterZ } from './coords';
import { buildInstancedLayer, mergeParts, part, type InstanceRecord } from './geometryUtils';
import { hash01, valueNoise } from './noise';
import { surfaceHeightAt, surfaceSpread, type TerrainSurface } from './terrain';

// Visual-only rock spires and slabs on the highest ground (levels 5 and 6). They break up
// the bare rocky plateaus without touching forests, towns, roads or the waterline. They are
// not saved and not in the pick list.

// Stacked faceted rocks form a short, irregular spire.
function createSpireGeometry(): THREE.BufferGeometry {
  return mergeParts([
    part(new THREE.DodecahedronGeometry(0.22, 0), 0x9a9488, 0, 0.42, 0, 0.85, 1.9, 0.85),
    part(new THREE.DodecahedronGeometry(0.14, 0), 0xa8a195, 0.06, 0.78, -0.04, 0.8, 1.6, 0.8),
    part(new THREE.DodecahedronGeometry(0.12, 0), 0x8f897d, 0.14, 0.12, 0.08, 1.0, 0.8, 0.9),
  ]);
}

// Low, wide rock slabs sit partly sunk into the plateau.
function createSlabGeometry(): THREE.BufferGeometry {
  return mergeParts([
    part(new THREE.DodecahedronGeometry(0.26, 0), 0x9d978b, 0, 0.1, 0, 1.15, 0.55, 0.95),
    part(new THREE.DodecahedronGeometry(0.16, 0), 0xaaa398, 0.14, 0.12, -0.06, 1.0, 0.6, 0.9),
    part(new THREE.DodecahedronGeometry(0.12, 0), 0x918b80, -0.13, 0.08, 0.08, 1.0, 0.55, 0.9),
  ]);
}

// Near-white instance tint. The rock palette is already baked into the geometry vertex
// colors, so a rock color here would darken every rock twice. Tint only varies shade and
// warmth a little, so the baked palette keeps its true brightness.
function rockTint(h1: number, h2: number, h3: number): THREE.Color {
  const shade = 0.9 + h1 * 0.16;
  const r = Math.min(1.06, shade * (0.97 + h2 * 0.06));
  const g = Math.min(1.06, shade * (0.98 + h3 * 0.04));
  const b = Math.min(1.06, shade * (0.95 + h2 * 0.06));
  return new THREE.Color(r, g, b);
}

export function createHighlandMesh(surface: TerrainSurface, seed: number): THREE.Group {
  const { size, heights, flat } = surface;
  const spires: InstanceRecord[] = [];
  const slabs: InstanceRecord[] = [];

  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      const t = ty * size + tx;
      const h = heights[t];
      if (h < 5 || flat[t]) continue;

      const cluster = valueNoise(tx * 0.16 + 3.1, ty * 0.16 + 7.4, seed + 6101);
      const cluster2 = valueNoise(tx * 0.21 + 8.3, ty * 0.21 + 2.6, seed + 6102);
      const spireChance = (h >= 6 ? 0.3 : 0.19) * (0.4 + cluster * 1.2);
      const slabChance = (h >= 6 ? 0.25 : 0.18) * (0.5 + cluster2 * 1.0);
      const roll = hash01(tx, ty, seed + 6110);
      let kind: 'spire' | 'slab' | null = null;
      if (roll < spireChance) kind = 'spire';
      else if (roll < spireChance + slabChance) kind = 'slab';
      if (!kind) continue;

      const cx = tileCenterX(tx, size);
      const cz = tileCenterZ(ty, size);
      const wx = cx + (hash01(tx * 3 + 1, ty * 5 + 2, seed + 6120) - 0.5) * 0.28;
      const wz = cz + (hash01(tx * 5 + 3, ty * 3 + 1, seed + 6121) - 0.5) * 0.28;
      const ground = surfaceHeightAt(surface, wx, wz);
      if (ground <= WATER_LEVEL + 0.1) continue;
      if (surfaceSpread(surface, wx, wz, 0.2) > (kind === 'spire' ? 0.16 : 0.14)) continue;

      const salt = kind === 'spire' ? 1 : 2;
      const scale = 0.8 + hash01(tx * 7 + salt, ty * 11 + 3, seed + 6130) * 0.35;
      const sy = scale * (0.85 + hash01(tx * 5 + 2, ty * 7 + 5, seed + 6131) * 0.3);
      const record: InstanceRecord = {
        x: wx,
        y: ground - 0.08 * scale,
        z: wz,
        rot: hash01(tx * 13 + 5, ty * 17 + 3, seed + 6134) * Math.PI * 2,
        sx: scale,
        sy,
        sz: scale,
        color: rockTint(
          hash01(tx + 4, ty + 7, seed + 6132),
          hash01(tx + 9, ty + 2, seed + 6133),
          hash01(tx + 2, ty + 11, seed + 6135),
        ),
      };
      if (kind === 'spire') spires.push(record);
      else slabs.push(record);
    }
  }

  const group = new THREE.Group();
  group.name = 'highlands';
  const spireMesh = buildInstancedLayer(createSpireGeometry(), spires, 'highland-spires');
  if (spireMesh) group.add(spireMesh);
  const slabMesh = buildInstancedLayer(createSlabGeometry(), slabs, 'highland-slabs');
  if (slabMesh) group.add(slabMesh);
  group.userData = {
    spires: spires.length,
    slabs: slabs.length,
    total: spires.length + slabs.length,
  };
  return group;
}
