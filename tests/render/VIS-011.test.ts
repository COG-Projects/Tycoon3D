import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import {
  DEFAULT_LOD_THRESHOLDS,
  FLEET_LOD_KINDS,
  LOD_DETAIL,
  LOD_KINDS,
  LOD_LEVELS,
  LOD_NAMES,
  LodSelector,
  isLodKind,
  isLodLevel,
  lodDetail,
  lodName,
  selectLodForDistance,
  summarizeLodLevels,
  type LodKind,
} from '../../src/render/core/lod';
import {
  DEFAULT_INSTANCE_COLORS,
  InstancedFleetRenderer,
  MAX_INSTANCE_PARTS,
  getInstancePartCount,
  getInstanceParts,
  makesBuildingInstance,
  type FleetInstance,
} from '../../src/render/core/instancing';

function truck(id: number, distance: number, x = id, z = 0): FleetInstance {
  return {
    id,
    kind: 'truck',
    x,
    y: 0,
    z,
    distance,
    colors: {
      primary: id % 2 === 0 ? 0xd6493a : 0x2f6fb0,
      secondary: 0xf1ede2,
    },
  };
}

function meshChildren(group: THREE.Group): THREE.InstancedMesh[] {
  return group.children.filter((child) => (child as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[];
}

describe('VIS-011 LOD policy', () => {
  test('covers trucks, trains, ships, aircraft and buildings with three detail levels', () => {
    expect(FLEET_LOD_KINDS).toEqual(['truck', 'train', 'ship', 'aircraft', 'building']);
    expect(LOD_KINDS).toEqual(FLEET_LOD_KINDS);
    expect(LOD_LEVELS).toEqual([0, 1, 2]);
    expect(LOD_NAMES).toEqual({ 0: 'high', 1: 'medium', 2: 'low' });
    for (const kind of LOD_KINDS) {
      expect(isLodKind(kind)).toBe(true);
      const thresholds = DEFAULT_LOD_THRESHOLDS[kind];
      expect(thresholds.high).toBeGreaterThan(0);
      expect(thresholds.medium).toBeGreaterThan(thresholds.high);
      expect(thresholds.hysteresis).toBeGreaterThanOrEqual(0);
      expect(selectLodForDistance(kind, 0)).toBe(0);
      expect(selectLodForDistance(kind, thresholds.high)).toBe(0);
      expect(selectLodForDistance(kind, thresholds.high + 1)).toBe(1);
      expect(selectLodForDistance(kind, thresholds.medium)).toBe(1);
      expect(selectLodForDistance(kind, thresholds.medium + 1)).toBe(2);
      expect(selectLodForDistance(kind, Number.NaN)).toBe(2);
      expect(selectLodForDistance(kind, -1)).toBe(2);
      expect(lodName(0)).toBe('high');
      expect(lodName(2)).toBe('low');
      expect(lodDetail(0).fullParts).toBe(true);
      expect(lodDetail(1).detail).toBeLessThan(lodDetail(0).detail);
      expect(lodDetail(2).detail).toBeLessThan(lodDetail(1).detail);
      expect(lodDetail(9 as 0)).toBe(LOD_DETAIL[2]);
      expect(isLodLevel(0)).toBe(true);
      expect(isLodLevel(3)).toBe(false);
    }
    const counts = summarizeLodLevels(
      ['truck', 'truck', 'ship', 'building'],
      [0, 100, 50, 30],
    );
    expect(counts[0]).toBe(2); // truck at 0, building at 30
    expect(counts[1]).toBe(1); // ship at 50
    expect(counts[2]).toBe(1); // truck at 100
  });

  test('hysteresis keeps an object in its current level near a boundary (no popping)', () => {
    const selector = new LodSelector();
    expect(selector.update('t1', 'truck', 33)).toBe(0);
    expect(selector.getLevel('t1')).toBe(0);
    // Raw would step to medium at 35, but the hysteresis band keeps high detail.
    expect(selector.update('t1', 'truck', 35)).toBe(0);
    expect(selector.update('t1', 'truck', 36.5)).toBe(0);
    expect(selector.update('t1', 'truck', 38)).toBe(1);
    expect(selector.getLevel('t1')).toBe(1);
    // Coming back below the high threshold keeps medium until the lower band edge.
    expect(selector.update('t1', 'truck', 33)).toBe(1);
    expect(selector.update('t1', 'truck', 30)).toBe(0);
    // Medium to low has its own band.
    expect(selector.update('t2', 'truck', 86)).toBe(1);
    expect(selector.update('t2', 'truck', 89)).toBe(1);
    expect(selector.update('t2', 'truck', 91)).toBe(2);
    expect(selector.update('t2', 'truck', 85)).toBe(2);
    expect(selector.update('t2', 'truck', 80)).toBe(1);
    // A different kind has different thresholds and history is per id.
    expect(selector.update('ship', 'ship', 50)).toBe(1);
    expect(selector.getKind('ship')).toBe('ship');
    expect(selector.update('ship', 'truck', 50)).toBe(1);
    expect(selector.update('ship', 'truck', 40)).toBe(1);
    expect(selector.update('ship', 'truck', 30)).toBe(0);
    expect(selector.size).toBe(3);
    selector.forget('t1');
    expect(selector.getLevel('t1')).toBeNull();
    selector.clear();
    expect(selector.size).toBe(0);
    // A custom hysteresis of 0 switches at the raw threshold.
    const sharp = new LodSelector({ hysteresis: 0 });
    expect(sharp.update('a', 'truck', 34)).toBe(0);
    expect(sharp.update('a', 'truck', 35)).toBe(1);
  });
});

describe('VIS-011 instanced fleet renderer', () => {
  test('part tables get cheaper with distance for every fleet kind', () => {
    for (const kind of LOD_KINDS) {
      const high = getInstanceParts(kind, 0);
      const medium = getInstanceParts(kind, 1);
      const low = getInstanceParts(kind, 2);
      expect(high.length).toBeGreaterThanOrEqual(medium.length);
      expect(medium.length).toBeGreaterThanOrEqual(low.length);
      expect(low.length).toBeGreaterThan(0);
      expect(getInstancePartCount(kind, 0)).toBe(high.length);
      expect(high.length).toBeLessThanOrEqual(MAX_INSTANCE_PARTS);
      for (const spec of high) {
        expect(spec.width).toBeGreaterThan(0);
        expect(spec.height).toBeGreaterThan(0);
        expect(spec.depth).toBeGreaterThan(0);
        expect(Number.isFinite(spec.x)).toBe(true);
        expect(Number.isFinite(spec.y)).toBe(true);
        expect(Number.isFinite(spec.z)).toBe(true);
        expect(['primary', 'secondary', 'dark', 'glass', 'light']).toContain(spec.role);
      }
    }
    expect(MAX_INSTANCE_PARTS).toBe(7);
    expect(getInstancePartCount('truck', 0)).toBe(7);
    expect(getInstancePartCount('truck', 2)).toBe(2);
    expect(getInstancePartCount('building', 0)).toBe(4);
    expect(getInstancePartCount('building', 2)).toBe(1);
    expect(getInstanceParts('nope' as LodKind, 0)).toEqual(getInstanceParts('truck', 0));
    expect(getInstanceParts('truck', 9 as 0)).toEqual(getInstanceParts('truck', 2));
  });

  test('300 trucks render in a constant small number of instanced draw calls', () => {
    const instances: FleetInstance[] = [];
    for (let i = 0; i < 300; i++) {
      const distance = i < 100 ? i * 0.3 : i < 200 ? 34 + (i - 100) * 0.55 : 90 + (i - 200) * 0.5;
      instances.push(truck(i + 1, distance, (i % 20) - 10, Math.floor(i / 20) - 7));
    }
    const renderer = new InstancedFleetRenderer(undefined, { cameraX: 0, cameraZ: 0 });
    const stats = renderer.sync(instances);
    expect(stats.visible).toBe(300);
    expect(renderer.instanceCount).toBe(300);
    expect(stats.high + stats.medium + stats.low).toBe(300);
    expect(stats.high).toBeGreaterThan(0);
    expect(stats.medium).toBeGreaterThan(0);
    expect(stats.low).toBeGreaterThan(0);
    // At most 7 + 3 + 2 = 12 batches for all 300 trucks across every LOD.
    expect(stats.drawCalls).toBeLessThanOrEqual(12);
    expect(stats.batches).toBe(stats.drawCalls);
    expect(renderer.drawCalls).toBe(stats.drawCalls);
    expect(stats.naiveDrawCalls).toBeGreaterThan(300 * 2);
    expect(stats.drawCalls * 10).toBeLessThan(stats.naiveDrawCalls);
    expect(meshChildren(renderer.group).length).toBe(stats.drawCalls);
    // Every part instance is present exactly once across the batches.
    const instanceTotal = meshChildren(renderer.group).reduce((sum, mesh) => sum + mesh.count, 0);
    expect(instanceTotal).toBe(stats.naiveDrawCalls);
    expect(meshChildren(renderer.group).every((mesh) => mesh.isInstancedMesh)).toBe(true);
    expect(meshChildren(renderer.group).every((mesh) => mesh.frustumCulled === false)).toBe(true);

    // Matrices are finite, colors exist and both livery primaries are represented.
    const colors = new Set<number>();
    for (const mesh of meshChildren(renderer.group)) {
      expect(mesh.instanceMatrix.count).toBe(mesh.count);
      for (let i = 0; i < mesh.count; i++) {
        const matrix = new THREE.Matrix4();
        mesh.getMatrixAt(i, matrix);
        expect(matrix.elements.every((value) => Number.isFinite(value))).toBe(true);
      }
      expect(mesh.instanceColor).not.toBeNull();
      if (mesh.instanceColor) {
        for (let i = 0; i < mesh.count; i++) {
          colors.add(new THREE.Color().fromBufferAttribute(mesh.instanceColor, i).getHex());
        }
      }
    }
    expect(colors.has(0xd6493a)).toBe(true);
    expect(colors.has(0x2f6fb0)).toBe(true);
    expect(colors.has(DEFAULT_INSTANCE_COLORS.dark)).toBe(true);
    expect(colors.has(DEFAULT_INSTANCE_COLORS.secondary)).toBe(true);
    expect(renderer.getBatchInfo().length).toBe(stats.drawCalls);
    expect(renderer.getLodFor(1)).not.toBeNull();
  });

  test('updates positions in place, removes instances and uses LOD hysteresis in the renderer', () => {
    const instances = [
      truck(1, 35, 1, 0),
      truck(2, 36, 2, 0),
      truck(3, 90, 3, 0),
    ];
    const renderer = new InstancedFleetRenderer();
    const first = renderer.sync(instances);
    expect(first.visible).toBe(3);
    const firstMeshes = meshChildren(renderer.group);
    expect(firstMeshes.length).toBe(first.drawCalls);
    const beforeLevel = renderer.getLodFor(1);
    const beforeMatrix = new THREE.Matrix4();
    firstMeshes[0]!.getMatrixAt(0, beforeMatrix);

    // Moving by a small amount does not flip a nearby truck to another LOD.
    const moved = [
      { ...truck(1, 36, 1.2, 0) },
      { ...truck(2, 36.5, 2.2, 0) },
      { ...truck(3, 90.5, 3.2, 0) },
    ];
    const second = renderer.sync(moved);
    expect(second.visible).toBe(3);
    expect(renderer.getLodFor(1)).toBe(beforeLevel);
    // Same batch meshes are reused for an in-place update.
    expect(meshChildren(renderer.group).length).toBe(first.drawCalls);
    expect(meshChildren(renderer.group)[0]).toBe(firstMeshes[0]);
    const afterMatrix = new THREE.Matrix4();
    firstMeshes[0]!.getMatrixAt(0, afterMatrix);
    expect(afterMatrix.equals(beforeMatrix)).toBe(false);

    // Hidden instances are skipped; removing instances shrinks the batches.
    const hidden = [
      { ...truck(1, 35, 1, 0), visible: false },
      { ...truck(2, 35, 2, 0) },
      { ...truck(3, 35, 3, 0) },
    ];
    const third = renderer.sync(hidden);
    expect(third.visible).toBe(2);
    expect(third.drawCalls).toBeLessThanOrEqual(first.drawCalls);
    expect(renderer.getLodFor(1)).toBeNull();
    const empty = renderer.sync([]);
    expect(empty.visible).toBe(0);
    expect(empty.drawCalls).toBe(0);
    expect(renderer.group.children.length).toBe(0);
    renderer.reset();
    expect(renderer.stats.visible).toBe(0);
  });

  test('covers trucks, trains, ships, aircraft and buildings, and buildings use LOD too', () => {
    const near: FleetInstance[] = [
      truck(1, 5),
      { id: 2, kind: 'train', x: 1, y: 0, z: 1, distance: 5 },
      { id: 3, kind: 'ship', x: 2, y: 0, z: 2, distance: 5 },
      { id: 4, kind: 'aircraft', x: 3, y: 0, z: 3, distance: 5 },
      { id: 5, kind: 'building', x: 4, y: 0, z: 4, distance: 5 },
    ];
    const renderer = new InstancedFleetRenderer();
    const nearStats = renderer.sync(near);
    expect(nearStats.visible).toBe(5);
    expect(nearStats.high).toBe(5);
    expect(nearStats.drawCalls).toBe(7 + 5 + 4 + 4 + 4);
    const kinds = new Set(renderer.getBatchInfo().map((batch) => batch.kind));
    expect(kinds).toEqual(new Set(['truck', 'train', 'ship', 'aircraft', 'building']));
    for (const instance of near) expect(renderer.getLodFor(instance.id)).toBe(0);

    const far = near.map((instance) => ({ ...instance, distance: 200 }));
    const farStats = renderer.sync(far);
    expect(farStats.visible).toBe(5);
    expect(farStats.low).toBe(5);
    expect(farStats.drawCalls).toBe(2 + 2 + 1 + 1 + 1);
    expect(farStats.drawCalls).toBeLessThan(nearStats.drawCalls);
    for (const instance of far) expect(renderer.getLodFor(instance.id)).toBe(2);

    // 100 buildings: a handful of batches, not 100 draw calls.
    const buildings = Array.from({ length: 100 }, (_, index) =>
      makesBuildingInstance(index + 1, index % 10, 0, Math.floor(index / 10), {
        primary: 0xc9b38c,
        secondary: 0xa33b32,
      }, 0, 1),
    );
    const buildingRenderer = new InstancedFleetRenderer();
    const buildingStats = buildingRenderer.sync(buildings);
    expect(buildingStats.visible).toBe(100);
    expect(buildingStats.drawCalls).toBeLessThanOrEqual(4);
    expect(buildingStats.naiveDrawCalls).toBeGreaterThanOrEqual(100);
    expect(buildingStats.drawCalls).toBeLessThan(100);
    expect(buildingRenderer.getBatchInfo().every((batch) => batch.kind === 'building')).toBe(true);
    const wall = meshChildren(buildingRenderer.group).find(
      (mesh) => mesh.userData.part === 'walls',
    );
    expect(wall).toBeDefined();
    if (wall) {
      expect(wall.count).toBe(100);
      expect(wall.instanceColor).not.toBeNull();
    }
    buildingRenderer.reset();
    expect(buildingRenderer.group.children.length).toBe(0);
  });
});
