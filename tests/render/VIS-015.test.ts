import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import type { TownKind } from '../../src/data/towns';
import { WATER_LEVEL } from '../../src/render/constants';
import { tileCenterX, tileCenterZ, tileTopY, worldToTileX, worldToTileY } from '../../src/render/coords';
import {
  createGridMesh,
  createTerrainDetailsMesh,
  createTerrainMesh,
  createTerrainSurface,
  createWaterMesh,
  surfaceHeightAt,
} from '../../src/render/terrain';
import { createTownMesh } from '../../src/render/towns';
import { Simulation } from '../../src/sim/simulation';
import type { TownState } from '../../src/sim/types';

const SEED = 12345;

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function colorDistance(a: Rgb, b: Rgb): number {
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

function tileMeanColor(mesh: THREE.Mesh, tile: number): Rgb {
  const col = mesh.geometry.getAttribute('color') as THREE.BufferAttribute;
  let r = 0;
  let g = 0;
  let b = 0;
  // createTerrainMesh writes 6 top-surface vertices per tile before any side walls.
  for (let v = 0; v < 6; v++) {
    const i = tile * 6 + v;
    r += col.getX(i);
    g += col.getY(i);
    b += col.getZ(i);
  }
  return { r: r / 6, g: g / 6, b: b / 6 };
}

interface TownStats {
  triangles: number;
  perBuilding: number;
  uniqueColors: number;
  mean: Rgb;
  maxY: number;
  box: THREE.Box3;
}

function townStats(group: THREE.Group, town: TownState): TownStats {
  expect(group.name).toBe(`town:${town.name}`);
  expect(group.children.length).toBe(1);
  const mesh = group.children[0] as THREE.Mesh;
  expect(mesh.name).toBe('town-buildings');
  const material = mesh.material as THREE.MeshLambertMaterial;
  expect(material.vertexColors).toBe(true);
  const geo = mesh.geometry as THREE.BufferGeometry;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const col = geo.getAttribute('color') as THREE.BufferAttribute;
  expect(geo.getAttribute('normal')).toBeTruthy();
  expect(col.count).toBe(pos.count);
  expect(pos.count).toBeGreaterThan(0);
  if (!geo.boundingBox) geo.computeBoundingBox();
  const box = geo.boundingBox;
  if (!box) throw new Error('Town mesh has no bounding box.');

  const colors = new Set<string>();
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < col.count; i++) {
    const cr = col.getX(i);
    const cg = col.getY(i);
    const cb = col.getZ(i);
    r += cr;
    g += cg;
    b += cb;
    colors.add(`${cr.toFixed(2)},${cg.toFixed(2)},${cb.toFixed(2)}`);
  }
  const triangles = pos.count / 3;
  return {
    triangles,
    perBuilding: triangles / town.buildings.length,
    uniqueColors: colors.size,
    mean: { r: r / col.count, g: g / col.count, b: b / col.count },
    maxY: box.max.y,
    box,
  };
}

describe('VIS-015 terrain, town and grid polish', () => {
  test('terrain elevation colors, coast and water read clearly', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const flat = new Uint8Array(size * size);
    const surface = createTerrainSurface(heights, size, flat);
    const mesh = createTerrainMesh(surface, SEED);
    expect(mesh.name).toBe('terrain');
    const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const col = mesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    expect(col.count).toBe(pos.count);
    expect(pos.count).toBeGreaterThanOrEqual(size * size * 6);

    // Average top-surface color per elevation level.
    const sums = new Map<number, { r: number; g: number; b: number; n: number }>();
    for (let t = 0; t < size * size; t++) {
      const h = heights[t];
      if (h <= 0) continue;
      const c = tileMeanColor(mesh, t);
      const entry = sums.get(h) ?? { r: 0, g: 0, b: 0, n: 0 };
      entry.r += c.r;
      entry.g += c.g;
      entry.b += c.b;
      entry.n++;
      sums.set(h, entry);
    }
    const levelMeans: Rgb[] = [];
    for (let h = 1; h <= 6; h++) {
      const entry = sums.get(h);
      expect(entry).toBeDefined();
      if (!entry) continue;
      expect(entry.n).toBeGreaterThan(20);
      levelMeans.push({ r: entry.r / entry.n, g: entry.g / entry.n, b: entry.b / entry.n });
    }
    // Every step up the hills has a clearly different color.
    for (let i = 1; i < levelMeans.length; i++) {
      expect(colorDistance(levelMeans[i - 1], levelMeans[i])).toBeGreaterThan(0.04);
    }
    // Lowland is green; the highest ground is cool stone.
    expect(levelMeans[0].g).toBeGreaterThan(levelMeans[0].r + 0.15);
    expect(levelMeans[5].b).toBeGreaterThan(levelMeans[0].b + 0.1);

    // Lowland tiles next to water are pale sand, clearly warmer than inland grass.
    const coast = { r: 0, g: 0, b: 0, n: 0 };
    const inland = { r: 0, g: 0, b: 0, n: 0 };
    for (let y = 1; y < size - 1; y++) {
      for (let x = 1; x < size - 1; x++) {
        const t = y * size + x;
        if (heights[t] !== 1) continue;
        const c = tileMeanColor(mesh, t);
        const nearWater =
          heights[t - 1] <= 0 || heights[t + 1] <= 0 || heights[t - size] <= 0 || heights[t + size] <= 0;
        const bucket = nearWater ? coast : inland;
        bucket.r += c.r;
        bucket.g += c.g;
        bucket.b += c.b;
        bucket.n++;
      }
    }
    expect(coast.n).toBeGreaterThan(50);
    expect(inland.n).toBeGreaterThan(500);
    expect(coast.r / coast.n).toBeGreaterThan(inland.r / inland.n + 0.15);
    expect(coast.b / coast.n).toBeGreaterThan(inland.b / inland.n + 0.05);

    // Shore corners sit just under the water line, and the water plane covers the whole map.
    let shoreCorners = 0;
    for (let i = 0; i < surface.cornerY.length; i++) {
      if (surface.cornerY[i] > 0 && surface.cornerY[i] < WATER_LEVEL) shoreCorners++;
    }
    expect(shoreCorners).toBeGreaterThan(20);
    const water = createWaterMesh(size);
    expect(water.name).toBe('water');
    expect(water.position.y).toBe(WATER_LEVEL);
    water.geometry.computeBoundingBox();
    const waterBox = water.geometry.boundingBox;
    expect(waterBox).not.toBeNull();
    if (waterBox) {
      expect(waterBox.max.x - waterBox.min.x).toBeGreaterThan(size * 1.5);
      expect(waterBox.max.z - waterBox.min.z).toBeGreaterThan(size * 1.5);
    }
    const waterMat = water.material as THREE.MeshLambertMaterial;
    expect(waterMat.color.b).toBeGreaterThan(waterMat.color.r);
  });

  test('tile grid covers every land tile and starts hidden', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const surface = createTerrainSurface(heights, size, new Uint8Array(size * size));
    const grid = createGridMesh(surface);
    expect(grid.name).toBe('tile-grid');
    expect(grid.visible).toBe(false);
    const mat = grid.material as THREE.LineBasicMaterial;
    expect(mat.transparent).toBe(true);
    expect(mat.opacity).toBeGreaterThanOrEqual(0.4);
    expect(mat.opacity).toBeLessThanOrEqual(0.5);
    expect(mat.depthWrite).toBe(false);

    const landTiles = heights.filter((h) => h > 0).length;
    const pos = grid.geometry.getAttribute('position') as THREE.BufferAttribute;
    expect(pos.count).toBe(landTiles * 8);
    for (let i = 0; i < pos.count; i++) {
      expect(pos.getY(i)).toBeGreaterThan(WATER_LEVEL);
    }
  });

  test('ground details are instanced, deterministic and stay off pads and water', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const flat = new Uint8Array(size * size);
    // Reserve a block of tiles as built pads, like a town or road area.
    for (let y = 40; y < 70; y++) {
      for (let x = 40; x < 70; x++) flat[y * size + x] = 1;
    }
    const surface = createTerrainSurface(heights, size, flat);
    const details = createTerrainDetailsMesh(surface, SEED);
    expect(details.name).toBe('terrain-details');
    const counts = details.userData as { tufts: number; flowers: number; boulders: number };
    expect(counts.tufts).toBeGreaterThan(1000);
    expect(counts.tufts).toBeLessThan(8000);
    expect(counts.flowers).toBeGreaterThan(200);
    expect(counts.flowers).toBeLessThan(2000);
    expect(counts.boulders).toBeGreaterThan(100);
    expect(counts.boulders).toBeLessThan(800);

    const layers: ReadonlyArray<readonly [string, number]> = [
      ['terrain-tufts', counts.tufts],
      ['terrain-flowers', counts.flowers],
      ['terrain-boulders', counts.boulders],
    ];
    const matrix = new THREE.Matrix4();
    const point = new THREE.Vector3();
    for (const [name, expected] of layers) {
      const layer = details.getObjectByName(name) as THREE.InstancedMesh | undefined;
      expect(layer).toBeDefined();
      if (!layer) continue;
      expect(layer.isInstancedMesh).toBe(true);
      expect(layer.count).toBe(expected);
      expect(layer.instanceColor).not.toBeNull();
      for (let i = 0; i < layer.count; i++) {
        layer.getMatrixAt(i, matrix);
        point.setFromMatrixPosition(matrix);
        const tx = worldToTileX(point.x, size);
        const ty = worldToTileY(point.z, size);
        expect(tx).toBeGreaterThanOrEqual(0);
        expect(ty).toBeGreaterThanOrEqual(0);
        expect(tx).toBeLessThan(size);
        expect(ty).toBeLessThan(size);
        const t = ty * size + tx;
        expect(heights[t]).toBeGreaterThan(0);
        expect(flat[t]).toBe(0);
        const ground = surfaceHeightAt(surface, point.x, point.z);
        expect(ground).toBeGreaterThan(WATER_LEVEL + 0.04);
        if (name === 'terrain-boulders') expect(ground).toBeGreaterThan(WATER_LEVEL + 0.06);
        if (name === 'terrain-flowers') {
          // Flower heads sit on the ground instead of floating above it.
          expect(point.y - ground).toBeGreaterThan(0.005);
          expect(point.y - ground).toBeLessThanOrEqual(0.03);
        }
      }
    }

    // Same seed and surface give the same details.
    const again = createTerrainDetailsMesh(surface, SEED);
    expect(again.userData).toEqual(details.userData);
    const first = details.getObjectByName('terrain-tufts') as THREE.InstancedMesh;
    const second = again.getObjectByName('terrain-tufts') as THREE.InstancedMesh;
    const a = new THREE.Matrix4();
    const b = new THREE.Matrix4();
    first.getMatrixAt(0, a);
    second.getMatrixAt(0, b);
    expect(a.elements).toEqual(b.elements);

    // A fully built surface gets no loose ground details.
    const built = createTerrainSurface(heights, size, new Uint8Array(size * size).fill(1));
    const none = createTerrainDetailsMesh(built, SEED);
    expect(none.children.length).toBe(0);
    expect(none.userData).toEqual({ tufts: 0, flowers: 0, boulders: 0 });
  });

  test('village porch posts reach the porch roof', () => {
    const size = 32;
    const tx = 16;
    const ty = 16;
    const heights = new Array<number>(size * size).fill(0);
    heights[ty * size + tx] = 1;
    const town: TownState = {
      id: 1,
      name: 'Porch',
      kind: 'village',
      // Keep the center on another tile so this cottage uses the porch pattern (variant 2).
      tile: { x: tx + 1, y: ty },
      buildings: [{ tile: { x: tx, y: ty }, variant: 2, floors: 1, rotation: 0 }],
    };
    const group = createTownMesh(town, heights, size);
    const mesh = group.children[0] as THREE.Mesh;
    const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const cx = tileCenterX(tx, size);
    const cz = tileCenterZ(ty, size);
    const ground = tileTopY(1);
    // The two porch posts stand at local x = +-0.135 and z = d / 2 + 0.13 = 0.42.
    let postTop = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (Math.abs(Math.abs(x - cx) - 0.135) < 0.03 && Math.abs(z - cz - 0.42) < 0.03) {
        postTop = Math.max(postTop, y);
      }
    }
    expect(postTop).toBeGreaterThan(ground + 0.325);
  });

  test('towns and cities have distinct shapes, heights and colors', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size, towns } = sim.state;
    const stats = new Map<TownKind, TownStats>();
    for (const kind of ['village', 'town', 'city'] as const) {
      const town = towns.find((t) => t.kind === kind);
      expect(town).toBeDefined();
      if (!town) continue;
      const group = createTownMesh(town, heights, size);
      const s = townStats(group, town);
      stats.set(kind, s);
      expect(s.uniqueColors).toBeGreaterThanOrEqual(20);
      expect(s.maxY).toBeGreaterThan(0.5);

      // Buildings stay inside the town's own tiles.
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const b of town.buildings) {
        minX = Math.min(minX, b.tile.x);
        maxX = Math.max(maxX, b.tile.x);
        minY = Math.min(minY, b.tile.y);
        maxY = Math.max(maxY, b.tile.y);
      }
      expect(s.box.min.x).toBeGreaterThanOrEqual(tileCenterX(minX, size) - 0.5 - 0.01);
      expect(s.box.max.x).toBeLessThanOrEqual(tileCenterX(maxX, size) + 0.5 + 0.01);
      expect(s.box.min.z).toBeGreaterThanOrEqual(tileCenterZ(minY, size) - 0.5 - 0.01);
      expect(s.box.max.z).toBeLessThanOrEqual(tileCenterZ(maxY, size) + 0.5 + 0.01);
    }

    const village = stats.get('village');
    const town = stats.get('town');
    const city = stats.get('city');
    expect(village).toBeDefined();
    expect(town).toBeDefined();
    expect(city).toBeDefined();
    if (!village || !town || !city) return;

    // Cities are tallest, then towns, then villages.
    expect(town.maxY).toBeGreaterThan(village.maxY + 0.3);
    expect(city.maxY).toBeGreaterThan(town.maxY + 0.5);
    // Cities have the busiest buildings, villages the simplest.
    expect(city.perBuilding).toBeGreaterThan(town.perBuilding * 1.4);
    expect(town.perBuilding).toBeGreaterThan(village.perBuilding);
    // Cities are cooler in color than warm, terracotta villages.
    const coolness = (s: TownStats): number => s.mean.b / s.mean.r;
    expect(coolness(town)).toBeGreaterThan(coolness(village) + 0.03);
    expect(coolness(city)).toBeGreaterThan(coolness(town) + 0.15);
    expect(city.uniqueColors).toBeGreaterThan(village.uniqueColors);

    // Same town data gives the same mesh.
    const cityTown = towns.find((t) => t.kind === 'city');
    if (cityTown) {
      const again = townStats(createTownMesh(cityTown, heights, size), cityTown);
      expect(again.triangles).toBe(city.triangles);
      expect(again.maxY).toBe(city.maxY);
      // No buildings on water.
      const waterOnly = createTownMesh(cityTown, new Array<number>(size * size).fill(0), size);
      expect(waterOnly.children.length).toBe(0);
    }
  });
});
