import * as THREE from 'three';
import { getCargoType } from '../../data/cargoTypes';
import {
  createCompanyLivery,
  getVehicleLiveryColors,
  validateCompanyLivery,
  type CompanyLivery,
  type LiveryPattern,
} from '../../data/vehicles/liveries';
import { SHIP_VEHICLE_TYPES } from '../../data/vehicles/ships';
import type { BoatVehicleType } from '../../data/vehicles/types';
import type { VehicleState } from '../../sim/fleet/types';
import type { GameState, TileCoord } from '../../sim/types';
import { findWaterPath } from '../../sim/water/path';
import { WATER_LEVEL } from '../constants';
import { tileCenterX, tileCenterZ } from '../coords';

// VIS-022 parametric ship models with company livery, cargo fill and a simple wake.
// Ships animate along water paths from VehicleState.path and turn toward travel direction.
// The renderer reads sim state only; it never changes vehicles, docks or water depth.

export const SHIP_LOD_HIGH_DISTANCE = 28;
export const SHIP_MAX_HIGH_DETAIL = 24;
export const SHIP_WAKE_OPACITY = 0.55;

export type ShipClassName = 'barge' | 'coaster' | 'tanker' | 'container';
export type ShipLod = 'high' | 'low';

export interface ShipDimensions {
  readonly length: number;
  readonly width: number;
  readonly hullHeight: number;
}

export const SHIP_CLASS_DIMENSIONS: Readonly<Record<ShipClassName, ShipDimensions>> = Object.freeze({
  barge: Object.freeze({ length: 0.74, width: 0.35, hullHeight: 0.17 }),
  coaster: Object.freeze({ length: 0.92, width: 0.4, hullHeight: 0.2 }),
  tanker: Object.freeze({ length: 1.06, width: 0.43, hullHeight: 0.22 }),
  container: Object.freeze({ length: 1.16, width: 0.47, hullHeight: 0.24 }),
});

export interface ShipColors {
  readonly hullColor: number;
  readonly deckColor: number;
  readonly cabinColor: number;
  readonly accentColor: number;
  readonly pattern: LiveryPattern;
  readonly colorBlindSafe: boolean;
}

export interface ShipModelOptions {
  readonly livery?: CompanyLivery | null;
  readonly cargoFill?: number;
  readonly cargoColor?: number | null;
  readonly lod?: ShipLod;
  readonly withWake?: boolean;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function inBounds(size: number, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < size && y < size;
}

function clamp01(value: number): number {
  if (!isFiniteNumber(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function getShipColors(
  type: BoatVehicleType,
  livery?: CompanyLivery | null,
): ShipColors {
  const valid = livery ? validateCompanyLivery(livery) : null;
  if (valid) {
    const colors = getVehicleLiveryColors(valid, type);
    return {
      hullColor: colors.primaryColor,
      deckColor: type.primaryColor,
      cabinColor: colors.primaryColor,
      accentColor: colors.secondaryColor,
      pattern: colors.pattern,
      colorBlindSafe: valid.colorBlindSafe,
    };
  }
  return {
    hullColor: type.primaryColor,
    deckColor: type.primaryColor,
    cabinColor: type.secondaryColor,
    accentColor: type.secondaryColor,
    pattern: 'solid',
    colorBlindSafe: false,
  };
}

export function shipDimensionsFor(type: BoatVehicleType): ShipDimensions {
  const key = type.vehicleClass as ShipClassName;
  return SHIP_CLASS_DIMENSIONS[key] ?? SHIP_CLASS_DIMENSIONS.coaster;
}

function addBox(
  parent: THREE.Object3D,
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

function addCylinder(
  parent: THREE.Object3D,
  name: string,
  radiusTop: number,
  radiusBottom: number,
  height: number,
  radialSegments: number,
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radiusTop, radiusBottom, height, radialSegments),
    material,
  );
  mesh.name = name;
  parent.add(mesh);
  return mesh;
}

function buildSuperstructure(
  group: THREE.Group,
  type: BoatVehicleType,
  dims: ShipDimensions,
  colors: ShipColors,
  lod: ShipLod,
): void {
  const anchor = new THREE.Group();
  anchor.name = 'superstructure';
  const cabinMat = new THREE.MeshLambertMaterial({ color: colors.cabinColor });
  const accentMat = new THREE.MeshLambertMaterial({ color: colors.accentColor });
  const darkMat = new THREE.MeshLambertMaterial({ color: 0x2a2d31 });
  const glassMat = new THREE.MeshLambertMaterial({ color: 0x9fd4e8 });
  const era = Math.max(1, Math.min(4, type.era));
  const deckY = dims.hullHeight;
  const cabinLength = type.vehicleClass === 'barge' ? 0.24 : 0.2;
  const cabinWidth = dims.width * 0.58;
  const cabinHeight = 0.14 + 0.035 * (era - 1);
  const cabinZ = type.vehicleClass === 'barge' ? dims.length * 0.18 : -dims.length * 0.2;
  addBox(
    anchor,
    'cabin',
    cabinWidth,
    cabinHeight,
    cabinLength,
    0,
    deckY + cabinHeight / 2,
    cabinZ,
    cabinMat,
  );
  addBox(
    anchor,
    'cabin-windows',
    cabinWidth * 1.02,
    cabinHeight * 0.28,
    cabinLength * 0.55,
    0,
    deckY + cabinHeight * 0.72,
    cabinZ,
    glassMat,
  );
  // Funnel stack, one per era step on high detail.
  const funnelCount = lod === 'high' ? Math.min(3, 1 + (era > 2 ? 1 : 0) + (type.vehicleClass === 'tanker' ? 1 : 0)) : 1;
  for (let i = 0; i < funnelCount; i++) {
    const funnel = addCylinder(
      anchor,
      `funnel-${i}`,
      0.045,
      0.055,
      0.16 + era * 0.012,
      8,
      i === 0 ? accentMat : darkMat,
    );
    funnel.position.set(
      funnelCount === 1 ? 0 : (i - (funnelCount - 1) / 2) * cabinWidth * 0.42,
      deckY + cabinHeight + 0.08 + era * 0.006,
      cabinZ - cabinLength * 0.22,
    );
  }
  if (lod === 'high') {
    // Mast and era radar add silhouette detail without many triangles.
    const mastHeight = 0.18 + 0.03 * era;
    addCylinder(anchor, 'mast', 0.012, 0.016, mastHeight, 6, darkMat).position.set(
      0,
      deckY + cabinHeight + mastHeight / 2,
      cabinZ + cabinLength * 0.22,
    );
    if (era >= 2) {
      addBox(
        anchor,
        'radar',
        0.11,
        0.025,
        0.035,
        0,
        deckY + cabinHeight + mastHeight * 0.82,
        cabinZ + cabinLength * 0.22,
        accentMat,
      );
    }
    if (era >= 4) {
      // Electric-era accent stripe along the hull side and a solar panel block.
      addBox(
        anchor,
        'era-panel',
        cabinWidth * 0.8,
        0.03,
        cabinLength * 0.65,
        0,
        deckY + cabinHeight + 0.015,
        cabinZ,
        accentMat,
      );
    }
  }
  group.add(anchor);
}

function buildCargo(
  group: THREE.Group,
  type: BoatVehicleType,
  dims: ShipDimensions,
  colors: ShipColors,
  options: ShipModelOptions,
  lod: ShipLod,
): void {
  const deckY = dims.hullHeight;
  const fill = clamp01(options.cargoFill ?? 0);
  const cargoColor = isFiniteNumber(options.cargoColor) ? options.cargoColor : colors.accentColor;
  const accentMat = new THREE.MeshLambertMaterial({ color: colors.accentColor });
  const hullMat = new THREE.MeshLambertMaterial({ color: colors.hullColor });
  const containerColors = [colors.accentColor, colors.hullColor, 0x2b7a6f, 0xd97a2b];

  if (type.vehicleClass === 'tanker') {
    const tankLength = dims.length * 0.46;
    const tankRadius = dims.width * 0.24;
    const tank = addCylinder(group, 'tank', tankRadius, tankRadius, tankLength, 10, hullMat);
    tank.rotation.x = Math.PI / 2;
    tank.position.set(0, deckY + tankRadius * 0.85, dims.length * 0.14);
    const hatch = addBox(
      group,
      'cargo-fill',
      tankRadius * 0.9,
      0.08,
      tankLength * 0.66,
      0,
      deckY + tankRadius * 1.75,
      dims.length * 0.14,
      accentMat,
    );
    hatch.visible = fill > 0;
    hatch.scale.z = Math.max(0.05, fill);
    hatch.userData.cargoFill = fill;
    return;
  }

  if (type.vehicleClass === 'container') {
    // Stacked containers as deck cargo; fill scales the top layer.
    const rows = lod === 'high' ? 4 : 2;
    const boxW = dims.width * 0.34;
    const boxH = 0.11;
    const boxL = dims.length * 0.105;
    const startZ = dims.length * 0.27;
    for (let i = 0; i < rows; i++) {
      for (let side = -1; side <= 1; side += 2) {
        const material = new THREE.MeshLambertMaterial({
          color: containerColors[(i + (side > 0 ? 1 : 0)) % containerColors.length],
        });
        addBox(
          group,
          `container-${i}-${side > 0 ? 'right' : 'left'}`,
          boxW,
          boxH,
          boxL,
          0,
          deckY + boxH / 2,
          startZ - i * (boxL + 0.02),
          material,
        );
        const c = addBox(
          group,
          `container-${i}-${side > 0 ? 'right' : 'left'}-top`,
          boxW,
          boxH,
          boxL,
          side * boxW * 0.92,
          deckY + boxH * 1.5,
          startZ - i * (boxL + 0.02),
          material,
        );
        c.visible = lod === 'high' || i < 2;
      }
    }
    const fillBox = addBox(
      group,
      'cargo-fill',
      boxW * 0.9,
      boxH,
      boxL * 0.9,
      0,
      deckY + boxH * 2.6,
      startZ,
      new THREE.MeshLambertMaterial({ color: cargoColor }),
    );
    fillBox.visible = fill > 0;
    fillBox.scale.z = Math.max(0.05, fill);
    fillBox.userData.cargoFill = fill;
    return;
  }

  if (type.vehicleClass === 'barge') {
    const holdWidth = dims.width * 0.64;
    const holdLength = dims.length * 0.42;
    addBox(
      group,
      'cargo-hold',
      holdWidth,
      0.035,
      holdLength,
      0,
      deckY + 0.02,
      dims.length * 0.08,
      accentMat,
    );
    const fillBox = addBox(
      group,
      'cargo-fill',
      holdWidth * 0.86,
      0.1,
      holdLength * 0.84,
      0,
      deckY + 0.06 + 0.05,
      dims.length * 0.08,
      new THREE.MeshLambertMaterial({ color: cargoColor }),
    );
    fillBox.visible = fill > 0;
    fillBox.scale.y = Math.max(0.05, fill);
    fillBox.userData.cargoFill = fill;
    return;
  }

  // Coaster: two small deck crates and a scaled cargo fill crate between them.
  addBox(
    group,
    'cargo-well',
    dims.width * 0.58,
    0.03,
    dims.length * 0.36,
    0,
    deckY + 0.02,
    dims.length * 0.1,
    accentMat,
  );
  const fillBox = addBox(
    group,
    'cargo-fill',
    dims.width * 0.46,
    0.12,
    dims.length * 0.28,
    0,
    deckY + 0.08,
    dims.length * 0.1,
    new THREE.MeshLambertMaterial({ color: cargoColor }),
  );
  fillBox.visible = fill > 0;
  fillBox.scale.y = Math.max(0.05, fill);
  fillBox.userData.cargoFill = fill;
  if (lod === 'high') {
    addBox(
      group,
      'deck-crate',
      0.1,
      0.09,
      0.1,
      dims.width * 0.2,
      deckY + 0.045,
      dims.length * 0.32,
      accentMat,
    );
  }
}

function buildWake(group: THREE.Group, dims: ShipDimensions, lod: ShipLod): void {
  const wake = new THREE.Group();
  wake.name = 'wake';
  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: SHIP_WAKE_OPACITY,
    depthWrite: false,
  });
  const sternZ = -dims.length / 2 - 0.02;
  if (lod === 'low') {
    const center = addBox(wake, 'wake-center', dims.width * 0.4, 0.012, 0.36, 0, 0, sternZ - 0.18, material);
    center.renderOrder = 2;
  } else {
    const center = addBox(wake, 'wake-center', dims.width * 0.32, 0.012, 0.44, 0, 0, sternZ - 0.22, material);
    center.renderOrder = 2;
    const left = addBox(wake, 'wake-left', 0.07, 0.012, 0.34, -dims.width * 0.26, 0, sternZ - 0.15, material);
    left.rotation.y = 0.32;
    left.renderOrder = 2;
    const right = addBox(wake, 'wake-right', 0.07, 0.012, 0.34, dims.width * 0.26, 0, sternZ - 0.15, material);
    right.rotation.y = -0.32;
    right.renderOrder = 2;
  }
  wake.visible = false;
  wake.userData.isWake = true;
  group.add(wake);
}

// Build one parametric ship model. The front of the ship points along +Z.
export function createShipModel(
  type: BoatVehicleType,
  options: ShipModelOptions = {},
): THREE.Group {
  if (!type || type.transport !== 'boat') {
    throw new Error('Ship model needs a boat type.');
  }
  const dims = shipDimensionsFor(type);
  const colors = getShipColors(type, options.livery);
  const lod: ShipLod = options.lod === 'low' ? 'low' : 'high';
  const group = new THREE.Group();
  group.name = `ship-${type.vehicleClass}`;
  const hullMat = new THREE.MeshLambertMaterial({ color: colors.hullColor });
  const deckMat = new THREE.MeshLambertMaterial({ color: colors.accentColor });
  const darkMat = new THREE.MeshLambertMaterial({ color: 0x2a2d31 });

  // Hull and deck. Stern at -Z, bow at +Z.
  addBox(
    group,
    'hull',
    dims.width,
    dims.hullHeight,
    dims.length,
    0,
    dims.hullHeight * 0.45,
    0,
    hullMat,
  );
  addBox(
    group,
    'deck',
    dims.width * 0.9,
    0.025,
    dims.length * 0.86,
    0,
    dims.hullHeight,
    0,
    deckMat,
  );
  // Tapered bow block makes the front readable in top-down view.
  addBox(
    group,
    'bow',
    dims.width * 0.52,
    dims.hullHeight * 0.84,
    dims.length * 0.12,
    0,
    dims.hullHeight * 0.42,
    dims.length * 0.54,
    hullMat,
  );
  // Keel stripe along the waterline.
  addBox(
    group,
    'waterline',
    dims.width * 1.02,
    0.035,
    dims.length * 0.86,
    0,
    0.035,
    0,
    darkMat,
  );

  buildSuperstructure(group, type, dims, colors, lod);
  buildCargo(group, type, dims, colors, options, lod);
  if (options.withWake !== false) buildWake(group, dims, lod);

  group.userData = {
    shipTypeId: type.id,
    shipClass: type.vehicleClass,
    era: type.era,
    draft: type.draft,
    capacity: type.capacity,
    lod,
    cargoFill: clamp01(options.cargoFill ?? 0),
    liveryPattern: colors.pattern,
    colorBlindSafe: colors.colorBlindSafe,
  };
  return group;
}

// Set cargo fill 0..1 on an existing ship model. The fill mesh stays when empty but hides.
export function updateShipModelCargo(
  group: THREE.Group,
  fill: number,
  cargoColor?: number | null,
): number {
  const amount = clamp01(fill);
  const cargo = group.getObjectByName('cargo-fill') as THREE.Mesh | undefined;
  if (cargo) {
    cargo.visible = amount > 0;
    if (isFiniteNumber(cargoColor)) {
      const material = cargo.material as THREE.MeshLambertMaterial;
      material?.color?.setHex(cargoColor);
    }
    const base = group.userData.shipClass;
    if (base === 'tanker') cargo.scale.z = Math.max(0.05, amount);
    else if (base === 'container') cargo.scale.z = Math.max(0.05, amount);
    else cargo.scale.y = Math.max(0.05, amount);
  }
  group.userData = { ...group.userData, cargoFill: amount };
  return amount;
}

// Toggle and animate the simple wake. Moving ships trail a brighter, longer wake.
export function updateShipWake(group: THREE.Group, moving: boolean, timeSeconds = 0): void {
  const wake = group.getObjectByName('wake') as THREE.Group | undefined;
  if (!wake) return;
  wake.visible = moving;
  wake.userData.moving = moving;
  if (!moving) return;
  const pulse = 0.5 + 0.5 * Math.sin(timeSeconds * 5);
  for (const child of wake.children) {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) continue;
    const material = mesh.material as THREE.MeshBasicMaterial;
    if (material) material.opacity = 0.35 + 0.25 * pulse;
    mesh.scale.x = 1 + 0.16 * pulse;
  }
}

export function disposeShipGroup(group: THREE.Object3D): void {
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) entry?.dispose();
    } else {
      material?.dispose();
    }
  });
}

export interface ShipLodOptions {
  readonly maxHigh?: number;
  readonly highDistance?: number;
}

// Pick high or low detail per ship from camera distance. Only the nearest maxHigh ships
// inside the distance threshold get high detail, so a 50-ship fleet stays light.
export function selectShipLods(
  distances: readonly number[],
  options: ShipLodOptions = {},
): ShipLod[] {
  const maxHigh = Math.max(0, Math.floor(options.maxHigh ?? SHIP_MAX_HIGH_DETAIL));
  const threshold = isFiniteNumber(options.highDistance)
    ? options.highDistance
    : SHIP_LOD_HIGH_DISTANCE;
  const lods: ShipLod[] = distances.map(() => 'low');
  const ranked = distances
    .map((distance, index) => ({
      index,
      distance: isFiniteNumber(distance) ? distance : Number.POSITIVE_INFINITY,
    }))
    .sort((a, b) => a.distance - b.distance || a.index - b.index);
  let high = 0;
  for (const entry of ranked) {
    if (high >= maxHigh) break;
    if (entry.distance > threshold) continue;
    lods[entry.index] = 'high';
    high += 1;
  }
  return lods;
}

export interface ShipPose {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldZ: number;
  readonly yaw: number;
  readonly moving: boolean;
  readonly tileX: number;
  readonly tileY: number;
}

// World pose from a boat vehicle's water path. Moving ships glide along path tiles and face
// the travel direction; stationary ships sit on their tile at the water line.
export function readShipPose(
  vehicle: VehicleState,
  state: Pick<GameState, 'mapSize' | 'heights'>,
): ShipPose | null {
  if (!vehicle || vehicle.transport !== 'boat') return null;
  const size = state?.mapSize;
  if (!isWhole(size) || size < 1) return null;
  const tile = vehicle.tile;
  if (!tile || !isWhole(tile.x) || !isWhole(tile.y) || !inBounds(size, tile.x, tile.y)) {
    return null;
  }
  let fromX = tile.x;
  let fromY = tile.y;
  let toX = fromX;
  let toY = fromY;
  let progress = 0;
  let dirX = isFiniteNumber(vehicle.lastDir?.dx) ? vehicle.lastDir.dx : 0;
  let dirY = isFiniteNumber(vehicle.lastDir?.dy) ? vehicle.lastDir.dy : 0;
  const moving = vehicle.status === 'driving';
  if (
    moving &&
    Array.isArray(vehicle.path) &&
    vehicle.path.length >= 2 &&
    isWhole(vehicle.pathIndex) &&
    vehicle.pathIndex >= 0 &&
    vehicle.pathIndex < vehicle.path.length - 1
  ) {
    const from = vehicle.path[vehicle.pathIndex] as TileCoord;
    const to = vehicle.path[vehicle.pathIndex + 1] as TileCoord;
    if (
      from &&
      to &&
      isWhole(from.x) &&
      isWhole(from.y) &&
      isWhole(to.x) &&
      isWhole(to.y) &&
      inBounds(size, from.x, from.y) &&
      inBounds(size, to.x, to.y)
    ) {
      fromX = from.x;
      fromY = from.y;
      toX = to.x;
      toY = to.y;
      progress = clamp01(isFiniteNumber(vehicle.progress) ? vehicle.progress : 0);
      dirX = to.x - from.x;
      dirY = to.y - from.y;
    }
  }
  const tileX = fromX + (toX - fromX) * progress;
  const tileY = fromY + (toY - fromY) * progress;
  const yaw = dirX !== 0 || dirY !== 0 ? Math.atan2(dirX, dirY) : 0;
  return {
    worldX: tileCenterX(tileX, size),
    worldY: WATER_LEVEL,
    worldZ: tileCenterZ(tileY, size),
    yaw,
    moving,
    tileX,
    tileY,
  };
}

// Find a water path for a ship leg using the RD-019 water A* helper.
export function planShipWaterPath(
  state: Pick<GameState, 'mapSize' | 'heights'>,
  from: TileCoord,
  to: TileCoord,
  draft = 0,
): TileCoord[] {
  const result = findWaterPath(state, from, to, { draft });
  if (!result) return [];
  return result.path.map((tile) => ({ x: tile.x, y: tile.y }));
}

const SHIP_TYPES_BY_ID = new Map<string, BoatVehicleType>();
for (const type of SHIP_VEHICLE_TYPES) SHIP_TYPES_BY_ID.set(type.id, type);

export function getShipTypeById(id: string): BoatVehicleType | null {
  return SHIP_TYPES_BY_ID.get(id) ?? null;
}

function readSavedLivery(state: Pick<GameState, 'company'>): CompanyLivery {
  return validateCompanyLivery(state.company?.livery) ?? createCompanyLivery();
}

function cargoOfVehicle(
  vehicle: VehicleState,
  type: BoatVehicleType,
): { fill: number; color: number | null } {
  for (const unit of Array.isArray(vehicle.units) ? vehicle.units : []) {
    if (!unit || !unit.cargo || typeof unit.cargo.typeId !== 'string') continue;
    if (!isFiniteNumber(unit.cargo.amount) || unit.cargo.amount <= 0) continue;
    let color: number | null = null;
    try {
      color = getCargoType(unit.cargo.typeId).color;
    } catch {
      color = null;
    }
    const capacity = type.capacity > 0 ? type.capacity : 1;
    return { fill: clamp01(unit.cargo.amount / capacity), color };
  }
  return { fill: 0, color: null };
}

export interface ShipSyncOptions {
  readonly cameraX?: number;
  readonly cameraZ?: number;
  readonly timeSeconds?: number;
  readonly maxHigh?: number;
  readonly highDistance?: number;
}

interface ShipEntry {
  readonly group: THREE.Group;
  key: string;
  lod: ShipLod;
}

function liveryKey(livery: CompanyLivery): string {
  return [
    livery.liveryId,
    livery.primaryColor,
    livery.secondaryColor,
    livery.pattern,
    livery.colorBlindSafe ? 'safe' : 'standard',
  ].join(':');
}

// Live ship renderer. Reads boat vehicles and their water paths from sim state only, builds
// parametric models with company livery and cargo fill, and applies LOD for large fleets.
export class ShipRenderer {
  readonly group = new THREE.Group();
  private readonly entries = new Map<number, ShipEntry>();
  private lastMovingCount = 0;

  constructor(parent?: THREE.Group) {
    this.group.name = 'ships';
    if (parent) parent.add(this.group);
  }

  sync(state: GameState, options: ShipSyncOptions = {}): void {
    const vehicles = Array.isArray(state?.vehicles)
      ? state.vehicles.filter((vehicle) => vehicle && vehicle.transport === 'boat')
      : [];
    const livery = readSavedLivery(state);
    const liveryPart = liveryKey(livery);
    const time = isFiniteNumber(options.timeSeconds) ? options.timeSeconds : 0;
    const poses: Array<ShipPose | null> = [];
    const distances: number[] = [];
    for (const vehicle of vehicles) {
      const pose = readShipPose(vehicle, state);
      poses.push(pose);
      if (!pose) {
        distances.push(Number.POSITIVE_INFINITY);
        continue;
      }
      if (isFiniteNumber(options.cameraX) && isFiniteNumber(options.cameraZ)) {
        const dx = pose.worldX - (options.cameraX as number);
        const dz = pose.worldZ - (options.cameraZ as number);
        distances.push(Math.sqrt(dx * dx + dz * dz));
      } else {
        // No camera: rank by fleet order so the nearest maxHigh entries get high detail.
        distances.push(distances.length * 0.01);
      }
    }
    const lods = selectShipLods(distances, {
      ...(isFiniteNumber(options.maxHigh) ? { maxHigh: options.maxHigh as number } : {}),
      ...(isFiniteNumber(options.highDistance)
        ? { highDistance: options.highDistance as number }
        : {}),
    });
    const seen = new Set<number>();
    let movingCount = 0;
    vehicles.forEach((vehicle, index) => {
      const pose = poses[index] ?? null;
      const type = getShipTypeById(vehicle.typeId);
      if (!type || !pose) return;
      seen.add(vehicle.id);
      const lod = lods[index] ?? 'low';
      const key = `${vehicle.typeId}|${liveryPart}|${lod}`;
      let entry = this.entries.get(vehicle.id);
      if (!entry || entry.key !== key) {
        if (entry) {
          this.group.remove(entry.group);
          disposeShipGroup(entry.group);
        }
        const group = createShipModel(type, { livery, lod });
        this.group.add(group);
        entry = { group, key, lod };
        this.entries.set(vehicle.id, entry);
      }
      const group = entry.group;
      group.position.set(pose.worldX, pose.worldY, pose.worldZ);
      group.rotation.y = pose.yaw;
      group.userData.vehicleId = vehicle.id;
      const cargo = cargoOfVehicle(vehicle, type);
      updateShipModelCargo(group, cargo.fill, cargo.color);
      updateShipWake(group, pose.moving, time + vehicle.id * 0.17);
      if (pose.moving) movingCount += 1;
    });
    for (const [id, entry] of this.entries) {
      if (seen.has(id)) continue;
      this.group.remove(entry.group);
      disposeShipGroup(entry.group);
      this.entries.delete(id);
    }
    this.lastMovingCount = movingCount;
  }

  getCount(): number {
    return this.entries.size;
  }

  getMovingCount(): number {
    return this.lastMovingCount;
  }

  getShipGroup(vehicleId: number): THREE.Group | null {
    return this.entries.get(vehicleId)?.group ?? null;
  }

  getLod(vehicleId: number): ShipLod | null {
    return this.entries.get(vehicleId)?.lod ?? null;
  }

  getHighDetailCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) if (entry.lod === 'high') count += 1;
    return count;
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      this.group.remove(entry.group);
      disposeShipGroup(entry.group);
    }
    this.entries.clear();
    this.lastMovingCount = 0;
  }
}
