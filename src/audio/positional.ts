// Positional sound model for Tycoon 3D.
//
// Pure math only: it turns a camera pose into a listener, reads vehicle
// positions from simulation state and gives each source a pan (-1..1) and a
// distance gain (0..1). The runtime layer (positionalMix.ts) applies these
// values to Web Audio nodes. No Web Audio, DOM or timer calls live here.

import { LEVEL_HEIGHT, WATER_LEVEL } from '../render/constants';
import { tileCenterX, tileCenterZ } from '../render/coords';

export type PositionalVehicleKind = 'road' | 'rail' | 'water' | 'air';

export interface PositionalTuning {
  // Distance (world units) where the sound keeps full gain.
  readonly refDistance: number;
  // Distance where the sound is fully silent.
  readonly maxDistance: number;
  // Roll-off steepness between refDistance and maxDistance.
  readonly rolloff: number;
  // World height of the sound above its ground point.
  readonly yOffset: number;
  // Source level (0..1).
  readonly level: number;
  // How strongly left/right position moves the pan (0..1).
  readonly panWidth: number;
}

// Road is close and punchy, rail is long and carrying, water sits low and
// wide, air is high and distant. Values are world units (one tile = 1).
export const VEHICLE_KIND_TUNINGS: Record<PositionalVehicleKind, PositionalTuning> = Object.freeze({
  road: Object.freeze({ refDistance: 8, maxDistance: 85, rolloff: 1.15, yOffset: 0.35, level: 0.9, panWidth: 0.9 }),
  rail: Object.freeze({ refDistance: 12, maxDistance: 130, rolloff: 0.9, yOffset: 0.5, level: 1, panWidth: 0.8 }),
  water: Object.freeze({ refDistance: 14, maxDistance: 140, rolloff: 0.85, yOffset: 0.15, level: 0.8, panWidth: 0.75 }),
  air: Object.freeze({ refDistance: 18, maxDistance: 170, rolloff: 0.75, yOffset: 7, level: 0.75, panWidth: 0.7 }),
});

export const POSITIONAL_BOUNDS = Object.freeze({
  minPan: -1,
  maxPan: 1,
  minGain: 0,
  maxGain: 1,
  minDistance: 0,
  maxSources: 64,
  // Nearby sounds keep some left/right spread instead of snapping across the field.
  panSmoothingDistance: 2,
});

// Zoom distance bounds for the live camera rig (AUD-031). The world sound
// fades from full level at the near distance to silence at full zoom out.
export const POSITIONAL_ZOOM_BOUNDS = Object.freeze({
  minDistance: 6,
  maxDistance: 150,
  fadeStartDistance: 40,
  fadeEndDistance: 150,
});

// Smooth fade duration when the zoom level changes, in seconds.
export const ZOOM_FADE_SECONDS = 0.35;

// Listener pose: ear position plus the horizontal right and forward axes.
// distance is the camera zoom distance (6..150) when read from a live rig.
export interface ListenerPose {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rightX: number;
  readonly rightZ: number;
  readonly forwardX: number;
  readonly forwardZ: number;
  readonly distance?: number;
}

export interface PositionedSource {
  readonly id: string;
  readonly kind: PositionalVehicleKind;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly moving?: boolean;
}

export interface SpatialMixResult {
  // -1 = full left, 0 = center, 1 = full right.
  readonly pan: number;
  // Distance and kind gain, 0..1.
  readonly gain: number;
  // World distance from the listener to the source.
  readonly distance: number;
  // True when the source is inside maxDistance and still has gain.
  readonly audible: boolean;
}

function finite(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

// Map a transport kind to its positional family. Unknown values act like road.
export function kindForTransport(transport: unknown): PositionalVehicleKind {
  if (transport === 'train' || transport === 'rail') return 'rail';
  if (transport === 'boat' || transport === 'ship' || transport === 'water') return 'water';
  if (transport === 'plane' || transport === 'air') return 'air';
  return 'road';
}

// Smooth zoom fade factor for a camera distance: 1 near, 0 at full zoom out.
// Distances outside 6..150 are clamped to the rig bounds.
export function zoomFadeFactor(distance: unknown): number {
  if (typeof distance !== 'number' || !Number.isFinite(distance)) return 1;
  const d = clamp(
    distance,
    POSITIONAL_ZOOM_BOUNDS.minDistance,
    POSITIONAL_ZOOM_BOUNDS.maxDistance,
  );
  const start = POSITIONAL_ZOOM_BOUNDS.fadeStartDistance;
  const end = POSITIONAL_ZOOM_BOUNDS.fadeEndDistance;
  if (d <= start) return 1;
  if (d >= end) return 0;
  const t = clamp((d - start) / Math.max(0.0001, end - start), 0, 1);
  const smooth = t * t * (3 - 2 * t);
  return clamp(1 - smooth, 0, 1);
}

// Build a listener from a world position and a camera yaw. Yaw 0 looks north
// (-Z) with east (+X) on the right, matching CameraRig. An optional zoom
// distance is clamped to the rig's 6..150 range.
export function listenerFromPose(
  x: number,
  y: number,
  z: number,
  yaw = 0,
  distance?: number,
): ListenerPose {
  const a = finite(yaw, 0);
  const zoom =
    typeof distance === 'number' && Number.isFinite(distance)
      ? clamp(
          distance,
          POSITIONAL_ZOOM_BOUNDS.minDistance,
          POSITIONAL_ZOOM_BOUNDS.maxDistance,
        )
      : undefined;
  return Object.freeze({
    x: finite(x, 0),
    y: finite(y, 0),
    z: finite(z, 0),
    rightX: Math.cos(a),
    rightZ: -Math.sin(a),
    forwardX: -Math.sin(a),
    forwardZ: -Math.cos(a),
    ...(zoom !== undefined ? { distance: zoom } : {}),
  });
}

export interface CameraLike {
  readonly x?: number;
  readonly y?: number;
  readonly z?: number;
}

export interface RigLike {
  readonly camera?: { readonly position?: CameraLike };
  readonly yaw?: number;
  readonly pitch?: number;
  readonly distance?: number;
  readonly target?: CameraLike;
}

export interface FollowLike {
  readonly view?: 'orbit' | 'topDown';
  readonly following?: boolean;
}

export const TOP_DOWN_LISTENER_YAW = 0;

// Listener for a live CameraRig, optionally with the CameraFollowController state
// (top-down view locks yaw to 0; follow mode moves the rig camera with the truck).
// Normal orbit, top-down and follow all read the real camera position each frame.
export function listenerFromRig(rig: RigLike | null | undefined, follow?: FollowLike | null): ListenerPose | null {
  if (!rig || typeof rig !== 'object') return null;
  const topDown = follow?.view === 'topDown';
  const yaw = topDown ? TOP_DOWN_LISTENER_YAW : finite(rig.yaw, 0);
  const pos = rig.camera?.position;
  const distance = finite(rig.distance, 30);
  let x = finite(pos?.x, Number.NaN);
  let y = finite(pos?.y, Number.NaN);
  let z = finite(pos?.z, Number.NaN);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    // Fall back to the rig orbit formula around a valid target when the camera position is unavailable.
    const target = rig.target;
    if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) return null;
    const tx = target.x as number;
    const ty = finite(target.y, 0);
    const tz = target.z as number;
    const pitch = finite(rig.pitch, 0.9);
    const cp = Math.cos(pitch);
    x = tx + Math.sin(yaw) * cp * distance;
    y = ty + Math.sin(pitch) * distance;
    z = tz + Math.cos(yaw) * cp * distance;
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return listenerFromPose(x, y, z, yaw, distance);
}

// A camera provider that reads the live rig (and follow state) at call time.
export function cameraListenerSource(
  rig: RigLike | null | undefined,
  follow?: FollowLike | null,
): () => ListenerPose | null {
  return () => listenerFromRig(rig, follow);
}

// Pan, distance and gain for one source against a listener.
export function spatialFor(
  listener: ListenerPose,
  source: { x: number; y: number; z: number },
  kind: PositionalVehicleKind = 'road',
  tuningOverride?: PositionalTuning,
): SpatialMixResult {
  const tuning = tuningOverride ?? VEHICLE_KIND_TUNINGS[kind] ?? VEHICLE_KIND_TUNINGS.road;
  const lx = finite(listener?.x, 0);
  const ly = finite(listener?.y, 0);
  const lz = finite(listener?.z, 0);
  const sx = finite(source?.x, lx);
  const sy = finite(source?.y, ly);
  const sz = finite(source?.z, lz);
  const dx = sx - lx;
  const dy = sy - ly;
  const dz = sz - lz;
  const horizontal = Math.hypot(dx, dz);
  const distance = Math.max(POSITIONAL_BOUNDS.minDistance, Math.hypot(dx, dy, dz));

  // Right-axis projection, softened near the listener so nearby sources keep a stable pan.
  const rx = finite(listener?.rightX, 1);
  const rz = finite(listener?.rightZ, 0);
  const rightLen = Math.hypot(rx, rz) || 1;
  const side = (dx * rx + dz * rz) / rightLen;
  const pan = clamp(
    (side / Math.max(horizontal, POSITIONAL_BOUNDS.panSmoothingDistance)) * tuning.panWidth,
    POSITIONAL_BOUNDS.minPan,
    POSITIONAL_BOUNDS.maxPan,
  );

  let gain: number;
  if (distance >= tuning.maxDistance) {
    gain = 0;
  } else {
    const ref = Math.max(0.01, tuning.refDistance);
    const raw = distance <= ref ? 1 : ref / (ref + tuning.rolloff * (distance - ref));
    // Soft fade in the last 12% of the range so sources leave without a click.
    const fadeRange = Math.max(0.01, tuning.maxDistance * 0.12);
    const fade = clamp((tuning.maxDistance - distance) / fadeRange, 0, 1);
    gain = clamp(raw * fade * clamp(tuning.level, 0, 1), POSITIONAL_BOUNDS.minGain, POSITIONAL_BOUNDS.maxGain);
  }
  return Object.freeze({
    pan,
    gain,
    distance,
    audible: distance < tuning.maxDistance && gain > 0,
  });
}

interface PoseInput {
  readonly status?: string;
  readonly tile?: { readonly x?: number; readonly y?: number } | null;
  readonly path?: readonly { readonly x?: number; readonly y?: number }[] | null;
  readonly pathIndex?: number;
  readonly progress?: number;
}

function readPosePixels(input: PoseInput): { x: number; y: number } | null {
  const tile = input.tile;
  if (!tile || !Number.isFinite(tile.x) || !Number.isFinite(tile.y)) return null;
  const path = input.path;
  const index = input.pathIndex;
  if (
    Array.isArray(path) &&
    path.length >= 2 &&
    typeof index === 'number' &&
    Number.isInteger(index) &&
    index >= 0 &&
    index < path.length - 1
  ) {
    const from = path[index];
    const to = path[index + 1];
    if (from && to && Number.isFinite(from.x) && Number.isFinite(from.y) && Number.isFinite(to.x) && Number.isFinite(to.y)) {
      const p = clamp(finite(input.progress, 0), 0, 1);
      return {
        x: (from.x as number) + ((to.x as number) - (from.x as number)) * p,
        y: (from.y as number) + ((to.y as number) - (from.y as number)) * p,
      };
    }
  }
  return { x: tile.x as number, y: tile.y as number };
}

interface GroundState {
  readonly mapSize?: number;
  readonly heights?: readonly number[];
}

function groundAt(state: GroundState, tx: number, ty: number): number {
  const size = state.mapSize;
  const heights = state.heights;
  if (!Array.isArray(heights) || !Number.isInteger(size) || (size as number) < 1) return 0;
  const ix = Math.floor(tx);
  const iy = Math.floor(ty);
  if (ix < 0 || iy < 0 || ix >= (size as number) || iy >= (size as number)) return 0;
  const h = heights[iy * (size as number) + ix];
  if (typeof h !== 'number' || !Number.isFinite(h)) return 0;
  return h > 0 ? h * LEVEL_HEIGHT : WATER_LEVEL;
}

export interface VehicleSourceState extends GroundState {
  readonly truck?: (PoseInput & { readonly id?: number }) | null;
  readonly vehicles?: readonly (PoseInput & { readonly id?: number; readonly transport?: string })[];
}

function sourceFromPose(
  id: string,
  kind: PositionalVehicleKind,
  input: PoseInput,
  state: GroundState,
): PositionedSource | null {
  const pose = readPosePixels(input);
  if (!pose) return null;
  const size = Number.isInteger(state.mapSize) && (state.mapSize as number) > 0 ? (state.mapSize as number) : 64;
  const tuning = VEHICLE_KIND_TUNINGS[kind] ?? VEHICLE_KIND_TUNINGS.road;
  // Ground height only uses integer tile lookup; use the start tile at fractional positions.
  const ground = groundAt(state, pose.x, pose.y);
  return Object.freeze({
    id,
    kind,
    x: tileCenterX(pose.x, size),
    y: ground + tuning.yOffset,
    z: tileCenterZ(pose.y, size),
    moving: input.status === 'driving' || input.status === 'moving' || input.status === 'sailing' || input.status === 'flying',
  });
}

// Read every live vehicle as a positioned source: the legacy single truck plus
// road, rail, water and air fleet vehicles. Pure and capped at POSITIONAL_BOUNDS.maxSources.
export function readVehicleSources(state: VehicleSourceState | null | undefined): PositionedSource[] {
  if (!state || typeof state !== 'object') return [];
  const out: PositionedSource[] = [];
  const seen = new Set<string>();
  const add = (id: string, kind: PositionalVehicleKind, input: PoseInput): void => {
    if (out.length >= POSITIONAL_BOUNDS.maxSources || seen.has(id)) return;
    const source = sourceFromPose(id, kind, input, state);
    if (!source) return;
    seen.add(id);
    out.push(source);
  };

  const truck = state.truck;
  if (truck && typeof truck === 'object') {
    const id = typeof truck.id === 'number' && Number.isFinite(truck.id) ? truck.id : 0;
    add(`truck:${id}`, 'road', truck);
  }
  const vehicles = Array.isArray(state.vehicles) ? state.vehicles : [];
  for (const vehicle of vehicles) {
    if (!vehicle || typeof vehicle !== 'object') continue;
    const id = typeof vehicle.id === 'number' && Number.isFinite(vehicle.id) ? vehicle.id : null;
    if (id === null) continue;
    add(`vehicle:${id}`, kindForTransport(vehicle.transport), vehicle);
  }
  return out;
}
