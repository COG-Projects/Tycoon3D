import * as THREE from 'three';
import { getTruckType } from '../../../data/truckTypes';
import { findTruckMirror } from '../../../sim/fleet/state';
import type { Simulation } from '../../../sim/simulation';
import type { TruckPose } from '../../../sim/types';
import { TILE_SIZE } from '../../constants';
import { tileCenterX, tileCenterZ, tileTopY } from '../../coords';

// Visual-only truck animation: wheel spin, smooth yaw and steering, and suspension
// response to slopes and bumps. Every state value is interpolated from the current pose
// and local ground heights. The animator reads simulation data and only writes transforms
// on the visual truck group; it never changes simulation state.

export type TruckGroundSampler = (worldX: number, worldZ: number) => number;

export interface TruckAnimationInput {
  // Pose from Simulation.getTruckPose(), in tile coordinates. null hides motion.
  readonly pose: TruckPose | null;
  readonly mapSize: number;
  readonly heights: readonly number[];
  readonly moving?: boolean;
  readonly speedTilesPerSec?: number;
  // Seconds since the last frame. Clamped to 0..0.1 so a tab switch cannot jump the truck.
  readonly dt: number;
  // Optional exact ground height (for example surfaceHeightAt on the terrain surface).
  // Without it, heights are bilinearly sampled across tile centers.
  readonly groundAt?: TruckGroundSampler;
}

export interface TruckAnimationOptions {
  // Wheel objects to animate. When omitted, cylinder meshes in the truck group are used.
  readonly wheels?: readonly THREE.Object3D[];
  readonly wheelRadius?: number;
  readonly maxSteer?: number;
  readonly maxSuspension?: number;
  readonly yawDamping?: number;
  readonly tiltDamping?: number;
  readonly suspensionDamping?: number;
  readonly steerGain?: number;
  readonly loadTransfer?: number;
}

export interface TruckAnimationState {
  readonly yaw: number;
  readonly pitch: number;
  readonly roll: number;
  readonly y: number;
  readonly wheelSpin: number;
  readonly steer: number;
  readonly suspension: readonly number[];
  readonly speed: number;
  readonly moving: boolean;
}

interface WheelPart {
  readonly object: THREE.Object3D;
  readonly restX: number;
  readonly restY: number;
  readonly restZ: number;
  readonly front: boolean;
  readonly positiveX: boolean;
}

export const TRUCK_ANIMATION_DEFAULTS = Object.freeze({
  wheelRadius: 0.095,
  maxSteer: 0.55,
  maxSuspension: 0.045,
  yawDamping: 10,
  tiltDamping: 14,
  suspensionDamping: 16,
  steerGain: 0.9,
  loadTransfer: 0.012,
});

const TWO_PI = Math.PI * 2;
const MAX_DT = 0.1;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function shortestAngleDelta(from: number, to: number): number {
  let delta = (to - from) % TWO_PI;
  if (delta > Math.PI) delta -= TWO_PI;
  if (delta < -Math.PI) delta += TWO_PI;
  return delta;
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  if (dt <= 0) return current;
  const t = 1 - Math.exp(-lambda * dt);
  return current + (target - current) * t;
}

function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  if (dt <= 0) return current;
  return current + shortestAngleDelta(current, target) * (1 - Math.exp(-lambda * dt));
}

function isCylinderMesh(object: THREE.Object3D): boolean {
  const mesh = object as THREE.Mesh;
  if (!mesh.isMesh) return false;
  return (mesh.geometry as THREE.CylinderGeometry).type === 'CylinderGeometry';
}

function findWheelObjects(truck: THREE.Group): THREE.Object3D[] {
  const wheels: THREE.Object3D[] = [];
  truck.traverse((object) => {
    if (isCylinderMesh(object)) wheels.push(object);
  });
  return wheels;
}

function inferWheelRadius(wheels: readonly THREE.Object3D[]): number | null {
  for (const wheel of wheels) {
    const mesh = wheel as THREE.Mesh;
    if (!mesh.isMesh) continue;
    mesh.geometry.computeBoundingBox();
    const box = mesh.geometry.boundingBox;
    if (!box) continue;
    const radius = (box.max.y - box.min.y) / 2;
    if (Number.isFinite(radius) && radius > 0) return radius;
  }
  return null;
}

// Wrap body parts in a child group so suspension bob can move the chassis independently
// of the wheels. Works when the wheels are direct children of the truck group.
function wrapTruckBody(truck: THREE.Group, wheels: readonly THREE.Object3D[]): THREE.Group | null {
  if (wheels.length === 0) return null;
  if (!wheels.every((wheel) => wheel.parent === truck)) return null;
  const body = new THREE.Group();
  body.name = 'truck-animation-body';
  for (const child of [...truck.children]) {
    if (wheels.includes(child)) continue;
    body.add(child);
  }
  truck.add(body);
  return body;
}

// Bilinear height through tile centers. Works for any map size and never writes heights.
function sampleHeightGrid(
  heights: readonly number[],
  mapSize: number,
  worldX: number,
  worldZ: number,
): number {
  if (!Number.isFinite(mapSize) || mapSize <= 0 || heights.length === 0) return 0;
  const max = mapSize - 1;
  const fx = clamp(worldX / TILE_SIZE + mapSize / 2 - 0.5, 0, max);
  const fz = clamp(worldZ / TILE_SIZE + mapSize / 2 - 0.5, 0, max);
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(max, x0 + 1);
  const z1 = Math.min(max, z0 + 1);
  const u = fx - x0;
  const v = fz - z0;
  const heightAt = (x: number, z: number): number => {
    const raw = heights[z * mapSize + x];
    return tileTopY(Number.isFinite(raw) ? Math.max(0, raw) : 0);
  };
  const north = heightAt(x0, z0) + (heightAt(x1, z0) - heightAt(x0, z0)) * u;
  const south = heightAt(x0, z1) + (heightAt(x1, z1) - heightAt(x0, z1)) * u;
  return north + (south - north) * v;
}

function average(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

export class TruckAnimator {
  readonly truck: THREE.Group;
  readonly body: THREE.Group | null;
  readonly wheels: readonly THREE.Object3D[];

  private readonly parts: WheelPart[];
  private readonly radius: number;
  private readonly maxSteer: number;
  private readonly maxSuspension: number;
  private readonly yawDamping: number;
  private readonly tiltDamping: number;
  private readonly suspensionDamping: number;
  private readonly steerGain: number;
  private readonly loadTransfer: number;
  private readonly wheelBase: number;
  private readonly trackWidth: number;

  private currentYaw = 0;
  private currentPitch = 0;
  private currentRoll = 0;
  private currentY = 0;
  private currentSteer = 0;
  private spin = 0;
  private suspension: number[];
  private speed = 0;
  private moving = false;
  private initialized = false;

  constructor(truck: THREE.Group, options: TruckAnimationOptions = {}) {
    this.truck = truck;
    const wheelObjects = options.wheels ? [...options.wheels] : findWheelObjects(truck);
    this.wheels = Object.freeze(wheelObjects);
    this.body = wrapTruckBody(truck, wheelObjects);

    const restXs = wheelObjects.map((wheel) => wheel.position.x);
    const restZs = wheelObjects.map((wheel) => wheel.position.z);
    const minX = restXs.length > 0 ? Math.min(...restXs) : -0.24;
    const maxX = restXs.length > 0 ? Math.max(...restXs) : 0.24;
    const minZ = restZs.length > 0 ? Math.min(...restZs) : -0.22;
    const maxZ = restZs.length > 0 ? Math.max(...restZs) : 0.25;
    const midX = (minX + maxX) / 2;
    const midZ = (minZ + maxZ) / 2;
    this.trackWidth = Math.max(0.01, maxX - minX);
    this.wheelBase = Math.max(0.01, maxZ - minZ);

    this.parts = wheelObjects.map((object) => ({
      object,
      restX: object.position.x,
      restY: object.position.y,
      restZ: object.position.z,
      front: object.position.z >= midZ,
      positiveX: object.position.x >= midX,
    }));
    this.suspension = this.parts.map(() => 0);

    const inferredRadius = inferWheelRadius(wheelObjects);
    this.radius =
      options.wheelRadius !== undefined && Number.isFinite(options.wheelRadius) && options.wheelRadius > 0
        ? options.wheelRadius
        : (inferredRadius ?? TRUCK_ANIMATION_DEFAULTS.wheelRadius);
    this.maxSteer = Math.max(0, options.maxSteer ?? TRUCK_ANIMATION_DEFAULTS.maxSteer);
    this.maxSuspension = Math.max(0, options.maxSuspension ?? TRUCK_ANIMATION_DEFAULTS.maxSuspension);
    this.yawDamping = Math.max(0, options.yawDamping ?? TRUCK_ANIMATION_DEFAULTS.yawDamping);
    this.tiltDamping = Math.max(0, options.tiltDamping ?? TRUCK_ANIMATION_DEFAULTS.tiltDamping);
    this.suspensionDamping = Math.max(
      0,
      options.suspensionDamping ?? TRUCK_ANIMATION_DEFAULTS.suspensionDamping,
    );
    this.steerGain = Math.max(0, options.steerGain ?? TRUCK_ANIMATION_DEFAULTS.steerGain);
    this.loadTransfer = Math.max(0, options.loadTransfer ?? TRUCK_ANIMATION_DEFAULTS.loadTransfer);

    truck.rotation.order = 'YXZ';
    for (const part of this.parts) part.object.rotation.order = 'YXZ';
  }

  get state(): TruckAnimationState {
    return Object.freeze({
      yaw: this.currentYaw,
      pitch: this.currentPitch,
      roll: this.currentRoll,
      y: this.currentY,
      wheelSpin: this.spin,
      steer: this.currentSteer,
      suspension: Object.freeze([...this.suspension]),
      speed: this.speed,
      moving: this.moving,
    });
  }

  // Advance one visual frame from pose and ground data. The same input dt gives the same
  // visual state; simulation state is read only through the caller.
  update(input: TruckAnimationInput): TruckAnimationState {
    const pose = input.pose;
    if (!pose) {
      this.moving = false;
      this.speed = 0;
      return this.state;
    }

    const rawDt = Number.isFinite(input.dt) ? input.dt : 0;
    const dt = clamp(rawDt, 0, MAX_DT);
    this.moving = !!input.moving;
    const speedInput = input.speedTilesPerSec;
    this.speed =
      this.moving && typeof speedInput === 'number' && Number.isFinite(speedInput)
        ? Math.max(0, speedInput)
        : 0;

    const targetYaw =
      pose.dirX !== 0 || pose.dirY !== 0 ? Math.atan2(pose.dirX, pose.dirY) : this.currentYaw;
    const first = !this.initialized;
    let yaw = first
      ? targetYaw
      : dampAngle(this.currentYaw, targetYaw, this.yawDamping, dt);
    yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));

    const px = tileCenterX(pose.x, input.mapSize);
    const pz = tileCenterZ(pose.y, input.mapSize);
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const fallbackSample = (x: number, z: number): number =>
      sampleHeightGrid(input.heights, input.mapSize, x, z);
    const groundAt = (lx: number, lz: number): number => {
      const wx = px + lx * cos + lz * sin;
      const wz = pz - lx * sin + lz * cos;
      const sampled = input.groundAt ? input.groundAt(wx, wz) : fallbackSample(wx, wz);
      return Number.isFinite(sampled) ? sampled : fallbackSample(wx, wz);
    };

    const contacts =
      this.parts.length > 0
        ? this.parts.map((part) => ({
            lx: part.restX,
            lz: part.restZ,
            front: part.front,
            positiveX: part.positiveX,
            ground: groundAt(part.restX, part.restZ),
          }))
        : [
            { lx: -this.trackWidth / 2, lz: this.wheelBase / 2, front: true, positiveX: false },
            { lx: this.trackWidth / 2, lz: this.wheelBase / 2, front: true, positiveX: true },
            { lx: -this.trackWidth / 2, lz: -this.wheelBase / 2, front: false, positiveX: false },
            { lx: this.trackWidth / 2, lz: -this.wheelBase / 2, front: false, positiveX: true },
          ].map((contact) => ({ ...contact, ground: groundAt(contact.lx, contact.lz) }));

    const originGround = groundAt(0, 0);
    const meanGround = average(contacts.map((contact) => contact.ground)) ?? originGround;
    const frontGround =
      average(contacts.filter((contact) => contact.front).map((contact) => contact.ground)) ??
      meanGround;
    const rearGround =
      average(contacts.filter((contact) => !contact.front).map((contact) => contact.ground)) ??
      meanGround;
    const plusXGround =
      average(
        contacts.filter((contact) => contact.positiveX).map((contact) => contact.ground),
      ) ?? meanGround;
    const minusXGround =
      average(
        contacts.filter((contact) => !contact.positiveX).map((contact) => contact.ground),
      ) ?? meanGround;

    const slopeZ = (frontGround - rearGround) / this.wheelBase;
    const slopeX = (plusXGround - minusXGround) / this.trackWidth;
    const pitchTarget = -Math.atan(slopeZ);
    const rollTarget = Math.atan(slopeX);
    const yTarget = originGround;

    const suspensionTargets = this.parts.map((_, index) => {
      const contact = contacts[index];
      const plane = originGround + slopeX * contact.lx + slopeZ * contact.lz;
      const residual = contact.ground - plane;
      const load =
        -(contact.front ? 1 : -1) * slopeZ * this.loadTransfer +
        -(contact.positiveX ? 1 : -1) * slopeX * this.loadTransfer;
      return clamp(residual * 0.5 + load, -this.maxSuspension, this.maxSuspension);
    });

    if (first) {
      this.currentYaw = yaw;
      this.currentPitch = pitchTarget;
      this.currentRoll = rollTarget;
      this.currentY = yTarget;
      this.currentSteer = 0;
      this.suspension = suspensionTargets;
      this.initialized = true;
    } else {
      const tiltAlpha = dt > 0 ? 1 - Math.exp(-this.tiltDamping * dt) : 0;
      this.currentYaw = yaw;
      this.currentPitch += (pitchTarget - this.currentPitch) * tiltAlpha;
      this.currentRoll += (rollTarget - this.currentRoll) * tiltAlpha;
      this.currentY = damp(this.currentY, yTarget, this.tiltDamping, dt);
      this.suspension = this.suspension.map((current, index) =>
        damp(current, suspensionTargets[index] ?? 0, this.suspensionDamping, dt),
      );
      const yawError = shortestAngleDelta(yaw, targetYaw);
      const steerTarget = this.moving
        ? clamp(yawError * this.steerGain, -this.maxSteer, this.maxSteer)
        : 0;
      this.currentSteer = damp(this.currentSteer, steerTarget, this.yawDamping * 1.2, dt);
    }

    if (this.moving && this.speed > 0 && dt > 0) {
      this.spin = (this.spin + (this.speed * dt) / this.radius) % TWO_PI;
    }

    this.truck.position.set(px, this.currentY, pz);
    this.truck.rotation.set(this.currentPitch, this.currentYaw, this.currentRoll, 'YXZ');
    if (this.body) {
      const averageSuspension = average(this.suspension) ?? 0;
      this.body.position.y = -averageSuspension * 0.5;
    }
    for (let i = 0; i < this.parts.length; i++) {
      const part = this.parts[i];
      const offset = this.suspension[i] ?? 0;
      part.object.position.y = part.restY + offset;
      part.object.rotation.set(this.spin, part.front ? this.currentSteer : 0, 0, 'YXZ');
    }
    return this.state;
  }

  // Convenience adapter for the live Simulation facade. Reads sim.state and getTruckPose()
  // only; the simulation is never ticked or changed here.
  updateFromSimulation(
    sim: Simulation,
    dt: number,
    options: { groundAt?: TruckGroundSampler; speedTilesPerSec?: number } = {},
  ): TruckAnimationState {
    // Truck data comes from the live truck's fleet vehicle in state.vehicles.
    const truck = findTruckMirror(sim.state);
    if (!truck) {
      return this.update({
        pose: null,
        mapSize: sim.state.mapSize,
        heights: sim.state.heights,
        dt,
      });
    }
    const moving = truck.status === 'driving';
    const speed =
      moving && options.speedTilesPerSec === undefined
        ? getTruckType(truck.typeId).speedTilesPerSec
        : options.speedTilesPerSec;
    return this.update({
      pose: sim.getTruckPose(),
      mapSize: sim.state.mapSize,
      heights: sim.state.heights,
      moving,
      speedTilesPerSec: speed,
      dt,
      groundAt: options.groundAt,
    });
  }
}
