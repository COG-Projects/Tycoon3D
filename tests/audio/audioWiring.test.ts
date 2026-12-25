import { afterAll, describe, expect, mock, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AudioEngine } from '../../src/audio/audioEngine';
import { Director } from '../../src/audio/director';
import type { MusicEngine } from '../../src/audio/music';
import type { Simulation } from '../../src/sim/simulation';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const readMainWithWiring = (): string =>
  ['../../src/main.ts', '../../src/app/wiring/frameGlue.ts']
    .filter((rel) => existsSync(fileURLToPath(new URL(rel, import.meta.url))))
    .map((rel) => read(rel))
    .join('\n');
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

// The first test mocks installAudio. Restore the real module when the file ends
// so other test files never inherit the stub, whatever their run order.
const realInstallAudio = (await import('../../src/audio/installAudio.ts?audiowiring=real')) as typeof import('../../src/audio/installAudio');
afterAll(() => {
  mock.module('../../src/audio/installAudio', () => realInstallAudio);
});

function mockStorage(): { store: Map<string, string>; storage: Storage } {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;
  return { store, storage };
}

describe('audio wiring (AUD-002)', () => {
  test('wireAudio forwards the exact simulation to installAudio', async () => {
    const calls: unknown[] = [];
    mock.module('../../src/audio/installAudio', () => ({
      installAudio: (sim: unknown) => {
        calls.push(sim);
      },
      // Keep the stub self-contained when AUD-031 runs first in the same test process.
      getInstalledAudioEngine: () => null,
    }));
    const mod = await import('../../src/app/wiring/audio');
    expect(typeof mod.wireAudio).toBe('function');

    const sim = { marker: 'the game simulation' } as unknown as Simulation;
    mod.wireAudio(sim);
    expect(calls).toEqual([sim]);
    expect(calls[0]).toBe(sim);
  });

  test('main.ts calls wireAudio once after newGame and has no direct audio hook', () => {
    const main = stripComments(readMainWithWiring());
    expect(main).toMatch(/import\s*\{[^}]*wireAudio[^}]*\}\s*from\s*'\.\/app\/wiring\/audio';/);
    expect(main.match(/\bwireAudio\s*\(/g)?.length).toBe(1);
    expect(main).toContain('const sim = Simulation.newGame();\nwireAudio(sim);');
    expect(main).not.toMatch(/installAudio/);
    expect(main).not.toMatch(/from\s*'\.\/audio\//);

    const simAt = main.indexOf('const sim = Simulation.newGame();');
    const callAt = main.indexOf('wireAudio(sim);');
    const hudAt = main.indexOf('const hud = new Hud(');
    const frameLoopAt = main.indexOf('requestAnimationFrame(frame);');
    expect(simAt).toBeGreaterThan(-1);
    expect(callAt).toBeGreaterThan(simAt);
    expect(callAt).toBeLessThan(hudAt);
    expect(callAt).toBeLessThan(frameLoopAt);
  });

  test('sound controls and mute/volume settings persist in localStorage', () => {
    const { store, storage } = mockStorage();
    const previous = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    try {
      const engine = new AudioEngine();
      expect(engine.getSettings()).toEqual({ muted: false, music: 0.65, sfx: 0.8 });

      engine.setMuted(true);
      engine.setMusicVolume(0.3);
      engine.setSfxVolume(0.45);
      expect(JSON.parse(store.get('tycoon3d.sound.v1') ?? '{}')).toEqual({
        muted: true,
        music: 0.3,
        sfx: 0.45,
      });

      const reloaded = new AudioEngine();
      expect(reloaded.isMuted()).toBe(true);
      expect(reloaded.getSettings()).toEqual({ muted: true, music: 0.3, sfx: 0.45 });

      reloaded.setMuted(false);
      expect(new AudioEngine().isMuted()).toBe(false);
    } finally {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    }
  });
});

describe('director pause gate', () => {
  interface FakeTruck {
    typeId: string;
    status: string;
    dwellReason: string | null;
    cargo: { typeId: string; amount: number } | null;
    trips: number;
    orders: Array<{ id: number; load: 'load' | 'full'; status: 'active' }>;
  }

  function setup(status: string, orders: FakeTruck['orders'] = []) {
    const truck: FakeTruck = {
      typeId: 'small_truck',
      status,
      dwellReason: null,
      cargo: null,
      trips: 0,
      orders,
    };
    const sim = {
      state: { roads: new Uint8Array([0, 0]), depots: [], stations: [], day: 0, truck },
      roadVersion: 0,
      structureVersion: 0,
      getTruckProfit: () => ({ paidBack: false }),
    } as unknown as Simulation;
    const plays: Array<{ name: string; opts?: Record<string, unknown> }> = [];
    const engineCalls: Array<[boolean, boolean]> = [];
    const engine = {
      play: (name: string, opts?: Record<string, unknown>) => {
        plays.push({ name, opts });
      },
      setEngine: (active: boolean, loaded: boolean) => {
        engineCalls.push([active, loaded]);
      },
    };
    const music = { setState: () => {}, setPaused: () => {}, playStinger: () => {} };
    const director = new Director(sim, engine as unknown as AudioEngine, music as unknown as MusicEngine);
    const names = (): string[] => plays.map((p) => p.name);
    return { sim, truck, director, plays, names, engineCalls };
  }

  test('adding the first order while paused plays orderAdd but not truckStart; resume is quiet', () => {
    const { truck, director, names } = setup('idle');
    // The sim sets the truck to driving as soon as the first order is added.
    truck.orders.push({ id: 1, load: 'load', status: 'active' });
    truck.status = 'driving';

    director.update(true);
    expect(names()).toContain('orderAdd');
    expect(names()).not.toContain('truckStart');

    director.update(false);
    expect(names()).not.toContain('truckStart');
  });

  test('a route that recovers while paused stays quiet until the game runs again', () => {
    const { truck, director, names } = setup('waitingForRoute', [{ id: 1, load: 'load', status: 'active' }]);
    truck.status = 'driving';
    director.update(true);
    expect(names()).not.toContain('routeRecovered');
    expect(names()).not.toContain('truckStart');
  });

  test('truck start, arrival and recovery cues still play while unpaused', () => {
    const a = setup('idle');
    a.truck.orders.push({ id: 1, load: 'load', status: 'active' });
    a.truck.status = 'driving';
    a.director.update(false);
    expect(a.names()).toContain('truckStart');

    a.truck.status = 'dwelling';
    a.director.update(false);
    expect(a.names()).toContain('truckArrive');

    a.truck.status = 'driving';
    a.director.update(false);
    expect(a.names().filter((n) => n === 'truckStart').length).toBe(2);

    const b = setup('waitingForRoute', [{ id: 1, load: 'load', status: 'active' }]);
    b.truck.status = 'driving';
    b.director.update(false);
    expect(b.names()).toContain('routeRecovered');
    expect(b.names()).toContain('truckStart');
    const startCall = b.plays.find((p) => p.name === 'truckStart');
    expect(startCall?.opts?.delay).toBe(0.14);
  });
});
