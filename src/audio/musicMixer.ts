import {
  LayeredMusic,
  type LayerEvent,
  type MusicContextLike,
  type MusicGainLike,
} from './musicLayers';
import { isTrackId, resolveTrackId, type MixLevels, type MusicStateName, type MusicTrackId } from './musicTracks';

// State-driven mixer for the layered music loop.
//
// The theme (musicTheme.ts) says what each state plays in each phrase and the
// layer player (musicLayers.ts) schedules bars and fades layers on bar lines.
// The mixer is the single control point between that player and the music bus:
//
// - state: calm, work, drive and alert. setState() is forwarded to the player,
//   which applies it on the next bar line with the same two-beat layer fades.
//   A state change never resets the loop clock.
// - mute and hidden tab: one gain gate after the layer stage. When sound is
//   muted or the tab is hidden the gate closes with a smooth fade (setTarget
//   with MIXER_GATE_TAU). When sound can play again the gate opens with the
//   same smooth fade. The player keeps its bar position, so mute and tab
//   switches never restart the loop.
// - loop bookkeeping: last bar, loop bar and loop count for callers and tests.
//
// A real AudioContext fits the structural types below; tests use fakes.

// Time constant of the mixer gate fade, in seconds. The gate reaches about 95%
// of its target in three time constants (0.36 s).
export const MIXER_GATE_TAU = 0.12;

export type MixerGateReason = 'start' | 'stop' | 'mute' | 'unmute' | 'hidden' | 'visible';

export interface MixerGateEvent {
  type: 'gate';
  target: number;
  time: number;
  audible: boolean;
  reason: MixerGateReason;
}

export type MixerEvent = LayerEvent | MixerGateEvent;

export interface MusicMixerOptions {
  ctx: MusicContextLike;
  destination: unknown;
  noise?: unknown;
  state?: MusicStateName;
  track?: MusicTrackId;
  muted?: boolean;
  hidden?: boolean;
  onEvent?: (event: MixerEvent) => void;
}

export class MusicMixer {
  private readonly ctx: MusicContextLike;
  private readonly gate: MusicGainLike;
  private readonly player: LayeredMusic;
  private readonly onEvent?: (event: MixerEvent) => void;

  private stateName: MusicStateName;
  private trackId: MusicTrackId;
  private muted: boolean;
  private hidden: boolean;
  private running = false;
  private gateTarget = 0;
  private lastBar = -1;
  private loopBar = 0;

  constructor(options: MusicMixerOptions) {
    this.ctx = options.ctx;
    this.onEvent = options.onEvent;
    this.stateName = options.state ?? 'calm';
    this.trackId = resolveTrackId(options.track);
    this.muted = options.muted === true;
    this.hidden = options.hidden === true;

    const gate = options.ctx.createGain();
    gate.gain.value = 0;
    gate.connect(options.destination);
    this.gate = gate;

    this.player = new LayeredMusic({
      ctx: options.ctx,
      destination: gate,
      noise: options.noise,
      state: this.stateName,
      track: this.trackId,
      onEvent: (event) => {
        if (event.type === 'bar') {
          this.lastBar = event.bar;
          this.loopBar = event.loopBar;
        }
        this.onEvent?.(event);
      },
    });
  }

  getState(): MusicStateName {
    return this.stateName;
  }

  getTrackId(): MusicTrackId {
    return this.trackId;
  }

  // The layer player under the mixer gate. MusicEngine owns its graph around
  // it and keeps this player as its scheduling handle.
  getPlayer(): LayeredMusic {
    return this.player;
  }

  isRunning(): boolean {
    return this.running;
  }

  isMuted(): boolean {
    return this.muted;
  }

  isHidden(): boolean {
    return this.hidden;
  }

  // Sound can play only while the loop runs in a visible, unmuted page.
  isAudible(): boolean {
    return this.running && !this.muted && !this.hidden;
  }

  // Last gate target: 1 open, 0 closed.
  getGateTarget(): number {
    return this.gateTarget;
  }

  getBarsScheduled(): number {
    return this.player.getBarsScheduled();
  }

  getNextBarTime(): number {
    return this.player.getNextBarTime();
  }

  // Last scheduled bar since start (-1 before the first bar) and its loop
  // position (0..LOOP_BARS-1).
  getLastBar(): number {
    return this.lastBar;
  }

  getLoopBar(): number {
    return this.loopBar;
  }

  getLoopCount(): number {
    return this.lastBar < 0 ? 0 : Math.floor(this.lastBar / this.player.getLoopBars());
  }

  currentGains(): MixLevels {
    return this.player.currentGains();
  }

  // The new state takes effect on the next bar line (the first bar not yet
  // scheduled). The loop keeps its bar clock and bar count.
  setState(state: MusicStateName): void {
    if (this.stateName === state) return;
    this.stateName = state;
    this.player.setState(state);
  }

  // Switch to another track. The loop restarts at bar 0 for the new track; the
  // gate, mute, hidden and state are kept, so a live switch fades in cleanly.
  setTrack(trackId: MusicTrackId): void {
    if (!isTrackId(trackId) || trackId === this.trackId) return;
    this.trackId = trackId;
    this.player.setTrack(trackId);
    this.lastBar = -1;
    this.loopBar = 0;
  }

  setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    if (this.running) this.applyGate(muted ? 'mute' : 'unmute');
  }

  setHidden(hidden: boolean): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    if (this.running) this.applyGate(hidden ? 'hidden' : 'visible');
  }

  // Start the loop with bar 0 at `when` (default: now). Ignored while running.
  start(when: number = this.ctx.currentTime): void {
    if (this.running) return;
    this.running = true;
    this.lastBar = -1;
    this.loopBar = 0;
    this.player.start(when);
    this.scheduleGate(this.isAudible() ? 1 : 0, when, 'start');
  }

  // Stop scheduling and silence the layer stage. The gate closes too, so a
  // later start fades in cleanly from silence.
  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.player.stop();
    this.scheduleGate(0, this.ctx.currentTime, 'stop');
  }

  // Schedule every bar inside the lookahead window. Call often (for example
  // every 40 ms).
  update(now: number): void {
    this.player.update(now);
  }

  private applyGate(reason: MixerGateReason): void {
    this.scheduleGate(this.isAudible() ? 1 : 0, this.ctx.currentTime, reason);
  }

  private scheduleGate(target: number, time: number, reason: MixerGateReason): void {
    this.gateTarget = target;
    const gain = this.gate.gain;
    gain.cancelScheduledValues(time);
    gain.setTargetAtTime(target, time, MIXER_GATE_TAU);
    this.onEvent?.({
      type: 'gate',
      target,
      time,
      audible: this.isAudible(),
      reason,
    });
  }
}
