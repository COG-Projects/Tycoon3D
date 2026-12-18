import { createNoiseBuffer, makeReverbImpulse, mtof } from './synth';
import {
  DEFAULT_TRACK_MODE,
  LayeredMusic,
  isTrackMode,
  type MusicContextLike,
  type TrackMode,
} from './musicLayers';
import { MusicMixer } from './musicMixer';
import {
  createMusicMaster,
  masterSettingsForTrack,
  type MasterContextLike,
  type MusicMaster,
} from './musicMaster';
import {
  DEFAULT_TRACK_ID,
  getTrack,
  isTrackId,
  type LayerId,
  type MusicStateName,
  type MusicTrackId,
} from './musicTracks';

// Endless synthesized music. The theme (72 BPM, C major, 16-bar loop, six
// layers) lives in musicTheme.ts and the layer player lives in musicLayers.ts.
// This engine owns the audio graph around it: fade in and out, pause softness,
// stinger ducking, the light reverb and the reward stingers.

export type MusicState = MusicStateName;
export type StingerKind = 'first' | 'payback';

const FADE_IN_SECONDS = 2.0;
const START_DELAY_SECONDS = 0.15;
const POLL_MS = 40;

// Stinger voice levels.
const STINGER_NOTE = 0.15;
const STINGER_BELL = 0.075;

export class MusicEngine {
  private ctx: AudioContext | null = null;
  private attached = false;

  private fadeGain: GainNode | null = null;
  private pauseGain: GainNode | null = null;
  private layersSum: GainNode | null = null;
  private stingerGain: GainNode | null = null;
  private master: MusicMaster | null = null;
  private reverbSend: GainNode | null = null;

  private noise: AudioBuffer | null = null;
  private player: LayeredMusic | null = null;
  private mixer: MusicMixer | null = null;
  private timer: number | null = null;
  private running = false;

  private state: MusicState = 'calm';
  private trackId: MusicTrackId = DEFAULT_TRACK_ID;
  private trackMode: TrackMode = DEFAULT_TRACK_MODE;
  private paused = false;
  private muted = false;
  private hidden = false;
  private duckUntil = 0;
  private ducking = false;

  // Called once by the audio engine when the AudioContext exists.
  attach(ctx: AudioContext, musicBus: AudioNode): void {
    if (this.attached) return;
    this.ctx = ctx;

    const fade = ctx.createGain();
    fade.gain.value = 0;
    const pause = ctx.createGain();
    pause.gain.value = this.paused ? 0.4 : 1;
    const layersSum = ctx.createGain();
    layersSum.gain.value = 1;
    const stingerGain = ctx.createGain();
    stingerGain.gain.value = 1;
    // Warm master bus between the mix and the fade: gentle low-pass and low-mid
    // warmth, per-track stereo width, a soft limiter and safe makeup gain. User
    // sound settings stay outside this chain, so they are never changed.
    const master = createMusicMaster(ctx as unknown as MasterContextLike, fade);
    layersSum.connect(pause);
    stingerGain.connect(pause);
    pause.connect(master.input as unknown as AudioNode);
    fade.connect(musicBus);

    // Light room for the music. The sends are tapped after the layer gains and
    // ducking, and the wet signal returns into the pause/fade/volume chain, so
    // layer fades, pause, mute and the Music slider all act on the room too.
    // The layer send amount follows the selected track.
    const convolver = ctx.createConvolver();
    convolver.buffer = makeReverbImpulse(ctx);
    const wet = ctx.createGain();
    wet.gain.value = 0.85;
    const layerSend = ctx.createGain();
    layerSend.gain.value = masterSettingsForTrack(this.trackId).reverbSend;
    const stingerSend = ctx.createGain();
    stingerSend.gain.value = 0.3;
    layersSum.connect(layerSend);
    layerSend.connect(convolver);
    stingerGain.connect(stingerSend);
    stingerSend.connect(convolver);
    convolver.connect(wet);
    wet.connect(pause);

    this.noise = createNoiseBuffer(ctx);
    // The mixer owns the layer player and its mute/hidden gate. The player
    // feeds the gate and the gate feeds the layer sum (and its room send), so
    // mute and a hidden tab fade the music without stopping the loop: the bar
    // clock and bar position stay where they are.
    const mixer = new MusicMixer({
      ctx: ctx as unknown as MusicContextLike,
      destination: layersSum,
      noise: this.noise,
      state: this.state,
      track: this.trackId,
      mode: this.trackMode,
      muted: this.muted,
      hidden: this.hidden,
    });
    this.mixer = mixer;
    this.player = mixer.getPlayer();

    this.fadeGain = fade;
    this.pauseGain = pause;
    this.layersSum = layersSum;
    this.stingerGain = stingerGain;
    this.master = master;
    this.reverbSend = layerSend;
    master.setTrack(this.trackId);
    this.attached = true;
  }

  // Start (or restart) scheduling. Fades in over two seconds.
  start(): void {
    const ctx = this.ctx;
    if (this.running || !ctx || !this.attached || !this.fadeGain || !this.player) return;
    this.running = true;
    const now = ctx.currentTime;
    this.fadeGain.gain.cancelScheduledValues(now);
    this.fadeGain.gain.setValueAtTime(0, now);
    this.fadeGain.gain.linearRampToValueAtTime(1, now + FADE_IN_SECONDS);
    if (this.mixer) this.mixer.start(now + START_DELAY_SECONDS);
    else this.player.start(now + START_DELAY_SECONDS);
    this.timer = window.setInterval(this.tick, POLL_MS);
    this.tick();
  }

  // Stop scheduling and fade out fast. Used for mute and hidden tabs.
  stop(): void {
    if (!this.running) return;
    this.running = false;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    if (this.mixer) this.mixer.stop();
    else this.player?.stop();
    const ctx = this.ctx;
    const fade = this.fadeGain;
    if (ctx && fade) {
      const now = ctx.currentTime;
      fade.gain.cancelScheduledValues(now);
      fade.gain.setTargetAtTime(0, now, 0.04);
    }
  }

  setState(state: MusicState): void {
    if (this.state === state) return;
    this.state = state;
    if (this.mixer) this.mixer.setState(state);
    else this.player?.setState(state);
  }

  // Select the music track. Works before attach (saved choice) and live after
  // attach (the mixer and player restart at bar 0 of the new track).
  getTrackId(): MusicTrackId {
    return this.trackId;
  }

  setTrack(trackId: MusicTrackId): void {
    if (!isTrackId(trackId) || trackId === this.trackId) return;
    this.trackId = trackId;
    this.applyTrackMaster(trackId);
    if (this.mixer) this.mixer.setTrack(trackId);
    else this.player?.setTrack(trackId);
  }

  // Per-track master width, warmth and reverb send. Smooth on the send so a live
  // track or radio change never clicks.
  private applyTrackMaster(trackId: MusicTrackId): void {
    const settings = masterSettingsForTrack(trackId);
    this.master?.setTrack(settings.trackId);
    const send = this.reverbSend;
    const ctx = this.ctx;
    if (send && ctx) {
      const now = ctx.currentTime;
      const param = send.gain;
      param.cancelScheduledValues(now);
      param.setTargetAtTime(settings.reverbSend, now, 0.2);
    }
  }

  // Radio track mode: single keeps the chosen track, inOrder and shuffle rotate
  // after the configured loops with an equal-power crossfade. Works before
  // attach (saved setting) and live after attach.
  getTrackMode(): TrackMode {
    return this.trackMode;
  }

  setTrackMode(mode: TrackMode): void {
    if (!isTrackMode(mode) || mode === this.trackMode) return;
    this.trackMode = mode;
    this.mixer?.setMode(mode);
  }

  // Mute and hidden-tab gates. They close the MusicMixer gate with a smooth
  // fade instead of stopping the player, so the loop never restarts at bar 0.
  setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    this.mixer?.setMuted(muted);
  }

  setHidden(hidden: boolean): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    this.mixer?.setHidden(hidden);
  }

  // The mixer over the layer player, or null before attach.
  getMixer(): MusicMixer | null {
    return this.mixer;
  }

  // Pause keeps the music playing, softly, and silences the engine (handled by the director).
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    const ctx = this.ctx;
    if (ctx && this.pauseGain) {
      this.pauseGain.gain.setTargetAtTime(paused ? 0.4 : 1, ctx.currentTime, 0.2);
    }
  }

  // Current layer gain values (for tests and debugging). Null before attach.
  getLayerGains(): Record<LayerId, number> | null {
    return this.player ? this.player.currentGains() : null;
  }

  // Short musical reward in the same key, played over the loop while the loop ducks.
  playStinger(kind: StingerKind): void {
    const ctx = this.ctx;
    if (!this.running || !ctx || !this.stingerGain) return;
    const t = ctx.currentTime + 0.22;
    // The reward figure follows the selected track's key so it always fits.
    const stinger = getTrack(this.trackId).stinger;
    if (kind === 'first') {
      // Rising arpeggio, then a soft top bell.
      stinger.run.forEach((midi, i) => {
        this.stingerNote(mtof(midi), t + i * 0.11, STINGER_NOTE, 0.5, 0.6);
      });
      this.stingerNote(mtof(stinger.bell), t + stinger.run.length * 0.11 + 0.05, STINGER_BELL, 1.0, 0.3);
      this.duckUntil = t + 1.15;
    } else {
      // About two seconds: rising run, then a warm bell chord.
      stinger.run.forEach((midi, i) => {
        this.stingerNote(mtof(midi), t + i * 0.12, STINGER_NOTE, 0.5, 0.6);
      });
      const chordAt = t + 0.56;
      for (const midi of stinger.chord) {
        this.stingerNote(mtof(midi), chordAt, STINGER_BELL, 1.5, 0.4);
      }
      this.stingerNote(mtof(stinger.sparkle), chordAt, STINGER_BELL * 0.65, 1.2, 0.3);
      this.duckUntil = t + 1.85;
    }
  }

  private readonly tick = (): void => {
    const ctx = this.ctx;
    if (!this.running || !ctx || !this.layersSum || !this.player) return;
    const now = ctx.currentTime;
    if (this.mixer) this.mixer.update(now);
    else this.player.update(now);
    // Radio rotation can move the live track; keep the engine, master and stingers in step.
    const liveTrack = this.mixer?.getTrackId();
    if (liveTrack && liveTrack !== this.trackId) {
      this.trackId = liveTrack;
      this.applyTrackMaster(liveTrack);
    }
    // Stingers duck the loop through the layer sum only. MixDesk ducking (SFX
    // cues) never overlaps a stinger, so no sound is ducked twice.
    const wantDuck = now < this.duckUntil;
    if (wantDuck !== this.ducking) {
      this.ducking = wantDuck;
      this.layersSum.gain.setTargetAtTime(wantDuck ? 0.5 : 1, now, wantDuck ? 0.05 : 0.25);
    }
  };

  // Stinger voice: warm chime, routed to the unducked stinger bus.
  private stingerNote(freq: number, when: number, gain: number, decay: number, harm: number): void {
    const ctx = this.ctx;
    const dest = this.stingerGain;
    if (!ctx || !dest) return;

    const partials: ReadonlyArray<readonly [number, OscillatorType, number, number]> = [
      [1, 'sine', 1, decay],
      [2, 'sine', 0.24, decay * 0.6],
      [3, 'triangle', 0.07 * harm, decay * 0.35],
    ];
    for (const [ratio, type, amp, d] of partials) {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = freq * ratio;
      const env = ctx.createGain();
      const peak = gain * amp;
      env.gain.setValueAtTime(0.0001, when);
      env.gain.linearRampToValueAtTime(peak, when + 0.005);
      env.gain.exponentialRampToValueAtTime(0.0001, when + 0.005 + d);
      env.gain.setValueAtTime(0, when + 0.005 + d + 0.01);
      osc.connect(env);
      env.connect(dest);
      osc.start(when);
      osc.stop(when + d + 0.08);
    }
  }
}
