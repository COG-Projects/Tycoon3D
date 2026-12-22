import { SETTINGS } from '../data/settings';
import {
  AmbientEventPlayer,
  AmbientEventPlanner,
  waterSampleAround,
  type AmbientEventKind,
} from './ambienceEvents';
import type {
  MusicContextLike,
  MusicFilterLike,
  MusicGainLike,
  MusicOscLike,
  MusicSourceLike,
} from './musicLayers';
import type { DecodedSample } from './sampleBank';

// Background ambience beds for Tycoon 3D: night, town, industry and water.
//
// The module has two layers:
//
// - readAmbience(world) is a pure read of the simulation state. It turns the
//   time of day, the nearest town, the nearest industry and the distance to
//   water around the listening tile (the truck, or the map center) into four
//   mix levels between 0 and 1. It never writes to the state.
// - AmbienceCues turns those levels into sound. Four looping synthesized beds
//   (soft night air, two-layer town murmur, mechanical industry pulse, water
//   wash) sit behind one gain per cue and one shared output gate. A cue fades
//   in when its level rises and fades out when it drops. When one cue gives way
//   to another, both fade over the same time, so they crossfade. Mute and a
//   hidden tab close the gate with a short smooth fade and open it again the
//   same way.
//
// The beds avoid sharp high-frequency hiss. Night air is low-passed around
// 800 Hz at low gain. Town murmur has a warm low-passed main layer plus a slow
// swelling second layer. Industry uses two mid-range tones (250..500 Hz) and a
// soft repeating pulse; both the tone pair and the pulse period vary by
// industry type. Pulse and swell envelopes are scheduled ahead of the clock
// from update(), so they stay smooth without extra oscillators.
//
// A real AudioContext fits the structural types below; tests use fakes. The
// caller supplies a looping noise buffer (createNoiseBuffer(ctx) in synth.ts);
// without one only the industry hum plays.

export const AMBIENCE_CUES = ['night', 'town', 'industry', 'water'] as const;
export type AmbienceCueId = (typeof AMBIENCE_CUES)[number];
export type AmbienceMix = Record<AmbienceCueId, number>;
export type DayPhase = 'night' | 'dawn' | 'day' | 'dusk';

// Minimal slice of the AUD-042 SampleBank the ambience needs. The bank owns
// fetching and decoding; the ambience only reads ready loops and falls back
// to its synth bed for any key that is missing.
export interface AmbienceSampleBank {
  has(key: string): boolean;
  peek?(key: string): DecodedSample | null;
  get?(key: string): DecodedSample | null;
}

// Decoded ambience loop for a cue, or null while loading, when the key is
// missing or when decode failed. Only manifest keys marked loop are used.
export function ambienceSampleFor(
  bank: AmbienceSampleBank | null | undefined,
  cue: AmbienceCueId,
): DecodedSample | null {
  try {
    if (!bank || typeof bank.has !== 'function' || !bank.has(cue)) return null;
    let sample: DecodedSample | null = null;
    if (typeof bank.peek === 'function') sample = bank.peek(cue);
    else if (typeof bank.get === 'function') sample = bank.get(cue);
    if (!sample || sample.loop !== true || !sample.buffer) return null;
    return sample;
  } catch {
    return null;
  }
}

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
// Night is quieter than before and industry base is slightly higher; the pulse
// and town layer add slow movement on top of these comfortable base levels.
export const AMBIENCE_BED_LEVELS: AmbienceMix = {
  night: 0.022,
  town: 0.065,
  industry: 0.06,
  water: 0.07,
};

// Soft low-passed night air: no narrow high band, no 3.4 kHz hiss.
export const NIGHT_LOWPASS_HZ = 800;
export const NIGHT_LOWPASS_Q = 0.5;

// Town murmur: a low warm main layer and a slow second layer filtered slightly
// higher. The second layer swells up and down over a long, gentle period.
export const TOWN_LOWPASS_HZ = 300;
export const TOWN_LOWPASS_Q = 0.4;
export const TOWN_LAYER_LOWPASS_HZ = 520;
export const TOWN_LAYER_LOWPASS_Q = 0.5;
export const TOWN_LAYER_LEVELS = { low: 0.012, high: 0.034 } as const;
export const TOWN_SWELL_SECONDS = 5.6;

// Industry: two mid tones behind a soft low-pass, with a gentle repeating
// pulse on the bed gain. All profile frequencies stay in 250..500 Hz and all
// pulse periods stay in 0.8..1.2 seconds.
export const INDUSTRY_FILTER_HZ = 1100;
export const INDUSTRY_FILTER_Q = 0.7;
export const INDUSTRY_PULSE_PEAK_LEVEL = 0.13;
export const INDUSTRY_PULSE_ATTACK_SECONDS = 0.05;
export const INDUSTRY_PULSE_DECAY_SECONDS = 0.2;
export const INDUSTRY_PULSE_SECONDS_RANGE = { min: 0.8, max: 1.2 } as const;

// How far ahead update() schedules pulse and swell envelopes, in seconds.
export const AMBIENCE_SCHEDULE_LOOKAHEAD_SECONDS = 3.0;

// Water bed (AUD-030): a slow 4..8 second swell with a soft foam layer.
// Open water is louder than a small pond or shore through the openness scale.
export const WATER_WAVE_SWELL_SECONDS = 6.4;
export const WATER_WAVE_LEVELS = Object.freeze({ low: 0.045, high: 0.1 });
export const WATER_WAVE_LOWPASS_HZ = 420;
export const WATER_WAVE_LOWPASS_Q = 0.6;
export const WATER_FOAM_BANDPASS_HZ = 980;
export const WATER_FOAM_Q = 0.65;
export const WATER_OPEN_SCALE = Object.freeze({ min: 0.35, max: 1 });

// Loudness scale for the water wave bed from water openness (0 pond .. 1 open sea).
export function waveScaleForOpenness(openness: number): number {
  const o = Number.isFinite(openness) ? Math.max(0, Math.min(1, openness)) : 0;
  return WATER_OPEN_SCALE.min + (WATER_OPEN_SCALE.max - WATER_OPEN_SCALE.min) * o;
}

export interface IndustryTone {
  readonly low: number;
  readonly high: number;
  readonly pulseSeconds: number;
}

const DEFAULT_INDUSTRY_TONE: IndustryTone = { low: 294, high: 440, pulseSeconds: 1.0 };

// Each group has a distinct motor tone pair and pulse rhythm. The first id in
// each group is the stage-1 type, the others are the live stage-2 catalog ids.
const INDUSTRY_TONE_GROUPS: Record<string, IndustryTone> = {
  soft: { low: 262, high: 392, pulseSeconds: 1.15 },
  heavy: { low: 250, high: 330, pulseSeconds: 0.9 },
  saw: { low: 294, high: 415, pulseSeconds: 0.8 },
  plant: { low: 330, high: 466, pulseSeconds: 0.95 },
  pump: { low: 277, high: 370, pulseSeconds: 1.1 },
};

const INDUSTRY_GROUP_BY_TYPE: Record<string, string> = {
  farm: 'soft', grow_grain: 'soft', mill: 'plant', mill_grain: 'plant',
  dairy: 'soft', milk_cows: 'soft', logging_camp: 'saw', cut_logs: 'saw',
  sawmill: 'saw', saw_logs: 'saw', furniture_workshop: 'saw', make_furniture: 'saw',
  quarry: 'heavy', cut_stone: 'heavy', mine: 'heavy', dig_iron_ore: 'heavy',
  coal_mine: 'heavy', dig_coal: 'heavy', smelt_steel: 'heavy', steel_mill: 'heavy',
  factory: 'plant', make_goods: 'plant', machine_works: 'plant', build_machinery: 'plant',
  power_plant: 'plant', burn_coal: 'plant', burn_fuel: 'plant',
  oil_well: 'pump', pump_oil: 'pump', refinery: 'pump', refine_oil: 'pump',
  chemical_plant: 'pump', make_medicine: 'pump',
};

// Tone profile for an industry type, with a neutral mid tone as fallback.
export function industryToneFor(typeId: string | null | undefined): IndustryTone {
  const group = typeof typeId === 'string' ? INDUSTRY_GROUP_BY_TYPE[typeId] : undefined;
  return group ? INDUSTRY_TONE_GROUPS[group] : DEFAULT_INDUSTRY_TONE;
}

function toneKeyFor(tone: IndustryTone): string {
  return `${tone.low}:${tone.high}:${tone.pulseSeconds}`;
}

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
  // Optional fields for rare ambient one-shots (AUD-030). GameState fits the
  // core shape; forests, routes and vehicles are read when present.
  readonly seed?: number;
  readonly forests?: ReadonlyArray<{
    readonly center?: AmbienceTile;
    readonly tiles?: ReadonlyArray<AmbienceTile>;
  }>;
  readonly routes?: ReadonlyArray<{
    readonly transport?: string;
    readonly orders?: ReadonlyArray<{ readonly tile?: AmbienceTile }>;
  }>;
  readonly vehicles?: ReadonlyArray<{
    readonly transport?: string;
    readonly tile?: AmbienceTile;
  }>;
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
  // Share of water tiles around the listening tile (0..1) and its open-water
  // loudness scale (0 pond/shore .. 1 open sea), added for AUD-030.
  waterAmount: number;
  waterOpenness: number;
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
  const waterSample = waterSampleAround(world, focus);

  return {
    focus,
    phase,
    levels,
    nearestTown,
    nearestIndustry,
    waterDistance,
    waterAmount: waterSample.fraction,
    waterOpenness: waterSample.openness,
  };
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

export interface AmbienceOneShotEvent {
  type: 'event';
  kind: AmbientEventKind;
  time: number;
  level: number;
  duration: number;
}

export type AmbienceEvent = AmbienceFadeEvent | AmbienceGateEvent | AmbienceOneShotEvent;

export interface AmbienceCuesOptions {
  ctx: MusicContextLike;
  destination: unknown;
  noise?: unknown;
  muted?: boolean;
  hidden?: boolean;
  // Shared AUD-042 sample bank. When a loop is ready for a cue, the sample
  // bed plays instead of the synth bed; otherwise the synth bed stays.
  sampleBank?: AmbienceSampleBank | null;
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

type BedMode = 'none' | 'synth' | 'sample';

function emptyCueSources(): Record<AmbienceCueId, SourceHandle[]> {
  return { night: [], town: [], industry: [], water: [] };
}

function emptyBedModes(): Record<AmbienceCueId, BedMode> {
  return { night: 'none', town: 'none', industry: 'none', water: 'none' };
}

export class AmbienceCues {
  private readonly ctx: MusicContextLike;
  private readonly noise: unknown;
  private readonly sampleBank: AmbienceSampleBank | null;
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
  private cueSources: Record<AmbienceCueId, SourceHandle[]> = emptyCueSources();
  private bedModes: Record<AmbienceCueId, BedMode> = emptyBedModes();

  private targets: AmbienceMix = zeroMix();
  // Modulation state for the current run (AUD-029).
  private townLayer: MusicGainLike | null = null;
  private townNextSwellAt = 0;
  private townNextSwellHigh = true;
  private waterBed: MusicGainLike | null = null;
  private waterNextSwellAt = 0;
  private waterNextSwellHigh = true;
  private waterScale = waveScaleForOpenness(0);
  private waterGainScale = 1;
  private lastSeed = 1;
  private readonly eventPlanner = new AmbientEventPlanner();
  private readonly eventPlayer: AmbientEventPlayer;
  private industryBed: MusicGainLike | null = null;
  private industryOscs: MusicOscLike[] = [];
  private industryGainScale = 1;
  private industryToneKey = toneKeyFor(DEFAULT_INDUSTRY_TONE);
  private industryPulseSeconds = DEFAULT_INDUSTRY_TONE.pulseSeconds;
  private industryNextPulseAt = 0;
  private muted: boolean;
  private hidden: boolean;
  private running = false;
  private startedAt = 0;
  private lastState: AmbienceState | null = null;

  constructor(options: AmbienceCuesOptions) {
    this.ctx = options.ctx;
    this.noise = options.noise ?? null;
    this.sampleBank = options.sampleBank ?? null;
    this.onEvent = options.onEvent;
    this.muted = options.muted === true;
    this.hidden = options.hidden === true;

    const gate = options.ctx.createGain();
    gate.gain.value = 0;
    gate.connect(options.destination);
    this.gate = gate;
    this.eventPlayer = new AmbientEventPlayer({
      ctx: options.ctx,
      destination: gate,
      noise: this.noise,
    });
  }

  // Earliest time the next ambient one-shot may play (Infinity while stopped).
  getNextAmbientEventAt(): number {
    return this.eventPlanner.getNextAt();
  }

  // Number of short ambient one-shot voices currently alive.
  getActiveAmbientEventVoices(): number {
    return this.eventPlayer.getActiveCount();
  }

  // Last state read from the simulation, or null before the first update.
  getState(): AmbienceState | null {
    return this.lastState;
  }

  isRunning(): boolean {
    return this.running;
  }

  // True while a cue plays a generated sample loop instead of its synth bed.
  isSampleBed(cue: AmbienceCueId): boolean {
    return this.bedModes[cue] === 'sample';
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
    if (typeof world.seed === 'number' && Number.isFinite(world.seed)) {
      this.lastSeed = Math.floor(world.seed) >>> 0;
    }
    const state = readAmbience(world);
    this.lastState = state;
    this.setTargets(state.levels, now);
    if (this.running && this.stage) {
      const time = Math.max(now, this.startedAt);
      this.syncBeds(time);
      this.tuneIndustry(state.nearestIndustry?.typeId ?? null, time);
      this.scheduleTownSwell(time);
      this.scheduleIndustryPulse(time);
      this.scheduleWaterWaves(time, state.waterOpenness);
      const fired = this.eventPlanner.update(world, state, time, this.isAudible());
      for (const event of fired) {
        this.eventPlayer.play(event, time);
        this.onEvent?.({
          type: 'event',
          kind: event.kind,
          time: event.time,
          level: event.level,
          duration: event.duration,
        });
      }
      this.eventPlayer.prune(time);
    }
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
    const now = this.ctx.currentTime;
    if (muted) {
      this.eventPlanner.suppress(now);
      this.eventPlayer.stop(now);
    } else {
      this.eventPlanner.suppress(now);
    }
    if (this.running) {
      this.rampGate(
        this.isAudible() ? 1 : 0,
        now,
        AMBIENCE_GATE_FADE_SECONDS,
        muted ? 'mute' : 'unmute',
      );
    }
  }

  setHidden(hidden: boolean): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    const now = this.ctx.currentTime;
    if (hidden) {
      this.eventPlanner.suppress(now);
      this.eventPlayer.stop(now);
    } else {
      this.eventPlanner.suppress(now);
    }
    if (this.running) {
      this.rampGate(
        this.isAudible() ? 1 : 0,
        now,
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

    this.townLayer = null;
    this.waterBed = null;
    this.waterGainScale = 1;
    this.industryBed = null;
    this.industryOscs = [];
    this.industryGainScale = 1;
    this.eventPlayer.stop(when);
    this.stage = gains;
    this.sources = [];
    this.cueSources = emptyCueSources();
    this.bedModes = emptyBedModes();
    for (const cue of AMBIENCE_CUES) {
      const handles = this.buildBed(cue, gains[cue], when);
      this.cueSources[cue] = handles;
      this.sources.push(...handles);
    }

    this.rampGate(this.isAudible() ? 1 : 0, when, AMBIENCE_GATE_FADE_SECONDS, 'start');
    for (const cue of AMBIENCE_CUES) this.rampCue(cue, this.targets[cue], when, AMBIENCE_FADE_SECONDS);
    this.scheduleTownSwell(when);
    this.scheduleIndustryPulse(when);
    this.eventPlanner.reset(when, this.lastSeed);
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
    this.townLayer?.gain.cancelScheduledValues(now);
    this.industryBed?.gain.cancelScheduledValues(now);
    this.waterBed?.gain.cancelScheduledValues(now);
    this.eventPlayer.stop(stopAt);
    this.eventPlanner.stop();
    this.sources = [];
    this.cueSources = emptyCueSources();
    this.bedModes = emptyBedModes();
    this.stage = null;
    this.townLayer = null;
    this.waterBed = null;
    this.waterGainScale = 1;
    this.industryBed = null;
    this.industryOscs = [];
    this.industryGainScale = 1;
  }

  // Clear the per-cue modulation handles when a bed is removed.
  private clearCueBedState(cue: AmbienceCueId): void {
    this.bedModes[cue] = 'none';
    if (cue === 'town') {
      this.townLayer = null;
    } else if (cue === 'water') {
      this.waterBed = null;
      this.waterGainScale = 1;
    } else if (cue === 'industry') {
      this.industryBed = null;
      this.industryOscs = [];
      this.industryGainScale = 1;
    }
  }

  // Stop and forget the current bed for one cue without touching its cue gain.
  private stopCueBed(cue: AmbienceCueId, time: number): void {
    const handles = this.cueSources[cue];
    if (handles.length > 0) {
      for (const source of handles) {
        try {
          source.stop(time);
        } catch {
          // Already stopped or incomplete test double.
        }
      }
      this.sources = this.sources.filter((source) => !handles.includes(source));
    }
    this.cueSources[cue] = [];
    this.clearCueBedState(cue);
  }

  // Build the active bed for one cue. A ready sample loop replaces the synth
  // bed; otherwise the existing synth rules apply unchanged.
  private buildBed(cue: AmbienceCueId, cueGain: MusicGainLike, when: number): SourceHandle[] {
    const sample = ambienceSampleFor(this.sampleBank, cue);
    if (sample) {
      try {
        const source = this.sampleBed(cue, cueGain, when, sample);
        this.bedModes[cue] = 'sample';
        return [source];
      } catch {
        this.clearCueBedState(cue);
      }
    }
    if (cue === 'industry') {
      this.bedModes[cue] = 'synth';
      this.industryGainScale = 1;
      const oscs = this.industryBedVoices(cueGain, when);
      this.industryOscs = oscs;
      return oscs;
    }
    if (!this.noise) {
      this.bedModes[cue] = 'none';
      return [];
    }
    this.bedModes[cue] = 'synth';
    if (cue === 'night') {
      return [this.noiseBed(cueGain, when, 'lowpass', NIGHT_LOWPASS_HZ, NIGHT_LOWPASS_Q, AMBIENCE_BED_LEVELS.night)];
    }
    if (cue === 'town') {
      return [this.townBeds(cueGain, when)];
    }
    this.waterGainScale = 1;
    return [this.waterBeds(cueGain, when)];
  }

  // Swap a cue to its sample loop as soon as the shared bank has it ready.
  private syncBeds(time: number): void {
    if (!this.sampleBank || !this.stage) return;
    for (const cue of AMBIENCE_CUES) {
      const hasSample = ambienceSampleFor(this.sampleBank, cue) !== null;
      const desired: BedMode = hasSample ? 'sample' : cue === 'industry' || this.noise ? 'synth' : 'none';
      if (desired === this.bedModes[cue]) continue;
      const cueGain = this.stage[cue];
      if (!cueGain) continue;
      this.stopCueBed(cue, time);
      const handles = this.buildBed(cue, cueGain, time);
      this.cueSources[cue] = handles;
      this.sources.push(...handles);
    }
  }

  // One seamless generated loop feeding the cue's bed gain, which then feeds
  // the same cue gain and shared gate as the synth bed. The manifest gain and
  // existing bed levels keep the sample at the same gentle loudness.
  private sampleBed(
    cue: AmbienceCueId,
    cueGain: MusicGainLike,
    when: number,
    sample: DecodedSample,
  ): SourceHandle {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = sample.buffer;
    source.loop = true;
    const loopSource = source as unknown as { loopStart?: number; loopEnd?: number };
    loopSource.loopStart = 0;
    const bufferDuration = sample.buffer?.duration;
    const loopEnd =
      typeof bufferDuration === 'number' && Number.isFinite(bufferDuration) && bufferDuration > 0
        ? bufferDuration
        : sample.duration;
    if (typeof loopEnd === 'number' && Number.isFinite(loopEnd) && loopEnd > 0) {
      loopSource.loopEnd = loopEnd;
    }
    const rawGain = sample.gain;
    const gainScale = typeof rawGain === 'number' && Number.isFinite(rawGain) && rawGain > 0 ? rawGain : 1;
    const bed = ctx.createGain();

    if (cue === 'night') {
      this.townLayer = null;
      bed.gain.value = AMBIENCE_BED_LEVELS.night * gainScale;
    } else if (cue === 'town') {
      this.townLayer = null;
      bed.gain.value = AMBIENCE_BED_LEVELS.town * gainScale;
    } else if (cue === 'industry') {
      const base = AMBIENCE_BED_LEVELS.industry * gainScale;
      bed.gain.value = base;
      bed.gain.setValueAtTime(base, when);
      this.industryBed = bed;
      this.industryOscs = [];
      this.industryGainScale = gainScale;
      this.industryToneKey = toneKeyFor(DEFAULT_INDUSTRY_TONE);
      this.industryPulseSeconds = DEFAULT_INDUSTRY_TONE.pulseSeconds;
      this.industryNextPulseAt = when + DEFAULT_INDUSTRY_TONE.pulseSeconds;
    } else {
      const scale = waveScaleForOpenness(0);
      const low = WATER_WAVE_LEVELS.low * scale * gainScale;
      bed.gain.value = low;
      bed.gain.setValueAtTime(low, when);
      this.waterBed = bed;
      this.waterScale = scale;
      this.waterGainScale = gainScale;
      this.waterNextSwellAt = when + WATER_WAVE_SWELL_SECONDS / 2;
      this.waterNextSwellHigh = true;
    }

    source.connect(bed);
    bed.connect(cueGain);
    source.start(when, 0);
    return source;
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

  // Town murmur: one looping noise source feeds two low-passed layers, a warm
  // main layer and a quieter second layer whose gain swells slowly.
  private townBeds(cueGain: MusicGainLike, when: number): MusicSourceLike {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;

    const mainFilter = ctx.createBiquadFilter();
    mainFilter.type = 'lowpass';
    mainFilter.frequency.value = TOWN_LOWPASS_HZ;
    mainFilter.Q.value = TOWN_LOWPASS_Q;
    const mainBed = ctx.createGain();
    mainBed.gain.value = AMBIENCE_BED_LEVELS.town;
    source.connect(mainFilter);
    mainFilter.connect(mainBed);
    mainBed.connect(cueGain);

    const layerFilter = ctx.createBiquadFilter();
    layerFilter.type = 'lowpass';
    layerFilter.frequency.value = TOWN_LAYER_LOWPASS_HZ;
    layerFilter.Q.value = TOWN_LAYER_LOWPASS_Q;
    const layerBed = ctx.createGain();
    layerBed.gain.value = TOWN_LAYER_LEVELS.low;
    layerBed.gain.setValueAtTime(TOWN_LAYER_LEVELS.low, when);
    source.connect(layerFilter);
    layerFilter.connect(layerBed);
    layerBed.connect(cueGain);

    source.start(when, 0);
    this.townLayer = layerBed;
    this.townNextSwellAt = when + TOWN_SWELL_SECONDS / 2;
    this.townNextSwellHigh = true;
    return source;
  }

  // Water waves: one looping noise source feeds a low wave body filter and a
  // soft foam band-pass layer, summed into one bed gain. The gain carries the
  // slow 4..8 s swell and the openness loudness scale; no extra nodes are added.
  private waterBeds(cueGain: MusicGainLike, when: number): MusicSourceLike {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;

    const waveFilter = ctx.createBiquadFilter();
    waveFilter.type = 'lowpass';
    waveFilter.frequency.value = WATER_WAVE_LOWPASS_HZ;
    waveFilter.Q.value = WATER_WAVE_LOWPASS_Q;

    const foamFilter = ctx.createBiquadFilter();
    foamFilter.type = 'bandpass';
    foamFilter.frequency.value = WATER_FOAM_BANDPASS_HZ;
    foamFilter.Q.value = WATER_FOAM_Q;

    const bed = ctx.createGain();
    const scale = waveScaleForOpenness(0);
    const low = WATER_WAVE_LEVELS.low * scale * this.waterGainScale;
    bed.gain.value = low;
    bed.gain.setValueAtTime(low, when);
    source.connect(waveFilter);
    waveFilter.connect(bed);
    source.connect(foamFilter);
    foamFilter.connect(bed);
    bed.connect(cueGain);
    source.start(when, 0);

    this.waterBed = bed;
    this.waterScale = scale;
    this.waterNextSwellAt = when + WATER_WAVE_SWELL_SECONDS / 2;
    this.waterNextSwellHigh = true;
    return source;
  }

  // Industry: two mid-range oscillators feed a soft low-pass and one bed gain.
  // The pulse rides on that bed gain, so no extra oscillator is needed.
  private industryBedVoices(cueGain: MusicGainLike, when: number): MusicOscLike[] {
    const ctx = this.ctx;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = INDUSTRY_FILTER_HZ;
    filter.Q.value = INDUSTRY_FILTER_Q;
    const bed = ctx.createGain();
    const base = AMBIENCE_BED_LEVELS.industry * this.industryGainScale;
    bed.gain.value = base;
    bed.gain.setValueAtTime(base, when);
    filter.connect(bed);
    bed.connect(cueGain);

    const tone = DEFAULT_INDUSTRY_TONE;
    const voices: Array<[OscillatorType, number]> = [
      ['triangle', tone.low],
      ['sine', tone.high],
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
    this.industryBed = bed;
    this.industryToneKey = toneKeyFor(tone);
    this.industryPulseSeconds = tone.pulseSeconds;
    this.industryNextPulseAt = when + tone.pulseSeconds;
    return out;
  }

  // Retune the industry voices when the nearest industry type changes. The
  // pulse period changes with it and restarts cleanly from `time`.
  private tuneIndustry(typeId: string | null, time: number): void {
    const tone = industryToneFor(typeId);
    const key = toneKeyFor(tone);
    if (key === this.industryToneKey) return;
    this.industryToneKey = key;
    this.industryPulseSeconds = tone.pulseSeconds;
    if (this.industryOscs[0]) this.industryOscs[0].frequency.value = tone.low;
    if (this.industryOscs[1]) this.industryOscs[1].frequency.value = tone.high;
    const param = this.industryBed?.gain;
    if (param) {
      param.cancelScheduledValues(time);
      param.setValueAtTime(AMBIENCE_BED_LEVELS.industry * this.industryGainScale, time);
    }
    this.industryNextPulseAt = time + tone.pulseSeconds;
  }

  // Schedule slow town layer swells ahead of the clock. A long time jump (a
  // hidden tab or a stall) restarts the swell from its low point at `time`.
  private scheduleTownSwell(time: number): void {
    const param = this.townLayer?.gain;
    if (!param) return;
    if (time > this.townNextSwellAt + AMBIENCE_SCHEDULE_LOOKAHEAD_SECONDS) {
      param.cancelScheduledValues(time);
      param.setValueAtTime(TOWN_LAYER_LEVELS.low, time);
      this.townNextSwellAt = time + TOWN_SWELL_SECONDS / 2;
      this.townNextSwellHigh = true;
    }
    while (this.townNextSwellAt <= time + AMBIENCE_SCHEDULE_LOOKAHEAD_SECONDS) {
      param.linearRampToValueAtTime(
        this.townNextSwellHigh ? TOWN_LAYER_LEVELS.high : TOWN_LAYER_LEVELS.low,
        this.townNextSwellAt,
      );
      this.townNextSwellAt += TOWN_SWELL_SECONDS / 2;
      this.townNextSwellHigh = !this.townNextSwellHigh;
    }
  }

  // Schedule slow water wave swells ahead of the clock. A large openness change
  // (camera moving from pond/shore to open sea or back) restarts the swell at
  // the new loudness scale; the cue fade itself stays smooth.
  private scheduleWaterWaves(time: number, openness: number): void {
    const param = this.waterBed?.gain;
    if (!param) return;
    const scale = waveScaleForOpenness(openness);
    const gainScale = this.waterGainScale;
    if (Math.abs(scale - this.waterScale) > 1e-4) {
      param.cancelScheduledValues(time);
      param.setValueAtTime(WATER_WAVE_LEVELS.low * scale * gainScale, time);
      this.waterScale = scale;
      this.waterNextSwellAt = time + WATER_WAVE_SWELL_SECONDS / 2;
      this.waterNextSwellHigh = true;
    }
    if (time > this.waterNextSwellAt + AMBIENCE_SCHEDULE_LOOKAHEAD_SECONDS) {
      param.cancelScheduledValues(time);
      param.setValueAtTime(WATER_WAVE_LEVELS.low * scale * gainScale, time);
      this.waterNextSwellAt = time + WATER_WAVE_SWELL_SECONDS / 2;
      this.waterNextSwellHigh = true;
    }
    while (this.waterNextSwellAt <= time + AMBIENCE_SCHEDULE_LOOKAHEAD_SECONDS) {
      param.linearRampToValueAtTime(
        (this.waterNextSwellHigh ? WATER_WAVE_LEVELS.high : WATER_WAVE_LEVELS.low) * scale * gainScale,
        this.waterNextSwellAt,
      );
      this.waterNextSwellAt += WATER_WAVE_SWELL_SECONDS / 2;
      this.waterNextSwellHigh = !this.waterNextSwellHigh;
    }
  }

  // Schedule soft industry pulses ahead of the clock on the bed gain: a short
  // linear rise to the peak, then a smooth linear decay back to the base.
  private scheduleIndustryPulse(time: number): void {
    const param = this.industryBed?.gain;
    if (!param) return;
    const gainScale = this.industryGainScale;
    const base = AMBIENCE_BED_LEVELS.industry * gainScale;
    const peak = INDUSTRY_PULSE_PEAK_LEVEL * gainScale;
    if (time > this.industryNextPulseAt + AMBIENCE_SCHEDULE_LOOKAHEAD_SECONDS) {
      param.cancelScheduledValues(time);
      param.setValueAtTime(base, time);
      this.industryNextPulseAt = time + this.industryPulseSeconds;
    }
    while (this.industryNextPulseAt <= time + AMBIENCE_SCHEDULE_LOOKAHEAD_SECONDS) {
      const pulse = this.industryNextPulseAt;
      param.setValueAtTime(base, pulse);
      param.linearRampToValueAtTime(peak, pulse + INDUSTRY_PULSE_ATTACK_SECONDS);
      param.linearRampToValueAtTime(
        base,
        pulse + INDUSTRY_PULSE_ATTACK_SECONDS + INDUSTRY_PULSE_DECAY_SECONDS,
      );
      this.industryNextPulseAt += this.industryPulseSeconds;
    }
  }
}
