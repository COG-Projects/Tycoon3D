import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { createCompanyLivery } from '../../src/data/vehicles/liveries';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
import { MIGRATION_STEPS, migrateSave, type MigrationStep } from '../../src/sim/save/migrate';
import { migrateV7ToV8 } from '../../src/sim/save/v7';
import { migrateV8ToV9 } from '../../src/sim/save/v9';
import { migrateV9ToV10 } from '../../src/sim/save/v10';
import { migrateV10ToV11 } from '../../src/sim/save/v11';
import { migrateV11ToV12 } from '../../src/sim/save/v12';
import { migrateV12ToV13 } from '../../src/sim/save/v13';
import { migrateV13ToV14 } from '../../src/sim/save/v14';
import { migrateV14ToV15 } from '../../src/sim/save/v15';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { GameState, TileCoord } from '../../src/sim/types';
import { deleteSaveSlot, saveGameToSlot } from '../../src/ui/panels/menu';
import { AUTOSAVE_KEY, clearAutosave, writeAutosave } from '../../src/ui/panels/saveUi';

const SEED = 2024;
const CURRENT_KEY = `tycoon3d.save.v${SAVE_VERSION}`;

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

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

// A played v7-era state: roads, a truck, a depot, a station and an order on that station.
function buildPlayedGame(seed: number): Simulation {
  const sim = Simulation.newGame(seed);
  let roadTile: TileCoord | null = null;
  for (let y = 0; y < sim.size && !roadTile; y++) {
    for (let x = 0; x + 1 < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x + 1, y)) continue;
      if (!sim.buildRoad(x, y).ok || !sim.buildRoad(x + 1, y).ok) continue;
      if (!sim.buyTruck(x, y).ok) continue;
      roadTile = { x, y };
      break;
    }
  }
  if (!roadTile) throw new Error('Could not build a road and truck');

  let depotBuilt = false;
  for (let y = 1; y < sim.size && !depotBuilt; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      if (sim.buildDepot(x, y, 0).ok) {
        depotBuilt = true;
        break;
      }
    }
  }
  if (!depotBuilt) throw new Error('Could not build a depot');

  let orderAdded = false;
  for (let y = 1; y < sim.size && !orderAdded; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      if (!sim.adjacentIndustry(x, y)) continue;
      if (!sim.buildStation(x, y, 0).ok) continue;
      if (!sim.addOrderAt(x, y).ok) continue;
      orderAdded = true;
      break;
    }
  }
  if (!orderAdded) throw new Error('Could not build a station and order');
  return sim;
}

let playedCache: Simulation | null = null;
function playedSim(): Simulation {
  if (!playedCache) playedCache = buildPlayedGame(SEED);
  return playedCache;
}

let freshCache: Simulation | null = null;
function freshSim(): Simulation {
  if (!freshCache) freshCache = Simulation.newGame(SEED);
  return freshCache;
}

function cloneRaw(state: GameState): Record<string, unknown> {
  return JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
}

// Old saves have no v8 company/fleet/ledger fields and no v9 recipe/demand fields.
function toV7(state: GameState): Record<string, unknown> {
  const raw = cloneRaw(state);
  for (const key of [
    'company',
    'vehicles',
    'routes',
    'groups',
    'unlocks',
    'ledger',
    'recipes',
    'consumerDemand',
    'stopBays',
    'stopQueues',
  ]) {
    delete raw[key];
  }
  raw.version = 7;
  return raw;
}

// v6 towns hold only id, name and center tile.
function toV6(state: GameState): Record<string, unknown> {
  const raw = toV7(state);
  raw.towns = (raw.towns as Array<Record<string, unknown>>).map((town) => ({
    id: town.id,
    name: town.name,
    tile: town.tile,
  }));
  raw.version = 6;
  return raw;
}

// v5 saves have no towns yet.
function toV5(state: GameState): Record<string, unknown> {
  const raw = toV6(state);
  delete raw.towns;
  raw.version = 5;
  return raw;
}

interface Fixture {
  readonly id: string;
  readonly version: 5 | 6 | 7;
  readonly played: boolean;
  readonly raw: Record<string, unknown>;
  readonly json: string;
}

function buildFixtures(): Fixture[] {
  const cases: Array<{ label: string; played: boolean; state: GameState }> = [
    { label: 'played', played: true, state: playedSim().state },
    { label: 'fresh', played: false, state: freshSim().state },
  ];
  const fixtures: Fixture[] = [];
  for (const item of cases) {
    for (const version of [5, 6, 7] as const) {
      const raw =
        version === 5 ? toV5(item.state) : version === 6 ? toV6(item.state) : toV7(item.state);
      fixtures.push({
        id: `v${version}-${item.label}`,
        version,
        played: item.played,
        raw,
        json: JSON.stringify(raw),
      });
    }
  }
  return fixtures;
}

const FIXTURES = buildFixtures();

function legacyKey(version: number): string {
  return `tycoon3d.save.v${version}`;
}

function cloneFixture(fixture: Fixture): Record<string, unknown> {
  return JSON.parse(fixture.json) as Record<string, unknown>;
}

function expectRejected(fixture: Fixture, name: string, bad: Record<string, unknown>): void {
  const result = validateGameState(bad);
  if (result !== null) throw new Error(`${fixture.id} invalid fixture was accepted: ${name}`);
  expect(result).toBeNull();

  const storage = installMemoryStorage();
  try {
    storage.store.set(legacyKey(fixture.version), JSON.stringify(bad));
    expect(hasSave()).toBe(true);
    expect(loadGame()).toEqual({ ok: false, error: 'Saved game is not valid.' });
  } finally {
    storage.restore();
  }
}

describe('FND-015 save migration regression suite', () => {
  test('fixtures cover v5, v6 and v7 saves in played and fresh shapes', () => {
    expect(FIXTURES.map((fixture) => fixture.id)).toEqual([
      'v5-played',
      'v6-played',
      'v7-played',
      'v5-fresh',
      'v6-fresh',
      'v7-fresh',
    ]);
    for (const fixture of FIXTURES) {
      const raw = fixture.raw;
      expect(raw.version).toBe(fixture.version);
      expect(JSON.parse(fixture.json)).toEqual(raw);
      for (const key of [
        'company',
        'vehicles',
        'routes',
        'groups',
        'unlocks',
        'ledger',
        'recipes',
        'consumerDemand',
      ]) {
        expect(key in raw).toBe(false);
      }
      if (fixture.version === 5) {
        expect('towns' in raw).toBe(false);
      } else if (fixture.version === 6) {
        const towns = raw.towns as Array<Record<string, unknown>>;
        expect(towns.length).toBeGreaterThan(0);
        for (const town of towns) {
          expect(Object.keys(town).sort()).toEqual(['id', 'name', 'tile']);
        }
      } else {
        const towns = raw.towns as Array<Record<string, unknown>>;
        expect(towns.length).toBeGreaterThan(0);
        for (const town of towns) {
          expect(typeof town.kind).toBe('string');
          expect(Array.isArray(town.buildings) && town.buildings.length > 0).toBe(true);
        }
        expect('truck' in raw).toBe(true);
      }
      expect(Array.isArray(raw.industries) && raw.industries.length > 0).toBe(true);
      if (fixture.played) {
        expect(raw.truck).not.toBeNull();
        expect((raw.roads as boolean[]).some(Boolean)).toBe(true);
      } else {
        expect(raw.truck).toBeNull();
        expect((raw.roads as boolean[]).some(Boolean)).toBe(false);
      }
    }
  });

  test('every valid v5, v6 and v7 fixture migrates to the current version and validates', () => {
    for (const fixture of FIXTURES) {
      const parsed = cloneFixture(fixture);
      const before = JSON.stringify(parsed);

      const migrated = migrateSave(parsed) as Record<string, unknown> | null;
      expect(migrated).not.toBeNull();
      expect(migrated?.version).toBe(SAVE_VERSION);
      // Migrating does not change the old save object.
      expect(JSON.stringify(parsed)).toBe(before);

      const state = validateGameState(parsed);
      if (state === null) throw new Error(`${fixture.id} valid fixture was rejected`);
      expect(state.version).toBe(SAVE_VERSION);

      // World and economy fields survive all migration steps.
      expect(state.mapSize).toBe(parsed.mapSize as number);
      expect(state.heights).toEqual(parsed.heights as number[]);
      expect(state.roads).toEqual(parsed.roads as boolean[]);
      expect(state.money).toBe(parsed.money as number);
      expect(state.buildSpend).toBe(parsed.buildSpend as number);
      expect(state.day).toBe(parsed.day as number);
      expect(state.tickInDay).toBe(parsed.tickInDay as number);
      expect(state.seed).toBe(parsed.seed as number);
      expect(state.industries).toEqual(parsed.industries as GameState['industries']);
      expect(state.depots).toEqual(parsed.depots as GameState['depots']);
      expect(state.stations).toEqual(parsed.stations as GameState['stations']);
      // v15 removes the legacy truck field; the fleet vehicle holds the truck (v7 -> v8 wrap).
      expect('truck' in state).toBe(false);
      expect(state.nextId).toBeGreaterThanOrEqual(parsed.nextId as number);

      // v8 and v9 fields added by the chain.
      expect(state.company).toEqual({
        id: 1,
        name: 'Tycoon Transport',
        cash: state.money,
        debt: 0,
        stats: {},
        livery: createCompanyLivery('company_red'),
      });
      expect(state.unlocks).toEqual({ unlockedTypeIds: [], milestones: {}, completedContracts: [] });
      expect(state.ledger).toEqual([]);
      expect(state.recipes).toBeDefined();
      expect(state.consumerDemand).toBeDefined();
      expect(Array.isArray(state.vehicles)).toBe(true);
      expect(Array.isArray(state.routes)).toBe(true);
      expect(Array.isArray(state.groups)).toBe(true);

      if (fixture.version === 5) {
        // v5 -> v6 generates seeded towns with fresh ids and advances nextId.
        expect(state.towns.length).toBeGreaterThanOrEqual(4);
        expect(new Set(state.towns.map((town) => town.name)).size).toBe(state.towns.length);
        const maxIndustryId = Math.max(...state.industries.map((industry) => industry.id));
        for (const town of state.towns) {
          expect(town.id).toBeGreaterThan(maxIndustryId);
          expect(town.id).toBeLessThan(state.nextId);
          expect(town.buildings.length).toBeGreaterThan(0);
        }
        // nextId covers the generated towns plus any fleet ids added by later steps.
        expect(state.nextId).toBeGreaterThanOrEqual((parsed.nextId as number) + state.towns.length);
      } else if (fixture.version === 6) {
        // v6 -> v7 keeps town ids and names and rebuilds kind plus buildings.
        const rawTowns = parsed.towns as Array<Record<string, unknown>>;
        expect(state.towns.map((town) => town.id)).toEqual(rawTowns.map((town) => town.id));
        expect(state.towns.map((town) => town.name)).toEqual(rawTowns.map((town) => town.name));
        for (const town of state.towns) {
          expect(town.kind.length).toBeGreaterThan(0);
          expect(town.buildings.length).toBeGreaterThan(0);
          expect(town.buildings.some((b) => b.tile.x === town.tile.x && b.tile.y === town.tile.y)).toBe(true);
        }
      } else {
        // v7 -> v8 wraps the legacy truck in one vehicle, route and group, or an empty fleet.
        const truck = parsed.truck as Record<string, unknown> | null;
        if (truck === null) {
          expect(state.vehicles).toEqual([]);
          expect(state.routes).toEqual([]);
          expect(state.groups).toEqual([]);
        } else {
          expect(state.vehicles.length).toBe(1);
          expect(state.routes.length).toBe(1);
          expect(state.groups.length).toBe(1);
          const vehicle = state.vehicles[0];
          const route = state.routes[0];
          const group = state.groups[0];
          const orders = truck.orders as Array<Record<string, unknown>>;
          expect(vehicle.name).toBe(truck.name);
          expect(vehicle.transport).toBe('truck');
          expect(vehicle.typeId).toBe(truck.typeId);
          expect(vehicle.tile).toEqual(truck.tile as TileCoord);
          expect(vehicle.status).toBe(truck.status);
          expect(vehicle.units.length).toBe(1);
          expect(vehicle.units[0].typeId).toBe(truck.typeId);
          expect(vehicle.units[0].cargo).toEqual(truck.cargo);
          expect(vehicle.routeId).toBe(route.id);
          expect(vehicle.groupId).toBe(group.id);
          expect(route.transport).toBe('truck');
          expect(route.orders.length).toBe(orders.length);
          expect(route.orders.map((order) => order.stopId)).toEqual(orders.map((order) => order.stopId));
          expect(route.orders.map((order) => order.tile)).toEqual(orders.map((order) => order.tile));
          expect(route.orders.map((order) => order.status)).toEqual(orders.map((order) => order.status));
          expect(group.routeIds).toEqual([route.id]);
          expect(group.vehicleIds).toEqual([vehicle.id]);
          const ids = [
            vehicle.id,
            ...vehicle.units.map((unit) => unit.id),
            route.id,
            ...route.orders.map((order) => order.id),
            group.id,
          ];
          expect(new Set(ids).size).toBe(ids.length);
          expect(Math.max(...ids)).toBeLessThan(state.nextId);
        }
      }

      // Validating the same fixture again gives identical JSON.
      const again = validateGameState(cloneFixture(fixture));
      expect(again).not.toBeNull();
      expect(JSON.stringify(again)).toBe(JSON.stringify(state));
    }
  });

  test('every migrated fixture saves, loads and loads from its legacy key without drift', () => {
    for (const fixture of FIXTURES) {
      const state = validateGameState(cloneFixture(fixture));
      if (state === null) throw new Error(`${fixture.id} valid fixture was rejected`);
      const expected = JSON.stringify(state);
      const storage = installMemoryStorage();
      try {
        // Save then load under the current key.
        expect(saveGame(state)).toEqual({ ok: true });
        expect(storage.store.get(CURRENT_KEY)).toBe(expected);
        const loaded = loadGame();
        expect(loaded.ok).toBe(true);
        if (!loaded.ok) continue;
        expect(loaded.state.version).toBe(SAVE_VERSION);
        expect(loaded.state).toEqual(state);
        expect(JSON.stringify(loaded.state)).toBe(expected);

        // Saving the loaded state again gives the same JSON.
        storage.store.clear();
        expect(saveGame(loaded.state)).toEqual({ ok: true });
        expect(storage.store.get(CURRENT_KEY)).toBe(expected);

        // A save under only the old legacy key loads, migrates and is stored under the current key.
        storage.store.clear();
        const oldKey = legacyKey(fixture.version);
        storage.store.set(oldKey, fixture.json);
        expect(hasSave()).toBe(true);
        const fromLegacy = loadGame();
        expect(fromLegacy.ok).toBe(true);
        if (!fromLegacy.ok) continue;
        expect(fromLegacy.state.version).toBe(SAVE_VERSION);
        expect(fromLegacy.state).toEqual(state);
        expect(JSON.stringify(fromLegacy.state)).toBe(expected);
        expect(storage.store.get(CURRENT_KEY)).toBe(expected);
        expect(storage.store.get(oldKey)).toBe(fixture.json);

        // The next load reads the migrated current save and stays identical.
        const secondLoad = loadGame();
        expect(secondLoad.ok).toBe(true);
        if (secondLoad.ok) {
          expect(secondLoad.state).toEqual(state);
          expect(JSON.stringify(secondLoad.state)).toBe(expected);
        }
      } finally {
        storage.restore();
      }
    }
  });

  test('truncated and corrupt JSON strings are rejected cleanly by loadGame', () => {
    for (const fixture of FIXTURES) {
      const cuts = [
        0,
        1,
        Math.floor(fixture.json.length / 4),
        Math.floor(fixture.json.length / 2),
        fixture.json.length - 1,
      ];
      for (const cut of cuts) {
        const truncated = fixture.json.slice(0, cut);
        const storage = installMemoryStorage();
        try {
          // Under the old key.
          storage.store.set(legacyKey(fixture.version), truncated);
          expect(hasSave()).toBe(true);
          expect(loadGame()).toEqual({ ok: false, error: 'Saved game is not valid.' });
          // Under the current key.
          storage.store.clear();
          storage.store.set(CURRENT_KEY, truncated);
          expect(loadGame()).toEqual({ ok: false, error: 'Saved game is not valid.' });
        } finally {
          storage.restore();
        }
      }

      // A cut from the middle of the document keeps invalid JSON at both ends.
      const middleCut =
        fixture.json.slice(0, Math.floor(fixture.json.length / 2)) + fixture.json.slice(-10);
      const storage = installMemoryStorage();
      try {
        storage.store.set(legacyKey(fixture.version), middleCut);
        expect(loadGame()).toEqual({ ok: false, error: 'Saved game is not valid.' });
        storage.store.clear();
        storage.store.set(CURRENT_KEY, middleCut);
        expect(loadGame()).toEqual({ ok: false, error: 'Saved game is not valid.' });
      } finally {
        storage.restore();
      }
    }
  });

  test('v5, v6 and v7 saves with missing required fields are rejected', () => {
    const commonFields = [
      'version',
      'mapSize',
      'heights',
      'roads',
      'money',
      'buildSpend',
      'day',
      'tickInDay',
      'seed',
      'industries',
      'depots',
      'stations',
      'truck',
    ];
    for (const fixture of FIXTURES) {
      const fields = [...commonFields];
      // The v5 migration rebuilds a missing nextId from industries and generated towns, so
      // only v6/v7 reject its loss. The v6 migration treats a missing town list as empty.
      if (fixture.version === 6) {
        fields.push('nextId');
      } else if (fixture.version === 7) {
        fields.push('towns', 'nextId');
      }
      for (const field of fields) {
        const tampered = cloneFixture(fixture);
        delete tampered[field];
        expectRejected(fixture, `missing ${field}`, tampered);
      }

      // A truncated raw save that keeps only the version and seed is rejected.
      const headerOnly = { version: fixture.version, seed: fixture.raw.seed };
      expect(validateGameState(headerOnly)).toBeNull();
      const storage = installMemoryStorage();
      try {
        storage.store.set(legacyKey(fixture.version), JSON.stringify(headerOnly));
        expect(loadGame()).toEqual({ ok: false, error: 'Saved game is not valid.' });
      } finally {
        storage.restore();
      }
    }
  });

  test('corrupt field values in v5, v6 and v7 saves are rejected cleanly', () => {
    for (const fixture of FIXTURES) {
      const cases: Array<[string, (raw: Record<string, unknown>) => void]> = [
        ['mapSize zero', (raw) => void (raw.mapSize = 0)],
        ['mapSize wrong', (raw) => void (raw.mapSize = SETTINGS.mapSize - 1)],
        ['mapSize string', (raw) => void (raw.mapSize = '128')],
        ['mapSize float', (raw) => void (raw.mapSize = SETTINGS.mapSize + 0.5)],
        ['heights empty', (raw) => void (raw.heights = [])],
        ['heights null', (raw) => void (raw.heights = null)],
        ['heights null entry', (raw) => {
          const heights = [...(raw.heights as unknown[])];
          heights[0] = null;
          raw.heights = heights;
        }],
        ['heights negative', (raw) => {
          const heights = [...(raw.heights as number[])];
          heights[0] = -1;
          raw.heights = heights;
        }],
        ['heights too high', (raw) => {
          const heights = [...(raw.heights as number[])];
          heights[0] = SETTINGS.maxLandHeight + 1;
          raw.heights = heights;
        }],
        ['roads empty', (raw) => void (raw.roads = [])],
        ['roads string', (raw) => void (raw.roads = 'roads')],
        ['roads bad entry', (raw) => {
          const roads = [...(raw.roads as unknown[])];
          roads[0] = 'yes';
          raw.roads = roads;
        }],
        ['money string', (raw) => void (raw.money = 'lots')],
        ['money null', (raw) => void (raw.money = null)],
        ['buildSpend negative', (raw) => void (raw.buildSpend = -1)],
        ['buildSpend float', (raw) => void (raw.buildSpend = 1.5)],
        ['day negative', (raw) => void (raw.day = -1)],
        ['day float', (raw) => void (raw.day = 1.5)],
        ['tickInDay negative', (raw) => void (raw.tickInDay = -1)],
        ['tickInDay too high', (raw) => void (raw.tickInDay = SETTINGS.ticksPerDay)],
        ['seed string', (raw) => void (raw.seed = 'seed')],
        ['seed null', (raw) => void (raw.seed = null)],
        ['industries empty', (raw) => void (raw.industries = [])],
        ['industries string', (raw) => void (raw.industries = 'farms')],
        ['industry unknown type', (raw) => {
          const industries = (raw.industries as Array<Record<string, unknown>>).map((industry) => ({ ...industry }));
          industries[0].typeId = 'no_such_industry';
          raw.industries = industries;
        }],
        ['depots string', (raw) => void (raw.depots = 'depots')],
        ['depot null entry', (raw) => void (raw.depots = [null])],
        ['depot outside map', (raw) => void (raw.depots = [{ id: 1, tile: { x: -1, y: 0 }, orientation: 0 }])],
        ['stations string', (raw) => void (raw.stations = 'stations')],
        ['station bad orientation', (raw) => {
          raw.stations = [{ id: 1, tile: { x: 0, y: 0 }, orientation: 9, industryId: null, waiting: 0 }];
        }],
        ['truck string', (raw) => void (raw.truck = 'truck')],
        ['truck null entry', (raw) => void (raw.truck = [null])],
        ['truck array', (raw) => void (raw.truck = [])],
      ];

      const playedTruck = fixture.raw.truck;
      if (playedTruck !== null && typeof playedTruck === 'object') {
        cases.push(['truck unknown type', (raw) => {
          const truck = { ...(raw.truck as Record<string, unknown>) };
          truck.typeId = 'no_such_truck';
          raw.truck = truck;
        }]);
        cases.push(['truck wrong id', (raw) => {
          const truck = { ...(raw.truck as Record<string, unknown>) };
          truck.id = 2;
          raw.truck = truck;
        }]);
      }
      if (fixture.version === 6) {
        cases.push(['v6 town entry invalid', (raw) => void (raw.towns = ['not a town'])]);
        cases.push(['v6 town id invalid', (raw) => void (raw.towns = [{ id: 'one', name: 'Town', tile: { x: 2, y: 2 } }])]);
      }
      if (fixture.version === 7) {
        cases.push(['v7 towns string', (raw) => void (raw.towns = 'towns')]);
        cases.push(['v7 town entry invalid', (raw) => void (raw.towns = ['not a town'])]);
        cases.push(['v7 town unknown kind', (raw) => {
          const towns = (raw.towns as Array<Record<string, unknown>>).map((town) => ({ ...town }));
          towns[0].kind = 'metropolis';
          raw.towns = towns;
        }]);
        cases.push(['v7 town empty buildings', (raw) => {
          const towns = (raw.towns as Array<Record<string, unknown>>).map((town) => ({ ...town }));
          towns[0].buildings = [];
          raw.towns = towns;
        }]);
      }

      for (const [name, mutate] of cases) {
        const bad = cloneFixture(fixture);
        mutate(bad);
        expectRejected(fixture, name, bad);
      }
    }
  });

  test('FND-037 every migration step stamps its own target version and the loop follows the range', () => {
    // Each step returns its own target version, not the current save version.
    const v7 = cloneFixture(FIXTURES[2]);
    const v8 = migrateV7ToV8(v7);
    expect(v8.version).toBe(8);
    const v9 = migrateV8ToV9(v8);
    expect(v9.version).toBe(9);
    const v10 = migrateV9ToV10(v9);
    expect(v10.version).toBe(10);
    const v11 = migrateV10ToV11(v10);
    expect(v11.version).toBe(11);
    const v12 = migrateV11ToV12(v11);
    expect(v12.version).toBe(12);
    const v13 = migrateV12ToV13(v12);
    expect(v13.version).toBe(13);
    const v14 = migrateV13ToV14(v13);
    expect(v14.version).toBe(14);
    const v15 = migrateV14ToV15(v14);
    expect(v15.version).toBe(15);
    expect(v15.version).toBe(SAVE_VERSION);

    // migrate.ts has no manual version pins: plain chain calls reach the current version.
    expect((migrateSave(v7) as Record<string, unknown>).version).toBe(SAVE_VERSION);
    expect(Object.keys(MIGRATION_STEPS).map(Number).sort((a, b) => a - b)).toEqual([
      5, 6, 7, 8, 9, 10, 11, 12, 13, 14,
    ]);

    // The loop budget derives from the version range: a synthetic extra version still migrates.
    const extraSteps: Record<number, MigrationStep> = {
      ...MIGRATION_STEPS,
      15: (data) => ({ ...(data as Record<string, unknown>), version: 16, syntheticExtra: true }),
    };
    const synthetic = migrateSave(v7, extraSteps, 16) as Record<string, unknown> | null;
    expect(synthetic).not.toBeNull();
    expect(synthetic?.version).toBe(16);
    expect(synthetic?.syntheticExtra).toBe(true);
    // A save above the requested target is refused, and a step that does not advance is refused.
    expect(migrateSave({ ...v7, version: 17 }, extraSteps, 16)).toBeNull();
    const stuckSteps: Record<number, MigrationStep> = {
      ...MIGRATION_STEPS,
      15: (data) => ({ ...(data as Record<string, unknown>) }),
    };
    expect(migrateSave({ ...v14, version: 14 }, stuckSteps, 16)).toBeNull();
  });

  test('unknown versions, corrupt current saves and bad legacy keys are rejected cleanly', () => {
    // migrateSave refuses non-objects and unknown versions.
    for (const value of [null, undefined, 'save', 42, true, [1, 2, 3], {}]) {
      expect(migrateSave(value)).toBeNull();
    }
    for (const version of [0, 4, SAVE_VERSION + 1, 100, 5.5, '5', null, Number.NaN]) {
      expect(migrateSave({ version, seed: SEED })).toBeNull();
    }
    // migrateSave returns a current save unchanged.
    const current = validateGameState(cloneFixture(FIXTURES[2]));
    expect(current).not.toBeNull();
    if (current) expect(migrateSave(current)).toBe(current);

    // validateGameState refuses non-objects and versions outside 5..current.
    for (const value of [null, undefined, 'save', 42, true, [1, 2, 3], {}, { version: 4 }, { version: SAVE_VERSION + 1 }]) {
      expect(validateGameState(value)).toBeNull();
    }

    // Empty storage has no save.
    const storage = installMemoryStorage();
    try {
      expect(hasSave()).toBe(false);
      expect(loadGame()).toEqual({ ok: false, error: 'No saved game found.' });
      // Keys outside the migration chain are ignored.
      storage.store.set(legacyKey(4), JSON.stringify(FIXTURES[0].raw));
      storage.store.set(legacyKey(SAVE_VERSION + 1), JSON.stringify(FIXTURES[2].raw));
      expect(hasSave()).toBe(false);
      expect(loadGame()).toEqual({ ok: false, error: 'No saved game found.' });

      // A corrupt save under a legacy key is reported as invalid, not as missing.
      storage.store.clear();
      storage.store.set(legacyKey(5), 'not json');
      expect(hasSave()).toBe(true);
      expect(loadGame()).toEqual({ ok: false, error: 'Saved game is not valid.' });

      // Corrupt JSON under the current key is invalid.
      storage.store.clear();
      storage.store.set(CURRENT_KEY, '{"version":9}');
      expect(hasSave()).toBe(true);
      expect(loadGame()).toEqual({ ok: false, error: 'Saved game is not valid.' });

      // A valid current save wins over an older legacy save.
      storage.store.clear();
      storage.store.set(legacyKey(5), FIXTURES[0].json);
      expect(hasSave()).toBe(true);
      if (current) {
        expect(saveGame(current)).toEqual({ ok: true });
        const loaded = loadGame();
        expect(loaded.ok).toBe(true);
        if (loaded.ok) expect(loaded.state).toEqual(current);
      }
    } finally {
      storage.restore();
    }
  });

  test('saveGame validates a JSON copy and never replaces a good save with an invalid state', () => {
    const valid = validateGameState(cloneFixture(FIXTURES[2]));
    if (!valid) throw new Error('v7 fixture was rejected');
    const storage = installMemoryStorage();
    try {
      // An unsupported version is rejected before storage is touched.
      expect(saveGame({ ...valid, version: SAVE_VERSION + 1 } as GameState)).toEqual({
        ok: false,
        error: 'This game state cannot be saved.',
      });
      expect(hasSave()).toBe(false);
      expect(storage.store.has(CURRENT_KEY)).toBe(false);

      expect(saveGame(valid)).toEqual({ ok: true });
      const goodJson = storage.store.get(CURRENT_KEY);
      expect(goodJson).toBe(JSON.stringify(valid));

      // Invalid numeric data and circular objects are rejected by the JSON-copy validation.
      expect(saveGame({ ...valid, money: Number.NaN } as GameState)).toEqual({
        ok: false,
        error: 'This game state cannot be saved.',
      });
      const circular: Record<string, unknown> = { ...valid };
      circular.self = circular;
      expect(saveGame(circular as unknown as GameState)).toEqual({
        ok: false,
        error: 'This game state cannot be saved.',
      });
      expect(storage.store.get(CURRENT_KEY)).toBe(goodJson);
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) expect(loaded.state).toEqual(valid);
    } finally {
      storage.restore();
    }
  }, 20_000);

  test('a corrupt newest legacy key falls through to a valid older key', () => {
    const older = FIXTURES[2];
    const newerVersion = SAVE_VERSION - 1;
    const state = validateGameState(cloneFixture(older));
    if (!state) throw new Error('v7 fixture was rejected');
    const storage = installMemoryStorage();
    try {
      // Invalid JSON under the newest legacy key must not block a valid older backup.
      storage.store.set(legacyKey(newerVersion), '{"version":13,"broken":true}');
      storage.store.set(legacyKey(7), older.json);
      expect(hasSave()).toBe(true);
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) expect(loaded.state).toEqual(state);
      expect(storage.store.get(CURRENT_KEY)).toBe(JSON.stringify(state));
      expect(storage.store.get(legacyKey(newerVersion))).toBe('{"version":13,"broken":true}');

      // Unparseable JSON under a newer legacy key also falls through.
      storage.store.clear();
      storage.store.set(legacyKey(newerVersion), '{broken');
      storage.store.set(legacyKey(6), FIXTURES[1].json);
      const fromV6 = loadGame();
      expect(fromV6.ok).toBe(true);
      if (fromV6.ok) expect(fromV6.state.version).toBe(SAVE_VERSION);

      // When every legacy key is corrupt, loadGame still reports an invalid save.
      storage.store.clear();
      storage.store.set(legacyKey(newerVersion), '{broken');
      storage.store.set(legacyKey(5), '{"bad":true}');
      expect(loadGame()).toEqual({ ok: false, error: 'Saved game is not valid.' });
    } finally {
      storage.restore();
    }
  });

  test('hasSave reflects all three save channels: legacy, manual slots and autosave', () => {
    const state = validateGameState(cloneFixture(FIXTURES[2]));
    if (!state) throw new Error('v7 fixture was rejected');
    const storage = installMemoryStorage();
    try {
      expect(hasSave()).toBe(false);

      // Manual slot only.
      expect(saveGameToSlot(1, state).ok).toBe(true);
      expect(hasSave()).toBe(true);
      expect(deleteSaveSlot(1).ok).toBe(true);
      expect(hasSave()).toBe(false);

      // Autosave only.
      expect(writeAutosave(state, 1234).ok).toBe(true);
      expect(hasSave()).toBe(true);
      expect(clearAutosave().ok).toBe(true);
      expect(hasSave()).toBe(false);

      // Legacy save only.
      expect(saveGame(state)).toEqual({ ok: true });
      expect(hasSave()).toBe(true);
      storage.store.clear();

      // Slot or autosave keys that exist still mark that channel as present.
      storage.store.set('tycoon3d.save.slot.2', '{broken');
      expect(hasSave()).toBe(true);
      storage.store.clear();
      storage.store.set(AUTOSAVE_KEY, '{broken');
      expect(hasSave()).toBe(true);
    } finally {
      storage.restore();
    }
  });
});
