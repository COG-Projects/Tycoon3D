import * as THREE from 'three';
import type { TruckClass, TruckVehicleType, VehicleEra } from '../../../data/vehicles/types';

// VIS-002 low-poly truck models.
//
// Every truck in the roster gets its own procedural, low-poly model. No external assets
// are loaded: all parts are Three.js primitives built in code.
// - chassis.ts holds the shared model builder and the 12 Stage 1 model specs.
// - stage2.ts holds the 8 Stage 2 specs and the full-roster createTruckModel factory.
//
// Model conventions (kept compatible with the existing renderer and VIS-005 animation):
// - The group is named 'truck'. +Z is the front of the truck.
// - Wheels are CylinderGeometry meshes and direct children of the group. No other part
//   uses CylinderGeometry, so TruckAnimator only finds real wheels.
// - 'cab', 'cargo' and 'alert' meshes exist by name. The cargo mesh carries the box
//   (livery secondary) color; the cab mesh carries the cab (livery primary) color.
// - 'alert' is hidden by default and sits above the highest part of the model.
// - Low-poly budget: at most 24 meshes and 1400 triangles per model, 4 to 8 wheels and
//   at most 8 materials.

export type TruckModelVariant = 'standard' | 'heavy' | 'electric';
export type TruckModelClass = TruckClass;

export interface TruckModelColors {
  readonly cabColor: number;
  readonly boxColor: number;
}

export interface TruckModelDetails {
  // Tanker tank (world units).
  readonly tankRadius?: number;
  readonly tankBands?: number;
  readonly hazardStripe?: boolean;
  // Tipper bed ribs.
  readonly bedRibs?: number;
  // Reefer roof vents.
  readonly reeferVents?: number;
  // Articulated trailer side ribs.
  readonly trailerRibs?: number;
  // Extra options that vary by model.
  readonly roofRack?: boolean;
  readonly sideSkirts?: boolean;
}

export interface TruckModelSpec {
  readonly id: string;
  readonly vehicleClass: TruckModelClass;
  readonly era: VehicleEra;
  readonly variant: TruckModelVariant;
  // Wheel setup. Wheel count is 2 * (1 + rearAxles.length).
  readonly wheelRadius: number;
  readonly wheelWidth: number;
  readonly frontAxleZ: number;
  readonly rearAxles: readonly number[];
  // For articulated trucks: how many of rearAxles belong to the tractor.
  readonly tractorRearAxleCount?: number;
  // Cab box, sitting on the chassis floor.
  readonly cabWidth: number;
  readonly cabHeight: number;
  readonly cabLength: number;
  readonly cabZ: number;
  // Main cargo body (box, tank, bed or trailer). For tankers cargoLength is tank length.
  readonly cargoWidth: number;
  readonly cargoHeight: number;
  readonly cargoLength: number;
  readonly cargoZ: number;
  readonly details: TruckModelDetails;
}

export const TRUCK_MODEL_FALLBACK_COLORS: TruckModelColors = Object.freeze({
  cabColor: 0xd6493a,
  boxColor: 0xf1ede2,
});

export const TRUCK_MODEL_BUDGET = Object.freeze({
  maxMeshes: 24,
  maxTriangles: 1400,
  maxMaterials: 8,
  minWheels: 4,
  maxWheels: 8,
});

export const TRUCK_MODEL_WHEEL_SEGMENTS = 12;
export const TRUCK_MODEL_TANK_SEGMENTS = 12;

const MATERIAL_COLORS = Object.freeze({
  dark: 0x2a2d31,
  glass: 0x9fd4e8,
  light: 0xfff3c4,
  alert: 0xff3b30,
});

const TRIM_COLORS: Readonly<Record<TruckModelVariant, number>> = Object.freeze({
  standard: 0x94a3b8,
  heavy: 0xf59e0b,
  electric: 0x34d399,
});

export function getTruckModelVariant(type: TruckVehicleType): TruckModelVariant {
  if (type.era === 4) return 'electric';
  if (type.id.startsWith('heavy_')) return 'heavy';
  return 'standard';
}

export function freezeTruckModelSpec(spec: TruckModelSpec): TruckModelSpec {
  return Object.freeze({
    ...spec,
    rearAxles: Object.freeze([...spec.rearAxles]),
    details: Object.freeze({ ...spec.details }),
  });
}

export function truckModelWheelCount(spec: TruckModelSpec): number {
  return 2 * (1 + spec.rearAxles.length);
}

function addBox(
  parent: THREE.Group,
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
  mesh.name = name;
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

function addWheel(
  parent: THREE.Group,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  name: string,
  x: number,
  y: number,
  z: number,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.position.set(x, y, z);
  mesh.rotation.order = 'YXZ';
  parent.add(mesh);
  return mesh;
}

// A rounded tank profile revolved around Y, then turned to point along +Z. LatheGeometry
// keeps the tank out of the CylinderGeometry set that TruckAnimator treats as wheels.
function createTankGeometry(radius: number, length: number): THREE.LatheGeometry {
  const half = length / 2;
  const cap = Math.min(radius * 0.42, half * 0.35);
  const points = [
    new THREE.Vector2(0, -half),
    new THREE.Vector2(radius * 0.68, -half),
    new THREE.Vector2(radius, -half + cap * 0.45),
    new THREE.Vector2(radius, half - cap * 0.45),
    new THREE.Vector2(radius * 0.68, half),
    new THREE.Vector2(0, half),
  ];
  const geometry = new THREE.LatheGeometry(points, TRUCK_MODEL_TANK_SEGMENTS);
  geometry.rotateX(Math.PI / 2);
  return geometry;
}

function addTorusBand(
  parent: THREE.Group,
  name: string,
  radius: number,
  tube: number,
  y: number,
  z: number,
  material: THREE.Material,
): THREE.Mesh {
  const geometry = new THREE.TorusGeometry(radius, tube, 4, TRUCK_MODEL_TANK_SEGMENTS);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.position.set(0, y, z);
  parent.add(mesh);
  return mesh;
}

// Build one complete low-poly truck from a spec and colors.
export function buildTruckModel(
  spec: TruckModelSpec,
  colors: Partial<TruckModelColors> = {},
): THREE.Group {
  const cabColor = colors.cabColor ?? TRUCK_MODEL_FALLBACK_COLORS.cabColor;
  const boxColor = colors.boxColor ?? TRUCK_MODEL_FALLBACK_COLORS.boxColor;
  const group = new THREE.Group();
  group.name = 'truck';

  const cabMat = new THREE.MeshLambertMaterial({ color: cabColor });
  const boxMat = new THREE.MeshLambertMaterial({ color: boxColor });
  const darkMat = new THREE.MeshLambertMaterial({ color: MATERIAL_COLORS.dark });
  const glassMat = new THREE.MeshLambertMaterial({ color: MATERIAL_COLORS.glass });
  const trimMat = new THREE.MeshLambertMaterial({ color: TRIM_COLORS[spec.variant] });
  const lightMat = new THREE.MeshBasicMaterial({ color: MATERIAL_COLORS.light });
  const alertMat = new THREE.MeshBasicMaterial({ color: MATERIAL_COLORS.alert });

  const r = spec.wheelRadius;
  const floorY = r + 0.12;
  const bodyWidth = Math.max(spec.cabWidth, spec.cargoWidth);
  const trackHalf = bodyWidth / 2;
  const rearAxleMin = Math.min(...spec.rearAxles);
  const cabFrontZ = spec.cabZ + spec.cabLength / 2;
  const cabRearZ = spec.cabZ - spec.cabLength / 2;
  const cabCenterY = floorY + spec.cabHeight / 2;
  const cargoFrontZ = spec.cargoZ + spec.cargoLength / 2;
  const cargoRearZ = spec.cargoZ - spec.cargoLength / 2;

  // Chassis frame. Articulated trucks get a short tractor frame plus a separate trailer frame.
  let chassisFrontZ: number;
  let chassisRearZ: number;
  if (spec.vehicleClass === 'articulated') {
    const tractorCount = Math.max(1, spec.tractorRearAxleCount ?? spec.rearAxles.length);
    const tractorRearZ = spec.rearAxles[Math.min(tractorCount, spec.rearAxles.length) - 1];
    chassisFrontZ = cabFrontZ - 0.04;
    chassisRearZ = tractorRearZ - r * 1.35;
  } else {
    chassisFrontZ = cabFrontZ - 0.04;
    chassisRearZ = Math.min(cargoRearZ, rearAxleMin - r * 1.35);
  }
  const chassisLength = Math.max(0.2, chassisFrontZ - chassisRearZ);
  const chassisCenterZ = (chassisFrontZ + chassisRearZ) / 2;
  const chassisY = r + 0.075;
  addBox(
    group,
    'chassis',
    bodyWidth * 0.72,
    0.09,
    chassisLength,
    0,
    chassisY,
    chassisCenterZ,
    darkMat,
  );

  if (spec.variant === 'heavy') {
    addBox(
      group,
      'heavy-brace',
      bodyWidth * 0.9,
      0.06,
      chassisLength * 0.88,
      0,
      floorY - 0.03,
      chassisCenterZ,
      trimMat,
    );
  }

  // Wheels: CylinderGeometry only, direct children of the truck group.
  const wheelGeometry = new THREE.CylinderGeometry(
    r,
    r,
    spec.wheelWidth,
    TRUCK_MODEL_WHEEL_SEGMENTS,
  );
  wheelGeometry.rotateZ(Math.PI / 2);
  let wheelIndex = 0;
  const axleZ = [spec.frontAxleZ, ...spec.rearAxles];
  for (const z of axleZ) {
    addWheel(group, wheelGeometry, darkMat, `wheel-${wheelIndex++}`, -trackHalf, r, z);
    addWheel(group, wheelGeometry, darkMat, `wheel-${wheelIndex++}`, trackHalf, r, z);
  }

  // Cab, windshield, bumper and front details.
  addBox(group, 'cab', spec.cabWidth, spec.cabHeight, spec.cabLength, 0, cabCenterY, spec.cabZ, cabMat);
  addBox(
    group,
    'windshield',
    spec.cabWidth * 0.78,
    spec.cabHeight * 0.32,
    0.02,
    0,
    cabCenterY + spec.cabHeight * 0.14,
    cabFrontZ + 0.011,
    glassMat,
  );
  addBox(
    group,
    'bumper',
    spec.cabWidth * 1.02,
    0.06,
    0.07,
    0,
    floorY + 0.03,
    cabFrontZ + 0.035,
    darkMat,
  );
  addBox(
    group,
    'headlight',
    spec.cabWidth * 0.72,
    0.045,
    0.018,
    0,
    cabCenterY - spec.cabHeight * 0.04,
    cabFrontZ + 0.02,
    lightMat,
  );

  // Era-driven front details. Era 4 electric trucks have a smooth front panel instead
  // of a grille, plus a battery pack and charge port.
  if (spec.era <= 3) {
    addBox(
      group,
      'grille',
      spec.cabWidth * 0.46,
      spec.cabHeight * 0.22,
      0.022,
      0,
      cabCenterY - spec.cabHeight * 0.24,
      cabFrontZ + 0.018,
      spec.era === 1 ? darkMat : trimMat,
    );
  } else {
    addBox(
      group,
      'front-panel',
      spec.cabWidth * 0.56,
      spec.cabHeight * 0.34,
      0.024,
      0,
      floorY + spec.cabHeight * 0.44,
      cabFrontZ + 0.018,
      trimMat,
    );
    addBox(
      group,
      'battery-pack',
      spec.cargoWidth * 0.72,
      0.09,
      Math.max(0.28, spec.cargoLength * 0.48),
      0,
      Math.max(0.06, r * 0.62),
      spec.cargoZ,
      trimMat,
    );
    addBox(
      group,
      'charge-port',
      0.03,
      0.07,
      0.09,
      -(spec.cabWidth / 2 + 0.012),
      cabCenterY,
      spec.cabZ + spec.cabLength * 0.16,
      trimMat,
    );
  }

  if (spec.era === 2) {
    addBox(
      group,
      'roof-marker',
      spec.cabWidth * 0.45,
      0.03,
      0.04,
      0,
      cabCenterY + spec.cabHeight / 2 + 0.015,
      spec.cabZ + spec.cabLength * 0.08,
      lightMat,
    );
  }
  if (spec.era === 3) {
    addBox(
      group,
      'cab-visor',
      spec.cabWidth * 1.02,
      0.03,
      0.10,
      0,
      cabCenterY + spec.cabHeight / 2 - 0.012,
      cabFrontZ + 0.025,
      darkMat,
    );
  }
  if (spec.era >= 3) {
    addBox(
      group,
      'roof-fairing',
      spec.cabWidth * 0.86,
      0.09,
      spec.cabLength * 0.62,
      0,
      cabCenterY + spec.cabHeight / 2 + 0.045,
      spec.cabZ - spec.cabLength * 0.05,
      trimMat,
    );
  }

  if (spec.details.sideSkirts) {
    const skirtHeight = Math.max(0.07, r * 0.85);
    const skirtLength = spec.cargoLength * 0.52;
    addBox(
      group,
      'side-skirt-left',
      0.028,
      skirtHeight,
      skirtLength,
      -(spec.cargoWidth / 2 + 0.015),
      r + skirtHeight / 2 - 0.015,
      spec.cargoZ,
      darkMat,
    );
    addBox(
      group,
      'side-skirt-right',
      0.028,
      skirtHeight,
      skirtLength,
      spec.cargoWidth / 2 + 0.015,
      r + skirtHeight / 2 - 0.015,
      spec.cargoZ,
      darkMat,
    );
  }

  // Class-specific cargo bodies and details.
  switch (spec.vehicleClass) {
    case 'van': {
      const cargoCenterY = floorY + spec.cargoHeight / 2;
      addBox(
        group,
        'cargo',
        spec.cargoWidth,
        spec.cargoHeight,
        spec.cargoLength,
        0,
        cargoCenterY,
        spec.cargoZ,
        boxMat,
      );
      addBox(
        group,
        'rear-doors',
        spec.cargoWidth * 0.78,
        spec.cargoHeight * 0.68,
        0.018,
        0,
        cargoCenterY,
        cargoRearZ - 0.01,
        trimMat,
      );
      addBox(
        group,
        'van-door',
        0.022,
        spec.cargoHeight * 0.6,
        spec.cargoLength * 0.34,
        spec.cargoWidth / 2 + 0.011,
        cargoCenterY + spec.cargoHeight * 0.02,
        spec.cargoZ + spec.cargoLength * 0.06,
        trimMat,
      );
      if (spec.details.roofRack) {
        addBox(
          group,
          'roof-rack',
          spec.cargoWidth * 0.78,
          0.025,
          spec.cargoLength * 0.52,
          0,
          floorY + spec.cargoHeight + 0.02,
          spec.cargoZ - spec.cargoLength * 0.04,
          darkMat,
        );
      }
      break;
    }
    case 'box': {
      const cargoCenterY = floorY + spec.cargoHeight / 2;
      addBox(
        group,
        'cargo',
        spec.cargoWidth,
        spec.cargoHeight,
        spec.cargoLength,
        0,
        cargoCenterY,
        spec.cargoZ,
        boxMat,
      );
      addBox(
        group,
        'rear-doors',
        spec.cargoWidth * 0.78,
        spec.cargoHeight * 0.68,
        0.018,
        0,
        cargoCenterY,
        cargoRearZ - 0.01,
        trimMat,
      );
      addBox(
        group,
        'box-trim',
        spec.cargoWidth * 1.01,
        0.035,
        spec.cargoLength * 0.82,
        0,
        floorY + 0.045,
        spec.cargoZ,
        trimMat,
      );
      break;
    }
    case 'tipper': {
      const bedHeight = spec.cargoHeight * 0.7;
      const bedCenterY = floorY + bedHeight / 2;
      addBox(
        group,
        'cargo',
        spec.cargoWidth,
        bedHeight,
        spec.cargoLength,
        0,
        bedCenterY,
        spec.cargoZ,
        boxMat,
      );
      addBox(
        group,
        'tipper-bed-top',
        spec.cargoWidth * 0.78,
        0.022,
        spec.cargoLength * 0.82,
        0,
        floorY + bedHeight + 0.006,
        spec.cargoZ,
        darkMat,
      );
      addBox(
        group,
        'tailgate',
        spec.cargoWidth * 0.94,
        bedHeight * 0.82,
        0.03,
        0,
        floorY + bedHeight * 0.45,
        cargoRearZ - 0.015,
        trimMat,
      );
      const ribs = Math.max(0, spec.details.bedRibs ?? 0);
      for (let i = 0; i < ribs; i++) {
        const t = ribs === 1 ? 0 : -0.25 + (0.5 * i) / (ribs - 1);
        addBox(
          group,
          `bed-rib-${i}`,
          spec.cargoWidth * 1.03,
          0.028,
          0.045,
          0,
          floorY + bedHeight * 0.55,
          spec.cargoZ + spec.cargoLength * t,
          trimMat,
        );
      }
      break;
    }
    case 'tanker': {
      const radius = spec.details.tankRadius ?? spec.cargoWidth * 0.4;
      const tankY = floorY + radius + 0.02;
      const tank = new THREE.Mesh(createTankGeometry(radius, spec.cargoLength), boxMat);
      tank.name = 'cargo';
      tank.position.set(0, tankY, spec.cargoZ);
      group.add(tank);
      addBox(
        group,
        'tank-saddle',
        spec.cargoWidth * 0.72,
        0.07,
        spec.cargoLength * 0.62,
        0,
        floorY + 0.035,
        spec.cargoZ,
        darkMat,
      );
      addBox(
        group,
        'tank-hatch',
        radius * 0.6,
        0.04,
        radius * 0.7,
        0,
        tankY + radius + 0.01,
        spec.cargoZ + spec.cargoLength * 0.12,
        trimMat,
      );
      const bands = Math.max(0, spec.details.tankBands ?? 0);
      for (let i = 0; i < bands; i++) {
        const t = bands === 1 ? 0 : -0.32 + (0.64 * i) / (bands - 1);
        addTorusBand(
          group,
          `tank-band-${i}`,
          radius + 0.006,
          Math.max(0.01, radius * 0.08),
          tankY,
          spec.cargoZ + spec.cargoLength * t,
          trimMat,
        );
      }
      if (spec.details.hazardStripe) {
        addTorusBand(
          group,
          'tank-stripe',
          radius + 0.01,
          0.012,
          tankY,
          spec.cargoZ - spec.cargoLength * 0.08,
          trimMat,
        );
      }
      break;
    }
    case 'reefer': {
      const cargoCenterY = floorY + spec.cargoHeight / 2;
      addBox(
        group,
        'cargo',
        spec.cargoWidth,
        spec.cargoHeight,
        spec.cargoLength,
        0,
        cargoCenterY,
        spec.cargoZ,
        boxMat,
      );
      const unitWidth = spec.cargoWidth * 0.52;
      const unitHeight = spec.cargoHeight * 0.5;
      const unitY = floorY + spec.cargoHeight * 0.62;
      const unitZ = cargoFrontZ + 0.045;
      addBox(group, 'reefer-unit', unitWidth, unitHeight, 0.07, 0, unitY, unitZ, trimMat);
      addBox(
        group,
        'reefer-grille',
        spec.cargoWidth * 0.38,
        spec.cargoHeight * 0.24,
        0.015,
        0,
        unitY,
        unitZ + 0.043,
        darkMat,
      );
      const vents = Math.max(0, spec.details.reeferVents ?? 0);
      for (let i = 0; i < vents; i++) {
        const t = vents === 1 ? 0 : -0.14 + (0.28 * i) / (vents - 1);
        addBox(
          group,
          `reefer-vent-${i}`,
          spec.cargoWidth * 0.3,
          0.03,
          spec.cargoLength * 0.12,
          0,
          floorY + spec.cargoHeight + 0.02,
          spec.cargoZ + spec.cargoLength * t,
          trimMat,
        );
      }
      addBox(
        group,
        'rear-doors',
        spec.cargoWidth * 0.76,
        spec.cargoHeight * 0.66,
        0.018,
        0,
        cargoCenterY,
        cargoRearZ - 0.01,
        trimMat,
      );
      break;
    }
    case 'articulated': {
      const cargoCenterY = floorY + spec.cargoHeight / 2;
      addBox(
        group,
        'cargo',
        spec.cargoWidth,
        spec.cargoHeight,
        spec.cargoLength,
        0,
        cargoCenterY,
        spec.cargoZ,
        boxMat,
      );
      addBox(
        group,
        'trailer-frame',
        spec.cargoWidth * 0.74,
        0.07,
        spec.cargoLength * 0.94,
        0,
        floorY - 0.035,
        spec.cargoZ,
        darkMat,
      );
      const gap = cabRearZ - cargoFrontZ;
      const hitchLength = Math.max(0.06, gap + 0.04);
      addBox(
        group,
        'hitch',
        spec.cargoWidth * 0.4,
        0.06,
        hitchLength,
        0,
        floorY - 0.02,
        (cabRearZ + cargoFrontZ) / 2,
        darkMat,
      );
      addBox(
        group,
        'rear-doors',
        spec.cargoWidth * 0.78,
        spec.cargoHeight * 0.68,
        0.018,
        0,
        cargoCenterY,
        cargoRearZ - 0.01,
        trimMat,
      );
      const ribs = Math.max(0, spec.details.trailerRibs ?? 0);
      for (let i = 0; i < ribs; i++) {
        const t = ribs === 1 ? 0.12 : 0.24 - (0.42 * i) / (ribs - 1);
        addBox(
          group,
          `trailer-rib-${i}`,
          spec.cargoWidth * 1.02,
          0.04,
          0.035,
          0,
          floorY + spec.cargoHeight * (0.55 + t * 0.35),
          spec.cargoZ,
          trimMat,
        );
      }
      break;
    }
  }

  // Red help marker above the tallest part of the truck.
  group.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(group);
  const alert = new THREE.Mesh(new THREE.OctahedronGeometry(0.12), alertMat);
  alert.name = 'alert';
  alert.position.set(0, bounds.max.y + 0.16, 0);
  alert.visible = false;
  group.add(alert);

  group.userData = {
    modelId: spec.id,
    vehicleClass: spec.vehicleClass,
    era: spec.era,
    variant: spec.variant,
    wheelCount: truckModelWheelCount(spec),
  };
  return group;
}

// Free every geometry and material in a truck model group.
export function disposeTruckModel(group: THREE.Group): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.geometry) geometries.add(mesh.geometry);
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) if (entry) materials.add(entry);
    } else if (material) {
      materials.add(material);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  group.clear();
}

// Stage 1 truck model specs: 12 models across 5 classes and 3 eras.
export const STAGE1_TRUCK_MODEL_SPECS: Readonly<Record<string, TruckModelSpec>> = Object.freeze({
  small_truck: freezeTruckModelSpec({
    id: 'small_truck',
    vehicleClass: 'box',
    era: 1,
    variant: 'standard',
    wheelRadius: 0.085,
    wheelWidth: 0.1,
    frontAxleZ: 0.24,
    rearAxles: [-0.22],
    cabWidth: 0.4,
    cabHeight: 0.3,
    cabLength: 0.24,
    cabZ: 0.26,
    cargoWidth: 0.44,
    cargoHeight: 0.4,
    cargoLength: 0.48,
    cargoZ: -0.12,
    details: {},
  }),
  city_van: freezeTruckModelSpec({
    id: 'city_van',
    vehicleClass: 'van',
    era: 1,
    variant: 'standard',
    wheelRadius: 0.082,
    wheelWidth: 0.1,
    frontAxleZ: 0.25,
    rearAxles: [-0.25],
    cabWidth: 0.36,
    cabHeight: 0.28,
    cabLength: 0.22,
    cabZ: 0.29,
    cargoWidth: 0.38,
    cargoHeight: 0.36,
    cargoLength: 0.6,
    cargoZ: -0.08,
    details: {},
  }),
  mini_tipper: freezeTruckModelSpec({
    id: 'mini_tipper',
    vehicleClass: 'tipper',
    era: 1,
    variant: 'standard',
    wheelRadius: 0.085,
    wheelWidth: 0.1,
    frontAxleZ: 0.24,
    rearAxles: [-0.22],
    cabWidth: 0.38,
    cabHeight: 0.28,
    cabLength: 0.22,
    cabZ: 0.27,
    cargoWidth: 0.42,
    cargoHeight: 0.32,
    cargoLength: 0.46,
    cargoZ: -0.1,
    details: { bedRibs: 1 },
  }),
  farm_tanker: freezeTruckModelSpec({
    id: 'farm_tanker',
    vehicleClass: 'tanker',
    era: 1,
    variant: 'standard',
    wheelRadius: 0.082,
    wheelWidth: 0.1,
    frontAxleZ: 0.24,
    rearAxles: [-0.24],
    cabWidth: 0.36,
    cabHeight: 0.28,
    cabLength: 0.22,
    cabZ: 0.27,
    cargoWidth: 0.4,
    cargoHeight: 0.36,
    cargoLength: 0.5,
    cargoZ: -0.1,
    details: { tankRadius: 0.145, tankBands: 1 },
  }),
  ice_van: freezeTruckModelSpec({
    id: 'ice_van',
    vehicleClass: 'reefer',
    era: 1,
    variant: 'standard',
    wheelRadius: 0.085,
    wheelWidth: 0.1,
    frontAxleZ: 0.24,
    rearAxles: [-0.24],
    cabWidth: 0.38,
    cabHeight: 0.29,
    cabLength: 0.22,
    cabZ: 0.27,
    cargoWidth: 0.42,
    cargoHeight: 0.38,
    cargoLength: 0.5,
    cargoZ: -0.11,
    details: { reeferVents: 1 },
  }),
  courier_van: freezeTruckModelSpec({
    id: 'courier_van',
    vehicleClass: 'van',
    era: 2,
    variant: 'standard',
    wheelRadius: 0.086,
    wheelWidth: 0.1,
    frontAxleZ: 0.26,
    rearAxles: [-0.26],
    cabWidth: 0.38,
    cabHeight: 0.3,
    cabLength: 0.23,
    cabZ: 0.3,
    cargoWidth: 0.4,
    cargoHeight: 0.38,
    cargoLength: 0.64,
    cargoZ: -0.09,
    details: { roofRack: true },
  }),
  box_truck: freezeTruckModelSpec({
    id: 'box_truck',
    vehicleClass: 'box',
    era: 2,
    variant: 'standard',
    wheelRadius: 0.09,
    wheelWidth: 0.105,
    frontAxleZ: 0.27,
    rearAxles: [-0.25],
    cabWidth: 0.42,
    cabHeight: 0.32,
    cabLength: 0.24,
    cabZ: 0.29,
    cargoWidth: 0.46,
    cargoHeight: 0.44,
    cargoLength: 0.62,
    cargoZ: -0.14,
    details: {},
  }),
  quarry_tipper: freezeTruckModelSpec({
    id: 'quarry_tipper',
    vehicleClass: 'tipper',
    era: 2,
    variant: 'standard',
    wheelRadius: 0.092,
    wheelWidth: 0.105,
    frontAxleZ: 0.27,
    rearAxles: [-0.14, -0.38],
    cabWidth: 0.42,
    cabHeight: 0.33,
    cabLength: 0.24,
    cabZ: 0.3,
    cargoWidth: 0.46,
    cargoHeight: 0.38,
    cargoLength: 0.58,
    cargoZ: -0.18,
    details: { bedRibs: 1 },
  }),
  fuel_tanker: freezeTruckModelSpec({
    id: 'fuel_tanker',
    vehicleClass: 'tanker',
    era: 2,
    variant: 'standard',
    wheelRadius: 0.09,
    wheelWidth: 0.105,
    frontAxleZ: 0.28,
    rearAxles: [-0.26],
    cabWidth: 0.4,
    cabHeight: 0.32,
    cabLength: 0.23,
    cabZ: 0.3,
    cargoWidth: 0.44,
    cargoHeight: 0.4,
    cargoLength: 0.6,
    cargoZ: -0.14,
    details: { tankRadius: 0.165, tankBands: 2 },
  }),
  cold_reefer: freezeTruckModelSpec({
    id: 'cold_reefer',
    vehicleClass: 'reefer',
    era: 2,
    variant: 'standard',
    wheelRadius: 0.09,
    wheelWidth: 0.105,
    frontAxleZ: 0.27,
    rearAxles: [-0.26],
    cabWidth: 0.42,
    cabHeight: 0.32,
    cabLength: 0.24,
    cabZ: 0.29,
    cargoWidth: 0.46,
    cargoHeight: 0.46,
    cargoLength: 0.62,
    cargoZ: -0.14,
    details: { reeferVents: 1 },
  }),
  metro_van: freezeTruckModelSpec({
    id: 'metro_van',
    vehicleClass: 'van',
    era: 3,
    variant: 'standard',
    wheelRadius: 0.09,
    wheelWidth: 0.105,
    frontAxleZ: 0.28,
    rearAxles: [-0.28],
    cabWidth: 0.4,
    cabHeight: 0.32,
    cabLength: 0.24,
    cabZ: 0.32,
    cargoWidth: 0.44,
    cargoHeight: 0.42,
    cargoLength: 0.68,
    cargoZ: -0.08,
    details: { sideSkirts: true },
  }),
  freight_liner: freezeTruckModelSpec({
    id: 'freight_liner',
    vehicleClass: 'box',
    era: 3,
    variant: 'standard',
    wheelRadius: 0.095,
    wheelWidth: 0.11,
    frontAxleZ: 0.3,
    rearAxles: [-0.14, -0.42],
    cabWidth: 0.46,
    cabHeight: 0.36,
    cabLength: 0.26,
    cabZ: 0.34,
    cargoWidth: 0.5,
    cargoHeight: 0.5,
    cargoLength: 0.76,
    cargoZ: -0.2,
    details: { sideSkirts: true },
  }),
});

export function getStage1TruckModelSpec(id: string): TruckModelSpec {
  const spec = STAGE1_TRUCK_MODEL_SPECS[id];
  if (!spec) throw new Error(`Unknown Stage 1 truck model: ${id}`);
  return spec;
}

export function createStage1TruckModel(
  type: TruckVehicleType,
  colors: Partial<TruckModelColors> = {},
): THREE.Group {
  const spec = getStage1TruckModelSpec(type.id);
  return buildTruckModel(spec, {
    cabColor: colors.cabColor ?? type.cabColor,
    boxColor: colors.boxColor ?? type.boxColor,
  });
}
