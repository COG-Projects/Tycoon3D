import { mtof } from './synth';
import { LEAD_EXPRESSION, drivePumpDepth, leadExpressionForNote } from './musicMaster';
import {
  LAYER_IDS,
  TRACK_IDS,
  barSecondsForTrack,
  bassNotesForTrackBar,
  beatSecondsForTrack,
  bellNotesForTrackBar,
  chordForTrackBar,
  getTrack,
  isTrackId,
  leadNotesForTrackBar,
  loopBarsForTrack,
  normalizeTrackBar,
  pluckNotesForTrackBar,
  resolveTrackId,
  rhythmHitsForTrackBar,
  segmentsForTrackBar,
  targetsForTrackBar,
  type BassNote,
  type BassStyle,
  type BellNote,
  type BellStyle,
  type BrushStyle,
  type HatStyle,
  type KickStyle,
  type LayerId,
  type LeadNote,
  type LeadStyle,
  type MixLevels,
  type MusicStateName,
  type MusicTrack,
  type MusicTrackId,
  type PadStyle,
  type PluckNote,
  type PluckStyle,
  type ShakerStyle,
  type SnareStyle,
  type ThumpStyle,
} from './musicTracks';
import {
  getTrackFeel,
  humanTimingSeconds,
  ornamentsForBar,
  phraseFill,
  shapeNoteLength,
  shapeVelocity,
  swingDelayBeats,
  type TrackFeel,
} from './musicFeel';

// Layered music player for Tycoon 3D.
//
// Each track (musicTracks.ts) holds its own tempo, harmony, melody, drum
// patterns, arrangement and voice styles. This file turns a track into sound:
// it owns the layer gain stage of the current run, schedules one bar at a time
// just ahead of the clock, and fades layers in and out on bar lines. A layer
// joins or leaves with a two-beat linear fade; a layer that is silent schedules
// no notes. The bar clock keeps running across the loop, so the loop never
// restarts and nothing clicks. stop() silences the current stage smoothly and
// start() builds a fresh one, so voices from an earlier run can never sound
// under a new bar 0. setTrack() switches to another track live, starting its
// bar 0 just ahead of the clock on a fresh stage.
//
// The audio types below are small structural slices of Web Audio. A real
// AudioContext fits them; tests use fakes to check timing and ramps.

export interface MusicParamLike {
  value: number;
  setValueAtTime(value: number, startTime: number): unknown;
  linearRampToValueAtTime(value: number, endTime: number): unknown;
  exponentialRampToValueAtTime(value: number, endTime: number): unknown;
  setTargetAtTime(value: number, startTime: number, timeConstant: number): unknown;
  cancelScheduledValues(startTime: number): unknown;
  cancelAndHoldAtTime(startTime: number): unknown;
}

export interface MusicGainLike {
  gain: MusicParamLike;
  connect(destination: unknown): unknown;
}

export interface MusicOscLike {
  type: OscillatorType;
  frequency: MusicParamLike;
  detune: MusicParamLike;
  connect(destination: unknown): unknown;
  start(when: number): void;
  stop(when: number): void;
}

export interface MusicFilterLike {
  type: BiquadFilterType;
  frequency: MusicParamLike;
  Q: MusicParamLike;
  connect(destination: unknown): unknown;
}

export interface MusicPannerLike {
  pan: MusicParamLike;
  connect(destination: unknown): unknown;
}

export interface MusicSourceLike {
  buffer: unknown;
  loop: boolean;
  connect(destination: unknown): unknown;
  start(when: number, offset?: number): void;
  stop(when: number): void;
}

export interface MusicContextLike {
  currentTime: number;
  sampleRate: number;
  createGain(): MusicGainLike;
  createOscillator(): MusicOscLike;
  createBiquadFilter(): MusicFilterLike;
  createStereoPanner(): MusicPannerLike;
  createBufferSource(): MusicSourceLike;
}

export type LayerEvent =
  | {
      type: 'bar';
      bar: number;
      loopBar: number;
      time: number;
      state: MusicStateName;
      targets: MixLevels;
      layers: LayerId[];
    }
  | { type: 'ramp'; layer: LayerId; from: number; to: number; time: number; endTime: number }
  | { type: 'state'; state: MusicStateName; bar: number; time: number }
  | { type: 'track'; track: MusicTrackId; bar: number; time: number };

export interface LayeredMusicOptions {
  ctx: MusicContextLike;
  destination: unknown;
  noise?: unknown;
  state?: MusicStateName;
  track?: MusicTrackId;
  onEvent?: (event: LayerEvent) => void;
}

// How far ahead bars are scheduled, in seconds.
export const LOOKAHEAD_SECONDS = 0.5;
// A layer fades in or out over two beats; that fits well inside one bar.
const LAYER_FADE_BEATS = 2;
// The default theme's fade, kept as a named constant for callers and tests.
export const LAYER_FADE_SECONDS = LAYER_FADE_BEATS * (60 / 72);
// Delay between picking a new track and its bar 0, so old voices fade away.
export const TRACK_SWITCH_DELAY_SECONDS = 0.12;

// --- Radio rotation and crossfade (AUD-022) ----------------------------------
// Track mode: single keeps the chosen track forever. inOrder plays the tracks
// in picker order, shuffle picks another track (never the same one twice in a
// row). After RADIO_LOOPS_PER_TRACK full loops the next track starts on its
// bar line with an equal-power crossfade.

export type TrackMode = 'single' | 'inOrder' | 'shuffle';
export const TRACK_MODES: readonly TrackMode[] = ['single', 'inOrder', 'shuffle'];
export const DEFAULT_TRACK_MODE: TrackMode = 'single';
export const TRACK_MODE_LABELS: Record<TrackMode, string> = {
  single: 'Single track',
  inOrder: 'In order',
  shuffle: 'Shuffle',
};
export const RADIO_LOOPS_PER_TRACK = 2;
// Equal-power crossfade length: inside the 1.5 to 2 second window.
export const RADIO_CROSSFADE_SECONDS = 1.75;
// Linear steps used to draw the equal-power curves on Web Audio ramps.
export const CROSSFADE_STEPS = 16;

export function isTrackMode(value: unknown): value is TrackMode {
  return typeof value === 'string' && (TRACK_MODES as readonly string[]).includes(value);
}

// Pure next-track choice. `random` returns a number in [0, 1); tests pass a
// fixed function instead of Math.random.
export function nextTrackForMode(
  current: MusicTrackId,
  mode: TrackMode,
  random: () => number = Math.random,
): MusicTrackId {
  if (mode === 'single' || TRACK_IDS.length < 2) return current;
  const index = TRACK_IDS.indexOf(current);
  if (mode === 'inOrder') {
    return TRACK_IDS[(index + 1 + TRACK_IDS.length) % TRACK_IDS.length];
  }
  const others = TRACK_IDS.filter((id) => id !== current);
  const raw = random();
  const r = Number.isFinite(raw) ? Math.max(0, Math.min(1 - 1e-12, raw)) : 0;
  return others[Math.floor(r * others.length)] ?? current;
}

// Equal-power crossfade gains for progress 0..1: out^2 + in^2 stays 1, so the
// sum of both tracks keeps a steady loudness through the handoff.
export function equalPowerCrossfade(progress: number): { out: number; in: number } {
  const t = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
  const angle = (t * Math.PI) / 2;
  return { out: Math.cos(angle), in: Math.sin(angle) };
}
// Fixed seed for the feel engine. It is mixed with the loop bar and the beat,
// so the 16-bar loop performs with the same human movement on every pass.
export const MUSIC_FEEL_SEED = 17;
// A pin event just after each fade holds the target value. It is inaudible when
// the ramp lands on time, and it stops a stalled interpolation from leaving a
// layer at the wrong level until the next phrase.
const RAMP_PIN_SECONDS = 0.001;
const START_EPSILON = 0.0001;

export function layerFadeSecondsForTrack(track: MusicTrack): number {
  return LAYER_FADE_BEATS * beatSecondsForTrack(track);
}

// --- Voices ---------------------------------------------------------------

function playPad(
  ctx: MusicContextLike,
  destination: MusicGainLike,
  notes: readonly number[],
  when: number,
  holdSeconds: number,
  style: PadStyle,
): void {
  const attack = style.attack;
  const release = style.release;
  const holdEnd = when + Math.max(attack, holdSeconds);
  const end = holdEnd + release;

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = style.cutoff;
  filter.Q.value = style.q;

  const env = ctx.createGain();
  env.gain.setValueAtTime(START_EPSILON, when);
  env.gain.linearRampToValueAtTime(style.chordLevel, when + attack);
  env.gain.setValueAtTime(style.chordLevel, holdEnd);
  env.gain.exponentialRampToValueAtTime(START_EPSILON, end);
  env.gain.setValueAtTime(0, end + 0.02);
  filter.connect(env);
  env.connect(destination);

  const perOsc = style.oscLevel / Math.max(1, notes.length);
  for (const midi of notes) {
    for (const detune of style.detune) {
      const osc = ctx.createOscillator();
      osc.type = style.wave;
      osc.frequency.value = mtof(midi);
      osc.detune.value = detune;
      const g = ctx.createGain();
      g.gain.value = perOsc;
      osc.connect(g);
      g.connect(filter);
      osc.start(when);
      osc.stop(end + 0.05);
    }
  }
}

function playBass(
  ctx: MusicContextLike,
  destination: MusicGainLike,
  noise: unknown,
  note: BassNote,
  when: number,
  beatSeconds: number,
  style: BassStyle,
  pumpDepth = 0,
): void {
  const dur = Math.max(0.06, note.beats * beatSeconds);
  const attack = style.attack;
  const hold = Math.max(0.02, dur * style.decayFraction);
  const end = when + Math.max(attack + hold + 0.07, dur);

  const baseCutoff =
    note.kind === 'octave' ? style.cutoffOctave : note.kind === 'approach' ? style.cutoffApproach : style.cutoff;

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = baseCutoff;
  if (style.filterSweep !== null) {
    // A fast filter snap on every note gives the funk bass its pluck.
    filter.frequency.setValueAtTime(baseCutoff * style.filterSweep, when);
    filter.frequency.exponentialRampToValueAtTime(baseCutoff, when + style.filterSweepSeconds);
  }
  filter.Q.value = style.q;

  const env = ctx.createGain();
  const peak = style.level * note.velocity;
  const depth = Math.max(0, Math.min(0.25, Number.isFinite(pumpDepth) ? pumpDepth : 0));
  const pump = depth > 0 && hold > 0.06;
  env.gain.setValueAtTime(START_EPSILON, when);
  env.gain.linearRampToValueAtTime(peak, when + attack);
  if (pump) {
    // Soft drive pump: the swell dips after the attack and returns smoothly
    // before the hold point, so all envelope ramps stay in time order.
    env.gain.linearRampToValueAtTime(peak * (1 - depth), when + attack + hold * 0.25);
    env.gain.linearRampToValueAtTime(peak, when + attack + hold * 0.85);
  }
  env.gain.setValueAtTime(peak, when + attack + hold);
  env.gain.exponentialRampToValueAtTime(START_EPSILON, end);
  env.gain.setValueAtTime(0, end + 0.01);
  filter.connect(env);
  env.connect(destination);

  for (const voice of style.oscs) {
    const osc = ctx.createOscillator();
    osc.type = voice.type;
    if (style.glide && note.kind === 'slide') {
      osc.frequency.setValueAtTime(mtof(note.midi - 2), when);
      osc.frequency.exponentialRampToValueAtTime(mtof(note.midi), when + 0.055);
    } else {
      osc.frequency.value = mtof(note.midi);
    }
    const g = ctx.createGain();
    g.gain.value = voice.gain;
    osc.connect(g);
    g.connect(filter);
    osc.start(when);
    osc.stop(end + 0.03);
  }

  // A short chirp on octave pops and approach notes gives the groove its bounce.
  if (style.popKinds.includes(note.kind)) {
    const pop = ctx.createOscillator();
    pop.type = style.popWave;
    pop.frequency.value = mtof(note.midi + 12);
    const popEnv = ctx.createGain();
    const popEnd = when + 0.085;
    popEnv.gain.setValueAtTime(START_EPSILON, when);
    popEnv.gain.linearRampToValueAtTime(style.popLevel, when + 0.004);
    popEnv.gain.exponentialRampToValueAtTime(START_EPSILON, popEnd);
    popEnv.gain.setValueAtTime(0, popEnd + 0.006);
    pop.connect(popEnv);
    popEnv.connect(destination);
    pop.start(when);
    pop.stop(popEnd + 0.02);
  }

  // Funk slap: a tiny bright noise click on every note.
  if (style.slapNoise > 0 && noise) {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const slapFilter = ctx.createBiquadFilter();
    slapFilter.type = 'bandpass';
    slapFilter.frequency.value = 2200;
    slapFilter.Q.value = 1.1;
    const slapEnv = ctx.createGain();
    const slapEnd = when + 0.022;
    const slapPeak = style.level * style.slapNoise * note.velocity;
    slapEnv.gain.setValueAtTime(START_EPSILON, when);
    slapEnv.gain.linearRampToValueAtTime(slapPeak, when + 0.002);
    slapEnv.gain.exponentialRampToValueAtTime(START_EPSILON, slapEnd);
    slapEnv.gain.setValueAtTime(0, slapEnd + 0.004);
    src.connect(slapFilter);
    slapFilter.connect(slapEnv);
    slapEnv.connect(destination);
    src.start(when, (when * 0.37) % 1.5);
    src.stop(slapEnd + 0.03);
  }
}

function playLead(
  ctx: MusicContextLike,
  destination: MusicGainLike,
  noise: unknown,
  note: LeadNote,
  when: number,
  beatSeconds: number,
  style: LeadStyle,
): void {
  const dur = note.beats * beatSeconds;
  const freq = mtof(note.midi);
  const attack = style.attack;
  const sustainAt = when + Math.max(attack + 0.05, dur * 0.9);
  const end = Math.max(sustainAt, when + dur) + style.release;
  const peak = style.level * note.velocity;

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = style.cutoff;
  filter.Q.value = style.q;

  const env = ctx.createGain();
  env.gain.setValueAtTime(START_EPSILON, when);
  env.gain.linearRampToValueAtTime(peak, when + attack);
  env.gain.exponentialRampToValueAtTime(peak * style.sustain, sustainAt);
  env.gain.exponentialRampToValueAtTime(START_EPSILON, end);
  env.gain.setValueAtTime(0, end + 0.01);
  filter.connect(env);
  env.connect(destination);

  // Long notes get a small pitch scoop and a gentle vibrato. Short notes stay plain.
  const expression = leadExpressionForNote(note.beats);
  for (const voice of style.voices) {
    const osc = ctx.createOscillator();
    osc.type = voice.type;
    const voiceFreq = freq * voice.ratio;
    if (expression.scoop) {
      osc.frequency.setValueAtTime(voiceFreq * LEAD_EXPRESSION.scoopRatio, when);
      osc.frequency.exponentialRampToValueAtTime(
        voiceFreq,
        when + Math.min(LEAD_EXPRESSION.scoopSeconds, Math.max(0.02, dur * 0.5)),
      );
    } else {
      osc.frequency.value = voiceFreq;
    }
    if (expression.vibrato) {
      const delay = Math.min(LEAD_EXPRESSION.vibratoDelaySeconds, Math.max(0.03, dur * 0.35));
      const halfPeriod = 0.5 / expression.rateHz;
      const stopAt = Math.max(when + delay + halfPeriod, end - style.release * 0.2);
      osc.detune.setValueAtTime(0, when);
      osc.detune.setValueAtTime(0, when + delay);
      let t = when + delay;
      let sign = 1;
      while (t < stopAt - 1e-9) {
        t = Math.min(stopAt, t + halfPeriod);
        osc.detune.linearRampToValueAtTime(sign * expression.depthCents, t);
        sign = -sign;
      }
    }
    const g = ctx.createGain();
    g.gain.value = voice.gain;
    osc.connect(g);
    g.connect(filter);
    osc.start(when);
    osc.stop(end + 0.04);
  }

  // Breathy flute note onset: a short band of noise that fades with the attack.
  if (style.breath > 0 && noise) {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const breathFilter = ctx.createBiquadFilter();
    breathFilter.type = 'bandpass';
    breathFilter.frequency.value = 2200;
    breathFilter.Q.value = 0.7;
    const breathEnv = ctx.createGain();
    const breathEnd = when + 0.14;
    breathEnv.gain.setValueAtTime(START_EPSILON, when);
    breathEnv.gain.linearRampToValueAtTime(peak * style.breath, when + 0.025);
    breathEnv.gain.exponentialRampToValueAtTime(START_EPSILON, breathEnd);
    breathEnv.gain.setValueAtTime(0, breathEnd + 0.01);
    src.connect(breathFilter);
    breathFilter.connect(breathEnv);
    breathEnv.connect(destination);
    src.start(when, (when * 0.37) % 1.5);
    src.stop(breathEnd + 0.03);
  }
}

function playPluck(
  ctx: MusicContextLike,
  destination: MusicGainLike,
  note: PluckNote,
  when: number,
  style: PluckStyle,
  decayScale = 1,
): void {
  const freq = mtof(note.midi);
  const scale = Number.isFinite(decayScale) && decayScale > 0 ? decayScale : 1;
  const decay = style.decay * scale;
  const panner = ctx.createStereoPanner();
  panner.pan.value = note.pan;
  panner.connect(destination);

  let filter: { connect(destination: unknown): unknown } | null = null;
  if (style.filterCutoff !== undefined) {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = style.filterCutoff;
    f.frequency.setValueAtTime(style.filterCutoff * 2.4, when);
    f.frequency.exponentialRampToValueAtTime(style.filterCutoff, when + Math.min(0.12, decay * 0.7));
    f.Q.value = style.filterQ ?? 1;
    f.connect(panner);
    filter = f;
  }
  const out: unknown = filter ?? panner;

  const osc = ctx.createOscillator();
  osc.type = style.wave;
  osc.frequency.value = freq;
  const env = ctx.createGain();
  const peak = style.level * note.velocity;
  env.gain.setValueAtTime(START_EPSILON, when);
  env.gain.linearRampToValueAtTime(peak, when + style.attack);
  env.gain.exponentialRampToValueAtTime(START_EPSILON, when + decay);
  env.gain.setValueAtTime(0, when + decay + 0.02);
  osc.connect(env);
  env.connect(out);
  osc.start(when);
  osc.stop(when + decay + 0.06);

  const harm = ctx.createOscillator();
  harm.type = style.harmonicWave;
  harm.frequency.value = freq * style.harmonicRatio;
  const harmEnv = ctx.createGain();
  harmEnv.gain.setValueAtTime(START_EPSILON, when);
  harmEnv.gain.linearRampToValueAtTime(style.harmonicLevel * note.velocity, when + 0.003);
  harmEnv.gain.exponentialRampToValueAtTime(START_EPSILON, when + style.harmonicDecay);
  harmEnv.gain.setValueAtTime(0, when + style.harmonicDecay + 0.01);
  harm.connect(harmEnv);
  harmEnv.connect(out);
  harm.start(when);
  harm.stop(when + style.harmonicDecay + 0.03);
}

function playBell(
  ctx: MusicContextLike,
  destination: MusicGainLike,
  note: BellNote,
  when: number,
  beatSeconds: number,
  style: BellStyle,
): void {
  const freq = mtof(note.midi);
  const decay = Math.max(style.minDecay, note.beats * beatSeconds);
  for (const partial of style.partials) {
    const d = decay * partial.decay;
    const osc = ctx.createOscillator();
    osc.type = style.wave;
    osc.frequency.value = freq * partial.ratio;
    const env = ctx.createGain();
    const peak = style.level * note.velocity * partial.amp;
    env.gain.setValueAtTime(START_EPSILON, when);
    env.gain.linearRampToValueAtTime(peak, when + 0.006);
    env.gain.exponentialRampToValueAtTime(START_EPSILON, when + 0.006 + d);
    env.gain.setValueAtTime(0, when + 0.006 + d + 0.01);
    osc.connect(env);
    env.connect(destination);
    osc.start(when);
    osc.stop(when + d + 0.06);
  }
}

function playBrush(
  ctx: MusicContextLike,
  destination: MusicGainLike,
  noise: unknown,
  when: number,
  accent: boolean,
  velocity: number,
  style: BrushStyle,
): void {
  if (!noise) return;
  const src = ctx.createBufferSource();
  src.buffer = noise;
  src.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = accent ? style.accentFreq : style.lightFreq;
  filter.Q.value = style.q;
  const env = ctx.createGain();
  const peak = (accent ? style.accentLevel : style.lightLevel) * velocity;
  const decay = accent ? style.accentDecay : style.lightDecay;
  const end = when + 0.008 + decay;
  env.gain.setValueAtTime(START_EPSILON, when);
  env.gain.linearRampToValueAtTime(peak, when + 0.008);
  env.gain.exponentialRampToValueAtTime(START_EPSILON, end);
  env.gain.setValueAtTime(0, end + 0.004);
  src.connect(filter);
  filter.connect(env);
  env.connect(destination);
  // Fixed offsets keep every bar's noise colour the same, even offline.
  src.start(when, (when * 0.37) % 1.5);
  src.stop(end + 0.03);
}

function playThump(
  ctx: MusicContextLike,
  destination: MusicGainLike,
  when: number,
  velocity: number,
  style: ThumpStyle,
): void {
  const end = when + style.decay;
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(style.startHz, when);
  osc.frequency.exponentialRampToValueAtTime(style.endHz, end);
  const env = ctx.createGain();
  const peak = style.level * velocity;
  env.gain.setValueAtTime(START_EPSILON, when);
  env.gain.linearRampToValueAtTime(peak, when + 0.006);
  env.gain.exponentialRampToValueAtTime(START_EPSILON, end);
  env.gain.setValueAtTime(0, end + 0.01);
  osc.connect(env);
  env.connect(destination);
  osc.start(when);
  osc.stop(end + 0.03);
}

function playKick(
  ctx: MusicContextLike,
  destination: MusicGainLike,
  noise: unknown,
  when: number,
  velocity: number,
  style: KickStyle,
): void {
  const end = when + style.decay;
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(style.startHz, when);
  osc.frequency.exponentialRampToValueAtTime(style.endHz, end);
  const env = ctx.createGain();
  const peak = style.level * velocity;
  env.gain.setValueAtTime(START_EPSILON, when);
  env.gain.linearRampToValueAtTime(peak, when + 0.004);
  env.gain.exponentialRampToValueAtTime(START_EPSILON, end);
  env.gain.setValueAtTime(0, end + 0.01);
  osc.connect(env);
  env.connect(destination);
  osc.start(when);
  osc.stop(end + 0.03);

  if (style.click > 0 && noise) {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 2400;
    filter.Q.value = 0.8;
    const clickEnv = ctx.createGain();
    const clickEnd = when + 0.022;
    clickEnv.gain.setValueAtTime(START_EPSILON, when);
    clickEnv.gain.linearRampToValueAtTime(peak * style.click, when + 0.002);
    clickEnv.gain.exponentialRampToValueAtTime(START_EPSILON, clickEnd);
    clickEnv.gain.setValueAtTime(0, clickEnd + 0.004);
    src.connect(filter);
    filter.connect(clickEnv);
    clickEnv.connect(destination);
    src.start(when, (when * 0.37) % 1.5);
    src.stop(clickEnd + 0.03);
  }
}

function playSnare(
  ctx: MusicContextLike,
  destination: MusicGainLike,
  noise: unknown,
  when: number,
  velocity: number,
  style: SnareStyle,
): void {
  if (noise) {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = style.noiseFreq;
    filter.Q.value = style.noiseQ;
    const env = ctx.createGain();
    const end = when + style.noiseDecay;
    env.gain.setValueAtTime(START_EPSILON, when);
    env.gain.linearRampToValueAtTime(style.noiseLevel * velocity, when + 0.002);
    env.gain.exponentialRampToValueAtTime(START_EPSILON, end);
    env.gain.setValueAtTime(0, end + 0.004);
    src.connect(filter);
    filter.connect(env);
    env.connect(destination);
    src.start(when, (when * 0.37) % 1.5);
    src.stop(end + 0.03);
  }
  if (style.toneLevel > 0) {
    const end = when + style.toneDecay;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = style.toneHz;
    const env = ctx.createGain();
    env.gain.setValueAtTime(START_EPSILON, when);
    env.gain.linearRampToValueAtTime(style.toneLevel * velocity, when + 0.003);
    env.gain.exponentialRampToValueAtTime(START_EPSILON, end);
    env.gain.setValueAtTime(0, end + 0.01);
    osc.connect(env);
    env.connect(destination);
    osc.start(when);
    osc.stop(end + 0.03);
  }
}

function playHat(
  ctx: MusicContextLike,
  destination: MusicGainLike,
  noise: unknown,
  when: number,
  velocity: number,
  open: boolean,
  style: HatStyle,
): void {
  if (!noise) return;
  const src = ctx.createBufferSource();
  src.buffer = noise;
  src.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = 'highpass';
  filter.frequency.value = style.freq;
  filter.Q.value = 0.7;
  const env = ctx.createGain();
  const decay = open ? style.openDecay : style.decay;
  const end = when + decay;
  env.gain.setValueAtTime(START_EPSILON, when);
  env.gain.linearRampToValueAtTime((open ? style.openLevel : style.level) * velocity, when + 0.002);
  env.gain.exponentialRampToValueAtTime(START_EPSILON, end);
  env.gain.setValueAtTime(0, end + 0.004);
  src.connect(filter);
  filter.connect(env);
  env.connect(destination);
  src.start(when, (when * 0.37) % 1.5);
  src.stop(end + 0.03);
}

function playShaker(
  ctx: MusicContextLike,
  destination: MusicGainLike,
  noise: unknown,
  when: number,
  velocity: number,
  style: ShakerStyle,
): void {
  if (!noise) return;
  const src = ctx.createBufferSource();
  src.buffer = noise;
  src.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = style.freq;
  filter.Q.value = style.q;
  const env = ctx.createGain();
  const end = when + style.attack + style.decay;
  env.gain.setValueAtTime(START_EPSILON, when);
  env.gain.linearRampToValueAtTime(style.level * velocity, when + style.attack);
  env.gain.exponentialRampToValueAtTime(START_EPSILON, end);
  env.gain.setValueAtTime(0, end + 0.004);
  src.connect(filter);
  filter.connect(env);
  env.connect(destination);
  src.start(when, (when * 0.37) % 1.5);
  src.stop(end + 0.03);
}

// --- Player ---------------------------------------------------------------

const SILENT: MixLevels = { pad: 0, bass: 0, lead: 0, pluck: 0, rhythm: 0, bells: 0 };

export class LayeredMusic {
  // Layer gain stage of the current run. Each start() builds a fresh stage, so
  // notes still ringing from an earlier run stay on the old (silenced) stage.
  layers: Record<LayerId, MusicGainLike>;

  private readonly ctx: MusicContextLike;
  private readonly destination: unknown;
  private readonly noise: unknown;
  private readonly onEvent?: (event: LayerEvent) => void;

  private stateName: MusicStateName;
  private trackId: MusicTrackId;
  private track: MusicTrack;
  private feel: TrackFeel;
  private beatSeconds: number;
  private barSeconds: number;
  private fadeSeconds: number;
  private running = false;
  private barsScheduled = 0;
  private nextBarTime = 0;
  private barLimit: number | null = null;
  private scheduled: MixLevels;

  constructor(options: LayeredMusicOptions) {
    this.ctx = options.ctx;
    this.destination = options.destination;
    this.noise = options.noise ?? null;
    this.onEvent = options.onEvent;
    this.stateName = options.state ?? 'calm';
    this.trackId = resolveTrackId(options.track);
    this.track = getTrack(this.trackId);
    this.feel = getTrackFeel(this.trackId);
    this.beatSeconds = beatSecondsForTrack(this.track);
    this.barSeconds = barSecondsForTrack(this.track);
    this.fadeSeconds = LAYER_FADE_BEATS * this.beatSeconds;
    this.scheduled = { ...SILENT };
    this.layers = this.createLayers();
  }

  private createLayers(): Record<LayerId, MusicGainLike> {
    const layers = {} as Record<LayerId, MusicGainLike>;
    for (const id of LAYER_IDS) {
      const g = this.ctx.createGain();
      g.gain.value = 0;
      g.connect(this.destination);
      layers[id] = g;
    }
    return layers;
  }

  // Holds each layer at its current value and decays it quickly to zero. Used
  // by stop(): every note of the old run falls silent within a few tens of ms
  // and stays on the old stage, which no new note ever reaches.
  private silenceLayers(now: number): void {
    for (const id of LAYER_IDS) {
      const param = this.layers[id].gain;
      param.cancelAndHoldAtTime(now);
      param.setTargetAtTime(0, now, 0.02);
    }
  }

  getState(): MusicStateName {
    return this.stateName;
  }

  getTrackId(): MusicTrackId {
    return this.trackId;
  }

  getTrack(): MusicTrack {
    return this.track;
  }

  // Feel profile the player performs the current track with.
  getFeel(): TrackFeel {
    return this.feel;
  }

  getLoopBars(): number {
    return loopBarsForTrack(this.track);
  }

  getBeatSeconds(): number {
    return this.beatSeconds;
  }

  getBarSeconds(): number {
    return this.barSeconds;
  }

  isRunning(): boolean {
    return this.running;
  }

  getBarsScheduled(): number {
    return this.barsScheduled;
  }

  getNextBarTime(): number {
    return this.nextBarTime;
  }

  currentGains(): MixLevels {
    const out = {} as MixLevels;
    for (const id of LAYER_IDS) out[id] = Math.round(this.layers[id].gain.value * 1000) / 1000;
    return out;
  }

  // A state change takes effect on the next bar line, with the same smooth
  // layer fades as the phrase-to-phrase arrangement changes.
  setState(state: MusicStateName): void {
    if (this.stateName === state) return;
    this.stateName = state;
    this.onEvent?.({ type: 'state', state, bar: this.barsScheduled, time: this.ctx.currentTime });
  }

  // Switch to another track. While running, the old stage fades out and the
  // new track starts at bar 0 just ahead of the clock; the bar clock restarts.
  setTrack(trackId: MusicTrackId): void {
    if (!isTrackId(trackId) || trackId === this.trackId) return;
    const next = getTrack(trackId);
    this.trackId = next.id;
    this.track = next;
    this.feel = getTrackFeel(this.trackId);
    this.beatSeconds = beatSecondsForTrack(next);
    this.barSeconds = barSecondsForTrack(next);
    this.fadeSeconds = LAYER_FADE_BEATS * this.beatSeconds;
    this.onEvent?.({
      type: 'track',
      track: this.trackId,
      bar: this.running ? 0 : this.barsScheduled,
      time: this.ctx.currentTime,
    });
    if (this.running) this.start(this.ctx.currentTime + TRACK_SWITCH_DELAY_SECONDS);
  }

  // Radio handoff support: stop scheduling once `limit` bars have been
  // scheduled. The last scheduled bar still sounds through the crossfade.
  setBarLimit(limit: number | null): void {
    this.barLimit = limit === null || !Number.isFinite(limit) ? null : Math.max(0, Math.floor(limit));
  }

  // Start with bar 0 at `when`. Call update(now) often (for example every 40 ms).
  start(when: number): void {
    if (this.running) this.silenceLayers(this.ctx.currentTime);
    // Fresh stage: nothing scheduled for an earlier run can leak into this one.
    this.layers = this.createLayers();
    this.running = true;
    this.barsScheduled = 0;
    this.nextBarTime = when;
    const initial = targetsForTrackBar(this.track, this.stateName, 0);
    for (const id of LAYER_IDS) {
      this.layers[id].gain.setValueAtTime(initial[id], when);
    }
    this.scheduled = { ...initial };
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.silenceLayers(this.ctx.currentTime);
  }

  // Schedule every bar that starts inside the lookahead window.
  update(now: number): void {
    if (!this.running) return;
    // After a long stall (a sleeping tab), skip missed bars instead of bunching them.
    if (this.nextBarTime < now - 0.05) this.nextBarTime = now + 0.1;
    while (this.nextBarTime < now + LOOKAHEAD_SECONDS) {
      if (this.barLimit !== null && this.barsScheduled >= this.barLimit) break;
      this.scheduleBar(this.barsScheduled, this.nextBarTime);
      this.barsScheduled++;
      this.nextBarTime += this.barSeconds;
    }
  }

  private scheduleBar(bar: number, t0: number): void {
    const state = this.stateName;
    const track = this.track;
    const feel = this.feel;
    const seed = MUSIC_FEEL_SEED;
    const beatSeconds = this.beatSeconds;
    const loopBar = normalizeTrackBar(track, bar);
    const targets = targetsForTrackBar(track, state, bar);

    // Fade every layer whose level changes for this bar. Layers stay audible
    // through the bar line; no gain is ever stepped while the player runs.
    for (const id of LAYER_IDS) {
      const from = this.scheduled[id];
      const to = targets[id];
      if (from === to) continue;
      const param = this.layers[id].gain;
      param.setValueAtTime(from, t0);
      param.linearRampToValueAtTime(to, t0 + this.fadeSeconds);
      param.setValueAtTime(to, t0 + this.fadeSeconds + RAMP_PIN_SECONDS);
      this.onEvent?.({
        type: 'ramp',
        layer: id,
        from,
        to,
        time: t0,
        endTime: t0 + this.fadeSeconds,
      });
    }
    this.scheduled = { ...targets };

    // Only layers that play in this bar schedule notes.
    const layers: LayerId[] = [];

    // Human feel is seeded with the loop bar, so the 16-bar loop repeats its
    // movement on every pass. Notes never start before the bar line.
    const hitTime = (beat: number, layer: LayerId): number =>
      Math.max(
        t0,
        t0 + (beat + swingDelayBeats(feel, beat)) * beatSeconds + humanTimingSeconds(feel, layer, seed, loopBar, beat),
      );

    if (targets.pad > 0) {
      for (const seg of segmentsForTrackBar(track, bar)) {
        playPad(
          this.ctx,
          this.layers.pad,
          seg.pad,
          t0 + seg.atBeat * beatSeconds,
          seg.beats * beatSeconds,
          track.style.pad,
        );
      }
      layers.push('pad');
    }

    if (targets.bass > 0) {
      for (const note of bassNotesForTrackBar(track, bar)) {
        const shaped: BassNote = {
          ...note,
          velocity: shapeVelocity(feel, 'bass', note.velocity, seed, loopBar, note.beat),
          beats: shapeNoteLength(feel, 'bass', note.beats, seed, loopBar, note.beat),
        };
        playBass(
          this.ctx,
          this.layers.bass,
          this.noise,
          shaped,
          hitTime(note.beat, 'bass'),
          beatSeconds,
          track.style.bass,
          drivePumpDepth(state),
        );
      }
      layers.push('bass');
    }

    if (targets.lead > 0) {
      const lead = leadNotesForTrackBar(track, bar);
      const ornaments = ornamentsForBar(feel, lead, {
        seed,
        bar: loopBar,
        barBeats: track.barBeats,
        pool: chordForTrackBar(track, loopBar).arp,
      });
      for (const note of lead) {
        const shaped: LeadNote = {
          ...note,
          velocity: shapeVelocity(feel, 'lead', note.velocity, seed, loopBar, note.beat),
          beats: shapeNoteLength(feel, 'lead', note.beats, seed, loopBar, note.beat),
        };
        playLead(this.ctx, this.layers.lead, this.noise, shaped, hitTime(note.beat, 'lead'), beatSeconds, track.style.lead);
      }
      // Ornaments keep their short authored length and get shaped velocity.
      for (const ornament of ornaments) {
        const shaped: LeadNote = {
          beat: ornament.beat,
          midi: ornament.midi,
          beats: ornament.beats,
          velocity: shapeVelocity(feel, 'lead', ornament.velocity, seed, loopBar, ornament.beat),
        };
        playLead(this.ctx, this.layers.lead, this.noise, shaped, hitTime(ornament.beat, 'lead'), beatSeconds, track.style.lead);
      }
      layers.push('lead');
    }

    if (targets.pluck > 0) {
      for (const note of pluckNotesForTrackBar(track, bar)) {
        const shaped: PluckNote = {
          ...note,
          velocity: shapeVelocity(feel, 'pluck', note.velocity, seed, loopBar, note.beat),
        };
        const decayScale = shapeNoteLength(feel, 'pluck', 1, seed, loopBar, note.beat);
        playPluck(this.ctx, this.layers.pluck, shaped, hitTime(note.beat, 'pluck'), track.style.pluck, decayScale);
      }
      layers.push('pluck');
    }

    if (targets.rhythm > 0) {
      const hits = rhythmHitsForTrackBar(track, bar);
      const drums = track.style.drums;
      const shapedVelocity = (velocity: number, beat: number): number =>
        shapeVelocity(feel, 'rhythm', velocity, seed, loopBar, beat);
      if (drums.brush) {
        for (const hit of hits.brushes) {
          playBrush(
            this.ctx,
            this.layers.rhythm,
            this.noise,
            hitTime(hit.beat, 'rhythm'),
            hit.accent,
            shapedVelocity(hit.velocity, hit.beat),
            drums.brush,
          );
        }
      }
      if (drums.thump) {
        for (const hit of hits.thumps) {
          playThump(this.ctx, this.layers.rhythm, hitTime(hit.beat, 'rhythm'), shapedVelocity(hit.velocity, hit.beat), drums.thump);
        }
      }
      if (drums.kick) {
        for (const hit of hits.kicks) {
          playKick(this.ctx, this.layers.rhythm, this.noise, hitTime(hit.beat, 'rhythm'), shapedVelocity(hit.velocity, hit.beat), drums.kick);
        }
      }
      if (drums.snare) {
        for (const hit of hits.snares) {
          playSnare(this.ctx, this.layers.rhythm, this.noise, hitTime(hit.beat, 'rhythm'), shapedVelocity(hit.velocity, hit.beat), drums.snare);
        }
      }
      if (drums.hat) {
        for (const hit of hits.hats) {
          playHat(
            this.ctx,
            this.layers.rhythm,
            this.noise,
            hitTime(hit.beat, 'rhythm'),
            shapedVelocity(hit.velocity, hit.beat),
            hit.open === true,
            drums.hat,
          );
        }
      }
      if (drums.shaker) {
        for (const hit of hits.shakers) {
          playShaker(this.ctx, this.layers.rhythm, this.noise, hitTime(hit.beat, 'rhythm'), shapedVelocity(hit.velocity, hit.beat), drums.shaker);
        }
      }
      // Phrase-end fill: seeded by the loop bar, played only with drums the track has.
      for (const hit of phraseFill(feel, loopBar, track.barBeats, seed)) {
        const when = hitTime(hit.beat, 'rhythm');
        const velocity = shapedVelocity(hit.velocity, hit.beat);
        if (hit.kind === 'brush' && drums.brush) {
          playBrush(this.ctx, this.layers.rhythm, this.noise, when, velocity > 0.35, velocity, drums.brush);
        } else if (hit.kind === 'thump' && drums.thump) {
          playThump(this.ctx, this.layers.rhythm, when, velocity, drums.thump);
        } else if (hit.kind === 'kick' && drums.kick) {
          playKick(this.ctx, this.layers.rhythm, this.noise, when, velocity, drums.kick);
        } else if (hit.kind === 'snare' && drums.snare) {
          playSnare(this.ctx, this.layers.rhythm, this.noise, when, velocity, drums.snare);
        } else if (hit.kind === 'hat' && drums.hat) {
          playHat(this.ctx, this.layers.rhythm, this.noise, when, velocity, hit.open === true, drums.hat);
        } else if (hit.kind === 'shaker' && drums.shaker) {
          playShaker(this.ctx, this.layers.rhythm, this.noise, when, velocity, drums.shaker);
        }
      }
      layers.push('rhythm');
    }

    if (targets.bells > 0) {
      for (const note of bellNotesForTrackBar(track, bar)) {
        const shaped: BellNote = {
          ...note,
          velocity: shapeVelocity(feel, 'bells', note.velocity, seed, loopBar, note.beat),
          beats: shapeNoteLength(feel, 'bells', note.beats, seed, loopBar, note.beat),
        };
        playBell(this.ctx, this.layers.bells, shaped, hitTime(note.beat, 'bells'), beatSeconds, track.style.bell);
      }
      layers.push('bells');
    }

    this.onEvent?.({ type: 'bar', bar, loopBar, time: t0, state, targets, layers });
  }
}
