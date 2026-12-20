import { describe, expect, test } from 'bun:test';
import { getTownType } from '../../src/data/towns';
import { TICKS_PER_DAY } from '../../src/sim/cargo/recipes';
import { createSimContext } from '../../src/sim/core/state';
import { tick } from '../../src/sim/core/tick';
import {
  TOWN_DEMAND_RATES,
  deliverToTownDemand,
  getTownDemandProgress,
  townGrowthPointsPerBuilding,
} from '../../src/sim/towns/demand';
import {
  TOWN_GROWTH_RULES,
  TOWN_NATURAL_GROWTH_DAYS,
  advanceTownNaturalGrowth,
  getTownGrowthProgress,
  loadTownGrowth,
  naturalGrowthDaysForTownKind,
  saveTownGrowth,
  townGrowthTimerDays,
  validateTownGrowthState,
  type GameStateWithTownGrowth,
} from '../../src/sim/towns/growth';
import type { GameState, TileCoord, TownBuilding, TownKind, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

function makeBuilding(tile: TileCoord): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTownWorld(kind: TownKind, options: { size?: number; center?: TileCoord } = {}): GameState {
  const size = options.size ?? 15;
  const center = options.center ?? { x: 7, y: 7 };
  const town: TownState = {
    id: 1,
    name: `Test ${kind}`,
    kind,
    tile: { ...center },
    buildings: [makeBuilding(center)],
  };
  return {
    version: 9,
    seed: 1,
    mapSize: size,
    heights: new Array<number>(size * size).fill(1),
    roads: new Array<boolean>(size * size).fill(false),
    money: 50_000,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries: [],
    towns: [town],
    depots: [],
    stations: [],
    truck: null,
    company: { id: 1, name: 'Tycoon Transport', cash: 50_000, debt: 0, stats: {} },
    vehicles: [],
    routes: [],
    groups: [],
    unlocks: createUnlockState(),
    ledger: [],
    recipes: {},
    consumerDemand: {},
  };
}

function liveDays(state: GameState, days: number): void {
  const ctx = createSimContext(state);
  for (let i = 0; i < days * TICKS_PER_DAY; i++) tick(ctx);
}

function assertTownConnected(town: TownState): void {
  const tiles = new Set(town.buildings.map((building) => `${building.tile.x},${building.tile.y}`));
  expect(tiles.size).toBe(town.buildings.length);
  const visited = new Set<string>([`${town.tile.x},${town.tile.y}`]);
  const queue: TileCoord[] = [{ ...town.tile }];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const key = `${current.x + dx},${current.y + dy}`;
      if (tiles.has(key) && !visited.has(key)) {
        visited.add(key);
        queue.push({ x: current.x + dx, y: current.y + dy });
      }
    }
  }
  expect(visited.size).toBe(tiles.size);
}

function buildableTilesInRadius(kind: TownKind): number {
  const size = 21;
  const center = 10;
  const limit = getTownType(kind).radius + TOWN_GROWTH_RULES.radiusSlack;
  let count = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (Math.hypot(x - center, y - center) <= limit) count += 1;
    }
  }
  return count;
}

describe('TWN-011 natural town growth timer', () => {
  test('unserved towns grow on their kind timers: village 30, town 20, city 10 days', () => {
    expect(TOWN_NATURAL_GROWTH_DAYS).toEqual({ village: 30, town: 20, city: 10 });
    expect(TOWN_GROWTH_RULES.naturalGrowthDays).toBe(TOWN_NATURAL_GROWTH_DAYS);
    expect(naturalGrowthDaysForTownKind('village')).toBe(30);
    expect(naturalGrowthDaysForTownKind('town')).toBe(20);
    expect(naturalGrowthDaysForTownKind('city')).toBe(10);
    expect(() => naturalGrowthDaysForTownKind('hamlet')).toThrow('Unknown town kind');

    for (const kind of ['village', 'town', 'city'] as const) {
      const state = makeTownWorld(kind);
      const interval = TOWN_NATURAL_GROWTH_DAYS[kind];

      // One day short of the timer: no building yet, clock is live and timer holds the days.
      liveDays(state, interval - 1);
      expect(state.day).toBe(interval - 1);
      expect(state.towns[0].buildings).toHaveLength(1);
      const progress = getTownGrowthProgress(state, 1);
      expect(getTownDemandProgress(state, 1).settledDays).toBe(interval - 1);
      expect(progress.growthTimerDays).toBe(interval - 1);
      expect(townGrowthTimerDays(state, 1)).toBe(interval - 1);

      // The rollover that reaches the kind interval adds one building on the delivery path rules.
      liveDays(state, 1);
      const town = state.towns[0];
      expect(state.day).toBe(interval);
      expect(town.buildings).toHaveLength(2);
      expect(progress.growthTimerDays).toBe(0);
      expect(progress.buildingsAdded).toBe(1);
      expect(progress.spentGrowthPoints).toBe(0);
      expect(progress.supply.growthPoints).toBe(0);
      expect(town.buildings[1].tile).toEqual({ x: 7, y: 6 });
      assertTownConnected(town);
    }
  });

  test('full demand speeds growth and the delivery path stays the fast lane', () => {
    // Unserved village: one settled day adds one timer day.
    const unserved = makeTownWorld('village');
    liveDays(unserved, 1);
    expect(getTownGrowthProgress(unserved, 1).growthTimerDays).toBe(1);
    expect(unserved.towns[0].buildings).toHaveLength(1);

    // Fully supplied village day: one settled day adds two timer days.
    const supplied = makeTownWorld('village');
    const rates = TOWN_DEMAND_RATES.village;
    const deliveries: Array<[string, number]> = [
      ['bread', rates.food],
      ['goods', rates.goods],
      ['fuel', rates.fuel],
      ['mail', rates.mail],
    ];
    for (const [cargoId, amount] of deliveries) {
      deliverToTownDemand(supplied, 1, cargoId, amount);
    }
    liveDays(supplied, 1);
    const demandProgress = getTownDemandProgress(supplied, 1);
    expect(demandProgress.settledDays).toBe(1);
    expect(demandProgress.lastSatisfaction).toBe(1);
    expect(demandProgress.fullDays).toBe(1);
    expect(getTownGrowthProgress(supplied, 1).growthTimerDays).toBe(
      TOWN_GROWTH_RULES.fullDemandTimerMultiplier,
    );
    expect(supplied.towns[0].buildings).toHaveLength(1);
    // Full demand halves the delivery threshold from 8 to 6 points per building.
    expect(townGrowthPointsPerBuilding(supplied, 1)).toBe(6);
    expect(townGrowthPointsPerBuilding(unserved, 1)).toBe(16);

    // With full demand every day, the village reaches a natural building in 15 days, not 30.
    const fast = makeTownWorld('village');
    const almost = advanceTownNaturalGrowth(fast, 1, 14, { fullDemand: true });
    expect(almost.timerDaysAdded).toBe(28);
    expect(almost.growthTimerDays).toBe(28);
    expect(almost.buildingsAdded).toEqual([]);
    expect(fast.towns[0].buildings).toHaveLength(1);
    const reached = advanceTownNaturalGrowth(fast, 1, 1, { fullDemand: true });
    expect(reached.timerDaysAdded).toBe(2);
    expect(reached.growthTimerDays).toBe(0);
    expect(reached.buildingsAdded).toHaveLength(1);
    expect(fast.towns[0].buildings).toHaveLength(2);
    assertTownConnected(fast.towns[0]);

    const slow = makeTownWorld('village');
    advanceTownNaturalGrowth(slow, 1, 29);
    expect(slow.towns[0].buildings).toHaveLength(1);
    const slowReached = advanceTownNaturalGrowth(slow, 1, 1);
    expect(slowReached.buildingsAdded).toHaveLength(1);
    expect(slow.towns[0].buildings).toHaveLength(2);
  });

  test('natural growth is capped to the kind radius', () => {
    for (const kind of ['village', 'town', 'city'] as const) {
      const state = makeTownWorld(kind, { size: 21, center: { x: 10, y: 10 } });
      const expected = buildableTilesInRadius(kind);
      const town = state.towns[0];
      const progress = getTownGrowthProgress(state, 1);
      const limit = getTownType(kind).radius + TOWN_GROWTH_RULES.radiusSlack;
      let addedTotal = 0;
      let result = advanceTownNaturalGrowth(state, 1, 500);
      for (let attempt = 0; attempt < 20; attempt++) {
        addedTotal += result.buildingsAdded.length;
        if (result.capped || result.buildingsAdded.length === 0) break;
        result = advanceTownNaturalGrowth(state, 1, 500);
      }

      expect(result.capped).toBe(true);
      expect(result.growthTimerDays).toBe(0);
      expect(addedTotal).toBe(expected - 1);
      expect(town.buildings).toHaveLength(expected);
      expect(progress.buildingsAdded).toBe(expected - 1);
      expect(progress.spentGrowthPoints).toBe(0);
      expect(progress.supply.growthPoints).toBe(0);
      for (const building of town.buildings) {
        expect(Math.hypot(building.tile.x - 10, building.tile.y - 10)).toBeLessThanOrEqual(
          limit + 1e-9,
        );
      }
      assertTownConnected(town);

      // Later timer days find no tile outside the radius and add nothing.
      const again = advanceTownNaturalGrowth(state, 1, 1000);
      expect(again.capped).toBe(true);
      expect(again.buildingsAdded).toEqual([]);
      expect(again.growthTimerDays).toBe(0);
      expect(town.buildings).toHaveLength(expected);
    }
  });

  test('timer saves, loads and validates, including old progress without the timer field', () => {
    const state = makeTownWorld('village');
    liveDays(state, 5);
    const save = saveTownGrowth(state);
    expect(JSON.parse(JSON.stringify(save))).toEqual(save);
    const restored = makeTownWorld('village');
    delete (restored as GameStateWithTownGrowth).townGrowth;
    const loaded = loadTownGrowth(restored, JSON.parse(JSON.stringify(save)));
    expect(loaded).toEqual(state.townGrowth);
    expect(townGrowthTimerDays(restored, 1)).toBe(5);

    // Old progress without growthTimerDays is valid and starts the timer from zero.
    const legacyState = makeTownWorld('village');
    liveDays(legacyState, 3);
    const legacyProgress = getTownGrowthProgress(legacyState, 1);
    delete legacyProgress.growthTimerDays;
    expect(validateTownGrowthState(legacyState.townGrowth, legacyState.towns)).toEqual([]);
    expect(townGrowthTimerDays(legacyState, 1)).toBe(0);
    liveDays(legacyState, 1);
    expect(getTownGrowthProgress(legacyState, 1).growthTimerDays).toBe(1);

    const badTimer = makeTownWorld('village');
    liveDays(badTimer, 1);
    getTownGrowthProgress(badTimer, 1).growthTimerDays = -1;
    expect(validateTownGrowthState(badTimer.townGrowth, badTimer.towns).join(' ')).toContain(
      'growthTimerDays',
    );
    expect(() => advanceTownNaturalGrowth(makeTownWorld('village'), 1, -1)).toThrow(
      'finite number that is zero or more',
    );
    expect(() => advanceTownNaturalGrowth(makeTownWorld('village'), 999, 1)).toThrow('Unknown town');
  });
});
