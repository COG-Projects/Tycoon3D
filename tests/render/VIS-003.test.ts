import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { STAGE2_VEHICLE_TYPES } from '../../src/data/vehicles/stage2';
import { STAGE3_VEHICLE_TYPES } from '../../src/data/vehicles/stage3';
import {
  COLOR_BLIND_SAFE_BASE_COLORS,
  LIVERIES,
  createCompanyLivery,
  createCustomLivery,
  getColorBlindSafeLiveries,
  getTruckLiveryColors,
  validateCompanyLivery,
  type CompanyLivery,
} from '../../src/data/vehicles/liveries';
import type { TruckVehicleType } from '../../src/data/vehicles/types';
import { createFullTruckModel } from '../../src/render/models/truck/stage3';
import { disposeTruckModel } from '../../src/render/models/truck/chassis';
import {
  TRUCK_LIVERY_PATTERNS,
  TRUCK_LIVERY_PREFIX,
  applyTruckLivery,
  clearTruckLiveryPattern,
  countTruckLiveryMeshes,
  createLiveryTruckModel,
  getColorBlindSafeTruckLiveries,
  getTruckLivery,
  getTruckLiveryMaterials,
  getTruckLiveryName,
  isColorBlindSafeTruckLivery,
  listTruckLiveries,
} from '../../src/render/models/truck/livery';

const TRUCK_TYPES: readonly TruckVehicleType[] = [
  ...(STAGE1_VEHICLE_TYPES as readonly TruckVehicleType[]),
  ...(STAGE2_VEHICLE_TYPES as readonly TruckVehicleType[]),
  ...(STAGE3_VEHICLE_TYPES as readonly TruckVehicleType[]),
];

function materialOf(group: THREE.Group, name: string): THREE.MeshLambertMaterial {
  const mesh = group.getObjectByName(name) as THREE.Mesh | undefined;
  expect(mesh).toBeDefined();
  const material = mesh?.material as THREE.MeshLambertMaterial;
  return material;
}

function liveryMeshes(group: THREE.Group): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh && mesh.name.startsWith(TRUCK_LIVERY_PREFIX)) out.push(mesh);
  });
  return out;
}

describe('VIS-003 truck liveries and company colors', () => {
  test('livery data comes from the palette for every truck type', () => {
    expect(TRUCK_LIVERY_PATTERNS).toEqual(['solid', 'stripe', 'split', 'band']);
    expect(TRUCK_TYPES.length).toBeGreaterThan(0);
    const palette = createCompanyLivery('cb_orange_blue');
    for (const type of TRUCK_TYPES) {
      const info = getTruckLivery(palette, type);
      const expected = getTruckLiveryColors(palette, type);
      expect(info.cabColor).toBe(expected.cabColor);
      expect(info.boxColor).toBe(expected.boxColor);
      expect(info.pattern).toBe(expected.pattern);
      expect(info.primaryColor).toBe(palette.primaryColor);
      expect(info.secondaryColor).toBe(palette.secondaryColor);
      expect(info.colorBlindSafe).toBe(true);
      expect(info.liveryId).toBe('cb_orange_blue');
      expect(info.name).toBe('Safe Orange and Blue');
    }
    for (const entry of LIVERIES) {
      const livery = createCompanyLivery(entry.id);
      const info = getTruckLivery(livery, TRUCK_TYPES[0] as TruckVehicleType);
      expect(info.name).toBe(entry.name);
      expect(info.pattern).toBe(entry.pattern);
      expect(info.colorBlindSafe).toBe(entry.colorBlindSafe);
      expect(getTruckLiveryName(livery)).toBe(entry.name);
    }
    expect(getTruckLiveryName(createCustomLivery(0x112233, 0x445566))).toBe('Custom colors');
  });

  test('color-blind-safe palettes are available and use only safe base colors', () => {
    const safe = getColorBlindSafeTruckLiveries();
    expect(safe.length).toBeGreaterThanOrEqual(4);
    expect(safe).toEqual(getColorBlindSafeLiveries());
    expect(safe.every((palette) => palette.colorBlindSafe)).toBe(true);
    const safeSet = new Set<number>(COLOR_BLIND_SAFE_BASE_COLORS);
    for (const palette of safe) {
      expect(safeSet.has(palette.primaryColor)).toBe(true);
      expect(safeSet.has(palette.secondaryColor)).toBe(true);
      expect(palette.primaryColor).not.toBe(palette.secondaryColor);
      const livery = createCompanyLivery(palette.id);
      expect(isColorBlindSafeTruckLivery(livery)).toBe(true);
      expect(validateCompanyLivery(livery)).not.toBeNull();
    }
    expect(listTruckLiveries({ colorBlindSafeOnly: true })).toEqual(safe);
    expect(listTruckLiveries().length).toBe(LIVERIES.length);
    expect(safe.length).toBeLessThan(LIVERIES.length);

    const regular = createCompanyLivery('company_red');
    expect(isColorBlindSafeTruckLivery(regular)).toBe(false);
    expect(isColorBlindSafeTruckLivery(createCustomLivery(0xe69f00, 0x0072b2, 'stripe'))).toBe(false);
    // A livery marked safe with colors outside the safe base set is rejected.
    expect(
      isColorBlindSafeTruckLivery({
        liveryId: 'custom',
        primaryColor: 0xe69f00,
        secondaryColor: 0x0072b2,
        pattern: 'stripe',
        colorBlindSafe: true,
      }),
    ).toBe(false);
  });

  test('truck models render company cab and box colors plus livery pattern meshes', () => {
    const type = TRUCK_TYPES[0] as TruckVehicleType;
    const livery = createCompanyLivery('cb_orange_blue');
    const group = createLiveryTruckModel(type, livery);
    expect(group.name).toBe('truck');
    expect(group.userData.liveryId).toBe('cb_orange_blue');
    expect(group.userData.liveryPattern).toBe('stripe');
    expect(group.userData.liveryColorBlindSafe).toBe(true);

    // Base company colors on real truck meshes.
    expect(materialOf(group, 'cab').color.getHex()).toBe(livery.primaryColor);
    expect(materialOf(group, 'cargo').color.getHex()).toBe(livery.secondaryColor);

    // Pattern meshes carry the primary company color and sit on the model.
    const patternMeshes = liveryMeshes(group);
    expect(patternMeshes.length).toBe(2);
    for (const mesh of patternMeshes) {
      expect(mesh.name.startsWith('livery-stripe')).toBe(true);
      const material = mesh.material as THREE.MeshLambertMaterial;
      expect(material.color.getHex()).toBe(livery.primaryColor);
      expect(mesh.position.y).toBeGreaterThan(0);
    }
    expect(countTruckLiveryMeshes(group)).toBe(2);
    for (const child of patternMeshes) {
      expect(child.parent).toBe(group);
      expect(child.visible).toBe(true);
    }
    disposeTruckModel(group);
  });

  test('all livery patterns paint different meshes and reapplying replaces old ones', () => {
    const type = TRUCK_TYPES[1] as TruckVehicleType;
    const cases: Array<{ pattern: 'solid' | 'stripe' | 'split' | 'band'; expected: number; prefix: string }> = [
      { pattern: 'solid', expected: 0, prefix: '' },
      { pattern: 'stripe', expected: 2, prefix: 'livery-stripe' },
      { pattern: 'split', expected: 2, prefix: 'livery-split' },
      { pattern: 'band', expected: 2, prefix: 'livery-band' },
    ];
    for (const entry of cases) {
      const livery = createCustomLivery(0xd6493a, 0xf1ede2, entry.pattern);
      const group = createLiveryTruckModel(type, livery);
      expect(countTruckLiveryMeshes(group)).toBe(entry.expected);
      for (const mesh of liveryMeshes(group)) {
        expect(mesh.name.startsWith(entry.prefix)).toBe(true);
        expect(mesh.geometry).toBeInstanceOf(THREE.BufferGeometry);
      }
      expect(group.userData.liveryPattern).toBe(entry.pattern);
      disposeTruckModel(group);
    }

    const group = createFullTruckModel(type);
    const originalCab = materialOf(group, 'cab').color.getHex();
    expect(originalCab).not.toBe(0xe69f00);

    const first = createCompanyLivery('company_red');
    applyTruckLivery(group, first, type);
    expect(materialOf(group, 'cab').color.getHex()).toBe(0xd6493a);
    expect(materialOf(group, 'cargo').color.getHex()).toBe(0xf1ede2);
    expect(countTruckLiveryMeshes(group)).toBe(2);

    // Reapply another palette and pattern: colors change, old pattern meshes are gone.
    const second = createCompanyLivery('cb_green_black');
    applyTruckLivery(group, second, type);
    expect(materialOf(group, 'cab').color.getHex()).toBe(0x009e73);
    expect(materialOf(group, 'cargo').color.getHex()).toBe(0x000000);
    const names = liveryMeshes(group).map((mesh) => mesh.name);
    expect(names).toHaveLength(2);
    expect(names.every((name) => name.startsWith('livery-band'))).toBe(true);
    expect(group.children.filter((child) => child.name.startsWith(TRUCK_LIVERY_PREFIX)).length).toBe(2);

    clearTruckLiveryPattern(group);
    expect(countTruckLiveryMeshes(group)).toBe(0);
    // Base company colors stay after clearing the pattern.
    expect(materialOf(group, 'cab').color.getHex()).toBe(0x009e73);
    disposeTruckModel(group);
  });

  test('materials and invalid livery fallbacks stay data-safe', () => {
    const livery = createCompanyLivery('coastal_teal');
    const materials = getTruckLiveryMaterials(livery);
    expect(materials.cab.color.getHex()).toBe(0x2f8f83);
    expect(materials.box.color.getHex()).toBe(0xf4f0df);
    expect(materials.accent.color.getHex()).toBe(0x2f8f83);
    materials.cab.dispose();
    materials.box.dispose();
    materials.accent.dispose();

    const type = TRUCK_TYPES[0] as TruckVehicleType;
    const bad = {
      liveryId: 'missing_palette',
      primaryColor: 0x123456,
      secondaryColor: 0xabcdef,
      pattern: 'stripe',
      colorBlindSafe: false,
    } as unknown as CompanyLivery;
    const info = getTruckLivery(bad, type);
    // Invalid saved livery falls back to the default company red palette.
    expect(info.liveryId).toBe('company_red');
    expect(info.cabColor).toBe(0xd6493a);
    expect(info.boxColor).toBe(0xf1ede2);

    // Empty group does not throw and adds no pattern meshes.
    const empty = new THREE.Group();
    const result = applyTruckLivery(empty, livery, type);
    expect(result.liveryId).toBe('coastal_teal');
    expect(countTruckLiveryMeshes(empty)).toBe(0);
    expect(empty.userData.liveryPattern).toBe('solid');
  });
});
