import { describe, expect, test } from 'bun:test';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import { migrateSave } from '../../src/sim/save/migrate';
import { migrateV11ToV12, validateV12GameState } from '../../src/sim/save/v12';
import { buildDock, listDocks, type DockKind } from '../../src/sim/water/docks';
import { waterMapVersion } from '../../src/sim/water/depth';
import { findWaterPath } from '../../src/sim/water/path';
import type { GameState, TileCoord } from '../../src/sim/types';
import type { VehicleState } from '../../src/sim/fleet/types';

const SEED = 2024;
const CURRENT_KEY = 'tycoon3d.save.v14';
const OLD_KEY = 'tycoon3d.save.v11';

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

function cloneRaw(state: GameState): Record<string, unknown> {
  return JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
}

// v11 saves have no docks field yet.
function toV11(state: GameState): Record<string, unknown> {
  const raw = cloneRaw(state);
  delete raw.docks;
  raw.version = 11;
  return raw;
}

// v5 saves have no towns, company, fleet, routes, groups, unlocks, ledger, rail or dock fields.
function toV5(state: GameState): Record<string, unknown> {
  const raw = cloneRaw(state);
  for (const key of [
    'docks',
    'rail',
    'railStations',
    'railDepots',
    'railBridges',
    'railTunnels',
    'railCrossings',
    'towns',
    'company',
    'vehicles',
    'routes',
    'groups',
    'unlocks',
    'ledger',
    'recipes',
    'consumerDemand',
  ]) {
    delete raw[key];
  }
  raw.version = 5;
  return raw;
}

function isFreeLand(state: GameState, x: number, y: number): boolean {
  const size = state.mapSize;
  if (x < 0 || y < 0 || x >= size || y >= size) return false;
  const i = y * size + x;
  if (state.heights[i] <= 0) return false;
  if (state.roads[i]) return false;
  if (state.industries.some((ind) => ind.tiles.some((t) => t.x === x && t.y === y))) return false;
  if (state.towns.some((town) => town.buildings.some((b) => b.tile.x === x && b.tile.y === y))) {
    return false;
  }
  if (state.depots.some((d) => d.tile.x === x && d.tile.y === y)) return false;
  if (state.stations.some((s) => s.tile.x === x && s.tile.y === y)) return false;
  if (state.docks?.docks.some((d) => d.tiles.some((t) => t.x === x && t.y === y))) return false;
  return true;
}

// Find a free land tile next to water where a river dock fits.
function findDockSite(state: GameState): { tile: TileCoord; kind: DockKind } {
  const size = state.mapSize;
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      if (!isFreeLand(state, x, y)) continue;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const water = state.heights[(y + dy) * size + (x + dx)];
        if (water !== 0) continue;
        // A river dock needs one free land tile next to any water tile.
        return { tile: { x, y }, kind: 'river_dock' };
      }
    }
  }
  throw new Error('Could not find a free dock site next to water');
}

function makeShip(state: GameState, at: TileCoord): VehicleState {
  const id = state.nextId++;
  const unitId = state.nextId++;
  const ship: VehicleState = {
    id,
    name: 'Barge 1',
    transport: 'boat',
    typeId: 'river_barge',
    units: [
      {
        id: unitId,
        typeId: 'river_barge',
        condition: 1,
        mileage: 25,
        ageTicks: 60,
        cargo: null,
      },
    ],
    routeId: null,
    groupId: null,
    tile: { x: at.x, y: at.y },
    lastDir: { dx: 1, dy: 0 },
    currentOrder: -1,
    path: [],
    pathIndex: 0,
    progress: 0,
    status: 'idle',
    dwellTicks: 0,
    dwellReason: null,
    alert: null,
    tripDistance: 0,
    tripTicks: 0,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
  };
  state.vehicles.push(ship);
  return ship;
}

describe('RD-022 water docks and ships in save v12', () => {
  test('new games start at save v12 and validate and round-trip through localStorage', () => {
    const storage = installMemoryStorage();
    try {
      expect(SAVE_VERSION).toBe(14);
      const sim = Simulation.newGame(SEED);
      const state = sim.state;
      expect(state.version).toBe(14);
      expect(state.docks).toBeUndefined();
      expect(validateGameState(state)).not.toBeNull();
      expect(validateGameState(cloneRaw(state))).not.toBeNull();

      expect(saveGame(state).ok).toBe(true);
      expect(storage.store.has(CURRENT_KEY)).toBe(true);
      expect(hasSave()).toBe(true);

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(14);
      expect(loaded.state.seed).toBe(SEED);
      expect(loaded.state.docks).toBeUndefined();
    } finally {
      storage.restore();
    }
  });

  test('a dock and a ship round-trip through v12 and water depth and paths rebuild from heights', () => {
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(SEED);
      const state = sim.state;
      const site = findDockSite(state);

      const built = buildDock(state, site.kind, site.tile, { name: 'Old Quay' });
      expect(built.ok).toBe(true);
      expect(state.docks?.version).toBe(1);
      expect(listDocks(state).length).toBe(1);
      const dock = listDocks(state)[0];
      expect(dock.name).toBe('Old Quay');
      expect(dock.kind).toBe('river_dock');
      expect(dock.entry).toEqual(built.dock?.entry);

      // A ship vehicle with one unit.
      const ship = makeShip(state, dock.entry);
      expect(ship.transport).toBe('boat');
      expect(ship.units.length).toBe(1);

      const versionBefore = waterMapVersion(state.heights, state.mapSize);
      const pathFromEntry = findWaterPath(state, dock.entry, dock.entry, { draft: 0 });
      expect(pathFromEntry).not.toBeNull();

      const loaded = validateGameState(cloneRaw(state));
      expect(loaded).not.toBeNull();
      if (!loaded) return;
      expect(loaded.version).toBe(14);

      // Dock state round-trips.
      expect(loaded.docks?.version).toBe(1);
      expect(loaded.docks).toEqual(state.docks);
      expect(listDocks(loaded)).toEqual(listDocks(state));
      expect(loaded.docks?.docks[0].name).toBe('Old Quay');
      expect(loaded.docks?.docks[0].entry).toEqual(dock.entry);

      // Ship vehicle and unit round-trip.
      expect(loaded.vehicles.find((vehicle) => vehicle.transport === 'boat')).toEqual(ship);
      expect(loaded.vehicles.find((vehicle) => vehicle.transport === 'boat')?.units[0].typeId).toBe(
        'river_barge',
      );

      // Water depth and paths rebuild from the saved heights.
      expect(waterMapVersion(loaded.heights, loaded.mapSize)).toBe(versionBefore);
      const rebuilt = findWaterPath(loaded, dock.entry, dock.entry, { draft: 0 });
      expect(rebuilt).not.toBeNull();
      expect(rebuilt?.waterVersion).toBe(pathFromEntry?.waterVersion);

      // Full localStorage round trip under the v12 key.
      expect(saveGame(state).ok).toBe(true);
      expect(storage.store.has(CURRENT_KEY)).toBe(true);
      const game = loadGame();
      expect(game.ok).toBe(true);
      if (!game.ok) return;
      expect(game.state.version).toBe(14);
      expect(game.state.docks).toEqual(state.docks);
      expect(game.state.vehicles.find((vehicle) => vehicle.transport === 'boat')).toEqual(ship);
    } finally {
      storage.restore();
    }
  }, 90_000);

  test('v11 saves migrate to v12 without docks and keep every v11 field', () => {
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(SEED);
      const state = sim.state;
      const v11 = toV11(state);
      expect(v11.version).toBe(11);
      // FND-037: each migration step stamps its own target version.
      expect(migrateV11ToV12(v11).version).toBe(12);

      const migrated = validateGameState(v11);
      expect(migrated).not.toBeNull();
      if (!migrated) return;
      expect(migrated.version).toBe(14);
      expect(migrated.docks).toBeUndefined();
      expect(migrated.seed).toBe(state.seed);
      expect(migrated.roads).toEqual(state.roads);
      expect(migrated.money).toBe(state.money);
      expect(migrated.industries).toEqual(state.industries);
      expect(migrated.towns).toEqual(state.towns);
      expect(migrated.company).toEqual(state.company);
      expect(migrated.vehicles).toEqual(state.vehicles);
      expect(migrated.recipes).toEqual(state.recipes);
      expect(migrated.consumerDemand).toEqual(state.consumerDemand);

      // A v11 save under the old key loads and is stored under the v12 key.
      storage.store.set(OLD_KEY, JSON.stringify(v11));
      expect(hasSave()).toBe(true);
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(14);
      expect(loaded.state).toEqual(migrated);
      expect(storage.store.has(CURRENT_KEY)).toBe(true);
      expect(storage.store.has(OLD_KEY)).toBe(true);
    } finally {
      storage.restore();
    }
  });

  test('v5 saves migrate through v12 without losing the map, industries, truck or money', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const v5 = toV5(state);
    expect(v5.version).toBe(5);

    const raw = migrateSave(v5);
    expect(raw).not.toBeNull();
    expect((raw as { version?: unknown }).version).toBe(14);

    const migrated = validateGameState(v5);
    expect(migrated).not.toBeNull();
    if (!migrated) return;
    expect(migrated.version).toBe(14);
    expect(migrated.docks).toBeUndefined();
    expect(migrated.roads).toEqual(state.roads);
    expect(migrated.industries).toEqual(state.industries);
    expect(migrated.money).toBe(state.money);
    expect(migrated.truck).toEqual(state.truck);
    expect(migrated.towns.length).toBe(state.towns.length);
    expect(migrated.towns.map((t) => t.name)).toEqual(state.towns.map((t) => t.name));
    expect(migrated.company.livery).toEqual(state.company.livery);
    expect(validateV12GameState(migrated)).not.toBeNull();
  });

  test('invalid dock data in a v12 save is rejected', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const site = findDockSite(state);
    expect(buildDock(state, site.kind, site.tile, { name: 'Old Quay' }).ok).toBe(true);
    const base = cloneRaw(state);
    expect(validateGameState(base)).not.toBeNull();

    // Unknown dock kind.
    const badKind = cloneRaw(state);
    (badKind.docks as { docks: Array<{ kind: string }> }).docks[0].kind = 'sky_dock';
    expect(validateGameState(badKind)).toBeNull();

    // Dock anchor outside the map.
    const badTile = cloneRaw(state);
    (badTile.docks as { docks: Array<{ tile: { x: number } }> }).docks[0].tile.x = 999;
    expect(validateGameState(badTile)).toBeNull();

    // Bad docks state version.
    const badVersion = cloneRaw(state);
    (badVersion.docks as { version: number }).version = 2;
    expect(validateGameState(badVersion)).toBeNull();

    // Docks field is not a valid docks state.
    const badShape = cloneRaw(state);
    badShape.docks = { version: 1, docks: [{ id: 1, name: 'broken' }] };
    expect(validateGameState(badShape)).toBeNull();

    // A v11 save with valid rail state and no docks still migrates.
    const withRail = cloneRaw(state);
    delete withRail.docks;
    withRail.version = 11;
    expect(validateGameState(withRail)).not.toBeNull();
  }, 30_000);
});
