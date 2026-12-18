import { describe, expect, test } from 'bun:test';
import type { AudioEngine } from '../../src/audio/audioEngine';
import { Director } from '../../src/audio/director';
import {
  connectSimEvents,
  cueKeys,
  eventCueClass,
  playRemovalCue,
  removalCueKindFor,
  type SimEventLike,
} from '../../src/audio/eventHooks';
import type { MusicEngine } from '../../src/audio/music';
import type { SoundName, SoundPlayOptions } from '../../src/audio/synth';
import { SETTINGS } from '../../src/data/settings';
import type { SimActions } from '../../src/sim/core/actions';
import type { EventBus } from '../../src/sim/core/events';
import { Simulation, type Simulation as SimulationType } from '../../src/sim/simulation';
import type { TileCoord } from '../../src/sim/types';

const SEED = 31337;

function isFreeLand(sim: SimulationType, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0 || sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function freeTiles(sim: SimulationType): TileCoord[] {
  const tiles: TileCoord[] = [];
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (isFreeLand(sim, x, y)) tiles.push({ x, y });
    }
  }
  return tiles;
}

function adjacentFreePair(sim: SimulationType): [TileCoord, TileCoord] {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size - 1; x++) {
      if (isFreeLand(sim, x, y) && isFreeLand(sim, x + 1, y)) {
        return [{ x, y }, { x: x + 1, y }];
      }
    }
  }
  throw new Error('No adjacent free tiles found');
}

interface Harness {
  sim: SimulationType;
  actions: SimActions;
  bus: EventBus;
  director: Director;
  events: SimEventLike[];
  names: () => SoundName[];
  count: (name: SoundName) => number;
  clear: () => void;
}

function makeHarness(sim: SimulationType = Simulation.newGame(SEED)): Harness {
  const connection = connectSimEvents(sim);
  if (!connection || !connection.actions) throw new Error('Expected one audio event connection');
  const actions = connection.actions;
  const bus = actions.events;
  const events: SimEventLike[] = [];
  connection.source.subscribe((event) => events.push(event));
  const plays: Array<{ name: SoundName; opts?: SoundPlayOptions }> = [];
  const engine = {
    play: (name: SoundName, opts?: SoundPlayOptions) => {
      plays.push({ name, opts });
    },
    setEngine: () => {},
    isMuted: () => false,
    isHidden: () => false,
  };
  const music = {
    setState: () => {},
    setPaused: () => {},
    playStinger: () => {},
  };
  const director = new Director(
    sim,
    engine as unknown as AudioEngine,
    music as unknown as MusicEngine,
  );
  const names = (): SoundName[] => plays.map((play) => play.name);
  return {
    sim,
    actions,
    bus,
    director,
    events,
    names,
    count: (name: SoundName) => names().filter((entry) => entry === name).length,
    clear: () => {
      plays.length = 0;
    },
  };
}

function emitRaw(bus: EventBus, type: string, payload: unknown, tick = 0): SimEventLike {
  return (
    bus as unknown as { emit(type: string, payload: unknown, tick?: number): SimEventLike }
  ).emit(type, payload, tick);
}

function advanceClock(sim: SimulationType, ticks = 1): void {
  for (let i = 0; i < ticks; i++) {
    sim.state.tickInDay += 1;
    if (sim.state.tickInDay >= SETTINGS.ticksPerDay) {
      sim.state.tickInDay = 0;
      sim.state.day += 1;
    }
  }
}

describe('AUD-026 removal cues', () => {
  test('removal events map to roadRemove and bulldoze without changing fleet classes', () => {
    expect(removalCueKindFor('roadRemoved')).toBe('road');
    expect(removalCueKindFor('depotBulldozed')).toBe('building');
    expect(removalCueKindFor('stationBulldozed')).toBe('building');
    expect(removalCueKindFor('roadBuilt')).toBeNull();
    expect(eventCueClass('roadRemoved')).toBeNull();
    expect(eventCueClass('depotBulldozed')).toBeNull();
    expect(cueKeys.removalRoad()).toBe('removal:road');
    expect(cueKeys.removalBuilding()).toBe('removal:building');

    const played: SoundName[] = [];
    const engine = { play: (name: SoundName) => played.push(name) };
    playRemovalCue(engine, 'road');
    playRemovalCue(engine, 'building');
    expect(played).toEqual(['roadRemove', 'bulldoze']);
  });

  test('removing a multi-tile road line plays roadRemove once on the live event path', () => {
    const sim = Simulation.newGame(SEED);
    const h = makeHarness(sim);
    const [a, b] = adjacentFreePair(sim);
    expect(h.actions.buildRoad(a.x, a.y)).toEqual({ ok: true });
    expect(h.actions.buildRoad(b.x, b.y)).toEqual({ ok: true });
    h.director.update(false);
    h.clear();

    advanceClock(sim);
    expect(h.actions.removeRoadLine(a, b)).toEqual({ ok: true });
    const removed = h.events.find((event) => event.type === 'roadRemoved');
    expect(removed).toBeDefined();
    const tiles = (removed?.payload as { tiles?: unknown[] } | undefined)?.tiles;
    expect(tiles).toHaveLength(2);
    // One action, one cue: the event fires once for both tiles.
    expect(h.names()).toEqual(['roadRemove']);
    expect(h.count('roadRemove')).toBe(1);

    // The frame diff sees the same removal and stays quiet.
    h.director.update(false);
    expect(h.count('roadRemove')).toBe(1);
    // Exact and stripped replays stay silent too.
    expect(removed).toBeDefined();
    if (removed) {
      h.director.handleSimEvent({
        type: 'roadRemoved',
        tick: removed.tick,
        sequence: removed.sequence,
        payload: removed.payload,
      });
      h.director.handleSimEvent({ type: 'roadRemoved', tick: removed.tick, payload: removed.payload });
    }
    expect(h.count('roadRemove')).toBe(1);
  });

  test('bulldozing a road tile plays roadRemove once on the live event path', () => {
    const sim = Simulation.newGame(SEED);
    const h = makeHarness(sim);
    const tile = freeTiles(sim)[0];
    if (!tile) throw new Error('No free tile');
    expect(h.actions.buildRoad(tile.x, tile.y)).toEqual({ ok: true });
    h.director.update(false);
    h.clear();

    advanceClock(sim);
    expect(h.actions.bulldoze(tile.x, tile.y)).toEqual({ ok: true });
    expect(h.events.some((event) => event.type === 'roadRemoved')).toBe(true);
    expect(h.names()).toEqual(['roadRemove']);
    h.director.update(false);
    expect(h.count('roadRemove')).toBe(1);
  });

  test('the frame path still plays one roadRemove for a multi-tile removal, and suppresses a later event', () => {
    const sim = Simulation.newGame(SEED);
    const h = makeHarness(sim);
    const [a, b] = adjacentFreePair(sim);
    h.actions.buildRoad(a.x, a.y);
    h.actions.buildRoad(b.x, b.y);
    h.director.update(false);
    expect(h.count('roadRemove')).toBe(0);

    advanceClock(sim);
    sim.state.roads[sim.index(a.x, a.y)] = false;
    sim.state.roads[sim.index(b.x, b.y)] = false;
    sim.roadVersion += 1;
    h.director.update(false);
    expect(h.count('roadRemove')).toBe(1);
    // No repeat on the next frame.
    h.director.update(false);
    expect(h.count('roadRemove')).toBe(1);

    // A late live event for the same frame window is claimed away.
    emitRaw(
      h.bus,
      'roadRemoved',
      { tiles: [{ x: a.x, y: a.y }, { x: b.x, y: b.y }] },
      sim.state.day * SETTINGS.ticksPerDay + sim.state.tickInDay,
    );
    expect(h.count('roadRemove')).toBe(1);
  });

  test('bulldozing depots and stations plays bulldoze once each on the live event path', () => {
    const sim = Simulation.newGame(SEED);
    const h = makeHarness(sim);
    const free = freeTiles(sim);
    const depotTile = free[0];
    const stationTile = free[1];
    if (!depotTile || !stationTile) throw new Error('Not enough free tiles');
    expect(h.actions.buildDepot(depotTile.x, depotTile.y)).toEqual({ ok: true });
    expect(h.actions.buildStation(stationTile.x, stationTile.y)).toEqual({ ok: true });
    h.director.update(false);
    h.clear();

    advanceClock(sim);
    expect(h.actions.bulldoze(depotTile.x, depotTile.y)).toEqual({ ok: true });
    const depotEvent = h.events.find((event) => event.type === 'depotBulldozed');
    expect(depotEvent).toBeDefined();
    expect(h.names()).toEqual(['bulldoze']);
    h.director.update(false);
    expect(h.count('bulldoze')).toBe(1);
    if (depotEvent) {
      h.director.handleSimEvent({
        type: 'depotBulldozed',
        tick: depotEvent.tick,
        sequence: depotEvent.sequence,
        payload: depotEvent.payload,
      });
      h.director.handleSimEvent({
        type: 'depotBulldozed',
        tick: depotEvent.tick,
        payload: depotEvent.payload,
      });
    }
    expect(h.count('bulldoze')).toBe(1);

    advanceClock(sim);
    expect(h.actions.bulldoze(stationTile.x, stationTile.y)).toEqual({ ok: true });
    expect(h.events.some((event) => event.type === 'stationBulldozed')).toBe(true);
    expect(h.names()).toEqual(['bulldoze', 'bulldoze']);
    h.director.update(false);
    expect(h.count('bulldoze')).toBe(2);
  });

  test('the frame path plays one bulldoze for depot and station loss and a later event stays quiet', () => {
    const sim = Simulation.newGame(SEED);
    const h = makeHarness(sim);
    const free = freeTiles(sim);
    const depotTile = free[0];
    const stationTile = free[1];
    if (!depotTile || !stationTile) throw new Error('Not enough free tiles');
    h.actions.buildDepot(depotTile.x, depotTile.y);
    h.actions.buildStation(stationTile.x, stationTile.y);
    h.director.update(false);
    expect(h.count('bulldoze')).toBe(0);

    advanceClock(sim);
    sim.state.depots = [];
    sim.state.stations = [];
    sim.structureVersion += 1;
    h.director.update(false);
    expect(h.count('bulldoze')).toBe(1);
    h.director.update(false);
    expect(h.count('bulldoze')).toBe(1);

    // Late live events for the same removals are suppressed by the shared claim.
    const tick = sim.state.day * SETTINGS.ticksPerDay + sim.state.tickInDay;
    emitRaw(h.bus, 'depotBulldozed', { depotId: 1, tile: depotTile, orientation: 0 }, tick);
    emitRaw(h.bus, 'stationBulldozed', { stationId: 2, tile: stationTile, orientation: 0, industryId: null }, tick);
    expect(h.count('bulldoze')).toBe(1);
  });
});
