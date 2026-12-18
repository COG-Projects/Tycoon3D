import { describe, expect, test } from 'bun:test';
import {
  AMBIENCE_CUES,
  AMBIENCE_FADE_SECONDS,
  AMBIENCE_GATE_FADE_SECONDS,
  AMBIENCE_STOP_FADE_SECONDS,
  AmbienceCues,
  INDUSTRY_ACTIVITY_UNITS,
  INDUSTRY_RANGE_TILES,
  NIGHT_LEVELS,
  TOWN_RANGE_TILES,
  WATER_SCAN_RADIUS,
  dayPhaseAt,
  readAmbience,
  type AmbienceCueId,
  type AmbienceEvent,
  type AmbienceWorld,
} from '../../src/audio/ambienceCues';
import type {
  MusicContextLike,
  MusicFilterLike,
  MusicGainLike,
  MusicOscLike,
  MusicPannerLike,
  MusicParamLike,
  MusicSourceLike,
} from '../../src/audio/musicLayers';
import { Simulation } from '../../src/sim/simulation';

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
    // Cancelling removes every ramp event at or after the cancel time, like a
    // real AudioParam schedule.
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

interface NodeLike {
  destinations: unknown[];
}

class FakeGain implements MusicGainLike, NodeLike {
  gain = new FakeParam();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class FakeOsc implements MusicOscLike, NodeLike {
  type: OscillatorType = 'sine';
  frequency = new FakeParam();
  detune = new FakeParam();
  destinations: unknown[] = [];
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  start(when: number): void {
    this.startedAt = when;
  }
  stop(when: number): void {
    this.stoppedAt = when;
  }
}

class FakeFilter implements MusicFilterLike, NodeLike {
  type: BiquadFilterType = 'lowpass';
  frequency = new FakeParam();
  Q = new FakeParam();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class FakePanner implements MusicPannerLike, NodeLike {
  pan = new FakeParam();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class FakeSource implements MusicSourceLike, NodeLike {
  buffer: unknown = null;
  loop = false;
  destinations: unknown[] = [];
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  offset: number | undefined = undefined;
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  start(when: number, offset?: number): void {
    this.startedAt = when;
    this.offset = offset;
  }
  stop(when: number): void {
    this.stoppedAt = when;
  }
}

class FakeContext implements MusicContextLike {
  currentTime = 0;
  sampleRate = 48000;
  gains: FakeGain[] = [];
  oscs: FakeOsc[] = [];
  filters: FakeFilter[] = [];
  panners: FakePanner[] = [];
  sources: FakeSource[] = [];

  createGain(): MusicGainLike {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createOscillator(): MusicOscLike {
    const o = new FakeOsc();
    this.oscs.push(o);
    return o;
  }
  createBiquadFilter(): MusicFilterLike {
    const f = new FakeFilter();
    this.filters.push(f);
    return f;
  }
  createStereoPanner(): MusicPannerLike {
    const p = new FakePanner();
    this.panners.push(p);
    return p;
  }
  createBufferSource(): MusicSourceLike {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
}

// --- Helpers ----------------------------------------------------------------

function reaches(node: unknown, target: unknown): boolean {
  const stack: unknown[] = [node];
  const seen = new Set<unknown>();
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === target) return true;
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
    seen.add(cur);
    const dests = (cur as Partial<NodeLike>).destinations;
    if (Array.isArray(dests)) stack.push(...dests);
  }
  return false;
}

type FadeEvent = Extract<AmbienceEvent, { type: 'fade' }>;
type GateEvent = Extract<AmbienceEvent, { type: 'gate' }>;

const fadeEvents = (events: AmbienceEvent[]): FadeEvent[] =>
  events.filter((e): e is FadeEvent => e.type === 'fade');
const gateEvents = (events: AmbienceEvent[]): GateEvent[] =>
  events.filter((e): e is GateEvent => e.type === 'gate');
const fadesFor = (events: AmbienceEvent[], cue: AmbienceCueId): FadeEvent[] =>
  fadeEvents(events).filter((e) => e.cue === cue);

// Cue gains of the latest run: the newest four gains wired into the gate, in
// AMBIENCE_CUES order (start creates them in that order).
function stageGains(ctx: FakeContext, gate: FakeGain): FakeGain[] {
  const wired = ctx.gains.filter((g) => g !== gate && g.destinations.includes(gate));
  return wired.slice(-AMBIENCE_CUES.length);
}

function makeController(options: { muted?: boolean; hidden?: boolean; noise?: unknown } = {}) {
  const ctx = new FakeContext();
  const events: AmbienceEvent[] = [];
  const controller = new AmbienceCues({
    ctx,
    destination: 'ambience-bus',
    noise: 'noise' in options ? options.noise : 'noise-buffer',
    muted: options.muted,
    hidden: options.hidden,
    onEvent: (event) => events.push(event),
  });
  const gate = ctx.gains[0] as FakeGain;
  return { ctx, controller, events, gate };
}

type World = {
  mapSize: number;
  heights: number[];
  tickInDay: number;
  industries: AmbienceWorld['industries'];
  towns: AmbienceWorld['towns'];
  truck: { tile: { x: number; y: number } } | null;
};

function baseWorld(size: number, truck: { x: number; y: number } | null = { x: 8, y: 8 }): World {
  return {
    mapSize: size,
    heights: new Array<number>(size * size).fill(1),
    tickInDay: 10,
    industries: [],
    towns: [],
    truck: truck ? { tile: { x: truck.x, y: truck.y } } : null,
  };
}

function setWater(world: World, x: number, y: number): void {
  world.heights[y * world.mapSize + x] = 0;
}

function makeTown(id: number, kind: string, x: number, y: number) {
  const names: Record<string, string> = { city: 'City', town: 'Town', village: 'Village' };
  return { id, name: names[kind] ?? kind, kind, tile: { x, y } };
}

function makeIndustry(id: number, tiles: Array<{ x: number; y: number }>, stock = 0, inputStock = 0) {
  return { id, typeId: 'farm', tiles, stock, inputStock };
}

// Cue gains and the gate must only move with smooth linear ramps: every ramp
// starts with a set at its start time, lasts one of the fixed fade times, and
// ends with a pin set at the target value. Nothing steps.
function assertSmoothCueGains(gains: FakeGain[]): void {
  const maxFade = Math.max(AMBIENCE_FADE_SECONDS, AMBIENCE_GATE_FADE_SECONDS);
  const minFade = AMBIENCE_STOP_FADE_SECONDS;
  for (const g of gains) {
    const ev = g.gain.events.filter((e) => e.kind === 'set' || e.kind === 'linear');
    if (ev.length === 0) continue;
    expect(ev[0].kind).toBe('set');
    expect(ev[0].value).toBe(0);
    let prevTime = ev[0].time;
    let lastLinearValue: number | null = null;
    let lastLinearTime = -Infinity;
    for (let i = 1; i < ev.length; i++) {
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
        // Pin right after a ramp: holds the value the ramp reached.
        expect(e.value).toBeCloseTo(lastLinearValue, 9);
      }
      prevTime = e.time;
    }
  }
}

// --- Pure state reader ------------------------------------------------------

describe('AUD-011 ambience state reader', () => {
  test('follows time of day through night, dawn, day and dusk with smooth values', () => {
    const world = baseWorld(16);
    const expectedPhases = [
      'night', 'night', 'night', 'night', 'night',
      'dawn', 'dawn',
      'day', 'day', 'day', 'day', 'day', 'day', 'day', 'day',
      'dusk', 'dusk',
      'night', 'night', 'night',
    ] as const;
    expect(expectedPhases.length).toBe(20);
    for (let tick = 0; tick < 20; tick++) {
      world.tickInDay = tick;
      const state = readAmbience(world);
      expect(state.phase).toBe(expectedPhases[tick]);
      expect(state.levels.night).toBe(NIGHT_LEVELS[expectedPhases[tick]]);
      expect(state.levels.night).toBeGreaterThanOrEqual(0);
      expect(state.levels.night).toBeLessThanOrEqual(1);
      expect(dayPhaseAt(tick)).toBe(expectedPhases[tick]);
      // No towns, industries or water in this world: the other cues are off.
      expect(state.levels.town).toBe(0);
      expect(state.levels.industry).toBe(0);
      expect(state.levels.water).toBe(0);
      expect(state.nearestTown).toBeNull();
      expect(state.nearestIndustry).toBeNull();
      expect(state.waterDistance).toBeNull();
    }
    expect(NIGHT_LEVELS).toEqual({ night: 1, dawn: 0.5, day: 0, dusk: 0.5 });
    // The tick wraps around the day both ways.
    expect(dayPhaseAt(20)).toBe('night');
    expect(dayPhaseAt(25)).toBe('dawn');
    expect(dayPhaseAt(-1)).toBe('night');
    expect(dayPhaseAt(-15)).toBe('dawn');
  });

  test('follows the nearest town, scaled by distance and town size', () => {
    // City right next to the truck, village far away: nearest is the city.
    const world = baseWorld(16, { x: 12, y: 12 });
    world.towns = [makeTown(1, 'village', 2, 2), makeTown(2, 'city', 13, 13)];
    let state = readAmbience(world);
    expect(state.nearestTown).toEqual({ id: 2, name: 'City', kind: 'city', distance: 1 });
    expect(state.levels.town).toBeCloseTo(1 - 1 / TOWN_RANGE_TILES, 9);
    expect(state.levels.town).toBeGreaterThan(0.95);

    // Move next to the village: the village is now nearest and softer.
    world.truck = { tile: { x: 1, y: 1 } };
    state = readAmbience(world);
    expect(state.nearestTown).toEqual({ id: 1, name: 'Village', kind: 'village', distance: 1 });
    expect(state.levels.town).toBeCloseTo((1 - 1 / TOWN_RANGE_TILES) * 0.6, 9);

    // Same distance, different town kind: village < town < city.
    const levels: number[] = [];
    for (const kind of ['village', 'town', 'city']) {
      const w = baseWorld(32, { x: 16, y: 16 });
      w.towns = [makeTown(1, kind, 18, 16)];
      const s = readAmbience(w);
      expect(s.nearestTown?.distance).toBe(2);
      levels.push(s.levels.town);
    }
    expect(levels[0]).toBeCloseTo((1 - 2 / TOWN_RANGE_TILES) * 0.6, 9);
    expect(levels[1]).toBeCloseTo((1 - 2 / TOWN_RANGE_TILES) * 0.8, 9);
    expect(levels[2]).toBeCloseTo(1 - 2 / TOWN_RANGE_TILES, 9);
    expect(levels[0]).toBeLessThan(levels[1]);
    expect(levels[1]).toBeLessThan(levels[2]);

    // Out of range: the town is still the nearest one, but silent.
    const far = baseWorld(64, { x: 50, y: 50 });
    far.towns = [makeTown(1, 'city', 2, 2)];
    state = readAmbience(far);
    expect(state.nearestTown?.distance).toBe(48);
    expect(state.levels.town).toBe(0);

    // No towns: no town cue.
    const empty = baseWorld(16);
    state = readAmbience(empty);
    expect(state.nearestTown).toBeNull();
    expect(state.levels.town).toBe(0);

    // No truck: the map center is the listening tile.
    const center = baseWorld(16, null);
    center.towns = [makeTown(1, 'city', 8, 8)];
    state = readAmbience(center);
    expect(state.focus).toEqual({ x: 8, y: 8 });
    expect(state.nearestTown?.distance).toBe(0);
    expect(state.levels.town).toBe(1);
  });

  test('follows industry activity and the water edge around the listening tile', () => {
    // Industry activity: 0 stock is silent, stock + input stock fills up to 1.
    const world = baseWorld(32, { x: 10, y: 10 });
    world.industries = [makeIndustry(7, [{ x: 10, y: 10 }], 0, 0)];
    let state = readAmbience(world);
    expect(state.nearestIndustry).toEqual({ id: 7, typeId: 'farm', distance: 0, activity: 0 });
    expect(state.levels.industry).toBe(0);

    world.industries = [makeIndustry(7, [{ x: 10, y: 10 }], INDUSTRY_ACTIVITY_UNITS / 2, 0)];
    state = readAmbience(world);
    expect(state.nearestIndustry?.activity).toBeCloseTo(0.5, 9);
    expect(state.levels.industry).toBeCloseTo(0.5, 9);

    world.industries = [makeIndustry(7, [{ x: 10, y: 10 }], 4, 6)];
    state = readAmbience(world);
    expect(state.nearestIndustry?.activity).toBe(1);
    expect(state.levels.industry).toBe(1);

    world.industries = [makeIndustry(7, [{ x: 10, y: 10 }], 0, 3)];
    state = readAmbience(world);
    expect(state.nearestIndustry?.activity).toBeCloseTo(0.3, 9);
    expect(state.levels.industry).toBeCloseTo(0.3, 9);

    // Busy industry a few tiles away: quieter with distance, nearest tile counts.
    const near = baseWorld(32, { x: 20, y: 21 });
    near.industries = [makeIndustry(8, [{ x: 20, y: 20 }, { x: 20, y: 21 }], 20, 0)];
    state = readAmbience(near);
    expect(state.nearestIndustry?.distance).toBe(0);
    expect(state.levels.industry).toBe(1);

    const mid = baseWorld(32, { x: 14, y: 14 });
    mid.industries = [makeIndustry(9, [{ x: 10, y: 10 }], 10, 0)];
    state = readAmbience(mid);
    expect(state.nearestIndustry?.distance).toBe(4);
    expect(state.levels.industry).toBeCloseTo(1 - 4 / INDUSTRY_RANGE_TILES, 9);

    // Out of range: still nearest, but silent.
    const far = baseWorld(64, { x: 50, y: 50 });
    far.industries = [makeIndustry(9, [{ x: 2, y: 2 }], 10, 0)];
    state = readAmbience(far);
    expect(state.nearestIndustry?.distance).toBe(48);
    expect(state.levels.industry).toBe(0);

    // Water edge: no water is silent; closer water is louder; tile itself is 1.
    const land = baseWorld(16, { x: 8, y: 8 });
    state = readAmbience(land);
    expect(state.waterDistance).toBeNull();
    expect(state.levels.water).toBe(0);

    const shore = baseWorld(16, { x: 8, y: 8 });
    setWater(shore, 8, 13); // distance 5: the outer edge of the scan
    state = readAmbience(shore);
    expect(state.waterDistance).toBe(WATER_SCAN_RADIUS);
    expect(state.levels.water).toBeCloseTo(1 - WATER_SCAN_RADIUS / (WATER_SCAN_RADIUS + 1), 9);

    setWater(shore, 8, 9); // distance 1: next to water
    state = readAmbience(shore);
    expect(state.waterDistance).toBe(1);
    expect(state.levels.water).toBeCloseTo(1 - 1 / (WATER_SCAN_RADIUS + 1), 9);
    expect(state.levels.water).toBeGreaterThan(0.8);

    setWater(shore, 8, 8); // standing on water
    state = readAmbience(shore);
    expect(state.waterDistance).toBe(0);
    expect(state.levels.water).toBe(1);

    // Water just outside the scan radius is not heard.
    const dry = baseWorld(16, { x: 8, y: 8 });
    setWater(dry, 8, 14); // distance 6
    state = readAmbience(dry);
    expect(state.waterDistance).toBeNull();
    expect(state.levels.water).toBe(0);

    // Map corners: the scan never wraps or throws.
    const corner = baseWorld(16, { x: 0, y: 0 });
    setWater(corner, 1, 0);
    state = readAmbience(corner);
    expect(state.waterDistance).toBe(1);
    expect(state.levels.water).toBeCloseTo(1 - 1 / (WATER_SCAN_RADIUS + 1), 9);

    // The reader never writes to the world.
    const frozen = baseWorld(32, { x: 10, y: 10 });
    frozen.towns = [makeTown(1, 'city', 12, 10)];
    frozen.industries = [makeIndustry(2, [{ x: 10, y: 12 }], 5, 0)];
    setWater(frozen, 9, 10);
    const before = JSON.stringify(frozen);
    const read = readAmbience(frozen);
    expect(read.levels.town).toBeGreaterThan(0);
    expect(read.levels.industry).toBeGreaterThan(0);
    expect(read.levels.water).toBeGreaterThan(0);
    expect(JSON.stringify(frozen)).toBe(before);
  });
});

// --- Cue controller ---------------------------------------------------------

function fullWorld(): World {
  const world = baseWorld(64, { x: 10, y: 10 });
  world.tickInDay = 0; // night: night level 1
  world.towns = [makeTown(1, 'city', 10, 10)]; // town level 1
  world.industries = [makeIndustry(1, [{ x: 10, y: 10 }], 10, 0)]; // industry level 1
  setWater(world, 10, 11); // water distance 1 -> 5/6
  return world;
}

function quietWorld(): World {
  // Day time, far from every town, industry and water edge.
  return baseWorld(64, { x: 50, y: 50 });
}

function townWorld(): World {
  const world = baseWorld(32, { x: 5, y: 5 });
  world.towns = [makeTown(1, 'city', 5, 5)];
  return world;
}

function waterWorld(): World {
  const world = baseWorld(32, { x: 10, y: 10 });
  setWater(world, 10, 11);
  return world;
}

const sortedLevels = (levels: Record<string, number>): Record<string, number> => ({
  night: levels.night,
  town: levels.town,
  industry: levels.industry,
  water: levels.water,
});

describe('AUD-011 ambience cue controller', () => {
  test('builds four looping beds behind one gate, fades cues in on, fades them out on off, and clamps levels', () => {
    const { ctx, controller, events, gate } = makeController();
    expect(ctx.gains[0]).toBe(gate);
    expect(gate.destinations).toEqual(['ambience-bus']);
    expect(gate.gain.value).toBe(0);
    expect(controller.isRunning()).toBe(false);
    expect(controller.isAudible()).toBe(false);
    expect(controller.getState()).toBeNull();
    expect(controller.getTargets()).toEqual({ night: 0, town: 0, industry: 0, water: 0 });
    expect(controller.getLevels()).toEqual({ night: 0, town: 0, industry: 0, water: 0 });

    // Start at 0: fresh cue stage wired into the gate, gate fades open.
    controller.start(0);
    expect(controller.isRunning()).toBe(true);
    expect(controller.isAudible()).toBe(true);
    expect(controller.getGateTarget()).toBe(1);
    const stage = stageGains(ctx, gate);
    expect(stage).toHaveLength(4);
    for (const g of stage) {
      expect(g.destinations).toEqual([gate]);
      expect(g.gain.value).toBe(0);
    }
    const startGate = gateEvents(events);
    expect(startGate).toHaveLength(1);
    expect(startGate[0]).toMatchObject({
      from: 0,
      target: 1,
      time: 0,
      endTime: AMBIENCE_GATE_FADE_SECONDS,
      audible: true,
      reason: 'start',
    });
    const gateParam = gate.gain as FakeParam;
    expect(gateParam.events.filter((e) => e.kind === 'set' || e.kind === 'linear')).toEqual([
      { kind: 'set', value: 0, time: 0 },
      { kind: 'linear', value: 1, time: AMBIENCE_GATE_FADE_SECONDS },
      { kind: 'set', value: 1, time: AMBIENCE_GATE_FADE_SECONDS + 0.001 },
    ]);
    // Four beds: three noise sources (night, town, water) and two mid oscillators.
    expect(ctx.sources).toHaveLength(3);
    expect(ctx.oscs).toHaveLength(2);
    const [nightGain, townGain, industryGain, waterGain] = stage;
    for (const src of ctx.sources) {
      expect(src.startedAt).toBe(0);
      expect(src.buffer).toBe('noise-buffer');
      expect(src.loop).toBe(true);
      expect(reaches(src, gate)).toBe(true);
      expect(src.stoppedAt).toBeNull();
    }
    expect(reaches(ctx.sources[0], nightGain)).toBe(true);
    expect(reaches(ctx.sources[1], townGain)).toBe(true);
    expect(reaches(ctx.sources[2], waterGain)).toBe(true);
    expect(reaches(ctx.sources[0], townGain)).toBe(false);
    for (const osc of ctx.oscs) {
      expect(osc.startedAt).toBe(0);
      expect(reaches(osc, industryGain)).toBe(true);
      expect(reaches(osc, gate)).toBe(true);
      expect(osc.stoppedAt).toBeNull();
    }
    // A second start while running is ignored.
    controller.start(1);
    expect(ctx.gains.length).toBe(10); // gate + 4 cue gains + 5 bed gains (town has two layers)
    expect(ctx.sources).toHaveLength(3);

    // Nothing sounds before the first update.
    expect(controller.getLevels(0)).toEqual({ night: 0, town: 0, industry: 0, water: 0 });

    // Update with every cue active at 0: each cue fades in from silence.
    const active = controller.update(fullWorld(), 0);
    expect(active.phase).toBe('night');
    expect(active.levels).toEqual({ night: 1, town: 1, industry: 1, water: 5 / 6 });
    expect(controller.getState()).toEqual(active);
    expect(sortedLevels(controller.getTargets())).toEqual(active.levels);
    expect(fadeEvents(events)).toHaveLength(4);
    for (const cue of AMBIENCE_CUES) {
      const fades = fadesFor(events, cue);
      expect(fades).toHaveLength(1);
      expect(fades[0]).toMatchObject({
        from: 0,
        to: active.levels[cue],
        time: 0,
        endTime: AMBIENCE_FADE_SECONDS,
      });
    }
    // Levels follow the linear fade: zero at the start, half-way mid-fade, full at the end.
    const mid = AMBIENCE_FADE_SECONDS / 2;
    expect(controller.getLevels(0)).toEqual({ night: 0, town: 0, industry: 0, water: 0 });
    expect(controller.getLevels(mid).night).toBeCloseTo(0.5, 9);
    expect(controller.getLevels(mid).town).toBeCloseTo(0.5, 9);
    expect(controller.getLevels(mid).industry).toBeCloseTo(0.5, 9);
    expect(controller.getLevels(mid).water).toBeCloseTo(5 / 12, 9);
    expect(sortedLevels(controller.getLevels(AMBIENCE_FADE_SECONDS))).toEqual(active.levels);
    // The night gain param carries the ramp with a pin at the target.
    expect((nightGain.gain as FakeParam).events.filter((e) => e.kind === 'set' || e.kind === 'linear')).toEqual([
      { kind: 'set', value: 0, time: 0 },
      { kind: 'linear', value: 1, time: AMBIENCE_FADE_SECONDS },
      { kind: 'set', value: 1, time: AMBIENCE_FADE_SECONDS + 0.001 },
    ]);

    // The same state again schedules nothing new.
    controller.update(fullWorld(), 0.5);
    expect(fadeEvents(events)).toHaveLength(4);
    expect((nightGain.gain as FakeParam).events.length).toBe(4); // cancel + set + linear + pin

    // Day time, far from everything: all four cues fade out from their levels.
    const off = controller.update(quietWorld(), 3.0);
    expect(off.levels).toEqual({ night: 0, town: 0, industry: 0, water: 0 });
    expect(fadeEvents(events)).toHaveLength(8);
    for (const cue of AMBIENCE_CUES) {
      const fades = fadesFor(events, cue);
      expect(fades).toHaveLength(2);
      expect(fades[1]).toMatchObject({
        from: active.levels[cue],
        to: 0,
        time: 3.0,
        endTime: 3.0 + AMBIENCE_FADE_SECONDS,
      });
    }
    expect(controller.getTargets()).toEqual({ night: 0, town: 0, industry: 0, water: 0 });
    expect(controller.getLevels(3.0).night).toBeCloseTo(1, 9);
    expect(controller.getLevels(3.0).water).toBeCloseTo(5 / 6, 9);
    expect(controller.getLevels(3.0 + mid).night).toBeCloseTo(0.5, 9);
    expect(controller.getLevels(3.0 + mid).water).toBeCloseTo(5 / 12, 9);
    expect(controller.getLevels(3.0 + AMBIENCE_FADE_SECONDS).night).toBe(0);
    expect(controller.getLevels(3.0 + AMBIENCE_FADE_SECONDS).water).toBe(0);

    // Levels are always clamped to 0..1.
    controller.setTargets({ night: 2, town: -1, industry: Infinity, water: NaN }, 5.0);
    expect(controller.getTargets()).toEqual({ night: 1, town: 0, industry: 1, water: 0 });

    // No cue fade ever steps, and the gate only fades.
    assertSmoothCueGains([...stage, gate]);
  });

  test('crossfades town into water and back over the same fade, even when retargeted mid-fade', () => {
    const { ctx, controller, events, gate } = makeController();
    controller.start(0);
    const town = controller.update(townWorld(), 0);
    expect(town.levels).toEqual({ night: 0, town: 1, industry: 0, water: 0 });
    expect(fadesFor(events, 'town')).toHaveLength(1);
    expect(fadesFor(events, 'town')[0]).toMatchObject({
      from: 0,
      to: 1,
      time: 0,
      endTime: AMBIENCE_FADE_SECONDS,
    });
    expect(controller.getLevels(2.0).town).toBe(1);
    expect(controller.getLevels(2.0).water).toBe(0);

    // Move to the water edge away from town at t = 2: town fades out while water fades in.
    const water = controller.update(waterWorld(), 2.0);
    expect(water.levels).toEqual({ night: 0, town: 0, industry: 0, water: 5 / 6 });
    const townOut = fadesFor(events, 'town').at(-1);
    const waterIn = fadesFor(events, 'water').at(-1);
    expect(townOut).toMatchObject({ from: 1, to: 0, time: 2.0, endTime: 2.0 + AMBIENCE_FADE_SECONDS });
    expect(waterIn).toMatchObject({ from: 0, to: 5 / 6, time: 2.0, endTime: 2.0 + AMBIENCE_FADE_SECONDS });
    expect(townOut?.endTime).toBe(waterIn?.endTime as number);
    const mid = AMBIENCE_FADE_SECONDS / 2;
    expect(controller.getLevels(2.0 + mid).town).toBeCloseTo(0.5, 9);
    expect(controller.getLevels(2.0 + mid).water).toBeCloseTo(5 / 12, 9);
    expect(controller.getLevels(2.0 + AMBIENCE_FADE_SECONDS).town).toBe(0);
    expect(controller.getLevels(2.0 + AMBIENCE_FADE_SECONDS).water).toBeCloseTo(5 / 6, 9);
    // The gate stays open through the crossfade.
    expect(gateEvents(events)).toHaveLength(1);
    expect(controller.isAudible()).toBe(true);

    // Back to town at t = 5: water fades out while town fades in.
    controller.update(townWorld(), 5.0);
    expect(fadesFor(events, 'town').at(-1)).toMatchObject({
      from: 0,
      to: 1,
      time: 5.0,
      endTime: 5.0 + AMBIENCE_FADE_SECONDS,
    });
    expect(fadesFor(events, 'water').at(-1)).toMatchObject({
      from: 5 / 6,
      to: 0,
      time: 5.0,
      endTime: 5.0 + AMBIENCE_FADE_SECONDS,
    });
    expect(controller.getLevels(5.0 + mid).town).toBeCloseTo(0.5, 9);
    expect(controller.getLevels(5.0 + mid).water).toBeCloseTo(5 / 12, 9);

    // Retarget mid-fade at t = 5.8: the new fades start from the current levels,
    // not from the old endpoints, so there is no jump.
    controller.update(waterWorld(), 5.8);
    const retargetTown = fadesFor(events, 'town').at(-1);
    const retargetWater = fadesFor(events, 'water').at(-1);
    expect(retargetTown).toMatchObject({ time: 5.8, to: 0, endTime: 5.8 + AMBIENCE_FADE_SECONDS });
    expect(retargetWater).toMatchObject({ time: 5.8, to: 5 / 6, endTime: 5.8 + AMBIENCE_FADE_SECONDS });
    expect(retargetTown?.from).toBeCloseTo(0.5, 9);
    expect(retargetWater?.from).toBeCloseTo(5 / 12, 9);
    expect(controller.getLevels(5.8).town).toBeCloseTo(0.5, 9);
    expect(controller.getLevels(5.8).water).toBeCloseTo(5 / 12, 9);
    expect(controller.getLevels(5.8 + AMBIENCE_FADE_SECONDS).town).toBe(0);
    expect(controller.getLevels(5.8 + AMBIENCE_FADE_SECONDS).water).toBeCloseTo(5 / 6, 9);

    // No cue gain ever steps.
    assertSmoothCueGains([...stageGains(ctx, gate), gate]);
  });
});

describe('AUD-011 ambience mute, hidden tab, stop and live sim', () => {
  test('mute and hidden tab fade the gate out and in smoothly without touching cue levels', () => {
    const { ctx, controller, events, gate } = makeController();
    controller.start(0);
    controller.update(townWorld(), 0);
    expect(gateEvents(events)).toHaveLength(1);
    const gateParam = gate.gain as FakeParam;
    const gateLine = () => gateParam.events.filter((e) => e.kind === 'set' || e.kind === 'linear');
    expect(gateLine()).toHaveLength(3); // start fade: set, linear, pin

    // Mute at 1.0: the gate fades from 1 to 0 over the gate fade time.
    ctx.currentTime = 1.0;
    controller.setMuted(true);
    expect(controller.isMuted()).toBe(true);
    expect(controller.isAudible()).toBe(false);
    expect(controller.getGateTarget()).toBe(0);
    expect(gateEvents(events)).toHaveLength(2);
    expect(gateEvents(events).at(-1)).toMatchObject({
      from: 1,
      target: 0,
      time: 1.0,
      endTime: 1.0 + AMBIENCE_GATE_FADE_SECONDS,
      audible: false,
      reason: 'mute',
    });
    expect(gateLine().slice(-3)).toEqual([
      { kind: 'set', value: 1, time: 1.0 },
      { kind: 'linear', value: 0, time: 1.0 + AMBIENCE_GATE_FADE_SECONDS },
      { kind: 'set', value: 0, time: 1.0 + AMBIENCE_GATE_FADE_SECONDS + 0.001 },
    ]);
    // Repeating the same mute does nothing.
    controller.setMuted(true);
    expect(gateEvents(events)).toHaveLength(2);
    expect(gateLine()).toHaveLength(6);

    // While muted, the sim keeps driving cues behind the closed gate.
    ctx.currentTime = 1.2;
    const water = controller.update(waterWorld(), 1.2);
    expect(water.levels.water).toBeGreaterThan(0);
    expect(gateEvents(events)).toHaveLength(2);
    expect(controller.getGateTarget()).toBe(0);
    expect(fadesFor(events, 'town').at(-1)).toMatchObject({ time: 1.2, to: 0 });
    expect(fadesFor(events, 'water').at(-1)).toMatchObject({ time: 1.2, to: 5 / 6 });
    // The town fade-in was still in progress at 1.2, so it fades out from there.
    expect(fadesFor(events, 'town').at(-1)?.from).toBeCloseTo(0.75, 9);
    expect(controller.getLevels(1.2).town).toBeCloseTo(0.75, 9);
    expect(controller.getLevels(1.2).water).toBe(0);

    // Unmute at 2.0: the gate fades open again.
    ctx.currentTime = 2.0;
    controller.setMuted(false);
    expect(controller.isAudible()).toBe(true);
    expect(controller.getGateTarget()).toBe(1);
    expect(gateEvents(events).at(-1)).toMatchObject({
      from: 0,
      target: 1,
      time: 2.0,
      endTime: 2.0 + AMBIENCE_GATE_FADE_SECONDS,
      audible: true,
      reason: 'unmute',
    });
    expect(gateLine().slice(-3)).toEqual([
      { kind: 'set', value: 0, time: 2.0 },
      { kind: 'linear', value: 1, time: 2.0 + AMBIENCE_GATE_FADE_SECONDS },
      { kind: 'set', value: 1, time: 2.0 + AMBIENCE_GATE_FADE_SECONDS + 0.001 },
    ]);

    // Hidden tab at 3.0: the gate fades closed.
    ctx.currentTime = 3.0;
    controller.setHidden(true);
    expect(controller.isHidden()).toBe(true);
    expect(controller.isAudible()).toBe(false);
    expect(controller.getGateTarget()).toBe(0);
    expect(gateEvents(events).at(-1)).toMatchObject({
      from: 1,
      target: 0,
      time: 3.0,
      endTime: 3.0 + AMBIENCE_GATE_FADE_SECONDS,
      audible: false,
      reason: 'hidden',
    });
    const lineAfterHide = gateLine().length;

    // Mute while hidden: still closed, the closing fade is not restarted.
    ctx.currentTime = 3.1;
    controller.setMuted(true);
    expect(controller.isAudible()).toBe(false);
    expect(controller.getGateTarget()).toBe(0);
    expect(gateEvents(events).at(-1)).toMatchObject({
      target: 0,
      time: 3.1,
      audible: false,
      reason: 'mute',
    });
    expect(gateLine()).toHaveLength(lineAfterHide);

    // Show the tab while still muted: still closed, no gate ramp.
    ctx.currentTime = 3.2;
    controller.setHidden(false);
    expect(controller.isAudible()).toBe(false);
    expect(controller.getGateTarget()).toBe(0);
    expect(gateEvents(events).at(-1)).toMatchObject({
      target: 0,
      time: 3.2,
      audible: false,
      reason: 'visible',
    });
    expect(gateLine()).toHaveLength(lineAfterHide);

    // Unmute at 3.3: now visible and unmuted, so the gate fades open.
    ctx.currentTime = 3.3;
    controller.setMuted(false);
    expect(controller.isAudible()).toBe(true);
    expect(controller.getGateTarget()).toBe(1);
    expect(gateEvents(events).at(-1)).toMatchObject({
      from: 0,
      target: 1,
      time: 3.3,
      endTime: 3.3 + AMBIENCE_GATE_FADE_SECONDS,
      audible: true,
      reason: 'unmute',
    });
    expect(gateLine().slice(-3)).toEqual([
      { kind: 'set', value: 0, time: 3.3 },
      { kind: 'linear', value: 1, time: 3.3 + AMBIENCE_GATE_FADE_SECONDS },
      { kind: 'set', value: 1, time: 3.3 + AMBIENCE_GATE_FADE_SECONDS + 0.001 },
    ]);
    controller.setHidden(false);
    expect(gateEvents(events).filter((e) => e.reason === 'visible')).toHaveLength(1);

    // Cue levels went on through mute and hidden: town faded out, water faded in.
    expect(controller.getLevels(2.0 + AMBIENCE_FADE_SECONDS).town).toBe(0);
    expect(controller.getLevels(2.0 + AMBIENCE_FADE_SECONDS).water).toBeCloseTo(5 / 6, 9);
    assertSmoothCueGains([gate]);

    // Start while muted: gate stays shut, cues fade in behind it, unmute opens.
    const muted = makeController({ muted: true });
    muted.controller.start(0);
    expect(muted.controller.isRunning()).toBe(true);
    expect(muted.controller.isAudible()).toBe(false);
    expect(muted.controller.getGateTarget()).toBe(0);
    expect(gateEvents(muted.events)).toHaveLength(1);
    expect(gateEvents(muted.events)[0]).toMatchObject({
      from: 0,
      target: 0,
      time: 0,
      endTime: 0,
      audible: false,
      reason: 'start',
    });
    expect((muted.gate.gain as FakeParam).events).toHaveLength(0);
    muted.controller.update(townWorld(), 0);
    expect(muted.controller.getLevels(AMBIENCE_FADE_SECONDS).town).toBe(1);
    muted.ctx.currentTime = 2.0;
    muted.controller.setMuted(false);
    expect(muted.controller.isAudible()).toBe(true);
    expect(gateEvents(muted.events).at(-1)).toMatchObject({
      from: 0,
      target: 1,
      time: 2.0,
      endTime: 2.0 + AMBIENCE_GATE_FADE_SECONDS,
      audible: true,
      reason: 'unmute',
    });

    // Start hidden: stays shut until the tab is shown; mute changes do not open it.
    const hidden = makeController({ hidden: true });
    hidden.controller.start(0);
    expect(hidden.controller.isAudible()).toBe(false);
    expect(hidden.controller.getGateTarget()).toBe(0);
    hidden.controller.setMuted(true);
    hidden.controller.setMuted(false);
    expect(hidden.controller.isAudible()).toBe(false);
    expect(hidden.controller.getGateTarget()).toBe(0);
    hidden.ctx.currentTime = 4.0;
    hidden.controller.setHidden(false);
    expect(hidden.controller.isAudible()).toBe(true);
    expect(hidden.controller.getGateTarget()).toBe(1);
    expect(gateEvents(hidden.events).at(-1)).toMatchObject({
      from: 0,
      target: 1,
      time: 4.0,
      endTime: 4.0 + AMBIENCE_GATE_FADE_SECONDS,
      audible: true,
      reason: 'visible',
    });
  });

  test('stop fades out and stops every source; a later start builds a fresh stage from silence', () => {
    const { ctx, controller, events, gate } = makeController();
    controller.start(0);
    controller.update(townWorld(), 0);
    ctx.currentTime = 5.0;
    const oldStage = stageGains(ctx, gate);
    const oldNoise = [...ctx.sources];
    const oldOscs = [...ctx.oscs];
    expect(oldStage).toHaveLength(4);
    expect(oldNoise).toHaveLength(3);
    expect(oldOscs).toHaveLength(2);
    expect(controller.getLevels(5.0).town).toBe(1);

    controller.stop();
    expect(controller.isRunning()).toBe(false);
    expect(controller.isAudible()).toBe(false);
    expect(controller.getGateTarget()).toBe(0);
    const stopEnd = 5.0 + AMBIENCE_STOP_FADE_SECONDS;
    expect(gateEvents(events).at(-1)).toMatchObject({
      from: 1,
      target: 0,
      time: 5.0,
      endTime: stopEnd,
      audible: false,
      reason: 'stop',
    });
    const gateLine = (gate.gain as FakeParam).events.filter(
      (e) => e.kind === 'set' || e.kind === 'linear',
    );
    expect(gateLine.slice(-3)).toEqual([
      { kind: 'set', value: 1, time: 5.0 },
      { kind: 'linear', value: 0, time: stopEnd },
      { kind: 'set', value: 0, time: stopEnd + 0.001 },
    ]);
    // The active town cue fades out over the stop fade too.
    const townLine = (oldStage[1].gain as FakeParam).events.filter(
      (e) => e.kind === 'set' || e.kind === 'linear',
    );
    expect(townLine.slice(-3)).toEqual([
      { kind: 'set', value: 1, time: 5.0 },
      { kind: 'linear', value: 0, time: stopEnd },
      { kind: 'set', value: 0, time: stopEnd + 0.001 },
    ]);
    // Every bed source stops at the end of that fade, after it started.
    for (const src of oldNoise) {
      expect(src.startedAt).toBe(0);
      expect(src.stoppedAt).toBeCloseTo(stopEnd, 9);
    }
    for (const osc of oldOscs) {
      expect(osc.startedAt).toBe(0);
      expect(osc.stoppedAt).toBeCloseTo(stopEnd, 9);
    }
    const oldParamCounts = oldStage.map((g) => g.gain.events.length);
    expect(controller.getLevels(stopEnd).town).toBe(0);
    controller.stop();
    const eventsAfterStop = events.length;

    // While stopped the world keeps being read, but nothing schedules or sounds.
    ctx.currentTime = 8.0;
    const state = controller.update(waterWorld(), 8.0);
    expect(state.levels.water).toBeCloseTo(5 / 6, 9);
    expect(controller.getTargets().water).toBeCloseTo(5 / 6, 9);
    expect(events.length).toBe(eventsAfterStop);
    expect(ctx.gains.length).toBe(10); // gate + 4 cue gains + 5 bed gains (town has two layers)
    expect(ctx.sources).toHaveLength(3);

    // Restart at 10 on a fresh stage: old gains and sources stay untouched,
    // the gate fades open and the stored water target fades in.
    const gainsBefore = ctx.gains.length;
    ctx.currentTime = 10.0;
    controller.start(10.0);
    expect(controller.isRunning()).toBe(true);
    expect(controller.isAudible()).toBe(true);
    expect(controller.getGateTarget()).toBe(1);
    expect(gateEvents(events).at(-1)).toMatchObject({
      from: 0,
      target: 1,
      time: 10.0,
      endTime: 10.0 + AMBIENCE_GATE_FADE_SECONDS,
      audible: true,
      reason: 'start',
    });
    const newStage = stageGains(ctx, gate);
    expect(newStage).toHaveLength(4);
    for (let i = 0; i < 4; i++) {
      expect(newStage[i]).not.toBe(oldStage[i]);
      // Any scheduled cue fade starts from silence at the new start time.
      const ev = (newStage[i].gain as FakeParam).events.filter(
        (e) => e.kind === 'set' || e.kind === 'linear',
      );
      if (ev.length > 0) expect(ev[0]).toEqual({ kind: 'set', value: 0, time: 10.0 });
      else expect(newStage[i].gain.value).toBe(0);
    }
    // New nodes never connect to an old cue gain.
    const oldSet = new Set<unknown>(oldStage);
    for (const g of ctx.gains.slice(gainsBefore)) {
      for (const dest of g.destinations) expect(oldSet.has(dest)).toBe(false);
    }
    expect(ctx.sources).toHaveLength(6);
    expect(ctx.oscs).toHaveLength(4);
    for (const src of ctx.sources.slice(3)) {
      expect(src.startedAt).toBe(10.0);
      expect(src.stoppedAt).toBeNull();
    }
    for (const osc of ctx.oscs.slice(2)) {
      expect(osc.startedAt).toBe(10.0);
      expect(osc.stoppedAt).toBeNull();
    }
    // Only the water cue fades in from silence; the other cues stay at zero.
    expect(fadesFor(events, 'water').at(-1)).toMatchObject({
      from: 0,
      to: 5 / 6,
      time: 10.0,
      endTime: 10.0 + AMBIENCE_FADE_SECONDS,
    });
    expect(fadeEvents(events).filter((e) => e.time === 10.0)).toHaveLength(1);
    expect(controller.getLevels(10.0 + AMBIENCE_FADE_SECONDS / 2).water).toBeCloseTo(5 / 12, 9);
    expect(controller.getLevels(10.0 + AMBIENCE_FADE_SECONDS).water).toBeCloseTo(5 / 6, 9);
    expect(controller.getLevels(10.0 + AMBIENCE_FADE_SECONDS).town).toBe(0);
    // The old stage never reopens: it received no events after stop.
    oldStage.forEach((g, i) => expect(g.gain.events.length).toBe(oldParamCounts[i]));
    expect((oldStage[1].gain as FakeParam).events.at(-1)).toMatchObject({ kind: 'set', value: 0 });
    assertSmoothCueGains([...newStage, gate]);
  });

  test('reads live simulation state and never changes it', () => {
    const simA = Simulation.newGame(20261217);
    const simB = Simulation.newGame(20261217);
    const beforeA = JSON.stringify(simA.state);
    const beforeB = JSON.stringify(simB.state);
    expect(beforeA).toBe(beforeB);
    expect(simA.state.towns.length).toBeGreaterThan(0);

    // Reading alone does not change the state.
    const { ctx, controller, events, gate } = makeController();
    const first = readAmbience(simA.state);
    controller.start(0);
    controller.update(simA.state, 0);
    expect(JSON.stringify(simA.state)).toBe(beforeA);
    expect(first.levels.night).toBe(1); // tick 0 is night
    expect(first.nearestTown).not.toBeNull();
    expect(first.nearestIndustry).not.toBeNull();
    for (const cue of AMBIENCE_CUES) {
      expect(first.levels[cue]).toBeGreaterThanOrEqual(0);
      expect(first.levels[cue]).toBeLessThanOrEqual(1);
    }

    // Advance both simulations together: audio reads simA each tick, simB gets
    // the same ticks with no audio calls. The two states must stay identical.
    for (let i = 0; i < 25; i++) {
      simA.tick();
      simB.tick();
      controller.update(simA.state, 1 + i * 0.1);
      expect(JSON.stringify(simA.state)).toBe(JSON.stringify(simB.state));
    }
    expect(simA.state.day).toBe(1);
    expect(simA.state.tickInDay).toBe(5); // dawn
    const last = controller.getState();
    expect(last?.phase).toBe('dawn');
    expect(last?.levels.night).toBe(0.5);
    expect(controller.getTargets()).toEqual(last?.levels);
    // The night cue followed the live day cycle: on at night, down at dawn.
    expect(fadesFor(events, 'night').length).toBeGreaterThanOrEqual(2);
    controller.stop(10);
    for (const src of ctx.sources) expect(src.stoppedAt).not.toBeNull();
    assertSmoothCueGains([...stageGains(ctx, gate), gate]);
  });
});
