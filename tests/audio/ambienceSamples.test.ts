import { describe, expect, test } from 'bun:test';
import { SampleBank, type DecodedSample } from '../../src/audio/sampleBank';
import type {
  AmbienceCueId,
  AmbienceEvent,
  AmbienceSampleBank,
  AmbienceWorld,
} from '../../src/audio/ambienceCues';
import type { MusicParamLike } from '../../src/audio/musicLayers';

// AUD-016 and other test files mock audio modules in the same Bun process.
// Load real instances through query URLs so these tests stay isolated.
const cuesModule = (await import('../../src/audio/ambienceCues.ts?aud044=real')) as typeof import('../../src/audio/ambienceCues');
const ambienceModule = (await import('../../src/audio/ambience.ts?aud044=real')) as typeof import('../../src/audio/ambience');

const {
  AMBIENCE_BED_LEVELS,
  AMBIENCE_CUES,
  AMBIENCE_FADE_SECONDS,
  AMBIENCE_GATE_FADE_SECONDS,
  AMBIENCE_STOP_FADE_SECONDS,
  INDUSTRY_PULSE_PEAK_LEVEL,
  WATER_WAVE_LEVELS,
  WATER_WAVE_SWELL_SECONDS,
  AmbienceCues,
  ambienceSampleFor,
  industryToneFor,
  waveScaleForOpenness,
} = cuesModule;
const { AmbienceBeds } = ambienceModule;

// --- Fake Web Audio graph ---------------------------------------------------

type ParamEvent = { kind: string; value: number; time: number };

class FakeParam implements MusicParamLike {
  value = 0;
  events: ParamEvent[] = [];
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
  setTargetAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ kind: 'target', value, time });
    return this;
  }
  cancelScheduledValues(time: number): this {
    this.events = this.events.filter(
      (e) => e.kind === 'cancel' || e.kind === 'hold' || e.time < time,
    );
    this.events.push({ kind: 'cancel', value: this.value, time });
    return this;
  }
  cancelAndHoldAtTime(time: number): this {
    this.events.push({ kind: 'hold', value: this.value, time });
    return this;
  }
}

class FakeNode {
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  disconnect(): void {}
}

class FakeGain extends FakeNode {
  gain = new FakeParam();
}

class FakeFilter extends FakeNode {
  type: BiquadFilterType = 'lowpass';
  frequency = new FakeParam();
  Q = new FakeParam();
}

class FakePanner extends FakeNode {
  pan = new FakeParam();
}

class FakeOsc extends FakeNode {
  type: OscillatorType = 'sine';
  frequency = new FakeParam();
  detune = new FakeParam();
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  start(when: number): void {
    this.startedAt = when;
  }
  stop(when: number): void {
    this.stoppedAt = when;
  }
}

class FakeSource extends FakeNode {
  buffer: unknown = null;
  loop = false;
  loopStart: number | undefined;
  loopEnd: number | undefined;
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  start(when: number, _offset?: number): void {
    this.startedAt = when;
  }
  stop(when: number): void {
    this.stoppedAt = when;
  }
}

class FakeBuffer {
  duration: number;
  constructor(duration: number) {
    this.duration = duration;
  }
  getChannelData(): Float32Array {
    return new Float32Array(0);
  }
}

class FakeContext {
  currentTime = 0;
  sampleRate = 48000;
  gains: FakeGain[] = [];
  filters: FakeFilter[] = [];
  oscillators: FakeOsc[] = [];
  sources: FakeSource[] = [];
  panners: FakePanner[] = [];

  createGain(): FakeGain {
    const node = new FakeGain();
    this.gains.push(node);
    return node;
  }
  createBiquadFilter(): FakeFilter {
    const node = new FakeFilter();
    this.filters.push(node);
    return node;
  }
  createStereoPanner(): FakePanner {
    const node = new FakePanner();
    this.panners.push(node);
    return node;
  }
  createOscillator(): FakeOsc {
    const node = new FakeOsc();
    this.oscillators.push(node);
    return node;
  }
  createBufferSource(): FakeSource {
    const node = new FakeSource();
    this.sources.push(node);
    return node;
  }
  decodeAudioData(data: ArrayBuffer): Promise<FakeBuffer> {
    const view = new DataView(data);
    if (data.byteLength < 44 || view.getUint32(0, false) !== 0x52494646) {
      return Promise.reject(new Error('Not a RIFF WAV file'));
    }
    const sampleRate = view.getUint32(24, true);
    const dataSize = view.getUint32(40, true);
    if (!sampleRate || !dataSize) return Promise.reject(new Error('Bad WAV header'));
    return Promise.resolve(new FakeBuffer(dataSize / 2 / sampleRate));
  }
}

// --- Fixtures ---------------------------------------------------------------

function makeSample(
  key: string,
  options: { gain?: number; duration?: number; loop?: boolean; buffer?: unknown } = {},
): DecodedSample {
  const duration = options.duration ?? 3.5;
  return {
    key,
    variant: 0,
    file: `${key}-1.wav`,
    buffer: (options.buffer === undefined ? new FakeBuffer(duration) : options.buffer) as AudioBuffer,
    duration,
    gain: options.gain ?? 0.6,
    loop: options.loop ?? true,
  };
}

class FakeSampleBank implements AmbienceSampleBank {
  readonly entries = new Map<string, DecodedSample>();

  constructor(keys: string[] = []) {
    for (const key of keys) this.entries.set(key, makeSample(key));
  }

  set(key: string, sample: DecodedSample): void {
    this.entries.set(key, sample);
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  peek(key: string): DecodedSample | null {
    return this.entries.get(key) ?? null;
  }

  get(key: string): DecodedSample | null {
    return this.entries.get(key) ?? null;
  }
}

function makeWav(durationSeconds: number): Uint8Array {
  const sampleRate = 48000;
  const dataSize = Math.max(2, Math.round(durationSeconds * sampleRate) * 2);
  const bytes = new Uint8Array(44 + dataSize);
  const view = new DataView(bytes.buffer);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  view.setUint32(4, 36 + dataSize, true);
  bytes.set([0x57, 0x41, 0x56, 0x45], 8);
  bytes.set([0x66, 0x6d, 0x74, 0x20], 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  bytes.set([0x64, 0x61, 0x74, 0x61], 36);
  view.setUint32(40, dataSize, true);
  return bytes;
}

const jsonResponse = (text: string): Response =>
  new Response(text, { status: 200, headers: { 'content-type': 'application/json' } });
const wavResponse = (duration: number): Response =>
  new Response(Buffer.from(makeWav(duration)), { status: 200 });

function makeController(options: { bank?: AmbienceSampleBank | null; noise?: unknown } = {}) {
  const ctx = new FakeContext();
  const events: AmbienceEvent[] = [];
  const controller = new AmbienceCues({
    ctx: ctx as never,
    destination: 'ambience-bus',
    noise: options.noise === undefined ? 'noise-buffer' : options.noise,
    sampleBank: options.bank,
    onEvent: (event) => events.push(event),
  });
  const gate = ctx.gains[0] as FakeGain;
  return { ctx, controller, events, gate };
}

// --- World fixtures ---------------------------------------------------------

const CUES: readonly AmbienceCueId[] = AMBIENCE_CUES;

function baseWorld(size = 32, overrides: Partial<AmbienceWorld> = {}): AmbienceWorld {
  return {
    mapSize: size,
    heights: new Array<number>(size * size).fill(1),
    tickInDay: 10,
    industries: [],
    towns: [],
    truck: { tile: { x: 16, y: 16 } },
    ...overrides,
  };
}

// Night, a city on the focus tile, and a busy industry: night/town/industry on.
function fullWorld(): AmbienceWorld {
  const size = 32;
  return baseWorld(size, {
    heights: new Array<number>(size * size).fill(0), // water everywhere: openness 1
    tickInDay: 0,
    towns: [{ id: 1, name: 'City', kind: 'city', tile: { x: 16, y: 16 } }],
    industries: [{ id: 2, typeId: 'farm', tiles: [{ x: 16, y: 16 }], stock: 10, inputStock: 0 }],
    truck: { tile: { x: 16, y: 16 } },
  });
}

// Night in a city on dry land: night and town only.
function nightTownWorld(): AmbienceWorld {
  return baseWorld(32, {
    tickInDay: 0,
    towns: [{ id: 1, name: 'City', kind: 'city', tile: { x: 16, y: 16 } }],
  });
}

// Day on open water with no town or industry: water only.
function dayWaterWorld(): AmbienceWorld {
  const size = 32;
  return baseWorld(size, {
    heights: new Array<number>(size * size).fill(0),
    tickInDay: 10,
    truck: { tile: { x: 16, y: 16 } },
  });
}

// Day at the shore near a town, hill, busy industry and routes: one-shots ready.
function eventWorld(): AmbienceWorld {
  const size = 32;
  const heights = new Array<number>(size * size).fill(1);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < 16; x++) heights[y * size + x] = 0;
  }
  heights[10 * size + 19] = 2;
  return {
    mapSize: size,
    heights,
    tickInDay: 10,
    seed: 42,
    towns: [{ id: 1, name: 'Harbour', kind: 'town', tile: { x: 17, y: 10 } }],
    industries: [{ id: 2, typeId: 'steel_mill', tiles: [{ x: 18, y: 10 }], stock: 10, inputStock: 0 }],
    truck: { tile: { x: 16, y: 10 } },
    forests: [{ center: { x: 19, y: 10 }, tiles: [{ x: 19, y: 10 }] }],
    routes: [
      { transport: 'rail', orders: [{ tile: { x: 20, y: 10 } }] },
      { transport: 'water', orders: [{ tile: { x: 15, y: 10 } }] },
    ],
  };
}

// --- Graph helpers ----------------------------------------------------------

function reaches(node: unknown, target: unknown): boolean {
  const stack: unknown[] = [node];
  const seen = new Set<unknown>();
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === target) return true;
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
    seen.add(cur);
    const dests = (cur as { destinations?: unknown[] }).destinations;
    if (Array.isArray(dests)) stack.push(...dests);
  }
  return false;
}

const fadeEvents = (events: AmbienceEvent[]) =>
  events.filter((e): e is Extract<AmbienceEvent, { type: 'fade' }> => e.type === 'fade');
const gateEvents = (events: AmbienceEvent[]) =>
  events.filter((e): e is Extract<AmbienceEvent, { type: 'gate' }> => e.type === 'gate');
const fadesFor = (events: AmbienceEvent[], cue: AmbienceCueId) =>
  fadeEvents(events).filter((e) => e.cue === cue);

// Cue gains are the four gains wired straight into the shared gate.
function stageGains(ctx: FakeContext, gate: FakeGain): FakeGain[] {
  return ctx.gains.filter((g) => g !== gate && g.destinations.includes(gate));
}

// A live looping bed that plays a decoded buffer (not the shared noise buffer).
function isSampleLoopLive(source: FakeSource): boolean {
  return source.buffer instanceof FakeBuffer && source.loop === true && source.stoppedAt === null;
}

function bufferDurationsOf(keys: readonly AmbienceCueId[], bank: FakeSampleBank): number[] {
  return keys.map((key) => (bank.peek(key)?.buffer as unknown as FakeBuffer).duration);
}

// --- Tests ------------------------------------------------------------------

describe('AUD-044 generated sample ambience loops', () => {
  test('ambienceSampleFor uses only ready looping keys and tolerates bad bank entries', () => {
    expect(ambienceSampleFor(null, 'night')).toBeNull();
    const bank = new FakeSampleBank();
    expect(ambienceSampleFor(bank, 'night')).toBeNull();

    const loop = makeSample('night');
    bank.set('night', loop);
    expect(ambienceSampleFor(bank, 'night')).toBe(loop);

    bank.set('town', makeSample('town', { loop: false }));
    expect(ambienceSampleFor(bank, 'town')).toBeNull();

    bank.set('industry', makeSample('industry', { buffer: null }));
    expect(ambienceSampleFor(bank, 'industry')).toBeNull();

    const throwing = {
      has(): boolean {
        throw new Error('broken bank');
      },
    } as AmbienceSampleBank;
    expect(ambienceSampleFor(throwing, 'water')).toBeNull();
  });

  test('reuses the AUD-042 SampleBank: loads once, plays ready loops and falls back on bad files', async () => {
    const manifest = {
      version: 1,
      generator: 'scripts/gen-audio.ts',
      license: 'CC0-1.0',
      sampleRate: 48000,
      bitDepth: 16,
      channels: 1,
      keys: {
        night: { category: 'ambience', loop: true, gain: 0.58, duration: 3.8, files: ['night-1.wav'] },
        town: { category: 'ambience', loop: true, gain: 0.6, duration: 3.6, files: ['town-1.wav'] },
        industry: { category: 'ambience', loop: true, gain: 0.62, duration: 3.4, files: ['industry-1.wav'] },
        water: { category: 'ambience', loop: true, gain: 0.6, duration: 3.5, files: ['water-1.wav'] },
      },
    };
    const routes: Record<string, () => Response> = {
      '/audio/manifest.json': () => jsonResponse(JSON.stringify(manifest)),
      '/audio/night-1.wav': () => wavResponse(3.8),
      '/audio/town-1.wav': () => wavResponse(3.6),
      '/audio/industry-1.wav': () => new Response(new Uint8Array(80), { status: 200 }), // corrupt
      '/audio/water-1.wav': () => new Response('missing', { status: 404 }),
    };
    const calls: string[] = [];
    const bank = new SampleBank({
      fetch: async (url) => {
        calls.push(url);
        const route = routes[url];
        return route ? route() : new Response('not found', { status: 404 });
      },
    });
    const decodeCtx = new FakeContext();
    await bank.load(decodeCtx as unknown as BaseAudioContext);
    expect(bank.isSettled()).toBe(true);
    expect(bank.has('night')).toBe(true);
    expect(bank.has('town')).toBe(true);
    expect(bank.has('industry')).toBe(false); // decode failed
    expect(bank.has('water')).toBe(false); // 404
    expect(calls.filter((url) => url === '/audio/manifest.json')).toHaveLength(1);

    const { ctx, controller } = makeController({ bank });
    controller.start(0);
    controller.update(fullWorld(), 0);
    expect(controller.isSampleBed('night')).toBe(true);
    expect(controller.isSampleBed('town')).toBe(true);
    expect(controller.isSampleBed('industry')).toBe(false);
    expect(controller.isSampleBed('water')).toBe(false);

    const loops = ctx.sources.filter(isSampleLoopLive);
    expect(loops).toHaveLength(2);
    expect(loops.map((source) => source.buffer)).toEqual([
      bank.peek('night')!.buffer,
      bank.peek('town')!.buffer,
    ]);
    expect(ctx.oscillators).toHaveLength(2); // industry stays synthesized
    expect(ctx.sources.some((s) => s.buffer === 'noise-buffer' && s.loop && s.stoppedAt === null)).toBe(
      true,
    ); // water stays synthesized

    // A second controller with the same shared bank fetches nothing new.
    const fetchesBefore = calls.length;
    const second = makeController({ bank });
    second.controller.start(0);
    second.controller.update(fullWorld(), 0);
    expect(calls.length).toBe(fetchesBefore);
    expect(second.controller.isSampleBed('night')).toBe(true);
    expect(second.controller.isSampleBed('town')).toBe(true);
    expect(second.controller.isSampleBed('industry')).toBe(false);
  });

  test('plays four seamless loops with the existing bed levels, fades and effects', () => {
    const bank = new FakeSampleBank(['night', 'town', 'industry', 'water']);
    const { ctx, controller, events, gate } = makeController({ bank });
    controller.start(0);
    for (const cue of CUES) expect(controller.isSampleBed(cue)).toBe(true);
    expect(ctx.oscillators).toHaveLength(0);
    expect(ctx.sources).toHaveLength(4);

    const loops = ctx.sources;
    for (let i = 0; i < loops.length; i++) {
      const source = loops[i]!;
      const key = CUES[i]!;
      expect(source.buffer).toBe(bank.peek(key)!.buffer);
      expect(source.loop).toBe(true);
      expect(source.loopStart).toBe(0);
      expect(source.loopEnd).toBeCloseTo(bufferDurationsOf([key], bank)[0]!, 9);
      expect(source.startedAt).toBe(0);
      expect(source.stoppedAt).toBeNull();
      expect(reaches(source, gate)).toBe(true);
    }

    // Each loop feeds a bed gain that feeds the matching cue gain (order: night, town, industry, water).
    const stage = stageGains(ctx, gate);
    expect(stage).toHaveLength(4);
    const bedGains = loops.map((source, index) => {
      const bed = source.destinations[0] as FakeGain;
      expect(bed).toBeInstanceOf(FakeGain);
      expect(bed.destinations).toEqual([stage[index]!]);
      return bed;
    });
    expect(bedGains[0]!.gain.value).toBeCloseTo(AMBIENCE_BED_LEVELS.night * 0.6, 9);
    expect(bedGains[1]!.gain.value).toBeCloseTo(AMBIENCE_BED_LEVELS.town * 0.6, 9);
    expect(bedGains[2]!.gain.value).toBeCloseTo(AMBIENCE_BED_LEVELS.industry * 0.6, 9);
    expect(bedGains[3]!.gain.value).toBeCloseTo(
      WATER_WAVE_LEVELS.low * waveScaleForOpenness(0) * 0.6,
      9,
    );

    // Start opens the shared gate once and fades from silence.
    expect(gateEvents(events)).toHaveLength(1);
    expect(gateEvents(events)[0]).toMatchObject({ target: 1, reason: 'start' });

    const state = controller.update(fullWorld(), 0);
    expect(state.levels).toEqual({ night: 1, town: 1, industry: 1, water: 1 });
    expect(controller.getTargets()).toEqual(state.levels);
    expect(fadeEvents(events)).toHaveLength(4);
    for (const cue of CUES) {
      expect(fadesFor(events, cue)).toHaveLength(1);
      expect(fadesFor(events, cue)[0]).toMatchObject({
        from: 0,
        to: 1,
        time: 0,
        endTime: AMBIENCE_FADE_SECONDS,
      });
    }
    const mid = controller.getLevels(AMBIENCE_FADE_SECONDS / 2);
    for (const cue of CUES) expect(mid[cue]).toBeCloseTo(0.5, 9);
    const full = controller.getLevels(AMBIENCE_FADE_SECONDS);
    for (const cue of CUES) expect(full[cue]).toBeCloseTo(1, 9);

    // One update later the existing water swell and industry pulse run on the sample beds.
    controller.update(fullWorld(), 1.0);
    expect(ctx.sources).toHaveLength(4);
    expect(ctx.oscillators).toHaveLength(0);
    expect(loops.every((source) => source.stoppedAt === null)).toBe(true);

    const waterRamps = bedGains[3]!.gain.events.filter((e) => e.kind === 'linear');
    const swellHigh = WATER_WAVE_LEVELS.high * 0.6;
    expect(
      waterRamps.some(
        (e) =>
          Math.abs(e.value - swellHigh) < 1e-9 &&
          Math.abs(e.time - WATER_WAVE_SWELL_SECONDS / 2) < 1e-9,
      ),
    ).toBe(true);

    const farm = industryToneFor('farm');
    const pulsePeak = INDUSTRY_PULSE_PEAK_LEVEL * 0.6;
    const peaks = bedGains[2]!.gain.events.filter(
      (e) => e.kind === 'linear' && Math.abs(e.value - pulsePeak) < 1e-9,
    );
    expect(peaks.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < peaks.length; i++) {
      expect(peaks[i]!.time - peaks[i - 1]!.time).toBeCloseTo(farm.pulseSeconds, 9);
    }

    // Night and town sample beds stay at steady bed levels.
    expect(bedGains[0]!.gain.events.filter((e) => e.kind === 'linear')).toHaveLength(0);
    expect(bedGains[1]!.gain.events.filter((e) => e.kind === 'linear')).toHaveLength(0);
  });

  test('crossfades sample beds across day phases without stopping loops or reopening the gate', () => {
    const bank = new FakeSampleBank(['night', 'town', 'industry', 'water']);
    const { ctx, controller, events, gate } = makeController({ bank });
    controller.start(0);
    const night = controller.update(nightTownWorld(), 0);
    expect(night.levels).toEqual({ night: 1, town: 1, industry: 0, water: 0 });

    const loops = ctx.sources.filter(isSampleLoopLive);
    expect(loops).toHaveLength(4);
    expect(gateEvents(events)).toHaveLength(1);

    // Day on open water, far from the town: night and town fade out while water fades in.
    const water = controller.update(dayWaterWorld(), 2.0);
    expect(water.phase).toBe('day');
    expect(water.levels).toEqual({ night: 0, town: 0, industry: 0, water: 1 });
    const end = 2.0 + AMBIENCE_FADE_SECONDS;
    expect(fadesFor(events, 'night').at(-1)).toMatchObject({ from: 1, to: 0, time: 2.0, endTime: end });
    expect(fadesFor(events, 'town').at(-1)).toMatchObject({ from: 1, to: 0, time: 2.0, endTime: end });
    expect(fadesFor(events, 'water').at(-1)).toMatchObject({ from: 0, to: 1, time: 2.0, endTime: end });
    expect(fadesFor(events, 'industry')).toHaveLength(0);

    // The shared gate stays open and the same four loops never stop.
    expect(gateEvents(events)).toHaveLength(1);
    expect(controller.isAudible()).toBe(true);
    expect(ctx.sources.filter(isSampleLoopLive)).toEqual(loops);
    expect(loops.every((source) => source.stoppedAt === null)).toBe(true);

    const half = 2.0 + AMBIENCE_FADE_SECONDS / 2;
    expect(controller.getLevels(half).night).toBeCloseTo(0.5, 9);
    expect(controller.getLevels(half).town).toBeCloseTo(0.5, 9);
    expect(controller.getLevels(half).water).toBeCloseTo(0.5, 9);
    expect(controller.getLevels(end).water).toBeCloseTo(1, 9);

    // Back to night in the town at t = 5: the reverse crossfade over the same loops.
    const back = controller.update(nightTownWorld(), 5.0);
    expect(back.levels).toEqual({ night: 1, town: 1, industry: 0, water: 0 });
    expect(fadesFor(events, 'water').at(-1)).toMatchObject({ from: 1, to: 0, time: 5.0 });
    expect(fadesFor(events, 'night').at(-1)).toMatchObject({ from: 0, to: 1, time: 5.0 });
    expect(fadesFor(events, 'town').at(-1)).toMatchObject({ from: 0, to: 1, time: 5.0 });
    expect(gateEvents(events)).toHaveLength(1);
    expect(ctx.sources.filter(isSampleLoopLive)).toEqual(loops);
  });

  test('stays on synthesized beds before samples load and swaps each cue when its loop arrives', () => {
    const bank = new FakeSampleBank();
    const { ctx, controller } = makeController({ bank });
    controller.start(0);
    controller.update(fullWorld(), 0);
    expect(CUES.every((cue) => !controller.isSampleBed(cue))).toBe(true);
    expect(ctx.oscillators).toHaveLength(2);
    const noise = ctx.sources.filter((source) => source.buffer === 'noise-buffer');
    expect(noise).toHaveLength(3);
    const synthOscs = [...ctx.oscillators];
    expect(ctx.sources.filter(isSampleLoopLive)).toHaveLength(0);

    // Partial load: night and town loops become ready.
    bank.set('night', makeSample('night'));
    bank.set('town', makeSample('town'));
    ctx.currentTime = 1.0;
    controller.update(fullWorld(), 1.0);
    expect(controller.isSampleBed('night')).toBe(true);
    expect(controller.isSampleBed('town')).toBe(true);
    expect(controller.isSampleBed('industry')).toBe(false);
    expect(controller.isSampleBed('water')).toBe(false);
    expect(noise[0]!.stoppedAt).toBe(1.0);
    expect(noise[1]!.stoppedAt).toBe(1.0);
    expect(noise[2]!.stoppedAt).toBeNull();
    expect(synthOscs.every((osc) => osc.stoppedAt === null)).toBe(true);
    const liveLoops = ctx.sources.filter(isSampleLoopLive);
    expect(liveLoops).toHaveLength(2);
    expect(liveLoops.map((source) => source.buffer)).toEqual([
      bank.peek('night')!.buffer,
      bank.peek('town')!.buffer,
    ]);
    expect(liveLoops.every((source) => source.startedAt === 1.0)).toBe(true);

    // Remaining loops arrive: industry and water swap over too.
    bank.set('industry', makeSample('industry'));
    bank.set('water', makeSample('water'));
    ctx.currentTime = 2.0;
    controller.update(fullWorld(), 2.0);
    expect(CUES.every((cue) => controller.isSampleBed(cue))).toBe(true);
    expect(noise[2]!.stoppedAt).toBe(2.0);
    expect(synthOscs.every((osc) => osc.stoppedAt === 2.0)).toBe(true);
    const finalLoops = ctx.sources.filter(isSampleLoopLive);
    expect(finalLoops).toHaveLength(4);
    expect(finalLoops.map((source) => source.buffer)).toEqual(CUES.map((cue) => bank.peek(cue)!.buffer));
    expect(finalLoops.every((source) => source.startedAt === 1.0 || source.startedAt === 2.0)).toBe(true);

    // Stop only stops the live loops; earlier swapped-out synth sources keep their stop times.
    ctx.currentTime = 3.0;
    controller.stop(3.0);
    const stopAt = 3.0 + AMBIENCE_STOP_FADE_SECONDS;
    expect(finalLoops.every((source) => Math.abs((source.stoppedAt ?? -1) - stopAt) < 1e-9)).toBe(true);
    expect(noise[0]!.stoppedAt).toBe(1.0);
    expect(noise[2]!.stoppedAt).toBe(2.0);
    expect(synthOscs.every((osc) => osc.stoppedAt === 2.0)).toBe(true);
  });

  test('ignores non-loop or unusable sample entries and keeps synth fallback per cue', () => {
    const bank = new FakeSampleBank();
    bank.set('night', makeSample('night', { loop: false }));
    bank.set('town', makeSample('town'));
    bank.set('industry', makeSample('industry', { buffer: null }));
    const { ctx, controller } = makeController({ bank });
    controller.start(0);
    controller.update(fullWorld(), 0);
    expect(controller.isSampleBed('night')).toBe(false);
    expect(controller.isSampleBed('town')).toBe(true);
    expect(controller.isSampleBed('industry')).toBe(false);
    expect(controller.isSampleBed('water')).toBe(false);
    expect(ctx.sources.filter(isSampleLoopLive)).toHaveLength(1);
    expect(ctx.sources.filter((source) => source.buffer === 'noise-buffer' && source.stoppedAt === null)).toHaveLength(2);
    expect(ctx.oscillators).toHaveLength(2);
  });

  test('mute, hidden and pause control sample beds and resume reuses the same loops', () => {
    const bank = new FakeSampleBank(['night', 'town', 'industry', 'water']);
    const ctx = new FakeContext();
    const beds = new AmbienceBeds({
      ctx: ctx as never,
      destination: 'ambience-bus',
      noise: 'noise-buffer',
      sampleBank: bank,
    });
    beds.start(0);
    beds.update(fullWorld(), 0);
    for (const cue of CUES) expect(beds.isSampleBed(cue)).toBe(true);
    expect(beds.isAudible()).toBe(true);
    expect(beds.getGateTarget()).toBe(1);

    const loops = ctx.sources.filter(isSampleLoopLive);
    expect(loops).toHaveLength(4);

    // Mute closes the gate without stopping the loops.
    ctx.currentTime = 1.0;
    beds.setMuted(true);
    expect(beds.isMuted()).toBe(true);
    expect(beds.isAudible()).toBe(false);
    expect(beds.getGateTarget()).toBe(0);
    expect(loops.every((source) => source.stoppedAt === null)).toBe(true);
    beds.setMuted(false);
    expect(beds.isAudible()).toBe(true);
    expect(beds.getGateTarget()).toBe(1);

    // Hidden tab does the same.
    beds.setHidden(true);
    expect(beds.getGateTarget()).toBe(0);
    expect(loops.every((source) => source.stoppedAt === null)).toBe(true);
    beds.setHidden(false);
    expect(beds.getGateTarget()).toBe(1);

    // Pause stops the beds; resume builds fresh sample loops from the shared bank.
    ctx.currentTime = 3.0;
    beds.setPaused(true, 3.0);
    expect(beds.isPaused()).toBe(true);
    expect(beds.isRunning()).toBe(false);
    expect(beds.getCues().isSampleBed('night')).toBe(false);
    const pauseStop = 3.0 + AMBIENCE_STOP_FADE_SECONDS;
    expect(loops.every((source) => Math.abs((source.stoppedAt ?? -1) - pauseStop) < 1e-9)).toBe(true);

    ctx.currentTime = 4.0;
    beds.setPaused(false, 4.0);
    expect(beds.isPaused()).toBe(false);
    expect(beds.isRunning()).toBe(true);
    expect(beds.getGateTarget()).toBe(1);
    for (const cue of CUES) expect(beds.isSampleBed(cue)).toBe(true);
    const resumed = ctx.sources.filter(isSampleLoopLive);
    expect(resumed).toHaveLength(4);
    expect(resumed.map((source) => source.buffer)).toEqual(CUES.map((cue) => bank.peek(cue)!.buffer));
    expect(resumed.every((source) => source.startedAt === 4.0)).toBe(true);

    ctx.currentTime = 5.0;
    beds.stop(5.0);
    expect(beds.isRunning()).toBe(false);
    expect(beds.getCues().isSampleBed('night')).toBe(false);
  });

  test('sample beds keep phase logic and rare ambient one-shots working', () => {
    const bank = new FakeSampleBank(['night', 'town', 'industry', 'water']);
    const { ctx, controller, events } = makeController({ bank });
    const world = eventWorld();
    controller.start(0);
    controller.update(world, 0);
    for (const cue of CUES) expect(controller.isSampleBed(cue)).toBe(true);
    const loops = ctx.sources.filter(isSampleLoopLive);
    expect(loops).toHaveLength(4);
    expect(ctx.oscillators).toHaveLength(0);

    const due = controller.getNextAmbientEventAt();
    expect(due).toBeGreaterThan(10);
    ctx.currentTime = due;
    controller.update(world, due);
    const fired = events.filter(
      (event): event is Extract<AmbienceEvent, { type: 'event' }> => event.type === 'event',
    );
    expect(fired.length).toBeGreaterThanOrEqual(1);
    expect(controller.getActiveAmbientEventVoices()).toBeGreaterThan(0);
    expect(ctx.sources.filter(isSampleLoopLive)).toEqual(loops);

    const after = fired[0]!.time + fired[0]!.duration + 1;
    ctx.currentTime = after;
    controller.update(world, after);
    expect(controller.getActiveAmbientEventVoices()).toBe(0);
    expect(ctx.sources.filter(isSampleLoopLive)).toEqual(loops);
    expect(ctx.oscillators).toHaveLength(0);

    // The one-shot kept the existing smooth gate fade in place (no extra gate events).
    expect(gateEvents(events)).toHaveLength(1);
    expect(AMBIENCE_GATE_FADE_SECONDS).toBeGreaterThan(0);
  });
});
