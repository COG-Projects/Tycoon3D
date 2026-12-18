import { describe, expect, test } from 'bun:test';
import type { AmbienceCues, AmbienceWorld } from '../../src/audio/ambienceCues';
import type { AudioEngine } from '../../src/audio/audioEngine';
import type { MusicEngine } from '../../src/audio/music';
import type {
  MusicFilterLike,
  MusicGainLike,
  MusicOscLike,
  MusicPannerLike,
  MusicParamLike,
  MusicSourceLike,
} from '../../src/audio/musicLayers';
import type { SoundName } from '../../src/audio/synth';

// Minimal Web Audio graph: just the nodes and params the live audio code uses.
class FakeParam implements MusicParamLike {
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
}

class FakeGain extends FakeNode implements MusicGainLike {
  gain = new FakeParam();
}

class FakeOsc extends FakeNode implements MusicOscLike {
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

class FakeFilter extends FakeNode implements MusicFilterLike {
  type: BiquadFilterType = 'lowpass';
  frequency = new FakeParam();
  Q = new FakeParam();
  gain = new FakeParam();
}

class FakePanner extends FakeNode implements MusicPannerLike {
  pan = new FakeParam();
}

class FakeSource extends FakeNode implements MusicSourceLike {
  buffer: unknown = null;
  loop = false;
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  start(when: number, _offset?: number): void {
    this.startedAt = when;
  }
  stop(when: number): void {
    this.stoppedAt = when;
  }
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

class FakeContext {
  currentTime = 0;
  sampleRate = 48000;
  state: 'running' | 'suspended' = 'running';
  destination = new FakeNode();
  gains: FakeGain[] = [];
  oscs: FakeOsc[] = [];
  filters: FakeFilter[] = [];
  panners: FakePanner[] = [];
  sources: FakeSource[] = [];
  convolvers: FakeConvolver[] = [];
  compressors: FakeCompressor[] = [];

  createGain(): FakeGain {
    const node = new FakeGain();
    this.gains.push(node);
    return node;
  }
  createOscillator(): FakeOsc {
    const node = new FakeOsc();
    this.oscs.push(node);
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
  createBufferSource(): FakeSource {
    const node = new FakeSource();
    this.sources.push(node);
    return node;
  }
  createConvolver(): FakeConvolver {
    const node = new FakeConvolver();
    this.convolvers.push(node);
    return node;
  }
  createDynamicsCompressor(): FakeCompressor {
    const node = new FakeCompressor();
    this.compressors.push(node);
    return node;
  }
  createChannelSplitter(): FakeNode {
    return new FakeNode();
  }
  createChannelMerger(): FakeNode {
    return new FakeNode();
  }
  createBuffer(
    channels: number,
    length: number,
    _sampleRate: number,
  ): { getChannelData(channel: number): Float32Array } {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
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

class SmokeContext extends FakeContext {
  static created: SmokeContext[] = [];
  constructor() {
    super();
    SmokeContext.created.push(this);
  }
}

function installAudioGlobals(store: Map<string, string>): () => void {
  const g = globalThis as Record<string, unknown>;
  const prevWindow = Object.getOwnPropertyDescriptor(g, 'window');
  const prevStorage = Object.getOwnPropertyDescriptor(g, 'localStorage');
  Object.defineProperty(g, 'window', {
    value: {
      AudioContext: SmokeContext,
      setInterval: () => 1,
      clearInterval: () => {},
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'localStorage', {
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    },
    configurable: true,
    writable: true,
  });
  return () => {
    if (prevWindow) Object.defineProperty(g, 'window', prevWindow);
    else delete g.window;
    if (prevStorage) Object.defineProperty(g, 'localStorage', prevStorage);
    else delete g.localStorage;
  };
}

function startedSources(ctx: SmokeContext): number {
  return (
    ctx.oscs.filter((o) => o.startedAt !== null).length +
    ctx.sources.filter((s) => s.startedAt !== null).length
  );
}

describe('AUD-028 Web Audio smoke test', () => {
  test('audio engine, music master and ambience build and every SoundName starts without errors', async () => {
    SmokeContext.created = [];
    const restore = installAudioGlobals(new Map());
    try {
      // Load fresh module instances with a query so an earlier test file's
      // mock.module registry cannot swap the real audio classes.
      const engineSpecifier = '../../src/audio/audioEngine.ts?aud028=smoke';
      const musicSpecifier = '../../src/audio/music.ts?aud028=smoke';
      const ambienceSpecifier = '../../src/audio/ambienceCues.ts?aud028=smoke';
      const synthSpecifier = '../../src/audio/synth.ts?aud028=smoke';
      const { AudioEngine } = (await import(engineSpecifier)) as typeof import('../../src/audio/audioEngine');
      const { MusicEngine } = (await import(musicSpecifier)) as typeof import('../../src/audio/music');
      const { AmbienceCues } = (await import(ambienceSpecifier)) as typeof import('../../src/audio/ambienceCues');
      const { createNoiseBuffer, SOUNDS } = (await import(synthSpecifier)) as typeof import('../../src/audio/synth');
      const engine = new AudioEngine();
      const music = new MusicEngine();
      let attachedMusic: ReturnType<MusicEngine['getMixer']> | null = null;
      let beds: AmbienceCues | null = null;
      let musicStarted = false;
      let ambienceStarted = false;

      engine.onContextCreated = (ctx) => {
        // Music master: MusicEngine builds its warm master bus on attach.
        music.attach(ctx, engine.getMusicDestination() as AudioNode);
        music.start();
        attachedMusic = music.getMixer();
        musicStarted = true;

        // Ambience beds on the engine's own ambience bus.
        beds = new AmbienceCues({
          ctx: ctx as never,
          destination: engine.getAmbienceDestination(),
          noise: createNoiseBuffer(ctx),
        });
        beds.start(0);
        const base = ambienceWorld();
        beds.update({ ...base, truck: { tile: { x: 0, y: 4 } } }, 0.1);
        beds.update({ ...base, truck: { tile: { x: 4, y: 0 } } }, 0.15);
        beds.update({ ...base, truck: { tile: { x: 0, y: 0 } } }, 0.2);
        ambienceStarted = true;
      };

      engine.unlock();
      const ctx = SmokeContext.created[0];
      expect(ctx).toBeDefined();
      expect(engine.getMusicDestination()).not.toBeNull();
      expect(engine.getAmbienceDestination()).not.toBeNull();
      expect(musicStarted).toBe(true);
      expect(attachedMusic).not.toBeNull();
      expect(ambienceStarted).toBe(true);
      expect(beds).not.toBeNull();
      expect(beds!.isRunning()).toBe(true);
      // Music master chain exists: lowpass, peaking warmth and limiter stages.
      expect(ctx.filters.some((f) => f.type === 'peaking')).toBe(true);
      expect(ctx.compressors.length).toBeGreaterThan(0);

      // Every SoundName starts its own voices with no throw and real starts.
      const names = Object.keys(SOUNDS) as SoundName[];
      expect(names.length).toBeGreaterThan(20);
      const errors: string[] = [];
      for (const name of names) {
        // Clear voice caps, cooldowns and duck holds before each cue.
        ctx.currentTime += 10;
        engine.tick();
        const before = startedSources(ctx);
        try {
          engine.play(name);
        } catch (error) {
          errors.push(`${name}: ${String(error)}`);
          continue;
        }
        if (startedSources(ctx) <= before) errors.push(`${name}: no voice started`);
      }
      expect(errors).toEqual([]);
    } finally {
      restore();
    }
  });
});

function ambienceWorld(): AmbienceWorld {
  // 5x5 map: water corner at (0,0), a town at (0,4), an industry at (4,0).
  const heights = Array.from({ length: 25 }, (_, i) => (i === 0 ? 0 : 1));
  return {
    mapSize: 5,
    heights,
    tickInDay: 0,
    industries: [{ id: 1, typeId: 'farm', tiles: [{ x: 4, y: 0 }], stock: 10, inputStock: 0 }],
    towns: [{ id: 2, name: 'A', kind: 'town', tile: { x: 0, y: 4 } }],
    truck: null,
  };
}
