import { describe, expect, test } from 'bun:test';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import { migrateSave } from '../../src/sim/save/migrate';
import { migrateV10ToV11, validateV11GameState } from '../../src/sim/save/v11';
import { buildRailLine, listRailTiles } from '../../src/sim/rail/graph';
import {
  buildRailStation,
  listRailStations,
  readRailStationsState,
} from '../../src/sim/rail/stations';
import { buildRailDepot, listRailDepots, readRailDepotsState } from '../../src/sim/rail/depots';
import {
  buildRailCrossing,
  listRailCrossings,
  requestCrossing,
} from '../../src/sim/rail/crossings';
import type { GameState, TileCoord } from '../../src/sim/types';
import type { VehicleState } from '../../src/sim/fleet/types';

const SEED = 2024;
const CURRENT_KEY = 'tycoon3d.save.v14';
const OLD_KEY = 'tycoon3d.save.v10';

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

function deleteRailFields(raw: Record<string, unknown>): void {
  for (const key of [
    'rail',
    'railStations',
    'railDepots',
    'railBridges',
    'railTunnels',
    'railCrossings',
  ]) {
    delete raw[key];
  }
}

// v10 saves have no rail fields yet.
function toV10(state: GameState): Record<string, unknown> {
  const raw = cloneRaw(state);
  deleteRailFields(raw);
  raw.version = 10;
  return raw;
}

// v5 saves have no towns, company, fleet, routes, groups, unlocks, ledger or rail fields.
function toV5(state: GameState): Record<string, unknown> {
  const raw = cloneRaw(state);
  deleteRailFields(raw);
  delete raw.towns;
  delete raw.company;
  delete raw.vehicles;
  delete raw.routes;
  delete raw.groups;
  delete raw.unlocks;
  delete raw.ledger;
  delete raw.recipes;
  delete raw.consumerDemand;
  raw.version = 5;
  return raw;
}

function isFree(state: GameState, x: number, y: number): boolean {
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
  if (readRailStationsState(state)?.stations.some((s) => s.tiles.some((t) => t.x === x && t.y === y))) {
    return false;
  }
  if (readRailDepotsState(state)?.depots.some((d) => d.tiles.some((t) => t.x === x && t.y === y))) {
    return false;
  }
  if (state.rail?.tiles.some((t) => t.x === x && t.y === y)) return false;
  return true;
}

// Find a flat free pad for a rail line of 6 tiles with room for a station above,
// a depot below and a road crossing tile. A flat pad keeps rail, station, depot and
// crossing grade checks simple.
function findRailSite(state: GameState): TileCoord {
  const size = state.mapSize;
  for (let y = 3; y < size - 4; y++) {
    for (let x = 2; x < size - 8; x++) {
      const h = state.heights[y * size + x];
      let ok = true;
      for (let dy = -1; dy <= 2 && ok; dy++) {
        for (let dx = -1; dx <= 6 && ok; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (state.heights[yy * size + xx] !== h || !isFree(state, xx, yy)) ok = false;
        }
      }
      if (ok) return { x, y };
    }
  }
  throw new Error('Could not find a free rail site');
}

function makeTrain(state: GameState, at: TileCoord): VehicleState {
  const id = state.nextId++;
  const locoId = state.nextId++;
  const wagonId = state.nextId++;
  const train: VehicleState = {
    id,
    name: 'Express 1',
    transport: 'train',
    typeId: 'express_loco',
    units: [
      { id: locoId, typeId: 'express_loco', condition: 0.9, mileage: 12, ageTicks: 40, cargo: null },
      { id: wagonId, typeId: 'open_wagon', condition: 0.8, mileage: 12, ageTicks: 40, cargo: null },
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
  state.vehicles.push(train);
  return train;
}

describe('RD-021 rail network and train consists in save v11', () => {
  test('new games start at save v11 and validate and round-trip through localStorage', () => {
    const storage = installMemoryStorage();
    try {
      expect(SAVE_VERSION).toBe(14);
      const sim = Simulation.newGame(SEED);
      const state = sim.state;
      expect(state.version).toBe(14);
      expect(state.rail).toBeUndefined();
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
      expect(loaded.state.mapSize).toBe(state.mapSize);
      expect(loaded.state.rail).toBeUndefined();
      expect(loaded.state.railStations).toBeUndefined();
    } finally {
      storage.restore();
    }
  });

  test('a rail line, rail station, rail depot, crossing and train consist round-trip through v11', () => {
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(SEED);
      const state = sim.state;
      const site = findRailSite(state);
      const { x, y } = site;

      // Rail line of 6 tiles.
      const line = buildRailLine(state, { x, y }, { x: x + 5, y });
      expect(line.ok).toBe(true);
      expect(line.tiles?.length).toBe(6);

      // Rail station beside the line and a rail depot touching it.
      const station = buildRailStation(state, {
        tile: { x: x + 1, y: y - 1 },
        orientation: 2,
        bays: 2,
        name: 'Central',
      });
      expect(station.ok).toBe(true);
      expect(station.station?.name).toBe('Central');
      const depot = buildRailDepot(state, { tile: { x: x + 4, y: y + 1 }, name: 'Yard' });
      expect(depot.ok).toBe(true);
      expect(depot.depot?.name).toBe('Yard');

      // A rail track across a road at grade.
      state.roads[(y + 1) * state.mapSize + x] = true;
      const crossing = buildRailCrossing(state, x, y + 1);
      expect(crossing.ok).toBe(true);
      expect(listRailCrossings(state).length).toBe(1);
      expect(requestCrossing(state, x, y + 1, 'road', 'truck-1', 3).granted).toBe(true);
      expect(requestCrossing(state, x, y + 1, 'rail', 'train-1', 4).granted).toBe(false);

      // A train consist with a locomotive and a wagon.
      const train = makeTrain(state, { x, y });

      const raw = cloneRaw(state);
      const loaded = validateGameState(raw);
      expect(loaded).not.toBeNull();
      if (!loaded) return;
      expect(loaded.version).toBe(14);

      // Rail graph state.
      expect(loaded.rail?.version).toBe(1);
      expect(listRailTiles(loaded).length).toBe(7);
      expect(loaded.rail?.tiles).toEqual(state.rail?.tiles);
      expect(loaded.rail?.graphVersion).toBe(state.rail?.graphVersion);

      // Rail station and depot records.
      expect(loaded.railStations?.version).toBe(1);
      expect(loaded.railDepots?.version).toBe(1);
      expect(listRailStations(loaded)).toEqual(listRailStations(state));
      expect(listRailDepots(loaded)).toEqual(listRailDepots(state));
      expect(loaded.railStations?.stations[0].name).toBe('Central');
      expect(loaded.railStations?.stations[0].bays).toBe(2);
      expect(loaded.railDepots?.depots[0].name).toBe('Yard');

      // Crossing list and lock state.
      expect(loaded.railCrossings).toEqual(state.railCrossings);
      expect(listRailCrossings(loaded)).toEqual([{ id: 1, x, y: y + 1 }]);
      expect(loaded.railCrossings?.locks['1'].holder).toBe('road');
      expect(loaded.railCrossings?.locks['1'].waiting[0].vehicleId).toBe('train-1');

      // Train consist with units.
      const loadedTrain = loaded.vehicles.find((vehicle) => vehicle.transport === 'train');
      expect(loadedTrain).toBeDefined();
      expect(loadedTrain).toEqual(train);
      expect(loadedTrain?.typeId).toBe('express_loco');
      expect(loadedTrain?.units.map((unit) => unit.typeId)).toEqual(['express_loco', 'open_wagon']);
      expect(loadedTrain?.units.length).toBe(2);
      expect(loadedTrain?.units[0].condition).toBe(0.9);

      // Full localStorage round trip under the v11 key.
      expect(saveGame(state).ok).toBe(true);
      expect(storage.store.has(CURRENT_KEY)).toBe(true);
      const game = loadGame();
      expect(game.ok).toBe(true);
      if (!game.ok) return;
      expect(game.state.version).toBe(14);
      expect(game.state.rail).toEqual(state.rail);
      expect(game.state.railStations).toEqual(state.railStations);
      expect(game.state.railDepots).toEqual(state.railDepots);
      expect(game.state.railCrossings).toEqual(state.railCrossings);
      const gameTrain = game.state.vehicles.find((vehicle) => vehicle.transport === 'train');
      expect(gameTrain).toEqual(train);
      expect(gameTrain?.units.length).toBe(2);
    } finally {
      storage.restore();
    }
  });

  test('v10 saves migrate to v11 without rail fields and keep every v10 field', () => {
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(SEED);
      const state = sim.state;
      const v10 = toV10(state);
      expect(v10.version).toBe(10);
      // FND-037: each migration step stamps its own target version.
      expect(migrateV10ToV11(v10).version).toBe(11);

      const migrated = validateGameState(v10);
      expect(migrated).not.toBeNull();
      if (!migrated) return;
      expect(migrated.version).toBe(14);
      expect(migrated.rail).toBeUndefined();
      expect(migrated.railStations).toBeUndefined();
      expect(migrated.railDepots).toBeUndefined();
      expect(migrated.railCrossings).toBeUndefined();
      expect(migrated.seed).toBe(state.seed);
      expect(migrated.roads).toEqual(state.roads);
      expect(migrated.money).toBe(state.money);
      expect(migrated.industries).toEqual(state.industries);
      expect(migrated.towns).toEqual(state.towns);
      expect(migrated.company).toEqual(state.company);
      expect(migrated.vehicles).toEqual(state.vehicles);
      expect(migrated.recipes).toEqual(state.recipes);
      expect(migrated.consumerDemand).toEqual(state.consumerDemand);

      // A v10 save under the old key loads and is stored under the v11 key.
      storage.store.set(OLD_KEY, JSON.stringify(v10));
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

  test('v5 saves migrate through v11 without losing the map, industries, truck or money', () => {
    const storage = installMemoryStorage();
    try {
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
      expect(migrated.rail).toBeUndefined();
      expect(migrated.railStations).toBeUndefined();
      expect(migrated.railDepots).toBeUndefined();
      expect(migrated.roads).toEqual(state.roads);
      expect(migrated.industries).toEqual(state.industries);
      expect(migrated.money).toBe(state.money);
      expect(migrated.truck).toEqual(state.truck);
      expect(migrated.towns.length).toBe(state.towns.length);
      expect(migrated.towns.map((t) => t.name)).toEqual(state.towns.map((t) => t.name));
      expect(migrated.company.livery).toEqual(state.company.livery);
      expect(migrated.vehicles).toEqual([]);
      expect(validateV11GameState(migrated)).not.toBeNull();

      // A v5 save under the old key loads and is stored under the v11 key.
      storage.store.set('tycoon3d.save.v5', JSON.stringify(v5));
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(14);
      expect(storage.store.has(CURRENT_KEY)).toBe(true);
    } finally {
      storage.restore();
    }
  });

  test('invalid rail data in a v11 save is rejected', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const site = findRailSite(state);
    expect(buildRailLine(state, { x: site.x, y: site.y }, { x: site.x + 5, y: site.y }).ok).toBe(
      true,
    );
    expect(
      buildRailStation(state, {
        tile: { x: site.x + 1, y: site.y - 1 },
        orientation: 2,
        bays: 2,
        name: 'Central',
      }).ok,
    ).toBe(true);
    const base = cloneRaw(state);
    expect(validateGameState(base)).not.toBeNull();

    // Rail tile out of bounds.
    const badTile = cloneRaw(state);
    (badTile.rail as { tiles: Array<{ x: number; y: number }> }).tiles[0] = { x: -1, y: 0 };
    expect(validateGameState(badTile)).toBeNull();

    // Rail tile height does not match the terrain.
    const badHeight = cloneRaw(state);
    (badHeight.rail as { tiles: Array<{ height: number }> }).tiles[0].height = 99;
    expect(validateGameState(badHeight)).toBeNull();

    // Bad rail graph version.
    const badVersion = cloneRaw(state);
    (badVersion.rail as { graphVersion: number }).graphVersion = -1;
    expect(validateGameState(badVersion)).toBeNull();

    // Rail station with too many bays.
    const badStation = cloneRaw(state);
    (badStation.railStations as { stations: Array<{ bays: number }> }).stations[0].bays = 9;
    expect(validateGameState(badStation)).toBeNull();

    // Rail station outside the map.
    const badStationTile = cloneRaw(state);
    (badStationTile.railStations as { stations: Array<{ tile: { x: number } }> }).stations[0].tile.x =
      999;
    expect(validateGameState(badStationTile)).toBeNull();

    // Bad rail depot record.
    const badDepot = cloneRaw(state);
    badDepot.railDepots = { version: 1, depots: [{ id: 1, name: 'Yard' }] };
    expect(validateGameState(badDepot)).toBeNull();

    // Bad rail bridge axis.
    const badBridge = cloneRaw(state);
    badBridge.railBridges = {
      version: 1,
      nextId: 2,
      bridges: [
        {
          id: 1,
          axis: 'diagonal',
          from: { x: 1, y: 1 },
          to: { x: 3, y: 1 },
          length: 1,
          deckHeight: 1,
          cost: 420,
        },
      ],
    };
    expect(validateGameState(badBridge)).toBeNull();

    // Bad rail tunnel heights.
    const badTunnel = cloneRaw(state);
    badTunnel.railTunnels = {
      version: 1,
      nextId: 2,
      tunnels: [
        {
          id: 1,
          axis: 'horizontal',
          from: { x: 1, y: 1 },
          to: { x: 3, y: 1 },
          length: 1,
          portalHeight: 'high',
          hillHeight: 3,
          cost: 1600,
        },
      ],
    };
    expect(validateGameState(badTunnel)).toBeNull();

    // Crossing lock for a crossing that does not exist.
    const badCrossing = cloneRaw(state);
    badCrossing.railCrossings = {
      version: 1,
      nextId: 2,
      crossings: [],
      locks: {
        '1': { holder: null, holderVehicle: null, last: null, waiting: [] },
      },
    };
    expect(validateGameState(badCrossing)).toBeNull();

    // A valid crossing, bridge and tunnel state still passes.
    const good = cloneRaw(state);
    good.railCrossings = {
      version: 1,
      nextId: 2,
      crossings: [{ id: 1, x: site.x, y: site.y }],
      locks: {
        '1': {
          holder: 'rail',
          holderVehicle: 'train-1',
          last: 'rail',
          waiting: [{ kind: 'road', vehicleId: 'truck-1', tick: 4 }],
        },
      },
    };
    expect(validateGameState(good)).not.toBeNull();
  });
});
