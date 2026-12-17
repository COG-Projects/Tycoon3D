import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { SETTINGS } from '../../src/data/settings';
import { Simulation } from '../../src/sim/simulation';

// Golden world snapshots. If terrain, industry or town generation changes, these fail.
// Update them only when a card asks for a deliberate world generation change.
interface GoldenSeed {
  seed: number;
  heights: string;
  industries: string;
  towns: string;
  heightCount: number;
  industryCount: number;
  townCount: number;
  buildingCount: number;
  money: number;
  mapSize: number;
}

const GOLDEN_SEEDS: readonly GoldenSeed[] = [
  {
    seed: 1,
    heights: '50e8fa49e8db2684',
    industries: '713730eb6b7f2d2a',
    towns: '168c239e5a41f003',
    heightCount: 16384,
    industryCount: 24,
    townCount: 6,
    buildingCount: 83,
    money: 50_000,
    mapSize: 128,
  },
  {
    seed: 42,
    heights: '171558e58109c50c',
    industries: '33bbb878d93aa14c',
    towns: '962a8fc84bbd7128',
    heightCount: 16384,
    industryCount: 24,
    townCount: 6,
    buildingCount: 85,
    money: 50_000,
    mapSize: 128,
  },
  {
    seed: 12345,
    heights: 'dc996f1636a15bbd',
    industries: 'a09853360bac6604',
    towns: 'bb91621f4aebc18e',
    heightCount: 16384,
    industryCount: 24,
    townCount: 6,
    buildingCount: 85,
    money: 50_000,
    mapSize: 128,
  },
  {
    seed: 2024,
    heights: 'c7b92c352c704061',
    industries: '4352ceab7be279d9',
    towns: '0089ec13fd1b4142',
    heightCount: 16384,
    industryCount: 24,
    townCount: 6,
    buildingCount: 85,
    money: 50_000,
    mapSize: 128,
  },
  {
    seed: 31337,
    heights: '13cb972b6e599f0b',
    industries: 'f59709c2da2f80fc',
    towns: '691038c6b6a4059f',
    heightCount: 16384,
    industryCount: 24,
    townCount: 6,
    buildingCount: 84,
    money: 50_000,
    mapSize: 128,
  },
];

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}

describe('QA-001 golden seed tests', () => {
  test('fixed seeds lock heights, industries, towns and starting money', () => {
    for (const golden of GOLDEN_SEEDS) {
      const state = Simulation.newGame(golden.seed).state;
      const label = `seed ${golden.seed}`;

      expect(state.seed, label).toBe(golden.seed);
      expect(state.mapSize, label).toBe(golden.mapSize);
      expect(state.money, label).toBe(golden.money);
      expect(state.money, label).toBe(SETTINGS.startingMoney);

      expect(state.heights.length, label).toBe(golden.heightCount);
      expect(state.heights.length, label).toBe(state.mapSize * state.mapSize);
      expect(hash(state.heights), label).toBe(golden.heights);

      expect(state.industries.length, label).toBe(golden.industryCount);
      expect(hash(state.industries), label).toBe(golden.industries);

      expect(state.towns.length, label).toBe(golden.townCount);
      const buildingCount = state.towns.reduce((sum, town) => sum + town.buildings.length, 0);
      expect(buildingCount, label).toBe(golden.buildingCount);
      expect(hash(state.towns), label).toBe(golden.towns);
    }
  });

  test('the same seed generates exactly the same world twice', () => {
    for (const golden of GOLDEN_SEEDS) {
      const first = Simulation.newGame(golden.seed).state;
      const second = Simulation.newGame(golden.seed).state;
      const label = `seed ${golden.seed}`;
      expect(hash(first.heights), label).toBe(hash(second.heights));
      expect(hash(first.industries), label).toBe(hash(second.industries));
      expect(hash(first.towns), label).toBe(hash(second.towns));
      expect(second.money, label).toBe(first.money);
    }
  });

  test('all golden seeds use the shared starting money and map size', () => {
    expect(GOLDEN_SEEDS.length).toBeGreaterThanOrEqual(3);
    expect(SETTINGS.startingMoney).toBe(50_000);
    for (const golden of GOLDEN_SEEDS) {
      expect(golden.money).toBe(SETTINGS.startingMoney);
      expect(golden.mapSize).toBe(SETTINGS.mapSize);
    }
  });
});
