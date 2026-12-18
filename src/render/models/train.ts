import * as THREE from 'three';
import { getCargoType } from '../../data/cargoTypes';
import { getVehicleLiveryColors, type CompanyLivery } from '../../data/vehicles/liveries';
import { RAIL_VEHICLE_TYPES } from '../../data/vehicles/railRoster';
import type {
  TrainClass,
  TrainLocoVehicleType,
  TrainWagonVehicleType,
} from '../../data/vehicles/types';
import type { VehicleState, VehicleUnit } from '../../sim/fleet/types';
import type { GameState, TileCoord } from '../../sim/types';
import { TILE_SIZE } from '../constants';
import { tileCenterX, tileCenterZ, tileTopY } from '../coords';
import { readCompanyLivery } from '../truck';

// VIS-021 parametric train models and rail train animation. Visual-only: reads vehicle
// type data, company livery, cargo state and the rail vehicle's path; never writes sim state.
//
// Trains use one parametric model per type, built from the VEH-015/VEH-016 type data:
// - Locomotives take their body dimensions from the train class (shunter, freight, heavy,
//   express) and their colors from the company livery primary plus the type secondary.
// - Wagons take their body shape from their role (open, van, flat, tank, reefer, mail) and
//   carry a live cargo fill mesh colored by the cargo type and sized by the load amount.
//
// Units are spaced along the vehicle path: the locomotive leads and every wagon trails by
// one consist spacing. Wheels spin with trip distance and wagons sway sideways while moving.
// Three LOD levels keep 100 trains cheap: near (full detail), mid (no wheels/details) and
// far (one or two boxes per unit), plus a hide distance for culling.

export type TrainLod = 0 | 1 | 2 | 3;

export const TRAIN_LOD_DISTANCES = Object.freeze({
  // Below this camera distance a train uses the full model.
  near: 26,
  // Below this distance a train uses the mid model; below hide it uses the far model.
  mid: 60,
  // At or beyond this distance a train is culled.
  hide: 140,
});

export const TRAIN_MODEL_STYLE = Object.freeze({
  wheelRadius: 0.1,
  wheelWidth: 0.075,
  unitSpacing: 0.92,
  railTopLift: 0.09,
  wheelColor: 0x22252a,
  chassisColor: 0x2d3138,
  roofColor: 0x3a3f47,
  glassColor: 0x9fd4e8,
  headlightColor: 0xfff3b0,
  cargoColorFallback: 0xb9a27a,
  swayAmplitude: 0.035,
  swaySpeed: 7,
  swayPhaseStep: 1.7,
  wheelSpinRate: 6,
});

export interface TrainLiveryColors {
  readonly primaryColor: number;
  readonly secondaryColor: number;
}

const RAIL_TYPES_BY_ID = new Map<string, TrainLocoVehicleType | TrainWagonVehicleType>();
for (const type of RAIL_VEHICLE_TYPES) RAIL_TYPES_BY_ID.set(type.id, type);

// Type data for a rail vehicle type ID, or null for unknown ids.
export function getRailType(typeId: string): TrainLocoVehicleType | TrainWagonVehicleType | null {
  return RAIL_TYPES_BY_ID.get(typeId) ?? null;
}

// LOD level for a camera distance in world units. Non-finite or negative distances are near.
export function getTrainLodForDistance(distance: number): TrainLod {
  if (typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0) return 0;
  if (distance < TRAIN_LOD_DISTANCES.near) return 0;
  if (distance < TRAIN_LOD_DISTANCES.mid) return 1;
  if (distance < TRAIN_LOD_DISTANCES.hide) return 2;
  return 3;
}

// Cargo fill fraction 0..1 and fill color for one train unit. Locomotives carry no cargo,
// so they always report a zero fill and a null color.
export function getTrainUnitCargo(
  unit: VehicleUnit | null | undefined,
  type: TrainLocoVehicleType | TrainWagonVehicleType | null,
): { readonly fill: number; readonly cargoColor: number | null; readonly cargoId: string | null } {
  if (!type || type.role !== 'wagon') return { fill: 0, cargoColor: null, cargoId: null };
  const cargo = unit?.cargo;
  if (!cargo || typeof cargo.typeId !== 'string' || !(cargo.amount > 0)) {
    return { fill: 0, cargoColor: null, cargoId: null };
  }
  const capacity = type.capacity > 0 ? type.capacity : 1;
  const fill = Math.max(0, Math.min(1, cargo.amount / capacity));
  let cargoColor: number | null = null;
  try {
    cargoColor = getCargoType(cargo.typeId).color;
  } catch {
    // Unknown cargo ids in a malformed save keep the fallback cargo fill color.
    cargoColor = null;
  }
  return { fill, cargoColor, cargoId: cargo.typeId };
}

function addBox(
  parent: THREE.Object3D,
  name: string,
  size: readonly [number, number, number],
  position: readonly [number, number, number],
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size[0], size[1], size[2]), material);
  mesh.name = name;
  mesh.position.set(position[0], position[1], position[2]);
  parent.add(mesh);
  return mesh;
}

interface TrainMaterials {
  readonly primary: THREE.MeshLambertMaterial;
  readonly secondary: THREE.MeshLambertMaterial;
  readonly dark: THREE.MeshLambertMaterial;
  readonly glass: THREE.MeshLambertMaterial;
  readonly headlight: THREE.MeshLambertMaterial;
}

function createTrainMaterials(colors: TrainLiveryColors): TrainMaterials {
  const style = TRAIN_MODEL_STYLE;
  return {
    primary: new THREE.MeshLambertMaterial({ color: colors.primaryColor }),
    secondary: new THREE.MeshLambertMaterial({ color: colors.secondaryColor }),
    dark: new THREE.MeshLambertMaterial({ color: style.chassisColor }),
    glass: new THREE.MeshLambertMaterial({ color: style.glassColor }),
    headlight: new THREE.MeshLambertMaterial({ color: style.headlightColor }),
  };
}

function addWheels(
  group: THREE.Group,
  width: number,
  axleZ: readonly number[],
  material: THREE.Material,
): void {
  const style = TRAIN_MODEL_STYLE;
  const radius = style.wheelRadius;
  const geometry = new THREE.CylinderGeometry(radius, radius, style.wheelWidth, 10);
  geometry.rotateZ(Math.PI / 2);
  let index = 0;
  for (const z of axleZ) {
    for (const side of [-1, 1]) {
      const wheel = new THREE.Mesh(geometry, material);
      wheel.name = `wheel-${index}`;
      wheel.position.set(side * (width / 2 + style.wheelWidth * 0.45), radius, z);
      wheel.userData = { wheel: true };
      group.add(wheel);
      index += 1;
    }
  }
}

const LOCO_DIMENSIONS: Readonly<
  Record<TrainClass, { readonly length: number; readonly width: number; readonly bodyHeight: number; readonly axleZ: readonly number[] }>
> = {
  shunter: { length: 0.62, width: 0.34, bodyHeight: 0.24, axleZ: [-0.18, 0.18] },
  freight: { length: 0.76, width: 0.38, bodyHeight: 0.28, axleZ: [-0.24, 0.24] },
  heavy: { length: 0.84, width: 0.4, bodyHeight: 0.3, axleZ: [-0.28, 0.28] },
  express: { length: 0.88, width: 0.34, bodyHeight: 0.24, axleZ: [-0.28, 0.28] },
};

// Parametric locomotive model. Front points along local +Z. Full detail at LOD 0 carries
// chassis, body, cab, roof, glass, headlight, bumper and four wheels; LOD 1 drops wheels
// and small trim; LOD 2 is chassis plus body and cab boxes.
export function createTrainLocoModel(
  type: TrainLocoVehicleType,
  colors: TrainLiveryColors,
  lod: TrainLod = 0,
): THREE.Group {
  const dims = LOCO_DIMENSIONS[type.vehicleClass] ?? LOCO_DIMENSIONS.freight;
  const materials = createTrainMaterials(colors);
  const group = new THREE.Group();
  group.name = 'loco-model';
  group.userData = {
    typeId: type.id,
    role: 'loco',
    vehicleClass: type.vehicleClass,
    lod,
    primaryColor: colors.primaryColor,
    secondaryColor: colors.secondaryColor,
  };
  const { length, width, bodyHeight } = dims;
  const detail = lod === 0;
  const mid = lod === 1;

  addBox(group, 'loco-chassis', [width * 0.98, 0.08, length], [0, 0.1, 0], materials.dark);

  if (lod >= 2) {
    addBox(group, 'loco-body', [width, bodyHeight, length * 0.82], [0, 0.14 + bodyHeight / 2, 0], materials.primary);
    addBox(group, 'loco-cab', [width * 0.86, bodyHeight, 0.18], [0, 0.14 + bodyHeight / 2, length * 0.22], materials.primary);
    return group;
  }

  const cabLength = type.vehicleClass === 'express' ? 0.22 : 0.24;
  const cabZ = type.vehicleClass === 'express' ? -length * 0.04 : length * 0.22;
  addBox(group, 'loco-body', [width * 0.92, bodyHeight, length * 0.78], [0, 0.14 + bodyHeight / 2, -length * 0.06], materials.primary);
  addBox(group, 'loco-cab', [width * 0.86, bodyHeight * 1.12, cabLength], [0, 0.14 + (bodyHeight * 1.12) / 2, cabZ], materials.primary);
  addBox(
    group,
    'loco-roof',
    [width * 0.8, 0.045, cabLength * 0.92],
    [0, 0.14 + bodyHeight * 1.12 + 0.02, cabZ],
    materials.secondary,
  );

  if (detail) {
    addBox(
      group,
      'loco-glass',
      [width * 0.68, 0.09, 0.035],
      [0, 0.14 + bodyHeight * 0.82, cabZ + cabLength / 2 + 0.005],
      materials.glass,
    );
    addBox(
      group,
      'loco-headlight',
      [0.09, 0.06, 0.035],
      [0, 0.14 + bodyHeight * 0.42, length / 2 + 0.005],
      materials.headlight,
    );
    addBox(group, 'loco-bumper', [width * 0.96, 0.07, 0.05], [0, 0.13, length / 2], materials.dark);
    addBox(group, 'loco-trim', [width * 0.94, 0.05, length * 0.72], [0, 0.14 + bodyHeight * 0.45, -length * 0.06], materials.secondary);
  } else if (mid) {
    addBox(group, 'loco-headlight', [0.09, 0.06, 0.035], [0, 0.14 + bodyHeight * 0.42, length / 2 + 0.005], materials.headlight);
  }

  if (detail) addWheels(group, width, dims.axleZ, materials.dark);
  return group;
}

export interface TrainWagonModelOptions {
  // Cargo fill fraction 0..1. Default 0 (empty).
  readonly fill?: number;
  // Cargo fill color, or null for the style fallback.
  readonly cargoColor?: number | null;
  readonly lod?: TrainLod;
}

// Parametric wagon model. Front points along local +Z. Every wagon carries a cargo-fill
// mesh sized by the fill fraction and colored by the cargo type (open and flat wagons fill
// as a rising block, closed and tank wagons show a rising side band).
export function createTrainWagonModel(
  type: TrainWagonVehicleType,
  colors: TrainLiveryColors,
  options: TrainWagonModelOptions = {},
): THREE.Group {
  const style = TRAIN_MODEL_STYLE;
  const lod: TrainLod = options.lod ?? 0;
  const fill = typeof options.fill === 'number' && Number.isFinite(options.fill)
    ? Math.max(0, Math.min(1, options.fill))
    : 0;
  const cargoColor = options.cargoColor ?? style.cargoColorFallback;
  const materials = createTrainMaterials(colors);
  const cargoMaterial = new THREE.MeshLambertMaterial({ color: cargoColor });
  const group = new THREE.Group();
  group.name = 'wagon-model';
  group.userData = {
    typeId: type.id,
    role: 'wagon',
    wagonTypeId: type.id,
    lod,
    primaryColor: colors.primaryColor,
    secondaryColor: colors.secondaryColor,
    fill,
  };
  const width = 0.36;
  const length = 0.7;

  if (lod >= 2) {
    addBox(group, 'wagon-chassis', [width * 0.96, 0.34, length * 0.96], [0, 0.28, 0], materials.primary);
    return group;
  }

  addBox(group, 'wagon-chassis', [width * 0.95, 0.07, length], [0, 0.09, 0], materials.dark);

  const addCargoFill = (
    size: readonly [number, number, number],
    x: number,
    z: number,
    baseY: number,
    maxHeight: number,
  ): void => {
    if (lod >= 2) return;
    const height = maxHeight * fill;
    const geometry = new THREE.BoxGeometry(size[0], 1, size[2]);
    const mesh = new THREE.Mesh(geometry, cargoMaterial);
    mesh.name = 'cargo-fill';
    mesh.scale.set(1, Math.max(height, 0.0001), 1);
    mesh.position.set(x, baseY + height / 2, z);
    mesh.visible = fill > 0;
    mesh.userData = { baseY, maxHeight, cargoFill: true };
    group.add(mesh);
  };

  switch (type.id) {
    case 'open_wagon': {
      addBox(group, 'wagon-body', [width, 0.16, 0.62], [0, 0.22, 0], materials.primary);
      addBox(group, 'wagon-trim', [width * 1.02, 0.035, 0.64], [0, 0.31, 0], materials.secondary);
      addCargoFill([width * 0.82, 1, 0.52], 0, 0, 0.31, 0.26);
      break;
    }
    case 'flat_wagon': {
      addBox(group, 'wagon-body', [width, 0.07, length * 0.94], [0, 0.16, 0], materials.primary);
      addBox(group, 'wagon-trim', [width * 1.02, 0.025, length * 0.97], [0, 0.2, 0], materials.secondary);
      addCargoFill([width * 0.72, 1, 0.48], 0, 0, 0.21, 0.3);
      break;
    }
    case 'tank_wagon': {
      const tankGeometry = new THREE.CylinderGeometry(0.16, 0.16, 0.56, 12);
      tankGeometry.rotateX(Math.PI / 2);
      const tank = new THREE.Mesh(tankGeometry, materials.primary);
      tank.name = 'wagon-body';
      tank.position.set(0, 0.36, 0);
      group.add(tank);
      addBox(group, 'wagon-trim', [width * 0.82, 0.05, 0.42], [0, 0.4, 0], materials.secondary);
      if (lod === 0) {
        addBox(group, 'wagon-trim', [0.2, 0.05, 0.1], [0, 0.54, 0], materials.secondary);
      }
      addCargoFill([0.03, 1, 0.34], width / 2 + 0.045, 0, 0.25, 0.24);
      addCargoFill([0.03, 1, 0.34], -(width / 2 + 0.045), 0, 0.25, 0.24);
      break;
    }
    case 'van_wagon':
    case 'reefer_wagon':
    case 'mail_wagon': {
      const bodyHeight = type.id === 'reefer_wagon' ? 0.36 : 0.34;
      addBox(group, 'wagon-body', [width, bodyHeight, 0.62], [0, 0.14 + bodyHeight / 2, 0], materials.primary);
      addBox(group, 'wagon-roof', [width * 1.02, 0.05, 0.64], [0, 0.14 + bodyHeight + 0.025, 0], materials.secondary);
      if (lod === 0) {
        if (type.id === 'reefer_wagon') {
          addBox(group, 'wagon-trim', [width * 0.5, 0.08, 0.2], [0, 0.14 + bodyHeight + 0.09, 0.14], materials.secondary);
        } else if (type.id === 'mail_wagon') {
          addBox(group, 'wagon-trim', [width * 1.01, 0.06, 0.62], [0, 0.38, 0], materials.secondary);
        } else {
          addBox(group, 'wagon-trim', [0.02, 0.24, 0.26], [width / 2 + 0.012, 0.3, 0], materials.secondary);
          addBox(group, 'wagon-trim', [0.02, 0.24, 0.26], [-(width / 2 + 0.012), 0.3, 0], materials.secondary);
        }
      }
      addCargoFill([0.03, 1, 0.4], -(width / 2 + 0.03), 0, 0.18, 0.26);
      break;
    }
    default: {
      addBox(group, 'wagon-body', [width, 0.3, 0.62], [0, 0.29, 0], materials.primary);
      addBox(group, 'wagon-roof', [width * 1.02, 0.05, 0.64], [0, 0.465, 0], materials.secondary);
      addCargoFill([0.03, 1, 0.36], -(width / 2 + 0.03), 0, 0.18, 0.22);
      break;
    }
  }

  if (lod === 0) addWheels(group, width, [-0.22, 0.22], materials.dark);
  return group;
}

function liveryColorsForType(
  livery: CompanyLivery,
  type: TrainLocoVehicleType | TrainWagonVehicleType,
): TrainLiveryColors {
  const colors = getVehicleLiveryColors(livery, type);
  return { primaryColor: colors.primaryColor, secondaryColor: colors.secondaryColor };
}

// Build one rail vehicle model from its VehicleUnit list: the lead locomotive followed by
// one wagon model per wagon unit, lined up behind it along local -Z. Units with unknown
// type ids are skipped.
export function createTrainModel(
  vehicle: VehicleState,
  livery: CompanyLivery,
  options: { readonly lod?: TrainLod } = {},
): THREE.Group {
  const lod: TrainLod = options.lod ?? 0;
  const root = new THREE.Group();
  root.name = `train-${vehicle.id}`;
  root.userData = { vehicleId: vehicle.id, lod, unitCount: 0 };
  if (!vehicle || vehicle.transport !== 'train' || !Array.isArray(vehicle.units)) return root;

  let slot = 0;
  for (const unit of vehicle.units) {
    const type = unit && typeof unit.typeId === 'string' ? getRailType(unit.typeId) : null;
    if (!type) continue;
    const colors = liveryColorsForType(livery, type);
    let model: THREE.Group;
    if (type.role === 'loco') {
      model = createTrainLocoModel(type, colors, lod);
    } else {
      const cargo = getTrainUnitCargo(unit, type);
      model = createTrainWagonModel(type, colors, {
        fill: cargo.fill,
        cargoColor: cargo.cargoColor,
        lod,
      });
    }
    const unitGroup = new THREE.Group();
    unitGroup.name = `train-unit-${slot}`;
    unitGroup.position.set(0, 0, -slot * TRAIN_MODEL_STYLE.unitSpacing);
    unitGroup.userData = {
      unitIndex: slot,
      typeId: type.id,
      role: type.role,
      lod,
    };
    unitGroup.add(model);
    root.add(unitGroup);
    slot += 1;
  }
  root.userData.unitCount = slot;
  return root;
}

// Update the cargo fill meshes of an existing train model from the vehicle unit state.
// Locomotives carry no cargo and have no cargo mesh.
export function applyTrainCargo(model: THREE.Group | null | undefined, vehicle: VehicleState): void {
  if (!model || !vehicle || !Array.isArray(vehicle.units)) return;
  let slot = 0;
  for (const unit of vehicle.units) {
    const type = getRailType(unit.typeId);
    if (!type) continue;
    const unitGroup = model.getObjectByName(`train-unit-${slot}`);
    slot += 1;
    if (!unitGroup || type.role !== 'wagon') continue;
    const cargo = getTrainUnitCargo(unit, type);
    const fillMeshes: THREE.Mesh[] = [];
    unitGroup.traverse((object) => {
      if (object.name === 'cargo-fill') fillMeshes.push(object as THREE.Mesh);
    });
    for (const mesh of fillMeshes) {
      const material = mesh.material as THREE.MeshLambertMaterial;
      const color = cargo.cargoColor ?? TRAIN_MODEL_STYLE.cargoColorFallback;
      if (material.color.getHex() !== color) material.color.setHex(color);
      const maxHeight = typeof mesh.userData.maxHeight === 'number' ? mesh.userData.maxHeight : 0.24;
      const baseY = typeof mesh.userData.baseY === 'number' ? mesh.userData.baseY : 0.2;
      const height = maxHeight * cargo.fill;
      mesh.scale.y = Math.max(height, 0.0001);
      mesh.position.y = baseY + height / 2;
      mesh.visible = cargo.fill > 0;
    }
  }
}

export interface TrainCameraPoint {
  readonly x: number;
  readonly y?: number;
  readonly z: number;
}

export interface TrainUnitPose {
  readonly unitIndex: number;
  readonly typeId: string;
  readonly worldX: number;
  readonly worldY: number;
  readonly worldZ: number;
  readonly yaw: number;
  readonly moving: boolean;
  readonly swayPhase: number;
}

export interface TrainVehiclePose {
  readonly vehicleId: number;
  readonly moving: boolean;
  readonly units: readonly TrainUnitPose[];
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isTileCoord(value: unknown): value is TileCoord {
  return (
    !!value &&
    typeof value === 'object' &&
    Number.isInteger((value as TileCoord).x) &&
    Number.isInteger((value as TileCoord).y)
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function tileKey(x: number, y: number): string {
  return `${x},${y}`;
}

type TrainStateView = Pick<GameState, 'mapSize' | 'heights' | 'rail'>;

function readRailHeights(state: TrainStateView): Map<string, number> {
  const map = new Map<string, number>();
  const tiles = state.rail?.tiles;
  if (!Array.isArray(tiles)) return map;
  for (const tile of tiles) {
    if (!tile || !Number.isInteger(tile.x) || !Number.isInteger(tile.y)) continue;
    if (!isFiniteNumber(tile.height)) continue;
    map.set(tileKey(tile.x, tile.y), Math.max(0, tile.height));
  }
  return map;
}

function groundHeightAt(
  state: TrainStateView,
  railHeights: Map<string, number>,
  tile: TileCoord,
): number {
  const fromRail = railHeights.get(tileKey(tile.x, tile.y));
  if (fromRail !== undefined) return fromRail;
  const size = state.mapSize;
  const index = tile.y * size + tile.x;
  const h = state.heights && tile.x >= 0 && tile.y >= 0 && tile.x < size && tile.y < size
    ? state.heights[index]
    : undefined;
  return isFiniteNumber(h) ? Math.max(0, h) : 0;
}

// World pose of every unit of one train. The locomotive sits at the vehicle's current path
// position and every wagon follows along the same path by one consist spacing. A stopped
// train lines its units up behind the last direction. Returns null for invalid state or
// tiles outside the map.
export function readTrainVehiclePose(
  vehicle: VehicleState,
  state: TrainStateView,
): TrainVehiclePose | null {
  if (!vehicle || !isTileCoord(vehicle.tile)) return null;
  const size = state.mapSize;
  if (!Number.isInteger(size) || size < 1) return null;
  const inBounds = (tile: TileCoord): boolean =>
    Number.isInteger(tile.x) &&
    Number.isInteger(tile.y) &&
    tile.x >= 0 &&
    tile.y >= 0 &&
    tile.x < size &&
    tile.y < size;
  const railHeights = readRailHeights(state);
  const units = Array.isArray(vehicle.units) && vehicle.units.length > 0
    ? vehicle.units
    : [{ typeId: vehicle.typeId }];
  const moving = vehicle.status === 'driving';
  const spacing = TRAIN_MODEL_STYLE.unitSpacing;
  const lift = TRAIN_MODEL_STYLE.railTopLift;

  // Valid driving path: at least two valid in-bounds tiles.
  const rawPath = moving && Array.isArray(vehicle.path) ? vehicle.path : [];
  const path: TileCoord[] = [];
  for (const tile of rawPath) {
    if (!isTileCoord(tile) || !inBounds(tile)) break;
    path.push({ x: tile.x, y: tile.y });
  }
  const canFollow = path.length >= 2 && Number.isInteger(vehicle.pathIndex);
  if (!inBounds(vehicle.tile)) return null;

  if (!canFollow) {
    const dx = isFiniteNumber(vehicle.lastDir?.dx) ? vehicle.lastDir.dx : 0;
    const dy = isFiniteNumber(vehicle.lastDir?.dy) ? vehicle.lastDir.dy : 0;
    const yaw = dx !== 0 || dy !== 0 ? Math.atan2(dx, dy) : 0;
    const baseY = tileTopY(groundHeightAt(state, railHeights, vehicle.tile)) + lift;
    const poses: TrainUnitPose[] = [];
    for (let i = 0; i < units.length; i++) {
      const back = i * spacing;
      const tileX = vehicle.tile.x - dx * back;
      const tileY = vehicle.tile.y - dy * back;
      poses.push(
        Object.freeze({
          unitIndex: i,
          typeId: units[i]!.typeId,
          worldX: tileCenterX(tileX, size),
          worldY: baseY,
          worldZ: tileCenterZ(tileY, size),
          yaw,
          moving: false,
          swayPhase: i * TRAIN_MODEL_STYLE.swayPhaseStep,
        }),
      );
    }
    return Object.freeze({ vehicleId: vehicle.id, moving: false, units: Object.freeze(poses) });
  }

  // Cumulative tile distance along the path.
  const cumulative: number[] = [0];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    cumulative.push(cumulative[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const total = cumulative[cumulative.length - 1]!;
  const pathIndex = clamp(Math.floor(vehicle.pathIndex), 0, path.length - 2);
  const progress = clamp(isFiniteNumber(vehicle.progress) ? vehicle.progress : 0, 0, 1);
  const segmentLength = cumulative[pathIndex + 1]! - cumulative[pathIndex]!;
  const leadDistance = cumulative[pathIndex]! + progress * segmentLength;

  interface Sample {
    readonly tileX: number;
    readonly tileY: number;
    readonly height: number;
    readonly dirX: number;
    readonly dirY: number;
  }
  const sampleAt = (distance: number): Sample => {
    const first = path[0]!;
    const second = path[1]!;
    if (distance <= 0) {
      const seg = cumulative[1]! - cumulative[0]! || 1;
      const dirX = (second.x - first.x) / seg;
      const dirY = (second.y - first.y) / seg;
      return {
        tileX: first.x + dirX * distance,
        tileY: first.y + dirY * distance,
        height: groundHeightAt(state, railHeights, first),
        dirX,
        dirY,
      };
    }
    if (distance >= total) {
      const last = path[path.length - 1]!;
      const prev = path[path.length - 2]!;
      const seg = cumulative[path.length - 1]! - cumulative[path.length - 2]! || 1;
      const dirX = (last.x - prev.x) / seg;
      const dirY = (last.y - prev.y) / seg;
      const extra = distance - total;
      return {
        tileX: last.x + dirX * extra,
        tileY: last.y + dirY * extra,
        height: groundHeightAt(state, railHeights, last),
        dirX,
        dirY,
      };
    }
    let k = 0;
    for (let i = 0; i < path.length - 1; i++) {
      if (distance >= cumulative[i]! && distance <= cumulative[i + 1]!) {
        k = i;
        break;
      }
    }
    const a = path[k]!;
    const b = path[k + 1]!;
    const segLength = cumulative[k + 1]! - cumulative[k]! || 1;
    const t = (distance - cumulative[k]!) / segLength;
    const dirX = (b.x - a.x) / segLength;
    const dirY = (b.y - a.y) / segLength;
    const ha = groundHeightAt(state, railHeights, a);
    const hb = groundHeightAt(state, railHeights, b);
    return {
      tileX: a.x + (b.x - a.x) * t,
      tileY: a.y + (b.y - a.y) * t,
      height: ha + (hb - ha) * t,
      dirX,
      dirY,
    };
  };

  const poses: TrainUnitPose[] = [];
  for (let i = 0; i < units.length; i++) {
    const sample = sampleAt(leadDistance - i * spacing);
    const yaw = sample.dirX !== 0 || sample.dirY !== 0 ? Math.atan2(sample.dirX, sample.dirY) : 0;
    poses.push(
      Object.freeze({
        unitIndex: i,
        typeId: units[i]!.typeId,
        worldX: tileCenterX(sample.tileX, size),
        worldY: tileTopY(sample.height) + lift,
        worldZ: tileCenterZ(sample.tileY, size),
        yaw,
        moving: true,
        swayPhase: i * TRAIN_MODEL_STYLE.swayPhaseStep,
      }),
    );
  }
  return Object.freeze({ vehicleId: vehicle.id, moving: true, units: Object.freeze(poses) });
}

// Wagon side sway angle at a time and unit phase. Stopped trains do not sway.
export function sampleTrainSway(elapsed: number, unitIndex: number, moving: boolean): number {
  if (!moving) return 0;
  const style = TRAIN_MODEL_STYLE;
  const time = isFiniteNumber(elapsed) ? elapsed : 0;
  return Math.sin(time * style.swaySpeed + unitIndex * style.swayPhaseStep) * style.swayAmplitude;
}

function disposeGroup(group: THREE.Object3D | null | undefined): void {
  if (!group) return;
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    geometries.add(mesh.geometry);
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) if (entry) materials.add(entry);
    } else if (material) {
      materials.add(material);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}

interface TrainUnitRuntime {
  readonly root: THREE.Group;
  readonly wheels: THREE.Object3D[];
  readonly typeId: string;
}

interface TrainEntry {
  readonly group: THREE.Group;
  readonly units: TrainUnitRuntime[];
  visualKey: string;
  lod: TrainLod;
  moving: boolean;
  wheelSpin: number;
  cargoKey: string;
}

function cameraDistance(pose: TrainVehiclePose, camera: TrainCameraPoint | THREE.Vector3 | null | undefined): number {
  if (!camera) return 0;
  const lead = pose.units[0];
  if (!lead) return 0;
  const cx = camera.x;
  const cy = isFiniteNumber(camera.y) ? camera.y : 0;
  const cz = camera.z;
  if (!isFiniteNumber(cx) || !isFiniteNumber(cz)) return 0;
  return Math.hypot(lead.worldX - cx, lead.worldY - cy, lead.worldZ - cz);
}

function cargoKeyOf(vehicle: VehicleState): string {
  if (!Array.isArray(vehicle.units)) return '';
  return vehicle.units
    .map((unit) => (unit?.cargo ? `${unit.cargo.typeId}:${unit.cargo.amount}` : '-'))
    .join('|');
}

// Live rail train layer. sync() builds one model per train vehicle, picks its LOD from the
// camera distance, places every unit along the rail path and updates cargo fills. advance()
// animates wheel spin and wagon sway for moving trains.
export class TrainLayer {
  readonly group = new THREE.Group();
  private readonly entries = new Map<number, TrainEntry>();
  private elapsed = 0;

  constructor() {
    this.group.name = 'rail-trains';
  }

  get trainCount(): number {
    return this.entries.size;
  }

  get elapsedTime(): number {
    return this.elapsed;
  }

  getRenderedUnitCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) count += entry.units.length;
    return count;
  }

  getTrainObject(vehicleId: number): THREE.Group | undefined {
    return this.entries.get(vehicleId)?.group;
  }

  getTrainLod(vehicleId: number): TrainLod | null {
    return this.entries.get(vehicleId)?.lod ?? null;
  }

  getLodCounts(): { near: number; mid: number; far: number; hidden: number } {
    const counts = { near: 0, mid: 0, far: 0, hidden: 0 };
    for (const entry of this.entries.values()) {
      if (entry.lod === 0) counts.near += 1;
      else if (entry.lod === 1) counts.mid += 1;
      else if (entry.lod === 2) counts.far += 1;
      else counts.hidden += 1;
    }
    return counts;
  }

  getWheelSpin(vehicleId: number): number | null {
    return this.entries.get(vehicleId)?.wheelSpin ?? null;
  }

  private clearEntry(entry: TrainEntry): void {
    this.group.remove(entry.group);
    disposeGroup(entry.group);
  }

  private createEntry(vehicle: VehicleState, livery: CompanyLivery, lod: TrainLod, visualKey: string): TrainEntry {
    const group = createTrainModel(vehicle, livery, { lod });
    const units: TrainUnitRuntime[] = [];
    const unitCount = typeof group.userData.unitCount === 'number' ? group.userData.unitCount : 0;
    for (let i = 0; i < unitCount; i++) {
      const root = group.getObjectByName(`train-unit-${i}`);
      if (!root) continue;
      const wheels: THREE.Object3D[] = [];
      root.traverse((object) => {
        if (object.userData && object.userData.wheel === true) wheels.push(object);
      });
      units.push({ root: root as THREE.Group, wheels, typeId: String(root.userData.typeId ?? '') });
    }
    this.group.add(group);
    return {
      group,
      units,
      visualKey,
      lod,
      moving: false,
      wheelSpin: 0,
      cargoKey: '',
    };
  }

  private applyWheels(entry: TrainEntry): void {
    for (const unit of entry.units) {
      for (const wheel of unit.wheels) wheel.rotation.x = entry.wheelSpin;
    }
  }

  private applySway(entry: TrainEntry): void {
    for (let i = 0; i < entry.units.length; i++) {
      const unit = entry.units[i]!;
      unit.root.rotation.z = sampleTrainSway(this.elapsed, i, entry.moving);
    }
  }

  // Sync with the sim state. Returns true when any train model was added, rebuilt or
  // removed. camera selects the LOD; without a camera every train uses the near model.
  sync(
    state: GameState | null | undefined,
    camera?: TrainCameraPoint | THREE.Vector3 | null,
    livery?: CompanyLivery,
  ): boolean {
    if (!state || !Number.isInteger(state.mapSize) || state.mapSize < 1) {
      return this.removeMissing(new Set());
    }
    const vehicles = Array.isArray(state.vehicles) ? state.vehicles : [];
    const companyLivery = livery ?? readCompanyLivery(state);
    const seen = new Set<number>();
    let changed = false;

    for (const vehicle of vehicles) {
      if (!vehicle || !Number.isInteger(vehicle.id) || vehicle.transport !== 'train') continue;
      if (!Array.isArray(vehicle.units) || vehicle.units.length === 0) continue;
      const pose = readTrainVehiclePose(vehicle, state);
      if (!pose || pose.units.length === 0) continue;
      const distance = cameraDistance(pose, camera);
      const lod = getTrainLodForDistance(distance);
      // Hidden by distance: skip it so any old model is removed below.
      if (lod === 3) continue;
      seen.add(vehicle.id);

      const typeKey = vehicle.units.map((unit) => unit.typeId).join('>');
      const visualKey = `${typeKey}|${companyLivery.primaryColor}|${companyLivery.secondaryColor}|${companyLivery.pattern}|${lod}`;
      let entry = this.entries.get(vehicle.id);
      if (entry && entry.visualKey !== visualKey) {
        this.clearEntry(entry);
        this.entries.delete(vehicle.id);
        entry = undefined;
        changed = true;
      }
      if (!entry) {
        entry = this.createEntry(vehicle, companyLivery, lod, visualKey);
        this.entries.set(vehicle.id, entry);
        changed = true;
      }

      entry.moving = pose.moving;
      entry.group.position.set(0, 0, 0);
      entry.group.rotation.set(0, 0, 0);
      for (const runtime of entry.units) {
        const unitPose = pose.units[Number(runtime.root.userData.unitIndex ?? 0)];
        if (!unitPose) continue;
        runtime.root.position.set(unitPose.worldX, unitPose.worldY, unitPose.worldZ);
        runtime.root.rotation.y = unitPose.yaw;
      }
      entry.wheelSpin =
        (isFiniteNumber(vehicle.tripDistance) ? vehicle.tripDistance : 0) *
        (TILE_SIZE / TRAIN_MODEL_STYLE.wheelRadius);
      this.applyWheels(entry);
      this.applySway(entry);

      const cargoKey = cargoKeyOf(vehicle);
      if (cargoKey !== entry.cargoKey) {
        applyTrainCargo(entry.group, vehicle);
        entry.cargoKey = cargoKey;
      }
    }

    if (this.removeMissing(seen)) changed = true;
    return changed;
  }

  private removeMissing(seen: Set<number>): boolean {
    let changed = false;
    for (const [id, entry] of [...this.entries]) {
      if (seen.has(id)) continue;
      this.clearEntry(entry);
      this.entries.delete(id);
      changed = true;
    }
    return changed;
  }

  // Advance the animation clock. Moving trains spin wheels and sway on their bogies.
  advance(dt: number): void {
    if (!isFiniteNumber(dt) || dt <= 0) return;
    this.elapsed += dt;
    for (const entry of this.entries.values()) {
      if (entry.moving) {
        entry.wheelSpin += dt * TRAIN_MODEL_STYLE.wheelSpinRate;
      }
      this.applyWheels(entry);
      this.applySway(entry);
    }
  }

  // Remove and free every train model and detach the layer from its parent.
  dispose(): void {
    for (const entry of this.entries.values()) this.clearEntry(entry);
    this.entries.clear();
    this.group.clear();
    this.group.removeFromParent();
  }
}
