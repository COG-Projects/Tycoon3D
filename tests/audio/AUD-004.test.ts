import { afterAll, describe, expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import {
  POSITIONAL_BOUNDS,
  TOP_DOWN_LISTENER_YAW,
  VEHICLE_KIND_TUNINGS,
  cameraListenerSource,
  kindForTransport,
  listenerFromPose,
  listenerFromRig,
  readVehicleSources,
  spatialFor,
  type ListenerPose,
  type VehicleSourceState,
} from '../../src/audio/positional';
import {
  POSITIONAL_MIX_BOUNDS,
  PositionalMix,
  getRegisteredPositionalCamera,
  registerPositionalCamera,
  wirePositionalAudio,
  type MixContextLike,
  type MixGainLike,
  type MixPannerLike,
  type MixParamLike,
  type PositionalHost,
} from '../../src/audio/positionalMix';
import { CameraRig } from '../../src/render/cameraRig';
import { CameraFollowController, createCameraFollowController } from '../../src/render/core/cameraFollow';
import { tileCenterX, tileCenterZ } from '../../src/render/coords';
import { Simulation } from '../../src/sim/simulation';

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

// AUD-004 mocks installAudio below. Restore the real module when this file ends
// so later test files never see the stub, regardless of test file order.
const realInstallAudio = (await import('../../src/audio/installAudio.ts?aud004=real')) as typeof import('../../src/audio/installAudio');
afterAll(() => {
  mock.module('../../src/audio/installAudio', () => realInstallAudio);
});
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

const SIZE = 8;

// --- Fakes -------------------------------------------------------------------

class FakeParam implements MixParamLike {
  value = 0;
  calls: Array<{ value: number; time: number; constant: number }> = [];

  setTargetAtTime(value: number, time: number, constant: number): this {
    this.value = value;
    this.calls.push({ value, time, constant });
    return this;
  }
}

class FakeGain implements MixGainLike {
  readonly gain = new FakeParam();
  connections: unknown[] = [];
  disconnected = false;

  connect(destination: unknown): this {
    this.connections.push(destination);
    return this;
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

class FakePanner implements MixPannerLike {
  readonly pan = new FakeParam();
  connections: unknown[] = [];
  disconnected = false;

  connect(destination: unknown): this {
    this.connections.push(destination);
    return this;
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

class FakeCtx implements MixContextLike {
  currentTime = 2;
  gains: FakeGain[] = [];
  panners: FakePanner[] = [];
  panAvailable = true;

  createGain(): FakeGain {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }

  createStereoPanner = (): FakePanner => {
    if (!this.panAvailable) throw new Error('no panner');
    const p = new FakePanner();
    this.panners.push(p);
    return p;
  };
}

function hostWith(ctx: FakeCtx, flags: { muted?: boolean; hidden?: boolean; paused?: boolean } = {}) {
  const state = { muted: flags.muted ?? false, hidden: flags.hidden ?? false, paused: flags.paused ?? false };
  const destination = { name: 'sfx-bus' };
  const host: PositionalHost = {
    ctx,
    destination,
    isMuted: () => state.muted,
    isHidden: () => state.hidden,
    isPaused: () => state.paused,
  };
  return { host, state, destination };
}

function flatState(): VehicleSourceState {
  return { mapSize: SIZE, heights: new Array<number>(SIZE * SIZE).fill(2), vehicles: [] };
}

// The live truck is a fleet vehicle in state.vehicles, identified by its fleet id.
function truckAt(x: number, y: number, over: Record<string, unknown> = {}) {
  return vehicleAt(1, 'truck', x, y, over);
}

function vehicleAt(id: number, transport: string, x: number, y: number, over: Record<string, unknown> = {}) {
  return {
    id,
    transport,
    status: 'idle',
    tile: { x, y },
    path: [],
    pathIndex: 0,
    progress: 0,
    ...over,
  };
}

function cameraWorld(x: number, y: number, z: number): { x: number; y: number; z: number } {
  return { x, y, z };
}

describe('positional math (AUD-004)', () => {
  test('pan follows camera left and right and stays bounded', () => {
    // Yaw 0 looks north (-Z), so east (+X) is on the right and west is on the left.
    const listener = listenerFromPose(0, 0, 0, 0);
    const east = spatialFor(listener, { x: 20, y: 0, z: 0 }, 'road');
    const west = spatialFor(listener, { x: -20, y: 0, z: 0 }, 'road');
    const north = spatialFor(listener, { x: 0, y: 0, z: -20 }, 'road');
    const south = spatialFor(listener, { x: 0, y: 0, z: 20 }, 'road');
    expect(east.pan).toBeGreaterThan(0.5);
    expect(west.pan).toBeLessThan(-0.5);
    expect(north.pan).toBeCloseTo(0, 6);
    expect(south.pan).toBeCloseTo(0, 6);
    expect(east.pan).toBeCloseTo(-west.pan, 9);

    // Turning the camera to the right (yaw -PI/2 looks east) swaps left and right.
    const turned = listenerFromPose(0, 0, 0, -Math.PI / 2);
    expect(spatialFor(turned, { x: 20, y: 0, z: 0 }, 'road').pan).toBeCloseTo(0, 6);
    expect(spatialFor(turned, { x: 0, y: 0, z: 20 }, 'road').pan).toBeGreaterThan(0.5);

    // Extreme positions clamp to [-1, 1] and non-finite input never gives NaN.
    for (const x of [-500, -20, -1, 0, 1, 20, 500]) {
      const mix = spatialFor(listener, { x, y: 0, z: 1 }, 'road');
      expect(mix.pan).toBeGreaterThanOrEqual(POSITIONAL_BOUNDS.minPan);
      expect(mix.pan).toBeLessThanOrEqual(POSITIONAL_BOUNDS.maxPan);
    }
    const bad = spatialFor({ ...listener, rightX: Number.NaN, rightZ: Number.NaN }, { x: 5, y: 0, z: 0 }, 'road');
    expect(Number.isFinite(bad.pan)).toBe(true);
    expect(Number.isFinite(bad.gain)).toBe(true);
  });

  test('distance attenuates the gain smoothly and goes silent at max distance', () => {
    const listener = listenerFromPose(0, 0, 0, 0);
    const tuning = VEHICLE_KIND_TUNINGS.road;
    let last = Number.POSITIVE_INFINITY;
    for (const d of [0, 1, tuning.refDistance, 15, 30, 50, 70, 80, 84.99]) {
      const mix = spatialFor(listener, { x: 0, y: 0, z: -d }, 'road');
      expect(mix.gain).toBeGreaterThanOrEqual(0);
      expect(mix.gain).toBeLessThanOrEqual(1);
      expect(mix.gain).toBeLessThanOrEqual(last + 1e-12);
      expect(mix.audible).toBe(true);
      last = mix.gain;
    }
    expect(spatialFor(listener, { x: 0, y: 0, z: 0 }, 'road').gain).toBeCloseTo(tuning.level, 9);
    expect(spatialFor(listener, { x: 0, y: 0, z: -tuning.refDistance }, 'road').gain).toBeCloseTo(tuning.level, 9);
    expect(spatialFor(listener, { x: 0, y: 0, z: -tuning.refDistance * 2 }, 'road').gain).toBeLessThan(tuning.level);
    const atMax = spatialFor(listener, { x: 0, y: 0, z: -tuning.maxDistance }, 'road');
    expect(atMax.gain).toBe(0);
    expect(atMax.audible).toBe(false);
    const far = spatialFor(listener, { x: 0, y: 0, z: -1000 }, 'road');
    expect(far.gain).toBe(0);
    expect(far.audible).toBe(false);
    expect(far.pan).toBeGreaterThanOrEqual(-1);
    expect(far.pan).toBeLessThanOrEqual(1);
    // A closer source is louder than the same distance straight above it only by distance, not by pan.
    expect(spatialFor(listener, { x: 10, y: 0, z: 0 }, 'road').distance).toBeCloseTo(10, 9);

    // Air carries farther than road at the same distance; each kind has its own tuning.
    const d = 40;
    const gains = Object.keys(VEHICLE_KIND_TUNINGS).map(
      (kind) => spatialFor(listener, { x: 0, y: 0, z: -d }, kind as keyof typeof VEHICLE_KIND_TUNINGS).gain,
    );
    for (const gain of gains) expect(gain).toBeGreaterThan(0);
    expect(gains[3]).toBeGreaterThan(gains[0]);
    for (const tuning of Object.values(VEHICLE_KIND_TUNINGS)) {
      expect(tuning.maxDistance).toBeGreaterThan(tuning.refDistance);
      expect(tuning.rolloff).toBeGreaterThan(0);
      expect(tuning.level).toBeGreaterThan(0);
      expect(tuning.level).toBeLessThanOrEqual(1);
      expect(tuning.panWidth).toBeGreaterThan(0);
      expect(tuning.panWidth).toBeLessThanOrEqual(1);
    }
  });

  test('rail, water and air vehicles are read as positioned sources next to road vehicles', () => {
    expect(kindForTransport('truck')).toBe('road');
    expect(kindForTransport('train')).toBe('rail');
    expect(kindForTransport('boat')).toBe('water');
    expect(kindForTransport('plane')).toBe('air');
    expect(kindForTransport('nope')).toBe('road');
    expect(kindForTransport(null)).toBe('road');

    const state = flatState();
    state.vehicles = [
      vehicleAt(1, 'truck', 2, 2),
      vehicleAt(5, 'truck', 3, 2),
      vehicleAt(6, 'train', 4, 3),
      vehicleAt(7, 'boat', 1, 4),
      vehicleAt(8, 'plane', 5, 5),
    ];
    const sources = readVehicleSources(state);
    expect(sources.map((s) => s.id)).toEqual(['vehicle:1', 'vehicle:5', 'vehicle:6', 'vehicle:7', 'vehicle:8']);
    expect(sources.map((s) => s.kind)).toEqual(['road', 'road', 'rail', 'water', 'air']);
    expect(sources[0].x).toBeCloseTo(tileCenterX(2, SIZE), 9);
    expect(sources[0].z).toBeCloseTo(tileCenterZ(2, SIZE), 9);
    // Water sits at the water line, air sits high above the tile.
    const water = sources.find((s) => s.kind === 'water')!;
    const air = sources.find((s) => s.kind === 'air')!;
    const road = sources.find((s) => s.id === 'vehicle:1')!;
    expect(water.y).toBeLessThan(road.y);
    expect(air.y).toBeGreaterThan(road.y + 5);

    // A moving vehicle is interpolated along its leg and marked moving; a bad path falls back to the tile.
    state.vehicles = [
      vehicleAt(1, 'truck', 1, 1, {
        status: 'driving',
        path: [
          { x: 1, y: 1 },
          { x: 3, y: 1 },
        ],
        pathIndex: 0,
        progress: 0.5,
      }),
    ];
    const moving = readVehicleSources(state)[0];
    expect(moving.moving).toBe(true);
    expect(moving.x).toBeCloseTo(tileCenterX(2, SIZE), 9);
    state.vehicles = [vehicleAt(1, 'truck', 1, 1, { status: 'driving', path: [{ x: 1, y: 1 }], pathIndex: 0, progress: 0.5 })];
    expect(readVehicleSources(state)[0].x).toBeCloseTo(tileCenterX(1, SIZE), 9);

    // A legacy truck-only state has no fleet vehicles, so it gives no sources.
    const legacyOnly: VehicleSourceState = {
      ...flatState(),
      truck: { id: 1, status: 'idle', tile: { x: 2, y: 2 } },
    };
    expect(readVehicleSources(legacyOnly)).toEqual([]);

    // Missing state, empty fleets and a big fleet stay safe and capped.
    expect(readVehicleSources(null)).toEqual([]);
    expect(readVehicleSources({})).toEqual([]);
    const big = flatState();
    big.vehicles = Array.from({ length: 100 }, (_, i) => vehicleAt(i + 1, 'train', i % SIZE, Math.floor(i / SIZE) % SIZE));
    expect(readVehicleSources(big).length).toBe(POSITIONAL_BOUNDS.maxSources);
    // Reading never changes the state.
    const before = JSON.stringify(state);
    readVehicleSources(state);
    expect(JSON.stringify(state)).toBe(before);
  });
});

describe('camera listener', () => {
  function makeRig(): CameraRig {
    const camera = new THREE.PerspectiveCamera(45, 1280 / 720, 0.1, 800);
    return new CameraRig(camera);
  }

  function makeFollowSim(x: number, y: number): { sim: Simulation; setTruck: (tx: number, ty: number) => void } {
    // Real fleet state: a bought truck becomes a fleet vehicle in state.vehicles.
    const sim = Simulation.newGame(11);
    sim.state.mapSize = SIZE;
    sim.state.heights = new Array<number>(SIZE * SIZE).fill(2);
    sim.state.roads = new Array<boolean>(SIZE * SIZE).fill(false);
    sim.state.roads[y * SIZE + x] = true;
    sim.state.money = 1_000_000;
    const bought = sim.buyTruck(x, y);
    if (!bought.ok) throw new Error(`buyTruck failed: ${bought.error}`);
    return {
      sim,
      setTruck: (tx, ty) => {
        const truck = sim.state.vehicles.find((vehicle) => vehicle.transport === 'truck');
        if (!truck) throw new Error('Truck fleet vehicle missing');
        truck.tile = { x: tx, y: ty };
      },
    };
  }

  test('listener reads the live camera in orbit, follow and top-down modes', () => {
    const rig = makeRig();
    const controller: CameraFollowController = createCameraFollowController(rig);
    const { sim, setTruck } = makeFollowSim(2, 2);

    // Orbit: listener sits at the camera position with its yaw axes.
    const orbit = listenerFromRig(rig)!;
    expect(orbit.x).toBeCloseTo(rig.camera.position.x, 6);
    expect(orbit.y).toBeCloseTo(rig.camera.position.y, 6);
    expect(orbit.z).toBeCloseTo(rig.camera.position.z, 6);
    expect(orbit.rightX).toBeCloseTo(Math.cos(rig.yaw), 9);
    expect(orbit.rightZ).toBeCloseTo(-Math.sin(rig.yaw), 9);
    expect(orbit.forwardX).toBeCloseTo(-Math.sin(rig.yaw), 9);
    expect(orbit.forwardZ).toBeCloseTo(-Math.cos(rig.yaw), 9);

    // Yaw change turns the listener.
    rig.yaw = 1.1;
    rig.zoomBy(-10);
    const turned = listenerFromRig(rig)!;
    expect(turned.forwardX).toBeCloseTo(-Math.sin(1.1), 9);
    expect(turned.x).toBeCloseTo(rig.camera.position.x, 6);
    expect(Math.hypot(turned.rightX, turned.rightZ)).toBeCloseTo(1, 9);

    // Follow: the listener moves with the followed truck.
    rig.yaw = Math.PI / 4;
    controller.followVehicle(null);
    controller.update(sim, 0.1);
    const first = listenerFromRig(rig, controller)!;
    expect(controller.following).toBe(true);
    expect(first.x).toBeCloseTo(rig.camera.position.x, 6);
    expect(first.z).toBeCloseTo(rig.camera.position.z, 6);
    setTruck(6, 5);
    for (let i = 0; i < 20; i += 1) controller.update(sim, 0.25);
    const followed = listenerFromRig(rig, controller)!;
    expect(followed.x).toBeCloseTo(rig.camera.position.x, 6);
    expect(followed.x).toBeGreaterThan(first.x + 1);
    expect(followed.z).toBeGreaterThan(first.z + 1);
    expect(Math.abs(rig.target.x - tileCenterX(6, SIZE))).toBeLessThan(0.05);
    expect(Math.abs(rig.target.z - tileCenterZ(5, SIZE))).toBeLessThan(0.05);

    // Top-down: north-up listener (yaw 0) directly above the followed truck, still moving with it.
    controller.enterTopDown();
    controller.update(sim, 0.1);
    const top = listenerFromRig(rig, controller)!;
    expect(TOP_DOWN_LISTENER_YAW).toBe(0);
    expect(top.rightX).toBeCloseTo(1, 9);
    expect(top.rightZ).toBeCloseTo(0, 9);
    expect(top.forwardX).toBeCloseTo(0, 9);
    expect(top.forwardZ).toBeCloseTo(-1, 9);
    expect(top.x).toBeCloseTo(rig.camera.position.x, 6);
    expect(top.z).toBeCloseTo(rig.camera.position.z, 6);
    expect(top.x).toBeCloseTo(rig.target.x, 6);
    // Near-vertical camera sits just south of the target so north stays up on screen.
    expect(top.z - rig.target.z).toBeGreaterThan(0.2);
    expect(top.z - rig.target.z).toBeLessThan(1.5);
    expect(top.y).toBeGreaterThan(rig.target.y + rig.distance * 0.9);
    setTruck(1, 1);
    for (let i = 0; i < 20; i += 1) controller.update(sim, 0.25);
    const topMoved = listenerFromRig(rig, controller)!;
    expect(topMoved.x).toBeLessThan(top.x - 1);
    expect(topMoved.z).toBeLessThan(top.z - 1);
    expect(topMoved.rightX).toBeCloseTo(1, 9);

    // Back to free orbit: yaw comes back from the rig.
    controller.stopFollow();
    controller.enterOrbit();
    rig.yaw = 0.4;
    const free = listenerFromRig(rig, controller)!;
    expect(free.forwardX).toBeCloseTo(-Math.sin(0.4), 9);
    expect(free.x).toBeCloseTo(rig.camera.position.x, 6);

    // Provider reads the live rig every call.
    const provider = cameraListenerSource(rig, controller);
    const beforeMove = provider()!;
    rig.setTarget(rig.target.x + 4, rig.target.z);
    const afterMove = provider()!;
    expect(afterMove.x).toBeCloseTo(rig.camera.position.x, 6);
    expect(afterMove.z).toBeCloseTo(rig.camera.position.z, 6);
    expect(afterMove.x).not.toBeCloseTo(beforeMove.x, 3);

    // Bad rigs give no listener.
    expect(listenerFromRig(null)).toBeNull();
    expect(listenerFromRig(undefined)).toBeNull();
    expect(listenerFromRig({ camera: { position: cameraWorld(Number.NaN, 0, 0) } })).toBeNull();
    // A rig without a camera position falls back to the orbit formula around its target.
    const fallback = listenerFromRig({ target: { x: 2, y: 1, z: 3 }, yaw: 0, pitch: Math.PI / 4, distance: 10 })!;
    expect(fallback.x).toBeCloseTo(2, 6);
    expect(fallback.y).toBeCloseTo(1 + Math.sin(Math.PI / 4) * 10, 6);
    expect(fallback.z).toBeCloseTo(3 + Math.cos(Math.PI / 4) * 10, 6);
  });
});

describe('positional mix runtime', () => {
  test('sets pan and gain on vehicle channels in the existing destination, and fades removed vehicles', () => {
    const ctx = new FakeCtx();
    const destination = { name: 'sfx-bus' };
    const mix = new PositionalMix({ ctx, destination, listener: listenerFromPose(0, 10, 0, 0) });
    const listener = listenerFromPose(tileCenterX(3.5, SIZE), 10, tileCenterZ(2, SIZE), 0);
    mix.setListener(listener);
    const state = flatState();
    state.vehicles = [truckAt(2, 2)]; // west of the listener
    mix.updateFromState(state);
    expect(mix.getChannelCount()).toBe(1);
    const truckGain = ctx.gains[0];
    const truckPanner = ctx.panners[0];

    // Each channel is gain -> stereo panner -> existing destination (single audio graph).
    expect(truckGain.connections).toEqual([truckPanner]);
    expect(truckPanner.connections).toEqual([destination]);
    const left = mix.getMix('vehicle:1')!;
    expect(left.pan).toBeLessThan(-0.1);
    expect(left.gain).toBeGreaterThan(0);
    expect(truckGain.gain.value).toBeCloseTo(left.gain, 9);
    expect(truckPanner.pan.value).toBeCloseTo(left.pan, 9);
    expect(truckGain.gain.calls.length).toBeGreaterThan(0);
    expect(truckGain.gain.calls[0].constant).toBeCloseTo(POSITIONAL_MIX_BOUNDS.defaultSmoothingSeconds, 9);

    // Adding a train east of the listener pans it right; all channels feed the one destination.
    state.vehicles = [truckAt(2, 2), vehicleAt(5, 'train', 5, 2), vehicleAt(6, 'plane', 1, 2)];
    mix.updateFromState(state);
    expect(mix.getChannelCount()).toBe(3);
    for (const gain of ctx.gains) expect(ctx.panners.includes(gain.connections[0] as FakePanner)).toBe(true);
    for (const panner of ctx.panners) expect(panner.connections).toEqual([destination]);
    expect(mix.getMix('vehicle:5')!.pan).toBeGreaterThan(0.1);

    // Moving the listener west of the truck flips the pan.
    mix.setListener(listenerFromPose(tileCenterX(0, SIZE), 10, tileCenterZ(2, SIZE), 0));
    mix.updateFromState(state);
    expect(mix.getMix('vehicle:1')!.pan).toBeGreaterThan(0.1);
    expect(mix.getMix('vehicle:5')!.pan).toBeGreaterThan(0.1);

    // A removed vehicle channel ramps to 0 and is disconnected.
    state.vehicles = [vehicleAt(5, 'train', 5, 2), vehicleAt(6, 'plane', 1, 2)];
    mix.updateFromState(state);
    expect(mix.getChannelCount()).toBe(2);
    expect(mix.getMix('vehicle:1')).toBeNull();
    expect(truckGain.gain.value).toBe(0);
    expect(truckGain.disconnected).toBe(true);
    expect(truckPanner.disconnected).toBe(true);

    // Far vehicles get no channel; back in range they come back.
    mix.setListener(listenerFromPose(-500, 0, -500, 0));
    mix.updateFromState(state);
    expect(mix.getChannelCount()).toBe(0);
    expect(mix.getMix('vehicle:5')).toBeNull();
    mix.setListener(listenerFromPose(tileCenterX(0, SIZE), 5, tileCenterZ(0, SIZE), 0));
    mix.updateFromState(state);
    expect(mix.getChannelCount()).toBe(2);
  });

  test('muted, hidden and paused make the mix silent without new channels, and it recovers after', () => {
    const ctx = new FakeCtx();
    const destination = { name: 'sfx-bus' };
    const state = flatState();
    state.vehicles = [truckAt(4, 2)];
    const listener = listenerFromPose(tileCenterX(3, SIZE), 10, tileCenterZ(2, SIZE), 0);
    const mix = new PositionalMix({ ctx, destination, listener });

    for (const flag of ['muted', 'hidden', 'paused'] as const) {
      const flags = { muted: false, hidden: false, paused: false };
      const other = new PositionalMix({ ctx: new FakeCtx(), destination, listener, ...flags });
      other.setListener(listener);
      other.updateFromState(state);
      expect(other.getChannelCount()).toBe(1);
      other.setFlags({ [flag]: true });
      other.updateFromState(state);
      expect(other.silent).toBe(true);
      expect(other.getMix('vehicle:1')!.gain).toBeGreaterThan(0); // last mix stays readable
      const gainNode = (other as unknown as { channels: Map<string, { gain: FakeGain }> }).channels.get('vehicle:1')!.gain;
      expect(gainNode.gain.value).toBe(0);
      // New sources do not start a channel while silent; old ones stay silent and fade.
      const more = flatState();
      more.vehicles = [vehicleAt(9, 'truck', 4, 3)];
      other.updateFromState(more);
      expect(other.getMix('vehicle:9')).toBeNull();
      expect(other.getChannelCount()).toBe(1);
      expect(gainNode.gain.value).toBe(0);
      other.setFlags({ [flag]: false });
      other.updateFromState(state);
      expect(other.silent).toBe(false);
      expect(other.getChannelCount()).toBe(1);
      expect(other.getMix('vehicle:1')!.gain).toBeGreaterThan(0);
    }

    // A silent mix starts no channels at all.
    const muted = new PositionalMix({ ctx, destination, listener, muted: true });
    muted.updateFromState(state);
    expect(muted.getChannelCount()).toBe(0);

    // Invalid listeners are ignored and the last good one stays.
    expect(mix.setListener(null)).toBe(false);
    expect(mix.setListener({ ...listener, x: Number.NaN })).toBe(false);
    expect(mix.getListener()).toEqual(listener);

    // Voice cap keeps the loudest sources and drops the rest.
    const fleet = flatState();
    fleet.vehicles = Array.from({ length: 10 }, (_, i) => vehicleAt(i + 1, 'truck', 3, 2 + i * 0.1));
    const capped = new PositionalMix({ ctx: new FakeCtx(), destination, listener, maxVoices: 2 });
    capped.updateFromState(fleet);
    expect(capped.getChannelCount()).toBeLessThanOrEqual(2);
    expect(capped.getChannelCount()).toBeGreaterThan(0);
    capped.dispose();
    expect(capped.getChannelCount()).toBe(0);

    // No stereo panner support still places sounds through the destination with gain only.
    const noPanCtx = {
      currentTime: 0,
      gains: [] as FakeGain[],
      createGain(): FakeGain {
        const g = new FakeGain();
        this.gains.push(g);
        return g;
      },
    } as unknown as MixContextLike;
    const fallback = new PositionalMix({ ctx: noPanCtx, destination, listener });
    fallback.updateFromState(state);
    expect(fallback.getChannelCount()).toBe(1);
    expect((noPanCtx as unknown as { gains: FakeGain[] }).gains[0].connections).toEqual([destination]);
  });

  test('wiring follows the live camera and feeds the host destination without touching settings', () => {
    const ctx = new FakeCtx();
    const { host, state: hostState, destination } = hostWith(ctx);
    const state = flatState();
    state.vehicles = [truckAt(4, 2)];
    const sim = { state };
    const rig = new CameraRig(new THREE.PerspectiveCamera(45, 1280 / 720, 0.1, 800));
    rig.yaw = 0;
    rig.pitch = 1.2;
    rig.distance = 20;
    rig.setTarget(tileCenterX(3, SIZE), tileCenterZ(2, SIZE));

    const wiring = wirePositionalAudio(sim, { camera: cameraListenerSource(rig), host, autoStart: false });
    const mix = wiring.mix()!;
    expect(mix.getChannelCount()).toBe(1);
    const first = mix.getMix('vehicle:1')!;
    expect(first.gain).toBeGreaterThan(0);
    // Panner feeds the host destination, which is the existing AudioEngine SFX destination.
    expect(ctx.panners.every((p) => p.connections[0] === destination)).toBe(true);
    // The listener is the camera position.
    expect(wiring.snapshot().listener!.x).toBeCloseTo(rig.camera.position.x, 6);
    expect(wiring.snapshot().sources.map((s) => s.id)).toEqual(['vehicle:1']);
    expect(wiring.snapshot().silent).toBe(false);

    // Moving the camera west of the truck moves the pan to the right.
    rig.setTarget(tileCenterX(0, SIZE), tileCenterZ(2, SIZE));
    wiring.update();
    expect(mix.getMix('vehicle:1')!.pan).toBeGreaterThan(first.pan);

    // Host gates (mute, hidden tab, pause) silence the mix; clearing them restores it.
    hostState.muted = true;
    wiring.update();
    expect(wiring.snapshot().silent).toBe(true);
    expect(ctx.gains.every((g) => g.gain.value === 0)).toBe(true);
    hostState.muted = false;
    wiring.update();
    expect(mix.getChannelCount()).toBe(1);
    hostState.hidden = true;
    wiring.update();
    expect(wiring.snapshot().silent).toBe(true);
    hostState.hidden = false;
    hostState.paused = true;
    wiring.update();
    expect(wiring.snapshot().silent).toBe(true);
    hostState.paused = false;
    wiring.update();
    expect(mix.getChannelCount()).toBe(1);

    // Without a host the wiring still tracks listener and sources and reports host gates.
    const bare = wirePositionalAudio(sim, {
      camera: () => listenerFromPose(0, 10, 0, 0),
      host: null,
      autoStart: false,
    });
    expect(bare.mix()).toBeNull();
    expect(bare.snapshot().listener).not.toBeNull();
    expect(bare.snapshot().sources.length).toBe(1);
    expect(bare.snapshot().silent).toBe(false);
    bare.stop();

    // A host attached later builds the mix; invalid camera providers give no listener.
    const bareCtx = new FakeCtx();
    bare.attachHost(hostWith(bareCtx).host);
    expect(bare.mix()).not.toBeNull();
    expect(bare.mix()!.getChannelCount()).toBe(1);
    expect(bareCtx.gains[0].gain.value).toBeGreaterThan(0);
    bare.setCamera(() => {
      throw new Error('no camera yet');
    });
    bare.update();
    expect(bare.snapshot().listener).toBeNull();
    // A null listener fades every channel to 0.
    expect(bareCtx.gains.every((g) => g.gain.value === 0)).toBe(true);

    wiring.stop();
    bare.stop();
    expect(wiring.mix()).toBeNull();
  });
});

describe('audio wiring camera listener (AUD-004)', () => {
  test('wireAudio keeps installAudio and registers the positional camera and host', async () => {
    const installed: unknown[] = [];
    mock.module('../../src/audio/installAudio', () => ({
      installAudio: (sim: unknown) => {
        installed.push(sim);
      },
    }));
    const audioWiring = await import('../../src/app/wiring/audio');
    const ctx = new FakeCtx();
    const { host, state: hostState, destination } = hostWith(ctx);
    const state = flatState();
    state.vehicles = [truckAt(2, 2)];
    const sim = { state } as unknown as Simulation;
    const rig = new CameraRig(new THREE.PerspectiveCamera(45, 1280 / 720, 0.1, 800));
    rig.yaw = 0;
    rig.setTarget(tileCenterX(2, SIZE), tileCenterZ(2, SIZE));

    audioWiring.wireAudio(sim, { camera: cameraListenerSource(rig), host, autoStart: false });
    expect(installed).toEqual([sim]);
    const wiring = audioWiring.getAudioPositionalWiring()!;
    expect(wiring).not.toBeNull();
    const mix = wiring.mix()!;
    expect(mix.getChannelCount()).toBe(1);
    expect(ctx.panners[0].connections[0]).toBe(destination);
    expect(mix.getMix('vehicle:1')!.gain).toBeGreaterThan(0);
    expect(hostState.muted).toBe(false);

    // The registered camera is the default provider for later wiring calls.
    const unregister = audioWiring.registerPositionalCamera(cameraListenerSource(rig));
    expect(getRegisteredPositionalCamera()).not.toBeNull();
    audioWiring.wireAudio(sim, { host, autoStart: false });
    const second = audioWiring.getAudioPositionalWiring()!;
    expect(second.snapshot().listener!.x).toBeCloseTo(rig.camera.position.x, 6);
    expect(second.mix()!.getChannelCount()).toBe(1);
    unregister();
    expect(getRegisteredPositionalCamera()).toBeNull();

    // Host gates from the existing engine still gate the positional mix.
    const { host: gatedHost, state: gate } = hostWith(new FakeCtx(), { muted: true });
    audioWiring.wireAudio(sim, { camera: cameraListenerSource(rig), host: gatedHost, autoStart: false });
    expect(audioWiring.getAudioPositionalWiring()!.snapshot().silent).toBe(true);
    expect(audioWiring.getAudioPositionalWiring()!.mix()!.getChannelCount()).toBe(0);
    gate.muted = false;
    audioWiring.getAudioPositionalWiring()!.update();
    expect(audioWiring.getAudioPositionalWiring()!.mix()!.getChannelCount()).toBe(1);

    // The wiring does not touch the audio engine's music, settings or mute methods:
    // it only uses the ctx and destination it is handed.
    const wiringSrc = stripComments(read('../../src/app/wiring/audio.ts'));
    expect(wiringSrc).toContain('wirePositionalAudio(sim, options)');
    expect(wiringSrc).toContain('installAudio(sim)');
    expect(wiringSrc).not.toMatch(/setMuted|setMusicVolume|setAmbienceVolume|setPreset|setMusicTrack/);
  });
});

describe('positional modules stay pure and single-graph', () => {
  test('positional math has no Web Audio, DOM, timers or random use', () => {
    const src = stripComments(read('../../src/audio/positional.ts'));
    expect(src).not.toMatch(
      /\b(AudioContext|AudioNode|GainNode|OscillatorNode|StereoPannerNode|window|document|localStorage|Math\.random|Date\.now|performance\.now|setTimeout|setInterval|requestAnimationFrame)\b/,
    );
    expect(src).not.toMatch(/from 'three'/);
    expect(src).not.toMatch(/from '\.\.\/(sim|ui|app)\//);
  });

  test('positional mix never creates a second audio context or graph entry', () => {
    const src = stripComments(read('../../src/audio/positionalMix.ts'));
    expect(src).not.toMatch(/new\s+AudioContext|webkitAudioContext/);
    expect(src).not.toMatch(/ctx\.destination/);
    expect(src).not.toMatch(/setMusicVolume|setAmbienceVolume|setPreset|setMusicTrack|MixDesk|engine\./);
    expect(src).toMatch(/panner\.connect\(this\.destination\)/);
    expect(src).toContain('wirePositionalAudio');
    // Booth sourcing of the panner is optional: gain connects straight to the destination.
    expect(src).toMatch(/gain\.connect\(this\.destination\)/);
  });
});
