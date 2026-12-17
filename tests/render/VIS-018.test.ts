import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { TILE_SIZE, WATER_LEVEL } from '../../src/render/constants';
import { tileCornerX, tileCornerZ, worldToTileX, worldToTileY } from '../../src/render/coords';
import { buildFlatMask } from '../../src/render/flatMask';
import { createForestMesh } from '../../src/render/forest';
import { createHighlandMesh } from '../../src/render/highlands';
import {
  createRuralPropsMesh,
  disposeRuralPropsMesh,
  type RuralPropCounts,
} from '../../src/render/ruralProps';
import { createTerrainSurface, surfaceHeightAt, type TerrainSurface } from '../../src/render/terrain';
import { Simulation } from '../../src/sim/simulation';

const SEED = 12345;
const LAYERS = ['rural-fields', 'rural-fences', 'rural-signposts', 'rural-hay-bales'] as const;
const MULTI_SEEDS = [12345, 1, 2, 4, 7, 99, 2024];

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

const CARDINALS: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [1, 0],
  [0, -1],
  [-1, 0],
];

interface World {
  sim: Simulation;
  heights: number[];
  size: number;
  flat: Uint8Array;
  surface: TerrainSurface;
}

interface Placed {
  layer: string;
  mesh: THREE.InstancedMesh;
  index: number;
  x: number;
  y: number;
  z: number;
  tile: number;
  tx: number;
  ty: number;
  matrix: THREE.Matrix4;
  box: THREE.Box3;
}

function makeWorld(seed: number): World {
  const sim = Simulation.newGame(seed);
  const { heights, mapSize: size } = sim.state;
  const flat = buildFlatMask(sim.state);
  const surface = createTerrainSurface(heights, size, flat);
  return { sim, heights, size, flat, surface };
}

function layerOf(group: THREE.Group, name: string): THREE.InstancedMesh {
  const mesh = group.getObjectByName(name) as THREE.InstancedMesh | undefined;
  expect(mesh).toBeDefined();
  if (!mesh) throw new Error(`Missing rural props layer ${name}.`);
  return mesh;
}

function touchesWater(heights: number[], size: number, tx: number, ty: number): boolean {
  for (const [dx, dy] of SHORE_DIRS) {
    const nx = tx + dx;
    const ny = ty + dy;
    if (nx < 0 || ny < 0 || nx >= size || ny >= size || heights[ny * size + nx] <= 0) return true;
  }
  return false;
}

function instanceTiles(group: THREE.Group, size: number): Set<number> {
  const tiles = new Set<number>();
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  for (const child of group.children) {
    const mesh = child as THREE.InstancedMesh;
    if (!mesh.isInstancedMesh) continue;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      position.setFromMatrixPosition(matrix);
      tiles.add(worldToTileY(position.z, size) * size + worldToTileX(position.x, size));
    }
  }
  return tiles;
}

function collectInstances(group: THREE.Group, size: number): Placed[] {
  const out: Placed[] = [];
  const matrix = new THREE.Matrix4();
  for (const child of group.children) {
    const mesh = child as THREE.InstancedMesh;
    if (!mesh.isInstancedMesh) continue;
    const geo = mesh.geometry;
    geo.computeBoundingBox();
    const localBox = geo.boundingBox ?? new THREE.Box3();
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      const pos = new THREE.Vector3().setFromMatrixPosition(matrix);
      const tx = worldToTileX(pos.x, size);
      const ty = worldToTileY(pos.z, size);
      out.push({
        layer: mesh.name,
        mesh,
        index: i,
        x: pos.x,
        y: pos.y,
        z: pos.z,
        tile: ty * size + tx,
        tx,
        ty,
        matrix: matrix.clone(),
        box: localBox.clone().applyMatrix4(matrix),
      });
    }
  }
  return out;
}

function layoutSnapshot(group: THREE.Group): { name: string; count: number; data: number[] }[] {
  const out: { name: string; count: number; data: number[] }[] = [];
  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();
  for (const child of group.children) {
    const mesh = child as THREE.InstancedMesh;
    const data: number[] = [];
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      data.push(...matrix.elements);
      mesh.getColorAt(i, color);
      data.push(color.r, color.g, color.b);
    }
    out.push({ name: mesh.name, count: mesh.count, data });
  }
  return out;
}

function expectSameLayout(a: THREE.Group, b: THREE.Group): void {
  expect(b.userData).toEqual(a.userData);
  expect(layoutSnapshot(b)).toEqual(layoutSnapshot(a));
}

describe('VIS-018 seeded roadside props', () => {
  test('field patches, fences, signposts and hay bales are instanced, colored and deterministic', async () => {
    const world = makeWorld(SEED);
    const props = createRuralPropsMesh(world.surface, SEED);
    expect(props.name).toBe('rural-props');
    expect(props.children.length).toBe(4);
    expect(props.children.map((c) => c.name)).toEqual([...LAYERS]);

    const counts = props.userData as RuralPropCounts;
    expect(counts.fields).toBeGreaterThan(40);
    expect(counts.fields).toBeLessThan(1500);
    expect(counts.fences).toBeGreaterThan(10);
    expect(counts.fences).toBeLessThan(1000);
    expect(counts.signposts).toBeGreaterThan(0);
    expect(counts.signposts).toBeLessThan(200);
    expect(counts.hayBales).toBeGreaterThan(5);
    expect(counts.hayBales).toBeLessThan(800);
    expect(counts.total).toBe(counts.fields + counts.fences + counts.signposts + counts.hayBales);

    const expected: Record<string, number> = {
      'rural-fields': counts.fields,
      'rural-fences': counts.fences,
      'rural-signposts': counts.signposts,
      'rural-hay-bales': counts.hayBales,
    };
    for (const name of LAYERS) {
      const mesh = layerOf(props, name);
      expect(mesh.isInstancedMesh).toBe(true);
      expect(mesh.count).toBe(expected[name]);
      expect(mesh.instanceColor).not.toBeNull();
      expect(mesh.frustumCulled).toBe(false);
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
      if (name === 'rural-fields') {
        expect(box.min.y).toBeGreaterThanOrEqual(0);
        expect(box.max.y).toBeGreaterThan(0.06);
      } else if (name === 'rural-fences') {
        expect(box.min.y).toBeLessThan(-0.08);
        expect(box.max.y).toBeGreaterThan(0.2);
      } else if (name === 'rural-signposts') {
        expect(box.min.y).toBeLessThan(-0.08);
        expect(box.max.y).toBeGreaterThan(0.4);
      } else {
        expect(box.min.y).toBeGreaterThanOrEqual(-0.02);
        expect(box.max.y).toBeGreaterThan(0.3);
      }

      const tints = new Set<string>();
      const tint = new THREE.Color();
      for (let i = 0; i < mesh.count; i++) {
        mesh.getColorAt(i, tint);
        tints.add(tint.getHexString());
      }
      expect(tints.size).toBeGreaterThan(1);
      if (mesh.count > 20) expect(tints.size).toBeGreaterThan(8);
    }

    // Same seed and terrain rebuild exactly the same layout; another seed differs.
    const again = createRuralPropsMesh(world.surface, SEED);
    expectSameLayout(props, again);
    const other = createRuralPropsMesh(world.surface, SEED + 1);
    expect(other.userData).not.toEqual(props.userData);

    // Render reads sim-derived surface data only and never imports the sim runtime.
    const source = await Bun.file('src/render/ruralProps.ts').text();
    expect(source).not.toContain("from '../sim");
    expect(source).not.toContain('.tick(');
    expect(source).toContain('createRuralPropsMesh');

    // Disposal frees every layer geometry and material and empties the group.
    let disposed = 0;
    const layerCount = props.children.length;
    for (const child of props.children) {
      const mesh = child as THREE.InstancedMesh;
      mesh.geometry.addEventListener('dispose', () => disposed++);
      (mesh.material as THREE.Material).addEventListener('dispose', () => disposed++);
    }
    disposeRuralPropsMesh(props);
    expect(disposed).toBe(layerCount * 2);
    expect(props.children.length).toBe(0);
  });

  test('props appear only on grass tiles and their geometry stays inside the tile and on the ground', () => {
    const world = makeWorld(SEED);
    const props = createRuralPropsMesh(world.surface, SEED);
    const placed = collectInstances(props, world.size);
    expect(placed.length).toBeGreaterThan(150);

    const byLayer = new Map<string, Set<number>>();
    for (const name of LAYERS) byLayer.set(name, new Set());
    for (const p of placed) {
      const h = world.heights[p.tile];
      expect(h).toBeGreaterThanOrEqual(1);
      expect(h).toBeLessThanOrEqual(4);
      expect(world.flat[p.tile]).toBe(0);
      expect(touchesWater(world.heights, world.size, p.tx, p.ty)).toBe(false);
      byLayer.get(p.layer)?.add(p.tile);

      // The whole transformed geometry sits inside its grass tile, so it cannot spill onto
      // a road, water, forest or highland tile next door.
      const x0 = tileCornerX(p.tx, world.size);
      const z0 = tileCornerZ(p.ty, world.size);
      expect(p.box.min.x).toBeGreaterThanOrEqual(x0 - 1e-4);
      expect(p.box.max.x).toBeLessThanOrEqual(x0 + TILE_SIZE + 1e-4);
      expect(p.box.min.z).toBeGreaterThanOrEqual(z0 - 1e-4);
      expect(p.box.max.z).toBeLessThanOrEqual(z0 + TILE_SIZE + 1e-4);

      // Ground contact: base reaches the ground and the prop rises above it.
      const ground = surfaceHeightAt(world.surface, p.x, p.z);
      expect(ground).toBeGreaterThan(WATER_LEVEL + 0.1);
      expect(p.box.min.y).toBeLessThanOrEqual(ground + 0.005);
      expect(p.box.max.y).toBeGreaterThan(ground + 0.005);
    }

    // Each prop kind lives on its own tiles; fences and signposts hug roads, pads or fields.
    const fieldTiles = byLayer.get('rural-fields') ?? new Set<number>();
    const fenceTiles = byLayer.get('rural-fences') ?? new Set<number>();
    const signTiles = byLayer.get('rural-signposts') ?? new Set<number>();
    const hayTiles = byLayer.get('rural-hay-bales') ?? new Set<number>();
    for (const t of fenceTiles) expect(fieldTiles.has(t)).toBe(false);
    for (const t of signTiles) {
      expect(fieldTiles.has(t)).toBe(false);
      expect(fenceTiles.has(t)).toBe(false);
    }
    for (const t of hayTiles) {
      expect(fieldTiles.has(t)).toBe(false);
      expect(fenceTiles.has(t)).toBe(false);
      expect(signTiles.has(t)).toBe(false);
    }
    const fields = props.userData as RuralPropCounts;
    expect(fieldTiles.size).toBe(fields.fields);
    expect(fenceTiles.size).toBe(fields.fences);
    expect(signTiles.size).toBe(fields.signposts);

    const adjacentTo = (tile: number, test: (nt: number) => boolean): boolean => {
      const tx = tile % world.size;
      const ty = Math.floor(tile / world.size);
      for (const [dx, dy] of CARDINALS) {
        const nx = tx + dx;
        const ny = ty + dy;
        if (nx < 0 || ny < 0 || nx >= world.size || ny >= world.size) continue;
        if (test(ny * world.size + nx)) return true;
      }
      return false;
    };
    for (const t of fenceTiles) {
      expect(adjacentTo(t, (nt) => world.flat[nt] === 1 || fieldTiles.has(nt))).toBe(true);
    }
    for (const t of signTiles) {
      expect(adjacentTo(t, (nt) => world.flat[nt] === 1)).toBe(true);
    }
  });

  test('props stay clear of water, beaches, roads, towns, industries, forest and highlands', () => {
    const world = makeWorld(SEED);
    const { sim, heights, size } = world;
    const props = createRuralPropsMesh(world.surface, SEED);
    const propTiles = instanceTiles(props, size);

    // Forest instances (trees and bushes) never share a tile with a rural prop.
    const forest = createForestMesh(world.surface, SEED);
    const forestTiles = instanceTiles(forest, size);
    expect(forestTiles.size).toBeGreaterThan(800);
    for (const t of propTiles) expect(forestTiles.has(t)).toBe(false);

    // Highland rocks live on levels 5-6; no prop shares their tiles or height.
    const highlands = createHighlandMesh(world.surface, SEED);
    const highlandTiles = instanceTiles(highlands, size);
    expect(highlandTiles.size).toBeGreaterThan(100);
    for (const t of propTiles) {
      expect(highlandTiles.has(t)).toBe(false);
      expect(heights[t]).toBeLessThan(5);
    }

    // Roads, industries, towns, depots and stations from the live sim state are clear.
    const state = sim.state;
    for (const t of propTiles) {
      expect(state.roads[t]).toBeFalsy();
      expect(world.flat[t]).toBe(0);
      expect(touchesWater(heights, size, t % size, Math.floor(t / size))).toBe(false);
    }
    for (const ind of state.industries) {
      for (const tile of ind.tiles) expect(propTiles.has(tile.y * size + tile.x)).toBe(false);
    }
    for (const town of state.towns) {
      for (const b of town.buildings) expect(propTiles.has(b.tile.y * size + b.tile.x)).toBe(false);
    }
    for (const depot of state.depots) expect(propTiles.has(depot.tile.y * size + depot.tile.x)).toBe(false);
    for (const station of state.stations) {
      expect(propTiles.has(station.tile.y * size + station.tile.x)).toBe(false);
    }
    const water = new Set<number>();
    for (let ty = 0; ty < size; ty++) {
      for (let tx = 0; tx < size; tx++) {
        const t = ty * size + tx;
        if (!heights[t] || heights[t] <= 0) water.add(t);
      }
    }
    expect(water.size).toBeGreaterThan(1000);
    for (const t of propTiles) {
      expect(water.has(t)).toBe(false);
      expect(touchesWater(heights, size, t % size, Math.floor(t / size))).toBe(false);
    }
  });

  test('multiple seeds keep full coverage and clearance, and pads clear and regrow props', () => {
    for (const seed of MULTI_SEEDS) {
      const world = makeWorld(seed);
      const props = createRuralPropsMesh(world.surface, seed);
      const counts = props.userData as RuralPropCounts;
      expect(counts.fields).toBeGreaterThan(30);
      expect(counts.fences).toBeGreaterThan(10);
      expect(counts.signposts).toBeGreaterThan(0);
      expect(counts.hayBales).toBeGreaterThan(5);
      expect(counts.total).toBeLessThan(2500);

      const placed = collectInstances(props, world.size);
      expect(placed.length).toBe(counts.total);
      const propTiles = new Set<number>();
      for (const p of placed) {
        const h = world.heights[p.tile];
        expect(h).toBeGreaterThanOrEqual(1);
        expect(h).toBeLessThanOrEqual(4);
        expect(world.flat[p.tile]).toBe(0);
        expect(touchesWater(world.heights, world.size, p.tx, p.ty)).toBe(false);
        const x0 = tileCornerX(p.tx, world.size);
        const z0 = tileCornerZ(p.ty, world.size);
        expect(p.box.min.x).toBeGreaterThanOrEqual(x0 - 1e-4);
        expect(p.box.max.x).toBeLessThanOrEqual(x0 + TILE_SIZE + 1e-4);
        expect(p.box.min.z).toBeGreaterThanOrEqual(z0 - 1e-4);
        expect(p.box.max.z).toBeLessThanOrEqual(z0 + TILE_SIZE + 1e-4);
        propTiles.add(p.tile);
      }
      const forestTiles = instanceTiles(createForestMesh(world.surface, seed), world.size);
      for (const t of propTiles) expect(forestTiles.has(t)).toBe(false);

      // A new flat pad on a prop tile clears the props there; removing it regrows them.
      const victim = placed.find((p) => p.layer === 'rural-fields') ?? placed[0];
      expect(victim).toBeDefined();
      if (victim) {
        const padded = new Uint8Array(world.flat);
        padded[victim.tile] = 1;
        const paddedSurface = createTerrainSurface(world.heights, world.size, padded);
        const cleared = createRuralPropsMesh(paddedSurface, seed);
        expect(instanceTiles(cleared, world.size).has(victim.tile)).toBe(false);
        const restored = createRuralPropsMesh(world.surface, seed);
        expectSameLayout(props, restored);
        expect(instanceTiles(restored, world.size).has(victim.tile)).toBe(true);
      }
    }
  });

  test('new pads clear every prop kind and fully built or water-only worlds have no props', () => {
    const world = makeWorld(SEED);
    const props = createRuralPropsMesh(world.surface, SEED);
    const placed = collectInstances(props, world.size);
    const padTiles: number[] = [];
    for (const name of LAYERS) {
      const hit = placed.find((p) => p.layer === name);
      expect(hit).toBeDefined();
      if (hit && !padTiles.includes(hit.tile)) padTiles.push(hit.tile);
    }
    expect(padTiles.length).toBeGreaterThanOrEqual(3);

    const padded = new Uint8Array(world.flat);
    for (const t of padTiles) padded[t] = 1;
    const paddedSurface = createTerrainSurface(world.heights, world.size, padded);
    const blocked = createRuralPropsMesh(paddedSurface, SEED);
    expect(blocked.children.length).toBeGreaterThan(0);
    for (const p of collectInstances(blocked, world.size)) {
      expect(padTiles.includes(p.tile)).toBe(false);
    }

    // Removing the pads restores the exact same seeded layout.
    const restored = createRuralPropsMesh(world.surface, SEED);
    expectSameLayout(props, restored);
    expect(instanceTiles(restored, world.size).has(padTiles[0])).toBe(true);

    // Fully built world: no grass tiles, so no rural props at all.
    const builtFlat = new Uint8Array(world.size * world.size).fill(1);
    const builtSurface = createTerrainSurface(world.heights, world.size, builtFlat);
    const built = createRuralPropsMesh(builtSurface, SEED);
    expect(built.children.length).toBe(0);
    const builtCounts = built.userData as RuralPropCounts;
    expect(builtCounts.total).toBe(0);
    expect(builtCounts.fields + builtCounts.fences + builtCounts.signposts + builtCounts.hayBales).toBe(0);

    // Water-only world: no land, so no rural props at all.
    const waterHeights = new Array<number>(world.size * world.size).fill(0);
    const waterSurface = createTerrainSurface(waterHeights, world.size, new Uint8Array(world.size * world.size));
    const waterProps = createRuralPropsMesh(waterSurface, SEED);
    expect(waterProps.children.length).toBe(0);
    expect((waterProps.userData as RuralPropCounts).total).toBe(0);
  });
});
