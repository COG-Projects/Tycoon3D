import { findTruckMirror } from '../../sim/fleet/state';
import type { VehicleState } from '../../sim/fleet/types';
import type { Simulation } from '../../sim/simulation';
import type { GameState, TileCoord } from '../../sim/types';
import { CameraRig } from '../cameraRig';
import { WATER_LEVEL } from '../constants';
import { tileCenterX, tileCenterZ, tileTopY } from '../coords';

// VIS-010 camera follow and top-down mode.
//
// The controller wraps the existing CameraRig (it never rebuilds the camera) and adds:
// - Follow: the camera target locks onto a selected vehicle (a fleet vehicle by ID, or the
//   live truck vehicle when no ID is given). The first update snaps the target to the truck;
//   later updates ease the target toward the moving truck so the view stays smooth. Orbit and
//   zoom stay free around the truck. If the vehicle disappears, follow releases cleanly and the
//   camera stays where it was.
// - Top-down view: a north-up, near-vertical camera (pitch close to straight down, yaw locked
//   to 0). The saved orbit yaw and pitch come back when the player returns to orbit. Top-down
//   needs no orbit input at all: panning moves along the map axes (W = north, D = east), zoom
//   and follow still work, and orbit drags are ignored so clicks reach the map. The lock is
//   enforced on every update, even if something else changed yaw or pitch.
// - Free orbit: when not following and not top-down, keyboard and drag input pass straight
//   through to the CameraRig. Orbit input works around a followed truck too.
//
// `readFollowTarget(sim, vehicleId)` is pure: it reads the simulation state and returns the
// vehicle world position (with the ground height interpolated along the current driving leg)
// without changing the simulation.

export type CameraViewMode = 'orbit' | 'topDown';

export interface FollowTarget {
  // Fleet vehicle ID, or null for the default live truck.
  readonly vehicleId: number | null;
  readonly name: string;
  // Tile the vehicle is on (the start tile of the current leg while driving).
  readonly tile: TileCoord;
  // Tile-space position, where the center of tile (x, y) is the point (x, y).
  readonly poseX: number;
  readonly poseY: number;
  // World position of the camera focus point (ground height plus the look height).
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly dirX: number;
  readonly dirY: number;
}

export const CAMERA_FOLLOW_DEFAULTS = Object.freeze({
  // Near-vertical pitch. cos(pitch) stays positive so lookAt keeps a stable north-up frame.
  topDownPitch: Math.PI / 2 - 0.02,
  topDownYaw: 0,
  // Camera focus height above the vehicle ground.
  lookHeight: 0.7,
  // Exponential catch-up rate per second for the follow target.
  followSmoothing: 12,
  maxStepSeconds: 0.25,
});

export const TOP_DOWN_PITCH = CAMERA_FOLLOW_DEFAULTS.topDownPitch;
export const TOP_DOWN_YAW = CAMERA_FOLLOW_DEFAULTS.topDownYaw;
export const FOLLOW_LOOK_HEIGHT = CAMERA_FOLLOW_DEFAULTS.lookHeight;

const PAN_KEYS: readonly string[] = [
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowLeft',
  'ArrowDown',
  'ArrowRight',
];

const ORBIT_KEYS: readonly string[] = ['KeyQ', 'KeyE', 'KeyZ', 'KeyX'];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isTileCoord(value: unknown): value is TileCoord {
  if (!value || typeof value !== 'object') return false;
  const tile = value as { x?: unknown; y?: unknown };
  return (
    typeof tile.x === 'number' &&
    Number.isInteger(tile.x) &&
    typeof tile.y === 'number' &&
    Number.isInteger(tile.y)
  );
}

export interface VehicleTilePose {
  readonly x: number;
  readonly y: number;
  readonly dirX: number;
  readonly dirY: number;
  readonly from: TileCoord;
  readonly to: TileCoord;
  readonly progress: number;
}

function stillPose(tile: TileCoord, lastDir: { dx?: unknown; dy?: unknown } | null | undefined): VehicleTilePose {
  const from = { x: tile.x, y: tile.y };
  return {
    x: from.x,
    y: from.y,
    dirX: typeof lastDir?.dx === 'number' && Number.isFinite(lastDir.dx) ? lastDir.dx : 0,
    dirY: typeof lastDir?.dy === 'number' && Number.isFinite(lastDir.dy) ? lastDir.dy : 0,
    from,
    to: { x: tile.x, y: tile.y },
    progress: 0,
  };
}

// Read the vehicle pose: interpolate along the current driving leg, else stand on the tile.
function readPose(
  status: string,
  path: readonly TileCoord[] | undefined,
  pathIndex: number | undefined,
  progress: number | undefined,
  tile: TileCoord,
  lastDir: { dx?: unknown; dy?: unknown } | null | undefined,
): VehicleTilePose {
  if (
    status === 'driving' &&
    Array.isArray(path) &&
    path.length >= 2 &&
    typeof pathIndex === 'number' &&
    Number.isInteger(pathIndex) &&
    pathIndex >= 0 &&
    pathIndex < path.length - 1
  ) {
    const from = path[pathIndex];
    const to = path[pathIndex + 1];
    if (isTileCoord(from) && isTileCoord(to)) {
      const p = clamp(typeof progress === 'number' && Number.isFinite(progress) ? progress : 0, 0, 1);
      return {
        x: from.x + (to.x - from.x) * p,
        y: from.y + (to.y - from.y) * p,
        dirX: to.x - from.x,
        dirY: to.y - from.y,
        from: { x: from.x, y: from.y },
        to: { x: to.x, y: to.y },
        progress: p,
      };
    }
  }
  return stillPose(tile, lastDir);
}

// Tile-space pose of a fleet vehicle, read from fleet state only. A driving vehicle
// interpolates along its current leg; otherwise it stands on its tile facing lastDir.
export function readVehicleTilePose(vehicle: VehicleState): VehicleTilePose {
  return readPose(vehicle.status, vehicle.path, vehicle.pathIndex, vehicle.progress, vehicle.tile, vehicle.lastDir);
}

function groundHeightAt(heights: readonly number[] | undefined, size: number, tile: TileCoord): number {
  if (!Array.isArray(heights) || !Number.isInteger(size) || size < 1) return 0;
  if (tile.x < 0 || tile.y < 0 || tile.x >= size || tile.y >= size) return 0;
  const height = heights[tile.y * size + tile.x];
  if (typeof height !== 'number' || !Number.isFinite(height)) return 0;
  return height > 0 ? tileTopY(height) : WATER_LEVEL;
}

function buildFollowTarget(
  vehicleId: number | null,
  name: string,
  pose: VehicleTilePose,
  state: Pick<GameState, 'mapSize' | 'heights'>,
): FollowTarget {
  const size = state.mapSize;
  const heights = state.heights;
  const fromGround = groundHeightAt(heights, size, pose.from);
  const toGround = groundHeightAt(heights, size, pose.to);
  // Roads sit on flat pads, so gliding between the two tile heights matches the truck mesh.
  const ground = fromGround + (toGround - fromGround) * pose.progress;
  return Object.freeze({
    vehicleId,
    name,
    tile: Object.freeze({ x: pose.from.x, y: pose.from.y }),
    poseX: pose.x,
    poseY: pose.y,
    x: tileCenterX(pose.x, size),
    y: ground + FOLLOW_LOOK_HEIGHT,
    z: tileCenterZ(pose.y, size),
    dirX: pose.dirX,
    dirY: pose.dirY,
  });
}

// World focus point for a followed vehicle. Pass a fleet vehicle ID, or null / undefined for
// the live truck vehicle. Returns null when that vehicle does not exist or has no tile.
export function readFollowTarget(sim: Simulation, vehicleId: number | null = null): FollowTarget | null {
  const state = sim.state;
  if (!state || typeof state !== 'object') return null;

  if (vehicleId !== null) {
    if (!Number.isInteger(vehicleId) || vehicleId <= 0) return null;
    const vehicles: readonly VehicleState[] = Array.isArray(state.vehicles) ? state.vehicles : [];
    const vehicle = vehicles.find((entry) => entry && entry.id === vehicleId);
    if (!vehicle || !isTileCoord(vehicle.tile)) return null;
    const pose = readVehicleTilePose(vehicle);
    const name =
      typeof vehicle.name === 'string' && vehicle.name.trim().length > 0
        ? vehicle.name
        : `Vehicle ${vehicle.id}`;
    return buildFollowTarget(vehicle.id, name, pose, state);
  }

  const truck = findTruckMirror(state);
  if (!truck || !isTileCoord(truck.tile)) return null;
  const pose = readVehicleTilePose(truck);
  const name = typeof truck.name === 'string' && truck.name.trim().length > 0 ? truck.name : 'Truck';
  return buildFollowTarget(null, name, pose, state);
}

export interface CameraFollowOptions {
  // Follow catch-up rate per second. Invalid or non-positive values use the default.
  readonly smoothing?: number;
  // Near-vertical top-down pitch. Must be in (0, TOP_DOWN_PITCH]; other values use TOP_DOWN_PITCH.
  readonly topDownPitch?: number;
}

function filterKeys(keys: ReadonlySet<string>, allowed: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const code of allowed) {
    if (keys.has(code)) out.add(code);
  }
  return out;
}

// Camera follow, top-down and free-orbit controller for one CameraRig.
export class CameraFollowController {
  readonly rig: CameraRig;
  private readonly smoothing: number;
  private readonly topDownPitch: number;
  private viewMode: CameraViewMode = 'orbit';
  private savedYaw: number;
  private savedPitch: number;
  private isFollowing = false;
  private followId: number | null = null;
  private followInitialized = false;
  private latestTarget: FollowTarget | null = null;

  constructor(rig: CameraRig, options: CameraFollowOptions = {}) {
    this.rig = rig;
    const smoothing = options.smoothing;
    this.smoothing =
      typeof smoothing === 'number' && Number.isFinite(smoothing) && smoothing > 0
        ? smoothing
        : CAMERA_FOLLOW_DEFAULTS.followSmoothing;
    const pitch = options.topDownPitch;
    this.topDownPitch =
      typeof pitch === 'number' && Number.isFinite(pitch) && pitch > 0 && pitch <= TOP_DOWN_PITCH
        ? pitch
        : TOP_DOWN_PITCH;
    this.savedYaw = rig.yaw;
    this.savedPitch = rig.pitch;
  }

  get view(): CameraViewMode {
    return this.viewMode;
  }

  get isTopDown(): boolean {
    return this.viewMode === 'topDown';
  }

  get following(): boolean {
    return this.isFollowing;
  }

  // Followed fleet vehicle ID, or null when no vehicle is followed or the live truck is followed.
  get followVehicleId(): number | null {
    return this.followId;
  }

  // Last target read while following, or null when not following.
  get followTarget(): FollowTarget | null {
    return this.latestTarget;
  }

  get followSmoothing(): number {
    return this.smoothing;
  }

  get activeTopDownPitch(): number {
    return this.topDownPitch;
  }

  // Switch to the top-down view. Saves the current orbit yaw and pitch (once) so enterOrbit
  // restores them. Works from any state without any orbit input.
  enterTopDown(): CameraViewMode {
    if (this.viewMode === 'topDown') return this.viewMode;
    this.savedYaw = this.rig.yaw;
    this.savedPitch = this.rig.pitch;
    this.viewMode = 'topDown';
    this.rig.yaw = TOP_DOWN_YAW;
    this.rig.pitch = this.topDownPitch;
    this.applyRig();
    return this.viewMode;
  }

  // Return to free orbit with the yaw and pitch saved when top-down started.
  enterOrbit(): CameraViewMode {
    if (this.viewMode === 'orbit') return this.viewMode;
    this.viewMode = 'orbit';
    this.rig.yaw = this.savedYaw;
    this.rig.pitch = this.savedPitch;
    this.applyRig();
    return this.viewMode;
  }

  toggleTopDown(): CameraViewMode {
    return this.viewMode === 'topDown' ? this.enterOrbit() : this.enterTopDown();
  }

  // Follow a fleet vehicle by ID, or the live truck vehicle when vehicleId is null.
  // The camera snaps to the truck on the next update, then follows smoothly.
  followVehicle(vehicleId: number | null = null): boolean {
    if (vehicleId !== null && (!Number.isInteger(vehicleId) || vehicleId <= 0)) return false;
    if (this.isFollowing && this.followId === vehicleId) return true;
    this.isFollowing = true;
    this.followId = vehicleId;
    this.followInitialized = false;
    return true;
  }

  stopFollow(): void {
    this.isFollowing = false;
    this.followId = null;
    this.followInitialized = false;
    this.latestTarget = null;
  }

  // Follow the vehicle, or stop following when it is already the followed one.
  toggleFollow(vehicleId: number | null = null): boolean {
    if (this.isFollowing && this.followId === vehicleId) {
      this.stopFollow();
      return false;
    }
    return this.followVehicle(vehicleId);
  }

  // Orbit drag. Ignored in top-down view so the locked view stays usable for map clicks.
  orbitBy(dx: number, dy: number): boolean {
    if (this.viewMode === 'topDown') return false;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
    this.rig.orbitBy(dx, dy);
    return true;
  }

  // Pan by pixels. Ignored while following a truck; works in top-down (map-aligned, yaw 0).
  panByPixels(dx: number, dy: number, viewportHeight: number): boolean {
    if (this.isFollowing) return false;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(viewportHeight)) return false;
    this.rig.panByPixels(dx, dy, viewportHeight);
    return true;
  }

  zoomBy(deltaY: number): boolean {
    if (!Number.isFinite(deltaY)) return false;
    this.rig.zoomBy(deltaY);
    return true;
  }

  // Advance one frame: track the followed truck, apply keyboard input for the current view and
  // keep the top-down orientation locked. Returns the current follow target, or null.
  update(sim: Simulation, dt: number, keys?: ReadonlySet<string>): FollowTarget | null {
    const step =
      typeof dt === 'number' && Number.isFinite(dt) && dt > 0
        ? Math.min(dt, CAMERA_FOLLOW_DEFAULTS.maxStepSeconds)
        : 0;

    if (this.isFollowing) {
      const target = readFollowTarget(sim, this.followId);
      if (target === null) {
        // The selected vehicle is gone (sold or unloaded): release follow, keep the camera.
        this.stopFollow();
      } else {
        this.latestTarget = target;
        if (!this.followInitialized) {
          this.moveTargetTo(target.x, target.y, target.z);
          this.followInitialized = true;
        } else if (step > 0) {
          const factor = 1 - Math.exp(-this.smoothing * step);
          const cx = this.rig.target.x;
          const cy = this.rig.target.y;
          const cz = this.rig.target.z;
          this.moveTargetTo(
            cx + (target.x - cx) * factor,
            cy + (target.y - cy) * factor,
            cz + (target.z - cz) * factor,
          );
        }
      }
    }

    if (keys) {
      if (this.isFollowing) {
        // Keep the view on the truck; only orbit and tilt keys act while following.
        if (this.viewMode === 'orbit') this.rig.update(step, filterKeys(keys, ORBIT_KEYS));
      } else if (this.viewMode === 'topDown') {
        // Map-axis panning with yaw locked to 0; rotate and tilt keys are ignored.
        this.rig.update(step, filterKeys(keys, PAN_KEYS));
      } else {
        this.rig.update(step, new Set(keys));
      }
    }

    this.enforceTopDownLock();
    return this.isFollowing ? this.latestTarget : null;
  }

  private moveTargetTo(x: number, y: number, z: number): void {
    // Set the focus height first, then setTarget clamps x/z to the rig bounds and applies.
    this.rig.target.y = y;
    this.rig.setTarget(x, z);
  }

  private applyRig(): void {
    this.rig.setTarget(this.rig.target.x, this.rig.target.z);
  }

  private enforceTopDownLock(): void {
    if (this.viewMode !== 'topDown') return;
    let changed = false;
    if (this.rig.yaw !== TOP_DOWN_YAW) {
      this.rig.yaw = TOP_DOWN_YAW;
      changed = true;
    }
    if (this.rig.pitch !== this.topDownPitch) {
      this.rig.pitch = this.topDownPitch;
      changed = true;
    }
    if (changed) this.applyRig();
  }
}

export function createCameraFollowController(
  rig: CameraRig,
  options: CameraFollowOptions = {},
): CameraFollowController {
  return new CameraFollowController(rig, options);
}
