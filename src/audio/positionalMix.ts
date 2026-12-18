// Positional mix runtime for Tycoon 3D.
//
// The runtime half of positional audio: it takes the pure listener and source
// data from positional.ts and moves each vehicle channel's pan and gain in the
// existing audio graph. Channels feed one destination node (the AudioEngine SFX
// bus), so mute, hidden-tab, user volumes, presets and the limiter still act in
// the MixDesk and master gate: this module never changes music state or settings.
//
// Wiring lives in src/app/wiring/audio.ts: wireAudio(sim, options) registers the
// live camera provider and, when a host is given, attaches one PositionalMix to
// the existing AudioEngine destination.

import {
  readVehicleSources,
  spatialFor,
  zoomFadeFactor,
  type ListenerPose,
  type PositionedSource,
  type PositionalVehicleKind,
  type SpatialMixResult,
  type VehicleSourceState,
} from './positional';

// --- Tiny structural Web Audio shapes ----------------------------------------

export interface MixParamLike {
  value: number;
  setTargetAtTime?(value: number, startTime: number, timeConstant: number): unknown;
  cancelScheduledValues?(startTime: number): unknown;
}

export interface MixGainLike {
  readonly gain: MixParamLike;
  connect(destination: unknown): unknown;
  disconnect?(): void;
}

export interface MixPannerLike {
  readonly pan: MixParamLike;
  connect(destination: unknown): unknown;
  disconnect?(): void;
}

export interface MixContextLike {
  readonly currentTime?: number;
  createGain(): MixGainLike;
  createStereoPanner?: () => MixPannerLike;
}

// Host from the existing AudioEngine: its context, SFX destination and live gates.
export interface PositionalHost {
  readonly ctx: MixContextLike;
  readonly destination: unknown;
  isMuted?: () => boolean;
  isHidden?: () => boolean;
  isPaused?: () => boolean;
}

export const POSITIONAL_MIX_BOUNDS = Object.freeze({
  defaultSmoothingSeconds: 0.06,
  minSmoothingSeconds: 0.005,
  maxSmoothingSeconds: 0.5,
  defaultMaxVoices: 24,
  maxVoices: 64,
});

export interface PositionalMixOptions {
  readonly ctx: MixContextLike;
  readonly destination: unknown;
  readonly muted?: boolean;
  readonly hidden?: boolean;
  readonly paused?: boolean;
  // Ramp time for pan and gain moves, in seconds.
  readonly smoothing?: number;
  // Most vehicle channels active at one time.
  readonly maxVoices?: number;
  readonly listener?: ListenerPose | null;
}

function finite(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function validListener(listener: ListenerPose | null | undefined): ListenerPose | null {
  if (!listener || typeof listener !== 'object') return null;
  if (!Number.isFinite(listener.x) || !Number.isFinite(listener.y) || !Number.isFinite(listener.z)) return null;
  return listener;
}

interface Channel {
  readonly id: string;
  readonly kind: PositionalVehicleKind;
  readonly gain: MixGainLike;
  readonly panner: MixPannerLike | null;
  mix: SpatialMixResult;
}

// Applies pan and distance gain to vehicle voices in the existing audio graph.
export class PositionalMix {
  private readonly ctx: MixContextLike;
  private readonly destination: unknown;
  private readonly smoothing: number;
  private readonly maxVoices: number;
  private readonly channels = new Map<string, Channel>();
  private listener: ListenerPose | null;
  private mutedFlag: boolean;
  private hiddenFlag: boolean;
  private pausedFlag: boolean;

  constructor(options: PositionalMixOptions) {
    this.ctx = options.ctx;
    this.destination = options.destination;
    const smoothing = finite(options.smoothing, POSITIONAL_MIX_BOUNDS.defaultSmoothingSeconds);
    this.smoothing = Math.max(
      POSITIONAL_MIX_BOUNDS.minSmoothingSeconds,
      Math.min(POSITIONAL_MIX_BOUNDS.maxSmoothingSeconds, smoothing),
    );
    const voices = Math.trunc(finite(options.maxVoices, POSITIONAL_MIX_BOUNDS.defaultMaxVoices));
    this.maxVoices = Math.max(1, Math.min(POSITIONAL_MIX_BOUNDS.maxVoices, voices));
    this.listener = validListener(options.listener);
    this.mutedFlag = options.muted === true;
    this.hiddenFlag = options.hidden === true;
    this.pausedFlag = options.paused === true;
  }

  // Silent when muted, hidden or paused: every channel ramps to 0 and no new
  // channels start. The AudioEngine gates stay the source of truth for users.
  get silent(): boolean {
    return this.mutedFlag || this.hiddenFlag || this.pausedFlag;
  }

  getListener(): ListenerPose | null {
    return this.listener;
  }

  setListener(listener: ListenerPose | null | undefined): boolean {
    const next = validListener(listener);
    if (!next) return false;
    this.listener = next;
    return true;
  }

  // Drop the listener (for example when no live camera exists): all channels fade to 0.
  clearListener(): void {
    this.listener = null;
  }

  setMuted(muted: boolean): void {
    this.mutedFlag = muted === true;
  }

  setHidden(hidden: boolean): void {
    this.hiddenFlag = hidden === true;
  }

  setPaused(paused: boolean): void {
    this.pausedFlag = paused === true;
  }

  setFlags(flags: { muted?: boolean; hidden?: boolean; paused?: boolean }): void {
    if (flags.muted !== undefined) this.mutedFlag = flags.muted === true;
    if (flags.hidden !== undefined) this.hiddenFlag = flags.hidden === true;
    if (flags.paused !== undefined) this.pausedFlag = flags.paused === true;
  }

  getChannelCount(): number {
    return this.channels.size;
  }

  // World zoom fade for the current listener: 1 near, 0 at full zoom out.
  getZoomFactor(): number {
    if (!this.listener) return 0;
    return typeof this.listener.distance === 'number'
      ? zoomFadeFactor(this.listener.distance)
      : 1;
  }

  // Current applied mix for a source, or null when it has no channel.
  getMix(id: string): SpatialMixResult | null {
    return this.channels.get(id)?.mix ?? null;
  }

  // Place (or move) channels for the given sources against the current listener.
  updateFromState(
    state: VehicleSourceState | null | undefined,
    listener?: ListenerPose | null,
    flags?: { muted?: boolean; hidden?: boolean; paused?: boolean },
  ): void {
    if (listener !== undefined) this.setListener(listener);
    if (flags) this.setFlags(flags);
    this.update(readVehicleSources(state));
  }

  update(sources: readonly PositionedSource[]): void {
    const now = finite(this.ctx.currentTime, 0);

    if (this.silent || !this.listener) {
      this.silenceAll(now);
      return;
    }

    const listener = this.listener;
    const zoom = this.getZoomFactor();
    const plan: Array<{ source: PositionedSource; mix: SpatialMixResult }> = [];
    for (const source of sources) {
      if (!source || typeof source.id !== 'string') continue;
      const spatial = spatialFor(listener, source, source.kind);
      const gain = spatial.gain * zoom;
      const mix = Object.freeze({
        ...spatial,
        gain,
        audible: spatial.audible && zoom > 0 && gain > 0,
      });
      if (mix.audible) plan.push({ source, mix });
    }
    // Keep the loudest (nearest) sources when the fleet is larger than the voice cap.
    plan.sort((a, b) => b.mix.gain - a.mix.gain || a.mix.distance - b.mix.distance);
    const active = plan.slice(0, this.maxVoices);
    const activeIds = new Set(active.map((entry) => entry.source.id));

    for (const [id, channel] of [...this.channels]) {
      if (!activeIds.has(id)) {
        this.setParam(channel.gain.gain, 0, now);
        this.setParam(channel.panner?.pan, channel.mix.pan, now);
        this.disconnectChannel(channel);
        this.channels.delete(id);
      }
    }

    for (const { source, mix } of active) {
      let channel: Channel | null = this.channels.get(source.id) ?? null;
      if (!channel) {
        channel = this.createChannel(source.id, source.kind);
        if (!channel) continue;
        this.channels.set(source.id, channel);
      }
      channel.mix = mix;
      if (channel.panner) this.setParam(channel.panner.pan, mix.pan, now);
      this.setParam(channel.gain.gain, mix.gain, now);
    }
  }

  dispose(): void {
    for (const channel of this.channels.values()) this.disconnectChannel(channel);
    this.channels.clear();
  }

  private createChannel(id: string, kind: PositionalVehicleKind): Channel | null {
    let panner: MixPannerLike | null = null;
    try {
      const gain = this.ctx.createGain();
      const canPan = typeof this.ctx.createStereoPanner === 'function';
      if (canPan) {
        panner = this.ctx.createStereoPanner!();
        panner.connect(this.destination);
        gain.connect(panner);
      } else {
        gain.connect(this.destination);
      }
      // Start silent; update() ramps to the first mix in the same frame.
      gain.gain.value = 0;
      return { id, kind, gain, panner, mix: Object.freeze({ pan: 0, gain: 0, distance: 0, audible: false }) };
    } catch {
      return null;
    }
  }

  private silenceAll(now: number): void {
    for (const channel of this.channels.values()) this.setParam(channel.gain.gain, 0, now);
  }

  private disconnectChannel(channel: Channel): void {
    try {
      channel.panner?.disconnect?.();
    } catch {
      // Already disconnected.
    }
    try {
      channel.gain.disconnect?.();
    } catch {
      // Already disconnected.
    }
  }

  private setParam(param: MixParamLike | undefined, value: number, now: number): void {
    if (!param) return;
    const safe = Number.isFinite(value) ? value : 0;
    if (typeof param.setTargetAtTime === 'function') {
      param.setTargetAtTime(safe, now, this.smoothing);
    } else {
      param.value = safe;
    }
  }
}

// --- Camera registration and live wiring --------------------------------------

export type PositionalCameraProvider = () => ListenerPose | null;

let registeredCamera: PositionalCameraProvider | null = null;

// Register the live camera listener provider (for example cameraListenerSource(rig, follow)).
// Returns an unregister function that only clears the entry when it is still current.
export function registerPositionalCamera(provider: PositionalCameraProvider | null): () => void {
  registeredCamera = typeof provider === 'function' ? provider : null;
  const mine = registeredCamera;
  return () => {
    if (registeredCamera === mine) registeredCamera = null;
  };
}

export function getRegisteredPositionalCamera(): PositionalCameraProvider | null {
  return registeredCamera;
}

export interface PositionalWiringOptions {
  // Live camera provider. Defaults to the registered camera (see registerPositionalCamera).
  readonly camera?: PositionalCameraProvider | null;
  // Existing AudioEngine host. Without a host the wiring still tracks the listener and sources.
  readonly host?: PositionalHost | null;
  // Run a requestAnimationFrame loop to refresh the listener every frame. Default true in a browser.
  readonly autoStart?: boolean;
}

export interface PositionalWiringSnapshot {
  readonly listener: ListenerPose | null;
  readonly sources: readonly PositionedSource[];
  readonly silent: boolean;
}

export interface PositionalWiring {
  update(listener?: ListenerPose | null): PositionalWiringSnapshot;
  attachHost(host: PositionalHost | null): void;
  setCamera(provider: PositionalCameraProvider | null): void;
  snapshot(): PositionalWiringSnapshot;
  mix(): PositionalMix | null;
  stop(): void;
}

function hostFlags(host: PositionalHost | null): { muted: boolean; hidden: boolean; paused: boolean } {
  return {
    muted: host?.isMuted?.() === true,
    hidden: host?.isHidden?.() === true,
    paused: host?.isPaused?.() === true,
  };
}

// Wire positional audio for one simulation. The listener comes from the live camera
// every update; the mix feeds the existing AudioEngine destination when a host exists.
export function wirePositionalAudio(
  sim: { readonly state?: VehicleSourceState | null } | null | undefined,
  options: PositionalWiringOptions = {},
): PositionalWiring {
  let camera: PositionalCameraProvider | null =
    typeof options.camera === 'function' ? options.camera : null;
  let host: PositionalHost | null = options.host ?? null;
  let mix: PositionalMix | null = null;
  let raf = 0;
  let stopped = false;
  let last: PositionalWiringSnapshot = { listener: null, sources: [], silent: true };

  const readListener = (): ListenerPose | null => {
    const provider = camera ?? registeredCamera;
    if (!provider) return null;
    try {
      return validListener(provider());
    } catch {
      return null;
    }
  };

  const attach = (next: PositionalHost | null): void => {
    mix?.dispose();
    mix = null;
    host = next;
    if (!host) return;
    const flags = hostFlags(host);
    mix = new PositionalMix({
      ctx: host.ctx,
      destination: host.destination,
      muted: flags.muted,
      hidden: flags.hidden,
      paused: flags.paused,
    });
  };

  const wiring: PositionalWiring = {
    update(listener?: ListenerPose | null): PositionalWiringSnapshot {
      const resolved = listener === undefined ? readListener() : validListener(listener);
      const state = sim && typeof sim === 'object' ? sim.state : null;
      const sources = readVehicleSources(state);
      const flags = hostFlags(host);
      if (host && mix) {
        if (resolved) mix.setListener(resolved);
        else mix.clearListener();
        mix.setFlags(flags);
        mix.update(sources);
        last = Object.freeze({ listener: resolved, sources, silent: mix.silent });
      } else {
        last = Object.freeze({
          listener: resolved,
          sources,
          silent: flags.muted || flags.hidden || flags.paused,
        });
      }
      return last;
    },
    attachHost(next: PositionalHost | null): void {
      attach(next);
      wiring.update();
    },
    setCamera(provider: PositionalCameraProvider | null): void {
      camera = typeof provider === 'function' ? provider : null;
    },
    snapshot(): PositionalWiringSnapshot {
      return last;
    },
    mix(): PositionalMix | null {
      return mix;
    },
    stop(): void {
      stopped = true;
      if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
      raf = 0;
      mix?.dispose();
      mix = null;
    },
  };

  attach(host);
  wiring.update();

  if (options.autoStart !== false && !stopped && typeof requestAnimationFrame === 'function') {
    const frame = (): void => {
      if (stopped) return;
      wiring.update();
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
  }
  return wiring;
}
