import {
  CROSSFADE_STEPS,
  DEFAULT_TRACK_MODE,
  LOOKAHEAD_SECONDS,
  RADIO_CROSSFADE_SECONDS,
  RADIO_LOOPS_PER_TRACK,
  TRACK_SWITCH_DELAY_SECONDS,
  LayeredMusic,
  equalPowerCrossfade,
  isTrackMode,
  nextTrackForMode,
  type LayerEvent,
  type MusicContextLike,
  type MusicGainLike,
  type TrackMode,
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
// - radio rotation: inOrder or shuffle mode plays a track for `loopsPerTrack`
//   full loops (default RADIO_LOOPS_PER_TRACK), then starts the next track on
//   its bar 0 with an equal-power crossfade over RADIO_CROSSFADE_SECONDS. Each
//   track gets its own deck gain (sitting before the gate), so both tracks fade
//   smoothly across the seam. Single mode keeps the direct player-to-gate wiring.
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
  mode?: TrackMode;
  loopsPerTrack?: number;
  random?: () => number;
  onEvent?: (event: MixerEvent) => void;
}

interface OutgoingDeck {
  player: LayeredMusic;
  gain: MusicGainLike;
  stopAt: number;
}

export class MusicMixer {
  private readonly ctx: MusicContextLike;
  private readonly gate: MusicGainLike;
  private readonly noise: unknown;
  private player: LayeredMusic;
  private deckGain: MusicGainLike | null = null;
  private readonly outgoing: OutgoingDeck[] = [];
  private readonly onEvent?: (event: MixerEvent) => void;
  private readonly loopsPerTrack: number;
  private readonly random: () => number;

  private stateName: MusicStateName;
  private trackId: MusicTrackId;
  private mode: TrackMode;
  private muted: boolean;
  private hidden: boolean;
  private running = false;
  private gateTarget = 0;
  private lastBar = -1;
  private loopBar = 0;
  private rotations = 0;

  constructor(options: MusicMixerOptions) {
    this.ctx = options.ctx;
    this.noise = options.noise ?? null;
    this.onEvent = options.onEvent;
    this.stateName = options.state ?? 'calm';
    this.trackId = resolveTrackId(options.track);
    this.mode = isTrackMode(options.mode) ? options.mode : DEFAULT_TRACK_MODE;
    const loops = options.loopsPerTrack ?? RADIO_LOOPS_PER_TRACK;
    this.loopsPerTrack = Number.isFinite(loops) && loops >= 1 ? Math.floor(loops) : RADIO_LOOPS_PER_TRACK;
    this.random = options.random ?? Math.random;
    this.muted = options.muted === true;
    this.hidden = options.hidden === true;

    const gate = options.ctx.createGain();
    gate.gain.value = 0;
    gate.connect(options.destination);
    this.gate = gate;

    this.player = this.buildActive(this.trackId, this.mode !== 'single');
  }

  // Create a deck gain in front of the mixer gate. Only radio mode uses decks;
  // single mode wires the player straight into the gate as before.
  private createDeck(initial: number): MusicGainLike {
    const deck = this.ctx.createGain();
    deck.gain.value = initial;
    deck.connect(this.gate);
    return deck;
  }

  private createPlayer(trackId: MusicTrackId, destination: unknown): LayeredMusic {
    return new LayeredMusic({
      ctx: this.ctx,
      destination,
      noise: this.noise,
      state: this.stateName,
      track: trackId,
      onEvent: (event) => {
        if (event.type === 'bar') {
          this.lastBar = event.bar;
          this.loopBar = event.loopBar;
        }
        this.onEvent?.(event);
      },
    });
  }

  private buildActive(trackId: MusicTrackId, radio: boolean): LayeredMusic {
    if (radio) {
      this.deckGain = this.createDeck(1);
      return this.createPlayer(trackId, this.deckGain);
    }
    this.deckGain = null;
    return this.createPlayer(trackId, this.gate);
  }

  // Start the active player and set its radio bar limit (full loops only).
  private startActive(when: number): void {
    this.player.setBarLimit(this.mode !== 'single' && this.running ? this.loopsPerTrack * this.player.getLoopBars() : null);
    this.player.start(when);
  }

  getState(): MusicStateName {
    return this.stateName;
  }

  getTrackId(): MusicTrackId {
    return this.trackId;
  }

  getMode(): TrackMode {
    return this.mode;
  }

  getLoopsPerTrack(): number {
    return this.loopsPerTrack;
  }

  // How many radio handoffs this mixer has done since it was created.
  getRotations(): number {
    return this.rotations;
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

  // Switch to another track. In single mode the loop restarts at bar 0 for the
  // new track on a fresh player stage. In radio mode the new track starts on
  // its bar line with an equal-power crossfade while the old track fades out.
  // Gate, mute, hidden and state are kept in both cases.
  setTrack(trackId: MusicTrackId): void {
    if (!isTrackId(trackId) || trackId === this.trackId) return;
    if (this.mode !== 'single' && this.running && this.deckGain) {
      this.beginCrossfade(trackId, this.ctx.currentTime + TRACK_SWITCH_DELAY_SECONDS);
      return;
    }
    this.trackId = trackId;
    this.player.setTrack(trackId);
    this.lastBar = -1;
    this.loopBar = 0;
  }

  // Pick the track mode. Switching between single and radio wiring restarts the
  // active stage once; inOrder <-> shuffle keeps the current loop and clock.
  setMode(mode: TrackMode): void {
    if (!isTrackMode(mode) || this.mode === mode) return;
    const radioBefore = this.mode !== 'single';
    this.mode = mode;
    const radioAfter = mode !== 'single';
    if (!this.running || radioBefore === radioAfter) return;
    this.player.stop();
    this.stopOutgoing();
    this.player = this.buildActive(this.trackId, radioAfter);
    this.lastBar = -1;
    this.loopBar = 0;
    this.startActive(this.ctx.currentTime);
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
    this.stopOutgoing();
    const radio = this.mode !== 'single';
    if (radio !== (this.deckGain !== null)) {
      this.player.stop();
      this.player = this.buildActive(this.trackId, radio);
    }
    this.startActive(when);
    this.scheduleGate(this.isAudible() ? 1 : 0, when, 'start');
  }

  // Stop scheduling and silence the layer stage. The gate closes too, so a
  // later start fades in cleanly from silence.
  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.player.stop();
    this.stopOutgoing();
    this.scheduleGate(0, this.ctx.currentTime, 'stop');
  }

  // Schedule every bar inside the lookahead window and run the radio handoff
  // when the active track reaches its loop limit. Call often (for example
  // every 40 ms).
  update(now: number): void {
    this.reapOutgoing(now);
    this.player.update(now);
    if (!this.running || this.mode === 'single' || this.deckGain === null) return;
    const handoffBar = this.loopsPerTrack * this.player.getLoopBars();
    if (this.player.isRunning() && this.player.getBarsScheduled() >= handoffBar) {
      // The bar limit stopped the player at the handoff bar line; start the
      // next track there once that time enters the scheduling lookahead.
      const handoffTime = this.player.getNextBarTime();
      if (handoffTime <= now + LOOKAHEAD_SECONDS + 1e-9) {
        const nextTrack = nextTrackForMode(this.trackId, this.mode, this.random);
        this.beginCrossfade(nextTrack, handoffTime);
        this.player.update(now);
      }
    }
  }

  // Hand the music to `nextTrackId` at `handoffTime` (a bar line): the old
  // track's deck fades out and the new track's deck fades in along equal-power
  // curves over RADIO_CROSSFADE_SECONDS. The new track plays bar 0 at the handoff.
  private beginCrossfade(nextTrackId: MusicTrackId, handoffTime: number): void {
    const oldPlayer = this.player;
    const oldDeck = this.deckGain ?? this.createDeck(1);
    const oldParam = oldDeck.gain;
    oldParam.cancelScheduledValues(handoffTime);
    oldParam.setValueAtTime(1, handoffTime);
    const newDeck = this.createDeck(0);
    const newParam = newDeck.gain;
    newParam.setValueAtTime(0, handoffTime);
    for (let step = 1; step <= CROSSFADE_STEPS; step += 1) {
      const progress = step / CROSSFADE_STEPS;
      const at = handoffTime + RADIO_CROSSFADE_SECONDS * progress;
      const curve = equalPowerCrossfade(progress);
      oldParam.linearRampToValueAtTime(curve.out, at);
      newParam.linearRampToValueAtTime(curve.in, at);
    }
    const nextPlayer = this.createPlayer(nextTrackId, newDeck);
    nextPlayer.setBarLimit(this.loopsPerTrack * nextPlayer.getLoopBars());
    nextPlayer.start(handoffTime);
    this.outgoing.push({
      player: oldPlayer,
      gain: oldDeck,
      stopAt: handoffTime + RADIO_CROSSFADE_SECONDS + 0.05,
    });
    this.player = nextPlayer;
    this.deckGain = newDeck;
    this.trackId = nextTrackId;
    this.lastBar = -1;
    this.loopBar = 0;
    this.rotations += 1;
    this.onEvent?.({ type: 'track', track: nextTrackId, bar: 0, time: handoffTime });
  }

  private reapOutgoing(now: number): void {
    for (let i = this.outgoing.length - 1; i >= 0; i -= 1) {
      const deck = this.outgoing[i];
      if (now >= deck.stopAt) {
        deck.player.stop();
        this.outgoing.splice(i, 1);
      }
    }
  }

  private stopOutgoing(): void {
    for (const deck of this.outgoing) deck.player.stop();
    this.outgoing.length = 0;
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
