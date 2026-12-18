import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AudioEngine } from '../../src/audio/audioEngine';
import {
  CROSSFADE_STEPS,
  DEFAULT_TRACK_MODE,
  RADIO_CROSSFADE_SECONDS,
  RADIO_LOOPS_PER_TRACK,
  TRACK_MODE_LABELS,
  TRACK_MODES,
  equalPowerCrossfade,
  isTrackMode,
  nextTrackForMode,
  type MusicContextLike,
  type MusicFilterLike,
  type MusicGainLike,
  type MusicOscLike,
  type MusicPannerLike,
  type MusicParamLike,
  type MusicSourceLike,
  type TrackMode,
} from '../../src/audio/musicLayers';
import { MusicMixer, type MixerEvent } from '../../src/audio/musicMixer';
import {
  TRACKS,
  TRACK_IDS,
  barSecondsForTrack,
  targetsForTrackBar,
  type MusicTrackId,
} from '../../src/audio/musicTracks';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

// --- Compact fake Web Audio graph -------------------------------------------

interface ParamEvent {
  kind: 'set' | 'linear' | 'exp' | 'target';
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
    this.events = this.events.filter((e) => e.time < time);
    return this;
  }
  cancelAndHoldAtTime(time: number): unknown {
    this.events = this.events.filter((e) => e.time < time);
    return this;
  }
}

class FakeGain implements MusicGainLike {
  gain = new FakeParam();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class FakeOsc implements MusicOscLike {
  type: OscillatorType = 'sine';
  frequency = new FakeParam();
  detune = new FakeParam();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  start(): void {}
  stop(): void {}
}

class FakeFilter implements MusicFilterLike {
  type: BiquadFilterType = 'lowpass';
  frequency = new FakeParam();
  Q = new FakeParam();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class FakePanner implements MusicPannerLike {
  pan = new FakeParam();
  connect(destination: unknown): unknown {
    return destination;
  }
}

class FakeSource implements MusicSourceLike {
  buffer: unknown = null;
  loop = false;
  connect(destination: unknown): unknown {
    return destination;
  }
  start(): void {}
  stop(): void {}
}

class FakeContext {
  currentTime = 0;
  sampleRate = 48000;
  gains: FakeGain[] = [];
  oscs: FakeOsc[] = [];
  filters: FakeFilter[] = [];
  panners: FakePanner[] = [];
  sources: FakeSource[] = [];
  createGain(): FakeGain {
    const gain = new FakeGain();
    this.gains.push(gain);
    return gain;
  }
  createOscillator(): FakeOsc {
    const osc = new FakeOsc();
    this.oscs.push(osc);
    return osc;
  }
  createBiquadFilter(): FakeFilter {
    const filter = new FakeFilter();
    this.filters.push(filter);
    return filter;
  }
  createStereoPanner(): FakePanner {
    const panner = new FakePanner();
    this.panners.push(panner);
    return panner;
  }
  createBufferSource(): FakeSource {
    const source = new FakeSource();
    this.sources.push(source);
    return source;
  }
  createConvolver(): { buffer: unknown; connect(destination: unknown): unknown } {
    return { buffer: null, connect: (destination: unknown) => destination };
  }
  createBuffer(
    _channels: number,
    length: number,
    sampleRate: number,
  ): { getChannelData(): Float32Array; length: number; sampleRate: number } {
    return { getChannelData: () => new Float32Array(length), length, sampleRate };
  }
}

function run(ctx: FakeContext, mixer: MusicMixer, from: number, to: number, step = 0.1): void {
  const steps = Math.max(1, Math.ceil((to - from) / step));
  for (let i = 0; i <= steps; i += 1) {
    const t = from + (i * step);
    ctx.currentTime = Math.min(to, t);
    mixer.update(ctx.currentTime);
  }
}

function mockStorage(): Storage {
  const store = new Map<string, string>();
  return {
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
  } as Storage;
}

// --- Pure radio helpers ------------------------------------------------------

describe('AUD-022 pure radio helpers', () => {
  test('modes, labels, defaults and crossfade length are defined', () => {
    expect(TRACK_MODES).toEqual(['single', 'inOrder', 'shuffle']);
    expect(DEFAULT_TRACK_MODE).toBe('single');
    expect(TRACK_MODE_LABELS.single).toBe('Single track');
    expect(TRACK_MODE_LABELS.inOrder).toBe('In order');
    expect(TRACK_MODE_LABELS.shuffle).toBe('Shuffle');
    for (const mode of TRACK_MODES) expect(isTrackMode(mode)).toBe(true);
    for (const bad of ['radio', '', null, undefined, 3, {}]) expect(isTrackMode(bad)).toBe(false);
    expect(RADIO_LOOPS_PER_TRACK).toBeGreaterThanOrEqual(1);
    expect(RADIO_CROSSFADE_SECONDS).toBeGreaterThanOrEqual(1.5);
    expect(RADIO_CROSSFADE_SECONDS).toBeLessThanOrEqual(2);
  });

  test('single keeps the track, inOrder follows TRACK_IDS and wraps, shuffle never repeats', () => {
    expect(nextTrackForMode('capital', 'single')).toBe('capital');
    expect(nextTrackForMode('sunday', 'single')).toBe('sunday');

    expect(nextTrackForMode('capital', 'inOrder')).toBe('harbor');
    expect(nextTrackForMode('harbor', 'inOrder')).toBe('night');
    expect(nextTrackForMode('night', 'inOrder')).toBe('boogie');
    expect(nextTrackForMode('boogie', 'inOrder')).toBe('sunday');
    expect(nextTrackForMode('sunday', 'inOrder')).toBe('capital');

    for (const current of TRACK_IDS) {
      const seen = new Set<MusicTrackId>();
      for (let i = 0; i < 64; i += 1) {
        const r = i / 64;
        const next = nextTrackForMode(current, 'shuffle', () => r);
        expect(next).not.toBe(current);
        expect(TRACK_IDS).toContain(next);
        seen.add(next);
      }
      expect(seen.size).toBe(TRACK_IDS.length - 1);
      // Out-of-range random values stay safe and never pick the current track.
      expect(nextTrackForMode(current, 'shuffle', () => -1)).not.toBe(current);
      expect(nextTrackForMode(current, 'shuffle', () => 1)).not.toBe(current);
      expect(nextTrackForMode(current, 'shuffle', () => Number.NaN)).not.toBe(current);
    }
  });

  test('equal-power crossfade keeps steady power and spans 0..1', () => {
    expect(equalPowerCrossfade(0)).toEqual({ out: 1, in: 0 });
    const end = equalPowerCrossfade(1);
    expect(end.out).toBeCloseTo(0, 12);
    expect(end.in).toBeCloseTo(1, 12);
    expect(equalPowerCrossfade(-3)).toEqual({ out: 1, in: 0 });
    expect(equalPowerCrossfade(5).in).toBeCloseTo(1, 12);
    expect(equalPowerCrossfade(Number.NaN)).toEqual({ out: 1, in: 0 });
    let lastOut = 1;
    let lastIn = 0;
    for (let i = 0; i <= CROSSFADE_STEPS; i += 1) {
      const p = i / CROSSFADE_STEPS;
      const { out, in: inc } = equalPowerCrossfade(p);
      expect(out * out + inc * inc).toBeCloseTo(1, 10);
      expect(out).toBeLessThanOrEqual(lastOut + 1e-12);
      expect(inc).toBeGreaterThanOrEqual(lastIn - 1e-12);
      lastOut = out;
      lastIn = inc;
    }
  });
});

// --- Mixer radio rotation and crossfade -------------------------------------

describe('AUD-022 mixer radio rotation', () => {
  function makeRadioMixer(overrides: Partial<ConstructorParameters<typeof MusicMixer>[0]> = {}) {
    const ctx = new FakeContext();
    const events: MixerEvent[] = [];
    const mixer = new MusicMixer({
      ctx: ctx as unknown as MusicContextLike,
      destination: 'music-bus',
      noise: {},
      state: 'work',
      track: 'capital',
      mode: 'inOrder',
      loopsPerTrack: 1,
      onEvent: (e) => events.push(e),
      ...overrides,
    });
    const gate = ctx.gains[0];
    return { ctx, mixer, events, gate };
  }

  test('inOrder waits one full loop, then starts the next track on its bar line with an equal-power crossfade', () => {
    const { ctx, mixer, events, gate } = makeRadioMixer();
    const capital = TRACKS.capital;
    const harbor = TRACKS.harbor;
    const barSeconds = barSecondsForTrack(capital);
    const handoffTime = 16 * barSeconds; // capital has 16 bars, one full loop
    const oldPlayer = mixer.getPlayer();

    mixer.start(0);
    run(ctx, mixer, 0, handoffTime + barSecondsForTrack(harbor) + 0.6, 0.1);

    expect(mixer.getMode()).toBe('inOrder');
    expect(mixer.getLoopsPerTrack()).toBe(1);
    expect(mixer.getRotations()).toBe(1);
    expect(mixer.getTrackId()).toBe('harbor');
    expect(oldPlayer.isRunning()).toBe(false);
    expect(mixer.getPlayer()).not.toBe(oldPlayer);
    expect(mixer.getPlayer().isRunning()).toBe(true);
    expect(mixer.isRunning()).toBe(true);

    // The old track plays bars 0..15 and no bar 16 is scheduled on it.
    const bars = events.filter((e): e is Extract<MixerEvent, { type: 'bar' }> => e.type === 'bar');
    const firstTrack = bars.filter((b) => b.time < handoffTime - 1e-9);
    expect(firstTrack.length).toBe(16);
    expect(firstTrack[0].bar).toBe(0);
    expect(firstTrack[15].bar).toBe(15);
    expect(firstTrack[15].loopBar).toBe(15);
    expect(firstTrack.every((b) => b.time < handoffTime - 1e-9)).toBe(true);

    // Track handoff event and the new track's bar 0 start exactly on the bar line.
    const trackEvents = events.filter((e): e is Extract<MixerEvent, { type: 'track' }> => e.type === 'track');
    expect(trackEvents).toHaveLength(1);
    expect(trackEvents[0].track).toBe('harbor');
    expect(trackEvents[0].bar).toBe(0);
    expect(trackEvents[0].time).toBeCloseTo(handoffTime, 6);
    const after = bars.filter((b) => b.time >= handoffTime - 1e-6);
    expect(after.length).toBeGreaterThanOrEqual(1);
    expect(after[0].bar).toBe(0);
    expect(after[0].loopBar).toBe(0);
    expect(after[0].time).toBeCloseTo(handoffTime, 6);
    expect(after[0].state).toBe('work');
    expect(after[0].targets).toEqual(targetsForTrackBar(harbor, 'work', 0));
    expect(after[1].time - after[0].time).toBeCloseTo(barSecondsForTrack(harbor), 6);

    // Two deck gains feed the gate: old fades out, new fades in, equal power.
    const decks = ctx.gains.filter((g) => g !== gate && g.destinations.includes(gate));
    expect(decks).toHaveLength(2);
    const oldDeck = decks.find((g) => g.gain.events.some((e) => e.kind === 'set' && Math.abs(e.time - handoffTime) < 1e-6 && e.value === 1));
    const newDeck = decks.find((g) => g.gain.events.some((e) => e.kind === 'set' && Math.abs(e.time - handoffTime) < 1e-6 && e.value === 0));
    expect(oldDeck).toBeDefined();
    expect(newDeck).toBeDefined();
    const oldRamps = oldDeck!.gain.events.filter((e) => e.kind === 'linear' && e.time >= handoffTime - 1e-9);
    const newRamps = newDeck!.gain.events.filter((e) => e.kind === 'linear' && e.time >= handoffTime - 1e-9);
    expect(oldRamps.length).toBe(CROSSFADE_STEPS);
    expect(newRamps.length).toBe(CROSSFADE_STEPS);
    expect(oldRamps[0].time).toBeCloseTo(handoffTime + RADIO_CROSSFADE_SECONDS / CROSSFADE_STEPS, 9);
    expect(oldRamps[oldRamps.length - 1].time).toBeCloseTo(handoffTime + RADIO_CROSSFADE_SECONDS, 9);
    const span = oldRamps[oldRamps.length - 1].time - handoffTime;
    expect(span).toBeGreaterThanOrEqual(1.5);
    expect(span).toBeLessThanOrEqual(2);
    expect(oldRamps[0].value).toBeLessThan(1);
    expect(oldRamps[oldRamps.length - 1].value).toBeCloseTo(0, 10);
    expect(newRamps[0].value).toBeGreaterThan(0);
    expect(newRamps[newRamps.length - 1].value).toBeCloseTo(1, 10);
    for (let i = 0; i < CROSSFADE_STEPS; i += 1) {
      expect(oldRamps[i].time).toBeCloseTo(newRamps[i].time, 9);
      expect(oldRamps[i].value * oldRamps[i].value + newRamps[i].value * newRamps[i].value).toBeCloseTo(1, 9);
    }
  });

  test('shuffle picks another track and never repeats the current one', () => {
    const { ctx, mixer, events } = makeRadioMixer({ mode: 'shuffle', random: () => 0 });
    const barSeconds = barSecondsForTrack(TRACKS.capital);
    mixer.start(0);
    run(ctx, mixer, 0, 16 * barSeconds + 0.6, 0.1);
    expect(mixer.getRotations()).toBe(1);
    expect(mixer.getTrackId()).not.toBe('capital');
    expect(TRACK_IDS).toContain(mixer.getTrackId());
    expect(mixer.getTrackId()).toBe('harbor'); // rng 0 picks the first other track
    expect(events.filter((e) => e.type === 'track')).toHaveLength(1);
  });

  test('single mode keeps the chosen track through the loop and never rotates', () => {
    const { ctx, mixer, events } = makeRadioMixer({ mode: 'single', loopsPerTrack: 1 });
    const barSeconds = barSecondsForTrack(TRACKS.capital);
    const oldPlayer = mixer.getPlayer();
    mixer.start(0);
    run(ctx, mixer, 0, 17 * barSeconds + 0.2, 0.1);
    expect(mixer.getRotations()).toBe(0);
    expect(mixer.getTrackId()).toBe('capital');
    expect(mixer.getPlayer()).toBe(oldPlayer);
    expect(oldPlayer.isRunning()).toBe(true);
    const bars = events.filter((e): e is Extract<MixerEvent, { type: 'bar' }> => e.type === 'bar');
    expect(bars.some((b) => b.bar === 16 && b.loopBar === 0)).toBe(true);
    // Single mode keeps the direct player-to-gate wiring (no deck gain between them).
    const layerGain = mixer.getPlayer().layers.pad as unknown as FakeGain;
    expect(layerGain.destinations).toContain(ctx.gains[0]);
  });

  test('state, mute and hidden gates keep working across the radio handoff', () => {
    const { ctx, mixer, events, gate } = makeRadioMixer({ mode: 'inOrder', loopsPerTrack: 1, muted: true });
    const barSeconds = barSecondsForTrack(TRACKS.capital);
    const handoffTime = 16 * barSeconds;
    mixer.start(0);
    expect(mixer.getGateTarget()).toBe(0);
    expect(mixer.isAudible()).toBe(false);

    // Change state before the handoff: the new track's bar 0 must use it.
    ctx.currentTime = 0.5;
    mixer.update(0.5);
    mixer.setState('drive');
    expect(mixer.getState()).toBe('drive');
    run(ctx, mixer, 0.6, handoffTime + 0.3, 0.1);

    expect(mixer.getTrackId()).toBe('harbor');
    expect(mixer.getGateTarget()).toBe(0);
    expect(mixer.isAudible()).toBe(false);
    const after = events.filter(
      (e): e is Extract<MixerEvent, { type: 'bar' }> => e.type === 'bar' && e.time >= handoffTime - 1e-6,
    );
    expect(after.length).toBeGreaterThanOrEqual(1);
    expect(after[0].state).toBe('drive');
    expect(after[0].targets).toEqual(targetsForTrackBar(TRACKS.harbor, 'drive', 0));

    // Mute state kept: unmute opens the gate, hidden closes it, both without restarting.
    const playerAfterHandoff = mixer.getPlayer();
    mixer.setMuted(false);
    expect(mixer.getGateTarget()).toBe(1);
    expect(mixer.isAudible()).toBe(true);
    const gateEvents = events.filter((e): e is Extract<MixerEvent, { type: 'gate' }> => e.type === 'gate');
    expect(gateEvents.at(-1)).toMatchObject({ target: 1, reason: 'unmute' });
    mixer.setHidden(true);
    expect(mixer.getGateTarget()).toBe(0);
    expect(mixer.isHidden()).toBe(true);
    expect(mixer.getPlayer()).toBe(playerAfterHandoff);
    expect(mixer.getPlayer().isRunning()).toBe(true);
    mixer.setHidden(false);
    expect(mixer.getGateTarget()).toBe(1);
    expect(gate.gain.events.some((e) => e.kind === 'target' && e.value === 0)).toBe(true);

    // Stop after the handoff clears the decks and closes the gate cleanly.
    mixer.stop();
    expect(mixer.isRunning()).toBe(false);
    expect(mixer.getGateTarget()).toBe(0);
    expect(mixer.getPlayer().isRunning()).toBe(false);
  });

  test('setTrack in radio mode crossfades to the chosen track at once; setMode switches wiring cleanly', () => {
    const { ctx, mixer, events } = makeRadioMixer({ mode: 'inOrder', loopsPerTrack: 2 });
    mixer.start(0);
    run(ctx, mixer, 0, 0.5, 0.1);
    const before = mixer.getPlayer();
    const now = ctx.currentTime;
    mixer.setTrack('night');
    expect(mixer.getTrackId()).toBe('night');
    expect(mixer.getPlayer()).not.toBe(before);
    run(ctx, mixer, now + 0.1, now + 2.0, 0.1);
    const trackEvents = events.filter((e): e is Extract<MixerEvent, { type: 'track' }> => e.type === 'track');
    expect(trackEvents.at(-1)?.track).toBe('night');
    expect(trackEvents.at(-1)?.time).toBeCloseTo(now + 0.12, 6);
    expect(mixer.getRotations()).toBe(1);

    // Mode change to shuffle keeps radio wiring; switching to single restarts on direct gate wiring.
    const radioPlayer = mixer.getPlayer();
    mixer.setMode('shuffle');
    expect(mixer.getMode()).toBe('shuffle');
    expect(mixer.getPlayer()).toBe(radioPlayer);
    mixer.setMode('single');
    expect(mixer.getMode()).toBe('single');
    expect(mixer.getPlayer()).not.toBe(radioPlayer);
    expect(mixer.getPlayer().isRunning()).toBe(true);
    expect(mixer.isRunning()).toBe(true);
    ctx.currentTime += 0.2;
    mixer.update(ctx.currentTime);
    expect(mixer.getPlayer().getTrackId()).toBe('night');
    // Invalid modes are ignored.
    mixer.setMode('radio' as TrackMode);
    expect(mixer.getMode()).toBe('single');
  });
});

// --- Engine and persistence --------------------------------------------------

describe('AUD-022 settings, engine and Sound panel wiring', () => {
  test('track mode saves with the sound settings, omits the default, and old saves load single', () => {
    const storage = mockStorage();
    const previous = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    try {
      const engine = new AudioEngine();
      expect(engine.getMusicTrackMode()).toBe('single');
      expect(engine.getMusicTrack()).toBe('capital');

      // Default mode stays out of the saved JSON.
      engine.setMusicVolume(0.3);
      expect(JSON.parse(storage.getItem('tycoon3d.sound.v1') ?? '{}')).toEqual({ muted: false, music: 0.3, sfx: 0.8 });

      engine.setMusicTrackMode('shuffle');
      expect(engine.getMusicTrackMode()).toBe('shuffle');
      expect(JSON.parse(storage.getItem('tycoon3d.sound.v1') ?? '{}')).toEqual({
        muted: false,
        music: 0.3,
        sfx: 0.8,
        trackMode: 'shuffle',
      });
      const reloaded = new AudioEngine();
      expect(reloaded.getMusicTrackMode()).toBe('shuffle');
      expect(reloaded.getSettings()).toEqual({ muted: false, music: 0.3, sfx: 0.8 });

      // Mode and track combine and restore together.
      engine.setMusicTrack('boogie');
      engine.setMusicTrackMode('inOrder');
      const both = new AudioEngine();
      expect(both.getMusicTrack()).toBe('boogie');
      expect(both.getMusicTrackMode()).toBe('inOrder');
      const saved = JSON.parse(storage.getItem('tycoon3d.sound.v1') ?? '{}') as Record<string, unknown>;
      expect(saved).toEqual({ muted: false, music: 0.3, sfx: 0.8, track: 'boogie', trackMode: 'inOrder' });

      // Back to single drops trackMode, back to capital drops track.
      both.setMusicTrackMode('single');
      both.setMusicTrack('capital');
      expect(JSON.parse(storage.getItem('tycoon3d.sound.v1') ?? '{}')).toEqual({ muted: false, music: 0.3, sfx: 0.8 });

      // Invalid modes are ignored.
      both.setMusicTrackMode('radio' as TrackMode);
      expect(both.getMusicTrackMode()).toBe('single');

      // Old saves with a track but no trackMode load single.
      storage.setItem('tycoon3d.sound.v1', JSON.stringify({ muted: false, music: 0.5, sfx: 0.6, track: 'harbor' }));
      const old = new AudioEngine();
      expect(old.getMusicTrack()).toBe('harbor');
      expect(old.getMusicTrackMode()).toBe('single');

      // Unknown saved modes fall back to single.
      storage.setItem(
        'tycoon3d.sound.v1',
        JSON.stringify({ muted: true, music: 0.4, sfx: 0.5, track: 'sunday', trackMode: 'radio' }),
      );
      const future = new AudioEngine();
      expect(future.getMusicTrack()).toBe('sunday');
      expect(future.getMusicTrackMode()).toBe('single');

      // Settings change callback still fires with the plain volume shape.
      let notified = 0;
      old.onSettingsChange = () => {
        notified += 1;
      };
      old.setMusicTrackMode('inOrder');
      expect(notified).toBe(1);
    } finally {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    }
  });

  test('MusicEngine keeps and forwards the track mode before and after attach', async () => {
    const realMusic = (await import('../../src/audio/music.ts?realradio')) as typeof import('../../src/audio/music');
    const g = globalThis as unknown as {
      window?: { setInterval: typeof setInterval; clearInterval: typeof clearInterval };
    };
    const previousWindow = g.window;
    if (!g.window) g.window = { setInterval, clearInterval };
    let engine: InstanceType<typeof realMusic.MusicEngine> | null = null;
    try {
      const ctx = new FakeContext();
      const bus = 'music-bus';
      engine = new realMusic.MusicEngine();
      expect(engine.getTrackMode()).toBe('single');
      engine.setTrackMode('radio' as TrackMode);
      expect(engine.getTrackMode()).toBe('single');
      engine.setTrackMode('inOrder');
      expect(engine.getTrackMode()).toBe('inOrder');
      engine.attach(ctx as unknown as AudioContext, bus as unknown as AudioNode);
      const mixer = engine.getMixer();
      expect(mixer).not.toBeNull();
      expect(mixer?.getMode()).toBe('inOrder');
      engine.setTrackMode('shuffle');
      expect(mixer?.getMode()).toBe('shuffle');
      expect(engine.getTrackMode()).toBe('shuffle');
      engine.setTrackMode('single');
      expect(mixer?.getMode()).toBe('single');
      engine.setTrack('night');
      expect(mixer?.getTrackId()).toBe('night');
      engine.stop();
    } finally {
      engine?.stop();
      if (previousWindow === undefined) delete g.window;
      else g.window = previousWindow;
    }
  });

  test('Sound panel has a saved Track mode picker and styles its blurb', () => {
    const src = stripComments(read('../../src/audio/installAudio.ts'));
    const css = read('../../src/audio/audio.css');

    expect(src).toContain("modeSelect.id = 'sound-track-mode';");
    expect(src).toContain("modeLabel.textContent = 'Track mode';");
    expect(src).toMatch(/for \(const mode of TRACK_MODES\)\s*\{/);
    expect(src).toContain('opt.value = mode;');
    expect(src).toContain('opt.textContent = TRACK_MODE_LABELS[mode];');
    expect(src).toContain('modeSelect.append(opt);');
    expect(src).toContain("modeBlurb.className = 'sound-note sound-radio-blurb';");
    expect(src).toMatch(/panel\.append\(modeRow\);/);
    expect(src).toContain('modeSelect.value = engine.getMusicTrackMode();');
    expect(src).toMatch(
      /modeSelect\.addEventListener\('change',\s*\(\)\s*=>\s*\{\s*engine\.setMusicTrackMode\(modeSelect\.value as TrackMode\);\s*applyMusicRadio\(engine\.getMusicTrackMode\(\)\);\s*engine\.play\('uiClick'\);\s*\}\);/,
    );
    // Saved mode is applied when the AudioContext is created, before attach.
    expect(src).toMatch(
      /applyMusicRadio\(engine\.getMusicTrackMode\(\)\);\s*applyMusicTrack\(engine\.getMusicTrack\(\)\);\s*music\.setMuted\(engine\.isMuted\(\)\);\s*music\.setHidden\(hidden\);\s*music\.attach\(ctx, musicBus\);/,
    );
    // Picker order: track, track mode, mix preset.
    expect(src.indexOf("trackSelect.id = 'sound-track';")).toBeGreaterThan(-1);
    expect(src.indexOf("modeSelect.id = 'sound-track-mode';")).toBeGreaterThan(src.indexOf("trackSelect.id = 'sound-track';"));
    expect(src.indexOf("presetSelect.id = 'sound-preset';")).toBeGreaterThan(src.indexOf("modeSelect.id = 'sound-track-mode';"));
    // Style rule for the new blurb.
    const minCss = css.replace(/\s+/g, ' ');
    expect(minCss).toContain('#sound-panel .sound-radio-blurb');
  });
});
