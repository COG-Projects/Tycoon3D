import { describe, expect, test } from 'bun:test';
import { CARGO_CATALOG } from '../../src/data/cargo/catalog';
import { CARGO_TYPES, getCargoType } from '../../src/data/cargoTypes';
import { INDUSTRY_TYPES, getIndustryType, type IndustryType } from '../../src/data/industries';
import { INDUSTRY_CATALOG } from '../../src/data/industries/catalog';
import { SETTINGS } from '../../src/data/settings';
import { hasSave, loadGame, saveGame } from '../../src/save';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { GameState, IndustryState, StationState, TileCoord, TownState, TruckState } from '../../src/sim/types';

const SEEDS = [
  1, 2, 3, 7, 42, 1337, 2024, 9917, 12345, 31337, 424242, 1000, 1019, 5555, 7777, 8888, 9001,
  2025, 2026, 99999,
] as const;

const LEGACY_SEED = 2024;
const CURRENT_KEY = 'tycoon3d.save.v15';
const LEGACY_KEY = 'tycoon3d.save.v7';

const LEGACY_INDUSTRY_IDS = [
  'farm',
  'mill',
  'bakery',
  'market',
  'logging_camp',
  'sawmill',
  'furniture_workshop',
  'furniture_store',
] as const;

const LEGACY_PRODUCING_IDS = [
  'farm',
  'mill',
  'bakery',
  'logging_camp',
  'sawmill',
  'furniture_workshop',
] as const;

const LEGACY_CARGO_IDS = ['grain', 'flour', 'bread', 'logs', 'planks', 'furniture'] as const;

// Frozen live values of the original 8 industries and 6 cargo types (CRG-020 parity).
const FROZEN_LEGACY_INDUSTRIES = [
  ['farm', null, 'grain', 1.5, 10, 0],
  ['mill', 'grain', 'flour', 1.4, 10, 10],
  ['bakery', 'flour', 'bread', 1.3, 10, 10],
  ['market', 'bread', null, 0, 0, 0],
  ['logging_camp', null, 'logs', 1.5, 10, 0],
  ['sawmill', 'logs', 'planks', 1.4, 10, 10],
  ['furniture_workshop', 'planks', 'furniture', 1.3, 10, 10],
  ['furniture_store', 'furniture', null, 0, 0, 0],
] as const;

const FROZEN_LEGACY_CARGOS = [
  {
    id: 'grain',
    name: 'Grain',
    description: 'Raw grain from farms. Mills turn it into flour.',
    payRatePerUnitPerTile: 1.45,
    color: 0xd9b04a,
  },
  {
    id: 'flour',
    name: 'Flour',
    description: 'Milled grain. Bakeries turn it into bread.',
    payRatePerUnitPerTile: 2.15,
    color: 0xf2e8cf,
  },
  {
    id: 'bread',
    name: 'Bread',
    description: 'Fresh bread for markets.',
    payRatePerUnitPerTile: 3.15,
    color: 0xc9853f,
  },
  {
    id: 'logs',
    name: 'Logs',
    description: 'Cut timber from logging camps. Sawmills turn it into planks.',
    payRatePerUnitPerTile: 1.35,
    color: 0x8a5a36,
  },
  {
    id: 'planks',
    name: 'Planks',
    description: 'Cut planks. Furniture workshops turn them into furniture.',
    payRatePerUnitPerTile: 2.05,
    color: 0xdcb780,
  },
  {
    id: 'furniture',
    name: 'Furniture',
    description: 'Finished furniture for furniture stores.',
    payRatePerUnitPerTile: 3.4,
    color: 0x2f8f83,
  },
] as const;

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

interface MemoryStorage {
  restore: () => void;
  store: Map<string, string>;
}

function installMemoryStorage(): MemoryStorage {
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
    store,
    restore: () => {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
}

interface RecipeFields {
  inputCargoId: string | null;
  outputCargoId: string | null;
  productionPerDay: number;
  maxStock: number;
  inputCap: number;
}

function recipeFields(type: IndustryType): RecipeFields {
  return {
    inputCargoId: type.inputCargoId,
    outputCargoId: type.outputCargoId,
    productionPerDay: type.productionPerDay,
    maxStock: type.maxStock,
    inputCap: type.inputCap,
  };
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

interface StopSetup {
  stationTile: TileCoord;
  entryTile: TileCoord;
  station: StationState;
  truck: TruckState;
}

// Build a real truck stop next to a given industry, a road on its entry tile and a truck on that road.
function trySetupStop(sim: Simulation, industry: IndustryState): StopSetup | null {
  const candidates: TileCoord[] = [];
  for (const tile of industry.tiles) {
    for (const [dx, dy] of NEIGHBOURS) {
      const x = tile.x + dx;
      const y = tile.y + dy;
      if (!isFreeLand(sim, x, y)) continue;
      if (sim.adjacentIndustry(x, y)?.id !== industry.id) continue;
      if (candidates.some((c) => c.x === x && c.y === y)) continue;
      candidates.push({ x, y });
    }
  }
  candidates.sort((a, b) => a.y - b.y || a.x - b.x);

  for (const stationTile of candidates) {
    for (const orientation of [0, 1, 2, 3] as const) {
      const entryTile = sim.entryTile(stationTile, orientation);
      if (!isFreeLand(sim, entryTile.x, entryTile.y)) continue;
      const stationResult = sim.buildStation(stationTile.x, stationTile.y, orientation);
      if (!stationResult.ok) continue;
      const roadResult = sim.buildRoad(entryTile.x, entryTile.y);
      if (!roadResult.ok) throw new Error(`buildRoad failed: ${roadResult.error}`);
      const truckResult = sim.buyTruck(entryTile.x, entryTile.y);
      if (!truckResult.ok) throw new Error(`buyTruck failed: ${truckResult.error}`);
      const station = sim.stationAt(stationTile.x, stationTile.y);
      const truck = sim.state.truck;
      if (!station || !truck) throw new Error('Stop setup did not create a station and truck');
      return { stationTile, entryTile, station, truck };
    }
  }
  return null;
}

// Build a mid-game state: varied industry stocks, a linked stop with a road and a truck,
// two orders on the stop and three game days of ticks.
function buildMidGame(seed: number): Simulation {
  const sim = Simulation.newGame(seed);
  sim.state.industries.forEach((ind, i) => {
    const type = getIndustryType(ind.typeId);
    if (type.kind === 'producer') {
      ind.stock = Math.min(type.maxStock, 0.4 + (i % 5) * 0.9);
      ind.inputStock = 0;
    } else if (type.kind === 'processor') {
      ind.stock = Math.min(type.maxStock, 0.5 + (i % 6) * 0.8);
      ind.inputStock = Math.min(type.inputCap, 2 + (i % 4) * 1.5);
    } else {
      ind.stock = 0;
      ind.inputStock = 0;
    }
  });

  let setup: StopSetup | null = null;
  for (const ind of sim.state.industries) {
    setup = trySetupStop(sim, ind);
    if (setup) break;
  }
  if (!setup) throw new Error(`No free stop site on seed ${seed}`);
  const firstOrder = sim.addOrderAt(setup.stationTile.x, setup.stationTile.y);
  if (!firstOrder.ok) throw new Error(`addOrderAt failed: ${firstOrder.error}`);
  // A second order on the same stop keeps the truck working the route instead of stopping.
  const secondOrder = sim.addOrderAt(setup.stationTile.x, setup.stationTile.y);
  if (!secondOrder.ok) throw new Error(`addOrderAt failed: ${secondOrder.error}`);

  for (let i = 0; i < SETTINGS.ticksPerDay * 3 + 5; i++) sim.tick();
  return sim;
}

// Build a v7-shaped legacy save from a real played state with the 8 old industries only.
// The v7 fields are the same as v8 minus company, vehicles, routes, groups, unlocks and ledger.
function makeLegacyV7Fixture(seed: number): Record<string, unknown> {
  const sim = Simulation.newGame(seed);
  let setup: StopSetup | null = null;
  for (const id of LEGACY_PRODUCING_IDS) {
    const industry = sim.state.industries.find((ind) => ind.typeId === id);
    if (!industry) throw new Error(`Missing legacy industry: ${id}`);
    setup = trySetupStop(sim, industry);
    if (setup) break;
  }
  if (!setup) throw new Error(`No free stop site next to a legacy industry on seed ${seed}`);

  const orderResult = sim.addOrderAt(setup.stationTile.x, setup.stationTile.y);
  if (!orderResult.ok) throw new Error(`addOrderAt failed: ${orderResult.error}`);
  for (let i = 0; i < SETTINGS.ticksPerDay * 2 + 3; i++) sim.tick();

  const raw = JSON.parse(JSON.stringify(sim.state)) as Record<string, unknown>;
  delete raw.company;
  delete raw.vehicles;
  delete raw.routes;
  delete raw.groups;
  delete raw.unlocks;
  delete raw.ledger;
  delete raw.recipes;
  delete raw.consumerDemand;
  raw.version = 7;
  const legacy = new Set<string>(LEGACY_INDUSTRY_IDS);
  raw.industries = (raw.industries as IndustryState[]).filter((ind) => legacy.has(ind.typeId));
  return raw;
}

describe('CRG-022 v9 save round-trip for live cargo and industries', () => {
  test('saveGame and loadGame round-trip mid-game states on 20 seeds with all 24 live industry types and recipe fields unchanged', () => {
    expect(SAVE_VERSION).toBe(15);
    expect(INDUSTRY_TYPES.length).toBe(24);
    expect(INDUSTRY_CATALOG.length).toBe(24);
    expect(CARGO_TYPES.length).toBe(19);
    expect(CARGO_CATALOG.length).toBe(19);

    const recipeByIdBefore = new Map(INDUSTRY_TYPES.map((type) => [type.id, recipeFields(type)]));
    const storage = installMemoryStorage();
    try {
      for (const seed of SEEDS) {
        storage.store.clear();
        const sim = buildMidGame(seed);
        const before = sim.state;
        expect(before.day).toBe(3);
        expect(before.tickInDay).toBe(5);
        expect(before.money).toBeLessThan(SETTINGS.startingMoney);
        expect(before.truck).not.toBeNull();
        expect(before.stations.length).toBe(1);
        expect(before.industries.length).toBe(24);

        const beforeByType = new Map(before.industries.map((ind) => [ind.typeId, ind]));
        const snapshot = JSON.parse(JSON.stringify(before)) as GameState;

        expect(saveGame(before).ok).toBe(true);
        expect(storage.store.has(CURRENT_KEY)).toBe(true);

        const loaded = loadGame();
        expect(loaded.ok).toBe(true);
        if (!loaded.ok) continue;
        const after = loaded.state;
        expect(after.version).toBe(15);
        expect(after).toEqual(snapshot);

        // Every one of the 24 live industry types is present exactly once after the load.
        expect(after.industries.length).toBe(24);
        const counts = new Map<string, number>();
        for (const ind of after.industries) counts.set(ind.typeId, (counts.get(ind.typeId) ?? 0) + 1);
        for (const type of INDUSTRY_TYPES) expect(counts.get(type.id)).toBe(1);

        for (const afterInd of after.industries) {
          const beforeInd = beforeByType.get(afterInd.typeId);
          expect(beforeInd).toBeDefined();
          if (!beforeInd) continue;
          expect(afterInd.id).toBe(beforeInd.id);
          expect(afterInd.typeId).toBe(beforeInd.typeId);
          expect(afterInd.tile).toEqual(beforeInd.tile);
          expect(afterInd.rotation).toBe(beforeInd.rotation);
          expect(afterInd.tiles).toEqual(beforeInd.tiles);
          expect(afterInd.stock).toBe(beforeInd.stock);
          expect(afterInd.inputStock).toBe(beforeInd.inputStock);

          const type = getIndustryType(afterInd.typeId);
          const beforeRecipe = recipeByIdBefore.get(afterInd.typeId);
          expect(beforeRecipe).toBeDefined();
          if (!beforeRecipe) continue;
          expect(recipeFields(type)).toEqual(beforeRecipe);
          expect(afterInd.stock).toBeGreaterThanOrEqual(0);
          expect(afterInd.stock).toBeLessThanOrEqual(type.maxStock);
          expect(afterInd.inputStock).toBeGreaterThanOrEqual(0);
          expect(afterInd.inputStock).toBeLessThanOrEqual(type.inputCap);
        }

        // The live recipe fields of all 24 types are identical before and after the load.
        expect(INDUSTRY_TYPES.map((type) => [type.id, recipeFields(type)])).toEqual(
          Array.from(recipeByIdBefore.entries()),
        );
      }
    } finally {
      storage.restore();
    }
  });

  test('a v7 legacy fixture with the 8 old industries and 6 old cargo types loads through loadGame under v9', () => {
    const storage = installMemoryStorage();
    try {
      const fixture = makeLegacyV7Fixture(LEGACY_SEED);
      expect(fixture.version).toBe(7);
      const fixtureIndustries = fixture.industries as IndustryState[];
      const fixtureRoads = fixture.roads as boolean[];
      const fixtureTowns = fixture.towns as TownState[];
      const fixtureTruck = fixture.truck as TruckState;
      const fixtureStations = fixture.stations as StationState[];

      expect(fixtureIndustries.length).toBe(8);
      expect(fixtureIndustries.map((ind) => ind.typeId).sort()).toEqual(
        [...LEGACY_INDUSTRY_IDS].sort(),
      );
      expect(fixtureRoads.some(Boolean)).toBe(true);
      expect(fixtureTowns.length).toBeGreaterThanOrEqual(4);
      expect(fixtureStations.length).toBe(1);
      expect(fixtureStations[0].industryId).not.toBeNull();
      expect(fixtureTruck.cargo).not.toBeNull();
      expect(LEGACY_CARGO_IDS).toContain(fixtureTruck.cargo?.typeId ?? '');

      // Only the 6 old cargo types appear in the legacy fixture: the truck cargo and the
      // stop output of the linked old industry.
      const linkedIndustry = fixtureIndustries.find((ind) => ind.id === fixtureStations[0].industryId);
      expect(linkedIndustry).toBeDefined();
      if (linkedIndustry) {
        const linkedType = getIndustryType(linkedIndustry.typeId);
        expect(LEGACY_INDUSTRY_IDS).toContain(linkedType.id);
        expect(LEGACY_CARGO_IDS).toContain(linkedType.outputCargoId ?? '');
      }

      storage.store.set(LEGACY_KEY, JSON.stringify(fixture));
      expect(hasSave()).toBe(true);

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      const state = loaded.state;
      expect(state.version).toBe(15);
      expect(state.version).toBe(SAVE_VERSION);

      // The 8 old industries, money, roads and towns survive the v7 -> v8 migration.
      expect(state.industries.length).toBe(8);
      expect(state.industries).toEqual(fixtureIndustries);
      expect(state.industries.map((ind) => ind.typeId).sort()).toEqual(
        [...LEGACY_INDUSTRY_IDS].sort(),
      );
      expect(state.money).toBe(fixture.money as number);
      expect(state.roads).toEqual(fixtureRoads);
      expect(state.towns).toEqual(fixtureTowns);

      // v15 removes the legacy truck field; the fleet truck holds the legacy truck cargo.
      expect('truck' in state).toBe(false);
      expect(state.vehicles.length).toBe(1);
      expect(state.vehicles[0].typeId).toBe(fixtureTruck.typeId);
      expect(state.vehicles[0].units[0].cargo).toEqual(fixtureTruck.cargo);
      const cargoId = state.vehicles[0].units[0].cargo?.typeId ?? '';
      expect(LEGACY_CARGO_IDS).toContain(cargoId);
      expect(getCargoType(cargoId).id).toBe(cargoId);

      // Every station still links to one of the 8 old industries.
      for (const st of state.stations) {
        expect(st.industryId).not.toBeNull();
        expect(state.industries.some((ind) => ind.id === st.industryId)).toBe(true);
      }

      // The migrated save is stored under the v9 key and matches the loaded state.
      expect(state.company.cash).toBe(fixture.money as number);
      expect(storage.store.has(CURRENT_KEY)).toBe(true);
      const stored = JSON.parse(storage.store.get(CURRENT_KEY) as string) as GameState;
      expect(stored).toEqual(state);
    } finally {
      storage.restore();
    }
  });

  test('legacy 8 industry and 6 cargo parity stays intact', () => {
    expect(INDUSTRY_TYPES.length).toBe(24);
    expect(CARGO_TYPES.length).toBe(19);

    expect(INDUSTRY_CATALOG.slice(0, LEGACY_INDUSTRY_IDS.length).map((def) => def.id)).toEqual([
      ...LEGACY_INDUSTRY_IDS,
    ]);
    expect(CARGO_CATALOG.slice(0, LEGACY_CARGO_IDS.length).map((cargo) => cargo.id)).toEqual([
      ...LEGACY_CARGO_IDS,
    ]);

    const liveIndustries = INDUSTRY_TYPES.slice(0, LEGACY_INDUSTRY_IDS.length).map((type) => [
      type.id,
      type.inputCargoId,
      type.outputCargoId,
      type.productionPerDay,
      type.maxStock,
      type.inputCap,
    ]);
    expect(liveIndustries).toEqual(
      FROZEN_LEGACY_INDUSTRIES.map((row) => [...row]),
    );

    // The first 8 live industries still trade only the original 6 cargo types.
    for (const type of INDUSTRY_TYPES.slice(0, LEGACY_INDUSTRY_IDS.length)) {
      if (type.inputCargoId !== null) expect(LEGACY_CARGO_IDS).toContain(type.inputCargoId);
      if (type.outputCargoId !== null) expect(LEGACY_CARGO_IDS).toContain(type.outputCargoId);
    }

    expect(CARGO_TYPES.slice(0, LEGACY_CARGO_IDS.length)).toEqual(
      FROZEN_LEGACY_CARGOS.map((cargo) => ({ ...cargo })),
    );
    for (const frozen of FROZEN_LEGACY_CARGOS) {
      expect(getCargoType(frozen.id)).toEqual({ ...frozen });
    }
  });
});
