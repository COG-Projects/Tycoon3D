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
const MAX_VOICES = 8;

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

interface VoiceEnd {
  end: number;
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

  // Soft engine loop, heard only while the truck drives.
  private engineOut: GainNode | null = null;
  private engineOscA: OscillatorNode | null = null;
  private engineOscB: OscillatorNode | null = null;
  private engineActive = false;
  private engineLoaded = false;

  private voices: VoiceEnd[] = [];
  private readonly soundVoices = new Map<SoundName, number[]>();
  private readonly lastPlayed = new Map<SoundName, number>();

  constructor() {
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

  isMuted(): boolean {
    return this.settings.muted;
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

    this.onContextCreated?.(ctx);
  }

  // Start or stop the soft truck engine loop.
  setEngine(active: boolean, loaded: boolean): void {
    const ctx = this.ctx;
    if (!ctx || !this.engineOut || !this.engineOscA || !this.engineOscB) return;
    if (active === this.engineActive && loaded === this.engineLoaded) return;
    this.engineActive = active;
    this.engineLoaded = loaded;
    const now = ctx.currentTime;
    this.engineOut.gain.setTargetAtTime(active ? ENGINE_GAIN : 0, now, active ? 0.18 : 0.1);
    const mult = loaded ? 1.06 : 1;
    this.engineOscA.frequency.setTargetAtTime(55 * mult, now, 0.2);
    this.engineOscB.frequency.setTargetAtTime(82.5 * mult, now, 0.2);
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

    this.voices = this.voices.filter((v) => v.end > now);
    let ends = this.soundVoices.get(name);
    if (!ends) {
      ends = [];
      this.soundVoices.set(name, ends);
    }
    for (let i = ends.length - 1; i >= 0; i--) {
      if (ends[i] <= now) ends.splice(i, 1);
    }
    if (this.voices.length >= MAX_VOICES || ends.length >= def.maxVoices) return;

    const last = this.lastPlayed.get(name);
    if (last !== undefined && now - last < def.cooldownMs / 1000) return;

    const when = now + 0.006 + (opts.delay ?? 0);
    playSound(name, ctx, this.sfxBusNode, this.reverbInNode, this.noiseBuffer, when, opts);

    // After the cooldown and voice guards: only a cue that really plays ducks
    // the music, and only through MixDesk (never for stinger cues).
    const duckHold = DUCK_HOLD_SECONDS[name];
    if (duckHold !== undefined && this.desk) this.desk.duck(now, duckHold);

    const end = when + (def.durationFor ? def.durationFor(opts) : def.duration);
    this.lastPlayed.set(name, now);
    ends.push(end);
    this.voices.push({ end });
  }

  setMuted(muted: boolean): void {
    if (this.settings.muted === muted) return;
    this.settings.muted = muted;
    this.save();
    this.applyGains();
    this.onSettingsChange?.(this.getSettings());
    const ctx = this.ctx;
    if (!ctx) return;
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
