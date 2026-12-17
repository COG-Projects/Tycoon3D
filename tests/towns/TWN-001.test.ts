import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { loadGame, saveGame, validateGameState } from '../../src/save';
import { createNewGameState } from '../../src/sim/core/state';
import { Simulation } from '../../src/sim/simulation';
import {
  TOWN_GROWTH_RULES,
  canTownGrowAt,
  createTownGrowthState,
  deliverTownCargo,
  getTownGrowth,
  getTownGrowthProgress,
  growTown,
  loadTownGrowth,
  saveTownGrowth,
  validateTownGrowthState,
  type GameStateWithTownGrowth,
} from '../../src/sim/towns/growth';
import type { GameState, TileCoord, TownBuilding, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';
import { isTownBuildableTile } from '../../src/sim/world/townPlacement';

const CENTER: TileCoord = { x: 7, y: 7 };

function makeBuilding(tile: TileCoord): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTownWorld(options: {
  heights?: number[];
  roads?: boolean[];
  towns?: TownState[];
} = {}): GameState {
  const size = 15;
  const heights = options.heights ?? new Array<number>(size * size).fill(1);
  const roads = options.roads ?? new Array<boolean>(size * size).fill(false);
  const towns = options.towns ?? [
    {
      id: 1,
      name: 'Testville',
      kind: 'village',
      tile: { ...CENTER },
      buildings: [makeBuilding(CENTER)],
    },
  ];
  return {
    version: 9,
    seed: 1,
    mapSize: size,
    heights,
    roads,
    money: 50_000,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries: [],
    towns,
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

function tileKey(tile: TileCoord): string {
  return `${tile.x},${tile.y}`;
}

function assertTownConnected(town: TownState): void {
  const tiles = new Set(town.buildings.map((building) => tileKey(building.tile)));
  expect(tiles.size).toBe(town.buildings.length);
  expect(tiles.has(tileKey(town.tile))).toBe(true);
  const visited = new Set<string>([tileKey(town.tile)]);
  const queue: TileCoord[] = [{ ...town.tile }];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const key = tileKey({ x: current.x + dx, y: current.y + dy });
      if (!tiles.has(key) || visited.has(key)) continue;
      visited.add(key);
      queue.push({ x: current.x + dx, y: current.y + dy });
    }
  }
  expect(visited.size).toBe(tiles.size);
}

function installMemoryStorage(): { restore: () => void } {
  const store = new Map<string, string>();
  const mockStorage = {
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
  };
  const previous = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = mockStorage;
  return {
    restore: () => {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
}

describe('TWN-001 town growth simulation', () => {
  test('towns grow when they receive goods, food, fuel or mail', () => {
    const state = makeTownWorld();
    const town = state.towns[0];
    expect(town.buildings).toHaveLength(1);
    expect(getTownGrowth(state)).toEqual(createTownGrowthState());

    // Food: bread is 1 growth point per unit. 3 units do not reach the 8 point threshold.
    const partial = deliverTownCargo(state, town.id, 'bread', 3);
    expect(partial.growthPointsEarned).toBe(3);
    expect(partial.totalGrowthPoints).toBe(3);
    expect(partial.unspentGrowthPoints).toBe(3);
    expect(partial.buildingsAdded).toEqual([]);
    expect(town.buildings).toHaveLength(1);

    // 5 more bread reaches 8 points and adds one building.
    const first = deliverTownCargo(state, town.id, 'bread', 5);
    expect(first.growthPointsEarned).toBe(5);
    expect(first.totalGrowthPoints).toBe(8);
    expect(first.unspentGrowthPoints).toBe(0);
    expect(first.buildingsAdded).toHaveLength(1);
    expect(town.buildings).toHaveLength(2);
    expect(first.buildingsAdded[0].tile).toEqual({ x: 7, y: 6 });
    expect(first.buildingsAdded[0].floors).toBe(1);
    expect(first.buildingsAdded[0].variant).toBeGreaterThanOrEqual(0);
    expect(first.buildingsAdded[0].variant).toBeLessThan(12);
    expect(first.buildingsAdded[0].rotation).toBeGreaterThanOrEqual(0);
    expect(first.buildingsAdded[0].rotation).toBeLessThan(4);

    // Goods are 2 points per unit, so 4 goods add one building.
    const goods = deliverTownCargo(state, town.id, 'goods', 4);
    expect(goods.growthPointsEarned).toBe(8);
    expect(goods.buildingsAdded).toHaveLength(1);
    expect(town.buildings).toHaveLength(3);

    // Fuel and mail are 1 point per unit, so 8 units each add one building.
    const fuel = deliverTownCargo(state, town.id, 'fuel', 8);
    expect(fuel.growthPointsEarned).toBe(8);
    expect(fuel.buildingsAdded).toHaveLength(1);
    const mail = deliverTownCargo(state, town.id, 'mail', 8);
    expect(mail.growthPointsEarned).toBe(8);
    expect(mail.buildingsAdded).toHaveLength(1);
    expect(town.buildings).toHaveLength(5);
    expect(mail.totalGrowthPoints).toBe(32);
    expect(mail.unspentGrowthPoints).toBe(0);
    assertTownConnected(town);

    const progress = getTownGrowthProgress(state, town.id);
    expect(progress.townId).toBe(town.id);
    expect(progress.buildingsAdded).toBe(4);
    expect(progress.spentGrowthPoints).toBe(32);
    expect(progress.supply.byCategory).toEqual({ food: 8, goods: 4, fuel: 8, mail: 8 });
    expect(progress.supply.delivered).toEqual({ bread: 8, goods: 4, fuel: 8, mail: 8 });
    expect(progress.supply.growthPoints).toBe(32);

    // Every town-demand cargo works and earns its catalog growth weight.
    const cargoChecks: Array<{ cargoId: string; category: 'food' | 'goods' | 'fuel' | 'mail'; amount: number }> = [
      { cargoId: 'bread', category: 'food', amount: 8 },
      { cargoId: 'milk', category: 'food', amount: 8 },
      { cargoId: 'goods', category: 'goods', amount: 4 },
      { cargoId: 'fuel', category: 'fuel', amount: 8 },
      { cargoId: 'mail', category: 'mail', amount: 8 },
      { cargoId: 'parcels', category: 'mail', amount: 8 },
    ];
    for (const check of cargoChecks) {
      const fresh = makeTownWorld();
      const result = deliverTownCargo(fresh, 1, check.cargoId, check.amount);
      expect(result.growthPointsEarned).toBe(8);
      expect(result.buildingsAdded).toHaveLength(1);
      expect(fresh.towns[0].buildings).toHaveLength(2);
      const progressFresh = getTownGrowthProgress(fresh, 1);
      expect(progressFresh.supply.delivered[check.cargoId]).toBe(check.amount);
      expect(progressFresh.supply.byCategory[check.category]).toBe(check.amount);
      assertTownConnected(fresh.towns[0]);
    }

    // Cargos with no town demand and bad input are refused without adding buildings.
    expect(() => deliverTownCargo(state, town.id, 'grain', 1)).toThrow('not accepted by towns');
    expect(() => deliverTownCargo(state, 999, 'bread', 1)).toThrow('Unknown town');
    expect(() => deliverTownCargo(state, town.id, 'bread', -1)).toThrow('whole number');
    expect(() => deliverTownCargo(state, town.id, 'bread', 1.5)).toThrow('whole number');
    expect(() => deliverTownCargo(state, town.id, 'not_a_cargo', 1)).toThrow('Unknown cargo');
    expect(town.buildings).toHaveLength(5);
  });

  test('growth adds buildings on valid tiles and respects roads, terrain and other sites', () => {
    const size = 15;
    const heights = new Array<number>(size * size).fill(1);
    const roads = new Array<boolean>(size * size).fill(false);
    const index = (x: number, y: number): number => y * size + x;
    // Block the east neighbor with a road, the west neighbor with water, and the south
    // neighbor with a slope (height step next to a hill).
    roads[index(8, 7)] = true;
    heights[index(6, 7)] = 0;
    heights[index(7, 9)] = 2;
    const depotTile = { x: 6, y: 6 };
    const stationTile = { x: 8, y: 6 };
    const industryTiles = [
      { x: 10, y: 7 },
      { x: 11, y: 7 },
      { x: 10, y: 8 },
    ];
    const state = makeTownWorld({
      heights,
      roads,
      towns: [
        {
          id: 1,
          name: 'Testville',
          kind: 'village',
          tile: { ...CENTER },
          buildings: [makeBuilding(CENTER)],
        },
      ],
    });
    state.depots.push({ id: 1, tile: depotTile, orientation: 0 });
    state.stations.push({
      id: 1,
      tile: stationTile,
      orientation: 0,
      industryId: null,
      waiting: 0,
    });
    state.industries.push({
      id: 1,
      typeId: 'quarry',
      tile: { x: 10, y: 7 },
      rotation: 0,
      tiles: industryTiles.map((tile) => ({ ...tile })),
      stock: 0,
      inputStock: 0,
    });

    // Direct tile checks: valid free tile, road, water, slope, occupied, depot, station,
    // industry margin, outside the town radius and out of bounds.
    expect(canTownGrowAt(state, 1, { x: 7, y: 6 })).toBe(true);
    expect(canTownGrowAt(state, 1, { x: 8, y: 7 })).toBe(false);
    expect(canTownGrowAt(state, 1, { x: 6, y: 7 })).toBe(false);
    expect(canTownGrowAt(state, 1, { x: 7, y: 8 })).toBe(false);
    expect(canTownGrowAt(state, 1, CENTER)).toBe(false);
    expect(canTownGrowAt(state, 1, depotTile)).toBe(false);
    expect(canTownGrowAt(state, 1, stationTile)).toBe(false);
    expect(canTownGrowAt(state, 1, { x: 9, y: 7 })).toBe(false);
    expect(canTownGrowAt(state, 1, { x: 11, y: 7 })).toBe(false);
    expect(canTownGrowAt(state, 1, { x: 7, y: 11 })).toBe(false);
    expect(canTownGrowAt(state, 1, { x: -1, y: 6 })).toBe(false);
    expect(canTownGrowAt(state, 1, { x: 15, y: 6 })).toBe(false);

    // First building must avoid the road, water and slope and take the one free neighbor.
    const first = growTown(state, 1);
    expect(first).toEqual([]);
    const delivery = deliverTownCargo(state, 1, 'goods', 4);
    expect(delivery.buildingsAdded).toHaveLength(1);
    expect(delivery.buildingsAdded[0].tile).toEqual({ x: 7, y: 6 });

    // More goods add more buildings; every new building must be valid and connected.
    const town = state.towns[0];
    const before = town.buildings.length;
    const more = deliverTownCargo(state, 1, 'goods', 20);
    expect(more.buildingsAdded.length).toBeGreaterThanOrEqual(3);
    expect(town.buildings.length).toBe(before + more.buildingsAdded.length);
    const blockedKeys = new Set([
      tileKey({ x: 8, y: 7 }),
      tileKey({ x: 6, y: 7 }),
      tileKey({ x: 7, y: 8 }),
      tileKey(depotTile),
      tileKey(stationTile),
      tileKey(industryTiles[0]),
      tileKey(industryTiles[1]),
      tileKey(industryTiles[2]),
    ]);
    const radius = 3 + TOWN_GROWTH_RULES.radiusSlack;
    for (const building of town.buildings) {
      expect(canTownGrowAt(state, 1, building.tile)).toBe(false);
      const tile = building.tile;
      const tileIndex = index(tile.x, tile.y);
      if (building.tile.x === CENTER.x && building.tile.y === CENTER.y) continue;
      expect(blockedKeys.has(tileKey(tile))).toBe(false);
      expect(roads[tileIndex]).toBe(false);
      expect(isTownBuildableTile(heights, size, tile.x, tile.y)).toBe(true);
      expect(Math.hypot(tile.x - CENTER.x, tile.y - CENTER.y)).toBeLessThanOrEqual(radius);
      // Industry clearance: no building within Chebyshev distance 2 of an industry tile.
      for (const industryTile of industryTiles) {
        const chebyshev = Math.max(
          Math.abs(tile.x - industryTile.x),
          Math.abs(tile.y - industryTile.y),
        );
        expect(chebyshev).toBeGreaterThan(2);
      }
    }
    for (const building of [...first, ...delivery.buildingsAdded, ...more.buildingsAdded]) {
      expect(town.buildings).toContainEqual(building);
    }
    assertTownConnected(town);
    expect(town.tile).toEqual(CENTER);
  });

  test('growth is deterministic and saves and loads', () => {
    const stateA = makeTownWorld();
    const stateB = makeTownWorld();
    for (const state of [stateA, stateB]) {
      deliverTownCargo(state, 1, 'bread', 8);
      deliverTownCargo(state, 1, 'goods', 4);
      deliverTownCargo(state, 1, 'fuel', 3);
    }
    expect(stateA.towns).toEqual(stateB.towns);
    expect(stateA.townGrowth).toEqual(stateB.townGrowth);
    expect(validateTownGrowthState(stateA.townGrowth, stateA.towns)).toEqual([]);

    // Save and load the growth state as plain JSON, then continue growing both copies.
    const save = saveTownGrowth(stateA);
    expect(save.version).toBe(TOWN_GROWTH_RULES.saveVersion);
    expect(JSON.parse(JSON.stringify(save))).toEqual(save);
    const restoredState = cloneState(stateA);
    delete (restoredState as GameStateWithTownGrowth).townGrowth;
    const loaded = loadTownGrowth(restoredState, JSON.parse(JSON.stringify(save)));
    expect(loaded).toEqual(stateA.townGrowth);
    expect(loaded).not.toBe(stateA.townGrowth);
    expect(restoredState.towns).toEqual(stateA.towns);
    const stateC = cloneState(stateA);
    for (const state of [stateA, restoredState, stateC]) {
      deliverTownCargo(state, 1, 'mail', 8);
    }
    expect(restoredState.towns).toEqual(stateA.towns);
    expect(restoredState.townGrowth).toEqual(stateA.townGrowth);
    expect(stateC.towns).toEqual(stateA.towns);
    expect(stateC.townGrowth).toEqual(stateA.townGrowth);

    // Full game save and load on a generated map round-trips buildings and growth.
    const gameState = createNewGameState(2024);
    const town = gameState.towns.find((item) => item.kind === 'city') ?? gameState.towns[0];
    const before = town.buildings.length;
    const grown = deliverTownCargo(gameState, town.id, 'goods', 4);
    expect(grown.buildingsAdded).toHaveLength(1);
    expect(town.buildings.length).toBe(before + 1);
    expect(validateTownGrowthState(gameState.townGrowth, gameState.towns)).toEqual([]);

    // v9 save validation keeps the townGrowth root field.
    const snapshot = JSON.parse(JSON.stringify(gameState)) as GameState;
    expect((snapshot as GameStateWithTownGrowth).townGrowth).toEqual(gameState.townGrowth);
    expect(validateGameState(snapshot)).not.toBeNull();
    expect((validateGameState(snapshot) as GameStateWithTownGrowth).townGrowth).toEqual(
      gameState.townGrowth,
    );

    const storage = installMemoryStorage();
    try {
      expect(saveGame(gameState)).toEqual({ ok: true });
      const loadedGame = loadGame();
      expect(loadedGame.ok).toBe(true);
      if (!loadedGame.ok) return;
      const loadedGrowth = (loadedGame.state as GameStateWithTownGrowth).townGrowth;
      expect(loadedGrowth).toEqual(gameState.townGrowth);
      expect(loadedGame.state.towns).toEqual(gameState.towns);
      expect(validateTownGrowthState(loadedGrowth, loadedGame.state.towns)).toEqual([]);

      const sim = Simulation.newGame(1);
      sim.loadState(loadedGame.state);
      expect((sim.state as GameStateWithTownGrowth).townGrowth).toEqual(gameState.townGrowth);

      // The loaded state continues growing exactly like the live state.
      const liveNext = deliverTownCargo(gameState, town.id, 'mail', 8);
      const loadedTown = loadedGame.state.towns.find((item) => item.id === town.id);
      if (!loadedTown) throw new Error('Loaded town is missing.');
      const loadedNext = deliverTownCargo(loadedGame.state, loadedTown.id, 'mail', 8);
      expect(liveNext.buildingsAdded).toEqual(loadedNext.buildingsAdded);
      expect(loadedTown.buildings).toEqual(town.buildings);
      expect((loadedGame.state as GameStateWithTownGrowth).townGrowth).toEqual(gameState.townGrowth);
    } finally {
      storage.restore();
    }

    // Bad growth states are refused and bad saves fail loudly.
    expect(validateTownGrowthState(null)).toEqual(['Town growth state must be an object.']);
    expect(validateTownGrowthState({ version: 2, towns: {} }).join(' ')).toContain('version');
    expect(validateTownGrowthState({ version: 1, towns: { 999: {} } }).join(' ')).toContain(
      '999',
    );
    expect(
      validateTownGrowthState({
        version: 1,
        towns: {
          '1': {
            townId: 1,
            supply: {
              delivered: {},
              byCategory: { food: 0, goods: 0, fuel: 0, mail: 0 },
              growthPoints: 1,
            },
            spentGrowthPoints: 2,
            buildingsAdded: -1,
          },
        },
      }).join(' '),
    ).toContain('cannot exceed');
    const unknownTownState = makeTownWorld();
    expect(
      validateTownGrowthState(
        {
          version: 1,
          towns: {
            '99': {
              townId: 99,
              supply: {
                delivered: {},
                byCategory: { food: 0, goods: 0, fuel: 0, mail: 0 },
                growthPoints: 0,
              },
              spentGrowthPoints: 0,
              buildingsAdded: 0,
            },
          },
        },
        unknownTownState.towns,
      ).join(' '),
    ).toContain('unknown town id 99');
    expect(() => loadTownGrowth(stateA, { version: 2, growth: save.growth })).toThrow(
      'Unsupported town growth save version',
    );
    expect(() => loadTownGrowth(stateA, { version: 1, growth: { version: 1, towns: [] } })).toThrow(
      'Invalid town growth save',
    );
  });

  test('town growth module is plain TypeScript with no Three.js or unseeded random', () => {
    const source = readFileSync(
      new URL('../../src/sim/towns/growth.ts', import.meta.url),
      'utf8',
    );
    expect(source).not.toMatch(/from\s+['"]three['"]/);
    expect(source).not.toMatch(/from\s+['"][^'"]*(?:render\/|ui\/|audio\/)/);
    expect(source).not.toContain('Math.random');
    expect(source).not.toContain('Date.now');
    expect(source).not.toContain('new Date');
    expect(TOWN_GROWTH_RULES.growthPointsPerBuilding).toBe(8);
  });
});
