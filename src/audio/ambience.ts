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
  type AmbienceCueId,
  type AmbienceCuesOptions,
  type AmbienceMix,
  type AmbienceSampleBank,
  type AmbienceState,
  type AmbienceWorld,
  readAmbience,
} from './ambienceCues';
import * as installAudioModule from './installAudio';
import { zoomFadeFactor, ZOOM_FADE_SECONDS } from './positional';
import type { MusicGainLike, MusicParamLike } from './musicLayers';

export type AmbienceCameraPose = {
  readonly x: number;
  readonly y?: number;
  readonly z: number;
  // Camera zoom distance (6..150); drives the world zoom fade when present.
  readonly distance?: number;
};

function callParam(param: MusicParamLike | undefined, key: string, ...args: unknown[]): void {
  if (!param) return;
  const fn = (param as unknown as Record<string, unknown>)[key];
  if (typeof fn !== 'function') return;
  try {
    (fn as (...values: unknown[]) => unknown).apply(param, args);
  } catch {
    // A partial test double keeps its last value.
  }
}

export interface AmbienceBedsOptions {
  readonly ctx: AmbienceCuesOptions['ctx'];
  readonly destination: unknown;
  readonly noise?: unknown;
  readonly muted?: boolean;
  readonly hidden?: boolean;
  readonly paused?: boolean;
  readonly camera?: (() => AmbienceCameraPose | null) | null;
  // Shared AUD-042 sample bank. When omitted, the bank of the installed
  // AudioEngine is used so samples load once and play through the same cache.
  // Pass null to force the synthesized beds.
  readonly sampleBank?: AmbienceSampleBank | null;
  readonly onEvent?: AmbienceCuesOptions['onEvent'];
}

// Reuse the AUD-042 bank owned by the installed AudioEngine. The engine starts
// its load when the AudioContext is created, before the live wiring builds
// these beds, so the ambience joins the same cache and never fetches twice.
function resolveSampleBank(explicit: AmbienceSampleBank | null | undefined): AmbienceSampleBank | null {
  if (explicit !== undefined) return explicit;
  try {
    const module = installAudioModule as unknown as {
      getInstalledAudioEngine?: () => unknown;
    };
    if (typeof module.getInstalledAudioEngine !== 'function') return null;
    const engine = module.getInstalledAudioEngine() as { getSampleBank?: () => unknown } | null;
    if (!engine || typeof engine.getSampleBank !== 'function') return null;
    const bank = engine.getSampleBank();
    if (!bank || typeof (bank as { has?: unknown }).has !== 'function') return null;
    return bank as AmbienceSampleBank;
  } catch {
    return null;
  }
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
  // Output stage for the camera zoom fade (AUD-031). It sits between the
  // AmbienceCues gate and the destination so mute, hidden-tab, pause and
  // saved volumes stay with the existing gates and are never changed here.
  private readonly zoomGain: MusicGainLike;
  private zoomFrom = 1;
  private zoomTo = 1;
  private zoomStart = 0;
  private zoomEnd = 0;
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
    const sampleBank = resolveSampleBank(options.sampleBank);
    const zoomGain = options.ctx.createGain();
    if (zoomGain.gain) zoomGain.gain.value = 1;
    zoomGain.connect(options.destination);
    this.zoomGain = zoomGain;
    this.zoomFrom = 1;
    this.zoomTo = 1;
    this.zoomStart = 0;
    this.zoomEnd = 0;
    this.cues = new AmbienceCues({
      ctx: options.ctx,
      destination: zoomGain,
      noise: options.noise,
      muted: options.muted,
      hidden: options.hidden,
      sampleBank,
      onEvent: options.onEvent,
    });
  }

  private zoomValueAt(now: number): number {
    if (now <= this.zoomStart) return this.zoomFrom;
    if (now >= this.zoomEnd) return this.zoomTo;
    const span = this.zoomEnd - this.zoomStart;
    if (!Number.isFinite(span) || span <= 0) return this.zoomTo;
    const k = (now - this.zoomStart) / span;
    return this.zoomFrom + (this.zoomTo - this.zoomFrom) * k;
  }

  // Smoothly fade world ambience toward 0 as the camera zooms out. Zoom never
  // changes music, UI sounds, mute, hidden-tab, pause or saved volumes.
  private setZoomTarget(target: number, now: number): void {
    const to = Math.max(0, Math.min(1, Number.isFinite(target) ? target : 1));
    if (Math.abs(to - this.zoomTo) < 1e-4) return;
    const time = Number.isFinite(now) ? now : 0;
    const from = this.zoomValueAt(time);
    this.zoomFrom = from;
    this.zoomTo = to;
    this.zoomStart = time;
    this.zoomEnd = time + ZOOM_FADE_SECONDS;
    const param = this.zoomGain.gain;
    if (!param) return;
    callParam(param, 'cancelScheduledValues', time);
    callParam(param, 'setValueAtTime', from, time);
    callParam(param, 'linearRampToValueAtTime', to, time + ZOOM_FADE_SECONDS);
    callParam(param, 'setValueAtTime', to, time + ZOOM_FADE_SECONDS + 0.001);
  }

  // Current zoom fade level (0 silent at full zoom out .. 1 full near).
  getZoomFactor(now: number = this.ctx.currentTime ?? 0): number {
    return this.zoomValueAt(now);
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
    const zoomTarget =
      resolvedPose && typeof resolvedPose.distance === 'number'
        ? zoomFadeFactor(resolvedPose.distance)
        : 1;
    this.setZoomTarget(zoomTarget, now);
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
  isSampleBed(cue: AmbienceCueId): boolean {
    return this.cues.isSampleBed(cue);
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
