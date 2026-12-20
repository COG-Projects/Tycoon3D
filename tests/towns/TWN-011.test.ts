import { describe, expect, test } from 'bun:test';
import { getTownType } from '../../src/data/towns';
import {
  TOWN_GROWTH_RULES,
  TOWN_NATURAL_GROWTH_RULES,
  advanceTownNaturalGrowth,
  getTownGrowth,
  getTownGrowthProgress,
  loadTownGrowth,
  naturalGrowthDaysFor,
  saveTownGrowth,
  validateTownGrowthState,
  type GameStateWithTownGrowth,
} from '../../src/sim/towns/growth';
import {
  advanceLiveTownGrowth,
  advanceTownDemandDays,
  deliverToTownDemand,
  townDemandFullyMet,
} from '../../src/sim/towns/demand';
import type { GameState, TileCoord, TownBuilding, TownKind, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

const SIZE = 31;
const VILLAGE_CENTER: TileCoord = { x: 5, y: 5 };
const TOWN_CENTER: TileCoord = { x: 15, y: 5 };
const CITY_CENTER: TileCoord = { x: 22, y: 20 };

function makeBuilding(tile: TileCoord): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTown(id: number, kind: TownKind, tile: TileCoord): TownState {
  return {
    id,
    name: `Test ${kind} ${id}`,
    kind,
    tile: { ...tile },
    buildings: [makeBuilding(tile)],
  };
}

function makeWorld(towns?: TownState[]): GameState {
  return {
    version: 9,
    seed: 1,
    mapSize: SIZE,
    heights: new Array<number>(SIZE * SIZE).fill(1),
    roads: new Array<boolean>(SIZE * SIZE).fill(false),
    money: 50_000,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries: [],
    towns: towns ?? [
      makeTown(1, 'village', VILLAGE_CENTER),
      makeTown(2, 'town', TOWN_CENTER),
      makeTown(3, 'city', CITY_CENTER),
    ],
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

function cloneState<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function townOf(state: GameState, townId: number): TownState {
  const town = state.towns.find((item) => item.id === townId);
  if (!town) throw new Error(`Missing town ${townId}.`);
  return town;
}

describe('TWN-011 natural town growth timer', () => {
  test('unserved towns grow slowly on the kind timer: village 30, town 20, city 10 days', () => {
    expect(TOWN_NATURAL_GROWTH_RULES.daysByKind).toEqual({ village: 30, town: 20, city: 10 });
    expect(TOWN_NATURAL_GROWTH_RULES.fullDemandStepsPerDay).toBe(2);
    expect(naturalGrowthDaysFor('village')).toBe(30);
    expect(naturalGrowthDaysFor('town')).toBe(20);
    expect(naturalGrowthDaysFor('city')).toBe(10);
    expect(() => naturalGrowthDaysFor('metropolis')).toThrow('Unknown town kind');

    const state = makeWorld();

    // Village: 29 days earn 29 of 30 steps; day 30 adds exactly one building.
    const villageDay29 = advanceTownNaturalGrowth(state, 1, 29);
    expect(villageDay29.kind).toBe('village');
    expect(villageDay29.intervalDays).toBe(30);
    expect(villageDay29.stepsPerDay).toBe(1);
    expect(villageDay29.steps).toBe(29);
    expect(villageDay29.naturalDays).toBe(29);
    expect(villageDay29.buildingsAdded).toEqual([]);
    expect(villageDay29.naturalBuildings).toBe(0);
    expect(villageDay29.totalBuildings).toBe(1);
    expect(villageDay29.capped).toBe(false);
    const villageDay30 = advanceTownNaturalGrowth(state, 1, 1);
    expect(villageDay30.naturalDays).toBe(0);
    expect(villageDay30.naturalBuildings).toBe(1);
    expect(villageDay30.totalBuildings).toBe(2);
    expect(townOf(state, 1).buildings).toHaveLength(2);
    expect(villageDay30.buildingsAdded[0].tile).not.toEqual(VILLAGE_CENTER);

    // Town: 20 days per natural building.
    expect(advanceTownNaturalGrowth(state, 2, 19).naturalBuildings).toBe(0);
    expect(advanceTownNaturalGrowth(state, 2, 1).naturalBuildings).toBe(1);

    // City: 10 days per natural building.
    expect(advanceTownNaturalGrowth(state, 3, 9).naturalBuildings).toBe(0);
    expect(advanceTownNaturalGrowth(state, 3, 1).naturalBuildings).toBe(1);

    // Natural growth counts in the shared growth progress.
    expect(getTownGrowthProgress(state, 1).buildingsAdded).toBe(1);
    expect(getTownGrowthProgress(state, 2).buildingsAdded).toBe(1);
    expect(getTownGrowthProgress(state, 3).buildingsAdded).toBe(1);
    expect(getTownGrowthProgress(state, 1).naturalDays).toBe(0);

    // Zero days change nothing and bad input is refused.
    const before = JSON.stringify(townOf(state, 1).buildings);
    const zero = advanceTownNaturalGrowth(state, 1, 0);
    expect(zero.buildingsAdded).toEqual([]);
    expect(zero.naturalDays).toBe(0);
    expect(JSON.stringify(townOf(state, 1).buildings)).toBe(before);
    expect(() => advanceTownNaturalGrowth(state, 1, -1)).toThrow('whole number');
    expect(() => advanceTownNaturalGrowth(state, 1, 1.5)).toThrow('whole number');
    expect(() => advanceTownNaturalGrowth(state, 999, 1)).toThrow('Unknown town');
    expect(() => advanceTownNaturalGrowth(state, 1, 1, null as never)).toThrow('options must be an object');
  });

  test('full demand speeds natural growth', () => {
    // Same village: 15 days with full demand earn 30 steps, while 29 unserved days do not.
    const state = makeWorld([makeTown(1, 'village', VILLAGE_CENTER)]);
    const unservedHalf = advanceTownNaturalGrowth(state, 1, 14);
    expect(unservedHalf.naturalDays).toBe(14);
    expect(unservedHalf.naturalBuildings).toBe(0);
    const fullPart = advanceTownNaturalGrowth(state, 1, 7, { fullDemand: true });
    expect(fullPart.stepsPerDay).toBe(2);
    expect(fullPart.steps).toBe(14);
    expect(fullPart.naturalDays).toBe(28);
    expect(fullPart.naturalBuildings).toBe(0);
    const fullDay = advanceTownNaturalGrowth(state, 1, 1, { fullDemand: true });
    expect(fullDay.steps).toBe(2);
    expect(fullDay.naturalDays).toBe(0);
    expect(fullDay.naturalBuildings).toBe(1);
    expect(fullDay.totalBuildings).toBe(2);

    // Full demand of a village is bread 2, goods 1, fuel 1, mail 1 (5 units, 6 growth points).
    const served = makeWorld([makeTown(1, 'village', VILLAGE_CENTER)]);
    expect(townDemandFullyMet(served, 1)).toBe(false);
    deliverToTownDemand(served, 1, 'bread', 2);
    deliverToTownDemand(served, 1, 'goods', 1);
    deliverToTownDemand(served, 1, 'fuel', 1);
    deliverToTownDemand(served, 1, 'mail', 1);
    advanceTownDemandDays(served, 1, 1);
    expect(townDemandFullyMet(served, 1)).toBe(true);
    expect(townOf(served, 1).buildings).toHaveLength(1);
    const liveFull = advanceLiveTownGrowth(served, 1, 15);
    expect(liveFull.stepsPerDay).toBe(2);
    expect(liveFull.steps).toBe(30);
    expect(liveFull.intervalDays).toBe(30);
    expect(liveFull.naturalBuildings).toBe(1);
    expect(liveFull.naturalDays).toBe(0);
    expect(liveFull.totalBuildings).toBe(2);

    // An unserved settled day is not full demand: 15 days only reach half the timer.
    const starved = makeWorld([makeTown(1, 'village', VILLAGE_CENTER)]);
    advanceTownDemandDays(starved, 1, 1);
    expect(townDemandFullyMet(starved, 1)).toBe(false);
    const slowHalf = advanceLiveTownGrowth(starved, 1, 15);
    expect(slowHalf.stepsPerDay).toBe(1);
    expect(slowHalf.steps).toBe(15);
    expect(slowHalf.naturalDays).toBe(15);
    expect(slowHalf.naturalBuildings).toBe(0);
    const slowFull = advanceLiveTownGrowth(starved, 1, 15);
    expect(slowFull.naturalDays).toBe(0);
    expect(slowFull.naturalBuildings).toBe(1);
    expect(townOf(starved, 1).buildings).toHaveLength(2);
    expect(() => advanceLiveTownGrowth(starved, 999, 1)).toThrow('Unknown town');
  });

  test('natural growth is capped to the kind radius', () => {
    const state = makeWorld([makeTown(1, 'village', VILLAGE_CENTER)]);
    const type = getTownType('village');
    const limit = type.radius + TOWN_GROWTH_RULES.radiusSlack;
    const town = townOf(state, 1);
    let added = 0;
    let capped = false;
    for (let call = 0; call < 100 && !capped; call++) {
      const result = advanceTownNaturalGrowth(state, 1, 30);
      added += result.naturalBuildings;
      capped = result.capped;
    }
    expect(capped).toBe(true);
    expect(added).toBeGreaterThan(0);
    expect(town.buildings.length).toBeGreaterThan(1);
    // Every building stays inside the village kind radius plus the shared slack.
    const keys = new Set<string>();
    for (const building of town.buildings) {
      const distance = Math.hypot(building.tile.x - VILLAGE_CENTER.x, building.tile.y - VILLAGE_CENTER.y);
      expect(distance).toBeLessThanOrEqual(limit + 1e-9);
      keys.add(`${building.tile.x},${building.tile.y}`);
    }
    expect(keys.size).toBe(town.buildings.length);
    // On flat empty land every tile inside the radius is used: 1 + 38 lattice tiles.
    const inside = [];
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        if (Math.hypot(dx, dy) <= limit) inside.push({ dx, dy });
      }
    }
    expect(town.buildings.length).toBe(inside.length);
    const total = town.buildings.length;
    // At the cap the timer adds nothing more and stays at zero.
    const more = advanceTownNaturalGrowth(state, 1, 300);
    expect(more.capped).toBe(true);
    expect(more.buildingsAdded).toEqual([]);
    expect(more.naturalBuildings).toBe(0);
    expect(more.naturalDays).toBe(0);
    expect(town.buildings).toHaveLength(total);
    expect(advanceTownNaturalGrowth(state, 1, 30, { fullDemand: true }).buildingsAdded).toEqual([]);
  });

  test('the natural timer saves and validates with the growth state', () => {
    const state = makeWorld([makeTown(1, 'village', VILLAGE_CENTER)]);
    advanceTownNaturalGrowth(state, 1, 17);
    expect(getTownGrowthProgress(state, 1).naturalDays).toBe(17);
    const growth = getTownGrowth(state);
    expect(validateTownGrowthState(growth, state.towns)).toEqual([]);
    expect(
      validateTownGrowthState({ version: 1, towns: { '1': { ...growth.towns['1'], naturalDays: -1 } } }).join(' '),
    ).toContain('naturalDays must be a whole number that is zero or more.');
    expect(
      validateTownGrowthState({ version: 1, towns: { '1': { ...growth.towns['1'], naturalDays: 1.5 } } }).join(' '),
    ).toContain('naturalDays must be a whole number that is zero or more.');
    // Old progress without naturalDays still validates and reads as timer zero.
    const old = cloneState(growth.towns['1']);
    delete old.naturalDays;
    expect(validateTownGrowthState({ version: 1, towns: { '1': old } }, state.towns)).toEqual([]);
    const oldState = makeWorld([makeTown(1, 'village', VILLAGE_CENTER)]);
    (oldState as GameStateWithTownGrowth).townGrowth = { version: 1, towns: { '1': old } };
    expect(getTownGrowthProgress(oldState, 1).naturalDays).toBeUndefined();
    expect(advanceTownNaturalGrowth(oldState, 1, 1).naturalDays).toBe(1);
    expect(getTownGrowthProgress(oldState, 1).naturalDays).toBe(1);

    // Versioned save and load keep the timer and the buildings added so far.
    const saved = saveTownGrowth(state);
    expect(saved.version).toBe(1);
    const parsed = JSON.parse(JSON.stringify(saved)) as ReturnType<typeof saveTownGrowth>;
    const loadedState = makeWorld([makeTown(1, 'village', VILLAGE_CENTER)]);
    const loaded = loadTownGrowth(loadedState, parsed);
    expect(loaded).toEqual(state.townGrowth);
    expect(getTownGrowthProgress(loadedState, 1).naturalDays).toBe(17);
    expect(advanceTownNaturalGrowth(loadedState, 1, 13).naturalBuildings).toBe(1);
    expect(advanceTownNaturalGrowth(state, 1, 13).naturalBuildings).toBe(1);
    expect(loadedState.towns).toEqual(state.towns);
    expect(loadedState.townGrowth).toEqual(state.townGrowth);
  });
});
