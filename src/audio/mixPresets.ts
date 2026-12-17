import type { MusicContextLike, MusicGainLike, MusicParamLike } from './musicLayers';

// Music ducking and mix presets for Tycoon 3D.
//
// The module has two layers:
//
// - A pure mix state and named presets. The state is a small JSON-safe object
//   (preset, user music and effects volumes, muted, hidden, ducked). mixLevels
//   turns it into linear gains between 0 and 1: master is the mute and hidden
//   gate, music and effects follow the user's volume settings times the preset
//   balance, and music is multiplied by the preset duck factor while a cue
//   plays. Every gain stays inside 0..1, so nothing clips.
// - MixDesk applies the state to a small gain graph: effects and music feed a
//   master gain. Every change is a short tracked linear ramp (set, linear ramp,
//   pin), never a step. duck() lowers the music gain smoothly for a cue and
//   tick() lets it return to the chosen level; the loop or bed under it never
//   restarts because only gains move.
//
// The state helpers are pure. The desk never reads or writes simulation state.
// A real AudioContext fits the structural types below; tests use fakes.

export const MIX_PRESET_NAMES = ['balanced', 'musicFocus', 'effectsFocus', 'quiet'] as const;
export type MixPresetName = (typeof MIX_PRESET_NAMES)[number];

export interface MixPreset {
  name: MixPresetName;
  label: string;
  // Balance multipliers on top of the user's volume settings, 0..1.
  music: number;
  sfx: number;
  // Music level multiplier while a cue plays under the music, 0..1.
  duck: number;
}

export const MIX_PRESETS: Record<MixPresetName, MixPreset> = {
  balanced: { name: 'balanced', label: 'Balanced', music: 1, sfx: 1, duck: 0.5 },
  musicFocus: { name: 'musicFocus', label: 'Music focus', music: 1, sfx: 0.7, duck: 0.45 },
  effectsFocus: { name: 'effectsFocus', label: 'Effects focus', music: 0.75, sfx: 1, duck: 0.4 },
  quiet: { name: 'quiet', label: 'Quiet', music: 0.6, sfx: 0.6, duck: 0.55 },
};

export interface MixState {
  preset: MixPresetName;
  // User volume settings, 0..1.
  musicVolume: number;
  sfxVolume: number;
  // Mute and a hidden tab close the master gain.
  muted: boolean;
  hidden: boolean;
  // True while the music is ducked under a cue.
  ducked: boolean;
}

export interface MixLevels {
  // 1 while sound may play, 0 while muted or hidden.
  master: number;
  // Effective music gain: musicVolume * preset.music * duck factor.
  music: number;
  // Effective effects gain: sfxVolume * preset.sfx.
  sfx: number;
  // Current duck factor: preset.duck while ducked, else 1.
  duck: number;
}

export const DEFAULT_MIX_STATE: Readonly<MixState> = Object.freeze({
  preset: 'balanced',
  musicVolume: 0.65,
  sfxVolume: 0.8,
  muted: false,
  hidden: false,
  ducked: false,
});

// Fade times, in seconds.
export const MIX_FADE_SECONDS = 0.08;
export const DUCK_ATTACK_SECONDS = 0.06;
export const DUCK_RELEASE_SECONDS = 0.35;
export const DEFAULT_DUCK_HOLD_SECONDS = 1.5;
const RAMP_PIN_SECONDS = 0.001;

// --- Pure state helpers -----------------------------------------------------

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return value > 0 ? 1 : 0;
  return Math.max(0, Math.min(1, value));
}

export function isMixPreset(value: unknown): value is MixPresetName {
  return typeof value === 'string' && (MIX_PRESET_NAMES as readonly string[]).includes(value);
}

// Build a clean state from partial or untrusted data. Bad fields fall back to
// the defaults or are clamped, so the result is always JSON-safe.
export function createMixState(partial: Partial<MixState> = {}): MixState {
  const p = partial && typeof partial === 'object' ? partial : {};
  const preset = isMixPreset(p.preset) ? p.preset : DEFAULT_MIX_STATE.preset;
  const musicVolume =
    typeof p.musicVolume === 'number' && Number.isFinite(p.musicVolume)
      ? clamp01(p.musicVolume)
      : DEFAULT_MIX_STATE.musicVolume;
  const sfxVolume =
    typeof p.sfxVolume === 'number' && Number.isFinite(p.sfxVolume)
      ? clamp01(p.sfxVolume)
      : DEFAULT_MIX_STATE.sfxVolume;
  return {
    preset,
    musicVolume,
    sfxVolume,
    muted: p.muted === true,
    hidden: p.hidden === true,
    ducked: p.ducked === true,
  };
}

// Parse untrusted saved data. Non-objects are rejected; missing or bad fields
// fall back to the defaults.
export function normalizeMixState(value: unknown): MixState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return createMixState(value as Partial<MixState>);
}

// Deterministic JSON with a fixed key order, for storage.
export function serializeMixState(state: MixState): string {
  const s = createMixState(state);
  return JSON.stringify({
    preset: s.preset,
    musicVolume: s.musicVolume,
    sfxVolume: s.sfxVolume,
    muted: s.muted,
    hidden: s.hidden,
    ducked: s.ducked,
  });
}

// Pure state transitions. Each returns a new state and never changes the input.
export function withMixPreset(state: MixState, preset: MixPresetName): MixState {
  return createMixState({ ...state, preset: isMixPreset(preset) ? preset : state.preset });
}

export function withMixVolumes(state: MixState, musicVolume: number, sfxVolume: number): MixState {
  return createMixState({ ...state, musicVolume, sfxVolume });
}

export function withMixMuted(state: MixState, muted: boolean): MixState {
  return createMixState({ ...state, muted: muted === true });
}

export function withMixHidden(state: MixState, hidden: boolean): MixState {
  return createMixState({ ...state, hidden: hidden === true });
}

export function withMixDucked(state: MixState, ducked: boolean): MixState {
  return createMixState({ ...state, ducked: ducked === true });
}

// Effective linear gains for a state. Always between 0 and 1, so no setting
// can clip. Mute and hidden close only the master gate: the music and effects
// levels keep following the chosen volumes and preset, so sound returns to the
// chosen balance when the gate opens again.
export function mixLevels(state: MixState): MixLevels {
  const preset = MIX_PRESETS[isMixPreset(state.preset) ? state.preset : DEFAULT_MIX_STATE.preset];
  const musicVolume = clamp01(state.musicVolume);
  const sfxVolume = clamp01(state.sfxVolume);
  const duck = state.ducked ? clamp01(preset.duck) : 1;
  const master = state.muted || state.hidden ? 0 : 1;
  return {
    master,
    music: clamp01(musicVolume * preset.music * duck),
    sfx: clamp01(sfxVolume * preset.sfx),
    duck,
  };
}

// --- Mix desk ---------------------------------------------------------------

export type MixParam = 'master' | 'music' | 'sfx';
export type MixEventReason =
  | 'apply'
  | 'preset'
  | 'volume'
  | 'mute'
  | 'unmute'
  | 'hidden'
  | 'visible'
  | 'duck'
  | 'release';

export interface MixRampEvent {
  type: 'ramp';
  param: MixParam;
  from: number;
  to: number;
  time: number;
  endTime: number;
  reason: MixEventReason;
}

export interface MixDuckEvent {
  type: 'duck';
  ducked: boolean;
  from: number;
  to: number;
  time: number;
  endTime: number;
  reason: MixEventReason;
}

export type MixEvent = MixRampEvent | MixDuckEvent;

export interface MixDeskOptions {
  ctx: MusicContextLike;
  destination: unknown;
  state?: Partial<MixState>;
  onEvent?: (event: MixEvent) => void;
}

interface Ramp {
  from: number;
  to: number;
  start: number;
  end: number;
}

function fixedRamp(value: number): Ramp {
  return { from: value, to: value, start: 0, end: 0 };
}

// Value of a tracked linear ramp at a given time.
function valueAt(ramp: Ramp, now: number): number {
  if (now <= ramp.start) return ramp.from;
  if (now >= ramp.end) return ramp.to;
  const k = (now - ramp.start) / (ramp.end - ramp.start);
  return ramp.from + (ramp.to - ramp.from) * k;
}

export class MixDesk {
  private readonly ctx: MusicContextLike;
  private readonly onEvent?: (event: MixEvent) => void;
  private readonly gains: Record<MixParam, MusicGainLike>;
  private readonly ramps: Record<MixParam, Ramp>;
  private duckRamp: Ramp;
  private duckUntil = -Infinity;
  private state: MixState;

  constructor(options: MixDeskOptions) {
    this.ctx = options.ctx;
    this.onEvent = options.onEvent;
    this.state = createMixState(options.state);
    const levels = mixLevels(this.state);

    // master -> destination; music and effects -> master.
    const master = options.ctx.createGain();
    master.gain.value = levels.master;
    master.connect(options.destination);
    const music = options.ctx.createGain();
    music.gain.value = levels.music;
    music.connect(master);
    const sfx = options.ctx.createGain();
    sfx.gain.value = levels.sfx;
    sfx.connect(master);

    this.gains = { master, music, sfx };
    this.ramps = {
      master: fixedRamp(levels.master),
      music: fixedRamp(levels.music),
      sfx: fixedRamp(levels.sfx),
    };
    this.duckRamp = fixedRamp(levels.duck);
  }

  // Connect the music and effects buses here and this desk's output to the
  // limiter or master output.
  getMusicInput(): MusicGainLike {
    return this.gains.music;
  }

  getSfxInput(): MusicGainLike {
    return this.gains.sfx;
  }

  getOutput(): MusicGainLike {
    return this.gains.master;
  }

  // A copy of the JSON-safe mix state.
  getState(): MixState {
    return { ...this.state };
  }

  // Effective gain targets for the current state.
  getTargets(): MixLevels {
    return mixLevels(this.state);
  }

  // Gain values at a time, following the tracked ramps.
  getLevels(now: number = this.ctx.currentTime): MixLevels {
    return {
      master: valueAt(this.ramps.master, now),
      music: valueAt(this.ramps.music, now),
      sfx: valueAt(this.ramps.sfx, now),
      duck: valueAt(this.duckRamp, now),
    };
  }

  // Apply a preset. Music and effects ramp to the new balance.
  setPreset(preset: MixPresetName, now: number = this.ctx.currentTime): void {
    if (!isMixPreset(preset) || this.state.preset === preset) return;
    this.state = createMixState({ ...this.state, preset });
    this.sync(now, 'preset');
  }

  // Apply the user's volume settings (clamped to 0..1).
  setVolumes(musicVolume: number, sfxVolume: number, now: number = this.ctx.currentTime): void {
    const next = createMixState({ ...this.state, musicVolume, sfxVolume });
    if (
      next.musicVolume === this.state.musicVolume &&
      next.sfxVolume === this.state.sfxVolume
    ) {
      return;
    }
    this.state = next;
    this.sync(now, 'volume');
  }

  // Mute or unmute. Mute closes the master gate; unmute opens it only when the
  // tab is visible.
  setMuted(muted: boolean, now: number = this.ctx.currentTime): void {
    const next = muted === true;
    if (this.state.muted === next) return;
    this.state = createMixState({ ...this.state, muted: next });
    this.sync(now, next ? 'mute' : 'unmute');
  }

  // Hide or show the tab. A hidden tab closes the master gate; showing it
  // opens the gate only when sound is not muted.
  setHidden(hidden: boolean, now: number = this.ctx.currentTime): void {
    const next = hidden === true;
    if (this.state.hidden === next) return;
    this.state = createMixState({ ...this.state, hidden: next });
    this.sync(now, next ? 'hidden' : 'visible');
  }

  // Apply several state fields at once. Ducking is managed by duck() and
  // release() only, so a `ducked` field here is ignored.
  setState(partial: Partial<MixState>, now: number = this.ctx.currentTime): void {
    const merged = createMixState({ ...this.state, ...partial });
    merged.ducked = this.state.ducked;
    if (
      merged.preset === this.state.preset &&
      merged.musicVolume === this.state.musicVolume &&
      merged.sfxVolume === this.state.sfxVolume &&
      merged.muted === this.state.muted &&
      merged.hidden === this.state.hidden
    ) {
      return;
    }
    this.state = merged;
    this.sync(now, 'apply');
  }

  // Duck the music under a cue for `holdSeconds` (default 1.5 s). Calling it
  // again while ducked only extends the hold if the new end is later.
  duck(now: number = this.ctx.currentTime, holdSeconds: number = DEFAULT_DUCK_HOLD_SECONDS): void {
    const hold = Number.isFinite(holdSeconds)
      ? Math.max(0.01, holdSeconds)
      : DEFAULT_DUCK_HOLD_SECONDS;
    const until = now + hold;
    if (this.state.ducked) {
      if (until > this.duckUntil) this.duckUntil = until;
      return;
    }
    this.state = createMixState({ ...this.state, ducked: true });
    this.duckUntil = until;
    const target = mixLevels(this.state);
    this.rampDuck(target.duck, now, DUCK_ATTACK_SECONDS, true, 'duck');
    this.rampParam('music', target.music, now, DUCK_ATTACK_SECONDS, 'duck');
  }

  // End the duck now: the music ramps back to the chosen level.
  release(now: number = this.ctx.currentTime): void {
    if (!this.state.ducked) {
      this.duckUntil = -Infinity;
      return;
    }
    this.state = createMixState({ ...this.state, ducked: false });
    this.duckUntil = -Infinity;
    const target = mixLevels(this.state);
    this.rampDuck(target.duck, now, DUCK_RELEASE_SECONDS, false, 'release');
    this.rampParam('music', target.music, now, DUCK_RELEASE_SECONDS, 'release');
  }

  // Call often (for example every frame): releases the duck when its hold ends.
  tick(now: number = this.ctx.currentTime): void {
    if (this.state.ducked && now >= this.duckUntil) this.release(now);
  }

  private sync(now: number, reason: MixEventReason): void {
    const target = mixLevels(this.state);
    this.rampParam('master', target.master, now, MIX_FADE_SECONDS, reason);
    this.rampParam('music', target.music, now, MIX_FADE_SECONDS, reason);
    this.rampParam('sfx', target.sfx, now, MIX_FADE_SECONDS, reason);
    if (this.duckRamp.to !== target.duck) {
      this.rampDuck(target.duck, now, MIX_FADE_SECONDS, this.state.ducked, reason);
    }
  }

  private rampParam(
    param: MixParam,
    target: number,
    time: number,
    duration: number,
    reason: MixEventReason,
  ): void {
    const to = clamp01(target);
    const ramp = this.ramps[param];
    // Already heading to (or resting at) this target: leave the fade alone.
    if (ramp.to === to && time >= ramp.start) return;
    const from = valueAt(ramp, time);
    if (from === to) {
      this.ramps[param] = { from: to, to, start: time, end: time };
      return;
    }
    const p: MusicParamLike = this.gains[param].gain;
    p.cancelScheduledValues(time);
    p.setValueAtTime(from, time);
    p.linearRampToValueAtTime(to, time + duration);
    p.setValueAtTime(to, time + duration + RAMP_PIN_SECONDS);
    this.ramps[param] = { from, to, start: time, end: time + duration };
    this.onEvent?.({
      type: 'ramp',
      param,
      from,
      to,
      time,
      endTime: time + duration,
      reason,
    });
  }

  private rampDuck(
    target: number,
    time: number,
    duration: number,
    ducked: boolean,
    reason: MixEventReason,
  ): void {
    const to = clamp01(target);
    const ramp = this.duckRamp;
    if (ramp.to === to && time >= ramp.start) return;
    const from = valueAt(ramp, time);
    if (from === to) {
      this.duckRamp = { from: to, to, start: time, end: time };
      return;
    }
    this.duckRamp = { from, to, start: time, end: time + duration };
    this.onEvent?.({
      type: 'duck',
      ducked,
      from,
      to,
      time,
      endTime: time + duration,
      reason,
    });
  }
}
