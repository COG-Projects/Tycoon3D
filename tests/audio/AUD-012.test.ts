import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_DUCK_HOLD_SECONDS,
  DEFAULT_MIX_STATE,
  DUCK_ATTACK_SECONDS,
  DUCK_RELEASE_SECONDS,
  MIX_FADE_SECONDS,
  MIX_PRESETS,
  MIX_PRESET_NAMES,
  MixDesk,
  createMixState,
  isMixPreset,
  mixLevels,
  normalizeMixState,
  serializeMixState,
  withMixDucked,
  withMixHidden,
  withMixMuted,
  withMixPreset,
  withMixVolumes,
  type MixEvent,
  type MixPresetName,
  type MixState,
} from '../../src/audio/mixPresets';
import type {
  MusicContextLike,
  MusicFilterLike,
  MusicGainLike,
  MusicOscLike,
  MusicPannerLike,
  MusicParamLike,
  MusicSourceLike,
} from '../../src/audio/musicLayers';

// --- Fake Web Audio graph ---------------------------------------------------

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
  setTargetAtTime(value: number, time: number, _timeConstant: number): unknown {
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
  connect(destination: unknown): unknown {
    return destination;
  }
  start(_when: number): void {}
  stop(_when: number): void {}
}

class FakeFilter implements MusicFilterLike {
  type: BiquadFilterType = 'lowpass';
  frequency = new FakeParam();
  Q = new FakeParam();
  connect(destination: unknown): unknown {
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
  start(_when: number, _offset?: number): void {}
  stop(_when: number): void {}
}

class FakeContext implements MusicContextLike {
  currentTime = 0;
  sampleRate = 48000;
  gains: FakeGain[] = [];
  createGain(): MusicGainLike {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createOscillator(): MusicOscLike {
    return new FakeOsc();
  }
  createBiquadFilter(): MusicFilterLike {
    return new FakeFilter();
  }
  createStereoPanner(): MusicPannerLike {
    return new FakePanner();
  }
  createBufferSource(): MusicSourceLike {
    return new FakeSource();
  }
}

// --- Helpers ----------------------------------------------------------------

type RampEvent = Extract<MixEvent, { type: 'ramp' }>;
type DuckEvent = Extract<MixEvent, { type: 'duck' }>;

const rampEvents = (events: MixEvent[], param?: 'master' | 'music' | 'sfx'): RampEvent[] =>
  events.filter(
    (e): e is RampEvent => e.type === 'ramp' && (param === undefined || e.param === param),
  );
const duckEvents = (events: MixEvent[]): DuckEvent[] =>
  events.filter((e): e is DuckEvent => e.type === 'duck');

function makeDesk(state?: Partial<MixState>) {
  const ctx = new FakeContext();
  const events: MixEvent[] = [];
  const desk = new MixDesk({
    ctx,
    destination: 'mix-out',
    state,
    onEvent: (event) => events.push(event),
  });
  const master = ctx.gains[0];
  const music = ctx.gains[1];
  const sfx = ctx.gains[2];
  return { ctx, desk, events, master, music, sfx };
}

// Gain changes must only be smooth linear ramps: every linear ramp is preceded
// by a set at its start time, lasts one of the mix fade times, and is pinned
// at the target value afterwards. Every value stays inside 0..1 (no clipping).
function assertSmoothRamps(gains: FakeGain[]): void {
  const minFade = Math.min(MIX_FADE_SECONDS, DUCK_ATTACK_SECONDS);
  const maxFade = DUCK_RELEASE_SECONDS;
  for (const g of gains) {
    const ev = g.gain.events.filter((e) => e.kind === 'set' || e.kind === 'linear');
    if (ev.length === 0) continue;
    for (const e of ev) {
      expect(e.value).toBeGreaterThanOrEqual(0);
      expect(e.value).toBeLessThanOrEqual(1);
    }
    let prevTime = -Infinity;
    let lastLinearValue: number | null = null;
    let lastLinearTime = -Infinity;
    for (let i = 0; i < ev.length; i++) {
      const e = ev[i];
      expect(e.time).toBeGreaterThanOrEqual(prevTime - 1e-9);
      if (e.kind === 'linear') {
        const prev = ev[i - 1];
        expect(prev.kind).toBe('set');
        const duration = e.time - prev.time;
        expect(duration).toBeGreaterThanOrEqual(minFade - 1e-9);
        expect(duration).toBeLessThanOrEqual(maxFade + 1e-9);
        lastLinearValue = e.value;
        lastLinearTime = e.time;
      } else if (lastLinearValue !== null && Math.abs(e.time - lastLinearTime) <= 0.01) {
        expect(e.value).toBeCloseTo(lastLinearValue, 9);
      }
      prevTime = e.time;
    }
  }
}

// --- Pure presets and mix state ---------------------------------------------

describe('AUD-012 mix presets and pure state', () => {
  test('named presets balance music and effects, respect volumes, mute and hidden, and never clip', () => {
    expect([...MIX_PRESET_NAMES]).toEqual(['balanced', 'musicFocus', 'effectsFocus', 'quiet']);
    for (const name of MIX_PRESET_NAMES) {
      const preset = MIX_PRESETS[name];
      expect(preset.name).toBe(name);
      expect(preset.label.length).toBeGreaterThan(0);
      expect(preset.music).toBeGreaterThan(0);
      expect(preset.music).toBeLessThanOrEqual(1);
      expect(preset.sfx).toBeGreaterThan(0);
      expect(preset.sfx).toBeLessThanOrEqual(1);
      expect(preset.duck).toBeGreaterThan(0);
      expect(preset.duck).toBeLessThan(1);
      expect(isMixPreset(name)).toBe(true);
    }
    expect(isMixPreset('balanced')).toBe(true);
    expect(isMixPreset('loud')).toBe(false);
    expect(isMixPreset(null)).toBe(false);
    expect(isMixPreset(3)).toBe(false);

    const base = createMixState();
    expect(base).toEqual({
      preset: 'balanced',
      musicVolume: 0.65,
      sfxVolume: 0.8,
      muted: false,
      hidden: false,
      ducked: false,
    });
    expect(DEFAULT_MIX_STATE).toEqual(base);
    const baseLevels = mixLevels(base);
    expect(baseLevels).toEqual({ master: 1, music: 0.65, sfx: 0.8, duck: 1 });
    expect(mixLevels(base)).toEqual(baseLevels);

    // Presets balance music and effects against the same user volumes.
    const musicFocus = mixLevels(withMixPreset(base, 'musicFocus'));
    const effectsFocus = mixLevels(withMixPreset(base, 'effectsFocus'));
    const quiet = mixLevels(withMixPreset(base, 'quiet'));
    expect(musicFocus.music).toBeCloseTo(0.65, 9);
    expect(musicFocus.sfx).toBeCloseTo(0.8 * MIX_PRESETS.musicFocus.sfx, 9);
    expect(musicFocus.sfx).toBeLessThan(baseLevels.sfx);
    expect(musicFocus.master).toBe(1);
    expect(musicFocus.duck).toBe(1);
    expect(effectsFocus.music).toBeCloseTo(0.65 * MIX_PRESETS.effectsFocus.music, 9);
    expect(effectsFocus.music).toBeLessThan(baseLevels.music);
    expect(effectsFocus.sfx).toBeCloseTo(0.8, 9);
    expect(quiet.music).toBeLessThan(baseLevels.music);
    expect(quiet.sfx).toBeLessThan(baseLevels.sfx);

    // User volume settings scale each side; zero silences only that side.
    const half = mixLevels(createMixState({ musicVolume: 0.3, sfxVolume: 0.2 }));
    expect(half.music).toBeCloseTo(0.3, 9);
    expect(half.sfx).toBeCloseTo(0.2, 9);
    const noMusic = mixLevels(createMixState({ musicVolume: 0, sfxVolume: 0.8 }));
    expect(noMusic.music).toBe(0);
    expect(noMusic.sfx).toBeCloseTo(0.8, 9);
    const noSfx = mixLevels(createMixState({ musicVolume: 0.65, sfxVolume: 0 }));
    expect(noSfx.sfx).toBe(0);
    expect(noSfx.music).toBeCloseTo(0.65, 9);

    // Mute and hidden close only the master gate; chosen levels stay.
    for (const flags of [
      { muted: true, hidden: false },
      { muted: false, hidden: true },
      { muted: true, hidden: true },
    ]) {
      const levels = mixLevels(createMixState(flags));
      expect(levels.master).toBe(0);
      expect(levels.music).toBeCloseTo(baseLevels.music, 9);
      expect(levels.sfx).toBeCloseTo(baseLevels.sfx, 9);
      expect(levels.duck).toBe(1);
    }

    // Ducking lowers only the music, by the preset duck factor.
    const ducked = mixLevels(createMixState({ ducked: true }));
    expect(ducked.duck).toBeCloseTo(MIX_PRESETS.balanced.duck, 9);
    expect(ducked.music).toBeCloseTo(0.65 * MIX_PRESETS.balanced.duck, 9);
    expect(ducked.music).toBeLessThan(baseLevels.music);
    expect(ducked.sfx).toBeCloseTo(baseLevels.sfx, 9);
    expect(ducked.master).toBe(1);
    const duckedFocus = mixLevels(createMixState({ preset: 'musicFocus', ducked: true }));
    expect(duckedFocus.duck).toBeCloseTo(MIX_PRESETS.musicFocus.duck, 9);
    expect(duckedFocus.music).toBeCloseTo(
      0.65 * MIX_PRESETS.musicFocus.music * MIX_PRESETS.musicFocus.duck,
      9,
    );

    // Never clips: every combination stays inside 0..1 and never exceeds the
    // user's chosen volume.
    const volumes = [0, 0.25, 0.65, 1, 2, -1];
    for (const preset of MIX_PRESET_NAMES) {
      for (const musicVolume of volumes) {
        for (const sfxVolume of volumes) {
          for (const muted of [false, true]) {
            for (const hidden of [false, true]) {
              for (const ducked of [false, true]) {
                const state = createMixState({ preset, musicVolume, sfxVolume, muted, hidden, ducked });
                const levels = mixLevels(state);
                expect(levels.master).toBeGreaterThanOrEqual(0);
                expect(levels.master).toBeLessThanOrEqual(1);
                expect(levels.master).toBe(muted || hidden ? 0 : 1);
                expect(levels.duck).toBeGreaterThan(0);
                expect(levels.duck).toBeLessThanOrEqual(1);
                expect(levels.music).toBeGreaterThanOrEqual(0);
                expect(levels.music).toBeLessThanOrEqual(state.musicVolume);
                expect(levels.music).toBeLessThanOrEqual(1);
                expect(levels.sfx).toBeGreaterThanOrEqual(0);
                expect(levels.sfx).toBeLessThanOrEqual(state.sfxVolume);
                expect(levels.sfx).toBeLessThanOrEqual(1);
              }
            }
          }
        }
      }
    }
  });

  test('state is JSON-safe, deterministic and helpers never mutate their input', () => {
    const state = createMixState({
      preset: 'musicFocus',
      musicVolume: 0.42,
      sfxVolume: 0.9,
      muted: true,
      hidden: true,
      ducked: true,
    });
    const json = serializeMixState(state);
    expect(json).toBe(
      '{"preset":"musicFocus","musicVolume":0.42,"sfxVolume":0.9,"muted":true,"hidden":true,"ducked":true}',
    );
    expect(serializeMixState(state)).toBe(json);
    expect(
      serializeMixState(
        createMixState({
          preset: 'musicFocus',
          musicVolume: 0.42,
          sfxVolume: 0.9,
          muted: true,
          hidden: true,
          ducked: true,
        }),
      ),
    ).toBe(json);
    const roundTrip = normalizeMixState(JSON.parse(json));
    expect(roundTrip).toEqual(state);
    expect(normalizeMixState(JSON.parse(JSON.stringify(state)))).toEqual(state);
    expect(mixLevels(roundTrip as MixState)).toEqual(mixLevels(state));

    // Non-objects are rejected; bad fields fall back safely.
    expect(normalizeMixState(null)).toBeNull();
    expect(normalizeMixState('balanced')).toBeNull();
    expect(normalizeMixState(42)).toBeNull();
    expect(normalizeMixState([])).toBeNull();
    expect(normalizeMixState(true)).toBeNull();
    expect(normalizeMixState({})).toEqual(createMixState());
    expect(
      normalizeMixState({
        preset: 'weird',
        musicVolume: 'x',
        sfxVolume: 5,
        muted: 'yes',
        hidden: 1,
        ducked: null,
      }),
    ).toEqual({
      preset: 'balanced',
      musicVolume: 0.65,
      sfxVolume: 1,
      muted: false,
      hidden: false,
      ducked: false,
    });
    const clamped = createMixState({ musicVolume: 7, sfxVolume: -3 });
    expect(clamped.musicVolume).toBe(1);
    expect(clamped.sfxVolume).toBe(0);

    // Pure helpers return new objects and leave the input untouched, even frozen.
    const original = createMixState();
    const before = JSON.stringify(original);
    const frozen = Object.freeze({ ...original });
    const variants: MixState[] = [
      withMixPreset(original, 'quiet'),
      withMixVolumes(original, 0.2, 0.3),
      withMixMuted(original, true),
      withMixHidden(original, true),
      withMixDucked(original, true),
    ];
    for (const v of variants) {
      expect(v).not.toBe(original);
      expect(v).not.toBe(frozen);
      expect(JSON.stringify(original)).toBe(before);
    }
    expect(withMixPreset(frozen, 'quiet').preset).toBe('quiet');
    expect(withMixPreset(frozen, 'nope' as MixPresetName).preset).toBe('balanced');
    expect(withMixVolumes(frozen, 0.2, 0.3)).toMatchObject({ musicVolume: 0.2, sfxVolume: 0.3 });
    expect(withMixMuted(frozen, true).muted).toBe(true);
    expect(withMixHidden(frozen, true).hidden).toBe(true);
    expect(withMixDucked(frozen, true).ducked).toBe(true);
    expect(mixLevels(frozen)).toEqual(mixLevels(original));

    const copy = createMixState(original);
    copy.preset = 'quiet';
    expect(original.preset).toBe('balanced');
  });
});

// --- Mix desk ---------------------------------------------------------------

describe('AUD-012 mix desk', () => {
  test('wires master, music and effects gains and ramps preset, volume, mute and hidden changes smoothly', () => {
    // The desk copies the state it is given; the input object is never changed.
    const inputState = createMixState({ preset: 'quiet' });
    const inputBefore = JSON.stringify(inputState);
    const quietDesk = makeDesk(inputState);
    expect(JSON.stringify(inputState)).toBe(inputBefore);
    expect(quietDesk.desk.getState()).toEqual(inputState);
    expect(quietDesk.master.gain.value).toBe(1);
    expect(quietDesk.music.gain.value).toBeCloseTo(0.65 * MIX_PRESETS.quiet.music, 9);
    expect(quietDesk.sfx.gain.value).toBeCloseTo(0.8 * MIX_PRESETS.quiet.sfx, 9);

    const { ctx, desk, events, master, music, sfx } = makeDesk();
    expect(ctx.gains).toHaveLength(3);
    expect(ctx.gains).toEqual([master, music, sfx]);
    expect(master.destinations).toEqual(['mix-out']);
    expect(music.destinations).toEqual([master]);
    expect(sfx.destinations).toEqual([master]);
    expect(master.gain.value).toBe(1);
    expect(music.gain.value).toBeCloseTo(0.65, 9);
    expect(sfx.gain.value).toBeCloseTo(0.8, 9);
    expect(desk.getMusicInput()).toBe(music);
    expect(desk.getSfxInput()).toBe(sfx);
    expect(desk.getOutput()).toBe(master);
    expect(desk.getState()).toEqual(createMixState());
    expect(desk.getTargets()).toEqual({ master: 1, music: 0.65, sfx: 0.8, duck: 1 });
    expect(desk.getLevels(0)).toEqual({ master: 1, music: 0.65, sfx: 0.8, duck: 1 });
    expect(events).toHaveLength(0);

    // Preset music focus: keeps the music and lowers effects.
    ctx.currentTime = 1.0;
    desk.setPreset('musicFocus');
    expect(desk.getState().preset).toBe('musicFocus');
    expect(desk.getTargets().music).toBeCloseTo(0.65, 9);
    expect(desk.getTargets().sfx).toBeCloseTo(0.56, 9);
    expect(events).toHaveLength(1);
    const firstRamp = events[0] as RampEvent;
    expect(firstRamp).toMatchObject({
      type: 'ramp',
      param: 'sfx',
      time: 1.0,
      endTime: 1.0 + MIX_FADE_SECONDS,
      reason: 'preset',
    });
    expect(firstRamp.from).toBeCloseTo(0.8, 9);
    expect(firstRamp.to).toBeCloseTo(0.56, 9);
    expect(desk.getLevels(1.0).sfx).toBeCloseTo(0.8, 9);
    expect(desk.getLevels(1.0 + MIX_FADE_SECONDS / 2).sfx).toBeCloseTo(0.68, 9);
    expect(desk.getLevels(1.0 + MIX_FADE_SECONDS).sfx).toBeCloseTo(0.56, 9);
    // Setting the same preset again does nothing.
    desk.setPreset('musicFocus');
    expect(events).toHaveLength(1);

    // Preset effects focus: restores effects and lowers music.
    ctx.currentTime = 2.0;
    desk.setPreset('effectsFocus');
    expect(events).toHaveLength(3);
    const musicDown = events[1] as RampEvent;
    expect(musicDown).toMatchObject({
      type: 'ramp',
      param: 'music',
      time: 2.0,
      endTime: 2.0 + MIX_FADE_SECONDS,
      reason: 'preset',
    });
    expect(musicDown.from).toBeCloseTo(0.65, 9);
    expect(musicDown.to).toBeCloseTo(0.65 * MIX_PRESETS.effectsFocus.music, 9);
    const sfxUp = events[2] as RampEvent;
    expect(sfxUp).toMatchObject({
      type: 'ramp',
      param: 'sfx',
      time: 2.0,
      endTime: 2.0 + MIX_FADE_SECONDS,
      reason: 'preset',
    });
    expect(sfxUp.from).toBeCloseTo(0.56, 9);
    expect(sfxUp.to).toBeCloseTo(0.8, 9);
    expect(desk.getLevels(2.0 + MIX_FADE_SECONDS / 2).music).toBeCloseTo(0.56875, 9);
    expect(desk.getLevels(2.0 + MIX_FADE_SECONDS / 2).sfx).toBeCloseTo(0.68, 9);
    expect(desk.getLevels(2.0 + MIX_FADE_SECONDS).music).toBeCloseTo(0.4875, 9);
    expect(desk.getLevels(2.0 + MIX_FADE_SECONDS).sfx).toBeCloseTo(0.8, 9);

    // Volume settings (effectsFocus: music 0.75, effects 1.0).
    ctx.currentTime = 3.0;
    desk.setVolumes(0.5, 0.4);
    expect(desk.getState()).toMatchObject({ musicVolume: 0.5, sfxVolume: 0.4 });
    expect(desk.getTargets().music).toBeCloseTo(0.375, 9);
    expect(desk.getTargets().sfx).toBeCloseTo(0.4, 9);
    const volumeMusic = events.at(-2) as RampEvent;
    expect(volumeMusic).toMatchObject({
      type: 'ramp',
      param: 'music',
      time: 3.0,
      endTime: 3.0 + MIX_FADE_SECONDS,
      reason: 'volume',
    });
    expect(volumeMusic.from).toBeCloseTo(0.4875, 9);
    expect(volumeMusic.to).toBeCloseTo(0.375, 9);
    const volumeSfx = events.at(-1) as RampEvent;
    expect(volumeSfx).toMatchObject({
      type: 'ramp',
      param: 'sfx',
      time: 3.0,
      endTime: 3.0 + MIX_FADE_SECONDS,
      reason: 'volume',
    });
    expect(volumeSfx.from).toBeCloseTo(0.8, 9);
    expect(volumeSfx.to).toBeCloseTo(0.4, 9);
    expect(desk.getLevels(3.0 + MIX_FADE_SECONDS / 2).music).toBeCloseTo(0.43125, 9);
    expect(desk.getLevels(3.0 + MIX_FADE_SECONDS / 2).sfx).toBeCloseTo(0.6, 9);
    expect(desk.getLevels(3.0 + MIX_FADE_SECONDS).music).toBeCloseTo(0.375, 9);
    expect(desk.getLevels(3.0 + MIX_FADE_SECONDS).sfx).toBeCloseTo(0.4, 9);
    // Same volumes again: no events.
    const afterVolume = events.length;
    desk.setVolumes(0.5, 0.4);
    expect(events.length).toBe(afterVolume);
    // Out-of-range volumes are clamped to 0..1.
    ctx.currentTime = 3.5;
    desk.setVolumes(2, -1);
    expect(desk.getState()).toMatchObject({ musicVolume: 1, sfxVolume: 0 });
    expect(desk.getTargets().music).toBeCloseTo(0.75, 9);
    expect(desk.getTargets().sfx).toBe(0);

    // Restore volumes for the mute tests.
    ctx.currentTime = 4.0;
    desk.setVolumes(0.65, 0.8);
    expect(desk.getLevels(4.0 + MIX_FADE_SECONDS).music).toBeCloseTo(0.4875, 9);
    expect(desk.getLevels(4.0 + MIX_FADE_SECONDS).sfx).toBeCloseTo(0.8, 9);

    // Mute: master fades to 0; music and effects keep their chosen levels.
    ctx.currentTime = 5.0;
    desk.setMuted(true);
    expect(desk.getState().muted).toBe(true);
    const mutedTargets = desk.getTargets();
    expect(mutedTargets.master).toBe(0);
    expect(mutedTargets.music).toBeCloseTo(0.4875, 9);
    expect(mutedTargets.sfx).toBeCloseTo(0.8, 9);
    expect(mutedTargets.duck).toBe(1);
    expect(events.at(-1)).toMatchObject({
      type: 'ramp',
      param: 'master',
      from: 1,
      to: 0,
      time: 5.0,
      endTime: 5.0 + MIX_FADE_SECONDS,
      reason: 'mute',
    });
    expect(desk.getLevels(5.0).master).toBe(1);
    expect(desk.getLevels(5.0 + MIX_FADE_SECONDS / 2).master).toBeCloseTo(0.5, 9);
    expect(desk.getLevels(5.0 + MIX_FADE_SECONDS).master).toBe(0);
    expect(desk.getLevels(5.0 + MIX_FADE_SECONDS).music).toBeCloseTo(0.4875, 9);
    expect(desk.getLevels(5.0 + MIX_FADE_SECONDS).sfx).toBeCloseTo(0.8, 9);
    expect(rampEvents(events).filter((e) => e.reason === 'mute')).toHaveLength(1);

    // Repeating mute or hiding while muted does not ramp the gate again.
    const afterMute = events.length;
    desk.setMuted(true);
    ctx.currentTime = 5.5;
    desk.setHidden(true);
    expect(desk.getState()).toMatchObject({ muted: true, hidden: true });
    expect(desk.getTargets().master).toBe(0);
    expect(events.length).toBe(afterMute);

    // Unmuting while hidden keeps the gate closed.
    ctx.currentTime = 6.0;
    desk.setMuted(false);
    expect(desk.getState()).toMatchObject({ muted: false, hidden: true });
    expect(desk.getTargets().master).toBe(0);
    expect(events.length).toBe(afterMute);

    // Showing the tab opens the gate smoothly.
    ctx.currentTime = 7.0;
    desk.setHidden(false);
    expect(desk.getState()).toMatchObject({ muted: false, hidden: false });
    expect(events.at(-1)).toMatchObject({
      type: 'ramp',
      param: 'master',
      from: 0,
      to: 1,
      time: 7.0,
      endTime: 7.0 + MIX_FADE_SECONDS,
      reason: 'visible',
    });
    expect(desk.getLevels(7.0 + MIX_FADE_SECONDS / 2).master).toBeCloseTo(0.5, 9);
    expect(desk.getLevels(7.0 + MIX_FADE_SECONDS).master).toBe(1);

    // Hiding the tab closes the gate smoothly.
    ctx.currentTime = 8.0;
    desk.setHidden(true);
    expect(events.at(-1)).toMatchObject({
      type: 'ramp',
      param: 'master',
      from: 1,
      to: 0,
      time: 8.0,
      endTime: 8.0 + MIX_FADE_SECONDS,
      reason: 'hidden',
    });
    expect(desk.getLevels(8.0 + MIX_FADE_SECONDS).master).toBe(0);
    desk.setHidden(false, 9.0);
    expect(desk.getLevels(9.0 + MIX_FADE_SECONDS).master).toBeCloseTo(1, 9);

    // Unmute restores the chosen music and effects levels exactly.
    desk.setMuted(true, 10.0);
    desk.setMuted(false, 11.0);
    const final = desk.getLevels(11.0 + MIX_FADE_SECONDS);
    expect(final.master).toBeCloseTo(1, 9);
    expect(final.music).toBeCloseTo(0.4875, 9);
    expect(final.sfx).toBeCloseTo(0.8, 9);
    expect(final.duck).toBe(1);
    assertSmoothRamps([master, music, sfx]);

    // setState applies several fields at once with the 'apply' reason.
    ctx.currentTime = 12.0;
    desk.setState({ preset: 'quiet', musicVolume: 0.5, sfxVolume: 0.6, muted: true, hidden: true });
    expect(desk.getState()).toEqual({
      preset: 'quiet',
      musicVolume: 0.5,
      sfxVolume: 0.6,
      muted: true,
      hidden: true,
      ducked: false,
    });
    expect(desk.getTargets().master).toBe(0);
    expect(desk.getTargets().music).toBeCloseTo(0.5 * MIX_PRESETS.quiet.music, 9);
    expect(desk.getTargets().sfx).toBeCloseTo(0.6 * MIX_PRESETS.quiet.sfx, 9);
    const applied = rampEvents(events).filter((e) => e.reason === 'apply');
    expect(applied).toHaveLength(3);
    for (const e of applied) expect(e.time).toBe(12.0);
    const appliedLevels = desk.getLevels(12.0 + MIX_FADE_SECONDS);
    expect(appliedLevels.master).toBeCloseTo(0, 9);
    expect(appliedLevels.music).toBeCloseTo(0.5 * MIX_PRESETS.quiet.music, 9);
    expect(appliedLevels.sfx).toBeCloseTo(0.6 * MIX_PRESETS.quiet.sfx, 9);
    expect(appliedLevels.duck).toBe(1);

    // A ducked field in setState is ignored: only duck() and release() duck.
    const beforeDuckedSet = events.length;
    desk.setState({ ducked: true, preset: 'quiet' }, 13.0);
    expect(desk.getState().ducked).toBe(false);
    expect(desk.getTargets().duck).toBe(1);
    expect(events.length).toBe(beforeDuckedSet);

    // Invalid preset names are ignored.
    desk.setPreset('nope' as MixPresetName, 14.0);
    expect(desk.getState().preset).toBe('quiet');
    assertSmoothRamps([master, music, sfx]);

    // getState returns an independent copy; the state is JSON-safe.
    const copy = desk.getState();
    copy.preset = 'balanced';
    copy.musicVolume = 1;
    expect(desk.getState().preset).toBe('quiet');
    expect(desk.getState().musicVolume).toBe(0.5);
    expect(normalizeMixState(JSON.parse(serializeMixState(desk.getState())))).toEqual(
      desk.getState(),
    );
  });
});

// --- Ducking ----------------------------------------------------------------

describe('AUD-012 ducking', () => {
  test('music ducks smoothly under a cue and returns to the chosen level without restarting or clipping', () => {
    const { ctx, desk, events, master, music, sfx } = makeDesk();
    ctx.currentTime = 1.0;
    desk.duck();
    expect(desk.getState().ducked).toBe(true);
    expect(desk.getTargets()).toEqual({ master: 1, music: 0.325, sfx: 0.8, duck: 0.5 });

    // Only the duck factor and the music gain ramp; master and effects stay put.
    expect(duckEvents(events)).toHaveLength(1);
    expect(duckEvents(events)[0]).toMatchObject({
      ducked: true,
      from: 1,
      to: 0.5,
      time: 1.0,
      endTime: 1.0 + DUCK_ATTACK_SECONDS,
      reason: 'duck',
    });
    expect(rampEvents(events, 'music')).toHaveLength(1);
    expect(rampEvents(events, 'music')[0]).toMatchObject({
      param: 'music',
      from: 0.65,
      to: 0.325,
      time: 1.0,
      endTime: 1.0 + DUCK_ATTACK_SECONDS,
      reason: 'duck',
    });
    expect(rampEvents(events, 'master')).toHaveLength(0);
    expect(rampEvents(events, 'sfx')).toHaveLength(0);

    // Smooth linear duck: start, half-way, ducked level.
    expect(desk.getLevels(1.0).music).toBeCloseTo(0.65, 9);
    expect(desk.getLevels(1.0).duck).toBeCloseTo(1, 9);
    const halfAttack = DUCK_ATTACK_SECONDS / 2;
    expect(desk.getLevels(1.0 + halfAttack).music).toBeCloseTo(0.4875, 9);
    expect(desk.getLevels(1.0 + halfAttack).duck).toBeCloseTo(0.75, 9);
    expect(desk.getLevels(1.0 + DUCK_ATTACK_SECONDS).music).toBeCloseTo(0.325, 9);
    expect(desk.getLevels(1.0 + DUCK_ATTACK_SECONDS).duck).toBeCloseTo(0.5, 9);
    expect(desk.getLevels(1.0 + DUCK_ATTACK_SECONDS).sfx).toBeCloseTo(0.8, 9);
    expect(desk.getLevels(1.0 + DUCK_ATTACK_SECONDS).master).toBe(1);
    const musicLine = (music.gain as FakeParam).events.filter(
      (e) => e.kind === 'set' || e.kind === 'linear',
    );
    expect(musicLine).toEqual([
      { kind: 'set', value: 0.65, time: 1.0 },
      { kind: 'linear', value: 0.325, time: 1.0 + DUCK_ATTACK_SECONDS },
      { kind: 'set', value: 0.325, time: 1.0 + DUCK_ATTACK_SECONDS + 0.001 },
    ]);

    // Default hold is 1.5 s: tick before the end keeps the duck, tick at the
    // end releases it and the music ramps back to the chosen level.
    ctx.currentTime = 1.0 + DEFAULT_DUCK_HOLD_SECONDS - 0.01;
    desk.tick();
    expect(desk.getState().ducked).toBe(true);
    expect(rampEvents(events, 'music')).toHaveLength(1);
    const releaseAt = 1.0 + DEFAULT_DUCK_HOLD_SECONDS;
    ctx.currentTime = releaseAt;
    desk.tick();
    expect(desk.getState().ducked).toBe(false);
    expect(desk.getTargets()).toEqual({ master: 1, music: 0.65, sfx: 0.8, duck: 1 });
    expect(duckEvents(events)).toHaveLength(2);
    expect(duckEvents(events)[1]).toMatchObject({
      ducked: false,
      from: 0.5,
      to: 1,
      time: releaseAt,
      endTime: releaseAt + DUCK_RELEASE_SECONDS,
      reason: 'release',
    });
    expect(rampEvents(events, 'music').at(-1)).toMatchObject({
      param: 'music',
      from: 0.325,
      to: 0.65,
      time: releaseAt,
      endTime: releaseAt + DUCK_RELEASE_SECONDS,
      reason: 'release',
    });
    expect(desk.getLevels(releaseAt).music).toBeCloseTo(0.325, 9);
    expect(desk.getLevels(releaseAt + DUCK_RELEASE_SECONDS / 2).music).toBeCloseTo(0.4875, 9);
    expect(desk.getLevels(releaseAt + DUCK_RELEASE_SECONDS / 2).duck).toBeCloseTo(0.75, 9);
    expect(desk.getLevels(releaseAt + DUCK_RELEASE_SECONDS).music).toBeCloseTo(0.65, 9);
    expect(desk.getLevels(releaseAt + DUCK_RELEASE_SECONDS).duck).toBeCloseTo(1, 9);
    // After the release, ticks and extra release calls do nothing.
    const afterRelease = events.length;
    desk.tick(releaseAt + 5);
    desk.release(releaseAt + 5);
    expect(events.length).toBe(afterRelease);

    // A second duck during the same hold only extends it when it ends later;
    // it does not restart the ramp.
    ctx.currentTime = 10.0;
    desk.duck(10.0, 1.0);
    expect(desk.getState().ducked).toBe(true);
    expect(duckEvents(events)).toHaveLength(3);
    ctx.currentTime = 10.2;
    desk.duck(); // default hold ends at 11.7, later than 11.0: extend only
    const afterExtend = events.length;
    expect(duckEvents(events)).toHaveLength(3);
    expect(rampEvents(events).filter((e) => e.time === 10.2)).toHaveLength(0);
    desk.tick(10.9);
    expect(desk.getState().ducked).toBe(true);
    desk.tick(11.7);
    expect(desk.getState().ducked).toBe(false);
    expect(events.length).toBe(afterExtend + 2); // duck event + music ramp

    // Retarget mid-fade: releasing during the attack ramps from the current
    // interpolated music and duck levels, never from an old endpoint.
    const t0 = 20.0;
    desk.duck(t0);
    const midAttack = t0 + DUCK_ATTACK_SECONDS / 2;
    const musicAtMid = desk.getLevels(midAttack).music;
    expect(musicAtMid).toBeCloseTo(0.4875, 9);
    desk.release(midAttack);
    const midRelease = rampEvents(events, 'music').at(-1) as RampEvent;
    expect(midRelease).toMatchObject({ time: midAttack, to: 0.65, reason: 'release' });
    expect(midRelease.from).toBeCloseTo(musicAtMid, 9);
    expect(midRelease.endTime).toBeCloseTo(midAttack + DUCK_RELEASE_SECONDS, 9);
    const midDuck = duckEvents(events).at(-1) as DuckEvent;
    expect(midDuck).toMatchObject({ ducked: false, time: midAttack, to: 1, reason: 'release' });
    expect(midDuck.from).toBeCloseTo(0.75, 9);
    expect(desk.getLevels(midAttack).music).toBeCloseTo(musicAtMid, 9);
    expect(desk.getLevels(midAttack + DUCK_RELEASE_SECONDS).music).toBeCloseTo(0.65, 9);
    expect(desk.getLevels(midAttack + DUCK_RELEASE_SECONDS).duck).toBeCloseTo(1, 9);

    // Preset and volume changes while ducked keep the duck and follow the new
    // preset's balance and duck factor.
    ctx.currentTime = 32.0;
    desk.duck(32.0, 5.0);
    expect(desk.getState().ducked).toBe(true);
    desk.setPreset('balanced', 32.5);
    expect(desk.getTargets().music).toBeCloseTo(0.65 * 0.5, 9);
    desk.setPreset('musicFocus', 33.0);
    expect(desk.getState().preset).toBe('musicFocus');
    expect(desk.getTargets().master).toBe(1);
    expect(desk.getTargets().music).toBeCloseTo(0.65 * MIX_PRESETS.musicFocus.music * MIX_PRESETS.musicFocus.duck, 9);
    expect(desk.getTargets().sfx).toBeCloseTo(0.8 * MIX_PRESETS.musicFocus.sfx, 9);
    expect(desk.getTargets().duck).toBeCloseTo(MIX_PRESETS.musicFocus.duck, 9);
    const presetDuck = duckEvents(events).at(-1) as DuckEvent;
    expect(presetDuck).toMatchObject({
      ducked: true,
      from: 0.5,
      to: MIX_PRESETS.musicFocus.duck,
      time: 33.0,
      endTime: 33.0 + MIX_FADE_SECONDS,
      reason: 'preset',
    });
    expect(rampEvents(events, 'music').at(-1)).toMatchObject({
      time: 33.0,
      to: 0.65 * MIX_PRESETS.musicFocus.music * MIX_PRESETS.musicFocus.duck,
      endTime: 33.0 + MIX_FADE_SECONDS,
      reason: 'preset',
    });
    const afterPreset = desk.getLevels(33.0 + MIX_FADE_SECONDS);
    expect(afterPreset.music).toBeCloseTo(0.2925, 9);
    expect(afterPreset.duck).toBeCloseTo(0.45, 9);
    expect(afterPreset.sfx).toBeCloseTo(0.56, 9);

    desk.setVolumes(0.4, 0.5, 34.0);
    expect(desk.getTargets().duck).toBeCloseTo(0.45, 9);
    expect(desk.getTargets().music).toBeCloseTo(0.4 * 0.45, 9);
    expect(desk.getTargets().sfx).toBeCloseTo(0.5 * MIX_PRESETS.musicFocus.sfx, 9);
    const afterVolumes = desk.getLevels(34.0 + MIX_FADE_SECONDS);
    expect(afterVolumes.music).toBeCloseTo(0.18, 9);
    expect(afterVolumes.sfx).toBeCloseTo(0.35, 9);
    expect(afterVolumes.duck).toBeCloseTo(0.45, 9);

    // Release returns to the new chosen music level (0.4), not the old one.
    desk.release(35.0);
    expect(desk.getTargets().duck).toBe(1);
    expect(desk.getTargets().music).toBeCloseTo(0.4, 9);
    expect(desk.getLevels(35.0 + DUCK_RELEASE_SECONDS).music).toBeCloseTo(0.4, 9);
    expect(desk.getLevels(35.0 + DUCK_RELEASE_SECONDS).duck).toBeCloseTo(1, 9);

    // Ducking and releasing also work behind a muted gate; the duck still
    // returns when its hold ends.
    desk.setMuted(true, 36.0);
    desk.duck(37.0, 1.0);
    expect(desk.getTargets().master).toBe(0);
    expect(desk.getTargets().duck).toBeCloseTo(0.45, 9);
    expect(desk.getTargets().music).toBeCloseTo(0.4 * 0.45, 9);
    desk.tick(38.0);
    expect(desk.getState().ducked).toBe(false);
    expect(desk.getTargets().music).toBeCloseTo(0.4, 9);
    desk.setMuted(false, 39.0);

    // Every gain change is a smooth ramp inside 0..1.
    assertSmoothRamps([master, music, sfx]);
  });
});
