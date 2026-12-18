// Rare ambient one-shots and water openness for Tycoon 3D (AUD-030).
//
// This module is the pure planning half of the ambient layer:
//
// - waterSampleAround() measures how much water surrounds the listening tile
//   so open ocean is louder than a small pond or a shoreline.
// - ambientEventEligibility() turns the read-only world into which rare
//   ambient one-shots may play: daytime birds near towns, forests or water,
//   quiet seagulls near open water, a factory whistle or steam puff near a busy
//   industry, a far train or ship horn near a matching route, and soft wind on
//   hills. Each kind has day/night rules.
// - AmbientEventPlanner picks seeded timing with a minimum gap and per-kind
//   cooldown. It never uses Math.random.
// - AmbientEventPlayer renders a planned one-shot as short, low-volume Web
//   Audio nodes feeding the existing ambience gate. No persistent noise source
//   is added: nodes exist only for the short one-shot duration and are stopped
//   and cleaned up afterwards.
//
// The caller (AmbienceCues) owns mute, hidden-tab and pause gates. The planner
// only fires while the caller says the beds are audible.

import type {
  MusicContextLike,
  MusicGainLike,
  MusicParamLike,
} from './musicLayers';

export type AmbientEventKind =
  | 'birds'
  | 'seagulls'
  | 'factoryWhistle'
  | 'steamPuff'
  | 'trainHorn'
  | 'shipHorn'
  | 'hillWind';

export const AMBIENT_EVENT_KINDS: readonly AmbientEventKind[] = Object.freeze([
  'birds',
  'seagulls',
  'factoryWhistle',
  'steamPuff',
  'trainHorn',
  'shipHorn',
  'hillWind',
]);

export type AmbientEventPhase = 'night' | 'dawn' | 'day' | 'dusk';

// Minimum time between any two ambient one-shots, in seconds.
export const AMBIENT_EVENT_MIN_GAP_SECONDS = 9;
// First one-shot delay after start/reseed. Kept well above the short ambience
// test checkpoints (AUD-011 stops at 10 s before any one-shot is due).
export const AMBIENT_EVENT_FIRST_DELAY_SECONDS = Object.freeze({ min: 12, max: 24 });
// Seeded gap between one-shot attempts, in seconds.
export const AMBIENT_EVENT_INTERVAL_SECONDS = Object.freeze({ min: 18, max: 42 });

// Low one-shot levels, all well under the gentle bed levels.
export const AMBIENT_EVENT_LEVELS: Record<AmbientEventKind, number> = Object.freeze({
  birds: 0.032,
  seagulls: 0.024,
  factoryWhistle: 0.036,
  steamPuff: 0.03,
  trainHorn: 0.04,
  shipHorn: 0.038,
  hillWind: 0.026,
});

export const AMBIENT_EVENT_DURATIONS: Record<AmbientEventKind, number> = Object.freeze({
  birds: 1.3,
  seagulls: 1.5,
  factoryWhistle: 1.7,
  steamPuff: 1.4,
  trainHorn: 2.2,
  shipHorn: 2.4,
  hillWind: 2.8,
});

// Per-kind cooldown, on top of the global minimum gap.
export const AMBIENT_EVENT_COOLDOWN_SECONDS: Record<AmbientEventKind, number> = Object.freeze({
  birds: 42,
  seagulls: 55,
  factoryWhistle: 70,
  steamPuff: 70,
  trainHorn: 80,
  shipHorn: 80,
  hillWind: 65,
});

// Day/night rules for every one-shot kind. Birds, seagulls and factory sounds
// stay silent at night; far horns and hill wind carry in every phase.
export const AMBIENT_EVENT_ALLOWED_PHASES: Record<AmbientEventKind, readonly AmbientEventPhase[]> =
  Object.freeze({
    birds: Object.freeze(['day'] as AmbientEventPhase[]),
    seagulls: Object.freeze(['day'] as AmbientEventPhase[]),
    factoryWhistle: Object.freeze(['day'] as AmbientEventPhase[]),
    steamPuff: Object.freeze(['day'] as AmbientEventPhase[]),
    trainHorn: Object.freeze(['day', 'dawn', 'dusk', 'night'] as AmbientEventPhase[]),
    shipHorn: Object.freeze(['day', 'dawn', 'dusk', 'night'] as AmbientEventPhase[]),
    hillWind: Object.freeze(['day', 'dawn', 'dusk', 'night'] as AmbientEventPhase[]),
  });

// Night lowers the few one-shots that may play after dark.
export const AMBIENT_EVENT_NIGHT_LEVEL_SCALE = Object.freeze({
  trainHorn: 0.7,
  shipHorn: 0.7,
  hillWind: 0.65,
});

// Trigger ranges, in tiles. They match the ambience bed ranges where relevant.
export const AMBIENT_TOWN_RANGE_TILES = 24;
export const AMBIENT_FOREST_RANGE_TILES = 24;
export const AMBIENT_NEAR_WATER_RANGE = 5;
export const AMBIENT_OPEN_WATER_MIN = 0.45;
export const AMBIENT_SEAGULL_WATER_RANGE = 5;
export const AMBIENT_INDUSTRY_RANGE_TILES = 16;
export const AMBIENT_BUSY_INDUSTRY_ACTIVITY = 0.6;
export const AMBIENT_ROUTE_RANGE_TILES = 40;
export const AMBIENT_HILL_RADIUS_TILES = 3;
export const AMBIENT_HILL_MIN_HEIGHT = 2;

// Square radius used to measure how much water surrounds the listening tile.
export const WATER_SAMPLE_RADIUS = 9;
// Openness curve: below LOW there is only a pond/shore, at HIGH it is open sea.
export const WATER_OPEN_FRACTION_LOW = 0.12;
export const WATER_OPEN_FRACTION_HIGH = 0.8;

export interface AmbientEventWorld {
  readonly mapSize: number;
  readonly heights: ReadonlyArray<number>;
  readonly seed?: number;
  readonly forests?: ReadonlyArray<{
    readonly center?: { readonly x: number; readonly y: number };
    readonly tiles?: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  }>;
  readonly routes?: ReadonlyArray<{
    readonly transport?: string;
    readonly orders?: ReadonlyArray<{ readonly tile?: { readonly x: number; readonly y: number } }>;
  }>;
  readonly vehicles?: ReadonlyArray<{
    readonly transport?: string;
    readonly tile?: { readonly x: number; readonly y: number };
  }>;
}

export interface AmbientEventState {
  readonly focus: { readonly x: number; readonly y: number };
  readonly phase: AmbientEventPhase;
  readonly nearestTown: { readonly distance: number } | null;
  readonly nearestIndustry: { readonly distance: number; readonly activity: number } | null;
  readonly waterDistance: number | null;
  readonly waterAmount?: number;
  readonly waterOpenness?: number;
}

export interface WaterSample {
  readonly waterTiles: number;
  readonly sampledTiles: number;
  readonly fraction: number;
  readonly openness: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return value > 0 ? 1 : 0;
  return Math.max(0, Math.min(1, value));
}

function normalizeSeed(seed: unknown): number {
  return typeof seed === 'number' && Number.isFinite(seed) ? Math.floor(seed) >>> 0 : 1;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lerp(min: number, max: number, t: number): number {
  return min + (max - min) * clamp01(t);
}

// Share of water tiles in the listening square to open-water loudness (0..1).
export function waterOpennessForFraction(fraction: number): number {
  const f = clamp01(fraction);
  const span = Math.max(0.0001, WATER_OPEN_FRACTION_HIGH - WATER_OPEN_FRACTION_LOW);
  return clamp01((f - WATER_OPEN_FRACTION_LOW) / span);
}

// Measure the amount of water around a listening tile. Water is height 0.
export function waterSampleAround(
  world: Pick<AmbientEventWorld, 'mapSize' | 'heights'>,
  focus: { readonly x: number; readonly y: number },
  radius: number = WATER_SAMPLE_RADIUS,
): WaterSample {
  const size = Math.floor(world.mapSize);
  const heights = world.heights;
  if (!Number.isInteger(size) || size < 1 || !Array.isArray(heights) || heights.length < size * size) {
    return Object.freeze({ waterTiles: 0, sampledTiles: 0, fraction: 0, openness: 0 });
  }
  const r = Math.max(0, Math.floor(radius));
  let waterTiles = 0;
  let sampledTiles = 0;
  const cx = Number.isFinite(focus?.x) ? Math.floor(focus.x) : Math.floor(size / 2);
  const cy = Number.isFinite(focus?.y) ? Math.floor(focus.y) : Math.floor(size / 2);
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const x = cx + dx;
      const y = cy + dy;
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      sampledTiles++;
      const h = heights[y * size + x];
      if (typeof h === 'number' && h <= 0) waterTiles++;
    }
  }
  const fraction = sampledTiles > 0 ? waterTiles / sampledTiles : 0;
  return Object.freeze({
    waterTiles,
    sampledTiles,
    fraction,
    openness: waterOpennessForFraction(fraction),
  });
}

function tileDistance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

function nearForest(world: AmbientEventWorld, focus: { x: number; y: number }): boolean {
  if (Array.isArray(world.forests)) {
    for (const forest of world.forests) {
      if (!forest || typeof forest !== 'object') continue;
      if (forest.center && tileDistance(forest.center, focus) < AMBIENT_FOREST_RANGE_TILES) {
        return true;
      }
      if (Array.isArray(forest.tiles)) {
        for (const tile of forest.tiles) {
          if (tile && tileDistance(tile, focus) < AMBIENT_FOREST_RANGE_TILES) return true;
        }
      }
    }
    return false;
  }
  // Live GameState has no forest list: fall back to nearby wooded hills
  // (height 2..4) within a short radius so birds still follow the terrain.
  const size = Math.floor(world.mapSize);
  const heights = world.heights;
  if (!Number.isInteger(size) || size < 1 || !Array.isArray(heights)) return false;
  const r = 8;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const x = focus.x + dx;
      const y = focus.y + dy;
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      const h = heights[y * size + x];
      if (typeof h === 'number' && h >= 2 && h <= 4) return true;
    }
  }
  return false;
}

function routeKindMatches(transport: unknown, kind: 'rail' | 'water'): boolean {
  const t = typeof transport === 'string' ? transport.toLowerCase() : '';
  if (kind === 'rail') return t === 'rail' || t === 'train';
  return t === 'water' || t === 'ship' || t === 'boat';
}

function nearMatchingRoute(
  world: AmbientEventWorld,
  focus: { x: number; y: number },
  kind: 'rail' | 'water',
): boolean {
  if (Array.isArray(world.routes)) {
    for (const route of world.routes) {
      if (!route || !routeKindMatches(route.transport, kind)) continue;
      if (!Array.isArray(route.orders)) continue;
      for (const order of route.orders) {
        if (order?.tile && tileDistance(order.tile, focus) <= AMBIENT_ROUTE_RANGE_TILES) return true;
      }
    }
  }
  if (Array.isArray(world.vehicles)) {
    for (const vehicle of world.vehicles) {
      if (!vehicle || !routeKindMatches(vehicle.transport, kind)) continue;
      if (vehicle.tile && tileDistance(vehicle.tile, focus) <= AMBIENT_ROUTE_RANGE_TILES) return true;
    }
  }
  return false;
}

function nearHill(world: AmbientEventWorld, focus: { x: number; y: number }): boolean {
  const size = Math.floor(world.mapSize);
  const heights = world.heights;
  if (!Number.isInteger(size) || size < 1 || !Array.isArray(heights)) return false;
  const r = AMBIENT_HILL_RADIUS_TILES;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const x = focus.x + dx;
      const y = focus.y + dy;
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      const h = heights[y * size + x];
      if (typeof h === 'number' && h >= AMBIENT_HILL_MIN_HEIGHT) return true;
    }
  }
  return false;
}

function waterOpennessFor(world: AmbientEventWorld, state: AmbientEventState): number {
  if (typeof state.waterOpenness === 'number' && Number.isFinite(state.waterOpenness)) {
    return clamp01(state.waterOpenness);
  }
  if (typeof state.waterAmount === 'number' && Number.isFinite(state.waterAmount)) {
    return waterOpennessForFraction(state.waterAmount);
  }
  return waterSampleAround(world, state.focus).openness;
}

export type AmbientEventEligibility = Record<AmbientEventKind, boolean>;

// Which rare one-shots may fire for this world and read state. Pure.
export function ambientEventEligibility(
  world: AmbientEventWorld,
  state: AmbientEventState,
): AmbientEventEligibility {
  const phase = state.phase;
  const allowed = (kind: AmbientEventKind): boolean =>
    AMBIENT_EVENT_ALLOWED_PHASES[kind].includes(phase);

  const nearTown =
    state.nearestTown !== null && state.nearestTown.distance < AMBIENT_TOWN_RANGE_TILES;
  const nearWater =
    state.waterDistance !== null && state.waterDistance <= AMBIENT_NEAR_WATER_RANGE;
  const forest = nearForest(world, state.focus);
  const openness = waterOpennessFor(world, state);
  const busyIndustry =
    state.nearestIndustry !== null &&
    state.nearestIndustry.distance < AMBIENT_INDUSTRY_RANGE_TILES &&
    state.nearestIndustry.activity >= AMBIENT_BUSY_INDUSTRY_ACTIVITY;
  const seagulls =
    state.waterDistance !== null &&
    state.waterDistance <= AMBIENT_SEAGULL_WATER_RANGE &&
    openness >= AMBIENT_OPEN_WATER_MIN;
  const hills = nearHill(world, state.focus);

  return {
    birds: allowed('birds') && (nearTown || forest || nearWater),
    seagulls: allowed('seagulls') && seagulls,
    factoryWhistle: allowed('factoryWhistle') && busyIndustry,
    steamPuff: allowed('steamPuff') && busyIndustry,
    trainHorn: allowed('trainHorn') && nearMatchingRoute(world, state.focus, 'rail'),
    shipHorn: allowed('shipHorn') && nearMatchingRoute(world, state.focus, 'water'),
    hillWind: allowed('hillWind') && hills,
  };
}

export function ambientEventLevel(kind: AmbientEventKind, phase: AmbientEventPhase): number {
  const base = AMBIENT_EVENT_LEVELS[kind] ?? 0;
  const scale =
    phase === 'night'
      ? (AMBIENT_EVENT_NIGHT_LEVEL_SCALE as Partial<Record<AmbientEventKind, number>>)[kind] ?? 1
      : 1;
  return Math.max(0, Math.min(1, base * scale));
}

export interface ScheduledAmbientEvent {
  readonly kind: AmbientEventKind;
  readonly time: number;
  readonly level: number;
  readonly duration: number;
}

// Seeded timing and trigger selection for the rare ambient one-shots.
export class AmbientEventPlanner {
  private seed = 1;
  private rng: () => number = mulberry32(1);
  private nextAt = Number.POSITIVE_INFINITY;
  private running = false;
  private lastPlayedAt: Partial<Record<AmbientEventKind, number>> = {};

  getNextAt(): number {
    return this.nextAt;
  }

  isRunning(): boolean {
    return this.running;
  }

  reset(now: number, seed: unknown = 1): void {
    this.seed = normalizeSeed(seed);
    this.rng = mulberry32(this.seed ^ 0x9e3779b9);
    this.lastPlayedAt = {};
    const firstDelay = lerp(
      AMBIENT_EVENT_FIRST_DELAY_SECONDS.min,
      AMBIENT_EVENT_FIRST_DELAY_SECONDS.max,
      this.rng(),
    );
    this.nextAt = now + firstDelay;
    this.running = true;
  }

  stop(): void {
    this.running = false;
    this.nextAt = Number.POSITIVE_INFINITY;
  }

  // Push the next attempt at least one minimum gap ahead. Used while muted,
  // hidden or paused so no one-shot can fire during silence.
  suppress(now: number): void {
    if (!this.running) return;
    const floor = now + AMBIENT_EVENT_MIN_GAP_SECONDS;
    if (this.nextAt < floor) this.nextAt = floor;
  }

  update(
    world: AmbientEventWorld,
    state: AmbientEventState,
    now: number,
    audible: boolean,
  ): ScheduledAmbientEvent[] {
    if (!this.running) return [];
    const seed = normalizeSeed(world.seed);
    if (seed !== this.seed) this.reset(now, seed);
    if (!audible) {
      this.suppress(now);
      return [];
    }
    if (now + 1e-9 < this.nextAt) return [];

    const eligible = ambientEventEligibility(world, state);
    const kinds = AMBIENT_EVENT_KINDS.filter((kind) => {
      if (!eligible[kind]) return false;
      const last = this.lastPlayedAt[kind];
      return last === undefined || now - last >= AMBIENT_EVENT_COOLDOWN_SECONDS[kind];
    });

    let event: ScheduledAmbientEvent | null = null;
    if (kinds.length > 0) {
      const pick = Math.min(kinds.length - 1, Math.floor(this.rng() * kinds.length));
      const kind = kinds[pick] as AmbientEventKind;
      event = Object.freeze({
        kind,
        time: now,
        level: ambientEventLevel(kind, state.phase),
        duration: AMBIENT_EVENT_DURATIONS[kind],
      });
      this.lastPlayedAt[kind] = now;
    }

    const interval = lerp(
      AMBIENT_EVENT_INTERVAL_SECONDS.min,
      AMBIENT_EVENT_INTERVAL_SECONDS.max,
      this.rng(),
    );
    this.nextAt = now + Math.max(AMBIENT_EVENT_MIN_GAP_SECONDS, interval);
    return event ? [event] : [];
  }
}

interface TrackedNode {
  stop?: (when: number) => void;
  disconnect?: () => void;
}

interface ActiveVoice {
  readonly start: number;
  readonly end: number;
  readonly nodes: TrackedNode[];
}

export interface AmbientEventPlayerOptions {
  readonly ctx: MusicContextLike;
  readonly destination: unknown;
  readonly noise?: unknown;
}

function callIfFunction<T>(value: unknown, key: string, ...args: unknown[]): T | undefined {
  const fn = (value as Record<string, unknown> | null | undefined)?.[key];
  if (typeof fn !== 'function') return undefined;
  try {
    return (fn as (...a: unknown[]) => T).apply(value, args);
  } catch {
    return undefined;
  }
}

// Short-lived Web Audio voices for ambient one-shots. Everything feeds the
// ambience gate, so mute, hidden-tab, pause, start and stop rules stay in one
// place. No source loops and every node has an explicit stop time.
export class AmbientEventPlayer {
  private readonly ctx: MusicContextLike;
  private readonly destination: unknown;
  private readonly noise: unknown;
  private voices: ActiveVoice[] = [];

  constructor(options: AmbientEventPlayerOptions) {
    this.ctx = options.ctx;
    this.destination = options.destination;
    this.noise = options.noise ?? null;
  }

  getActiveCount(): number {
    return this.voices.length;
  }

  play(event: ScheduledAmbientEvent, when: number): boolean {
    const at = Math.max(when, this.ctx.currentTime ?? when);
    this.prune(at);
    try {
      const voice = this.buildVoice(event, at);
      if (!voice) return false;
      this.voices.push(voice);
      return true;
    } catch {
      return false;
    }
  }

  // Stop and disconnect every active one-shot immediately (or at stopAt).
  stop(stopAt: number): void {
    for (const voice of this.voices) {
      const when = Math.max(stopAt, voice.start);
      for (const node of voice.nodes) {
        if (typeof node.stop === 'function') {
          try {
            node.stop(when);
          } catch {
            // Already stopped.
          }
        }
        if (typeof node.disconnect === 'function') {
          try {
            node.disconnect();
          } catch {
            // Already disconnected.
          }
        }
      }
    }
    this.voices = [];
  }

  prune(now: number): void {
    if (this.voices.length === 0) return;
    const keep: ActiveVoice[] = [];
    for (const voice of this.voices) {
      if (voice.end <= now) {
        for (const node of voice.nodes) {
          if (typeof node.disconnect === 'function') {
            try {
              node.disconnect();
            } catch {
              // Already disconnected.
            }
          }
        }
      } else {
        keep.push(voice);
      }
    }
    this.voices = keep;
  }

  private buildVoice(event: ScheduledAmbientEvent, at: number): ActiveVoice | null {
    const ctx = this.ctx;
    const duration = Math.max(0.1, event.duration);
    const level = Math.max(0, Math.min(0.08, event.level));
    const end = at + duration + 0.12;
    const nodes: TrackedNode[] = [];
    const gain = ctx.createGain();
    nodes.push(gain as unknown as TrackedNode);
    const createPan = (ctx as unknown as { createStereoPanner?: () => unknown }).createStereoPanner;
    if (typeof createPan === 'function') {
      const pan = createPan.call(ctx) as { pan?: MusicParamLike; connect?: (dest: unknown) => unknown };
      if (pan && pan.connect) {
        pan.connect(this.destination);
        gain.connect(pan);
        if (pan.pan) callIfFunction(pan.pan, 'setValueAtTime', 0, at);
        nodes.push(pan as unknown as TrackedNode);
      } else {
        gain.connect(this.destination);
      }
    } else {
      gain.connect(this.destination);
    }

    const p = gain.gain;
    const safeLevel = Math.max(0.0001, level);
    const attack = Math.min(0.35, duration * 0.25);
    const release = Math.min(0.6, duration * 0.4);
    callIfFunction(p, 'cancelScheduledValues', at);
    callIfFunction(p, 'setValueAtTime', 0.0001, at);
    callIfFunction(p, 'linearRampToValueAtTime', safeLevel, at + attack);
    callIfFunction(p, 'setValueAtTime', safeLevel, at + Math.max(attack, duration - release));
    callIfFunction(p, 'linearRampToValueAtTime', 0.0001, at + duration);
    callIfFunction(p, 'setValueAtTime', 0, end);

    const stopAt = end + 0.02;
    switch (event.kind) {
      case 'birds':
        this.addChirp(gain, nodes, at, duration, level);
        break;
      case 'seagulls':
        this.addOsc(gain, nodes, 'triangle', 1600, at, stopAt, 1050, 900);
        break;
      case 'factoryWhistle':
        this.addOsc(gain, nodes, 'triangle', 392, at, stopAt, 392, 1050);
        this.addOsc(gain, nodes, 'sine', 587, at, stopAt, 587, 1050);
        break;
      case 'trainHorn':
        this.addOsc(gain, nodes, 'triangle', 233, at, stopAt, 233, 700);
        this.addOsc(gain, nodes, 'sawtooth', 311, at, stopAt, 311, 700, 0.35);
        break;
      case 'shipHorn':
        this.addOsc(gain, nodes, 'sine', 98, at, stopAt, 98, 460);
        this.addOsc(gain, nodes, 'triangle', 147, at, stopAt, 147, 460, 0.55);
        break;
      case 'steamPuff':
        if (!this.addNoise(gain, nodes, 'bandpass', 1600, 0.8, at, stopAt, duration)) {
          this.addOsc(gain, nodes, 'triangle', 180, at, stopAt, 140, 500);
        }
        break;
      case 'hillWind':
        if (!this.addNoise(gain, nodes, 'lowpass', 420, 0.5, at, stopAt, duration)) {
          this.addOsc(gain, nodes, 'sine', 130, at, stopAt, 110, 360);
        }
        break;
      default:
        return null;
    }
    return { start: at, end, nodes };
  }

  private addChirp(
    gain: MusicGainLike,
    nodes: TrackedNode[],
    at: number,
    duration: number,
    level: number,
  ): void {
    const osc = this.ctx.createOscillator();
    nodes.push(osc as unknown as TrackedNode);
    osc.type = 'triangle';
    const f = osc.frequency;
    callIfFunction(f, 'setValueAtTime', 2100, at);
    callIfFunction(f, 'linearRampToValueAtTime', 2700, at + 0.12);
    callIfFunction(f, 'linearRampToValueAtTime', 2250, at + 0.3);
    callIfFunction(f, 'setValueAtTime', 2100, at + 0.46);
    callIfFunction(f, 'linearRampToValueAtTime', 2600, at + 0.68);
    callIfFunction(f, 'linearRampToValueAtTime', 2300, at + Math.min(duration, 1.0));
    osc.connect(gain);
    osc.start(at);
    osc.stop(at + Math.max(0.6, duration) + 0.02);
    // Two soft chirp swells on the shared gain.
    const p = gain.gain;
    const first = Math.max(0.0001, Math.min(0.05, level));
    const second = Math.max(0.0001, Math.min(0.05, level * 0.8));
    callIfFunction(p, 'setValueAtTime', 0.0001, at);
    callIfFunction(p, 'linearRampToValueAtTime', first, at + 0.05);
    callIfFunction(p, 'linearRampToValueAtTime', 0.0001, at + 0.34);
    callIfFunction(p, 'linearRampToValueAtTime', second, at + 0.5);
    callIfFunction(p, 'linearRampToValueAtTime', 0.0001, at + Math.min(duration, 1.0));
  }

  private addOsc(
    gain: MusicGainLike,
    nodes: TrackedNode[],
    type: OscillatorType,
    frequency: number,
    startAt: number,
    stopAt: number,
    endFrequency?: number,
    filterHz?: number,
    mix = 1,
  ): void {
    const osc = this.ctx.createOscillator();
    nodes.push(osc as unknown as TrackedNode);
    osc.type = type;
    const mixGain = this.ctx.createGain();
    nodes.push(mixGain as unknown as TrackedNode);
    callIfFunction(mixGain.gain, 'setValueAtTime', mix, startAt);
    osc.frequency.value = frequency;
    callIfFunction(osc.frequency, 'setValueAtTime', frequency, startAt);
    if (typeof endFrequency === 'number' && endFrequency !== frequency) {
      callIfFunction(
        osc.frequency,
        'linearRampToValueAtTime',
        endFrequency,
        startAt + Math.max(0.2, stopAt - startAt - 0.1),
      );
    }
    if (typeof filterHz === 'number') {
      const filter = this.ctx.createBiquadFilter();
      nodes.push(filter as unknown as TrackedNode);
      filter.type = 'lowpass';
      filter.frequency.value = filterHz;
      callIfFunction(filter.frequency, 'setValueAtTime', filterHz, startAt);
      filter.Q.value = 0.6;
      osc.connect(filter);
      filter.connect(mixGain);
    } else {
      osc.connect(mixGain);
    }
    mixGain.connect(gain);
    osc.start(startAt);
    osc.stop(stopAt);
  }

  private addNoise(
    gain: MusicGainLike,
    nodes: TrackedNode[],
    filterType: BiquadFilterType,
    frequency: number,
    q: number,
    startAt: number,
    stopAt: number,
    _duration: number,
  ): boolean {
    if (this.noise === null || this.noise === undefined) return false;
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    nodes.push(source as unknown as TrackedNode);
    source.buffer = this.noise;
    source.loop = false;
    const filter = ctx.createBiquadFilter();
    nodes.push(filter as unknown as TrackedNode);
    filter.type = filterType;
    filter.frequency.value = frequency;
    callIfFunction(filter.frequency, 'setValueAtTime', frequency, startAt);
    filter.Q.value = q;
    callIfFunction(filter.Q, 'setValueAtTime', q, startAt);
    source.connect(filter);
    filter.connect(gain);
    source.start(startAt, 0);
    source.stop(stopAt);
    return true;
  }
}
