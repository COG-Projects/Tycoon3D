import * as THREE from 'three';
import { getCargoType } from '../../data/cargoTypes';
import { AIRCRAFT_VEHICLE_TYPES } from '../../data/vehicles/aircraft';
import { getVehicleLiveryColors, type CompanyLivery } from '../../data/vehicles/liveries';
import type { PlaneClass, PlaneVehicleType } from '../../data/vehicles/types';
import type { VehicleState, VehicleUnit } from '../../sim/fleet/types';
import type { GameState, TileCoord } from '../../sim/types';
import { readCompanyLivery } from '../truck';
import { tileCenterX, tileCenterZ, tileTopY } from '../coords';

// VIS-023 parametric aircraft models and flight animation. Visual-only: reads VEH-018
// aircraft type data, company livery, cargo state and the plane vehicle path; never writes
// simulation state.
//
// Aircraft are parametric by class and era:
// - Feeder: small high-wing prop plane with a spinning propeller.
// - Regional: twin-engine high-wing commuter.
// - Jet: swept twin-engine freighter.
// - Wide-body: large swept four-engine freighter.
// Era 1-2 aircraft carry the base airframe; era 3-4 add a roof satcom pod.
//
// Flight animation comes from sim progress along the current leg: takeoff climbs to
// cruise altitude, cruise holds altitude, landing descends, and a stopped plane sits in
// ground dwell. Every plane carries a ground shadow under it. Three LOD levels keep 50
// aircraft cheap.

export type AircraftLod = 0 | 1 | 2 | 3;
export type AircraftClass = PlaneClass;

export const AIRCRAFT_LOD_DISTANCES = Object.freeze({
  near: 24,
  mid: 55,
  hide: 130,
});

export const AIRCRAFT_FLIGHT_STYLE = Object.freeze({
  cruiseAltitude: 1.8,
  takeoffFraction: 0.25,
  landingFraction: 0.25,
  groundLift: 0.08,
  shadowLift: 0.035,
  shadowOpacity: 0.28,
  shadowRadius: 0.4,
  takeoffPitch: 0.16,
  landingPitch: 0.1,
  propSpinRate: 22,
});

export type AircraftPhase = 'takeoff' | 'cruise' | 'landing' | 'dwell';

export interface AircraftDimensions {
  readonly length: number;
  readonly wingspan: number;
  readonly radius: number;
  readonly tailHeight: number;
  readonly engines: number;
  readonly prop: boolean;
  readonly sweep: number;
  readonly highWing: boolean;
}

export const AIRCRAFT_DIMENSIONS: Readonly<Record<AircraftClass, AircraftDimensions>> = Object.freeze({
  feeder: Object.freeze({
    length: 0.56,
    wingspan: 0.72,
    radius: 0.075,
    tailHeight: 0.2,
    engines: 0,
    prop: true,
    sweep: 0,
    highWing: true,
  }),
  regional: Object.freeze({
    length: 0.74,
    wingspan: 0.9,
    radius: 0.09,
    tailHeight: 0.22,
    engines: 2,
    prop: false,
    sweep: 0.05,
    highWing: true,
  }),
  jet: Object.freeze({
    length: 0.9,
    wingspan: 0.94,
    radius: 0.095,
    tailHeight: 0.24,
    engines: 2,
    prop: false,
    sweep: 0.28,
    highWing: false,
  }),
  wide_body: Object.freeze({
    length: 1.04,
    wingspan: 1.1,
    radius: 0.115,
    tailHeight: 0.28,
    engines: 4,
    prop: false,
    sweep: 0.32,
    highWing: false,
  }),
});

const AIRCRAFT_TYPES_BY_ID = new Map<string, PlaneVehicleType>();
for (const type of AIRCRAFT_VEHICLE_TYPES) AIRCRAFT_TYPES_BY_ID.set(type.id, type);

// Type data for an aircraft type ID, or null for unknown ids.
export function getAircraftType(typeId: string): PlaneVehicleType | null {
  return AIRCRAFT_TYPES_BY_ID.get(typeId) ?? null;
}

// LOD level for a camera distance in world units. Non-finite or negative distances are near.
export function getAircraftLodForDistance(distance: number): AircraftLod {
  if (typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0) return 0;
  if (distance < AIRCRAFT_LOD_DISTANCES.near) return 0;
  if (distance < AIRCRAFT_LOD_DISTANCES.mid) return 1;
  if (distance < AIRCRAFT_LOD_DISTANCES.hide) return 2;
  return 3;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

// Flight phase for progress 0..1 along one leg. Takeoff and landing each take the
// configured fraction of the leg; the rest is cruise.
export function getAircraftPhase(progress: number): Exclude<AircraftPhase, 'dwell'> {
  const p = clamp(isFiniteNumber(progress) ? progress : 0, 0, 1);
  const style = AIRCRAFT_FLIGHT_STYLE;
  if (p < style.takeoffFraction) return 'takeoff';
  if (p > 1 - style.landingFraction) return 'landing';
  return 'cruise';
}

// Altitude in world units for progress 0..1 along one leg: climbs during takeoff, holds
// cruise altitude, then descends to the runway during landing.
export function getAircraftAltitude(progress: number): number {
  const p = clamp(isFiniteNumber(progress) ? progress : 0, 0, 1);
  const style = AIRCRAFT_FLIGHT_STYLE;
  if (p < style.takeoffFraction) return style.cruiseAltitude * (p / style.takeoffFraction);
  if (p > 1 - style.landingFraction) {
    return style.cruiseAltitude * (1 - (p - (1 - style.landingFraction)) / style.landingFraction);
  }
  return style.cruiseAltitude;
}

// Nose-up pitch in radians for progress 0..1: rotated up during takeoff, level in cruise,
// flared up again during the landing roundout.
export function getAircraftPitch(progress: number): number {
  const p = clamp(isFiniteNumber(progress) ? progress : 0, 0, 1);
  const style = AIRCRAFT_FLIGHT_STYLE;
  if (p < style.takeoffFraction) return style.takeoffPitch * (1 - p / style.takeoffFraction);
  if (p > 1 - style.landingFraction) {
    return style.landingPitch * Math.sin(Math.PI * ((p - (1 - style.landingFraction)) / style.landingFraction));
  }
  return 0;
}

// Ground shadow scale for an altitude: the shadow shrinks as the aircraft climbs.
export function getAircraftShadowScale(altitude: number): number {
  const alt = isFiniteNumber(altitude) ? Math.max(0, altitude) : 0;
  return Math.max(0.55, 1 - alt * 0.18);
}

// Cargo fill fraction 0..1 and fill color for the aircraft unit.
export function getAircraftUnitCargo(
  unit: VehicleUnit | null | undefined,
  type: PlaneVehicleType | null,
): { readonly fill: number; readonly cargoColor: number | null; readonly cargoId: string | null } {
  if (!type) return { fill: 0, cargoColor: null, cargoId: null };
  const cargo = unit?.cargo;
  if (!cargo || typeof cargo.typeId !== 'string' || !(cargo.amount > 0)) {
    return { fill: 0, cargoColor: null, cargoId: null };
  }
  const capacity = type.capacity > 0 ? type.capacity : 1;
  const fill = clamp(cargo.amount / capacity, 0, 1);
  let cargoColor: number | null = null;
  try {
    cargoColor = getCargoType(cargo.typeId).color;
  } catch {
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

interface AircraftMaterials {
  readonly primary: THREE.MeshLambertMaterial;
  readonly secondary: THREE.MeshLambertMaterial;
  readonly dark: THREE.MeshLambertMaterial;
  readonly glass: THREE.MeshLambertMaterial;
  readonly cargo: THREE.MeshLambertMaterial;
}

function createMaterials(primaryColor: number, secondaryColor: number, cargoColor: number): AircraftMaterials {
  return {
    primary: new THREE.MeshLambertMaterial({ color: primaryColor }),
    secondary: new THREE.MeshLambertMaterial({ color: secondaryColor }),
    dark: new THREE.MeshLambertMaterial({ color: 0x2f3540 }),
    glass: new THREE.MeshLambertMaterial({ color: 0x9fd4e8 }),
    cargo: new THREE.MeshLambertMaterial({ color: cargoColor }),
  };
}

export interface AircraftModelOptions {
  readonly lod?: AircraftLod;
  // Cargo fill fraction 0..1. Default 0 (empty).
  readonly fill?: number;
  // Cargo fill color, or null for the style fallback.
  readonly cargoColor?: number | null;
}

// Parametric aircraft model for one type. Front points along local +Z. Every class uses
// its own dimensions from AIRCRAFT_DIMENSIONS; era 3-4 adds a roof satcom pod.
export function createAircraftTypeModel(
  type: PlaneVehicleType,
  livery: CompanyLivery,
  options: AircraftModelOptions = {},
): THREE.Group {
  const lod: AircraftLod = options.lod ?? 0;
  const dims = AIRCRAFT_DIMENSIONS[type.vehicleClass] ?? AIRCRAFT_DIMENSIONS.feeder;
  const colors = getVehicleLiveryColors(livery, type);
  const fill = isFiniteNumber(options.fill) ? clamp(options.fill, 0, 1) : 0;
  const cargoColor = options.cargoColor ?? 0xb9a27a;
  const materials = createMaterials(colors.primaryColor, colors.secondaryColor, cargoColor);
  const group = new THREE.Group();
  group.name = 'aircraft-model';
  group.userData = {
    typeId: type.id,
    role: 'plane',
    vehicleClass: type.vehicleClass,
    era: type.era,
    lod,
    primaryColor: colors.primaryColor,
    secondaryColor: colors.secondaryColor,
    cargoColor: options.cargoColor ?? null,
    fill,
  };
  const { length, wingspan, radius, tailHeight } = dims;
  const bodyY = radius + 0.03;

  if (lod >= 2) {
    // Far LOD: two boxes, fuselage and wing.
    addBox(group, 'aircraft-fuselage', [radius * 1.6, radius * 1.5, length], [0, bodyY, 0], materials.primary);
    addBox(
      group,
      'aircraft-wing',
      [wingspan, 0.04, length * 0.22],
      [0, bodyY + (dims.highWing ? radius * 0.6 : -radius * 0.1), -length * 0.02],
      materials.secondary,
    );
    return group;
  }

  const mid = lod === 1;

  // Fuselage: tapered cylinder along Z, with nose and tail cones at near LOD.
  const fuselageGeometry = new THREE.CylinderGeometry(radius * 0.72, radius, length * 0.78, 8);
  fuselageGeometry.rotateX(Math.PI / 2);
  const fuselage = new THREE.Mesh(fuselageGeometry, materials.primary);
  fuselage.name = 'aircraft-fuselage';
  fuselage.position.set(0, bodyY, 0);
  group.add(fuselage);

  if (!mid) {
    const noseGeometry = new THREE.ConeGeometry(radius * 0.72, length * 0.16, 8);
    noseGeometry.rotateX(Math.PI / 2);
    const nose = new THREE.Mesh(noseGeometry, materials.primary);
    nose.name = 'aircraft-nose';
    nose.position.set(0, bodyY, length * 0.39 + length * 0.08);
    group.add(nose);

    const tailConeGeometry = new THREE.ConeGeometry(radius * 0.8, length * 0.14, 8);
    tailConeGeometry.rotateX(-Math.PI / 2);
    const tailCone = new THREE.Mesh(tailConeGeometry, materials.primary);
    tailCone.name = 'aircraft-tail-cone';
    tailCone.position.set(0, bodyY, -(length * 0.39 + length * 0.07));
    group.add(tailCone);
  }

  // Wings: two swept halves; high wing for feeder and regional, low wing for jets.
  const wingY = bodyY + (dims.highWing ? radius * 0.85 : -radius * 0.25);
  const halfSpan = wingspan / 2;
  const rootX = radius * 0.25;
  for (const side of [-1, 1]) {
    const wingGeometry = new THREE.BoxGeometry(halfSpan, 0.035, length * 0.2);
    const wing = new THREE.Mesh(wingGeometry, materials.secondary);
    wing.name = 'aircraft-wing';
    const sweep = side * dims.sweep;
    wing.position.set(
      side * (rootX + (halfSpan / 2) * Math.cos(sweep)),
      wingY,
      -length * 0.02 - (halfSpan / 2) * Math.sin(Math.abs(sweep)) * 0.6,
    );
    wing.rotation.y = sweep;
    group.add(wing);
  }

  // Tail: vertical stabilizer and horizontal stabilizer in the accent color.
  const tailZ = -length * 0.42;
  addBox(
    group,
    'aircraft-tail',
    [0.04, tailHeight, length * 0.17],
    [0, bodyY + tailHeight * 0.45, tailZ],
    materials.secondary,
  );
  addBox(
    group,
    'aircraft-tail',
    [wingspan * 0.34, 0.028, length * 0.12],
    [0, bodyY + 0.02, tailZ],
    materials.secondary,
  );

  if (!mid) {
    addBox(
      group,
      'aircraft-glass',
      [radius * 1.35, radius * 0.7, 0.06],
      [0, bodyY + radius * 0.55, length * 0.33],
      materials.glass,
    );

    if (dims.prop) {
      // Propeller group spins around the nose axis (local Z).
      const prop = new THREE.Group();
      prop.name = 'aircraft-prop';
      prop.position.set(0, bodyY, length / 2 + 0.015);
      prop.userData = { prop: true };
      for (const angle of [0, Math.PI / 2]) {
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.34, 0.012), materials.dark);
        blade.name = 'aircraft-prop-blade';
        blade.rotation.z = angle;
        prop.add(blade);
      }
      const hubGeometry = new THREE.ConeGeometry(radius * 0.42, radius * 0.7, 6);
      hubGeometry.rotateX(Math.PI / 2);
      const hub = new THREE.Mesh(hubGeometry, materials.secondary);
      hub.name = 'aircraft-prop-hub';
      hub.position.z = 0.02;
      prop.add(hub);
      group.add(prop);
    }

    if (dims.engines > 0) {
      const engineXs =
        dims.engines === 4
          ? [-wingspan * 0.36, -wingspan * 0.18, wingspan * 0.18, wingspan * 0.36]
          : [-wingspan * 0.27, wingspan * 0.27];
      const engineGeometry = new THREE.CylinderGeometry(0.055, 0.05, 0.2, 8);
      engineGeometry.rotateX(Math.PI / 2);
      for (const x of engineXs) {
        const engine = new THREE.Mesh(engineGeometry, materials.dark);
        engine.name = 'aircraft-engine';
        engine.position.set(x, wingY - 0.045, length * 0.04);
        group.add(engine);
        addBox(
          group,
          'aircraft-engine-pylon',
          [0.025, 0.07, 0.12],
          [x, wingY + 0.005, length * 0.04],
          materials.secondary,
        );
      }
    }

    if (type.era >= 3) {
      addBox(
        group,
        'aircraft-satcom',
        [radius * 1.1, 0.05, length * 0.15],
        [0, bodyY + radius + 0.055, -length * 0.06],
        materials.secondary,
      );
    }
  }

  // Cargo fill panel on the fuselage side, sized by the load fraction.
  const cargoGeometry = new THREE.BoxGeometry(0.035, 1, length * 0.34);
  const cargo = new THREE.Mesh(cargoGeometry, materials.cargo);
  cargo.name = 'cargo-fill';
  const baseY = radius * 0.55;
  const maxHeight = radius * 1.15;
  const height = maxHeight * fill;
  cargo.position.set(radius * 0.92, baseY + height / 2, -length * 0.06);
  cargo.scale.set(1, Math.max(height, 0.0001), 1);
  cargo.visible = fill > 0;
  cargo.userData = { baseY, maxHeight, cargoFill: true };
  group.add(cargo);

  return group;
}

// Build the aircraft model for one plane vehicle, applying its live cargo fill.
export function createAircraftModel(
  vehicle: VehicleState,
  livery: CompanyLivery,
  options: { readonly lod?: AircraftLod } = {},
): THREE.Group {
  const lod: AircraftLod = options.lod ?? 0;
  if (!vehicle || vehicle.transport !== 'plane') {
    const empty = new THREE.Group();
    empty.name = 'aircraft-model';
    empty.userData = { vehicleId: vehicle?.id ?? 0, lod, typeId: vehicle?.typeId ?? '' };
    return empty;
  }
  const type = getAircraftType(vehicle.typeId);
  if (!type) {
    const empty = new THREE.Group();
    empty.name = 'aircraft-model';
    empty.userData = { vehicleId: vehicle.id, lod, typeId: vehicle.typeId };
    return empty;
  }
  const cargo = getAircraftUnitCargo(vehicle.units?.[0], type);
  const model = createAircraftTypeModel(type, livery, {
    lod,
    fill: cargo.fill,
    cargoColor: cargo.cargoColor,
  });
  model.userData.vehicleId = vehicle.id;
  return model;
}

// Update the cargo fill panel of an existing aircraft model from the vehicle state.
export function applyAircraftCargo(model: THREE.Group | null | undefined, vehicle: VehicleState): void {
  if (!model || !vehicle || vehicle.transport !== 'plane') return;
  const type = getAircraftType(vehicle.typeId);
  if (!type) return;
  const cargo = getAircraftUnitCargo(vehicle.units?.[0], type);
  const mesh = model.getObjectByName('cargo-fill') as THREE.Mesh | undefined;
  if (!mesh) return;
  const material = mesh.material as THREE.MeshLambertMaterial;
  const color = cargo.cargoColor ?? 0xb9a27a;
  if (material.color.getHex() !== color) material.color.setHex(color);
  const maxHeight = typeof mesh.userData.maxHeight === 'number' ? mesh.userData.maxHeight : 0.12;
  const baseY = typeof mesh.userData.baseY === 'number' ? mesh.userData.baseY : 0.05;
  const height = maxHeight * cargo.fill;
  mesh.scale.y = Math.max(height, 0.0001);
  mesh.position.y = baseY + height / 2;
  mesh.visible = cargo.fill > 0;
}

export interface AircraftPose {
  readonly vehicleId: number;
  readonly phase: AircraftPhase;
  readonly progress: number;
  readonly altitude: number;
  readonly pitch: number;
  readonly moving: boolean;
  readonly worldX: number;
  readonly worldY: number;
  readonly worldZ: number;
  readonly groundY: number;
  readonly shadowY: number;
  readonly yaw: number;
  readonly shadowScale: number;
}

type AircraftStateView = Pick<GameState, 'mapSize' | 'heights'>;

function isTileCoord(value: unknown): value is TileCoord {
  return (
    !!value &&
    typeof value === 'object' &&
    Number.isInteger((value as TileCoord).x) &&
    Number.isInteger((value as TileCoord).y)
  );
}

function heightAt(state: AircraftStateView, tile: TileCoord): number {
  const size = state.mapSize;
  if (tile.x < 0 || tile.y < 0 || tile.x >= size || tile.y >= size) return 0;
  const h = state.heights?.[tile.y * size + tile.x];
  return isFiniteNumber(h) ? Math.max(0, h) : 0;
}

// World pose of one plane: takeoff, cruise and landing follow the current flight leg
// progress; any other status is ground dwell on the vehicle tile. Returns null for
// invalid state or tiles outside the map.
export function readAircraftPose(
  vehicle: VehicleState,
  state: AircraftStateView,
): AircraftPose | null {
  if (!vehicle || vehicle.transport !== 'plane' || !isTileCoord(vehicle.tile)) return null;
  const size = state.mapSize;
  if (!Number.isInteger(size) || size < 1) return null;
  const heights = state.heights;
  if (!heights || heights.length !== size * size) return null;
  const inBounds = (tile: TileCoord): boolean =>
    Number.isInteger(tile.x) &&
    Number.isInteger(tile.y) &&
    tile.x >= 0 &&
    tile.y >= 0 &&
    tile.x < size &&
    tile.y < size;
  if (!inBounds(vehicle.tile)) return null;
  const style = AIRCRAFT_FLIGHT_STYLE;

  // A flying leg needs a driving plane with a valid two-tile path segment.
  let from: TileCoord | null = null;
  let to: TileCoord | null = null;
  if (vehicle.status === 'driving' && Array.isArray(vehicle.path) && vehicle.path.length >= 2) {
    const index = vehicle.pathIndex;
    if (Number.isInteger(index) && index >= 0 && index < vehicle.path.length - 1) {
      const a = vehicle.path[index];
      const b = vehicle.path[index + 1];
      if (isTileCoord(a) && isTileCoord(b) && inBounds(a) && inBounds(b)) {
        from = a;
        to = b;
      }
    }
  }

  if (from && to) {
    const progress = clamp(isFiniteNumber(vehicle.progress) ? vehicle.progress : 0, 0, 1);
    const phase = getAircraftPhase(progress);
    const altitude = getAircraftAltitude(progress);
    const pitch = getAircraftPitch(progress);
    const tileX = from.x + (to.x - from.x) * progress;
    const tileY = from.y + (to.y - from.y) * progress;
    const ha = heightAt(state, from);
    const hb = heightAt(state, to);
    const groundHeight = ha + (hb - ha) * progress;
    const groundY = tileTopY(groundHeight);
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const yaw = dx !== 0 || dy !== 0 ? Math.atan2(dx, dy) : 0;
    return Object.freeze({
      vehicleId: vehicle.id,
      phase,
      progress,
      altitude,
      pitch,
      moving: true,
      worldX: tileCenterX(tileX, size),
      worldY: groundY + style.groundLift + altitude,
      worldZ: tileCenterZ(tileY, size),
      groundY,
      shadowY: groundY + style.shadowLift,
      yaw,
      shadowScale: getAircraftShadowScale(altitude),
    });
  }

  // Ground dwell: on the vehicle tile facing the last direction.
  const dx = isFiniteNumber(vehicle.lastDir?.dx) ? vehicle.lastDir.dx : 0;
  const dy = isFiniteNumber(vehicle.lastDir?.dy) ? vehicle.lastDir.dy : 0;
  const yaw = dx !== 0 || dy !== 0 ? Math.atan2(dx, dy) : 0;
  const groundY = tileTopY(heightAt(state, vehicle.tile));
  return Object.freeze({
    vehicleId: vehicle.id,
    phase: 'dwell' as const,
    progress: 0,
    altitude: 0,
    pitch: 0,
    moving: false,
    worldX: tileCenterX(vehicle.tile.x, size),
    worldY: groundY + style.groundLift,
    worldZ: tileCenterZ(vehicle.tile.y, size),
    groundY,
    shadowY: groundY + style.shadowLift,
    yaw,
    shadowScale: getAircraftShadowScale(0),
  });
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

export interface AircraftCameraPoint {
  readonly x: number;
  readonly y?: number;
  readonly z: number;
}

interface AircraftEntry {
  readonly group: THREE.Group;
  readonly model: THREE.Group;
  readonly shadow: THREE.Mesh;
  readonly propellers: THREE.Object3D[];
  visualKey: string;
  cargoKey: string;
  lod: AircraftLod;
  moving: boolean;
  pose: AircraftPose | null;
}

function createShadowMesh(radius: number): THREE.Mesh {
  const geometry = new THREE.CircleGeometry(radius, 12);
  geometry.rotateX(-Math.PI / 2);
  const material = new THREE.MeshBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity: AIRCRAFT_FLIGHT_STYLE.shadowOpacity,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'aircraft-shadow';
  mesh.renderOrder = 1;
  return mesh;
}

// Live aircraft layer. sync() builds one model per plane vehicle, picks its LOD from the
// camera distance, places the model in flight or ground dwell and puts its shadow on the
// ground. advance() spins propellers for moving planes.
export class AircraftLayer {
  readonly group = new THREE.Group();
  private readonly entries = new Map<number, AircraftEntry>();
  private elapsed = 0;

  constructor() {
    this.group.name = 'aircraft-layer';
  }

  get aircraftCount(): number {
    return this.entries.size;
  }

  get elapsedTime(): number {
    return this.elapsed;
  }

  getAircraftObject(vehicleId: number): THREE.Group | undefined {
    return this.entries.get(vehicleId)?.group;
  }

  getAircraftModel(vehicleId: number): THREE.Group | undefined {
    return this.entries.get(vehicleId)?.model;
  }

  getAircraftLod(vehicleId: number): AircraftLod | null {
    return this.entries.get(vehicleId)?.lod ?? null;
  }

  getLastPose(vehicleId: number): AircraftPose | null {
    return this.entries.get(vehicleId)?.pose ?? null;
  }

  getShadow(vehicleId: number): THREE.Mesh | undefined {
    return this.entries.get(vehicleId)?.shadow;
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

  private clearEntry(entry: AircraftEntry): void {
    this.group.remove(entry.group);
    disposeGroup(entry.group);
  }

  private createEntry(
    vehicle: VehicleState,
    livery: CompanyLivery,
    lod: AircraftLod,
    visualKey: string,
  ): AircraftEntry {
    const group = new THREE.Group();
    group.name = `aircraft-${vehicle.id}`;
    const model = createAircraftModel(vehicle, livery, { lod });
    const shadow = createShadowMesh(AIRCRAFT_FLIGHT_STYLE.shadowRadius);
    shadow.name = `aircraft-shadow-${vehicle.id}`;
    group.add(model);
    group.add(shadow);
    this.group.add(group);
    const prop = model.getObjectByName('aircraft-prop');
    const propellers = prop ? [prop] : [];
    return {
      group,
      model,
      shadow,
      propellers,
      visualKey,
      cargoKey: '',
      lod,
      moving: false,
      pose: null,
    };
  }

  // Sync with the sim state. Returns true when any aircraft model was added, rebuilt or
  // removed. camera selects the LOD; without a camera every aircraft uses the near model.
  sync(
    state: GameState | null | undefined,
    camera?: AircraftCameraPoint | THREE.Vector3 | null,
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
      if (!vehicle || !Number.isInteger(vehicle.id) || vehicle.transport !== 'plane') continue;
      const type = getAircraftType(vehicle.typeId);
      if (!type) continue;
      const pose = readAircraftPose(vehicle, state);
      if (!pose) continue;
      let distance = 0;
      if (camera) {
        const cx = camera.x;
        const cy = isFiniteNumber(camera.y) ? camera.y : 0;
        const cz = camera.z;
        if (isFiniteNumber(cx) && isFiniteNumber(cz)) {
          distance = Math.hypot(pose.worldX - cx, pose.worldY - cy, pose.worldZ - cz);
        }
      }
      const lod = getAircraftLodForDistance(distance);
      if (lod === 3) continue;
      seen.add(vehicle.id);

      const visualKey = `${vehicle.typeId}|${companyLivery.primaryColor}|${companyLivery.secondaryColor}|${companyLivery.pattern}|${lod}`;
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

      entry.pose = pose;
      entry.moving = pose.moving;
      entry.model.position.set(pose.worldX, pose.worldY, pose.worldZ);
      entry.model.rotation.set(-pose.pitch, pose.yaw, 0, 'YXZ');
      entry.shadow.position.set(pose.worldX, pose.shadowY, pose.worldZ);
      entry.shadow.scale.setScalar(pose.shadowScale);
      entry.shadow.visible = true;

      const cargoKey = vehicle.units?.[0]?.cargo
        ? `${vehicle.units[0].cargo.typeId}:${vehicle.units[0].cargo.amount}`
        : '-';
      if (cargoKey !== entry.cargoKey) {
        applyAircraftCargo(entry.model, vehicle);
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

  // Advance the animation clock. Propellers on moving aircraft spin.
  advance(dt: number): void {
    if (!isFiniteNumber(dt) || dt <= 0) return;
    this.elapsed += dt;
    const rate = dt * AIRCRAFT_FLIGHT_STYLE.propSpinRate;
    for (const entry of this.entries.values()) {
      if (!entry.moving) continue;
      for (const prop of entry.propellers) prop.rotation.z += rate;
    }
  }

  // Remove and free every aircraft model and shadow and detach the layer from its parent.
  dispose(): void {
    for (const entry of this.entries.values()) this.clearEntry(entry);
    this.entries.clear();
    this.group.clear();
    this.group.removeFromParent();
  }
}
