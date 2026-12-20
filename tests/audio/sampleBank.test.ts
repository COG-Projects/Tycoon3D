import { afterEach, describe, expect, test } from 'bun:test';
import { MixDesk } from '../../src/audio/mixPresets';
import {
  SAMPLE_CUE_TRIM,
  SAMPLE_GAIN_JITTER_DB,
  SAMPLE_PITCH_JITTER,
  SAMPLE_PITCH_MAX,
  SAMPLE_PITCH_MIN,
  SampleBank,
  resolveSampleUrl,
  type SampleFetch,
} from '../../src/audio/sampleBank';
import { SOUNDS, type SoundName } from '../../src/audio/synth';

// AUD-016 and other test files mock audioEngine in the same Bun process. Load
// the real module through a query URL so this file runs the real class in any
// file order (same pattern as AUD-008).
const { AudioEngine } = (await import('../../src/audio/audioEngine.ts?aud042=real')) as typeof import('../../src/audio/audioEngine');
type AudioEngineInstance = InstanceType<typeof AudioEngine>;

// --- Fake Web Audio graph ---------------------------------------------------

class FakeParam {
  value = 0;
  setValueAtTime(value: number): this {
    this.value = value;
    return this;
  }
  linearRampToValueAtTime(value: number): this {
    this.value = value;
    return this;
  }
  exponentialRampToValueAtTime(value: number): this {
    this.value = value;
    return this;
  }
  setTargetAtTime(value: number): this {
    this.value = value;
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
class FakeOsc extends FakeNode {
  type = 'sine';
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
  playbackRate = new FakeParam();
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  start(when: number): void {
    this.startedAt = when;
  }
  stop(when: number): void {
    this.stoppedAt = when;
  }
}

class FakeBuffer {
  duration: number;
  length: number;
  sampleRate = 48000;
  numberOfChannels = 1;
  constructor(duration: number) {
    this.duration = duration;
    this.length = Math.max(1, Math.round(duration * 48000));
  }
  getChannelData(): Float32Array {
    return new Float32Array(1);
  }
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
  suspended = 0;
  resumed = 0;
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
  createBuffer(channels: number, length: number): { getChannelData(channel: number): Float32Array } {
    const data = Array.from({ length: channels }, () => new Float32Array(Math.max(1, length)));
    return { getChannelData: (channel: number) => data[channel] ?? data[0] };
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
  resume(): Promise<void> {
    this.resumed += 1;
    this.state = 'running';
    return Promise.resolve();
  }
  suspend(): Promise<void> {
    this.suspended += 1;
    this.state = 'suspended';
    return Promise.resolve();
  }
}

// --- Fixtures ----------------------------------------------------------------

function makeWav(durationSeconds: number): Uint8Array {
  const sampleRate = 48000;
  const dataSize = Math.max(2, Math.round(durationSeconds * sampleRate) * 2);
  const bytes = new Uint8Array(44 + dataSize);
  const view = new DataView(bytes.buffer);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 36 + dataSize, true);
  bytes.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  bytes.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  bytes.set([0x64, 0x61, 0x74, 0x61], 36); // data
  view.setUint32(40, dataSize, true);
  return bytes;
}

function jsonResponse(text: string): Response {
  return new Response(text, { status: 200, headers: { 'content-type': 'application/json' } });
}

function wavResponse(durationSeconds: number): Response {
  return new Response(Buffer.from(makeWav(durationSeconds)), { status: 200 });
}

interface ManifestEntryFixture {
  files: string[];
  duration: number;
  gain?: number;
  loop?: boolean;
  category?: string;
}

function manifestFor(entries: Record<string, ManifestEntryFixture>): string {
  const keys: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(entries)) {
    keys[key] = {
      category: entry.category ?? 'oneShot',
      loop: entry.loop === true,
      gain: entry.gain ?? 0.8,
      duration: entry.duration,
      license: 'CC0-1.0',
      files: entry.files,
    };
  }
  return JSON.stringify({
    version: 1,
    generator: 'scripts/gen-audio.ts',
    seed: 41041,
    license: 'CC0-1.0',
    sampleRate: 48000,
    bitDepth: 16,
    channels: 1,
    keys,
  });
}

const AUDIO_BASE = '/audio/';

function makeFetch(routes: Record<string, () => Response | Promise<Response>>): {
  fetchFn: SampleFetch;
  calls: string[];
} {
  const calls: string[] = [];
  const fetchFn: SampleFetch = async (url) => {
    calls.push(url);
    const route = routes[url];
    if (!route) return new Response('not found', { status: 404 });
    return route();
  };
  return { fetchFn, calls };
}

const SOUND_KEYS = Object.keys(SOUNDS) as SoundName[];

// Synthetic pack with every SoundName: uiClick has 3 variants, the rest have 2.
function fullPackRoutes(durationSeconds = 0.3): Record<string, () => Response> {
  const entries: Record<string, ManifestEntryFixture> = {};
  const routes: Record<string, () => Response> = {};
  for (const key of SOUND_KEYS) {
    const variants = key === 'uiClick' ? 3 : 2;
    const files = Array.from({ length: variants }, (_, i) => `${key}-${i + 1}.wav`);
    entries[key] = { files, duration: durationSeconds, gain: 0.8 };
    for (const file of files) routes[`${AUDIO_BASE}${file}`] = () => wavResponse(durationSeconds);
  }
  routes[`${AUDIO_BASE}manifest.json`] = () => jsonResponse(manifestFor(entries));
  return routes;
}

const originalWindow = (globalThis as { window?: unknown }).window;
afterEach(() => {
  if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else (globalThis as { window?: unknown }).window = originalWindow;
  FakeAudioContext.last = null;
});

async function makeLoadedBank(routes: Record<string, () => Response | Promise<Response>>): Promise<{
  bank: SampleBank;
  calls: string[];
}> {
  const ctx = new FakeAudioContext();
  const { fetchFn, calls } = makeFetch(routes);
  const bank = new SampleBank({ fetch: fetchFn, maxConcurrent: 3 });
  await bank.load(ctx as unknown as BaseAudioContext);
  return { bank, calls };
}

function makeEngine(
  bank: SampleBank,
  random: () => number = () => 0.5,
): { engine: AudioEngineInstance; ctx: FakeAudioContext } {
  (globalThis as { window?: unknown }).window = { AudioContext: FakeAudioContext };
  const engine = new AudioEngine({ sampleBank: bank, random });
  engine.unlock();
  const ctx = FakeAudioContext.last;
  if (!ctx) throw new Error('FakeAudioContext was not created');
  return { engine, ctx };
}

// Buffer sources that carry a decoded sample (synth noise hits also create
// buffer sources, with the shared noise buffer instead of a decoded sample).
function sampledSources(ctx: FakeAudioContext): FakeSource[] {
  return ctx.sources.filter((source) => source.buffer instanceof FakeBuffer);
}

function makeRandomQueue(): { random: () => number; push: (...values: number[]) => void } {
  const queue: number[] = [];
  return {
    random: () => (queue.length > 0 ? (queue.shift() as number) : 0.5),
    push: (...values: number[]) => {
      queue.push(...values);
    },
  };
}

// --- SampleBank --------------------------------------------------------------

describe('AUD-042 SampleBank loading and cache', () => {
  test('resolves file names next to the manifest URL', () => {
    expect(resolveSampleUrl('/audio/manifest.json', 'uiClick-1.wav')).toBe('/audio/uiClick-1.wav');
    expect(resolveSampleUrl('https://example.test/pack/manifest.json', 'sub/a b.wav')).toBe(
      'https://example.test/pack/sub/a%20b.wav',
    );
    expect(resolveSampleUrl('/audio/manifest.json', '../secret.wav')).toBe('/audio/secret.wav');
  });

  test('loads the manifest and WAV files, caches decoded buffers and rotates variants', async () => {
    const { bank, calls } = await makeLoadedBank(fullPackRoutes(0.3));
    expect(bank.isSettled()).toBe(true);
    expect(bank.isFailed()).toBe(false);
    expect(bank.isLoaded()).toBe(true);
    expect(calls.filter((url) => url === '/audio/manifest.json')).toHaveLength(1);
    expect(calls).toContain('/audio/uiClick-1.wav');
    expect(calls).toContain('/audio/coin-2.wav');

    const variants = bank.variants('uiClick');
    expect(variants).toHaveLength(3);
    expect(variants.map((sample) => sample.variant)).toEqual([0, 1, 2]);
    expect(variants.map((sample) => sample.file)).toEqual(['uiClick-1.wav', 'uiClick-2.wav', 'uiClick-3.wav']);
    expect(variants.every((sample) => sample.buffer instanceof FakeBuffer)).toBe(true);
    expect(variants.every((sample) => sample.duration === 0.3)).toBe(true);
    expect(variants.every((sample) => sample.gain === 0.8)).toBe(true);
    expect(variants.every((sample) => sample.loop === false)).toBe(true);
    // Same buffers are cached across reads (no refetch or re-decode).
    expect(bank.variants('uiClick')[0].buffer).toBe(variants[0].buffer);
    expect(calls.filter((url) => url === '/audio/uiClick-1.wav')).toHaveLength(1);

    // Round-robin pick per key.
    expect(bank.peek('uiClick')?.variant).toBe(0);
    expect(bank.peek('uiClick')?.variant).toBe(0);
    expect(bank.get('uiClick')?.variant).toBe(0);
    expect(bank.get('uiClick')?.variant).toBe(1);
    expect(bank.get('uiClick')?.variant).toBe(2);
    expect(bank.get('uiClick')?.variant).toBe(0);
    expect(bank.peek('uiClick')?.variant).toBe(1);
    expect(bank.get('missing')).toBeNull();
    expect(bank.has('missing')).toBe(false);
    expect(bank.keys()).toContain('uiClick');
    expect(bank.sampleCount()).toBe(SOUND_KEYS.length * 2 + 1);

    // A second load joins the first one and fetches nothing more.
    await bank.load(new FakeAudioContext() as unknown as BaseAudioContext);
    expect(calls.filter((url) => url === '/audio/manifest.json')).toHaveLength(1);
  });

  test('skips 404, corrupt and failed files and ignores malformed keys without throwing', async () => {
    const routes: Record<string, () => Response | Promise<Response>> = {
      '/audio/manifest.json': () =>
        jsonResponse(
          JSON.stringify({
            keys: {
              uiClick: {
                loop: false,
                gain: 0.8,
                duration: 0.2,
                license: 'CC0-1.0',
                files: ['uiClick-1.wav', 'uiClick-2.wav', 'uiClick-3.wav'],
              },
              ghost: { loop: false, gain: 0.8, duration: 0.2, files: ['ghost-1.wav'] },
              broken: 'not an object',
              noFiles: { loop: false, gain: 0.8, duration: 0.2, files: [] },
            },
          }),
        ),
      '/audio/uiClick-1.wav': () => wavResponse(0.2),
      '/audio/uiClick-2.wav': () => new Response('missing', { status: 404 }),
      '/audio/uiClick-3.wav': () => new Response(new Uint8Array(80), { status: 200 }),
      '/audio/ghost-1.wav': () => Promise.reject(new Error('network down')),
    };
    const { bank } = await makeLoadedBank(routes);
    expect(bank.isSettled()).toBe(true);
    expect(bank.isFailed()).toBe(false);
    expect(bank.isLoaded()).toBe(true);
    expect(bank.has('uiClick')).toBe(true);
    // Only the good first file decoded, and variant order is preserved.
    expect(bank.variants('uiClick').map((sample) => sample.variant)).toEqual([0]);
    expect(bank.get('uiClick')?.variant).toBe(0);
    expect(bank.has('ghost')).toBe(false);
    expect(bank.has('broken')).toBe(false);
    expect(bank.has('noFiles')).toBe(false);
  });

  test('missing, invalid or failing manifests settle safely with no samples', async () => {
    const cases: Array<[string, () => Promise<Response>]> = [
      ['fetch throws', () => Promise.reject(new Error('offline'))],
      ['404', () => Promise.resolve(new Response('no', { status: 404 }))],
      ['bad json', () => Promise.resolve(new Response('{nope', { status: 200 }))],
      ['no keys', () => Promise.resolve(jsonResponse(JSON.stringify({ version: 1 })))],
    ];
    for (const [label, route] of cases) {
      const ctx = new FakeAudioContext();
      const bank = new SampleBank({ fetch: () => route() });
      let threw = false;
      try {
        await bank.load(ctx as unknown as BaseAudioContext);
      } catch {
        threw = true;
      }
      expect(threw, label).toBe(false);
      expect(bank.isSettled(), label).toBe(true);
      expect(bank.isFailed(), label).toBe(true);
      expect(bank.isLoaded(), label).toBe(false);
      expect(bank.get('uiClick'), label).toBeNull();
      expect(bank.sampleCount(), label).toBe(0);
    }
  });
});

// --- AudioEngine sample playback --------------------------------------------

describe('AUD-042 AudioEngine sample cues', () => {
  test('plays a ready sample through the SFX bus, rotates variants and skips the synth', async () => {
    const { bank } = await makeLoadedBank(fullPackRoutes(0.3));
    const { engine, ctx } = makeEngine(bank, () => 0.5);
    const oscBefore = ctx.oscillators.length;
    const sourceBefore = ctx.sources.length;

    ctx.currentTime = 0;
    engine.play('uiClick');
    expect(ctx.sources.length).toBe(sourceBefore + 1);
    const first = ctx.sources.at(-1)!;
    expect(first.buffer).toBe(bank.variants('uiClick')[0].buffer);
    expect(first.startedAt).toBeCloseTo(0.006, 9);
    expect(first.playbackRate.value).toBeCloseTo(1, 9);
    expect(first.loop).toBe(false);
    const gain = ctx.gains.at(-1)!;
    expect(gain.gain.value).toBeCloseTo(0.8 * SAMPLE_CUE_TRIM, 9);
    const sfxBus = (engine as unknown as { sfxBusNode: unknown }).sfxBusNode;
    expect(gain.destinations[0]).toBe(sfxBus);
    expect(first.destinations[0]).toBe(gain);
    expect(ctx.oscillators.length).toBe(oscBefore);

    // Round-robin over the 3 uiClick variants.
    ctx.currentTime = 0.2;
    engine.play('uiClick');
    ctx.currentTime = 0.4;
    engine.play('uiClick');
    ctx.currentTime = 0.6;
    engine.play('uiClick');
    const played = ctx.sources.slice(sourceBefore).map((source) => source.buffer);
    const variants = bank.variants('uiClick');
    expect(played).toEqual([variants[0].buffer, variants[1].buffer, variants[2].buffer, variants[0].buffer]);
    expect(ctx.oscillators.length).toBe(oscBefore);
  });

  test('loads after the AudioContext starts and uses the synth fallback until samples are ready', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const routes = fullPackRoutes(0.3);
    const manifestRoute = routes['/audio/manifest.json'];
    const { fetchFn, calls } = makeFetch({
      ...routes,
      '/audio/manifest.json': async () => {
        await gate;
        return manifestRoute();
      },
    });
    const bank = new SampleBank({ fetch: fetchFn });
    (globalThis as { window?: unknown }).window = { AudioContext: FakeAudioContext };
    const engine = new AudioEngine({ sampleBank: bank, random: () => 0.5 });
    expect(calls).toHaveLength(0); // nothing loads before the context starts
    engine.unlock();
    const ctx = FakeAudioContext.last!;
    expect(calls).toContain('/audio/manifest.json');
    expect(bank.isSettled()).toBe(false);

    // Before the manifest and WAVs arrive: synth path.
    const oscBefore = ctx.oscillators.length;
    ctx.currentTime = 1;
    engine.play('uiClick');
    expect(sampledSources(ctx)).toHaveLength(0);
    expect(ctx.oscillators.length).toBeGreaterThan(oscBefore);

    // Samples finish loading in the background; the next cue uses the sample.
    release();
    await bank.load(ctx as unknown as BaseAudioContext);
    expect(bank.isLoaded()).toBe(true);
    ctx.currentTime = 2;
    engine.play('uiClick');
    expect(sampledSources(ctx)).toHaveLength(1);
    expect(sampledSources(ctx)[0].buffer).toBe(bank.variants('uiClick')[0].buffer);
  });

  test('respects pitch, delay and small jitter bounds for sample cues', async () => {
    const { bank } = await makeLoadedBank(fullPackRoutes(0.3));
    const rng = makeRandomQueue();
    const { engine, ctx } = makeEngine(bank, rng.random);
    const baseGain = 0.8 * SAMPLE_CUE_TRIM;

    ctx.currentTime = 1;
    rng.push(0, 1); // low pitch jitter, high gain jitter
    engine.play('uiClick', { pitch: 1.2, delay: 0.25 });
    const source = ctx.sources.at(-1)!;
    const gain = ctx.gains.at(-1)!;
    expect(source.startedAt).toBeCloseTo(1 + 0.006 + 0.25, 9);
    expect(source.playbackRate.value).toBeCloseTo(1.2 * (1 - SAMPLE_PITCH_JITTER), 9);
    expect(gain.gain.value).toBeCloseTo(baseGain * Math.pow(10, SAMPLE_GAIN_JITTER_DB / 20), 9);

    ctx.currentTime = 2;
    rng.push(1, 0); // high pitch jitter, low gain jitter
    engine.play('uiClick', { pitch: 1.2 });
    const high = ctx.sources.at(-1)!;
    const lowGain = ctx.gains.at(-1)!;
    expect(high.playbackRate.value).toBeCloseTo(1.2 * (1 + SAMPLE_PITCH_JITTER), 9);
    expect(high.playbackRate.value).toBeGreaterThan(1.2);
    expect(lowGain.gain.value).toBeCloseTo(baseGain * Math.pow(10, -SAMPLE_GAIN_JITTER_DB / 20), 9);

    // Out-of-range pitch options clamp inside the global bounds, even with jitter.
    ctx.currentTime = 3;
    rng.push(1, 0.5);
    engine.play('uiClick', { pitch: 99 });
    expect(ctx.sources.at(-1)!.playbackRate.value).toBeLessThanOrEqual(SAMPLE_PITCH_MAX);
    expect(ctx.sources.at(-1)!.playbackRate.value).toBeCloseTo(SAMPLE_PITCH_MAX, 9);
    ctx.currentTime = 4;
    rng.push(0, 0.5);
    engine.play('uiClick', { pitch: 0.01 });
    expect(ctx.sources.at(-1)!.playbackRate.value).toBeGreaterThanOrEqual(SAMPLE_PITCH_MIN);
    expect(ctx.sources.at(-1)!.playbackRate.value).toBeCloseTo(SAMPLE_PITCH_MIN, 9);
    ctx.currentTime = 5;
    rng.push(0.5, 0.5);
    engine.play('uiClick', { pitch: Number.NaN });
    expect(ctx.sources.at(-1)!.playbackRate.value).toBeCloseTo(1, 9);
  });

  test('roadBuild and cargoLoad keep their multi-unit timing and pitch options', async () => {
    const { bank } = await makeLoadedBank(fullPackRoutes(0.25));
    const { engine, ctx } = makeEngine(bank, () => 0.5);

    ctx.currentTime = 2;
    const beforeRoad = ctx.sources.length;
    engine.play('roadBuild', { count: 4 });
    const taps = ctx.sources.slice(beforeRoad);
    expect(taps).toHaveLength(4);
    for (let i = 0; i < 4; i++) {
      expect(taps[i].startedAt).toBeCloseTo(2 + 0.006 + i * 0.035, 9);
      expect(taps[i].playbackRate.value).toBeCloseTo(Math.pow(2, (i * 2) / 12), 9);
    }
    // Variants rotate across the multi-unit plays (2 roadBuild variants).
    const roadVariants = bank.variants('roadBuild');
    expect(taps.map((t) => t.buffer)).toEqual([
      roadVariants[0].buffer,
      roadVariants[1].buffer,
      roadVariants[0].buffer,
      roadVariants[1].buffer,
    ]);

    // Count is clamped to the same 1..5 range as the synth cue.
    ctx.currentTime = 3;
    const beforeMax = ctx.sources.length;
    engine.play('roadBuild', { count: 99 });
    expect(ctx.sources.length - beforeMax).toBe(5);

    // cargoLoad: unit pitch rises from start, spacing 60 ms, count clamped to 12.
    ctx.currentTime = 5;
    const beforeCargo = ctx.sources.length;
    engine.play('cargoLoad', { count: 3, start: 8 });
    const loads = ctx.sources.slice(beforeCargo);
    expect(loads).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      expect(loads[i].startedAt).toBeCloseTo(5 + 0.006 + i * 0.06, 9);
      expect(loads[i].playbackRate.value).toBeCloseTo(Math.pow(2, (7 + i) / 10), 9);
    }

    ctx.currentTime = 6;
    const beforeLow = ctx.sources.length;
    engine.play('cargoLoad', { count: 1, start: 0 });
    expect(ctx.sources.slice(beforeLow)).toHaveLength(1);
    expect(ctx.sources.at(-1)!.playbackRate.value).toBeCloseTo(1, 9); // start clamps to unit 1

    ctx.currentTime = 7;
    const beforeCargoMax = ctx.sources.length;
    engine.play('cargoLoad', { count: 99, start: 10 });
    const maxLoads = ctx.sources.slice(beforeCargoMax);
    expect(maxLoads).toHaveLength(12);
    expect(maxLoads.every((s) => Math.abs(s.playbackRate.value - Math.pow(2, 0.9)) < 1e-9)).toBe(true);
  });

  test('missing keys, failed decodes and failed manifests fall back to the synth path', async () => {
    const routes: Record<string, () => Response | Promise<Response>> = {
      '/audio/manifest.json': () =>
        jsonResponse(
          manifestFor({
            uiClick: { files: ['uiClick-1.wav'], duration: 0.2, gain: 0.8 },
            coin: { files: ['coin-1.wav'], duration: 0.2, gain: 0.8 },
          }),
        ),
      '/audio/uiClick-1.wav': () => wavResponse(0.2),
      '/audio/coin-1.wav': () => new Response(new Uint8Array(80), { status: 200 }), // corrupt WAV
    };
    const { bank } = await makeLoadedBank(routes);
    expect(bank.has('uiClick')).toBe(true);
    expect(bank.has('coin')).toBe(false);
    const { engine, ctx } = makeEngine(bank, () => 0.5);

    // Decode failed for coin: synth.
    ctx.currentTime = 0;
    let oscBefore = ctx.oscillators.length;
    engine.play('coin');
    expect(sampledSources(ctx)).toHaveLength(0);
    expect(ctx.oscillators.length).toBeGreaterThan(oscBefore);

    // Key absent from the manifest: synth.
    ctx.currentTime = 1;
    oscBefore = ctx.oscillators.length;
    engine.play('error');
    expect(sampledSources(ctx)).toHaveLength(0);
    expect(ctx.oscillators.length).toBeGreaterThan(oscBefore);

    // Ready key: sample (no new synth oscillators).
    ctx.currentTime = 2;
    const oscBeforeSample = ctx.oscillators.length;
    engine.play('uiClick');
    expect(sampledSources(ctx)).toHaveLength(1);
    expect(ctx.oscillators.length).toBe(oscBeforeSample);

    // Manifest fetch failure: every cue keeps the synth path and never throws.
    const offline = makeFetch({});
    const brokenBank = new SampleBank({ fetch: offline.fetchFn });
    const failedCtx = new FakeAudioContext();
    await brokenBank.load(failedCtx as unknown as BaseAudioContext);
    expect(brokenBank.isFailed()).toBe(true);
    const second = makeEngine(brokenBank, () => 0.5);
    second.ctx.currentTime = 3;
    const beforeSynth = second.ctx.oscillators.length;
    second.engine.play('uiClick');
    expect(sampledSources(second.ctx)).toHaveLength(0);
    expect(second.ctx.oscillators.length).toBeGreaterThan(beforeSynth);
  });

  test('the limiter uses the real sample duration and pitch, and cooldown, mute and hidden apply', async () => {
    const { bank } = await makeLoadedBank(fullPackRoutes(1.5));
    const { engine, ctx } = makeEngine(bank, () => 0.5);
    const names: SoundName[] = [
      'uiClick',
      'roadBuild',
      'roadRemove',
      'depotBuild',
      'stationBuild',
      'bulldoze',
      'buyTruck',
      'orderAdd',
    ];

    // Fill all 8 limiter slots with 1.5 s sample cues (most synth cues are far shorter).
    ctx.currentTime = 10;
    for (const name of names) engine.play(name);
    expect(ctx.sources).toHaveLength(8);
    let stats = engine.getVoiceStats();
    expect(stats.granted).toBe(8);
    expect(stats.active).toBe(8);

    // 0.5 s later the 1.5 s sample voices are still active: the 9th cue is denied.
    ctx.currentTime = 10.5;
    engine.play('error');
    expect(ctx.sources).toHaveLength(8);
    stats = engine.getVoiceStats();
    expect(stats.deniedByGlobal).toBeGreaterThanOrEqual(1);

    // First voice ends at 10.006 + 1.5 = 11.506; at 11.6 the slot is free.
    ctx.currentTime = 11.6;
    engine.play('error');
    expect(ctx.sources).toHaveLength(9);
    expect(engine.getVoiceStats().granted).toBe(9);

    // A pitch-2 sample lasts half as long (0.75 s), freeing its slot sooner.
    ctx.currentTime = 20;
    engine.play('uiClick', { pitch: 2 }); // ends 20.006 + 0.75 = 20.756
    for (const name of names.slice(1)) engine.play(name); // 7 more voices = 8 active
    expect(engine.getVoiceStats().active).toBe(8);
    const beforePitchFree = ctx.sources.length;
    ctx.currentTime = 20.8; // uiClick ended; the other 7 end near 21.506
    engine.play('error');
    expect(ctx.sources.length).toBe(beforePitchFree + 1);

    // Cooldown: alert was played at 30 (8 s cooldown); at 32 its voice has ended
    // but the cooldown still denies the repeat.
    ctx.currentTime = 30;
    engine.play('alert');
    const afterAlert = ctx.sources.length;
    ctx.currentTime = 32;
    engine.play('alert');
    expect(ctx.sources.length).toBe(afterAlert);
    expect(engine.getVoiceStats().deniedByCooldown).toBeGreaterThanOrEqual(1);

    // Mute blocks sample playback and does not spend limiter slots.
    ctx.currentTime = 40;
    engine.setMuted(true);
    const beforeMute = ctx.sources.length;
    const grantedBefore = engine.getVoiceStats().granted;
    engine.play('uiClick');
    expect(ctx.sources.length).toBe(beforeMute);
    expect(engine.getVoiceStats().granted).toBe(grantedBefore);
    engine.setMuted(false);

    // Hidden tab suspends the context and blocks playback until shown again.
    engine.setHidden(true);
    expect(ctx.state).toBe('suspended');
    expect(ctx.suspended).toBeGreaterThanOrEqual(1);
    const beforeHidden = ctx.sources.length;
    engine.play('uiClick');
    expect(ctx.sources.length).toBe(beforeHidden);
    engine.setHidden(false);
    await Promise.resolve();
    expect(ctx.state).toBe('running');
    ctx.currentTime = 41;
    engine.play('uiClick');
    expect(ctx.sources.length).toBe(beforeHidden + 1);
  });

  test('sample cues still pass through the mix desk for volume, mute and music ducking', async () => {
    const { bank } = await makeLoadedBank(fullPackRoutes(0.4));
    const { engine, ctx } = makeEngine(bank, () => 0.5);
    const desk = (engine as unknown as { desk: MixDesk | null }).desk;
    expect(desk).toBeInstanceOf(MixDesk);
    if (!desk) throw new Error('MixDesk missing');

    ctx.currentTime = 1;
    engine.play('uiClick');
    expect(ctx.sources).toHaveLength(1);
    const cueGain = ctx.gains.at(-1)!;
    expect(cueGain.destinations[0]).toBe((engine as unknown as { sfxBusNode: unknown }).sfxBusNode);

    // The Effects slider still drives the desk the sample bus feeds.
    engine.setSfxVolume(0.5);
    expect(desk.getTargets().sfx).toBeCloseTo(0.5, 9);

    // Informational sample cues duck the music; stinger cues never do.
    ctx.currentTime = 3;
    engine.play('error');
    expect(ctx.sources).toHaveLength(2);
    expect(desk.getState().ducked).toBe(true);
    ctx.currentTime = 4.2;
    engine.tick();
    expect(desk.getState().ducked).toBe(false);
    ctx.currentTime = 5;
    engine.play('coin');
    expect(ctx.sources).toHaveLength(3);
    expect(desk.getState().ducked).toBe(false);

    // Mute still closes the desk master gate.
    engine.setMuted(true);
    expect(desk.getTargets().master).toBe(0);
    engine.setMuted(false);
    expect(desk.getTargets().master).toBe(1);
  });
});
