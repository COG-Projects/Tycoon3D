import { describe, expect, test } from 'bun:test';
import type {
  MusicContextLike,
  MusicFilterLike,
  MusicGainLike,
  MusicOscLike,
  MusicPannerLike,
  MusicParamLike,
  MusicSourceLike,
} from '../../src/audio/musicLayers';
import type { AmbienceWorld, AmbienceEvent } from '../../src/audio/ambienceCues';
import type {
  AmbientEventKind,
  AmbientEventPhase,
  AmbientEventState,
} from '../../src/audio/ambienceEvents';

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
  setTargetAtTime(value: number, time: number, _tau: number): unknown {
    this.events.push({ kind: 'target', value, time });
    this.value = value;
    return this;
  }
  cancelScheduledValues(time: number): unknown {
    this.events = this.events.filter((e) => e.kind === 'cancel' || e.kind === 'hold' || e.time < time);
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
  disconnect(): void;
  disconnected?: boolean;
}

class FakeGain implements MusicGainLike, NodeLike {
  gain = new FakeParam();
  destinations: unknown[] = [];
  disconnected = false;
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  disconnect(): void {
    this.disconnected = true;
  }
}

class FakeOsc implements MusicOscLike, NodeLike {
  type: OscillatorType = 'sine';
  frequency = new FakeParam();
  detune = new FakeParam();
  destinations: unknown[] = [];
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  disconnected = false;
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
  disconnect(): void {
    this.disconnected = true;
  }
}

class FakeFilter implements MusicFilterLike, NodeLike {
  type: BiquadFilterType = 'lowpass';
  frequency = new FakeParam();
  Q = new FakeParam();
  destinations: unknown[] = [];
  disconnected = false;
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  disconnect(): void {
    this.disconnected = true;
  }
}

class FakePanner implements MusicPannerLike, NodeLike {
  pan = new FakeParam();
  destinations: unknown[] = [];
  disconnected = false;
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  disconnect(): void {
    this.disconnected = true;
  }
}

class FakeSource implements MusicSourceLike, NodeLike {
  buffer: unknown = null;
  loop = false;
  destinations: unknown[] = [];
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  disconnected = false;
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  start(when: number, _offset?: number): void {
    this.startedAt = when;
  }
  stop(when: number): void {
    this.stoppedAt = when;
  }
  disconnect(): void {
    this.disconnected = true;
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

type World = AmbienceWorld & {
  seed?: number;
  forests?: Array<{ center?: { x: number; y: number }; tiles?: Array<{ x: number; y: number }> }>;
  routes?: Array<{
    transport?: string;
    orders?: Array<{ tile?: { x: number; y: number } }>;
  }>;
  vehicles?: Array<{ transport?: string; tile?: { x: number; y: number } }>;
};

function flatWorld(size = 24, overrides: Partial<World> = {}): World {
  return {
    mapSize: size,
    heights: new Array<number>(size * size).fill(1),
    tickInDay: 10,
    industries: [],
    towns: [],
    truck: { tile: { x: Math.floor(size / 2), y: Math.floor(size / 2) } },
    seed: 42,
    ...overrides,
  };
}

function eventState(overrides: Partial<AmbientEventState> = {}): AmbientEventState {
  return {
    focus: { x: 10, y: 10 },
    phase: 'day',
    nearestTown: null,
    nearestIndustry: null,
    waterDistance: null,
    waterAmount: 0,
    waterOpenness: 0,
    ...overrides,
  };
}

function eventWorld(): World {
  const size = 32;
  const heights = new Array<number>(size * size).fill(1);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < 16; x++) heights[y * size + x] = 0;
  }
  // A hill near the shore focus at (16, 10).
  heights[10 * size + 19] = 2;
  return {
    mapSize: size,
    heights,
    tickInDay: 10,
    seed: 42,
    towns: [{ id: 1, name: 'Harbour', kind: 'town', tile: { x: 17, y: 10 } }],
    industries: [{ id: 2, typeId: 'steel_mill', tiles: [{ x: 18, y: 10 }], stock: 10, inputStock: 0 }],
    truck: { tile: { x: 16, y: 10 } },
    forests: [{ center: { x: 19, y: 10 }, tiles: [{ x: 19, y: 10 }] }],
    routes: [
      { transport: 'rail', orders: [{ tile: { x: 20, y: 10 } }] },
      { transport: 'water', orders: [{ tile: { x: 15, y: 10 } }] },
    ],
  };
}

async function loadMods() {
  // AUD-016 mocks ambienceCues in the full audio suite; query URLs keep the
  // real modules for this file.
  const cues = (await import(
    '../../src/audio/ambienceCues.ts?aud030=waves'
  )) as typeof import('../../src/audio/ambienceCues');
  const events = (await import(
    '../../src/audio/ambienceEvents.ts?aud030=events'
  )) as typeof import('../../src/audio/ambienceEvents');
  return { cues, events };
}

function makeController(
  cues: typeof import('../../src/audio/ambienceCues'),
  options: { muted?: boolean; hidden?: boolean; onEvent?: (event: AmbienceEvent) => void } = {},
) {
  const ctx = new FakeContext();
  const events: AmbienceEvent[] = [];
  const controller = new cues.AmbienceCues({
    ctx,
    destination: 'ambience-bus',
    noise: 'noise-buffer',
    muted: options.muted,
    hidden: options.hidden,
    onEvent: (event) => {
      events.push(event);
      options.onEvent?.(event);
    },
  });
  const gate = ctx.gains[0] as FakeGain;
  return { ctx, controller, events, gate };
}

function cueGains(ctx: FakeContext, gate: FakeGain): FakeGain[] {
  return ctx.gains.filter((g) => g !== gate && g.destinations.includes(gate));
}

function maxLinear(gain: FakeGain): number {
  const values = gain.gain.events.filter((e) => e.kind === 'linear').map((e) => e.value);
  return values.length > 0 ? Math.max(...values) : gain.gain.value;
}

describe('AUD-030 ocean waves and rare ambient one-shots', () => {
  test('water is a slow 4..8 s swell with a soft foam layer and open water is louder than a pond', async () => {
    const { cues, events } = await loadMods();
    expect(cues.WATER_WAVE_SWELL_SECONDS).toBeGreaterThanOrEqual(4);
    expect(cues.WATER_WAVE_SWELL_SECONDS).toBeLessThanOrEqual(8);
    expect(cues.WATER_WAVE_LEVELS.high).toBeGreaterThan(cues.WATER_WAVE_LEVELS.low);
    expect(cues.WATER_FOAM_BANDPASS_HZ).toBeLessThanOrEqual(1200);

    const oceanWorld = flatWorld(32, {
      heights: new Array<number>(32 * 32).fill(0),
      truck: { tile: { x: 16, y: 16 } },
    });
    const ocean = makeController(cues);
    ocean.controller.start(0);
    const oceanState = ocean.controller.update(oceanWorld, 0);
    expect(oceanState.waterOpenness).toBeGreaterThan(0.95);
    expect(oceanState.waterAmount).toBe(1);
    ocean.ctx.currentTime = 4.0;
    ocean.controller.update(oceanWorld, 4.0);

    const oceanStage = cueGains(ocean.ctx, ocean.gate);
    expect(oceanStage).toHaveLength(4);
    const oceanWaterCue = oceanStage[3] as FakeGain;
    const oceanBed = ocean.ctx.gains.filter((g) => g.destinations.includes(oceanWaterCue));
    expect(oceanBed).toHaveLength(1);
    const waterBed = oceanBed[0] as FakeGain;

    const waterSource = ocean.ctx.sources[2] as FakeSource;
    const waterFilters = waterSource.destinations.filter(
      (dest): dest is FakeFilter => dest instanceof FakeFilter,
    );
    const freqs = waterFilters.map((f) => f.frequency.value).sort((a, b) => a - b);
    expect(freqs).toEqual([cues.WATER_WAVE_LOWPASS_HZ, cues.WATER_FOAM_BANDPASS_HZ]);
    expect(waterFilters.some((f) => f.type === 'lowpass')).toBe(true);
    expect(waterFilters.some((f) => f.type === 'bandpass')).toBe(true);
    expect(waterFilters.every((f) => f.Q.value < 1)).toBe(true);

    const linear = waterBed.gain.events.filter((e) => e.kind === 'linear');
    const highEvent = linear.find((e) => Math.abs(e.value - cues.WATER_WAVE_LEVELS.high) < 1e-9);
    const lowEvent = linear.find(
      (e) => Math.abs(e.value - cues.WATER_WAVE_LEVELS.low) < 1e-9 && e.time > (highEvent?.time ?? 0),
    );
    expect(highEvent).toBeDefined();
    expect(lowEvent).toBeDefined();
    expect(highEvent!.time).toBeCloseTo(cues.WATER_WAVE_SWELL_SECONDS / 2, 9);
    expect(lowEvent!.time).toBeCloseTo(cues.WATER_WAVE_SWELL_SECONDS, 9);
    expect(lowEvent!.time - highEvent!.time).toBeCloseTo(cues.WATER_WAVE_SWELL_SECONDS / 2, 9);

    // A tiny pond: one water tile under the focus, land all around.
    const pondWorld = flatWorld(32, {
      heights: new Array<number>(32 * 32).fill(1),
      truck: { tile: { x: 16, y: 16 } },
    });
    pondWorld.heights[16 * 32 + 16] = 0;
    const pond = makeController(cues);
    pond.controller.start(0);
    const pondState = pond.controller.update(pondWorld, 0);
    expect(pondState.waterOpenness).toBeLessThan(0.05);
    pond.ctx.currentTime = 4.0;
    pond.controller.update(pondWorld, 4.0);
    const pondWaterCue = cueGains(pond.ctx, pond.gate)[3] as FakeGain;
    const pondBed = pond.ctx.gains.find((g) => g.destinations.includes(pondWaterCue)) as FakeGain;
    expect(maxLinear(waterBed)).toBeGreaterThan(maxLinear(pondBed) * 2);

    // Openness rises with the share of water around the focus.
    const oceanSample = events.waterSampleAround(oceanWorld, { x: 16, y: 16 });
    const pondSample = events.waterSampleAround(pondWorld, { x: 16, y: 16 });
    expect(oceanSample.fraction).toBe(1);
    expect(oceanSample.openness).toBe(1);
    expect(pondSample.fraction).toBeLessThan(0.05);
    expect(pondSample.openness).toBe(0);
    expect(events.waterOpennessForFraction(0.5)).toBeGreaterThan(pondSample.openness);
    expect(events.waterOpennessForFraction(0.5)).toBeLessThan(oceanSample.openness);
  });

  test('each one-shot has a trigger and follows day/night rules', async () => {
    const { events } = await loadMods();
    const flat = flatWorld();
    const hill = flatWorld(24, { heights: new Array<number>(24 * 24).fill(1) });
    hill.heights[10 * 24 + 12] = 2;

    // Daytime birds near a town, a forest or water.
    expect(events.ambientEventEligibility(flat, eventState({ nearestTown: { distance: 4 } })).birds).toBe(true);
    expect(events.ambientEventEligibility(flat, eventState({ nearestTown: { distance: 40 } })).birds).toBe(false);
    expect(
      events.ambientEventEligibility(
        flatWorld(24, { forests: [{ tiles: [{ x: 12, y: 10 }] }] }),
        eventState(),
      ).birds,
    ).toBe(true);
    expect(events.ambientEventEligibility(flat, eventState({ waterDistance: 3 })).birds).toBe(true);
    // Live worlds without a forest list fall back to nearby wooded hills.
    const wooded = flatWorld(24);
    wooded.heights[10 * 24 + 13] = 3;
    expect(events.ambientEventEligibility(wooded, eventState()).birds).toBe(true);

    // Quiet seagulls near open water only.
    const openWater = eventState({ waterDistance: 0, waterAmount: 1, waterOpenness: 1 });
    expect(events.ambientEventEligibility(flat, openWater).seagulls).toBe(true);
    expect(
      events.ambientEventEligibility(flat, { ...openWater, waterOpenness: 0.1 }).seagulls,
    ).toBe(false);
    expect(
      events.ambientEventEligibility(flat, { ...openWater, phase: 'night' }).seagulls,
    ).toBe(false);

    // Rare factory whistle or steam puff near a busy industry.
    const busy = eventState({ nearestIndustry: { distance: 5, activity: 1 } });
    expect(events.ambientEventEligibility(flat, busy).factoryWhistle).toBe(true);
    expect(events.ambientEventEligibility(flat, busy).steamPuff).toBe(true);
    expect(
      events.ambientEventEligibility(flat, eventState({ nearestIndustry: { distance: 5, activity: 0.2 } }))
        .factoryWhistle,
    ).toBe(false);
    expect(
      events.ambientEventEligibility(flat, eventState({ nearestIndustry: { distance: 30, activity: 1 } }))
        .factoryWhistle,
    ).toBe(false);
    expect(
      events.ambientEventEligibility(flat, { ...busy, phase: 'night' }).factoryWhistle,
    ).toBe(false);
    expect(events.ambientEventEligibility(flat, { ...busy, phase: 'night' }).steamPuff).toBe(false);

    // Far train or ship horn near a matching route.
    const railWorld = flatWorld(24, {
      routes: [{ transport: 'train', orders: [{ tile: { x: 14, y: 10 } }] }],
    });
    const railEligibility = events.ambientEventEligibility(railWorld, eventState());
    expect(railEligibility.trainHorn).toBe(true);
    expect(railEligibility.shipHorn).toBe(false);
    const waterWorld = flatWorld(24, {
      routes: [{ transport: 'ship', orders: [{ tile: { x: 14, y: 10 } }] }],
    });
    const waterEligibility = events.ambientEventEligibility(waterWorld, eventState());
    expect(waterEligibility.shipHorn).toBe(true);
    expect(waterEligibility.trainHorn).toBe(false);
    const farRoute = flatWorld(24, {
      routes: [{ transport: 'rail', orders: [{ tile: { x: 10, y: 60 } }] }],
    });
    expect(events.ambientEventEligibility(farRoute, eventState()).trainHorn).toBe(false);
    const railVehicle = flatWorld(24, { vehicles: [{ transport: 'rail', tile: { x: 13, y: 10 } }] });
    expect(events.ambientEventEligibility(railVehicle, eventState()).trainHorn).toBe(true);

    // Soft wind on hills, allowed day and night.
    expect(events.ambientEventEligibility(hill, eventState()).hillWind).toBe(true);
    expect(events.ambientEventEligibility(flat, eventState()).hillWind).toBe(false);
    expect(events.ambientEventEligibility(hill, eventState({ phase: 'night' })).hillWind).toBe(true);
    expect(events.ambientEventEligibility(railWorld, eventState({ phase: 'night' })).trainHorn).toBe(true);
    expect(events.ambientEventEligibility(flat, eventState({ phase: 'night' })).birds).toBe(false);

    // Night lowers the levels of horns and wind, never above the low daytime cap.
    expect(events.ambientEventLevel('hillWind', 'night')).toBeLessThan(
      events.ambientEventLevel('hillWind', 'day'),
    );
    expect(events.ambientEventLevel('trainHorn', 'night')).toBeLessThan(
      events.ambientEventLevel('trainHorn', 'day'),
    );
    for (const kind of events.AMBIENT_EVENT_KINDS) {
      const level = events.ambientEventLevel(kind, 'day');
      expect(level).toBeGreaterThan(0);
      expect(level).toBeLessThanOrEqual(0.05);
      expect(events.AMBIENT_EVENT_DURATIONS[kind]).toBeGreaterThan(0);
    }

    // The planner fires each kind when its trigger is the only one present.
    const cases: Array<{ name: string; world: World; state: AmbientEventState; expected: AmbientEventKind[] }> = [
      { name: 'birds', world: flat, state: eventState({ nearestTown: { distance: 4 } }), expected: ['birds'] },
      { name: 'seagulls', world: flat, state: openWater, expected: ['seagulls'] },
      { name: 'factory', world: flat, state: busy, expected: ['factoryWhistle', 'steamPuff'] },
      { name: 'trainHorn', world: railWorld, state: eventState(), expected: ['trainHorn'] },
      { name: 'shipHorn', world: waterWorld, state: eventState(), expected: ['shipHorn'] },
      { name: 'hillWind', world: hill, state: eventState(), expected: ['hillWind'] },
    ];
    for (const item of cases) {
      const planner = new events.AmbientEventPlanner();
      planner.reset(0, item.world.seed ?? 1);
      const due = planner.getNextAt();
      expect(due, item.name).toBeGreaterThanOrEqual(events.AMBIENT_EVENT_FIRST_DELAY_SECONDS.min);
      expect(due, item.name).toBeLessThanOrEqual(events.AMBIENT_EVENT_FIRST_DELAY_SECONDS.max);
      const fired = planner.update(item.world, item.state, due, true);
      expect(fired, item.name).toHaveLength(1);
      expect(item.expected, item.name).toContain(fired[0].kind);
      expect(fired[0].level, item.name).toBeLessThanOrEqual(0.05);
      expect(fired[0].time, item.name).toBe(due);
    }
  });

  test('seeded timing keeps minimum gaps, per-kind cooldowns and low volumes', async () => {
    const { events } = await loadMods();
    const world = eventWorld();
    const state = eventState({
      focus: { x: 16, y: 10 },
      nearestTown: { distance: 1 },
      nearestIndustry: { distance: 2, activity: 1 },
      waterDistance: 0,
      waterAmount: 1,
      waterOpenness: 1,
    });
    expect(events.ambientEventEligibility(world, state).birds).toBe(true);
    expect(events.ambientEventEligibility(world, state).seagulls).toBe(true);
    expect(events.ambientEventEligibility(world, state).factoryWhistle).toBe(true);
    expect(events.ambientEventEligibility(world, state).trainHorn).toBe(true);
    expect(events.ambientEventEligibility(world, state).shipHorn).toBe(true);
    expect(events.ambientEventEligibility(world, state).hillWind).toBe(true);

    const run = (seed: number) => {
      const planner = new events.AmbientEventPlanner();
      planner.reset(0, seed);
      const out: Array<{ kind: AmbientEventKind; time: number; level: number }> = [];
      for (let i = 0; i < 40; i++) {
        const due = planner.getNextAt();
        if (!Number.isFinite(due) || due > 500) break;
        const fired = planner.update({ ...world, seed }, state, due, true);
        if (fired[0]) out.push({ kind: fired[0].kind, time: fired[0].time, level: fired[0].level });
      }
      return out;
    };

    const first = run(123);
    expect(first.length).toBeGreaterThanOrEqual(6);
    expect(first[0].time).toBeGreaterThanOrEqual(events.AMBIENT_EVENT_FIRST_DELAY_SECONDS.min);
    for (let i = 0; i < first.length; i++) {
      expect(first[i].level).toBeLessThanOrEqual(0.05);
      if (i > 0) {
        expect(first[i].time - first[i - 1].time).toBeGreaterThanOrEqual(
          events.AMBIENT_EVENT_MIN_GAP_SECONDS,
        );
        // Same kind never repeats before its cooldown.
        const previousSame = first
          .slice(0, i)
          .reverse()
          .find((entry) => entry.kind === first[i].kind);
        if (previousSame) {
          expect(first[i].time - previousSame.time).toBeGreaterThanOrEqual(
            events.AMBIENT_EVENT_COOLDOWN_SECONDS[first[i].kind],
          );
        }
      }
    }

    // Same seed gives the same sequence; another seed changes the timing.
    expect(run(123)).toEqual(first);
    expect(run(456)).not.toEqual(first);

    // With only birds available at night, no one-shot ever fires.
    const nightPlanner = new events.AmbientEventPlanner();
    nightPlanner.reset(0, 9);
    const nightState = eventState({ phase: 'night', nearestTown: { distance: 2 } });
    const flat = flatWorld();
    let nightFired = 0;
    for (let i = 0; i < 12; i++) {
      const due = nightPlanner.getNextAt();
      nightFired += nightPlanner.update(flat, nightState, due, true).length;
    }
    expect(nightFired).toBe(0);
  });

  test('one-shot voices render, stay low and stop without adding constant hiss', async () => {
    const { events } = await loadMods();
    for (const kind of events.AMBIENT_EVENT_KINDS) {
      const ctx = new FakeContext();
      const player = new events.AmbientEventPlayer({ ctx, destination: 'gate', noise: 'noise' });
      const planned = {
        kind,
        time: 0,
        level: events.ambientEventLevel(kind, 'day'),
        duration: events.AMBIENT_EVENT_DURATIONS[kind],
      };
      expect(player.play(planned, 0), kind).toBe(true);
      expect(player.getActiveCount(), kind).toBeGreaterThanOrEqual(1);
      expect(ctx.gains.length + ctx.oscs.length + ctx.sources.length + ctx.filters.length, kind).toBeGreaterThan(0);
      // No one-shot noise source loops: no constant hiss is added.
      for (const source of ctx.sources) expect(source.loop, kind).toBe(false);

      player.stop(1);
      expect(player.getActiveCount(), kind).toBe(0);
      for (const osc of ctx.oscs) expect(osc.stoppedAt, kind).not.toBeNull();
      for (const source of ctx.sources) expect(source.stoppedAt, kind).not.toBeNull();
      player.prune(2);
      expect(player.getActiveCount(), kind).toBe(0);
    }
  });

  test('live ambience fires rare one-shots, cleans nodes and stays silent when muted, hidden or stopped', async () => {
    const { cues } = await loadMods();
    const world = eventWorld();

    // Day at the shore focus: the first seeded one-shot fires after the first delay.
    const live = makeController(cues);
    live.controller.start(0);
    live.controller.update(world, 0);
    expect(live.controller.getActiveAmbientEventVoices()).toBe(0);
    // Only the three persistent bed loops exist before any one-shot.
    expect(live.ctx.sources).toHaveLength(3);
    expect(live.ctx.oscs).toHaveLength(2);
    expect(live.ctx.sources.every((s) => s.loop)).toBe(true);

    const due = live.controller.getNextAmbientEventAt();
    expect(due).toBeGreaterThan(10);
    live.ctx.currentTime = due;
    live.controller.update(world, due);
    const fired = live.events.filter((e) => e.type === 'event');
    expect(fired.length).toBeGreaterThanOrEqual(1);
    const oneShot = fired[0] as Extract<AmbienceEvent, { type: 'event' }>;
    expect(oneShot.level).toBeLessThanOrEqual(0.05);
    expect(oneShot.duration).toBeGreaterThan(0);
    expect(live.controller.getActiveAmbientEventVoices()).toBeGreaterThan(0);
    // Any event noise source is a one-shot, never a looping bed.
    for (const source of live.ctx.sources.slice(3)) expect(source.loop).toBe(false);
    expect(live.ctx.sources.filter((s) => s.loop)).toHaveLength(3);

    // After the one-shot tail, active voices are pruned and the persistent bed count is unchanged.
    const after = oneShot.time + oneShot.duration + 1;
    live.ctx.currentTime = after;
    live.controller.update(world, after);
    expect(live.controller.getActiveAmbientEventVoices()).toBe(0);
    expect(live.ctx.sources.filter((s) => s.loop)).toHaveLength(3);

    // Muted: no one-shot fires no matter how far time advances; unmute allows one later.
    const muted = makeController(cues, { muted: true });
    muted.controller.start(0);
    muted.controller.update(world, 0);
    let t = 0;
    for (let i = 0; i < 12; i++) {
      t = Math.min(120, muted.controller.getNextAmbientEventAt() + 0.01);
      if (!Number.isFinite(t)) break;
      muted.ctx.currentTime = t;
      muted.controller.update(world, t);
    }
    expect(muted.events.filter((e) => e.type === 'event')).toHaveLength(0);
    expect(muted.controller.getActiveAmbientEventVoices()).toBe(0);
    expect(muted.ctx.sources).toHaveLength(3);
    muted.controller.setMuted(false);
    let unmutedEvent = 0;
    for (let i = 0; i < 5 && unmutedEvent === 0; i++) {
      const next = muted.controller.getNextAmbientEventAt();
      muted.ctx.currentTime = next;
      muted.controller.update(world, next);
      unmutedEvent = muted.events.filter((e) => e.type === 'event').length;
    }
    expect(unmutedEvent).toBeGreaterThan(0);

    // Hidden: same silence rule.
    const hidden = makeController(cues, { hidden: true });
    hidden.controller.start(0);
    hidden.controller.update(world, 0);
    for (let i = 0; i < 12; i++) {
      const next = Math.min(120, hidden.controller.getNextAmbientEventAt() + 0.01);
      hidden.ctx.currentTime = next;
      hidden.controller.update(world, next);
    }
    expect(hidden.events.filter((e) => e.type === 'event')).toHaveLength(0);
    expect(hidden.controller.getActiveAmbientEventVoices()).toBe(0);

    // Stopped (the AmbienceBeds pause path): no events schedule or play until restart.
    const paused = makeController(cues);
    paused.controller.start(0);
    paused.controller.update(world, 0);
    paused.ctx.currentTime = 5;
    paused.controller.stop(5);
    expect(paused.controller.getNextAmbientEventAt()).toBe(Number.POSITIVE_INFINITY);
    paused.ctx.currentTime = 80;
    paused.controller.update(world, 80);
    expect(paused.events.filter((e) => e.type === 'event')).toHaveLength(0);
    expect(paused.controller.getActiveAmbientEventVoices()).toBe(0);
    paused.controller.start(100);
    let resumed = 0;
    for (let i = 0; i < 4 && resumed === 0; i++) {
      const next = paused.controller.getNextAmbientEventAt();
      paused.ctx.currentTime = next;
      paused.controller.update(world, next);
      resumed = paused.events.filter((e) => e.type === 'event').length;
    }
    expect(resumed).toBeGreaterThan(0);
  });
});
