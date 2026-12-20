#!/usr/bin/env bun
// AUD-041: Offline sound generator for Tycoon 3D.
//
// Renders the whole audio pack from code only: pure TypeScript with the Bun
// and Node standard library. No external samples, downloads, network calls or
// third-party audio packages. Every file is 48 kHz, 16-bit PCM mono WAV.
//
// Sound design is layered synthesis: detuned partial stacks, shaped noise,
// resonant biquad filters, attack transients, tanh saturation and a small
// feedback reverb. Each one-shot has three variants with their own pitch,
// gain (peak target) and timing changes. A fixed seed gives identical bytes.
//
// Usage: bun run scripts/gen-audio.ts
// Writes: public/audio/*.wav and public/audio/manifest.json

import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'public', 'audio');
const MANIFEST_PATH = path.join(OUT_DIR, 'manifest.json');

const SR = 48000;
const SEED = 41041;
const LICENSE = 'CC0-1.0';
const TARGET_PEAK_DB = -2.0;
const LOOP_FADE_SECONDS = 0.16;
const ONE_SHOT_VARIANTS = 3;

type Rng = () => number;

interface PitchTiming {
  readonly pitch: number;
  readonly timing: number;
}

interface ReverbOpts {
  readonly wet: number;
  readonly feedback?: number;
  readonly damp?: number;
}

type Build = (buf: Float64Array, rng: Rng, totalSec: number, p: PitchTiming) => void;

type SoundKind = 'oneShot' | 'transportCue' | 'loop' | 'ambience';

interface Recipe {
  readonly key: string;
  readonly kind: SoundKind;
  readonly gain: number;
  readonly duration: number;
  // One-shot variant count (2 or 3). Default is 3.
  readonly variants?: number;
  readonly reverb?: ReverbOpts;
  readonly build: Build;
}

// --- Deterministic helpers ----------------------------------------------------

function hashString(text: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Mulberry32: small, fast and identical on every platform.
function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

// --- DSP core ------------------------------------------------------------------

type FilterType = 'lowpass' | 'highpass' | 'bandpass';

interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
  z1: number;
  z2: number;
}

function setBiquadCoeffs(b: Biquad, type: FilterType, freq: number, q: number): void {
  const f = clamp(freq, 20, SR * 0.45);
  const quality = Math.max(0.1, q);
  const w0 = (2 * Math.PI * f) / SR;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * quality);
  const a0 = 1 + alpha;
  let b0: number;
  let b1: number;
  let b2: number;
  if (type === 'lowpass') {
    b0 = (1 - cos) / 2;
    b1 = 1 - cos;
    b2 = (1 - cos) / 2;
  } else if (type === 'highpass') {
    b0 = (1 + cos) / 2;
    b1 = -(1 + cos);
    b2 = (1 + cos) / 2;
  } else {
    // Bandpass with 0 dB peak gain.
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
  }
  b.b0 = b0 / a0;
  b.b1 = b1 / a0;
  b.b2 = b2 / a0;
  b.a1 = (-2 * cos) / a0;
  b.a2 = (1 - alpha) / a0;
}

function makeBiquad(type: FilterType, freq: number, q: number): Biquad {
  const b: Biquad = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0, z1: 0, z2: 0 };
  setBiquadCoeffs(b, type, freq, q);
  return b;
}

// Transposed direct form II.
function processBiquad(b: Biquad, x: number): number {
  const y = b.b0 * x + b.z1;
  b.z1 = b.b1 * x - b.a1 * y + b.z2;
  b.z2 = b.b2 * x - b.a2 * y;
  return y;
}

interface NoiseOpts {
  gain?: number;
  attack?: number;
  hold?: number;
  decay?: number;
  sustain?: boolean;
  filter?: FilterType;
  freq?: number;
  freqEnd?: number;
  q?: number;
  drive?: number;
  amHz?: number;
  amDepth?: number;
}

function addNoise(buf: Float64Array, startSec: number, durSec: number, o: NoiseOpts, rng: Rng): void {
  const start = Math.max(0, Math.floor(startSec * SR));
  const len = Math.min(buf.length - start, Math.max(1, Math.floor(durSec * SR)));
  if (len <= 0) return;
  const gain = o.gain ?? 0.2;
  const attack = Math.max(0.0005, o.attack ?? 0.005);
  const hold = o.hold ?? 0;
  const decay = Math.max(0.004, o.decay ?? durSec * 0.4);
  const sustain = o.sustain === true;
  const type = o.filter ?? 'bandpass';
  const f0 = o.freq ?? 1000;
  const f1 = o.freqEnd ?? f0;
  const q = o.q ?? 1;
  const drive = o.drive ?? 1;
  const tanhDrive = Math.tanh(drive);
  const amHz = o.amHz ?? 0;
  const amDepth = o.amDepth ?? 0;
  const filt = makeBiquad(type, f0, q);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    if ((i & 31) === 0 && f1 !== f0) {
      setBiquadCoeffs(filt, type, f0 * Math.pow(f1 / f0, i / len), q);
    }
    let env: number;
    if (t < attack) env = t / attack;
    else if (sustain) env = 1;
    else if (t < attack + hold) env = 1;
    else env = Math.exp(-(t - attack - hold) / decay);
    if (!sustain) {
      const remaining = (len - i) / SR;
      if (remaining < 0.003) env *= remaining / 0.003;
    }
    const white = rng() * 2 - 1;
    let y = processBiquad(filt, white);
    if (drive > 1.0001) y = Math.tanh(y * drive) / tanhDrive;
    if (amHz > 0 && amDepth > 0) {
      y *= 1 - amDepth * (0.5 - 0.5 * Math.cos(2 * Math.PI * amHz * t));
    }
    buf[start + i] += y * env * gain;
  }
}

interface ToneOpts {
  gain?: number;
  attack?: number;
  hold?: number;
  decay?: number;
  sustain?: boolean;
  partials?: number[];
  partialGains?: number[];
  detuneCents?: number;
  drive?: number;
  vibratoHz?: number;
  vibratoCents?: number;
  glideTo?: number;
  glideTime?: number;
  amHz?: number;
  amDepth?: number;
  attackNoise?: number;
  noiseFreq?: number;
}

function addTone(
  buf: Float64Array,
  startSec: number,
  durSec: number,
  freqHz: number,
  o: ToneOpts,
  rng: Rng,
): void {
  const start = Math.max(0, Math.floor(startSec * SR));
  const len = Math.min(buf.length - start, Math.max(1, Math.floor(durSec * SR)));
  if (len <= 0 || freqHz <= 0) return;
  const gain = o.gain ?? 0.2;
  const attack = Math.max(0.0005, o.attack ?? 0.005);
  const hold = o.hold ?? 0;
  const decay = Math.max(0.004, o.decay ?? 0.1);
  const sustain = o.sustain === true;
  const ratios = o.partials ?? [1, 2, 3];
  const pgains = o.partialGains ?? ratios.map((_, i) => 1 / (1 + i * 1.6));
  const detune = o.detuneCents ?? 6;
  const drive = o.drive ?? 1;
  const tanhDrive = Math.tanh(drive);
  const detuneUp = Math.pow(2, detune / 1200);
  const detuneDown = Math.pow(2, -detune / 1200);

  interface Voice {
    ratio: number;
    gain: number;
    detune: number;
    phase: number;
  }
  const voices: Voice[] = [];
  ratios.forEach((ratio, i) => {
    if (ratio <= 0) return;
    if (freqHz * ratio * Math.max(detuneUp, 1) > SR * 46) return;
    const voiceGain = pgains[i] ?? 1 / (1 + i * 1.6);
    const phase = rng() * 0.35;
    if (detune > 0) {
      // Detuned pair around each partial: the core of the layered sound.
      voices.push({ ratio, gain: voiceGain * 0.5, detune: detuneUp, phase });
      voices.push({ ratio, gain: voiceGain * 0.5, detune: detuneDown, phase: phase + 0.7 });
    } else {
      voices.push({ ratio, gain: voiceGain, detune: 1, phase });
    }
  });

  const glideTo = o.glideTo ?? 1;
  const glideTime = Math.max(0.001, o.glideTime ?? durSec);
  const vibHz = o.vibratoHz ?? 0;
  const vibCents = o.vibratoCents ?? 0;
  const amHz = o.amHz ?? 0;
  const amDepth = o.amDepth ?? 0;
  const twoPi = Math.PI * 2;

  for (let i = 0; i < len; i++) {
    const t = i / SR;
    let env: number;
    if (t < attack) env = t / attack;
    else if (sustain) env = 1;
    else if (t < attack + hold) env = 1;
    else env = Math.exp(-(t - attack - hold) / decay);
    if (!sustain) {
      const remaining = (len - i) / SR;
      if (remaining < 0.003) env *= remaining / 0.003;
    }
    const k = Math.min(1, t / glideTime);
    let f = freqHz * Math.pow(glideTo, k);
    if (vibHz > 0 && vibCents > 0) {
      f *= Math.pow(2, (vibCents / 1200) * Math.sin(twoPi * vibHz * t));
    }
    let y = 0;
    for (const v of voices) {
      v.phase += (twoPi * f * v.ratio * v.detune) / SR;
      if (v.phase > twoPi) v.phase -= twoPi;
      y += Math.sin(v.phase) * v.gain;
    }
    if (drive > 1.0001) y = Math.tanh(y * drive) / tanhDrive;
    if (amHz > 0 && amDepth > 0) {
      y *= 1 - amDepth * (0.5 - 0.5 * Math.cos(twoPi * amHz * t));
    }
    buf[start + i] += y * env * gain;
  }

  if (o.attackNoise && o.attackNoise > 0) {
    addNoise(
      buf,
      startSec,
      0.035,
      {
        gain: gain * o.attackNoise,
        filter: 'bandpass',
        freq: clamp(o.noiseFreq ?? freqHz * 3, 200, 9000),
        q: 1.1,
        attack: 0.0006,
        decay: 0.008,
        drive: 1.6,
      },
      rng,
    );
  }
}

function addTap(buf: Float64Array, rng: Rng, at: number, freq: number, gain: number): void {
  addTone(
    buf,
    at,
    0.18,
    freq,
    {
      gain,
      attack: 0.0015,
      decay: 0.022,
      partials: [1, 2, 3.01],
      partialGains: [1, 0.35, 0.14],
      detuneCents: 4,
      drive: 1.3,
      attackNoise: 0.22,
      noiseFreq: clamp(freq * 1.6, 300, 9000),
    },
    rng,
  );
  addTone(
    buf,
    at,
    0.18,
    freq * 0.5,
    { gain: gain * 0.4, attack: 0.002, decay: 0.03, partials: [1, 2], detuneCents: 3, drive: 1.1 },
    rng,
  );
  addNoise(
    buf,
    at,
    0.06,
    {
      gain: gain * 0.35,
      filter: 'bandpass',
      freq: clamp(freq * 1.5, 300, 9000),
      q: 1.4,
      attack: 0.0008,
      decay: 0.007,
      drive: 1.5,
    },
    rng,
  );
}

// Low thump with a falling pitch, sub partial, saturation and a noise burst.
function addThump(
  buf: Float64Array,
  rng: Rng,
  at: number,
  fStart: number,
  fEnd: number,
  dur: number,
  gain: number,
  drive = 1.6,
): void {
  addTone(
    buf,
    at,
    dur * 1.6,
    fStart,
    {
      gain,
      attack: 0.003,
      decay: dur * 0.22,
      partials: [1, 2, 3],
      partialGains: [1, 0.28, 0.12],
      detuneCents: 3,
      drive,
      glideTo: fEnd / fStart,
      glideTime: dur * 0.5,
    },
    rng,
  );
  addNoise(
    buf,
    at,
    dur,
    {
      gain: gain * 0.35,
      filter: 'lowpass',
      freq: clamp(fStart * 3.5, 120, 4000),
      q: 0.7,
      attack: 0.002,
      decay: dur * 0.2,
      drive: 1.4,
    },
    rng,
  );
}

// Bright bell: inharmonic detuned partials plus a band-passed strike transient.
function addBell(
  buf: Float64Array,
  rng: Rng,
  at: number,
  freq: number,
  gain: number,
  decay: number,
  opts: Partial<ToneOpts> = {},
): void {
  addTone(
    buf,
    at,
    Math.max(0.12, decay * 4.5 + 0.08),
    freq,
    {
      gain,
      attack: 0.004,
      decay,
      partials: [1, 2.0, 2.76, 4.07],
      partialGains: [1, 0.45, 0.28, 0.16],
      detuneCents: 8,
      drive: 1.25,
      ...opts,
    },
    rng,
  );
  addNoise(
    buf,
    at,
    0.05,
    {
      gain: gain * 0.4,
      filter: 'bandpass',
      freq: clamp(freq * 3.2, 600, 9000),
      q: 1.2,
      attack: 0.0006,
      decay: 0.008,
      drive: 1.5,
    },
    rng,
  );
}

// Horn note: detuned odd/even partial stack with vibrato, saturation and breath.
function addHorn(
  buf: Float64Array,
  rng: Rng,
  at: number,
  freq: number,
  gain: number,
  o: { dur?: number; attack?: number; hold?: number; decay?: number; drive?: number } = {},
): void {
  addTone(
    buf,
    at,
    o.dur ?? 0.9,
    freq,
    {
      gain,
      attack: o.attack ?? 0.025,
      hold: o.hold ?? 0.36,
      decay: o.decay ?? 0.24,
      partials: [1, 2, 3, 4, 5, 6],
      partialGains: [1, 0.62, 0.42, 0.3, 0.2, 0.12],
      detuneCents: 9,
      drive: o.drive ?? 1.8,
      vibratoHz: 4.5,
      vibratoCents: 5,
      attackNoise: 0.08,
      noiseFreq: clamp(freq * 4, 400, 8000),
    },
    rng,
  );
  addNoise(
    buf,
    at,
    0.4,
    {
      gain: gain * 0.3,
      filter: 'bandpass',
      freq: clamp(freq * 2, 250, 6000),
      q: 0.7,
      attack: 0.04,
      decay: 0.18,
      drive: 1.3,
    },
    rng,
  );
}

// Comb + allpass Schroeder reverb. Adds a warm room tail inside the buffer.
function applyReverb(buf: Float64Array, o: ReverbOpts): void {
  if (o.wet <= 0) return;
  const feedback = clamp(o.feedback ?? 0.8, 0, 0.93);
  const damp = clamp(o.damp ?? 0.28, 0, 0.9);
  const n = buf.length;
  const input = Float64Array.from(buf);
  const scale = SR / 44100;
  const combTimes = [1557, 1617, 1491, 1422].map((d) => Math.round(d * scale));
  const allpassTimes = [225, 556, 441].map((d) => Math.round(d * scale));
  const combs = combTimes.map((d) => ({ buf: new Float64Array(d), idx: 0, lp: 0 }));
  const allpasses = allpassTimes.map((d) => ({ buf: new Float64Array(d), idx: 0 }));
  const wetOut = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x = input[i];
    let sum = 0;
    for (const c of combs) {
      const y = c.buf[c.idx];
      c.lp = y * (1 - damp) + c.lp * damp;
      c.buf[c.idx] = x + c.lp * feedback;
      c.idx++;
      if (c.idx >= c.buf.length) c.idx = 0;
      sum += y;
    }
    let a = sum * 0.25;
    for (const ap of allpasses) {
      const delayed = ap.buf[ap.idx];
      const out = delayed - a;
      ap.buf[ap.idx] = a + delayed * 0.5;
      ap.idx++;
      if (ap.idx >= ap.buf.length) ap.idx = 0;
      a = out;
    }
    wetOut[i] = a;
  }
  for (let i = 0; i < n; i++) buf[i] += wetOut[i] * o.wet;
}

// --- Sound recipes -------------------------------------------------------------
// 25 SoundNames (src/audio/synth.ts), 10 transport cues (transportVoices.ts),
// 6 engine/transport loops and 4 ambience beds.

const ONE_SHOTS: Recipe[] = [
  {
    key: 'uiClick',
    kind: 'oneShot',
    gain: 0.8,
    duration: 0.14,
    reverb: { wet: 0.22 },
    build: (buf, rng, _t, p) => {
      addTap(buf, rng, 0, 1046.5 * p.pitch, 0.5);
      addTone(
        buf,
        0,
        0.1,
        196 * p.pitch,
        { gain: 0.12, attack: 0.002, decay: 0.02, partials: [1, 2], detuneCents: 3, drive: 1.2 },
        rng,
      );
      addNoise(
        buf,
        0,
        0.04,
        { gain: 0.1, filter: 'bandpass', freq: 5200 * p.pitch, q: 0.9, decay: 0.006, drive: 1.4 },
        rng,
      );
    },
  },
  {
    key: 'roadBuild',
    kind: 'oneShot',
    gain: 0.8,
    duration: 0.42,
    reverb: { wet: 0.25 },
    build: (buf, rng, _t, p) => {
      const midis = [67, 69, 72];
      for (let i = 0; i < midis.length; i++) {
        const at = i * 0.055 * p.timing;
        const freq = midiToFreq(midis[i]) * p.pitch;
        addTap(buf, rng, at, freq, 0.36 + i * 0.06);
        addTone(
          buf,
          at,
          0.14,
          freq * 0.5,
          { gain: 0.08, attack: 0.003, decay: 0.04, partials: [1, 2], detuneCents: 3, drive: 1.2 },
          rng,
        );
      }
      addNoise(
        buf,
        0,
        0.2,
        { gain: 0.07, filter: 'bandpass', freq: 900 * p.pitch, q: 0.6, attack: 0.01, decay: 0.06, drive: 1.2 },
        rng,
      );
    },
  },
  {
    key: 'roadRemove',
    kind: 'oneShot',
    gain: 0.8,
    duration: 0.34,
    reverb: { wet: 0.14 },
    build: (buf, rng, _t, p) => {
      addNoise(
        buf,
        0,
        0.22,
        {
          gain: 0.46,
          filter: 'bandpass',
          freq: 1400 * p.pitch,
          freqEnd: 420 * p.pitch,
          q: 0.85,
          attack: 0.01,
          decay: 0.1,
          drive: 1.9,
        },
        rng,
      );
      addTone(
        buf,
        0,
        0.2,
        230 * p.pitch,
        {
          gain: 0.26,
          attack: 0.006,
          decay: 0.07,
          partials: [1, 2.02, 3.01],
          partialGains: [1, 0.3, 0.15],
          detuneCents: 5,
          drive: 1.4,
          glideTo: 0.62,
          glideTime: 0.09 * p.timing,
        },
        rng,
      );
      addNoise(
        buf,
        0,
        0.05,
        {
          gain: 0.2,
          filter: 'bandpass',
          freq: 2600 * p.pitch,
          q: 1.3,
          attack: 0.0008,
          decay: 0.007,
          drive: 1.4,
        },
        rng,
      );
    },
  },
  {
    key: 'depotBuild',
    kind: 'oneShot',
    gain: 0.85,
    duration: 0.42,
    reverb: { wet: 0.2 },
    build: (buf, rng, _t, p) => {
      addThump(buf, rng, 0, 168 * p.pitch, 80 * p.pitch, 0.24 * p.timing, 0.55, 1.6);
      addTone(
        buf,
        0,
        0.25,
        392 * p.pitch,
        {
          gain: 0.16,
          attack: 0.002,
          decay: 0.05,
          partials: [1, 1.48, 2.13, 2.9],
          partialGains: [1, 0.5, 0.3, 0.15],
          detuneCents: 7,
          drive: 1.8,
        },
        rng,
      );
      addNoise(
        buf,
        0,
        0.14,
        {
          gain: 0.22,
          filter: 'bandpass',
          freq: 340 * p.pitch,
          q: 0.8,
          attack: 0.003,
          decay: 0.035,
          drive: 1.6,
        },
        rng,
      );
    },
  },
  {
    key: 'stationBuild',
    kind: 'oneShot',
    gain: 0.8,
    duration: 0.38,
    reverb: { wet: 0.3 },
    build: (buf, rng, _t, p) => {
      addBell(buf, rng, 0, 1046.5 * p.pitch, 0.3, 0.11 * p.timing);
      addBell(buf, rng, 0.02 * p.timing, 1318.5 * p.pitch, 0.14, 0.08 * p.timing);
      addThump(buf, rng, 0, 150 * p.pitch, 108 * p.pitch, 0.1, 0.18, 1.4);
      addNoise(
        buf,
        0,
        0.07,
        {
          gain: 0.14,
          filter: 'bandpass',
          freq: 2600 * p.pitch,
          q: 1.1,
          attack: 0.001,
          decay: 0.01,
          drive: 1.4,
        },
        rng,
      );
    },
  },
  {
    key: 'bulldoze',
    kind: 'oneShot',
    gain: 0.85,
    duration: 0.42,
    reverb: { wet: 0.14 },
    build: (buf, rng, _t, p) => {
      addThump(buf, rng, 0, 142 * p.pitch, 62 * p.pitch, 0.26 * p.timing, 0.5, 1.8);
      addNoise(
        buf,
        0,
        0.3,
        {
          gain: 0.42,
          filter: 'bandpass',
          freq: 700 * p.pitch,
          freqEnd: 380 * p.pitch,
          q: 0.7,
          attack: 0.008,
          decay: 0.12,
          drive: 1.9,
        },
        rng,
      );
      addNoise(
        buf,
        0.01,
        0.28,
        {
          gain: 0.24,
          filter: 'lowpass',
          freq: 280 * p.pitch,
          q: 0.9,
          attack: 0.01,
          decay: 0.16,
          drive: 1.5,
        },
        rng,
      );
    },
  },
  {
    key: 'buyTruck',
    kind: 'oneShot',
    gain: 0.85,
    duration: 0.92,
    variants: 2,
    reverb: { wet: 0.2 },
    build: (buf, rng, _t, p) => {
      addHorn(buf, rng, 0, midiToFreq(67) * p.pitch, 0.27, {
        dur: 0.3,
        attack: 0.012,
        hold: 0.085 * p.timing,
        decay: 0.075,
        drive: 1.7,
      });
      addHorn(buf, rng, 0.17 * p.timing, midiToFreq(72) * p.pitch, 0.25, {
        dur: 0.34,
        attack: 0.012,
        hold: 0.12 * p.timing,
        decay: 0.1,
        drive: 1.7,
      });
      const eng = 0.4 * p.timing;
      addTone(
        buf,
        eng,
        0.42,
        55 * p.pitch,
        {
          gain: 0.26,
          attack: 0.03,
          decay: 0.18,
          partials: [1, 2, 3],
          partialGains: [1, 0.45, 0.2],
          detuneCents: 6,
          drive: 1.8,
          glideTo: 1.6,
          glideTime: 0.22,
          attackNoise: 0.2,
          noiseFreq: 520,
        },
        rng,
      );
      addNoise(
        buf,
        eng,
        0.3,
        {
          gain: 0.16,
          filter: 'bandpass',
          freq: 720 * p.pitch,
          freqEnd: 420 * p.pitch,
          q: 0.7,
          attack: 0.025,
          decay: 0.12,
          drive: 1.5,
        },
        rng,
      );
    },
  },
  {
    key: 'orderAdd',
    kind: 'oneShot',
    gain: 0.7,
    duration: 0.18,
    reverb: { wet: 0.16 },
    build: (buf, rng, _t, p) => {
      addNoise(
        buf,
        0,
        0.06,
        {
          gain: 0.24,
          filter: 'bandpass',
          freq: 3200 * p.pitch,
          q: 0.8,
          attack: 0.0008,
          decay: 0.014,
          drive: 1.5,
        },
        rng,
      );
      addTone(
        buf,
        0,
        0.12,
        880 * p.pitch,
        {
          gain: 0.24,
          attack: 0.002,
          decay: 0.032,
          partials: [1, 2, 3.01],
          partialGains: [1, 0.4, 0.2],
          detuneCents: 5,
          drive: 1.2,
        },
        rng,
      );
      addTone(
        buf,
        0,
        0.1,
        440 * p.pitch,
        { gain: 0.1, attack: 0.002, decay: 0.02, partials: [1, 2], detuneCents: 3, drive: 1.1 },
        rng,
      );
    },
  },
  {
    key: 'orderRemove',
    kind: 'oneShot',
    gain: 0.7,
    duration: 0.18,
    reverb: { wet: 0.16 },
    build: (buf, rng, _t, p) => {
      addNoise(
        buf,
        0,
        0.06,
        {
          gain: 0.22,
          filter: 'bandpass',
          freq: 2400 * p.pitch,
          q: 0.8,
          attack: 0.0008,
          decay: 0.02,
          drive: 1.4,
        },
        rng,
      );
      addTone(
        buf,
        0,
        0.12,
        659.3 * p.pitch,
        {
          gain: 0.24,
          attack: 0.002,
          decay: 0.038,
          partials: [1, 2, 3.01],
          partialGains: [1, 0.35, 0.16],
          detuneCents: 5,
          drive: 1.25,
        },
        rng,
      );
    },
  },
  {
    key: 'orderMove',
    kind: 'oneShot',
    gain: 0.7,
    duration: 0.22,
    reverb: { wet: 0.16 },
    build: (buf, rng, _t, p) => {
      addNoise(
        buf,
        0,
        0.16,
        {
          gain: 0.34,
          filter: 'bandpass',
          freq: 850 * p.pitch,
          freqEnd: 1500 * p.pitch,
          q: 1.0,
          attack: 0.018,
          decay: 0.045,
          drive: 1.5,
        },
        rng,
      );
      addTone(
        buf,
        0,
        0.14,
        440 * p.pitch,
        {
          gain: 0.12,
          attack: 0.006,
          decay: 0.04,
          partials: [1, 2],
          detuneCents: 4,
          drive: 1.2,
          glideTo: 1.12,
          glideTime: 0.06 * p.timing,
        },
        rng,
      );
    },
  },
  {
    key: 'orderLoad',
    kind: 'oneShot',
    gain: 0.7,
    duration: 0.22,
    reverb: { wet: 0.14 },
    build: (buf, rng, _t, p) => {
      addNoise(
        buf,
        0,
        0.05,
        {
          gain: 0.26,
          filter: 'bandpass',
          freq: 2500 * p.pitch,
          q: 1.1,
          attack: 0.0008,
          decay: 0.01,
          drive: 1.4,
        },
        rng,
      );
      addNoise(
        buf,
        0.035 * p.timing,
        0.05,
        {
          gain: 0.24,
          filter: 'bandpass',
          freq: 1800 * p.pitch,
          q: 1.1,
          attack: 0.0008,
          decay: 0.012,
          drive: 1.4,
        },
        rng,
      );
      addTone(
        buf,
        0,
        0.1,
        220 * p.pitch,
        {
          gain: 0.22,
          attack: 0.003,
          decay: 0.025,
          partials: [1, 2, 3],
          partialGains: [1, 0.4, 0.2],
          detuneCents: 4,
          drive: 1.3,
        },
        rng,
      );
    },
  },
  {
    key: 'ordersClear',
    kind: 'oneShot',
    gain: 0.75,
    duration: 0.55,
    reverb: { wet: 0.28 },
    build: (buf, rng, _t, p) => {
      addBell(buf, rng, 0, midiToFreq(76) * p.pitch, 0.26, 0.19 * p.timing);
      addBell(buf, rng, 0.11 * p.timing, midiToFreq(72) * p.pitch, 0.24, 0.22 * p.timing);
      addNoise(
        buf,
        0.11 * p.timing,
        0.09,
        {
          gain: 0.08,
          filter: 'bandpass',
          freq: 3000 * p.pitch,
          q: 0.8,
          attack: 0.002,
          decay: 0.02,
          drive: 1.2,
        },
        rng,
      );
    },
  },
  {
    key: 'error',
    kind: 'oneShot',
    gain: 0.75,
    duration: 0.48,
    reverb: { wet: 0.2 },
    build: (buf, rng, _t, p) => {
      const notes = [64, 60];
      for (let i = 0; i < notes.length; i++) {
        const at = i * 0.11 * p.timing;
        addTone(
          buf,
          at,
          0.32,
          midiToFreq(notes[i]) * p.pitch,
          {
            gain: 0.3,
            attack: 0.01,
            hold: 0.05 * p.timing,
            decay: 0.085,
            partials: [1, 2, 3, 4, 5],
            partialGains: [1, 0.5, 0.33, 0.22, 0.14],
            detuneCents: 6,
            drive: 2.2,
            attackNoise: 0.08,
            noiseFreq: 900,
          },
          rng,
        );
        addNoise(
          buf,
          at,
          0.14,
          {
            gain: 0.1,
            filter: 'lowpass',
            freq: 900 * p.pitch,
            q: 0.8,
            decay: 0.06,
            drive: 1.3,
          },
          rng,
        );
      }
    },
  },
  {
    key: 'cargoLoad',
    kind: 'oneShot',
    gain: 0.75,
    duration: 0.36,
    reverb: { wet: 0.24 },
    build: (buf, rng, _t, p) => {
      const midis = [72, 76, 79];
      for (let i = 0; i < midis.length; i++) {
        const at = i * 0.055 * p.timing;
        addTone(
          buf,
          at,
          0.18,
          midiToFreq(midis[i]) * p.pitch,
          {
            gain: 0.22,
            attack: 0.003,
            decay: 0.06,
            partials: [1, 2, 3],
            partialGains: [1, 0.35, 0.15],
            detuneCents: 4,
            drive: 1.25,
            attackNoise: 0.2,
            noiseFreq: 1500 + i * 200,
          },
          rng,
        );
        addNoise(
          buf,
          at,
          0.05,
          {
            gain: 0.1,
            filter: 'bandpass',
            freq: 900 + i * 130,
            q: 1.0,
            attack: 0.001,
            decay: 0.012,
            drive: 1.3,
          },
          rng,
        );
      }
    },
  },
  {
    key: 'fullLoaded',
    kind: 'oneShot',
    gain: 0.8,
    duration: 0.65,
    reverb: { wet: 0.32 },
    build: (buf, rng, _t, p) => {
      addBell(buf, rng, 0, midiToFreq(79) * p.pitch, 0.24, 0.24 * p.timing);
      addBell(buf, rng, 0.1 * p.timing, midiToFreq(84) * p.pitch, 0.26, 0.26 * p.timing);
      addNoise(
        buf,
        0.1 * p.timing,
        0.16,
        {
          gain: 0.12,
          filter: 'bandpass',
          freq: 3800 * p.pitch,
          q: 0.7,
          attack: 0.003,
          decay: 0.05,
          drive: 1.3,
        },
        rng,
      );
    },
  },
  {
    key: 'coin',
    kind: 'oneShot',
    gain: 0.8,
    duration: 0.78,
    reverb: { wet: 0.32 },
    build: (buf, rng, _t, p) => {
      addThump(buf, rng, 0, 190 * p.pitch, 115 * p.pitch, 0.12, 0.38, 1.6);
      addNoise(
        buf,
        0,
        0.09,
        {
          gain: 0.2,
          filter: 'bandpass',
          freq: 520 * p.pitch,
          q: 0.8,
          decay: 0.03,
          drive: 1.4,
        },
        rng,
      );
      const c = 0.12 * p.timing;
      addBell(buf, rng, c, midiToFreq(84) * p.pitch, 0.28, 0.34 * p.timing);
      addBell(buf, rng, c, midiToFreq(88) * p.pitch, 0.15, 0.24 * p.timing);
      addBell(buf, rng, c, midiToFreq(91) * p.pitch, 0.1, 0.18 * p.timing);
      addNoise(
        buf,
        c,
        0.08,
        {
          gain: 0.14,
          filter: 'bandpass',
          freq: 4200 * p.pitch,
          q: 0.7,
          attack: 0.002,
          decay: 0.02,
          drive: 1.3,
        },
        rng,
      );
    },
  },
  {
    key: 'truckStart',
    kind: 'oneShot',
    gain: 0.8,
    duration: 0.45,
    reverb: { wet: 0.16 },
    build: (buf, rng, _t, p) => {
      addNoise(
        buf,
        0,
        0.3,
        {
          gain: 0.34,
          filter: 'bandpass',
          freq: 1500 * p.pitch,
          freqEnd: 680 * p.pitch,
          q: 0.7,
          attack: 0.012,
          decay: 0.16,
          drive: 1.6,
        },
        rng,
      );
      addTone(
        buf,
        0.03 * p.timing,
        0.36,
        58 * p.pitch,
        {
          gain: 0.3,
          attack: 0.03,
          decay: 0.18,
          partials: [1, 2, 3],
          partialGains: [1, 0.45, 0.2],
          detuneCents: 6,
          drive: 1.9,
          glideTo: 1.55,
          glideTime: 0.2,
        },
        rng,
      );
      addThump(buf, rng, 0.03 * p.timing, 115 * p.pitch, 70 * p.pitch, 0.14, 0.16, 1.5);
    },
  },
  {
    key: 'truckArrive',
    kind: 'oneShot',
    gain: 0.78,
    duration: 0.34,
    reverb: { wet: 0.16 },
    build: (buf, rng, _t, p) => {
      addNoise(
        buf,
        0,
        0.24,
        {
          gain: 0.34,
          filter: 'bandpass',
          freq: 950 * p.pitch,
          freqEnd: 400 * p.pitch,
          q: 0.7,
          attack: 0.01,
          decay: 0.11,
          drive: 1.6,
        },
        rng,
      );
      addTone(
        buf,
        0,
        0.27,
        105 * p.pitch,
        {
          gain: 0.28,
          attack: 0.008,
          decay: 0.09,
          partials: [1, 2, 3],
          partialGains: [1, 0.35, 0.15],
          detuneCents: 5,
          drive: 1.5,
          glideTo: 0.64,
          glideTime: 0.08 * p.timing,
        },
        rng,
      );
      addNoise(
        buf,
        0,
        0.05,
        {
          gain: 0.16,
          filter: 'bandpass',
          freq: 1800 * p.pitch,
          q: 1.2,
          attack: 0.0008,
          decay: 0.008,
          drive: 1.4,
        },
        rng,
      );
    },
  },
  {
    key: 'alert',
    kind: 'oneShot',
    gain: 0.8,
    duration: 0.66,
    reverb: { wet: 0.3 },
    build: (buf, rng, _t, p) => {
      const notes = [69, 67];
      for (let i = 0; i < notes.length; i++) {
        const at = i * 0.17 * p.timing;
        addTone(
          buf,
          at,
          0.5,
          midiToFreq(notes[i]) * p.pitch,
          {
            gain: 0.32,
            attack: 0.006,
            decay: i === 0 ? 0.22 : 0.26,
            partials: [1, 2, 3],
            partialGains: [1, 0.32, 0.14],
            detuneCents: 9,
            drive: 1.3,
            attackNoise: 0.12,
            noiseFreq: 1400,
          },
          rng,
        );
        addNoise(
          buf,
          at,
          0.08,
          { gain: 0.07, filter: 'bandpass', freq: 1900, q: 0.8, decay: 0.02, drive: 1.2 },
          rng,
        );
      }
    },
  },
  {
    key: 'routeRecovered',
    kind: 'oneShot',
    gain: 0.78,
    duration: 0.64,
    reverb: { wet: 0.32 },
    build: (buf, rng, _t, p) => {
      addBell(buf, rng, 0, midiToFreq(67) * p.pitch, 0.28, 0.2 * p.timing);
      addBell(buf, rng, 0.1 * p.timing, midiToFreq(74) * p.pitch, 0.26, 0.28 * p.timing);
    },
  },
  {
    key: 'ghostStop',
    kind: 'oneShot',
    gain: 0.72,
    duration: 0.62,
    reverb: { wet: 0.3 },
    build: (buf, rng, _t, p) => {
      const notes = [76, 72, 69];
      for (let i = 0; i < notes.length; i++) {
        const at = i * 0.09 * p.timing;
        addTone(
          buf,
          at,
          0.36,
          midiToFreq(notes[i]) * p.pitch,
          {
            gain: 0.26,
            attack: 0.006,
            decay: 0.15 * p.timing,
            partials: [1, 2, 3.01],
            partialGains: [1, 0.35, 0.16],
            detuneCents: 6,
            drive: 1.2,
            attackNoise: 0.1,
            noiseFreq: 2200,
          },
          rng,
        );
        addNoise(
          buf,
          at,
          0.06,
          {
            gain: 0.07,
            filter: 'bandpass',
            freq: 2600 * p.pitch,
            q: 0.8,
            attack: 0.001,
            decay: 0.012,
            drive: 1.2,
          },
          rng,
        );
      }
    },
  },
  {
    key: 'stopRebuilt',
    kind: 'oneShot',
    gain: 0.78,
    duration: 0.66,
    reverb: { wet: 0.32 },
    build: (buf, rng, _t, p) => {
      const notes = [72, 76, 79];
      for (let i = 0; i < notes.length; i++) {
        addBell(buf, rng, i * 0.09 * p.timing, midiToFreq(notes[i]) * p.pitch, 0.26, 0.2 * p.timing);
      }
    },
  },
  {
    key: 'save',
    kind: 'oneShot',
    gain: 0.75,
    duration: 0.64,
    reverb: { wet: 0.26 },
    build: (buf, rng, _t, p) => {
      addThump(buf, rng, 0, 235 * p.pitch, 165 * p.pitch, 0.12, 0.22, 1.5);
      addNoise(
        buf,
        0,
        0.09,
        {
          gain: 0.16,
          filter: 'bandpass',
          freq: 400 * p.pitch,
          q: 0.8,
          decay: 0.02,
          drive: 1.3,
        },
        rng,
      );
      addBell(buf, rng, 0.1 * p.timing, midiToFreq(72) * p.pitch, 0.25, 0.2 * p.timing);
      addBell(buf, rng, 0.19 * p.timing, midiToFreq(76) * p.pitch, 0.26, 0.24 * p.timing);
      addNoise(
        buf,
        0.19 * p.timing,
        0.08,
        {
          gain: 0.07,
          filter: 'bandpass',
          freq: 3000 * p.pitch,
          q: 0.8,
          attack: 0.002,
          decay: 0.02,
          drive: 1.2,
        },
        rng,
      );
    },
  },
  {
    key: 'load',
    kind: 'oneShot',
    gain: 0.75,
    duration: 0.68,
    reverb: { wet: 0.26 },
    build: (buf, rng, _t, p) => {
      addNoise(
        buf,
        0.02,
        0.28,
        {
          gain: 0.22,
          filter: 'bandpass',
          freq: 500 * p.pitch,
          freqEnd: 1500 * p.pitch,
          q: 0.8,
          attack: 0.06,
          decay: 0.1,
          drive: 1.4,
        },
        rng,
      );
      addBell(buf, rng, 0.12 * p.timing, midiToFreq(72) * p.pitch, 0.25, 0.2 * p.timing);
      addBell(buf, rng, 0.21 * p.timing, midiToFreq(76) * p.pitch, 0.26, 0.24 * p.timing);
      addNoise(
        buf,
        0.21 * p.timing,
        0.08,
        {
          gain: 0.07,
          filter: 'bandpass',
          freq: 3200 * p.pitch,
          q: 0.8,
          attack: 0.002,
          decay: 0.02,
          drive: 1.2,
        },
        rng,
      );
    },
  },
  {
    key: 'yearBell',
    kind: 'oneShot',
    gain: 0.8,
    duration: 1.9,
    variants: 2,
    reverb: { wet: 0.4, feedback: 0.86 },
    build: (buf, rng, _t, p) => {
      addTone(
        buf,
        0,
        1.8,
        midiToFreq(72) * p.pitch,
        {
          gain: 0.26,
          attack: 0.012,
          decay: 1.1 * p.timing,
          partials: [1, 2.0, 2.76, 4.07, 5.4],
          partialGains: [1, 0.55, 0.34, 0.2, 0.1],
          detuneCents: 7,
          drive: 1.25,
          attackNoise: 0.1,
          noiseFreq: 2400,
        },
        rng,
      );
      addTone(
        buf,
        0.01,
        1.7,
        midiToFreq(79) * p.pitch,
        {
          gain: 0.18,
          attack: 0.012,
          decay: 0.9 * p.timing,
          partials: [1, 2.0, 2.76, 4.07],
          partialGains: [1, 0.5, 0.3, 0.16],
          detuneCents: 7,
          drive: 1.2,
        },
        rng,
      );
      addTone(
        buf,
        0.02,
        1.5,
        midiToFreq(84) * p.pitch,
        {
          gain: 0.12,
          attack: 0.01,
          decay: 0.7 * p.timing,
          partials: [1, 2.0, 3.0],
          partialGains: [1, 0.4, 0.2],
          detuneCents: 6,
          drive: 1.15,
        },
        rng,
      );
      addThump(buf, rng, 0, 155 * p.pitch, 88 * p.pitch, 0.2, 0.18, 1.5);
      addNoise(
        buf,
        0,
        0.14,
        {
          gain: 0.12,
          filter: 'bandpass',
          freq: 2400 * p.pitch,
          q: 0.9,
          attack: 0.002,
          decay: 0.04,
          drive: 1.4,
        },
        rng,
      );
    },
  },
];

const TRANSPORT_CUES: Recipe[] = [
  {
    key: 'train-horn',
    kind: 'transportCue',
    gain: 0.85,
    duration: 1.0,
    variants: 2,
    reverb: { wet: 0.3 },
    build: (buf, rng, _t, p) => {
      const freqs = [311, 370, 415];
      const gains = [0.22, 0.18, 0.15];
      for (let i = 0; i < freqs.length; i++) {
        addHorn(buf, rng, 0, freqs[i] * p.pitch, gains[i], {
          dur: 0.98,
          attack: 0.028,
          hold: 0.32 * p.timing,
          decay: 0.22,
          drive: 1.85,
        });
      }
      addTone(
        buf,
        0,
        0.98,
        155.5 * p.pitch,
        {
          gain: 0.1,
          attack: 0.03,
          hold: 0.32 * p.timing,
          decay: 0.22,
          partials: [1, 2],
          detuneCents: 5,
          drive: 1.5,
        },
        rng,
      );
    },
  },
  {
    key: 'train-bell',
    kind: 'transportCue',
    gain: 0.8,
    duration: 0.8,
    reverb: { wet: 0.36 },
    build: (buf, rng, _t, p) => {
      addBell(buf, rng, 0, 660 * p.pitch, 0.34, 0.3 * p.timing);
      addBell(buf, rng, 0.012 * p.timing, 880 * p.pitch, 0.2, 0.16 * p.timing);
      addThump(buf, rng, 0, 140 * p.pitch, 90 * p.pitch, 0.1, 0.16, 1.4);
      addNoise(
        buf,
        0,
        0.07,
        {
          gain: 0.1,
          filter: 'bandpass',
          freq: 3400 * p.pitch,
          q: 1.1,
          attack: 0.001,
          decay: 0.012,
          drive: 1.4,
        },
        rng,
      );
    },
  },
  {
    key: 'train-clank',
    kind: 'transportCue',
    gain: 0.8,
    duration: 0.42,
    reverb: { wet: 0.22 },
    build: (buf, rng, _t, p) => {
      addTone(
        buf,
        0,
        0.32,
        180 * p.pitch,
        {
          gain: 0.3,
          attack: 0.002,
          decay: 0.06,
          partials: [1, 1.52, 2.31, 3.17, 4.4],
          partialGains: [1, 0.55, 0.35, 0.2, 0.12],
          detuneCents: 9,
          drive: 2.0,
          attackNoise: 0.3,
          noiseFreq: 1800,
        },
        rng,
      );
      addTone(
        buf,
        0,
        0.3,
        140 * p.pitch,
        {
          gain: 0.24,
          attack: 0.002,
          decay: 0.07,
          partials: [1, 1.8, 2.6],
          partialGains: [1, 0.5, 0.25],
          detuneCents: 7,
          drive: 1.8,
        },
        rng,
      );
      addThump(buf, rng, 0, 120 * p.pitch, 70 * p.pitch, 0.14, 0.2, 1.7);
      addNoise(
        buf,
        0,
        0.12,
        {
          gain: 0.24,
          filter: 'bandpass',
          freq: 1800 * p.pitch,
          q: 0.9,
          attack: 0.001,
          decay: 0.025,
          drive: 1.8,
        },
        rng,
      );
    },
  },
  {
    key: 'ship-horn',
    kind: 'transportCue',
    gain: 0.88,
    duration: 1.5,
    variants: 2,
    reverb: { wet: 0.36 },
    build: (buf, rng, _t, p) => {
      const freqs = [98, 123, 147];
      const gains = [0.22, 0.16, 0.13];
      for (let i = 0; i < freqs.length; i++) {
        addHorn(buf, rng, 0, freqs[i] * p.pitch, gains[i], {
          dur: 1.45,
          attack: 0.04,
          hold: 0.58 * p.timing,
          decay: 0.32,
          drive: 1.75,
        });
      }
      addTone(
        buf,
        0,
        1.45,
        49 * p.pitch,
        {
          gain: 0.14,
          attack: 0.04,
          hold: 0.58 * p.timing,
          decay: 0.3,
          partials: [1, 2],
          detuneCents: 4,
          drive: 1.5,
        },
        rng,
      );
      addNoise(
        buf,
        0.02,
        0.6,
        {
          gain: 0.12,
          filter: 'bandpass',
          freq: 480 * p.pitch,
          q: 0.6,
          attack: 0.05,
          decay: 0.3,
          drive: 1.3,
        },
        rng,
      );
    },
  },
  {
    key: 'ship-bell',
    kind: 'transportCue',
    gain: 0.8,
    duration: 1.0,
    variants: 2,
    reverb: { wet: 0.42 },
    build: (buf, rng, _t, p) => {
      addBell(buf, rng, 0, 440 * p.pitch, 0.32, 0.38 * p.timing);
      addBell(buf, rng, 0.015 * p.timing, 554 * p.pitch, 0.22, 0.28 * p.timing);
      addThump(buf, rng, 0, 110 * p.pitch, 72 * p.pitch, 0.12, 0.16, 1.4);
      addNoise(
        buf,
        0,
        0.09,
        {
          gain: 0.08,
          filter: 'bandpass',
          freq: 2600 * p.pitch,
          q: 1.1,
          attack: 0.001,
          decay: 0.015,
          drive: 1.3,
        },
        rng,
      );
    },
  },
  {
    key: 'ship-clank',
    kind: 'transportCue',
    gain: 0.78,
    duration: 0.48,
    reverb: { wet: 0.22 },
    build: (buf, rng, _t, p) => {
      addTone(
        buf,
        0,
        0.36,
        120 * p.pitch,
        {
          gain: 0.34,
          attack: 0.002,
          decay: 0.11,
          partials: [1, 1.6, 2.4, 3.3],
          partialGains: [1, 0.55, 0.35, 0.2],
          detuneCents: 9,
          drive: 1.9,
          attackNoise: 0.25,
          noiseFreq: 1200,
        },
        rng,
      );
      addTone(
        buf,
        0,
        0.34,
        90 * p.pitch,
        {
          gain: 0.26,
          attack: 0.003,
          decay: 0.12,
          partials: [1, 1.7, 2.5],
          partialGains: [1, 0.5, 0.25],
          detuneCents: 6,
          drive: 1.7,
        },
        rng,
      );
      addThump(buf, rng, 0, 110 * p.pitch, 65 * p.pitch, 0.16, 0.2, 1.6);
      for (const at of [0.02, 0.09]) {
        addNoise(
          buf,
          at * p.timing,
          0.14,
          {
            gain: 0.2,
            filter: 'bandpass',
            freq: (2400 - at * 4000) * p.pitch,
            q: 1.2,
            attack: 0.001,
            decay: 0.03,
            drive: 1.7,
          },
          rng,
        );
      }
    },
  },
  {
    key: 'aircraft-prop-buzz',
    kind: 'transportCue',
    gain: 0.8,
    duration: 0.7,
    reverb: { wet: 0.25 },
    build: (buf, rng, _t, p) => {
      addTone(
        buf,
        0,
        0.66,
        180 * p.pitch,
        {
          gain: 0.3,
          attack: 0.02,
          hold: 0.3 * p.timing,
          decay: 0.16,
          partials: [1, 2, 3, 4],
          partialGains: [1, 0.5, 0.3, 0.18],
          detuneCents: 8,
          drive: 2.0,
          amHz: 28,
          amDepth: 0.7,
          vibratoHz: 5,
          vibratoCents: 8,
        },
        rng,
      );
      addTone(
        buf,
        0,
        0.66,
        240 * p.pitch,
        {
          gain: 0.14,
          attack: 0.02,
          hold: 0.3 * p.timing,
          decay: 0.16,
          partials: [1, 2],
          detuneCents: 7,
          drive: 1.6,
          amHz: 28,
          amDepth: 0.6,
        },
        rng,
      );
      addNoise(
        buf,
        0,
        0.6,
        {
          gain: 0.2,
          filter: 'bandpass',
          freq: 1000 * p.pitch,
          q: 0.6,
          attack: 0.02,
          hold: 0.26 * p.timing,
          decay: 0.15,
          drive: 1.5,
          amHz: 28,
          amDepth: 0.5,
        },
        rng,
      );
    },
  },
  {
    key: 'aircraft-jet-whoosh',
    kind: 'transportCue',
    gain: 0.85,
    duration: 1.3,
    variants: 2,
    reverb: { wet: 0.3 },
    build: (buf, rng, _t, p) => {
      addNoise(
        buf,
        0,
        1.22,
        {
          gain: 0.4,
          filter: 'bandpass',
          freq: 240 * p.pitch,
          freqEnd: 520 * p.pitch,
          q: 0.6,
          attack: 0.08,
          hold: 0.25 * p.timing,
          decay: 0.4,
          drive: 1.8,
        },
        rng,
      );
      addNoise(
        buf,
        0,
        1.2,
        {
          gain: 0.16,
          filter: 'highpass',
          freq: 1200 * p.pitch,
          q: 0.7,
          attack: 0.1,
          hold: 0.15,
          decay: 0.35,
          drive: 1.4,
        },
        rng,
      );
      addTone(
        buf,
        0,
        1.15,
        220 * p.pitch,
        {
          gain: 0.12,
          attack: 0.08,
          hold: 0.3 * p.timing,
          decay: 0.4,
          partials: [1, 1.5, 2],
          partialGains: [1, 0.5, 0.3],
          detuneCents: 9,
          drive: 1.6,
          glideTo: 1.5,
          glideTime: 0.8,
        },
        rng,
      );
    },
  },
  {
    key: 'aircraft-chime',
    kind: 'transportCue',
    gain: 0.78,
    duration: 0.7,
    reverb: { wet: 0.36 },
    build: (buf, rng, _t, p) => {
      addBell(buf, rng, 0, 784 * p.pitch, 0.3, 0.3 * p.timing);
      addBell(buf, rng, 0.09 * p.timing, 988 * p.pitch, 0.22, 0.28 * p.timing);
      addNoise(
        buf,
        0,
        0.08,
        {
          gain: 0.08,
          filter: 'bandpass',
          freq: 4200 * p.pitch,
          q: 0.9,
          attack: 0.001,
          decay: 0.015,
          drive: 1.3,
        },
        rng,
      );
    },
  },
  {
    key: 'aircraft-warning',
    kind: 'transportCue',
    gain: 0.8,
    duration: 0.58,
    reverb: { wet: 0.25 },
    build: (buf, rng, _t, p) => {
      for (let i = 0; i < 2; i++) {
        const at = i * 0.16 * p.timing;
        addTone(
          buf,
          at,
          0.3,
          520 * p.pitch,
          {
            gain: 0.3,
            attack: 0.006,
            hold: 0.05 * p.timing,
            decay: 0.08,
            partials: [1, 2, 3, 4],
            partialGains: [1, 0.5, 0.3, 0.18],
            detuneCents: 6,
            drive: 1.6,
            attackNoise: 0.1,
            noiseFreq: 1800,
          },
          rng,
        );
        addNoise(
          buf,
          at,
          0.08,
          {
            gain: 0.09,
            filter: 'bandpass',
            freq: 1600 * p.pitch,
            q: 0.9,
            attack: 0.001,
            decay: 0.02,
            drive: 1.3,
          },
          rng,
        );
      }
    },
  },
];

// Low-pitched engine bed: AM firing pulses, detuned partial stacks, sub layer
// and filtered noise chugs. Runs continuously across the whole loop buffer.
function addEngine(
  buf: Float64Array,
  rng: Rng,
  total: number,
  o: { hz: number; fireHz: number; gain: number; noise: number; sub?: number; partials?: number[] },
): void {
  const partials = o.partials ?? [1, 2, 3, 4];
  addTone(
    buf,
    0,
    total,
    o.hz,
    {
      gain: o.gain,
      attack: 0.08,
      sustain: true,
      partials,
      partialGains: partials.map((_, i) => 1 / (1 + i * 1.3)),
      detuneCents: 7,
      drive: 1.9,
      amHz: o.fireHz,
      amDepth: 0.35,
    },
    rng,
  );
  addTone(
    buf,
    0,
    total,
    o.hz * 2.02,
    {
      gain: o.gain * 0.32,
      attack: 0.1,
      sustain: true,
      partials: [1, 2],
      detuneCents: 9,
      drive: 1.4,
      amHz: o.fireHz,
      amDepth: 0.25,
    },
    rng,
  );
  if (o.sub) {
    addTone(
      buf,
      0,
      total,
      o.sub,
      {
        gain: o.gain * 0.5,
        attack: 0.1,
        sustain: true,
        partials: [1, 2],
        partialGains: [1, 0.2],
        detuneCents: 4,
        drive: 1.5,
      },
      rng,
    );
  }
  const step = 1 / o.fireHz;
  for (let t = 0; t < total; t += step) {
    addNoise(
      buf,
      t,
      0.05,
      {
        gain: o.noise,
        filter: 'lowpass',
        freq: clamp(o.hz * 5.5, 120, 3000),
        q: 0.9,
        attack: 0.002,
        decay: 0.014,
        drive: 1.6,
      },
      rng,
    );
  }
}

const LOOPS: Recipe[] = [
  {
    key: 'truck-diesel-idle',
    kind: 'loop',
    gain: 0.7,
    duration: 3.0,
    reverb: { wet: 0.12 },
    build: (buf, rng, total) => {
      addEngine(buf, rng, total, { hz: 43, fireHz: 18, gain: 0.3, noise: 0.16, sub: 21.5, partials: [1, 2, 3, 4, 5] });
      addNoise(
        buf,
        0,
        total,
        { gain: 0.05, filter: 'bandpass', freq: 900, q: 0.6, attack: 0.2, sustain: true, drive: 1.2 },
        rng,
      );
    },
  },
  {
    key: 'truck-diesel-loaded',
    kind: 'loop',
    gain: 0.75,
    duration: 3.0,
    reverb: { wet: 0.12 },
    build: (buf, rng, total) => {
      addEngine(buf, rng, total, { hz: 52, fireHz: 26, gain: 0.32, noise: 0.19, sub: 26, partials: [1, 2, 3, 5] });
      addNoise(
        buf,
        0,
        total,
        { gain: 0.06, filter: 'bandpass', freq: 1100, q: 0.6, attack: 0.2, sustain: true, drive: 1.3 },
        rng,
      );
    },
  },
  {
    key: 'train-clack',
    kind: 'loop',
    gain: 0.75,
    duration: 3.0,
    reverb: { wet: 0.15 },
    build: (buf, rng, total) => {
      addNoise(
        buf,
        0,
        total,
        { gain: 0.16, filter: 'lowpass', freq: 170, q: 0.8, attack: 0.15, sustain: true, drive: 1.5 },
        rng,
      );
      addTone(
        buf,
        0,
        total,
        62,
        {
          gain: 0.12,
          attack: 0.15,
          sustain: true,
          partials: [1, 2, 3],
          partialGains: [1, 0.45, 0.22],
          detuneCents: 6,
          drive: 1.5,
          amHz: 5,
          amDepth: 0.2,
        },
        rng,
      );
      const clack = (at: number): void => {
        addThump(buf, rng, at, 125, 74, 0.11, 0.28, 1.7);
        addTone(
          buf,
          at,
          0.18,
          182,
          {
            gain: 0.16,
            attack: 0.002,
            decay: 0.045,
            partials: [1, 1.52, 2.31, 3.17],
            partialGains: [1, 0.5, 0.3, 0.15],
            detuneCents: 8,
            drive: 1.9,
          },
          rng,
        );
        addNoise(
          buf,
          at,
          0.1,
          {
            gain: 0.24,
            filter: 'bandpass',
            freq: 1600,
            q: 0.9,
            attack: 0.001,
            decay: 0.022,
            drive: 1.7,
          },
          rng,
        );
      };
      for (const at of [0.12, 0.26, 1.12, 1.26, 2.12, 2.26]) clack(at);
    },
  },
  {
    key: 'ship-low-engine',
    kind: 'loop',
    gain: 0.72,
    duration: 3.2,
    reverb: { wet: 0.18 },
    build: (buf, rng, total) => {
      addEngine(buf, rng, total, { hz: 52, fireHz: 2.8, gain: 0.3, noise: 0.13, sub: 26, partials: [1, 2, 3] });
      addTone(
        buf,
        0,
        total,
        104,
        {
          gain: 0.06,
          attack: 0.2,
          sustain: true,
          partials: [1, 2],
          detuneCents: 6,
          drive: 1.4,
          amHz: 2.8,
          amDepth: 0.25,
        },
        rng,
      );
      addNoise(
        buf,
        0,
        total,
        { gain: 0.08, filter: 'bandpass', freq: 340, q: 0.5, attack: 0.2, sustain: true, drive: 1.2 },
        rng,
      );
    },
  },
  {
    key: 'aircraft-prop',
    kind: 'loop',
    gain: 0.72,
    duration: 2.6,
    reverb: { wet: 0.15 },
    build: (buf, rng, total) => {
      addTone(
        buf,
        0,
        total,
        140,
        {
          gain: 0.3,
          attack: 0.08,
          sustain: true,
          partials: [1, 2, 3, 4],
          partialGains: [1, 0.5, 0.3, 0.18],
          detuneCents: 8,
          drive: 2.0,
          amHz: 28,
          amDepth: 0.6,
        },
        rng,
      );
      addTone(
        buf,
        0,
        total,
        280,
        {
          gain: 0.12,
          attack: 0.1,
          sustain: true,
          partials: [1, 2],
          detuneCents: 9,
          drive: 1.6,
          amHz: 28,
          amDepth: 0.45,
        },
        rng,
      );
      addTone(
        buf,
        0,
        total,
        560,
        {
          gain: 0.05,
          attack: 0.1,
          sustain: true,
          partials: [1],
          detuneCents: 8,
          drive: 1.4,
          amHz: 28,
          amDepth: 0.5,
        },
        rng,
      );
      addNoise(
        buf,
        0,
        total,
        {
          gain: 0.16,
          filter: 'bandpass',
          freq: 1200,
          q: 0.6,
          attack: 0.1,
          sustain: true,
          drive: 1.4,
          amHz: 28,
          amDepth: 0.35,
        },
        rng,
      );
      const step = 1 / 28;
      for (let t = 0; t < total; t += step) {
        addNoise(
          buf,
          t,
          0.03,
          {
            gain: 0.09,
            filter: 'bandpass',
            freq: 850,
            q: 0.8,
            attack: 0.001,
            decay: 0.009,
            drive: 1.5,
          },
          rng,
        );
      }
    },
  },
  {
    key: 'aircraft-jet',
    kind: 'loop',
    gain: 0.78,
    duration: 3.4,
    reverb: { wet: 0.22 },
    build: (buf, rng, total) => {
      addNoise(
        buf,
        0,
        total,
        { gain: 0.3, filter: 'bandpass', freq: 320, q: 0.5, attack: 0.2, sustain: true, drive: 1.7 },
        rng,
      );
      addNoise(
        buf,
        0,
        total,
        { gain: 0.2, filter: 'bandpass', freq: 900, q: 0.6, attack: 0.2, sustain: true, drive: 1.5 },
        rng,
      );
      addNoise(
        buf,
        0,
        total,
        { gain: 0.12, filter: 'lowpass', freq: 4000, q: 0.6, attack: 0.2, sustain: true, drive: 1.3 },
        rng,
      );
      addTone(
        buf,
        0,
        total,
        180,
        {
          gain: 0.14,
          attack: 0.15,
          sustain: true,
          partials: [1, 1.5, 2, 3],
          partialGains: [1, 0.5, 0.35, 0.2],
          detuneCents: 10,
          drive: 1.6,
          amHz: 6.5,
          amDepth: 0.25,
        },
        rng,
      );
      addTone(
        buf,
        0,
        total,
        360,
        {
          gain: 0.07,
          attack: 0.15,
          sustain: true,
          partials: [1, 2],
          detuneCents: 8,
          drive: 1.4,
          amHz: 13,
          amDepth: 0.4,
        },
        rng,
      );
    },
  },
];

const AMBIENCE: Recipe[] = [
  {
    key: 'water',
    kind: 'ambience',
    gain: 0.6,
    duration: 3.5,
    reverb: { wet: 0.3 },
    build: (buf, rng, total) => {
      addNoise(
        buf,
        0,
        total,
        { gain: 0.26, filter: 'bandpass', freq: 420, q: 0.45, attack: 0.3, sustain: true, drive: 1.3 },
        rng,
      );
      addNoise(
        buf,
        0,
        total,
        { gain: 0.15, filter: 'lowpass', freq: 800, q: 0.6, attack: 0.3, sustain: true, drive: 1.2 },
        rng,
      );
      for (const at of [0.0, 0.9, 1.8, 2.7]) {
        addNoise(
          buf,
          at,
          1.1,
          {
            gain: 0.2,
            filter: 'bandpass',
            freq: 620,
            q: 0.7,
            attack: 0.35,
            decay: 0.35,
            drive: 1.2,
          },
          rng,
        );
      }
      for (let i = 0; i < 9; i++) {
        const at = rng() * 3.3;
        const freq = 520 + rng() * 900;
        addTone(
          buf,
          at,
          0.1,
          freq,
          {
            gain: 0.045,
            attack: 0.005,
            decay: 0.02,
            partials: [1, 2],
            detuneCents: 4,
            drive: 1.1,
            glideTo: 1.5,
            glideTime: 0.05,
          },
          rng,
        );
        addNoise(
          buf,
          at,
          0.04,
          { gain: 0.035, filter: 'bandpass', freq: freq * 1.4, q: 1.2, decay: 0.01, drive: 1.2 },
          rng,
        );
      }
    },
  },
  {
    key: 'town',
    kind: 'ambience',
    gain: 0.6,
    duration: 3.6,
    reverb: { wet: 0.32 },
    build: (buf, rng, total) => {
      addTone(
        buf,
        0,
        total,
        72,
        {
          gain: 0.13,
          attack: 0.3,
          sustain: true,
          partials: [1, 2, 3],
          partialGains: [1, 0.4, 0.2],
          detuneCents: 8,
          drive: 1.3,
          amHz: 0.4,
          amDepth: 0.2,
        },
        rng,
      );
      addTone(
        buf,
        0,
        total,
        108,
        {
          gain: 0.07,
          attack: 0.3,
          sustain: true,
          partials: [1, 2],
          detuneCents: 6,
          drive: 1.2,
          amHz: 0.3,
          amDepth: 0.15,
        },
        rng,
      );
      addNoise(
        buf,
        0,
        total,
        { gain: 0.15, filter: 'bandpass', freq: 300, q: 0.5, attack: 0.3, sustain: true, drive: 1.2 },
        rng,
      );
      for (const at of [0.2, 1.3, 2.5]) {
        addNoise(
          buf,
          at,
          0.9,
          { gain: 0.08, filter: 'lowpass', freq: 900, q: 0.7, attack: 0.25, decay: 0.3, drive: 1.2 },
          rng,
        );
      }
      for (let i = 0; i < 4; i++) {
        const at = 0.3 + i * 0.85 + rng() * 0.2;
        const freq = 1900 + rng() * 700;
        addTone(
          buf,
          at,
          0.16,
          freq,
          {
            gain: 0.05,
            attack: 0.012,
            decay: 0.05,
            partials: [1, 2.02],
            detuneCents: 5,
            drive: 1.1,
            glideTo: 1.25,
            glideTime: 0.08,
            vibratoHz: 18,
            vibratoCents: 25,
          },
          rng,
        );
      }
    },
  },
  {
    key: 'industry',
    kind: 'ambience',
    gain: 0.62,
    duration: 3.4,
    reverb: { wet: 0.26 },
    build: (buf, rng, total) => {
      addTone(
        buf,
        0,
        total,
        100,
        {
          gain: 0.15,
          attack: 0.25,
          sustain: true,
          partials: [1, 2, 3, 4, 6],
          partialGains: [1, 0.5, 0.35, 0.2, 0.1],
          detuneCents: 6,
          drive: 1.5,
        },
        rng,
      );
      addTone(
        buf,
        0,
        total,
        50,
        {
          gain: 0.1,
          attack: 0.25,
          sustain: true,
          partials: [1, 2],
          detuneCents: 4,
          drive: 1.3,
        },
        rng,
      );
      addNoise(
        buf,
        0,
        total,
        { gain: 0.1, filter: 'lowpass', freq: 420, q: 0.6, attack: 0.25, sustain: true, drive: 1.3 },
        rng,
      );
      addNoise(
        buf,
        0,
        total,
        { gain: 0.045, filter: 'highpass', freq: 3500, q: 0.7, attack: 0.2, sustain: true, drive: 1.2 },
        rng,
      );
      for (const at of [0.2, 1.05, 1.9, 2.75]) {
        addThump(buf, rng, at, 130, 64, 0.22, 0.22, 1.7);
        addNoise(
          buf,
          at,
          0.14,
          {
            gain: 0.1,
            filter: 'bandpass',
            freq: 950,
            q: 0.9,
            attack: 0.002,
            decay: 0.035,
            drive: 1.5,
          },
          rng,
        );
      }
      for (const at of [0.55, 1.4, 2.25, 3.1]) {
        addNoise(
          buf,
          at,
          0.09,
          {
            gain: 0.09,
            filter: 'bandpass',
            freq: 2300,
            q: 1.0,
            attack: 0.001,
            decay: 0.02,
            drive: 1.5,
          },
          rng,
        );
        addTone(
          buf,
          at,
          0.12,
          310,
          {
            gain: 0.05,
            attack: 0.002,
            decay: 0.025,
            partials: [1, 1.6, 2.4],
            partialGains: [1, 0.5, 0.25],
            detuneCents: 6,
            drive: 1.5,
          },
          rng,
        );
      }
    },
  },
  {
    key: 'night',
    kind: 'ambience',
    gain: 0.58,
    duration: 3.8,
    reverb: { wet: 0.35 },
    build: (buf, rng, total) => {
      addNoise(
        buf,
        0,
        total,
        { gain: 0.17, filter: 'lowpass', freq: 320, q: 0.5, attack: 0.4, sustain: true, drive: 1.3 },
        rng,
      );
      addNoise(
        buf,
        0,
        total,
        { gain: 0.08, filter: 'bandpass', freq: 520, q: 0.6, attack: 0.4, sustain: true, drive: 1.2 },
        rng,
      );
      for (const at of [0.2, 1.6, 2.8]) {
        addNoise(
          buf,
          at,
          1.0,
          { gain: 0.1, filter: 'bandpass', freq: 480, q: 0.8, attack: 0.45, decay: 0.35, drive: 1.2 },
          rng,
        );
      }
      addTone(
        buf,
        0,
        total,
        55,
        {
          gain: 0.09,
          attack: 0.4,
          sustain: true,
          partials: [1, 2],
          detuneCents: 4,
          drive: 1.2,
        },
        rng,
      );
      const cricketFreqs = [4100, 4350, 4500];
      for (let i = 0; i < cricketFreqs.length; i++) {
        addTone(
          buf,
          0.15 + i * 1.2,
          1.15,
          cricketFreqs[i],
          {
            gain: 0.035,
            attack: 0.12,
            hold: 0.45,
            decay: 0.3,
            partials: [1, 2.01],
            detuneCents: 4,
            drive: 1.15,
            amHz: 24,
            amDepth: 0.9,
            vibratoHz: 0.7,
            vibratoCents: 10,
          },
          rng,
        );
      }
    },
  },
];

const RECIPES: Recipe[] = [...ONE_SHOTS, ...TRANSPORT_CUES, ...LOOPS, ...AMBIENCE];

// --- Rendering, mastering and WAV output ---------------------------------------

function normalize(buf: Float64Array, targetPeakDb: number): void {
  let peak = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > peak) peak = a;
  }
  if (peak < 1e-9) return;
  const g = dbToGain(targetPeakDb) / peak;
  for (let i = 0; i < buf.length; i++) buf[i] *= g;
}

function removeDc(buf: Float64Array): void {
  let mean = 0;
  for (let i = 0; i < buf.length; i++) mean += buf[i];
  mean /= buf.length;
  for (let i = 0; i < buf.length; i++) buf[i] -= mean;
}

function finalizeOneShot(buf: Float64Array, targetPeakDb: number): void {
  removeDc(buf);
  const n = buf.length;
  const fadeIn = Math.min(n, Math.floor(0.0015 * SR));
  for (let i = 0; i < fadeIn; i++) buf[i] *= i / fadeIn;
  const fadeOut = Math.min(n, Math.floor(0.012 * SR));
  for (let i = 0; i < fadeOut; i++) buf[n - 1 - i] *= i / fadeOut;
  normalize(buf, targetPeakDb);
}

// Equal-power crossfade: the extra tail is folded into the loop head so the
// seam continues the waveform with no step.
function finalizeLoop(buf: Float64Array, loopSamples: number, fadeSamples: number, targetPeakDb: number): Float64Array {
  const out = new Float64Array(loopSamples);
  const f = Math.min(fadeSamples, loopSamples, buf.length - loopSamples);
  for (let i = 0; i < f; i++) {
    const u = (i + 0.5) / f;
    const fadeIn = Math.sin(0.5 * Math.PI * u);
    const fadeOut = Math.cos(0.5 * Math.PI * u);
    out[i] = buf[i] * fadeIn + buf[loopSamples + i] * fadeOut;
  }
  for (let i = f; i < loopSamples; i++) out[i] = buf[i];
  removeDc(out);
  normalize(out, targetPeakDb);
  return rotateToSmoothestSeam(out);
}

// A loop is circular, so the cut point can move anywhere without changing the
// sound. Pick the adjacent sample pair with the smallest step as the new cut:
// the reported seam jump is then near zero, not a random noise sample step.
function rotateToSmoothestSeam(buf: Float64Array): Float64Array {
  const n = buf.length;
  let best = 0;
  let bestJump = Infinity;
  let prev = buf[n - 1];
  for (let i = 0; i < n; i++) {
    const jump = Math.abs(buf[i] - prev);
    if (jump < bestJump) {
      bestJump = jump;
      best = i;
    }
    prev = buf[i];
  }
  if (best === 0) return buf;
  const out = new Float64Array(n);
  out.set(buf.subarray(best), 0);
  out.set(buf.subarray(0, best), n - best);
  return out;
}

function encodeWav(samples: Float64Array): Buffer {
  const n = samples.length;
  const dataSize = n * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < n; i++) {
    const x = clamp(samples[i], -1, 1);
    const s = clamp(Math.round(x * 32767), -32767, 32767);
    buf.writeInt16LE(s, 44 + i * 2);
  }
  return buf;
}

interface Measurement {
  duration: number;
  peakDbfs: number;
  rmsDbfs: number;
  dcOffset: number;
  seamJump: number;
}

function measureWav(buf: Buffer, loop: boolean): Measurement {
  const n = (buf.length - 44) / 2;
  let peak = 0;
  let sum = 0;
  let sumsq = 0;
  let first = 0;
  let last = 0;
  for (let i = 0; i < n; i++) {
    const s = buf.readInt16LE(44 + i * 2);
    if (i === 0) first = s;
    last = s;
    const a = Math.abs(s);
    if (a > peak) peak = a;
    sum += s;
    sumsq += s * s;
  }
  const rms = Math.sqrt(sumsq / n);
  return {
    duration: n / SR,
    peakDbfs: 20 * Math.log10(Math.max(peak, 1) / 32768),
    rmsDbfs: 20 * Math.log10(Math.max(rms, 1e-9) / 32768),
    dcOffset: sum / n / 32768,
    seamJump: loop ? Math.abs(last - first) / 32768 : 0,
  };
}

function variantParams(rng: Rng, index: number): { pitch: number; timing: number; peakDb: number } {
  const cents = [-32, 0, 34][index] + (rng() * 2 - 1) * 5;
  const timing = [0.955, 1, 1.048][index] + (rng() * 2 - 1) * 0.012;
  return {
    pitch: Math.pow(2, cents / 1200),
    timing,
    peakDb: TARGET_PEAK_DB + [-0.8, 0, 0.6][index],
  };
}

interface KeyEntry {
  category: SoundKind;
  loop: boolean;
  gain: number;
  duration: number;
  license: string;
  files: string[];
}

function renderRecipe(recipe: Recipe): { entry: KeyEntry; files: Array<{ name: string; bytes: Buffer; m: Measurement }>; peak: number } {
  const isLoop = recipe.kind === 'loop' || recipe.kind === 'ambience';
  const loopSamples = Math.round(recipe.duration * SR);
  const fadeSamples = Math.round(LOOP_FADE_SECONDS * SR);
  const count = isLoop ? 1 : Math.min(ONE_SHOT_VARIANTS, recipe.variants ?? ONE_SHOT_VARIANTS);
  const files: Array<{ name: string; bytes: Buffer; m: Measurement }> = [];
  let peak = -Infinity;

  for (let v = 0; v < count; v++) {
    const rng = mulberry32(hashString(`${SEED}:${recipe.key}:${v + 1}`));
    const variant = isLoop ? { pitch: 1, timing: 1, peakDb: TARGET_PEAK_DB } : variantParams(rng, v);
    const buf = new Float64Array(isLoop ? loopSamples + fadeSamples : Math.round(recipe.duration * SR));
    recipe.build(buf, rng, buf.length / SR, { pitch: variant.pitch, timing: variant.timing });
    if (recipe.reverb) applyReverb(buf, recipe.reverb);
    const mastered = isLoop ? finalizeLoop(buf, loopSamples, fadeSamples, variant.peakDb) : buf;
    if (!isLoop) finalizeOneShot(mastered, variant.peakDb);
    const bytes = encodeWav(mastered);
    const m = measureWav(bytes, isLoop);
    if (m.peakDbfs > peak) peak = m.peakDbfs;
    const name = `${recipe.key}-${v + 1}.wav`;
    files.push({ name, bytes, m });
    console.log(
      `${name.padEnd(32)} ${SR} Hz 16-bit ${m.duration.toFixed(3)} s  peak ${m.peakDbfs.toFixed(2)} dBFS  rms ${m.rmsDbfs.toFixed(2)} dBFS  dc ${m.dcOffset.toFixed(5)}  seam ${m.seamJump.toFixed(5)}`,
    );
  }

  const entry: KeyEntry = {
    category: recipe.kind,
    loop: isLoop,
    gain: recipe.gain,
    duration: Number((files[0].m.duration).toFixed(6)),
    license: LICENSE,
    files: files.map((f) => f.name),
  };
  return { entry, files, peak };
}

function main(): void {
  mkdirSync(OUT_DIR, { recursive: true });
  for (const name of readdirSync(OUT_DIR)) {
    if (name.endsWith('.wav') || name === 'manifest.json') rmSync(path.join(OUT_DIR, name), { force: true });
  }

  console.log(
    `Tycoon 3D offline sound generator: ${RECIPES.length} keys, seed ${SEED}, ${SR} Hz 16-bit PCM, license ${LICENSE}`,
  );
  const keys: Record<string, KeyEntry> = {};
  let fileCount = 0;
  let maxPeak = -Infinity;
  let nanCount = 0;

  for (const recipe of RECIPES) {
    if (keys[recipe.key]) throw new Error(`Duplicate key: ${recipe.key}`);
    const { entry, files, peak } = renderRecipe(recipe);
    for (const file of files) {
      if (!Number.isFinite(file.m.peakDbfs) || !Number.isFinite(file.m.rmsDbfs)) nanCount++;
      writeFileSync(path.join(OUT_DIR, file.name), file.bytes);
      fileCount++;
    }
    keys[recipe.key] = entry;
    if (peak > maxPeak) maxPeak = peak;
  }

  let totalBytes = 0;
  for (const name of readdirSync(OUT_DIR)) {
    if (name.endsWith('.wav')) totalBytes += statSync(path.join(OUT_DIR, name)).size;
  }
  const manifest = {
    version: 1,
    generator: 'scripts/gen-audio.ts',
    seed: SEED,
    license: LICENSE,
    sampleRate: SR,
    bitDepth: 16,
    channels: 1,
    totalBytes,
    keys,
  };
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  writeFileSync(MANIFEST_PATH, manifestText, 'utf8');

  const totalWithManifest = totalBytes + Buffer.byteLength(manifestText);
  console.log(
    `Done: ${fileCount} WAV files, ${(totalWithManifest / (1000 * 1000)).toFixed(2)} MB (manifest included), max peak ${maxPeak.toFixed(2)} dBFS, seed ${SEED}, license ${LICENSE}`,
  );
  if (nanCount > 0) throw new Error(`${nanCount} file(s) have non-finite measurements`);
  if (totalWithManifest > 10 * 1000 * 1000) throw new Error(`Pack is too big: ${totalWithManifest} bytes`);
  if (maxPeak > -1) throw new Error(`Peak too high: ${maxPeak.toFixed(2)} dBFS`);
}

main();
