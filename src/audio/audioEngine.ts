import {
  createNoiseBuffer,
  makeReverbImpulse,
  playSound,
  SOUNDS,
  type SoundName,
  type SoundPlayOptions,
} from './synth';
import { DEFAULT_TRACK_MODE, isTrackMode, type MusicContextLike, type TrackMode } from './musicLayers';
import { DEFAULT_MIX_STATE, MixDesk, isMixPreset, type MixPresetName } from './mixPresets';
import { DEFAULT_TRACK_ID, isTrackId, type MusicTrackId } from './musicTracks';
import {
  SAMPLE_CUE_TRIM,
  SampleBank,
  clampSamplePitch,
  sampleGainJitter,
  samplePitchJitter,
  type DecodedSample,
} from './sampleBank';
import { VoiceLimiter, type VoiceLimitStats } from './voiceLimits';

// Sound settings live in their own key, apart from the game save.
const STORAGE_KEY = 'tycoon3d.sound.v1';
const DEFAULT_SETTINGS: SoundSettings = { muted: false, music: 0.65, sfx: 0.8 };
const DEFAULT_AMBIENCE_VOLUME = 0.8;
const AMBIENCE_FADE_SECONDS = 0.08;

// Fixed instrument balance trims. User volumes, presets, mute, hidden and
// ducking all live in the MixDesk gain stage, so a trim and a slider never
// multiply into a double volume cut. The ambience bus has its own fixed trim
// and its own user volume gain in front of the MixDesk master gate.
const MUSIC_TRIM = 0.48;
const SFX_TRIM = 0.85;
const AMBIENCE_TRIM = 0.85;
const ENGINE_GAIN = 0.018;

// Generated truck engine loop pair (AUD-043). The idle and loaded recordings
// crossfade with load, pitch with speed and feed the normal SFX bus, so the
// mix desk, mute and hidden-tab gates act on them like every other effect.
export const TRUCK_ENGINE_SAMPLE_KEYS = Object.freeze({
  idle: 'truck-diesel-idle',
  loaded: 'truck-diesel-loaded',
});
export const TRUCK_ENGINE_RATE_MIN = 0.8;
export const TRUCK_ENGINE_RATE_MAX = 1.25;
export const TRUCK_ENGINE_FADE_SECONDS = 0.12;
const TRUCK_ENGINE_SAMPLE_TRIM = 0.16;
const TRUCK_ENGINE_SMOOTH_SECONDS = 0.06;

// Smooth an AudioParam toward a target. Shared with the transport audio host so
// both sample loop paths use the same scheduling and partial-graph fallback.
export function setParamTarget(
  param: AudioParam | undefined,
  value: number,
  now: number,
  timeConstant: number,
): void {
  if (!param) return;
  const target = param as AudioParam & {
    setTargetAtTime?: (value: number, startTime: number, constant: number) => unknown;
    cancelScheduledValues?: (startTime: number) => unknown;
  };
  if (typeof target.setTargetAtTime === 'function') {
    try {
      target.cancelScheduledValues?.(now);
    } catch {
      // Ignore cancellation on partial graphs.
    }
    target.setTargetAtTime(value, now, timeConstant);
  } else {
    param.value = value;
  }
}

// Map a normalized vehicle speed (0..1) to the sample playback rate.
export function truckEngineSampleRate(speed: number): number {
  const normalized = typeof speed === 'number' && Number.isFinite(speed) ? clamp01(speed) : 1;
  return clampSamplePitch(
    TRUCK_ENGINE_RATE_MIN + (TRUCK_ENGINE_RATE_MAX - TRUCK_ENGINE_RATE_MIN) * normalized,
  );
}

export interface TruckEngineLoopState {
  readonly mode: 'sample' | 'synth';
  readonly active: boolean;
  readonly load: number;
  readonly speed: number;
  readonly rate: number;
  readonly sampleReady: boolean;
  readonly loopActive: boolean;
  readonly idleGain: number;
  readonly loadedGain: number;
  readonly oscillatorGain: number;
}

// Informational cues that lower the music briefly while they play. Stinger
// ducking belongs to MusicEngine, so no cue played with a stinger (coin,
// fullLoaded, buyTruck) is listed here: a cue never ducks twice.
const DUCK_HOLD_SECONDS: Partial<Record<SoundName, number>> = {
  error: 1.0,
  alert: 0.8,
  yearBell: 1.2,
  save: 0.5,
  load: 0.8,
};

export interface SoundSettings {
  muted: boolean;
  music: number;
  sfx: number;
}

// Stored shape: the original three keys plus optional mix preset, ambience
// volume, music track and radio track mode. Old three-key saves load with the
// defaults below (single track mode).
interface StoredSoundSettings extends SoundSettings {
  preset?: MixPresetName;
  ambience?: number;
  track?: MusicTrackId;
  trackMode?: TrackMode;
}

interface LoadedSoundSettings {
  settings: SoundSettings;
  preset: MixPresetName;
  ambience: number;
  track: MusicTrackId;
  trackMode: TrackMode;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function loadSettings(): LoadedSoundSettings {
  const fallback: LoadedSoundSettings = {
    settings: { ...DEFAULT_SETTINGS },
    preset: DEFAULT_MIX_STATE.preset,
    ambience: DEFAULT_AMBIENCE_VOLUME,
    track: DEFAULT_TRACK_ID,
    trackMode: DEFAULT_TRACK_MODE,
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const data = JSON.parse(raw) as Partial<StoredSoundSettings>;
    if (!data || typeof data !== 'object') return fallback;
    return {
      settings: {
        muted: data.muted === true,
        music:
          typeof data.music === 'number' && Number.isFinite(data.music)
            ? clamp01(data.music)
            : DEFAULT_SETTINGS.music,
        sfx:
          typeof data.sfx === 'number' && Number.isFinite(data.sfx)
            ? clamp01(data.sfx)
            : DEFAULT_SETTINGS.sfx,
      },
      preset: isMixPreset(data.preset) ? data.preset : DEFAULT_MIX_STATE.preset,
      ambience:
        typeof data.ambience === 'number' && Number.isFinite(data.ambience)
          ? clamp01(data.ambience)
          : DEFAULT_AMBIENCE_VOLUME,
      track: isTrackId(data.track) ? data.track : DEFAULT_TRACK_ID,
      trackMode: isTrackMode(data.trackMode) ? data.trackMode : DEFAULT_TRACK_MODE,
    };
  } catch {
    return fallback;
  }
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as typeof window & { webkitAudioContext?: typeof AudioContext };
  return window.AudioContext ?? w.webkitAudioContext ?? null;
}

export interface AudioEngineOptions {
  // Sample bank shared with other audio layers or filled by tests. Default: a fresh bank.
  sampleBank?: SampleBank;
  // Random source for small sample variant pitch and gain changes. Default Math.random.
  random?: () => number;
}

interface SamplePlayItem {
  readonly sample: DecodedSample;
  readonly offset: number;
  readonly rate: number;
  readonly gain: number;
}

interface SamplePlayPlan {
  readonly plays: SamplePlayItem[];
  readonly duration: number;
}

interface TruckSampleLoop {
  readonly idle: AudioBufferSourceNode;
  readonly loaded: AudioBufferSourceNode;
  readonly idleGain: GainNode;
  readonly loadedGain: GainNode;
  readonly masterGain: GainNode;
  readonly idleBaseGain: number;
  readonly loadedBaseGain: number;
}

// The audio core: context, buses, limiter, reverb, voice limits and settings.
// The context is only made after the first click or key press (browser autoplay rule).
export class AudioEngine {
  onContextCreated: ((ctx: AudioContext) => void) | null = null;
  onEnable: (() => void) | null = null;
  onDisable: (() => void) | null = null;
  onSettingsChange: ((settings: SoundSettings) => void) | null = null;

  private settings: SoundSettings;
  // Saved mix preset, ambience volume, music track and track mode. All persist in tycoon3d.sound.v1.
  private preset: MixPresetName;
  private ambienceVolume: number;
  private musicTrack: MusicTrackId;
  private musicTrackMode: TrackMode;
  // Last ambience gain value written to the graph, for smooth ramps.
  private ambienceLevel: number;
  private ctx: AudioContext | null = null;
  private hidden = false;

  private desk: MixDesk | null = null;
  private musicBusNode: GainNode | null = null;
  private sfxBusNode: GainNode | null = null;
  private ambienceBusNode: GainNode | null = null;
  private ambienceGainNode: GainNode | null = null;
  private reverbInNode: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  // Soft engine loop, heard only while the truck drives. The oscillators stay
  // as the legacy fallback until the generated loop samples are decoded.
  private engineOut: GainNode | null = null;
  private engineOscA: OscillatorNode | null = null;
  private engineOscB: OscillatorNode | null = null;
  private engineActive = false;
  private engineLoaded = false;
  private engineSpeed = 1;
  private engineLoad = 0;
  private engineToneTarget = 0;
  private truckLoop: TruckSampleLoop | null = null;
  private truckSampleUnavailable = false;

  // Release-scale voice caps and cooldowns (AUD-008). All one-shot cues share
  // this limiter; denied cues never create synth nodes.
  private readonly limiter = new VoiceLimiter();

  // Generated WAV cue bank (AUD-042). Loads in the background after create().
  private readonly sampleBank: SampleBank;
  private readonly random: () => number;

  constructor(options: AudioEngineOptions = {}) {
    this.sampleBank = options.sampleBank ?? new SampleBank();
    this.random = typeof options.random === 'function' ? options.random : () => Math.random();
    const loaded = loadSettings();
    this.settings = loaded.settings;
    this.preset = loaded.preset;
    this.ambienceVolume = loaded.ambience;
    this.ambienceLevel = loaded.ambience;
    this.musicTrack = loaded.track;
    this.musicTrackMode = loaded.trackMode;
  }

  getSettings(): SoundSettings {
    return { ...this.settings };
  }

  // Shared generated sample bank. AUD-043 and AUD-044 reuse this bank.
  getSampleBank(): SampleBank {
    return this.sampleBank;
  }

  isMuted(): boolean {
    return this.settings.muted;
  }

  isHidden(): boolean {
    return this.hidden;
  }

  getMusicDestination(): AudioNode | null {
    return this.musicBusNode;
  }

  // The ambience beds have their own bus, low-pass and user gain that feeds
  // the MixDesk master gate. They scale separately from Effects and follow
  // mute and hidden-tab rules through that gate.
  getAmbienceDestination(): AudioNode | null {
    return this.ambienceBusNode;
  }

  getAmbienceVolume(): number {
    return this.ambienceVolume;
  }

  setAmbienceVolume(value: number): void {
    const v = clamp01(value);
    if (v === this.ambienceVolume) return;
    this.ambienceVolume = v;
    this.save();
    const ctx = this.ctx;
    if (ctx && this.ambienceGainNode) {
      const now = ctx.currentTime;
      const p = this.ambienceGainNode.gain;
      p.cancelScheduledValues(now);
      p.setValueAtTime(this.ambienceLevel, now);
      p.linearRampToValueAtTime(v, now + AMBIENCE_FADE_SECONDS);
      this.ambienceLevel = v;
    }
    this.onSettingsChange?.(this.getSettings());
  }

  getPreset(): MixPresetName {
    return this.preset;
  }

  setPreset(preset: MixPresetName): void {
    if (!isMixPreset(preset) || this.preset === preset) return;
    this.preset = preset;
    this.save();
    const ctx = this.ctx;
    if (ctx && this.desk) this.desk.setPreset(preset, ctx.currentTime);
    this.onSettingsChange?.(this.getSettings());
  }

  // Chosen music track. The default track stays out of the saved JSON, so old
  // saves and the three-key settings shape are unchanged until a new track is picked.
  getMusicTrack(): MusicTrackId {
    return this.musicTrack;
  }

  setMusicTrack(track: MusicTrackId): void {
    if (!isTrackId(track) || this.musicTrack === track) return;
    this.musicTrack = track;
    this.save();
    this.onSettingsChange?.(this.getSettings());
  }

  // Radio track mode: single (default), inOrder or shuffle. The default stays
  // out of the saved JSON, so old saves load on single.
  getMusicTrackMode(): TrackMode {
    return this.musicTrackMode;
  }

  setMusicTrackMode(mode: TrackMode): void {
    if (!isTrackMode(mode) || this.musicTrackMode === mode) return;
    this.musicTrackMode = mode;
    this.save();
    this.onSettingsChange?.(this.getSettings());
  }

  // Call from a real user gesture (pointerdown or keydown).
  unlock(): void {
    if (!this.ctx) this.create();
    const ctx = this.ctx;
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      if (!this.hidden) {
        void ctx
          .resume()
          .then(() => this.enable())
          .catch(() => {});
      }
    } else {
      this.enable();
    }
  }

  private enable(): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || this.settings.muted || this.hidden) return;
    this.refreshEngineLoop(ctx.currentTime);
    this.onEnable?.();
  }

  private create(): void {
    const Ctor = getAudioContextCtor();
    if (!Ctor) return;
    let ctx: AudioContext;
    try {
      ctx = new Ctor();
    } catch {
      return;
    }
    this.ctx = ctx;

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.knee.value = 10;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.2;
    limiter.connect(ctx.destination);

    // MixDesk is the one gain stage for user volumes, presets, mute and hidden
    // gates, and music ducking. Its output feeds the limiter directly.
    const desk = new MixDesk({
      ctx: ctx as unknown as MusicContextLike,
      destination: limiter,
      state: {
        preset: this.preset,
        musicVolume: this.settings.music,
        sfxVolume: this.settings.sfx,
        muted: this.settings.muted,
        hidden: this.hidden,
      },
    });
    this.desk = desk;

    // Effects bus: fixed balance trim, soft top end, then the mix desk.
    const sfxBus = ctx.createGain();
    sfxBus.gain.value = SFX_TRIM;
    const sfxLowpass = ctx.createBiquadFilter();
    sfxLowpass.type = 'lowpass';
    sfxLowpass.frequency.value = 9000;
    sfxLowpass.Q.value = 0.4;
    sfxBus.connect(sfxLowpass);
    sfxLowpass.connect(desk.getSfxInput() as unknown as AudioNode);
    this.sfxBusNode = sfxBus;

    // Ambience bus: fixed trim, soft top end, then its own user volume gain
    // into the MixDesk master gate. Effects volume and preset do not touch it;
    // mute and a hidden tab close it through the master gate.
    const ambienceBus = ctx.createGain();
    ambienceBus.gain.value = AMBIENCE_TRIM;
    const ambienceLowpass = ctx.createBiquadFilter();
    ambienceLowpass.type = 'lowpass';
    ambienceLowpass.frequency.value = 9000;
    ambienceLowpass.Q.value = 0.4;
    const ambienceGain = ctx.createGain();
    ambienceGain.gain.value = this.ambienceVolume;
    ambienceBus.connect(ambienceLowpass);
    ambienceLowpass.connect(ambienceGain);
    ambienceGain.connect(desk.getOutput() as unknown as AudioNode);
    this.ambienceBusNode = ambienceBus;
    this.ambienceGainNode = ambienceGain;

    // Music bus: fixed balance trim, gentle filter, then the mix desk.
    const musicBus = ctx.createGain();
    musicBus.gain.value = MUSIC_TRIM;
    const musicLowpass = ctx.createBiquadFilter();
    musicLowpass.type = 'lowpass';
    musicLowpass.frequency.value = 5200;
    musicLowpass.Q.value = 0.3;
    musicBus.connect(musicLowpass);
    musicLowpass.connect(desk.getMusicInput() as unknown as AudioNode);
    this.musicBusNode = musicBus;

    // Short generated room so wooden cues sound warm, not dry. The wet signal
    // returns into the effects bus, so the Effects slider, the effects low-pass
    // and the limiter shape the room together with the dry sound.
    const reverbIn = ctx.createGain();
    const convolver = ctx.createConvolver();
    convolver.buffer = makeReverbImpulse(ctx);
    const reverbWet = ctx.createGain();
    reverbWet.gain.value = 0.85;
    reverbIn.connect(convolver);
    convolver.connect(reverbWet);
    reverbWet.connect(sfxBus);
    this.reverbInNode = reverbIn;

    this.noiseBuffer = createNoiseBuffer(ctx);

    // Engine loop: low triangle/saw pair with a soft chug, behind an output gain at 0.
    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.value = 55;
    const oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.value = 82.5;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 220;
    filter.Q.value = 0.7;
    const toneGain = ctx.createGain();
    toneGain.gain.value = 0.62;
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 6;
    const lfoDepth = ctx.createGain();
    lfoDepth.gain.value = 0.28;
    lfo.connect(lfoDepth);
    lfoDepth.connect(toneGain.gain);
    oscA.connect(filter);
    oscB.connect(filter);
    filter.connect(toneGain);
    const out = ctx.createGain();
    out.gain.value = 0;
    toneGain.connect(out);
    out.connect(sfxBus);
    oscA.start();
    oscB.start();
    lfo.start();
    this.engineOut = out;
    this.engineOscA = oscA;
    this.engineOscB = oscB;

    // Generated WAV cues and engine loops load in the background once the
    // context exists. The load never blocks the first gesture and never throws;
    // the synth path stays active until the decoded samples are ready.
    void this.sampleBank
      .load(ctx)
      .then(() => {
        if (this.ctx === ctx) this.refreshEngineLoop(ctx.currentTime);
      })
      .catch(() => {});
    this.refreshEngineLoop(ctx.currentTime);

    this.onContextCreated?.(ctx);
  }

  // Start or stop the truck engine loop. `loaded` keeps the legacy boolean
  // contract; optional normalized speed (0..1) and load (0..1) drive sample
  // playback rate and the idle/loaded crossfade. Two-argument calls behave as
  // before: full speed, fully loaded when `loaded` is true.
  setEngine(active: boolean, loaded: boolean, speed = 1, load = loaded ? 1 : 0): void {
    const ctx = this.ctx;
    if (!ctx || !this.engineOut || !this.engineOscA || !this.engineOscB) return;
    const nextSpeed = clamp01(typeof speed === 'number' && Number.isFinite(speed) ? speed : 1);
    const nextLoad = clamp01(typeof load === 'number' && Number.isFinite(load) ? load : loaded ? 1 : 0);
    if (
      active === this.engineActive &&
      loaded === this.engineLoaded &&
      nextSpeed === this.engineSpeed &&
      nextLoad === this.engineLoad
    ) {
      // The sample bank can become ready after the engine turns on.
      if (active && !this.truckLoop && this.canUseTruckEngineSamples() && !this.settings.muted && !this.hidden) {
        this.refreshEngineLoop(ctx.currentTime);
      }
      return;
    }
    this.engineActive = active;
    this.engineLoaded = loaded;
    this.engineSpeed = nextSpeed;
    this.engineLoad = nextLoad;
    this.refreshEngineLoop(ctx.currentTime);
  }

  // Snapshot of the truck engine loop for diagnostics and tests.
  getEngineLoopState(): TruckEngineLoopState {
    const sampleReady = this.canUseTruckEngineSamples();
    const loop = this.truckLoop;
    const load = clamp01(this.engineLoad);
    return {
      mode: sampleReady ? 'sample' : 'synth',
      active: this.engineActive,
      load,
      speed: this.engineSpeed,
      rate: truckEngineSampleRate(this.engineSpeed),
      sampleReady,
      loopActive: loop !== null,
      idleGain: loop ? loop.idleBaseGain * (1 - load) : 0,
      loadedGain: loop ? loop.loadedBaseGain * load : 0,
      oscillatorGain: this.engineToneTarget,
    };
  }

  private canUseTruckEngineSamples(): boolean {
    return (
      this.sampleBank.has(TRUCK_ENGINE_SAMPLE_KEYS.idle) &&
      this.sampleBank.has(TRUCK_ENGINE_SAMPLE_KEYS.loaded)
    );
  }

  private refreshEngineLoop(now: number): void {
    this.syncTruckSampleLoop(now);
    this.applyLegacyEngine(now);
  }

  // Legacy oscillator pair: audible only while the truck is active and the
  // sample pair is not carrying the loop.
  private applyLegacyEngine(now: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.engineOut || !this.engineOscA || !this.engineOscB) return;
    const useSamplePath =
      this.truckLoop !== null ||
      (this.canUseTruckEngineSamples() && !this.truckSampleUnavailable);
    const target = this.engineActive && !useSamplePath ? ENGINE_GAIN : 0;
    this.engineToneTarget = target;
    this.engineOut.gain.setTargetAtTime(target, now, target > 0 ? 0.18 : 0.1);
    const speedPitch = 0.85 + 0.15 * clamp01(this.engineSpeed);
    const mult = (this.engineLoaded ? 1.06 : 1) * speedPitch;
    this.engineOscA.frequency.setTargetAtTime(55 * mult, now, 0.2);
    this.engineOscB.frequency.setTargetAtTime(82.5 * mult, now, 0.2);
  }

  private syncTruckSampleLoop(now: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.sfxBusNode) return;
    const shouldPlay =
      this.engineActive &&
      !this.settings.muted &&
      !this.hidden &&
      this.canUseTruckEngineSamples();
    if (shouldPlay) {
      if (!this.truckLoop) {
        try {
          this.truckLoop = this.createTruckSampleLoop(ctx, now, this.sfxBusNode);
          this.truckSampleUnavailable = false;
        } catch {
          this.truckLoop = null;
          this.truckSampleUnavailable = true;
        }
      }
      if (this.truckLoop) this.updateTruckSampleLoop(this.truckLoop, now);
      return;
    }
    if (this.truckLoop) {
      this.fadeOutTruckSampleLoop(this.truckLoop, now);
      this.truckLoop = null;
    }
  }

  private createTruckSampleLoop(
    ctx: AudioContext,
    now: number,
    destination: AudioNode,
  ): TruckSampleLoop {
    const idleSample = this.sampleBank.peek(TRUCK_ENGINE_SAMPLE_KEYS.idle);
    const loadedSample = this.sampleBank.peek(TRUCK_ENGINE_SAMPLE_KEYS.loaded);
    if (!idleSample || !loadedSample) throw new Error('Truck engine samples are not ready.');
    if (typeof ctx.createBufferSource !== 'function' || typeof ctx.createGain !== 'function') {
      throw new Error('Buffer loop playback is not available.');
    }
    const idle = ctx.createBufferSource();
    idle.buffer = idleSample.buffer;
    idle.loop = true;
    idle.playbackRate.value = truckEngineSampleRate(this.engineSpeed);
    const loaded = ctx.createBufferSource();
    loaded.buffer = loadedSample.buffer;
    loaded.loop = true;
    loaded.playbackRate.value = truckEngineSampleRate(this.engineSpeed);
    const idleGain = ctx.createGain();
    const loadedGain = ctx.createGain();
    const masterGain = ctx.createGain();
    idleGain.gain.value = 0;
    loadedGain.gain.value = 0;
    masterGain.gain.value = 0;
    idle.connect(idleGain);
    loaded.connect(loadedGain);
    idleGain.connect(masterGain);
    loadedGain.connect(masterGain);
    masterGain.connect(destination);
    idle.start(now);
    loaded.start(now);
    return {
      idle,
      loaded,
      idleGain,
      loadedGain,
      masterGain,
      idleBaseGain: idleSample.gain * TRUCK_ENGINE_SAMPLE_TRIM,
      loadedBaseGain: loadedSample.gain * TRUCK_ENGINE_SAMPLE_TRIM,
    };
  }

  private updateTruckSampleLoop(loop: TruckSampleLoop, now: number): void {
    const load = clamp01(this.engineLoad);
    const rate = truckEngineSampleRate(this.engineSpeed);
    setParamTarget(loop.idle.playbackRate, rate, now, TRUCK_ENGINE_SMOOTH_SECONDS);
    setParamTarget(loop.loaded.playbackRate, rate, now, TRUCK_ENGINE_SMOOTH_SECONDS);
    setParamTarget(
      loop.idleGain.gain,
      loop.idleBaseGain * (1 - load),
      now,
      TRUCK_ENGINE_SMOOTH_SECONDS,
    );
    setParamTarget(
      loop.loadedGain.gain,
      loop.loadedBaseGain * load,
      now,
      TRUCK_ENGINE_SMOOTH_SECONDS,
    );
    setParamTarget(loop.masterGain.gain, 1, now, TRUCK_ENGINE_SMOOTH_SECONDS);
  }

  private fadeOutTruckSampleLoop(loop: TruckSampleLoop, now: number): void {
    // Use a short constant so the gain is below -35 dB when the source stops.
    const fadeConstant = TRUCK_ENGINE_FADE_SECONDS / 4;
    setParamTarget(loop.masterGain.gain, 0, now, fadeConstant);
    setParamTarget(loop.idleGain.gain, 0, now, fadeConstant);
    setParamTarget(loop.loadedGain.gain, 0, now, fadeConstant);
    const stopAt = now + TRUCK_ENGINE_FADE_SECONDS;
    for (const source of [loop.idle, loop.loaded]) {
      if (typeof source.stop === 'function') {
        try {
          source.stop(stopAt);
        } catch {
          // Already stopped.
        }
      }
    }
  }

  // Live voice limiter stats for diagnostics and soak tests.
  getVoiceStats(): VoiceLimitStats {
    return this.limiter.stats();
  }

  // Play a one-shot sound, respecting mute, voice caps and cooldowns.
  play(name: SoundName, opts: SoundPlayOptions = {}): void {
    const ctx = this.ctx;
    if (
      !ctx ||
      this.settings.muted ||
      this.hidden ||
      ctx.state !== 'running' ||
      !this.sfxBusNode ||
      !this.reverbInNode ||
      !this.noiseBuffer
    ) {
      return;
    }
    const def = SOUNDS[name];
    const now = ctx.currentTime;
    const when = now + 0.006 + (opts.delay ?? 0);
    const samplePlan = this.planSamplePlays(name, opts);

    // One shared limiter owns the global cap, per-sound cap and cooldown.
    // A denied cue returns here before any Web Audio node is created. When a
    // decoded sample is ready, the grant covers its real duration (which
    // depends on pitch and multi-unit timing) instead of the synth envelope.
    const rule = samplePlan
      ? { maxVoices: def.maxVoices, cooldownMs: def.cooldownMs, duration: samplePlan.duration }
      : def;
    const grant = this.limiter.tryPlay(name, rule, opts, now, when);
    if (!grant) return;

    const sfxBus = this.sfxBusNode;
    const reverbIn = this.reverbInNode;
    const noise = this.noiseBuffer;
    if (samplePlan) {
      this.playSamplePlays(ctx, samplePlan, grant.when, sfxBus, () => {
        playSound(name, ctx, sfxBus, reverbIn, noise, grant.when, opts);
      });
    } else {
      playSound(name, ctx, sfxBus, reverbIn, noise, grant.when, opts);
    }

    // After the cooldown and voice guards: only a cue that really plays ducks
    // the music, and only through MixDesk (never for stinger cues).
    const duckHold = DUCK_HOLD_SECONDS[name];
    if (duckHold !== undefined && this.desk) this.desk.duck(now, duckHold);
  }

  // Build the sample play schedule for one cue. Returns null when the bank has
  // no decoded sample for this key, so the caller keeps the synth fallback.
  private planSamplePlays(name: SoundName, opts: SoundPlayOptions): SamplePlayPlan | null {
    if (!this.sampleBank.has(name)) return null;
    const rawPitch = typeof opts.pitch === 'number' && Number.isFinite(opts.pitch) ? opts.pitch : 1;
    const basePitch = clampSamplePitch(rawPitch);
    const offsets: number[] = [];
    const pitchScales: number[] = [];
    if (name === 'roadBuild') {
      const rawCount = typeof opts.count === 'number' && Number.isFinite(opts.count) ? opts.count : 1;
      const count = Math.max(1, Math.min(5, Math.round(rawCount)));
      for (let i = 0; i < count; i++) {
        offsets.push(i * 0.035);
        pitchScales.push(Math.pow(2, (i * 2) / 12));
      }
    } else if (name === 'cargoLoad') {
      const rawCount = typeof opts.count === 'number' && Number.isFinite(opts.count) ? opts.count : 1;
      const count = Math.max(1, Math.min(12, Math.floor(rawCount)));
      const rawStart = typeof opts.start === 'number' && Number.isFinite(opts.start) ? opts.start : 1;
      const start = Math.max(1, Math.floor(rawStart));
      for (let i = 0; i < count; i++) {
        const unit = Math.min(10, start + i);
        offsets.push(i * 0.06);
        pitchScales.push(Math.pow(2, (unit - 1) / 10));
      }
    } else {
      offsets.push(0);
      pitchScales.push(1);
    }

    const plays: SamplePlayItem[] = [];
    let duration = 0;
    for (let i = 0; i < offsets.length; i++) {
      const sample = this.sampleBank.get(name);
      if (!sample) break;
      const offset = offsets[i] ?? 0;
      const scale = pitchScales[i] ?? 1;
      const rate = clampSamplePitch(basePitch * scale * samplePitchJitter(this.random));
      const gain = sample.gain * SAMPLE_CUE_TRIM * sampleGainJitter(this.random);
      duration = Math.max(duration, offset + sample.duration / rate);
      plays.push({ sample, offset, rate, gain });
    }
    if (plays.length === 0) return null;
    return { plays, duration };
  }

  // Play one sample cue. Buffer sources feed the same SFX bus as synth cues, so
  // volume, mute, hidden-tab and preset gains all apply. A broken or partial
  // audio graph falls back to the synth voice through the callback.
  private playSamplePlays(
    ctx: AudioContext,
    plan: SamplePlayPlan,
    when: number,
    sfxBus: AudioNode,
    fallback: () => void,
  ): void {
    try {
      if (typeof ctx.createBufferSource !== 'function' || typeof ctx.createGain !== 'function') {
        throw new Error('Buffer sample playback is not available.');
      }
      const scheduled: Array<{ source: AudioBufferSourceNode; startAt: number }> = [];
      for (const item of plan.plays) {
        const source = ctx.createBufferSource();
        source.buffer = item.sample.buffer;
        source.playbackRate.value = item.rate;
        const gain = ctx.createGain();
        gain.gain.value = item.gain;
        source.connect(gain);
        gain.connect(sfxBus);
        scheduled.push({ source, startAt: when + item.offset });
      }
      for (const entry of scheduled) entry.source.start(entry.startAt);
    } catch {
      fallback();
    }
  }

  setMuted(muted: boolean): void {
    if (this.settings.muted === muted) return;
    this.settings.muted = muted;
    this.save();
    this.applyGains();
    this.onSettingsChange?.(this.getSettings());
    const ctx = this.ctx;
    if (!ctx) return;
    this.refreshEngineLoop(ctx.currentTime);
    if (muted) {
      this.onDisable?.();
    } else if (ctx.state === 'suspended') {
      if (!this.hidden) {
        void ctx
          .resume()
          .then(() => this.enable())
          .catch(() => {});
      }
    } else {
      this.enable();
    }
  }

  setMusicVolume(value: number): void {
    const v = clamp01(value);
    if (v === this.settings.music) return;
    this.settings.music = v;
    this.save();
    this.applyGains();
    this.onSettingsChange?.(this.getSettings());
  }

  setSfxVolume(value: number): void {
    const v = clamp01(value);
    if (v === this.settings.sfx) return;
    this.settings.sfx = v;
    this.save();
    this.applyGains();
    this.onSettingsChange?.(this.getSettings());
  }

  // Pause audio when the tab is hidden and pick up again when it comes back.
  setHidden(hidden: boolean): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    const ctx = this.ctx;
    if (!ctx) return;
    this.desk?.setHidden(hidden, ctx.currentTime);
    this.refreshEngineLoop(ctx.currentTime);
    if (hidden) {
      this.onDisable?.();
      void ctx.suspend().catch(() => {});
    } else {
      void ctx
        .resume()
        .then(() => this.enable())
        .catch(() => {});
    }
  }

  // Call from the frame loop so a music duck releases when its hold ends.
  tick(): void {
    const ctx = this.ctx;
    if (!ctx || !this.desk) return;
    this.desk.tick(ctx.currentTime);
    if (
      this.engineActive &&
      !this.truckLoop &&
      this.canUseTruckEngineSamples() &&
      !this.settings.muted &&
      !this.hidden
    ) {
      this.refreshEngineLoop(ctx.currentTime);
    }
  }

  // All user gain changes go through the MixDesk; the bus trims stay fixed.
  private applyGains(): void {
    const ctx = this.ctx;
    if (!ctx || !this.desk) return;
    const now = ctx.currentTime;
    this.desk.setVolumes(this.settings.music, this.settings.sfx, now);
    this.desk.setMuted(this.settings.muted, now);
    this.desk.setHidden(this.hidden, now);
  }

  private save(): void {
    try {
      // Default preset, ambience volume and music track stay out of the JSON,
      // so the saved shape remains the original three keys until the player changes them.
      const data: StoredSoundSettings = { ...this.settings };
      if (this.preset !== DEFAULT_MIX_STATE.preset) data.preset = this.preset;
      if (this.ambienceVolume !== DEFAULT_AMBIENCE_VOLUME) data.ambience = this.ambienceVolume;
      if (this.musicTrack !== DEFAULT_TRACK_ID) data.track = this.musicTrack;
      if (this.musicTrackMode !== DEFAULT_TRACK_MODE) data.trackMode = this.musicTrackMode;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // Storage can be blocked. Sound still works for this session.
    }
  }
}
