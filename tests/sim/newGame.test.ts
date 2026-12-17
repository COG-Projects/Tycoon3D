import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';

const SEED = 424242;

describe('Simulation.newGame', () => {
  test('starts a clean, deterministic world for a seed', () => {
    const a = Simulation.newGame(SEED);
    const b = Simulation.newGame(SEED);
    const s = a.state;

    expect(s.version).toBe(SAVE_VERSION);
    expect(s.seed).toBe(SEED);
    expect(s.mapSize).toBe(SETTINGS.mapSize);
    expect(s.heights.length).toBe(SETTINGS.mapSize * SETTINGS.mapSize);
    expect(s.roads.length).toBe(SETTINGS.mapSize * SETTINGS.mapSize);
    expect(s.money).toBe(SETTINGS.startingMoney);
    expect(s.buildSpend).toBe(0);
    expect(s.day).toBe(0);
    expect(s.tickInDay).toBe(0);
    expect(s.truck).toBeNull();
    expect(s.depots).toEqual([]);
    expect(s.stations).toEqual([]);
    expect(s.roads.some((r) => r)).toBe(false);
    expect(s.heights.some((h) => h > 0)).toBe(true);
    expect(s.heights.some((h) => h === 0)).toBe(true);

    // The same seed gives the same world.
    expect(s.heights).toEqual(b.state.heights);
    expect(s.industries).toEqual(b.state.industries);
    expect(s.towns).toEqual(b.state.towns);

    expect(s.industries.length).toBeGreaterThan(0);
    expect(s.towns.length).toBeGreaterThan(0);

    const ids = [...s.industries, ...s.towns].map((v) => v.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(s.nextId).toBeGreaterThan(Math.max(...ids));
  });

  test('different seeds make different worlds', () => {
    const a = Simulation.newGame(1);
    const b = Simulation.newGame(2);
    expect(a.state.heights).not.toEqual(b.state.heights);
  });

  test('tick advances the clock one step and one day per ticksPerDay ticks', () => {
    const sim = Simulation.newGame(SEED);
    for (let k = 0; k < SETTINGS.ticksPerDay - 1; k++) sim.tick();
    expect(sim.state.day).toBe(0);
    expect(sim.state.tickInDay).toBe(SETTINGS.ticksPerDay - 1);
    sim.tick();
    expect(sim.state.day).toBe(1);
    expect(sim.state.tickInDay).toBe(0);
    // With no truck, the company pays no running cost.
    expect(sim.state.money).toBe(SETTINGS.startingMoney);
  });

  test('index, bounds and water helpers agree with the height map', () => {
    const sim = Simulation.newGame(SEED);
    expect(sim.size).toBe(SETTINGS.mapSize);
    expect(sim.inBounds(0, 0)).toBe(true);
    expect(sim.inBounds(sim.size - 1, sim.size - 1)).toBe(true);
    expect(sim.inBounds(-1, 0)).toBe(false);
    expect(sim.inBounds(0, -1)).toBe(false);
    expect(sim.inBounds(sim.size, 0)).toBe(false);
    expect(sim.index(3, 2)).toBe(2 * sim.size + 3);
    expect(sim.isWater(-1, 0)).toBe(false);

    const water = sim.state.heights.findIndex((h) => h === 0);
    expect(water).toBeGreaterThanOrEqual(0);
    expect(sim.isWater(water % sim.size, (water / sim.size) | 0)).toBe(true);

    const land = sim.state.heights.findIndex((h) => h > 0);
    expect(land).toBeGreaterThanOrEqual(0);
    expect(sim.isWater(land % sim.size, (land / sim.size) | 0)).toBe(false);
  });

  test('loadState replaces the active state and bumps the change versions', () => {
    const sim = Simulation.newGame(SEED);
    const other = Simulation.newGame(SEED + 1);
    const roads = sim.roadVersion;
    const structures = sim.structureVersion;
    const graph = sim.graphVersion;
    sim.loadState(other.state);
    expect(sim.state).toBe(other.state);
    expect(sim.state.seed).toBe(SEED + 1);
    expect(sim.roadVersion).toBeGreaterThan(roads);
    expect(sim.structureVersion).toBeGreaterThan(structures);
    expect(sim.graphVersion).toBeGreaterThan(graph);
  });
});
