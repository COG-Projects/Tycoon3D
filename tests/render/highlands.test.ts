import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { WATER_LEVEL } from '../../src/render/constants';
import { tileCenterX, tileCenterZ, worldToTileX, worldToTileY } from '../../src/render/coords';
import { buildFlatMask } from '../../src/render/flatMask';
import { createForestMesh } from '../../src/render/forest';
import { createHighlandMesh } from '../../src/render/highlands';
import { createTerrainSurface, surfaceHeightAt } from '../../src/render/terrain';
import { Simulation } from '../../src/sim/simulation';

const SEED = 12345;
const LAYERS = ['highland-spires', 'highland-slabs'] as const;

interface HighlandCounts {
  spires: number;
  slabs: number;
  total: number;
}

function layerOf(group: THREE.Group, name: string): THREE.InstancedMesh {
  const mesh = group.getObjectByName(name) as THREE.InstancedMesh | undefined;
  expect(mesh).toBeDefined();
  if (!mesh) throw new Error(`Missing highland layer ${name}.`);
  return mesh;
}

describe('highland rock details', () => {
  test('highland layers are instanced, colored and deterministic', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const surface = createTerrainSurface(heights, size, new Uint8Array(size * size));
    const highlands = createHighlandMesh(surface, SEED);
    expect(highlands.name).toBe('highlands');
    expect(highlands.children.length).toBe(2);

    const counts = highlands.userData as HighlandCounts;
    expect(counts.spires).toBeGreaterThan(100);
    expect(counts.slabs).toBeGreaterThan(100);
    expect(counts.total).toBe(counts.spires + counts.slabs);
    expect(counts.total).toBeLessThan(1500);

    const expected: Record<string, number> = {
      'highland-spires': counts.spires,
      'highland-slabs': counts.slabs,
    };
    for (const name of LAYERS) {
      const mesh = layerOf(highlands, name);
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
      expect(box.min.y).toBeGreaterThanOrEqual(-0.06);
      if (name === 'highland-spires') expect(box.max.y).toBeGreaterThan(0.7);
      else expect(box.max.y).toBeGreaterThan(0.15);

      const tints = new Set<string>();
      const tint = new THREE.Color();
      for (let i = 0; i < mesh.count; i++) {
        mesh.getColorAt(i, tint);
        tints.add(tint.getHexString());
      }
      expect(tints.size).toBeGreaterThan(30);
    }

    // Same seed and surface give the same rocks, down to every matrix and tint.
    const again = createHighlandMesh(surface, SEED);
    expect(again.userData).toEqual(highlands.userData);
    const a = new THREE.Matrix4();
    const b = new THREE.Matrix4();
    const ca = new THREE.Color();
    const cb = new THREE.Color();
    for (const name of LAYERS) {
      const first = layerOf(highlands, name);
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

    // A different seed changes the rock layout.
    const other = createHighlandMesh(surface, 1);
    expect(other.userData).not.toEqual(highlands.userData);
    const otherSpires = layerOf(other, 'highland-spires');
    otherSpires.getMatrixAt(0, b);
    layerOf(highlands, 'highland-spires').getMatrixAt(0, a);
    expect(a.elements).not.toEqual(b.elements);
  });

  test('rock instance tints are near-white shades so baked rock colors keep their brightness', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const surface = createTerrainSurface(heights, size, new Uint8Array(size * size));
    const highlands = createHighlandMesh(surface, SEED);
    const tint = new THREE.Color();

    for (const name of LAYERS) {
      const mesh = layerOf(highlands, name);
      const geo = mesh.geometry;
      const col = geo.getAttribute('color') as THREE.BufferAttribute;

      // The rock palette is baked into the vertex colors.
      let brightest = -Infinity;
      let bestVertex = 0;
      for (let v = 0; v < col.count; v++) {
        const lum = 0.2126 * col.getX(v) + 0.7152 * col.getY(v) + 0.0722 * col.getZ(v);
        if (lum > brightest) {
          brightest = lum;
          bestVertex = v;
        }
      }
      expect(brightest).toBeGreaterThan(0.25);
      const bakedR = col.getX(bestVertex);
      const bakedG = col.getY(bestVertex);
      const bakedB = col.getZ(bestVertex);

      let minChannel = Infinity;
      let maxChannel = 0;
      for (let i = 0; i < mesh.count; i++) {
        mesh.getColorAt(i, tint);
        const lo = Math.min(tint.r, tint.g, tint.b);
        const hi = Math.max(tint.r, tint.g, tint.b);
        // Near-white multiplier, never a second copy of the rock color.
        expect(lo).toBeGreaterThanOrEqual(0.85);
        expect(hi).toBeLessThanOrEqual(1.08);
        expect(hi / lo).toBeLessThan(1.25);
        minChannel = Math.min(minChannel, lo);
        maxChannel = Math.max(maxChannel, hi);

        // The rendered rock (baked vertex color x instance tint) keeps the true brightness.
        const rendered =
          0.2126 * bakedR * tint.r + 0.7152 * bakedG * tint.g + 0.0722 * bakedB * tint.b;
        expect(rendered).toBeGreaterThanOrEqual(brightest * 0.85);
      }
      // Instances vary in shade, but all stay close to white.
      expect(minChannel).toBeGreaterThanOrEqual(0.85);
      expect(maxChannel).toBeLessThanOrEqual(1.08);
      expect(maxChannel - minChannel).toBeGreaterThan(0.05);
    }
  });

  test('rocks sit on high ground inside their tiles and touch the ground', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const flat = new Uint8Array(size * size);
    const surface = createTerrainSurface(heights, size, flat);
    const highlands = createHighlandMesh(surface, SEED);

    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const vertex = new THREE.Vector3();
    let worstBaseGap = -Infinity;

    for (const name of LAYERS) {
      const mesh = layerOf(highlands, name);
      const geo = mesh.geometry;
      geo.computeBoundingBox();
      const box = geo.boundingBox;
      if (!box) throw new Error(`Layer ${name} has no bounds.`);
      const maxAbs = Math.max(
        Math.abs(box.min.x),
        Math.abs(box.max.x),
        Math.abs(box.min.z),
        Math.abs(box.max.z),
      );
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
        expect(heights[t]).toBeGreaterThanOrEqual(5);
        expect(heights[t]).toBeLessThanOrEqual(6);
        expect(flat[t]).toBe(0);

        const ground = surfaceHeightAt(surface, position.x, position.z);
        expect(ground).toBeGreaterThan(WATER_LEVEL + 0.1);
        expect(position.y).toBeLessThanOrEqual(ground + 0.005);
        expect(position.y).toBeGreaterThanOrEqual(ground - 0.12);

        const cx = tileCenterX(tx, size);
        const cz = tileCenterZ(ty, size);
        expect(Math.abs(position.x - cx)).toBeLessThanOrEqual(0.2);
        expect(Math.abs(position.z - cz)).toBeLessThanOrEqual(0.2);
        expect(Math.abs(position.x - cx) + maxAbs * scale.x).toBeLessThanOrEqual(0.52);
        expect(Math.abs(position.z - cz) + maxAbs * scale.z).toBeLessThanOrEqual(0.52);

        for (const [bx, by, bz] of baseVertices) {
          vertex.set(bx, by, bz).applyMatrix4(matrix);
          const gap = vertex.y - surfaceHeightAt(surface, vertex.x, vertex.z);
          if (gap > worstBaseGap) worstBaseGap = gap;
        }

        const gx = surfaceHeightAt(surface, position.x + 0.2, position.z) - surfaceHeightAt(surface, position.x - 0.2, position.z);
        const gz = surfaceHeightAt(surface, position.x, position.z + 0.2) - surfaceHeightAt(surface, position.x, position.z - 0.2);
        expect(Math.max(Math.abs(gx), Math.abs(gz))).toBeLessThanOrEqual(0.2);
      }
    }
    expect(worstBaseGap).toBeLessThanOrEqual(0.035);
  });

  test('highland rocks avoid built pads and regrow when pads are removed', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const flat = buildFlatMask(sim.state);
    const surface = createTerrainSurface(heights, size, flat);
    const highlands = createHighlandMesh(surface, SEED);
    const counts = highlands.userData as HighlandCounts;

    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const perTile = new Map<number, number>();
    for (const name of LAYERS) {
      const mesh = layerOf(highlands, name);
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

    let bestTile = -1;
    let bestCount = 0;
    for (const [t, n] of perTile) {
      if (n > bestCount) {
        bestCount = n;
        bestTile = t;
      }
    }
    expect(bestCount).toBeGreaterThanOrEqual(1);
    const bx = bestTile % size;
    const by = Math.floor(bestTile / size);
    const blocked = new Uint8Array(flat);
    for (let y = by - 2; y <= by + 2; y++) {
      for (let x = bx - 2; x <= bx + 2; x++) {
        if (x >= 0 && y >= 0 && x < size && y < size) blocked[y * size + x] = 1;
      }
    }
    const blockedSurface = createTerrainSurface(heights, size, blocked);
    const cleared = createHighlandMesh(blockedSurface, SEED);
    const clearedCounts = cleared.userData as HighlandCounts;
    expect(clearedCounts.total).toBeLessThan(counts.total);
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

    // Removing the pads restores the exact same rocks.
    const restored = createHighlandMesh(surface, SEED);
    expect(restored.userData).toEqual(highlands.userData);
    const a = new THREE.Matrix4();
    const b = new THREE.Matrix4();
    for (const name of LAYERS) {
      const first = layerOf(highlands, name);
      const second = layerOf(restored, name);
      for (let i = 0; i < first.count; i++) {
        first.getMatrixAt(i, a);
        second.getMatrixAt(i, b);
        expect(a.elements).toEqual(b.elements);
      }
    }
  });

  test('highland rocks stay on high ground across seeds and never share tiles with forest', () => {
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12345]) {
      const sim = Simulation.newGame(seed);
      const { heights, mapSize: size } = sim.state;
      const surface = createTerrainSurface(heights, size, new Uint8Array(size * size));
      const highlands = createHighlandMesh(surface, seed);
      const forest = createForestMesh(surface, seed);
      const counts = highlands.userData as HighlandCounts;

      let highTiles = 0;
      for (let i = 0; i < heights.length; i++) if (heights[i] >= 5) highTiles++;
      if (highTiles === 0) expect(counts.total).toBe(0);
      if (highTiles >= 50) expect(counts.total).toBeGreaterThan(0);
      expect(counts.total).toBeLessThanOrEqual(highTiles);

      const highlandTiles = new Set<number>();
      for (const name of LAYERS) {
        const mesh = highlands.getObjectByName(name) as THREE.InstancedMesh | undefined;
        if (!mesh) continue;
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, matrix);
          position.setFromMatrixPosition(matrix);
          const tx = worldToTileX(position.x, size);
          const ty = worldToTileY(position.z, size);
          const t = ty * size + tx;
          expect(heights[t]).toBeGreaterThanOrEqual(5);
          expect(heights[t]).toBeLessThanOrEqual(6);
          highlandTiles.add(t);
        }
      }
      expect(highlandTiles.size).toBe(counts.total);

      // Forest skips levels 5 and 6, so no tree or bush can share a tile with a rock.
      for (const child of forest.children) {
        const mesh = child as THREE.InstancedMesh;
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, matrix);
          position.setFromMatrixPosition(matrix);
          const tx = worldToTileX(position.x, size);
          const ty = worldToTileY(position.z, size);
          const t = ty * size + tx;
          expect(highlandTiles.has(t)).toBe(false);
          expect(heights[t]).toBeLessThan(5);
        }
      }
    }
  });

  test('low, water-only or fully built worlds have no highland rocks', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;

    const low = createTerrainSurface(new Array<number>(size * size).fill(4), size, new Uint8Array(size * size));
    const noneLow = createHighlandMesh(low, SEED);
    expect(noneLow.name).toBe('highlands');
    expect(noneLow.children.length).toBe(0);
    expect(noneLow.userData).toEqual({ spires: 0, slabs: 0, total: 0 });

    const water = createTerrainSurface(new Array<number>(size * size).fill(0), size, new Uint8Array(size * size));
    expect(createHighlandMesh(water, SEED).children.length).toBe(0);

    const built = createTerrainSurface(heights, size, new Uint8Array(size * size).fill(1));
    const noneBuilt = createHighlandMesh(built, SEED);
    expect(noneBuilt.children.length).toBe(0);
    expect((noneBuilt.userData as HighlandCounts).total).toBe(0);
  });
});
