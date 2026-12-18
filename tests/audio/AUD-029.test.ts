import { describe, expect, test } from 'bun:test';
import {
  AMBIENCE_BED_LEVELS,
  AMBIENCE_GATE_FADE_SECONDS,
  INDUSTRY_FILTER_HZ,
  INDUSTRY_PULSE_ATTACK_SECONDS,
  INDUSTRY_PULSE_DECAY_SECONDS,
  INDUSTRY_PULSE_PEAK_LEVEL,
  INDUSTRY_PULSE_SECONDS_RANGE,
  NIGHT_LOWPASS_HZ,
  TOWN_LAYER_LEVELS,
  TOWN_LAYER_LOWPASS_HZ,
  TOWN_LOWPASS_HZ,
  TOWN_SWELL_SECONDS,
  industryToneFor,
  type AmbienceEvent,
  type AmbienceWorld,
} from '../../src/audio/ambienceCues';
import type {
  MusicContextLike,
  MusicFilterLike,
  MusicGainLike,
  MusicOscLike,
  MusicParamLike,
  MusicPannerLike,
  MusicSourceLike,
} from '../../src/audio/musicLayers';

interface ParamEvent {
  kind: 'set' | 'linear' | 'exp' | 'target' | 'cancel' | 'hold';
  value: number;
  time: number;
}

class FakeParam implements MusicParamLike {
  value = 0;
  events: ParamEvent[] = [];
  setValueAtTime(value: number, time: number): unknown {
    this.events.push({ kind: 'set', value, time });
    this.value = value;
    return this;
  }
  linearRampToValueAtTime(value: number, time: number): unknown {
    this.events.push({ kind: 'linear', value, time });
    this.value = value;
    return this;
  }
  exponentialRampToValueAtTime(value: number, time: number): unknown {
    this.events.push({ kind: 'exp', value, time });
    this.value = value;
    return this;
  }
  setTargetAtTime(value: number, time: number, _tau: number): unknown {
    this.events.push({ kind: 'target', value, time });
    this.value = value;
    return this;
  }
  cancelScheduledValues(time: number): unknown {
    this.events = this.events.filter(
      (e) => e.kind === 'cancel' || e.kind === 'hold' || e.time < time,
    );
    this.events.push({ kind: 'cancel', value: this.value, time });
    return this;
  }
  cancelAndHoldAtTime(time: number): unknown {
    this.events.push({ kind: 'hold', value: this.value, time });
    return this;
  }
}

interface NodeLike {
  destinations: unknown[];
}

class FakeGain implements MusicGainLike, NodeLike {
  gain = new FakeParam();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class FakeOsc implements MusicOscLike, NodeLike {
  type: OscillatorType = 'sine';
  frequency = new FakeParam();
  detune = new FakeParam();
  destinations: unknown[] = [];
  startedAt: number | null = null;
  stoppedAt: number | null = null;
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

class FakeFilter implements MusicFilterLike, NodeLike {
  type: BiquadFilterType = 'lowpass';
  frequency = new FakeParam();
  Q = new FakeParam();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class FakePanner implements MusicPannerLike, NodeLike {
  pan = new FakeParam();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class FakeSource implements MusicSourceLike, NodeLike {
  buffer: unknown = null;
  loop = false;
  destinations: unknown[] = [];
  startedAt: number | null = null;
  stoppedAt: number | null = null;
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

class FakeContext implements MusicContextLike {
  currentTime = 0;
  sampleRate = 48000;
  gains: FakeGain[] = [];
  oscs: FakeOsc[] = [];
  filters: FakeFilter[] = [];
  panners: FakePanner[] = [];
  sources: FakeSource[] = [];
  createGain(): MusicGainLike {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createOscillator(): MusicOscLike {
    const o = new FakeOsc();
    this.oscs.push(o);
    return o;
  }
  createBiquadFilter(): MusicFilterLike {
    const f = new FakeFilter();
    this.filters.push(f);
    return f;
  }
  createStereoPanner(): MusicPannerLike {
    const p = new FakePanner();
    this.panners.push(p);
    return p;
  }
  createBufferSource(): MusicSourceLike {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
}

type World = {
  mapSize: number;
  heights: number[];
  tickInDay: number;
  industries: AmbienceWorld['industries'];
  towns: AmbienceWorld['towns'];
  truck: { tile: { x: number; y: number } } | null;
};

function world(typeId: string | null, stock = 10): World {
  return {
    mapSize: 16,
    heights: new Array<number>(256).fill(1),
    tickInDay: 0,
    industries: typeId
      ? [{ id: 1, typeId, tiles: [{ x: 8, y: 8 }], stock, inputStock: 0 }]
      : [],
    towns: [],
    truck: { tile: { x: 8, y: 8 } },
  };
}

async function makeController() {
  // AUD-016 mocks ambienceCues in the same Bun process; load the real module
  // through a query URL so this file stays isolated in the full audio suite.
  const mod = (await import('../../src/audio/ambienceCues.ts?aud029=beds')) as typeof import('../../src/audio/ambienceCues');
  const ctx = new FakeContext();
  const events: AmbienceEvent[] = [];
  const controller = new mod.AmbienceCues({
    ctx,
    destination: 'ambience-bus',
    noise: 'noise-buffer',
    onEvent: (event) => events.push(event),
  });
  const gate = ctx.gains[0] as FakeGain;
  return { ctx, controller, events, gate };
}

function cueGainsFor(ctx: FakeContext, gate: FakeGain): [FakeGain, FakeGain, FakeGain, FakeGain] {
  const gains = ctx.gains.filter((g) => g !== gate && g.destinations.includes(gate));
  expect(gains).toHaveLength(4);
  return gains as [FakeGain, FakeGain, FakeGain, FakeGain];
}

function bedGainsFor(ctx: FakeContext, cueGain: FakeGain): FakeGain[] {
  return ctx.gains.filter((g) => g !== cueGain && g.destinations.includes(cueGain));
}

describe('AUD-029 reworked ambience beds', () => {
  test('night air is soft low-passed noise below 1 kHz with lower gain and no 3.4 kHz hiss', async () => {
    const { ctx, controller, gate } = await makeController();
    controller.start(0);
    const [nightGain] = cueGainsFor(ctx, gate);
    const nightSource = ctx.sources[0] as FakeSource;
    const nightFilter = nightSource.destinations[0] as FakeFilter;
    expect(nightFilter).toBeInstanceOf(FakeFilter);
    expect(nightFilter.type).toBe('lowpass');
    expect(NIGHT_LOWPASS_HZ).toBeGreaterThanOrEqual(600);
    expect(NIGHT_LOWPASS_HZ).toBeLessThanOrEqual(1000);
    expect(nightFilter.frequency.value).toBe(NIGHT_LOWPASS_HZ);
    expect(nightFilter.Q.value).toBeLessThan(1);

    const nightBed = bedGainsFor(ctx, nightGain)[0] as FakeGain;
    expect(nightBed).toBeDefined();
    expect(nightBed.gain.value).toBe(AMBIENCE_BED_LEVELS.night);
    expect(AMBIENCE_BED_LEVELS.night).toBeLessThan(0.05);
    expect(AMBIENCE_BED_LEVELS.night).toBeLessThanOrEqual(0.03);

    // No bed uses the old sharp 3.4 kHz band-pass, and no filter is sharp/high.
    for (const filter of ctx.filters) {
      expect(filter.type === 'bandpass' && filter.frequency.value >= 3000).toBe(false);
      expect(filter.frequency.value).toBeLessThanOrEqual(1200);
    }
  });

  test('town murmur has a low warm main layer and a slow swelling second layer', async () => {
    const { ctx, controller, events, gate } = await makeController();
    controller.start(0);
    const [, townGain] = cueGainsFor(ctx, gate);
    const townWorld = world(null);
    townWorld.towns = [{ id: 1, name: 'Town', kind: 'town', tile: { x: 8, y: 8 } }];
    controller.update(townWorld, 0);
    const townSource = ctx.sources[1] as FakeSource;
    const townFilters = townSource.destinations.filter(
      (dest): dest is FakeFilter => dest instanceof FakeFilter,
    );
    expect(townFilters).toHaveLength(2);
    const freqs = townFilters.map((f) => f.frequency.value).sort((a, b) => a - b);
    expect(freqs).toEqual([TOWN_LOWPASS_HZ, TOWN_LAYER_LOWPASS_HZ]);
    expect(TOWN_LOWPASS_HZ).toBeLessThanOrEqual(350);
    expect(TOWN_LAYER_LOWPASS_HZ).toBeGreaterThan(TOWN_LOWPASS_HZ);
    expect(TOWN_LAYER_LOWPASS_HZ).toBeLessThanOrEqual(700);
    for (const filter of townFilters) {
      expect(filter.type).toBe('lowpass');
      expect(filter.Q.value).toBeLessThan(1);
    }

    const beds = bedGainsFor(ctx, townGain);
    expect(beds).toHaveLength(2);
    const layerBed = beds.find((g) => g.gain.events.some((e) => e.kind === 'linear')) as FakeGain;
    expect(layerBed).toBeDefined();
    const layerEvents = layerBed.gain.events.filter((e) => e.kind === 'set' || e.kind === 'linear');
    // Starts at the low point and swells up over half the period.
    expect(layerEvents[0]).toEqual({ kind: 'set', value: TOWN_LAYER_LEVELS.low, time: 0 });
    expect(layerEvents[1]).toEqual({ kind: 'linear', value: TOWN_LAYER_LEVELS.high, time: TOWN_SWELL_SECONDS / 2 });
    expect(TOWN_SWELL_SECONDS).toBeGreaterThanOrEqual(4);
    expect(TOWN_SWELL_SECONDS).toBeLessThanOrEqual(8);
    expect(TOWN_LAYER_LEVELS.high).toBeGreaterThan(TOWN_LAYER_LEVELS.low);

    // Further updates schedule the next swell ahead of the clock.
    controller.update(world(null), 6.0);
    const rampsAfter = layerBed.gain.events.filter((e) => e.kind === 'set' || e.kind === 'linear');
    expect(
      rampsAfter.some(
        (e) =>
          e.kind === 'linear' &&
          e.time === TOWN_SWELL_SECONDS &&
          e.value === TOWN_LAYER_LEVELS.low,
      ),
    ).toBe(true);
    expect(Math.max(...rampsAfter.map((e) => e.time))).toBeGreaterThan(TOWN_SWELL_SECONDS);
    // The town cue still receives fade events (same layering rules as before).
    expect(events.some((e) => e.type === 'fade' && e.cue === 'town')).toBe(true);
  });

  test('industry uses two mid tones and a soft pulse, scheduled ahead at a steady interval', async () => {
    const { ctx, controller, gate } = await makeController();
    controller.start(0);
    const [, , industryGain] = cueGainsFor(ctx, gate);
    controller.update(world('farm'), 0);

    expect(ctx.oscs).toHaveLength(2);
    const tone = industryToneFor('farm');
    expect(tone.low).toBeGreaterThanOrEqual(250);
    expect(tone.low).toBeLessThanOrEqual(500);
    expect(tone.high).toBeGreaterThanOrEqual(250);
    expect(tone.high).toBeLessThanOrEqual(500);
    expect(ctx.oscs[0].frequency.value).toBe(tone.low);
    expect(ctx.oscs[1].frequency.value).toBe(tone.high);
    expect(ctx.oscs[0].type).toBe('triangle');
    expect(ctx.oscs[1].type).toBe('sine');

    const industryFilter = ctx.filters.find(
      (f) =>
        f.type === 'lowpass' &&
        ctx.oscs.every((osc) => osc.destinations.includes(f)) &&
        f.frequency.value === INDUSTRY_FILTER_HZ,
    );
    expect(industryFilter).toBeDefined();
    expect(INDUSTRY_FILTER_HZ).toBeGreaterThan(230);
    expect(INDUSTRY_FILTER_HZ).toBeLessThanOrEqual(1200);

    const industryBed = bedGainsFor(ctx, industryGain)[0] as FakeGain;
    expect(industryBed).toBeDefined();
    const peakEvents = () =>
      industryBed.gain.events.filter(
        (e) => e.kind === 'linear' && e.value === INDUSTRY_PULSE_PEAK_LEVEL,
      );
    const peaks = peakEvents();
    expect(peaks.length).toBeGreaterThanOrEqual(2);
    const interval = tone.pulseSeconds;
    expect(interval).toBeGreaterThanOrEqual(INDUSTRY_PULSE_SECONDS_RANGE.min);
    expect(interval).toBeLessThanOrEqual(INDUSTRY_PULSE_SECONDS_RANGE.max);
    for (let i = 1; i < peaks.length; i++) {
      expect(peaks[i].time - peaks[i - 1].time).toBeCloseTo(interval, 9);
    }
    // Soft envelope: peak is modest, attack and decay are smooth linear ramps.
    expect(INDUSTRY_PULSE_PEAK_LEVEL).toBeGreaterThan(AMBIENCE_BED_LEVELS.industry);
    expect(INDUSTRY_PULSE_PEAK_LEVEL).toBeLessThanOrEqual(0.14);
    expect(INDUSTRY_PULSE_ATTACK_SECONDS).toBeGreaterThan(0);
    expect(INDUSTRY_PULSE_DECAY_SECONDS).toBeGreaterThan(0);
    const firstPeak = peaks[0];
    const rise = industryBed.gain.events.find(
      (e) => e.kind === 'linear' && e.value === INDUSTRY_PULSE_PEAK_LEVEL && e.time === firstPeak.time,
    );
    expect(rise).toBeDefined();
    const pulseStart = firstPeak.time - INDUSTRY_PULSE_ATTACK_SECONDS;
    expect(
      industryBed.gain.events.some(
        (e) => e.kind === 'set' && e.time === pulseStart && e.value === AMBIENCE_BED_LEVELS.industry,
      ),
    ).toBe(true);
    expect(
      industryBed.gain.events.some(
        (e) =>
          e.kind === 'linear' &&
          e.value === AMBIENCE_BED_LEVELS.industry &&
          Math.abs(e.time - (firstPeak.time + INDUSTRY_PULSE_DECAY_SECONDS)) < 1e-9,
      ),
    ).toBe(true);

    // More updates keep scheduling pulses at the same spacing.
    controller.update(world('farm'), 4.0);
    expect(peakEvents().length).toBeGreaterThan(peaks.length);
    const laterPeaks = peakEvents();
    expect(laterPeaks.at(-1)!.time - laterPeaks.at(-2)!.time).toBeCloseTo(interval, 9);
  });

  test('industry tone pair and pulse timing vary by type and stay in range', async () => {
    const groups = ['farm', 'quarry', 'sawmill', 'steel_mill', 'oil_well', 'unknown_type'];
    const profiles = groups.map((id) => industryToneFor(id));
    for (const tone of profiles) {
      expect(tone.low).toBeGreaterThanOrEqual(250);
      expect(tone.low).toBeLessThanOrEqual(500);
      expect(tone.high).toBeGreaterThanOrEqual(250);
      expect(tone.high).toBeLessThanOrEqual(500);
      expect(tone.pulseSeconds).toBeGreaterThanOrEqual(0.8);
      expect(tone.pulseSeconds).toBeLessThanOrEqual(1.2);
    }
    const keys = new Set(profiles.slice(0, 5).map((t) => `${t.low}:${t.high}:${t.pulseSeconds}`));
    expect(keys.size).toBeGreaterThanOrEqual(4);
    expect(industryToneFor('sawmill').pulseSeconds).toBe(0.8);
    expect(industryToneFor('quarry').pulseSeconds).toBe(0.9);
    expect(industryToneFor('farm').pulseSeconds).toBe(1.15);
    expect(industryToneFor('oil_well').pulseSeconds).toBe(1.1);
    expect(industryToneFor('unknown_type').low).toBe(294);

    // Switching the nearest industry retunes the live oscillators and pulse rate.
    const { ctx, controller, gate } = await makeController();
    controller.start(0);
    const [, , industryGain] = cueGainsFor(ctx, gate);
    controller.update(world('farm'), 0);
    const farm = industryToneFor('farm');
    expect(ctx.oscs[0].frequency.value).toBe(farm.low);
    controller.update(world('quarry'), 4.0);
    const quarry = industryToneFor('quarry');
    expect(ctx.oscs[0].frequency.value).toBe(quarry.low);
    expect(ctx.oscs[1].frequency.value).toBe(quarry.high);
    const industryBed = bedGainsFor(ctx, industryGain)[0] as FakeGain;
    const peaks = industryBed.gain.events.filter(
      (e) => e.kind === 'linear' && e.value === INDUSTRY_PULSE_PEAK_LEVEL && e.time >= 4,
    );
    expect(peaks.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < peaks.length; i++) {
      expect(peaks[i].time - peaks[i - 1].time).toBeCloseTo(quarry.pulseSeconds, 9);
    }
  });

  test('bed levels stay gentle at full volume and mute still closes the gate smoothly', async () => {
    const weights: Record<string, number> = {
      night: AMBIENCE_BED_LEVELS.night,
      town: AMBIENCE_BED_LEVELS.town,
      industry: AMBIENCE_BED_LEVELS.industry,
      water: AMBIENCE_BED_LEVELS.water,
    };
    for (const [name, level] of Object.entries(weights)) {
      expect(level, name).toBeGreaterThan(0);
      expect(level, name).toBeLessThanOrEqual(0.08);
    }
    expect(AMBIENCE_BED_LEVELS.night).toBeLessThan(0.05);
    const worstPeak =
      AMBIENCE_BED_LEVELS.night +
      AMBIENCE_BED_LEVELS.town +
      TOWN_LAYER_LEVELS.high +
      INDUSTRY_PULSE_PEAK_LEVEL +
      AMBIENCE_BED_LEVELS.water;
    expect(worstPeak).toBeLessThan(0.4);

    const { ctx, controller, events, gate } = await makeController();
    controller.start(0);
    const active = controller.update(world('steel_mill'), 0);
    expect(active.levels.industry).toBe(1);
    expect(ctx.sources).toHaveLength(3);
    expect(ctx.oscs).toHaveLength(2);

    ctx.currentTime = 1.0;
    controller.setMuted(true);
    expect(controller.isAudible()).toBe(false);
    expect(controller.getGateTarget()).toBe(0);
    const gateEvent = events.filter((e) => e.type === 'gate').at(-1);
    expect(gateEvent).toMatchObject({
      from: 1,
      target: 0,
      time: 1.0,
      endTime: 1.0 + AMBIENCE_GATE_FADE_SECONDS,
      audible: false,
      reason: 'mute',
    });
    for (const source of ctx.sources) expect(source.stoppedAt).toBeNull();
    const gateParam = gate.gain as FakeParam;
    expect(gateParam.events.slice(-3)).toEqual([
      { kind: 'set', value: 1, time: 1.0 },
      { kind: 'linear', value: 0, time: 1.0 + AMBIENCE_GATE_FADE_SECONDS },
      { kind: 'set', value: 0, time: 1.0 + AMBIENCE_GATE_FADE_SECONDS + 0.001 },
    ]);
  });
});
