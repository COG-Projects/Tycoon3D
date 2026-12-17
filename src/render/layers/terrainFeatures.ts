import * as THREE from 'three';
import type { TerrainFeatures, TreeTile } from '../../sim/world/features';
import { TILE_SIZE, WATER_LEVEL } from '../constants';
import { tileCenterX, tileCenterZ, tileTopY } from '../coords';
import { mergeParts, part, type GeoPart } from '../geometryUtils';

// WLD-005 terrain features render layer: river channels and harvestable forests.
//
// The layer only reads TerrainFeatures and adds its own groups. River tiles get a thin
// water quad just above the water plane. Tree tiles get a low-poly trunk and canopy cluster
// whose tint varies by forest so forests read as separate woods from the top-down view.

export interface TerrainFeaturesLayerData {
  readonly riverCount: number;
  readonly riverTiles: number;
  readonly uniqueRiverTiles: number;
  readonly forestCount: number;
  readonly forestTiles: number;
  readonly harvestableTiles: number;
  readonly treeCount: number;
  readonly totalLogs: number;
}

export const TERRAIN_FEATURES_STYLE = Object.freeze({
  riverColor: 0x4f9fd4,
  riverAltColor: 0x3f8fc4,
  riverLift: 0.018,
  riverThickness: 0.028,
  riverInset: 0.02,
  trunkColor: 0x6b4a2f,
  canopyColors: [0x2f7d45, 0x3a8f52, 0x2b6f4e, 0x448f58] as const,
  trunkWidth: 0.07,
  trunkHeight: 0.22,
  canopyRadius: 0.21,
  canopyHeight: 0.44,
  canopyRadialSegments: 5,
});

function validateFeatures(features: TerrainFeatures): void {
  if (!features || typeof features !== 'object') {
    throw new Error('Terrain features are required.');
  }
  if (!Number.isInteger(features.mapSize) || features.mapSize <= 0) {
    throw new Error('Terrain features need a positive map size.');
  }
  if (!Array.isArray(features.heights) || features.heights.length !== features.mapSize * features.mapSize) {
    throw new Error('Terrain features heights must have mapSize * mapSize entries.');
  }
  if (!Array.isArray(features.rivers) || !Array.isArray(features.forests)) {
    throw new Error('Terrain features need rivers and forests lists.');
  }
}

/** Count rivers, water tiles and harvestable forest tiles for layer diagnostics. */
export function buildTerrainFeaturesLayerData(features: TerrainFeatures): TerrainFeaturesLayerData {
  validateFeatures(features);
  let riverTiles = 0;
  const uniqueRiverTiles = new Set<string>();
  for (const river of features.rivers) {
    riverTiles += river.tiles.length;
    for (const tile of river.tiles) uniqueRiverTiles.add(`${tile.x},${tile.y}`);
  }
  let forestTiles = 0;
  let harvestableTiles = 0;
  let treeCount = 0;
  let totalLogs = 0;
  for (const forest of features.forests) {
    forestTiles += forest.tiles.length;
    for (const tile of forest.tiles) {
      if (tile.harvestable) harvestableTiles += 1;
      treeCount += tile.trees;
      totalLogs += tile.logs;
    }
  }
  return Object.freeze({
    riverCount: features.rivers.length,
    riverTiles,
    uniqueRiverTiles: uniqueRiverTiles.size,
    forestCount: features.forests.length,
    forestTiles,
    harvestableTiles,
    treeCount,
    totalLogs,
  });
}

function createRiverMesh(features: TerrainFeatures): THREE.Mesh | null {
  const seen = new Set<string>();
  const parts: GeoPart[] = [];
  const tileSize = TILE_SIZE - TERRAIN_FEATURES_STYLE.riverInset * 2;
  for (const river of features.rivers) {
    for (const tile of river.tiles) {
      const key = `${tile.x},${tile.y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const color =
        (tile.x + tile.y) % 2 === 0
          ? TERRAIN_FEATURES_STYLE.riverColor
          : TERRAIN_FEATURES_STYLE.riverAltColor;
      parts.push(
        part(
          new THREE.BoxGeometry(tileSize, TERRAIN_FEATURES_STYLE.riverThickness, tileSize),
          color,
          tileCenterX(tile.x, features.mapSize),
          WATER_LEVEL + TERRAIN_FEATURES_STYLE.riverLift,
          tileCenterZ(tile.y, features.mapSize),
        ),
      );
    }
  }
  if (parts.length === 0) return null;
  const geometry = mergeParts(parts);
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'terrain-features-rivers';
  return mesh;
}

function hashTile(tile: TreeTile): number {
  let h = Math.imul(tile.x + 1, 374761393) ^ Math.imul(tile.y + 1, 668265263) ^ Math.imul(tile.forestId + 1, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

function createForestMesh(features: TerrainFeatures): THREE.Mesh | null {
  const parts: GeoPart[] = [];
  const style = TERRAIN_FEATURES_STYLE;
  for (const forest of features.forests) {
    const canopyColor = style.canopyColors[(forest.id - 1) % style.canopyColors.length]!;
    for (const tile of forest.tiles) {
      if (!tile.harvestable) continue;
      const x = tileCenterX(tile.x, features.mapSize);
      const z = tileCenterZ(tile.y, features.mapSize);
      const baseY = tileTopY(tile.height);
      const jitter = hashTile(tile);
      const dx = (((jitter & 0xff) / 255) - 0.5) * 0.16;
      const dz = ((((jitter >>> 8) & 0xff) / 255) - 0.5) * 0.16;
      const scale = 0.88 + Math.min(3, Math.max(0, tile.trees - 3)) * 0.06;
      parts.push(
        part(
          new THREE.BoxGeometry(style.trunkWidth, style.trunkHeight, style.trunkWidth),
          style.trunkColor,
          x + dx,
          baseY + style.trunkHeight / 2,
          z + dz,
        ),
      );
      parts.push(
        part(
          new THREE.ConeGeometry(style.canopyRadius * scale, style.canopyHeight * scale, style.canopyRadialSegments),
          canopyColor,
          x + dx,
          baseY + style.trunkHeight + (style.canopyHeight * scale) / 2 - 0.02,
          z + dz,
        ),
      );
    }
  }
  if (parts.length === 0) return null;
  const geometry = mergeParts(parts);
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'terrain-features-forests';
  return mesh;
}

/** Build the terrain features group: river water mesh and tree forest mesh. */
export function createTerrainFeaturesLayer(features: TerrainFeatures): THREE.Group {
  const data = buildTerrainFeaturesLayerData(features);
  const group = new THREE.Group();
  group.name = 'terrain-features';
  const rivers = createRiverMesh(features);
  if (rivers) group.add(rivers);
  const forests = createForestMesh(features);
  if (forests) group.add(forests);
  group.userData = { ...data };
  return group;
}

/** Free geometry and materials under a terrain features group. */
export function disposeTerrainFeaturesLayer(group: THREE.Group): void {
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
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
