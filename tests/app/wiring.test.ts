import { afterEach, describe, expect, test } from 'bun:test';
import {
  createLiveErrorBoundary,
  stepSimTick,
  wireSim,
} from '../../src/app/wiring/sim';
// Fresh module instance so the mocked audio wiring in audioWiring.test.ts stays isolated.
const { wireLiveCamera } = (await import('../../src/app/wiring/audio.ts?fnd057=1')) as typeof import('../../src/app/wiring/audio');
import { createErrorBoundary } from '../../src/app/errorBoundary';
import {
  getRegisteredPositionalCamera,
  registerPositionalCamera,
} from '../../src/audio/positionalMix';
import { SETTINGS } from '../../src/data/settings';
import { Simulation } from '../../src/sim/simulation';

describe('FND-057 app wiring controllers', () => {
  afterEach(() => {
    registerPositionalCamera(null);
  });

  test('wireLiveCamera registers a listener that reads the rig and view state on every call', () => {
    const rig = {
      yaw: 0.5,
      pitch: 0.9,
      distance: 40,
      target: { x: 0, y: 0, z: 0 },
      camera: { position: { x: 12, y: 8, z: -4 } },
    };
    let state: { view?: 'orbit' | 'topDown'; following?: boolean } | null = {
      view: 'orbit',
      following: false,
    };
    const wired = wireLiveCamera(rig, () => state);
    expect(getRegisteredPositionalCamera()).toBe(wired.cameraListener);

    const first = wired.cameraListener();
    expect(first).not.toBeNull();
    expect(first?.x).toBe(12);
    expect(first?.y).toBe(8);
    expect(first?.z).toBe(-4);
    expect(first?.distance).toBe(40);
    expect(first?.rightX).toBeCloseTo(Math.cos(0.5), 6);

    // Top-down view locks the listener yaw to north, independent of the rig yaw.
    state = { view: 'topDown', following: true };
    const topDown = wired.cameraListener();
    expect(topDown?.rightX).toBeCloseTo(1, 6);
    expect(topDown?.rightZ).toBeCloseTo(0, 6);

    // A null view state falls back to orbit, so the rig yaw applies again.
    state = null;
    const fallback = wired.cameraListener();
    expect(fallback?.rightX).toBeCloseTo(Math.cos(0.5), 6);

    wired.unregister();
    expect(getRegisteredPositionalCamera()).toBeNull();
  });

  test('unregister keeps a newer positional camera provider', () => {
    const first = wireLiveCamera({ yaw: 0 }, () => null);
    const second = () => null;
    registerPositionalCamera(second);
    first.unregister();
    expect(getRegisteredPositionalCamera()).toBe(second);
  });

  test('wireLiveCamera defaults to the live rig orbit when view state is missing', () => {
    const rig = { yaw: 0, pitch: 0.9, distance: 30, target: { x: 0, y: 0, z: 0 } };
    const wired = wireLiveCamera(rig);
    const pose = wired.cameraListener();
    expect(pose).not.toBeNull();
    expect(pose?.x).toBeCloseTo(0, 6);
    expect(pose?.z).toBeGreaterThan(0);
    wired.unregister();
  });

  test('createLiveErrorBoundary forwards notify and scope to the live boundary', () => {
    const toasts: string[] = [];
    const logs: string[] = [];
    const boundary = createLiveErrorBoundary({
      notify: (text) => toasts.push(text),
      log: (message) => logs.push(message),
      scope: 'Live test',
    });
    expect(boundary.run('frame.tick', () => 7)).toBe(7);
    boundary.run('frame.tick', () => {
      throw new Error('boom');
    });
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toContain('Live test error in frame.tick');
    expect(toasts[0]).toContain('boom');
    expect(logs).toEqual(toasts);
  });

  test('stepSimTick runs one action tick inside the frame.tick error boundary', () => {
    const toasts: string[] = [];
    const logs: string[] = [];
    const boundary = createErrorBoundary({
      notify: (text) => toasts.push(text),
      log: (message) => logs.push(message),
    });
    let ticks = 0;
    let failNext = false;
    const actions = {
      tick(): void {
        if (failNext) throw new Error('tick exploded');
        ticks += 1;
      },
    };

    stepSimTick(actions, boundary);
    expect(ticks).toBe(1);
    expect(boundary.failures).toBe(0);

    failNext = true;
    expect(() => stepSimTick(actions, boundary)).not.toThrow();
    expect(ticks).toBe(1);
    expect(boundary.failures).toBe(1);
    expect(boundary.reports).toBe(1);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toContain('frame.tick');
    expect(toasts[0]).toContain('tick exploded');
    expect(logs).toEqual(toasts);

    // A repeated failure is deduped and a later good tick still steps.
    expect(() => stepSimTick(actions, boundary)).not.toThrow();
    expect(boundary.failures).toBe(2);
    expect(boundary.reports).toBe(1);
    failNext = false;
    stepSimTick(actions, boundary);
    expect(ticks).toBe(2);
  });

  test('stepSimTick advances a live wired simulation through the action seam', () => {
    const sim = Simulation.newGame(7);
    const wiring = wireSim(sim);
    const boundary = createErrorBoundary({ notify: () => {}, log: () => {} });
    const before = sim.state.day * SETTINGS.ticksPerDay + sim.state.tickInDay;
    stepSimTick(wiring.actions, boundary);
    const after = sim.state.day * SETTINGS.ticksPerDay + sim.state.tickInDay;
    expect(after).toBe(before + 1);
    expect(boundary.failures).toBe(0);
    wiring.dispose();
  });
});
