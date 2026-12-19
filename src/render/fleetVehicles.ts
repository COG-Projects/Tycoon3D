import * as THREE from 'three';
import { getCargoType } from '../data/cargoTypes';
import {
  getTruckLiveryColors,
  getVehicleLiveryColors,
  type CompanyLivery,
  type LiveryPattern,
} from '../data/vehicles/liveries';
import { AIRCRAFT_VEHICLE_TYPES } from '../data/vehicles/aircraft';
import { RAIL_VEHICLE_TYPES } from '../data/vehicles/railRoster';
import { SHIP_VEHICLE_TYPES } from '../data/vehicles/ships';
import { ALL_TRUCK_TYPES } from '../data/vehicles/stage3';
import type { TransportKind, VehicleType } from '../data/vehicles/types';
import type { VehicleState } from '../sim/fleet/types';
import { findTruckMirror } from '../sim/fleet/state';
import type { Simulation } from '../sim/simulation';
import type { GameState, TileCoord } from '../sim/types';
import { TILE_SIZE, WATER_LEVEL } from './constants';
import { tileCenterX, tileCenterZ, tileTopY } from './coords';
import {
  AIRCRAFT_FLIGHT_STYLE,
  applyAircraftCargo,
  createAircraftModel,
  getAircraftType,
} from './models/aircraft';
import {
  createShipModel,
  getShipTypeById,
  updateShipModelCargo,
  updateShipWake,
} from './models/ship';
import {
  TRAIN_MODEL_STYLE,
  applyTrainCargo,
  createTrainModel,
  sampleTrainSway,
} from './models/train';
import { ALL_TRUCK_MODEL_SPECS, createFullTruckModel } from './models/truck/stage3';
import { readCompanyLivery } from './truck';

// VIS-025 live fleet vehicle rendering, wired for VIS-027.
//
// The fleet renderer draws one mesh per live fleet vehicle from the simulation state,
// not only the legacy single truck. Trucks reuse the accepted truck models
// (VIS-002/VEH-011); trains, ships and aircraft use their accepted parametric models
// (VIS-021/022/023) with animation and cargo fill. The small procedural fallback stays
// exported and is used only for unknown or malformed vehicle type ids. Company livery
// colors and the live cargo state are applied to each mesh. The selected fleet vehicle
// gets a highlight ring and beacon.
//
// In the live renderer, non-truck vehicles are drawn by the accepted train, ship and
// aircraft layers; FleetVehicleRenderer then keeps position proxies for picking, counts
// and the selection marker instead of drawing a second model.
//
// The legacy single truck mirror in state.vehicles is skipped here because the renderer
// already draws state.truck as its own mesh; that keeps one mesh per vehicle.

const VEHICLE_TYPES_BY_ID = new Map<string, VehicleType>();
for (const list of [ALL_TRUCK_TYPES, RAIL_VEHICLE_TYPES, AIRCRAFT_VEHICLE_TYPES, SHIP_VEHICLE_TYPES]) {
  for (const type of list) if (!VEHICLE_TYPES_BY_ID.has(type.id)) VEHICLE_TYPES_BY_ID.set(type.id, type);
}

export const FLEET_SELECTION_RING_RADIUS = 0.46;

export interface FleetVehicleColors {
  readonly cabColor: number;
  readonly boxColor: number;
  readonly pattern: LiveryPattern;
}

export interface FleetVehiclePose {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldZ: number;
  readonly yaw: number;
  readonly moving: boolean;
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

// Livery colors for one fleet vehicle. Trucks use the company cab and box colors; trains,
// planes and boats use the company primary with the type accent. Unknown types fall back
// to the raw company livery colors.
export function readFleetVehicleColors(vehicle: VehicleState, livery: CompanyLivery): FleetVehicleColors {
  const type = VEHICLE_TYPES_BY_ID.get(vehicle.typeId);
  if (type && type.transport === 'truck') {
    const colors = getTruckLiveryColors(livery, type);
    return { cabColor: colors.cabColor, boxColor: colors.boxColor, pattern: colors.pattern };
  }
  if (type) {
    const colors = getVehicleLiveryColors(livery, type);
    return {
      cabColor: colors.primaryColor,
      boxColor: colors.secondaryColor,
      pattern: colors.pattern,
    };
  }
  return { cabColor: livery.primaryColor, boxColor: livery.secondaryColor, pattern: livery.pattern };
}

// World pose of a fleet vehicle, matching the camera follow leg interpolation. Driving
// vehicles glide between the two road tile heights; stopped vehicles stand on their tile.
// Returns null when the vehicle has no valid tile inside the map.
export function readFleetVehiclePose(
  vehicle: VehicleState,
  state: Pick<GameState, 'mapSize' | 'heights'>,
): FleetVehiclePose | null {
  if (!vehicle || !isTileCoord(vehicle.tile)) return null;
  const size = state.mapSize;
  if (!Number.isInteger(size) || size < 1) return null;
  const heights = state.heights;
  let fromX = vehicle.tile.x;
  let fromY = vehicle.tile.y;
  let toX = fromX;
  let toY = fromY;
  let progress = 0;
  let dirX = isFiniteNumber(vehicle.lastDir?.dx) ? vehicle.lastDir.dx : 0;
  let dirY = isFiniteNumber(vehicle.lastDir?.dy) ? vehicle.lastDir.dy : 0;

  if (
    vehicle.status === 'driving' &&
    Array.isArray(vehicle.path) &&
    vehicle.path.length >= 2 &&
    Number.isInteger(vehicle.pathIndex) &&
    vehicle.pathIndex >= 0 &&
    vehicle.pathIndex < vehicle.path.length - 1
  ) {
    const from = vehicle.path[vehicle.pathIndex];
    const to = vehicle.path[vehicle.pathIndex + 1];
    if (isTileCoord(from) && isTileCoord(to)) {
      fromX = from.x;
      fromY = from.y;
      toX = to.x;
      toY = to.y;
      progress = clamp(isFiniteNumber(vehicle.progress) ? vehicle.progress : 0, 0, 1);
      dirX = toX - fromX;
      dirY = toY - fromY;
    }
  }

  if (!inBounds(fromX, fromY, size) || !inBounds(toX, toY, size)) return null;
  const poseX = fromX + (toX - fromX) * progress;
  const poseY = fromY + (toY - fromY) * progress;
  const groundAt = (x: number, y: number): number => {
    const h = heights && heights[y * size + x];
    if (!isFiniteNumber(h)) return 0;
    return h > 0 ? tileTopY(h) : WATER_LEVEL;
  };
  const fromGround = groundAt(fromX, fromY);
  const toGround = groundAt(toX, toY);
  const worldY = fromGround + (toGround - fromGround) * progress;
  const yaw = dirX !== 0 || dirY !== 0 ? Math.atan2(dirX, dirY) : 0;
  return {
    worldX: tileCenterX(poseX, size),
    worldY,
    worldZ: tileCenterZ(poseY, size),
    yaw,
    moving: vehicle.status === 'driving',
  };
}

function inBounds(x: number, y: number, size: number): boolean {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < size && y < size;
}

function cargoColorOf(vehicle: VehicleState): string | null {
  for (const unit of vehicle.units) {
    if (unit && unit.cargo && typeof unit.cargo.typeId === 'string' && unit.cargo.amount > 0) {
      return unit.cargo.typeId;
    }
  }
  return null;
}

function safeCargoColor(cargoTypeId: string | null): number | null {
  if (cargoTypeId === null) return null;
  try {
    return getCargoType(cargoTypeId).color;
  } catch {
    // Unknown cargo ids in a malformed save keep the livery box color.
    return null;
  }
}

function createAlertMarker(parent: THREE.Group, y: number): THREE.Mesh {
  const alert = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.12),
    new THREE.MeshBasicMaterial({ color: 0xff3b30 }),
  );
  alert.name = 'alert';
  alert.position.set(0, y, 0);
  alert.visible = false;
  parent.add(alert);
  return alert;
}

function addBox(
  parent: THREE.Group,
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

// Small procedural fallback mesh for vehicles that have no dedicated model yet.
// Conventions match the truck models: +Z is the front, 'cab' uses the primary color,
// 'cargo' uses the box color and 'alert' is the hidden help marker.
export function createFallbackVehicleModel(
  transport: TransportKind,
  colors: FleetVehicleColors,
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'fleet-model';
  const cabMat = new THREE.MeshLambertMaterial({ color: colors.cabColor });
  const boxMat = new THREE.MeshLambertMaterial({ color: colors.boxColor });
  const darkMat = new THREE.MeshLambertMaterial({ color: 0x2a2d31 });

  switch (transport) {
    case 'truck': {
      addBox(group, 'chassis', [0.42, 0.09, 0.8], [0, 0.17, 0], darkMat);
      addBox(group, 'cargo', [0.48, 0.4, 0.46], [0, 0.42, -0.15], boxMat);
      addBox(group, 'cab', [0.44, 0.34, 0.28], [0, 0.38, 0.25], cabMat);
      createAlertMarker(group, 1.05);
      break;
    }
    case 'train': {
      addBox(group, 'chassis', [0.46, 0.1, 0.94], [0, 0.14, 0], darkMat);
      addBox(group, 'cab', [0.44, 0.34, 0.32], [0, 0.38, 0.26], cabMat);
      addBox(group, 'cargo', [0.46, 0.34, 0.46], [0, 0.38, -0.2], boxMat);
      createAlertMarker(group, 0.98);
      break;
    }
    case 'plane': {
      addBox(group, 'cab', [0.28, 0.24, 0.86], [0, 0.34, 0.04], cabMat);
      addBox(group, 'wing', [0.96, 0.05, 0.26], [0, 0.32, 0.02], cabMat);
      addBox(group, 'tail', [0.34, 0.04, 0.16], [0, 0.42, -0.38], cabMat);
      addBox(group, 'cargo', [0.24, 0.18, 0.3], [0, 0.3, 0.14], boxMat);
      createAlertMarker(group, 0.82);
      break;
    }
    case 'boat': {
      addBox(group, 'chassis', [0.5, 0.2, 0.96], [0, 0.18, 0], darkMat);
      addBox(group, 'cab', [0.42, 0.14, 0.26], [0, 0.35, 0.26], cabMat);
      addBox(group, 'cargo', [0.38, 0.18, 0.44], [0, 0.36, -0.14], boxMat);
      createAlertMarker(group, 0.92);
      break;
    }
  }
  return group;
}

function companyLiveryFor(colors: FleetVehicleColors, livery?: CompanyLivery): CompanyLivery {
  if (livery) return livery;
  return {
    liveryId: 'fleet',
    primaryColor: colors.cabColor,
    secondaryColor: colors.boxColor,
    pattern: colors.pattern,
    colorBlindSafe: false,
  };
}

function unitCargoKey(vehicle: VehicleState): string {
  if (!Array.isArray(vehicle.units)) return '';
  return vehicle.units
    .map((unit) => (unit && unit.cargo ? `${unit.cargo.typeId}:${unit.cargo.amount}` : '-'))
    .join('|');
}

function shipCargoState(
  vehicle: VehicleState,
  capacity: number,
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
    const cap = capacity > 0 ? capacity : 1;
    return { fill: clamp(unit.cargo.amount / cap, 0, 1), color };
  }
  return { fill: 0, color: null };
}

// Build the model for one fleet vehicle. Trucks use the accepted full truck models;
// trains, ships and aircraft use their accepted parametric models. The procedural
// fallback is kept for unknown or malformed type ids only.
export function createFleetVehicleModel(
  vehicle: VehicleState,
  colors: FleetVehicleColors,
  livery?: CompanyLivery,
): THREE.Group {
  let model: THREE.Group | null = null;
  const fleetLivery = companyLiveryFor(colors, livery);
  if (vehicle.transport === 'truck' && ALL_TRUCK_MODEL_SPECS[vehicle.typeId]) {
    model = createFullTruckModel(vehicle.typeId, {
      cabColor: colors.cabColor,
      boxColor: colors.boxColor,
    });
  } else if (vehicle.transport === 'train') {
    const trainModel = createTrainModel(vehicle, fleetLivery);
    if (trainModel.userData.unitCount > 0) model = trainModel;
  } else if (vehicle.transport === 'plane' && getAircraftType(vehicle.typeId)) {
    model = createAircraftModel(vehicle, fleetLivery);
  } else if (vehicle.transport === 'boat') {
    const shipType = getShipTypeById(vehicle.typeId);
    if (shipType) {
      model = createShipModel(shipType, { livery: fleetLivery, lod: 'high' });
      const cargo = shipCargoState(vehicle, shipType.capacity);
      updateShipModelCargo(model, cargo.fill, cargo.color);
    }
  }
  if (!model) model = createFallbackVehicleModel(vehicle.transport, colors);
  model.name = 'fleet-model';
  return model;
}

// Visual key for one fleet vehicle. A change rebuilds the mesh; pose and cargo updates
// only move or recolor the existing mesh.
export function fleetVehicleVisualKey(
  vehicle: VehicleState,
  colors: FleetVehicleColors,
): string {
  // Include the full unit type sequence so a refit of a non-lead unit rebuilds the model.
  const unitTypes = Array.isArray(vehicle.units)
    ? vehicle.units.map((unit) => unit.typeId).join(',')
    : '';
  return [
    vehicle.transport,
    vehicle.typeId,
    unitTypes,
    colors.cabColor,
    colors.boxColor,
    colors.pattern,
  ].join('|');
}

function disposeGroup(group: THREE.Object3D): void {
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) entry.dispose();
    } else if (material) {
      material.dispose();
    }
  });
}

interface FleetVehicleEntry {
  readonly group: THREE.Group;
  readonly proxy: boolean;
  visualKey: string;
  boxColor: number;
  cargoTypeId: string | null | undefined;
  modelCargoKey: string | undefined;
}

export interface FleetVehicleRendererSyncOptions {
  // Skip trucks that the accepted instanced truck renderer draws instead.
  readonly skipTrucks?: boolean;
}

export interface FleetVehicleRendererOptions {
  // The live renderer draws non-truck vehicles with the accepted train, ship and aircraft
  // layers. FleetVehicleRenderer then keeps position proxies for picking and selection.
  readonly proxyNonTrucks?: boolean;
}

export class FleetVehicleRenderer {
  readonly group = new THREE.Group();
  private readonly entries = new Map<number, FleetVehicleEntry>();
  private readonly marker: THREE.Group;
  private readonly options: FleetVehicleRendererOptions;
  private selectedVehicleId: number | null = null;

  constructor(parent: THREE.Group, options: FleetVehicleRendererOptions = {}) {
    this.options = options;
    this.group.name = 'fleet-vehicles';
    parent.add(this.group);
    this.marker = this.createSelectionMarker();
    this.group.add(this.marker);
  }

  private createSelectionMarker(): THREE.Group {
    const marker = new THREE.Group();
    marker.name = 'fleet-selection-marker';
    marker.visible = false;
    const material = new THREE.MeshBasicMaterial({ color: 0xffd166, depthWrite: false });
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(FLEET_SELECTION_RING_RADIUS, 0.05, 8, 24),
      material,
    );
    ring.name = 'fleet-selection-ring';
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.07;
    marker.add(ring);
    const beacon = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.28, 4), material);
    beacon.name = 'fleet-selection-beacon';
    beacon.rotation.x = Math.PI;
    beacon.position.y = 1.5;
    marker.add(beacon);
    return marker;
  }

  get vehicleCount(): number {
    return this.entries.size;
  }

  get selectedId(): number | null {
    return this.selectedVehicleId;
  }

  getVehicleObject(vehicleId: number): THREE.Group | undefined {
    return this.entries.get(vehicleId)?.group;
  }

  setSelectedVehicle(vehicleId: number | null): void {
    if (typeof vehicleId !== 'number' || !Number.isInteger(vehicleId) || vehicleId <= 0) {
      this.selectedVehicleId = null;
    } else {
      this.selectedVehicleId = vehicleId;
    }
    this.updateSelection();
  }

  reset(): void {
    for (const entry of this.entries.values()) {
      this.group.remove(entry.group);
      disposeGroup(entry.group);
    }
    this.entries.clear();
    this.marker.visible = false;
  }

  // Free every vehicle mesh, the selection marker and detach the fleet group.
  dispose(): void {
    this.reset();
    disposeGroup(this.marker);
    this.group.remove(this.marker);
    this.group.removeFromParent();
    this.selectedVehicleId = null;
  }

  sync(
    sim: Simulation,
    livery?: CompanyLivery,
    timeSeconds: number = 0,
    options: FleetVehicleRendererSyncOptions = {},
  ): void {
    const state = sim.state;
    const companyLivery = livery ?? readCompanyLivery(state);
    const vehicles = Array.isArray(state.vehicles) ? state.vehicles : [];
    const mirror = findTruckMirror(state);
    const time = isFiniteNumber(timeSeconds) ? timeSeconds : 0;
    const proxyNonTrucks = !!this.options.proxyNonTrucks;
    const seen = new Set<number>();

    for (const vehicle of vehicles) {
      if (!vehicle || typeof vehicle.id !== 'number') continue;
      // The legacy single truck has its own mesh in the renderer; skip its mirror here.
      if (mirror && vehicle.id === mirror.id) continue;
      if (options.skipTrucks && vehicle.transport === 'truck') continue;
      const pose = readFleetVehiclePose(vehicle, state);
      if (!pose) continue;
      seen.add(vehicle.id);
      const colors = readFleetVehicleColors(vehicle, companyLivery);
      const visualKey = fleetVehicleVisualKey(vehicle, colors);
      let entry = this.entries.get(vehicle.id);
      if (entry && entry.visualKey !== visualKey) {
        this.group.remove(entry.group);
        disposeGroup(entry.group);
        this.entries.delete(vehicle.id);
        entry = undefined;
      }
      if (!entry) {
        const proxy = proxyNonTrucks && vehicle.transport !== 'truck';
        const group = new THREE.Group();
        group.name = `fleet-vehicle:${vehicle.id}`;
        if (!proxy) group.add(createFleetVehicleModel(vehicle, colors, companyLivery));
        group.userData = {
          vehicleId: vehicle.id,
          transport: vehicle.transport,
          typeId: vehicle.typeId,
          proxy,
        };
        this.group.add(group);
        entry = {
          group,
          proxy,
          visualKey,
          boxColor: colors.boxColor,
          cargoTypeId: undefined,
          modelCargoKey: undefined,
        };
        this.entries.set(vehicle.id, entry);
      }
      entry.group.position.set(pose.worldX, pose.worldY, pose.worldZ);
      entry.group.rotation.y = pose.yaw;

      if (!entry.proxy) {
        const model = entry.group.getObjectByName('fleet-model') as THREE.Group | null;
        if (vehicle.transport === 'truck') {
          // Cargo state: the cargo body takes the live cargo type color; empty cargo keeps
          // the livery box color. This recolors the existing mesh without a rebuild.
          const cargoTypeId = cargoColorOf(vehicle);
          if (cargoTypeId !== entry.cargoTypeId) {
            const cargoMesh = entry.group.getObjectByName('cargo');
            if (cargoMesh instanceof THREE.Mesh) {
              const material = cargoMesh.material as THREE.MeshLambertMaterial;
              const color = safeCargoColor(cargoTypeId) ?? entry.boxColor;
              material.color.setHex(color);
            }
            entry.cargoTypeId = cargoTypeId;
          }
          const alert = entry.group.getObjectByName('alert');
          if (alert) alert.visible = !!vehicle.alert;
        } else if (model && vehicle.transport === 'train') {
          // Cargo fill on wagons, wheel spin from trip distance and wagon sway.
          const cargoKey = unitCargoKey(vehicle);
          if (cargoKey !== entry.modelCargoKey) {
            applyTrainCargo(model, vehicle);
            entry.modelCargoKey = cargoKey;
          }
          const spin =
            (isFiniteNumber(vehicle.tripDistance) ? vehicle.tripDistance : 0) *
            (TILE_SIZE / TRAIN_MODEL_STYLE.wheelRadius);
          model.traverse((obj) => {
            if (obj.userData && obj.userData.wheel === true) obj.rotation.x = spin;
          });
          const unitCount =
            typeof model.userData.unitCount === 'number' ? model.userData.unitCount : 0;
          for (let i = 0; i < unitCount; i++) {
            const unitRoot = model.getObjectByName(`train-unit-${i}`);
            if (unitRoot) unitRoot.rotation.z = sampleTrainSway(time, i, pose.moving);
          }
        } else if (model && vehicle.transport === 'plane') {
          // Cargo fill panel and propeller spin while the plane moves.
          const cargoKey = unitCargoKey(vehicle);
          if (cargoKey !== entry.modelCargoKey) {
            applyAircraftCargo(model, vehicle);
            entry.modelCargoKey = cargoKey;
          }
          const prop = model.getObjectByName('aircraft-prop');
          if (prop && pose.moving) prop.rotation.z = time * AIRCRAFT_FLIGHT_STYLE.propSpinRate;
        } else if (model && vehicle.transport === 'boat') {
          // Cargo fill and wake while the ship moves.
          const cargoKey = unitCargoKey(vehicle);
          if (cargoKey !== entry.modelCargoKey) {
            const shipType = getShipTypeById(vehicle.typeId);
            if (shipType) {
              const cargo = shipCargoState(vehicle, shipType.capacity);
              updateShipModelCargo(model, cargo.fill, cargo.color);
            }
            entry.modelCargoKey = cargoKey;
          }
          updateShipWake(model, pose.moving, time + vehicle.id * 0.17);
        }
      }
      entry.group.userData.selected = vehicle.id === this.selectedVehicleId;
    }

    // Remove meshes for vehicles that left the fleet or lost a valid pose.
    for (const [id, entry] of [...this.entries]) {
      if (seen.has(id)) continue;
      this.group.remove(entry.group);
      disposeGroup(entry.group);
      this.entries.delete(id);
    }
    this.updateSelection();
  }

  private updateSelection(): void {
    const entry = this.selectedVehicleId !== null ? this.entries.get(this.selectedVehicleId) : undefined;
    if (!entry) {
      this.marker.visible = false;
      for (const item of this.entries.values()) item.group.userData.selected = false;
      return;
    }
    this.marker.position.copy(entry.group.position);
    this.marker.visible = true;
    for (const [id, item] of this.entries) item.group.userData.selected = id === this.selectedVehicleId;
  }
}
