// Camera-driven ambience beds for Tycoon 3D (AUD-007).
//
// This module does not reimplement the night, town, industry or water cue beds.
// It builds on the accepted AmbienceCues (ambienceCues.ts): the beds, gains,
// gate, mute and hidden-tab rules all stay there. What it adds is a camera
// focus. AmbienceCues reads a world with a truck tile (or the map center);
// here the listening tile follows the live camera, so the beds change as the
// player moves the camera over towns and industries.

import {
  AmbienceCues,
  type AmbienceCuesOptions,
  type AmbienceMix,
  type AmbienceState,
  type AmbienceWorld,
  readAmbience,
} from './ambienceCues';

export type AmbienceCameraPose = { readonly x: number; readonly y?: number; readonly z: number };

export interface AmbienceBedsOptions {
  readonly ctx: AmbienceCuesOptions['ctx'];
  readonly destination: unknown;
  readonly noise?: unknown;
  readonly muted?: boolean;
  readonly hidden?: boolean;
  readonly paused?: boolean;
  readonly camera?: (() => AmbienceCameraPose | null) | null;
  readonly onEvent?: AmbienceCuesOptions['onEvent'];
}

// World-tile coordinates for a camera pose. TILE_SIZE is 1 and tile (0,0) sits
// at the map center, matching src/render/coords.ts without importing render.
export function cameraTileForPose(
  pose: AmbienceCameraPose | null | undefined,
  mapSize: number,
): { x: number; y: number } | null {
  if (!pose || typeof pose !== 'object') return null;
  if (!Number.isFinite(pose.x) || !Number.isFinite(pose.z)) return null;
  const size = Math.max(1, Math.floor(mapSize));
  const half = size / 2;
  const x = Math.max(0, Math.min(size - 1, Math.floor(pose.x + half)));
  const y = Math.max(0, Math.min(size - 1, Math.floor(pose.z + half)));
  return { x, y };
}

// A world view whose listening tile is the camera tile. Falls back to the
// original world when the pose or map size is invalid.
export function ambienceWorldWithCameraFocus(
  world: AmbienceWorld,
  pose: AmbienceCameraPose | null | undefined,
): AmbienceWorld {
  const focus = cameraTileForPose(pose, world.mapSize);
  if (!focus) return world;
  return { ...world, truck: { tile: focus } };
}

// Pure read of the camera-driven ambience state.
export function readCameraAmbience(
  world: AmbienceWorld,
  pose: AmbienceCameraPose | null | undefined,
): AmbienceState {
  return readAmbience(ambienceWorldWithCameraFocus(world, pose));
}

export class AmbienceBeds {
  private readonly ctx: AmbienceCuesOptions['ctx'];
  private readonly cues: AmbienceCues;
  private cameraProvider: (() => AmbienceCameraPose | null) | null;
  private paused = false;
  private resumeOnUnpause = false;
  private lastWorld: AmbienceWorld | null = null;
  private lastPose: AmbienceCameraPose | null = null;
  private lastState: AmbienceState | null = null;

  constructor(options: AmbienceBedsOptions) {
    this.ctx = options.ctx;
    this.cameraProvider = options.camera ?? null;
    this.paused = options.paused === true;
    this.cues = new AmbienceCues({
      ctx: options.ctx,
      destination: options.destination,
      noise: options.noise,
      muted: options.muted,
      hidden: options.hidden,
      onEvent: options.onEvent,
    });
  }

  // Camera provider can be registered after construction (wiring order).
  setCamera(provider: (() => AmbienceCameraPose | null) | null): void {
    this.cameraProvider = provider;
  }

  getCameraPose(): AmbienceCameraPose | null {
    return this.cameraProvider ? this.cameraProvider() : this.lastPose;
  }

  isPaused(): boolean {
    return this.paused;
  }

  // Read the world and fade the beds toward the camera-driven levels.
  update(
    world: AmbienceWorld,
    now: number = this.ctx.currentTime ?? 0,
    pose?: AmbienceCameraPose | null,
  ): AmbienceState {
    const resolvedPose = pose === undefined ? this.getCameraPose() : pose;
    this.lastWorld = world;
    this.lastPose = resolvedPose;
    const focusedWorld = ambienceWorldWithCameraFocus(world, resolvedPose);
    const state = readAmbience(focusedWorld);
    this.lastState = state;
    if (this.paused) return state;
    this.cues.update(focusedWorld, now);
    return state;
  }

  setPaused(paused: boolean, now: number = this.ctx.currentTime ?? 0): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      if (this.cues.isRunning()) {
        this.cues.stop(now);
        this.resumeOnUnpause = true;
      }
    } else if (this.resumeOnUnpause) {
      this.cues.start(now);
      this.resumeOnUnpause = false;
      if (this.lastWorld) this.update(this.lastWorld, now, this.lastPose);
    }
  }

  // Proxy the accepted AmbienceCues API so mute, hidden-tab and volume rules
  // stay in one place.
  start(when?: number): void {
    this.cues.start(when);
    if (this.lastWorld) this.update(this.lastWorld, when ?? this.ctx.currentTime ?? 0, this.lastPose);
  }
  stop(now?: number): void {
    this.cues.stop(now);
  }
  setMuted(muted: boolean): void {
    this.cues.setMuted(muted);
  }
  setHidden(hidden: boolean): void {
    this.cues.setHidden(hidden);
  }
  isRunning(): boolean {
    return this.cues.isRunning();
  }
  isMuted(): boolean {
    return this.cues.isMuted();
  }
  isHidden(): boolean {
    return this.cues.isHidden();
  }
  isAudible(): boolean {
    return this.cues.isAudible();
  }
  getState(): AmbienceState | null {
    return this.lastState ?? this.cues.getState();
  }
  getTargets(): AmbienceMix {
    return this.cues.getTargets();
  }
  getLevels(now?: number): AmbienceMix {
    return this.cues.getLevels(now);
  }
  getGateTarget(): number {
    return this.cues.getGateTarget();
  }
  getCues(): AmbienceCues {
    return this.cues;
  }
}
