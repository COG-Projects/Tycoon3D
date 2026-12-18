import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AudioEngine } from '../../src/audio/audioEngine';
import type { Director } from '../../src/audio/director';
import { connectSimEvents } from '../../src/audio/eventHooks';
import {
  kindForTransport,
  listenerFromPose,
  readVehicleSources,
  spatialFor,
} from '../../src/audio/positional';
import { registerPositionalCamera } from '../../src/audio/positionalMix';
import {
  TRANSPORT_CUE_SOUNDS,
  TransportVoiceBank,
  toTransportCuePlay,
  transportCueSound,
} from '../../src/audio/transportVoices';
import type { TransportCueHost, TransportCuePlay } from '../../src/audio/transportVoices';
import type { SoundName, SoundPlayOptions } from '../../src/audio/synth';
import { Simulation } from '../../src/sim/simulation';

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

// --- Minimal browser environment for the live install path -------------------

interface LiveEnv {
  rafQueue: Array<() => void>;
  restore: () => void;
}

function installLiveGlobals(): LiveEnv {
  const g = globalThis as Record<string, unknown>;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of [
    'window',
    'document',
    'localStorage',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'MutationObserver',
  ]) {
    saved.set(key, Object.getOwnPropertyDescriptor(g, key));
  }
  const rafQueue: Array<() => void> = [];
  const store = new Map<string, string>();
  const noop = (): void => {};
  g.window = { addEventListener: noop, removeEventListener: noop };
  g.document = {
    hidden: false,
    addEventListener: noop,
    removeEventListener: noop,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  g.localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
  };
  g.requestAnimationFrame = (fn: () => void) => {
    rafQueue.push(fn);
    return rafQueue.length;
  };
  g.cancelAnimationFrame = noop;
  g.MutationObserver = class {
    observe(): void {}
    disconnect(): void {}
  };
  return {
    rafQueue,
    restore: () => {
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(g, key, descriptor);
        else delete g[key];
      }
    },
  };
}

interface InstalledAudio {
  director: Director;
  engine: AudioEngine;
  plays: Array<{ name: SoundName; opts?: SoundPlayOptions }>;
  frame: () => void;
  emit: (type: string, payload: Record<string, unknown>, tick?: number) => void;
  restore: () => void;
}

let installCounter = 0;

async function installLive(sim: Simulation): Promise<InstalledAudio> {
  const env = installLiveGlobals();
  installCounter += 1;
  const specifier = `../../src/audio/installAudio.ts?aud027=live${installCounter}`;
  const mod = (await import(specifier)) as {
    installAudio: (target: Simulation) => void;
    getInstalledAudioDirector: () => Director | null;
    getInstalledAudioEngine: () => AudioEngine | null;
  };
  mod.installAudio(sim);
  const director = mod.getInstalledAudioDirector();
  const engine = mod.getInstalledAudioEngine();
  if (!director || !engine) {
    env.restore();
    throw new Error('installAudio did not expose the live director and engine');
  }
  const plays: Array<{ name: SoundName; opts?: SoundPlayOptions }> = [];
  engine.play = ((name: SoundName, opts?: SoundPlayOptions) => {
    plays.push({ name, opts });
  }) as AudioEngine['play'];
  const connection = connectSimEvents(sim);
  if (!connection) throw new Error('Expected the live event connection');
  const bus = connection.source as unknown as {
    emit(type: string, payload: unknown, tick?: number): unknown;
  };
  return {
    director,
    engine,
    plays,
    frame: () => {
      const next = env.rafQueue.shift();
      if (next) next();
    },
    emit: (type, payload, tick = 0) => {
      bus.emit(type, payload, tick);
    },
    restore: () => env.restore(),
  };
}

function addVehicle(
  sim: Simulation,
  id: number,
  transport: 'truck' | 'train' | 'boat' | 'plane',
  typeId: string,
  status: string,
  tile = { x: 12, y: 12 },
): Record<string, unknown> {
  const vehicle: Record<string, unknown> = {
    id,
    name: `${transport} ${id}`,
    transport,
    typeId,
    units: [],
    routeId: null,
    groupId: null,
    tile: { x: tile.x, y: tile.y },
    lastDir: 1,
    currentOrder: -1,
    path: [],
    pathIndex: 0,
    progress: 0,
    status,
    dwellTicks: 0,
    dwellReason: null,
    alert: null,
    tripDistance: 0,
    tripTicks: 0,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
  };
  (sim.state.vehicles as unknown as Array<Record<string, unknown>>).push(vehicle);
  return vehicle;
}

function advanceClock(sim: Simulation, ticks = 5): void {
  for (let i = 0; i < ticks; i++) {
    sim.state.tickInDay += 1;
    if (sim.state.tickInDay >= 20) {
      sim.state.tickInDay = 0;
      sim.state.day += 1;
    }
  }
}

function findFreeTile(sim: Simulation): { x: number; y: number } {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!sim.inBounds(x, y)) continue;
      if (sim.state.heights[y * sim.size + x] <= 0 || sim.state.roads[y * sim.size + x]) continue;
      if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) continue;
      if (sim.townBuildingAt(x, y)) continue;
      return { x, y };
    }
  }
  throw new Error('No free tile found');
}

const restores: Array<() => void> = [];
afterAll(() => {
  for (const restore of restores) restore();
});
beforeEach(() => {
  // Each test registers its own camera and clears it in finally.
});

describe('AUD-027 transport voice wiring', () => {
  test('transport cue sound map covers every cue id and maps to known synth names', () => {
    for (const id of Object.keys(TRANSPORT_CUE_SOUNDS)) {
      const mapped = transportCueSound(id as keyof typeof TRANSPORT_CUE_SOUNDS);
      expect(mapped.name.length).toBeGreaterThan(0);
      expect(mapped.pitch).toBeGreaterThan(0.2);
      expect(mapped.pitch).toBeLessThan(2);
    }
    expect(new Set(Object.values(TRANSPORT_CUE_SOUNDS)).size).toBeGreaterThan(3);
    const scheduled = new TransportVoiceBank({ startTime: 0 }).handleSimEvent({
      type: 'vehicleDeparted',
      tick: 1,
      sequence: 1,
      payload: { vehicleId: 3, transport: 'train', vehicleClass: 'diesel' },
    });
    expect(scheduled).toHaveLength(1);
    const play = toTransportCuePlay(scheduled[0], { pan: 0.5, gain: 0.25 });
    expect(play.cueId).toBe('train-horn');
    expect(play.pan).toBe(0.5);
    expect(play.gain).toBeCloseTo(scheduled[0].gain * 0.25, 9);
    expect(play.durationSeconds).toBeCloseTo(scheduled[0].endTime - scheduled[0].startTime, 9);
    // Out-of-range mix values are clamped.
    const clamped = toTransportCuePlay(scheduled[0], { pan: 5, gain: -2 });
    expect(clamped.pan).toBe(1);
    expect(clamped.gain).toBe(0);
  });

  test('live Director drives depart and arrive for train, ship, aircraft and truck through installAudio without doubling truck cues', async () => {
    const sim = Simulation.newGame(20261218);
    const live = await installLive(sim);
    restores.push(live.restore);
    try {
      // Add one vehicle of each kind. Trucks use the legacy truck state below.
      const train = addVehicle(sim, 101, 'train', 'diesel', 'idle');
      const ship = addVehicle(sim, 202, 'boat', 'cargo', 'idle');
      const plane = addVehicle(sim, 303, 'plane', 'jet', 'idle');
      // Run one frame so the initial statuses are captured.
      live.frame();
      expect(live.director.getTransportVoiceState().plays).toEqual([]);

      // Train departs: train horn mapped to buyTruck at low train pitch.
      advanceClock(sim, 5);
      train.status = 'driving';
      live.frame();
      expect(live.plays.map((play) => play.name)).toEqual(['buyTruck']);
      expect(live.plays[0].opts?.pitch).toBe(transportCueSound('train-horn').pitch);
      expect(live.director.getTransportVoiceState().plays.at(-1)?.cueId).toBe('train-horn');

      // Ship departs: ship horn.
      advanceClock(sim, 5);
      ship.status = 'sailing';
      live.plays.length = 0;
      live.frame();
      expect(live.plays.map((play) => play.name)).toEqual(['buyTruck']);
      expect(live.plays[0].opts?.pitch).toBe(transportCueSound('ship-horn').pitch);
      expect(live.director.getTransportVoiceState().plays.at(-1)?.cueId).toBe('ship-horn');

      // Aircraft departs: jet whoosh, then arrives with the aircraft chime.
      advanceClock(sim, 5);
      plane.status = 'flying';
      live.plays.length = 0;
      live.frame();
      expect(live.director.getTransportVoiceState().plays.at(-1)?.cueId).toBe(
        'aircraft-jet-whoosh',
      );
      expect(live.plays.map((play) => play.name)).toEqual([
        TRANSPORT_CUE_SOUNDS['aircraft-jet-whoosh'],
      ]);
      advanceClock(sim, 5);
      plane.status = 'landed';
      live.plays.length = 0;
      live.frame();
      expect(live.director.getTransportVoiceState().plays.at(-1)?.cueId).toBe('aircraft-chime');
      expect(live.plays.map((play) => play.name)).toEqual([
        TRANSPORT_CUE_SOUNDS['aircraft-chime'],
      ]);

      // Train and ship arrivals use their bell cues.
      advanceClock(sim, 5);
      train.status = 'dwelling';
      live.frame();
      expect(live.director.getTransportVoiceState().plays.at(-1)?.cueId).toBe('train-bell');
      advanceClock(sim, 5);
      ship.status = 'docked';
      live.frame();
      expect(live.director.getTransportVoiceState().plays.at(-1)?.cueId).toBe('ship-bell');

      // Engine loops for all three non-road kinds follow the live snapshot.
      advanceClock(sim, 5);
      plane.status = 'flying';
      live.frame();
      const loops = live.director.getTransportVoiceState().loops;
      expect(loops.length).toBeGreaterThanOrEqual(1);
      const families = new Set(loops.map((voice) => voice.profile.family));
      expect(families.has('aircraft')).toBe(true);
      expect(families.has('train') || families.has('ship')).toBe(true);
      // Road vehicles never enter the transport loop bank.
      expect(loops.some((voice) => voice.profile.family === ('road' as never))).toBe(false);

      // Truck departure still plays one truck cue only, with no transport cue.
      const tile = findFreeTile(sim);
      expect(sim.buildRoad(tile.x, tile.y)).toEqual({ ok: true });
      expect(sim.buyTruck(tile.x, tile.y)).toEqual({ ok: true });
      live.frame();
      const truck = sim.state.truck;
      if (!truck) throw new Error('Truck missing');
      const beforeTransportPlays = live.director.getTransportVoiceState().plays.length;
      advanceClock(sim, 5);
      truck.status = 'driving';
      live.plays.length = 0;
      live.frame();
      expect(live.plays.map((play) => play.name)).toEqual(['truckStart']);
      expect(live.director.getTransportVoiceState().plays.length).toBe(beforeTransportPlays);

      // Truck arrival plays truckArrive once too.
      advanceClock(sim, 5);
      truck.status = 'dwelling';
      live.plays.length = 0;
      live.frame();
      expect(live.plays.map((play) => play.name)).toEqual(['truckArrive']);
      expect(live.director.getTransportVoiceState().plays.length).toBe(beforeTransportPlays);
    } finally {
      live.restore();
    }
  });

  test('live sim events drive transport cues and skip the truck cue for non-road vehicles', async () => {
    const sim = Simulation.newGame(20261218);
    const live = await installLive(sim);
    restores.push(live.restore);
    try {
      const train = addVehicle(sim, 101, 'train', 'steam', 'idle');
      const ship = addVehicle(sim, 202, 'boat', 'cargo', 'idle');
      const plane = addVehicle(sim, 303, 'plane', 'jet', 'idle');
      addVehicle(sim, 404, 'truck', 'small_truck', 'idle');
      live.frame();

      // Event path without transport in the payload resolves the vehicle state.
      advanceClock(sim, 5);
      live.plays.length = 0;
      live.emit('vehicleDeparted', { vehicleId: train.id }, 10);
      expect(live.plays.map((play) => play.name)).toEqual(['buyTruck']);
      expect(live.plays[0].opts?.pitch).toBe(transportCueSound('train-horn').pitch);
      // No truckStart from the truck handler for a train.
      expect(live.plays.some((play) => play.name === 'truckStart')).toBe(false);

      // Explicit payload transport for ship and aircraft.
      advanceClock(sim, 5);
      live.plays.length = 0;
      live.emit('vehicleDeparted', { vehicleId: 900, transport: 'ship', vehicleClass: 'cargo' }, 11);
      expect(live.director.getTransportVoiceState().plays.at(-1)?.cueId).toBe('ship-horn');
      advanceClock(sim, 5);
      live.plays.length = 0;
      live.emit('vehicleArrived', { vehicleId: plane.id }, 12);
      expect(live.plays.map((play) => play.name)).toEqual([
        TRANSPORT_CUE_SOUNDS['aircraft-chime'],
      ]);

      // Stuck alert for a transport vehicle plays the transport warning, not truck alert.
      advanceClock(sim, 5);
      live.plays.length = 0;
      live.emit('vehicleStuck', { vehicleId: genId(plane), alert: 'blocked' }, 13);
      expect(live.director.getTransportVoiceState().plays.at(-1)?.cueId).toBe(
        'aircraft-warning',
      );
      expect(live.plays.map((play) => play.name)).toEqual(['alert']);
      expect(live.plays[0].opts?.pitch).toBe(transportCueSound('aircraft-warning').pitch);

      // A truck event keeps its existing truck cue and adds no transport cue.
      const before = live.director.getTransportVoiceState().plays.length;
      advanceClock(sim, 5);
      live.plays.length = 0;
      live.emit('vehicleDeparted', { vehicleId: 404, transport: 'truck' }, 14);
      expect(live.plays.map((play) => play.name)).toEqual(['truckStart']);
      expect(live.director.getTransportVoiceState().plays.length).toBe(before);

      // Duplicate event identity stays silent in the transport bank.
      advanceClock(sim, 5);
      live.plays.length = 0;
      live.emit('vehicleDeparted', { vehicleId: 901, transport: 'train' }, 15);
      const once = live.plays.length;
      live.emit('vehicleDeparted', { vehicleId: 901, transport: 'train' }, 15);
      expect(live.plays.length).toBe(once);
    } finally {
      live.restore();
    }
  });

  test('positional pan and distance follow the registered camera listener', async () => {
    const sim = Simulation.newGame(20261218);
    const live = await installLive(sim);
    restores.push(live.restore);
    try {
      const train = addVehicle(sim, 101, 'train', 'diesel', 'idle', { x: 20, y: 20 });
      live.frame();

      // Source position from the live sim state.
      const source = readVehicleSources(sim.state).find((entry) => entry.id === 'vehicle:101');
      expect(source).toBeDefined();
      if (!source) return;
      const kind = kindForTransport('train');

      // Camera directly at the source: center pan, full distance gain.
      let unregister = registerPositionalCamera(() =>
        listenerFromPose(source.x, source.y, source.z, 0),
      );
      advanceClock(sim, 5);
      live.plays.length = 0;
      live.emit('vehicleDeparted', { vehicleId: train.id }, 20);
      let play = live.director.getTransportVoiceState().plays.at(-1) as TransportCuePlay;
      expect(play.pan).toBeCloseTo(0, 9);
      expect(play.gain).toBeGreaterThan(0.2);
      const nearGain = play.gain;

      // Camera to the left of the source: negative pan.
      unregister();
      unregister = registerPositionalCamera(() =>
        listenerFromPose(source.x + 10, source.y, source.z, 0),
      );
      advanceClock(sim, 5);
      live.emit('vehicleArrived', { vehicleId: train.id }, 21);
      play = live.director.getTransportVoiceState().plays.at(-1) as TransportCuePlay;
      expect(play.pan).toBeLessThan(-0.1);

      // Camera far away: distance gain drops to zero and no cue is sent.
      unregister();
      unregister = registerPositionalCamera(() =>
        listenerFromPose(source.x + 1000, source.y, source.z, 0),
      );
      advanceClock(sim, 25);
      live.plays.length = 0;
      live.emit('vehicleDeparted', { vehicleId: train.id }, 40);
      play = live.director.getTransportVoiceState().plays.at(-1) as TransportCuePlay;
      expect(play.gain).toBe(0);
      expect(live.plays).toEqual([]);

      // The mix matches the pure positional math for the same listener.
      const listener = listenerFromPose(source.x + 10, source.y, source.z, 0);
      const expected = spatialFor(listener, source, kind);
      expect(expected.pan).toBeLessThan(-0.1);
      // The cue gain is the cue definition gain times the distance gain.
      expect(expected.gain).toBeCloseTo(1, 6);
      expect(nearGain).toBeGreaterThan(0.4);
      unregister();
    } finally {
      registerPositionalCamera(null);
      live.restore();
    }
  });

  test('transport host receives pan and gain and the bank gates follow pause, mute and hidden', async () => {
    const sim = Simulation.newGame(20261218);
    const live = await installLive(sim);
    restores.push(live.restore);
    try {
      const played: TransportCuePlay[] = [];
      const host: TransportCueHost = { playCue: (play) => played.push(play) };
      live.director.setTransportHost(host);
      const plane = addVehicle(sim, 303, 'plane', 'prop', 'idle');
      live.frame();

      // Paused: no cue and no loops while paused.
      advanceClock(sim, 5);
      plane.status = 'flying';
      const pausedFrame = live.director;
      pausedFrame.update(true);
      expect(played).toEqual([]);
      expect(live.director.getTransportVoiceState().loops).toEqual([]);

      // Resume with a fresh departure transition.
      advanceClock(sim, 5);
      plane.status = 'idle';
      pausedFrame.update(false);
      played.length = 0;
      advanceClock(sim, 5);
      plane.status = 'flying';
      live.plays.length = 0;
      pausedFrame.update(false);
      expect(played.length).toBe(1);
      expect(played[0].cueId).toBe('aircraft-prop-buzz');
      expect(played[0].pan).toBeGreaterThanOrEqual(-1);
      // The host takes over from engine.play fallback.
      expect(live.plays).toEqual([]);

      // Muted engine gate blocks cues and loops and spends the event key.
      const engine = live.engine as unknown as { isMuted: () => boolean };
      const originalMuted = engine.isMuted.bind(live.engine);
      engine.isMuted = () => true;
      advanceClock(sim, 5);
      plane.status = 'landed';
      pausedFrame.update(false);
      expect(played.length).toBe(1);
      expect(live.director.getTransportVoiceState().loops).toEqual([]);
      engine.isMuted = originalMuted;

      // After unmute a new transition plays.
      advanceClock(sim, 25);
      plane.status = 'flying';
      pausedFrame.update(false);
      expect(played.length).toBe(2);

      // Reset on load drops active cues and previous statuses.
      live.director.handleLoaded();
      expect(live.director.getTransportVoiceState().plays).toEqual([]);
      expect(live.director.getTransportVoiceState().activeCues).toBe(0);
      live.director.setTransportHost(null);
    } finally {
      live.restore();
    }
  });

  test('installAudio and director source contain the live wiring', () => {
    const install = read('../../src/audio/installAudio.ts')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(install).toMatch(/getInstalledAudioDirector/);
    expect(install).toMatch(/createTransportAudioHost/);
    expect(install).toMatch(/director\.setTransportHost\(/);
    expect(install).toMatch(/getAmbienceDestination\(\)/);
    const director = read('../../src/audio/director.ts')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(director).toMatch(/new TransportVoiceBank\(/);
    expect(director).toMatch(/handleSimEvent\(enriched\)/);
    expect(director).toMatch(/engineLoopsForSnapshot\(/);
    expect(director).toMatch(/getRegisteredPositionalCamera\(\)/);
  });
});

function genId(vehicle: Record<string, unknown>): number {
  return typeof vehicle.id === 'number' ? vehicle.id : 0;
}
