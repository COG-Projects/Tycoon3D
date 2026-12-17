import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AudioEngine, type SoundSettings } from '../../src/audio/audioEngine';
import { MIX_PRESETS, MixDesk, type MixPresetName } from '../../src/audio/mixPresets';
import { MusicEngine } from '../../src/audio/music';
import type {
  MusicFilterLike,
  MusicGainLike,
  MusicOscLike,
  MusicPannerLike,
  MusicParamLike,
  MusicSourceLike,
} from '../../src/audio/musicLayers';

// --- Fake Web Audio graph (same shape as AUD-013 fakes) ----------------------

interface ParamEvent {
  kind: 'set' | 'linear' | 'exp' | 'target' | 'cancel' | 'hold';
  value: number;
  time: number;
  tau?: number;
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
  setTargetAtTime(value: number, time: number, timeConstant: number): unknown {
    this.events.push({ kind: 'target', value, time, tau: timeConstant });
    this.value = value;
    return this;
  }
  cancelScheduledValues(time: number): unknown {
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

interface FakeConvolver {
  buffer: unknown;
  destinations: unknown[];
  connect(destination: unknown): unknown;
}

class FakeCompressor implements NodeLike {
  threshold = { value: 0 };
  knee = { value: 0 };
  ratio = { value: 0 };
  attack = { value: 0 };
  release = { value: 0 };
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class FakeContext {
  currentTime = 0;
  sampleRate = 48000;
  state: 'running' | 'suspended' = 'running';
  destination = { name: 'destination' };
  gains: FakeGain[] = [];
  oscs: FakeOsc[] = [];
  filters: FakeFilter[] = [];
  panners: FakePanner[] = [];
  sources: FakeSource[] = [];
  convolvers: FakeConvolver[] = [];
  compressors: FakeCompressor[] = [];
  suspended = 0;
  resumed = 0;

  createGain(): FakeGain {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createOscillator(): FakeOsc {
    const o = new FakeOsc();
    this.oscs.push(o);
    return o;
  }
  createBiquadFilter(): FakeFilter {
    const f = new FakeFilter();
    this.filters.push(f);
    return f;
  }
  createStereoPanner(): FakePanner {
    const p = new FakePanner();
    this.panners.push(p);
    return p;
  }
  createBufferSource(): FakeSource {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  createConvolver(): FakeConvolver {
    const node: FakeConvolver = {
      buffer: null,
      destinations: [],
      connect(destination: unknown): unknown {
        node.destinations.push(destination);
        return destination;
      },
    };
    this.convolvers.push(node);
    return node;
  }
  createDynamicsCompressor(): FakeCompressor {
    const c = new FakeCompressor();
    this.compressors.push(c);
    return c;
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
    this.resumed++;
    this.state = 'running';
    return Promise.resolve();
  }
  suspend(): Promise<void> {
    this.suspended++;
    this.state = 'suspended';
    return Promise.resolve();
  }
}

class TestContext extends FakeContext {
  static created: TestContext[] = [];
  constructor() {
    super();
    TestContext.created.push(this);
  }
}

function installAudioGlobals(store: Map<string, string>): () => void {
  const g = globalThis as unknown as { window?: unknown; localStorage?: unknown };
  const prevWindow = g.window;
  const prevStorage = g.localStorage;
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  g.window = {
    AudioContext: TestContext,
    setInterval: () => 1,
    clearInterval: () => {},
  };
  g.localStorage = storage;
  return () => {
    g.window = prevWindow;
    g.localStorage = prevStorage;
  };
}

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

const STORAGE_KEY = 'tycoon3d.sound.v1';

interface EngineInternals {
  desk: MixDesk;
  musicBusNode: FakeGain;
  sfxBusNode: FakeGain;
  ambienceBusNode: FakeGain;
  ambienceGainNode: FakeGain;
}

function makeRunningEngine(store: Map<string, string>): {
  engine: AudioEngine;
  ctx: TestContext;
  inner: EngineInternals;
  restore: () => void;
} {
  TestContext.created = [];
  const restore = installAudioGlobals(store);
  const engine = new AudioEngine();
  engine.unlock();
  const ctx = TestContext.created[0];
  const inner = engine as unknown as EngineInternals;
  return { engine, ctx, inner, restore };
}

// --- Persistence and old settings migration ---------------------------------

describe('AUD-014 sound settings persistence', () => {
  test('mix preset and ambience volume persist in tycoon3d.sound.v1 and old three-key saves migrate without loss', () => {
    const store = new Map<string, string>();
    const restore = installAudioGlobals(store);
    try {
      // Defaults match the old sound settings shape.
      const plain = new AudioEngine();
      expect(plain.getSettings()).toEqual({ muted: false, music: 0.65, sfx: 0.8 });
      expect(plain.getPreset()).toBe('balanced');
      expect(plain.getAmbienceVolume()).toBe(0.8);

      // Changing a volume while preset and ambience are at defaults writes the
      // original three keys, so old saves and accepted tests stay compatible.
      plain.setMusicVolume(0.5);
      expect(JSON.parse(store.get(STORAGE_KEY) ?? '{}')).toEqual({
        muted: false,
        music: 0.5,
        sfx: 0.8,
      });

      // Choose a preset and an ambience volume: both persist with the settings.
      plain.setPreset('quiet');
      plain.setAmbienceVolume(0.35);
      expect(JSON.parse(store.get(STORAGE_KEY) ?? '{}')).toEqual({
        muted: false,
        music: 0.5,
        sfx: 0.8,
        preset: 'quiet',
        ambience: 0.35,
      });

      // Reload: preset, ambience and volumes all come back.
      const reloaded = new AudioEngine();
      expect(reloaded.getPreset()).toBe('quiet');
      expect(reloaded.getAmbienceVolume()).toBe(0.35);
      expect(reloaded.getSettings()).toEqual({ muted: false, music: 0.5, sfx: 0.8 });
      reloaded.setMuted(true);
      expect(JSON.parse(store.get(STORAGE_KEY) ?? '{}')).toEqual({
        muted: true,
        music: 0.5,
        sfx: 0.8,
        preset: 'quiet',
        ambience: 0.35,
      });
      const mutedReload = new AudioEngine();
      expect(mutedReload.isMuted()).toBe(true);
      expect(mutedReload.getPreset()).toBe('quiet');
      expect(mutedReload.getAmbienceVolume()).toBe(0.35);

      // Old three-key saved settings still load, with defaults for the new fields.
      store.set(STORAGE_KEY, JSON.stringify({ muted: true, music: 0.25, sfx: 0.4 }));
      const migrated = new AudioEngine();
      expect(migrated.isMuted()).toBe(true);
      expect(migrated.getSettings()).toEqual({ muted: true, music: 0.25, sfx: 0.4 });
      expect(migrated.getPreset()).toBe('balanced');
      expect(migrated.getAmbienceVolume()).toBe(0.8);
      // The old values survive the next save; the new field joins after a change.
      migrated.setAmbienceVolume(0.6);
      expect(JSON.parse(store.get(STORAGE_KEY) ?? '{}')).toEqual({
        muted: true,
        music: 0.25,
        sfx: 0.4,
        ambience: 0.6,
      });

      // Bad stored values fall back safely; numbers are clamped to 0..1.
      store.set(
        STORAGE_KEY,
        JSON.stringify({ muted: 'yes', music: 'x', sfx: -4, preset: 'nope', ambience: 5 }),
      );
      const clamped = new AudioEngine();
      expect(clamped.getSettings()).toEqual({ muted: false, music: 0.65, sfx: 0 });
      expect(clamped.getPreset()).toBe('balanced');
      expect(clamped.getAmbienceVolume()).toBe(1);

      store.set(STORAGE_KEY, '{bad json');
      const corrupt = new AudioEngine();
      expect(corrupt.getSettings()).toEqual({ muted: false, music: 0.65, sfx: 0.8 });
      expect(corrupt.getPreset()).toBe('balanced');
      expect(corrupt.getAmbienceVolume()).toBe(0.8);

      // Invalid preset names are ignored.
      plain.setPreset('nope' as MixPresetName);
      expect(plain.getPreset()).toBe('quiet');
    } finally {
      restore();
    }
  });
});

// --- Live restore into MixDesk and MusicMixer -------------------------------

describe('AUD-014 live restore on load', () => {
  test('saved preset, ambience and mute restore into the live MixDesk and MusicMixer state', () => {
    const store = new Map<string, string>();
    store.set(
      STORAGE_KEY,
      JSON.stringify({ muted: true, music: 0.5, sfx: 0.7, preset: 'quiet', ambience: 0.3 }),
    );
    TestContext.created = [];
    const restore = installAudioGlobals(store);
    let music: MusicEngine | null = null;
    try {
      const engine = new AudioEngine();
      expect(engine.getPreset()).toBe('quiet');
      expect(engine.getAmbienceVolume()).toBe(0.3);
      engine.onContextCreated = (ctx) => {
        music = new MusicEngine();
        music.setMuted(engine.isMuted());
        music.setHidden(false);
        music.attach(ctx, engine.getMusicDestination() as unknown as AudioNode);
      };
      engine.unlock();
      const ctx = TestContext.created[0];
      expect(ctx).toBeDefined();
      const inner = engine as unknown as EngineInternals;
      const desk = inner.desk;

      // MixDesk starts with the saved preset, volumes, mute and ambience.
      expect(desk.getState()).toEqual({
        preset: 'quiet',
        musicVolume: 0.5,
        sfxVolume: 0.7,
        muted: true,
        hidden: false,
        ducked: false,
      });
      expect(desk.getTargets().master).toBe(0);
      expect(desk.getTargets().music).toBeCloseTo(0.5 * MIX_PRESETS.quiet.music, 9);
      expect(desk.getTargets().sfx).toBeCloseTo(0.7 * MIX_PRESETS.quiet.sfx, 9);
      expect(inner.ambienceGainNode.gain.value).toBeCloseTo(0.3, 9);

      // The saved mute also reaches the live MusicMixer gate.
      const mixer = music?.getMixer() ?? null;
      expect(mixer).not.toBeNull();
      expect(mixer?.isMuted()).toBe(true);
      expect(mixer?.isAudible()).toBe(false);
      expect(mixer?.getGateTarget()).toBe(0);

      // Unmute opens the desk master gate and the music gate.
      ctx.currentTime = 1;
      engine.setMuted(false);
      expect(desk.getTargets().master).toBe(1);
      music?.setMuted(false);
      expect(mixer?.isMuted()).toBe(false);
      ctx.currentTime = 2;
      music?.start();
      expect(mixer?.isAudible()).toBe(true);
      expect(mixer?.getGateTarget()).toBe(1);
      music?.stop();
    } finally {
      music?.stop();
      restore();
    }
  });
});

// --- Ambience volume, separate bus, mute and hidden gates -------------------

describe('AUD-014 ambience bus and gates', () => {
  test('ambience volume scales its own bus separately from Effects and follows mute and hidden gates', async () => {
    const store = new Map<string, string>();
    const { engine, ctx, inner, restore } = makeRunningEngine(store);
    try {
      const desk = inner.desk;
      const sfxBus = inner.sfxBusNode;
      const ambienceBus = inner.ambienceBusNode;
      const ambienceGain = inner.ambienceGainNode;

      // Fixed balance trim on the ambience bus and the saved user gain.
      expect(ambienceBus.gain.value).toBeCloseTo(0.85, 9);
      expect(ambienceBus.gain.events).toHaveLength(0);
      expect(ambienceGain.gain.value).toBeCloseTo(0.8, 9);

      // Graph: ambience bus -> lowpass -> ambience gain -> MixDesk master gate.
      const lowpass = ambienceBus.destinations[0] as FakeFilter;
      expect(lowpass.type).toBe('lowpass');
      expect(lowpass.destinations).toContain(ambienceGain);
      expect(ambienceGain.destinations).toContain(desk.getOutput());
      expect(ambienceBus.destinations).not.toContain(desk.getSfxInput());
      expect(ambienceGain.destinations).not.toContain(desk.getSfxInput());

      // The ambience destination is its own bus, not the effects bus.
      expect(engine.getAmbienceDestination()).toBe(ambienceBus);
      expect(engine.getAmbienceDestination()).not.toBe(sfxBus);

      // Ambience volume ramps only the ambience gain.
      ctx.currentTime = 1;
      engine.setAmbienceVolume(0.35);
      expect(engine.getAmbienceVolume()).toBe(0.35);
      const ramp = ambienceGain.gain.events.filter((e) => e.kind === 'linear').at(-1);
      expect(ramp).toMatchObject({ kind: 'linear', value: 0.35, time: 1 + 0.08 });
      expect(ambienceGain.gain.events.at(-1)).toMatchObject({ kind: 'linear', value: 0.35 });
      expect(JSON.parse(store.get(STORAGE_KEY) ?? '{}')).toEqual({
        muted: false,
        music: 0.65,
        sfx: 0.8,
        ambience: 0.35,
      });

      // Effects volume changes the desk effects gain, never the ambience gain.
      ctx.currentTime = 2;
      engine.setSfxVolume(0.2);
      expect(desk.getTargets().sfx).toBeCloseTo(0.2, 9);
      expect(engine.getAmbienceVolume()).toBe(0.35);
      expect(ambienceGain.gain.value).toBeCloseTo(0.35, 9);
      expect(ambienceGain.gain.events.filter((e) => e.kind === 'linear')).toHaveLength(1);
      // Preset changes also leave ambience alone.
      engine.setPreset('effectsFocus');
      expect(engine.getAmbienceVolume()).toBe(0.35);
      expect(ambienceGain.gain.value).toBeCloseTo(0.35, 9);

      // Mute closes the MixDesk master gate; ambience flows through that gate.
      ctx.currentTime = 3;
      engine.setMuted(true);
      expect(desk.getState().muted).toBe(true);
      expect(desk.getTargets().master).toBe(0);
      expect(engine.getAmbienceVolume()).toBe(0.35);
      expect(ambienceGain.gain.value).toBeCloseTo(0.35, 9);

      // A hidden tab closes the same master gate.
      engine.setHidden(true);
      expect(desk.getState().hidden).toBe(true);
      expect(desk.getTargets().master).toBe(0);
      // Showing the tab while muted keeps the gate closed.
      ctx.currentTime = 4;
      engine.setHidden(false);
      await Promise.resolve();
      expect(desk.getState().hidden).toBe(false);
      expect(desk.getTargets().master).toBe(0);
      // Unmuting now opens the gate for music, effects and ambience together.
      ctx.currentTime = 5;
      engine.setMuted(false);
      expect(desk.getTargets().master).toBe(1);
      expect(desk.getLevels(5 + 0.08).master).toBeCloseTo(1, 9);

      // Ambience volume also works before the context exists and is used on create.
      const earlyStore = new Map<string, string>();
      const restoreEarly = installAudioGlobals(earlyStore);
      try {
        const early = new AudioEngine();
        early.setAmbienceVolume(0.45);
        early.setPreset('musicFocus');
        early.unlock();
        const earlyCtx = TestContext.created.at(-1) as TestContext;
        const earlyInner = early as unknown as EngineInternals;
        expect(earlyCtx).toBeDefined();
        expect(earlyInner.ambienceGainNode.gain.value).toBeCloseTo(0.45, 9);
        expect(earlyInner.desk.getState().preset).toBe('musicFocus');
      } finally {
        restoreEarly();
      }
    } finally {
      restore();
    }
  });
});

// --- installAudio wiring (static) -------------------------------------------

describe('AUD-014 installAudio ambience control', () => {
  test('adds an Ambience sound-row slider that syncs and saves, and keeps the preset picker', () => {
    const src = stripComments(read('../../src/audio/installAudio.ts'));
    const raw = read('../../src/audio/installAudio.ts');

    // New control uses the existing sound-row helper and row classes.
    expect(src).toMatch(/row\.className = 'sound-row';/);
    expect(src).toMatch(/const ambienceRow = makeRow\('Ambience', 'sound-ambience'\);/);
    expect(src).toMatch(/const ambiencePct = Math\.round\(engine\.getAmbienceVolume\(\) \* 100\);/);
    expect(src).toMatch(/ambienceRow\.input\.value = String\(ambiencePct\);/);
    expect(src).toMatch(/ambienceRow\.out\.textContent = /);
    expect(src).toMatch(
      /ambienceRow\.input\.addEventListener\('input',\s*\(\)\s*=>\s*\{\s*engine\.setAmbienceVolume\(Number\(ambienceRow\.input\.value\) \/ 100\);\s*\}\);/,
    );
    expect(src).not.toMatch(/session-only/i);
    expect(src).toMatch(/presetSelect\.addEventListener\('change'[\s\S]*?engine\.setPreset\(/);

    // Ambience still builds on the engine ambience bus with saved mute/hidden,
    // and mute/visibility handlers gate music and ambience without stopping.
    expect(src).toMatch(/ambience = new AmbienceCues\(\{[\s\S]*?destination: ambienceBus/);
    expect(src).toMatch(/music\.setMuted\(engine\.isMuted\(\)\);/);
    expect(src).toMatch(/engine\.getAmbienceDestination\(\)/);
    expect(src).toMatch(/ambience\?\.setMuted\(muted\);/);
    expect(src).toMatch(/ambience\?\.setHidden\(hidden\);/);
    expect(raw).toMatch(/import '\.\/audio\.css';/);
  });
});
