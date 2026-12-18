import { describe, expect, test } from 'bun:test';
import {
  DRIVE_PUMP_DEPTH,
  LEAD_EXPRESSION,
  MASTER_BOUNDS,
  MASTER_BUS,
  TRACK_MASTER_SETTINGS,
  createMusicMaster,
  drivePumpDepth,
  leadExpressionForNote,
  masterSettingsForTrack,
  stereoWidthMatrix,
  type MasterCompressorLike,
  type MasterContextLike,
  type MasterFilterLike,
  type MasterGainLike,
  type MasterMergerLike,
  type MasterParamLike,
  type MasterSplitterLike,
} from '../../src/audio/musicMaster';
import { LayeredMusic, type MusicContextLike, type MusicGainLike } from '../../src/audio/musicLayers';
import { TRACK_IDS, type MusicTrackId } from '../../src/audio/musicTracks';

type Ev = { kind: string; value: number; time: number };

class Param implements MasterParamLike {
  value = 0;
  events: Ev[] = [];
  setValueAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ kind: 'set', value, time });
    return this;
  }
  linearRampToValueAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ kind: 'linear', value, time });
    return this;
  }
  exponentialRampToValueAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ kind: 'exp', value, time });
    return this;
  }
  setTargetAtTime(value: number, time: number, _tc: number): this {
    this.value = value;
    this.events.push({ kind: 'target', value, time });
    return this;
  }
  cancelScheduledValues(time: number): this {
    this.events = this.events.filter((e) => e.time < time);
    return this;
  }
  cancelAndHoldAtTime(time: number): this {
    return this.cancelScheduledValues(time);
  }
}

class Gain implements MasterGainLike {
  gain = new Param();
  destinations: unknown[] = [];
  inputs: Array<unknown> = [];
  connect(destination: unknown, _outputIndex?: number, inputIndex?: number): unknown {
    this.destinations.push(destination);
    if (typeof inputIndex === 'number') {
      const merger = destination as Merger;
      if (merger.inputs) (merger.inputs[inputIndex] ??= []).push(this);
    }
    return destination;
  }
}

class Filter implements MasterFilterLike {
  type: BiquadFilterType = 'lowpass';
  frequency = new Param();
  Q = new Param();
  gain = new Param();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class Compressor implements MasterCompressorLike {
  threshold = new Param();
  knee = new Param();
  ratio = new Param();
  attack = new Param();
  release = new Param();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class Splitter implements MasterSplitterLike {
  outputs: Array<unknown[]> = [[], []];
  connect(destination: unknown, outputIndex = 0): unknown {
    (this.outputs[outputIndex] ??= []).push(destination);
    return destination;
  }
}

class Merger implements MasterMergerLike {
  inputs: Array<unknown[]> = [[], []];
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class Osc {
  type = 'sine';
  frequency = new Param();
  detune = new Param();
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  start(when: number): void {
    this.startedAt = when;
  }
  stop(when: number): void {
    this.stoppedAt = when;
  }
}

class Source {
  buffer: unknown = null;
  loop = false;
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  start(when: number, _offset?: number): void {
    this.startedAt = when;
  }
  stop(when: number): void {
    this.stoppedAt = when;
  }
}

class Panner {
  pan = new Param();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class Convolver {
  buffer: unknown = null;
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class FullContext implements MasterContextLike, MusicContextLike {
  currentTime = 0;
  sampleRate = 48000;
  gains: Gain[] = [];
  filters: Filter[] = [];
  compressors: Compressor[] = [];
  splitters: Splitter[] = [];
  mergers: Merger[] = [];
  oscs: Osc[] = [];
  sources: Source[] = [];
  convolvers: Convolver[] = [];
  createGain(): Gain {
    const g = new Gain();
    this.gains.push(g);
    return g;
  }
  createBiquadFilter(): Filter {
    const f = new Filter();
    this.filters.push(f);
    return f;
  }
  createDynamicsCompressor(): Compressor {
    const c = new Compressor();
    this.compressors.push(c);
    return c;
  }
  createChannelSplitter(): Splitter {
    const s = new Splitter();
    this.splitters.push(s);
    return s;
  }
  createChannelMerger(): Merger {
    const m = new Merger();
    this.mergers.push(m);
    return m;
  }
  createOscillator(): unknown {
    const o = new Osc();
    this.oscs.push(o);
    return o;
  }
  createStereoPanner(): Panner {
    return new Panner();
  }
  createBufferSource(): Source {
    const s = new Source();
    this.sources.push(s);
    return s;
  }
  createConvolver(): Convolver {
    const c = new Convolver();
    this.convolvers.push(c);
    return c;
  }
  createBuffer(channels: number, length: number): { getChannelData(c: number): Float32Array } {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return { getChannelData: (c: number) => data[c] ?? data[0] };
  }
}

function reaches(node: unknown, target: unknown): boolean {
  const stack = [node];
  const seen = new Set<unknown>();
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === target) return true;
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
    seen.add(cur);
    const dests = (cur as { destinations?: unknown[] }).destinations;
    if (Array.isArray(dests)) stack.push(...dests);
    if (cur instanceof Splitter) {
      for (const out of cur.outputs) stack.push(...out);
    }
  }
  return false;
}

const allGains = (ctx: FullContext): Gain[] => ctx.gains;

function playerGains(ctx: FullContext, bus: unknown): Gain[] {
  return allGains(ctx).filter((g) => !g.destinations.includes(bus));
}

describe('AUD-023 master bus settings and stages', () => {
  test('every track has safe per-track reverb, width and warmth settings', () => {
    for (const id of TRACK_IDS) {
      const s = masterSettingsForTrack(id);
      expect(s.trackId).toBe(id);
      expect(s.reverbSend).toBeGreaterThanOrEqual(MASTER_BOUNDS.minReverbSend);
      expect(s.reverbSend).toBeLessThanOrEqual(MASTER_BOUNDS.maxReverbSend);
      expect(s.stereoWidth).toBeGreaterThanOrEqual(MASTER_BOUNDS.minStereoWidth);
      expect(s.stereoWidth).toBeLessThanOrEqual(MASTER_BOUNDS.maxStereoWidth);
      expect(s.warmth).toBeGreaterThanOrEqual(MASTER_BOUNDS.minWarmth);
      expect(s.warmth).toBeLessThanOrEqual(MASTER_BOUNDS.maxWarmth);
    }
    expect(Object.keys(TRACK_MASTER_SETTINGS).sort()).toEqual([...TRACK_IDS].sort());
    // Per-track values differ: night is the widest and wettest, boogie the driest.
    const sends = new Set(TRACK_IDS.map((id) => TRACK_MASTER_SETTINGS[id].reverbSend));
    const widths = new Set(TRACK_IDS.map((id) => TRACK_MASTER_SETTINGS[id].stereoWidth));
    expect(sends.size).toBe(TRACK_IDS.length);
    expect(widths.size).toBe(TRACK_IDS.length);
    expect(TRACK_MASTER_SETTINGS.night.stereoWidth).toBeGreaterThan(TRACK_MASTER_SETTINGS.boogie.stereoWidth);
    expect(TRACK_MASTER_SETTINGS.night.reverbSend).toBeGreaterThan(TRACK_MASTER_SETTINGS.boogie.reverbSend);
    // Unknown ids fall back to the default track instead of throwing.
    expect(masterSettingsForTrack('nope')).toEqual(TRACK_MASTER_SETTINGS.capital);
    expect(masterSettingsForTrack(undefined)).toEqual(TRACK_MASTER_SETTINGS.capital);
  });

  test('stereo width matrix stays bounded and never adds channel gain', () => {
    expect(stereoWidthMatrix(0)).toEqual({ same: 0.5, cross: 0.5 });
    expect(stereoWidthMatrix(1)).toEqual({ same: 1, cross: 0 });
    expect(stereoWidthMatrix(1.2).same).toBeCloseTo(1.1, 10);
    for (const w of [-5, 0, 0.3, 1, 1.2, 1.4, 9, NaN]) {
      const m = stereoWidthMatrix(w);
      expect(m.same + m.cross).toBeCloseTo(1, 10);
      expect(m.same).toBeGreaterThanOrEqual(0.5);
      expect(m.same).toBeLessThanOrEqual((1 + MASTER_BOUNDS.maxStereoWidth) / 2);
    }
    expect(stereoWidthMatrix(-5)).toEqual(stereoWidthMatrix(0));
    expect(stereoWidthMatrix(9)).toEqual(stereoWidthMatrix(MASTER_BOUNDS.maxStereoWidth));
    expect(stereoWidthMatrix(NaN)).toEqual(stereoWidthMatrix(1));
  });

  test('master graph builds warmth, width, soft limiter and safe makeup in order', () => {
    const ctx = new FullContext();
    const destination = new Gain();
    const master = createMusicMaster(ctx, destination);
    expect([...master.stages]).toEqual(['input', 'warmth', 'width', 'limiter', 'makeup']);
    expect(master.input.gain.value).toBe(MASTER_BUS.inputLevel);
    expect(master.input.gain.value).toBeLessThanOrEqual(1);
    expect(master.makeup.gain.value).toBe(MASTER_BUS.makeupGain);
    expect(master.makeup.gain.value).toBeLessThanOrEqual(MASTER_BOUNDS.maxMakeupGain);
    expect(master.warmth).not.toBeNull();
    expect(master.warmth?.lowpass.type).toBe('lowpass');
    expect(master.warmth?.lowpass.frequency.value).toBe(MASTER_BUS.lowpassHz);
    expect(master.warmth?.lowpass.Q.value).toBe(MASTER_BUS.lowpassQ);
    expect(master.warmth?.peak.type).toBe('peaking');
    expect(master.warmth?.peak.frequency.value).toBe(MASTER_BUS.warmPeakHz);
    expect(master.limiter).not.toBeNull();
    expect(master.limiter?.threshold.value).toBe(MASTER_BUS.limiterThresholdDb);
    expect(master.limiter?.threshold.value).toBeLessThan(0);
    expect(master.limiter?.ratio.value).toBe(MASTER_BUS.limiterRatio);
    expect(master.limiter?.ratio.value).toBeGreaterThanOrEqual(2);
    expect(master.limiter?.ratio.value).toBeLessThanOrEqual(8);
    expect(master.limiter?.knee.value).toBe(MASTER_BUS.limiterKneeDb);
    expect(master.limiter?.attack.value).toBe(MASTER_BUS.limiterAttackSeconds);
    expect(master.limiter?.release.value).toBe(MASTER_BUS.limiterReleaseSeconds);
    // Signal path reaches the destination through every stage.
    expect(reaches(master.input, destination)).toBe(true);
    expect(ctx.compressors.length).toBe(1);
    expect(ctx.splitters.length).toBe(1);
    expect(ctx.mergers.length).toBe(1);
    // Warmth, width and makeup nodes feed the next stage in order.
    const lowpass = master.warmth?.lowpass as unknown as Filter;
    const peak = master.warmth?.peak as unknown as Filter;
    expect(lowpass.destinations).toContain(peak);
    expect(peak.destinations).toContain(ctx.splitters[0]);
    expect(ctx.mergers[0].destinations).toContain(ctx.compressors[0]);
    expect(ctx.compressors[0].destinations).toContain(master.makeup as unknown);
    expect(master.makeup.destinations).toContain(destination);
  });

  test('setTrack updates width gains and warmth peak within bounds', () => {
    const ctx = new FullContext();
    const destination = new Gain();
    const master = createMusicMaster(ctx, destination);
    const g = master.widthGains!;
    expect([g.ll, g.lr, g.rl, g.rr].every((n) => n !== undefined)).toBe(true);
    // Capital is the default track on build.
    expect(master.getTrackId()).toBe('capital');
    expect(g.ll.gain.value).toBeCloseTo(stereoWidthMatrix(TRACK_MASTER_SETTINGS.capital.stereoWidth).same, 10);
    expect(g.lr.gain.value).toBeCloseTo(stereoWidthMatrix(TRACK_MASTER_SETTINGS.capital.stereoWidth).cross, 10);

    const night = master.setTrack('night');
    expect(night).toEqual(TRACK_MASTER_SETTINGS.night);
    expect(master.getTrackId()).toBe('night');
    expect(master.getSettings()).toEqual(TRACK_MASTER_SETTINGS.night);
    const nightMatrix = stereoWidthMatrix(TRACK_MASTER_SETTINGS.night.stereoWidth);
    expect(g.ll.gain.value).toBeCloseTo(nightMatrix.same, 10);
    expect(g.rr.gain.value).toBeCloseTo(nightMatrix.same, 10);
    expect(g.lr.gain.value).toBeCloseTo(nightMatrix.cross, 10);
    expect(g.rl.gain.value).toBeCloseTo(nightMatrix.cross, 10);
    // Wider than capital: left output leans more to the left channel.
    expect(g.ll.gain.value).toBeGreaterThan(stereoWidthMatrix(TRACK_MASTER_SETTINGS.capital.stereoWidth).same);
    expect(g.lr.gain.value).toBeLessThan(0);
    // Warmth peak follows the track's warmth amount, within the safe bound.
    const expectedPeak = Math.round(MASTER_BUS.warmPeakDb * TRACK_MASTER_SETTINGS.night.warmth * 100) / 100;
    expect(master.warmth?.peak.gain?.value).toBeCloseTo(expectedPeak, 5);
    expect(master.warmth!.peak.gain!.value).toBeLessThanOrEqual(MASTER_BOUNDS.maxWarmthPeakDb);

    // Width stays safe across every track.
    for (const id of TRACK_IDS) {
      master.setTrack(id as MusicTrackId);
      const m = stereoWidthMatrix(TRACK_MASTER_SETTINGS[id].stereoWidth);
      expect(g.ll.gain.value + g.lr.gain.value).toBeCloseTo(1, 10);
      expect(g.rl.gain.value + g.rr.gain.value).toBeCloseTo(1, 10);
      expect(m.same).toBeGreaterThanOrEqual(0.5);
    }
  });

  test('master skips optional stages on light contexts without crashing', () => {
    const gains: Gain[] = [];
    const light = {
      createGain(): Gain {
        const g = new Gain();
        gains.push(g);
        return g;
      },
    };
    const dest = new Gain();
    const master = createMusicMaster(light, dest);
    expect([...master.stages]).toEqual(['input', 'makeup']);
    expect(master.warmth).toBeNull();
    expect(master.limiter).toBeNull();
    expect(master.widthGains).toBeNull();
    expect(master.makeup.destinations).toContain(dest);
    expect(master.setTrack('boogie')).toEqual(TRACK_MASTER_SETTINGS.boogie);
    expect(master.getTrackId()).toBe('boogie');
  });

  test('expression and pump settings stay gentle and bounded', () => {
    expect(DRIVE_PUMP_DEPTH).toBeGreaterThan(0);
    expect(DRIVE_PUMP_DEPTH).toBeLessThanOrEqual(MASTER_BOUNDS.maxPumpDepth);
    expect(drivePumpDepth('drive')).toBe(DRIVE_PUMP_DEPTH);
    expect(drivePumpDepth('calm')).toBe(0);
    expect(drivePumpDepth('alert')).toBe(0);
    expect(drivePumpDepth('other')).toBe(0);

    expect(LEAD_EXPRESSION.vibratoDepthCents).toBeGreaterThan(0);
    expect(LEAD_EXPRESSION.vibratoDepthCents).toBeLessThanOrEqual(MASTER_BOUNDS.maxVibratoDepthCents);
    expect(LEAD_EXPRESSION.vibratoRateHz).toBeGreaterThan(2);
    expect(LEAD_EXPRESSION.vibratoRateHz).toBeLessThanOrEqual(8);
    expect(1 - LEAD_EXPRESSION.scoopRatio).toBeGreaterThan(0);
    expect(1 - LEAD_EXPRESSION.scoopRatio).toBeLessThanOrEqual(MASTER_BOUNDS.maxScoopRatioDrop);
    expect(LEAD_EXPRESSION.scoopSeconds).toBeGreaterThan(0);
    expect(LEAD_EXPRESSION.scoopSeconds).toBeLessThanOrEqual(0.12);

    const short = leadExpressionForNote(0.25);
    expect(short.vibrato).toBe(false);
    expect(short.scoop).toBe(false);
    expect(short.depthCents).toBe(0);
    expect(leadExpressionForNote(0.5).vibrato).toBe(false);
    expect(leadExpressionForNote(0.74).vibrato).toBe(false);
    const long = leadExpressionForNote(LEAD_EXPRESSION.minVibratoBeats);
    expect(long.vibrato).toBe(true);
    expect(long.scoop).toBe(true);
    expect(long.depthCents).toBe(LEAD_EXPRESSION.vibratoDepthCents);
    expect(long.rateHz).toBe(LEAD_EXPRESSION.vibratoRateHz);
    expect(leadExpressionForNote(4)).toEqual(long);
    expect(leadExpressionForNote(NaN).vibrato).toBe(false);
    expect(leadExpressionForNote(Infinity).vibrato).toBe(false);
  });
});

describe('AUD-023 player and engine use the master bus and expression', () => {
  test('drive bass gets a soft pump; calm bass does not; envelopes stay click-free', () => {
    const inspect = (state: 'calm' | 'drive'): { pumped: number; clickFree: boolean } => {
      const ctx = new FullContext();
      const bus = new Gain();
      const player = new LayeredMusic({
        ctx: ctx as unknown as MusicContextLike,
        destination: bus as unknown as MusicGainLike,
        noise: {},
        state,
        track: 'capital',
      });
      player.start(0);
      player.update(0.01);
      let pumped = 0;
      let clickFree = true;
      for (const g of playerGains(ctx, bus)) {
        const ev = g.gain.events;
        if (ev.length < 5) continue;
        // Bass pump shape: rise to peak, dip to peak*(1-depth), rise back, hold, decay.
        const peak = ev[1]?.kind === 'linear' ? ev[1].value : null;
        const dip = ev[2]?.kind === 'linear' ? ev[2].value : null;
        const back = ev[3]?.kind === 'linear' ? ev[3].value : null;
        if (peak !== null && dip !== null && back !== null) {
          const ratio = dip / peak;
          if (Math.abs(back - peak) < 1e-9 && ratio > 0.8 && ratio < 0.84) pumped++;
        }
        if (ev[0].kind !== 'set' || ev[0].value > 0.001) clickFree = false;
        if (ev[ev.length - 1].value > 0.001) clickFree = false;
        for (let i = 1; i < ev.length; i++) {
          if (ev[i].time < ev[i - 1].time - 1e-9) clickFree = false;
        }
      }
      return { pumped, clickFree };
    };
    const calm = inspect('calm');
    const drive = inspect('drive');
    expect(drive.clickFree).toBe(true);
    expect(calm.clickFree).toBe(true);
    expect(drive.pumped).toBeGreaterThan(0);
    expect(calm.pumped).toBe(0);
  });

  test('long lead notes get scoop and vibrato; short notes stay plain', () => {
    const ctx = new FullContext();
    const bus = new Gain();
    const player = new LayeredMusic({
      ctx: ctx as unknown as MusicContextLike,
      destination: bus as unknown as MusicGainLike,
      noise: {},
      state: 'calm',
      track: 'capital',
    });
    player.start(0);
    // Schedule the first few bars so long lead notes and short ornaments appear.
    for (let t = 0.01; t < 8; t += 0.5) player.update(t);
    // Lead voices on long notes are the oscillators with detune (vibrato) events.
    const expressive = ctx.oscs.filter((o) => o.detune.events.length > 0);
    expect(expressive.length).toBeGreaterThan(0);
    const long = expressive[0];
    // Long note: frequency scoop ramp and vibrato detune ramps after the onset.
    const freqEvents = long.frequency.events;
    expect(freqEvents[0].kind).toBe('set');
    expect(freqEvents.some((e) => e.kind === 'exp')).toBe(true);
    expect(freqEvents[0].value).toBeLessThan(freqEvents[freqEvents.length - 1].value);
    expect(freqEvents[0].value / freqEvents[freqEvents.length - 1].value).toBeCloseTo(LEAD_EXPRESSION.scoopRatio, 5);
    const detuneEvents = long.detune.events.filter((e) => e.kind === 'linear');
    expect(detuneEvents.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...detuneEvents.map((e) => Math.abs(e.value)))).toBe(LEAD_EXPRESSION.vibratoDepthCents);
    expect(detuneEvents[0].time).toBeGreaterThan(long.startedAt as number);
    expect(detuneEvents[detuneEvents.length - 1].time).toBeLessThanOrEqual(long.stoppedAt as number);
    // Every long expressive note starts with a soft set at low pitch, never a step.
    for (const o of expressive) {
      expect(o.startedAt).not.toBeNull();
      expect(o.detune.events[0]).toEqual({ kind: 'set', value: 0, time: o.startedAt as number });
    }
    // Short voices (shorter than a long lead note) stay plain: no vibrato.
    const beatSeconds = player.getBeatSeconds();
    const longNoteSeconds = LEAD_EXPRESSION.minVibratoBeats * beatSeconds;
    const shortOscs = ctx.oscs.filter(
      (o) =>
        o.stoppedAt !== null &&
        o.startedAt !== null &&
        (o.stoppedAt as number) - (o.startedAt as number) < longNoteSeconds * 0.75,
    );
    expect(shortOscs.length).toBeGreaterThan(0);
    expect(shortOscs.every((o) => o.detune.events.length === 0)).toBe(true);
  });

});
