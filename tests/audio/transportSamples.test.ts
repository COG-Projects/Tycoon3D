import { afterEach, describe, expect, test } from 'bun:test';
import type {
  AudioEngine as AudioEngineType,
  TruckEngineLoopState,
} from '../../src/audio/audioEngine';
import { Director } from '../../src/audio/director';
import type { MusicEngine } from '../../src/audio/music';
import { listenerFromPose } from '../../src/audio/positional';
import { registerPositionalCamera } from '../../src/audio/positionalMix';
import {
  SAMPLE_CUE_TRIM,
  type DecodedSample,
  type SampleBank,
} from '../../src/audio/sampleBank';
import type { SoundName, SoundPlayOptions } from '../../src/audio/synth';
import {
  cueForTransportCue,
  toTransportCuePlay,
  toTransportLoopPlay,
  TransportVoiceBank,
  type EngineLoopVoice,
  type TransportCueId,
  type TransportCuePlay,
  type TransportLoopPlay,
} from '../../src/audio/transportVoices';
import { tileCenterX, tileCenterZ } from '../../src/render/coords';
import type { Simulation } from '../../src/sim/simulation';

// Other audio tests mock audioEngine/installAudio in the same Bun process. Load
// the real modules through query URLs so this file runs them in any order.
const audioEngineModule = (await import(
  '../../src/audio/audioEngine.ts?aud043=real'
)) as typeof import('../../src/audio/audioEngine');
const installAudioModule = (await import(
  '../../src/audio/installAudio.ts?aud043=real'
)) as typeof import('../../src/audio/installAudio');
const { AudioEngine, TRUCK_ENGINE_SAMPLE_KEYS, truckEngineSampleRate } = audioEngineModule;
const { createTransportAudioHost } = installAudioModule;
type TransportAudioHost = ReturnType<typeof installAudioModule.createTransportAudioHost>;

// --- Fake Web Audio graph ---------------------------------------------------

class FakeParam {
  value = 0;
  events: Array<{ kind: string; value: number; time?: number; constant?: number }> = [];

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
  setTargetAtTime(value: number, time: number, constant: number): this {
    this.value = value;
    this.events.push({ kind: 'target', value, time, constant });
    return this;
  }
  cancelScheduledValues(): this {
    return this;
  }
  cancelAndHoldAtTime(): this {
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
  type = 'lowpass';
  frequency = new FakeParam();
  Q = new FakeParam();
  gain = new FakeParam();
}

class FakePanner extends FakeNode {
  pan = new FakeParam();
}

class FakeConvolver extends FakeNode {
  buffer: unknown = null;
}

class FakeCompressor extends FakeNode {
  threshold = new FakeParam();
  knee = new FakeParam();
  ratio = new FakeParam();
  attack = new FakeParam();
  release = new FakeParam();
}

class FakeTimed extends FakeNode {
  startedAt: number | null = null;
  stoppedAt: number | null = null;

  start(when: number, _offset?: number): void {
    this.startedAt = when;
  }

  stop(when: number): void {
    this.stoppedAt = when;
  }
}

class FakeOsc extends FakeTimed {
  type = 'sine';
  frequency = new FakeParam();
  detune = new FakeParam();
}

class FakeSource extends FakeTimed {
  buffer: unknown = null;
  loop = false;
  playbackRate = new FakeParam();
}

class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  currentTime = 0;
  sampleRate = 48000;
  state: 'running' | 'suspended' = 'running';
  destination = new FakeNode();
  gains: FakeGain[] = [];
  filters: FakeFilter[] = [];
  panners: FakePanner[] = [];
  oscillators: FakeOsc[] = [];
  sources: FakeSource[] = [];
  compressors: FakeCompressor[] = [];

  constructor() {
    FakeAudioContext.last = this;
  }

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

  createConvolver(): FakeConvolver {
    return new FakeConvolver();
  }

  createDynamicsCompressor(): FakeCompressor {
    const node = new FakeCompressor();
    this.compressors.push(node);
    return node;
  }

  createBuffer(
    channels: number,
    length: number,
    _sampleRate?: number,
  ): { getChannelData(channel: number): Float32Array } {
    const data = Array.from({ length: Math.max(1, channels) }, () => new Float32Array(Math.max(1, length)));
    return { getChannelData: (channel: number) => data[channel] ?? data[0] };
  }

  resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }

  suspend(): Promise<void> {
    this.state = 'suspended';
    return Promise.resolve();
  }
}

// --- Fake sample bank -------------------------------------------------------

class FakeSampleBank {
  private readonly samples = new Map<string, DecodedSample>();

  add(key: string, options: { loop?: boolean; gain?: number; duration?: number } = {}): DecodedSample {
    const loop = options.loop === true;
    const duration = options.duration ?? (loop ? 3 : 0.8);
    const buffer = {
      duration,
      length: Math.round(duration * 48000),
      sampleRate: 48000,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(1),
    } as unknown as AudioBuffer;
    const sample: DecodedSample = {
      key,
      variant: 0,
      file: `${key}-1.wav`,
      buffer,
      duration,
      gain: options.gain ?? 0.8,
      loop,
    };
    this.samples.set(key, sample);
    return sample;
  }

  remove(key: string): void {
    this.samples.delete(key);
  }

  load(_ctx: BaseAudioContext): Promise<void> {
    return Promise.resolve();
  }

  has(key: string): boolean {
    return this.samples.has(key);
  }

  get(key: string): DecodedSample | null {
    return this.samples.get(key) ?? null;
  }

  peek(key: string): DecodedSample | null {
    return this.samples.get(key) ?? null;
  }

  variants(key: string): readonly DecodedSample[] {
    const sample = this.samples.get(key);
    return sample ? [sample] : [];
  }

  keys(): string[] {
    return [...this.samples.keys()];
  }

  sampleCount(): number {
    return this.samples.size;
  }

  isSettled(): boolean {
    return true;
  }

  isLoaded(): boolean {
    return this.samples.size > 0;
  }

  isFailed(): boolean {
    return false;
  }
}

const TRANSPORT_CUES: readonly TransportCueId[] = [
  'train-horn',
  'train-bell',
  'train-clank',
  'ship-horn',
  'ship-bell',
  'ship-clank',
  'aircraft-prop-buzz',
  'aircraft-jet-whoosh',
  'aircraft-chime',
  'aircraft-warning',
];

const TRANSPORT_LOOPS = [
  'train-clack',
  'ship-low-engine',
  'aircraft-prop',
  'aircraft-jet',
] as const;

function makeBank(
  options: { truck?: boolean; transportLoops?: boolean; cues?: boolean } = {},
): FakeSampleBank {
  const bank = new FakeSampleBank();
  if (options.truck !== false) {
    bank.add(TRUCK_ENGINE_SAMPLE_KEYS.idle, { loop: true, gain: 0.7, duration: 3 });
    bank.add(TRUCK_ENGINE_SAMPLE_KEYS.loaded, { loop: true, gain: 0.75, duration: 3 });
  }
  if (options.transportLoops !== false) {
    for (const key of TRANSPORT_LOOPS) bank.add(key, { loop: true, gain: 0.75, duration: 3 });
  }
  if (options.cues !== false) {
    for (const cue of TRANSPORT_CUES) bank.add(cue, { loop: false, gain: 0.85, duration: 0.9 });
  }
  return bank;
}

const originalWindow = (globalThis as { window?: unknown }).window;

function useFakeAudio(): void {
  (globalThis as { window?: unknown }).window = { AudioContext: FakeAudioContext };
}

afterEach(() => {
  if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else (globalThis as { window?: unknown }).window = originalWindow;
  FakeAudioContext.last = null;
});

function lastTarget(param: FakeParam): number {
  const target = [...param.events].reverse().find((event) => event.kind === 'target');
  return target ? target.value : param.value;
}

function loopingSources(ctx: FakeAudioContext): FakeSource[] {
  return ctx.sources.filter((source) => source.loop);
}

function cuePlay(
  cueId: TransportCueId,
  pan: number,
  gain: number,
  durationSeconds = 0.9,
): TransportCuePlay {
  const def = cueForTransportCue('train', 'depart');
  return {
    cueId,
    family: 'train',
    kind: 'depart',
    vehicleId: 1,
    freqs: def?.freqs ?? [300, 360, 420],
    gain,
    pan,
    startTime: 0,
    endTime: durationSeconds,
    durationSeconds,
    key: `test:${cueId}`,
  };
}

function loopPlay(
  vehicleId: number,
  loopId: TransportLoopPlay['loopId'],
  family: TransportLoopPlay['family'],
  gain = 0.4,
  pan = 0,
): TransportLoopPlay {
  return { vehicleId, loopId, family, gain, pan, rate: 1, moving: true };
}

// --- Truck engine sample loop ------------------------------------------------

describe('AUD-043 truck engine sample loop', () => {
  test('starts idle and loaded sample loops, crossfades with load, and follows speed', async () => {
    useFakeAudio();
    const bank = makeBank();
    const engine = new AudioEngine({
      sampleBank: bank as unknown as SampleBank,
      random: () => 0.5,
    });
    engine.unlock();
    const ctx = FakeAudioContext.last;
    if (!ctx) throw new Error('FakeAudioContext was not created');
    ctx.currentTime = 5;
    await Promise.resolve();

    engine.setEngine(true, false, 0.25, 0.2);
    const loops = loopingSources(ctx);
    expect(loops).toHaveLength(2);
    expect(loops.map((source) => source.buffer)).toEqual([
      bank.get(TRUCK_ENGINE_SAMPLE_KEYS.idle)!.buffer,
      bank.get(TRUCK_ENGINE_SAMPLE_KEYS.loaded)!.buffer,
    ]);
    expect(loops.every((source) => source.loop)).toBe(true);
    expect(loops.every((source) => source.startedAt === 5)).toBe(true);

    let state: TruckEngineLoopState = engine.getEngineLoopState();
    expect(state.mode).toBe('sample');
    expect(state.sampleReady).toBe(true);
    expect(state.loopActive).toBe(true);
    expect(state.rate).toBeCloseTo(truckEngineSampleRate(0.25), 9);
    expect(state.oscillatorGain).toBe(0);
    expect(state.idleGain).toBeGreaterThan(0);
    expect(state.loadedGain).toBeGreaterThan(0);
    expect(state.idleGain).toBeGreaterThan(state.loadedGain);

    const idleGain = loops[0].destinations[0] as FakeGain;
    const loadedGain = loops[1].destinations[0] as FakeGain;
    const masterGain = idleGain.destinations[0] as FakeGain;
    expect(loadedGain.destinations[0]).toBe(masterGain);
    expect(masterGain.destinations[0]).toBe(
      (engine as unknown as { sfxBusNode: unknown }).sfxBusNode,
    );
    expect(lastTarget(idleGain.gain)).toBeCloseTo(state.idleGain, 9);
    expect(lastTarget(loadedGain.gain)).toBeCloseTo(state.loadedGain, 9);

    // Higher speed raises the sample playback rate on both loops.
    ctx.currentTime = 6;
    engine.setEngine(true, false, 1, 0.2);
    const fast = engine.getEngineLoopState();
    expect(fast.rate).toBeGreaterThan(state.rate);
    expect(fast.rate).toBeCloseTo(truckEngineSampleRate(1), 9);
    expect(lastTarget(loops[0].playbackRate)).toBeCloseTo(fast.rate, 9);
    expect(lastTarget(loops[1].playbackRate)).toBeCloseTo(fast.rate, 9);

    // More load moves the crossfade from the idle sample to the loaded sample.
    engine.setEngine(true, false, 1, 0.8);
    const heavy = engine.getEngineLoopState();
    expect(heavy.loadedGain).toBeGreaterThan(heavy.idleGain);
    expect(lastTarget(idleGain.gain)).toBeCloseTo(heavy.idleGain, 9);
    expect(lastTarget(loadedGain.gain)).toBeCloseTo(heavy.loadedGain, 9);

    const desk = (engine as unknown as { desk: { getTargets(): { master: number; sfx: number } } }).desk;

    // Stop/pause fades the sample loops out and schedules a stop.
    const stopAt = ctx.currentTime;
    engine.setEngine(false, true, 0, 0.8);
    expect(engine.getEngineLoopState().loopActive).toBe(false);
    expect(loops.every((source) => source.stoppedAt !== null)).toBe(true);
    expect(loops[0].stoppedAt).toBeGreaterThan(stopAt);

    // Resume starts fresh sample voices at the new clock time.
    ctx.currentTime = 7;
    engine.setEngine(true, false, 0.5, 0.5);
    const resumed = loopingSources(ctx).filter((source) => source.startedAt === 7);
    expect(resumed).toHaveLength(2);
    expect(engine.getEngineLoopState().loopActive).toBe(true);

    // Mute closes the mixer master gate and fades the loops out.
    engine.setMuted(true);
    expect(engine.getEngineLoopState().loopActive).toBe(false);
    expect(engine.getEngineLoopState().oscillatorGain).toBe(0);
    expect(desk.getTargets().master).toBe(0);
    expect(loopingSources(ctx).every((source) => source.stoppedAt !== null)).toBe(true);

    // Unmute opens the gate and restarts the loop; effects volume still acts on the SFX bus.
    ctx.currentTime = 8;
    engine.setMuted(false);
    expect(desk.getTargets().master).toBe(1);
    engine.setSfxVolume(0.5);
    expect(desk.getTargets().sfx).toBeCloseTo(0.5, 9);
    expect(engine.getEngineLoopState().loopActive).toBe(true);
    expect(loopingSources(ctx).filter((source) => source.startedAt === 8)).toHaveLength(2);

    // Hidden tab suspends the context and fades the loops; showing it restarts them.
    ctx.currentTime = 9;
    engine.setHidden(true);
    expect(engine.isHidden()).toBe(true);
    expect(engine.getEngineLoopState().loopActive).toBe(false);
    expect(loopingSources(ctx).every((source) => source.stoppedAt !== null)).toBe(true);

    ctx.currentTime = 10;
    engine.setHidden(false);
    await Promise.resolve();
    expect(engine.isHidden()).toBe(false);
    expect(ctx.state).toBe('running');
    expect(engine.getEngineLoopState().loopActive).toBe(true);
    expect(loopingSources(ctx).filter((source) => source.startedAt === 10)).toHaveLength(2);
  });

  test('keeps the legacy oscillator loop as fallback when the sample pair is unavailable', () => {
    useFakeAudio();
    const bank = makeBank({ truck: false });
    const engine = new AudioEngine({
      sampleBank: bank as unknown as SampleBank,
      random: () => 0.5,
    });
    engine.unlock();
    const ctx = FakeAudioContext.last;
    if (!ctx) throw new Error('FakeAudioContext was not created');

    engine.setEngine(true, true);
    const state = engine.getEngineLoopState();
    expect(state.mode).toBe('synth');
    expect(state.sampleReady).toBe(false);
    expect(state.loopActive).toBe(false);
    expect(state.oscillatorGain).toBeGreaterThan(0);
    expect(ctx.sources).toHaveLength(0);
    // The three legacy oscillators still exist and are running.
    expect(ctx.oscillators.filter((osc) => osc.stoppedAt === null).length).toBeGreaterThanOrEqual(3);

    engine.setEngine(false, false);
    expect(engine.getEngineLoopState().oscillatorGain).toBe(0);
  });
});

// --- Transport host cues and loops ------------------------------------------

describe('AUD-043 transport sample cues and loop voices', () => {
  test('plays generated one-shot cue samples with pan and gain, then falls back to oscillators', () => {
    const ctx = new FakeAudioContext();
    ctx.currentTime = 2;
    const destination = new FakeNode();
    const bank = makeBank();
    const host = createTransportAudioHost(
      ctx as unknown as AudioContext,
      destination as unknown as AudioNode,
      bank as unknown as SampleBank,
    );

    for (const cueId of TRANSPORT_CUES) {
      const beforeSources = ctx.sources.length;
      const beforeOsc = ctx.oscillators.length;
      host.playCue(cuePlay(cueId, 0.45, 0.5));
      expect(ctx.sources.length).toBe(beforeSources + 1);
      expect(ctx.oscillators.length).toBe(beforeOsc);
      const source = ctx.sources.at(-1)!;
      expect(source.loop).toBe(false);
      expect(source.buffer).toBe(bank.get(cueId)!.buffer);
      expect(source.startedAt).toBe(2);
      expect(source.stoppedAt).toBeCloseTo(2 + 0.9 + 0.02, 9);
      const gain = source.destinations[0] as FakeGain;
      const ramp = gain.gain.events.find((event) => event.kind === 'linear');
      expect(ramp?.value).toBeCloseTo(0.5 * bank.get(cueId)!.gain * SAMPLE_CUE_TRIM, 9);
      const panner = gain.destinations[0] as FakePanner;
      expect(panner.pan.value).toBeCloseTo(0.45, 9);
      expect(panner.destinations[0]).toBe(destination);
    }
    expect(host.getDebugState().sampleCuesPlayed).toBe(TRANSPORT_CUES.length);

    // A cue whose sample is missing uses the old oscillator fallback.
    bank.remove('ship-horn');
    const beforeSources = ctx.sources.length;
    const beforeOsc = ctx.oscillators.length;
    host.playCue(cuePlay('ship-horn', -0.5, 0.4));
    expect(ctx.sources.length).toBe(beforeSources);
    expect(ctx.oscillators.length).toBe(beforeOsc + 3);
    expect(host.getDebugState().fallbackCuesPlayed).toBe(1);
    expect(ctx.panners.at(-1)?.pan.value).toBeCloseTo(-0.5, 9);
    expect(ctx.panners.at(-1)?.destinations[0]).toBe(destination);
  });

  test('loops transport samples with pan/gain updates, fades out, and keeps the 8 voice cap', () => {
    const ctx = new FakeAudioContext();
    ctx.currentTime = 0;
    const destination = new FakeNode();
    const bank = makeBank();
    const host = createTransportAudioHost(
      ctx as unknown as AudioContext,
      destination as unknown as AudioNode,
      bank as unknown as SampleBank,
    );

    host.setLoops([
      loopPlay(1, 'train-clack', 'train', 0.4, 0.5),
      loopPlay(2, 'aircraft-prop', 'aircraft', 0.2, -0.3),
    ]);
    expect(loopingSources(ctx)).toHaveLength(2);
    expect(host.getDebugState().activeLoops).toBe(2);
    expect(new Set(host.getDebugState().loopIds)).toEqual(new Set(['train-clack', 'aircraft-prop']));

    const train = ctx.sources.find(
      (source) => source.buffer === bank.get('train-clack')!.buffer,
    )!;
    const plane = ctx.sources.find(
      (source) => source.buffer === bank.get('aircraft-prop')!.buffer,
    )!;
    expect(train.loop).toBe(true);
    expect(train.startedAt).toBe(0);
    const trainGain = train.destinations[0] as FakeGain;
    const trainPanner = trainGain.destinations[0] as FakePanner;
    expect(trainPanner.destinations[0]).toBe(destination);
    expect(trainPanner.pan.value).toBeCloseTo(0.5, 9);
    expect(lastTarget(trainGain.gain)).toBeCloseTo(0.4 * 0.75 * SAMPLE_CUE_TRIM, 9);
    expect(lastTarget((plane.destinations[0] as FakeGain).gain)).toBeCloseTo(
      0.2 * 0.75 * SAMPLE_CUE_TRIM,
      9,
    );

    // Updating pan and gain reuses the same voice instead of restarting it.
    ctx.currentTime = 1;
    host.setLoops([
      loopPlay(1, 'train-clack', 'train', 0.15, -0.2),
      loopPlay(2, 'aircraft-prop', 'aircraft', 0.2, -0.3),
    ]);
    expect(ctx.sources.length).toBe(2);
    expect(train.startedAt).toBe(0);
    expect(trainPanner.pan.value).toBeCloseTo(-0.2, 9);
    expect(lastTarget(trainGain.gain)).toBeCloseTo(0.15 * 0.75 * SAMPLE_CUE_TRIM, 9);

    // A stopped vehicle fades out and its source is scheduled to stop.
    host.setLoops([loopPlay(2, 'aircraft-prop', 'aircraft', 0.2, -0.3)]);
    expect(host.getDebugState().activeLoops).toBe(1);
    expect(train.stoppedAt).not.toBeNull();
    expect(train.stoppedAt!).toBeGreaterThan(1);
    expect(lastTarget(trainGain.gain)).toBe(0);

    // An empty loop set pauses/stops the remaining voice.
    host.setLoops([]);
    expect(host.getDebugState().activeLoops).toBe(0);
    expect(plane.stoppedAt).not.toBeNull();
    expect(lastTarget((plane.destinations[0] as FakeGain).gain)).toBe(0);

    // 100 moving vehicles stay capped at the existing 8 engine loop voices.
    const bigCtx = new FakeAudioContext();
    bigCtx.currentTime = 0;
    const bigBank = makeBank();
    const bigHost = createTransportAudioHost(
      bigCtx as unknown as AudioContext,
      destination as unknown as AudioNode,
      bigBank as unknown as SampleBank,
    );
    const many: TransportLoopPlay[] = [];
    for (let i = 0; i < 100; i += 1) {
      const loopId = TRANSPORT_LOOPS[i % TRANSPORT_LOOPS.length]!;
      const family = loopId === 'aircraft-prop' || loopId === 'aircraft-jet'
        ? 'aircraft'
        : loopId === 'ship-low-engine'
          ? 'ship'
          : 'train';
      many.push(loopPlay(i + 1, loopId, family, 0.3, (i % 5) - 2));
    }
    bigHost.setLoops(many);
    expect(loopingSources(bigCtx)).toHaveLength(8);
    expect(bigHost.getDebugState().activeLoops).toBe(8);
    expect(loopingSources(bigCtx).every((source) => source.loop)).toBe(true);

    // A missing loop sample is skipped silently instead of throwing.
    const missingCtx = new FakeAudioContext();
    const missingBank = makeBank();
    missingBank.remove('ship-low-engine');
    const missingHost = createTransportAudioHost(
      missingCtx as unknown as AudioContext,
      destination as unknown as AudioNode,
      missingBank as unknown as SampleBank,
    );
    missingHost.setLoops([loopPlay(9, 'ship-low-engine', 'ship')]);
    expect(loopingSources(missingCtx)).toHaveLength(0);
    expect(missingHost.getDebugState().activeLoops).toBe(0);

    // A missing sample does not consume a cap slot: the next 8 playable loops start.
    missingHost.setLoops([
      loopPlay(9, 'ship-low-engine', 'ship'),
      ...Array.from({ length: 8 }, (_, i) => loopPlay(20 + i, 'train-clack', 'train')),
    ]);
    expect(missingHost.getDebugState().activeLoops).toBe(8);
    expect(loopingSources(missingCtx)).toHaveLength(8);
  });

  test('loop play payload clamps pan and gain and preserves the sample key', () => {
    const voice: EngineLoopVoice = {
      vehicleId: 7,
      moving: true,
      gain: 0.5,
      profile: {
        kind: 'ship-low-engine',
        family: 'ship',
        vehicleClass: 'cargo',
        baseHz: 48,
        harmonics: [1, 2],
        rateHz: 2.8,
        noiseLevel: 0.25,
        gain: 0.5,
      },
    };
    const play = toTransportLoopPlay(voice, { pan: 5, gain: -2 });
    expect(play.loopId).toBe('ship-low-engine');
    expect(play.family).toBe('ship');
    expect(play.pan).toBe(1);
    expect(play.gain).toBe(0);
    expect(play.rate).toBe(1);
    expect(Object.isFrozen(play)).toBe(true);

    const normal = toTransportLoopPlay(voice, { pan: -0.4, gain: 0.5 });
    expect(normal.pan).toBe(-0.4);
    expect(normal.gain).toBeCloseTo(0.25, 9);
  });
});

// --- Director live wiring ----------------------------------------------------

function transportVehicle(
  id: number,
  transport: 'train' | 'boat' | 'plane',
  typeId: string,
  status: string,
  x: number,
  y: number,
): Record<string, unknown> {
  return {
    id,
    name: `${transport} ${id}`,
    transport,
    typeId,
    units: [],
    routeId: null,
    groupId: null,
    tile: { x, y },
    lastDir: 1,
    currentOrder: -1,
    path: [],
    pathIndex: 0,
    progress: 0,
    status,
    dwellTicks: 0,
    dwellReason: null,
    alert: null,
    tripDistance: 0,
    tripTicks: 0,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
  };
}

function makeDirectorFixture(vehicles: Array<Record<string, unknown>>): {
  sim: Simulation;
  engineCalls: Array<[boolean, boolean, number, number]>;
  gate: { muted: boolean; hidden: boolean };
  music: MusicEngine;
} {
  const size = 64;
  const state: Record<string, unknown> = {
    day: 0,
    tickInDay: 0,
    roads: new Uint8Array(size * size),
    depots: [],
    stations: [],
    routes: [],
    truck: null,
    vehicles,
    mapSize: size,
    heights: new Array(size * size).fill(1),
  };
  const sim = {
    state,
    roadVersion: 0,
    structureVersion: 0,
    getTruckProfit: () => ({ paidBack: false }),
  } as unknown as Simulation;
  const engineCalls: Array<[boolean, boolean, number, number]> = [];
  const gate = { muted: false, hidden: false };
  const engine = {
    play: (_name: SoundName, _opts?: SoundPlayOptions) => {},
    setEngine: (active: boolean, loaded: boolean, speed = 1, load = 0) => {
      engineCalls.push([active, loaded, speed, load]);
    },
    isMuted: () => gate.muted,
    isHidden: () => gate.hidden,
  };
  const music = {
    setState: () => {},
    setPaused: () => {},
    playStinger: () => {},
  } as unknown as MusicEngine;
  return { sim, engineCalls, gate, music };
}

describe('AUD-043 director transport loop wiring', () => {
  test('100 vehicles cap at 8 loops with camera pan/gain, and pause/mute/hidden/reset fade them out', () => {
    const vehicles: Array<Record<string, unknown>> = [
      transportVehicle(1, 'train', 'diesel', 'driving', 36, 32), // east of listener
      transportVehicle(2, 'train', 'diesel', 'driving', 28, 32), // west of listener
      transportVehicle(3, 'boat', 'cargo', 'sailing', 32, 36),
      transportVehicle(4, 'plane', 'prop', 'flying', 32, 28),
      transportVehicle(5, 'plane', 'jet', 'flying', 34, 34),
      transportVehicle(6, 'train', 'steam', 'driving', 30, 34),
      transportVehicle(7, 'boat', 'tug', 'sailing', 34, 30),
      transportVehicle(8, 'train', 'diesel', 'driving', 60, 52), // far east; lower gain
    ];
    for (let i = 9; i <= 100; i += 1) {
      vehicles.push(transportVehicle(i, 'train', 'diesel', 'driving', 32 + (i % 3), 32));
    }

    const { sim, gate, music } = makeDirectorFixture(vehicles);
    const ctx = new FakeAudioContext();
    ctx.currentTime = 0;
    const destination = new FakeNode();
    const bank = makeBank({ cues: false });
    const host: TransportAudioHost = createTransportAudioHost(
      ctx as unknown as AudioContext,
      destination as unknown as AudioNode,
      bank as unknown as SampleBank,
    );
    const engine = {
      play: (_name: SoundName, _opts?: SoundPlayOptions) => {},
      setEngine: () => {},
      isMuted: () => gate.muted,
      isHidden: () => gate.hidden,
    };
    const director = new Director(
      sim,
      engine as unknown as AudioEngineType,
      music as unknown as MusicEngine,
    );
    director.setTransportHost(host);
    const listener = listenerFromPose(
      tileCenterX(32, 64),
      0,
      tileCenterZ(32, 64),
      0,
    );
    const unregister = registerPositionalCamera(() => listener);
    try {
      director.update(false);
      const voiceState = director.getTransportVoiceState();
      expect(voiceState.loops).toHaveLength(8);
      expect(voiceState.loopPlays).toHaveLength(8);
      expect(loopingSources(ctx)).toHaveLength(8);
      expect(host.getDebugState().activeLoops).toBe(8);
      expect(new Set(host.getDebugState().loopIds).size).toBeGreaterThanOrEqual(3);

      // Camera listener pan sign and distance-scaled gain reach the loop payloads.
      const east = voiceState.loopPlays.find((play) => play.vehicleId === 1)!;
      const west = voiceState.loopPlays.find((play) => play.vehicleId === 2)!;
      const far = voiceState.loopPlays.find((play) => play.vehicleId === 8)!;
      expect(east.pan).toBeGreaterThan(0.2);
      expect(west.pan).toBeLessThan(-0.2);
      expect(east.gain).toBeGreaterThan(0);
      expect(far.gain).toBeGreaterThan(0);
      expect(far.gain).toBeLessThan(east.gain);
      expect(ctx.panners.some((panner) => panner.pan.value > 0.2)).toBe(true);
      expect(ctx.panners.some((panner) => panner.pan.value < -0.2)).toBe(true);

      // Pause empties the loop set and fades the sample voices out.
      const firstGen = loopingSources(ctx);
      director.update(true);
      expect(director.getTransportVoiceState().loops).toEqual([]);
      expect(host.getDebugState().activeLoops).toBe(0);
      expect(firstGen.every((source) => source.stoppedAt !== null)).toBe(true);

      // Resume starts a fresh bounded loop set.
      director.update(false);
      expect(host.getDebugState().activeLoops).toBe(8);
      expect(loopingSources(ctx).filter((source) => source.stoppedAt === null)).toHaveLength(8);

      // Hidden and muted gates stop loops too; clearing them brings loops back.
      gate.hidden = true;
      director.update(false);
      expect(host.getDebugState().activeLoops).toBe(0);
      expect(loopingSources(ctx).filter((source) => source.stoppedAt === null)).toHaveLength(0);
      gate.hidden = false;
      director.update(false);
      expect(host.getDebugState().activeLoops).toBe(8);

      gate.muted = true;
      director.update(false);
      expect(host.getDebugState().activeLoops).toBe(0);
      expect(loopingSources(ctx).filter((source) => source.stoppedAt === null)).toHaveLength(0);
      gate.muted = false;
      director.update(false);
      expect(host.getDebugState().activeLoops).toBe(8);

      // Load reset drops the loop bank and fades active sample voices out.
      director.handleLoaded();
      expect(director.getTransportVoiceState().loops).toEqual([]);
      expect(director.getTransportVoiceState().loopPlays).toEqual([]);
      expect(director.getTransportVoiceState().plays).toEqual([]);
      expect(host.getDebugState().activeLoops).toBe(0);
      expect(loopingSources(ctx).every((source) => source.stoppedAt !== null)).toBe(true);
    } finally {
      unregister();
      director.setTransportHost(null);
    }
  });

  test('a transport vehicle that stops fades out of the loop set and loop voices', () => {
    const train = transportVehicle(1, 'train', 'diesel', 'driving', 36, 32);
    const { sim, gate, music } = makeDirectorFixture([train]);
    const ctx = new FakeAudioContext();
    ctx.currentTime = 0;
    const destination = new FakeNode();
    const bank = makeBank({ cues: false });
    const host: TransportAudioHost = createTransportAudioHost(
      ctx as unknown as AudioContext,
      destination as unknown as AudioNode,
      bank as unknown as SampleBank,
    );
    const engine = {
      play: () => {},
      setEngine: () => {},
      isMuted: () => gate.muted,
      isHidden: () => gate.hidden,
    };
    const director = new Director(
      sim,
      engine as unknown as AudioEngineType,
      music as unknown as MusicEngine,
    );
    director.setTransportHost(host);
    const listener = listenerFromPose(
      tileCenterX(32, 64),
      0,
      tileCenterZ(32, 64),
      0,
    );
    const unregister = registerPositionalCamera(() => listener);
    try {
      director.update(false);
      expect(director.getTransportVoiceState().loops).toHaveLength(1);
      expect(director.getTransportVoiceState().loopPlays).toHaveLength(1);
      expect(host.getDebugState().activeLoops).toBe(1);
      const firstSource = loopingSources(ctx)[0]!;
      expect(firstSource.stoppedAt).toBeNull();

      // The train stops: its idle voice is no longer played and the sample fades away.
      train.status = 'dwelling';
      ctx.currentTime = 1;
      director.update(false);
      const stoppedLoops = director.getTransportVoiceState().loops;
      expect(stoppedLoops).toHaveLength(1);
      expect(stoppedLoops[0]!.moving).toBe(false);
      expect(director.getTransportVoiceState().loopPlays).toEqual([]);
      expect(host.getDebugState().activeLoops).toBe(0);
      expect(firstSource.stoppedAt).not.toBeNull();
      expect(firstSource.stoppedAt!).toBeGreaterThan(1);
      expect(loopingSources(ctx).filter((source) => source.stoppedAt === null)).toHaveLength(0);
    } finally {
      unregister();
      director.setTransportHost(null);
    }
  });

  test('director passes truck speed and load to the engine loop while keeping legacy fakes compatible', () => {
    const vehicles: Array<Record<string, unknown>> = [];
    const { sim, engineCalls, gate, music } = makeDirectorFixture(vehicles);
    (sim.state as unknown as { truck: Record<string, unknown> }).truck = {
      id: 1,
      name: 'Truck 1',
      typeId: 'small_truck',
      tile: { x: 32, y: 32 },
      lastDir: { dx: 1, dy: 0 },
      orders: [{ id: 1, stopId: 1, tile: { x: 32, y: 32 }, load: 'load', status: 'active', ghostTicks: 0 }],
      currentOrder: 0,
      path: [],
      pathIndex: 0,
      progress: 0,
      status: 'driving',
      dwellTicks: 0,
      dwellReason: null,
      cargo: { typeId: 'grain', amount: 5 },
      tripDistance: 0,
      tripTicks: 0,
      alert: null,
      ticksActive: 0,
      trips: 0,
      incomeTotal: 0,
      runningCostTotal: 0,
    };
    const engine = {
      play: () => {},
      setEngine: (active: boolean, loaded: boolean, speed = 1, load = 0) => {
        engineCalls.push([active, loaded, speed, load]);
      },
      isMuted: () => gate.muted,
      isHidden: () => gate.hidden,
    };
    const director = new Director(
      sim,
      engine as unknown as AudioEngineType,
      music as unknown as MusicEngine,
    );
    director.update(false);
    const call = engineCalls.at(-1)!;
    expect(call[0]).toBe(true);
    expect(call[1]).toBe(true);
    expect(call[2]).toBeGreaterThan(0);
    expect(call[2]).toBeLessThanOrEqual(1);
    expect(call[3]).toBeCloseTo(0.5, 9);
    expect(director.getTransportVoiceState().loops).toEqual([]);
  });

  test('voice bank still caps 100 mixed vehicles at 8 loops before the host sees them', () => {
    const bank = new TransportVoiceBank({ maxEngineLoops: 8 });
    const vehicles = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      transport: (['train', 'boat', 'plane', 'truck'] as const)[i % 4],
      vehicleClass: (['diesel', 'cargo', 'jet', 'van'] as const)[i % 4],
      moving: true,
      speed: 1,
    }));
    const loops = bank.engineLoopsForSnapshot(vehicles);
    expect(loops).toHaveLength(8);
    expect(loops.every((voice) => voice.profile.family !== ('road' as never))).toBe(true);
  });
});

// Keep an explicit cue mapping check in this file too: scheduled cues carry
// the generated sample key so the host can look up the matching bank entry.
test('transport cue play payloads keep the generated sample key', () => {
  const scheduled = new TransportVoiceBank({ startTime: 0 }).handleSimEvent({
    type: 'vehicleDeparted',
    tick: 1,
    sequence: 1,
    payload: { vehicleId: 3, transport: 'train', vehicleClass: 'diesel' },
  });
  expect(scheduled).toHaveLength(1);
  const play = toTransportCuePlay(scheduled[0], { pan: 0.2, gain: 0.5 });
  expect(play.cueId).toBe('train-horn');
  expect(scheduled[0].id).toBe('train-horn');
  expect(play.gain).toBeCloseTo(scheduled[0].gain * 0.5, 9);
});
