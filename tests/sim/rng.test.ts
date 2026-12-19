import { describe, expect, test } from 'bun:test';
import { hasSave, loadGame, saveGame } from '../../src/save';
import { createNewGameState } from '../../src/sim/core/state';
import { Simulation } from '../../src/sim/simulation';
import {
  createRngState,
  ensureRngState,
  isRngState,
  nextChance,
  nextInt,
  nextIntRange,
  nextRandom,
  normalizeSeed,
  parseRngState,
  pickRandom,
  readRngState,
  resetRngState,
  serializeRngState,
  setRngState,
  type RngState,
} from '../../src/sim/rng';

// Local copy of the mulberry32 step to cross-check the module's exact sequence.
function referenceMulberry(seed: number, count: number): number[] {
  let a = seed >>> 0;
  const values: number[] = [];
  for (let i = 0; i < count; i++) {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    values.push(((t ^ (t >>> 14)) >>> 0) / 4294967296);
  }
  return values;
}

type StorageShim = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
};

describe('FND-005 seeded simulation RNG', () => {
  test('normalizes seeds and stores a validated RNG state on GameState', () => {
    expect(normalizeSeed(1)).toBe(1);
    expect(normalizeSeed(1.9)).toBe(1);
    expect(normalizeSeed(-1)).toBe(0xffffffff);
    expect(normalizeSeed(0x100000005)).toBe(5);
    expect(normalizeSeed(Number.NaN)).toBe(0);
    expect(normalizeSeed(Number.POSITIVE_INFINITY)).toBe(0);
    expect(normalizeSeed(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(createRngState(7)).toEqual({ seed: 7, state: 7, draws: 0 });

    expect(isRngState(createRngState(0))).toBe(true);
    expect(isRngState({ seed: 0xffffffff, state: 0xffffffff, draws: 12 })).toBe(true);
    for (const bad of [
      null,
      undefined,
      [],
      'rng',
      {},
      { seed: -1, state: 0, draws: 0 },
      { seed: 1.5, state: 0, draws: 0 },
      { seed: 0, state: 0x100000000, draws: 0 },
      { seed: 0, state: 0, draws: -1 },
      { seed: 0, state: 0, draws: 1.5 },
      { seed: '0', state: 0, draws: 0 },
      { seed: 0, state: Number.NaN, draws: 0 },
    ]) {
      expect(isRngState(bad)).toBe(false);
    }

    const sim = Simulation.newGame(11);
    expect(sim.state.seed).toBe(11);
    expect(sim.state.rngState).toBeUndefined();
    expect(readRngState(sim.state)).toBeNull();

    const ensured = ensureRngState(sim.state);
    expect(ensured).toEqual({ seed: 11, state: 11, draws: 0 });
    expect(Object.isFrozen(ensured)).toBe(true);
    expect(sim.state.rngState).toEqual({ seed: 11, state: 11, draws: 0 });
    // The stored object is a plain enumerable property, so JSON saves include it.
    expect(Object.prototype.propertyIsEnumerable.call(sim.state, 'rngState')).toBe(true);
    expect(JSON.parse(JSON.stringify(sim.state)).rngState).toEqual({
      seed: 11,
      state: 11,
      draws: 0,
    });
    expect(readRngState(sim.state)).toEqual({ seed: 11, state: 11, draws: 0 });

    // First draw advances the stored state by the mulberry32 increment and count.
    const first = nextRandom(sim.state);
    expect(first).toBeCloseTo(referenceMulberry(11, 1)[0]!, 15);
    expect(sim.state.rngState).toEqual({
      seed: 11,
      state: (11 + 0x6d2b79f5) >>> 0,
      draws: 1,
    });
    expect(readRngState(sim.state)).toEqual(sim.state.rngState!);

    // ensureRngState keeps an existing valid state and ignores a new seed override.
    expect(ensureRngState(sim.state, 999)).toEqual(sim.state.rngState!);
    expect(readRngState(sim.state)!.draws).toBe(1);

    // A missing or corrupt state is recreated from the game seed (or the explicit seed).
    const fresh = Simulation.newGame(12);
    expect(ensureRngState(fresh.state, 77)).toEqual({ seed: 77, state: 77, draws: 0 });
    expect(fresh.state.rngState).toEqual({ seed: 77, state: 77, draws: 0 });
    fresh.state.rngState = { seed: -5, state: 0, draws: -1 } as unknown as RngState;
    expect(readRngState(fresh.state)).toBeNull();
    expect(ensureRngState(fresh.state)).toEqual({ seed: 12, state: 12, draws: 0 });

    // Reset starts a new sequence from the game seed or an explicit seed.
    resetRngState(fresh.state, 55);
    expect(fresh.state.rngState).toEqual({ seed: 55, state: 55, draws: 0 });
    resetRngState(fresh.state);
    expect(fresh.state.rngState).toEqual({ seed: 12, state: 12, draws: 0 });

    // setRngState validates and clones; later changes to the input do not leak in.
    const input: RngState = { seed: 4, state: 9, draws: 3 };
    const stored = setRngState(fresh.state, input);
    expect(stored).toEqual({ seed: 4, state: 9, draws: 3 });
    expect(Object.isFrozen(stored)).toBe(true);
    input.state = 123;
    input.draws = 99;
    expect(fresh.state.rngState).toEqual({ seed: 4, state: 9, draws: 3 });
    for (const bad of [
      null,
      { seed: -1, state: 0, draws: 0 },
      { seed: 0, state: 0x100000000, draws: 0 },
      { seed: 0, state: 0, draws: 1.5 },
    ]) {
      expect(() => setRngState(fresh.state, bad as RngState)).toThrow('Invalid RNG state.');
    }
    expect(fresh.state.rngState).toEqual({ seed: 4, state: 9, draws: 3 });

    // Serialize and parse helpers round-trip exactly and reject malformed values.
    expect(serializeRngState(fresh.state.rngState!)).toBe(
      '{"seed":4,"state":9,"draws":3}',
    );
    expect(parseRngState(serializeRngState(fresh.state.rngState!))).toEqual({
      seed: 4,
      state: 9,
      draws: 3,
    });
    expect(parseRngState('{"seed":4,"state":9,"draws":3,"extra":true}')).toEqual({
      seed: 4,
      state: 9,
      draws: 3,
    });
    for (const bad of [
      '',
      'not json',
      'null',
      '[]',
      '{"seed":-1,"state":0,"draws":0}',
      '{"seed":0,"state":0}',
      '{"seed":0,"state":0,"draws":1.2}',
    ]) {
      expect(parseRngState(bad)).toBeNull();
    }
    expect(parseRngState(null as unknown as string)).toBeNull();
    expect(() => serializeRngState({ seed: -1, state: 0, draws: 0 })).toThrow(
      'Invalid RNG state.',
    );
  });

  test('draws follow the deterministic mulberry32 sequence and keep bounds', () => {
    const sim = Simulation.newGame(2);
    resetRngState(sim.state, 123456);
    const expected = referenceMulberry(123456, 64);
    for (let i = 0; i < expected.length; i++) {
      const value = nextRandom(sim.state);
      expect(value).toBe(expected[i]!);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
    expect(sim.state.rngState).toEqual({
      seed: 123456,
      state: (123456 + 64 * 0x6d2b79f5) >>> 0,
      draws: 64,
    });
    // Advance state arithmetic modulo 2^32, even across many draws.
    const wrapped = Simulation.newGame(3);
    resetRngState(wrapped.state, 0xffffffff);
    const v = nextRandom(wrapped.state);
    expect(wrapped.state.rngState!.state).toBe((0xffffffff + 0x6d2b79f5) >>> 0);
    expect(wrapped.state.rngState!.draws).toBe(1);
    expect(v).toBe(referenceMulberry(0xffffffff, 1)[0]!);

    // Same seed reproduces; a different seed diverges.
    const a = Simulation.newGame(4);
    const b = Simulation.newGame(4);
    const c = Simulation.newGame(5);
    resetRngState(a.state, 777);
    resetRngState(b.state, 777);
    resetRngState(c.state, 778);
    const seqA = Array.from({ length: 20 }, () => nextRandom(a.state));
    const seqB = Array.from({ length: 20 }, () => nextRandom(b.state));
    const seqC = Array.from({ length: 20 }, () => nextRandom(c.state));
    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    expect(a.state.rngState).toEqual(b.state.rngState);

    // Integer ranges stay in bounds and cover the requested numbers.
    const ints = Array.from({ length: 200 }, () => nextInt(a.state, 7));
    expect(ints.every((n) => Number.isInteger(n) && n >= 0 && n < 7)).toBe(true);
    expect(new Set(ints).size).toBeGreaterThan(1);
    const ranged = Array.from({ length: 200 }, () => nextIntRange(a.state, -3, 3));
    expect(ranged.every((n) => Number.isInteger(n) && n >= -3 && n <= 3)).toBe(true);
    expect(ranged).toContain(-3);
    expect(ranged).toContain(3);
    expect(nextInt(a.state, 1)).toBe(0);
    expect(nextIntRange(a.state, 5, 5)).toBe(5);

    // Chance: p<=0 and p>=1 are constant and do not consume draws; 0<p<1 draws once.
    const chance = Simulation.newGame(5);
    resetRngState(chance.state, 31);
    expect(nextChance(chance.state, 0)).toBe(false);
    expect(nextChance(chance.state, -0.2)).toBe(false);
    expect(nextChance(chance.state, 1)).toBe(true);
    expect(nextChance(chance.state, 2)).toBe(true);
    expect(chance.state.rngState!.draws).toBe(0);
    const beforeChance = readRngState(chance.state)!;
    const roll = nextChance(chance.state, 0.5);
    expect(chance.state.rngState!.draws).toBe(1);
    expect(roll).toBe(referenceMulberry(31, 1)[0]! < 0.5);
    expect(chance.state.rngState!.state).not.toBe(beforeChance.state);

    // pickRandom picks from the list and does not draw for an empty list.
    const picker = Simulation.newGame(6);
    resetRngState(picker.state, 88);
    expect(pickRandom(picker.state, [])).toBeUndefined();
    expect(picker.state.rngState!.draws).toBe(0);
    const items = ['a', 'b', 'c', 'd'] as const;
    for (let i = 0; i < 20; i++) {
      expect(items).toContain(pickRandom(picker.state, items) as (typeof items)[number]);
    }
    expect(picker.state.rngState!.draws).toBe(20);

    // Bad range arguments throw without consuming a draw.
    const guard = Simulation.newGame(7);
    resetRngState(guard.state, 9);
    const drawsBefore = guard.state.rngState!.draws;
    expect(() => nextInt(guard.state, 0)).toThrow(RangeError);
    expect(() => nextInt(guard.state, -2)).toThrow(RangeError);
    expect(() => nextInt(guard.state, 1.5)).toThrow(RangeError);
    expect(() => nextInt(guard.state, Number.NaN)).toThrow(RangeError);
    expect(() => nextIntRange(guard.state, 5, 1)).toThrow(RangeError);
    expect(() => nextIntRange(guard.state, 1.5, 3)).toThrow(RangeError);
    expect(() => nextIntRange(guard.state, Number.NaN, 3)).toThrow(RangeError);
    expect(() => nextChance(guard.state, Number.NaN)).toThrow(RangeError);
    expect(() => nextChance(guard.state, Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(guard.state.rngState!.draws).toBe(drawsBefore);
    expect(guard.state.rngState!.state).toBe(9);
  });

  test('same seed and the same actions produce identical results across two runs', () => {
    const run = (seed: number) => {
      const sim = Simulation.newGame(seed);
      resetRngState(sim.state, seed);
      const draws = Array.from({ length: 24 }, () => nextRandom(sim.state));
      const ints = [
        nextInt(sim.state, 10),
        nextIntRange(sim.state, -4, 4),
        nextChance(sim.state, 0.35),
        pickRandom(sim.state, ['north', 'east', 'south', 'west']),
      ];
      // A deterministic game action sequence: build the first legal road tile we find.
      let built = false;
      for (let y = 0; y < sim.size && !built; y++) {
        for (let x = 0; x < sim.size; x++) {
          if (sim.checkRoad(x, y).ok) {
            built = sim.buildRoad(x, y).ok;
            if (built) break;
          }
        }
      }
      expect(built).toBe(true);
      for (let i = 0; i < 5; i++) sim.tick();
      return {
        draws,
        ints,
        rng: readRngState(sim.state),
        seed: sim.state.seed,
        heights: sim.state.heights.slice(),
        roads: sim.state.roads.slice(),
        industries: sim.state.industries,
        towns: sim.state.towns,
        depots: sim.state.depots,
        stations: sim.state.stations,
        money: sim.state.money,
        buildSpend: sim.state.buildSpend,
        day: sim.state.day,
        tickInDay: sim.state.tickInDay,
        vehicles: sim.state.vehicles,
        routes: sim.state.routes,
        ledger: sim.state.ledger,
      };
    };

    const first = run(424242);
    const second = run(424242);
    expect(second).toEqual(first);
    expect(first.rng).toEqual(second.rng);
    expect(first.draws).toEqual(second.draws);
    expect(first.draws.length).toBe(24);
    expect(first.rng!.draws).toBeGreaterThanOrEqual(24 + 3);
    expect(first.roads.some(Boolean)).toBe(true);
    expect(first.industries.length).toBeGreaterThan(0);
    expect(first.towns.length).toBeGreaterThan(0);

    const different = run(424243);
    expect(different.draws).not.toEqual(first.draws);
    expect(different.heights).not.toEqual(first.heights);
  });

  test('FND-036 createNewGameState normalises seeds and keeps valid seeds and save round trip', () => {
    // Invalid explicit seeds are normalised with the shared 32-bit seed rule.
    expect(createNewGameState(Number.NaN).seed).toBe(normalizeSeed(Number.NaN));
    expect(createNewGameState(1.5).seed).toBe(normalizeSeed(1.5));
    expect(createNewGameState(-1).seed).toBe(normalizeSeed(-1));
    expect(createNewGameState(0x100000005).seed).toBe(normalizeSeed(0x100000005));
    expect(createNewGameState(Number.POSITIVE_INFINITY).seed).toBe(0);
    for (const bad of [Number.NaN, 1.5, -1, 0x100000005, Number.POSITIVE_INFINITY]) {
      const state = createNewGameState(bad);
      expect(Number.isInteger(state.seed)).toBe(true);
      expect(state.seed).toBeGreaterThanOrEqual(0);
      expect(state.seed).toBeLessThanOrEqual(0xffffffff);
    }
    // A normalised seed is the same as creating the game with that seed directly.
    const fromNaN = createNewGameState(Number.NaN);
    const fromZero = createNewGameState(0);
    expect(fromNaN.seed).toBe(0);
    expect(fromNaN.heights).toEqual(fromZero.heights);
    expect(fromNaN.industries).toEqual(fromZero.industries);
    expect(fromNaN.towns).toEqual(fromZero.towns);
    const fromFloat = createNewGameState(1.5);
    expect(fromFloat.seed).toBe(1);
    expect(fromFloat.heights).toEqual(createNewGameState(1).heights);
    const fromNegative = createNewGameState(-1);
    expect(fromNegative.seed).toBe(0xffffffff);
    expect(fromNegative.heights).toEqual(createNewGameState(0xffffffff).heights);
    // Explicit valid seeds stay unchanged.
    for (const seed of [0, 1, 42, 2024, 0xffffffff]) {
      expect(createNewGameState(seed).seed).toBe(seed);
    }
    // Save and load keep the normalised seed.
    const globalStore = globalThis as unknown as { localStorage?: StorageShim };
    const previous = globalStore.localStorage;
    const map = new Map<string, string>();
    const fake: StorageShim = {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        map.set(key, value);
      },
      removeItem: (key) => {
        map.delete(key);
      },
      clear: () => {
        map.clear();
      },
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: fake,
      configurable: true,
      writable: true,
    });
    try {
      const sim = Simulation.newGame(-7);
      expect(sim.state.seed).toBe(0xfffffff9);
      expect(saveGame(sim.state)).toEqual({ ok: true });
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) throw new Error('expected load to succeed');
      expect(loaded.state.seed).toBe(0xfffffff9);
      expect(JSON.parse(JSON.stringify(sim.state)).seed).toBe(0xfffffff9);
    } finally {
      if (previous === undefined) {
        delete globalStore.localStorage;
      } else {
        Object.defineProperty(globalThis, 'localStorage', {
          value: previous,
          configurable: true,
          writable: true,
        });
      }
    }
    expect(globalStore.localStorage).toBe(previous);
  });

  test('RNG state survives saveGame and loadGame and resumes the same sequence', () => {
    const globalStore = globalThis as unknown as { localStorage?: StorageShim };
    const previous = globalStore.localStorage;
    const map = new Map<string, string>();
    const fake: StorageShim = {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        map.set(key, value);
      },
      removeItem: (key) => {
        map.delete(key);
      },
      clear: () => {
        map.clear();
      },
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: fake,
      configurable: true,
      writable: true,
    });
    try {
      const sim = Simulation.newGame(2024);
      resetRngState(sim.state, 2024);
      for (let i = 0; i < 7; i++) nextRandom(sim.state);
      const before = readRngState(sim.state)!;
      expect(before).toEqual({ seed: 2024, state: sim.state.rngState!.state, draws: 7 });
      expect(hasSave()).toBe(false);

      const saved = saveGame(sim.state);
      expect(saved).toEqual({ ok: true });
      expect(hasSave()).toBe(true);
      const raw = [...map.values()][0]!;
      expect(raw).toContain('"rngState"');
      expect(JSON.parse(raw).rngState).toEqual(before);

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) throw new Error('expected load to succeed');
      expect(loaded.state.seed).toBe(2024);
      expect(loaded.state.rngState).toEqual(before);
      expect(readRngState(loaded.state)).toEqual(before);

      // The loaded state continues with exactly the same values as the original run.
      const resumed = Simulation.newGame(99);
      resumed.loadState(loaded.state);
      expect(resumed.state.rngState).toEqual(before);
      const originalNext = Array.from({ length: 12 }, () => nextRandom(sim.state));
      const resumedNext = Array.from({ length: 12 }, () => nextRandom(resumed.state));
      expect(resumedNext).toEqual(originalNext);
      expect(readRngState(resumed.state)).toEqual(readRngState(sim.state));
      expect(resumed.state.rngState).toEqual(sim.state.rngState);
      expect(resumed.state.rngState!.draws).toBe(7 + 12);
      expect(resumed.state.money).toBe(sim.state.money);

      // Saving again after resuming keeps the advanced state.
      const advanced = readRngState(sim.state)!;
      expect(saveGame(resumed.state)).toEqual({ ok: true });
      const reloaded = loadGame();
      expect(reloaded.ok).toBe(true);
      if (!reloaded.ok) throw new Error('expected second load to succeed');
      expect(reloaded.state.rngState).toEqual(advanced);
    } finally {
      if (previous === undefined) {
        delete globalStore.localStorage;
      } else {
        Object.defineProperty(globalThis, 'localStorage', {
          value: previous,
          configurable: true,
          writable: true,
        });
      }
    }
    expect(globalStore.localStorage).toBe(previous);
  });
});
