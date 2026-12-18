import { describe, expect, test } from 'bun:test';
import type * as THREE from 'three';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { STAGE2_VEHICLE_TYPES } from '../../src/data/vehicles/stage2';
import {
  ALL_TRUCK_TYPES,
  STAGE3_VEHICLE_TYPES,
} from '../../src/data/vehicles/stage3';
import {
  CARGO_CLASSES,
  TRUCK_CLASSES,
  VEHICLE_ERAS,
  isTruckVehicleType,
  type CargoClass,
  type TruckClass,
  type TruckVehicleType,
} from '../../src/data/vehicles/types';
import { canCarryCargoClass } from '../../src/sim/fleet/stats';
import {
  getClassCargoFit,
  summarizeTruckRoster,
} from '../../src/sim/fleet/classRules';
import {
  computeUnlockProgress,
  createUnlockState,
  createVehicleRegistry,
  getLockedVehicles,
  listVehicles,
} from '../../src/sim/unlocks/registry';
import { completeContract } from '../../src/sim/unlocks/state';
import {
  TRUCK_MODEL_BUDGET,
  truckModelWheelCount,
  type TruckModelSpec,
} from '../../src/render/models/truck/chassis';
import {
  STAGE2_TRUCK_MODEL_SPECS,
} from '../../src/render/models/truck/stage2';
import {
  ALL_TRUCK_MODEL_IDS,
  ALL_TRUCK_MODEL_SPECS,
  STAGE3_TRUCK_MODEL_IDS,
  STAGE3_TRUCK_MODEL_SPECS,
  createFullTruckModel,
  createStage3TruckModel,
  getStage3TruckModelSpec,
} from '../../src/render/models/truck/stage3';

interface ExpectedStage3 {
  id: string;
  name: string;
  vehicleClass: TruckClass;
  purchaseCost: number;
  capacity: number;
  speedTilesPerSec: number;
  hill: 5;
  runningCostPerDay: number;
  reliability: number;
  cargoClasses: CargoClass[];
  milestones: { stat: string; atLeast: number }[];
  contract: string | null;
}

// Exact Stage 3 roster from docs/GAME_DESIGN.md section 4 (4 Era 4 electric trucks).
const EXPECTED: ExpectedStage3[] = [
  {
    id: 'e_tipper',
    name: 'E-Tipper',
    vehicleClass: 'tipper',
    purchaseCost: 21_000,
    capacity: 26,
    speedTilesPerSec: 2.5,
    hill: 5,
    runningCostPerDay: 3.4,
    reliability: 0.92,
    cargoClasses: ['bulk'],
    milestones: [{ stat: 'unitsByCargoClass.bulk', atLeast: 200 }],
    contract: null,
  },
  {
    id: 'e_tanker',
    name: 'E-Tanker',
    vehicleClass: 'tanker',
    purchaseCost: 23_000,
    capacity: 24,
    speedTilesPerSec: 2.7,
    hill: 5,
    runningCostPerDay: 3.6,
    reliability: 0.91,
    cargoClasses: ['liquid'],
    milestones: [],
    contract: 'clean_fuel',
  },
  {
    id: 'e_reefer',
    name: 'E-Reefer',
    vehicleClass: 'reefer',
    purchaseCost: 24_000,
    capacity: 24,
    speedTilesPerSec: 3,
    hill: 5,
    runningCostPerDay: 3.8,
    reliability: 0.93,
    cargoClasses: ['chilled'],
    milestones: [{ stat: 'deliveries', atLeast: 80 }],
    contract: null,
  },
  {
    id: 'e_hauler',
    name: 'E-Hauler',
    vehicleClass: 'articulated',
    purchaseCost: 34_000,
    capacity: 40,
    speedTilesPerSec: 2.5,
    hill: 5,
    runningCostPerDay: 5.5,
    reliability: 0.9,
    cargoClasses: ['general', 'heavy'],
    milestones: [
      { stat: 'ownedByTransport.truck', atLeast: 40 },
      { stat: 'companyValue', atLeast: 500_000 },
    ],
    contract: null,
  },
];

const ALL_TRUCKS: readonly TruckVehicleType[] = [
  ...STAGE1_VEHICLE_TYPES,
  ...STAGE2_VEHICLE_TYPES,
  ...STAGE3_VEHICLE_TYPES,
];

const REGISTRY = createVehicleRegistry(ALL_TRUCKS);

function stage3(id: string): TruckVehicleType {
  const type = STAGE3_VEHICLE_TYPES.find((t) => t.id === id);
  if (!type) throw new Error(`Missing Stage 3 type ${id}`);
  return type;
}

function meshesOf(group: THREE.Group): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh) meshes.push(mesh);
  });
  return meshes;
}

function triangleCount(group: THREE.Group): number {
  let total = 0;
  for (const mesh of meshesOf(group)) {
    const geometry = mesh.geometry;
    total += geometry.index
      ? geometry.index.count / 3
      : geometry.attributes.position
        ? geometry.attributes.position.count / 3
        : 0;
  }
  return total;
}

function materialCount(group: THREE.Group): number {
  const materials = new Set<THREE.Material>();
  for (const mesh of meshesOf(group)) {
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) if (entry) materials.add(entry);
    } else if (material) {
      materials.add(material);
    }
  }
  return materials.size;
}

function shapeSignature(group: THREE.Group): string {
  return meshesOf(group)
    .map((mesh) => {
      const geometry = mesh.geometry;
      geometry.computeBoundingBox();
      const box = geometry.boundingBox!;
      const params = (geometry as unknown as { parameters?: unknown }).parameters;
      return [
        mesh.name,
        geometry.type,
        params ? JSON.stringify(params) : '',
        [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z]
          .map((v) => v.toFixed(4))
          .join(','),
        [mesh.position.x, mesh.position.y, mesh.position.z, mesh.scale.x, mesh.scale.y, mesh.scale.z]
          .map((v) => v.toFixed(4))
          .join(','),
      ].join('|');
    })
    .sort()
    .join('\n');
}

function hasMesh(group: THREE.Group, name: string): boolean {
  return group.getObjectByName(name) !== undefined;
}

function countNamed(group: THREE.Group, prefix: string): number {
  return meshesOf(group).filter((mesh) => mesh.name.startsWith(prefix)).length;
}

describe('VEH-011 Stage 3 truck roster', () => {
  test('adds the final 4 electric trucks so the roster reaches 24 types', () => {
    expect(STAGE3_VEHICLE_TYPES.length).toBe(4);
    expect(EXPECTED.length).toBe(4);
    expect(STAGE3_VEHICLE_TYPES.map((t) => t.id)).toEqual([
      'e_tipper',
      'e_tanker',
      'e_reefer',
      'e_hauler',
    ]);
    expect(ALL_TRUCK_TYPES.length).toBe(24);
    expect(new Set(ALL_TRUCK_TYPES.map((t) => t.id)).size).toBe(24);
    expect(new Set(ALL_TRUCK_TYPES.map((t) => t.name)).size).toBe(24);

    for (const type of STAGE3_VEHICLE_TYPES) {
      expect(type.transport).toBe('truck');
      expect(isTruckVehicleType(type)).toBe(true);
      expect(type.era).toBe(4);
      expect(type.introYear).toBe(2015);
      expect(type.unlock.starter).toBe(false);
      expect(type.unlock.year).toBe(2015);
      expect(type.unlock.year).toBe(type.introYear);
      expect(ALL_TRUCK_TYPES.filter((t) => t.id === type.id)).toHaveLength(1);
    }

    const classes = [...new Set(ALL_TRUCK_TYPES.map((t) => t.vehicleClass))].sort();
    expect(classes).toEqual(['articulated', 'box', 'reefer', 'tanker', 'tipper', 'van']);
    for (const cls of classes) expect(TRUCK_CLASSES).toContain(cls as TruckClass);
    expect(summarizeTruckRoster(ALL_TRUCK_TYPES)).toEqual({
      total: 24,
      byClass: { van: 4, box: 4, tipper: 4, tanker: 4, reefer: 4, articulated: 4 },
      byEra: { 1: 6, 2: 6, 3: 6, 4: 6 },
    });
    const eras = [...new Set(ALL_TRUCK_TYPES.map((t) => t.era))].sort((a, b) => a - b);
    expect(eras).toEqual([1, 2, 3, 4]);
    for (const era of eras) expect(VEHICLE_ERAS).toContain(era);

    const era4 = listVehicles({ transport: 'truck', era: 4 }, null, 0, REGISTRY);
    expect(era4.map((t) => t.id)).toEqual(['e_van', 'e_box', 'e_tipper', 'e_tanker', 'e_reefer', 'e_hauler']);
  });

  test('Stage 3 ids, names and stats match docs/GAME_DESIGN.md', () => {
    for (const expected of EXPECTED) {
      const type = stage3(expected.id);
      expect(type.name).toBe(expected.name);
      expect(type.vehicleClass).toBe(expected.vehicleClass);
      expect(type.purchaseCost).toBe(expected.purchaseCost);
      expect(type.capacity).toBe(expected.capacity);
      expect(type.speedTilesPerSec).toBeCloseTo(expected.speedTilesPerSec, 10);
      expect(type.hill).toBe(expected.hill);
      expect(type.runningCostPerDay).toBeCloseTo(expected.runningCostPerDay, 10);
      expect(type.reliability).toBeCloseTo(expected.reliability, 10);
      expect([...type.cargoClasses]).toEqual(expected.cargoClasses);
      expect(type.unlock.milestones).toEqual(expected.milestones as TruckVehicleType['unlock']['milestones']);
      expect(type.unlock.contract).toBe(expected.contract);
      expect(type.description.trim().length).toBeGreaterThan(0);
      expect(type.id).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(JSON.parse(JSON.stringify(type))).toEqual(type);
    }
    for (const type of ALL_TRUCK_TYPES) {
      expect(type.purchaseCost).toBeGreaterThan(0);
      expect(Number.isInteger(type.capacity)).toBe(true);
      expect(type.capacity).toBeGreaterThan(0);
      expect(type.reliability).toBeGreaterThan(0);
      expect(type.reliability).toBeLessThanOrEqual(1);
      expect(type.hill).toBeGreaterThanOrEqual(1);
      expect(type.hill).toBeLessThanOrEqual(5);
      expect(type.cargoClasses.length).toBeGreaterThan(0);
      for (const cargoClass of type.cargoClasses) expect(CARGO_CLASSES).toContain(cargoClass);
      for (const color of [type.cabColor, type.boxColor]) {
        expect(Number.isInteger(color)).toBe(true);
        expect(color).toBeGreaterThanOrEqual(0);
        expect(color).toBeLessThanOrEqual(0xffffff);
      }
    }
  });

  test('final four trucks pass registry validation and cargo compatibility', () => {
    const stage3Only = createVehicleRegistry(STAGE3_VEHICLE_TYPES);
    expect(stage3Only.types.length).toBe(4);
    expect(stage3Only.byId.size).toBe(4);
    for (const expected of EXPECTED) {
      expect(stage3Only.byId.get(expected.id)!.name).toBe(expected.name);
    }

    expect(REGISTRY.types.length).toBe(24);
    expect(REGISTRY.byId.size).toBe(24);
    expect([...REGISTRY.transports]).toEqual(['truck']);
    expect([...REGISTRY.classes].sort()).toEqual([
      'articulated',
      'box',
      'reefer',
      'tanker',
      'tipper',
      'van',
    ]);
    expect([...REGISTRY.eras]).toEqual([1, 2, 3, 4]);

    // Only small_truck is free at the start; all 23 other trucks are locked.
    const lockedAtStart = getLockedVehicles(createUnlockState(), 2000, REGISTRY);
    expect(lockedAtStart.length).toBe(23);
    expect(lockedAtStart.some((t) => t.id === 'small_truck')).toBe(false);
    for (const expected of EXPECTED) {
      expect(lockedAtStart.some((t) => t.id === expected.id)).toBe(true);
      expect(getClassCargoFit(stage3(expected.id)).length).toBeGreaterThan(0);
    }

    // Cargo compatibility matches the class design: one cargo class per specialist, two for hauler.
    const fits: Record<string, CargoClass[]> = {
      e_tipper: ['bulk'],
      e_tanker: ['liquid'],
      e_reefer: ['chilled'],
      e_hauler: ['general', 'heavy'],
    };
    for (const [id, allowed] of Object.entries(fits)) {
      const type = stage3(id);
      for (const cargoClass of CARGO_CLASSES) {
        if (cargoClass === 'mail') {
          // Mail is only for vans and boxes; none of the Stage 3 trucks carry it.
          expect(canCarryCargoClass(type, cargoClass)).toBe(false);
          continue;
        }
        expect(canCarryCargoClass(type, cargoClass)).toBe(allowed.includes(cargoClass));
      }
      expect([...getClassCargoFit(type)].sort()).toEqual([...allowed].sort());
    }
  });

  test('unlock needs match year, milestone and contract rules for the final four trucks', () => {
    for (const expected of EXPECTED) {
      const type = stage3(expected.id);
      expect(type.unlock.year).toBe(2015);

      // Before the year, even a fully satisfied state stays locked.
      const early = createUnlockState();
      for (const milestone of expected.milestones) early.milestones[milestone.stat] = milestone.atLeast;
      const earlyProgress = computeUnlockProgress(type, early, 2014);
      expect(earlyProgress.unlocked).toBe(false);
      expect(earlyProgress.remainingNeeds).toContain('Reach year 2015 (1 year to go)');

      if (expected.contract === null) {
        // At the year with no progress: exact unmet milestone needs.
        const fresh = computeUnlockProgress(type, createUnlockState(), 2015);
        expect(fresh.unlocked).toBe(false);
        expect(fresh.requirementsMet).toBe(false);
        expect(fresh.milestones.map((m) => ({ stat: m.stat, atLeast: m.atLeast, current: m.current }))).toEqual(
          expected.milestones.map((m) => ({ ...m, current: 0 })),
        );
        expect(fresh.remainingNeeds).toHaveLength(expected.milestones.length);

        // Year plus all milestones unlocks through requirements.
        const ready = createUnlockState();
        for (const milestone of expected.milestones) ready.milestones[milestone.stat] = milestone.atLeast;
        const unlocked = computeUnlockProgress(type, ready, 2015);
        expect(unlocked.unlocked).toBe(true);
        expect(unlocked.via).toBe('requirements');
        expect(unlocked.remainingNeeds).toEqual([]);

        // One below a target stays locked.
        const short = createUnlockState();
        for (const milestone of expected.milestones) short.milestones[milestone.stat] = milestone.atLeast;
        short.milestones[expected.milestones[0].stat] = expected.milestones[0].atLeast - 1;
        expect(computeUnlockProgress(type, short, 2015).unlocked).toBe(false);
      } else {
        // E-Tanker: Year 2015 or the Clean Fuel contract early, with no milestone stats.
        expect(type.unlock.milestones).toEqual([]);
        const earlyContract = computeUnlockProgress(type, createUnlockState(), 2014);
        expect(earlyContract.unlocked).toBe(false);
        expect(earlyContract.contract).toEqual({ id: 'clean_fuel', completed: false });
        expect(earlyContract.remainingNeeds).toEqual([
          'Reach year 2015 (1 year to go)',
          'or complete contract clean_fuel',
        ]);
        const byYear = computeUnlockProgress(type, createUnlockState(), 2015);
        expect(byYear.unlocked).toBe(true);
        expect(byYear.via).toBe('requirements');
        expect(byYear.contract).toEqual({ id: 'clean_fuel', completed: false });
        expect(byYear.remainingNeeds).toEqual([]);

        const contractState = completeContract(createUnlockState(), 'clean_fuel');
        const byContract = computeUnlockProgress(type, contractState, 2000);
        expect(byContract.unlocked).toBe(true);
        expect(byContract.via).toBe('contract');
        expect(byContract.requirementsMet).toBe(false);
        expect(byContract.contract).toEqual({ id: 'clean_fuel', completed: true });
        expect(byContract.remainingNeeds).toEqual([]);
      }
    }

    // E-Hauler needs both 40 owned trucks and $500k company value.
    const hauler = stage3('e_hauler');
    expect(hauler.unlock.milestones).toEqual([
      { stat: 'ownedByTransport.truck', atLeast: 40 },
      { stat: 'companyValue', atLeast: 500_000 },
    ]);
    const onlyTrucks = createUnlockState();
    onlyTrucks.milestones['ownedByTransport.truck'] = 40;
    const haulerProgress = computeUnlockProgress(hauler, onlyTrucks, 2015);
    expect(haulerProgress.unlocked).toBe(false);
    expect(haulerProgress.milestones.map((m) => m.met)).toEqual([true, false]);
    expect(haulerProgress.remainingNeeds).toEqual(['company value: 0/500000 (500000 more needed)']);
  });

  test('Stage 3 models cover all four trucks within the low-poly budget', () => {
    expect(Object.keys(STAGE3_TRUCK_MODEL_SPECS)).toEqual([
      'e_tipper',
      'e_tanker',
      'e_reefer',
      'e_hauler',
    ]);
    expect(STAGE3_TRUCK_MODEL_IDS).toEqual(['e_tipper', 'e_tanker', 'e_reefer', 'e_hauler']);
    expect(ALL_TRUCK_MODEL_IDS.length).toBe(24);
    expect(new Set(ALL_TRUCK_MODEL_IDS).size).toBe(24);
    expect(Object.keys(ALL_TRUCK_MODEL_SPECS).length).toBe(24);
    expect(Object.keys(STAGE2_TRUCK_MODEL_SPECS).length).toBe(8);

    const signatures = new Set<string>();
    for (const expected of EXPECTED) {
      const spec: TruckModelSpec = getStage3TruckModelSpec(expected.id);
      expect(spec.id).toBe(expected.id);
      expect(spec.vehicleClass).toBe(expected.vehicleClass);
      expect(spec.era).toBe(4);
      expect(spec.variant).toBe('electric');
      const wheels = truckModelWheelCount(spec);
      expect(wheels).toBeGreaterThanOrEqual(TRUCK_MODEL_BUDGET.minWheels);
      expect(wheels).toBeLessThanOrEqual(TRUCK_MODEL_BUDGET.maxWheels);

      const group = createStage3TruckModel(expected.id);
      expect(group.name).toBe('truck');
      expect(hasMesh(group, 'cab')).toBe(true);
      expect(hasMesh(group, 'cargo')).toBe(true);
      expect(hasMesh(group, 'alert')).toBe(true);
      expect(hasMesh(group, 'front-panel')).toBe(true);
      expect(hasMesh(group, 'battery-pack')).toBe(true);
      expect(hasMesh(group, 'charge-port')).toBe(true);
      expect(hasMesh(group, 'grille')).toBe(false);
      expect(countNamed(group, 'wheel-')).toBe(wheels);
      expect(meshesOf(group).length).toBeLessThanOrEqual(TRUCK_MODEL_BUDGET.maxMeshes);
      expect(triangleCount(group)).toBeLessThanOrEqual(TRUCK_MODEL_BUDGET.maxTriangles);
      expect(materialCount(group)).toBeLessThanOrEqual(TRUCK_MODEL_BUDGET.maxMaterials);

      switch (expected.vehicleClass) {
        case 'tipper':
          expect(hasMesh(group, 'tipper-bed-top')).toBe(true);
          expect(hasMesh(group, 'tailgate')).toBe(true);
          expect(countNamed(group, 'bed-rib-')).toBe(spec.details.bedRibs ?? 0);
          break;
        case 'tanker':
          expect(hasMesh(group, 'tank-saddle')).toBe(true);
          expect(hasMesh(group, 'tank-hatch')).toBe(true);
          expect(countNamed(group, 'tank-band-')).toBe(spec.details.tankBands ?? 0);
          expect(group.getObjectByName('cargo')!.geometry.type).toBe('LatheGeometry');
          break;
        case 'reefer':
          expect(hasMesh(group, 'reefer-unit')).toBe(true);
          expect(hasMesh(group, 'reefer-grille')).toBe(true);
          expect(hasMesh(group, 'rear-doors')).toBe(true);
          expect(countNamed(group, 'reefer-vent-')).toBe(spec.details.reeferVents ?? 0);
          break;
        case 'articulated':
          expect(hasMesh(group, 'trailer-frame')).toBe(true);
          expect(hasMesh(group, 'hitch')).toBe(true);
          expect(hasMesh(group, 'rear-doors')).toBe(true);
          expect(countNamed(group, 'trailer-rib-')).toBe(spec.details.trailerRibs ?? 0);
          break;
        default:
          throw new Error(`Unexpected class ${expected.vehicleClass}`);
      }
      signatures.add(shapeSignature(group));
    }
    expect(signatures.size).toBe(4);

    const type = stage3('e_tipper');
    const custom = createStage3TruckModel(type, { cabColor: 0x112233, boxColor: 0x445566 });
    expect(custom.name).toBe('truck');
    expect(createStage3TruckModel(type).name).toBe('truck');
    expect(() => createStage3TruckModel('small_truck')).toThrow('Unknown Stage 3 truck model');
    expect(() => getStage3TruckModelSpec('nope')).toThrow('Unknown Stage 3 truck model');

    expect(() => createFullTruckModel('e_hauler')).not.toThrow();
    expect(() => createFullTruckModel('small_truck')).not.toThrow();
    expect(() => createFullTruckModel('missing_truck')).toThrow('Unknown truck model');
  });
});
