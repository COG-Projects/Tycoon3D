import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { WATER_LEVEL } from '../../src/render/constants';
import { tileCenterX, tileCenterZ, worldToTileX, worldToTileY } from '../../src/render/coords';
import { buildFlatMask } from '../../src/render/flatMask';
import { createForestMesh } from '../../src/render/forest';
import { createTerrainSurface, surfaceHeightAt } from '../../src/render/terrain';
import { Simulation } from '../../src/sim/simulation';

const SEED = 12345;
const LAYERS = ['forest-spruce', 'forest-pine', 'forest-broadleaf', 'forest-bushes'] as const;

interface ForestCounts {
  spruce: number;
  pine: number;
  broadleaf: number;
  bushes: number;
  trees: number;
  forestTiles: number;
}

function layerOf(forest: THREE.Group, name: string): THREE.InstancedMesh {
  const mesh = forest.getObjectByName(name) as THREE.InstancedMesh | undefined;
  expect(mesh).toBeDefined();
  if (!mesh) throw new Error(`Missing forest layer ${name}.`);
  return mesh;
}

describe('forest and rural trees', () => {
  test('forest layers are instanced, colored and deterministic', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const surface = createTerrainSurface(heights, size, new Uint8Array(size * size));
    const forest = createForestMesh(surface, SEED);
    expect(forest.name).toBe('forest');
    expect(forest.children.length).toBe(4);

    const counts = forest.userData as ForestCounts;
    expect(counts.trees).toBeGreaterThan(3000);
    expect(counts.trees).toBeLessThan(8000);
    expect(counts.spruce).toBeGreaterThan(500);
    expect(counts.pine).toBeGreaterThan(500);
    expect(counts.broadleaf).toBeGreaterThan(500);
    expect(counts.bushes).toBeGreaterThan(150);
    expect(counts.forestTiles).toBeGreaterThan(1500);
    const land = heights.filter((h) => h > 0).length;
    expect(counts.forestTiles).toBeLessThan(land * 0.6);
    expect(counts.trees).toBe(counts.spruce + counts.pine + counts.broadleaf);

    const expected: Record<string, number> = {
      'forest-spruce': counts.spruce,
      'forest-pine': counts.pine,
      'forest-broadleaf': counts.broadleaf,
      'forest-bushes': counts.bushes,
    };
    for (const name of LAYERS) {
      const mesh = layerOf(forest, name);
      expect(mesh.isInstancedMesh).toBe(true);
      expect(mesh.count).toBe(expected[name]);
      expect(mesh.instanceColor).not.toBeNull();
      const material = mesh.material as THREE.MeshLambertMaterial;
      expect(material.vertexColors).toBe(true);
      const geo = mesh.geometry;
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      const nor = geo.getAttribute('normal') as THREE.BufferAttribute;
      const col = geo.getAttribute('color') as THREE.BufferAttribute;
      expect(pos.count).toBeGreaterThan(0);
      expect(nor.count).toBe(pos.count);
      expect(col.count).toBe(pos.count);
      geo.computeBoundingBox();
      const box = geo.boundingBox;
      expect(box).not.toBeNull();
      if (!box) continue;
      // Trunks start at the ground origin; tree tops rise well above it.
      expect(box.min.y).toBeGreaterThanOrEqual(-0.02);
      expect(box.max.y).toBeGreaterThan(0.15);
      if (name !== 'forest-bushes') expect(box.max.y).toBeGreaterThan(0.8);

      // Per-instance tint gives the forest natural color variety.
      const tints = new Set<string>();
      const tint = new THREE.Color();
      for (let i = 0; i < mesh.count; i++) {
        mesh.getColorAt(i, tint);
        tints.add(tint.getHexString());
      }
      expect(tints.size).toBeGreaterThan(50);
    }

    // forestTiles counts only tiles that actually hold at least one tree.
    const treeTiles = new Set<number>();
    const treeMatrix = new THREE.Matrix4();
    const treePoint = new THREE.Vector3();
    for (const name of ['forest-spruce', 'forest-pine', 'forest-broadleaf']) {
      const mesh = layerOf(forest, name);
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, treeMatrix);
        treePoint.setFromMatrixPosition(treeMatrix);
        const tx = worldToTileX(treePoint.x, size);
        const ty = worldToTileY(treePoint.z, size);
        treeTiles.add(ty * size + tx);
      }
    }
    expect(counts.forestTiles).toBe(treeTiles.size);

    // Same seed and surface give the same forest, down to every matrix and tint.
    const again = createForestMesh(surface, SEED);
    expect(again.userData).toEqual(forest.userData);
    const a = new THREE.Matrix4();
    const b = new THREE.Matrix4();
    const ca = new THREE.Color();
    const cb = new THREE.Color();
    for (const name of LAYERS) {
      const first = layerOf(forest, name);
      const second = layerOf(again, name);
      expect(second.count).toBe(first.count);
      for (let i = 0; i < first.count; i++) {
        first.getMatrixAt(i, a);
        second.getMatrixAt(i, b);
        expect(a.elements).toEqual(b.elements);
        first.getColorAt(i, ca);
        second.getColorAt(i, cb);
        expect(ca.getHexString()).toBe(cb.getHexString());
      }
    }

    // A different seed changes the forest.
    const other = createForestMesh(surface, SEED + 1);
    expect(other.userData).not.toEqual(forest.userData);
    const otherSpruce = layerOf(other, 'forest-spruce');
    otherSpruce.getMatrixAt(0, b);
    layerOf(forest, 'forest-spruce').getMatrixAt(0, a);
    expect(a.elements).not.toEqual(b.elements);
  });

  test('trees and bushes sit on dry natural ground inside their tiles', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const flat = new Uint8Array(size * size);
    const surface = createTerrainSurface(heights, size, flat);
    const forest = createForestMesh(surface, SEED);

    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const vertex = new THREE.Vector3();
    let worstBaseGap = -Infinity;

    for (const name of LAYERS) {
      const mesh = layerOf(forest, name);
      const geo = mesh.geometry;
      geo.computeBoundingBox();
      const box = geo.boundingBox;
      if (!box) throw new Error(`Layer ${name} has no bounds.`);
      // Use the larger horizontal extent on both axes so Y rotation cannot hide an overhang.
      const maxAbs = Math.max(
        Math.abs(box.min.x),
        Math.abs(box.max.x),
        Math.abs(box.min.z),
        Math.abs(box.max.z),
      );
      // Lowest vertices must touch the ground; higher canopy vertices are not base contact.
      const baseVertices: Array<readonly [number, number, number]> = [];
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      for (let v = 0; v < pos.count; v++) {
        if (pos.getY(v) <= box.min.y + 0.02) baseVertices.push([pos.getX(v), pos.getY(v), pos.getZ(v)]);
      }
      expect(baseVertices.length).toBeGreaterThan(0);

      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix);
        matrix.decompose(position, rotation, scale);
        expect(Number.isFinite(position.x)).toBe(true);
        expect(Number.isFinite(position.y)).toBe(true);
        expect(Number.isFinite(position.z)).toBe(true);
        expect(scale.x).toBeGreaterThan(0.5);
        expect(scale.y).toBeGreaterThan(0.5);
        expect(scale.y).toBeLessThan(2);

        const tx = worldToTileX(position.x, size);
        const ty = worldToTileY(position.z, size);
        expect(tx).toBeGreaterThanOrEqual(0);
        expect(ty).toBeGreaterThanOrEqual(0);
        expect(tx).toBeLessThan(size);
        expect(ty).toBeLessThan(size);
        const t = ty * size + tx;
        expect(heights[t]).toBeGreaterThan(0);
        expect(heights[t]).toBeLessThan(5);
        expect(flat[t]).toBe(0);

        // No tree or bush touches water, even at a diagonal corner.
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = tx + dx;
            const ny = ty + dy;
            const land = nx >= 0 && ny >= 0 && nx < size && ny < size && heights[ny * size + nx] > 0;
            expect(land).toBe(true);
          }
        }

        const ground = surfaceHeightAt(surface, position.x, position.z);
        expect(ground).toBeGreaterThan(WATER_LEVEL + 0.1);
        // The base is sunk a little into the ground, never floating above it.
        expect(position.y).toBeLessThanOrEqual(ground + 0.005);
        expect(position.y).toBeGreaterThanOrEqual(ground - 0.06);
        expect(position.y).toBeGreaterThan(WATER_LEVEL + 0.05);

        // The whole tree stays inside its own tile, so it cannot overlap a road or building next door.
        const cx = tileCenterX(tx, size);
        const cz = tileCenterZ(ty, size);
        expect(Math.abs(position.x - cx)).toBeLessThanOrEqual(0.21);
        expect(Math.abs(position.z - cz)).toBeLessThanOrEqual(0.21);
        expect(Math.abs(position.x - cx) + maxAbs * scale.x).toBeLessThanOrEqual(0.52);
        expect(Math.abs(position.z - cz) + maxAbs * scale.z).toBeLessThanOrEqual(0.52);

        // Lowest vertices sit on the drawn ground, even on a slope.
        for (const [bx, by, bz] of baseVertices) {
          vertex.set(bx, by, bz).applyMatrix4(matrix);
          const gap = vertex.y - surfaceHeightAt(surface, vertex.x, vertex.z);
          if (gap > worstBaseGap) worstBaseGap = gap;
        }

        // Steep slopes stay bare.
        const gx = surfaceHeightAt(surface, position.x + 0.2, position.z) - surfaceHeightAt(surface, position.x - 0.2, position.z);
        const gz = surfaceHeightAt(surface, position.x, position.z + 0.2) - surfaceHeightAt(surface, position.x, position.z - 0.2);
        expect(Math.max(Math.abs(gx), Math.abs(gz))).toBeLessThanOrEqual(0.25);
      }
    }
    expect(worstBaseGap).toBeLessThanOrEqual(0.035);
  });

  test('forest avoids built pads and regrows when pads are removed', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const flat = buildFlatMask(sim.state);
    const surface = createTerrainSurface(heights, size, flat);
    const forest = createForestMesh(surface, SEED);
    const counts = forest.userData as ForestCounts;
    expect(counts.trees).toBeGreaterThan(2500);

    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const perTile = new Map<number, number>();
    for (const name of LAYERS) {
      const mesh = layerOf(forest, name);
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix);
        position.setFromMatrixPosition(matrix);
        const tx = worldToTileX(position.x, size);
        const ty = worldToTileY(position.z, size);
        const t = ty * size + tx;
        expect(flat[t]).toBe(0);
        perTile.set(t, (perTile.get(t) ?? 0) + 1);
      }
    }

    // Pick a dense forest tile and turn a 5x5 block around it into flat pads.
    let bestTile = -1;
    let bestCount = 0;
    for (const [t, n] of perTile) {
      if (n > bestCount) {
        bestCount = n;
        bestTile = t;
      }
    }
    expect(bestCount).toBeGreaterThanOrEqual(2);
    const bx = bestTile % size;
    const by = Math.floor(bestTile / size);
    const blocked = new Uint8Array(flat);
    for (let y = by - 2; y <= by + 2; y++) {
      for (let x = bx - 2; x <= bx + 2; x++) {
        if (x >= 0 && y >= 0 && x < size && y < size) blocked[y * size + x] = 1;
      }
    }
    const blockedSurface = createTerrainSurface(heights, size, blocked);
    const cleared = createForestMesh(blockedSurface, SEED);
    const clearedCounts = cleared.userData as ForestCounts;
    expect(clearedCounts.trees).toBeLessThan(counts.trees);
    for (const name of LAYERS) {
      const mesh = layerOf(cleared, name);
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix);
        position.setFromMatrixPosition(matrix);
        const tx = worldToTileX(position.x, size);
        const ty = worldToTileY(position.z, size);
        expect(blocked[ty * size + tx]).toBe(0);
      }
    }

    // Removing the pads restores the exact same forest.
    const restored = createForestMesh(surface, SEED);
    expect(restored.userData).toEqual(forest.userData);
    const a = new THREE.Matrix4();
    const b = new THREE.Matrix4();
    for (const name of LAYERS) {
      const first = layerOf(forest, name);
      const second = layerOf(restored, name);
      for (let i = 0; i < first.count; i++) {
        first.getMatrixAt(i, a);
        second.getMatrixAt(i, b);
        expect(a.elements).toEqual(b.elements);
      }
    }
  });

  test('species mix follows elevation and stays off rocky peaks', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const surface = createTerrainSurface(heights, size, new Uint8Array(size * size));
    const forest = createForestMesh(surface, SEED);

    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const meanHeight = (name: string): number => {
      const mesh = layerOf(forest, name);
      let sum = 0;
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix);
        position.setFromMatrixPosition(matrix);
        const tx = worldToTileX(position.x, size);
        const ty = worldToTileY(position.z, size);
        const h = heights[ty * size + tx];
        if (name === 'forest-bushes') expect(h).toBeLessThanOrEqual(3);
        else expect(h).toBeLessThanOrEqual(4);
        sum += h;
      }
      return sum / mesh.count;
    };

    const spruce = meanHeight('forest-spruce');
    const pine = meanHeight('forest-pine');
    const broadleaf = meanHeight('forest-broadleaf');
    const bush = meanHeight('forest-bushes');
    // Spruce favors higher ground; broadleaf favors the lowlands; pine sits between.
    expect(spruce).toBeGreaterThan(broadleaf + 0.3);
    expect(pine).toBeGreaterThan(broadleaf + 0.1);
    expect(spruce).toBeGreaterThan(pine);
    expect(bush).toBeGreaterThan(0);
    expect(bush).toBeLessThan(spruce);
  });

  test('forest coverage stays full across random seeds', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const sim = Simulation.newGame(seed);
      const { heights, mapSize: size } = sim.state;
      const surface = createTerrainSurface(heights, size, new Uint8Array(size * size));
      const forest = createForestMesh(surface, seed);
      const counts = forest.userData as ForestCounts;
      const land = heights.filter((h) => h > 0).length;
      expect(counts.trees).toBeGreaterThan(3200);
      expect(counts.trees).toBeLessThan(7200);
      expect(counts.forestTiles / land).toBeGreaterThan(0.25);
      expect(counts.forestTiles / land).toBeLessThan(0.5);
      expect(counts.spruce).toBeGreaterThan(900);
      expect(counts.pine).toBeGreaterThan(900);
      expect(counts.broadleaf).toBeGreaterThan(900);
      expect(counts.bushes).toBeGreaterThan(180);
    }
  });

  test('fully built or water-only worlds have no forest', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const built = createTerrainSurface(heights, size, new Uint8Array(size * size).fill(1));
    const none = createForestMesh(built, SEED);
    expect(none.name).toBe('forest');
    expect(none.children.length).toBe(0);
    expect(none.userData).toEqual({ spruce: 0, pine: 0, broadleaf: 0, bushes: 0, trees: 0, forestTiles: 0 });

    const water = createTerrainSurface(new Array<number>(size * size).fill(0), size, new Uint8Array(size * size));
    const noneWater = createForestMesh(water, SEED);
    expect(noneWater.children.length).toBe(0);
    expect((noneWater.userData as ForestCounts).trees).toBe(0);
  });
});
