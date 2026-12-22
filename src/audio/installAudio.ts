import './audio.css';
import type { Simulation } from '../sim/simulation';
import { AmbienceCues } from './ambienceCues';
import { AudioEngine } from './audioEngine';
import { Director } from './director';
import { TRACK_MODES, TRACK_MODE_LABELS, type MusicContextLike, type TrackMode } from './musicLayers';
import { MusicEngine } from './music';
import { MIX_PRESET_NAMES, MIX_PRESETS, type MixPresetName } from './mixPresets';
import { TRACKS, TRACK_IDS, resolveTrackId, type MusicTrackId } from './musicTracks';
import { createNoiseBuffer } from './synth';
import {
  TRANSPORT_VOICE_BOUNDS,
  type EngineLoopKind,
  type TransportCueHost,
  type TransportCuePlay,
  type TransportLoopPlay,
} from './transportVoices';
import { SAMPLE_CUE_TRIM, type DecodedSample, type SampleBank } from './sampleBank';

// The one entry call: installAudio(sim) after the simulation is made.
// It adds the Sound controls, listens for input, watches toasts, and runs a small
// frame loop that feeds the director, the ambience beds and the mix desk.

let installed = false;
let installedDirector: Director | null = null;
let installedEngine: AudioEngine | null = null;
let installedTransportHost: TransportAudioHost | null = null;

// Live wiring made by the last installAudio call, for tests and diagnostics.
export function getInstalledAudioDirector(): Director | null {
  return installedDirector;
}

export function getInstalledAudioEngine(): AudioEngine | null {
  return installedEngine;
}

export function getInstalledTransportAudioHost(): TransportAudioHost | null {
  return installedTransportHost;
}

const TRANSPORT_LOOP_FADE_SECONDS = 0.12;
const TRANSPORT_LOOP_SMOOTH_SECONDS = 0.06;

export interface TransportAudioHostState {
  readonly activeLoops: number;
  readonly loopIds: readonly EngineLoopKind[];
  readonly sampleCuesPlayed: number;
  readonly fallbackCuesPlayed: number;
}

interface TransportLoopVoice {
  readonly loopId: EngineLoopKind;
  readonly source: AudioBufferSourceNode;
  readonly gain: GainNode;
  readonly panner: StereoPannerNode | null;
  readonly baseGain: number;
}

function finiteTime(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function clampSigned(value: unknown, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return Math.max(min, Math.min(max, n));
}

function setParamTarget(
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

// Web Audio host for transport cues and engine loops. Cue samples play through
// a gain and stereo panner with the old oscillator cue as fallback. Engine
// loops play generated samples as long-running looping buffer sources, keyed by
// vehicle, and fade out when they stop being requested or the audio graph resets.
// The host outputs on the gated bus given by installAudio, so mix, mute and
// hidden-tab rules stay in the existing engine graph.
export class TransportAudioHost implements TransportCueHost {
  private readonly loops = new Map<string, TransportLoopVoice>();
  private readonly maxLoops: number;
  private sampleCues = 0;
  private fallbackCues = 0;

  constructor(
    private readonly ctx: AudioContext,
    private readonly destination: AudioNode,
    private readonly sampleBank: SampleBank | null = null,
    options: { maxLoops?: number } = {},
  ) {
    const requested = options.maxLoops;
    this.maxLoops =
      typeof requested === 'number' && Number.isFinite(requested)
        ? Math.max(1, Math.min(32, Math.floor(requested)))
        : TRANSPORT_VOICE_BOUNDS.maxEngineLoops;
  }

  getDebugState(): TransportAudioHostState {
    return {
      activeLoops: this.loops.size,
      loopIds: [...this.loops.values()].map((voice) => voice.loopId),
      sampleCuesPlayed: this.sampleCues,
      fallbackCuesPlayed: this.fallbackCues,
    };
  }

  playCue(play: TransportCuePlay): void {
    const ctx = this.ctx;
    if (!ctx || play.gain <= 0) return;
    const now = finiteTime(ctx.currentTime);
    const duration = Math.max(0.08, Math.min(2.5, play.durationSeconds));
    const sample = this.sampleForCue(play.cueId);
    if (sample && typeof ctx.createBufferSource === 'function') {
      try {
        this.playSampleCue(play, sample, now, duration);
        this.sampleCues += 1;
        return;
      } catch {
        // Fall back to the oscillator cue when the graph or sample fails.
      }
    }
    this.fallbackCues += 1;
    this.playOscillatorCue(play, now, duration);
  }

  // Replace the active engine loop set for this frame. Existing voices are
  // reused across frames; stopped voices fade out and remain capped while
  // active. `maxLoops` also caps raw caller input, not only the voice bank.
  setLoops(loops: readonly TransportLoopPlay[]): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = finiteTime(ctx.currentTime);
    const desired = new Map<string, TransportLoopPlay>();
    const seen = new Set<string>();
    if (Array.isArray(loops)) {
      for (const play of loops) {
        if (!play || typeof play !== 'object') continue;
        if (!Number.isFinite(play.gain) || play.gain <= 0) continue;
        const key = `${play.family}:${String(play.vehicleId)}`;
        if (seen.has(key)) continue;
        const existing = this.loops.get(key);
        const reusable = existing !== undefined && existing.loopId === play.loopId;
        // A new voice with no decoded sample cannot start; skip it without
        // consuming one of the loop slots so usable vehicles still fill the cap.
        if (!reusable && !this.sampleForLoop(play.loopId)) continue;
        if (desired.size >= this.maxLoops) break;
        seen.add(key);
        desired.set(key, play);
      }
    }

    for (const [key, voice] of [...this.loops]) {
      const next = desired.get(key);
      if (!next || next.loopId !== voice.loopId) {
        this.fadeOutLoop(voice, now);
        this.loops.delete(key);
      }
    }

    for (const [key, play] of desired) {
      let voice = this.loops.get(key);
      if (!voice) {
        voice = this.createLoopVoice(play, now) ?? undefined;
        if (!voice) continue;
        this.loops.set(key, voice);
      }
      this.updateLoopVoice(voice, play, now);
    }
  }

  dispose(): void {
    const now = finiteTime(this.ctx.currentTime);
    for (const voice of this.loops.values()) this.fadeOutLoop(voice, now);
    this.loops.clear();
  }

  private sampleForCue(cueId: string): DecodedSample | null {
    if (!this.sampleBank || !this.sampleBank.has(cueId)) return null;
    return this.sampleBank.get(cueId) ?? null;
  }

  private sampleForLoop(loopId: EngineLoopKind): DecodedSample | null {
    if (!this.sampleBank || !this.sampleBank.has(loopId)) return null;
    return this.sampleBank.peek(loopId) ?? this.sampleBank.get(loopId);
  }

  private playSampleCue(
    play: TransportCuePlay,
    sample: DecodedSample,
    now: number,
    duration: number,
  ): void {
    const ctx = this.ctx;
    const gain = ctx.createGain();
    const level = Math.max(0.0002, Math.min(1, play.gain) * sample.gain * SAMPLE_CUE_TRIM);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(level, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(clampSigned(play.pan, -1, 1), now);
      panner.connect(this.destination);
      gain.connect(panner);
    } else {
      gain.connect(this.destination);
    }
    const source = ctx.createBufferSource();
    source.buffer = sample.buffer;
    source.loop = false;
    const rate = source.playbackRate as (AudioParam & { setValueAtTime?: (v: number, t: number) => unknown }) | undefined;
    if (rate) {
      if (typeof rate.setValueAtTime === 'function') rate.setValueAtTime(1, now);
      else rate.value = 1;
    }
    source.connect(gain);
    source.start(now);
    if (typeof source.stop === 'function') {
      try {
        source.stop(now + duration + 0.02);
      } catch {
        // Ignore a stop failure on partial graphs.
      }
    }
  }

  private playOscillatorCue(play: TransportCuePlay, now: number, duration: number): void {
    const ctx = this.ctx;
    try {
      const gain = ctx.createGain();
      const level = Math.max(0.0002, Math.min(1, play.gain) * 0.12);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(level, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      if (typeof ctx.createStereoPanner === 'function') {
        const panner = ctx.createStereoPanner();
        panner.pan.setValueAtTime(Math.max(-1, Math.min(1, play.pan)), now);
        panner.connect(this.destination);
        gain.connect(panner);
      } else {
        gain.connect(this.destination);
      }
      for (const freq of play.freqs.slice(0, 3)) {
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(Math.max(20, freq), now);
        osc.connect(gain);
        osc.start(now);
        osc.stop(now + duration + 0.02);
      }
    } catch {
      // A partial audio graph in tests stays silent without stopping the game.
    }
  }

  private createLoopVoice(play: TransportLoopPlay, now: number): TransportLoopVoice | null {
    const ctx = this.ctx;
    const sample = this.sampleForLoop(play.loopId);
    if (!sample) return null;
    if (typeof ctx.createBufferSource !== 'function' || typeof ctx.createGain !== 'function') return null;
    try {
      const source = ctx.createBufferSource();
      source.buffer = sample.buffer;
      source.loop = true;
      if (source.playbackRate) {
        const rate = clampSigned(play.rate, 0.5, 2);
        const param = source.playbackRate as AudioParam & { setValueAtTime?: (v: number, t: number) => unknown };
        if (typeof param.setValueAtTime === 'function') param.setValueAtTime(rate, now);
        else param.value = rate;
      }
      const gain = ctx.createGain();
      gain.gain.value = 0;
      let panner: StereoPannerNode | null = null;
      if (typeof ctx.createStereoPanner === 'function') {
        panner = ctx.createStereoPanner();
        panner.pan.value = clampSigned(play.pan, -1, 1);
        gain.connect(panner);
        panner.connect(this.destination);
      } else {
        gain.connect(this.destination);
      }
      source.connect(gain);
      source.start(now);
      return {
        loopId: play.loopId,
        source,
        gain,
        panner,
        baseGain: sample.gain * SAMPLE_CUE_TRIM,
      };
    } catch {
      return null;
    }
  }

  private updateLoopVoice(voice: TransportLoopVoice, play: TransportLoopPlay, now: number): void {
    const targetGain = clampSigned(play.gain, 0, 1) * voice.baseGain;
    setParamTarget(voice.gain.gain, targetGain, now, TRANSPORT_LOOP_SMOOTH_SECONDS);
    if (voice.panner) {
      setParamTarget(voice.panner.pan, clampSigned(play.pan, -1, 1), now, TRANSPORT_LOOP_SMOOTH_SECONDS);
    }
    if (voice.source.playbackRate) {
      setParamTarget(
        voice.source.playbackRate,
        clampSigned(play.rate, 0.5, 2),
        now,
        TRANSPORT_LOOP_SMOOTH_SECONDS,
      );
    }
  }

  private fadeOutLoop(voice: TransportLoopVoice, now: number): void {
    // Use a short constant so the gain is below -35 dB when the source stops.
    setParamTarget(voice.gain.gain, 0, now, TRANSPORT_LOOP_FADE_SECONDS / 4);
    if (typeof voice.source.stop === 'function') {
      try {
        voice.source.stop(now + TRANSPORT_LOOP_FADE_SECONDS);
      } catch {
        // Already stopped.
      }
    }
  }
}

export function createTransportAudioHost(
  ctx: AudioContext,
  destination: AudioNode,
  sampleBank?: SampleBank | null,
  options: { maxLoops?: number } = {},
): TransportAudioHost {
  return new TransportAudioHost(ctx, destination, sampleBank ?? null, options);
}

const TOOL_KEYS = new Set([
  'Digit1',
  'Digit2',
  'Digit3',
  'Digit4',
  'Digit5',
  'Digit6',
  'Digit7',
  'KeyB',
  'KeyM',
  'Escape',
]);

export function installAudio(sim: Simulation): void {
  if (installed) return;
  installed = true;

  const engine = new AudioEngine();
  const music = new MusicEngine();
  const director = new Director(sim, engine, music);
  installedDirector = director;
  installedEngine = engine;
  let ambience: AmbienceCues | null = null;
  let hidden = document.hidden;

  // The engine owns the selected track id; the MusicEngine plays it. The
  // optional call keeps lightweight test doubles without setTrack working.
  const applyMusicTrack = (track: MusicTrackId): void => {
    const target = music as unknown as { setTrack?: (next: MusicTrackId) => void };
    target.setTrack?.(track);
  };
  // Radio track mode follows the same optional pattern for lightweight doubles.
  const applyMusicRadio = (mode: TrackMode): void => {
    const target = music as unknown as { setTrackMode?: (next: TrackMode) => void };
    target.setTrackMode?.(mode);
  };

  // The music attaches and the ambience beds are built when the AudioContext
  // first exists. Music starts muted/hidden to match the saved settings.
  engine.onContextCreated = (ctx) => {
    const musicBus = engine.getMusicDestination();
    if (musicBus) {
      applyMusicRadio(engine.getMusicTrackMode());
      applyMusicTrack(engine.getMusicTrack());
      music.setMuted(engine.isMuted());
      music.setHidden(hidden);
      music.attach(ctx, musicBus);
    }
    const ambienceBus = engine.getAmbienceDestination();
    if (ambienceBus) {
      ambience = new AmbienceCues({
        ctx: ctx as unknown as MusicContextLike,
        destination: ambienceBus,
        noise: createNoiseBuffer(ctx),
        muted: engine.isMuted(),
        hidden,
      });
    }
    // Transport cue host on the same gated bus (AUD-027). Light test doubles
    // without a real audio graph skip the host and keep engine.play fallback.
    const transportBus = engine.getAmbienceDestination();
    if (
      transportBus &&
      typeof (ctx as AudioContext).createOscillator === 'function' &&
      typeof (ctx as AudioContext).createGain === 'function'
    ) {
      try {
        const host = createTransportAudioHost(
          ctx as AudioContext,
          transportBus,
          engine.getSampleBank(),
        );
        installedTransportHost = host;
        director.setTransportHost(host);
      } catch {
        // Keep the engine.play fallback when the host cannot be built.
      }
    }
  };
  // Music and ambience start on the first enable and are never stopped for
  // mute or a hidden tab: their gates fade closed and the loop keeps its bar
  // position. Mute and visibility handlers below close and open the gates.
  engine.onEnable = () => {
    music.start();
    ambience?.start();
  };

  // --- Sound button and sliders in the top bar ---------------------------
  const topBar = document.getElementById('top-bar');
  if (topBar) {
    const groups = topBar.querySelectorAll<HTMLElement>('.group');
    const group = groups[groups.length - 1] ?? topBar;

    const wrap = document.createElement('span');
    wrap.className = 'sound-controls';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.id = 'btn-sound';
    toggle.title = 'Mute or unmute all sound';

    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.id = 'btn-sound-menu';
    menuBtn.title = 'Music and effects volume';
    menuBtn.setAttribute('aria-label', 'Music and effects volume');
    menuBtn.setAttribute('aria-expanded', 'false');
    menuBtn.textContent = '▾';

    wrap.append(toggle, menuBtn);
    group.append(wrap);

    const panel = document.createElement('div');
    panel.id = 'sound-panel';
    panel.className = 'hidden';
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', 'Sound settings');

    const makeRow = (labelText: string, id: string): { input: HTMLInputElement; out: HTMLSpanElement } => {
      const row = document.createElement('div');
      row.className = 'sound-row';
      const head = document.createElement('div');
      head.className = 'sound-row-head';
      const label = document.createElement('label');
      label.htmlFor = id;
      label.textContent = labelText;
      const out = document.createElement('span');
      out.className = 'sound-value';
      head.append(label, out);
      const input = document.createElement('input');
      input.type = 'range';
      input.id = id;
      input.min = '0';
      input.max = '100';
      input.step = '1';
      row.append(head, input);
      panel.append(row);
      return { input, out };
    };

    const musicRow = makeRow('Music', 'sound-music');
    const sfxRow = makeRow('Effects', 'sound-sfx');
    const ambienceRow = makeRow('Ambience', 'sound-ambience');

    // Music track picker. The chosen track is saved with the sound settings in
    // this browser and restored on reload; changing it switches the live loop.
    const trackRow = document.createElement('div');
    trackRow.className = 'sound-row';
    const trackHead = document.createElement('div');
    trackHead.className = 'sound-row-head';
    const trackLabel = document.createElement('label');
    trackLabel.htmlFor = 'sound-track';
    trackLabel.textContent = 'Music track';
    const trackSelect = document.createElement('select');
    trackSelect.id = 'sound-track';
    trackSelect.style.width = '100%';
    for (const id of TRACK_IDS) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = TRACKS[id].label;
      trackSelect.append(opt);
    }
    trackHead.append(trackLabel);
    trackRow.append(trackHead, trackSelect);
    const trackBlurb = document.createElement('p');
    trackBlurb.className = 'sound-note sound-track-blurb';
    trackRow.append(trackBlurb);
    panel.append(trackRow);

    // Radio track mode: single track, in order or shuffle. Saved with the sound
    // settings; the default (single) stays out of the saved JSON.
    const modeRow = document.createElement('div');
    modeRow.className = 'sound-row';
    const modeHead = document.createElement('div');
    modeHead.className = 'sound-row-head';
    const modeLabel = document.createElement('label');
    modeLabel.htmlFor = 'sound-track-mode';
    modeLabel.textContent = 'Track mode';
    const modeSelect = document.createElement('select');
    modeSelect.id = 'sound-track-mode';
    modeSelect.style.width = '100%';
    for (const mode of TRACK_MODES) {
      const opt = document.createElement('option');
      opt.value = mode;
      opt.textContent = TRACK_MODE_LABELS[mode];
      modeSelect.append(opt);
    }
    modeHead.append(modeLabel);
    modeRow.append(modeHead, modeSelect);
    const modeBlurb = document.createElement('p');
    modeBlurb.className = 'sound-note sound-radio-blurb';
    modeBlurb.textContent = 'Single plays one track. In order or Shuffle changes track after every two loops with a smooth crossfade.';
    modeRow.append(modeBlurb);
    panel.append(modeRow);

    // Mix preset picker. The chosen preset is saved with the sound settings in
    // this browser and restored on reload.
    const presetRow = document.createElement('div');
    presetRow.className = 'sound-row';
    const presetHead = document.createElement('div');
    presetHead.className = 'sound-row-head';
    const presetLabel = document.createElement('label');
    presetLabel.htmlFor = 'sound-preset';
    presetLabel.textContent = 'Mix preset';
    const presetSelect = document.createElement('select');
    presetSelect.id = 'sound-preset';
    presetSelect.style.width = '100%';
    for (const name of MIX_PRESET_NAMES) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = MIX_PRESETS[name].label;
      presetSelect.append(opt);
    }
    presetHead.append(presetLabel);
    presetRow.append(presetHead, presetSelect);
    panel.append(presetRow);

    const note = document.createElement('p');
    note.className = 'sound-note';
    note.textContent = 'Sound settings are saved in this browser.';
    panel.append(note);
    wrap.append(panel);

    const sync = (): void => {
      const s = engine.getSettings();
      const musicPct = Math.round(s.music * 100);
      const sfxPct = Math.round(s.sfx * 100);
      const ambiencePct = Math.round(engine.getAmbienceVolume() * 100);
      toggle.textContent = s.muted ? 'Sound: Off' : 'Sound: On';
      toggle.classList.toggle('sound-off', s.muted);
      musicRow.input.value = String(musicPct);
      sfxRow.input.value = String(sfxPct);
      ambienceRow.input.value = String(ambiencePct);
      musicRow.out.textContent = `${musicPct}%`;
      sfxRow.out.textContent = `${sfxPct}%`;
      ambienceRow.out.textContent = `${ambiencePct}%`;
      const trackId = engine.getMusicTrack();
      trackSelect.value = trackId;
      trackBlurb.textContent = TRACKS[resolveTrackId(trackId)].description;
      modeSelect.value = engine.getMusicTrackMode();
      presetSelect.value = engine.getPreset();
    };
    engine.onSettingsChange = sync;
    sync();

    toggle.addEventListener('click', () => {
      const muted = !engine.isMuted();
      engine.setMuted(muted);
      // Close or open the music and ambience gates; the loop never stops.
      music.setMuted(muted);
      ambience?.setMuted(muted);
      if (!muted) engine.play('uiClick');
    });

    presetSelect.addEventListener('change', () => {
      engine.setPreset(presetSelect.value as MixPresetName);
      engine.play('uiClick');
    });

    trackSelect.addEventListener('change', () => {
      engine.setMusicTrack(trackSelect.value as MusicTrackId);
      applyMusicTrack(engine.getMusicTrack());
      engine.play('uiClick');
    });

    modeSelect.addEventListener('change', () => {
      engine.setMusicTrackMode(modeSelect.value as TrackMode);
      applyMusicRadio(engine.getMusicTrackMode());
      engine.play('uiClick');
    });

    musicRow.input.addEventListener('input', () => {
      engine.setMusicVolume(Number(musicRow.input.value) / 100);
    });
    sfxRow.input.addEventListener('input', () => {
      engine.setSfxVolume(Number(sfxRow.input.value) / 100);
    });
    ambienceRow.input.addEventListener('input', () => {
      engine.setAmbienceVolume(Number(ambienceRow.input.value) / 100);
    });

    const setPanelOpen = (open: boolean): void => {
      panel.classList.toggle('hidden', !open);
      menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    };

    menuBtn.addEventListener('click', () => {
      setPanelOpen(panel.classList.contains('hidden'));
    });

    document.addEventListener(
      'pointerdown',
      (event) => {
        if (panel.classList.contains('hidden')) return;
        const target = event.target as Node | null;
        if (target && (panel.contains(target) || wrap.contains(target))) return;
        setPanelOpen(false);
      },
      true,
    );

    // Escape closes the popover and stops there, so it does not also change the tool.
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.code !== 'Escape' || panel.classList.contains('hidden')) return;
        event.stopImmediatePropagation();
        event.preventDefault();
        setPanelOpen(false);
      },
      true,
    );
  }

  // --- Tool, speed and road-mode changes click; pause and repeats stay quiet.
  // Handlers on the buttons run before the document listener, so the DOM is current.
  let lastActiveTool = '';
  let lastActiveSpeed = -1;
  let lastRoadMode = '';
  let knownState = sim.state;

  const getActiveTool = (): string =>
    document.querySelector<HTMLButtonElement>('#toolbar button.active')?.dataset.tool ?? '';
  const getActiveSpeed = (): number => {
    const el = document.querySelector<HTMLButtonElement>('#speed-controls button.active');
    return el ? Number(el.dataset.speed) : -1;
  };
  const getRoadMode = (): string =>
    document.getElementById('road-mode-build')?.classList.contains('active') ? 'build' : 'remove';

  const syncCaches = (): void => {
    lastActiveTool = getActiveTool();
    lastActiveSpeed = getActiveSpeed();
    lastRoadMode = getRoadMode();
  };

  document.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    const btn = target?.closest('button');
    if (!btn) return;
    if (btn.closest('.sound-controls')) return;
    if (btn.closest('.order-actions')) return;
    const id = btn.id;
    // Save and clear-orders have their own cues from toasts and sim diffs.
    if (id === 'btn-save' || id === 'btn-orders-clear') return;
    if (id === 'btn-load') {
      // The main game's handler has already run. A successful load replaces the
      // state object, so this catches every load, even a fast second click that
      // the toast text de-duplication hides from the toast watcher.
      if (sim.state !== knownState) {
        knownState = sim.state;
        director.handleLoaded();
      }
      return;
    }

    const tool = getActiveTool();
    const speed = getActiveSpeed();
    const mode = getRoadMode();
    let changed = tool !== lastActiveTool || mode !== lastRoadMode;
    // Pause (speed 0) is silent; resuming or changing speed clicks.
    if (speed !== lastActiveSpeed && speed > 0) changed = true;
    lastActiveTool = tool;
    lastActiveSpeed = speed;
    lastRoadMode = mode;
    if (changed) engine.play('uiClick');
  });

  // Run after the main game finishes its startup (next microtask): read the
  // starting tool, speed and road mode, then register the keyboard shortcuts
  // after the main game's key handler so the DOM already shows the new tool.
  queueMicrotask(() => {
    syncCaches();
    window.addEventListener('keydown', (event) => {
      const tool = getActiveTool();
      const mode = getRoadMode();
      const speed = getActiveSpeed();
      if (TOOL_KEYS.has(event.code) && (tool !== lastActiveTool || mode !== lastRoadMode)) {
        engine.play('uiClick');
      }
      lastActiveTool = tool;
      lastActiveSpeed = speed;
      lastRoadMode = mode;
    });
  });

  // --- Errors and save/load toasts ----------------------------------------
  const toastEl = document.getElementById('toast');
  if (toastEl) {
    new MutationObserver((records) => {
      // Every new toast replaces the text node. Hiding a toast only changes its class.
      const fresh = records.some((r) => r.type === 'childList');
      if (!fresh || !toastEl.classList.contains('visible')) return;
      const text = toastEl.textContent ?? '';
      if (toastEl.classList.contains('error')) {
        director.handleError();
      } else if (text === 'Game saved in this browser.') {
        director.handleSaved();
      } else if (text === 'Game loaded.') {
        director.handleLoaded();
      }
    }).observe(toastEl, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  // --- First user gesture unlocks audio; hidden tab goes quiet -------------
  window.addEventListener(
    'pointerdown',
    () => {
      engine.unlock();
    },
    true,
  );
  window.addEventListener(
    'keydown',
    () => {
      engine.unlock();
    },
    true,
  );
  document.addEventListener('visibilitychange', () => {
    hidden = document.hidden;
    engine.setHidden(hidden);
    // The gates close and open; the loop keeps its bar position.
    music.setHidden(hidden);
    ambience?.setHidden(hidden);
  });

  // --- Small frame loop feeding the director ------------------------------
  const speedButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#speed-controls button'));
  const readPaused = (): boolean =>
    speedButtons.some((b) => b.classList.contains('active') && b.dataset.speed === '0');

  function frame(): void {
    syncCaches();
    engine.tick();
    director.update(readPaused());
    // Drive the ambience beds from live sim state every frame (read-only).
    ambience?.update(sim.state);
    knownState = sim.state;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
