// Warm music master bus and voice expression settings (AUD-023).
//
// Pure settings and a small graph builder. The master bus adds gentle warmth
// (low-pass plus a soft low-mid peak), a per-track stereo width stage and a
// soft limiter before the engine's fade and the sound settings. All values are
// fixed, safe gain levels; user volumes, mute and presets are untouched.
//
// Lead voice expression (vibrato and pitch scoop on long notes), the soft drive
// pump depth and the master graph are all pure and deterministic.

import { resolveTrackId, type MusicStateName, type MusicTrackId } from './musicTracks';

export interface TrackMasterSettings {
  readonly trackId: MusicTrackId;
  // Reverb send amount (0..0.6). Replaces the fixed layer send per track.
  readonly reverbSend: number;
  // Stereo width (0..1.4): 1 is unchanged, below 1 is narrower, above 1 wider.
  readonly stereoWidth: number;
  // Warmth amount (0..1): scales the low-mid peak gain.
  readonly warmth: number;
}

export const MASTER_BOUNDS = Object.freeze({
  minReverbSend: 0,
  maxReverbSend: 0.6,
  minStereoWidth: 0,
  maxStereoWidth: 1.4,
  minWarmth: 0,
  maxWarmth: 1,
  maxMakeupGain: 1,
  maxWarmthPeakDb: 3.5,
  maxPumpDepth: 0.25,
  maxVibratoDepthCents: 16,
  maxScoopRatioDrop: 0.04,
});

// Gentle master chain constants. Makeup stays below 1 so the bus never adds
// level, and the limiter only catches peaks.
export const MASTER_BUS = Object.freeze({
  inputLevel: 1,
  lowpassHz: 5200,
  lowpassQ: 0.5,
  warmPeakHz: 260,
  warmPeakQ: 0.7,
  warmPeakDb: 2.4,
  limiterThresholdDb: -10,
  limiterKneeDb: 14,
  limiterRatio: 4,
  limiterAttackSeconds: 0.006,
  limiterReleaseSeconds: 0.22,
  makeupGain: 0.94,
});

// Per-track reverb send and stereo width. Lower tracks sit warmer and narrower;
// Night Freight gets a wide, wet room; Boogie stays dry and tight.
export const TRACK_MASTER_SETTINGS: Record<MusicTrackId, TrackMasterSettings> = Object.freeze({
  capital: Object.freeze({ trackId: 'capital' as const, reverbSend: 0.22, stereoWidth: 0.9, warmth: 0.6 }),
  harbor: Object.freeze({ trackId: 'harbor' as const, reverbSend: 0.25, stereoWidth: 1.05, warmth: 0.5 }),
  night: Object.freeze({ trackId: 'night' as const, reverbSend: 0.38, stereoWidth: 1.25, warmth: 0.35 }),
  boogie: Object.freeze({ trackId: 'boogie' as const, reverbSend: 0.15, stereoWidth: 0.8, warmth: 0.7 }),
  sunday: Object.freeze({ trackId: 'sunday' as const, reverbSend: 0.24, stereoWidth: 1.1, warmth: 0.55 }),
});

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

// Safe per-track master settings. Unknown ids fall back to the default track.
export function masterSettingsForTrack(trackId: unknown): TrackMasterSettings {
  return TRACK_MASTER_SETTINGS[resolveTrackId(trackId)];
}

// Stereo width matrix: L' = same*L + cross*R, R' = same*R + cross*L.
// Width 0 is mono, 1 is unchanged, above 1 is wider. Row sum stays 1.
export function stereoWidthMatrix(width: unknown): { same: number; cross: number } {
  const w = clamp(width, MASTER_BOUNDS.minStereoWidth, MASTER_BOUNDS.maxStereoWidth, 1);
  return { same: (1 + w) / 2, cross: (1 - w) / 2 };
}

// Soft pump depth for the bass in drive. Other states do not pump.
export const DRIVE_PUMP_DEPTH = 0.18;

export function drivePumpDepth(state: MusicStateName | string): number {
  return state === 'drive' ? DRIVE_PUMP_DEPTH : 0;
}

// Lead expression: long notes get a gentle vibrato and a small pitch scoop at
// the onset. Short notes stay plain. Values are small so attacks stay soft.
export const LEAD_EXPRESSION = Object.freeze({
  minVibratoBeats: 0.75,
  vibratoRateHz: 5,
  vibratoDepthCents: 8,
  vibratoDelaySeconds: 0.16,
  scoopRatio: 0.985,
  scoopSeconds: 0.05,
});

export interface LeadExpression {
  readonly vibrato: boolean;
  readonly depthCents: number;
  readonly rateHz: number;
  readonly scoop: boolean;
}

export function leadExpressionForNote(beats: number): LeadExpression {
  const long = typeof beats === 'number' && Number.isFinite(beats) && beats >= LEAD_EXPRESSION.minVibratoBeats;
  if (!long) return Object.freeze({ vibrato: false, depthCents: 0, rateHz: 0, scoop: false });
  return Object.freeze({
    vibrato: true,
    depthCents: LEAD_EXPRESSION.vibratoDepthCents,
    rateHz: LEAD_EXPRESSION.vibratoRateHz,
    scoop: true,
  });
}

// --- Master graph -------------------------------------------------------------

export interface MasterParamLike {
  value: number;
  setValueAtTime(value: number, startTime: number): unknown;
  linearRampToValueAtTime(value: number, endTime: number): unknown;
  setTargetAtTime(value: number, startTime: number, timeConstant: number): unknown;
}

export interface MasterGainLike {
  gain: MasterParamLike;
  connect(destination: unknown, outputIndex?: number, inputIndex?: number): unknown;
}

export interface MasterFilterLike {
  type: BiquadFilterType;
  frequency: MasterParamLike;
  Q: MasterParamLike;
  gain?: MasterParamLike;
  connect(destination: unknown): unknown;
}

export interface MasterCompressorLike {
  threshold: MasterParamLike;
  knee: MasterParamLike;
  ratio: MasterParamLike;
  attack: MasterParamLike;
  release: MasterParamLike;
  connect(destination: unknown): unknown;
}

export interface MasterSplitterLike {
  connect(destination: unknown, outputIndex?: number): unknown;
}

export interface MasterMergerLike {
  connect(destination: unknown): unknown;
}

export interface MasterContextLike {
  createGain(): MasterGainLike;
  createBiquadFilter?(): MasterFilterLike;
  createDynamicsCompressor?(): MasterCompressorLike;
  createChannelSplitter?(channels?: number): MasterSplitterLike;
  createChannelMerger?(channels?: number): MasterMergerLike;
}

export interface MusicMaster {
  readonly input: MasterGainLike;
  readonly output: MasterGainLike;
  readonly stages: readonly string[];
  readonly warmth: { readonly lowpass: MasterFilterLike; readonly peak: MasterFilterLike } | null;
  readonly limiter: MasterCompressorLike | null;
  readonly makeup: MasterGainLike;
  readonly widthGains: { readonly ll: MasterGainLike; readonly lr: MasterGainLike; readonly rl: MasterGainLike; readonly rr: MasterGainLike } | null;
  getTrackId(): MusicTrackId;
  setTrack(trackId: MusicTrackId): TrackMasterSettings;
  getSettings(): TrackMasterSettings;
}

// Build the warm master chain: input -> low-pass -> low-mid peak -> stereo
// width (if the context supports splitters) -> soft limiter -> makeup -> output.
// Missing optional factories are skipped so light test doubles still work.
export function createMusicMaster(ctx: MasterContextLike, destination: unknown): MusicMaster {
  const input = ctx.createGain();
  input.gain.value = MASTER_BUS.inputLevel;
  const stages: string[] = ['input'];
  let cursor: unknown = input;

  let warmth: MusicMaster['warmth'] = null;
  if (typeof ctx.createBiquadFilter === 'function') {
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = MASTER_BUS.lowpassHz;
    lowpass.Q.value = MASTER_BUS.lowpassQ;
    const peak = ctx.createBiquadFilter();
    peak.type = 'peaking';
    peak.frequency.value = MASTER_BUS.warmPeakHz;
    peak.Q.value = MASTER_BUS.warmPeakQ;
    if (peak.gain) peak.gain.value = MASTER_BUS.warmPeakDb;
    (cursor as MasterGainLike).connect(lowpass);
    lowpass.connect(peak);
    cursor = peak;
    warmth = { lowpass, peak };
    stages.push('warmth');
  }

  let widthGains: MusicMaster['widthGains'] = null;
  let widthNodeOut: unknown = cursor;
  if (
    typeof ctx.createChannelSplitter === 'function' &&
    typeof ctx.createChannelMerger === 'function'
  ) {
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    const ll = ctx.createGain();
    const lr = ctx.createGain();
    const rl = ctx.createGain();
    const rr = ctx.createGain();
    for (const node of [ll, lr, rl, rr]) node.gain.value = 0.5;
    (cursor as MasterGainLike).connect(splitter);
    splitter.connect(ll, 0);
    splitter.connect(lr, 0);
    splitter.connect(rl, 1);
    splitter.connect(rr, 1);
    ll.connect(merger, 0, 0);
    rl.connect(merger, 0, 0);
    lr.connect(merger, 0, 1);
    rr.connect(merger, 0, 1);
    widthGains = { ll, lr, rl, rr };
    widthNodeOut = merger;
    stages.push('width');
  }

  let limiter: MasterCompressorLike | null = null;
  if (typeof ctx.createDynamicsCompressor === 'function') {
    limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = MASTER_BUS.limiterThresholdDb;
    limiter.knee.value = MASTER_BUS.limiterKneeDb;
    limiter.ratio.value = MASTER_BUS.limiterRatio;
    limiter.attack.value = MASTER_BUS.limiterAttackSeconds;
    limiter.release.value = MASTER_BUS.limiterReleaseSeconds;
    (widthNodeOut as MasterGainLike).connect(limiter);
    widthNodeOut = limiter;
    stages.push('limiter');
  }

  const makeup = ctx.createGain();
  makeup.gain.value = MASTER_BUS.makeupGain;
  (widthNodeOut as MasterGainLike).connect(makeup);
  makeup.connect(destination);
  stages.push('makeup');

  let currentTrack: MusicTrackId = 'capital';
  let currentSettings: TrackMasterSettings = TRACK_MASTER_SETTINGS.capital;

  const applyWidth = (width: number): void => {
    if (!widthGains) return;
    const matrix = stereoWidthMatrix(width);
    widthGains.ll.gain.value = matrix.same;
    widthGains.rr.gain.value = matrix.same;
    widthGains.lr.gain.value = matrix.cross;
    widthGains.rl.gain.value = matrix.cross;
  };

  const setTrack = (trackId: MusicTrackId): TrackMasterSettings => {
    const settings = masterSettingsForTrack(trackId);
    currentTrack = settings.trackId;
    currentSettings = settings;
    applyWidth(settings.stereoWidth);
    if (warmth) {
      const amount = clamp(settings.warmth, MASTER_BOUNDS.minWarmth, MASTER_BOUNDS.maxWarmth, 0.5);
      if (warmth.peak.gain) {
        warmth.peak.gain.value = Math.round(MASTER_BUS.warmPeakDb * amount * 100) / 100;
      }
    }
    return settings;
  };

  setTrack(currentTrack);

  return {
    input,
    output: makeup,
    stages: Object.freeze([...stages]),
    warmth,
    limiter,
    makeup,
    widthGains,
    getTrackId: () => currentTrack,
    setTrack,
    getSettings: () => currentSettings,
  };
}
