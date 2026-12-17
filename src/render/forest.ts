import * as THREE from 'three';
import { WATER_LEVEL } from './constants';
import { tileCenterX, tileCenterZ } from './coords';
import { buildInstancedLayer, mergeParts, part, type InstanceRecord } from './geometryUtils';
import { fbm, hash01, valueNoise } from './noise';
import { surfaceHeightAt, surfaceSpread, type TerrainSurface } from './terrain';

// Visual-only forests and rural trees. Trees are placed from the map seed and the drawn
// terrain, never on water, beaches, roads, towns, industries, depots or stops. They are
// not saved and not in the pick list. When a tile becomes a flat pad its trees vanish;
// when the pad is removed the same trees grow back from the seed.

type TreeSpecies = 'spruce' | 'pine' | 'broadleaf';
type ForestLayer = TreeSpecies | 'bush';

interface ForestCollection {
  layers: Record<ForestLayer, InstanceRecord[]>;
  forestTiles: number;
}

// Share of eligible natural land that becomes forest, and share that becomes dense core.
// Thresholds come from each seed's own score distribution so every new game gets a full
// rural island instead of a sparse or overcrowded one.
const FOREST_SHARE = 0.56;
const CORE_SHARE = 0.28;

const OFFSETS_1: ReadonlyArray<readonly [number, number]> = [[0, 0]];
const OFFSETS_2: ReadonlyArray<readonly [number, number]> = [
  [-0.13, -0.09],
  [0.13, 0.09],
];
const OFFSETS_3: ReadonlyArray<readonly [number, number]> = [
  [-0.13, -0.11],
  [0.13, -0.09],
  [0, 0.14],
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

// Slow noise makes broad forest blocks; faster noise cuts clearings and ragged edges.
function forestScore(tx: number, ty: number, seed: number): number {
  const region = fbm(tx * 0.043 + 11.3, ty * 0.043 + 4.7, seed + 5101, 3);
  const clearing = valueNoise(tx * 0.115 + 2.1, ty * 0.115 + 8.4, seed + 5102);
  const detail = valueNoise(tx * 0.29 + 5.5, ty * 0.29 + 1.2, seed + 5103);
  return region + (clearing - 0.5) * 0.17 + (detail - 0.5) * 0.05;
}

// Dark spruce: a short trunk with three stacked, faceted cones.
function createSpruceGeometry(): THREE.BufferGeometry {
  return mergeParts([
    part(new THREE.CylinderGeometry(0.045, 0.065, 0.34, 6, 1, true), 0x6b4a32, 0, 0.17, 0),
    part(new THREE.ConeGeometry(0.27, 0.46, 6), 0x2f5d3a, 0, 0.44, 0),
    part(new THREE.ConeGeometry(0.21, 0.4, 6), 0x356a41, 0, 0.68, 0),
    part(new THREE.ConeGeometry(0.145, 0.34, 6), 0x3c7447, 0, 0.9, 0),
  ]);
}

// Lighter pine: a taller bare trunk and narrower, lighter green tiers.
function createPineGeometry(): THREE.BufferGeometry {
  return mergeParts([
    part(new THREE.CylinderGeometry(0.04, 0.055, 0.46, 6, 1, true), 0x74533a, 0, 0.23, 0),
    part(new THREE.ConeGeometry(0.2, 0.42, 6), 0x4a8548, 0, 0.66, 0),
    part(new THREE.ConeGeometry(0.155, 0.38, 6), 0x55934f, 0, 0.88, 0),
    part(new THREE.ConeGeometry(0.105, 0.3, 6), 0x5fa057, 0, 1.07, 0),
  ]);
}

// Round broadleaf tree: a trunk with three clustered low-poly leaf blobs.
function createBroadleafGeometry(): THREE.BufferGeometry {
  return mergeParts([
    part(new THREE.CylinderGeometry(0.05, 0.075, 0.42, 6, 1, true), 0x6e4d35, 0, 0.21, 0),
    part(new THREE.IcosahedronGeometry(0.27, 0), 0x5a9c4d, 0, 0.62, 0, 1, 0.85, 1),
    part(new THREE.IcosahedronGeometry(0.2, 0), 0x69ad58, 0.13, 0.76, 0.05, 1, 0.9, 1),
    part(new THREE.IcosahedronGeometry(0.17, 0), 0x77b962, -0.12, 0.72, -0.06, 1, 0.9, 1),
  ]);
}

// Low bush for forest edges, meadows and broken hedgerows.
function createBushGeometry(): THREE.BufferGeometry {
  return mergeParts([
    part(new THREE.IcosahedronGeometry(0.17, 0), 0x5c9a4b, 0, 0.12, 0, 1.1, 0.75, 1),
    part(new THREE.IcosahedronGeometry(0.12, 0), 0x6aa957, 0.11, 0.14, 0.03, 1, 0.8, 1),
  ]);
}

function instanceTint(h1: number, h2: number, h3: number): THREE.Color {
  const b = 0.86 + h1 * 0.18;
  const r = Math.min(1.06, b * (0.96 + h2 * 0.08));
  const g = Math.min(1.06, b * (0.97 + h3 * 0.06));
  const bl = Math.min(1.06, b * (0.92 + h2 * 0.08));
  return new THREE.Color(r, g, bl);
}

function collectForestInstances(surface: TerrainSurface, seed: number): ForestCollection {
  const { size, heights, flat } = surface;
  const layers: Record<ForestLayer, InstanceRecord[]> = {
    spruce: [],
    pine: [],
    broadleaf: [],
    bush: [],
  };

  // First pass: score every eligible natural tile, then pick thresholds from this seed's
  // own distribution so forest coverage stays steady across random new games.
  const scores = new Float32Array(size * size);
  const eligibleScores: number[] = [];
  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      const t = ty * size + tx;
      const h = heights[t];
      if (h <= 0 || h >= 5 || flat[t]) continue;
      if (touchesWater(heights, size, tx, ty)) continue;
      const score = forestScore(tx, ty, seed);
      scores[t] = score;
      eligibleScores.push(score);
    }
  }
  eligibleScores.sort((a, b) => a - b);
  const forestThreshold = quantile(eligibleScores, 1 - FOREST_SHARE);
  const coreThreshold = quantile(eligibleScores, 1 - CORE_SHARE);

  let forestTiles = 0;

  const addBush = (tx: number, ty: number, wx: number, wz: number, salt: number): void => {
    const ground = surfaceHeightAt(surface, wx, wz);
    if (ground <= WATER_LEVEL + 0.08) return;
    if (surfaceSpread(surface, wx, wz, 0.18) > 0.18) return;
    const scale = 0.75 + hash01(tx * 5 + salt, ty * 7 + salt, seed + 5320) * 0.4;
    const sy = scale * (0.82 + hash01(tx * 7 + salt, ty * 3 + salt, seed + 5321) * 0.3);
    layers.bush.push({
      x: wx,
      y: ground - 0.03 * scale,
      z: wz,
      rot: hash01(tx + salt, ty + salt * 3, seed + 5322) * Math.PI * 2,
      sx: scale,
      sy,
      sz: scale,
      color: instanceTint(
        hash01(tx + salt * 2, ty + salt, seed + 5323),
        hash01(tx + salt * 3, ty + salt * 5, seed + 5324),
        hash01(tx + salt * 7, ty + salt * 2, seed + 5325),
      ),
    });
  };

  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      const t = ty * size + tx;
      const h = heights[t];
      if (h <= 0 || h >= 5 || flat[t]) continue;
      if (touchesWater(heights, size, tx, ty)) continue;

      const cx = tileCenterX(tx, size);
      const cz = tileCenterZ(ty, size);
      const forest = scores[t];
      const isForest = forest > forestThreshold;
      const isCore = h <= 3 && forest > coreThreshold;

      let count = 0;
      if (isForest) {
        if (isCore) count = 2 + (hash01(tx, ty, seed + 5210) < 0.35 ? 1 : 0);
        else count = hash01(tx, ty, seed + 5211) < 0.72 ? 1 : 0;
        // High ground stays open and rocky: thin the trees on level 4.
        if (h === 4) count = count > 0 && hash01(tx, ty, seed + 5213) < 0.65 ? 1 : 0;
      } else {
        const edge = forest > forestThreshold - 0.06;
        const loneChance = edge ? 0.085 : 0.012;
        if (hash01(tx, ty, seed + 5212) < loneChance) count = 1;
      }

      let placed = false;
      if (count > 0) {
        const offsets = count === 1 ? OFFSETS_1 : count === 2 ? OFFSETS_2 : OFFSETS_3;
        for (let i = 0; i < count; i++) {
          const [ox, oz] = offsets[i];
          const wx = cx + ox + (hash01(tx * 13 + i * 7, ty * 17 + i * 3, seed + 5220) - 0.5) * 0.05;
          const wz = cz + oz + (hash01(tx * 11 + i * 5, ty * 13 + i * 7, seed + 5221) - 0.5) * 0.05;
          const ground = surfaceHeightAt(surface, wx, wz);
          if (ground <= WATER_LEVEL + 0.1) continue;
          if (surfaceSpread(surface, wx, wz, 0.2) > 0.24) continue;

          const r = hash01(tx * 7 + i * 3, ty * 11 + i * 5, seed + 5230);
          let species: TreeSpecies;
          if (h >= 4) species = r < 0.72 ? 'spruce' : 'pine';
          else if (h === 3) species = r < 0.42 ? 'spruce' : r < 0.8 ? 'pine' : 'broadleaf';
          else if (isCore) species = r < 0.34 ? 'spruce' : r < 0.68 ? 'pine' : 'broadleaf';
          else if (isForest) species = r < 0.18 ? 'spruce' : r < 0.48 ? 'pine' : 'broadleaf';
          else species = r < 0.08 ? 'spruce' : r < 0.28 ? 'pine' : 'broadleaf';

          const baseScale = species === 'broadleaf' ? 0.82 : 1.0;
          const scale =
            baseScale *
            (0.82 + hash01(tx * 3 + i * 11, ty * 5 + i * 7, seed + 5231) * 0.36) *
            (isCore ? 1.05 : 1.0);
          const sy = scale * (0.9 + hash01(tx * 5 + i * 3, ty * 7 + i * 13, seed + 5232) * 0.25);
          layers[species].push({
            x: wx,
            y: ground - 0.025 * scale,
            z: wz,
            rot: hash01(tx * 17 + i * 5, ty * 19 + i * 11, seed + 5233) * Math.PI * 2,
            sx: scale,
            sy,
            sz: scale,
            color: instanceTint(
              hash01(tx + i * 3, ty + i * 7, seed + 5234),
              hash01(tx + i * 5, ty + i * 11, seed + 5235),
              hash01(tx + i * 13, ty + i * 17, seed + 5236),
            ),
          });
          placed = true;
        }
      }
      if (placed) forestTiles++;

      // Bushes: broken hedgerow rows across open lowland, plus scattered bushes at forest edges.
      if (h <= 3) {
        const hedgeRow =
          h <= 2 &&
          ty % 8 === 3 &&
          forest < forestThreshold + 0.04 &&
          valueNoise(tx * 0.07, ty * 0.07, seed + 5310) > 0.5 &&
          hash01(tx, ty, seed + 5311) < 0.45;
        if (hedgeRow) {
          for (const bx of [-0.18, 0.18]) {
            const salt = bx < 0 ? 1 : 2;
            const wx = cx + bx + (hash01(tx * 3 + salt, ty * 5, seed + 5312) - 0.5) * 0.06;
            const wz = cz + (hash01(tx * 5, ty * 7 + salt, seed + 5313) - 0.5) * 0.1;
            addBush(tx, ty, wx, wz, salt);
          }
        } else {
          const bushChance = forest > forestThreshold - 0.06 && forest <= coreThreshold ? 0.07 : 0.025;
          if (hash01(tx, ty, seed + 5314) < bushChance) {
            const wx = cx + (hash01(tx * 7 + 3, ty * 3 + 5, seed + 5315) - 0.5) * 0.36;
            const wz = cz + (hash01(tx * 3 + 9, ty * 7 + 1, seed + 5316) - 0.5) * 0.36;
            addBush(tx, ty, wx, wz, 3);
          }
        }
      }
    }
  }

  return { layers, forestTiles };
}

function buildForestGroup(collection: ForestCollection): THREE.Group {
  const { layers, forestTiles } = collection;
  const group = new THREE.Group();
  group.name = 'forest';

  const spruceMesh = buildInstancedLayer(createSpruceGeometry(), layers.spruce, 'forest-spruce');
  if (spruceMesh) group.add(spruceMesh);
  const pineMesh = buildInstancedLayer(createPineGeometry(), layers.pine, 'forest-pine');
  if (pineMesh) group.add(pineMesh);
  const broadleafMesh = buildInstancedLayer(createBroadleafGeometry(), layers.broadleaf, 'forest-broadleaf');
  if (broadleafMesh) group.add(broadleafMesh);
  const bushMesh = buildInstancedLayer(createBushGeometry(), layers.bush, 'forest-bushes');
  if (bushMesh) group.add(bushMesh);

  group.userData = {
    spruce: layers.spruce.length,
    pine: layers.pine.length,
    broadleaf: layers.broadleaf.length,
    bushes: layers.bush.length,
    trees: layers.spruce.length + layers.pine.length + layers.broadleaf.length,
    forestTiles,
  };
  return group;
}

// Build the forest layer for the current terrain and flat mask. Four instanced draw calls:
// spruce, pine, broadleaf and bushes. Trees sit on the drawn ground and stay inside their tile.
export function createForestMesh(surface: TerrainSurface, seed: number): THREE.Group {
  return buildForestGroup(collectForestInstances(surface, seed));
}
