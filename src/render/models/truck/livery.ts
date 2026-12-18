import * as THREE from 'three';
import type { TruckVehicleType } from '../../../data/vehicles/types';
import {
  COLOR_BLIND_SAFE_BASE_COLORS,
  createCompanyLivery,
  getColorBlindSafeLiveries,
  getLivery,
  getTruckLiveryColors,
  listLiveries,
  validateCompanyLivery,
  type CompanyLivery,
  type LiveryPalette,
  type LiveryPattern,
} from '../../../data/vehicles/liveries';
import { createFullTruckModel } from './stage3';

// VIS-003 truck liveries and company colors. Plain render helpers on top of the data livery
// palette from VEH-007. Every truck takes the company primary and secondary colors plus its
// data pattern, and color-blind-safe palettes are listed from the same data. No sim state is
// changed here.

export const TRUCK_LIVERY_PREFIX = 'livery-';
export const TRUCK_LIVERY_PATTERNS: readonly LiveryPattern[] = Object.freeze([
  'solid',
  'stripe',
  'split',
  'band',
]);

export interface TruckLiveryColors {
  readonly primaryColor: number;
  readonly secondaryColor: number;
  readonly cabColor: number;
  readonly boxColor: number;
  readonly pattern: LiveryPattern;
  readonly colorBlindSafe: boolean;
  readonly liveryId: string;
  readonly name: string;
}

export interface TruckLiveryMaterials {
  readonly cab: THREE.MeshLambertMaterial;
  readonly box: THREE.MeshLambertMaterial;
  readonly accent: THREE.MeshLambertMaterial;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeLivery(livery: CompanyLivery | null | undefined): CompanyLivery {
  return validateCompanyLivery(livery) ?? createCompanyLivery();
}

// Palette name for a saved company livery; custom colors use their own label.
export function getTruckLiveryName(livery: CompanyLivery): string {
  if (livery.liveryId === 'custom') return 'Custom colors';
  try {
    return getLivery(livery.liveryId).name;
  } catch {
    return 'Company colors';
  }
}

// Data-driven livery values for one truck type and company livery.
export function getTruckLivery(
  livery: CompanyLivery,
  type: TruckVehicleType,
): TruckLiveryColors {
  const valid = normalizeLivery(livery);
  const colors = getTruckLiveryColors(valid, type);
  return {
    primaryColor: valid.primaryColor,
    secondaryColor: valid.secondaryColor,
    cabColor: colors.cabColor,
    boxColor: colors.boxColor,
    pattern: colors.pattern,
    colorBlindSafe: valid.colorBlindSafe,
    liveryId: valid.liveryId,
    name: getTruckLiveryName(valid),
  };
}

// Lambert materials for the cab, cargo box and livery accent.
export function getTruckLiveryMaterials(livery: CompanyLivery): TruckLiveryMaterials {
  const valid = normalizeLivery(livery);
  return {
    cab: new THREE.MeshLambertMaterial({ color: valid.primaryColor }),
    box: new THREE.MeshLambertMaterial({ color: valid.secondaryColor }),
    accent: new THREE.MeshLambertMaterial({ color: valid.primaryColor }),
  };
}

// Color-blind-safe palettes available for company liveries.
export function getColorBlindSafeTruckLiveries(): LiveryPalette[] {
  return getColorBlindSafeLiveries();
}

// True when every color in the livery comes from the Okabe-Ito safe base set.
export function isColorBlindSafeTruckLivery(livery: CompanyLivery): boolean {
  const valid = validateCompanyLivery(livery);
  if (!valid || !valid.colorBlindSafe) return false;
  const safe = new Set<number>(COLOR_BLIND_SAFE_BASE_COLORS);
  return safe.has(valid.primaryColor) && safe.has(valid.secondaryColor);
}

// All palettes that can be used as truck company liveries.
export function listTruckLiveries(options: { colorBlindSafeOnly?: boolean } = {}): LiveryPalette[] {
  return listLiveries(options);
}

function disposeLiveryMeshes(group: THREE.Group): void {
  const stale = group.children.filter((child) => child.name.startsWith(TRUCK_LIVERY_PREFIX));
  for (const child of stale) {
    group.remove(child);
    const mesh = child as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.geometry?.dispose();
      const material = mesh.material;
      if (Array.isArray(material)) {
        for (const entry of material) entry?.dispose();
      } else {
        material?.dispose();
      }
    }
  }
}

function setTruckBaseColors(
  group: THREE.Group,
  livery: TruckLiveryColors,
): void {
  const cab = group.getObjectByName('cab');
  if (cab) {
    cab.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const material = mesh.material;
      if (Array.isArray(material)) {
        for (const entry of material) {
          const lambert = entry as THREE.MeshLambertMaterial;
          lambert.color?.setHex(livery.cabColor);
        }
      } else {
        const lambert = material as THREE.MeshLambertMaterial;
        lambert.color?.setHex(livery.cabColor);
      }
    });
  }
  const cargo = group.getObjectByName('cargo');
  if (cargo) {
    cargo.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const material = mesh.material;
      if (Array.isArray(material)) {
        for (const entry of material) {
          const lambert = entry as THREE.MeshLambertMaterial;
          lambert.color?.setHex(livery.boxColor);
        }
      } else {
        const lambert = material as THREE.MeshLambertMaterial;
        lambert.color?.setHex(livery.boxColor);
      }
    });
  }
}

interface CargoBounds {
  centerX: number;
  centerY: number;
  centerZ: number;
  width: number;
  height: number;
  length: number;
}

function readCargoBounds(group: THREE.Group): CargoBounds | null {
  const cargo = group.getObjectByName('cargo') as THREE.Mesh | undefined;
  if (!cargo || !cargo.isMesh || !cargo.geometry) return null;
  cargo.geometry.computeBoundingBox();
  const box = cargo.geometry.boundingBox;
  if (!box) return null;
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  const scale = cargo.scale;
  const width = Math.max(0.04, Math.abs(size.x * scale.x));
  const height = Math.max(0.04, Math.abs(size.y * scale.y));
  const length = Math.max(0.04, Math.abs(size.z * scale.z));
  return {
    centerX: cargo.position.x + center.x * scale.x,
    centerY: cargo.position.y + center.y * scale.y,
    centerZ: cargo.position.z + center.z * scale.z,
    width,
    height,
    length,
  };
}

function addAccentBox(
  group: THREE.Group,
  name: string,
  width: number,
  height: number,
  depth: number,
  x: number,
  y: number,
  z: number,
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
  mesh.name = `${TRUCK_LIVERY_PREFIX}${name}`;
  mesh.position.set(x, y, z);
  group.add(mesh);
  return mesh;
}

function addLiveryPattern(
  group: THREE.Group,
  livery: TruckLiveryColors,
  accent: THREE.MeshLambertMaterial,
): void {
  if (livery.pattern === 'solid') return;
  const bounds = readCargoBounds(group);
  if (!bounds) return;
  const { centerX, centerY, centerZ, width, height, length } = bounds;

  if (livery.pattern === 'stripe') {
    // Two thin horizontal accent stripes along the cargo sides and rear.
    const stripeHeight = Math.max(0.025, height * 0.12);
    const stripeY = centerY + height * 0.18;
    const stripeThickness = Math.max(0.008, width * 0.015);
    addAccentBox(
      group,
      'stripe-left',
      stripeThickness,
      stripeHeight,
      length * 0.96,
      centerX - width / 2 - stripeThickness / 2,
      stripeY,
      centerZ,
      accent,
    );
    addAccentBox(
      group,
      'stripe-right',
      stripeThickness,
      stripeHeight,
      length * 0.96,
      centerX + width / 2 + stripeThickness / 2,
      stripeY,
      centerZ,
      accent,
    );
    return;
  }

  if (livery.pattern === 'split') {
    // Front half of the cargo box takes the company primary color.
    const panelDepth = Math.max(0.02, length * 0.48);
    const thickness = Math.max(0.008, width * 0.012);
    addAccentBox(
      group,
      'split-front',
      width * 1.005,
      height * 0.96,
      panelDepth,
      centerX,
      centerY,
      centerZ + length / 2 - panelDepth / 2,
      accent,
    );
    addAccentBox(
      group,
      'split-rear',
      width + thickness,
      Math.max(0.03, height * 0.14),
      0.012,
      centerX,
      centerY - height * 0.36,
      centerZ - length / 2 - 0.008,
      accent,
    );
    return;
  }

  // Band: two accent bands around the cargo box.
  const bandHeight = Math.max(0.03, height * 0.12);
  const bandDepth = Math.max(0.02, length * 0.06);
  addAccentBox(
    group,
    'band-front',
    width * 1.008,
    bandHeight,
    bandDepth,
    centerX,
    centerY + height * 0.2,
    centerZ + length * 0.22,
    accent,
  );
  addAccentBox(
    group,
    'band-rear',
    width * 1.008,
    bandHeight,
    bandDepth,
    centerX,
    centerY - height * 0.2,
    centerZ - length * 0.22,
    accent,
  );
}

// Paint a built low-poly truck with the company livery: base colors, then the data pattern.
// Safe to call more than once; old livery meshes are removed and recreated.
export function applyTruckLivery(
  group: THREE.Group,
  livery: CompanyLivery,
  type: TruckVehicleType,
): TruckLiveryColors {
  const colors = getTruckLivery(livery, type);
  disposeLiveryMeshes(group);
  setTruckBaseColors(group, colors);
  group.userData = {
    ...(isRecord(group.userData) ? group.userData : {}),
    liveryId: colors.liveryId,
    liveryPattern: colors.pattern,
    liveryColorBlindSafe: colors.colorBlindSafe,
  };
  if (!group.getObjectByName('cab') && !group.getObjectByName('cargo')) return colors;
  const accent = new THREE.MeshLambertMaterial({ color: colors.primaryColor });
  addLiveryPattern(group, colors, accent);
  return colors;
}

// Build a full truck model and paint it with the company livery in one call.
export function createLiveryTruckModel(
  type: TruckVehicleType,
  livery: CompanyLivery,
): THREE.Group {
  const colors = getTruckLivery(livery, type);
  const group = createFullTruckModel(type, {
    cabColor: colors.cabColor,
    boxColor: colors.boxColor,
  });
  return applyTruckLiveryInto(group, livery, type);
}

function applyTruckLiveryInto(
  group: THREE.Group,
  livery: CompanyLivery,
  type: TruckVehicleType,
): THREE.Group {
  applyTruckLivery(group, livery, type);
  return group;
}

// Remove the livery pattern meshes from a truck group without touching its base colors.
export function clearTruckLiveryPattern(group: THREE.Group): void {
  disposeLiveryMeshes(group);
}

// Count the livery accent meshes on a group, used by preview and tests.
export function countTruckLiveryMeshes(group: THREE.Group): number {
  return group.children.filter((child) => child.name.startsWith(TRUCK_LIVERY_PREFIX)).length;
}
