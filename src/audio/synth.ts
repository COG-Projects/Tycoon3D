// Synthesized sound set for Tycoon 3D. All cues use C major pentatonic notes,
// so they sit well with the generative music in music.ts. No audio files.

export interface VoiceOut {
  dry: AudioNode;
  reverb: AudioNode;
}

export interface SoundPlayOptions {
  // Frequency multiplier. 1 keeps the base pitch.
  pitch?: number;
  // Seconds to wait before the sound starts.
  delay?: number;
  // roadBuild: number of road tiles. cargoLoad: number of units.
  count?: number;
  // cargoLoad: first unit number (1..10), used for pitch.
  start?: number;
}

export type SoundName =
  | 'uiClick'
  | 'roadBuild'
  | 'roadRemove'
  | 'depotBuild'
  | 'stationBuild'
  | 'bulldoze'
  | 'buyTruck'
  | 'orderAdd'
  | 'orderRemove'
  | 'orderMove'
  | 'orderLoad'
  | 'ordersClear'
  | 'error'
  | 'cargoLoad'
  | 'fullLoaded'
  | 'coin'
  | 'truckStart'
  | 'truckArrive'
  | 'alert'
  | 'routeRecovered'
  | 'ghostStop'
  | 'stopRebuilt'
  | 'save'
  | 'load'
  | 'yearBell';

export interface SoundDef {
  // Most copies of this sound that may play at the same time.
  maxVoices: number;
  // Minimum time between two plays of this sound.
  cooldownMs: number;
  // Seconds from the start of the sound to the end of its tail.
  duration: number;
  // Optional longer or shorter tail for one-shots that play several units.
  durationFor?: (opts: SoundPlayOptions) => number;
  play: (
    ctx: BaseAudioContext,
    out: VoiceOut,
    noise: AudioBuffer,
    when: number,
    opts: SoundPlayOptions,
  ) => void;
}

export function mtof(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function createNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * 2));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

// Short warm room impulse shared by the effects reverb and the music reverb.
export function makeReverbImpulse(ctx: BaseAudioContext): AudioBuffer {
  const seconds = 1.25;
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const n = Math.random() * 2 - 1;
      lp += 0.35 * (n - lp);
      data[i] = lp * Math.pow(1 - t, 2.6);
    }
  }
  return impulse;
}

function connectOut(ctx: BaseAudioContext, node: AudioNode, out: VoiceOut, send: number): void {
  node.connect(out.dry);
  if (send > 0) {
    const s = ctx.createGain();
    s.gain.value = send;
    node.connect(s);
    s.connect(out.reverb);
  }
}

interface ToneOpts {
  freq: number;
  when: number;
  type?: OscillatorType;
  attack?: number;
  hold?: number;
  decay: number;
  gain: number;
  send?: number;
  fxEnd?: number;
  filter?: number;
}

function tone(ctx: BaseAudioContext, out: VoiceOut, o: ToneOpts): void {
  const attack = o.attack ?? 0.006;
  const hold = o.hold ?? 0;
  const end = o.when + attack + hold + o.decay;
  const osc = ctx.createOscillator();
  osc.type = o.type ?? 'sine';
  osc.frequency.setValueAtTime(Math.max(20, o.freq), o.when);
  if (o.fxEnd !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.fxEnd), end);
  }

  let node: AudioNode = osc;
  if (o.filter !== undefined) {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = o.filter;
    f.Q.value = 0.5;
    node.connect(f);
    node = f;
  }
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, o.when);
  env.gain.linearRampToValueAtTime(o.gain, o.when + attack);
  if (hold > 0) env.gain.setValueAtTime(o.gain, o.when + attack + hold);
  env.gain.exponentialRampToValueAtTime(0.0001, end);
  env.gain.setValueAtTime(0, end + 0.004);
  node.connect(env);
  connectOut(ctx, env, out, o.send ?? 0);
  osc.start(o.when);
  osc.stop(end + 0.03);
}

interface NoiseOpts {
  when: number;
  attack?: number;
  hold?: number;
  decay: number;
  gain: number;
  type?: BiquadFilterType;
  freq: number;
  freqEnd?: number;
  q?: number;
  send?: number;
}

function noiseHit(ctx: BaseAudioContext, out: VoiceOut, noise: AudioBuffer, o: NoiseOpts): void {
  const attack = o.attack ?? 0.005;
  const hold = o.hold ?? 0;
  const end = o.when + attack + hold + o.decay;
  const src = ctx.createBufferSource();
  src.buffer = noise;
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = o.type ?? 'bandpass';
  f.frequency.setValueAtTime(Math.max(20, o.freq), o.when);
  if (o.freqEnd !== undefined) {
    f.frequency.exponentialRampToValueAtTime(Math.max(20, o.freqEnd), end);
  }
  f.Q.value = o.q ?? 0.9;
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, o.when);
  env.gain.linearRampToValueAtTime(o.gain, o.when + attack);
  if (hold > 0) env.gain.setValueAtTime(o.gain, o.when + attack + hold);
  env.gain.exponentialRampToValueAtTime(0.0001, end);
  env.gain.setValueAtTime(0, end + 0.004);
  src.connect(f);
  f.connect(env);
  connectOut(ctx, env, out, o.send ?? 0);
  src.start(o.when, Math.random() * 1.5);
  src.stop(end + 0.03);
}

// A soft wooden "tok". Used for UI clicks and road tiles.
function woodTap(
  ctx: BaseAudioContext,
  out: VoiceOut,
  noise: AudioBuffer,
  when: number,
  freq: number,
  gain: number,
): void {
  tone(ctx, out, { freq, when, type: 'triangle', attack: 0.004, decay: 0.06, gain });
  tone(ctx, out, { freq: freq * 2, when, type: 'sine', attack: 0.003, decay: 0.028, gain: gain * 0.28 });
  noiseHit(ctx, out, noise, {
    when,
    type: 'bandpass',
    freq: freq * 1.6,
    q: 1.2,
    attack: 0.002,
    decay: 0.02,
    gain: gain * 0.35,
  });
}

function softNote(
  ctx: BaseAudioContext,
  out: VoiceOut,
  when: number,
  midi: number,
  gain: number,
  decay: number,
  send = 0.18,
): void {
  const f = mtof(midi);
  tone(ctx, out, { freq: f, when, type: 'sine', attack: 0.006, decay, gain, send });
  tone(ctx, out, { freq: f, when, type: 'triangle', attack: 0.006, decay: decay * 0.65, gain: gain * 0.28, send });
}

const ROAD_TAPS = [67, 69, 72, 74, 76]; // G4 A4 C5 D5 E5

export const SOUNDS: Record<SoundName, SoundDef> = {
  uiClick: {
    maxVoices: 2,
    cooldownMs: 60,
    duration: 0.1,
    play: (ctx, out, noise, when, opts) => {
      woodTap(ctx, out, noise, when, mtof(84) * (opts.pitch ?? 1), 0.085);
    },
  },

  roadBuild: {
    maxVoices: 2,
    cooldownMs: 40,
    duration: 0.3,
    durationFor: (opts) => 0.13 + (Math.max(1, Math.min(5, Math.round(opts.count ?? 1))) - 1) * 0.035,
    play: (ctx, out, noise, when, opts) => {
      const taps = Math.max(1, Math.min(5, Math.round(opts.count ?? 1)));
      const p = opts.pitch ?? 1;
      for (let i = 0; i < taps; i++) {
        const w = when + i * 0.035;
        const last = i === taps - 1 && taps > 1;
        const freq = mtof(ROAD_TAPS[i]) * p;
        woodTap(ctx, out, noise, w, freq, last ? 0.12 : 0.1);
        tone(ctx, out, { freq: freq / 2, when: w, type: 'sine', attack: 0.004, decay: 0.07, gain: 0.04 });
      }
    },
  },

  roadRemove: {
    maxVoices: 2,
    cooldownMs: 60,
    duration: 0.22,
    play: (ctx, out, noise, when, opts) => {
      const p = opts.pitch ?? 1;
      noiseHit(ctx, out, noise, {
        when,
        type: 'bandpass',
        freq: 1200 * p,
        freqEnd: 420 * p,
        q: 0.8,
        attack: 0.01,
        decay: 0.16,
        gain: 0.16,
      });
      tone(ctx, out, { freq: 220 * p, fxEnd: 150 * p, when, type: 'sine', attack: 0.006, decay: 0.08, gain: 0.05 });
    },
  },

  depotBuild: {
    maxVoices: 2,
    cooldownMs: 80,
    duration: 0.28,
    play: (ctx, out, noise, when, opts) => {
      const p = opts.pitch ?? 1;
      tone(ctx, out, { freq: 150 * p, fxEnd: 85 * p, when, type: 'sine', attack: 0.006, decay: 0.2, gain: 0.32 });
      tone(ctx, out, { freq: mtof(43) * p, when, type: 'triangle', attack: 0.006, decay: 0.12, gain: 0.06 });
      noiseHit(ctx, out, noise, {
        when,
        type: 'bandpass',
        freq: 320 * p,
        q: 0.8,
        attack: 0.004,
        decay: 0.05,
        gain: 0.1,
      });
    },
  },

  stationBuild: {
    maxVoices: 2,
    cooldownMs: 80,
    duration: 0.24,
    play: (ctx, out, noise, when, opts) => {
      const p = opts.pitch ?? 1;
      tone(ctx, out, { freq: mtof(84) * p, when, type: 'sine', attack: 0.004, decay: 0.14, gain: 0.13, send: 0.15 });
      tone(ctx, out, { freq: mtof(88) * p, when, type: 'sine', attack: 0.004, decay: 0.09, gain: 0.05 });
      tone(ctx, out, { freq: 150 * p, fxEnd: 110 * p, when, type: 'sine', attack: 0.005, decay: 0.08, gain: 0.06 });
      noiseHit(ctx, out, noise, {
        when,
        type: 'bandpass',
        freq: 700 * p,
        q: 0.9,
        attack: 0.003,
        decay: 0.03,
        gain: 0.04,
      });
    },
  },

  bulldoze: {
    maxVoices: 2,
    cooldownMs: 70,
    duration: 0.28,
    play: (ctx, out, noise, when, opts) => {
      const p = opts.pitch ?? 1;
      tone(ctx, out, { freq: 130 * p, fxEnd: 70 * p, when, type: 'sine', attack: 0.006, decay: 0.18, gain: 0.3 });
      noiseHit(ctx, out, noise, {
        when,
        type: 'bandpass',
        freq: 650 * p,
        freqEnd: 420 * p,
        q: 0.7,
        attack: 0.01,
        decay: 0.17,
        gain: 0.14,
      });
    },
  },

  buyTruck: {
    maxVoices: 1,
    cooldownMs: 200,
    duration: 0.7,
    play: (ctx, out, noise, when, opts) => {
      const p = opts.pitch ?? 1;
      const honk = (midi: number, w: number, dur: number): void => {
        tone(ctx, out, {
          freq: mtof(midi) * p,
          when: w,
          type: 'triangle',
          attack: 0.012,
          hold: dur * 0.45,
          decay: dur * 0.55,
          gain: 0.115,
          filter: 1900,
        });
        tone(ctx, out, {
          freq: mtof(midi + 7) * p,
          when: w,
          type: 'triangle',
          attack: 0.015,
          hold: dur * 0.4,
          decay: dur * 0.55,
          gain: 0.055,
          filter: 1900,
        });
        tone(ctx, out, {
          freq: mtof(midi + 12) * p,
          when: w,
          type: 'sine',
          attack: 0.012,
          hold: dur * 0.45,
          decay: dur * 0.55,
          gain: 0.03,
        });
      };
      honk(67, when, 0.1);
      honk(72, when + 0.17, 0.15);
      // Small engine start after the horn.
      tone(ctx, out, {
        freq: 55 * p,
        fxEnd: 84 * p,
        when: when + 0.36,
        type: 'triangle',
        attack: 0.04,
        decay: 0.24,
        gain: 0.1,
        filter: 280,
      });
      noiseHit(ctx, out, noise, {
        when: when + 0.36,
        type: 'bandpass',
        freq: 700 * p,
        freqEnd: 420 * p,
        q: 0.7,
        attack: 0.03,
        decay: 0.14,
        gain: 0.05,
      });
    },
  },

  orderAdd: {
    maxVoices: 2,
    cooldownMs: 40,
    duration: 0.12,
    play: (ctx, out, noise, when, opts) => {
      const p = opts.pitch ?? 1;
      noiseHit(ctx, out, noise, {
        when,
        type: 'bandpass',
        freq: 3200 * p,
        q: 0.6,
        attack: 0.003,
        decay: 0.035,
        gain: 0.08,
      });
      tone(ctx, out, { freq: mtof(81) * p, when, type: 'sine', attack: 0.003, decay: 0.045, gain: 0.06 });
    },
  },

  orderRemove: {
    maxVoices: 2,
    cooldownMs: 40,
    duration: 0.12,
    play: (ctx, out, noise, when, opts) => {
      const p = opts.pitch ?? 1;
      noiseHit(ctx, out, noise, {
        when,
        type: 'bandpass',
        freq: 2400 * p,
        q: 0.6,
        attack: 0.003,
        decay: 0.035,
        gain: 0.06,
      });
      tone(ctx, out, { freq: mtof(76) * p, when, type: 'sine', attack: 0.003, decay: 0.055, gain: 0.07 });
    },
  },

  orderMove: {
    maxVoices: 2,
    cooldownMs: 50,
    duration: 0.12,
    play: (ctx, out, noise, when, opts) => {
      const p = opts.pitch ?? 1;
      noiseHit(ctx, out, noise, {
        when,
        type: 'bandpass',
        freq: 900 * p,
        freqEnd: 1400 * p,
        q: 0.9,
        attack: 0.015,
        decay: 0.075,
        gain: 0.14,
      });
    },
  },

  orderLoad: {
    maxVoices: 2,
    cooldownMs: 40,
    duration: 0.12,
    play: (ctx, out, noise, when, opts) => {
      const p = opts.pitch ?? 1;
      noiseHit(ctx, out, noise, {
        when,
        type: 'bandpass',
        freq: 2500 * p,
        q: 1,
        attack: 0.002,
        decay: 0.02,
        gain: 0.1,
      });
      noiseHit(ctx, out, noise, {
        when: when + 0.035,
        type: 'bandpass',
        freq: 1800 * p,
        q: 1,
        attack: 0.002,
        decay: 0.025,
        gain: 0.09,
      });
      tone(ctx, out, { freq: 220 * p, when, type: 'sine', attack: 0.003, decay: 0.03, gain: 0.06 });
    },
  },

  ordersClear: {
    maxVoices: 1,
    cooldownMs: 80,
    duration: 0.42,
    play: (ctx, out, _noise, when, opts) => {
      const p = opts.pitch ?? 1;
      for (const [i, midi] of [76, 72].entries()) {
        const w = when + i * 0.11;
        tone(ctx, out, { freq: mtof(midi) * p, when: w, type: 'triangle', attack: 0.005, decay: 0.2, gain: 0.1, send: 0.15 });
        tone(ctx, out, { freq: mtof(midi + 12) * p, when: w, type: 'sine', attack: 0.004, decay: 0.06, gain: 0.025 });
      }
    },
  },

  error: {
    maxVoices: 2,
    cooldownMs: 200,
    duration: 0.34,
    play: (ctx, out, _noise, when, opts) => {
      const p = opts.pitch ?? 1;
      for (const [i, midi] of [64, 60].entries()) {
        const w = when + i * 0.11;
        tone(ctx, out, {
          freq: mtof(midi) * p,
          when: w,
          type: 'sine',
          attack: 0.01,
          hold: 0.03,
          decay: 0.09,
          gain: i === 0 ? 0.13 : 0.12,
          filter: 1000,
        });
        tone(ctx, out, {
          freq: mtof(midi) * p,
          when: w,
          type: 'triangle',
          attack: 0.01,
          hold: 0.03,
          decay: 0.09,
          gain: 0.035,
          filter: 1000,
        });
      }
    },
  },

  cargoLoad: {
    maxVoices: 3,
    cooldownMs: 15,
    duration: 0.2,
    durationFor: (opts) => {
      const count = Math.max(1, Math.min(12, Math.floor(opts.count ?? 1)));
      return 0.03 + (count - 1) * 0.06 + 0.11;
    },
    play: (ctx, out, noise, when, opts) => {
      const start = Math.max(1, Math.floor(opts.start ?? 1));
      const count = Math.max(1, Math.min(12, Math.floor(opts.count ?? 1)));
      const p = opts.pitch ?? 1;
      for (let i = 0; i < count; i++) {
        const unit = Math.min(10, start + i);
        const f = mtof(72) * p * Math.pow(2, (unit - 1) / 10);
        const w = when + i * 0.06;
        tone(ctx, out, { freq: f, when: w, type: 'sine', attack: 0.005, decay: 0.085, gain: 0.13 });
        tone(ctx, out, { freq: f * 2, when: w, type: 'triangle', attack: 0.003, decay: 0.03, gain: 0.032 });
        noiseHit(ctx, out, noise, {
          when: w,
          type: 'bandpass',
          freq: 900 + unit * 60,
          q: 1,
          attack: 0.002,
          decay: 0.015,
          gain: 0.026,
        });
      }
    },
  },

  fullLoaded: {
    maxVoices: 1,
    cooldownMs: 100,
    duration: 0.5,
    play: (ctx, out, noise, when, opts) => {
      const p = opts.pitch ?? 1;
      softNote(ctx, out, when, 79, 0.11, 0.22, 0.2);
      softNote(ctx, out, when + 0.1, 84, 0.12, 0.3, 0.25);
      noiseHit(ctx, out, noise, {
        when: when + 0.1,
        type: 'bandpass',
        freq: 3800 * p,
        q: 0.7,
        attack: 0.003,
        decay: 0.06,
        gain: 0.025,
        send: 0.2,
      });
    },
  },

  coin: {
    maxVoices: 2,
    cooldownMs: 80,
    duration: 0.62,
    play: (ctx, out, noise, when, opts) => {
      const p = opts.pitch ?? 1;
      // Crate thump, then the coin ching.
      tone(ctx, out, { freq: 190 * p, fxEnd: 120 * p, when, type: 'sine', attack: 0.004, decay: 0.09, gain: 0.19 });
      noiseHit(ctx, out, noise, {
        when,
        type: 'bandpass',
        freq: 500 * p,
        q: 0.8,
        attack: 0.003,
        decay: 0.04,
        gain: 0.06,
      });
      const c = when + 0.12;
      tone(ctx, out, { freq: mtof(84) * p, when: c, type: 'sine', attack: 0.003, decay: 0.34, gain: 0.115, send: 0.22 });
      tone(ctx, out, { freq: mtof(88) * p, when: c, type: 'sine', attack: 0.003, decay: 0.24, gain: 0.05, send: 0.22 });
      tone(ctx, out, { freq: mtof(91) * p, when: c, type: 'sine', attack: 0.003, decay: 0.18, gain: 0.032, send: 0.18 });
      noiseHit(ctx, out, noise, {
        when: c,
        type: 'bandpass',
        freq: 4200 * p,
        q: 0.7,
        attack: 0.003,
        decay: 0.05,
        gain: 0.022,
        send: 0.2,
      });
    },
  },

  truckStart: {
    maxVoices: 2,
    cooldownMs: 120,
    duration: 0.3,
    play: (ctx, out, noise, when, opts) => {
      const p = opts.pitch ?? 1;
      noiseHit(ctx, out, noise, {
        when,
        type: 'bandpass',
        freq: 1500 * p,
        freqEnd: 700 * p,
        q: 0.7,
        attack: 0.01,
        decay: 0.2,
        gain: 0.11,
        send: 0.1,
      });
      tone(ctx, out, {
        freq: 58 * p,
        fxEnd: 86 * p,
        when: when + 0.03,
        type: 'triangle',
        attack: 0.03,
        decay: 0.22,
        gain: 0.07,
        filter: 280,
      });
    },
  },

  truckArrive: {
    maxVoices: 2,
    cooldownMs: 80,
    duration: 0.2,
    play: (ctx, out, noise, when, opts) => {
      const p = opts.pitch ?? 1;
      noiseHit(ctx, out, noise, {
        when,
        type: 'bandpass',
        freq: 950 * p,
        freqEnd: 420 * p,
        q: 0.7,
        attack: 0.008,
        decay: 0.14,
        gain: 0.1,
      });
      tone(ctx, out, { freq: 100 * p, fxEnd: 70 * p, when, type: 'sine', attack: 0.006, decay: 0.1, gain: 0.05 });
    },
  },

  alert: {
    maxVoices: 1,
    cooldownMs: 8000,
    duration: 0.55,
    play: (ctx, out, _noise, when, opts) => {
      const p = opts.pitch ?? 1;
      const playAt = (w: number, midi: number, decay: number, gain: number): void => {
        const f = mtof(midi) * p;
        tone(ctx, out, { freq: f, when: w, type: 'sine', attack: 0.006, decay, gain, send: 0.18 });
        tone(ctx, out, { freq: f, when: w, type: 'triangle', attack: 0.006, decay: decay * 0.6, gain: gain * 0.28, send: 0.18 });
      };
      playAt(when, 69, 0.24, 0.12);
      playAt(when + 0.17, 67, 0.3, 0.12);
    },
  },

  routeRecovered: {
    maxVoices: 1,
    cooldownMs: 300,
    duration: 0.5,
    play: (ctx, out, _noise, when, opts) => {
      const p = opts.pitch ?? 1;
      const playAt = (w: number, midi: number, decay: number): void => {
        const f = mtof(midi) * p;
        tone(ctx, out, { freq: f, when: w, type: 'sine', attack: 0.006, decay, gain: 0.11, send: 0.22 });
        tone(ctx, out, { freq: f, when: w, type: 'triangle', attack: 0.006, decay: decay * 0.6, gain: 0.03, send: 0.22 });
      };
      playAt(when, 67, 0.22);
      playAt(when + 0.1, 74, 0.3);
    },
  },

  ghostStop: {
    maxVoices: 2,
    cooldownMs: 120,
    duration: 0.5,
    play: (ctx, out, _noise, when, opts) => {
      const p = opts.pitch ?? 1;
      for (const [i, midi] of [76, 72, 69].entries()) {
        const w = when + i * 0.09;
        tone(ctx, out, { freq: mtof(midi) * p, when: w, type: 'triangle', attack: 0.006, decay: 0.17, gain: 0.09, send: 0.15 });
        tone(ctx, out, { freq: mtof(midi + 12) * p, when: w, type: 'sine', attack: 0.004, decay: 0.06, gain: 0.022 });
      }
    },
  },

  stopRebuilt: {
    maxVoices: 2,
    cooldownMs: 120,
    duration: 0.55,
    play: (ctx, out, _noise, when, opts) => {
      const p = opts.pitch ?? 1;
      for (const [i, midi] of [72, 76, 79].entries()) {
        const w = when + i * 0.08;
        const f = mtof(midi) * p;
        tone(ctx, out, { freq: f, when: w, type: 'sine', attack: 0.006, decay: 0.23, gain: 0.1, send: 0.22 });
        tone(ctx, out, { freq: f, when: w, type: 'triangle', attack: 0.006, decay: 0.14, gain: 0.03, send: 0.22 });
      }
    },
  },

  save: {
    maxVoices: 2,
    cooldownMs: 200,
    duration: 0.52,
    play: (ctx, out, noise, when, opts) => {
      const p = opts.pitch ?? 1;
      tone(ctx, out, { freq: 230 * p, fxEnd: 170 * p, when, type: 'sine', attack: 0.005, decay: 0.08, gain: 0.12 });
      noiseHit(ctx, out, noise, {
        when,
        type: 'bandpass',
        freq: 380 * p,
        q: 0.8,
        attack: 0.003,
        decay: 0.03,
        gain: 0.05,
      });
      softNote(ctx, out, when + 0.1, 72, 0.085, 0.22, 0.18);
      softNote(ctx, out, when + 0.19, 76, 0.09, 0.26, 0.18);
    },
  },

  load: {
    maxVoices: 2,
    cooldownMs: 200,
    duration: 0.58,
    play: (ctx, out, noise, when, opts) => {
      const p = opts.pitch ?? 1;
      noiseHit(ctx, out, noise, {
        when,
        type: 'bandpass',
        freq: 500 * p,
        freqEnd: 1500 * p,
        q: 0.8,
        attack: 0.06,
        decay: 0.14,
        gain: 0.07,
      });
      softNote(ctx, out, when + 0.12, 72, 0.085, 0.22, 0.18);
      softNote(ctx, out, when + 0.21, 76, 0.09, 0.26, 0.18);
    },
  },

  yearBell: {
    maxVoices: 1,
    cooldownMs: 500,
    duration: 1.6,
    play: (ctx, out, _noise, when, opts) => {
      const p = opts.pitch ?? 1;
      tone(ctx, out, { freq: mtof(72) * p, when, type: 'sine', attack: 0.01, decay: 1.4, gain: 0.075, send: 0.3 });
      tone(ctx, out, { freq: mtof(79) * p, when, type: 'sine', attack: 0.01, decay: 1.2, gain: 0.05, send: 0.3 });
      tone(ctx, out, { freq: mtof(84) * p, when, type: 'sine', attack: 0.008, decay: 0.9, gain: 0.02, send: 0.25 });
    },
  },
};

export function playSound(
  name: SoundName,
  ctx: BaseAudioContext,
  dry: AudioNode,
  reverb: AudioNode,
  noise: AudioBuffer,
  when: number,
  opts: SoundPlayOptions = {},
): void {
  SOUNDS[name].play(ctx, { dry, reverb }, noise, when, opts);
}
