import { afterAll, describe, expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AmbienceWorld } from '../../src/audio/ambienceCues';
import {
  POSITIONAL_ZOOM_BOUNDS,
  ZOOM_FADE_SECONDS,
  cameraListenerSource,
  listenerFromPose,
  listenerFromRig,
  readVehicleSources,
  zoomFadeFactor,
} from '../../src/audio/positional';
import { PositionalMix, wirePositionalAudio } from '../../src/audio/positionalMix';
import type { Simulation } from '../../src/sim/simulation';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

// AUD-016 mocks ambienceCues with a small fake. Load the real cues and a fresh
// ambience module so these tests run the real AmbienceBeds graph in any order.
const realAmbienceCuesBase = (await import('../../src/audio/ambienceCues.ts?aud031=real')) as typeof import('../../src/audio/ambienceCues');
const realInstallAudioBase = (await import('../../src/audio/installAudio.ts?aud031=real')) as typeof import('../../src/audio/installAudio');
afterAll(() => {
  mock.module('../../src/audio/ambienceCues', () => realAmbienceCuesBase);
  mock.module('../../src/audio/installAudio', () => realInstallAudioBase);
});

async function loadAmbience(tag: string): Promise<typeof import('../../src/audio/ambience')> {
  const realCues = await import('../../src/audio/ambienceCues.ts?aud031=real');
  mock.module('../../src/audio/ambienceCues', () => realCues);
  return (await import(`../../src/audio/ambience.ts?aud031=${tag}`)) as typeof import('../../src/audio/ambience');
}

interface ParamCall {
  kind: 'set' | 'linear' | 'target' | 'cancel';
  value: number;
  time: number;
}

class TestParam {
  value = 0;
  calls: ParamCall[] = [];
  setValueAtTime(value: number, time: number): this {
    this.value = value;
    this.calls.push({ kind: 'set', value, time });
    return this;
  }
  linearRampToValueAtTime(value: number, time: number): this {
    this.value = value;
    this.calls.push({ kind: 'linear', value, time });
    return this;
  }
  exponentialRampToValueAtTime(value: number, time: number): this {
    this.value = value;
    this.calls.push({ kind: 'linear', value, time });
    return this;
  }
  setTargetAtTime(value: number, time: number, _tau: number): this {
    this.value = value;
    this.calls.push({ kind: 'target', value, time });
    return this;
  }
  cancelScheduledValues(time: number): this {
    this.calls.push({ kind: 'cancel', value: this.value, time });
    return this;
  }
  cancelAndHoldAtTime(time: number): this {
    this.calls.push({ kind: 'cancel', value: this.value, time });
    return this;
  }
}

class TestNode {
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  disconnect(): void {}
}

class TestGain extends TestNode {
  gain = new TestParam();
}

class TestOsc extends TestNode {
  type = 'sine';
  frequency = new TestParam();
  detune = new TestParam();
  start(_when: number): void {}
  stop(_when: number): void {}
}

class TestFilter extends TestNode {
  type: BiquadFilterType = 'lowpass';
  frequency = new TestParam();
  Q = new TestParam();
}

class TestPanner extends TestNode {
  pan = new TestParam();
}

class TestSource extends TestNode {
  buffer: unknown = null;
  loop = false;
  start(_when: number, _offset?: number): void {}
  stop(_when: number): void {}
}

class TestCtx {
  currentTime = 0;
  sampleRate = 48000;
  gains: TestGain[] = [];
  oscs: TestOsc[] = [];
  filters: TestFilter[] = [];
  panners: TestPanner[] = [];
  sources: TestSource[] = [];
  createGain(): TestGain {
    const g = new TestGain();
    this.gains.push(g);
    return g;
  }
  createOscillator(): TestOsc {
    const o = new TestOsc();
    this.oscs.push(o);
    return o;
  }
  createBiquadFilter(): TestFilter {
    const f = new TestFilter();
    this.filters.push(f);
    return f;
  }
  createStereoPanner(): TestPanner {
    const p = new TestPanner();
    this.panners.push(p);
    return p;
  }
  createBufferSource(): TestSource {
    const s = new TestSource();
    this.sources.push(s);
    return s;
  }
}

function flatWorld(size = 8): AmbienceWorld {
  return {
    mapSize: size,
    heights: new Array<number>(size * size).fill(1),
    tickInDay: 10,
    industries: [],
    towns: [],
    truck: { tile: { x: 1, y: 1 } },
  };
}

function truckSim() {
  // Fleet state: the live truck is a fleet vehicle in state.vehicles.
  const state = {
    mapSize: 8,
    heights: new Array<number>(64).fill(1),
    roads: [],
    tickInDay: 10,
    industries: [],
    towns: [],
    vehicles: [
      {
        id: 1,
        name: 'Truck 1',
        transport: 'truck',
        typeId: 'small_truck',
        status: 'idle',
        tile: { x: 1, y: 1 },
        path: [],
        pathIndex: 0,
        progress: 0,
        lastDir: { dx: 1, dy: 0 },
      },
    ],
  };
  const sim = {
    state,
    roadVersion: 0,
    structureVersion: 0,
    getTruckProfit: () => ({ paidBack: false }),
  } as unknown as Simulation;
  return { sim, state };
}

describe('AUD-031 live camera wiring and zoom fade', () => {
  test('camera pose includes the live rig zoom distance and zoom fade is smooth, monotone and silent at full zoom out', () => {
    expect(POSITIONAL_ZOOM_BOUNDS.minDistance).toBe(6);
    expect(POSITIONAL_ZOOM_BOUNDS.maxDistance).toBe(150);
    expect(zoomFadeFactor(POSITIONAL_ZOOM_BOUNDS.minDistance)).toBe(1);
    expect(zoomFadeFactor(POSITIONAL_ZOOM_BOUNDS.fadeStartDistance)).toBe(1);
    expect(zoomFadeFactor(POSITIONAL_ZOOM_BOUNDS.maxDistance)).toBe(0);
    expect(zoomFadeFactor(999)).toBe(0);
    expect(zoomFadeFactor(Number.NaN)).toBe(1);

    let previous = 1;
    for (const d of [40, 60, 80, 100, 120, 140, 150]) {
      const factor = zoomFadeFactor(d);
      expect(factor).toBeLessThanOrEqual(previous + 1e-9);
      expect(factor).toBeGreaterThanOrEqual(0);
      expect(factor).toBeLessThanOrEqual(1);
      previous = factor;
    }
    expect(zoomFadeFactor(100)).toBeGreaterThan(0);
    expect(zoomFadeFactor(100)).toBeLessThan(1);
    expect(ZOOM_FADE_SECONDS).toBeGreaterThan(0);

    const cameraWorld = (x: number, y: number, z: number) => ({
      position: { x, y, z },
    });
    const rig = {
      camera: cameraWorld(10, 20, 30),
      yaw: 0.4,
      pitch: 0.9,
      distance: 62,
      target: { x: 0, y: 0, z: 0 },
    };
    const listener = listenerFromRig(rig)!;
    expect(listener.distance).toBe(62);
    expect(listener.x).toBeCloseTo(10, 6);
    expect(listener.z).toBeCloseTo(30, 6);
    const provider = cameraListenerSource(rig);
    expect(provider()!.distance).toBe(62);
    rig.distance = 150;
    expect(provider()!.distance).toBe(150);
    rig.distance = 900;
    expect(provider()!.distance).toBe(150);
    rig.distance = 1;
    expect(provider()!.distance).toBe(6);

    // Explicit pose distance clamps to the rig range; omitted stays undefined for old callers.
    expect(listenerFromPose(0, 0, 0, 0, 300).distance).toBe(150);
    expect(listenerFromPose(0, 0, 0, 0, 2).distance).toBe(6);
    expect(listenerFromPose(0, 0, 0, 0).distance).toBeUndefined();

    // Top-down and follow still read the live rig distance.
    const top = listenerFromRig(rig, { view: 'topDown', following: true })!;
    expect(top.distance).toBe(6);
    rig.distance = 110;
    const follow = listenerFromRig(rig, { view: 'orbit', following: true })!;
    expect(follow.distance).toBe(110);
  });

  test('ambience beds fade smoothly with camera zoom and return when zooming in without touching gates', async () => {
    const { AmbienceBeds } = await loadAmbience('gates');
    const ctx = new TestCtx() as unknown as TestCtx & { createGain(): TestGain };
    const destination = { name: 'ambience-bus' };
    const beds = new AmbienceBeds({
      ctx: ctx as never,
      destination,
      noise: 'noise',
    });
    const world = flatWorld();
    beds.start(0);
    expect(beds.getZoomFactor(0)).toBe(1);
    // Zoom gain is the first created node and feeds the destination.
    const zoomGain = ctx.gains[0] as TestGain;
    expect(zoomGain.destinations).toEqual([destination]);
    expect(zoomGain.gain.value).toBe(1);

    // Zoom out to 100: factor fades smoothly from 1 toward the curve value.
    beds.update(world, 0.5, { x: 0, z: 0, distance: 100 });
    const target = zoomFadeFactor(100);
    expect(target).toBeGreaterThan(0);
    expect(target).toBeLessThan(1);
    expect(beds.getZoomFactor(0.5)).toBe(1);
    expect(beds.getZoomFactor(0.5 + ZOOM_FADE_SECONDS / 2)).toBeCloseTo((1 + target) / 2, 6);
    expect(beds.getZoomFactor(0.5 + ZOOM_FADE_SECONDS)).toBeCloseTo(target, 9);
    const ramp = zoomGain.gain.calls.filter((c) => c.kind === 'linear').at(-1);
    expect(ramp).toBeDefined();
    expect(ramp!.value).toBeCloseTo(target, 9);
    expect(ramp!.time).toBeCloseTo(0.5 + ZOOM_FADE_SECONDS, 9);

    // Full zoom out fades to complete silence.
    ctx.currentTime = 1;
    beds.update(world, 1, { x: 0, z: 0, distance: 150 });
    expect(beds.getZoomFactor(1 + ZOOM_FADE_SECONDS)).toBe(0);
    expect(beds.getZoomFactor(1 + ZOOM_FADE_SECONDS / 2)).toBeCloseTo(target / 2, 6);
    const silenceRamp = zoomGain.gain.calls.filter((c) => c.kind === 'linear').at(-1);
    expect(silenceRamp!.value).toBe(0);

    // Zoom back in: levels return smoothly to full.
    ctx.currentTime = 2;
    beds.update(world, 2, { x: 0, z: 0, distance: 30 });
    expect(beds.getZoomFactor(2)).toBe(0);
    expect(beds.getZoomFactor(2 + ZOOM_FADE_SECONDS / 2)).toBeCloseTo(0.5, 6);
    expect(beds.getZoomFactor(2 + ZOOM_FADE_SECONDS)).toBe(1);

    // Mute, hidden-tab and pause gates are separate and are never changed by zoom.
    beds.setMuted(true);
    expect(beds.isMuted()).toBe(true);
    expect(beds.getGateTarget()).toBe(0);
    beds.setMuted(false);
    expect(beds.isMuted()).toBe(false);
    expect(beds.getGateTarget()).toBe(1);
    beds.setHidden(true);
    expect(beds.isHidden()).toBe(true);
    expect(beds.getGateTarget()).toBe(0);
    beds.setHidden(false);
    expect(beds.isHidden()).toBe(false);
    beds.setPaused(true, 3);
    expect(beds.isPaused()).toBe(true);
    expect(beds.isRunning()).toBe(false);
    beds.setPaused(false, 3);
    expect(beds.isPaused()).toBe(false);
    expect(beds.isRunning()).toBe(true);
    // Saved settings and music are not part of this module at all.
    const src = stripComments(read('../../src/audio/ambience.ts'));
    expect(src).not.toMatch(/setMusicVolume|setSfxVolume|setAmbienceVolume|setPreset|setMusicTrack|setMuted\(.*zoom/);
  });

  test('moving the live camera away lowers source gain and zoom fades positional world cues', () => {
    const ctx = new TestCtx() as unknown as ConstructorParameters<typeof PositionalMix>[0]['ctx'];
    const destination = { name: 'world-bus' };
    const { sim, state } = truckSim();
    const source = readVehicleSources(state)[0];
    expect(source).toBeDefined();
    const listener = listenerFromPose(source.x, source.y, source.z, 0, 30);
    const mix = new PositionalMix({
      ctx,
      destination,
      listener,
    });
    mix.updateFromState(state);
    expect(mix.getChannelCount()).toBe(1);
    const nearGain = mix.getMix(source.id)!.gain;
    expect(nearGain).toBeGreaterThan(0.5);
    expect(mix.getZoomFactor()).toBe(1);

    // Move the camera away from the source: distance attenuation lowers gain.
    const moved = listenerFromPose(source.x + 15, source.y, source.z, 0, 30);
    mix.setListener(moved);
    mix.updateFromState(state);
    const movedGain = mix.getMix(source.id)!.gain;
    expect(movedGain).toBeLessThan(nearGain);
    expect(movedGain).toBeGreaterThan(0);

    // Zooming out fades the same source smoothly toward silence.
    const zoomed = listenerFromPose(moved.x, moved.y, moved.z, 0, 100);
    mix.setListener(zoomed);
    mix.updateFromState(state);
    const zoomedGain = mix.getMix(source.id)!.gain;
    expect(zoomedGain).toBeLessThan(movedGain);
    expect(zoomedGain).toBeGreaterThan(0);
    expect(mix.getZoomFactor()).toBeCloseTo(zoomFadeFactor(100), 9);

    // Full zoom out silences positional channels.
    mix.setListener(listenerFromPose(moved.x, moved.y, moved.z, 0, 150));
    mix.updateFromState(state);
    expect(mix.getZoomFactor()).toBe(0);
    expect(mix.getChannelCount()).toBe(0);
    expect(mix.getMix(source.id)).toBeNull();

    // Zoom changes use the existing smoothing path, not a hard switch.
    const gainParam = ctx.gains[0].gain as unknown as TestParam;
    expect(gainParam.calls.some((c) => c.kind === 'target')).toBe(true);

    // Zoom back near returns source gain.
    mix.setListener(moved);
    mix.updateFromState(state);
    expect(mix.getZoomFactor()).toBe(1);
    expect(mix.getChannelCount()).toBe(1);
    expect(mix.getMix(source.id)!.gain).toBeCloseTo(movedGain, 6);

    // wirePositionalAudio reads the camera listener pose including distance.
    let zoom = 30;
    const wiring = wirePositionalAudio(sim, {
      camera: () => listenerFromPose(source.x, source.y, source.z, 0, zoom),
      host: { ctx, destination, isMuted: () => false, isHidden: () => false, isPaused: () => false },
      autoStart: false,
    });
    wiring.update();
    const wiringMix = wiring.mix()!;
    expect(wiringMix.getZoomFactor()).toBe(1);
    zoom = 150;
    wiring.update();
    expect(wiringMix.getZoomFactor()).toBe(0);
    expect(wiringMix.getChannelCount()).toBe(0);
    wiring.stop();
  });

  test('main.ts wires the live camera listener through the audio controller', () => {
    const main = stripComments(read('../../src/main.ts'));
    expect(main).toMatch(/import\s*\{[^}]*wireAudio[^}]*\}\s*from\s*'\.\/app\/wiring\/audio';/);
    expect(main).toMatch(/import\s*\{[^}]*wireLiveCamera[^}]*\}\s*from\s*'\.\/app\/wiring\/audio';/);
    expect(main).toContain('wireLiveCamera(renderer.rig, () => liveView);');
    expect(main).toContain('const sim = Simulation.newGame();\nwireAudio(sim);');
    expect(main.indexOf('wireLiveCamera(renderer.rig, () => liveView);')).toBeLessThan(
      main.indexOf('wireAudio(sim);'),
    );
    expect(main).not.toMatch(/from\s*'\.\/audio\//);
    const wiringSrc = stripComments(read('../../src/app/wiring/audio.ts'));
    expect(wiringSrc).toMatch(/export function wireLiveCamera\(/);
    expect(wiringSrc).toContain('cameraListenerSource(rig, follow)');
    expect(wiringSrc).toContain("return viewState()?.view ?? 'orbit';");
    expect(wiringSrc).toContain('return viewState()?.following ?? false;');
    expect(wiringSrc).toContain('registerPositionalCamera(cameraListener)');
    expect(wiringSrc.indexOf('cameraListenerSource(rig, follow)')).toBeLessThan(
      wiringSrc.indexOf('registerPositionalCamera(cameraListener)'),
    );
    expect(wiringSrc).toContain('getInstalledAudioEngine');
    expect(wiringSrc).toContain('getAmbienceDestination');
    expect(wiringSrc).toContain('onContextCreated');
  });

  test('wireAudio builds the positional mix and ambience beds against the installed engine by default', async () => {
    const realInstall = await import('../../src/audio/installAudio.ts?aud031=real');
    await loadAmbience('live');
    const installed: unknown[] = [];
    const destination = { name: 'engine-ambience-bus' };
    const ctx = new TestCtx();
    const engineState = { muted: false, hidden: false, paused: false, ctx: null as TestCtx | null };
    const engine = {
      onContextCreated: null as ((ctx: unknown) => void) | null,
      get ctx() {
        return engineState.ctx;
      },
      getAmbienceDestination: () => destination,
      isMuted: () => engineState.muted,
      isHidden: () => engineState.hidden,
      isPaused: () => engineState.paused,
    };
    mock.module('../../src/audio/installAudio', () => ({
      ...realInstall,
      installAudio: (sim: unknown) => {
        installed.push(sim);
      },
      getInstalledAudioEngine: () => engine,
    }));
    try {
      const wiring = await import('../../src/app/wiring/audio.ts?aud031=live');
      const { sim, state } = truckSim();
      let zoom = 30;
      const source = readVehicleSources(state)[0];
      let cameraPose = listenerFromPose(source.x, source.y, source.z, 0, zoom);
      wiring.wireAudio(sim, {
        camera: () => cameraPose,
        engine,
        autoStart: false,
      });
      expect(installed).toEqual([sim]);
      // No AudioContext exists yet: positional wiring is ready, mix waits for the context.
      expect(wiring.getAudioPositionalWiring()).not.toBeNull();
      expect(wiring.getAudioPositionalWiring()!.mix()).toBeNull();
      expect(wiring.getAmbienceBeds()).toBeNull();

      // First user gesture creates the AudioContext and calls onContextCreated.
      engineState.ctx = ctx;
      engine.onContextCreated?.(ctx);
      const liveWiring = wiring.getAudioPositionalWiring()!;
      expect(liveWiring.mix()).not.toBeNull();
      expect(wiring.getAmbienceBeds()).not.toBeNull();
      // The default host uses the installed engine ambience bus and gates.
      const mix = liveWiring.mix()!;
      liveWiring.update();
      expect(mix.getChannelCount()).toBe(1);
      expect(mix.getZoomFactor()).toBe(1);
      const liveBeds = wiring.getAmbienceBeds()!;
      expect(liveBeds.isRunning()).toBe(false); // autoStart false
      liveBeds.start(0);
      expect(liveBeds.isRunning()).toBe(true);
      // The ambience beds also read the live camera distance.
      let ambienceZoom = 30;
      const world = flatWorld();
      wiring.getAmbienceBeds()!.update(world, 0, { x: 0, z: 0, distance: ambienceZoom });
      expect(wiring.getAmbienceBeds()!.getZoomFactor(0)).toBe(1);
      ambienceZoom = 150;
      wiring.getAmbienceBeds()!.update(world, 1, { x: 0, z: 0, distance: ambienceZoom });
      expect(wiring.getAmbienceBeds()!.getZoomFactor(1 + ZOOM_FADE_SECONDS)).toBe(0);

      // Move camera farther and zoom out: positional gain falls and goes silent at 150.
      cameraPose = listenerFromPose(source.x + 12, source.y, source.z, 0, 100);
      liveWiring.update();
      expect(mix.getZoomFactor()).toBeCloseTo(zoomFadeFactor(100), 9);
      cameraPose = listenerFromPose(source.x + 12, source.y, source.z, 0, 150);
      liveWiring.update();
      expect(mix.getChannelCount()).toBe(0);

      // Engine mute/hidden/pause gates still act on the positional mix and beds unchanged by zoom.
      engineState.muted = true;
      cameraPose = listenerFromPose(source.x, source.y, source.z, 0, 30);
      liveWiring.update();
      expect(liveWiring.snapshot().silent).toBe(true);
      expect(mix.getChannelCount()).toBe(0);
      wiring.updateAmbienceBeds(2);
      expect(wiring.getAmbienceBeds()!.isMuted()).toBe(true);
      expect(wiring.getAmbienceBeds()!.getGateTarget()).toBe(0);
      engineState.muted = false;
      liveWiring.update();
      wiring.updateAmbienceBeds(2);
      expect(mix.getChannelCount()).toBe(1);
      expect(mix.getZoomFactor()).toBe(1);
      expect(wiring.getAmbienceBeds()!.isMuted()).toBe(false);
      expect(wiring.getAmbienceBeds()!.getGateTarget()).toBe(1);
      engineState.hidden = true;
      wiring.updateAmbienceBeds(2);
      expect(wiring.getAmbienceBeds()!.isHidden()).toBe(true);
      expect(wiring.getAmbienceBeds()!.getGateTarget()).toBe(0);
      expect(wiring.getAmbienceBeds()!.getZoomFactor(2 + ZOOM_FADE_SECONDS)).toBe(1);
      engineState.hidden = false;
      wiring.updateAmbienceBeds(2);
      expect(wiring.getAmbienceBeds()!.isHidden()).toBe(false);
      expect(wiring.getAmbienceBeds()!.getGateTarget()).toBe(1);
      expect(wiring.getAmbienceBeds()!.getZoomFactor(2 + ZOOM_FADE_SECONDS)).toBe(1);
      engineState.paused = true;
      wiring.updateAmbienceBeds(2);
      expect(wiring.getAmbienceBeds()!.isPaused()).toBe(true);
      expect(wiring.getAmbienceBeds()!.getZoomFactor(2 + ZOOM_FADE_SECONDS)).toBe(1);
      engineState.paused = false;
      wiring.updateAmbienceBeds(2);
      expect(wiring.getAmbienceBeds()!.isPaused()).toBe(false);
      liveWiring.stop();
      wiring.getAmbienceBeds()?.stop();
    } finally {
      mock.module('../../src/audio/installAudio', () => realInstall);
    }
  });
});
