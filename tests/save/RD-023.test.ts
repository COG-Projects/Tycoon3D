import { describe, expect, test } from 'bun:test';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import { migrateSave } from '../../src/sim/save/migrate';
import { migrateV12ToV13, validateV13GameState } from '../../src/sim/save/v13';
import {
  AIRPORT_KIND_DEFS,
  buildAirport,
  getAirportAt,
  getAirportById,
  listAirports,
  type AirportKind,
} from '../../src/sim/air/airports';
import { AIRCRAFT_VEHICLE_TYPES } from '../../src/data/vehicles/aircraft';
import type { GameState, TileCoord } from '../../src/sim/types';
import type { VehicleState } from '../../src/sim/fleet/types';

const SEED = 2024;
const CURRENT_KEY = 'tycoon3d.save.v14';
const OLD_KEY = 'tycoon3d.save.v12';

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

// v12 saves have no airports field yet.
function toV12(state: GameState): Record<string, unknown> {
  const raw = cloneRaw(state);
  delete raw.airports;
  raw.version = 12;
  return raw;
}

// v5 saves have no towns, company, fleet, routes, groups, unlocks, ledger, rail, dock or airport fields.
function toV5(state: GameState): Record<string, unknown> {
  const raw = cloneRaw(state);
  for (const key of [
    'airports',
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
  if (state.airports?.airports.some((a) => a.tiles.some((t) => t.x === x && t.y === y))) return false;
  return true;
}

// Find a free, flat land tile where the airport kind fits.
function findAirportSite(state: GameState, kind: AirportKind): TileCoord {
  const size = state.mapSize;
  const span = AIRPORT_KIND_DEFS[kind].footprintSize;
  for (let y = 0; y <= size - span; y++) {
    for (let x = 0; x <= size - span; x++) {
      let minHeight = Infinity;
      let maxHeight = -Infinity;
      let ok = true;
      for (let oy = 0; oy < span && ok; oy++) {
        for (let ox = 0; ox < span && ok; ox++) {
          if (!isFreeLand(state, x + ox, y + oy)) {
            ok = false;
            break;
          }
          const height = state.heights[(y + oy) * size + (x + ox)];
          if (height < minHeight) minHeight = height;
          if (height > maxHeight) maxHeight = height;
          if (maxHeight - minHeight > 1) ok = false;
        }
      }
      if (ok) return { x, y };
    }
  }
  throw new Error(`Could not find a free airport site for ${kind}`);
}

function makeAircraft(state: GameState, at: TileCoord, typeId = 'sky_hopper'): VehicleState {
  const id = state.nextId++;
  const unitId = state.nextId++;
  const plane: VehicleState = {
    id,
    name: 'Sky Hopper 1',
    transport: 'plane',
    typeId,
    units: [
      {
        id: unitId,
        typeId,
        condition: 1,
        mileage: 15,
        ageTicks: 30,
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
  state.vehicles.push(plane);
  return plane;
}

describe('RD-023 airports and aircraft in save v13', () => {
  test('new games start at save v13 and validate and round-trip through localStorage', () => {
    const storage = installMemoryStorage();
    try {
      expect(SAVE_VERSION).toBe(14);
      const sim = Simulation.newGame(SEED);
      const state = sim.state;
      expect(state.version).toBe(14);
      expect(state.airports).toBeUndefined();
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
      expect(loaded.state.airports).toBeUndefined();
    } finally {
      storage.restore();
    }
  });

  test('an airport, a hangar and an aircraft round-trip through v13', () => {
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(SEED);
      const state = sim.state;

      const stripSite = findAirportSite(state, 'airstrip');
      const builtStrip = buildAirport(state, 'airstrip', stripSite, { name: 'North Field' });
      expect(builtStrip.ok).toBe(true);
      if (!builtStrip.ok) return;
      const hangarSite = findAirportSite(state, 'hangar');
      const builtHangar = buildAirport(state, 'hangar', hangarSite, { name: 'Main Hangar' });
      expect(builtHangar.ok).toBe(true);
      if (!builtHangar.ok) return;

      expect(state.airports?.version).toBe(1);
      expect(listAirports(state).length).toBe(2);
      const plane = makeAircraft(state, stripSite);
      expect(AIRCRAFT_VEHICLE_TYPES.some((type) => type.id === plane.typeId)).toBe(true);

      expect(validateGameState(state)).not.toBeNull();
      expect(validateGameState(cloneRaw(state))).not.toBeNull();
      expect(saveGame(state).ok).toBe(true);
      expect(storage.store.has(CURRENT_KEY)).toBe(true);

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(14);
      expect(loaded.state.airports).toEqual(state.airports);
      expect(listAirports(loaded.state).map((airport) => airport.name)).toEqual(['North Field', 'Main Hangar']);
      expect(listAirports(loaded.state).map((airport) => airport.kind)).toEqual(['airstrip', 'hangar']);
      expect(getAirportById(loaded.state, builtStrip.airport!.id)?.name).toBe('North Field');
      expect(getAirportAt(loaded.state, stripSite.x, stripSite.y)?.id).toBe(builtStrip.airport!.id);
      expect(getAirportAt(loaded.state, hangarSite.x, hangarSite.y)?.kind).toBe('hangar');

      const loadedPlane = loaded.state.vehicles.find((vehicle) => vehicle.transport === 'plane');
      expect(loadedPlane).toBeDefined();
      expect(loadedPlane?.typeId).toBe('sky_hopper');
      expect(loadedPlane?.units[0]?.typeId).toBe('sky_hopper');
      expect(loadedPlane).toEqual(plane);
      expect(validateV13GameState(cloneRaw(loaded.state))).not.toBeNull();
    } finally {
      storage.restore();
    }
  });

  test('v12 saves migrate to v13 and load from the old key without losing state', () => {
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(SEED);
      const state = sim.state;
      const v12 = toV12(state);
      expect(v12.version).toBe(12);

      const raw = migrateSave(v12);
      expect(raw).not.toBeNull();
      expect((raw as { version?: unknown }).version).toBe(14);
      // FND-037: each migration step stamps its own target version.
      const direct = migrateV12ToV13(v12);
      expect(direct.version).toBe(13);

      const migrated = validateGameState(v12);
      expect(migrated).not.toBeNull();
      if (!migrated) return;
      expect(migrated.version).toBe(14);
      expect(migrated.airports).toBeUndefined();
      expect(migrated.roads).toEqual(state.roads);
      expect(migrated.industries).toEqual(state.industries);
      expect(migrated.towns).toEqual(state.towns);
      expect(migrated.money).toBe(state.money);
      expect(migrated.truck).toEqual(state.truck);
      expect(migrated.company).toEqual(state.company);
      expect(migrated.vehicles).toEqual(state.vehicles);
      expect(migrated.recipes).toEqual(state.recipes);
      expect(migrated.consumerDemand).toEqual(state.consumerDemand);
      expect(validateV13GameState(migrated)).not.toBeNull();

      // A v12 save under the old key loads and is stored under the v14 key.
      storage.store.set(OLD_KEY, JSON.stringify(v12));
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

  test('v5 saves migrate through v13 without losing the map, industries, truck or money', () => {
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
    expect(migrated.airports).toBeUndefined();
    expect(migrated.docks).toBeUndefined();
    expect(migrated.roads).toEqual(state.roads);
    expect(migrated.industries).toEqual(state.industries);
    expect(migrated.money).toBe(state.money);
    expect(migrated.truck).toEqual(state.truck);
    expect(migrated.towns.length).toBe(state.towns.length);
    expect(migrated.towns.map((t) => t.name)).toEqual(state.towns.map((t) => t.name));
    expect(migrated.company.livery).toEqual(state.company.livery);
    expect(validateV13GameState(migrated)).not.toBeNull();
  });

  test('invalid airport data in a v13 save is rejected', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const site = findAirportSite(state, 'airstrip');
    expect(buildAirport(state, 'airstrip', site, { name: 'North Field' }).ok).toBe(true);
    const base = cloneRaw(state);
    expect(validateGameState(base)).not.toBeNull();

    // Unknown airport kind.
    const badKind = cloneRaw(state);
    (badKind.airports as { airports: Array<{ kind: string }> }).airports[0].kind = 'sky_port';
    expect(validateGameState(badKind)).toBeNull();

    // Airport anchor outside the map.
    const badTile = cloneRaw(state);
    (badTile.airports as { airports: Array<{ tile: { x: number } }> }).airports[0].tile.x = 999;
    expect(validateGameState(badTile)).toBeNull();

    // Bad airports state version.
    const badVersion = cloneRaw(state);
    (badVersion.airports as { version: number }).version = 2;
    expect(validateGameState(badVersion)).toBeNull();

    // Airports field is not a valid airports state.
    const badShape = cloneRaw(state);
    badShape.airports = { version: 1, airports: [{ id: 1, kind: 'airstrip', name: 'broken' }] };
    expect(validateGameState(badShape)).toBeNull();

    // A v12 save with valid docks and no airports still migrates.
    const withDock = cloneRaw(state);
    delete withDock.airports;
    withDock.version = 12;
    expect(validateGameState(withDock)).not.toBeNull();
  }, 30_000);
});
