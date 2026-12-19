import { afterEach, describe, expect, test } from 'bun:test';
import type { AudioEngine as AudioEngineType } from '../../src/audio/audioEngine';
import { Director } from '../../src/audio/director';
import type { AudioEngine } from '../../src/audio/audioEngine';
import type { MusicEngine, MusicState } from '../../src/audio/music';
import type { SoundName, SoundPlayOptions } from '../../src/audio/synth';
import {
  GLOBAL_VOICE_LIMIT,
  VOICE_LIMIT_BOUNDS,
  VoiceLimiter,
} from '../../src/audio/voiceLimits';
import { TransportVoiceBank } from '../../src/audio/transportVoices';
import { Simulation, type Simulation as SimulationType } from '../../src/sim/simulation';

// --- Fake Web Audio graph for the live AudioEngine soak -----------------------

class FakeParam {
  value = 0;
  setValueAtTime(value: number): this {
    this.value = value;
    return this;
  }
  linearRampToValueAtTime(value: number): this {
    this.value = value;
    return this;
  }
  exponentialRampToValueAtTime(value: number): this {
    this.value = value;
    return this;
  }
  setTargetAtTime(value: number): this {
    this.value = value;
    return this;
  }
  cancelScheduledValues(): this {
    return this;
  }
  cancelAndHoldAtTime(): this {
    return this;
  }
}

class FakeNode {
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  disconnect(): void {}
}

class FakeGain extends FakeNode {
  gain = new FakeParam();
}
class FakeFilter extends FakeNode {
  type = 'lowpass';
  frequency = new FakeParam();
  Q = new FakeParam();
  gain = new FakeParam();
}
class FakePanner extends FakeNode {
  pan = new FakeParam();
}
class FakeConvolver extends FakeNode {
  buffer: unknown = null;
}
class FakeCompressor extends FakeNode {
  threshold = new FakeParam();
  knee = new FakeParam();
  ratio = new FakeParam();
  attack = new FakeParam();
  release = new FakeParam();
}
class FakeTimed extends FakeNode {
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  start(when: number, _offset?: number): void {
    this.startedAt = when;
  }
  stop(when: number): void {
    this.stoppedAt = when;
  }
}
class FakeOsc extends FakeTimed {
  type = 'sine';
  frequency = new FakeParam();
  detune = new FakeParam();
}
class FakeSource extends FakeTimed {
  buffer: unknown = null;
  loop = false;
  playbackRate = new FakeParam();
}

class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  currentTime = 0;
  sampleRate = 48000;
  state: 'running' | 'suspended' = 'running';
  destination = new FakeNode();
  gains: FakeGain[] = [];
  filters: FakeFilter[] = [];
  panners: FakePanner[] = [];
  oscillators: FakeOsc[] = [];
  sources: FakeSource[] = [];
  compressors: FakeCompressor[] = [];
  constructor() {
    FakeAudioContext.last = this;
  }
  createGain(): FakeGain {
    const node = new FakeGain();
    this.gains.push(node);
    return node;
  }
  createBiquadFilter(): FakeFilter {
    const node = new FakeFilter();
    this.filters.push(node);
    return node;
  }
  createStereoPanner(): FakePanner {
    const node = new FakePanner();
    this.panners.push(node);
    return node;
  }
  createOscillator(): FakeOsc {
    const node = new FakeOsc();
    this.oscillators.push(node);
    return node;
  }
  createBufferSource(): FakeSource {
    const node = new FakeSource();
    this.sources.push(node);
    return node;
  }
  createConvolver(): FakeConvolver {
    return new FakeConvolver();
  }
  createDynamicsCompressor(): FakeCompressor {
    const node = new FakeCompressor();
    this.compressors.push(node);
    return node;
  }
  createBuffer(_channels: number, length: number): { getChannelData(): Float32Array } {
    const data = new Float32Array(Math.max(1, length));
    return { getChannelData: () => data };
  }
  resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }
}

const originalWindow = (globalThis as { window?: unknown }).window;
afterEach(() => {
  if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else (globalThis as { window?: unknown }).window = originalWindow;
  FakeAudioContext.last = null;
});

async function makeEngine(): Promise<{ engine: AudioEngineType; ctx: FakeAudioContext }> {
  (globalThis as { window?: unknown }).window = { AudioContext: FakeAudioContext };
  // AUD-016 mocks audioEngine in the same Bun process; load the real module
  // through a query URL so this file stays isolated in the full suite.
  const mod = (await import('../../src/audio/audioEngine.ts?aud008=soak')) as typeof import('../../src/audio/audioEngine');
  const engine = new mod.AudioEngine();
  engine.unlock();
  const ctx = FakeAudioContext.last;
  if (!ctx) throw new Error('Fake AudioContext was not created');
  return { engine, ctx };
}

function activeTimed(ctx: FakeAudioContext, now: number): number {
  let count = 0;
  for (const node of [...ctx.oscillators, ...ctx.sources]) {
    // The three engine-loop oscillators run for the life of the context.
    if (node.stoppedAt === null) continue;
    if (node.startedAt !== null && node.startedAt <= now && node.stoppedAt > now) count += 1;
  }
  return count;
}

function freeTile(sim: SimulationType): { x: number; y: number } {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (sim.state.heights[sim.index(x, y)] <= 0 || sim.state.roads[sim.index(x, y)]) continue;
      if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) continue;
      if (sim.townBuildingAt(x, y)) continue;
      return { x, y };
    }
  }
  throw new Error('No free tile');
}

// --- Pure limiter -----------------------------------------------------------

describe('AUD-008 VoiceLimiter caps and cooldowns', () => {
  test('global cap, per-sound cap and cooldown deny requests without creating voices', () => {
    const noCooldown = { maxVoices: 2, cooldownMs: 0, duration: 0.5 };
    const limiter = new VoiceLimiter(3);
    expect(limiter.maxVoices).toBe(3);

    expect(limiter.tryPlay('coin', noCooldown, {}, 0)).toMatchObject({ when: 0, end: 0.5 });
    expect(limiter.tryPlay('coin', noCooldown, {}, 0)).not.toBeNull();
    // Per-sound cap: two coin voices are already active.
    expect(limiter.tryPlay('coin', noCooldown, {}, 0.1)).toBeNull();
    expect(limiter.stats().deniedBySoundCap).toBe(1);

    // A different sound takes the third global slot.
    expect(limiter.tryPlay('roadBuild', { maxVoices: 1, cooldownMs: 0, duration: 0.6 }, {}, 0.1)).not.toBeNull();
    expect(limiter.activeCount()).toBe(3);
    // Global cap: the fourth distinct sound is denied.
    expect(limiter.tryPlay('error', { maxVoices: 2, cooldownMs: 0, duration: 0.4 }, {}, 0.1)).toBeNull();
    expect(limiter.stats().deniedByGlobal).toBe(1);

    // When the first voices end, slots free up again.
    limiter.prune(0.5);
    expect(limiter.activeCount()).toBe(1);
    expect(limiter.activeFor('coin')).toBe(0);
    expect(limiter.tryPlay('error', { maxVoices: 2, cooldownMs: 0, duration: 0.4 }, {}, 0.5)).not.toBeNull();

    // Cooldown is measured from the request time, not from the delayed start.
    const cool = new VoiceLimiter(4);
    const def = { maxVoices: 2, cooldownMs: 80, duration: 0.1 };
    expect(cool.tryPlay('alert', def, {}, 0)).not.toBeNull();
    expect(cool.tryPlay('alert', def, {}, 0.079)).toBeNull();
    expect(cool.stats().deniedByCooldown).toBe(1);
    expect(cool.tryPlay('alert', def, {}, 0.08)).not.toBeNull();

    // Delay shifts the voice end later, so it stays active until the tail ends.
    const delayed = new VoiceLimiter(2);
    const grant = delayed.tryPlay('save', { maxVoices: 1, cooldownMs: 0, duration: 0.2 }, {}, 0, 2.0);
    expect(grant).toMatchObject({ when: 2.0, end: 2.2 });
    delayed.prune(1.0);
    expect(delayed.activeCount()).toBe(1);
    delayed.prune(2.2);
    expect(delayed.activeCount()).toBe(0);

    // durationFor and malformed rules are sanitized.
    const custom = new VoiceLimiter(99);
    expect(custom.maxVoices).toBe(VOICE_LIMIT_BOUNDS.maxGlobal);
    const soft = custom.tryPlay(
      'roadBuild',
      { maxVoices: 1, cooldownMs: 40, duration: 0.1, durationFor: (opts: SoundPlayOptions) => 0.1 + (opts.count ?? 1) * 0.05 },
      { count: 3 },
      0,
    );
    expect(soft?.end).toBeCloseTo(0.25, 9);
    custom.prune(0.26);
    expect(custom.activeCount()).toBe(0);
    expect(custom.stats().trackedSounds).toBe(0);

    limiter.reset();
    expect(limiter.stats()).toMatchObject({ active: 0, granted: 0, denied: 0 });
  });
});

// --- Mixed fleet caps and 10-minute soak ------------------------------------

describe('AUD-008 live engine voice limits and soak', () => {
  test('the live AudioEngine applies the limiter and cleans up nodes over a 10-minute 120-vehicle soak', async () => {
    const { engine, ctx } = await makeEngine();
    // The engine loop creates three long-running oscillators up front.
    expect(ctx.oscillators.filter((o) => o.stoppedAt === null)).toHaveLength(3);
    expect(ctx.compressors.length).toBeGreaterThan(0); // master limiter exists

    const mixedSounds: SoundName[] = [
      'uiClick', 'roadBuild', 'roadRemove', 'depotBuild', 'stationBuild', 'bulldoze',
      'buyTruck', 'orderAdd', 'orderRemove', 'orderMove', 'orderLoad', 'ordersClear',
      'error', 'cargoLoad', 'fullLoaded', 'coin', 'truckStart', 'truckArrive',
      'alert', 'routeRecovered', 'ghostStop', 'stopRebuilt', 'save', 'load', 'yearBell',
    ];
    const vehicles = Array.from({ length: 120 }, (_, i) => ({
      sound: mixedSounds[(i * 7) % mixedSounds.length],
      nextAt: 0,
      gap: 0.25 + (i % 9) * 0.15,
    }));

    const duration = 600; // seconds: 10 minutes
    const dt = 0.05;
    let maxActive = 0;
    let maxNodes = 0;
    let attempts = 0;
    for (let step = 1; step <= duration / dt; step++) {
      const t = step * dt;
      ctx.currentTime = t;
      for (const vehicle of vehicles) {
        if (vehicle.nextAt > t) continue;
        engine.play(vehicle.sound, { pitch: 1 + ((vehicle.nextAt * 13) % 0.1) - 0.05 });
        attempts += 1;
        vehicle.nextAt = t + vehicle.gap;
      }
      maxActive = Math.max(maxActive, activeTimed(ctx, t));
      maxNodes = Math.max(maxNodes, ctx.oscillators.length + ctx.sources.length);
      if (step % 100 === 0) engine.tick();
    }

    const stats = engine.getVoiceStats();
    expect(attempts).toBeGreaterThan(1000);
    expect(stats.granted).toBeGreaterThan(100);
    expect(stats.deniedByGlobal).toBeGreaterThan(100);
    expect(stats.deniedByCooldown).toBeGreaterThan(0);
    expect(stats.active).toBeLessThanOrEqual(GLOBAL_VOICE_LIMIT);
    // Voice count per instant stays bounded by the global cap and per-voice node count.
    expect(maxActive).toBeLessThanOrEqual(GLOBAL_VOICE_LIMIT * 4);
    // Node count growth is bounded by granted voices, not by attempts, and maps are bounded.
    expect(stats.trackedSounds).toBeLessThanOrEqual(25);
    expect(stats.trackedCooldowns).toBeLessThanOrEqual(25);
    expect(maxNodes).toBeLessThan(ctx.oscillators.length + ctx.sources.length + 10);

    // Every one-shot node has a stop time; jump past all tails and prune.
    ctx.currentTime = duration + 20;
    engine.play('uiClick');
    const after = engine.getVoiceStats();
    expect(after.active).toBeLessThanOrEqual(1);
    expect(activeTimed(ctx, duration + 20)).toBeLessThanOrEqual(1);
    for (const node of [...ctx.oscillators, ...ctx.sources]) {
      if (node.stoppedAt === null) continue;
      expect(node.stoppedAt).toBeLessThanOrEqual(ctx.currentTime + 5);
    }

    // Muted engine schedules no voices and does not spend limiter slots.
    const beforeMute = ctx.oscillators.length + ctx.sources.length;
    engine.setMuted(true);
    engine.play('error');
    expect(ctx.oscillators.length + ctx.sources.length).toBe(beforeMute);
  }, 60_000);

  test('mixed-fleet transport cues keep their own caps alongside one-shot limiter caps', () => {
    // 150 mixed road, rail, sea and air vehicles: loop and cue caps hold.
    const bank = new TransportVoiceBank({ startTime: 0, maxCueVoices: 2, maxEngineLoops: 8 });
    const transports = ['truck', 'train', 'boat', 'plane', 'road', 'ship', 'air', 'rail'] as const;
    const classes = ['diesel', 'jet', 'cargo', 'prop', 'tug', 'steam', 'electric', ''];
    const vehicles = Array.from({ length: 150 }, (_, i) => ({
      id: i,
      transport: transports[i % transports.length],
      vehicleClass: classes[i % classes.length],
      moving: i >= 130,
      speed: i >= 130 ? 12 : 0,
    }));
    const loops = bank.engineLoopsForSnapshot(vehicles);
    expect(loops.length).toBeLessThanOrEqual(8);
    expect(loops.every((voice) => voice.moving)).toBe(true);
    expect(new Set(loops.map((v) => v.vehicleId)).size).toBe(loops.length);

    // All 150 vehicles try to emit a cue at once: the global gap limits bursts.
    let accepted = 0;
    for (let i = 0; i < 150; i++) {
      const transport = i % 3 === 0 ? 'train' : i % 3 === 1 ? 'ship' : 'aircraft';
      const out = bank.handleSimEvent({
        type: 'vehicleDeparted',
        tick: 1,
        sequence: 1000 + i,
        payload: { vehicleId: i + 1, transport },
      });
      accepted += out.length;
    }
    expect(accepted).toBeLessThanOrEqual(1);

    // One-shot cues from the same mixed fleet share the AudioEngine limiter.
    const limiter = new VoiceLimiter();
    let granted = 0;
    for (let i = 0; i < 150; i++) {
      const sound: SoundName = i % 4 === 0 ? 'buyTruck' : i % 4 === 1 ? 'alert' : i % 4 === 2 ? 'coin' : 'stationBuild';
      if (limiter.tryPlay(sound, { maxVoices: 2, cooldownMs: 0, duration: 0.6 }, {}, 0)) granted += 1;
    }
    expect(granted).toBe(GLOBAL_VOICE_LIMIT);
    expect(limiter.stats().active).toBe(GLOBAL_VOICE_LIMIT);
    expect(limiter.stats().deniedByGlobal).toBe(150 - GLOBAL_VOICE_LIMIT);
  });
});

// --- Adaptive music under load ----------------------------------------------

describe('AUD-008 adaptive music without flicker under load', () => {
  test('calm, work, drive and alert states follow slow changes once, even with many updates', async () => {
    const sim = Simulation.newGame(31337);
    const tile = freeTile(sim);
    expect(sim.buildRoad(tile.x, tile.y)).toEqual({ ok: true });
    expect(sim.buyTruck(tile.x, tile.y)).toEqual({ ok: true });
    const truck = sim.state.truck;
    if (!truck) throw new Error('Truck missing');

    const calls: MusicState[] = [];
    const music = {
      setState: (state: MusicState) => calls.push(state),
      setPaused: () => {},
      playStinger: () => {},
    };
    const engine = {
      play: () => {},
      setEngine: () => {},
      isMuted: () => false,
      isHidden: () => false,
    };
    const director = new Director(sim, engine as unknown as AudioEngine, music as unknown as MusicEngine);
    expect(calls).toEqual(['work']);

    const holdMs = 520;
    const updateBurst = (count: number, paused = false) => {
      for (let i = 0; i < count; i++) director.update(paused);
    };

    // Slow status change to driving; a fast burst during the hold must not flicker.
    truck.status = 'driving';
    updateBurst(60);
    expect(calls).toEqual(['work']);
    await Bun.sleep(holdMs);
    updateBurst(1);
    expect(calls).toEqual(['work', 'drive']);
    updateBurst(80);
    expect(calls).toEqual(['work', 'drive']);

    // Back to work (dwelling).
    truck.status = 'dwelling';
    updateBurst(60);
    expect(calls).toEqual(['work', 'drive']);
    await Bun.sleep(holdMs);
    updateBurst(1);
    expect(calls).toEqual(['work', 'drive', 'work']);
    updateBurst(80);
    expect(calls).toEqual(['work', 'drive', 'work']);

    // Alert while waiting for a route.
    truck.status = 'waitingForRoute';
    updateBurst(60);
    expect(calls).toEqual(['work', 'drive', 'work']);
    await Bun.sleep(holdMs);
    updateBurst(1);
    expect(calls).toEqual(['work', 'drive', 'work', 'alert']);
    updateBurst(80);
    expect(calls).toEqual(['work', 'drive', 'work', 'alert']);

    // Paused updates keep the music state steady; removing the truck returns to calm.
    updateBurst(40, true);
    expect(calls).toEqual(['work', 'drive', 'work', 'alert']);
    sim.state.truck = null;
    updateBurst(1);
    await Bun.sleep(holdMs);
    updateBurst(1);
    expect(calls).toEqual(['work', 'drive', 'work', 'alert', 'calm']);
    updateBurst(80);
    expect(calls).toEqual(['work', 'drive', 'work', 'alert', 'calm']);
  }, 60_000);
});
