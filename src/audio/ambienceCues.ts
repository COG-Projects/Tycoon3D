import { SETTINGS } from '../data/settings';
import type {
  MusicContextLike,
  MusicFilterLike,
  MusicGainLike,
  MusicOscLike,
  MusicSourceLike,
} from './musicLayers';

// Background ambience beds for Tycoon 3D: night, town, industry and water.
//
// The module has two layers:
//
// - readAmbience(world) is a pure read of the simulation state. It turns the
//   time of day, the nearest town, the nearest industry and the distance to
//   water around the listening tile (the truck, or the map center) into four
//   mix levels between 0 and 1. It never writes to the state.
// - AmbienceCues turns those levels into sound. Four looping synthesized beds
//   (night air, town murmur, industry hum, water wash) sit behind one gain per
//   cue and one shared output gate. A cue fades in when its level rises and
//   fades out when it drops. When one cue gives way to another, both fade over
//   the same time, so they crossfade. Mute and a hidden tab close the gate
//   with a short smooth fade and open it again the same way.
//
// A real AudioContext fits the structural types below; tests use fakes. The
// caller supplies a looping noise buffer (createNoiseBuffer(ctx) in synth.ts);
// without one only the industry hum plays.

export const AMBIENCE_CUES = ['night', 'town', 'industry', 'water'] as const;
export type AmbienceCueId = (typeof AMBIENCE_CUES)[number];
export type AmbienceMix = Record<AmbienceCueId, number>;
export type DayPhase = 'night' | 'dawn' | 'day' | 'dusk';

// Night bed strength in each part of the day.
export const NIGHT_LEVELS: Record<DayPhase, number> = {
  night: 1,
  dawn: 0.5,
  day: 0,
  dusk: 0.5,
};

// Cue ranges, in tiles. The listening tile hears towns, industries and water
// only inside these ranges.
export const TOWN_RANGE_TILES = 24;
export const INDUSTRY_RANGE_TILES = 16;
export const WATER_SCAN_RADIUS = 5;
// Units of stock plus input stock that count as a fully busy industry.
export const INDUSTRY_ACTIVITY_UNITS = 10;

// Fade times, in seconds.
export const AMBIENCE_FADE_SECONDS = 1.6;
export const AMBIENCE_GATE_FADE_SECONDS = 0.25;
export const AMBIENCE_STOP_FADE_SECONDS = 0.12;
// A pin event just after each ramp holds the target value.
const RAMP_PIN_SECONDS = 0.001;

const TOWN_WEIGHT: Record<string, number> = { village: 0.6, town: 0.8, city: 1 };

// Fixed gain of each source bed. The cue gain carries the 0..1 mix on top.
const BED_LEVELS: AmbienceMix = { night: 0.05, town: 0.09, industry: 0.06, water: 0.07 };

// --- Read-only world view ---------------------------------------------------

export interface AmbienceTile {
  readonly x: number;
  readonly y: number;
}

// The parts of the simulation state the ambience reads. GameState fits it.
export interface AmbienceWorld {
  readonly mapSize: number;
  readonly heights: ReadonlyArray<number>;
  readonly tickInDay: number;
  readonly industries: ReadonlyArray<{
    readonly id: number;
    readonly typeId: string;
    readonly tiles: ReadonlyArray<AmbienceTile>;
    readonly stock: number;
    readonly inputStock: number;
  }>;
  readonly towns: ReadonlyArray<{
    readonly id: number;
    readonly name: string;
    readonly kind: string;
    readonly tile: AmbienceTile;
  }>;
  readonly truck: { readonly tile: AmbienceTile } | null;
}

export interface NearestTown {
  id: number;
  name: string;
  kind: string;
  distance: number;
}

export interface NearestIndustry {
  id: number;
  typeId: string;
  distance: number;
  // 0..1 from stock + input stock.
  activity: number;
}

export interface AmbienceState {
  // Listening tile: the truck tile, or the map center when there is no truck.
  focus: { x: number; y: number };
  phase: DayPhase;
  levels: AmbienceMix;
  nearestTown: NearestTown | null;
  nearestIndustry: NearestIndustry | null;
  // Nearest water tile distance inside WATER_SCAN_RADIUS, or null.
  waterDistance: number | null;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return value > 0 ? 1 : 0;
  return Math.max(0, Math.min(1, value));
}

// Chebyshev distance: the number of king moves between two tiles.
function tileDistance(a: AmbienceTile, b: AmbienceTile): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

// Time of day from the tick in the day. With 20 ticks per day:
// ticks 0..4 night, 5..6 dawn, 7..14 day, 15..16 dusk, 17..19 night.
export function dayPhaseAt(
  tickInDay: number,
  ticksPerDay: number = SETTINGS.ticksPerDay,
): DayPhase {
  const perDay = Math.max(1, Math.floor(ticksPerDay));
  const tick = ((Math.floor(tickInDay) % perDay) + perDay) % perDay;
  const nightEnd = Math.round(perDay * 0.25);
  const dawnEnd = Math.round(perDay * 0.35);
  const dayEnd = Math.round(perDay * 0.75);
  const duskEnd = Math.round(perDay * 0.85);
  if (tick < nightEnd || tick >= duskEnd) return 'night';
  if (tick < dawnEnd) return 'dawn';
  if (tick < dayEnd) return 'day';
  return 'dusk';
}

function townProximity(town: AmbienceWorld['towns'][number], focus: AmbienceTile): number {
  const distance = tileDistance(town.tile, focus);
  if (distance >= TOWN_RANGE_TILES) return 0;
  const closeness = 1 - distance / TOWN_RANGE_TILES;
  const weight = TOWN_WEIGHT[town.kind] ?? 0.8;
  return clamp01(closeness * weight);
}

function industryDistance(
  industry: AmbienceWorld['industries'][number],
  focus: AmbienceTile,
): number {
  let best = Infinity;
  for (const tile of industry.tiles) best = Math.min(best, tileDistance(tile, focus));
  return best;
}

function industryActivity(industry: { stock: number; inputStock: number }): number {
  const units = Math.max(0, industry.stock) + Math.max(0, industry.inputStock);
  return clamp01(units / INDUSTRY_ACTIVITY_UNITS);
}

function waterDistanceAt(world: AmbienceWorld, focus: AmbienceTile): number | null {
  const size = Math.max(0, Math.floor(world.mapSize));
  if (size === 0) return null;
  let best: number | null = null;
  for (let dy = -WATER_SCAN_RADIUS; dy <= WATER_SCAN_RADIUS; dy++) {
    for (let dx = -WATER_SCAN_RADIUS; dx <= WATER_SCAN_RADIUS; dx++) {
      const distance = Math.max(Math.abs(dx), Math.abs(dy));
      if (best !== null && distance >= best) continue;
      const x = focus.x + dx;
      const y = focus.y + dy;
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      if (world.heights[y * size + x] === 0) best = distance;
    }
  }
  return best;
}

// Pure read of the world state: no writes, no allocation shared with the sim.
export function readAmbience(world: AmbienceWorld): AmbienceState {
  const size = Math.max(1, Math.floor(world.mapSize) || 1);
  const focus = world.truck
    ? { x: world.truck.tile.x, y: world.truck.tile.y }
    : { x: Math.floor(size / 2), y: Math.floor(size / 2) };

  const phase = dayPhaseAt(world.tickInDay);
  const levels: AmbienceMix = {
    night: NIGHT_LEVELS[phase],
    town: 0,
    industry: 0,
    water: 0,
  };

  let nearestTown: NearestTown | null = null;
  let nearestTownDistance = Infinity;
  let nearestTownProximity = 0;
  for (const town of world.towns) {
    const distance = tileDistance(town.tile, focus);
    if (distance < nearestTownDistance) {
      nearestTownDistance = distance;
      nearestTownProximity = townProximity(town, focus);
      nearestTown = { id: town.id, name: town.name, kind: town.kind, distance };
    }
  }
  if (nearestTown) levels.town = nearestTownProximity;

  let nearestIndustry: NearestIndustry | null = null;
  let nearestIndustryDistance = Infinity;
  for (const industry of world.industries) {
    const distance = industryDistance(industry, focus);
    if (distance < nearestIndustryDistance) {
      nearestIndustryDistance = distance;
      nearestIndustry = {
        id: industry.id,
        typeId: industry.typeId,
        distance,
        activity: industryActivity(industry),
      };
    }
  }
  if (nearestIndustry) {
    const closeness =
      nearestIndustry.distance < INDUSTRY_RANGE_TILES
        ? 1 - nearestIndustry.distance / INDUSTRY_RANGE_TILES
        : 0;
    levels.industry = clamp01(closeness * nearestIndustry.activity);
  }

  const waterDistance = waterDistanceAt(world, focus);
  levels.water =
    waterDistance === null
      ? 0
      : clamp01(1 - waterDistance / (WATER_SCAN_RADIUS + 1));

  return { focus, phase, levels, nearestTown, nearestIndustry, waterDistance };
}

// --- Mixer ------------------------------------------------------------------

export type AmbienceGateReason =
  | 'start'
  | 'stop'
  | 'mute'
  | 'unmute'
  | 'hidden'
  | 'visible';

export interface AmbienceFadeEvent {
  type: 'fade';
  cue: AmbienceCueId;
  from: number;
  to: number;
  time: number;
  endTime: number;
}

export interface AmbienceGateEvent {
  type: 'gate';
  from: number;
  target: number;
  time: number;
  endTime: number;
  audible: boolean;
  reason: AmbienceGateReason;
}

export type AmbienceEvent = AmbienceFadeEvent | AmbienceGateEvent;

export interface AmbienceCuesOptions {
  ctx: MusicContextLike;
  destination: unknown;
  noise?: unknown;
  muted?: boolean;
  hidden?: boolean;
  onEvent?: (event: AmbienceEvent) => void;
}

interface Ramp {
  from: number;
  to: number;
  start: number;
  end: number;
}

function zeroRamp(): Ramp {
  return { from: 0, to: 0, start: 0, end: 0 };
}

function zeroMix(): AmbienceMix {
  return { night: 0, town: 0, industry: 0, water: 0 };
}

// Value of a tracked linear ramp at a given time.
function valueAt(ramp: Ramp, now: number): number {
  if (now <= ramp.start) return ramp.from;
  if (now >= ramp.end) return ramp.to;
  const k = (now - ramp.start) / (ramp.end - ramp.start);
  return ramp.from + (ramp.to - ramp.from) * k;
}

interface SourceHandle {
  stop(when: number): void;
}

export class AmbienceCues {
  private readonly ctx: MusicContextLike;
  private readonly noise: unknown;
  private readonly onEvent?: (event: AmbienceEvent) => void;

  // Shared output gate, created once and never replaced.
  private readonly gate: MusicGainLike;
  private gateRamp: Ramp = zeroRamp();

  // Cue gain stage of the current run, with its tracked ramps.
  private stage: Record<AmbienceCueId, MusicGainLike> | null = null;
  private gainRamps: Record<AmbienceCueId, Ramp> = {
    night: zeroRamp(),
    town: zeroRamp(),
    industry: zeroRamp(),
    water: zeroRamp(),
  };
  private sources: SourceHandle[] = [];

  private targets: AmbienceMix = zeroMix();
  private muted: boolean;
  private hidden: boolean;
  private running = false;
  private startedAt = 0;
  private lastState: AmbienceState | null = null;

  constructor(options: AmbienceCuesOptions) {
    this.ctx = options.ctx;
    this.noise = options.noise ?? null;
    this.onEvent = options.onEvent;
    this.muted = options.muted === true;
    this.hidden = options.hidden === true;

    const gate = options.ctx.createGain();
    gate.gain.value = 0;
    gate.connect(options.destination);
    this.gate = gate;
  }

  // Last state read from the simulation, or null before the first update.
  getState(): AmbienceState | null {
    return this.lastState;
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

  // Sound can play only while the beds run in a visible, unmuted page.
  isAudible(): boolean {
    return this.running && !this.muted && !this.hidden;
  }

  // Last gate target: 1 open, 0 closed.
  getGateTarget(): number {
    return this.gateRamp.to;
  }

  // Desired cue levels, set by the last update / setTargets call.
  getTargets(): AmbienceMix {
    return { ...this.targets };
  }

  // Cue mix levels at a time, following the tracked fades.
  getLevels(now: number = this.ctx.currentTime): AmbienceMix {
    return {
      night: valueAt(this.gainRamps.night, now),
      town: valueAt(this.gainRamps.town, now),
      industry: valueAt(this.gainRamps.industry, now),
      water: valueAt(this.gainRamps.water, now),
    };
  }

  // Read the world state and fade the cues toward its levels. Returns the read
  // state. Works while stopped too: the levels are kept for the next start.
  update(world: AmbienceWorld, now: number = this.ctx.currentTime): AmbienceState {
    const state = readAmbience(world);
    this.lastState = state;
    this.setTargets(state.levels, now);
    return state;
  }

  // Fade the cues toward new levels. A cue whose target did not change keeps
  // its current fade or level. Caller-supplied levels are clamped to 0..1.
  setTargets(levels: AmbienceMix, now: number = this.ctx.currentTime): void {
    for (const cue of AMBIENCE_CUES) this.targets[cue] = clamp01(levels[cue]);
    if (!this.running || !this.stage) return;
    const time = Math.max(now, this.startedAt);
    for (const cue of AMBIENCE_CUES) this.rampCue(cue, this.targets[cue], time, AMBIENCE_FADE_SECONDS);
  }

  setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    if (this.running) {
      this.rampGate(
        this.isAudible() ? 1 : 0,
        this.ctx.currentTime,
        AMBIENCE_GATE_FADE_SECONDS,
        muted ? 'mute' : 'unmute',
      );
    }
  }

  setHidden(hidden: boolean): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    if (this.running) {
      this.rampGate(
        this.isAudible() ? 1 : 0,
        this.ctx.currentTime,
        AMBIENCE_GATE_FADE_SECONDS,
        hidden ? 'hidden' : 'visible',
      );
    }
  }

  // Start the beds with a fresh gain stage. Bar 0 is not a thing here: the
  // beds fade in from silence at `when` (default: now). Ignored while running.
  start(when: number = this.ctx.currentTime): void {
    if (this.running) return;
    this.running = true;
    this.startedAt = when;
    const ctx = this.ctx;

    const gains = {} as Record<AmbienceCueId, MusicGainLike>;
    for (const cue of AMBIENCE_CUES) {
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(this.gate);
      gains[cue] = gain;
      this.gainRamps[cue] = { from: 0, to: 0, start: when, end: when };
    }

    const sources: SourceHandle[] = [];
    if (this.noise) {
      sources.push(this.noiseBed(gains.night, when, 'bandpass', 3400, 3.2, BED_LEVELS.night));
      sources.push(this.noiseBed(gains.town, when, 'lowpass', 320, 0.4, BED_LEVELS.town));
      sources.push(this.noiseBed(gains.water, when, 'bandpass', 520, 0.55, BED_LEVELS.water));
    }
    sources.push(...this.industryBed(gains.industry, when));
    this.stage = gains;
    this.sources = sources;

    this.rampGate(this.isAudible() ? 1 : 0, when, AMBIENCE_GATE_FADE_SECONDS, 'start');
    for (const cue of AMBIENCE_CUES) this.rampCue(cue, this.targets[cue], when, AMBIENCE_FADE_SECONDS);
  }

  // Stop the beds: fade the gate and cues out fast, then stop every source.
  // The old gain stage stays at zero; the next start builds a fresh stage.
  stop(now: number = this.ctx.currentTime): void {
    if (!this.running) return;
    this.running = false;
    this.rampGate(0, now, AMBIENCE_STOP_FADE_SECONDS, 'stop');
    if (this.stage) {
      for (const cue of AMBIENCE_CUES) this.rampCue(cue, 0, now, AMBIENCE_STOP_FADE_SECONDS);
    }
    const stopAt = now + AMBIENCE_STOP_FADE_SECONDS;
    for (const source of this.sources) source.stop(stopAt);
    this.sources = [];
    this.stage = null;
  }

  private rampCue(cue: AmbienceCueId, target: number, time: number, duration: number): void {
    const stage = this.stage;
    if (!stage) return;
    const to = clamp01(target);
    const ramp = this.gainRamps[cue];
    // Already heading to (or resting at) this target: leave the fade alone.
    if (ramp.to === to && time >= ramp.start) return;
    const from = valueAt(ramp, time);
    if (from === to) {
      this.gainRamps[cue] = { from: to, to, start: time, end: time };
      return;
    }
    const param = stage[cue].gain;
    param.cancelScheduledValues(time);
    param.setValueAtTime(from, time);
    param.linearRampToValueAtTime(to, time + duration);
    param.setValueAtTime(to, time + duration + RAMP_PIN_SECONDS);
    this.gainRamps[cue] = { from, to, start: time, end: time + duration };
    this.onEvent?.({
      type: 'fade',
      cue,
      from,
      to,
      time,
      endTime: time + duration,
    });
  }

  private rampGate(target: number, time: number, duration: number, reason: AmbienceGateReason): void {
    const to = target;
    const audible = this.isAudible();
    const from = valueAt(this.gateRamp, time);
    let endTime: number;
    // Already heading to (or resting at) this target: do not restart the fade.
    if (this.gateRamp.to === to && time >= this.gateRamp.start) {
      endTime = this.gateRamp.end;
      if (from === to) {
        this.gateRamp = { from: to, to, start: time, end: time };
        endTime = time;
      }
    } else {
      endTime = time + duration;
      const param = this.gate.gain;
      param.cancelScheduledValues(time);
      param.setValueAtTime(from, time);
      param.linearRampToValueAtTime(to, time + duration);
      param.setValueAtTime(to, time + duration + RAMP_PIN_SECONDS);
      this.gateRamp = { from, to, start: time, end: time + duration };
    }
    this.onEvent?.({
      type: 'gate',
      from,
      target: to,
      time,
      endTime,
      audible,
      reason,
    });
  }

  private noiseBed(
    cueGain: MusicGainLike,
    when: number,
    type: BiquadFilterType,
    frequency: number,
    q: number,
    level: number,
  ): MusicSourceLike {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;
    const filter: MusicFilterLike = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = q;
    const bed = ctx.createGain();
    bed.gain.value = level;
    source.connect(filter);
    filter.connect(bed);
    bed.connect(cueGain);
    source.start(when, 0);
    return source;
  }

  private industryBed(cueGain: MusicGainLike, when: number): MusicOscLike[] {
    const ctx = this.ctx;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 230;
    filter.Q.value = 0.5;
    const bed = ctx.createGain();
    bed.gain.value = BED_LEVELS.industry;
    filter.connect(bed);
    bed.connect(cueGain);

    const voices: Array<[OscillatorType, number]> = [
      ['triangle', 58],
      ['sine', 87],
    ];
    const out: MusicOscLike[] = [];
    for (const [type, frequency] of voices) {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = frequency;
      osc.connect(filter);
      osc.start(when);
      out.push(osc);
    }
    return out;
  }
}
