import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { resolveSimActions, wireSim } from '../../src/app/wiring/sim';
import { connectSimEvents, getSimActions } from '../../src/audio/eventHooks';
import { SETTINGS } from '../../src/data/settings';
import { loadGame, hasSave, saveGame, validateGameState } from '../../src/save';
import type { GameEvent } from '../../src/sim/core/events';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import { formatMoney } from '../../src/ui/core/widgets';
import { deliveryToastText, wireHudEvents } from '../../src/ui/appWiring';

function firstPlaceableRoad(actions: ReturnType<typeof wireSim>['actions'], size: number): { x: number; y: number } {
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (actions.checkRoad(x, y).ok) return { x, y };
    }
  }
  throw new Error('No placeable road tile found.');
}

function installFakeStorage(): {
  getItem(key: string): string | null;
  restore(): void;
} {
  const store = new Map<string, string>();
  const storage = {
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    clear(): void {
      store.clear();
    },
    key(index: number): string | null {
      return [...store.keys()][index] ?? null;
    },
    get length(): number {
      return store.size;
    },
  };
  const holder = globalThis as { localStorage?: unknown };
  const previous = holder.localStorage;
  holder.localStorage = storage;
  return {
    getItem: (key: string) => storage.getItem(key),
    restore(): void {
      holder.localStorage = previous;
    },
  };
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
}

const WIRING_CONTROLLERS = [
  'src/app/wiring/hudPanels.ts',
  'src/app/wiring/inputTools.ts',
  'src/app/wiring/buildTools.ts',
  'src/app/wiring/settingsCamera.ts',
  'src/app/wiring/saveMenu.ts',
  'src/app/wiring/frameGlue.ts',
] as const;

// FND-061: FND-058, FND-059 and FND-060 move the action, save and HUD wiring out of
// src/main.ts into controllers under src/app/wiring/. Read main plus the controllers that
// exist on this tree.
function readMainWithWiring(): string {
  const rels = [
    'src/main.ts',
    ...WIRING_CONTROLLERS.filter((rel) => existsSync(new URL(`../../${rel}`, import.meta.url))),
  ];
  return rels
    .map((rel) => stripComments(readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8')))
    .join('\n');
}

describe('FND-013 app wiring', () => {
  test('wireSim shares one action seam and event bus with audio, UI and render', () => {
    const sim = Simulation.newGame(1);
    const wiring = wireSim(sim);

    expect(wiring.sim).toBe(sim);
    expect(wiring.actions).toBe(resolveSimActions(sim));
    expect(connectSimEvents(sim)?.actions).toBe(wiring.actions);
    expect(getSimActions(sim)).toBe(wiring.actions);
    expect(wiring.events).toBe(wiring.actions.events);
    expect(typeof wiring.ui.actions.buildRoadLine).toBe('function');
    expect(typeof wiring.ui.state.snapshot).toBe('function');
    expect(wiring.render.events.pending).toBe(0);

    const uiEvents: GameEvent[] = [];
    const off = wiring.ui.events.subscribe((event) => uiEvents.push(event));
    // One wildcard listener from the UI port and one from the render event queue.
    expect(wiring.ui.events.listenerCount('roadBuilt')).toBe(2);

    const emitted = wiring.actions.events.emit(
      'roadBuilt',
      { tiles: [{ x: 1, y: 1 }], cost: 20, money: 980 },
      3,
    );
    expect(uiEvents).toHaveLength(1);
    expect(uiEvents[0]).toEqual(emitted);
    expect(uiEvents[0]!.type).toBe('roadBuilt');
    expect(uiEvents[0]!.tick).toBe(3);
    expect(wiring.render.events.pending).toBe(1);
    const drained = wiring.render.events.drain();
    expect(drained.map((event) => event.type)).toEqual(['roadBuilt']);
    expect(wiring.render.events.pending).toBe(0);

    wiring.dispose();
    wiring.dispose();
    off();
    wiring.actions.events.emit(
      'roadBuilt',
      { tiles: [{ x: 2, y: 2 }], cost: 10, money: 970 },
      4,
    );
    expect(uiEvents).toHaveLength(1);
    expect(wiring.render.events.pending).toBe(0);
    expect(wiring.ui.events.listenerCount('roadBuilt')).toBe(0);

    // A second simulation gets its own action seam and bus.
    const other = wireSim(Simulation.newGame(1));
    expect(other.actions).not.toBe(wiring.actions);
    expect(other.events).not.toBe(wiring.events);
    other.dispose();

    expect(() => wireSim(null as unknown as Simulation)).toThrow(TypeError);
  });

  test('actions drive live state, fleet view and UI snapshots; tick uses the seam', () => {
    const sim = Simulation.newGame(1);
    const wiring = wireSim(sim);
    const tile = firstPlaceableRoad(wiring.actions, sim.size);
    const beforeMoney = sim.state.money;
    const events: GameEvent[] = [];
    const off = wiring.ui.events.subscribe((event) => events.push(event));

    const built = wiring.actions.buildRoad(tile.x, tile.y);
    expect(built.ok).toBe(true);
    expect(sim.state.money).toBeLessThan(beforeMoney);
    expect(sim.state.roads[tile.y * sim.size + tile.x]).toBe(true);
    expect(events.map((event) => event.type)).toEqual(['roadBuilt']);
    expect(wiring.ui.state.snapshot().money).toBe(sim.state.money);
    expect(wiring.ui.state.snapshot().buildSpend).toBe(sim.state.buildSpend);

    // The UI action port goes through the same seam and rules.
    expect(wiring.ui.actions.checkRoad(tile.x, tile.y).ok).toBe(false);
    expect(wiring.ui.actions.buildRoad(tile.x, tile.y).ok).toBe(false);

    // Fleet view is the live state fleet.
    expect(wiring.fleet.vehicles).toEqual(sim.state.vehicles);
    expect(wiring.fleet.routes).toEqual(sim.state.routes);
    expect(wiring.fleet.groups).toEqual(sim.state.groups);

    // Tick through the action seam advances the simulation clock.
    const clock = (): number => sim.state.day * SETTINGS.ticksPerDay + sim.state.tickInDay;
    const beforeTick = clock();
    wiring.actions.tick();
    expect(clock()).toBe(beforeTick + 1);

    // Load replaces the state; fleet and UI snapshots follow the loaded state.
    const loadedState = Simulation.newGame(2).state;
    sim.loadState(loadedState);
    expect(wiring.fleet.vehicles).toEqual(loadedState.vehicles);
    expect(wiring.fleet.routes).toEqual(loadedState.routes);
    expect(wiring.ui.state.snapshot().money).toBe(loadedState.money);
    expect(wiring.ui.state.snapshot().seed).toBe(loadedState.seed);

    off();
    wiring.dispose();
  });

  test('wireHudEvents refreshes the HUD on sim events and toasts paid deliveries', () => {
    const sim = Simulation.newGame(1);
    const wiring = wireSim(sim);
    const updates: Simulation[] = [];
    const toasts: Array<{ text: string; kind: string | undefined }> = [];
    const seen: GameEvent[] = [];
    const hud = {
      update(target: Simulation): void {
        updates.push(target);
      },
      toast(text: string, kind?: 'info' | 'error'): void {
        toasts.push({ text, kind });
      },
    };

    const hudWiring = wireHudEvents({
      hud,
      sim,
      events: wiring.ui.events,
      onEvent: (event) => seen.push(event),
    });
    expect(hudWiring.handled).toBe(0);
    expect(hudWiring.lastEvent).toBeNull();

    wiring.events.emit('roadBuilt', { tiles: [{ x: 0, y: 0 }], cost: 10, money: 990 }, 0);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toBe(sim);
    expect(toasts).toHaveLength(0);
    expect(seen).toHaveLength(1);
    expect(hudWiring.handled).toBe(1);
    expect(hudWiring.lastEvent?.type).toBe('roadBuilt');

    const delivery = wiring.events.emit(
      'deliveryPaid',
      {
        vehicleId: 1,
        vehicleTypeId: 'small_truck',
        cargoTypeId: 'grain',
        amount: 3,
        payment: 72,
        money: 1062,
        day: 0,
        orderId: 1,
        stopId: 1,
        industryId: 1,
        tile: { x: 2, y: 2 },
      },
      5,
    );
    expect(deliveryToastText(delivery)).toBe(`Delivered 3 units for ${formatMoney(72)}.`);
    expect(deliveryToastText(seen[0]!)).toBeNull();
    const single = wiring.events.emit(
      'deliveryPaid',
      {
        vehicleId: 1,
        vehicleTypeId: 'small_truck',
        cargoTypeId: 'grain',
        amount: 1,
        payment: 24,
        money: 1086,
        day: 0,
        orderId: 1,
        stopId: 1,
        industryId: 1,
        tile: { x: 2, y: 2 },
      },
      6,
    );
    expect(deliveryToastText(single)).toBe(`Delivered 1 unit for ${formatMoney(24)}.`);

    expect(toasts).toHaveLength(2);
    expect(toasts[0]).toEqual({
      text: `Delivered 3 units for ${formatMoney(72)}.`,
      kind: 'info',
    });
    expect(toasts[1]!.text).toBe(`Delivered 1 unit for ${formatMoney(24)}.`);
    expect(updates).toHaveLength(3);
    expect(hudWiring.handled).toBe(3);
    expect(hudWiring.lastEvent).toEqual(single);

    // A real action emits an event, so the HUD refreshes without waiting for the frame loop.
    const tile = firstPlaceableRoad(wiring.actions, sim.size);
    const built = wiring.actions.buildRoad(tile.x, tile.y);
    expect(built.ok).toBe(true);
    expect(updates).toHaveLength(4);
    expect(hudWiring.lastEvent?.type).toBe('roadBuilt');

    hudWiring.dispose();
    hudWiring.dispose();
    wiring.events.emit('roadBuilt', { tiles: [{ x: 9, y: 9 }], cost: 5, money: 1081 }, 9);
    expect(updates).toHaveLength(4);
    expect(hudWiring.handled).toBe(4);

    // Delivery toasts can be turned off.
    const quietToasts: string[] = [];
    const quiet = wireHudEvents({
      hud: {
        update(): void {},
        toast(text: string): void {
          quietToasts.push(text);
        },
      },
      sim,
      events: wiring.ui.events,
      deliveryToasts: false,
    });
    wiring.events.emit(
      'deliveryPaid',
      {
        vehicleId: 1,
        vehicleTypeId: 'small_truck',
        cargoTypeId: 'grain',
        amount: 2,
        payment: 48,
        money: 1129,
        day: 0,
        orderId: 1,
        stopId: 1,
        industryId: 1,
        tile: { x: 2, y: 2 },
      },
      10,
    );
    expect(quiet.handled).toBe(1);
    expect(quietToasts).toHaveLength(0);
    quiet.dispose();

    expect(() =>
      wireHudEvents({ hud: {} as never, sim, events: wiring.ui.events }),
    ).toThrow(TypeError);
    wiring.dispose();
  });

  test('save and load use the current v8+ save shape and round-trip the fleet state', () => {
    const storage = installFakeStorage();
    try {
      expect(SAVE_VERSION).toBeGreaterThanOrEqual(8);
      const sim = Simulation.newGame(3);
      const wiring = wireSim(sim);
      expect(hasSave()).toBe(false);

      // Build one road through the action seam so the save holds a live change.
      const tile = firstPlaceableRoad(wiring.actions, sim.size);
      expect(wiring.actions.buildRoad(tile.x, tile.y).ok).toBe(true);

      const saved = saveGame(sim.state);
      expect(saved).toEqual({ ok: true });
      const key = `tycoon3d.save.v${SAVE_VERSION}`;
      const rawText = storage.getItem(key);
      expect(rawText).not.toBeNull();
      expect(hasSave()).toBe(true);
      const raw = JSON.parse(rawText ?? '{}') as Record<string, unknown>;
      expect(raw.version).toBe(SAVE_VERSION);
      expect(Array.isArray(raw.vehicles)).toBe(true);
      expect(Array.isArray(raw.routes)).toBe(true);
      expect(Array.isArray(raw.groups)).toBe(true);
      expect(validateGameState(raw)).not.toBeNull();

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(SAVE_VERSION);
      expect(loaded.state.money).toBe(sim.state.money);
      expect(loaded.state.vehicles).toEqual(sim.state.vehicles);
      expect(loaded.state.routes).toEqual(sim.state.routes);
      expect(loaded.state.groups).toEqual(sim.state.groups);
      expect(loaded.state.roads[tile.y * loaded.state.mapSize + tile.x]).toBe(true);

      const sim2 = Simulation.newGame(99);
      const wiring2 = wireSim(sim2);
      sim2.loadState(loaded.state);
      expect(wiring2.fleet.vehicles).toEqual(loaded.state.vehicles);
      expect(wiring2.fleet.routes).toEqual(loaded.state.routes);
      expect(wiring2.ui.state.snapshot().seed).toBe(loaded.state.seed);
      expect(wiring2.ui.state.snapshot().counts.vehicles).toBe(loaded.state.vehicles.length);
      expect(wiring2.ui.state.snapshot().money).toBe(loaded.state.money);

      // The app resets a running simulation with the loaded state, not the reverse.
      wiring2.actions.tick();
      expect(sim2.state.tickInDay === loaded.state.tickInDay || sim2.state.day > loaded.state.day).toBe(
        true,
      );

      wiring.dispose();
      wiring2.dispose();
    } finally {
      storage.restore();
    }
  });

  test('main.ts uses the wiring, action seam, fleet state and event-driven HUD', () => {
    const mainSource = stripComments(
      readFileSync(new URL('../../src/main.ts', import.meta.url), 'utf8'),
    );
    const source = readMainWithWiring();

    expect(mainSource).toContain("from './app/wiring/sim'");
    expect(source).toMatch(/from '(?:\.\/|\.\.\/\.\.\/)ui\/appWiring'/);
    expect(mainSource).toContain('wireAudio(sim)');
    expect(mainSource).toContain('wireSim(sim)');
    expect(mainSource).toContain('const actions = wiring.actions');
    expect(source).toContain('wireHudEvents({');
    expect(source).toContain('wiring.ui.events');
    expect(source).toContain('wiring.fleet');
    expect(source).toContain('saveGame(sim.state)');
    expect(source).toContain('loadGame()');
    expect(source).toContain('sim.loadState(');

    for (const method of [
      'checkRoadLine',
      'checkRoad',
      'checkDepot',
      'checkStation',
      'checkBuyTruck',
      'buildRoadLine',
      'removeRoadLine',
      'buildDepot',
      'buildStation',
      'bulldoze',
      'buyTruck',
      'addOrderAt',
      'removeOrder',
      'moveOrder',
      'toggleOrderLoad',
      'clearOrders',
    ]) {
      expect(source, `actions.${method}`).toContain(`actions.${method}(`);
    }

    // FND-057: the sim controller steps the action seam inside the frame.tick error boundary.
    const simWiring = stripComments(
      readFileSync(new URL('../../src/app/wiring/sim.ts', import.meta.url), 'utf8'),
    );
    expect(source).toContain('stepSimTick(actions, errorBoundary);');
    expect(simWiring).toContain('export function stepSimTick(');
    expect(simWiring).toContain("boundary.run('frame.tick', () => {");
    expect(simWiring).toContain('actions.tick();');

    // No direct facade mutations remain: all writes go through the action seam.
    for (const name of [
      'buildRoadLine',
      'removeRoadLine',
      'buildRoad',
      'removeRoad',
      'buildDepot',
      'buildStation',
      'bulldoze',
      'buyTruck',
      'addOrderAt',
      'removeOrder',
      'moveOrder',
      'setOrderLoad',
      'toggleOrderLoad',
      'clearOrders',
      'tick',
    ]) {
      const direct = new RegExp(`\\bsim\\.${name}\\s*\\(`);
      expect(direct.test(source), `sim.${name} must not be called directly`).toBe(false);
    }
    expect(/hud\.update\(sim\)/.test(source)).toBe(true);
  });
});
