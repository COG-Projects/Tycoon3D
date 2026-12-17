import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { STAGE2_VEHICLE_TYPES } from '../../src/data/vehicles/stage2';
import type { TruckVehicleType } from '../../src/data/vehicles/types';
import { getTruckVariant } from '../../src/sim/fleet/classRules';
import { TruckAnimator } from '../../src/render/models/truck/animation';
import {
  buildTruckModel,
  createStage1TruckModel,
  disposeTruckModel,
  getStage1TruckModelSpec,
  getTruckModelVariant,
  STAGE1_TRUCK_MODEL_SPECS,
  TRUCK_MODEL_BUDGET,
  TRUCK_MODEL_FALLBACK_COLORS,
  truckModelWheelCount,
  type TruckModelSpec,
} from '../../src/render/models/truck/chassis';
import {
  createStage2TruckModel,
  createTruckModel,
  getTruckModelSpec,
  STAGE2_TRUCK_MODEL_SPECS,
  TRUCK_MODEL_IDS,
  TRUCK_MODEL_SPECS,
} from '../../src/render/models/truck/stage2';

const ALL_TRUCK_TYPES: readonly TruckVehicleType[] = [
  ...STAGE1_VEHICLE_TYPES,
  ...STAGE2_VEHICLE_TYPES,
];

const ALLOWED_GEOMETRY_TYPES = new Set([
  'BoxGeometry',
  'CylinderGeometry',
  'LatheGeometry',
  'TorusGeometry',
  'OctahedronGeometry',
]);

function meshesOf(group: THREE.Group): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh) meshes.push(mesh);
  });
  return meshes;
}

function materialsOf(group: THREE.Group): THREE.Material[] {
  const materials = new Set<THREE.Material>();
  for (const mesh of meshesOf(group)) {
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) if (entry) materials.add(entry);
    } else if (material) {
      materials.add(material);
    }
  }
  return [...materials];
}

function triangleCount(group: THREE.Group): number {
  let total = 0;
  for (const mesh of meshesOf(group)) {
    const geometry = mesh.geometry;
    const count = geometry.index
      ? geometry.index.count / 3
      : geometry.attributes.position
        ? geometry.attributes.position.count / 3
        : 0;
    total += count;
  }
  return total;
}

function materialColor(object: THREE.Object3D | undefined): number {
  const mesh = object as THREE.Mesh;
  const material = mesh.material as THREE.MeshLambertMaterial;
  return material.color.getHex();
}

function hasMesh(group: THREE.Group, name: string): boolean {
  return group.getObjectByName(name) !== undefined;
}

function countNamed(group: THREE.Group, prefix: string): number {
  return meshesOf(group).filter((mesh) => mesh.name.startsWith(prefix)).length;
}

// Geometry-only signature. Material colors are left out so distinctness proves that the
// shapes differ, not just the paint.
function shapeSignature(group: THREE.Group): string {
  return meshesOf(group)
    .map((mesh) => {
      const geometry = mesh.geometry;
      geometry.computeBoundingBox();
      const box = geometry.boundingBox!;
      const params = (geometry as unknown as { parameters?: unknown }).parameters;
      const bounds = [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z]
        .map((value) => value.toFixed(4))
        .join(',');
      const transform = [
        mesh.position.x,
        mesh.position.y,
        mesh.position.z,
        mesh.rotation.x,
        mesh.rotation.y,
        mesh.rotation.z,
        mesh.scale.x,
        mesh.scale.y,
        mesh.scale.z,
      ]
        .map((value) => value.toFixed(4))
        .join(',');
      return [mesh.name, geometry.type, params ? JSON.stringify(params) : '', bounds, transform].join('|');
    })
    .sort()
    .join('\n');
}

describe('VIS-002 truck models', () => {
  test('covers every Stage 1 and Stage 2 truck type with matching specs and metadata', () => {
    const rosterIds = ALL_TRUCK_TYPES.map((type) => type.id);
    expect(rosterIds).toHaveLength(20);
    expect(Object.keys(STAGE1_TRUCK_MODEL_SPECS)).toHaveLength(12);
    expect(Object.keys(STAGE2_TRUCK_MODEL_SPECS)).toHaveLength(8);
    expect(Object.keys(TRUCK_MODEL_SPECS).sort()).toEqual([...rosterIds].sort());
    expect([...TRUCK_MODEL_IDS].sort()).toEqual([...rosterIds].sort());
    expect(new Set(TRUCK_MODEL_IDS).size).toBe(20);

    for (const type of ALL_TRUCK_TYPES) {
      const spec = getTruckModelSpec(type.id);
      expect(spec.id).toBe(type.id);
      expect(spec.vehicleClass).toBe(type.vehicleClass);
      expect(spec.era).toBe(type.era);
      expect(spec.variant).toBe(getTruckVariant(type));
      expect(spec.variant).toBe(getTruckModelVariant(type));
      expect(Object.isFrozen(spec)).toBe(true);
      expect(Object.isFrozen(spec.rearAxles)).toBe(true);
      expect(Object.isFrozen(spec.details)).toBe(true);
      expect(spec.wheelRadius).toBeGreaterThan(0);
      expect(spec.wheelWidth).toBeGreaterThan(0);
      expect(spec.rearAxles.length).toBeGreaterThan(0);
      expect(spec.rearAxles.every((z) => z < spec.frontAxleZ)).toBe(true);
      expect(truckModelWheelCount(spec)).toBe(2 * (1 + spec.rearAxles.length));
      expect(truckModelWheelCount(spec)).toBeGreaterThanOrEqual(TRUCK_MODEL_BUDGET.minWheels);
      expect(truckModelWheelCount(spec)).toBeLessThanOrEqual(TRUCK_MODEL_BUDGET.maxWheels);
      expect(truckModelWheelCount(spec) % 2).toBe(0);

      const group = createTruckModel(type);
      expect(group.name).toBe('truck');
      expect(group.userData.modelId).toBe(type.id);
      expect(group.userData.vehicleClass).toBe(type.vehicleClass);
      expect(group.userData.era).toBe(type.era);
      expect(group.userData.variant).toBe(getTruckVariant(type));
      expect(group.userData.wheelCount).toBe(truckModelWheelCount(spec));
    }
  });

  test('every truck type has a distinct low-poly model within the mesh, triangle and material budget', () => {
    const signatures = new Map<string, string>();
    const triangleCounts: number[] = [];
    for (const type of ALL_TRUCK_TYPES) {
      const spec = getTruckModelSpec(type.id);
      const group = createTruckModel(type);
      const meshes = meshesOf(group);
      const materials = materialsOf(group);
      const triangles = triangleCount(group);
      triangleCounts.push(triangles);

      expect(meshes.length).toBeLessThanOrEqual(TRUCK_MODEL_BUDGET.maxMeshes);
      expect(meshes.length).toBeGreaterThan(8);
      expect(triangles).toBeLessThanOrEqual(TRUCK_MODEL_BUDGET.maxTriangles);
      expect(triangles).toBeGreaterThan(150);
      expect(materials.length).toBeLessThanOrEqual(TRUCK_MODEL_BUDGET.maxMaterials);
      expect(materials.length).toBeGreaterThanOrEqual(4);

      // Low-poly primitives only; no external assets or texture maps.
      for (const mesh of meshes) {
        expect(ALLOWED_GEOMETRY_TYPES.has(mesh.geometry.type)).toBe(true);
        expect(mesh).toBeInstanceOf(THREE.Mesh);
        expect(mesh.parent).not.toBeNull();
      }
      for (const material of materials) {
        const textured = material as THREE.MeshLambertMaterial;
        expect(material instanceof THREE.MeshLambertMaterial || material instanceof THREE.MeshBasicMaterial).toBe(true);
        expect(textured.map ?? null).toBeNull();
        expect(textured.alphaMap ?? null).toBeNull();
        expect(textured.normalMap ?? null).toBeNull();
        expect(textured.bumpMap ?? null).toBeNull();
      }
      let nonMesh = 0;
      group.children.forEach((child) => {
        if (!(child as THREE.Mesh).isMesh) nonMesh += 1;
      });
      expect(nonMesh).toBe(0);

      // Every wheel is a direct CylinderGeometry child; nothing else is a cylinder.
      const cylinders = meshes.filter((mesh) => mesh.geometry.type === 'CylinderGeometry');
      expect(cylinders).toHaveLength(truckModelWheelCount(spec));
      for (const wheel of cylinders) {
        expect(wheel.name.startsWith('wheel-')).toBe(true);
        expect(wheel.parent).toBe(group);
        expect(wheel.position.y).toBeCloseTo(spec.wheelRadius, 6);
        expect(wheel.rotation.order).toBe('YXZ');
      }
      const wheelNames = new Set(cylinders.map((mesh) => mesh.name));
      expect(wheelNames.size).toBe(cylinders.length);

      // Standard named parts and the hidden alert marker.
      expect(group.getObjectByName('cab')).toBeInstanceOf(THREE.Mesh);
      expect(group.getObjectByName('cargo')).toBeInstanceOf(THREE.Mesh);
      const alert = group.getObjectByName('alert') as THREE.Mesh;
      expect(alert).toBeInstanceOf(THREE.Mesh);
      expect(alert.visible).toBe(false);
      expect(alert.geometry.type).toBe('OctahedronGeometry');
      for (const mesh of meshes) {
        if (mesh === alert) continue;
        expect(mesh.position.y).toBeLessThan(alert.position.y);
      }

      // Shapes differ even when paint is ignored.
      const signature = shapeSignature(group);
      expect(signatures.has(signature)).toBe(false);
      signatures.set(signature, type.id);

      // Same type rebuilds the same shape deterministically.
      expect(shapeSignature(createTruckModel(type.id))).toBe(signature);
    }
    expect(signatures.size).toBe(20);
    // Low-poly models stay in a tight triangle band (well below the max budget).
    expect(Math.min(...triangleCounts)).toBeGreaterThanOrEqual(300);
    expect(Math.max(...triangleCounts)).toBeLessThanOrEqual(900);
  });

  test('class-specific models match their vehicle class', () => {
    for (const type of ALL_TRUCK_TYPES) {
      const spec = getTruckModelSpec(type.id);
      const group = createTruckModel(type);
      const cargo = group.getObjectByName('cargo') as THREE.Mesh;
      expect(cargo).toBeInstanceOf(THREE.Mesh);
      const wheelCount = meshesOf(group).filter((mesh) => mesh.geometry.type === 'CylinderGeometry').length;

      switch (type.vehicleClass) {
        case 'van': {
          expect(cargo.geometry.type).toBe('BoxGeometry');
          expect(hasMesh(group, 'rear-doors')).toBe(true);
          expect(hasMesh(group, 'van-door')).toBe(true);
          expect(hasMesh(group, 'tank-saddle')).toBe(false);
          expect(hasMesh(group, 'tipper-bed-top')).toBe(false);
          expect(hasMesh(group, 'reefer-unit')).toBe(false);
          expect(hasMesh(group, 'trailer-frame')).toBe(false);
          expect(hasMesh(group, 'hitch')).toBe(false);
          expect(wheelCount).toBe(4);
          expect(spec.details.roofRack ? hasMesh(group, 'roof-rack') : !hasMesh(group, 'roof-rack')).toBe(true);
          break;
        }
        case 'box': {
          expect(cargo.geometry.type).toBe('BoxGeometry');
          expect(hasMesh(group, 'rear-doors')).toBe(true);
          expect(hasMesh(group, 'box-trim')).toBe(true);
          expect(hasMesh(group, 'van-door')).toBe(false);
          expect(hasMesh(group, 'tank-saddle')).toBe(false);
          expect(hasMesh(group, 'tipper-bed-top')).toBe(false);
          expect(hasMesh(group, 'reefer-unit')).toBe(false);
          expect(hasMesh(group, 'trailer-frame')).toBe(false);
          expect(hasMesh(group, 'hitch')).toBe(false);
          break;
        }
        case 'tipper': {
          expect(cargo.geometry.type).toBe('BoxGeometry');
          expect(hasMesh(group, 'tipper-bed-top')).toBe(true);
          expect(hasMesh(group, 'tailgate')).toBe(true);
          expect(hasMesh(group, 'rear-doors')).toBe(false);
          expect(hasMesh(group, 'van-door')).toBe(false);
          expect(hasMesh(group, 'tank-saddle')).toBe(false);
          expect(hasMesh(group, 'reefer-unit')).toBe(false);
          expect(hasMesh(group, 'trailer-frame')).toBe(false);
          expect(countNamed(group, 'bed-rib-')).toBe(spec.details.bedRibs ?? 0);
          expect(wheelCount).toBeGreaterThanOrEqual(4);
          break;
        }
        case 'tanker': {
          expect(cargo.geometry.type).toBe('LatheGeometry');
          expect(hasMesh(group, 'tank-saddle')).toBe(true);
          expect(hasMesh(group, 'tank-hatch')).toBe(true);
          expect(hasMesh(group, 'tipper-bed-top')).toBe(false);
          expect(hasMesh(group, 'reefer-unit')).toBe(false);
          expect(hasMesh(group, 'trailer-frame')).toBe(false);
          expect(hasMesh(group, 'van-door')).toBe(false);
          expect(countNamed(group, 'tank-band-')).toBe(spec.details.tankBands ?? 0);
          expect(hasMesh(group, 'tank-stripe')).toBe(!!spec.details.hazardStripe);
          expect(spec.details.tankRadius).toBeGreaterThan(0.1);
          // Only wheel meshes may be CylinderGeometry; the tank must not be mistaken for a wheel.
          const nonWheelCylinders = meshesOf(group).filter(
            (mesh) => mesh.geometry.type === 'CylinderGeometry' && !mesh.name.startsWith('wheel-'),
          );
          expect(nonWheelCylinders).toHaveLength(0);
          break;
        }
        case 'reefer': {
          expect(cargo.geometry.type).toBe('BoxGeometry');
          expect(hasMesh(group, 'reefer-unit')).toBe(true);
          expect(hasMesh(group, 'reefer-grille')).toBe(true);
          expect(hasMesh(group, 'rear-doors')).toBe(true);
          expect(hasMesh(group, 'van-door')).toBe(false);
          expect(hasMesh(group, 'tank-saddle')).toBe(false);
          expect(hasMesh(group, 'tipper-bed-top')).toBe(false);
          expect(hasMesh(group, 'trailer-frame')).toBe(false);
          expect(countNamed(group, 'reefer-vent-')).toBe(spec.details.reeferVents ?? 0);
          break;
        }
        case 'articulated': {
          expect(cargo.geometry.type).toBe('BoxGeometry');
          expect(hasMesh(group, 'trailer-frame')).toBe(true);
          expect(hasMesh(group, 'hitch')).toBe(true);
          expect(hasMesh(group, 'rear-doors')).toBe(true);
          expect(hasMesh(group, 'van-door')).toBe(false);
          expect(hasMesh(group, 'tank-saddle')).toBe(false);
          expect(hasMesh(group, 'tipper-bed-top')).toBe(false);
          expect(hasMesh(group, 'reefer-unit')).toBe(false);
          const cab = group.getObjectByName('cab') as THREE.Mesh;
          expect(cargo.position.z).toBeLessThan(cab.position.z);
          const cargoFront = spec.cargoZ + spec.cargoLength / 2;
          const cabRear = spec.cabZ - spec.cabLength / 2;
          expect(cargoFront).toBeLessThan(cabRear);
          const hitch = group.getObjectByName('hitch') as THREE.Mesh;
          expect(hitch.position.z).toBeGreaterThan(cargoFront);
          expect(hitch.position.z).toBeLessThan(cabRear);
          expect(countNamed(group, 'trailer-rib-')).toBe(spec.details.trailerRibs ?? 0);
          expect(wheelCount).toBeGreaterThanOrEqual(6);
          const trailerAxles = spec.rearAxles.slice(spec.tractorRearAxleCount ?? spec.rearAxles.length);
          expect(trailerAxles.length).toBeGreaterThanOrEqual(1);
          const trailerWheels = meshesOf(group).filter(
            (mesh) =>
              mesh.geometry.type === 'CylinderGeometry' &&
              trailerAxles.some((z) => Math.abs(mesh.position.z - z) < 1e-6),
          );
          expect(trailerWheels).toHaveLength(trailerAxles.length * 2);
          break;
        }
      }
    }
  });

  test('era and variant details match the data-driven class era and type variant', () => {
    for (const type of ALL_TRUCK_TYPES) {
      const spec = getTruckModelSpec(type.id);
      const group = createTruckModel(type);
      const variant = getTruckVariant(type);
      expect(variant).toBe(spec.variant);

      if (type.era === 1) {
        expect(hasMesh(group, 'grille')).toBe(true);
        expect(hasMesh(group, 'front-panel')).toBe(false);
        expect(hasMesh(group, 'battery-pack')).toBe(false);
        expect(hasMesh(group, 'charge-port')).toBe(false);
        expect(hasMesh(group, 'roof-marker')).toBe(false);
        expect(hasMesh(group, 'cab-visor')).toBe(false);
        expect(hasMesh(group, 'roof-fairing')).toBe(false);
      } else if (type.era === 2) {
        expect(hasMesh(group, 'grille')).toBe(true);
        expect(hasMesh(group, 'roof-marker')).toBe(true);
        expect(hasMesh(group, 'front-panel')).toBe(false);
        expect(hasMesh(group, 'battery-pack')).toBe(false);
        expect(hasMesh(group, 'charge-port')).toBe(false);
        expect(hasMesh(group, 'cab-visor')).toBe(false);
        expect(hasMesh(group, 'roof-fairing')).toBe(false);
      } else if (type.era === 3) {
        expect(hasMesh(group, 'grille')).toBe(true);
        expect(hasMesh(group, 'cab-visor')).toBe(true);
        expect(hasMesh(group, 'roof-fairing')).toBe(true);
        expect(hasMesh(group, 'roof-marker')).toBe(false);
        expect(hasMesh(group, 'front-panel')).toBe(false);
        expect(hasMesh(group, 'battery-pack')).toBe(false);
        expect(hasMesh(group, 'charge-port')).toBe(false);
      } else {
        expect(type.era).toBe(4);
        expect(hasMesh(group, 'front-panel')).toBe(true);
        expect(hasMesh(group, 'battery-pack')).toBe(true);
        expect(hasMesh(group, 'charge-port')).toBe(true);
        expect(hasMesh(group, 'roof-fairing')).toBe(true);
        expect(hasMesh(group, 'grille')).toBe(false);
        expect(hasMesh(group, 'cab-visor')).toBe(false);
        expect(hasMesh(group, 'roof-marker')).toBe(false);
      }

      if (variant === 'heavy') {
        expect(type.id.startsWith('heavy_')).toBe(true);
        expect(hasMesh(group, 'heavy-brace')).toBe(true);
        expect(hasMesh(group, 'battery-pack')).toBe(false);
        expect(hasMesh(group, 'charge-port')).toBe(false);
        expect(hasMesh(group, 'front-panel')).toBe(false);
      } else if (variant === 'electric') {
        expect(type.era).toBe(4);
        expect(hasMesh(group, 'heavy-brace')).toBe(false);
        expect(hasMesh(group, 'battery-pack')).toBe(true);
        expect(hasMesh(group, 'charge-port')).toBe(true);
      } else {
        expect(hasMesh(group, 'heavy-brace')).toBe(false);
        expect(hasMesh(group, 'battery-pack')).toBe(false);
        expect(hasMesh(group, 'charge-port')).toBe(false);
      }

      if (spec.details.sideSkirts) {
        expect(hasMesh(group, 'side-skirt-left')).toBe(true);
        expect(hasMesh(group, 'side-skirt-right')).toBe(true);
      } else {
        expect(hasMesh(group, 'side-skirt-left')).toBe(false);
        expect(hasMesh(group, 'side-skirt-right')).toBe(false);
      }
    }

    // The heavy and electric variants exist and have their signature details.
    const heavyIds = ALL_TRUCK_TYPES.filter((type) => getTruckVariant(type) === 'heavy').map(
      (type) => type.id,
    );
    const electricIds = ALL_TRUCK_TYPES.filter(
      (type) => getTruckVariant(type) === 'electric',
    ).map((type) => type.id);
    expect(heavyIds).toEqual(['heavy_tipper', 'heavy_hauler']);
    expect(electricIds).toEqual(['e_van', 'e_box']);
    expect(getTruckModelSpec('heavy_hauler').rearAxles).toHaveLength(3);
    expect(truckModelWheelCount(getTruckModelSpec('heavy_hauler'))).toBe(8);
    expect(truckModelWheelCount(getTruckModelSpec('heavy_tipper'))).toBe(6);
  });

  test('uses type colors by default and accepts livery color overrides', () => {
    for (const type of ALL_TRUCK_TYPES) {
      const group = createTruckModel(type);
      expect(materialColor(group.getObjectByName('cab'))).toBe(type.cabColor);
      expect(materialColor(group.getObjectByName('cargo'))).toBe(type.boxColor);
    }

    // String ids use the registry type colors.
    const stringModel = createTruckModel('chem_tanker');
    const chemType = ALL_TRUCK_TYPES.find((type) => type.id === 'chem_tanker')!;
    expect(materialColor(stringModel.getObjectByName('cab'))).toBe(chemType.cabColor);
    expect(materialColor(stringModel.getObjectByName('cargo'))).toBe(chemType.boxColor);

    // Overrides replace cab and cargo colors; a partial override keeps the other type color.
    for (const id of ['small_truck', 'fuel_tanker', 'heavy_hauler', 'e_box']) {
      const type = ALL_TRUCK_TYPES.find((entry) => entry.id === id)!;
      const custom = createTruckModel(type, { cabColor: 0x112233, boxColor: 0x445566 });
      expect(materialColor(custom.getObjectByName('cab'))).toBe(0x112233);
      expect(materialColor(custom.getObjectByName('cargo'))).toBe(0x445566);

      const partial = createTruckModel(id, { boxColor: 0x778899 });
      expect(materialColor(partial.getObjectByName('cab'))).toBe(type.cabColor);
      expect(materialColor(partial.getObjectByName('cargo'))).toBe(0x778899);
    }

    // A direct spec build without colors uses the fallback model colors.
    const fallback = buildTruckModel(getTruckModelSpec('city_van'));
    expect(materialColor(fallback.getObjectByName('cab'))).toBe(TRUCK_MODEL_FALLBACK_COLORS.cabColor);
    expect(materialColor(fallback.getObjectByName('cargo'))).toBe(TRUCK_MODEL_FALLBACK_COLORS.boxColor);
  });

  test('Stage 1 and Stage 2 factories validate their own rosters and reject unknown ids', () => {
    for (const type of STAGE1_VEHICLE_TYPES) {
      const model = createStage1TruckModel(type);
      expect(model.userData.modelId).toBe(type.id);
      expect(createTruckModel(type).userData.modelId).toBe(type.id);
    }
    for (const type of STAGE2_VEHICLE_TYPES) {
      const model = createStage2TruckModel(type);
      expect(model.userData.modelId).toBe(type.id);
      expect(createStage2TruckModel(type.id).userData.modelId).toBe(type.id);
      expect(createTruckModel(type.id).userData.modelId).toBe(type.id);
    }

    expect(() => createTruckModel('not_a_truck')).toThrow('Unknown truck model: not_a_truck');
    expect(() => getTruckModelSpec('not_a_truck')).toThrow('Unknown truck model: not_a_truck');
    expect(() => getStage1TruckModelSpec('not_a_truck')).toThrow(
      'Unknown Stage 1 truck model: not_a_truck',
    );
    expect(() => createStage1TruckModel(STAGE2_VEHICLE_TYPES[0]!)).toThrow(
      'Unknown Stage 1 truck model: yard_tractor',
    );
    expect(() => createStage2TruckModel(STAGE1_VEHICLE_TYPES[0]!)).toThrow(
      'Unknown Stage 2 truck model: small_truck',
    );
    expect(() => createStage2TruckModel('small_truck')).toThrow(
      'Unknown Stage 2 truck model: small_truck',
    );
    const custom = {
      ...STAGE1_VEHICLE_TYPES[0]!,
      id: 'synthetic_truck_vis002',
    } as TruckVehicleType;
    expect(() => createTruckModel(custom)).toThrow(
      'Unknown truck model: synthetic_truck_vis002',
    );
  });

  test('models stay compatible with VIS-005 animation for every truck type', () => {
    for (const type of ALL_TRUCK_TYPES) {
      const spec = getTruckModelSpec(type.id);
      const group = createTruckModel(type);
      const expectedWheels = truckModelWheelCount(spec);
      const nonWheelCount = meshesOf(group).length - expectedWheels;
      const animator = new TruckAnimator(group);
      expect(animator.wheels).toHaveLength(expectedWheels);
      for (const wheel of animator.wheels) {
        expect((wheel as THREE.Mesh).geometry.type).toBe('CylinderGeometry');
        expect(wheel.name.startsWith('wheel-')).toBe(true);
      }
      expect(animator.body).not.toBeNull();
      expect(animator.body!.getObjectByName('cargo')).toBe(group.getObjectByName('cargo'));
      expect(animator.body!.getObjectByName('cab')).toBe(group.getObjectByName('cab'));
      expect(group.children).toHaveLength(expectedWheels + 1);
      expect(animator.body!.children).toHaveLength(nonWheelCount);
    }

    // A tanker has Lathe/Torus parts that the animator must not treat as wheels.
    const tanker = createTruckModel('chem_tanker');
    const tankerAnimator = new TruckAnimator(tanker);
    expect(tankerAnimator.wheels).toHaveLength(truckModelWheelCount(getTruckModelSpec('chem_tanker')));
    const cargo = tanker.getObjectByName('cargo') as THREE.Mesh;
    expect(cargo.geometry.type).toBe('LatheGeometry');
    expect(tankerAnimator.wheels.includes(cargo)).toBe(false);

    const state = tankerAnimator.update({
      pose: {
        x: 1.5,
        y: 1.5,
        dirX: 0,
        dirY: 1,
        from: { x: 1, y: 1 },
        to: { x: 1, y: 2 },
        progress: 0.5,
      },
      mapSize: 4,
      heights: new Array<number>(16).fill(1),
      moving: true,
      speedTilesPerSec: 2,
      dt: 0.05,
    });
    expect(state.suspension).toHaveLength(6);
    expect(state.moving).toBe(true);
    expect(tanker.position.x).toBeCloseTo(0, 6);
    expect(tanker.position.z).toBeCloseTo(0, 6);
  });

  test('disposal frees every geometry and material and leaves other models intact', () => {
    const model = createTruckModel('chem_tanker');
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    for (const mesh of meshesOf(model)) {
      geometries.add(mesh.geometry);
      materials.add(mesh.material as THREE.Material);
    }
    const disposeEvents = new Map<object, number>();
    for (const geometry of geometries) {
      disposeEvents.set(geometry, 0);
      geometry.addEventListener('dispose', () => {
        disposeEvents.set(geometry, (disposeEvents.get(geometry) ?? 0) + 1);
      });
    }
    for (const material of materials) {
      disposeEvents.set(material, 0);
      material.addEventListener('dispose', () => {
        disposeEvents.set(material, (disposeEvents.get(material) ?? 0) + 1);
      });
    }
    const meshCountBefore = meshesOf(model).length;
    expect(meshCountBefore).toBeGreaterThan(10);
    expect(geometries.size).toBeLessThan(meshCountBefore); // wheel geometry is shared

    disposeTruckModel(model);
    expect(model.children).toHaveLength(0);
    expect(meshesOf(model)).toHaveLength(0);
    for (const geometry of geometries) expect(disposeEvents.get(geometry)).toBe(1);
    for (const material of materials) expect(disposeEvents.get(material)).toBe(1);
    expect(() => disposeTruckModel(model)).not.toThrow();

    // Disposing one model must not touch another model of the same type.
    const kept = createTruckModel('chem_tanker');
    const keptMeshes = meshesOf(kept);
    const keptGeometry = keptMeshes[0]!.geometry;
    let keptDisposed = 0;
    keptGeometry.addEventListener('dispose', () => {
      keptDisposed += 1;
    });
    const removed = createTruckModel('chem_tanker');
    disposeTruckModel(removed);
    expect(kept.children.length).toBe(keptMeshes.length);
    expect(kept.getObjectByName('cargo')).toBeInstanceOf(THREE.Mesh);
    expect(kept.getObjectByName('cargo')).not.toBeNull();
    expect(keptGeometry.attributes.position.count).toBeGreaterThan(0);
    expect(keptDisposed).toBe(0);
  });
});
