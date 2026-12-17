import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AmbienceCues } from '../../src/audio/ambienceCues';
import { AudioEngine, type SoundSettings } from '../../src/audio/audioEngine';
import {
  DUCK_ATTACK_SECONDS,
  DUCK_RELEASE_SECONDS,
  MIX_FADE_SECONDS,
  MIX_PRESETS,
  MixDesk,
  type MixPresetName,
} from '../../src/audio/mixPresets';
import { MusicEngine } from '../../src/audio/music';
import type { LayeredMusic, MusicFilterLike, MusicGainLike, MusicOscLike, MusicPannerLike, MusicParamLike, MusicSourceLike } from '../../src/audio/musicLayers';
import { MIXER_GATE_TAU, MusicMixer } from '../../src/audio/musicMixer';
import { ARRANGEMENT, BAR_SECONDS, LOOP_BARS, type LayerId, type MusicStateName } from '../../src/audio/musicTheme';
import { Simulation } from '../../src/sim/simulation';

// --- Fake Web Audio graph ---------------------------------------------------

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

// AudioEngine builds its context from window.AudioContext. This subclass records
// each context that the engine creates so a test can inspect the graph.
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
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

// Builds a running AudioEngine on a fake context and returns the pieces a test
// needs: the context, the MixDesk inside the engine and the engine itself.
function makeRunningEngine(): {
  engine: AudioEngine;
  ctx: TestContext;
  desk: MixDesk;
  inner: { musicBusNode: FakeGain; sfxBusNode: FakeGain; ambienceBusNode: FakeGain; ambienceGainNode: FakeGain };
  settingsEvents: SoundSettings[];
  counts: { enabled: number; disabled: number };
  store: Map<string, string>;
  restore: () => void;
} {
  TestContext.created = [];
  const store = new Map<string, string>();
  const restore = installAudioGlobals(store);
  const engine = new AudioEngine();
  const settingsEvents: SoundSettings[] = [];
  const counts = { enabled: 0, disabled: 0 };
  engine.onSettingsChange = (s) => settingsEvents.push(s);
  engine.onEnable = () => {
    counts.enabled++;
  };
  engine.onDisable = () => {
    counts.disabled++;
  };
  engine.unlock();
  const ctx = TestContext.created[0];
  const inner = engine as unknown as {
    desk: MixDesk | null;
    musicBusNode: FakeGain | null;
    sfxBusNode: FakeGain | null;
    ambienceBusNode: FakeGain | null;
    ambienceGainNode: FakeGain | null;
  };
  const desk = inner.desk as MixDesk;
  return {
    engine,
    ctx,
    desk,
    inner: {
      musicBusNode: inner.musicBusNode as FakeGain,
      sfxBusNode: inner.sfxBusNode as FakeGain,
      ambienceBusNode: inner.ambienceBusNode as FakeGain,
      ambienceGainNode: inner.ambienceGainNode as FakeGain,
    },
    settingsEvents,
    counts,
    store,
    restore,
  };
}

// --- MusicEngine + MusicMixer -----------------------------------------------

describe('AUD-013 music engine mixer wiring', () => {
  test('mute, hidden tab and state changes gate through MusicMixer and keep the bar position', () => {
    const restore = installAudioGlobals(new Map());
    let engine: MusicEngine | null = null;
    try {
      const ctx = new FakeContext();
      const bus = ctx.createGain();
      engine = new MusicEngine();
      engine.attach(ctx as unknown as AudioContext, bus as unknown as AudioNode);
      engine.attach(ctx as unknown as AudioContext, bus as unknown as AudioNode);

      const mixer = engine.getMixer();
      expect(mixer).not.toBeNull();
      if (!mixer) throw new Error('mixer missing');
      const inner = engine as unknown as {
        mixer: MusicMixer;
        player: LayeredMusic;
        layersSum: FakeGain;
        pauseGain: FakeGain;
        fadeGain: FakeGain;
        stingerGain: FakeGain;
        tick: () => void;
      };
      expect(inner.mixer).toBe(mixer);
      expect(mixer.getPlayer()).toBe(inner.player);
      const gate = (mixer as unknown as { gate: FakeGain }).gate;
      expect(mixer.isRunning()).toBe(false);

      // Start: the mixer gate opens at the bar-0 time with MIXER_GATE_TAU.
      ctx.currentTime = 0;
      engine.start();
      inner.tick();
      expect(mixer.isRunning()).toBe(true);
      expect(mixer.getBarsScheduled()).toBe(1);
      expect(mixer.getNextBarTime()).toBeCloseTo(0.15 + BAR_SECONDS, 9);
      expect(gate.gain.events.at(-1)).toMatchObject({
        kind: 'target',
        value: 1,
        time: 0.15,
        tau: MIXER_GATE_TAU,
      });
      expect(engine.getLayerGains()).toEqual({ ...ARRANGEMENT.calm[0] });

      // State change takes effect on the next bar line, not before.
      const stage = inner.player.layers;
      engine.setState('drive');
      expect(mixer.getState()).toBe('drive');
      ctx.currentTime = BAR_SECONDS - 0.25;
      inner.tick();
      expect(engine.getLayerGains()).toEqual({ ...ARRANGEMENT.drive[0] });

      // Run through the whole loop and past the wrap.
      const run = (from: number, to: number): void => {
        let t = from;
        while (t < to - 1e-9) {
          t = Math.min(to, t + 0.25);
          ctx.currentTime = t;
          inner.tick();
        }
        ctx.currentTime = to;
      };
      run(BAR_SECONDS - 0.25, LOOP_BARS * BAR_SECONDS + 1);
      expect(mixer.getLoopCount()).toBeGreaterThanOrEqual(1);
      expect(mixer.getLastBar()).toBeGreaterThanOrEqual(LOOP_BARS);
      expect(inner.player.isRunning()).toBe(true);
      expect(inner.player.layers).toBe(stage);

      // Mute: the mixer gate fades closed. The player keeps running on the same
      // stage, so the loop keeps its bar position and never restarts.
      const barsBeforeMute = mixer.getBarsScheduled();
      ctx.currentTime = 60;
      engine.setMuted(true);
      expect(mixer.isMuted()).toBe(true);
      expect(mixer.isAudible()).toBe(false);
      expect(mixer.getGateTarget()).toBe(0);
      expect(gate.gain.events.at(-1)).toMatchObject({
        kind: 'target',
        value: 0,
        time: 60,
        tau: MIXER_GATE_TAU,
      });
      expect(inner.player.isRunning()).toBe(true);
      expect(inner.player.layers).toBe(stage);
      run(60, 61);
      expect(mixer.getBarsScheduled()).toBeGreaterThan(barsBeforeMute);
      expect(inner.player.isRunning()).toBe(true);
      expect(inner.player.layers).toBe(stage);

      // Unmute: gate opens; same stage, same clock.
      ctx.currentTime = 61;
      engine.setMuted(false);
      expect(mixer.isAudible()).toBe(true);
      expect(mixer.getGateTarget()).toBe(1);
      expect(gate.gain.events.at(-1)).toMatchObject({
        kind: 'target',
        value: 1,
        time: 61,
        tau: MIXER_GATE_TAU,
      });
      expect(inner.player.layers).toBe(stage);

      // Hidden tab: same gate path, same stage, no restart.
      ctx.currentTime = 62;
      engine.setHidden(true);
      expect(mixer.isHidden()).toBe(true);
      expect(mixer.getGateTarget()).toBe(0);
      expect(gate.gain.events.at(-1)).toMatchObject({
        kind: 'target',
        value: 0,
        time: 62,
        tau: MIXER_GATE_TAU,
      });
      expect(inner.player.isRunning()).toBe(true);
      expect(inner.player.layers).toBe(stage);
      ctx.currentTime = 63;
      engine.setHidden(false);
      expect(mixer.isAudible()).toBe(true);
      expect(gate.gain.events.at(-1)).toMatchObject({
        kind: 'target',
        value: 1,
        time: 63,
        tau: MIXER_GATE_TAU,
      });
      expect(inner.player.layers).toBe(stage);

      // Pause still works on its own gain.
      ctx.currentTime = 64;
      engine.setPaused(true);
      expect(inner.pauseGain.gain.events.at(-1)).toMatchObject({ kind: 'target', value: 0.4, time: 64 });
      engine.setPaused(false);
      expect(inner.pauseGain.gain.events.at(-1)).toMatchObject({ kind: 'target', value: 1, time: 64 });

      // Stingers duck only the layer sum. The mixer gate is untouched.
      const gateBeforeStinger = gate.gain.events.length;
      ctx.currentTime = 65;
      engine.playStinger('first');
      ctx.currentTime = 65.5;
      inner.tick();
      expect(inner.layersSum.gain.events.at(-1)).toMatchObject({ kind: 'target', value: 0.5, time: 65.5 });
      expect(gate.gain.events.length).toBe(gateBeforeStinger);
      ctx.currentTime = 67;
      inner.tick();
      expect(inner.layersSum.gain.events.at(-1)).toMatchObject({ kind: 'target', value: 1, time: 67 });
      expect(gate.gain.events.length).toBe(gateBeforeStinger);

      // Stop stops the mixer and the player; a later start is a fresh stage.
      ctx.currentTime = 67.5;
      engine.stop();
      expect(mixer.isRunning()).toBe(false);
      expect(inner.player.isRunning()).toBe(false);
      expect((stage.pad.gain as FakeParam).events.at(-1)).toMatchObject({ kind: 'target', value: 0 });
      ctx.currentTime = 68;
      engine.start();
      inner.tick();
      expect(mixer.isRunning()).toBe(true);
      expect(inner.player.isRunning()).toBe(true);
      expect(inner.player.layers).not.toBe(stage);
      expect(mixer.getLastBar()).toBeGreaterThanOrEqual(0);
    } finally {
      engine?.stop();
      restore();
    }
  });

  test('attach starts muted and hidden when the engine was gated before attach', () => {
    const restore = installAudioGlobals(new Map());
    let engine: MusicEngine | null = null;
    try {
      const ctx = new FakeContext();
      const bus = ctx.createGain();
      engine = new MusicEngine();
      engine.setMuted(true);
      engine.setHidden(true);
      engine.attach(ctx as unknown as AudioContext, bus as unknown as AudioNode);
      const mixer = engine.getMixer();
      expect(mixer).not.toBeNull();
      expect(mixer?.isMuted()).toBe(true);
      expect(mixer?.isHidden()).toBe(true);
      engine.start();
      expect(mixer?.isAudible()).toBe(false);
      expect(mixer?.getGateTarget()).toBe(0);
      engine.setMuted(false);
      expect(mixer?.isAudible()).toBe(false); // still hidden
      engine.setHidden(false);
      expect(mixer?.isAudible()).toBe(true);
      expect(mixer?.getGateTarget()).toBe(1);
    } finally {
      engine?.stop();
      restore();
    }
  });
});

// --- AudioEngine + MixDesk --------------------------------------------------

describe('AUD-013 audio engine mix desk and gain stage', () => {
  test('MixDesk is the single volume stage and saved sound settings keep their shape', async () => {
    const { engine, ctx, desk, inner, settingsEvents, counts, store, restore } = makeRunningEngine();
    try {
      // Settings and defaults are unchanged by the wiring.
      expect(engine.getSettings()).toEqual({ muted: false, music: 0.65, sfx: 0.8 });
      expect(engine.getPreset()).toBe('balanced');
      expect(engine.getMusicDestination()).toBe(inner.musicBusNode);
      // AUD-014: ambience has its own bus, separate from the effects bus.
      expect(engine.getAmbienceDestination()).toBe(inner.ambienceBusNode);
      expect(engine.getAmbienceDestination()).not.toBe(inner.sfxBusNode);

      // AudioEngine bus gains are fixed balance trims, not user volumes: the
      // only user gain stage is the MixDesk after the filters.
      expect(inner.musicBusNode.gain.value).toBeCloseTo(0.48, 9);
      expect(inner.sfxBusNode.gain.value).toBeCloseTo(0.85, 9);
      expect(inner.musicBusNode.gain.events).toHaveLength(0);
      expect(inner.sfxBusNode.gain.events).toHaveLength(0);
      expect(desk.getTargets()).toEqual({ master: 1, music: 0.65, sfx: 0.8, duck: 1 });

      // Graph: bus -> lowpass -> desk input -> desk master -> limiter -> output.
      const musicLow = inner.musicBusNode.destinations[0] as FakeFilter;
      expect(musicLow.type).toBe('lowpass');
      expect(musicLow.destinations).toContain(desk.getMusicInput());
      const sfxLow = inner.sfxBusNode.destinations[0] as FakeFilter;
      expect(sfxLow.type).toBe('lowpass');
      expect(sfxLow.destinations).toContain(desk.getSfxInput());
      const limiter = ctx.compressors[0];
      expect((desk.getOutput() as unknown as FakeGain).destinations).toContain(limiter);
      expect(limiter.destinations).toContain(ctx.destination);

      // Music volume: ramps in MixDesk, bus trim stays fixed (no double cut).
      ctx.currentTime = 1;
      engine.setMusicVolume(0.3);
      expect(JSON.parse(store.get('tycoon3d.sound.v1') ?? '{}')).toEqual({ muted: false, music: 0.3, sfx: 0.8 });
      expect(desk.getTargets().music).toBeCloseTo(0.3, 9);
      expect(desk.getLevels(1 + MIX_FADE_SECONDS).music).toBeCloseTo(0.3, 9);
      expect(inner.musicBusNode.gain.value).toBeCloseTo(0.48, 9);
      expect(inner.musicBusNode.gain.events).toHaveLength(0);
      expect(settingsEvents.at(-1)).toEqual({ muted: false, music: 0.3, sfx: 0.8 });

      // Preset: changes the balance through MixDesk and persists with the sound
      // settings (AUD-014). The three key settings object stays unchanged.
      ctx.currentTime = 2;
      engine.setPreset('musicFocus');
      expect(engine.getPreset()).toBe('musicFocus');
      expect(desk.getState().preset).toBe('musicFocus');
      expect(desk.getTargets().music).toBeCloseTo(0.3 * MIX_PRESETS.musicFocus.music, 9);
      expect(desk.getTargets().sfx).toBeCloseTo(0.8 * MIX_PRESETS.musicFocus.sfx, 9);
      const saved = JSON.parse(store.get('tycoon3d.sound.v1') ?? '{}') as Record<string, unknown>;
      expect(saved).toEqual({ muted: false, music: 0.3, sfx: 0.8, preset: 'musicFocus' });
      expect(Object.keys(saved).sort()).toEqual(['music', 'muted', 'preset', 'sfx']);
      expect(settingsEvents.at(-1)).toEqual({ muted: false, music: 0.3, sfx: 0.8 });

      // Effects volume follows the mixer's view of the same settings.
      ctx.currentTime = 3;
      engine.setSfxVolume(0.5);
      expect(JSON.parse(store.get('tycoon3d.sound.v1') ?? '{}')).toEqual({
        muted: false,
        music: 0.3,
        sfx: 0.5,
        preset: 'musicFocus',
      });
      expect(desk.getTargets().sfx).toBeCloseTo(0.5 * MIX_PRESETS.musicFocus.sfx, 9);
      expect(desk.getLevels(3 + MIX_FADE_SECONDS).sfx).toBeCloseTo(0.5 * MIX_PRESETS.musicFocus.sfx, 9);

      // Mute closes only the desk master gate; music and effects targets stay.
      ctx.currentTime = 4;
      engine.setMuted(true);
      expect(desk.getState().muted).toBe(true);
      expect(desk.getTargets().master).toBe(0);
      expect(desk.getTargets().music).toBeCloseTo(0.3, 9);
      expect(desk.getLevels(4 + MIX_FADE_SECONDS).master).toBe(0);
      expect(counts.disabled).toBe(1);
      ctx.currentTime = 4.2;
      engine.setMuted(false);
      expect(desk.getTargets().master).toBe(1);
      expect(desk.getLevels(4.2 + MIX_FADE_SECONDS).master).toBe(1);
      expect(counts.enabled).toBe(2);

      // Hidden tab closes the desk master gate and suspends the context; showing
      // it again opens only when sound is not muted.
      ctx.currentTime = 5;
      engine.setHidden(true);
      expect(ctx.suspended).toBe(1);
      expect(desk.getState().hidden).toBe(true);
      expect(desk.getTargets().master).toBe(0);
      expect(desk.getLevels(5 + MIX_FADE_SECONDS).master).toBe(0);
      ctx.currentTime = 6;
      engine.setHidden(false);
      expect(ctx.resumed).toBe(1);
      expect(desk.getState().hidden).toBe(false);
      expect(desk.getTargets().master).toBe(1);
      await Promise.resolve();
      expect(counts.enabled).toBe(3);

      // Hidden while muted and visible again while muted keeps the gate shut.
      ctx.currentTime = 7;
      engine.setMuted(true);
      ctx.currentTime = 8;
      engine.setHidden(true);
      ctx.currentTime = 9;
      engine.setHidden(false);
      await Promise.resolve();
      expect(desk.getTargets().master).toBe(0);
      ctx.currentTime = 10;
      engine.setMuted(false);
      expect(desk.getTargets().master).toBe(1);

      // A new engine reads the saved volumes, mute and preset (AUD-014).
      const reloaded = new AudioEngine();
      expect(reloaded.getSettings()).toEqual({ muted: false, music: 0.3, sfx: 0.5 });
      expect(reloaded.getPreset()).toBe('musicFocus');

      // Invalid preset names are ignored.
      engine.setPreset('nope' as MixPresetName);
      expect(engine.getPreset()).toBe('musicFocus');
    } finally {
      restore();
    }
  });

  test('informational cues duck music through MixDesk and stinger cues never double-duck', () => {
    const { engine, ctx, desk, restore } = makeRunningEngine();
    const music = new MusicEngine();
    try {
      music.setMuted(engine.isMuted());
      music.setHidden(false);
      music.attach(ctx as unknown as AudioContext, engine.getMusicDestination() as unknown as AudioNode);
      const innerMusic = music as unknown as { tick: () => void; layersSum: FakeGain };
      ctx.currentTime = 0;
      music.start();
      innerMusic.tick();

      // SFX still schedule voices through the desk's effects path.
      const oscsBefore = ctx.oscs.length;
      ctx.currentTime = 1;
      engine.play('uiClick');
      expect(ctx.oscs.length).toBeGreaterThan(oscsBefore);

      // Error cue ducks the music through MixDesk for its hold time.
      ctx.currentTime = 2;
      engine.play('error');
      expect(desk.getState().ducked).toBe(true);
      expect(desk.getTargets().music).toBeCloseTo(0.65 * MIX_PRESETS.balanced.duck, 9);
      expect(desk.getLevels(2 + DUCK_ATTACK_SECONDS).music).toBeCloseTo(0.65 * MIX_PRESETS.balanced.duck, 9);
      // MusicEngine's stinger duck stays idle for an SFX cue.
      const layersAfterCue = innerMusic.layersSum.gain.events.at(-1);
      expect(layersAfterCue?.value === 0.5 && layersAfterCue?.kind === 'target').toBe(false);
      // Human-readable check for the same fact.
      ctx.currentTime = 2.5;
      engine.tick();
      expect(desk.getState().ducked).toBe(true);
      ctx.currentTime = 3;
      engine.tick();
      expect(desk.getState().ducked).toBe(false);
      expect(desk.getLevels(3 + DUCK_RELEASE_SECONDS).music).toBeCloseTo(0.65, 9);

      // Coin is always played around reward moments that can also play a
      // stinger, so it never ducks through MixDesk.
      ctx.currentTime = 5;
      engine.play('coin');
      expect(desk.getState().ducked).toBe(false);

      // A stinger ducks only the layer sum; MixDesk stays unducked, so the same
      // stinger is never ducked twice.
      ctx.currentTime = 6;
      const gate = (music.getMixer() as unknown as { gate: FakeGain }).gate;
      const gateEvents = gate.gain.events.length;
      music.playStinger('first');
      ctx.currentTime = 6.5;
      innerMusic.tick();
      expect(innerMusic.layersSum.gain.events.at(-1)).toMatchObject({ kind: 'target', value: 0.5, time: 6.5 });
      expect(desk.getState().ducked).toBe(false);
      expect(gate.gain.events.length).toBe(gateEvents);
      ctx.currentTime = 8.5;
      innerMusic.tick();
      expect(innerMusic.layersSum.gain.events.at(-1)).toMatchObject({ kind: 'target', value: 1, time: 8.5 });

      // Alert ducks once; a blocked repeat (cooldown) does not duck again.
      ctx.currentTime = 10;
      engine.play('alert');
      expect(desk.getState().ducked).toBe(true);
      ctx.currentTime = 10.8;
      engine.tick();
      expect(desk.getState().ducked).toBe(false);
      ctx.currentTime = 10.9;
      engine.play('alert');
      expect(desk.getState().ducked).toBe(false);
    } finally {
      music.stop();
      restore();
    }
  });
});

// --- Ambience driven from live simulation -----------------------------------

describe('AUD-013 ambience wiring', () => {
  test('beds follow live sim state every frame, fade smoothly and stay silent behind mute and hidden', () => {
    const restore = installAudioGlobals(new Map());
    try {
      const ctx = new FakeContext();
      const bus = ctx.createGain();
      const controller = new AmbienceCues({
        ctx,
        destination: bus,
        noise: 'noise-buffer',
        muted: false,
        hidden: false,
      });
      const simA = Simulation.newGame(20261217);
      const simB = Simulation.newGame(20261217);
      const before = JSON.stringify(simA.state);
      expect(before).toBe(JSON.stringify(simB.state));

      controller.start(0);
      const first = controller.update(simA.state, 0);
      expect(controller.getState()).toEqual(first);
      expect(first.levels.night).toBe(1); // tick 0 is night
      expect(first.nearestTown).not.toBeNull();
      expect(controller.getTargets()).toEqual(first.levels);
      expect(JSON.stringify(simA.state)).toBe(before);

      // Advance both simulations together and update the beds every frame.
      for (let i = 0; i < 25; i++) {
        simA.tick();
        simB.tick();
        controller.update(simA.state, 1 + i * 0.1);
        expect(JSON.stringify(simA.state)).toBe(JSON.stringify(simB.state));
      }
      expect(simA.state.day).toBe(1);
      expect(simA.state.tickInDay).toBe(5); // dawn
      const live = controller.getState();
      expect(live?.phase).toBe('dawn');
      expect(live?.levels.night).toBe(0.5);
      expect(controller.getTargets()).toEqual(live?.levels);
      // Beds fade toward the live targets instead of stepping.
      const levels = controller.getLevels(3.5);
      for (const cue of ['night', 'town', 'industry', 'water'] as const) {
        expect(levels[cue]).toBeGreaterThanOrEqual(0);
        expect(levels[cue]).toBeLessThanOrEqual(1);
      }

      // Four beds run: three noise beds + two industry hum oscillators.
      expect(ctx.sources.length).toBe(3);
      expect(ctx.sources.every((s) => s.startedAt === 0 && s.loop)).toBe(true);
      expect(ctx.oscs.length).toBe(2);

      // Mute and hidden close the gate targets without changing the mix.
      const targets = controller.getTargets();
      controller.setMuted(true);
      expect(controller.isMuted()).toBe(true);
      expect(controller.isAudible()).toBe(false);
      expect(controller.getGateTarget()).toBe(0);
      expect(controller.getTargets()).toEqual(targets);
      controller.setMuted(false);
      expect(controller.getGateTarget()).toBe(1);
      controller.setHidden(true);
      expect(controller.isHidden()).toBe(true);
      expect(controller.isAudible()).toBe(false);
      expect(controller.getGateTarget()).toBe(0);
      controller.setHidden(false);
      expect(controller.getGateTarget()).toBe(1);

      controller.stop(10);
      expect(controller.isRunning()).toBe(false);
      for (const src of ctx.sources) expect(src.stoppedAt).not.toBeNull();
      for (const osc of ctx.oscs) expect(osc.stoppedAt).toBeCloseTo(10.12, 9);
    } finally {
      restore();
    }
  });
});

// --- installAudio wiring (static) -------------------------------------------

describe('AUD-013 installAudio wiring', () => {
  test('music and ambience start on enable; mute and hidden gate instead of stopping; frame drives ambience and presets', () => {
    const src = stripComments(read('../../src/audio/installAudio.ts'));

    // Music and ambience start on the first enable; nothing stops the loop on
    // mute or a hidden tab.
    expect(src).toMatch(/engine\.onEnable\s*=\s*\(\)\s*=>\s*\{[\s\S]*?music\.start\(\);[\s\S]*?ambience\?\.start\(\);/);
    expect(src).not.toMatch(/music\.stop\(\)/);
    expect(src).not.toMatch(/engine\.onDisable/);

    // Context creation sets initial gates and builds the ambience on the
    // effects bus with a loopable noise buffer.
    expect(src).toMatch(
      /music\.setMuted\(engine\.isMuted\(\)\);\s*music\.setHidden\(hidden\);\s*music\.attach\(ctx, musicBus\);/,
    );
    expect(src).toMatch(/engine\.getAmbienceDestination\(\)/);
    expect(src).toMatch(/new AmbienceCues\(\{[\s\S]*?noise: createNoiseBuffer\(ctx\),[\s\S]*?muted: engine\.isMuted\(\),\s*hidden,/);

    // Mute and visibility handlers close and open the gates.
    expect(src).toMatch(/engine\.setMuted\(muted\);[\s\S]*?music\.setMuted\(muted\);[\s\S]*?ambience\?\.setMuted\(muted\);/);
    expect(src).toMatch(
      /hidden = document\.hidden;[\s\S]*?engine\.setHidden\(hidden\);[\s\S]*?music\.setHidden\(hidden\);[\s\S]*?ambience\?\.setHidden\(hidden\);/,
    );

    // Frame loop: duck release tick, director, then live-sim ambience update.
    expect(src).toMatch(
      /engine\.tick\(\);[\s\S]*?director\.update\(readPaused\(\)\);[\s\S]*?ambience\?\.update\(sim\.state\);/,
    );

    // Preset picker stays in sync with the Sound controls.
    expect(src).toMatch(/id = 'sound-preset'|id: 'sound-preset'|'sound-preset'/);
    expect(src).toMatch(/MIX_PRESET_NAMES/);
    expect(src).toMatch(/presetSelect\.addEventListener\('change'[\s\S]*?engine\.setPreset\(/);
    expect(src).toMatch(/presetSelect\.value = engine\.getPreset\(\);/);
  });
});
